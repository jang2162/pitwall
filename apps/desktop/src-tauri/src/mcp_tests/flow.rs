//! 흐름(25-flow-plan.md)을 앱과 같은 Host 에서 본다: 에이전트는 진짜 MCP 세션, 사람은 그 프로젝트 창의 RPC, DB 는 실 SQLite, 명령은 실
//! 프로세스. PostgreSQL 은 `mise run test-db`(`crates/pw-db/tests/live_flow.rs`).

use std::path::PathBuf;
use std::time::Duration;

use pw_mcp::SessionRequest;
use pw_mcp::approval::{Listener, McpApprovalAnswer, McpApprovalRequest};
use pw_mcp::exposure::Exposure;
use rmcp::model::CallToolResult;
use serde_json::{Value, json};

use super::run_exec::{
    first_item, first_item_in, listen, next_request, ok, trusted, window_answers,
};
use super::{ToolHost, ToolSession, text};

#[cfg(unix)]
pub(super) mod wide;

const ON: &str = "[mcp.groups]\nflow = true\n";
const LITE: &str = "schema = 1\nname = \"lite\"\ndriver = \"sqlite\"\npath = \"app.db\"\n";
/// 앞 단계의 값에 넣는 것. 셸이나 SQL 이 읽으면 표가 난다.
const NASTY: &str = "'; delete from t; -- $(touch pwned) `touch pwned` 가\n나";

struct Env {
    host: ToolHost,
    id: String,
    root: PathBuf,
}

impl Env {
    /// 신뢰한 프로젝트, 사람이 연 SQLite 연결, 행 둘.
    async fn new(settings: &str) -> Self {
        let host = ToolHost::app();
        host.global_settings(settings);
        let (id, root) = trusted(&host, "alpha");
        let e = Self { host, id, root };
        let db = rusqlite::Connection::open(e.root.join("app.db")).unwrap();
        db.execute_batch("create table t (id integer primary key, note text)")
            .unwrap();
        for (id, note) in [(1, NASTY), (2, "two")] {
            db.execute("insert into t values (?1, ?2)", (id, note))
                .unwrap();
        }
        e.connection(LITE).await;
        e
    }

    async fn connection(&self, body: &str) {
        let dir = self.root.join(".pitwall/db");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("lite.toml"), body).unwrap();
        let list =
            json!({ "projectId": self.id, "connectionId": "lite", "kind": "table", "limit": 10 });
        self.window("db.schema.objects", list).await.unwrap();
    }

    fn file(&self, id: &str) -> PathBuf {
        self.root.join(format!(".pitwall/flow/{id}.toml"))
    }

    fn write(&self, id: &str, steps: &str) {
        std::fs::create_dir_all(self.root.join(".pitwall/flow")).unwrap();
        std::fs::write(self.file(id), flow(steps)).unwrap();
    }

    fn notes(&self) -> Vec<String> {
        let db = rusqlite::Connection::open(self.root.join("app.db")).unwrap();
        let mut q = db.prepare("select note from t order by id").unwrap();
        q.query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    fn ran(&self, name: &str) -> bool {
        self.root.join(name).exists()
    }

    async fn window(&self, method: &str, params: Value) -> Result<Value, Value> {
        self.host.window_call(&self.id, method, params).await
    }

    async fn status(&self, run: &str) -> Value {
        self.window("flow.status", json!({ "projectId": self.id, "runId": run }))
            .await
            .unwrap()
    }

    /// 그 상태들 가운데 하나가 될 때까지.
    async fn until(&self, run: &str, states: &[&str]) -> Value {
        let wait = async {
            loop {
                let status = self.status(run).await;
                if states.contains(&status["state"].as_str().unwrap()) {
                    return status;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(20), wait)
            .await
            .unwrap_or_else(|_| panic!("the flow never became {states:?}"))
    }

    async fn ended(&self, run: &str) -> Value {
        self.until(run, &["done", "failed", "stopped", "unknown"])
            .await
    }

    async fn answer(&self, run: &str, ask: &Value, allow: bool) -> Result<Value, Value> {
        let p = json!({ "projectId": self.id, "runId": run, "askId": ask["askId"], "hash": ask["hash"], "allow": allow });
        self.window("flow.answer", p).await
    }

    /// 창에서 돌린다. 확인을 물으면 본 것처럼 다시 부른다. (물었는가, 실행 번호).
    async fn window_runs(&self, id: &str, inputs: Value) -> (Option<Value>, String) {
        let mut p = json!({ "projectId": self.id, "id": id, "inputs": inputs });
        let (asked, info) = match self.window("flow.run", p.clone()).await {
            Ok(info) => (None, info),
            Err(e) => {
                assert_eq!(e["code"], 7201, "{e}");
                p["confirmed"] = e["data"]["hash"].clone();
                let info = self.window("flow.run", p).await.unwrap();
                (Some(e["data"].clone()), info)
            }
        };
        (asked, info["runId"].as_str().unwrap().to_owned())
    }

    async fn agent(&self) -> ToolSession {
        self.host.session(SessionRequest::default()).await
    }

    fn run(&self, id: &str) -> Value {
        json!({ "projectId": self.id, "id": id })
    }

    /// 에이전트가 청하고 사람이 창에서 답한다.
    async fn agent_runs(
        &self,
        agent: &ToolSession,
        window: &mut Listener,
        id: &str,
        answer: &str,
    ) -> (CallToolResult, McpApprovalRequest) {
        tokio::join!(
            agent.call("flow_run", self.run(id)),
            window_answers(&self.host, window, &self.id, answer)
        )
    }
}

fn flow(steps: &str) -> String {
    format!("schema = 1\nname = \"Flow\"\n{steps}")
}

fn refused(result: &CallToolResult, says: &str) {
    assert_eq!(result.is_error, Some(true), "{}", text(result));
    assert!(text(result).contains(says), "{says:?}: {}", text(result));
}

fn run_id(result: &CallToolResult) -> String {
    ok(result)["runId"].as_str().unwrap().to_owned()
}

async fn not_asked(window: &mut Listener) {
    let asked = tokio::time::timeout(Duration::from_millis(300), next_request(window)).await;
    assert!(asked.is_err(), "it asked the person: {asked:?}");
}

const READ: &str = "[[steps]]\nid = \"notes\"\ntype = \"query\"\nconnection = \"lite\"\nsql = \"select id, note from t order by id\"\n";
const WRITE: &str = "[[steps]]\nid = \"mark\"\ntype = \"query\"\nconnection = \"lite\"\naccess = \"write\"\nsql = \"update t set note = 'marked' where id = 2\"\nexpect_rows = 1\n";
/// 인자 하나를 파일에 그대로 적는다.
const TOUCH: &str =
    "[[steps]]\nid = \"touch\"\ntype = \"command\"\nprogram = \"touch\"\nargs = [\"ran\"]\n";
/// 앞 단계의 값을 인자로 받는다.
#[cfg(unix)]
const FILLED: &str = "[[steps]]\nid = \"say\"\ntype = \"command\"\nneeds = [\"notes\"]\nprogram = \"sh\"\nargs = [\"-c\", 'printf %s \"$1\" > said', \"sh\", \"${steps.notes.rows.0.note}\"]\n";

/// 어느 프리셋도, 흐름을 모르고 적은 `*` 도 이 툴들을 켜지 않는다.
#[test]
fn no_preset_and_no_star_turns_the_flow_tools_on() {
    let host = ToolHost::app();
    let flows = |mcp: Value| {
        let (exposure, _) = Exposure::from_layers(Some(&mcp), None);
        exposure
            .visible(&host.services.catalog)
            .into_iter()
            .filter(|t| t.starts_with("flow_"))
            .count()
    };
    for off in [
        json!({}),
        json!({ "preset": "full" }),
        json!({ "preset": "full", "tools": { "*": true, "f*": true } }),
    ] {
        assert_eq!(flows(off.clone()), 0, "{off}");
    }
    assert_eq!(flows(json!({ "groups": { "flow": true } })), 8);
    assert_eq!(flows(json!({ "tools": { "flow_*": true } })), 8);
    assert_eq!(flows(json!({ "tools": { "flow_list": true } })), 1);
}

/// 저장의 허락은 실행의 허락이 아니다. DB 쓰기는 매번 묻고, 「세션 동안」 이 없고, `auto_approve` 가 닿지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saving_is_not_permission_to_run_and_a_write_asks_every_time() {
    let e = Env::new(&format!(
        "[mcp]\nauto_approve = [\"write\", \"exec\", \"dangerous\"]\n{ON}"
    ))
    .await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let draft = flow(WRITE);
    let save = json!({ "projectId": e.id, "id": "mark", "text": draft });
    let (saved, request) = tokio::join!(
        agent.call("flow_upsert", save),
        window_answers(&e.host, &mut window, &e.id, "once")
    );
    assert_eq!(request.tool, "flow_upsert");
    assert!(!request.answers.contains(&McpApprovalAnswer::Session));
    ok(&saved);
    assert_eq!(std::fs::read_to_string(e.file("mark")).unwrap(), draft);

    let (result, request) = e.agent_runs(&agent, &mut window, "mark", "deny").await;
    assert_eq!(request.tool, "flow_run");
    assert!(!request.answers.contains(&McpApprovalAnswer::Session));
    assert_eq!(result.is_error, Some(true));
    assert_eq!(e.notes()[1], "two");
    for _ in 0..2 {
        let (result, _) = e.agent_runs(&agent, &mut window, "mark", "once").await;
        assert_eq!(e.ended(&run_id(&result)).await["state"], "done");
    }
    assert_eq!(e.notes(), [NASTY, "marked"]);
    agent.close().await;
}

/// 값의 자리가 SQL 에 든 흐름은 저장도 실행도 못 한다 — 파일을 손으로 고쳐도 같다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_value_in_the_text_of_sql_is_refused_by_saving_and_by_running() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let bad = "[inputs.x]\ntype = \"string\"\ndefault = \"1\"\n[[steps]]\nid = \"q\"\ntype = \"query\"\nconnection = \"lite\"\nsql = \"select ${inputs.x}\"\n";
    let save = json!({ "projectId": e.id, "id": "bad", "text": flow(bad) });
    refused(&agent.call("flow_upsert", save).await, "SQL cannot contain");
    e.write("bad", bad);
    refused(
        &agent.call("flow_run", e.run("bad")).await,
        "SQL cannot contain",
    );
    let run = json!({ "projectId": e.id, "id": "bad", "inputs": {} });
    assert!(e.window("flow.run", run).await.is_err());
    not_asked(&mut window).await;
    agent.close().await;
}

/// 사람이 열지 않은 연결과 운영 연결은 흐름으로 돌아가도 막힌다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_is_no_way_around_the_database_gate() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    std::fs::write(
        e.root.join(".pitwall/db/never.toml"),
        LITE.replace("app.db", "other.db").replace("lite", "never"),
    )
    .unwrap();
    std::fs::write(e.root.join("other.db"), "").unwrap();
    e.write("other", &READ.replace("\"lite\"", "\"never\""));
    refused(&agent.call("flow_run", e.run("other")).await, "open");
    e.write("read", READ);
    e.write("mark", WRITE);
    e.connection(&format!("{LITE}production = true\n")).await;
    for id in ["read", "mark"] {
        refused(&agent.call("flow_run", e.run(id)).await, "production");
        let preview = json!({ "projectId": e.id, "id": id, "runReads": true });
        refused(&agent.call("flow_preview", preview).await, "production");
    }
    not_asked(&mut window).await;
    assert_eq!(e.notes()[1], "two");
    agent.close().await;
}

/// 묻는 사이에 바뀐 흐름은 허락해도 돌지 않는다. 저장한 쿼리가 바뀌어도 같다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_while_the_person_decides_voids_the_approval() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    std::fs::create_dir_all(e.root.join(".pitwall/queries")).unwrap();
    let query = e.root.join(".pitwall/queries/mark.sql");
    let saved = "update t set note = 'marked' where id = 2";
    let step = "[[steps]]\nid = \"mark\"\ntype = \"query\"\nconnection = \"lite\"\naccess = \"write\"\nquery = \"mark\"\n";
    type Change<'a> = Box<dyn Fn() + 'a>;
    let changes: [Change<'_>; 2] = [
        Box::new(|| e.write("mark", &step.replace("\"mark\"\ntype", "\"other\"\ntype"))),
        Box::new(|| std::fs::write(&query, "delete from t").unwrap()),
    ];
    for change in changes {
        std::fs::write(&query, saved).unwrap();
        e.write("mark", step);
        let (result, ()) = tokio::join!(agent.call("flow_run", e.run("mark")), async {
            let request = next_request(&mut window).await;
            change();
            e.window(
                "mcp.approval.answer",
                json!({ "id": request.id, "answer": "once" }),
            )
            .await
            .unwrap();
        });
        assert_eq!(result.is_error, Some(true), "{}", text(&result));
        assert_eq!(e.notes(), [NASTY, "two"]);
    }
    agent.close().await;
}

/// 명령만 있는 흐름: 사람이 본 그 내용이면 묻지 않고, 흐름 · 입력값이 바뀌면 다시 묻는다.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_asks_until_the_person_saw_exactly_this_content() {
    let e = Env::new(&format!("[mcp]\nauto_approve = [\"exec\"]\n{ON}")).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let steps = "[inputs.name]\ntype = \"string\"\ndefault = \"ran\"\n".to_owned()
        + &TOUCH.replace("\"ran\"]", "\"${inputs.name}\"]");
    e.write("touch", &steps);
    let (result, request) = e.agent_runs(&agent, &mut window, "touch", "deny").await;
    assert!(!request.answers.contains(&McpApprovalAnswer::Session));
    assert_eq!(result.is_error, Some(true));
    assert!(!e.ran("ran"));
    let (result, _) = e.agent_runs(&agent, &mut window, "touch", "once").await;
    e.ended(&run_id(&result)).await;
    assert!(e.ran("ran"));

    e.ended(&run_id(&agent.call("flow_run", e.run("touch")).await))
        .await;
    not_asked(&mut window).await;

    let mut other = e.run("touch");
    other["inputs"] = json!({ "name": "other" });
    let (result, _) = tokio::join!(
        agent.call("flow_run", other),
        window_answers(&e.host, &mut window, &e.id, "deny")
    );
    assert_eq!(result.is_error, Some(true));
    e.write("touch", &format!("{steps}timeout = \"5s\"\n"));
    let (result, _) = e.agent_runs(&agent, &mut window, "touch", "deny").await;
    assert_eq!(result.is_error, Some(true));
    assert!(!e.ran("other"));
    agent.close().await;
}

/// 앞 단계의 값이 든 명령은 에이전트의 흐름에서 풀린 내용을 보이고 다시 묻는다. 에이전트는 답할 수 없다.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_filled_by_an_earlier_step_is_shown_again_before_it_runs() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write("say", &format!("{READ}{FILLED}"));
    for allow in [false, true] {
        let answer = if allow {
            // 앞에서 이 내용을 봤으므로 시작은 묻지 않는다.
            run_id(&agent.call("flow_run", e.run("say")).await)
        } else {
            run_id(&e.agent_runs(&agent, &mut window, "say", "once").await.0)
        };
        let status = e.until(&answer, &["asking"]).await;
        assert!(!e.ran("said"), "it ran before the answer");
        let ask = &status["ask"];
        assert_eq!(ask["kind"], "command");
        let args = ask["command"]["args"].as_array().unwrap();
        assert_eq!(args.last().unwrap(), NASTY);

        let mut other = ask.clone();
        other["hash"] = json!("sha256:0");
        assert!(e.answer(&answer, &other, true).await.is_err());
        assert!(
            e.host
                .services
                .catalog
                .tools()
                .iter()
                .all(|t| t.method != "flow.answer"),
            "an agent could answer itself"
        );
        e.answer(&answer, ask, allow).await.unwrap();
        assert!(
            e.answer(&answer, ask, true).await.is_err(),
            "a second answer"
        );
        let end = e.ended(&answer).await;
        assert_eq!(end["state"], if allow { "done" } else { "failed" }, "{end}");
        assert_eq!(e.ran("said"), allow);
    }
    // 셸도 SQL 도 값을 읽지 않았다.
    assert_eq!(std::fs::read_to_string(e.root.join("said")).unwrap(), NASTY);
    assert!(!e.ran("pwned"));
    assert_eq!(e.notes().len(), 2);
    // 사람이 돌린 흐름은 시작할 때 한 번만 묻는다.
    let (_, run) = e.window_runs("say", json!({})).await;
    assert_eq!(e.ended(&run).await["state"], "done");
    agent.close().await;
}

/// 도는 사이에 흐름이 바뀌면 다음 단계 앞에서 멈춘다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_while_it_runs_stops_it_before_the_next_step() {
    let e = Env::new(ON).await;
    let steps = format!(
        "[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nmessage = \"Go on?\"\n{}",
        WRITE.replace("type =", "needs = [\"ok\"]\ntype =")
    );
    e.write("mark", &steps);
    let (asked, run) = e.window_runs("mark", json!({})).await;
    assert_eq!(asked.unwrap()["everyTime"], true);
    let status = e.until(&run, &["asking"]).await;
    e.write("mark", &steps.replace("id = 2", "id > 0"));
    e.answer(&run, &status["ask"], true).await.unwrap();
    let end = e.ended(&run).await;
    assert_eq!(end["state"], "failed", "{end}");
    assert!(
        end["error"].as_str().unwrap().contains("changed while"),
        "{end}"
    );
    assert_eq!(e.notes()[1], "two");
}

/// 신뢰하지 않은 프로젝트: 이름만 보이고, 읽기도 저장도 실행도 없다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_untrusted_project_shows_only_names() {
    let e = Env::new(ON).await;
    e.write("read", READ);
    let registry = e.host.host.registry().unwrap();
    registry.set_trust(&e.id, false).unwrap();
    let agent = e.agent().await;
    let list = ok(&agent.call("flow_list", json!({ "projectId": e.id })).await);
    assert_eq!(list["trusted"], false);
    assert_eq!(list["flows"][0]["name"], "Flow");
    assert_eq!(list["flows"][0]["steps"], 0);
    for (tool, args) in [
        ("flow_get", e.run("read")),
        ("flow_run", e.run("read")),
        (
            "flow_validate",
            json!({ "projectId": e.id, "text": flow(READ) }),
        ),
        (
            "flow_preview",
            json!({ "projectId": e.id, "id": "read", "runReads": true }),
        ),
        (
            "flow_upsert",
            json!({ "projectId": e.id, "id": "new", "text": flow(READ) }),
        ),
    ] {
        let result = agent.call(tool, args).await;
        assert_eq!(result.is_error, Some(true), "{tool}: {}", text(&result));
    }
    let run = json!({ "projectId": e.id, "id": "read", "inputs": {} });
    assert!(e.window("flow.run", run).await.is_err());
    agent.close().await;
}

/// 돌려 보기는 읽기 쿼리만 돌린다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_preview_runs_the_reads_and_nothing_else() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let after = READ
        .replace("\"notes\"", "\"after\"\nneeds = [\"touch\"]")
        .to_owned();
    let draft = flow(&format!("{READ}{WRITE}{TOUCH}{after}"));
    let p = json!({ "projectId": e.id, "text": draft, "runReads": true });
    let out = ok(&agent.call("flow_preview", p).await);
    assert_eq!(out["error"], Value::Null);
    assert_eq!(out["asks"], true);
    let ran: Vec<(&str, bool)> = out["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["report"]["id"].as_str().unwrap(),
                !s["notRun"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        ran,
        [
            ("notes", true),
            ("mark", false),
            ("touch", false),
            ("after", false)
        ]
    );
    assert_eq!(out["steps"][0]["rows"][0]["note"], NASTY);
    not_asked(&mut window).await;
    assert_eq!(e.notes()[1], "two");
    assert!(!e.ran("ran"));
    agent.close().await;
}

/// 감사 · 실행 로그에 SQL, 값, 오류의 글이 없다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_kept_has_the_sql_or_the_values() {
    let e = Env::new(ON).await;
    let agent = e.agent().await;
    e.write(
        "read",
        &format!(
            "[inputs.who]\ntype = \"string\"\n{}params = {{ who = \"${{inputs.who}}\" }}\n",
            READ.replace("order by id", "where note <> :who")
        ),
    );
    let mut p = e.run("read");
    p["inputs"] = json!({ "who": "zebra-value" });
    let run = run_id(&agent.call("flow_run", p.clone()).await);
    assert_eq!(e.ended(&run).await["state"], "done");
    let draft = std::fs::read_to_string(e.file("read")).unwrap();
    let check = json!({ "projectId": e.id, "text": draft });
    ok(&agent.call("flow_validate", check).await);
    let mut preview = p;
    preview["runReads"] = json!(true);
    ok(&agent.call("flow_preview", preview).await);
    let logs = agent
        .call("run_logs", json!({ "projectId": e.id, "runId": run }))
        .await;
    let log = text(&logs);
    assert!(log.contains("notes: done, 2 rows"), "{log}");
    let mut kept = log;
    for row in e.host.audit_rows(4) {
        kept.push_str(&format!(
            "{} {}\n",
            row.args,
            row.detail.unwrap_or_default()
        ));
    }
    for secret in ["zebra-value", "select", "delete from"] {
        assert!(!kept.contains(secret), "{secret}: {kept}");
    }
    agent.close().await;
}

/// 읽은 뒤 바뀐 파일을 덮지 않고, 새 판이 만든 파일은 고쳐 쓰지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_or_newer_file_is_not_rewritten() {
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write("read", READ);
    let hash = ok(&agent.call("flow_get", e.run("read")).await)["hash"].clone();
    let newer = flow(READ).replace("schema = 1", "schema = 2");
    let unknown = flow(&format!("{READ}parallel = true\n"));
    for (now, says) in [
        (
            flow(&format!("{READ}retry = 1\n")),
            "changed after you read it",
        ),
        (newer, "not rewritten"),
        (unknown, "not rewritten"),
    ] {
        std::fs::write(e.file("read"), &now).unwrap();
        let before = if says == "not rewritten" {
            // 지금 내용을 읽었다고 해도 고치지 않는다.
            json!(sha256(&now))
        } else {
            hash.clone()
        };
        let save = json!({ "projectId": e.id, "id": "read", "text": flow(READ), "before": before });
        // 거절하지 않고 사람에게 물으면 답이 오지 않는다 — 기다리지 않고 떨어뜨린다.
        let answer = agent.call("flow_upsert", save.clone());
        let answer = tokio::time::timeout(Duration::from_secs(20), answer).await;
        refused(&answer.expect("asked the person instead of refusing"), says);
        assert!(e.window("flow.save", save).await.is_err());
        assert_eq!(std::fs::read_to_string(e.file("read")).unwrap(), now);
        let list = ok(&agent.call("flow_list", json!({ "projectId": e.id })).await);
        let listed = &list["flows"][0];
        assert_eq!(listed["problem"].is_string(), says == "not rewritten");
        assert_eq!(listed["problemCode"].is_string(), says == "not rewritten");
    }
    not_asked(&mut window).await;
    agent.close().await;
}

/// 창은 목록에 보인 지문으로 지운다. 묻는 사이 바뀐 파일은 지워지지 않는다. 읽지 못하는 흐름도 지울 수 있다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_listed_flow_is_deleted_only_while_it_is_the_file_that_was_listed() {
    let e = Env::new(ON).await;
    for id in ["same", "changed"] {
        e.write(id, READ);
    }
    std::fs::write(e.file("broken"), "schema = 1\nname = ").unwrap();
    let list = e
        .window("flow.list", json!({ "projectId": e.id }))
        .await
        .unwrap();
    e.write("changed", TOUCH);
    let flows = list["flows"].as_array().unwrap();
    assert_eq!(flows.len(), 3);
    for f in flows {
        let id = f["id"].as_str().unwrap();
        let gone = json!({ "projectId": e.id, "id": id, "text": null, "before": f["hash"].as_str().unwrap() });
        let answer = e.window("flow.save", gone).await;
        if id == "changed" {
            assert_eq!(answer.unwrap_err()["code"], pw_rpc::code::CONFLICT);
        } else {
            answer.unwrap();
        }
        assert_eq!(e.file(id).exists(), id == "changed", "{id}");
    }
}

/// 뒤 판의 단계 종류나 칸이 든 흐름: 그것만 쓸 수 없고, 어느 길로도 고쳐 쓰거나 돌리지 않는다. 기록의 모르는 값도 목록을 막지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flows_and_records_of_a_later_version_are_kept_and_do_not_run() {
    const LATER: [(&str, &str); 6] = [
        (
            "wait",
            "[[steps]]\nid = \"up\"\ntype = \"wait\"\nhost = \"staging\"\nscript = \"uptime\"\nargs = [\"a\"]\n",
        ),
        // 칸은 모두 아는 것이고 종류만 모른다.
        (
            "kind",
            "[[steps]]\nid = \"up\"\ntype = \"wait\"\nargs = [\"a\"]\n",
        ),
        (
            "inner",
            "[[steps]]\nid = \"in\"\ntype = \"each\"\nflow = \"read\"\ninputs = { month = \"1\" }\n",
        ),
        (
            "second",
            "[[steps]]\nid = \"touch\"\ntype = \"command\"\nprogram = \"touch\"\nargs = [\"ran\"]\n[[steps]]\nid = \"in\"\ntype = \"each\"\nneeds = [\"touch\"]\nflow = \"read\"\n",
        ),
        (
            "field",
            "[[steps]]\nid = \"touch\"\ntype = \"command\"\nprogram = \"touch\"\nargs = [\"ran\"]\nresume = \"ask\"\n",
        ),
        (
            "top",
            "[resume]\nkeep = true\n[[steps]]\nid = \"touch\"\ntype = \"command\"\nprogram = \"touch\"\nargs = [\"ran\"]\n",
        ),
    ];
    let e = Env::new(ON).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write("read", READ);
    for (id, steps) in LATER {
        e.write(id, steps);
    }
    let lists = [
        ok(&agent.call("flow_list", json!({ "projectId": e.id })).await).into(),
        e.window("flow.list", json!({ "projectId": e.id }))
            .await
            .unwrap(),
    ];
    for list in lists {
        let flows = list["flows"].as_array().unwrap();
        assert_eq!(flows.len(), LATER.len() + 1);
        for f in flows {
            let code = if f["id"] == "read" {
                Value::Null
            } else {
                json!("unknownPart")
            };
            assert_eq!(f["problemCode"], code, "{f}");
        }
    }
    for (id, _) in LATER {
        let text = std::fs::read_to_string(e.file(id)).unwrap();
        // 지금 내용을 읽었다고 해도 덮지 않는다.
        let save =
            json!({ "projectId": e.id, "id": id, "text": flow(READ), "before": sha256(&text) });
        let answer = agent.call("flow_upsert", save.clone());
        let answer = tokio::time::timeout(Duration::from_secs(20), answer).await;
        refused(
            &answer.expect("asked the person instead of refusing"),
            "not rewritten",
        );
        assert!(e.window("flow.save", save).await.is_err(), "{id}");
        let rename =
            json!([{ "op": "set", "step": null, "path": ["description"], "value": "mine" }]);
        let edit = json!({ "projectId": e.id, "text": text, "edits": rename });
        assert!(e.window("flow.edit", edit).await.is_err(), "{id}");
        let look = json!({ "projectId": e.id, "text": text });
        assert_eq!(
            e.window("flow.edit", look).await.unwrap()["editable"],
            false
        );

        refused(&agent.call("flow_run", e.run(id)).await, "");
        let preview = json!({ "projectId": e.id, "id": id, "runReads": true });
        refused(&agent.call("flow_preview", preview).await, "");
        let p = json!({ "projectId": e.id, "id": id, "inputs": {} });
        for method in ["flow.plan", "flow.run"] {
            let why = e.window(method, p.clone()).await.unwrap_err();
            assert_ne!(why["code"], 7201, "{id} {method} asked: {why}");
        }
        assert_eq!(std::fs::read_to_string(e.file(id)).unwrap(), text, "{id}");
    }
    not_asked(&mut window).await;
    assert!(!e.ran("ran"));

    // 다른 흐름은 그대로 돈다.
    let (_, run) = e.window_runs("read", json!({})).await;
    assert_eq!(e.ended(&run).await["state"], "done");
    // 실행 기록과 요청 이력에 뒤 판의 값이 있어도 열린다.
    let history = e.host.paths.state.join("runs/history.db");
    let logs = json!({ "projectId": e.id });
    let recorded = async || e.window("run.history.list", logs.clone()).await.unwrap();
    for _ in 0..500 {
        if recorded().await["entries"][0]["outcome"] == "exited" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let db = rusqlite::Connection::open(history).unwrap();
    let changed = db
        .execute(
            "update runs set kind = 'later', config_type = 'later', outcome = 'later', log = 'later', exit_remote = '{\"later\":1}'",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    let list = recorded().await;
    assert_eq!(list["entries"][0]["kind"], "later", "{list}");
    assert_eq!(list["entries"][0]["outcome"], "unknown", "{list}");
    assert_ne!(
        agent.call("run_history", logs.clone()).await.is_error,
        Some(true)
    );
    let audit = rusqlite::Connection::open(e.host.services.audit.file()).unwrap();
    let changed = audit
        .execute(
            "update calls set tool = 'flow_later', request = 'later', reason = 'later' where id = (select min(id) from calls)",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    let all = json!({ "projectId": e.id, "limit": 200, "auto": true });
    for method in ["mcp.audit.list", "mcp.requests.list"] {
        let list = e.window(method, all.clone()).await.unwrap();
        assert!(list.to_string().contains("flow_later"), "{method}: {list}");
    }
    agent.close().await;
}

/// 자리만 바꾸면 흐름 파일도 허락도 그대로다.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_node_changes_neither_the_flow_nor_what_was_approved() {
    let e = Env::new(ON).await;
    e.write("touch", TOUCH);
    let before = std::fs::read_to_string(e.file("touch")).unwrap();
    let (asked, run) = e.window_runs("touch", json!({})).await;
    assert_eq!(asked.unwrap()["everyTime"], false);
    e.ended(&run).await;
    let layout =
        json!({ "projectId": e.id, "id": "touch", "places": { "touch": { "x": 40, "y": 80 } } });
    e.window("flow.saveLayout", layout).await.unwrap();
    assert_eq!(std::fs::read_to_string(e.file("touch")).unwrap(), before);
    let (asked, run) = e.window_runs("touch", json!({})).await;
    assert_eq!(asked, None);
    e.ended(&run).await;
    let list = e
        .window("flow.list", json!({ "projectId": e.id }))
        .await
        .unwrap();
    assert_eq!(list["flows"].as_array().unwrap().len(), 1, "{list}");
}

/// 창의 확인도 본 내용에만 유효하다. 본 뒤에 바뀌었으면 새 내용을 보이고 다시 묻는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_window_confirms_only_the_content_it_saw() {
    let e = Env::new(ON).await;
    e.write("mark", WRITE);
    let seen = e.window("flow.plan", e.run("mark")).await.unwrap();
    e.write("mark", &WRITE.replace("'marked'", "'other'"));
    let mut p = e.run("mark");
    p["confirmed"] = seen["hash"].clone();
    let asked = e.window("flow.run", p.clone()).await.unwrap_err();
    assert_eq!(asked["code"], 7201, "{asked}");
    assert_ne!(asked["data"]["hash"], seen["hash"]);
    assert_eq!(e.notes()[1], "two");
    p["confirmed"] = asked["data"]["hash"].clone();
    let run = e.window("flow.run", p).await.unwrap();
    e.ended(run["runId"].as_str().unwrap()).await;
    assert_eq!(e.notes()[1], "other");
}

/// 창도 운영 연결의 파괴적인 문장에는 연결 이름을 친다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_destructive_statement_on_production_needs_the_name_typed() {
    let e = Env::new(ON).await;
    e.connection(&format!("{LITE}production = true\n")).await;
    e.write(
        "drop",
        &WRITE
            .replace("update t set note = 'marked' where id = 2", "drop table t")
            .replace("expect_rows = 1\n", ""),
    );
    let mut p = json!({ "projectId": e.id, "id": "drop", "inputs": {} });
    let asked = e.window("flow.run", p.clone()).await.unwrap_err();
    assert_eq!(asked["data"]["typeNames"], json!(["lite"]));
    p["confirmed"] = asked["data"]["hash"].clone();
    assert_eq!(
        e.window("flow.run", p.clone()).await.unwrap_err()["code"],
        7201
    );
    assert_eq!(e.notes().len(), 2);
    p["typed"] = json!(["lite"]);
    let run = e.window("flow.run", p).await.unwrap();
    assert_eq!(
        e.ended(run["runId"].as_str().unwrap()).await["state"],
        "done"
    );
}

/// 화면이 제 언어로 말할 수 있게, 아는 실패는 갈래와 수로 준다. 명령과 DB 의 글은 따로 준다.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failure_pitwall_knows_comes_with_its_kind() {
    let e = Env::new(ON).await;
    let failed = async |id: &str| {
        let (_, run) = e.window_runs(id, json!({})).await;
        let end = e.ended(&run).await;
        assert_eq!(end["state"], "failed", "{end}");
        end["steps"][0].clone()
    };
    e.write("rows", &WRITE.replace("id = 2", "id > 0"));
    let step = failed("rows").await;
    assert_eq!(step["reason"], "rowsDiffer", "{step}");
    assert_eq!(
        step["rowsDiffer"],
        json!({ "item": null, "expected": 1, "got": 2 })
    );
    assert_eq!(e.notes()[1], "two");

    let command = "[[steps]]\nid = \"c\"\ntype = \"command\"\nprogram = \"sh\"\nargs = [\"-c\", \"echo no such month >&2; exit 3\"]\n";
    e.write("exit", command);
    let step = failed("exit").await;
    assert_eq!(
        (&step["reason"], &step["exitCode"], &step["detail"]),
        (&json!("exited"), &json!(3), &json!("no such month")),
        "{step}"
    );

    e.write("read", READ);
    std::fs::remove_file(e.root.join("app.db")).unwrap();
    let step = failed("read").await;
    assert_eq!(step["reason"], "connection", "{step}");
    assert!(step["detail"].is_string(), "{step}");

    e.write("broken", "foreach = 1\n");
    let list = e
        .window("flow.list", json!({ "projectId": e.id }))
        .await
        .unwrap();
    let broken = &list["flows"][0];
    assert_eq!(broken["id"], "broken");
    assert_eq!(
        (&broken["problemCode"], &broken["problemLine"]),
        (&json!("unknownPart"), &json!(3)),
        "{broken}"
    );
}

fn sha256(text: &str) -> String {
    pw_flow::store::digest(text)
}

/// 편집기가 쓰는 길: 글을 고치고, 저장하고, 자리만 옮긴다. 고치는 것만으로는 아무것도 저장되지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_editor_changes_a_draft_and_saves_it_against_what_it_read() {
    let e = Env::new(ON).await;
    e.write("mark", &format!("# 손으로 적은 말\n{WRITE}"));
    let before = std::fs::read_to_string(e.file("mark")).unwrap();
    let opened = e.window("flow.get", e.run("mark")).await.unwrap();
    let edits = json!([
        { "op": "addStep", "step": { "id": "ok", "type": "confirm", "message": "계속할까요?" } },
        { "op": "set", "step": "mark", "path": ["needs"], "value": ["ok"] },
        { "op": "set", "path": ["name"], "value": "새 이름" },
    ]);
    let edit = json!({ "projectId": e.id, "text": opened["text"], "edits": edits });
    let draft = e.window("flow.edit", edit).await.unwrap();
    assert_eq!(draft["editable"], true);
    assert_eq!(draft["model"]["steps"].as_array().unwrap().len(), 2);
    assert!(draft["text"].as_str().unwrap().contains("# 손으로 적은 말"));
    assert_eq!(std::fs::read_to_string(e.file("mark")).unwrap(), before);

    let save =
        json!({ "projectId": e.id, "id": "mark", "text": draft["text"], "before": opened["hash"] });
    let saved = e.window("flow.save", save.clone()).await.unwrap();
    let text = std::fs::read_to_string(e.file("mark")).unwrap();
    assert_eq!(text, draft["text"].as_str().unwrap());
    // 그 사이에 바뀐 파일은 덮지 않는다.
    std::fs::write(e.file("mark"), before.replace("Flow", "Other")).unwrap();
    let mut late = save.clone();
    late["before"] = saved["hash"].clone();
    let refused = e.window("flow.save", late).await.unwrap_err();
    assert_eq!(refused["code"], pw_rpc::code::CONFLICT, "{refused}");

    let places = json!({ "mark": { "x": 10.5, "y": -20.0 }, "ok": { "x": 0.0, "y": 0.0 } });
    let layout = json!({ "projectId": e.id, "id": "mark", "places": places });
    e.window("flow.saveLayout", layout).await.unwrap();
    let again = e.window("flow.get", e.run("mark")).await.unwrap();
    assert_eq!(again["layout"], places);
}

/// 단계의 결과는 창만 읽는다. 로그에는 값이 없고, 다른 프로젝트의 창은 상태도 못 본다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_projects_window_reads_the_result_of_a_step() {
    let e = Env::new(ON).await;
    let (other, _) = trusted(&e.host, "beta");
    e.write("read", READ);
    let (_, run) = e.window_runs("read", json!({})).await;
    e.ended(&run).await;
    let ask = json!({ "projectId": e.id, "runId": run, "step": "notes" });
    let result = e.window("flow.result", ask.clone()).await.unwrap();
    assert_eq!(result["rows"][0]["note"], NASTY);
    assert_eq!(result["cut"], false);
    let status = json!({ "projectId": e.id, "runId": run });
    for (method, p) in [("flow.result", &ask), ("flow.status", &status)] {
        let refused = e.host.window_call(&other, method, p.clone()).await;
        assert!(refused.is_err(), "{method}: {refused:?}");
        let tools = e.host.services.catalog.tools();
        assert!(tools.iter().all(|t| t.method != method), "{method}");
    }
    // 제 프로젝트의 이름으로 물어도 남의 실행은 없다.
    for method in ["flow.result", "flow.status"] {
        let p = json!({ "projectId": other, "runId": run, "step": "notes" });
        let refused = e.host.window_call(&other, method, p).await.unwrap_err();
        assert_eq!(
            refused["code"],
            pw_rpc::code::NOT_FOUND,
            "{method}: {refused}"
        );
    }
    let agent = e.agent().await;
    let logs = agent
        .call("run_logs", json!({ "projectId": e.id, "runId": run }))
        .await;
    assert!(!text(&logs).contains("touch pwned"), "{}", text(&logs));
    agent.close().await;
}

/// 기다리는 흐름은 프로젝트를 고르지 않은 창에 이름과 시한만 보인다. 값은 없고, 프로젝트의 창은 이 목록을 못 연다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_that_waits_is_listed_by_name_for_the_window_without_a_project() {
    let e = Env::new(ON).await;
    assert_eq!(
        first_item(&e.host, "flow.waiting").await["items"],
        json!([])
    );
    let ask = "[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nname = \"보기\"\nmessage = \"Go on?\"\nneeds = [\"notes\"]\nshow = [\"${steps.notes.rows}\"]\n";
    e.write("ask", &format!("{READ}{ask}"));
    let (_, run) = e.window_runs("ask", json!({})).await;
    let status = e.until(&run, &["asking"]).await;
    let waiting = first_item(&e.host, "flow.waiting").await;
    let item = &waiting["items"][0];
    assert_eq!(item["runId"], run);
    assert_eq!(item["projectId"], e.id);
    assert_eq!(
        (&item["name"], &item["stepName"]),
        (&json!("Flow"), &json!("보기"))
    );
    assert!(!waiting.to_string().contains("touch pwned"), "{waiting}");
    let scope = pw_rpc::ConnectionScope::Project(e.id.clone());
    assert_eq!(first_item_in(&e.host, scope, "flow.waiting").await, None);
    e.answer(&run, &status["ask"], true).await.unwrap();
    e.ended(&run).await;
    assert_eq!(
        first_item(&e.host, "flow.waiting").await["items"],
        json!([])
    );
}

/// 보기만 하는 계획은 아무것도 돌리지 않고, 묻는 동안 흐름이 바뀌면 답을 기다리지 않고 멈춘다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_plan_runs_nothing_and_a_question_ends_when_the_flow_changes() {
    let e = Env::new(ON).await;
    e.write("mark", WRITE);
    let plan = e.window("flow.plan", e.run("mark")).await.unwrap();
    assert_eq!(
        (&plan["known"], &plan["everyTime"]),
        (&json!(false), &json!(true))
    );
    let step = &plan["changes"][0];
    assert_eq!(
        (&step["kind"], &step["expectRows"]),
        (&json!("flowStep"), &json!(1))
    );
    assert_eq!(plan["changes"][1]["kind"], "sql");
    assert_eq!(e.notes()[1], "two");

    let ask = format!(
        "[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nmessage = \"Go on?\"\n{}",
        WRITE.replace("type =", "needs = [\"ok\"]\ntype =")
    );
    e.write("ask", &ask);
    let (_, run) = e.window_runs("ask", json!({})).await;
    let status = e.until(&run, &["asking"]).await;
    e.write("ask", &ask.replace("id = 2", "id > 0"));
    let end = e.ended(&run).await;
    assert_eq!(end["state"], "failed");
    assert_eq!(end["steps"][0]["reason"], "changed", "{end}");
    assert!(e.answer(&run, &status["ask"], true).await.is_err());
    assert_eq!(e.notes()[1], "two");
}
