//! 설계의 예(실패한 청구서 다시 만들기 — `pw_flow` 의 `example-reissue.toml`)를 실 PostgreSQL 과 실 프로세스로 끝까지 돌린다(25-flow-plan.md).
//! 읽기 전용 트랜잭션이 막는 것과 막지 못하는 것도 여기서 잰다. MySQL · MariaDB 는 예와 되돌리기만 본다(MariaDB 는 MySQL 시험을 그 URL 로
//! 돈다). 화면에서부터는 `apps/desktop/src-tauri/src/mcp_tests/flow_screen.rs`.
#![cfg(all(any(pw_live_pg, pw_live_mysql), unix))]

mod common;

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use common::{Conn, Fixture};
use pw_db::DbSessions;
use pw_db_driver::live::{LiveDb, endpoint};
use pw_flow::host::{Flows, HostParts};
use pw_flow::methods::CONFIRM_REQUIRED;
use pw_rpc::RpcError;
use pw_rpc::protocol::StreamOutcome;
use pw_run::runs::Runs;
use serde_json::{Value, json};

const EXAMPLE: &str = include_str!("../../pw-flow/src/example-reissue.toml");
const NASTY: &str = "'; drop table invoices; --\n\"큰따옴표\" 한글 $(id) ${inputs.month}";

struct Env {
    f: Fixture,
    w: Conn,
    /// 이 시험의 스키마. 시험끼리 표가 겹치지 않는다.
    schema: String,
}

impl Env {
    #[cfg(pw_live_pg)]
    async fn new(schema: &str) -> Self {
        let driver = Arc::new(pw_db_driver_pg::PgDriver::new());
        Self::on(LiveDb::Pg, driver, schema).await
    }

    #[cfg(pw_live_mysql)]
    async fn mysql(schema: &str) -> Self {
        let driver = Arc::new(pw_db_driver_mysql::MysqlDriver::new());
        Self::on(LiveDb::Mysql, driver, schema).await
    }

    async fn on(live: LiveDb, driver: Arc<dyn pw_db_driver::DbDriver>, schema: &str) -> Self {
        let url = live.url();
        let end = endpoint(live, &url).unwrap();
        let kind = driver.id().to_owned();
        let rest = url.split_once("://").unwrap().1;
        let (authority, path) = rest.split_once('/').unwrap();
        let user = authority.split([':', '@']).next().unwrap();
        let database = path.split(['?', '#']).next().unwrap();
        let mut drivers = pw_db::DriverRegistry::new();
        drivers.register(driver).unwrap();
        let runs = Runs::new(Arc::new(pw_runtime::Runtime::new(
            pw_runtime::LoginShell::new(None, Duration::from_secs(1)),
        )));
        let mut kept = None;
        let f = Fixture::build(true, |router, connections| {
            let sessions = Arc::new(DbSessions::new(Arc::clone(connections), drivers));
            pw_db::register(router, Arc::clone(&sessions));
            let flows = Flows::new(sessions, runs.clone());
            pw_flow::methods::register(router, &flows);
            kept = Some(flows);
        });
        runs.attach(pw_run::runs::HostParts {
            paths: f.app.clone(),
            projects: f.projects.clone(),
            bus: f.bus.clone(),
        });
        kept.unwrap().attach(HostParts {
            paths: f.app.clone(),
            projects: f.projects.clone(),
            bus: f.bus.clone(),
        });
        f.write_db(
            "local-pg.toml",
            &format!(
                "schema = 1\nname = \"local-pg\"\ndriver = \"{kind}\"\nhost = \"{}\"\nport = {}\nuser = \"{user}\"\ndatabase = \"{database}\"\nsslmode = \"disable\"\npassword = {{ secret_ref = \"keychain\" }}\n",
                end.host, end.port
            ),
        );
        let mut w = f.window();
        if let Some(password) = &end.password {
            w.set_password(&f.id, "local-pg", password).await.unwrap();
        }
        let mut e = Self {
            f,
            w,
            schema: schema.to_owned(),
        };
        let cascade = if matches!(live, LiveDb::Pg) {
            " cascade"
        } else {
            ""
        };
        e.console(&[
            format!("drop schema if exists {schema}{cascade}"),
            format!("create schema {schema}"),
            format!(
                "create table {schema}.invoices (id int primary key, customer_id varchar(20), month varchar(20), status varchar(20), file_path varchar(200) unique)"
            ),
            format!(
                "insert into {schema}.invoices (id, customer_id, month, status) values (17, 'c1', '2026-11', 'failed'), (18, 'c2', '2026-11', 'failed'), (19, 'c3', '2026-11', 'ready'), (20, 'c4', '2026-10', 'failed')"
            ),
        ])
        .await;
        e
    }

    /// 사람이 콘솔에서 돌린다. MySQL 의 DDL 은 스스로 커밋해 흐름의 단계로는 돌 수 없다.
    async fn console(&mut self, statements: &[String]) {
        let open = json!({ "projectId": self.f.id, "connectionId": "local-pg" });
        let session =
            self.w.call("db.session.open", open).await.unwrap()["session"]["sessionId"].clone();
        for sql in statements {
            let mut p = json!({ "sessionId": session, "sql": sql });
            for attempt in 0.. {
                let stream = match self.w.start("db.query.execute", p.clone()).await {
                    Err(e) if e.code == pw_db::gate::code::CONFIRM_REQUIRED && attempt == 0 => {
                        let asked = e.data.unwrap();
                        p["confirmed"] = json!({ "grade": asked["grade"], "statementsHash": asked["statementsHash"] });
                        continue;
                    }
                    other => other.unwrap(),
                };
                match self.w.collect(stream).await.1 {
                    StreamOutcome::Completed => break,
                    StreamOutcome::Failed { error }
                        if error.code == pw_db::gate::code::CONFIRM_REQUIRED && attempt == 0 =>
                    {
                        let asked = error.data.unwrap();
                        p["confirmed"] = json!({ "grade": asked["grade"], "statementsHash": asked["statementsHash"] });
                    }
                    other => panic!("{sql}: {other:?}"),
                }
            }
        }
        let close = json!({ "sessionId": session });
        self.w.call("db.session.close", close).await.unwrap();
    }

    /// 쓰기 한 단계짜리 흐름으로 준비한다.
    #[cfg(pw_live_pg)]
    async fn write(&mut self, sql: &str) {
        self.save(
            "setup",
            &format!(
                "schema = 1\nname = \"setup\"\n[[steps]]\nid = \"s\"\ntype = \"query\"\nconnection = \"local-pg\"\naccess = \"write\"\nsql = {}\n",
                json!(sql)
            ),
        );
        let end = self.run("setup", json!({})).await;
        assert_eq!(end["state"], "done", "{sql}: {end}");
    }

    async fn read(&mut self, sql: &str) -> Value {
        self.save("read", &read_flow(sql));
        self.run("read", json!({})).await
    }

    fn save(&self, id: &str, text: &str) {
        let dir = self.f.root.join(".pitwall/flow");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{id}.toml")), text).unwrap();
    }

    /// 예를 이 시험의 표와, `out.json` 을 내는 명령으로.
    fn example(&self, out: &Value) {
        let program = EXAMPLE
            .lines()
            .map(|line| match line.split(" = ").next() {
                Some("program") => "program = \"sh\"".to_owned(),
                Some("args") => {
                    "args = [\"-c\", 'cat > in.json; printf %s \"$1\" > month; cat out.json', \"sh\", \"${inputs.month}\"]".to_owned()
                }
                _ => line
                    .replace("from invoices", &format!("from {}.invoices", self.schema))
                    .replace("update invoices", &format!("update {}.invoices", self.schema)),
            })
            .collect::<Vec<_>>()
            .join("\n");
        self.save("reissue", &program);
        fs::write(self.f.root.join("out.json"), out.to_string()).unwrap();
    }

    async fn start(&mut self, id: &str, inputs: Value) -> Result<Value, RpcError> {
        let mut p = json!({ "projectId": self.f.id, "id": id, "inputs": inputs });
        match self.w.call("flow.run", p.clone()).await {
            Err(e) if e.code == CONFIRM_REQUIRED => {
                p["confirmed"] = e.data.unwrap()["hash"].clone();
                self.w.call("flow.run", p).await
            }
            other => other,
        }
    }

    async fn run(&mut self, id: &str, inputs: Value) -> Value {
        let run = self.start(id, inputs).await.unwrap()["runId"].clone();
        let p = json!({ "projectId": self.f.id, "runId": run });
        for _ in 0..1000 {
            let status = self.w.call("flow.status", p.clone()).await.unwrap();
            if status["state"] != "running" {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the flow never ended");
    }

    async fn rows(&mut self) -> Value {
        let sql = format!(
            "select id, status, file_path from {}.invoices order by id",
            self.schema
        );
        self.read(&sql).await["outputs"]["rows"].clone()
    }
}

fn read_flow(sql: &str) -> String {
    format!(
        "schema = 1\nname = \"read\"\n[[steps]]\nid = \"s\"\ntype = \"query\"\nconnection = \"local-pg\"\nsql = {}\n[outputs]\nrows = \"${{steps.s.rows}}\"\n",
        json!(sql)
    )
}

const UNTOUCHED: &str = r#"[{"file_path":null,"id":17,"status":"failed"},{"file_path":null,"id":18,"status":"failed"},{"file_path":null,"id":19,"status":"ready"},{"file_path":null,"id":20,"status":"failed"}]"#;

#[cfg(pw_live_pg)]
#[tokio::test(flavor = "multi_thread")]
async fn live_pg_flow_runs_the_design_example() {
    runs_the_design_example(Env::new("flow_example").await).await;
}

#[cfg(pw_live_mysql)]
#[tokio::test(flavor = "multi_thread")]
async fn live_mysql_flow_runs_the_design_example() {
    runs_the_design_example(Env::mysql("flow_example").await).await;
}

async fn runs_the_design_example(mut e: Env) {
    e.example(&json!({ "files": [{ "id": 17, "path": NASTY }, { "id": 18, "path": "b.pdf" }] }));
    let end = e.run("reissue", json!({ "month": "2026-11" })).await;
    assert_eq!(end["state"], "done", "{end}");
    assert_eq!(end["outputs"]["updated"], 2);
    // 앞 단계의 행이 명령의 표준 입력으로, 입력값이 인자 하나로 갔다.
    let read = |name: &str| fs::read_to_string(e.f.root.join(name)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&read("in.json")).unwrap(),
        json!([{ "id": 17, "customer_id": "c1" }, { "id": 18, "customer_id": "c2" }])
    );
    assert_eq!(read("month"), "2026-11");
    let rows = e.rows().await;
    assert_eq!(
        rows.as_array().unwrap().len(),
        4,
        "the table is gone: {rows}"
    );
    assert_eq!(
        rows[0],
        json!({ "id": 17, "status": "ready", "file_path": NASTY })
    );
    assert_eq!(rows[3]["status"], "failed");
}

#[cfg(pw_live_pg)]
#[tokio::test(flavor = "multi_thread")]
async fn live_pg_flow_undoes_the_whole_last_step_when_an_item_fails() {
    undoes_the_whole_last_step_when_an_item_fails(Env::new("flow_undo").await).await;
}

#[cfg(pw_live_mysql)]
#[tokio::test(flavor = "multi_thread")]
async fn live_mysql_flow_undoes_the_whole_last_step_when_an_item_fails() {
    undoes_the_whole_last_step_when_an_item_fails(Env::mysql("flow_undo").await).await;
}

async fn undoes_the_whole_last_step_when_an_item_fails(mut e: Env) {
    for (files, says) in [
        // 없는 행이라 바뀐 행 수가 0이다.
        (
            json!([{ "id": 17, "path": "a" }, { "id": 99, "path": "b" }]),
            "item 2: expected 1",
        ),
        // 고유 제약에 걸린다.
        (
            json!([{ "id": 17, "path": "a" }, { "id": 18, "path": "a" }]),
            "item 2: ",
        ),
    ] {
        e.example(&json!({ "files": files }));
        let end = e.run("reissue", json!({ "month": "2026-11" })).await;
        assert_eq!(end["state"], "failed", "{end}");
        assert!(end["error"].as_str().unwrap().contains(says), "{end}");
        assert_eq!(e.rows().await.to_string(), UNTOUCHED);
    }
}

/// 이름은 조회처럼 보이는 함수가 쓰기를 해도 DB 가 막는다.
#[cfg(pw_live_pg)]
#[tokio::test(flavor = "multi_thread")]
async fn live_pg_flow_reads_cannot_write_through_a_function() {
    let mut e = Env::new("flow_read").await;
    e.write(
        "create function flow_read.get_invoice() returns int language sql volatile as 'update flow_read.invoices set status = ''stolen'' returning id'",
    )
    .await;
    let end = e.read("select flow_read.get_invoice() as id").await;
    assert_eq!(end["state"], "failed", "{end}");
    let error = end["error"].as_str().unwrap();
    assert!(error.contains("read-only transaction"), "{error}");
    assert_eq!(e.rows().await.to_string(), UNTOUCHED);
}

/// 읽기 전용 트랜잭션이 막지 못하는 것들은 분류기가 앞에서 거절한다. 하나라도 지나면 이 목록과 문서의 「막지 못하는 것」 을 고친다.
#[cfg(pw_live_pg)]
#[tokio::test(flavor = "multi_thread")]
async fn live_pg_flow_refuses_what_a_read_only_transaction_lets_through() {
    let mut e = Env::new("flow_refuse").await;
    for sql in [
        "select pg_notify('c', 'x')",
        "select pg_advisory_lock(7)",
        "select set_config('app.x', '1', false)",
        "select pg_read_file('/etc/passwd')",
        "select pg_terminate_backend(1)",
        "select pg_logical_emit_message(false, 'a', 'b')",
        "copy (select 1) to program 'true'",
        "set transaction read write",
    ] {
        e.save("read", &read_flow(sql));
        let refused = e.start("read", json!({})).await;
        assert!(refused.is_err(), "{sql}: {refused:?}");
    }
}

/// 에이전트용 사용자가 있으면 읽기 단계는 그 사용자로만 붙고, 볼 수 없는 표는 실패한다. 쓰기 단계는 원래 사용자다.
#[cfg(pw_live_pg)]
#[tokio::test(flavor = "multi_thread")]
async fn live_pg_flow_reads_with_the_agent_user_and_never_falls_back() {
    let mut e = Env::new("flow_user").await;
    let role = "flow_reader";
    // 시험용 서버의 시험용 사용자다.
    let password = format!("reader-{}", std::process::id());
    for sql in [
        format!("drop role if exists {role}"),
        format!("create role {role} login password '{password}'"),
        format!("grant usage on schema flow_user to {role}"),
        format!("grant select (id) on flow_user.invoices to {role}"),
    ] {
        e.write(&sql).await;
    }
    let id = e.f.id.clone();
    let config = json!({ "user": role, "password": { "kind": "keychain" } });
    let save = json!({ "projectId": id, "connectionId": "local-pg", "config": config, "location": "shared" });
    e.w.call("db.agentUser.save", save).await.unwrap();
    let ids = "select id from flow_user.invoices order by id";
    // 비밀번호가 없으면 원래 사용자로 돌아가지 않고 실패한다.
    let end = e.read(ids).await;
    assert!(end["error"].as_str().unwrap().contains("password"), "{end}");

    let list = json!({ "projectId": id });
    let users = e.w.call("db.connection.list", list).await.unwrap()["agentUsers"].clone();
    let secret = json!({ "projectId": id, "connectionId": "local-pg", "key": "agentPassword", "target": users[0]["state"]["target"], "value": password });
    e.w.call("db.secret.set", secret).await.unwrap();
    let end = e.read(ids).await;
    assert_eq!(end["state"], "done", "{end}");
    assert_eq!(end["steps"][0]["dbUser"], role);
    let end = e.read("select status from flow_user.invoices").await;
    assert!(
        end["error"].as_str().unwrap().contains("permission denied"),
        "{end}"
    );
    e.write("update flow_user.invoices set status = 'ready' where id = 17")
        .await;
}
