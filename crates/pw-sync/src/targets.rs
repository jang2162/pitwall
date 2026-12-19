//! 동기화 대상 표(19-v1-plan V1-28 — D89 · D27). 어떤 `$CONFIG` 파일을 기기 사이에 맞추는가.
//!
//! **싣는 것**(`$CONFIG` 기준 경로, 조각은 `/`):
//! - `settings.toml` — 전역 설정 · 원격 호스트 · 외부 도구. 키 단위로는 설정 키 표의 `sync` 칸이 「안 함」 인 키(비밀 · 기기 고유 —
//!   [`crate::filter`])를 뺀다.
//! - `keymap.toml`.
//! - `themes/<이름>.toml` — `$CONFIG` 는 TOML 만 둔다(03 「파일 위치 — XDG 규칙」).
//! - `projects/<slug>/<id>.toml` · `projects/<slug>/run/<이름>.toml` · `projects/<slug>/db/<이름>.toml` — 개인 전용 프로젝트 설정
//!   (03 「데이터 저장」). 사람이 끌 수 있다([`TargetOptions::projects`]). `project.toml` 도 키 표로 거른다.
//!
//! **빼는 것**: `settings.local.toml` 과 모든 `*.local.toml`(기기 고유 — D27), 비밀(키체인에 있고 파일에 없다), `$DATA`(신뢰 ·
//! 레지스트리 · 묶음 `state.db` — 기기의 경로가 키다, 기기 키 · 페어링, 사용자 확장 `$DATA/extensions/`), `$STATE` · `$CACHE`,
//! `$CONFIG/relay/`(Relay 의 것), `.` 으로 시작하는 이름(`.backup` 등), TOML 이 아닌 파일. `$DATA` · `$STATE` · `$CACHE` 를
//! `PITWALL_*_DIR` 로 `$CONFIG` 안에 두었어도 그 아래는 내지 않는다([`local_targets`]).
//!
//! 이름 조각은 ASCII `[A-Za-z0-9._-]` 만 받고 `.` 으로 시작하거나 끝나지 않으며 Windows 장치 이름이 아니다 — 받은 저장소의 경로가
//! 이 규칙을 지나야만 `$CONFIG` 아래 경로가 된다(`..` · 절대 경로 · 역슬래시 · 유니코드 꼴이 들 자리가 없다, [`classify`]).

use std::path::{Path, PathBuf};

/// 전역 설정 파일.
pub const SETTINGS: &str = "settings.toml";
/// 키맵 파일.
pub const KEYMAP: &str = "keymap.toml";
/// 테마 폴더.
pub const THEMES: &str = "themes";
/// 개인 전용 프로젝트 설정 폴더.
pub const PROJECTS: &str = "projects";
/// 개인 전용 프로젝트 안의 한 단계 아래 폴더(03 「데이터 저장」 — `.pitwall/` 과 같은 구조).
pub const PROJECT_SUBDIRS: [&str; 2] = ["run", "db"];
/// 이름 조각 하나의 최대 길이(바이트).
pub const MAX_SEGMENT: usize = 96;

/// 어떤 대상을 싣는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TargetOptions {
    /// 개인 전용 프로젝트 설정(`projects/<slug>/`)을 싣는가.
    pub projects: bool,
}

impl Default for TargetOptions {
    fn default() -> Self {
        Self { projects: true }
    }
}

/// 대상 파일의 종류 — 키 표로 거르는 파일인가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    /// `settings.toml` — 전역 키 표로 거른다.
    Settings,
    /// `projects/<slug>/project.toml` — 프로젝트 키 표로 거른다.
    ProjectSettings,
    /// 실행 구성(`projects/<slug>/run/`) · DB 연결(`projects/<slug>/db/`) — 실행 명령 · 접속 대상 · 비밀번호 환경 변수 이름 ·
    /// 프로덕션 표지를 담는다. 받은 바뀜은 **파일째** 사람이 검토한 뒤에만 쓴다(19-v1-plan V1-28 S1).
    Reviewed,
    /// 그 밖(키맵 · 테마) — 키 표에 줄이 없다.
    Other,
}

impl FileKind {
    /// 키 표로 거르는 파일인가.
    pub fn keyed(self) -> bool {
        matches!(self, Self::Settings | Self::ProjectSettings)
    }
}

/// `rel`(`$CONFIG` 기준, 조각은 `/`)이 대상이면 그 종류. 대상 밖 · 규칙에 맞지 않는 경로는 `None`.
pub fn classify(rel: &str, options: TargetOptions) -> Option<FileKind> {
    let parts: Vec<&str> = rel.split('/').collect();
    if !parts.iter().all(|p| is_segment(p)) {
        return None;
    }
    match parts.as_slice() {
        [SETTINGS] => Some(FileKind::Settings),
        [KEYMAP] => Some(FileKind::Other),
        [THEMES, name] if is_toml_name(name) => Some(FileKind::Other),
        [PROJECTS, _slug, name] if options.projects && is_toml_name(name) => {
            Some(if *name == "project.toml" {
                FileKind::ProjectSettings
            } else {
                FileKind::Other
            })
        }
        [PROJECTS, _slug, dir, name]
            if options.projects && PROJECT_SUBDIRS.contains(dir) && is_toml_name(name) =>
        {
            Some(FileKind::Reviewed)
        }
        _ => None,
    }
}

/// `<이름>.toml` 이고 개인 덮어쓰기(`*.local.toml`)가 아니다.
fn is_toml_name(name: &str) -> bool {
    name.strip_suffix(".toml")
        .is_some_and(|stem| !stem.is_empty() && !stem.ends_with(".local"))
}

/// 경로 조각 하나로 받는 이름: ASCII `[A-Za-z0-9._-]`, 비지 않음, [`MAX_SEGMENT`] 이하, `.` 으로 시작하거나 끝나지 않음(`.` ·
/// `..` · `.git` · `.backup` · Windows 가 떼는 끝 점), Windows 장치 이름(`con` · `nul` · `com1` …, 확장자가 붙어도)이 아님.
pub fn is_segment(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_SEGMENT
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !is_device_name(name)
}

fn is_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit())
}

/// `rel` 의 로컬 경로(`config` 아래 조각을 하나씩 잇는다).
pub fn local_path(config: &Path, rel: &str) -> PathBuf {
    rel.split('/')
        .fold(config.to_path_buf(), |p, part| p.join(part))
}

/// 이 기기의 대상 파일 목록(`$CONFIG` 기준 경로, 정렬). 있는 파일만 낸다(링크는 따라간다 — dotfiles). `excluded` 는 `$CONFIG`
/// 안에 놓였더라도 내지 않는 폴더(`$DATA` · `$STATE` · `$CACHE`)다 — [`crate::SettingsSync`] 는 `AppPaths` 의 세 폴더를 넘긴다.
pub fn local_targets(
    config: &Path,
    excluded: &[&Path],
    options: TargetOptions,
) -> std::io::Result<Vec<String>> {
    let mut found = Vec::new();
    for name in [SETTINGS, KEYMAP] {
        found.push(name.to_owned());
    }
    for name in dir_names(&config.join(THEMES))? {
        found.push(format!("{THEMES}/{name}"));
    }
    if options.projects {
        for slug in dir_names(&config.join(PROJECTS))? {
            let dir = config.join(PROJECTS).join(&slug);
            for name in dir_names(&dir)? {
                found.push(format!("{PROJECTS}/{slug}/{name}"));
            }
            for sub in PROJECT_SUBDIRS {
                for name in dir_names(&dir.join(sub))? {
                    found.push(format!("{PROJECTS}/{slug}/{sub}/{name}"));
                }
            }
        }
    }
    let excluded: Vec<PathBuf> = excluded
        .iter()
        .flat_map(|p| {
            [
                p.to_path_buf(),
                std::fs::canonicalize(p).unwrap_or_default(),
            ]
        })
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let mut targets: Vec<String> = found
        .into_iter()
        .filter(|rel| classify(rel, options).is_some())
        .filter(|rel| {
            let path = local_path(config, rel);
            if !path.is_file() {
                return false;
            }
            let real = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            !excluded
                .iter()
                .any(|ex| path.starts_with(ex) || real.starts_with(ex))
        })
        .collect();
    targets.sort();
    targets.dedup();
    Ok(targets)
}

/// 폴더의 UTF-8 이름들. 폴더가 없으면 비었다.
fn dir_names(dir: &Path) -> std::io::Result<Vec<String>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(Vec::new());
        }
        Err(e) => return Err(e),
    };
    let mut names = Vec::new();
    for entry in entries {
        if let Ok(name) = entry?.file_name().into_string() {
            names.push(name);
        }
    }
    Ok(names)
}

#[cfg(test)]
mod tests;
