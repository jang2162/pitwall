//! 프로젝트 레지스트리(F1-1, F2, F2-5): `$DATA/state.db` 의 프로젝트 목록 · 최근 목록, 경로 → 프로젝트 해석, 루트 후보 추천.
//!
//! - [`store`]: SQLite 파일 · 스키마 버전 · 마이그레이션 · 열기 실패 처리.
//! - [`path`]: 경로 비교 규칙(정규화).
//! - [`resolve`]: 경로 → 프로젝트(가장 깊은 루트, 워크트리 → 메인 저장소).
//! - [`candidates`]: 루트 후보 추천과 그 순서.
//! - [`slug`]: 개인 전용 설정 폴더 이름.
//! - [`info`]: 프로젝트 요약(빌드 파일 · 언어 · 설정 파일 이름).
//! - [`state`]: 프로젝트 창의 상태 파일(`$DATA/projects/<id>/state.json`).
//! - [`trust`]: 프로젝트 신뢰(F1-7 최소판) — 런타임 제공자 게이트가 읽는다.
//! - [`bundle`]: 묶음(M7-10) — 여러 머신의 체크아웃을 프로젝트 하나로 보이는 Desktop 의 기록.
//! - [`methods`]: 레지스트리 RPC(`project.*`).
//! - [`tool`]: `project_register` 툴 메서드(승인을 지나 등록한다 — 신뢰는 주지 않는다).
//!
//! 레지스트리는 처음 쓰일 때 파일을 연다. Host 를 만들기만 해서는 `$DATA` 에 아무것도 생기지 않는다.
//! 변경은 [`Scope::Host`] 의 [`TOPIC_CHANGED`] 이벤트로 나간다.

pub mod agent;
pub mod bundle;
pub mod candidates;
pub mod consoles;
pub mod db_marks;
pub mod exec;
pub mod info;
pub mod methods;
pub mod path;
pub mod plan;
pub mod remote_hosts;
pub mod resolve;
pub mod run_seen;
pub mod slug;
pub mod state;
pub mod store;
pub mod tool;
pub mod trust;

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::bus::{EventBus, Scope};
use crate::config::{AppPaths, ConfigError, ConfigSource};
use path::{PathRejected, normalize};
pub use store::StorageStatus;
pub use trust::{ProjectTrust, TrustState};

/// 레지스트리가 바뀌면 [`Scope::Host`] 로 나가는 이벤트. payload 는 [`ProjectChanged`].
pub const TOPIC_CHANGED: &str = "project.changed";
pw_rpc::rpc_event!(TOPIC_CHANGED, roles: [Owner, Mobile, Readonly]);
/// 이 레지스트리를 가진 머신. 레지스트리의 프로젝트는 모두 그 머신의 것이라 `projects.host` 는 언제나 이 값이다 — 다른 머신의
/// 프로젝트는 그 머신의 레지스트리에 있고(18-m7-plan 메인 판정 M7-P18), Desktop 은 그것을 묶음의 멤버 `(머신 id, 프로젝트 id)`
/// 로만 안다([`bundle`]). 묶음 멤버의 머신 id 로는 [`bundle::LOCAL_MACHINE`] 이 같은 값이다.
pub const LOCAL_HOST: &str = "local";

/// Where the project settings live (design D9).
#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ConfigMode {
    /// The repository's `<root>/.pitwall/`.
    #[default]
    Repository,
    /// Personal-only `$CONFIG/projects/<slug>/`. The repository's `.pitwall/` is not read.
    Personal,
}

impl ConfigMode {
    fn as_str(self) -> &'static str {
        match self {
            ConfigMode::Repository => "repository",
            ConfigMode::Personal => "personal",
        }
    }

    fn parse(s: &str) -> rusqlite::Result<Self> {
        match s {
            "repository" => Ok(ConfigMode::Repository),
            "personal" => Ok(ConfigMode::Personal),
            other => Err(rusqlite::Error::InvalidColumnType(
                0,
                format!("config_mode `{other}`"),
                rusqlite::types::Type::Text,
            )),
        }
    }
}

/// A registered project. Paths are absolute paths normalized by [`path::normalize`].
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// Id also used in `$DATA/projects/<id>/` (16 hex digits).
    pub id: String,
    pub name: String,
    /// The machine the project lives on: always `local` — a registry only holds its own machine's projects.
    pub host: String,
    /// The first one is the main root. There is only one for now; multi-root (F1-6) will allow several.
    pub roots: Vec<String>,
    pub favorite: bool,
    /// Tags, sorted and deduplicated.
    pub tags: Vec<String>,
    pub config_mode: ConfigMode,
    /// Name of the personal-only settings folder. Chosen at creation and never changed ([`slug`]).
    pub slug: String,
    /// Creation time (Unix milliseconds).
    #[specta(type = pw_rpc::JsNumber)]
    pub created_at: i64,
    /// Last time the project was opened (Unix milliseconds). `null` if it was never opened.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub opened_at: Option<i64>,
}

impl Project {
    /// 주 루트.
    pub fn root(&self) -> &Path {
        Path::new(&self.roots[0])
    }

    /// 이 프로젝트의 설정을 읽을 곳. `root` 는 실제로 연 폴더 — 주 루트, 또는 워크트리로 열었으면
    /// [`ActiveWorktree::root`] 다(그래야 워크트리의 `.local.toml` 폴백이 선다). 개인 전용이면 `root` 를 보지 않는다.
    pub fn config_source(
        &self,
        paths: &AppPaths,
        root: &Path,
    ) -> Result<ConfigSource, ConfigError> {
        match self.config_mode {
            ConfigMode::Repository => Ok(ConfigSource::project(root)),
            ConfigMode::Personal => ConfigSource::personal(paths, &self.slug),
        }
    }
}

/// 새 프로젝트.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NewProject {
    /// 절대 경로. 있는 폴더여야 한다.
    pub root: PathBuf,
    /// 없거나 비면 루트 폴더 이름.
    pub name: Option<String>,
    pub config_mode: ConfigMode,
    pub favorite: bool,
    pub tags: Vec<String>,
}

/// 고칠 것만 채운다.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPatch {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub favorite: Option<bool>,
    /// 통째로 바꾼다.
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub config_mode: Option<ConfigMode>,
}

/// 경로를 포함하는 프로젝트.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub project: Project,
    /// 경로를 포함한 등록 루트.
    pub root: String,
    /// 정규화한 입력 경로.
    pub path: String,
    /// 등록되지 않은 연결 워크트리를 거쳐 메인 저장소 프로젝트로 왔으면 그 워크트리(F2-5). 창은 이것을 활성 워크트리로 연다.
    pub worktree: Option<ActiveWorktree>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWorktree {
    /// 워크트리 꼭대기.
    pub top: String,
    /// 프로젝트 루트에 대응하는 워크트리 안의 폴더. 파일 트리 · 터미널 · 설정의 기준.
    pub root: String,
}

/// 루트 후보 하나. 순서와 이유의 규칙은 [`candidates`].
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RootCandidate {
    pub path: String,
    /// 연결 워크트리의 메인 체크아웃 꼭대기.
    pub worktree_main: bool,
    /// 가장 가까운 VCS 루트(`.git`).
    pub vcs: bool,
    /// 이 폴더에 있는 빌드 파일 이름.
    pub build_files: Vec<String>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Created,
    Updated,
    Deleted,
    Opened,
    /// 신뢰가 바뀌었다([`trust`]). `project_id` 는 신뢰를 가진 프로젝트다 — 그 신뢰를 따르는 워크트리 프로젝트의 것도 바뀌었다.
    Trust,
    /// 묶음이 바뀌었다([`bundle`] — 멤버를 더하거나 빼거나 마지막 보내기 대상을 적었다). `project_id` 는 묶음 id 다(그 사이에
    /// 행이 생기거나 사라졌으면 바뀐 쪽의 id — 목록을 다시 읽는다).
    Bundle,
}

/// [`TOPIC_CHANGED`] 의 payload.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectChanged {
    pub kind: ChangeKind,
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegistryError {
    NotFound(String),
    /// 같은 루트가 이미 다른 프로젝트에 등록돼 있다.
    RootTaken {
        root: PathBuf,
        project_id: String,
    },
    InvalidPath {
        path: PathBuf,
        reason: String,
    },
    InvalidName,
    /// 루트 판정([`Registry::set_root_policy`])이 그 경로를 받지 않는다 — Relay 의 `relay.toml` `roots` 밖(18-m7-plan M7-06 ⑦).
    /// 화면이 그 머신의 설정 파일을 짚어 안내하도록 [`RootRefusal`] 을 싣는다.
    OutsideRoots {
        path: PathBuf,
        refusal: RootRefusal,
    },
    /// 레지스트리 파일에 쓸 수 없는 상태다([`StorageStatus`] 가 `readOnly` · `memory`). 쓴 것이 종료 때 사라지지 않게 거절한다.
    Unavailable(String),
    Db(String),
}

impl fmt::Display for RegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RegistryError::NotFound(id) => write!(f, "unknown project `{id}`"),
            RegistryError::RootTaken { root, project_id } => write!(
                f,
                "{} is already the root of project `{project_id}`",
                root.display()
            ),
            RegistryError::InvalidPath { path, reason } => {
                write!(f, "{}: {reason}", path.display())
            }
            RegistryError::InvalidName => f.write_str("project name must not be empty"),
            RegistryError::OutsideRoots { path, refusal } => {
                write!(f, "{}: {}", path.display(), refusal.reason)
            }
            RegistryError::Unavailable(reason) => {
                write!(f, "the project registry cannot be saved: {reason}")
            }
            RegistryError::Db(e) => write!(f, "project registry: {e}"),
        }
    }
}

impl std::error::Error for RegistryError {}

impl From<rusqlite::Error> for RegistryError {
    fn from(e: rusqlite::Error) -> Self {
        RegistryError::Db(e.to_string())
    }
}

/// 프로젝트 레지스트리. 복제하면 같은 레지스트리를 가리킨다.
#[derive(Clone)]
pub struct Registry {
    inner: Arc<Inner>,
}

struct Inner {
    file: PathBuf,
    paths: AppPaths,
    home: Option<PathBuf>,
    timings: Timings,
    bus: EventBus,
    db: Mutex<Option<store::Opened>>,
    /// 묶음 판정이 다른 머신에 묻는 길([`bundle::add`]). 링크가 생기는 행이 넣는다 — 없으면 다른 머신은 닿지 않는다.
    remote: std::sync::RwLock<Option<Arc<dyn bundle::add::RemoteMachines>>>,
    /// 묶음마다 더하기를 하나씩 돌리는 잠금([`bundle::add::add_member`]). 열쇠는 더하기를 시작한 묶음 id.
    bundle_adds: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// [`store::open`] 또는 읽기 전용 프로세스의 [`store::open_read_only`].
    open: fn(&Path, Duration) -> store::Opened,
    /// 등록할 수 있는 루트의 판정([`Registry::set_root_policy`]). 없으면 어디든 받는다(Desktop).
    root_policy: std::sync::RwLock<Option<RootPolicy>>,
}

/// 등록할 루트(정규화한 실제 경로)를 받는가. 받지 않으면 그 까닭([`RootRefusal`]). Relay 는 `relay.toml` 의 `roots` 안만
/// 받는다(18-m7-plan M7-04 ③ — 원격 머신의 경계는 그 머신의 사람이 정한다, 메인 판정 M7-P5).
pub type RootPolicy = Arc<dyn Fn(&Path) -> Result<(), RootRefusal> + Send + Sync>;

/// 루트 판정이 받지 않은 까닭. 경계는 그 머신의 사람이 그 머신의 파일로 넓힌다 — RPC 로 넓히지 않는다(M7-P5) — 그래서 화면은
/// 고칠 파일(`config`)을 짚어 안내한다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RootRefusal {
    /// 사람이 읽는 영어 한 줄.
    pub reason: String,
    /// 허용 목록이 비었다(처음 설치한 Relay).
    pub empty: bool,
    /// 그 머신의 허용 목록 파일(`relay.toml`). 모르면 `None`.
    pub config: Option<PathBuf>,
}

/// 잠긴 파일을 다루는 시간. 기본값은 [`store`] 의 상수다. 시험은 짧게 준다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timings {
    /// 처음 열 때와 쓰기가 잠긴 파일을 기다리는 시간.
    pub busy: Duration,
    /// 잠김으로 메모리에 떨어진 뒤 파일을 다시 열어 보는 간격. 그 안의 호출은 메모리 결과를 바로 돌려준다.
    pub retry_interval: Duration,
    /// 다시 열어 볼 때 기다리는 시간.
    pub retry_busy: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Self {
            busy: store::BUSY_TIMEOUT,
            retry_interval: store::RETRY_INTERVAL,
            retry_busy: store::RETRY_BUSY_TIMEOUT,
        }
    }
}

impl Registry {
    /// `$DATA/state.db` 의 레지스트리. 파일은 처음 쓰일 때 연다. `home` 은 후보 추천이 너무 넓은 폴더를 거르는 데 쓴다.
    pub fn new(paths: AppPaths, home: Option<PathBuf>, bus: EventBus) -> Self {
        Self::with_timings(paths, home, bus, Timings::default())
    }

    /// 파일을 만들지도 고치지도 않는 레지스트리([`store::open_read_only`]). 앱 없이 뜬 `pitwall mcp` 가 쓴다 — 마이그레이션 ·
    /// 손상 복구는 앱이 한다. 쓰기 메서드는 [`RegistryError::Unavailable`] 로 거절된다.
    pub fn read_only(paths: AppPaths, home: Option<PathBuf>, bus: EventBus) -> Self {
        Self::new(paths, home, bus).reading_only()
    }

    /// 방금 만든 레지스트리를 읽기만 하게 바꾼다([`Self::read_only`]).
    pub(crate) fn reading_only(self) -> Self {
        self.with_open(store::open_read_only)
    }

    /// 파일을 여는 함수를 바꾼다. 방금 만든(복제하지 않은) 레지스트리에만 부른다.
    fn with_open(mut self, open: fn(&Path, Duration) -> store::Opened) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("방금 만든 레지스트리는 공유되지 않았다")
            .open = open;
        self
    }

    /// 파일을 여는 함수를 바꿔 만든다 — 시험이 여는 횟수와 기다림 값을 기록한다.
    #[cfg(test)]
    pub(crate) fn with_timings_and_open(
        paths: AppPaths,
        timings: Timings,
        open: fn(&Path, Duration) -> store::Opened,
    ) -> Self {
        Self::with_timings(paths, None, EventBus::new(16), timings).with_open(open)
    }

    /// 잠긴 파일을 다루는 시간을 정해 만든다(시험용).
    pub fn with_timings(
        paths: AppPaths,
        home: Option<PathBuf>,
        bus: EventBus,
        timings: Timings,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                file: paths.data.join(store::FILE_NAME),
                paths,
                home,
                timings,
                bus,
                db: Mutex::new(None),
                remote: std::sync::RwLock::new(None),
                bundle_adds: Mutex::new(HashMap::new()),
                open: store::open,
                root_policy: std::sync::RwLock::new(None),
            }),
        }
    }

    /// 묶음 판정이 다른 머신에 묻는 길을 넣는다(복제본이 모두 같은 것을 본다).
    pub fn set_remote_machines(&self, machines: Arc<dyn bundle::add::RemoteMachines>) {
        *self
            .inner
            .remote
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Some(machines);
    }

    /// 이 레지스트리가 도는 머신의 홈(만들 때 받은 것). 그 머신의 경로 `~` 를 펴는 데 쓴다([`path::expand_home`] 과 같은 규칙).
    pub(crate) fn home(&self) -> Option<&Path> {
        self.inner.home.as_deref()
    }

    /// 경계에서 받은 워크트리 인자를 키로 쓸 값 — 앞 `~` 를 **이 레지스트리가 도는 머신의** 홈으로 펼친다([`path::worktree_key`]).
    pub fn worktree_key(&self, top: &str) -> String {
        path::worktree_key_in(top, self.home())
    }

    /// 등록할 수 있는 루트를 좁힌다(복제본이 모두 같은 것을 본다). 모든 등록(`project.create` · 에이전트의 `project_register` ·
    /// 묶음 멤버 더하기 등)이 지나는 [`Self::create`] 가 심링크 · `..` 를 푼 실제 경로로 묻는다. 이미 등록된 프로젝트의 행은
    /// 건드리지 않지만, 루트 하나라도 판정을 지나지 못하는 프로젝트는 **숨긴다** — [`Self::list`] · [`Self::recent`] ·
    /// [`Self::get`] · [`Self::resolve`] 에 나오지 않아 열 수도 쓸 수도 없다(`roots` 를 좁힌 뒤 밖에 남은 프로젝트 — M7-04 리뷰 권고
    /// 5). 판정을 다시 넓히면 다시 보인다. 숨긴 것은 [`Self::hidden_by_root_policy`] 로 본다.
    pub fn set_root_policy(&self, policy: RootPolicy) {
        *self
            .inner
            .root_policy
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Some(policy);
    }

    /// 루트 판정([`Self::set_root_policy`])이 숨기는가. 판정이 없으면 숨기지 않는다. 저장한 루트를 지금 다시 푼 실제 경로로 묻는다
    /// (풀 수 없으면 저장한 그대로).
    fn hidden(&self, project: &Project) -> bool {
        let policy = self
            .inner
            .root_policy
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        policy.is_some_and(|policy| {
            project.roots.iter().any(|root| {
                let root = Path::new(root);
                let real = normalize(root).unwrap_or_else(|_| root.to_path_buf());
                policy(&real).is_err()
            })
        })
    }

    /// 루트 판정이 숨긴 프로젝트(Relay 가 시작할 때 경고로 남긴다).
    pub fn hidden_by_root_policy(&self) -> Result<Vec<Project>, RegistryError> {
        let projects = self.read(|conn| load(conn, None))?;
        Ok(projects.into_iter().filter(|p| self.hidden(p)).collect())
    }

    /// 그 묶음의 더하기 잠금.
    pub(crate) fn bundle_add_lock(&self, bundle_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self
            .inner
            .bundle_adds
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // 아무도 쥐지 않은 잠금은 치운다(묶음 id 가 쌓이지 않게).
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        locks.entry(bundle_id.to_owned()).or_default().clone()
    }

    pub(crate) fn remote_machines(&self) -> Option<Arc<dyn bundle::add::RemoteMachines>> {
        self.inner
            .remote
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn file(&self) -> &Path {
        &self.inner.file
    }

    /// 이 레지스트리를 연 앱 경로(`$STATE` 의 임시 파일 등 — 원격 머신의 Relay 는 `relay/` 뿌리다).
    pub fn paths(&self) -> &AppPaths {
        &self.inner.paths
    }

    /// 저장소 상태. 아직 열지 않았으면 연다.
    pub fn status(&self) -> StorageStatus {
        let mut guard = self.lock();
        Self::opened(&mut guard, &self.inner).status.clone()
    }

    /// 이름순(대소문자 무시), 같으면 만든 순.
    pub fn list(&self) -> Result<Vec<Project>, RegistryError> {
        // 숨김 판정은 디스크를 읽는다(루트 풀기) — DB 락 밖에서.
        let mut projects = self.read(|conn| load(conn, None))?;
        projects.retain(|p| !self.hidden(p));
        projects.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then(a.created_at.cmp(&b.created_at))
        });
        Ok(projects)
    }

    /// 연 적 있는 프로젝트를 최근에 연 것부터 `limit` 개.
    pub fn recent(&self, limit: usize) -> Result<Vec<Project>, RegistryError> {
        let mut projects: Vec<Project> = self
            .read(|conn| load(conn, None))?
            .into_iter()
            .filter(|p| p.opened_at.is_some() && !self.hidden(p))
            .collect();
        projects.sort_by_key(|p| std::cmp::Reverse(p.opened_at));
        projects.truncate(limit);
        Ok(projects)
    }

    pub fn get(&self, id: &str) -> Result<Project, RegistryError> {
        let project = self.read(|conn| load_one(conn, id))?;
        if self.hidden(&project) {
            return Err(RegistryError::NotFound(id.to_owned()));
        }
        Ok(project)
    }

    /// 프로젝트 요약([`info`]). 루트 폴더를 읽으므로 레지스트리 잠금을 놓고 본다.
    pub fn info(&self, id: &str) -> Result<info::ProjectInfo, RegistryError> {
        let project = self.get(id)?;
        Ok(info::info(project, &self.inner.paths))
    }

    pub fn create(&self, new: NewProject) -> Result<Project, RegistryError> {
        let root = existing_dir(&new.root)?;
        let policy = self
            .inner
            .root_policy
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(policy) = policy {
            policy(&root).map_err(|refusal| RegistryError::OutsideRoots {
                path: root.clone(),
                refusal,
            })?;
        }
        let root_text = utf8(&root)?.to_owned();
        let name = match new.name.as_deref().map(str::trim) {
            Some(name) if !name.is_empty() => name.to_owned(),
            Some(_) => return Err(RegistryError::InvalidName),
            None => root
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| root_text.clone()),
        };
        let paths = self.inner.paths.clone();
        let project = self.write(|tx| {
            if let Some(project_id) = root_owner(tx, &root_text)? {
                return Err(RegistryError::RootTaken { root, project_id });
            }
            // 레지스트리에 없어도 개인 전용 폴더가 디스크에 남아 있으면(지운 프로젝트의 것 등) 쓰지 않는다 — 남의 설정을 물려받는다.
            let mut db_error = None;
            let slug = slug::unique(&name, |candidate| {
                let in_db = tx
                    .query_row(
                        "SELECT 1 FROM projects WHERE slug = ?1",
                        [candidate],
                        |_| Ok(()),
                    )
                    .optional();
                match in_db {
                    Ok(found) => found.is_some() || paths.personal_project_dir(candidate).exists(),
                    Err(e) => {
                        db_error.get_or_insert(e);
                        false
                    }
                }
            });
            if let Some(e) = db_error {
                return Err(e.into());
            }
            let id: String =
                tx.query_row("SELECT lower(hex(randomblob(8)))", [], |row| row.get(0))?;
            tx.execute(
                "INSERT INTO projects (id, name, host, favorite, config_mode, slug, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id,
                    name,
                    LOCAL_HOST,
                    new.favorite,
                    new.config_mode.as_str(),
                    slug,
                    now_ms()
                ],
            )?;
            tx.execute(
                "INSERT INTO project_roots (project_id, position, path) VALUES (?1, 0, ?2)",
                params![id, root_text],
            )?;
            set_tags(tx, &id, &new.tags)?;
            load_one(tx, &id)
        })?;
        self.publish(ChangeKind::Created, &project.id);
        Ok(project)
    }

    pub fn update(&self, id: &str, patch: ProjectPatch) -> Result<Project, RegistryError> {
        let project = self.write(|tx| {
            load_one(tx, id)?;
            if let Some(name) = &patch.name {
                let name = name.trim();
                if name.is_empty() {
                    return Err(RegistryError::InvalidName);
                }
                tx.execute(
                    "UPDATE projects SET name = ?2 WHERE id = ?1",
                    params![id, name],
                )?;
            }
            if let Some(favorite) = patch.favorite {
                tx.execute(
                    "UPDATE projects SET favorite = ?2 WHERE id = ?1",
                    params![id, favorite],
                )?;
            }
            if let Some(mode) = patch.config_mode {
                tx.execute(
                    "UPDATE projects SET config_mode = ?2 WHERE id = ?1",
                    params![id, mode.as_str()],
                )?;
            }
            if let Some(tags) = &patch.tags {
                tx.execute("DELETE FROM project_tags WHERE project_id = ?1", [id])?;
                set_tags(tx, id, tags)?;
            }
            load_one(tx, id)
        })?;
        self.publish(ChangeKind::Updated, id);
        Ok(project)
    }

    /// 레지스트리에서만 지운다. 프로젝트 폴더 · `.pitwall/` · 개인 전용 설정 폴더는 그대로 둔다.
    pub fn delete(&self, id: &str) -> Result<(), RegistryError> {
        self.write(|tx| {
            let removed = tx.execute("DELETE FROM projects WHERE id = ?1", [id])?;
            if removed == 0 {
                return Err(RegistryError::NotFound(id.to_owned()));
            }
            // 묶음의 로컬 멤버였으면 묶음에서도 뺀다(멤버 행에는 외래 키가 없다 — 머신마다 레지스트리가 따로다).
            bundle::forget_local_project(tx, id)
        })?;
        self.publish(ChangeKind::Deleted, id);
        Ok(())
    }

    /// 「열었음」을 기록한다(최근 목록). 시각은 앞서 기록한 어느 것보다도 크게 잡아 같은 밀리초에 연 두 프로젝트의 순서도 남긴다.
    pub fn mark_opened(&self, id: &str) -> Result<Project, RegistryError> {
        let project = self.write(|tx| {
            let at = next_opened_at(tx)?;
            let changed = tx.execute(
                "UPDATE projects SET opened_at = ?2 WHERE id = ?1",
                params![id, at],
            )?;
            if changed == 0 {
                return Err(RegistryError::NotFound(id.to_owned()));
            }
            load_one(tx, id)
        })?;
        self.publish(ChangeKind::Opened, id);
        Ok(project)
    }

    /// `path` 를 포함하는 프로젝트(규칙은 [`resolve`]). 없으면 `None` — 그때 앱은 [`Self::candidates`] 를 보여 준다.
    pub fn resolve(&self, path: &Path) -> Result<Option<Resolution>, RegistryError> {
        let path = absolute(path)?;
        // 디스크를 읽는 워크트리 판정은 DB 락 밖에서 한다.
        let projects: Vec<Project> = self
            .read(|conn| load(conn, None))?
            .into_iter()
            .filter(|p| p.host == LOCAL_HOST && !self.hidden(p))
            .collect();
        let roots: Vec<(usize, PathBuf)> = projects
            .iter()
            .enumerate()
            .flat_map(|(i, p)| p.roots.iter().map(move |r| (i, PathBuf::from(r))))
            .collect();
        let entries: Vec<resolve::RootEntry<'_, Project>> = roots
            .iter()
            .map(|(i, root)| resolve::RootEntry {
                project: &projects[*i],
                root,
            })
            .collect();
        Ok(resolve::resolve(&path, &entries).map(|m| Resolution {
            project: m.project.clone(),
            root: m.root.display().to_string(),
            path: path.display().to_string(),
            worktree: m.worktree.map(|w| ActiveWorktree {
                top: w.top.display().to_string(),
                root: w.root.display().to_string(),
            }),
        }))
    }

    /// `path` 의 루트 후보. 순서 규칙은 [`candidates`].
    pub fn candidates(&self, path: &Path) -> Result<Vec<RootCandidate>, RegistryError> {
        let path = absolute(path)?;
        let home = self.inner.home.as_deref().and_then(|h| normalize(h).ok());
        Ok(candidates::candidates(&path, home.as_deref())
            .into_iter()
            .map(|c| RootCandidate {
                path: c.path.display().to_string(),
                worktree_main: c.worktree_main,
                vcs: c.vcs,
                build_files: c.build_files,
            })
            .collect())
    }

    /// 저장소 연결을 닫는다. 마지막 연결이면 SQLite 가 닫으며 WAL 을 파일에 옮기고 `-wal` · `-shm` 을 지운다. `Registry` 의 복제본이
    /// 어디에 남아 있든 닫히므로, `Drop` 이 돌지 않는 종료(`std::process::exit`)가 사이드카를 남기지 않게 하려면 종료 직전에 부른다.
    /// 이후 호출이 오면 파일을 다시 연다.
    pub fn close(&self) {
        *self.lock() = None;
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<store::Opened>> {
        self.inner.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 열린 저장소. 잠김으로 메모리에 떨어져 있었으면 [`Timings::retry_interval`] 이 지난 뒤 파일을 다시 열어 본다 — 메모리 DB 는
    /// 쓰기를 받지 않으므로 갈아타도 잃는 것이 없다. 잠김이 이어지는 동안의 비용은 간격마다 한 번 [`Timings::retry_busy`] 다.
    fn opened<'g>(slot: &'g mut Option<store::Opened>, inner: &Inner) -> &'g mut store::Opened {
        let t = inner.timings;
        match slot {
            None => *slot = Some((inner.open)(&inner.file, t.busy)),
            Some(opened)
                if opened
                    .locked_at
                    .is_some_and(|at| at.elapsed() >= t.retry_interval) =>
            {
                let fresh = (inner.open)(&inner.file, t.retry_busy);
                // 짧은 대기는 다시 여는 동안만이다. 열린 연결의 쓰기는 다른 프로세스를 처음과 같이 기다린다.
                let _ = fresh.conn.busy_timeout(t.busy);
                *slot = Some(fresh);
            }
            Some(_) => {}
        }
        slot.as_mut().expect("방금 채웠다")
    }

    fn read<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, RegistryError>,
    ) -> Result<T, RegistryError> {
        let mut guard = self.lock();
        f(&Self::opened(&mut guard, &self.inner).conn)
    }

    /// 쓸 수 없는 상태면 [`RegistryError::Unavailable`]. 쓰기 전에 다른 행을 찾는 메서드가 먼저 부른다 — `memory` 의 빈 목록에서
    /// 「없는 프로젝트」 로 거절되면 UI 가 저장소 배너를 갱신하지 못한다.
    fn ensure_writable(&self) -> Result<(), RegistryError> {
        let mut guard = self.lock();
        match Self::opened(&mut guard, &self.inner)
            .status
            .unwritable_reason()
        {
            Some(reason) => Err(RegistryError::Unavailable(reason.to_owned())),
            None => Ok(()),
        }
    }

    fn write<T>(
        &self,
        f: impl FnOnce(&Transaction<'_>) -> Result<T, RegistryError>,
    ) -> Result<T, RegistryError> {
        let mut guard = self.lock();
        let opened = Self::opened(&mut guard, &self.inner);
        if let Some(reason) = opened.status.unwritable_reason() {
            return Err(RegistryError::Unavailable(reason.to_owned()));
        }
        // IMMEDIATE: 읽은 뒤 쓰기로 올라가는 deferred 트랜잭션은 다른 프로세스와 겹치면 기다리지 않고 바로 실패한다([`store`] 머리 주석).
        let tx = opened
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        // 열린 뒤 다른 연결이 파일을 WAL 로 바꿨으면 이 쓰기가 그것을 알아챘다. 다음 쓰기부터 커밋마다 동기화하지 않는다.
        store::match_sync_to_journal(&opened.conn);
        Ok(out)
    }

    fn publish(&self, kind: ChangeKind, id: &str) {
        let payload = ProjectChanged {
            kind,
            project_id: id.to_owned(),
        };
        // 구독자가 없어도 실패가 아니다. 직렬화는 위 타입이라 실패하지 않는다.
        let _ = self.inner.bus.publish(Scope::Host, TOPIC_CHANGED, &payload);
    }
}

/// 「열었음」 에 적을 시각: 지금, 단 프로젝트 · 묶음 행에 앞서 적은 어느 것보다도 크게(같은 밀리초에 연 두 줄의 순서도 남긴다 —
/// 웰컴의 줄은 두 표의 시각을 함께 견준다, `bundle::Registry::mark_bundle_opened`).
pub(crate) fn next_opened_at(tx: &Transaction<'_>) -> Result<i64, RegistryError> {
    let latest: Option<i64> = tx.query_row(
        "SELECT max(at) FROM (SELECT max(opened_at) AS at FROM projects
                              UNION ALL SELECT max(opened_at) FROM bundles)",
        [],
        |row| row.get(0),
    )?;
    Ok(latest.map_or(now_ms(), |latest| now_ms().max(latest + 1)))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn absolute(path: &Path) -> Result<PathBuf, RegistryError> {
    normalize(path).map_err(|PathRejected::Relative| RegistryError::InvalidPath {
        path: path.to_path_buf(),
        reason: "path must be absolute".into(),
    })
}

pub(crate) fn existing_dir(path: &Path) -> Result<PathBuf, RegistryError> {
    let root = absolute(path)?;
    if !fs::metadata(&root).is_ok_and(|m| m.is_dir()) {
        return Err(RegistryError::InvalidPath {
            path: path.to_path_buf(),
            reason: "project root must be an existing directory".into(),
        });
    }
    Ok(root)
}

fn utf8(path: &Path) -> Result<&str, RegistryError> {
    path.to_str().ok_or_else(|| RegistryError::InvalidPath {
        path: path.to_path_buf(),
        reason: "path is not valid UTF-8".into(),
    })
}

fn root_owner(conn: &Connection, root: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT project_id FROM project_roots WHERE path = ?1",
        [root],
        |row| row.get(0),
    )
    .optional()
}

fn set_tags(conn: &Connection, id: &str, tags: &[String]) -> rusqlite::Result<()> {
    for tag in tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        conn.execute(
            "INSERT OR IGNORE INTO project_tags (project_id, tag) VALUES (?1, ?2)",
            params![id, tag],
        )?;
    }
    Ok(())
}

fn load_one(conn: &Connection, id: &str) -> Result<Project, RegistryError> {
    load(conn, Some(id))?
        .pop()
        .ok_or_else(|| RegistryError::NotFound(id.to_owned()))
}

/// `only` 가 있으면 그 프로젝트만.
fn load(conn: &Connection, only: Option<&str>) -> Result<Vec<Project>, RegistryError> {
    let mut stmt = conn.prepare(store::SELECT_PROJECTS)?;
    let mut projects: Vec<Project> = stmt
        .query_map([only], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                host: row.get(2)?,
                favorite: row.get(3)?,
                config_mode: ConfigMode::parse(&row.get::<_, String>(4)?)?,
                slug: row.get(5)?,
                created_at: row.get(6)?,
                opened_at: row.get(7)?,
                roots: Vec::new(),
                tags: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let index: HashMap<String, usize> = projects
        .iter()
        .enumerate()
        .map(|(i, p)| (p.id.clone(), i))
        .collect();
    let mut roots = conn.prepare(store::SELECT_ROOTS)?;
    for row in roots.query_map([only], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)))? {
        let (id, path) = row?;
        if let Some(&i) = index.get(&id) {
            projects[i].roots.push(path);
        }
    }
    let mut tags = conn.prepare(store::SELECT_TAGS)?;
    for row in tags.query_map([only], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)))? {
        let (id, tag) = row?;
        if let Some(&i) = index.get(&id) {
            projects[i].tags.push(tag);
        }
    }
    // 루트가 없는 행은 스키마상 생기지 않지만, 생기면 `Project::root` 가 패닉하므로 목록에서 뺀다.
    projects.retain(|p| !p.roots.is_empty());
    Ok(projects)
}

#[cfg(test)]
mod tests;
