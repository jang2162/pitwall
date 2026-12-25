//! 실행 툴 ① 조회(17-m6-plan M6-12)의 목록 · 왕복: `run_config_list` · `run_status` · `run_logs` 를 앱과 같은 Host 에 진짜 MCP
//! 세션으로 부른다. 로그 고르기 · 상한 · ANSI · 범위의 판정 자체는 `pw-run` 의 `runs::tool::tests` 가 본다. 헤드리스 목록에 없다는
//! 것은 `mcp_tools_are_exactly_these`.

use pw_mcp::SessionRequest;
use serde_json::json;

use super::{ToolHost, structured, text};

/// 완료 기준 ①: 조회 툴은 그룹 `run` 의 `read` 툴이다. ⑤: 앱 전용 — 헤드리스 Host 의 목록에 없다.
#[test]
fn the_run_read_tools_are_read_tools_of_the_run_group() {
    let host = ToolHost::app();
    let headless = crate::mcp::headless_host(&host.paths);
    let headless = crate::mcp::services(
        &headless,
        &host.paths,
        "test",
        pw_mcp::HostKind::Headless,
        Default::default(),
    );
    for name in ["run_config_list", "run_status", "run_logs", "run_history"] {
        let tool = host.tool(name);
        assert_eq!(
            (tool.group, tool.tier),
            ("run", pw_rpc::Tier::Read),
            "{name}"
        );
        assert!(!tool.planned, "{name} asks for no approval");
        assert!(headless.catalog.get(name).is_none(), "{name} is app-only");
    }
}

/// 진짜 세션으로 세 툴을 부른다 — 구성 목록(가린 env), 빈 실행 목록, 없는 실행의 로그는 not found.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_tools_answer_through_a_real_session() {
    let host = ToolHost::app();
    let alpha = host.project("alpha");
    let run = host.base.join("work/alpha/.pitwall/run");
    std::fs::create_dir_all(&run).unwrap();
    std::fs::write(
        run.join("dev.toml"),
        "schema = 1\nname = \"Dev\"\ntype = \"shell\"\ncommand = \"echo hi\"\n[env]\nAPI_TOKEN = \"tok-9f2e\"\n",
    )
    .unwrap();
    let session = host.session(SessionRequest::default()).await;

    let list = session
        .call("run_config_list", json!({ "projectId": alpha }))
        .await;
    assert_ne!(list.is_error, Some(true), "{list:?}");
    let list = structured(&list);
    assert_eq!(list["configs"][0]["id"], "dev", "{list:?}");
    assert_eq!(
        list["configs"][0]["config"]["env"]["API_TOKEN"],
        "[redacted]"
    );

    let status = session
        .call("run_status", json!({ "projectId": alpha }))
        .await;
    assert_ne!(status.is_error, Some(true), "{status:?}");
    assert_eq!(structured(&status)["runs"], json!([]));

    let logs = session
        .call("run_logs", json!({ "projectId": alpha, "runId": "none-1" }))
        .await;
    assert_eq!(logs.is_error, Some(true), "{logs:?}");
    assert!(text(&logs).contains("none-1"), "{}", text(&logs));
    session.close().await;
}

/// 앱과 같은 조립에서 창이 돌린 실행의 기록을 에이전트가 읽는다(22-run-history-plan RH-06): 가린 로그이고 띄운 자리는 사람이다. 전역 설정으로
/// 끄면 그 뒤의 실행은 남지 않는다.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_reads_the_masked_log_of_a_past_run() {
    let host = ToolHost::app();
    let (alpha, root) = super::run_exec::trusted(&host, "alpha");
    let dir = root.join(".pitwall/run");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("dev.toml"),
        "schema = 1\nname = \"Dev\"\ntype = \"command\"\nprogram = \"/bin/sh\"\nargs = [\"-c\", \"echo key=$API_TOKEN; exit 4\"]\n[env]\nAPI_TOKEN = \"tok-9f2e-81bc\"\n",
    )
    .unwrap();
    let start = async || {
        let params = json!({ "projectId": alpha, "configId": "dev" });
        let run = match host.window_call(&alpha, "run.start", params.clone()).await {
            Ok(run) => run,
            Err(e) => {
                let mut params = params;
                params["confirmed"] = e["data"]["hash"].clone();
                host.window_call(&alpha, "run.start", params).await.unwrap()
            }
        };
        let id = run["runId"].as_str().unwrap().to_owned();
        // 실제 프로세스의 끝을 기다린다. 시한은 안전판이다.
        for _ in 0..1000 {
            let runs = host
                .window_call(&alpha, "run.list", json!({ "projectId": alpha }))
                .await
                .unwrap();
            let runs = runs["runs"].as_array().unwrap();
            if runs
                .iter()
                .any(|r| r["runId"] == *id && r["state"] == "exited")
            {
                return id;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("the run did not end");
    };
    let id = start().await;
    let session = host.session(SessionRequest::default()).await;
    let list = session
        .call("run_history", json!({ "projectId": alpha }))
        .await;
    let list = structured(&list);
    assert_eq!(list["runs"][0]["runId"], *id, "{list:?}");
    assert_eq!(list["runs"][0]["launchedBy"], "person", "{list:?}");
    assert_eq!(list["runs"][0]["exit"]["code"], 4, "{list:?}");
    let one = session
        .call("run_history", json!({ "projectId": alpha, "runId": id }))
        .await;
    assert_eq!(structured(&one)["log"]["text"], "key=••••••", "{one:?}");

    let config = host.host.config().unwrap();
    std::fs::create_dir_all(&config.paths.config).unwrap();
    std::fs::write(
        config.paths.config.join("settings.toml"),
        "schema = 1
[run.history]
enabled = false
",
    )
    .unwrap();
    config.global.reload().unwrap();
    let off = start().await;
    let missing = session
        .call("run_history", json!({ "projectId": alpha, "runId": off }))
        .await;
    assert_eq!(missing.is_error, Some(true), "{missing:?}");
    session.close().await;
}

/// 실기 3회차 O-15 · 리뷰 4: 창의 `run.config.list` 는 개인 전용 프로젝트에서 저장소 `.pitwall/run/*.toml` 을 읽지 않고 그 수를
/// `repositorySkipped` 로 준다(실행 선택기가 까닭을 보인다). 저장소 설정을 읽는 프로젝트는 0 이다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_window_list_counts_the_repository_run_files_a_personal_project_skips() {
    let host = ToolHost::app();
    let (alpha, root) = super::run_exec::trusted(&host, "alpha");
    super::run_exec::sleeper(&root, "ticker", "tick");
    let list = || async {
        host.window_call(&alpha, "run.config.list", json!({ "projectId": alpha }))
            .await
            .unwrap()
    };
    let shared = list().await;
    assert_eq!(shared["configs"].as_array().unwrap().len(), 1, "{shared}");
    assert_eq!(shared["repositorySkipped"], 0, "{shared}");
    assert_eq!(shared["configMode"], "repository", "{shared}");
    host.host
        .registry()
        .unwrap()
        .update(
            &alpha,
            pw_core::registry::ProjectPatch {
                config_mode: Some(pw_core::registry::ConfigMode::Personal),
                ..Default::default()
            },
        )
        .unwrap();
    let personal = list().await;
    assert!(
        personal["configs"].as_array().unwrap().is_empty(),
        "{personal}"
    );
    assert_eq!(personal["repositorySkipped"], 1, "{personal}");
    // 결정 D87: 실행 선택기가 멤버의 모드 차이를 알리도록 그 체크아웃 프로젝트의 모드를 싣는다.
    assert_eq!(personal["configMode"], "personal", "{personal}");
}
