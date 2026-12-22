//! macOS 의 자식 웹뷰에서 단축키의 차례를 웹뷰 하나짜리 창과 같게 한다: 페이지가 먼저 받고(keydown), 처리하지 않은 것만 메뉴로 간다. 키맵의
//! `when` · 팝업이 열린 동안 막기 · 누르고 있을 때의 반복 막기, 목록의 ⌘C 가 모두 이 차례에 기댄다.
//!
//! `tauri` 의 `unstable` 기능을 켜면 탭만이 아니라 **모든 창의 웹뷰**가 자식으로 만들어지고(`tauri-runtime-wry` 2.12.1 의
//! `WebviewKind::WindowChild`) 이 차례가 두 곳에서 끊긴다. 둘 다 메서드를 바꿔 잇는다:
//!
//! - `wry` 0.57.0 은 자식 웹뷰의 `performKeyEquivalent:` 가 늘 NO 를 답하게 한다(`wkwebview/class/wry_web_view.rs`, tauri#9426). 메뉴에 걸린 키가
//!   페이지에 오지 않는다 — 터미널 포커스의 ⌘W 가 에디터 탭을 닫고 키맵의 ⌘Z 가 죽는다. WKWebView 의 것으로 되돌린다.
//! - 되돌리면 페이지가 처리하지 않은 키가 메뉴에 가지 않는다(tauri#9426 의 증상). WebKit 은 그런 키를 `doCommandBySelector:` 로 응답자 사슬에
//!   흘려 보고 끝까지 아무도 받지 않아야 앱에 다시 보내는데, 자식 웹뷰의 부모인 `tao` 0.37.1 의 `TaoView` 가 그것을 받아 버린다
//!   (`platform_impl/macos/view.rs`). 그 뷰가 스스로 키를 받는 때(첫 응답자)가 아니면 사슬에 넘긴다.

use std::sync::OnceLock;

use objc2::ffi::class_replaceMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel};
use tauri::{Runtime, Webview};

/// 웹뷰를 만든 뒤 부른다. 클래스에 하는 일이라 한 번만 한다.
pub fn page_first<R: Runtime>(webview: &Webview<R>) {
    let asked = webview.with_webview(|platform| {
        // SAFETY: 메인 스레드에서 불리고, `inner` 는 살아 있는 `wry` 의 웹뷰다. `superview` 는 객체나 nil 을 준다.
        unsafe {
            let Some(view) = platform.inner().cast::<AnyObject>().as_ref() else {
                return;
            };
            let parent: Option<Retained<AnyObject>> = msg_send![view, superview];
            static DONE: OnceLock<()> = OnceLock::new();
            DONE.get_or_init(|| {
                give_page_first_look(view.class());
                if let Some(parent) = parent {
                    pass_commands_along(parent.class());
                }
            });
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

fn pass_commands_along(class: &'static AnyClass) {
    let selector = sel!(doCommandBySelector:);
    let own = AnyClass::get(c"NSView")
        .and_then(|base| just_below(class, base))
        .and_then(|class| Some((class, class.instance_method(selector)?)));
    let Some((class, method)) = own else {
        tracing::warn!("no parent view class to patch; unhandled shortcuts do not reach the menu");
        return;
    };
    // SAFETY: 두 함수의 꼴이 `doCommandBySelector:`(void, self, _cmd, SEL)와 같다.
    unsafe {
        let _ = OWN_DO_COMMAND.set(std::mem::transmute::<Imp, DoCommand>(
            method.implementation(),
        ));
        let imp = std::mem::transmute::<DoCommand, Imp>(do_command);
        replace(class, selector, imp);
    }
}

extern "C-unwind" fn do_command(this: &AnyObject, cmd: Sel, command: Sel) {
    // SAFETY: `this` 는 NSView 의 하위 클래스다([`pass_commands_along`]). 쓰는 메서드의 꼴은 AppKit 의 선언 그대로다.
    unsafe {
        let window: Option<Retained<AnyObject>> = msg_send![this, window];
        let focused: Option<Retained<AnyObject>> =
            window.and_then(|w| msg_send![&*w, firstResponder]);
        let is_focused = focused.is_some_and(|f| std::ptr::eq(&*f, this));
        match OWN_DO_COMMAND.get() {
            Some(own) if is_focused => own(this, cmd, command),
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

/// 지금 처리하는 이벤트가 누르고 있어 되풀이된 keydown 인가. 아직 뜨는 중이라 키맵이 없는 페이지는 반복도 처리하지 않아 메뉴로 간다. 메인
/// 스레드가 아니면 거짓.
pub fn is_key_repeat() -> bool {
    const KEY_DOWN: usize = 10;
    let (Some(_), Some(class)) = (
        objc2::MainThreadMarker::new(),
        AnyClass::get(c"NSApplication"),
    ) else {
        return false;
    };
    // SAFETY: 메인 스레드이고, 메서드의 꼴은 AppKit 의 선언 그대로다. `isARepeat` 는 키 이벤트에만 묻는다.
    unsafe {
        let app: Option<Retained<AnyObject>> = msg_send![class, sharedApplication];
        let event: Option<Retained<AnyObject>> = app.and_then(|app| msg_send![&*app, currentEvent]);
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
        let (keys, commands) = (sel!(performKeyEquivalent:), sel!(doCommandBySelector:));
        let untouched = (
            implementation(web_view, keys),
            implementation(view, commands),
        );

        let mut wry = ClassBuilder::new(c"PitwallTestWebView", web_view).unwrap();
        let mut tao = ClassBuilder::new(c"PitwallTestParent", view).unwrap();
        // SAFETY: 꼴이 그 메서드와 같다.
        unsafe {
            wry.add_method(keys, never as extern "C-unwind" fn(_, _, _) -> _);
            tao.add_method(commands, swallow as extern "C-unwind" fn(_, _, _));
        }
        let (wry, tao) = (wry.register(), tao.register());
        let kvo = |name, class| ClassBuilder::new(name, class).unwrap().register();
        give_page_first_look(kvo(c"PitwallTestWebViewKvo", wry));
        pass_commands_along(kvo(c"PitwallTestParentKvo", tao));

        assert_eq!(
            implementation(wry, keys),
            perform_key_equivalent as PerformKeyEquivalent as usize
        );
        assert_eq!(
            implementation(tao, commands),
            do_command as DoCommand as usize
        );
        assert_eq!(
            *OWN_DO_COMMAND.get().unwrap() as usize,
            swallow as DoCommand as usize
        );
        assert_eq!(
            untouched,
            (
                implementation(web_view, keys),
                implementation(view, commands)
            )
        );
    }
}
