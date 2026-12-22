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

thread_local! {
    /// 이 스레드에서 단 창 제목(창 label, 제목).
    static TITLES: std::cell::RefCell<Vec<(String, String)>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub(super) fn titled(window: &str, title: &str) {
    TITLES.with(|t| t.borrow_mut().push((window.to_owned(), title.to_owned())));
}

fn take_titles() -> Vec<(String, String)> {
    TITLES.with(|t| std::mem::take(&mut *t.borrow_mut()))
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
            .manage(Tabs::new(&paths.data))
            .manage(PendingOpens::default())
            .manage(FileWindows::default())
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

    fn answer(&self, id: &str, ask: &Value, close: bool) {
        self.invoke(
            id,
            "tabs_answer_close",
            json!({ "request": ask["request"], "close": close }),
        )
        .unwrap();
    }

    fn new_window(&self) -> String {
        let tabs = self.tabs();
        let _ops = tabs.ops();
        let entry = Entry::new_tab(tabs.model().next_new_tab_label());
        let id = entry.id.clone();
        open_window(self.handle(), vec![entry], &id, None, true).unwrap()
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

// ── 마지막 탭의 규칙 ─────────────────────────────────────────────────────

fn close(f: &Fixture, from: &str, tabs: &[&str]) {
    f.invoke(from, "tabs_close", json!({ "tabs": tabs }))
        .unwrap();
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
        let new = pw_run::runs::NewRun {
            project_id: project.to_owned(),
            config: "dev".into(),
            name: "dev".into(),
            launched_by: pw_run::runs::LaunchedBy::Window { window: None },
            worktree: None,
            cwd: None,
            profile: None,
            relaunch: pw_run::runs::Relaunch::None,
            size: (80, 24),
            restart_of: None,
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
            "close" => close(&f, &tab, &[&tab]),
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
        json!([{ "window": f.window_labels()[0], "title": "a" }])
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

// ── 옮기기 ────────────────────────────────────────────────────────────────

/// 옮긴 탭은 같은 웹뷰다(정리가 돌지 않는다). 두 창의 탭 줄 · 제목이 맞고, 비운 창은 닫힌다.
#[test]
fn moving_a_tab_keeps_its_webview_and_closes_an_emptied_window() {
    let f = Fixture::new();
    let (a, b) = (f.open("a"), f.open("b"));
    connect(&f, &b);
    move_tab(f.handle(), &b, None).unwrap();
    assert_eq!(
        f.layout(),
        [(strings(&[&a]), a.clone()), (strings(&[&b]), b.clone())]
    );
    let windows = f.window_labels();
    assert_eq!(f.webview(&b).window().label(), windows[1]);
    assert_eq!(connections(&f, &b), 1);
    // 하나뿐인 탭을 새 창으로 옮기는 것은 아무것도 하지 않는다.
    move_tab(f.handle(), &b, None).unwrap();
    assert_eq!(f.window_labels(), windows);
    move_tab(f.handle(), &b, Some(&windows[0])).unwrap();
    assert_eq!(f.layout(), [(strings(&[&a, &b]), b.clone())]);
    assert_eq!(connections(&f, &b), 1);
    assert!(move_tab(f.handle(), &b, Some("settings")).is_err());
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
