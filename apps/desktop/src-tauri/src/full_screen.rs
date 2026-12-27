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

/// 알림이 온 창. 다룰 때까지 붙들어 둔다 — 놓으면 그사이 생긴 다른 창이 같은 주소를 쓸 수 있다. NSWindow 는 메인 스레드에서만 놓는다.
#[cfg(target_os = "macos")]
struct Noted(std::mem::ManuallyDrop<objc2::rc::Retained<objc2::runtime::AnyObject>>);

// SAFETY: 다른 스레드를 지나가기만 한다. 쓰고 놓는 것은 메인 스레드다([`after`]).
#[cfg(target_os = "macos")]
unsafe impl Send for Noted {}

/// 받은 것을 차례대로, 지금 하는 일이 끝난 뒤에 메인 스레드에서 다룬다.
///
/// AppKit 의 알림 안에서 창을 읽으면 앱이 죽는다. 전체 화면인 창이 닫히면 AppKit 은 런타임이 창 목록을 고치는 도중에 알리고, 그때 목록을 읽으면 런타임이
/// 패닉한다(`tauri-runtime-wry` 2.12.1 의 `on_window_close`). 메인 스레드에서 부른 `run_on_main_thread` 는 미루지 않고 그 자리에서 돌므로 다른
/// 스레드를 거친다.
#[cfg(target_os = "macos")]
fn after<R: Runtime, T: Send + 'static>(
    app: &tauri::AppHandle<R>,
    run: impl Fn(&tauri::AppHandle<R>, T) + Send + Sync + 'static,
) -> impl Fn(T) + Send + Sync + 'static {
    let (tx, mut noted) = tokio::sync::mpsc::unbounded_channel::<T>();
    let (app, run) = (app.clone(), std::sync::Arc::new(run));
    tauri::async_runtime::spawn(async move {
        while let Some(note) = noted.recv().await {
            let (handle, run) = (app.clone(), std::sync::Arc::clone(&run));
            let told = app.run_on_main_thread(move || run(&handle, note));
            if let Err(error) = told {
                tracing::warn!(%error, "cannot follow a window into full screen");
            }
        }
    });
    move |note| {
        let _ = tx.send(note);
    }
}

/// 앱 setup 에서 한 번 부른다(메인 스레드).
#[cfg(target_os = "macos")]
pub fn watch<R: Runtime>(app: &tauri::AppHandle<R>) {
    use std::mem::ManuallyDrop;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};

    let Some(class) = AnyClass::get(c"NSNotificationCenter") else {
        return;
    };
    let note = after(app, |app, (window, on): (Noted, bool)| {
        // 메인 스레드다. 창은 여기서 놓는다.
        let window = ManuallyDrop::into_inner(window.0);
        let at = Retained::as_ptr(&window).cast::<std::ffi::c_void>();
        // 그사이 닫힌 창이면 없다.
        let ours = app
            .windows()
            .into_values()
            .find(|w| w.ns_window().is_ok_and(|ns| ns.cast_const() == at));
        if let Some(ours) = ours {
            changed(&ours, on);
        }
    });
    let note = std::sync::Arc::new(note);
    for (name, on) in [
        (c"NSWindowDidEnterFullScreenNotification", true),
        (c"NSWindowWillExitFullScreenNotification", false),
    ] {
        let note = std::sync::Arc::clone(&note);
        let noted = RcBlock::new(move |notification: NonNull<AnyObject>| {
            // SAFETY: AppKit 이 메인 스레드에서 살아 있는 알림으로 부른다. `object` 는 그 NSWindow 다.
            let window: Option<Retained<AnyObject>> =
                unsafe { msg_send![notification.as_ref(), object] };
            if let Some(window) = window {
                note((Noted(ManuallyDrop::new(window)), on));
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

    /// 알림을 보낸 쪽은 런타임이 창 목록을 쥐고 있을 수 있다. 그 자리에서 다루면 앱이 죽는다.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_notification_is_handled_after_its_sender_is_done() {
        let app = tauri::test::mock_app();
        let (tx, handled) = std::sync::mpsc::channel();
        let note = after(app.handle(), move |_, n: u32| {
            tx.send((n, std::thread::current().id())).unwrap();
        });
        for n in 0..20 {
            note(n);
        }
        for n in 0..20 {
            let (got, thread) = handled
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            assert_eq!(got, n);
            assert_ne!(thread, std::thread::current().id());
        }
    }

    pub fn set<R: Runtime>(window: &Window<R>, on: bool) {
        changed(window, on);
    }
}
