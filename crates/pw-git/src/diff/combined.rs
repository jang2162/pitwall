//! `git.combinedChanges`: Git 로그에서 커밋을 여럿 골랐을 때 그 커밋들이 바꾼 파일을 합친 목록(IntelliJ 의 다중 커밋 변경 합치기 —
//! `docs/design/10-ui.md` 「Git 로그」 의 커밋 상세).
//!
//! - 고른 커밋을 옛것부터(받은 차례의 거꾸로) 하나씩 첫 부모와 견준다(`git.diff` 의 커밋 ↔ 첫 부모와 같은 길 · 같은 이름 바뀜 기준 —
//!   머지 커밋도 첫 부모, 루트 커밋 · 얕은 클론의 경계 커밋은 빈 트리).
//! - 파일마다 앞 커밋의 새 쪽 경로가 다음 커밋의 옛 쪽 경로와 같으면 한 변경으로 잇는다: 옛 쪽은 그 파일을 처음 바꾼 커밋의 첫
//!   부모, 새 쪽은 마지막으로 바꾼 커밋이다. 곁가지 커밋과 그 머지를 함께 골라도 한 파일은 한 줄이다([`chained`]). 지운 경로에 나중 커밋이 같은 경로를 더하면 그것도 잇는다. 더했다가 지운 파일과 옛 쪽 ·
//!   새 쪽이 같아진 파일(바꿨다가 되돌림)은 빠진다.
//! - 그래서 이어진 범위를 고르면 `git diff <가장 옛것>^ <가장 새것>` 의 파일 목록과 같다(이름 바뀜 짝은 커밋마다 찾으므로 갈릴 수
//!   있다). 사이에 고르지 않은 커밋이 끼면 그 커밋만 바꾼 파일은 목록에 없지만, 고른 커밋도 바꾼 파일의 diff 에는 그 커밋의 변경이
//!   섞인다 — 옛 쪽 · 새 쪽 트리의 차이이기 때문이다(IntelliJ 와 같다).
//! - 고른 커밋이 [`COMBINED_COMMITS_MAX`] 를 넘으면 invalid params.

use std::collections::HashMap;

use gix::ObjectId;
use gix::bstr::{BString, ByteSlice};
use pw_fs::limits::READ_ONLY_MAX;
use pw_lang::HEAD_BYTES;
use pw_lang::attributes::RepoAttributes;
use pw_rpc::RpcError;

use super::changes::{
    Counted, Entry, PathFilter, Side, Stats, class, generated_flag, index_changes, internal, kind,
    parent_dir, tree_of, tree_state,
};
use super::methods::{CombinedFile, FileStatus, GitCombinedChanges, GitCombinedChangesParams};
use crate::Opened;

/// 한 번에 합칠 수 있는 커밋 수. 커밋마다 트리 둘을 펴서 견주므로 큰 저장소에서 수백 개면 초 단위가 걸린다. UI 는 이 수를 넘기면
/// 부르지 않고 그렇다고 보인다(`apps/desktop/src/git/log/commit-detail.tsx` 의 `COMBINED_COMMITS_MAX` — 값을 함께 바꾼다).
pub const COMBINED_COMMITS_MAX: usize = 300;

/// 합치는 중인 파일 하나.
struct Merged {
    /// 처음 바꾼 커밋 앞의 그 파일(없으면 그때 없었다).
    old: Option<Side>,
    /// 마지막으로 바꾼 커밋 뒤의 그 파일(없으면 지워졌다).
    new: Option<Side>,
    /// 처음 바꾼 커밋의 첫 부모. `None` 이면 빈 트리.
    old_commit: Option<ObjectId>,
    /// 마지막으로 바꾼 커밋.
    new_commit: ObjectId,
}

/// 연 저장소에서 고른 커밋들의 합친 변경.
pub fn combined(
    opened: &Opened,
    params: &GitCombinedChangesParams,
) -> Result<GitCombinedChanges, RpcError> {
    if params.commits.is_empty() {
        return Err(RpcError::invalid_params("`commits` is empty"));
    }
    if params.commits.len() > COMBINED_COMMITS_MAX {
        return Err(RpcError::invalid_params(format!(
            "too many commits: {} (at most {COMBINED_COMMITS_MAX})",
            params.commits.len()
        )));
    }
    let repo = &opened.repo;
    // 같은 커밋을 두 번 받으면 한 번만 센다(앞의 자리를 남긴다).
    let mut commits: Vec<ObjectId> = Vec::with_capacity(params.commits.len());
    for rev in &params.commits {
        let id = super::commit(repo, rev)?.id;
        if !commits.contains(&id) {
            commits.push(id);
        }
    }

    let stats = Stats::default();
    let objects = Counted {
        inner: &repo.objects,
        stats: &stats,
        hash: repo.object_hash(),
    };
    let mut cache = repo
        .diff_resource_cache(gix::diff::blob::pipeline::Mode::ToGit, Default::default())
        .map_err(internal)?;
    cache.filter.options.large_file_threshold_bytes = READ_ONLY_MAX;
    let filter = PathFilter::new(None)?;

    let mut merged: Vec<Merged> = Vec::new();
    // 지금 경로(새 쪽, 지워졌으면 옛 쪽) → `merged` 의 자리.
    let mut at: HashMap<BString, usize> = HashMap::new();
    // 이어진 범위면 앞 커밋의 트리가 다음 커밋의 첫 부모 트리다 — 한 번 편 것을 다시 쓴다.
    let mut last: Option<(ObjectId, gix::index::State)> = None;
    for &id in commits.iter().rev() {
        let commit = repo.find_commit(id).map_err(internal)?;
        let tree = tree_of(&commit)?;
        let parent = match super::parent_ids(repo, &commit)?.into_iter().next() {
            Some(p) => Some((p, tree_of(&repo.find_commit(p).map_err(internal)?)?)),
            None => None,
        };
        let lhs = match (&last, parent) {
            (Some((t, state)), Some((_, pt))) if *t == pt => state.clone(),
            (_, p) => tree_state(repo, p.map(|(_, t)| t))?,
        };
        let rhs = tree_state(repo, Some(tree))?;
        let entries = index_changes(repo, lhs, rhs.clone(), &filter, &mut cache, &objects)?;
        cache.clear_resource_cache_keep_allocation();
        last = Some((tree, rhs));
        for entry in entries {
            let key = |side: &Option<Side>| side.as_ref().map(|s| s.path.clone());
            let found = chained(&merged, &at, &entry);
            let index = match found {
                Some(i) => {
                    let m = &mut merged[i];
                    if let Some(path) = key(&m.new) {
                        at.remove(&path);
                    }
                    m.new = entry.new.clone();
                    m.new_commit = id;
                    i
                }
                None => {
                    merged.push(Merged {
                        old: entry.old.clone(),
                        new: entry.new.clone(),
                        old_commit: parent.map(|(p, _)| p),
                        new_commit: id,
                    });
                    merged.len() - 1
                }
            };
            let m = &merged[index];
            let path = key(&m.new).or_else(|| key(&entry.old)).unwrap_or_default();
            at.insert(path, index);
        }
    }

    let mut kept: Vec<Merged> = merged
        .into_iter()
        .filter(|m| match (&m.old, &m.new) {
            (None, None) => false,
            (Some(old), Some(new)) => old != new,
            _ => true,
        })
        .collect();
    let path_of = |m: &Merged| {
        m.new
            .as_ref()
            .or(m.old.as_ref())
            .map(|s| s.path.clone())
            .unwrap_or_default()
    };
    kept.sort_by_key(path_of);

    let work_tree = &opened.target.work_tree;
    let attributes = RepoAttributes::load(
        work_tree,
        Some(repo.common_dir()),
        kept.iter().map(|m| {
            let side = m.new.as_ref().or(m.old.as_ref()).expect("one side is kept");
            parent_dir(side.path.as_ref())
        }),
    );
    let files = kept
        .iter()
        .map(|m| {
            let side = m.new.as_ref().or(m.old.as_ref()).expect("one side is kept");
            let status = match (&m.old, &m.new) {
                (None, Some(_)) => FileStatus::Added,
                (Some(_), None) => FileStatus::Deleted,
                (Some(old), Some(new)) if old.path != new.path => FileStatus::Renamed,
                (Some(old), Some(new)) if class(old.mode) != class(new.mode) => {
                    FileStatus::TypeChanged
                }
                _ => FileStatus::Modified,
            };
            let head = head_of(repo, side);
            CombinedFile {
                status,
                path: side.path.to_str_lossy().into_owned(),
                old_path: match (&m.old, &m.new) {
                    (Some(old), Some(new)) if old.path != new.path => {
                        Some(old.path.to_str_lossy().into_owned())
                    }
                    _ => None,
                },
                old_commit: m.old_commit.map(|c| c.to_string()),
                new_commit: m.new_commit.to_string(),
                generated: generated_flag(&attributes, side.path.as_ref(), head.as_deref()),
            }
        })
        .collect();
    Ok(GitCombinedChanges {
        commits: commits.iter().map(ToString::to_string).collect(),
        files,
    })
}

/// `entry` 를 이을 앞 변경의 자리. 먼저 옛 쪽 경로로, 없으면 새 쪽 경로로 찾는다.
///
/// 새 쪽 경로로도 찾는 까닭은 갈라진 이력이다: 곁가지 커밋과 그 머지를 함께 고르면 머지는 첫 부모와 견주므로 곁가지가 한 추가 ·
/// 이름 바뀜이 머지에 다시 나온다. 잇지 않으면 같은 파일이 두 줄이 된다.
fn chained(merged: &[Merged], at: &HashMap<BString, usize>, entry: &Entry) -> Option<usize> {
    if let Some(old) = &entry.old
        && let Some(&i) = at.get(&old.path)
    {
        return Some(i);
    }
    let new = entry.new.as_ref()?;
    let &i = at.get(&new.path)?;
    let m = &merged[i];
    let first = m.old.as_ref().map(|s| &s.path);
    let same = match &entry.old {
        // 이름 바뀜: 앞에서도 같은 파일에서 온 것만.
        Some(old) => first == Some(&old.path),
        // 추가: 그 자리에 파일이 있거나, 바로 그 경로를 지운 것(이름을 바꾼 뒤 지운 파일의 자리에 온 것은 다른 파일이다).
        None => m.new.is_some() || first.is_none_or(|path| *path == new.path),
    };
    same.then_some(i)
}

/// 생성 파일 판정에 쓰는 앞부분. 내용이 없는 것(서브모듈) · 대용량 · 읽지 못한 것은 `None`(경로 규칙만).
fn head_of(repo: &gix::Repository, side: &Side) -> Option<Vec<u8>> {
    kind(side.mode)?;
    let id = side.id?;
    let header = repo.find_header(id).ok()?;
    if header.size() > READ_ONLY_MAX {
        return None;
    }
    let object = repo.find_object(id).ok()?;
    Some(object.data[..object.data.len().min(HEAD_BYTES)].to_vec())
}
