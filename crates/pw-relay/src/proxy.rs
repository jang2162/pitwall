//! `pitwall-relay proxy`(08 「연결 · 재연결」 — 18-m7-plan M7-04 ②): SSH 세션의 stdio 를 데몬 소켓에 잇는다. 데몬이 없으면 띄우고
//! (`setsid` 로 SSH 세션과 떼어 — 세션이 끊겨도 데몬 · 실행이 남는다) 붙는다. 띄운 데몬이 살아 있는 동안은
//! 받기를 기다리고([`SPAWN_GUARD`] 까지), 받기 전에 끝나면 곧바로 진단 글과 함께 끝난다.
//!
//! stdout 은 링크 바이트다 — 진단은 stderr 에만 쓴다.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, ExitStatus};
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::net::UnixStream;

/// 띄운 데몬이 **살아 있는데도** 소켓을 열지 않을 때 그만두는 상한 — 「빠르다」 의 기준이 아니라 멈춘 데몬에 매달리지 않게 하는
/// 감시다([`crate::mcp::SERVING_GUARD`] 와 같은 값). 데몬이 소켓을 여는 일은 수십 ms 지만 그 앞의 exec 는 OS 가 붙잡을 수 있다:
/// macOS 는 실행 파일 검사가 끝날 때까지 프로세스를 첫 명령 앞에 세워 둔다(디버그 바이너리에서 2 ~ 4초, 바쁘면 더).
pub const SPAWN_GUARD: Duration = Duration::from_secs(60);
const RETRY_EVERY: Duration = Duration::from_millis(20);

/// 데몬을 이만큼 기다리면 아직 기다리는 중이라고 한 번 알린다([`noticing`]). macOS 의 보통 실행 파일 검사(2 ~ 4초)에는 말하지 않고,
/// Desktop 이 핸드셰이크 시한(`pw_link::LinkLimits::dead_after` — 30초)으로 끊기 전에는 닿게 고른 값이다.
pub const NOTICE_AFTER: Duration = Duration::from_secs(5);

/// `relay.toml` 을 읽지 못한 데몬의 종료 코드(sysexits 의 `EX_CONFIG`).
pub const EXIT_CONFIG: u8 = 78;

/// 데몬에 붙는다. 없으면 `spawn` 으로 띄우고, 띄운 프로세스가 살아 있는 동안 소켓이 열리기를 기다린다([`SPAWN_GUARD`] 까지).
/// 받기 전에 끝났으면 곧바로 그 까닭으로 끝난다.
pub async fn connect_or_spawn(
    socket: &Path,
    uid: u32,
    spawn: impl FnOnce() -> io::Result<Child>,
) -> Result<UnixStream, String> {
    match crate::socket::connect(socket, uid).await {
        Ok(stream) => return Ok(stream),
        // 폴더 · 소켓이 안전하지 않으면 데몬을 띄워도 같다 — 곧바로 알린다.
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
            return Err(format!("cannot use the relay socket: {e}"));
        }
        Err(_) => {}
    }
    let mut daemon = spawn().map_err(|e| format!("cannot start the relay daemon: {e}"))?;
    let deadline = tokio::time::Instant::now() + SPAWN_GUARD;
    loop {
        // 붙어 보기 전에 본다 — 끝난 것을 본 뒤의 붙기가 실패해야 「받는 데몬이 없다」 가 된다.
        let ended = daemon
            .try_wait()
            .map_err(|e| format!("cannot watch the relay daemon: {e}"))?;
        let refused = match crate::socket::connect(socket, uid).await {
            Ok(stream) => return Ok(stream),
            Err(e) => e,
        };
        if let Some(status) = ended {
            if !status.success() {
                return Err(ended_early(status));
            }
            // 성공으로 끝난 것은 같은 판의 다른 데몬이 자리를 쥐고 있어 물러난 것이다 — 그 데몬이 소켓을 열기를 기다린다. 자리가
            // 비었으면 그 데몬도 없다.
            if matches!(crate::socket::held(socket), Ok(false)) {
                return Err(format!(
                    "the relay daemon left {} to another daemon of this version, which is gone too ({refused}); try again",
                    socket.display()
                ));
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!(
                "the relay daemon is running but did not accept on {} within {} s ({refused})",
                socket.display(),
                SPAWN_GUARD.as_secs()
            ));
        }
        tokio::time::sleep(RETRY_EVERY).await;
    }
}

/// `work`(데몬에 붙기)를 끝까지 기다리되, [`NOTICE_AFTER`] 가 지나도 끝나지 않으면 `notice` 를 한 번 부른다. 그 안에 끝나면 부르지
/// 않는다.
pub async fn noticing<T>(work: impl Future<Output = T>, notice: impl FnOnce()) -> T {
    tokio::pin!(work);
    tokio::select! {
        biased;
        done = &mut work => return done,
        () = tokio::time::sleep(NOTICE_AFTER) => notice(),
    }
    work.await
}

fn ended_early(status: ExitStatus) -> String {
    let why = if status.code() == Some(i32::from(EXIT_CONFIG)) {
        "; it could not read relay.toml"
    } else {
        ""
    };
    format!("the relay daemon ended before it accepted a connection ({status}{why})")
}

/// 이 바이너리를 데몬으로 띄운다: 새 세션(`setsid`), stdio 는 `/dev/null`(로그는 파일로). 기다리지 않는다 — 돌려준 [`Child`] 는
/// 일찍 끝났는지 보는 데만 쓴다(버려도 데몬은 산다).
pub fn spawn_daemon(program: &Path, args: &[&str]) -> io::Result<Child> {
    use std::os::unix::process::CommandExt;
    let mut command = std::process::Command::new(program);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // SAFETY: fork 뒤 exec 전에 async-signal-safe 함수(setsid) 하나만 부른다.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    // 붙은 뒤에는 기다리지 않는다 — 데몬은 이 프로세스보다 오래 산다. 좀비는 이 프로세스가 끝난 뒤 init 이 거둔다.
    command.spawn()
}

/// stdin → 소켓, 소켓 → stdout. 데몬이 닫으면 끝난다. stdin 이 먼저 끝나면 소켓의 쓰기 쪽만 닫고(반닫기) 데몬이 남은 바이트를 다
/// 보내고 닫을 때까지 stdout 으로 흘린다.
pub async fn pipe(stream: UnixStream) -> io::Result<()> {
    pipe_io(stream, tokio::io::stdin(), tokio::io::stdout()).await
}

/// [`pipe`] 의 몸통(시험은 stdin · stdout 대신 다른 스트림을 준다).
pub async fn pipe_io(
    stream: UnixStream,
    mut input: impl tokio::io::AsyncRead + Unpin,
    mut output: impl tokio::io::AsyncWrite + Unpin,
) -> io::Result<()> {
    let (mut from_daemon, mut to_daemon) = stream.into_split();
    let down = async {
        tokio::io::copy(&mut from_daemon, &mut output).await?;
        output.flush().await
    };
    tokio::pin!(down);
    let up = async {
        tokio::io::copy(&mut input, &mut to_daemon).await?;
        to_daemon.shutdown().await
    };
    tokio::select! {
        result = &mut down => return result,
        result = up => match result {
            // 데몬이 먼저 닫았다 — 오류가 아니라 연결의 끝이다. macOS 는 닫힌 상대에 대한 `shutdown` 을 `ENOTCONN` 으로 거절한다.
            // 남은 바이트와 끝은 아래 `down` 이 본다.
            Err(e) if matches!(
                e.kind(),
                io::ErrorKind::NotConnected | io::ErrorKind::BrokenPipe
            ) => {}
            result => result?,
        },
    }
    down.await
}

/// 로그 파일 자리(진단 글에 싣는다).
pub fn log_hint(paths: &pw_core::config::AppPaths) -> PathBuf {
    crate::paths::logs_dir(paths)
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    /// stdin 이 먼저 끝나도 데몬이 그 뒤에 보낸 바이트는 stdout 에 다 나간다(데몬은 요청을 끝까지 읽은 뒤에 답한다).
    #[tokio::test]
    async fn the_answer_after_stdin_ends_still_reaches_stdout() {
        let (proxy_side, mut daemon_side) = UnixStream::pair().unwrap();
        let daemon = tokio::spawn(async move {
            let mut request = Vec::new();
            daemon_side.read_to_end(&mut request).await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            daemon_side.write_all(b"answer:").await.unwrap();
            daemon_side.write_all(&request).await.unwrap();
        });
        let mut output = Vec::new();
        pipe_io(proxy_side, &b"request"[..], &mut output)
            .await
            .unwrap();
        daemon.await.unwrap();
        assert_eq!(output, b"answer:request");
    }

    /// 데몬이 답을 보내고 먼저 닫은 뒤에 stdin 이 끝나거나(macOS 는 닫힌 상대에 대한 `shutdown` 을 `ENOTCONN` 으로 거절한다) 바이트가
    /// 더 와도(`EPIPE`) 정상으로 끝나고, 데몬이 남긴 답은 stdout 에 다 나간다. 어느 쪽을 먼저 보는지는 `select!` 가 무작위로 고르므로
    /// 되풀이한다.
    #[tokio::test]
    async fn a_daemon_that_closes_first_is_a_normal_end() {
        for input in [&b""[..], b"too late"] {
            for _ in 0..32 {
                let (proxy_side, mut daemon_side) = UnixStream::pair().unwrap();
                daemon_side.write_all(b"answer").await.unwrap();
                drop(daemon_side);
                let mut output = Vec::new();
                let ended = pipe_io(proxy_side, input, &mut output).await;
                assert!(ended.is_ok(), "{ended:?} after {input:?}");
                assert_eq!(output, b"answer");
            }
        }
    }

    /// 시험이 띄운 가짜 데몬 프로세스 — 버리면 끝낸다(`connect_or_spawn` 은 띄운 프로세스를 끝내지 않는다).
    struct Fake(std::sync::Arc<std::sync::atomic::AtomicI32>);

    impl Fake {
        fn new() -> Self {
            Self(std::sync::Arc::default())
        }

        /// `sh -c <script>` 를 데몬으로 띄우는 `spawn`.
        fn spawn(&self, script: &'static str) -> impl FnOnce() -> io::Result<Child> + use<> {
            let pid = std::sync::Arc::clone(&self.0);
            move || {
                let child = spawn_daemon(Path::new("/bin/sh"), &["-c", script])?;
                pid.store(child.id() as i32, std::sync::atomic::Ordering::SeqCst);
                Ok(child)
            }
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let pid = self.0.load(std::sync::atomic::Ordering::SeqCst);
            if pid > 0 {
                // SAFETY: 이 시험이 띄운 자식이고, 거두기 전이라 pid 가 다시 쓰이지 않는다(일찍 끝나는 가짜에는 쓰지 않는다).
                unsafe {
                    libc::kill(pid, libc::SIGKILL);
                    libc::waitpid(pid, std::ptr::null_mut(), 0);
                }
            }
        }
    }

    /// 살아 있는 데몬이 소켓을 늦게 열어도(OS 가 exec 를 붙잡은 바쁜 기기) 기다려 붙는다. 시계는 멈춰 두고 기다림만 흘린다.
    #[tokio::test(start_paused = true)]
    async fn a_living_daemon_that_opens_its_socket_late_is_joined() {
        let dir = tempfile::tempdir().unwrap();
        let uid = crate::socket::current_uid();
        let socket = dir.path().join("relay/daemon.sock");
        let late = socket.clone();
        let opens = tokio::spawn(async move {
            // 상한에 견주지 않고 적는다 — 상한을 도로 짧게 하면 실패해야 한다.
            tokio::time::sleep(Duration::from_secs(30)).await;
            let lock = crate::socket::lock(&late, uid).unwrap().unwrap();
            let listener = crate::socket::bind(&late, uid, &lock).unwrap();
            (listener, lock)
        });
        let fake = Fake::new();
        let joined = connect_or_spawn(&socket, uid, fake.spawn("exec sleep 600")).await;
        assert!(joined.is_ok(), "{:?}", joined.err());
        opens.await.unwrap();
    }

    /// 살아 있지만 끝내 소켓을 열지 않는 데몬은 감시 상한에서 그만두고, 떠 있다는 것을 말한다.
    #[tokio::test(start_paused = true)]
    async fn a_living_daemon_that_never_opens_its_socket_ends_at_the_guard() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("relay/daemon.sock");
        let started = tokio::time::Instant::now();
        let fake = Fake::new();
        let error = connect_or_spawn(
            &socket,
            crate::socket::current_uid(),
            fake.spawn("exec sleep 600"),
        )
        .await
        .unwrap_err();
        assert!(error.contains("is running but did not accept"), "{error}");
        assert!(started.elapsed() >= SPAWN_GUARD, "{:?}", started.elapsed());
    }

    /// 오래 걸리는 붙기만 한 번 알린다 — 그 앞에 끝난 붙기는 아무 말도 하지 않고, 알린 뒤에도 끝까지 기다려 결과를 돌려준다.
    #[tokio::test(start_paused = true)]
    async fn only_a_long_wait_is_noticed_and_only_once() {
        let millis = Duration::from_millis;
        for (takes, notices) in [
            (millis(0), 0),
            (NOTICE_AFTER - millis(1), 0),
            (NOTICE_AFTER + millis(1), 1),
            (SPAWN_GUARD, 1),
        ] {
            let mut noticed = 0;
            let started = tokio::time::Instant::now();
            let work = async {
                tokio::time::sleep(takes).await;
                "joined"
            };
            assert_eq!(noticing(work, || noticed += 1).await, "joined");
            assert_eq!(noticed, notices, "{takes:?}");
            assert!(started.elapsed() >= takes, "{takes:?}");
        }
    }

    /// 받기 전에 끝난 데몬은 상한을 기다리지 않고 끝난 상태로 알린다.
    #[tokio::test]
    async fn a_daemon_that_ends_early_is_reported_with_its_status() {
        let dir = tempfile::tempdir().unwrap();
        let uid = crate::socket::current_uid();
        let socket = dir.path().join("relay/daemon.sock");
        for (script, said) in [
            ("exit 78", "could not read relay.toml"),
            ("exit 1", "exit status: 1)"),
            ("kill -9 $$", "signal: 9"),
        ] {
            let error = connect_or_spawn(&socket, uid, || {
                spawn_daemon(Path::new("/bin/sh"), &["-c", script])
            })
            .await
            .unwrap_err();
            assert!(error.contains("ended before it accepted"), "{error}");
            assert!(error.contains(said), "{error}");
        }
    }

    /// 동시에 뜬 같은 판의 다른 데몬에 자리를 내주고 성공으로 끝났으면, 자리를 쥔 그 데몬이 소켓을 열기를 기다려 붙는다. 자리를 쥔
    /// 데몬도 없으면 곧바로 끝난다.
    #[tokio::test]
    async fn a_daemon_that_yields_waits_for_the_holder_of_the_place() {
        let dir = tempfile::tempdir().unwrap();
        let uid = crate::socket::current_uid();
        let socket = dir.path().join("relay/daemon.sock");
        let yields = || spawn_daemon(Path::new("/bin/sh"), &["-c", "exit 0"]);

        let lock = crate::socket::lock(&socket, uid).unwrap().unwrap();
        let mut joining = Box::pin(connect_or_spawn(&socket, uid, yields));
        // 물러난 데몬을 거둔 뒤에도 기다리고 있다 — 판정이 여러 번 돌 만큼만 본다(짧아도 거짓 실패는 없다).
        assert!(
            tokio::time::timeout(Duration::from_millis(500), &mut joining)
                .await
                .is_err(),
            "gave up while another daemon holds the place"
        );
        let listener = crate::socket::bind(&socket, uid, &lock).unwrap();
        let joined = joining.await;
        assert!(joined.is_ok(), "{:?}", joined.err());
        drop((listener, lock));

        let error = connect_or_spawn(&socket, uid, yields).await.unwrap_err();
        assert!(error.contains("which is gone too"), "{error}");
    }
}
