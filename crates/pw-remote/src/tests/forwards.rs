//! 포트 포워딩의 로컬 쪽(18-m7-plan M7-22 — 완료 기준 ① ④ 와 연결 상한). 가짜 링크의 포워더는 「원격」 을 이 컴퓨터의
//! `127.0.0.1:<원격 포트>` 로 곧바로 잇는다 — 링크 채널 쪽은 `pw-link` 의 시험(`tests::forward`)이 본다.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::*;
use pw_link::forward::ForwardSetting;

/// 전역 `settings` 파일이 바뀌었다고 알린다(`config.changed`).
fn settings_changed(s: &Setup) {
    file_changed(s, "settings");
}

/// 그 파일 id 가 바뀌었다고 알린다.
fn file_changed(s: &Setup, file: &str) {
    s.bus
        .publish(
            Scope::Host,
            pw_core::config::TOPIC_CHANGED,
            &pw_core::config::ConfigChanged {
                changed: vec![file.to_owned()],
                notices: Vec::new(),
            },
        )
        .unwrap();
}

/// 지금 비어 있는 루프백 포트 하나.
async fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// 받은 것을 그대로 돌려주는 「원격」 서버.
async fn echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let (mut r, mut w) = socket.split();
                let _ = tokio::io::copy(&mut r, &mut w).await;
            });
        }
    });
    port
}

async fn forwards_until(
    remote: &RemoteHosts,
    pred: impl Fn(&[RemoteForward]) -> bool,
) -> Vec<RemoteForward> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let now = remote.forwards(Some("mini"));
            if pred(&now) {
                return now;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("forwards never matched: {:?}", remote.forwards(None)))
}

async fn round_trip(port: u16, text: &[u8]) -> Vec<u8> {
    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    client.write_all(text).await.unwrap();
    let mut got = vec![0u8; text.len()];
    tokio::time::timeout(Duration::from_secs(10), client.read_exact(&mut got))
        .await
        .expect("no answer")
        .unwrap();
    got
}

/// 설정의 포워딩은 붙을 때 열리고(루프백에서만), `local_host = "0.0.0.0"` 인 것은 열지 않고 까닭을 보이며, 쓰는 창이 모두 닫히면
/// 닫힌다(완료 기준 ① · ②). 루프백 판정을 걷으면 `0.0.0.0` 포워딩이 열려 이 시험이 실패한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_forwards_open_on_loopback_when_connected_and_close_with_the_last_use() {
    let s = setup();
    let echo = echo_server().await;
    let (good, open_to_all) = (free_port().await, free_port().await);
    *lock(&s.fake.port_forwards) = vec![
        ForwardSetting {
            local_port: good,
            remote_port: echo,
            remote_host: None,
            local_host: None,
        },
        ForwardSetting {
            local_port: open_to_all,
            remote_port: echo,
            remote_host: None,
            local_host: Some("0.0.0.0".into()),
        },
    ];
    assert!(
        s.remote.forwards(None).is_empty(),
        "opened before connecting"
    );
    let use_ = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let list = forwards_until(&s.remote, |f| f.len() == 2).await;
    assert_eq!(list[0].origin, RemoteForwardOrigin::Settings);
    assert_eq!(list[0].local_host, "127.0.0.1");
    assert_eq!(list[0].local_port, good);
    assert_eq!(list[0].remote_host, "localhost");
    assert_eq!(list[0].state, RemoteForwardState::Listening);
    assert!(
        matches!(
            &list[1].state,
            RemoteForwardState::Failed { error } if error.kind == RemoteForwardFailureKind::NotLoopback
        ),
        "{:?}",
        list[1]
    );
    assert_eq!(list[1].local_host, "0.0.0.0");
    // 그 포트는 어느 주소에서도 듣지 않는다.
    TcpListener::bind(("0.0.0.0", open_to_all))
        .await
        .expect("the 0.0.0.0 forward was opened");
    assert!(
        s.remote
            .log("mini")
            .iter()
            .any(|l| l.text.contains("not opened") && l.text.contains("loopback")),
        "no warning in the connection log"
    );

    assert_eq!(round_trip(good, b"ping").await, b"ping");
    assert_eq!(s.fake.carried.load(Ordering::SeqCst), 1);

    drop(use_);
    assert!(s.remote.forwards(None).is_empty());
    tokio::time::sleep(Duration::from_millis(50)).await;
    TcpListener::bind(("127.0.0.1", good))
        .await
        .expect("the forward still listens after the link closed");
}

/// 실행 탭의 포워딩: 로컬 포트가 이미 쓰이면 그 번호를 실은 오류로 끝나고(완료 기준 ④), 다른 포트(0 — OS 가 고름)로 다시 열면
/// 루프백에서 듣는다. 쥔 것을 버리면 닫힌다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_reports_a_local_port_in_use_and_opens_on_another() {
    let s = setup();
    let echo = echo_server().await;
    let taken = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let busy = taken.local_addr().unwrap().port();
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;

    let err = s
        .remote
        .open_forward("mini", busy, None)
        .await
        .err()
        .unwrap();
    assert_eq!(err, ForwardOpenError::PortInUse(busy));
    assert!(s.remote.forwards(None).is_empty());

    let forward = s.remote.open_forward("mini", echo, Some(0)).await.unwrap();
    let info = forward.watch.borrow().clone().unwrap();
    assert_eq!(info.origin, RemoteForwardOrigin::Run);
    assert_eq!(info.remote_host, "localhost");
    assert_eq!(info.remote_port, echo);
    assert_eq!(info.local_host, "127.0.0.1");
    assert_ne!(info.local_port, 0);
    assert_eq!(round_trip(info.local_port, b"hello").await, b"hello");

    // 상태바의 [끄기]: 스트림이 끝을 본다.
    let mut watch = forward.watch.clone();
    assert!(s.remote.close_forward(info.id));
    watch.changed().await.unwrap();
    assert!(watch.borrow().is_none());
    assert!(s.remote.forwards(None).is_empty());
    drop(forward);
}

/// 한 호스트에 동시에 잇는 연결은 [`MAX_CONNECTIONS`] 까지다 — 이 컴퓨터의 다른 프로세스가 루프백 포트로 연결을 몰아 열어 링크의
/// 채널 상한을 채우지 못하게. 넘는 연결은 곧 닫힌다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forwarded_connections_are_capped_per_host() {
    let s = setup();
    // 받기만 하고 닫지 않는 「원격」 서버.
    let hold = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let remote_port = hold.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut kept = Vec::new();
        while let Ok((socket, _)) = hold.accept().await {
            kept.push(socket);
        }
    });
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let forward = s
        .remote
        .open_forward("mini", remote_port, Some(0))
        .await
        .unwrap();
    let port = forward.watch.borrow().clone().unwrap().local_port;
    let mut clients = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        clients.push(TcpStream::connect(("127.0.0.1", port)).await.unwrap());
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        while s.fake.carried.load(Ordering::SeqCst) < MAX_CONNECTIONS {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the connections under the cap were not carried");
    let mut over = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut buf = [0u8; 1];
    let n = tokio::time::timeout(Duration::from_secs(10), over.read(&mut buf))
        .await
        .expect("the connection over the cap was kept open")
        .unwrap_or(0);
    assert_eq!(n, 0);
    assert_eq!(s.fake.carried.load(Ordering::SeqCst), MAX_CONNECTIONS);
}

/// 실행 탭 포워딩 하나와 설정 포워딩 하나를 연 채로 붙인다.
async fn forwarding(s: &Setup) -> (Use, ForwardUse) {
    let echo = echo_server().await;
    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: free_port().await,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    }];
    let use_ = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let run = s.remote.open_forward("mini", echo, Some(0)).await.unwrap();
    forwards_until(&s.remote, |f| f.len() == 2).await;
    (use_, run)
}

/// 링크가 이어 붙는 동안(`resuming`)은 포워딩을 두고, 링크가 끊기면(다시 붙기) 그 호스트의 포워딩을 모두 닫는다 — 실행 탭의
/// 스트림도 끝난다. 다시 붙으면 설정의 것만 다시 연다(메인 판정 2026-11-24).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forwards_survive_resuming_and_close_when_the_link_drops() {
    let s = setup();
    let (_use, run) = forwarding(&s).await;
    s.fake.last_link().resuming.send_replace(true);
    until(&s.remote, |st| matches!(st, RemoteStatus::Resuming { .. })).await;
    assert_eq!(s.remote.forwards(None).len(), 2, "closed while resuming");
    s.fake.last_link().resuming.send_replace(false);
    until(&s.remote, connected).await;

    let mut watch = run.watch.clone();
    s.fake.last_link().drop_link();
    until(&s.remote, |st| {
        matches!(st, RemoteStatus::Reconnecting { .. })
    })
    .await;
    assert!(
        s.remote.forwards(None).is_empty(),
        "a forward outlived the link"
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        while watch.borrow_and_update().is_some() {
            watch.changed().await.unwrap();
        }
    })
    .await
    .expect("the run forward stream did not end");
    until(&s.remote, connected).await;
    let again = forwards_until(&s.remote, |f| !f.is_empty()).await;
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].origin, RemoteForwardOrigin::Settings);
}

/// 다른 머신이 답하면(`machineChanged`) 그 호스트의 포워딩을 모두 닫는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forwards_close_when_the_machine_changes() {
    let s = setup();
    let (_use, _run) = forwarding(&s).await;
    s.fake.push(changed(MINI, "SHA256:other"));
    s.fake.last_link().drop_link();
    until(&s.remote, |st| {
        matches!(st, RemoteStatus::MachineChanged { .. })
    })
    .await;
    assert!(s.remote.forwards(None).is_empty());
}

/// 설정에서 호스트를 지우면(`config.changed`) 그 호스트의 포워딩을 모두 닫는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forwards_close_when_the_host_is_removed_from_the_settings() {
    let s = setup();
    let (_use, _run) = forwarding(&s).await;
    s.fake.gone.store(true, Ordering::SeqCst);
    settings_changed(&s);
    forwards_until(&s.remote, <[RemoteForward]>::is_empty).await;
}

/// 포워딩 RPC 는 owner 만이다 — 같은 Host 범위라도 readonly · mobile 기기는 거절된다(범위 표는 `every_remote_method_takes_only_a_host_connection`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forward_methods_are_for_the_owner_only() {
    let s = setup();
    let registered = s.remote.clone();
    let host = LocalHost::builder("local")
        .methods(move |r| methods::register(r, &registered))
        .build();
    for role in [pw_rpc::Role::Readonly, pw_rpc::Role::Mobile] {
        for (method, params) in [
            ("remote.forwards.list", serde_json::json!({})),
            (
                "remote.forward.open",
                serde_json::json!({ "name": "mini", "remotePort": 5173 }),
            ),
            ("remote.forward.close", serde_json::json!({ "id": 1 })),
        ] {
            let mut conn = host
                .connect(pw_rpc::Caller {
                    role,
                    scope: pw_rpc::ConnectionScope::Host,
                    window: None,
                })
                .await
                .unwrap();
            conn.sink.send(
                serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}),
            );
            let frame = conn.source.recv().await.unwrap();
            assert_eq!(
                frame["error"]["code"],
                serde_json::json!(pw_rpc::code::PERMISSION_DENIED),
                "{method} {role:?}: {frame}"
            );
        }
    }
    assert!(s.remote.forwards(None).is_empty());
    assert_eq!(s.fake.connects.load(Ordering::SeqCst), 0);
}

/// 이 컴퓨터의 다른 소켓이 와일드카드(`0.0.0.0`)로 쥔 포트는 덮지 않는다 — 실행 탭은 그 번호를 실은 `PortInUse`(창이 「포트 n 은
/// 이미 쓰는 중」 을 보인다), 설정의 것은 `failed{portInUse}` 로 남는다(리뷰 F1).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_port_another_program_holds_on_every_address_is_not_covered() {
    let s = setup();
    let echo = echo_server().await;
    let holder = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
    let held = holder.local_addr().unwrap().port();
    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: held,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    }];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert!(
        matches!(
            &list[0].state,
            RemoteForwardState::Failed { error } if error.kind == RemoteForwardFailureKind::PortInUse
        ),
        "{:?}",
        list[0]
    );
    let err = s
        .remote
        .open_forward("mini", held, None)
        .await
        .err()
        .unwrap();
    assert_eq!(err, ForwardOpenError::PortInUse(held));
    assert!(
        err.to_string()
            .contains(&format!("port {held} is already in use"))
    );
    drop(holder);
}

/// 설정에서 포워딩 하나를 지우면(`config.changed`) 그 하나만 닫히고 같은 호스트의 다른 포워딩은 그대로 듣는다(리뷰 F3).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn removing_one_forward_from_the_settings_closes_only_that_one() {
    let s = setup();
    let echo = echo_server().await;
    let (kept, removed) = (free_port().await, free_port().await);
    let setting = |local_port| ForwardSetting {
        local_port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    };
    *lock(&s.fake.port_forwards) = vec![setting(kept), setting(removed)];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    forwards_until(&s.remote, |f| f.len() == 2).await;
    *lock(&s.fake.port_forwards) = vec![setting(kept)];
    settings_changed(&s);
    let left = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert_eq!(left[0].local_port, kept);
    assert_eq!(round_trip(kept, b"still").await, b"still");
    tokio::time::sleep(Duration::from_millis(50)).await;
    TcpListener::bind(("127.0.0.1", removed))
        .await
        .expect("the removed forward still listens");
}

/// 포워딩의 듣기를 연 뒤 · 표에 넣기 전에 멈추게 한다. 들어오면 첫째가 풀리고, 둘째를 보내면 이어 간다(18-m7-plan B9).
fn gap(s: &Setup) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
    let (entered_tx, entered) = oneshot::channel();
    let (go, go_rx) = oneshot::channel();
    *lock(&s.remote.inner.forward_gap) = Some((entered_tx, go_rx));
    (entered, go)
}

/// 듣는 소켓이 닫혔는가 — 그 포트에 다시 들을 수 있을 때까지 잠깐 기다린다(듣기 태스크는 abort 뒤에 끝난다).
async fn port_is_free(port: u16) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while TcpListener::bind(("127.0.0.1", port)).await.is_err() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("a forward still listens after the link went down");
}

/// 18-m7-plan B9: 설정의 포워딩이 듣기를 연 뒤 · 표에 넣기 전에 사람이 끊으면, 끊긴 뒤에 항목이 들어가 듣는 소켓이 남지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_configured_forward_bound_while_the_link_goes_down_is_not_kept() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    }];
    let (entered, go) = gap(&s);
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    entered.await.unwrap();
    s.remote.disconnect("mini").unwrap();
    go.send(()).unwrap();
    port_is_free(port).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        s.remote.forwards(None).is_empty(),
        "a forward was kept after the link went down: {:?}",
        s.remote.forwards(None)
    );
}

/// 18-m7-plan B9: 실행 탭의 포워딩이 듣기를 연 뒤 · 표에 넣기 전에 링크가 끊기면(다시 붙는 중) 열지 않고 오류로 끝난다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_bound_while_the_link_drops_is_refused() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    s.fake.push(Outcome::Hang);
    let (entered, go) = gap(&s);
    let remote = s.remote.clone();
    let open = tokio::spawn(async move { remote.open_forward("mini", echo, Some(port)).await });
    entered.await.unwrap();
    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    go.send(()).unwrap();
    let result = open.await.unwrap();
    assert!(
        matches!(
            result,
            Err(ForwardOpenError::Remote(RemoteError::Conflict(_)))
        ),
        "{:?}",
        result.as_ref().map(|f| f.id)
    );
    assert!(s.remote.forwards(None).is_empty());
    port_is_free(port).await;
}

/// 18-m7-plan B9: 링크가 다시 붙는 중이면 실행 탭의 포워딩은 듣기를 열기 전에 오류다(reconnecting 중 bind 하지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_is_not_opened_while_the_link_is_down() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    s.fake.push(Outcome::Hang);
    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    // 듣기를 열었으면 여기서 멈춘다 — 듣기 전에 거절해야 시한 안에 끝난다.
    let (mut entered, _go) = gap(&s);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        s.remote.open_forward("mini", echo, Some(port)),
    )
    .await
    .expect("it opened a listener while the link was down");
    assert!(entered.try_recv().is_err());
    assert!(
        matches!(
            result,
            Err(ForwardOpenError::Remote(RemoteError::Conflict(_)))
        ),
        "{:?}",
        result.as_ref().map(|f| f.id)
    );
    assert!(s.remote.forwards(None).is_empty());
    TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("it listened while the link was down");
}

/// 18-m7-plan B9(M7-35 리뷰): 상태 판정과 표 넣기는 한 슬롯 잠금이다. 그 사이에 다른 스레드가 끊으면 끊김은 넣기 뒤로 밀려 방금 넣은
/// 포워딩을 닫는다. 두 잠금으로 가르면 끊김이 틈에 먼저 지나가고 끊긴 뒤에 항목이 들어가 듣는 소켓이 남는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_disconnect_between_the_check_and_the_insert_still_closes_the_forward() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let remote = s.remote.clone();
    let (done_tx, done) = std::sync::mpsc::channel();
    *lock(&s.remote.inner.forward_insert) = Some(Box::new(move || {
        std::thread::spawn(move || {
            remote.disconnect("mini").unwrap();
            let _ = done_tx.send(());
        });
        // 끊는 스레드가 잠금 앞에 설(또는 틈이면 지나갈) 시간.
        std::thread::sleep(Duration::from_millis(300));
    }));
    let forward = s.remote.open_forward("mini", echo, Some(port)).await;
    tokio::task::spawn_blocking(move || done.recv_timeout(Duration::from_secs(10)))
        .await
        .unwrap()
        .expect("the disconnect did not finish");
    assert_eq!(
        s.remote.status("mini"),
        RemoteStatus::Disconnected {
            by_user: true,
            error: None
        }
    );
    assert!(
        s.remote.forwards(None).is_empty(),
        "a forward outlived the disconnect: {:?}",
        s.remote.forwards(None)
    );
    if let Ok(forward) = &forward {
        assert!(
            forward.watch.borrow().is_none(),
            "the run forward stream did not end"
        );
    }
    drop(forward);
    port_is_free(port).await;
}

/// 19-v1-plan V1-07 · G3: 붙은 뒤 설정에 포워딩을 더하면(`config.changed`) 다음 붙음 없이 곧바로 듣는다. 붙을 때의 열기가 끝난
/// 것(첫 포워딩이 목록에 있음)을 본 뒤에 더한다 — 그 열기가 늦게 돌아 더한 것을 집어 가면 감시가 없어도 통과하므로.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_forward_added_to_the_settings_opens_on_the_current_link() {
    let s = setup();
    let echo = echo_server().await;
    let (first, added) = (free_port().await, free_port().await);
    let setting = |local_port| ForwardSetting {
        local_port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    };
    *lock(&s.fake.port_forwards) = vec![setting(first)];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    forwards_until(&s.remote, |f| f.len() == 1).await;
    *lock(&s.fake.port_forwards) = vec![setting(first), setting(added)];
    settings_changed(&s);
    let list = forwards_until(&s.remote, |f| f.len() == 2).await;
    assert_eq!(list[1].local_port, added);
    assert_eq!(list[1].origin, RemoteForwardOrigin::Settings);
    assert_eq!(list[1].state, RemoteForwardState::Listening);
    assert_eq!(round_trip(added, b"now").await, b"now");
    assert_eq!(
        s.fake.connects.load(Ordering::SeqCst),
        1,
        "it connected again"
    );
    // 한 번 더 바뀌어도 같은 것을 두 번 열지 않는다.
    settings_changed(&s);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(s.remote.forwards(None).len(), 2);
}

/// V1 실기 1회차 F-2: 앱은 Host 를 tokio 런타임 밖(`main` 스레드)에서 조립한다. 그때도 설정 바뀜을 구독해, 더한 포워딩을 지금
/// 링크에서 연다 — 구독이 「지금 런타임」 에 기대면 앱에서만 조용히 빠진다.
#[test]
fn a_forward_added_to_the_settings_opens_when_the_host_was_attached_outside_the_runtime() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    assert!(tokio::runtime::Handle::try_current().is_err());
    let s = setup_on(runtime.handle());
    runtime.block_on(async {
        let echo = echo_server().await;
        let (first, added) = (free_port().await, free_port().await);
        let setting = |local_port| ForwardSetting {
            local_port,
            remote_port: echo,
            remote_host: None,
            local_host: None,
        };
        *lock(&s.fake.port_forwards) = vec![setting(first)];
        let _use = s.remote.hold("mini").unwrap();
        until(&s.remote, connected).await;
        forwards_until(&s.remote, |f| f.len() == 1).await;
        *lock(&s.fake.port_forwards) = vec![setting(first), setting(added)];
        settings_changed(&s);
        let list = forwards_until(&s.remote, |f| f.len() == 2).await;
        assert_eq!(list[1].local_port, added);
        assert_eq!(round_trip(added, b"now").await, b"now");
    });
}

/// 19-v1-plan V1-07: 목록의 줄마다 이은 연결 수 · 두 방향 바이트. 연결 하나(5 바이트를 보내고 돌려받음) 뒤 1 · 10.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_forward_list_counts_connections_and_bytes() {
    let s = setup();
    let echo = echo_server().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let forward = s.remote.open_forward("mini", echo, Some(0)).await.unwrap();
    let info = forward.watch.borrow().clone().unwrap();
    assert_eq!((info.connections, info.bytes), (0, 0));
    assert_eq!(round_trip(info.local_port, b"hello").await, b"hello");
    let list = forwards_until(&s.remote, |f| f.len() == 1 && f[0].bytes == 10).await;
    assert_eq!(list[0].connections, 1);
}

/// 18-m7-plan G18: 실행 탭의 포워딩이 듣기를 연 뒤 · 표에 넣기 전에 링크가 끊겼다가 곧 다시 붙으면(상태는 다시 `connected`),
/// 옛 링크에서 연 것은 새 링크에 남지 않고 오류로 끝난다 — 판정이 상태가 아니라 링크 세대를 본다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_bound_before_a_quick_reconnect_is_not_kept_on_the_new_link() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let (entered, go) = gap(&s);
    let remote = s.remote.clone();
    let open = tokio::spawn(async move { remote.open_forward("mini", echo, Some(port)).await });
    entered.await.unwrap();
    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    until(&s.remote, connected).await;
    assert_eq!(s.fake.connects.load(Ordering::SeqCst), 2);
    go.send(()).unwrap();
    let result = open.await.unwrap();
    assert!(
        matches!(
            result,
            Err(ForwardOpenError::Remote(RemoteError::Conflict(_)))
        ),
        "the forward opened on the old link was kept: {:?}",
        result.as_ref().map(|f| f.id)
    );
    assert!(s.remote.forwards(None).is_empty());
    port_is_free(port).await;
}

/// 18-m7-plan G18: 설정의 포워딩이 듣기를 연 뒤 · 표에 넣기 전에 끊김 → 곧 다시 붙음이 끝나면, 옛 링크의 것은 버려지고 새 링크가
/// 같은 포트를 다시 열어 듣는다 — 옛 것이 아직 쥔 포트를 새 것이 `portInUse` 로 보지 않는다(한 호스트의 열기는 한 번에 하나).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_configured_forward_bound_before_a_quick_reconnect_is_opened_again_by_the_new_link() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    }];
    let (entered, go) = gap(&s);
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    entered.await.unwrap();
    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    until(&s.remote, connected).await;
    // 새 링크의 열기가 옛 것과 겹쳐 돌 틈.
    tokio::time::sleep(Duration::from_millis(100)).await;
    go.send(()).unwrap();
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert_eq!(list[0].state, RemoteForwardState::Listening, "{list:?}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(s.remote.forwards(None).len(), 1);
    assert_eq!(round_trip(port, b"new").await, b"new");
}

/// V1-07 리뷰 F1: 사람이 [끄기] 한 설정 포워딩은 그 링크 동안 설정이 바뀌어도(다른 파일 · `settings` 모두) 다시 열지 않는다. 같은
/// 바뀜에 더한 포워딩은 열린다(그것을 기다려 바뀜이 처리된 것을 안다). 다음에 붙을 때는 다시 연다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_configured_forward_turned_off_stays_off_until_the_next_connect() {
    let s = setup();
    let echo = echo_server().await;
    let (off, added) = (free_port().await, free_port().await);
    let setting = |local_port| ForwardSetting {
        local_port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    };
    *lock(&s.fake.port_forwards) = vec![setting(off)];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert!(s.remote.close_forward(list[0].id));
    assert!(s.remote.forwards(None).is_empty());

    *lock(&s.fake.port_forwards) = vec![setting(off), setting(added)];
    file_changed(&s, "keymap");
    settings_changed(&s);
    let list = forwards_until(&s.remote, |f| !f.is_empty()).await;
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(
        list[0].local_port, added,
        "the turned-off forward came back"
    );

    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    until(&s.remote, connected).await;
    let list = forwards_until(&s.remote, |f| f.len() == 2).await;
    assert!(list.iter().any(|f| f.local_port == off));
}

/// V1-07 델타 리뷰 F1-a: [끄기] 한 설정 포워딩을 설정에서 지웠다가 다시 넣으면 새 포워딩으로 보고 그 링크에서 연다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turned_off_forward_removed_and_added_back_opens_again() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let setting = ForwardSetting {
        local_port: port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    };
    *lock(&s.fake.port_forwards) = vec![setting.clone()];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert!(s.remote.close_forward(list[0].id));
    let before = s.fake.forward_reads.load(Ordering::SeqCst);
    lock(&s.fake.port_forwards).clear();
    settings_changed(&s);
    // 그 바뀜의 처리(정리 · 열기가 설정을 한 번씩 읽는다)가 끝난 뒤에 다시 넣는다.
    tokio::time::timeout(Duration::from_secs(10), async {
        while s.fake.forward_reads.load(Ordering::SeqCst) < before + 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the removal was not handled");
    *lock(&s.fake.port_forwards) = vec![setting];
    settings_changed(&s);
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert_eq!(list[0].state, RemoteForwardState::Listening);
    assert_eq!(round_trip(port, b"back").await, b"back");
}

/// V1-07 델타 리뷰 R5: `settings` 가 아닌 파일의 바뀜(키맵 등)은 설정 포워딩을 다시 읽지 않는다. 한 번의 `settings` 바뀜이 읽는 수를
/// 잰 뒤, 키맵 바뀜 + `settings` 바뀜이 같은 수만 읽는지 본다(거르기가 없으면 두 배).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_change_of_the_settings_file_rereads_the_forwards() {
    let s = setup();
    let echo = echo_server().await;
    let setting = |local_port| ForwardSetting {
        local_port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    };
    let (a, b, c) = (free_port().await, free_port().await, free_port().await);
    *lock(&s.fake.port_forwards) = vec![setting(a)];
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    forwards_until(&s.remote, |f| f.len() == 1).await;

    let before = s.fake.forward_reads.load(Ordering::SeqCst);
    *lock(&s.fake.port_forwards) = vec![setting(a), setting(b)];
    settings_changed(&s);
    forwards_until(&s.remote, |f| f.len() == 2).await;
    let one = s.fake.forward_reads.load(Ordering::SeqCst) - before;
    assert!(one > 0);

    let before = s.fake.forward_reads.load(Ordering::SeqCst);
    *lock(&s.fake.port_forwards) = vec![setting(a), setting(b), setting(c)];
    file_changed(&s, "keymap");
    settings_changed(&s);
    forwards_until(&s.remote, |f| f.len() == 3).await;
    assert_eq!(
        s.fake.forward_reads.load(Ordering::SeqCst) - before,
        one,
        "a keymap change reread the forwards"
    );
}

/// 버린 듣기 태스크가 소켓을 쥔 채 멈추게 한다(abort 뒤 닫힘이 늦는 것). 보내면 풀린다. 기다림이 시작되면 둘째가 풀린다.
fn linger(s: &Setup) -> (std::sync::mpsc::Sender<()>, oneshot::Receiver<()>) {
    let (release, rx) = std::sync::mpsc::channel();
    *lock(&s.remote.inner.forward_linger) = Some(rx);
    let (tx, waiting) = oneshot::channel();
    *lock(&s.remote.inner.forward_waiting) = Some(tx);
    (release, waiting)
}

/// V1-07 델타 리뷰 R1: 끊김이 닫은 설정 포워딩의 소켓이 아직 닫히지 않았으면, 다시 붙은 링크의 열기는 그것이 닫히기를 기다린 뒤
/// 같은 포트를 연다(`portInUse` 로 남지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reconnect_waits_for_the_socket_the_disconnect_closed() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: port,
        remote_port: echo,
        remote_host: None,
        local_host: None,
    }];
    let (release, waiting) = linger(&s);
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    forwards_until(&s.remote, |f| f.len() == 1).await;
    s.fake.last_link().drop_link();
    until(&s.remote, |st| !connected(st)).await;
    tokio::time::timeout(Duration::from_secs(10), waiting)
        .await
        .expect("the new link opened without waiting for the old socket")
        .unwrap();
    assert!(
        s.remote.forwards(None).is_empty(),
        "{:?}",
        s.remote.forwards(None)
    );
    release.send(()).unwrap();
    let list = forwards_until(&s.remote, |f| f.len() == 1).await;
    assert_eq!(list[0].state, RemoteForwardState::Listening, "{list:?}");
    assert_eq!(round_trip(port, b"again").await, b"again");
}

/// V1-07 델타 리뷰 R2: 실행 탭의 포워딩을 끄고 곧 같은 포트로 다시 열면, 끈 것의 소켓이 닫히기를 기다린 뒤 연다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_reopened_on_the_same_port_waits_for_the_old_socket() {
    let s = setup();
    let echo = echo_server().await;
    let port = free_port().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let (release, waiting) = linger(&s);
    let first = s
        .remote
        .open_forward("mini", echo, Some(port))
        .await
        .unwrap();
    // 듣기 태스크가 한 번 돌아 멈춤을 쥐게(돌기 전에 버리면 멈춤 없이 닫힌다).
    assert_eq!(round_trip(port, b"first").await, b"first");
    // 그 연결이 끝난 뒤에(받은 소켓도 같은 로컬 포트를 쓴다 — 이 시험은 듣는 소켓만 본다).
    forwards_until(&s.remote, |f| f.len() == 1 && f[0].bytes == 10).await;
    assert!(s.remote.close_forward(first.id));
    drop(first);
    let remote = s.remote.clone();
    let again = tokio::spawn(async move { remote.open_forward("mini", echo, Some(port)).await });
    tokio::time::timeout(Duration::from_secs(10), waiting)
        .await
        .expect("the second open did not wait for the old socket")
        .unwrap();
    release.send(()).unwrap();
    let again = again.await.unwrap();
    assert!(again.is_ok(), "{:?}", again.as_ref().err());
    assert_eq!(round_trip(port, b"run").await, b"run");
}

/// 19-v1-plan V1-32: 받은 연결이 살아 있는 실행 탭 포워딩을 끄고 곧바로 같은 포트로 다시 열 수 있다 — 끈 포워딩은 그 연결을 RST
/// 로 끊고(이쪽에 `TIME_WAIT` 를 남기지 않는다) 연결 소켓이 모두 닫힌 뒤에 끝나며, 다시 열기는 그것을 기다린다. 끊긴 연결은 열린 채
/// 남지 않는다. 남의 포트를 덮는 길(`SO_REUSEADDR`)은 쓰지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_forward_turned_off_with_a_live_connection_reopens_on_the_same_port() {
    let s = setup();
    let echo = echo_server().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let forward = s.remote.open_forward("mini", echo, Some(0)).await.unwrap();
    let info = forward.watch.borrow().clone().unwrap();
    let port = info.local_port;
    let mut live = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    live.write_all(b"hi").await.unwrap();
    let mut got = [0u8; 2];
    tokio::time::timeout(Duration::from_secs(10), live.read_exact(&mut got))
        .await
        .expect("no answer")
        .unwrap();

    assert!(s.remote.close_forward(info.id));
    drop(forward);
    let again = s.remote.open_forward("mini", echo, Some(port)).await;
    assert!(
        again.is_ok(),
        "could not reopen the port just turned off: {:?}",
        again.err()
    );
    let mut rest = Vec::new();
    let ended = tokio::time::timeout(Duration::from_secs(10), live.read_to_end(&mut rest)).await;
    assert!(
        ended.is_ok(),
        "the connection of the turned-off forward stayed open"
    );
    assert_eq!(round_trip(port, b"again").await, b"again");
    drop(again);
}

/// 원격 서버가 먼저 닫는 「원격」 — 받은 것을 한 번 돌려주고 닫는다.
#[cfg(unix)]
async fn answer_once_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 2];
                if socket.read_exact(&mut buf).await.is_ok() {
                    let _ = socket.write_all(&buf).await;
                }
            });
        }
    });
    port
}

/// 19-v1-plan V1-32: 끄기 전에 이미 끝난 연결 중 이쪽이 먼저 닫은 것(원격 서버가 먼저 닫아 이쪽이 FIN 을 먼저 보냄)은 그 로컬
/// 포트에 `TIME_WAIT` 를 남긴다 — 그 포트를 곧바로 다시 열면 덮지 않고, 「쓰는 중」 대신 「방금 이 컴퓨터의 포워딩이 쓰던 포트」
/// 로 알린다(실행 탭 · 설정 둘 다). Windows 는 `TIME_WAIT` 가 다시 묶기를 막지 않을 수 있어 Unix 만.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_port_left_in_time_wait_is_told_as_just_used() {
    let s = setup();
    let server = answer_once_server().await;
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let forward = s
        .remote
        .open_forward("mini", server, Some(0))
        .await
        .unwrap();
    let info = forward.watch.borrow().clone().unwrap();
    let port = info.local_port;
    {
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        client.write_all(b"hi").await.unwrap();
        let mut got = Vec::new();
        tokio::time::timeout(Duration::from_secs(10), client.read_to_end(&mut got))
            .await
            .expect("the remote did not close")
            .unwrap();
        assert_eq!(got, b"hi");
    }
    // 연결이 끝났다(가짜 포워더는 끝날 때 바이트를 센다).
    forwards_until(&s.remote, |f| f.iter().any(|f| f.bytes == 4)).await;
    assert!(s.remote.close_forward(info.id));
    drop(forward);

    let err = s
        .remote
        .open_forward("mini", server, Some(port))
        .await
        .err()
        .expect("the port in TIME_WAIT was covered");
    assert_eq!(err, ForwardOpenError::PortRecentlyUsed(port));
    assert!(err.to_string().contains("try again in a moment"), "{err}");

    // V1-32 리뷰 R5: 그 사이 다른 프로그램이 그 포트로 들으면 「방금 쓰던 포트」 가 아니라 「쓰는 중」 이다. 그 프로그램은 `[::1]`
    // 로 듣는다 — Linux 는 `SO_REUSEADDR` 없이 묶었던 소켓의 `TIME_WAIT` 위에 같은 주소를 다시 묶지 못한다(남이 `SO_REUSEADDR`
    // 를 켜도 `EADDRINUSE`, CI run 47308333863). macOS 는 묶인다. `::1` 은 두 OS 모두 묶이고 포워딩의 듣기 확인도 그 주소를 본다.
    {
        let other = TcpListener::bind(("::1", port)).await.unwrap();
        let err = s
            .remote
            .open_forward("mini", server, Some(port))
            .await
            .err()
            .expect("covered a port another program listens on");
        assert_eq!(err, ForwardOpenError::PortInUse(port));
        drop(other);
    }

    *lock(&s.fake.port_forwards) = vec![ForwardSetting {
        local_port: port,
        remote_port: server,
        remote_host: None,
        local_host: None,
    }];
    settings_changed(&s);
    let list = forwards_until(&s.remote, |f| !f.is_empty()).await;
    assert!(
        matches!(
            &list[0].state,
            RemoteForwardState::Failed { error } if error.kind == RemoteForwardFailureKind::PortRecentlyUsed
        ),
        "{:?}",
        list[0]
    );
}

/// V1-32 리뷰 F1: 제 길로 끝난 포워딩 연결은 RST 가 아니라 보통으로 닫힌다 — 이쪽이 답을 다 넘기고 연결 태스크가 끝났는데 답의
/// 일부가 아직 보내기 버퍼에 있어도(클라이언트가 읽지 않았다) 클라이언트는 답을 모두 받고 EOF 를 본다. RST(`SO_LINGER = 0`)로
/// 닫으면 보내기 버퍼의 바이트를 버리고 클라이언트는 `ConnectionReset` 을 본다. 가짜 포워더가 보내기 버퍼를 꽉 채운 뒤 끝난다
/// (`FILL_PORT`) — 버퍼 크기를 짐작하지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_forwarded_connection_that_ends_on_its_own_closes_without_losing_bytes() {
    let s = setup();
    let _use = s.remote.hold("mini").unwrap();
    until(&s.remote, connected).await;
    let forward = s
        .remote
        .open_forward("mini", crate::tests::FILL_PORT, Some(0))
        .await
        .unwrap();
    let port = forward.watch.borrow().clone().unwrap().local_port;

    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    // 연결 태스크가 끝날 때까지(가짜 포워더는 끝날 때 쓴 바이트를 센다) 읽지 않는다.
    let list = forwards_until(&s.remote, |f| f.iter().any(|f| f.bytes > 0)).await;
    let written = list[0].bytes;
    let mut got = Vec::new();
    let read = tokio::time::timeout(Duration::from_secs(10), client.read_to_end(&mut got))
        .await
        .expect("the answer did not end");
    assert!(read.is_ok(), "the connection was reset: {read:?}");
    assert_eq!(got.len() as u64, written);
    drop(forward);
}

/// 다른 창 수는 창마다 하나다(V1 실기 1회차 후속 A): 한 창이 문서 링크(`remote.connect`)와 포워딩(`remote.forward.open`)을 함께
/// 쥐어도 웰컴 창이 읽는 「다른 창」 은 1 이고, 그 창 자신이 읽으면 0 이다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_window_holding_the_link_and_a_forward_counts_as_one_other_window() {
    let s = setup();
    let registered = s.remote.clone();
    let host = LocalHost::builder("local")
        .methods(move |r| methods::register(r, &registered))
        .build();
    let open = |window: &'static str| {
        host.connect(pw_rpc::Caller {
            role: pw_rpc::Role::Owner,
            scope: pw_rpc::ConnectionScope::Host,
            window: Some(window.into()),
        })
    };
    let document = open("project-1").await.unwrap();
    document.sink.send(serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "remote.connect", "params": { "name": "mini" }
    }));
    until(&s.remote, connected).await;
    let echo = echo_server().await;
    let forward = open("project-1").await.unwrap();
    forward.sink.send(serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "remote.forward.open",
        "params": { "name": "mini", "remotePort": echo, "localPort": 0 }
    }));
    forwards_until(&s.remote, |f| f.len() == 1).await;

    let others = |window: &'static str| {
        let open = &open;
        async move {
            let mut conn = open(window).await.unwrap();
            conn.sink.send(serde_json::json!({
                "jsonrpc": "2.0", "id": 1, "method": "remote.hosts.list", "params": null
            }));
            loop {
                let frame = conn.source.recv().await.unwrap();
                if frame.get("id") == Some(&serde_json::json!(1)) {
                    return frame["result"]["hosts"][0]["otherWindows"].clone();
                }
            }
        }
    };
    assert_eq!(others("welcome").await, serde_json::json!(1));
    assert_eq!(others("project-1").await, serde_json::json!(0));
    drop((document, forward));
}
