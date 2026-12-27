//! 탭 웹뷰가 부르는 명령. 뜻은 [`contract`](super::contract) 머리 주석의 표. 부른 웹뷰의 창에만 닿는다 — 그 판정은 웹뷰가 보낸 값이 아니라
//! Tauri 가 주는 부른 웹뷰(`Webview`)의 label 로 한다.

use tauri::{AppHandle, Manager, Runtime, Theme, Webview};

use super::contract::{CloseReason, DragAt, MoveTarget, TabList, TabMarks};
use super::{MoveTo, NewTabIn, Place, Tabs, drag};
use crate::launch;
use crate::windows::{Activation, ProjectOpen};

/// 부른 탭의 창 label. 탭 줄에 없는 웹뷰(닫히는 중)면 거절한다.
fn window_of<R: Runtime>(webview: &Webview<R>) -> Result<String, String> {
    webview
        .state::<Tabs>()
        .model()
        .window_of(webview.label())
        .map(|w| w.label.clone())
        .ok_or_else(|| "this webview is not a tab".to_owned())
}

/// `tab` 이 부른 웹뷰의 창에 있는가.
fn in_my_window<R: Runtime>(webview: &Webview<R>, tab: &str) -> Result<String, String> {
    let window = window_of(webview)?;
    let mine = webview
        .state::<Tabs>()
        .model()
        .window(&window)
        .is_some_and(|w| w.entry(tab).is_some());
    if mine {
        Ok(window)
    } else {
        Err(format!("`{tab}` is not a tab of this window"))
    }
}

/// 창 · 웹뷰를 바꾸는 일은 메인 스레드를 기다린다 — 명령의 스레드 풀을 막지 않게 블로킹 스레드에서 한다.
pub(super) async fn blocking<R: Runtime, T: Send + 'static>(
    webview: &Webview<R>,
    f: impl FnOnce(&AppHandle<R>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || f(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn tabs_list<R: Runtime>(webview: Webview<R>) -> Result<TabList, String> {
    super::list(webview.app_handle(), webview.label())
        .ok_or_else(|| "this webview is not a tab".to_owned())
}

#[tauri::command]
pub async fn tabs_show<R: Runtime>(webview: Webview<R>, tab: String) -> Result<(), String> {
    in_my_window(&webview, &tab)?;
    blocking(&webview, move |app| {
        let tabs = app.state::<Tabs>();
        let _ops = tabs.ops();
        super::activate(app, &tab, false).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn tabs_close<R: Runtime>(webview: Webview<R>, tabs: Vec<String>) -> Result<(), String> {
    let window = window_of(&webview)?;
    for tab in &tabs {
        in_my_window(&webview, tab)?;
    }
    blocking(&webview, move |app| {
        super::request_close(app, &window, &tabs, CloseReason::Tab);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn tabs_reorder<R: Runtime>(
    webview: Webview<R>,
    tab: String,
    index: usize,
) -> Result<(), String> {
    let window = in_my_window(&webview, &tab)?;
    webview.state::<Tabs>().model().reorder(&tab, index);
    super::announce(webview.app_handle(), &window);
    Ok(())
}

#[tauri::command]
pub async fn tabs_new<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    let window = window_of(&webview)?;
    blocking(&webview, move |app| {
        super::open_new_tab(app, &NewTabIn::Window(window))
            .map(drop)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn tabs_new_window<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    blocking(&webview, |app| {
        super::open_new_tab(app, &NewTabIn::NewWindow)
            .map(drop)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn tabs_overview<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    blocking(&webview, |app| {
        super::open_overview(app).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn tabs_open_here<R: Runtime>(
    webview: Webview<R>,
    project_id: String,
    worktree: Option<String>,
    file: Option<String>,
    line: Option<u32>,
    col: Option<u32>,
) -> Result<(), String> {
    window_of(&webview)?;
    let place = Place::Instead {
        tab: webview.label().to_owned(),
        always_close: false,
    };
    let open = ProjectOpen {
        worktree,
        file,
        line,
        col,
        checkout: None,
    };
    blocking(&webview, move |app| {
        launch::open_project_at(app, &project_id, &open, Activation::Front, &place).map(drop)
    })
    .await
}

#[tauri::command]
pub async fn tabs_move<R: Runtime>(
    webview: Webview<R>,
    tab: String,
    window: Option<String>,
) -> Result<(), String> {
    in_my_window(&webview, &tab)?;
    let to = MoveTo::menu(window);
    blocking(&webview, move |app| super::move_tab(app, &tab, &to)).await
}

#[tauri::command]
pub async fn tabs_drag_move<R: Runtime>(
    webview: Webview<R>,
    tab: String,
    name: String,
    at: DragAt,
) -> Result<bool, String> {
    in_my_window(&webview, &tab)?;
    let page = webview.label().to_owned();
    blocking(&webview, move |app| drag::moved(app, &page, &tab, name, at)).await
}

#[tauri::command]
pub async fn tabs_drag_end<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    let page = webview.label().to_owned();
    blocking(&webview, move |app| {
        drag::ended(app, &page);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn tabs_drop<R: Runtime>(
    webview: Webview<R>,
    tab: String,
    at: DragAt,
) -> Result<bool, String> {
    in_my_window(&webview, &tab)?;
    let page = webview.label().to_owned();
    blocking(&webview, move |app| drag::dropped(app, &page, &tab, at)).await
}

#[tauri::command]
pub async fn tabs_drag_slots<R: Runtime>(
    webview: Webview<R>,
    centers: Vec<f64>,
) -> Result<(), String> {
    window_of(&webview)?;
    drag::slots(webview.app_handle(), webview.label(), centers);
    Ok(())
}

#[tauri::command]
pub async fn tabs_move_targets<R: Runtime>(webview: Webview<R>) -> Result<Vec<MoveTarget>, String> {
    let window = window_of(&webview)?;
    Ok(webview.state::<Tabs>().model().move_targets(&window))
}

#[tauri::command]
pub async fn tabs_guard_close<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    if let Some(entry) = webview.state::<Tabs>().model().entry_mut(webview.label()) {
        entry.guarded = true;
    }
    Ok(())
}

/// 돌려주는 값이 거짓이면 이미 거둔 요청이다 — 웹뷰는 묻지 않는다.
#[tauri::command]
pub async fn tabs_ack_close<R: Runtime>(webview: Webview<R>, request: u64) -> Result<bool, String> {
    window_of(&webview)?;
    let alive = webview
        .state::<Tabs>()
        .model()
        .ack(webview.label(), request);
    super::tell_front(webview.app_handle());
    Ok(alive)
}

#[tauri::command]
pub async fn tabs_rendered<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    webview.state::<Tabs>().render_ended(webview.label());
    Ok(())
}

#[tauri::command]
pub async fn tabs_set_visible<R: Runtime>(
    webview: Webview<R>,
    visible: bool,
) -> Result<(), String> {
    window_of(&webview)?;
    webview
        .state::<Tabs>()
        .model()
        .set_on_screen(webview.label(), visible);
    super::tell_front(webview.app_handle());
    Ok(())
}

#[tauri::command]
pub async fn tabs_answer_close<R: Runtime>(
    webview: Webview<R>,
    request: u64,
    close: bool,
) -> Result<(), String> {
    window_of(&webview)?;
    let tab = webview.label().to_owned();
    // 답한 페이지는 멈추지 않았다.
    if let Some(entry) = webview.state::<Tabs>().model().entry_mut(&tab) {
        entry.hung = false;
    }
    super::tell_front(webview.app_handle());
    blocking(&webview, move |app| {
        super::answer_close(app, &tab, request, close);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn tabs_set_title<R: Runtime>(webview: Webview<R>, title: String) -> Result<(), String> {
    window_of(&webview)?;
    super::set_title(webview.app_handle(), webview.label(), &title);
    Ok(())
}

#[tauri::command]
pub async fn tabs_set_marks<R: Runtime>(
    webview: Webview<R>,
    marks: TabMarks,
) -> Result<(), String> {
    window_of(&webview)?;
    super::set_marks(webview.app_handle(), webview.label(), marks);
    Ok(())
}

#[tauri::command]
pub async fn tabs_reload<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    window_of(&webview)?;
    let tab = webview.label().to_owned();
    blocking(&webview, move |app| super::reload(app, &tab)).await
}

/// 앱이 포커스를 가졌으면 부른 웹뷰를 앞으로 가져온다(언어 서버의 `window/showDocument` 의 `takeFocus`). 사람이 다른 앱을 쓰는 중이면
/// 아무것도 하지 않는다.
#[tauri::command]
pub async fn window_bring_forward<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    let label = webview.label().to_owned();
    blocking(&webview, move |app| {
        if super::focused_window(app).is_none() {
            return Ok(());
        }
        super::reveal(app, &label).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn window_full_screen<R: Runtime>(webview: Webview<R>) -> Result<bool, String> {
    Ok(crate::full_screen::is_on(&webview.window()))
}

#[tauri::command]
pub async fn window_set_theme<R: Runtime>(
    webview: Webview<R>,
    theme: Option<Theme>,
) -> Result<(), String> {
    webview.window().set_theme(theme).map_err(|e| e.to_string())
}
