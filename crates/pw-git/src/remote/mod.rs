//! 원격: fetch · pull · push(13-m2-plan.md M2-09 — F5-11, 결정 M2-D6 · M2-D8). 셋 다 원격에 닿아 인증을 물을 수 있으므로
//! askpass 를 켠다([`WriteRequest::askpass`]). git 이 거절하는 것(앞선 원격으로의 일반 push, upstream 없는 pull)은 그 원문으로
//! 실패한다(결정 M2-D6 ④).
//!
//! - fetch: 원격 하나 또는 전부(`--all`), prune 선택. 작업 트리를 바꾸지 않는다.
//! - pull: 지금 브랜치의 upstream(또는 준 원격 · 브랜치)을 merge(`--no-rebase`)나 rebase(`--rebase`)로. 작업 트리 전체를 미저장
//!   확인에 싣는다. 충돌로 멈추면 실패가 아니라 진행 중 작업이 남은 `stopped` 다 — 계속 · 중단 · 건너뛰기는 M2-06 의
//!   `git.operation.*`(결정 M2-D5).
//! - push: 로컬 브랜치 하나를 `refs/heads/<브랜치>:<대상>` 으로 보낸다. 대상은 터미널의 `git push` 가 보낼 곳을 git 의 규칙대로 셈한
//!   것이고(설정의 push refspec · `push.default`), git 이 거절할 상황이면 아무것도 보내지 않고 [`code::PUSH_REFUSED`] 로 거절한다
//!   ([`target`]). 그 대상을 명시해 보내므로 lease 의 ref 가 실제로 바뀌는 ref 와 같다. 창은 `git.push.plan` 으로 같은 계산을 먼저
//!   본다 — 창이 그 계획의 원격 · 대상을 `expectedTarget` 로 주면, 계획 뒤에 설정이 바뀌어 다시 센 대상이 다를 때 아무것도
//!   보내지 않고 [`pw_rpc::code::CONFLICT`] 로 끝낸다. upstream 설정은 선택이다. **force 는 `--force-with-lease=<대상>:<마지막으로 본 원격 해시>` + `--force-if-includes` 한 꼴뿐이다**(결정 M2-D6 ②, [`push_args`])
//!   — 입력에 `force` 가 없고(모르는 필드는 거절한다), refspec 은 언제나 `refs/heads/` 로 시작해 `+` 가 붙을 자리가 없으며, 기대
//!   해시는 전체 16진 해시만 받는다(빈 기대값 = 「원격에 없어야 한다」 도 받지 않는다).
//!
//! 취소: 셋 다 RPC 를 부른 쪽의 취소(`request.cancel` — 다이얼로그의 [취소])가 git 을 끝낸다(`GitWrite::run_for_call`). 연결이 닫힌
//! 것은 끝내지 않는다. push 만은 취소 판정을 넘겨받아(`send_watched`) 부른 쪽의 취소 · Task 취소를 받은 그 자리에서 팩 보내기가
//! 시작됐는지 다시 읽고([`pack_start`]) 시작하지 않았을 때만 끈다. 시작했으면 끝까지 가고 원격 ref 를 다시 읽어 싣는다
//! ([`GitPushAfterCancel`]) — 원격이 받았는지 모르는 채로 「취소했다」 고 답하지 않게.

pub mod methods;
pub mod pack_start;
pub mod target;
#[cfg(all(test, unix))]
mod tests;

use std::sync::Arc;

use pw_rpc::{ConnectionScope, RpcError};
use serde::{Deserialize, Serialize};

pub use methods::register;
pub use target::{
    GitPushLease, GitPushRefusal, GitPushRefusalReason, GitPushTargetSource, GitPushTerminal,
    Planned,
};

use crate::branch::{branch_name, plain, work_tree};
use crate::write::{Changes, GitWrite, OperationInfo, WriteError, WriteRequest};
use crate::{Git, Opened};

/// 이 모듈의 애플리케이션 오류 코드(`crate::write::code` · `crate::branch::code` 와 겹치지 않는 범위). `data` 는 객체다.
pub mod code {
    /// git 이 거절할 push 라 아무것도 보내지 않았다(`data` 는 [`super::GitPushRefusal`] — 까닭 · 설명 · 고를 만한 대상). 창은 대상을
    /// 골라 `remoteRef` 로 명시해 다시 부른다.
    pub const PUSH_REFUSED: i32 = 2102;
    /// 취소로 git 을 끈 사이에 팩 보내기가 시작됐다 — 원격이 받았는지 모른다(「취소됨」 이 아니다). `data` 는
    /// `{ reason: "outcomeUnknown", afterCancel }`(`afterCancel` 은 끈 직후 다시 읽은 원격 — 그 뒤 바뀔 수 있다).
    pub const PUSH_OUTCOME_UNKNOWN: i32 = 2103;
    /// [`PUSH_OUTCOME_UNKNOWN`] 의 `data.reason`.
    pub const OUTCOME_UNKNOWN: &str = "outcomeUnknown";
}

/// 응답 · 알림에 싣는 원격: 주소(`<scheme>://`)면 사용자 정보(`user:token@`)를 지운다. 이름 · scp 꼴(`git@host:path`)은 그대로다.
pub fn redact(remote: &str) -> String {
    let Some((scheme, rest)) = remote.split_once("://") else {
        return remote.to_owned();
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    match rest[..authority_end].rfind('@') {
        Some(at) => format!("{scheme}://{}", &rest[at + 1..]),
        None => remote.to_owned(),
    }
}

/// pull 이 upstream 을 들이는 방법.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum GitPullMode {
    /// `git pull --no-rebase`.
    Merge,
    /// `git pull --rebase`.
    Rebase,
}

/// `git.fetch`: `remote` 가 없으면 원격 전부(`--all`).
pub async fn fetch(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    remote: Option<String>,
    prune: bool,
) -> Result<String, WriteError> {
    fetch_for(write, None, caller, project_id, worktree, remote, prune).await
}

/// [`fetch`] — `call` 이 있으면 그 호출을 부른 쪽이 취소할 때 git 을 끝낸다([`pull_for`] 와 같다). fetch 는 원격을 바꾸지 않으므로
/// 되돌릴 수 없는 지점이 없다 — 언제 취소해도 원격 추적 ref 가 덜 바뀐 채로 남을 뿐이다.
pub(crate) async fn fetch_for(
    write: &Arc<GitWrite>,
    call: Option<&pw_rpc::Ctx>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    remote: Option<String>,
    prune: bool,
) -> Result<String, WriteError> {
    if let Some(remote) = &remote {
        plain("remote", remote)?;
    }
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-fetch".to_owned(),
        changes: Changes::None,
        askpass: true,
    };
    let job = move |ctx: crate::write::WriteCtx| async move {
        let mut command = ctx.git().arg("fetch");
        if prune {
            command = command.arg("--prune");
        }
        command = match remote {
            Some(remote) => command.args(["--end-of-options".to_owned(), remote]),
            None => command.arg("--all"),
        };
        ctx.run(command).await?;
        Ok(work_tree(&ctx))
    };
    match call {
        Some(call) => write.run_for_call(call, request, job).await,
        None => write.run(request, job).await,
    }
}

/// pull 의 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pulled {
    pub work_tree: String,
    /// 끝난 뒤의 진행 중 작업.
    pub operation: Option<OperationInfo>,
    /// 충돌로 멈췄다(`operation` 이 그 작업이다).
    pub stopped: bool,
}

/// `git.pull`. `branch` 는 `remote` 와 함께만 준다.
pub async fn pull(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    mode: GitPullMode,
    remote: Option<String>,
    branch: Option<String>,
) -> Result<Pulled, WriteError> {
    pull_for(
        write, None, caller, project_id, worktree, mode, remote, branch,
    )
    .await
}

/// [`pull`] — `call` 이 있으면 그 호출을 부른 쪽이 취소할 때(업데이트 다이얼로그의 [취소]) git 을 끝낸다(`GitWrite::run_for_call`).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn pull_for(
    write: &Arc<GitWrite>,
    call: Option<&pw_rpc::Ctx>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    mode: GitPullMode,
    remote: Option<String>,
    branch: Option<String>,
) -> Result<Pulled, WriteError> {
    if let Some(remote) = &remote {
        plain("remote", remote)?;
    }
    if let Some(branch) = &branch {
        if remote.is_none() {
            return Err(WriteError::Rpc(RpcError::invalid_params(
                "a pull branch needs its remote",
            )));
        }
        branch_name("branch", branch)?;
    }
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-pull".to_owned(),
        changes: Changes::WorkTree,
        askpass: true,
    };
    let job = move |ctx: crate::write::WriteCtx| async move {
        let before = ctx.read(|o| crate::write::operation::read(&o.repo)).await?;
        let mut command = ctx.git().args([
            "pull",
            match mode {
                GitPullMode::Merge => "--no-rebase",
                GitPullMode::Rebase => "--rebase",
            },
        ]);
        if let Some(remote) = remote {
            command = command.args(["--end-of-options".to_owned(), remote]);
            command = command.args(branch);
        }
        let output = ctx.output(command).await?;
        let operation = ctx.read(|o| crate::write::operation::read(&o.repo)).await?;
        if output.status.success() {
            return Ok(Pulled {
                work_tree: work_tree(&ctx),
                operation,
                stopped: false,
            });
        }
        // 시작 전에 없던 진행 중 작업이 남았으면 충돌로 멈춘 것이다 — 다음은 충돌을 풀고 계속할 차례다.
        if before.is_none() && operation.is_some() {
            return Ok(Pulled {
                work_tree: work_tree(&ctx),
                operation,
                stopped: true,
            });
        }
        Err(WriteError::failed("pull", &output))
    };
    match call {
        Some(call) => write.run_for_call(call, request, job).await,
        None => write.run(request, job).await,
    }
}

/// 창이 기대하는 push 대상: `git.push.plan` 의 `remote`(주소면 사용자 정보를 지운 것) · `remoteRef` 그대로.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitPushExpectedTarget {
    pub remote: String,
    pub remote_ref: String,
}

/// 보낼 것: 로컬 브랜치, 원격, 원격에서 바뀔 ref([`Planned::ready`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushPlan {
    /// 로컬 브랜치의 짧은 이름.
    pub branch: String,
    /// 원격 이름(또는 주소 원문 — git 에 그대로 넘긴다).
    pub remote: String,
    /// 원격의 전체 ref 이름.
    pub remote_ref: String,
}

impl PushPlan {
    /// 보내는 refspec(`refs/heads/<브랜치>:<대상>`, [`push_args`] 의 마지막 인자).
    pub fn refspec(&self) -> String {
        format!("refs/heads/{}:{}", self.branch, self.remote_ref)
    }
}

/// 기대 해시: 전체 16진 해시(SHA-1 40자 · SHA-256 64자)만.
fn full_hash(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// push 의 인자(하위 명령부터). force 는 `lease`(마지막으로 본 원격 해시)가 있을 때의 `--force-with-lease=<대상>:<해시>` +
/// `--force-if-includes` 한 꼴뿐이다 — 이 함수 말고 push 인자를 만드는 곳은 없다.
pub fn push_args(plan: &PushPlan, set_upstream: bool, lease: Option<&str>) -> Vec<String> {
    let mut args = vec!["push".to_owned()];
    if set_upstream {
        args.push("--set-upstream".into());
    }
    if let Some(expected) = lease {
        args.push(format!("--force-with-lease={}:{expected}", plan.remote_ref));
        args.push("--force-if-includes".into());
    }
    args.extend([
        "--end-of-options".into(),
        plan.remote.clone(),
        plan.refspec(),
    ]);
    args
}

/// [`code::PUSH_REFUSED`] 오류.
pub fn refused(refusal: &GitPushRefusal) -> RpcError {
    RpcError::new(code::PUSH_REFUSED, refusal.message.clone())
        .with_data(serde_json::to_value(refusal).unwrap_or_default())
}

/// push 의 입력(`git.push` · `git.push.plan` 이 같다): 이름 꼴을 git 을 띄우기 전에 거절한다.
pub(crate) fn check_push_input(
    branch: Option<&str>,
    remote: Option<&str>,
    remote_ref: Option<&str>,
) -> Result<(), RpcError> {
    if let Some(branch) = branch {
        branch_name("branch", branch).map_err(RpcError::from)?;
    }
    if let Some(remote) = remote {
        plain("remote", remote).map_err(RpcError::from)?;
    }
    if let Some(remote_ref) = remote_ref {
        target::remote_ref_input(remote_ref).map_err(RpcError::invalid_params)?;
    }
    Ok(())
}

/// `git.push.plan`: 보낼 곳을 셈한다(gix 만 — 미신뢰 프로젝트에서도 프로세스를 띄우지 않는다). 작업 트리와 계획.
pub async fn plan(
    git: &Arc<Git>,
    project_id: String,
    worktree: Option<String>,
    branch: Option<String>,
    remote: Option<String>,
    remote_ref: Option<String>,
) -> Result<(String, Planned), RpcError> {
    check_push_input(branch.as_deref(), remote.as_deref(), remote_ref.as_deref())?;
    let git = Arc::clone(git);
    tokio::task::spawn_blocking(move || {
        let opened: Opened = git
            .open(&project_id, worktree.as_deref())?
            .ok_or_else(|| RpcError::from(WriteError::NoRepository))?;
        let planned = target::plan(
            &opened.repo,
            branch.as_deref(),
            remote.as_deref(),
            remote_ref.as_deref(),
        )
        .map_err(RpcError::invalid_params)?;
        let work_tree = pw_core::registry::path::normalize(&opened.target.work_tree)
            .unwrap_or_else(|_| opened.target.work_tree.clone())
            .display()
            .to_string();
        Ok((work_tree, planned))
    })
    .await
    .map_err(|e| RpcError::internal(e.to_string()))?
}

/// 계획 뒤에 대상이 바뀌었다(설정이 바뀌었다) — 창이 본 곳이 아니라 아무것도 보내지 않았다. `data` 는 지금 셈한 대상.
fn target_moved(actual: &GitPushExpectedTarget) -> WriteError {
    WriteError::Rpc(
        RpcError::new(
            pw_rpc::code::CONFLICT,
            format!(
                "the push target is now `{}` on `{}`, not the planned one (the git config changed); nothing was pushed",
                actual.remote_ref, actual.remote
            ),
        )
        .with_data(serde_json::to_value(actual).unwrap_or_default()),
    )
}

/// push 의 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pushed {
    pub work_tree: String,
    pub plan: PushPlan,
    /// 터미널의 `git push` 와 다르면 그 내용([`Planned::terminal_difference`]).
    pub terminal: Option<GitPushTerminal>,
    /// 부른 쪽이 팩을 보내기 시작한 뒤에 취소했다 — 끝까지 보낸 뒤 다시 읽은 원격 ref.
    pub after_cancel: Option<GitPushAfterCancel>,
}

/// 되돌릴 수 없는 지점(팩 보내기 시작 — [`pack_start`]) 뒤에 온 취소는 push 를 멈추지 못한다. push 가 끝난 뒤 그 원격 ref 를 원격에서
/// 다시 읽은 것(`git ls-remote`)이다 — 성공이면 `git.push` 의 결과에, 실패면 `2004` 의 `data.afterCancel` 에, git 을 끈 사이에 팩
/// 보내기가 시작됐으면 `2103`(보냈는지 모름)의 `data.afterCancel` 에 싣는다 — 끈 직후에 읽은 것이라 그 뒤 원격이 바뀔 수 있다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitPushAfterCancel {
    /// 원격의 그 ref 가 가리키는 커밋. 원격에 그 ref 가 없으면 `null`.
    pub remote_commit: Option<String>,
    /// 원격을 읽지 못했다(git 의 원문). 그러면 `remoteCommit` 은 `null` 이고 원격의 상태를 모른다.
    pub unread: Option<String>,
}

/// 원격의 `remote_ref` 를 다시 읽는다(`git ls-remote` — 출력은 `<해시>\t<ref>` 줄, 기계 형식).
async fn read_remote_ref(
    ctx: &crate::write::WriteCtx,
    remote: &str,
    remote_ref: &str,
) -> GitPushAfterCancel {
    let command = ctx
        .git()
        .args(["ls-remote", "--end-of-options", remote, remote_ref]);
    // 막은 Task 라 Task 취소로는 멈추지 않는다 — 답하지 않는 원격에서 답이 끝없이 늦지 않게 상한을 둔다(넘으면 읽지 못함).
    let stop = tokio_util::sync::CancellationToken::new();
    let limit = remote_read_limit();
    // 시한이 지나면 `output_with` 의 future 가 버려진다 — 그 버림이 ls-remote 의 프로세스 그룹을 끝낸다(`crate::cli` 머리 주석).
    let read = match tokio::time::timeout(limit, ctx.output_with(command, &stop)).await {
        Ok(result) => result.and_then(|output| {
            if output.status.success() {
                Ok(output)
            } else {
                Err(WriteError::failed("ls-remote", &output))
            }
        }),
        Err(_) => {
            stop.cancel();
            return GitPushAfterCancel {
                remote_commit: None,
                unread: Some(format!("the remote did not answer within {limit:?}")),
            };
        }
    };
    match read {
        Ok(output) => GitPushAfterCancel {
            remote_commit: String::from_utf8_lossy(&output.stdout)
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .find(|(_, name)| *name == remote_ref)
                .map(|(hash, _)| hash.to_owned()),
            unread: None,
        },
        Err(e) => GitPushAfterCancel {
            remote_commit: None,
            unread: Some(e.task_message()),
        },
    }
}

/// 취소 뒤 원격을 다시 읽는 상한.
const REMOTE_READ_LIMIT: std::time::Duration = std::time::Duration::from_secs(15);

#[cfg(not(test))]
fn remote_read_limit() -> std::time::Duration {
    REMOTE_READ_LIMIT
}

/// 시험: 원격 다시 읽기의 상한(ms). 0 이면 [`REMOTE_READ_LIMIT`].
#[cfg(test)]
pub(crate) static REMOTE_READ_LIMIT_MS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

#[cfg(test)]
fn remote_read_limit() -> std::time::Duration {
    match REMOTE_READ_LIMIT_MS.load(std::sync::atomic::Ordering::Relaxed) {
        0 => REMOTE_READ_LIMIT,
        ms => std::time::Duration::from_millis(ms),
    }
}

/// push 의 git 이 어떻게 끝났는가([`send_watched`]).
enum Sent {
    /// git 이 끝났다(성공이든 실패든 — 그 결과가 참이다).
    Done(crate::cli::Output),
    /// 멈춤 요청에 끝냈고, git 이 끝난 뒤 다시 읽어도 팩 보내기가 시작되지 않았다 — 아무것도 보내지 않았다.
    Stopped,
    /// 멈춤 요청에 끝냈는데 그 사이에 팩 보내기가 시작됐다 — 원격이 받았는지 모른다.
    StoppedUnsure,
}

/// push 의 git 을 돌린다. 멈춤 판정을 넘겨받아([`crate::write::WriteCtx::take_over_cancel`]) 멈춤 요청(부른 쪽의 취소 · Task 취소)을
/// 받으면 **그 자리에서** trace2 파일을 끝까지 다시 읽는다([`pack_start`] — `child_start` 는 fork 전에 버퍼 없이 쓰인다):
///
/// - 팩 보내기가 아직 시작되지 않았으면 git 을 끝낸다. 끝난 뒤(프로세스 그룹이 모두 끝나 더 쓰는 쪽이 없다) 한 번 더 읽어, 그
///   사이에 시작됐으면 [`Sent::StoppedUnsure`].
/// - 시작됐거나 판정할 수 없으면(trace2 파일을 만들지 못함) 끄지 않고 끝을 기다린다 — 그 결과가 답이다.
///
/// git 이 먼저 끝났으면 그 결과다. 「취소됨」 은 보내지 않았다고 확실할 때만이다(V1-01 리뷰 B1). 폴링은 Task 진행 문구([`SENDING`])만
/// 바꾼다 — 판정은 폴링 값을 쓰지 않는다.
async fn send_watched(
    ctx: &crate::write::WriteCtx,
    command: crate::cli::GitCommand,
) -> Result<Sent, WriteError> {
    if !ctx.take_over_cancel() {
        return Err(WriteError::Cancelled);
    }
    let mut watch = pack_start::PackStart::create().ok();
    #[cfg(test)]
    if NO_TRACE.load(std::sync::atomic::Ordering::Relaxed) {
        watch = None;
    }
    let command = match &watch {
        Some(watch) => {
            let mut env = command.env().to_vec();
            env.retain(|(name, _)| name != pack_start::TRACE_VAR);
            env.push(watch.env());
            command.with_env(env)
        }
        None => command,
    };
    let stop_git = tokio_util::sync::CancellationToken::new();
    let output = ctx.output_with(command, &stop_git);
    tokio::pin!(output);
    // 한 번 본 시작은 남는다(`PackStart::started` 는 새로 쌓인 줄만 본다).
    let mut started = false;
    let seen = |watch: &mut Option<pack_start::PackStart>, started: &mut bool| {
        if let Some(watch) = watch.as_mut()
            && watch.started()
        {
            *started = true;
        }
        *started
    };
    let mut asked = false;
    loop {
        tokio::select! {
            biased;
            output = &mut output => {
                return match output {
                    Ok(output) => Ok(Sent::Done(output)),
                    Err(WriteError::Cancelled) if stop_git.is_cancelled() => {
                        Ok(if seen(&mut watch, &mut started) { Sent::StoppedUnsure } else { Sent::Stopped })
                    }
                    Err(e) => Err(e),
                };
            }
            () = ctx.stop_requested(), if !asked => {
                asked = true;
                #[cfg(test)]
                let racing = STOP_RACES_THE_PACK.load(std::sync::atomic::Ordering::Relaxed);
                #[cfg(not(test))]
                let racing = false;
                // `racing`(시험): 다시 읽기가 시작을 놓친 것처럼 — 읽은 뒤 · 끄기 전에 팩이 나간 경합을 사건으로 만든다.
                if watch.is_some() && (racing || !seen(&mut watch, &mut started)) {
                    stop_git.cancel();
                } else {
                    ctx.no_longer_cancellable(SENDING);
                }
            }
            () = tokio::time::sleep(pack_start_poll()), if watch.is_some() && !started => {
                if seen(&mut watch, &mut started) {
                    ctx.no_longer_cancellable(SENDING);
                }
            }
        }
    }
}

/// 팩을 보내기 시작한 push 의 Task 진행 문구(그 뒤로는 취소해도 멈추지 않는다).
pub const SENDING: &str = "git push: sending (can no longer be cancelled)";

/// trace2 파일을 보는 간격(진행 문구만 — 판정은 멈춤 요청 때 다시 읽는다). 시험이 키워 판정이 폴링에 기대지 않는 것을 본다.
#[cfg(not(test))]
fn pack_start_poll() -> std::time::Duration {
    std::time::Duration::from_millis(20)
}

#[cfg(test)]
pub(crate) static PACK_START_POLL_MS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(20);

/// 시험: trace2 파일을 만들지 못한 것처럼(판정 불가).
#[cfg(test)]
pub(crate) static NO_TRACE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// 시험: 멈춤 요청 때 다시 읽기가 시작을 놓친 것처럼(끈 사이에 팩이 나간 경합 — `Sent::StoppedUnsure`).
#[cfg(test)]
pub(crate) static STOP_RACES_THE_PACK: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
fn pack_start_poll() -> std::time::Duration {
    std::time::Duration::from_millis(PACK_START_POLL_MS.load(std::sync::atomic::Ordering::Relaxed))
}

/// `git.push`. 대상은 [`target::plan`] 이 셈한다 — `remote_ref` 가 있으면 그것. `expected` 가 있으면 셈한 원격 · 대상이 그것과
/// 같을 때만 보낸다(아니면 [`pw_rpc::code::CONFLICT`]). `lease` 가 있으면 force push 다(창이 경고한 뒤에만, 결정 M2-D6 ①).
#[allow(clippy::too_many_arguments)] // RPC 입력의 칸을 그대로 받는다.
pub async fn push(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    branch: Option<String>,
    remote: Option<String>,
    remote_ref: Option<String>,
    set_upstream: bool,
    lease: Option<String>,
    expected: Option<GitPushExpectedTarget>,
) -> Result<Pushed, WriteError> {
    push_for(
        write,
        None,
        caller,
        project_id,
        worktree,
        branch,
        remote,
        remote_ref,
        set_upstream,
        lease,
        expected,
    )
    .await
    .map_err(|failed| failed.0)
}

/// [`push`] — `call` 이 있으면 그 호출을 부른 쪽의 취소가 팩을 보내기 시작하기 전까지 git 을 끝낸다. 그 뒤의 취소는 끝까지 보내고
/// 원격 ref 를 다시 읽는다([`GitPushAfterCancel`] — 실패면 오류와 함께 돌려준다).
#[allow(clippy::too_many_arguments)] // RPC 입력의 칸을 그대로 받는다.
pub(crate) async fn push_for(
    write: &Arc<GitWrite>,
    call: Option<&pw_rpc::Ctx>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    branch: Option<String>,
    remote: Option<String>,
    remote_ref: Option<String>,
    set_upstream: bool,
    lease: Option<String>,
    expected: Option<GitPushExpectedTarget>,
) -> Result<Pushed, Box<PushFailed>> {
    let no_after = |e: WriteError| Box::new((e, None));
    check_push_input(branch.as_deref(), remote.as_deref(), remote_ref.as_deref())
        .map_err(|e| no_after(WriteError::Rpc(e)))?;
    if let Some(expected) = &lease
        && !full_hash(expected)
    {
        return Err(no_after(WriteError::Rpc(RpcError::invalid_params(
            format!("the force-with-lease hash `{expected}` must be a full hexadecimal object id"),
        ))));
    }
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-push".to_owned(),
        changes: Changes::None,
        askpass: true,
    };
    // 실패한 push 의 「취소 뒤 다시 읽은 원격」 — 본문의 오류는 `WriteError` 하나라 따로 넘긴다.
    let after_failure = Arc::new(std::sync::Mutex::new(None));
    let after_slot = Arc::clone(&after_failure);
    let job = move |ctx: crate::write::WriteCtx| async move {
        // 잠금 안에서 셈한다 — 셈한 뒤 다른 쓰기가 설정 · ref 를 바꾸지 못한다.
        let planned = ctx
            .read(move |o| {
                target::plan(
                    &o.repo,
                    branch.as_deref(),
                    remote.as_deref(),
                    remote_ref.as_deref(),
                )
            })
            .await?
            .map_err(|e| WriteError::Rpc(RpcError::invalid_params(e)))?;
        let plan = planned
            .ready()
            .map_err(|refusal| WriteError::Rpc(refused(&refusal)))?;
        if let Some(expected) = &expected {
            let actual = GitPushExpectedTarget {
                remote: redact(&plan.remote),
                remote_ref: plan.remote_ref.clone(),
            };
            if actual != *expected {
                return Err(target_moved(&actual));
            }
        }
        let sent = send_watched(
            &ctx,
            ctx.git()
                .args(push_args(&plan, set_upstream, lease.as_deref())),
        )
        .await?;
        let remote_now = || read_remote_ref(&ctx, &plan.remote, &plan.remote_ref);
        let output = match sent {
            Sent::Done(output) => output,
            Sent::Stopped => {
                ctx.end_cancelled();
                return Err(WriteError::Cancelled);
            }
            // 끈 사이에 팩 보내기가 시작됐다 — 보냈는지 모른다. 「취소됨」 이라 하지 않고(Task 도 취소로 끝내지 않는다 — 실패 알림이
            // 이 문장을 보인다) 끈 직후 다시 읽은 원격을 싣는다.
            Sent::StoppedUnsure => {
                *after_slot
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(remote_now().await);
                return Err(WriteError::Rpc(RpcError::new(
                    code::PUSH_OUTCOME_UNKNOWN,
                    "the push was stopped as it started sending; whether the remote took it is unknown — read the remote again",
                ).with_data(serde_json::json!({ "reason": code::OUTCOME_UNKNOWN }))));
            }
        };
        // 부른 쪽이 취소했는데 git 이 끝까지 갔다(팩을 보내기 시작한 뒤였다) — 다시 읽은 원격을 싣는다.
        let after_cancel = if ctx.cancelled_by_caller() {
            Some(remote_now().await)
        } else {
            None
        };
        if !output.status.success() {
            *after_slot
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = after_cancel;
            return Err(WriteError::failed("push", &output));
        }
        Ok(Pushed {
            work_tree: work_tree(&ctx),
            terminal: planned.terminal_difference(),
            plan,
            after_cancel,
        })
    };
    let result = match call {
        Some(call) => write.run_for_call(call, request, job).await,
        None => write.run(request, job).await,
    };
    result.map_err(|e| {
        let after = after_failure
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        Box::new((e, after))
    })
}

/// [`push_for`] 의 실패: 오류와, 지점 뒤에 취소됐으면 다시 읽은 원격.
pub(crate) type PushFailed = (WriteError, Option<GitPushAfterCancel>);
