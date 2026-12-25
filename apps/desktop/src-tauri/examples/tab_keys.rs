//! 자식 웹뷰에서 키가 가는 차례를 실제 창으로 보는 재현 프로그램. `src/tab_keys.rs` 를 그대로 쓰고 앱과 같은 길(`Window::add_child`)로
//! 웹뷰를 만든다. 키는 자기 앱의 이벤트 줄에 넣으므로 사람의 앱에 가지 않고, 앞에 나선 것이 보이면 바로 끝난다.
//!
//! `node apps/desktop/scripts/tab-keys-check.mjs` 로 돌린다 — 키마다 페이지 · 메뉴가 받은 것은 여기서, 경고음(`NSBeep`)은 그 스크립트가
//! 디버거로 본다. `wry` · `tao` · `tauri` 의 판을 올렸거나 `src/tab_keys.rs` 를 고쳤으면 돌린다. 한글 입력기와 앱의 키맵은 보지 않는다
//! (docs/design/20-project-tabs.md 「손으로 확인할 것」).

#[cfg(target_os = "macos")]
#[path = "../src/tab_keys.rs"]
mod tab_keys;

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("macOS only");
}

#[cfg(target_os = "macos")]
fn main() {
    probe::run();
}

#[cfg(target_os = "macos")]
mod probe {
    use std::borrow::Cow;
    use std::ffi::CString;
    use std::sync::Mutex;
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{Encode, Encoding, msg_send};
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::test::{mock_context, noop_assets};
    use tauri::webview::WebviewBuilder;
    use tauri::window::WindowBuilder;
    use tauri::{ActivationPolicy, AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl};

    use crate::tab_keys;

    /// 페이지는 ⌘P 만 처리한다.
    const PAGE: &str = r#"<body tabindex="0"><input id="i"><script>
        const send = (path) => fetch("probe://localhost/" + path);
        window.addEventListener("keydown", (e) => {
            if (e.metaKey && e.code === "KeyP") e.preventDefault();
            send("seen/" + (e.metaKey ? "cmd-" : "") + e.code + (e.repeat ? "-repeat" : ""));
        });
        document.body.focus();
        send("ready");
    </script>"#;

    const CMD: usize = 0x10_0000;
    const CTRL: usize = 0x4_0000;
    const FUNCTION: usize = 0x80_0000;
    const ARROW: usize = 0xA0_0000;

    struct Key {
        label: &'static str,
        text: &'static str,
        code: u16,
        flags: usize,
        in_input: bool,
        /// 누른 뒤 이어지는 반복의 수.
        repeats: usize,
        /// 바로 뒤에 마우스 움직임을 줄지어 넣는다. 웹 프로세스가 답할 때의 `currentEvent` 가 키가 아니게 된다.
        then_mouse: bool,
        /// 있어야 하는 것: 페이지의 keydown(`seen/…`), 메뉴 이벤트(`menu …`). 온 차례대로.
        expect: &'static [&'static str],
    }

    const fn key(
        label: &'static str,
        text: &'static str,
        code: u16,
        flags: usize,
        expect: &'static [&'static str],
    ) -> Key {
        Key {
            label,
            text,
            code,
            flags,
            in_input: false,
            repeats: 0,
            then_mouse: false,
            expect,
        }
    }

    const fn in_input(key: Key) -> Key {
        Key {
            in_input: true,
            ..key
        }
    }

    const KEYS: &[Key] = &[
        key("a on the page", "a", 0, 0, &["seen/KeyA"]),
        key(
            "Down on the page",
            "\u{F701}",
            125,
            ARROW,
            &["seen/ArrowDown"],
        ),
        key("Up on the page", "\u{F700}", 126, ARROW, &["seen/ArrowUp"]),
        key("Enter on the page", "\r", 36, 0, &["seen/Enter"]),
        key("Escape on the page", "\u{1b}", 53, 0, &["seen/Escape"]),
        // `TaoView` 의 `cancelOperation:` 은 지금 이벤트의 `keyCode` 를 읽는다. 마우스 이벤트면 앱이 죽는다.
        Key {
            then_mouse: true,
            ..key("Escape, then the mouse", "\u{1b}", 53, 0, &["seen/Escape"])
        },
        key("F5 on the page", "\u{F708}", 96, FUNCTION, &["seen/F5"]),
        key("Ctrl+K", "\u{b}", 40, CTRL, &["seen/KeyK"]),
        key("Cmd+J, nobody's", "j", 38, CMD, &["seen/cmd-KeyJ"]),
        key("Cmd+P, the page's", "p", 35, CMD, &["seen/cmd-KeyP"]),
        key(
            "Cmd+S, the menu's",
            "s",
            1,
            CMD,
            &["seen/cmd-KeyS", "menu save repeat=false"],
        ),
        // OS 기본 항목은 메뉴 이벤트를 내지 않는다. 그 뒤의 반복 판정이 밀리지 않아야 한다.
        key("Cmd+A, the OS item's", "a", 0, CMD, &["seen/cmd-KeyA"]),
        Key {
            repeats: 2,
            ..key(
                "Cmd+S held",
                "s",
                1,
                CMD,
                &[
                    "seen/cmd-KeyS",
                    "menu save repeat=false",
                    "seen/cmd-KeyS-repeat",
                    "menu save repeat=true",
                    "seen/cmd-KeyS-repeat",
                    "menu save repeat=true",
                ],
            )
        },
        in_input(key("a in the input", "a", 0, 0, &["seen/KeyA"])),
        in_input(key(
            "Up in the input",
            "\u{F700}",
            126,
            ARROW,
            &["seen/ArrowUp"],
        )),
        in_input(key("Enter in the input", "\r", 36, 0, &["seen/Enter"])),
        in_input(key("Cmd+J in the input", "j", 38, CMD, &["seen/cmd-KeyJ"])),
        in_input(key(
            "Cmd+S in the input",
            "s",
            1,
            CMD,
            &["seen/cmd-KeyS", "menu save repeat=false"],
        )),
    ];

    static HEARD: Mutex<Vec<String>> = Mutex::new(Vec::new());

    fn hear(what: String) {
        HEARD.lock().unwrap().push(what);
    }

    pub fn run() {
        let mut app = tauri::Builder::default()
            .register_uri_scheme_protocol("probe", |_, request| {
                let path = request.uri().path().trim_start_matches('/').to_owned();
                let body = if path.is_empty() {
                    PAGE.as_bytes()
                } else {
                    hear(path);
                    b""
                };
                tauri::http::Response::builder()
                    .header("content-type", "text/html; charset=utf-8")
                    .body(Cow::Borrowed(body))
                    .unwrap()
            })
            .menu(|app| {
                let save = MenuItem::with_id(app, "save", "Save", true, Some("Cmd+KeyS"))?;
                let all = PredefinedMenuItem::select_all(app, None)?;
                Menu::with_items(
                    app,
                    &[&Submenu::with_items(app, "Probe", true, &[&save, &all])?],
                )
            })
            .on_menu_event(|_, event| {
                let repeat = tab_keys::take_repeat();
                hear(format!("menu {} repeat={repeat}", event.id().as_ref()));
            })
            .setup(|app| {
                tab_keys::watch_menu();
                let size = LogicalSize::new(240., 100.);
                let window = WindowBuilder::new(app, "probe")
                    .title("tab keys probe")
                    .inner_size(size.width, size.height)
                    .position(4., 40.)
                    .focused(false)
                    .visible(false)
                    .build()?;
                // 사람의 화면을 가리지 않게 투명하게 둔다. 보이지 않는 창(`visible(false)`)에는 키 이벤트가 가지 않는다.
                // SAFETY: `setup` 은 메인 스레드에서 돌고 창은 살아 있다.
                unsafe {
                    let ns_window = window.ns_window()?.cast::<AnyObject>();
                    let () = msg_send![ns_window, setAlphaValue: 0_f64];
                    let () = msg_send![ns_window, setIgnoresMouseEvents: Bool::YES];
                }
                window.show()?;
                let url = "probe://localhost/".parse().unwrap();
                let page = WebviewBuilder::new("page", WebviewUrl::CustomProtocol(url));
                let webview =
                    window.add_child(page.focused(false), LogicalPosition::new(0., 0.), size)?;
                tab_keys::page_first(&webview);
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    let failed = drive(&app);
                    println!("DONE failed={failed}");
                    std::process::exit(i32::from(failed > 0));
                });
                Ok(())
            })
            .build(mock_context(noop_assets()))
            .expect("the probe app builds");
        // `setup` 은 뜬 뒤에 돈다. `tao` 는 뜨면서 앱을 앞으로 내므로 그 전에 막는다 — 앞에 나오면 사람이 치던 키를 받는다.
        app.set_activation_policy(ActivationPolicy::Prohibited);
        app.run(|_, _| {});
    }

    /// `done` 이 참이 되거나 시한이 지날 때까지 들은 것을 본다.
    fn wait(limit: Duration, done: impl Fn(&[String]) -> bool) {
        let end = std::time::Instant::now() + limit;
        while !done(&HEARD.lock().unwrap()) && std::time::Instant::now() < end {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn drive(app: &AppHandle) -> usize {
        wait(Duration::from_secs(20), |heard| {
            heard.iter().any(|h| h == "ready")
        });
        let mut failed = 0;
        for key in KEYS {
            let focus = if key.in_input {
                "document.getElementById('i').focus(); send('set')"
            } else {
                "document.getElementById('i').blur(); document.body.focus(); send('set')"
            };
            HEARD.lock().unwrap().clear();
            let webview = app.get_webview("page").unwrap();
            webview.eval(focus).unwrap();
            wait(Duration::from_secs(5), |heard| {
                heard.iter().any(|h| h == "set")
            });
            HEARD.lock().unwrap().clear();
            println!("KEY {}", key.label);
            press(app, key);
            wait(Duration::from_secs(3), |heard| {
                heard.len() >= key.expect.len()
            });
            // 뒤따르는 것(두 번 온 이벤트 · 경고음)이 이 키의 것으로 남게 조금 더 본다.
            std::thread::sleep(Duration::from_millis(250));
            let mut heard = std::mem::take(&mut *HEARD.lock().unwrap());
            let mut expected: Vec<String> = key.expect.iter().map(|e| (*e).to_owned()).collect();
            // 페이지의 알림은 fetch 라 메뉴 이벤트와의 차례가 섞일 수 있다. 같은 길의 것끼리의 차례만 본다.
            heard.sort_by_key(|h| h.starts_with("menu"));
            expected.sort_by_key(|h| h.starts_with("menu"));
            if heard == expected {
                println!("  ok {heard:?}");
            } else {
                failed += 1;
                println!("  WRONG heard {heard:?}, expected {expected:?}");
            }
        }
        failed
    }

    /// 누름 · 반복 · 뗌을 사이 없이 보낸다 — 첫 메뉴 이벤트를 다룰 때 다음 keydown 이 이미 와 있다.
    fn press(app: &AppHandle, key: &'static Key) {
        let window = app.get_window("probe").unwrap();
        let webview = app.get_webview("page").unwrap();
        webview.set_focus().unwrap();
        let handle = window.clone();
        window
            .run_on_main_thread(move || {
                let ns_window = handle.ns_window().unwrap().cast::<AnyObject>();
                let text = CString::new(key.text).unwrap();
                // SAFETY: 메인 스레드이고, 메서드의 꼴은 AppKit · Foundation 의 선언 그대로다.
                unsafe {
                    let class = |name| AnyClass::get(name).unwrap();
                    let app: Retained<AnyObject> =
                        msg_send![class(c"NSApplication"), sharedApplication];
                    let active: Bool = msg_send![&*app, isActive];
                    if active.as_bool() {
                        println!("ACTIVE the probe came forward; it would take a person's keys");
                        std::process::exit(1);
                    }
                    let number: isize = msg_send![ns_window, windowNumber];
                    let text: Retained<AnyObject> =
                        msg_send![class(c"NSString"), stringWithUTF8String: text.as_ptr()];
                    let downs = std::iter::once((10_usize, false))
                        .chain(std::iter::repeat_n((10, true), key.repeats));
                    for (kind, repeat) in downs.chain([(11, false)]) {
                        let event: Retained<AnyObject> = msg_send![
                            class(c"NSEvent"),
                            keyEventWithType: kind,
                            location: Point(0., 0.),
                            modifierFlags: key.flags,
                            timestamp: 0_f64,
                            windowNumber: number,
                            context: std::ptr::null_mut::<AnyObject>(),
                            characters: &*text,
                            charactersIgnoringModifiers: &*text,
                            isARepeat: Bool::new(repeat),
                            keyCode: key.code,
                        ];
                        // AppKit 은 ⌘ · ⌃ 키를 먼저 키 창에 묻는다. 앞에 없는 앱에는 키 창이 없어 메뉴부터 묻으므로 그 한 걸음을 대신한다.
                        // 페이지가 쓰지 않은 키를 WebKit 이 다시 보내는 뒤의 길은 앱에서와 같다.
                        let asks_first = kind == 10 && key.flags & (CMD | CTRL) != 0;
                        let taken = asks_first && {
                            let taken: Bool = msg_send![ns_window, performKeyEquivalent: &*event];
                            taken.as_bool()
                        };
                        if !taken {
                            let () = msg_send![&*app, postEvent: &*event, atStart: Bool::NO];
                        }
                    }
                    for _ in 0..if key.then_mouse { 2_000 } else { 0 } {
                        const MOVED: usize = 5;
                        let event: Retained<AnyObject> = msg_send![
                            class(c"NSEvent"),
                            mouseEventWithType: MOVED,
                            location: Point(1., 1.),
                            modifierFlags: 0_usize,
                            timestamp: 0_f64,
                            windowNumber: number,
                            context: std::ptr::null_mut::<AnyObject>(),
                            eventNumber: 0_isize,
                            clickCount: 0_isize,
                            pressure: 0_f32,
                        ];
                        let () = msg_send![&*app, postEvent: &*event, atStart: Bool::NO];
                    }
                }
            })
            .unwrap();
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point(f64, f64);

    // SAFETY: `NSPoint`(`CGPoint`)와 같은 꼴이다.
    unsafe impl Encode for Point {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
}
