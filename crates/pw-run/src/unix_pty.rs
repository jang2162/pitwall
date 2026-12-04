//! 유닉스 PTY 를 열고 그 안에 프로그램을 띄운다(19-v1-plan V1-37).
//!
//! portable-pty 0.9.0 의 `openpty`(`src/unix.rs`)는 libc `openpty` 가 돌려준 두 끝에 `FD_CLOEXEC` 를 **그 뒤에** 건다. 그 틈에
//! 다른 스레드가 자식(git · 언어 서버 · 로그인 셸 읽기 · 실행 · 도구)을 띄우면 그 자식이 터미널의 두 끝을 물려받는다 — 터미널의
//! 입출력을 읽을 수 있고, slave 를 쥔 채 살면 셸이 끝나도 master 읽기가 EOF 를 보지 못해 닫은 터미널이 살아 있다. 그래서 여기서는
//! `/dev/ptmx` 와 slave 를 처음부터 `O_CLOEXEC` 로 연다. 앱의 다른 띄우기를 PTY 열기와 한 자물쇠로 묶는 길은 버렸다 — std · tokio ·
//! 의존 크레이트 안의 `Command::spawn` 까지 그 자물쇠를 거치게 할 수 없다.
//!
//! portable-pty 의 유닉스 PTY 구조체는 공개되지 않아 연 fd 를 넘길 수 없다. 그래서 master([`Master`] — `MasterPty` 에서 쓰는
//! 메서드를 같은 이름으로 갖는다. 그 트레잇은 `anyhow` 오류를 돌려줘 구현하려면 의존을 늘려야 한다)와 띄우기를 여기서 한다. 띄우는 모양은 portable-pty 0.9.0 의 `PtyFd::spawn_command` · `CommandBuilder::as_command` 와 같게 뒀다:
//! - 새 세션, PTY 를 제어 터미널로, 신호 처리 · 신호 마스크 되돌리기, 3 이상의 fd 닫기(macOS 의 Cocoa 등이 CLOEXEC 없이 연 것).
//! - 작업 폴더가 디렉터리가 아니면 `$HOME` 에서 띄운다 — 실행은 그것을 띄운 뒤에 잡는다(`runs/process.rs` 머리 주석 「작업 폴더」).
//! - env 에 `SHELL` 이 없으면 사용자 DB 의 셸(실행할 수 없으면 `/bin/sh`)을 준다.
//! - 프로그램은 띄우기 전에 env 의 `PATH` 에서 찾는다. 자식의 fd 닫기가 std 의 exec 실패 알림 파이프까지 닫아, 띄운 뒤에는 exec
//!   실패가 띄우기의 오류로 오지 않는다.
//!
//! Windows(ConPTY)는 해당 없다 — portable-pty 그대로다. ConPTY 의 파이프는 상속하지 않는 핸들로 만들어진다(`filedescriptor` 의
//! `CreatePipe` 에 `bInheritHandle: 0`), 열린 뒤에 플래그를 바꾸는 틈이 없다.

use std::ffi::{CStr, CString, OsStr, OsString};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use portable_pty::{Child, PtySize};

use crate::pty::Spec;

/// PTY 를 열고 `spec` 을 그 안에 띄운다. 우리 쪽 slave 는 돌려주기 전에 닫는다 — 셸과 그 자식이 모두 끝나면 master 읽기가 EOF 를
/// 본다.
pub(crate) fn spawn(
    spec: &Spec,
    size: PtySize,
) -> Result<(Master, Box<dyn Child + Send + Sync>), String> {
    let (master, slave) = openpty(size).map_err(|e| format!("cannot open a pty: {e}"))?;
    let child = start(&slave, spec).map_err(|e| format!("cannot start {:?}: {e}", spec.argv))?;
    drop(slave);
    Ok((master, Box::new(child)))
}

/// 두 끝을 처음부터 `O_CLOEXEC` 로 연다(머리 주석).
fn openpty(size: PtySize) -> io::Result<(Master, OwnedFd)> {
    let master = open(
        c"/dev/ptmx",
        libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC,
    )?;
    // SAFETY: 방금 연 fd 하나만 넘긴다.
    cvt(unsafe { libc::grantpt(master.as_raw_fd()) })?;
    // SAFETY: 위와 같다.
    cvt(unsafe { libc::unlockpt(master.as_raw_fd()) })?;
    let name = slave_name(&master)?;
    let slave = open(&name, libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC)?;
    #[cfg(test)]
    hooks::after_open();
    let master = Master {
        fd: master,
        took_writer: AtomicBool::new(false),
    };
    master.resize(size)?;
    Ok((master, slave))
}

fn open(path: &CStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    // SAFETY: NUL 로 끝나는 경로를 넘긴다.
    let fd = cvt(unsafe { libc::open(path.as_ptr(), flags) })?;
    // SAFETY: 방금 연, 아무도 갖지 않은 fd 다.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn cvt(result: libc::c_int) -> io::Result<libc::c_int> {
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result)
    }
}

/// slave 장치의 경로. `ptsname` 은 정적 버퍼를 써 스레드에 안전하지 않다 — macOS 는 `TIOCPTYGNAME`, 그 밖은 `ptsname_r`.
fn slave_name(master: &OwnedFd) -> io::Result<CString> {
    let mut buf = [0 as libc::c_char; 128];
    #[cfg(target_os = "macos")]
    // SAFETY: TIOCPTYGNAME 은 128 바이트 버퍼에 NUL 로 끝나는 경로를 쓴다.
    cvt(unsafe {
        libc::ioctl(
            master.as_raw_fd(),
            libc::TIOCPTYGNAME as _,
            buf.as_mut_ptr(),
        )
    })?;
    #[cfg(not(target_os = "macos"))]
    {
        // SAFETY: 버퍼와 그 길이를 넘긴다 — 모자라면 ERANGE 로 실패한다.
        let err = unsafe { libc::ptsname_r(master.as_raw_fd(), buf.as_mut_ptr(), buf.len()) };
        if err != 0 {
            return Err(io::Error::from_raw_os_error(err));
        }
    }
    // SAFETY: 두 길 모두 성공하면 버퍼 안에 NUL 로 끝나는 글을 썼다.
    Ok(unsafe { CStr::from_ptr(buf.as_ptr()) }.to_owned())
}

/// `spec` 을 `slave` 를 제어 터미널로 한 새 세션에서 띄운다.
fn start(slave: &OwnedFd, spec: &Spec) -> io::Result<std::process::Child> {
    let var = |name: &str| {
        spec.env
            .iter()
            .rev()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_os_str())
    };
    let Some((program, args)) = spec.argv.split_first() else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no program"));
    };
    let dir = if spec.cwd.is_dir() {
        spec.cwd.clone()
    } else {
        var("HOME").map_or_else(home_from_passwd, PathBuf::from)
    };
    let resolved = search_path(program, &dir, var("PATH"))?;
    let mut cmd = Command::new(resolved);
    cmd.arg0(program).args(args).current_dir(&dir).env_clear();
    if var("SHELL").is_none() {
        cmd.env("SHELL", shell_from_passwd());
    }
    cmd.envs(spec.env.iter().map(|(n, v)| (n, v)))
        .stdin(Stdio::from(slave.try_clone()?))
        .stdout(Stdio::from(slave.try_clone()?))
        .stderr(Stdio::from(slave.try_clone()?));
    // SAFETY: fork 뒤 exec 앞에서 libc 호출만 한다. `close_inherited` 의 디렉터리 읽기는 fork 뒤에 할당한다 — portable-pty
    // 0.9.0 `close_random_fds` 와 같은 꼴이고, 자식은 곧 exec 한다.
    unsafe {
        cmd.pre_exec(|| {
            for signal in [
                libc::SIGCHLD,
                libc::SIGHUP,
                libc::SIGINT,
                libc::SIGQUIT,
                libc::SIGTERM,
                libc::SIGALRM,
            ] {
                libc::signal(signal, libc::SIG_DFL);
            }
            let empty: libc::sigset_t = std::mem::zeroed();
            libc::sigprocmask(libc::SIG_SETMASK, &raw const empty, std::ptr::null_mut());
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            // 제어 터미널이 없으면 크기 바꾸기의 SIGWINCH 가 가지 않는다.
            if libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
                return Err(io::Error::last_os_error());
            }
            close_inherited();
            Ok(())
        });
    }
    cmd.spawn()
}

/// 3 이상의 fd 를 닫는다(`/dev/fd` 로 찾는다 — Linux 에서는 `/proc/self/fd`).
fn close_inherited() {
    let Ok(dir) = std::fs::read_dir("/dev/fd") else {
        return;
    };
    let fds: Vec<libc::c_int> = dir
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
        .filter(|fd| *fd > 2)
        .collect();
    for fd in fds {
        // SAFETY: 곧 exec 할 자식의 fd 를 닫는다.
        unsafe { libc::close(fd) };
    }
}

/// portable-pty 0.9.0 `CommandBuilder::search_path` 와 같은 규칙: 절대 경로는 그대로, `./` · `../` 로 시작하면 작업 폴더에서만,
/// 그 밖은 env 의 `PATH`(작업 폴더 기준) 에서 실행할 수 있는 첫 파일.
fn search_path(program: &OsStr, dir: &Path, path: Option<&OsStr>) -> io::Result<PathBuf> {
    let not_found = |why: String| io::Error::new(io::ErrorKind::NotFound, why);
    let exe = Path::new(program);
    let executable = |p: &Path| access(p, libc::X_OK);
    if exe.is_absolute() {
        return if exe.is_dir() {
            Err(not_found(format!("{} is a directory", exe.display())))
        } else if executable(exe) {
            Ok(exe.to_path_buf())
        } else if access(exe, libc::F_OK) {
            Err(not_found(format!("{} is not executable", exe.display())))
        } else {
            Err(not_found(format!("{} does not exist", exe.display())))
        };
    }
    if matches!(
        exe.components().next(),
        Some(Component::CurDir | Component::ParentDir)
    ) {
        let candidate = dir.join(exe);
        return if candidate.is_dir() {
            Err(not_found(format!("{} is a directory", candidate.display())))
        } else if executable(&candidate) {
            Ok(candidate)
        } else if access(&candidate, libc::F_OK) {
            Err(not_found(format!(
                "{} is not executable",
                candidate.display()
            )))
        } else {
            Err(not_found(format!("{} does not exist", candidate.display())))
        };
    }
    let Some(path) = path else {
        return Err(not_found(format!(
            "{} is not on PATH (no PATH)",
            exe.display()
        )));
    };
    std::env::split_paths(path)
        .map(|entry| dir.join(entry).join(exe))
        .find(|candidate| !candidate.is_dir() && executable(candidate))
        .ok_or_else(|| not_found(format!("{} is not on PATH {path:?}", exe.display())))
}

fn access(path: &Path, mode: libc::c_int) -> bool {
    CString::new(path.as_os_str().as_bytes())
        // SAFETY: NUL 로 끝나는 경로를 넘긴다.
        .is_ok_and(|p| unsafe { libc::access(p.as_ptr(), mode) } == 0)
}

/// 사용자 DB 의 항목 하나(`getpwuid_r`). 버퍼가 모자라면(`ERANGE`) 두 배로 키워 다시 하되 [`PASSWD_BUF_MAX`] 에서 멈춘다.
fn passwd_field(field: impl FnOnce(&libc::passwd) -> *const libc::c_char) -> Option<OsString> {
    passwd_field_from(PASSWD_BUF_START, field)
}

const PASSWD_BUF_START: usize = 4096;
/// 버퍼를 끝없이 키우지 않는다 — 이보다 긴 항목은 없는 것으로 본다(홈 `/`, 셸 `/bin/sh`).
const PASSWD_BUF_MAX: usize = 1 << 20;

fn passwd_field_from(
    start: usize,
    field: impl FnOnce(&libc::passwd) -> *const libc::c_char,
) -> Option<OsString> {
    let mut len = start;
    loop {
        let mut buf = vec![0 as libc::c_char; len];
        // SAFETY: 0 으로 채운 구조체를 getpwuid_r 이 채운다.
        let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
        let mut found: *mut libc::passwd = std::ptr::null_mut();
        // SAFETY: 구조체 · 버퍼 · 그 길이 · 결과 포인터를 넘긴다.
        let err = unsafe {
            libc::getpwuid_r(
                libc::getuid(),
                &raw mut entry,
                buf.as_mut_ptr(),
                buf.len(),
                &raw mut found,
            )
        };
        if err == libc::ERANGE && len < PASSWD_BUF_MAX {
            len = (len * 2).min(PASSWD_BUF_MAX);
            continue;
        }
        if err != 0 || found.is_null() {
            return None;
        }
        let ptr = field(&entry);
        // SAFETY: 성공한 getpwuid_r 의 글 칸은 `buf` 안의 NUL 로 끝나는 글이다(`buf` 가 살아 있는 동안 읽는다).
        return (!ptr.is_null())
            .then(|| OsStr::from_bytes(unsafe { CStr::from_ptr(ptr) }.to_bytes()).to_owned());
    }
}

fn home_from_passwd() -> PathBuf {
    passwd_field(|e| e.pw_dir).map_or_else(|| PathBuf::from("/"), PathBuf::from)
}

fn shell_from_passwd() -> OsString {
    passwd_field(|e| e.pw_shell)
        .filter(|shell| access(Path::new(shell), libc::X_OK))
        .unwrap_or_else(|| "/bin/sh".into())
}

/// 우리가 연 PTY 의 master.
pub(crate) struct Master {
    fd: OwnedFd,
    took_writer: AtomicBool,
}

impl Master {
    pub(crate) fn resize(&self, size: PtySize) -> io::Result<()> {
        let ws = libc::winsize {
            ws_row: size.rows,
            ws_col: size.cols,
            ws_xpixel: size.pixel_width,
            ws_ypixel: size.pixel_height,
        };
        // SAFETY: winsize 하나를 읽는다.
        cvt(unsafe { libc::ioctl(self.fd.as_raw_fd(), libc::TIOCSWINSZ as _, &raw const ws) })
            .map(drop)
    }

    #[cfg(test)]
    pub(crate) fn get_size(&self) -> io::Result<PtySize> {
        // SAFETY: 0 으로 채운 winsize 를 커널이 채운다.
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        // SAFETY: winsize 하나를 쓴다.
        cvt(unsafe { libc::ioctl(self.fd.as_raw_fd(), libc::TIOCGWINSZ as _, &raw mut ws) })?;
        Ok(PtySize {
            rows: ws.ws_row,
            cols: ws.ws_col,
            pixel_width: ws.ws_xpixel,
            pixel_height: ws.ws_ypixel,
        })
    }

    /// 읽기 끝. fd 는 `F_DUPFD_CLOEXEC` 로 복제한다(`OwnedFd::try_clone`).
    pub(crate) fn try_clone_reader(&self) -> io::Result<Box<dyn Read + Send>> {
        Ok(Box::new(Reader(self.clone_file()?)))
    }

    /// 쓰기 끝. 한 번만 준다.
    pub(crate) fn take_writer(&self) -> io::Result<Box<dyn Write + Send>> {
        if self.took_writer.swap(true, Ordering::SeqCst) {
            return Err(io::Error::other("cannot take writer more than once"));
        }
        Ok(Box::new(Writer(self.clone_file()?)))
    }

    pub(crate) fn as_raw_fd(&self) -> Option<std::os::fd::RawFd> {
        Some(self.fd.as_raw_fd())
    }

    fn clone_file(&self) -> io::Result<std::fs::File> {
        Ok(std::fs::File::from(self.fd.try_clone()?))
    }
}

/// master 읽기. slave 쪽이 모두 닫히면 오는 EIO 는 EOF 다(portable-pty 와 같다).
struct Reader(std::fs::File);

impl Read for Reader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.0.read(buf) {
            Err(e) if e.raw_os_error() == Some(libc::EIO) => Ok(0),
            other => other,
        }
    }
}

/// master 쓰기. 버려질 때 셸에 `\n` + EOF 글자를 쓴다 — portable-pty 의 writer 와 같다(`Pty::end_known` 이 그것을 신호 뒤로 미룬다).
struct Writer(std::fs::File);

impl Write for Writer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        // SAFETY: 0 으로 채운 termios 를 커널이 채운다.
        let mut t: libc::termios = unsafe { std::mem::zeroed() };
        // SAFETY: termios 하나를 쓴다.
        if unsafe { libc::tcgetattr(self.0.as_raw_fd(), &raw mut t) } == 0 {
            let eof = t.c_cc[libc::VEOF];
            if eof != 0 {
                let _ = self.0.write_all(&[b'\n', eof]);
            }
        }
    }
}

/// 시험이 두 끝을 연 직후(크기를 주기 전)에 끼어든다 — 그 스레드에서만.
#[cfg(test)]
pub(crate) mod hooks {
    use std::cell::RefCell;

    thread_local! {
        static AFTER_OPEN: RefCell<Option<Box<dyn FnOnce()>>> = RefCell::new(None);
    }

    /// 이 스레드의 다음 PTY 열기에서 두 끝을 연 직후 `hook` 을 한 번 부른다.
    pub(crate) fn on_open(hook: impl FnOnce() + 'static) {
        AFTER_OPEN.with(|h| *h.borrow_mut() = Some(Box::new(hook)));
    }

    pub(super) fn after_open() {
        if let Some(hook) = AFTER_OPEN.with(|h| h.borrow_mut().take()) {
            hook();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::process::{Command, Stdio};
    use std::sync::mpsc;

    use super::{PASSWD_BUF_START, hooks, openpty, passwd_field_from};

    /// 버퍼가 모자라 `getpwuid_r` 이 `ERANGE` 로 실패하면 키워 다시 한다 — 한 바이트에서 시작해도 넉넉한 버퍼와 같은 항목을 읽는다.
    #[test]
    fn a_short_passwd_buffer_grows_and_retries() {
        let name = |start| passwd_field_from(start, |e| e.pw_name);
        let expected = name(PASSWD_BUF_START).expect("this user's passwd entry");
        assert_eq!(name(1), Some(expected));
    }

    /// 19-v1-plan V1-37: PTY 를 여는 동안 다른 스레드가 띄운 자식은 그 PTY 의 두 끝을 물려받지 않는다. 두 끝을 연 직후에 멈춰 서서
    /// 다른 스레드가 자식을 띄우고 거둘 때까지 기다린다 — portable-pty 처럼 열고 나서 `FD_CLOEXEC` 를 걸면 그 자식의 fd 에 터미널이
    /// 둘 보인다. 자식은 std 의 기본 띄우기(macOS 는 `posix_spawn`, 앱의 git · 로그인 셸 읽기와 같은 길)로 띄운다.
    #[test]
    fn a_child_started_while_a_pty_opens_does_not_inherit_it() {
        let (opened_tx, opened) = mpsc::channel::<()>();
        let (reaped_tx, reaped) = mpsc::channel::<()>();
        let other = std::thread::spawn(move || {
            opened.recv().unwrap();
            // 자식(sh)의 fd 중 터미널인 것의 번호. stdin · stdout · stderr 는 터미널이 아니다.
            let out = Command::new("/bin/sh")
                .args([
                    "-c",
                    "for n in $(ls /dev/fd); do [ -t \"$n\" ] && echo \"tty fd $n\"; done; echo done",
                ])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .unwrap();
            reaped_tx.send(()).unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        });
        hooks::on_open(move || {
            opened_tx.send(()).unwrap();
            reaped.recv().unwrap();
        });
        let size = portable_pty::PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        };
        let (_master, _slave) = openpty(size).unwrap();
        let seen = other.join().unwrap();
        assert_eq!(seen, "done\n", "the child inherited the pty");
    }
}
