//! macOS: 포인터 아래의 창 찾기와, 끄는 탭의 이름을 단 표지. 표지는 키 창이 되지 않는 패널이라 포커스를 가져가지 않고, 마우스를 받지 않아 창
//! 찾기에도 걸리지 않는다. 화면 좌표는 AppKit 만 왼쪽 아래가 원점이다 — 여기서만 뒤집는다. 모두 메인 스레드에서 부른다.

use std::cell::RefCell;
use std::ffi::CString;

use objc2::encode::{Encode, Encoding};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{class, msg_send};
use tauri::{AppHandle, Manager, Runtime, Window};

use crate::tabs::Tabs;

#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Size {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    origin: Point,
    size: Size,
}

// SAFETY: CoreGraphics 의 같은 이름의 구조체와 꼴이 같다.
unsafe impl Encode for Point {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}
// SAFETY: 위와 같다.
unsafe impl Encode for Size {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}
// SAFETY: 위와 같다.
unsafe impl Encode for Rect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
}

const HEIGHT: f64 = 24.;
const PADDING: f64 = 10.;
const MAX_TEXT: f64 = 200.;
/// 포인터에서 떨어진 거리.
const OFFSET: Point = Point { x: 12., y: 14. };

/// 위에서 잰 y 를 AppKit 의 y 로. 원점은 첫 화면이다.
fn flip(y: f64) -> Option<f64> {
    // SAFETY: `screens` 는 배열을, `firstObject` 는 화면이나 nil 을 준다.
    unsafe {
        let screens: Retained<AnyObject> = msg_send![class!(NSScreen), screens];
        let first: Option<Retained<AnyObject>> = msg_send![&screens, firstObject];
        let frame: Rect = msg_send![&first?, frame];
        Some(frame.size.height - y)
    }
}

/// 그 자리에 보이는 맨 위의 창이 우리 탭 창이면 그 label. 다른 앱의 창 · 최소화한 창 · 다른 Space 의 창은 OS 가 거른다.
#[cfg_attr(test, allow(dead_code))]
pub fn window_at<R: Runtime>(app: &AppHandle<R>, x: f64, y: f64) -> Option<String> {
    let point = Point { x, y: flip(y)? };
    // SAFETY: 메인 스레드이고 인자의 꼴이 `windowNumberAtPoint:belowWindowWithWindowNumber:` 와 같다. 0 은 모든 창을 본다.
    let top: isize = unsafe {
        msg_send![class!(NSWindow), windowNumberAtPoint: point, belowWindowWithWindowNumber: 0isize]
    };
    let labels: Vec<String> = {
        let tabs = app.state::<Tabs>();
        let model = tabs.model();
        model.windows.iter().map(|w| w.label.clone()).collect()
    };
    labels.into_iter().find(|label| {
        let window = app.get_window(label).and_then(|w| w.ns_window().ok());
        // SAFETY: 살아 있는 창의 NSWindow 다.
        window.is_some_and(|w| unsafe {
            let number: isize = msg_send![w.cast::<AnyObject>(), windowNumber];
            number == top
        })
    })
}

struct Marker {
    panel: Retained<AnyObject>,
    text: Retained<AnyObject>,
}

thread_local! {
    /// 한 번 만들어 되쓴다.
    static MARKER: RefCell<Option<Marker>> = const { RefCell::new(None) };
}

fn build() -> Option<Marker> {
    let rect = Rect {
        origin: Point { x: 0., y: 0. },
        size: Size {
            width: MAX_TEXT,
            height: HEIGHT,
        },
    };
    let panel_class = AnyClass::get(c"NSPanel")?;
    let effect_class = AnyClass::get(c"NSVisualEffectView")?;
    // SAFETY: 메인 스레드이고, 부르는 메서드와 인자의 꼴이 AppKit 헤더와 같다.
    unsafe {
        let panel: Allocated<AnyObject> = msg_send![panel_class, alloc];
        // 테두리 없음(0) | 앱을 활성화하지 않음(1 << 7).
        let panel: Retained<AnyObject> = msg_send![panel, initWithContentRect: rect, styleMask: 128usize, backing: 2usize, defer: false];
        let _: () = msg_send![&panel, setReleasedWhenClosed: false];
        let _: () = msg_send![&panel, setIgnoresMouseEvents: true];
        let _: () = msg_send![&panel, setOpaque: false];
        let clear: Retained<AnyObject> = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![&panel, setBackgroundColor: &*clear];
        // 메뉴 막대의 높이(NSStatusWindowLevel).
        let _: () = msg_send![&panel, setLevel: 25isize];
        // 뜨고 사라질 때 움직이지 않게(NSWindowAnimationBehaviorNone).
        let _: () = msg_send![&panel, setAnimationBehavior: 2isize];
        let effect: Allocated<AnyObject> = msg_send![effect_class, alloc];
        let effect: Retained<AnyObject> = msg_send![effect, initWithFrame: rect];
        // popover 재질, 늘 활성.
        let _: () = msg_send![&effect, setMaterial: 6isize];
        let _: () = msg_send![&effect, setState: 1isize];
        let _: () = msg_send![&effect, setWantsLayer: true];
        let layer: Option<Retained<AnyObject>> = msg_send![&effect, layer];
        if let Some(layer) = layer {
            let _: () = msg_send![&layer, setCornerRadius: 6f64];
            let _: () = msg_send![&layer, setMasksToBounds: true];
        }
        let text: Retained<AnyObject> =
            msg_send![class!(NSTextField), labelWithString: &*string("")?];
        let font: Retained<AnyObject> = msg_send![class!(NSFont), systemFontOfSize: 12f64];
        let _: () = msg_send![&text, setFont: &*font];
        // 넘치면 끝을 줄인다(NSLineBreakByTruncatingTail).
        let _: () = msg_send![&text, setLineBreakMode: 4usize];
        let _: () = msg_send![&effect, addSubview: &*text];
        let _: () = msg_send![&panel, setContentView: &*effect];
        Some(Marker { panel, text })
    }
}

fn string(text: &str) -> Option<Retained<AnyObject>> {
    let text = CString::new(text.replace('\0', "")).ok()?;
    // SAFETY: NUL 로 끝나는 UTF-8 이고 NSString 이 복사해 간다.
    unsafe { msg_send![class!(NSString), stringWithUTF8String: text.as_ptr()] }
}

/// 표지를 포인터(위가 원점인 화면 좌표) 곁에 띄운다. 밝고 어두움은 `window` 를 따른다.
pub fn show<R: Runtime>(window: &Window<R>, name: &str, x: f64, y: f64) {
    // 시험의 창은 네이티브 창이 아니다.
    if cfg!(test) {
        return;
    }
    let (Some(y), Some(name), Ok(window)) = (flip(y), string(name), window.ns_window()) else {
        return;
    };
    MARKER.with_borrow_mut(|marker| {
        if marker.is_none() {
            *marker = build();
        }
        let Some(Marker { panel, text }) = marker else {
            return;
        };
        // SAFETY: 메인 스레드이고, 두 객체는 [`build`] 가 만든 것이며 `window` 는 살아 있는 NSWindow 다.
        unsafe {
            let look: Option<Retained<AnyObject>> =
                msg_send![window.cast::<AnyObject>(), effectiveAppearance];
            let _: () = msg_send![&*panel, setAppearance: look.as_deref()];
            let _: () = msg_send![&*text, setStringValue: &*name];
            let _: () = msg_send![&*text, sizeToFit];
            let fit: Rect = msg_send![&*text, frame];
            let width = fit.size.width.min(MAX_TEXT);
            let place = Rect {
                origin: Point {
                    x: PADDING,
                    y: ((HEIGHT - fit.size.height) / 2.).round(),
                },
                size: Size {
                    width,
                    height: fit.size.height,
                },
            };
            let _: () = msg_send![&*text, setFrame: place];
            let frame = Rect {
                origin: Point {
                    x: x + OFFSET.x,
                    y: y - OFFSET.y - HEIGHT,
                },
                size: Size {
                    width: width + PADDING * 2.,
                    height: HEIGHT,
                },
            };
            let _: () = msg_send![&*panel, setFrame: frame, display: true];
            let shown: bool = msg_send![&*panel, isVisible];
            if !shown {
                let _: () = msg_send![&*panel, orderFrontRegardless];
            }
        }
    });
}

pub fn hide() {
    MARKER.with_borrow(|marker| {
        if let Some(marker) = marker {
            // SAFETY: 메인 스레드이고 [`build`] 가 만든 패널이다. nil 은 보낸 이가 없다는 뜻이다.
            let _: () = unsafe { msg_send![&marker.panel, orderOut: None::<&AnyObject>] };
        }
    });
}
