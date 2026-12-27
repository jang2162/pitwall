//! 브랜치 · 체크아웃 · 태그 RPC. UI 전용이라 MCP 툴이 아니다(결정 M2-D7 — git 쓰기는 M5 에서도 툴이 아니다). 모두 쓰기
//! 실행기로 돈다 — 오류 코드는 `crate::write::code`(git 의 원문은 `2004` 의 `data.stderr`)와 [`super::code`].

use std::sync::Arc;

use pw_rpc::{Router, RpcError, rpc_method};
use serde::{Deserialize, Serialize};

use super::{Deleted, GitBranchSetting, GitBranchToDelete, GitCheckoutTarget, GitRefMove};
use crate::methods::RepoHead;
use crate::write::GitWrite;

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitCheckoutParams {
    pub project_id: String,
    /// 활성 워크트리의 꼭대기(`git.repo` 와 같다).
    #[serde(default)]
    pub worktree: Option<String>,
    pub target: GitCheckoutTarget,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitCheckoutResult {
    /// 저장소의 작업 트리 꼭대기(절대 경로).
    pub work_tree: String,
    /// 체크아웃한 뒤의 HEAD.
    pub head: RepoHead,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchCreateParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    /// 새 브랜치의 짧은 이름.
    pub name: String,
    /// 시작 리비전(해시 · 브랜치 · 태그). 없으면 HEAD.
    #[serde(default)]
    pub start: Option<String>,
    /// 만든 뒤 그 브랜치로 간다(`git switch --create`).
    #[serde(default)]
    pub checkout: bool,
    /// 지운 브랜치를 되살릴 때 함께 쓸 설정(`git.branch.delete` 의 `settings`). `checkout` 과 같이 주지 못한다.
    #[serde(default)]
    pub settings: Vec<GitBranchSetting>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchResult {
    pub work_tree: String,
    /// 전체 이름(`refs/heads/…`).
    pub ref_name: String,
    /// 그 브랜치의 끝 커밋. 태어나지 않은 브랜치면 `null`.
    pub commit: Option<String>,
    /// `checkout` 으로 옮겨 간 뒤의 HEAD. 옮기지 않았으면 `null`.
    pub head: Option<RepoHead>,
    /// 브랜치는 만들었지만 되살리지 못한 설정의 키(`settings`).
    pub missing_settings: Vec<String>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchRenameParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub name: String,
    pub new_name: String,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchDeleteParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub name: String,
    /// 병합 안 된 브랜치도 지운다(`--force`). 창이 확인한 뒤에만 준다(결정 M2-D6 ①).
    #[serde(default)]
    pub force: bool,
    /// 있으면 브랜치의 끝 커밋이 이것(전체 해시)일 때만 지운다 — 확인 창이 떠 있는 사이에 움직였으면 conflict(`-32004`).
    #[serde(default)]
    pub expect: Option<String>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchDeletePlanParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    /// 로컬 브랜치의 짧은 이름.
    pub names: Vec<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchDeletePlan {
    /// 저장소가 없으면 `null` 이고 `branches` 는 빈다.
    pub work_tree: Option<String>,
    /// `names` 의 차례.
    pub branches: Vec<GitBranchToDelete>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchDeleteResult {
    pub work_tree: String,
    /// 지운 브랜치와 그 이전 해시(`current: null`).
    pub deleted: GitRefMove,
    /// git 이 함께 지운 `branch.<이름>` 설정(업스트림 등). 되살릴 때 `git.branch.create` 에 돌려준다.
    pub settings: Vec<GitBranchSetting>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitTagCreateParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub name: String,
    /// 태그를 달 리비전. 없으면 HEAD.
    #[serde(default)]
    pub rev: Option<String>,
    /// 있으면 주석 태그의 메시지. 없으면 가벼운 태그.
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitTagResult {
    pub work_tree: String,
    /// 전체 이름(`refs/tags/…`).
    pub ref_name: String,
    /// 태그가 가리키는 커밋(주석 태그면 벗긴 것).
    pub commit: Option<String>,
}

rpc_method! {
    /// 체크아웃: 로컬 브랜치, 원격 브랜치(추적 브랜치를 만든다), 커밋(분리된 HEAD). 바뀔 경로가 미저장 문서와 겹치면 창이 먼저
    /// 확인한다. 로컬 변경 때문에 못 하는 등 git 이 거절하면 그 원문으로 실패한다(`2004`). 잠금을 기다리는 사이 HEAD · 대상이
    /// 움직였으면 아무것도 하지 않고 conflict.
    pub GitCheckoutMethod: "git.checkout" {
        params: GitCheckoutParams,
        result: GitCheckoutResult,
        tier: Write,
        roles: [Owner],
    }
}

rpc_method! {
    /// 브랜치를 만든다(`git branch`, `checkout` 이면 `git switch --create`).
    pub GitBranchCreateMethod: "git.branch.create" {
        params: GitBranchCreateParams,
        result: GitBranchResult,
        tier: Write,
        roles: [Owner],
    }
}

rpc_method! {
    /// 브랜치 이름을 바꾼다(`git branch --move`). 새 이름이 이미 있으면 git 의 원문으로 실패한다.
    pub GitBranchRenameMethod: "git.branch.rename" {
        params: GitBranchRenameParams,
        result: GitBranchResult,
        tier: Write,
        roles: [Owner],
    }
}

rpc_method! {
    /// 여러 브랜치를 지우기 전에 확인 창에 보일 것: 끝 커밋, 병합됐는가, 푸시하지 않은 커밋 수, 쓰고 있는 작업 트리.
    pub GitBranchDeletePlanMethod: "git.branch.deletePlan" {
        params: GitBranchDeletePlanParams,
        result: GitBranchDeletePlan,
        tier: Read,
        roles: [Owner],
    }
}

rpc_method! {
    /// 브랜치를 지운다(`git branch --delete`). 병합 안 된 브랜치는 `force` 없이 지우지 않는다 — `2101`(git 의 원문을 실어서).
    /// 결과의 이전 해시와 설정으로 창이 [되돌리기] 를 단다.
    pub GitBranchDeleteMethod: "git.branch.delete" {
        params: GitBranchDeleteParams,
        result: GitBranchDeleteResult,
        tier: Write,
        roles: [Owner],
    }
}

rpc_method! {
    /// 태그를 만든다(`git tag`, 메시지가 있으면 주석 태그).
    pub GitTagCreateMethod: "git.tag.create" {
        params: GitTagCreateParams,
        result: GitTagResult,
        tier: Write,
        roles: [Owner],
    }
}

/// 핸들러를 붙인다.
pub fn register(router: &mut Router, write: Arc<GitWrite>) {
    let w = Arc::clone(&write);
    router.unary(GitCheckoutMethod, move |ctx, p: GitCheckoutParams| {
        let (w, caller) = (Arc::clone(&w), ctx.scope().clone());
        async move {
            let (work_tree, head) =
                super::checkout(&w, caller, p.project_id, p.worktree, p.target).await?;
            Ok(GitCheckoutResult { work_tree, head })
        }
    });
    let w = Arc::clone(&write);
    router.unary(
        GitBranchCreateMethod,
        move |ctx, p: GitBranchCreateParams| {
            let (w, caller) = (Arc::clone(&w), ctx.scope().clone());
            async move {
                let (branch, head) = super::create(
                    &w,
                    caller,
                    p.project_id,
                    p.worktree,
                    p.name,
                    p.start,
                    p.checkout,
                    p.settings,
                )
                .await?;
                Ok(GitBranchResult {
                    work_tree: branch.work_tree,
                    ref_name: branch.ref_name,
                    commit: branch.commit,
                    head,
                    missing_settings: branch.missing_settings,
                })
            }
        },
    );
    let w = Arc::clone(&write);
    router.unary(
        GitBranchRenameMethod,
        move |ctx, p: GitBranchRenameParams| {
            let (w, caller) = (Arc::clone(&w), ctx.scope().clone());
            async move {
                let branch =
                    super::rename(&w, caller, p.project_id, p.worktree, p.name, p.new_name).await?;
                Ok(GitBranchResult {
                    work_tree: branch.work_tree,
                    ref_name: branch.ref_name,
                    commit: branch.commit,
                    head: None,
                    missing_settings: branch.missing_settings,
                })
            }
        },
    );
    let w = Arc::clone(&write);
    router.unary(
        GitBranchDeleteMethod,
        move |ctx, p: GitBranchDeleteParams| {
            let (w, caller) = (Arc::clone(&w), ctx.scope().clone());
            async move {
                match super::delete(
                    &w,
                    caller,
                    p.project_id,
                    p.worktree,
                    p.name,
                    p.force,
                    p.expect,
                )
                .await?
                {
                    Deleted::Deleted {
                        work_tree,
                        moved,
                        settings,
                    } => Ok(GitBranchDeleteResult {
                        work_tree,
                        deleted: moved,
                        settings,
                    }),
                    Deleted::NotMerged { stderr, commit } => {
                        Err::<_, RpcError>(Deleted::not_merged(stderr, commit))
                    }
                }
            }
        },
    );
    let w = Arc::clone(&write);
    router.unary(
        GitBranchDeletePlanMethod,
        move |_ctx, p: GitBranchDeletePlanParams| {
            let git = Arc::clone(w.git());
            async move {
                tokio::task::spawn_blocking(move || {
                    git.branch_delete_plan(&p.project_id, p.worktree.as_deref(), &p.names)
                })
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?
                .map(|(work_tree, branches)| GitBranchDeletePlan {
                    work_tree,
                    branches,
                })
            }
        },
    );
    let w = Arc::clone(&write);
    router.unary(GitTagCreateMethod, move |ctx, p: GitTagCreateParams| {
        let (w, caller) = (Arc::clone(&w), ctx.scope().clone());
        async move {
            let tag = super::tag(
                &w,
                caller,
                p.project_id,
                p.worktree,
                p.name,
                p.rev,
                p.message,
            )
            .await?;
            Ok(GitTagResult {
                work_tree: tag.work_tree,
                ref_name: tag.ref_name,
                commit: tag.commit,
            })
        }
    });
}
