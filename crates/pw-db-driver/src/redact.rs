//! 드라이버 오류의 비밀 가리기(19-v1-plan V1-19 · G17).
//!
//! 드라이버 오류 문장은 서버나 드라이버 라이브러리의 글을 그대로 싣는다 — 인증 실패가 비밀번호를 되풀이하거나, 드라이버가 비밀번호를
//! 넣어 만든 접속 URL(`redis://:<비밀>@…` — 퍼센트 인코딩된 꼴)을 오류에 실을 수 있다. 그 글은 콘솔 · 실행 정보 · RPC 오류 · 로그로
//! 나간다. [`guard`] 가 드라이버를 감싸, **그 연결이 받은 비밀**(`ConnectionSpec::password` — 키체인 · 환경 변수 · 초안의 비밀)을 그
//! 연결의 모든 오류(`connect` · `test` · 연결의 모든 메서드 · 인터럽트)의 `message` 에서 [`pw_redact::MASK`] 로 바꾼다.
//!
//! - **한 자리**: 등록부(`pw_db::registry::DriverRegistry::register`)가 모든 드라이버를 이것으로 감싼다 — 로컬 Desktop 과 원격
//!   Relay 의 Host 가 같은 등록부를 쓰므로 두 길이 같다.
//! - 견주는 규칙은 `.http` 실행기(V1-26)와 같다(`pw_redact::Redactor`): 퍼센트 · URL 인코딩 꼴은 정규화해 견주고, JSON 이스케이프 ·
//!   base64 꼴도 가린다. [`pw_redact::MIN_MASK_CHARS`] 글자보다 짧은 비밀은 가리지 않는다(흔한 글자를 모두 가리면 오류를 읽을 수
//!   없고, 가린 무늬가 도리어 값을 드러낸다).
//! - 가리지 못하는 것: 오류가 아닌 결과(행 · Redis 답)에 실린 값, 비밀을 변환한 꼴(해시 · 대소문자를 바꾼 글).

use std::sync::Arc;

use pw_db_types::{
    BeginOptions, Capabilities, ColumnInfo, ConnectionSpec, DatabaseInfo, DbError, Ddl,
    ExecuteRequest, ExplainPlan, FetchLimit, ForeignKeyInfo, IndexInfo, KvKey, KvKeyInfo, KvRange,
    KvRenameOutcome, KvReply, KvScanPage, KvScanRequest, KvValuePage, ObjectPage, ObjectQuery,
    ObjectRef, RowBatch, SchemaInfo, ServerInfo, SqlDialect, StatementStarted, TransactionState,
};
use pw_redact::Redactor;

use crate::driver::{
    BoxFuture, Connected, DbConnection, DbDriver, DbResult, Interrupt, KvConnection, SqlConnection,
};

/// 드라이버를 감싼다(머리 주석). 이미 감싼 것을 다시 감싸도 같은 일을 두 번 할 뿐이다.
pub fn guard(driver: Arc<dyn DbDriver>) -> Arc<dyn DbDriver> {
    Arc::new(Guarded { inner: driver })
}

/// 그 연결이 받은 비밀로 오류 문장을 가리는 것.
#[derive(Clone)]
pub struct Mask(Arc<Redactor>);

impl Mask {
    /// 그 연결이 받은 비밀(`spec.password`).
    pub fn of(spec: &ConnectionSpec) -> Self {
        let mut redactor = Redactor::default();
        if let Some(secret) = &spec.password {
            redactor.add(secret.expose());
        }
        Self(Arc::new(redactor))
    }

    /// 오류의 문장에서 비밀을 가린다.
    pub fn error(&self, mut error: DbError) -> DbError {
        if !self.0.is_empty() {
            error.message = self.0.redact(&error.message);
        }
        error
    }

    fn result<T>(&self, result: DbResult<T>) -> DbResult<T> {
        result.map_err(|e| self.error(e))
    }

    fn wrap<'a, T: Send + 'a>(
        &self,
        future: BoxFuture<'a, DbResult<T>>,
    ) -> BoxFuture<'a, DbResult<T>> {
        let mask = self.clone();
        Box::pin(async move { mask.result(future.await) })
    }

    fn connection(&self, connection: DbConnection) -> DbConnection {
        match connection {
            DbConnection::Sql(inner) => DbConnection::Sql(Box::new(GuardedSql {
                inner,
                mask: self.clone(),
            })),
            DbConnection::Kv(inner) => DbConnection::Kv(Box::new(GuardedKv {
                inner,
                mask: self.clone(),
            })),
        }
    }
}

struct Guarded {
    inner: Arc<dyn DbDriver>,
}

impl DbDriver for Guarded {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn dialect(&self) -> Option<SqlDialect> {
        self.inner.dialect()
    }

    fn capabilities(&self) -> Capabilities {
        self.inner.capabilities()
    }

    fn connect(&self, spec: ConnectionSpec) -> BoxFuture<'_, DbResult<Connected>> {
        let mask = Mask::of(&spec);
        Box::pin(async move {
            let Connected { connection, server } = mask.result(self.inner.connect(spec).await)?;
            Ok(Connected {
                connection: mask.connection(connection),
                server,
            })
        })
    }

    fn test(&self, spec: ConnectionSpec) -> BoxFuture<'_, DbResult<ServerInfo>> {
        let mask = Mask::of(&spec);
        mask.wrap(self.inner.test(spec))
    }
}

struct GuardedInterrupt {
    inner: Arc<dyn Interrupt>,
    mask: Mask,
}

impl Interrupt for GuardedInterrupt {
    fn interrupt(&self) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.interrupt())
    }
}

struct GuardedSql {
    inner: Box<dyn SqlConnection>,
    mask: Mask,
}

impl SqlConnection for GuardedSql {
    fn interrupter(&self) -> Arc<dyn Interrupt> {
        Arc::new(GuardedInterrupt {
            inner: self.inner.interrupter(),
            mask: self.mask.clone(),
        })
    }

    fn transaction_state(&self) -> TransactionState {
        self.inner.transaction_state()
    }

    fn read_transaction_state(&mut self) -> BoxFuture<'_, DbResult<TransactionState>> {
        self.mask.wrap(self.inner.read_transaction_state())
    }

    fn execute(&mut self, request: ExecuteRequest) -> BoxFuture<'_, DbResult<StatementStarted>> {
        self.mask.wrap(self.inner.execute(request))
    }

    fn fetch(&mut self, limit: FetchLimit) -> BoxFuture<'_, DbResult<RowBatch>> {
        self.mask.wrap(self.inner.fetch(limit))
    }

    fn discard_cursor(&mut self) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.discard_cursor())
    }

    fn begin(&mut self, options: BeginOptions) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.begin(options))
    }

    fn commit(&mut self) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.commit())
    }

    fn rollback(&mut self) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.rollback())
    }

    fn savepoint(&mut self, name: String) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.savepoint(name))
    }

    fn rollback_to_savepoint(&mut self, name: String) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.rollback_to_savepoint(name))
    }

    fn release_savepoint(&mut self, name: String) -> BoxFuture<'_, DbResult<()>> {
        self.mask.wrap(self.inner.release_savepoint(name))
    }

    fn explain(&mut self, sql: String) -> BoxFuture<'_, DbResult<ExplainPlan>> {
        self.mask.wrap(self.inner.explain(sql))
    }

    fn databases(&mut self) -> BoxFuture<'_, DbResult<Vec<DatabaseInfo>>> {
        self.mask.wrap(self.inner.databases())
    }

    fn schemas(&mut self, database: Option<String>) -> BoxFuture<'_, DbResult<Vec<SchemaInfo>>> {
        self.mask.wrap(self.inner.schemas(database))
    }

    fn objects(&mut self, query: ObjectQuery) -> BoxFuture<'_, DbResult<ObjectPage>> {
        self.mask.wrap(self.inner.objects(query))
    }

    fn columns(&mut self, object: ObjectRef) -> BoxFuture<'_, DbResult<Vec<ColumnInfo>>> {
        self.mask.wrap(self.inner.columns(object))
    }

    fn indexes(&mut self, object: ObjectRef) -> BoxFuture<'_, DbResult<Vec<IndexInfo>>> {
        self.mask.wrap(self.inner.indexes(object))
    }

    fn foreign_keys(&mut self, object: ObjectRef) -> BoxFuture<'_, DbResult<Vec<ForeignKeyInfo>>> {
        self.mask.wrap(self.inner.foreign_keys(object))
    }

    fn ddl(&mut self, object: ObjectRef) -> BoxFuture<'_, DbResult<Ddl>> {
        self.mask.wrap(self.inner.ddl(object))
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, DbResult<()>> {
        let Self { inner, mask } = *self;
        mask.wrap(inner.close())
    }
}

struct GuardedKv {
    inner: Box<dyn KvConnection>,
    mask: Mask,
}

impl KvConnection for GuardedKv {
    fn interrupter(&self) -> Arc<dyn Interrupt> {
        Arc::new(GuardedInterrupt {
            inner: self.inner.interrupter(),
            mask: self.mask.clone(),
        })
    }

    fn scan(&mut self, request: KvScanRequest) -> BoxFuture<'_, DbResult<KvScanPage>> {
        self.mask.wrap(self.inner.scan(request))
    }

    fn key_info(&mut self, key: KvKey) -> BoxFuture<'_, DbResult<Option<KvKeyInfo>>> {
        self.mask.wrap(self.inner.key_info(key))
    }

    fn read(&mut self, key: KvKey, range: KvRange) -> BoxFuture<'_, DbResult<KvValuePage>> {
        self.mask.wrap(self.inner.read(key, range))
    }

    fn set_ttl(&mut self, key: KvKey, ttl_ms: u64) -> BoxFuture<'_, DbResult<bool>> {
        self.mask.wrap(self.inner.set_ttl(key, ttl_ms))
    }

    fn persist(&mut self, key: KvKey) -> BoxFuture<'_, DbResult<bool>> {
        self.mask.wrap(self.inner.persist(key))
    }

    fn delete(&mut self, keys: Vec<KvKey>) -> BoxFuture<'_, DbResult<u64>> {
        self.mask.wrap(self.inner.delete(keys))
    }

    fn rename(
        &mut self,
        from: KvKey,
        to: KvKey,
        overwrite: bool,
    ) -> BoxFuture<'_, DbResult<KvRenameOutcome>> {
        self.mask.wrap(self.inner.rename(from, to, overwrite))
    }

    fn command(&mut self, argv: Vec<String>) -> BoxFuture<'_, DbResult<KvReply>> {
        self.mask.wrap(self.inner.command(argv))
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, DbResult<()>> {
        let Self { inner, mask } = *self;
        mask.wrap(inner.close())
    }
}

#[cfg(test)]
mod tests;
