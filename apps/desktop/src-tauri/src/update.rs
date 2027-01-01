//! 자동 업데이트(docs/design/02-tech-stack.md 「배포 · 업데이트」 · D21, docs/design/04-features.md F11-11). Tauri `plugin-updater` 가 받은
//! 패키지의 서명을 앱에 든 공개 키(`tauri.conf.json` 의 `plugins.updater.pubkey`)로 검증하고 설치한다. 서명에 실린 버전이
//! 매니페스트의 버전과 다르면 거절한다(`requireSignedVersion`) — 옛 릴리스의 서명된 패키지에 높은 버전을 붙인 매니페스트로
//! 되돌리지 못하게.
//!
//! 채널은 전역 설정 `[update] channel`(`"stable"` 내장 기본값 | `"preview"`)이다. 매니페스트(`latest.json`)는 GitHub 릴리스마다
//! 그 릴리스의 것 하나만 있다(`.github/workflows/release.yml`) — preview 릴리스가 stable 매니페스트를 덮어쓸 자리가 없다.
//! - stable: [`STABLE_MANIFEST`]. GitHub 는 `releases/latest/download/…` 를 prerelease · draft 가 아닌 가장 최근 릴리스로 보낸다.
//! - preview: [`RELEASES_API`] 의 릴리스 목록에서 `latest.json` 을 가진 가장 높은 버전(stable 포함)의 그 파일([`newest_manifest`]).
//!   GitHub API 는 인증 없이 IP 당 시간당 60회다 — 넘으면 그 확인만 실패한다.
//!
//! 언제 확인하나: 시작할 때 조용히(새 버전이 있을 때만 묻는다) + 메뉴 「업데이트 확인…」 과 설정 창의 「업데이트 확인」. 시작 확인은 release 빌드가 기본
//! `$DATA` 로 떴고([`auto_check`]) 전역 설정 `[update] check_on_startup` 이 켜져 있을 때만 한다 — `mise run dev`(debug) ·
//! `mise run perf`(회마다 임시 `$DATA`) · 시험은 네트워크에 나가지 않고 대화상자도 띄우지 않는다. debug 빌드는 메뉴로도 확인하지
//! 않는다 — 설치가 개발 바이너리를 바꿔 끼우지 않게. 찾은 버전은 「나중에」 를 골라도 메뉴 항목의 글자에 남는다([`available`]).
//!
//! 설치는 앱이 끝날 때 한다: 동의를 받으면 패키지를 받아 서명을 확인해 들고만 있고([`PENDING`]), 앱이 끝날 때(`RunEvent::Exit`,
//! main.rs) [`install_on_exit`] 가 설치한다. 앱이 자기 실행 파일을 git 의 암호 도우미(`pitwall askpass`)로 다시 띄우므로, 도는
//! 중에 바꿔 끼우면 옛 앱이 새 버전의 도우미와 말하게 된다. Windows 의 설치는 앱을 곧바로 끝내 미저장 편집도 묻지 못한다.
//!
//! 채널을 바꾸면 앞 채널에서 받아 둔 것을 버린다 — 정식으로 되돌린 뒤 앱을 껐는데 시험 버전이 설치되지 않게. 바뀐 것을 안 때
//! ([`follow_channel`]), 묻고 받는 사이([`fetch`]), 설치 직전([`install_on_exit`], 설정 파일을 다시 읽는다)에 본다. 버전을 내리지는
//! 않는다 — 플러그인의 기본 비교(더 높을 때만)를 그대로 쓴다.
//!
//! 다시 시작: 곧바로 `app.restart()` 하지 않고 「종료」(⌘Q)와 같은 길로 모든 창에 닫기를 요청한다(`menu::quit`) — 창 닫기
//! 요청을 지나야 미저장 편집을 묻는다(docs/design/10-ui.md 「탭 · 에디터 영역」). 한 창이라도 [취소] 하면 웹뷰가 `window_close_cancelled` 를
//! 부르고 다시 시작만 거둔다 — 받은 패키지는 들고 있다가 다음에 앱을 끝낼 때 설치한다.
//!
//! 끝나는 중에는 대화상자를 띄울 수 없으므로 설치가 실패하면 까닭을 `$STATE` 의 [`FAILURE_NOTE`] 에 적고, 다음에 뜬 앱이 알린다.
//! 화면에는 까닭을 나눈 문장만 보이고([`Reason`]) 오류 원문은 로그에 남긴다.
//!
//! 매니페스트 주소는 빌드할 때 `PITWALL_UPDATE_STABLE_MANIFEST` · `PITWALL_UPDATE_RELEASES_API` 로 바꿀 수 있다(로컬 업데이트
//! 왕복 시험, CONTRIBUTING.md 「릴리스」). 실행 중 환경 변수로는 바꾸지 않는다.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use pw_core::Subscription;
use pw_core::config::ConfigStore;
use pw_i18n::{FluentArgs, I18n};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::windows;

/// 채널을 고르는 전역 설정 키. 내장 기본값은 `"stable"`(`crates/pw-core/src/config/source.rs` 의 `BUILTIN_SETTINGS`).
pub const CHANNEL_KEY: &str = "update.channel";

/// 시작할 때 자동으로 확인할지 고르는 전역 설정 키. 내장 기본값은 `true`(위와 같은 자리).
pub const CHECK_ON_STARTUP_KEY: &str = "update.check_on_startup";

/// 끝날 때의 설치가 실패한 까닭을 다음 실행에 넘기는 파일(`$STATE` 아래, [`InstallFailure`]).
const FAILURE_NOTE: &str = "update-failure.json";

/// 릴리스마다 올리는 updater 매니페스트의 파일 이름.
pub const MANIFEST_ASSET: &str = "latest.json";

pub const STABLE_MANIFEST: &str = match option_env!("PITWALL_UPDATE_STABLE_MANIFEST") {
    Some(url) => url,
    None => "https://github.com/jang2162/pitwall/releases/latest/download/latest.json",
};

pub const RELEASES_API: &str = match option_env!("PITWALL_UPDATE_RELEASES_API") {
    Some(url) => url,
    None => "https://api.github.com/repos/jang2162/pitwall/releases?per_page=30",
};

/// 앱 상태로 등록한다(main.rs).
pub struct Settings {
    /// 채널 · 시작 확인을 읽을 전역 설정. 설정 계층이 없으면(`None`) stable 이고 시작할 때 확인한다.
    global: Option<ConfigStore>,
    failure_note: PathBuf,
}

impl Settings {
    pub fn new(global: Option<ConfigStore>, state_dir: &Path) -> Self {
        Self {
            global,
            failure_note: state_dir.join(FAILURE_NOTE),
        }
    }

    fn channel(&self) -> Channel {
        self.global.as_ref().map_or(Channel::Stable, channel)
    }

    /// 파일을 다시 읽어 답한다 — 고친 직후라 파일 감시가 아직 읽지 않았을 수 있다. 읽지 못하면 앞서 읽은 값이다.
    fn channel_on_disk(&self) -> Channel {
        if let Some(global) = &self.global {
            let _ = global.reload();
        }
        self.channel()
    }
}

fn current_channel<R: Runtime>(app: &AppHandle<R>) -> Channel {
    app.try_state::<Settings>()
        .map_or(Channel::Stable, |s| s.channel())
}

/// 시작 확인을 미루는 시간. 첫 화면(콜드 스타트 목표 1.5초)과 다투지 않게.
const STARTUP_DELAY: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// 받는 중에 이만큼 한 바이트도 오지 않으면 끊는다. updater 의 `timeout` 은 확인 요청에만 걸려, 이것이 없으면 잠자기 · 망 전환으로 멈춘
/// 받기가 끝나지 않고 [`CHECKING`] 도 풀리지 않는다. 받기 전체의 제한은 두지 않는다 — 느린 망에서 늘 실패한다.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Stable,
    Preview,
}

/// 설정의 채널. 키가 없거나 `"stable"` · `"preview"` 가 아니면 경고를 남기고 stable 이다 — 고른 적 없는 prerelease 를
/// 받지 않게. 설정 파일이 깨져 이전 값으로 버티는 중이면 그 값을 쓴다(사람이 고른 마지막 값이다).
pub fn channel(global: &ConfigStore) -> Channel {
    parse_channel(global.snapshot().get("settings", CHANNEL_KEY))
}

fn parse_channel(value: Option<&serde_json::Value>) -> Channel {
    match value.and_then(serde_json::Value::as_str) {
        Some("stable") => Channel::Stable,
        Some("preview") => Channel::Preview,
        _ => {
            tracing::warn!(value = ?value, "{CHANNEL_KEY} is not \"stable\" or \"preview\"; using stable");
            Channel::Stable
        }
    }
}

/// 설정이 시작할 때의 확인을 켜 두었는가. `false` 만 끈다 — 키가 없거나 값이 불리언이 아니면 켠 것으로 본다.
pub fn check_on_startup(global: &ConfigStore) -> bool {
    parse_check_on_startup(global.snapshot().get("settings", CHECK_ON_STARTUP_KEY))
}

fn parse_check_on_startup(value: Option<&serde_json::Value>) -> bool {
    value.and_then(serde_json::Value::as_bool).unwrap_or(true)
}

/// 이 실행이 시작할 때 확인해도 되는가: release 빌드이고 기본 `$DATA` 로 떴을 때만. `custom_data` 는 기본이 아닌 `$DATA`
/// (`PITWALL_DATA_DIR`, main.rs 의 `custom_data`)로 떴는지 — 측정(`mise run perf`) · 시험 · 확인용 실행이 그렇다.
pub fn auto_check(release: bool, custom_data: bool) -> bool {
    release && !custom_data
}

/// GitHub REST API 의 릴리스 목록 항목에서 쓰는 필드.
#[derive(Debug, Deserialize)]
pub struct GithubRelease {
    pub tag_name: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
pub struct GithubAsset {
    pub name: String,
    pub browser_download_url: String,
}

/// preview 채널의 매니페스트: `latest.json` 을 가진 릴리스 중 태그(`v<semver>`)의 버전이 가장 높은 것. stable 이 더 높으면
/// stable 이다. draft, 태그가 semver 가 아닌 것, 매니페스트가 없는 것(올리는 중인 릴리스)은 건너뛴다.
pub fn newest_manifest(releases: &[GithubRelease]) -> Option<(Version, &str)> {
    releases
        .iter()
        .filter(|r| !r.draft)
        .filter_map(|r| {
            let version = Version::parse(r.tag_name.strip_prefix('v')?).ok()?;
            let asset = r.assets.iter().find(|a| a.name == MANIFEST_ASSET)?;
            Some((version, asset.browser_download_url.as_str()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}

#[derive(Debug)]
enum CheckError {
    /// preview 매니페스트를 찾는 GitHub API 요청이 실패했다.
    Releases(String),
    Updater(tauri_plugin_updater::Error),
}

impl std::fmt::Display for CheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CheckError::Releases(e) => write!(f, "cannot list releases: {e}"),
            CheckError::Updater(e) => e.fmt(f),
        }
    }
}

impl CheckError {
    /// 이 설치 형식은 앱이 스스로 업데이트하지 않는가 — Linux 의 deb · rpm 설치본. 매니페스트에는 `linux-x86_64-appimage` 만
    /// 있어(`crates/pw-release` 의 `PLATFORMS`) 그 설치본은 새 버전이 있을 때 대상을 못 찾는다(`TargetNotFound` ·
    /// `TargetsNotFound`). 고장이 아니라 패키지 관리자로 업데이트하는 형식이다. macOS · Windows 에서 같은 오류는 매니페스트가
    /// 잘못된 것이라 오류로 둔다.
    fn is_package_managed(&self, linux: bool) -> bool {
        linux
            && matches!(
                self,
                CheckError::Updater(
                    tauri_plugin_updater::Error::TargetNotFound(_)
                        | tauri_plugin_updater::Error::TargetsNotFound(_)
                )
            )
    }
}

/// 화면에 보이는 실패의 까닭. 오류 원문은 사람이 무엇을 해야 하는지 말해 주지 않고 경로가 들 수도 있어 로그에만 남긴다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Reason {
    /// 매니페스트가 없다(404 등).
    NoManifest,
    /// 서명이 맞지 않거나, 서명에 실린 버전이 없거나 매니페스트와 다르다.
    Signature,
    /// 매니페스트에 이 기기용 파일이 없다.
    NoPackage,
    /// 앱이 읽기 전용 자리(DMG 안, macOS 가 격리해 옮긴 자리)에서 떴다.
    ReadOnly,
    /// 앱을 바꿀 권한을 얻지 못했다.
    Permission,
    /// 설치도 되돌리기도 실패해 옛 앱이 다른 이름으로 남았다.
    AppMoved,
    Network,
    Other,
}

impl Reason {
    const fn message(self) -> &'static str {
        match self {
            Reason::NoManifest => "update-reason-no-manifest",
            Reason::Signature => "update-reason-signature",
            Reason::NoPackage => "update-reason-no-package",
            Reason::ReadOnly => "update-reason-read-only",
            Reason::Permission => "update-reason-permission",
            Reason::AppMoved => "update-reason-app-moved",
            Reason::Network => "update-reason-network",
            Reason::Other => "update-reason-other",
        }
    }

    fn of(error: &tauri_plugin_updater::Error) -> Self {
        use tauri_plugin_updater::Error;
        match error {
            Error::ReleaseNotFound => Reason::NoManifest,
            Error::Minisign(_)
            | Error::Base64(_)
            | Error::SignatureUtf8(_)
            | Error::SignedVersionMismatch { .. }
            | Error::MissingSignedVersion => Reason::Signature,
            Error::TargetNotFound(_) | Error::TargetsNotFound(_) => Reason::NoPackage,
            Error::Io(e) if e.kind() == io::ErrorKind::ReadOnlyFilesystem => Reason::ReadOnly,
            Error::Io(e) if e.kind() == io::ErrorKind::PermissionDenied => Reason::Permission,
            Error::AuthenticationFailed => Reason::Permission,
            Error::PreviousAppNotRestored(_) => Reason::AppMoved,
            Error::Reqwest(_) | Error::Network(_) => Reason::Network,
            _ => Reason::Other,
        }
    }
}

/// 로그에 남길 오류. 파일 오류의 원문에는 사용자 이름이 든 경로가 들 수 있어 종류만 남긴다.
fn loggable(error: &tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error;
    match error {
        Error::Io(e) => format!("io: {:?}", e.kind()),
        Error::PreviousAppNotRestored(_) => {
            "the previous app was not restored to its install path".to_owned()
        }
        e => e.to_string(),
    }
}

impl CheckError {
    fn reason(&self) -> Reason {
        match self {
            CheckError::Releases(_) => Reason::Network,
            CheckError::Updater(e) => Reason::of(e),
        }
    }
}

/// [`FAILURE_NOTE`] 의 내용.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct InstallFailure {
    version: String,
    reason: Reason,
}

impl InstallFailure {
    fn write(&self, note: &Path) -> io::Result<()> {
        if let Some(dir) = note.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(note, serde_json::to_vec(self)?)
    }

    /// 적어 둔 실패를 꺼낸다(한 번만). 읽지 못하는 내용은 지우고 없는 것으로 본다.
    fn take(note: &Path) -> Option<Self> {
        let bytes = std::fs::read(note).ok()?;
        if let Err(e) = std::fs::remove_file(note) {
            tracing::warn!(error = ?e.kind(), "cannot remove the update failure note");
        }
        serde_json::from_slice(&bytes).ok()
    }
}

impl From<tauri_plugin_updater::Error> for CheckError {
    fn from(e: tauri_plugin_updater::Error) -> Self {
        CheckError::Updater(e)
    }
}

/// 채널의 매니페스트 주소. preview 에 릴리스가 하나도 없으면 `None`(업데이트 없음).
async fn manifest_url(channel: Channel) -> Result<Option<Url>, CheckError> {
    let releases = match channel {
        Channel::Stable => {
            return STABLE_MANIFEST
                .parse()
                .map(Some)
                .map_err(|e| CheckError::Releases(format!("{STABLE_MANIFEST}: {e}")));
        }
        Channel::Preview => fetch_releases().await.map_err(CheckError::Releases)?,
    };
    let Some((version, url)) = newest_manifest(&releases) else {
        tracing::info!(api = RELEASES_API, "no release with an update manifest");
        return Ok(None);
    };
    tracing::info!(%version, url, "newest release for the preview channel");
    url.parse()
        .map(Some)
        .map_err(|e| CheckError::Releases(format!("{url}: {e}")))
}

async fn fetch_releases() -> Result<Vec<GithubRelease>, String> {
    // updater 와 같은 암호 제공자(ring). 이미 걸려 있으면 그대로 둔다.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("pitwall/", env!("CARGO_PKG_VERSION")))
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("{RELEASES_API} answered {status}"));
    }
    let body = response.bytes().await.map_err(|e| e.to_string())?;
    serde_json::from_slice(&body).map_err(|e| format!("{RELEASES_API}: {e}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Trigger {
    /// 시작할 때. 새 버전이 있을 때만 대화상자를 띄운다.
    Startup,
    /// 메뉴 「업데이트 확인…」. 결과를 늘 알린다.
    Menu,
}

/// 받아서 서명을 확인한 패키지(와 그것을 찾은 채널), 앱이 끝난 뒤 다시 시작할지. `T` 는 앱에서 [`Package`] 다(시험은 글자를 넣는다).
struct Pending<T>(Mutex<State<T>>);

struct State<T> {
    package: Option<(Channel, T)>,
    restart: bool,
}

impl<T> Pending<T> {
    const fn new() -> Self {
        Self(Mutex::new(State {
            package: None,
            restart: false,
        }))
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State<T>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 패키지를 든다. 이미 든 것은 새것으로 바꾼다.
    fn hold(&self, channel: Channel, package: T) {
        self.state().package = Some((channel, package));
    }

    fn holds(&self, channel: Channel, same: impl FnOnce(&T) -> bool) -> bool {
        (self.state().package.as_ref()).is_some_and(|(from, p)| *from == channel && same(p))
    }

    /// `channel` 이 아닌 채널에서 받은 것을 버린다. 버렸으면 `true`.
    fn keep_only(&self, channel: Channel) -> bool {
        (self.state().package)
            .take_if(|(from, _)| *from != channel)
            .is_some()
    }

    /// 끝날 때 할 일이 없다.
    fn is_idle(&self) -> bool {
        let state = self.state();
        state.package.is_none() && !state.restart
    }

    fn request_restart(&self) {
        self.state().restart = true;
    }

    /// 다시 시작만 거둔다(패키지는 남는다). 걸려 있었으면 `true` 다(한 번만).
    fn cancel_restart(&self) -> bool {
        std::mem::take(&mut self.state().restart)
    }

    /// 앱이 끝날 때 패키지와 다시 시작 여부를 꺼낸다. `channel` 이 아닌 채널에서 받은 것은 주지 않는다.
    fn take(&self, channel: Channel) -> (Option<T>, bool) {
        self.keep_only(channel);
        let mut state = self.state();
        let restart = std::mem::take(&mut state.restart);
        (state.package.take().map(|(_, package)| package), restart)
    }
}

/// 사람이 설치하겠다고 한 것을 받아 든다(이미 든 것이면 받지 않는다). 묻거나 받는 사이에 채널이 `channel` 에서 바뀌었으면 들지 않고
/// `false` 다.
async fn fetch<T, E>(
    pending: &Pending<T>,
    channel: Channel,
    current: impl Fn() -> Channel,
    same: impl FnOnce(&T) -> bool,
    download: impl Future<Output = Result<T, E>>,
) -> Result<bool, E> {
    if current() != channel {
        return Ok(false);
    }
    if !pending.holds(channel, same) {
        pending.hold(channel, download.await?);
    }
    // 든 뒤에 본다 — 먼저 보면 그 사이의 변경을 [`follow_channel`] 도 놓친다(그때는 버릴 것이 없다).
    let now = current();
    pending.keep_only(now);
    Ok(now == channel)
}

struct Package {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

static PENDING: Pending<Package> = Pending::new();

/// main.rs 의 `RunEvent::Exit`(터미널 정리 뒤): 받아 둔 업데이트가 있으면 설치하고, 사람이 다시 시작을 골랐으면 다시 띄운다.
/// 설치가 실패해도 다시 띄운다 — 옛 버전이 떠서 까닭을 알린다. Windows 는 설치 프로그램을 띄우고 여기서 끝난다(다시 띄우는 것도
/// 설치 프로그램이 한다).
pub fn install_on_exit<R: Runtime>(app: &AppHandle<R>) {
    if PENDING.is_idle() {
        return;
    }
    let channel = app
        .try_state::<Settings>()
        .map_or(Channel::Stable, |s| s.channel_on_disk());
    let (package, restart) = PENDING.take(channel);
    if package.is_none() {
        tracing::info!(
            ?channel,
            "the update came from another channel; not installed"
        );
        if !restart {
            return;
        }
    }
    // 새 프로세스가 아직 살아 있는 이 앱을 「기존 앱」으로 보고 인자를 넘긴 뒤 끝나지 않게 소켓을 먼저 내려놓는다.
    tauri_plugin_single_instance::destroy(app);
    let Some(Package { update, bytes }) = package else {
        app.restart();
    };
    let version = update.version.clone();
    tracing::info!(%version, restart, "installing the update before the app ends");
    let mut runnable = true;
    match update.restart_after_install(restart).install(&bytes) {
        Ok(()) => tracing::info!(%version, "update installed"),
        Err(e) => {
            let reason = Reason::of(&e);
            tracing::error!(%version, ?reason, error = %loggable(&e), "update not installed");
            runnable = reason != Reason::AppMoved;
            if let Some(settings) = app.try_state::<Settings>() {
                let failure = InstallFailure { version, reason };
                if let Err(e) = failure.write(&settings.failure_note) {
                    tracing::error!(error = ?e.kind(), "cannot leave the update failure note");
                }
            }
        }
    }
    if restart && runnable {
        app.restart();
    }
}

/// 창이 닫기 요청을 미저장 확인에서 [취소] 했다(`src/keymap/native.ts` 의 `guardClose`). 업데이트하려고 다시 시작하던 중이면
/// 거두고 알린다. 탭 웹뷰는 이것 대신 `tabs_answer_close` 로 답한다.
#[tauri::command]
pub fn window_close_cancelled<R: Runtime>(app: AppHandle<R>) {
    crate::tabs::close_cancelled(&app);
}

/// 창 하나가 닫기를 거절했다 — 다시 시작하던 중이면 거두고 알린다.
pub fn restart_cancelled<R: Runtime>(app: &AppHandle<R>) {
    if !PENDING.cancel_restart() {
        return;
    }
    tracing::info!("a window kept its unsaved edits; the update is installed when the app ends");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let text = say(&app, "update-restart-cancelled", &[]);
        notify(&app, MessageDialogKind::Info, text).await;
    });
}

/// 찾았지만 아직 설치하지 않은 새 버전.
static AVAILABLE: Mutex<Option<String>> = Mutex::new(None);

/// 메뉴의 업데이트 항목에 보일 새 버전(`menu.rs`). 「나중에」 를 고른 뒤에도 남는다.
pub fn available() -> Option<String> {
    AVAILABLE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

fn set_available<R: Runtime>(app: &AppHandle<R>, version: Option<String>) {
    *AVAILABLE.lock().unwrap_or_else(PoisonError::into_inner) = version;
    if let Err(error) = crate::menu::relabel_update(app) {
        tracing::warn!(%error, "cannot show the new version in the menu");
    }
}

/// 확인은 한 번에 하나다 — 시작 확인 중에 메뉴를 고르거나, 메뉴와 설정 창의 단추를 함께 눌러도 대화상자가 겹치지 않게.
static CHECKING: AtomicBool = AtomicBool::new(false);

/// 확인이 돌기 시작했다(`true`) · 끝났다(`false`). 설정 창이 「업데이트 확인」 을 잠근다(src/settings/native.ts).
pub const CHECKING_EVENT: &str = "update://checking";

/// 도는 확인 하나. 버리면 다음 확인을 할 수 있다 — 도중에 끊겨도 잠긴 채로 남지 않는다.
struct Checking<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Checking<R> {
    /// 이미 하나가 돌고 있으면 `None`.
    fn start(app: &AppHandle<R>) -> Option<Self> {
        if CHECKING.swap(true, Ordering::SeqCst) {
            return None;
        }
        tell_settings(app, true);
        Some(Self(app.clone()))
    }
}

impl<R: Runtime> Drop for Checking<R> {
    fn drop(&mut self) {
        CHECKING.store(false, Ordering::SeqCst);
        tell_settings(&self.0, false);
    }
}

/// 설정 창이 없으면 아무 일도 없다.
fn tell_settings<R: Runtime>(app: &AppHandle<R>, checking: bool) {
    let target = EventTarget::webview_window(windows::SETTINGS_LABEL);
    if let Err(error) = app.emit_to(target, CHECKING_EVENT, checking) {
        tracing::warn!(%error, "cannot tell the settings window about the update check");
    }
}

/// 시작할 때(setup 에서 부른다): 지난번 끝날 때의 설치가 실패했으면 알리고, `enabled`([`auto_check`])면 잠시 뒤 확인한다.
pub fn on_startup<R: Runtime>(app: &AppHandle<R>, enabled: bool) {
    let failure = app
        .try_state::<Settings>()
        .and_then(|s| InstallFailure::take(&s.failure_note));
    if let Some(failure) = failure {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(STARTUP_DELAY).await;
            install_failed(&app, failure.version, failure.reason).await;
        });
        // 방금 실패한 설치를 곧바로 다시 권하지 않는다. 메뉴로는 확인할 수 있다.
        return;
    }
    let version = app.package_info().version.to_string();
    if !enabled {
        tracing::info!(%version, "update check on startup is off for this run");
        return;
    }
    tracing::info!(%version, "update check on startup is on");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        // 기다리는 동안 끈 것도 지키게 확인 직전에 읽는다.
        let on = app
            .try_state::<Settings>()
            .and_then(|s| s.global.as_ref().map(check_on_startup))
            .unwrap_or(true);
        if !on {
            tracing::info!("update check on startup is off in the settings");
            return;
        }
        check(&app, Trigger::Startup).await;
    });
}

/// 전역 설정이 다시 읽힐 때마다(`events` — `i18n::subscribe`, 화면에서 바꿨든 파일을 고쳤든 같다) 채널이 바뀌었는지 본다. 바뀌었으면
/// 메뉴에 남은 새 버전을 지우고, 받아 둔 것을 버린다. 버렸고 `recheck`([`auto_check`])면 새 채널로 다시 확인한다.
pub fn follow_channel<R: Runtime>(app: &AppHandle<R>, events: Subscription, recheck: bool) {
    let (source, target) = (app.clone(), app.clone());
    tauri::async_runtime::spawn(follow(
        events,
        move || current_channel(&source),
        move |channel| {
            let dropped = PENDING.keep_only(channel);
            tracing::info!(?channel, dropped, "update channel changed");
            set_available(&target, None);
            if dropped && recheck {
                let app = target.clone();
                tauri::async_runtime::spawn(async move { check(&app, Trigger::Startup).await });
            }
        },
    ));
}

/// 견줄 채널은 부른 그 자리에서 읽는다 — 구독과 같은 때여야 그 사이의 변경을 놓치지 않는다(`i18n::follow` 와 같다).
fn follow(
    mut events: Subscription,
    current: impl Fn() -> Channel + Send + 'static,
    on_change: impl Fn(Channel) + Send + 'static,
) -> impl Future<Output = ()> + Send + 'static {
    let mut seen = current();
    async move {
        while events.recv().await.is_some() {
            let next = current();
            if next != seen {
                seen = next;
                on_change(next);
            }
        }
    }
}

/// 메뉴 「업데이트 확인…」.
pub fn on_menu<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { check(&app, Trigger::Menu).await });
}

/// 설정 창의 「업데이트 확인」. 메뉴와 같은 확인이고 결과도 같은 대화상자로 알린다. 확인(과 이어지는 받기)이 끝나야 돌아온다.
/// 설정 창만 부를 수 있다(app_commands.rs).
#[tauri::command]
pub async fn check_for_updates<R: Runtime>(app: AppHandle<R>) {
    check(&app, Trigger::Menu).await;
}

/// 확인 하나. [`Trigger::Menu`] 는 사람이 눌렀다는 뜻이다(메뉴 · 설정 창) — 새 버전이 없거나 실패한 것도 알린다.
async fn check<R: Runtime>(app: &AppHandle<R>, trigger: Trigger) {
    if cfg!(debug_assertions) {
        tracing::info!(?trigger, "update check skipped: development build");
        if trigger == Trigger::Menu {
            notify(
                app,
                MessageDialogKind::Info,
                say(app, "update-dev-build", &[]),
            )
            .await;
        }
        return;
    }
    let Some(_checking) = Checking::start(app) else {
        tracing::info!(?trigger, "update check already running");
        if trigger == Trigger::Menu {
            notify(
                app,
                MessageDialogKind::Info,
                say(app, "update-already-running", &[]),
            )
            .await;
        }
        return;
    };
    // 묻거나 받는 사이에 채널이 바뀌었으면 새 채널로 다시 본다.
    while run(app, trigger).await == Checked::ChannelChanged {}
}

#[derive(Debug, PartialEq, Eq)]
enum Checked {
    Done,
    ChannelChanged,
}

async fn run<R: Runtime>(app: &AppHandle<R>, trigger: Trigger) -> Checked {
    let current = app.package_info().version.to_string();
    let channel = current_channel(app);
    tracing::info!(?trigger, ?channel, %current, "checking for updates");
    let update = match find(app, channel).await {
        Ok(update) => update,
        Err(e) if e.is_package_managed(cfg!(target_os = "linux")) => {
            tracing::info!(?trigger, error = %e, "this installation is updated by its package manager");
            if trigger == Trigger::Menu {
                let text = say(app, "update-package-manager", &[("current", current)]);
                notify(app, MessageDialogKind::Info, text).await;
            }
            return Checked::Done;
        }
        Err(e) => {
            let reason = e.reason();
            tracing::warn!(?trigger, ?reason, error = %e, "update check failed");
            if trigger == Trigger::Menu {
                let text = say(
                    app,
                    "update-check-failed",
                    &[("reason", say(app, reason.message(), &[]))],
                );
                notify(app, MessageDialogKind::Error, text).await;
            }
            return Checked::Done;
        }
    };
    let Some(update) = update else {
        tracing::info!(?trigger, %current, "no update");
        set_available(app, None);
        if trigger == Trigger::Menu {
            let text = say(app, "update-none", &[("current", current)]);
            notify(app, MessageDialogKind::Info, text).await;
        }
        return Checked::Done;
    };
    tracing::info!(version = %update.version, url = %update.download_url, "update available");
    set_available(app, Some(update.version.clone()));
    let text = say(
        app,
        "update-available",
        &[("version", update.version.clone()), ("current", current)],
    );
    if !ask(app, text).await {
        tracing::info!(version = %update.version, "update postponed");
        if current_channel(app) != channel {
            set_available(app, None);
        }
        return Checked::Done;
    }
    let version = update.version.clone();
    // 창을 모두 닫은 뒤에야 실패하지 않게 먼저 본다.
    if on_read_only_volume() {
        tracing::warn!(%version, "the app runs from a read-only volume; update not downloaded");
        install_failed(app, version, Reason::ReadOnly).await;
        return Checked::Done;
    }
    // 앞서 받아 두고 [취소] 로 다시 시작만 거둔 버전이면 다시 받지 않는다.
    let same = version.clone();
    let fetched = fetch(
        &PENDING,
        channel,
        || current_channel(app),
        |p| p.update.version == same,
        async {
            let bytes = update.download(|_, _| {}, || {}).await?;
            Ok::<_, tauri_plugin_updater::Error>(Package { update, bytes })
        },
    )
    .await;
    match fetched {
        Ok(true) => {}
        Ok(false) => {
            tracing::info!(%version, "update dropped: the channel changed");
            set_available(app, None);
            return Checked::ChannelChanged;
        }
        Err(e) => {
            let reason = Reason::of(&e);
            tracing::error!(%version, ?reason, error = %loggable(&e), "update not downloaded");
            install_failed(app, version, reason).await;
            return Checked::Done;
        }
    }
    tracing::info!(%version, "update ready; closing windows to install it and restart");
    PENDING.request_restart();
    crate::menu::quit(app);
    Checked::Done
}

async fn install_failed<R: Runtime>(app: &AppHandle<R>, version: String, reason: Reason) {
    let reason = say(app, reason.message(), &[]);
    let text = say(
        app,
        "update-install-failed",
        &[("version", version), ("reason", reason)],
    );
    notify(app, MessageDialogKind::Error, text).await;
}

/// 앱이 읽기 전용 볼륨에서 떴는가 — DMG 안에서 연 앱, 또는 macOS 가 격리한 채 임시 자리로 옮겨 띄운 앱. 다른 OS 에서는 늘
/// 거짓이다(AppImage 의 실행 파일은 읽기 전용 마운트 안에 있지만 설치는 그 밖의 파일을 바꾼다).
fn on_read_only_volume() -> bool {
    std::env::current_exe().is_ok_and(|exe| crate::shell_command::read_only_volume(&exe))
}

async fn find<R: Runtime>(
    app: &AppHandle<R>,
    channel: Channel,
) -> Result<Option<tauri_plugin_updater::Update>, CheckError> {
    let Some(url) = manifest_url(channel).await? else {
        return Ok(None);
    };
    Ok(updater(app, url, STALL_TIMEOUT)?.check().await?)
}

/// `stall` 은 [`STALL_TIMEOUT`] 이다(시험은 짧게 준다). 여기서 건 클라이언트 설정은 받기에도 이어진다.
fn updater<R: Runtime>(
    app: &AppHandle<R>,
    manifest: Url,
    stall: Duration,
) -> tauri_plugin_updater::Result<tauri_plugin_updater::Updater> {
    app.updater_builder()
        .endpoints(vec![manifest])?
        .timeout(REQUEST_TIMEOUT)
        .configure_client(move |client| client.read_timeout(stall))
        .build()
}

/// UI 언어의 문장(`extensions/i18n-default/i18n/*/menu.ftl`). `$app` 은 앱 이름이다.
fn say<R: Runtime>(app: &AppHandle<R>, id: &str, args: &[(&str, String)]) -> String {
    let mut fluent = FluentArgs::new();
    fluent.set("app", app.package_info().name.clone());
    for (name, value) in args {
        fluent.set(*name, value.clone());
    }
    app.try_state::<std::sync::Arc<I18n>>().map_or_else(
        || id.to_owned(),
        |i18n| i18n.localizer().format(id, Some(&fluent)),
    )
}

fn dialog<R: Runtime>(
    app: &AppHandle<R>,
    text: String,
) -> tauri_plugin_dialog::MessageDialogBuilder<R> {
    let mut dialog = app
        .dialog()
        .message(text)
        .title(say(app, "update-title", &[]));
    if let Some(parent) = windows::dialog_parent(app) {
        dialog = dialog.parent(&parent);
    }
    dialog
}

async fn notify<R: Runtime>(app: &AppHandle<R>, kind: MessageDialogKind, text: String) {
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog(app, text).kind(kind).show(move |_| {
        let _ = tx.send(());
    });
    let _ = rx.await;
}

/// 설치하고 다시 시작할지 묻는다. 대화상자를 닫으면 「나중에」다.
async fn ask<R: Runtime>(app: &AppHandle<R>, text: String) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog(app, text)
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            say(app, "update-install", &[]),
            say(app, "update-later", &[]),
        ))
        .show(move |ok| {
            let _ = tx.send(ok);
        });
    rx.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn releases(value: serde_json::Value) -> Vec<GithubRelease> {
        serde_json::from_value(value).unwrap()
    }

    fn release(tag: &str, manifest: bool) -> serde_json::Value {
        let mut assets = vec![
            json!({"name": "Pitwall.app.tar.gz", "browser_download_url": format!("https://x/{tag}/Pitwall.app.tar.gz")}),
        ];
        if manifest {
            assets.push(json!({"name": "latest.json", "browser_download_url": format!("https://x/{tag}/latest.json")}));
        }
        json!({"tag_name": tag, "draft": false, "prerelease": tag.contains('-'), "assets": assets})
    }

    /// 메뉴와 설정 창의 단추가 함께 눌려도 확인은 하나다. 설정 창은 시작과 끝을 듣고 단추를 잠갔다 푼다.
    #[test]
    fn only_one_check_runs_and_the_settings_window_hears_when() {
        use tauri::{Listener, WebviewWindowBuilder};

        let app = tauri::test::mock_app();
        let heard = std::sync::Arc::new(Mutex::new(Vec::new()));
        let settings = WebviewWindowBuilder::new(&app, windows::SETTINGS_LABEL, Default::default())
            .build()
            .unwrap();
        let log = heard.clone();
        settings.listen(CHECKING_EVENT, move |event| {
            log.lock().unwrap().push(event.payload().to_owned());
        });

        let first = Checking::start(app.handle()).expect("nothing runs yet");
        assert!(Checking::start(app.handle()).is_none());
        assert_eq!(*heard.lock().unwrap(), ["true"]);
        drop(first);
        assert_eq!(*heard.lock().unwrap(), ["true", "false"]);
        drop(Checking::start(app.handle()).expect("the first check ended"));
        assert_eq!(*heard.lock().unwrap(), ["true", "false", "true", "false"]);
    }

    /// 받는 중에 서버가 멈추면(연결은 살아 있고 바이트가 오지 않는다) 받기가 실패로 끝난다 — 끝나지 않으면 앱이 꺼질 때까지 다시
    /// 확인하지 못한다.
    #[tokio::test]
    async fn a_download_that_stops_sending_bytes_fails_instead_of_hanging() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let manifest =
            json!({"version": "999.0.0", "url": format!("{base}/package"), "signature": "unused"})
                .to_string();
        let server = tokio::spawn(async move {
            let mut open = Vec::new();
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                let (length, body) = if request.starts_with(b"GET /package") {
                    (1_000_000, "only the first bytes")
                } else {
                    (manifest.len(), manifest.as_str())
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                );
                socket.write_all(head.as_bytes()).await.unwrap();
                // 닫으면 멈춘 것이 아니라 끊긴 것이 된다.
                open.push(socket);
            }
        });

        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({"pubkey": "unused", "dangerousInsecureTransportProtocol": true}),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let update = updater(
            app.handle(),
            format!("{base}/latest.json").parse().unwrap(),
            Duration::from_millis(200),
        )
        .unwrap()
        .check()
        .await
        .unwrap()
        .expect("a newer version");

        let mut received = 0;
        let result = tokio::time::timeout(
            Duration::from_secs(20),
            update.download(|bytes, _| received += bytes, || {}),
        )
        .await
        .expect("the stalled download never ended");
        assert!(
            matches!(&result, Err(tauri_plugin_updater::Error::Reqwest(e)) if e.is_timeout()),
            "{:?}",
            result.map(|b| b.len())
        );
        assert!(received > 0, "the download had started");
        server.abort();
    }

    #[test]
    fn a_cancelled_close_withdraws_only_the_restart() {
        let pending = Pending::new();
        pending.hold(Channel::Stable, "2.0.0");
        pending.request_restart();
        // 한 창이 [취소] 했다: 알릴 것이 한 번 있고, 패키지는 남아 나중에 끝날 때 설치한다(다시 띄우지 않는다).
        assert!(pending.cancel_restart());
        assert!(!pending.cancel_restart());
        assert!(pending.holds(Channel::Stable, |v| *v == "2.0.0"));
        assert_eq!(pending.take(Channel::Stable), (Some("2.0.0"), false));
        assert!(pending.is_idle());
    }

    #[test]
    fn closing_every_window_installs_and_restarts_once() {
        let pending = Pending::new();
        assert!(pending.is_idle(), "nothing downloaded, nothing to do");
        pending.hold(Channel::Stable, "2.0.0");
        pending.hold(Channel::Stable, "2.0.1");
        pending.request_restart();
        assert_eq!(pending.take(Channel::Stable), (Some("2.0.1"), true));
        assert!(pending.is_idle());
        assert!(!pending.cancel_restart());
    }

    fn global_settings(root: &Path) -> (ConfigStore, Subscription, PathBuf) {
        use pw_core::bus::DEFAULT_CAPACITY;
        use pw_core::config::{AppPaths, ConfigSource};
        use pw_core::{EventBus, Scope};

        let paths = AppPaths::under(root);
        std::fs::create_dir_all(&paths.config).unwrap();
        let file = paths.config.join("settings.toml");
        write_channel(&file, "preview");
        let bus = EventBus::new(DEFAULT_CAPACITY);
        let events = crate::i18n::subscribe(&bus);
        let store = ConfigStore::open(ConfigSource::global(&paths), bus, Scope::Host);
        (store, events, file)
    }

    fn write_channel(file: &Path, channel: &str) {
        std::fs::write(
            file,
            format!("schema = 1\n[update]\nchannel = \"{channel}\"\n"),
        )
        .unwrap();
    }

    /// 받아 두고 정식으로 되돌린 뒤 앱을 끄면 시험 버전이 설치되지 않는다. 고른 다시 시작은 그대로다.
    #[test]
    fn a_package_of_another_channel_is_not_installed_when_the_app_ends() {
        let pending = Pending::new();
        pending.hold(Channel::Preview, "0.3.0-preview.1");
        assert_eq!(pending.take(Channel::Stable), (None, false));
        pending.hold(Channel::Preview, "0.3.0-preview.1");
        pending.request_restart();
        assert_eq!(pending.take(Channel::Stable), (None, true));
        assert!(pending.is_idle());
        pending.hold(Channel::Preview, "0.3.0-preview.1");
        assert_eq!(
            pending.take(Channel::Preview),
            (Some("0.3.0-preview.1"), false)
        );
    }

    /// 설정 파일을 손으로 고치고 곧바로 끄면 파일 감시가 아직 읽지 않았을 수 있다. 끝날 때는 파일을 다시 읽는다. 읽지 못하는 파일이면
    /// 앞서 읽은 채널이다.
    #[test]
    fn ending_the_app_reads_the_channel_from_the_file_again() {
        let tmp = tempfile::tempdir().unwrap();
        let (global, _events, file) = global_settings(tmp.path());
        let settings = Settings::new(Some(global), tmp.path());
        assert_eq!(settings.channel(), Channel::Preview);
        write_channel(&file, "stable");
        assert_eq!(settings.channel(), Channel::Preview, "아직 읽지 않았다");
        assert_eq!(settings.channel_on_disk(), Channel::Stable);
        std::fs::write(&file, "[update\n").unwrap();
        assert_eq!(settings.channel_on_disk(), Channel::Stable);
    }

    #[tokio::test]
    async fn switching_the_channel_drops_the_waiting_package_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (global, events, file) = global_settings(tmp.path());
        let pending = std::sync::Arc::new(Pending::new());
        pending.hold(Channel::Preview, "0.3.0-preview.1");
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (store, held) = (global.clone(), std::sync::Arc::clone(&pending));
        let following = tokio::spawn(follow(
            events,
            move || channel(&store),
            move |now| tx.send((now, held.keep_only(now))).unwrap(),
        ));

        // 채널과 무관한 변경에는 버리지 않는다.
        std::fs::write(
            &file,
            "schema = 1\n[update]\nchannel = \"preview\"\ncheck_on_startup = false\n",
        )
        .unwrap();
        global.reload().unwrap();
        write_channel(&file, "stable");
        global.reload().unwrap();
        assert_eq!(rx.recv().await, Some((Channel::Stable, true)));
        assert!(pending.is_idle());
        // 되돌려도 버린 것은 돌아오지 않는다.
        write_channel(&file, "preview");
        global.reload().unwrap();
        assert_eq!(rx.recv().await, Some((Channel::Preview, false)));
        following.abort();
    }

    /// 받는 도중에 채널을 바꾸면 다 받아도 들지 않는다.
    #[tokio::test]
    async fn a_channel_switched_during_the_download_drops_the_package() {
        let now = std::cell::Cell::new(Channel::Preview);
        let pending = Pending::new();
        let kept = fetch(&pending, Channel::Preview, || now.get(), |_| false, async {
            now.set(Channel::Stable);
            Ok::<_, ()>("0.3.0-preview.1")
        })
        .await;
        assert_eq!(kept, Ok(false));
        assert!(pending.is_idle());
    }

    /// 묻는 대화상자가 떠 있는 동안 바꿨으면 받지도 않는다.
    #[tokio::test]
    async fn a_channel_switched_before_the_answer_downloads_nothing() {
        let pending = Pending::<&str>::new();
        let kept = fetch(
            &pending,
            Channel::Preview,
            || Channel::Stable,
            |_| false,
            async {
                panic!("downloaded");
                #[allow(unreachable_code)]
                Ok::<_, ()>("")
            },
        )
        .await;
        assert_eq!(kept, Ok(false));
    }

    #[tokio::test]
    async fn the_same_version_is_downloaded_once_per_channel() {
        let pending = Pending::new();
        let count = std::cell::Cell::new(0);
        for (channel, downloads) in [
            (Channel::Stable, 1),
            (Channel::Stable, 1),
            (Channel::Preview, 2),
        ] {
            let kept = fetch(&pending, channel, || channel, |v| *v == "2.0.0", async {
                count.set(count.get() + 1);
                Ok::<_, ()>("2.0.0")
            })
            .await;
            assert_eq!((kept, count.get()), (Ok(true), downloads));
        }
    }

    #[test]
    fn failures_are_told_by_their_reason() {
        use tauri_plugin_updater::Error;
        let io = |kind| Error::Io(io::Error::new(kind, "/Users/someone/Pitwall.app"));
        for (error, reason) in [
            (Error::ReleaseNotFound, Reason::NoManifest),
            (Error::MissingSignedVersion, Reason::Signature),
            (
                Error::SignedVersionMismatch {
                    signed: "1.0.0".into(),
                    announced: "2.0.0".into(),
                },
                Reason::Signature,
            ),
            (Error::TargetsNotFound(Vec::new()), Reason::NoPackage),
            (io(io::ErrorKind::ReadOnlyFilesystem), Reason::ReadOnly),
            (io(io::ErrorKind::PermissionDenied), Reason::Permission),
            (io(io::ErrorKind::StorageFull), Reason::Other),
            (Error::PreviousAppNotRestored("/x".into()), Reason::AppMoved),
            (Error::Network("500".into()), Reason::Network),
        ] {
            assert_eq!(Reason::of(&error), reason, "{error:?}");
            assert!(!loggable(&error).contains("/Users/"), "{error:?}");
        }
        assert_eq!(CheckError::Releases("403".into()).reason(), Reason::Network);
    }

    /// 까닭마다 두 언어의 문장이 있다 — 없으면 대화상자에 메시지 id 가 그대로 보인다.
    #[test]
    fn every_reason_has_a_sentence_in_both_languages() {
        for ftl in [
            include_str!("../../../../extensions/i18n-default/i18n/en/menu.ftl"),
            include_str!("../../../../extensions/i18n-default/i18n/ko/menu.ftl"),
        ] {
            for reason in [
                Reason::NoManifest,
                Reason::Signature,
                Reason::NoPackage,
                Reason::ReadOnly,
                Reason::Permission,
                Reason::AppMoved,
                Reason::Network,
                Reason::Other,
            ] {
                let id = reason.message();
                assert!(ftl.contains(&format!("\n{id} = ")), "{id}");
            }
            // 오류 원문을 넣던 자리가 되살아나지 않았다.
            let update = &ftl[ftl.find("\nupdate-title").unwrap()..];
            assert!(!update.contains("$error"));
        }
    }

    #[test]
    fn an_install_failure_is_told_once_by_the_next_run() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = Settings::new(None, &tmp.path().join("state"));
        assert_eq!(InstallFailure::take(&settings.failure_note), None);
        let failure = InstallFailure {
            version: "2.0.0".into(),
            reason: Reason::ReadOnly,
        };
        failure.write(&settings.failure_note).unwrap();
        assert_eq!(InstallFailure::take(&settings.failure_note), Some(failure));
        assert_eq!(InstallFailure::take(&settings.failure_note), None);
        std::fs::write(&settings.failure_note, "{").unwrap();
        assert_eq!(InstallFailure::take(&settings.failure_note), None);
        assert!(!settings.failure_note.exists());
    }

    #[test]
    fn only_false_turns_the_startup_check_off() {
        assert!(parse_check_on_startup(None));
        assert!(parse_check_on_startup(Some(&json!(true))));
        assert!(parse_check_on_startup(Some(&json!("off"))));
        assert!(!parse_check_on_startup(Some(&json!(false))));
    }

    /// deb · rpm 설치본(Linux 에서 대상을 못 찾음)은 오류가 아니라 패키지 관리자 안내다. 다른 오류와 다른 OS 는 오류로 둔다.
    #[test]
    fn missing_linux_targets_mean_a_package_managed_install() {
        use tauri_plugin_updater::Error;
        let targets = || {
            CheckError::Updater(Error::TargetsNotFound(vec![
                "linux-x86_64-deb".into(),
                "linux-x86_64".into(),
            ]))
        };
        assert!(targets().is_package_managed(true));
        assert!(
            CheckError::Updater(Error::TargetNotFound("linux-x86_64".into()))
                .is_package_managed(true)
        );
        assert!(
            !targets().is_package_managed(false),
            "macOS · Windows 는 매니페스트 오류"
        );
        assert!(!CheckError::Updater(Error::ReleaseNotFound).is_package_managed(true));
        assert!(!CheckError::Releases("403".into()).is_package_managed(true));
    }

    #[test]
    fn the_channel_defaults_to_stable() {
        assert_eq!(parse_channel(Some(&json!("stable"))), Channel::Stable);
        assert_eq!(parse_channel(Some(&json!("preview"))), Channel::Preview);
        assert_eq!(parse_channel(None), Channel::Stable);
        assert_eq!(parse_channel(Some(&json!("Preview"))), Channel::Stable);
        assert_eq!(parse_channel(Some(&json!(true))), Channel::Stable);
    }

    #[test]
    fn the_channel_and_the_startup_check_follow_the_global_setting() {
        use pw_core::bus::DEFAULT_CAPACITY;
        use pw_core::config::{AppPaths, ConfigSource};
        use pw_core::{EventBus, Scope};

        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(tmp.path());
        let open = || {
            ConfigStore::open(
                ConfigSource::global(&paths),
                EventBus::new(DEFAULT_CAPACITY),
                Scope::Host,
            )
        };
        assert_eq!(channel(&open()), Channel::Stable, "내장 기본값");
        assert!(check_on_startup(&open()), "내장 기본값");
        std::fs::create_dir_all(&paths.config).unwrap();
        std::fs::write(
            paths.config.join("settings.toml"),
            "schema = 1\n[update]\nchannel = \"preview\"\ncheck_on_startup = false\n",
        )
        .unwrap();
        assert_eq!(channel(&open()), Channel::Preview);
        assert!(!check_on_startup(&open()));
    }

    /// 측정 · 시험 · 확인용 실행(기본이 아닌 `$DATA`)과 debug 빌드는 시작할 때 네트워크에 나가지 않는다.
    #[test]
    fn only_release_builds_with_the_default_data_check_on_startup() {
        assert!(auto_check(true, false));
        assert!(!auto_check(true, true));
        assert!(!auto_check(false, false));
        assert!(!auto_check(false, true));
    }

    #[test]
    fn this_debug_build_does_not_check_on_startup() {
        assert!(!auto_check(crate::RELEASE, false));
    }

    #[test]
    fn preview_takes_the_highest_version_with_a_manifest() {
        let list = releases(json!([
            release("v0.1.0-preview.2", true),
            release("v0.1.0-preview.10", true),
            release("v0.0.9", true),
        ]));
        let (version, url) = newest_manifest(&list).unwrap();
        assert_eq!(version.to_string(), "0.1.0-preview.10");
        assert_eq!(url, "https://x/v0.1.0-preview.10/latest.json");
    }

    /// 목록 순서(만든 시각)가 아니라 버전으로 고른다 — preview 뒤에 낮은 stable 을 냈어도 preview 를 받는다.
    #[test]
    fn preview_picks_by_version_not_by_list_order() {
        let list = releases(json!([
            release("v0.0.9", true),
            release("v0.1.0-preview.1", true),
        ]));
        assert_eq!(
            newest_manifest(&list).unwrap().0.to_string(),
            "0.1.0-preview.1"
        );
        let list = releases(json!([
            release("v0.1.0-preview.3", true),
            release("v0.1.0", true),
        ]));
        assert_eq!(newest_manifest(&list).unwrap().0.to_string(), "0.1.0");
    }

    #[test]
    fn preview_skips_drafts_odd_tags_and_releases_without_a_manifest() {
        let mut draft = release("v0.3.0", true);
        draft["draft"] = json!(true);
        let list = releases(json!([
            draft,
            release("v0.2.0", false),
            release("nightly", true),
            release("v0.1.0-preview.1", true),
        ]));
        assert_eq!(
            newest_manifest(&list).unwrap().1,
            "https://x/v0.1.0-preview.1/latest.json"
        );
        assert!(newest_manifest(&releases(json!([release("v0.2.0", false)]))).is_none());
    }

    /// 배포하는 앱의 updater 설정: 공개 키가 있고, 서명에 실린 버전을 요구하고, https 만 받는다. updater 산출물(서명 필요)은
    /// 릴리스 설정(`tauri.release.conf.json`)에서만 켠다 — 기본 설정으로 만드는 번들(`mise run perf`)은 서명 키 없이 된다.
    #[test]
    fn the_shipped_updater_config_requires_signed_versions() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert!(updater["pubkey"].as_str().is_some_and(|k| !k.is_empty()));
        assert_eq!(updater["requireSignedVersion"], json!(true));
        assert!(updater.get("dangerousInsecureTransportProtocol").is_none());
        assert!(updater.get("endpoints").is_none(), "주소는 채널이 정한다");
        assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
        let release: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
        assert_eq!(release["bundle"]["createUpdaterArtifacts"], json!(true));
    }

    #[test]
    fn the_default_manifest_addresses_are_the_github_releases_of_this_repository() {
        // 빌드 때 바꾸지 않았을 때만 본다(로컬 업데이트 왕복 시험 빌드는 바꾼다).
        if option_env!("PITWALL_UPDATE_STABLE_MANIFEST").is_none() {
            assert_eq!(
                STABLE_MANIFEST,
                "https://github.com/jang2162/pitwall/releases/latest/download/latest.json"
            );
        }
        if option_env!("PITWALL_UPDATE_RELEASES_API").is_none() {
            assert!(
                RELEASES_API.starts_with("https://api.github.com/repos/jang2162/pitwall/releases")
            );
        }
    }
}
