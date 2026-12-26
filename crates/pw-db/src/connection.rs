//! 연결 관리자(M3-05): 관문을 지난 값으로만 드라이버 연결을 연다.
//!
//! 순서는 하나다 — [`DbGrant`](연결 범위, 결정 M3-D18) → 신뢰 게이트와 연결 설정 풀기(M3-02 `Connections::trust_gate` ·
//! `resolve` · `resolve_draft`, 비밀 · 확인 판정 포함 — 터널 목적지 · 인증서 파일의 확인도) → 터널(M3-11 의
//! [`crate::session::DbTunnels`] — 없으면 터널 연결은 열지 않는다) → 등록부의 드라이버(연결 타임아웃 10 s). 터널을 쓰는 연결은
//! [`OpenedConnection::tunnel`] 을 연결과 함께 쥔다. 풀은 드라이버가 갖는다. 연결을 여는 다른 길(M3-10 메타데이터 · M3-12 편집 · M3-22 Redis)도
//! [`connect`] 를 지난다.
//!
//! **「사람이 연 연결」 의 기록과 에이전트의 증거**(결정 M5-D2, `crate::gate` 의 「에이전트의 입구」): 저장한 연결을 푼 뒤 드라이버로
//! 열기 전에, 에이전트의 증거면 그 연결 id · 워크트리 · 지금 설정의 대상이 관문이 판정한 것과 같은지 본다(아니면 열지 않는다). 창의
//! 증거로 저장한 연결을 여는 데 성공하면 (프로젝트, 연결 id, 푼 대상)을 기록한다 — 연결을 여는 길(세션 · 메타데이터 · 쪽 읽기 ·
//! 연결 테스트)이 모두 [`connect_with`] 나 [`DbSessions::test_connection`] 을 지난다. 저장 전 초안의 테스트는 기록하지 않는다.
//!
//! **연결 테스트** `db.connection.test { projectId, worktree?, connectionId | draft, secret? }`: 저장한 연결이나 저장 전 초안으로 붙어
//! 서버 판본 · TLS 상태를 돌려주고 닫는다. 초안의 비밀은 이 요청으로만 받고 저장하지 않으며 로그에서 가린다(`Secret` 의 `Debug`).

use std::fmt;
use std::future::Future;
use std::sync::Arc;

use pw_db_driver::budget::within;
use pw_db_driver::{Budget, DbConnection, DbDriver};
use pw_db_types::{DbError, DbErrorKind, DriverInfo, Secret, ServerInfo};
use pw_rpc::{Router, RpcError, rpc_method};
use serde::{Deserialize, Serialize};

use crate::config::DbConnectionConfig;
use crate::gate::{DbGrant, DbMarks, DbTarget, db_grant};
use crate::secret::HeldSecrets;
use crate::session::{DbSessions, DbTunnelLease, blocking, db_error};
use crate::trust::ResolvedConnection;

/// 연 연결과 그 바탕.
pub struct OpenedConnection {
    pub connection: DbConnection,
    pub server: ServerInfo,
    pub driver: DriverInfo,
    /// 연 때의 연결 설정(비밀 없음).
    pub config: DbConnectionConfig,
    /// 그 연결이 받은 비밀번호(키체인 · 환경 변수). `sql` 실행의 콘솔을 에이전트에게 줄 때 가린다. 내보내지 않는다.
    pub password: Option<Secret>,
    /// 에이전트용 사용자로 붙었으면 그 이름(`crate::agent_user`).
    pub agent_user: Option<String>,
    /// SSH 터널(M3-11). **연결을 쥐는 동안 이것도 쥔다** — 먼저 버리면 터널이 닫혀 연결이 끊긴다.
    pub tunnel: Option<DbTunnelLease>,
}

/// 저장한 연결 하나를 연다(머리 주석의 순서). `database` 가 있으면 설정의 DB 대신 그것을 고른다.
pub async fn connect(
    sessions: &DbSessions,
    grant: &DbGrant,
    worktree: Option<&str>,
    connection_id: &str,
    database: Option<String>,
) -> Result<OpenedConnection, RpcError> {
    connect_with(
        sessions,
        grant,
        worktree,
        connection_id,
        Choice {
            database,
            ..Choice::default()
        },
    )
    .await
}

/// 연결을 열 때 설정 대신 고를 것(콘솔의 DB · 스키마 고르기, M3-15).
#[derive(Debug, Clone, Default)]
pub struct Choice {
    /// 설정의 DB 대신.
    pub database: Option<String>,
    /// 처음 스키마. 지원 플래그 `schemas` 가 꺼진 드라이버면 연결을 열지 않고 invalid params.
    pub schema: Option<String>,
    pub user: ConnectAs,
}

/// 어느 DB 사용자로 붙는가(`crate::agent_user`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ConnectAs {
    /// 에이전트의 증거면 [`ConnectAs::Reader`], 창의 증거면 [`ConnectAs::Owner`]. 쓰는 길만 [`ConnectAs::Owner`] 를 적는다 — 새 길이
    /// 고르기를 잊어도 에이전트는 권한이 적은 쪽이다.
    #[default]
    ByGrant,
    /// 에이전트용 사용자. 그 파일이 없으면 원래 사용자.
    Reader,
    /// 연결 설정의 사용자.
    Owner,
}

/// [`connect`] 에 스키마까지 고른다.
pub async fn connect_with(
    sessions: &DbSessions,
    grant: &DbGrant,
    worktree: Option<&str>,
    connection_id: &str,
    choice: Choice,
) -> Result<OpenedConnection, RpcError> {
    let c = Arc::clone(&sessions.connections);
    let (project, wt, id) = (
        grant.project_id().to_owned(),
        worktree.map(str::to_owned),
        connection_id.to_owned(),
    );
    sessions.test_hooks.before_resolve().await;
    let asker = asker_of(grant);
    let reads = reads_as_agent(grant, choice.user);
    let (resolved, agent_user) = blocking(move || {
        let trusted = c.trust_gate(&project, wt.as_deref())?;
        crate::secret::with_asker(asker.clone(), || {
            if reads {
                c.resolve_reader(&trusted, &id)
            } else {
                c.resolve(&trusted, &id).map(|r| (r, None))
            }
        })
    })
    .await?;
    let target = DbTarget::of_resolved(&resolved);
    // 관문(과 승인) 뒤 · 여기 사이에 설정이 바뀌었으면 열지 않는다 — 다시 푼 대상과 표지를 판정한 것과 견준다(`resolve` 가 설정을
    // 읽어 올리며 표지를 기억에 더했다).
    let marks = DbMarks::of(&resolved.config).tighten(sessions.connections.marks.get(&target));
    grant.check_agent_use(worktree, Some(connection_id), &target, marks)?;
    let config = resolved.config.clone();
    let password = resolved.spec.password.clone();
    let (info, connection, server, tunnel) =
        open_resolved(sessions, grant, resolved, choice).await?;
    remember_opened(sessions, grant, connection_id, target);
    Ok(OpenedConnection {
        connection,
        server,
        driver: info,
        config,
        password,
        agent_user,
        tunnel,
    })
}

fn reads_as_agent(grant: &DbGrant, user: ConnectAs) -> bool {
    match user {
        ConnectAs::ByGrant => grant.is_agent(),
        ConnectAs::Reader => true,
        ConnectAs::Owner => false,
    }
}

type Opened = (DriverInfo, DbConnection, ServerInfo, Option<DbTunnelLease>);

/// 키체인을 읽게 한 흐름이 누구의 것인가([`crate::secret::SecretAsker`]) — 원격 Relay 의 비밀 저장소는 에이전트의 증거면 Desktop 에
/// 묻지 않는다(18-m7-plan M7-12 ④).
fn asker_of(grant: &DbGrant) -> crate::secret::SecretAsker {
    if grant.is_agent() {
        crate::secret::SecretAsker::Agent
    } else if let Ok(held) = HELD.try_with(Arc::clone) {
        // 창의 사슬 단계를 띄우는 중이다 — 그 요청 안에서 받아 둔 것만 쓴다(19-v1-plan V1-18).
        crate::secret::SecretAsker::Held(held)
    } else {
        crate::secret::SecretAsker::window()
    }
}

tokio::task_local! {
    /// 창의 사슬 단계를 띄우는 동안 그 사슬이 받아 둔 비밀([`with_held`]).
    static HELD: Arc<HeldSecrets>;
}

/// `f` 가 여는 연결은 `held` 에 받아 둔 비밀만 쓴다(Desktop 에 묻지 않는다 — 19-v1-plan V1-18). 창의 사슬 단계를 띄울 때.
pub(crate) async fn with_held<T>(held: Arc<HeldSecrets>, f: impl Future<Output = T>) -> T {
    HELD.scope(held, f).await
}

/// 창의 요청 안에서(그 요청에 답하기 전에) 그 연결을 열 때 쓸 비밀을 `held` 에 받아 둔다 — 연결 설정을 지금 풀며 Desktop 에 그
/// 요청을 대고 묻는다(19-v1-plan V1-18). 비밀을 Desktop 에 묻는 저장소(원격 Relay)일 때만 한다. 풀지 못해도 오류가 아니다 — 띄울
/// 때 같은 판정이 그 오류(「비밀 필요」 등)로 답한다.
pub(crate) async fn hold_secret(
    sessions: &DbSessions,
    grant: &DbGrant,
    worktree: Option<&str>,
    connection_id: &str,
    held: &Arc<HeldSecrets>,
) {
    let c = Arc::clone(&sessions.connections);
    if grant.is_agent() || !c.secrets.asks_desktop() {
        return;
    }
    let Some(call) = crate::secret::SecretCall::current() else {
        return;
    };
    let asker = crate::secret::SecretAsker::Holding {
        call,
        into: Arc::clone(held),
    };
    let (project, wt, id) = (
        grant.project_id().to_owned(),
        worktree.map(str::to_owned),
        connection_id.to_owned(),
    );
    let resolved = blocking(move || {
        let trusted = c.trust_gate(&project, wt.as_deref())?;
        crate::secret::with_asker(asker, || c.resolve(&trusted, &id)).map(|_| ())
    })
    .await;
    if let Err(e) = resolved {
        tracing::debug!(target: "pw_db", connection = connection_id, code = e.code, "a chain's sql step could not hold its secret now");
    }
}

/// 창의 증거로 저장한 연결을 열었다 — 「사람이 연 연결」 로 기록한다(에이전트의 증거는 기록하지 않는다).
fn remember_opened(sessions: &DbSessions, grant: &DbGrant, connection_id: &str, target: DbTarget) {
    if !grant.is_agent() {
        sessions
            .opened
            .record(grant.project_id(), connection_id, target);
    }
}

/// 푼 연결을 드라이버로 연다. 터널이 있으면 [`DbTunnels`] 를 지난다.
async fn open_resolved(
    sessions: &DbSessions,
    grant: &DbGrant,
    resolved: ResolvedConnection,
    choice: Choice,
) -> Result<Opened, RpcError> {
    let driver = driver_for(sessions, &resolved.config)?;
    // 스키마가 없는 드라이버에 고른 스키마를 조용히 버리지 않는다 — 터널 · 연결을 열기 전에 거절한다.
    if choice.schema.is_some() && !driver.capabilities().schemas {
        return Err(RpcError::invalid_params(format!(
            "db driver `{}` has no schemas to choose",
            driver.id()
        )));
    }
    let mut spec = resolved.spec;
    if choice.database.is_some() {
        spec.database = choice.database;
    }
    spec.schema = choice.schema;
    let tunnel = match &resolved.tunnel {
        Some(host_ref) => {
            let Some(tunnels) = sessions.tunnels.get() else {
                return Err(db_error(DbError::unsupported("ssh tunnels")));
            };
            Some(
                tunnels
                    .open(
                        grant.project_id(),
                        &resolved.root,
                        host_ref,
                        resolved.server.as_ref(),
                        &mut spec,
                    )
                    .await?,
            )
        }
        None => None,
    };
    let info = DriverInfo {
        id: driver.id().to_owned(),
        dialect: driver.dialect(),
        capabilities: driver.capabilities(),
    };
    // 바깥 상한도 연결 설정의 연결 타임아웃(`connect_timeout`, 기본 10 s)이다 — 드라이버가 그것을 지키지 않아도 여기서 끊는다(M3-14).
    let limit = std::time::Duration::from_millis(u64::from(spec.connect_timeout_ms));
    let connected = within(limit, "connect", driver.connect(spec))
        .await
        .map_err(db_error)?;
    if !connected.connection.matches(&info.capabilities) {
        let _ = connected.connection.close().await;
        return Err(RpcError::internal(format!(
            "db driver `{}` returned a connection of the wrong kind",
            info.id
        )));
    }
    Ok((info, connected.connection, connected.server, tunnel))
}

fn driver_for(
    sessions: &DbSessions,
    config: &DbConnectionConfig,
) -> Result<Arc<dyn DbDriver>, RpcError> {
    sessions.drivers.get(config.driver.id()).ok_or_else(|| {
        db_error(DbError::new(
            DbErrorKind::Unsupported,
            format!("no db driver `{}` is installed", config.driver.id()),
        ))
    })
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectionTestParams {
    pub project_id: String,
    /// 활성 워크트리의 꼭대기(`ActiveWorktree.top`, 절대 경로).
    #[serde(default)]
    pub worktree: Option<String>,
    /// 저장한 연결. `draft` 와 함께 주면 그 연결을 고치는 중인 초안이다(그 연결의 기억한 확인 · 저장한 비밀을 대상이 같을 때 쓴다).
    #[serde(default)]
    pub connection_id: Option<String>,
    /// 저장하지 않은 초안.
    #[serde(default)]
    pub draft: Option<DbConnectionConfig>,
    /// 초안의 비밀번호 — 이 요청에만 쓰고 저장하지 않는다.
    #[serde(default)]
    #[specta(type = Option<String>)]
    #[schemars(with = "Option<String>")]
    pub secret: Option<Secret>,
}

impl fmt::Debug for DbConnectionTestParams {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DbConnectionTestParams")
            .field("project_id", &self.project_id)
            .field("worktree", &self.worktree)
            .field("connection_id", &self.connection_id)
            .field("draft", &self.draft)
            .field("secret", &self.secret)
            .finish()
    }
}

rpc_method! {
    /// 연결 테스트: 붙어 보고 서버 판본 · TLS 상태를 돌려준 뒤 닫는다. `connectionId`(저장한 연결) 또는 `draft`(저장 전 초안)를 준다.
    /// 초안의 비밀(`secret`)은 저장하지 않는다. 그 프로젝트 창의 연결 + 신뢰한 프로젝트만. 비밀 · 확인이 필요하면 3101 · 3102,
    /// 드라이버가 실패하면 3003(`data.error`).
    pub DbConnectionTest: "db.connection.test" {
        params: DbConnectionTestParams,
        result: ServerInfo,
        tier: Exec,
        roles: [Owner],
    }
}

impl DbSessions {
    /// `db.connection.test`.
    pub async fn test_connection(
        &self,
        grant: &DbGrant,
        params: DbConnectionTestParams,
    ) -> Result<ServerInfo, RpcError> {
        let c = Arc::clone(&self.connections);
        self.test_hooks.before_resolve().await;
        let (worktree, saved) = (
            params.worktree.clone(),
            params
                .connection_id
                .clone()
                .filter(|_| params.draft.is_none()),
        );
        let asker = asker_of(grant);
        let agent = grant.is_agent();
        let resolved = blocking(move || {
            let trusted = c.trust_gate(&params.project_id, params.worktree.as_deref())?;
            crate::secret::with_asker(asker.clone(), || {
                match (&params.draft, &params.connection_id) {
                    (Some(draft), id) => {
                        c.resolve_draft(&trusted, id.as_deref(), draft, params.secret.clone())
                    }
                    (None, Some(id)) if agent => c.resolve_reader(&trusted, id).map(|(r, _)| r),
                    (None, Some(id)) => c.resolve(&trusted, id),
                    (None, None) => Err(RpcError::invalid_params(
                        "give connectionId or draft to test",
                    )),
                }
            })
        })
        .await?;
        let target = DbTarget::of_resolved(&resolved);
        let marks = DbMarks::of(&resolved.config).tighten(self.connections.marks.get(&target));
        // 에이전트의 증거는 저장한 연결(초안이 아닌 것)에만 쓰인다 — 초안이면 연결 id 가 없는 것으로 본다.
        grant.check_agent_use(worktree.as_deref(), saved.as_deref(), &target, marks)?;
        let (info, connection, server, tunnel) =
            open_resolved(self, grant, resolved, Choice::default()).await?;
        if let Some(id) = &saved {
            remember_opened(self, grant, id, target);
        }
        if let Err(e) = within(Budget::CONSOLE.connect, "close", connection.close()).await {
            tracing::info!(target: "pw_db", driver = %info.id, %e, "closing the test connection failed");
        }
        // 터널은 연결을 닫은 뒤에 놓는다.
        drop(tunnel);
        tracing::info!(target: "pw_db", project = grant.project_id(), driver = %info.id, "db connection test succeeded");
        Ok(server)
    }
}

pub(crate) fn register(router: &mut Router, sessions: Arc<DbSessions>) {
    router.unary(
        DbConnectionTest,
        move |ctx, params: DbConnectionTestParams| {
            let s = Arc::clone(&sessions);
            async move {
                let grant = db_grant(ctx.scope(), &params.project_id)?;
                s.test_connection(&grant, params).await
            }
        },
    );
}
