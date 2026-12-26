//! 에이전트용 읽기 전용 DB 사용자(`pw_db::agent_user`, 25-flow-plan.md): 있으면 그 사용자로만 읽고, 쓸 수 없으면 실패한다. 가짜 드라이버가
//! 받은 사용자 · 비밀번호로 본다. 진짜 서버의 권한은 `tests/live_agent_user.rs`.

mod common;

use std::fs;
use std::sync::Arc;

use common::{Conn, Fixture};
use pw_core::registry::plan::{APPROVAL_KEY, APPROVAL_REQUIRED};
use pw_db::DbSessions;
use pw_db_driver::fake::FakeDriver;
use pw_db_driver_sqlite::SqliteDriver;
use pw_db_types::{DbError, DbErrorKind, SqlDialect};
use pw_rpc::{ConnectionScope, RpcError, code as rpc_code};
use serde_json::{Value, json};

const DEV: &str = "schema = 1\nname = \"dev\"\ndriver = \"postgres\"\nhost = \"localhost\"\ndatabase = \"app\"\nuser = \"app_owner\"\npassword = { secret_ref = \"keychain\" }\n";
const READER: &str = "schema = 1\nuser = \"app_ro\"\npassword = { secret_ref = \"keychain\" }\n";

struct Env {
    f: Fixture,
    pg: FakeDriver,
}

impl Env {
    /// 사람이 원래 사용자로 연결을 연 프로젝트.
    async fn new() -> Self {
        let pg = FakeDriver::named("postgres", SqlDialect::Postgres);
        let mut drivers = pw_db::DriverRegistry::new();
        drivers.register(Arc::new(pg.clone())).unwrap();
        drivers.register(Arc::new(SqliteDriver::new())).unwrap();
        let f = Fixture::build(true, |router, connections| {
            pw_db::register(
                router,
                Arc::new(DbSessions::new(Arc::clone(connections), drivers)),
            );
        });
        f.write_db("dev.toml", DEV);
        let e = Self { f, pg };
        let mut w = e.f.window();
        w.set_password(&e.f.id, "dev", "owner-secret")
            .await
            .unwrap();
        e.browse(&mut w).await.unwrap();
        e
    }

    fn file(&self, name: &str) -> std::path::PathBuf {
        self.f.root.join(".pitwall/db-agent").join(name)
    }

    fn write(&self, name: &str, text: &str) {
        fs::create_dir_all(self.file("").as_path()).unwrap();
        fs::write(self.file(name), text).unwrap();
    }

    fn agent(&self) -> Conn {
        self.f.connect(ConnectionScope::Agent)
    }

    async fn browse(&self, w: &mut Conn) -> Result<Value, RpcError> {
        let p =
            json!({ "projectId": self.f.id, "connectionId": "dev", "kind": "table", "limit": 500 });
        w.call("db.schema.objects", p).await
    }

    async fn query(&self, agent: &mut Conn) -> Result<Value, RpcError> {
        let p = json!({ "projectId": self.f.id, "connectionId": "dev", "sql": "select 1" });
        agent.call("db.tool.query", p).await
    }

    async fn schema(&self, agent: &mut Conn) -> Result<Value, RpcError> {
        let p = json!({ "projectId": self.f.id, "connectionId": "dev" });
        agent.call("db.tool.schema", p).await
    }

    async fn agent_users(&self) -> Value {
        let mut w = self.f.window();
        w.call("db.connection.list", json!({ "projectId": self.f.id }))
            .await
            .unwrap()["agentUsers"]
            .clone()
    }

    async fn save_password(&self, password: &str) -> Result<Value, RpcError> {
        let target = self.agent_users().await[0]["state"]["target"].clone();
        let p = json!({ "projectId": self.f.id, "connectionId": "dev", "key": "agentPassword", "target": target, "value": password });
        self.f.window().call("db.secret.set", p).await
    }

    /// 마지막 접속의 (사용자, 비밀번호)와 접속 수.
    fn last(&self) -> (String, Option<String>, usize) {
        let specs = self.pg.connect_specs();
        let last = specs.last().unwrap();
        (
            last.user.clone().unwrap(),
            last.password.as_ref().map(|p| p.expose().to_owned()),
            specs.len(),
        )
    }

    /// 읽기 툴이 모두 거절하고 아무 접속도 하지 않는다.
    #[track_caller]
    fn refused(&self, what: &str, result: &Result<Value, RpcError>, before: usize) {
        let e = result.as_ref().unwrap_err();
        assert_eq!(e.code, rpc_code::PERMISSION_DENIED, "{what}: {e:?}");
        assert_eq!(
            e.data.as_ref().unwrap()["reason"],
            "agentUserUnusable",
            "{what}: {e:?}"
        );
        assert!(!format!("{e:?}").contains("secret-"), "{what}");
        assert_eq!(
            self.pg.connect_specs().len(),
            before,
            "{what}: it connected anyway"
        );
    }
}

#[tokio::test]
async fn without_the_file_agents_read_with_the_connections_own_user() {
    let e = Env::new().await;
    let out = e.query(&mut e.agent()).await.unwrap();
    assert_eq!(out["dbUser"], Value::Null);
    assert_eq!(e.last().0, "app_owner");
    assert_eq!(e.agent_users().await, json!([]));
}

#[tokio::test]
async fn with_the_file_agents_read_as_that_user_and_people_do_not() {
    let e = Env::new().await;
    e.write("dev.toml", READER);
    e.save_password("secret-ro").await.unwrap();
    let mut agent = e.agent();
    let out = e.query(&mut agent).await.unwrap();
    assert_eq!(out["dbUser"], "app_ro");
    assert!(
        out["audit"].as_str().unwrap().ends_with(" user=app_ro"),
        "{out}"
    );
    assert_eq!(
        (e.last().0.as_str(), e.last().1.as_deref()),
        ("app_ro", Some("secret-ro"))
    );
    // 창이 원래 사용자로 이미 읽어 캐시에 든 스키마를 에이전트가 받지 않는다 — 자기 사용자로 새로 연다.
    let before = e.last().2;
    e.schema(&mut agent).await.unwrap();
    assert_eq!((e.last().0.as_str(), e.last().2), ("app_ro", before + 1));
    // 창은 자기가 연 연결을 그대로 쓴다.
    e.browse(&mut e.f.window()).await.unwrap();
    assert_eq!(e.last().2, before + 1);
    assert_eq!(
        e.f.store.accounts().len(),
        2,
        "each user has its own keychain item"
    );
}

/// 규칙 1: 파일이 있는데 쓸 수 없으면 읽기가 실패한다. 어느 경우도 원래 사용자로 붙지 않는다.
#[tokio::test]
async fn an_unusable_file_fails_the_read_and_never_falls_back() {
    let e = Env::new().await;
    let mut agent = e.agent();
    let before = e.last().2;
    for (what, text) in [
        ("no password saved", READER),
        ("broken toml", "user = "),
        ("broken toml with a password", "password = secret-y ]"),
        (
            "an unknown field",
            "schema = 1\nuser = \"app_ro\"\nhost = \"other\"\n",
        ),
        (
            "a password in the file",
            "schema = 1\nuser = \"app_ro\"\npassword = \"secret-x\"\n",
        ),
        ("no user", "schema = 1\n"),
        ("a newer schema", "schema = 9\nuser = \"app_ro\"\n"),
        (
            "an unapproved variable",
            "schema = 1\nuser = \"app_ro\"\npassword = { env = \"RO_PW\" }\n",
        ),
        ("an empty file", ""),
    ] {
        e.write("dev.toml", text);
        e.refused(what, &e.query(&mut agent).await, before);
        e.refused(what, &e.schema(&mut agent).await, before);
    }
    fs::remove_file(e.file("dev.toml")).unwrap();
    fs::create_dir(e.file("dev.toml")).unwrap();
    e.refused("a folder in its place", &e.query(&mut agent).await, before);
    fs::remove_dir(e.file("dev.toml")).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/nowhere/x.toml", e.file("dev.toml")).unwrap();
        e.refused("a broken link", &e.query(&mut agent).await, before);
        fs::remove_file(e.file("dev.toml")).unwrap();
    }
    e.write("dev.local.toml", "user = 1");
    e.refused("a broken personal file", &e.query(&mut agent).await, before);
}

#[tokio::test]
async fn a_failed_login_is_the_answer_and_nothing_else_is_tried() {
    let e = Env::new().await;
    e.write("dev.toml", READER);
    e.save_password("secret-ro").await.unwrap();
    let before = e.last().2;
    e.pg.fail_connect(DbError::new(
        DbErrorKind::Auth,
        "password authentication failed for user \"app_ro\"",
    ));
    let err = e.query(&mut e.agent()).await.unwrap_err();
    assert!(format!("{err:?}").contains("app_ro"), "{err:?}");
    let users: Vec<_> =
        e.pg.connect_specs()
            .split_off(before)
            .into_iter()
            .map(|s| s.user.unwrap())
            .collect();
    assert_eq!(users, ["app_ro"]);
}

#[tokio::test]
async fn the_password_is_tied_to_the_user_and_the_server() {
    let e = Env::new().await;
    e.write("dev.toml", READER);
    e.save_password("secret-ro").await.unwrap();
    let mut agent = e.agent();
    e.query(&mut agent).await.unwrap();
    e.write("dev.toml", &READER.replace("app_ro", "someone_else"));
    e.refused("another user", &e.query(&mut agent).await, e.last().2);
    assert_eq!(e.agent_users().await[0]["state"]["reason"], "targetChanged");
}

/// 규칙 4: 개인 파일이 덮고, 저장소 파일의 규칙은 연결 파일과 같다. 환경 변수는 사람이 확인해야 쓴다.
#[tokio::test]
async fn a_personal_file_covers_the_shared_one_and_a_variable_needs_approval() {
    let e = Env::new().await;
    e.write("dev.toml", "schema = 1\nuser = \"app_ro\"\n");
    e.write(
        "dev.local.toml",
        "user = \"mine\"\npassword = { env = \"RO_PW\" }\n",
    );
    e.f.env.set("RO_PW", "secret-env");
    let mut agent = e.agent();
    e.refused("not approved yet", &e.query(&mut agent).await, e.last().2);
    let state = e.agent_users().await[0]["state"].clone();
    assert_eq!(state["kind"], "approvalRequired", "{state}");
    let p = json!({ "projectId": e.f.id, "connectionId": "dev", "approval": state["request"] });
    e.f.window().call("db.connection.approve", p).await.unwrap();
    e.query(&mut agent).await.unwrap();
    assert_eq!(
        (e.last().0.as_str(), e.last().1.as_deref()),
        ("mine", Some("secret-env"))
    );
}

/// 규칙 3: 연결이 없는 파일은 설정 오류로 보이고, 연결을 지우면 이 파일도 지운다.
#[tokio::test]
async fn a_file_without_a_connection_is_an_error_and_goes_with_its_connection() {
    let e = Env::new().await;
    e.write("devv.toml", READER);
    let shown = e.agent_users().await;
    assert_eq!(shown[0]["connectionId"], "devv");
    assert_eq!(shown[0]["state"]["kind"], "invalid");
    assert!(
        shown[0]["state"]["message"]
            .as_str()
            .unwrap()
            .contains("no db connection `devv`")
    );
    fs::remove_file(e.file("devv.toml")).unwrap();
    e.write("dev.toml", READER);
    e.write("dev.local.toml", "user = \"mine\"\n");
    e.save_password("secret-ro").await.unwrap();
    let p = json!({ "projectId": e.f.id, "connectionId": "dev" });
    e.f.window().call("db.connection.delete", p).await.unwrap();
    assert!(!e.file("dev.toml").exists() && !e.file("dev.local.toml").exists());
    assert_eq!(e.f.store.accounts(), Vec::<String>::new());
    assert_eq!(e.agent_users().await, json!([]));
}

/// 규칙 5: 에이전트는 이 파일을 쓰거나 지우거나 시험하지 못한다. 직접 지워진 것은 사람에게 알린다.
#[tokio::test]
async fn only_the_projects_window_changes_it_and_a_missing_file_is_told() {
    let e = Env::new().await;
    let base = json!({ "projectId": e.f.id, "connectionId": "dev" });
    let mut save = base.clone();
    save["config"] = json!({ "user": "app_ro", "password": { "kind": "keychain" } });
    e.write("dev.toml", READER);
    let text = fs::read_to_string(e.file("dev.toml")).unwrap();
    for scope in [
        ConnectionScope::Agent,
        ConnectionScope::Host,
        ConnectionScope::Project(e.f.other.clone()),
    ] {
        let mut c = e.f.connect(scope);
        for (method, params) in [
            ("db.agentUser.save", &save),
            ("db.agentUser.delete", &base),
            ("db.agentUser.test", &base),
        ] {
            let err = c.call(method, params.clone()).await.unwrap_err();
            assert_eq!(err.code, rpc_code::PERMISSION_DENIED, "{method}: {err:?}");
        }
    }
    assert_eq!(fs::read_to_string(e.file("dev.toml")).unwrap(), text);
    let mut w = e.f.window();
    w.call("db.agentUser.save", save).await.unwrap();
    e.save_password("secret-ro").await.unwrap();
    let tested = w.call("db.agentUser.test", base.clone()).await.unwrap();
    assert_eq!(tested["user"], "app_ro");
    fs::remove_file(e.file("dev.toml")).unwrap();
    assert_eq!(
        e.agent_users().await[0]["state"],
        json!({ "kind": "gone", "user": "app_ro" })
    );
    w.call("db.agentUser.delete", base).await.unwrap();
    assert_eq!(e.agent_users().await, json!([]));
}

/// 규칙 6: 쓰기는 원래 사용자로 붙는다 — 매번 묻는다.
#[tokio::test]
async fn an_approved_write_uses_the_connections_own_user() {
    let e = Env::new().await;
    e.write("dev.toml", READER);
    e.save_password("secret-ro").await.unwrap();
    let mut agent = e.agent();
    let mut p = json!({ "projectId": e.f.id, "connectionId": "dev", "sql": "update t set a = 1 where id = 2" });
    let asked = agent.call("db.tool.execute", p.clone()).await.unwrap_err();
    assert_eq!(asked.code, APPROVAL_REQUIRED);
    p[APPROVAL_KEY] = json!({ "hash": asked.data.unwrap()["plan"]["hash"] });
    agent.call("db.tool.execute", p).await.unwrap();
    assert_eq!(e.last().0, "app_owner");
}

#[tokio::test]
async fn untrusted_projects_show_nothing_and_sqlite_has_no_users() {
    let e = Env::new().await;
    e.f.write_db(
        "lite.toml",
        "schema = 1\nname = \"lite\"\ndriver = \"sqlite\"\npath = \"app.db\"\n",
    );
    e.write("lite.toml", "schema = 1\nuser = \"x\"\n");
    let shown = e.agent_users().await;
    assert!(
        shown[0]["state"]["message"]
            .as_str()
            .unwrap()
            .contains("sqlite"),
        "{shown}"
    );
    e.f.projects.set_trust(&e.f.id, false).unwrap();
    assert_eq!(e.agent_users().await, json!([]));
}
