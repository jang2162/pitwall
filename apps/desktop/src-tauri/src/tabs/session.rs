//! 지난 창 · 탭(20-project-tabs.md 「창과 탭」)의 파일 — `$DATA` 의 [`file_name`]. 기기 상태라 설정 동기화(D89)에 들지 않는다.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// 세션 파일의 이름. 나란히 도는 앱(설치판과 워크트리마다의 개발판)은 같은 `$DATA` 를 쓸 수 있으므로 단일 인스턴스 키를 가르는 것과 같은
/// 기준으로 가른다(instance.rs): 키가 기본 identifier 그대로면 `session.json`, 뒤에 붙은 것이 있으면 `session.<붙은 것>.json`.
pub fn file_name(base: &str, identifier: &str) -> String {
    match identifier.strip_prefix(base).unwrap_or(identifier) {
        "" => "session.json".to_owned(),
        suffix => format!("session.{}.json", suffix.trim_start_matches('.')),
    }
}

/// 세션 파일 옆에 남기는 사본(`<이름>.bak`).
fn backup_of(file: &Path) -> std::path::PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(".bak");
    name.into()
}

/// 곧 덮어쓸 세션을 남긴다. 실패해도 앱은 뜬다.
pub fn keep_copy(file: &Path) {
    let backup = backup_of(file);
    match std::fs::copy(file, &backup) {
        Ok(_) => tracing::info!(backup = %backup.display(), "kept the last session"),
        Err(e) => tracing::warn!(file = %file.display(), %e, "cannot keep the last session"),
    }
}

const VERSION: u32 = 1;

/// 창의 자리 · 크기(논리 픽셀). 크기는 안쪽 크기다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 창 제목 줄이 이만큼은 어느 모니터에 걸쳐야 사람이 창을 끌어 올 수 있다.
const GRIP: (i64, i64) = (120, 24);

impl Bounds {
    /// 모니터 `screens` 가운데 하나에서 창의 위쪽 줄을 잡을 수 있는가. 떼어 낸 모니터의 자리면 거짓이다.
    pub fn reachable(&self, screens: &[Bounds]) -> bool {
        let overlap = |start: i32, len: i64, s: i32, s_len: u32| {
            let (start, s) = (i64::from(start), i64::from(s));
            (start + len).min(s + i64::from(s_len)) - start.max(s)
        };
        screens.iter().any(|s| {
            overlap(self.x, i64::from(self.width), s.x, s.width) >= GRIP.0
                && overlap(self.y, GRIP.1, s.y, s.height) >= GRIP.1
        })
    }
}

impl Bounds {
    /// 창을 가장 가까운 화면으로 들여, 위쪽 줄을 잡을 수 있게 한다([`Bounds::reachable`]). 화면을 모르면 그대로다.
    pub fn kept_reachable(self, screens: &[Bounds]) -> Self {
        if self.reachable(screens) {
            return self;
        }
        let grip = (GRIP.0 as i32, GRIP.1 as i32);
        let inside = |s: &Bounds| {
            let (right, bottom) = (s.x + s.width as i32, s.y + s.height as i32);
            // 창이 화면보다 좁아도 min 이 max 를 넘지 않게 `clamp` 대신 차례로 자른다.
            Self {
                x: self
                    .x
                    .min(right - grip.0)
                    .max(s.x + grip.0 - self.width as i32),
                y: self.y.min(bottom - grip.1).max(s.y),
                ..self
            }
        };
        let far = |b: &Bounds| {
            let (dx, dy) = (
                i64::from(b.x) - i64::from(self.x),
                i64::from(b.y) - i64::from(self.y),
            );
            dx * dx + dy * dy
        };
        screens.iter().map(inside).min_by_key(far).unwrap_or(self)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedWindow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<Bounds>,
    /// 프로젝트 탭의 묶음 id, 탭 차례. 비었으면 새 탭 화면뿐이던 창이다.
    pub projects: Vec<String>,
    /// 보이던 프로젝트. 새 탭 화면이 보이던 창이면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    version: u32,
    /// 앞에 있던 차례. 마지막이 맨 앞이다.
    pub windows: Vec<SavedWindow>,
}

impl Session {
    pub fn new(windows: Vec<SavedWindow>) -> Self {
        Self {
            version: VERSION,
            windows,
        }
    }

    /// 되살릴 프로젝트가 없는가.
    pub fn is_empty(&self) -> bool {
        self.windows.iter().all(|w| w.projects.is_empty())
    }

    /// 없는 파일 · 읽지 못한 파일 · 모르는 판은 빈 세션이다 — 앱은 새 탭 화면으로 뜬다. 뜬 뒤의 저장이 그 파일을 덮으므로 읽지 못한 것은
    /// 사본을 남긴다(깨진 것은 사람이 고칠 수 있고, 더 새 판의 것은 그 판이 다시 쓸 수 있다).
    pub fn read(file: &Path) -> Self {
        let text = match std::fs::read_to_string(file) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Self::default(),
            Err(e) => {
                tracing::warn!(file = %file.display(), %e, "cannot read the last session");
                keep_copy(file);
                return Self::default();
            }
        };
        match serde_json::from_str::<Self>(&text) {
            Ok(session) if session.version == VERSION => session,
            Ok(session) => {
                tracing::warn!(
                    version = session.version,
                    "unknown session version; ignored"
                );
                keep_copy(file);
                Self::default()
            }
            Err(e) => {
                tracing::warn!(file = %file.display(), %e, "the last session is damaged; ignored");
                keep_copy(file);
                Self::default()
            }
        }
    }

    /// 옆에 쓰고 바꿔 끼운다 — 쓰는 도중 앱이 죽어도 앞의 세션이 남는다.
    pub fn write(&self, file: &Path) -> std::io::Result<()> {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: i32, y: i32, width: u32, height: u32) -> Bounds {
        Bounds {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_session_survives_the_file_and_a_damaged_one_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("data").join("session.json");
        assert_eq!(Session::read(&file), Session::default(), "없는 파일");
        let session = Session::new(vec![
            SavedWindow {
                bounds: Some(bounds(-300, 40, 1280, 800)),
                projects: vec!["a".into(), "b-1".into()],
                active: Some("b-1".into()),
            },
            SavedWindow {
                bounds: None,
                projects: vec![],
                active: None,
            },
        ]);
        session.write(&file).unwrap();
        session.write(&file).unwrap();
        assert_eq!(Session::read(&file), session);
        for bad in ["{", r#"{"version": 99, "windows": []}"#] {
            std::fs::write(&file, bad).unwrap();
            assert_eq!(Session::read(&file), Session::default(), "{bad}");
            // 뜬 뒤의 저장이 덮어도 읽지 못한 것이 남는다.
            Session::new(vec![]).write(&file).unwrap();
            assert_eq!(std::fs::read_to_string(backup_of(&file)).unwrap(), bad);
        }
    }

    /// 설치판과 개발판, 다른 워크트리의 개발판은 같은 `$DATA` 에서 다른 파일을 쓴다.
    #[test]
    fn each_single_instance_key_has_its_own_file() {
        let base = "dev.pitwall.desktop";
        assert_eq!(file_name(base, base), "session.json");
        let dev = |build: &str| {
            let paths = (Path::new(build), Path::new("/data"));
            file_name(base, &crate::instance::identifier(base, Some(paths)))
        };
        assert!(dev("/w/a").starts_with("session.dev-"), "{}", dev("/w/a"));
        assert_ne!(dev("/w/a"), dev("/w/b"));
    }

    #[test]
    fn a_window_left_on_a_missing_monitor_is_not_reachable() {
        let screens = [bounds(0, 0, 1920, 1080), bounds(-1440, 200, 1440, 2560)];
        for (b, reachable) in [
            (bounds(100, 100, 1280, 800), true),
            (bounds(-1000, 300, 800, 600), true),
            (bounds(1900, 100, 1280, 800), false),
            (bounds(3000, 100, 1280, 800), false),
            (bounds(100, 1070, 1280, 800), false),
            (bounds(100, -500, 1280, 800), false),
        ] {
            assert_eq!(b.reachable(&screens), reachable, "{b:?}");
        }
        assert!(!bounds(0, 0, 1280, 800).reachable(&[]));
    }
}
