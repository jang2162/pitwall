//! 화면 크기 설정(`ui.density`, docs/design/10-ui.md 「크기」). 크기의 값은 웹뷰의 것이고(`src/styles.css`), 네이티브는 탭 줄의 높이만 안다 —
//! macOS 의 신호등과 창 사이의 탭 끌기가 쓴다.

use std::sync::atomic::{AtomicBool, Ordering};

use pw_core::Subscription;
use pw_core::config::ConfigStore;
use tauri::{AppHandle, Manager, Runtime};

pub const DENSITY_KEY: &str = "ui.density";

/// 받는 값. 첫째가 기본값이다.
pub const DENSITIES: &[&str] = &["default", "compact"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Density {
    Default,
    Compact,
}

impl Density {
    /// 모르는 값은 기본 크기다. 더 새 버전이 적은 값일 수 있어 오류로 다루지 않는다.
    pub fn of(global: &ConfigStore) -> Self {
        let snapshot = global.snapshot();
        match snapshot
            .get("settings", DENSITY_KEY)
            .and_then(serde_json::Value::as_str)
        {
            Some("compact") => Self::Compact,
            _ => Self::Default,
        }
    }

    /// 탭 줄의 높이(`src/styles.css` 의 `--app-size-tab-strip`).
    pub const fn strip_height(self) -> f64 {
        match self {
            Self::Default => 36.,
            Self::Compact => 28.,
        }
    }
}

/// 지금의 크기. 앱 상태로 둔다.
pub struct Current {
    compact: AtomicBool,
    #[cfg(target_os = "macos")]
    pub lights: crate::traffic_lights::TrafficLights,
}

impl Current {
    pub fn new(density: Density) -> Self {
        Self {
            compact: AtomicBool::new(density == Density::Compact),
            #[cfg(target_os = "macos")]
            lights: crate::traffic_lights::TrafficLights::default(),
        }
    }

    pub fn get(&self) -> Density {
        if self.compact.load(Ordering::Relaxed) {
            Density::Compact
        } else {
            Density::Default
        }
    }
}

/// 지금 탭 줄의 높이. 상태가 없는 시험의 앱은 기본 크기다.
pub fn strip_height<R: Runtime>(app: &AppHandle<R>) -> f64 {
    app.try_state::<Current>()
        .map_or(Density::Default, |c| c.get())
        .strip_height()
}

/// 신호등을 지금의 탭 줄 가운데에 놓는다. 창을 만든 뒤와 크기를 바꾼 뒤에 부른다.
pub fn place_lights<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    if let Some(current) = app.try_state::<Current>() {
        current.lights.centre_on(app, strip_height(app) / 2.);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// 전역 설정이 다시 읽힐 때마다 따라간다. `events` 는 상태를 만들기 전에 연 구독이다.
pub fn follow<R: Runtime>(app: &AppHandle<R>, global: ConfigStore, mut events: Subscription) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while events.recv().await.is_some() {
            apply(&app, Density::of(&global));
        }
    });
}

fn apply<R: Runtime>(app: &AppHandle<R>, next: Density) {
    let Some(current) = app.try_state::<Current>() else {
        return;
    };
    if current.get() == next {
        return;
    }
    tracing::info!(?next, "interface size changed");
    current
        .compact
        .store(next == Density::Compact, Ordering::Relaxed);
    place_lights(app);
}

#[cfg(test)]
mod tests {
    use pw_core::bus::{DEFAULT_CAPACITY, EventBus, Scope};
    use pw_core::config::{AppPaths, ConfigSource};

    use super::*;

    fn store(settings: &'static str) -> ConfigStore {
        let tmp = tempfile::tempdir().unwrap();
        ConfigStore::open(
            ConfigSource::global(&AppPaths::under(tmp.path()))
                .with_defaults([("settings", settings)]),
            EventBus::new(DEFAULT_CAPACITY),
            Scope::Host,
        )
    }

    #[test]
    fn only_compact_is_small_and_an_unknown_value_is_the_default_size() {
        for (settings, expected) in [
            ("schema = 1\n", Density::Default),
            (
                "schema = 1\n[ui]\ndensity = \"default\"\n",
                Density::Default,
            ),
            (
                "schema = 1\n[ui]\ndensity = \"compact\"\n",
                Density::Compact,
            ),
            ("schema = 1\n[ui]\ndensity = \"cosy\"\n", Density::Default),
            ("schema = 1\n[ui]\ndensity = 3\n", Density::Default),
        ] {
            assert_eq!(Density::of(&store(settings)), expected, "{settings}");
        }
    }

    /// 네이티브의 줄 높이가 웹뷰의 것과 같다. 다르면 신호등이 줄의 가운데에서 벗어나고 탭이 줄 옆에 놓인다.
    #[test]
    fn the_strip_height_matches_the_stylesheet() {
        let styles = include_str!("../../src/styles.css");
        let block = |start: &str| {
            let rest = &styles[styles.find(start).expect("size block")..];
            rest[..rest.find('}').unwrap()].to_owned()
        };
        for (start, density) in [
            ("\n:root {\n  --app-size", Density::Default),
            ("\n:root[data-density=\"compact\"] {", Density::Compact),
        ] {
            let line = format!("--app-size-tab-strip: {}px;", density.strip_height());
            assert!(block(start).contains(&line), "{start}: {line}");
        }
    }

    #[test]
    fn changing_the_size_changes_the_strip_height() {
        let app = tauri::test::mock_app();
        let handle = app.handle();
        assert_eq!(strip_height(handle), 36.);
        handle.manage(Current::new(Density::Compact));
        assert_eq!(strip_height(handle), 28.);
        apply(handle, Density::Default);
        assert_eq!(strip_height(handle), 36.);
    }
}
