//! 네이티브 메뉴. 키맵 액션에 해당하는 항목은 id 가 액션 id 이고, 단축키(accelerator)는 웹뷰의 키맵 엔진이 병합한 결과를
//! `keymap_sync_menu` 로 받아 바꾼다(docs/design/10-ui.md 「키맵 엔진 설계 (`packages/keymap`)」 의 「네이티브 메뉴 동기화」). 병합은 웹뷰
//! (`packages/keymap`)에만 있다 — 메뉴는 결과만 받는다. 키맵 파일이 바뀌면 웹뷰가 Host 범위 `config.changed` 로 알고
//! 다시 보내므로 메뉴도 재시작 없이 바뀐다.
//!
//! 메뉴 항목을 고르면(단축키로 고른 것 포함): 키맵 액션은 포커스된 창에 [`MENU_ACTION_EVENT`] 로 액션 id 를 보내
//! 웹뷰가 실행한다(`src/keymap/native.ts`). 설정 창처럼 네이티브가 할 수 있는 것도 포커스된 창이 있으면 웹뷰로 보낸다 —
//! 웹뷰가 「키로 방금 실행한 액션이 같은 눌림의 accelerator 로 또 온 것」을 버리는 가드(`src/keymap/keymap-provider.tsx`
//! 의 `MENU_DUPLICATE_MS`)를 같이 타게. 포커스된 창이 없을 때(macOS 에서 창을 모두 닫음)만 여기서 직접 한다.
//!
//! 탭을 바꾸거나 여는 것([`NEXT_TAB`] · [`PREVIOUS_TAB`] · [`NEW_TAB`])은 웹뷰로 보내지 않고 여기서 한다([`run_tab_action`]). 웹뷰로 보내면
//! 빠르게 두 번 누른 둘째가 아직 바뀌지 않은 탭에 가서 같은 탭을 또 고르고, 멈춘 탭 · 죽은 탭에서는 다른 탭으로 갈 길이 없다. 페이지가 받은
//! 다음 · 이전 탭의 단축키도 [`menu_step_tab`] 으로 여기를 지난다. 「프로젝트 탭
//! 닫기」([`CLOSE_TAB`])는 웹뷰로 보낸다 — 팝업이 열린 동안 돌지 않는 규칙이 웹뷰에 있다. 죽은 탭의 오류 페이지만 여기서 닫는다. 에디터 탭의 새 창이
//! 앞이면 그 창을 그리는 탭을 닫는다. 닫을 탭이 없는 창(설정 · 단일 파일 창)이 앞이거나 창이 없으면 흐리다.
//!
//! 「탭을 새 창으로 옮기기」([`MOVE_TO_NEW_WINDOW`]) · 「탭을 다른 창으로 옮기기 ▸」([`MOVE_TO`])도 여기서 한다 — 멈춘 탭 · 죽은 탭도 옮긴다. 켜고 끔과
//! 하위 메뉴의 창 목록은 앞에 있는 창과 탭 목록이 바뀔 때마다 [`refresh_moves`] 가 다시 만든다.
//!
//! 메뉴 문자열은 UI 언어(`crates/pw-i18n`, `extensions/i18n-default/i18n/*/menu.ftl`)로 만든다. 언어가 바뀌면
//! [`relabel`] 이 항목의 글자만 바꾼다(`src/i18n.rs`) — 메뉴를 다시 만들지 않으므로 동기화한 단축키가 남는다.
//!
//! 「닫기」(⌘W)는 OS 기본 항목(`PredefinedMenuItem::close_window`, macOS `performClose:`)이 아니라 키맵 액션 `window.close`
//! 다. OS 기본 항목은 웹뷰를 거치지 않아 같은 ⌘W 가 웹뷰의 탭 닫기와 창 닫기를 함께 일으킬 수 있었다. 이제 키와 메뉴가 한
//! 액션으로 모여 가드가 뒤의 것을 버리고, 「탭이 있으면 탭, 없으면 창」은 웹뷰가 정한다(`src/editor/editor-actions.ts`).
//! 포커스된 창이 없으면 닫을 것이 없다.
//!
//! 「저장」(⌘S)도 같은 식으로 키맵 액션 `editor.save` 다(`src/editor/editor-actions.ts`). 두 번 와도 둘째는 저장할 것이 없거나
//! 첫 저장 뒤에 줄을 선다.
//!
//! 「종료」(⌘Q)는 OS 기본 항목(`PredefinedMenuItem::quit`, macOS `terminate:`)이 아니라 [`QUIT`] 다. OS 기본 항목은 창의 닫기 요청을
//! 거치지 않고 앱을 끝내 미저장 편집을 묻지 못한다. [`QUIT`] 은 모든 창에 닫기를 요청하고([`tabs::quit`] — 닫기 단추와 같은 길),
//! 탭 창은 탭마다 차례로, 단일 파일 창은 그 창이 웹뷰에서 묻는다(`src/keymap/native.ts` 의 `guardClose`). 마지막 창이 없어지면 Tauri 가
//! 앱을 끝낸다. 한 탭에서 [취소] 하면 그 창이 남아 앱도 남는다 — 그 전에 닫힌 탭 · 창은 닫힌 채다. 업데이트를 설치하기 위한 다시 시작도 이 길로
//! 창을 닫는다(`update.rs`). Dock 메뉴 · 로그아웃의 종료(macOS `terminate:`)는 여전히 묻지 않는다 — tao 가
//! `applicationShouldTerminate:` 를 구현하지 않는다(docs/design/12-m1-plan.md 「M1 에서 하지 않는 것」).
//!
//! Win/Linux 의 Edit 메뉴 「실행 취소」 · 「실행 복귀」 도 OS 기본 항목이 아니라 키맵 액션 `editor.undo` · `editor.redo` 다. muda 의 기본
//! 항목은 키맵이 단축키를 바꿀 수 없고(redo 는 Ctrl+Y 로 고정), Windows 에서 고르면 그 키를 `SendInput` 으로 다시 보낸다 — 기본
//! 키맵의 Ctrl+Y 는 줄 삭제(`editor.deleteLine`)라 「실행 복귀」 를 고르면 줄이 지워졌다. 키맵 액션 항목은 키를 흉내 내지 않고 액션을
//! 부르고, 단축키 표시는 키맵에서 온다(Ctrl+Z · Ctrl+Shift+Z). macOS 는 OS 기본 항목(`undo:` · `redo:`)을 둔다 — 웰컴 · 설정 창의 입력
//! 칸이 응답자 체인으로 받고, 에디터는 그것을 `beforeinput` 으로 받는다(`src/editor/extensions/editing.ts`).
//!
//! ⚠ 메뉴에 넣는 액션은 두 번 실행돼도 결과가 같아야 한다(열기 · 보이기). 가드는 짧은 시간 창만 본다. 토글 액션을 메뉴에
//! 넣으려면 그 전에 키 경로와 메뉴 경로가 한 번만 오는지 플랫폼마다 실측하거나 더 단단한 중복 실행 가드를 둔다. Win/Linux 의
//! undo · redo 가 이 규칙의 예외다 — 키와 메뉴가 같은 액션이라 가드가 같은 눌림의 둘째를 버리지만, 한 번만 도는지 실기 확인이 남았다
//! (docs/design/10-ui.md 「키맵 엔진 설계 (`packages/keymap`)」 의 「네이티브 메뉴 동기화」). 탭의 액션도 예외다 — macOS 는 재었고(페이지가
//! 처리한 키는 메뉴로 오지 않는다), 다른 OS 에서는 메뉴에 단축키를 걸지 않는다([`shows_key`]).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use pw_i18n::{FluentArgs, I18n, Localizer};
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};

use crate::tabs::contract::MoveTarget;
use crate::tabs::{self, NewTabIn, Tabs};
use crate::{diag, launch, update, windows};

const COPY_DIAGNOSTICS: &str = "copy-diagnostics";
/// 「업데이트 확인…」(src/update.rs). 웹뷰 액션이 아니라 여기서 직접 한다 — 창이 없어도 동작한다.
const CHECK_UPDATES: &str = "check-updates";
const CHECK_UPDATES_LABEL: &str = "menu-check-updates";
/// 「종료」. 웹뷰 액션이 아니라 여기서 모든 창에 닫기를 요청한다(머리 주석).
const QUIT: &str = "app-quit";
/// 키맵 액션 id 를 그대로 메뉴 id 로 쓰는 항목.
const SETTINGS_ACTION: &str = "settings.open";
const FIND_ACTION: &str = "action.find";
const SEARCH_ACTION: &str = "search.everywhere";
const WINDOW_CLOSE_ACTION: &str = "window.close";
const SAVE_ACTION: &str = "editor.save";
/// 프로젝트 탭의 액션. 웹뷰의 같은 액션은 `src/tabs/tab-actions.ts`(액션 찾기 · 탭 줄 · Win/Linux 의 단축키).
const NEW_TAB: &str = "tabs.new";
const CLOSE_TAB: &str = "tabs.close";
const NEXT_TAB: &str = "tabs.next";
const PREVIOUS_TAB: &str = "tabs.previous";
const MOVE_TO_NEW_WINDOW: &str = "tabs.moveToNewWindow";
/// 「탭을 다른 창으로 옮기기」 의 창 항목 id 의 앞부분. 뒤는 받을 창의 label 이다.
const MOVE_TO: &str = "move-tab-to:";
/// 「새 창」. 키맵 액션이 아니다.
const NEW_WINDOW: &str = "new-window";
/// Win/Linux Edit 메뉴의 「실행 취소」 · 「실행 복귀」(머리 주석).
#[cfg(not(target_os = "macos"))]
const UNDO_ACTION: &str = "editor.undo";
#[cfg(not(target_os = "macos"))]
const REDO_ACTION: &str = "editor.redo";
/// 「Shell 명령 설치」(F2-1). macOS 앱 메뉴에만 있다.
#[cfg(target_os = "macos")]
const CLI_INSTALL_ACTION: &str = "cli.install";

/// 편집 메뉴 「커서」 의 액션과 메시지 id(액션 검색과 같은 글 — `project.ftl`). `None` 은 구분선. 웹뷰의 같은 액션은
/// `src/editor/multi-cursor-actions.ts`. 두 번 돌면 결과가 달라지지만(커서가 둘 늘어난다) 단축키를 걸지 않아([`shows_key`]) 메뉴에서
/// 고른 한 번만 온다.
const CARET_ITEMS: [Option<(&str, &str)>; 14] = [
    Some((
        "editor.selectNextOccurrence",
        "action-editor-select-next-occurrence",
    )),
    Some(("editor.skipOccurrence", "action-editor-skip-occurrence")),
    Some(("editor.unskipOccurrence", "action-editor-unskip-occurrence")),
    Some((
        "editor.unselectOccurrence",
        "action-editor-unselect-occurrence",
    )),
    Some((
        "editor.selectAllOccurrences",
        "action-editor-select-all-occurrences",
    )),
    None,
    Some(("editor.addCursorAbove", "action-editor-add-cursor-above")),
    Some(("editor.addCursorBelow", "action-editor-add-cursor-below")),
    Some((
        "editor.addCursorsToLineEnds",
        "action-editor-add-cursors-to-line-ends",
    )),
    None,
    Some(("editor.nextCursor", "action-editor-next-cursor")),
    Some(("editor.previousCursor", "action-editor-previous-cursor")),
    Some((
        "editor.toggleColumnMode",
        "action-editor-toggle-column-mode",
    )),
    Some(("editor.singleCursor", "action-editor-single-cursor")),
];

/// 메뉴에서 고른 웹뷰 액션을 포커스된 창에 보내는 이벤트. `src/keymap/native.ts` 의 `MENU_ACTION_EVENT`.
pub const MENU_ACTION_EVENT: &str = "keymap://run-action";

fn caret_label(action: &str) -> Option<&'static str> {
    CARET_ITEMS
        .iter()
        .flatten()
        .find(|(id, _)| *id == action)
        .map(|(_, label)| *label)
}

/// 키맵 액션 메뉴 항목의 메시지 id.
fn action_label(action: &str) -> Option<&'static str> {
    Some(match action {
        SETTINGS_ACTION => "menu-settings",
        FIND_ACTION => "menu-find-action",
        SEARCH_ACTION => "menu-search-everywhere",
        WINDOW_CLOSE_ACTION => "menu-close",
        SAVE_ACTION => "menu-save",
        NEW_TAB => "menu-new-tab",
        CLOSE_TAB => "menu-close-project-tab",
        NEXT_TAB => "menu-next-project-tab",
        PREVIOUS_TAB => "menu-previous-project-tab",
        MOVE_TO_NEW_WINDOW => "menu-move-tab-to-new-window",
        #[cfg(not(target_os = "macos"))]
        UNDO_ACTION => "menu-undo",
        #[cfg(not(target_os = "macos"))]
        REDO_ACTION => "menu-redo",
        #[cfg(target_os = "macos")]
        CLI_INSTALL_ACTION => "menu-install-shell-command",
        _ => return caret_label(action),
    })
}

/// 이 항목에 단축키를 거는가. macOS 의 ⌘` 는 메뉴에 걸지 않으면 OS 의 창 돌리기가 가져간다. 페이지가 처리한 키는 메뉴로 오지 않으므로
/// (`tab_keys.rs`) 한 눌림이 두 번 돌지 않는다. 다른 OS 는 그 차례를 재지 않았고, 탭이 바뀐 뒤 온 둘째는 웹뷰의 가드(웹뷰마다 따로다)가
/// 거르지 못한다 — 메뉴에 걸지 않고 웹뷰만 받는다. 커서의 키는 에디터의 글자 영역에서만 도는데 메뉴의 키는 자리를 가리지 못한다 — 걸면
/// 파일 트리에서 누른 ⌃G 가 보이지 않는 커서를 더한다.
fn shows_key(id: &str) -> bool {
    caret_label(id).is_none()
        && (cfg!(target_os = "macos")
            || !matches!(
                id,
                NEW_TAB | CLOSE_TAB | NEXT_TAB | PREVIOUS_TAB | MOVE_TO_NEW_WINDOW
            ))
}

/// 단축키를 누르고 있어 되풀이된 메뉴 이벤트를 버리는 항목인가: 키맵 액션과 「종료」. 키맵 엔진이 반복 keydown 을 다루는 것과 같다 — 반복을
/// 허락하는 액션(`Action.repeat`)은 메뉴에 없다. 보통은 엔진이 반복을 가져가 메뉴까지 오지 않지만, 키맵이 없는 페이지(뜨는 중인 탭 · 죽은
/// 탭의 오류 페이지)와 포커스가 웹뷰 밖일 때는 메뉴로 온다 — ⌘W 를 누르고 있으면 탭이 이어서 닫힌다. OS 기본 항목은 여기를 지나지 않는다.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn ignores_repeat(id: &str) -> bool {
    id == QUIT || action_label(id).is_some()
}

/// 메뉴 문자열. `$app` 은 앱 이름이다.
fn label<R: Runtime>(app: &AppHandle<R>, l: &Localizer, id: &str) -> String {
    let mut args = FluentArgs::new();
    args.set("app", app.package_info().name.clone());
    // 새 버전을 찾아 두었으면 「업데이트 확인…」 대신 그 버전을 보인다.
    if id == CHECK_UPDATES_LABEL
        && let Some(version) = update::available()
    {
        args.set("version", version);
        return l.format("menu-update-available", Some(&args));
    }
    l.format(id, Some(&args))
}

/// 키맵 액션이 아닌 메뉴 항목 · 하위 메뉴와 그 메시지 id. 언어가 바뀌면 [`relabel`] 이 글자를 바꾼다.
enum Labeled<R: Runtime> {
    Submenu(Submenu<R>),
    Item(MenuItem<R>),
    Predefined(PredefinedMenuItem<R>),
}

impl<R: Runtime> Labeled<R> {
    fn set_text(&self, text: &str) -> tauri::Result<()> {
        match self {
            Labeled::Submenu(m) => m.set_text(text),
            Labeled::Item(i) => i.set_text(text),
            Labeled::Predefined(i) => i.set_text(text),
        }
    }
}

pub struct MenuLabels<R: Runtime> {
    entries: Vec<(Labeled<R>, &'static str)>,
}

/// 메뉴의 글자를 `l` 의 언어로 바꾼다. 한 항목이 실패해도 나머지는 바꾼다. 단위 시험이 없다 — muda 는 macOS 에서 메뉴 항목을
/// 메인 스레드에서만 만들게 해 시험 스레드에서 패닉한다([`keymap_sync_menu`] 와 같다). 앱에서 언어를 바꿔 확인한다.
pub fn relabel<R: Runtime>(app: &AppHandle<R>, l: &Localizer) -> Result<(), String> {
    let mut errors = Vec::new();
    if let Some(labels) = app.try_state::<MenuLabels<R>>() {
        for (entry, id) in &labels.entries {
            if let Err(e) = entry.set_text(&label(app, l, id)) {
                errors.push(format!("{id}: {e}"));
            }
        }
    }
    if let Some(items) = app.try_state::<KeymapMenuItems<R>>() {
        let entries = items.entries.lock().unwrap_or_else(PoisonError::into_inner);
        for (_, item) in entries.iter() {
            let Some(id) = action_label(item.id().as_ref()) else {
                continue;
            };
            if let Err(e) = item.set_text(label(app, l, id)) {
                errors.push(format!("{id}: {e}"));
            }
        }
    }
    // 창 목록의 「새 탭」 도 UI 언어다.
    refresh_moves(app);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// 「탭을 다른 창으로 옮기기」 의 하위 메뉴와, 메뉴에 지금 반영한 것. 잠금을 쥔 채 메인 스레드를 기다리므로(메뉴 항목은 메인 스레드에서만
/// 바꾼다) 메인 스레드에서 잡지 않는다 — [`KeymapMenuItems`] 도 같다.
struct MoveMenu<R: Runtime> {
    submenu: Submenu<R>,
    applied: Latest<Option<Moves>>,
}

/// 마지막 상태만 남기면 되는 일의 차례. 도는 것 하나와 그 뒤에 기다리는 것 하나까지만 둔다. 부를 때마다 스레드에서 기다리게 하면 창의 포커스
/// 사건이 몰릴 때(Windows) 블로킹 스레드가 다 차서 파일 읽기까지 멈춘다.
struct Latest<T> {
    waiting: AtomicBool,
    value: Mutex<T>,
}

impl<T> Latest<T> {
    const fn new(value: T) -> Self {
        Self {
            waiting: AtomicBool::new(false),
            value: Mutex::new(value),
        }
    }

    /// 일을 하나 띄워야 하는가. 아니면 기다리는 것이 지금의 상태까지 본다.
    fn ask(&self) -> bool {
        !self.waiting.swap(true, Ordering::AcqRel)
    }

    /// 띄운 일의 차례. 상태는 이 뒤에 읽는다.
    fn turn(&self) -> MutexGuard<'_, T> {
        let value = self.value.lock().unwrap_or_else(PoisonError::into_inner);
        self.waiting.store(false, Ordering::Release);
        value
    }
}

/// 앞에 있는 창에 따라 켜고 끄는 항목들의 상태.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Moves {
    /// 「프로젝트 탭 닫기」 가 켜졌는가.
    close: bool,
    /// 「새 창으로」 가 켜졌는가.
    to_new_window: bool,
    /// 받을 창의 (label, 보일 글).
    windows: Vec<(String, String)>,
}

/// 옮기기 항목들과 「프로젝트 탭 닫기」 를 지금의 창 · 탭에 맞춘다. 어느 스레드에서 불러도 되고 기다리지 않는다. 시험 앱에는 메뉴가 없다.
pub fn refresh_moves<R: Runtime>(app: &AppHandle<R>) {
    if !app
        .try_state::<MoveMenu<R>>()
        .is_some_and(|menu| menu.applied.ask())
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let menu = app.state::<MoveMenu<R>>();
        // 잠금 안에서 읽는다 — 겹쳐 불리면 나중에 읽은 것이 남는다.
        let mut applied = menu.applied.turn();
        let focused = tabs::focused_window(&app);
        let (to_new_window, targets) = app.state::<Tabs>().moves_from(focused.as_deref());
        let l = app.state::<std::sync::Arc<I18n>>().localizer();
        let new_tab = label(&app, &l, "menu-new-tab");
        let now = Moves {
            close: tab_closed_from(&app, focused.as_deref()).is_some(),
            to_new_window,
            windows: targets
                .iter()
                .map(|t| (t.window.clone(), window_text(t, &new_tab)))
                .collect(),
        };
        if applied.as_ref() == Some(&now) {
            return;
        }
        match apply_moves(&app, &menu.submenu, &now) {
            Ok(()) => *applied = Some(now),
            Err(error) => {
                *applied = None;
                tracing::warn!(%error, "cannot update the tab moving menu items");
            }
        }
    });
}

/// 하위 메뉴에 보일 창의 이름. 네이티브 메뉴는 `&` 를 단축 글자 표시로 읽어 지우므로 겹쳐 쓴다.
fn window_text(target: &MoveTarget, new_tab: &str) -> String {
    let name = target.title.as_deref().unwrap_or(new_tab);
    let text = match &target.tail {
        Some(tail) => format!("{name} — {tail}"),
        None => name.to_owned(),
    };
    text.replace('&', "&&")
}

fn apply_moves<R: Runtime>(
    app: &AppHandle<R>,
    submenu: &Submenu<R>,
    moves: &Moves,
) -> tauri::Result<()> {
    if let Some(items) = app.try_state::<KeymapMenuItems<R>>() {
        let entries = items.entries.lock().unwrap_or_else(PoisonError::into_inner);
        for (_, item) in entries.iter() {
            match item.id().as_ref() {
                MOVE_TO_NEW_WINDOW => item.set_enabled(moves.to_new_window)?,
                CLOSE_TAB => item.set_enabled(moves.close)?,
                _ => {}
            }
        }
    }
    while submenu.remove_at(0)?.is_some() {}
    for (window, text) in &moves.windows {
        let id = format!("{MOVE_TO}{window}");
        submenu.append(&MenuItem::with_id(app, id, text, true, None::<&str>)?)?;
    }
    submenu.set_enabled(!moves.windows.is_empty())
}

/// 업데이트 항목의 글자만 다시 만든다(`update.rs` 가 새 버전을 찾거나 없음을 안 뒤).
pub fn relabel_update<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let (Some(labels), Some(i18n)) = (
        app.try_state::<MenuLabels<R>>(),
        app.try_state::<std::sync::Arc<I18n>>(),
    ) else {
        return Ok(());
    };
    let text = label(app, &i18n.localizer(), CHECK_UPDATES_LABEL);
    labels
        .entries
        .iter()
        .filter(|(_, id)| *id == CHECK_UPDATES_LABEL)
        .try_for_each(|(entry, _)| entry.set_text(&text))
        .map_err(|e| e.to_string())
}

/// 키맵이 단축키를 정하는 메뉴 항목과 그 항목이 든 하위 메뉴. `keymap_sync_menu` 가 이것만 바꾼다 — 메뉴에 없는 액션은
/// 메뉴에 넣지 않는다.
pub struct KeymapMenuItems<R: Runtime> {
    entries: Mutex<Vec<(Submenu<R>, MenuItem<R>)>>,
}

impl<R: Runtime> KeymapMenuItems<R> {
    /// 받은 accelerator 로 메뉴 항목을 바꾼다. 받은 맵에 없는 항목은 그대로 둔다. `None` 이면 단축키 표시를 지운다.
    /// 반환값은 바꾼 항목의 id. 한 항목이 실패해도 나머지는 바꾼다.
    ///
    /// 항목의 단축키를 고치지 않고 **같은 자리에 새 항목을 만들어 바꿔 끼운다.** muda 0.20 의 macOS `set_accelerator(None)`
    /// 은 아무것도 하지 않아 단축키를 지울 수 없다(unbind 한 키가 메뉴에 남았다). 새 항목에는 `set_accelerator` 로 키를
    /// 건다 — `MenuItem::with_id` 는 읽지 못한 accelerator 를 오류 없이 버리므로 여기서 실패를 받는다.
    pub fn apply(
        &self,
        accelerators: &HashMap<String, Option<String>>,
    ) -> Result<Vec<String>, String> {
        let mut entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        let mut applied = Vec::new();
        let mut errors = Vec::new();
        for (parent, item) in entries.iter_mut() {
            let id = item.id().as_ref().to_owned();
            let Some(accelerator) = accelerators.get(&id).filter(|_| shows_key(&id)) else {
                continue;
            };
            match replace(parent, item, accelerator.as_deref()) {
                Ok(fresh) => {
                    *item = fresh;
                    applied.push(id);
                }
                Err(e) => errors.push(format!("{id}: {e}")),
            }
        }
        if errors.is_empty() {
            Ok(applied)
        } else {
            Err(errors.join("; "))
        }
    }
}

fn replace<R: Runtime>(
    parent: &Submenu<R>,
    item: &MenuItem<R>,
    accelerator: Option<&str>,
) -> tauri::Result<MenuItem<R>> {
    let fresh = MenuItem::with_id(
        item.app_handle(),
        item.id().clone(),
        item.text()?,
        item.is_enabled()?,
        None::<&str>,
    )?;
    if accelerator.is_some() {
        fresh.set_accelerator(accelerator)?;
    }
    let position = parent
        .items()?
        .iter()
        .position(|i| i.id() == item.id())
        .unwrap_or(0);
    parent.remove(item)?;
    parent.insert(&fresh, position)?;
    Ok(fresh)
}

/// 웹뷰의 키맵 엔진이 병합한 단축키(액션 id → muda accelerator 또는 `null`)를 메뉴에 건다.
/// 창마다 같은 값을 보내므로 여러 번 불려도 결과는 같다. 여기 단축키를 거는 액션은 두 번 실행돼도 결과가 같아야 한다(머리 주석).
/// 단위 시험이 없다 — muda 는 macOS 에서 메뉴 항목을 메인 스레드에서만 만들게 해 시험 스레드에서 패닉한다. 앱을 띄워
/// keymap.toml 을 고치고 메뉴의 단축키 표시가 바뀌는지로 확인한다.
#[tauri::command]
pub async fn keymap_sync_menu<R: Runtime>(
    app: AppHandle<R>,
    accelerators: HashMap<String, Option<String>>,
) -> Result<(), String> {
    app.state::<KeymapMenuItems<R>>()
        .apply(&accelerators)
        .map(drop)
}

// 처음 단축키는 기본 키맵(extensions/keymap-default/keymaps/default.toml)과 같게 둔다. 웹뷰가 뜨면 병합 결과로 덮는다.
// 글자는 지금 UI 언어로 만든다(`I18n` 은 앱 상태로 먼저 등록돼 있다, main.rs).
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let l = app.state::<std::sync::Arc<I18n>>().localizer();
    let t = |id: &str| label(app, &l, id);
    let mut labels: Vec<(Labeled<R>, &'static str)> = Vec::new();
    // 하위 메뉴 · 항목을 만들며 메시지 id 를 함께 남긴다.
    let mut item = |id: &'static str, kind: Labeled<R>| labels.push((kind, id));

    #[cfg(target_os = "macos")]
    let settings_key = "Cmd+Comma";
    #[cfg(not(target_os = "macos"))]
    let settings_key = "Ctrl+Alt+KeyS";
    let settings = MenuItem::with_id(
        app,
        SETTINGS_ACTION,
        t("menu-settings"),
        true,
        Some(settings_key),
    )?;
    let find_action = MenuItem::with_id(
        app,
        FIND_ACTION,
        t("menu-find-action"),
        true,
        Some("CmdOrCtrl+Shift+KeyA"),
    )?;
    // 단축키(⇧⇧)는 메뉴 가속키로 적을 수 없다.
    let search = MenuItem::with_id(
        app,
        SEARCH_ACTION,
        t("menu-search-everywhere"),
        true,
        None::<&str>,
    )?;
    let tab_item = |id: &str, key: &str| {
        MenuItem::with_id(
            app,
            id,
            t(action_label(id).expect("a tab action has a label")),
            true,
            shows_key(id).then_some(key),
        )
    };
    let new_tab = tab_item(NEW_TAB, "Cmd+Shift+KeyT")?;
    let close_tab = tab_item(CLOSE_TAB, "Cmd+Shift+KeyW")?;
    let next_tab = tab_item(NEXT_TAB, "Cmd+Backquote")?;
    let previous_tab = tab_item(PREVIOUS_TAB, "Cmd+Shift+Backquote")?;
    // 켜고 끄는 것은 `refresh_moves` 다.
    let move_to_new_window = MenuItem::with_id(
        app,
        MOVE_TO_NEW_WINDOW,
        t("menu-move-tab-to-new-window"),
        false,
        None::<&str>,
    )?;
    let move_to_window = Submenu::new(app, t("menu-move-tab-to-window"), false)?;
    item(
        "menu-move-tab-to-window",
        Labeled::Submenu(move_to_window.clone()),
    );
    let new_window = MenuItem::with_id(app, NEW_WINDOW, t("menu-new-window"), true, None::<&str>)?;
    item("menu-new-window", Labeled::Item(new_window.clone()));
    let check_updates = MenuItem::with_id(
        app,
        CHECK_UPDATES,
        t(CHECK_UPDATES_LABEL),
        true,
        None::<&str>,
    )?;
    item(CHECK_UPDATES_LABEL, Labeled::Item(check_updates.clone()));
    #[cfg(target_os = "macos")]
    let cli_install = MenuItem::with_id(
        app,
        CLI_INSTALL_ACTION,
        t("menu-install-shell-command"),
        true,
        None::<&str>,
    )?;
    #[cfg(target_os = "macos")]
    let close_key = Some("Cmd+KeyW");
    // Win/Linux 의 창 닫기는 OS 의 Alt+F4 다. 메뉴에 키를 걸면 웹뷰의 Alt+F4 keydown 과 OS 닫기가 겹친다.
    #[cfg(not(target_os = "macos"))]
    let close_key = None::<&str>;
    let close = MenuItem::with_id(app, WINDOW_CLOSE_ACTION, t("menu-close"), true, close_key)?;
    let save = MenuItem::with_id(
        app,
        SAVE_ACTION,
        t("menu-save"),
        true,
        Some("CmdOrCtrl+KeyS"),
    )?;
    #[cfg(target_os = "macos")]
    let quit_key = Some("Cmd+KeyQ");
    #[cfg(not(target_os = "macos"))]
    let quit_key = None::<&str>;
    let quit_item = MenuItem::with_id(app, QUIT, t("menu-quit"), true, quit_key)?;
    item("menu-quit", Labeled::Item(quit_item.clone()));
    let predefined = |id: &'static str, made: PredefinedMenuItem<R>| (id, made);
    #[cfg(target_os = "macos")]
    let app_items = [
        predefined(
            "menu-about",
            PredefinedMenuItem::about(app, Some(&t("menu-about")), None)?,
        ),
        predefined(
            "menu-services",
            PredefinedMenuItem::services(app, Some(&t("menu-services")))?,
        ),
        predefined(
            "menu-hide",
            PredefinedMenuItem::hide(app, Some(&t("menu-hide")))?,
        ),
        predefined(
            "menu-hide-others",
            PredefinedMenuItem::hide_others(app, Some(&t("menu-hide-others")))?,
        ),
        predefined(
            "menu-show-all",
            PredefinedMenuItem::show_all(app, Some(&t("menu-show-all")))?,
        ),
    ];

    #[cfg(target_os = "macos")]
    let app_menu = {
        let [about, services, hide, hide_others, show_all] = &app_items;
        Submenu::with_items(
            app,
            t("menu-app"),
            true,
            &[
                &about.1,
                &check_updates,
                &PredefinedMenuItem::separator(app)?,
                &settings,
                &cli_install,
                &PredefinedMenuItem::separator(app)?,
                &services.1,
                &PredefinedMenuItem::separator(app)?,
                &hide.1,
                &hide_others.1,
                &show_all.1,
                &PredefinedMenuItem::separator(app)?,
                &quit_item,
            ],
        )?
    };

    #[cfg(target_os = "macos")]
    let file_menu = Submenu::with_items(
        app,
        t("menu-file"),
        true,
        &[
            &new_tab,
            &new_window,
            &PredefinedMenuItem::separator(app)?,
            &save,
            &close_tab,
            &close,
        ],
    )?;
    // macOS 가 아니면 앱 메뉴가 없으므로 설정을 File 에 둔다.
    #[cfg(not(target_os = "macos"))]
    let file_menu = Submenu::with_items(
        app,
        t("menu-file"),
        true,
        &[
            &new_tab,
            &new_window,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &save,
            &close_tab,
            &close,
            &quit_item,
        ],
    )?;

    // macOS 에서 복사·붙여넣기 단축키는 Edit 메뉴 항목이 있어야 웹뷰에 전달된다.
    #[cfg(target_os = "macos")]
    let history_items = [
        predefined(
            "menu-undo",
            PredefinedMenuItem::undo(app, Some(&t("menu-undo")))?,
        ),
        predefined(
            "menu-redo",
            PredefinedMenuItem::redo(app, Some(&t("menu-redo")))?,
        ),
    ];
    // Win/Linux 는 키맵 액션 항목이다(머리 주석).
    #[cfg(not(target_os = "macos"))]
    let undo = MenuItem::with_id(app, UNDO_ACTION, t("menu-undo"), true, Some("Ctrl+KeyZ"))?;
    #[cfg(not(target_os = "macos"))]
    let redo = MenuItem::with_id(
        app,
        REDO_ACTION,
        t("menu-redo"),
        true,
        Some("Ctrl+Shift+KeyZ"),
    )?;
    let edit_items = [
        predefined(
            "menu-cut",
            PredefinedMenuItem::cut(app, Some(&t("menu-cut")))?,
        ),
        predefined(
            "menu-copy",
            PredefinedMenuItem::copy(app, Some(&t("menu-copy")))?,
        ),
        predefined(
            "menu-paste",
            PredefinedMenuItem::paste(app, Some(&t("menu-paste")))?,
        ),
        predefined(
            "menu-select-all",
            PredefinedMenuItem::select_all(app, Some(&t("menu-select-all")))?,
        ),
    ];
    let caret_items = CARET_ITEMS
        .iter()
        .flatten()
        .map(|(id, label)| MenuItem::with_id(app, *id, t(label), true, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let caret_menu = Submenu::new(app, t("menu-carets"), true)?;
    {
        let mut made = caret_items.iter();
        for item in &CARET_ITEMS {
            match item.and_then(|_| made.next()) {
                Some(item) => caret_menu.append(item)?,
                None => caret_menu.append(&PredefinedMenuItem::separator(app)?)?,
            }
        }
    }
    let edit_menu = {
        #[cfg(target_os = "macos")]
        let [(_, undo), (_, redo)] = &history_items;
        #[cfg(not(target_os = "macos"))]
        let (undo, redo) = (&undo, &redo);
        let [cut, copy, paste, select_all] = &edit_items;
        Submenu::with_items(
            app,
            t("menu-edit"),
            true,
            &[
                undo,
                redo,
                &PredefinedMenuItem::separator(app)?,
                &cut.1,
                &copy.1,
                &paste.1,
                &select_all.1,
                &PredefinedMenuItem::separator(app)?,
                &caret_menu,
            ],
        )?
    };

    let window_items = [
        predefined(
            "menu-minimize",
            PredefinedMenuItem::minimize(app, Some(&t("menu-minimize")))?,
        ),
        predefined(
            "menu-maximize",
            PredefinedMenuItem::maximize(app, Some(&t("menu-maximize")))?,
        ),
        predefined(
            "menu-fullscreen",
            PredefinedMenuItem::fullscreen(app, Some(&t("menu-fullscreen")))?,
        ),
    ];
    let window_menu = {
        let [minimize, maximize, fullscreen] = &window_items;
        // 이 id 의 메뉴에 macOS 가 창 목록을 붙인다(`tauri` 의 `init_app_menu`). 목록의 이름은 창 제목 — 보이는 탭의 이름이다.
        Submenu::with_id_and_items(
            app,
            WINDOW_SUBMENU_ID,
            t("menu-window"),
            true,
            &[
                &next_tab,
                &previous_tab,
                &move_to_new_window,
                &move_to_window,
                &PredefinedMenuItem::separator(app)?,
                &minimize.1,
                &maximize.1,
                &fullscreen.1,
            ],
        )?
    };

    let copy_diagnostics = MenuItem::with_id(
        app,
        COPY_DIAGNOSTICS,
        t("menu-copy-diagnostics"),
        true,
        None::<&str>,
    )?;
    item(
        "menu-copy-diagnostics",
        Labeled::Item(copy_diagnostics.clone()),
    );
    // 액션 찾기는 IntelliJ 처럼 Help 에 둔다. macOS 가 아니면 앱 메뉴가 없으므로 업데이트 확인도 Help 에 둔다.
    let help_menu = Submenu::with_items(
        app,
        t("menu-help"),
        true,
        &[
            &search,
            &find_action,
            &PredefinedMenuItem::separator(app)?,
            &copy_diagnostics,
            #[cfg(not(target_os = "macos"))]
            &check_updates,
        ],
    )?;
    // macOS 는 제목이 영어 「Help」인 메뉴만 스스로 도움말 메뉴로 잡아 검색 칸을 붙인다. 번역된 제목에서도 붙게 직접 알린다.
    #[cfg(target_os = "macos")]
    help_menu.set_as_help_menu_for_nsapp()?;

    #[cfg(target_os = "macos")]
    {
        item("menu-app", Labeled::Submenu(app_menu.clone()));
        for (id, made) in app_items.into_iter().chain(history_items) {
            item(id, Labeled::Predefined(made));
        }
    }
    item("menu-file", Labeled::Submenu(file_menu.clone()));
    item("menu-edit", Labeled::Submenu(edit_menu.clone()));
    item("menu-carets", Labeled::Submenu(caret_menu.clone()));
    item("menu-window", Labeled::Submenu(window_menu.clone()));
    item("menu-help", Labeled::Submenu(help_menu.clone()));
    for (id, made) in edit_items.into_iter().chain(window_items) {
        item(id, Labeled::Predefined(made));
    }
    app.manage(MenuLabels { entries: labels });
    app.manage(MoveMenu {
        submenu: move_to_window,
        applied: Latest::new(None),
    });

    #[cfg(target_os = "macos")]
    let settings_parent = app_menu.clone();
    #[cfg(not(target_os = "macos"))]
    let settings_parent = file_menu.clone();
    #[allow(unused_mut)]
    let mut entries = vec![
        (settings_parent.clone(), settings),
        (help_menu.clone(), search),
        (help_menu.clone(), find_action),
        (file_menu.clone(), close),
        (file_menu.clone(), save),
        (file_menu.clone(), new_tab),
        (file_menu.clone(), close_tab),
        (window_menu.clone(), next_tab),
        (window_menu.clone(), previous_tab),
        (window_menu.clone(), move_to_new_window),
    ];
    entries.extend(
        caret_items
            .into_iter()
            .map(|item| (caret_menu.clone(), item)),
    );
    #[cfg(target_os = "macos")]
    entries.push((settings_parent, cli_install));
    #[cfg(not(target_os = "macos"))]
    entries.extend([(edit_menu.clone(), undo), (edit_menu.clone(), redo)]);
    app.manage(KeymapMenuItems {
        entries: Mutex::new(entries),
    });

    let menu = Menu::with_items(app, &[&file_menu, &edit_menu, &window_menu, &help_menu])?;
    #[cfg(target_os = "macos")]
    menu.prepend(&app_menu)?;

    Ok(menu)
}

pub fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    #[cfg(target_os = "macos")]
    // 이벤트마다 꺼내야 차례가 맞는다 — 버리지 않는 항목에서도 먼저 꺼낸다.
    if crate::tab_keys::take_repeat() && ignores_repeat(event.id().as_ref()) {
        return;
    }
    let result = match event.id().as_ref() {
        NEW_WINDOW => {
            launch::open_new_tab_in_background(app, NewTabIn::NewWindow);
            Ok(())
        }
        id @ (NEW_TAB | CLOSE_TAB | NEXT_TAB | PREVIOUS_TAB | MOVE_TO_NEW_WINDOW) => {
            run_tab_action(app, id, tabs::focused_window(app))
        }
        id if id.starts_with(MOVE_TO) => run_tab_action(app, id, tabs::focused_window(app)),
        #[cfg(target_os = "macos")]
        CLI_INSTALL_ACTION => run_in_focused_window(app, CLI_INSTALL_ACTION).or_else(|_| {
            crate::shell_command::install_in_background(app);
            Ok(())
        }),
        SETTINGS_ACTION => run_in_focused_window(app, SETTINGS_ACTION).or_else(|_| {
            windows::open_settings(app)
                .map(drop)
                .map_err(|e| e.to_string())
        }),
        COPY_DIAGNOSTICS => diag::copy_to_clipboard(app),
        CHECK_UPDATES => {
            update::on_menu(app);
            Ok(())
        }
        FIND_ACTION => run_in_focused_window(app, FIND_ACTION),
        SEARCH_ACTION => run_in_focused_window(app, SEARCH_ACTION),
        // 포커스된 창이 없으면 닫을 창 · 저장할 탭이 없다.
        WINDOW_CLOSE_ACTION | SAVE_ACTION => {
            let _ = run_in_focused_window(app, event.id().as_ref());
            Ok(())
        }
        // 포커스된 창이 없으면 에디터가 없다.
        id if caret_label(id).is_some() => {
            let _ = run_in_focused_window(app, id);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        UNDO_ACTION | REDO_ACTION => {
            let _ = run_in_focused_window(app, event.id().as_ref());
            Ok(())
        }
        QUIT => {
            quit(app);
            Ok(())
        }
        _ => Ok(()),
    };
    if let Err(error) = result {
        tracing::error!(menu = ?event.id(), %error, "menu action failed");
    }
}

/// 모든 창에 닫기를 요청한다(머리 주석). 창이 없으면 바로 끝낸다. 업데이트를 위한 다시 시작(`update.rs`)도 이 길을 지난다.
pub(crate) fn quit<R: Runtime>(app: &AppHandle<R>) {
    if !tabs::quit(app) {
        app.exit(0);
    }
}

/// 탭 항목을 고른 것(머리 주석). `window` 는 고른 때 포커스된 창이다. 메인 스레드에서 부른다 — 창을 바꾸는 일은 다른 스레드로 넘어간다.
/// 탭 창이 앞에 없으면(설정 · 단일 파일 창 · 에디터 탭의 새 창 · 창 없음) 새 탭은 「드는 창」 에 열고, 다음 · 이전 탭은 앞에 있는 창의 옆 창으로 간다.
pub(crate) fn run_tab_action<R: Runtime>(
    app: &AppHandle<R>,
    action: &str,
    window: Option<String>,
) -> Result<(), String> {
    let tabs = app.state::<Tabs>();
    if let (NEXT_TAB | PREVIOUS_TAB, Some(window)) = (action, &window) {
        tabs::step(app, window.clone(), action == NEXT_TAB);
        return Ok(());
    }
    if action == CLOSE_TAB {
        let Some(tab) = tab_closed_from(app, window.as_deref()) else {
            return Ok(());
        };
        return match window.filter(|_| tabs.is_dead(&tab)) {
            Some(window) => {
                tabs::close_in_background(app, window, tab);
                Ok(())
            }
            None => send_action(app, &tab, action),
        };
    }
    let shown = window.and_then(|w| tabs.active_in(&w).map(|tab| (w, tab)));
    match (action, shown) {
        (NEW_TAB, Some((window, _))) => {
            launch::open_new_tab_in_background(app, NewTabIn::Window(window));
        }
        (NEW_TAB, None) => launch::open_new_tab_in_background(app, NewTabIn::Host),
        (MOVE_TO_NEW_WINDOW, Some((window, tab))) => {
            tabs::move_in_background(app, window, tab, None)
        }
        (_, Some((window, tab))) => {
            if let Some(to) = action.strip_prefix(MOVE_TO) {
                tabs::move_in_background(app, window, tab, Some(to.to_owned()));
            }
        }
        _ => {}
    }
    Ok(())
}

/// `window` 가 앞일 때 「프로젝트 탭 닫기」 가 닫는 탭: 보이는 탭, 에디터 탭의 새 창이면 그 주인.
pub(crate) fn tab_closed_from<R: Runtime>(
    app: &AppHandle<R>,
    window: Option<&str>,
) -> Option<String> {
    let window = window?;
    app.state::<Tabs>()
        .active_in(window)
        .or_else(|| tabs::popout::owner_of(app, window))
}

/// 웹뷰의 키맵이 받은 다음 · 이전 탭의 단축키. 메뉴 항목과 같은 길로 가서 빠르게 두 번 누르면 두 칸 간다. 부른 웹뷰의 창에만 닿는다.
#[tauri::command]
pub async fn menu_step_tab<R: Runtime>(webview: Webview<R>, forward: bool) -> Result<(), ()> {
    tabs::step(
        webview.app_handle(),
        webview.window().label().to_owned(),
        forward,
    );
    Ok(())
}

/// 메뉴의 액션을 받을 웹뷰: 포커스된 창의 보이는 탭, 탭 창이 아니면 그 창의 웹뷰(label 이 창과 같다).
fn focused_webview<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    tabs::focused_window(app).map(|window| webview_shown_in(app, &window))
}

/// 그 창에 보이는 웹뷰의 label. 에디터 탭의 새 창이면 그 화면을 그리는 탭이다.
pub(crate) fn webview_shown_in<R: Runtime>(app: &AppHandle<R>, window: &str) -> String {
    app.try_state::<Tabs>()
        .and_then(|tabs| tabs.active_in(window))
        .or_else(|| tabs::popout::owner_of(app, window))
        .unwrap_or_else(|| window.to_owned())
}

/// 웹뷰 액션을 포커스된 창의 보이는 웹뷰에서 실행하게 한다. 포커스된 창이 없으면(macOS 에서 창을 모두 닫은 경우) 할 것이 없다.
fn run_in_focused_window<R: Runtime>(app: &AppHandle<R>, action: &str) -> Result<(), String> {
    let webview = focused_webview(app).ok_or_else(|| "no focused window".to_owned())?;
    send_action(app, &webview, action)
}

fn send_action<R: Runtime>(app: &AppHandle<R>, webview: &str, action: &str) -> Result<(), String> {
    app.emit_to(
        EventTarget::webview_window(webview),
        MENU_ACTION_EVENT,
        action,
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 도는 동안 몇 번을 청해도 하나만 더 기다리고, 그것이 마지막 상태를 본다.
    #[test]
    fn a_burst_of_requests_waits_as_one() {
        let latest = Latest::new(0);
        assert!(latest.ask());
        let running = latest.turn();
        let mut state = 0;
        let asked = (0..1000)
            .filter(|n| {
                state = *n;
                latest.ask()
            })
            .count();
        assert_eq!(asked, 1);
        drop(running);
        *latest.turn() = state;
        assert_eq!(*latest.turn(), 999);
        assert!(latest.ask());
    }

    /// 누르고 있는 키가 되풀이해 온 것은 키맵 액션과 「종료」 만 버린다. 키가 없는 항목은 마우스로만 고른다.
    #[test]
    fn a_held_key_does_not_repeat_the_keymap_actions() {
        for id in [
            WINDOW_CLOSE_ACTION,
            SAVE_ACTION,
            SETTINGS_ACTION,
            FIND_ACTION,
            SEARCH_ACTION,
            NEW_TAB,
            CLOSE_TAB,
            NEXT_TAB,
            PREVIOUS_TAB,
            MOVE_TO_NEW_WINDOW,
            QUIT,
        ] {
            assert!(ignores_repeat(id), "{id}");
        }
        for id in [NEW_WINDOW, COPY_DIAGNOSTICS, CHECK_UPDATES] {
            assert!(!ignores_repeat(id), "{id}");
        }
    }

    /// 「커서」 항목은 단축키 없이 두 언어의 글을 갖는다 — 메시지가 없으면 메뉴에 id 가 보인다.
    #[test]
    fn the_caret_items_have_a_label_in_both_languages_and_no_key() {
        let texts = [
            include_str!("../../../../extensions/i18n-default/i18n/en/project.ftl"),
            include_str!("../../../../extensions/i18n-default/i18n/ko/project.ftl"),
        ];
        for (id, label) in CARET_ITEMS.iter().flatten() {
            assert!(!shows_key(id), "{id}");
            assert_eq!(action_label(id), Some(*label));
            for text in texts {
                assert!(text.contains(&format!("\n{label} = ")), "{label}");
            }
        }
        assert!(shows_key(SAVE_ACTION));
    }

    /// 하위 메뉴의 창 이름: 새 탭 화면은 UI 언어의 「새 탭」, 이름이 같은 창은 꼬리로 가르고 `&` 는 살린다.
    #[test]
    fn a_window_item_shows_its_tab_and_what_tells_it_apart() {
        let text = |title: Option<&str>, tail: Option<&str>| {
            let target = MoveTarget {
                window: "main-2".into(),
                title: title.map(Into::into),
                tail: tail.map(Into::into),
            };
            window_text(&target, "새 탭")
        };
        assert_eq!(text(Some("web"), None), "web");
        assert_eq!(text(Some("web"), Some("work")), "web — work");
        assert_eq!(text(None, Some("2")), "새 탭 — 2");
        assert_eq!(text(Some("R&D"), None), "R&&D");
    }
}
