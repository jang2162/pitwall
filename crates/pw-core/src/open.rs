//! `project_open` 툴 메서드와 「열기 요청」 자리(`docs/design/16-m5-plan.md` M5-09 ③ · 결정 M5-D24, `docs/design/05-mcp.md`
//! 「프로젝트」). `read`(UI 에 영향을 주지만 비파괴라 승인이 없다 — 05 표의 `*`), 그룹 `project`.
//!
//! Host 에는 창이 없다. Host 는 판정(MCP 세션 · 레지스트리에 있는 프로젝트 · 루트 안 경로 · 빈도)만 하고, 여는 것은 데스크톱이
//! [`OpenRequests::attach`] 로 붙인 [`Opener`] 가 한다 — 데스크톱은 `pitwall <path>` 와 같은 길(창별 보류 큐 · `project://open`)로
//! 연다. 그 Host 를 만들 때 [`crate::LocalHostBuilder::open_requests`] 를 준 Host(앱)에만 이 메서드가 붙는다 — 헤드리스 Host 에는 없어
//! CLI 는 `needs_app` 으로 가른다(결정 M5-D3).
//!
//! - **보이는 탭도 앞에 있는 창도 바꾸지 않는다**(결정 M5-D24): 그 프로젝트 탭이 열려 있으면 그 안에서 파일만 열고, 없으면 뒤 탭으로
//!   연다. 승인 없는 툴이 사람의 화면 포커스를 가져가면 에이전트가 일하는 동안 사람의 작업이 되풀이해 끊긴다. 탭이 생겨도 신뢰
//!   관문은 그대로다 — 미신뢰 프로젝트의 탭은 제한 모드다.
//! - **경로**: 프로젝트 루트(워크트리를 주면 그 워크트리 안의 프로젝트 루트) 안만. 상대 경로는 그 루트 기준이다. 판정은 `fs.*` 와
//!   같다 — 레지스트리의 정규화([`crate::registry::path::normalize`])로 심링크를 푼 실제 경로가 루트 안이어야 한다.
//! - **빈도 제한**: Host 전체에 한 벌 — 이 Host 의 모든 에이전트 호출(MCP 세션 · `pitwall tool` 전부)을 합쳐 [`RATE_WINDOW`] 에
//!   [`RATE_LIMIT`] 번. 넘으면 `PERMISSION_DENIED`(`data.reason = "rateLimited"`, 결과 표지 `rate_limited`). 에이전트가 탭 · 창을
//!   수십 개 여는 것을 막는다. 세션마다 세지 않는다 — `pitwall tool` 은 호출마다 새 세션이라 세션 한도는 셸 반복 한 줄로 풀린다
//!   (메인 판정 2026-11-14, 16-m5-plan M5-09). 세는 것은 여는 데까지 간 호출이다(입력이 틀렸거나 앱이 아직 창을 열 수 없어 거절한
//!   호출은 세지 않는다). 값은 출발값이다.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use pw_rpc::{ConnectionScope, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};

use crate::registry::Registry;
use crate::registry::agent::agent_grant;
use crate::registry::path::{WorktreeRootError, expand_home, normalize, worktree_root};

pub mod desks;

/// 빈도 제한의 창.
pub const RATE_WINDOW: Duration = Duration::from_secs(10);
/// [`RATE_WINDOW`] 안에 이 Host 의 에이전트 호출을 모두 합쳐 열 수 있는 횟수.
pub const RATE_LIMIT: usize = 5;

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOpenToolParams {
    /// Project id (`id` from `project_list`). When the session has a project, leaving it out means that project.
    pub project_id: String,
    /// Top of the worktree to open (absolute path). Empty means the session's worktree, or else the project's main
    /// checkout. The tab opens with this worktree as its active worktree.
    #[serde(default)]
    pub worktree: Option<String>,
    /// File to open. A relative path is relative to the project root (inside the chosen worktree, if one is given).
    /// Paths outside the root (including symlinks pointing outside) are refused. A folder opens only the project.
    /// Without it, only the project.
    #[serde(default)]
    pub path: Option<String>,
    /// Line to put the cursor on (from 1). Needs `path`.
    #[serde(default)]
    pub line: Option<u32>,
    /// Column to put the cursor on (from 1). Needs `line`.
    #[serde(default)]
    pub column: Option<u32>,
}

/// Where the request was opened.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum OpenedIn {
    /// The project's tab that was already open (neither shown nor brought to the front).
    ExistingWindow,
    /// A new tab for the project, behind the tab the person is looking at (or in a new window that is not activated,
    /// when Pitwall has none).
    NewWindow,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOpenToolResult {
    pub opened_in: OpenedIn,
    /// Real path (absolute) of the opened file. `null` if only the project was opened.
    pub path: Option<String>,
}

rpc_method! {
    /// Open a project, file or line in the Pitwall app. Does not change what the person is looking at — if the
    /// project's tab is open, only a file tab opens in it; otherwise the project opens in a tab behind the shown one (in
    /// a new window that is not activated when Pitwall has none). `path` must be inside the project root (relative paths
    /// are relative to the root). At most 5 calls per 10 seconds across all agents (beyond that `rateLimited`). The app
    /// must be running.
    pub ProjectOpenTool: "project.tool.open" {
        params: ProjectOpenToolParams,
        result: ProjectOpenToolResult,
        tier: Read,
        roles: [Owner],
        mcp: { group: "project", name: "project_open" },
    }
}

/// 판정을 지난 열기 요청. 데스크톱이 창의 보류 큐로 옮긴다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenRequest {
    pub project_id: String,
    /// 활성 워크트리의 꼭대기(정규화한 절대 경로). 메인 체크아웃이면 `None`.
    pub worktree: Option<String>,
    /// 열 파일의 실제 경로(루트 안). 프로젝트만 열면 `None`.
    pub file: Option<PathBuf>,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

/// 요청을 창으로 옮기는 쪽(데스크톱). 블로킹 스레드에서 부른다 — 창을 만들려면 메인 스레드를 기다린다.
pub trait Opener: Send + Sync + 'static {
    /// 창을 앞으로 가져오지 않고 연다. 그렇게 열 수 없으면 오류(사람에게 보일 글이 아니라 에이전트가 읽을 글).
    fn open(&self, request: &OpenRequest) -> Result<OpenedIn, String>;
}

/// 열기 요청 자리. 복제하면 같은 자리를 가리킨다. Host 를 만들 때 넘기고([`crate::LocalHostBuilder::open_requests`]), 창을 열 수
/// 있게 되면(앱의 setup) [`Self::attach`] 로 여는 쪽을 붙인다 — 그 전의 요청은 「앱이 아직 준비되지 않았다」 로 끝난다.
#[derive(Clone, Default)]
pub struct OpenRequests {
    opener: Arc<OnceLock<Arc<dyn Opener>>>,
    calls: Arc<Mutex<RateLimiter>>,
    desks: desks::Desks,
}

impl OpenRequests {
    /// 두 번째부터는 무시한다.
    pub fn attach(&self, opener: Arc<dyn Opener>) {
        let _ = self.opener.set(opener);
    }

    /// 붙은 Desktop 들의 듣기(`open.listen` — [`desks`]). 창이 없는 Host(Relay)는 이것을 [`Self::attach`] 로 여는 쪽에 붙인다.
    pub fn desks(&self) -> desks::Desks {
        self.desks.clone()
    }

    /// 판정을 지난 요청을 연다: 빈도([`RATE_LIMIT`] — 에이전트 호출과 `pitwall-relay open` 이 한 벌을 나눈다)를 세고 여는 쪽에
    /// 넘긴다. 블로킹 스레드에서 부른다.
    pub fn open(&self, request: &OpenRequest) -> Result<OpenedIn, OpenFailure> {
        let opener = self.opener.get().ok_or(OpenFailure::NotReady)?;
        self.calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take(Instant::now())
            .map_err(OpenFailure::RateLimited)?;
        opener.open(request).map_err(OpenFailure::Opener)
    }
}

/// [`OpenRequests::open`] 의 실패.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenFailure {
    /// 여는 쪽이 아직 붙지 않았다.
    NotReady,
    /// 빈도를 넘었다 — 다시 될 때까지 남은 시간.
    RateLimited(Duration),
    /// 여는 쪽이 열지 못했다(사람 · 에이전트가 읽는 영어).
    Opener(String),
}

impl std::fmt::Display for OpenFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotReady => f.write_str("the Pitwall app is not ready to open projects yet"),
            Self::RateLimited(_) => write!(
                f,
                "opening is rate limited: at most {RATE_LIMIT} opens per {} seconds",
                RATE_WINDOW.as_secs()
            ),
            Self::Opener(message) => f.write_str(message),
        }
    }
}

impl From<OpenFailure> for RpcError {
    fn from(failure: OpenFailure) -> Self {
        match failure {
            OpenFailure::RateLimited(retry_after) => rate_limited(retry_after),
            other => RpcError::internal(other.to_string()),
        }
    }
}

/// 32자 16진수. 프로세스마다 OS 난수로 키를 받는 `RandomState`(SipHash) 두 개의 출력이다 — 다른 프로세스가 미리 맞힐 수 없다
/// (`pw_git::write::askpass` 의 토큰과 같은 꼴).
fn token() -> String {
    use std::hash::{BuildHasher, Hasher};
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    (0..2u8)
        .map(|half| {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            hasher.write_u8(half);
            hasher.write_u128(nanos);
            hasher.write_u32(std::process::id());
            format!("{:016x}", hasher.finish())
        })
        .collect()
}

/// Host 전체의 빈도 셈: 지난 [`RATE_WINDOW`] 안에 연 시각들.
#[derive(Default)]
struct RateLimiter {
    calls: VecDeque<Instant>,
}

impl RateLimiter {
    /// 지금 하나 더 열 수 있으면 세고 `Ok`, 아니면 다시 될 때까지 남은 시간.
    fn take(&mut self, now: Instant) -> Result<(), Duration> {
        while self
            .calls
            .front()
            .is_some_and(|t| now.duration_since(*t) >= RATE_WINDOW)
        {
            self.calls.pop_front();
        }
        if self.calls.len() >= RATE_LIMIT {
            let oldest = self.calls.front().copied().unwrap_or(now);
            return Err(RATE_WINDOW.saturating_sub(now.duration_since(oldest)));
        }
        self.calls.push_back(now);
        Ok(())
    }
}

/// 핸들러를 붙인다(앱의 Host — [`crate::LocalHostBuilder::open_requests`]).
pub fn register(router: &mut Router, requests: OpenRequests, registry: Registry) {
    desks::register(router, requests.desks());
    router.unary(
        ProjectOpenTool,
        move |ctx, params: ProjectOpenToolParams| {
            let (requests, registry) = (requests.clone(), registry.clone());
            let scope = ctx.scope().clone();
            async move {
                tokio::task::spawn_blocking(move || {
                    let request = prepare(&scope, &registry, &params)?;
                    let opened_in = requests.open(&request)?;
                    Ok(ProjectOpenToolResult {
                        opened_in,
                        path: request.file.map(|f| f.display().to_string()),
                    })
                })
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?
            }
        },
    );
}

/// 관문 · 입력 판정을 지난 요청. 레지스트리 · 디스크(경로 정규화)를 읽는다.
pub fn prepare(
    scope: &ConnectionScope,
    registry: &Registry,
    params: &ProjectOpenToolParams,
) -> Result<OpenRequest, RpcError> {
    let grant = agent_grant(scope, registry, &params.project_id)?;
    let project = grant.project();
    let worktree = params.worktree.as_deref().filter(|w| !w.is_empty());
    // 앞의 `~` 는 한 번만 펼쳐 판정 · 창 요청 둘 다에 그 값을 쓴다 — 원문을 다시 정규화하면 판정이 받은 `~/…` 를 아래에서
    // 「절대 경로 아님」 으로 거절한다(18-m7-plan M7-30 리뷰 F2).
    let expanded = worktree.map(|top| (top, expand_home(Path::new(top)).into_owned()));
    let root = match &expanded {
        None => project.root().to_path_buf(),
        Some((top, path)) => worktree_root(project.root(), path).map_err(|e| match e {
            WorktreeRootError::Relative => {
                RpcError::invalid_params(format!("worktree `{top}` must be an absolute path"))
            }
            WorktreeRootError::NotOurs => RpcError::invalid_params(format!(
                "`{top}` is not a worktree of project `{}`",
                params.project_id
            )),
        })?,
    };
    let path = params.path.as_deref().filter(|p| !p.is_empty());
    if path.is_none() && params.line.is_some() {
        return Err(RpcError::invalid_params("`line` needs a `path`"));
    }
    if params.line.is_none() && params.column.is_some() {
        return Err(RpcError::invalid_params("`column` needs a `line`"));
    }
    if params.line == Some(0) || params.column == Some(0) {
        return Err(RpcError::invalid_params("`line` and `column` start at 1"));
    }
    let file = path.map(|p| inside(&root, p)).transpose()?;
    // 창은 워크트리 꼭대기를 받는다(`ActiveWorktree.top`). 정규화해 둔다 — 상대 경로는 위에서 거절됐다.
    let worktree = expanded
        .map(|(_, path)| normalize(&path).map(|t| t.display().to_string()))
        .transpose()
        .map_err(|_| RpcError::invalid_params("worktree must be an absolute path"))?;
    Ok(OpenRequest {
        project_id: params.project_id.clone(),
        worktree,
        file: file.filter(|f| *f != root),
        line: params.line,
        column: params.column,
    })
}

/// `path` 의 실제 경로가 `root` 안이면 그 경로(`fs.*` 의 읽기 판정과 같다 — 심링크를 푼 뒤 구성 요소 단위 접두).
fn inside(root: &Path, path: &str) -> Result<PathBuf, RpcError> {
    let given = Path::new(path);
    let joined = if given.is_absolute() {
        given.to_path_buf()
    } else {
        root.join(given)
    };
    let outside = || RpcError::invalid_params(format!("`{path}` is outside the project root"));
    let real = normalize(&joined).map_err(|_| outside())?;
    let root = normalize(root).map_err(|_| outside())?;
    if real.starts_with(&root) {
        Ok(real)
    } else {
        Err(outside())
    }
}

/// 빈도를 넘었다. 결과 표지는 `denied` · `rate_limited` 다(`pw_mcp::marker`).
fn rate_limited(retry_after: Duration) -> RpcError {
    RpcError::new(
        code::PERMISSION_DENIED,
        format!(
            "project_open is rate limited: at most {RATE_LIMIT} calls per {} seconds for all agents together",
            RATE_WINDOW.as_secs()
        ),
    )
    .with_data(serde_json::json!({
        "reason": "rateLimited",
        "retryAfterMs": u64::try_from(retry_after.as_millis()).unwrap_or(u64::MAX),
    }))
}

#[cfg(test)]
mod tests;
