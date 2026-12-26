//! PTY 없이 명령 하나를 끝까지 돌리고 표준 출력과 오류를 따로 받는다(25-flow-plan.md 「실행」).
//!
//! 셸을 거치지 않는다. 자식은 새 세션의 리더라 제어 터미널이 없고, 끝나거나 멈추면 띄운 프로세스 트리를 모두 끝낸다 — 단계가
//! 끝난 뒤에 도는 것이 남지 않게. 출력을 다 받지 못했으면 받은 데까지를 결과로 내지 않는다([`PipedEnd`]).

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWriteExt as _};
use tokio_util::sync::CancellationToken;

/// 표준 오류에서 남기는 뒷부분.
pub const STDERR_TAIL: usize = 64 * 1024;
/// 프로세스가 끝난 뒤 파이프가 닫히기를 기다리는 시간. 트리를 끝낸 뒤라, 넘으면 세션을 떠난 것이 쥐고 있다.
const DRAIN: Duration = Duration::from_secs(5);
/// 도는 동안 후손을 기록하는 간격(`tree::Descendants`).
#[cfg(unix)]
const OBSERVE: Duration = Duration::from_secs(1);

pub struct PipedCommand {
    /// 첫째가 프로그램이다.
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    /// 자식의 환경 전부.
    pub env: Vec<(OsString, OsString)>,
    pub stdin: Option<Vec<u8>>,
    /// 표준 출력의 상한(바이트). 넘으면 끝내고 [`PipedEnd::OutputTooLarge`] 다.
    pub output_limit: usize,
    pub timeout: Option<Duration>,
    /// 끝낼 때 SIGTERM 뒤 SIGKILL 까지 기다리는 시간.
    pub grace: Duration,
}

/// 어떻게 끝났는가. `Exited` 일 때만 표준 출력이 온전하다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipedEnd {
    /// 끝 코드. 신호로 끝났으면 없다.
    Exited(Option<i32>),
    TimedOut,
    Cancelled,
    OutputTooLarge,
    /// 프로세스는 끝났는데 다른 프로세스가 표준 출력을 쥐고 있어 끝을 알 수 없다.
    OutputHeldOpen,
}

pub struct PipedOutput {
    pub end: PipedEnd,
    pub stdout: Vec<u8>,
    /// 마지막 64 KiB.
    pub stderr_tail: Vec<u8>,
}

impl PipedCommand {
    /// 띄우지 못했으면 그 까닭. 기다리던 future 를 버려도 트리는 끝난다.
    pub async fn run(self, cancel: &CancellationToken) -> std::io::Result<PipedOutput> {
        let (program, args) = self
            .argv
            .split_first()
            .ok_or_else(|| std::io::Error::other("the command is empty"))?;
        let mut command = tokio::process::Command::new(program);
        command
            .args(args)
            .current_dir(&self.cwd)
            .env_clear()
            .envs(self.env.iter().map(|(n, v)| (n, v)))
            .stdin(if self.stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        // SAFETY: fork 와 exec 사이에서 async-signal-safe 인 setsid(2) 하나만 부른다.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        #[cfg(windows)]
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        let mut child = command.spawn()?;
        let mut guard = Guard {
            tree: Tree::of(&child),
            grace: self.grace,
        };
        if let (Some(input), Some(mut pipe)) = (self.stdin, child.stdin.take()) {
            // 다 쓰면 버려 닫는다. 자식이 읽지 않고 먼저 끝나면 쓰기가 실패하는데, 그것은 자식의 끝 코드가 말한다.
            tokio::spawn(async move {
                let _ = pipe.write_all(&input).await;
            });
        }
        let too_large = CancellationToken::new();
        let stdout = Reader::start(child.stdout.take(), {
            let (limit, too_large) = (self.output_limit, too_large.clone());
            move |kept, chunk| {
                if kept.len() + chunk.len() > limit {
                    too_large.cancel();
                    return false;
                }
                kept.extend_from_slice(chunk);
                true
            }
        });
        let stderr = Reader::start(child.stderr.take(), |kept, chunk| {
            kept.extend_from_slice(chunk);
            // 두 배가 되면 줄인다 — 조각마다 앞을 옮기지 않게.
            if kept.len() > STDERR_TAIL * 2 {
                kept.drain(..kept.len() - STDERR_TAIL);
            }
            true
        });

        let timeout = async {
            match self.timeout {
                Some(limit) => tokio::time::sleep(limit).await,
                None => std::future::pending().await,
            }
        };
        tokio::pin!(timeout);
        let mut end = loop {
            tokio::select! {
                biased;
                () = cancel.cancelled() => break PipedEnd::Cancelled,
                () = too_large.cancelled() => break PipedEnd::OutputTooLarge,
                status = child.wait() => break PipedEnd::Exited(status?.code()),
                () = &mut timeout => break PipedEnd::TimedOut,
                () = guard.observe() => {}
            }
        };
        guard.end().await;
        let _ = child.wait().await;
        let whole = stdout.finished().await;
        stderr.finished().await;
        if matches!(end, PipedEnd::Exited(_)) {
            if too_large.is_cancelled() {
                end = PipedEnd::OutputTooLarge;
            } else if !whole {
                end = PipedEnd::OutputHeldOpen;
            }
        }
        let mut tail = stderr.take();
        tail.drain(..tail.len().saturating_sub(STDERR_TAIL));
        Ok(PipedOutput {
            end,
            stdout: stdout.take(),
            stderr_tail: tail,
        })
    }
}

/// 파이프 하나를 읽는 태스크와 그것이 남긴 것.
struct Reader {
    kept: Arc<Mutex<Vec<u8>>>,
    done: CancellationToken,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Reader {
    /// `keep` 이 거짓을 주면 그만 읽는다.
    fn start(
        pipe: Option<impl AsyncRead + Unpin + Send + 'static>,
        mut keep: impl FnMut(&mut Vec<u8>, &[u8]) -> bool + Send + 'static,
    ) -> Self {
        let kept = Arc::new(Mutex::new(Vec::new()));
        let done = CancellationToken::new();
        let task = pipe.map(|mut pipe| {
            let (kept, done) = (Arc::clone(&kept), done.clone());
            tokio::spawn(async move {
                let mut chunk = vec![0u8; 64 * 1024];
                loop {
                    match pipe.read(&mut chunk).await {
                        Ok(0) => break done.cancel(),
                        Ok(n) => {
                            let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
                            if !keep(&mut kept, &chunk[..n]) {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
            })
        });
        Self { kept, done, task }
    }

    /// 파이프의 끝까지 읽었는가. [`DRAIN`] 까지 기다린다.
    async fn finished(&self) -> bool {
        let Some(task) = &self.task else { return true };
        if task.is_finished() {
            return self.done.is_cancelled();
        }
        tokio::time::timeout(DRAIN, self.done.cancelled())
            .await
            .is_ok()
    }

    fn take(&self) -> Vec<u8> {
        std::mem::take(&mut *self.kept.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

/// 띄운 것 전부. 유닉스는 세션과 후손, Windows 는 Job 이다.
#[cfg(unix)]
struct Tree(crate::tree::Descendants);
#[cfg(windows)]
struct Tree(pw_spawn::job::Job);

impl Tree {
    #[cfg(unix)]
    fn of(child: &tokio::process::Child) -> Option<Self> {
        let pid = libc::pid_t::try_from(child.id()?).ok()?;
        Some(Self(crate::tree::Descendants::new(pid)))
    }

    #[cfg(windows)]
    fn of(child: &tokio::process::Child) -> Option<Self> {
        pw_spawn::job::Job::assign(child.raw_handle()?)
            .inspect_err(|e| {
                tracing::warn!(target: "pw_run", %e, "cannot put a command in a job; its children may outlive it");
            })
            .ok()
            .map(Self)
    }

    #[cfg(unix)]
    fn end(self, grace: Duration) {
        self.0.end(&[(libc::SIGTERM, grace)]);
    }

    #[cfg(windows)]
    fn end(self, _grace: Duration) {
        self.0.terminate();
        self.0
            .wait_until_empty_blocking("command", pw_spawn::job::WAIT_LIMIT)
            .warn_unless_empty("command");
    }
}

/// 버려지면 남은 트리를 끝낸다.
struct Guard {
    tree: Option<Tree>,
    grace: Duration,
}

impl Guard {
    #[cfg(unix)]
    async fn observe(&mut self) {
        tokio::time::sleep(OBSERVE).await;
        if let Some(tree) = &mut self.tree {
            tree.0.observe();
        }
    }

    #[cfg(windows)]
    async fn observe(&mut self) {
        std::future::pending::<()>().await;
    }

    async fn end(&mut self) {
        let grace = self.grace;
        if let Some(tree) = self.tree.take() {
            let _ = tokio::task::spawn_blocking(move || tree.end(grace)).await;
        }
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        let grace = self.grace;
        if let Some(tree) = self.tree.take() {
            std::thread::spawn(move || tree.end(grace));
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn command(argv: &[&str]) -> PipedCommand {
        PipedCommand {
            argv: argv.iter().map(|a| (*a).to_owned()).collect(),
            cwd: std::env::temp_dir(),
            env: vec![("PATH".into(), "/usr/bin:/bin:/usr/sbin:/sbin".into())],
            stdin: None,
            output_limit: 1 << 20,
            timeout: None,
            grace: Duration::from_millis(300),
        }
    }

    async fn run(command: PipedCommand) -> PipedOutput {
        command.run(&CancellationToken::new()).await.unwrap()
    }

    fn alive(pid: i32) -> bool {
        // SAFETY: 신호 0 은 있는지만 본다.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    async fn gone(pid: i32) {
        tokio::time::timeout(Duration::from_secs(20), async {
            while alive(pid) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("process {pid} outlived the command"));
    }

    /// 파일에 적힌 pid 를 기다려 읽는다.
    async fn pid_in(path: &std::path::Path) -> i32 {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if let Some(pid) = std::fs::read_to_string(path)
                    .ok()
                    .filter(|t| t.ends_with('\n'))
                    .and_then(|t| t.trim().parse().ok())
                {
                    return pid;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the command never wrote its pid")
    }

    #[tokio::test]
    async fn output_and_errors_come_apart_with_the_exit_code() {
        let out = run(command(&["sh", "-c", "echo out; echo err >&2; exit 3"])).await;
        assert_eq!(out.end, PipedEnd::Exited(Some(3)));
        assert_eq!(out.stdout, b"out\n");
        assert_eq!(out.stderr_tail, b"err\n");
    }

    #[tokio::test]
    async fn arguments_and_input_arrive_as_written() {
        let nasty = "a b'\"\n$HOME `id` $(id) 한글;";
        let out = run(command(&["printf", "%s", nasty])).await;
        assert_eq!(out.stdout, nasty.as_bytes());

        // 파이프 버퍼보다 큰 입력도 막히지 않는다.
        let input = nasty.repeat(20_000).into_bytes();
        let out = run(PipedCommand {
            stdin: Some(input.clone()),
            output_limit: input.len(),
            ..command(&["cat"])
        })
        .await;
        assert_eq!(out.end, PipedEnd::Exited(Some(0)));
        assert!(out.stdout == input);
    }

    #[tokio::test]
    async fn output_over_the_limit_is_a_failure_not_a_cut() {
        let at = |limit| PipedCommand {
            output_limit: limit,
            ..command(&["printf", "12345"])
        };
        assert_eq!(run(at(5)).await.end, PipedEnd::Exited(Some(0)));
        assert_eq!(run(at(4)).await.end, PipedEnd::OutputTooLarge);
        // 끝없이 쓰는 명령도 멈춘다.
        assert_eq!(run(command(&["yes"])).await.end, PipedEnd::OutputTooLarge);
    }

    #[tokio::test]
    async fn a_timeout_ends_children_that_ignore_the_signal() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let script = format!(
            "(trap '' TERM; sh -c 'echo $PPID' > '{}'; while :; do sleep 1; done) & wait",
            file.display()
        );
        let out = tokio::spawn(run(PipedCommand {
            timeout: Some(Duration::from_secs(3)),
            ..command(&["sh", "-c", &script])
        }));
        let pid = pid_in(&file).await;
        assert_eq!(out.await.unwrap().end, PipedEnd::TimedOut);
        gone(pid).await;
    }

    #[tokio::test]
    async fn cancelling_or_dropping_ends_the_command() {
        let dir = tempfile::tempdir().unwrap();
        for dropped in [false, true] {
            let file = dir.path().join(format!("pid-{dropped}"));
            let script = format!("echo $$ > '{}'; exec sleep 300", file.display());
            let cancel = CancellationToken::new();
            let task = tokio::spawn({
                let (command, cancel) = (command(&["sh", "-c", &script]), cancel.clone());
                async move { command.run(&cancel).await.unwrap().end }
            });
            let pid = pid_in(&file).await;
            if dropped {
                task.abort();
            } else {
                cancel.cancel();
                assert_eq!(task.await.unwrap(), PipedEnd::Cancelled);
            }
            gone(pid).await;
        }
    }

    #[tokio::test]
    async fn what_the_command_left_behind_ends_with_it() {
        let out = run(command(&["sh", "-c", "sleep 300 & echo $!"])).await;
        assert_eq!(out.end, PipedEnd::Exited(Some(0)));
        let pid = String::from_utf8(out.stdout)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        gone(pid).await;
    }

    #[tokio::test]
    async fn a_missing_program_says_so() {
        let e = command(&["pitwall-no-such-program"])
            .run(&CancellationToken::new())
            .await
            .err()
            .expect("it cannot start");
        assert_eq!(e.kind(), std::io::ErrorKind::NotFound);
    }
}
