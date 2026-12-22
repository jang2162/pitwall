//! 통합 시험 여럿이 함께 쓰는 것.

use std::io::Write as _;
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};

const CONFIG: &str = "schema = 1\n[idle]\nexit_after = \"10s\"\n[listen]\ninterfaces = []\n";

/// 데몬을 살아 있는 채 기동 중에 세워 둔다: `relay.toml` 을 FIFO 로 두면 데몬은 소켓을 열기 전에 그 읽기에서 멈춘다. [`Self::release`]
/// 가 설정을 써 주면 이어서 뜬다. 놓지 않고 버리면(실패한 시험) 틀린 설정을 줘 데몬을 끝낸다.
pub struct HeldDaemon {
    config: PathBuf,
    released: bool,
}

impl HeldDaemon {
    pub fn new(config: PathBuf) -> Self {
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        let _ = std::fs::remove_file(&config);
        let path = std::ffi::CString::new(config.as_os_str().as_bytes()).unwrap();
        // SAFETY: NUL 로 끝나는 경로 하나를 넘긴다.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        Self {
            config,
            released: false,
        }
    }

    /// 데몬이 읽기를 기다렸다가 설정을 준다.
    pub fn release(mut self) {
        let mut fifo = std::fs::OpenOptions::new()
            .write(true)
            .open(&self.config)
            .unwrap();
        fifo.write_all(CONFIG.as_bytes()).unwrap();
        drop(fifo);
        replace(&self.config, CONFIG);
        self.released = true;
    }
}

impl Drop for HeldDaemon {
    fn drop(&mut self) {
        if self.released {
            return;
        }
        const WRONG: &str = "the test failed";
        // 이미 읽고 있는 데몬에는 FIFO 로, 아직 열지 않은 데몬에는 보통 파일로 준다. 읽는 쪽이 없으면 열기가 곧바로 실패한다.
        let fifo = std::fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&self.config);
        replace(&self.config, WRONG);
        if let Ok(mut fifo) = fifo {
            let _ = fifo.write_all(WRONG.as_bytes());
        }
    }
}

fn replace(config: &Path, text: &str) {
    let next = config.with_extension("next");
    let _ = std::fs::write(&next, text);
    let _ = std::fs::rename(&next, config);
}
