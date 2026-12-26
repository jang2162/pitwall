//! 탭을 줄 밖으로 끌어 새 창으로 떼거나 다른 창에 합친다(docs/design/20-project-tabs.md 「탭 줄」). 끌기는 웹뷰가 따라가고(포인터를 잡고 있어 창
//! 밖의 사건도 받는다) 여기서는 포인터 아래의 창과 놓을 자리를 정한다([`aim`]).
//!
//! 좌표는 모두 논리 픽셀이고 웹뷰는 **자기 창 기준** 좌표만 보낸다. 창 자리를 여기서 더하므로 배율이 다른 모니터로 나가도 단위가 하나이고,
//! 웹뷰가 남의 창을 가리킬 수 없다. macOS 의 논리 좌표는 모든 모니터가 한 평면이다.

use std::sync::{MutexGuard, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, Manager, Runtime, Window};

use super::contract::{DRAG_OVER_EVENT, DragAt, DragOver};
use super::session::Bounds;
use super::{MoveTo, Tabs, on_main, warn_err, work_areas};

#[cfg(target_os = "macos")]
mod marker;

/// 놓았는데 받을 창의 탭 자리를 아직 모를 때 그 웹뷰의 답을 기다리는 시간. 넘으면 줄 끝에 넣는다.
const SLOTS_WITHIN: Duration = Duration::from_millis(300);

/// 줄 밖으로 나온 끌기 하나.
pub(super) struct Drag {
    /// 끄는 웹뷰. 끄는 탭과 다를 수 있다 — 뒤 탭도 끈다.
    page: String,
    over: Option<Over>,
}

/// 포인터가 탭 줄 위에 있는 다른 창.
struct Over {
    window: String,
    /// 그 창의 보이는 탭 — 놓일 자리를 그린다.
    page: String,
    /// 그 창 기준 포인터의 x.
    x: f64,
    /// 그 줄의 탭마다의 가운데 x. 그 웹뷰가 알리기 전에는 없다.
    centers: Option<Vec<f64>>,
}

impl Over {
    fn index(&self) -> Option<usize> {
        let centers = self.centers.as_ref()?;
        Some(centers.iter().filter(|c| **c < self.x).count())
    }
}

/// 지금 놓으면 될 일.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Aim {
    /// 제자리.
    Stay,
    /// 이 자리의 새 창으로 뗀다.
    Detach(Bounds),
    /// 탭이 하나뿐인 창을 이 자리로 옮긴다.
    Carry(Bounds),
    /// 그 창의 탭 줄에 든다. `x` 는 그 창 기준이다.
    Join { window: String, x: f64 },
}

/// 포인터 아래에 보이는(맨 위) 탭 창과 그 창 기준의 포인터.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Under {
    pub window: String,
    pub x: f64,
    pub y: f64,
}

/// [`aim`] 이 보는 것.
pub(super) struct Scene<'a> {
    pub pointer: (f64, f64),
    /// 새 창에서 포인터가 놓일 자리 — 첫 탭의 잡은 곳.
    pub grab: (f64, f64),
    pub from: &'a str,
    /// 끄는 탭이 그 창의 하나뿐인 탭이다.
    pub alone: bool,
    /// 옛 창이 전체 화면이다.
    pub fullscreen: bool,
    pub size: (u32, u32),
    /// 다른 앱의 창이 덮었거나 창이 없거나 창의 차례를 알 수 없으면(macOS 밖) 없다.
    pub under: Option<Under>,
    /// 제 웹뷰 바로 밖이다([`DragAt::near`]).
    pub near: bool,
    /// 탭 줄의 높이([`crate::density::strip_height`]).
    pub strip: f64,
    pub screens: &'a [Bounds],
}

pub(super) fn aim(scene: Scene<'_>) -> Aim {
    let on_strip = |u: &Under| (0. ..scene.strip).contains(&u.y);
    match scene.under {
        Some(under) if on_strip(&under) && under.window == scene.from => return Aim::Stay,
        Some(under) if on_strip(&under) => {
            return Aim::Join {
                window: under.window,
                x: under.x,
            };
        }
        _ if scene.near => return Aim::Stay,
        _ => {}
    }
    let at = Bounds {
        x: (scene.pointer.0 - scene.grab.0).round() as i32,
        y: (scene.pointer.1 - scene.grab.1).round() as i32,
        width: scene.size.0,
        height: scene.size.1,
    }
    .kept_reachable(scene.screens);
    match (scene.alone, scene.fullscreen) {
        // 전체 화면인 창은 옮길 수 없다.
        (true, true) => Aim::Stay,
        (true, false) => Aim::Carry(at),
        (false, _) => Aim::Detach(at),
    }
}

/// 웹뷰의 (0, 0) 이 화면에 놓인 자리.
fn origin<R: Runtime>(window: &Window<R>) -> tauri::Result<LogicalPosition<f64>> {
    let position = if cfg!(target_os = "macos") {
        window.outer_position()?
    } else {
        window.inner_position()?
    };
    Ok(position.to_logical(window.scale_factor()?))
}

/// 창의 바깥 모서리에서 웹뷰의 (0, 0) 까지. macOS 는 웹뷰가 창을 꽉 채운다.
fn frame<R: Runtime>(window: &Window<R>) -> tauri::Result<(f64, f64)> {
    if cfg!(target_os = "macos") {
        return Ok((0., 0.));
    }
    let scale = window.scale_factor()?;
    let outer = window.outer_position()?.to_logical::<f64>(scale);
    let inner = window.inner_position()?.to_logical::<f64>(scale);
    Ok((inner.x - outer.x, inner.y - outer.y))
}

/// 그 자리에 보이는 맨 위의 탭 창. 메인 스레드에서 부른다.
fn window_at<R: Runtime>(app: &AppHandle<R>, x: f64, y: f64) -> Option<Window<R>> {
    #[cfg(test)]
    let label = {
        let _ = (x, y);
        app.state::<Tabs>().on_top.lock().unwrap().clone()
    };
    #[cfg(all(target_os = "macos", not(test)))]
    let label = marker::window_at(app, x, y);
    #[cfg(not(any(target_os = "macos", test)))]
    let label: Option<String> = {
        let _ = (x, y);
        None
    };
    app.get_window(&label?)
}

/// 지금 놓으면 무엇이 되는가. `name` 이 있으면 그 이름의 표지를 포인터 곁에 띄운다.
fn look<R: Runtime>(
    app: &AppHandle<R>,
    tab: &str,
    at: DragAt,
    name: Option<String>,
) -> Result<Aim, String> {
    let (from, alone, noted) = {
        let tabs = app.state::<Tabs>();
        let model = tabs.model();
        let window = model.window_of(tab).ok_or("the tab is closed")?;
        (window.label.clone(), window.tabs.len() == 1, window.bounds)
    };
    let looked = on_main(app, move |app| -> tauri::Result<Aim> {
        let window = app.get_window(&from).ok_or(tauri::Error::WindowNotFound)?;
        let start = origin(&window)?;
        let pointer = (start.x + at.x, start.y + at.y);
        let under = window_at(app, pointer.0, pointer.1).and_then(|w| {
            let known = app.state::<Tabs>().model().window(w.label()).is_some();
            let corner = known.then(|| origin(&w).ok()).flatten()?;
            Some(Under {
                window: w.label().to_owned(),
                x: pointer.0 - corner.x,
                y: pointer.1 - corner.y,
            })
        });
        let size = match noted {
            Some(b) => (b.width, b.height),
            None => {
                let size = super::tab_area(&window)?;
                (size.width as u32, size.height as u32)
            }
        };
        let frame = frame(&window)?;
        let aim = aim(Scene {
            pointer,
            grab: (at.grab_x + frame.0, at.grab_y + frame.1),
            from: &from,
            alone,
            fullscreen: window.is_fullscreen()?,
            size,
            under,
            near: at.near,
            strip: crate::density::strip_height(app),
            screens: &work_areas(app),
        });
        #[cfg(target_os = "macos")]
        match name {
            // 흔들림이다.
            Some(_) if at.near && aim == Aim::Stay => marker::hide(),
            Some(name) => marker::show(&window, &name, pointer.0, pointer.1),
            None => {}
        }
        #[cfg(not(target_os = "macos"))]
        drop(name);
        Ok(aim)
    });
    looked.and_then(|r| r).map_err(|e| e.to_string())
}

impl Tabs {
    fn drag(&self) -> MutexGuard<'_, Option<Drag>> {
        self.drag.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 그 웹뷰에 놓일 자리를 알린다. `None` 이면 지운다. [`Tabs::drag`] 를 쥔 채 부른다 — 놓고 부르면 다른 스레드([`slots`])의 낡은 자리가
/// `None` 뒤에 가서 선이 남는다. `emit_to` 는 메시지만 보내 메인 스레드를 기다리지 않는다. `tauri-runtime-wry` 의 `tracing` 기능을 켜면
/// 기다리므로 메인 스레드의 [`ended`] 와 교착한다.
fn tell<R: Runtime>(app: &AppHandle<R>, page: &str, over: Option<DragOver>) {
    let told = app.emit_to(EventTarget::webview_window(page), DRAG_OVER_EVENT, over);
    warn_err("telling where the dragged tab lands", told);
}

/// `page` 의 끌기가 `aim` 에 있다. 앞의 받을 창에서 떠났으면 그 선을 지우고, 지금 받을 창에 알린다.
fn note<R: Runtime>(app: &AppHandle<R>, page: &str, aim: &Aim) {
    let tabs = app.state::<Tabs>();
    let now = match aim {
        Aim::Join { window, x } => tabs.active_in(window).map(|page| Over {
            window: window.clone(),
            page,
            x: *x,
            centers: None,
        }),
        _ => None,
    };
    let mut drag = tabs.drag();
    let last = drag.take().and_then(|d| d.over);
    let over = match (last, now) {
        (Some(last), Some(now)) if last.page == now.page => Some(Over {
            centers: last.centers,
            ..now
        }),
        (last, now) => {
            if let Some(last) = last {
                tell(app, &last.page, None);
            }
            now
        }
    };
    if let Some(over) = &over {
        let index = over.index();
        tell(app, &over.page, Some(DragOver { index }));
    }
    *drag = Some(Drag {
        page: page.to_owned(),
        over,
    });
}

/// `page` 가 끄는 `tab` 이 `at` 에 있다. 거짓이면 아직 제 줄 안의 흔들림이다([`DragAt::near`]).
pub(super) fn moved<R: Runtime>(
    app: &AppHandle<R>,
    page: &str,
    tab: &str,
    name: String,
    at: DragAt,
) -> Result<bool, String> {
    let aim = look(app, tab, at, Some(name))?;
    note(app, page, &aim);
    let tabs = app.state::<Tabs>();
    // 재는 사이 끄던 페이지가 사라졌으면 끝낼 사람이 없다.
    if !tabs.has(page) || tabs.is_dead(page) {
        ended(app, page);
    }
    Ok(!at.near || aim != Aim::Stay)
}

/// 받을 창의 웹뷰가 제 탭들의 자리를 알렸다.
pub(super) fn slots<R: Runtime>(app: &AppHandle<R>, page: &str, centers: Vec<f64>) {
    let tabs = app.state::<Tabs>();
    let mut drag = tabs.drag();
    let over = drag.as_mut().and_then(|d| d.over.as_mut());
    if let Some(over) = over.filter(|o| o.page == page) {
        over.centers = Some(centers);
        tabs.slots_told.notify_all();
        let index = over.index();
        tell(app, page, Some(DragOver { index }));
    }
}

/// `page` 의 끌기가 끝났다(놓음 · 거둠 · 페이지가 사라짐). 표지와 자리 표시를 지운다.
pub(super) fn ended<R: Runtime>(app: &AppHandle<R>, page: &str) {
    let tabs = app.state::<Tabs>();
    {
        let mut drag = tabs.drag();
        let Some(ended) = drag.take_if(|d| d.page == page) else {
            return;
        };
        if let Some(over) = ended.over {
            tell(app, &over.page, None);
        }
    }
    #[cfg(target_os = "macos")]
    warn_err("hiding the dragged tab", on_main(app, |_| marker::hide()));
}

/// 그 창이 포커스를 잃었다 — 거기서 끌던 것을 거둔다. 페이지도 스스로 거두지만 멈춘 페이지는 하지 못한다.
pub(super) fn window_blurred<R: Runtime>(app: &AppHandle<R>, window: &str) {
    let tabs = app.state::<Tabs>();
    let page = tabs.drag().as_ref().map(|d| d.page.clone());
    // 보이는 탭이 아니라 든 창으로 견준다 — 멈춘 페이지는 사람이 다른 탭으로 떠난 뒤에도 끌기를 쥐고 있다.
    let here = |page: &String| {
        let model = tabs.model();
        model.window_of(page).is_some_and(|w| w.label == window)
    };
    if let Some(page) = page.filter(here) {
        ended(app, &page);
    }
}

/// `page` 가 끌던 `tab` 을 `at` 에 놓았다. 거짓이면 제 줄 안에 놓은 것이다([`DragAt::near`]) — 차례는 웹뷰가 바꾼다.
pub(super) fn dropped<R: Runtime>(
    app: &AppHandle<R>,
    page: &str,
    tab: &str,
    at: DragAt,
) -> Result<bool, String> {
    let tabs = app.state::<Tabs>();
    let aim = look(app, tab, at, None);
    let shown_in = {
        let drag = tabs.drag();
        let over = drag.as_ref().filter(|d| d.page == page);
        over.and_then(|d| d.over.as_ref()).map(|o| o.window.clone())
    };
    // 자리를 보이던 창이 그사이 닫혔다. 그 자리에 새 창을 만드는 것은 하려던 일이 아니다.
    if let Some(window) = shown_in
        && tabs.model().window(&window).is_none()
    {
        ended(app, page);
        return Ok(true);
    }
    let index = match &aim {
        Ok(aim @ Aim::Join { .. }) => {
            // 마지막 움직임을 보내기 전에 놓았을 수 있다 — 놓은 자리로 묻는다.
            note(app, page, aim);
            wait_index(&tabs, page)
        }
        _ => None,
    };
    ended(app, page);
    let to = match aim? {
        Aim::Stay => return Ok(!at.near),
        Aim::Detach(at) | Aim::Carry(at) => MoveTo::NewWindow(Some(at)),
        Aim::Join { window, .. } => MoveTo::Window {
            label: window,
            index,
        },
    };
    super::move_tab(app, tab, &to).map(|()| true)
}

/// 놓은 차례. 받을 웹뷰가 탭 자리를 아직 알리지 않았으면 [`SLOTS_WITHIN`] 까지 기다린다. 다른 잠금을 쥔 채 부르지 않는다.
fn wait_index(tabs: &Tabs, page: &str) -> Option<usize> {
    let unknown = |drag: &mut Option<Drag>| {
        let mine = drag.as_ref().filter(|d| d.page == page);
        mine.and_then(|d| d.over.as_ref())
            .is_some_and(|over| over.centers.is_none())
    };
    let (drag, _) = tabs
        .slots_told
        .wait_timeout_while(tabs.drag(), SLOTS_WITHIN, unknown)
        .unwrap_or_else(PoisonError::into_inner);
    drag.as_ref()?.over.as_ref()?.index()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Bounds = Bounds {
        x: 0,
        y: 25,
        width: 1440,
        height: 875,
    };

    fn scene(pointer: (f64, f64), under: Option<(&str, f64, f64)>) -> Scene<'static> {
        Scene {
            pointer,
            grab: (90., 10.),
            from: "main-1",
            alone: false,
            fullscreen: false,
            size: (800, 600),
            under: under.map(|(window, x, y)| Under {
                window: window.to_owned(),
                x,
                y,
            }),
            near: false,
            strip: 28.,
            screens: &[SCREEN],
        }
    }

    fn at(x: i32, y: i32) -> Bounds {
        Bounds {
            x,
            y,
            width: 800,
            height: 600,
        }
    }

    #[test]
    fn only_the_strip_of_the_window_on_top_takes_the_tab() {
        let join = |x| Aim::Join {
            window: "main-2".into(),
            x,
        };
        let detach = Aim::Detach(at(210, 190));
        for (under, expected) in [
            // 겹친 창에서는 위에 있는 것만 온다. 제 창이 덮고 있으면 아래 창은 받지 않는다.
            (Some(("main-2", 120., 0.)), join(120.)),
            (Some(("main-2", 120., 27.9)), join(120.)),
            (Some(("main-2", 120., 28.)), detach.clone()),
            (Some(("main-1", 120., 200.)), detach.clone()),
            (Some(("main-1", 120., 10.)), Aim::Stay),
            (None, detach),
        ] {
            assert_eq!(aim(scene((300., 200.), under)), expected, "{under:?}");
        }
    }

    #[test]
    fn the_whole_height_of_a_taller_strip_takes_the_tab() {
        for (y, joins) in [(28., true), (35.9, true), (36., false)] {
            let aimed = aim(Scene {
                strip: 36.,
                ..scene((300., 200.), Some(("main-2", 120., y)))
            });
            assert_eq!(matches!(aimed, Aim::Join { .. }), joins, "{y}");
        }
    }

    /// 앱이 여는 새 창은 옛 창에서 28px 비껴 뜬다 — 옛 창의 탭 줄이 새 창의 바로 위 여유와 꼭 겹친다.
    #[test]
    fn a_strip_showing_just_above_the_window_takes_the_tab() {
        let (old, new) = ((100., 100.), (128., 128.));
        let near = |x: f64, y: f64, alone| {
            let pointer = (new.0 + x, new.1 + y);
            let (x, y) = (pointer.0 - old.0, pointer.1 - old.1);
            let on_old = x >= 0. && y >= 0.;
            aim(Scene {
                near: true,
                from: "main-2",
                alone,
                ..scene(pointer, on_old.then_some(("main-1", x, y)))
            })
        };
        for alone in [true, false] {
            for y in [-28., -14., -1.] {
                let joined = Aim::Join {
                    window: "main-1".into(),
                    x: 148.,
                };
                assert_eq!(near(120., y, alone), joined, "{y}");
            }
            // 옛 창의 본문이나 빈자리 위의 여유는 흔들림이다.
            assert_eq!(near(-10., 10., alone), Aim::Stay);
            assert_eq!(near(120., -29., alone), Aim::Stay);
        }
    }

    #[test]
    fn a_lone_tab_carries_its_window_unless_it_joins_another() {
        let alone = |under| Scene {
            alone: true,
            ..scene((300., 200.), under)
        };
        assert_eq!(aim(alone(None)), Aim::Carry(at(210, 190)));
        let own = Some(("main-1", 300., 200.));
        assert_eq!(aim(alone(own)), Aim::Carry(at(210, 190)));
        let joined = aim(alone(Some(("main-2", 5., 5.))));
        assert!(matches!(joined, Aim::Join { .. }), "{joined:?}");
        let fullscreen = Scene {
            fullscreen: true,
            ..alone(None)
        };
        assert_eq!(aim(fullscreen), Aim::Stay);
    }

    #[test]
    fn the_new_window_can_always_be_grabbed() {
        for (pointer, expected) in [
            // 메뉴 막대 위 · 아래 끝 · 오른쪽 끝 · 왼쪽 끝.
            ((300., 5.), at(210, 25)),
            ((300., 899.), at(210, 876)),
            ((1439., 200.), at(1320, 190)),
            ((-900., 200.), at(-680, 190)),
        ] {
            assert_eq!(aim(scene(pointer, None)), Aim::Detach(expected));
        }
        // 화면이 둘이면 가까운 쪽으로 들인다.
        let left = Bounds {
            x: -1000,
            y: 0,
            width: 1000,
            height: 700,
        };
        let two = Scene {
            screens: &[SCREEN, left],
            ..scene((-900., 695.), None)
        };
        assert_eq!(aim(two), Aim::Detach(at(-990, 676)));
        let unknown = Scene {
            screens: &[],
            ..scene((-500., 720.), None)
        };
        assert_eq!(aim(unknown), Aim::Detach(at(-590, 710)));
    }
}
