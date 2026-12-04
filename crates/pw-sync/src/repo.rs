//! 동기화 저장소 `$DATA/sync/repo/`(19-v1-plan V1-29). 시스템 git 으로만 다룬다 — 실행 규칙(실행 파일 · 환경 · 프로세스 그룹째
//! 취소)은 `pw_git::cli` 의 것을 그대로 쓰고, 명령마다 시한을 건다([`LOCAL_TIMEOUT`] · [`NETWORK_TIMEOUT`]).
//!
//! - **맨 저장소다**(작업 트리 없음). 받은 내용을 체크아웃하지 않는다 — 저장소의 경로가 디스크의 경로가 되는 길이 없다. 파일은
//!   `ls-tree` 로 목록을, `cat-file --batch` 로 내용을 읽고, 보낼 트리는 `hash-object` · `mktree` 로 만든다.
//! - 원격은 `origin` 하나이고 브랜치는 [`BRANCH`] 하나다. 받기는 `refs/heads/*` 를 `refs/remotes/origin/*` 로(빈 저장소도 실패하지
//!   않는다), 보내기는 빨리 감기만(`--force` 없음) — 그 사이 다른 기기가 보냈으면 거절되고 다음 동기화가 다시 합친다.
//! - 인증은 SSH 에이전트 · 자격 증명 도우미가 맡는다. 앱은 비밀을 두지 않고 묻지도 않는다(터미널 프롬프트가 꺼져 있다 — 물어야
//!   하면 실패한다). 주소에 암호를 넣은 것은 받지 않는다([`check_url`]).
//! - 커밋의 작성자는 앱이다([`AUTHOR`]) — 사람의 git 신원이 없는 기기에서도 커밋이 된다.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pw_git::cli::{Access, GitCommand, Output};
use pw_runtime::RuntimeEnv;
use tokio_util::sync::CancellationToken;

/// 동기화 브랜치.
pub const BRANCH: &str = "main";
/// 받아 온 원격 브랜치.
pub const REMOTE_REF: &str = "refs/remotes/origin/main";
/// 로컬 명령(저장소 안 읽기 · 쓰기)의 시한.
pub const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
/// 원격에 닿는 명령(받기 · 보내기)의 시한.
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// 커밋 작성자 · 커미터.
pub const AUTHOR: (&str, &str) = ("Pitwall settings sync", "settings-sync@pitwall.invalid");
/// 커밋 메시지.
pub const COMMIT_MESSAGE: &str = "Sync Pitwall settings";

/// git 실행 파일과 기준 환경을 어디서 얻는가.
#[derive(Clone)]
pub enum GitSource {
    /// Host 의 git(`[git] path` · 로그인 셸 PATH · 버전 판정 — `pw_git::Git::host_program`).
    Host(Arc<pw_git::Git>),
    /// 정해 준 실행 파일과 환경(시험 — 사람의 홈 · git 설정과 떨어진 환경).
    Fixed { program: PathBuf, env: RuntimeEnv },
}

/// git 을 부를 수 없었거나 git 이 실패했다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GitError {
    /// 실행 파일 · 버전 · 띄우기 문제.
    Unavailable(String),
    /// 시한을 넘겼다.
    TimedOut {
        what: String,
    },
    Cancelled,
    /// git 이 0 이 아닌 코드로 끝났다. `stderr` 는 원문이다.
    Failed {
        what: String,
        stderr: String,
    },
}

impl std::fmt::Display for GitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(e) => write!(f, "git is not available: {e}"),
            Self::TimedOut { what } => write!(f, "`git {what}` did not finish in time"),
            Self::Cancelled => f.write_str("cancelled"),
            Self::Failed { what, stderr } => write!(f, "`git {what}` failed: {}", stderr.trim()),
        }
    }
}

/// 저장소의 파일 하나(`ls-tree` 의 한 줄).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeEntry {
    /// 8진 모드(`100644`).
    pub mode: String,
    /// 객체 종류(`blob` · `tree` · `commit`).
    pub kind: String,
    pub id: String,
    /// 크기(바이트). blob 이 아니면 `None`.
    pub size: Option<u64>,
    /// 저장소 기준 경로. UTF-8 이 아니면 바이트를 잃지 않게 그대로 둔 판정용 글(`\u{FFFD}` 가 든다).
    pub path: String,
    /// 경로가 UTF-8 이었나.
    pub utf8: bool,
}

/// 동기화 저장소 하나.
pub struct Repo {
    dir: PathBuf,
    git: GitSource,
    cancel: CancellationToken,
}

impl Repo {
    pub fn new(dir: PathBuf, git: GitSource, cancel: CancellationToken) -> Self {
        Self { dir, git, cancel }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    async fn base(&self, access: Access) -> Result<(PathBuf, RuntimeEnv), GitError> {
        match &self.git {
            GitSource::Host(git) => git
                .host_program(access)
                .await
                .map_err(|e| GitError::Unavailable(format!("{e:?}"))),
            GitSource::Fixed { program, env } => Ok((program.clone(), env.clone())),
        }
    }

    async fn command(&self, cwd: &Path, access: Access) -> Result<GitCommand, GitError> {
        let (program, env) = self.base(access).await?;
        Ok(GitCommand::outside_project(
            program,
            cwd.to_path_buf(),
            &env,
            access,
        ))
    }

    /// 명령을 시한 안에 돌린다. 부른 쪽의 취소는 [`GitError::Cancelled`], 시한은 [`GitError::TimedOut`].
    async fn exec(
        &self,
        command: GitCommand,
        what: &str,
        timeout: Duration,
    ) -> Result<Output, GitError> {
        let limit = self.cancel.child_token();
        let timer = {
            let limit = limit.clone();
            tokio::spawn(async move {
                tokio::time::sleep(timeout).await;
                limit.cancel();
            })
        };
        let result = command.output(&limit).await;
        timer.abort();
        match result {
            Ok(out) => Ok(out),
            Err(pw_git::cli::RunError::Spawn(e)) => Err(GitError::Unavailable(e)),
            Err(pw_git::cli::RunError::Cancelled) if self.cancel.is_cancelled() => {
                Err(GitError::Cancelled)
            }
            Err(pw_git::cli::RunError::Cancelled) => Err(GitError::TimedOut {
                what: what.to_owned(),
            }),
        }
    }

    /// `args` 를 돌려 끝난 출력. 실패(0 이 아닌 코드)도 출력으로 돌려준다.
    async fn raw(
        &self,
        cwd: &Path,
        access: Access,
        args: &[&str],
        stdin: Option<Vec<u8>>,
        timeout: Duration,
    ) -> Result<Output, GitError> {
        let mut command = self.command(cwd, access).await?.args(args);
        if let Some(stdin) = stdin {
            command = command.stdin(stdin);
        }
        self.exec(command, args.first().copied().unwrap_or_default(), timeout)
            .await
    }

    /// 성공해야 하는 명령의 stdout.
    async fn run(
        &self,
        access: Access,
        args: &[&str],
        stdin: Option<Vec<u8>>,
        timeout: Duration,
    ) -> Result<Vec<u8>, GitError> {
        let out = self.raw(&self.dir, access, args, stdin, timeout).await?;
        if out.status.success() {
            Ok(out.stdout)
        } else {
            Err(GitError::Failed {
                what: args.first().copied().unwrap_or_default().to_owned(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            })
        }
    }

    async fn run_text(&self, access: Access, args: &[&str]) -> Result<String, GitError> {
        let out = self.run(access, args, None, LOCAL_TIMEOUT).await?;
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }

    /// 저장소가 없으면 맨 저장소로 만들고, 원격 주소를 `url` 로 맞춘다.
    pub async fn prepare(&self, url: &str) -> Result<(), GitError> {
        if !self.dir.join("HEAD").is_file() {
            std::fs::create_dir_all(&self.dir).map_err(|e| {
                GitError::Unavailable(format!("cannot create {}: {e}", self.dir.display()))
            })?;
            let parent = self.dir.parent().unwrap_or(&self.dir).to_path_buf();
            let dir = self.dir.as_os_str().to_owned();
            let mut command = self.command(&parent, Access::Write).await?;
            command = command.args([
                OsString::from("init"),
                "--bare".into(),
                "--quiet".into(),
                format!("--initial-branch={BRANCH}").into(),
                "--".into(),
                dir,
            ]);
            let out = self.exec(command, "init", LOCAL_TIMEOUT).await?;
            if !out.status.success() {
                return Err(GitError::Failed {
                    what: "init".to_owned(),
                    stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
                });
            }
        }
        let current = self
            .raw(
                &self.dir,
                Access::Read,
                &["config", "--get", "remote.origin.url"],
                None,
                LOCAL_TIMEOUT,
            )
            .await?;
        if String::from_utf8_lossy(&current.stdout).trim_end() != url {
            self.run(
                Access::Write,
                &["config", "remote.origin.url", url],
                None,
                LOCAL_TIMEOUT,
            )
            .await?;
        }
        Ok(())
    }

    /// 원격의 브랜치를 받는다.
    pub async fn fetch(&self) -> Result<(), GitError> {
        self.run(
            Access::Write,
            &[
                "fetch",
                "--no-tags",
                "--prune",
                "--no-recurse-submodules",
                "origin",
                "+refs/heads/*:refs/remotes/origin/*",
            ],
            None,
            NETWORK_TIMEOUT,
        )
        .await
        .map(drop)
    }

    /// 저장소 객체의 디스크 크기(바이트, `count-objects -v` 의 `size` + `size-pack`).
    pub async fn object_bytes(&self) -> Result<u64, GitError> {
        let text = self
            .run_text(Access::Read, &["count-objects", "-v"])
            .await?;
        let mut kib = 0u64;
        for line in text.lines() {
            if let Some(v) = line
                .strip_prefix("size: ")
                .or_else(|| line.strip_prefix("size-pack: "))
            {
                kib = kib.saturating_add(v.trim().parse::<u64>().unwrap_or(u64::MAX));
            }
        }
        Ok(kib.saturating_mul(1024))
    }

    /// 커밋 하나로 풀리는 이름(`rev^{commit}`)의 해시. 없으면 `None`.
    pub async fn commit_of(&self, rev: &str) -> Result<Option<String>, GitError> {
        let spec = format!("{rev}^{{commit}}");
        let out = self
            .raw(
                &self.dir,
                Access::Read,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "--end-of-options",
                    &spec,
                ],
                None,
                LOCAL_TIMEOUT,
            )
            .await?;
        let id = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        Ok((out.status.success() && !id.is_empty()).then_some(id))
    }

    /// 커밋의 트리 해시.
    pub async fn tree_of(&self, commit: &str) -> Result<String, GitError> {
        self.run_text(
            Access::Read,
            &[
                "rev-parse",
                "--verify",
                "--end-of-options",
                &format!("{commit}^{{tree}}"),
            ],
        )
        .await
    }

    /// 커밋의 파일 전부(재귀, 트리 줄은 없다).
    pub async fn list(&self, commit: &str) -> Result<Vec<TreeEntry>, GitError> {
        let out = self
            .run(
                Access::Read,
                &["ls-tree", "-r", "-z", "--long", "--full-tree", commit],
                None,
                LOCAL_TIMEOUT,
            )
            .await?;
        Ok(parse_ls_tree(&out))
    }

    /// blob 들의 내용. 순서는 `ids` 와 같다.
    pub async fn blobs(&self, ids: &[String]) -> Result<Vec<Vec<u8>>, GitError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let input: Vec<u8> = ids
            .iter()
            .flat_map(|id| format!("{id}\n").into_bytes())
            .collect();
        let out = self
            .run(
                Access::Read,
                &["cat-file", "--batch"],
                Some(input),
                LOCAL_TIMEOUT,
            )
            .await?;
        parse_batch(&out, ids.len()).ok_or_else(|| GitError::Failed {
            what: "cat-file".to_owned(),
            stderr: "unexpected `cat-file --batch` output".to_owned(),
        })
    }

    /// 내용을 blob 으로 써서 그 해시.
    pub async fn write_blob(&self, content: &str) -> Result<String, GitError> {
        let out = self
            .run(
                Access::Write,
                &["hash-object", "-w", "--stdin"],
                Some(content.as_bytes().to_vec()),
                LOCAL_TIMEOUT,
            )
            .await?;
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }

    /// 한 단계 트리. `entries` 는 (모드, 종류, 해시, 이름).
    pub async fn write_tree(
        &self,
        entries: &[(String, String, String, String)],
    ) -> Result<String, GitError> {
        let mut input = Vec::new();
        for (mode, kind, id, name) in entries {
            input.extend_from_slice(format!("{mode} {kind} {id}\t{name}").as_bytes());
            input.push(0);
        }
        let out = self
            .run(Access::Write, &["mktree", "-z"], Some(input), LOCAL_TIMEOUT)
            .await?;
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }

    /// 트리로 커밋을 만든다(부모가 있으면 그 위). 작성자 · 커미터는 [`AUTHOR`].
    pub async fn commit(&self, tree: &str, parent: Option<&str>) -> Result<String, GitError> {
        let mut args = vec!["commit-tree", tree];
        if let Some(parent) = parent {
            args.extend(["-p", parent]);
        }
        args.extend(["-m", COMMIT_MESSAGE]);
        let (program, mut env) = self.base(Access::Write).await?;
        for (name, value) in [
            ("GIT_AUTHOR_NAME", AUTHOR.0),
            ("GIT_AUTHOR_EMAIL", AUTHOR.1),
            ("GIT_COMMITTER_NAME", AUTHOR.0),
            ("GIT_COMMITTER_EMAIL", AUTHOR.1),
        ] {
            env.vars.insert(name.into(), value.into());
        }
        let command =
            GitCommand::outside_project(program, self.dir.clone(), &env, Access::Write).args(&args);
        let out = self.exec(command, "commit-tree", LOCAL_TIMEOUT).await?;
        if !out.status.success() {
            return Err(GitError::Failed {
                what: "commit-tree".to_owned(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }

    /// 커밋을 원격 [`BRANCH`] 로 빨리 감기로 보낸다. 거절(그 사이 다른 기기가 보냈다)이면 `Ok(false)`.
    pub async fn push(&self, commit: &str) -> Result<bool, GitError> {
        let refspec = format!("{commit}:refs/heads/{BRANCH}");
        let out = self
            .raw(
                &self.dir,
                Access::Write,
                &["push", "--porcelain", "--no-verify", "origin", &refspec],
                None,
                NETWORK_TIMEOUT,
            )
            .await?;
        if out.status.success() {
            return Ok(true);
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        // `--porcelain` 의 거절 줄: `!\t<from>:<to>\t[rejected] (fetch first)` · `(non-fast-forward)`.
        if stdout
            .lines()
            .any(|l| l.starts_with('!') && l.contains("[rejected]"))
        {
            return Ok(false);
        }
        Err(GitError::Failed {
            what: "push".to_owned(),
            stderr: format!("{}{}", String::from_utf8_lossy(&out.stderr), stdout),
        })
    }
}

/// `ls-tree -r -z --long` 출력: `<mode> SP <type> SP <id> SP+ <size>\t<path>\0`.
fn parse_ls_tree(out: &[u8]) -> Vec<TreeEntry> {
    let body = out.strip_suffix(b"\0").unwrap_or(out);
    if body.is_empty() {
        return Vec::new();
    }
    body.split(|&b| b == 0)
        .filter_map(|record| {
            let tab = record.iter().position(|&b| b == b'\t')?;
            let (head, path) = (&record[..tab], &record[tab + 1..]);
            let head = std::str::from_utf8(head).ok()?;
            let mut parts = head.split_whitespace();
            let mode = parts.next()?.to_owned();
            let kind = parts.next()?.to_owned();
            let id = parts.next()?.to_owned();
            let size = parts.next().and_then(|s| s.parse().ok());
            let (path, utf8) = match std::str::from_utf8(path) {
                Ok(p) => (p.to_owned(), true),
                Err(_) => (String::from_utf8_lossy(path).into_owned(), false),
            };
            Some(TreeEntry {
                mode,
                kind,
                id,
                size,
                path,
                utf8,
            })
        })
        .collect()
}

/// `cat-file --batch` 출력: 객체마다 `<id> <type> <size>\n<내용>\n`.
fn parse_batch(out: &[u8], count: usize) -> Option<Vec<Vec<u8>>> {
    let mut rest = out;
    let mut blobs = Vec::with_capacity(count);
    for _ in 0..count {
        let nl = rest.iter().position(|&b| b == b'\n')?;
        let header = std::str::from_utf8(&rest[..nl]).ok()?;
        let mut parts = header.split(' ');
        let (_id, kind, size) = (parts.next()?, parts.next()?, parts.next()?);
        if kind != "blob" {
            return None;
        }
        let size: usize = size.parse().ok()?;
        let start = nl + 1;
        let end = start.checked_add(size)?;
        blobs.push(rest.get(start..end)?.to_vec());
        rest = rest.get(end + 1..)?;
    }
    Some(blobs)
}

/// 사람이 준 저장소 주소를 받을 수 있는가. 받지 않는 것: 빈 글, `-` 로 시작(명령 인자로 읽힌다), 제어 문자 · 공백, 주소에 든
/// 암호(`scheme://user:secret@` — 앱이 비밀을 두지 않는다), `ext::` 전송(명령을 돌린다).
pub fn check_url(url: &str) -> Result<(), &'static str> {
    if url.is_empty() {
        return Err("the repository address is empty");
    }
    if url.starts_with('-') {
        return Err("the repository address must not start with `-`");
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("the repository address must not contain spaces or control characters");
    }
    if url.to_ascii_lowercase().starts_with("ext::") {
        return Err("the `ext::` transport runs a command and is not accepted");
    }
    if let Some((_, rest)) = url.split_once("://") {
        let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
        if let Some((userinfo, _)) = authority.rsplit_once('@')
            && userinfo.contains(':')
        {
            return Err(
                "the repository address must not hold a password; use SSH or a git credential helper",
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ls_tree_records_are_read() {
        let out = b"100644 blob 0123 12\tsettings.toml\x00120000 blob 4567 5\tthemes/x.toml\0";
        let entries = parse_ls_tree(out);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, "settings.toml");
        assert_eq!(entries[0].size, Some(12));
        assert_eq!(entries[1].mode, "120000");
    }

    #[test]
    fn batch_output_is_split_by_size() {
        let out = b"aa blob 3\nabc\nbb blob 0\n\n";
        assert_eq!(parse_batch(out, 2), Some(vec![b"abc".to_vec(), Vec::new()]));
        assert_eq!(parse_batch(b"aa missing\n", 1), None);
    }

    #[test]
    fn a_password_in_the_address_is_refused() {
        assert!(check_url("git@github.com:me/settings.git").is_ok());
        assert!(check_url("ssh://git@host/me/s.git").is_ok());
        assert!(check_url("https://host/me/s.git").is_ok());
        assert!(check_url("https://me:token@host/me/s.git").is_err());
        assert!(check_url("--upload-pack=x").is_err());
        assert!(check_url("ext::sh -c x").is_err());
        assert!(check_url("a b").is_err());
        assert!(check_url("").is_err());
    }
}
