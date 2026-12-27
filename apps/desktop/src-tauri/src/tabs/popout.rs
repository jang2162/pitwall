//! 에디터 탭의 새 창(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). 프로젝트 탭의 페이지가 `window.open` 으로 여는 창이고, 그 안의 화면은 그
//! 페이지가 그린다 — 새 창에는 제 스크립트가 없다. 글 · 되돌리기 기록 · 언어 세션이 페이지에 그대로 있어 옮겨도 잃는 것이 없다.
//!
//! - 열리는 주소는 [`PAGE`] 하나다([`is_page`]). 새 창은 다른 곳으로 가지도 또 창을 열지도 못한다.
//! - 새 창은 아무 명령도 부르지 못한다 — label 이 [`WindowKind`](crate::windows::WindowKind) 의 어느 종류도 아니라 명령 목록과 capabilities 가
//!   모두 거절한다. macOS 의 웹뷰는 연 페이지의 통신 처리기를 물려받아 그 label 로 부르게 되므로 새것을 준다([`own_ipc`]). Linux
//!   (WebKitGTK)는 갈라 줄 길이 없어 물려받는다 — 까닭과 그래도 되는 근거는 위 문서에 있다.
//! - 창의 주인은 연 탭이다. 그 탭의 페이지가 사라지면(닫힘 · 다시 읽음 · 죽음) 창도 없앤다([`owner_gone`]) — 그릴 페이지가 없는 빈 창이다.
//!   페이지가 스스로 닫은 창은 네이티브 창이 남으므로 페이지가 알린다(`tab_window_close`).
//! - 창의 닫기 단추는 묻지 않지만 곧바로 없애지도 않는다. 창이 사라지면 브라우저가 그 문서에 든 요소의 사건 듣기를 모두 떼어, 뒤늦게 옮긴 탭은 눌러도
//!   듣지 않는다. 페이지에 알려([`closing`]) 탭을 본 창으로 옮긴 뒤 닫게 하고, 답이 없으면 [`LEAVE_WITHIN`] 뒤에 없앤다.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{
    AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use super::{Bounds, Tabs, contract, later, on_main, warn_err};
use crate::windows;

const LABEL_PREFIX: &str = "popout-";
/// 새 창의 페이지(`apps/desktop/public/tab-window.html`). 스크립트를 모두 막는 CSP 를 담는다.
const PAGE: &str = "/tab-window.html";
const BLANK: &str = "about:blank";
/// 닫으려는 창의 탭을 페이지가 옮기기를 기다리는 시간. 사람이 닫기 단추를 누르고 보는 동안이라 짧다.
const LEAVE_WITHIN: Duration = Duration::from_secs(2);

/// 새 창들: label → 주인.
#[derive(Default)]
pub(super) struct Popouts {
    pub(super) next: u64,
    open: BTreeMap<String, Popout>,
}

struct Popout {
    /// 연 탭의 웹뷰 label.
    owner: String,
    /// 페이지가 자기가 연 창임을 알았다([`claim`]).
    claimed: bool,
    /// 페이지에 닫는다고 알렸다([`closing`]).
    leaving: bool,
}

impl Popouts {
    /// 그 탭의 새 창들.
    pub(super) fn labels_of(&self, owner: &str) -> Vec<String> {
        self.open
            .iter()
            .filter(|(_, p)| p.owner == owner)
            .map(|(label, _)| label.clone())
            .collect()
    }
}

/// 그 OS 창이 에디터 탭의 새 창인가.
pub fn is_popout(window: &str) -> bool {
    window.starts_with(LABEL_PREFIX)
}

/// `url` 이 `page`(앱 페이지의 주소)와 같은 곳의 새 창 페이지인가. 쿼리 · 조각 · 사용자 정보가 붙은 것도 아니다.
pub(super) fn is_page(page: &Url, url: &Url) -> bool {
    let mut expected = page.clone();
    expected.set_path(PAGE);
    expected.set_query(None);
    expected.set_fragment(None);
    *url == expected
}

/// 새 창이 가도 되는 곳: 처음의 빈 문서, 그다음 새 창 페이지 한 번. 다시 읽기도 막는다 — 페이지가 그려 둔 화면이 사라진다.
pub(super) fn admits(page: &Url, shown: &AtomicBool, url: &Url) -> bool {
    if is_page(page, url) {
        !shown.swap(true, Ordering::Relaxed)
    } else {
        url.as_str() == BLANK && !shown.load(Ordering::Relaxed)
    }
}

/// 탭 `owner` 의 페이지가 부른 `window.open` 에 답하는 함수. 메인 스레드에서 불린다.
pub(super) fn opener<R: Runtime>(
    app: AppHandle<R>,
    owner: String,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<R> + Send + 'static {
    move |url, features| {
        let Some(page) = page_for(&app, &owner, &url) else {
            tracing::warn!(tab = owner, "a page asked for a window it may not open");
            return NewWindowResponse::Deny;
        };
        #[cfg(target_os = "macos")]
        own_ipc(&features);
        match build(&app, &owner, page, |builder| {
            builder.window_features(features)
        }) {
            Ok(window) => NewWindowResponse::Create { window },
            Err(error) => {
                tracing::error!(%error, "cannot open a window for an editor tab");
                NewWindowResponse::Deny
            }
        }
    }
}

/// 그 탭이 `url` 로 새 창을 열어도 되면 앱 페이지의 주소. 프로젝트 탭만 연다. 끝내는 중에는 열지 않는다.
pub(super) fn page_for<R: Runtime>(app: &AppHandle<R>, owner: &str, url: &Url) -> Option<Url> {
    windows::project_of_label(owner)?;
    let tabs = app.state::<Tabs>();
    let page = tabs.page.get().filter(|page| is_page(page, url))?;
    (tabs.has(owner) && !tabs.is_dead(owner) && !tabs.quitting()).then(|| page.clone())
}

/// 페이지가 사람의 손짓이 끝난 뒤에도 창을 열 수 있게 한다. WebKitGTK 의 기본은 누르는 동안만이라, 메뉴가 닫힌 뒤에 여는 창이 막힌다. 무엇을 열
/// 수 있는지는 [`page_for`] 가 정한다.
#[cfg(target_os = "linux")]
pub(super) fn open_without_press<R: Runtime>(webview: &Webview<R>) {
    use webkit2gtk::{SettingsExt, WebViewExt};

    let asked = webview.with_webview(|platform| {
        if let Some(settings) = WebViewExt::settings(&platform.inner()) {
            settings.set_javascript_can_open_windows_automatically(true);
        }
    });
    warn_err("letting a page open its windows", asked);
}

/// 새 웹뷰가 연 페이지의 통신 처리기를 물려받지 않게 한다. 물려받으면 그 탭의 label 로 명령을 부르고, 닫힐 때 그 탭의 통신도 끊는다.
#[cfg(target_os = "macos")]
fn own_ipc(features: &NewWindowFeatures) {
    use objc2::MainThreadMarker;
    use objc2_web_kit::WKUserContentController;

    let main = MainThreadMarker::new().expect("WebKit asks on the main thread");
    // SAFETY: 메인 스레드이고, 이 설정은 아직 웹뷰가 쓰지 않는다.
    unsafe {
        features
            .opener()
            .target_configuration
            .setUserContentController(&WKUserContentController::new(main));
    }
}

pub(super) fn build<R: Runtime>(
    app: &AppHandle<R>,
    owner: &str,
    page: Url,
    place: impl FnOnce(
        WebviewWindowBuilder<'_, R, AppHandle<R>>,
    ) -> WebviewWindowBuilder<'_, R, AppHandle<R>>,
) -> tauri::Result<WebviewWindow<R>> {
    let tabs = app.state::<Tabs>();
    let label = {
        let mut popouts = tabs.popouts();
        popouts.next += 1;
        let label = format!("{LABEL_PREFIX}{}", popouts.next);
        let popout = Popout {
            owner: owner.to_owned(),
            claimed: false,
            leaving: false,
        };
        popouts.open.insert(label.clone(), popout);
        label
    };
    let shown = Arc::new(AtomicBool::new(false));
    let blank = WebviewUrl::External(BLANK.parse().expect("a constant url"));
    let builder = place(WebviewWindowBuilder::new(app, &label, blank))
        .title(windows::APP_TITLE)
        .zoom_hotkeys_enabled(false)
        .on_navigation(move |url| admits(&page, &shown, url))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        // 새 창의 이름은 페이지가 문서 제목으로 쓴다.
        .on_document_title_changed(|window, title| {
            warn_err("setting the window title", window.set_title(&title));
        });
    let window = builder.build().inspect_err(|_| {
        tabs.popouts().open.remove(&label);
    })?;
    #[cfg(target_os = "macos")]
    crate::tab_keys::page_first(window.as_ref());
    Ok(window)
}

/// `owner` 의 페이지가 방금 연 창의 label. `window.open` 은 창의 label 을 알려 주지 않는다 — 페이지는 창을 하나씩 열고 바로 묻는다.
pub(super) fn claim<R: Runtime>(app: &AppHandle<R>, owner: &str) -> Option<String> {
    let tabs = app.state::<Tabs>();
    let mut popouts = tabs.popouts();
    let (label, popout) = popouts
        .open
        .iter_mut()
        .find(|(_, p)| p.owner == owner && !p.claimed)?;
    popout.claimed = true;
    Some(label.clone())
}

/// 페이지가 창을 열며 청한 상자(화면 좌표). WebKitGTK 는 `window.open` 의 크기 · 자리를 앱에 넘기지 않아 페이지가 따로 알린다. Wayland 는 자리를
/// 받지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Place {
    pub(super) left: f64,
    pub(super) top: f64,
    pub(super) width: f64,
    pub(super) height: f64,
}

/// 메뉴로 여는 새 창의 상자: `window`(지금 창의 왼쪽 위)에서 비껴, `area`(그 창이 있는 화면에서 메뉴 막대 · Dock 을 뺀 자리) 안에 제목 줄부터 아래
/// 끝까지 들게. `taken` 은 이미 떠 있는 새 창들의 왼쪽 위다 — 꼭 포개지지 않게 한다.
pub(super) fn aside(
    window: (f64, f64),
    area: Bounds,
    size: (f64, f64),
    taken: &[(f64, f64)],
) -> Place {
    const ASIDE: f64 = 48.;
    const STEP: f64 = 28.;
    /// 크기는 창 안쪽의 것이고 자리는 바깥의 것이다. OS 마다 다른 제목 줄이 들 만큼 비운다.
    const TITLE: f64 = 40.;
    let (x, y) = (f64::from(area.x), f64::from(area.y));
    let (across, down) = (f64::from(area.width), f64::from(area.height) - TITLE);
    let (width, height) = (size.0.min(across), size.1.min(down));
    let fit = |left: f64, top: f64| {
        (
            left.min(x + across - width).max(x),
            top.min(y + down - height).max(y),
        )
    };
    let mut at = fit(window.0 + ASIDE, window.1 + ASIDE);
    let near = |a: &(f64, f64), b: &(f64, f64)| (a.0 - b.0).abs() < 1. && (a.1 - b.1).abs() < 1.;
    while taken.iter().any(|t| near(t, &at)) {
        let next = fit(at.0 + STEP, at.1 + STEP);
        // 화면의 오른쪽 아래 끝까지 찼다.
        if near(&next, &at) {
            break;
        }
        at = next;
    }
    Place {
        left: at.0,
        top: at.1,
        width,
        height,
    }
}

/// 탭 `owner` 가 메뉴로 여는 새 창의 상자. 탭이 그 탭의 새 창 `from` 에 있으면 그 창 옆이다. 페이지에 맡기지 않는다 — macOS 의 웹뷰는 제 창이
/// 어디 있는지 모른다.
fn beside<R: Runtime>(
    app: &AppHandle<R>,
    owner: &str,
    from: Option<&str>,
    size: (f64, f64),
) -> tauri::Result<Option<Place>> {
    let tabs = app.state::<Tabs>();
    let label = match from.filter(|w| owner_of(app, w).as_deref() == Some(owner)) {
        Some(window) => Some(window.to_owned()),
        None => tabs.window_label_of(owner),
    };
    let Some(window) = label.and_then(|label| app.get_window(&label)) else {
        return Ok(None);
    };
    let corner = |window: &tauri::Window<R>| -> tauri::Result<(f64, f64)> {
        let at = window.outer_position()?.to_logical(window.scale_factor()?);
        Ok((at.x, at.y))
    };
    let Some(area) = super::work_area_of(&window)? else {
        return Ok(None);
    };
    let open: Vec<String> = tabs.popouts().open.keys().cloned().collect();
    let taken: Vec<_> = open
        .iter()
        .filter_map(|label| corner(&app.get_window(label)?).ok())
        .collect();
    Ok(Some(aside(corner(&window)?, area, size, &taken)))
}

/// 그 OS 창이 에디터 탭의 새 창이면 연 탭의 웹뷰 label. 새 창에는 제 스크립트가 없어 메뉴 · 알림은 이 웹뷰가 받는다.
pub fn owner_of<R: Runtime>(app: &AppHandle<R>, window: &str) -> Option<String> {
    let tabs = app.try_state::<Tabs>()?;
    let popouts = tabs.popouts();
    popouts.open.get(window).map(|p| p.owner.clone())
}

/// 그 탭의 새 창 하나가 앞에 있는가. 본 탭이 가려져 있어도 사람은 그 탭의 화면을 보고 있다.
pub fn is_in_front<R: Runtime>(app: &AppHandle<R>, owner: &str) -> bool {
    let Some(tabs) = app.try_state::<Tabs>() else {
        return false;
    };
    let labels = tabs.popouts().labels_of(owner);
    labels.iter().any(|label| {
        app.get_window(label)
            .is_some_and(|w| super::focus::is_front(&w))
    })
}

/// 그 탭의 새 창을 앞으로 가져온다. 사람이 다른 앱을 쓰는 중이면 아무것도 하지 않는다. 그 탭의 창이 아니면 거절한다.
pub(super) fn raise<R: Runtime>(
    app: &AppHandle<R>,
    owner: &str,
    label: &str,
) -> Result<(), String> {
    match owner_of(app, label) {
        Some(of) if of == owner => {}
        _ => return Err(format!("`{label}` is not a window of this tab")),
    }
    if super::focused_window(app).is_none() {
        return Ok(());
    }
    super::raise(app, label).map_err(|e| e.to_string())
}

/// 페이지가 닫은 창을 없앤다. 그 탭의 창이 아니면 거절한다. 이미 사라진 창이면 할 것이 없다.
pub(super) fn close<R: Runtime>(
    app: &AppHandle<R>,
    owner: &str,
    label: &str,
) -> Result<(), String> {
    {
        let tabs = app.state::<Tabs>();
        let mut popouts = tabs.popouts();
        match popouts.open.get(label) {
            None => return Ok(()),
            Some(popout) if popout.owner != owner => {
                return Err(format!("`{label}` is not a window of this tab"));
            }
            Some(_) => popouts.open.remove(label),
        };
    }
    destroy(app, vec![label.to_owned()]);
    Ok(())
}

/// 탭의 페이지가 사라졌다. 그 페이지가 그리던 창을 없앤다.
pub fn owner_gone<R: Runtime>(app: &AppHandle<R>, owner: &str) {
    let Some(tabs) = app.try_state::<Tabs>() else {
        return;
    };
    let gone: Vec<String> = {
        let mut popouts = tabs.popouts();
        let labels = popouts.labels_of(owner);
        for label in &labels {
            popouts.open.remove(label);
        }
        labels
    };
    if !gone.is_empty() {
        later(app, move |app| destroy(app, gone));
    }
}

/// OS 가 새 창을 닫으려 한다. 그 탭의 페이지에 알리고 닫기를 막는다(참). 페이지는 탭을 옮긴 뒤 `tab_window_close` 를 부른다. 알릴 페이지가 없으면
/// 거짓 — 그대로 닫힌다.
pub(super) fn closing<R: Runtime>(app: &AppHandle<R>, window: &str) -> bool {
    let tabs = app.state::<Tabs>();
    let owner = {
        let mut popouts = tabs.popouts();
        let Some(popout) = popouts.open.get_mut(window) else {
            return false;
        };
        // 이미 알렸다. 다시 눌러도 시계는 하나다.
        if std::mem::replace(&mut popout.leaving, true) {
            return true;
        }
        popout.owner.clone()
    };
    if !tabs.has(&owner) || tabs.is_dead(&owner) {
        return false;
    }
    let told = app.emit_to(
        EventTarget::webview_window(&owner),
        contract::WINDOW_CLOSING_EVENT,
        window,
    );
    if let Err(error) = told {
        tracing::warn!(%error, window, "cannot tell a tab that its window closes");
        return false;
    }
    let (app, window) = (app.clone(), window.to_owned());
    let within = tabs.leave_within();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(within).await;
        let left = app
            .try_state::<Tabs>()
            .and_then(|tabs| tabs.popouts().open.remove(&window));
        if left.is_some() {
            tracing::warn!(window, "a tab did not empty its window in time");
            later(&app, move |app| destroy(app, vec![window]));
        }
    });
    true
}

pub(super) const fn leave_within() -> Duration {
    LEAVE_WITHIN
}

/// OS 창이 사라졌다.
pub(super) fn window_gone(tabs: &Tabs, label: &str) {
    tabs.popouts().open.remove(label);
}

fn destroy<R: Runtime>(app: &AppHandle<R>, labels: Vec<String>) {
    let destroyed = on_main(app, move |app| {
        for label in labels {
            #[cfg(test)]
            super::tests::popout_destroyed(&label);
            if let Some(window) = app.get_window(&label) {
                window.destroy()?;
            }
        }
        Ok(())
    });
    warn_err(
        "closing the window of an editor tab",
        destroyed.and_then(|r| r),
    );
}

#[tauri::command]
pub async fn tab_window_beside<R: Runtime>(
    webview: Webview<R>,
    from: Option<String>,
    width: f64,
    height: f64,
) -> Result<Option<Place>, String> {
    let owner = webview.label().to_owned();
    super::commands::blocking(&webview, move |app| {
        on_main(app, move |app| {
            beside(app, &owner, from.as_deref(), (width, height))
        })
        .and_then(|place| place)
        .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn tab_window_claim<R: Runtime>(
    webview: Webview<R>,
    place: Option<Place>,
) -> Option<String> {
    let app = webview.app_handle();
    let label = claim(app, webview.label())?;
    if cfg!(target_os = "linux")
        && let Some(place) = place
        && let Some(window) = app.get_window(&label)
    {
        let size = LogicalSize::new(place.width, place.height);
        warn_err("sizing a tab window", window.set_size(size));
        let position = LogicalPosition::new(place.left, place.top);
        warn_err("placing a tab window", window.set_position(position));
    }
    Some(label)
}

#[tauri::command]
pub async fn tab_window_close<R: Runtime>(
    webview: Webview<R>,
    window: String,
) -> Result<(), String> {
    let owner = webview.label().to_owned();
    super::commands::blocking(&webview, move |app| close(app, &owner, &window)).await
}

#[tauri::command]
pub async fn tab_window_raise<R: Runtime>(
    webview: Webview<R>,
    window: String,
) -> Result<(), String> {
    let owner = webview.label().to_owned();
    super::commands::blocking(&webview, move |app| raise(app, &owner, &window)).await
}
