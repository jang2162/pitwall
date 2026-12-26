//! Desktop 의 다른 머신 부품(18-m7-plan M7-18, 메인 판정): 사람에게 묻는 질문이 필요한 링크는 열지 않는다 — 가짜 ssh 백엔드의
//! 붙기는 한 번도 불리지 않고(그래서 askpass 질문이 0) 「Pitwall 에서 먼저 연결하라」 로 끝난다. 조용히 붙는 링크(ssh 공유 연결이
//! 살아 있음)는 열고 세션이 사는 동안 쥐었다가 놓는다. 실제 SSH 는 쓰지 않는다.

use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use pw_core::config::AppPaths;
use pw_core::{EventBus, Host, LocalHost};
use pw_remote::{
    Backend, Backoff, ConnectError, HostEntry, Link, PROMPTS_KEY, Progress, RemoteHostSource,
};
use serde_json::Value;
use tokio::sync::oneshot;

use super::*;

const MINI: &str = "SHA256:mini";

/// 가짜 ssh: `check` 는 정한 답, `connect` 는 센 뒤 링크를 낸다(진짜로는 여기서 암호 · 호스트 키를 물을 수 있다).
struct FakeSsh {
    master: Option<bool>,
    /// 있으면 `check` 가 들어왔다고 알리고 풀릴 때까지 기다린다(경합 끼워 넣기 — 18-m7-plan B7).
    check_gate: Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>,
    connects: AtomicUsize,
    closed: Mutex<Vec<oneshot::Sender<String>>>,
    paths: AppPaths,
}

impl Backend for FakeSsh {
    fn hosts(&self, _settings: Option<&Value>) -> (Vec<HostEntry>, Vec<String>) {
        (
            vec![HostEntry {
                name: "mini".into(),
                host: "mini.local".into(),
                user: None,
                port: None,
                source: RemoteHostSource::SshConfig,
                ssh_args: Vec::new(),
                direct: None,
                ssh: true,
                access: Default::default(),
            }],
            Vec::new(),
        )
    }

    fn connect<'a>(
        &'a self,
        _entry: &'a HostEntry,
        _expect: Option<&'a str>,
        _progress: &'a (dyn Fn(Progress) + Send + Sync),
    ) -> BoxFuture<'a, Result<Link, ConnectError>> {
        Box::pin(async move {
            self.connects.fetch_add(1, Ordering::SeqCst);
            let (tx, rx) = oneshot::channel();
            self.closed.lock().unwrap().push(tx);
            let host: Arc<dyn Host> =
                Arc::new(LocalHost::builder(MINI).config(self.paths.clone()).build());
            Ok(Link {
                host,
                machine: MINI.into(),
                closed: Box::pin(async move { rx.await.unwrap_or_else(|_| "closed".into()) }),
                resuming: None,
                close: Box::new(|| {}),
            })
        })
    }

    fn check<'a>(&'a self, _entry: &'a HostEntry) -> BoxFuture<'a, Option<bool>> {
        let master = self.master;
        let gate = self.check_gate.lock().unwrap().take();
        Box::pin(async move {
            if let Some((entered, go)) = gate {
                let _ = entered.send(());
                let _ = go.await;
            }
            master
        })
    }
}

struct Fixture {
    _tmp: tempfile::TempDir,
    registry: Registry,
    remote: RemoteHosts,
    router: Arc<HostRouter>,
    ssh: Arc<FakeSsh>,
    /// 원격 askpass 질문을 듣는 창(열려 있으면 질문이 여기 보인다).
    _prompts: pw_git::write::Listener,
}

/// `runtime`: 원격 호스트 관리자가 설정 바뀜을 따라갈 런타임(`RemoteHosts::attach_host` — V1 실기 1회차 F-2). 앱처럼 런타임 밖에서
/// 붙이는 시험은 만든 런타임의 핸들을 넘긴다.
fn fixture(runtime: &tokio::runtime::Handle, master: Option<bool>, remembered: bool) -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(tmp.path());
    let bus = EventBus::new(64);
    let registry = Registry::new(paths.clone(), None, bus.clone());
    if remembered {
        registry.remember_remote_machine("mini", MINI).unwrap();
    }
    let router = Arc::new(HostRouter::new());
    let remote = RemoteHosts::new(Backoff::default());
    remote.attach_host(Some(registry.clone()), bus, None, runtime);
    remote.attach_router(Arc::clone(&router));
    let ssh = Arc::new(FakeSsh {
        master,
        check_gate: Mutex::default(),
        connects: AtomicUsize::new(0),
        closed: Mutex::default(),
        paths: AppPaths::under(&tmp.path().join("remote")),
    });
    remote.attach_backend(ssh.clone());
    let prompts = remote.prompts().listen(PROMPTS_KEY);
    Fixture {
        _tmp: tmp,
        registry,
        remote,
        router,
        ssh,
        _prompts: prompts,
    }
}

impl Fixture {
    fn machines(&self) -> DesktopMachines {
        DesktopMachines::new(
            self.registry.clone(),
            Some(self.remote.clone()),
            Arc::clone(&self.router),
        )
        .with_wait(Duration::from_secs(10))
    }

    fn connects(&self) -> usize {
        self.ssh.connects.load(Ordering::SeqCst)
    }
}

fn needs_person(r: Result<MachineLink, MachineError>) -> String {
    match r {
        Err(MachineError::NeedsPerson(m)) => m,
        Err(other) => panic!("expected NeedsPerson, got {other:?}"),
        Ok(_) => panic!("expected NeedsPerson, got a link"),
    }
}

#[tokio::test]
async fn a_link_that_may_ask_a_person_is_not_opened() {
    for master in [Some(false), None] {
        let f = fixture(&tokio::runtime::Handle::current(), master, true);
        let message = needs_person(f.machines().connect(MINI).await);
        assert!(
            message.contains("connect to `mini` in Pitwall first"),
            "{message}"
        );
        assert_eq!(f.connects(), 0, "ssh 를 띄웠다 — 질문이 나올 수 있다");
        assert_eq!(f.remote.prompts().pending(), 0, "askpass 질문이 떴다");
        assert_eq!(f.remote.status("mini"), RemoteStatus::idle());
        assert!(
            f.router
                .connect(&Target::HostId(MINI.into()), Caller::agent(Role::Owner))
                .await
                .is_err()
        );
    }
}

#[tokio::test]
async fn a_machine_never_connected_or_disconnected_by_a_person_is_not_opened() {
    // 처음 보는 머신(기억한 머신 id 없음) — 그 키를 사람이 믿은 적이 없다.
    let f = fixture(&tokio::runtime::Handle::current(), Some(true), false);
    needs_person(f.machines().connect(MINI).await);
    assert_eq!(f.connects(), 0);

    // 사람이 끊어 둔 호스트는 에이전트가 다시 붙이지 않는다.
    let f = fixture(&tokio::runtime::Handle::current(), Some(true), true);
    f.remote.disconnect("mini").unwrap();
    let message = needs_person(f.machines().connect(MINI).await);
    assert!(message.contains("disconnected in Pitwall"), "{message}");
    assert_eq!(f.connects(), 0);
}

/// 18-m7-plan B7: 링크가 없어 ssh 공유 연결을 보는(`check`) 동안 사람이 끊으면, 그 뒤 에이전트가 링크를 다시 열지 않는다 — 상태를 본
/// 것은 `check` 앞이다. 끊음 판정이 쥐기와 같은 잠금 안에 있어야 지켜진다.
#[tokio::test]
async fn a_person_disconnecting_while_the_agent_checks_is_not_undone() {
    let f = fixture(&tokio::runtime::Handle::current(), Some(true), true);
    let (entered_tx, entered) = oneshot::channel();
    let (go, go_rx) = oneshot::channel();
    *f.ssh.check_gate.lock().unwrap() = Some((entered_tx, go_rx));
    let machines = f.machines();
    let connect = tokio::spawn(async move { machines.connect(MINI).await });
    entered.await.unwrap();
    f.remote.disconnect("mini").unwrap();
    go.send(()).unwrap();
    let message = needs_person(connect.await.unwrap());
    assert!(message.contains("disconnected in Pitwall"), "{message}");
    assert_eq!(f.connects(), 0, "사람이 끊은 링크를 다시 열었다");
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 0);
    assert_eq!(
        f.remote.status("mini"),
        RemoteStatus::Disconnected {
            by_user: true,
            error: None
        }
    );
}

#[tokio::test]
async fn a_quiet_link_is_opened_for_the_session_and_released_with_it() {
    let f = fixture(&tokio::runtime::Handle::current(), Some(true), true);
    let link = f
        .machines()
        .connect(MINI)
        .await
        .expect("a quiet link opens");
    assert_eq!(f.connects(), 1);
    assert_eq!(
        f.remote.status("mini"),
        RemoteStatus::Connected {
            machine: MINI.into()
        }
    );
    assert_eq!(f.remote.prompts().pending(), 0);
    // 원격 호스트 패널의 「에이전트 세션이 쓰는 중」(18-m7-plan M7-29).
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 1);
    drop(link);
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 0);
    // 쓰는 것이 없으니 링크를 닫는다(D56 「쓰는 머신만」).
    assert_eq!(f.remote.status("mini"), RemoteStatus::idle());
}

#[tokio::test]
async fn a_connected_machine_is_held_without_a_new_link() {
    let f = fixture(&tokio::runtime::Handle::current(), None, true);
    // 사람이 붙인 링크(창이 쓰는 중).
    let window = f.remote.hold("mini").unwrap();
    let mut status = f.remote.watch("mini");
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| matches!(s, RemoteStatus::Connected { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    let link = f.machines().connect(MINI).await.expect("held");
    assert_eq!(f.connects(), 1, "새 링크를 열었다");
    assert_eq!(
        f.remote.list().hosts[0].agent_sessions,
        1,
        "창의 쓰기는 세지 않는다"
    );
    drop(window);
    assert!(
        matches!(f.remote.status("mini"), RemoteStatus::Connected { .. }),
        "세션이 쥐는 동안 링크가 남는다"
    );
    drop(link);
    assert_eq!(f.remote.status("mini"), RemoteStatus::idle());
}

// 런타임 밖에서 붙인다 — 앱은 `main` 스레드(런타임 밖)에서 Host 를 조립한다(V1 실기 1회차 F-2, CONTRIBUTING 「명령」).
#[test]
fn machine_names_are_this_desktops_aliases_and_bundles_take_desktop_ids_only() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    assert!(tokio::runtime::Handle::try_current().is_err());
    let f = fixture(runtime.handle(), None, true);
    let machines = f.machines();
    assert_eq!(machines.machine_id("mini").as_deref(), Some(MINI));
    assert_eq!(machines.machine_id(MINI).as_deref(), Some(MINI));
    assert_eq!(machines.machine_id("box"), None);
    assert_eq!(machines.machine_name(MINI).as_deref(), Some("mini"));
    assert_eq!(machines.machine_name("SHA256:other"), None);
    // 레지스트리에 없는 id(다른 머신의 프로젝트 id 따위)는 묶음이 없다.
    assert_eq!(machines.bundle("0123456789abcdef").unwrap(), None);
    assert_eq!(machines.bundle("b-0123456789abcdef").unwrap(), None);
}

/// 기억한 머신 id 가 바뀐 뒤(이 호스트 이름이 이제 다른 머신 `OTHER` 를 기억) 링크 상태가 아직 옛 머신 `MINI` 를 말하는 꼴 — 진짜 ssh
/// 백엔드는 핸드셰이크에서 기억한 id 를 견주지만 가짜는 보지 않아, `DesktopMachines` 자신의 머신 일치 검사만 남는다(18-m7-plan C1).
const OTHER: &str = "SHA256:other";

/// 사람이 붙여 둔 링크가 다른 머신으로 답하고 있으면 에이전트는 그 링크를 쥐지 않고 사람에게 넘긴다 — 쥐었다면 라우터에서야
/// 「그 머신이 없다」 로 떨어졌을 것이다(`link` 의 첫 `m == machine`).
#[tokio::test]
async fn a_held_link_that_answers_as_another_machine_is_not_taken() {
    let f = fixture(&tokio::runtime::Handle::current(), None, true);
    let window = f.remote.hold("mini").unwrap();
    let mut status = f.remote.watch("mini");
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| matches!(s, RemoteStatus::Connected { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    f.registry.remember_remote_machine("mini", OTHER).unwrap();
    let message = needs_person(f.machines().connect(OTHER).await);
    assert!(message.contains("answers as another machine"), "{message}");
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 0);
    assert_eq!(f.connects(), 1, "새 링크를 열었다");
    drop(window);
}

/// 조용히 연 링크가 다른 머신으로 서면 「올라오지 않았다」 로 끝난다(`link` 의 기다림 안 `m == machine`) — 그 링크를 세션이 쥐지 않는다.
#[tokio::test]
async fn a_quiet_link_that_comes_up_as_another_machine_is_not_held() {
    let f = fixture(&tokio::runtime::Handle::current(), Some(true), false);
    f.registry.remember_remote_machine("mini", OTHER).unwrap();
    let refused = f.machines().connect(OTHER).await;
    match refused {
        Err(MachineError::Unreachable(m)) => {
            assert!(m.contains("did not come up"), "{m}");
        }
        Err(other) => panic!("expected Unreachable, got {other:?}"),
        Ok(_) => panic!("expected Unreachable, got a link"),
    }
    assert_eq!(f.connects(), 1);
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 0);
}

/// `checkout_list` 의 상태도 같은 검사다: 링크가 다른 머신으로 붙어 있으면 그 머신은 「붙음」 이 아니다(`link_state` 의 `m == machine`).
#[tokio::test]
async fn a_link_to_another_machine_is_not_reported_connected() {
    let f = fixture(&tokio::runtime::Handle::current(), None, true);
    let window = f.remote.hold("mini").unwrap();
    let mut status = f.remote.watch("mini");
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| matches!(s, RemoteStatus::Connected { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(f.machines().link_state(MINI).await, LinkState::Connected);
    f.registry.remember_remote_machine("mini", OTHER).unwrap();
    assert_eq!(
        f.machines().link_state(OTHER).await,
        LinkState::Disconnected
    );
    drop(window);
}

/// 에이전트 세션은 세션마다 하나로 센다(V1 실기 1회차 후속 A — 웰컴의 [끊기] 전 묻기): 한 세션이 링크를 다시 열며 옛 쓰기가 잠시
/// 남아 둘을 쥐어도 1 이고, 다른 세션이 쥐면 2 다. 세션 풀(`pw_mcp::checkout::Pool`)이 자기 키로 `connect_for` 를 부른다.
#[tokio::test]
async fn agent_sessions_are_counted_once_each_by_their_session() {
    let f = fixture(&tokio::runtime::Handle::current(), None, true);
    let window = f.remote.hold("mini").unwrap();
    let mut status = f.remote.watch("mini");
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| matches!(s, RemoteStatus::Connected { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    let machines = f.machines();
    let first = machines.connect_for(MINI, "s1").await.expect("held");
    let again = machines.connect_for(MINI, "s1").await.expect("held");
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 1);
    let other = machines.connect_for(MINI, "s2").await.expect("held");
    assert_eq!(f.remote.list().hosts[0].agent_sessions, 2);
    drop((first, again, other, window));
}
