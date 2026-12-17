//! 창의 사슬 길(`Runs::start_window`)에서 창이 닫히는 경우(리뷰 R3 · 그 리뷰의 F1). 사슬을 만들기 전의 자리 — `sql` 단계의 판정
//! · 확인 쓰기 · 비밀 받아 두기(`SqlWindowStep::hold`) — 에서 닫혀도 아무 단계도 띄우지 않고, 닫힌 뒤에는 확인을 쓰지도 비밀을 받아
//! 두지도 않는다. 프로세스 단계가 뜨는 도중에 닫히면 사슬은 「멈춤」 이다. 구성 · 프로세스 단계를 푸는 데 가짜 로그인 셸이 필요해
//! 유닉스 전용 `runs::tests` 아래에 있다(사슬 자체의 판정은 플랫폼 공통 `runs::chain_tests`).

use super::*;
use crate::runs::chain::{BoxFuture, SqlWindowChain, SqlWindowRequest, SqlWindowStep};

/// 창이 닫히는 자리.
#[derive(Clone, Copy, PartialEq, Eq)]
enum CloseAt {
    /// `sql` 단계의 판정(확인을 쓰기 전).
    Prepare,
    /// 확인을 쓰는 동안(비밀을 받아 두기 전).
    Consume,
    /// 비밀을 받아 두는 동안(사슬을 만들기 전).
    Hold,
}

/// 창의 `sql` 단계 — 판정은 늘 지나고, `at` 에서 그 프로젝트의 창이 닫힌다. 불린 차례를 적는다.
struct ClosesAt {
    at: CloseAt,
    calls: Arc<Mutex<Vec<&'static str>>>,
}

struct ClosingStep {
    project: String,
    at: CloseAt,
    calls: Arc<Mutex<Vec<&'static str>>>,
}

impl SqlWindowChain for ClosesAt {
    fn prepare(
        &self,
        request: SqlWindowRequest,
    ) -> BoxFuture<Result<Box<dyn SqlWindowStep>, RpcError>> {
        lock(&self.calls).push("prepare");
        if self.at == CloseAt::Prepare {
            project_closed(&request.project_id);
        }
        let step = ClosingStep {
            project: request.project_id,
            at: self.at,
            calls: Arc::clone(&self.calls),
        };
        Box::pin(async move { Ok(Box::new(step) as Box<dyn SqlWindowStep>) })
    }
}

impl SqlWindowStep for ClosingStep {
    fn consume(&self) -> Result<(), RpcError> {
        lock(&self.calls).push("consume");
        if self.at == CloseAt::Consume {
            project_closed(&self.project);
        }
        Ok(())
    }

    fn hold(&self) -> BoxFuture<()> {
        lock(&self.calls).push("hold");
        let project = (self.at == CloseAt::Hold).then(|| self.project.clone());
        Box::pin(async move {
            if let Some(project) = project {
                project_closed(&project);
            }
        })
    }

    fn launch(
        self: Box<Self>,
        _runs: Runs,
        _launched_by: LaunchedBy,
        _recheck: bool,
    ) -> BoxFuture<Result<RunInfo, RpcError>> {
        lock(&self.calls).push("launch");
        Box::pin(async { Err(RpcError::internal("the sql step must not start")) })
    }
}

/// `server` 의 `before` 가 `sql` 단계 `seed` 인 사슬을 창이 모든 확인을 실어 띄우고, `at` 에서 창이 닫힌다. `run.start` 의 답과
/// `sql` 단계가 불린 차례.
async fn start_and_close_at(f: &Fixture, at: CloseAt) -> (RpcError, Vec<&'static str>) {
    f.config(
        &f.root,
        "seed",
        "name = \"seed\"\ntype = \"sql\"\nconnection = \"main\"\nfiles = [\"seed.sql\"]",
    );
    fs::write(f.root.join("seed.sql"), "INSERT INTO t VALUES (1);\n").unwrap();
    f.config(
        &f.root,
        "server",
        "name = \"server\"\ntype = \"shell\"\ncommand = \"true\"\nbefore = [\"seed\"]",
    );
    let calls = Arc::new(Mutex::new(Vec::new()));
    f.runs.attach_sql_window(Arc::new(ClosesAt {
        at,
        calls: Arc::clone(&calls),
    }));
    let scope = ConnectionScope::Project(f.project.clone());
    let start = |confirmed: Option<String>| {
        let grant = exec_grant(&scope, &f.project, &Launch::Process).unwrap();
        f.runs.start_window(
            grant,
            scope.clone(),
            None,
            None,
            RunStartParams {
                project_id: f.project.clone(),
                config_id: "server".into(),
                confirmed,
                sql_connections: vec!["main".into()],
                ..RunStartParams::default()
            },
        )
    };
    // 첫 실행 확인(7001)을 받아 그 열쇠를 싣고 다시 부른다 — 창이 하는 대로. 첫 부름은 `sql` 판정 전에 돌아온다.
    let asked = start(None).await.expect_err("the chain asks first");
    let hash = asked.data.expect("confirm data")["hash"]
        .as_str()
        .expect("a confirm hash")
        .to_owned();
    let result = tokio::time::timeout(Duration::from_secs(10), start(Some(hash)))
        .await
        .expect("run.start answered");
    let e = result.expect_err("nothing should start after the window closed");
    let calls = lock(&calls).clone();
    (e, calls)
}

fn assert_chain_stopped(e: &RpcError) {
    assert_eq!(
        e.data.as_ref().map(|d| d["reason"].clone()),
        Some(json!("chainStopped")),
        "{e:?}"
    );
}

/// 확인을 지난 뒤 · 사슬이 첫 단계를 띄우기 전(`seed` 의 비밀을 받아 두는 동안)에 창이 닫히면 `run.start` 는 `chainStopped` 이고
/// `seed` · `server` 어느 것도 띄우지 않는다.
#[tokio::test(flavor = "multi_thread")]
async fn closing_the_window_before_a_chain_starts_launches_nothing() {
    let f = Fixture::fake(RunLimits::default());
    let (e, calls) = start_and_close_at(&f, CloseAt::Hold).await;
    assert_chain_stopped(&e);
    assert!(!calls.contains(&"launch"), "seed started: {calls:?}");
    assert_eq!(f.fake_launcher().calls(), 0, "server started");
}

/// 리뷰 권고 5: `sql` 단계의 판정 중에 창이 닫혔으면 확인을 쓰지 않는다(그 뒤의 비밀 받아 두기도 없다).
#[tokio::test(flavor = "multi_thread")]
async fn a_window_closed_before_the_confirmations_are_used_uses_none() {
    let f = Fixture::fake(RunLimits::default());
    let (e, calls) = start_and_close_at(&f, CloseAt::Prepare).await;
    assert_chain_stopped(&e);
    assert_eq!(calls, ["prepare"]);
}

/// 리뷰 권고 5: 확인을 쓰는 동안 창이 닫혔으면 비밀을 받아 두지 않는다(원격이면 Desktop 에 묻지 않는다).
#[tokio::test(flavor = "multi_thread")]
async fn a_window_closed_before_the_secrets_are_held_holds_none() {
    let f = Fixture::fake(RunLimits::default());
    let (e, calls) = start_and_close_at(&f, CloseAt::Consume).await;
    assert_chain_stopped(&e);
    assert_eq!(calls, ["prepare", "consume"]);
}

/// 리뷰 F1(실제 PTY): 프로세스 단계(`server`)가 뜨는 도중 — 감싼 셸이 떠서 문 앞에서 기다리는 동안(`process::hooks::on_spawn`) — 에
/// 창이 닫히면 그 띄우기는 `stoppedWhileStarting` 으로 돌아오고 사슬은 「멈춤」 으로 끝난다.
#[tokio::test(flavor = "multi_thread")]
async fn closing_the_window_while_a_process_step_is_spawning_stops_the_chain() {
    use crate::runs::chain::{RunChainEvent, RunChainState, TOPIC_CHAIN};
    let f = Fixture::real();
    fs::create_dir_all(f.root.join("sub")).unwrap();
    let sub = normalize(&f.root.join("sub")).unwrap();
    f.config(
        &f.root,
        "prep",
        "name = \"prep\"\ntype = \"shell\"\ncommand = \"true\"",
    );
    f.config(
        &f.root,
        "server",
        "name = \"server\"\ntype = \"shell\"\ncwd = \"sub\"\ncommand = \"sleep 30\"\nbefore = [\"prep\"]",
    );
    let mut events = f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(f.project.clone()))
            .topics([TOPIC_CHAIN]),
    );
    let (runs, project) = (f.runs.clone(), f.project.clone());
    process::hooks::on_spawn(&sub, move || runs.stop_project(&project));
    let scope = ConnectionScope::Project(f.project.clone());
    let start = |confirmed: Option<String>| {
        let grant = exec_grant(&scope, &f.project, &Launch::Process).unwrap();
        f.runs.start_window(
            grant,
            scope.clone(),
            None,
            None,
            RunStartParams {
                project_id: f.project.clone(),
                config_id: "server".into(),
                confirmed,
                ..RunStartParams::default()
            },
        )
    };
    let asked = start(None).await.expect_err("the chain asks first");
    let hash = asked.data.expect("confirm data")["hash"]
        .as_str()
        .expect("a confirm hash")
        .to_owned();
    let _first = start(Some(hash)).await;
    // 시한은 판정이 아니라 안전판이다 — 사건 순서는 훅이 정한다.
    let end = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Some(Received::Event(e)) = events.recv().await {
                let event: RunChainEvent = serde_json::from_value(e.payload.clone()).unwrap();
                if event.state != RunChainState::Running {
                    return event;
                }
            }
        }
    })
    .await
    .expect("the chain ended");
    assert_eq!(end.state, RunChainState::Stopped, "{end:?}");
    let left: Vec<_> = f
        .runs
        .list(&f.project)
        .into_iter()
        .filter(|r| r.state != RunState::Exited)
        .collect();
    assert!(left.is_empty(), "runs left after the close: {left:?}");
}
