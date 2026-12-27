//! 브랜치 · 체크아웃 · 태그(13-m2-plan.md M2-09 — F5-10, 결정 M2-D6 · M2-D8). 모두 쓰기 실행기([`crate::write`])로 git CLI 를
//! 돌린다 — 사람이 누른 쓰기라 미신뢰 프로젝트에서도 돈다(D43). git 이 스스로 거절하는 것(로컬 변경으로 체크아웃할 수 없음, 이미
//! 있는 이름, 다른 워크트리가 쓰는 브랜치)은 덮지 않고 그 원문으로 실패한다(결정 M2-D6 ④).
//!
//! - 체크아웃(`git switch`): 로컬 브랜치, 원격 브랜치 → 추적 브랜치 생성, 커밋 → 분리된 HEAD. 미저장 확인에는 바뀔 경로(HEAD 의
//!   트리와 대상 트리가 다른 경로 — git 은 그 밖의 작업 트리 파일을 건드리지 않는다)를 싣는다. 경로는 잠금 전에 gix 로 셈하므로,
//!   잠금을 기다리는 사이 HEAD 나 대상이 움직였으면 확인한 경로가 맞지 않는다 — 그때는 아무것도 하지 않고
//!   [`pw_rpc::code::CONFLICT`] 로 끝낸다.
//! - 브랜치 생성 · 이름 바꾸기 · 삭제(`git branch`). 삭제는 병합 안 된 브랜치를 `force` 없이 지우지 않는다 — `git branch -d` 가
//!   거절했고 그 까닭이 git 의 「병합 안 됨」 판정([`merged`])이며 어느 워크트리도 그 브랜치를 쓰지 않으면([`checked_out`] — 쓰면
//!   `-D` 도 거절된다) [`code::NOT_MERGED`] 로 알린다(git 의 원문을 실어서). 창은 확인한 뒤 `force` 로 다시 부른다(결정 M2-D6 ①). 지운 결과는 이전 해시([`GitRefMove`])와
//!   함께 지워진 설정([`GitBranchSetting`])이다 — 창의 [되돌리기](결정 M2-D6 ③)가 둘 다 되살린다.
//! - 태그 생성(`git tag`, 메시지가 있으면 주석 태그).
//!
//! 사람이 준 이름 · 리비전은 `--end-of-options` 뒤에 둔다 — `-` 로 시작하는 값이 옵션으로 읽히지 않게. 옵션의 값으로 넘기는
//! 이름(`switch --create <이름>`)은 [`plain`] 이 `-` 로 시작하는 것을 거절한다.

pub mod methods;
#[cfg(all(test, unix))]
mod tests;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use gix::ObjectId;
use gix::bstr::ByteSlice;
use pw_rpc::{ConnectionScope, RpcError, code as rpc_code};
use serde::{Deserialize, Serialize};

pub use methods::register;

use crate::Git;
use crate::history::GitRefMove;
use crate::methods::RepoHead;
use crate::write::{Changes, GitWrite, WriteCtx, WriteError, WriteRequest};

/// 이 모듈의 애플리케이션 오류 코드(`crate::write::code` 와 겹치지 않는 범위). `data` 는 객체다.
pub mod code {
    /// 병합 안 된 브랜치라 `force` 없이 지우지 않았다(`data.stderr` 는 git 의 거절 원문, `data.commit` 은 그 브랜치의 끝 커밋).
    /// 창은 확인한 뒤 `force: true` 로 다시 부른다(결정 M2-D6 ①).
    pub const NOT_MERGED: i32 = 2101;
}

/// 체크아웃할 것.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GitCheckoutTarget {
    /// 로컬 브랜치(짧은 이름). 없으면 git 의 원문으로 실패한다 — 같은 이름의 원격 브랜치로 추적 브랜치를 몰래 만들지 않는다.
    Branch { name: String },
    /// 원격 브랜치 `refs/remotes/<remote>/<branch>` 를 upstream 으로 하는 로컬 브랜치 `local`(없으면 `branch`)을 만들고 그리로
    /// 간다. 그 이름의 로컬 브랜치가 이미 있으면 git 의 원문으로 실패한다.
    Remote {
        remote: String,
        branch: String,
        #[serde(default)]
        local: Option<String>,
    },
    /// 커밋(해시 · 태그 등 리비전)으로 간다 — 분리된 HEAD.
    Commit { rev: String },
}

/// 사람이 준 이름 · 리비전: 비지 않고 `-` 로 시작하지 않아야 한다(옵션으로 읽히지 않게). 그 밖의 이름 규칙은 git 이 판정한다.
pub(crate) fn plain(what: &str, value: &str) -> Result<(), WriteError> {
    if value.is_empty() || value.starts_with('-') || value.contains('\0') {
        return Err(WriteError::Rpc(RpcError::invalid_params(format!(
            "{what} `{value}` must be non-empty and must not start with `-`"
        ))));
    }
    Ok(())
}

/// 사람이 준 브랜치 이름: `git check-ref-format --branch` 의 규칙(`refs/heads/<이름>` 이 ref 이름이고, `-` 로 시작하지 않고,
/// `HEAD` 가 아니다 — glob(`*`) · `:` · `^` · `~` · `..` · `@{` · 공백 등을 거절한다). `@{-1}` 같은 이전 브랜치 표기는 받지 않는다.
pub(crate) fn branch_name(what: &str, value: &str) -> Result<(), WriteError> {
    plain(what, value)?;
    let full = format!("refs/heads/{value}");
    if gix::validate::reference::branch_name(full.as_bytes().as_bstr()).is_err() {
        return Err(WriteError::Rpc(RpcError::invalid_params(format!(
            "{what} `{value}` is not a valid branch name"
        ))));
    }
    Ok(())
}

/// 응답의 `workTree`(절대 경로, 레지스트리와 같은 정규화).
pub(crate) fn work_tree(ctx: &WriteCtx) -> String {
    pw_core::registry::path::normalize(ctx.work_tree())
        .unwrap_or_else(|_| ctx.work_tree().to_path_buf())
        .display()
        .to_string()
}

/// `rev` 가 가리키는 커밋(태그는 벗긴다). 없거나 커밋이 아니면 `None`.
fn commit_of(repo: &gix::Repository, rev: &str) -> Option<ObjectId> {
    let id = repo.rev_parse_single(rev.as_bytes().as_bstr()).ok()?;
    Some(id.object().ok()?.peel_to_commit().ok()?.id)
}

pub(crate) fn head_id(repo: &gix::Repository) -> Option<ObjectId> {
    repo.head_id().ok().map(gix::Id::detach)
}

/// 체크아웃 계획: 잠금 전에 본 HEAD · 대상 커밋과, 미저장 확인에 실을 바뀔 경로.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Plan {
    pub(crate) head: Option<ObjectId>,
    pub(crate) target: Option<ObjectId>,
    pub(crate) changes: Changes,
}

/// `rev` 로 가는 체크아웃의 계획. 대상을 찾지 못하거나 트리를 읽지 못하면 작업 트리 전체로 묻는다(git 이 그 까닭으로 실패한다).
pub(crate) fn plan(repo: &gix::Repository, rev: &str) -> Plan {
    let head = head_id(repo);
    let target = commit_of(repo, rev);
    let changes = match target.map(|target| changed_paths(repo, head, target)) {
        Some(Ok(paths)) => Changes::Paths(paths),
        Some(Err(e)) => {
            tracing::debug!(target: "pw_git", rev, error = %e, "cannot list the paths a checkout changes");
            Changes::WorkTree
        }
        None => Changes::WorkTree,
    };
    Plan {
        head,
        target,
        changes,
    }
}

/// HEAD 의 트리와 `target` 의 트리가 다른 경로(내용 · 모드가 다르거나 한쪽에만 있다). HEAD 가 없으면(태어나지 않은 브랜치)
/// `target` 의 경로 전부.
pub(crate) fn changed_paths(
    repo: &gix::Repository,
    head: Option<ObjectId>,
    target: ObjectId,
) -> Result<Vec<String>, String> {
    type Entries = BTreeMap<gix::bstr::BString, (ObjectId, gix::index::entry::Mode)>;
    let entries = |commit: ObjectId| -> Result<Entries, String> {
        let tree = repo
            .find_commit(commit)
            .map_err(|e| e.to_string())?
            .tree_id()
            .map_err(|e| e.to_string())?;
        let index = repo.index_from_tree(&tree).map_err(|e| e.to_string())?;
        Ok(index
            .entries()
            .iter()
            .map(|e| (e.path(&index).to_owned(), (e.id, e.mode)))
            .collect())
    };
    let before = match head {
        Some(head) => entries(head)?,
        None => Entries::new(),
    };
    let after = entries(target)?;
    let mut paths: Vec<String> = before
        .iter()
        .filter(|(path, entry)| after.get(*path) != Some(*entry))
        .map(|(path, _)| path)
        .chain(after.keys().filter(|path| !before.contains_key(*path)))
        .map(|path| path.to_str_lossy().into_owned())
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

/// git 의 `branch -d` 판정(`builtin/branch.c` 의 `branch_merged`): 브랜치 `name` 의 끝 커밋이 기준에 들어 있는가. 기준은 그
/// 브랜치의 upstream 이 있으면 그것, 없으면 HEAD 다. HEAD 도 없으면 병합 안 됨. 브랜치가 없거나 읽지 못하면 `None`.
pub(crate) fn merged(repo: &gix::Repository, name: &str) -> Option<bool> {
    let full = gix::refs::FullName::try_from(format!("refs/heads/{name}")).ok()?;
    let tip = repo
        .find_reference(full.as_ref())
        .ok()?
        .peel_to_id()
        .ok()?
        .detach();
    let upstream = crate::status::refs::tracking_ref(repo, full.as_ref())
        .and_then(|tracking| repo.find_reference(tracking.as_bstr()).ok())
        .and_then(|mut reference| reference.peel_to_id().ok().map(gix::Id::detach));
    let Some(reference) = upstream.or_else(|| head_id(repo)) else {
        return Some(false);
    };
    if tip == reference {
        return Some(true);
    }
    let base = repo.merge_base(tip, reference).ok()?;
    Some(base.map(gix::Id::detach) == Some(tip))
}

/// 어느 원격 추적 브랜치에서도 닿지 않는 `tip` 의 커밋 수 — 마지막으로 페치한 때 기준으로 푸시하지 않은 것이다. 읽지 못하면 `None`.
fn unpushed(repo: &gix::Repository, tip: ObjectId, remotes: &[ObjectId]) -> Option<u32> {
    let walk = repo
        .rev_walk([tip])
        .with_hidden(remotes.iter().copied())
        .all()
        .ok()?;
    let mut count = 0u32;
    for commit in walk {
        commit.ok()?;
        count = count.saturating_add(1);
    }
    Some(count)
}

/// 삭제하려는 브랜치 하나([`Git::branch_delete_plan`]).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchToDelete {
    pub name: String,
    /// 끝 커밋. 지울 때 `expect` 로 돌려준다. 그 브랜치가 없으면 `null`.
    pub commit: Option<String>,
    /// git 이 `--force` 없이 지우는가: 끝 커밋이 upstream(없으면 HEAD)에 들어 있다.
    pub merged: bool,
    /// 어느 원격 브랜치에도 없는 커밋 수(마지막으로 페치한 때 기준). 세지 못하면 `null`.
    pub unpushed: Option<u32>,
    /// 이 브랜치를 쓰는 작업 트리의 꼭대기. 있으면 git 이 지우지 않는다.
    pub used_by: Option<String>,
}

impl Git {
    /// `git.branch.deletePlan`: 여러 브랜치를 지우기 전에 확인 창에 보일 것.
    pub fn branch_delete_plan(
        &self,
        project_id: &str,
        worktree: Option<&str>,
        names: &[String],
    ) -> Result<(Option<String>, Vec<GitBranchToDelete>), RpcError> {
        let Some(opened) = self.open(project_id, worktree)? else {
            return Ok((None, Vec::new()));
        };
        let repo = &opened.repo;
        let read = |e: String| RpcError::internal(format!("cannot read the branches: {e}"));
        let mut remotes = Vec::new();
        for reference in repo
            .references()
            .map_err(|e| read(e.to_string()))?
            .remote_branches()
            .map_err(|e| read(e.to_string()))?
        {
            // 읽지 못하는 ref 는 빼고 센다 — 푸시하지 않은 수가 많아질 뿐 적어지지 않는다.
            if let Ok(mut reference) = reference
                && let Ok(id) = reference.peel_to_id()
            {
                remotes.push(id.detach());
            }
        }
        remotes.sort();
        remotes.dedup();
        let branches = names
            .iter()
            .map(|name| {
                let tip = repo
                    .try_find_reference(format!("refs/heads/{name}").as_str())
                    .ok()
                    .flatten()
                    .and_then(|mut r| r.peel_to_id().ok().map(gix::Id::detach));
                GitBranchToDelete {
                    name: name.clone(),
                    commit: tip.map(|id| id.to_string()),
                    merged: merged(repo, name) == Some(true),
                    unpushed: tip.and_then(|tip| unpushed(repo, tip, &remotes)),
                    used_by: user_of(repo, name).map(|top| top.display().to_string()),
                }
            })
            .collect();
        Ok((
            Some(opened.target.work_tree.display().to_string()),
            branches,
        ))
    }
}

/// 브랜치 `name` 을 어느 워크트리가 쓰는가(git 의 `branch_checked_out` — 그 워크트리의 HEAD 이거나 그 브랜치를 rebase 하는 중).
/// 그러면 git 은 `-D` 로도 지우지 않는다. bare 저장소의 HEAD 는 세지 않는다. 파일을 읽지 못하면 쓰지 않는 것으로 본다.
pub(crate) fn checked_out(repo: &gix::Repository, name: &str) -> bool {
    user_of(repo, name).is_some()
}

/// [`checked_out`] 의 그 작업 트리(꼭대기를 읽지 못하면 git 디렉터리).
fn user_of(repo: &gix::Repository, name: &str) -> Option<PathBuf> {
    let full = format!("refs/heads/{name}");
    let mut dirs: Vec<(PathBuf, PathBuf)> = Vec::new();
    if let Ok(main) = repo.main_repo()
        && !main.is_bare()
    {
        let dir = repo.common_dir().to_path_buf();
        dirs.push((dir.clone(), main.workdir().map_or(dir, Path::to_path_buf)));
    }
    for proxy in repo.worktrees().unwrap_or_default() {
        let dir = proxy.git_dir().to_path_buf();
        dirs.push((dir.clone(), proxy.base().unwrap_or(dir)));
    }
    let uses = |dir: &Path| {
        ["HEAD", "rebase-merge/head-name", "rebase-apply/head-name"]
            .iter()
            .filter_map(|file| std::fs::read_to_string(dir.join(file)).ok())
            .any(|text| {
                let text = text.trim();
                text.strip_prefix("ref:").map_or(text, str::trim) == full
            })
    };
    dirs.into_iter()
        .find(|(dir, _)| uses(dir))
        .map(|(_, top)| top)
}

/// 체크아웃이나 체크아웃하는 브랜치 생성: 계획(바뀔 경로)을 세워 쓰기를 돌리고, 끝난 HEAD 를 돌려준다.
async fn switch(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    title: &str,
    rev: String,
    args: Vec<String>,
) -> Result<(String, RepoHead), WriteError> {
    let git = Arc::clone(write.git());
    let (id, tree, plan_rev) = (project_id.clone(), worktree.clone(), rev.clone());
    let plan = tokio::task::spawn_blocking(move || {
        git.open(&id, tree.as_deref())
            .map(|opened| opened.map(|o| plan(&o.repo, &plan_rev)))
    })
    .await
    .map_err(|e| WriteError::Internal(e.to_string()))?
    .map_err(WriteError::Rpc)?
    .ok_or(WriteError::NoRepository)?;
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: title.to_owned(),
        changes: plan.changes.clone(),
        askpass: false,
    };
    write
        .run(request, move |ctx| async move {
            if matches!(plan.changes, Changes::Paths(_)) {
                // 확인한 경로는 잠금 전의 HEAD · 대상에서 셈했다 — 그 사이 움직였으면 확인이 맞지 않는다.
                let now = ctx
                    .read(move |o| (head_id(&o.repo), commit_of(&o.repo, &rev)))
                    .await?;
                if now != (plan.head, plan.target) {
                    return Err(moved(now.0));
                }
            }
            ctx.run(ctx.git().args(&args)).await?;
            let head = ctx
                .read(|o| crate::repo::info(&o.repo).map(|info| info.head))
                .await?
                .map_err(WriteError::Internal)?;
            Ok((work_tree(&ctx), head))
        })
        .await
}

/// 잠금을 기다리는 사이 HEAD 나 대상이 움직였다 — 확인한 경로가 맞지 않아 아무것도 하지 않았다.
pub(crate) fn moved(head: Option<ObjectId>) -> WriteError {
    WriteError::Rpc(
        RpcError::new(
            rpc_code::CONFLICT,
            "HEAD or the checkout target moved while the checkout waited for another git write; nothing was changed",
        )
        .with_data(serde_json::json!({ "head": head.map(|id| id.to_string()) })),
    )
}

/// `git.checkout`.
pub async fn checkout(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    target: GitCheckoutTarget,
) -> Result<(String, RepoHead), WriteError> {
    let (rev, args) = match target {
        GitCheckoutTarget::Branch { name } => {
            branch_name("branch", &name)?;
            (
                format!("refs/heads/{name}"),
                vec![
                    "switch".into(),
                    "--no-guess".into(),
                    "--end-of-options".into(),
                    name,
                ],
            )
        }
        GitCheckoutTarget::Remote {
            remote,
            branch,
            local,
        } => {
            plain("remote", &remote)?;
            branch_name("branch", &branch)?;
            let local = local.unwrap_or_else(|| branch.clone());
            branch_name("local branch", &local)?;
            let tracked = format!("refs/remotes/{remote}/{branch}");
            (
                tracked.clone(),
                vec![
                    "switch".into(),
                    "--create".into(),
                    local,
                    "--track".into(),
                    "--end-of-options".into(),
                    tracked,
                ],
            )
        }
        GitCheckoutTarget::Commit { rev } => {
            plain("revision", &rev)?;
            (
                rev.clone(),
                vec![
                    "switch".into(),
                    "--detach".into(),
                    "--end-of-options".into(),
                    rev,
                ],
            )
        }
    };
    switch(
        write,
        caller,
        project_id,
        worktree,
        "task-title-git-checkout",
        rev,
        args,
    )
    .await
}

/// 이름이 `name` 인 로컬 브랜치의 끝 커밋.
async fn branch_tip(ctx: &WriteCtx, name: &str) -> Result<Option<String>, WriteError> {
    let full = format!("refs/heads/{name}");
    ctx.read(move |o| {
        o.repo
            .try_find_reference(full.as_str())
            .ok()
            .flatten()
            .and_then(|mut r| r.peel_to_id().ok().map(|id| id.to_string()))
    })
    .await
}

/// 저장소 설정의 `branch.<이름>.<key>` 값 하나. `git branch --delete` 가 그 절을 통째로 지우므로, 지운 결과에 실어 두었다가 [되돌리기] 가
/// 그대로 다시 쓴다. 업스트림(`remote` · `merge`)만 되살리면 `rebase` · `pushRemote` 가 말없이 바뀌어 다음 풀 · 푸시가 달라진다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchSetting {
    /// `remote` · `merge` · `rebase` 등(소문자). 값이 여럿이면 같은 `key` 가 그 차례로 여러 번 온다.
    pub key: String,
    /// UTF-8 이 아니면 `null` — 되살리지 못한다.
    pub value: Option<String>,
}

/// 저장소 설정 파일(`git branch --delete` 가 고치는 그 파일)의 `branch.<name>` 절. include 한 파일의 것은 git 이 지우지 않으므로 뺀다.
async fn branch_settings(ctx: &WriteCtx, name: &str) -> Result<Vec<GitBranchSetting>, WriteError> {
    // 파일이 없으면 git 이 실패한다.
    if !ctx.common_dir().join("config").exists() {
        return Ok(Vec::new());
    }
    let output = ctx
        .run(
            ctx.git()
                .args(["config", "--local", "--no-includes", "--null", "--list"]),
        )
        .await?;
    Ok(parse_settings(&output.stdout, name))
}

/// `git config --null --list` 의 출력에서 `branch.<name>` 절만. 항목은 `키\n값\0` 이고, 값 없는 항목(`rebase` 한 줄)은 `키\0` — 참이다.
fn parse_settings(list: &[u8], name: &str) -> Vec<GitBranchSetting> {
    let section = format!("branch.{name}.");
    list.split(|b| *b == 0)
        .filter_map(|entry| {
            let (key, value) = match entry.find_byte(b'\n') {
                Some(at) => (&entry[..at], &entry[at + 1..]),
                None => (entry, &b"true"[..]),
            };
            let key = key.strip_prefix(section.as_bytes())?;
            // 점이 더 있으면 이름이 더 긴 브랜치(`a` 를 찾는데 `a.b`)의 것이다.
            let key = std::str::from_utf8(key).ok().filter(|k| setting_key(k))?;
            Some(GitBranchSetting {
                key: key.to_owned(),
                value: std::str::from_utf8(value).ok().map(str::to_owned),
            })
        })
        .collect()
}

/// git 의 설정 변수 이름: 영문자로 시작하는 영숫자와 `-`.
fn setting_key(key: &str) -> bool {
    key.starts_with(|c: char| c.is_ascii_alphabetic())
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// 방금 만든 브랜치에 `settings` 를 쓰고 쓰지 못한 키를 돌려준다. 브랜치는 이미 있으므로 무엇이 실패해도 오류로 끝내지 않는다. 그사이 다른
/// 값이 생긴 키는 덮지 않는다.
async fn restore_settings(
    ctx: &WriteCtx,
    name: &str,
    settings: Vec<GitBranchSetting>,
) -> Vec<String> {
    let mut wanted: Vec<(String, Vec<Option<String>>)> = Vec::new();
    for s in settings {
        match wanted.iter_mut().find(|(key, _)| *key == s.key) {
            Some((_, values)) => values.push(s.value),
            None => wanted.push((s.key, vec![s.value])),
        }
    }
    if wanted.is_empty() {
        return Vec::new();
    }
    let Ok(now) = branch_settings(ctx, name).await else {
        return wanted.into_iter().map(|(key, _)| key).collect();
    };
    let mut missing = Vec::new();
    for (key, values) in wanted {
        let mut there = Vec::new();
        for s in &now {
            if s.key.eq_ignore_ascii_case(&key) {
                there.push(s.value.clone());
            }
        }
        let restored = if there.is_empty() {
            add_setting(ctx, format!("branch.{name}.{key}"), values).await
        } else {
            there == values
        };
        if !restored {
            missing.push(key);
        }
    }
    missing
}

async fn add_setting(ctx: &WriteCtx, key: String, values: Vec<Option<String>>) -> bool {
    // 하나라도 되살릴 수 없으면 반만 쓰지 않는다.
    let Some(values) = values.into_iter().collect::<Option<Vec<String>>>() else {
        return false;
    };
    for value in values {
        // 값은 `-` 로 시작할 수 있다(git 은 원격 이름을 가리지 않는다).
        let command = ctx
            .git()
            .args(["config", "--local", "--add", "--end-of-options"])
            .arg(&key)
            .arg(&value);
        if ctx.run(command).await.is_err() {
            return false;
        }
    }
    true
}

/// 브랜치 하나(만들거나 이름을 바꾼 결과).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Branch {
    pub work_tree: String,
    pub ref_name: String,
    pub commit: Option<String>,
    /// 되살리지 못한 설정의 키([`create`] 의 `settings`).
    pub missing_settings: Vec<String>,
}

/// `git.branch.create`: `start`(없으면 HEAD)에서 브랜치를 만든다. `checkout` 이면 그리로 간다(`git switch --create`). `settings` 는 지운
/// 브랜치를 되살릴 때 함께 쓸 설정이다 — `checkout` 과 같이 주지 못한다.
#[expect(clippy::too_many_arguments, reason = "the fields of git.branch.create")]
pub async fn create(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    name: String,
    start: Option<String>,
    checkout: bool,
    settings: Vec<GitBranchSetting>,
) -> Result<(Branch, Option<RepoHead>), WriteError> {
    branch_name("branch", &name)?;
    if (checkout && !settings.is_empty()) || !settings.iter().all(|s| setting_key(&s.key)) {
        return Err(WriteError::Rpc(RpcError::invalid_params(
            "settings must be plain `branch.<name>` keys and cannot be combined with checkout",
        )));
    }
    if let Some(start) = &start {
        plain("start point", start)?;
    }
    let ref_name = format!("refs/heads/{name}");
    if checkout {
        let mut args: Vec<String> = vec!["switch".into(), "--create".into(), name];
        if let Some(start) = &start {
            args.extend(["--end-of-options".into(), start.clone()]);
        }
        let rev = start.unwrap_or_else(|| "HEAD".to_owned());
        let (work_tree, head) = switch(
            write,
            caller,
            project_id,
            worktree,
            "task-title-git-branch-create",
            rev,
            args,
        )
        .await?;
        let commit = match &head {
            RepoHead::Branch { commit, .. } => Some(commit.clone()),
            RepoHead::Unborn { .. } | RepoHead::Detached { .. } => None,
        };
        return Ok((
            Branch {
                work_tree,
                ref_name,
                commit,
                missing_settings: Vec::new(),
            },
            Some(head),
        ));
    }
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-branch-create".to_owned(),
        changes: Changes::None,
        askpass: false,
    };
    let branch = write
        .run(request, move |ctx| async move {
            let mut args = vec!["branch".to_owned(), "--end-of-options".into(), name.clone()];
            args.extend(start);
            ctx.run(ctx.git().args(&args)).await?;
            Ok(Branch {
                work_tree: work_tree(&ctx),
                ref_name,
                commit: branch_tip(&ctx, &name).await?,
                missing_settings: restore_settings(&ctx, &name, settings).await,
            })
        })
        .await?;
    Ok((branch, None))
}

/// `git.branch.rename`: `git branch --move <name> <newName>`(이미 있는 이름이면 git 이 거절한다 — 덮어쓰는 `-M` 은 없다).
pub async fn rename(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    name: String,
    new_name: String,
) -> Result<Branch, WriteError> {
    branch_name("branch", &name)?;
    branch_name("new branch name", &new_name)?;
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-branch-rename".to_owned(),
        changes: Changes::None,
        askpass: false,
    };
    write
        .run(request, move |ctx| async move {
            ctx.run(
                ctx.git()
                    .args(["branch", "--move", "--end-of-options", &name, &new_name]),
            )
            .await?;
            Ok(Branch {
                work_tree: work_tree(&ctx),
                ref_name: format!("refs/heads/{new_name}"),
                commit: branch_tip(&ctx, &new_name).await?,
                missing_settings: Vec::new(),
            })
        })
        .await
}

/// 브랜치 삭제의 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Deleted {
    Deleted {
        work_tree: String,
        moved: GitRefMove,
        /// 함께 지워진 `branch.<이름>` 설정.
        settings: Vec<GitBranchSetting>,
    },
    /// 병합 안 된 브랜치라 git 이 `-d` 를 거절했다.
    NotMerged {
        stderr: String,
        commit: Option<String>,
    },
}

impl Deleted {
    /// [`Deleted::NotMerged`] 의 RPC 오류([`code::NOT_MERGED`]).
    pub fn not_merged(stderr: String, commit: Option<String>) -> RpcError {
        RpcError::new(
            code::NOT_MERGED,
            "the branch is not fully merged; delete it with force after confirming",
        )
        .with_data(serde_json::json!({ "stderr": stderr, "commit": commit }))
    }
}

/// 확인한 뒤에 브랜치가 움직였다(또는 없어졌다) — 아무것도 하지 않았다.
fn branch_moved(name: &str, commit: Option<&str>) -> WriteError {
    WriteError::Rpc(
        RpcError::new(
            rpc_code::CONFLICT,
            format!("the branch {name} moved after it was confirmed; nothing was deleted"),
        )
        .with_data(serde_json::json!({ "commit": commit })),
    )
}

/// `git.branch.delete`: `git branch --delete`(`force` 면 `--force` 를 더한다 — 창이 확인한 뒤에만). `expect` 가 있으면 끝 커밋이
/// 그것일 때만 지운다.
pub async fn delete(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    name: String,
    force: bool,
    expect: Option<String>,
) -> Result<Deleted, WriteError> {
    branch_name("branch", &name)?;
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-branch-delete".to_owned(),
        changes: Changes::None,
        askpass: false,
    };
    write
        .run(request, move |ctx| async move {
            let previous = branch_tip(&ctx, &name).await?;
            if expect.is_some() && expect != previous {
                return Err(branch_moved(&name, previous.as_deref()));
            }
            // 지우고 나면 읽을 수 없다. 읽지 못하면 지우지 않는다 — 되돌려도 전과 같지 않다.
            let settings = branch_settings(&ctx, &name).await?;
            let mut command = ctx.git().args(["branch", "--delete"]);
            if force {
                command = command.arg("--force");
            }
            let output = ctx
                .output(command.args(["--end-of-options", &name]))
                .await?;
            if output.status.success() {
                return Ok(Deleted::Deleted {
                    work_tree: work_tree(&ctx),
                    moved: GitRefMove {
                        ref_name: format!("refs/heads/{name}"),
                        previous,
                        current: None,
                    },
                    settings,
                });
            }
            // git 의 거절이 「병합 안 됨」 인지는 git 과 같은 판정으로 가린다(사람용 출력을 해석하지 않는다). 어느 워크트리가 쓰는
            // 브랜치면 `-D` 로도 지우지 않으므로 강제 삭제를 권하지 않는다 — git 의 원문(`2004`)이다.
            let lookup = name.clone();
            let (merged, checked_out) = ctx
                .read(move |o| (merged(&o.repo, &lookup), checked_out(&o.repo, &lookup)))
                .await?;
            if !force && merged == Some(false) && !checked_out {
                return Ok(Deleted::NotMerged {
                    stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
                    commit: previous,
                });
            }
            Err(WriteError::failed("branch", &output))
        })
        .await
}

/// `git.tag.create`: `rev`(없으면 HEAD)에 태그. `message` 가 있으면 주석 태그(`--annotate`, 메시지는 stdin 으로)다.
pub async fn tag(
    write: &Arc<GitWrite>,
    caller: ConnectionScope,
    project_id: String,
    worktree: Option<String>,
    name: String,
    rev: Option<String>,
    message: Option<String>,
) -> Result<Branch, WriteError> {
    plain("tag", &name)?;
    if let Some(rev) = &rev {
        plain("revision", rev)?;
    }
    let request = WriteRequest {
        caller,
        project_id,
        worktree,
        title: "task-title-git-tag-create".to_owned(),
        changes: Changes::None,
        askpass: false,
    };
    write
        .run(request, move |ctx| async move {
            let mut command = ctx.git().arg("tag");
            if let Some(message) = message {
                command = command.args(["--annotate", "--file=-"]).stdin(message);
            }
            let mut args = vec!["--end-of-options".to_owned(), name.clone()];
            args.extend(rev);
            ctx.run(command.args(&args)).await?;
            let full = format!("refs/tags/{name}");
            let lookup = full.clone();
            let commit = ctx
                .read(move |o| commit_of(&o.repo, &lookup).map(|id| id.to_string()))
                .await?;
            Ok(Branch {
                work_tree: work_tree(&ctx),
                ref_name: full,
                commit,
                missing_settings: Vec::new(),
            })
        })
        .await
}
