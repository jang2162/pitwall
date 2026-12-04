//! 원격 체크아웃의 `sql` 실행 구성(18-m7-plan M7-33 · 판정 7.5-2 — 로컬 `sql` 과 같은 비밀 길). Relay 의 Host 와 같은 조립(연결
//! 관리자 · DB 세션 · `secret.*` · 실행 관리자 · `run.sql.start` · 실행 툴)을 가짜 드라이버로 실제 RPC 세션 너머에서 본다. Desktop 은
//! `secret.requests` 를 열고 답하는 가짜다(Desktop 쪽 판정 — 그 창이 그 연결로 `run.sql.start` 를 기다리는 동안만 · 그 머신 링크로만
//! — 은 `pw_remote::secrets` 의 시험 `a_window_sql_run_reads_only_its_connections_secret_on_its_machine`).
//!
//! 비밀은 그 실행의 연결로만 가고 Relay 의 디스크 · 로그 · 콘솔 · 실행 정보 · 오류에 남지 않는다. 에이전트의 `run_start`(`run.tool.start`)
//! 는 Desktop 에 묻지 않아 비밀이 에이전트의 응답에 섞일 길이 없다.

mod common;

use std::fmt;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use common::{Conn, Fixture, StreamMsg, target_of};
use pw_db::DbSessions;
use pw_db::desktop_secret::{DesktopSecrets, SecretRequest, SecretRequestOp};
use pw_db::secret::SecretStore;
use pw_db_driver::fake::FakeDriver;
use pw_db_types::{DbError, DbErrorKind, SqlDialect};
use pw_rpc::{ConnectionScope, code as rpc_code};
use pw_run::runs::Runs;
use serde_json::{Value, json};

const PLANTED: &str = "PLANTED-remote-sql-9d2a";
const DEV: &str = "schema = 1\nname = \"dev\"\ndriver = \"postgres\"\nhost = \"db.internal\"\nuser = \"app\"\npassword = { secret_ref = \"keychain\" }\n";
const LABEL: &str = "SHA256:dev/project-1";

/// 이 시험 바이너리의 모든 스레드가 쓰는 로그(필드 · 메시지 · 스팬 속성 글). 비밀이 로그로 새는지 본다.
fn logs() -> &'static Mutex<String> {
    static LOGS: OnceLock<Mutex<String>> = OnceLock::new();
    LOGS.get_or_init(|| {
        tracing::subscriber::set_global_default(Capture).expect("one subscriber");
        Mutex::new(String::new())
    })
}

struct Capture;

struct Fields<'a>(&'a mut String);

impl tracing::field::Visit for Fields<'_> {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn fmt::Debug) {
        self.0.push_str(&format!(" {field}={value:?}"));
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        self.0.push_str(&format!(" {field}={value}"));
    }
}

impl Capture {
    fn keep(&self, record: impl FnOnce(&mut Fields<'_>)) {
        let mut line = String::new();
        record(&mut Fields(&mut line));
        let mut logs = logs().lock().unwrap();
        logs.push_str(&line);
        logs.push('\n');
    }
}

impl tracing::Subscriber for Capture {
    fn register_callsite(
        &self,
        _: &'static tracing::Metadata<'static>,
    ) -> tracing::subscriber::Interest {
        tracing::subscriber::Interest::always()
    }

    fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
        true
    }

    fn max_level_hint(&self) -> Option<tracing::level_filters::LevelFilter> {
        Some(tracing::level_filters::LevelFilter::TRACE)
    }

    fn new_span(&self, span: &tracing::span::Attributes<'_>) -> tracing::span::Id {
        self.keep(|f| span.record(f));
        tracing::span::Id::from_u64(1)
    }

    fn record(&self, _: &tracing::span::Id, values: &tracing::span::Record<'_>) {
        self.keep(|f| values.record(f));
    }

    fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}

    fn event(&self, event: &tracing::Event<'_>) {
        self.keep(|f| event.record(f));
    }

    fn enter(&self, _: &tracing::span::Id) {}

    fn exit(&self, _: &tracing::span::Id) {}
}

struct Env {
    f: Fixture,
    pg: FakeDriver,
    secrets: DesktopSecrets,
    runs: Runs,
}

fn env() -> Env {
    let pg = FakeDriver::named_with(
        "postgres",
        SqlDialect::Postgres,
        FakeDriver::full_capabilities(),
    );
    let mut drivers = pw_db::DriverRegistry::new();
    drivers.register(Arc::new(pg.clone())).unwrap();
    let secrets = DesktopSecrets::with_wait(Duration::from_secs(3));
    let store = Arc::new(secrets.clone());
    let as_store: Arc<dyn SecretStore> = store.clone();
    let runs = Runs::new(Arc::new(pw_runtime::Runtime::new(
        pw_runtime::LoginShell::new(None, Duration::from_secs(1)),
    )));
    let for_router = runs.clone();
    let f = Fixture::build_with_secrets(true, Some(as_store), |router, connections| {
        let sessions = Arc::new(DbSessions::new(Arc::clone(connections), drivers));
        pw_db::register(router, Arc::clone(&sessions));
        pw_db::run_sql::register(router, sessions, for_router.clone());
        pw_run::runs::methods::register(router, for_router);
        store.register(router);
    });
    // 에이전트의 실행 툴이 레지스트리를 읽는다.
    runs.attach(pw_run::runs::HostParts {
        paths: f.app.clone(),
        projects: f.projects.clone(),
        bus: f.bus.clone(),
    });
    f.write_db("dev.toml", DEV);
    for (rel, text) in [
        ("db/check.sql", "SELECT 1;\n"),
        (
            ".pitwall/run/check.toml",
            "schema = 1\nname = \"check\"\ntype = \"sql\"\nconnection = \"dev\"\nfiles = [\"db/check.sql\"]\n",
        ),
    ] {
        let at = f.root.join(rel);
        fs::create_dir_all(at.parent().unwrap()).unwrap();
        fs::write(at, text).unwrap();
    }
    Env {
        f,
        pg,
        secrets,
        runs,
    }
}

/// 붙은 가짜 Desktop: 받은 청을 기록하고 읽기에는 `item`, 두기 · 지우기에는 `done` 으로 답한다.
struct Desktop {
    seen: Arc<Mutex<Vec<SecretRequest>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Desktop {
    async fn attach(f: &Fixture, secrets: &DesktopSecrets, item: Value) -> Self {
        let mut conn = f.connect(ConnectionScope::Host);
        let stream = conn.start("secret.requests", Value::Null).await.unwrap();
        conn.credit(stream, 64);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&seen);
        let task = tokio::spawn(async move {
            while let Some(StreamMsg::Chunk(data)) =
                conn.next_in(stream, Duration::from_secs(30)).await
            {
                let request: SecretRequest = serde_json::from_value(data).unwrap();
                record.lock().unwrap().push(request.clone());
                let answer = match &request.op {
                    SecretRequestOp::Read => json!({ "kind": "value", "item": item.to_string() }),
                    _ => json!({ "kind": "done" }),
                };
                conn.call(
                    "secret.answer",
                    json!({ "id": request.id, "answer": answer }),
                )
                .await
                .unwrap();
            }
        });
        for _ in 0..400 {
            if secrets.desktops() > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(secrets.desktops(), 1);
        Self { seen, task }
    }

    fn seen(&self) -> Vec<SecretRequest> {
        self.seen.lock().unwrap().clone()
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Desktop 키체인의 항목(값과 대상의 JSON).
async fn item(w: &mut Conn, project: &str) -> Value {
    let entry = w
        .call(
            "db.connection.get",
            json!({ "projectId": project, "connectionId": "dev" }),
        )
        .await
        .unwrap();
    json!({ "v": 1, "target": target_of(&entry["config"]), "value": PLANTED })
}

/// `dir` 아래 어느 파일에도 `needle` 의 바이트가 없다(Relay 의 디스크 — 앱 폴더 · 상태 DB · 프로젝트).
fn assert_nowhere_on_disk(dir: &Path, needle: &str) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            assert_nowhere_on_disk(&path, needle);
        } else if let Ok(bytes) = fs::read(&path) {
            assert!(
                !bytes.windows(needle.len()).any(|w| w == needle.as_bytes()),
                "the secret is on disk in {}",
                path.display()
            );
        }
    }
}

fn start(e: &Env, connection: &str) -> Value {
    json!({ "projectId": e.f.id, "configId": "check", "connectionId": connection })
}

/// 완료 기준 ① ②: 창이 돌린 원격 `sql` 구성은 그 요청(창 label · `run.sql.start` 의 요청 id)을 대고 Desktop 에 그 연결의 비밀
/// 읽기 하나를 청해, 받은 비밀로 드라이버에 붙는다. 비밀은 콘솔 · 실행 정보 · 실행 목록 · 오류 · 로그 · 디스크에 남지 않는다. 창이
/// 실은 연결이 구성의 연결이 아니면 열기 전에 거절하고 청하지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_window_sql_run_connects_with_the_desktops_secret_and_keeps_it_nowhere() {
    logs();
    let e = env();
    let mut w =
        e.f.connect_in(ConnectionScope::Project(e.f.id.clone()), Some(LABEL));
    let value = item(&mut w, &e.f.id).await;
    let desktop = Desktop::attach(&e.f, &e.secrets, value).await;

    let info = w.call("run.sql.start", start(&e, "dev")).await.unwrap();
    let specs = e.pg.connect_specs();
    assert_eq!(specs.len(), 1);
    assert_eq!(
        specs[0]
            .password
            .as_ref()
            .map(|p| p.expose().to_owned())
            .as_deref(),
        Some(PLANTED)
    );
    // 청은 하나 — 그 창의 `run.sql.start`(요청 id 2 — 1 은 `db.connection.get`)가 그 연결의 비밀을 읽는다.
    let seen = desktop.seen();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(
        (
            seen[0].call.window.as_str(),
            seen[0].call.request.as_str(),
            seen[0].connection_id.as_str(),
            &seen[0].op
        ),
        (LABEL, "2", "dev", &SecretRequestOp::Read)
    );

    let run = e
        .runs
        .find(&e.f.id, info["runId"].as_str().unwrap())
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), run.exited())
        .await
        .expect("the run ends");
    let console = run.with_log(|log| String::from_utf8(log.read(0, usize::MAX).bytes).unwrap());
    assert!(console.contains("done"), "{console}");
    // 사람이 보는 실행 화면의 첫 줄이 어느 연결로 붙었는지 이름을 보인다(리뷰 반영 — 비밀을 고르는 것은 원격의 구성이다).
    assert!(console.starts_with("sql: 1 file on `dev`"), "{console}");
    let listed = w
        .call("run.list", json!({ "projectId": e.f.id }))
        .await
        .unwrap();
    for shown in [console, info.to_string(), listed.to_string()] {
        assert!(!shown.contains(PLANTED), "{shown}");
    }

    // 구성의 연결이 아닌 연결을 실으면 열기 전에 거절한다 — 청 · 드라이버 연결이 늘지 않는다.
    let other = w
        .call("run.sql.start", start(&e, "other"))
        .await
        .unwrap_err();
    assert_eq!(other.code, rpc_code::INVALID_PARAMS, "{other:?}");
    assert_eq!(desktop.seen().len(), 1);
    assert_eq!(e.pg.connect_specs().len(), 1);

    // 비밀을 받은 뒤 드라이버가 실패해도 오류에 비밀이 없다 — 드라이버 오류가 비밀번호를 되풀이해도 가린다(19-v1-plan V1-19 의
    // 원격 길 — 로컬과 같은 자리 `pw_db_driver::redact`).
    e.pg.fail_connect(DbError::new(
        DbErrorKind::Auth,
        format!("password authentication failed for password {PLANTED}"),
    ));
    let failed = w.call("run.sql.start", start(&e, "dev")).await.unwrap_err();
    assert_eq!(desktop.seen().len(), 2);
    assert!(!format!("{failed:?}").contains(PLANTED), "{failed:?}");
    assert!(
        format!("{failed:?}").contains("password ••••••"),
        "{failed:?}"
    );

    // Relay 는 받은 비밀을 두지 않는다 — 키체인 자리 · 디스크 · 로그 어디에도.
    assert!(e.f.store.accounts().is_empty());
    assert_nowhere_on_disk(&e.f.base, PLANTED);
    let logs = logs().lock().unwrap().clone();
    assert!(!logs.is_empty(), "the capture sees the logs");
    assert!(!logs.contains(PLANTED), "the secret is in the logs");
}

/// 완료 기준 — 에이전트 범위: 사람이 연 연결 · 넣은 비밀이 있어도 에이전트의 `run_start`(`run.tool.start`)가 원격 `sql` 구성을
/// 돌리면 Desktop 에 묻지 않고 「비밀 필요」 다 — 응답(승인 계획 · 오류)에 비밀이 없고 드라이버에 붙지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_sql_run_never_asks_the_desktop() {
    logs();
    let e = env();
    let mut w =
        e.f.connect_in(ConnectionScope::Project(e.f.id.clone()), Some(LABEL));
    let value = item(&mut w, &e.f.id).await;
    let desktop = Desktop::attach(&e.f, &e.secrets, value).await;
    // 사람이 그 구성을 돌리고(「사람이 연 연결」) 비밀을 넣는다(Relay 는 대상 사본만).
    w.call("run.sql.start", start(&e, "dev")).await.unwrap();
    w.set_password(&e.f.id, "dev", PLANTED).await.unwrap();
    assert_eq!(desktop.seen().len(), 2);
    let connected = e.pg.connect_specs().len();

    let mut agent = e.f.connect_in(ConnectionScope::Agent, Some(LABEL));
    let call = |hash: Option<String>| {
        let mut params = json!({ "projectId": e.f.id, "configId": "check" });
        if let Some(hash) = hash {
            params[pw_core::registry::plan::APPROVAL_KEY] = json!({ "hash": hash });
        }
        params
    };
    let asked = agent.call("run.tool.start", call(None)).await.unwrap_err();
    assert_eq!(
        asked.code,
        pw_core::registry::plan::APPROVAL_REQUIRED,
        "{asked:?}"
    );
    let hash = asked.data.as_ref().unwrap()["plan"]["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    let refused = agent
        .call("run.tool.start", call(Some(hash)))
        .await
        .unwrap_err();
    assert_eq!(
        refused.code,
        pw_db::trust::code::SECRET_REQUIRED,
        "{refused:?}"
    );
    for answer in [format!("{asked:?}"), format!("{refused:?}")] {
        assert!(!answer.contains(PLANTED), "{answer}");
    }
    assert_eq!(desktop.seen().len(), 2, "{:?}", desktop.seen());
    assert_eq!(e.pg.connect_specs().len(), connected);
    assert!(!logs().lock().unwrap().contains(PLANTED));
}
