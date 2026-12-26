//! `settings_set`(19-v1-plan V1-22)의 왕복: 앱과 같은 Host — 모든 기능 크레이트의 설정 키가 표에 있는 자리 — 에 진짜 MCP 세션을
//! 열고, 사람만 정하는 키(`[mcp] preset` · `[git] path`)의 거절 · 승인 없이 쓰지 않음 · 감사 행에 값 원문이 없음을 본다. 계획 ·
//! 판정 자체(레이어 · 개인 전용 프로젝트 · 파일이 바뀐 뒤 · `null`)는 `pw-core` 의 `config::set_tool::tests` 가 본다.

use std::time::Duration;

use pw_mcp::approval::{Connection, Listener, McpApprovalAnswer, McpApprovalEvent};
use pw_mcp::marker::{Mark, Reason};
use pw_rpc::{ConnectionScope, Tier};
use serde_json::json;

use super::{ToolHost, structured, text};

fn listen(host: &ToolHost, project: &str) -> Listener {
    host.services
        .sessions
        .approvals()
        .listen(Some(project), None, Connection::named("window"))
}

/// 그 프로젝트 창이 승인 요청 하나를 받아 `answer` 로 답한다.
async fn window_answers(
    host: &ToolHost,
    listener: &mut Listener,
    project: &str,
    answer: McpApprovalAnswer,
) -> pw_mcp::approval::McpApprovalRequest {
    let request = loop {
        let event = tokio::time::timeout(Duration::from_secs(10), listener.recv())
            .await
            .expect("no approval request")
            .unwrap();
        if let McpApprovalEvent::Open { request } = event {
            break request;
        }
    };
    host.services
        .sessions
        .approvals()
        .answer(
            &pw_mcp::approval::Answerer {
                scope: &ConnectionScope::Project(project.to_owned()),
                connection: Connection::named("window"),
            },
            request.id,
            answer,
        )
        .unwrap();
    *request
}

fn mark(result: &rmcp::model::CallToolResult) -> Mark {
    result
        .meta
        .as_ref()
        .and_then(|m| Mark::read(m))
        .expect("결과 표지가 없다")
}

#[test]
fn settings_set_is_a_planned_write_tool_of_the_project_group() {
    let host = ToolHost::app();
    let tool = host.tool("settings_set");
    assert_eq!(
        (tool.group, tool.tier, tool.method),
        ("project", Tier::Write, "config.tool.set")
    );
    assert!(tool.planned);
    assert!(tool.project_scoped());
}

/// 사람만 정하는 키 — MCP 정책(`mcp.preset`)과 실행 파일을 정하는 키(`git.path`) — 는 어느 레이어로도 승인을 묻기 전에 거절되고
/// 파일이 생기지 않는다. 감사 행은 `denied` 이고 인자 요약에 값 원문이 없다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn people_only_keys_are_refused_without_asking() {
    let host = ToolHost::app();
    let alpha = host.project("alpha");
    let mut window = listen(&host, &alpha);
    let session = host.session(pw_mcp::SessionRequest::default()).await;
    let cases = [
        ("mcp.preset", json!("full-access-xyz"), "personal"),
        ("mcp.preset", json!("full-access-xyz"), "shared"),
        ("git.path", json!("/tmp/evil-git-xyz"), "personal"),
        ("git.path", json!("/tmp/evil-git-xyz"), "shared"),
    ];
    for (key, value, layer) in &cases {
        let result = session
            .call(
                "settings_set",
                json!({ "projectId": alpha, "key": key, "value": value, "layer": layer }),
            )
            .await;
        assert_eq!(result.is_error, Some(true), "{key}: {}", text(&result));
        assert_eq!(
            mark(&result).reason,
            Some(Reason::PermissionDenied),
            "{key}: {}",
            text(&result)
        );
        assert!(
            text(&result).contains("settings window"),
            "{}",
            text(&result)
        );
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(300), window.recv())
            .await
            .is_err(),
        "거절할 키로 사람에게 물었다"
    );
    assert!(!host.base.join("work/alpha/.pitwall").exists());
    let rows = host.audit_rows(cases.len());
    for row in rows.iter().filter(|r| r.tool == "settings_set") {
        assert_eq!(row.outcome, "denied", "{row:?}");
        assert!(!row.args.contains("-xyz"), "감사에 값 원문: {}", row.args);
        assert!(!row.detail.clone().unwrap_or_default().contains("-xyz"));
    }
    session.close().await;
}

/// 에이전트가 쓸 수 있는 키는 사람에게 묻고, 거절하면 쓰지 않는다. 허용하면 그 개인 파일에 쓴다. 승인 요청은 바꾸기 전 값 · 뒤 값을
/// 보인다. 감사 행의 인자 요약에는 값 대신 글자 수(글이 아니면 `[not shown]`)만 남는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_writable_key_is_written_only_after_approval() {
    let host = ToolHost::app();
    let alpha = host.project("alpha");
    let mut window = listen(&host, &alpha);
    let session = std::sync::Arc::new(host.session(pw_mcp::SessionRequest::default()).await);
    let personal = host.base.join("work/alpha/.pitwall/project.local.toml");
    let args = json!({ "projectId": alpha, "key": "lsp.rust-analyzer.enabled", "value": false });

    let call = {
        let (session, args) = (std::sync::Arc::clone(&session), args.clone());
        tokio::spawn(async move { session.call("settings_set", args).await })
    };
    let request = window_answers(&host, &mut window, &alpha, McpApprovalAnswer::Deny).await;
    let shown = serde_json::to_string(&request.plan.changes).unwrap();
    assert!(
        shown.contains("before: \\\"(not set here; default true)\\\""),
        "{shown}"
    );
    assert!(shown.contains("after: \\\"false\\\""), "{shown}");
    let denied = call.await.unwrap();
    assert_eq!(mark(&denied).reason, Some(Reason::ApprovalDenied));
    assert!(!personal.exists(), "거절했는데 썼다");

    let call = {
        let (session, args) = (std::sync::Arc::clone(&session), args.clone());
        tokio::spawn(async move { session.call("settings_set", args).await })
    };
    window_answers(&host, &mut window, &alpha, McpApprovalAnswer::Once).await;
    let done = call.await.unwrap();
    assert_ne!(done.is_error, Some(true), "{}", text(&done));
    assert_eq!(structured(&done)["changed"], json!(true));
    let written = std::fs::read_to_string(&personal).unwrap();
    assert!(written.contains("enabled = false"), "{written}");

    let rows = host.audit_rows(2);
    for row in rows.iter().filter(|r| r.tool == "settings_set") {
        assert!(
            row.args.contains("\"value\":\"[not shown]\""),
            "{}",
            row.args
        );
        assert!(!row.args.contains("false"), "감사에 값 원문: {}", row.args);
    }
    std::sync::Arc::into_inner(session).unwrap().close().await;
}
