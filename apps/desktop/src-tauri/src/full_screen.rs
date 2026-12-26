//! macOS: 창이 전체 화면인가를 그 창의 웹뷰들에 알린다. 전체 화면에는 신호등이 없어 맨 윗줄이 그 자리를 비우지 않는다(docs/design/10-ui.md
//! 「전체 화면」).
//!
//! 들어갈 때는 다 들어간 뒤에, 나올 때는 나오기 시작할 때 알린다 — 신호등이 보이는 동안에는 늘 자리가 비어 있고, 드나들 때마다 줄이 한 번만
//! 움직인다. `Window::is_fullscreen` 은 두 때를 가르지 못해 AppKit 의 알림을 듣는다. 화면 분할(Split View)도 같은 알림을 내고, 창을 키우기만 한
//! 것은 내지 않는다(신호등이 남는다). 다른 OS 의 창은 제 타이틀바를 가져 알리지 않는다.

use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::{Emitter, Manager, Runtime, Webview, Window};

use crate::tabs::contract::FULL_SCREEN_CHANGED_EVENT;

/// 전체 화면인 창의 label. 앱 상태로 둔다.
#[derive(Default)]
pub struct FullScreen(Mutex<HashSet<String>>);

impl FullScreen {
    fn labels(&self) -> MutexGuard<'_, HashSet<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub fn is_on<R: Runtime>(window: &Window<R>) -> bool {
    window
        .try_state::<FullScreen>()
        .is_some_and(|state| state.labels().contains(window.label()))
}

/// 창이 드나들었다. 숨은 탭에도 알린다 — 나중에 보일 때 줄이 튀지 않게.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn changed<R: Runtime>(window: &Window<R>, on: bool) {
    let Some(state) = window.try_state::<FullScreen>() else {
        return;
    };
    let label = window.label();
    let moved = if on {
        state.labels().insert(label.to_owned())
    } else {
        state.labels().remove(label)
    };
    if !moved {
        return;
    }
    for webview in window.webviews() {
        tell(&webview, window);
    }
}

/// 이 웹뷰에 `window` 의 상태를 보낸다. 탭을 다른 창으로 옮긴 뒤에도 부른다.
pub fn tell<R: Runtime>(webview: &Webview<R>, window: &Window<R>) {
    let sent = webview.emit_to(webview.label(), FULL_SCREEN_CHANGED_EVENT, is_on(window));
    if let Err(error) = sent {
        tracing::warn!(%error, "cannot tell the page about full screen");
    }
}

pub fn forget<R: Runtime>(window: &Window<R>) {
    if let Some(state) = window.try_state::<FullScreen>() {
        state.labels().remove(window.label());
    }
}

/// 앱 setup 에서 한 번 부른다(메인 스레드).
#[cfg(target_os = "macos")]
pub fn watch<R: Runtime>(app: &tauri::AppHandle<R>) {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};

    let Some(class) = AnyClass::get(c"NSNotificationCenter") else {
        return;
    };
    for (name, on) in [
        (c"NSWindowDidEnterFullScreenNotification", true),
        (c"NSWindowWillExitFullScreenNotification", false),
    ] {
        let app = app.clone();
        let noted = RcBlock::new(move |notification: NonNull<AnyObject>| {
            // SAFETY: AppKit 이 메인 스레드에서 살아 있는 알림으로 부른다. `object` 는 그 NSWindow 다.
            let window: Option<Retained<AnyObject>> =
                unsafe { msg_send![notification.as_ref(), object] };
            let Some(window) = window else { return };
            let at = Retained::as_ptr(&window).cast::<std::ffi::c_void>();
            let ours = app
                .windows()
                .into_values()
                .find(|w| w.ns_window().is_ok_and(|ns| ns.cast_const() == at));
            if let Some(ours) = ours {
                changed(&ours, on);
            }
        });
        // SAFETY: 메인 스레드이고, 블록의 꼴은 `void (^)(NSNotification *)` 이다. 돌려받은 관찰자는 알림 센터가 앱이 끝날 때까지 쥔다.
        unsafe {
            let center: Retained<AnyObject> = msg_send![class, defaultCenter];
            let name = crate::tab_keys::string(name);
            let _: Retained<AnyObject> = msg_send![
                &*center,
                addObserverForName: &*name,
                object: std::ptr::null::<AnyObject>(),
                queue: std::ptr::null::<AnyObject>(),
                usingBlock: &*noted,
            ];
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn set<R: Runtime>(window: &Window<R>, on: bool) {
        changed(window, on);
    }
}
