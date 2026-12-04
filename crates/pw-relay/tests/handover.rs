//! 판이 갈린 데몬 둘의 직접 연결 포트(19-v1-plan V1-08 · 18 G5): 새 판이 옛 판에 `handover` 를 보내 그 포트를 넘겨받는다. 넘겨받는
//! 동안 옛 판의 SSH 링크(소켓 쪽)는 끊기지 않는다. 시험은 시간으로 짐작하지 않는다 — 옛 판의 답(포트가 빈 뒤 온다)과 새 판의 듣기
//! 상태 · 링크가 붙는 사건을 기다린다. 받는 쪽은 시험용 루프백에 묶는다(고르기는 `pw_relay::listen` 이 루프백을 늘 뺀다).

#![cfg(unix)]

use std::net::{IpAddr, Ipv4Addr};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use pw_core::config::AppPaths;
use pw_core::{BoxFuture, Connection, Host, HostError, LocalHost};
use pw_link::quic::QuicTransport;
use pw_link::{
    DesktopIdentity, DeviceKey, Expect, LinkLimits, Pairing, PairingTable, RelayIdentity,
    RelayParts, RemoteHost, SecuredTransport, Transport, Versions,
};
use pw_relay::codes::{FileCodeBook, system_clock};
use pw_relay::command::NotYet;
use pw_relay::config::IdleConfig;
use pw_relay::daemon::{Activity, Daemon, DaemonParts, Ended, MAX_UNPROVEN};
use pw_relay::handover::{self, HANDOVER_TIMEOUT, Older, Outcome};
use pw_relay::listen::{Interfaces, ListenConfig, ListenState};
use pw_rpc::{Caller, Role};
use serde_json::json;
use tokio_util::sync::CancellationToken;

const WAIT: Duration = Duration::from_secs(10);
const LOCAL: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

struct Counting {
    inner: LocalHost,
    connects: AtomicUsize,
}

impl Host for Counting {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn connect(&self, caller: Caller) -> BoxFuture<'_, Result<Connection, HostError>> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        self.inner.connect(caller)
    }
}

struct Idle;

impl Activity for Idle {
    fn runs(&self) -> usize {
        0
    }

    fn terminals(&self) -> usize {
        0
    }

    fn stop_language_servers(
        &self,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = usize> + Send + '_>> {
        Box::pin(async { 0 })
    }
}

/// 두 데몬이 함께 쓰는 Relay 경로(같은 사용자 · 같은 `$STATE/relay`).
struct Machine {
    _root: tempfile::TempDir,
    paths: AppPaths,
    temp: std::path::PathBuf,
}

fn machine() -> Machine {
    let root = tempfile::tempdir().unwrap();
    let base = root.path();
    for dir in ["config", "data", "state", "cache", "tmp"] {
        std::fs::create_dir_all(base.join(dir)).unwrap();
        std::fs::set_permissions(
            base.join(dir),
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .unwrap();
    }
    Machine {
        paths: AppPaths {
            config: base.join("config"),
            data: base.join("data"),
            state: base.join("state"),
            cache: base.join("cache"),
        },
        temp: base.join("tmp"),
        _root: root,
    }
}

/// 한 판의 데몬 — 소켓(SSH 길)에서 받고, 그 판 이름의 소켓 자리를 쥔다.
struct Relay {
    version: &'static str,
    daemon: Daemon,
    host: Arc<Counting>,
    key: Arc<DeviceKey>,
    pairings: PairingTable,
    listen: ListenState,
    data: std::path::PathBuf,
    ended: tokio::task::JoinHandle<Ended>,
    stop: CancellationToken,
}

fn versions(version: &str) -> Versions {
    Versions::new(version, "dev")
}

fn relay(m: &Machine, version: &'static str, idle: IdleConfig) -> Relay {
    let host = Arc::new(Counting {
        inner: LocalHost::new("local"),
        connects: AtomicUsize::new(0),
    });
    let key = Arc::new(DeviceKey::generate().unwrap());
    let pairings = PairingTable::new(Vec::new());
    let daemon = Daemon::new(DaemonParts {
        link: RelayParts {
            identity: Arc::new(RelayIdentity {
                key: Arc::clone(&key),
                versions: versions(version),
            }),
            pairings: pairings.clone(),
            host: Arc::clone(&host) as Arc<dyn Host>,
            limits: LinkLimits::default(),
            resumes: pw_link::Resumes::default(),
        },
        activity: Arc::new(Idle),
        narrow: Arc::new(NotYet),
        idle,
        name: None,
        max_unproven: MAX_UNPROVEN,
    });
    let uid = pw_relay::socket::current_uid();
    let endpoint = pw_relay::socket::endpoint(&m.paths, "dev", version, &m.temp, uid).unwrap();
    let lock = pw_relay::socket::lock(&endpoint, uid).unwrap().unwrap();
    let listener = pw_relay::socket::bind(&endpoint, uid, &lock).unwrap();
    let stop = CancellationToken::new();
    let ended = tokio::spawn({
        let (daemon, stop) = (daemon.clone(), stop.clone());
        async move {
            let _lock = lock;
            daemon.run(listener, stop).await
        }
    });
    let data = m.paths.data.join(version);
    std::fs::create_dir_all(&data).unwrap();
    std::fs::set_permissions(&data, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    Relay {
        version,
        daemon,
        host,
        key,
        pairings,
        listen: ListenState::default(),
        data,
        ended,
        stop,
    }
}

impl Relay {
    /// 직접 연결 듣기(루프백 · `port`)를 띄운다.
    fn listen(&self, port: u16) -> tokio::task::JoinHandle<()> {
        self.listen_counted(port, Arc::default())
    }

    /// [`Relay::listen`] 과 같고, 인터페이스를 읽을 때마다(`pick`) `scans` 를 하나 올린다.
    fn listen_counted(&self, port: u16, scans: Arc<AtomicUsize>) -> tokio::task::JoinHandle<()> {
        let codes: Arc<dyn pw_link::CodeBook> = Arc::new(FileCodeBook::new(
            self.data.clone(),
            Some(self.pairings.clone()),
            system_clock(),
        ));
        tokio::spawn(pw_relay::direct::run_on(
            self.daemon.clone(),
            ListenConfig {
                port,
                interfaces: vec![Interfaces::Lan],
                advertise: false,
            },
            codes,
            self.listen.clone(),
            move || {
                scans.fetch_add(1, Ordering::SeqCst);
                (Vec::new(), vec![LOCAL])
            },
        ))
    }

    fn listening(&self) -> Vec<String> {
        self.listen.get().map(|l| l.addresses).unwrap_or_default()
    }

    fn pair(&self) -> Arc<DeviceKey> {
        let desktop = Arc::new(DeviceKey::generate().unwrap());
        self.pairings.upsert(Pairing {
            key: desktop.public(),
            role: Role::Owner,
            name: "mac".into(),
        });
        desktop
    }

    fn identity(&self, desktop: &Arc<DeviceKey>) -> Arc<DesktopIdentity> {
        Arc::new(DesktopIdentity {
            key: Arc::clone(desktop),
            versions: versions(self.version),
        })
    }

    /// SSH 로 붙은 Desktop 의 링크(`proxy` 가 데몬 소켓에 잇는 길 — 여기서는 메모리 전송으로 `Daemon::accept`).
    fn over_ssh(&self) -> RemoteHost {
        let desktop = self.pair();
        let (transport, acceptor) = pw_link::transport::memory(1024 * 1024);
        let daemon = self.daemon.clone();
        tokio::spawn(async move {
            while let Some(stream) = acceptor.accept().await {
                daemon.accept(stream);
            }
        });
        RemoteHost::new(
            "mini",
            Arc::new(transport) as Arc<dyn Transport>,
            self.identity(&desktop),
            Expect::Machine(self.key.id()),
            LinkLimits::default(),
        )
    }

    /// 직접 연결(QUIC + Noise)로 붙은 Desktop 의 링크.
    fn direct(&self, port: u16) -> RemoteHost {
        let desktop = self.pair();
        RemoteHost::new(
            "mini",
            Arc::new(SecuredTransport::new(
                QuicTransport::new(LOCAL.to_string(), port),
                Arc::clone(&desktop),
            )),
            self.identity(&desktop),
            Expect::Machine(self.key.id()),
            LinkLimits::default(),
        )
    }
}

/// 비어 있는 UDP 포트 하나(UDP 는 닫으면 곧 빈다 — `TIME_WAIT` 가 없다).
fn free_port() -> u16 {
    std::net::UdpSocket::bind((LOCAL, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn eventually(what: &str, mut check: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + WAIT;
    while !check() {
        assert!(tokio::time::Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn ping(remote: &RemoteHost) {
    let mut conn = remote.connect(Caller::new(Role::Owner)).await.unwrap();
    conn.sink
        .send(json!({"jsonrpc": "2.0", "id": 1, "method": "host.ping"}));
    let reply = tokio::time::timeout(WAIT, conn.source.recv())
        .await
        .expect("no answer over the link")
        .expect("the link closed");
    assert_eq!(reply["id"], json!(1));
}

/// 18 G5 · V1-08 완료 기준: 옛 판(1.0.0)이 직접 연결 포트를 쥐고 SSH 링크 하나가 붙어 있다. 새 판(2.0.0)이 떠서 넘겨받으면 그 포트의
/// 직접 연결은 새 판에 닿고, 옛 판의 SSH 링크는 그대로 RPC 가 오간다. 넘겨받기를 걷으면 새 판은 그 포트를 묶지 못해 이 시험이
/// 실패한다(옛 판은 유휴로 끝날 때까지 놓지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_newer_relay_takes_the_direct_port_and_the_ssh_link_stays() {
    let m = machine();
    let port = free_port();
    let old = relay(&m, "1.0.0", IdleConfig::default());
    let _old_direct = old.listen(port);
    let held = format!("{LOCAL}:{port}");
    eventually("the old relay listens", || {
        old.listening() == [held.clone()]
    })
    .await;
    let ssh = old.over_ssh();
    ssh.attach().await.unwrap();
    ping(&ssh).await;
    // 옛 판에 직접 연결 링크도 하나 붙어 있다 — 포트를 놓으면 끊긴다(QUIC 연결은 그 UDP 포트 위에 있다). 옛 판은 연결이 끝맺고
    // 포트가 빈 뒤에야 답한다.
    let old_direct_link = old.direct(port);
    old_direct_link.attach().await.unwrap();
    ping(&old_direct_link).await;

    let new = relay(&m, "2.0.0", IdleConfig::default());
    let uid = pw_relay::socket::current_uid();
    let older = handover::older_daemons(&m.paths, "dev", "2.0.0", &m.temp, uid);
    assert_eq!(
        older.iter().map(|o| o.version.as_str()).collect::<Vec<_>>(),
        ["1.0.0"]
    );
    let outcomes = handover::take_over(&older, uid, &versions("2.0.0"), HANDOVER_TIMEOUT).await;
    let [Outcome::Released(body)] = outcomes.as_slice() else {
        panic!("{outcomes:?}");
    };
    assert_eq!(body["released"], json!([held]));
    assert_eq!(body["steppedDown"], json!(false));
    assert!(
        old.listening().is_empty(),
        "the old relay still says it listens"
    );

    // 새 판은 옛 판의 답을 받은 곧바로 묶는다 — 다시 읽기(10초)를 기다리지 않는다. 시간으로 가르지 않고 사건으로 가른다: 첫 읽기
    // 뒤 듣거나, 두 번째 읽기가 시작되기를 기다려 첫 읽기에서 묶었는지 본다(리뷰 권고 5).
    let scans = Arc::new(AtomicUsize::new(0));
    let _new_direct = new.listen_counted(port, Arc::clone(&scans));
    let first_scan = || scans.load(Ordering::SeqCst);
    let deadline = tokio::time::Instant::now() + pw_relay::listen::RESCAN_EVERY * 3;
    while new.listening().is_empty() && first_scan() < 2 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the newer relay neither listened nor scanned again"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        (first_scan(), new.listening()),
        (1, vec![held.clone()]),
        "the newer relay did not take the port on its first scan"
    );
    let direct = new.direct(port);
    direct.attach().await.unwrap();
    ping(&direct).await;
    assert_eq!(new.host.connects.load(Ordering::SeqCst), 1);

    // 옛 판의 SSH 링크는 넘겨받는 동안에도 그 뒤에도 붙어 있다.
    ping(&ssh).await;
    assert_eq!(old.host.connects.load(Ordering::SeqCst), 3);
    old.stop.cancel();
    new.stop.cancel();
}

/// 상주하던 옛 판은 넘겨준 뒤 상주에서 내려와 유휴 규칙으로 끝난다(새 판이 진입점으로 상주를 잇는다 — 18 G4). 내려오지 않으면 끝나지
/// 않아 이 시험이 실패한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resident_older_relay_steps_down_and_ends_when_idle() {
    let m = machine();
    let short = IdleConfig {
        exit_after: Duration::from_millis(200),
        stop_lsp_after: Duration::from_millis(200),
    };
    let old = relay(&m, "1.0.0", short);
    old.daemon.stay_resident();
    let uid = pw_relay::socket::current_uid();
    let older = handover::older_daemons(&m.paths, "dev", "2.0.0", &m.temp, uid);
    let outcomes = handover::take_over(&older, uid, &versions("2.0.0"), HANDOVER_TIMEOUT).await;
    let [Outcome::Released(body)] = outcomes.as_slice() else {
        panic!("{outcomes:?}");
    };
    // 듣기를 띄우지 않았다 — 놓을 주소가 없다.
    assert_eq!(body["released"], json!([]));
    assert_eq!(body["steppedDown"], json!(true));
    assert!(!old.daemon.is_resident());
    let ended = tokio::time::timeout(WAIT, old.ended)
        .await
        .expect("the stepped-down relay did not end on the idle exit")
        .unwrap();
    assert_eq!(ended, Ended::Idle);
}

/// 더 높은 판이 아니면(같은 판 · 낮은 판 · 다른 채널) 놓지 않는다 — 옛 판 Desktop 이 띄운 옛 판 데몬이 포트를 되가져가지 못한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_newer_relay_of_the_same_channel_takes_the_port() {
    let m = machine();
    let port = free_port();
    let relay_1 = relay(&m, "1.0.0", IdleConfig::default());
    relay_1.daemon.stay_resident();
    let _direct = relay_1.listen(port);
    eventually("the relay listens", || relay_1.listening().len() == 1).await;
    let uid = pw_relay::socket::current_uid();
    let me = [Older {
        version: "1.0.0".into(),
        socket: pw_relay::socket::endpoint(&m.paths, "dev", "1.0.0", &m.temp, uid).unwrap(),
    }];
    for (asker, why) in [
        (versions("1.0.0"), "not newer"),
        (versions("0.9.0"), "not newer"),
        (Versions::new("2.0.0", "stable"), "channel"),
    ] {
        let outcomes = handover::take_over(&me, uid, &asker, HANDOVER_TIMEOUT).await;
        let [Outcome::Refused(message)] = outcomes.as_slice() else {
            panic!("{outcomes:?}");
        };
        assert!(message.contains(why), "{message}");
    }
    assert_eq!(relay_1.listening().len(), 1);
    assert!(relay_1.daemon.is_resident());
    relay_1.stop.cancel();
}

/// 옛 판이 답하지 않으면 시한에 기다리기를 그친다(새 판은 그대로 뜬다 — 다시 읽기마다 묶어 본다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_silent_older_relay_is_given_up_at_the_deadline() {
    let m = machine();
    let uid = pw_relay::socket::current_uid();
    let path = pw_relay::socket::endpoint(&m.paths, "dev", "1.0.0", &m.temp, uid).unwrap();
    let lock = pw_relay::socket::lock(&path, uid).unwrap().unwrap();
    // 받기는 하되 답하지 않는 데몬.
    let listener = pw_relay::socket::bind(&path, uid, &lock).unwrap();
    let silent = tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok(stream) = listener.accept().await {
            held.push(stream);
        }
    });
    let older = handover::older_daemons(&m.paths, "dev", "2.0.0", &m.temp, uid);
    assert_eq!(older.len(), 1);
    let outcomes =
        handover::take_over(&older, uid, &versions("2.0.0"), Duration::from_millis(300)).await;
    assert_eq!(outcomes, [Outcome::Silent]);
    silent.abort();
}

/// 넘겨받을 데몬 찾기: 같은 채널 · 더 낮은 판 · 데몬 자리를 쥔 것만. 자리를 놓은(끝난) 데몬의 남은 소켓 파일 · 높은 판 · 다른 채널은
/// 빠진다.
#[test]
fn only_live_older_daemons_of_this_channel_are_asked() {
    let m = machine();
    let uid = pw_relay::socket::current_uid();
    let mut locks = Vec::new();
    let mut place = |channel: &str, version: &str, live: bool| {
        let path = pw_relay::socket::endpoint(&m.paths, channel, version, &m.temp, uid).unwrap();
        let lock = pw_relay::socket::lock(&path, uid).unwrap().unwrap();
        std::fs::write(&path, b"").unwrap();
        if live {
            locks.push(lock);
        }
    };
    place("dev", "0.9.0", true);
    place("dev", "1.5.0", false);
    place("dev", "3.0.0", true);
    place("stable", "0.1.0", true);
    place("dev", "1.0.0-beta.1", true);
    let older = handover::older_daemons(&m.paths, "dev", "2.0.0", &m.temp, uid);
    let found: Vec<&str> = older.iter().map(|o| o.version.as_str()).collect();
    assert_eq!(found, ["0.9.0", "1.0.0-beta.1"]);
    assert!(
        older
            .iter()
            .all(|o| o.socket.parent() == Some(Path::new(&m.paths.state)))
    );
}
