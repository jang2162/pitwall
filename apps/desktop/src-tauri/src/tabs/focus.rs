//! 창이 앞에 왔을 때 보이는 탭의 웹뷰가 키보드 포커스를 갖게 한다. 주는 곳은 창 이벤트다([`on_window_event`](super::on_window_event)).
//!
//! Windows 에서는 그것만으로 되지 않는다.
//! - WebView2 는 포커스를 가진 웹뷰에 다시 주어도 잃었다가 얻은 것으로 알리고, 그것이 창이 앞에 왔다는 사건이 된다. 그때마다 다시 주면 끝나지
//!   않는다 — 가졌는지 먼저 묻는다([`is_held`]).
//! - 다른 창으로 옮긴 탭의 포커스를 런타임이 옛 창에 적는다(`tauri-runtime-wry` 2.12.1). 옮겨 간 창이 앞에 오면 포커스는 창 자신에 남고 앞에
//!   왔다는 사건도 오지 않는다 — 창이 포커스를 받으면 넘긴다([`pass_to_shown_tab`]).

use tauri::{Runtime, Webview};

/// 웹뷰가 이미 키보드 포커스를 가졌는가. 메인 스레드에서 부른다. Windows 밖에서는 늘 다시 준다.
#[cfg(not(windows))]
pub(super) fn is_held<R: Runtime>(_: &Webview<R>) -> bool {
    false
}

#[cfg(windows)]
pub(super) fn is_held<R: Runtime>(webview: &Webview<R>) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetFocus;
    use windows_sys::Win32::UI::WindowsAndMessaging::IsChild;

    let (tell, told) = std::sync::mpsc::channel();
    let asked = webview.with_webview(move |platform| {
        let mut holder = Default::default();
        // SAFETY: 메인 스레드에서 도는 살아 있는 컨트롤러다. 창 핸들은 견주기만 한다.
        let inside = unsafe {
            platform.controller().ParentWindow(&mut holder).is_ok() && {
                let focused = GetFocus();
                !focused.is_null() && IsChild(holder.0, focused) != 0
            }
        };
        let _ = tell.send(inside);
    });
    // 메인 스레드에서는 바로 돈다.
    asked.is_ok() && told.try_recv().unwrap_or(false)
}

/// 창 자신이 키보드 포커스를 받을 때마다 보이는 탭에 넘긴다. 웹뷰가 받으면 창에는 이 메시지가 오지 않으므로 되풀이되지 않는다. 메인 스레드에서
/// 창을 만든 뒤 한 번 부른다.
#[cfg(windows)]
pub(super) fn pass_to_shown_tab<R: Runtime>(window: &tauri::Window<R>) {
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;

    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0,
        Err(error) => return super::warn_err("watching the focus of a window", Err(error)),
    };
    let data = Box::into_raw(Box::new(window.clone())) as usize;
    // SAFETY: 이 스레드가 만든 살아 있는 창이다. `data` 는 창이 사라질 때 `watch` 가 거둔다.
    if unsafe { SetWindowSubclass(hwnd, Some(watch::<R>), WATCH_ID, data) } == 0 {
        // SAFETY: 걸지 못했으니 아무도 쥐지 않았다.
        drop(unsafe { Box::from_raw(data as *mut tauri::Window<R>) });
        tracing::warn!("cannot watch the focus of a window");
    }
}

#[cfg(windows)]
const WATCH_ID: usize = 0x7077_666f;

#[cfg(windows)]
unsafe extern "system" fn watch<R: Runtime>(
    hwnd: windows_sys::Win32::Foundation::HWND,
    message: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
    id: usize,
    data: usize,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{WM_NCDESTROY, WM_SETFOCUS};

    let window = data as *mut tauri::Window<R>;
    match message {
        WM_SETFOCUS => {
            // SAFETY: `WM_NCDESTROY` 전이라 살아 있다.
            give_later(unsafe { &*window });
        }
        WM_NCDESTROY => {
            // SAFETY: 창의 마지막 메시지다. 뗀 뒤에는 `data` 를 아무도 쓰지 않는다.
            unsafe {
                RemoveWindowSubclass(hwnd, Some(watch::<R>), id);
                drop(Box::from_raw(window));
            }
        }
        _ => {}
    }
    // SAFETY: 받은 메시지를 그대로 넘긴다.
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

/// 메시지는 런타임이 창 목록을 쥔 채 창을 앞으로 가져오는 동안에도 온다 — 그 자리에서 웹뷰를 부르지 않는다.
#[cfg(windows)]
fn give_later<R: Runtime>(window: &tauri::Window<R>) {
    use tauri::Manager;

    let label = window.label().to_owned();
    super::later(window.app_handle(), move |app| {
        let given = super::on_main(app, move |app| {
            let shown = app.state::<super::Tabs>().active_in(&label);
            match shown.and_then(|id| app.get_webview(&id)) {
                Some(webview) if !is_held(&webview) => webview.set_focus(),
                _ => Ok(()),
            }
        });
        super::warn_err("passing the focus to the shown tab", given.and_then(|r| r));
    });
}
