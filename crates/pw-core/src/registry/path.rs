//! 경로 비교 규칙. 레지스트리에 넣는 루트와 해석하려는 경로를 같은 방법으로 정규화한 뒤 **구성 요소 단위 접두사**로 비교한다.
//!
//! - 상대 경로는 받지 않는다. Host 의 작업 디렉터리는 호출자(CLI · Orca)의 것과 다르다 — CLI 가 자기 위치에서 절대 경로로 바꿔 넘긴다.
//! - 있는 부분은 `fs::canonicalize` 로 실제 경로가 된다: 심링크를 따라가고 `.` · `..` 를 푼다. macOS(APFS 기본)와 Windows 는
//!   여기서 디스크에 적힌 대소문자로 돌아오므로 `/Users/me/Proj` 와 `/users/ME/proj` 가 같은 경로가 된다.
//!   대소문자를 무시하는 Linux 파일 시스템(ext4 casefold 등)은 `realpath` 가 대소문자를 고치지 않아 다른 경로로 본다.
//! - 없는 부분(아직 만들지 않은 파일 등)은 가장 깊은 있는 조상까지만 실제 경로로 바꾸고 나머지는 글자 그대로 잇는다.
//!   그 나머지의 `..` 는 글자로 푼다 — 없는 구성 요소는 심링크일 수 없으므로 글자로 푸는 것이 맞다. 예외: 대상이 없는(끊어진)
//!   심링크는 있지만 `canonicalize` 가 실패해 링크 이름이 글자 그대로 남는다 — 그 경로를 여는 쪽(`fs.*`)이 열 때 다시 판정한다.
//! - 워크트리 꼭대기([`worktree_root`])만 앞의 `~` · `~/…` 를 **이 Host 프로세스의** 홈으로 펼친다([`expand_home`] —
//!   18-m7-plan M7-30). 다른 머신을 겨누는 CLI `--checkout mini:~/work/p` 의 `~` 는 그 머신의 Relay Host 가 그 머신의 홈으로 푼다.
//! - Windows 에서 `canonicalize` 가 붙이는 verbatim 접두(`\\?\C:\…`)는 걷는다([`simplify`]). 저장 · 표시 · 다른 프로세스
//!   (터미널 cwd, 외부 도구 인자)로 넘기는 경로가 모두 이것이고, `cmd.exe` 등은 그 접두를 받지 못한다.

use std::borrow::Cow;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::config::gitdir::{WorktreeLink, linked_worktree};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathRejected {
    Relative,
}

/// 비교에 쓰는 경로. 위 규칙을 따른다.
pub fn normalize(path: &Path) -> Result<PathBuf, PathRejected> {
    if !path.is_absolute() {
        return Err(PathRejected::Relative);
    }
    let components: Vec<Component<'_>> = path.components().collect();
    for split in (1..=components.len()).rev() {
        let head: PathBuf = components[..split].iter().collect();
        // 없음 · 권한 없음 · 디렉터리가 아닌 것 아래 등 어떤 실패든 한 칸 위로 올라간다.
        let Ok(mut real) = fs::canonicalize(&head) else {
            continue;
        };
        for component in &components[split..] {
            match component {
                Component::Normal(name) => real.push(name),
                Component::ParentDir => {
                    real.pop();
                }
                Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
            }
        }
        return Ok(simplify(real));
    }
    // 루트조차 canonicalize 되지 않는 경우(없는 드라이브 등): 글자로만 정리한다.
    Ok(simplify(lexical(path)))
}

/// [`linked_worktree`] 의 결과를 이 모듈의 비교 규칙에 맞춘다(`main_top` 은 `canonicalize` 에서 와서 verbatim 접두가 있을 수 있다).
pub fn worktree_link(path: &Path) -> Option<WorktreeLink> {
    linked_worktree(path).map(|link| WorktreeLink {
        worktree_top: simplify(link.worktree_top),
        main_top: simplify(link.main_top),
    })
}

/// [`worktree_root`] 가 거절한 이유.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeRootError {
    /// `top` 이 상대 경로다.
    Relative,
    /// `top` 이 연결 워크트리가 아니거나(위조한 `.git` 파일 포함 — [`linked_worktree`] 의 판정), 그 메인 체크아웃 안에 프로젝트
    /// 루트가 없다.
    NotOurs,
}

/// 활성 워크트리(`ActiveWorktree::top`) 안에서 프로젝트 루트에 대응하는 폴더 — `ActiveWorktree::root` 와 같은 계산이다. 창은 워크트리의
/// 꼭대기만 알므로, 그 워크트리를 인자로 받는 RPC(터미널 · 외부 도구 · 언어 판별)가 Host 에서 이것으로 루트를 정한다. `top` 은
/// 정규화한 뒤 [`worktree_link`] 로 본다(그래야 `project_root` 와의 접두 비교가 맞다). git 은 실행하지 않는다.
///
/// `top` 의 앞 `~` 는 이 프로세스의 홈으로 펼친다([`expand_home`]). 펼친 뒤의 판정은 같다 — 등록된 프로젝트의 워크트리가 아니면
/// [`WorktreeRootError::NotOurs`] 다. `pw_fs` 의 워크트리 인자도 이 함수를 지난다.
pub fn worktree_root(project_root: &Path, top: &Path) -> Result<PathBuf, WorktreeRootError> {
    worktree_root_in(project_root, top, etcetera::home_dir().ok().as_deref())
}

fn worktree_root_in(
    project_root: &Path,
    top: &Path,
    home: Option<&Path>,
) -> Result<PathBuf, WorktreeRootError> {
    let top = expand_home_in(top, home);
    let top = normalize(&top).map_err(|PathRejected::Relative| WorktreeRootError::Relative)?;
    let link = worktree_link(&top).ok_or(WorktreeRootError::NotOurs)?;
    let rel = project_root
        .strip_prefix(&link.main_top)
        .map_err(|_| WorktreeRootError::NotOurs)?;
    // 빈 상대 경로를 `join` 하면 끝에 구분자가 붙는다.
    Ok(if rel.as_os_str().is_empty() {
        link.worktree_top
    } else {
        link.worktree_top.join(rel)
    })
}

/// 앞의 `~`(그것만)와 `~/…`(Windows 는 `~\…` 도)를 이 프로세스의 홈으로 펼친다(18-m7-plan M7-30 — 다른 머신의 경로는 그 머신
/// Host 가 그 머신의 홈으로). `~user` · 가운데의 `~` · `~~` 는 그대로다. 홈을 모르거나 비었거나 절대 경로가 아니면, 또는 `~/` 뒤가
/// 절대 경로(`~//etc` · `~/C:\x`)면 펼치지 않는다 — 그대로 두면 상대 경로라 지금처럼 거절된다(다른 곳으로 떨어지지 않는다).
pub fn expand_home(path: &Path) -> Cow<'_, Path> {
    expand_home_in(path, etcetera::home_dir().ok().as_deref())
}

/// 경계에서 받은 워크트리 인자(`worktree` — 세션 입력 · RPC 입력)를 **키로 쓸 값**으로 — 앞 `~` 를 이 프로세스의 홈으로 한 번
/// 펼친다([`expand_home`] 의 규칙 그대로, 그 밖은 글자 그대로). `~/wt` 와 `/home/me/wt` 가 같은 키가 된다(19-v1-plan V1-14).
/// 정규화(심링크 · `..`)는 하지 않는다 — 판정은 [`worktree_root`] 가 한다. 레지스트리를 가진 자리는 그 머신의 홈을 쓰는
/// [`super::Registry::worktree_key`] 를 쓴다.
pub fn worktree_key(top: &str) -> String {
    worktree_key_in(top, etcetera::home_dir().ok().as_deref())
}

/// [`worktree_key`] 인데 홈을 받는다. 펼친 경로가 UTF-8 이 아니면(홈이 그렇다) 원문 그대로다.
pub fn worktree_key_in(top: &str, home: Option<&Path>) -> String {
    match expand_home_in(Path::new(top), home) {
        Cow::Borrowed(_) => top.to_owned(),
        Cow::Owned(path) => path.to_str().map_or_else(|| top.to_owned(), str::to_owned),
    }
}

pub(crate) fn expand_home_in<'a>(path: &'a Path, home: Option<&Path>) -> Cow<'a, Path> {
    let Some(text) = path.to_str() else {
        return Cow::Borrowed(path);
    };
    let rest = if text == "~" {
        Some("")
    } else {
        text.strip_prefix("~/")
            .or_else(|| cfg!(windows).then(|| text.strip_prefix("~\\")).flatten())
    };
    let (Some(rest), Some(home)) = (rest, home) else {
        return Cow::Borrowed(path);
    };
    // 빈 홈도 절대 경로가 아니라 여기서 걸린다.
    if !home.is_absolute() {
        return Cow::Borrowed(path);
    }
    let rest = Path::new(rest);
    if rest
        .components()
        .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir))
    {
        return Cow::Borrowed(path);
    }
    Cow::Owned(home.join(rest))
}

/// Windows verbatim 경로를 보통 경로로 바꾼다. 다른 OS 에서는 그대로 돌려준다.
pub fn simplify(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    if let Some(plain) = path.to_str().and_then(strip_verbatim) {
        return PathBuf::from(plain);
    }
    path
}

/// `\\?\C:\a` → `C:\a`, `\\?\UNC\server\share\a` → `\\server\share\a`. 접두를 걷으면 뜻이 바뀌는 경로는 `None` 이라
/// verbatim 그대로 둔다: 260자(MAX_PATH) 이상, 장치 이름(`con` 등)인 구성 요소, `.` · 공백으로 끝나는 구성 요소, Win32 경로에
/// 못 쓰는 문자. 문자열만 보는 함수라 모든 OS 에서 시험한다.
#[cfg_attr(not(windows), allow(dead_code))]
fn strip_verbatim(path: &str) -> Option<String> {
    const MAX_PATH: usize = 260;
    let rest = path.strip_prefix(r"\\?\")?;
    let (plain, body) = if let Some(unc) = rest.strip_prefix(r"UNC\") {
        (format!(r"\\{unc}"), unc)
    } else {
        let drive = rest.as_bytes();
        if drive.len() < 3 || !drive[0].is_ascii_alphabetic() || &drive[1..3] != b":\\" {
            return None;
        }
        (rest.to_owned(), &rest[3..])
    };
    let safe = plain.len() < MAX_PATH
        && body.split('\\').filter(|c| !c.is_empty()).all(|component| {
            let stem = component
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            !component.ends_with(['.', ' '])
                && !component.contains(['<', '>', ':', '"', '/', '|', '?', '*'])
                && !super::slug::WINDOWS_DEVICES.contains(&stem.as_str())
        });
    safe.then_some(plain)
}

fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worktree_root_maps_the_project_root_into_the_worktree() {
        use crate::config::gitdir::tests::fake_repo;
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = fake_repo(tmp.path());
        // 프로젝트 루트는 레지스트리에 정규화해 들어간다 — `fake_repo` 의 `canonicalize` 는 Windows 에서 verbatim 접두를 붙인다.
        let main = normalize(&main).unwrap();
        let wt = normalize(&wt).unwrap();
        // 저장소 꼭대기가 프로젝트 루트면 워크트리 꼭대기, 하위 폴더(모노레포의 한 패키지)면 워크트리 안의 같은 폴더다.
        assert_eq!(worktree_root(&main, &wt), Ok(wt.clone()));
        assert_eq!(worktree_root(&main.join("sub"), &wt), Ok(wt.join("sub")));
        // 워크트리 안의 하위 폴더를 `top` 으로 줘도 꼭대기에서 계산한다.
        assert_eq!(
            worktree_root(&main.join("sub"), &wt.join("sub/dir")),
            Ok(wt.join("sub"))
        );
        // 메인 체크아웃 밖의 프로젝트, 상대 경로, 워크트리가 아닌 폴더.
        let other = tmp.path().join("other");
        fs::create_dir_all(&other).unwrap();
        assert_eq!(worktree_root(&other, &wt), Err(WorktreeRootError::NotOurs));
        assert_eq!(
            worktree_root(&main, Path::new("wt")),
            Err(WorktreeRootError::Relative)
        );
        assert_eq!(
            worktree_root(&main, &other),
            Err(WorktreeRootError::NotOurs)
        );
    }

    /// M7-30(A9): 워크트리 꼭대기의 앞 `~` 는 그 Host 의 홈으로 펼친다 — 펼친 뒤 판정은 그대로라 등록 밖이면 `NotOurs` 다.
    #[test]
    fn a_tilde_worktree_is_expanded_into_this_host_s_home_and_judged_as_before() {
        use crate::config::gitdir::tests::fake_repo;
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = fake_repo(tmp.path());
        let main = normalize(&main).unwrap();
        let home = normalize(tmp.path()).unwrap();
        let wt = normalize(&wt).unwrap();
        let rel = wt.strip_prefix(&home).unwrap();
        let tilde = Path::new("~").join(rel);
        assert_eq!(worktree_root_in(&main, &tilde, Some(&home)), Ok(wt.clone()));
        // 홈 안이지만 등록된 워크트리가 아닌 곳, 홈 밖으로 올라가는 경로는 지금처럼 거절이다.
        fs::create_dir_all(home.join("other")).unwrap();
        for outside in ["~", "~/other", "~/../x"] {
            assert_eq!(
                worktree_root_in(&main, Path::new(outside), Some(&home)),
                Err(WorktreeRootError::NotOurs),
                "{outside}"
            );
        }
        // 홈을 모르면 펼치지 않는다 — 상대 경로 거절.
        assert_eq!(
            worktree_root_in(&main, &tilde, None),
            Err(WorktreeRootError::Relative)
        );
    }

    #[test]
    fn only_a_leading_tilde_alone_or_before_a_separator_is_expanded() {
        let home = if cfg!(windows) {
            Path::new(r"C:\Users\me")
        } else {
            Path::new("/home/me")
        };
        let expand = |p: &str| expand_home_in(Path::new(p), Some(home)).into_owned();
        assert_eq!(expand("~"), home);
        assert_eq!(expand("~/work/p"), home.join("work/p"));
        for kept in [
            "~user/p", "~~", "~~/p", "a/~/p", "/abs/~/p", "~//etc", "", "work",
        ] {
            assert_eq!(expand(kept), Path::new(kept), "{kept:?}");
        }
        if cfg!(windows) {
            assert_eq!(expand(r"~\work"), home.join("work"));
            assert_eq!(expand(r"~/C:\x"), Path::new(r"~/C:\x"));
        }
        // 홈이 없거나 비었거나 상대 경로면 그대로.
        for home in [None, Some(Path::new("")), Some(Path::new("me"))] {
            assert_eq!(
                expand_home_in(Path::new("~/p"), home).into_owned(),
                Path::new("~/p")
            );
        }
    }

    /// V1-14: 경계의 키는 앞 `~` 만 펼친 글자열이다 — 펼칠 수 없으면 원문 그대로.
    #[test]
    fn a_worktree_key_expands_only_a_leading_tilde() {
        let home = if cfg!(windows) {
            Path::new(r"C:\Users\me")
        } else {
            Path::new("/home/me")
        };
        let wt = home.join("wt").display().to_string();
        assert_eq!(worktree_key_in("~/wt", Some(home)), wt);
        assert_eq!(worktree_key_in(&wt, Some(home)), wt);
        for kept in ["~user/wt", "/abs/~/wt", "rel"] {
            assert_eq!(worktree_key_in(kept, Some(home)), kept);
        }
        assert_eq!(worktree_key_in("~/wt", None), "~/wt");
    }

    /// 아무 폴더에 메인 저장소를 가리키는 `.git` 파일을 만들어도 워크트리로 받지 않는다 — 그 저장소의 `worktrees/<이름>/gitdir` 이
    /// 그 `.git` 파일을 되가리켜야 한다.
    #[test]
    fn a_forged_git_file_is_not_a_worktree_of_the_project() {
        use crate::config::gitdir::tests::fake_repo;
        let tmp = tempfile::tempdir().unwrap();
        let (main, _wt) = fake_repo(tmp.path());
        let forged = tmp.path().join("forged");
        fs::create_dir_all(&forged).unwrap();
        fs::write(
            forged.join(".git"),
            format!("gitdir: {}\n", main.join(".git/worktrees/wt").display()),
        )
        .unwrap();
        assert_eq!(
            worktree_root(&main, &forged),
            Err(WorktreeRootError::NotOurs)
        );
    }

    #[test]
    fn verbatim_prefixes_are_stripped_only_when_the_meaning_stays() {
        assert_eq!(
            strip_verbatim(r"\\?\C:\Users\me\proj").as_deref(),
            Some(r"C:\Users\me\proj")
        );
        assert_eq!(strip_verbatim(r"\\?\d:\").as_deref(), Some(r"d:\"));
        assert_eq!(
            strip_verbatim(r"\\?\UNC\server\share\repo").as_deref(),
            Some(r"\\server\share\repo")
        );
        // 보통 경로 · 다른 verbatim 형식은 건드리지 않는다.
        assert_eq!(strip_verbatim(r"C:\Users"), None);
        assert_eq!(strip_verbatim(r"\\?\Volume{0000}\x"), None);
        // 걷으면 뜻이 바뀌는 경로는 verbatim 으로 둔다.
        assert_eq!(strip_verbatim(r"\\?\C:\dir\con"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\dir\NUL.txt"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\trailing.\x"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\space \x"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\a|b"), None);
        let long = format!(r"\\?\C:\{}", "x".repeat(300));
        assert_eq!(strip_verbatim(&long), None);
    }

    /// Windows 에서는 정규화 결과에 verbatim 접두가 없다.
    #[cfg(windows)]
    #[test]
    fn normalized_paths_have_no_verbatim_prefix_on_windows() {
        let tmp = tempfile::tempdir().unwrap();
        let normalized = normalize(tmp.path()).unwrap();
        assert!(
            !normalized.to_str().unwrap().starts_with(r"\\?\"),
            "{normalized:?}"
        );
        assert!(normalized.is_dir());
    }

    #[test]
    fn relative_paths_are_rejected() {
        assert_eq!(
            normalize(Path::new("src/main.rs")),
            Err(PathRejected::Relative)
        );
        assert_eq!(normalize(Path::new("../x")), Err(PathRejected::Relative));
    }

    #[test]
    fn dot_segments_resolve_and_missing_tail_is_kept() {
        let tmp = tempfile::tempdir().unwrap();
        // Windows 의 canonicalize 는 verbatim 접두를 붙이고 normalize 는 걷는다.
        let real = simplify(fs::canonicalize(tmp.path()).unwrap());
        fs::create_dir_all(real.join("a/b")).unwrap();
        assert_eq!(
            normalize(&tmp.path().join("a/./b/../b")).unwrap(),
            real.join("a/b")
        );
        // `missing` 은 없다. 그 뒤의 `..` 는 글자로 풀린다.
        assert_eq!(
            normalize(&tmp.path().join("a/missing/new.rs")).unwrap(),
            real.join("a/missing/new.rs")
        );
        assert_eq!(
            normalize(&tmp.path().join("a/missing/../b")).unwrap(),
            real.join("a/b")
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_followed_before_parent_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let real = fs::canonicalize(tmp.path()).unwrap();
        fs::create_dir_all(real.join("target/inner")).unwrap();
        fs::create_dir_all(real.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(real.join("target/inner"), real.join("elsewhere/link")).unwrap();
        // 글자로 풀면 `elsewhere` 가 되지만, 링크를 따라간 뒤의 `..` 는 `target` 이다.
        assert_eq!(
            normalize(&real.join("elsewhere/link/..")).unwrap(),
            real.join("target")
        );
        assert_eq!(
            normalize(&real.join("elsewhere/link/file.rs")).unwrap(),
            real.join("target/inner/file.rs")
        );
    }

    /// 대소문자를 무시하는 파일 시스템(macOS 기본 APFS, Windows NTFS)에서는 디스크의 대소문자로 맞춰진다.
    /// 구분하는 파일 시스템이면 다른 대소문자 경로가 없으므로 이 시험은 할 것이 없다.
    #[test]
    fn case_insensitive_file_systems_compare_by_disk_case() {
        let tmp = tempfile::tempdir().unwrap();
        let real = simplify(fs::canonicalize(tmp.path()).unwrap());
        fs::create_dir_all(real.join("CaseDir/Inner")).unwrap();
        let other_case = real.join("casedir/inner");
        if !other_case.exists() {
            return;
        }
        assert_eq!(normalize(&other_case).unwrap(), real.join("CaseDir/Inner"));
        assert_eq!(
            normalize(&real.join("casedir/inner/New.rs")).unwrap(),
            real.join("CaseDir/Inner/New.rs")
        );
    }
}
