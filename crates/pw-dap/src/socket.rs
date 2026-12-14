//! 소켓 경로로 말하는 어댑터의 자리와 붙기(17-m6-plan.md M6-15 ④ — 리뷰 F1, 메인 판정: 포트 대신 소켓 경로).
//!
//! 포트(`127.0.0.1`)는 다른 기기만 막는다 — 같은 기기의 다른 사용자는 그 포트에 붙을 수 있고, Pitwall 이 빈 포트를 고른 뒤 어댑터가
//! 묶기 전에 다른 프로세스가 먼저 묶으면 Pitwall 이 그 상대에 붙는다. 소켓 경로는 둘 다 막는다:
//!
//! - **unix** — 세션 나무마다 임시 폴더 안에 **새로** 만든 `0700` 폴더(이미 있으면 만들지 않고 실패한다 — 남이 미리 만든 폴더를 쓰지
//!   않는다) 안의 소켓. 다른 사용자는 그 폴더에 들어오지도, 소켓을 미리 만들지도 못한다. 붙은 뒤 상대가 어댑터의 프로세스 그룹
//!   (어댑터 pid 가 그룹 id)이고 같은 사용자인지 다시 본다 — 아니면 붙지 않는다.
//! - **Windows** — `\\.\pipe\pitwall-dap-<임의 값>` named pipe. 파이프 이름 공간은 기기 전체라 폴더 권한 같은 울타리가 없다 — 붙은 뒤
//!   그 파이프의 서버 프로세스(`GetNamedPipeServerProcessId`)가 어댑터 pid 인지 본다. 이 길은 CI 의 Windows 빌드로만 확인했다.

use std::io;
use std::path::{Path, PathBuf};

use tokio::io::{AsyncRead, AsyncWrite};

/// 읽기 · 쓰기 반쪽.
pub(crate) type Halves = (
    Box<dyn AsyncRead + Unpin + Send>,
    Box<dyn AsyncWrite + Unpin + Send>,
);

/// 세션 나무 하나의 소켓 자리. 뿌리 세션이 끝나면([`Self::remove`]) · 버리면 폴더째 지운다(unix).
///
/// 앱이 끝날 때(`RunEvent::Exit` 뒤 `std::process::exit`) · 죽을 때는 Drop 이 돌지 않아 폴더가 남는다. 그래서 폴더에 만든 프로세스의
/// pid([`OWNER_FILE`])를 적어 두고, 다음에 자리를 만들 때 그 프로세스가 없는 폴더를 지운다([`sweep_stale`]).
#[derive(Debug)]
pub(crate) struct SocketPath {
    path: PathBuf,
    #[cfg(unix)]
    dir: PathBuf,
}

impl SocketPath {
    /// 새 자리를 만든다.
    pub(crate) fn new() -> io::Result<Self> {
        #[cfg(unix)]
        {
            let base = std::env::temp_dir();
            sweep_stale(&base);
            let mut last = None;
            for _ in 0..8 {
                match Self::in_dir(base.join(format!("{PREFIX}{}", unique()))) {
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => last = Some(e),
                    other => return other,
                }
            }
            Err(last.unwrap_or_else(|| io::Error::other("cannot make a socket folder")))
        }
        #[cfg(windows)]
        {
            Ok(Self {
                path: PathBuf::from(format!(r"\\.\pipe\pitwall-dap-{}", unique())),
            })
        }
        #[cfg(not(any(unix, windows)))]
        {
            Err(io::Error::other("socket adapters are not supported here"))
        }
    }

    /// `dir` 을 `0700` 으로 **새로** 만들고 그 안의 소켓 자리(이미 있으면 `AlreadyExists`). 폴더에 이 프로세스의 pid 를 적는다.
    #[cfg(unix)]
    pub(crate) fn in_dir(dir: PathBuf) -> io::Result<Self> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
        // umask 는 권한을 줄이기만 하지만, 뜻을 그대로 남기려고 한 번 더 정한다.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        let socket = Self {
            path: dir.join("dap.sock"),
            dir,
        };
        // 임시 이름에 다 쓴 뒤 바꿔 단다 — [`sweep_stale`] 가 쓰는 도중의 파일(비었거나 숫자가 덜 적힌)을 읽지 않는다. 적지 못하면
        // 버려지며 폴더를 지운다(`?` 가 `socket` 을 버린다).
        let writing = socket.dir.join(OWNER_WRITING);
        std::fs::write(&writing, std::process::id().to_string())?;
        std::fs::rename(&writing, socket.dir.join(OWNER_FILE))?;
        Ok(socket)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// 폴더를 지금 지운다(뿌리 세션이 끝났을 때 — 나무를 쥔 쪽이 값을 늦게 버려도 남지 않게). 두 번 불러도 된다.
    pub(crate) fn remove(&self) {
        #[cfg(unix)]
        {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

/// 소켓 폴더 이름의 앞부분(`<임시 폴더>/pw-dap-<임의 값>`).
#[cfg(unix)]
const PREFIX: &str = "pw-dap-";
/// 소켓 폴더 안에 만든 프로세스의 pid 를 적는 파일.
#[cfg(unix)]
pub(crate) const OWNER_FILE: &str = "owner.pid";
/// [`OWNER_FILE`] 을 다 쓰기 전의 이름.
#[cfg(unix)]
const OWNER_WRITING: &str = "owner.pid.writing";

/// `base` 바로 아래의 소켓 폴더 중 만든 프로세스가 없는 것을 지운다. 지우는 것은 이 사용자의 진짜 폴더(링크가 아닌)이고
/// [`OWNER_FILE`] 의 pid 가 없는 것(`kill(pid, 0)` 이 `ESRCH`)뿐이다 — pid 파일이 없으면(만드는 중 · 옛 판의 폴더) · 읽지 못하면
/// · 그 pid 가 살아 있거나 다른 사용자의 것이면 둔다. pid 가 다른 프로세스에 다시 쓰였으면 남을 뿐 지우지는 않는다.
#[cfg(unix)]
pub(crate) fn sweep_stale(base: &Path) {
    use std::os::unix::fs::MetadataExt;
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    // SAFETY: getuid(2) 는 실패하지 않는다.
    let me = unsafe { libc::getuid() };
    for entry in entries.flatten() {
        if !entry.file_name().to_string_lossy().starts_with(PREFIX) {
            continue;
        }
        let dir = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&dir) else {
            continue;
        };
        if !meta.is_dir() || meta.uid() != me {
            continue;
        }
        let Some(pid) = std::fs::read_to_string(dir.join(OWNER_FILE))
            .ok()
            .and_then(|p| p.trim().parse::<libc::pid_t>().ok())
            .filter(|&pid| pid > 0)
        else {
            continue;
        };
        // SAFETY: kill(2) 에 신호 0 은 프로세스가 있는지만 본다.
        let gone = unsafe { libc::kill(pid, 0) } != 0
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
        if gone {
            tracing::debug!(target: "pw_dap", dir = %dir.display(), pid, "removed a socket folder its process left behind");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

impl Drop for SocketPath {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

/// 이름에 넣을 임의 값(맞히기 어렵게 — 프로세스 · 시각 · 차례를 섞은 해시 둘).
fn unique() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let mut parts = [0u64; 2];
    for part in &mut parts {
        let mut h = RandomState::new().build_hasher();
        h.write_u32(std::process::id());
        h.write_u128(nanos);
        h.write_u64(n);
        *part = h.finish();
    }
    format!("{:016x}{:016x}", parts[0], parts[1])
}

/// 붙기 한 번의 결과.
pub(crate) enum Attempt {
    Connected(Halves),
    /// 아직 열리지 않았다(다시 해 본다).
    NotYet(io::Error),
    /// 열렸으나 상대가 어댑터가 아니다(다시 하지 않는다).
    Impostor(String),
}

/// `path` 에 한 번 붙어 본다. 상대는 `adapter_pid` 의 어댑터여야 한다(머리 주석).
pub(crate) async fn connect_once(path: &Path, adapter_pid: Option<u32>) -> Attempt {
    #[cfg(unix)]
    {
        let stream = match tokio::net::UnixStream::connect(path).await {
            Ok(stream) => stream,
            Err(e) => return Attempt::NotYet(e),
        };
        if let Err(why) = check_unix_peer(&stream, adapter_pid) {
            return Attempt::Impostor(why);
        }
        let (read, write) = stream.into_split();
        Attempt::Connected((Box::new(read), Box::new(write)))
    }
    #[cfg(windows)]
    {
        let client = match tokio::net::windows::named_pipe::ClientOptions::new().open(path) {
            Ok(client) => client,
            Err(e) => return Attempt::NotYet(e),
        };
        if let Err(why) = check_pipe_server(&client, adapter_pid) {
            return Attempt::Impostor(why);
        }
        let (read, write) = tokio::io::split(client);
        Attempt::Connected((Box::new(read), Box::new(write)))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (path, adapter_pid);
        Attempt::Impostor("socket adapters are not supported here".to_owned())
    }
}

/// 상대가 같은 사용자이고 어댑터의 프로세스 그룹 안인가.
#[cfg(unix)]
fn check_unix_peer(
    stream: &tokio::net::UnixStream,
    adapter_pid: Option<u32>,
) -> Result<(), String> {
    let cred = stream
        .peer_cred()
        .map_err(|e| format!("cannot read the socket peer: {e}"))?;
    // SAFETY: geteuid(2) 는 늘 성공하고 메모리를 건드리지 않는다.
    let me = unsafe { libc::geteuid() };
    if cred.uid() != me {
        return Err(format!(
            "the socket is served by another user (uid {})",
            cred.uid()
        ));
    }
    let (Some(peer), Some(adapter)) = (cred.pid(), adapter_pid) else {
        return Err("cannot tell which process serves the socket".to_owned());
    };
    // SAFETY: getpgid(2) 는 그 pid 의 그룹 id 를 읽을 뿐이다(없으면 -1).
    let group = unsafe { libc::getpgid(peer) };
    if i64::from(group) != i64::from(adapter) {
        return Err(format!(
            "the socket is served by process {peer}, which is not the debug adapter {adapter}"
        ));
    }
    Ok(())
}

/// 파이프의 서버 프로세스가 어댑터인가.
#[cfg(windows)]
fn check_pipe_server(
    client: &tokio::net::windows::named_pipe::NamedPipeClient,
    adapter_pid: Option<u32>,
) -> Result<(), String> {
    use std::os::windows::io::AsRawHandle;

    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
    let mut server: u32 = 0;
    // SAFETY: 살아 있는 파이프 핸들과 u32 하나를 넘긴다.
    let ok = unsafe { GetNamedPipeServerProcessId(client.as_raw_handle() as _, &mut server) };
    if ok == 0 {
        return Err(format!(
            "cannot read the pipe's server process: {}",
            io::Error::last_os_error()
        ));
    }
    match adapter_pid {
        Some(adapter) if adapter == server => Ok(()),
        _ => Err(format!(
            "the pipe is served by process {server}, which is not the debug adapter"
        )),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// 소켓 폴더는 이 사용자만 들어가는 `0700` 이고, 이미 있는 폴더(남이 미리 만든 것)는 쓰지 않는다. 버리면 지운다.
    #[test]
    fn the_socket_folder_is_private_and_never_reused() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("taken");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        let err = SocketPath::in_dir(dir.clone()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(
            std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o777,
            "a folder someone else made is left alone"
        );
        let fresh = SocketPath::new().unwrap();
        let folder = fresh.path().parent().unwrap().to_path_buf();
        assert_eq!(
            std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777,
            0o700
        );
        // unix 소켓 경로 상한(macOS 104 바이트) 안.
        assert!(
            fresh.path().as_os_str().len() < 104,
            "{}",
            fresh.path().display()
        );
        assert_eq!(
            std::fs::read_to_string(folder.join(OWNER_FILE)).unwrap(),
            std::process::id().to_string()
        );
        assert!(!folder.join(OWNER_WRITING).exists());
        drop(fresh);
        assert!(!folder.exists());
    }

    /// 만든 프로세스가 없는 소켓 폴더만 지운다 — 살아 있는 프로세스의 것, pid 파일이 없는 것, 이름이 다른 것, 링크는 둔다.
    #[test]
    fn a_socket_folder_whose_process_is_gone_is_swept() {
        let base = tempfile::tempdir().unwrap();
        let folder = |name: &str, owner: Option<String>| {
            let dir = base.path().join(name);
            std::fs::create_dir(&dir).unwrap();
            std::fs::write(dir.join("dap.sock"), "").unwrap();
            if let Some(pid) = owner {
                std::fs::write(dir.join(OWNER_FILE), pid).unwrap();
            }
            dir
        };
        // 끝나고 거둔 자식의 pid — 그 사이 다른 프로세스가 받았으면 살아 있는 것으로 보여 이 시험이 실패한다(드물다).
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let dead = child.id();
        child.wait().unwrap();
        let gone = folder("pw-dap-gone", Some(dead.to_string()));
        let live = folder("pw-dap-live", Some(std::process::id().to_string()));
        // 다른 사용자의 살아 있는 프로세스: pid 1(launchd · init)은 root 의 것이라 root 가 아니면 `kill(1, 0)` 이 `EPERM` 이다 — 없는
        // 것(`ESRCH`)이 아니므로 둔다. root 로 돌면 `kill` 이 성공해 역시 둔다. 폴더 주인의 uid 검사는 이 시험이 지키지 못한다 — 다른
        // 사용자의 폴더는 root 없이 만들 수 없다.
        let root = folder("pw-dap-root", Some("1".to_owned()));
        let unowned = folder("pw-dap-unowned", None);
        let other = folder("other-gone", Some(dead.to_string()));
        let target = folder("target", Some(dead.to_string()));
        let link = base.path().join("pw-dap-link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        sweep_stale(base.path());
        assert!(!gone.exists(), "a folder its process left behind stays");
        for kept in [&live, &root, &unowned, &other, &target] {
            assert!(kept.join("dap.sock").exists(), "{}", kept.display());
        }
        assert!(
            std::fs::symlink_metadata(&link).is_ok(),
            "a link was removed"
        );
    }
}
