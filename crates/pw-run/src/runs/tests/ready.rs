//! 준비 조건(22-run-history-plan RH-03): 서버 단계는 끝이 아니라 준비를 기다리고, 뜻밖에 끝나면 알리고, 이미 도는 서버는 다시 쓴다.
//! 프로세스는 가짜 실행기다 — 출력 · 끝을 시험이 낸다. 기다림은 사건(이벤트 · 띄운 수)으로 본다.

use super::*;
use crate::runs::chain::{RunChainEvent, RunChainState, TOPIC_CHAIN};
use crate::runs::ready::{RunReadyState, TOPIC_READY};

/// 되돌린 코드에서 시험이 멈추지 않게 하는 안전판.
const SOON: Duration = Duration::from_secs(20);

struct Watch {
    events: pw_core::bus::Subscription,
}

impl Watch {
    fn new(f: &Fixture) -> Self {
        Self {
            events: f.bus.subscribe(
                Filter::all()
                    .scope(Scope::Project(f.project.clone()))
                    .topics([TOPIC_CHAIN, TOPIC_READY, TOPIC_EXITED]),
            ),
        }
    }

    /// 조건이 맞는 다음 이벤트.
    async fn until<T>(&mut self, pick: impl Fn(&str, &Value) -> Option<T>) -> T {
        tokio::time::timeout(SOON, async {
            loop {
                if let Some(Received::Event(e)) = self.events.recv().await
                    && let Some(found) = pick(&e.topic, &e.payload)
                {
                    return found;
                }
            }
        })
        .await
        .expect("the event did not come")
    }

    async fn chain(&mut self, want: impl Fn(&RunChainEvent) -> bool) -> RunChainEvent {
        self.until(|topic, payload| {
            (topic == TOPIC_CHAIN)
                .then(|| serde_json::from_value::<RunChainEvent>(payload.clone()).unwrap())
                .filter(&want)
        })
        .await
    }

    async fn run(&mut self, on: &str) -> RunInfo {
        self.until(|topic, payload| {
            (topic == on).then(|| serde_json::from_value(payload.clone()).unwrap())
        })
        .await
    }
}

/// `db`(서버, 준비 조건 `ready`)를 `before` 로 둔 `app`.
fn server_and_app(ready: &str) -> Fixture {
    let f = Fixture::fake(RunLimits::default());
    server(&f, ready);
    f.config(
        &f.root.clone(),
        "app",
        "name = \"app\"\ntype = \"command\"\nprogram = \"app\"\nbefore = [\"db\"]",
    );
    f
}

fn server(f: &Fixture, ready: &str) {
    f.config(
        &f.root.clone(),
        "db",
        &format!("name = \"db\"\ntype = \"command\"\nprogram = \"db\"\n[ready]\n{ready}"),
    );
}

fn start(client: &mut Client, f: &Fixture, id: &str) -> i64 {
    client.request(
        "run.start",
        json!({"projectId": f.project, "configId": id, "confirmed": null}),
    )
}

/// 첫 실행 확인을 미리 지나 둔다 — 시험은 띄우기를 본다.
async fn confirmed(client: &mut Client, f: &Fixture, id: &str) -> Value {
    let e = client
        .call_once("run.start", json!({"projectId": f.project, "configId": id}))
        .await
        .outcome
        .unwrap_err();
    assert_eq!(
        e.code,
        crate::runs::confirm::code::CONFIRM_REQUIRED,
        "{e:?}"
    );
    e.data.unwrap()["hash"].clone()
}

async fn start_chain(client: &mut Client, f: &Fixture) {
    let hash = confirmed(client, f, "app").await;
    client.request(
        "run.start",
        json!({"projectId": f.project, "configId": "app", "confirmed": hash}),
    );
}

fn launched(f: &Fixture) -> Vec<String> {
    lock(&f.fake_launcher().launched)
        .iter()
        .map(|(spec, _)| spec.argv[0].clone())
        .collect()
}

fn fake_run(f: &Fixture, n: usize) -> Arc<FakeRun> {
    Arc::clone(&lock(&f.fake_launcher().launched)[n].1)
}

fn exit(code: i32) -> RunExit {
    RunExit {
        code: Some(code),
        signal: None,
        remote: None,
    }
}

/// 준비를 알리는 줄이 색 코드가 끼고 두 번에 나뉘어 와도 그때 `app` 이 뜬다. 그 전에는 뜨지 않는다.
#[tokio::test]
async fn a_chain_goes_on_once_the_server_prints_its_ready_line() {
    let f = server_and_app("log = '^Started .* in \\d+'");
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    let waiting = watch.chain(|e| !e.waiting_for.is_empty()).await;
    assert_eq!(waiting.waiting_for, waiting.runs);
    let db = fake_run(&f, 0);
    db.output.write(b"not Started db in 1\r\n\x1b[32mStar");
    db.output.write(b"ted\x1b[0m db in 1");
    let ready = watch.run(TOPIC_READY).await.ready.unwrap();
    assert_eq!(ready.state, RunReadyState::Ready);
    assert!(ready.ready_at.is_some());
    let done = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(done.state, RunChainState::Done, "{:?}", done.message);
    assert_eq!(done.waiting_for, Vec::<RunId>::new());
    assert_eq!(launched(&f), ["db", "app"]);
    // 다 띄운 뒤의 서버는 사슬과 따로다.
    assert_eq!(db.stops.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_chain_goes_on_once_the_servers_port_accepts() {
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let f = server_and_app(&format!("port = {port}"));
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    watch.chain(|e| !e.waiting_for.is_empty()).await;
    assert_eq!(launched(&f), ["db"]);
    let _listening = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    let done = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(done.state, RunChainState::Done, "{:?}", done.message);
    assert_eq!(launched(&f), ["db", "app"]);
}

/// 띄우기 전부터 다른 프로그램이 쓰던 포트는 준비가 아니다 — 시한을 넘기면 사슬이 멈추고, 서버는 끄지 않는다.
#[tokio::test]
async fn a_port_another_program_holds_is_not_ready() {
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    let f = server_and_app(&format!("port = {port}\ntimeout = '1s'"));
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    let failed = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(failed.state, RunChainState::Failed);
    assert_eq!(failed.step.as_deref(), Some("db"));
    let message = failed.message.unwrap();
    assert!(
        message.contains("already using") && message.contains("still running"),
        "{message}"
    );
    assert_eq!(launched(&f), ["db"]);
    // 사슬의 시한과 실행의 시한은 따로 재므로 어느 쪽이 먼저일지는 정해지지 않았다.
    let run = f
        .runs
        .find(&f.project, &f.runs.list(&f.project)[0].run_id)
        .unwrap();
    let mut changed = run.subscribe();
    tokio::time::timeout(
        SOON,
        changed.wait_for(|_| run.info().ready.unwrap().state == RunReadyState::TimedOut),
    )
    .await
    .expect("the run did not time out")
    .unwrap();
    assert_eq!(run.info().state, RunState::Running);
}

/// 준비 전에 끝난 서버는 끝 코드가 0 이어도 실패다(끝을 기다리는 단계와 다르다).
#[tokio::test]
async fn a_server_that_ends_before_it_is_ready_fails_the_chain() {
    let f = server_and_app("log = 'ready'");
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    watch.chain(|e| !e.waiting_for.is_empty()).await;
    fake_run(&f, 0).output.exited(exit(0));
    let failed = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(failed.state, RunChainState::Failed);
    assert!(failed.message.unwrap().contains("before it was ready"));
    assert_eq!(launched(&f), ["db"]);
}

/// 기다리는 서버를 사람이 멈추면 실패가 아니라 「멈춤」 이다.
#[tokio::test]
async fn stopping_the_server_the_chain_waits_for_stops_the_chain() {
    let f = server_and_app("log = 'ready'");
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    let waiting = watch.chain(|e| !e.waiting_for.is_empty()).await;
    f.runs.stop(&f.project, &waiting.waiting_for[0]).unwrap();
    let stopped = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(stopped.state, RunChainState::Stopped);
    assert_eq!(launched(&f), ["db"]);
}

/// 서버가 스스로 끝나면 끝 코드와 상관없이 「뜻밖에 끝남」 이고, 멈춘 것 · 서버가 아닌 것은 아니다. 다시 띄우지 않는다.
#[tokio::test]
async fn only_a_server_that_ends_on_its_own_is_unexpected() {
    let f = server_and_app("log = 'ready'");
    f.shell_config("task", "true");
    let mut watch = Watch::new(&f);
    f.start("db");
    fake_run(&f, 0).output.exited(exit(0));
    assert!(watch.run(TOPIC_EXITED).await.unexpected_exit);
    let info = f.start("db");
    f.runs.stop(&f.project, &info.run_id).unwrap();
    assert!(!watch.run(TOPIC_EXITED).await.unexpected_exit);
    f.start("task");
    fake_run(&f, 2).output.exited(exit(1));
    assert!(!watch.run(TOPIC_EXITED).await.unexpected_exit);
    assert_eq!(f.fake_launcher().calls(), 3);
}

/// 이미 도는 같은 서버는 다시 띄우지 않는다. 구성이 바뀌었으면 새로 띄운다.
#[tokio::test]
async fn a_running_server_is_used_again_until_its_configuration_changes() {
    let f = server_and_app("log = 'ready'");
    let mut watch = Watch::new(&f);
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    watch.chain(|e| !e.waiting_for.is_empty()).await;
    fake_run(&f, 0).output.write(b"ready\n");
    watch.chain(|e| e.state == RunChainState::Done).await;
    // 사람이 본 구성이라 다시 묻지 않는다.
    start(&mut client, &f, "app");
    let done = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(done.state, RunChainState::Done, "{:?}", done.message);
    assert_eq!(launched(&f), ["db", "app", "app"]);
    server(&f, "log = 'ready'\ntimeout = '30s'");
    start_chain(&mut client, &f).await;
    watch.chain(|e| !e.waiting_for.is_empty()).await;
    assert_eq!(launched(&f), ["db", "app", "app", "db"]);
}

/// 이미 돌던 서버를 기다리는 사슬을 멈추면(창 닫기가 아니라 사슬만) 다음 단계를 띄우지 않고, 그 서버는 그대로 돈다.
#[tokio::test]
async fn a_chain_does_not_end_a_server_it_did_not_start() {
    let f = server_and_app("log = 'ready'");
    let mut watch = Watch::new(&f);
    f.start("db");
    let mut client = f.client();
    start_chain(&mut client, &f).await;
    let waiting = watch.chain(|e| !e.waiting_for.is_empty()).await;
    assert_eq!(waiting.runs, Vec::<RunId>::new());
    let ctl = lock(&f.runs.inner.chains)
        .iter()
        .find_map(|(_, chain)| chain.upgrade())
        .expect("the chain is starting");
    ctl.stop();
    let stopped = watch.chain(|e| e.state != RunChainState::Running).await;
    assert_eq!(stopped.state, RunChainState::Stopped);
    assert_eq!(launched(&f), ["db"]);
    assert_eq!(f.runs.list(&f.project)[0].state, RunState::Running);
}
