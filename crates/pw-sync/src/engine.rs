//! 동기화 한 번(19-v1-plan V1-29): 받기 → 3방향 병합(기준 = 마지막 동기화 커밋) → 쓰기 → 커밋 · 보내기.
//!
//! - **쓰기 전에 판정한다**: 모든 파일을 병합해 본 뒤 충돌이 하나라도 있으면 아무 파일도 쓰지 않고 보내지도 않는다(기준도 그대로).
//!   쓰기 직전에는 이 기기의 파일이 병합 때 읽은 그대로인지 모두 다시 보고, 하나라도 바뀌었으면 쓰지 않는다.
//! - **받은 저장소는 믿지 않는다**([`check_remote`]): 링크 · 서브모듈 · UTF-8 이 아니거나 ASCII 밖 글자(유니코드 꼴)가 든 경로 ·
//!   `..` · 절대 경로 · 역슬래시 · `.git` 조각 · 대소문자만 다른 두 경로 · 파일 수와 크기 상한([`Limits`])을 넘는 저장소는 멈춘다.
//!   그 밖에 대상 표(`crate::targets`)에 맞지 않는 경로는 쓰지 않고 저장소에 그대로 둔다(다른 판의 앱이 더 싣는 파일). 이 기기에
//!   쓰는 경로는 대상 표가 만든 경로뿐이다.
//! - 쓰기는 파일마다 원자적이다(같은 폴더의 임시 파일 + rename, `pw_core::config::write::apply_planned`). 링크는 대상 파일을
//!   고친다(dotfiles). 쓴 뒤 전역 설정을 다시 읽는다 — 파일 감시도 `config.changed` 로 받는다.
//! - 보내기가 거절되면(그 사이 다른 기기가 보냈다) 이 기기에 쓴 것은 남고 기준은 그대로다 — 다음 동기화가 다시 받아 합친다(이미
//!   받은 키는 양쪽이 같아 충돌이 아니다).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use pw_core::config::AppPaths;
use pw_core::config::write::{Links, PlannedEdit, apply_planned};

use crate::merge::{self, Change};
use crate::repo::{GitError, REMOTE_REF, Repo, TreeEntry, check_url};
use crate::review::Pending;
use crate::targets::{self, FileKind, TargetOptions};
use crate::{
    SyncConflict, SyncFailReason, SyncFailure, SyncFirstSync, SyncIgnoredKey, SyncOutcome,
    SyncReport, SyncResolution,
};

/// 받은 저장소의 상한.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// 저장소 커밋의 파일 수.
    pub files: usize,
    /// 파일 하나의 크기(설정 파일의 읽기 상한과 같다 — `pw_core::config::robust::MAX_CONFIG_BYTES`).
    pub file_bytes: u64,
    /// 파일 크기의 합.
    pub total_bytes: u64,
    /// 받은 뒤 저장소 객체의 디스크 크기.
    pub repo_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            files: 1_000,
            file_bytes: pw_core::config::robust::MAX_CONFIG_BYTES,
            total_bytes: 16 * 1024 * 1024,
            repo_bytes: 64 * 1024 * 1024,
        }
    }
}

/// 한 번 돌리는 데 필요한 것.
pub struct Run<'a> {
    pub paths: &'a AppPaths,
    pub repo: &'a Repo,
    pub url: &'a str,
    pub options: TargetOptions,
    /// 마지막 동기화 커밋.
    pub base: Option<&'a str>,
    pub limits: Limits,
    /// 시험: 병합 뒤 · 쓰기 전에 부른다.
    pub before_write: Option<&'a Hook>,
    /// 지금의 검토 대기(`crate::review`).
    pub held: &'a [Pending],
    /// 이 기기의 이름 — 보내는 커밋의 `Pitwall-Device` 꼬리말.
    pub device: &'a str,
    /// 앞 동기화의 충돌에서 사람이 고른 값.
    pub resolutions: &'a [SyncResolution],
    /// 첫 동기화의 갈래(함께 동기화한 적이 없고 양쪽에 설정이 있을 때만 쓴다).
    pub first: Option<SyncFirstSync>,
}

/// 시험이 병합과 쓰기 사이에 끼우는 일.
pub type Hook = Box<dyn Fn() + Send + Sync>;

/// 끝난 동기화. `base` 는 성공했을 때 새 기준 커밋이다.
pub struct Finished {
    pub report: SyncReport,
    pub base: Option<String>,
    /// 이 기기 파일을 썼다.
    pub wrote: bool,
    /// 동기화가 끝까지 갔으면 새 검토 대기 목록(아니면 `None` — 앞 목록을 그대로 둔다).
    pub held: Option<Vec<Pending>>,
}

fn failure(reason: SyncFailReason, message: impl Into<String>) -> SyncFailure {
    SyncFailure {
        reason,
        message: message.into(),
    }
}

fn git_failure(e: GitError) -> SyncFailure {
    match e {
        GitError::Cancelled => failure(SyncFailReason::Cancelled, "cancelled"),
        e => failure(SyncFailReason::Git, e.to_string()),
    }
}

/// 받기의 실패. git 의 객체 검사(`fetch.fsckObjects` — `..` · `.git` 이 든 트리)에 걸린 것은 「안전하지 않은 저장소」 다.
fn fetch_failure(e: GitError) -> SyncFailure {
    match e {
        GitError::Failed { ref stderr, .. } if stderr.contains("fsck") => failure(
            SyncFailReason::UnsafeRepository,
            format!(
                "git refused the repository's contents (a path such as `..` or `.git`); nothing was synced: {}",
                stderr.trim()
            ),
        ),
        e => git_failure(e),
    }
}

/// 상한을 넘었다 — 받은 것을 치우고(다음에 원격을 고치면 된다) 까닭을 사람에게 보인다(리뷰 S2).
async fn too_large(repo: &Repo, what: String) -> SyncFailure {
    let cleaned = repo.cleanup().await;
    if let Err(e) = &cleaned {
        tracing::warn!(target: "pw_sync", %e, "cannot clean the sync repository after it went over the limit");
    }
    failure(
        SyncFailReason::TooLarge,
        format!(
            "{what}. Nothing was synced{}; make the repository smaller (keep only Pitwall settings in it) and sync again",
            if cleaned.is_ok() {
                " and the downloaded data was removed"
            } else {
                ""
            }
        ),
    )
}

/// 대상으로 본 저장소 파일.
struct RemoteFile {
    entry: TreeEntry,
}

/// 받은 커밋의 목록을 판정한다: 대상 파일과, 대상 밖이라 그대로 둘 파일. 이상하면 멈춘다(모듈 문서).
fn check_remote(
    entries: Vec<TreeEntry>,
    options: TargetOptions,
    limits: Limits,
) -> Result<(BTreeMap<String, RemoteFile>, Vec<TreeEntry>), SyncFailure> {
    if entries.len() > limits.files {
        return Err(failure(
            SyncFailReason::TooLarge,
            format!(
                "the repository has {} files; at most {} are synced",
                entries.len(),
                limits.files
            ),
        ));
    }
    let mut total = 0u64;
    let mut folded: HashMap<String, String> = HashMap::new();
    let mut files = BTreeMap::new();
    let mut carried = Vec::new();
    for entry in entries {
        let path = entry.path.clone();
        let unsafe_entry = |why: &str| {
            failure(
                SyncFailReason::UnsafeRepository,
                format!("the repository entry `{path}` {why}; nothing was synced"),
            )
        };
        if !entry.utf8 || !path.is_ascii() {
            return Err(unsafe_entry("is not a plain ASCII path"));
        }
        if !matches!(entry.mode.as_str(), "100644" | "100755") || entry.kind != "blob" {
            return Err(unsafe_entry("is not a plain file (a link or a submodule)"));
        }
        if path.starts_with('/')
            || path.split('/').any(|part| {
                part.is_empty()
                    || part == "."
                    || part == ".."
                    || part.eq_ignore_ascii_case(".git")
                    || part
                        .bytes()
                        .any(|b| b.is_ascii_control() || b == b'\\' || b == b':')
            })
        {
            return Err(unsafe_entry("is not a relative path inside the repository"));
        }
        if let Some((other, mine)) = fold_into(&mut folded, &path) {
            return Err(unsafe_entry(&format!(
                "has `{mine}`, which differs from `{other}` only in letter case — rename one of them in the \
                 repository"
            )));
        }
        let size = entry.size.unwrap_or(u64::MAX);
        total = total.saturating_add(size);
        if total > limits.total_bytes {
            return Err(failure(
                SyncFailReason::TooLarge,
                format!(
                    "the repository's files are larger than {} bytes in all",
                    limits.total_bytes
                ),
            ));
        }
        match targets::classify(&path, options) {
            Some(_) => {
                if size > limits.file_bytes {
                    return Err(failure(
                        SyncFailReason::TooLarge,
                        format!(
                            "`{path}` in the repository is larger than {} bytes",
                            limits.file_bytes
                        ),
                    ));
                }
                files.insert(path, RemoteFile { entry });
            }
            None => carried.push(entry),
        }
    }
    Ok((files, carried))
}

/// 이 기기 파일을 글로. 없으면 `None`.
fn read_local(path: &Path) -> Result<Option<String>, SyncFailure> {
    match pw_core::config::robust::read_config(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(failure(
            SyncFailReason::InvalidFile,
            format!("cannot read {}: {e}", path.display()),
        )),
    }
}

fn text_of(bytes: Vec<u8>, what: &str) -> Result<String, SyncFailure> {
    String::from_utf8(bytes).map_err(|_| {
        failure(
            SyncFailReason::InvalidFile,
            format!("{what} is not UTF-8 text"),
        )
    })
}

/// 이 기기에 할 쓰기 하나.
enum LocalWrite {
    Write(PlannedEdit),
    Delete { path: PathBuf, before: String },
}

/// 동기화 한 번. 결과는 늘 보고서다(실패도).
/// 실패해도 이미 쓴 파일은 `written` 에 실린다(리뷰 B2 — 보고가 디스크와 같다).
pub async fn run(run: Run<'_>) -> Finished {
    let mut written = Vec::new();
    match run_inner(&run, &mut written).await {
        Ok(done) => done,
        Err(error) => {
            let wrote = !written.is_empty();
            Finished {
                report: SyncReport {
                    written,
                    ..SyncReport::failed(error)
                },
                base: None,
                wrote,
                held: None,
            }
        }
    }
}

async fn run_inner(run: &Run<'_>, written: &mut Vec<String>) -> Result<Finished, SyncFailure> {
    let repo = run.repo;
    repo.prepare(run.url).await.map_err(git_failure)?;
    check_git_config(repo).await?;
    match repo.fetch(run.limits.repo_bytes).await {
        Ok(()) => {}
        Err(GitError::TooLarge { bytes }) => {
            return Err(too_large(
                repo,
                format!(
                    "the repository download passed {bytes} bytes (at most {} are accepted) and was stopped",
                    run.limits.repo_bytes
                ),
            )
            .await);
        }
        Err(e) => return Err(fetch_failure(e)),
    }
    let bytes = repo.object_bytes().await.map_err(git_failure)?;
    if bytes > run.limits.repo_bytes {
        return Err(too_large(
            repo,
            format!(
                "the repository takes {bytes} bytes; at most {} are accepted",
                run.limits.repo_bytes
            ),
        )
        .await);
    }

    // 받은 쪽.
    let head = repo.commit_of(REMOTE_REF).await.map_err(git_failure)?;
    // 받은 값을 보낸 기기와 그 때(검토 대기에 싣는다).
    let (from, at) = match &head {
        Some(head) => repo.origin_of(head).await.map_err(git_failure)?,
        None => (None, 0),
    };
    let (remote_files, carried) = match &head {
        Some(head) => match check_remote(
            repo.list(head).await.map_err(git_failure)?,
            run.options,
            run.limits,
        ) {
            Ok(checked) => checked,
            Err(e) if e.reason == SyncFailReason::TooLarge => {
                return Err(too_large(repo, e.message).await);
            }
            Err(e) => return Err(e),
        },
        None => (BTreeMap::new(), Vec::new()),
    };
    let remote_text = read_blobs(repo, &remote_files, "the repository's").await?;

    // 기준 쪽. 기준 커밋이 저장소에 없으면(다른 저장소로 바꾼 뒤 · 지운 저장소) 기준 없이 합친다.
    let base_commit = match run.base {
        Some(base) => repo.commit_of(base).await.map_err(git_failure)?,
        None => None,
    };
    let base_text = match &base_commit {
        Some(base) => {
            let entries = repo.list(base).await.map_err(git_failure)?;
            let files: BTreeMap<String, RemoteFile> = entries
                .into_iter()
                .filter(|e| e.utf8 && e.kind == "blob")
                .filter(|e| targets::classify(&e.path, run.options).is_some())
                .map(|e| (e.path.clone(), RemoteFile { entry: e }))
                .collect();
            read_blobs(repo, &files, "the last synced").await?
        }
        None => BTreeMap::new(),
    };

    // 이 기기 쪽. `$DATA` · `$STATE` · `$CACHE` 아래에 놓이는 대상 경로는 어느 쪽에서 왔든 다루지 않는다.
    let excluded = [
        run.paths.data.as_path(),
        run.paths.state.as_path(),
        run.paths.cache.as_path(),
    ];
    let config = &run.paths.config;
    let local_list = targets::local_targets(config, &excluded, run.options).map_err(|e| {
        failure(
            SyncFailReason::InvalidFile,
            format!("cannot list {}: {e}", config.display()),
        )
    })?;
    let mut rels: BTreeSet<String> = local_list.iter().cloned().collect();
    rels.extend(remote_text.keys().cloned());
    rels.extend(base_text.keys().cloned());
    let rels: Vec<String> = rels
        .into_iter()
        .filter(|rel| !is_excluded(config, rel, &excluded))
        .collect();
    // 대소문자만 다른 두 경로는 대소문자를 가리지 않는 파일 시스템(macOS · Windows 기본)에서 같은 파일이다. 이 기기 · 저장소 ·
    // 기준 어느 쪽에서 왔든 하나로 보고, 겹치면 아무것도 하지 않고 멈춘다 — 따로 병합하면 한 파일을 두 번 쓰고 사람의 키를
    // 지우며, 쌍을 저장소로 보내 모든 기기가 그 저장소를 거절하게 된다(리뷰 B1). 대상 이름은 ASCII 만이라(`targets::is_segment`)
    // 유니코드 정규화는 필요 없다.
    let origin = |rel: &str| {
        let mut from = Vec::new();
        if local_list.iter().any(|l| l == rel) {
            from.push("this machine");
        }
        if remote_text.contains_key(rel) {
            from.push("the repository");
        }
        if base_text.contains_key(rel) {
            from.push("the last sync");
        }
        from.join(", ")
    };
    // 경로 전체만이 아니라 폴더 조각마다 접는다(`projects/Mine/…` 와 `projects/mine/…` 는 한 폴더 — 델타 리뷰 B1'), 대상 밖이라
    // 그대로 보낼 저장소 경로(`KEYMAP.toml`)도 함께 넣는다(델타 리뷰 F1 — 그래야 보내는 쪽 판정이 겹친 가드가 된다).
    let mut folded: HashMap<String, String> = HashMap::new();
    let mut seen: HashMap<String, String> = HashMap::new();
    let carried_paths: Vec<&String> = carried.iter().map(|e| &e.path).collect();
    for path in rels.iter().chain(carried_paths.iter().copied()) {
        if let Some((other, mine)) = fold_into(&mut folded, path) {
            let first = seen
                .get(&other.to_ascii_lowercase())
                .cloned()
                .unwrap_or(other.clone());
            let from = |p: &str| {
                if carried_paths.iter().any(|c| c.as_str() == p) {
                    "the repository".to_owned()
                } else {
                    origin(p)
                }
            };
            return Err(failure(
                SyncFailReason::UnsafeRepository,
                format!(
                    "`{other}` (in `{first}`, from {}) and `{mine}` (in `{path}`, from {}) differ only in letter case \
                     and are the same on this machine; nothing was synced — rename one of them so both machines and \
                     the repository use the same name",
                    from(&first),
                    from(path)
                ),
            ));
        }
        for prefix in prefixes(path) {
            seen.entry(prefix.to_ascii_lowercase())
                .or_insert_with(|| path.clone());
        }
    }
    // 이 기기 디스크의 실제 이름과도 견준다: 받은 경로의 조각이 디스크에 다른 철자로 있으면(대상 밖 폴더 · 빈 폴더 포함) 그
    // 철자의 폴더에 쓰이게 된다 — 쓰기 전에 멈추고 두 경로를 보인다.
    let mut listed: HashMap<PathBuf, Vec<String>> = HashMap::new();
    for rel in &rels {
        if let Some(disk) = disk_twin(config, rel, &mut listed) {
            return Err(failure(
                SyncFailReason::UnsafeRepository,
                format!(
                    "`{rel}` (from {}) would land in `{disk}` on this machine, which differs only in letter case; \
                     nothing was synced — rename one of them so this machine and the repository use the same name",
                    origin(rel)
                ),
            ));
        }
    }

    // 첫 동기화: 기준이 없고(함께 동기화한 적이 없다 — 첫 켜기 · 저장소를 바꾼 뒤) 이 기기와 저장소가 둘 다 설정을 담고 있으면
    // 사람이 어떻게 시작할지 고른다(V1-30). 한쪽이 비었으면 물을 것이 없다 — 빈 쪽이 받는다(빈 기기로 저장소를 덮자고 묻지
    // 않는다).
    let first = if base_commit.is_none() && !remote_text.is_empty() && !local_list.is_empty() {
        match run.first {
            Some(first) => Some(first),
            // 기준 없는 충돌은 「합치기」 에서만 난다 — 그 충돌의 고르기가 `first` 없이 와도 합치기로 읽는다(리뷰 B1: 웹뷰가
            // 그때의 갈래를 기억하는 데 기대지 않는다).
            // 해소가 전부 기준 없는 충돌의 것일 때만 — 기준이 있던 충돌의 옛 고르기(기준 커밋을 잃은 저장소)는 되묻는다(델타
            // 리뷰 R-a).
            None if !run.resolutions.is_empty()
                && run.resolutions.iter().all(|r| r.base.is_none()) =>
            {
                Some(SyncFirstSync::Merge)
            }
            None => {
                return Err(failure(
                    SyncFailReason::FirstSyncChoice,
                    "this machine and the repository both hold settings and have not synced together yet; choose \
                     whether to overwrite the repository, take the repository's settings or merge them — nothing \
                     was synced",
                ));
            }
        }
    } else {
        None
    };

    // 병합 — 쓰기 전에 모두 판정한다.
    let mut conflicts = Vec::new();
    let mut ignored = Vec::new();
    let mut writes: Vec<(String, LocalWrite)> = Vec::new();
    let mut outgoing: BTreeMap<String, Change> = BTreeMap::new();
    let mut new_held: Vec<Pending> = Vec::new();
    for rel in &rels {
        let Some(kind) = targets::classify(rel, run.options) else {
            continue;
        };
        let path = targets::local_path(config, rel);
        let local = read_local(&path)?;
        let remote = remote_text.get(rel).map(String::as_str);
        let base = base_text.get(rel).map(String::as_str);
        let held_keys: merge::Held = run
            .held
            .iter()
            .filter(|p| p.file == *rel)
            .filter_map(|p| {
                let key = p.key.clone()?;
                Some((key, p.local.as_deref().and_then(merge::canonical_text)))
            })
            .collect();
        // 파일째 검토 대기를 들고 있으면 그때의 이 기기 파일을 기준으로 병합한다(델타 리뷰 2 B1). 기준 커밋은 이미 받은 값이라
        // 그대로 쓰면, 받은 값이 또 바뀔 때 들고 있는 차이가 「이 기기의 바뀜」 으로 읽혀 충돌로 동기화 전체가 멈춘다. 들 때의
        // 이 기기 파일을 기준으로 두면 받은 쪽의 바뀜은 다시 검토 대기로, 사람이 그 사이 고친 다른 키는 이 기기의 바뀜으로 간다.
        let held_file = (kind == FileKind::Reviewed)
            .then(|| run.held.iter().find(|p| p.file == *rel && p.key.is_none()))
            .flatten();
        let base = match held_file {
            Some(p) => p.local.as_deref(),
            None => base,
        };
        // 첫 동기화의 갈래는 기준을 고르는 것이다: 「저장소 것 받기」 는 이 기기 파일을 기준으로 두어 모든 차이를 저장소의
        // 바뀜으로(받을 때 검토는 그대로), 「이 기기 것으로 덮기」 는 저장소 파일을 기준으로 두어 모든 차이를 이 기기의 바뀜으로
        // 읽는다. 「합치기」 는 기준 없이 합친다.
        let base = match first {
            Some(SyncFirstSync::TakeRepository) => local.as_deref(),
            Some(SyncFirstSync::OverwriteRepository) => remote,
            Some(SyncFirstSync::Merge) | None => base,
        };
        let picks: merge::Picks = run
            .resolutions
            .iter()
            .filter(|r| r.file == *rel)
            .map(|r| {
                (
                    r.key.clone(),
                    merge::Pick {
                        pick: r.pick,
                        local: r.local.clone(),
                        remote: r.remote.clone(),
                        base: r.base.clone(),
                    },
                )
            })
            .collect();
        let mut merged =
            merge::merge_file_with(kind, base, local.as_deref(), remote, &held_keys, &picks)
                .map_err(|e| failure(SyncFailReason::InvalidFile, format!("`{rel}`: {e}")))?;
        for h in std::mem::take(&mut merged.held) {
            new_held.push(Pending {
                file: rel.clone(),
                key: Some(h.key),
                local: h.local,
                remote: h.remote,
                from: from.clone(),
                at,
                changed: false,
                reasked: false,
                rejected: false,
            });
        }
        // 실행 구성 · DB 연결은 파일째 검토한다: 받은 쪽에서 온 바뀜(지움 포함)이 있으면 이 기기 파일은 쓰지 않는다. 받을 값은
        // 이 동기화 뒤 저장소에 있을 내용이다(이 기기의 다른 바뀜을 함께 보내면 그 병합 결과, 아니면 저장소 원문) — 들고 있는
        // 동안 다시 볼 때도 저장소 원문이라 같은 꼴로 견준다(델타 리뷰 2 F1).
        if kind == FileKind::Reviewed && merged.conflicts.is_empty() && merged.local != Change::Keep
        {
            let proposal = match &merged.remote {
                Change::Keep => remote.map(str::to_owned),
                Change::Write(text) => Some(text.clone()),
                Change::Delete => None,
            };
            new_held.push(Pending {
                file: rel.clone(),
                key: None,
                local: local.clone(),
                remote: proposal,
                from: from.clone(),
                at,
                changed: false,
                reasked: false,
                rejected: false,
            });
            merged.local = Change::Keep;
        }
        for key in merged.ignored {
            ignored.push(SyncIgnoredKey {
                file: rel.clone(),
                key: merge::dotted(&key),
            });
        }
        for c in merged.conflicts {
            conflicts.push(SyncConflict {
                file: rel.clone(),
                key: merge::dotted(&c.key),
                local: c.local,
                remote: c.remote,
                base: c.base,
            });
        }
        match merged.local {
            Change::Keep => {}
            Change::Write(after) => writes.push((
                rel.clone(),
                LocalWrite::Write(PlannedEdit {
                    path: path.clone(),
                    before: local.clone(),
                    after,
                }),
            )),
            Change::Delete => {
                if let Some(before) = local.clone() {
                    writes.push((rel.clone(), LocalWrite::Delete { path, before }));
                }
            }
        }
        outgoing.insert(rel.clone(), merged.remote);
    }
    if !ignored.is_empty() {
        tracing::warn!(target: "pw_sync", count = ignored.len(), "the repository held keys that are not synced (secrets or machine-local values); they were ignored");
    }
    if !conflicts.is_empty() {
        return Ok(Finished {
            report: SyncReport {
                outcome: SyncOutcome::Conflicts,
                conflicts,
                ignored,
                ..SyncReport::empty()
            },
            base: None,
            wrote: false,
            held: None,
        });
    }

    // 이 기기에 쓰면서 빠지는 이 기기의 비밀 이름 잎(받은 배열 안 표에 옮기지 못한 것 — 리뷰 B2). 값 · 이름은 싣지 않고 수만.
    let secrets_dropped: usize = writes
        .iter()
        .filter_map(|(rel, write)| match write {
            LocalWrite::Write(edit) => {
                let kind = targets::classify(rel, run.options)?;
                Some(
                    merge::secret_leaf_count(kind, edit.before.as_deref())
                        .saturating_sub(merge::secret_leaf_count(kind, Some(&edit.after))),
                )
            }
            LocalWrite::Delete { .. } => None,
        })
        .sum();
    let secrets_dropped = u32::try_from(secrets_dropped).unwrap_or(u32::MAX);
    if let Some(hook) = run.before_write {
        hook();
    }
    // 쓰기. 병합 때 읽은 그대로인지 먼저 모두 본다 — 하나라도 바뀌었으면 아무것도 쓰지 않는다.
    for (rel, write) in &writes {
        let (path, before) = match write {
            LocalWrite::Write(edit) => (&edit.path, edit.before.as_deref()),
            LocalWrite::Delete { path, before } => (path, Some(before.as_str())),
        };
        if read_local(path)?.as_deref() != before {
            return Err(failure(
                SyncFailReason::FileChanged,
                format!("`{rel}` changed while syncing; nothing was written — sync again"),
            ));
        }
    }
    for (rel, write) in &writes {
        match write {
            LocalWrite::Write(edit) => {
                if let Some(parent) = edit.path.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| {
                        failure(
                            SyncFailReason::Io,
                            format!("cannot create {}: {e}", parent.display()),
                        )
                    })?;
                }
                apply_planned(edit, Links::Follow)
                    .map_err(|e| failure(SyncFailReason::FileChanged, format!("`{rel}`: {e}")))?;
            }
            LocalWrite::Delete { path, before } => {
                if read_local(path)?.as_deref() != Some(before.as_str()) {
                    return Err(failure(
                        SyncFailReason::FileChanged,
                        format!("`{rel}` changed while syncing — sync again"),
                    ));
                }
                std::fs::remove_file(path).map_err(|e| {
                    failure(
                        SyncFailReason::Io,
                        format!("cannot remove {}: {e}", path.display()),
                    )
                })?;
            }
        }
        written.push(rel.clone());
    }
    let wrote = !written.is_empty();
    let written_now = written.clone();

    // 보낼 트리: 대상 밖 파일은 그대로, 대상 파일은 병합 결과로.
    let mut tree_files: BTreeMap<String, (String, String)> = carried
        .into_iter()
        .map(|e| (e.path, (e.mode, e.id)))
        .collect();
    for (rel, change) in &outgoing {
        match change {
            Change::Keep => {
                if let Some(file) = remote_files.get(rel) {
                    tree_files.insert(
                        rel.clone(),
                        (file.entry.mode.clone(), file.entry.id.clone()),
                    );
                }
            }
            Change::Write(text) => {
                let id = repo.write_blob(text).await.map_err(git_failure)?;
                tree_files.insert(rel.clone(), ("100644".to_owned(), id));
            }
            Change::Delete => {}
        }
    }
    // 보내는 쪽도 대소문자 쌍을 만들지 않는다(위의 판정과 `check_remote` 가 이미 막는다 — 겹쳐 둔다).
    let mut sent: BTreeMap<String, &String> = BTreeMap::new();
    for path in tree_files.keys() {
        if let Some(other) = sent.insert(path.to_ascii_lowercase(), path) {
            return Err(failure(
                SyncFailReason::UnsafeRepository,
                format!("`{other}` and `{path}` differ only in letter case; nothing was sent"),
            ));
        }
    }
    let tree = write_tree(repo, &tree_files).await?;
    let unchanged = match &head {
        Some(head) => repo.tree_of(head).await.map_err(git_failure)? == tree,
        None => tree_files.is_empty(),
    };
    let (commit, pushed) = if unchanged {
        (head.clone(), false)
    } else {
        let commit = repo
            .commit(&tree, head.as_deref(), run.device)
            .await
            .map_err(git_failure)?;
        if !repo.push(&commit).await.map_err(git_failure)? {
            return Ok(Finished {
                report: SyncReport {
                    written: written_now,
                    ..SyncReport::failed(failure(
                        SyncFailReason::RemoteMoved,
                        "another machine synced at the same time; sync again",
                    ))
                },
                base: None,
                wrote,
                held: None,
            });
        }
        (Some(commit), true)
    };
    if let Some(commit) = &commit {
        repo.keep_base(commit).await.map_err(git_failure)?;
    }
    // 받은 객체가 쌓이면 치운다(얕은 받기라 보통 작다 — 기준 커밋은 `refs/sync/base` 가 쥔다).
    if repo.object_bytes().await.map_err(git_failure)? > run.limits.repo_bytes / 2
        && let Err(e) = repo.cleanup().await
    {
        tracing::warn!(target: "pw_sync", %e, "cannot clean the sync repository");
    }
    Ok(Finished {
        report: SyncReport {
            outcome: SyncOutcome::Synced,
            written: written_now,
            pushed,
            commit: commit.clone(),
            ignored,
            secrets_dropped,
            ..SyncReport::empty()
        },
        base: commit,
        wrote,
        held: Some(crate::review::carry(run.held, new_held)),
    })
}

/// 저장소 설정에 둘 수 있는 키(`git init --bare` 가 두는 것과 원격 주소). 그 밖의 키(`core.sshCommand` ·
/// `credential.helper` · `url.<x>.insteadOf` · `remote.origin.uploadpack` 등)는 `$DATA` 에 쓸 수 있는 다른 프로세스가 둔 것으로
/// 보고 멈춘다(델타 리뷰 R2).
/// `extensions.*` 는 이름으로 고른다 — `extensions.worktreeConfig` 는 `config.worktree` 를 읽게 해 이 판정이 보지 않는 설정을
/// 들인다(델타 리뷰 2 F5). `include.*` · `includeIf.*` 도 목록에 없으니 거절된다.
const ALLOWED_LOCAL_CONFIG: [&str; 10] = [
    "extensions.objectformat",
    "extensions.refstorage",
    "core.repositoryformatversion",
    "core.filemode",
    "core.bare",
    "core.ignorecase",
    "core.precomposeunicode",
    "core.logallrefupdates",
    "core.symlinks",
    "remote.origin.url",
];

/// 저장소 설정이 예상한 키만 담고, git 이 실제로 쓸 주소(전역 · 저장소의 `insteadOf` · `pushInsteadOf` 를 거친 것)도 허용 목록을
/// 지나는가. 판정을 지난 주소가 설정으로 다른 곳 · 다른 전송으로 바뀌지 않게 한다.
async fn check_git_config(repo: &Repo) -> Result<(), SyncFailure> {
    let unexpected: Vec<String> = repo
        .local_config_keys()
        .await
        .map_err(git_failure)?
        .into_iter()
        .filter(|k| !ALLOWED_LOCAL_CONFIG.contains(&k.as_str()))
        .collect();
    // `config.worktree` 는 `extensions.worktreeConfig` 가 있어야 읽히지만, 그 파일이 있는 것만으로도 누가 손댄 것이다.
    let mut unexpected = unexpected;
    if repo.dir().join("config.worktree").exists() {
        unexpected.push("config.worktree (file)".to_owned());
    }
    if !unexpected.is_empty() {
        return Err(failure(
            SyncFailReason::UnexpectedGitConfig,
            format!(
                "the sync repository's git config holds settings Pitwall did not put there ({}); nothing was \
                 synced — remove {} and sync again",
                unexpected.join(", "),
                repo.dir().display()
            ),
        ));
    }
    let (fetch, push) = repo.effective_urls().await.map_err(git_failure)?;
    for (what, url) in [("fetches from", &fetch), ("pushes to", &push)] {
        if let Err(why) = check_url(url, repo.allows_local()) {
            return Err(failure(
                SyncFailReason::InvalidAddress,
                format!(
                    "git {what} `{url}` after rewriting the repository address (`url.<base>.insteadOf` in a git \
                     config): {why}; nothing was synced"
                ),
            ));
        }
    }
    Ok(())
}

/// 경로의 앞부분들(폴더 조각마다, 마지막은 경로 전체): `a/b/c` → `a` · `a/b` · `a/b/c`.
fn prefixes(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/')
        .map(move |(i, _)| &path[..i])
        .chain(std::iter::once(path))
}

/// `path` 의 앞부분마다 접은 이름을 `folded` 에 넣는다. 같은 접은 이름이 다른 철자로 이미 있으면 (그 철자, 이 철자).
fn fold_into(folded: &mut HashMap<String, String>, path: &str) -> Option<(String, String)> {
    for prefix in prefixes(path) {
        match folded.get(&prefix.to_ascii_lowercase()) {
            Some(other) if other != prefix => return Some((other.clone(), prefix.to_owned())),
            Some(_) => {}
            None => {
                folded.insert(prefix.to_ascii_lowercase(), prefix.to_owned());
            }
        }
    }
    None
}

/// `rel` 의 조각 가운데 이 기기 디스크에 대소문자만 다른 철자로 있는 것이 있으면 그 디스크 경로(`$CONFIG` 기준). 폴더는 실제
/// 이름을 읽어 본다(`listed` 에 모은다).
fn disk_twin(
    config: &Path,
    rel: &str,
    listed: &mut HashMap<PathBuf, Vec<String>>,
) -> Option<String> {
    let mut dir = config.to_path_buf();
    let mut disk = Vec::new();
    for part in rel.split('/') {
        let names = listed.entry(dir.clone()).or_insert_with(|| {
            std::fs::read_dir(&dir)
                .map(|entries| {
                    entries
                        .flatten()
                        .filter_map(|e| e.file_name().into_string().ok())
                        .collect()
                })
                .unwrap_or_default()
        });
        if let Some(other) = names
            .iter()
            .find(|n| n.eq_ignore_ascii_case(part) && n.as_str() != part)
        {
            disk.push(other.clone());
            return Some(disk.join("/"));
        }
        disk.push(part.to_owned());
        dir = dir.join(part);
    }
    None
}

/// `rel` 의 로컬 경로가 빼는 폴더 아래인가. 아직 없는 파일은 있는 가장 가까운 조상을 실제 경로로 풀어 본다 — 이 기기 폴더가
/// `$DATA` 를 가리키는 링크면 그 아래 새 파일도 `$DATA` 다(리뷰 R1).
fn is_excluded(config: &Path, rel: &str, excluded: &[&Path]) -> bool {
    let path = targets::local_path(config, rel);
    let real = real_path(&path);
    excluded.iter().any(|ex| {
        path.starts_with(ex)
            || std::fs::canonicalize(ex)
                .is_ok_and(|ex| path.starts_with(&ex) || real.starts_with(&ex))
    })
}

/// 있는 가장 가까운 조상을 실제 경로로 풀고 나머지 조각을 잇는다.
fn real_path(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = std::fs::canonicalize(at) {
            return rest.iter().rev().fold(real, |p, part| p.join(part));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

async fn read_blobs(
    repo: &Repo,
    files: &BTreeMap<String, RemoteFile>,
    what: &str,
) -> Result<BTreeMap<String, String>, SyncFailure> {
    let ids: Vec<String> = files.values().map(|f| f.entry.id.clone()).collect();
    let blobs = repo.blobs(&ids).await.map_err(git_failure)?;
    let mut out = BTreeMap::new();
    for ((rel, _), bytes) in files.iter().zip(blobs) {
        out.insert(rel.clone(), text_of(bytes, &format!("{what} `{rel}`"))?);
    }
    Ok(out)
}

/// 경로 → (모드, blob) 로 트리를 만든다(깊은 폴더부터).
async fn write_tree(
    repo: &Repo,
    files: &BTreeMap<String, (String, String)>,
) -> Result<String, SyncFailure> {
    type Entries = Vec<(String, String, String, String)>;
    let mut dirs: BTreeMap<String, Entries> = BTreeMap::new();
    dirs.insert(String::new(), Vec::new());
    for (path, (mode, id)) in files {
        let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
        dirs.entry(parent.to_owned()).or_default().push((
            mode.clone(),
            "blob".to_owned(),
            id.clone(),
            name.to_owned(),
        ));
        let mut dir = parent;
        while !dir.is_empty() {
            let up = dir.rsplit_once('/').map_or("", |(p, _)| p);
            dirs.entry(up.to_owned()).or_default();
            dir = up;
        }
    }
    let mut order: Vec<String> = dirs.keys().filter(|d| !d.is_empty()).cloned().collect();
    order.sort_by_key(|d| std::cmp::Reverse(d.matches('/').count()));
    for dir in order {
        let entries = dirs.remove(&dir).unwrap_or_default();
        let id = repo.write_tree(&entries).await.map_err(git_failure)?;
        let (parent, name) = dir.rsplit_once('/').unwrap_or(("", &dir));
        dirs.entry(parent.to_owned()).or_default().push((
            "040000".to_owned(),
            "tree".to_owned(),
            id,
            name.to_owned(),
        ));
    }
    let root = dirs.remove("").unwrap_or_default();
    repo.write_tree(&root).await.map_err(git_failure)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, mode: &str, size: u64) -> TreeEntry {
        TreeEntry {
            mode: mode.to_owned(),
            kind: if mode == "160000" { "commit" } else { "blob" }.to_owned(),
            id: "0".repeat(40),
            size: Some(size),
            path: path.to_owned(),
            utf8: true,
        }
    }

    fn reason(entries: Vec<TreeEntry>) -> Option<SyncFailReason> {
        check_remote(entries, TargetOptions::default(), Limits::default())
            .err()
            .map(|f| f.reason)
    }

    #[test]
    fn plain_files_pass_and_files_outside_the_table_are_carried() {
        let (files, carried) = check_remote(
            vec![
                entry("settings.toml", "100644", 10),
                entry("projects/app/run/dev.toml", "100644", 10),
                entry("README.md", "100644", 10),
                entry("settings.local.toml", "100644", 10),
            ],
            TargetOptions::default(),
            Limits::default(),
        )
        .unwrap();
        assert_eq!(
            files.keys().collect::<Vec<_>>(),
            ["projects/app/run/dev.toml", "settings.toml"]
        );
        let carried: Vec<_> = carried.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(carried, ["README.md", "settings.local.toml"]);
    }

    #[test]
    fn links_submodules_and_escaping_paths_stop_the_sync() {
        let unsafe_ = Some(SyncFailReason::UnsafeRepository);
        assert_eq!(reason(vec![entry("settings.toml", "120000", 5)]), unsafe_);
        assert_eq!(reason(vec![entry("themes", "160000", 0)]), unsafe_);
        for path in [
            "../settings.toml",
            "projects/../../x.toml",
            "/etc/x.toml",
            "themes\\..\\x.toml",
            "themes/./x.toml",
            "themes//x.toml",
            ".git/config",
            "projects/a/.GIT/hooks",
            "C:/x.toml",
            "themes/\u{0007}.toml",
        ] {
            assert_eq!(reason(vec![entry(path, "100644", 1)]), unsafe_, "{path}");
        }
    }

    #[test]
    fn unicode_forms_and_case_twins_stop_the_sync() {
        let unsafe_ = Some(SyncFailReason::UnsafeRepository);
        // 같은 이름의 NFC(é 한 글자) · NFD(e + 결합 부호) — 어느 쪽이든 ASCII 밖이다.
        assert_eq!(
            reason(vec![entry("themes/caf\u{e9}.toml", "100644", 1)]),
            unsafe_
        );
        assert_eq!(
            reason(vec![entry("themes/cafe\u{301}.toml", "100644", 1)]),
            unsafe_
        );
        let mut non_utf8 = entry("themes/x.toml", "100644", 1);
        non_utf8.utf8 = false;
        assert_eq!(reason(vec![non_utf8]), unsafe_);
        assert_eq!(
            reason(vec![
                entry("projects/app/project.toml", "100644", 1),
                entry("projects/App/project.toml", "100644", 1),
            ]),
            unsafe_
        );
    }

    #[test]
    fn a_repository_over_the_limits_stops_the_sync() {
        let too_large = Some(SyncFailReason::TooLarge);
        let limits = Limits::default();
        assert_eq!(
            reason(vec![entry(
                "settings.toml",
                "100644",
                limits.file_bytes + 1
            )]),
            too_large
        );
        let many: Vec<_> = (0..=limits.files)
            .map(|i| entry(&format!("extra/{i}.txt"), "100644", 1))
            .collect();
        assert_eq!(reason(many), too_large);
        let big: Vec<_> = (0..20)
            .map(|i| entry(&format!("extra/{i}.bin"), "100644", 1024 * 1024))
            .collect();
        assert_eq!(reason(big), too_large);
    }
}
