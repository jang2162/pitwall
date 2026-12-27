//! 탭 계층과 웹뷰의 계약(docs/design/20-project-tabs.md 「탭 줄」 · 「한 webview 냐」). 웹뷰 쪽은 `apps/desktop/src/tabs/contract.ts` ·
//! `native.ts` 이고, 두 쪽의 꼴은 `apps/desktop/src/tabs/contract.fixture.json` 으로 맞춘다(이 파일의 시험과 `contract.test.ts` 가 함께
//! 읽는다).
//!
//! 명령은 모두 **부른 웹뷰가 든 창**에만 닿는다. 다른 창의 탭 id 를 대면 거절한다(`tabs_move` 의 받을 창과
//! `tabs_drop` 이 놓은 자리의 창만 다른 창이다). 탭 id 는 그 탭의 웹뷰 label 이다(`project-<묶음 id>` · `welcome-<n>`).
//!
//! | 명령 | 인자 | 하는 일 |
//! | --- | --- | --- |
//! | `tabs_list` | — | 이 창의 [`TabList`] |
//! | `tabs_show` | `tab` | 그 탭을 보인다. 아직 띄우지 않은 탭이면 띄운다 |
//! | `tabs_close` | `tabs` | 차례로 닫는다. 탭마다 [`CLOSE_REQUESTED_EVENT`] 로 묻고, 한 탭이 거절하면 거기서 멈춘다 |
//! | `tabs_reorder` | `tab` · `index` | 그 탭을 빼낸 뒤의 줄에서 `index` 번째 자리로 |
//! | `tabs_new` | — | 이 창 끝에 새 탭 화면을 열고 보인다 |
//! | `tabs_new_window` | — | 새 탭 화면 하나로 새 창을 연다 |
//! | `tabs_overview` | — | 새 탭 화면의 현황을 보인다. 이미 있으면 그 탭으로 가고 [`OVERVIEW_EVENT`] 를 보낸다 |
//! | `tabs_open_here` | `projectId` · `worktree?` · `file?` · `line?` · `col?` | 부른 새 탭 화면의 자리를 그 프로젝트로 바꾼다. 이미 다른 탭에 있으면 그 탭으로 간다 |
//! | `tabs_move` | `tab` · `window` | 그 탭을 다른 창(`null` 이면 새 창)으로 옮긴다 |
//! | `tabs_drag_move` | `tab` · `name` · `at` | 끄는 탭이 줄 밖의 [`DragAt`] 에 있다. `name` 을 단 표지가 포인터를 따라가고 받을 창에 [`DRAG_OVER_EVENT`] 를 보낸다. `false` 면 제 줄 안으로 친다([`DragAt::near`]) |
//! | `tabs_drag_end` | — | 끌기를 거뒀거나 줄 안으로 돌아왔다. 표지와 자리 표시를 지운다 |
//! | `tabs_drop` | `tab` · `at` | 줄 밖에 놓았다: 다른 탭 창의 탭 줄 위면 그 차례에 들고, 아니면 그 자리의 새 창이 된다(창의 하나뿐인 탭이면 그 창을 옮긴다). `false` 면 제 줄 안에 놓은 것이라 아무것도 하지 않았다 |
//! | `tabs_drag_slots` | `centers` | [`DRAG_OVER_EVENT`] 를 받은 웹뷰의 탭마다의 가운데 x(차례대로, 그 웹뷰 기준). 줄이 구르거나 바뀌면 다시 부른다 |
//! | `tabs_move_targets` | — | 옮길 수 있는 다른 창들([`MoveTarget`]) |
//! | `tabs_guard_close` | — | 부른 탭이 이제부터 닫기 요청에 답한다(페이지를 다시 읽으면 풀린다). 부르지 않은 탭은 묻지 않고 닫는다 |
//! | `tabs_ack_close` | `request` | [`CLOSE_REQUESTED_EVENT`] 를 받았다 — 묻기 전에 곧바로 부른다. 사람이 같은 닫기를 다시 요청하면 같은 `request` 가 또 온다: 질문이 떠 있을 때만 다시 부른다. 오지 않으면 멈춘 탭으로 보고 네이티브 대화상자로 묻는다. `false` 가 돌아오면 거둔 요청이다: 묻지 않는다 |
//! | `tabs_answer_close` | `request` · `close` | [`CLOSE_REQUESTED_EVENT`] 의 답. 사람이 보는 동안 얼마든지 늦어도 된다 |
//! | `tabs_set_title` | `title` | 부른 탭의 이름. 창 제목은 Rust 가 보이는 탭의 것만 쓴다 |
//! | `tabs_set_marks` | `marks` | 부른 탭의 표지([`TabMarks`]) |
//! | `tabs_rendered` | — | 부른 탭의 페이지가 탭 줄까지 그렸다. 처음 고른 탭은 이때 앞 탭과 바뀐다(오지 않으면 1초 뒤) |
//! | `tabs_set_visible` | `visible` | 부른 탭이 화면에 보이는가(`document.visibilityState`). 보이는 탭의 것만 듣는다 — [`TabList::front`] 를 고른다 |
//! | `tabs_reload` | — | 죽은 탭의 오류 페이지가 부른다 — 프로젝트를 다시 읽는다 |
//! | `window_bring_forward` | — | 앱이 포커스를 가졌으면 부른 웹뷰를 보이고 그 창을 앞으로 |
//! | `window_full_screen` | — | 부른 웹뷰가 든 창이 전체 화면인가 |
//! | `window_set_theme` | `theme` | 부른 웹뷰가 든 창의 테마(`null` 이면 시스템) |

use serde::{Deserialize, Serialize};

/// 이 창의 탭 목록이 바뀌었다. payload [`TabList`]. 그 창의 띄운 탭 웹뷰 모두에 보낸다. 더한 탭은 뜰 때 `tabs_list` 로 읽는다.
pub const CHANGED_EVENT: &str = "tabs://changed";

/// 이 탭을 닫아도 되는가. payload [`CloseRequested`]. 웹뷰는 받자마자 `tabs_ack_close` 를, 정하면 `tabs_answer_close` 를 부른다. 물을 것이 있는 탭이 숨어 있으면 묻기 전에
/// `tabs_show` 로 자기를 보인다.
pub const CLOSE_REQUESTED_EVENT: &str = "tabs://close-requested";

/// 메뉴로 시킨 탭 명령이 실패했다. payload [`CommandFailed`]. 고른 때 보이던 탭에 보낸다 — 웹뷰가 부른 명령의 거절과 같은 줄에 알린다.
pub const FAILED_EVENT: &str = "tabs://failed";

/// 다른 창에서 끌어온 탭이 이 탭 줄 위에 있다. payload [`DragOver`], 떠났으면 `null`.
pub const DRAG_OVER_EVENT: &str = "tabs://drag-over";

/// 이 새 탭 화면의 현황을 보여라(`tabs_overview` · 알림을 눌렀을 때). payload 없음.
pub const OVERVIEW_EVENT: &str = "tabs://overview";

/// 이 웹뷰가 든 창의 테마가 바뀌었다. payload 는 `"light"` · `"dark"`.
pub const THEME_CHANGED_EVENT: &str = "window://theme-changed";

/// 이 웹뷰가 든 창이 전체 화면에 들어갔거나 나오기 시작했다. payload 는 전체 화면인가(`bool`). 때는 [`crate::full_screen`].
pub const FULL_SCREEN_CHANGED_EVENT: &str = "window://full-screen-changed";

/// 에디터 탭의 새 창을 사람이 닫는다. payload 는 그 창의 label. 그 창을 그리는 탭에 보낸다 — 탭을 본 창으로 옮긴 뒤 `tab_window_close` 를 부른다.
pub const WINDOW_CLOSING_EVENT: &str = "tab-window://closing";

/// 탭의 종류.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TabKind {
    Project,
    /// 새 탭 화면(옛 웰컴 창).
    NewTab,
}

/// 탭이 스스로 알리는 표지. 띄우지 않은 탭 · 죽은 탭은 모두 비어 있다.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabMarks {
    /// 미저장 편집이 있다.
    pub unsaved: bool,
    /// 답을 기다리는 MCP 승인 요청 수.
    pub approvals: u32,
    /// 활성 체크아웃이 다른 머신이면 그 머신의 이름. 이 머신이면 `null`.
    pub machine: Option<String>,
}

/// 탭 줄의 탭 하나.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    /// 탭 id — 웹뷰 label.
    pub id: String,
    pub kind: TabKind,
    /// 프로젝트 이름(번역하지 않는다). 새 탭 화면은 `null` — 웹뷰가 UI 언어로 「새 탭」 을 쓴다.
    pub title: Option<String>,
    /// 이 머신 체크아웃의 루트(이름이 같은 탭의 꼬리 · 툴팁 · Finder 에서 보기). 없으면(새 탭 화면 · 원격만인 묶음) `null`.
    pub root: Option<String>,
    /// 웹뷰가 떠 있다. 되살린 탭은 처음 고를 때 뜬다.
    pub loaded: bool,
    /// 웹뷰의 프로세스가 죽었고 아직 다시 읽지 않았다.
    pub dead: bool,
    pub marks: TabMarks,
}

/// 창 하나의 탭 목록.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabList {
    /// 바뀔 때마다 커진다. `tabs_list` 의 답과 이벤트가 엇갈려 와도 웹뷰는 작은 것을 버린다.
    pub revision: u64,
    /// OS 창의 label.
    pub window: String,
    /// 보이는 탭의 id.
    pub active: String,
    /// 앱이 한 번만 물을 것(원격 호스트의 ssh 암호)을 묻는 창이다: 앞에 있는 탭 창, 없으면 화면에 보이는 창 가운데 마지막으로 앞에 있던 것,
    /// 보이는 창도 없으면 마지막으로 앞에 있던 것. 보이는 탭이 죽었거나 멈춘 창은 건너뛴다.
    pub front: bool,
    pub tabs: Vec<Tab>,
}

/// 왜 닫으려 하는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CloseReason {
    /// 탭을 닫는다.
    Tab,
    /// 창을 닫는다.
    Window,
    /// 앱을 끝낸다(업데이트를 위한 다시 시작 포함).
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseRequested {
    /// 답에 그대로 싣는다.
    pub request: u64,
    pub reason: CloseReason,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandFailed {
    /// 웹뷰의 명령 이름(`tab-actions.ts` 의 `TabCommand`).
    pub command: &'static str,
    pub error: String,
}

/// 끄는 탭의 자리. 부른 웹뷰 기준의 논리 픽셀이고 웹뷰 밖이면 음수이거나 크기를 넘는다.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragAt {
    pub x: f64,
    pub y: f64,
    /// 새 창에서 포인터가 놓일 자리(그 창 기준) — 첫 탭의 잡은 곳.
    pub grab_x: f64,
    pub grab_y: f64,
    /// 웹뷰 바로 밖의 여유 안이다: 다른 창의 탭 줄 위가 아니면 손이 흔들린 것이고 제 줄 안으로 친다.
    pub near: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragOver {
    /// 놓으면 들어갈 차례. 웹뷰가 `tabs_drag_slots` 로 알리기 전에는 `null`.
    pub index: Option<usize>,
}

/// 탭을 옮길 수 있는 다른 창.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveTarget {
    /// `tabs_move` 의 `window`.
    pub window: String,
    /// 그 창의 보이는 탭 이름. 새 탭 화면이면 `null`.
    pub title: Option<String>,
    /// 이름이 같은 창이 또 있으면 가를 글: 보이는 탭 루트의 부모 폴더 이름, 그것으로 갈리지 않으면 차례(`1` 부터).
    pub tail: Option<String>,
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::{Value, json};

    use super::*;

    /// `commands.rs` 의 명령마다 웹뷰가 넘기는 인자 이름(camelCase, 이름 순).
    fn declared_commands() -> BTreeMap<String, Vec<String>> {
        let source = include_str!("commands.rs");
        source
            .split("#[tauri::command]")
            .skip(1)
            .map(|item| {
                let (name, rest) = item
                    .split_once("pub async fn ")
                    .and_then(|(_, item)| item.split_once("<R: Runtime>("))
                    .expect("a command is a generic async fn");
                let (parameters, _) = rest.split_once(") ->").expect("a command returns a result");
                let mut arguments: Vec<String> = parameters
                    .split(',')
                    .filter_map(|p| p.split_once(": "))
                    .map(|(name, _)| camel(name.trim()))
                    .filter(|name| name != "webview")
                    .collect();
                arguments.sort();
                (name.to_owned(), arguments)
            })
            .collect()
    }

    fn camel(name: &str) -> String {
        let mut words = name.split('_');
        let first = words.next().unwrap_or_default().to_owned();
        words.fold(first, |out, word| {
            out + &word[..1].to_uppercase() + &word[1..]
        })
    }

    /// 웹뷰와 함께 읽는 예(머리 주석). 여기서 만든 값이 그 파일과 다르면 한쪽만 바뀐 것이다.
    #[test]
    fn the_shapes_match_the_fixture_the_webview_reads() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../src/tabs/contract.fixture.json")).unwrap();
        let project = Tab {
            id: "project-ab12".into(),
            kind: TabKind::Project,
            title: Some("billing-api".into()),
            root: Some("/Users/me/work/billing-api".into()),
            loaded: true,
            dead: false,
            marks: TabMarks {
                unsaved: true,
                approvals: 2,
                machine: Some("mini".into()),
            },
        };
        let new_tab = Tab {
            id: "welcome-1".into(),
            kind: TabKind::NewTab,
            title: None,
            root: None,
            loaded: true,
            dead: false,
            marks: TabMarks::default(),
        };
        let list = TabList {
            revision: 7,
            window: "main-1".into(),
            active: "project-ab12".into(),
            front: true,
            tabs: vec![project, new_tab],
        };
        let close_requested = [CloseReason::Tab, CloseReason::Window, CloseReason::Quit]
            .map(|reason| CloseRequested { request: 3, reason });
        // 명령 표는 소스에서 읽는다 — 두 언어의 이름 · 인자가 어긋나면 부를 때에야 거절된다.
        let built = json!({
            "commands": declared_commands(),
            "events": {
                "changed": CHANGED_EVENT,
                "closeRequested": CLOSE_REQUESTED_EVENT,
                "dragOver": DRAG_OVER_EVENT,
                "failed": FAILED_EVENT,
                "windowClosing": WINDOW_CLOSING_EVENT,
                "fullScreenChanged": FULL_SCREEN_CHANGED_EVENT,
                "overview": OVERVIEW_EVENT,
                "themeChanged": THEME_CHANGED_EVENT,
            },
            "list": list,
            "closeRequested": close_requested,
            "failed": CommandFailed { command: "move", error: "the tab is closed".into() },
            "dragOver": [DragOver { index: None }, DragOver { index: Some(1) }],
            "moveTargets": [
                MoveTarget { window: "main-2".into(), title: Some("web".into()), tail: Some("work".into()) },
                MoveTarget { window: "main-3".into(), title: None, tail: None },
            ],
        });
        assert_eq!(built, fixture);
    }
}
