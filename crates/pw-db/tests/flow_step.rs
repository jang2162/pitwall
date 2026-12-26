//! 흐름의 쿼리 단계(`pw_db::flow_step`)를 실 SQLite 로 본다. PostgreSQL 은 `live_flow.rs`.

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::Fixture;
use pw_db::DbSessions;
use pw_db::flow_step::{StepError, StepLimits, StepRows, StepStatement, StepTarget, reason};
use pw_db::gate::{DbGrant, db_grant};
use pw_db_driver_sqlite::SqliteDriver;
use pw_rpc::{ConnectionScope, RpcError};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

const LIMITS: StepLimits = StepLimits {
    rows: 100,
    bytes: 1 << 20,
};
/// 끝나지 않는 조회.
const FOREVER: &str =
    "with recursive n(i) as (select 1 union all select i + 1 from n) select count(*) as c from n";

struct Env {
    f: Fixture,
    sessions: Arc<DbSessions>,
    grant: DbGrant,
}

impl Env {
    async fn new() -> Self {
        let mut drivers = pw_db::DriverRegistry::new();
        drivers.register(Arc::new(SqliteDriver::new())).unwrap();
        drivers
            .register(Arc::new(pw_db_driver_mysql::MysqlDriver::new()))
            .unwrap();
        let mut kept = None;
        let f = Fixture::build(true, |router, connections| {
            let sessions = Arc::new(DbSessions::new(Arc::clone(connections), drivers));
            pw_db::register(router, Arc::clone(&sessions));
            kept = Some(sessions);
        });
        let e = Self {
            grant: db_grant(&ConnectionScope::Project(f.id.clone()), &f.id).unwrap(),
            sessions: kept.unwrap(),
            f,
        };
        for name in ["other.db", "app.db"] {
            std::fs::write(e.f.root.join(name), "").unwrap();
            e.connection(name, "");
            for sql in [
                "create table t (id integer primary key, note text)",
                "insert into t values (1, 'one'), (2, 'two')",
            ] {
                e.write(sql, json!([{}]), None).await.unwrap();
            }
        }
        e
    }

    fn connection(&self, path: &str, more: &str) {
        self.f.write_db(
            "dev.toml",
            &format!("schema = 1\nname = \"dev\"\ndriver = \"sqlite\"\npath = \"{path}\"\n{more}"),
        );
    }

    async fn notes(&self) -> Vec<Value> {
        let sql = "select note from t order by id";
        let out = self.read(sql, LIMITS).await.unwrap();
        out.rows.into_iter().map(|r| r["note"].clone()).collect()
    }

    async fn plan(&self, sql: &str, write: bool) -> Result<StepStatement, RpcError> {
        let target = StepTarget {
            worktree: None,
            connection: "dev".to_owned(),
        };
        self.sessions
            .plan_step(&self.grant, target, sql.to_owned(), write)
            .await
    }

    async fn read(&self, sql: &str, limits: StepLimits) -> Result<StepRows, StepError> {
        let step = self.plan(sql, false).await.unwrap();
        self.sessions
            .read_step(
                &self.grant,
                &step,
                &Map::new(),
                limits,
                None,
                &CancellationToken::new(),
            )
            .await
    }

    async fn write(&self, sql: &str, items: Value, expect: Option<u64>) -> Result<u64, StepError> {
        let step = self.plan(sql, true).await.unwrap();
        let items: Vec<_> = items
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i.as_object().unwrap().clone())
            .collect();
        self.sessions
            .write_step(
                &self.grant,
                &step,
                &items,
                expect,
                None,
                &CancellationToken::new(),
            )
            .await
    }
}

#[track_caller]
fn says<T: std::fmt::Debug>(result: Result<T, StepError>, text: &str) {
    match result {
        Err(e @ (StepError::Failed(_) | StepError::Connect(_) | StepError::RowsDiffer { .. })) => {
            assert!(e.to_string().contains(text), "{e}")
        }
        other => panic!("expected a failure with {text:?}, got {other:?}"),
    }
}

#[tokio::test]
async fn values_arrive_as_text_and_come_back_as_they_were() {
    let e = Env::new().await;
    let nasty = "'; drop table t; --\n\"가나다\" :id ${inputs.x}";
    let changed = e
        .write(
            "update t set note = :note where id = :id",
            json!([{ "id": 1, "note": nasty }, { "id": 2, "note": "b" }]),
            Some(1),
        )
        .await
        .unwrap();
    assert_eq!(changed, 2);
    let out = e
        .read("select id, note from t order by id", LIMITS)
        .await
        .unwrap();
    assert_eq!(
        out.rows,
        [
            json!({ "id": 1, "note": nasty }),
            json!({ "id": 2, "note": "b" })
        ]
    );
}

#[tokio::test]
async fn a_failing_item_undoes_the_whole_step() {
    let e = Env::new().await;
    // 셋째가 이미 있는 키와 부딪힌다.
    let result = e
        .write(
            "insert into t values (:id, 'new')",
            json!([{ "id": 3 }, { "id": 4 }, { "id": 1 }]),
            None,
        )
        .await;
    says(result, "item 3: ");
    assert_eq!(e.notes().await, ["one", "two"]);

    let result = e
        .write(
            "update t set note = 'x' where id = :id",
            json!([{ "id": 1 }, { "id": 99 }]),
            Some(1),
        )
        .await;
    says(result, "item 2: expected 1 changed rows, but got 0");
    assert_eq!(e.notes().await, ["one", "two"]);
}

#[tokio::test]
async fn a_result_over_the_limit_fails_instead_of_being_cut() {
    let e = Env::new().await;
    let rows = |rows| StepLimits { rows, ..LIMITS };
    let bytes = |bytes| StepLimits { bytes, ..LIMITS };
    assert_eq!(
        e.read("select id from t", rows(2))
            .await
            .unwrap()
            .rows
            .len(),
        2
    );
    says(
        e.read("select id from t", rows(1)).await,
        "more than 1 rows",
    );
    let wide = "select printf('%.*c', 2000000, 'x') as wide";
    says(e.read(wide, bytes(1 << 20)).await, "larger than 1 MiB");
    says(
        e.read("select id, note as id from t", LIMITS).await,
        "two columns are called `id`",
    );
}

#[tokio::test]
async fn what_cannot_be_a_step_is_refused_before_anything_opens() {
    let e = Env::new().await;
    for (sql, write) in [
        ("delete from t", false),
        ("select 1; select 2", false),
        ("begin", true),
        ("this is not sql", true),
    ] {
        assert!(e.plan(sql, write).await.is_err(), "{sql}");
    }
    e.connection("app.db", "read_only = true\n");
    let refused = e.plan("delete from t where id = 1", true).await;
    assert!(reason(refused.unwrap_err()).contains("read-only"));
}

/// MySQL 과 MariaDB 의 읽기 전용 트랜잭션이 막지 않는 것들(25-flow-plan.md 「막지 못하는 것」 의 표). DDL 은 암묵 커밋으로 트랜잭션을 끝내고
/// 실제로 돈다. 서버가 막지 않으므로 앞에서 거절해야 한다 — 계획만 세워 서버 없이 본다.
#[tokio::test]
async fn what_a_mysql_read_only_transaction_lets_through_is_refused() {
    let e = Env::new().await;
    e.f.write_db(
        "dev.toml",
        "schema = 1\nname = \"dev\"\ndriver = \"mysql\"\nhost = \"db.example\"\ndatabase = \"app\"\nuser = \"app\"\n",
    );
    assert!(e.plan("select id from t", false).await.is_ok());
    for sql in [
        "create table zz (id int)",
        "create temporary table tt (id int)",
        "set global max_connections = 90",
        "set session sql_mode = ''",
        "select get_lock('x', 0)",
        "select sleep(1)",
        "select 1 into outfile '/tmp/probe.txt'",
        "select load_file('/etc/hostname')",
        "kill 1",
        "commit",
    ] {
        assert!(e.plan(sql, false).await.is_err(), "{sql}");
    }
}

#[tokio::test]
async fn a_connection_changed_after_the_plan_gets_no_statement() {
    let e = Env::new().await;
    let step = e.plan("delete from t where id = 1", true).await.unwrap();
    e.connection("other.db", "");
    let result = e
        .sessions
        .write_step(
            &e.grant,
            &step,
            &[Map::new()],
            None,
            None,
            &CancellationToken::new(),
        )
        .await;
    says(result, "changed while the flow was running");
    assert_eq!(e.notes().await, ["one", "two"]);
    // 바뀐 설정은 다른 지문이다.
    let again = e.plan("delete from t where id = 1", true).await.unwrap();
    assert_ne!(step.identity(), again.identity());
}

#[tokio::test]
async fn stopping_and_the_time_limit_end_a_running_statement() {
    let e = Env::new().await;
    let step = e.plan(FOREVER, false).await.unwrap();
    let values = Map::new();
    let run = async |timeout, cancel: &CancellationToken| {
        e.sessions
            .read_step(&e.grant, &step, &values, LIMITS, timeout, cancel)
            .await
    };
    let ended = run(Some(Duration::from_millis(300)), &CancellationToken::new()).await;
    assert!(matches!(ended, Err(StepError::TimedOut)), "{ended:?}");

    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    let (ended, ()) = tokio::join!(run(None, &cancel), async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        stop.cancel();
    });
    assert!(matches!(ended, Err(StepError::Cancelled)), "{ended:?}");
}

/// 콘솔(`db.query.execute`)의 값도 바인드로 간다 — SQL 이 섞인 값이 글자로만 견줘진다.
#[tokio::test]
async fn a_console_value_reaches_the_database_as_text() {
    let e = Env::new().await;
    let nasty = "x' or '1'='1";
    e.write(
        "insert into t values (3, :n)",
        json!([{ "n": nasty }]),
        Some(1),
    )
    .await
    .unwrap();
    let mut w = e.f.window();
    let open = json!({ "projectId": e.f.id, "connectionId": "dev", "tabId": "t1" });
    let opened = w.call("db.session.open", open).await.unwrap();
    let p = json!({ "sessionId": opened["session"]["sessionId"], "sql": "select id from t where note = :n", "params": { "n": nasty } });
    let stream = w.start("db.query.execute", p).await.unwrap();
    let (items, _) = w.collect(stream).await;
    let rows: Vec<_> = items.iter().filter(|i| i["kind"] == "rows").collect();
    assert_eq!(rows.len(), 1, "{items:?}");
    assert_eq!(rows[0]["rows"].as_array().unwrap().len(), 1, "{items:?}");
}
