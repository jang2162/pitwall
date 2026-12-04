//! 폴더별 ignore 규칙(`.gitignore` · `.ignore` · 저장소의 `info/exclude` · 사람의 전역 gitignore)을 안전하게 읽어 판정한다.
//!
//! `ignore` 크레이트의 걷기도 같은 파일을 읽지만 그냥 열어(`File::open`) 줄 단위로 끝까지 읽는다. 클론한 저장소의
//! `.gitignore -> /dev/zero` 링크 하나로 메모리가 끝없이 늘고, FIFO 를 가리키면 영구히 막히고, 루트 밖을 가리키면 루트 밖
//! 파일을 읽는다. 여기서는 ignore 파일을 모두 [`read_small`](pw_lang::attributes::read_small)(심링크 · 일반 파일 아님 · 1 MiB
//! 초과는 없는 것으로 본다)로 읽는다. 걷기에서는 `ignore` 의 ignore 기능을 끄고([`skip_ignore_files`]) 이것을 `filter_entry` 에서
//! 부른다. 검색(`search.text`) · 목록(`fs.list`) · 감시(`fs.watch`)가 모두 이 판정을 쓴다.
//!
//! 규칙은 `ignore`(ripgrep)와 같다.
//! - 우선순위: `.ignore` > `.gitignore` > `info/exclude` > 전역 gitignore. 같은 종류 안에서는 깊은 폴더의 것이 먼저이고, `!패턴`
//!   은 되살린다.
//! - `.gitignore` · `info/exclude` · 전역 gitignore 는 저장소(`.git` 이 있는 폴더와 그 아래) 안에서만, 가장 가까운 저장소
//!   꼭대기까지만 적용한다.
//! - 읽는 범위(결정 M1-D8 의 예외 — 읽은 내용은 판정에만 쓴다): `.ignore` 는 루트 안 폴더의 것, `.gitignore` 는 저장소 안 폴더의
//!   것(루트 밖이어도 그 저장소 꼭대기까지), `info/exclude` 는 저장소 git 디렉터리의 것(`pw_lang::attributes::find_repo` 로 찾는다 —
//!   `.git` 이 링크면 따라가지 않는다), 전역 gitignore 는 `core.excludesFile`(기본 `~/.config/git/ignore`. 사람 자신의 설정이라
//!   링크는 따라가되 일반 파일 · 1 MiB 까지만, 찾는 일은 `ignore` 크레이트가 git 설정을 읽어 한다). 저장소를 찾으려고 위로
//!   오르며 `.git` 을 `lstat` 하지만 저장소 꼭대기 위의 파일은 읽지 않는다.
//!
//! - 대소문자: 저장소 설정 `core.ignorecase` 가 참이면(macOS · Windows 에서 `git init` 이 넣는 기본) 그 저장소의 `.gitignore` ·
//!   `info/exclude` · 전역 gitignore 를 git 처럼 대소문자를 가리지 않고 맞춘다(`*.log` 가 `UP.LOG` 를 무시 — V1-34 리뷰 F3).
//!   설정은 git 디렉터리의 `config` 하나만 상한까지 안전하게 읽는다(`include` · 전역 · 시스템 설정은 보지 않는다). `.ignore` 는 rg
//!   처럼 늘 대소문자를 가린다.
//!
//! rg 와 다른 점: ① 루트 밖 조상의 `.ignore` 는 읽지 않는다 ② `.jj` 만 있는 폴더는 저장소로 보지 않는다 ③ 심링크 · 일반 파일이
//! 아니거나 1 MiB 를 넘는 ignore 파일은 없는 것으로 본다 ④ 전역 gitignore 의 `/` 로 시작하는 패턴은 저장소 꼭대기 기준이다(git 과
//! 같다. rg 는 맞지 않는다).

use std::collections::HashMap;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::{Match, WalkBuilder};
use pw_lang::attributes::{MAX_ATTRIBUTES_BYTES, find_repo, read_small};

use crate::scope::Roots;

/// ignore 파일 하나의 상한. 넘으면 그 파일을 없는 것으로 본다(속성 파일과 같은 값).
const MAX_IGNORE_BYTES: u64 = MAX_ATTRIBUTES_BYTES;

/// 판정 한 묶음(검색 하나 등)이 쓰는 규칙. 폴더마다 한 번 읽고 기억한다. 스레드끼리 나눠 쓴다.
pub(crate) struct IgnoreRules {
    roots: Roots,
    /// 사람의 전역 gitignore 내용. 저장소 꼭대기마다 그 꼭대기 기준 규칙으로 만든다.
    global: Option<Vec<u8>>,
    dirs: Mutex<HashMap<PathBuf, Arc<Dir>>>,
}

/// 한 폴더의 규칙. `parent` 를 따라 `/` 까지 이어진다.
struct Dir {
    parent: Option<Arc<Dir>>,
    ignore: Option<Gitignore>,
    gitignore: Option<Gitignore>,
    /// 이 폴더가 저장소 꼭대기면 그 저장소의 `info/exclude` 와 전역 규칙(이 순서로 우선).
    top: Option<Vec<Gitignore>>,
    /// 이 폴더나 그 위에 `.git` 이 있다.
    in_repo: bool,
    /// 이 폴더가 든 저장소의 `core.ignorecase` — git 쪽 규칙을 대소문자 없이 맞춘다.
    ignorecase: bool,
}

impl IgnoreRules {
    pub(crate) fn new(roots: Roots) -> Self {
        let global = ignore::gitignore::gitconfig_excludes_path().and_then(|path| read_own(&path));
        Self {
            roots,
            global,
            dirs: Mutex::default(),
        }
    }

    /// 루트 안의 `path` 가 무시되는가. `path` 는 걷기가 준 경로(루트 안 링크를 지났으면 링크 쪽 경로)다.
    pub(crate) fn ignored(&self, path: &Path, is_dir: bool) -> bool {
        let Some(dir) = path.parent() else {
            return false;
        };
        self.folder(dir).ignored(path, is_dir)
    }

    /// 폴더 `dir` 의 규칙. 그 폴더 바로 아래 항목을 여럿 판정할 때 폴더 규칙을 한 번만 찾는다(`fs.list`).
    pub(crate) fn folder(&self, dir: &Path) -> Folder {
        Folder(self.dir(dir))
    }

    fn dir(&self, dir: &Path) -> Arc<Dir> {
        if let Some(found) = self.lock().get(dir) {
            return Arc::clone(found);
        }
        // 잠금 밖에서 읽는다. 두 스레드가 같은 폴더를 함께 읽어도 결과가 같다.
        let parent = dir.parent().map(|p| self.dir(p));
        let has_git = std::fs::symlink_metadata(dir.join(".git")).is_ok();
        let in_repo = has_git || parent.as_ref().is_some_and(|p| p.in_repo);
        let ignorecase = if has_git {
            repo_ignorecase(dir)
        } else {
            parent.as_ref().is_some_and(|p| p.ignorecase)
        };
        let made = Arc::new(Dir {
            ignore: if self.roots.contains(dir) {
                rules(dir, &dir.join(".ignore"), false)
            } else {
                None
            },
            gitignore: if in_repo {
                rules(dir, &dir.join(".gitignore"), ignorecase)
            } else {
                None
            },
            top: has_git.then(|| self.top(dir, ignorecase)),
            in_repo,
            ignorecase,
            parent,
        });
        Arc::clone(self.lock().entry(dir.to_path_buf()).or_insert(made))
    }

    /// 저장소 꼭대기 `top` 의 `info/exclude` 와 전역 규칙.
    fn top(&self, top: &Path, ignorecase: bool) -> Vec<Gitignore> {
        let mut out = Vec::new();
        if let Some(gitdir) = find_repo(top).and_then(|repo| repo.gitdir) {
            out.extend(rules(top, &gitdir.join("info").join("exclude"), ignorecase));
        }
        if let Some(global) = &self.global {
            out.extend(parse(top, global, None, ignorecase));
        }
        out
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PathBuf, Arc<Dir>>> {
        self.dirs.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 한 폴더의 규칙([`IgnoreRules::folder`]).
pub(crate) struct Folder(Arc<Dir>);

impl Folder {
    /// 이 폴더 바로 아래의 `path` 가 무시되는가([`IgnoreRules::ignored`] 와 같은 판정).
    pub(crate) fn ignored(&self, path: &Path, is_dir: bool) -> bool {
        let dir = &self.0;
        let chain = || std::iter::successors(Some(&**dir), |d| d.parent.as_deref());
        for d in chain() {
            if let Some(ignored) = decide(d.ignore.as_ref(), path, is_dir) {
                return ignored;
            }
        }
        if !dir.in_repo {
            return false;
        }
        for d in chain() {
            if let Some(ignored) = decide(d.gitignore.as_ref(), path, is_dir) {
                return ignored;
            }
            if let Some(top) = &d.top {
                return top
                    .iter()
                    .find_map(|rules| decide(Some(rules), path, is_dir))
                    .unwrap_or(false);
            }
        }
        false
    }
}

/// `walk` 가 ignore 파일을 읽지 않게 한다(숨김 파일 · 글롭 판정은 그대로). 판정은 `filter_entry` 에서 [`IgnoreRules::ignored`] 로
/// 한다.
pub(crate) fn skip_ignore_files(walk: &mut WalkBuilder) -> &mut WalkBuilder {
    walk.ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .parents(false)
}

/// 사람 자신의 설정 파일(전역 gitignore)을 읽는다. dotfiles 도구가 흔히 링크로 두므로 링크는 따라가되, 일반 파일만 · 상한까지만
/// 읽고 FIFO 에서 막히지 않게 연다. 없거나 못 읽으면 `None`.
fn read_own(path: &Path) -> Option<Vec<u8>> {
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt as _;
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
            .ok()?
    };
    #[cfg(not(unix))]
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_IGNORE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_IGNORE_BYTES).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// 규칙 하나의 판정. 무시면 `Some(true)`, 되살림(`!패턴`)이면 `Some(false)`, 맞는 패턴이 없으면 `None`.
fn decide(rules: Option<&Gitignore>, path: &Path, is_dir: bool) -> Option<bool> {
    match rules?.matched(path, is_dir) {
        Match::None => None,
        Match::Ignore(_) => Some(true),
        Match::Whitelist(_) => Some(false),
    }
}

/// `file`(`dir` 기준 gitignore 문법)을 안전하게 읽은 규칙. 없거나 못 읽거나 비었으면 `None`.
fn rules(dir: &Path, file: &Path, ignorecase: bool) -> Option<Gitignore> {
    let bytes = read_small(file, MAX_IGNORE_BYTES).ok()??;
    parse(dir, &bytes, Some(file), ignorecase)
}

fn parse(dir: &Path, bytes: &[u8], file: Option<&Path>, ignorecase: bool) -> Option<Gitignore> {
    let mut builder = GitignoreBuilder::new(dir);
    let _ = builder.case_insensitive(ignorecase);
    let text = String::from_utf8_lossy(bytes);
    // git 처럼 앞의 BOM 은 뗀다.
    for line in text.trim_start_matches('\u{feff}').lines() {
        let _ = builder.add_line(file.map(Path::to_path_buf), line);
    }
    builder.build().ok().filter(|rules| !rules.is_empty())
}

/// 저장소 꼭대기 `top` 의 git 디렉터리 `config` 에서 `core.ignorecase`. 없거나 못 읽으면 거짓(git 의 기본).
fn repo_ignorecase(top: &Path) -> bool {
    let Some(gitdir) = find_repo(top).and_then(|repo| repo.gitdir) else {
        return false;
    };
    read_small(&gitdir.join("config"), MAX_IGNORE_BYTES)
        .ok()
        .flatten()
        .is_some_and(|bytes| core_ignorecase(&String::from_utf8_lossy(&bytes)))
}

/// git 설정 글에서 `[core]` 의 `ignorecase`(마지막 것). 섹션 · 키 이름은 대소문자를 가리지 않고, 값 없는 키는 참이다. 하위 섹션
/// (`[core "x"]`) · `include` 는 보지 않는다.
fn core_ignorecase(text: &str) -> bool {
    let mut in_core = false;
    let mut value = false;
    for line in text.lines() {
        let line = line.trim();
        if let Some(head) = line.strip_prefix('[') {
            in_core = head
                .split(']')
                .next()
                .is_some_and(|name| name.trim().eq_ignore_ascii_case("core"));
            continue;
        }
        if !in_core || line.starts_with(['#', ';']) {
            continue;
        }
        let (key, raw) = match line.split_once('=') {
            Some((key, raw)) => (key.trim(), Some(raw)),
            None => (line, None),
        };
        if key.eq_ignore_ascii_case("ignorecase") {
            value = raw.is_none_or(|raw| {
                let raw = raw.split(['#', ';']).next().unwrap_or("").trim();
                let raw = raw.trim_matches('"');
                ["true", "yes", "on", "1"]
                    .iter()
                    .any(|t| raw.eq_ignore_ascii_case(t))
            });
        }
    }
    value
}

#[cfg(test)]
mod case_tests {
    use super::*;

    #[test]
    fn core_ignorecase_reads_the_core_section() {
        assert!(core_ignorecase("[core]\n\tignorecase = true\n"));
        assert!(core_ignorecase("[CORE]\n\tIgnoreCase = Yes ; note\n"));
        assert!(core_ignorecase("[core]\n\tignorecase\n"));
        assert!(!core_ignorecase("[core]\n\tignorecase = false\n"));
        assert!(!core_ignorecase(
            "[core]\n\tignorecase = true\n[core]\n\tignorecase = 0\n"
        ));
        assert!(!core_ignorecase("[user]\n\tignorecase = true\n"));
        assert!(!core_ignorecase("[core \"x\"]\n\tignorecase = true\n"));
        assert!(!core_ignorecase(""));
    }

    /// `core.ignorecase` 가 참인 저장소는 git 쪽 규칙을 대소문자 없이, 거짓이면 가려서 맞춘다. `.ignore` 는 늘 가린다.
    #[test]
    fn a_case_insensitive_repository_ignores_other_cases() {
        for (ignorecase, expect) in [(true, true), (false, false)] {
            let tmp = tempfile::tempdir().unwrap();
            // Windows 의 verbatim 접두(`\\?\C:\…`)를 걷는다 — 루트(`Roots::new`)가 걷은 경로라 접두가 남으면 `.ignore` 를 읽을 루트
            // 안 폴더로 보지 않는다(CI run 47308333863).
            let root =
                pw_core::registry::path::simplify(std::fs::canonicalize(tmp.path()).unwrap());
            std::fs::create_dir_all(root.join(".git/info")).unwrap();
            std::fs::write(
                root.join(".git/config"),
                format!("[core]\n\tignorecase = {ignorecase}\n"),
            )
            .unwrap();
            std::fs::write(root.join(".gitignore"), "*.log\nbuild/\n").unwrap();
            std::fs::write(root.join(".git/info/exclude"), "*.tmp\n").unwrap();
            std::fs::write(root.join(".ignore"), "*.cache\n").unwrap();
            let rules = IgnoreRules::new(Roots::new([root.clone()]));
            assert!(rules.ignored(&root.join("up.log"), false));
            assert_eq!(rules.ignored(&root.join("UP.LOG"), false), expect);
            assert_eq!(rules.ignored(&root.join("BUILD"), true), expect);
            assert_eq!(rules.ignored(&root.join("X.TMP"), false), expect);
            assert!(!rules.ignored(&root.join("X.CACHE"), false));
            assert!(rules.ignored(&root.join("x.cache"), false));
        }
    }
}
