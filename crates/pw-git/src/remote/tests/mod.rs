//! fetch · pull · push 시험(13-m2-plan.md M2-09 완료 기준의 원격 쪽). 원격은 시험 저장소 옆의 로컬 bare 저장소(`file://`,
//! `crate::testing::remote`)이고, 원격을 몰래 움직이는 것은 다른 클론이다. 진짜 git 을 PATH 에 둔 가짜 로그인 셸로 돈다(unix).

mod cancel;
mod dialog;
mod fetch;
mod plan;
mod pull;
mod push;
mod scope;

use crate::testing::remote::Remote;
use crate::testing::write::{Window, WriteFixture};
use crate::write::GitPromptAnswer;

/// 미저장 확인에 바로 「진행」 으로 답하는 프로젝트 창.
fn proceed(f: &WriteFixture) -> Window {
    Window::open(&f.write, &f.project, |_| Some(GitPromptAnswer::Proceed))
}

/// 원격(`origin`)이 있는 신뢰한 프로젝트.
fn with_remote() -> (WriteFixture, Remote) {
    let f = WriteFixture::new(true);
    let remote = f.repo.add_bare_remote("origin");
    (f, remote)
}

/// 원격이 답하지 않는 원격 명령(pull · fetch · push) — 가짜 `ssh`(`core.sshCommand`)가 자기 pid 를 적고 오래 잔다. 돌려주는 것은 pid 파일.
pub(super) fn hanging_remote(f: &WriteFixture) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let pid = f.repo.base().join("ssh.pid");
    let ssh = f.repo.base().join("fake-ssh");
    std::fs::write(
        &ssh,
        format!("#!/bin/sh\necho $$ > '{}'\nexec sleep 30\n", pid.display()),
    )
    .unwrap();
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
    f.repo
        .git(&["remote", "add", "origin", "ssh://example.invalid/repo.git"]);
    f.repo
        .git(&["config", "core.sshCommand", &ssh.display().to_string()]);
    f.repo.git(&["config", "branch.main.remote", "origin"]);
    f.repo
        .git(&["config", "branch.main.merge", "refs/heads/main"]);
    pid
}

pub(super) async fn until_ssh_runs(pid: &std::path::Path) -> i32 {
    until("the remote helper runs", || {
        std::fs::read_to_string(pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    std::fs::read_to_string(pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

/// `ready` 가 참이 될 때까지(10초 상한) 기다린다.
pub(super) async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !ready() {
        assert!(std::time::Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

pub(super) fn alive(pid: i32) -> bool {
    // SAFETY: kill(2) 에 신호 0 은 프로세스가 있는지만 본다.
    unsafe { libc::kill(pid, 0) == 0 }
}
