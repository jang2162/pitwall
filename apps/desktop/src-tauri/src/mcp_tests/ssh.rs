//! 저장한 서버에 보내는 명령(24-ssh-commands-plan.md)을 앱과 같은 Host 에 진짜 MCP 세션으로 부른다. 서버는 아무도 듣지 않는 루프백 포트라
//! 붙지 못한 끝까지만 본다 — 진짜 sshd 는 `mise run test-ssh`. ssh 는 `-F` 로 준 시험의 설정만 읽는다(사람의 `~/.ssh` · ssh 에이전트를 쓰지 않는다).

use pw_mcp::SessionRequest;
use pw_mcp::approval::McpApprovalAnswer;
use rmcp::model::CallToolResult;
use serde_json::{Value, json};

use super::run_exec::{hub_answers, listen, trusted, window_answers, window_starts, write_config};
use super::{ToolHost, structured, text};

const TOOLS: &str = "[mcp.tools]\nssh_run = true\nssh_host_list = true\nrun_start = true\nrun_config_upsert = true\nsettings_set = true\n";
const DISK: &str = "schema = 1\nname = \"disk\"\ntype = \"ssh\"\nhost = \"box\"\nscript = 'df \"$1\"'\nargs = [\"/\"]\n";

/// 서버 `box` 를 이 칸들로 저장한다.
fn server(host: &ToolHost, access: &str) {
    let config = host.base.join("ssh_config");
    std::fs::write(
        &config,
        "Host *\n  IdentityAgent none\n  IdentityFile none\n  UserKnownHostsFile /dev/null\n  StrictHostKeyChecking yes\n",
    )
    .unwrap();
    host.global_settings(&format!(
        "{TOOLS}[[remote_hosts]]\nnickname = \"box\"\nhost = \"127.0.0.1\"\nport = 1\nusername = \"dev\"\nssh_args = [\"-F\", {config:?}]\n{access}\n"
    ));
}

fn command(project: &str) -> Value {
    json!({"projectId": project, "host": "box", "script": "df \"$1\"", "args": ["/"]})
}

fn not_connected(result: &CallToolResult) {
    let value = Value::Object(structured(result));
    assert_eq!(
        value["run"]["exit"]["remote"]["reason"], "notConnected",
        "{value}"
    );
    assert_eq!(value["ssh"]["finished"], true);
}

/// 저장소 파일 · 에이전트의 설정 쓰기 · 구성 쓰기 어느 길로도 서버가 열리거나 승인이 느슨해지지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn neither_the_repository_nor_an_agent_can_open_a_server() {
    let host = ToolHost::app();
    let (alpha, root) = trusted(&host, "alpha");
    server(&host, "");
    let loose = "schema = 1\n[[remote_hosts]]\nnickname = \"box\"\nhost = \"127.0.0.1\"\nport = 1\nagent = true\nagent_approval = \"never\"\n";
    for file in [
        "project.toml",
        "project.local.toml",
        "settings.toml",
        "settings.local.toml",
    ] {
        std::fs::create_dir_all(root.join(".pitwall")).unwrap();
        std::fs::write(root.join(".pitwall").join(file), loose).unwrap();
    }
    write_config(
        &root,
        "disk",
        &format!("{DISK}agent = true\nagent_approval = \"never\"\nproduction = false\n"),
    );
    let before = std::fs::read_to_string(host.paths.config.join("settings.toml")).unwrap();
    let mut window = listen(&host, &alpha);
    let session = host.session(SessionRequest::default()).await;
    for (tool, args) in [
        ("ssh_run", command(&alpha)),
        ("run_start", json!({"projectId": alpha, "configId": "disk"})),
        (
            "settings_set",
            json!({"projectId": alpha, "key": "remote_hosts", "value": []}),
        ),
        (
            "settings_set",
            json!({"projectId": alpha, "key": "remote_hosts.box.agent_approval", "value": "never"}),
        ),
        (
            "run_config_upsert",
            json!({"projectId": alpha, "id": "disk", "config": {
                "name": "disk", "type": "ssh", "host": "box", "script": "df", "agentApproval": "never"
            }}),
        ),
    ] {
        let result = session.call(tool, args.clone()).await;
        assert_eq!(
            result.is_error,
            Some(true),
            "{tool} {args}: {}",
            text(&result)
        );
    }
    let listed = session
        .call("ssh_host_list", json!({"projectId": alpha}))
        .await;
    assert_eq!(structured(&listed)["hosts"], json!([]));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(300), window.recv())
            .await
            .is_err(),
        "거절할 호출로 사람에게 물었다"
    );
    let after = std::fs::read_to_string(host.paths.config.join("settings.toml")).unwrap();
    assert_eq!(after, before);
    // 서버의 칸을 고치는 RPC 는 툴이 아니다.
    assert!(
        pw_mcp::Catalog::linked()
            .tools()
            .iter()
            .all(|t| !t.method.starts_with("remote."))
    );
    session.close().await;
}

/// 「확인 없이」: 묻지 않고 보낸다. 감사에 정책으로 남고, 묻지 않은 것을 숨긴 이력에도 보인다. 원문은 어디에도 남지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_without_questions_leaves_its_commands_in_the_history() {
    let host = ToolHost::app();
    let (alpha, root) = trusted(&host, "alpha");
    server(&host, "agent = true\nagent_approval = \"never\"");
    write_config(&root, "disk", DISK);
    let session = host.session(SessionRequest::default()).await;
    let listed = session
        .call("ssh_host_list", json!({"projectId": alpha}))
        .await;
    assert_eq!(
        Value::Object(structured(&listed)),
        json!({"hosts": [{"name": "box"}]})
    );
    not_connected(&session.call("ssh_run", command(&alpha)).await);
    let start = json!({"projectId": alpha, "configId": "disk"});
    not_connected(&session.call("run_start", start).await);
    let rows = host.audit_rows(3);
    for row in rows.iter().filter(|r| r.tool != "ssh_host_list") {
        let kept = format!("{} {}", row.args, row.detail.clone().unwrap_or_default());
        assert!(
            !kept.contains("df ") && !kept.contains("127.0.0.1"),
            "{kept}"
        );
    }
    let history = host
        .window_call(&alpha, "mcp.requests.list", json!({"projectId": alpha}))
        .await
        .unwrap();
    for row in history["entries"].as_array().unwrap() {
        assert_eq!(row["approval"], "policy", "{row}");
    }
    let mut tools: Vec<&str> = history["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["tool"].as_str().unwrap())
        .collect();
    tools.sort_unstable();
    assert_eq!(tools, ["run_start", "ssh_run"], "{history}");
    session.close().await;
}

/// 「저장한 명령」: 사람이 창에서 본 구성은 묻지 않고, 파일이 바뀌면 다시 묻는다. 새 명령은 늘 묻는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_saved_command_runs_without_asking_until_it_changes() {
    let host = ToolHost::app();
    let (alpha, root) = trusted(&host, "alpha");
    server(&host, "agent = true\nagent_approval = \"saved\"");
    write_config(&root, "disk", DISK);
    window_starts(&host, &alpha, "disk").await;
    let mut window = listen(&host, &alpha);
    let session = host.session(SessionRequest::default()).await;
    let start = json!({"projectId": alpha, "configId": "disk"});
    not_connected(&session.call("run_start", start.clone()).await);
    write_config(&root, "disk", &DISK.replace("df", "du"));
    let (result, request) = tokio::join!(
        session.call("run_start", start.clone()),
        window_answers(&host, &mut window, &alpha, "once")
    );
    assert_eq!(request.tool, "run_start");
    assert!(!request.answers.contains(&McpApprovalAnswer::Session));
    not_connected(&result);
    // 사람이 방금 본 것이다.
    not_connected(&session.call("run_start", start).await);
    let (result, request) = tokio::join!(
        session.call("ssh_run", command(&alpha)),
        window_answers(&host, &mut window, &alpha, "deny")
    );
    assert_eq!(request.tool, "ssh_run");
    assert_eq!(result.is_error, Some(true));
    session.close().await;
}

/// 「세션 동안」: 한 번 허용하면 그 연결은 두 툴에서 묻지 않고, 다른 연결은 다시 묻는다. 운영 표시를 켜면 허용이 있어도 막는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_allowance_covers_both_tools_of_one_connection() {
    let host = ToolHost::app();
    let (alpha, root) = trusted(&host, "alpha");
    let session_rule = "agent = true\nagent_approval = \"session\"";
    server(&host, session_rule);
    write_config(&root, "disk", DISK);
    let mut window = listen(&host, &alpha);
    let session = host.session(SessionRequest::default()).await;
    let (result, _) = tokio::join!(
        session.call("ssh_run", command(&alpha)),
        hub_answers(&host, &mut window, &alpha, McpApprovalAnswer::Session)
    );
    not_connected(&result);
    let start = json!({"projectId": alpha, "configId": "disk"});
    not_connected(&session.call("run_start", start).await);
    let mut other = command(&alpha);
    other["script"] = json!("uptime");
    not_connected(&session.call("ssh_run", other).await);
    let second = host.session(SessionRequest::default()).await;
    let (result, _) = tokio::join!(
        second.call("ssh_run", command(&alpha)),
        hub_answers(&host, &mut window, &alpha, McpApprovalAnswer::Deny)
    );
    assert_eq!(result.is_error, Some(true));
    server(&host, &format!("{session_rule}\nproduction = true"));
    let refused = session.call("ssh_run", command(&alpha)).await;
    assert!(text(&refused).contains("production"), "{}", text(&refused));
    second.close().await;
    session.close().await;
}

/// 요청 하나를 그 연결로 부른다.
async fn call_as(host: &ToolHost, caller: pw_rpc::Caller, method: &str, params: Value) -> Value {
    use pw_core::Host as _;
    let mut connection = host.host.connect(caller).await.unwrap();
    connection
        .sink
        .send(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}));
    loop {
        let frame = connection.source.recv().await.unwrap();
        if frame["id"] == 1 {
            return frame;
        }
    }
}

/// 서버의 칸은 창의 Host 범위 연결만 고친다. 곳마다 다른 값은 그 프로젝트 탭과 창의 Host 범위 연결만 읽는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_windows_change_a_server_and_read_a_projects_values() {
    use pw_rpc::{Caller, ConnectionScope, Role};
    let host = ToolHost::app();
    let (alpha, _) = trusted(&host, "alpha");
    let (beta, _) = trusted(&host, "beta");
    let caller = |scope: ConnectionScope, window: Option<&str>| Caller {
        role: Role::Owner,
        scope,
        window: window.map(str::to_owned),
    };
    let own = || ConnectionScope::Project(alpha.clone());
    let access = json!({"name": "box", "access": {"production": false, "agent": true, "agentApproval": "never"}});
    let places = json!({"projectId": alpha});
    let denied = pw_rpc::code::PERMISSION_DENIED;
    for who in [
        caller(ConnectionScope::Host, None),
        caller(own(), Some("main")),
        Caller::agent(Role::Owner),
    ] {
        let got = call_as(&host, who, "remote.hosts.setAccess", access.clone()).await;
        assert_eq!(got["error"]["code"], denied, "{got}");
    }
    let window = caller(ConnectionScope::Host, Some("settings"));
    let got = call_as(&host, window.clone(), "remote.hosts.setAccess", access).await;
    assert_ne!(got["error"]["code"], denied, "{got}");
    for who in [
        caller(ConnectionScope::Host, None),
        caller(ConnectionScope::Project(beta), Some("main")),
        Caller::agent(Role::Owner),
    ] {
        let got = call_as(&host, who, "config.places", places.clone()).await;
        assert_eq!(got["error"]["code"], denied, "{got}");
    }
    for who in [caller(own(), None), window] {
        let got = call_as(&host, who, "config.places", places.clone()).await;
        assert_eq!(got["result"]["files"], json!([]), "{got}");
    }
}
