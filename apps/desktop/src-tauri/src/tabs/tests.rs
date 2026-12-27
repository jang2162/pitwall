//! 탭 계층의 시험(MockRuntime). 진짜 앱처럼 `ipc::install` 로 명령 · 이벤트를 걸고 웹뷰가 부르는 명령은 IPC 로 부른다. mock 런타임은 창을
//! 없애도 `Destroyed` 를 내지 않고 창 제목 · 포커스를 기억하지 않는다 — 창 이벤트는 앱에 건 것과 같은 처리기를 직접 부르고, 제목은
//! [`titled`] 로 적는다.

use std::sync::Arc;
use std::time::Instant;

use pw_core::config::AppPaths;
use pw_core::registry::NewProject;
use pw_core::{EventBus, HostRouter, LocalHost};
use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, Listener};

use super::*;
use crate::launch::Launch;
use crate::windows::FileWindows;

mod popout;

thread_local! {
    /// 이 스레드에서 단 창 제목(창 label, 제목).
    static TITLES: std::cell::RefCell<Vec<(String, String)>> = const { std::cell::RefCell::new(Vec::new()) };
    /// 이 스레드에서 옮기다 실패해 치운 창. mock 은 창을 없애도 매니저에 남긴다.
    static DISCARDED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub(super) fn discarded(window: &str) {
    DISCARDED.with(|d| d.borrow_mut().push(window.to_owned()));
}

pub(super) fn titled(window: &str, title: &str) {
    TITLES.with(|t| t.borrow_mut().push((window.to_owned(), title.to_owned())));
}

/// 앱이 없앤 에디터 탭의 새 창. mock 은 창을 없애도 매니저에 남긴다.
static POPOUTS_DESTROYED: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub(super) fn popout_destroyed(window: &str) {
    POPOUTS_DESTROYED.lock().unwrap().push(window.to_owned());
}

fn take_titles() -> Vec<(String, String)> {
    TITLES.with(|t| std::mem::take(&mut *t.borrow_mut()))
}

impl NativeQuestion {
    fn names(&self) -> Vec<String> {
        self.runs.iter().map(|run| run.name.clone()).collect()
    }
}

struct Fixture {
    app: App<MockRuntime>,
    registry: Registry,
    base: PathBuf,
    /// 웹뷰에 간 닫기 요청(payload).
    asks: mpsc::Receiver<Value>,
    _tmp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self::on(tempfile::tempdir().unwrap())
    }

    /// 같은 폴더로 다시 만들면 앱을 다시 띄운 것이다.
    fn on(tmp: tempfile::TempDir) -> Self {
        let base = pw_core::registry::path::simplify(std::fs::canonicalize(tmp.path()).unwrap());
        let paths = AppPaths::under(&base.join("app"));
        let registry = Registry::new(
            paths.clone(),
            None,
            EventBus::new(pw_core::bus::DEFAULT_CAPACITY),
        );
        let router = Arc::new(HostRouter::new());
        router
            .add_host(Arc::new(LocalHost::new(crate::LOCAL_HOST_ID)))
            .unwrap();
        let app = ipc::install(mock_builder(), router)
            .manage(Launch::new(Some(registry.clone())))
            .manage(Tabs::new(paths.data.join("session.json")))
            .manage(PendingOpens::default())
            .manage(FileWindows::default())
            .manage(crate::full_screen::FullScreen::default())
            .manage(pw_mcp::sessions::Sessions::new())
            .build(mock_context(noop_assets()))
            .unwrap();
        let (tx, asks) = mpsc::channel();
        app.listen_any(contract::CLOSE_REQUESTED_EVENT, move |event| {
            let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
        });
        Self {
            app,
            registry,
            base,
            asks,
            _tmp: tmp,
        }
    }

    fn restart(self) -> Self {
        save_now(self.handle());
        let Self { app, _tmp, .. } = self;
        drop(app);
        Self::on(_tmp)
    }

    fn handle(&self) -> &AppHandle<MockRuntime> {
        self.app.handle()
    }

    fn tabs(&self) -> tauri::State<'_, Tabs> {
        self.app.state()
    }

    /// 프로젝트를 등록한다. id 를 돌려준다.
    fn project(&self, name: &str) -> String {
        let root = self.base.join(name);
        std::fs::create_dir_all(&root).unwrap();
        self.registry
            .create(NewProject {
                root,
                ..NewProject::default()
            })
            .unwrap()
            .id
    }

    /// 등록하고 사람이 연다. 탭 id 를 돌려준다.
    fn open(&self, name: &str) -> String {
        let id = self.project(name);
        self.open_id(&id, Activation::Front);
        windows::project_label(&id)
    }

    fn open_id(&self, id: &str, activation: Activation) -> bool {
        launch::open_project_as(self.handle(), id, &ProjectOpen::default(), activation).unwrap()
    }

    /// 창마다의 (탭 줄, 보이는 탭).
    fn layout(&self) -> Vec<(Vec<String>, String)> {
        self.tabs()
            .model()
            .windows
            .iter()
            .map(|w| {
                (
                    w.tabs.iter().map(|t| t.id.clone()).collect(),
                    w.active.clone(),
                )
            })
            .collect()
    }

    fn window_labels(&self) -> Vec<String> {
        self.tabs()
            .model()
            .windows
            .iter()
            .map(|w| w.label.clone())
            .collect()
    }

    fn webviews(&self) -> Vec<String> {
        let mut labels: Vec<String> = self.app.webviews().into_keys().collect();
        labels.sort();
        labels
    }

    fn webview(&self, id: &str) -> Webview<MockRuntime> {
        self.app.get_webview(id).expect("the tab's webview")
    }

    /// 웹뷰가 부르는 명령.
    fn invoke(&self, from: &str, cmd: &str, args: Value) -> Result<Value, Value> {
        invoke(&self.webview(from), cmd, args)
    }

    /// 닫기 요청에 답하는 탭으로 만든다.
    fn guard(&self, id: &str) {
        self.invoke(id, "tabs_guard_close", json!({})).unwrap();
    }

    fn next_ask(&self) -> Value {
        self.asks
            .recv_timeout(Duration::from_secs(10))
            .expect("the tab was not asked to close")
    }

    /// 웹뷰가 물음을 받았다고 알린다. 돌려주는 값은 그 요청이 아직 살아 있는가.
    fn ack(&self, id: &str, ask: &Value) -> bool {
        let args = json!({ "request": ask["request"] });
        self.invoke(id, "tabs_ack_close", args).unwrap() == json!(true)
    }

    /// 받음을 기다리는 시간이 지났다.
    fn time_out(&self, id: &str, ask: &Value) {
        self.time_out_round(id, ask, 0);
    }

    /// `round` 번째 기다림의 시간이 지났다(사람이 같은 닫기를 다시 요청하면 하나씩 커진다).
    fn time_out_round(&self, id: &str, ask: &Value, round: u32) {
        ack_due(self.handle(), id, ask["request"].as_u64().unwrap(), round);
    }

    /// 멈춘 탭을 두고 네이티브로 물은 것.
    fn hung_questions(&self) -> Vec<(String, NativeAnswer)> {
        self.questions()
            .into_iter()
            .inspect(|(question, _)| assert_eq!(question.text, "tab-hung"))
            .map(|(question, answer)| (question.tab, answer))
            .collect()
    }

    fn questions(&self) -> Vec<(NativeQuestion, NativeAnswer)> {
        std::mem::take(&mut *self.tabs().questions.lock().unwrap())
    }

    /// 실행이 남은 탭을 닫겠느냐고 네이티브로 물을 때까지 기다린다.
    fn runs_question(&self) -> (NativeQuestion, NativeAnswer) {
        self.until("nobody was asked about the runs", || {
            !self.tabs().questions.lock().unwrap().is_empty()
        });
        let mut questions = self.questions();
        assert_eq!(questions.len(), 1);
        let asked = questions.remove(0);
        assert_eq!(asked.0.text, "tab-runs");
        asked
    }

    fn answer(&self, id: &str, ask: &Value, close: bool) {
        self.invoke(
            id,
            "tabs_answer_close",
            json!({ "request": ask["request"], "close": close }),
        )
        .unwrap();
    }

    fn new_window(&self) -> String {
        let id = open_new_tab(self.handle(), &NewTabIn::NewWindow).unwrap();
        let model = self.tabs();
        let model = model.model();
        model.window_of(&id).unwrap().label.clone()
    }

    /// 다른 스레드로 넘긴 일([`later`])의 결과를 기다린다.
    fn until(&self, what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// `get_ipc_response` 는 `AsRef<Webview>` 를 받는데 `Webview` 자신은 아니다.
struct Caller(Webview<MockRuntime>);

impl AsRef<Webview<MockRuntime>> for Caller {
    fn as_ref(&self) -> &Webview<MockRuntime> {
        &self.0
    }
}

fn invoke(webview: &Webview<MockRuntime>, cmd: &str, args: Value) -> Result<Value, Value> {
    get_ipc_response(
        &Caller(webview.clone()),
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            // 앱 페이지의 주소(ipc.rs 시험의 `invoke` 와 같은 분기).
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<Value>().unwrap())
}

fn strings(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|s| (*s).to_owned()).collect()
}

fn into(window: &str) -> MoveTo {
    MoveTo::Window {
        label: window.to_owned(),
        index: None,
    }
}

// ── 열기 ──────────────────────────────────────────────────────────────────

#[test]
fn projects_open_as_tabs_of_one_window_and_a_project_has_one_tab() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    assert_eq!(f.layout(), [(strings(&[&a, &b]), b.clone())]);
    assert_eq!(f.app.windows().len(), 1);
    // 다시 열면 그 탭을 보인다 — 웹뷰도 탭도 늘지 않는다.
    let id = windows::project_of_label(&a).unwrap();
    assert!(!f.open_id(id, Activation::Front));
    assert_eq!(f.layout(), [(strings(&[&a, &b]), a.clone())]);
    assert_eq!(f.webviews().len(), 2);
}

/// 다른 창에 있는 프로젝트를 열면 그 창의 그 탭으로 간다. 새 탭은 마지막으로 앞에 있던 창에 든다.
#[test]
fn a_project_open_in_another_window_is_shown_there() {
    let f = Fixture::new();
    let a = f.open("a");
    let b = f.open("b");
    f.new_window();
    let c = f.open("c");
    let new_tab = "welcome-1".to_owned();
    assert_eq!(
        f.layout(),
        [
            (strings(&[&a, &b]), b.clone()),
            (vec![new_tab.clone(), c.clone()], c.clone())
        ]
    );
    f.open_id(windows::project_of_label(&a).unwrap(), Activation::Front);
    assert_eq!(
        f.layout(),
        [
            (strings(&[&a, &b]), a.clone()),
            (vec![new_tab, c.clone()], c)
        ]
    );
    assert!(windows::tests::was_focused(&a));
}

/// 에이전트의 열기는 뒤 탭으로 연다 — 보이는 탭도 앞의 창도 그대로다.
#[test]
fn a_background_open_leaves_the_shown_tab() {
    let f = Fixture::new();
    let a = f.open("a");
    let b = f.project("b");
    assert!(f.open_id(&b, Activation::Background));
    let b = windows::project_label(&b);
    assert_eq!(f.layout(), [(strings(&[&a, &b]), a)]);
    assert!(!windows::tests::was_focused(&b));
}

/// 에이전트의 `project_open` 은 뜨지 않은 탭 · 뒤 탭 · 다른 창의 탭 · 새 프로젝트 가운데 무엇을 열든 어느 창의 보이는 탭도 앞의 창도
/// 바꾸지 않는다. 앞에 온 적이 없으니 「드는 창」 도 그대로다.
#[test]
fn an_agents_open_never_changes_what_a_person_sees() {
    use pw_core::open::{OpenRequest, OpenedIn, Opener as _};
    let f = Fixture::new();
    let (unloaded, back) = (f.open("unloaded"), f.open("back"));
    let front = f.open("front");
    let f = f.restart();
    restore(f.handle(), Some(&f.registry));
    f.invoke(&front, "tabs_show", json!({ "tab": back }))
        .unwrap();
    f.invoke(&back, "tabs_show", json!({ "tab": front }))
        .unwrap();
    f.new_window();
    let other = f.open("other");
    let before = f.layout();
    let opener = crate::agent_open::WindowOpener::new(f.handle().clone());
    let open = |id: &str| {
        opener
            .open(&OpenRequest {
                project_id: windows::project_of_label(id).unwrap().to_owned(),
                worktree: None,
                file: None,
                line: None,
                column: None,
            })
            .unwrap()
    };
    let fresh = windows::project_label(&f.project("fresh"));
    let raised = || {
        [&unloaded, &back, &front, &fresh]
            .map(|id| windows::tests::times_focused(id))
            .to_vec()
    };
    let was = raised();
    assert_eq!(open(&unloaded), OpenedIn::NewWindow);
    assert_eq!(open(&back), OpenedIn::ExistingWindow);
    assert_eq!(open(&front), OpenedIn::ExistingWindow);
    assert_eq!(open(&fresh), OpenedIn::NewWindow);
    assert_eq!(raised(), was, "창을 앞으로 가져왔다");
    let after = f.layout();
    assert_eq!(after[0], before[0]);
    assert_eq!(after[1].1, other, "보이는 탭이 바뀌었다");
    assert_eq!(after[1].0.last(), Some(&fresh));
    // 창이 하나도 없으면 포커스 없이 만든다.
    let f = Fixture::new();
    let id = f.project("alone");
    assert!(f.open_id(&id, Activation::Background));
    let tab = windows::project_label(&id);
    assert_eq!(windows::tests::built_focus(&tab), [false]);
    assert!(!windows::tests::was_focused(&tab));
}

/// 승인 알림을 누르면 다른 창의 숨은 탭이어도 그 탭이 보이고 그 창이 앞에 오고, 그 탭에만 다이얼로그를 열라고 알린다.
#[test]
fn tapping_an_approval_notification_shows_its_tab() {
    use crate::approval_notice::{
        ApprovalNotices, Arrival, Notice, Notifier, REVEAL_EVENT, open_tapped,
    };
    struct Shown(std::cell::Cell<i32>);
    impl Notifier for Shown {
        fn permitted(&self) -> bool {
            true
        }
        fn show(&self, id: i32, _: &str, _: &str) -> Result<(), String> {
            self.0.set(id);
            Ok(())
        }
    }
    let f = Fixture::new();
    f.app.manage(ApprovalNotices::default());
    let (a, b) = (f.open("a"), f.open("b"));
    f.new_window();
    let c = f.open("c");
    let (tx, heard) = mpsc::channel();
    for tab in [&a, &b, &c] {
        let (tx, tab) = (tx.clone(), tab.clone());
        f.webview(&tab.clone()).listen(REVEAL_EVENT, move |event| {
            let _ = tx.send((tab.clone(), event.payload().to_owned()));
        });
    }
    let shown = Shown(std::cell::Cell::new(0));
    let arrival = Arrival {
        window: &a,
        in_front: ipc::in_front(&f.webview(&a)),
        request: 7,
        machine: None,
        title: "t",
        body: "b",
    };
    let notice = f
        .app
        .state::<ApprovalNotices>()
        .announce(arrival, &shown, || {});
    assert_eq!(notice, Notice::Notified);
    let raised = windows::tests::times_focused(&a);

    open_tapped(f.handle(), shown.0.get());
    let layout = f.layout();
    assert_eq!((&layout[0].1, &layout[1].1), (&a, &c));
    assert_eq!(windows::tests::times_focused(&a), raised + 1);
    assert_eq!(
        heard.try_iter().collect::<Vec<_>>(),
        [(a, r#"{"request":7,"machine":null}"#.to_owned())]
    );
}

/// 현황은 드는 창에 하나다: 있는 새 탭 화면으로 가서 현황을 보이라고 알리고, 없으면 연다. 듣는 탭이 없는 요청의 알림을 눌러도 같다.
#[test]
fn the_overview_goes_to_the_new_tab_that_is_already_open() {
    use crate::approval_notice::{ApprovalNotices, Notifier, open_tapped};
    use contract::OVERVIEW_EVENT;
    struct Quiet;
    impl Notifier for Quiet {
        fn permitted(&self) -> bool {
            true
        }
        fn show(&self, _: i32, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
    }
    let f = Fixture::new();
    f.app.manage(ApprovalNotices::default());
    let a = f.open("a");
    f.invoke(&a, "tabs_overview", json!({})).unwrap();
    let with_new = |active: &str| [(strings(&[&a, "welcome-1"]), active.to_owned())];
    assert_eq!(f.layout(), with_new("welcome-1"));
    let (tx, heard) = mpsc::channel();
    f.webview("welcome-1").listen(OVERVIEW_EVENT, move |_| {
        let _ = tx.send(());
    });
    f.invoke(&a, "tabs_show", json!({ "tab": a })).unwrap();
    f.invoke(&a, "tabs_overview", json!({})).unwrap();
    assert_eq!(f.layout(), with_new("welcome-1"));
    assert_eq!(heard.try_iter().count(), 1);

    f.invoke(&a, "tabs_show", json!({ "tab": a })).unwrap();
    let notices = f.app.state::<ApprovalNotices>();
    notices.announce_unheard(false, "t", "b", &Quiet, || {});
    open_tapped(f.handle(), 1);
    assert_eq!(f.layout(), with_new("welcome-1"));
    assert_eq!(heard.try_iter().count(), 1);
}

/// 새 탭 화면에서 고른 프로젝트는 그 자리에 든다. 옛 웹뷰는 남지 않는다.
#[test]
fn a_new_tab_becomes_the_project_in_place() {
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    let c = f.open("c");
    let b = f.project("b");
    f.invoke(
        "welcome-1",
        "tabs_open_here",
        json!({ "projectId": b, "file": "/x", "line": 3 }),
    )
    .unwrap();
    let b = windows::project_label(&b);
    assert_eq!(f.layout(), [(strings(&[&a, &b, &c]), b.clone())]);
    let mut all = strings(&[&a, &b, &c]);
    all.sort();
    assert_eq!(f.webviews(), all);
    let queued = f.app.state::<PendingOpens>().take(&b);
    assert_eq!(queued[0].file.as_deref(), Some("/x"));
}

/// 이미 열린 프로젝트를 고르면 그 탭으로 간다. 새 탭 화면은 그 창에 다른 탭이 있을 때만 닫는다.
#[test]
fn picking_an_open_project_closes_the_new_tab_only_when_its_window_has_others() {
    let f = Fixture::new();
    let a = f.open("a");
    let project = json!({ "projectId": windows::project_of_label(&a).unwrap() });
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    f.invoke("welcome-1", "tabs_open_here", project.clone())
        .unwrap();
    assert_eq!(f.layout(), [(strings(&[&a]), a.clone())]);
    // 다른 창의 하나뿐인 새 탭 화면은 남는다.
    f.new_window();
    f.invoke("welcome-2", "tabs_open_here", project).unwrap();
    assert_eq!(
        f.layout(),
        [
            (strings(&[&a]), a.clone()),
            (strings(&["welcome-2"]), "welcome-2".to_owned())
        ]
    );
}

/// 여는 사이 새 탭 화면을 닫은 것은 그만둔 것이다 — 다른 자리에 열거나 이미 열린 탭으로 끌고 가지 않는다. 그 화면에서 먼저 고른 프로젝트가
/// 자리를 받은 것은 닫은 것이 아니다.
#[test]
fn a_project_is_not_opened_when_its_new_tab_was_closed_meanwhile() {
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    let place = |tab: &str| Place::Instead {
        tab: tab.to_owned(),
        always_close: false,
    };
    let open = |id: &str, tab: &str| {
        let (open, place) = (ProjectOpen::default(), place(tab));
        launch::open_project_at(f.handle(), id, &open, Activation::Front, &place).unwrap()
    };
    let (b, c) = (f.project("b"), f.project("c"));
    open(&b, "welcome-1");
    open(&c, "welcome-1");
    let (b, c) = (windows::project_label(&b), windows::project_label(&c));
    let before = [(strings(&[&a, &b, &c]), c.clone())];
    assert_eq!(f.layout(), before);

    f.invoke(&a, "tabs_new", json!({})).unwrap();
    remove(f.handle(), "welcome-2", CloseReason::Tab);
    let d = f.project("d");
    assert!(!open(&d, "welcome-2"));
    assert!(!open(windows::project_of_label(&a).unwrap(), "welcome-2"));
    assert_eq!(f.layout(), before);
    assert!(
        f.registry.get(&d).unwrap().opened_at.is_none(),
        "연 것으로 적지 않는다"
    );
}

/// 먼저 고른 프로젝트가 이미 다른 탭에 열려 있어 새 탭 화면이 닫힌 것도 자리를 내준 것이다 — 잇달아 고른 둘째는 열린다.
#[test]
fn a_second_pick_opens_after_the_first_went_to_its_open_tab() {
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    let place = Place::Instead {
        tab: "welcome-1".into(),
        always_close: false,
    };
    let open = |id: &str| {
        let open = ProjectOpen::default();
        launch::open_project_at(f.handle(), id, &open, Activation::Front, &place).unwrap()
    };
    open(windows::project_of_label(&a).unwrap());
    assert_eq!(f.layout(), [(strings(&[&a]), a.clone())]);
    let c = f.project("c");
    assert!(open(&c));
    let c = windows::project_label(&c);
    assert_eq!(f.layout(), [(strings(&[&a, &c]), c)]);
}

/// 프로젝트를 띄우지 못해 되돌아온 새 탭 화면은 자리를 내준 것이 아니다 — 다시 여는 사이 닫으면 열지 않는다.
#[test]
fn a_new_tab_that_came_back_can_still_be_closed_to_give_up() {
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    let place = Place::Instead {
        tab: "welcome-1".into(),
        always_close: false,
    };
    let open = |id: &str| {
        let open = ProjectOpen::default();
        launch::open_project_at(f.handle(), id, &open, Activation::Front, &place)
    };
    let (b, c) = (f.project("b"), f.project("c"));
    // 같은 label 의 웹뷰가 이미 있어 띄울 수 없다.
    let label = windows::project_label(&b);
    tauri::WebviewWindowBuilder::new(&f.app, &label, WebviewUrl::default())
        .build()
        .unwrap();
    assert!(open(&b).is_err());
    assert_eq!(f.layout()[0].0, strings(&[&a, "welcome-1"]));
    remove(f.handle(), "welcome-1", CloseReason::Tab);
    assert!(!open(&c).unwrap());
    assert_eq!(f.layout(), [(strings(&[&a]), a)]);
}

// ── 마지막 탭의 규칙 ─────────────────────────────────────────────────────

fn close(f: &Fixture, from: &str, tabs: &[&str]) {
    f.invoke(from, "tabs_close", json!({ "tabs": tabs }))
        .unwrap();
}

/// 탭이 스스로 닫고, 물음에 닫아도 된다고 답한다.
fn close_agreeing(f: &Fixture, tab: &str) {
    f.guard(tab);
    close(f, tab, &[tab]);
    f.answer(tab, &f.next_ask(), true);
}

#[test]
fn closing_the_last_project_tab_of_the_last_window_leaves_a_new_tab() {
    let f = Fixture::new();
    let a = f.open("a");
    close(&f, &a, &[&a]);
    assert_eq!(
        f.layout(),
        [(strings(&["welcome-1"]), "welcome-1".to_owned())]
    );
    assert_eq!(f.webviews(), ["welcome-1"]);
}

#[test]
fn closing_the_last_tab_closes_the_window_when_there_is_another() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    close(&f, &a, &[&a]);
    assert_eq!(
        f.layout(),
        [(strings(&["welcome-1"]), "welcome-1".to_owned())]
    );
    assert_eq!(f.webviews(), ["welcome-1"]);
}

#[test]
fn closing_a_lone_new_tab_closes_the_last_window() {
    let f = Fixture::new();
    f.new_window();
    close(&f, "welcome-1", &["welcome-1"]);
    assert_eq!(f.layout(), []);
    assert_eq!(f.webviews(), Vec::<String>::new());
}

/// 보이는 탭을 닫으면 바로 앞에 보던 탭으로 돌아가고, 없으면 오른쪽 탭이다.
#[test]
fn closing_the_shown_tab_returns_to_the_one_before_it() {
    let f = Fixture::new();
    let (a, b, c) = (f.open("a"), f.open("b"), f.open("c"));
    f.invoke(&c, "tabs_show", json!({ "tab": a })).unwrap();
    close(&f, &a, &[&a]);
    assert_eq!(f.layout(), [(strings(&[&b, &c]), c.clone())]);
    f.invoke(&c, "tabs_show", json!({ "tab": b })).unwrap();
    // 숨은 탭을 닫아도 보이는 탭은 그대로다.
    close(&f, &b, &[&c]);
    assert_eq!(f.layout(), [(strings(&[&b]), b)]);
}

// ── 닫을 때의 정리 ───────────────────────────────────────────────────────

struct StubRun(pw_run::runs::RunOutput);

impl pw_run::runs::RunKind for StubRun {
    fn kind(&self) -> &'static str {
        "stub"
    }
    fn stop(&self) {
        self.0.exited(pw_run::runs::RunExit::default());
    }
}

struct TestRuns(pw_run::runs::Runs);

impl TestRuns {
    fn new() -> Self {
        Self(pw_run::runs::Runs::new(Arc::new(pw_runtime::Runtime::new(
            pw_runtime::LoginShell::new(None, Duration::from_secs(1)),
        ))))
    }

    fn start(&self, project: &str) -> String {
        self.start_named(project, "dev")
    }

    fn start_named(&self, project: &str, name: &str) -> String {
        let new = pw_run::runs::NewRun {
            project_id: project.to_owned(),
            config: "dev".into(),
            name: name.into(),
            launched_by: pw_run::runs::LaunchedBy::Window { window: None },
            worktree: None,
            cwd: None,
            profile: None,
            relaunch: pw_run::runs::Relaunch::None,
            size: (80, 24),
            restart_of: None,
            meta: pw_run::runs::RunMeta::default(),
        };
        self.0
            .start_kind(new, |output| {
                Ok(Arc::new(StubRun(output)) as Arc<dyn pw_run::runs::RunKind>)
            })
            .unwrap()
            .run_id
    }

    fn running(&self, project: &str, run: &str) -> bool {
        self.0.find(project, run).unwrap().state() == pw_run::runs::RunState::Running
    }
}

fn connect(f: &Fixture, tab: &str) {
    let page = f.invoke(tab, "rpc_page", json!({})).unwrap();
    f.invoke(
        tab,
        "rpc_connect",
        json!({ "target": { "hostId": "local" }, "channel": "__CHANNEL__:1", "page": page }),
    )
    .unwrap();
}

fn connections(f: &Fixture, tab: &str) -> usize {
    f.app.state::<ipc::IpcState>().connection_count(tab)
}

/// 프로젝트 없는 승인 요청이 지금 어느 웹뷰로 가는가(`listeners` 의 차례로).
fn approval_goes_to(f: &Fixture, listeners: &[&str]) -> usize {
    let approvals = f
        .app
        .state::<pw_mcp::sessions::Sessions>()
        .approvals()
        .clone();
    let mut heard: Vec<_> = listeners
        .iter()
        .map(|l| approvals.listen(None, Some(l), pw_mcp::approval::Connection::named(l)))
        .collect();
    tauri::async_runtime::block_on(async {
        let ask = approvals.ask(pw_mcp::approval::ApprovalAsk {
            project_id: None,
            machine: None,
            remember_machine: None,
            session: "s".into(),
            client: None,
            cli: false,
            tool: "fake".into(),
            tier: pw_rpc::Tier::Write,
            plan: pw_core::registry::plan::ToolPlan::builder(
                "test.write",
                pw_rpc::Tier::Write,
                &json!({}),
            )
            .build(),
            answers: vec![],
            remember: None,
            timeout: Duration::from_secs(10),
        });
        tokio::pin!(ask);
        let mut hear = heard.iter_mut().map(|l| Box::pin(l.recv()));
        let (mut first, mut second) = (hear.next().unwrap(), hear.next().unwrap());
        tokio::select! {
            _ = &mut ask => panic!("nobody was asked"),
            _ = &mut first => 0,
            _ = &mut second => 1,
        }
    })
}

/// 탭을 닫으면 그 웹뷰의 연결 · 실행 · 승인 순서가 정리된다. 다른 탭의 것은 그대로다. 탭 닫기 · 자리에서 바꾸기 · 창이 사라짐이 모두
/// 같은 정리를 지난다.
#[test]
fn a_tab_that_goes_away_takes_its_connections_runs_and_place_in_line() {
    for how in ["close", "replace", "window destroyed"] {
        let f = Fixture::new();
        let runs = TestRuns::new();
        let other = f.open("other");
        f.new_window();
        let tab = f.open("mine");
        // 묶음 저장본이 시험마다 새로라 id 는 겹치지 않는다.
        let (mine, theirs) = (
            windows::project_of_label(&tab).unwrap().to_owned(),
            windows::project_of_label(&other).unwrap().to_owned(),
        );
        let (my_run, their_run) = (runs.start(&mine), runs.start(&theirs));
        connect(&f, &tab);
        connect(&f, &other);
        for label in [&other, &tab] {
            ipc::came_forward(f.handle(), label);
        }
        assert_eq!(approval_goes_to(&f, &[&other, &tab]), 1);

        match how {
            "close" => close_agreeing(&f, &tab),
            "replace" => {
                let next = f.project("next");
                launch::open_project_at(
                    f.handle(),
                    &next,
                    &ProjectOpen::default(),
                    Activation::Front,
                    &Place::Instead {
                        tab: tab.clone(),
                        always_close: true,
                    },
                )
                .unwrap();
            }
            _ => {
                let window = f.webview(&tab).window();
                ipc::on_window_event(&window, &WindowEvent::Destroyed);
            }
        }
        assert!(!f.tabs().has(&tab), "{how}");
        assert_eq!(connections(&f, &tab), 0, "{how}");
        assert_eq!(connections(&f, &other), 1, "{how}");
        assert!(!runs.running(&mine, &my_run), "{how}");
        assert!(runs.running(&theirs, &their_run), "{how}");
        assert_eq!(approval_goes_to(&f, &[&other, &tab]), 0, "{how}");
    }
}

/// 연결을 열던 사이 닫힌 탭의 연결은 등록되지 않는다(살아 있는지는 자식 웹뷰로 본다).
#[test]
fn a_tab_webview_counts_as_alive_when_it_connects() {
    let f = Fixture::new();
    let a = f.open("a");
    connect(&f, &a);
    assert_eq!(connections(&f, &a), 1);
}

// ── 닫기 요청 ─────────────────────────────────────────────────────────────

/// 답하는 탭은 묻고 나서만 닫는다. 거절하면 남고, 그 뒤의 탭도 닫지 않는다 — 앞에 닫힌 탭은 닫힌 채다.
#[test]
fn a_tab_that_refuses_stays_and_stops_the_rest() {
    let f = Fixture::new();
    let (a, b, c) = (f.open("a"), f.open("b"), f.open("c"));
    f.guard(&b);
    close(&f, &a, &[&a, &b, &c]);
    let ask = f.next_ask();
    assert_eq!(ask["reason"], "tab");
    assert_eq!(f.layout()[0].0, strings(&[&b, &c]), "물은 탭에서 기다린다");
    // 다른 탭이 대신 답하지 못하고, 다른 번호의 답은 버린다.
    f.answer(&c, &ask, true);
    f.answer(&b, &json!({ "request": 999 }), true);
    assert_eq!(f.layout()[0].0, strings(&[&b, &c]));
    f.answer(&b, &ask, false);
    assert_eq!(
        f.layout(),
        [(strings(&[&b, &c]), b.clone())],
        "거절한 탭을 보인다"
    );
    // 다시 닫고 이번에는 받아들인다.
    close(&f, &b, &[&b, &c]);
    let ask = f.next_ask();
    f.answer(&b, &ask, true);
    assert_eq!(
        f.layout(),
        [(strings(&["welcome-1"]), "welcome-1".to_owned())]
    );
}

/// OS 의 창 닫기 요청은 Rust 가 막고 탭에 묻는다 — 막지 않으면 묻지 않고 창이 사라진다. 탭 창이 아니면 막지 않는다.
#[test]
fn a_window_close_request_is_held_until_its_tabs_answer() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&a);
    let window = f.window_labels()[0].clone();
    assert!(on_close_requested(f.handle(), &window));
    let ask = f.next_ask();
    assert_eq!(ask["reason"], "window");
    assert!(f.app.get_window(&window).is_some());
    assert_eq!(f.layout()[0].0, strings(&[&a, &b]));
    f.answer(&a, &ask, true);
    // 프로젝트 탭이 마지막이어도 새 탭 화면을 남기지 않고 창까지 닫는다.
    assert_eq!(f.layout(), []);
    assert_eq!(f.webviews(), Vec::<String>::new());

    windows::open_settings(f.handle()).unwrap();
    assert!(!on_close_requested(f.handle(), windows::SETTINGS_LABEL));
}

/// 탭만 열려 있을 때의 「종료」: 곧바로 끝내지 않고 탭에 묻는다(`webview_windows` 는 탭을 세지 않아 비어 있다). 거절하면 끝내기를 거둔다.
#[test]
fn quitting_asks_the_tabs_even_when_no_webview_window_is_open() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    assert!(f.app.webview_windows().is_empty());
    assert!(quit(f.handle()), "앱을 곧바로 끝내지 않는다");
    assert!(f.tabs().quitting());
    let ask = f.next_ask();
    assert_eq!(ask["reason"], "quit");
    f.answer(&a, &ask, false);
    assert!(!f.tabs().quitting());
    assert_eq!(f.layout(), [(strings(&[&a]), a.clone())]);

    // 창이 하나도 없으면 물을 것이 없다.
    assert!(!quit(Fixture::new().handle()));
}

/// 끝내며 탭이 하나씩 닫혀도 다음 실행은 끝내기 전의 탭을 되살린다. 거뒀으면 남은 것을 저장한다.
#[test]
fn quitting_keeps_the_session_from_before_the_tabs_closed() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&b);
    let projects = |f: &Fixture| f.tabs().model().session().windows[0].projects.clone();
    let id = |tab: &str| windows::project_of_label(tab).unwrap().to_owned();
    quit(f.handle());
    let ask = f.next_ask();
    assert_eq!(f.layout()[0].0, strings(&[&b]), "a 는 이미 닫혔다");
    assert_eq!(projects(&f), [id(&a), id(&b)]);
    f.answer(&b, &ask, false);
    assert_eq!(projects(&f), [id(&b)]);
}

/// 끝내는 중에 연 새 창은 끝내기가 묻지 않는다. 끝내는 중으로 남으면 그 뒤에 연 탭이 저장되지 않는다. 떠 있던 질문은 그 탭만 닫는다.
#[test]
fn a_new_window_while_quitting_withdraws_the_quit() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&a);
    f.guard(&b);
    quit(f.handle());
    let ask = f.next_ask();
    f.new_window();
    assert!(!f.tabs().quitting());
    f.answer(&a, &ask, true);
    assert_eq!(
        f.layout(),
        [
            (strings(&[&b]), b.clone()),
            (strings(&["welcome-1"]), "welcome-1".to_owned())
        ]
    );
    assert!(f.tabs().model().asked(&b).is_none(), "b 는 묻지 않는다");
    let c = f.open("c");
    let saved: Vec<String> = f
        .tabs()
        .model()
        .session()
        .windows
        .into_iter()
        .flat_map(|w| w.projects)
        .collect();
    for (tab, kept) in [(&a, false), (&b, true), (&c, true)] {
        let id = windows::project_of_label(tab).unwrap();
        assert_eq!(saved.iter().any(|p| p == id), kept, "{tab}");
    }
}

/// 같은 창의 새 탭도 같다 — 진행 중이던 창 전체의 닫기가 방금 연 탭을 닫지 않는다.
#[test]
fn a_new_tab_while_quitting_withdraws_the_quit() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&a);
    f.guard(&b);
    quit(f.handle());
    let ask = f.next_ask();
    let window = f.window_labels()[0].clone();
    let new = open_new_tab(f.handle(), &NewTabIn::Window(window)).unwrap();
    assert!(!f.tabs().quitting());
    f.answer(&a, &ask, true);
    assert_eq!(f.layout(), [(strings(&[&b, &new]), new.clone())]);
    assert!(f.tabs().model().asked(&b).is_none());
}

/// 탭 창이 모두 닫힌 뒤 다른 창이 끝내기를 붙들고 있을 때 연 프로젝트도 새 창에 든다.
#[test]
fn a_project_in_a_new_window_while_quitting_withdraws_the_quit() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    windows::open_settings(f.handle()).unwrap();
    quit(f.handle());
    let ask = f.next_ask();
    f.answer(&a, &ask, true);
    assert_eq!(f.layout(), []);
    assert!(f.tabs().quitting());
    let b = f.open("b");
    assert_eq!(f.layout(), [(strings(&[&b]), b.clone())]);
    assert!(!f.tabs().quitting());
}

/// 묻는 사이 페이지가 다시 읽히면 답은 오지 않는다 — 닫기를 거두어 탭이 영영 닫히지 않게 되지 않는다.
#[test]
fn a_reload_while_asked_withdraws_the_close() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    close(&f, &a, &[&a]);
    f.next_ask();
    let webview = f.webview(&a);
    on_page_started(&webview, &webview.url().unwrap());
    f.until("the close was not withdrawn", || {
        f.tabs().model().asked(&a).is_none()
    });
    assert!(f.tabs().has(&a));
}

/// 프로젝트 목록 팝업의 「새 프로젝트」 는 부른 탭의 창에 새 탭 화면을 열고, 그 탭만 할 일을 한 번 꺼낸다.
#[test]
fn a_project_start_goes_to_the_new_tab_it_opened() {
    use crate::launch::{ProjectStart, start_in_new_tab};
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    f.invoke(&a, "start_project", json!({ "kind": "new" }))
        .unwrap();
    assert_eq!(
        f.layout(),
        [(
            strings(&[&a, "welcome-1", "welcome-2"]),
            "welcome-2".to_owned()
        )]
    );
    let take = |tab: &str| {
        f.invoke(tab, "take_pending_project_start", json!({}))
            .unwrap()
    };
    assert_eq!(take("welcome-1"), json!(null));
    assert_eq!(take("welcome-2"), json!({ "kind": "new" }));
    assert_eq!(take("welcome-2"), json!(null));

    let window = f.tabs().window_label_of(&a).unwrap();
    let start = ProjectStart::Folder {
        path: "/w/x".to_owned(),
    };
    start_in_new_tab(f.handle(), window, start).unwrap();
    assert_eq!(
        take("welcome-3"),
        json!({ "kind": "folder", "path": "/w/x" })
    );
}

// ── 명령의 범위 ───────────────────────────────────────────────────────────

/// 자식 웹뷰가 부른 명령이 거절되지 않는다. `WebviewWindow` 를 받는 명령은 자식 웹뷰에서 Tauri 가 거절한다.
#[test]
fn commands_accept_a_tab_webview() {
    let f = Fixture::new();
    f.app.manage(crate::perf::PerfMarks::at(None));
    f.app
        .manage(crate::approval_notice::ApprovalNotices::default());
    let a = f.open("a");
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    for (tab, cmd, args) in [
        (a.as_str(), "take_pending_project_opens", json!({})),
        (&a, "debug_stopped_attention", json!({})),
        (&a, "perf_first_frame", json!({ "hidden": false })),
        (&a, "perf_hidden", json!({})),
        (&a, "perf_visible", json!({})),
        (&a, "perf_report", json!({ "event": "typing", "data": {} })),
        ("welcome-1", "take_pending_find_project", json!({})),
        (&a, "window_bring_forward", json!({})),
        (&a, "window_full_screen", json!({})),
        (&a, "window_set_theme", json!({ "theme": "dark" })),
        (&a, "window_set_theme", json!({ "theme": null })),
    ] {
        let result = f.invoke(tab, cmd, args);
        assert!(result.is_ok(), "{cmd}: {result:?}");
    }
    // 묶음 창이 아니라 거절하지만, 명령 자체는 자식 웹뷰를 받는다.
    let reopened = f.invoke(&a, "reopen_project_window", json!({ "projectId": "x" }));
    assert!(
        reopened
            .unwrap_err()
            .as_str()
            .unwrap()
            .contains("is not a bundle window"),
    );
}

/// 전체 화면은 창마다다. 숨은 탭도 듣고, 옮긴 탭은 받은 창의 것을 따른다.
#[test]
fn every_page_follows_the_full_screen_of_its_own_window() {
    use crate::full_screen::tests::set;

    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let other = f.new_window();
    let c = f.open("c");
    let heard = Arc::new(Mutex::new(Vec::<(String, bool)>::new()));
    for tab in [&a, &b, &c] {
        let (heard, tab) = (Arc::clone(&heard), tab.clone());
        f.webview(&tab.clone())
            .listen(contract::FULL_SCREEN_CHANGED_EVENT, move |event| {
                let on = serde_json::from_str(event.payload()).unwrap();
                heard.lock().unwrap().push((tab.clone(), on));
            });
    }
    let take = || {
        let mut heard = std::mem::take(&mut *heard.lock().unwrap());
        heard.sort();
        heard
    };
    let asked = |tab: &str| f.invoke(tab, "window_full_screen", json!({})).unwrap();
    let window = f.webview(&a).window();

    set(&window, true);
    // 탭 id 는 무작위라 어느 쪽이 앞인지 모른다.
    let mut both = [(a.clone(), true), (b.clone(), true)];
    both.sort();
    assert_eq!(take(), both);
    set(&window, true);
    assert_eq!(take(), [], "nothing changed");
    assert_eq!([asked(&a), asked(&b), asked(&c)], [true, true, false]);

    // 전체 화면이 아닌 창으로, 다시 전체 화면인 창으로.
    let home = window.label().to_owned();
    for (to, on) in [(other, false), (home, true)] {
        move_tab(
            f.handle(),
            &b,
            &MoveTo::Window {
                label: to,
                index: None,
            },
        )
        .unwrap();
        assert_eq!(take(), [(b.clone(), on)]);
        assert_eq!(asked(&b), on);
    }
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert_eq!(take(), [(b.clone(), false)]);

    set(&window, false);
    assert_eq!(take(), [(a.clone(), false)]);
    assert_eq!(asked(&a), false);
}

/// 탭은 자기 창의 탭만 건드린다.
#[test]
fn a_tab_cannot_touch_another_window() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    let b = f.open("b");
    for (cmd, args) in [
        ("tabs_show", json!({ "tab": a })),
        ("tabs_close", json!({ "tabs": [b, a] })),
        ("tabs_reorder", json!({ "tab": a, "index": 0 })),
        ("tabs_move", json!({ "tab": a, "window": null })),
    ] {
        let before = f.layout();
        let refused = f.invoke(&b, cmd, args).unwrap_err();
        assert!(
            refused
                .as_str()
                .unwrap()
                .contains("not a tab of this window"),
            "{cmd}: {refused}"
        );
        assert_eq!(f.layout(), before, "{cmd}");
    }
    let list = f.invoke(&b, "tabs_list", json!({})).unwrap();
    assert_eq!(list["window"], f.window_labels()[1]);
    assert_eq!(
        f.invoke(&b, "tabs_move_targets", json!({})).unwrap(),
        json!([{ "window": f.window_labels()[0], "title": "a", "tail": null }])
    );
}

#[test]
fn tabs_reorder_and_the_new_list_reaches_the_webviews() {
    let f = Fixture::new();
    let (a, b, c) = (f.open("a"), f.open("b"), f.open("c"));
    let (tx, lists) = mpsc::channel();
    f.app.listen_any(contract::CHANGED_EVENT, move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()).unwrap());
    });
    f.invoke(&a, "tabs_reorder", json!({ "tab": a, "index": 9 }))
        .unwrap();
    assert_eq!(f.layout(), [(strings(&[&b, &c, &a]), c.clone())]);
    let heard = lists.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(heard["tabs"][2]["id"], a);
    assert_eq!(heard, f.invoke(&a, "tabs_list", json!({})).unwrap());
}

/// 메뉴의 액션은 창의 보이는 탭 웹뷰로 간다 — 창 label 로 보내면 아무도 듣지 않는다. 탭 창이 아니면 창 label 이 곧 웹뷰다.
#[test]
fn a_menu_action_goes_to_the_shown_tab() {
    let f = Fixture::new();
    let (a, _) = (f.open("a"), f.open("b"));
    reveal(f.handle(), &a).unwrap();
    let window = f.window_labels()[0].clone();
    let to = |window: &str| crate::menu::webview_shown_in(f.handle(), window);
    assert_eq!(to(&window), a);
    assert_eq!(to("settings"), "settings");
}

fn menu(f: &Fixture, action: &str, window: Option<&str>) {
    crate::menu::run_tab_action(f.handle(), action, window.map(str::to_owned)).unwrap();
}

/// 메뉴(⌘` · ⌘⇧`)로 옆 탭에 간다. 끝에서 처음으로 돈다. 첫 눌림의 탭 바꾸기가 끝나기 전에 온 둘째도 한 칸을 더 간다.
#[test]
fn a_second_press_before_the_first_one_lands_goes_one_tab_further() {
    let f = Fixture::new();
    let (a, b, c) = (f.open("a"), f.open("b"), f.open("c"));
    let window = f.window_labels()[0].clone();
    let shown = || f.layout()[0].1.clone();
    {
        // 두 눌림이 모두 와 있을 때까지 탭을 바꾸지 못하게 잡아 둔다.
        let tabs = f.tabs();
        let _ops = tabs.ops();
        menu(&f, "tabs.next", Some(&window));
        menu(&f, "tabs.next", Some(&window));
        assert_eq!(shown(), c);
    }
    f.until("two presses did not go two tabs", || shown() == b);
    menu(&f, "tabs.previous", Some(&window));
    f.until("did not go back", || shown() == a);
    menu(&f, "tabs.previous", Some(&window));
    f.until("did not wrap around", || shown() == c);
}

/// 메뉴의 「새 탭」 은 앞 창의 끝에, 탭 창이 앞에 없으면(설정 창 · 창 없음) 「드는 창」 에 연다. 탭 창이 아니면 나머지는 하지 않는다.
#[test]
fn the_new_tab_menu_item_works_without_a_tab_window_in_front() {
    let f = Fixture::new();
    menu(&f, "tabs.new", None);
    f.until("no window opened", || f.webviews().len() == 1);
    let a = f.open("a");
    let first = f.window_labels()[0].clone();
    f.new_window();
    menu(&f, "tabs.new", Some(&first));
    f.until("no tab in the window in front", || {
        f.layout()[0].0.len() == 3
    });
    assert_eq!(f.layout()[0].0[1], a);
    let before = f.layout();
    for action in ["tabs.next", "tabs.previous", "tabs.close"] {
        menu(&f, action, Some("settings"));
        menu(&f, action, None);
    }
    menu(&f, "tabs.new", Some("settings"));
    // 위의 넷이 끝난 것을 보려고 한 가지를 더 시킨다.
    let second = f.window_labels()[1].clone();
    menu(&f, "tabs.new", Some(&second));
    f.until("no tab in the second window", || {
        f.layout()[1].0.len() == before[1].0.len() + 1
    });
    assert_eq!(f.layout()[0], before[0]);
}

/// 메뉴의 「프로젝트 탭 닫기」 는 보이는 탭의 웹뷰에 보낸다. 죽은 탭의 페이지에는 키맵이 없어 곧바로 닫는다.
#[test]
fn the_close_tab_menu_item_reaches_a_live_tab_and_closes_a_crashed_one() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let window = f.window_labels()[0].clone();
    let (tx, heard) = mpsc::channel();
    f.app
        .listen_any(crate::menu::MENU_ACTION_EVENT, move |event| {
            let _ = tx.send(event.payload().to_owned());
        });
    menu(&f, "tabs.close", Some(&window));
    assert_eq!(heard.try_recv().as_deref(), Ok("\"tabs.close\""));
    assert!(f.tabs().has(&b));

    on_process_gone(&f.webview(&b));
    menu(&f, "tabs.close", Some(&window));
    f.until("the crashed tab stayed", || !f.tabs().has(&b));
    assert!(heard.try_recv().is_err());
    assert_eq!(f.layout()[0].1, a);
}

// ── 이름 · 표지 ───────────────────────────────────────────────────────────

/// 숨은 탭이 낸 이름은 탭 이름만 바꾸고 창 제목이 되지 않는다. 그 탭을 보이면 창 제목이 된다.
#[test]
fn only_the_shown_tab_names_the_window() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let window = f.window_labels()[0].clone();
    take_titles();
    let rename = |tab: &str, title: &str| set_title(f.handle(), tab, title);
    rename(&a, "hidden name");
    assert_eq!(take_titles(), []);
    let list = f.invoke(&b, "tabs_list", json!({})).unwrap();
    assert_eq!(list["tabs"][0]["title"], "hidden name");
    rename(&b, "shown name");
    assert_eq!(take_titles(), [(window.clone(), "shown name".to_owned())]);
    reveal(f.handle(), &a).unwrap();
    assert_eq!(take_titles(), [(window, "hidden name".to_owned())]);
}

/// 프로젝트 이름이 바뀌면 띄우지 않은 탭의 이름도 따라 바뀐다.
#[test]
fn a_renamed_project_renames_its_tab() {
    let f = Fixture::new();
    let a = f.open("a");
    let id = windows::project_of_label(&a).unwrap();
    f.registry
        .update_bundle(
            id,
            &pw_core::registry::bundle::BundlePatch {
                name: Some("renamed".into()),
                ..Default::default()
            },
        )
        .unwrap();
    refresh_names(f.handle(), &f.registry);
    assert_eq!(
        f.tabs().model().entry(&a).unwrap().title.as_deref(),
        Some("renamed")
    );
}

// ── 세션 ──────────────────────────────────────────────────────────────────

/// 되살리기: 창 · 탭 차례 · 보이던 탭이 돌아오고, 보이던 탭만 뜬다. 레지스트리에서 사라진 프로젝트와 새 탭 화면은 뺀다.
#[test]
fn a_restart_restores_the_tabs_without_the_projects_that_are_gone() {
    let f = Fixture::new();
    let (a, gone, b) = (f.open("a"), f.open("gone"), f.open("b"));
    f.invoke(&b, "tabs_new", json!({})).unwrap();
    f.invoke(&b, "tabs_show", json!({ "tab": a })).unwrap();
    f.new_window();
    f.registry
        .delete(windows::project_of_label(&gone).unwrap())
        .unwrap();
    let f = f.restart();
    assert_eq!(restore(f.handle(), Some(&f.registry)), 2);
    assert_eq!(
        f.layout(),
        [
            (strings(&[&a, &b]), a.clone()),
            (strings(&["welcome-1"]), "welcome-1".to_owned())
        ]
    );
    let mut loaded = strings(&[&a, "welcome-1"]);
    loaded.sort();
    assert_eq!(f.webviews(), loaded, "보이던 탭만 띄운다");

    // 띄우지 않은 탭은 고를 때 뜬다 — 새 탭이 생기지 않는다.
    let list = f.invoke(&a, "tabs_list", json!({})).unwrap();
    assert_eq!(list["tabs"][1]["loaded"], false);
    f.invoke(&a, "tabs_show", json!({ "tab": b })).unwrap();
    assert_eq!(f.layout()[0], (strings(&[&a, &b]), b.clone()));
    assert!(f.app.get_webview(&b).is_some());
}

/// 띄우지 않은 탭의 프로젝트를 에이전트가 열면 뒤에서 뜬다. 탭은 그대로 하나다.
#[test]
fn a_background_open_loads_a_restored_tab_behind() {
    let f = Fixture::new();
    let (b, a) = (f.open("b"), f.open("a"));
    let f = f.restart();
    restore(f.handle(), Some(&f.registry));
    assert!(f.open_id(
        windows::project_of_label(&b).unwrap(),
        Activation::Background
    ));
    assert_eq!(f.layout(), [(strings(&[&b, &a]), a.clone())]);
    assert_eq!(f.webviews().len(), 2);
}

/// 세션이 없거나 프로젝트가 모두 사라졌으면 되살린 것이 없다 — 부른 쪽이 새 탭 화면을 연다.
#[test]
fn nothing_is_restored_without_a_session_or_its_projects() {
    let f = Fixture::new();
    assert_eq!(restore(f.handle(), Some(&f.registry)), 0);
    let a = f.open("a");
    f.registry
        .delete(windows::project_of_label(&a).unwrap())
        .unwrap();
    let f = f.restart();
    assert_eq!(restore(f.handle(), Some(&f.registry)), 0);
    launch::first_dispatch(f.handle(), vec!["pitwall".into()], String::new());
    f.until("no window opened", || !f.webviews().is_empty());
    assert_eq!(f.webviews(), ["welcome-1"]);
}

// ── 죽은 탭 ───────────────────────────────────────────────────────────────

fn query(f: &Fixture, tab: &str) -> String {
    f.webview(tab)
        .url()
        .unwrap()
        .query()
        .unwrap_or_default()
        .to_owned()
}

/// 보이는 탭의 프로세스가 죽었다: 연결은 닫히고 실행은 남고, 탭 목록에 죽음이 실리고, 오류 페이지로 옮긴다. [다시 읽기] 전에는 프로젝트
/// 주소로 가지 않는다.
#[test]
fn a_crashed_shown_tab_moves_to_the_error_page_until_it_is_reloaded() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let a = f.open("a");
    let project = windows::project_of_label(&a).unwrap().to_owned();
    let run = runs.start(&project);
    f.guard(&a);
    connect(&f, &a);
    set_marks(
        f.handle(),
        &a,
        TabMarks {
            unsaved: true,
            ..TabMarks::default()
        },
    );
    assert!(
        f.invoke(&a, "tabs_reload", json!({})).is_err(),
        "산 탭은 다시 읽지 않는다"
    );

    on_process_gone(&f.webview(&a));
    assert_eq!(connections(&f, &a), 0);
    assert!(runs.running(&project, &run), "탭을 닫은 것이 아니다");
    f.until("the error page did not open", || {
        query(&f, &a) == CRASHED_QUERY
    });
    let tab = f.invoke(&a, "tabs_list", json!({})).unwrap()["tabs"][0].clone();
    assert_eq!(tab["dead"], true);
    assert_eq!(tab["marks"]["unsaved"], false, "편집은 사라졌다");
    // 다른 길로 다시 열어도 프로젝트를 저절로 읽지 않는다.
    f.open_id(&project, Activation::Front);
    assert_eq!(query(&f, &a), CRASHED_QUERY);

    f.invoke(&a, "tabs_reload", json!({})).unwrap();
    assert_eq!(query(&f, &a), format!("window=project&project={project}"));
    let tab = f.invoke(&a, "tabs_list", json!({})).unwrap()["tabs"][0].clone();
    assert_eq!(tab["dead"], false);
}

/// 숨은 탭이 죽으면 보이는 탭을 바꾸지 않고 목록에만 싣는다. 고르면 오류 페이지를 보인다.
#[test]
fn a_crashed_hidden_tab_waits_until_it_is_chosen() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let alive = query(&f, &a);
    let (tx, lists) = mpsc::channel();
    f.app.listen_any(contract::CHANGED_EVENT, move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()).unwrap());
    });
    on_process_gone(&f.webview(&a));
    let heard = lists.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(heard["tabs"][0]["dead"], true);
    assert_eq!(heard["active"], b);
    assert_eq!(query(&f, &a), alive, "아직 옮기지 않는다");
    f.invoke(&b, "tabs_show", json!({ "tab": a })).unwrap();
    assert_eq!(query(&f, &a), CRASHED_QUERY);
    assert_eq!(f.layout()[0].1, a);
}

/// 닫으려고 묻던 탭이 죽으면 물을 것이 사라졌다 — 닫는다.
#[test]
fn a_tab_that_crashes_while_asked_is_closed() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&a);
    close(&f, &b, &[&a]);
    f.next_ask();
    on_process_gone(&f.webview(&a));
    f.until("the crashed tab stayed", || !f.tabs().has(&a));
    assert_eq!(f.layout(), [(strings(&[&b]), b)]);
}

/// 죽은 탭을 닫으면 끝날 실행이 있으면 네이티브로 묻는다: 그 탭을 보이고(오류 페이지가 뜨는 것으로 질문을 거두지 않는다), [취소] 면 탭도
/// 실행도 남고, 닫기면 둘 다 끝난다. 실행이 없으면 묻지 않는다.
#[test]
fn closing_a_crashed_tab_asks_about_the_runs_it_would_end() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let project = windows::project_of_label(&a).unwrap().to_owned();
    let run = runs.start(&project);
    f.guard(&a);
    on_process_gone(&f.webview(&a));
    f.until("the tab is not marked", || {
        f.tabs().model().entry(&a).unwrap().dead
    });

    close(&f, &b, &[&a]);
    let (question, reply) = f.runs_question();
    assert_eq!(
        (question.tab.clone(), question.names()),
        (a.clone(), vec!["dev".to_owned()])
    );
    assert_eq!(f.layout()[0].1, a, "묻는 탭을 보인다");
    assert_eq!(
        f.tabs().model().page_started(&a),
        None,
        "질문을 거두지 않는다"
    );
    reply(false);
    f.until("still asking", || f.tabs().model().asked(&a).is_none());
    assert!(f.tabs().has(&a) && runs.running(&project, &run));

    assert!(quit(f.handle()));
    let (_, reply) = f.runs_question();
    assert!(f.tabs().has(&b), "답을 기다린다");
    reply(true);
    f.until("the window stayed", || f.layout().is_empty());
    assert!(!runs.running(&project, &run));

    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    on_process_gone(&f.webview(&a));
    close(&f, &b, &[&a]);
    assert!(!f.tabs().has(&a));
    assert!(f.questions().is_empty());
}

/// 닫기 앞의 질문이 세는 실행은 닫을 때의 정리가 끝내는 실행과 정확히 같다 — 묶음 탭이면 로컬 멤버의 실행도, 그 멤버의 탭이 따로 있으면 그
/// 탭의 것이라 빼고. 둘이 갈리면 묻지 않은 실행이 조용히 끝난다.
#[test]
fn the_runs_asked_about_are_the_runs_the_close_ends() {
    for member_has_its_own_tab in [false, true] {
        let f = Fixture::new();
        let runs = TestRuns::new();
        let (member, other) = (f.project("member"), f.project("other"));
        let bundle = "b-0123456789abcdef";
        let tab = windows::project_label(bundle);
        f.open_id(&other, Activation::Front);
        if member_has_its_own_tab {
            f.open_id(&member, Activation::Front);
        }
        let window = f.window_labels()[0].clone();
        {
            let tabs = f.tabs();
            let _ops = tabs.ops();
            insert(f.handle(), &window, Entry::project(bundle, "bundle", None)).unwrap();
        }
        f.app.state::<Launch>().remember_local(bundle, &member);
        let started = [bundle, &member, &other].map(|project| {
            // 이름을 프로젝트로 두어 질문의 목록과 견준다.
            (project.to_owned(), runs.start_named(project, project))
        });
        on_process_gone(&f.webview(&tab));

        close(&f, &windows::project_label(&other), &[&tab]);
        let (question, reply) = f.runs_question();
        reply(true);
        f.until("the tab stayed", || !f.tabs().has(&tab));
        let ended: Vec<String> = started
            .into_iter()
            .filter(|(project, run)| !runs.running(project, run))
            .map(|(project, _)| project)
            .collect();
        assert_eq!(question.names(), ended);
        assert_eq!(ended.contains(&member), !member_has_its_own_tab);
        assert!(!ended.contains(&other));
    }
}

/// 닫으려고 묻던 탭이 실행을 남기고 죽으면 닫지 않고 실행을 묻는다. 멈춘 탭의 대화상자에서 닫기를 골라도 실행은 따로 묻는다 — 그
/// 대화상자는 편집만 물었다.
#[test]
fn a_tab_that_crashes_or_hangs_while_asked_still_asks_about_its_runs() {
    for hung in [false, true] {
        let f = Fixture::new();
        let runs = TestRuns::new();
        let (a, b) = (f.open("a"), f.open("b"));
        let project = windows::project_of_label(&a).unwrap().to_owned();
        let run = runs.start(&project);
        f.guard(&a);
        close(&f, &b, &[&a]);
        let ask = f.next_ask();
        if hung {
            f.time_out(&a, &ask);
            let (_, reply) = f.hung_questions().pop().expect("nobody was asked");
            reply(true);
        } else {
            f.ack(&a, &ask);
            on_process_gone(&f.webview(&a));
        }
        let (_, reply) = f.runs_question();
        assert!(f.tabs().has(&a) && runs.running(&project, &run));
        reply(true);
        f.until("the tab stayed", || !f.tabs().has(&a));
        assert!(!runs.running(&project, &run));
    }
}

/// 멈춘 탭에서 닫기를 골라 실행을 물을 때도 그 탭을 보이지 않는다. [취소] 하면 보던 탭에 남는다 — 멈춘 탭은 탭 줄을 그리지 못해 돌아갈
/// 단추가 없다. 다시 닫으려 해도 마찬가지다.
#[test]
fn cancelling_the_runs_question_of_a_hung_tab_leaves_the_shown_tab() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let project = windows::project_of_label(&a).unwrap().to_owned();
    let run = runs.start(&project);
    f.guard(&a);
    close(&f, &b, &[&a]);
    let ask = f.next_ask();
    f.time_out(&a, &ask);
    let (_, reply) = f.hung_questions().pop().expect("nobody was asked");
    reply(true);
    let (_, reply) = f.runs_question();
    close(&f, &b, &[&a]);
    assert_eq!(f.layout()[0].1, b, "묻는 동안");
    reply(false);
    f.until("still asking", || f.tabs().model().asked(&a).is_none());
    // 거둔 뒤의 일까지 끝난 뒤에 본다.
    drop(f.tabs().ops());
    assert_eq!(f.layout()[0].1, b, "취소한 뒤");
    assert!(f.tabs().has(&a) && runs.running(&project, &run));
}

/// 탭 하나에 대화상자는 하나다: 받음 전에 죽어 실행을 묻는 중에 받음의 시한이 지나거나, 멈춘 탭을 묻는 중에 죽거나 깨어나도 더 묻지 않는다.
#[test]
fn a_tab_is_never_asked_about_twice_at_once() {
    for then in ["crashed", "hung then crashed", "hung then woke"] {
        let f = Fixture::new();
        let runs = TestRuns::new();
        let (a, b) = (f.open("a"), f.open("b"));
        runs.start(windows::project_of_label(&a).unwrap());
        f.guard(&a);
        close(&f, &b, &[&a]);
        let ask = f.next_ask();
        if then == "crashed" {
            on_process_gone(&f.webview(&a));
            drop(f.runs_question());
            f.time_out(&a, &ask);
        } else {
            f.time_out(&a, &ask);
            assert_eq!(f.hung_questions().len(), 1);
            if then == "hung then crashed" {
                on_process_gone(&f.webview(&a));
                f.until("the tab is not marked", || {
                    f.tabs().model().entry(&a).unwrap().dead
                });
                std::thread::sleep(Duration::from_millis(100));
            } else {
                assert!(!f.ack(&a, &ask), "웹뷰도 묻는다");
            }
        }
        assert!(f.questions().is_empty(), "{then}");
        assert!(f.tabs().model().asked(&a).is_some(), "{then}");
    }
}

/// 탭이 죽었다는 신호를 받고 아직 묻기 전에 받음의 시한이 지나도 대화상자는 하나다.
#[test]
fn a_crash_and_the_ack_deadline_together_ask_once() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (a, b) = (f.open("a"), f.open("b"));
    runs.start(windows::project_of_label(&a).unwrap());
    f.guard(&a);
    close(&f, &b, &[&a]);
    let ask = f.next_ask();
    let tabs = f.tabs();
    // 죽음의 뒤처리가 이 잠금을 기다린다.
    let ops = tabs.ops();
    on_process_gone(&f.webview(&a));
    f.time_out(&a, &ask);
    assert!(f.questions().is_empty(), "죽은 탭을 멈췄다고 묻는다");
    drop(ops);
    drop(f.runs_question());
}

/// 대화상자가 떠 있는 동안 시작된 실행은 보인 적이 없다 — [끝내고 닫기] 를 골라도 끝내지 않고 다시 묻는다. 그사이 끝난 실행은 묻지 않는다.
#[test]
fn a_run_started_during_the_question_is_asked_about_before_it_ends() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let project = windows::project_of_label(&a).unwrap().to_owned();
    runs.start(&project);
    on_process_gone(&f.webview(&a));
    close(&f, &b, &[&a]);
    let (question, reply) = f.runs_question();
    assert_eq!(question.names(), ["dev"]);
    // 이름이 같아도 다른 실행이다.
    let late = runs.start(&project);
    reply(true);
    let (question, reply) = f.runs_question();
    assert_eq!(question.names(), ["dev", "dev"]);
    assert!(f.tabs().has(&a) && runs.running(&project, &late));
    runs.0.stop(&project, &late).unwrap();
    reply(true);
    f.until("the tab stayed", || !f.tabs().has(&a));
}

/// 뜨는 중인 탭을 두고 물은 것은 문서가 시작돼도 거두지 않는다 — 거두면 답을 눌러도 아무 일이 없다.
#[test]
fn a_question_about_a_loading_tab_survives_its_page_start() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (a, b) = (f.open("a"), f.open("b"));
    runs.start(windows::project_of_label(&a).unwrap());
    close(&f, &b, &[&a]);
    let (_, reply) = f.runs_question();
    assert_eq!(f.tabs().model().page_started(&a), None);
    reply(true);
    f.until("the answer was ignored", || !f.tabs().has(&a));
}

// ── 처음 고른 탭 ─────────────────────────────────────────────────────────

/// 두 탭을 되살려 뒤 탭은 띄우지 않은 앱. (앱, 보이는 탭, 띄우지 않은 탭).
fn restored(render_within: Duration) -> (Fixture, String, String) {
    let f = Fixture::new();
    let (cold, shown) = (f.open("cold"), f.open("shown"));
    let f = f.restart();
    restore(f.handle(), Some(&f.registry));
    *f.tabs().render_within.lock().unwrap() = Some(render_within);
    (f, shown, cold)
}

/// 처음 고른 탭은 그려졌다고 알릴 때까지 앞 탭이 보인다. 한 번 그려진 탭은 기다리지 않는다.
#[test]
fn a_restored_tab_is_shown_once_it_is_drawn() {
    let (f, shown, cold) = restored(Duration::from_secs(60));
    menu(&f, "tabs.next", Some("main-1"));
    f.until("the tab was not loaded", || f.webviews().len() == 2);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(f.layout()[0].1, shown, "빈 화면을 보였다");
    f.invoke(&cold, "tabs_rendered", json!({})).unwrap();
    f.until("the drawn tab was not shown", || f.layout()[0].1 == cold);
    f.invoke(&shown, "tabs_rendered", json!({})).unwrap();
    f.invoke(&cold, "tabs_show", json!({ "tab": shown }))
        .unwrap();
    f.invoke(&shown, "tabs_show", json!({ "tab": cold }))
        .unwrap();
    assert_eq!(f.layout()[0].1, cold);
}

/// 끝내 그려지지 않는 탭(멈춤)도 시한 뒤에 보인다 — 앞 탭에 갇히지 않는다. 그리다 죽으면 곧바로 오류 페이지를 보인다.
#[test]
fn a_restored_tab_that_never_draws_is_shown_anyway() {
    let (f, shown, cold) = restored(Duration::from_millis(50));
    let asked = Instant::now();
    f.invoke(&shown, "tabs_show", json!({ "tab": cold }))
        .unwrap();
    assert!(
        asked.elapsed() < Duration::from_secs(10),
        "시한을 넘겨 기다렸다"
    );
    assert_eq!(f.layout()[0].1, cold);

    let (f, _, cold) = restored(Duration::from_secs(60));
    menu(&f, "tabs.next", Some("main-1"));
    f.until("the tab was not loaded", || f.webviews().len() == 2);
    on_process_gone(&f.webview(&cold));
    f.until("the crashed tab was not shown", || f.layout()[0].1 == cold);
    f.until("no error page", || query(&f, &cold) == CRASHED_QUERY);
}

/// 새 문서가 시작되면 앞 문서가 그린 것은 없는 것이다. 탭을 닫았다 다시 연 것도 같다.
#[test]
fn a_new_document_has_to_be_drawn_again() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let drawn = |id: &str| f.tabs().rendered().contains(id);
    f.invoke(&a, "tabs_rendered", json!({})).unwrap();
    assert!(drawn(&a));
    let page = Url::parse("tauri://localhost/index.html").unwrap();
    on_page_started(&f.webview(&a), &page);
    assert!(!drawn(&a));
    f.invoke(&a, "tabs_rendered", json!({})).unwrap();
    close(&f, &b, &[&a]);
    f.open_id(windows::project_of_label(&a).unwrap(), Activation::Front);
    assert!(!drawn(&a));
}

/// 새 탭 화면 `welcome-1` 이 보이는 앱과 등록만 한 프로젝트 둘. 처음 띄우는 페이지는 `render_within` 까지 기다린다.
fn picking(render_within: Duration) -> (Fixture, String, [String; 2]) {
    let f = Fixture::new();
    let a = f.open("a");
    f.invoke(&a, "tabs_rendered", json!({})).unwrap();
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    *f.tabs().render_within.lock().unwrap() = Some(render_within);
    let projects = [f.project("b"), f.project("c")];
    (f, a, projects)
}

/// 새 탭 화면에서 고른다. 답은 돌려준 스레드에서 온다. 그 페이지가 뜰 때까지 기다리고 돌아온다.
fn pick(f: &Fixture, project: &str) -> std::thread::JoinHandle<Result<Value, Value>> {
    let webview = f.webview("welcome-1");
    let args = json!({ "projectId": project });
    let picked = std::thread::spawn(move || invoke(&webview, "tabs_open_here", args));
    let label = windows::project_label(project);
    f.until("the project was not loaded", || {
        f.webviews().contains(&label)
    });
    picked
}

/// 고른 프로젝트가 그려질 때까지 새 탭 화면이 보이고 그 화면의 명령도 받는다. 뜨는 페이지에는 자리에 든 뒤의 목록을 준다.
#[test]
fn a_picked_project_takes_the_place_once_it_is_drawn() {
    let (f, a, [b, _]) = picking(Duration::from_secs(60));
    let before = [(strings(&[&a, "welcome-1"]), "welcome-1".to_owned())];
    let picked = pick(&f, &b);
    let b = windows::project_label(&b);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(f.layout(), before, "빈 화면을 보였다");
    f.invoke("welcome-1", "tabs_set_title", json!({ "title": "x" }))
        .unwrap();
    let list = |tab: &str| {
        let list = f.invoke(tab, "tabs_list", json!({})).unwrap();
        let ids = list["tabs"].as_array().unwrap().iter();
        let ids: Vec<String> = ids.map(|t| t["id"].as_str().unwrap().to_owned()).collect();
        (ids, list["active"].as_str().unwrap().to_owned())
    };
    assert_eq!(list("welcome-1"), before[0]);
    assert_eq!(list(&b), (strings(&[&a, &b]), b.clone()));
    // 뜨는 중에 끝내도 다음 실행이 고른 것을 되살린다.
    let session = f.tabs().model().session();
    let project = windows::project_of_label(&b).map(str::to_owned);
    assert_eq!(session.windows[0].active, project);
    f.invoke(&b, "tabs_rendered", json!({})).unwrap();
    picked.join().unwrap().unwrap();
    assert_eq!(f.layout(), [(strings(&[&a, &b]), b.clone())]);
    assert_eq!(f.webviews().len(), 2);
}

/// 같은 것을 두 번 고르면 탭 하나이고, 이어서 다른 것을 고르면 둘째는 그 옆에 열린다.
#[test]
fn picking_twice_while_the_first_loads_loses_nothing() {
    let (f, a, [b, c]) = picking(Duration::from_secs(60));
    let first = pick(&f, &b);
    let (again, second) = (pick(&f, &b), {
        let webview = f.webview("welcome-1");
        let args = json!({ "projectId": c });
        std::thread::spawn(move || invoke(&webview, "tabs_open_here", args))
    });
    let (b, c) = (windows::project_label(&b), windows::project_label(&c));
    std::thread::sleep(Duration::from_millis(100));
    f.invoke(&b, "tabs_rendered", json!({})).unwrap();
    first.join().unwrap().unwrap();
    f.until("the other project was not loaded", || {
        f.webviews().contains(&c)
    });
    f.invoke(&c, "tabs_rendered", json!({})).unwrap();
    again.join().unwrap().unwrap();
    second.join().unwrap().unwrap();
    assert_eq!(f.layout()[0].0, strings(&[&a, &b, &c]));
}

/// 뜨는 사이 새 탭 화면을 닫으면 그만둔 것이다. 기다림도 곧바로 끝난다.
#[test]
fn closing_the_new_tab_while_its_project_loads_gives_the_open_up() {
    let (f, a, [b, _]) = picking(Duration::from_secs(60));
    let picked = pick(&f, &b);
    let closed = Instant::now();
    f.invoke(&a, "tabs_close", json!({ "tabs": ["welcome-1"] }))
        .unwrap();
    picked.join().unwrap().unwrap();
    assert!(
        closed.elapsed() < Duration::from_secs(10),
        "시한까지 기다렸다"
    );
    f.until("the new tab stayed", || !f.tabs().has("welcome-1"));
    assert_eq!(f.layout(), [(strings(&[&a]), a.clone())]);
    assert_eq!(f.webviews(), [a]);
    assert!(f.registry.get(&b).unwrap().opened_at.is_none());
}

/// 뜨는 사이 온 옮기기는 자리를 받은 프로젝트를 옮기고, 끝내기는 자리를 받은 뒤에 이어진다.
#[test]
fn a_move_or_a_quit_waits_for_the_picked_project() {
    let (f, a, [b, _]) = picking(Duration::from_secs(60));
    let picked = pick(&f, &b);
    let app = f.handle().clone();
    let moved = std::thread::spawn(move || move_tab(&app, "welcome-1", &MoveTo::NewWindow(None)));
    std::thread::sleep(Duration::from_millis(100));
    let b = windows::project_label(&b);
    f.invoke(&b, "tabs_rendered", json!({})).unwrap();
    picked.join().unwrap().unwrap();
    moved.join().unwrap().unwrap();
    let after = [(strings(&[&a]), a.clone()), (strings(&[&b]), b.clone())];
    assert_eq!(f.layout(), after);

    let (f, _, [b, _]) = picking(Duration::from_secs(60));
    let picked = pick(&f, &b);
    assert!(quit(f.handle()));
    f.invoke(&windows::project_label(&b), "tabs_rendered", json!({}))
        .unwrap();
    picked.join().unwrap().unwrap();
    f.until("the tabs stayed", || f.layout().is_empty());
    let saved = f.tabs().model().session();
    assert_eq!(saved.windows[0].active.as_deref(), Some(b.as_str()));
}

/// 고른 프로젝트의 페이지가 뜨다 죽거나 뜨지 못하면 새 탭 화면이 그대로 남고 까닭을 듣는다. 창이 사라져도 남는 것이 없다.
#[test]
fn a_picked_project_that_cannot_open_leaves_the_new_tab() {
    let (f, a, [b, c]) = picking(Duration::from_secs(60));
    let before = [(strings(&[&a, "welcome-1"]), "welcome-1".to_owned())];
    let picked = pick(&f, &b);
    on_process_gone(&f.webview(&windows::project_label(&b)));
    assert!(picked.join().unwrap().is_err());
    assert_eq!(f.layout(), before);
    assert_eq!(f.webviews().len(), 2);

    // 그 label 을 다른 웹뷰가 쥐고 있어 만들 수 없다.
    let taken = windows::project_label(&c);
    let window = f.app.get_window("main-1").unwrap();
    add_webview(&window, &taken, WindowKind::Welcome.url(), false).unwrap();
    let args = json!({ "projectId": c });
    assert!(f.invoke("welcome-1", "tabs_open_here", args).is_err());
    assert_eq!(f.layout(), before);
    assert!(!f.tabs().has(&taken));

    let (f, _, [b, _]) = picking(Duration::from_secs(60));
    let picked = pick(&f, &b);
    f.tabs().model().remove_window("main-1");
    f.tabs().render_ended(&windows::project_label(&b));
    assert!(picked.join().unwrap().is_err());
    assert!(!f.webviews().contains(&windows::project_label(&b)));
}

// ── 옮기기 ────────────────────────────────────────────────────────────────

/// 옮긴 탭은 같은 웹뷰다(정리가 돌지 않는다). 두 창의 탭 줄 · 제목이 맞고, 비운 창은 닫힌다.
#[test]
fn moving_a_tab_keeps_its_webview_and_closes_an_emptied_window() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    connect(&f, &b);
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert_eq!(
        f.layout(),
        [(strings(&[&a]), a.clone()), (strings(&[&b]), b.clone())]
    );
    let windows = f.window_labels();
    assert_eq!(f.webview(&b).window().label(), windows[1]);
    assert_eq!(connections(&f, &b), 1);
    // 하나뿐인 탭을 새 창으로 옮기는 것은 아무것도 하지 않는다.
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert_eq!(f.window_labels(), windows);
    move_tab(f.handle(), &b, &into(&windows[0])).unwrap();
    assert_eq!(f.layout(), [(strings(&[&a, &b]), b.clone())]);
    assert_eq!(connections(&f, &b), 1);
    assert!(move_tab(f.handle(), &b, &into("settings")).is_err());
}

/// 옮긴 탭은 승인 순서에서 맨 앞이다 — 새 창의 `Focused` 는 탭이 들기 전에 와서 버려진다.
#[test]
fn a_moved_tab_is_the_one_in_front_for_approvals() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    ipc::came_forward(f.handle(), &b);
    ipc::came_forward(f.handle(), &a);
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert_eq!(approval_goes_to(&f, &[&a, &b]), 1);
}

/// 새 탭 화면의 탭도 옮긴다. 창 이름은 보이는 탭의 것이고, 같은 이름은 부모 폴더로, 그것으로 갈리지 않으면 차례로 가른다.
#[test]
fn windows_with_the_same_name_are_told_apart() {
    let f = Fixture::new();
    let a = f.open("a");
    let windows = [f.new_window(), f.new_window()];
    let tails = |titles: [Option<&str>; 2], roots: [Option<&str>; 2]| -> Vec<Option<String>> {
        let tabs = f.tabs();
        let mut model = tabs.model();
        for ((window, title), root) in windows.iter().zip(titles).zip(roots) {
            let entry = &mut model.window_mut(window).unwrap().tabs[0];
            entry.title = title.map(Into::into);
            entry.root = root.map(Into::into);
        }
        let targets = model.move_targets("main-1");
        assert_eq!(
            targets.iter().map(|t| &t.window).collect::<Vec<_>>(),
            windows.iter().collect::<Vec<_>>()
        );
        assert_eq!(
            targets
                .iter()
                .map(|t| t.title.as_deref())
                .collect::<Vec<_>>(),
            titles
        );
        targets.into_iter().map(|t| t.tail).collect()
    };
    let some = |s: &str| Some(s.to_owned());
    let (x, y, z) = (Some("/x/web"), Some("/y/web"), Some("/x/other"));
    assert_eq!(tails([None, Some("web")], [None, x]), [None, None]);
    assert_eq!(tails([Some("web"); 2], [x, y]), [some("x"), some("y")]);
    assert_eq!(tails([Some("web"); 2], [x, z]), [some("1"), some("2")]);
    assert_eq!(tails([Some("web"); 2], [x, None]), [some("1"), some("2")]);
    assert_eq!(tails([None, None], [None, None]), [some("1"), some("2")]);

    let from = |window: Option<&str>| {
        let (alone, targets) = f.tabs().moves_from(window);
        (alone, targets.len())
    };
    assert_eq!(
        from(Some("main-1")),
        (false, 2),
        "탭이 하나면 새 창으로는 꺼진다"
    );
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    assert_eq!(from(Some("main-1")), (true, 2));
    assert_eq!(from(Some("settings")), (false, 0));
    assert_eq!(from(None), (false, 0));
}

/// 새 창은 옛 창과 같은 크기로 비껴 뜬다 — 그 자리에 이미 창이 있으면 더 비낀다.
#[test]
fn a_new_window_opens_beside_the_old_one() {
    let f = Fixture::new();
    f.open("a");
    let at = |x, y| Bounds {
        x,
        y,
        width: 900,
        height: 600,
    };
    let place = |label: &str, bounds| {
        f.tabs().model().window_mut(label).unwrap().bounds = bounds;
    };
    let beside = || f.tabs().model().beside("main-1");
    // mock 에는 모니터가 없어 자리를 준 창을 만들지 못한다 — 자리는 만든 뒤에 적는다.
    let second = f.new_window();
    place(&second, None);
    place("main-1", Some(at(10, 20)));
    assert_eq!(beside(), Some(at(38, 48)));
    place(&second, Some(at(38, 48)));
    assert_eq!(beside(), Some(at(66, 76)));
    place("main-1", None);
    assert_eq!(beside(), None);
}

/// 메뉴로 옮긴다: 보이는 탭이 새 창으로, 하위 메뉴에서 고른 창으로.
#[test]
fn the_menu_moves_the_shown_tab() {
    let f = Fixture::new();
    let (a, new) = (f.open("a"), "welcome-1".to_owned());
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    menu(&f, "tabs.moveToNewWindow", Some("main-1"));
    f.until("the tab did not move out", || {
        f.layout() == [(strings(&[&a]), a.clone()), (strings(&[&new]), new.clone())]
    });
    menu(&f, "move-tab-to:main-1", Some("main-2"));
    f.until("the tab did not move back", || {
        f.layout() == [(strings(&[&a, &new]), new.clone())]
    });
}

/// 옮긴 뒤 두 창의 제목과 탭 목록이 저마다의 것이고, 세션에도 두 창으로 남는다.
#[test]
fn both_windows_are_named_and_saved_after_a_move() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    take_titles();
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    let titles = take_titles();
    assert!(
        titles.contains(&("main-1".to_owned(), "a".to_owned())),
        "{titles:?}"
    );
    assert!(
        titles.contains(&("main-2".to_owned(), "b".to_owned())),
        "{titles:?}"
    );
    for (tab, window) in [(&a, "main-1"), (&b, "main-2")] {
        let list = f.invoke(tab, "tabs_list", json!({})).unwrap();
        assert_eq!(list["window"], window);
        assert_eq!(list["tabs"].as_array().unwrap().len(), 1);
    }
    let f = f.restart();
    assert_eq!(restore(f.handle(), Some(&f.registry)), 2);
    assert_eq!(
        f.layout(),
        [(strings(&[&a]), a.clone()), (strings(&[&b]), b.clone())]
    );
}

/// 끝내는 중에 탭을 새 창으로 옮긴 것은 새 창을 연 것이다 — 그 창에는 닫기가 걸려 있지 않다.
#[test]
fn moving_a_tab_out_while_quitting_withdraws_the_quit() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.guard(&a);
    f.guard(&b);
    quit(f.handle());
    let ask = f.next_ask();
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert!(!f.tabs().quitting());
    f.answer(&a, &ask, true);
    assert_eq!(f.layout(), [(strings(&[&b]), b.clone())]);
}

// ── 다음 · 이전 창 ───────────────────────────────────────────────────────

/// 탭이 하나인 창과 탭이 없는 창에서는 다음 · 이전 탭이 창을 돈다. 차례는 앞에 온 순서와 무관해 되풀이하면 모든 창을 돈다.
#[test]
fn the_tab_keys_go_around_the_windows_when_there_is_no_other_tab() {
    let f = Fixture::new();
    f.open("a");
    f.new_window();
    f.new_window();
    windows::open_settings(f.handle()).unwrap();
    let layout = f.layout();
    let goes = |action: &str, from: &str, to: &str| {
        let before = windows::tests::times_focused(to);
        menu(&f, action, Some(from));
        f.until(&format!("{action} from {from} did not reach {to}"), || {
            windows::tests::times_focused(to) == before + 1
        });
    };
    for (from, to) in [
        ("main-1", "main-2"),
        ("main-2", "main-3"),
        ("main-3", "settings"),
        ("settings", "main-1"),
    ] {
        goes("tabs.next", from, to);
        goes("tabs.previous", to, from);
    }
    assert_eq!(f.layout(), layout);
    // 탭이 둘이 되면 창을 떠나지 않는다.
    let a = layout[0].1.clone();
    f.invoke(&a, "tabs_new", json!({})).unwrap();
    let before = windows::tests::times_focused("main-2");
    menu(&f, "tabs.next", Some("main-1"));
    f.until("the tab did not change", || f.layout()[0].1 == a);
    assert_eq!(windows::tests::times_focused("main-2"), before);
}

// ── 앱이 한 번만 물을 것을 묻는 창 ────────────────────────────────────────

/// 앞에 있는 탭 창 하나만 묻는다. 탭 창이 아닌 창이 앞에 오면 마지막으로 앞에 있던 창이고, 바뀌면 두 창이 모두 안다. 죽은 탭이 보이는
/// 창은 묻지 못한다.
#[test]
fn only_the_window_in_front_asks_for_the_app() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    let heard: Arc<Mutex<Vec<(String, bool)>>> = Arc::default();
    let sink = heard.clone();
    f.app.listen_any(contract::CHANGED_EVENT, move |event| {
        let list: Value = serde_json::from_str(event.payload()).unwrap();
        let said = (
            list["window"].as_str().unwrap().to_owned(),
            list["front"] == true,
        );
        sink.lock().unwrap().push(said);
    });
    let asks = || -> Vec<bool> {
        [a.as_str(), "welcome-1"]
            .iter()
            .map(|tab| f.invoke(tab, "tabs_list", json!({})).unwrap()["front"] == true)
            .collect()
    };
    let focus = |label: &str| {
        let window = f.app.get_window(label).unwrap();
        on_window_event(&window, &WindowEvent::Focused(true));
    };
    assert_eq!(asks(), [false, true]);
    focus("main-1");
    assert_eq!(asks(), [true, false]);
    let mut told = std::mem::take(&mut *heard.lock().unwrap());
    told.sort();
    told.dedup();
    assert_eq!(
        told,
        [("main-1".to_owned(), true), ("main-2".to_owned(), false)]
    );
    windows::open_settings(f.handle()).unwrap();
    focus("settings");
    assert_eq!(asks(), [true, false]);

    on_process_gone(&f.webview(&a));
    f.until("the crashed tab still asks", || asks() == [false, true]);
    // 다른 창이 사라지면 남은 창이 묻는다.
    remove(f.handle(), "welcome-1", CloseReason::Tab);
    let left = f.invoke(&a, "tabs_list", json!({})).unwrap();
    assert_eq!(left["front"], true);
}

/// 앞에 탭 창이 없으면 화면에 보이는 창 가운데 마지막으로 앞에 있던 것이 묻는다. 보이는 창이 없으면 마지막으로 앞에 있던 것이고, 먼저 보이게
/// 된 창이 넘겨받는다. 앞에 있는 창은 페이지가 무엇이라 하든 그 창이다. 숨은 탭이 알린 것은 창의 것이 아니다.
#[test]
fn a_covered_window_leaves_the_question_to_a_visible_one() {
    let f = Fixture::new();
    let a = f.open("a");
    let hidden = f.open("hidden");
    f.invoke(&hidden, "tabs_show", json!({ "tab": a })).unwrap();
    f.new_window();
    let b = "welcome-1".to_owned();
    let focus = |label: &str, focused: bool| {
        let window = f.app.get_window(label).unwrap();
        on_window_event(&window, &WindowEvent::Focused(focused));
    };
    let see = |tab: &str, visible: bool| {
        f.invoke(tab, "tabs_set_visible", json!({ "visible": visible }))
            .unwrap();
    };
    let asks = |tab: &str| f.invoke(tab, "tabs_list", json!({})).unwrap()["front"] == true;
    focus("main-1", true);
    see(&a, false);
    assert!(asks(&a), "앞에 있는 창이다");
    focus("main-1", false);
    assert!(asks(&b) && !asks(&a), "a 의 창은 가려졌다");
    see(&b, false);
    assert!(asks(&a) && !asks(&b), "둘 다 가려졌다");
    see(&b, true);
    assert!(asks(&b), "먼저 보이게 된 창이다");
    see(&a, true);
    assert!(asks(&a), "마지막으로 앞에 있던 창이다");
    see(&hidden, false);
    assert!(asks(&a), "숨은 탭이 알렸다");
}

/// 앞 창의 탭이 멈춘 것으로 드러나거나 깨어나면 묻는 창이 바뀌었다고 곧 알린다.
#[test]
fn a_hung_or_woken_tab_tells_who_asks_now() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    let window = f.app.get_window("main-1").unwrap();
    on_window_event(&window, &WindowEvent::Focused(true));
    f.guard(&a);
    let heard: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = heard.clone();
    f.app.listen_any(contract::CHANGED_EVENT, move |event| {
        let list: Value = serde_json::from_str(event.payload()).unwrap();
        if list["front"] == true {
            let window = list["window"].as_str().unwrap().to_owned();
            sink.lock().unwrap().push(window);
        }
    });
    let asks_now = || std::mem::take(&mut *heard.lock().unwrap()).pop();
    let hang = || {
        close(&f, &a, &[&a]);
        let ask = f.next_ask();
        heard.lock().unwrap().clear();
        f.time_out(&a, &ask);
        assert_eq!(asks_now().as_deref(), Some("main-2"));
        ask
    };
    // 받음을 알려 깨어났다.
    let ask = hang();
    f.ack(&a, &ask);
    assert_eq!(asks_now().as_deref(), Some("main-1"));
    f.answer(&a, &ask, false);
    // 답해서 깨어났다.
    let ask = hang();
    f.answer(&a, &ask, false);
    assert_eq!(asks_now().as_deref(), Some("main-1"));
    // 페이지가 새로 떴다.
    hang();
    let page = Url::parse("tauri://localhost/index.html").unwrap();
    on_page_started(&f.webview(&a), &page);
    assert_eq!(asks_now().as_deref(), Some("main-1"));
}

/// 메뉴로 옮기다 실패하면 메뉴를 고른 창의 보이는 탭이 듣는다 — 까닭은 웹뷰가 부른 명령의 거절과 같은 글이다.
#[test]
fn a_move_that_fails_from_the_menu_is_told_to_the_shown_tab() {
    let f = Fixture::new();
    let a = f.open("a");
    let (tx, told) = mpsc::channel();
    f.app.listen_any(contract::FAILED_EVENT, move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()).unwrap());
    });
    // 목록이 낡아 이미 닫힌 창을 골랐다.
    menu(&f, "move-tab-to:main-9", Some("main-1"));
    let failed = told
        .recv_timeout(Duration::from_secs(10))
        .expect("nobody was told");
    let refused = f.invoke(&a, "tabs_move", json!({ "tab": a, "window": "main-9" }));
    assert_eq!(failed["command"], "move");
    assert_eq!(failed["error"], refused.unwrap_err());
}

// ── capability ────────────────────────────────────────────────────────────

fn capabilities() -> Vec<(String, Value)> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|p| {
            let text = std::fs::read_to_string(&p).unwrap();
            (
                p.file_name().unwrap().to_string_lossy().into_owned(),
                serde_json::from_str(&text).unwrap(),
            )
        })
        .collect()
}

/// 권한은 웹뷰 label 로 고른다. `windows` 칸은 탭이 든 OS 창의 label 로 맞춰 봐, 탭이 끌기 · 이벤트 듣기 권한을 잃는다.
#[test]
fn every_capability_selects_webviews_not_windows() {
    let files = capabilities();
    assert!(files.len() >= 4, "{files:?}");
    for (name, capability) in files {
        assert!(capability.get("windows").is_none(), "{name}");
        let webviews = capability["webviews"].as_array().expect(&name);
        assert!(!webviews.is_empty(), "{name}");
    }
}

/// 탭 웹뷰는 창을 닫거나 없애거나 제목을 쓰는 권한이 없다 — 숨은 탭도 같은 창의 것을 부를 수 있어서다. 설정 · 단일 파일 창에는 있다.
#[test]
fn a_tab_webview_has_no_window_closing_permission() {
    let has = |label: &str, permission: &str| {
        capabilities().iter().any(|(_, c)| {
            let applies = c["webviews"].as_array().unwrap().iter().any(|w| {
                let w = w.as_str().unwrap();
                w.strip_suffix('*')
                    .map_or(w == label, |prefix| label.starts_with(prefix))
            });
            let grants = c["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p.as_str().or_else(|| p["identifier"].as_str()) == Some(permission));
            applies && grants
        })
    };
    for permission in [
        "core:window:allow-close",
        "core:window:allow-destroy",
        "core:window:allow-set-title",
    ] {
        for tab in ["project-ab12", "welcome-1"] {
            assert!(!has(tab, permission), "{tab} {permission}");
        }
        assert!(has("file-1", permission), "{permission}");
    }
    assert!(has("settings", "core:window:allow-close"));
    assert!(has("project-ab12", "core:event:allow-listen"));
}

// ── 멈춘 탭 ───────────────────────────────────────────────────────────────

/// 답하지 않는 탭이 있어도 다른 탭의 닫기는 되고, 보이는 탭이 멈춘 탭으로 바뀌지 않는다.
#[test]
fn a_hung_tab_does_not_hold_the_others() {
    let f = Fixture::new();
    let (a, hung, c, d) = (f.open("a"), f.open("hung"), f.open("c"), f.open("d"));
    f.guard(&hung);
    f.guard(&c);
    // 바로 앞에 보던 탭이 멈춘 탭이다.
    f.invoke(&a, "tabs_show", json!({ "tab": hung })).unwrap();
    f.invoke(&a, "tabs_show", json!({ "tab": d })).unwrap();
    close(&f, &d, &[&hung]);
    f.next_ask();
    close(&f, &d, &[&d]);
    assert_eq!(f.layout()[0].0, strings(&[&a, &hung, &c]));
    assert_ne!(f.layout()[0].1, hung, "멈춘 탭을 보이지 않는다");
    let shown = f.layout()[0].1.clone();
    // 물을 것이 있는 탭도 따로 묻고 닫는다.
    close(&f, &a, &[&c]);
    let ask = f.next_ask();
    assert!(f.ack(&c, &ask));
    f.answer(&c, &ask, true);
    assert_eq!(f.layout()[0].0, strings(&[&a, &hung]));
    assert_ne!(f.layout()[0].1, hung, "{shown}");
    // 멈춘 탭을 다시 닫으려 해도 두 번 묻지 않고, 그 탭으로 바꾸지도 않는다.
    close(&f, &a, &[&hung]);
    assert!(f.asks.try_recv().is_err());
    assert_eq!(f.layout()[0].1, a);
}

/// 받음이 없으면 네이티브로 묻는다. 「닫기」 면 닫고 나머지 닫기를 잇는다.
#[test]
fn a_tab_that_never_hears_is_asked_about_natively_and_can_be_closed() {
    let f = Fixture::new();
    let (hung, b) = (f.open("hung"), f.open("b"));
    f.guard(&hung);
    let window = f.window_labels()[0].clone();
    assert!(on_close_requested(f.handle(), &window));
    let ask = f.next_ask();
    assert!(f.hung_questions().is_empty());
    f.time_out(&hung, &ask);
    let (about, reply) = f.hung_questions().pop().expect("nobody was asked");
    assert_eq!(about, hung);
    assert!(f.tabs().has(&b));
    reply(true);
    f.until("the window stayed", || f.layout().is_empty());
}

/// 「기다리기」 는 닫기 · 끝내기를 그만둔 것이다: 탭이 남고 세션도 지금 것을 저장한다. 보이는 탭은 그대로다. 뒤늦게 깨어난 페이지는
/// 거둔 요청임을 알아 묻지 않고, 그 답은 아무것도 닫지 않는다. 다시 끝내면 다시 묻는다.
#[test]
fn waiting_for_a_hung_tab_withdraws_the_quit() {
    let f = Fixture::new();
    let (closed, hung, b) = (f.open("closed"), f.open("hung"), f.open("b"));
    f.guard(&hung);
    f.guard(&b);
    assert!(quit(f.handle()));
    let ask = f.next_ask();
    assert!(!f.tabs().has(&closed));
    f.time_out(&hung, &ask);
    let (_, reply) = f.hung_questions().pop().expect("nobody was asked");
    reply(false);
    f.until("still quitting", || !f.tabs().quitting());
    f.until("still asking", || f.tabs().model().asked(&hung).is_none());
    assert_eq!(f.layout(), [(strings(&[&hung, &b]), b.clone())]);
    assert_eq!(
        f.tabs().model().session().windows[0].projects.len(),
        2,
        "얼린 세션을 풀었다"
    );
    assert!(!f.ack(&hung, &ask));
    f.answer(&hung, &ask, true);
    assert!(f.tabs().has(&hung));
    quit(f.handle());
    assert_ne!(f.next_ask()["request"], ask["request"]);
}

/// 창을 닫으며 다른 탭이 먼저 닫혀 멈춘 탭이 보이게 됐으면, 「기다리기」 뒤에 다른 탭을 보인다 — 멈춘 탭은 탭 줄도 그리지 못한다. 처음부터
/// 그 탭을 보고 있었으면 그대로 둔다. 멈춘 것이 드러난 탭은 그 뒤의 닫기에서도 뒤로 미룬다.
#[test]
fn waiting_does_not_strand_the_person_on_the_hung_tab() {
    let f = Fixture::new();
    let (seen, hung, b, c) = (f.open("seen"), f.open("hung"), f.open("b"), f.open("c"));
    for tab in [&hung, &b, &c] {
        f.guard(tab);
    }
    let wait = |expected: &str| {
        quit(f.handle());
        let ask = f.next_ask();
        f.time_out(&hung, &ask);
        let (_, reply) = f.hung_questions().pop().expect("nobody was asked");
        reply(false);
        f.until("still quitting", || !f.tabs().quitting());
        f.until("the shown tab is wrong", || f.layout()[0].1 == expected);
    };
    // `seen` 이 묻지 않고 닫힌다. 바로 앞에 보던 탭이 멈춘 탭이라 그리로 간다.
    f.invoke(&seen, "tabs_show", json!({ "tab": hung }))
        .unwrap();
    f.invoke(&seen, "tabs_show", json!({ "tab": seen }))
        .unwrap();
    wait(&b);
    f.invoke(&b, "tabs_show", json!({ "tab": hung })).unwrap();
    wait(&hung);
    // 앞에 보던 탭이 멈춘 것으로 드러난 탭이어도 그리로 가지 않는다.
    f.invoke(&b, "tabs_show", json!({ "tab": b })).unwrap();
    close(&f, &c, &[&b]);
    let ask = f.next_ask();
    f.ack(&b, &ask);
    f.answer(&b, &ask, true);
    assert_eq!(f.layout(), [(strings(&[&hung, &c]), c)]);
}

/// 받았다고 한 뒤에 멈춘 탭: 사람이 같은 닫기를 다시 요청하면 받음을 한 번 더 받아 보고, 없으면 네이티브로 묻는다. 먼저 걸린 시계는 새 기다림을
/// 끝내지 않는다. 다시 받았다고 하면 사람의 차례다.
#[test]
fn closing_again_checks_a_tab_that_heard_and_then_hung() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    close(&f, &a, &[&a]);
    let ask = f.next_ask();
    assert!(f.ack(&a, &ask));
    close(&f, &a, &[&a]);
    assert_eq!(f.next_ask(), ask, "같은 요청을 다시 묻는다");
    f.time_out_round(&a, &ask, 0);
    assert!(f.hung_questions().is_empty(), "앞의 시계다");
    assert!(f.ack(&a, &ask));
    f.time_out_round(&a, &ask, 1);
    assert!(f.hung_questions().is_empty(), "질문이 떠 있다");

    // 창의 닫기 단추로 다시 요청해도 같다.
    assert!(on_close_requested(f.handle(), "main-1"));
    let again = f.next_ask();
    assert_eq!(again["request"], ask["request"]);
    f.time_out_round(&a, &again, 2);
    let (about, reply) = f.hung_questions().pop().expect("nobody was asked");
    assert_eq!(about, a);
    // 대화상자가 떠 있는 동안에는 페이지에 다시 묻지 않는다.
    close(&f, &a, &[&a]);
    assert!(f.asks.try_recv().is_err());
    reply(true);
    f.until("the tab stayed", || !f.tabs().has(&a));
}

/// 뜨는 중이라 네이티브로 물은 탭의 페이지가 그사이 떠도, 다시 닫을 때 페이지에 따로 묻지 않는다 — 답은 그 대화상자에서 온다.
#[test]
fn closing_again_leaves_a_native_question_alone() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let a = f.open("a");
    runs.start(windows::project_of_label(&a).unwrap());
    close(&f, &a, &[&a]);
    let _dialog = f.runs_question();
    f.guard(&a);
    close(&f, &a, &[&a]);
    assert!(f.asks.try_recv().is_err());
    assert!(f.tabs().questions.lock().unwrap().is_empty());
}

/// 받았다고 알린 탭은 사람이 얼마나 오래 보든 대신 묻지 않는다.
#[test]
fn a_person_may_take_as_long_as_they_like() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    close(&f, &a, &[&a]);
    let ask = f.next_ask();
    assert!(f.ack(&a, &ask));
    f.time_out(&a, &ask);
    assert!(f.hung_questions().is_empty());
    assert!(f.tabs().has(&a));
}

/// 묻고 나면 시계가 돈다 — 정한 시간 뒤 받음이 없으면 저절로 묻는다.
#[test]
fn the_clock_starts_with_the_question() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    assert_eq!(f.tabs().ack_within(), Duration::from_secs(5));
    *f.tabs().ack_soon.lock().unwrap() = Some(Duration::ZERO);
    close(&f, &a, &[&a]);
    f.until("nobody was asked", || {
        !f.tabs().questions.lock().unwrap().is_empty()
    });
}

/// 탭 하나를 닫으려다 [취소] 한 것은 다른 창에 묻던 닫기를 거두지 않는다.
#[test]
fn a_refusal_only_withdraws_what_it_stands_in_the_way_of() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    let b = f.open("b");
    f.guard(&a);
    f.guard(&b);
    let window = f.window_labels()[0].clone();
    assert!(on_close_requested(f.handle(), &window));
    let whole = f.next_ask();
    assert_eq!(whole["reason"], "window");
    close(&f, &b, &[&b]);
    let single = f.next_ask();
    assert_eq!(single["reason"], "tab");
    f.answer(&b, &single, false);
    assert!(f.tabs().model().asked(&a).is_some());
    f.answer(&a, &whole, true);
    assert!(!f.tabs().has(&a));
    assert!(f.tabs().has(&b));
    assert!(!f.window_labels().contains(&window));
}

/// 네이티브로 묻는 글이 두 언어에 다 있고 이름과 잃는 것을 말한다.
#[test]
fn the_native_questions_are_written_in_both_languages() {
    let registry =
        pw_ext::Registry::from_roots(&semver::Version::new(0, 0, 0), pw_ext::builtin::roots());
    let catalog = pw_i18n::Catalog::from_registry(&registry);
    for (locale, question, lost) in [
        ("en", "tab-hung", "unsaved edits are lost"),
        ("ko", "tab-hung", "편집이 사라집니다"),
        (
            "en",
            "tab-runs",
            "ends these runs and their child processes: dev, web",
        ),
        ("ko", "tab-runs", "자식 프로세스가 중지됩니다: dev, web"),
    ] {
        let l = catalog.localizer(&[locale.to_owned()]);
        let mut args = FluentArgs::new();
        args.set("name", "billing-api");
        args.set("runs", "dev, web");
        args.set("count", 2);
        let text = l.format(question, Some(&args));
        assert!(
            text.contains("billing-api") && text.contains(lost),
            "{text}"
        );
        for part in ["title", "close", "wait"] {
            let id = format!("{question}-{part}");
            assert_ne!(l.format(&id, Some(&args)), id, "{locale}");
        }
        // 누른 단추를 이름으로 가른다.
        assert_ne!(
            l.text(&format!("{question}-close")),
            l.text(&format!("{question}-wait"))
        );
    }
}

/// 닫기 단추를 누른 때만 닫는다 — rfd 가 OS 마다 돌려주는 값([`Reported`] 의 표) 그대로. 그냥 닫힘 · 다른 단추 · 모르는 값은 탭을 남긴다.
/// 이름을 돌려주는 OS 에서는 Return 을 받는 첫 단추가 잃지 않는 쪽이다.
#[test]
fn only_the_close_button_closes_the_tab() {
    use MessageDialogResult::{Cancel, Custom, No, Ok, Yes};
    type Press = fn(&str) -> MessageDialogResult;
    let named: Press = |name| Custom(name.to_owned());
    let table: [(&str, Reported, Press, Press); 3] = [
        ("macos", Reported::Name, named, named),
        ("windows", Reported::Name, named, named),
        ("gtk3", Reported::Slot, |_| Ok, |_| Cancel),
    ];
    for (os, reported, press_first, press_second) in table {
        for (wait, close) in [("Wait", "Close"), ("Same", "Same"), ("", "")] {
            let MessageButtons::OkCancelCustom(first, second) = reported.buttons(wait, close)
            else {
                panic!("two named buttons");
            };
            let closes = |result| reported.pressed_close(&result, wait, close);
            assert_eq!(
                closes(press_first(&first)),
                first == close && wait != close,
                "{os} {wait}"
            );
            assert_eq!(
                closes(press_second(&second)),
                second == close && wait != close,
                "{os} {wait}"
            );
            if reported == Reported::Name {
                assert_eq!(first, wait, "{os}");
            }
            let unknown = Custom("?".to_owned());
            for other in [Cancel, Yes, No, unknown] {
                assert!(!closes(other.clone()), "{os} {wait} {other:?}");
            }
        }
    }
    let here = if cfg!(any(target_os = "macos", windows)) {
        Reported::Name
    } else {
        Reported::Slot
    };
    assert_eq!(Reported::HERE, here);
}

// ── 창 닫기의 연결 ───────────────────────────────────────────────────────

/// 창의 닫기 요청이 앱에 건 처리기(`ipc::on_window_event`)를 지나면 창이 남는다. mock 의 실행 루프가 막지 않은 창을 없애므로, 막는 줄이
/// 빠지면 창이 사라지고 앱이 끝난다.
#[test]
fn the_window_event_handler_prevents_the_close() {
    let f = Fixture::new();
    let a = f.open("a");
    f.guard(&a);
    let Fixture { app, _tmp, .. } = f;
    let window = app.get_webview(&a).unwrap().window();
    let (tx, prevented) = mpsc::channel();
    let mut asked = false;
    app.run(move |app, event| match event {
        tauri::RunEvent::Ready => window.close().unwrap(),
        tauri::RunEvent::WindowEvent { label, event, .. } => {
            let window = app.get_window(&label).unwrap();
            ipc::on_window_event(&window, &event);
            asked = matches!(event, WindowEvent::CloseRequested { .. });
        }
        // 막지 않으면 mock 이 창을 없애고 여기로 온다.
        tauri::RunEvent::ExitRequested { .. } => tx.send(false).unwrap(),
        tauri::RunEvent::MainEventsCleared if asked => {
            // 막았다. 창을 없애 실행 루프를 끝낸다.
            asked = false;
            tx.send(true).unwrap();
            window.destroy().unwrap();
        }
        _ => {}
    });
    assert!(
        prevented.recv().unwrap(),
        "the window closed without asking"
    );
}

// ── 되살리기와 겹친 열기 ─────────────────────────────────────────────────

/// 되살리기가 끝날 때까지 다른 열기는 기다린다. 끝난 뒤에는 되살린 탭을 보일 뿐 새로 만들지 않는다.
#[test]
fn an_open_during_startup_waits_for_the_restore() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let f = f.restart();
    *f.tabs().restoring.lock().unwrap() = true;
    let (tx, opened) = mpsc::channel();
    let (handle, id) = (
        f.handle().clone(),
        windows::project_of_label(&b).unwrap().to_owned(),
    );
    let opener = std::thread::spawn(move || {
        let open = ProjectOpen::default();
        let created = launch::open_project_as(&handle, &id, &open, Activation::Front);
        tx.send(created).unwrap();
    });
    // 기다리지 않으면 이 사이에 열린다. 통과하는 쪽은 이 시간에 기대지 않는다.
    assert!(opened.recv_timeout(Duration::from_millis(200)).is_err());
    assert_eq!(f.layout(), []);
    assert_eq!(restore(f.handle(), Some(&f.registry)), 1);
    let created = opened.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(created, Ok(false));
    opener.join().unwrap();
    assert_eq!(f.layout(), [(strings(&[&a, &b]), b)]);
}

/// 이미 열린 탭이 있어도 되살리기는 그것을 다시 만들지 않고, 저장된 창의 나머지 탭을 잃지 않는다.
#[test]
fn a_restore_skips_tabs_that_are_already_open() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let f = f.restart();
    f.open_id(windows::project_of_label(&b).unwrap(), Activation::Front);
    assert_eq!(restore(f.handle(), Some(&f.registry)), 1);
    assert_eq!(f.layout(), [(strings(&[&b]), b), (strings(&[&a]), a)]);
}

/// 레지스트리를 읽지 못해 되살리지 못한 세션은 사본이 남는다.
#[test]
fn a_session_that_cannot_be_restored_is_kept() {
    let f = Fixture::new();
    f.open("a");
    let f = f.restart();
    let file = f.tabs().file.clone().unwrap();
    let before = std::fs::read_to_string(&file).unwrap();
    assert_eq!(restore(f.handle(), None), 0);
    save_now(f.handle());
    assert_ne!(std::fs::read_to_string(&file).unwrap(), before);
    let backup = file.with_file_name("session.json.bak");
    assert_eq!(std::fs::read_to_string(backup).unwrap(), before);
}

/// 마지막에 앞에 있던 창을 되살리지 못하면 그 앞의 창이 앞에 온다.
#[test]
fn the_last_window_that_comes_back_is_in_front() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    close_after_opening_only(&f, "gone");
    let gone = f.layout()[1].0[0].clone();
    f.registry
        .delete(windows::project_of_label(&gone).unwrap())
        .unwrap();
    let f = f.restart();
    let before = windows::tests::built_focus(&a).len();
    assert_eq!(restore(f.handle(), Some(&f.registry)), 1);
    assert_eq!(windows::tests::built_focus(&a)[before..], [true]);
}

/// 새 창의 새 탭 화면을 프로젝트 하나로 바꾼다.
fn close_after_opening_only(f: &Fixture, name: &str) {
    let project = f.project(name);
    let new_tab = f.layout().last().unwrap().1.clone();
    f.invoke(&new_tab, "tabs_open_here", json!({ "projectId": project }))
        .unwrap();
}

/// 뒤에서 띄운 탭을 다른 탭의 목록이 안다.
#[test]
fn loading_a_restored_tab_behind_is_announced() {
    let f = Fixture::new();
    let (b, _a) = (f.open("b"), f.open("a"));
    let f = f.restart();
    restore(f.handle(), Some(&f.registry));
    let (tx, lists) = mpsc::channel();
    f.app.listen_any(contract::CHANGED_EVENT, move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()).unwrap());
    });
    f.open_id(
        windows::project_of_label(&b).unwrap(),
        Activation::Background,
    );
    let heard = lists.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(heard["tabs"][0]["loaded"], true);
}

// ── 묶음 탭의 실행 ───────────────────────────────────────────────────────

/// 묶음 탭을 닫으면 그 로컬 멤버의 실행도 끝낸다. 그 로컬 멤버의 탭이 따로 있으면 실행은 그 탭의 것이라 남긴다. 묶음 탭의 자리를 그
/// 로컬 멤버가 이어받을 때는 끝낸다 — 사람이 그 창에서 끝낸다고 답했다.
#[test]
fn a_bundle_tab_ends_its_local_members_runs_unless_that_member_has_its_own_tab() {
    for (how, survives) in [("alone", false), ("beside", true), ("replaced", false)] {
        let f = Fixture::new();
        let runs = TestRuns::new();
        let local = f.project("local");
        let run = runs.start(&local);
        let bundle = "b-0000000000000001";
        let place = Place::Host;
        let open = |id: &str, place: &Place| {
            let open = ProjectOpen::default();
            let project = Project {
                id,
                name: "x",
                root: None,
            };
            open_project(f.handle(), &project, &open, Activation::Front, place).unwrap();
        };
        f.app.state::<Launch>().remember_local(bundle, &local);
        open(bundle, &place);
        let tab = windows::project_label(bundle);
        match how {
            "alone" => close_agreeing(&f, &tab),
            "beside" => {
                open(&local, &place);
                close_agreeing(&f, &tab);
            }
            _ => open(
                &local,
                &Place::Instead {
                    tab: tab.clone(),
                    always_close: true,
                },
            ),
        }
        assert!(!f.tabs().has(&tab), "{how}");
        assert_eq!(runs.running(&local, &run), survives, "{how}");
    }
}

// ── 줄 밖으로 끌기 ────────────────────────────────────────────────────────

impl Fixture {
    /// 포인터 아래의 맨 위 탭 창. mock 의 창은 모두 (0, 0) 에 있다.
    fn on_top(&self, window: Option<&str>) {
        *self.tabs().on_top.lock().unwrap() = window.map(str::to_owned);
    }

    fn drag(&self, cmd: &str, page: &str, tab: &str, x: f64, y: f64) {
        assert_eq!(self.drag_near(cmd, page, tab, (x, y), false), json!(true));
    }

    fn drag_near(&self, cmd: &str, page: &str, tab: &str, at: (f64, f64), near: bool) -> Value {
        let at = json!({ "x": at.0, "y": at.1, "grabX": 90, "grabY": 10, "near": near });
        let mut args = json!({ "tab": tab, "at": at });
        if cmd == "tabs_drag_move" {
            args["name"] = json!("name");
        }
        self.invoke(page, cmd, args).unwrap()
    }

    /// 웹뷰에 간 자리 표시를 모은다.
    fn landings(&self) -> mpsc::Receiver<Value> {
        let (tx, rx) = mpsc::channel();
        self.app
            .listen_any(contract::DRAG_OVER_EVENT, move |event| {
                let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
            });
        rx
    }
}

/// 줄 밖에 놓은 탭은 그 자리의 새 창이 된다. 창의 하나뿐인 탭이면 그 창이 옮겨 간다.
#[test]
fn a_tab_dropped_outside_becomes_a_window_there() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    // 제 창의 본문 위에 놓아도 뗀다. 끄는 탭은 뒤 탭이다.
    f.on_top(Some("main-1"));
    f.drag("tabs_drop", &b, &a, 400., 300.);
    let after = [(strings(&[&b]), b.clone()), (strings(&[&a]), a.clone())];
    assert_eq!(f.layout(), after);
    let corner = || f.tabs().model().windows[1].bounds.map(|b| (b.x, b.y));
    assert_eq!(corner(), Some((310, 290)));
    let made = f.app.get_window("main-2").unwrap();
    assert_eq!(f.webview(&a).window().label(), made.label());
    f.on_top(None);
    f.drag("tabs_drop", &a, &a, 500., 200.);
    assert_eq!(f.layout(), after, "창을 새로 만들었다");
    assert_eq!(corner(), Some((410, 190)));
}

/// 다른 창의 탭 줄 위에서는 그 창의 웹뷰에 들어갈 자리를 알리고, 놓으면 그 차례에 든다. 비운 창은 닫힌다. 본문 위에 놓으면 새 창이다.
#[test]
fn a_tab_dropped_on_another_strip_joins_it_in_place() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.new_window();
    let c = f.open("c");
    let landings = f.landings();
    f.on_top(Some("main-1"));
    f.drag("tabs_drag_move", &c, &c, 150., 10.);
    assert_eq!(landings.try_iter().last(), Some(json!({ "index": null })));
    let centers = json!({ "centers": [100, 200] });
    f.invoke(&a, "tabs_drag_slots", centers.clone()).unwrap();
    assert_eq!(
        landings.try_iter().last(),
        None,
        "보이지 않는 탭의 말을 들었다"
    );
    f.invoke(&b, "tabs_drag_slots", centers).unwrap();
    assert_eq!(landings.try_iter().last(), Some(json!({ "index": 1 })));
    f.drag("tabs_drag_move", &c, &c, 250., 10.);
    assert_eq!(landings.try_iter().last(), Some(json!({ "index": 2 })));
    // 본문으로 내려가면 표시를 지운다.
    f.drag("tabs_drag_move", &c, &c, 150., 200.);
    assert_eq!(landings.try_iter().last(), Some(Value::Null));
    f.drag("tabs_drag_move", &c, &c, 250., 10.);
    f.invoke(&b, "tabs_drag_slots", json!({ "centers": [100, 200] }))
        .unwrap();
    // 마지막 움직임과 다른 자리에 놓으면 놓은 자리가 맞다.
    f.drag("tabs_drop", &c, &c, 150., 10.);
    assert_eq!(landings.try_iter().last(), Some(Value::Null));
    assert_eq!(f.layout()[0], (strings(&[&a, &c, &b]), c.clone()));
    assert_eq!(f.layout()[1].0, ["welcome-1"]);

    // 하나 남은 탭도 합치면 빈 창은 닫힌다. 받을 웹뷰가 끝내 자리를 알리지 않으면 끝에 든다.
    f.drag("tabs_drop", "welcome-1", "welcome-1", 150., 10.);
    assert_eq!(f.layout()[0].0, strings(&[&a, &c, &b, "welcome-1"]));
    assert_eq!(f.window_labels(), ["main-1"]);
}

/// 줄에 들자마자 놓아 받을 웹뷰의 탭 자리를 모르면 물어서 놓은 차례에 넣는다. 움직임을 한 번도 보내지 못했어도 같다.
#[test]
fn a_quick_drop_still_lands_where_it_was_dropped() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.new_window();
    let c = f.open("c");
    let target = f.webview(&b);
    // 자리를 묻는 말에만 답한다.
    f.app.listen_any(contract::DRAG_OVER_EVENT, move |event| {
        if event.payload() != r#"{"index":null}"# {
            return;
        }
        let target = target.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            invoke(&target, "tabs_drag_slots", json!({ "centers": [100, 200] })).unwrap();
        });
    });
    f.on_top(Some("main-1"));
    f.drag("tabs_drop", &c, &c, 150., 10.);
    assert_eq!(f.layout()[0], (strings(&[&a, &c, &b]), c));
}

/// 웹뷰 바로 밖의 여유에서는 다른 창의 탭 줄 위일 때만 줄 밖이다.
#[test]
fn the_slack_around_the_page_belongs_to_another_strip_if_one_shows_there() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.new_window();
    let c = f.open("c");
    let before = f.layout();
    f.on_top(None);
    for cmd in ["tabs_drag_move", "tabs_drop"] {
        let taken = f.drag_near(cmd, &c, &c, (50., -14.), true);
        assert_eq!(taken, json!(false), "{cmd}");
        assert_eq!(f.layout(), before, "{cmd}");
    }
    f.on_top(Some("main-1"));
    // mock 의 창은 모두 (0, 0) 에 있어 줄 위의 y 는 0 이상이다.
    for cmd in ["tabs_drag_move", "tabs_drop"] {
        let taken = f.drag_near(cmd, &c, &c, (50., 14.), true);
        assert_eq!(taken, json!(true), "{cmd}");
    }
    assert_eq!(f.layout()[0].0, strings(&[&a, &b, &c]));
}

/// 끄던 페이지가 멈춘 뒤 다른 탭을 보여도, 그 창이 포커스를 잃으면 거둔다.
#[test]
fn a_blur_ends_the_drag_of_a_page_that_is_no_longer_shown() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.new_window();
    f.drag("tabs_drag_move", &b, &b, 150., 200.);
    f.invoke(&a, "tabs_show", json!({ "tab": a })).unwrap();
    let blur = |window: &str| {
        let window = f.app.get_window(window).unwrap();
        on_window_event(&window, &WindowEvent::Focused(false));
    };
    blur("main-2");
    assert!(f.tabs().drag.lock().unwrap().is_some());
    blur("main-1");
    assert!(f.tabs().drag.lock().unwrap().is_none());
}

/// 거두거나, 받을 창이 사라지거나, 끄던 페이지가 죽거나, 창이 포커스를 잃으면 탭은 그대로이고 자리 표시가 남지 않는다.
#[test]
fn a_drag_that_is_given_up_leaves_nothing() {
    let f = Fixture::new();
    let (a, _) = (f.open("a"), f.open("b"));
    f.new_window();
    let c = f.open("c");
    let before = f.layout();
    let landings = f.landings();
    let window = f.app.get_window("main-2").unwrap();
    let ends: [(&str, &dyn Fn()); 3] = [
        ("Esc", &|| {
            f.invoke(&c, "tabs_drag_end", json!({})).unwrap();
        }),
        ("blur", &|| {
            on_window_event(&window, &WindowEvent::Focused(false));
        }),
        ("crash", &|| on_process_gone(&f.webview(&c))),
    ];
    for (how, end) in ends {
        f.on_top(Some("main-1"));
        f.drag("tabs_drag_move", &c, &c, 150., 10.);
        // 끌지 않는 페이지의 끝은 듣지 않는다.
        f.invoke(&a, "tabs_drag_end", json!({})).unwrap();
        assert_ne!(landings.try_iter().last(), Some(Value::Null), "{how}");
        end();
        assert_eq!(landings.try_iter().last(), Some(Value::Null), "{how}");
        assert!(f.tabs().drag.lock().unwrap().is_none(), "{how}");
        assert_eq!(f.layout(), before, "{how}");
    }

    let f = Fixture::new();
    f.open("a");
    f.new_window();
    let (c, d) = (f.open("c"), f.open("d"));
    f.on_top(Some("main-1"));
    f.drag("tabs_drag_move", &d, &d, 150., 10.);
    f.tabs().model().remove_window("main-1");
    f.on_top(None);
    f.drag("tabs_drop", &d, &d, 150., 10.);
    assert_eq!(f.layout(), [(strings(&["welcome-1", &c, &d]), d)]);
}

/// 부른 웹뷰의 창에 있는 탭만 끈다.
#[test]
fn a_tab_of_another_window_cannot_be_dragged() {
    let f = Fixture::new();
    let a = f.open("a");
    f.new_window();
    let at = json!({ "x": 0, "y": 99, "grabX": 0, "grabY": 0, "near": false });
    for cmd in ["tabs_drag_move", "tabs_drop"] {
        let args = json!({ "tab": a, "name": "a", "at": at });
        assert!(f.invoke("welcome-1", cmd, args).is_err(), "{cmd}");
    }
    assert!(f.tabs().drag.lock().unwrap().is_none());
}

// ── 옮기기의 실패 ────────────────────────────────────────────────────────

/// 옮기다 실패하면(새 창을 만들지 못함 · 옛 창에 보일 탭을 띄우지 못함) 탭은 있던 자리에 그대로다.
#[test]
fn a_failed_move_leaves_the_tab_where_it_was() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    let before = f.layout();
    WindowBuilder::new(&f.app, "main-2").build().unwrap();
    assert!(move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).is_err());
    assert_eq!(f.layout(), before);
    assert_eq!(f.webview(&b).window().label(), f.window_labels()[0]);

    // 띄우지 않은 탭의 label 을 다른 웹뷰가 쥐고 있어 띄울 수 없다.
    f.tabs().model().entry_mut(&a).unwrap().loaded = false;
    assert!(move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).is_err());
    assert_eq!(f.layout(), before);
}

/// 보이던 탭을 옮기면 옛 창에 남는 탭이 죽은 탭일 때 오류 페이지를 보인다.
#[test]
fn a_crashed_tab_left_behind_shows_the_error_page() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    on_process_gone(&f.webview(&a));
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert_eq!(query(&f, &a), CRASHED_QUERY);
}

/// 옮길 웹뷰나 창을 찾지 못해 일찍 돌아가도 방금 만든 빈 창은 남지 않는다.
#[test]
fn a_move_that_stops_early_leaves_no_empty_window() {
    let f = Fixture::new();
    let (_, b) = (f.open("a"), f.open("b"));
    f.tabs().model().windows[0].label = "gone".into();
    assert!(move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).is_err());
    assert_eq!(DISCARDED.take(), ["main-2"]);
    assert_eq!(f.window_labels(), ["gone"]);
}

/// 웹뷰를 옮기지 못했는데 되돌리지도 못하면 그 탭은 죽은 탭이다: 있던 자리에서 오류 페이지로 새로 뜨고 [다시 읽기] 로 돌아온다. 되돌렸으면
/// 그대로다. 연결은 닫고 실행은 남긴다.
#[test]
fn a_webview_lost_in_a_move_becomes_a_crashed_tab() {
    let f = Fixture::new();
    let runs = TestRuns::new();
    let (_, b) = (f.open("a"), f.open("b"));
    let id = windows::project_of_label(&b).unwrap();
    let run = runs.start(id);
    connect(&f, &b);
    let before = f.layout();
    let fail = |times| f.tabs().failing_puts.store(times, Ordering::Relaxed);

    fail(1);
    assert!(move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).is_err());
    assert_eq!(f.layout(), before);
    assert!(!f.tabs().is_dead(&b));
    assert_eq!(connections(&f, &b), 1);

    fail(2);
    assert!(move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).is_err());
    assert_eq!(f.layout(), before);
    assert!(f.tabs().is_dead(&b));
    assert_eq!(connections(&f, &b), 0);
    assert!(runs.running(id, &run));
    assert_eq!(query(&f, &b), CRASHED_QUERY);
    assert_eq!(f.window_labels(), ["main-1"]);
    f.invoke(&b, "tabs_reload", json!({})).unwrap();
    assert!(!f.tabs().is_dead(&b));
    assert!(query(&f, &b).contains(id));
}

/// 새 창을 만들기 바로 앞에 온 ⌘Q 는 그 창을 모른다 — 목록에 든 뒤 거둔다. 줄을 서 있던 끝내기는 남은 창도 닫지 않는다.
#[test]
fn a_quit_that_lands_in_the_middle_of_a_move_is_withdrawn() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    f.tabs().quit_in_move.store(true, Ordering::Relaxed);
    move_tab(f.handle(), &b, &MoveTo::NewWindow(None)).unwrap();
    assert!(!f.tabs().quitting());
    // 줄 서 있던 끝내기가 지나간 것을 보려고 다른 스레드로 넘어가는 일을 하나 더 시킨다.
    menu(&f, "tabs.new", Some("main-2"));
    f.until("no new tab", || f.layout().last().unwrap().0.len() == 2);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(
        f.layout(),
        [
            (strings(&[&a]), a.clone()),
            (strings(&[&b, "welcome-1"]), "welcome-1".to_owned())
        ]
    );
    let saved = f.tabs().model().session();
    assert_eq!(saved.windows.len(), 2, "세션이 굳지 않았다");
}
