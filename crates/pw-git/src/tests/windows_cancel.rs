//! Windows: 취소한 git 은 Job 안의 프로세스가 모두 끝난 뒤에 돌아온다(19-v1-plan 「병합 뒤 남은 것」 — ci-v1b 보고서). Windows 의
//! 취소는 신호 없이 Job 을 끝내고(`TerminateJobObject` 는 끝내기를 시작만 한다), git 을 거둔 뒤에도 그 자식(`git-remote-https` 등)이
//! 아직 살아 파일을 쥐고 있을 수 있다 — 그러면 바로 뒤의 잠금 지우기(`pw_sync::repo`)나 다음 git 이 공유 위반으로 실패한다.
//!
//! 가짜 git 은 PowerShell 이다: 자식 PowerShell 을 띄우고 그 자식이 파일 하나를 배타(`FileShare.None`)로 연 채 버틴다. 취소가 돌아온
//! 그 자리에서 그 파일을 지울 수 있어야 한다. git 대신 쓰는 프로그램이라 실행기의 버전 판정(`crate::Git::command`)을 거치지 않고
//! [`cli::GitCommand::new`] 로 직접 만든다.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use tokio_util::sync::CancellationToken;

use crate::cli::{self, Access, RunError};

/// 자식이 쥐는 파일과 자식이 그 파일을 연 뒤에 만드는 표식(작업 디렉터리 기준).
const HELD: &str = "held.lock";
const READY: &str = "ready";

fn powershell() -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    PathBuf::from(root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe")
}

#[test]
fn a_cancelled_git_returns_once_its_children_have_let_go_of_their_files() {
    let dir = tempfile::tempdir().unwrap();
    let child = format!(
        "$f = [IO.File]::Open('{HELD}', 'OpenOrCreate', 'ReadWrite', 'None'); New-Item '{READY}' | Out-Null; Start-Sleep 120"
    );
    // 자식은 같은 Job 에 든다(Start-Process 는 Job 을 벗어나지 않는다). 부모(가짜 git)는 자식보다 먼저 거둬진다.
    let script = format!(
        "Start-Process -FilePath '{}' -NoNewWindow -ArgumentList '-NoProfile -NonInteractive -Command \"{}\"'; Start-Sleep 120",
        powershell().display(),
        child.replace('\'', "''"),
    );
    let command = cli::GitCommand::new(
        powershell(),
        dir.path().to_path_buf(),
        std::env::vars_os().collect(),
        Access::Write,
    )
    .args(["-NoProfile", "-NonInteractive", "-Command", script.as_str()]);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let cancel = CancellationToken::new();
    let token = cancel.clone();
    let running = rt.spawn(async move { command.output(&token).await });
    let deadline = Instant::now() + Duration::from_secs(60);
    while !dir.path().join(READY).exists() {
        assert!(
            Instant::now() < deadline,
            "the fake git's child did not open the file"
        );
        assert!(
            !running.is_finished(),
            "the fake git ended: {:?}",
            rt.block_on(running)
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    // 자식이 정말 쥐고 있다 — 지울 수 없다.
    assert!(std::fs::remove_file(dir.path().join(HELD)).is_err());
    cancel.cancel();
    assert_eq!(
        rt.block_on(running).unwrap().unwrap_err(),
        RunError::Cancelled
    );
    // 기다리지 않으면 자식이 아직 끝나는 중이라 공유 위반이다.
    std::fs::remove_file(dir.path().join(HELD))
        .expect("the cancelled git's child still holds the file");
}
