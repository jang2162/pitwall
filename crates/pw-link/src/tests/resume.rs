//! 이어 붙기(18-m7-plan M7-09 ① — 완료 기준 ① ② ⑧). 전송은 가운데에서 끊을 수 있는 가짜 전송이다 — 끊으면 가운데가 잠깐 받은
//! 바이트를 버리다가(실제 끊김처럼 그사이 보낸 틀은 사라진다) 양쪽에 끝을 보인다.

use std::sync::atomic::AtomicBool;

use tokio::task::AbortHandle;

use super::*;
use crate::desktop::handshake;
use crate::handshake::Resume;
use crate::transport::{LinkStream, Transport};

/// 가운데에서 끊을 수 있는 전송. `open` 마다 Desktop ↔ 가운데 ↔ Relay 의 두 duplex 를 잇고, [`Self::cut`] 은 가운데를 버린다.
struct Cuttable {
    tx: tokio::sync::mpsc::UnboundedSender<LinkStream>,
    pipes: Mutex<Vec<(AbortHandle, Arc<AtomicBool>)>>,
    /// 참이면 새 전송을 열지 못한다(네트워크가 아직 없다).
    down: AtomicBool,
    opens: AtomicUsize,
    /// 참이면 Desktop 이 읽기 쪽을 버리는 그 자리에서 가운데가 끝난다(ssh 자식의 `kill_on_drop` 처럼 — 아직 넘기지 못한 바이트는
    /// 사라진다).
    kill_on_read_drop: AtomicBool,
}

/// 버리면 가운데를 곧바로 끝내는 읽기 쪽.
struct KillOnDrop {
    read: tokio::io::ReadHalf<tokio::io::DuplexStream>,
    pipe: AbortHandle,
}

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        self.pipe.abort();
    }
}

impl tokio::io::AsyncRead for KillOnDrop {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.read).poll_read(cx, buf)
    }
}

impl Cuttable {
    /// 가운데가 받는 바이트를 버리기 시작하고(그사이 양쪽이 보낸 틀은 사라진다) 조금 뒤 전송을 끊는다.
    async fn cut(&self) {
        let pipes: Vec<_> = self.pipes.lock().unwrap().drain(..).collect();
        for (_, lost) in &pipes {
            lost.store(true, Ordering::SeqCst);
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
        for (pipe, _) in pipes {
            pipe.abort();
        }
    }
}

/// 한 방향 잇기. `lost` 면 읽은 것을 버린다.
async fn pipe(
    mut from: tokio::io::ReadHalf<tokio::io::DuplexStream>,
    mut to: tokio::io::WriteHalf<tokio::io::DuplexStream>,
    lost: Arc<AtomicBool>,
    lag: Duration,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let Ok(n) = from.read(&mut buf).await else {
            return;
        };
        if n == 0 {
            return;
        }
        if lost.load(Ordering::SeqCst) {
            continue;
        }
        if !lag.is_zero() {
            tokio::time::sleep(lag).await;
        }
        if to.write_all(&buf[..n]).await.is_err() {
            return;
        }
    }
}

impl Transport for Cuttable {
    fn describe(&self) -> String {
        "cuttable".to_owned()
    }

    fn open(&self) -> pw_core::BoxFuture<'_, std::io::Result<LinkStream>> {
        Box::pin(async move {
            if self.down.load(Ordering::SeqCst) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::ConnectionRefused,
                    "the network is down",
                ));
            }
            self.opens.fetch_add(1, Ordering::SeqCst);
            self.open_raw()
        })
    }
}

impl Cuttable {
    /// 네트워크가 내려갔어도 여는 전송(시험이 손으로 하는 핸드셰이크 — Desktop 의 되풀이와 섞이지 않게).
    fn open_raw(&self) -> std::io::Result<LinkStream> {
        {
            let (desktop, near) = tokio::io::duplex(64 * 1024);
            let (far, relay) = tokio::io::duplex(64 * 1024);
            let lost = Arc::new(AtomicBool::new(false));
            let (near_read, near_write) = tokio::io::split(near);
            let (far_read, far_write) = tokio::io::split(far);
            // ssh 자식처럼 끝나는 전송은 Desktop → Relay 바이트를 조금 늦게 넘긴다(ssh 가 원격에 보내는 동안) — 그 사이에 끝나면
            // 넘기지 못한 바이트는 사라진다.
            let lag = if self.kill_on_read_drop.load(Ordering::SeqCst) {
                Duration::from_millis(100)
            } else {
                Duration::ZERO
            };
            let both = tokio::spawn({
                let lost = Arc::clone(&lost);
                async move {
                    tokio::join!(
                        pipe(near_read, far_write, Arc::clone(&lost), lag),
                        pipe(far_read, near_write, lost, Duration::ZERO),
                    );
                }
            });
            let pipe = both.abort_handle();
            self.pipes.lock().unwrap().push((both.abort_handle(), lost));
            self.tx
                .send(LinkStream::split(relay))
                .map_err(|_| std::io::Error::other("no acceptor"))?;
            if self.kill_on_read_drop.load(Ordering::SeqCst) {
                let (read, write) = tokio::io::split(desktop);
                return Ok(LinkStream::new(KillOnDrop { read, pipe }, write));
            }
            Ok(LinkStream::split(desktop))
        }
    }
}

struct Resumable {
    relay_host: Arc<RelayHost>,
    relay_key: Arc<DeviceKey>,
    desktop_key: Arc<DeviceKey>,
    pairings: PairingTable,
    remote: Arc<RemoteHost>,
    transport: Arc<Cuttable>,
    resumes: Resumes,
    serve_results: Arc<Mutex<Vec<Result<CloseReason, ServeError>>>>,
}

fn resumable(limits: LinkLimits) -> Resumable {
    let relay_host = RelayHost::new("relay");
    let relay_key = Arc::new(DeviceKey::generate().unwrap());
    let desktop_key = Arc::new(DeviceKey::generate().unwrap());
    let pairings = PairingTable::new(vec![Pairing {
        key: desktop_key.public(),
        role: Role::Owner,
        name: "mac".into(),
    }]);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let transport = Arc::new(Cuttable {
        tx,
        pipes: Mutex::default(),
        down: AtomicBool::new(false),
        opens: AtomicUsize::new(0),
        kill_on_read_drop: AtomicBool::new(false),
    });
    let parts = RelayParts::new(
        Arc::new(RelayIdentity {
            key: Arc::clone(&relay_key),
            versions: versions(),
        }),
        pairings.clone(),
        Arc::clone(&relay_host) as Arc<dyn Host>,
        limits,
    );
    let resumes = parts.resumes.clone();
    let serve_results = Arc::new(Mutex::new(Vec::new()));
    {
        let results = Arc::clone(&serve_results);
        tokio::spawn(async move {
            while let Some(stream) = rx.recv().await {
                let (parts, results) = (parts.clone(), Arc::clone(&results));
                tokio::spawn(async move {
                    let result = serve(stream, &parts).await;
                    results.lock().unwrap().push(result);
                });
            }
        });
    }
    let remote = Arc::new(RemoteHost::new(
        "mini",
        Arc::clone(&transport) as Arc<dyn crate::Transport>,
        Arc::new(DesktopIdentity {
            key: Arc::clone(&desktop_key),
            versions: versions(),
        }),
        Expect::Machine(relay_key.id()),
        limits,
    ));
    Resumable {
        relay_host,
        relay_key,
        desktop_key,
        pairings,
        remote,
        transport,
        resumes,
        serve_results,
    }
}

fn quick() -> LinkLimits {
    LinkLimits {
        resume_within: Duration::from_secs(20),
        ..LinkLimits::default()
    }
}

/// 스트림의 청크를 끝까지(또는 연결이 닫힐 때까지) 받는다.
async fn ticks(client: &mut Client, count: u32, gap_ms: u32) -> u64 {
    let stream = client
        .call(1, "test.ticks", json!({"count": count, "gapMs": gap_ms}))
        .await
        .unwrap()["streamId"]
        .as_u64()
        .unwrap();
    client.notify(
        "stream.credit",
        json!({"streamId": stream, "credit": 1_000_000}),
    );
    stream
}

/// 완료 기준 ①: 시한 안에 다시 붙으면 스트림의 청크를 하나도 잃지 않는다 — 끊는 순간 가운데에 있던 틀도 다시 온다. Host 쪽 연결은
/// 하나 그대로다(새 연결 · 스트림 다시 열기 없음). 상태는 `Reconnecting` 을 거쳐 `Connected` 로 돌아온다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_that_resumes_within_the_deadline_loses_no_stream_chunk() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    let mut state = fx.remote.state();
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    let count = 400;
    let stream = ticks(&mut client, count, 2).await;
    // 몇 개를 받은 뒤 끊고, 잠깐 붙지 못하게 한다.
    for _ in 0..20 {
        client.next().await.expect("the stream did not start");
    }
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    state = {
        let reconnecting = wait_state(state, |s| *s == LinkState::Reconnecting).await;
        assert_eq!(reconnecting, LinkState::Reconnecting);
        fx.remote.state()
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    fx.transport.down.store(false, Ordering::SeqCst);
    wait_state(state, |s| matches!(s, LinkState::Connected { .. })).await;

    let (chunks, end) = client.drain_stream(stream).await;
    // 끊기 전에 받은 20개는 `next` 가 이미 꺼냈다 — 남은 것이 그 뒤에 빈틈 · 겹침 없이 이어진다.
    let first = chunks
        .first()
        .and_then(Value::as_u64)
        .unwrap_or(u64::from(count));
    assert_eq!(
        first, 20,
        "chunks before the cut went missing or came twice"
    );
    assert_eq!(
        chunks,
        (20..count).map(|i| json!(i)).collect::<Vec<_>>(),
        "a chunk was lost or repeated across the resume"
    );
    assert_eq!(end, "completed");
    assert_eq!(
        fx.relay_host.connects(),
        1,
        "the resume opened a new host connection"
    );
    assert!(fx.transport.opens.load(Ordering::SeqCst) >= 2);
    eventually("the resumed transport's serve did not hand over", || {
        fx.serve_results
            .lock()
            .unwrap()
            .contains(&Ok(CloseReason::Resumed))
    })
    .await;
    // 이어 붙은 링크로 새 요청도 지난다.
    assert_eq!(
        client
            .call(9, "test.echo", json!({"text": "after"}))
            .await
            .unwrap()["text"],
        "after"
    );
}

/// 완료 기준 ②: 시한이 지나면 채널이 닫히고 Host 의 보통 정리가 돈다(스트림 핸들러가 버려진다) — Desktop 은 `Disconnected`, 창의
/// 연결은 끝나고, Relay 의 이어 붙기 등록부는 빈다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn past_the_deadline_the_link_closes_and_the_host_cleans_up() {
    let fx = resumable(LinkLimits {
        resume_within: Duration::from_millis(600),
        ..LinkLimits::default()
    });
    fx.remote.attach().await.unwrap();
    let state = fx.remote.state();
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    ticks(&mut client, 1_000_000, 5).await;
    client.next().await.expect("the stream did not start");
    assert_eq!(fx.resumes.len(), 1);
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    // 시한 전에는 Host 의 스트림이 산다.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        fx.relay_host.drops(),
        0,
        "the host gave up before the deadline"
    );
    wait_state(state, |s| matches!(s, LinkState::Disconnected { .. })).await;
    eventually("the host kept the stream past the deadline", || {
        fx.relay_host.drops() == 1
    })
    .await;
    eventually("the relay kept the expired link", || fx.resumes.is_empty()).await;
    // 창의 연결은 끝난다(남은 것을 다 꺼내면 `None`).
    let ended = tokio::time::timeout(WAIT, async {
        while client.conn.source.recv().await.is_some() {}
    })
    .await;
    assert!(ended.is_ok(), "the window's connection outlived the link");
}

/// 손으로 이어 붙기 핸드셰이크를 한다(Desktop 쪽 함수 그대로 — 키 · 토큰만 고른다).
async fn try_resume(
    fx: &Resumable,
    key: &Arc<DeviceKey>,
    token: crate::handshake::ResumeToken,
) -> Result<(), DialError> {
    let stream = fx.transport.open_raw().unwrap();
    let mut framed = Framed::handshake(stream);
    let me = DesktopIdentity {
        key: Arc::clone(key),
        versions: versions(),
    };
    handshake(
        &mut framed,
        &me,
        &Expect::Machine(fx.relay_key.id()),
        Some(Resume { token, received: 0 }),
        None,
    )
    .await
    .map(|_| ())
}

/// 완료 기준 ⑧: 한 번 쓴 토큰과, 다른 기기 키로 내민 토큰(그 기기의 증명이 아닌 토큰)은 거절한다 — 링크는 그대로다. 토큰은
/// 이어 붙을 때마다 바뀐다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_used_token_or_one_without_its_device_proof_is_refused() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    let link = fx.remote.link().unwrap();
    let first = link.resume_token().expect("the relay gave no resume token");

    // 다른 기기(페어링된 owner)가 이 링크의 토큰을 내민다 — 그 키의 링크가 아니다.
    let other = Arc::new(DeviceKey::generate().unwrap());
    fx.pairings.upsert(Pairing {
        key: other.public(),
        role: Role::Owner,
        name: "thief".into(),
    });
    assert_eq!(
        try_resume(&fx, &other, first.clone()).await,
        Err(DialError::Rejected(RejectReason::Resume))
    );
    assert!(!link.is_suspended(), "a refused resume suspended the link");

    // 끊고 이어 붙으면 토큰이 바뀐다. 끊긴 동안 네트워크를 내려 둔다 — `watch` 는 마지막 값만 보이므로 이어 붙기가 빠르면
    // `Reconnecting` 을 놓친다.
    let state = fx.remote.state();
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    wait_state(state, |s| *s == LinkState::Reconnecting).await;
    fx.transport.down.store(false, Ordering::SeqCst);
    wait_state(fx.remote.state(), |s| {
        matches!(s, LinkState::Connected { .. })
    })
    .await;
    let second = link.resume_token().unwrap();
    assert_ne!(first, second, "the token did not change after its use");
    eventually("the relay did not confirm the new token", || {
        fx.resumes.settled()
    })
    .await;

    // 쓴 토큰은 같은 기기 키여도 거절.
    assert_eq!(
        try_resume(&fx, &fx.desktop_key, first).await,
        Err(DialError::Rejected(RejectReason::Resume))
    );
    // 링크는 그대로 돈다.
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    assert_eq!(
        client
            .call(1, "test.echo", json!({"text": "still"}))
            .await
            .unwrap()["text"],
        "still"
    );
}

/// 기기 해제 · role 변경은 멈춘 링크도 닫는다(M7-02 리뷰 권고 4 — 이어 붙기로 옛 role 의 채널을 되살리지 못한다).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_suspended_link_of_an_unpaired_device_does_not_resume() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    ticks(&mut client, 1_000_000, 5).await;
    client.next().await.expect("the stream did not start");
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    wait_state(fx.remote.state(), |s| *s == LinkState::Reconnecting).await;
    fx.pairings.upsert(Pairing {
        key: fx.desktop_key.public(),
        role: Role::Readonly,
        name: "mac".into(),
    });
    eventually("the relay kept the link of a changed role", || {
        fx.relay_host.drops() == 1
    })
    .await;
    fx.transport.down.store(false, Ordering::SeqCst);
    wait_state(fx.remote.state(), |s| {
        matches!(s, LinkState::Disconnected { .. })
    })
    .await;
    assert_eq!(fx.relay_host.connects(), 1);
}

/// 데몬이 끝날 때(`Resumes::close_all`) 링크마다 `bye` 를 보낸다 — Desktop 은 끊김으로 보지 않고 곧바로 닫으며 다시 붙지 않는다(다시
/// 붙으면 ssh 의 proxy 가 끝난 데몬을 다시 띄운다).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_relay_that_closes_its_links_says_bye_and_the_desktop_does_not_resume() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    // Relay 는 `welcome` 을 쓴 뒤에 링크를 이어 붙기 표에 넣는다 — `attach` 가 돌아온 때 아직 없을 수 있고, 그 사이의
    // `close_all` 은 닫을 링크가 없어 `bye` 를 보내지 않는다(CI run 46832487737).
    eventually("the link was not held", || fx.resumes.len() == 1).await;
    let state = fx.remote.state();
    fx.resumes.close_all().await;
    let closed = wait_state(state, |s| matches!(s, LinkState::Disconnected { .. })).await;
    assert_eq!(
        closed,
        LinkState::Disconnected {
            reason: CloseReason::PeerClosed
        }
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        fx.transport.opens.load(Ordering::SeqCst),
        1,
        "the desktop tried to resume"
    );
}

/// 데몬이 끝나는 때가 마침 Relay 가 `welcome` 을 쓴 뒤 · 링크를 이어 붙기 표에 넣기 전이어도 그 링크는 `bye` 를 받는다 — Desktop 에게는
/// 이미 붙은 링크다. 예전에는 `close_all` 이 빈 표를 보고 끝나 그 링크가 남았다(Desktop 은 끊김으로 보고 이어 붙기를 했다).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_not_yet_held_when_the_relay_closes_still_gets_bye() {
    let fx = resumable(quick());
    fx.resumes.set_gap(Duration::from_millis(300));
    fx.remote.attach().await.unwrap();
    assert!(fx.resumes.is_empty(), "the gap did not hold the link back");
    let state = fx.remote.state();
    // 데몬은 `close_all` 이 돌아오면 끝난다 — 그 전에 이 링크도 닫고 `bye` 를 내보내야 한다. 그러니 `close_all` 은 그 링크가 표에
    // 드는 때(지연 300 ms 뒤)까지 돌아오지 않는다. 하한만 본다(부하는 이것을 늦출 뿐이다).
    let started = std::time::Instant::now();
    fx.resumes.close_all().await;
    let took = started.elapsed();
    assert!(
        took >= Duration::from_millis(150),
        "close_all returned before the link it had to close was held"
    );
    // 위로도 본다 — 입장이 빠질 때의 깨움을 잃으면 `close_all` 은 자기 2 s 시한으로야 깨고, 그래도 `register` 가 닫아 주므로
    // 나머지 단언은 통과한다.
    assert!(
        took < Duration::from_millis(1_800),
        "close_all waited out its deadline instead of being woken: {took:?}"
    );
    let closed = wait_state(state, |s| matches!(s, LinkState::Disconnected { .. })).await;
    assert_eq!(
        closed,
        LinkState::Disconnected {
            reason: CloseReason::PeerClosed
        }
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        fx.transport.opens.load(Ordering::SeqCst),
        1,
        "the desktop tried to resume"
    );
}

/// 닫기를 시작한 뒤 핸드셰이크를 마친 링크(데몬이 끝나는 동안 직접 연결의 accept 가 받던 것)는 받지 않는다 — `welcome` 없이
/// 끊으므로 Desktop 에게는 붙은 적이 없는 연결이고, 닫기는 그것을 기다리지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_that_arrives_after_the_relay_began_closing_is_not_admitted() {
    // 가짜 전송은 Relay 쪽이 끝나도 Desktop 에게 끝을 넘기지 않는다 — Desktop 은 핸드셰이크 시한(`dead_after`)으로 끝을 안다.
    let fx = resumable(LinkLimits {
        dead_after: Duration::from_secs(2),
        ..quick()
    });
    fx.resumes.close_all().await;
    assert!(
        fx.remote.attach().await.is_err(),
        "a closing relay admitted a link"
    );
    assert!(fx.resumes.is_empty(), "a closing relay held a link");
    eventually("the relay did not end the refused transport", || {
        fx.serve_results
            .lock()
            .unwrap()
            .iter()
            .any(|r| matches!(r, Err(ServeError::Io(_))))
    })
    .await;
}

/// 리뷰 F1: 등록 중인 링크 하나가 오래 걸려도(시한 없는 `welcome` 쓰기) 이미 붙은 링크는 곧바로 `bye` 를 받는다. 예전에는 표의
/// 링크를 그 입장이 빠진 뒤에야 닫아, 입장이 `close_all` 의 2 s 시한을 넘기면 하나도 닫지 못했다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_admission_does_not_keep_the_bye_from_a_held_link() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    eventually("the link was not held", || fx.resumes.len() == 1).await;
    let held = fx.remote.state();
    // 같은 기기의 두 번째 링크를 `welcome` 뒤 · 등록 전에 5 s 묶는다.
    fx.resumes.set_gap(Duration::from_secs(5));
    let second = RemoteHost::new(
        "mini-2",
        Arc::clone(&fx.transport) as Arc<dyn crate::Transport>,
        Arc::new(DesktopIdentity {
            key: Arc::clone(&fx.desktop_key),
            versions: versions(),
        }),
        Expect::Machine(fx.relay_key.id()),
        quick(),
    );
    second.attach().await.unwrap();
    assert_eq!(
        fx.resumes.len(),
        1,
        "the gap did not hold the second link back"
    );
    let resumes = fx.resumes.clone();
    tokio::spawn(async move { resumes.close_all().await });
    // 묶인 입장(5 s)보다 짧게 본다 — 그 입장을 기다린 뒤에야 닫으면 여기서 시한이 난다.
    let closed = tokio::time::timeout(
        Duration::from_secs(3),
        wait_state(held, |s| matches!(s, LinkState::Disconnected { .. })),
    )
    .await
    .expect("the held link got no bye while another link was still being admitted");
    assert_eq!(
        closed,
        LinkState::Disconnected {
            reason: CloseReason::PeerClosed
        }
    );
}

/// 리뷰 2.1: 이어 붙기의 `welcome` 이 Desktop 에 닿지 않아도(그 전송이 죽음) 옛 토큰으로 한 번 더 이어 붙는다 — 새 토큰은 Desktop 의
/// 틀이 새 전송으로 와야 확정된다. 확정 전 옛 토큰은 그 한 번의 다시 시도에만 받고 세 번째는 거절, 확정 뒤에는 거절한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lost_welcome_still_lets_the_link_resume_once_more() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    let link = fx.remote.link().unwrap();
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    let stream = ticks(&mut client, 300, 2).await;
    for _ in 0..10 {
        client.next().await.expect("the stream did not start");
    }
    let token = link.resume_token().unwrap();
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    wait_state(fx.remote.state(), |s| *s == LinkState::Reconnecting).await;
    // 이 기기가 그 토큰으로 이어 붙었지만 welcome 을 받기 전에 전송이 죽은 것과 같다(Relay 는 새 토큰을 건넸다).
    let lost = try_resume(&fx, &fx.desktop_key, token.clone()).await;
    assert_eq!(lost, Ok(()), "the first resume itself was refused");
    fx.transport.cut().await;
    assert!(
        !fx.resumes.settled(),
        "the relay settled a token the desktop never got"
    );
    // 네트워크가 돌아오면 Desktop 은 옛 토큰으로 다시 와서 이어 붙는다.
    fx.transport.down.store(false, Ordering::SeqCst);
    wait_state(fx.remote.state(), |s| {
        matches!(s, LinkState::Connected { .. })
    })
    .await;
    let (chunks, end) = client.drain_stream(stream).await;
    assert_eq!(end, "completed");
    assert_eq!(chunks, (10..300).map(|i| json!(i)).collect::<Vec<_>>());
    eventually("the relay did not confirm the new token", || {
        fx.resumes.settled()
    })
    .await;
    // 확정됐다 — 옛 토큰은 끝이다.
    assert_eq!(
        try_resume(&fx, &fx.desktop_key, token).await,
        Err(DialError::Rejected(RejectReason::Resume))
    );
}

/// 확정 전 옛 토큰의 다시 시도는 한 번뿐이다 — 두 번 잃은 뒤 세 번째 사용은 거절.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unconfirmed_old_token_is_taken_only_once_more() {
    let fx = resumable(quick());
    fx.remote.attach().await.unwrap();
    let token = fx.remote.link().unwrap().resume_token().unwrap();
    fx.transport.down.store(true, Ordering::SeqCst);
    fx.transport.cut().await;
    wait_state(fx.remote.state(), |s| *s == LinkState::Reconnecting).await;
    assert_eq!(
        try_resume(&fx, &fx.desktop_key, token.clone()).await,
        Ok(())
    );
    fx.transport.cut().await;
    assert_eq!(
        try_resume(&fx, &fx.desktop_key, token.clone()).await,
        Ok(())
    );
    fx.transport.cut().await;
    assert_eq!(
        try_resume(&fx, &fx.desktop_key, token).await,
        Err(DialError::Rejected(RejectReason::Resume))
    );
}

/// 일부러 끊으면(`detach`) Relay 가 `bye` 를 받아 곧바로 링크를 닫는다 — 전송이 ssh 자식처럼 읽기 쪽을 버리면 끝나도(`kill_on_drop`)
/// 그렇다. Desktop 이 `bye` 를 쓰기 전에 읽기 쪽을 버리면 Relay 는 끊김으로 보고 `resume_within`(20 s) 동안 이어 붙기 표에 쥔다
/// (relay-live 의 「다시 붙으면 링크 둘」, CI run 45333303107).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_detach_over_a_transport_that_ends_with_its_reader_still_says_bye() {
    let fx = resumable(quick());
    fx.transport.kill_on_read_drop.store(true, Ordering::SeqCst);
    fx.remote.attach().await.unwrap();
    eventually("the link was not held", || fx.resumes.len() == 1).await;
    fx.remote.detach();
    eventually("the relay kept the detached link for a resume", || {
        fx.resumes.is_empty()
    })
    .await;
    eventually("the relay did not see the bye", || {
        fx.serve_results
            .lock()
            .unwrap()
            .contains(&Ok(CloseReason::PeerClosed))
    })
    .await;
}

/// 닫는 순간 reader 가 막 읽은 틀을 들고 있어도(세기 전에 `shutdown` 이 섰다) `bye` 가 Relay 에 닿는다 — 그 갈래도 읽기 쪽을
/// 곧바로 버리지 않는다(ci-fix4 리뷰 R1). 받기 문을 쥐어 reader 를 「읽었고 아직 세지 않음」 에 세운 채 끊는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_detach_while_a_frame_is_being_read_still_says_bye() {
    let fx = resumable(quick());
    fx.transport.kill_on_read_drop.store(true, Ordering::SeqCst);
    fx.remote.attach().await.unwrap();
    eventually("the link was not held", || fx.resumes.len() == 1).await;
    let link = fx.remote.link().unwrap();
    let mut client = Client::open(&*fx.remote, Caller::new(Role::Owner)).await;
    // 틀이 끊임없이 오게 한다.
    ticks(&mut client, 100_000, 1).await;
    client.next().await.expect("the stream did not start");
    {
        let _gate = link.mux().hold_rx_gate();
        // reader 가 다음 틀을 읽고 문에서 멈출 틈.
        std::thread::sleep(Duration::from_millis(200));
        fx.remote.detach();
        std::thread::sleep(Duration::from_millis(50));
    }
    eventually("the relay kept the detached link for a resume", || {
        fx.resumes.is_empty()
    })
    .await;
}
