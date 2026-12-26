//! 흐름의 쿼리 단계 하나(25-flow-plan.md 「실행」). 연결의 관문 · 표지 · 재확인은 다른 DB 호출과 같은 것([`crate::connection`])을 지난다.
//!
//! - **읽기는 DB 의 읽기 전용 트랜잭션에서 돈다.** 분류기의 판정은 겹으로만 둔다 — 틀려도 DB 가 막는다.
//! - **쓰기는 단계 하나가 트랜잭션 하나다.** 항목이 모두 그 안에서 돌고, 하나라도 실패하거나 바뀐 행 수가 다르면 모두 되돌린다.
//!   스스로 커밋하는 문장은 되돌릴 수 없으므로 받지 않는다.
//! - 결과가 한도를 넘으면 자르지 않고 실패한다.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pw_core::registry::plan::{PlanChange, SqlStatement, SqlTarget};
use pw_db_driver::budget::within;
use pw_db_driver::{Budget, DbConnection, QueryCancel, SqlConnection};
use pw_db_types::{
    BeginOptions, CellLimit, ColumnMeta, DbError, DbErrorKind, DbFloat, DbInt, DbValue,
    ExecuteRequest, FetchLimit, RiskGrade, SqlDialect,
};
use pw_rpc::RpcError;
use serde_json::{Map, Number, Value};
use tokio_util::sync::CancellationToken;

use crate::bind::bind;
use crate::connection::{Choice, ConnectAs, connect_with};
use crate::gate::{DbGrant, DbMarks, DbTarget, Planned, on_classifier_thread, plan};
use crate::script::{commit_outcome_unknown, refuse_non_queries};
use crate::session::{DbSessions, blocking, db_error};
use crate::tool_plan::sql_grade;

/// 단계 하나의 결과 한도.
#[derive(Debug, Clone, Copy)]
pub struct StepLimits {
    pub rows: usize,
    pub bytes: usize,
}

/// 어느 연결에서 도는가.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepTarget {
    pub worktree: Option<String>,
    pub connection: String,
}

/// 읽고 분류한 쿼리 단계. 실행은 이때 읽은 글로만 한다.
#[derive(Debug, Clone)]
pub struct StepStatement {
    target: StepTarget,
    write: bool,
    /// 사람이 적은 글.
    source: String,
    statement: Planned,
    dialect: SqlDialect,
    facts: Facts,
}

/// 연결 설정에서 읽은 것.
#[derive(Debug, Clone)]
struct Facts {
    name: String,
    marks: DbMarks,
    target: DbTarget,
    /// SQLite 상대 경로의 기준.
    root: PathBuf,
    /// 읽기에 쓸 에이전트용 사용자.
    reader: Option<String>,
}

/// 단계가 실패한 까닭. 글은 사람에게 그대로 보인다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepError {
    Failed(String),
    /// 연결하지 못했다. DB 나 터널이 준 까닭.
    Connect(String),
    /// 바뀐 행 수가 정한 것과 달라 되돌렸다. `item` 은 항목마다 돌 때의 차례(1부터).
    RowsDiffer {
        item: Option<u32>,
        expected: u64,
        got: Option<u64>,
    },
    Cancelled,
    TimedOut,
    /// 커밋을 보냈는데 답을 받지 못했다. 바뀌었을 수도 있다.
    CommitUnknown(String),
}

impl std::fmt::Display for StepError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed(why) | Self::Connect(why) => f.write_str(why),
            Self::RowsDiffer {
                item,
                expected,
                got,
            } => {
                if let Some(item) = item {
                    write!(f, "item {item}: ")?;
                }
                let got = got.map_or_else(|| "an unknown number".to_owned(), |n| n.to_string());
                write!(
                    f,
                    "expected {expected} changed rows, but got {got}; nothing was changed"
                )
            }
            Self::Cancelled => f.write_str("it was stopped"),
            Self::TimedOut => f.write_str("it took longer than its time limit"),
            Self::CommitUnknown(why) => write!(
                f,
                "the commit was sent but its result is not known, so the rows may have changed: {why}"
            ),
        }
    }
}

impl From<RpcError> for StepError {
    fn from(e: RpcError) -> Self {
        Self::Failed(reason(e))
    }
}

impl From<DbError> for StepError {
    fn from(e: DbError) -> Self {
        db_error(e).into()
    }
}

/// 오류의 까닭 — `invalid_params` 는 그것을 `data` 에 싣는다.
pub fn reason(e: RpcError) -> String {
    match e.data {
        Some(Value::String(why)) => why,
        _ => e.message,
    }
}

fn fail(message: impl Into<String>) -> StepError {
    StepError::Failed(message.into())
}

#[derive(Debug, Clone, PartialEq)]
pub struct StepRows {
    /// 열 이름을 열쇠로 하는 객체.
    pub rows: Vec<Value>,
    /// 붙은 DB 사용자가 에이전트용이면 그 이름.
    pub reader: Option<String>,
}

impl StepStatement {
    /// 지문에 드는 것: 푼 대상, 표지, 방언, 붙을 사용자, 글. 이 가운데 하나라도 바뀌면 다른 단계다.
    pub fn identity(&self) -> Value {
        serde_json::json!({
            "connection": self.target.connection,
            "worktree": self.target.worktree,
            "target": self.facts.target,
            "production": self.facts.marks.production,
            "readOnly": self.facts.marks.read_only,
            "reader": if self.write { None } else { self.facts.reader.as_ref() },
            "dialect": self.dialect,
            "write": self.write,
            "sql": self.source,
        })
    }

    pub fn is_write(&self) -> bool {
        self.write
    }

    pub fn is_production(&self) -> bool {
        self.facts.marks.production
    }

    /// 콘솔이 연결 이름을 치게 하는 등급.
    pub fn is_destructive(&self) -> bool {
        self.statement.grade == RiskGrade::Destructive
    }

    pub fn dialect(&self) -> SqlDialect {
        self.dialect
    }

    pub fn connection_name(&self) -> &str {
        &self.facts.name
    }

    /// 승인 화면에 보일 문장.
    pub fn change(&self) -> PlanChange {
        PlanChange::Sql {
            connection: SqlTarget {
                name: self.facts.name.clone(),
                production: self.facts.marks.production,
                read_only: self.facts.marks.read_only,
            },
            files: Vec::new(),
            statements: vec![SqlStatement {
                index: 0,
                line: 1,
                grade: sql_grade(self.statement.grade),
                text: self.source.clone(),
                file: None,
            }],
            transaction: None,
            keeps_on_failure: false,
            irreversible: false,
        }
    }

    fn request(
        &self,
        values: &Map<String, Value>,
        cell: CellLimit,
    ) -> Result<ExecuteRequest, RpcError> {
        let bound = bind(self.dialect, &self.source, values)?;
        let mut planned = [self.statement.clone()];
        bound.attach(self.dialect, &self.source, &mut planned);
        let [statement] = planned;
        let mut request = ExecuteRequest::new(statement.text, statement.grade);
        request.params = statement.params;
        request.cell_limit = cell;
        Ok(request)
    }
}

impl DbSessions {
    /// 쿼리 단계를 읽고 판정한다. 연결은 열지 않고 비밀도 읽지 않는다. `grant` 는 그 연결의 증거다(에이전트의 것이면 관문이 이미 운영
    /// 표시와 「사람이 연 연결」 을 봤다).
    pub async fn plan_step(
        self: &Arc<Self>,
        grant: &DbGrant,
        target: StepTarget,
        sql: String,
        write: bool,
    ) -> Result<StepStatement, RpcError> {
        if grant.is_agent() && grant.agent_connection_id() != Some(target.connection.as_str()) {
            return Err(RpcError::internal(
                "the agent db grant is for another connection",
            ));
        }
        let facts = {
            let (s, project, target) = (
                Arc::clone(self),
                grant.project_id().to_owned(),
                target.clone(),
            );
            blocking(move || s.step_facts(&project, &target)).await?
        };
        // 에이전트에게는 그 대상에서 본 가장 엄한 표지가 간다.
        let facts = Facts {
            marks: facts.marks.tighten(grant.agent_marks().unwrap_or_default()),
            ..facts
        };
        let driver = self.drivers.get(facts.target.driver.id()).ok_or_else(|| {
            db_error(DbError::new(
                DbErrorKind::Unsupported,
                "the db driver of this connection is not installed",
            ))
        })?;
        let caps = driver.capabilities();
        let Some(dialect) = driver.dialect().filter(|_| caps.sql) else {
            return Err(RpcError::invalid_params(format!(
                "`{}` is not an SQL database",
                target.connection
            )));
        };
        let missing = if write {
            (!caps.transactions).then_some("this driver has no transactions")
        } else {
            (!caps.read_only_transaction).then_some("this driver has no read-only transactions")
        };
        if let Some(why) = missing {
            return Err(RpcError::invalid_params(format!(
                "{why}, so a flow cannot use `{}`",
                target.connection
            )));
        }
        let named = pw_db_sql::params::named(dialect, &sql)
            .map_err(|e| RpcError::invalid_params(e.to_string()))?;
        let text = named.text;
        let planned = {
            let text = text.clone();
            on_classifier_thread(move || plan(dialect, &text, None)).await??
        };
        let [statement] = <[Planned; 1]>::try_from(planned)
            .map_err(|_| RpcError::invalid_params("a query step runs exactly one statement"))?;
        let one = std::slice::from_ref(&statement);
        if write {
            crate::execute_tool::refuse_before_asking(&text, one, "")?;
            if statement.implicit_commit || statement.may_end {
                return Err(RpcError::invalid_params(
                    "this statement commits on its own, so the step could not be undone if it fails; run it outside the flow",
                ));
            }
            if facts.marks.read_only {
                return Err(RpcError::invalid_params(format!(
                    "`{}` is marked read-only",
                    target.connection
                )));
            }
        } else {
            refuse_non_queries("a read step", &text, one, "")?;
        }
        Ok(StepStatement {
            target,
            write,
            source: sql,
            statement,
            dialect,
            facts,
        })
    }

    /// 연결마다의 방언, 쓸 수 없으면 까닭(블로킹). 비밀도 대상도 읽지 않는다.
    pub fn sql_connections(
        &self,
        project: &str,
        worktree: Option<&str>,
    ) -> Result<BTreeMap<String, Result<SqlDialect, String>>, RpcError> {
        self.connections.trust_gate(project, worktree)?;
        let loaded = self.connections.load(project, worktree)?;
        let list = loaded.connections.map_err(RpcError::invalid_params)?;
        let dialect = |c: crate::config::LoadedConnection| {
            let config = c.config.map_err(|_| crate::gate::invalid_settings(&c.id))?;
            self.drivers
                .get(config.driver.id())
                .and_then(|driver| driver.dialect())
                .ok_or_else(|| format!("`{}` is not an SQL database", c.id))
        };
        Ok(list
            .into_iter()
            .map(|c| (c.id.clone(), dialect(c)))
            .collect())
    }

    fn step_facts(&self, project: &str, target: &StepTarget) -> Result<Facts, RpcError> {
        let worktree = target.worktree.as_deref();
        self.connections.trust_gate(project, worktree)?;
        let loaded = self.connections.load(project, worktree)?;
        let id = target.connection.as_str();
        let reader = self.connections.agent_user_name(&loaded, id)?;
        let found = loaded.get(id).ok_or_else(|| crate::config::not_found(id))?;
        let config = found
            .config
            .as_ref()
            .map_err(|_| RpcError::invalid_params(crate::gate::invalid_settings(id)))?;
        Ok(Facts {
            name: config.name.clone(),
            marks: DbMarks::of(config),
            target: DbTarget::of(config, &loaded.root),
            root: loaded.root.clone(),
            reader,
        })
    }

    /// 읽기 단계를 돌린다. 끝나면 늘 롤백한다.
    pub async fn read_step(
        &self,
        grant: &DbGrant,
        step: &StepStatement,
        values: &Map<String, Value>,
        limits: StepLimits,
        timeout: Option<Duration>,
        cancel: &CancellationToken,
    ) -> Result<StepRows, StepError> {
        if step.write {
            return Err(fail("a write step cannot run as a read"));
        }
        // 셀 하나가 한도를 넘으면 잘린 값으로 오고, 그것을 실패로 본다([`json`]).
        let request = step.request(values, CellLimit(limits.bytes))?;
        let work = Work::Read(request, limits);
        match self.in_step(grant, step, work, timeout, cancel).await? {
            (Worked::Rows(rows), reader) => Ok(StepRows { rows, reader }),
            _ => Err(fail("a read step gave no rows")),
        }
    }

    /// 쓰기 단계를 트랜잭션 하나로 돌린다. `items` 는 항목마다의 값이다(`batch` 가 없으면 하나). 바뀐 행 수를 돌려준다.
    /// `expect_rows` 는 항목 하나가 바꿔야 하는 행 수다.
    #[allow(clippy::too_many_arguments)] // 단계 하나의 것 그대로다.
    pub async fn write_step(
        &self,
        grant: &DbGrant,
        step: &StepStatement,
        items: &[Map<String, Value>],
        expect_rows: Option<u64>,
        timeout: Option<Duration>,
        cancel: &CancellationToken,
    ) -> Result<u64, StepError> {
        if !step.write {
            return Err(fail("a read step cannot run as a write"));
        }
        let requests = items
            .iter()
            .map(|values| step.request(values, CellLimit::DEFAULT))
            .collect::<Result<Vec<_>, _>>()?;
        let work = Work::Write(requests, expect_rows);
        match self.in_step(grant, step, work, timeout, cancel).await? {
            (Worked::Changed(total), _) => Ok(total),
            _ => Err(fail("a write step gave rows")),
        }
    }

    /// 연결 하나를 열어 트랜잭션 안에서 `work` 를 돌리고 끝낸다. 쓰기면 성공했을 때만 커밋한다.
    async fn in_step(
        &self,
        grant: &DbGrant,
        step: &StepStatement,
        work: Work,
        timeout: Option<Duration>,
        cancel: &CancellationToken,
    ) -> Result<(Worked, Option<String>), StepError> {
        let read_only = matches!(work, Work::Read(..));
        let user = if read_only {
            ConnectAs::Reader
        } else {
            ConnectAs::Owner
        };
        let choice = Choice {
            user,
            ..Choice::default()
        };
        let worktree = step.target.worktree.as_deref();
        let id = step.target.connection.as_str();
        let opened = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(StepError::Cancelled),
            opened = connect_with(self, grant, worktree, id, choice) => {
                opened.map_err(|e| StepError::Connect(reason(e)))?
            }
        };
        let _tunnel = opened.tunnel;
        let mut conn = match opened.connection {
            DbConnection::Sql(conn) => conn,
            other => {
                let _ = other.close().await;
                return Err(fail("this connection does not run SQL"));
            }
        };
        // 창의 증거는 대상에 묶이지 않는다 — 판정한 뒤 바뀐 설정으로 열렸으면 아무 문장도 보내지 않는다.
        let same = DbTarget::of(&opened.config, &step.facts.root) == step.facts.target
            && (user == ConnectAs::Owner || opened.agent_user == step.facts.reader);
        let result = 'ran: {
            if !same {
                break 'ran Err(fail(format!(
                    "the settings of `{id}` changed while the flow was running"
                )));
            }
            let halt = QueryCancel::new(conn.interrupter(), Budget::PAGE.cancel_cleanup);
            let limit = async {
                match timeout {
                    Some(limit) => tokio::time::sleep(limit).await,
                    None => std::future::pending().await,
                }
            };
            let running = async {
                conn.begin(BeginOptions { read_only }).await?;
                work.run(conn.as_mut(), cancel).await
            };
            tokio::pin!(running);
            // 문장마다가 아니라 단계 전체를 멈춤 · 시한과 견준다.
            let stopped = tokio::select! {
                biased;
                () = cancel.cancelled() => StepError::Cancelled,
                () = limit => StepError::TimedOut,
                result = &mut running => break 'ran result,
            };
            // 서버의 문장을 멈추고, 드라이버가 스스로 돌아오기를 기다린다 — 부르던 것을 버리면 연결이 어중간하다. 그 사이 끝났어도
            // 멈춘 단계다(커밋하지 않는다).
            let _ = halt.cancel().await;
            let _ = tokio::time::timeout(Budget::PAGE.cancel_cleanup, &mut running).await;
            Err(stopped)
        };
        let result = match result {
            Ok(value) if !read_only => {
                match within(Budget::PAGE.connect, "commit", conn.commit()).await {
                    Ok(()) => Ok(value),
                    Err(e) if commit_outcome_unknown(&e) => {
                        Err(StepError::CommitUnknown(reason(db_error(e))))
                    }
                    Err(e) => Err(e.into()),
                }
            }
            other => {
                let _ = within(Budget::PAGE.cancel_cleanup, "rollback", conn.rollback()).await;
                other
            }
        };
        let _ = within(Budget::PAGE.connect, "close", conn.close()).await;
        result.map(|value| (value, opened.agent_user))
    }
}

const FETCH: FetchLimit = FetchLimit::FIRST_SCREEN;

/// 트랜잭션 안에서 할 일.
enum Work {
    Read(ExecuteRequest, StepLimits),
    /// 항목마다의 문장과, 항목 하나가 바꿔야 하는 행 수.
    Write(Vec<ExecuteRequest>, Option<u64>),
}

enum Worked {
    Rows(Vec<Value>),
    Changed(u64),
}

impl Work {
    async fn run(
        self,
        conn: &mut dyn SqlConnection,
        cancel: &CancellationToken,
    ) -> Result<Worked, StepError> {
        let (requests, expect_rows) = match self {
            Self::Read(request, limits) => {
                return rows(conn, request, limits).await.map(Worked::Rows);
            }
            Self::Write(requests, expect_rows) => (requests, expect_rows),
        };
        let many = requests.len() > 1;
        let mut total = 0u64;
        for (at, request) in requests.into_iter().enumerate() {
            let which = if many {
                format!("item {}: ", at + 1)
            } else {
                String::new()
            };
            let affected = write(conn, request).await.map_err(|e| match e {
                StepError::Failed(why) => StepError::Failed(format!("{which}{why}")),
                other => other,
            })?;
            if let Some(expected) = expect_rows
                && affected != Some(expected)
            {
                return Err(StepError::RowsDiffer {
                    item: many.then(|| u32::try_from(at + 1).unwrap_or(u32::MAX)),
                    expected,
                    got: affected,
                });
            }
            total = total.saturating_add(affected.unwrap_or(0));
        }
        // 커밋을 보내기 전에 온 멈춤은 되돌린다. 보낸 뒤에는 결과를 끝까지 기다린다.
        if cancel.is_cancelled() {
            return Err(StepError::Cancelled);
        }
        Ok(Worked::Changed(total))
    }
}

async fn rows(
    conn: &mut dyn SqlConnection,
    request: ExecuteRequest,
    limits: StepLimits,
) -> Result<Vec<Value>, StepError> {
    let started = conn.execute(request).await?;
    let columns = started.columns;
    let mut names = std::collections::BTreeSet::new();
    if let Some(twice) = columns.iter().find(|c| !names.insert(c.name.as_str())) {
        return Err(fail(format!(
            "two columns are called `{}`; name them apart with `as`",
            twice.name
        )));
    }
    let mut out = Vec::new();
    let mut size = 0usize;
    let mut end = started.end;
    while end.is_none() {
        let batch = conn.fetch(FETCH).await?;
        if batch.rows.is_empty() && batch.end.is_none() {
            return Err(fail("the driver returned no rows"));
        }
        for row in batch.rows {
            if out.len() == limits.rows {
                return Err(fail(format!(
                    "the result has more than {} rows; narrow the query",
                    limits.rows
                )));
            }
            let row = object(&columns, row).ok_or_else(|| too_big(limits))?;
            size += serde_json::to_string(&row).map_or(0, |s| s.len());
            if size > limits.bytes {
                return Err(too_big(limits));
            }
            out.push(row);
        }
        end = batch.end;
    }
    Ok(out)
}

fn too_big(limits: StepLimits) -> StepError {
    fail(format!(
        "the result is larger than {} MiB; narrow the query",
        limits.bytes >> 20
    ))
}

async fn write(
    conn: &mut dyn SqlConnection,
    request: ExecuteRequest,
) -> Result<Option<u64>, StepError> {
    let started = conn.execute(request).await?;
    let mut end = started.end;
    // `RETURNING` 의 행은 쓰지 않지만 끝까지 읽어야 바뀐 행 수가 온다.
    let mut returned = 0u64;
    let mut read = false;
    while end.is_none() {
        read = true;
        let batch = conn.fetch(FETCH).await?;
        if batch.rows.is_empty() && batch.end.is_none() {
            return Err(fail("the driver returned no rows"));
        }
        returned += batch.rows.len() as u64;
        end = batch.end;
    }
    Ok(end
        .and_then(|e| e.rows_affected)
        .or(read.then_some(returned)))
}

/// 행 하나를 객체로. 잘린 값이 있으면 `None`.
fn object(columns: &[ColumnMeta], row: Vec<DbValue>) -> Option<Value> {
    columns
        .iter()
        .zip(row)
        .map(|(column, value)| Some((column.name.clone(), json(value)?)))
        .collect::<Option<Map<_, _>>>()
        .map(Value::Object)
}

/// DB 값을 뒤 단계가 쓸 값으로. 큰 정수와 소수는 자리를 잃지 않게 글자로 간다.
fn json(value: DbValue) -> Option<Value> {
    Some(match value {
        DbValue::Null => Value::Null,
        DbValue::Bool(b) => Value::Bool(b),
        DbValue::Int(DbInt::Number(n)) => Value::from(n),
        DbValue::Float(DbFloat::Number(n)) => {
            Number::from_f64(n).map_or(Value::Null, Value::Number)
        }
        DbValue::Int(DbInt::Text(t))
        | DbValue::Float(DbFloat::Text(t))
        | DbValue::Decimal(t)
        | DbValue::Text(t)
        | DbValue::Datetime(t)
        | DbValue::Uuid(t) => Value::String(t),
        DbValue::Bytes(b) if b.truncated => return None,
        DbValue::Bytes(b) => Value::String(b.hex),
        // 풀 수 없는 글이면 글자 그대로다.
        DbValue::Json(t) => serde_json::from_str(&t).unwrap_or(Value::String(t)),
        DbValue::Array(items) => {
            Value::Array(items.into_iter().map(json).collect::<Option<Vec<_>>>()?)
        }
        DbValue::Truncated(_) => return None,
        DbValue::Other(o) => Value::String(o.text),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_keep_their_shape_and_never_lose_digits() {
        let big = "9007199254740993";
        assert_eq!(json(DbValue::int(7)), Some(Value::from(7)));
        assert_eq!(
            json(DbValue::int(big.parse::<i64>().unwrap())),
            Some(Value::from(big))
        );
        assert_eq!(json(DbValue::decimal("0.10")), Some(Value::from("0.10")));
        assert_eq!(
            json(DbValue::Json("{\"a\": [1]}".into())),
            Some(serde_json::json!({ "a": [1] }))
        );
    }

    #[test]
    fn a_cut_value_is_not_a_value() {
        let limit = CellLimit(3);
        assert_eq!(json(DbValue::text("four", limit)), None);
        assert_eq!(json(DbValue::bytes(b"four", limit)), None);
        assert_eq!(
            json(DbValue::Array(vec![DbValue::text("four", limit)])),
            None
        );
        assert_eq!(json(DbValue::text("ok!", limit)), Some(Value::from("ok!")));
    }
}
