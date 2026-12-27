//! `pitwall <path>` 을 창으로 바꾼다(docs/design/04-features.md F2 흐름).
//!
//! 첫 실행(콜드 스타트)과 두 번째 실행(단일 인스턴스 플러그인이 넘긴 인자)이 **같은 [`dispatch`]** 를 지난다 — 플러그인은
//! 첫 실행의 인자를 콜백으로 주지 않으므로 첫 실행은 [`invocation_from_env`] 로 같은 모양의 인자를 만들어 넘긴다.
//!
//! - 첫 실행이면 먼저 지난 창 · 탭을 되살린다([`first_dispatch`]).
//! - 레지스트리(`project.resolve`, 워크트리 → 메인 저장소 포함)가 찾으면: 그 프로젝트 탭을 열거나 보이고 창을 앞으로 가져온 뒤
//!   워크트리 · 파일 · 줄 · 열을 넘긴다([`tabs::open_project`]).
//! - 못 찾았는데 그 파일(실제 경로)의 단일 파일 창(M1-24)이 열려 있으면: 그 창을 앞으로 가져오고 줄 · 열을 넘긴다.
//! - 못 찾으면: 「드는 창」 의 새 탭 화면에 「프로젝트 찾기」(S2) 요청을 남기고 [`FIND_PROJECT_EVENT`] 를 보낸다. 그 탭은
//!   마운트할 때와 그 이벤트를 받을 때 [`take_pending_find_project`] 로 꺼낸다 — 갓 만든 웹뷰가 이벤트를 놓쳐도 잃지 않는다.
//! - 경로가 없으면 새 탭 화면을 열거나 보인다.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use pw_core::registry::Registry;
use pw_core::registry::bundle::{LOCAL_MACHINE, ProjectBundle, is_bundle_row_id};
use pw_core::registry::path::normalize;
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State, Webview};

use crate::cli::{self, Command, OpenTarget, Skipped};
use crate::tabs::{self, NewTabIn, Place, Tabs};
use crate::windows::{self, ProjectOpen};

/// 새 탭 화면에 「보류된 프로젝트 찾기 요청이 있다」를 알리는 이벤트. payload 는 없다.
pub const FIND_PROJECT_EVENT: &str = "find-project-requested";

/// 레지스트리에서 못 찾은 경로. 새 탭 화면의 S2 가 루트 후보를 고르게 한다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindProjectRequest {
    /// 절대 경로(정규화).
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col: Option<u32>,
}

/// 새 탭 화면에 「시작할 일이 있다」를 알리는 이벤트. payload 는 없다. 그 탭은 뜰 때와 이 이벤트를 받을 때
/// [`take_pending_project_start`] 로 꺼낸다.
pub const PROJECT_START_EVENT: &str = "project-start-requested";

/// 프로젝트 목록 팝업(⌘⇧P)에서 고른 시작 화면의 액션. 웹뷰는 종류만 보내고 폴더는 네이티브 대화상자가 정한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartKind {
    New,
    Folder,
}

/// 새 탭 화면이 이어서 할 일.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProjectStart {
    /// 「새 프로젝트」.
    New,
    /// 「폴더 열기」 에서 고른 폴더.
    Folder { path: String },
}

/// 앱 상태. 보류 요청은 하나만 둔다 — S2 는 한 번에 하나를 보여 주므로 새 요청이 옛 것을 바꾼다(로그에 남긴다).
pub struct Launch {
    registry: Option<Registry>,
    /// 그 요청을 받을 새 탭 화면의 label 과 함께 — 다른 새 탭 화면이 가로채지 않게.
    pending: Mutex<Option<(String, FindProjectRequest)>>,
    /// 새 탭 화면의 label → 그 탭이 뜨면 할 일.
    starts: Mutex<HashMap<String, ProjectStart>>,
    /// 묶음 탭(`project-b-…`)의 창 id → 그 탭을 열(보일) 때 그 묶음의 로컬 멤버 프로젝트 id. 묶음 행이 사라진 뒤 [다시 열기]의 대상을
    /// 웹뷰가 아니라 이것으로 정하고([`reopen_bundle_window`]), 탭이 닫힐 때 끝낼 실행도 이것으로 찾는다([`projects_of_tab`]).
    bundle_locals: Mutex<HashMap<String, String>>,
}

impl Launch {
    pub fn new(registry: Option<Registry>) -> Self {
        Self {
            registry,
            pending: Mutex::default(),
            starts: Mutex::default(),
            bundle_locals: Mutex::default(),
        }
    }

    fn bundle_locals(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.bundle_locals
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(crate) fn remember_local(&self, window_id: &str, local: &str) {
        self.bundle_locals()
            .insert(window_id.to_owned(), local.to_owned());
    }

    fn starts(&self) -> std::sync::MutexGuard<'_, HashMap<String, ProjectStart>> {
        self.starts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn pending(
        &self,
    ) -> std::sync::MutexGuard<'_, Option<(String, FindProjectRequest)>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 첫 실행의 인자와 cwd. 단일 인스턴스 플러그인이 두 번째 실행에서 넘기는 것과 같은 모양이다(`args_os` 를 손실 변환,
/// 첫 요소는 실행 파일, cwd 를 모르면 빈 문자열).
pub fn invocation_from_env() -> (Vec<String>, String) {
    let args = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_default();
    (args, cwd)
}

/// `argv`(첫 요소는 실행 파일)를 처리한다. 레지스트리는 잠긴 파일을 기다릴 수 있고 창 만들기는 메인 스레드를 거치므로
/// 블로킹 스레드에서 한다 — 콜드 스타트(setup, 메인 스레드)와 플러그인 콜백(비동기 태스크) 어느 쪽도 막지 않는다.
pub fn dispatch<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || handle(&app, argv.get(1..).unwrap_or(&[]), &cwd));
}

/// 첫 실행의 [`dispatch`]: 지난 창 · 탭을 되살린 뒤 인자를 연다. 되살린 창이 있고 인자가 없으면 새 탭 화면을 더 열지 않는다.
pub fn first_dispatch<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<Launch>().registry.clone();
        let restored = tabs::restore(&app, registry.as_ref());
        let args = argv.get(1..).unwrap_or(&[]);
        if restored == 0 || !args.is_empty() {
            handle(&app, args, &cwd);
        }
    });
}

/// 새 탭 화면을 연다. 메인 스레드에서 부르는 길(메뉴 · Dock 아이콘).
pub fn open_new_tab_in_background<R: Runtime>(app: &AppHandle<R>, place: NewTabIn) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        log_err("open a new tab", tabs::open_new_tab(&app, &place).map(drop));
    });
}

/// [`dispatch`] 의 본체. `args` 는 실행 파일을 뺀 인자.
pub fn handle<R: Runtime>(app: &AppHandle<R>, args: &[String], cwd: &str) {
    let cwd = (!cwd.is_empty()).then(|| Path::new(cwd));
    let (command, skipped) = cli::parse(args, cwd, Path::exists);
    for skip in skipped {
        match skip {
            Skipped::Flag(arg) => tracing::warn!(%arg, "ignoring an unknown option"),
            Skipped::NoCwd(arg) => {
                tracing::warn!(%arg, "cannot resolve a relative path without the caller's cwd")
            }
        }
    }
    let targets = match command {
        // main 이 앱을 띄우기 전에 가른다. 두 번째 실행이 `mcp` · `tool` 로 왔다면 그 경로가 깨진 것이다.
        Command::Mcp | Command::Tool => {
            tracing::error!(?command, "a `pitwall` subcommand reached the running app");
            return;
        }
        Command::Open(targets) => targets,
    };
    tracing::info!(?targets, cwd = ?cwd, "open request");
    if targets.is_empty() {
        log_err(
            "open a new tab",
            tabs::open_new_tab(app, &NewTabIn::Host).map(drop),
        );
        return;
    }
    for target in targets {
        open_target(app, target);
    }
}

fn open_target<R: Runtime>(app: &AppHandle<R>, target: OpenTarget) {
    let launch = app.state::<Launch>();
    let resolved = match &launch.registry {
        Some(registry) => registry.resolve(&target.path).unwrap_or_else(|e| {
            tracing::warn!(path = %target.path.display(), %e, "cannot resolve the path; asking to find the project");
            None
        }),
        None => None,
    };
    let Some(resolution) = resolved else {
        let path = normalize(&target.path).unwrap_or(target.path);
        let files = app.state::<windows::FileWindows>();
        if files.label_of(&path).is_some() {
            let open = ProjectOpen {
                file: Some(path.display().to_string()),
                line: target.line,
                col: target.col,
                ..ProjectOpen::default()
            };
            log_err(
                "focus the file window",
                windows::open_file(app, &path, &open).map(drop),
            );
            return;
        }
        request_find_project(
            app,
            FindProjectRequest {
                path: path.display().to_string(),
                line: target.line,
                col: target.col,
            },
        );
        return;
    };
    let open = ProjectOpen {
        worktree: resolution.worktree.map(|w| w.top),
        file: Some(resolution.path),
        line: target.line,
        col: target.col,
        checkout: None,
    };
    log_err(
        "open project tab",
        open_project(app, &resolution.project.id, &open),
    );
}

/// 디렉터리는 「그 프로젝트를 연다」로 끝난다. 파일(또는 아직 없는 경로)만 에디터로 넘기고, 파일이 없으면 줄 · 열도 버린다.
/// CLI 와 웰컴 창(S2 → S3 가 Orca 의 워크트리 디렉터리를 `file` 로 넘기기도 한다)이 모두 [`open_project`] 에서 이것을 지난다.
fn without_directory_file(mut open: ProjectOpen) -> ProjectOpen {
    if open.file.as_deref().is_some_and(|f| Path::new(f).is_dir()) {
        open.file = None;
    }
    if open.file.is_none() {
        open.line = None;
        open.col = None;
    }
    open
}

/// 등록된 프로젝트의 탭을 열거나 보이고(창도 앞으로) 「열었음」(`project.markOpened`)을 기록한다.
pub fn open_project<R: Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
    open: &ProjectOpen,
) -> Result<(), String> {
    open_project_as(app, project_id, open, windows::Activation::Front).map(drop)
}

/// [`open_project`] 에 창 활성화([`windows::Activation`])를 고른 것. 에이전트의 `project_open`(agent_open.rs)이
/// [`windows::Activation::Background`] 로 부른다. 돌려주는 `bool` 은 탭의 웹뷰를 새로 띄웠는가.
///
/// `project_id` 는 로컬 프로젝트 id 이거나 행 있는 묶음 id(`b-…` — 웰컴 · 스위처의 묶음 줄, 18-m7-plan M7-11b)다. 탭은 묶음마다
/// 하나다(20-project-tabs.md 「창과 탭」): 로컬 프로젝트가 행 있는 묶음의 멤버면 그 묶음의 탭을 연다([`open_bundle_as`]).
pub fn open_project_as<R: Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
    open: &ProjectOpen,
    activation: windows::Activation,
) -> Result<bool, String> {
    open_project_at(app, project_id, open, activation, &Place::Host)
}

/// [`open_project_as`] 에 새 탭이 드는 자리를 고른 것.
pub fn open_project_at<R: Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
    open: &ProjectOpen,
    activation: windows::Activation,
    place: &Place,
) -> Result<bool, String> {
    let launch = app.state::<Launch>();
    let registry = launch
        .registry
        .as_ref()
        .ok_or_else(|| "the project registry is not available".to_owned())?;
    // 없는 id 로 창을 만들지 않는다. label 에 들어가므로 웹뷰가 넘긴 아무 문자열이 창이 되지 않게 하는 검사이기도 하다.
    let bundle = if is_bundle_row_id(project_id) {
        registry.bundle(project_id).map_err(|e| e.to_string())?
    } else {
        registry.get(project_id).map_err(|e| e.to_string())?;
        registry
            .bundle_of(LOCAL_MACHINE, project_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("unknown project `{project_id}`"))?
    };
    open_bundle_at(app, &bundle, open, activation, place)
}

/// 묶음의 탭을 열거나 보인다(탭 하나 = 묶음 하나). 탭 label 은 `project-<묶음 id>` 다 — 단, 그 묶음의 로컬 멤버 프로젝트
/// 탭(`project-<로컬 id>`)이 이미 열려 있으면 그 탭이다: 암묵 묶음이던 프로젝트에 체크아웃을 더하면 묶음 id 가 `b-…` 로 바뀌지만
/// 열린 웹뷰의 label 은 바꿀 수 없다(18-m7-plan M7-11b ③). 그 웹뷰 · 연결은 로컬 id 로도 그 묶음을 보고(ipc.rs `window_admits`),
/// 창 상태는 두 id 가 같은 파일이다(pw-core `Registry::project_state`). 로컬 멤버가 있으면 그 프로젝트를 라우터에 묶고 「열었음」 을
/// 적는다.
pub fn open_bundle_as<R: Runtime>(
    app: &AppHandle<R>,
    bundle: &ProjectBundle,
    open: &ProjectOpen,
    activation: windows::Activation,
) -> Result<bool, String> {
    open_bundle_at(app, bundle, open, activation, &Place::Host)
}

fn open_bundle_at<R: Runtime>(
    app: &AppHandle<R>,
    bundle: &ProjectBundle,
    open: &ProjectOpen,
    activation: windows::Activation,
    place: &Place,
) -> Result<bool, String> {
    tabs::wait_restored(app);
    let open = without_directory_file(open.clone());
    // 되살렸지만 아직 띄우지 않은 탭도 「열려 있다」 — 같은 묶음의 탭이 둘 생기지 않게.
    let window_id = {
        let tabs = app.state::<Tabs>();
        window_id_for(bundle, |label| tabs.has(label))
    };
    prepare_bundle(app, bundle, window_id);
    let project = tabs::Project {
        id: window_id,
        name: &bundle.name,
        root: root_of(app.state::<Launch>().registry.as_ref(), bundle),
    };
    let opened =
        tabs::open_project(app, &project, &open, activation, place).map_err(|e| e.to_string())?;
    let Some((_, created)) = opened else {
        tracing::info!(window_id, "the tab was closed before its project opened");
        return Ok(false);
    };
    // 읽기 전용 레지스트리 등으로 기록하지 못해도 창은 열렸다. 로컬 멤버의 프로젝트와, 행 있는 묶음이면 묶음 행에도 적는다 —
    // 원격만인 묶음은 묶음 행이 유일한 자리다(19-v1-plan V1-06).
    if let Some(registry) = app.state::<Launch>().registry.as_ref()
        && let Err(e) = registry.mark_bundle_opened(&bundle.id)
    {
        tracing::warn!(bundle = bundle.id, %e, "cannot record the project as opened");
    }
    tracing::info!(
        bundle = bundle.id,
        window_id,
        ?open,
        ?activation,
        created,
        "project tab opened"
    );
    Ok(created)
}

/// 이 머신 체크아웃의 루트. 원격만인 묶음이면 없다.
fn root_of(registry: Option<&Registry>, bundle: &ProjectBundle) -> Option<String> {
    let project = registry?.get(bundle.local_project()?).ok()?;
    Some(project.root().display().to_string())
}

/// 탭의 웹뷰를 띄우기 전에: 탭은 그 묶음의 로컬 멤버로 연결하므로(ipc.rs `caller_for`) Host Router 가 그 프로젝트를 먼저 알게 하고,
/// 묶음 탭이면 그 로컬 멤버를 적어 둔다([`Launch::bundle_locals`]).
fn prepare_bundle<R: Runtime>(app: &AppHandle<R>, bundle: &ProjectBundle, window_id: &str) {
    let Some(local) = bundle.local_project() else {
        return;
    };
    if let Some(ipc) = app.try_state::<crate::ipc::IpcState>() {
        ipc.bind_local_project(local);
    }
    if is_bundle_row_id(window_id) {
        app.state::<Launch>()
            .bundle_locals()
            .insert(window_id.to_owned(), local.to_owned());
    }
}

/// 묶음 `id`(로컬 프로젝트 id 도 받는다)가 지금 든 묶음. 레지스트리에 없으면 `None`.
fn bundle_now(registry: &Registry, id: &str) -> Option<ProjectBundle> {
    if is_bundle_row_id(id) {
        return registry.bundle(id).ok();
    }
    registry.get(id).ok()?;
    registry.bundle_of(LOCAL_MACHINE, id).ok().flatten()
}

/// 탭 줄에 보일 것: 지금의 묶음 id · 이름 · 이 머신 루트. 레지스트리에서 사라진 프로젝트면 `None`.
pub fn describe(registry: &Registry, id: &str) -> Option<(String, String, Option<String>)> {
    let bundle = bundle_now(registry, id)?;
    let root = root_of(Some(registry), &bundle);
    Some((bundle.id, bundle.name, root))
}

/// 되살렸거나 다시 읽는 탭의 웹뷰를 띄우기 전([`prepare_bundle`]). 지금 이름 · 루트를 돌려준다.
pub fn prepare_tab<R: Runtime>(
    app: &AppHandle<R>,
    window_id: &str,
) -> Option<(String, Option<String>)> {
    let launch = app.try_state::<Launch>()?;
    let registry = launch.registry.as_ref()?;
    let bundle = bundle_now(registry, window_id)?;
    prepare_bundle(app, &bundle, window_id);
    let root = root_of(Some(registry), &bundle);
    Some((bundle.name, root))
}

/// 탭 `label` 이 닫힐 때 실행을 끝낼 프로젝트: 그 탭의 id 와, 묶음 탭이면 그 묶음의 로컬 멤버(실행은 멤버 프로젝트의 id 로 적힌다).
/// 그 로컬 멤버의 탭이 따로 열려 있으면(묶음이 사라진 뒤 그 프로젝트를 다시 열었다) 실행은 그 탭의 것이라 뺀다. 프로젝트 탭이 아니면 없다.
pub fn projects_of_tab<R: Runtime>(app: &AppHandle<R>, label: &str) -> Vec<String> {
    let Some(window_id) = windows::project_of_label(label) else {
        return Vec::new();
    };
    let local = app
        .try_state::<Launch>()
        .and_then(|launch| launch.bundle_locals().get(window_id).cloned())
        .filter(|local| {
            app.try_state::<Tabs>()
                .is_none_or(|tabs| !tabs.has(&windows::project_label(local)))
        });
    std::iter::once(window_id.to_owned()).chain(local).collect()
}

/// 묶음의 창 id(탭 label 은 `project-<id>`). 로컬 멤버 프로젝트의 탭이 이미 열려 있으면 그 id, 아니면 묶음 id([`open_bundle_as`]).
pub fn window_id_for(bundle: &ProjectBundle, is_open: impl Fn(&str) -> bool) -> &str {
    match bundle.local_project() {
        Some(local)
            if local != bundle.id
                && !is_open(&windows::project_label(&bundle.id))
                && is_open(&windows::project_label(local)) =>
        {
            local
        }
        _ => &bundle.id,
    }
}

fn request_find_project<R: Runtime>(app: &AppHandle<R>, request: FindProjectRequest) {
    tracing::info!(
        ?request,
        "no project contains the path; asking a new tab to find one"
    );
    let tab = match tabs::open_new_tab(app, &NewTabIn::Host) {
        Ok(tab) => tab,
        Err(error) => {
            tracing::error!(%error, "open a new tab failed");
            return;
        }
    };
    // 갓 만든 웹뷰는 아직 페이지를 읽는 중이라 먼저 꺼내 가지 못한다 — 꺼냈어도 아래 알림으로 다시 꺼낸다.
    let replaced = app
        .state::<Launch>()
        .pending()
        .replace((tab.clone(), request));
    if let Some(replaced) = replaced {
        tracing::info!(?replaced, "replaced an unclaimed find-project request");
    }
    log_err(
        "notify the new tab",
        app.emit_to(EventTarget::webview_window(&tab), FIND_PROJECT_EVENT, ()),
    );
}

fn log_err<E: std::fmt::Display>(what: &str, result: Result<(), E>) {
    if let Err(error) = result {
        tracing::error!(%error, "{what} failed");
    }
}

/// 웰컴 창(M0-12)이 부른다. 인자는 `{ projectId, worktree?, file?, line?, col? }` — `worktree` 는 `ActiveWorktree.top`,
/// `file` 은 절대 경로. 창을 만들므로 async command 다(windows.rs 의 open_* 주석). 레지스트리가 잠긴 파일을 기다릴 수
/// 있어 블로킹 스레드에서 한다.
#[tauri::command]
pub async fn open_project_window<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
    worktree: Option<String>,
    file: Option<String>,
    line: Option<u32>,
    col: Option<u32>,
) -> Result<(), String> {
    let open = ProjectOpen {
        worktree,
        file,
        line,
        col,
        checkout: None,
    };
    tauri::async_runtime::spawn_blocking(move || open_project(&app, &project_id, &open))
        .await
        .map_err(|e| e.to_string())?
}

/// 묶음 창을 다시 연 결과([`reopen_bundle_window`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reopened {
    /// 같은 창 id — 웹뷰가 페이지를 다시 읽는다(창 연결이 지금 묶음의 범위로 다시 열린다, ipc.rs `window_target`).
    Reload,
    /// 다른 id 의 웹뷰를 같은 탭 자리에 띄우고 부른 웹뷰를 없앴다(그 프로젝트가 이미 다른 탭이면 그 탭으로 갔다).
    Moved,
}

/// 「이 프로젝트의 체크아웃 구성이 바뀌었다 [다시 열기]」(19-v1-plan V1-06). 묶음 창(`project-b-…`, label `label`)이 연 뒤 그 묶음이
/// 로컬 멤버를 잃었거나(원격만이 됨) 사라졌을 때만 받는다 — 창 연결은 연 때의 로컬 멤버 범위라 그 창 상태를 더는 쓰지 못한다(pw-core
/// `Registry::may_write_project_state`). 웹뷰가 미저장 확인을 거친 뒤 지금 묶음 id(사라졌으면 그 창의 옛 로컬 멤버가 든 묶음)와 창
/// 상태(탭 묶음 · 레이아웃)를 넘긴다 — 그 id 는 Rust 가 정한 대상과 같아야 한다(묶음이 남았으면 그 묶음, 사라졌으면 그 창을 열 때
/// 기록한 로컬 멤버가 지금 든 묶음 — `Launch::bundle_locals`). 상태를 그 id 의 자리에 적고, 같은 id 면 [`Reopened::Reload`], 아니면 같은 탭
/// 자리에서 그 id 의 웹뷰로 바꾸고 [`Reopened::Moved`]. 묶음이 그대로인 창 · 묶음 창이 아닌 창은 거절한다.
pub fn reopen_bundle_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    project_id: &str,
    state: Option<&serde_json::Value>,
) -> Result<Reopened, String> {
    let window = windows::project_of_label(label)
        .filter(|id| is_bundle_row_id(id))
        .ok_or_else(|| format!("`{label}` is not a bundle window"))?;
    let launch = app.state::<Launch>();
    let registry = launch
        .registry
        .as_ref()
        .ok_or_else(|| "the project registry is not available".to_owned())?;
    // 대상은 이 창이 연 묶음의 기록으로 정한다 — 묶음이 남았으면 그 묶음, 사라졌으면 그 창을 열 때의 로컬 멤버가 지금 든 묶음.
    // 웹뷰가 준 id 가 그것과 다르면 거절한다(프로젝트 창이 아무 창이나 열지 못하게).
    let expected = match registry.bundle(window) {
        Ok(bundle) if bundle.local_project().is_some() => {
            return Err(format!("the bundle of `{label}` has not changed"));
        }
        Ok(bundle) => bundle.id,
        Err(_) => {
            let local = launch.bundle_locals().get(window).cloned().ok_or_else(|| {
                format!("`{label}` has no recorded checkout on this machine to reopen")
            })?;
            registry
                .bundle_of(LOCAL_MACHINE, &local)
                .map_err(|e| e.to_string())?
                .map(|b| b.id)
                .ok_or_else(|| format!("the project `{local}` is no longer registered"))?
        }
    };
    if project_id != expected {
        return Err(format!(
            "`{label}` reopens as `{expected}`, not `{project_id}`"
        ));
    }
    if let Some(state) = state {
        registry
            .set_project_state(project_id, state)
            .map_err(|e| e.to_string())?;
    }
    if project_id == window {
        return Ok(Reopened::Reload);
    }
    open_project_at(
        app,
        project_id,
        &ProjectOpen::default(),
        windows::Activation::Front,
        &Place::Instead {
            tab: label.to_owned(),
            always_close: true,
        },
    )?;
    Ok(Reopened::Moved)
}

/// 묶음 탭의 [다시 열기](src/layout/bundle-change.tsx). 미저장 확인은 웹뷰가 이미 했다 — 바뀐 자리의 옛 웹뷰는 묻지 않고 없앤다.
/// 웹뷰를 만들므로 async command 다(windows.rs 의 open_* 주석).
#[tauri::command]
pub async fn reopen_project_window<R: Runtime>(
    webview: Webview<R>,
    project_id: String,
    state: Option<serde_json::Value>,
) -> Result<Reopened, String> {
    let app = webview.app_handle().clone();
    let label = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        reopen_bundle_window(&app, &label, &project_id, state.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// S2 의 「프로젝트 없이 파일만 열기」(웰컴 창, M1-24). `path` 는 S2 요청의 절대 경로다. 정규화한 실제 경로의 단일 파일 창을
/// 열거나 앞으로 가져온다 — 파일이 아니면(폴더 · 없음) 거절한다. 창을 만들므로 async command 다(windows.rs 의 open_* 주석).
#[tauri::command]
pub async fn open_file_window<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    line: Option<u32>,
    col: Option<u32>,
) -> Result<(), String> {
    let real =
        normalize(Path::new(&path)).map_err(|_| format!("`{path}` is not an absolute path"))?;
    if path_kind_of(&real) != PathKind::File {
        return Err(format!("`{}` is not a file", real.display()));
    }
    let open = ProjectOpen {
        file: Some(real.display().to_string()),
        line,
        col,
        ..ProjectOpen::default()
    };
    windows::open_file(&app, &real, &open).map_err(|e| e.to_string())?;
    tracing::info!(file = %real.display(), "file window opened");
    Ok(())
}

/// 설정 창의 「파일로 열기」(19-v1-plan V1-21 리뷰): 창은 경로가 아니라 자리(`scope` · `projectId`)를 보내고, 열 파일은
/// `config.set` 이 쓰는 자리와 같은 판정으로 여기서 정한다(`pw_core::config::values::settings_file` — 저장소 안 자리의 파일이
/// 링크이거나 `.pitwall` 이 프로젝트 밖으로 풀리면 거절). 웹뷰가 경로를 바꿔 넣을 길이 없다. 사람이 고른 파일을 여는
/// [`open_file_window`] 는 이 판정을 하지 않는다(웰컴 창의 「파일만 열기」 는 링크든 아니든 연다).
#[tauri::command]
pub async fn open_settings_file<R: Runtime>(
    app: AppHandle<R>,
    project_id: Option<String>,
    scope: pw_core::config::keys::ConfigScope,
) -> Result<(), String> {
    let file = {
        let launch = app.state::<Launch>();
        let registry = launch
            .registry
            .clone()
            .ok_or_else(|| "this app has no project registry".to_owned())?;
        let paths = registry.paths().clone();
        tauri::async_runtime::spawn_blocking(move || {
            pw_core::config::values::settings_file(&paths, &registry, project_id.as_deref(), scope)
        })
        .await
        .map_err(|e| e.to_string())??
    };
    open_file_window(app, file.display().to_string(), None, None).await
}

/// 단일 파일 창의 「프로젝트로 열기」(M1-24). 부른 창의 파일(창을 만들 때 적은 것 — 웹뷰가 보낸 값이 아니다)을 `pitwall <파일>` 처럼
/// 다시 해석하되 단일 파일 창으로 돌아가지 않는다: 그새 그 파일을 담는 프로젝트가 생겼으면 그 창을, 아니면 S2 를 연다. 단일 파일
/// 창은 그대로 둔다(미저장 편집이 있을 수 있다).
#[tauri::command]
pub async fn open_file_as_project<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    let app = webview.app_handle().clone();
    let file = app
        .state::<windows::FileWindows>()
        .file_of(webview.label())
        .ok_or_else(|| "this window has no file".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || open_as_project(&app, &file))
        .await
        .map_err(|e| e.to_string())
}

fn open_as_project<R: Runtime>(app: &AppHandle<R>, file: &Path) {
    let launch = app.state::<Launch>();
    let resolved = launch
        .registry
        .as_ref()
        .and_then(|registry| registry.resolve(file).ok().flatten());
    match resolved {
        Some(resolution) => {
            let open = ProjectOpen {
                worktree: resolution.worktree.map(|w| w.top),
                file: Some(resolution.path),
                ..ProjectOpen::default()
            };
            log_err(
                "open project window",
                open_project(app, &resolution.project.id, &open),
            );
        }
        None => request_find_project(
            app,
            FindProjectRequest {
                path: file.display().to_string(),
                line: None,
                col: None,
            },
        ),
    }
}

/// 경로가 가리키는 것. 웰컴 창이 끌어다 놓은 경로를 폴더(새 프로젝트) · 파일(F2 갈래)로 가른다 — 드롭 payload 에는
/// 경로만 온다(src/welcome/native.ts 의 `pathKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PathKind {
    File,
    Dir,
    Missing,
}

/// 심링크는 따라간다(폴더를 가리키는 링크는 폴더). 상대 경로 · 읽을 수 없는 경로는 `Missing` — 드롭은 절대 경로를 준다.
pub fn path_kind_of(path: &Path) -> PathKind {
    if !path.is_absolute() {
        return PathKind::Missing;
    }
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => PathKind::Dir,
        Ok(_) => PathKind::File,
        Err(_) => PathKind::Missing,
    }
}

#[tauri::command]
pub fn path_kind(path: String) -> PathKind {
    path_kind_of(Path::new(&path))
}

/// 부른 새 탭 화면에 온 「프로젝트 찾기」 요청을 꺼낸다(꺼내면 비운다). 없으면 `null`.
#[tauri::command]
pub fn take_pending_find_project<R: Runtime>(
    webview: Webview<R>,
    launch: State<'_, Launch>,
) -> Option<FindProjectRequest> {
    launch
        .pending()
        .take_if(|(tab, _)| tab == webview.label())
        .map(|(_, request)| request)
}

/// 프로젝트 목록 팝업의 「새 프로젝트」 · 「폴더 열기」. 부른 탭의 창에 새 탭 화면을 열어 그 일을 맡긴다. 폴더를 먼저 고르고 연다 —
/// 대화상자를 취소하면 빈 탭이 남지 않는다.
#[tauri::command]
pub async fn start_project<R: Runtime>(webview: Webview<R>, kind: StartKind) -> Result<(), String> {
    let window = webview
        .state::<Tabs>()
        .window_label_of(webview.label())
        .ok_or_else(|| "this webview is not a tab".to_owned())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let start = match kind {
            StartKind::New => ProjectStart::New,
            StartKind::Folder => {
                use tauri_plugin_dialog::DialogExt;
                let Some(picked) = app.dialog().file().blocking_pick_folder() else {
                    return Ok(());
                };
                let path = picked.into_path().map_err(|e| e.to_string())?;
                ProjectStart::Folder {
                    path: path.display().to_string(),
                }
            }
        };
        start_in_new_tab(&app, window, start).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn start_in_new_tab<R: Runtime>(
    app: &AppHandle<R>,
    window: String,
    start: ProjectStart,
) -> tauri::Result<()> {
    let tab = tabs::open_new_tab(app, &NewTabIn::Window(window))?;
    app.state::<Launch>().starts().insert(tab.clone(), start);
    app.emit_to(EventTarget::webview_window(&tab), PROJECT_START_EVENT, ())
}

/// 부른 새 탭 화면이 할 일을 꺼낸다(꺼내면 비운다). 없으면 `null`.
#[tauri::command]
pub fn take_pending_project_start<R: Runtime>(
    webview: Webview<R>,
    launch: State<'_, Launch>,
) -> Option<ProjectStart> {
    launch.starts().remove(webview.label())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    use pw_core::EventBus;
    use pw_core::bus::DEFAULT_CAPACITY;
    use pw_core::config::AppPaths;
    use pw_core::registry::NewProject;
    use tauri::Listener;
    use tauri::test::{MockRuntime, mock_app};

    use super::*;

    /// 첫 새 탭 화면의 웹뷰 label.
    const NEW_TAB: &str = "welcome-1";

    #[test]
    fn path_kind_tells_files_folders_and_missing_paths_apart() {
        let tmp = tempfile::tempdir().unwrap();
        let base = pw_core::registry::path::simplify(fs::canonicalize(tmp.path()).unwrap());
        let file = base.join("a.txt");
        fs::write(&file, "x").unwrap();
        let dir = base.join("dir");
        fs::create_dir(&dir).unwrap();
        assert_eq!(path_kind_of(&file), PathKind::File);
        assert_eq!(path_kind_of(&dir), PathKind::Dir);
        assert_eq!(path_kind_of(&base.join("nope")), PathKind::Missing);
        // 시험의 cwd(이 크레이트 폴더)에 있는 파일이어도 상대 경로는 받지 않는다.
        assert!(Path::new("Cargo.toml").exists());
        assert_eq!(path_kind_of(Path::new("Cargo.toml")), PathKind::Missing);
        #[cfg(unix)]
        {
            let link = base.join("link");
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert_eq!(path_kind_of(&link), PathKind::Dir);
        }
        // 웹뷰가 받는 문자열(src/welcome/native.ts 의 `PathKind`).
        assert_eq!(serde_json::to_value(PathKind::Dir).unwrap(), "dir");
        assert_eq!(serde_json::to_value(PathKind::Missing).unwrap(), "missing");
    }

    struct Fixture {
        _tmp: tempfile::TempDir,
        /// 정규화된 임시 폴더. Windows 의 canonicalize 는 verbatim 접두를 붙이므로 레지스트리가 저장하는 꼴(simplify)로 맞춘다.
        base: PathBuf,
        registry: Registry,
        app: tauri::App<MockRuntime>,
    }

    impl Fixture {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let base = pw_core::registry::path::simplify(fs::canonicalize(tmp.path()).unwrap());
            let registry = Registry::new(
                AppPaths::under(&base.join("app")),
                None,
                EventBus::new(DEFAULT_CAPACITY),
            );
            let app = mock_app();
            app.manage(Launch::new(Some(registry.clone())));
            app.manage(Tabs::default());
            app.manage(windows::PendingOpens::default());
            app.manage(windows::FileWindows::default());
            Self {
                _tmp: tmp,
                base,
                registry,
                app,
            }
        }

        fn dir(&self, rel: &str) -> PathBuf {
            let dir = self.base.join(rel);
            fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn add(&self, root: &Path) -> String {
            self.registry
                .create(NewProject {
                    root: root.to_path_buf(),
                    ..NewProject::default()
                })
                .unwrap()
                .id
        }

        fn run(&self, args: &[&str], cwd: &Path) {
            let args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
            handle(self.app.handle(), &args, &cwd.display().to_string());
        }

        fn labels(&self) -> Vec<String> {
            let mut labels: Vec<String> = self.app.webviews().into_keys().collect();
            labels.sort();
            labels
        }

        fn query(&self, label: &str) -> Vec<(String, String)> {
            let url = self.app.get_webview(label).unwrap().url().unwrap();
            url.query_pairs().into_owned().collect()
        }

        /// 그 프로젝트 창이 마운트할 때 꺼내는 것(창이 부르는 명령 그대로).
        fn opens(&self, project_id: &str) -> Vec<ProjectOpen> {
            let window = self
                .app
                .get_webview(&windows::project_label(project_id))
                .expect("프로젝트 창");
            windows::take_pending_project_opens(window, self.app.state())
        }

        /// 웰컴 창이 부르는 명령 그대로.
        fn take(&self) -> Option<FindProjectRequest> {
            let tab = self
                .app
                .webviews()
                .into_values()
                .find(|w| w.label().starts_with(windows::WELCOME_LABEL_PREFIX))?;
            take_pending_find_project(tab, self.app.state::<Launch>())
        }
    }

    impl Fixture {
        /// S2 의 「파일만 열기」(웰컴 창이 부르는 명령 그대로).
        fn open_file_only(&self, path: &Path) -> Result<(), String> {
            tauri::async_runtime::block_on(open_file_window(
                self.app.handle().clone(),
                path.display().to_string(),
                None,
                None,
            ))
        }

        /// 그 파일의 단일 파일 창 label.
        fn file_window(&self, file: &Path) -> Option<String> {
            self.app.state::<windows::FileWindows>().label_of(file)
        }

        fn file_opens(&self, label: &str) -> Vec<ProjectOpen> {
            let window = self.app.get_webview(label).expect("단일 파일 창");
            windows::take_pending_project_opens(window, self.app.state())
        }
    }

    /// 등록 안 된 폴더의 파일: S2 → 「파일만 열기」 가 단일 파일 창을 연다. 같은 명령을 다시 하면(링크로 와도 실제 경로가 같으면)
    /// 새 창도 S2 도 없이 그 창이 앞으로 오고 줄 · 열이 그 창으로 간다.
    #[test]
    fn running_the_same_file_again_brings_its_file_window_forward() {
        let f = Fixture::new();
        let dir = f.dir("x");
        let file = dir.join("a.txt");
        fs::write(&file, "a").unwrap();
        f.run(&[file.to_str().unwrap()], &f.base);
        let request = f.take().expect("S2");
        f.open_file_only(Path::new(&request.path)).unwrap();
        let label = f.file_window(&file).expect("file window");
        assert_eq!(
            f.query(&label),
            pairs(&[("window", "file"), ("path", file.to_str().unwrap())])
        );
        assert_eq!(f.file_opens(&label), [open_file(&file, None, None)]);

        f.run(&["a.txt:5:2"], &dir);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&file, dir.join("link.txt")).unwrap();
            f.run(&["link.txt"], &dir);
        }
        assert_eq!(f.take(), None, "S2 를 다시 띄우지 않는다");
        assert_eq!(f.labels(), [label.clone(), NEW_TAB.to_owned()]);
        let expected = vec![
            open_file(&file, Some(5), Some(2)),
            #[cfg(unix)]
            open_file(&file, None, None),
        ];
        assert_eq!(f.file_opens(&label), expected);
    }

    /// 「파일만 열기」 는 파일만 — 폴더 · 없는 경로 · 상대 경로는 창을 만들지 않는다.
    #[test]
    fn only_a_file_opens_a_file_window() {
        let f = Fixture::new();
        let dir = f.dir("x");
        for path in [dir.clone(), dir.join("missing.txt"), PathBuf::from("a.txt")] {
            assert!(f.open_file_only(&path).is_err(), "{}", path.display());
        }
        assert_eq!(f.labels(), Vec::<String>::new());
    }

    /// 설정 창의 「파일로 열기」 는 자리를 받아 경로를 정한다: 저장소 프로젝트의 공유 파일이 프로젝트 밖으로 가는 링크면 · `.pitwall`
    /// 폴더가 링크면 열지 않고, 보통 파일이면 연다(V1-21 리뷰).
    #[cfg(unix)]
    #[test]
    fn the_settings_window_does_not_open_a_linked_project_file() {
        use pw_core::config::keys::ConfigScope;
        let f = Fixture::new();
        let outside = f.dir("outside");
        fs::write(outside.join("project.toml"), "schema = 1\n").unwrap();
        let open = |id: &str, scope| {
            tauri::async_runtime::block_on(open_settings_file(
                f.app.handle().clone(),
                Some(id.to_owned()),
                scope,
            ))
        };
        // 공유 파일 자체가 링크.
        let linked = f.dir("linked");
        fs::create_dir_all(linked.join(".pitwall")).unwrap();
        std::os::unix::fs::symlink(
            outside.join("project.toml"),
            linked.join(".pitwall/project.toml"),
        )
        .unwrap();
        let id = f.add(&linked);
        assert!(open(&id, ConfigScope::Shared).is_err());
        // `.pitwall` 폴더가 링크.
        let folder = f.dir("folder");
        std::os::unix::fs::symlink(&outside, folder.join(".pitwall")).unwrap();
        let id = f.add(&folder);
        assert!(open(&id, ConfigScope::Shared).is_err());
        assert_eq!(f.labels(), Vec::<String>::new());
        // 보통 파일은 연다.
        let plain = f.dir("plain");
        fs::create_dir_all(plain.join(".pitwall")).unwrap();
        fs::write(plain.join(".pitwall/project.toml"), "schema = 1\n").unwrap();
        let id = f.add(&plain);
        open(&id, ConfigScope::Shared).unwrap();
        assert_eq!(f.labels().len(), 1);
    }

    /// 웰컴 창의 「파일만 열기」 는 사람이 고른 파일이라 `.pitwall` 안의 링크도 연다 — 링크 판정은 설정 창의 길에만 있다.
    #[cfg(unix)]
    #[test]
    fn open_file_only_opens_a_linked_pitwall_file() {
        let f = Fixture::new();
        let outside = f.dir("outside");
        fs::write(outside.join("project.toml"), "schema = 1\n").unwrap();
        let linked = f.dir("linked").join(".pitwall");
        fs::create_dir_all(&linked).unwrap();
        std::os::unix::fs::symlink(outside.join("project.toml"), linked.join("project.toml"))
            .unwrap();
        f.open_file_only(&linked.join("project.toml")).unwrap();
        assert_eq!(f.labels().len(), 1);
    }

    /// 「프로젝트로 열기」: 그 파일을 담는 프로젝트가 없으면 S2 를, 그사이 생겼으면 그 프로젝트 창을 연다. 단일 파일 창으로 돌아가지
    /// 않는다.
    #[test]
    fn open_as_project_asks_for_a_project_or_opens_the_one_that_now_holds_the_file() {
        let f = Fixture::new();
        let dir = f.dir("x");
        let file = dir.join("a.txt");
        fs::write(&file, "a").unwrap();
        f.open_file_only(&file).unwrap();
        open_as_project(f.app.handle(), &file);
        assert_eq!(
            f.take(),
            Some(FindProjectRequest {
                path: file.display().to_string(),
                line: None,
                col: None,
            })
        );
        let id = f.add(&dir);
        open_as_project(f.app.handle(), &file);
        assert_eq!(f.opens(&id), [open_file(&file, None, None)]);
    }

    fn open_file(path: &Path, line: Option<u32>, col: Option<u32>) -> ProjectOpen {
        ProjectOpen {
            file: Some(path.display().to_string()),
            line,
            col,
            ..ProjectOpen::default()
        }
    }

    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    /// `git worktree add` 와 같은 모양(gitdir.rs 시험과 같은 방법). 메인 `main/`, 워크트리 `wt/`.
    fn fake_worktree(f: &Fixture) -> (PathBuf, PathBuf) {
        let main = f.dir("main");
        let wt = f.dir("wt");
        let admin = f.dir("main/.git/worktrees/wt");
        fs::write(admin.join("commondir"), "../..\n").unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        fs::write(
            admin.join("gitdir"),
            format!("{}\n", wt.join(".git").display()),
        )
        .unwrap();
        (main, wt)
    }

    #[test]
    fn a_registered_directory_opens_its_project_window_and_marks_it_opened() {
        let f = Fixture::new();
        let root = f.dir("repo");
        let id = f.add(&root);
        f.run(&[root.to_str().unwrap()], &f.base);
        let label = windows::project_label(&id);
        assert_eq!(f.labels(), std::slice::from_ref(&label));
        assert_eq!(
            f.query(&label),
            pairs(&[("window", "project"), ("project", &id)])
        );
        assert_eq!(f.opens(&id), [], "디렉터리는 파일을 넘기지 않는다");
        assert!(f.registry.get(&id).unwrap().opened_at.is_some());
        assert_eq!(f.take(), None);
    }

    #[test]
    fn a_relative_file_with_line_and_column_opens_in_its_project() {
        let f = Fixture::new();
        let root = f.dir("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.rs"), "").unwrap();
        let id = f.add(&root);
        f.run(&["src/a.rs:3:9"], &root);
        assert_eq!(
            f.opens(&id),
            // 여는 경로는 정규화된(OS 구분자) 문자열이다 — Windows 에서 `join("src/a.rs")` 는 구분자가 섞인다.
            [open_file(&root.join("src").join("a.rs"), Some(3), Some(9))]
        );
    }

    /// 창이 없는 프로젝트에 파일 둘. 첫 파일이 창을 만들고 둘째는 「이미 있는 창」으로 간다 — 막 만든 웹뷰는 아직 리스너가
    /// 없으므로 이벤트에 실었다면 둘째가 사라진다. 창이 마운트할 때 꺼내는 큐에는 둘 다 있어야 한다.
    #[test]
    fn two_files_for_a_project_without_a_window_both_arrive() {
        let f = Fixture::new();
        let root = f.dir("repo");
        fs::write(root.join("a.rs"), "").unwrap();
        fs::write(root.join("b.rs"), "").unwrap();
        let id = f.add(&root);
        let a = root.join("a.rs");
        let b = root.join("b.rs");
        f.run(&[a.to_str().unwrap(), b.to_str().unwrap()], &f.base);
        assert_eq!(f.labels(), [windows::project_label(&id)]);
        assert_eq!(
            f.opens(&id),
            [open_file(&a, None, None), open_file(&b, None, None)]
        );
    }

    #[test]
    fn an_unregistered_worktree_opens_the_main_project_with_the_worktree() {
        let f = Fixture::new();
        let (main, wt) = fake_worktree(&f);
        let id = f.add(&main);
        f.run(&[wt.to_str().unwrap()], &f.base);
        assert_eq!(
            f.opens(&id),
            [ProjectOpen {
                worktree: Some(wt.display().to_string()),
                ..ProjectOpen::default()
            }]
        );
    }

    /// 프로젝트 창을 열면 Host Router 가 그 프로젝트를 로컬 Host 로 보낸다 — 창은 그 프로젝트로 연결한다(ipc.rs `caller_for`).
    #[test]
    fn opening_a_project_window_routes_its_project_to_the_local_host() {
        let f = Fixture::new();
        let id = f.add(&f.dir("repo"));
        let router = Arc::new(pw_core::HostRouter::new());
        router
            .add_host(Arc::new(pw_core::LocalHost::new(crate::LOCAL_HOST_ID)))
            .unwrap();
        f.app.manage(crate::ipc::IpcState::new(router.clone()));
        assert!(router.route(&id).is_err());
        open_project(f.app.handle(), &id, &ProjectOpen::default()).unwrap();
        assert_eq!(router.route(&id).unwrap().id(), crate::LOCAL_HOST_ID);
    }

    /// 웰컴 창(`open_project_window`)이 워크트리 디렉터리를 `file` 로 넘겨도 파일로 보내지 않는다(받는 쪽 방어).
    #[test]
    fn a_directory_passed_as_the_file_is_dropped_with_its_line_and_column() {
        let f = Fixture::new();
        let (main, wt) = fake_worktree(&f);
        let id = f.add(&main);
        let directory = ProjectOpen {
            worktree: Some(wt.display().to_string()),
            file: Some(wt.display().to_string()),
            line: Some(1),
            col: Some(2),
            checkout: None,
        };
        open_project(f.app.handle(), &id, &directory).unwrap();
        assert_eq!(
            f.opens(&id),
            [ProjectOpen {
                worktree: Some(wt.display().to_string()),
                ..ProjectOpen::default()
            }]
        );
        // 남는 것이 없으면 창만 앞으로 가져온다. 파일 없는 줄 · 열도 버린다.
        let only_lines = ProjectOpen {
            line: Some(3),
            ..ProjectOpen::default()
        };
        open_project(f.app.handle(), &id, &only_lines).unwrap();
        assert_eq!(f.opens(&id), []);
    }

    #[test]
    fn an_unknown_path_asks_the_welcome_window_to_find_a_project() {
        let f = Fixture::new();
        let (_main, wt) = fake_worktree(&f);
        let notified = Arc::new(Mutex::new(0));
        let count = Arc::clone(&notified);
        f.app
            .listen_any(FIND_PROJECT_EVENT, move |_| *count.lock().unwrap() += 1);
        let file = wt.join("x.rs");
        fs::write(&file, "").unwrap();
        f.run(&[format!("{}:5", file.display()).as_str()], &f.base);
        assert_eq!(f.labels(), [NEW_TAB]);
        assert_eq!(*notified.lock().unwrap(), 1);
        assert_eq!(
            f.take(),
            Some(FindProjectRequest {
                path: file.display().to_string(),
                line: Some(5),
                col: None,
            })
        );
        assert_eq!(f.take(), None, "꺼내면 비운다");
    }

    #[test]
    fn a_newer_find_project_request_replaces_an_unclaimed_one() {
        let f = Fixture::new();
        let a = f.dir("a");
        let b = f.dir("b");
        f.run(&[a.to_str().unwrap()], &f.base);
        f.run(&[b.to_str().unwrap()], &f.base);
        assert_eq!(f.take().map(|r| r.path), Some(b.display().to_string()));
    }

    /// 콜드 스타트(setup)와 두 번째 실행(플러그인 콜백)이 부르는 입구. 첫 요소(실행 파일)를 빼고 [`handle`] 로 간다.
    #[test]
    fn dispatch_skips_the_executable_and_opens_on_a_blocking_thread() {
        let f = Fixture::new();
        let root = f.dir("repo");
        let id = f.add(&root);
        dispatch(
            f.app.handle(),
            vec!["/usr/local/bin/pitwall".into(), "repo".into()],
            f.base.display().to_string(),
        );
        let label = windows::project_label(&id);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while f.app.get_webview(&label).is_none() {
            assert!(std::time::Instant::now() < deadline, "창이 열리지 않았다");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(f.labels(), [label]);
    }

    #[test]
    fn no_path_brings_up_the_welcome_window() {
        let f = Fixture::new();
        f.run(&[], &f.base);
        assert_eq!(f.labels(), [NEW_TAB]);
        assert_eq!(f.take(), None);
    }

    #[test]
    fn opening_an_unknown_project_id_creates_no_window() {
        let f = Fixture::new();
        let err = open_project(f.app.handle(), "../nope", &ProjectOpen::default()).unwrap_err();
        assert!(err.contains("unknown project"), "{err}");
        assert_eq!(f.labels(), Vec::<String>::new());
    }

    #[test]
    fn an_already_open_project_window_is_reused_for_the_next_invocation() {
        let f = Fixture::new();
        let root = f.dir("repo");
        fs::write(root.join("b.rs"), "").unwrap();
        let id = f.add(&root);
        f.run(&[root.to_str().unwrap()], &f.base);
        assert_eq!(f.opens(&id), []);
        f.run(&["b.rs:2"], &root);
        assert_eq!(f.labels(), [windows::project_label(&id)]);
        assert_eq!(f.opens(&id), [open_file(&root.join("b.rs"), Some(2), None)]);
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@pitwall.invalid"])
            .args([
                "-c",
                "commit.gpgsign=false",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    struct Mini(Arc<pw_core::registry::bundle::machine::HostMachine>);

    impl pw_core::registry::bundle::add::RemoteMachines for Mini {
        fn machine(
            &self,
            id: &str,
        ) -> Option<Arc<dyn pw_core::registry::bundle::add::BundleMachine>> {
            (id == "mini").then(|| Arc::clone(&self.0) as _)
        }
    }

    fn add_member(
        registry: &Registry,
        to: pw_core::registry::bundle::add::AddTo<'_>,
        path: &Path,
    ) -> ProjectBundle {
        let outcome = tauri::async_runtime::block_on(pw_core::registry::bundle::add::add_member(
            registry,
            to,
            "mini",
            path.to_str().unwrap(),
            false,
        ))
        .unwrap();
        let pw_core::registry::bundle::add::AddMemberOutcome::Added { bundle } = outcome else {
            panic!("not added: {outcome:?}");
        };
        bundle
    }

    /// 18-m7-plan M7-11b ② · ③: 창은 묶음마다 하나다. 묶음 id 로 열면 `project-<묶음 id>` 창(원격만인 묶음도), 행 있는 묶음의 로컬
    /// 멤버 id 로 열어도 그 묶음 창이다. 암묵 묶음일 때 연 `project-<로컬 id>` 창이 남아 있으면 묶음이 행을 가진 뒤에도 그 창을 다시
    /// 쓴다 — 같은 묶음의 창이 둘 생기지 않는다. 모르는 묶음 id 는 창을 만들지 않는다.
    #[test]
    fn a_bundle_opens_one_window_whether_it_is_reached_by_its_id_or_its_local_project() {
        let f = Fixture::new();
        let mini_host = Arc::new(pw_core::LocalHost::with_config(
            "mini",
            AppPaths::under(&f.base.join("mini-app")),
        ));
        f.registry.set_remote_machines(Arc::new(Mini(Arc::new(
            pw_core::registry::bundle::machine::HostMachine::new("mini", mini_host),
        ))));
        let repo = f.dir("repo");
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "one"]);
        let clone = f.base.join("mini-repo");
        git(
            &f.base,
            &[
                "clone",
                "-q",
                repo.to_str().unwrap(),
                clone.to_str().unwrap(),
            ],
        );
        let only_repo = f.dir("mini-only");
        git(&only_repo, &["init", "-q"]);
        git(&only_repo, &["commit", "-q", "--allow-empty", "-m", "two"]);
        let p = f.add(&repo);

        // 원격만인 묶음: 묶음 id 창.
        let only = add_member(
            &f.registry,
            pw_core::registry::bundle::add::AddTo::NewRemote,
            &only_repo,
        );
        let front = windows::Activation::Front;
        assert!(open_project_as(f.app.handle(), &only.id, &ProjectOpen::default(), front).unwrap());
        assert!(
            !open_project_as(f.app.handle(), &only.id, &ProjectOpen::default(), front).unwrap()
        );
        let only_label = windows::project_label(&only.id);
        assert!(
            f.query(&only_label)
                .contains(&("project".into(), only.id.clone()))
        );

        // 「열었음」 은 원격만인 묶음에도 적힌다 — 최근 순서(웰컴의 줄)가 연 차례를 따른다(19-v1-plan V1-06).
        let opened = |id: &str| f.registry.bundle(id).unwrap().opened_at.expect("opened");
        assert!(opened(&only.id) > 0);

        // 암묵 묶음일 때 연 창 → 체크아웃을 더해 행 있는 묶음이 된 뒤 묶음 id 로 · 로컬 id 로 열어도 그 창.
        assert!(open_project_as(f.app.handle(), &p, &ProjectOpen::default(), front).unwrap());
        assert!(opened(&p) > opened(&only.id));
        assert!(
            !open_project_as(f.app.handle(), &only.id, &ProjectOpen::default(), front).unwrap()
        );
        assert!(
            opened(&only.id) > opened(&p),
            "원격만인 묶음을 다시 열면 앞으로 온다"
        );
        let bundle = add_member(
            &f.registry,
            pw_core::registry::bundle::add::AddTo::Bundle(&p),
            &clone,
        );
        assert!(pw_core::registry::bundle::is_bundle_row_id(&bundle.id));
        let file = ProjectOpen {
            file: Some(repo.join("a.txt").display().to_string()),
            ..ProjectOpen::default()
        };
        assert!(!open_project_as(f.app.handle(), &bundle.id, &file, front).unwrap());
        assert!(!open_project_as(f.app.handle(), &p, &ProjectOpen::default(), front).unwrap());
        let mut want = vec![windows::project_label(&p), only_label.clone()];
        want.sort();
        assert_eq!(f.labels(), want);
        assert_eq!(f.opens(&p), vec![file]);

        // 그 창이 없으면(닫힘 — mock 앱은 창을 곧바로 지우지 않아 열림 판정으로 본다) 묶음 id 창이다. 둘 다 열려 있으면 묶음 id 창.
        let labels = |open: &[&str]| {
            let open: Vec<String> = open.iter().map(|id| windows::project_label(id)).collect();
            move |label: &str| open.iter().any(|l| l == label)
        };
        assert_eq!(window_id_for(&bundle, labels(&[])), bundle.id);
        assert_eq!(window_id_for(&bundle, labels(&[&p])), p);
        assert_eq!(window_id_for(&bundle, labels(&[&p, &bundle.id])), bundle.id);
        assert_eq!(window_id_for(&only, labels(&[&p])), only.id);

        let unknown = "b-ffffffffffffffff";
        assert!(open_project_as(f.app.handle(), unknown, &ProjectOpen::default(), front).is_err());
        assert!(
            f.app
                .get_webview(&windows::project_label(unknown))
                .is_none()
        );
    }

    /// 19-v1-plan V1-06: 묶음 창은 그 묶음이 로컬 멤버를 잃었거나 사라졌을 때만 다시 열린다. 사라졌으면 넘긴 id(옛 로컬 멤버)의 창을
    /// 열고(`Moved`), 원격만이 됐으면 같은 창을 다시 읽는다(`Reload`). 넘긴 창 상태는 그 id 의 자리에 적힌다. 그 사이 옛 범위(로컬 멤버
    /// 프로젝트) 연결은 그 창 상태를 쓰지 못한다.
    #[test]
    fn a_bundle_window_reopens_only_after_its_bundle_lost_the_local_member() {
        use pw_rpc::ConnectionScope;

        let f = Fixture::new();
        let mini_host = Arc::new(pw_core::LocalHost::with_config(
            "mini",
            AppPaths::under(&f.base.join("mini-app")),
        ));
        f.registry.set_remote_machines(Arc::new(Mini(Arc::new(
            pw_core::registry::bundle::machine::HostMachine::new("mini", mini_host),
        ))));
        let repo = f.dir("repo");
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "one"]);
        let clone = f.base.join("mini-repo");
        git(
            &f.base,
            &[
                "clone",
                "-q",
                repo.to_str().unwrap(),
                clone.to_str().unwrap(),
            ],
        );
        let p = f.add(&repo);
        let old_scope = ConnectionScope::Project(p.clone());
        let state = serde_json::json!({ "version": 1, "worktrees": { "x": 1 } });
        let saved = |id: &str| f.registry.project_state(id).unwrap().state;
        let front = windows::Activation::Front;

        // 그대로인 묶음 · 묶음 창이 아닌 창은 거절한다.
        let first = add_member(
            &f.registry,
            pw_core::registry::bundle::add::AddTo::Bundle(&p),
            &clone,
        );
        open_project_as(f.app.handle(), &first.id, &ProjectOpen::default(), front).unwrap();
        let label = windows::project_label(&first.id);
        assert!(reopen_bundle_window(f.app.handle(), &label, &first.id, Some(&state)).is_err());
        assert!(
            reopen_bundle_window(f.app.handle(), &windows::project_label(&p), &p, None).is_err()
        );
        assert_eq!(saved(&p), None, "거절한 다시 열기는 상태를 쓰지 않는다");

        // 원격 멤버를 빼 묶음이 사라짐 → 옛 로컬 멤버의 창으로 옮긴다. 대상은 Rust 가 그 창의 기록으로 정한다 — 다른 id 는 거절.
        let other = f.add(&f.dir("other"));
        f.registry.remove_bundle_member(&first.id, "mini").unwrap();
        assert!(reopen_bundle_window(f.app.handle(), &label, &other, Some(&state)).is_err());
        assert_eq!(saved(&other), None, "거절한 다시 열기는 상태를 쓰지 않는다");
        assert!(f.app.get_webview(&windows::project_label(&other)).is_none());
        assert!(
            !f.registry
                .may_write_project_state(&old_scope, &first.id)
                .unwrap()
        );
        assert_eq!(
            reopen_bundle_window(f.app.handle(), &label, &p, Some(&state)),
            Ok(Reopened::Moved)
        );
        assert!(f.app.get_webview(&windows::project_label(&p)).is_some());
        assert_eq!(saved(&p), Some(state.clone()));

        // 로컬 멤버를 빼 원격만이 됨 → 같은 창을 다시 읽는다. 그 묶음 id 의 자리에 적힌다.
        let second = add_member(
            &f.registry,
            pw_core::registry::bundle::add::AddTo::Bundle(&p),
            &clone,
        );
        f.registry
            .remove_bundle_member(&second.id, LOCAL_MACHINE)
            .unwrap();
        assert!(
            !f.registry
                .may_write_project_state(&old_scope, &second.id)
                .unwrap()
        );
        let other_state = serde_json::json!({ "version": 1, "worktrees": {} });
        assert!(
            reopen_bundle_window(
                f.app.handle(),
                &windows::project_label(&second.id),
                &p,
                Some(&other_state)
            )
            .is_err(),
            "남은 묶음 창은 그 묶음으로만 다시 연다"
        );
        assert_eq!(
            reopen_bundle_window(
                f.app.handle(),
                &windows::project_label(&second.id),
                &second.id,
                Some(&other_state)
            ),
            Ok(Reopened::Reload)
        );
        assert_eq!(saved(&second.id), Some(other_state));
        assert_eq!(saved(&p), Some(state), "옛 로컬 멤버의 상태는 그대로");
    }
}
