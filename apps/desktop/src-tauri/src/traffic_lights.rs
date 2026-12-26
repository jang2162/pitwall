//! macOS: overlay 타이틀바의 신호등을 탭 줄(웹뷰의 맨 윗줄)의 세로 가운데에 둔다. 줄 높이는 화면 크기 설정(density.rs)이 정한다.
//!
//! 자리는 tao 가 창마다 기억하고, 전체 화면에서 나올 때 · 제목이 바뀔 때 · 다시 그릴 때 스스로 다시 놓는다. 그래서 AppKit 의 단추를 직접 옮기지
//! 않고 tao 의 값을 바꾼다. Tauri 의 창에는 그 값을 바꾸는 함수가 없어 런타임 플러그인으로 보낸다.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use tauri::{AppHandle, LogicalPosition, Manager, Runtime, Wry};
use tauri_runtime_wry::tao::event::Event;
use tauri_runtime_wry::tao::event_loop::{ControlFlow, EventLoopProxy, EventLoopWindowTarget};
use tauri_runtime_wry::{
    Context, EventLoopIterationContext, Message, Plugin, PluginBuilder, WebContextStore,
    WindowMessage,
};

use crate::appkit::Rect;

type AppMessage = tauri::EventLoopMessage;

/// 떠 있는 모든 창에 놓을 자리(단추의 가운데가 창의 위에서 떨어진 거리)와, 아직 보내지 않았다는 표지.
#[derive(Default)]
struct Wanted {
    centre: Mutex<Option<f64>>,
    dirty: AtomicBool,
}

/// 앱의 신호등.
#[derive(Default, Clone)]
pub struct TrafficLights(Arc<Wanted>);

impl TrafficLights {
    pub fn install(&self, app: &mut tauri::App<Wry>) {
        app.wry_plugin(Sender {
            wanted: Arc::clone(&self.0),
            app: app.handle().clone(),
            buttons: None,
        });
    }

    /// 떠 있는 모든 창의 신호등을 위에서 `centre` 만큼 떨어진 곳에 가운데를 맞춰 놓는다.
    pub fn centre_on<R: Runtime>(&self, app: &AppHandle<R>, centre: f64) {
        *self.0.centre.lock().unwrap() = Some(centre);
        self.0.dirty.store(true, Ordering::Release);
        // 다른 스레드에서 불렀으면 이벤트 루프를 깨운다. 메인 스레드에서는 지금 도는 이벤트의 끝에 `Sender` 가 본다.
        if let Err(error) = app.run_on_main_thread(|| {}) {
            tracing::warn!(%error, "traffic lights not moved");
        }
    }
}

/// AppKit 이 놓은 닫기 단추. macOS 판마다 다르다(27 은 타이틀바 32px, 그 앞은 28px).
#[derive(Debug, Clone, Copy)]
struct Buttons {
    left: f64,
    /// 단추의 아래 여백. tao 가 타이틀바의 높이를 바꿔도 그대로다.
    bottom: f64,
    height: f64,
}

impl Buttons {
    /// tao 는 타이틀바를 「단추 높이 + y」 로 만든다 — 단추의 가운데는 `y - bottom + height / 2` 에 온다.
    fn inset(self, centre: f64) -> LogicalPosition<f64> {
        LogicalPosition::new(self.left, centre + self.bottom - self.height / 2.)
    }
}

struct Sender {
    wanted: Arc<Wanted>,
    app: AppHandle<Wry>,
    /// 첫 창에서 한 번 잰다. 옮긴 뒤나 전체 화면에서 재면 기본값이 아니다.
    buttons: Option<Buttons>,
}

impl PluginBuilder<AppMessage> for Sender {
    type Plugin = Self;
    fn build(self, _: Context<AppMessage>) -> Self {
        self
    }
}

impl Plugin<AppMessage> for Sender {
    fn on_event(
        &mut self,
        _: &Event<Message<AppMessage>>,
        _: &EventLoopWindowTarget<Message<AppMessage>>,
        proxy: &EventLoopProxy<Message<AppMessage>>,
        _: &mut ControlFlow,
        context: EventLoopIterationContext<'_, AppMessage>,
        _: &WebContextStore,
    ) -> bool {
        if !self.wanted.dirty.load(Ordering::Acquire) {
            return false;
        }
        // 창 목록을 고치는 중이거나 창이 아직 없으면 다음 이벤트에 보낸다.
        let ids: Vec<_> = match context.windows.0.try_borrow() {
            Ok(windows) => windows.keys().copied().collect(),
            Err(_) => return false,
        };
        self.buttons = self.buttons.or_else(|| measure(&self.app));
        let (Some(buttons), Some(centre)) = (self.buttons, *self.wanted.centre.lock().unwrap())
        else {
            return false;
        };
        self.wanted.dirty.store(false, Ordering::Release);
        let at = buttons.inset(centre);
        for id in ids {
            let message = WindowMessage::SetTrafficLightPosition(at.into());
            let _ = proxy.send_event(Message::Window(id, message));
        }
        // tao 는 값을 적기만 한다. 다시 그려야 놓는다.
        let app = self.app.clone();
        let _ = proxy.send_event(Message::Task(Box::new(move || redraw(&app))));
        false
    }
}

fn measure(app: &AppHandle<Wry>) -> Option<Buttons> {
    let window = app.windows().into_values().next()?.ns_window().ok()?;
    // SAFETY: 이벤트 루프는 메인 스레드에서 돌고, `ns_window` 는 살아 있는 창의 NSWindow 다. 0 은 닫기 단추(`NSWindowCloseButton`)다.
    let frame: Rect = unsafe {
        let window = &*window.cast::<AnyObject>();
        let close: Option<Retained<AnyObject>> = msg_send![window, standardWindowButton: 0_usize];
        msg_send![&*close?, frame]
    };
    Some(Buttons {
        left: frame.origin.x,
        bottom: frame.origin.y,
        height: frame.size.height,
    })
}

fn redraw(app: &AppHandle<Wry>) {
    for window in app.windows().values() {
        let Ok(view) = window.ns_view() else { continue };
        // SAFETY: 메인 스레드이고, `ns_view` 는 살아 있는 창의 NSView 다.
        unsafe {
            let () = msg_send![&*view.cast::<AnyObject>(), setNeedsDisplay: true];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 실제 창에서 잰 값(macOS 27: 왼쪽 9, 아래 여백 9, 높이 14 — 기본 가운데 16)과 그 앞의 타이틀바(28px, 아래 여백 7).
    #[test]
    fn the_buttons_are_centred_whatever_the_native_title_bar_is() {
        for bottom in [9., 7.] {
            let buttons = Buttons {
                left: 9.,
                bottom,
                height: 14.,
            };
            for strip in [36., 28.] {
                let at = buttons.inset(strip / 2.);
                let title_bar = buttons.height + at.y;
                assert_eq!(title_bar - bottom - buttons.height / 2., strip / 2.);
                assert_eq!(at.x, 9.);
            }
        }
    }
}
