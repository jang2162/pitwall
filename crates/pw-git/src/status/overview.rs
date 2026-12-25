//! 프로젝트 하나의 git 요약(23-overview-plan.md): `git.overview`. 프로젝트를 고르지 않은 화면이 **보이는 줄마다** 부른다 — 화면이 없으면
//! 아무것도 세지 않는다.
//!
//! - 브랜치는 부를 때마다 읽는다(파일 하나). 변경 수와 push 하지 않은 커밋은 비싸므로 [`KEEP`] 안의 값을 다시 쓴다. `fresh` 거나 HEAD 가
//!   움직였으면(커밋 · 체크아웃) 다시 센다.
//! - 한꺼번에 [`AT_ONCE`] 개까지만 센다 — 줄이 많이 보여도 디스크를 한꺼번에 훑지 않는다.
//! - 읽지 못한 것과 저장소가 아닌 것을 가른다: 프로젝트 폴더가 없으면 not found(`data.reason = "rootMissing"`)다. 빈 값으로
//!   돌려주면 화면이 「변경 없음」 으로 보인다.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pw_rpc::{RpcError, code};
use serde::{Deserialize, Serialize};

use super::{GitStatusParams, GitUnsupported, Status, blocking, refs, unsupported};
use crate::methods::RepoHead;

/// 센 값을 다시 쓰는 시간.
pub const KEEP: Duration = Duration::from_secs(60);
/// 한꺼번에 세는 프로젝트 수.
pub const AT_ONCE: usize = 4;

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitOverviewParams {
    pub project_id: String,
    /// 앞서 센 값을 쓰지 않고 다시 센다(화면의 다시 시도 · 새로 고침).
    #[serde(default)]
    pub fresh: bool,
}

/// 메인 체크아웃의 요약.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GitOverview {
    /// 지금 브랜치 등. 저장소가 없으면 `null` 이고 나머지도 `null` 이다.
    pub head: Option<RepoHead>,
    /// 바뀐 파일의 수(스테이징한 것 · 추적하지 않는 것 포함).
    pub changes: Option<u32>,
    /// 지금 브랜치에서 push 하지 않은 커밋의 수. upstream 이 없으면 `null`.
    pub ahead: Option<u32>,
    /// `changes` 와 `ahead` 를 센 시각(Unix 밀리초).
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub counted_at: Option<i64>,
    /// 저장소는 있는데 읽지 못하는 형식이면 그 까닭.
    pub unsupported: Option<GitUnsupported>,
}

#[derive(Debug, Clone)]
struct Counted {
    head: RepoHead,
    changes: u32,
    ahead: Option<u32>,
    at: Instant,
    counted_at: i64,
}

/// 센 값과 동시에 세는 수.
pub(super) struct Counts {
    kept: Mutex<HashMap<String, Counted>>,
    permits: tokio::sync::Semaphore,
}

impl Default for Counts {
    fn default() -> Self {
        Self {
            kept: Mutex::default(),
            permits: tokio::sync::Semaphore::new(AT_ONCE),
        }
    }
}

impl Counts {
    /// 아직 쓸 수 있는 값.
    fn kept(&self, project: &str, head: &RepoHead) -> Option<Counted> {
        self.lock()
            .get(project)
            .filter(|c| c.at.elapsed() < KEEP && c.head == *head)
            .cloned()
    }

    fn keep(&self, project: String, counted: Counted) {
        let mut kept = self.lock();
        kept.retain(|_, c| c.at.elapsed() < KEEP);
        kept.insert(project, counted);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Counted>> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Status {
    /// `git.overview`.
    pub async fn overview(
        self: &Arc<Self>,
        params: GitOverviewParams,
    ) -> Result<GitOverview, RpcError> {
        let project = params.project_id;
        let none = GitOverview {
            head: None,
            changes: None,
            ahead: None,
            counted_at: None,
            unsupported: None,
        };
        let this = Arc::clone(self);
        let id = project.clone();
        let read = blocking(move || {
            this.require_root(&id)?;
            let Some(opened) = this.git.open(&id, None)? else {
                return Ok(None);
            };
            if let Some(why) = unsupported(&opened.repo) {
                return Ok(Some((None, Some(why))));
            }
            let head = crate::repo::head(&opened.repo).map_err(RpcError::internal)?;
            Ok(Some((Some(head), None)))
        })
        .await?;
        let head = match read {
            None => return Ok(none),
            Some((None, unsupported)) => {
                return Ok(GitOverview {
                    unsupported,
                    ..none
                });
            }
            Some((Some(head), _)) => head,
        };
        let shown = |c: Counted| GitOverview {
            head: Some(c.head),
            changes: Some(c.changes),
            ahead: c.ahead,
            counted_at: Some(c.counted_at),
            unsupported: None,
        };
        if !params.fresh
            && let Some(counted) = self.counts.kept(&project, &head)
        {
            return Ok(shown(counted));
        }
        let _permit = self
            .counts
            .permits
            .acquire()
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?;
        // 줄을 선 사이 다른 창이 셌을 수 있다.
        if !params.fresh
            && let Some(counted) = self.counts.kept(&project, &head)
        {
            return Ok(shown(counted));
        }
        let status = self
            .status(GitStatusParams {
                project_id: project.clone(),
                ..GitStatusParams::default()
            })
            .await?;
        let this = Arc::clone(self);
        let id = project.clone();
        let ahead = blocking(move || {
            let Some(opened) = this.git.open(&id, None)? else {
                return Ok(None);
            };
            // upstream 과 견주지 못해도(깨진 ref 등) 변경 수는 보인다.
            Ok(refs::head_upstream(&opened.repo, &this.generations)
                .unwrap_or_else(|e| {
                    tracing::debug!(target: "pw_git", project = id, e, "cannot count the unpushed commits");
                    None
                })
                .and_then(|u| u.track)
                .map(|t| t.ahead))
        })
        .await?;
        let counted = Counted {
            head,
            changes: u32::try_from(status.entries.len()).unwrap_or(u32::MAX),
            ahead,
            at: Instant::now(),
            counted_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
                .unwrap_or(0),
        };
        self.counts.keep(project, counted.clone());
        Ok(shown(counted))
    }

    /// 프로젝트 폴더가 있는가 — 없는 폴더는 저장소가 아닌 것과 다르다.
    fn require_root(&self, project_id: &str) -> Result<(), RpcError> {
        let root = self.git.root(project_id)?;
        if Path::new(&root).is_dir() {
            return Ok(());
        }
        Err(RpcError::new(
            code::NOT_FOUND,
            format!("the project folder {} is missing", root.display()),
        )
        .with_data(serde_json::json!({ "reason": "rootMissing" })))
    }
}
