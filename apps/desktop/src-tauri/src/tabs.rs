//! 프로젝트 탭 계층(docs/design/20-project-tabs.md 「창과 탭」 · 「한 webview 냐, 탭마다 webview 냐」). OS 창 하나에 자식 웹뷰를 탭마다 두고
//! 보이는 하나만 `show` 한다. 웹뷰와의 명령 · 이벤트는 [`contract`], 상태는 [`model`], 창 · 웹뷰를 만들고 바꾸는 일이 여기다.
//!
//! 잠금 둘을 이렇게 쓴다:
//! - [`Tabs::ops`] 는 창 · 웹뷰를 바꾸는 일 하나(열기 · 보이기 · 닫기 · 옮기기)를 통째로 직렬화한다. 그 일은 메인 스레드를 기다리므로
//!   **메인 스레드에서 이 잠금을 기다리면 교착한다** — 메인 스레드의 이벤트 처리기 · 메뉴는 [`later`] 로 다른 스레드에 넘긴다.
//! - [`Tabs::model`] 은 상태를 읽고 고치는 동안만 잡는다. 메인 스레드의 처리기(창 이동 · 포커스 · 닫기 요청)도 이것을 잡으므로 **잡은 채
//!   Tauri 를 부르면 교착한다** — 창에 묻는 것(`is_focused` 등)도 메인 스레드의 답을 기다린다. debug 빌드는 [`waits_for_main`] 이 그
//!   자리에서 패닉한다. `tabs.model().f(창에 묻는 식)` 은 잠금을 먼저 잡고 인자를 계산하므로 인자는 앞에서 변수에 받는다.
//!
//! 탭이 사라지는 길은 셋(닫기 · 자리에서 바꾸기 · 창이 사라짐)이고 모두 [`ipc::webview_gone`] 하나로 정리한다 — 웹뷰에는 닫힘 이벤트가
//! 없다.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock, PoisonError, mpsc};
use std::time::Duration;

use pw_core::Subscription;
use pw_core::registry::Registry;
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Monitor,
    PhysicalPosition, PhysicalSize, Runtime, Url, Webview, WebviewUrl, Window, WindowEvent,
};

use crate::windows::{self, Activation, PendingOpens, ProjectOpen, WindowKind};
use crate::{ipc, launch, update};
use pw_i18n::{FluentArgs, I18n};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};

pub mod commands;
pub mod contract;
mod drag;
pub mod focus;
mod model;
pub mod popout;
mod session;

use contract::{CloseReason, CloseRequested, TabKind, TabList, TabMarks};
use model::{Entry, Model, NotReplaced, Step, WindowTabs};
use session::{Bounds, Session};

/// 창을 끌거나 크기를 바꾸는 동안 세션 파일을 다시 쓰지 않게 기다리는 시간.
const SAVE_AFTER: Duration = Duration::from_millis(400);

/// 탭의 웹뷰가 닫기 요청을 받았다고 알리기를 기다리는 시간. 넘으면 멈춘 탭으로 보고 사람에게 묻는다.
const ACK_WITHIN: Duration = Duration::from_secs(5);

/// 처음 띄운 탭의 페이지가 그려지기를 기다리는 시간. 그동안 앞에 보던 탭이 남는다. 넘으면 그대로 보인다 — 멈춘 페이지 때문에 앞 탭에 갇히지
/// 않게.
#[cfg_attr(test, allow(dead_code))]
const RENDER_WITHIN: Duration = Duration::from_secs(1);

/// 앱 상태.
#[derive(Default)]
pub struct Tabs {
    model: Mutex<Model>,
    ops: Mutex<()>,
    /// 지난 세션을 되살리는 중이다([`Tabs::starting`]). 여는 일은 [`wait_restored`] 로 끝나기를 기다린다.
    restoring: Mutex<bool>,
    restored: Condvar,
    /// 페이지가 탭 줄까지 그린(또는 그리다 죽은) 탭. 새 문서가 시작되면 뺀다.
    rendered: Mutex<HashSet<String>>,
    /// [`Tabs::rendered`] 에 들어왔다.
    render_done: Condvar,
    /// 세션 파일([`session::file_name`]). 없으면(시험) 저장하지 않는다.
    file: Option<PathBuf>,
    /// 에디터 탭의 새 창들.
    popouts: Mutex<popout::Popouts>,
    /// 탭 줄 밖으로 나온 끌기.
    drag: Mutex<Option<drag::Drag>>,
    /// 받을 창의 웹뷰가 탭 자리를 알렸다.
    slots_told: Condvar,
    save_turn: AtomicU64,
    saving: Mutex<()>,
    /// 앱 페이지의 주소(쿼리 없이). 첫 페이지가 뜰 때 적는다 — 개발 서버와 번들이 다르고, 프로세스가 죽은 웹뷰에는 물을 수 없다.
    page: OnceLock<Url>,
    /// 시험: 네이티브로 물은 것.
    #[cfg(test)]
    questions: Mutex<Vec<(NativeQuestion, NativeAnswer)>>,
    /// 시험: [`ACK_WITHIN`] 대신 쓸 값.
    #[cfg(test)]
    ack_soon: Mutex<Option<Duration>>,
    /// 시험: [`RENDER_WITHIN`] 대신 쓸 값. 없으면 기다리지 않는다 — mock 의 페이지는 그리지 않는다.
    #[cfg(test)]
    render_within: Mutex<Option<Duration>>,
    /// 시험: 앞으로 실패할 [`put_into`] 의 수(mock 의 `reparent` 는 실패하지 않는다).
    #[cfg(test)]
    failing_puts: std::sync::atomic::AtomicUsize,
    /// 시험: 포인터 아래의 맨 위 탭 창(mock 에는 창의 차례가 없다).
    #[cfg(test)]
    on_top: Mutex<Option<String>>,
    /// 시험: 새 창을 만들기 바로 앞에 ⌘Q 가 온다([`move_tab`]).
    #[cfg(test)]
    quit_in_move: std::sync::atomic::AtomicBool,
}

/// 웹뷰 대신 네이티브 대화상자로 묻는 것.
#[derive(Debug, Clone, PartialEq, Eq)]
struct NativeQuestion {
    tab: String,
    /// 글의 메시지 id. 제목 · 닫기 · 그만두기 단추는 `<id>-title` · `<id>-close` · `<id>-wait`.
    text: &'static str,
    /// 닫으면 끝나는 실행.
    runs: Vec<EndingRun>,
}

/// 탭을 닫으면 끝나는 실행 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
struct EndingRun {
    id: String,
    name: String,
}

/// 네이티브 대화상자의 답. 참이면 닫는다.
type NativeAnswer = Box<dyn FnOnce(bool) + Send>;

impl Tabs {
    #[cfg(test)]
    fn new(file: PathBuf) -> Self {
        Self {
            file: Some(file),
            ..Self::default()
        }
    }

    /// 앱의 상태. [`restore`] 가 끝날 때까지 다른 열기를 줄 세운다. 단일 인스턴스 키(`identifier`)마다 세션 파일이 다르다.
    pub fn starting(data: &std::path::Path, base: &str, identifier: &str) -> Self {
        Self {
            file: Some(data.join(session::file_name(base, identifier))),
            restoring: Mutex::new(true),
            ..Self::default()
        }
    }

    fn model(&self) -> ModelGuard<'_> {
        let guard = self.model.lock().unwrap_or_else(PoisonError::into_inner);
        #[cfg(debug_assertions)]
        MODEL_HELD.with(|held| held.set(held.get() + 1));
        ModelGuard(guard)
    }

    fn ops(&self) -> MutexGuard<'_, ()> {
        self.ops.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn popouts(&self) -> MutexGuard<'_, popout::Popouts> {
        self.popouts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 그 웹뷰가 자기 창의 보이는 탭인가. 탭이 아닌 웹뷰(설정 · 단일 파일 창)는 창 전체라 늘 참이다.
    pub fn is_shown(&self, label: &str) -> bool {
        let model = self.model();
        model.entry(label).is_none() || model.is_active(label)
    }

    /// 그 탭이 든 창의 label. 탭이 아니면 없다.
    pub fn window_label_of(&self, tab: &str) -> Option<String> {
        self.model().window_of(tab).map(|w| w.label.clone())
    }

    /// 그 탭이 죽었고 아직 다시 읽지 않았는가. 그 페이지에는 키맵이 없다.
    pub fn is_dead(&self, label: &str) -> bool {
        self.model().entry(label).is_some_and(|e| e.dead)
    }

    /// 그 창의 보이는 탭. 탭 창이 아니면 `None`.
    pub fn active_in(&self, window: &str) -> Option<String> {
        self.model().window(window).map(|w| w.active.clone())
    }

    /// 그 창의 보이는 탭을 옮길 수 있는 곳: 새 창으로 되는가, 다른 창들. 탭 창이 아니면 없다.
    pub fn moves_from(&self, window: Option<&str>) -> (bool, Vec<contract::MoveTarget>) {
        let model = self.model();
        match window.and_then(|label| model.window(label)) {
            Some(window) => (window.tabs.len() > 1, model.move_targets(&window.label)),
            None => (false, Vec::new()),
        }
    }

    /// 그 탭이 탭 줄에 있는가(아직 띄우지 않은 탭도).
    pub fn has(&self, label: &str) -> bool {
        self.model().entry(label).is_some()
    }

    fn ack_within(&self) -> Duration {
        #[cfg(test)]
        if let Some(within) = *self.ack_soon.lock().unwrap() {
            return within;
        }
        ACK_WITHIN
    }

    fn leave_within(&self) -> Duration {
        #[cfg(test)]
        if let Some(within) = *self.ack_soon.lock().unwrap() {
            return within;
        }
        popout::leave_within()
    }

    fn render_within(&self) -> Duration {
        #[cfg(test)]
        return self.render_within.lock().unwrap().unwrap_or_default();
        #[cfg(not(test))]
        RENDER_WITHIN
    }

    fn rendered(&self) -> MutexGuard<'_, HashSet<String>> {
        self.rendered.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 그 탭의 페이지가 그려졌다. 죽었을 때도 부른다 — 더 기다릴 것이 없다.
    fn render_ended(&self, id: &str) {
        self.rendered().insert(id.to_owned());
        self.render_done.notify_all();
    }

    /// 그 탭의 페이지가 그려지기를 [`RENDER_WITHIN`] 까지 기다린다. 상태 잠금을 쥔 채 · 메인 스레드에서 부르지 않는다.
    fn wait_rendered(&self, id: &str) {
        waits_for_main();
        let waiting = |rendered: &mut HashSet<String>| !rendered.contains(id);
        let (rendered, waited) = self
            .render_done
            .wait_timeout_while(self.rendered(), self.render_within(), waiting)
            .unwrap_or_else(PoisonError::into_inner);
        drop(rendered);
        if waited.timed_out() {
            tracing::debug!(tab = id, "showing a tab that has not rendered yet");
        }
    }

    pub fn quitting(&self) -> bool {
        self.model().quitting
    }
}

#[cfg(debug_assertions)]
thread_local! {
    /// 이 스레드가 쥔 [`Tabs::model`] 의 수.
    static MODEL_HELD: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// [`Tabs::model`] 의 잠금. debug 빌드에서는 이 스레드가 쥐고 있음을 적어 [`waits_for_main`] 이 본다.
struct ModelGuard<'a>(MutexGuard<'a, Model>);

impl std::ops::Deref for ModelGuard<'_> {
    type Target = Model;
    fn deref(&self) -> &Model {
        &self.0
    }
}

impl std::ops::DerefMut for ModelGuard<'_> {
    fn deref_mut(&mut self) -> &mut Model {
        &mut self.0
    }
}

#[cfg(debug_assertions)]
impl Drop for ModelGuard<'_> {
    fn drop(&mut self) {
        MODEL_HELD.with(|held| held.set(held.get() - 1));
    }
}

/// 메인 스레드의 답을 기다리는 호출 바로 앞에 둔다. 상태 잠금을 쥔 채 오면 debug 빌드에서 패닉한다 — mock 런타임은 기다리지 않아 교착이
/// 시험에서 멈춤으로 드러나지 않는다.
#[track_caller]
fn waits_for_main() {
    #[cfg(debug_assertions)]
    MODEL_HELD.with(|held| {
        assert_eq!(
            held.get(),
            0,
            "waiting for the main thread with the tab state locked"
        );
    });
}

/// 열 프로젝트(묶음).
pub struct Project<'a> {
    /// 창 id — `launch::window_id_for`.
    pub id: &'a str,
    pub name: &'a str,
    pub root: Option<String>,
}

/// 새 프로젝트 탭이 드는 자리.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// 「드는 창」 의 끝(20-project-tabs.md 「창과 탭」).
    Host,
    /// 이 탭의 자리. 그 프로젝트가 이미 다른 탭이면 그리로 가고, 이 탭은 `always_close` 이거나 창에 다른 탭이 있을 때 닫는다.
    Instead { tab: String, always_close: bool },
}

/// 탭을 옮길 곳.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MoveTo {
    /// 새 창. 자리를 주지 않으면 옛 창 곁이고, 창의 하나뿐인 탭이면 자리를 줄 때만 그 창을 거기로 옮긴다.
    NewWindow(Option<Bounds>),
    /// 이 창의 `index` 번째 자리. 없으면 끝.
    Window { label: String, index: Option<usize> },
}

impl MoveTo {
    /// 메뉴가 고른 곳. `None` 이면 새 창이다.
    fn menu(window: Option<String>) -> Self {
        window.map_or(Self::NewWindow(None), |label| Self::Window {
            label,
            index: None,
        })
    }
}

/// 메인 스레드에서 돌리고 결과를 기다린다. 메인 스레드에서 부르면 그 자리에서 돈다.
fn on_main<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    f: impl FnOnce(&AppHandle<R>) -> T + Send + 'static,
) -> tauri::Result<T> {
    waits_for_main();
    let (tx, rx) = mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&handle));
    })?;
    // 보내는 쪽이 사라졌다 = 이벤트 루프가 끝나는 중이다.
    rx.recv()
        .map_err(|e| tauri::Error::Io(std::io::Error::other(e)))
}

/// 메인 스레드의 처리기가 [`Tabs::ops`] 를 쓰는 일을 넘기는 길.
fn later<R: Runtime>(app: &AppHandle<R>, f: impl FnOnce(&AppHandle<R>) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || f(&app));
}

fn warn_err(what: &str, result: tauri::Result<()>) {
    if let Err(error) = result {
        tracing::warn!(%error, "{what} failed");
    }
}

// ── 창 · 웹뷰 ─────────────────────────────────────────────────────────────

/// 탭 웹뷰가 덮을 크기. macOS 는 창 크기로 잰다 — 탭을 받은 창의 `inner_size` 가 창이 아니라 옮겨 온 웹뷰의 크기를 준다
/// (`tauri-runtime-wry` 2.12.1). overlay 타이틀바라 두 크기가 같다.
fn tab_area<R: Runtime>(window: &Window<R>) -> tauri::Result<LogicalSize<f64>> {
    let size = if cfg!(target_os = "macos") {
        window.outer_size()?
    } else {
        window.inner_size()?
    };
    Ok(size.to_logical(window.scale_factor()?))
}

/// 창에 탭 웹뷰를 더한다. 메인 스레드에서 부른다. 숨길 것이면 만들자마자 숨긴다 — 사이에 그리기가 끼지 않는다.
fn add_webview<R: Runtime>(
    window: &Window<R>,
    id: &str,
    url: WebviewUrl,
    visible: bool,
) -> tauri::Result<Webview<R>> {
    let builder = WebviewBuilder::new(id, url)
        .auto_resize()
        // 뒤 탭이 보이는 탭의 키보드 포커스를 가져가지 않게.
        .focused(visible)
        .on_new_window(popout::opener(window.app_handle().clone(), id.to_owned()))
        // 줌 · 스와이프는 windows.rs 의 `build_titled` 와 같다.
        .zoom_hotkeys_enabled(false);
    let builder = match windows::webview_store(window.app_handle()) {
        Some(id) => builder.data_store_identifier(id),
        None => builder,
    };
    let webview = window.add_child(builder, LogicalPosition::new(0., 0.), tab_area(window)?)?;
    #[cfg(target_os = "macos")]
    crate::tab_keys::page_first(&webview);
    #[cfg(target_os = "linux")]
    popout::open_without_press(&webview);
    if !visible {
        webview.hide()?;
    }
    Ok(webview)
}

/// 탭 창과 그 첫 웹뷰를 만든다. 둘을 메인 스레드의 한 번에 만들어 빈 창이 그려지지 않는다.
fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    title: &str,
    bounds: Option<Bounds>,
    focused: bool,
    first: Option<(String, WebviewUrl)>,
) -> tauri::Result<()> {
    let (label, title) = (label.to_owned(), title.to_owned());
    on_main(app, move |app| {
        let (width, height) = WindowKind::Project.inner_size();
        let builder = WindowBuilder::new(app, &label)
            .title(title)
            .inner_size(width, height)
            // 끄면 앱을 활성화하지 않는다(windows.rs 의 `build_titled`).
            .focused(focused);
        let builder = match bounds {
            Some(b) => {
                let sized = builder.inner_size(b.width.into(), b.height.into());
                if b.reachable(&screens(app)) {
                    sized.position(b.x.into(), b.y.into())
                } else {
                    sized
                }
            }
            None => builder,
        };
        #[cfg(target_os = "macos")]
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
        let window = builder.build()?;
        #[cfg(windows)]
        focus::watch(&window);
        if let Some((id, url)) = first
            && let Err(e) = add_webview(&window, &id, url, true)
        {
            let _ = window.destroy();
            return Err(e);
        }
        note_bounds(&window);
        crate::density::place_lights(app);
        Ok(())
    })?
}

fn screens<R: Runtime>(app: &AppHandle<R>) -> Vec<Bounds> {
    screen_bounds(app, |m| (*m.position(), *m.size()))
}

/// 화면마다 메뉴 막대 · Dock 을 뺀 자리.
fn work_areas<R: Runtime>(app: &AppHandle<R>) -> Vec<Bounds> {
    screen_bounds(app, |m| (m.work_area().position, m.work_area().size))
}

fn screen_bounds<R: Runtime>(
    app: &AppHandle<R>,
    area: impl Fn(&Monitor) -> (PhysicalPosition<i32>, PhysicalSize<u32>),
) -> Vec<Bounds> {
    // mock 은 모니터를 모른다.
    if cfg!(test) {
        return vec![TEST_SCREEN];
    }
    let monitors = app.available_monitors().unwrap_or_default();
    let bounds = |m: &Monitor| {
        let (position, size) = area(m);
        logical_bounds(position, size, m.scale_factor())
    };
    monitors.iter().map(bounds).collect()
}

const TEST_SCREEN: Bounds = Bounds {
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
};

fn logical_bounds(position: PhysicalPosition<i32>, size: PhysicalSize<u32>, scale: f64) -> Bounds {
    let position = position.to_logical::<i32>(scale);
    let size = size.to_logical::<u32>(scale);
    Bounds {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }
}

/// 그 창이 있는 화면에서 메뉴 막대 · Dock 을 뺀 자리.
fn work_area_of<R: Runtime>(window: &Window<R>) -> tauri::Result<Option<Bounds>> {
    if cfg!(test) {
        return Ok(Some(TEST_SCREEN));
    }
    let monitor = window.current_monitor()?;
    Ok(monitor
        .map(|m| logical_bounds(m.work_area().position, m.work_area().size, m.scale_factor())))
}

/// 창의 지금 자리 · 크기를 적는다. 전체 화면 · 최소화 · (macOS 밖의) 최대화 동안의 값은 되살릴 자리가 아니라 건너뛴다.
fn note_bounds<R: Runtime>(window: &Window<R>) {
    waits_for_main();
    let read = || -> tauri::Result<Option<Bounds>> {
        let maximized = !cfg!(target_os = "macos") && window.is_maximized()?;
        if maximized || window.is_fullscreen()? || window.is_minimized()? {
            return Ok(None);
        }
        let scale = window.scale_factor()?;
        let position: PhysicalPosition<i32> = window.outer_position()?;
        let position = position.to_logical::<i32>(scale);
        let size = tab_area(window)?;
        Ok((size.width >= 1. && size.height >= 1.).then_some(Bounds {
            x: position.x,
            y: position.y,
            width: size.width as u32,
            height: size.height as u32,
        }))
    };
    match read() {
        Ok(Some(bounds)) => {
            if let Some(tabs) = window.try_state::<Tabs>()
                && let Some(entry) = tabs.model().window_mut(window.label())
            {
                entry.bounds = Some(bounds);
            }
        }
        Ok(None) => {}
        Err(error) => tracing::debug!(%error, "cannot read the window bounds"),
    }
}

/// 그 창을 앞으로 가져온다.
fn raise<R: Runtime>(app: &AppHandle<R>, window: &str) -> tauri::Result<()> {
    waits_for_main();
    let Some(window) = app.get_window(window) else {
        return Ok(());
    };
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

fn is_focused<R: Runtime>(app: &AppHandle<R>, window: &str) -> bool {
    waits_for_main();
    app.get_window(window).is_some_and(|w| focus::is_front(&w))
}

/// 포커스된 OS 창의 label.
pub fn focused_window<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    waits_for_main();
    app.windows()
        .into_iter()
        .find(|(_, w)| focus::is_front(w))
        .map(|(label, _)| label)
}

/// 보이는 탭의 이름을 창 제목으로 쓴다. 창 제목을 쓰는 곳은 여기뿐이다 — 숨은 탭이 낸 이름은 닿지 않는다.
fn apply_title<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let title = {
        let tabs = app.state::<Tabs>();
        let model = tabs.model();
        let Some(window) = model.window(label) else {
            return;
        };
        window
            .active_title()
            .unwrap_or(windows::APP_TITLE)
            .to_owned()
    };
    #[cfg(test)]
    tests::titled(label, &title);
    if let Some(window) = app.get_window(label) {
        warn_err("setting the window title", window.set_title(&title));
    }
}

/// 창의 탭 웹뷰 모두에 지금 목록을 보내고 세션 저장을 건다.
fn announce<R: Runtime>(app: &AppHandle<R>, window: &str) {
    send_list(app, window);
    tell_front(app);
    save_soon(app);
}

/// 묻는 창([`TabList::front`])이 바뀌었으면 두 창에 알린다. 창이 앞에 오거나 사라진 뒤에도 부른다.
fn tell_front<R: Runtime>(app: &AppHandle<R>) {
    let changed = app.state::<Tabs>().model().take_front_change();
    for window in changed {
        send_list(app, &window);
    }
    crate::menu::refresh_moves(app);
}

fn send_list<R: Runtime>(app: &AppHandle<R>, window: &str) {
    let (list, incoming) = {
        let tabs = app.state::<Tabs>();
        let mut model = tabs.model();
        (model.list(window, true), model.list_of_incoming(window))
    };
    let send = |tab: &str, list: &TabList| {
        let to = EventTarget::webview_window(tab);
        let sent = app.emit_to(to, contract::CHANGED_EVENT, list);
        warn_err("sending the tab list", sent);
    };
    if let Some(list) = list {
        for tab in list.tabs.iter().filter(|t| t.loaded) {
            send(&tab.id, &list);
        }
    }
    if let Some((tab, list)) = incoming {
        send(&tab, &list);
    }
}

// ── 세션 ──────────────────────────────────────────────────────────────────

fn save_soon<R: Runtime>(app: &AppHandle<R>) {
    let tabs = app.state::<Tabs>();
    if tabs.file.is_none() {
        return;
    }
    let turn = tabs.save_turn.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_AFTER).await;
        if app.state::<Tabs>().save_turn.load(Ordering::Relaxed) == turn {
            let _ = tauri::async_runtime::spawn_blocking(move || save_now(&app)).await;
        }
    });
}

/// 지금 세션을 쓴다. 앱이 끝날 때도 부른다.
pub fn save_now<R: Runtime>(app: &AppHandle<R>) {
    let Some(tabs) = app.try_state::<Tabs>() else {
        return;
    };
    let Some(file) = &tabs.file else { return };
    let _saving = tabs.saving.lock().unwrap_or_else(PoisonError::into_inner);
    let session = tabs.model().session();
    if let Err(error) = session.write(file) {
        tracing::warn!(file = %file.display(), %error, "cannot save the session");
    }
}

/// 지난 세션을 되살리는 중이면 끝나기를 기다린다. 먼저 연 탭과 되살린 탭이 겹치지 않게, 여는 일은 모두 이것을 지난다. 메인 스레드에서
/// 부르지 않는다(되살리기가 메인 스레드를 기다린다).
pub fn wait_restored<R: Runtime>(app: &AppHandle<R>) {
    let tabs = app.state::<Tabs>();
    let restoring = tabs
        .restoring
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    drop(
        tabs.restored
            .wait_while(restoring, |restoring| *restoring)
            .unwrap_or_else(PoisonError::into_inner),
    );
}

/// 기다리던 열기를 놓아준다 — 되살리기가 패닉해도 앱이 아무것도 열지 못하게 되지 않게 버려질 때 한다.
struct Release<'a>(&'a Tabs);

impl Drop for Release<'_> {
    fn drop(&mut self) {
        *self
            .0
            .restoring
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = false;
        self.0.restored.notify_all();
    }
}

/// 지난 창 · 탭을 되살린다. 창마다 보이던 탭만 띄우고 나머지는 처음 고를 때 띄운다(PT-D3). 레지스트리에 없는 프로젝트의 탭은 뺀다.
/// 되살린 창 수를 돌려준다.
pub fn restore<R: Runtime>(app: &AppHandle<R>, registry: Option<&Registry>) -> usize {
    let tabs = app.state::<Tabs>();
    let _release = Release(&tabs);
    let Some(file) = &tabs.file else { return 0 };
    let session = Session::read(file);
    if !session.is_empty() && !registry.is_some_and(is_readable) {
        // 프로젝트를 알 수 없어 되살리지 못한다. 곧 저장할 빈 세션이 이것을 덮는다.
        tracing::warn!("the project registry is not readable; keeping a copy of the last session");
        session::keep_copy(file);
    }
    let _ops = tabs.ops();
    // 이미 열린 탭은 다시 만들지 않는다.
    let mut taken: std::collections::HashSet<String> = tabs
        .model()
        .windows
        .iter()
        .flat_map(|w| &w.tabs)
        .filter_map(|t| t.project_id().map(str::to_owned))
        .collect();
    let mut windows = Vec::new();
    for saved in session.windows {
        let projects: Vec<Entry> = saved
            .projects
            .iter()
            .filter_map(|id| launch::describe(registry?, id))
            // 묶음으로 합쳐진 두 프로젝트는 탭 하나다.
            .filter(|(id, _, _)| taken.insert(id.clone()))
            .map(|(id, name, root)| Entry::project(&id, &name, root))
            .collect();
        // 새 탭 화면뿐이던 창은 새 탭 화면 하나로 연다. 되살릴 프로젝트가 남지 않은 창은 열지 않는다.
        let entries = match (projects.is_empty(), saved.projects.is_empty()) {
            (false, _) => projects,
            (true, true) => vec![Entry::new_tab(tabs.model().next_new_tab_label())],
            (true, false) => continue,
        };
        let active = saved
            .active
            .and_then(|id| Some(launch::describe(registry?, &id)?.0))
            .map(|id| windows::project_label(&id))
            .filter(|id| entries.iter().any(|e| e.id == *id))
            .unwrap_or_else(|| entries[0].id.clone());
        windows.push((entries, active, saved.bounds));
    }
    // 실제로 여는 것 가운데 마지막이 앞에 있던 창이다.
    let count = windows.len();
    let mut restored = 0;
    for (at, (entries, active, bounds)) in windows.into_iter().enumerate() {
        match open_window(app, entries, &active, bounds, at + 1 == count) {
            Ok(_) => restored += 1,
            Err(error) => tracing::error!(%error, "cannot restore a window"),
        }
    }
    tracing::info!(restored, "restored the last session");
    restored
}

fn is_readable(registry: &Registry) -> bool {
    use pw_core::registry::StorageStatus;
    // 새로 만든 빈 레지스트리(`Recovered`)와 메모리 레지스트리는 프로젝트를 모른다.
    matches!(
        registry.status(),
        StorageStatus::Ok { .. } | StorageStatus::ReadOnly { .. }
    )
}

/// 탭 창을 연다. `active` 만 띄운다. [`Tabs::ops`] 를 쥔 채 부른다.
fn open_window<R: Runtime>(
    app: &AppHandle<R>,
    mut entries: Vec<Entry>,
    active: &str,
    bounds: Option<Bounds>,
    front: bool,
) -> tauri::Result<String> {
    let tabs = app.state::<Tabs>();
    let first = entries
        .iter_mut()
        .find(|e| e.id == active)
        .expect("the active tab is one of the tabs");
    first.loaded = true;
    let title = first.title.clone();
    let url = tab_url(app, first);
    if let Some(project) = first.project_id() {
        launch::prepare_tab(app, project);
    }
    // 웹뷰가 뜨자마자 부르는 명령이 자기를 찾게 목록에 먼저 적는다.
    let label = {
        let mut model = tabs.model();
        let label = model.next_window_label();
        model.add_window(WindowTabs::new(
            label.clone(),
            entries,
            active.to_owned(),
            bounds,
        ));
        if front {
            model.came_forward(&label);
        }
        label
    };
    let title = title.as_deref().unwrap_or(windows::APP_TITLE);
    #[cfg(test)]
    windows::tests::built(active, title, front);
    let first = Some((active.to_owned(), url));
    if let Err(e) = build_window(app, &label, title, bounds, front, first) {
        tabs.model().remove_window(&label);
        return Err(e);
    }
    announce(app, &label);
    Ok(label)
}

// ── 탭 열기 · 보이기 ───────────────────────────────────────────────────────

fn tab_url<R: Runtime>(app: &AppHandle<R>, entry: &Entry) -> WebviewUrl {
    if entry.dead {
        return WebviewUrl::App(format!("index.html?{CRASHED_QUERY}").into());
    }
    match entry.project_id() {
        Some(project) => {
            let perf = crate::perf::project_query(app);
            let mut query = vec![("project", project)];
            query.extend(perf.iter().map(|(k, v)| (*k, v.as_str())));
            WindowKind::Project.url_with(&query)
        }
        None => WindowKind::Welcome.url(),
    }
}

/// 탭의 웹뷰를 (숨긴 채) 띄운다. 이미 떠 있으면 아무것도 하지 않는다. 새로 띄웠으면 참.
fn load<R: Runtime>(app: &AppHandle<R>, id: &str) -> tauri::Result<bool> {
    let tabs = app.state::<Tabs>();
    let (window, entry) = {
        let mut model = tabs.model();
        let Some(window) = model.window_of(id).map(|w| w.label.clone()) else {
            return Err(tauri::Error::WebviewNotFound);
        };
        let entry = model.entry_mut(id).expect("found above");
        if entry.loaded {
            return Ok(false);
        }
        entry.loaded = true;
        // 웹뷰째 잃은 죽은 탭([`lose_webview`])은 처음부터 오류 페이지로 뜬다.
        entry.error_page = entry.dead;
        (window, entry.clone())
    };
    // 앞서 닫힌 같은 프로젝트의 것이 남아 있을 수 있다.
    tabs.rendered().remove(id);
    if let Some(project) = entry.project_id() {
        // 띄우지 않은 사이 바뀐 이름을 따라잡는다.
        if let Some((name, root)) = launch::prepare_tab(app, project)
            && let Some(entry) = tabs.model().entry_mut(id)
        {
            entry.title = Some(name);
            entry.root = root;
        }
    }
    #[cfg(test)]
    windows::tests::built(id, entry.title.as_deref().unwrap_or_default(), false);
    let url = tab_url(app, &entry);
    let label = id.to_owned();
    let added = on_main(app, move |app| {
        let window = app
            .get_window(&window)
            .ok_or(tauri::Error::WindowNotFound)?;
        add_webview(&window, &label, url, false).map(drop)
    })
    .and_then(|r| r);
    if let Err(e) = added {
        if let Some(entry) = tabs.model().entry_mut(id) {
            entry.loaded = false;
        }
        return Err(e);
    }
    Ok(true)
}

/// 탭을 보일 수 있게 한다: 띄우지 않았으면 띄우고, 죽은 채 기다리던 탭이면 오류 페이지로 옮긴다. 갓 띄운 페이지는 그려질 때까지 기다린다 —
/// 바로 보이면 탭 줄도 없는 빈 화면이 스친다.
fn ready_to_show<R: Runtime>(app: &AppHandle<R>, id: &str) -> tauri::Result<()> {
    load(app, id)?;
    let tabs = app.state::<Tabs>();
    if !tabs.is_dead(id) {
        tabs.wait_rendered(id);
    }
    let crashed = app
        .state::<Tabs>()
        .model()
        .entry(id)
        .is_some_and(|e| e.dead && !e.error_page);
    if crashed {
        show_error_page(app, id)?;
    }
    Ok(())
}

/// 탭을 보인다. `front` 면 그 창을 앞으로 가져온다. [`Tabs::ops`] 를 쥔 채 부른다.
fn activate<R: Runtime>(app: &AppHandle<R>, id: &str, front: bool) -> tauri::Result<()> {
    let tabs = app.state::<Tabs>();
    ready_to_show(app, id)?;
    let (window, old) = {
        let mut model = tabs.model();
        let old = model.activate(id);
        let window = model
            .window_of(id)
            .ok_or(tauri::Error::WebviewNotFound)?
            .label
            .clone();
        (window, old)
    };
    if let Some(old) = old {
        swap_shown(app, id, Some(old))?;
        apply_title(app, &window);
        announce(app, &window);
        if is_focused(app, &window) {
            ipc::came_forward(app, id);
        }
    }
    if front {
        #[cfg(test)]
        windows::tests::focused(id);
        raise(app, &window)?;
    }
    Ok(())
}

/// 창의 보이는 탭에서 한 칸 옆 탭을 보인다(끝에서 처음으로 돈다). 옆 탭이 없으면(탭이 하나 · 탭 창이 아님) 옆 창으로 간다 — 이 단축키가
/// 가려 버린 macOS 의 창 돌리기를 대신한다. 메인 스레드에서 부르는 길(메뉴). 어느 탭에서 옮길지는 잠금을 얻은 뒤에 정하므로 빠르게 두 번
/// 부르면 두 칸 간다.
pub fn step<R: Runtime>(app: &AppHandle<R>, window: String, forward: bool) {
    later(app, move |app| {
        let tabs = app.state::<Tabs>();
        let _ops = tabs.ops();
        let next = tabs
            .model()
            .window(&window)
            .and_then(|w| w.neighbour(forward));
        match next {
            Some(next) => warn_err("showing the next tab", activate(app, &next, false)),
            None => step_window(app, &window, forward),
        }
    });
}

/// `from` 의 다음 · 이전 창을 앞으로 가져온다. 차례는 창을 연 순서대로 탭 창, 그 뒤에 설정 · 단일 파일 창이고 앞에 온 순서와 무관하다 —
/// 되풀이해 누르면 모든 창을 돈다. 최소화하거나 감춘 창은 건너뛴다.
fn step_window<R: Runtime>(app: &AppHandle<R>, from: &str, forward: bool) {
    waits_for_main();
    let windows = app.windows();
    let mut ring: Vec<String> = {
        let tabs = app.state::<Tabs>();
        let model = tabs.model();
        model.windows.iter().map(|w| w.label.clone()).collect()
    };
    let mut others: Vec<String> = windows
        .keys()
        .filter(|label| !ring.contains(label))
        .cloned()
        .collect();
    others.sort();
    ring.extend(others);
    let Some(at) = ring.iter().position(|label| label == from) else {
        return;
    };
    ring.rotate_left(at);
    ring.remove(0);
    if !forward {
        ring.reverse();
    }
    let on_screen = |label: &String| {
        windows
            .get(label)
            .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
    };
    if let Some(next) = ring.iter().find(|label| on_screen(label)) {
        #[cfg(test)]
        windows::tests::focused(next);
        warn_err("bringing the next window forward", raise(app, next));
    }
}

/// 한 번의 메인 스레드 일로 새 탭을 보이고 옛 탭을 숨긴다(사이에 그리기가 끼지 않는다). 키보드 포커스도 새 탭으로 옮긴다.
fn swap_shown<R: Runtime>(
    app: &AppHandle<R>,
    show: &str,
    hide: Option<String>,
) -> tauri::Result<()> {
    let show = show.to_owned();
    on_main(app, move |app| {
        let webview = app
            .get_webview(&show)
            .ok_or(tauri::Error::WebviewNotFound)?;
        webview.show()?;
        if let Some(old) = hide.and_then(|label| app.get_webview(&label)) {
            old.hide()?;
        }
        // 앞에 있지 않은 창이면 창이 앞에 올 때 옮긴다([`on_window_event`]). macOS 에서 뒤에 있는 창의 첫 응답자를 바꿔 두면 창이 앞에
        // 온 뒤 친 글이 사라진다 — keydown 은 오는데 입력기가 붙지 않아 `beforeinput` 이 없다(실기).
        if focus::is_front(&webview.window()) {
            webview.set_focus()?;
        }
        Ok(())
    })?
}

/// 그 웹뷰(탭 · 설정 · 단일 파일 창)를 보이고 그 창을 앞으로 가져온다.
pub fn reveal<R: Runtime>(app: &AppHandle<R>, label: &str) -> tauri::Result<()> {
    if let Some(tabs) = app.try_state::<Tabs>() {
        let _ops = tabs.ops();
        if tabs.has(label) {
            return activate(app, label, true);
        }
    }
    raise(app, label)
}

/// 프로젝트 탭을 연다. 한 프로젝트는 앱 전체에서 탭 하나다 — 이미 있으면 그 탭이다. `open` 은 그 탭의 [`PendingOpens`] 큐로 간다.
/// [`Activation::Background`] 면 보이는 탭도 앞에 있는 창도 바꾸지 않는다. 돌려주는 `bool` 은 웹뷰를 새로 띄웠는가. 자리를 내줄 탭
/// ([`Place::Instead`])을 여는 사이 닫았으면 열지 않고 `None` 이다 — 닫은 것은 그만둔 것이다.
pub fn open_project<R: Runtime>(
    app: &AppHandle<R>,
    project: &Project<'_>,
    open: &ProjectOpen,
    activation: Activation,
    place: &Place,
) -> tauri::Result<Option<(Webview<R>, bool)>> {
    let tabs = app.state::<Tabs>();
    let pending = app.state::<PendingOpens>();
    let front = activation == Activation::Front;
    let id = windows::project_label(project.id);
    wait_restored(app);
    let _ops = tabs.ops();
    #[cfg(test)]
    windows::tests::after_focus_check();
    if let Place::Instead { tab, .. } = place
        && !tabs.has(tab)
        // 이 화면에서 앞서 고른 다른 프로젝트가 자리를 받았다. 이것은 「드는 창」 에 연다.
        && tabs.model().gave_way(tab).is_none()
    {
        return Ok(None);
    }
    let loaded = tabs.model().entry(&id).map(|e| e.loaded);
    let queued = (!open.is_empty()).then(|| open.clone());
    if let Some(loaded) = loaded {
        if loaded {
            if let Some(open) = queued {
                pending.push(&id, open);
                app.emit_to(
                    EventTarget::webview_window(&id),
                    windows::PROJECT_OPEN_EVENT,
                    (),
                )?;
            }
        } else {
            pending.reset(&id, queued);
        }
        if front {
            activate(app, &id, true)?;
        } else if load(app, &id)? {
            let window = tabs.model().window_of(&id).map(|w| w.label.clone());
            announce(app, &window.unwrap_or_default());
        }
        if let Place::Instead { tab, always_close } = place
            && *tab != id
            && (*always_close || !alone(app, tab))
        {
            tabs.model().give_way(tab, &id);
            remove(app, tab, CloseReason::Tab);
        }
    } else {
        pending.reset(&id, queued);
        let mut entry = Entry::project(project.id, project.name, project.root.clone());
        match place {
            Place::Instead { tab, .. } if tabs.has(tab) => {
                if !replace(app, tab, entry, front)? {
                    return Ok(None);
                }
            }
            _ => {
                let focused = focused_window(app);
                let host = tabs.model().host_window(focused.as_deref());
                match host {
                    Some(window) => {
                        entry.loaded = false;
                        insert(app, &window, entry)?;
                        if front {
                            activate(app, &id, true)?;
                        }
                    }
                    None => {
                        opened_while_quitting(app);
                        open_window(app, vec![entry], &id, None, front)?;
                    }
                }
            }
        }
    }
    let webview = app.get_webview(&id).ok_or(tauri::Error::WebviewNotFound)?;
    Ok(Some((webview, loaded != Some(true))))
}

/// 창 끝에 탭을 더하고 숨긴 채 띄운다. 띄우지 못하면 뺀다.
fn insert<R: Runtime>(app: &AppHandle<R>, window: &str, entry: Entry) -> tauri::Result<()> {
    let tabs = app.state::<Tabs>();
    let id = entry.id.clone();
    if let Some(window) = tabs.model().window_mut(window) {
        window.tabs.push(entry);
    }
    if let Err(e) = load(app, &id) {
        tabs.model().remove_tab(&id, true);
        return Err(e);
    }
    announce(app, window);
    Ok(())
}

/// 탭 `old` 의 자리(차례)에서 웹뷰를 바꾼다. label 이 다르므로 같은 웹뷰를 옮겨 읽지 않는다 — label 이 곧 Host 범위다. 보이는 탭이면 새
/// 페이지가 그려질 때까지([`RENDER_WITHIN`]) 옛 탭이 그대로 보이고 명령도 받는다. 그사이 사람이 옛 탭(새 탭 화면)을 닫았으면 바꾸지 않고
/// 거짓이다. 새 페이지가 뜨지 못하거나 뜨다 죽으면 옛 탭이 남는다.
fn replace<R: Runtime>(
    app: &AppHandle<R>,
    old: &str,
    entry: Entry,
    front: bool,
) -> tauri::Result<bool> {
    let tabs = app.state::<Tabs>();
    withdraw(app, old, false);
    // 새 탭이 줄에 들기 전에 정한다 — 이 자리를 이어받는 탭이 그 묶음의 로컬 멤버여도 옛 탭의 실행은 끝낸다(사람이 그렇게 답했다).
    let ending = launch::projects_of_tab(app, old);
    let id = entry.id.clone();
    if !tabs.model().begin_replace(old, entry) {
        return Err(tauri::Error::WebviewNotFound);
    }
    if let Err(e) = load(app, &id) {
        tabs.model().cancel_replace(&id);
        return Err(e);
    }
    if tabs.model().is_active(old) {
        tabs.wait_rendered(&id);
    }
    let finished = tabs.model().finish_replace(&id);
    if let Err(why) = finished {
        close_webview_ending(app, &id, &[]);
        return match why {
            NotReplaced::GivenUp => Ok(false),
            NotReplaced::Gone => Err(tauri::Error::WebviewNotFound),
            NotReplaced::Crashed => Err(tauri::Error::Io(std::io::Error::other(
                "the page stopped while it was opening",
            ))),
        };
    }
    let (window, shown) = {
        let model = tabs.model();
        let window = model.window_of(&id).ok_or(tauri::Error::WebviewNotFound)?;
        (window.label.clone(), window.active == id)
    };
    if shown {
        swap_shown(app, &id, Some(old.to_owned()))?;
        apply_title(app, &window);
        if is_focused(app, &window) {
            ipc::came_forward(app, &id);
        }
    }
    close_webview_ending(app, old, &ending);
    announce(app, &window);
    if front {
        activate(app, &id, true)?;
    }
    Ok(true)
}

/// 새 탭 화면이 드는 창.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NewTabIn {
    /// 이 창의 끝에 늘 새로(탭 줄의 「+」 · 메뉴 「새 탭」).
    Window(String),
    /// 늘 새 창에(「새 창」).
    NewWindow,
    /// 「드는 창」 — 그 창에 새 탭 화면이 있으면 그것을 보인다(인자 없는 `pitwall` · S2 · Dock 아이콘 · 탭 창이 앞에 없을 때의 메뉴).
    Host,
}

/// 새 탭 화면을 열고 보인다. 그 탭의 id 를 돌려준다.
pub fn open_new_tab<R: Runtime>(app: &AppHandle<R>, place: &NewTabIn) -> tauri::Result<String> {
    wait_restored(app);
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    opened_while_quitting(app);
    let (window, existing) = match place {
        NewTabIn::Window(label) => (Some(label.clone()), None),
        NewTabIn::NewWindow => (None, None),
        NewTabIn::Host => {
            let focused = focused_window(app);
            let model = tabs.model();
            let window = model.host_window(focused.as_deref());
            let existing = window.as_ref().and_then(|label| {
                let window = model.window(label)?;
                let is_new = |id: &str| window.entry(id).is_some_and(|e| e.kind == TabKind::NewTab);
                if is_new(&window.active) {
                    return Some(window.active.clone());
                }
                window
                    .tabs
                    .iter()
                    .find(|e| e.kind == TabKind::NewTab)
                    .map(|e| e.id.clone())
            });
            (window, existing)
        }
    };
    let id = match existing {
        Some(id) => id,
        None => {
            let entry = Entry::new_tab(tabs.model().next_new_tab_label());
            let id = entry.id.clone();
            match window {
                Some(window) => insert(app, &window, entry)?,
                None => {
                    let focused = focused_window(app);
                    let bounds = {
                        let model = tabs.model();
                        let host = model.host_window(focused.as_deref());
                        host.and_then(|host| model.beside(&host))
                    };
                    open_window(app, vec![entry], &id, bounds, true)?;
                    return Ok(id);
                }
            }
            id
        }
    };
    activate(app, &id, true)?;
    Ok(id)
}

/// 현황을 보인다: 드는 창의 새 탭 화면으로 가고 없으면 연다. 있던 화면은 요청 이력이나 원격 호스트를 보고 있을 수 있어 현황으로 돌아가게
/// 알린다. 방금 연 화면은 처음부터 현황이다.
pub fn open_overview<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let id = open_new_tab(app, &NewTabIn::Host)?;
    app.emit_to(id.as_str(), contract::OVERVIEW_EVENT, ())
}

/// 탭이 하나뿐인 창을 그 자리로 옮긴다.
fn move_window<R: Runtime>(app: &AppHandle<R>, label: &str, at: Bounds) -> Result<(), String> {
    let label = label.to_owned();
    let moved = on_main(app, move |app| -> tauri::Result<()> {
        let window = app.get_window(&label).ok_or(tauri::Error::WindowNotFound)?;
        window.set_position(LogicalPosition::new(at.x, at.y))?;
        if let Some(window) = app.state::<Tabs>().model().window_mut(&label) {
            window.bounds = Some(at);
        }
        note_bounds(&window);
        raise(app, &label)
    });
    moved.and_then(|r| r).map_err(|e| e.to_string())?;
    save_soon(app);
    Ok(())
}

/// 탭을 다른 창으로 옮긴다. 웹뷰를 그대로 옮겨(`reparent`) 페이지의 상태가 남는다.
pub fn move_tab<R: Runtime>(app: &AppHandle<R>, id: &str, to: &MoveTo) -> Result<(), String> {
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    // 줄을 서는 사이 프로젝트에 자리를 내준 새 탭 화면이면 그 프로젝트를 옮긴다.
    let gave_way = tabs.model().gave_way(id);
    let id = gave_way.as_deref().unwrap_or(id);
    let (from, only) = {
        let model = tabs.model();
        let window = model.window_of(id).ok_or("the tab is closed")?;
        (window.label.clone(), window.tabs.len() == 1)
    };
    match to {
        MoveTo::Window { label, .. } if *label == from => return Ok(()),
        MoveTo::Window { label, .. } if tabs.model().window(label).is_none() => {
            return Err(format!("`{label}` is not a tab window"));
        }
        MoveTo::NewWindow(at) if only => {
            return at.map_or(Ok(()), |at| move_window(app, &from, at));
        }
        MoveTo::NewWindow(_) => opened_while_quitting(app),
        MoveTo::Window { .. } => {}
    }
    withdraw(app, id, false);
    // 실패할 수 있는 것을 모두 한 뒤에 목록을 고친다 — 도중에 실패하면 탭이 있던 자리에 그대로 남는다.
    load(app, id).map_err(|e| e.to_string())?;
    let (shown, next) = {
        let model = tabs.model();
        let window = model.window(&from).ok_or("the window is closed")?;
        let shown = window.active == id;
        let next = (shown && !only)
            .then(|| window.successor(id, false))
            .flatten();
        (shown, next)
    };
    if let Some(next) = &next {
        ready_to_show(app, next).map_err(|e| e.to_string())?;
    }
    #[cfg(test)]
    if tabs.quit_in_move.swap(false, Ordering::Relaxed) {
        quit(app);
    }
    let mut placed = None;
    let (target, new_window) = match to {
        MoveTo::Window { label, .. } => (label.clone(), false),
        MoveTo::NewWindow(at) => {
            let label = tabs.model().next_window_label();
            let bounds = at.or_else(|| tabs.model().beside(&from));
            placed = bounds;
            build_window(app, &label, windows::APP_TITLE, bounds, true, None)
                .map_err(|e| e.to_string())?;
            (label, true)
        }
    };
    let covered = tabs.model().window(&target).map(|w| w.active.clone());
    let (moved, to_window, from_window, uncover) =
        (id.to_owned(), target.clone(), from.clone(), next);
    // 실패하면 까닭과, 웹뷰가 어느 창에도 남지 않았는지.
    let done = on_main(app, move |app| -> Result<(), (tauri::Error, bool)> {
        let parts = || {
            let window_of = |label: &str| app.get_window(label).ok_or(tauri::Error::WindowNotFound);
            let webview = app
                .get_webview(&moved)
                .ok_or(tauri::Error::WebviewNotFound)?;
            Ok((webview, window_of(&to_window)?, window_of(&from_window)?))
        };
        // 이 길로 만든 빈 창은 어떻게 실패하든 남기지 않는다.
        let discard = || {
            if new_window && let Some(window) = app.get_window(&to_window) {
                #[cfg(test)]
                tests::discarded(&to_window);
                warn_err("removing the empty window", window.destroy());
            }
        };
        let (webview, target, old) = parts().map_err(|error| {
            discard();
            (error, false)
        })?;
        let set_visible = |label: &Option<String>, visible: bool| -> tauri::Result<()> {
            match label.as_ref().and_then(|l| app.get_webview(l)) {
                Some(webview) if visible => webview.show(),
                Some(webview) => webview.hide(),
                None => Ok(()),
            }
        };
        let done = put_into(&webview, &target)
            .inspect(|()| crate::full_screen::tell(&webview, &target))
            .and_then(|()| webview.show())
            .and_then(|()| set_visible(&covered, false))
            .and_then(|()| set_visible(&uncover, true));
        done.map_err(|error| {
            let back =
                put_into(&webview, &old).inspect(|()| crate::full_screen::tell(&webview, &old));
            let lost = back.is_err();
            warn_err("putting the tab back", back);
            let _ = if shown {
                webview.show()
            } else {
                webview.hide()
            };
            let _ = set_visible(&covered, true);
            let _ = set_visible(&uncover, false);
            discard();
            (error, lost)
        })
    })
    .map_err(|e| e.to_string())?;
    if let Err((error, lost)) = done {
        if lost {
            lose_webview(app, id);
        }
        return Err(error.to_string());
    }
    {
        let mut model = tabs.model();
        let entry = model.entry(id).cloned().ok_or("the tab is closed")?;
        if only {
            model.remove_window(&from);
        } else {
            model.remove_tab(id, false);
        }
        if new_window {
            let tabs = WindowTabs::new(target.clone(), vec![entry], id.to_owned(), placed);
            model.add_window(tabs);
        } else if let Some(window) = model.window_mut(&target) {
            let end = window.tabs.len();
            let index = match to {
                MoveTo::Window { index, .. } => index.unwrap_or(end).min(end),
                MoveTo::NewWindow(_) => end,
            };
            window.tabs.insert(index, entry);
        }
        model.activate(id);
        model.came_forward(&target);
    }
    if new_window {
        // 옮기는 사이 시작된 끝내기는 이 창을 모른다.
        opened_while_quitting(app);
    }
    let (to_window, from_window, moved) = (target.clone(), from.clone(), id.to_owned());
    let settled = on_main(app, move |app| -> tauri::Result<()> {
        // 목록에서 뺀 뒤에 없앤다 — `Destroyed` 의 정리가 옮긴 탭을 닫힌 것으로 보지 않게.
        if only && let Some(old) = app.get_window(&from_window) {
            old.destroy()?;
        }
        if let Some(window) = app.get_window(&to_window) {
            note_bounds(&window);
        }
        // 최소화해 둔 창으로 옮겼으면 꺼낸다.
        raise(app, &to_window)?;
        app.get_webview(&moved).map_or(Ok(()), |w| w.set_focus())
    });
    warn_err("focusing the moved tab", settled.and_then(|r| r));
    // 새 창의 `Focused` 는 탭이 들기 전에 와서 버려졌을 수 있다.
    ipc::came_forward(app, id);
    for window in [&from, &target] {
        apply_title(app, window);
        announce(app, window);
    }
    Ok(())
}

/// [`move_tab`] 을 메인 스레드의 처리기(메뉴)에서 부르는 길. 실패하면 메뉴를 고른 창의 보이는 탭이 알린다([`contract::FAILED_EVENT`]).
pub fn move_in_background<R: Runtime>(
    app: &AppHandle<R>,
    window: String,
    id: String,
    to: Option<String>,
) {
    later(app, move |app| {
        if let Err(error) = move_tab(app, &id, &MoveTo::menu(to)) {
            tracing::error!(tab = id, %error, "cannot move a tab");
            let Some(shown) = app.state::<Tabs>().active_in(&window) else {
                return;
            };
            let failed = contract::CommandFailed {
                command: "move",
                error,
            };
            let told = app.emit_to(
                EventTarget::webview_window(&shown),
                contract::FAILED_EVENT,
                failed,
            );
            warn_err("telling about the failed move", told);
        }
    });
}

/// 옮기다 웹뷰를 잃은 탭을 죽은 탭으로 적는다: `reparent` 는 웹뷰를 옛 창에서 먼저 빼므로 실패하면 어느 창에도 없다
/// (`tauri-runtime-wry` 2.12.1. macOS 에서는 실패를 돌려주지 않는다). 남은 껍데기를 치우고 띄우지 않은 것으로 되돌려, 고를 때 오류 페이지로
/// 새로 뜬다. 탭을 닫은 것이 아니라 실행은 남긴다([`on_process_gone`] 과 같다). [`Tabs::ops`] 를 쥔 채 부른다.
fn lose_webview<R: Runtime>(app: &AppHandle<R>, id: &str) {
    tracing::error!(webview = id, "a webview was lost while moving its tab");
    if let Some(ipc) = app.try_state::<ipc::IpcState>() {
        ipc.page_reloaded(id);
    }
    popout::owner_gone(app, id);
    let label = id.to_owned();
    let closed = on_main(app, move |app| {
        app.get_webview(&label).map_or(Ok(()), |w| w.close())
    });
    warn_err("removing the lost webview", closed.and_then(|r| r));
    let tabs = app.state::<Tabs>();
    let window = {
        let mut model = tabs.model();
        let Some(entry) = model.entry_mut(id) else {
            return;
        };
        entry.dead = true;
        entry.error_page = false;
        entry.loaded = false;
        entry.guarded = false;
        entry.hung = false;
        entry.marks = TabMarks::default();
        let window = model.window_of(id).expect("found above");
        (window.label.clone(), window.active == id)
    };
    let (window, shown) = window;
    if shown {
        let shown = ready_to_show(app, id).and_then(|()| swap_shown(app, id, None));
        warn_err("showing the crashed tab page", shown);
    }
    announce(app, &window);
}

/// 웹뷰를 그 창에 넣고 창을 꽉 채운다. 메인 스레드에서 부른다.
fn put_into<R: Runtime>(webview: &Webview<R>, window: &Window<R>) -> tauri::Result<()> {
    #[cfg(test)]
    if webview
        .state::<Tabs>()
        .failing_puts
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1))
        .is_ok()
    {
        return Err(tauri::Error::WebviewNotFound);
    }
    webview.reparent(window)?;
    webview.set_bounds(tauri::Rect {
        position: LogicalPosition::new(0., 0.).into(),
        size: tab_area(window)?.into(),
    })?;
    webview.set_auto_resize(true)
}

// ── 닫기 ──────────────────────────────────────────────────────────────────

fn alone<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let tabs = app.state::<Tabs>();
    let model = tabs.model();
    model.window_of(id).is_some_and(|w| w.tabs.len() == 1)
}

/// 탭 웹뷰를 없애고 정리한다.
fn close_webview<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let ending = launch::projects_of_tab(app, id);
    close_webview_ending(app, id, &ending);
}

/// [`close_webview`] 에 실행을 끝낼 프로젝트를 미리 정해 준 것.
fn close_webview_ending<R: Runtime>(app: &AppHandle<R>, id: &str, ending: &[String]) {
    let label = id.to_owned();
    let closed = on_main(app, move |app| {
        app.get_webview(&label).map_or(Ok(()), |w| w.close())
    });
    warn_err("closing a tab", closed.and_then(|r| r));
    drag::ended(app, id);
    ipc::webview_gone_ending(app, id, ending);
}

/// 탭 하나를 확인 없이 닫는다. 마지막 탭의 규칙(20-project-tabs.md 「창과 탭」): 앱의 마지막 창의 프로젝트 탭이면 그 자리에 새 탭
/// 화면이 남고, 아니면 창을 닫는다. 창을 닫는 중(`reason`)이면 늘 창까지 닫는다. [`Tabs::ops`] 를 쥔 채 부른다.
fn remove<R: Runtime>(app: &AppHandle<R>, id: &str, reason: CloseReason) {
    let tabs = app.state::<Tabs>();
    let whole = reason != CloseReason::Tab;
    let (window, last_tab, last_window, kind) = {
        let model = tabs.model();
        let Some(window) = model.window_of(id) else {
            return;
        };
        (
            window.label.clone(),
            window.tabs.len() == 1,
            model.windows.len() == 1,
            model.entry(id).expect("found above").kind,
        )
    };
    if !last_tab {
        let next = tabs.model().remove_tab(id, whole);
        if let Some(next) = next {
            let shown = ready_to_show(app, &next)
                .and_then(|()| swap_shown(app, &next, Some(id.to_owned())));
            warn_err("showing the next tab", shown);
            apply_title(app, &window);
            if is_focused(app, &window) {
                ipc::came_forward(app, &next);
            }
        }
        close_webview(app, id);
        announce(app, &window);
        return;
    }
    if !whole && last_window && kind == TabKind::Project {
        let entry = Entry::new_tab(tabs.model().next_new_tab_label());
        match replace(app, id, entry, false) {
            Ok(_) => return,
            Err(error) => tracing::error!(%error, "cannot open a new tab in the last window"),
        }
    }
    tabs.model().remove_window(&window);
    let label = id.to_owned();
    let closed = on_main(app, move |app| {
        if let Some(webview) = app.get_webview(&label) {
            webview.close()?;
        }
        app.get_window(&window).map_or(Ok(()), |w| w.destroy())
    });
    warn_err("closing a window", closed.and_then(|r| r));
    ipc::webview_gone(app, id);
    tell_front(app);
    save_soon(app);
}

/// 탭 하나를 닫기 시작한다. 메인 스레드에서 부르는 길(메뉴).
pub fn close_in_background<R: Runtime>(app: &AppHandle<R>, window: String, tab: String) {
    later(app, move |app| {
        request_close(app, &window, &[tab], CloseReason::Tab);
    });
}

/// 탭들(창 · 앱 닫기면 그 창의 탭 모두)을 차례로 닫기 시작한다. 물을 탭에는 묻고 돌아온다 — 나머지는 답([`answer_close`])이 잇는다.
pub fn request_close<R: Runtime>(
    app: &AppHandle<R>,
    window: &str,
    ids: &[String],
    reason: CloseReason,
) {
    let tabs = app.state::<Tabs>();
    // 줄을 서기 전에 알린다 — 여는 쪽이 줄을 쥔 채 기다리고 있다.
    let given_up = tabs.model().give_up_replace(ids);
    if let Some(waiting) = given_up {
        tabs.render_ended(&waiting);
    }
    let _ops = tabs.ops();
    start_close(app, window, ids, reason);
}

/// [`request_close`] 의 본체. [`Tabs::ops`] 를 쥔 채 부른다.
fn start_close<R: Runtime>(app: &AppHandle<R>, window: &str, ids: &[String], reason: CloseReason) {
    let tabs = app.state::<Tabs>();
    let (asked, again) = {
        let mut model = tabs.model();
        // macOS 밖에서는 마지막 창이 닫히면 앱이 끝난다 — 다음 실행이 이 창을 되살리게 닫기 전의 세션을 남긴다.
        let ends_app =
            reason == CloseReason::Window && !cfg!(target_os = "macos") && model.windows.len() == 1;
        if ends_app {
            model.freeze_session();
        }
        (
            model.start_closing(window, ids, reason),
            model.ask_again(window, ids, reason != CloseReason::Tab),
        )
    };
    for (tab, request, reason, round) in again {
        ask_page(app, tab, CloseRequested { request, reason }, round);
    }
    if let Some(asked) = asked {
        // 닫으려는 것에 앞의 질문이 아직 떠 있다 — 그것을 보인다.
        warn_err("showing the tab that asks", activate(app, &asked, false));
    }
    advance(app, window);
}

fn advance<R: Runtime>(app: &AppHandle<R>, window: &str) {
    let tabs = app.state::<Tabs>();
    loop {
        let step = tabs.model().next_step(window);
        match step {
            Step::Idle => return,
            Step::Unasked { tab, request } => close_unless_running(app, &tab, request, &[]),
            Step::Ask {
                tab,
                request,
                reason,
            } => {
                ask_page(app, tab, CloseRequested { request, reason }, 0);
            }
        }
    }
}

/// 그 탭의 페이지에 닫아도 되는지 묻고 받음의 시계를 건다. `round` 는 그 요청에 몇 번째로 거는 시계인가.
fn ask_page<R: Runtime>(app: &AppHandle<R>, tab: String, ask: CloseRequested, round: u32) {
    let asked = app.emit_to(
        EventTarget::webview_window(&tab),
        contract::CLOSE_REQUESTED_EVENT,
        ask,
    );
    if let Err(error) = asked {
        // 묻지 못했다 — 미저장 편집을 잃느니 남긴다.
        tracing::error!(%error, tab, "cannot ask a tab to close");
        return withdraw(app, &tab, true);
    }
    let within = app.state::<Tabs>().ack_within();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(within).await;
        ack_due(&app, &tab, ask.request, round);
    });
}

/// 탭의 답. 이미 거둔 요청의 답은 버린다.
pub fn answer_close<R: Runtime>(app: &AppHandle<R>, tab: &str, request: u64, close: bool) {
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    if !close {
        if tabs.model().asked(tab) == Some(request) {
            // 그 탭의 새 창에서 묻고 답했으면 본 창은 그대로 둔다.
            let front = tabs.model().focused().map(str::to_owned);
            let in_own_window =
                front.is_some_and(|w| popout::owner_of(app, &w).as_deref() == Some(tab));
            withdraw(app, tab, !in_own_window);
        }
        return;
    }
    let window = tabs.model().window_of(tab).map(|w| w.label.clone());
    if let Some(window) = window
        && close_asked(app, tab, request)
    {
        advance(app, &window);
    }
}

/// 그 요청의 탭을 닫는다. 이미 거둔 요청이면 거짓. [`Tabs::ops`] 를 쥔 채 부른다.
fn close_asked<R: Runtime>(app: &AppHandle<R>, tab: &str, request: u64) -> bool {
    let reason = app.state::<Tabs>().model().answered(tab, request);
    if let Some(reason) = reason {
        remove(app, tab, reason);
    }
    reason.is_some()
}

/// 탭 `tab` 을 닫으면 끝나는 실행. 닫을 때의 정리(`ipc::webview_gone`)와 같은 프로젝트를 본다 — 다르면 묻지 않은 실행이 끝난다.
/// 다른 머신의 실행은 그 머신의 Host 에서 그대로 돌아 여기 없다.
fn runs_ending_with<R: Runtime>(app: &AppHandle<R>, tab: &str) -> Vec<EndingRun> {
    launch::projects_of_tab(app, tab)
        .iter()
        .flat_map(|project| pw_run::runs::live_in_project(project))
        .map(|run| EndingRun {
            id: run.run_id,
            name: run.name,
        })
        .collect()
}

/// 스스로 묻지 못하는 탭(죽음 · 멈춤 · 띄우지 않음)의 요청 `request` 를 닫는 것으로 끝낸다. 함께 끝날 실행이 있으면 네이티브로 먼저
/// 묻는다 — 묻지 않으면 실행이 조용히 끝난다. `agreed` 는 사람이 이미 끝내도 된다고 한 실행이다: 대화상자가 떠 있는 동안 시작된 실행이
/// 있으면 다시 묻는다. [`Tabs::ops`] 를 쥔 채 부른다.
fn close_unless_running<R: Runtime>(
    app: &AppHandle<R>,
    tab: &str,
    request: u64,
    agreed: &[EndingRun],
) {
    let runs = runs_ending_with(app, tab);
    if runs.iter().all(|run| agreed.contains(run)) {
        close_asked(app, tab, request);
        return;
    }
    // 띄우지 않은 탭은 물으려고 띄우지 않는다. 멈춘 탭은 탭 줄을 그리지 못해, 보이면 다른 탭으로 돌아갈 단추가 없다.
    let show = {
        let tabs = app.state::<Tabs>();
        let mut model = tabs.model();
        if !model.ask_natively(tab, request) {
            return;
        }
        model.entry(tab).is_some_and(|e| e.loaded && !e.hung)
    };
    if show {
        warn_err("showing the tab that asks", activate(app, tab, false));
    }
    let (handle, id) = (app.clone(), tab.to_owned());
    let question = NativeQuestion {
        tab: tab.to_owned(),
        text: "tab-runs",
        runs: runs.clone(),
    };
    let answer = Box::new(move |close: bool| {
        later(&handle, move |app| {
            native_answer(app, &id, request, close, show, &runs);
        });
    });
    ask_natively(app, question, answer);
}

/// 네이티브 대화상자의 답. 이미 거둔 요청이면 버린다. 그만두면 `show` 일 때만 그 탭을 보인다([`withdraw`]). `agreed` 는 그 대화상자가 보인
/// 실행이다.
fn native_answer<R: Runtime>(
    app: &AppHandle<R>,
    tab: &str,
    request: u64,
    close: bool,
    show: bool,
    agreed: &[EndingRun],
) {
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    if tabs.model().asked(tab) != Some(request) {
        return;
    }
    if !close {
        return withdraw(app, tab, show);
    }
    let window = tabs.model().window_of(tab).map(|w| w.label.clone());
    close_unless_running(app, tab, request, agreed);
    advance(app, &window.unwrap_or_default());
}

/// 그 탭에 묻던 닫기를 거둔다(묻고 있지 않으면 아무것도 하지 않는다). 창 · 앱을 닫던 중이면 그것도 그만두고 끝내기 · 다시 시작을 거둔다.
/// `show` 면 그 탭을 보인다 — 사람이 그 탭에서 [취소] 를 고른 때다. 아니면(멈춘 탭 등) 그 닫기 때문에 보이게 된 그 탭에 사람을 두지 않고
/// 다른 탭을 보인다.
fn withdraw<R: Runtime>(app: &AppHandle<R>, tab: &str, show: bool) {
    let tabs = app.state::<Tabs>();
    if tabs.model().asked(tab).is_none() {
        return;
    }
    let withdrawn = tabs.model().withdraw(tab);
    let shown = if show {
        Some(tab.to_owned())
    } else if withdrawn.landed_here {
        let model = tabs.model();
        model.window_of(tab).and_then(|w| w.successor(tab, true))
    } else {
        None
    };
    if let Some(shown) = shown {
        warn_err("showing the tab that stays", activate(app, &shown, false));
    }
    if withdrawn.whole {
        close_cancelled(app);
    }
}

/// 물은 지 [`ACK_WITHIN`] 이 지났다. 웹뷰가 받았다고 알렸으면 답은 사람에게 달렸으니 기다린다. 알리지 않았으면 그 페이지는 멈춘 것이라
/// 스스로 묻지 못한다 — 네이티브 대화상자로 대신 묻는다.
fn ack_due<R: Runtime>(app: &AppHandle<R>, tab: &str, request: u64, round: u32) {
    if !app.state::<Tabs>().model().mark_hung(tab, request, round) {
        return;
    }
    tell_front(app);
    tracing::warn!(
        tab,
        "a tab did not hear that it is being closed; asking natively"
    );
    let (handle, id) = (app.clone(), tab.to_owned());
    // 이 대화상자는 편집만 묻는다 — 끝날 실행은 답 뒤에 따로 묻는다.
    let answer = Box::new(move |close: bool| {
        later(&handle, move |app| {
            native_answer(app, &id, request, close, false, &[]);
        });
    });
    let question = NativeQuestion {
        tab: tab.to_owned(),
        text: "tab-hung",
        runs: Vec::new(),
    };
    ask_natively(app, question, answer);
}

fn ask_natively<R: Runtime>(app: &AppHandle<R>, question: NativeQuestion, answer: NativeAnswer) {
    #[cfg(test)]
    app.state::<Tabs>()
        .questions
        .lock()
        .unwrap()
        .push((question, answer));
    #[cfg(not(test))]
    show_question(app, &question, answer);
}

/// 「그만두기 / 닫기」 대화상자. 단추의 차례와 답을 읽는 법은 [`Reported`]. macOS 의 Esc 는 이름이 「Cancel」 인 단추에만 걸린다 — 다른
/// 이름이면 아무 단추도 누르지 않는다. 글은 네이티브 메뉴와 같은 카탈로그(`extensions/i18n-default/i18n/*/menu.ftl`)에 있다.
#[cfg_attr(test, allow(dead_code))]
fn show_question<R: Runtime>(app: &AppHandle<R>, question: &NativeQuestion, answer: NativeAnswer) {
    let (window, title) = {
        let tabs = app.state::<Tabs>();
        let model = tabs.model();
        let window = model.window_of(&question.tab);
        let entry = window.and_then(|w| w.entry(&question.tab));
        (
            window.map(|w| w.label.clone()),
            entry.and_then(|e| e.title.clone()),
        )
    };
    let mut args = FluentArgs::new();
    args.set("count", question.runs.len());
    let names: Vec<&str> = question.runs.iter().map(|run| run.name.as_str()).collect();
    args.set("runs", names.join(", "));
    args.set(
        "name",
        title.unwrap_or_else(|| windows::APP_TITLE.to_owned()),
    );
    let l = app.state::<std::sync::Arc<I18n>>().localizer();
    let say = |part: &str| l.format(&format!("{}{part}", question.text), Some(&args));
    let (wait, close) = (say("-wait"), say("-close"));
    let dialog = AsyncMessageDialog::new()
        .set_title(say("-title"))
        .set_description(say(""))
        .set_level(MessageLevel::Warning)
        .set_buttons(Reported::HERE.buttons(&wait, &close));
    let handle = app.clone();
    // rfd 는 메인 스레드에서 띄운다. 답은 다른 스레드에서 기다린다.
    let shown = app.run_on_main_thread(move || {
        let dialog = match window.and_then(|label| handle.get_window(&label)) {
            Some(window) => dialog.set_parent(&window),
            None => dialog,
        };
        let pressed = dialog.show();
        std::thread::spawn(move || {
            let pressed = tauri::async_runtime::block_on(pressed);
            answer(Reported::HERE.pressed_close(&pressed, &wait, &close));
        });
    });
    warn_err("showing a question", shown);
}

/// 이름을 준 단추 둘(`OkCancelCustom`)의 대화상자에서 rfd 0.16.0 의 `AsyncMessageDialog` 가 돌려주는 값의 꼴. 소스의
/// `src/backend/` 에서 읽었다(rfd 를 올리면 다시 본다):
///
/// | OS(백엔드) | 첫 단추 | 둘째 단추 | 단추 없이 닫힘 |
/// | --- | --- | --- | --- |
/// | macOS(`macos`) | `Custom(이름)` | `Custom(이름)` | `Cancel` |
/// | Windows(`win_cid`, `common-controls-v6`) | `Custom(이름)` | `Custom(이름)` | `Cancel` |
/// | Linux(`gtk3` 의 `show_async`) | `Ok` | `Cancel` | `Cancel` |
///
/// Windows 의 기능과 Linux 의 백엔드는 tauri-plugin-dialog 의 기본 기능이 켠다(`cargo tree -i rfd -e features --target …`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reported {
    /// 누른 단추의 이름. 첫 단추가 Return 을 받으므로 잃지 않는 쪽을 앞에 둔다.
    Name,
    /// 단추의 자리. 둘째 단추와 그냥 닫힘이 같은 값이라 닫기를 첫 단추에 둔다.
    Slot,
}

impl Reported {
    const HERE: Self = if cfg!(any(target_os = "macos", windows)) {
        Self::Name
    } else {
        Self::Slot
    };

    fn buttons(self, wait: &str, close: &str) -> MessageButtons {
        let (first, second) = match self {
            Self::Name => (wait, close),
            Self::Slot => (close, wait),
        };
        MessageButtons::OkCancelCustom(first.to_owned(), second.to_owned())
    }

    /// 닫기 단추를 누른 것인가. 그 밖의 결과는 모두 — 단추 없이 닫힘, 모르는 값 — 탭을 남긴다. 번역이 두 단추에 같은 이름을 주면 사람도
    /// 무엇을 눌렀는지 모르므로 닫지 않는다.
    fn pressed_close(self, result: &MessageDialogResult, wait: &str, close: &str) -> bool {
        wait != close
            && match self {
                Self::Name => matches!(result, MessageDialogResult::Custom(name) if name == close),
                Self::Slot => *result == MessageDialogResult::Ok,
            }
    }
}

/// 끝내는 중에 사람이 새 탭이나 새 창을 열었다 — 끝내기를 그만둔 것으로 본다. 끝내기는 이미 있던 창에만 닫기를 걸었으므로, 거두지 않으면
/// 새 창이 남아 앱은 끝나지 않는데 세션은 끝내기 전의 것으로 굳는다.
fn opened_while_quitting<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<Tabs>().model().stop_quit_closings() {
        close_cancelled(app);
    }
}

/// 창 하나가 닫기를 거절했다: 끝내기와 업데이트 뒤의 다시 시작을 거둔다. 단일 파일 창도 부른다(`window_close_cancelled`).
pub fn close_cancelled<R: Runtime>(app: &AppHandle<R>) {
    if let Some(tabs) = app.try_state::<Tabs>() {
        let thawed = tabs.model().thaw();
        if thawed {
            save_soon(app);
        }
    }
    update::restart_cancelled(app);
}

/// OS 가 창을 닫으려 한다(닫기 단추 · `Window::close`). 탭 창이면 닫기를 막고(참) 탭에 묻는다 — Tauri 의 `onCloseRequested` 는 OS 창
/// label 로만 가서 탭에 닿지 않는다. 에디터 탭의 새 창이면 탭을 옮길 틈을 준다([`popout::closing`]).
pub fn on_close_requested<R: Runtime>(app: &AppHandle<R>, window: &str) -> bool {
    let Some(tabs) = app.try_state::<Tabs>() else {
        return false;
    };
    if popout::is_popout(window) {
        return popout::closing(app, window);
    }
    let reason = {
        let model = tabs.model();
        if model.window(window).is_none() {
            return false;
        }
        if model.quitting {
            CloseReason::Quit
        } else {
            CloseReason::Window
        }
    };
    let window = window.to_owned();
    later(app, move |app| request_close(app, &window, &[], reason));
    true
}

/// 앱을 끝내려 모든 창에 닫기를 요청한다. 창이 없으면 `false` — 부른 쪽이 바로 끝낸다.
pub fn quit<R: Runtime>(app: &AppHandle<R>) -> bool {
    let windows = app.windows();
    if windows.is_empty() {
        return false;
    }
    let tab_windows: Vec<String> = match app.try_state::<Tabs>() {
        Some(tabs) => {
            let mut model = tabs.model();
            model.freeze_session();
            model.quitting = true;
            model.windows.iter().map(|w| w.label.clone()).collect()
        }
        None => Vec::new(),
    };
    for window in windows.values() {
        // 탭 창은 아래에서 차례로 묻는다. 에디터 탭의 새 창은 그 탭이 닫힐 때 함께 사라진다 — 먼저 닫으면 끝내기를 그만뒀을 때 돌아오지 않는다.
        if !popout::is_popout(window.label())
            && !tab_windows.iter().any(|l| l == window.label())
            && let Err(error) = window.close()
        {
            tracing::error!(window = window.label(), %error, "cannot ask a window to close");
        }
    }
    later(app, move |app| {
        let tabs = app.state::<Tabs>();
        let _ops = tabs.ops();
        // 줄을 서는 사이 거뒀다(탭을 새 창으로 옮기던 중이었다).
        if !tabs.quitting() {
            return;
        }
        for window in tab_windows {
            start_close(app, &window, &[], CloseReason::Quit);
        }
    });
    true
}

// ── 이벤트 ────────────────────────────────────────────────────────────────

/// 창 이벤트(메인 스레드 — ipc.rs 의 `on_window_event` 가 부른다). 닫기 요청은 [`on_close_requested`].
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let Some(tabs) = window.try_state::<Tabs>() else {
        return;
    };
    let app = window.app_handle();
    let label = window.label();
    match event {
        WindowEvent::Focused(true) => {
            let shown = {
                let mut model = tabs.model();
                model.set_focused(label, true);
                let shown = model.window(label).map(|w| w.active.clone());
                if shown.is_some() {
                    model.came_forward(label);
                }
                shown
            };
            if let Some(webview) = shown.and_then(|id| app.get_webview(&id))
                && !focus::is_held(&webview)
            {
                warn_err("focusing the shown tab", webview.set_focus());
            }
            // 설정 · 단일 파일 창이 앞에 와도 메뉴가 바뀐다.
            tell_front(app);
        }
        // 새로 뜨는 설정 · 단일 파일 창의 `Focused(true)` 는 창이 등록되기 전에 와서 여기 닿지 않는다(macOS 실기) — 옛 창이 잃을 때도 본다.
        WindowEvent::Focused(false) => {
            tabs.model().set_focused(label, false);
            drag::window_blurred(app, label);
            tell_front(app);
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            let ours = tabs.model().window(label).is_some();
            if ours {
                note_bounds(window);
                save_soon(app);
            }
        }
        WindowEvent::Destroyed => {
            crate::full_screen::forget(window);
            popout::window_gone(&tabs, label);
            let gone = {
                let mut model = tabs.model();
                model.set_focused(label, false);
                model.remove_window(label)
            };
            for id in &gone {
                ipc::webview_gone(app, id);
            }
            tell_front(app);
            if !gone.is_empty() {
                save_soon(app);
            }
        }
        _ => {}
    }
}

/// 새 문서가 시작됐다(메인 스레드). 옛 문서의 확인 · 표지는 사라졌다 — 묻던 중이면 답이 오지 않으므로 닫기를 거둔다.
pub fn on_page_started<R: Runtime>(webview: &Webview<R>, url: &Url) {
    let Some(tabs) = webview.try_state::<Tabs>() else {
        return;
    };
    let mut page = url.clone();
    page.set_query(None);
    let _ = tabs.page.set(page);
    let id = webview.label();
    tabs.rendered().remove(id);
    drag::ended(webview.app_handle(), id);
    let unanswerable = tabs.model().page_started(id);
    tell_front(webview.app_handle());
    if let Some(request) = unanswerable {
        let id = id.to_owned();
        later(webview.app_handle(), move |app| {
            let tabs = app.state::<Tabs>();
            let _ops = tabs.ops();
            if tabs.model().asked(&id) == Some(request) {
                withdraw(app, &id, false);
            }
        });
    }
}

/// 웹뷰의 프로세스가 죽었다(메인 스레드 — `Builder::on_web_content_process_terminate`, macOS 만). 연결을 닫되 **탭을 닫은 것이 아니므로
/// 실행은 남긴다**. 보이는 탭이면 오류 페이지로 옮기고, 숨은 탭은 목록에 죽음만 싣는다 — 고를 때 옮긴다(PT-D6).
#[cfg(any(target_os = "macos", test))]
pub fn on_process_gone<R: Runtime>(webview: &Webview<R>) {
    let app = webview.app_handle();
    let id = webview.label();
    tracing::error!(webview = id, "a webview process ended");
    if let Some(ipc) = app.try_state::<ipc::IpcState>() {
        ipc.page_reloaded(id);
    }
    popout::owner_gone(app, id);
    let Some(tabs) = app.try_state::<Tabs>() else {
        return;
    };
    let (asked, again) = {
        let mut model = tabs.model();
        // 네이티브 대화상자가 이미 묻고 있으면 답은 거기서 온다.
        let asked = model.asked(id).filter(|_| !model.asks_natively(id));
        let Some(entry) = model.entry_mut(id) else {
            return;
        };
        // 오류 페이지마저 죽었으면 곧바로 다시 옮기지 않는다 — 되풀이해 죽지 않게. 탭을 다시 고르면 옮긴다.
        let again = entry.dead && entry.error_page;
        entry.dead = true;
        entry.error_page = false;
        entry.guarded = false;
        // 오류 페이지는 멈추지 않았다.
        entry.hung = false;
        entry.marks = TabMarks::default();
        (asked, again)
    };
    tabs.render_ended(id);
    drag::ended(app, id);
    let id = id.to_owned();
    later(app, move |app| {
        // 닫으려던 탭이면 미저장 편집은 이미 사라졌다. 남은 물을 것은 실행뿐이다.
        if let Some(request) = asked
            && runs_ending_with(app, &id).is_empty()
        {
            return answer_close(app, &id, request, true);
        }
        mark_dead(app, &id, again);
        if let Some(request) = asked {
            let tabs = app.state::<Tabs>();
            let _ops = tabs.ops();
            close_unless_running(app, &id, request, &[]);
        }
    });
}

#[cfg(any(target_os = "macos", test))]
fn mark_dead<R: Runtime>(app: &AppHandle<R>, id: &str, again: bool) {
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    let (window, shown) = {
        let model = tabs.model();
        let Some(window) = model.window_of(id) else {
            return;
        };
        let waiting = model.entry(id).is_some_and(|e| e.dead && !e.error_page);
        (window.label.clone(), waiting && model.is_active(id))
    };
    if shown && !again {
        warn_err("showing the crashed tab page", show_error_page(app, id));
    }
    announce(app, &window);
}

/// 앱 페이지의 주소에 쿼리를 단 것. 살아 있는 웹뷰를 옮길 때 쓴다.
fn page_with<R: Runtime>(app: &AppHandle<R>, query: &str) -> Url {
    let mut url = app.state::<Tabs>().page.get().cloned().unwrap_or_else(|| {
        let page = if cfg!(windows) {
            "http://tauri.localhost/index.html"
        } else {
            "tauri://localhost/index.html"
        };
        page.parse().expect("a constant url")
    });
    url.set_query(Some(query));
    url
}

/// 죽은 탭을 가벼운 오류 페이지로 옮긴다. 프로세스가 죽은 웹뷰도 `navigate` 하면 새 프로세스로 다시 뜬다(macOS 실기 — 보이는 웹뷰 ·
/// 숨은 웹뷰 모두). 그 페이지는 프로젝트를 읽지 않는다(`src/main.tsx`).
fn show_error_page<R: Runtime>(app: &AppHandle<R>, id: &str) -> tauri::Result<()> {
    if let Some(entry) = app.state::<Tabs>().model().entry_mut(id) {
        entry.error_page = true;
    }
    navigate(app, id, page_with(app, CRASHED_QUERY))
}

/// 오류 페이지의 쿼리(`src/window-kind.ts` 의 `isCrashedPage`).
const CRASHED_QUERY: &str = "window=crashed";

fn navigate<R: Runtime>(app: &AppHandle<R>, id: &str, url: Url) -> tauri::Result<()> {
    let id = id.to_owned();
    on_main(app, move |app| {
        app.get_webview(&id)
            .ok_or(tauri::Error::WebviewNotFound)?
            .navigate(url)
    })?
}

/// 죽은 탭을 다시 읽는다([다시 읽기]). 죽지 않은 탭이면 거절한다.
pub fn reload<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    let tabs = app.state::<Tabs>();
    let _ops = tabs.ops();
    let (window, entry) = {
        let mut model = tabs.model();
        let window = model
            .window_of(id)
            .ok_or("the tab is closed")?
            .label
            .clone();
        let entry = model.entry_mut(id).expect("found above");
        if !entry.dead {
            return Err("the tab has not crashed".to_owned());
        }
        entry.dead = false;
        entry.error_page = false;
        (window, entry.clone())
    };
    if let Some(project) = entry.project_id() {
        launch::prepare_tab(app, project);
    }
    let WebviewUrl::App(path) = tab_url(app, &entry) else {
        unreachable!("tabs open app pages");
    };
    let path = path.to_string_lossy();
    let query = path.split_once('?').map_or("", |(_, query)| query);
    navigate(app, id, page_with(app, query)).map_err(|e| e.to_string())?;
    announce(app, &window);
    Ok(())
}

// ── 이름 ──────────────────────────────────────────────────────────────────

fn set_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) {
    let tabs = app.state::<Tabs>();
    let window = {
        let mut model = tabs.model();
        let Some(entry) = model.entry_mut(id) else {
            return;
        };
        // 새 탭 화면의 이름은 웹뷰가 UI 언어로 쓴다.
        if entry.kind != TabKind::Project || entry.title.as_deref() == Some(title) {
            return;
        }
        entry.title = Some(title.to_owned());
        model.window_of(id).expect("found above").label.clone()
    };
    if tabs.is_shown(id) {
        apply_title(app, &window);
    }
    announce(app, &window);
}

fn set_marks<R: Runtime>(app: &AppHandle<R>, id: &str, marks: TabMarks) {
    let tabs = app.state::<Tabs>();
    let window = {
        let mut model = tabs.model();
        let Some(entry) = model.entry_mut(id).filter(|e| !e.dead && e.marks != marks) else {
            return;
        };
        entry.marks = marks;
        model.window_of(id).expect("found above").label.clone()
    };
    announce(app, &window);
}

/// 프로젝트의 이름이 바뀌면 탭 이름을 따라 바꾼다. 떠 있는 탭은 웹뷰도 알리지만(`tabs_set_title`) 띄우지 않은 탭은 여기뿐이다.
pub async fn follow_names<R: Runtime>(
    app: AppHandle<R>,
    registry: Registry,
    mut events: Subscription,
) {
    while events.recv().await.is_some() {
        let (app, registry) = (app.clone(), registry.clone());
        let _ = tauri::async_runtime::spawn_blocking(move || refresh_names(&app, &registry)).await;
    }
}

fn refresh_names<R: Runtime>(app: &AppHandle<R>, registry: &Registry) {
    let projects: Vec<(String, String)> = app
        .state::<Tabs>()
        .model()
        .windows
        .iter()
        .flat_map(|w| &w.tabs)
        .filter_map(|t| Some((t.id.clone(), t.project_id()?.to_owned())))
        .collect();
    for (id, project) in projects {
        if let Some((_, name, _)) = launch::describe(registry, &project) {
            set_title(app, &id, &name);
        }
    }
}

fn list<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<TabList> {
    let tabs = app.state::<Tabs>();
    let mut model = tabs.model();
    let window = model.window_of(id)?.label.clone();
    match model.list_of_incoming(&window) {
        Some((incoming, list)) if incoming == id => Some(list),
        _ => model.list(&window, false),
    }
}

#[cfg(test)]
pub(crate) mod tests;
