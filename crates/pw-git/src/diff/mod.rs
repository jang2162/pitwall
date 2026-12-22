//! diff · 커밋 상세 데이터(`docs/design/13-m2-plan.md` M2-04 — 결정 M2-D5 · M2-D9).
//!
//! - [`changes`]: `git.diff` — 커밋 ↔ 커밋(커밋 ↔ 첫 부모) · 커밋 ↔ index · index ↔ 작업 트리의 바뀐 파일 목록과 hunk.
//! - [`combined`]: `git.combinedChanges` — Git 로그에서 고른 커밋 여럿의 합친 변경 파일 목록.
//! - [`hunks`]: 줄 diff 를 `git diff -U3` 과 같은 hunk 로.
//! - [`show`]: `git.show` · `git.containedIn`.
//! - [`blob`]: `git.blob` — 리비전 · index 의 파일 내용(전체 · 범위).
//! - [`methods`]: RPC 선언과 등록.
//!
//! 모두 gix 로 읽는다 — 미신뢰 프로젝트에서도 같은 길이다(git CLI 를 띄우지 않고, 저장소는 `crate::repo::open_options` 로 열려
//! 저장소 설정의 프로그램을 고르지 않는다). 요청마다 저장소를 새로 열고 핸들을 들고 있지 않는다.

pub mod blob;
pub mod changes;
pub mod combined;
pub mod hunks;
pub mod methods;
pub mod show;

pub use methods::register;

use std::collections::HashSet;

use gix::ObjectId;
use gix::bstr::ByteSlice;
use pw_rpc::RpcError;

use crate::{Git, Opened};
use methods::{
    GitBlob, GitBlobParams, GitCombinedChanges, GitCombinedChangesParams, GitContainedIn, GitDiff,
    GitDiffParams, GitRevParams, GitShow,
};

impl Git {
    /// `git.show`.
    pub fn show(&self, params: &GitRevParams) -> Result<GitShow, RpcError> {
        let opened = self.opened(&params.project_id, params.worktree.as_deref())?;
        show::show(&opened.repo, &params.rev)
    }

    /// `git.containedIn`.
    pub fn contained_in(&self, params: &GitRevParams) -> Result<GitContainedIn, RpcError> {
        let opened = self.opened(&params.project_id, params.worktree.as_deref())?;
        show::contained_in(&opened.repo, &params.rev)
    }

    /// `git.diff`. 미신뢰 프로젝트는 필터 드라이버를 모두 떼고 읽는다([`changes::without_filter_drivers`]). `core.safecrlf` 는
    /// 보지 않는다([`changes::without_safecrlf`]).
    pub fn diff(&self, params: &GitDiffParams) -> Result<GitDiff, RpcError> {
        let mut opened = self.opened(&params.project_id, params.worktree.as_deref())?;
        if !opened.trusted {
            changes::without_filter_drivers(&mut opened.repo)?;
        }
        changes::without_safecrlf(&mut opened.repo)?;
        changes::diff(&opened, params, &changes::Stats::default())
    }

    /// `git.combinedChanges`. `git.diff` 처럼 미신뢰 프로젝트는 필터 드라이버를 떼고 읽는다(이름 바뀜 추적이 내용을 푼다). `stopped` 가 참을
    /// 돌려주면 커밋 사이에서 멈춘다.
    pub fn combined_changes(
        &self,
        params: &GitCombinedChangesParams,
        stopped: &dyn Fn() -> bool,
    ) -> Result<GitCombinedChanges, RpcError> {
        let mut opened = self.opened(&params.project_id, params.worktree.as_deref())?;
        if !opened.trusted {
            changes::without_filter_drivers(&mut opened.repo)?;
        }
        combined::combined(&opened, params, stopped)
    }

    /// `git.blob`.
    pub fn blob(&self, params: &GitBlobParams) -> Result<GitBlob, RpcError> {
        let opened = self.opened(&params.project_id, params.worktree.as_deref())?;
        blob::blob(&opened.repo, params)
    }

    /// 저장소가 없으면 invalid params.
    fn opened(&self, project_id: &str, worktree: Option<&str>) -> Result<Opened, RpcError> {
        self.open(project_id, worktree)?.ok_or_else(|| {
            RpcError::invalid_params(format!("project `{project_id}` has no git repository"))
        })
    }
}

/// 리비전을 커밋으로 푼다(태그는 벗긴다). 못 찾거나 커밋이 아니면 invalid params.
fn commit<'r>(repo: &'r gix::Repository, rev: &str) -> Result<gix::Commit<'r>, RpcError> {
    let id = repo
        .rev_parse_single(rev.as_bytes().as_bstr())
        .map_err(|e| RpcError::invalid_params(format!("cannot resolve `{rev}`: {e}")))?;
    id.object()
        .map_err(|e| RpcError::internal(e.to_string()))?
        .peel_to_commit()
        .map_err(|e| RpcError::invalid_params(format!("`{rev}` is not a commit: {e}")))
}

/// 얕은 클론(`git clone --depth`)의 경계 커밋(`.git/shallow`). git 은 이 커밋들을 부모가 없는 것으로 본다 — 부모 객체가 저장소에
/// 없다.
fn shallow(repo: &gix::Repository) -> Result<HashSet<ObjectId>, RpcError> {
    Ok(repo
        .shallow_commits()
        .map_err(|e| RpcError::internal(e.to_string()))?
        .map(|commits| commits.iter().copied().collect())
        .unwrap_or_default())
}

/// 커밋의 부모(첫째가 첫 부모). 얕은 클론의 경계 커밋은 git 처럼 비어 있다.
fn parent_ids(repo: &gix::Repository, commit: &gix::Commit<'_>) -> Result<Vec<ObjectId>, RpcError> {
    if shallow(repo)?.contains(&commit.id) {
        return Ok(Vec::new());
    }
    Ok(commit.parent_ids().map(|id| id.detach()).collect())
}
