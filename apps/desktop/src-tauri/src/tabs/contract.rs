//! 탭 계층과 웹뷰의 계약(docs/design/20-project-tabs.md 「탭 줄」 · 「한 webview 냐」). 웹뷰 쪽은 `apps/desktop/src/tabs/contract.ts` ·
//! `native.ts` 이고, 두 쪽의 꼴은 `apps/desktop/src/tabs/contract.fixture.json` 으로 맞춘다(이 파일의 시험과 `contract.test.ts` 가 함께
//! 읽는다).
//!
//! 명령은 모두 **부른 웹뷰가 든 창**에만 닿는다. 다른 창의 탭 id 를 대면 거절한다(`tabs_move` 의 받을 창만
//! 다른 창이다). 탭 id 는 그 탭의 웹뷰 label 이다(`project-<묶음 id>` · `welcome-<n>`).
//!
//! | 명령 | 인자 | 하는 일 |
//! | --- | --- | --- |
//! | `tabs_list` | — | 이 창의 [`TabList`] |
//! | `tabs_show` | `tab` | 그 탭을 보인다. 아직 띄우지 않은 탭이면 띄운다 |
//! | `tabs_close` | `tabs` | 차례로 닫는다. 탭마다 [`CLOSE_REQUESTED_EVENT`] 로 묻고, 한 탭이 거절하면 거기서 멈춘다 |
//! | `tabs_reorder` | `tab` · `index` | 그 탭을 빼낸 뒤의 줄에서 `index` 번째 자리로 |
//! | `tabs_new` | — | 이 창 끝에 새 탭 화면을 열고 보인다 |
//! | `tabs_open_here` | `projectId` · `worktree?` · `file?` · `line?` · `col?` | 부른 새 탭 화면의 자리를 그 프로젝트로 바꾼다. 이미 다른 탭에 있으면 그 탭으로 간다 |
//! | `tabs_move` | `tab` · `window` | 그 탭을 다른 창(`null` 이면 새 창)으로 옮긴다 |
//! | `tabs_move_targets` | — | 옮길 수 있는 다른 창들([`MoveTarget`]) |
//! | `tabs_guard_close` | — | 부른 탭이 이제부터 닫기 요청에 답한다(페이지를 다시 읽으면 풀린다). 부르지 않은 탭은 묻지 않고 닫는다 |
//! | `tabs_answer_close` | `request` · `close` | [`CLOSE_REQUESTED_EVENT`] 의 답 |
//! | `tabs_set_title` | `title` | 부른 탭의 이름. 창 제목은 Rust 가 보이는 탭의 것만 쓴다 |
//! | `tabs_set_marks` | `marks` | 부른 탭의 표지([`TabMarks`]) |
//! | `tabs_reload` | — | 죽은 탭의 오류 페이지가 부른다 — 프로젝트를 다시 읽는다 |
//! | `window_bring_forward` | — | 앱이 포커스를 가졌으면 부른 웹뷰를 보이고 그 창을 앞으로 |
//! | `window_set_theme` | `theme` | 부른 웹뷰가 든 창의 테마(`null` 이면 시스템) |

use serde::{Deserialize, Serialize};

/// 이 창의 탭 목록이 바뀌었다. payload [`TabList`]. 그 창의 띄운 탭 웹뷰 모두에 보낸다. 더한 탭은 뜰 때 `tabs_list` 로 읽는다.
pub const CHANGED_EVENT: &str = "tabs://changed";

/// 이 탭을 닫아도 되는가. payload [`CloseRequested`]. 웹뷰는 `tabs_answer_close` 로 답한다. 물을 것이 있는 탭이 숨어 있으면 묻기 전에
/// `tabs_show` 로 자기를 보인다.
pub const CLOSE_REQUESTED_EVENT: &str = "tabs://close-requested";

/// 이 웹뷰가 든 창의 테마가 바뀌었다. payload 는 `"light"` · `"dark"`.
pub const THEME_CHANGED_EVENT: &str = "window://theme-changed";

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

/// 탭을 옮길 수 있는 다른 창.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveTarget {
    /// `tabs_move` 의 `window`.
    pub window: String,
    /// 그 창의 보이는 탭 이름. 새 탭 화면이면 `null`.
    pub title: Option<String>,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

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
            tabs: vec![project, new_tab],
        };
        let close_requested = [CloseReason::Tab, CloseReason::Window, CloseReason::Quit]
            .map(|reason| CloseRequested { request: 3, reason });
        let built = json!({
            "events": {
                "changed": CHANGED_EVENT,
                "closeRequested": CLOSE_REQUESTED_EVENT,
                "themeChanged": THEME_CHANGED_EVENT,
            },
            "list": list,
            "closeRequested": close_requested,
            "moveTargets": [
                MoveTarget { window: "main-2".into(), title: Some("web".into()) },
                MoveTarget { window: "main-3".into(), title: None },
            ],
        });
        assert_eq!(built, fixture);
    }
}
