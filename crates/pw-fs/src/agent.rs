//! 에이전트에게 파일 내용을 내보내도 되는가(19-v1-plan V1-24 리뷰 F1 — 코디네이터 판정 2026-12-03).
//!
//! **에이전트에게 파일 내용(줄 · 미리보기 · 일치한 글)을 내보내는 자리는 모두 [`hidden`] 이나 [`AgentFiles::hidden`] 을 부른다.**
//! 판정이 여러 벌이면 한쪽만 고쳐져 조용히 갈라진다. 지금 부르는 자리: `pw_lsp::code_tools`(`goto_definition` ·
//! `find_references` 의 줄 미리보기), `pw_git::tools::diff`(`git_diff` 의 패치 — V1-34). 원격 체크아웃에서도 툴은 그 머신의 Host 에서 돌므로 그 머신의 파일 · ignore 규칙으로
//! 판정한다.
//!
//! 숨기는 것(위에서부터 먼저 걸린 까닭):
//! 1. **루트 밖** — 링크를 따르고 정규화한 실제 경로가 루트 아래가 아니다. 없는 파일은 가장 가까운 있는 조상을 풀어 나머지
//!    조각을 붙인 경로로 본다(`git_diff` 의 지운 파일 · 커밋에만 있는 파일 — V1-34). 나머지에 `.` · `..` 가 있거나 조상을 풀 수
//!    없으면 숨긴다(fail-closed). 없는 파일에도 2 · 3 은 그대로 돈다.
//! 2. **무시됨** — 검색 · 목록 · 감시와 같은 ignore 판정(`crate::ignore_rules` — `.ignore` · `.gitignore` · `info/exclude` ·
//!    전역 gitignore). 무시된 폴더 아래의 파일도 숨긴다.
//! 3. **비밀 파일 이름** — [`SECRET_FILE_NAMES`] · [`SECRET_FILE_PREFIXES`] · [`SECRET_FILE_SUFFIXES`] 의 꼴(파일 이름만 본다, 대소문자
//!    무시). 예외는 [`SECRET_FILE_EXCEPTIONS`]. 경로 조각을 `pw_core::secret` 의 단어로 쪼개 보지 않는다(오탐이 크다 — 판정).
//!    목록은 `docs/design/05-mcp.md` 「코드 인텔리전스」 가 이 파일을 가리킨다.
//!
//! **링크**(V1-34 리뷰 F1): 위 셋을 **경로 이름 그대로**(부모 폴더만 풀고 마지막 조각은 따르지 않은 경로)와, 마지막 조각이 링크면
//! **그 대상**에 둘 다 매기고 하나라도 걸리면 숨긴다. git 의 패치는 git 경로의 blob 이라 링크 대상의 이름 · ignore 로만 보면
//! `.env -> plain.txt` 의 옛 `.env` 내용이 나간다. LSP 미리보기는 링크를 따라 읽으므로 대상도 본다. 남는 한계: **조상 폴더**가
//! 링크면(`secrets -> public`) 그 폴더는 따른 쪽(`public`)으로만 판정한다.

use std::path::{Path, PathBuf};

use crate::ignore_rules::IgnoreRules;
use crate::scope::Roots;

/// 이름이 통째로 이것이면 비밀 파일(소문자로 견준다).
pub const SECRET_FILE_NAMES: &[&str] = &[
    ".env",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".pgpass",
    "credentials",
    "credentials.json",
];

/// 이름이 이것으로 시작하면 비밀 파일(`.env.local` · `id_rsa` · `id_rsa_work` 등).
pub const SECRET_FILE_PREFIXES: &[&str] = &[".env.", "id_rsa", "id_ecdsa", "id_ed25519"];

/// 이름이 이것으로 끝나면 비밀 파일.
pub const SECRET_FILE_SUFFIXES: &[&str] = &[".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];

/// 위의 꼴에 맞아도 비밀 파일이 아닌 것 — 통째 이름(`.env.example` 등)과 끝(`.pub` — 공개 키).
pub const SECRET_FILE_EXCEPTIONS: &[&str] = &[".env.example", ".env.sample", ".env.template"];
const PUBLIC_KEY_SUFFIX: &str = ".pub";

/// 숨기는 까닭.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HiddenReason {
    /// 루트 밖이거나 실제 경로를 풀 수 없다.
    OutsideRoot,
    /// ignore 규칙이 무시한다.
    Ignored,
    /// 비밀 파일 이름이다.
    SecretName,
}

/// 파일 이름이 비밀 파일 꼴인가(머리 주석 3).
pub fn is_secret_file_name(name: &str) -> bool {
    let name = name.to_lowercase();
    if SECRET_FILE_EXCEPTIONS.contains(&name.as_str()) {
        return false;
    }
    if SECRET_FILE_NAMES.contains(&name.as_str())
        || SECRET_FILE_SUFFIXES.iter().any(|s| name.ends_with(s))
    {
        return true;
    }
    // `.pub` 예외는 SSH 키(`id_*`)에만 — 공개 키다.
    SECRET_FILE_PREFIXES.iter().any(|p| name.starts_with(p))
        && !(name.starts_with("id_") && name.ends_with(PUBLIC_KEY_SUFFIX))
}

/// 루트 하나에 대해 여러 파일을 판정한다(ignore 규칙을 폴더마다 한 번 읽는다). 디스크를 읽으니 막히는 자리에서 부른다.
pub struct AgentFiles {
    root: Option<PathBuf>,
    rules: IgnoreRules,
}

impl AgentFiles {
    /// `root` 는 프로젝트(워크트리면 그 안의 프로젝트) 루트, `git_diff` 는 git 작업 트리 꼭대기. 실제 경로로 푼다 — 풀 수 없으면
    /// (없는 폴더도) 모든 파일을 숨긴다.
    pub fn new(root: &Path) -> Self {
        // 루트는 있어야 한다 — 없는 파일처럼 조상으로 풀지 않는다.
        let root = std::fs::canonicalize(root)
            .ok()
            .map(pw_core::registry::path::simplify);
        let rules = IgnoreRules::new(Roots::new(root.clone()));
        Self { root, rules }
    }

    /// `path` 의 내용을 에이전트에게 내보내면 안 되는 까닭. 내보내도 되면 `None`.
    ///
    /// 경로 이름 그대로(마지막 조각을 따르지 않은 것 — 머리 주석 「링크」)와, 마지막 조각이 링크면 그 대상을 둘 다 보고 하나라도
    /// 걸리면 숨긴다. 이름 쪽 까닭이 먼저다.
    pub fn hidden(&self, path: &Path) -> Option<HiddenReason> {
        let (Some(root), Some(entry), Some(target)) = (&self.root, entry(path), real(path)) else {
            return Some(HiddenReason::OutsideRoot);
        };
        self.judge(root, &entry).or_else(|| {
            if target == entry {
                None
            } else {
                self.judge(root, &target)
            }
        })
    }

    /// 푼 경로 하나의 판정(루트 밖 · 무시됨 · 비밀 이름 차례).
    fn judge(&self, root: &Path, path: &Path) -> Option<HiddenReason> {
        let Ok(rel) = path.strip_prefix(root) else {
            return Some(HiddenReason::OutsideRoot);
        };
        // 루트 아래 폴더부터 차례로 — 무시된 폴더 아래는 그 안의 규칙과 상관없이 무시된다(걷기가 그 폴더에 들어가지 않는 것과 같다).
        let mut at = root.to_path_buf();
        let parts: Vec<_> = rel.components().collect();
        for (n, part) in parts.iter().enumerate() {
            at.push(part);
            let is_dir = n + 1 < parts.len() || at.is_dir();
            if self.rules.ignored(&at, is_dir) {
                return Some(HiddenReason::Ignored);
            }
        }
        let name = path.file_name()?.to_string_lossy();
        is_secret_file_name(&name).then_some(HiddenReason::SecretName)
    }
}

/// [`AgentFiles::hidden`] 한 번.
pub fn hidden(root: &Path, path: &Path) -> Option<HiddenReason> {
    AgentFiles::new(root).hidden(path)
}

/// 경로 이름 그대로의 실제 경로 — 부모 폴더만 [`real`] 로 풀고 마지막 조각(파일 이름)은 따르지 않고 붙인다(`lstat` 의 뜻). 마지막
/// 조각이 보통 이름이 아니면(`..` 등) 풀지 않는다.
fn entry(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?;
    let parent = path.parent()?;
    let mut entry = real(if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    })?;
    entry.push(name);
    Some(entry)
}

/// 실제 경로. 없는 파일(git diff 의 지운 파일 · 커밋에만 있는 파일 등)이면 가장 가까운 있는 조상을 풀고 나머지 조각을 붙인다 —
/// 나머지에 `.` · `..` · 루트 같은 보통 이름이 아닌 조각이 있으면 풀지 않는다(숨김).
fn real(path: &Path) -> Option<PathBuf> {
    let mut rest = Vec::new();
    let mut at = path;
    let base = loop {
        if let Ok(base) = std::fs::canonicalize(at) {
            break base;
        }
        let mut parts = at.components();
        match parts.next_back()? {
            std::path::Component::Normal(name) => rest.push(name),
            _ => return None,
        }
        at = parts.as_path();
        if at.as_os_str().is_empty() {
            return None;
        }
    };
    let mut real = base;
    real.extend(rest.iter().rev());
    Some(pw_core::registry::path::simplify(real))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn secret_file_names_and_their_exceptions() {
        for secret in [
            ".env",
            ".ENV",
            ".env.local",
            ".env.production",
            "server.pem",
            "tls.key",
            "cert.p12",
            "cert.pfx",
            "id_rsa",
            "id_rsa_work",
            "id_ecdsa",
            "id_ed25519",
            "id_ed25519_sk",
            ".npmrc",
            ".pypirc",
            ".netrc",
            ".pgpass",
            "credentials",
            "credentials.json",
            "release.keystore",
            "debug.jks",
        ] {
            assert!(is_secret_file_name(secret), "{secret}");
        }
        for plain in [
            ".env.example",
            ".env.sample",
            ".env.template",
            "id_rsa.pub",
            "id_ed25519.pub",
            "keymap.rs",
            "env.rs",
            "my.env",
            "secret_handler.rs",
            "token.ts",
            "credentials.rs",
            "monkey.txt",
        ] {
            assert!(!is_secret_file_name(plain), "{plain}");
        }
    }

    #[test]
    fn outside_ignored_and_secret_files_are_hidden() {
        let tmp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(tmp.path()).unwrap();
        let root = base.join("p");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("target/debug")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".gitignore"), "target/\n*.log\ndist/\n").unwrap();
        for f in [
            "src/lib.rs",
            "target/debug/out.rs",
            "x.log",
            ".env",
            ".env.example",
        ] {
            fs::write(root.join(f), "x").unwrap();
        }
        fs::write(base.join("elsewhere.rs"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("elsewhere.rs"), root.join("src/link.rs")).unwrap();

        let files = AgentFiles::new(&root);
        assert_eq!(files.hidden(&root.join("src/lib.rs")), None);
        assert_eq!(files.hidden(&root.join(".env.example")), None);
        assert_eq!(
            files.hidden(&root.join(".env")),
            Some(HiddenReason::SecretName)
        );
        assert_eq!(
            files.hidden(&root.join("target/debug/out.rs")),
            Some(HiddenReason::Ignored)
        );
        assert_eq!(
            files.hidden(&root.join("x.log")),
            Some(HiddenReason::Ignored)
        );
        assert_eq!(
            files.hidden(&base.join("elsewhere.rs")),
            Some(HiddenReason::OutsideRoot)
        );
        // 없는 파일은 있는 조상으로 풀어 판정한다 — 보통 파일은 보이고, 비밀 이름 · 무시 규칙은 그대로 걸린다.
        assert_eq!(files.hidden(&root.join("src/none.rs")), None);
        assert_eq!(files.hidden(&root.join("gone/deep/a.rs")), None);
        assert_eq!(
            files.hidden(&root.join("gone/.env")),
            Some(HiddenReason::SecretName)
        );
        assert_eq!(
            files.hidden(&root.join("gone.log")),
            Some(HiddenReason::Ignored)
        );
        assert_eq!(
            files.hidden(&root.join("target/new/x.rs")),
            Some(HiddenReason::Ignored)
        );
        // 없는 폴더 안의 없는 파일 — 폴더 전용 패턴(`dist/`)은 중간 조각을 폴더로 보아야 걸린다(리뷰 F2).
        assert_eq!(
            files.hidden(&root.join("dist/app.js")),
            Some(HiddenReason::Ignored)
        );
        assert_eq!(
            files.hidden(&root.join("gone/../../elsewhere.rs")),
            Some(HiddenReason::OutsideRoot)
        );
        assert_eq!(
            files.hidden(&base.join("gone/x.rs")),
            Some(HiddenReason::OutsideRoot)
        );
        assert_eq!(
            AgentFiles::new(&base.join("no-root")).hidden(&base.join("no-root/x.rs")),
            Some(HiddenReason::OutsideRoot)
        );
        #[cfg(unix)]
        assert_eq!(
            files.hidden(&root.join("src/link.rs")),
            Some(HiddenReason::OutsideRoot)
        );
        assert_eq!(
            hidden(&root, &root.join(".env")),
            Some(HiddenReason::SecretName)
        );
    }

    /// 링크: 경로 이름 그대로와 링크 대상을 둘 다 판정한다(V1-34 리뷰 F1).
    #[cfg(unix)]
    #[test]
    fn a_link_is_hidden_by_its_own_name_or_its_target() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".gitignore"), "*.log\n").unwrap();
        fs::write(root.join("plain.txt"), "x").unwrap();
        fs::write(root.join("server.key"), "x").unwrap();
        symlink("plain.txt", root.join(".env")).unwrap();
        symlink("plain.txt", root.join("build.log")).unwrap();
        symlink("server.key", root.join("innocent.txt")).unwrap();
        symlink("plain.txt", root.join("ok.txt")).unwrap();
        symlink("nowhere", root.join("broken.key")).unwrap();

        let files = AgentFiles::new(&root);
        assert_eq!(
            files.hidden(&root.join(".env")),
            Some(HiddenReason::SecretName)
        );
        assert_eq!(
            files.hidden(&root.join("build.log")),
            Some(HiddenReason::Ignored)
        );
        assert_eq!(
            files.hidden(&root.join("innocent.txt")),
            Some(HiddenReason::SecretName)
        );
        assert_eq!(
            files.hidden(&root.join("broken.key")),
            Some(HiddenReason::SecretName)
        );
        assert_eq!(files.hidden(&root.join("ok.txt")), None);
        assert_eq!(files.hidden(&root.join("plain.txt")), None);
    }
}
