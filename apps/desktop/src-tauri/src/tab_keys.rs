//! macOS 의 자식 웹뷰에서 단축키의 차례를 웹뷰 하나짜리 창과 같게 한다: 페이지가 먼저 받고(keydown), 처리하지 않은 것만 메뉴로 간다. 키맵의
//! `when` · 팝업이 열린 동안 막기 · 누르고 있을 때의 반복 막기, 목록의 ⌘C 가 모두 이 차례에 기댄다.
//!
//! `tauri` 의 `unstable` 기능을 켜면 탭만이 아니라 **모든 창의 웹뷰**가 자식으로 만들어지고(`tauri-runtime-wry` 2.12.1 의
//! `WebviewKind::WindowChild`) 이 차례가 끊긴다. 메서드를 바꿔 잇는다:
//!
//! - `wry` 0.57.0 은 자식 웹뷰의 `performKeyEquivalent:` 가 늘 NO 를 답하게 한다(`wkwebview/class/wry_web_view.rs`, tauri#9426). 메뉴에 걸린 키가
//!   페이지에 오지 않는다 — 터미널 포커스의 ⌘W 가 에디터 탭을 닫고 키맵의 ⌘Z 가 죽는다. WKWebView 의 것으로 되돌린다.
//! - 되돌리면 페이지가 처리하지 않은 키가 메뉴에 가지 않는다(tauri#9426 의 증상). WebKit 은 그런 키를 `doCommandBySelector:` 로 응답자 사슬에
//!   흘려 보고 끝까지 아무도 받지 않아야 앱에 다시 보내는데, 자식 웹뷰의 부모인 `tao` 0.37.1 의 `TaoView` 가 그것을 받아 버린다
//!   (`platform_impl/macos/view.rs`). 그 뷰가 스스로 키를 받는 때(첫 응답자)가 아니면 사슬에 넘긴다.
//! - 그러면 페이지도 메뉴도 쓰지 않은 키에서 경고음이 난다([`key_down`]).
//!
//! `wry` · `tao` 의 판을 올리면 `node apps/desktop/scripts/tab-keys-check.mjs` 로 키마다의 차례와 경고음을 다시 본다.

use std::collections::VecDeque;
use std::ffi::CStr;
use std::ptr::NonNull;
use std::sync::{Mutex, MutexGuard, Once, OnceLock, PoisonError};

use block2::RcBlock;
use objc2::ffi::class_replaceMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel};
use tauri::{Runtime, Webview};

/// 웹뷰를 만든 뒤 부른다. 클래스에 하는 일이라 한 번씩만 한다.
pub fn page_first<R: Runtime>(webview: &Webview<R>) {
    let asked = webview.with_webview(|platform| {
        // SAFETY: 메인 스레드에서 불리고, `inner` 는 살아 있는 `wry` 의 웹뷰다. `superview` 는 객체나 nil 을 준다.
        unsafe {
            let Some(view) = platform.inner().cast::<AnyObject>().as_ref() else {
                return;
            };
            let parent: Option<Retained<AnyObject>> = msg_send![view, superview];
            patch(view.class(), parent.as_ref().map(|p| p.class()));
        }
    });
    if let Err(error) = asked {
        tracing::warn!(%error, "cannot give the page the first look at shortcuts");
    }
}

/// `class` 와 그 조상 가운데 `base` 바로 아래의 것. 인스턴스의 클래스는 KVO 가 만든 하위 클래스일 수 있다.
fn just_below(class: &'static AnyClass, base: &AnyClass) -> Option<&'static AnyClass> {
    std::iter::successors(Some(class), |c| c.superclass()).find(|c| c.superclass() == Some(base))
}

/// 웹뷰와 그 부모의 클래스를 고친다. 둘을 따로 기억한다 — 부모가 아직 없던 웹뷰가 먼저 와도 다음 웹뷰에서 부모를 고친다. 한쪽만 고쳐진
/// 동안에는 페이지가 쓰지 않은 키가 메뉴로 가지 않는다(⌘Q 도).
fn patch(view: &'static AnyClass, parent: Option<&'static AnyClass>) {
    static VIEW: Once = Once::new();
    static PARENT: Once = Once::new();
    VIEW.call_once(|| give_page_first_look(view));
    match parent {
        Some(parent) => PARENT.call_once(|| quiet_parent(parent)),
        None if !PARENT.is_completed() => {
            tracing::warn!(
                "a webview has no parent view; unhandled shortcuts do not reach the menu"
            );
        }
        None => {}
    }
}

fn give_page_first_look(class: &'static AnyClass) {
    let Some(class) = AnyClass::get(c"WKWebView").and_then(|base| just_below(class, base)) else {
        tracing::warn!("no webview class to patch; menu shortcuts reach the menu before the page");
        return;
    };
    // SAFETY: 함수의 꼴이 `performKeyEquivalent:`(BOOL, self, _cmd, NSEvent *)와 같다.
    unsafe {
        let imp = std::mem::transmute::<PerformKeyEquivalent, Imp>(perform_key_equivalent);
        replace(class, sel!(performKeyEquivalent:), imp);
    }
}

type PerformKeyEquivalent = extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Bool;

extern "C-unwind" fn perform_key_equivalent(
    this: &AnyObject,
    _: Sel,
    event: *mut AnyObject,
) -> Bool {
    let base = AnyClass::get(c"WKWebView").expect("it is the superclass");
    // SAFETY: `this` 는 WKWebView 의 하위 클래스다([`give_page_first_look`]).
    unsafe { msg_send![super(this, base), performKeyEquivalent: event] }
}

type DoCommand = extern "C-unwind" fn(&AnyObject, Sel, Sel);

/// `TaoView` 의 원래 `doCommandBySelector:`.
static OWN_DO_COMMAND: OnceLock<DoCommand> = OnceLock::new();

fn quiet_parent(class: &'static AnyClass) {
    let (commands, keys) = (sel!(doCommandBySelector:), sel!(keyDown:));
    let own = AnyClass::get(c"NSView")
        .and_then(|base| just_below(class, base))
        .and_then(|class| {
            Some((
                class,
                class.instance_method(commands)?,
                class.instance_method(keys)?,
            ))
        });
    let Some((class, own_command, own_key)) = own else {
        tracing::warn!("no parent view class to patch; unhandled shortcuts do not reach the menu");
        return;
    };
    // SAFETY: 함수의 꼴이 `doCommandBySelector:`(void, self, _cmd, SEL) · `keyDown:`(void, self, _cmd, NSEvent *)와 같다.
    unsafe {
        let _ = OWN_DO_COMMAND.set(std::mem::transmute::<Imp, DoCommand>(
            own_command.implementation(),
        ));
        let _ = OWN_KEY_DOWN.set(std::mem::transmute::<Imp, KeyDown>(
            own_key.implementation(),
        ));
        let imp = std::mem::transmute::<DoCommand, Imp>(do_command);
        replace(class, commands, imp);
        let imp = std::mem::transmute::<KeyDown, Imp>(key_down);
        replace(class, keys, imp);
    }
}

extern "C-unwind" fn do_command(this: &AnyObject, cmd: Sel, command: Sel) {
    // SAFETY: `this` 는 NSView 의 하위 클래스다([`quiet_parent`]). 쓰는 메서드의 꼴은 AppKit 의 선언 그대로다.
    unsafe {
        match OWN_DO_COMMAND.get() {
            Some(own) if is_first_responder(this) => own(this, cmd, command),
            _ => {
                let base = AnyClass::get(c"NSView").expect("it is the superclass");
                msg_send![super(this, base), doCommandBySelector: command]
            }
        }
    }
}

/// # Safety
/// `imp` 의 꼴이 `class` 가 이미 가진 `selector` 의 메서드와 같아야 한다.
unsafe fn replace(class: &'static AnyClass, selector: Sel, imp: Imp) {
    let class = std::ptr::from_ref(class).cast_mut();
    // 이미 있는 메서드를 바꿀 때 형 부호는 쓰이지 않는다.
    unsafe { class_replaceMethod(class, selector, imp, std::ptr::null()) };
}

type KeyDown = extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject);

/// `TaoView` 의 원래 `keyDown:`.
static OWN_KEY_DOWN: OnceLock<KeyDown> = OnceLock::new();

/// 페이지도 메뉴도 쓰지 않은 키는 웹뷰의 `keyDown:` 을 지나 부모로 올라온다. `TaoView` 의 것은 그것을 다시 해석해([`do_command`] 로 온다)
/// 경고음을 낸다. 웹뷰 하나짜리 창의 부모(`wry` 의 `WryWebViewParent`)처럼 메뉴에만 물어보고 끝낸다.
extern "C-unwind" fn key_down(this: &AnyObject, cmd: Sel, event: *mut AnyObject) {
    // SAFETY: [`do_command`] 와 같다. `event` 는 AppKit 이 이 호출 동안 살려 둔다.
    unsafe {
        match OWN_KEY_DOWN.get() {
            Some(own) if is_first_responder(this) => own(this, cmd, event),
            _ => {
                let menu: Option<Retained<AnyObject>> =
                    application().and_then(|app| msg_send![&*app, mainMenu]);
                if let Some(menu) = menu {
                    let _: Bool = msg_send![&*menu, performKeyEquivalent: event];
                }
            }
        }
    }
}

/// # Safety
/// 메인 스레드에서, NSView 에만 부른다.
unsafe fn is_first_responder(view: &AnyObject) -> bool {
    unsafe {
        let window: Option<Retained<AnyObject>> = msg_send![view, window];
        let focused: Option<Retained<AnyObject>> =
            window.and_then(|w| msg_send![&*w, firstResponder]);
        focused.is_some_and(|f| std::ptr::eq(&*f, view))
    }
}

/// # Safety
/// 메인 스레드에서만 부른다.
unsafe fn application() -> Option<Retained<AnyObject>> {
    unsafe { msg_send![AnyClass::get(c"NSApplication")?, sharedApplication] }
}

/// 메뉴 항목이 액션을 보낸 때마다, 그것이 누르고 있어 되풀이된 단축키였는가. [`take_repeat`] 이 온 차례대로 꺼낸다.
static SENT: Mutex<VecDeque<bool>> = Mutex::new(VecDeque::new());

/// 메뉴 항목의 액션을 지켜본다. `tauri` 는 메뉴 이벤트를 이벤트 루프의 줄로 넘기므로 `menu::handle` 이 돌 때의 `currentEvent` 는 이미 다음
/// 이벤트일 수 있다 — AppKit 이 액션을 보내기 바로 앞에 적어 둔다. 앱 setup 에서 한 번 부른다(메인 스레드).
pub fn watch_menu() {
    let noted = RcBlock::new(|notification: NonNull<AnyObject>| {
        // SAFETY: AppKit 이 메인 스레드에서 살아 있는 알림으로 부른다. `userInfo` 의 `MenuItem` 은 NSMenuItem 이다.
        unsafe {
            let info: Option<Retained<AnyObject>> = msg_send![notification.as_ref(), userInfo];
            let key = string(c"MenuItem");
            let item: Option<Retained<AnyObject>> =
                info.and_then(|info| msg_send![&*info, objectForKey: &*key]);
            let action: Option<Sel> = item.and_then(|item| msg_send![&*item, action]);
            // `muda` 의 보통 항목만 메뉴 이벤트를 낸다. OS 기본 항목(복사 · 최소화 등)까지 적으면 차례가 어긋난다.
            if action == Some(sel!(customAction:)) {
                sent().push_back(is_key_repeat());
            }
        }
    });
    // SAFETY: 메인 스레드이고, 블록의 꼴은 `void (^)(NSNotification *)` 이다. 돌려받은 관찰자는 알림 센터가 앱이 끝날 때까지 쥔다.
    unsafe {
        let Some(class) = AnyClass::get(c"NSNotificationCenter") else {
            return;
        };
        let center: Retained<AnyObject> = msg_send![class, defaultCenter];
        let name = string(c"NSMenuWillSendActionNotification");
        let _: Retained<AnyObject> = msg_send![
            &*center,
            addObserverForName: &*name,
            object: std::ptr::null::<AnyObject>(),
            queue: std::ptr::null::<AnyObject>(),
            usingBlock: &*noted,
        ];
    }
}

/// 지금 다루는 메뉴 이벤트가 누르고 있어 되풀이된 단축키에서 왔는가. 메뉴 이벤트마다 한 번 부른다.
pub fn take_repeat() -> bool {
    sent().pop_front().unwrap_or(false)
}

fn sent() -> MutexGuard<'static, VecDeque<bool>> {
    SENT.lock().unwrap_or_else(PoisonError::into_inner)
}

/// # Safety
/// Foundation 이 떠 있어야 한다(macOS 앱은 늘 그렇다).
unsafe fn string(text: &CStr) -> Retained<AnyObject> {
    let class = AnyClass::get(c"NSString").expect("Foundation is loaded");
    unsafe { msg_send![class, stringWithUTF8String: text.as_ptr()] }
}

/// 지금 처리하는 이벤트가 되풀이된 keydown 인가.
///
/// # Safety
/// 메인 스레드에서만 부른다.
unsafe fn is_key_repeat() -> bool {
    const KEY_DOWN: usize = 10;
    // `isARepeat` 는 키 이벤트에만 묻는다.
    unsafe {
        let event: Option<Retained<AnyObject>> =
            application().and_then(|app| msg_send![&*app, currentEvent]);
        event.is_some_and(|event| {
            let kind: usize = msg_send![&*event, type];
            let repeats = || -> Bool { msg_send![&*event, isARepeat] };
            kind == KEY_DOWN && repeats().as_bool()
        })
    }
}

#[cfg(test)]
mod tests {
    use objc2::runtime::ClassBuilder;

    use super::*;

    extern "C-unwind" fn never(_: &AnyObject, _: Sel, _: *mut AnyObject) -> Bool {
        Bool::NO
    }

    extern "C-unwind" fn swallow(_: &AnyObject, _: Sel, _: Sel) {}

    extern "C-unwind" fn interpret(_: &AnyObject, _: Sel, _: *mut AnyObject) {}

    fn implementation(class: &AnyClass, selector: Sel) -> usize {
        class.instance_method(selector).unwrap().implementation() as usize
    }

    /// 인스턴스의 클래스가 KVO 의 하위 클래스여도 `wry` · `tao` 의 클래스에 건다. AppKit · WebKit 의 클래스는 바꾸지 않는다. 키가 실제로 그
    /// 차례로 가는지는 손으로 본다(20-project-tabs.md 「손으로 확인할 것」).
    #[test]
    fn the_overrides_replace_only_the_methods_that_break_the_order() {
        let (web_view, view) = (
            AnyClass::get(c"WKWebView").unwrap(),
            AnyClass::get(c"NSView").unwrap(),
        );
        let (keys, commands, down) = (
            sel!(performKeyEquivalent:),
            sel!(doCommandBySelector:),
            sel!(keyDown:),
        );
        let untouched = (
            implementation(web_view, keys),
            implementation(view, commands),
            implementation(view, down),
        );

        let mut wry = ClassBuilder::new(c"PitwallTestWebView", web_view).unwrap();
        let mut tao = ClassBuilder::new(c"PitwallTestParent", view).unwrap();
        // SAFETY: 꼴이 그 메서드와 같다.
        unsafe {
            wry.add_method(keys, never as extern "C-unwind" fn(_, _, _) -> _);
            tao.add_method(commands, swallow as extern "C-unwind" fn(_, _, _));
            tao.add_method(down, interpret as extern "C-unwind" fn(_, _, _));
        }
        let (wry, tao) = (wry.register(), tao.register());
        let kvo = |name, class| ClassBuilder::new(name, class).unwrap().register();
        let (view_kvo, parent_kvo) = (
            kvo(c"PitwallTestWebViewKvo", wry),
            kvo(c"PitwallTestParentKvo", tao),
        );
        // 부모가 없던 첫 웹뷰가 부모를 고칠 기회를 쓰지 않는다.
        patch(view_kvo, None);
        assert_eq!(implementation(tao, down), interpret as KeyDown as usize);
        patch(view_kvo, Some(parent_kvo));

        assert_eq!(
            implementation(wry, keys),
            perform_key_equivalent as PerformKeyEquivalent as usize
        );
        assert_eq!(
            implementation(tao, commands),
            do_command as DoCommand as usize
        );
        assert_eq!(implementation(tao, down), key_down as KeyDown as usize);
        assert_eq!(
            *OWN_KEY_DOWN.get().unwrap() as usize,
            interpret as KeyDown as usize
        );
        assert_eq!(
            *OWN_DO_COMMAND.get().unwrap() as usize,
            swallow as DoCommand as usize
        );
        assert_eq!(
            untouched,
            (
                implementation(web_view, keys),
                implementation(view, commands),
                implementation(view, down)
            )
        );
    }
}
