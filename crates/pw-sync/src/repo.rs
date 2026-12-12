//! 동기화 저장소 `$DATA/sync/repo/`(19-v1-plan V1-29). 시스템 git 으로만 다룬다 — 실행 규칙(실행 파일 · 환경 · 프로세스 그룹째
//! 취소)은 `pw_git::cli` 의 것을 그대로 쓰고, 명령마다 시한을 건다([`LOCAL_TIMEOUT`] · [`NETWORK_TIMEOUT`]).
//!
//! - **맨 저장소다**(작업 트리 없음). 받은 내용을 체크아웃하지 않는다 — 저장소의 경로가 디스크의 경로가 되는 길이 없다. 파일은
//!   `ls-tree` 로 목록을, `cat-file --batch` 로 내용을 읽고, 보낼 트리는 `hash-object` · `mktree` 로 만든다.
//! - 원격은 `origin` 하나이고 브랜치는 [`BRANCH`] 하나다. 받기는 그 브랜치만 [`REMOTE_REF`] 로(원격에 없으면 받지 않는다),
//!   보내기는 빨리 감기만(`--force` 없음) — 그 사이 다른 기기가 보냈으면 거절되고 다음 동기화가 다시 합친다.
//! - 인증은 SSH 에이전트 · 자격 증명 도우미가 맡는다. 앱은 비밀을 두지 않고 묻지도 않는다(터미널 프롬프트가 꺼져 있다 — 물어야
//!   하면 실패한다). 주소에 암호를 넣은 것은 받지 않는다([`check_url`]).
//! - 커밋의 작성자는 앱이다([`AUTHOR`]) — 사람의 git 신원이 없는 기기에서도 커밋이 된다.
//! - **굳히기**([`Repo::hardening`] — 모든 명령에 `-c` 로 덮는다, V1-28 리뷰 R2): 훅은 빈 폴더(`core.hooksPath` — 사람 전역의
//!   훅이 맨 저장소의 fetch · push 에서 `reference-transaction` 등으로 돌지 않게), 받은 객체 검사(`fetch.fsckObjects` ·
//!   `transfer.fsckObjects` — `..` · `.git` 이 든 트리는 받기에서 거절된다), 전송은 https · ssh 만(`protocol.allow=never` —
//!   `ext::` · `fd::` · 원격 도우미 · `file` 을 막는다. 시험만 `file` 을 연다), `core.fsmonitor` 끔. filter · textconv 는 닿지
//!   않는다 — 작업 트리가 없고 `hash-object` 는 `--no-filters` 로 경로 없이 쓰며 `cat-file --batch` 는 원문을 읽는다.
//! - 받기는 얕게(`--depth=1`) 하고 받는 동안 객체 폴더 크기를 본다([`Repo::fetch`]) — 넘으면 끊는다. 기준 커밋은
//!   `refs/sync/base` 가 쥐어 정리(`gc --prune=now`)에서 남는다([`Repo::cleanup`]).
//! - **끊은 git 의 잠금은 치운다**([`Repo::output`]): 시한 · 취소 · 상한으로 git 을 끊으면 그 git 이 이 저장소에 새로 만든
//!   잠금 파일(`*.lock`)을 지운다. Windows 의 취소는 신호 없이 Job 을 끝내므로(`pw_git::cli` 머리 주석) git 이 잠금을 지우지
//!   못하고, 남은 `shallow.lock` 에 다음 받기가 「Unable to create … File exists」 로 계속 실패했다(CI run 47320373913 — 상한을
//!   넘어 끊긴 뒤 사람이 저장소를 고쳐도 동기화가 안 됐다). unix 도 SIGTERM 을 [`pw_git::cli::TERM_GRACE`] 안에 끝내지 못해
//!   SIGKILL 로 끝나면 같다. 취소가 Job 안의 자식까지 끝나기를 기다리게 된 뒤에도(`pw_spawn::job`) 이 치우기는 남는다 — 그 기다림은
//!   지울 때 잠금을 아무도 쥐고 있지 않게 할 뿐, 신호 없이 끝난 git 이 잠금을 지우게 하지는 않는다. 그 자리에서 지우지 못한
//!   잠금(기다림의 상한을 넘어 아직 쥔 프로세스가 있었다)은 [`STALE_LOCKS`] 에 적어 두고 다음 명령 앞에서 다시 지운다 — 적지 않으면
//!   다음 명령에는 「명령 전부터 있던 잠금」 으로 보여 영영 남는다(v1-tail 리뷰 R3).

use std::collections::BTreeSet;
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
/// 커밋 메시지의 제목. 보낸 기기의 이름이 있으면 ` from <기기>` 를 붙인다 — 작성자는 모두 같아 맨 저장소의 `git log --oneline`
/// 으로도 어느 기기가 보냈는지 보이게(V1 실기 3회차 O-22). 기기를 읽는 자리는 꼬리말([`DEVICE_TRAILER`])이다.
pub const COMMIT_MESSAGE: &str = "Sync Pitwall settings";
/// 보낸 기기의 이름을 싣는 커밋 꼬리말(검토 대기의 「어느 기기」).
pub const DEVICE_TRAILER: &str = "Pitwall-Device";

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
    /// 받는 객체가 상한을 넘어 받기를 끊었다.
    TooLarge {
        bytes: u64,
    },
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
            Self::TooLarge { bytes } => write!(
                f,
                "the repository download passed {bytes} bytes and was stopped"
            ),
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
    /// 로컬 경로 · `file://` 원격을 받는가(시험만 — [`check_url`]).
    allow_local: bool,
}

/// 기준 커밋을 쥐는 ref(정리에서 남는다).
pub const BASE_REF: &str = "refs/sync/base";

/// 끊은 git 의 잠금 중 그 자리에서 지우지 못한 것의 목록(저장소 폴더 기준 상대 경로, 한 줄에 하나 — 모듈 문서). 저장소 폴더 안의
/// 파일이다(이름이 `.lock` 으로 끝나지 않아 잠금으로 세지 않는다). 앱을 다시 띄워도 이어진다.
pub const STALE_LOCKS: &str = "pitwall-stale-locks";

impl Repo {
    pub fn new(dir: PathBuf, git: GitSource, cancel: CancellationToken, allow_local: bool) -> Self {
        Self {
            dir,
            git,
            cancel,
            allow_local,
        }
    }

    /// 빈 훅 폴더(`$DATA/sync/hooks/`).
    fn hooks_dir(&self) -> PathBuf {
        self.dir.parent().unwrap_or(&self.dir).join("hooks-empty")
    }

    /// 모든 명령 앞에 두는 `-c` 설정(모듈 문서).
    pub fn hardening(&self) -> Vec<String> {
        let mut args = vec![
            format!("core.hooksPath={}", self.hooks_dir().display()),
            "core.fsmonitor=false".to_owned(),
            "fetch.fsckObjects=true".to_owned(),
            "transfer.fsckObjects=true".to_owned(),
            "protocol.allow=never".to_owned(),
            "protocol.https.allow=always".to_owned(),
            "protocol.ssh.allow=always".to_owned(),
        ];
        if self.allow_local {
            args.push("protocol.file.allow=always".to_owned());
        }
        args.into_iter()
            .flat_map(|a| ["-c".to_owned(), a])
            .collect()
    }

    /// 로컬 경로 · `file://` 원격을 받는가(시험).
    pub fn allows_local(&self) -> bool {
        self.allow_local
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
        Ok(self.command_with(program, env, cwd, access))
    }

    fn command_with(
        &self,
        program: PathBuf,
        env: RuntimeEnv,
        cwd: &Path,
        access: Access,
    ) -> GitCommand {
        let hooks = self.hooks_dir();
        if !hooks.is_dir() {
            let _ = std::fs::create_dir_all(&hooks);
        }
        GitCommand::outside_project(program, cwd.to_path_buf(), &env, access).args(self.hardening())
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
        let result = self.output(command, &limit).await;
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

    /// `command` 를 돌린다. `cancel` 로 끊겼으면 그 git 이 이 저장소에 새로 남긴 잠금 파일을 지운다(모듈 문서).
    ///
    /// 지워도 되는 까닭: 끊김([`pw_git::cli::RunError::Cancelled`])은 git 을 끝내고 거둔 뒤에 돌아온다(`pw_git::cli` 의
    /// `terminate` — Windows 는 Job 전체를 끝내고 Job 이 빌 때까지 기다린다, `pw_spawn::job::WAIT_LIMIT` 를 넘으면 아직 쥔 잠금은
    /// 지우지 못하고 경고만 남는다). 이 저장소는 앱만 쓰고(`$DATA/sync/repo/`) 동기화는 한 번에
    /// 하나만 돈다(`SettingsSync` 의 `running`) — 그 사이 새로 생긴 잠금은 방금 끝낸 git 의 것이다. 명령 전부터 있던 잠금은
    /// 우리 것이라고 할 수 없어 두고, git 이 그대로 「Unable to create」 로 알린다.
    async fn output(
        &self,
        command: GitCommand,
        cancel: &CancellationToken,
    ) -> Result<Output, pw_git::cli::RunError> {
        // 앞서 끊은 git 의 잠금 중 그때 지우지 못한 것. 동기화는 한 번에 하나만 돌고 그 git 은 거둬졌으니 지금 이 저장소에 도는
        // 우리 git 은 없다 — 남은 자식이 끝났으면 이제 지워진다.
        self.remove_stale_locks();
        let before = lock_files(&self.dir);
        let result = command.output(cancel).await;
        if matches!(result, Err(pw_git::cli::RunError::Cancelled)) {
            let left: Vec<PathBuf> = lock_files(&self.dir)
                .difference(&before)
                .filter(|lock| !remove_lock(lock))
                .cloned()
                .collect();
            if !left.is_empty() {
                self.record_stale_locks(&left);
            }
        }
        result
    }

    /// [`STALE_LOCKS`] 의 잠금을 다시 지운다. 또 지우지 못한 것만 남긴다.
    fn remove_stale_locks(&self) {
        let record = self.dir.join(STALE_LOCKS);
        let Ok(text) = std::fs::read_to_string(&record) else {
            return;
        };
        let left: Vec<&str> = text
            .lines()
            .filter(|line| {
                // 저장소 폴더 안의 잠금만 — 목록이 다른 것을 가리키면 지우지 않고 버린다.
                let path = Path::new(line);
                let inside = path.is_relative()
                    && path
                        .components()
                        .all(|c| matches!(c, std::path::Component::Normal(_)))
                    && line.ends_with(".lock");
                inside && !remove_lock(&self.dir.join(path))
            })
            .collect();
        let written = if left.is_empty() {
            std::fs::remove_file(&record)
        } else {
            std::fs::write(&record, left.join("\n") + "\n")
        };
        if let Err(e) = written {
            tracing::warn!(target: "pw_sync", record = %record.display(), %e, "cannot update the list of locks a stopped git left behind");
        }
    }

    /// 지우지 못한 잠금을 [`STALE_LOCKS`] 에 더한다.
    fn record_stale_locks(&self, locks: &[PathBuf]) {
        let record = self.dir.join(STALE_LOCKS);
        let mut lines: BTreeSet<String> = std::fs::read_to_string(&record)
            .map(|text| text.lines().map(str::to_owned).collect())
            .unwrap_or_default();
        lines.extend(
            locks
                .iter()
                .filter_map(|lock| lock.strip_prefix(&self.dir).ok())
                .filter_map(|lock| lock.to_str().map(|l| l.replace('\\', "/"))),
        );
        let text: String = lines.into_iter().map(|l| l + "\n").collect();
        if let Err(e) = std::fs::write(&record, text) {
            tracing::warn!(target: "pw_sync", record = %record.display(), %e, "cannot note the locks a stopped git left behind; they stay until removed by hand");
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

    /// git 이 실제로 쓸 받기 · 보내기 주소(저장소 · 전역 설정의 `url.<x>.insteadOf` · `pushInsteadOf` 를 거친 것).
    pub async fn effective_urls(&self) -> Result<(String, String), GitError> {
        let fetch = self
            .run_text(Access::Read, &["ls-remote", "--get-url", "origin"])
            .await?;
        let push = self
            .run_text(Access::Read, &["remote", "get-url", "--push", "origin"])
            .await?;
        Ok((fetch, push))
    }

    /// 저장소에만 든 설정 키 이름들(`config --local`).
    pub async fn local_config_keys(&self) -> Result<Vec<String>, GitError> {
        let text = self
            .run_text(
                Access::Read,
                &["config", "--local", "--list", "--name-only"],
            )
            .await?;
        Ok(text.lines().map(str::to_owned).collect())
    }

    /// 원격의 브랜치를 얕게 받는다. 받는 동안 객체 폴더가 `max_bytes` 를 넘으면 끊고 [`GitError::TooLarge`].
    pub async fn fetch(&self, max_bytes: u64) -> Result<(), GitError> {
        // 얕은 받기는 빈 원격(브랜치 없음)에서 말없이 실패한다 — 먼저 원격의 브랜치가 있는지 묻고, 없으면 받은 ref 를 지운다.
        let listed = self
            .raw(
                &self.dir,
                Access::Read,
                &[
                    "ls-remote",
                    "--heads",
                    "origin",
                    &format!("refs/heads/{BRANCH}"),
                ],
                None,
                NETWORK_TIMEOUT,
            )
            .await?;
        if !listed.status.success() {
            return Err(GitError::Failed {
                what: "ls-remote".to_owned(),
                stderr: String::from_utf8_lossy(&listed.stderr).into_owned(),
            });
        }
        if listed.stdout.iter().all(u8::is_ascii_whitespace) {
            if self.commit_of(REMOTE_REF).await?.is_some() {
                self.run(
                    Access::Write,
                    &["update-ref", "-d", REMOTE_REF],
                    None,
                    LOCAL_TIMEOUT,
                )
                .await?;
            }
            return Ok(());
        }
        let refspec = format!("+refs/heads/{BRANCH}:{REMOTE_REF}");
        let args = [
            "fetch",
            "--no-tags",
            "--depth=1",
            "--no-recurse-submodules",
            "origin",
            refspec.as_str(),
        ];
        let command = self.command(&self.dir, Access::Write).await?.args(args);
        let objects = self.dir.join("objects");
        let before = dir_bytes(&objects);
        let over = CancellationToken::new();
        let watch = {
            let (over, cancel) = (over.clone(), self.cancel.clone());
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    let objects = objects.clone();
                    let now = tokio::task::spawn_blocking(move || dir_bytes(&objects))
                        .await
                        .unwrap_or(0);
                    if now.saturating_sub(before) > max_bytes {
                        over.cancel();
                        return now.saturating_sub(before);
                    }
                    if cancel.is_cancelled() {
                        return 0;
                    }
                }
            })
        };
        let limit = self.cancel.child_token();
        let stop = {
            let (limit, over) = (limit.clone(), over.clone());
            tokio::spawn(async move {
                over.cancelled().await;
                limit.cancel();
            })
        };
        let timer = {
            let limit = limit.clone();
            tokio::spawn(async move {
                tokio::time::sleep(NETWORK_TIMEOUT).await;
                limit.cancel();
            })
        };
        let result = self.output(command, &limit).await;
        timer.abort();
        stop.abort();
        if over.is_cancelled() {
            let bytes = watch.await.unwrap_or(max_bytes);
            return Err(GitError::TooLarge { bytes });
        }
        watch.abort();
        match result {
            Ok(out) if out.status.success() => Ok(()),
            Ok(out) => Err(GitError::Failed {
                what: "fetch".to_owned(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            }),
            Err(pw_git::cli::RunError::Spawn(e)) => Err(GitError::Unavailable(e)),
            Err(pw_git::cli::RunError::Cancelled) if self.cancel.is_cancelled() => {
                Err(GitError::Cancelled)
            }
            Err(pw_git::cli::RunError::Cancelled) => Err(GitError::TimedOut {
                what: "fetch".to_owned(),
            }),
        }
    }

    /// 기준 커밋을 [`BASE_REF`] 로 쥔다(정리에서 남는다).
    pub async fn keep_base(&self, commit: &str) -> Result<(), GitError> {
        self.run(
            Access::Write,
            &["update-ref", BASE_REF, commit],
            None,
            LOCAL_TIMEOUT,
        )
        .await
        .map(drop)
    }

    /// 받은 원격 ref 를 지우고 닿지 않는 객체를 지금 치운다 — 상한을 한 번 넘은 저장소가 원격을 고친 뒤에도 남아 있지 않게
    /// (V1-28 리뷰 S2). 기준 커밋([`BASE_REF`])은 남는다.
    pub async fn cleanup(&self) -> Result<(), GitError> {
        let refs = self
            .run_text(
                Access::Read,
                &["for-each-ref", "--format=%(refname)", "refs/remotes/"],
            )
            .await?;
        for name in refs.lines().filter(|l| !l.is_empty()) {
            self.run(
                Access::Write,
                &["update-ref", "-d", name],
                None,
                LOCAL_TIMEOUT,
            )
            .await?;
        }
        self.run(
            Access::Write,
            &["reflog", "expire", "--expire=now", "--all"],
            None,
            LOCAL_TIMEOUT,
        )
        .await?;
        self.run(
            Access::Write,
            &["gc", "--prune=now", "--quiet"],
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

    /// 커밋을 보낸 기기(`Pitwall-Device` 꼬리말 — 없으면 `None`)와 커밋 시각(유닉스 밀리초).
    pub async fn origin_of(&self, commit: &str) -> Result<(Option<String>, u64), GitError> {
        let format =
            format!("--format=%ct%x00%(trailers:key={DEVICE_TRAILER},valueonly,separator=%x20)");
        let text = self
            .run_text(Access::Read, &["log", "-1", &format, commit, "--"])
            .await?;
        let (time, device) = text.split_once('\0').unwrap_or((text.as_str(), ""));
        let at = time.trim().parse::<u64>().unwrap_or(0).saturating_mul(1000);
        let device: String = device
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(64)
            .collect();
        Ok(((!device.is_empty()).then_some(device), at))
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
                &["hash-object", "-w", "--no-filters", "--stdin"],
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

    /// 트리로 커밋을 만든다(부모가 있으면 그 위). 작성자 · 커미터는 [`AUTHOR`], 메시지는 [`COMMIT_MESSAGE`] 와 `device` 꼬리말.
    pub async fn commit(
        &self,
        tree: &str,
        parent: Option<&str>,
        device: &str,
    ) -> Result<String, GitError> {
        let mut args = vec!["commit-tree", tree];
        if let Some(parent) = parent {
            args.extend(["-p", parent]);
        }
        let device: String = device
            .chars()
            .filter(|c| !c.is_control())
            .take(64)
            .collect();
        // 공백뿐인 이름은 없는 이름이다 — git 이 제목 끝 공백을 걷어 `… from` 으로 끝난다. 읽는 쪽(`origin_of`)도 다듬는다.
        let device = device.trim();
        let subject = if device.is_empty() {
            COMMIT_MESSAGE.to_owned()
        } else {
            format!("{COMMIT_MESSAGE} from {device}")
        };
        let message = format!("{subject}\n\n{DEVICE_TRAILER}: {device}\n");
        args.extend(["-m", message.as_str()]);
        let (program, mut env) = self.base(Access::Write).await?;
        for (name, value) in [
            ("GIT_AUTHOR_NAME", AUTHOR.0),
            ("GIT_AUTHOR_EMAIL", AUTHOR.1),
            ("GIT_COMMITTER_NAME", AUTHOR.0),
            ("GIT_COMMITTER_EMAIL", AUTHOR.1),
        ] {
            env.vars.insert(name.into(), value.into());
        }
        let command = self
            .command_with(program, env, &self.dir.clone(), Access::Write)
            .args(&args);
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

/// 사람이 준 저장소 주소를 받을 수 있는가 — **허용 목록**(V1-28 리뷰 R3): `https://` · `ssh://` · scp 꼴(`[user@]host:path`).
/// 그 밖(`ext::` · `fd::` · `<도우미>::` · `file://` · 로컬 경로 · `-` 로 시작)은 받지 않는다. 주소에 든 암호(`scheme://user:pw@`)도
/// 받지 않는다 — 앱이 비밀을 두지 않는다. `allow_local` 이면 절대 경로 · `file://` 도 받는다(시험).
pub fn check_url(url: &str, allow_local: bool) -> Result<(), &'static str> {
    if url.is_empty() {
        return Err("the repository address is empty");
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("the repository address must not contain spaces or control characters");
    }
    if url.starts_with('-') {
        return Err("the repository address must not start with `-`");
    }
    let lower = url.to_ascii_lowercase();
    if allow_local && (lower.starts_with("file://") || Path::new(url).is_absolute()) {
        return Ok(());
    }
    if let Some(rest) = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("ssh://"))
    {
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..end];
        if authority.is_empty() {
            return Err("the repository address has no host");
        }
        // 사용자 · 호스트 · 포트 · 경로가 `-` 로 시작하면 ssh 가 옵션으로 읽을 수 있다(git 도 막지만 겹쳐 막는다 — 델타 리뷰 R1).
        let (userinfo, hostport) = authority.rsplit_once('@').unwrap_or(("", authority));
        let host = hostport.split(':');
        if userinfo.starts_with('-')
            || host.clone().any(|p| p.starts_with('-'))
            || rest[end..].trim_start_matches('/').starts_with('-')
        {
            return Err("no part of the repository address may start with `-`");
        }
        if let Some((userinfo, _)) = authority.rsplit_once('@')
            && userinfo.contains(':')
        {
            return Err(
                "the repository address must not hold a password; use SSH or a git credential helper",
            );
        }
        return Ok(());
    }
    // scp 꼴: `[user@]host:path` — `::`(원격 도우미) 없음, 첫 `:` 앞에 `/` 없음, host 가 비지 않음.
    if !url.contains("::")
        && !url.contains("://")
        && let Some((head, path)) = url.split_once(':')
    {
        let (user, host) = head.rsplit_once('@').unwrap_or(("", head));
        if user.starts_with('-') || host.starts_with('-') || path.starts_with('-') {
            return Err("no part of the repository address may start with `-`");
        }
        // `user:secret@host:path` 는 scp 꼴로 읽으면 host 가 `user` 이고 나머지가 경로다 — 암호를 든 주소로 보고 받지 않는다.
        if path.contains('@') && !head.contains('@') {
            return Err(
                "the repository address must not hold a password; use SSH or a git credential helper",
            );
        }
        if !host.is_empty() && !head.contains('/') && !path.is_empty() && host.len() > 1 {
            return Ok(());
        }
    }
    Err("the repository address must be an https://, ssh:// or user@host:path address")
}

/// 끊은 git 이 남긴 잠금 하나를 지운다. 이미 없으면 지운 것으로 본다. 지우지 못하면 경고를 남기고 `false`.
fn remove_lock(lock: &Path) -> bool {
    match std::fs::remove_file(lock) {
        Ok(()) => {
            tracing::info!(target: "pw_sync", lock = %lock.display(), "removed the lock a stopped git left behind");
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
        Err(e) => {
            tracing::warn!(target: "pw_sync", lock = %lock.display(), %e, "cannot remove the lock a stopped git left behind; trying again before the next git command");
            false
        }
    }
}

/// 폴더 아래의 git 잠금 파일(`*.lock`, 하위 폴더 포함). 읽지 못하는 것은 건너뛴다.
fn lock_files(dir: &Path) -> BTreeSet<PathBuf> {
    let mut found = BTreeSet::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            match entry.file_type() {
                Ok(t) if t.is_dir() => stack.push(entry.path()),
                Ok(t) if t.is_file() && entry.file_name().to_string_lossy().ends_with(".lock") => {
                    found.insert(entry.path());
                }
                _ => {}
            }
        }
    }
    found
}

/// 폴더 안 파일 크기의 합(바이트). 읽지 못하는 것은 건너뛴다.
fn dir_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_bytes(&e.path()),
            Ok(_) => e.metadata().map_or(0, |m| m.len()),
            Err(_) => 0,
        })
        .sum()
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
    fn only_https_ssh_and_scp_addresses_pass() {
        for ok in [
            "git@github.com:me/settings.git",
            "github.com:me/settings.git",
            "ssh://git@host/me/s.git",
            "ssh://host:2222/me/s.git",
            "https://host/me/s.git",
        ] {
            assert!(check_url(ok, false).is_ok(), "{ok}");
        }
        for bad in [
            "ssh://-oProxyCommand=x/r",
            "ssh://git@-oProxyCommand=x/r",
            "ssh://-l@host/r",
            "ssh://host:-1/r",
            "ssh://host/-r",
            "https://-host/r",
            "-oProxyCommand=x:path",
            "git@-oProxyCommand=x:path",
            "host:-oProxyCommand=x",
            "user:pw@host:path",
            "https://me:token@host/me/s.git",
            "--upload-pack=x",
            "ext::sh -c x",
            "fd::3",
            "foo::https://host/x",
            "file:///tmp/r.git",
            "/tmp/r.git",
            "./r.git",
            "r.git",
            "http://host/x.git",
            "git://host/x.git",
            "a b",
            "",
            "c:/x",
        ] {
            assert!(check_url(bad, false).is_err(), "{bad}");
        }
        // 이 OS 의 절대 경로로 본다 — Windows 에서 `/tmp/r.git` 은 드라이브가 없어 절대 경로가 아니다(CI run 47308333863).
        let local = std::env::temp_dir().join("r.git");
        let local = local.to_str().unwrap();
        assert!(check_url(local, true).is_ok(), "{local}");
        assert!(check_url("file:///tmp/r.git", true).is_ok());
    }
}
