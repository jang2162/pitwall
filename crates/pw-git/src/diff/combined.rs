//! `git.combinedChanges`: Git 로그에서 커밋을 여럿 골랐을 때 그 커밋들이 바꾼 파일을 합친 목록(IntelliJ 의 다중 커밋 변경 합치기 —
//! `docs/design/10-ui.md` 「Git 로그」 의 커밋 상세).
//!
//! - 고른 커밋을 옛것부터(받은 차례의 거꾸로) 하나씩 첫 부모와 견준다(`git.diff` 의 커밋 ↔ 첫 부모와 같은 길 · 같은 이름 바뀜 기준 —
//!   머지 커밋도 첫 부모, 루트 커밋 · 얕은 클론의 경계 커밋은 빈 트리).
//! - 상태는 경로마다 하나다([`Touched`]): 옛 쪽은 그 경로를 처음 바꾼 커밋의 첫 부모, 새 쪽은 마지막으로 바꾼 커밋이다. 그래서 한
//!   경로는 두 줄이 되지 않는다. 양쪽이 같은 경로(더했다가 지움 · 바꿨다가 되돌림)는 빠진다.
//! - 이름 바뀜은 그 위에 얹는 짝이다: 커밋마다 찾은 이름 바뀜을 이어 새 경로가 어느 경로에서 왔는지 들고 있다가, 온 경로가 지워지고
//!   새 경로가 더해졌으면 한 줄로 묶는다. 온 경로에 다른 파일이 다시 생겼으면 묶지 않는다(수정 + 추가).
//! - 고른 커밋이 이어진 범위(가장 새것이 하나이고 그 첫 부모 줄을 `base` 바로 뒤까지 골랐다, [`range_base`])면 상태를 `base` · `tip`
//!   의 트리로 맞춘다: 목록은 이름 바뀜 짝을 빼고 `git diff <base> <tip>` 과 같다. 맞추지 않으면 갈라진 이력에서 어긋난다 — 본줄이
//!   이름을 바꾼 파일을 곁가지가 옛 이름으로 고쳤거나, 곁가지가 `base` 보다 앞에서 갈라졌을 때.
//! - 이어진 범위가 아니면(본줄의 사이에 고르지 않은 커밋이 끼거나, 머지되지 않은 갈래 · 머지에서 떨어진 곁가지 커밋을 함께 고름)
//!   맞출 양끝이 없다. 고르지 않은 커밋만 바꾼 파일은 목록에 없지만, 고른 커밋도 바꾼 파일의 diff 에는 그 커밋의 변경이 섞인다
//!   (IntelliJ 와 같다). 여러 갈래가 함께 바꾼 경로의 새 쪽은 로그에서 위에 있는 커밋의 것이다.
//! - 고른 커밋이 [`COMBINED_COMMITS_MAX`] 를 넘으면 invalid params. 커밋 사이마다 `stopped` 를 보고, 멈추라면 `CANCELLED` 다.

use std::collections::{BTreeMap, HashMap, HashSet};

use gix::ObjectId;
use gix::bstr::{BString, ByteSlice};
use gix::revision::walk::Sorting;
use gix::traverse::commit::simple::CommitTimeOrder;
use pw_fs::limits::READ_ONLY_MAX;
use pw_lang::HEAD_BYTES;
use pw_lang::attributes::RepoAttributes;
use pw_rpc::RpcError;

use super::changes::{
    Counted, PathFilter, Side, Stats, class, generated_flag, index_changes, internal, kind,
    parent_dir, side_at, tree_of, tree_state,
};
use super::methods::{CombinedFile, FileStatus, GitCombinedChanges, GitCombinedChangesParams};
use crate::Opened;

/// 한 번에 합칠 수 있는 커밋 수. 커밋마다 트리 둘을 펴서 견주므로 큰 저장소에서 수백 개면 초 단위가 걸린다. UI 는 이 수를 넘기면
/// 부르지 않고 그렇다고 보인다(`apps/desktop/src/git/log/commit-detail.tsx` 의 `COMBINED_COMMITS_MAX` — 값을 함께 바꾼다).
pub const COMBINED_COMMITS_MAX: usize = 300;

/// [`range_base`] 가 조상을 따라가 보는 커밋 수의 상한. 넘으면 이어진 범위가 아닌 것으로 본다(곁가지를 함께 골랐을 때만 걷는다).
/// 한도까지 걷는 데 release 빌드로 0.14초, commit-graph 가 있으면 7 ms 다(debug 는 2초 남짓 — `git fast-import` 로 만든 6만 커밋 한 줄에
/// 곁가지 하나를 머지하고 그 둘을 골라 `range_base` 만 쟀다).
const RANGE_WALK_MAX: usize = 50_000;

/// 고른 커밋이 바꾼 경로 하나의 양쪽.
struct Touched {
    /// 처음 바꾼 커밋 앞의 그 경로(없으면 그때 없었다).
    old: Option<Side>,
    /// `old` 를 읽은 커밋(처음 바꾼 커밋의 첫 부모). `None` 이면 빈 트리.
    old_commit: Option<ObjectId>,
    /// 마지막으로 바꾼 커밋 뒤의 그 경로(없으면 지워졌다).
    new: Option<Side>,
    /// `new` 를 읽은 커밋.
    new_commit: ObjectId,
}

/// 고른 커밋 하나.
struct Chosen {
    id: ObjectId,
    tree: ObjectId,
    parents: Vec<ObjectId>,
}

/// 연 저장소에서 고른 커밋들의 합친 변경. `stopped` 가 참을 돌려주면 멈추고 `CANCELLED`.
pub fn combined(
    opened: &Opened,
    params: &GitCombinedChangesParams,
    stopped: &dyn Fn() -> bool,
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
    let mut chosen: Vec<Chosen> = Vec::with_capacity(params.commits.len());
    for rev in &params.commits {
        let commit = super::commit(repo, rev)?;
        if chosen.iter().all(|c| c.id != commit.id) {
            chosen.push(Chosen {
                id: commit.id,
                tree: tree_of(&commit)?,
                parents: super::parent_ids(repo, &commit)?,
            });
        }
    }

    let mut paths = touched_paths(repo, &chosen, stopped)?;
    if let Some((base, tip)) = range_base(repo, &chosen, stopped)? {
        settle(repo, &mut paths.touched, base, tip)?;
    }
    let files = rows(paths);

    let work_tree = &opened.target.work_tree;
    let attributes = RepoAttributes::load(
        work_tree,
        Some(repo.common_dir()),
        files.iter().map(|f| parent_dir(f.side().path.as_ref())),
    );
    let files = files
        .iter()
        .map(|f| {
            let side = f.side();
            let head = head_of(repo, side);
            CombinedFile {
                status: f.status,
                path: side.path.to_str_lossy().into_owned(),
                old_path: match (f.status, &f.old) {
                    (FileStatus::Renamed, Some(old)) => Some(old.path.to_str_lossy().into_owned()),
                    _ => None,
                },
                old_commit: f.old_commit.map(|c| c.to_string()),
                new_commit: f.new_commit.to_string(),
                generated: generated_flag(&attributes, side.path.as_ref(), head.as_deref()),
            }
        })
        .collect();
    Ok(GitCombinedChanges {
        commits: chosen.iter().map(|c| c.id.to_string()).collect(),
        files,
    })
}

/// 커밋을 하나씩 첫 부모와 견준 결과.
struct Paths {
    touched: BTreeMap<BString, Touched>,
    /// 이름이 바뀌어 온 경로 → 고른 커밋들 앞에서의 경로.
    origin: HashMap<BString, BString>,
}

fn touched_paths(
    repo: &gix::Repository,
    chosen: &[Chosen],
    stopped: &dyn Fn() -> bool,
) -> Result<Paths, RpcError> {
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
    let mut touched: BTreeMap<BString, Touched> = BTreeMap::new();
    let mut origin: HashMap<BString, BString> = HashMap::new();
    // 이어진 범위면 앞 커밋의 트리가 다음 커밋의 첫 부모 트리다 — 한 번 편 것을 다시 쓴다.
    let mut last: Option<(ObjectId, gix::index::State)> = None;
    for commit in chosen.iter().rev() {
        if stopped() {
            return Err(RpcError::cancelled());
        }
        let parent = commit.parents.first().copied();
        let parent_tree = match parent {
            Some(p) => Some(tree_of(&repo.find_commit(p).map_err(internal)?)?),
            None => None,
        };
        let lhs = match (&last, parent_tree) {
            (Some((tree, state)), Some(pt)) if *tree == pt => state.clone(),
            (_, pt) => tree_state(repo, pt)?,
        };
        let rhs = tree_state(repo, Some(commit.tree))?;
        let entries = index_changes(repo, lhs, rhs.clone(), &filter, &mut cache, &objects)?;
        cache.clear_resource_cache_keep_allocation();
        last = Some((commit.tree, rhs));
        let mut touch = |path: &BString, old: Option<&Side>, new: Option<&Side>| {
            let t = touched.entry(path.clone()).or_insert_with(|| Touched {
                old: old.cloned(),
                old_commit: parent,
                new: None,
                new_commit: commit.id,
            });
            t.new = new.cloned();
            t.new_commit = commit.id;
        };
        for entry in &entries {
            match (&entry.old, &entry.new) {
                (Some(old), Some(new)) if old.path != new.path => {
                    touch(&old.path, Some(old), None);
                    touch(&new.path, None, Some(new));
                    let from = origin.remove(&old.path).unwrap_or_else(|| old.path.clone());
                    origin.insert(new.path.clone(), from);
                }
                // `origin` 은 둔다 — 곁가지가 한 이름 바뀜을 머지에서 추가로 다시 본 것일 수 있다(지운 자리면 이미 없다).
                (None, Some(new)) => touch(&new.path, None, Some(new)),
                (Some(old), None) => {
                    touch(&old.path, Some(old), None);
                    origin.remove(&old.path);
                }
                (Some(old), Some(new)) => touch(&new.path, Some(old), Some(new)),
                (None, None) => {}
            }
        }
    }
    Ok(Paths { touched, origin })
}

/// 고른 커밋이 이어진 범위면 그 `(base, tip)`. `base` 가 `None` 이면 빈 트리(첫 부모 줄을 루트 커밋까지 골랐다).
///
/// `tip` 은 다른 고른 커밋의 부모가 아닌 하나뿐인 커밋이고, `base` 는 `tip` 의 첫 부모 줄이 고른 것을 처음 벗어나는 커밋이다. 그
/// 사이의 줄을 모두 골랐으므로 `base` → `tip` 의 변경은 모두 그 줄의 커밋(머지면 들여온 것 전부)이 한 것이다 — 곁가지를 머지에서부터
/// 일부만 골라도 그렇다. `base` 의 조상도 골랐으면(더 옛것까지 띄엄띄엄 고름) 그 커밋의 변경이 `base` 에 이미 들어 있으므로 범위로
/// 보지 않는다. 그런 커밋이 있을 수 없으면(고르지 않은 부모가 `base` 하나뿐이고 루트 커밋이 없다 — 가장 흔하다) 걷지 않는다. 걸으면
/// 없음을 알 때까지 `base` 의 조상을 모두 보고, [`RANGE_WALK_MAX`] 를 넘으면 범위로 보지 않는다.
fn range_base(
    repo: &gix::Repository,
    chosen: &[Chosen],
    stopped: &dyn Fn() -> bool,
) -> Result<Option<(Option<ObjectId>, ObjectId)>, RpcError> {
    let by_id: HashMap<ObjectId, &Chosen> = chosen.iter().map(|c| (c.id, c)).collect();
    let parents: HashSet<ObjectId> = chosen.iter().flat_map(|c| c.parents.clone()).collect();
    let mut tips = chosen.iter().filter(|c| !parents.contains(&c.id));
    let (Some(tip), None) = (tips.next(), tips.next()) else {
        return Ok(None);
    };
    let mut at = tip;
    let base = loop {
        match at.parents.first() {
            None => return Ok(Some((None, tip.id))),
            Some(p) => match by_id.get(p) {
                Some(next) => at = next,
                None => break *p,
            },
        }
    };
    let range = Some((Some(base), tip.id));
    let outside = parents.iter().filter(|p| !by_id.contains_key(*p)).count();
    if outside == 1 && chosen.iter().all(|c| !c.parents.is_empty()) {
        return Ok(range);
    }
    // 새것부터 보는 것은 고른 커밋을 일찍 만나려는 것뿐이다. 시각으로 끊지 않는다 — 부모보다 이른 시각의 커밋(시계가 틀린 기기)
    // 뒤에 있는 것을 놓쳐, 그 커밋만 바꾼 파일이 말없이 목록에서 빠진다.
    let walk = repo
        .rev_walk([base])
        .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst))
        .all()
        .map_err(internal)?;
    for (n, info) in walk.enumerate() {
        if stopped() {
            return Err(RpcError::cancelled());
        }
        if n >= RANGE_WALK_MAX || by_id.contains_key(&info.map_err(internal)?.id) {
            return Ok(None);
        }
    }
    Ok(range)
}

/// 경로마다의 양쪽을 `base` · `tip` 의 트리로 맞춘다. 이미 같은 쪽은 그 커밋(처음 · 마지막으로 바꾼 커밋)을 남긴다.
fn settle(
    repo: &gix::Repository,
    touched: &mut BTreeMap<BString, Touched>,
    base: Option<ObjectId>,
    tip: ObjectId,
) -> Result<(), RpcError> {
    let state = |commit: Option<ObjectId>| {
        let tree = match commit {
            Some(id) => Some(tree_of(&repo.find_commit(id).map_err(internal)?)?),
            None => None,
        };
        tree_state(repo, tree)
    };
    let (old, new) = (state(base)?, state(Some(tip))?);
    for (path, t) in touched {
        let at_base = side_at(&old, path.as_ref());
        if at_base != t.old {
            t.old = at_base;
            t.old_commit = base;
        }
        let at_tip = side_at(&new, path.as_ref());
        if at_tip != t.new {
            t.new = at_tip;
            t.new_commit = tip;
        }
    }
    Ok(())
}

/// 목록의 한 줄.
struct Row {
    status: FileStatus,
    old: Option<Side>,
    old_commit: Option<ObjectId>,
    new: Option<Side>,
    new_commit: ObjectId,
}

impl Row {
    /// 목록의 자리(새 쪽, 지워졌으면 옛 쪽).
    fn side(&self) -> &Side {
        self.new
            .as_ref()
            .or(self.old.as_ref())
            .expect("a row has at least one side")
    }
}

/// 바뀐 경로만 남기고 이름 바뀜을 묶는다. 새 경로 차례다(지워졌으면 옛 경로).
fn rows(paths: Paths) -> Vec<Row> {
    let Paths {
        mut touched,
        origin,
    } = paths;
    touched.retain(|_, t| t.old != t.new);
    // 새 경로 → 온 경로. 온 경로는 한 번만 쓴다(한 파일을 갈래마다 다른 이름으로 바꾼 경우 앞 경로가 갖는다).
    let mut from: HashMap<BString, BString> = HashMap::new();
    let mut used: HashSet<&BString> = HashSet::new();
    for (path, t) in &touched {
        let (None, Some(new)) = (&t.old, &t.new) else {
            continue;
        };
        let Some(source) = origin.get(path) else {
            continue;
        };
        let gone = touched.get(source).filter(|s| s.new.is_none());
        let Some(old) = gone.and_then(|s| s.old.as_ref()) else {
            continue;
        };
        if class(old.mode) == class(new.mode) && used.insert(source) {
            from.insert(path.clone(), source.clone());
        }
    }
    let used: HashSet<BString> = used.into_iter().cloned().collect();
    let mut sources: HashMap<BString, Touched> = HashMap::new();
    for path in &used {
        if let Some(t) = touched.remove(path) {
            sources.insert(path.clone(), t);
        }
    }
    touched
        .into_iter()
        .map(|(path, t)| {
            let source = from.get(&path).and_then(|p| sources.remove(p));
            let (status, old, old_commit) = match (source, t.old, &t.new) {
                (Some(s), ..) => (FileStatus::Renamed, s.old, s.old_commit),
                (None, None, _) => (FileStatus::Added, None, t.old_commit),
                (None, Some(old), None) => (FileStatus::Deleted, Some(old), t.old_commit),
                (None, Some(old), Some(new)) if class(old.mode) != class(new.mode) => {
                    (FileStatus::TypeChanged, Some(old), t.old_commit)
                }
                (None, old, _) => (FileStatus::Modified, old, t.old_commit),
            };
            Row {
                status,
                old,
                old_commit,
                new: t.new,
                new_commit: t.new_commit,
            }
        })
        .collect()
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
