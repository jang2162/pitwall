//! fetch · push 의 [취소](19-v1-plan.md V1-01 — `git.pull` 의 O-10 과 같은 꼴): 부른 쪽의 `request.cancel` 은 git 을 끝내고, 부른
//! 연결이 닫힌 것은 끝내지 않는다. push 는 팩을 보내기 시작한 뒤(되돌릴 수 없는 지점)의 취소가 git 을 끝내지 않는다 — 끝까지 보내
//! 그 결과로 답하고 다시 읽은 원격 ref 를 싣는다.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pw_core::{Host, LocalHost};
use pw_rpc::{Caller, Role};
use serde_json::{Value, json};

use pw_core::bus::{Filter, Received};
use pw_core::task::{TOPIC_FINISHED, TaskFinishedEvent, TaskStatus};

use super::{alive, hanging_remote, proceed, until, until_ssh_runs};
use crate::testing::write::WriteFixture;

fn host(f: &WriteFixture) -> LocalHost {
    let write = std::sync::Arc::clone(&f.write);
    LocalHost::builder("local")
        .methods(move |router| crate::remote::register(router, write))
        .build()
}

async fn connect(host: &LocalHost, f: &WriteFixture) -> pw_core::Connection {
    host.connect(Caller {
        role: Role::Owner,
        scope: f.caller(),
        window: None,
    })
    .await
    .unwrap()
}

fn request(method: &str, f: &WriteFixture) -> Value {
    json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": {"projectId": f.project}})
}

fn cancel_request() -> Value {
    json!({"jsonrpc": "2.0", "method": "request.cancel", "params": {"id": 1}})
}

/// 응답 `id: 1` 을 기다린다.
async fn answer(connection: &mut pw_core::Connection) -> Value {
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), connection.source.recv())
            .await
            .expect("no answer in time")
            .expect("connection closed");
        if frame["id"] == json!(1) {
            return frame;
        }
    }
}

/// 원격이 답하지 않는 `method` 를 부른 쪽이 취소하면 git(과 원격 도우미) · Task 가 끝나고, 연결을 닫으면 끝나지 않는다.
/// 두 취소 모두 Task 는 「취소됨」 으로 끝난다(실패 알림이 뜨지 않는다 — push 는 막은 Task 를 `end_cancelled` 로 끝낸다).
async fn caller_cancel_ends_but_a_closed_connection_does_not(method: &str) {
    let f = WriteFixture::new(true);
    let pid_file = hanging_remote(&f);
    let _window = proceed(&f);
    let host = host(&f);
    let mut finished = f.bus.subscribe(Filter::all().topics([TOPIC_FINISHED]));

    let mut connection = connect(&host, &f).await;
    connection.sink.send(request(method, &f));
    let helper = until_ssh_runs(&pid_file).await;
    let running = f.tasks.running(Some(&f.project));
    assert_eq!(running.len(), 1);
    let first = running[0].task_id;
    connection.sink.send(cancel_request());
    assert_eq!(
        answer(&mut connection).await["error"]["code"],
        json!(pw_rpc::code::CANCELLED)
    );
    until("git and its helper end", || !alive(helper)).await;
    until("the write's task ends", || {
        f.tasks.running(Some(&f.project)).is_empty()
    })
    .await;
    assert_eq!(
        finished_status(&mut finished, first).await,
        TaskStatus::Cancelled,
        "the caller's cancel ends the {method} task as cancelled"
    );

    fs::remove_file(&pid_file).unwrap();
    let connection = connect(&host, &f).await;
    connection.sink.send(request(method, &f));
    let helper = until_ssh_runs(&pid_file).await;
    drop(connection);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(alive(helper), "closing the connection ended git {method}");
    let running = f.tasks.running(Some(&f.project));
    assert_eq!(running.len(), 1);
    assert!(f.tasks.cancel(running[0].task_id));
    until("git ends", || !alive(helper)).await;
    assert_eq!(
        finished_status(&mut finished, running[0].task_id).await,
        TaskStatus::Cancelled,
        "the task cancel ends the {method} task as cancelled"
    );
}

/// `task` 의 `task.finished` 상태.
async fn finished_status(finished: &mut pw_core::bus::Subscription, task: u64) -> TaskStatus {
    loop {
        let Received::Event(event) = tokio::time::timeout(Duration::from_secs(10), finished.recv())
            .await
            .expect("no task.finished in time")
            .expect("bus closed")
        else {
            continue;
        };
        let event: TaskFinishedEvent = serde_json::from_value(event.payload.clone()).unwrap();
        if event.task_id == task {
            return event.status;
        }
    }
}

/// trace2 파일을 만들지 못하면 팩을 보내기 시작했는지 판정할 수 없다 — 멈춤 요청에도 git 을 끄지 않는다(리뷰 R6). 부른 쪽의 취소도
/// 같은 판정(`stop_requested`)을 지난다 — 여기서는 Task 취소로 본다(부른 쪽 취소는 끝난 뒤 이 답하지 않는 원격을 다시 읽는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_that_cannot_tell_whether_it_is_sending_does_not_stop_git() {
    crate::remote::NO_TRACE.store(true, std::sync::atomic::Ordering::Relaxed);
    let f = WriteFixture::new(true);
    let pid_file = hanging_remote(&f);
    let _window = proceed(&f);
    let host = host(&f);
    let mut connection = connect(&host, &f).await;
    connection.sink.send(request("git.push", &f));
    let helper = until_ssh_runs(&pid_file).await;
    let task = f.tasks.running(Some(&f.project))[0].task_id;
    assert!(f.tasks.cancel(task));
    until("the push says it can no longer be cancelled", || {
        f.tasks
            .running(Some(&f.project))
            .iter()
            .any(|t| t.task_id == task && !t.cancellable)
    })
    .await;
    assert!(alive(helper), "a cancel ended a push it could not judge");
    // 이 시험이 git 을 끝낸다(가짜 ssh 와 git 의 프로세스 그룹 전체) — git 은 그 실패로 끝나고 그것이 답이다(「취소됨」 이 아니다).
    // SAFETY: getpgid(2) · kill(2) 로 이 시험이 띄운 git 의 프로세스 그룹만 끝낸다.
    unsafe {
        let group = libc::getpgid(helper);
        assert!(group > 1);
        libc::kill(-group, libc::SIGKILL);
    }
    let answer = answer(&mut connection).await;
    assert_eq!(
        answer["error"]["code"],
        json!(crate::write::code::GIT_FAILED),
        "{answer}"
    );
}

/// 다시 읽은 뒤 · 끄기 전에 팩이 나간 경합(시험 스위치로 사건을 만든다): 끈 뒤 다시 읽어 시작을 보면 보냈는지 모른다 — 「취소됨」
/// (`-32002`)이 아니라 `2103` · `outcomeUnknown` 과 끈 직후 다시 읽은 원격으로 답한다(델타 리뷰 F1 판정).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_stopped_as_its_pack_starts_says_the_outcome_is_unknown() {
    crate::remote::PACK_START_POLL_MS.store(60_000, std::sync::atomic::Ordering::Relaxed);
    crate::remote::STOP_RACES_THE_PACK.store(true, std::sync::atomic::Ordering::Relaxed);
    let f = WriteFixture::new(true);
    let (hook_pid, release, _bare) = remote_that_holds_after_the_pack(&f, true);
    f.repo.commit_file("new.txt", "new\n", "new");
    let _window = proceed(&f);
    let host = host(&f);
    let mut connection = connect(&host, &f).await;
    connection.sink.send(request("git.push", &f));
    until("the remote holds the received pack", || {
        fs::read_to_string(&hook_pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    connection.sink.send(cancel_request());
    let answer = answer(&mut connection).await;
    release_and_until_the_hook_ends(&hook_pid, &release).await;
    let error = &answer["error"];
    assert_ne!(error["code"], json!(pw_rpc::code::CANCELLED), "{answer}");
    assert_eq!(
        error["code"],
        json!(crate::remote::code::PUSH_OUTCOME_UNKNOWN),
        "{answer}"
    );
    assert_eq!(error["data"]["reason"], json!("outcomeUnknown"));
    assert!(error["data"]["afterCancel"].is_object(), "{answer}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_caller_cancelling_git_fetch_ends_git_but_a_closed_connection_does_not() {
    caller_cancel_ends_but_a_closed_connection_does_not("git.fetch").await;
}

/// 붙는 중(ref 광고를 기다림 — 팩을 보내기 전)의 push 는 부른 쪽의 취소로 끝난다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_caller_cancelling_git_push_before_it_sends_ends_git_but_a_closed_connection_does_not()
{
    caller_cancel_ends_but_a_closed_connection_does_not("git.push").await;
}

/// 원격의 `pre-receive` 훅이 팩을 다 받은 뒤 멈춰 있는 push — 가짜 `ssh` 가 진짜 `git receive-pack` 을 bare 저장소에 돌린다. 훅은
/// 자기 pid 를 적고 `release` 파일이 생길 때까지(또는 시험 폴더가 지워질 때까지) 기다린 뒤 `accept` 면 받고 아니면 거절한다.
/// 돌려주는 것은 (훅의 pid 파일, release 파일, bare 저장소).
fn remote_that_holds_after_the_pack(f: &WriteFixture, accept: bool) -> (PathBuf, PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let executable = |path: &Path, body: String| {
        fs::write(path, body).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    };
    let base = f.repo.base();
    let bare = base.join("server.git");
    f.repo
        .git_in(base, &["init", "--bare", "--quiet", bare.to_str().unwrap()]);
    f.repo
        .git(&["push", "--quiet", bare.to_str().unwrap(), "main"]);
    let (hook_pid, release) = (base.join("hook.pid"), base.join("release"));
    executable(
        &bare.join("hooks/pre-receive"),
        format!(
            // 시험 폴더가 지워지면 훅도 끝난다 — 훅은 push 의 프로세스 그룹 밖(아래 가짜 ssh)에서 돌아 시험이 끝나도 남으므로,
            // `release` 를 보기 전에 폴더가 지워지면 영영 기다리는 고아가 된다(실패한 시험도 그렇다). 시험 프로세스가 죽으면
            // (SIGKILL · nextest 시한) 폴더도 남으므로 1200 번(0.05 초씩, 60 초 넘게) 본 뒤에는 거절하고 끝난다.
            "#!/bin/sh\ncat >/dev/null\necho $$ > '{}'\nn=0\nwhile [ -d '{}' ] && [ ! -f '{}' ]; do\n  n=$((n + 1)); [ $n -gt 1200 ] && exit 1\n  sleep 0.05\ndone\nexit {}\n",
            hook_pid.display(),
            base.display(),
            release.display(),
            if accept { 0 } else { 1 }
        ),
    );
    let ssh = base.join("fake-ssh");
    executable(
        &ssh,
        // 진짜 ssh 서버처럼 원격은 push 의 프로세스 그룹 밖에서 돌고 SIGPIPE 는 기본값이다 — push 를 끝내도 원격은 받은 팩으로
        // ref 를 바꿀 수 있다(리뷰 B1 의 실험 꼴). `hang-reads` 파일이 있으면 읽기(`ls-remote` 의 upload-pack)는 받기만 하고 답하지
        // 않는다 — 자기 pid 를 `read.pid` 에 적고 잔다.
        format!(
            "#!/bin/sh\ncase \"$*\" in *upload-pack*) if [ -f '{hang}' ]; then echo $$ > '{read_pid}'; exec sleep 60; fi;; esac\nexec perl -e 'setpgrp(0,0); $SIG{{PIPE}}=\"DEFAULT\"; exec @ARGV' git receive-pack '{bare}'\n",
            hang = base.join("hang-reads").display(),
            read_pid = base.join("read.pid").display(),
            bare = bare.display()
        ),
    );
    f.repo
        .git(&["remote", "add", "origin", "ssh://example.invalid/repo.git"]);
    f.repo
        .git(&["config", "core.sshCommand", &ssh.display().to_string()]);
    f.repo.git(&["config", "branch.main.remote", "origin"]);
    f.repo
        .git(&["config", "branch.main.merge", "refs/heads/main"]);
    (hook_pid, release, bare)
}

/// push 를 이미 끊은 뒤 훅을 풀고 훅이 끝날 때까지 기다린다 — push 의 답이 훅을 기다리지 않으므로, 기다리지 않고 끝내면 시험 폴더가
/// 훅의 다음 확인보다 먼저 지워질 수 있다(훅은 폴더가 지워진 것으로도 끝나지만 그 판정에 기대지 않는다).
async fn release_and_until_the_hook_ends(hook_pid: &Path, release: &Path) {
    let hook: i32 = fs::read_to_string(hook_pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    fs::write(release, "").unwrap();
    until("the remote hook ends", || !alive(hook)).await;
}

/// push 를 보내 원격 훅이 팩을 받고 멈추자마자(진행 문구 「보내는 중」 을 기다리지 않고) 취소한다. 판정이 폴링 값에 기대지 않는
/// 것을 보려고 폴링 간격을 1분으로 키운다 — 취소를 받은 그 자리에서 다시 읽어야 팩을 보내기 시작한 것을 안다(리뷰 B1). 취소가 git 을
/// 끝내지 않기로 정한 것(진행 문구)을 본 뒤 훅을 풀고 답을 돌려준다.
async fn cancel_after_the_pack(f: &WriteFixture, hook_pid: &Path, release: &Path) -> Value {
    crate::remote::PACK_START_POLL_MS.store(60_000, std::sync::atomic::Ordering::Relaxed);
    let _window = proceed(f);
    let host = host(f);
    let mut connection = connect(&host, f).await;
    connection.sink.send(request("git.push", f));
    until("the remote holds the received pack", || {
        fs::read_to_string(hook_pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    connection.sink.send(cancel_request());
    until("the push decides not to stop git", || {
        f.tasks
            .running(Some(&f.project))
            .iter()
            .any(|task| task.progress.message.as_deref() == Some(crate::remote::SENDING))
    })
    .await;
    fs::write(release, "").unwrap();
    answer(&mut connection).await
}

/// Task 목록의 [취소] 도 팩을 보내기 시작한 push 를 끝내지 않는다 — Task 는 「취소할 수 없음」 으로 보이고, 요청은 기록만 되어 행이
/// 남고 실제 결과(완료)로 끝난다(리뷰 F1 · 판정 — `pw_core::task` 의 막기).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_task_cancel_after_the_pack_starts_keeps_the_row_and_ends_with_the_result() {
    crate::remote::PACK_START_POLL_MS.store(60_000, std::sync::atomic::Ordering::Relaxed);
    let f = WriteFixture::new(true);
    let (hook_pid, release, bare) = remote_that_holds_after_the_pack(&f, true);
    let tip = f.repo.commit_file("new.txt", "new\n", "new");
    let mut finished = f.bus.subscribe(Filter::all().topics([TOPIC_FINISHED]));
    let _window = proceed(&f);
    let host = host(&f);
    let mut connection = connect(&host, &f).await;
    connection.sink.send(request("git.push", &f));
    until("the remote holds the received pack", || {
        fs::read_to_string(&hook_pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    let task = f.tasks.running(Some(&f.project))[0].task_id;
    assert!(f.tasks.cancel(task));
    until("the push says it can no longer be cancelled", || {
        f.tasks.running(Some(&f.project)).iter().any(|t| {
            t.task_id == task
                && !t.cancellable
                && t.progress.message.as_deref() == Some(crate::remote::SENDING)
        })
    })
    .await;
    fs::write(&release, "").unwrap();
    let answer = answer(&mut connection).await;
    assert_eq!(
        answer["result"]["remoteRef"],
        json!("refs/heads/main"),
        "{answer}"
    );
    assert_eq!(
        f.repo
            .git_in(&bare, &["rev-parse", "refs/heads/main"])
            .trim(),
        tip
    );
    let status = loop {
        let Received::Event(event) = tokio::time::timeout(Duration::from_secs(10), finished.recv())
            .await
            .expect("no task.finished in time")
            .expect("bus closed")
        else {
            continue;
        };
        let event: TaskFinishedEvent = serde_json::from_value(event.payload.clone()).unwrap();
        if event.task_id == task {
            break event.status;
        }
    };
    assert_eq!(
        status,
        TaskStatus::Completed,
        "the row ends with the push's own result"
    );
}

/// 팩을 보내기 시작한 뒤의 취소는 push 를 끝내지 않는다: 원격이 받은 것을 앱이 모르게 되지 않게 끝까지 보내고, 그 결과(보냄)로
/// 답하며 다시 읽은 원격 ref 를 싣는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_caller_cancel_after_the_pack_starts_does_not_end_git_push() {
    let f = WriteFixture::new(true);
    let (hook_pid, release, bare) = remote_that_holds_after_the_pack(&f, true);
    let tip = f.repo.commit_file("new.txt", "new\n", "new");
    let answer = cancel_after_the_pack(&f, &hook_pid, &release).await;
    let result = &answer["result"];
    assert_eq!(result["remoteRef"], json!("refs/heads/main"), "{answer}");
    assert_eq!(
        result["afterCancel"],
        json!({"remoteCommit": tip, "unread": null}),
        "the push says what the remote has after the cancel"
    );
    assert_eq!(
        f.repo
            .git_in(&bare, &["rev-parse", "refs/heads/main"])
            .trim(),
        tip
    );
}

/// 지점 뒤에 취소된 push 가 실패하면(원격이 거절) git 의 원문과 함께 다시 읽은 원격 ref(그대로인 것)를 싣는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_that_fails_after_a_late_cancel_says_what_the_remote_has() {
    let f = WriteFixture::new(true);
    let (hook_pid, release, _bare) = remote_that_holds_after_the_pack(&f, false);
    let before = f.repo.head();
    f.repo.commit_file("new.txt", "new\n", "new");
    let answer = cancel_after_the_pack(&f, &hook_pid, &release).await;
    let error = &answer["error"];
    assert_eq!(
        error["code"],
        json!(crate::write::code::GIT_FAILED),
        "{answer}"
    );
    assert_eq!(
        error["data"]["afterCancel"],
        json!({"remoteCommit": before, "unread": null})
    );
}

/// 취소 뒤 원격을 다시 읽는 `ls-remote` 는 답하지 않는 원격에서 시한(시험은 300ms 로 줄인다 — 기본 15 s)을 넘으면 그만둔다:
/// 「보냈는지 모름」(`2103`)이 시한 안에 돌아오고 `afterCancel.unread` 가 그렇다고 적으며, ls-remote(와 가짜 원격)는 남지 않는다.
/// 시한을 걷으면 가짜 원격이 60 s 자는 동안 답이 없어 시험 자체의 상한(`answer` 의 10 s)으로 실패한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reading_an_unresponsive_remote_after_a_cancel_gives_up_within_its_limit() {
    crate::remote::PACK_START_POLL_MS.store(60_000, std::sync::atomic::Ordering::Relaxed);
    crate::remote::STOP_RACES_THE_PACK.store(true, std::sync::atomic::Ordering::Relaxed);
    crate::remote::REMOTE_READ_LIMIT_MS.store(300, std::sync::atomic::Ordering::Relaxed);
    let f = WriteFixture::new(true);
    let (hook_pid, release, _bare) = remote_that_holds_after_the_pack(&f, true);
    fs::write(f.repo.base().join("hang-reads"), "").unwrap();
    let read_pid = f.repo.base().join("read.pid");
    f.repo.commit_file("new.txt", "new\n", "new");
    let _window = proceed(&f);
    let host = host(&f);
    let mut connection = connect(&host, &f).await;
    connection.sink.send(request("git.push", &f));
    until("the remote holds the received pack", || {
        fs::read_to_string(&hook_pid).is_ok_and(|p| p.ends_with('\n'))
    })
    .await;
    connection.sink.send(cancel_request());
    let answer = answer(&mut connection).await;
    release_and_until_the_hook_ends(&hook_pid, &release).await;
    let error = &answer["error"];
    assert_eq!(
        error["code"],
        json!(crate::remote::code::PUSH_OUTCOME_UNKNOWN),
        "{answer}"
    );
    assert_eq!(error["data"]["reason"], json!("outcomeUnknown"));
    assert_eq!(
        error["data"]["afterCancel"]["unread"],
        json!("the remote did not answer within 300ms"),
        "{answer}"
    );
    // 그 읽기의 가짜 원격(ls-remote 의 프로세스 그룹 안)이 끝났다 — ls-remote 가 남지 않는다.
    let reader: i32 = fs::read_to_string(&read_pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    until("the ls-remote and its remote end", || !alive(reader)).await;
}
