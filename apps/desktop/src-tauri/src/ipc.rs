//! Tauri IPC transport: 웹뷰의 JSON-RPC 메시지를 Host 연결로 실어 나른다.
//!
//! - `rpc_page()`: 이 웹뷰의 현재 페이지 세대. 프런트엔드는 문서가 뜰 때 한 번 받아 둔다.
//! - `rpc_connect({ target, channel, page })`: [`HostRouter`] 로 Host 를 골라 연결을 열고 연결 id 를 돌려준다.
//!   Host 가 보내는 메시지(응답 · 스트림 청크 · 이벤트)는 `channel` 로 온다. 연결이 닫히면 마지막에
//!   [`CLOSED_FRAME`] 하나가 온다.
//! - `rpc_send({ conn, frame })`: JSON-RPC 메시지 하나를 그 연결로 보낸다.
//! - `rpc_disconnect({ conn })`: 연결을 닫는다.
//!
//! 연결은 그것을 연 웹뷰에 묶인다. 다른 웹뷰는 그 id 로 보내거나 닫을 수 없고, 웹뷰가 닫히거나 새로 로드되면
//! 그 웹뷰의 연결을 모두 닫는다 — 연결을 버리면 Host 가 진행 중 요청 · 스트림을 취소하고 구독을 걷는다
//! ([`pw_core::FrameSink`] 계약).
//!
//! 로컬 창은 데스크톱 사용자 본인이므로 호출자 role 은 owner 다. 단일 파일 창(M1-24, label `file-*`)의 연결은 그 창의 파일
//! 하나로 범위를 좁힌다([`caller_for`]) — 그 파일은 창을 만들 때 Rust 가 적어 둔 것이고 웹뷰가 보낸 값이 아니다. 그 창은 Host 로만
//! 연결한다(프로젝트를 대상으로 하는 연결은 거절). 프로젝트를 대상으로 하는 연결(범위 [`pw_rpc::ConnectionScope::Project`],
//! M1-25 의 `project.state.set` 이 본다)은 그 프로젝트의 창(label `project-<id>`, Rust 가 레지스트리를 확인하고 만든다)만 연다 —
//! 프로젝트 창도 다른 프로젝트로는 연결하지 못하고, 웰컴 · 설정 창은 Host 로만 연결한다. 프로젝트 창의 Host 연결(UI 로그 등)은 그대로
//! 연다. 다른 머신의 Host 는 새 탭 창만, 현황의 메서드만 부르게 연다([`OVERVIEW_METHODS`]). 호출자에는 그 웹뷰의 label 을 창 식별자로 싣는다([`pw_rpc::Caller::window`]) — 새로고침 · 웹뷰 재시작 뒤 같은 창의 새
//! 연결이 그 창의 DB 세션(열린 트랜잭션)을 이어받는 판정에 쓴다(M3-05).
//!
//! 리로드와의 경합은 페이지 세대로 막는다. 웹뷰마다 세대를 두고 `PageLoadEvent::Started` 마다 새 값으로 바꾼다.
//! Started 는 새 문서가 **커밋된** 시점이다(wry 가 세 백엔드 모두 커밋에 건다 — WKWebView `didCommitNavigation`,
//! WebView2 `ContentLoading`, WebKitGTK `Committed`). 그래서 새 문서의 JS 가 `rpc_page` 로 받는 세대는 언제나 새 값이고,
//! 옛 문서가 들고 있던 세대는 낡았다. invoke 는 어느 문서에서 왔는지 알려 주지 않으므로, 문서가 받은 세대를
//! `rpc_connect` 에 실어 보내게 하고, 등록할 때 그 세대가 아직 현재이고 창이 살아 있을 때만 받는다.
//! 커밋 직전에 옛 문서가 보낸 `rpc_connect` 가 Started 뒤에 처리돼도 낡은 세대라 거절된다 — 옛 문서는 응답을 받지 못해
//! 스스로 닫지 못하므로 등록되면 다음 리로드까지 유휴 연결로 남는다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use pw_core::registry::Registry;
use pw_core::registry::bundle::{LOCAL_MACHINE, is_bundle_row_id};
use pw_core::{FrameSink, HostError, HostRouter, Target};

use crate::tabs::{self, Tabs};
use crate::windows::{self, FileWindows, WindowKind};
use pw_rpc::{Caller, Role};
use serde::Serialize;
use serde_json::Value;
use tauri::ipc::{Channel, Invoke};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Builder, Emitter, EventTarget, Manager, Runtime, State, Url, Webview, Window,
    WindowEvent,
};

pub type ConnId = u64;

/// 연결이 닫혔음을 알리는 채널의 마지막 메시지. JSON-RPC 메시지가 아니다 — 프런트엔드 transport 가 가로채
/// `onClose` 로 바꾼다(`src/tauri-transport.ts`). Host 쪽이 먼저 닫는 경우(원격 Host 끊김 등)에도 대기 중 호출이
/// 다음 `send` 실패까지 걸려 있지 않게 한다.
pub const CLOSED_FRAME: &str = r#"{"pitwallTransport":"closed"}"#;

/// 웹뷰 label → 그 웹뷰의 현재 페이지와 그 페이지가 연 연결들.
type ConnTable = HashMap<String, PageConns>;

struct PageConns {
    /// 페이지 세대. 다시 로드될 때마다 앱 전체에서 유일한 새 값을 받는다.
    page: u64,
    conns: HashMap<ConnId, Box<dyn FrameSink>>,
}

pub struct IpcState {
    router: Arc<HostRouter>,
    next_conn: AtomicU64,
    next_page: AtomicU64,
    conns: Mutex<ConnTable>,
    /// 프로젝트 창의 묶음을 읽는 레지스트리([`IpcState::use_registry`]). 없으면(시험) 창은 label 의 로컬 프로젝트로만 연결한다.
    registry: OnceLock<Registry>,
}

impl IpcState {
    pub fn new(router: Arc<HostRouter>) -> Self {
        Self {
            router,
            next_conn: AtomicU64::new(1),
            next_page: AtomicU64::new(1),
            conns: Mutex::default(),
            registry: OnceLock::new(),
        }
    }

    /// 프로젝트 창이 연결해도 되는 체크아웃을 이 레지스트리의 묶음으로 가른다([`window_admits`]). 한 번만 받는다.
    pub fn use_registry(&self, registry: Registry) {
        let _ = self.registry.set(registry);
    }

    /// 프로젝트를 이 기기의 Host 에 묶는다 — 프로젝트 창은 그 프로젝트로 연결한다([`caller_for`]). 지금 프로젝트는 모두 로컬
    /// Host 에 있다. 이미 묶여 있으면 다시 묶어도 같다.
    pub fn bind_local_project(&self, project_id: &str) {
        if let Err(e) = self
            .router
            .bind_project(project_id.into(), crate::LOCAL_HOST_ID)
        {
            tracing::warn!(project_id, %e, "cannot route the project to the local host");
        }
    }

    fn conns(&self) -> MutexGuard<'_, ConnTable> {
        self.conns.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn new_page(&self) -> PageConns {
        PageConns {
            page: self.next_page.fetch_add(1, Ordering::Relaxed),
            conns: HashMap::new(),
        }
    }

    /// 이 웹뷰의 현재 페이지 세대. 처음 보는 웹뷰면 세대를 새로 매긴다.
    fn current_page(&self, label: &str) -> u64 {
        let mut table = self.conns();
        table
            .entry(label.to_owned())
            .or_insert_with(|| self.new_page())
            .page
    }

    /// 웹뷰에 새 페이지가 로드되기 시작했다. 옛 페이지의 연결을 모두 닫고 세대를 바꾼다. 닫은 수를 돌려준다.
    pub fn page_reloaded(&self, label: &str) -> usize {
        // 잠금 밖에서 버린다. 연결을 버리면 Host 쪽 정리(세션 close)가 돈다.
        let removed = {
            let mut table = self.conns();
            std::mem::replace(
                table
                    .entry(label.to_owned())
                    .or_insert_with(|| self.new_page()),
                self.new_page(),
            )
        };
        removed.conns.len()
    }

    /// 웹뷰가 사라졌다. 연결을 모두 닫는다. 닫은 수를 돌려준다.
    pub fn close_webview(&self, label: &str) -> usize {
        let removed = self.conns().remove(label);
        removed.map_or(0, |page| page.conns.len())
    }

    /// 연결을 등록한다. 연결을 여는 사이 페이지가 바뀌었거나(`page` 가 낡음) 웹뷰가 사라졌으면(`alive` 가 거짓)
    /// 등록하지 않는다 — 그때 `sink` 는 버려져 연결이 닫힌다.
    fn register(
        &self,
        label: &str,
        page: u64,
        alive: bool,
        id: ConnId,
        sink: Box<dyn FrameSink>,
    ) -> bool {
        let mut table = self.conns();
        if !alive {
            table.remove(label);
            return false;
        }
        match table.get_mut(label) {
            Some(current) if current.page == page => {
                current.conns.insert(id, sink);
                true
            }
            _ => false,
        }
    }

    #[cfg(test)]
    pub fn connection_count(&self, label: &str) -> usize {
        self.conns().get(label).map_or(0, |page| page.conns.len())
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IpcError {
    /// 라우팅 · 연결 실패.
    Host { error: HostError },
    /// 이 웹뷰가 연 연결이 아니거나 이미 닫혔다.
    UnknownConnection { conn: ConnId },
    /// 연결을 여는 사이 웹뷰가 다시 로드되거나 닫혔다. 연결은 닫았다.
    PageGone,
    /// 단일 파일 창이 Host 가 아닌 것(프로젝트)에 연결하려 했거나, 그 창의 파일이 적혀 있지 않다(이미 닫힌 창).
    FileScope,
    /// 그 프로젝트의 창이 아닌 창이 프로젝트로 연결하려 했다.
    ProjectScope,
}

/// transport 를 앱에 붙인다: 상태, command, 웹뷰가 닫히거나 다시 로드될 때의 정리.
pub fn install<R: Runtime>(builder: Builder<R>, router: Arc<HostRouter>) -> Builder<R> {
    let builder = builder
        .manage(IpcState::new(router))
        // Tauri 는 invoke handler 를 하나만 받으므로 앱의 다른 command 도 여기에 둔다. 창 종류별 허용 목록은 app_commands.rs.
        .invoke_handler(allow_listed(tauri::generate_handler![
            rpc_page,
            rpc_connect,
            rpc_send,
            rpc_disconnect,
            crate::menu::keymap_sync_menu,
            crate::menu::menu_step_tab,
            crate::windows::open_settings_window,
            crate::launch::open_project_window,
            crate::launch::reopen_project_window,
            crate::launch::open_file_window,
            crate::launch::open_settings_file,
            crate::launch::open_file_as_project,
            crate::launch::take_pending_find_project,
            crate::launch::start_project,
            crate::launch::take_pending_project_start,
            crate::launch::path_kind,
            crate::windows::take_pending_project_opens,
            crate::remote_open::note_input,
            crate::shell_command::install_shell_command,
            crate::clipboard::write_clipboard,
            crate::drop_import::import_drop,
            crate::file_copy::copy_files,
            crate::file_copy::copied_names,
            crate::perf::perf_first_frame,
            crate::perf::perf_hidden,
            crate::perf::perf_visible,
            crate::perf::perf_report,
            crate::update::window_close_cancelled,
            crate::update::check_for_updates,
            crate::approval_notice::mcp_approval_notify,
            crate::approval_notice::mcp_waiting_notify,
            crate::debug_attention::debug_stopped_attention,
            crate::tabs::commands::tabs_list,
            crate::tabs::commands::tabs_show,
            crate::tabs::commands::tabs_close,
            crate::tabs::commands::tabs_reorder,
            crate::tabs::commands::tabs_new,
            crate::tabs::commands::tabs_overview,
            crate::tabs::commands::tabs_new_window,
            crate::tabs::commands::tabs_open_here,
            crate::tabs::commands::tabs_move,
            crate::tabs::commands::tabs_move_targets,
            crate::tabs::commands::tabs_guard_close,
            crate::tabs::commands::tabs_ack_close,
            crate::tabs::commands::tabs_answer_close,
            crate::tabs::commands::tabs_set_title,
            crate::tabs::commands::tabs_set_marks,
            crate::tabs::commands::tabs_rendered,
            crate::tabs::commands::tabs_drag_move,
            crate::tabs::commands::tabs_drag_end,
            crate::tabs::commands::tabs_drop,
            crate::tabs::commands::tabs_drag_slots,
            crate::tabs::commands::tabs_set_visible,
            crate::tabs::commands::tabs_reload,
            crate::tabs::popout::tab_window_beside,
            crate::tabs::popout::tab_window_claim,
            crate::tabs::popout::tab_window_close,
            crate::tabs::popout::tab_window_raise,
            crate::tabs::commands::window_bring_forward,
            crate::tabs::commands::window_full_screen,
            crate::tabs::commands::window_set_theme
        ]))
        .on_window_event(|window, event| {
            let ours = matches!(event, WindowEvent::Focused(_)) && tabs::focus::is_ours(window);
            if !ours {
                on_window_event(window, event);
            }
        })
        // Finder 드롭(drop_import.rs). 시험 앱에는 상태가 없다.
        .on_webview_event(|webview, event| {
            if let Some(drops) = webview.try_state::<crate::drop_import::DropImport>() {
                crate::drop_import::on_webview_event(webview, event, &drops);
            }
        })
        .on_page_load(|webview, payload| on_page_load(webview, payload.event(), payload.url()));
    // Tauri 는 이 메서드를 macOS · iOS 에만 둔다.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(tabs::on_process_gone);
    builder
}

/// 부른 창의 종류에 열리지 않은 명령은 `handler` 에 넘기지 않고 거절한다([`crate::app_commands`]).
fn allow_listed<R: Runtime>(
    handler: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let command = invoke.message.command();
        if crate::app_commands::allowed(invoke.message.webview_ref().label(), command) {
            return handler(invoke);
        }
        let refusal = crate::app_commands::refusal(command);
        tracing::warn!(
            window = invoke.message.webview_ref().label(),
            command,
            "app command refused for this window kind"
        );
        invoke.resolver.reject(refusal);
        true
    }
}

/// 새로고침하면 프론트엔드는 연결 id 와 채널을 잃는다. 남은 연결은 아무도 닫지 못하므로 새 페이지가 시작될 때 닫는다.
pub fn on_page_load<R: Runtime>(webview: &Webview<R>, event: PageLoadEvent, url: &Url) {
    // 에디터 탭의 새 창에는 연결도 탭도 없다.
    if event == PageLoadEvent::Started && !tabs::popout::is_popout(webview.label()) {
        webview.state::<IpcState>().page_reloaded(webview.label());
        tabs::popout::owner_gone(webview.app_handle(), webview.label());
        tabs::on_page_started(webview, url);
    }
}

/// 웹뷰가 사라졌다 — 그 웹뷰의 것을 모두 정리한다. 탭을 닫는 길 · 탭 자리에서 웹뷰를 바꾸는 길 · 창이 사라지는 길이 모두 이것을 부른다
/// (tabs.rs 머리 주석).
pub fn webview_gone<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let ending = crate::launch::projects_of_tab(app, label);
    webview_gone_ending(app, label, &ending);
}

/// [`webview_gone`] 에 실행을 끝낼 프로젝트를 정해 준 것.
pub fn webview_gone_ending<R: Runtime>(app: &AppHandle<R>, label: &str, ending: &[String]) {
    if let Some(ipc) = app.try_state::<IpcState>() {
        ipc.close_webview(label);
    }
    tabs::popout::owner_gone(app, label);
    if let Some(files) = app.try_state::<FileWindows>() {
        files.forget(label);
    }
    // 프로젝트 탭이 사라지면 그 프로젝트의 실행을 끝낸다(17-m6-plan M6-02 ① — 실행이 남아 있으면 탭이 닫기 전에 확인한다,
    // M6-06 ⑥). 다시 불러오기 · 웹뷰 프로세스의 죽음은 탭을 없애지 않으므로 실행이 그대로다.
    for project in ending {
        pw_run::runs::project_closed(project);
    }
    // MCP 승인의 포커스 순서에서 뺀다(pw_mcp::approval).
    if let Some(mcp) = app.try_state::<pw_mcp::sessions::Sessions>() {
        mcp.approvals().window_closed(label);
    }
    // 그 웹뷰의 승인 알림 상태(approval_notice.rs)를 지운다.
    if let Some(notices) = app.try_state::<crate::approval_notice::ApprovalNotices>() {
        notices.focused(label);
    }
    // Finder 드롭 기록(drop_import.rs).
    if let Some(drops) = app.try_state::<crate::drop_import::DropImport>() {
        drops.drops.forget(label);
    }
}

/// 이 웹뷰가 앞에 왔다: 창이 앞에 왔고 그 창에 보이는 웹뷰이거나, 앞에 있는 창에서 이 탭으로 바꿨다. 시험 앱에는 상태가 없다.
pub fn came_forward<R: Runtime>(app: &AppHandle<R>, label: &str) {
    // 사람의 입력이다(원격의 열기 요청이 고를 Desktop — remote_open.rs).
    if let Some(input) = app.try_state::<Arc<crate::remote_open::LastInput>>() {
        input.note();
    }
    // MCP 승인의 「가장 최근에 앞에 있던 창」(pw_mcp::approval — 프로젝트 없는 요청이 갈 곳).
    if let Some(mcp) = app.try_state::<pw_mcp::sessions::Sessions>() {
        mcp.approvals().focused(label);
    }
    // 앞에 온 웹뷰의 승인 요청은 다시 OS 알림을 낼 수 있다(approval_notice.rs — 앞에 올 때까지 한 번).
    if let Some(notices) = app.try_state::<crate::approval_notice::ApprovalNotices>() {
        notices.focused(label);
    }
}

/// 사람이 지금 이 웹뷰를 보고 있는가: 창이 포커스를 가졌고, 탭이면 보이는 탭이다. 이 웹뷰가 그리는 새 창(`tabs::popout`)이 앞에 있어도 그렇다.
pub fn in_front<R: Runtime>(webview: &Webview<R>) -> bool {
    let shown = webview
        .try_state::<Tabs>()
        .is_none_or(|tabs| tabs.is_shown(webview.label()));
    (shown && tabs::focus::is_front(&webview.window()))
        || tabs::popout::is_in_front(webview.app_handle(), webview.label())
}

/// 창 이벤트. 탭 창의 label 은 웹뷰 label 이 아니다 — 그 창의 탭은 [`crate::tabs`] 가 안다. 설정 · 단일 파일 창은 웹뷰 하나가 창 하나라
/// 창 label 이 곧 웹뷰 label 이다.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let app = window.app_handle();
    let label = window.label();
    match event {
        WindowEvent::CloseRequested { api, .. } if tabs::on_close_requested(app, label) => {
            api.prevent_close();
        }
        WindowEvent::Destroyed if WindowKind::of_label(label).is_some() => {
            webview_gone(app, label);
        }
        WindowEvent::Focused(true) => {
            let shown = window
                .try_state::<Tabs>()
                .and_then(|tabs| tabs.active_in(label));
            if let Some(owner) = tabs::popout::owner_of(app, label) {
                came_forward(app, &owner);
            }
            // 아직 탭이 들지 않은 탭 창이면 앞에 온 웹뷰가 없다.
            if shown.is_some() || WindowKind::of_label(label).is_some() {
                came_forward(app, shown.as_deref().unwrap_or(label));
            }
        }
        WindowEvent::ThemeChanged(theme) => {
            for webview in window.webviews() {
                let target = EventTarget::webview_window(webview.label());
                let _ = app.emit_to(target, tabs::contract::THEME_CHANGED_EVENT, theme);
            }
        }
        _ => {}
    }
    tabs::on_window_event(window, event);
}

// Session 이 메시지를 처리하며 tokio 태스크를 띄우므로 command 는 async 로 둔다 — Tauri 의 async command 는
// tokio 런타임 위에서 돌고, 동기 command 는 메인 스레드에서 돌아 런타임이 없다.
#[tauri::command]
async fn rpc_page<R: Runtime>(webview: Webview<R>, state: State<'_, IpcState>) -> Result<u64, ()> {
    Ok(state.current_page(webview.label()))
}

/// `page` 는 이 문서가 `rpc_page` 로 받은 세대다. 지금 세대가 아니면 연결을 닫고 `PageGone` 을 돌려준다.
#[tauri::command]
async fn rpc_connect<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, IpcState>,
    target: Target,
    channel: Channel<Value>,
    page: u64,
) -> Result<ConnId, IpcError> {
    let label = webview.label().to_owned();
    let target = window_target(&state, &label, target);
    let caller = caller_for(&webview, &state, &target)?;
    // 원격 멤버는 창이 처음 열 때 라우터에 묶는다 — 위 판정이 그 창 묶음의 멤버임을 보았다. 그 머신이 붙어 있지 않으면 묶이지 않고
    // 아래 연결이 `unknownHost` 다(붙으면 다시 연다).
    if let Target::Member { host, project } = &target {
        let _ = state.router.bind_project(project.clone(), host);
    }
    let conn = state
        .router
        .connect(&target, caller)
        .await
        .map_err(|error| IpcError::Host { error })?;
    let sink = narrowed(&target, conn.sink, &channel);
    let id = state.next_conn.fetch_add(1, Ordering::Relaxed);
    // 웹뷰가 매니저에서 빠진 뒤에 정리([`webview_gone`])가 돈다 — 탭은 `Webview::close` 가, 창은 Tauri 가 Destroyed 를 넘기기 전에
    // 뺀다. 그래서 이 확인과 정리 중 어느 쪽이 먼저든 닫힌 웹뷰의 연결은 남지 않는다.
    let alive = webview.app_handle().get_webview(&label).is_some();
    if !state.register(&label, page, alive, id, sink) {
        return Err(IpcError::PageGone);
    }
    let mut source = conn.source;
    tauri::async_runtime::spawn(async move {
        // 연결이 닫히면 Host 가 남은 메시지(취소된 스트림의 stream.end 등)를 보낸 뒤 None 을 돌려준다.
        while let Some(frame) = source.recv().await {
            if channel.send(frame).is_err() {
                return;
            }
        }
        let closed: Value = serde_json::from_str(CLOSED_FRAME).expect("CLOSED_FRAME is JSON");
        let _ = channel.send(closed);
    });
    Ok(id)
}

/// 이 머신이 아닌 Host 를 고른 대상인가. 라우터가 모르는 id 도 그렇다 — 라우터에 묻고 정하면, 정한 뒤 연결하기 전에 그 머신이 붙었을 때
/// 좁히지 않은 연결이 열린다.
fn other_machine(target: &Target) -> bool {
    matches!(target, Target::HostId(id) if id != crate::LOCAL_HOST_ID)
}

/// 이 대상으로 연 연결이 넘길 메서드의 판정. 없으면 모두 넘긴다.
fn narrowing(target: &Target) -> Option<fn(&str) -> bool> {
    match target {
        // 원격만인 묶음 창의 자기 연결(묶음 id 범위 — `window_target`).
        Target::ProjectId(id) if is_bundle_row_id(id) => Some(bundle_window_admits),
        _ if other_machine(target) => Some(overview_admits),
        _ => None,
    }
}

/// 이 웹뷰가 여는 연결의 호출자(이 모듈 머리 주석). 단일 파일 창이 아니면 owner 전체이고, 프로젝트로 고른 연결의 범위는 Host
/// Router 가 그 프로젝트로 채운다(`HostRouter::connect`) — 원격 멤버(`Target::Member`)로 연 연결은 그 머신 프로젝트의 `Project`
/// 범위다(18-m7-plan M7-11).
fn caller_for<R: Runtime>(
    webview: &Webview<R>,
    state: &IpcState,
    target: &Target,
) -> Result<Caller, IpcError> {
    let label = webview.label();
    let kind = WindowKind::of_label(label);
    // 창이 Host 로 고르는 연결은 **이 머신의 Host** 뿐이다(M7-11 리뷰 F1). 다른 머신의 Host 를 고르면 링크가 그 머신의 Host 범위 owner
    // 연결을 연다 — 그 머신의 모든 프로젝트에 닿는다. 다른 머신은 묶음 멤버(`Target::Member`)로만 연다.
    // 예외는 새 탭 창 하나다(24-ssh-commands-plan.md 「다른 머신의 요청과 실행」): 탭을 열지 않은 프로젝트의 요청과 실행을 보이려면 그 범위가
    // 있어야 한다. 대신 그 연결은 [`OVERVIEW_METHODS`] 만 넘긴다([`narrowing`]). 붙어 있지 않은 머신이면 Router 가 `unknownHost` 로 낸다.
    if other_machine(target) && kind != Some(WindowKind::Welcome) {
        return Err(IpcError::ProjectScope);
    }
    if kind != Some(WindowKind::File) {
        let checkout = match target {
            Target::HostId(_) => None,
            Target::ProjectId(id) => Some((LOCAL_MACHINE, id.as_str())),
            Target::Member { host, project } => Some((host.as_str(), project.as_str())),
        };
        if let Some((machine, project)) = checkout {
            let admitted = windows::project_of_label(label).is_some_and(|window| {
                window_admits(state.registry.get(), window, machine, project)
            });
            if !admitted {
                return Err(IpcError::ProjectScope);
            }
        }
        // 창 label 은 새로고침 · 웹뷰 재시작에도 같다 — 같은 창의 새 연결이 그 창의 DB 세션을 이어받는다(M3-05).
        return Ok(Caller::new(Role::Owner).in_window(label));
    }
    if !matches!(target, Target::HostId(_)) {
        return Err(IpcError::FileScope);
    }
    let file = webview
        .try_state::<FileWindows>()
        .and_then(|files| files.file_of(label))
        .ok_or(IpcError::FileScope)?;
    Ok(Caller::file(Role::Owner, file).in_window(label))
}

/// 묶음 id 창(`project-b-…`)의 창 연결(M7-11 리뷰 F2 · M7-11b). 웹뷰는 창 쿼리의 id 로 `{projectId}` 를 고른다 — 묶음 id 는
/// 라우터가 모르는 id 라, 그 묶음의 **로컬 멤버 프로젝트**로 바꾸고, 로컬 멤버가 없으면(원격만인 묶음) 묶음 id 를 이 머신 Host 에
/// 묶어 그 id 범위로 연다(그 창의 상태 자리 — 아래). 다른 대상은 그대로다.
fn window_target(state: &IpcState, label: &str, target: Target) -> Target {
    let Target::ProjectId(id) = &target else {
        return target;
    };
    if !is_bundle_row_id(id) || windows::project_of_label(label) != Some(id.as_str()) {
        return target;
    }
    let Some(bundle) = state.registry.get().and_then(|r| r.bundle(id).ok()) else {
        // 모르는 묶음 — 그대로 두면 Router 가 모르는 프로젝트로 거절한다.
        return target;
    };
    match bundle.local_project() {
        Some(project) => Target::ProjectId(project.to_owned()),
        // 원격만인 묶음(M7-11b): 창 연결은 이 머신 Host 에 **그 묶음 id 범위**로 연다 — 그 창의 상태(`project.state.*` 의 묶음 id
        // 파일, pw-core `Registry::may_write_project_state`)를 쓰는 연결이다. 그 범위로 닿는 이 머신 프로젝트는 없다(묶음 id 는
        // 레지스트리의 프로젝트가 아니다 — 프로젝트를 받는 핸들러는 모르는 프로젝트로 거절한다).
        None => {
            state.bind_local_project(id);
            target
        }
    }
}

/// 원격만인 묶음 창의 자기 연결(이 머신 Host 의 묶음 id 범위 — [`window_target`])이 부를 수 있는 **읽기가 아닌** 메서드. 닫힌 표다
/// (18-m7-plan M7-11b 리뷰 1): 그 창의 상태 쓰기, 그 창의 「체크아웃 추가」(묶음 쓰기 — 그 창은 이 연결로 부른다), 상태바의 작업
/// 취소, UI 로그, MCP 승인의 답(M7-20). 나머지 쓰기 · 실행 · 위험 등급(도구 설치 · 제거 · 모드, 터미널, 실행, 파일 쓰기, git 쓰기 …)은 Host 에 넘기지 않고
/// `PERMISSION_DENIED` 로 답한다 — `Project(_)` 만 보고 id 를 확인하지 않는 관문(`pw_tools` `tool_grant` 등)이 묶음 id 를 프로젝트로
/// 받지 않게. 읽기 등급(`pw_rpc::Tier::Read` — 선언의 등급)과 프로토콜 메시지(취소 · credit · 구독)는 받는다: 그 창의 i18n · 키맵 ·
/// 설정 · 묶음 목록 · 구문 강조 · 작업 목록 같은 Host 전역 읽기이고, 프로젝트를 받는 읽기는 묶음 id 를 모르는 프로젝트로 거절한다.
pub const BUNDLE_WINDOW_WRITES: &[&str] = &[
    "bundle.addMember",
    "log.write",
    // 원격만 묶음 창이 이 Desktop 허브의 승인 요청(그 묶음의 다른 머신을 겨눈 이 Desktop 세션의 호출)에 답한다 — 듣기
    // (`mcp.approvals`)는 읽기라 이미 넘는다. 허브는 그 묶음 id 범위 연결만 답하게 한다(18-m7-plan M7-20 · M7-11b 판정).
    "mcp.approval.answer",
    "project.state.set",
    "task.cancel",
];

/// 새 탭 창이 붙어 있는 다른 머신의 Host 에 부를 수 있는 메서드(24-ssh-commands-plan.md 「다른 머신의 요청과 실행」). 닫힌 표다: 그 연결은
/// 그 머신의 모든 프로젝트에 닿는 범위라, 현황이 쓰는 것 말고는 읽기도 넘기지 않는다. 승인 규칙은 그 머신의 허브가 지킨다.
pub const OVERVIEW_METHODS: &[&str] = &[
    "mcp.approval.answer",
    "mcp.approval.open",
    "mcp.waiting",
    "project.list",
    "run.overview",
];

/// 다른 머신의 현황 연결이 이 메서드를 넘기는가([`OVERVIEW_METHODS`]). 이벤트는 구독하지 못한다.
pub fn overview_admits(method: &str) -> bool {
    use pw_rpc::protocol::{REQUEST_CANCEL, STREAM_CANCEL, STREAM_CREDIT};
    [REQUEST_CANCEL, STREAM_CREDIT, STREAM_CANCEL].contains(&method)
        || OVERVIEW_METHODS.contains(&method)
}

/// 묶음 id 범위 연결이 이 메서드를 Host 에 넘기는가([`BUNDLE_WINDOW_WRITES`]).
pub fn bundle_window_admits(method: &str) -> bool {
    use pw_rpc::protocol::{
        EVENTS_SUBSCRIBE, EVENTS_UNSUBSCRIBE, REQUEST_CANCEL, STREAM_CANCEL, STREAM_CREDIT,
    };
    if [
        REQUEST_CANCEL,
        STREAM_CREDIT,
        STREAM_CANCEL,
        EVENTS_SUBSCRIBE,
        EVENTS_UNSUBSCRIBE,
    ]
    .contains(&method)
        || BUNDLE_WINDOW_WRITES.contains(&method)
    {
        return true;
    }
    pw_rpc::methods()
        .iter()
        .any(|m| m.meta.name == method && m.meta.tier == pw_rpc::Tier::Read)
}

/// 대상에 맞게 좁힌 `sink`([`narrowing`]).
fn narrowed(
    target: &Target,
    inner: Box<dyn FrameSink>,
    reply: &Channel<Value>,
) -> Box<dyn FrameSink> {
    match narrowing(target) {
        Some(admits) => Box::new(NarrowSink {
            inner,
            reply: reply.clone(),
            admits,
        }),
        None => inner,
    }
}

/// `admits` 를 지나지 않는 요청에는 Host 대신 `PERMISSION_DENIED` 로 답하고(알림이면 버린다), 나머지는 그대로 넘긴다.
struct NarrowSink {
    inner: Box<dyn FrameSink>,
    reply: Channel<Value>,
    admits: fn(&str) -> bool,
}

impl FrameSink for NarrowSink {
    fn send(&self, frame: Value) {
        let Some(method) = frame.get("method").and_then(Value::as_str) else {
            return self.inner.send(frame);
        };
        if (self.admits)(method) {
            return self.inner.send(frame);
        }
        tracing::warn!(
            method,
            "a window asked for a method outside the table of its connection"
        );
        if let Some(id) = frame.get("id") {
            let _ = self.reply.send(serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": pw_rpc::code::PERMISSION_DENIED,
                    "message": format!("this window's connection cannot call `{method}`"),
                },
            }));
        }
    }
}

/// 프로젝트 창(label 의 id `window`)이 머신 `machine` 의 프로젝트 `project` 로 연결해도 되는가 — **그 창의 묶음 멤버뿐이다**
/// (08-remote-mobile.md 「창과 활성 체크아웃」). 창 id 는 행 있는 묶음 id(`b-…`)이거나 로컬 프로젝트 id 다. 로컬 프로젝트 id 면 그
/// 프로젝트가 든 묶음(행이 없으면 암묵 묶음 — 멤버는 그 프로젝트 하나)을 본다. 묶음을 못 찾으면(레지스트리 없음 · 모르는 id) 그
/// 로컬 프로젝트 하나만 받는다 — 라우팅 오류(모르는 프로젝트)는 Router 가 낸다.
fn window_admits(registry: Option<&Registry>, window: &str, machine: &str, project: &str) -> bool {
    let bundle = registry.and_then(|registry| {
        if is_bundle_row_id(window) {
            registry.bundle(window).ok()
        } else {
            registry.bundle_of(LOCAL_MACHINE, window).ok().flatten()
        }
    });
    match bundle {
        Some(bundle) => {
            bundle
                .member(machine)
                .is_some_and(|member| member.project_id == project)
                // 원격만인 묶음 창의 자기 연결(`window_target`) — 그 묶음 id 범위.
                || (machine == LOCAL_MACHINE
                    && project == bundle.id
                    && bundle.local_project().is_none())
        }
        None => machine == LOCAL_MACHINE && project == window,
    }
}

#[tauri::command]
async fn rpc_send<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, IpcState>,
    conn: ConnId,
    frame: Value,
) -> Result<(), IpcError> {
    let conns = state.conns();
    let sink = conns
        .get(webview.label())
        .and_then(|page| page.conns.get(&conn))
        .ok_or(IpcError::UnknownConnection { conn })?;
    sink.send(frame);
    Ok(())
}

#[tauri::command]
async fn rpc_disconnect<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, IpcState>,
    conn: ConnId,
) -> Result<(), IpcError> {
    let removed = state
        .conns()
        .get_mut(webview.label())
        .and_then(|page| page.conns.remove(&conn));
    match removed {
        Some(_) => Ok(()),
        None => Err(IpcError::UnknownConnection { conn }),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::Duration;

    use pw_core::methods::{DemoTaskUpdate, Pong};
    use pw_core::task::{TOPIC_FINISHED, TaskFinishedEvent};
    use pw_core::{Filter, LocalHost, Received, Scope, Subscription, TaskStatus};
    use pw_rpc::protocol::StreamOpened;
    use serde_json::json;
    use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
    use tauri::test::{
        INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
    };
    use tauri::webview::InvokeRequest;
    use tauri::{App, WebviewWindow, WebviewWindowBuilder};

    use super::*;

    struct Fixture {
        app: App<MockRuntime>,
        host: Arc<LocalHost>,
        /// 채널로 나간 메시지: (채널 id, JSON).
        frames: mpsc::Receiver<(u32, Value)>,
    }

    fn fixture() -> Fixture {
        let f = fixture_with(LocalHost::new("local"));
        f.app.state::<IpcState>().bind_local_project("p1");
        f
    }

    fn fixture_with(host: LocalHost) -> Fixture {
        let host = Arc::new(host);
        let router = Arc::new(HostRouter::new());
        router.add_host(host.clone()).unwrap();
        let (tx, frames) = mpsc::channel();
        // mock 웹뷰에는 JS 가 없다. 채널로 나가는 메시지를 가로채 테스트로 돌린다.
        let builder =
            mock_builder().channel_interceptor(move |_webview, callback, _index, body| {
                if let InvokeResponseBody::Json(json) = body {
                    let _ = tx.send((callback.0, serde_json::from_str(json).unwrap()));
                }
                true
            });
        let app = install(builder, router)
            .manage(crate::windows::PendingOpens::default())
            .manage(FileWindows::default())
            .build(mock_context(noop_assets()))
            .unwrap();
        Fixture { app, host, frames }
    }

    fn window(app: &App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, label, Default::default())
            .build()
            .unwrap()
    }

    fn invoke(
        webview: &WebviewWindow<MockRuntime>,
        cmd: &str,
        args: Value,
    ) -> Result<Value, Value> {
        get_ipc_response(
            webview,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                // 앱 페이지의 주소. Windows(WebView2)는 커스텀 프로토콜을 `http://tauri.localhost` 로 연다 — 다른 주소는 원격 페이지로
                // 보아 명령 권한이 없다(`rpc_page not allowed`). Tauri `test` 모듈 문서와 같은 분기다.
                url: if cfg!(any(windows, target_os = "android")) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
    }

    fn connect(webview: &WebviewWindow<MockRuntime>, channel: u32, target: Value) -> ConnId {
        let page = invoke(webview, "rpc_page", json!({})).unwrap();
        let id = invoke(
            webview,
            "rpc_connect",
            json!({"target": target, "channel": format!("__CHANNEL__:{channel}"), "page": page}),
        )
        .unwrap();
        serde_json::from_value(id).unwrap()
    }

    fn send(
        webview: &WebviewWindow<MockRuntime>,
        conn: ConnId,
        frame: Value,
    ) -> Result<Value, Value> {
        invoke(webview, "rpc_send", json!({"conn": conn, "frame": frame}))
    }

    fn next_frame(f: &Fixture, channel: u32) -> Value {
        loop {
            let (id, frame) = f
                .frames
                .recv_timeout(Duration::from_secs(5))
                .expect("no frame on the channel");
            if id == channel {
                return frame;
            }
        }
    }

    fn finished_events(host: &LocalHost) -> Subscription {
        host.bus()
            .subscribe(Filter::all().scope(Scope::Host).topics([TOPIC_FINISHED]))
    }

    fn wait_finished(sub: &mut Subscription) -> TaskStatus {
        tauri::async_runtime::block_on(async {
            match tokio_timeout(sub.recv()).await {
                Some(Received::Event(e)) => {
                    serde_json::from_value::<TaskFinishedEvent>(e.payload.clone())
                        .unwrap()
                        .status
                }
                other => panic!("expected a finished event, got {other:?}"),
            }
        })
    }

    async fn tokio_timeout<F: std::future::Future>(fut: F) -> F::Output {
        tokio::time::timeout(Duration::from_secs(5), fut)
            .await
            .expect("timed out")
    }

    /// 데모 작업을 열고 첫 진행 청크까지 받는다. 스트림 id 를 돌려준다.
    fn start_demo(
        f: &Fixture,
        webview: &WebviewWindow<MockRuntime>,
        conn: ConnId,
        channel: u32,
    ) -> u64 {
        send(
            webview,
            conn,
            json!({"jsonrpc": "2.0", "id": 1, "method": "host.demoTask",
                   "params": {"steps": 1000, "intervalMs": 10}}),
        )
        .unwrap();
        let opened: StreamOpened =
            serde_json::from_value(next_frame(f, channel)["result"].clone()).unwrap();
        send(
            webview,
            conn,
            json!({"jsonrpc": "2.0", "method": "stream.credit",
                   "params": {"streamId": opened.stream_id, "credit": 1}}),
        )
        .unwrap();
        let chunk = next_frame(f, channel);
        assert_eq!(chunk["method"], "stream.chunk");
        assert!(matches!(
            serde_json::from_value(chunk["params"]["data"].clone()).unwrap(),
            DemoTaskUpdate::Progress { .. }
        ));
        opened.stream_id
    }

    #[test]
    fn ping_round_trips_through_ipc() {
        let f = fixture();
        let welcome = window(&f.app, "welcome-1");
        let conn = connect(&welcome, 7, json!({"hostId": "local"}));

        send(
            &welcome,
            conn,
            json!({"jsonrpc": "2.0", "id": 1, "method": "host.ping", "params": {"nonce": "n1"}}),
        )
        .unwrap();
        let frame = next_frame(&f, 7);
        assert_eq!(frame["id"], 1);
        let pong: Pong = serde_json::from_value(frame["result"].clone()).unwrap();
        assert_eq!(pong.nonce, "n1");
        assert_eq!(pong.host_id, "local");
    }

    /// 묶음을 모르는 창(레지스트리가 없다)은 자기 로컬 프로젝트로만 연결한다 — 다른 머신의 같은 id(`Target::Member`)로는 연결하지
    /// 못한다(거절이 없으면 라우터가 그 머신 프로젝트로 owner 연결을 연다). 묶음 멤버의 연결은
    /// `a_bundle_window_connects_only_to_its_members_and_a_remote_one_is_scoped_to_that_project`.
    #[test]
    fn a_window_without_a_bundle_cannot_reach_another_machine() {
        let f = fixture();
        f.app
            .state::<IpcState>()
            .router
            .add_host(Arc::new(LocalHost::new("mini")))
            .unwrap();
        let w = window(&f.app, "project-p1");
        let page = invoke(&w, "rpc_page", json!({})).unwrap();
        let err = invoke(
            &w,
            "rpc_connect",
            json!({"target": {"member": {"host": "mini", "project": "p1"}},
                   "channel": "__CHANNEL__:1", "page": page}),
        )
        .unwrap_err();
        assert_eq!(err, json!({"kind": "projectScope"}));
        assert_eq!(f.app.state::<IpcState>().connection_count("project-p1"), 0);
    }

    /// 프로젝트 창은 자기 프로젝트로 연결한다(Host Router 가 고른다). 다른 프로젝트로는 연결하지 못하고, Host Router 가 모르는
    /// 프로젝트는 라우팅 오류다.
    #[test]
    fn connecting_by_project_routes_and_unknown_project_is_an_error() {
        let f = fixture();
        let w = window(&f.app, "project-p1");
        connect(&w, 1, json!({"projectId": "p1"}));
        let page = invoke(&w, "rpc_page", json!({})).unwrap();
        let err = invoke(
            &w,
            "rpc_connect",
            json!({"target": {"projectId": "nope"}, "channel": "__CHANNEL__:2", "page": page}),
        )
        .unwrap_err();
        assert_eq!(err, json!({"kind": "projectScope"}));
        assert_eq!(f.app.state::<IpcState>().connection_count("project-p1"), 1);

        let unknown = window(&f.app, "project-nope");
        let page = invoke(&unknown, "rpc_page", json!({})).unwrap();
        let err = invoke(
            &unknown,
            "rpc_connect",
            json!({"target": {"projectId": "nope"}, "channel": "__CHANNEL__:3", "page": page}),
        )
        .unwrap_err();
        assert_eq!(
            err,
            json!({"kind": "host", "error": {"kind": "unknownProject", "id": "nope"}})
        );
    }

    /// `project.state.set` 은 그 프로젝트 창이 자기 프로젝트로 연 연결만 한다(M1-25). 같은 창의 Host 연결(UI 로그 등), 다른
    /// 프로젝트 창, 웰컴 · 설정 · 단일 파일 창은 쓰지 못하고, 웰컴 · 설정 창과 다른 프로젝트 창은 그 프로젝트로 연결하지도 못한다.
    #[test]
    fn only_a_project_windows_own_connection_saves_its_state() {
        let tmp = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(tmp.path()).unwrap();
        let host =
            LocalHost::with_config("local", pw_core::config::AppPaths::under(&base.join("app")));
        let registry = host.registry().unwrap().clone();
        let project = |name: &str| {
            let root = base.join(name);
            std::fs::create_dir_all(&root).unwrap();
            registry
                .create(pw_core::registry::NewProject {
                    root,
                    ..Default::default()
                })
                .unwrap()
                .id
        };
        let (a, b) = (project("a"), project("b"));
        let f = fixture_with(host);
        // 프로젝트 창을 열 때(launch::open_project) 묶는 것과 같다.
        for id in [&a, &b] {
            f.app.state::<IpcState>().bind_local_project(id);
        }
        let mut channel = 0;
        let mut set = |w: &WebviewWindow<MockRuntime>, target: Value, id: &str| {
            channel += 1;
            let conn = connect(w, channel, target);
            send(
                w,
                conn,
                json!({"jsonrpc": "2.0", "id": 1, "method": "project.state.set",
                       "params": {"projectId": id, "state": {"by": w.label()}}}),
            )
            .unwrap();
            next_frame(&f, channel)
        };
        let denied = json!(pw_rpc::code::PERMISSION_DENIED);

        let wa = window(&f.app, &crate::windows::project_label(&a));
        let wb = window(&f.app, &crate::windows::project_label(&b));
        let saved = set(&wa, json!({"projectId": a}), &a);
        assert!(saved.get("error").is_none(), "{saved}");
        assert_eq!(
            set(&wa, json!({"hostId": "local"}), &a)["error"]["code"],
            denied
        );
        assert_eq!(
            set(&wb, json!({"projectId": b}), &a)["error"]["code"],
            denied
        );
        assert!(set(&wb, json!({"projectId": b}), &b).get("error").is_none());
        let welcome = window(&f.app, "welcome-1");
        let settings = window(&f.app, "settings");
        for w in [&welcome, &settings] {
            assert_eq!(
                set(w, json!({"hostId": "local"}), &a)["error"]["code"],
                denied,
                "{}",
                w.label()
            );
        }
        let file_window = crate::windows::open_file(
            f.app.handle(),
            &base.join("a").join("x.txt"),
            &crate::windows::ProjectOpen::default(),
        )
        .unwrap();
        assert_eq!(
            set(&file_window, json!({"hostId": "local"}), &a)["error"]["code"],
            denied
        );

        for w in [&welcome, &settings, &wb] {
            let page = invoke(w, "rpc_page", json!({})).unwrap();
            let err = invoke(
                w,
                "rpc_connect",
                json!({"target": {"projectId": a}, "channel": "__CHANNEL__:99", "page": page}),
            )
            .unwrap_err();
            assert_eq!(err, json!({"kind": "projectScope"}), "{}", w.label());
        }
        let state = registry.project_state(&a).unwrap().state;
        assert_eq!(state, Some(json!({"by": wa.label()})));
    }

    /// 그 저장소의 커밋 하나를 만든다(묶음 판정은 실제 git 역사를 본다).
    fn git(dir: &std::path::Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@pitwall.invalid"])
            .args([
                "-c",
                "commit.gpgsign=false",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(["-c", "protocol.file.allow=always"])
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

    struct Machines(Arc<pw_core::registry::bundle::machine::HostMachine>);

    /// 다른 머신의 Host 처럼 보이는 Host(`is_remote`) — 링크로 붙은 머신의 자리.
    struct Remote(&'static str, Arc<LocalHost>);

    fn add_machine(f: &Fixture, host: Arc<LocalHost>) {
        let machine = Arc::new(Remote("mini", host));
        f.app.state::<IpcState>().router.add_host(machine).unwrap();
    }

    impl pw_core::Host for Remote {
        fn id(&self) -> &str {
            self.0
        }
        fn connect(
            &self,
            caller: Caller,
        ) -> pw_core::BoxFuture<'_, Result<pw_core::Connection, HostError>> {
            self.1.connect(caller)
        }
        fn is_remote(&self) -> bool {
            true
        }
    }

    impl pw_core::registry::bundle::add::RemoteMachines for Machines {
        fn machine(
            &self,
            id: &str,
        ) -> Option<Arc<dyn pw_core::registry::bundle::add::BundleMachine>> {
            (id == "mini").then(|| Arc::clone(&self.0) as _)
        }
    }

    /// 18-m7-plan M7-11b: 원격만인 묶음 창(로컬 멤버 없음)의 창 연결은 이 머신 Host 에 **그 묶음 id 범위**로 열린다 — 그 연결로 그
    /// 창의 상태(묶음 id 의 파일)를 쓰고, 이 머신 프로젝트의 상태는 쓰지 못한다. 다른 프로젝트 창 · 웰컴 창은 그 묶음 id 로 연결하지
    /// 못하고, 그 묶음 창도 다른 묶음 id · 이 머신 프로젝트로는 연결하지 못한다.
    #[test]
    fn a_remote_only_bundle_window_connects_to_its_own_bundle_and_keeps_its_state_there() {
        let tmp = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(tmp.path()).unwrap();
        let local =
            LocalHost::with_config("local", pw_core::config::AppPaths::under(&base.join("app")));
        let mini = Arc::new(LocalHost::with_config(
            "mini",
            pw_core::config::AppPaths::under(&base.join("mini-app")),
        ));
        let registry = local.registry().unwrap().clone();
        registry.set_remote_machines(Arc::new(Machines(Arc::new(
            pw_core::registry::bundle::machine::HostMachine::new("mini", mini.clone()),
        ))));
        let repo = base.join("mini-repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "one"]);
        std::fs::create_dir_all(base.join("local-app")).unwrap();
        let a = registry
            .create(pw_core::registry::NewProject {
                root: base.join("local-app"),
                ..Default::default()
            })
            .unwrap()
            .id;
        let add = |path: &std::path::Path| {
            let outcome =
                tauri::async_runtime::block_on(pw_core::registry::bundle::add::add_member(
                    &registry,
                    pw_core::registry::bundle::add::AddTo::NewRemote,
                    "mini",
                    path.to_str().unwrap(),
                    false,
                ))
                .unwrap();
            let pw_core::registry::bundle::add::AddMemberOutcome::Added { bundle } = outcome else {
                panic!("not added: {outcome:?}");
            };
            bundle
        };
        let bundle = add(&repo);
        assert_eq!(bundle.local_project(), None);
        let other_repo = base.join("mini-repo-2");
        std::fs::create_dir_all(&other_repo).unwrap();
        git(&other_repo, &["init", "-q"]);
        git(&other_repo, &["commit", "-q", "--allow-empty", "-m", "two"]);
        let other_bundle = add(&other_repo);

        let f = fixture_with(local);
        f.app.state::<IpcState>().use_registry(registry.clone());
        f.app.state::<IpcState>().bind_local_project(&a);
        f.app.state::<IpcState>().router.add_host(mini).unwrap();
        let denied = json!(pw_rpc::code::PERMISSION_DENIED);
        let mut channel = 0;
        let mut set = |w: &WebviewWindow<MockRuntime>, target: Value, id: &str| {
            channel += 1;
            let conn = connect(w, channel, target);
            send(
                w,
                conn,
                json!({"jsonrpc": "2.0", "id": 1, "method": "project.state.set",
                       "params": {"projectId": id, "state": {"by": w.label()}}}),
            )
            .unwrap();
            next_frame(&f, channel)
        };
        let label = crate::windows::project_label(&bundle.id);
        let w = window(&f.app, &label);
        let saved = set(&w, json!({"projectId": bundle.id}), &bundle.id);
        assert!(saved.get("error").is_none(), "{saved}");
        assert_eq!(
            set(&w, json!({"projectId": bundle.id}), &a)["error"]["code"],
            denied
        );
        assert_eq!(
            set(&w, json!({"projectId": bundle.id}), &other_bundle.id)["error"]["code"],
            denied
        );
        assert_eq!(
            registry.project_state(&bundle.id).unwrap().state,
            Some(json!({"by": label}))
        );
        // 리뷰 1: 그 연결은 닫힌 표의 쓰기와 읽기 등급만 Host 에 넘긴다 — 도구 설치 · 제거 · 모드, 터미널, 파일 쓰기는 Host 에 닿기 전에
        // 거절(`Project(_)` 만 보는 관문이 묶음 id 를 프로젝트로 받지 않게). 읽기(i18n)는 그대로 간다.
        let mut call = |method: &str, params: Value| {
            channel += 1;
            let conn = connect(&w, channel, json!({"projectId": bundle.id}));
            send(
                &w,
                conn,
                json!({"jsonrpc": "2.0", "id": 7, "method": method, "params": params}),
            )
            .unwrap();
            next_frame(&f, channel)
        };
        for method in [
            "tools.install",
            "tools.uninstall",
            "tools.setMode",
            "tools.update",
            "tools.rollback",
            "terminal.create",
            "fs.write",
        ] {
            let answer = call(method, json!({}));
            assert_eq!(answer["error"]["code"], denied, "{method}: {answer}");
            assert!(
                answer["error"]["message"]
                    .as_str()
                    .is_some_and(|m| m.contains("connection cannot call")),
                "{method}: {answer}"
            );
        }
        let read = call("bundle.list", Value::Null);
        assert!(read.get("result").is_some(), "{read}");
        let refused = |w: &WebviewWindow<MockRuntime>, target: Value| {
            let page = invoke(w, "rpc_page", json!({})).unwrap();
            invoke(
                w,
                "rpc_connect",
                json!({"target": target, "channel": "__CHANNEL__:96", "page": page}),
            )
            .unwrap_err()
        };
        for target in [
            json!({"projectId": a}),
            json!({"projectId": other_bundle.id}),
        ] {
            assert_eq!(
                refused(&w, target.clone()),
                json!({"kind": "projectScope"}),
                "{target}"
            );
        }
        for other in [
            window(&f.app, &crate::windows::project_label(&a)),
            window(&f.app, &crate::windows::project_label(&other_bundle.id)),
            window(&f.app, "welcome-1"),
        ] {
            assert_eq!(
                refused(&other, json!({"projectId": bundle.id})),
                json!({"kind": "projectScope"}),
                "{}",
                other.label()
            );
        }
    }

    /// 리뷰 1(M7-11b): 원격만인 묶음 창의 자기 연결이 넘기는 읽기 아닌 메서드는 정확히 [`BUNDLE_WINDOW_WRITES`] 다 — 쓰기 · 실행 ·
    /// 위험 등급 메서드를 하나 더 받게 하면 실패한다. 표의 이름은 모두 선언된 메서드다(이름이 바뀌면 실패).
    #[test]
    fn a_remote_only_bundle_window_passes_on_only_reads_and_its_table() {
        let all = pw_rpc::methods();
        let mut passed: Vec<&str> = all
            .iter()
            .filter(|m| m.meta.tier != pw_rpc::Tier::Read && bundle_window_admits(m.meta.name))
            .map(|m| m.meta.name)
            .collect();
        passed.sort_unstable();
        assert_eq!(passed, BUNDLE_WINDOW_WRITES);
        for name in BUNDLE_WINDOW_WRITES {
            assert!(all.iter().any(|m| m.meta.name == *name), "{name}");
        }
        for name in [
            "tools.install",
            "tools.uninstall",
            "tools.setMode",
            "terminal.create",
        ] {
            assert!(!bundle_window_admits(name), "{name}");
        }
        assert!(bundle_window_admits("i18n.get"));
        assert!(!bundle_window_admits("no.such.method"));
        // 원격만 묶음 창이 그 묶음의 다른 머신을 겨눈 승인 요청을 듣고 답한다(18-m7-plan M7-20 · M7-11b 판정).
        assert!(bundle_window_admits("mcp.approvals"));
        assert!(bundle_window_admits("mcp.approval.answer"));
    }

    /// 18-m7-plan M7-11: 묶음 창은 그 묶음 멤버의 체크아웃으로만 연결한다. 원격 멤버로 연 연결의 범위는 **그 머신 프로젝트**의
    /// `Project` 다 — 그 연결로는 그 머신 프로젝트의 상태를 쓰고, 이 머신 프로젝트의 상태는 쓰지 못한다. 묶음 멤버가 아닌 그 머신의
    /// 프로젝트 · 다른 프로젝트 창 · 웰컴 창은 그 멤버로 연결하지 못한다.
    #[test]
    fn a_bundle_window_connects_only_to_its_members_and_a_remote_one_is_scoped_to_that_project() {
        let tmp = tempfile::tempdir().unwrap();
        // verbatim 경로(`\\?\C:\…`)가 아닌 정규화 — Windows 의 git 은 그 꼴의 작업 폴더를 만들지 못한다.
        let base = pw_core::registry::path::normalize(tmp.path()).unwrap();
        let local =
            LocalHost::with_config("local", pw_core::config::AppPaths::under(&base.join("app")));
        let mini = Arc::new(LocalHost::with_config(
            "mini",
            pw_core::config::AppPaths::under(&base.join("mini-app")),
        ));
        let registry = local.registry().unwrap().clone();
        let mini_registry = mini.registry().unwrap().clone();
        registry.set_remote_machines(Arc::new(Machines(Arc::new(
            pw_core::registry::bundle::machine::HostMachine::new("mini", mini.clone()),
        ))));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "one"]);
        let clone = base.join("mini-repo");
        git(
            &base,
            &[
                "clone",
                "-q",
                repo.to_str().unwrap(),
                clone.to_str().unwrap(),
            ],
        );
        let stranger = base.join("mini-other");
        std::fs::create_dir_all(&stranger).unwrap();
        let create = |registry: &Registry, root: &std::path::Path| {
            registry
                .create(pw_core::registry::NewProject {
                    root: root.to_owned(),
                    ..Default::default()
                })
                .unwrap()
                .id
        };
        let a = create(&registry, &repo);
        let other = create(&registry, &base.join("app"));
        let not_member = create(&mini_registry, &stranger);
        let outcome = tauri::async_runtime::block_on(pw_core::registry::bundle::add::add_member(
            &registry,
            pw_core::registry::bundle::add::AddTo::Bundle(&a),
            "mini",
            clone.to_str().unwrap(),
            false,
        ))
        .unwrap();
        let pw_core::registry::bundle::add::AddMemberOutcome::Added { bundle } = outcome else {
            panic!("not added: {outcome:?}");
        };
        let remote = bundle.member("mini").unwrap().project_id.clone();

        let f = fixture_with(local);
        f.app.state::<IpcState>().use_registry(registry.clone());
        f.app.state::<IpcState>().bind_local_project(&a);
        f.app.state::<IpcState>().bind_local_project(&other);
        let router = &f.app.state::<IpcState>().router;
        router.add_host(mini.clone()).unwrap();

        let member = json!({"host": "mini", "project": remote});
        let denied = json!(pw_rpc::code::PERMISSION_DENIED);
        let mut channel = 0;
        let mut set = |w: &WebviewWindow<MockRuntime>, target: Value, id: &str| {
            channel += 1;
            let conn = connect(w, channel, target);
            send(
                w,
                conn,
                json!({"jsonrpc": "2.0", "id": 1, "method": "project.state.set",
                       "params": {"projectId": id, "state": {"by": w.label()}}}),
            )
            .unwrap();
            next_frame(&f, channel)
        };
        // 로컬 멤버 프로젝트의 창(label 은 로컬 프로젝트 id)과 묶음 id 창 둘 다 그 묶음을 본다.
        for label in [
            crate::windows::project_label(&a),
            crate::windows::project_label(&bundle.id),
        ] {
            let w = window(&f.app, &label);
            let saved = set(&w, json!({"member": member}), &remote);
            assert!(saved.get("error").is_none(), "{label}: {saved}");
            // 원격 멤버의 연결은 이 머신 프로젝트의 범위가 아니다.
            assert_eq!(
                set(&w, json!({"member": member}), &a)["error"]["code"],
                denied,
                "{label}"
            );
            assert!(
                set(&w, json!({"projectId": a}), &a).get("error").is_none(),
                "{label}"
            );
            for refused in [
                json!({"member": {"host": "mini", "project": not_member}}),
                json!({"member": {"host": "mini", "project": a}}),
                json!({"member": {"host": "local", "project": other}}),
                json!({"projectId": other}),
            ] {
                let page = invoke(&w, "rpc_page", json!({})).unwrap();
                let err = invoke(
                    &w,
                    "rpc_connect",
                    json!({"target": refused, "channel": "__CHANNEL__:99", "page": page}),
                )
                .unwrap_err();
                assert_eq!(err, json!({"kind": "projectScope"}), "{label}: {refused}");
            }
        }
        assert_eq!(
            mini_registry.project_state(&remote).unwrap().state,
            Some(json!({"by": crate::windows::project_label(&bundle.id)}))
        );
        // 리뷰 F2: 묶음 id 창이 자기 id 로 고른 창 연결은 그 묶음의 로컬 멤버 연결이다(그 프로젝트의 상태를 쓴다).
        let w = f
            .app
            .get_webview_window(&crate::windows::project_label(&bundle.id))
            .unwrap();
        let saved = set(&w, json!({"projectId": bundle.id}), &a);
        assert!(saved.get("error").is_none(), "{saved}");
        // 리뷰 F1: 프로젝트 창(묶음 창이어도)은 원격 머신을 Host 로 고르지 못한다 — 묶음 멤버로만.
        f.app
            .state::<IpcState>()
            .router
            .add_host(Arc::new(Remote(
                "remote-mini",
                Arc::new(LocalHost::new("remote-mini")),
            )))
            .unwrap();
        let settings = window(&f.app, "settings");
        for w in [
            &f.app
                .get_webview_window(&crate::windows::project_label(&bundle.id))
                .unwrap(),
            &settings,
        ] {
            let label = w.label().to_owned();
            let page = invoke(w, "rpc_page", json!({})).unwrap();
            let err = invoke(
                w,
                "rpc_connect",
                json!({"target": {"hostId": "remote-mini"}, "channel": "__CHANNEL__:97", "page": page}),
            )
            .unwrap_err();
            assert_eq!(err, json!({"kind": "projectScope"}), "{label}");
        }
        for label in [
            crate::windows::project_label(&other),
            "welcome-1".to_owned(),
        ] {
            let w = window(&f.app, &label);
            let page = invoke(&w, "rpc_page", json!({})).unwrap();
            let err = invoke(
                &w,
                "rpc_connect",
                json!({"target": {"member": member}, "channel": "__CHANNEL__:98", "page": page}),
            )
            .unwrap_err();
            assert_eq!(err, json!({"kind": "projectScope"}), "{label}");
        }
    }

    /// 다른 머신의 Host 를 고르면 새 탭 창이 아닌 창은 종류마다 거절된다 — 라우터가 그 머신을 알든 모르든.
    #[test]
    fn only_the_new_tab_may_choose_another_machine() {
        let f = fixture();
        let refused = |w: &WebviewWindow<MockRuntime>| {
            let page = invoke(w, "rpc_page", json!({})).unwrap();
            let target = json!({"hostId": "mini"});
            invoke(
                w,
                "rpc_connect",
                json!({"target": target, "channel": "__CHANNEL__:97", "page": page}),
            )
            .unwrap_err()
        };
        let others = [
            "settings",
            "project-p1",
            "project-b-0123456789abcdef",
            "file-1",
        ]
        .map(|label| window(&f.app, label));
        let welcome = window(&f.app, "welcome-1");
        let scope = json!({"kind": "projectScope"});
        for known in [false, true] {
            if known {
                add_machine(&f, Arc::new(LocalHost::new("mini")));
            } else {
                assert_ne!(refused(&welcome), scope);
            }
            for w in &others {
                assert_eq!(refused(w), scope, "{} known={known}", w.label());
            }
        }
        connect(&welcome, 5, json!({"hostId": "mini"}));
    }

    /// 새 탭 창이 다른 머신에 연 연결은 현황의 다섯만 넘긴다. 나머지는 읽기 · 쓰기 · 이벤트 구독 모두 Host 에 닿지 않는다.
    #[test]
    fn the_connection_to_another_machine_passes_only_the_overview() {
        let f = fixture();
        add_machine(&f, Arc::new(LocalHost::new("mini")));
        let w = window(&f.app, "welcome-1");
        let conn = connect(&w, 5, json!({"hostId": "mini"}));
        let ask = |method: &str| {
            let frame = json!({"jsonrpc": "2.0", "id": method, "method": method, "params": null});
            send(&w, conn, frame).unwrap();
            loop {
                let got = next_frame(&f, 5);
                if got["id"] == method {
                    return got["error"]["message"].as_str().unwrap_or("").to_owned();
                }
            }
        };
        let all = pw_rpc::methods();
        for method in [
            "mcp.audit.list",
            "mcp.requests.list",
            "config.get",
            "fs.read",
            "mcp.approvals",
            "project.create",
            "fs.write",
            "run.start",
            "terminal.create",
            pw_rpc::protocol::EVENTS_SUBSCRIBE,
        ] {
            assert!(
                method == pw_rpc::protocol::EVENTS_SUBSCRIBE
                    || all.iter().any(|m| m.meta.name == method),
                "no such method: {method}"
            );
            assert!(ask(method).contains("connection cannot call"), "{method}");
        }
        assert!(!ask("project.list").contains("connection cannot call"));
        let mut admitted: Vec<&str> = all
            .iter()
            .map(|m| m.meta.name)
            .filter(|name| overview_admits(name))
            .collect();
        admitted.sort_unstable();
        assert_eq!(admitted, OVERVIEW_METHODS);
    }

    /// 확인한 때에는 모르던 머신이 연결하기 전에 붙어도 그 연결은 좁다. 라우터가 아는 머신인지로 정하면 실패한다.
    #[test]
    fn a_machine_that_links_between_the_check_and_the_connection_is_still_narrowed() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let state = f.app.state::<IpcState>();
        let target = Target::HostId("mini".into());
        let caller = caller_for(w.as_ref(), &state, &target).unwrap();
        // 여기서 붙는다.
        add_machine(&f, Arc::new(LocalHost::new("mini")));
        let opened = tauri::async_runtime::block_on(state.router.connect(&target, caller)).unwrap();
        let (tx, replies) = mpsc::channel();
        let reply = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let _ = tx.send(serde_json::from_str::<Value>(&json).unwrap());
            }
            Ok(())
        });
        let sink = narrowed(&target, opened.sink, &reply);
        sink.send(json!({"jsonrpc": "2.0", "id": 1, "method": "mcp.audit.list", "params": {}}));
        let got = replies.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(got["error"]["code"], pw_rpc::code::PERMISSION_DENIED);
    }

    /// 앱의 길 그대로: 진짜 에이전트 세션이 다른 머신의 Host 에 청하고, 새 탭 창이 관문을 지나 답한다. 내용을 열지 않은 허용과 「이번만」 이 아닌
    /// 허용은 그 머신의 허브가 거절한다.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_new_tab_answers_another_machine_through_the_gate() {
        use crate::mcp_tests::ToolHost;
        let mini = ToolHost::app();
        mini.global_settings("[mcp.tools]\nrun_config_upsert = true\n");
        let project = mini.project("alpha");
        let f = fixture();
        add_machine(&f, mini.host.clone());
        let w = window(&f.app, "welcome-1");
        let conn = connect(&w, 5, json!({"hostId": "mini"}));
        let mut last = 0;
        let mut call = |method: &str, params: Value| {
            last += 1;
            send(
                &w,
                conn,
                json!({"jsonrpc": "2.0", "id": last, "method": method, "params": params}),
            )
            .unwrap();
            loop {
                let got = next_frame(&f, 5);
                if got["id"] == last {
                    return got;
                }
            }
        };
        let stream = call("mcp.waiting", Value::Null)["result"]["streamId"].clone();
        send(&w, conn, json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": stream, "credit": 64}})).unwrap();
        let session = mini.session(pw_mcp::SessionRequest::default()).await;
        let config = json!({"name": "dev", "type": "shell", "command": "true"});
        let args = json!({"projectId": project, "id": "dev", "config": config});
        let asked = tokio::spawn(async move { session.call("run_config_upsert", args).await });
        let request = tokio::task::block_in_place(|| {
            loop {
                let got = next_frame(&f, 5);
                let now = &got["params"]["data"];
                if now["total"] == 1 {
                    return now["requests"][0].clone();
                }
            }
        });
        let id = request["id"].clone();
        let code = |got: Value| got["error"]["data"]["reason"].clone();
        let answer = |answer: &str| json!({"id": id, "answer": answer});
        assert_eq!(
            code(call("mcp.approval.answer", answer("once"))),
            "notOpened"
        );
        let opened = call("mcp.approval.open", json!({"id": id}));
        assert_eq!(
            opened["result"]["answers"],
            json!(["deny", "once"]),
            "{opened}"
        );
        for wide in ["session", "window", "machine"] {
            let got = call("mcp.approval.answer", answer(wide));
            assert!(got["error"].is_object(), "{wide}: {got}");
        }
        let done = call("mcp.approval.answer", answer("once"));
        assert!(done["error"].is_null(), "{done}");
        let result = asked.await.unwrap();
        assert_ne!(result.is_error, Some(true), "{result:?}");
    }

    #[test]
    fn a_window_cannot_use_another_windows_connection() {
        let f = fixture();
        let a = window(&f.app, "welcome-1");
        let b = window(&f.app, "settings");
        let conn = connect(&a, 1, json!({"hostId": "local"}));
        let frame = json!({"jsonrpc": "2.0", "id": 1, "method": "host.ping"});
        assert_eq!(
            send(&b, conn, frame).unwrap_err(),
            json!({"kind": "unknownConnection", "conn": conn})
        );
        assert!(invoke(&b, "rpc_disconnect", json!({"conn": conn})).is_err());
        assert_eq!(f.app.state::<IpcState>().connection_count("welcome-1"), 1);
    }

    #[test]
    fn disconnect_closes_the_connection_and_cancels_its_streams() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let conn = connect(&w, 3, json!({"hostId": "local"}));
        let mut finished = finished_events(&f.host);
        start_demo(&f, &w, conn, 3);

        invoke(&w, "rpc_disconnect", json!({"conn": conn})).unwrap();
        assert_eq!(wait_finished(&mut finished), TaskStatus::Cancelled);
        assert!(send(&w, conn, json!({})).is_err());
    }

    /// 프로젝트 창이 사라지면 그 프로젝트의 실행이 중지된다(17-m6-plan M6-02 ①). 다른 창이 사라져도 · 다른 프로젝트는 그대로다.
    #[test]
    fn closing_a_project_window_stops_that_projects_runs() {
        use pw_run::runs::{
            LaunchedBy, NewRun, Relaunch, RunExit, RunKind, RunOutput, RunState, Runs,
        };

        struct Stub(RunOutput);
        impl RunKind for Stub {
            fn kind(&self) -> &'static str {
                "stub"
            }
            fn stop(&self) {
                self.0.exited(RunExit::default());
            }
        }

        let f = fixture();
        let runs = Runs::new(Arc::new(pw_runtime::Runtime::new(
            pw_runtime::LoginShell::new(None, Duration::from_secs(1)),
        )));
        let start = |project: &str| {
            runs.start_kind(
                NewRun {
                    project_id: project.to_owned(),
                    config: "dev".into(),
                    name: "dev".into(),
                    launched_by: LaunchedBy::Window { window: None },
                    worktree: None,
                    cwd: None,
                    profile: None,
                    relaunch: Relaunch::None,
                    size: (80, 24),
                    restart_of: None,
                    meta: pw_run::runs::RunMeta::default(),
                },
                |output| Ok(Arc::new(Stub(output)) as Arc<dyn RunKind>),
            )
            .unwrap()
            .run_id
        };
        let (mine, theirs) = (start("p1"), start("p2"));
        let state = |project: &str, id: &str| runs.find(project, id).unwrap().state();

        let welcome = window(&f.app, "welcome-1");
        on_window_event(&welcome.as_ref().window(), &WindowEvent::Destroyed);
        assert_eq!(state("p1", &mine), RunState::Running);

        let project = window(&f.app, "project-p1");
        on_window_event(&project.as_ref().window(), &WindowEvent::Destroyed);
        assert_eq!(state("p1", &mine), RunState::Exited);
        assert_eq!(state("p2", &theirs), RunState::Running);
    }

    #[test]
    fn closing_a_window_closes_its_connections_and_cancels_their_work() {
        let f = fixture();
        let welcome = window(&f.app, "welcome-1");
        let other = window(&f.app, "settings");
        let conn = connect(&welcome, 5, json!({"hostId": "local"}));
        connect(&welcome, 6, json!({"hostId": "local"}));
        connect(&other, 9, json!({"hostId": "local"}));
        let mut finished = finished_events(&f.host);
        let stream_id = start_demo(&f, &welcome, conn, 5);

        // mock 런타임은 창을 없애도 Destroyed 를 내지 않는다. 앱에 건 것과 같은 훅을 직접 부른다.
        on_window_event(&welcome.as_ref().window(), &WindowEvent::Destroyed);

        let state = f.app.state::<IpcState>();
        assert_eq!(state.connection_count("welcome-1"), 0);
        assert_eq!(state.connection_count("settings"), 1);
        assert_eq!(wait_finished(&mut finished), TaskStatus::Cancelled);
        // 닫힌 연결의 스트림은 cancelled 로 끝났다고 웹뷰 쪽에 알린다.
        let end = loop {
            let frame = next_frame(&f, 5);
            if frame["method"] == "stream.end" {
                break frame;
            }
        };
        assert_eq!(end["params"]["streamId"], stream_id);
        assert_eq!(end["params"]["status"], "cancelled");
    }

    #[test]
    fn page_reload_closes_the_pages_connections_and_cancels_their_work() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let conn = connect(&w, 4, json!({"hostId": "local"}));
        let mut finished = finished_events(&f.host);
        start_demo(&f, &w, conn, 4);

        // 로드가 끝난 것(Finished)으로는 닫지 않는다.
        on_page_load(w.as_ref(), PageLoadEvent::Finished, &w.url().unwrap());
        assert_eq!(f.app.state::<IpcState>().connection_count("welcome-1"), 1);

        // mock 런타임은 페이지 로드 이벤트를 내지 않는다. 앱에 건 것과 같은 훅을 직접 부른다.
        on_page_load(w.as_ref(), PageLoadEvent::Started, &w.url().unwrap());
        assert_eq!(f.app.state::<IpcState>().connection_count("welcome-1"), 0);
        assert_eq!(wait_finished(&mut finished), TaskStatus::Cancelled);
        // Host 쪽에서 닫힌 연결의 채널은 종료 표시로 끝난다.
        let closed: Value = serde_json::from_str(CLOSED_FRAME).unwrap();
        while next_frame(&f, 4) != closed {}
        // 새 페이지는 다시 연결할 수 있다.
        connect(&w, 5, json!({"hostId": "local"}));
        assert_eq!(f.app.state::<IpcState>().connection_count("welcome-1"), 1);
    }

    /// 버려지면 표시하는 sink. 등록되지 않은 연결이 실제로 닫히는지(버려지는지) 본다.
    struct DropFlag(Arc<std::sync::atomic::AtomicBool>);

    impl FrameSink for DropFlag {
        fn send(&self, _frame: Value) {}
    }

    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn flag() -> (Arc<std::sync::atomic::AtomicBool>, Box<dyn FrameSink>) {
        let dropped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        (dropped.clone(), Box::new(DropFlag(dropped)))
    }

    #[test]
    fn a_connect_that_races_a_reload_is_closed_not_registered() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let state = f.app.state::<IpcState>();
        // rpc_connect 가 연결을 여는 동안(await) 페이지가 다시 로드된 경우.
        let page = state.current_page("welcome-1");
        on_page_load(w.as_ref(), PageLoadEvent::Started, &w.url().unwrap());
        let (dropped, sink) = flag();
        assert!(!state.register("welcome-1", page, true, 100, sink));
        assert!(dropped.load(Ordering::SeqCst));
        assert_eq!(state.connection_count("welcome-1"), 0);

        // 세대가 그대로면 등록된다.
        let page = state.current_page("welcome-1");
        let (dropped, sink) = flag();
        assert!(state.register("welcome-1", page, true, 101, sink));
        assert!(!dropped.load(Ordering::SeqCst));
        assert_eq!(state.connection_count("welcome-1"), 1);
    }

    #[test]
    fn a_connect_that_races_a_window_close_is_closed_not_registered() {
        let f = fixture();
        let state = f.app.state::<IpcState>();
        let page = state.current_page("gone");
        let (dropped, sink) = flag();
        assert!(!state.register("gone", page, false, 1, sink));
        assert!(dropped.load(Ordering::SeqCst));
        assert_eq!(state.connection_count("gone"), 0);
        assert!(state.conns().get("gone").is_none());
    }

    /// 리뷰 재현: 옛 문서가 커밋 직전에 보낸 `rpc_connect` 가 Started 뒤에 처리되는 경우. 옛 문서는 응답을 받지 못해 닫을
    /// 수도 없으므로, 그 연결은 등록되면 안 된다. 옛 문서는 자기가 받은 세대를 실어 보낸다.
    #[test]
    fn a_connect_sent_by_the_old_page_is_refused_after_the_reload() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let state = f.app.state::<IpcState>();
        let old_page = state.current_page("welcome-1");
        on_page_load(w.as_ref(), PageLoadEvent::Started, &w.url().unwrap());

        let err = invoke(
            &w,
            "rpc_connect",
            json!({"target": {"hostId": "local"}, "channel": "__CHANNEL__:8", "page": old_page}),
        )
        .unwrap_err();
        assert_eq!(err, json!({"kind": "pageGone"}));
        assert_eq!(state.connection_count("welcome-1"), 0);
    }

    #[test]
    fn rpc_page_hands_out_a_new_generation_after_each_reload() {
        let f = fixture();
        let w = window(&f.app, "welcome-1");
        let first = invoke(&w, "rpc_page", json!({})).unwrap();
        assert_eq!(invoke(&w, "rpc_page", json!({})).unwrap(), first);
        on_page_load(w.as_ref(), PageLoadEvent::Started, &w.url().unwrap());
        let second = invoke(&w, "rpc_page", json!({})).unwrap();
        assert_ne!(second, first);
        // 새 문서는 새 세대로 연결할 수 있다.
        connect(&w, 3, json!({"hostId": "local"}));
        assert_eq!(f.app.state::<IpcState>().connection_count("welcome-1"), 1);
    }

    /// 단일 파일 창의 연결은 그 창의 파일 하나로 범위가 좁다: 파일 범위로 선언하지 않은 메서드(`host.demoTask`)는 owner 메서드여도
    /// 거절되고, 프로젝트를 대상으로 하는 연결은 열리지 않는다. 다른 창의 연결은 그대로다.
    #[test]
    fn a_file_windows_connection_reaches_only_its_file() {
        let f = fixture();
        let file_window = crate::windows::open_file(
            f.app.handle(),
            std::path::Path::new("/x/a.txt"),
            &crate::windows::ProjectOpen::default(),
        )
        .unwrap();
        let conn = connect(&file_window, 1, json!({"hostId": "local"}));
        send(
            &file_window,
            conn,
            json!({"jsonrpc": "2.0", "id": 1, "method": "host.ping", "params": {"nonce": "n"}}),
        )
        .unwrap();
        assert_eq!(next_frame(&f, 1)["result"]["nonce"], "n");
        send(
            &file_window,
            conn,
            json!({"jsonrpc": "2.0", "id": 2, "method": "host.demoTask",
                   "params": {"steps": 1, "intervalMs": 1}}),
        )
        .unwrap();
        let denied = next_frame(&f, 1);
        assert_eq!(denied["id"], 2);
        assert_eq!(denied["error"]["code"], pw_rpc::code::PERMISSION_DENIED);
        assert_eq!(denied["error"]["data"]["scope"], "file");

        let page = invoke(&file_window, "rpc_page", json!({})).unwrap();
        let err = invoke(
            &file_window,
            "rpc_connect",
            json!({"target": {"projectId": "p1"}, "channel": "__CHANNEL__:2", "page": page}),
        )
        .unwrap_err();
        assert_eq!(err, json!({"kind": "fileScope"}));

        // 같은 Host 에 연 다른 창의 연결은 owner 전체다.
        let welcome = window(&f.app, "welcome-1");
        let other = connect(&welcome, 3, json!({"hostId": "local"}));
        send(
            &welcome,
            other,
            json!({"jsonrpc": "2.0", "id": 1, "method": "host.demoTask",
                   "params": {"steps": 1, "intervalMs": 1}}),
        )
        .unwrap();
        assert!(next_frame(&f, 3).get("error").is_none());
    }

    /// 파일이 적혀 있지 않은 `file-*` 창(닫힌 창의 label 로 늦게 온 연결 등)은 연결하지 못한다.
    #[test]
    fn a_file_window_without_its_file_cannot_connect() {
        let f = fixture();
        let stray = window(&f.app, "file-99");
        let page = invoke(&stray, "rpc_page", json!({})).unwrap();
        let err = invoke(
            &stray,
            "rpc_connect",
            json!({"target": {"hostId": "local"}, "channel": "__CHANNEL__:1", "page": page}),
        )
        .unwrap_err();
        assert_eq!(err, json!({"kind": "fileScope"}));
        assert_eq!(f.app.state::<IpcState>().connection_count("file-99"), 0);
    }

    /// 단일 파일 창이 사라지면 그 파일을 잊는다 — 그 label 로 늦게 온 연결이 파일 범위를 얻지 못한다.
    #[test]
    fn a_destroyed_file_window_forgets_its_file() {
        let f = fixture();
        let file_window = crate::windows::open_file(
            f.app.handle(),
            std::path::Path::new("/x/a.txt"),
            &crate::windows::ProjectOpen::default(),
        )
        .unwrap();
        let label = file_window.label().to_owned();
        assert!(f.app.state::<FileWindows>().file_of(&label).is_some());
        // mock 런타임은 창을 없애도 Destroyed 를 내지 않는다. 앱에 건 것과 같은 훅을 직접 부른다.
        on_window_event(&file_window.as_ref().window(), &WindowEvent::Destroyed);
        assert_eq!(f.app.state::<FileWindows>().file_of(&label), None);
    }
}
