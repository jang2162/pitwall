//! 창의 사슬 길(`Runs::start_window`)에서 첫 단계를 띄우기 전에 창이 닫히는 경우(리뷰 R3). 사슬을 만들기 전의 자리 — `sql` 단계의
//! 비밀 받아 두기(`SqlWindowStep::hold`) — 에서 닫혀도 아무 단계도 띄우지 않는다. 구성 · 프로세스 단계를 푸는 데 가짜 로그인 셸이
//! 필요해 유닉스 전용 `runs::tests` 아래에 있다(사슬 자체의 판정은 플랫폼 공통 `runs::chain_tests`).

use std::sync::atomic::AtomicBool;

use super::*;
use crate::runs::chain::{BoxFuture, SqlWindowChain, SqlWindowRequest, SqlWindowStep};

/// 창의 `sql` 단계 — 판정은 늘 지나고, 비밀을 받아 두는 동안 그 프로젝트의 창이 닫힌다.
struct ClosesWhileHolding {
    launched: Arc<AtomicBool>,
}

struct HoldingStep {
    project: String,
    launched: Arc<AtomicBool>,
}

impl SqlWindowChain for ClosesWhileHolding {
    fn prepare(
        &self,
        request: SqlWindowRequest,
    ) -> BoxFuture<Result<Box<dyn SqlWindowStep>, RpcError>> {
        let step = HoldingStep {
            project: request.project_id,
            launched: Arc::clone(&self.launched),
        };
        Box::pin(async move { Ok(Box::new(step) as Box<dyn SqlWindowStep>) })
    }
}

impl SqlWindowStep for HoldingStep {
    fn consume(&self) -> Result<(), RpcError> {
        Ok(())
    }

    fn hold(&self) -> BoxFuture<()> {
        let project = self.project.clone();
        Box::pin(async move { project_closed(&project) })
    }

    fn launch(
        self: Box<Self>,
        _runs: Runs,
        _launched_by: LaunchedBy,
        _recheck: bool,
    ) -> BoxFuture<Result<RunInfo, RpcError>> {
        self.launched.store(true, Ordering::SeqCst);
        Box::pin(async { Err(RpcError::internal("the sql step must not start")) })
    }
}

/// `server` 의 `before` 가 `sql` 단계 `seed` 인 사슬을 창이 모든 확인을 실어 띄운다. 확인을 지난 뒤 · 사슬이 첫 단계를 띄우기 전
/// (`seed` 의 비밀을 받아 두는 동안)에 창이 닫히면 `run.start` 는 `chainStopped` 이고 `seed` · `server` 어느 것도 띄우지 않는다.
#[tokio::test(flavor = "multi_thread")]
async fn closing_the_window_before_a_chain_starts_launches_nothing() {
    let f = Fixture::fake(RunLimits::default());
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
    let sql_launched = Arc::new(AtomicBool::new(false));
    f.runs.attach_sql_window(Arc::new(ClosesWhileHolding {
        launched: Arc::clone(&sql_launched),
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
    // 첫 실행 확인(7001)을 받아 그 열쇠를 싣고 다시 부른다 — 창이 하는 대로.
    let asked = start(None).await.expect_err("the chain asks first");
    let hash = asked.data.expect("confirm data")["hash"]
        .as_str()
        .expect("a confirm hash")
        .to_owned();
    let result = tokio::time::timeout(Duration::from_secs(10), start(Some(hash)))
        .await
        .expect("run.start answered");

    let e = result.expect_err("nothing should start after the window closed");
    assert_eq!(
        e.data.as_ref().map(|d| d["reason"].clone()),
        Some(json!("chainStopped")),
        "{e:?}"
    );
    assert!(!sql_launched.load(Ordering::SeqCst), "seed started");
    assert_eq!(f.fake_launcher().calls(), 0, "server started");
}
