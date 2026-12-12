//! 기기 간 설정 동기화(D89 — 19-v1-plan V1-28 · V1-29, 판정 Q6 ② git 저장소 · Q7 ① 키 단위 3방향 병합).
//!
//! - [`targets`]: 무엇을 싣는가(대상 표 — V1-28).
//! - [`merge`]: 키 단위 3방향 병합 · 동기화하지 않는 키 거르기.
//! - [`repo`]: 동기화 저장소 `$DATA/sync/repo/`(맨 저장소, 시스템 git).
//! - [`engine`]: 한 번의 동기화(받기 → 병합 → 쓰기 → 커밋 · 보내기).
//! - RPC `sync.status` · `sync.configure` · `sync.run` — **설정 창 전용**([`caller_may_sync`]): 에이전트(MCP 세션) · 프로젝트 창 ·
//!   단일 파일 창 · 창 없는 연결(링크 포함)은 거절한다. 저장소 주소는 사람이 설정 창에서만 정한다 — 설정 키 표에 없으므로
//!   `config.set` · `settings_set` 으로도 쓸 수 없다. Relay 의 Host 에는 등록하지 않는다(`pw_host`).
//! - 언제: 사람이 누를 때(`sync.run`)와 앱 시작 때(켰을 때만 — [`SettingsSync::run_at_startup`], 실패해도 시작을 막지 않는다). 파일 감시로
//!   보내지 않는다(Q7).
//! - 설정(주소 · 켜기 · 개인 전용 프로젝트 싣기)과 마지막 동기화 커밋 · 마지막 결과는 `$DATA/sync/state.json` 이다 — 기기의
//!   것이라 `$CONFIG` 에 두지 않는다(동기화되지 않고, dotfiles 에도 들지 않는다).

pub mod engine;
pub mod merge;
pub mod repo;
pub mod review;
pub mod targets;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use pw_core::config::{AppPaths, ConfigStore};
use pw_rpc::{ConnectionScope, JsNumber, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

pub use repo::GitSource;
pub use review::SyncReviewItem;

/// `$DATA` 아래 동기화 폴더.
pub const SYNC_DIR: &str = "sync";
/// 동기화 저장소 폴더(`$DATA/sync/repo/`).
pub const REPO_DIR: &str = "repo";
/// 설정 · 기준 · 마지막 결과(`$DATA/sync/state.json`).
pub const STATE_FILE: &str = "state.json";

/// 동기화 한 번의 결과.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SyncOutcome {
    /// 맞췄다(바뀐 것이 없었을 수도 있다).
    Synced,
    /// 같은 키가 양쪽에서 다르게 바뀌어 멈췄다 — 아무 파일도 쓰지 않았고 보내지도 않았다.
    Conflicts,
    /// 실패했다(`error`).
    Failed,
}

/// 실패의 까닭.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SyncFailReason {
    /// 저장소 주소가 없거나 꺼져 있다.
    NotConfigured,
    /// 저장소 주소가 허용 목록(https · ssh · scp 꼴)에 없다 — 설정 창에서 다시 정한다. git 설정의 주소 바꾸기
    /// (`insteadOf`)로 허용 목록 밖이 된 것도 이것이다.
    InvalidAddress,
    /// 동기화 저장소(`$DATA/sync/repo/`)의 git 설정에 Pitwall 이 두지 않은 키가 있다 — 그 폴더를 지우고 다시 한다.
    UnexpectedGitConfig,
    /// 다른 동기화가 도는 중이다.
    Busy,
    /// git 을 부르지 못했거나 git 이 실패했다(인증 · 네트워크 포함 — 원문은 `message`).
    Git,
    /// 받은 저장소에 링크 · 서브모듈 · 이상한 경로가 있다. 아무것도 하지 않았다.
    UnsafeRepository,
    /// 받은 저장소가 상한보다 크다. 아무것도 하지 않았다.
    TooLarge,
    /// 이 기기나 저장소의 파일이 TOML · UTF-8 이 아니다 — 쓰지 않았다.
    InvalidFile,
    /// 동기화 중에 이 기기의 파일이 바뀌었다.
    FileChanged,
    /// 보내는 사이 다른 기기가 먼저 보냈다 — 다시 동기화한다.
    RemoteMoved,
    /// 이 기기와 저장소가 둘 다 설정을 담고 있는데 함께 동기화한 적이 없다(첫 켜기 · 저장소를 바꾼 뒤) — 사람이
    /// [`SyncFirstSync`] 를 골라 다시 부른다. 아무것도 쓰지 않았고 보내지도 않았다.
    FirstSyncChoice,
    Io,
    Cancelled,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncFailure {
    pub reason: SyncFailReason,
    /// 사람에게 보일 원문(영어 · git 의 stderr).
    pub message: String,
}

/// 같은 키가 양쪽에서 다르게 바뀌었다. 값은 TOML 글이고 없으면 `null`. 동기화하지 않는 키(비밀 · 기기 고유)는 병합에 들지 않으므로
/// 여기 나오지 않는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflict {
    /// `$CONFIG` 기준 경로(`settings.toml`).
    pub file: String,
    /// 점 키(`editor.font_size`).
    pub key: String,
    /// 이 기기 값.
    pub local: Option<String>,
    /// 다른 기기(저장소) 값.
    pub remote: Option<String>,
    /// 마지막 동기화 때 값.
    pub base: Option<String>,
}

/// 받은 파일에 있어 무시한 키(동기화하지 않는 키 — 다른 기기의 옛 앱이 실었을 때).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncIgnoredKey {
    pub file: String,
    pub key: String,
}

/// `sync.run` 의 결과(마지막 결과로 `sync.status` 에도 실린다).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub outcome: SyncOutcome,
    /// 끝난 때(유닉스 밀리초).
    #[specta(type = JsNumber)]
    #[serde(default)]
    pub at: u64,
    /// 이 기기에서 쓰거나 지운 파일(`$CONFIG` 기준).
    #[serde(default)]
    pub written: Vec<String>,
    /// 저장소로 보냈다.
    #[serde(default)]
    pub pushed: bool,
    /// 지금 저장소 커밋(맞췄을 때).
    #[serde(default)]
    pub commit: Option<String>,
    #[serde(default)]
    pub conflicts: Vec<SyncConflict>,
    #[serde(default)]
    pub ignored: Vec<SyncIgnoredKey>,
    #[serde(default)]
    pub error: Option<SyncFailure>,
    /// 동기화 뒤의 검토 대기(받은 바뀜 가운데 실행 · 접속 · 승인을 정해 쓰지 않고 둔 것 — `sync.review.*`).
    #[serde(default)]
    pub review: Vec<SyncReviewItem>,
    /// 이 기기에 쓰면서 빠진 이 기기의 비밀 이름 잎 수(받은 배열 안 표에 옮기지 못한 것 — 값 · 이름은 싣지 않는다).
    #[specta(type = JsNumber)]
    #[serde(default)]
    pub secrets_dropped: u32,
}

impl SyncReport {
    fn empty() -> Self {
        Self {
            outcome: SyncOutcome::Synced,
            at: 0,
            written: Vec::new(),
            pushed: false,
            commit: None,
            conflicts: Vec::new(),
            ignored: Vec::new(),
            error: None,
            review: Vec::new(),
            secrets_dropped: 0,
        }
    }

    fn failed(error: SyncFailure) -> Self {
        Self {
            outcome: SyncOutcome::Failed,
            error: Some(error),
            ..Self::empty()
        }
    }
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// 저장소 주소. 없으면 정하지 않았다.
    pub repo: Option<String>,
    pub enabled: bool,
    /// 개인 전용 프로젝트 설정(`projects/<slug>/`)을 싣는가.
    pub include_projects: bool,
    /// 마지막 동기화 커밋(3방향 병합의 기준).
    pub last_synced_commit: Option<String>,
    pub last: Option<SyncReport>,
    /// 지금 도는 중.
    pub running: bool,
    /// 검토 대기의 수.
    #[specta(type = JsNumber)]
    pub review_pending: u32,
    /// 이 기기의 이름(보내는 커밋에 실린다).
    pub device: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncConfigureParams {
    /// 저장소 주소(SSH · https — 암호를 넣은 주소는 받지 않는다). `null` 이면 지운다(끄기도 한다). 주소를 바꾸면 기준을 버린다.
    #[serde(default)]
    pub repo: Option<String>,
    pub enabled: bool,
    /// 없으면 그대로.
    #[serde(default)]
    pub include_projects: Option<bool>,
}

/// 충돌 키에서 고른 쪽.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SyncPick {
    /// 이 기기 값.
    Local,
    /// 다른 기기(저장소) 값.
    Remote,
    /// 마지막 동기화 때 값.
    Base,
}

/// 충돌 하나를 사람이 고른 것. `local` · `remote` · `base` 는 사람이 본 값(`SyncConflict` 그대로)이다 — 그 사이 어느 쪽이든
/// 바뀌었으면 고르기를 쓰지 않고 다시 충돌로 보인다(본 적 없는 값을 쓰지 않는다).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncResolution {
    pub file: String,
    pub key: String,
    pub pick: SyncPick,
    pub local: Option<String>,
    pub remote: Option<String>,
    pub base: Option<String>,
}

/// 첫 동기화(이 기기와 저장소가 둘 다 설정을 담고 함께 동기화한 적이 없을 때)를 어떻게 시작하는가.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SyncFirstSync {
    /// 이 기기 것으로 저장소를 덮는다(저장소의 다른 값 · 이 기기에 없는 파일은 지워 보낸다).
    OverwriteRepository,
    /// 저장소 것을 받는다(이 기기의 다른 값 · 저장소에 없는 파일은 지운다 — 받을 때 검토인 키 · 파일은 검토 대기로 간다).
    TakeRepository,
    /// 키 단위로 합친다(기준 없이 — 양쪽이 다른 키는 충돌).
    Merge,
}

/// `sync.run` 의 입력. 둘 다 없으면 보통 동기화다.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncRunParams {
    /// 앞 동기화가 멈춘 충돌에서 사람이 고른 값. 고른 키는 그 값을 양쪽에 두고, 나머지 키는 보통대로 합친다.
    #[serde(default)]
    pub resolutions: Vec<SyncResolution>,
    /// 첫 동기화의 갈래([`SyncFailReason::FirstSyncChoice`] 뒤에). 함께 동기화한 적이 있으면 무시한다. 함께 동기화한 적이 없고 이것이
    /// 없는데 `resolutions` 가 있으면 「합치기」 다(기준 없는 충돌은 합치기에서만 난다).
    #[serde(default)]
    pub first: Option<SyncFirstSync>,
}

rpc_method! {
    /// 설정 동기화의 설정 · 마지막 결과. 설정 창만 부른다.
    pub SyncStatusMethod: "sync.status" {
        params: (),
        result: SyncStatus,
        tier: Read,
        roles: [Owner],
    }

    /// 저장소 주소 · 켜기 · 개인 전용 프로젝트 싣기를 정한다. 설정 창만 부른다(에이전트 · 프로젝트 창 · 링크는 거절).
    pub SyncConfigure: "sync.configure" {
        params: SyncConfigureParams,
        result: SyncStatus,
        tier: Write,
        roles: [Owner],
    }

    /// 지금 동기화한다(받기 → 키 단위 3방향 병합 → 쓰기 → 커밋 · 보내기). 같은 키가 양쪽에서 다르게 바뀌었으면 아무 파일도
    /// 쓰지 않고 `conflicts` 로 끝난다 — 사람이 고른 값을 `resolutions` 로 실어 다시 부르면 그 키는 고른 값으로 맞춘다. 이 기기와
    /// 저장소가 함께 동기화한 적 없이 둘 다 설정을 담고 있으면 `firstSyncChoice` 로 멈춘다 — `first` 를 골라 다시 부른다. 실패도
    /// 결과(`outcome: failed`)로 돌려준다. 설정 창만 부른다.
    pub SyncRun: "sync.run" {
        params: SyncRunParams,
        result: SyncReport,
        tier: Write,
        roles: [Owner],
    }

    /// 검토 대기 목록(키 · 이 기기 값 · 받은 값 · 보낸 기기 · 때 — 값은 글로만). 설정 창만 부른다.
    pub SyncReviewList: "sync.review.list" {
        params: (),
        result: Vec<SyncReviewItem>,
        tier: Read,
        roles: [Owner],
    }

    /// 검토 대기를 받는다(받은 값을 이 기기 파일에 쓴다). `ids` 가 없으면 전부. 설정 창만 부른다.
    pub SyncReviewAccept: "sync.review.accept" {
        params: SyncReviewParams,
        result: SyncReviewResult,
        tier: Write,
        roles: [Owner],
    }

    /// 검토 대기를 버린다(이 기기 값을 두고, 다음 동기화가 이 기기 값을 보낸다). `ids` 가 없으면 전부. 설정 창만 부른다.
    pub SyncReviewDiscard: "sync.review.discard" {
        params: SyncReviewParams,
        result: SyncReviewResult,
        tier: Write,
        roles: [Owner],
    }
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncReviewParams {
    /// 고른 검토 대기(`SyncReviewItem::id`). 없으면 전부.
    #[serde(default)]
    pub ids: Option<Vec<String>>,
}

/// 하나를 받지 못한 까닭.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncReviewFailure {
    pub id: String,
    pub message: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncReviewResult {
    /// 받았거나 버린 것.
    pub done: Vec<String>,
    /// 하지 못한 것(이 기기 값이 그 사이 바뀌었다 · 없는 id).
    pub failed: Vec<SyncReviewFailure>,
    /// 남은 검토 대기.
    pub remaining: Vec<SyncReviewItem>,
    /// 받으면서 빠진 이 기기의 비밀 이름 잎 수(받은 배열 안 표에 옮기지 못한 것 — 값 · 이름은 싣지 않는다).
    #[specta(type = JsNumber)]
    pub secrets_dropped: u32,
}

/// 디스크의 상태(`state.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    #[serde(default)]
    repo: Option<String>,
    #[serde(default)]
    enabled: bool,
    #[serde(default = "yes")]
    include_projects: bool,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    last: Option<SyncReport>,
    /// 이 기기의 이름(처음 쓸 때 정한다).
    #[serde(default)]
    device: Option<String>,
}

fn yes() -> bool {
    true
}

impl Default for State {
    fn default() -> Self {
        Self {
            repo: None,
            enabled: false,
            include_projects: true,
            base: None,
            last: None,
            device: None,
        }
    }
}

/// 이 기기의 이름: 호스트 이름(`hostname`), 읽지 못하면 `this machine`.
fn device_name() -> String {
    std::process::Command::new("hostname")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "this machine".to_owned())
}

/// [`SettingsSync`] 를 붙일 때 주는 것.
pub struct SyncHost {
    pub paths: AppPaths,
    pub git: GitSource,
    /// 이 기기 파일을 쓴 뒤 다시 읽을 전역 설정(없으면 파일 감시에 맡긴다).
    pub global: Option<ConfigStore>,
    /// 로컬 경로 · `file://` 저장소를 받는가. **시험만 참이다** — 앱은 https · ssh · scp 꼴만 받는다(`repo::check_url`).
    pub allow_local_repos: bool,
}

struct Attached {
    host: SyncHost,
    limits: engine::Limits,
    /// 시험: 병합 뒤 · 쓰기 전에 부른다(그 사이 파일을 바꾸는 사람을 흉내 낸다).
    before_write: Option<engine::Hook>,
}

/// 설정 동기화 서비스. 복제하면 같은 것을 본다.
#[derive(Clone, Default)]
pub struct SettingsSync {
    inner: Arc<Inner>,
}

#[derive(Default)]
struct Inner {
    host: OnceLock<Attached>,
    /// 한 번에 하나만 돈다.
    running: tokio::sync::Mutex<()>,
    /// `state.json` 읽고 쓰기.
    state: Mutex<()>,
}

impl SettingsSync {
    pub fn new() -> Self {
        Self::default()
    }

    /// 두 번째부터는 무시한다.
    pub fn attach(&self, host: SyncHost) {
        self.attach_with_limits(host, engine::Limits::default());
    }

    /// 시험이 상한을 바꿔 붙인다.
    pub fn attach_with_limits(&self, host: SyncHost, limits: engine::Limits) {
        let _ = self.inner.host.set(Attached {
            host,
            limits,
            before_write: None,
        });
    }

    /// 시험: 병합 뒤 · 쓰기 전에 `hook` 을 부르게 붙인다.
    #[cfg(test)]
    fn attach_with_hook(&self, host: SyncHost, hook: engine::Hook) {
        let _ = self.inner.host.set(Attached {
            host,
            limits: engine::Limits::default(),
            before_write: Some(hook),
        });
    }

    fn attached(&self) -> Result<&Attached, RpcError> {
        self.inner
            .host
            .get()
            .ok_or_else(|| RpcError::internal("settings sync is not attached to a host"))
    }

    fn sync_dir(paths: &AppPaths) -> PathBuf {
        paths.data.join(SYNC_DIR)
    }

    fn load(&self, paths: &AppPaths) -> State {
        let path = Self::sync_dir(paths).join(STATE_FILE);
        match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
                let e = review::json_error(&e);
                tracing::warn!(target: "pw_sync", %e, path = %path.display(), "cannot read the sync state; starting over");
                State::default()
            }),
            Err(_) => State::default(),
        }
    }

    fn save(&self, paths: &AppPaths, state: &State) -> Result<(), String> {
        let dir = Self::sync_dir(paths);
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let path = dir.join(STATE_FILE);
        let tmp = dir.join(format!(".{STATE_FILE}.{}.tmp", std::process::id()));
        let bytes = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("{}: {e}", path.display()))
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, ()> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// `sync.status`.
    pub fn status(&self) -> Result<SyncStatus, RpcError> {
        let attached = self.attached()?;
        let state = {
            let _guard = self.lock_state();
            self.load(&attached.host.paths)
        };
        Ok(self.status_of(state))
    }

    fn status_of(&self, state: State) -> SyncStatus {
        let review_pending = self
            .attached()
            .ok()
            .and_then(|a| review::load(&Self::sync_dir(&a.host.paths)).ok())
            .map_or(0, |p| review::visible(&p).count());
        SyncStatus {
            review_pending: u32::try_from(review_pending).unwrap_or(u32::MAX),
            device: state.device.clone().unwrap_or_default(),
            repo: state.repo,
            enabled: state.enabled,
            include_projects: state.include_projects,
            last_synced_commit: state.base,
            last: state.last,
            running: self.inner.running.try_lock().is_err(),
        }
    }

    /// `sync.configure`.
    pub fn configure(&self, params: SyncConfigureParams) -> Result<SyncStatus, RpcError> {
        let attached = self.attached()?;
        if let Some(url) = &params.repo {
            repo::check_url(url, attached.host.allow_local_repos)
                .map_err(RpcError::invalid_params)?;
        }
        if params.enabled && params.repo.is_none() {
            return Err(RpcError::invalid_params(
                "settings sync needs a repository address to be turned on",
            ));
        }
        let paths = &attached.host.paths;
        let state = {
            let _guard = self.lock_state();
            let mut state = self.load(paths);
            if state.repo != params.repo {
                // 다른 저장소다 — 지난 기준은 그 저장소의 커밋이 아니다.
                state.base = None;
                state.last = None;
                // 검토 대기도 그 저장소의 것이다.
                if let Err(e) = review::save(&Self::sync_dir(paths), &[]) {
                    tracing::warn!(target: "pw_sync", %e, "cannot clear the settings waiting for review");
                }
            }
            state.repo = params.repo;
            state.enabled = params.enabled;
            if let Some(include) = params.include_projects {
                state.include_projects = include;
            }
            self.save(paths, &state).map_err(RpcError::internal)?;
            state
        };
        Ok(self.status_of(state))
    }

    /// 보통 동기화(고르기 없이 — 앱 시작 동기화).
    pub async fn run(&self, cancel: CancellationToken) -> Result<SyncReport, RpcError> {
        self.run_with(SyncRunParams::default(), cancel).await
    }

    /// `sync.run` — 사람이 누른 동기화. 꺼져 있으면 하지 않는다.
    pub async fn run_with(
        &self,
        params: SyncRunParams,
        cancel: CancellationToken,
    ) -> Result<SyncReport, RpcError> {
        let attached = self.attached()?;
        let Ok(_running) = self.inner.running.try_lock() else {
            return Ok(stamp(SyncReport::failed(engine_failure(
                SyncFailReason::Busy,
                "settings sync is already running",
            ))));
        };
        let paths = &attached.host.paths;
        let state = {
            let _guard = self.lock_state();
            let mut state = self.load(paths);
            if state.device.is_none() {
                state.device = Some(device_name());
                if let Err(e) = self.save(paths, &state) {
                    tracing::warn!(target: "pw_sync", %e, "cannot save the sync state");
                }
            }
            state
        };
        let held = match review::load(&Self::sync_dir(paths)) {
            Ok(held) => held,
            Err(message) => {
                return Ok(stamp(SyncReport::failed(SyncFailure {
                    reason: SyncFailReason::InvalidFile,
                    message,
                })));
            }
        };
        let device = state.device.clone().unwrap_or_default();
        let (Some(url), true) = (state.repo.clone(), state.enabled) else {
            return Ok(stamp(SyncReport::failed(engine_failure(
                SyncFailReason::NotConfigured,
                "settings sync is off or has no repository address",
            ))));
        };
        // `state.json` 은 `$DATA` 의 파일이다 — 설정 창 밖에서 바뀌었을 수 있으니 돌 때마다 주소를 다시 판정한다(리뷰 R3).
        if let Err(why) = repo::check_url(&url, attached.host.allow_local_repos) {
            return Ok(stamp(SyncReport::failed(engine_failure(
                SyncFailReason::InvalidAddress,
                why,
            ))));
        }
        let repo = repo::Repo::new(
            Self::sync_dir(paths).join(REPO_DIR),
            attached.host.git.clone(),
            cancel,
            attached.host.allow_local_repos,
        );
        let finished = engine::run(engine::Run {
            paths,
            repo: &repo,
            url: &url,
            options: targets::TargetOptions {
                projects: state.include_projects,
            },
            base: state.base.as_deref(),
            limits: attached.limits,
            before_write: attached.before_write.as_ref(),
            held: &held,
            device: &device,
            resolutions: &params.resolutions,
            first: params.first,
        })
        .await;
        let mut report = stamp(finished.report);
        report.review = finished
            .held
            .as_ref()
            .unwrap_or(&held)
            .iter()
            .filter(|p| !p.rejected)
            .map(|p| review_item(paths, p))
            .collect();
        {
            let _guard = self.lock_state();
            let mut now = self.load(paths);
            // 도는 사이 주소를 바꿨으면 그 저장소의 기준을 남기지 않는다.
            if now.repo.as_deref() == Some(url.as_str()) {
                if let Some(base) = finished.base {
                    now.base = Some(base);
                }
                if let Some(new_held) = &finished.held
                    && let Err(e) = review::save(&Self::sync_dir(paths), new_held)
                {
                    tracing::warn!(target: "pw_sync", %e, "cannot save the settings waiting for review");
                }
                now.last = Some(report.clone());
                if let Err(e) = self.save(paths, &now) {
                    tracing::warn!(target: "pw_sync", %e, "cannot save the sync state");
                }
            }
        }
        if finished.wrote
            && let Some(global) = attached.host.global.clone()
        {
            // 다시 읽기가 실패해도(사람이 깨뜨린 다른 파일) 동기화는 끝났다 — 저장소가 그 실패를 알린다.
            let _ = tokio::task::spawn_blocking(move || global.reload()).await;
        }
        Ok(report)
    }

    /// `sync.review.list`.
    pub fn review_list(&self) -> Result<Vec<SyncReviewItem>, RpcError> {
        let attached = self.attached()?;
        let pending =
            review::load(&Self::sync_dir(&attached.host.paths)).map_err(RpcError::internal)?;
        Ok(review::visible(&pending)
            .map(|p| review_item(&attached.host.paths, p))
            .collect())
    }

    /// `sync.review.accept` · `sync.review.discard`. 동기화와 함께 돌지 않는다.
    pub async fn review_decide(
        &self,
        params: SyncReviewParams,
        accept: bool,
    ) -> Result<SyncReviewResult, RpcError> {
        let attached = self.attached()?;
        let _running = self.inner.running.lock().await;
        let paths = attached.host.paths.clone();
        let result = tokio::task::spawn_blocking(move || review_decide(&paths, params, accept))
            .await
            .map_err(|e| RpcError::internal(e.to_string()))??;
        if accept
            && !result.done.is_empty()
            && let Some(global) = attached.host.global.clone()
        {
            let _ = tokio::task::spawn_blocking(move || global.reload()).await;
        }
        Ok(result)
    }

    /// 앱 시작 때: 켜져 있으면 한 번 동기화한다. 결과는 로그와 마지막 결과로만 남긴다 — 실패해도 시작을 막지 않는다.
    pub async fn run_at_startup(&self) {
        let Ok(attached) = self.attached() else {
            return;
        };
        let state = {
            let _guard = self.lock_state();
            self.load(&attached.host.paths)
        };
        if !state.enabled || state.repo.is_none() {
            return;
        }
        match self.run(CancellationToken::new()).await {
            Ok(report) => match report.outcome {
                SyncOutcome::Synced => {
                    tracing::info!(target: "pw_sync", written = report.written.len(), pushed = report.pushed, "settings synced at startup");
                }
                SyncOutcome::Conflicts => {
                    tracing::warn!(target: "pw_sync", conflicts = report.conflicts.len(), "settings sync at startup stopped on conflicts; nothing was written");
                }
                SyncOutcome::Failed => {
                    let error = report.error.map(|e| e.message).unwrap_or_default();
                    tracing::warn!(target: "pw_sync", %error, "settings sync at startup failed");
                }
            },
            Err(e) => {
                tracing::warn!(target: "pw_sync", error = %e.message, "settings sync at startup failed")
            }
        }
    }
}

/// 검토 대기를 받거나 버린다(블로킹 — 파일 IO).
fn review_decide(
    paths: &AppPaths,
    params: SyncReviewParams,
    accept: bool,
) -> Result<SyncReviewResult, RpcError> {
    let dir = SettingsSync::sync_dir(paths);
    let pending = review::load(&dir).map_err(RpcError::internal)?;
    let picked = |p: &review::Pending| {
        !p.rejected && params.ids.as_ref().is_none_or(|ids| ids.contains(&p.id()))
    };
    let mut done = Vec::new();
    let mut failed = Vec::new();
    let mut remaining = Vec::new();
    let mut secrets_dropped = 0u32;
    for p in pending {
        if !picked(&p) {
            remaining.push(p);
            continue;
        }
        if !accept {
            done.push(p.id());
            // 이 기기에 값이 없을 때 버리면 저장소의 값을 지우자고 보내지 않는다 — 이 버전을 거절했다고 기억해 두고 다시 묻지
            // 않는다(받은 값이 또 바뀌면 다시 묻는다). 이 기기 값이 있으면 목록에서 빼고, 다음 동기화가 이 기기 값을 보낸다.
            if p.local.is_none() {
                remaining.push(review::Pending {
                    rejected: true,
                    changed: false,
                    reasked: false,
                    ..p
                });
            }
            continue;
        }
        match accept_one(paths, &p) {
            Ok(dropped) => {
                secrets_dropped = secrets_dropped.saturating_add(dropped);
                done.push(p.id());
            }
            Err(message) => {
                failed.push(SyncReviewFailure {
                    id: p.id(),
                    message,
                });
                remaining.push(p);
            }
        }
    }
    if let Some(ids) = &params.ids {
        for id in ids {
            if !done.contains(id) && !failed.iter().any(|f| &f.id == id) {
                failed.push(SyncReviewFailure {
                    id: id.clone(),
                    message: "no such setting is waiting for review".to_owned(),
                });
            }
        }
    }
    review::save(&dir, &remaining).map_err(RpcError::internal)?;
    Ok(SyncReviewResult {
        done,
        failed,
        remaining: review::visible(&remaining)
            .map(|p| review_item(paths, p))
            .collect(),
        secrets_dropped,
    })
}

/// 받기가 할 일: 그 파일과 지금 글, 그리고 쓸 글(`None` = 그대로, `Some(None)` = 지움).
struct PlannedAccept {
    path: PathBuf,
    kind: targets::FileKind,
    current: Option<String>,
    after: Option<Option<String>>,
    /// 받은 것이 지움(파일째 · 키) — 비밀이 빠지는 것이 아니라 사람이 본 지움이다.
    deletes: bool,
}

/// 받은 값을 이 기기 파일에 둔 모습을 세운다 — 그 자리의 값이 둘 때 그대로일 때만(아니면 사람이 그 사이 고쳤다).
fn plan_accept(paths: &AppPaths, p: &review::Pending) -> Result<PlannedAccept, String> {
    let path = targets::local_path(&paths.config, &p.file);
    let current = match pw_core::config::robust::read_config(&path) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
    };
    let changed = || {
        format!(
            "`{}` changed on this machine since it was received; sync again",
            p.file
        )
    };
    let kind = targets::classify(&p.file, targets::TargetOptions::default())
        .ok_or_else(|| format!("`{}` is not a synced file", p.file))?;
    let after = match &p.key {
        None => {
            if current != p.local {
                return Err(changed());
            }
            match &p.remote {
                // 받은 것이 지움이면 파일을 지운다 — 사람이 「파일 지움」 을 보고 받았다(리뷰 F2).
                None => Some(None),
                // 파일째: 받은 글은 비밀 이름 잎을 담지 않는다 — 통째로 덮지 않고 이 기기 문서(기준)를 받은 글로 병합해 이
                // 기기의 비밀 잎 · 주석을 남긴다.
                Some(remote) => {
                    let merged = merge::merge_file(
                        kind,
                        current.as_deref(),
                        current.as_deref(),
                        Some(remote),
                        &merge::Held::new(),
                    )?;
                    match merged.local {
                        merge::Change::Keep => None,
                        merge::Change::Write(text) => Some(Some(text)),
                        merge::Change::Delete => Some(None),
                    }
                }
            }
        }
        Some(key) => {
            let now = merge::value_in(kind, current.as_deref(), key);
            let then = p.local.as_deref().and_then(merge::canonical_text);
            if now != then {
                return Err(changed());
            }
            Some(Some(
                merge::with_value(kind, current.as_deref(), key, p.remote.as_deref()).ok_or_else(
                    || format!("cannot place `{}` in `{}`", merge::dotted(key), p.file),
                )?,
            ))
        }
    };
    Ok(PlannedAccept {
        path,
        kind,
        current,
        after,
        deletes: p.remote.is_none(),
    })
}

impl PlannedAccept {
    /// 받으면 빠지는 이 기기의 비밀 이름 잎 수(옮기지 못한 것 — 리뷰 B2). 지움은 세지 않는다(엔진이 `LocalWrite::Delete` 를
    /// 세지 않는 것과 같다 — 델타 리뷰 F-b).
    fn secrets_dropped(&self) -> u32 {
        if self.deletes {
            return 0;
        }
        let after = match &self.after {
            None => return 0,
            Some(after) => after.as_deref(),
        };
        let lost = merge::secret_leaf_count(self.kind, self.current.as_deref())
            .saturating_sub(merge::secret_leaf_count(self.kind, after));
        u32::try_from(lost).unwrap_or(u32::MAX)
    }
}

/// 검토 대기의 RPC 꼴 — 받으면 빠질 이 기기 비밀의 수를 함께 싣는다.
fn review_item(paths: &AppPaths, p: &review::Pending) -> SyncReviewItem {
    let mut item = SyncReviewItem::from(p);
    item.secrets_dropped = plan_accept(paths, p).map_or(0, |plan| plan.secrets_dropped());
    item
}

/// 받은 값을 이 기기 파일에 쓴다. 빠진 이 기기 비밀의 수.
fn accept_one(paths: &AppPaths, p: &review::Pending) -> Result<u32, String> {
    use pw_core::config::write::{Links, PlannedEdit, apply_planned};
    let plan = plan_accept(paths, p)?;
    let dropped = plan.secrets_dropped();
    let PlannedAccept {
        path,
        current,
        after,
        ..
    } = plan;
    match after {
        None => {}
        Some(Some(after)) => {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("{}: {e}", parent.display()))?;
            }
            apply_planned(
                &PlannedEdit {
                    path,
                    before: current,
                    after,
                },
                Links::Follow,
            )
            .map_err(|e| e.to_string())?;
        }
        Some(None) if current.is_some() => {
            std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        }
        Some(None) => {}
    }
    Ok(dropped)
}

fn engine_failure(reason: SyncFailReason, message: &str) -> SyncFailure {
    SyncFailure {
        reason,
        message: message.to_owned(),
    }
}

fn stamp(mut report: SyncReport) -> SyncReport {
    report.at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    report
}

/// 창 label 이 설정 창인가(조립하는 쪽이 준다 — `pw_host`).
pub type SettingsWindow = Arc<dyn Fn(&str) -> bool + Send + Sync>;

fn denied(message: &str, reason: &str) -> RpcError {
    RpcError::new(code::PERMISSION_DENIED, message)
        .with_data(serde_json::json!({ "reason": reason }))
}

/// 이 연결이 동기화 메서드를 불러도 되는가: Host 범위 연결이고 transport 가 정한 창 label 이 설정 창일 때만(`config.set` 의
/// 전역 쓰기와 같은 결 — V1-20 D1). 에이전트 · 단일 파일 창 · 프로젝트 창 · 창 없는 연결(링크 · CLI)은 거절한다.
pub fn caller_may_sync(
    scope: &ConnectionScope,
    window: Option<&str>,
    settings_window: &SettingsWindow,
) -> Result<(), RpcError> {
    match scope {
        ConnectionScope::Agent => Err(denied(
            "an agent session cannot use settings sync",
            "agentSession",
        )),
        ConnectionScope::File(_) => Err(RpcError::outside_file_scope("sync.*")),
        ConnectionScope::Project(_) => Err(denied(
            "settings sync is used from the settings window only",
            "notSettingsWindow",
        )),
        ConnectionScope::Host => match window {
            Some(label) if settings_window(label) => Ok(()),
            Some(_) => Err(denied(
                "settings sync is used from the settings window only",
                "notSettingsWindow",
            )),
            None => Err(denied(
                "settings sync is used from the settings window only",
                "noWindow",
            )),
        },
    }
}

pub fn register(router: &mut Router, sync: SettingsSync, settings_window: SettingsWindow) {
    let (s1, w1) = (sync.clone(), Arc::clone(&settings_window));
    router.unary(SyncStatusMethod, move |ctx, ()| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &w1);
        let sync = s1.clone();
        async move {
            gate?;
            sync.status()
        }
    });
    let (s2, w2) = (sync.clone(), Arc::clone(&settings_window));
    router.unary(SyncConfigure, move |ctx, params: SyncConfigureParams| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &w2);
        let sync = s2.clone();
        async move {
            gate?;
            tokio::task::spawn_blocking(move || sync.configure(params))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?
        }
    });
    let (s4, w4) = (sync.clone(), Arc::clone(&settings_window));
    router.unary(SyncReviewList, move |ctx, ()| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &w4);
        let sync = s4.clone();
        async move {
            gate?;
            sync.review_list()
        }
    });
    let (s5, w5) = (sync.clone(), Arc::clone(&settings_window));
    router.unary(SyncReviewAccept, move |ctx, params: SyncReviewParams| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &w5);
        let sync = s5.clone();
        async move {
            gate?;
            sync.review_decide(params, true).await
        }
    });
    let (s6, w6) = (sync.clone(), Arc::clone(&settings_window));
    router.unary(SyncReviewDiscard, move |ctx, params: SyncReviewParams| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &w6);
        let sync = s6.clone();
        async move {
            gate?;
            sync.review_decide(params, false).await
        }
    });
    router.unary(SyncRun, move |ctx, params: SyncRunParams| {
        let gate = caller_may_sync(ctx.scope(), ctx.window(), &settings_window);
        let sync = sync.clone();
        let cancel = ctx.cancellation().clone();
        async move {
            gate?;
            sync.run_with(params, cancel).await
        }
    });
}

#[cfg(test)]
mod tests;
