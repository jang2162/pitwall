//! pull: fast-forward merge, pull --rebase 충돌이면 진행 중 작업이 rebase 이고 continue · abort 가 된다, merge 충돌, upstream 없는
//! pull 은 git 의 원문.

use std::fs;

use super::super::*;
use super::{proceed, with_remote};
use crate::methods::RepoOperation;
use crate::testing::write::WriteFixture;
use crate::write::OperationAction;

/// 원격 `main` 과 이 저장소가 `same.txt` 를 서로 다르게 고친다. 이 저장소는 원격의 것을 아직 모른다.
fn conflicting(f: &WriteFixture, remote: &crate::testing::remote::Remote) -> (String, String) {
    let other = f.repo.clone_remote(remote, "other");
    let theirs = f.repo.push_from(&other, "main", "same.txt", "theirs\n");
    let ours = f.repo.commit_file("same.txt", "ours\n", "ours");
    (theirs, ours)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pull_fast_forwards_to_the_upstream() {
    let (f, remote) = with_remote();
    let other = f.repo.clone_remote(&remote, "other");
    let theirs = f.repo.push_from(&other, "main", "new.txt", "new\n");
    let window = proceed(&f);
    let pulled = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Merge,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        (pulled.operation, pulled.stopped),
        (None, false),
        "nothing in progress"
    );
    assert_eq!(f.repo.head(), theirs);
    assert_eq!(
        window.seen().len(),
        1,
        "a pull asks about the whole work tree first"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflicting_pull_rebase_stops_in_a_rebase_that_continues() {
    let (f, remote) = with_remote();
    let (theirs, _) = conflicting(&f, &remote);
    let _window = proceed(&f);
    let pulled = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Rebase,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(pulled.stopped);
    let info = pulled.operation.expect("a rebase is in progress");
    assert_eq!(info.kind, RepoOperation::Rebase);
    assert_eq!(info.onto.as_deref(), Some(theirs.as_str()));
    assert_eq!(
        f.write
            .operation(&f.project, None)
            .await
            .unwrap()
            .map(|o| o.kind),
        Some(RepoOperation::Rebase)
    );

    // 충돌을 풀고 계속한다(M2-06 의 `git.operation.continue`).
    fs::write(f.repo.root().join("same.txt"), "resolved\n").unwrap();
    f.repo.git(&["add", "same.txt"]);
    let done = f
        .write
        .act(f.caller(), &f.project, None, OperationAction::Continue)
        .await
        .unwrap();
    assert_eq!((done.operation, done.stopped), (None, false));
    assert_eq!(f.repo.rev_parse("HEAD~1"), theirs);
    assert_eq!(
        fs::read_to_string(f.repo.root().join("same.txt")).unwrap(),
        "resolved\n"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflicting_pull_rebase_aborts_back_to_where_it_was() {
    let (f, remote) = with_remote();
    let (_, ours) = conflicting(&f, &remote);
    let _window = proceed(&f);
    let pulled = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Rebase,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        pulled.operation.map(|o| o.kind),
        Some(RepoOperation::Rebase)
    );
    let done = f
        .write
        .act(f.caller(), &f.project, None, OperationAction::Abort)
        .await
        .unwrap();
    assert_eq!(done.operation, None);
    assert_eq!(f.repo.head(), ours);
    assert_eq!(
        f.repo.git(&["symbolic-ref", "--short", "HEAD"]).trim(),
        "main"
    );
    assert_eq!(
        fs::read_to_string(f.repo.root().join("same.txt")).unwrap(),
        "ours\n"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflicting_pull_merge_stops_in_a_merge() {
    let (f, remote) = with_remote();
    let (theirs, _) = conflicting(&f, &remote);
    let _window = proceed(&f);
    let pulled = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Merge,
        Some("origin".into()),
        Some("main".into()),
    )
    .await
    .unwrap();
    assert!(pulled.stopped);
    let info = pulled.operation.expect("a merge is in progress");
    assert_eq!(info.kind, RepoOperation::Merge);
    assert_eq!(info.heads, [theirs]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pull_without_an_upstream_shows_the_git_text() {
    let (f, _remote) = with_remote();
    f.repo.git(&["checkout", "--quiet", "-b", "lonely"]);
    let _window = proceed(&f);
    let e = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Merge,
        None,
        None,
    )
    .await
    .unwrap_err();
    let WriteError::Failed { stderr, .. } = &e else {
        panic!("expected a git failure, got {e:?}");
    };
    assert!(!stderr.is_empty());
    assert_eq!(f.write.operation(&f.project, None).await.unwrap(), None);
    // 원격 없이 브랜치만 주면 git 을 띄우기 전에 거절한다.
    let e = pull(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        GitPullMode::Merge,
        None,
        Some("main".into()),
    )
    .await
    .unwrap_err();
    assert_eq!(RpcError::from(e).code, pw_rpc::code::INVALID_PARAMS);
}

/// 원격이 답하지 않는 pull — 가짜 `ssh`(`core.sshCommand`)가 자기 pid 를 적고 오래 잔다. 돌려주는 것은 pid 파일.
fn hanging_remote(f: &WriteFixture) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let pid = f.repo.base().join("ssh.pid");
    let ssh = f.repo.base().join("fake-ssh");
    fs::write(
        &ssh,
        format!("#!/bin/sh\necho $$ > '{}'\nexec sleep 30\n", pid.display()),
    )
    .unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
    f.repo
        .git(&["remote", "add", "origin", "ssh://example.invalid/repo.git"]);
    f.repo
        .git(&["config", "core.sshCommand", &ssh.display().to_string()]);
    f.repo.git(&["config", "branch.main.remote", "origin"]);
    f.repo
        .git(&["config", "branch.main.merge", "refs/heads/main"]);
    pid
}

async fn until_ssh_runs(pid: &std::path::Path) -> i32 {
    until("the remote helper runs", || {
        fs::read_to_string(pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    fs::read_to_string(pid).unwrap().trim().parse().unwrap()
}

/// `ready` 가 참이 될 때까지(10초 상한) 기다린다.
async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !ready() {
        assert!(std::time::Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

fn alive(pid: i32) -> bool {
    // SAFETY: kill(2) 에 신호 0 은 프로세스가 있는지만 본다.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// 실기 3회차 O-10: 업데이트 다이얼로그의 [취소](그 호출의 `request.cancel`)는 그 머신의 git 을 끝낸다. 부른 연결이 닫힌 것(창이
/// 닫힘 · 활성 체크아웃을 바꿔 그 머신 연결이 닫힘)은 git 을 끝내지 않는다 — 쓰기는 끝까지 간다(`write` 머리 주석 4).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_caller_cancelling_git_pull_ends_git_but_a_closed_connection_does_not() {
    use pw_core::{Host, LocalHost};
    use pw_rpc::{Caller, Role};
    use serde_json::json;
    use std::time::Duration;

    let f = WriteFixture::new(true);
    let pid_file = hanging_remote(&f);
    let _window = proceed(&f);
    let write = std::sync::Arc::clone(&f.write);
    let host = LocalHost::builder("local")
        .methods(move |router| crate::remote::register(router, write))
        .build();
    let connect = || {
        host.connect(Caller {
            role: Role::Owner,
            scope: f.caller(),
            window: None,
        })
    };
    let pull = json!({"jsonrpc": "2.0", "id": 1, "method": "git.pull",
        "params": {"projectId": f.project, "mode": "merge"}});

    // 부른 쪽의 취소: git(과 그 원격 도우미)이 끝나고 Task 도 끝난다.
    let connection = connect().await.unwrap();
    connection.sink.send(pull.clone());
    let helper = until_ssh_runs(&pid_file).await;
    assert_eq!(f.tasks.running(Some(&f.project)).len(), 1);
    connection
        .sink
        .send(json!({"jsonrpc": "2.0", "method": "request.cancel", "params": {"id": 1}}));
    until("git and its helper end", || !alive(helper)).await;
    until("the write's task ends", || {
        f.tasks.running(Some(&f.project)).is_empty()
    })
    .await;

    // 연결이 닫힘: git 은 계속 돈다(그 Task 를 사람이 취소하는 길은 남는다).
    fs::remove_file(&pid_file).unwrap();
    let connection = connect().await.unwrap();
    connection.sink.send(pull);
    let helper = until_ssh_runs(&pid_file).await;
    drop(connection);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(alive(helper), "closing the connection ended git");
    assert_eq!(f.tasks.running(Some(&f.project)).len(), 1);
    let task = f.tasks.running(Some(&f.project))[0].task_id;
    assert!(f.tasks.cancel(task));
    until("git ends", || !alive(helper)).await;
}
