//! Host 쪽 registry 상태: 지금 쓰는 판(스냅숏 · 캐시), 가져오기 시점, 검색 · 조회.
//!
//! 처음 불릴 때 캐시를 읽고(디스크만), 가져오기(네트워크)는 뒤에서 돈다 — 호출을 기다리게 하지 않는다. 다시 가져오는 때: 아직
//! 한 번도 안 했을 때, 설정의 `[tools] registry` 가 바뀌었을 때, 최신 모드에서 하루가 지났을 때, 실패한 뒤 한 시간이 지났을 때.
//!
//! **고정하지 않는 번들**(`registry.toml` 의 `unpinned` — 06-roadmap.md 결정 D86, kotlin-lsp): 고정 모드에서도 이 패키지만은 최신
//! registry 의 정의를 쓴다([`ToolsRegistry::index_for`]). 최신 판은 그 패키지가 필요할 때만 받는다([`ToolsRegistry::ensure_for`] —
//! 설치 · 업데이트 · 조회, 설치본이 있을 때의 `tools.updates`) — Kotlin 을 쓰지 않는 Desktop 은 이것 때문에 네트워크를 쓰지 않는다.
//! 받기 · 캐시는 「최신」 모드와 같다(`checksums.txt` 확인, 하루 한 번, 실패하면 한 시간 뒤 — 설치를 누르면 곧바로, [`INSTALL_RETRIES_PER_HOUR`]). 못 받으면 마지막으로 받은 최신 판의
//! 캐시(`latest.json` 의 판)를 쓰고, 그것도 없으면 그 패키지는 설치 · 업데이트하지 않는다([`ToolsRegistry::installable_index`] — 고정
//! 판 · 내장 스냅숏의 정의는 이미 만료된 EAP 빌드일 수 있다, 리뷰 F1). 보이기([`ToolsRegistry::index_for`])는 지금 판으로 물러난다.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use pw_core::config::ConfigStore;

use crate::fetch::Fetcher;
use crate::index::{Index, RegistryOrigin};
use crate::methods::ToolChecksum;
use crate::overrides::Overrides;
use crate::package::ResolvedTool;
use crate::pinned::Artifact;
use crate::pinned::Pinned;
use crate::source::{self, Cache, Endpoints, LATEST_CHECK_INTERVAL_MS, RegistryMode};

/// 실패한 가져오기를 다시 하는 간격.
pub const RETRY_AFTER: Duration = Duration::from_secs(60 * 60);
/// 설치를 누르면 [`RETRY_AFTER`] 를 기다리지 않고 다시 받는 횟수의 한 시간 상한. 받기마다 GitHub API 를 한 번 부르고, 그 API 는 인증 없이 IP 마다
/// 시간당 60회다 — 같은 망의 다른 사람 · 앱 업데이트 확인과 나눠 쓴다. 에이전트가 설치를 되풀이해도 여기서 멈춘다.
pub const INSTALL_RETRIES_PER_HOUR: usize = 5;
/// 설정 열쇠(`settings.toml` 의 `[tools] registry`).
pub const SETTINGS_KEY: &str = "tools.registry";

type Clock = Arc<dyn Fn() -> SystemTime + Send + Sync>;

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 설정을 어디서 읽나.
#[derive(Clone)]
enum ModeSource {
    Config(ConfigStore),
    Fixed(RegistryMode),
}

#[derive(Clone)]
struct Attached {
    cache: Cache,
    mode: ModeSource,
}

#[derive(Default)]
struct RefreshState {
    local_loaded: bool,
    running: bool,
    /// 마지막으로 시도한 (모드, 때, 성공).
    last: Option<(RegistryMode, SystemTime, bool)>,
    last_error: Option<String>,
}

pub struct ToolsRegistry {
    pinned: Pinned,
    overrides: Overrides,
    endpoints: Endpoints,
    fetcher: OnceLock<Result<Fetcher, String>>,
    #[cfg(test)]
    test_fetcher: Option<Fetcher>,
    host: OnceLock<Attached>,
    /// 내장 스냅숏(고정 모드가 물러나는 곳).
    snapshot: Arc<Index>,
    index: RwLock<Arc<Index>>,
    state: Mutex<RefreshState>,
    /// 고정 모드에서 고정하지 않는 번들이 쓰는 최신 판(받았거나 캐시에서 읽었으면).
    unpinned_index: RwLock<Option<Arc<Index>>>,
    /// 그 최신 판을 마지막으로 받아 본 (때, 성공). 잠금이 받기를 하나로 줄 세운다.
    unpinned_refresh: tokio::sync::Mutex<Option<(SystemTime, bool)>>,
    /// 그 받기가 마지막으로 실패한 까닭(HTTP 상태 등). 성공하면 지운다.
    unpinned_error: RwLock<Option<String>>,
    /// 설치를 눌러 다시 받은 때들(한 시간 안의 것만, [`INSTALL_RETRIES_PER_HOUR`] 개까지).
    unpinned_retries: Mutex<Vec<SystemTime>>,
    /// 디스크에서 읽은 그 최신 판의 캐시를 마지막으로 확인한 때(`latest.json` 의 `checkedAtMs`). 잠금은 디스크 읽기만 줄 세운다 —
    /// 받기(네트워크)를 기다리지 않고 캐시로 답하는 길([`Self::load_unpinned_cache`])이 받기의 잠금을 잡지 않게.
    unpinned_disk: tokio::sync::Mutex<Option<u64>>,
    /// 뒤로 돌린 최신 판 받기([`Self::ensure_for_in_background`])가 도는 중인가 — 하나만 돌린다.
    unpinned_background: Arc<AtomicBool>,
    clock: Clock,
}

impl Default for ToolsRegistry {
    fn default() -> Self {
        ToolsRegistry::new()
    }
}

impl ToolsRegistry {
    /// 내장 고정 표 · 덮어쓰기 · 스냅숏으로 시작한다.
    pub fn new() -> ToolsRegistry {
        ToolsRegistry::with_parts(Pinned::builtin(), Overrides::builtin(), Index::snapshot())
    }

    pub fn with_parts(pinned: Pinned, overrides: Overrides, snapshot: Index) -> ToolsRegistry {
        let snapshot = Arc::new(snapshot);
        ToolsRegistry {
            pinned,
            overrides,
            endpoints: Endpoints::default(),
            fetcher: OnceLock::new(),
            #[cfg(test)]
            test_fetcher: None,
            host: OnceLock::new(),
            index: RwLock::new(Arc::clone(&snapshot)),
            snapshot,
            state: Mutex::new(RefreshState::default()),
            unpinned_index: RwLock::new(None),
            unpinned_refresh: tokio::sync::Mutex::new(None),
            unpinned_error: RwLock::new(None),
            unpinned_retries: Mutex::new(Vec::new()),
            unpinned_disk: tokio::sync::Mutex::new(None),
            unpinned_background: Arc::new(AtomicBool::new(false)),
            clock: Arc::new(SystemTime::now),
        }
    }

    /// 캐시 폴더(`$CACHE`)와 전역 설정을 붙인다. 두 번째부터는 무시한다.
    pub fn attach(&self, cache_dir: PathBuf, global: ConfigStore) {
        let _ = self.host.set(Attached {
            cache: Cache::new(cache_dir.join("registry")),
            mode: ModeSource::Config(global),
        });
    }

    /// 캐시 폴더만 붙이고 모드는 정해 둔다(설정을 읽지 않는 곳 — 설치 예제 `tools_install` · 시험). 두 번째부터는 무시한다.
    pub fn attach_cache(&self, cache_dir: PathBuf, mode: RegistryMode) {
        let _ = self.host.set(Attached {
            cache: Cache::new(cache_dir.join("registry")),
            mode: ModeSource::Fixed(mode),
        });
    }

    #[cfg(test)]
    pub(crate) fn attach_fixed(&self, cache_dir: PathBuf, mode: RegistryMode) {
        self.attach_cache(cache_dir, mode);
    }

    #[cfg(test)]
    pub(crate) fn with_test_network(mut self, endpoints: Endpoints, clock: Clock) -> Self {
        self.endpoints = endpoints;
        self.test_fetcher = Some(Fetcher::for_loopback_tests());
        self.clock = clock;
        self
    }

    pub fn pinned(&self) -> &Pinned {
        &self.pinned
    }

    pub fn overrides(&self) -> &Overrides {
        &self.overrides
    }

    /// 지금 쓰는 판.
    pub fn index(&self) -> Arc<Index> {
        Arc::clone(&self.index.read().unwrap())
    }

    /// 풀린 패키지의 무결성 확인: 고정 해시 행(있으면)과 체크섬 상태. 고정하지 않는 번들(결정 D86)은 행 없이 `vendor` — 설치기가
    /// 배포처 체크섬([`crate::unpinned::expected_sha256`])과 대조하고, 받은 파일 꼴이 아니면 설치를 거절한다.
    pub fn integrity<'a>(
        &'a self,
        resolved: &ResolvedTool,
    ) -> (Option<Vec<&'a Artifact>>, ToolChecksum) {
        if self.pinned.is_unpinned(&resolved.name) {
            return (None, ToolChecksum::Vendor);
        }
        match self.pinned.pinned_for(resolved) {
            Some(rows) => (Some(rows), ToolChecksum::Pinned),
            None => (None, ToolChecksum::None),
        }
    }

    /// 패키지 `name` 을 **보일** 판. 고정하지 않는 번들(결정 D86)이면 받아 둔 최신 판(그 패키지가 있을 때), 아니면 지금 판 — 설치 ·
    /// 업데이트는 이것이 아니라 [`Self::installable_index`] 로 고른다.
    pub fn index_for(&self, name: &str) -> Arc<Index> {
        self.latest_for(name).unwrap_or_else(|| self.index())
    }

    /// 고정하지 않는 번들의 최신 판(받았거나, 마지막으로 받은 최신 판의 캐시). 없으면 `None`.
    fn latest_for(&self, name: &str) -> Option<Arc<Index>> {
        if !self.pinned.is_unpinned(name) {
            return None;
        }
        self.unpinned_index
            .read()
            .unwrap()
            .clone()
            .filter(|latest| latest.get(name).is_some())
    }

    /// 패키지 `name` 을 설치 · 업데이트할 판. 고정하지 않는 번들은 **최신 registry 에서 풀릴 때만**이다 — 고정 판 · 내장 스냅숏의
    /// 정의는 그 Pitwall 판을 만들 때의 것이라 이미 만료된 EAP 빌드일 수 있다(빌드 날짜가 정의에 없어 알 수 없다 — 리뷰 F1). 그때는
    /// 사람에게 보일 까닭(네트워크)을 돌려준다.
    pub fn installable_index(&self, name: &str) -> Result<Arc<Index>, String> {
        if !self.pinned.is_unpinned(name) {
            return Ok(self.index());
        }
        self.latest_for(name).ok_or_else(|| {
            let why = self.unpinned_error.read().unwrap().clone();
            let why = why.map_or_else(String::new, |e| format!(" ({e})"));
            let when = self
                .retry_wait()
                .map_or_else(String::new, |minutes| format!(" in {minutes} min"));
            format!(
                "could not get the latest tool registry for {name}{why} — the definition built into Pitwall may be an expired preview build, so it is not installed from it; check the network and try again{when}"
            )
        })
    }

    /// 패키지 `name` 을 풀기 전에 부른다: 지금 판을 준비하고([`Self::ensure`]), 고정하지 않는 번들이면 모드와 상관없이 최신 판을
    /// 읽고 · 받는다(받기를 기다린다 — 하루 한 번, 실패하면 한 시간 뒤). 받기가 실패해도 오류가 아니다 — 마지막으로 받은 최신 판의
    /// 캐시가 있으면 그것, 없으면 [`Self::installable_index`] 가 까닭을 낸다.
    pub async fn ensure_for(self: &Arc<Self>, name: &str) {
        self.ensure().await;
        if self.pinned.is_unpinned(name) {
            self.refresh_unpinned(false).await;
        }
    }

    /// [`Self::ensure_for`] 와 같되, 앞선 받기가 실패했으면 한 시간을 기다리지 않고 다시 받는다([`INSTALL_RETRIES_PER_HOUR`] 번까지) —
    /// 네트워크를 고치고 다시 누른 설치가 옛 실패를 그대로 돌려주지 않게. 저절로 도는 확인은 이것을 쓰지 않는다.
    pub async fn ensure_for_install(self: &Arc<Self>, name: &str) {
        self.ensure().await;
        if self.pinned.is_unpinned(name) {
            self.refresh_unpinned(true).await;
        }
    }

    /// 설치를 눌러 다시 받을 수 있을 때까지 남은 분(올림). 지금 되면 `None`.
    fn retry_wait(&self) -> Option<u64> {
        let now = (self.clock)();
        let mut retries = self.unpinned_retries.lock().unwrap();
        retries.retain(|at| now.duration_since(*at).unwrap_or_default() < RETRY_AFTER);
        if retries.len() < INSTALL_RETRIES_PER_HOUR {
            return None;
        }
        let left = RETRY_AFTER - now.duration_since(retries[0]).unwrap_or_default();
        Some(left.as_secs().div_ceil(60))
    }

    /// 고정하지 않는 번들이 쓸 최신 판을 아직 들고 있지 않으면, 마지막으로 받은 최신 판의 캐시(`latest.json` 의 판)를 읽는다 —
    /// 디스크만, 네트워크를 쓰지 않는다(받는 중이어도 기다리지 않는다). 읽기 등급의 조회(`tools.registry.get`)가 앱을 다시 띄운 뒤
    /// 에도 받기를 기다리지 않고 캐시로 답하게 한다(M7-34).
    pub async fn load_unpinned_cache(&self) {
        let Some(host) = self.host.get().cloned() else {
            return;
        };
        let mut checked = self.unpinned_disk.lock().await;
        if self.unpinned_index.read().unwrap().is_some() {
            return;
        }
        let cache = host.cache.clone();
        let loaded = tokio::task::spawn_blocking(move || {
            let state = cache.latest_state()?;
            cache.load(&state.version).ok().map(|index| (state, index))
        })
        .await
        .ok()
        .flatten();
        if let Some((state, index)) = loaded {
            let mut slot = self.unpinned_index.write().unwrap();
            // 그 사이에 받은 판이 있으면 그것을 둔다.
            if slot.is_none() {
                *slot = Some(Arc::new(index));
                *checked = Some(state.checked_at_ms);
            }
        }
    }

    /// 고정하지 않는 번들이면 최신 판 받기를 뒤에서 시작한다 — 이미 뒤에서 돌고 있으면 아무것도 하지 않는다(그 결과가 같은 것을
    /// 채운다). 받기가 매달린 동안 조회마다 task 가 받기의 잠금 뒤에 줄 서지 않게 한다(M7-34 리뷰 권고 2).
    pub fn ensure_for_in_background(self: &Arc<Self>, name: &str) {
        if !self.pinned.is_unpinned(name) {
            return;
        }
        if self.unpinned_background.swap(true, Ordering::SeqCst) {
            return;
        }
        struct Done(Arc<AtomicBool>);
        impl Drop for Done {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let done = Done(Arc::clone(&self.unpinned_background));
        let this = Arc::clone(self);
        tokio::spawn(async move {
            let _done = done;
            this.refresh_unpinned(false).await;
        });
    }

    async fn refresh_unpinned(&self, installing: bool) {
        let Some(host) = self.host.get().cloned() else {
            return;
        };
        let mut last = self.unpinned_refresh.lock().await;
        let now = (self.clock)();
        // 앱을 다시 띄운 경우: 하루 안에 본 최신 판이 캐시에 있으면 그것을 쓴다(디스크만).
        self.load_unpinned_cache().await;
        if last.is_none()
            && let Some(checked_at) = *self.unpinned_disk.lock().await
            && ms(now).saturating_sub(checked_at) < LATEST_CHECK_INTERVAL_MS
        {
            *last = Some((now, true));
        }
        let due = match *last {
            None => true,
            Some((at, ok)) => {
                let age = now.duration_since(at).unwrap_or_default();
                (!ok && age >= RETRY_AFTER) || age.as_millis() as u64 >= LATEST_CHECK_INTERVAL_MS
            }
        };
        if !due {
            if !installing || !matches!(*last, Some((_, false))) || self.retry_wait().is_some() {
                return;
            }
            self.unpinned_retries.lock().unwrap().push(now);
        }
        let result = match self.fetcher() {
            Ok(fetcher) => {
                source::fetch_latest(&fetcher, &self.endpoints, &host.cache, ms(now)).await
            }
            Err(e) => Err(e),
        };
        let ok = result.is_ok();
        // 이 까닭도 화면 · 원격 기기 · 에이전트에 보인다([`Self::refresh`] 의 것과 같다).
        let root = host.cache.root().display().to_string();
        *self.unpinned_error.write().unwrap() =
            (result.as_ref().err()).map(|e| e.replace(&root, "$CACHE/registry"));
        match result {
            Ok(index) => *self.unpinned_index.write().unwrap() = Some(Arc::new(index)),
            // 받아 둔 최신 판(또는 시작 때 읽은, 마지막으로 받은 최신 판의 캐시)은 그대로 둔다. 「마지막 캐시」(`load_last`)로는 물러나지
            // 않는다 — 고정 판의 캐시일 수 있고 그 정의는 만료본일 수 있다(리뷰 F1).
            Err(e) => {
                tracing::warn!(target: "pw_tools", "latest registry for the unpinned bundle: {e}");
            }
        }
        *last = Some((now, ok));
    }

    pub fn mode(&self) -> RegistryMode {
        match self.host.get().map(|h| &h.mode) {
            Some(ModeSource::Config(store)) => {
                let snapshot = store.snapshot();
                match snapshot
                    .get("settings", SETTINGS_KEY)
                    .and_then(|v| v.as_str())
                {
                    None | Some("pinned") => RegistryMode::Pinned,
                    Some("latest") => RegistryMode::Latest,
                    Some(other) => {
                        tracing::warn!(target: "pw_tools", "settings: unknown [tools] registry = {other:?}, using pinned");
                        RegistryMode::Pinned
                    }
                }
            }
            Some(ModeSource::Fixed(m)) => *m,
            None => RegistryMode::Pinned,
        }
    }

    /// 설정 `[tools] registry` 를 쓴다(설정 창 「도구」 의 「최신 registry 사용」 — 15-m4-plan M4-17). `settings.toml` 의 그 키 하나만
    /// 고치고(`pw_core::config::write`) 전역 설정을 다시 읽는다 — 다음 [`Self::ensure`] 가 바뀐 모드로 가져온다. 바꿨으면 참.
    /// 블로킹(파일 IO)이다.
    pub fn set_mode(&self, mode: RegistryMode) -> Result<bool, String> {
        let Some(ModeSource::Config(store)) = self.host.get().map(|h| &h.mode) else {
            return Err("the tools registry is not attached to the global settings".into());
        };
        let value = match mode {
            RegistryMode::Pinned => "pinned",
            RegistryMode::Latest => "latest",
        };
        let changed = pw_core::config::write::write_setting(
            store.source().dir(),
            SETTINGS_KEY,
            Some(toml_edit::Value::from(value)),
        )
        .map_err(|e| e.to_string())?;
        if changed {
            tracing::info!(target: "pw_tools", mode = value, "registry mode written");
            store.reload().map_err(|e| e.to_string())?;
        }
        Ok(changed)
    }

    pub fn fetching(&self) -> bool {
        self.state.lock().unwrap().running
    }

    pub fn last_error(&self) -> Option<String> {
        self.state.lock().unwrap().last_error.clone()
    }

    fn fetcher(&self) -> Result<Fetcher, String> {
        #[cfg(test)]
        if let Some(f) = &self.test_fetcher {
            return Ok(f.clone());
        }
        self.fetcher
            .get_or_init(|| Fetcher::new().map_err(|e| e.to_string()))
            .clone()
    }

    /// 시험: 고정하지 않는 번들이 쓸 최신 판을 둔다(최신 registry 를 받은 것과 같다).
    #[cfg(test)]
    pub(crate) fn replace_unpinned_index_for_tests(&self, index: Index) {
        *self.unpinned_index.write().unwrap() = Some(Arc::new(index));
    }

    /// 시험: 지금 판을 바꾼다(설치 중에 registry 가 바뀐 경우 — M4-04 리뷰 F9).
    #[cfg(test)]
    pub(crate) fn replace_index_for_tests(&self, index: Index) {
        self.set_index(index);
    }

    fn set_index(&self, index: Index) {
        self.set_index_arc(Arc::new(index));
    }

    fn set_index_arc(&self, index: Arc<Index>) {
        *self.index.write().unwrap() = index;
    }

    /// 처음 한 번 캐시를 읽는다(디스크만). 고정 모드는 고정 판의 캐시만, 최신 모드는 마지막으로 본 판, 없으면 마지막 캐시.
    pub async fn load_local(&self) {
        let Some(host) = self.host.get().cloned() else {
            return;
        };
        {
            let mut state = self.state.lock().unwrap();
            if state.local_loaded {
                return;
            }
            state.local_loaded = true;
        }
        let mode = self.mode();
        let pinned = self.pinned.registry.clone();
        let loaded = tokio::task::spawn_blocking(move || match mode {
            RegistryMode::Pinned => host.cache.load_pinned(&pinned).ok(),
            RegistryMode::Latest => host
                .cache
                .latest_state()
                .and_then(|s| host.cache.load(&s.version).ok())
                .or_else(|| host.cache.load_last()),
        })
        .await
        .ok()
        .flatten();
        if let Some(index) = loaded {
            self.set_index(index);
        }
    }

    /// 지금 가져와야 하는가.
    fn due(&self, mode: RegistryMode, now: SystemTime) -> bool {
        let state = self.state.lock().unwrap();
        if state.running || self.host.get().is_none() {
            return false;
        }
        let index = self.index();
        match state.last {
            None => match mode {
                // 고정 판이 이미 캐시에 있으면 받을 것이 없다.
                RegistryMode::Pinned => {
                    !(index.origin == RegistryOrigin::Cache
                        && index.version == self.pinned.registry.version)
                }
                // 하루 안에 본 판이 있으면(앱을 다시 띄운 경우) 그 판을 쓴다.
                RegistryMode::Latest => self
                    .host
                    .get()
                    .and_then(|h| h.cache.latest_state())
                    .is_none_or(|s| {
                        ms(now).saturating_sub(s.checked_at_ms) >= LATEST_CHECK_INTERVAL_MS
                            || index.version != s.version
                    }),
            },
            Some((last_mode, at, ok)) => {
                let age = now.duration_since(at).unwrap_or_default();
                last_mode != mode
                    || (!ok && age >= RETRY_AFTER)
                    || (mode == RegistryMode::Latest
                        && age.as_millis() as u64 >= LATEST_CHECK_INTERVAL_MS)
            }
        }
    }

    /// 캐시를 읽고, 가져와야 하면 뒤에서 가져온다. RPC 가 처음 불릴 때마다 부른다.
    pub async fn ensure(self: &Arc<Self>) {
        self.load_local().await;
        let mode = self.mode();
        if self.due(mode, (self.clock)()) {
            let this = Arc::clone(self);
            tokio::spawn(async move { this.refresh().await });
        }
    }

    /// 지금 모드로 가져온다(기다린다). 실패하면 고정 모드는 내장 스냅숏, 최신 모드는 마지막 캐시를 쓴다. 이미 도는 중이면
    /// 아무것도 하지 않는다.
    pub async fn refresh(&self) {
        let Some(host) = self.host.get().cloned() else {
            return;
        };
        {
            let mut state = self.state.lock().unwrap();
            if state.running {
                return;
            }
            state.running = true;
        }
        let mode = self.mode();
        let now = (self.clock)();
        let result = self.fetch(mode, &host.cache, ms(now)).await;
        let ok = result.is_ok();
        match result {
            Ok(index) => self.set_index(index),
            Err(e) => {
                tracing::warn!(target: "pw_tools", "registry: {e}");
                match mode {
                    // 고정 모드는 고정 판의 캐시가 아니면 내장 스냅숏으로만 물러난다(메인 결정, 리뷰 F2). 고정 판의 캐시는
                    // `fetch` 가 먼저 읽어 봤으므로 여기 왔으면 없거나 고정 해시와 다르다.
                    RegistryMode::Pinned => self.set_index_arc(Arc::clone(&self.snapshot)),
                    RegistryMode::Latest => {
                        let fallback = tokio::task::spawn_blocking({
                            let cache = host.cache.clone();
                            move || cache.load_last()
                        })
                        .await
                        .ok()
                        .flatten();
                        if let Some(index) = fallback {
                            let current = self.index();
                            // 이미 캐시를 쓰고 있으면(같은 판 · 더 늦게 받은 판) 바꾸지 않는다.
                            if current.origin == RegistryOrigin::Snapshot
                                || index.fetched_at_ms > current.fetched_at_ms
                            {
                                self.set_index(index);
                            }
                        }
                    }
                }
                // 화면 · 원격 기기에 로컬 경로를 내지 않는다(리뷰 F8).
                let root = host.cache.root().display().to_string();
                self.state.lock().unwrap().last_error = Some(e.replace(&root, "$CACHE/registry"));
            }
        }
        let mut state = self.state.lock().unwrap();
        if ok {
            state.last_error = None;
        }
        state.running = false;
        state.last = Some((mode, now, ok));
    }

    async fn fetch(&self, mode: RegistryMode, cache: &Cache, now_ms: u64) -> Result<Index, String> {
        let fetcher = self.fetcher()?;
        match mode {
            RegistryMode::Pinned => {
                let (c, p) = (cache.clone(), self.pinned.registry.clone());
                if let Ok(Ok(index)) = tokio::task::spawn_blocking(move || c.load_pinned(&p)).await
                {
                    return Ok(index);
                }
                source::fetch_pinned(&fetcher, &self.pinned.registry, cache, now_ms).await
            }
            RegistryMode::Latest => {
                source::fetch_latest(&fetcher, &self.endpoints, cache, now_ms).await
            }
        }
    }
}

#[cfg(test)]
mod tests;
