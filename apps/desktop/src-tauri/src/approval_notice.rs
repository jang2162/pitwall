//! MCP 승인 요청의 OS 알림(16-m5-plan M5-14). 승인 다이얼로그는 요청을 받은 창의 웹뷰가 띄운다(`src/mcp/approvals-host.tsx`) —
//! 그 창이 앞에 없으면 사람이 요청을 못 보고 시한(기본 5분)이 지난다. 그래서 웹뷰가 새 요청마다 [`mcp_approval_notify`] 를 부르고,
//! 여기서 가른다:
//!
//! - 그 웹뷰가 앞에 있으면(창이 포커스를 가졌고, 탭이면 보이는 탭이다) 아무것도 하지 않는다(다이얼로그가 보인다).
//! - 앞에 없으면 OS 알림 「<에이전트>가 <툴> 승인을 기다린다」 를 낸다. **창이 다시 앞에 올 때까지 창마다 한 번** — 에이전트가 요청을
//!   여럿 보내도 알림이 쌓이지 않는다(Host 는 세션당 대기를 8개로 묶는다 — `pw_mcp::approval::MAX_PENDING_PER_SESSION`).
//! - 알림과 **함께 늘** 그 창의 주의 요청(macOS 는 Dock 아이콘 튀기기 — [`UserAttentionType::Critical`], 앱이 앞에 올 때까지)을
//!   한다(M5-14 리뷰 F2). 데스크톱의 `tauri-plugin-notification` 은 권한을 늘 「있음」 으로 답하고, macOS · Windows 에서는 보내기를
//!   다른 스레드에 맡겨 그 결과를 돌려주지 않는다 — OS 설정에서 끈 알림 · 알림 서버가 거절한 알림을 알 길이 없다. 그래서 알림을
//!   대신하는 길(알림이 안 될 때만 주의 요청)이 아니라 둘 다 한다. 알림을 만들지도 못하면(권한 없음으로 답함 · 준비 실패) 주의
//!   요청만 남는다.
//! - 사람이 알림을 누르면(`tap`) 그 창을 앞으로 가져오고 그 창에 [`REVEAL_EVENT`]([`ApprovalReveal`] — 요청 id 와 요청이 온 머신)를
//!   보낸다 — 웹뷰가 **그 머신 허브의** 그 다이얼로그만 다시 연다(Esc 로 닫았던 것이어도). 요청 id 는 허브마다 세므로 이 Desktop 허브와
//!   다른 머신 Relay 의 허브가 같은 id 를 낼 수 있다 — 머신이 없으면 엉뚱한 허브의 다이얼로그가 함께 열린다(18-m7-plan M7-29).
//!
//! 그 프로젝트를 듣는 탭이 하나도 없는 요청(23-overview-plan.md)은 대기를 보는 웹뷰가 [`mcp_waiting_notify`] 를 부른다. 웹뷰마다 부르므로
//! 창이 아니라 **앱에 한 번**, 탭 창이 하나도 앞에 없을 때만 알리고, 누르면 현황을 연다.
//!
//! 알림의 글은 웹뷰가 지금 언어로 만들고 에이전트가 보낸 이름은 웹뷰가 거른다(`src/mcp/agent-text.ts`). 여기서는 길이만 다시 묶고
//! 제어 · 보이지 않는 글자를 U+FFFD 로 바꾼다 — 지우면 웹뷰가 드러내려던 흉내(`claude` + 0폭 공백 + `code`)를 오히려 감춘다.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::{AppHandle, Emitter, Manager, Runtime, State, UserAttentionType, Webview};
use tauri_plugin_notification::{NotificationExt, PermissionState};

/// 알림을 누른 창에 보내는 이벤트(payload [`ApprovalReveal`]). `src/mcp/approval-native.ts` 의 `REVEAL_EVENT` 와 같다.
pub const REVEAL_EVENT: &str = "mcp-approval-reveal";

/// [`REVEAL_EVENT`] 의 payload — 누른 알림의 요청. 웹뷰 `src/mcp/approval-native.ts` 의 `ApprovalReveal` 와 같은 꼴.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalReveal {
    /// 요청 id(그 머신 허브의 것).
    pub request: u64,
    /// 요청이 온 머신 — 다른 머신 Relay 의 허브면 그 머신 id, 이 Desktop 의 허브면 `null`.
    pub machine: Option<String>,
}

/// 알림 제목 · 본문의 글자 상한.
const NOTICE_CHARS: usize = 200;

/// 알림을 내는 쪽. 앱은 [`PluginNotifier`], 시험은 가짜.
pub trait Notifier {
    /// 알림을 낼 권한이 있는가.
    fn permitted(&self) -> bool;
    /// 알림 하나를 낸다. `id` 는 누름을 받을 때 그 알림을 가른다.
    fn show(&self, id: i32, title: &str, body: &str) -> Result<(), String>;
}

/// [`ApprovalNotices::announce`] 가 한 것.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Notice {
    /// 창이 앞에 있다 — 아무것도 하지 않았다.
    InFront,
    /// 그 창이 앞에 오기 전에 이미 알렸다.
    AlreadyAnnounced,
    /// OS 알림을 냈고 창의 주의도 청했다.
    Notified,
    /// 알림을 만들지 못해 창의 주의만 청했다.
    Attention,
}

/// 창 하나에 온 요청 하나.
#[derive(Debug, Clone, Copy)]
pub struct Arrival<'a> {
    /// 창 label.
    pub window: &'a str,
    /// 그 창이 지금 앞에 있는가.
    pub in_front: bool,
    /// 요청 id.
    pub request: u64,
    /// 요청이 온 머신(다른 머신 Relay 의 허브). 이 Desktop 의 허브면 `None`.
    pub machine: Option<&'a str>,
    pub title: &'a str,
    pub body: &'a str,
}

/// 창마다의 알림 상태. 앱에 하나(`manage`).
#[derive(Default)]
pub struct ApprovalNotices {
    state: Mutex<NoticeState>,
}

#[derive(Default)]
struct NoticeState {
    next: i32,
    /// 알렸고 아직 앞에 오지 않은 창(label).
    announced: HashSet<String>,
    /// 낸 알림 id → (창 label, 요청). 창이 앞에 오거나 닫히면 그 창의 것을 지운다.
    shown: HashMap<i32, (String, ApprovalReveal)>,
    /// 듣는 탭이 없는 요청을 알렸고 그 뒤로 어느 창도 앞에 오지 않았다([`ApprovalNotices::announce_unheard`]).
    unheard_announced: bool,
    /// 그 알림의 id. 누르면 현황을 연다. 창이 앞에 와도 지우지 않는다 — 누름보다 먼저 올 수 있다.
    unheard_shown: Option<i32>,
}

impl ApprovalNotices {
    fn lock(&self) -> MutexGuard<'_, NoticeState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 요청이 왔다. `attention` 은 그 창의 주의 요청.
    pub fn announce(
        &self,
        arrival: Arrival<'_>,
        notifier: &dyn Notifier,
        attention: impl FnOnce(),
    ) -> Notice {
        let Arrival {
            window,
            in_front,
            request,
            machine,
            title,
            body,
        } = arrival;
        if in_front {
            return Notice::InFront;
        }
        let mut state = self.lock();
        if state.announced.contains(window) {
            return Notice::AlreadyAnnounced;
        }
        state.announced.insert(window.to_owned());
        let mut notice = Notice::Attention;
        if notifier.permitted() {
            state.next = state.next.wrapping_add(1);
            let id = state.next;
            match notifier.show(id, &clean(title), &clean(body)) {
                Ok(()) => {
                    let reveal = ApprovalReveal {
                        request,
                        machine: machine.map(str::to_owned),
                    };
                    state.shown.insert(id, (window.to_owned(), reveal));
                    notice = Notice::Notified;
                }
                Err(error) => {
                    tracing::warn!(%error, "could not show the approval notification; asking for attention only");
                }
            }
        }
        drop(state);
        // 알림을 냈어도 늘 — 낸 알림이 사람에게 닿았는지 알 수 없다(머리 주석).
        attention();
        notice
    }

    /// 듣는 탭이 없는 요청이 왔다. 대기를 보는 웹뷰마다 부르므로 앱에 한 번만 알린다. `in_front` 는 탭 창 하나라도 앞에 있는가 — 그 탭이
    /// 상태바와 알림(또는 현황의 목록)으로 이미 보인다.
    pub fn announce_unheard(
        &self,
        in_front: bool,
        title: &str,
        body: &str,
        notifier: &dyn Notifier,
        attention: impl FnOnce(),
    ) -> Notice {
        if in_front {
            return Notice::InFront;
        }
        let mut state = self.lock();
        if state.unheard_announced {
            return Notice::AlreadyAnnounced;
        }
        state.unheard_announced = true;
        let mut notice = Notice::Attention;
        if notifier.permitted() {
            state.next = state.next.wrapping_add(1);
            let id = state.next;
            match notifier.show(id, &clean(title), &clean(body)) {
                Ok(()) => {
                    state.unheard_shown = Some(id);
                    notice = Notice::Notified;
                }
                Err(error) => {
                    tracing::warn!(%error, "could not show the waiting notification; asking for attention only");
                }
            }
        }
        drop(state);
        attention();
        notice
    }

    /// 사람이 누른 알림 `id` 가 듣는 탭이 없는 요청의 것인가.
    pub fn tapped_unheard(&self, id: i32) -> bool {
        self.lock().unheard_shown == Some(id)
    }

    /// 창이 앞에 왔다 — 다음 요청은 다시 알린다.
    pub fn focused(&self, window: &str) {
        let mut state = self.lock();
        state.unheard_announced = false;
        state.announced.remove(window);
        state.shown.retain(|_, (w, _)| w != window);
    }

    /// 사람이 알림 `id` 를 눌렀다 — 그 창과 요청(머신과 함께).
    pub fn tapped(&self, id: i32) -> Option<(String, ApprovalReveal)> {
        self.lock().shown.get(&id).cloned()
    }
}

/// 알림 서버에 넘길 글: 제어 · 양방향 제어 · 0폭 글자를 U+FFFD 로 바꾸고 길이를 묶는다(웹뷰가 이미 거른 글이다 — 한 번 더).
fn clean(text: &str) -> String {
    let mut out: String = text
        .chars()
        .take(NOTICE_CHARS)
        .map(|c| if invisible(c) { '\u{FFFD}' } else { c })
        .collect();
    if text.chars().nth(NOTICE_CHARS).is_some() {
        out.push('…');
    }
    out
}

fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{00AD}' | '\u{061C}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}' | '\u{FEFF}' | '\u{FE00}'..='\u{FE0F}' | '\u{E0000}'..='\u{E0FFF}')
}

/// `tauri-plugin-notification` 으로 내는 알림.
pub struct PluginNotifier<R: Runtime>(pub AppHandle<R>);

impl<R: Runtime> Notifier for PluginNotifier<R> {
    fn permitted(&self) -> bool {
        matches!(
            self.0.notification().permission_state(),
            Ok(PermissionState::Granted)
        )
    }

    fn show(&self, id: i32, title: &str, body: &str) -> Result<(), String> {
        self.0
            .notification()
            .builder()
            .id(id)
            .title(title)
            .body(body)
            .show()
            .map_err(|e| e.to_string())
    }
}

/// 웹뷰: 이 창에 승인 요청 `request` 가 왔다(`src/mcp/approval-native.ts`). `machine` 은 그 요청을 낸 허브의 머신(이 Desktop 이면
/// 없음).
#[tauri::command]
pub async fn mcp_approval_notify<R: Runtime>(
    webview: Webview<R>,
    notices: State<'_, ApprovalNotices>,
    request: u64,
    machine: Option<String>,
    title: String,
    body: String,
) -> Result<(), ()> {
    let in_front = crate::ipc::in_front(&webview);
    let notifier = PluginNotifier(webview.app_handle().clone());
    notices.announce(
        Arrival {
            window: webview.label(),
            in_front,
            request,
            machine: machine.as_deref(),
            title: &title,
            body: &body,
        },
        &notifier,
        || {
            let window = webview.window();
            if let Err(error) = window.request_user_attention(Some(UserAttentionType::Critical)) {
                tracing::warn!(%error, "could not ask for attention for an approval request");
            }
        },
    );
    Ok(())
}

/// 탭의 웹뷰: 듣는 탭이 없는 요청이 늘었다(`src/mcp/waiting.ts`). 글에는 프로젝트 · 에이전트 · 툴의 이름이 없다 — 프로젝트 탭은 수만 안다.
#[tauri::command]
pub async fn mcp_waiting_notify<R: Runtime>(
    webview: Webview<R>,
    notices: State<'_, ApprovalNotices>,
    title: String,
    body: String,
) -> Result<(), ()> {
    let app = webview.app_handle();
    let in_front = app.webviews().values().any(|w| {
        matches!(
            crate::windows::WindowKind::of_label(w.label()),
            Some(crate::windows::WindowKind::Welcome | crate::windows::WindowKind::Project)
        ) && crate::ipc::in_front(w)
    });
    let notifier = PluginNotifier(app.clone());
    notices.announce_unheard(in_front, &title, &body, &notifier, || {
        let window = webview.window();
        if let Err(error) = window.request_user_attention(Some(UserAttentionType::Critical)) {
            tracing::warn!(%error, "could not ask for attention for a waiting request");
        }
    });
    Ok(())
}

/// 알림을 누르면 그 창을 앞으로 가져오고 다이얼로그를 다시 열게 한다. 앱 setup 에서 한 번 부른다.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let registered = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let Some(id) = performed.notification().map(|n| n.id()) else {
            return;
        };
        // 이 콜백이 어느 스레드에서 오는지 정해져 있지 않다 — 탭을 보이는 일은 메인 스레드를 기다리므로 넘긴다.
        let handle = handle.clone();
        tauri::async_runtime::spawn_blocking(move || open_tapped(&handle, id));
    });
    if let Err(error) = registered {
        tracing::warn!(%error, "could not listen for clicks on approval notifications");
    }
}

/// 누른 알림 `id` 의 탭을 보이고(다른 창에 있으면 그 창을 앞으로) 그 다이얼로그를 다시 열게 한다. 탭을 보이면 [`ApprovalNotices::focused`]
/// 가 그 알림을 잊으므로 요청을 먼저 꺼낸다.
pub(crate) fn open_tapped<R: Runtime>(app: &AppHandle<R>, id: i32) {
    let notices = app.state::<ApprovalNotices>();
    if notices.tapped_unheard(id) {
        if let Err(error) = crate::tabs::open_overview(app) {
            tracing::warn!(%error, "could not open the overview");
        }
        return;
    }
    let Some((label, request)) = notices.tapped(id) else {
        return;
    };
    if let Err(error) = crate::tabs::reveal(app, &label) {
        tracing::warn!(%error, "could not bring the approval's tab forward");
    }
    if let Err(error) = app.emit_to(label.as_str(), REVEAL_EVENT, request) {
        tracing::warn!(%error, "could not reopen the approval dialog");
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;

    /// 가짜 알림: 권한과 실패를 정하고, 낸 알림을 모은다.
    struct FakeNotifier {
        permitted: bool,
        fails: bool,
        shown: RefCell<Vec<(i32, String, String)>>,
    }

    impl FakeNotifier {
        fn new(permitted: bool) -> Self {
            Self {
                permitted,
                fails: false,
                shown: RefCell::default(),
            }
        }
    }

    impl Notifier for FakeNotifier {
        fn permitted(&self) -> bool {
            self.permitted
        }

        fn show(&self, id: i32, title: &str, body: &str) -> Result<(), String> {
            if self.fails {
                return Err("no notification server".into());
            }
            self.shown
                .borrow_mut()
                .push((id, title.to_owned(), body.to_owned()));
            Ok(())
        }
    }

    fn announce(
        notices: &ApprovalNotices,
        window: &str,
        in_front: bool,
        request: u64,
        notifier: &FakeNotifier,
        attention: &Cell<u32>,
    ) -> Notice {
        announce_from(
            notices, window, in_front, request, None, notifier, attention,
        )
    }

    /// 듣는 탭이 없는 요청은 웹뷰마다 알려 와도 앱에 한 번이고, 창이 앞에 왔다 가면 다시 알린다.
    #[test]
    fn an_unheard_request_is_announced_once_for_the_whole_app() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier::new(true);
        let attention = Cell::new(0);
        let arrive = |in_front| {
            notices.announce_unheard(in_front, "t", "b", &notifier, || {
                attention.set(attention.get() + 1);
            })
        };
        assert_eq!(arrive(true), Notice::InFront);
        assert_eq!(arrive(false), Notice::Notified);
        assert_eq!(arrive(false), Notice::AlreadyAnnounced);
        assert_eq!((notifier.shown.borrow().len(), attention.get()), (1, 1));
        let id = notifier.shown.borrow()[0].0;
        notices.focused("project-a");
        assert!(
            notices.tapped_unheard(id),
            "누름보다 창이 먼저 앞에 와도 연다"
        );
        assert!(!notices.tapped_unheard(id + 1));
        assert_eq!(notices.tapped(id), None);
        assert_eq!(arrive(false), Notice::Notified);
    }

    fn announce_from(
        notices: &ApprovalNotices,
        window: &str,
        in_front: bool,
        request: u64,
        machine: Option<&str>,
        notifier: &FakeNotifier,
        attention: &Cell<u32>,
    ) -> Notice {
        notices.announce(
            Arrival {
                window,
                in_front,
                request,
                machine,
                title: "Pitwall approval request",
                body: "agent is waiting for approval of fake_write",
            },
            notifier,
            || attention.set(attention.get() + 1),
        )
    }

    #[test]
    fn a_window_in_front_gets_no_notification() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier::new(true);
        let attention = Cell::new(0);
        assert_eq!(
            announce(&notices, "project-1", true, 1, &notifier, &attention),
            Notice::InFront
        );
        assert!(notifier.shown.borrow().is_empty());
        assert_eq!(attention.get(), 0);
    }

    #[test]
    fn a_window_not_in_front_is_notified_and_asks_for_attention_once_until_it_comes_to_the_front() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier::new(true);
        let attention = Cell::new(0);
        assert_eq!(
            announce(&notices, "project-1", false, 1, &notifier, &attention),
            Notice::Notified
        );
        assert_eq!(attention.get(), 1, "알림과 함께 주의 요청");
        let shown = notifier.shown.borrow().clone();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].1, "Pitwall approval request");
        assert_eq!(shown[0].2, "agent is waiting for approval of fake_write");
        // 누르면 그 창과 요청.
        assert_eq!(
            notices.tapped(shown[0].0),
            Some((
                "project-1".into(),
                ApprovalReveal {
                    request: 1,
                    machine: None
                }
            ))
        );
        // 앞에 오기 전의 다음 요청은 알리지 않는다. 다른 창은 따로 센다.
        assert_eq!(
            announce(&notices, "project-1", false, 2, &notifier, &attention),
            Notice::AlreadyAnnounced
        );
        assert_eq!(
            announce(&notices, "welcome", false, 3, &notifier, &attention),
            Notice::Notified
        );
        assert_eq!(notifier.shown.borrow().len(), 2);
        // 앞에 왔다 가면 다시 알린다.
        notices.focused("project-1");
        assert_eq!(
            notices.tapped(shown[0].0),
            None,
            "앞에 온 창의 알림은 잊는다"
        );
        assert_eq!(
            announce(&notices, "project-1", false, 4, &notifier, &attention),
            Notice::Notified
        );
        assert_eq!(notifier.shown.borrow().len(), 3);
        assert_eq!(
            attention.get(),
            3,
            "알림마다 주의 요청도 — 앞에 오기 전의 둘째 요청은 둘 다 없다"
        );
    }

    #[test]
    fn without_permission_the_window_asks_for_attention() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier::new(false);
        let attention = Cell::new(0);
        assert_eq!(
            announce(&notices, "project-1", false, 1, &notifier, &attention),
            Notice::Attention
        );
        assert!(notifier.shown.borrow().is_empty());
        assert_eq!(attention.get(), 1);
        assert_eq!(
            announce(&notices, "project-1", false, 2, &notifier, &attention),
            Notice::AlreadyAnnounced
        );
        assert_eq!(attention.get(), 1);
    }

    #[test]
    fn a_failed_notification_falls_back_to_attention() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier {
            fails: true,
            ..FakeNotifier::new(true)
        };
        let attention = Cell::new(0);
        assert_eq!(
            announce(&notices, "project-1", false, 1, &notifier, &attention),
            Notice::Attention
        );
        assert_eq!(attention.get(), 1);
    }

    /// 알림 표에 머신이 있다(18-m7-plan M7-29): 다른 머신 Relay 의 허브가 낸 요청의 알림을 누르면 그 머신과 요청 id 가 함께 간다 —
    /// 같은 id 의 이 Desktop 허브 요청과 갈린다. payload 는 웹뷰가 읽는 꼴(`{ request, machine }`, 이 Desktop 이면 `null`)이다.
    #[test]
    fn a_tapped_notice_carries_the_machine_of_its_hub() {
        let notices = ApprovalNotices::default();
        let notifier = FakeNotifier::new(true);
        let attention = Cell::new(0);
        let mini = "SHA256:mini";
        assert_eq!(
            announce_from(
                &notices,
                "project-1",
                false,
                1,
                Some(mini),
                &notifier,
                &attention
            ),
            Notice::Notified
        );
        assert_eq!(
            announce_from(&notices, "project-2", false, 1, None, &notifier, &attention),
            Notice::Notified
        );
        let shown = notifier.shown.borrow().clone();
        let (_, remote) = notices.tapped(shown[0].0).unwrap();
        let (_, local) = notices.tapped(shown[1].0).unwrap();
        assert_eq!(
            serde_json::to_value(&remote).unwrap(),
            serde_json::json!({"request": 1, "machine": mini})
        );
        assert_eq!(
            serde_json::to_value(&local).unwrap(),
            serde_json::json!({"request": 1, "machine": null})
        );
    }

    #[test]
    fn the_notice_text_marks_invisible_characters_and_is_bounded() {
        assert_eq!(
            clean("claude\u{200B}code\u{202E}\nx"),
            "claude\u{FFFD}code\u{FFFD}\u{FFFD}x"
        );
        let long = "a".repeat(NOTICE_CHARS + 5);
        let cleaned = clean(&long);
        assert_eq!(cleaned.chars().count(), NOTICE_CHARS + 1);
        assert!(cleaned.ends_with('…'));
        assert_eq!(clean(&"a".repeat(NOTICE_CHARS)), "a".repeat(NOTICE_CHARS));
    }
}
