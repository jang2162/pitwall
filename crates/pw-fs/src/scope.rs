//! 파일 접근 범위(`docs/design/12-m1-plan.md` 결정 M1-D8). Host RPC 는 MCP · 원격으로도 열리므로 경로 하나로 디스크 전체를 열지
//! 않게 한다.
//!
//! - 경로는 절대 경로만 받고, 프로젝트 레지스트리와 **같은 함수**([`pw_core::registry::path::normalize`])로 정규화한다. 루트도
//!   등록할 때 같은 함수를 지났으므로 구성 요소 단위 접두사로 비교한다. 요청마다 루트가 지금도 그 실제 경로로 풀리는지 본다
//!   ([`Roots::confirmed`]) — 루트 폴더를 지우고 같은 이름의 루트 밖 링크를 두면 그 루트는 쓰지 않는다.
//! - **읽기**(목록 · 상태 · 읽기): 심링크를 끝까지 푼 실제 경로가 루트 안일 때만. 루트 안 링크(pnpm 의 `node_modules` →
//!   `node_modules/.pnpm/…`)는 따라 읽고, 실제 대상이 루트 밖인 링크는 따르지 않는다 — 클론한 저장소에 든 링크 하나
//!   (`docs -> ../../..`, `sys -> /etc`)로 디스크를 열지 않게. 중간 구성 요소가 링크여도(`root/up/secret`, `up -> ..`) 같은
//!   판정이다. 목록은 그런 링크를 항목으로는 보이되 「루트 밖을 가리킴」 으로 표시하고 대상을 알리지 않는다([`crate::list`]).
//! - **쓰기**: 정규화한 실제 경로(심링크를 모두 따라간 뒤)가 루트 안일 때만. 루트 밖을 가리키는 심링크로는 쓰지 못한다. 대상이
//!   없거나 고리인 심링크에도 쓰지 않는다 — 실제 경로로 풀리지 않아 rename 이 링크 자체를 일반 파일로 바꾼다.
//! - **읽기를 연 뒤 다시 판정**: 판정과 open 사이에 경로의 구성 요소가 루트 밖 링크로 바뀌면(깨진 링크의 대상이 그사이 생기는
//!   등) 다른 파일이 열린다. 파일 읽기는 연 핸들의 실제 경로([`crate::handle::path_of`])를 다시 판정하고 밖이면 버린다
//!   ([`Roots::open_inside`]). 핸들 경로를 얻지 못하는 플랫폼은 판정만 한다. 폴더 목록(`read_dir`)은 핸들 경로를 보지 않는다.
//! - **일반 파일만 읽는다**: FIFO 는 여는 것부터 쓰는 쪽이 올 때까지 막혀 그 요청과 스레드를 영영 붙잡는다. 읽기는 막히지
//!   않게(unix `O_NONBLOCK`) 열고, 연 핸들이 일반 파일이 아니면 버린다([`NotAFile`]) — 판정 뒤 FIFO 로 바뀌어도 같다.
//! - **파일 하나가 루트**(단일 파일 창, M1-24): [`Roots::file`]. 위 규칙 그대로이고 「루트 안」 만 「그 파일 자체」 로 좁힌다 —
//!   같은 폴더의 다른 파일 · 그 아래 경로(`a.txt/x`) · 다른 파일을 가리키는 링크는 루트 밖이다. 루트는 실제 경로라 그 파일을
//!   가리키는 링크로 온 요청은 받는다. 쓰기는 그 파일 자체만 받는다(원자 쓰기의 임시 파일은 [`crate::write`] 가 만들고 RPC 로는
//!   이름을 고를 수 없다).
//! - **연결 범위(쓰기)**: 위 경로 판정 전에 부른 연결이 그 프로젝트에 쓸 수 있는가를 본다([`crate::Fs::write_roots`] — 그 프로젝트의
//!   창 · 그 파일의 창만, Host 연결은 쓰지 못한다). 쓸 경로를 고르는 판정은 그 판정을 지난 [`WriteRoots`] 에만 있다.
//! - **체크아웃 범위(쓰기, 19-v1-plan V1-38)**: 범위를 밝히지 않은 쓰기(`reach: checkout` — 언어 서버 편집 길)는 요청이 밝힌
//!   체크아웃 하나에만 간다([`WriteRoots::checkout`]). 사람이 고른 파일 작업(`reach: project`)은 읽기 범위 전체다. 체크아웃은 워크트리를
//!   밝히면 그 워크트리만(메인 체크아웃은 읽기 범위여도 쓰기 밖), 밝히지 않으면 등록 루트에서 그 아래의 연결 워크트리를 뺀 범위.
//!   실제 경로로 판정하므로 다른 체크아웃을 가리키는 링크 폴더 아래도 밖이다. 그 범위에서는 또 저장소 관리 폴더(`.git` 마디 — 메인의
//!   `.git/` · `.git/modules`, 워크트리 · 서브모듈의 `.git` 파일, 새로 만드는 `.git`) 아래에 쓰지 않고([`Denied::GitAdmin`]), 같은
//!   저장소의 연결 워크트리를 안에 품은 폴더를 옮기거나 지우지 않는다([`WriteRoots::may_change`]).
//! - **한계(쓰기)**: 판정은 경로 글자로 하고 쓰기는 그 뒤에 경로로 연다. 판정과 rename 사이에 다른 로컬 프로세스가 경로의 폴더
//!   하나를 루트 밖 링크로 바꾸면 임시 파일 · rename 이 루트 밖에 떨어진다. 막으려면 폴더 핸들 기준 `openat` · `renameat` 가
//!   필요하다(M1 에서는 하지 않는다). 루트 안에 동시에 쓸 수 있는 로컬 프로세스가 있어야 생기는 경합이다.

use std::fs::{self, File};
use std::io;
use std::path::{Component, Path, PathBuf};

use pw_core::registry::path::{PathRejected, normalize, simplify, worktree_link};

/// 요청 경로를 받지 않은 이유.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Denied {
    Relative(PathBuf),
    Outside(PathBuf),
    /// 요청은 루트 아래를 가리키지만 심링크를 풀면 루트 밖이다.
    LinkOutside(PathBuf),
    /// 쓰려는 경로가 실제 경로로 풀리지 않는 심링크(대상이 없거나 고리)다.
    UnresolvedLink(PathBuf),
    /// 실제 경로가 쓰기 루트 안의 다른 체크아웃(연결 워크트리 — 둘째 값은 그 꼭대기) 안이다([`WriteRoots::checkout`]).
    OtherCheckout(PathBuf, PathBuf),
    /// 실제 경로가 저장소 관리 폴더(`.git` 마디) 아래이거나 그 자체다 — 체크아웃 범위의 쓰기는 거기 쓰지 않는다([`WriteRoots::checkout`]).
    GitAdmin(PathBuf),
}

impl std::fmt::Display for Denied {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Denied::Relative(p) => write!(f, "path `{}` must be an absolute path", p.display()),
            Denied::Outside(p) => write!(f, "`{}` is outside the project roots", p.display()),
            Denied::LinkOutside(p) => write!(
                f,
                "`{}` goes through a symlink that points outside the project roots",
                p.display()
            ),
            Denied::UnresolvedLink(p) => write!(
                f,
                "`{}` is a symlink whose target is missing or loops",
                p.display()
            ),
            Denied::OtherCheckout(p, top) => write!(
                f,
                "`{}` is in another checkout (the worktree `{}`), not the one this request writes to",
                p.display(),
                top.display()
            ),
            Denied::GitAdmin(p) => write!(
                f,
                "`{}` is in a repository's admin folder (.git), which this request does not write",
                p.display()
            ),
        }
    }
}

/// 읽기로 받은 경로.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Readable {
    /// 정규화한 실제 경로. 결과에 싣는 경로(문서 모델의 키)이고 파일을 이 경로로 연다.
    pub real: PathBuf,
    /// 받은 루트 중 `real` 을 담은 가장 깊은 것. ignore 판정의 기준이다.
    pub root: PathBuf,
}

/// 요청이 들어갈 수 있는 루트들. 모두 [`normalize`] 를 지난 경로다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Roots {
    roots: Vec<PathBuf>,
    /// 루트가 파일 하나다([`Roots::file`]). 루트 「안」 은 그 경로 자체뿐이다.
    file: bool,
}

impl Roots {
    /// `roots` 를 다시 정규화한다(등록된 루트는 이미 정규화돼 있어 그대로 나온다). 상대 경로는 버린다.
    pub fn new(roots: impl IntoIterator<Item = PathBuf>) -> Self {
        let mut out: Vec<PathBuf> = roots
            .into_iter()
            .filter_map(|r| normalize(&r).ok())
            .collect();
        out.dedup();
        Self {
            roots: out,
            file: false,
        }
    }

    /// 확정해 둔 실제 경로들(등록 · 워크트리 계산 때 [`normalize`] 를 지난 루트). 지금은 다른 실제 경로로 풀리는 것(루트를 지우고
    /// 같은 이름의 링크를 둠)은 버린다 — 그 루트 아래 요청은 루트 밖으로 거절된다. 다시 정규화해 받으면 링크 너머가 루트가 된다.
    /// 상대 경로도 버린다.
    pub fn confirmed(roots: impl IntoIterator<Item = PathBuf>) -> Self {
        let mut out: Vec<PathBuf> = roots
            .into_iter()
            .filter(|root| normalize(root).is_ok_and(|real| &real == root))
            .collect();
        out.dedup();
        Self {
            roots: out,
            file: false,
        }
    }

    /// 파일 하나가 루트다(단일 파일 창의 연결, 이 모듈 머리 주석). `path` 는 확정해 둔 실제 경로다 — [`Self::confirmed`] 처럼
    /// 지금 다른 실제 경로로 풀리면(그 파일을 지우고 같은 이름의 링크를 둠) 루트가 없어 모든 요청을 거절한다.
    pub fn file(path: PathBuf) -> Self {
        Self {
            file: true,
            ..Self::confirmed([path])
        }
    }

    pub fn as_slice(&self) -> &[PathBuf] {
        &self.roots
    }

    /// `path` 를 담은 가장 깊은 루트. 메인 체크아웃 안의 워크트리(`.worktrees/x`)처럼 루트가 겹치면 안쪽 루트가 그 경로의
    /// ignore 기준이다.
    fn deepest(&self, path: &Path) -> Option<&PathBuf> {
        self.roots
            .iter()
            .filter(|root| {
                if self.file {
                    path == root.as_path()
                } else {
                    path.starts_with(root)
                }
            })
            .max_by_key(|root| root.components().count())
    }

    /// 정규화한 실제 경로가 루트 안인가(목록이 링크 항목을 판정할 때 쓴다).
    pub fn contains(&self, real: &Path) -> bool {
        self.deepest(real).is_some()
    }

    pub fn readable(&self, path: &Path) -> Result<Readable, Denied> {
        let real = absolute_normalized(path)?;
        if let Some(root) = self.deepest(&real) {
            return Ok(Readable {
                root: root.clone(),
                real,
            });
        }
        // 거절 이유만 가른다: `..` 없이 글자로는 루트 아래면 링크가 밖으로 데려간 것이다.
        let literal = simplify(path.to_path_buf());
        let climbs = literal.components().any(|c| c == Component::ParentDir);
        if !climbs && self.deepest(&literal).is_some() {
            Err(Denied::LinkOutside(path.to_path_buf()))
        } else {
            Err(Denied::Outside(path.to_path_buf()))
        }
    }

    /// 다른 앱에 파일로 건넬 자리(클립보드). 루트 안에 실제로 있는 파일 · 폴더가 아니면 `None` 이다.
    ///
    /// 링크는 링크 자신의 자리를 준다 — Finder 는 링크를 링크로 복사한다. 다만 가리키는 곳도 루트 안이어야 한다: 메일 · 메신저처럼
    /// 내용을 읽는 앱은 링크를 따라가므로, 클론한 저장소의 링크 하나로 루트 밖 파일이 나가지 않게 한다.
    pub fn handable(&self, path: &Path) -> Option<PathBuf> {
        let real = self.readable(path).ok()?.real;
        let target = fs::metadata(&real).ok()?;
        if !target.is_file() && !target.is_dir() {
            return None;
        }
        if !fs::symlink_metadata(path).ok()?.is_symlink() {
            return Some(real);
        }
        let folder = self.readable(path.parent()?).ok()?.real;
        Some(folder.join(path.file_name()?))
    }
}

/// 쓰기를 받은 루트. 연결 범위가 그 루트에 쓰도록 허락했다는 판정([`crate::Fs::write_roots`])을 지난 것만 이것이 된다 — 쓸 경로를
/// 고르는 판정([`Self::writable`], 파일 조작의 대상 · 원본)이 이 타입에만 있어, 쓰기 RPC 는 연결 범위를 보지 않고는 쓸 경로를 얻지
/// 못한다. 읽기 판정은 [`Roots`] 그대로다(`Deref`).
///
/// 쓰기 범위는 요청이 밝힌 **체크아웃 하나**다(19-v1-plan V1-38, [`Self::checkout`]): 워크트리를 밝혔으면 그 워크트리 안의 프로젝트
/// 루트만(메인 체크아웃은 밖), 밝히지 않았으면 등록 루트에서 그 아래의 연결 워크트리(`.worktrees/x` — 같은 저장소의 것)를 뺀 범위.
/// 판정은 실제 경로(링크를 모두 따른 것)로 한다 — 루트 안의 링크 폴더가 다른 체크아웃을 가리키면 그 아래도 밖이다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteRoots {
    /// 읽기 범위(요청의 프로젝트 · 워크트리의 [`crate::Fs::roots`]) — 복사의 원본처럼 읽기만 하는 판정과 `Deref` 가 쓴다.
    read: Roots,
    /// 쓰기 범위의 루트(요청이 밝힌 체크아웃).
    write: Roots,
    /// 이 저장소의 메인 체크아웃 안에 있는 프로젝트 루트. 있으면 쓰기 루트 아래의 연결 워크트리 중 메인 체크아웃 꼭대기가 이 경로를
    /// 담는 것(같은 저장소의 다른 체크아웃)을 쓰기 범위에서 뺀다. 파일 범위(단일 파일 창)는 없다.
    project_root: Option<PathBuf>,
}

impl WriteRoots {
    /// 연결 범위를 본 쪽만 부른다([`crate::Fs::write_roots`]). 루트 안 전부를 쓴다(파일 범위 · 시험).
    pub(crate) fn granted(roots: Roots) -> Self {
        Self {
            write: roots.clone(),
            read: roots,
            project_root: None,
        }
    }

    /// 한 체크아웃의 쓰기 범위([`crate::Fs::write_roots`]). `read` 는 요청의 읽기 범위, `write` 는 그 체크아웃의 루트(워크트리면 그
    /// 안의 프로젝트 루트만), `project_root` 는 프로젝트의 등록 주 루트 — 쓰기 루트 아래의 같은 저장소 연결 워크트리를 빼는 기준이다.
    pub(crate) fn checkout(read: Roots, write: Roots, project_root: PathBuf) -> Self {
        Self {
            read,
            write,
            project_root: Some(project_root),
        }
    }

    /// 정규화한 실제 경로 `real` 이 쓰기 범위 안인가 — 쓰기 루트 안이고 그 아래의 다른 체크아웃 안이 아니다. 체크아웃 범위면 루트
    /// 아래의 `.git` 마디 아래도 아니다(코드 실행까지 가는 길 — 훅 · `config`, 관리 폴더를 바꾸는 `.git` 파일).
    pub fn may_write(&self, real: &Path) -> Result<(), Denied> {
        let Some(root) = self.write.deepest(real) else {
            return Err(Denied::Outside(real.to_path_buf()));
        };
        if self.project_root.is_some()
            && real
                .strip_prefix(root)
                .is_ok_and(|rel| rel.components().any(|c| is_git_admin(c.as_os_str())))
        {
            return Err(Denied::GitAdmin(real.to_path_buf()));
        }
        match self.other_checkout(root, real) {
            Some(top) => Err(Denied::OtherCheckout(real.to_path_buf(), top)),
            None => Ok(()),
        }
    }

    /// 있는 항목 `at`(정규화한 경로 — 링크 자체이거나 그 실제 대상)을 옮기거나 지워도 되는가: [`Self::may_write`] 에 더해, 체크아웃
    /// 범위면 폴더 아래에 같은 저장소의 연결 워크트리 꼭대기가 없다 — 그 폴더를 옮기거나 지우면 다른 체크아웃이 함께 간다(V1-38 리뷰 B1).
    pub(crate) fn may_change(&self, at: &Path) -> Result<(), Denied> {
        self.may_write(at)?;
        if self.project_root.is_none() || !fs::symlink_metadata(at).is_ok_and(|m| m.is_dir()) {
            return Ok(());
        }
        match self
            .linked_tops()
            .into_iter()
            .find(|top| top != at && top.starts_with(at))
        {
            Some(top) => Err(Denied::OtherCheckout(at.to_path_buf(), top)),
            None => Ok(()),
        }
    }

    /// 프로젝트 루트를 담은 저장소들의 연결 워크트리 꼭대기(실제 경로). 폴더 전체를 걷지 않고 `.git` 폴더를 가진 조상 **전부**의
    /// `.git/worktrees/*/gitdir`(git 이 워크트리마다 적는 되돌림 포인터)에서 얻는다 — 프로젝트 루트가 바깥 저장소 안의 중첩 저장소면
    /// 바깥 저장소의 워크트리도 [`Self::other_checkout`] 처럼 뺀다(V1-38 델타 리뷰 권고 1). 각각을 [`worktree_link`] 의 위조 검사에 다시
    /// 지나게 한다 — 메인 체크아웃이 이 프로젝트 루트를 담는 것만.
    fn linked_tops(&self) -> Vec<PathBuf> {
        let Some(project_root) = self.project_root.as_deref() else {
            return Vec::new();
        };
        project_root
            .ancestors()
            .filter(|d| fs::metadata(d.join(".git")).is_ok_and(|m| m.is_dir()))
            .filter_map(|main| fs::read_dir(main.join(".git").join("worktrees")).ok())
            .flat_map(|admins| admins.flatten())
            .filter_map(|admin| {
                let pointer = fs::read_to_string(admin.path().join("gitdir")).ok()?;
                // 상대 경로면 관리 폴더 기준이다(git 2.48 `worktree.useRelativePaths`).
                let dot_git = admin.path().join(pointer.trim());
                let top = normalize(dot_git.parent()?).ok()?;
                let link = worktree_link(&top)?;
                (link.worktree_top == top && project_root.starts_with(&link.main_top))
                    .then_some(top)
            })
            .collect()
    }

    /// 쓰기 루트 자체(폴더 루트는 파일로 쓰거나 바꾸거나 지울 수 없다). 읽기 루트도 루트다.
    pub(crate) fn is_root(&self, path: &Path) -> bool {
        !self.write.file
            && (self.write.roots.iter().any(|r| r == path)
                || self.read.roots.iter().any(|r| r == path))
    }

    /// `real` 을 담은, `root` 아래(루트 자체는 아님)의 연결 워크트리 꼭대기. `.git` 이 **파일**인 폴더만 본다(git 은 프로세스로 부르지
    /// 않는다 — [`pw_core::config::gitdir::linked_worktree`] 의 위조 검사 그대로). 서브모듈 · 다른 저장소의 워크트리는 빼지 않는다.
    fn other_checkout(&self, root: &Path, real: &Path) -> Option<PathBuf> {
        let project_root = self.project_root.as_deref()?;
        for dir in real.ancestors() {
            if dir == root || !dir.starts_with(root) {
                return None;
            }
            if !fs::metadata(dir.join(".git")).is_ok_and(|m| m.is_file()) {
                continue;
            }
            if let Some(link) = worktree_link(dir)
                && link.worktree_top == dir
                && project_root.starts_with(&link.main_top)
            {
                return Some(link.worktree_top);
            }
        }
        None
    }

    /// 쓸 실제 경로. 심링크면 그 대상이다 — 링크를 rename 으로 덮지 않고 대상 파일을 바꾼다.
    pub fn writable(&self, path: &Path) -> Result<PathBuf, Denied> {
        let real = absolute_normalized(path)?;
        // 폴더 루트 자체는 파일로 쓸 수 없다. 파일 루트는 그것만 쓴다.
        if self.is_root(&real) {
            return Err(Denied::Outside(path.to_path_buf()));
        }
        self.may_write(&real).map_err(|d| with_requested(d, path))?;
        // 정규화는 풀리는 링크를 대상으로 바꾼다 — 그래도 링크로 남았으면 대상이 없거나 고리다.
        if fs::symlink_metadata(&real).is_ok_and(|m| m.file_type().is_symlink()) {
            Err(Denied::UnresolvedLink(path.to_path_buf()))
        } else {
            Ok(real)
        }
    }
}

/// 저장소 관리 폴더의 이름인가 — `.git`(대소문자 무시: 대소문자를 가리지 않는 파일 시스템의 `.GIT` 도 같은 폴더다), Windows 가
/// 끝의 `.` · 공백을 지우는 `.git.`, Windows 의 짧은 이름 `GIT~1`. 웹뷰 적용기의 `insideGit`(apps/desktop/src/lsp/workspace-edit.ts)과
/// 같은 판정이다.
pub(crate) fn is_git_admin(name: &std::ffi::OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.trim_end_matches(['.', ' ']) == ".git"
        || lower
            .strip_prefix("git~")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// 거절 이유의 경로를 요청한 글자로(실제 경로가 아니라 — 사람이 보낸 경로로 알린다).
pub(crate) fn with_requested(d: Denied, requested: &Path) -> Denied {
    match d {
        Denied::OtherCheckout(_, top) => Denied::OtherCheckout(requested.to_path_buf(), top),
        Denied::Outside(_) => Denied::Outside(requested.to_path_buf()),
        Denied::GitAdmin(_) => Denied::GitAdmin(requested.to_path_buf()),
        other => other,
    }
}

impl std::ops::Deref for WriteRoots {
    type Target = Roots;

    fn deref(&self) -> &Roots {
        &self.read
    }
}

/// 판정 뒤에 연 파일이 루트 밖이었다([`Roots::open_inside`]). io 오류 안에 실려 RPC 오류로 바뀐다.
#[derive(Debug)]
pub struct Escaped(pub PathBuf);

impl std::fmt::Display for Escaped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "`{}` was opened outside the project roots (a symlink changed while it was read)",
            self.0.display()
        )
    }
}

impl std::error::Error for Escaped {}

/// 연 것이 일반 파일이 아니다(FIFO · 장치 · 소켓 — [`Roots::open_inside`]). io 오류 안에 실려 RPC 오류로 바뀐다.
#[derive(Debug)]
pub struct NotAFile(pub PathBuf);

impl std::fmt::Display for NotAFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "`{}` is not a regular file", self.0.display())
    }
}

impl std::error::Error for NotAFile {}

impl Roots {
    /// `real`(이미 판정한 경로)을 읽기로 열고, 연 핸들이 일반 파일인지와 그 실제 경로가 루트 안인지 다시 본다. FIFO 에서 막히지
    /// 않게 연다(unix) — 일반 파일의 읽기에는 `O_NONBLOCK` 이 아무 일도 하지 않는다.
    pub fn open_inside(&self, real: &Path) -> io::Result<File> {
        #[cfg(unix)]
        let file = {
            use std::os::unix::fs::OpenOptionsExt as _;
            fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(real)?
        };
        #[cfg(not(unix))]
        let file = File::open(real)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                NotAFile(real.to_path_buf()),
            ));
        }
        if let Some(opened) = crate::handle::path_of(&file) {
            let opened = simplify(opened);
            if !self.contains(&opened) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    Escaped(opened),
                ));
            }
        }
        Ok(file)
    }
}

fn absolute_normalized(path: &Path) -> Result<PathBuf, Denied> {
    normalize(path).map_err(|PathRejected::Relative| Denied::Relative(path.to_path_buf()))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn real_tmp() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let real = simplify(fs::canonicalize(tmp.path()).unwrap());
        (tmp, real)
    }

    #[test]
    fn relative_and_outside_paths_are_denied() {
        let (_tmp, base) = real_tmp();
        fs::create_dir_all(base.join("proj/src")).unwrap();
        fs::write(base.join("secret"), "s").unwrap();
        let roots = WriteRoots::granted(Roots::new([base.join("proj")]));

        assert_eq!(
            roots.readable(Path::new("src/main.rs")),
            Err(Denied::Relative(PathBuf::from("src/main.rs")))
        );
        assert!(matches!(
            roots.readable(&base.join("secret")),
            Err(Denied::Outside(_))
        ));
        // `..` 로 루트를 빠져나가면 글자로는 루트 아래에서 시작해도 거절한다.
        let escape = base.join("proj/src/../../secret");
        assert!(matches!(roots.readable(&escape), Err(Denied::Outside(_))));
        assert!(matches!(roots.writable(&escape), Err(Denied::Outside(_))));
        // 이름이 루트로 시작할 뿐인 형제 폴더(`proj-other`)는 루트 안이 아니다(구성 요소 단위 비교).
        fs::create_dir_all(base.join("proj-other")).unwrap();
        assert!(matches!(
            roots.readable(&base.join("proj-other/a")),
            Err(Denied::Outside(_))
        ));
        // 루트 안에서 오르내리는 `..` 는 정규화돼 받는다.
        let inside = roots.readable(&base.join("proj/src/../src/a.rs")).unwrap();
        assert_eq!(inside.real, base.join("proj/src/a.rs"));
        assert_eq!(inside.root, base.join("proj"));
        // 루트 자체는 파일로 쓸 수 없다.
        assert!(matches!(
            roots.writable(&base.join("proj")),
            Err(Denied::Outside(_))
        ));
    }

    #[test]
    fn only_what_is_on_disk_inside_the_roots_is_handed_out() {
        let (_tmp, base) = real_tmp();
        fs::create_dir_all(base.join("proj/src")).unwrap();
        fs::write(base.join("proj/src/a.rs"), "a").unwrap();
        fs::write(base.join("secret"), "s").unwrap();
        let roots = Roots::new([base.join("proj")]);

        let file = base.join("proj/src/a.rs");
        assert_eq!(roots.handable(&file), Some(file));
        assert_eq!(
            roots.handable(&base.join("proj/src")),
            Some(base.join("proj/src"))
        );
        assert_eq!(roots.handable(&base.join("proj")), Some(base.join("proj")));
        assert_eq!(roots.handable(&base.join("proj/src/gone.rs")), None);
        assert_eq!(roots.handable(&base.join("secret")), None);
        assert_eq!(roots.handable(&base.join("proj/src/../../secret")), None);
        assert_eq!(roots.handable(Path::new("src/a.rs")), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_handed_out_as_itself_and_only_when_its_target_is_inside() {
        use std::os::unix::fs::symlink;
        let (_tmp, base) = real_tmp();
        fs::create_dir_all(base.join("proj/src")).unwrap();
        fs::create_dir_all(base.join("out")).unwrap();
        fs::write(base.join("proj/src/a.rs"), "a").unwrap();
        fs::write(base.join("out/secret"), "s").unwrap();
        symlink("src/a.rs", base.join("proj/inside")).unwrap();
        symlink("src", base.join("proj/folder")).unwrap();
        symlink("../out/secret", base.join("proj/outside")).unwrap();
        symlink("../out", base.join("proj/way-out")).unwrap();
        symlink("nowhere", base.join("proj/broken")).unwrap();
        // 루트 밖의 링크가 루트 안을 가리켜도 그 링크의 자리는 루트 밖이다.
        symlink(base.join("proj/src/a.rs"), base.join("out/back")).unwrap();
        let roots = Roots::new([base.join("proj")]);

        assert_eq!(
            roots.handable(&base.join("proj/inside")),
            Some(base.join("proj/inside"))
        );
        // 링크 폴더를 지나온 파일은 실제 자리로 준다.
        assert_eq!(
            roots.handable(&base.join("proj/folder/a.rs")),
            Some(base.join("proj/src/a.rs"))
        );
        for path in [
            "proj/outside",
            "proj/way-out/secret",
            "proj/broken",
            "out/back",
        ] {
            assert_eq!(roots.handable(&base.join(path)), None, "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_followed_only_when_the_real_target_is_inside() {
        let (_tmp, base) = real_tmp();
        let proj = base.join("proj");
        fs::create_dir_all(proj.join("node_modules/.pnpm/pkg@1/node_modules/pkg")).unwrap();
        fs::create_dir_all(base.join("store/pkg")).unwrap();
        fs::write(base.join("secret.txt"), "s").unwrap();
        // pnpm 기본 구성: 링크가 루트 안(`.pnpm`)을 가리킨다 — 따라 읽는다.
        std::os::unix::fs::symlink(
            proj.join("node_modules/.pnpm/pkg@1/node_modules/pkg"),
            proj.join("node_modules/pkg"),
        )
        .unwrap();
        // 루트 밖을 가리키는 링크(전역 저장소) · 부모를 가리키는 링크 — 따르지 않는다.
        std::os::unix::fs::symlink(base.join("store/pkg"), proj.join("node_modules/global"))
            .unwrap();
        std::os::unix::fs::symlink("..", proj.join("up")).unwrap();
        let roots = WriteRoots::granted(Roots::new([proj.clone()]));

        let inside = roots
            .readable(&proj.join("node_modules/pkg/index.js"))
            .unwrap();
        assert_eq!(
            inside.real,
            proj.join("node_modules/.pnpm/pkg@1/node_modules/pkg/index.js")
        );
        for denied in [
            proj.join("node_modules/global/index.js"),
            proj.join("node_modules/global"),
            proj.join("up"),
            proj.join("up/secret.txt"),
        ] {
            assert_eq!(
                roots.readable(&denied),
                Err(Denied::LinkOutside(denied.clone()))
            );
            assert!(matches!(roots.writable(&denied), Err(Denied::Outside(_))));
        }
        // 링크 대상의 부모로 오르는 `..` 도 실제 경로로 판정한다.
        assert!(roots.readable(&proj.join("up/proj/../secret.txt")).is_err());

        // 루트 안을 가리키는 링크로 쓰면 대상 파일이 쓰기 경로다.
        fs::write(proj.join("real.txt"), "r").unwrap();
        std::os::unix::fs::symlink(proj.join("real.txt"), proj.join("link.txt")).unwrap();
        assert_eq!(
            roots.writable(&proj.join("link.txt")).unwrap(),
            proj.join("real.txt")
        );
    }

    /// 판정과 open 사이에 경로가 루트 밖 링크로 바뀌면(읽기 TOCTOU) 연 핸들의 실제 경로로 다시 판정해 버린다. 핸들 경로를
    /// 얻는 플랫폼(macOS · Linux)에서 본다.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn a_path_swapped_to_an_outside_link_after_the_check_is_not_read() {
        let (_tmp, base) = real_tmp();
        let proj = base.join("proj");
        fs::create_dir_all(&proj).unwrap();
        fs::write(base.join("secret.txt"), "secret").unwrap();
        let path = proj.join("a.txt");
        fs::write(&path, "inside").unwrap();
        let roots = Roots::new([proj.clone()]);
        let checked = roots.readable(&path).unwrap();
        assert_eq!(
            crate::handle::path_of(&roots.open_inside(&checked.real).unwrap()),
            Some(path.clone())
        );

        // 판정은 끝났다. 그 사이 다른 프로세스가 같은 이름을 루트 밖 링크로 바꾼다.
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(base.join("secret.txt"), &path).unwrap();
        let err = roots.open_inside(&checked.real).unwrap_err();
        let escaped = err
            .get_ref()
            .and_then(|e| e.downcast_ref::<Escaped>())
            .expect("escaped");
        assert_eq!(escaped.0, base.join("secret.txt"));
    }

    #[test]
    fn nested_roots_pick_the_deepest() {
        let (_tmp, base) = real_tmp();
        fs::create_dir_all(base.join("main/.worktrees/wt/src")).unwrap();
        let roots = Roots::new([base.join("main"), base.join("main/.worktrees/wt")]);
        let read = roots
            .readable(&base.join("main/.worktrees/wt/src"))
            .unwrap();
        assert_eq!(read.root, base.join("main/.worktrees/wt"));
    }
}
