//! 도구 설치기(15-m4-plan.md M4-04 · 결정 M4-D17 · D18, 07-extensibility.md 「LSP · DAP · 포매터 설치 — Mason registry」).
//!
//! - [`grant`]: 설치 허가 [`ToolGrant`](설정 창 · 그 프로젝트 창만).
//! - [`consent`]: 라이선스 · 출처 확인 기록과 라이선스 덮어쓰기 표.
//! - [`extract`]: 받은 파일 풀기(폴더 밖 · 링크 · 같은 이름 · 상한).
//! - [`layout`]: `$DATA/tools` 배치 · 설치 기록 · 실행 링크 · 설치본 찾기([`InstalledTools`] — M4-02 의 `ToolLocator`).
//! - [`runner`]: npm · pip 을 격리해 부르는 자리.
//! - [`methods`]: `tools.list` · `install` · `update` · `rollback` · `uninstall` · `log` · `updates` RPC.
//!
//! 설치 한 번의 흐름([`ToolsInstaller::install`]): 정의를 이 기기 대상으로 풀고 → 확인 기록을 보고(없거나 라이선스 · 출처가 바뀌었으면
//! [`code::CONFIRM_REQUIRED`]) → npm · python 이 필요하면 런타임 환경에서 찾고(없으면 [`code::RUNTIME_MISSING`]) → 같은 패키지의
//! 설치가 이미 돌면 그 결과를 기다리고, 아니면 `Task` 를 띄운다. 작업은 잠금 파일을 잡고(다른 프로세스의 앱 포함 하나만) 새 판의
//! 폴더를 만들어 받고 · 확인하고 · 풀고, 다 되면 설치 기록과 실행 링크만 바꾼다. 실패 · 취소면 그 판의 폴더를 지운다.

pub mod consent;
pub mod extract;
pub mod grant;
pub mod layout;
pub mod methods;
pub mod runner;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use pw_core::task::{TaskCtx, TaskProgress, TaskSpawner, TaskStatus};
use pw_rpc::{RpcError, code as rpc_code};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::watch;

pub use consent::{ConsentEntry, ConsentStore, LicenseNotes};
pub use grant::{ToolGrant, tool_grant};
pub use layout::{InstallRecord, InstalledTools, InstalledVersion, Layout};
pub use runner::{ProcessToolchains, RuntimeToolchains, Toolchains};

use crate::fetch::{FetchError, Fetcher};
use crate::methods::ToolChecksum;
use crate::package::{PurlKind, ResolvedTool, ToolBin, ToolSource};
use crate::pinned::{Artifact, normalize_pypi};
use crate::registry::ToolsRegistry;
use crate::target::ToolTarget;
use extract::Unpacker;
use layout::{FetchedFile, INSTALLING_MARK, UsedRuntime, dir_size};

/// 설치기의 애플리케이션 오류 코드(`data` 는 객체 — 15-m4-plan.md 「순서 (의존 관계)」 의 「오류 코드」: `pw-tools` 4001~).
pub mod code {
    /// 라이선스 · 출처 확인이 필요하다(`data` 는 [`super::methods::ToolConfirmRequired`]). 창은 그 값을 보이고 확인을 받은 뒤
    /// `confirmed: { version, licenses, sourceDomains }` 로 다시 부른다.
    pub const CONFIRM_REQUIRED: i32 = 4001;
    /// 설치에 필요한 런타임(node · python)이 런타임 환경에 없다. `data`: `runtime`(`node` · `python`) · `hint`.
    pub const RUNTIME_MISSING: i32 = 4002;
    /// 설치가 실패했다(받기 · 해시 · 풀기 · npm · pip). `data`: `stage` · `name`. 그 판의 폴더는 지웠다.
    pub const INSTALL_FAILED: i32 = 4003;
    /// 이 기기에서 설치할 수 없는 패키지. `data`: `reason`.
    pub const UNSUPPORTED: i32 = 4004;
    /// 그 패키지의 설치 · 되돌리기 · 제거가 이미 돈다(다른 창 · 다른 앱 프로세스 포함).
    pub const BUSY: i32 = 4005;
    /// 설치되지 않았다(업데이트 · 되돌리기 · 제거 · 로그), 또는 되돌릴 이전 판이 없다. `data`: `name`.
    pub const NOT_INSTALLED: i32 = 4006;
    /// 설치 작업이 취소됐다. 그 판의 폴더는 지웠고 지금 판 · 링크는 그대로다.
    pub const CANCELLED: i32 = 4007;
}

/// 설치 하나의 크기 상한(결정 M4-D17).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// 받는 바이트(설치기가 직접 받는 파일의 합) — 1 GiB.
    pub download: u64,
    /// 풀린 바이트 — 2 GiB.
    pub unpacked: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            download: 1 << 30,
            unpacked: 2 << 30,
        }
    }
}

/// 제거 전에 그 패키지를 쓰는 서버를 멈추는 곳(서버 관리자 M4-05 가 붙인다).
pub trait ToolUsers: Send + Sync {
    /// `package` 의 실행 파일을 쓰는 프로세스를 모두 끝낸다(끝날 때까지 기다린다).
    fn stop(&self, package: &str) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send + '_>>;
}

struct NoUsers;

impl ToolUsers for NoUsers {
    fn stop(&self, _package: &str) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(async {})
    }
}

/// 설치 기록이 있는 패키지 하나와 그 기록(읽지 못했으면 까닭).
pub type InstalledEntry = (String, Result<InstallRecord, String>);

/// 창 label 이 설정 창인가.
pub type SettingsWindow = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// Host 를 만든 뒤 붙이는 것.
#[derive(Clone)]
pub struct InstallerHost {
    /// `$DATA/tools`.
    pub tools_dir: PathBuf,
    /// `$STATE`(확인 기록 `tools/consent.json`, 로그 `logs/tools/<패키지>.log`).
    pub state_dir: PathBuf,
    pub tasks: TaskSpawner,
    pub toolchains: Arc<dyn Toolchains>,
    pub settings_window: SettingsWindow,
}

/// 설치 결과.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum InstallOutcome {
    /// 새로 받아 설치했다.
    Installed,
    /// 그 판이 이미 설치돼 있었다(다른 앱 프로세스가 먼저 끝낸 경우 포함) — 받지 않았다.
    AlreadyInstalled,
    /// 남겨 둔 이전 판이 그 판이라 링크만 돌렸다 — 받지 않았다.
    Switched,
}

/// 끝난 설치.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub name: String,
    pub version: String,
    pub previous: Option<String>,
    pub outcome: InstallOutcome,
    pub checksum: ToolChecksum,
}

/// 도는 설치 하나. 같은 패키지를 부른 쪽이 모두 이 결과를 받는다.
struct Job {
    task_id: u64,
    version: String,
    outcome: watch::Receiver<Option<Result<Installed, RpcError>>>,
}

/// 설치에 필요한 런타임(작업을 띄우기 전에 찾는다).
#[derive(Debug, Clone)]
enum Toolchain {
    None,
    Npm {
        found: runner::Found,
        base: pw_runtime::RuntimeEnv,
    },
    Python {
        found: runner::Found,
        base: pw_runtime::RuntimeEnv,
    },
}

/// 설치 계획(확인을 지난 뒤 작업이 받는 것).
#[derive(Clone)]
struct Plan {
    resolved: ResolvedTool,
    pinned: Option<Vec<Artifact>>,
    /// 받은 것을 무엇과 대조하나(`pinned` 면 [`Self::pinned`], `vendor` 면 배포처 체크섬 — 결정 D86).
    checksum: ToolChecksum,
    licenses: Vec<String>,
    registry_version: String,
    toolchain: Toolchain,
}

pub struct ToolsInstaller {
    registry: Arc<ToolsRegistry>,
    notes: LicenseNotes,
    limits: Limits,
    host: OnceLock<InstallerHost>,
    fetcher: OnceLock<Result<Fetcher, String>>,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    /// 되돌리기 · 제거가 도는 패키지(같은 프로세스).
    busy: Mutex<BTreeSet<String>>,
    users: RwLock<Arc<dyn ToolUsers>>,
    #[cfg(test)]
    test: Option<TestNetwork>,
}

/// 시험: 받기를 마친 뒤 · 풀기 전에 받은 파일 경로로 부르는 것.
#[cfg(test)]
pub(crate) type AfterDownload = Arc<dyn Fn(&Path) + Send + Sync>;

#[cfg(test)]
#[derive(Clone)]
struct TestNetwork {
    fetcher: Fetcher,
    /// 정의의 `https://<앞>` 을 가짜 서버로 바꾼다(앞에서부터 처음 맞는 것). 받기의 허용 호스트 검사는 거꾸로 바꿔 본다.
    rewrite: Vec<(String, String)>,
    /// 받기를 마친 뒤 · 풀기 전에 받은 파일 경로로 부른다(리뷰 F5 시험 — 그 사이에 파일을 바꾼다).
    after_download: Option<AfterDownload>,
}

/// 시험의 주소 바꾸기: 정의 → 가짜 서버(`back` 이면 가짜 서버 → 정의). 맞는 짝이 없으면 `None`.
#[cfg(test)]
fn test_rewrite(pairs: &[(String, String)], url: &str, back: bool) -> Option<String> {
    pairs.iter().find_map(|(definition, server)| {
        let (from, to) = if back {
            (server, definition)
        } else {
            (definition, server)
        };
        url.strip_prefix(from.as_str())
            .filter(|rest| rest.is_empty() || rest.starts_with('/'))
            .map(|rest| format!("{to}{rest}"))
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn failed(stage: &'static str, name: &str, message: impl Into<String>) -> RpcError {
    RpcError::new(code::INSTALL_FAILED, message).with_data(json!({ "stage": stage, "name": name }))
}

fn not_installed(name: &str, message: &str) -> RpcError {
    RpcError::new(code::NOT_INSTALLED, message.to_owned()).with_data(json!({ "name": name }))
}

fn busy(name: &str) -> RpcError {
    RpcError::new(code::BUSY, "another install of this tool is running")
        .with_data(json!({ "name": name }))
}

/// 패키지가 받는 곳의 도메인(확인 다이얼로그 · 기록). 이름순.
pub fn source_domains(resolved: &ResolvedTool) -> Vec<String> {
    let mut out = BTreeSet::new();
    match &resolved.source {
        ToolSource::Files { files } => {
            for f in files {
                if let Ok(u) = url::Url::parse(&f.url)
                    && let Some(h) = u.host_str()
                {
                    out.insert(h.to_ascii_lowercase());
                }
            }
        }
        ToolSource::Npm { .. } => {
            out.insert("registry.npmjs.org".to_owned());
        }
        ToolSource::Pypi { .. } => {
            out.insert("pypi.org".to_owned());
            out.insert("files.pythonhosted.org".to_owned());
        }
    }
    out.into_iter().collect()
}

impl ToolsInstaller {
    pub fn new(registry: Arc<ToolsRegistry>) -> Self {
        ToolsInstaller::with_limits(registry, Limits::default())
    }

    pub fn with_limits(registry: Arc<ToolsRegistry>, limits: Limits) -> Self {
        ToolsInstaller {
            registry,
            notes: LicenseNotes::builtin(),
            limits,
            host: OnceLock::new(),
            fetcher: OnceLock::new(),
            jobs: Mutex::new(HashMap::new()),
            busy: Mutex::new(BTreeSet::new()),
            users: RwLock::new(Arc::new(NoUsers)),
            #[cfg(test)]
            test: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_network(mut self, fetcher: Fetcher, rewrite: (String, String)) -> Self {
        self.test = Some(TestNetwork {
            fetcher,
            rewrite: vec![rewrite],
            after_download: None,
        });
        self
    }

    /// 시험: 정의의 `from`(예: `https://cdn.fake.test`)을 다른 가짜 서버 `to` 로도 바꾼다.
    #[cfg(test)]
    pub(crate) fn with_test_alias(mut self, from: &str, to: &str) -> Self {
        if let Some(t) = &mut self.test {
            t.rewrite.push((from.to_owned(), to.to_owned()));
        }
        self
    }

    #[cfg(test)]
    pub(crate) fn with_after_download(mut self, hook: AfterDownload) -> Self {
        if let Some(t) = &mut self.test {
            t.after_download = Some(hook);
        }
        self
    }

    /// 두 번째부터는 무시한다.
    pub fn attach(&self, host: InstallerHost) {
        let _ = self.host.set(host);
    }

    /// 제거 전에 그 패키지를 쓰는 서버를 멈추는 곳(M4-05).
    pub fn set_users(&self, users: Arc<dyn ToolUsers>) {
        *self.users.write().unwrap_or_else(PoisonError::into_inner) = users;
    }

    /// 설치본 찾기(`LspServers::set_tools` 에 넘긴다). 붙기 전이면 `None`.
    pub fn locator(&self) -> Option<InstalledTools> {
        self.host
            .get()
            .map(|h| InstalledTools::new(Layout::new(h.tools_dir.clone())))
    }

    pub fn registry(&self) -> &Arc<ToolsRegistry> {
        &self.registry
    }

    pub fn notes(&self) -> &LicenseNotes {
        &self.notes
    }

    fn host(&self) -> Result<&InstallerHost, RpcError> {
        self.host
            .get()
            .ok_or_else(|| RpcError::internal("the tool installer is not attached to a host"))
    }

    fn layout(&self) -> Result<Layout, RpcError> {
        Ok(Layout::new(self.host()?.tools_dir.clone()))
    }

    fn consent(&self) -> Result<ConsentStore, RpcError> {
        Ok(ConsentStore::new(&self.host()?.state_dir))
    }

    fn log_path(&self, name: &str) -> Result<PathBuf, RpcError> {
        Ok(self
            .host()?
            .state_dir
            .join("logs")
            .join("tools")
            .join(format!("{name}.log")))
    }

    fn fetcher(&self) -> Result<Fetcher, String> {
        #[cfg(test)]
        if let Some(t) = &self.test {
            return Ok(t.fetcher.clone());
        }
        self.fetcher
            .get_or_init(|| Fetcher::for_install().map_err(|e| e.to_string()))
            .clone()
    }

    fn fetch_url(&self, url: &str) -> String {
        #[cfg(test)]
        if let Some(t) = &self.test
            && let Some(out) = test_rewrite(&t.rewrite, url, false)
        {
            return out;
        }
        url.to_owned()
    }

    /// 고정하지 않는 번들(결정 D86)의 받기가 따라갈 수 있는 호스트: 첫 주소와 리다이렉트 마다 `unpinned::host_allowed`. 고정 해시가
    /// 있는 번들은 걸지 않는다 — 받은 바이트를 고정 해시가 보므로 어느 호스트에서 왔든 다른 파일은 설치되지 않는다.
    fn host_check(&self, name: &str) -> crate::fetch::HostCheck {
        let name = name.to_owned();
        #[cfg(test)]
        let rewrite = self
            .test
            .as_ref()
            .map(|t| t.rewrite.clone())
            .unwrap_or_default();
        Arc::new(move |url: &url::Url| {
            #[cfg(test)]
            if let Some(original) = test_rewrite(&rewrite, url.as_str(), true) {
                return crate::unpinned::host_allowed(&name, &original);
            }
            crate::unpinned::host_allowed(&name, url.as_str())
        })
    }

    /// 이 기기에서 그 패키지가 받을 것 · 실행할 것과 그 확인 값.
    fn resolve(&self, name: &str) -> Result<(ResolvedTool, Vec<String>, String), RpcError> {
        // `bin` 은 실행 링크 폴더(`$DATA/tools/bin`)와 겹친다.
        if !crate::package::valid_file_name(name) || name.len() > 256 || name == "bin" {
            return Err(RpcError::invalid_params("not a package name"));
        }
        let index = self
            .registry
            .installable_index(name)
            .map_err(|m| failed("registry", name, m))?;
        let package = index.get(name).ok_or_else(|| {
            RpcError::new(rpc_code::NOT_FOUND, "not found").with_data(json!(name))
        })?;
        let resolved = package
            .resolve(ToolTarget::current(), self.registry.overrides().get(name))
            .map_err(|e| {
                RpcError::new(code::UNSUPPORTED, e.to_string())
                    .with_data(json!({ "reason": e.reason(), "name": name }))
            })?;
        if let Some((bin, _)) = resolved
            .bin
            .iter()
            .find(|(_, b)| matches!(b, ToolBin::Python(_)))
        {
            return Err(RpcError::new(
                code::UNSUPPORTED,
                format!("bin `{bin}` runs a python script — the installer does not make launchers for it yet"),
            )
            .with_data(json!({ "reason": "bin", "name": name })));
        }
        // 고정하지 않는 번들(결정 D86)은 배포처 체크섬으로만 받는다 — 받은 파일 꼴이 아니면(최신 registry 가 정의를 바꾼 경우) 대조할
        // 길이 없으니 설치하지 않는다(「체크섬 없음」 설치 없음).
        if self.registry.pinned().is_unpinned(name) {
            let ToolSource::Files { files } = &resolved.source else {
                return Err(RpcError::new(
                    code::UNSUPPORTED,
                    "this tool's definition no longer downloads files the distributor's checksum can verify — not installing",
                )
                .with_data(json!({ "reason": "checksum", "name": name })));
            };
            // 받은 최신 registry 가 주소를 허용 밖 호스트로 바꿨으면 그 판을 설치하지 않는다(`unpinned::ALLOWED`).
            if let Some(f) = files
                .iter()
                .find(|f| !crate::unpinned::host_allowed(name, &f.url))
            {
                return Err(RpcError::new(
                    code::UNSUPPORTED,
                    format!(
                        "this tool's definition downloads from {}, which is not one of its known hosts — not installing",
                        f.url
                    ),
                )
                .with_data(json!({ "reason": "host", "name": name })));
            }
        }
        if !layout::valid_version(&resolved.version) {
            return Err(RpcError::new(
                code::UNSUPPORTED,
                format!("the version {:?} cannot be a folder name", resolved.version),
            )
            .with_data(json!({ "reason": "version", "name": name })));
        }
        let licenses = self.notes.effective(name, &package.licenses);
        Ok((resolved, licenses, index.version.clone()))
    }

    /// 확인 다이얼로그에 보일 값. 확인 기록이 덮으면 `None`.
    pub fn confirm_values(
        &self,
        resolved: &ResolvedTool,
        licenses: &[String],
        pinned: Option<&[&Artifact]>,
        checksum: ToolChecksum,
    ) -> methods::ToolConfirmRequired {
        methods::ToolConfirmRequired {
            name: resolved.name.clone(),
            version: resolved.version.clone(),
            licenses: licenses.to_vec(),
            source_domains: source_domains(resolved),
            size: pinned.map(|rows| rows.iter().map(|a| a.size).sum()),
            checksum,
            note: self.notes.get(&resolved.name).map(|n| n.note.clone()),
            rejected: None,
        }
    }

    /// 설치(또는 업데이트). 확인 · 런타임 · 같은 패키지 설치 합류를 거쳐 작업을 기다린다.
    pub async fn install(
        self: &Arc<Self>,
        grant: &ToolGrant,
        name: &str,
        version: Option<&str>,
        confirmed: Option<&methods::ToolConfirmed>,
        update_only: bool,
    ) -> Result<methods::ToolInstallResult, RpcError> {
        let host = self.host()?.clone();
        self.registry.ensure_for_install(name).await;
        let (resolved, licenses, registry_version) = self.resolve(name)?;
        if let Some(v) = version
            && v != resolved.version
        {
            return Err(RpcError::invalid_params(format!(
                "only the registry version {} can be installed",
                resolved.version
            )));
        }
        let layout = Layout::new(host.tools_dir.clone());
        let record = layout
            .read_record(name)
            .map_err(|e| failed("record", name, e))?;
        if update_only && record.is_none() {
            return Err(not_installed(name, "the tool is not installed"));
        }
        // 이미 그 판이면(그리고 쓸 수 있으면) 받지 않는다 — 확인도 묻지 않는다. 고정하지 않는 번들은 설치본보다 옛 판으로 내려가지
        // 않는다(받은 최신 registry 가 설치본보다 옛것 — 리뷰 F1. 되돌리기는 `rollback` 이다).
        if let Some(r) = &record
            && (r.current == resolved.version
                || (self.registry.pinned().is_unpinned(name)
                    && crate::unpinned::is_newer(&r.current, &resolved.version) == Some(true)))
            && entry_problem(&layout, name, r).is_none()
        {
            return Ok(methods::ToolInstallResult {
                name: name.to_owned(),
                version: r.current.clone(),
                previous: r.previous.clone(),
                outcome: InstallOutcome::AlreadyInstalled,
                checksum: r.current_entry().map_or(ToolChecksum::None, |e| e.checksum),
                task_id: None,
                joined: false,
            });
        }

        let (pinned_rows, checksum) = self.registry.integrity(&resolved);
        let pinned_owned: Option<Vec<Artifact>> =
            pinned_rows.map(|rows| rows.into_iter().cloned().collect());
        let pinned_refs: Option<Vec<&Artifact>> = pinned_owned.as_ref().map(|v| v.iter().collect());
        let mut ask = self.confirm_values(&resolved, &licenses, pinned_refs.as_deref(), checksum);
        let store = ConsentStore::new(&host.state_dir);
        let consented = store
            .get(name)
            .is_some_and(|c| consent::covers(&c, &ask.licenses, &ask.source_domains, ask.checksum));
        if !consented {
            match confirmed {
                Some(c)
                    if c.version == ask.version
                        && consent::covers(
                            &ConsentEntry {
                                licenses: c.licenses.clone(),
                                source_domains: c.source_domains.clone(),
                                version: c.version.clone(),
                                confirmed_at_ms: 0,
                                // 다이얼로그가 보인 체크섬 상태는 판이 같으면 같다(고정 표는 바이너리에 묶여 있다).
                                checksum: Some(ask.checksum),
                            },
                            &ask.licenses,
                            &ask.source_domains,
                            ask.checksum,
                        ) =>
                {
                    store
                        .record(
                            name,
                            ConsentEntry {
                                licenses: ask.licenses.clone(),
                                source_domains: ask.source_domains.clone(),
                                version: ask.version.clone(),
                                confirmed_at_ms: now_ms(),
                                checksum: Some(ask.checksum),
                            },
                        )
                        .map_err(|e| failed("consent", name, e))?;
                }
                other => {
                    ask.rejected = other.map(|_| "changed".to_owned());
                    return Err(RpcError::new(
                        code::CONFIRM_REQUIRED,
                        "confirm the license and source before installing",
                    )
                    .with_data(serde_json::to_value(&ask).unwrap_or_default()));
                }
            }
        }

        // 합류: 같은 패키지의 설치가 돌고 있으면 그 결과를 받는다.
        let existing = lock(&self.jobs).get(name).cloned();
        if let Some(job) = existing {
            return join_job(&job, &resolved.version, name).await;
        }

        let toolchain = self.find_toolchain(&host, grant, &resolved).await?;
        let resolved_version = resolved.version.clone();
        let plan = Plan {
            resolved,
            pinned: pinned_owned,
            checksum,
            licenses,
            registry_version,
            toolchain,
        };
        let (job, joined) = {
            let mut jobs = lock(&self.jobs);
            match jobs.get(name).cloned() {
                Some(job) if job.version != resolved_version => {
                    drop(jobs);
                    return Err(busy_other_version(name, &resolved_version));
                }
                Some(job) => (job, true),
                None => {
                    let job = self.start_job(&host, plan);
                    jobs.insert(name.to_owned(), Arc::clone(&job));
                    (job, false)
                }
            }
        };
        wait_job(&job, joined).await
    }

    async fn find_toolchain(
        &self,
        host: &InstallerHost,
        grant: &ToolGrant,
        resolved: &ResolvedTool,
    ) -> Result<Toolchain, RpcError> {
        let kind = resolved.kind;
        // `node:` 실행 파일은 런타임 환경의 node 로 돈다(런처가 PATH 의 node 를 부른다) — 받기 전에 node 가 있는지 본다.
        let runs_on_node = resolved.bin.values().any(|b| matches!(b, ToolBin::Node(_)));
        if !matches!(kind, PurlKind::Npm | PurlKind::Pypi) && !runs_on_node {
            return Ok(Toolchain::None);
        }
        let toolchains = Arc::clone(&host.toolchains);
        let project = grant.project().map(str::to_owned);
        let (env, base) = tokio::task::spawn_blocking(move || {
            let env = toolchains.lookup(project.as_deref());
            (env, toolchains.login_shell())
        })
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?;
        let env = env.map_err(RpcError::internal)?;
        let to = if matches!(kind, PurlKind::Npm | PurlKind::Pypi) {
            "install"
        } else {
            "run"
        };
        let missing = |runtime: &str| {
            RpcError::new(
                code::RUNTIME_MISSING,
                format!("{runtime} is needed to {to} this tool — install it with mise"),
            )
            .with_data(json!({
                "runtime": runtime,
                "hint": format!("mise use -g {runtime}"),
                "name": resolved.name,
            }))
        };
        Ok(match kind {
            PurlKind::Npm => {
                let found = runner::find_npm(&env).map_err(|m| missing(m.0))?;
                Toolchain::Npm { found, base }
            }
            PurlKind::Pypi => {
                let found = runner::find_python(&env).map_err(|m| missing(m.0))?;
                Toolchain::Python { found, base }
            }
            _ => {
                runner::find_node(&env).map_err(|m| missing(m.0))?;
                Toolchain::None
            }
        })
    }

    fn start_job(self: &Arc<Self>, host: &InstallerHost, plan: Plan) -> Arc<Job> {
        let name = plan.resolved.name.clone();
        let version = plan.resolved.version.clone();
        let (tx, rx) = watch::channel(None);
        let slot: Arc<Mutex<Option<Result<Installed, RpcError>>>> = Arc::default();
        let this = Arc::clone(self);
        let body_slot = Arc::clone(&slot);
        let title = format!("Install {name} {version}");
        let mut handle = host.tasks.spawn(title, move |ctx| async move {
            let result = this.run_install(&ctx, plan).await;
            let message = result.as_ref().err().map(|e| e.message.clone());
            *lock(&body_slot) = Some(result);
            match message {
                None => Ok(()),
                Some(m) => Err(m),
            }
        });
        let job = Arc::new(Job {
            task_id: handle.id(),
            version,
            outcome: rx,
        });
        let this = Arc::clone(self);
        let job_name = name.clone();
        tokio::spawn(async move {
            let status = handle.wait().await;
            let outcome = lock(&slot).take().unwrap_or_else(|| match status {
                TaskStatus::Cancelled => Err(RpcError::new(
                    code::CANCELLED,
                    "the install was cancelled — nothing changed",
                )
                .with_data(json!({ "name": job_name }))),
                TaskStatus::Failed { error } => Err(failed("task", &job_name, error)),
                _ => Err(RpcError::internal(
                    "the install task ended without a result",
                )),
            });
            if let Err(e) = &outcome {
                this.log(&job_name, &format!("failed: {} ({})", e.message, e.code));
            }
            lock(&this.jobs).remove(&job_name);
            let _ = tx.send(Some(outcome));
        });
        job
    }

    /// 설치 로그에 한 줄. 1 MiB 를 넘으면 `.log.1` 로 돌린다.
    fn log(&self, name: &str, line: &str) {
        let Ok(path) = self.log_path(name) else {
            return;
        };
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if fs::metadata(&path).is_ok_and(|m| m.len() > 1024 * 1024) {
            let _ = fs::rename(&path, path.with_extension("log.1"));
        }
        use std::io::Write as _;
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "[{}] {line}", now_ms());
        }
    }

    /// 작업 본문.
    async fn run_install(&self, ctx: &TaskCtx, plan: Plan) -> Result<Installed, RpcError> {
        let host = self.host()?.clone();
        let layout = Layout::new(host.tools_dir.clone());
        let name = plan.resolved.name.clone();
        let version = plan.resolved.version.clone();
        fs::create_dir_all(layout.root()).map_err(|e| failed("prepare", &name, e.to_string()))?;
        self.log(
            &name,
            &format!(
                "install {name} {version} (registry {})",
                plan.registry_version
            ),
        );

        // 다른 앱 프로세스의 설치와 하나만(잠금 파일). 기다리는 동안도 취소된다.
        let _file_lock = acquire_file_lock(&layout.lock_file(&name), Some(ctx)).await?;

        let record = layout
            .read_record(&name)
            .map_err(|e| failed("record", &name, e))?;
        if let Some(r) = &record {
            // 다른 프로세스가 먼저 그 판을 끝냈다.
            if r.current == version && entry_problem(&layout, &name, r).is_none() {
                self.log(&name, "already installed by another process");
                return Ok(Installed {
                    name,
                    version,
                    previous: r.previous.clone(),
                    outcome: InstallOutcome::AlreadyInstalled,
                    checksum: r.current_entry().map_or(ToolChecksum::None, |e| e.checksum),
                });
            }
            // 남겨 둔 이전 판이 그 판이다 — 링크만 돌린다.
            if r.previous.as_deref() == Some(&version)
                && let Some(entry) = r.versions.get(&version)
                && !layout
                    .version_dir(&name, &version)
                    .join(INSTALLING_MARK)
                    .exists()
                && layout.version_dir(&name, &version).is_dir()
            {
                let mut next = r.clone();
                next.previous = Some(r.current.clone());
                next.current = version.clone();
                layout
                    .write_record(&name, &next)
                    .map_err(|e| failed("record", &name, e))?;
                layout
                    .link_bins(&name, entry)
                    .map_err(|e| failed("link", &name, e))?;
                self.log(&name, &format!("switched to the kept version {version}"));
                return Ok(Installed {
                    name,
                    version,
                    previous: next.previous,
                    outcome: InstallOutcome::Switched,
                    checksum: entry.checksum,
                });
            }
        }

        let dir = layout.version_dir(&name, &version);
        let mut guard = DirGuard::new(dir.clone(), &layout, &name)?;
        fs::create_dir_all(&dir).map_err(|e| failed("prepare", &name, e.to_string()))?;
        fs::write(dir.join(INSTALLING_MARK), b"")
            .map_err(|e| failed("prepare", &name, e.to_string()))?;

        let (files, checksum, used) = match plan.resolved.source.clone() {
            ToolSource::Files { files } => {
                let (fetched, checksum) = self.install_files(ctx, &plan, &files, &dir).await?;
                (fetched, checksum, Used::None)
            }
            ToolSource::Npm { package, extra } => {
                let (checksum, node) = self.install_npm(ctx, &plan, &package, &extra, &dir).await?;
                (pinned_files(&plan), checksum, Used::Node(node))
            }
            ToolSource::Pypi { package, extra } => {
                let (checksum, python) = self
                    .install_pypi(ctx, &plan, &package, &extra, &dir)
                    .await?;
                (pinned_files(&plan), checksum, Used::Python(python))
            }
        };

        // 패치(결정 D71 — java-debug 를 127.0.0.1 에만). 받은 jar 를 바꾸고 결과를 고정 해시와 대조한다 — 다르거나 고정 행이
        // 없으면 설치가 실패한다(원본을 쓰지 않는다).
        if let Some(line) = apply_patch(&dir, &name, &version, self.registry.pinned())
            .map_err(|e| failed("patch", &name, e))?
        {
            self.log(&name, &line);
        }

        // 덮어쓰기 정의의 런처(jdtls — 15-m4-plan.md M4-18). 실행 파일을 고르기 전에 둔다.
        let launchers = self
            .registry
            .overrides()
            .get(&name)
            .map(|o| o.launcher.clone())
            .unwrap_or_default();
        write_launchers(&dir, &launchers).map_err(|e| failed("bin", &name, e))?;

        // 위임(`node:` · `pyvenv:`)의 런처. 실행 파일을 고르기 전에 둔다.
        let generated =
            delegate_launchers(&dir, &plan.resolved.bin).map_err(|e| failed("bin", &name, e))?;
        write_launchers(&dir, &generated).map_err(|e| failed("bin", &name, e))?;
        commonjs_scope(&dir, &plan.resolved.bin).map_err(|e| failed("bin", &name, e))?;

        // 실행 파일.
        let mut bins = BTreeMap::new();
        for (bin, at) in &plan.resolved.bin {
            let rel = match at {
                ToolBin::Path(p) => {
                    // Windows 에서 런처를 가리키는 실행 파일은 그 `.cmd` 다.
                    let p = if cfg!(windows) && launchers.contains_key(p) {
                        format!("{p}.cmd")
                    } else {
                        p.clone()
                    };
                    extract::make_executable(&dir, &p)
                        .map_err(|e| failed("bin", &name, e.to_string()))?;
                    p
                }
                ToolBin::Npm(n) => npm_bin(n),
                ToolBin::Pypi(n) => venv_bin(n),
                ToolBin::Python(_) => {
                    return Err(failed("bin", &name, "python launchers are not supported"));
                }
                ToolBin::Exec(p) => {
                    extract::make_executable(&dir, p)
                        .map_err(|e| failed("bin", &name, e.to_string()))?;
                    p.clone()
                }
                ToolBin::Node(_) | ToolBin::Pyvenv(_) => {
                    let rel = launcher_path(bin);
                    extract::make_executable(&dir, &rel)
                        .map_err(|e| failed("bin", &name, e.to_string()))?;
                    rel
                }
            };
            if !dir.join(&rel).is_file() {
                return Err(failed(
                    "bin",
                    &name,
                    format!("{bin} ({rel}) is not in the install folder"),
                ));
            }
            bins.insert(bin.clone(), rel);
        }

        for (share, src) in &plan.resolved.share {
            if !dir.join(src).exists() {
                // 설치는 그대로 끝낸다 — 그 `share` 를 찾는 쪽(jdtls 의 bundles)이 「다시 설치」 를 본다.
                self.log(
                    &name,
                    &format!("share {share} ({src}) is not in the install folder"),
                );
            }
        }
        let _ = fs::remove_file(dir.join(INSTALLING_MARK));
        let entry = InstalledVersion {
            version: version.clone(),
            kind: plan.resolved.kind,
            registry_version: plan.registry_version.clone(),
            source_urls: source_urls(&plan.resolved),
            files,
            checksum,
            licenses: plan.licenses.clone(),
            size: dir_size(&dir),
            installed_at_ms: now_ms(),
            bins,
            shares: plan.resolved.share.clone(),
            python: match &used {
                Used::Python(p) => Some(p.clone()),
                _ => None,
            },
            node: match &used {
                Used::Node(n) => Some(n.clone()),
                _ => None,
            },
        };

        // 기록 → 링크 → 남길 것 밖의 판 지우기. 기록을 쓴 뒤로는 되돌리지 않는다.
        let mut next = match record {
            Some(mut r) => {
                if r.current != version {
                    r.previous = Some(r.current.clone());
                }
                r.current = version.clone();
                r.versions.insert(version.clone(), entry.clone());
                r
            }
            None => InstallRecord::new(&name, entry.clone()),
        };
        let keep: BTreeSet<String> = [Some(next.current.clone()), next.previous.clone()]
            .into_iter()
            .flatten()
            .collect();
        next.versions.retain(|v, _| keep.contains(v));
        layout
            .write_record(&name, &next)
            .map_err(|e| failed("record", &name, e))?;
        guard.commit();
        layout
            .link_bins(&name, &entry)
            .map_err(|e| failed("link", &name, e))?;
        remove_other_versions(&layout, &name, &keep);
        self.log(
            &name,
            &format!("installed {name} {version} (checksum {checksum:?})"),
        );
        ctx.report(TaskProgress {
            done: 1,
            total: Some(1),
            message: Some("installed".into()),
        });
        Ok(Installed {
            name,
            version,
            previous: next.previous,
            outcome: InstallOutcome::Installed,
            checksum,
        })
    }

    /// github · generic: 파일을 받아 고정 해시와 대조하고 푼다.
    async fn install_files(
        &self,
        ctx: &TaskCtx,
        plan: &Plan,
        files: &[crate::package::ToolDownload],
        dir: &Path,
    ) -> Result<(Vec<FetchedFile>, ToolChecksum), RpcError> {
        let name = &plan.resolved.name;
        let mut fetcher = self.fetcher().map_err(|e| failed("download", name, e))?;
        // 배포처 체크섬으로 받는 번들(결정 D86)은 정의의 주소뿐 아니라 리다이렉트 마다 허용 호스트를 본다(M7-34 — 리다이렉트를 따라간
        // 서버가 파일과 체크섬을 함께 내면 대조가 지나므로).
        if plan.checksum == ToolChecksum::Vendor {
            fetcher = fetcher.only_hosts(self.host_check(name));
        }
        let downloads = dir.parent().unwrap_or(dir).join(format!(
            ".download-{}-{}",
            layout::version_dir_name(&plan.resolved.version),
            std::process::id()
        ));
        let _downloads_guard = RemoveOnDrop(downloads.clone());
        fs::create_dir_all(&downloads).map_err(|e| failed("download", name, e.to_string()))?;
        let total: Option<u64> = plan
            .pinned
            .as_ref()
            .map(|rows| rows.iter().map(|a| a.size).sum());
        let mut done: u64 = 0;
        let mut remaining = self.limits.download;
        let mut fetched = Vec::new();
        let mut unpacker = Unpacker::new(dir.to_path_buf(), self.limits.unpacked);
        for f in files {
            let path = downloads.join(&f.name);
            let mut out = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|e| failed("download", name, e.to_string()))?;
            // 배포처 체크섬(결정 D86)은 받기 전에 얻는다 — 못 얻으면 큰 파일을 받지 않고 설치하지 않는다.
            let expected = match plan.checksum {
                ToolChecksum::Vendor => Some(
                    crate::unpinned::expected_sha256(&fetcher, &self.fetch_url(&f.url))
                        .await
                        .map_err(|m| failed("checksum", name, m))?,
                ),
                ToolChecksum::Pinned | ToolChecksum::None => None,
            };
            self.log(name, &format!("download {}", f.url));
            let got = fetcher
                .download(&self.fetch_url(&f.url), &mut out, remaining, |n| {
                    done += n;
                    ctx.report(TaskProgress {
                        done,
                        total,
                        message: Some(f.name.clone()),
                    });
                })
                .await
                .map_err(|e| match e {
                    FetchError::HostNotAllowed(host) => failed(
                        "download",
                        name,
                        format!(
                            "the download of {} was redirected to {host}, which is not one of this tool's known hosts — not installing",
                            f.name
                        ),
                    ),
                    FetchError::TooLarge { .. } => failed(
                        "download",
                        name,
                        format!("the download is larger than {} bytes", self.limits.download),
                    ),
                    e => failed("download", name, e.to_string()),
                })?;
            #[cfg(test)]
            if let Some(t) = &self.test
                && let Some(hook) = &t.after_download
            {
                hook(&path);
            }
            remaining = remaining.saturating_sub(got.size);
            // ⓐ 고정 해시(기본 번들). ⓑ registry 의 체크섬은 Mason 패키지 정의에 칸이 없어(M4-03 — 체크섬은 릴리스 산출물 단위뿐)
            // 볼 것이 없다. 둘 다 없으면 「체크섬 없음」 으로 기록한다.
            if let Some(rows) = &plan.pinned {
                check_pinned(rows, f, &got.sha256).map_err(|m| failed("checksum", name, m))?;
            }
            if let Some(expected) = &expected
                && *expected != got.sha256
            {
                return Err(failed(
                    "checksum",
                    name,
                    format!(
                        "{} has SHA-256 {} but the distributor's checksum is {expected} — not installing",
                        f.name, got.sha256
                    ),
                ));
            }
            unpacker
                .unpack(out, &f.name, f.format, f.dest.as_deref())
                .map_err(|e| failed("unpack", name, e.to_string()))?;
            let _ = fs::remove_file(&path);
            fetched.push(FetchedFile {
                name: f.name.clone(),
                url: f.url.clone(),
                sha256: got.sha256,
                size: got.size,
            });
        }
        unpacker
            .finish()
            .map_err(|e| failed("unpack", name, e.to_string()))?;
        Ok((fetched, plan.checksum))
    }

    /// npm: 설치 폴더에 `npm install --prefix …` 하고 `package-lock.json` 의 `integrity` 를 고정 값과 대조한다.
    async fn install_npm(
        &self,
        ctx: &TaskCtx,
        plan: &Plan,
        package: &crate::package::ToolPackageSpec,
        extra: &[crate::package::ToolPackageSpec],
        dir: &Path,
    ) -> Result<(ToolChecksum, UsedRuntime), RpcError> {
        let name = &plan.resolved.name;
        let Toolchain::Npm { found, base } = &plan.toolchain else {
            return Err(RpcError::internal("npm package without npm"));
        };
        // 실제 경로로 준다 — `--prefix` 와 cwd 가 링크(macOS 의 `/var` → `/private/var`)로 갈리면 npm 이 lock 의 키를 상대 경로로 적는다.
        let dir = &fs::canonicalize(dir).map_err(|e| failed("prepare", name, e.to_string()))?;
        // 사용자 · 전역 설정 자리에 빈 파일을 준다(npm 은 같은 파일을 두 자리에 받지 않는다).
        let user_rc = dir.join(".pitwall-npmrc-user");
        let global_rc = dir.join(".pitwall-npmrc-global");
        for rc in [&user_rc, &global_rc] {
            fs::write(rc, b"").map_err(|e| failed("prepare", name, e.to_string()))?;
        }
        let mut args: Vec<OsString> = ["install", "--prefix"].iter().map(OsString::from).collect();
        args.push(dir.as_os_str().to_owned());
        for a in [
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-update-notifier",
            "--registry",
            runner::NPM_REGISTRY,
        ] {
            args.push(a.into());
        }
        args.push("--userconfig".into());
        args.push(user_rc.as_os_str().to_owned());
        args.push("--globalconfig".into());
        args.push(global_rc.as_os_str().to_owned());
        args.push("--".into());
        for spec in std::iter::once(package).chain(extra) {
            args.push(npm_spec(spec).into());
        }
        let env = runner::install_env(base, &found.dirs);
        ctx.report(TaskProgress {
            done: 0,
            total: None,
            message: Some("npm install".into()),
        });
        self.log(
            name,
            &format!("run {} {}", found.program.display(), show_args(&args)),
        );
        let ran = runner::run(&found.program, &args, dir, &env)
            .await
            .map_err(|e| failed("npm", name, e))?;
        self.log(name, &ran.output);
        let _ = fs::remove_file(&user_rc);
        let _ = fs::remove_file(&global_rc);
        if !ran.success {
            return Err(failed(
                "npm",
                name,
                format!("npm install failed (exit {:?})", ran.code),
            ));
        }
        let checksum = match &plan.pinned {
            None => ToolChecksum::None,
            Some(rows) => {
                check_npm_lock(dir, rows).map_err(|e| failed("checksum", name, e))?;
                ToolChecksum::Pinned
            }
        };
        Ok((
            checksum,
            UsedRuntime {
                path: found.runtime.clone(),
                version: None,
            },
        ))
    }

    /// pypi: 설치 폴더에 venv 를 만들고 `pip install --only-binary=:all: …`(고정 해시가 있으면 `--require-hashes`).
    async fn install_pypi(
        &self,
        ctx: &TaskCtx,
        plan: &Plan,
        package: &crate::package::ToolPackageSpec,
        extra: &[crate::package::ToolPackageSpec],
        dir: &Path,
    ) -> Result<(ToolChecksum, UsedRuntime), RpcError> {
        let name = &plan.resolved.name;
        let Toolchain::Python { found, base } = &plan.toolchain else {
            return Err(RpcError::internal("pypi package without python"));
        };
        let dir = &fs::canonicalize(dir).map_err(|e| failed("prepare", name, e.to_string()))?;
        let mut env = runner::install_env(base, &found.dirs);
        // `--isolated` 도 시스템(GLOBAL) · SITE 설정 파일은 읽는다 — 빈 장치를 설정 파일로 준다(ensurepip 과 같은 방법, 리뷰 F8).
        // 지우는 `PIP_*` 를 뺀 뒤에 넣는다.
        env.insert(
            OsString::from("PIP_CONFIG_FILE"),
            OsString::from(if cfg!(windows) { "nul" } else { "/dev/null" }),
        );
        let venv = dir.join("venv");
        ctx.report(TaskProgress {
            done: 0,
            total: None,
            message: Some("python -m venv".into()),
        });
        let venv_args: Vec<OsString> = vec![
            "-I".into(),
            "-m".into(),
            "venv".into(),
            venv.as_os_str().to_owned(),
        ];
        self.log(
            name,
            &format!("run {} {}", found.program.display(), show_args(&venv_args)),
        );
        let ran = runner::run(&found.program, &venv_args, dir, &env)
            .await
            .map_err(|e| failed("venv", name, e))?;
        self.log(name, &ran.output);
        if !ran.success {
            return Err(failed(
                "venv",
                name,
                format!("python -m venv failed (exit {:?})", ran.code),
            ));
        }
        let venv_python = dir.join(venv_python());
        let mut args: Vec<OsString> = [
            "-I",
            "-m",
            "pip",
            "install",
            "--isolated",
            "--no-input",
            "--disable-pip-version-check",
            "--only-binary=:all:",
            "--index-url",
            runner::PYPI_INDEX,
        ]
        .iter()
        .map(OsString::from)
        .collect();
        let checksum = match &plan.pinned {
            Some(rows) => {
                let file = dir.join(".pitwall-requirements.txt");
                fs::write(&file, requirements(rows))
                    .map_err(|e| failed("prepare", name, e.to_string()))?;
                args.push("--require-hashes".into());
                args.push("-r".into());
                args.push(file.as_os_str().to_owned());
                args.push("--".into());
                ToolChecksum::Pinned
            }
            None => {
                args.push("--".into());
                for spec in std::iter::once(package).chain(extra) {
                    args.push(pip_spec(spec).into());
                }
                ToolChecksum::None
            }
        };
        ctx.report(TaskProgress {
            done: 0,
            total: None,
            message: Some("pip install".into()),
        });
        self.log(
            name,
            &format!("run {} {}", venv_python.display(), show_args(&args)),
        );
        let ran = runner::run(&venv_python, &args, dir, &env)
            .await
            .map_err(|e| failed("pip", name, e))?;
        self.log(name, &ran.output);
        let _ = fs::remove_file(dir.join(".pitwall-requirements.txt"));
        if !ran.success {
            return Err(failed(
                "pip",
                name,
                format!("pip install failed (exit {:?})", ran.code),
            ));
        }
        // venv 를 만든 python 의 실제 경로(mise shim 이 아니라 그 뒤의 인터프리터).
        let real = fs::canonicalize(&venv_python).unwrap_or_else(|_| found.runtime.clone());
        let version = python_version(&venv.join("pyvenv.cfg"));
        Ok((
            checksum,
            UsedRuntime {
                path: real,
                version,
            },
        ))
    }

    /// 되돌리기: 이전 판으로 기록 · 링크를 돌린다.
    pub async fn rollback(
        &self,
        _grant: &ToolGrant,
        name: &str,
    ) -> Result<InstallRecord, RpcError> {
        let layout = self.layout()?;
        let _busy = self.mark_busy(name)?;
        let _file_lock = acquire_file_lock(&layout.lock_file(name), None).await?;
        let record = layout
            .read_record(name)
            .map_err(|e| failed("record", name, e))?
            .ok_or_else(|| not_installed(name, "the tool is not installed"))?;
        let Some(prev) = record.previous.clone() else {
            return Err(not_installed(
                name,
                "there is no previous version to roll back to",
            ));
        };
        let entry = record
            .versions
            .get(&prev)
            .cloned()
            .ok_or_else(|| not_installed(name, "the previous version is missing"))?;
        if !layout.version_dir(name, &prev).is_dir() {
            return Err(not_installed(
                name,
                "the previous version's folder is missing",
            ));
        }
        let mut next = record.clone();
        next.previous = Some(record.current.clone());
        next.current = prev.clone();
        layout
            .write_record(name, &next)
            .map_err(|e| failed("record", name, e))?;
        layout
            .link_bins(name, &entry)
            .map_err(|e| failed("link", name, e))?;
        self.log(name, &format!("rolled back to {prev}"));
        Ok(next)
    }

    /// 제거: 쓰는 서버를 멈춘 뒤 기록 · 링크 · 폴더를 지운다. 확인 기록은 남긴다(다시 설치할 때 묻지 않는다).
    pub async fn uninstall(&self, _grant: &ToolGrant, name: &str) -> Result<(), RpcError> {
        let layout = self.layout()?;
        let _busy = self.mark_busy(name)?;
        if layout
            .read_record(name)
            .map_err(|e| failed("record", name, e))?
            .is_none()
        {
            return Err(not_installed(name, "the tool is not installed"));
        }
        let users = Arc::clone(&self.users.read().unwrap_or_else(PoisonError::into_inner));
        users.stop(name).await;
        let _file_lock = acquire_file_lock(&layout.lock_file(name), None).await?;
        let _ = fs::remove_file(layout.record_path(name));
        layout.unlink_bins(name);
        let dir = layout.package_dir(name);
        if !layout::is_child_of(&dir, layout.root()) {
            return Err(failed("remove", name, "not a package folder"));
        }
        tokio::task::spawn_blocking(move || fs::remove_dir_all(dir))
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?
            .map_err(|e| failed("remove", name, e.to_string()))?;
        self.log(name, "uninstalled");
        Ok(())
    }

    /// 같은 프로세스에서 설치 작업이 돌거나 다른 되돌리기 · 제거가 돌면 [`code::BUSY`].
    fn mark_busy(&self, name: &str) -> Result<BusyGuard<'_>, RpcError> {
        if !crate::package::valid_file_name(name) {
            return Err(RpcError::invalid_params("not a package name"));
        }
        if lock(&self.jobs).contains_key(name) {
            return Err(busy(name));
        }
        if !lock(&self.busy).insert(name.to_owned()) {
            return Err(busy(name));
        }
        Ok(BusyGuard {
            owner: self,
            name: name.to_owned(),
        })
    }

    /// 설치 기록(없으면 `None`).
    pub fn record(&self, name: &str) -> Result<Option<InstallRecord>, RpcError> {
        self.layout()?
            .read_record(name)
            .map_err(|e| failed("record", name, e))
    }

    /// 설치 기록이 있는 패키지와 그 기록(읽지 못했으면 까닭).
    pub fn installed(&self) -> Result<Vec<InstalledEntry>, RpcError> {
        let layout = self.layout()?;
        Ok(layout
            .packages()
            .into_iter()
            .map(|n| {
                let r = layout
                    .read_record(&n)
                    .and_then(|r| r.ok_or_else(|| "no install record".to_owned()));
                (n, r)
            })
            .collect())
    }

    pub fn problem_of(&self, name: &str, record: &InstallRecord) -> Option<String> {
        let layout = self.layout().ok()?;
        entry_problem(&layout, name, record)
    }

    /// 도는 설치(이름 → 판, 작업 id).
    pub fn running(&self) -> BTreeMap<String, (String, u64)> {
        lock(&self.jobs)
            .iter()
            .map(|(n, j)| (n.clone(), (j.version.clone(), j.task_id)))
            .collect()
    }

    pub fn read_log(&self, name: &str) -> Result<Option<String>, RpcError> {
        if !crate::package::valid_file_name(name) {
            return Err(RpcError::invalid_params("not a package name"));
        }
        let path = self.log_path(name)?;
        match fs::read(&path) {
            Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(RpcError::internal(e.to_string())),
        }
    }

    pub fn consent_store(&self) -> Result<ConsentStore, RpcError> {
        self.consent()
    }
}

struct BusyGuard<'a> {
    owner: &'a ToolsInstaller,
    name: String,
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        lock(&self.owner.busy).remove(&self.name);
    }
}

enum Used {
    None,
    Node(UsedRuntime),
    Python(UsedRuntime),
}

/// 도는 같은 패키지의 설치에 합류한다 — 판이 같을 때만(리뷰 F9 — 다른 판을 확인한 창이 옛 판의 결과를 받지 않게).
async fn join_job(
    job: &Job,
    version: &str,
    name: &str,
) -> Result<methods::ToolInstallResult, RpcError> {
    if job.version != version {
        return Err(busy_other_version(name, version));
    }
    wait_job(job, true).await
}

fn busy_other_version(name: &str, version: &str) -> RpcError {
    RpcError::new(
        code::BUSY,
        "another version of this tool is being installed",
    )
    .with_data(json!({ "name": name, "version": version }))
}

async fn wait_job(job: &Job, joined: bool) -> Result<methods::ToolInstallResult, RpcError> {
    let mut rx = job.outcome.clone();
    let outcome = rx
        .wait_for(Option::is_some)
        .await
        .map_err(|_| RpcError::internal("the install task went away"))?
        .clone()
        .unwrap_or_else(|| Err(RpcError::internal("no install result")));
    let installed = outcome?;
    Ok(methods::ToolInstallResult {
        name: installed.name,
        version: installed.version,
        previous: installed.previous,
        outcome: installed.outcome,
        checksum: installed.checksum,
        task_id: Some(job.task_id),
        joined,
    })
}

/// 지금 판을 쓸 수 없는 까닭(없으면 `None`).
fn entry_problem(layout: &Layout, name: &str, record: &InstallRecord) -> Option<String> {
    let Some(entry) = record.current_entry() else {
        return Some("the install record has no current version".into());
    };
    let dir = layout.version_dir(name, &entry.version);
    if !dir.is_dir() || dir.join(INSTALLING_MARK).exists() {
        return Some("the install folder is missing or unfinished".into());
    }
    if let Some(p) = &entry.python
        && !p.path.exists()
    {
        return Some(format!(
            "the python that made its environment is gone ({})",
            p.path.display()
        ));
    }
    for (bin, rel) in &entry.bins {
        if !dir.join(rel).is_file() {
            return Some(format!("{bin} is missing from the install folder"));
        }
    }
    None
}

/// 남길 판 밖의 폴더(이전 설치의 판 · 남은 조각)를 지운다.
fn remove_other_versions(layout: &Layout, name: &str, keep: &BTreeSet<String>) {
    let keep_dirs: BTreeSet<String> = keep.iter().map(|v| layout::version_dir_name(v)).collect();
    let Ok(entries) = fs::read_dir(layout.package_dir(name)) else {
        return;
    };
    let package_dir = layout.package_dir(name);
    for e in entries.filter_map(Result::ok) {
        let file_name = e.file_name().to_string_lossy().into_owned();
        if file_name == layout::RECORD_FILE || keep_dirs.contains(&file_name) {
            continue;
        }
        // 잠금 아래이고 이 설치의 받기 폴더는 이미 지웠다 — 남은 `.download-*` 는 죽은 설치의 것이다(리뷰 F6).
        let path = e.path();
        let is_dir = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
        if is_dir && layout::is_child_of(&path, &package_dir) {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

/// 잠금 파일을 잡는다. 다른 프로세스가 잡고 있으면 기다린다(작업이면 취소로 멈춘다, 아니면 [`code::BUSY`]).
async fn acquire_file_lock(path: &Path, ctx: Option<&TaskCtx>) -> Result<fs::File, RpcError> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| RpcError::internal(e.to_string()))?;
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(|e| RpcError::internal(format!("cannot open the install lock: {e}")))?;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(fs::TryLockError::WouldBlock) => {
                let Some(ctx) = ctx else {
                    let name = path
                        .file_stem()
                        .map(|s| s.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    return Err(busy(&name));
                };
                ctx.report(TaskProgress {
                    done: 0,
                    total: None,
                    message: Some("waiting for another install".into()),
                });
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(fs::TryLockError::Error(e)) => {
                return Err(RpcError::internal(format!("cannot lock: {e}")));
            }
        }
    }
}

/// 새 판의 폴더: 끝내지 못하면(실패 · 취소로 future 가 버려짐) 지운다.
struct DirGuard {
    dir: PathBuf,
    committed: bool,
}

impl DirGuard {
    /// `dir` 이 이미 있으면(같은 판을 다시 설치 · 남은 조각) 먼저 지운다. `dir` 은 그 패키지 폴더의 바로 아래 자식이어야 한다 —
    /// 아니면 아무것도 지우지 않고 실패한다(리뷰 F2 — 판 `..` 이 `$DATA/tools` 를 지우지 않게).
    fn new(dir: PathBuf, layout: &Layout, name: &str) -> Result<Self, RpcError> {
        if !layout::is_child_of(&dir, &layout.package_dir(name))
            || !layout::is_child_of(&layout.package_dir(name), layout.root())
        {
            return Err(failed(
                "prepare",
                name,
                format!("{} is not a version folder of {name}", dir.display()),
            ));
        }
        if fs::symlink_metadata(&dir).is_ok() {
            fs::remove_dir_all(&dir).map_err(|e| failed("prepare", name, e.to_string()))?;
        }
        Ok(DirGuard {
            dir,
            committed: false,
        })
    }

    fn commit(&mut self) {
        self.committed = true;
    }
}

impl Drop for DirGuard {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}

struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn source_urls(resolved: &ResolvedTool) -> Vec<String> {
    match &resolved.source {
        ToolSource::Files { files } => files.iter().map(|f| f.url.clone()).collect(),
        ToolSource::Npm { .. } => vec![runner::NPM_REGISTRY.to_owned()],
        ToolSource::Pypi { .. } => vec![runner::PYPI_INDEX.to_owned()],
    }
}

fn pinned_files(plan: &Plan) -> Vec<FetchedFile> {
    plan.pinned
        .iter()
        .flatten()
        .map(|a| FetchedFile {
            name: a.name.clone(),
            url: a.url.clone(),
            sha256: a.sha256.clone(),
            size: a.size,
        })
        .collect()
}

fn npm_spec(spec: &crate::package::ToolPackageSpec) -> String {
    match &spec.version {
        Some(v) => format!("{}@{v}", spec.name),
        None => spec.name.clone(),
    }
}

fn pip_spec(spec: &crate::package::ToolPackageSpec) -> String {
    match &spec.version {
        Some(v) => format!("{}=={v}", spec.name),
        None => spec.name.clone(),
    }
}

/// `--require-hashes` 의 해시 파일: 배포마다 `이름==판 --hash=sha256:…`(그 대상과 `any` 의 휠 해시 모두).
fn requirements(rows: &[Artifact]) -> String {
    let mut by_dist: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    for a in rows {
        let (Some(dist), Some(ver)) = (&a.dist, &a.dist_version) else {
            continue;
        };
        by_dist
            .entry((normalize_pypi(dist), ver.clone()))
            .or_default()
            .insert(a.sha256.clone());
    }
    let mut out = String::new();
    for ((dist, ver), hashes) in by_dist {
        out.push_str(&format!("{dist}=={ver}"));
        for h in hashes {
            out.push_str(&format!(" --hash=sha256:{h}"));
        }
        out.push('\n');
    }
    out
}

/// `package-lock.json` 의 `packages["node_modules/<이름>"]` 의 판 · `integrity` 가 고정 값과 같은가.
fn check_npm_lock(dir: &Path, rows: &[Artifact]) -> Result<(), String> {
    let path = dir.join("package-lock.json");
    let meta = fs::metadata(&path).map_err(|e| format!("package-lock.json: {e}"))?;
    if meta.len() > 32 * 1024 * 1024 {
        return Err("package-lock.json is too large".into());
    }
    let lock: serde_json::Value =
        serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| format!("package-lock.json: {e}"))?;
    // 루트와 고정 행의 배포 밖에 항목이 있으면(고정하지 않은 의존이 범위 판으로 풀렸다) 고정 밖이다(리뷰 F4).
    let allowed: BTreeSet<String> = std::iter::once(String::new())
        .chain(
            rows.iter()
                .filter_map(|a| a.dist.as_ref().map(|d| format!("node_modules/{d}"))),
        )
        .collect();
    if let Some(packages) = lock.get("packages").and_then(serde_json::Value::as_object)
        && let Some(extra) = packages.keys().find(|k| !allowed.contains(*k))
    {
        return Err(format!(
            "package-lock.json has {extra} which has no pinned integrity"
        ));
    }
    for a in rows {
        let (Some(dist), Some(ver)) = (&a.dist, &a.dist_version) else {
            continue;
        };
        let entry = lock
            .get("packages")
            .and_then(|p| p.get(format!("node_modules/{dist}")))
            .ok_or_else(|| {
                let keys: Vec<&str> = lock
                    .get("packages")
                    .and_then(serde_json::Value::as_object)
                    .map(|m| m.keys().take(8).map(String::as_str).collect())
                    .unwrap_or_default();
                format!("{dist} is not in package-lock.json (it has {keys:?})")
            })?;
        let got_version = entry.get("version").and_then(serde_json::Value::as_str);
        let got_integrity = entry.get("integrity").and_then(serde_json::Value::as_str);
        if got_version != Some(ver.as_str()) {
            return Err(format!(
                "{dist} is {got_version:?} in package-lock.json but {ver} is pinned"
            ));
        }
        if got_integrity != a.integrity.as_deref() {
            return Err(format!(
                "{dist} {ver} has integrity {got_integrity:?} but another is pinned"
            ));
        }
    }
    Ok(())
}

fn npm_bin(name: &str) -> String {
    if cfg!(windows) {
        format!("node_modules/.bin/{name}.cmd")
    } else {
        format!("node_modules/.bin/{name}")
    }
}

fn venv_bin(name: &str) -> String {
    if cfg!(windows) {
        format!("venv/Scripts/{name}.exe")
    } else {
        format!("venv/bin/{name}")
    }
}

fn venv_python() -> &'static str {
    if cfg!(windows) {
        "venv/Scripts/python.exe"
    } else {
        "venv/bin/python"
    }
}

/// `pyvenv.cfg` 의 `version`(3.11 까지) · `version_info`(3.12 부터).
fn python_version(cfg: &Path) -> Option<String> {
    let text = fs::read_to_string(cfg).ok()?;
    text.lines().find_map(|line| {
        let (k, v) = line.split_once('=')?;
        let k = k.trim();
        (k == "version" || k == "version_info").then(|| v.trim().to_owned())
    })
}

/// 로그에 싣는 인자(경로는 그대로 — 환경 값은 싣지 않는다).
fn show_args(args: &[OsString]) -> String {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(" ")
}

/// 받은 파일 하나를 고정 표와 대조한다: (저장 이름, 주소)가 같은 행의 SHA-256 과 같아야 한다. 행이 없거나 다르면 그 설치 전체가
/// 실패다(결정 M4-D17). `rows` 는 `Pinned::pinned_for` 가 받을 파일 전부를 덮을 때만 주므로 「행이 없다」 는 설치 경로로는 닿지
/// 않는 방어선이다 — 그래서 이 함수를 따로 시험한다.
fn check_pinned(
    rows: &[Artifact],
    f: &crate::package::ToolDownload,
    sha256: &str,
) -> Result<(), String> {
    match rows.iter().find(|a| a.name == f.name && a.url == f.url) {
        Some(a) if a.sha256 == sha256 => Ok(()),
        Some(a) => Err(format!(
            "{} has SHA-256 {sha256} but {} is pinned",
            f.name, a.sha256
        )),
        None => Err(format!("{} has no pinned hash", f.name)),
    }
}

/// 위임 실행 파일(`node:` · `pyvenv:`)의 런처 자리(설치 폴더 기준). Windows 는 그 `.cmd` 다.
/// 그 패키지에 패치([`crate::patches`])가 있으면 설치 폴더의 파일을 바꾼다. 패치가 없으면 `None`, 바꿨으면 로그 줄.
///
/// 실패(설치 전체가 실패한다): 그 판의 `[[patched]]` 행이 없다(「최신」 모드의 다른 판 등), 파일이 없거나 평범한 파일이 아니다,
/// 받은 파일의 해시가 행과 다르다, 바꾼 결과의 해시가 행과 다르다. 바꾼 jar 옆에 수정 고지(EPL-1.0)를 쓴다.
pub(crate) fn apply_patch(
    dir: &Path,
    name: &str,
    version: &str,
    pinned: &crate::pinned::Pinned,
) -> Result<Option<String>, String> {
    let Some(set) = crate::patches::for_package(name) else {
        return Ok(None);
    };
    let Some(row) = pinned
        .patched_for(name, version)
        .filter(|r| r.patch == set.name)
    else {
        return Err(format!(
            "{name} {version} has no pinned result for the patch {} — Pitwall installs it only patched",
            set.name
        ));
    };
    if row
        .file
        .split('/')
        .any(|s| s.is_empty() || s == "." || s == "..")
        || row.file.starts_with('/')
    {
        return Err(format!(
            "patch file {} is not a plain relative path",
            row.file
        ));
    }
    let path = dir.join(&row.file);
    let meta = fs::symlink_metadata(&path).map_err(|e| format!("{}: {e}", row.file))?;
    if !meta.is_file() {
        return Err(format!("{} is not a plain file", row.file));
    }
    let input = fs::read(&path).map_err(|e| format!("{}: {e}", row.file))?;
    let got = crate::patches::sha256_hex(&input);
    if got != row.sha256 {
        return Err(format!(
            "{} has SHA-256 {got}, the patch is for {}",
            row.file, row.sha256
        ));
    }
    let output = crate::patches::patch_jar(&input, set)?;
    let patched = crate::patches::sha256_hex(&output);
    if patched != row.patched_sha256 {
        return Err(format!(
            "the patched {} has SHA-256 {patched}, the pinned result is {}",
            row.file, row.patched_sha256
        ));
    }
    let tmp = path.with_file_name(format!(
        "{}.pitwall-patch",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("patched")
    ));
    fs::write(&tmp, &output).map_err(|e| format!("{}: {e}", tmp.display()))?;
    fs::rename(&tmp, &path).map_err(|e| format!("{}: {e}", row.file))?;
    let notice = path
        .parent()
        .map(|p| p.join(set.notice_name))
        .ok_or_else(|| format!("{} has no folder", row.file))?;
    fs::write(&notice, set.notice).map_err(|e| format!("{}: {e}", notice.display()))?;
    Ok(Some(format!(
        "patched {} with {} ({} -> {patched})",
        row.file, set.name, row.sha256
    )))
}

fn launcher_path(bin: &str) -> String {
    let rel = format!("{LAUNCHER_DIR}/{bin}");
    if cfg!(windows) {
        format!("{rel}.cmd")
    } else {
        rel
    }
}

/// 위임 런처를 두는 폴더(설치 폴더 기준).
const LAUNCHER_DIR: &str = "pitwall-bin";

/// `node:` 실행 파일이 있는 설치 폴더에 `{"type": "commonjs"}` 인 `package.json` 을 둔다(설치 폴더 꼭대기에 없을 때만). Node 는
/// `.js` 를 그 파일에서 가장 가까운 위쪽 `package.json` 의 `type` 으로 읽는다 — js-debug 처럼 `package.json` 없이 배포된 스크립트는
/// 설치 폴더 바깥(`$DATA` 의 위 — 사람의 홈 등)에 `"type": "module"` 인 파일이 있으면 ESM 으로 읽혀 바로 끝난다(M6-19 dap-live 가
/// 저장소 안 `target/` 에서 겪었다). 받은 파일은 건드리지 않는다.
fn commonjs_scope(dir: &Path, bins: &BTreeMap<String, ToolBin>) -> Result<(), String> {
    if !bins.values().any(|b| matches!(b, ToolBin::Node(_))) {
        return Ok(());
    }
    let file = dir.join("package.json");
    if fs::symlink_metadata(&file).is_ok() {
        return Ok(());
    }
    fs::write(&file, "{ \"type\": \"commonjs\" }\n").map_err(|e| format!("package.json: {e}"))
}

/// `node:` · `pyvenv:` 실행 파일의 런처(17-m6-plan.md M6-16 ③). 키는 [`write_launchers`] 의 경로(Windows 의 `.cmd` 를 뺀 것)다.
/// 설치 폴더의 절대 경로를 박는다 — 실행 링크(`$DATA/tools/bin/<이름>`)로 불려도 같은 파일을 가리키게.
/// - `node:` — PATH 의 node 로 그 스크립트를 돌린다. node 는 런타임 환경의 것이다(어댑터를 띄우는 쪽이 정의의 `requires` 로 찾은
///   node 를 PATH 맨 앞에 둔다 — 언어 서버와 같다). 없으면 그렇다고 적고 127 로 끝난다.
/// - `pyvenv:` — 그 패키지 venv 의 python 으로 `-I -m <모듈>`(격리 — 작업 폴더 · `PYTHON*` 환경이 모듈을 가리지 못하게).
fn delegate_launchers(
    dir: &Path,
    bins: &BTreeMap<String, ToolBin>,
) -> Result<BTreeMap<String, crate::overrides::Launcher>, String> {
    let mut out = BTreeMap::new();
    if !bins
        .values()
        .any(|b| matches!(b, ToolBin::Node(_) | ToolBin::Pyvenv(_)))
    {
        return Ok(out);
    }
    let root = fs::canonicalize(dir).map_err(|e| e.to_string())?;
    for (bin, at) in bins {
        let (target, sh_line, cmd_line) = match at {
            ToolBin::Node(script) => {
                let target = root.join(script);
                if !target.is_file() {
                    return Err(format!("{bin} ({script}) is not in the install folder"));
                }
                let t = target.display().to_string();
                (
                    target,
                    format!(
                        "if ! command -v node >/dev/null 2>&1; then\n  echo {} >&2\n  exit 127\nfi\nexec node {} \"$@\"\n",
                        sh_quote(&format!(
                            "pitwall: node is needed to run {bin} — install it with mise"
                        )),
                        sh_quote(&t)
                    ),
                    format!(
                        "where node >nul 2>nul || (echo pitwall: node is needed to run {} - install it with mise 1>&2 & exit /b 127)\r\nnode {} %*\r\n",
                        cmd_escape(bin),
                        cmd_quote(&t)
                    ),
                )
            }
            ToolBin::Pyvenv(module) => {
                let target = root.join(venv_python());
                let t = target.display().to_string();
                (
                    target,
                    format!("exec {} -I -m {module} \"$@\"\n", sh_quote(&t)),
                    format!("{} -I -m {module} %*\r\n", cmd_quote(&t)),
                )
            }
            _ => continue,
        };
        if !target.starts_with(&root) {
            return Err(format!("{bin} points outside the install folder"));
        }
        out.insert(
            format!("{LAUNCHER_DIR}/{bin}"),
            crate::overrides::Launcher {
                sh: format!("#!/bin/sh\n# Pitwall launcher for {bin}\n{sh_line}"),
                cmd: format!("@echo off\r\n{cmd_line}"),
            },
        );
    }
    Ok(out)
}

/// sh 의 홑따옴표 글(안의 `'` 는 `'\''`).
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// cmd 의 겹따옴표 경로(Windows 경로에는 `"` 가 없다). `%` 는 배치 파일에서 변수로 읽히므로 `%%`.
fn cmd_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('%', "%%"))
}

/// cmd 의 `echo` 에 넣는 글 — 명령을 잇는 글자를 `^` 로 막는다.
fn cmd_escape(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '%' => out.push_str("%%"),
            '&' | '|' | '<' | '>' | '^' | '(' | ')' => {
                out.push('^');
                out.push(c);
            }
            c => out.push(c),
        }
    }
    out
}

/// 런처를 설치 폴더에 쓴다 — 유닉스는 그 경로에 셸 스크립트(0755), Windows 는 `<경로>.cmd`. 받은 보관 파일에 같은 경로가 이미
/// 있으면 실패한다(받은 배포물을 덮어쓰지 않는다 — 경로는 덮어쓰기 정의를 읽을 때 본다, `Override::parse`).
fn write_launchers(
    dir: &Path,
    launchers: &BTreeMap<String, crate::overrides::Launcher>,
) -> Result<(), String> {
    for (rel, launcher) in launchers {
        let (rel, body) = if cfg!(windows) {
            (format!("{rel}.cmd"), launcher.cmd.as_str())
        } else {
            (rel.clone(), launcher.sh.as_str())
        };
        let path = dir.join(&rel);
        if let Some(parent) = path.parent() {
            // 경로 글자는 덮어쓰기를 읽을 때 봤다(`Override::parse`). 받은 것 속의 링크 폴더가 밖을 가리키면 그 밖에 쓰게 되므로,
            // 만들기 전에 이미 있는 가장 가까운 조상을, 만든 뒤에 부모를 실제 경로로 풀어 설치 폴더 안인지 본다(`make_executable` 과
            // 같은 규칙).
            let root = fs::canonicalize(dir).map_err(|e| format!("launcher {rel}: {e}"))?;
            let inside = |at: &Path| fs::canonicalize(at).is_ok_and(|real| real.starts_with(&root));
            let existing = parent.ancestors().find(|a| a.exists()).unwrap_or(dir);
            if !inside(existing) {
                return Err(format!(
                    "launcher {rel}: its folder is outside the install folder"
                ));
            }
            fs::create_dir_all(parent).map_err(|e| format!("launcher {rel}: {e}"))?;
            if !inside(parent) {
                return Err(format!(
                    "launcher {rel}: its folder is outside the install folder"
                ));
            }
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| format!("launcher {rel}: {e}"))?;
        std::io::Write::write_all(&mut file, body.as_bytes())
            .map_err(|e| format!("launcher {rel}: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
