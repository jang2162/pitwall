//! 에디터 탭의 새 창(tabs/popout.rs). mock 웹뷰는 `window.open` 을 부르지 않으므로 [`popout::opener`] 가 부르는 함수를 바로 부른다.

use std::sync::atomic::AtomicBool;

use super::super::popout::{Place, admits, aside, build, is_page, page_for};
use super::*;

const PAGE: &str = "tauri://localhost/index.html";
const WINDOW: &str = "tauri://localhost/tab-window.html";

fn url(text: &str) -> Url {
    text.parse().unwrap()
}

/// 앱 페이지가 한 번 뜬 뒤의 것.
fn fixture() -> Fixture {
    let f = Fixture::new();
    let _ = f.tabs().page.set(url(PAGE));
    f
}

/// 그 탭의 페이지가 창을 연다. 창의 label 을 돌려준다.
fn open(f: &Fixture, tab: &str) -> String {
    let page = page_for(f.handle(), tab, &url(WINDOW)).expect("the tab may open a window");
    build(f.handle(), tab, page, |b| b)
        .unwrap()
        .label()
        .to_owned()
}

fn destroyed(window: &str) -> bool {
    POPOUTS_DESTROYED
        .lock()
        .unwrap()
        .iter()
        .any(|w| w == window)
}

/// 창 label 은 시험마다 `popout-1` 부터다. 나란히 도는 시험과 겹치지 않게 번호를 띄운다.
fn number_from(f: &Fixture, next: u64) {
    f.tabs().popouts().next = next;
}

#[test]
fn only_the_window_page_of_the_app_opens() {
    let f = fixture();
    let tab = f.open("alpha");
    assert!(page_for(f.handle(), &tab, &url(WINDOW)).is_some());
    for other in [
        "https://example.com/",
        "https://example.com/tab-window.html",
        "about:blank",
        PAGE,
        "tauri://localhost/",
        "tauri://localhost/tab-window.html?window=settings",
        "tauri://localhost/tab-window.html#x",
        "tauri://user@localhost/tab-window.html",
        "tauri://localhost/tab-window.html/",
        "tauri://localhost/tab-window.html/../index.html",
        "tauri://other/tab-window.html",
        "http://tauri.localhost/tab-window.html",
        "javascript:1",
        "data:text/html,x",
        "file:///tab-window.html",
    ] {
        assert!(page_for(f.handle(), &tab, &url(other)).is_none(), "{other}");
    }
    // Windows 와 개발 서버의 앱 페이지는 다른 곳에 있다.
    for page in [
        "http://tauri.localhost/index.html",
        "http://127.0.0.1:5173/",
    ] {
        assert!(!is_page(&url(page), &url(WINDOW)));
        assert!(is_page(
            &url(page),
            &url(page).join("/tab-window.html").unwrap()
        ));
    }
}

#[test]
fn only_a_live_project_tab_opens_one() {
    let f = fixture();
    let tab = f.open("alpha");
    let new_tab = open_new_tab(f.handle(), &NewTabIn::Host).unwrap();
    for other in [&new_tab, "settings", "file-1", "popout-1", "project-gone"] {
        assert!(
            page_for(f.handle(), other, &url(WINDOW)).is_none(),
            "{other}"
        );
    }
    f.tabs().model().entry_mut(&tab).unwrap().dead = true;
    assert!(page_for(f.handle(), &tab, &url(WINDOW)).is_none());
    f.tabs().model().entry_mut(&tab).unwrap().dead = false;
    f.tabs().model().quitting = true;
    assert!(page_for(f.handle(), &tab, &url(WINDOW)).is_none());
}

/// 새 창은 빈 문서에서 제 페이지로 한 번만 간다.
#[test]
fn the_window_goes_nowhere_else() {
    let (page, shown) = (url(PAGE), AtomicBool::new(false));
    let goes = |to: &str| admits(&page, &shown, &url(to));
    assert!(goes("about:blank"));
    assert!(!goes("https://example.com/"));
    assert!(!goes(PAGE));
    assert!(goes(WINDOW));
    for to in [WINDOW, "about:blank", PAGE, "https://example.com/"] {
        assert!(!goes(to), "{to}");
    }
}

/// 새 창의 label 로는 앱 명령도 플러그인 명령도 부를 수 없다.
#[test]
fn the_window_may_call_nothing() {
    let f = fixture();
    let tab = f.open("alpha");
    let window = open(&f, &tab);
    let webview = f.webview(&window);
    for (command, _) in crate::app_commands::COMMANDS {
        let refused = invoke(&webview, command, json!({})).unwrap_err();
        assert_eq!(refused, crate::app_commands::refusal(command), "{command}");
    }
    for (file, capability) in capabilities() {
        let patterns = capability["webviews"].as_array().unwrap();
        for pattern in patterns {
            let pattern = pattern.as_str().unwrap();
            let matched = pattern
                .strip_suffix('*')
                .map_or(pattern == window, |prefix| window.starts_with(prefix));
            assert!(!matched, "{file}: {pattern}");
        }
        assert!(capability.get("windows").is_none(), "{file}");
    }
}

/// 새 창의 페이지에서는 어떤 스크립트도 돌지 않는다. 앱의 CSP 는 앱의 스크립트를 허용하므로 페이지가 더 좁힌다.
#[test]
fn the_page_runs_no_script() {
    let page = include_str!("../../../../public/tab-window.html");
    assert!(page.contains("default-src 'none'; script-src 'none';"));
    assert_eq!(page.matches("<script").count(), 0);
}

#[test]
fn a_page_learns_and_closes_only_its_own_windows() {
    let f = fixture();
    number_from(&f, 100);
    let (a, b) = (f.open("alpha"), f.open("beta"));
    let first = open(&f, &a);
    let claim = |tab: &str| f.invoke(tab, "tab_window_claim", json!({})).unwrap();
    assert_eq!(claim(&b), Value::Null);
    assert_eq!(claim(&a), json!(first));
    assert_eq!(claim(&a), Value::Null);
    let second = open(&f, &a);
    assert_eq!(claim(&a), json!(second));

    let close =
        |tab: &str, window: &str| f.invoke(tab, "tab_window_close", json!({ "window": window }));
    assert!(close(&b, &first).is_err());
    assert!(!destroyed(&first));
    close(&a, &first).unwrap();
    assert!(destroyed(&first) && !destroyed(&second));
    // 이미 닫힌 창이면 할 것이 없다.
    close(&a, &first).unwrap();
}

/// 메뉴로 여는 새 창은 지금 창에서 비껴, 그 창이 있는 화면 안에 온전히 든다.
#[test]
fn a_window_opened_from_the_menu_stays_on_the_screen() {
    let screen = |x, y, width, height| Bounds {
        x,
        y,
        width,
        height,
    };
    // 메뉴 막대 24, Dock 85.
    let main = screen(0, 24, 1920, 971);
    let size = (480., 415.);
    let at = |window, area, size, taken: &[(f64, f64)]| {
        let Place {
            left,
            top,
            width,
            height,
        } = aside(window, area, size, taken);
        let (x, y) = (f64::from(area.x), f64::from(area.y));
        let (right, bottom) = (x + f64::from(area.width), y + f64::from(area.height));
        // 제목 줄(macOS 28, Windows 31)까지 화면 안이다.
        assert!(left >= x && top >= y, "{left},{top}");
        assert!(left + width <= right && top + height + 31. <= bottom);
        (left, top, width, height)
    };
    assert_eq!(at((40., 90.), main, size, &[]), (88., 138., 480., 415.));
    // 본 창이 전체 화면이다.
    assert_eq!(at((0., 0.), main, size, &[]), (48., 48., 480., 415.));
    // 본 창이 오른쪽 아래 끝에 있거나 화면 밖으로 나가 있다.
    assert_eq!(at((1700., 900.), main, size, &[]).0, 1440.);
    assert_eq!(at((-600., 90.), main, size, &[]).0, 0.);
    // 새 창이 화면보다 크다.
    let small = screen(0, 24, 800, 500);
    assert_eq!(
        at((40., 90.), small, (1100., 900.), &[]),
        (0., 24., 800., 460.)
    );
    // 본 창이 왼쪽 · 아래 모니터에 있다.
    let left = screen(-1440, 0, 1440, 900);
    assert_eq!(at((-1400., 50.), left, size, &[]).0, -1352.);
    let below = screen(0, 1080, 1440, 900);
    assert_eq!(at((40., 1100.), below, size, &[]).1, 1148.);
    // 이미 있는 새 창과 꼭 포개지지 않는다. 자리가 다 찼으면 포갠다.
    let first = at((40., 90.), main, size, &[(88., 138.)]);
    assert_eq!((first.0, first.1), (116., 166.));
    let corner = (1440., 540.);
    let last = at((1700., 900.), main, size, &[corner]);
    assert_eq!((last.0, last.1), corner);
}

#[test]
fn a_page_asks_where_to_open_a_window() {
    let f = fixture();
    number_from(&f, 500);
    let (a, b) = (f.open("alpha"), f.open("beta"));
    let ask = |tab: &str, from: Value| {
        let args = json!({ "from": from, "width": 480., "height": 415. });
        f.invoke(tab, "tab_window_beside", args).unwrap()
    };
    let place = ask(&a, Value::Null);
    assert_eq!(
        (&place["width"], &place["height"]),
        (&json!(480.), &json!(415.))
    );
    // 남의 창을 대면 제 탭의 창 옆이다.
    let theirs = open(&f, &b);
    assert_eq!(ask(&a, json!(theirs)), ask(&a, Value::Null));
}

/// 새 창이 앞일 때 「프로젝트 탭 닫기」 는 그 창을 그리는 탭에 간다. 본 창에 다른 프로젝트가 보여도 같다.
#[test]
fn closing_the_project_tab_from_its_window_reaches_the_owner() {
    let f = fixture();
    number_from(&f, 600);
    let (a, b) = (f.open("alpha"), f.open("beta"));
    let window = open(&f, &a);
    let main = f.window_labels()[0].clone();
    let closes = |window: &str| crate::menu::tab_closed_from(f.handle(), Some(window));
    assert_eq!(f.layout()[0].1, b);
    assert_eq!(closes(&main).as_ref(), Some(&b));
    assert_eq!(closes(&window).as_ref(), Some(&a));
    // 닫을 탭이 없는 창이면 메뉴 항목이 흐리다.
    assert_eq!(closes("settings"), None);
    assert_eq!(crate::menu::tab_closed_from(f.handle(), None), None);

    let (tx, heard) = mpsc::channel();
    f.app
        .listen_any(crate::menu::MENU_ACTION_EVENT, move |event| {
            let _ = tx.send(event.payload().to_owned());
        });
    crate::menu::run_tab_action(f.handle(), "tabs.close", Some(window)).unwrap();
    assert_eq!(heard.try_iter().collect::<Vec<_>>(), ["\"tabs.close\""]);
}

/// 새 창에서 묻고 [취소] 하면 아무것도 닫히지 않고, 본 창이 보이던 탭도 그대로다.
#[test]
fn a_close_refused_in_the_window_leaves_the_project_window_alone() {
    let f = fixture();
    number_from(&f, 700);
    let (a, b) = (f.open("alpha"), f.open("beta"));
    f.guard(&a);
    let window = open(&f, &a);
    let refuse = || {
        f.invoke(&a, "tabs_close", json!({ "tabs": [a] })).unwrap();
        f.answer(&a, &f.next_ask(), false);
    };
    f.tabs().model().set_focused(&window, true);
    refuse();
    assert_eq!(f.layout()[0], (strings(&[&a, &b]), b.clone()));
    assert!(!destroyed(&window));
    // 본 창에서 묻고 거절했으면 그 탭을 보인다.
    f.tabs().model().set_focused(&window, false);
    refuse();
    assert_eq!(f.layout()[0], (strings(&[&a, &b]), a.clone()));

    f.tabs().model().set_focused(&window, true);
    f.invoke(&a, "tabs_close", json!({ "tabs": [a] })).unwrap();
    f.answer(&a, &f.next_ask(), true);
    f.until("the window stayed", || destroyed(&window));
    assert_eq!(f.layout()[0], (strings(&[&b]), b));
}

/// 그릴 페이지가 사라진 창은 남지 않는다. 다른 탭의 창은 그대로다.
#[test]
fn a_window_goes_with_the_page_that_draws_it() {
    let f = fixture();
    number_from(&f, 200);
    let (a, b) = (f.open("alpha"), f.open("beta"));
    let kept = open(&f, &b);
    let gone = |what: &str, window: &str| f.until(what, || destroyed(window));

    let window = open(&f, &a);
    ipc::on_page_load(
        &f.webview(&a),
        tauri::webview::PageLoadEvent::Started,
        &url(PAGE),
    );
    gone("the reload", &window);

    let window = open(&f, &a);
    on_process_gone(&f.webview(&a));
    gone("the crash", &window);
    f.tabs().model().entry_mut(&a).unwrap().dead = false;

    let window = open(&f, &a);
    close(&f, &a, &[&a]);
    gone("closing the tab", &window);
    assert!(!destroyed(&kept));
}

/// 새 창은 탭이 다른 창으로 가도 남는다 — 그리는 페이지가 그대로다.
#[test]
fn moving_the_tab_keeps_its_windows() {
    let f = fixture();
    number_from(&f, 300);
    let a = f.open("alpha");
    f.open("beta");
    let window = open(&f, &a);
    move_tab(f.handle(), &a, &MoveTo::NewWindow(None)).unwrap();
    std::thread::sleep(Duration::from_millis(50));
    assert!(!destroyed(&window));
}

/// 끝내기는 새 창을 먼저 닫지 않는다 — 탭이 거절하면 그대로 남아야 한다.
#[test]
fn quitting_leaves_the_windows_to_their_tabs() {
    let f = fixture();
    number_from(&f, 400);
    let a = f.open("alpha");
    f.guard(&a);
    let window = open(&f, &a);
    assert!(quit(f.handle()));
    let ask = f.next_ask();
    f.answer(&a, &ask, false);
    assert!(!destroyed(&window) && !f.tabs().quitting());
    assert!(quit(f.handle()));
    let ask = f.next_ask();
    f.answer(&a, &ask, true);
    f.until("the tab closed", || destroyed(&window));
}

/// 닫기 단추를 누르면 창은 탭이 옮겨질 때까지 남는다. 먼저 사라지면 브라우저가 옮길 탭의 사건 듣기를 뗀다.
#[test]
fn the_close_button_waits_for_the_page_to_move_its_tabs() {
    let f = fixture();
    number_from(&f, 500);
    let a = f.open("alpha");
    let window = open(&f, &a);
    let (tx, told) = std::sync::mpsc::channel();
    f.handle()
        .listen_any(contract::WINDOW_CLOSING_EVENT, move |event| {
            let window: String = serde_json::from_str(event.payload()).unwrap();
            tx.send(window).unwrap();
        });
    assert!(on_close_requested(f.handle(), &window));
    // 다시 눌러도 한 번만 알린다.
    assert!(on_close_requested(f.handle(), &window));
    assert_eq!(told.recv_timeout(Duration::from_secs(5)).unwrap(), window);
    assert!(told.try_recv().is_err());
    assert!(!destroyed(&window));
    f.invoke(&a, "tab_window_close", json!({ "window": window }))
        .unwrap();
    assert!(destroyed(&window) && f.tabs().has(&a));
}

/// 페이지가 답하지 않아도 창은 남지 않는다.
#[test]
fn a_window_whose_page_does_not_answer_closes_anyway() {
    let f = fixture();
    number_from(&f, 600);
    let a = f.open("alpha");
    let window = open(&f, &a);
    *f.tabs().ack_soon.lock().unwrap() = Some(Duration::from_millis(20));
    assert!(on_close_requested(f.handle(), &window));
    f.until("the wait", || destroyed(&window));
    assert!(f.tabs().popouts().labels_of(&a).is_empty());
}

/// 알릴 페이지가 없으면 막지 않는다. 사라진 창은 적어 둔 것에서 빠지고 탭은 그대로다.
#[test]
fn a_window_without_its_page_closes_at_once() {
    let f = fixture();
    let a = f.open("alpha");
    let window = open(&f, &a);
    f.tabs().model().entry_mut(&a).unwrap().dead = true;
    assert!(!on_close_requested(f.handle(), &window));
    let os_window = f.handle().get_window(&window).unwrap();
    on_window_event(&os_window, &WindowEvent::Destroyed);
    assert!(f.tabs().popouts().labels_of(&a).is_empty());
    assert!(f.tabs().has(&a));
}

/// 새 창에는 제 스크립트가 없다. 거기서 고른 메뉴의 액션은 그 화면을 그리는 탭이 받는다 — 그 탭이 가려져 있어도.
#[test]
fn a_menu_action_in_the_window_goes_to_the_tab_that_draws_it() {
    let f = fixture();
    let a = f.open("alpha");
    let window = open(&f, &a);
    let b = f.open("beta");
    assert!(f.tabs().is_shown(&b) && !f.tabs().is_shown(&a));
    assert_eq!(crate::menu::webview_shown_in(f.handle(), &window), a);
    f.invoke(&a, "tab_window_close", json!({ "window": window }))
        .unwrap();
    assert_eq!(crate::menu::webview_shown_in(f.handle(), &window), window);
}

/// 다른 탭의 창 · 새 창이 아닌 창을 앞으로 가져오지 못한다. 앱이 뒤에 있으면(시험 앱) 아무것도 하지 않는다.
#[test]
fn a_page_raises_only_its_own_windows() {
    let f = fixture();
    let (a, b) = (f.open("alpha"), f.open("beta"));
    let window = open(&f, &a);
    let raise =
        |tab: &str, window: &str| f.invoke(tab, "tab_window_raise", json!({ "window": window }));
    raise(&a, &window).unwrap();
    assert!(raise(&b, &window).is_err());
    assert!(raise(&a, &f.window_labels()[0]).is_err());
}
