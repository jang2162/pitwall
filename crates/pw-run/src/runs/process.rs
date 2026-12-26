//! 실행의 종류 「프로세스」 — PTY 로 띄운 프로그램(메인 판정 M6-P2). 출력은 실행의 링 버퍼로 곧바로 옮긴다(소비자를 기다리지
//! 않는다 — 버퍼가 차면 앞을 버리므로 프로그램이 쓰기에서 멈추지 않는다).
//!
//! 끝: 프로그램(세션 리더)이 끝나면 남은 출력을 받고, 세션에 남은 프로세스(리더가 띄우고 두고 간 것)를 같은 중지 방법으로 끝낸 뒤
//! 「끝났다」 를 알린다 — 실행이 끝났는데 그 자식이 포트를 쥐고 남는 일이 없다. 중지는 세션 전체에 [`Ending`] 의 신호를 보낸다
//! (`crate::tree::end_sessions` — 그룹이 아니라 세션 id 로 찾으므로 자식이 따로 만든 프로세스 그룹도 닿고, 세션을 떠난 자손도
//! 따라간다).
//!
//! # 작업 폴더(M6-02 ⑦ · 리뷰 B1)
//!
//! 작업 폴더는 판정 때 정규화한 경로다. 그 뒤(로그인 셸 · mise 를 기다리는 동안 등) 경로의 한 구성 요소가 심링크로 바뀌거나 폴더가
//! 사라지면 다른 곳에서 돌 수 있다 — portable-pty 는 작업 폴더가 디렉터리가 아니면 **조용히 `$HOME` 에서 띄운다**. 열어 둔 폴더
//! 핸들로 띄울 수는 없다: portable-pty 는 작업 폴더를 경로로만 받고(`CommandBuilder::cwd`) 자식의 `pre_exec` 를 열지 않아
//! `fchdir` 를 넣을 자리가 없고, macOS 는 `chdir("/dev/fd/N")` 가 `ENOTDIR` 이다. 그래서 두 번 본다:
//!
//! 1. **띄우기 바로 앞** — 폴더를 열어 그 핸들의 실제 경로(macOS `F_GETPATH`, Linux `/proc/self/fd`)가 정규화한 경로와 같은지
//!    본다([`pin`]). 그 핸들은 2 의 확인이 끝날 때까지 쥔다 — 열린 핸들이 있는 동안 그 폴더의 inode 는 풀리지 않아, 폴더를 지우고
//!    새로 만든 폴더가 같은 inode 번호를 받는 일(ext4 는 곧바로 다시 준다)이 없다.
//! 2. **띄운 뒤, 프로그램이 돌기 전** — 프로그램을 `/bin/sh -c 'command read -r _ < "$1" && shift && exec "$@"' pitwall-run <문>`
//!    으로 감싸 띄운다. 문([`Gate`])은 0700 임시 폴더의 FIFO 이고 Host 가 미리 읽기 · 쓰기로 열어 둔다. 띄우기가 돌아오면 자식은
//!    이미 `chdir` · `exec` 를 마쳤고 셸은 문에서 한 줄을 기다린다. 그 프로세스의 실제 작업 폴더(macOS `proc_pidinfo`, Linux
//!    `/proc/<pid>/cwd`)의 (장치, inode)가 쥔 핸들의 것(`fstat`)과 같으면 문에 줄바꿈 하나를 써 그 자리에서 프로그램을
//!    `exec` 하게 하고(같은 pid), 다르면(바꿔치기 · `$HOME` 으로 떨어짐) SIGKILL 로 끝내고 문을 닫아 실패한다 — 문이 쓰이지 않고
//!    닫히면 `read` 가 EOF 로 끝나 `exec` 하지 않는다. 문은 PTY 가 아니라 출력에 아무것도 비치지 않고 터미널 설정도 건드리지
//!    않는다. 앞서 쓴 두 길은 버렸다 — `kill -STOP $$` → SIGCONT 는 macOS 에서 수백 번에 한 번 깨지 않고 잠든 채 남았고, PTY 에
//!    에코를 끈 줄을 넣는 것은 Linux 에서 줄이 출력에 비쳤다(line discipline 이 에코를 되돌린 뒤에 처리한다).
//!
//! 감싼 셸은 프로그램의 env 로 돈다 — `command read` 라 env 로 온 같은 이름의 함수(`BASH_FUNC_read%%`)는 쓰이지 않지만,
//! `SHELLOPTS=xtrace` 와 `PS4='$(…)'` 같은 셸 변수는 셸 안에서 코드를 돌릴 수 있다. 그 env 를 정한 쪽(구성 · `.env` — 승인 계획에
//! 보인다)은 `NODE_OPTIONS` 로도 같은 일을 하므로 새 권한은 아니다. 「사람의 프로그램은 돌지 않는다」 는 그 프로그램에 대한 말이다.
//!
//! macOS · Linux 밖의 유닉스는 프로세스의 작업 폴더를 읽지 못해 1 만 한다.

use std::ffi::OsString;
#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use pw_rpc::RpcError;

use crate::pty::{CHUNK, Ending, Kind, Pty, Spec};

use super::{RunExit, RunKind, RunOutput};
#[cfg(unix)]
use super::{cwd_changed, stopped_while_starting};

/// [`RunKind::kind`].
pub const KIND: &str = "process";

/// 리더가 끝난 뒤 남은 출력을 기다리는 시간(터미널의 `DRAIN_AFTER_EXIT` 와 같다). 세션을 떠난 데몬이 PTY 를 쥐고 있으면 EOF 가
/// 오지 않는다.
const DRAIN_AFTER_EXIT: Duration = Duration::from_millis(200);

/// 띄울 프로세스.
#[derive(Clone)]
pub struct ProcessSpec {
    /// 첫째가 프로그램(맨 이름이면 `env` 의 `PATH` 로 찾는다).
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    /// 자식의 환경 전체.
    pub env: Vec<(OsString, OsString)>,
    pub cols: u16,
    pub rows: u16,
    /// 중지의 방법.
    pub ending: Ending,
}

/// argv 원문 · env 값을 보이지 않는다(감사 · 로그에 명령줄 원문과 env 값을 남기지 않는다 — M5 의 규약).
impl std::fmt::Debug for ProcessSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProcessSpec")
            .field("argc", &self.argv.len())
            .field("cwd", &self.cwd)
            .field(
                "envKeys",
                &self.env.iter().map(|(k, _)| k).collect::<Vec<_>>(),
            )
            .field("size", &(self.cols, self.rows))
            .field("ending", &self.ending)
            .finish()
    }
}

/// 프로세스를 띄우는 것. 시험은 가짜를 넣어 불린 수를 센다(미신뢰 프로젝트는 0).
pub trait ProcessLauncher: Send + Sync + 'static {
    /// 띄우고 출력 · 끝을 `output` 으로 보낸다. tokio 런타임 안에서 불린다.
    fn launch(&self, spec: &ProcessSpec, output: RunOutput) -> Result<Arc<dyn RunKind>, RpcError>;
}

/// 프로그램을 감싸는 셸 글(머리 주석 「작업 폴더」 2). `$0` 다음이 프로그램의 argv 다.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const HOLD: &str = "command read -r _ < \"$1\" && shift && exec \"$@\"";

/// PTY 로 띄운다.
pub struct PtyLauncher;

/// 띄울 프로그램이 있는가 — 맨 이름이면 실행의 `PATH`, 경로면 작업 폴더 기준으로. 없으면 띄우기 전에 알린다: 감싼 셸(머리 주석)이
/// 끝 코드 127 로 끝나 「실행이 실패했다」 로만 보이면 도구가 없는 것인지 모른다. `PATH` 의 상대 칸(`./bin` · 빈 칸)은 셸과 같이 작업
/// 폴더 기준으로 본다.
fn program_exists(spec: &ProcessSpec) -> Result<(), RpcError> {
    let (Some(program), Some((_, path))) = (
        spec.argv.first(),
        spec.env.iter().find(|(name, _)| {
            name == "PATH" || (cfg!(windows) && name.eq_ignore_ascii_case("PATH"))
        }),
    ) else {
        return Ok(());
    };
    let named = !program.contains('/') && !(cfg!(windows) && program.contains('\\'));
    let found = if named {
        std::env::split_paths(path).any(|dir| {
            pw_runtime::program::find_program(program, spec.cwd.join(dir).as_os_str()).is_some()
        })
    } else {
        // Windows 는 확장자 없이 적은 경로에 PATHEXT 를 붙여 찾는다 — 여기서 가르지 않고 띄우기에 맡긴다.
        cfg!(windows)
            || spec.cwd.join(program).to_str().is_some_and(|full| {
                pw_runtime::program::find_program(full, path.as_os_str()).is_some()
            })
    };
    if found {
        return Ok(());
    }
    Err(RpcError::invalid_params(format!(
        "`{program}` was not found{}; install it or check the configuration",
        if named { " in the run's PATH" } else { "" }
    ))
    .with_data(serde_json::json!({ "reason": "programNotFound", "program": program })))
}

impl ProcessLauncher for PtyLauncher {
    fn launch(&self, spec: &ProcessSpec, output: RunOutput) -> Result<Arc<dyn RunKind>, RpcError> {
        program_exists(spec)?;
        let runtime = tokio::runtime::Handle::try_current()
            .map_err(|_| RpcError::internal("runs must be started inside the async runtime"))?;
        #[cfg(unix)]
        let pinned = pin(&spec.cwd)?;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let gate = Gate::new()?;
        #[cfg(all(test, unix))]
        hooks::before_spawn(&spec.cwd);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let argv: Vec<OsString> = ["/bin/sh", "-c", HOLD, "pitwall-run"]
            .into_iter()
            .map(OsString::from)
            .chain(std::iter::once(gate.path.clone().into_os_string()))
            .chain(spec.argv.iter().map(OsString::from))
            .collect();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let argv: Vec<OsString> = spec.argv.iter().map(OsString::from).collect();
        let pty = Arc::new(
            Pty::spawn(&Spec {
                argv,
                cwd: spec.cwd.clone(),
                env: spec.env.clone(),
                cols: spec.cols,
                rows: spec.rows,
                kind: Kind::Run,
            })
            .map_err(RpcError::internal)?,
        );
        #[cfg(all(test, unix))]
        hooks::after_spawn(&spec.cwd);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let gate = release(&pty, &spec.cwd, &pinned, gate, &output)?;
        // 확인이 끝났다 — 이제 폴더 핸들을 놓는다(머리 주석 「작업 폴더」 1).
        #[cfg(unix)]
        drop(pinned);
        let process = Arc::new(ProcessRun {
            known: output.known_tree(),
            pid: pty.pid(),
            pty: Mutex::new(Some(Arc::clone(&pty))),
            ending: spec.ending,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            gate: Mutex::new(Some(gate)),
        });
        runtime.spawn(pump(pty, Arc::clone(&process), output));
        Ok(process)
    }
}

/// 머리 주석 「작업 폴더」 1: `cwd` 를 열어 그 실제 경로가 `cwd` 그대로인지 본다. 돌려준 핸들은 확인이 끝날 때까지 쥔다.
#[cfg(unix)]
fn pin(cwd: &Path) -> Result<std::fs::File, RpcError> {
    use std::os::unix::fs::OpenOptionsExt as _;
    let dir = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY)
        .open(cwd)
        .map_err(|e| cwd_changed(format!("the run's working directory cannot be opened: {e}")))?;
    let real = real_path(&dir, cwd);
    if real.as_deref() != Some(cwd) {
        return Err(cwd_changed(
            "the run's working directory changed since it was resolved".to_owned(),
        ));
    }
    Ok(dir)
}

/// 감싼 셸을 풀어 주는 문(머리 주석 「작업 폴더」 2): 0700 임시 폴더 안의 FIFO 를 Host 가 읽기 · 쓰기로 열어 둔 것. 열어 둔 쓰는
/// 쪽이 있어 셸의 `< "$1"` 이 막히지 않고, 쓴 줄은 셸이 열기 전이어도 남는다. 버리면 쓰는 쪽이 없어져 기다리던 `read` 는 EOF 로
/// 끝난다. 실행이 끝날 때까지 쥔다 — 셸이 문을 열기 전에 닫으면 쓴 줄이 사라진다.
#[cfg(any(target_os = "macos", target_os = "linux"))]
struct Gate {
    path: PathBuf,
    fifo: std::fs::File,
    _dir: tempfile::TempDir,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Gate {
    fn new() -> Result<Self, RpcError> {
        use std::os::unix::ffi::OsStrExt as _;
        let dir = tempfile::Builder::new()
            .prefix("pitwall-run-")
            .tempdir()
            .map_err(|e| RpcError::internal(format!("cannot make the run's start gate: {e}")))?;
        let path = dir.path().join("gate");
        let c_path = std::ffi::CString::new(path.as_os_str().as_bytes())
            .map_err(|e| RpcError::internal(e.to_string()))?;
        // SAFETY: NUL 로 끝나는 경로를 넘긴다.
        if unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) } != 0 {
            return Err(RpcError::internal(format!(
                "cannot make the run's start gate: {}",
                std::io::Error::last_os_error()
            )));
        }
        let fifo = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|e| RpcError::internal(format!("cannot open the run's start gate: {e}")))?;
        Ok(Self {
            path,
            fifo,
            _dir: dir,
        })
    }

    fn open(&self) -> std::io::Result<()> {
        use std::io::Write as _;
        (&self.fifo).write_all(b"\n")
    }
}

/// 열린 폴더의 실제 경로.
#[cfg(target_os = "macos")]
fn real_path(dir: &std::fs::File, _cwd: &Path) -> Option<PathBuf> {
    use std::os::fd::AsRawFd as _;
    use std::os::unix::ffi::OsStrExt as _;
    let mut buf = vec![0u8; usize::try_from(libc::PATH_MAX).ok()? + 1];
    // SAFETY: F_GETPATH 는 MAXPATHLEN 바이트 버퍼에 NUL 로 끝나는 경로를 쓴다.
    if unsafe { libc::fcntl(dir.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) } == -1 {
        return None;
    }
    let len = buf.iter().position(|&b| b == 0)?;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..len])))
}

#[cfg(target_os = "linux")]
fn real_path(dir: &std::fs::File, _cwd: &Path) -> Option<PathBuf> {
    use std::os::fd::AsRawFd as _;
    std::fs::read_link(format!("/proc/self/fd/{}", dir.as_raw_fd())).ok()
}

/// 핸들의 경로를 읽지 못하는 유닉스: 지금 경로를 정규화한 것.
#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
fn real_path(_dir: &std::fs::File, cwd: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(cwd).ok()
}

/// 머리 주석 「작업 폴더」 2: 감싼 셸의 작업 폴더가 쥔 폴더(`pinned` 의 `fstat`)인지 보고 문을 열어 프로그램을 돌린다. 아니면
/// 끝내고 실패한다. 띄우는 동안 중지가 왔으면(창 닫기 · `run.stop`) 프로그램을 풀지 않고 끝낸다.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn release(
    pty: &Pty,
    cwd: &Path,
    pinned: &std::fs::File,
    gate: Gate,
    output: &RunOutput,
) -> Result<Gate, RpcError> {
    let Some(pid) = pty.pid().and_then(|p| libc::pid_t::try_from(p).ok()) else {
        pty.terminate();
        return Err(RpcError::internal("the run has no process id"));
    };
    let expected = pinned
        .metadata()
        .map(|meta| crate::tree::dir_identity(&meta))
        .ok();
    if expected.is_none() || crate::tree::cwd_identity(pid) != expected {
        kill_now(pty, pid);
        tracing::warn!(target: "pw_run", cwd = %cwd.display(), "the run's process landed in another working directory; ended it");
        return Err(cwd_changed(
            "the run's working directory changed while it was being started".to_owned(),
        ));
    }
    if output.stop_requested() {
        kill_now(pty, pid);
        return Err(stopped_while_starting());
    }
    if let Err(e) = gate.open() {
        kill_now(pty, pid);
        return Err(RpcError::internal(format!(
            "cannot start the run's program: {e}"
        )));
    }
    Ok(gate)
}

/// 기다리는 셸을 곧바로 끝낸다(프로그램을 `exec` 하지 않는다).
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn kill_now(pty: &Pty, pid: libc::pid_t) {
    // SAFETY: 위와 같다.
    unsafe { libc::kill(pid, libc::SIGKILL) };
    pty.terminate();
}

/// 시험이 「띄우기 바로 앞」 과 「띄우기」 사이(`on_spawn`), 「띄운 뒤」 와 「확인」 사이(`on_spawned`)에 끼어드는 자리(작업 폴더마다
/// 한 번).
#[cfg(all(test, unix))]
pub(crate) mod hooks {
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, PoisonError};

    type Hook = Box<dyn FnOnce() + Send>;

    static BEFORE_SPAWN: Mutex<Vec<(PathBuf, Hook)>> = Mutex::new(Vec::new());
    static AFTER_SPAWN: Mutex<Vec<(PathBuf, Hook)>> = Mutex::new(Vec::new());

    fn add(list: &Mutex<Vec<(PathBuf, Hook)>>, cwd: &Path, hook: Hook) {
        list.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((cwd.to_path_buf(), hook));
    }

    fn run(list: &Mutex<Vec<(PathBuf, Hook)>>, cwd: &Path) {
        let hooks: Vec<Hook> = {
            let mut all = list.lock().unwrap_or_else(PoisonError::into_inner);
            all.extract_if(.., |(path, _)| path == cwd)
                .map(|(_, hook)| hook)
                .collect()
        };
        for hook in hooks {
            hook();
        }
    }

    pub(crate) fn on_spawn(cwd: &Path, hook: impl FnOnce() + Send + 'static) {
        add(&BEFORE_SPAWN, cwd, Box::new(hook));
    }

    pub(crate) fn on_spawned(cwd: &Path, hook: impl FnOnce() + Send + 'static) {
        add(&AFTER_SPAWN, cwd, Box::new(hook));
    }

    pub(crate) fn before_spawn(cwd: &Path) {
        run(&BEFORE_SPAWN, cwd);
    }

    pub(crate) fn after_spawn(cwd: &Path) {
        run(&AFTER_SPAWN, cwd);
    }
}

struct ProcessRun {
    /// 포트 폴링이 찾은 트리(M6-08) — 끝낼 때 세션을 떠나 부모가 먼저 끝난 후손까지 끝낸다(시작 시각이 같을 때만).
    known: Arc<Mutex<super::ports::Known>>,
    pid: Option<u32>,
    /// 끝나면 비운다 — 끝난 실행이 목록에 남는 동안 PTY 의 fd 를 쥐지 않게.
    pty: Mutex<Option<Arc<Pty>>>,
    ending: Ending,
    /// 감싼 셸이 문을 열기 전에 닫지 않게 실행이 끝날 때까지 쥔다.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    gate: Mutex<Option<Gate>>,
}

impl ProcessRun {
    fn pty(&self) -> Option<Arc<Pty>> {
        self.pty
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// `pty` 의 세션과 그 자손, 폴링이 앞서 찾은 후손을 [`Self::ending`] 대로 끝낸다.
    fn end(&self, pty: &Pty) {
        let known = self
            .known
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .verified();
        pty.end_known(self.ending, known);
    }
}

impl RunKind for ProcessRun {
    fn kind(&self) -> &'static str {
        KIND
    }

    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn input(&self, data: Vec<u8>) -> Result<(), String> {
        if self.pty().is_some_and(|pty| pty.write(data)) {
            Ok(())
        } else {
            Err("the run is not running".to_owned())
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        match self.pty() {
            Some(pty) => pty.resize(cols, rows),
            None => Ok(()),
        }
    }

    fn stop(&self) {
        if let Some(pty) = self.pty() {
            self.end(&pty);
        }
    }
}

/// 출력을 끝까지 옮기고 끝을 알린다(머리 주석 「끝」).
async fn pump(pty: Arc<Pty>, process: Arc<ProcessRun>, output: RunOutput) {
    let mut exited = false;
    loop {
        let next = if exited {
            tokio::time::timeout(DRAIN_AFTER_EXIT, pty.peek(CHUNK))
                .await
                .unwrap_or(None)
        } else {
            tokio::select! {
                next = pty.peek(CHUNK) => next,
                _ = pty.exited() => {
                    exited = true;
                    continue;
                }
            }
        };
        let Some(bytes) = next else {
            break;
        };
        output.write(&bytes);
        pty.consume(bytes.len());
    }
    let exit = pty.exit().await;
    // 리더가 끝났으면 세션에 남은 것도 끝낸다. 중지 중이면 이미 시작한 끝내기가 이어진다(두 번째 `end` 는 아무것도 하지 않는다).
    process.end(&pty);
    pty.ended().await;
    // 세션을 떠난 데몬이 PTY 를 쥐고 있으면 읽기 스레드가 EOF 를 못 본다 — 닫아 그 스레드도 끝낸다.
    pty.close_output();
    process
        .pty
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    process
        .gate
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    drop(pty);
    output.exited(RunExit {
        code: exit.code,
        signal: exit.signal,
        remote: None,
    });
}
