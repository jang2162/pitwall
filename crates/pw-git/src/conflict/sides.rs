//! 충돌의 두 쪽이 누구의 것인가. git 의 ours(단계 2) · theirs(단계 3)는 「HEAD 쪽 · 들여오는 쪽」 이라, rebase 중에는 ours 가 옮겨 갈
//! 대상이고 사람이 만든 커밋은 theirs 다. 화면은 ours · theirs 대신 이 판정으로 「내 버전 · 상대 버전」 과 이름을 보인다.
//!
//! | 상황 | HEAD(ours) | 들여오는 것(theirs) | 내 것 |
//! | --- | --- | --- | --- |
//! | merge · cherry-pick · am | 지금 브랜치 | 그 커밋 · 패치 | ours |
//! | revert | 지금 브랜치 | 그 커밋을 되돌린 내용 | ours |
//! | rebase | 옮겨 갈 대상(과 이미 옮긴 커밋) | 다시 적용하는 내 커밋 | **theirs** |
//! | rebase 안의 merge 단계(`-r`) · 멈춘 사이 직접 한 merge 등 | 옮긴 내 커밋 | 그 커밋 | ours |
//! | 진행 중 작업 없음(stash · `merge --squash` · `checkout -m`) | 지금 브랜치 | 모른다 | **모른다** |
//!
//! 마지막 줄은 index 만으로 가를 수 없다. stash 는 theirs 가 내 것이고 squash 는 ours 가 내 것이다 — 짐작하지 않는다.

use gix::bstr::ByteSlice;
use serde::{Deserialize, Serialize};

use super::methods::ConflictPick;
use crate::methods::RepoOperation;
use crate::write::operation;

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSides {
    /// 사람의 변경이 있는 쪽(git 의 이름). rebase 중이면 `theirs` 다. 진행 중 작업이 없어 가를 수 없으면 `null`.
    pub mine: Option<ConflictPick>,
    pub ours: ConflictSideName,
    pub theirs: ConflictSideName,
}

/// 한 쪽을 사람이 알아볼 이름.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSideName {
    pub role: ConflictSideRole,
    /// 브랜치의 짧은 이름. rebase 의 `theirs` 는 옮기는 브랜치다. 모르면 `null`.
    pub branch: Option<String>,
    /// 커밋(전체 해시). 모르면 `null`.
    pub commit: Option<String>,
    /// 그 커밋이나 패치의 제목. `head` · `onto` 는 `null`(브랜치 이름이 뜻을 말한다).
    pub subject: Option<String>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ConflictSideRole {
    /// 지금 HEAD.
    Head,
    /// rebase 로 옮겨 갈 대상. 뒤 단계에서는 이미 옮긴 커밋도 든다.
    Onto,
    /// 들여오는 커밋.
    Commit,
    /// 그 커밋을 되돌린 내용.
    Revert,
    /// 적용하는 패치(am).
    Patch,
    /// 무엇을 들여왔는지 모른다.
    Unknown,
}

pub(super) fn read(repo: &gix::Repository) -> ConflictSides {
    let dir = repo.git_dir();
    let head_of = |file: &str| single(operation::hashes(&dir.join(file)));
    let info = operation::read(repo);
    let kind = info.as_ref().map(|i| i.kind);
    let rebasing = head_of("REBASE_HEAD").filter(|_| kind == Some(RepoOperation::Rebase));

    // rebase 가 멈춘 사이의 merge · cherry-pick · revert 가 먼저다. 옛 git 은 rebase 의 pick 에도 CHERRY_PICK_HEAD 를 남기므로
    // 멈춘 그 커밋이면 rebase 로 본다.
    let merge = operation::hashes(&dir.join("MERGE_HEAD"));
    let theirs = if !merge.is_empty() {
        let commit = single(merge);
        ConflictSideName {
            branch: commit.as_deref().and_then(|c| branch_at(repo, c)),
            ..named(repo, ConflictSideRole::Commit, commit)
        }
    } else if let Some(commit) =
        head_of("CHERRY_PICK_HEAD").filter(|c| Some(c) != rebasing.as_ref())
    {
        named(repo, ConflictSideRole::Commit, Some(commit))
    } else if let Some(commit) = head_of("REVERT_HEAD") {
        named(repo, ConflictSideRole::Revert, Some(commit))
    } else {
        match info {
            Some(info) if info.kind == RepoOperation::Rebase => {
                return ConflictSides {
                    mine: Some(ConflictPick::Theirs),
                    ours: ConflictSideName {
                        role: ConflictSideRole::Onto,
                        branch: info.onto.as_deref().and_then(|c| branch_at(repo, c)),
                        commit: info.onto,
                        subject: None,
                    },
                    theirs: ConflictSideName {
                        branch: info.branch,
                        ..named(repo, ConflictSideRole::Commit, rebasing)
                    },
                };
            }
            Some(info) if info.kind == RepoOperation::Am => ConflictSideName {
                role: ConflictSideRole::Patch,
                branch: None,
                commit: None,
                subject: operation::read_text(&dir.join("rebase-apply").join("final-commit"))
                    .and_then(|text| text.lines().next().map(|l| l.trim().to_owned()))
                    .filter(|l| !l.is_empty()),
            },
            _ => {
                return ConflictSides {
                    mine: None,
                    ours: head(repo),
                    theirs: named(repo, ConflictSideRole::Unknown, None),
                };
            }
        }
    };
    ConflictSides {
        mine: Some(ConflictPick::Ours),
        ours: head(repo),
        theirs,
    }
}

/// 하나일 때만(octopus merge 는 어느 것의 충돌인지 모른다).
fn single(hashes: Vec<String>) -> Option<String> {
    <[String; 1]>::try_from(hashes).ok().map(|[one]| one)
}

fn head(repo: &gix::Repository) -> ConflictSideName {
    ConflictSideName {
        role: ConflictSideRole::Head,
        branch: repo
            .head_name()
            .ok()
            .flatten()
            .map(|name| name.shorten().to_str_lossy().into_owned()),
        commit: repo.head_id().ok().map(|id| id.to_string()),
        subject: None,
    }
}

fn named(
    repo: &gix::Repository,
    role: ConflictSideRole,
    commit: Option<String>,
) -> ConflictSideName {
    let subject = commit.as_deref().and_then(|hash| {
        let id = gix::ObjectId::from_hex(hash.as_bytes()).ok()?;
        let commit = repo.find_commit(id).ok()?;
        let decoded = commit.decode().ok()?;
        Some(crate::log::commit::subject(&decoded)).filter(|s| !s.is_empty())
    });
    ConflictSideName {
        role,
        branch: None,
        commit,
        subject,
    }
}

/// 끝이 그 커밋인 브랜치의 짧은 이름. 로컬이 원격보다 먼저다. 여럿이면 merge 메시지에 적힌 것(`Merge branch 'x'`), 없으면 이름순.
fn branch_at(repo: &gix::Repository, commit: &str) -> Option<String> {
    let id = gix::ObjectId::from_hex(commit.as_bytes()).ok()?;
    let platform = repo.references().ok()?;
    let at = |refs: Box<dyn Iterator<Item = gix::Reference<'_>> + '_>| -> Vec<String> {
        let mut names: Vec<String> = refs
            // 심볼릭 ref(origin/HEAD)는 이름이 아니다.
            .filter(|r| r.target().try_id().is_some_and(|t| t == id))
            .map(|r| r.name().shorten().to_str_lossy().into_owned())
            .collect();
        names.sort();
        names
    };
    let mut names = at(Box::new(
        platform.local_branches().ok()?.filter_map(Result::ok),
    ));
    names.extend(at(Box::new(
        platform.remote_branches().ok()?.filter_map(Result::ok),
    )));
    let message = operation::read_text(&repo.git_dir().join("MERGE_MSG")).unwrap_or_default();
    let title = message.lines().next().unwrap_or_default();
    names
        .iter()
        .find(|name| title.contains(&format!("'{name}'")))
        .or_else(|| names.first())
        .cloned()
}
