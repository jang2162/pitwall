//! 키 단위 3방향 병합(19-v1-plan V1-29 — Q7 ①). 기준은 마지막 동기화 커밋의 파일, 양쪽은 이 기기의 파일과 저장소의 파일이다.
//!
//! - **키**는 TOML 의 잎이다: 값(스칼라 · 배열 · 테이블의 배열)이고, 표(머리글 표 · 인라인 표)는 아래로 내려간다. 빈 표는 잎이 없다.
//! - 키마다: 양쪽이 같으면 그대로, 한쪽만 기준에서 바뀌었으면 바뀐 쪽을 받고, 양쪽이 기준과 다르게 바뀌었으면 **충돌**이다. 값의
//!   같음은 장식(공백 · 주석 · 따옴표 꼴)을 뺀 값으로 본다.
//! - 이 기기의 파일은 그 문서를 **제자리에서** 고친다(`toml_edit`) — 주석 · 서식 · 키 순서 · 동기화하지 않는 키가 남는다. 저장소의
//!   파일도 저장소 문서를 고쳐 만든다(없으면 이 기기 문서의 동기화 부분).
//! - 동기화하지 않는 키(설정 키 표의 `sync` 가 「안 함」 — 비밀 · 기기 고유)는 병합에 들지 않는다([`strip_not_synced`]): 보내는
//!   문서에서 빼고, 받은 문서에 있으면 무시하고 경고로 남긴다(그 저장소 파일은 뺀 꼴로 다시 쓴다).
//! - 한 키를 한쪽 문서에 놓을 수 없으면(한쪽은 값, 다른 쪽은 그 아래 표) 그 키도 충돌이다.
//! - 파일이 없는 쪽은 잎이 없는 문서다. 결과에 잎이 하나도 남지 않으면 그 파일을 지운다(이 기기 파일은 동기화하지 않는 키가
//!   남으면 지우지 않는다).

use std::collections::{BTreeMap, BTreeSet};

use pw_core::config::keys::{self, KeySync};
use pw_core::secret::is_secret_key;
use serde_json::Value;
use toml_edit::{DocumentMut, InlineTable, Item, Table, TableLike};

use crate::SyncPick;
use crate::targets::FileKind;

/// 키(표 이름들 + 키 이름, 조각마다 그대로).
pub type KeyPath = Vec<String>;

/// 한 파일의 바뀜.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    /// 그대로 둔다.
    Keep,
    /// 이 내용으로 쓴다.
    Write(String),
    /// 지운다.
    Delete,
}

/// 같은 키가 양쪽에서 다르게 바뀌었다. 값은 TOML 글(장식 없이), 없으면 `None`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyConflict {
    pub key: KeyPath,
    pub local: Option<String>,
    pub remote: Option<String>,
    pub base: Option<String>,
}

/// 한 파일의 병합 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMerge {
    /// 이 기기 파일에 할 일. 충돌이 있으면 늘 [`Change::Keep`].
    pub local: Change,
    /// 저장소 파일에 할 일(동기화 부분만 든 글). 충돌이 있으면 늘 [`Change::Keep`].
    pub remote: Change,
    pub conflicts: Vec<KeyConflict>,
    /// 받은 문서에 있어 무시한, 동기화하지 않는 키.
    pub ignored: Vec<KeyPath>,
    /// 받은 바뀜을 쓰지 않고 검토 대기로 둔 키([`reviewed`]) — 새로 둔 것과 이어서 둔 것 전부.
    pub held: Vec<HeldKey>,
}

/// 검토 대기 키 하나. 값은 TOML 글(장식 없이), 없으면 `None`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldKey {
    pub key: KeyPath,
    /// 이 기기 값(둘 때 그대로 — 사람이 그 뒤 바꾸면 검토 대기가 아니다).
    pub local: Option<String>,
    /// 받은 값.
    pub remote: Option<String>,
}

/// 설정 키 표에 줄이 없지만 받은 바뀜을 검토해야 하는 자리(앞부분이 같으면 그 아래 전부). 표에 줄을 두면 `config.set` 이 그 키를
/// 받게 되므로 여기 둔다. `settings.toml`: 원격 호스트(접속 대상 · 포트 전달), 도구 registry 주소(받아 실행할 도구의 출처).
/// 개인 전용 `project.toml`: 런타임 제공자(mise 는 프로젝트 코드를 돌린다) · 프로젝트 환경 변수.
pub const REVIEWED_OUTSIDE_TABLE: [(FileKind, &[&str]); 3] = [
    (FileKind::Settings, &["remote_hosts"]),
    (FileKind::Settings, &["tools", "registry"]),
    (FileKind::ProjectSettings, &["runtime"]),
];

/// 받은 바뀜을 사람이 검토해야 하는 키인가: 키 표의 줄(키의 앞부분 어디든)이 `SyncedWithReview` 이거나
/// [`REVIEWED_OUTSIDE_TABLE`] 아래다. 키 표가 없는 파일은 아니다(그 파일 전체를 보는 것은 [`FileKind::Reviewed`]).
pub fn reviewed(kind: FileKind, key: &[String]) -> bool {
    if !kind.keyed() {
        return false;
    }
    let path: Vec<&str> = key.iter().map(String::as_str).collect();
    for end in 1..=path.len() {
        if let Some(row) = keys::find(&path[..end]) {
            return row.sync == KeySync::SyncedWithReview;
        }
    }
    REVIEWED_OUTSIDE_TABLE.iter().any(|(k, prefix)| {
        *k == kind && path.len() >= prefix.len() && path[..prefix.len()] == **prefix
    })
}

/// 검토 대기로 들고 있는 키 → 그때의 이 기기 값(장식을 뺀 값, 없으면 `None`).
pub type Held = BTreeMap<KeyPath, Option<Value>>;

/// TOML 값 글을 장식을 뺀 값으로(`v = <글>` 로 읽는다). 읽지 못하면 `None`.
pub fn canonical_text(text: &str) -> Option<Value> {
    let doc: DocumentMut = format!("v = {text}\n").parse().ok()?;
    canonical(doc.get("v")?)
}

/// 값 글을 문서에 둘 잎으로.
pub fn item_of_text(text: &str) -> Option<Item> {
    let doc: DocumentMut = format!("v = {text}\n").parse().ok()?;
    doc.get("v").cloned()
}

/// 이 기기 문서의 `key` 를 `value`(TOML 글, `None` 이면 지움)로 둔 내용. 놓을 수 없으면 `None`. 받은 값은 비밀 이름 잎을 담지
/// 않으므로 그 자리에 있던 이 기기의 비밀 잎은 남긴다([`graft_secrets`]).
pub fn with_value(
    kind: FileKind,
    local: Option<&str>,
    key: &[String],
    value: Option<&str>,
) -> Option<String> {
    let mut doc: DocumentMut = match local {
        Some(text) => text.parse().ok()?,
        None => DocumentMut::new(),
    };
    match value {
        Some(text) => {
            if !set(doc.as_item_mut(), key, &item_of_text(text)?, grafts(kind)) {
                return None;
            }
        }
        None => remove(doc.as_item_mut(), key),
    }
    Some(doc.to_string())
}

/// 이 기기 문서의 `key` 의 값(장식을 뺀 값 — 병합처럼 동기화하지 않는 키 · 비밀 이름 잎을 뺀 문서에서).
pub fn value_in(kind: FileKind, local: Option<&str>, key: &[String]) -> Option<Value> {
    let mut doc: DocumentMut = local?.parse().ok()?;
    strip_not_synced(&mut doc, kind);
    leaves_of(Some(&doc)).remove(key).map(|x| x.1)
}

/// 충돌 키에서 사람이 고른 것(점 키 → 고른 쪽과 그때 본 값). 본 값이 지금 값과 같을 때만 쓴다.
pub type Picks = BTreeMap<String, Pick>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pick {
    pub pick: SyncPick,
    pub local: Option<String>,
    pub remote: Option<String>,
    pub base: Option<String>,
}

/// 파일 하나를 병합한다. 셋 중 하나라도 TOML 이 아니면 그 까닭(어느 쪽인가)이다.
pub fn merge_file(
    kind: FileKind,
    base: Option<&str>,
    local: Option<&str>,
    remote: Option<&str>,
    held: &Held,
) -> Result<FileMerge, String> {
    merge_file_with(kind, base, local, remote, held, &Picks::new())
}

/// [`merge_file`] — 충돌 키 가운데 `picks` 에 있고 사람이 본 값이 지금 값과 같은 키는 고른 값을 양쪽에 둔다(V1-30 충돌 화면).
pub fn merge_file_with(
    kind: FileKind,
    base: Option<&str>,
    local: Option<&str>,
    remote: Option<&str>,
    held: &Held,
    picks: &Picks,
) -> Result<FileMerge, String> {
    let base = parse(base, "the last synced version")?.map(|mut d| {
        strip_not_synced(&mut d, kind);
        d
    });
    let local_full = parse(local, "this machine's file")?;
    let local_synced = local_full.clone().map(|mut d| {
        strip_not_synced(&mut d, kind);
        d
    });
    let mut remote_synced = parse(remote, "the repository's file")?;
    let ignored = remote_synced
        .as_mut()
        .map(|d| strip_not_synced(d, kind))
        .unwrap_or_default();

    let lb = leaves_of(base.as_ref());
    let ll = leaves_of(local_synced.as_ref());
    let lr = leaves_of(remote_synced.as_ref());
    let all: BTreeSet<&KeyPath> = lb.keys().chain(ll.keys()).chain(lr.keys()).collect();

    let mut to_local: Vec<(KeyPath, Option<Item>)> = Vec::new();
    let mut to_remote: Vec<(KeyPath, Option<Item>)> = Vec::new();
    let mut conflicts = Vec::new();
    let mut holding = Vec::new();
    // 고른 값(아래 「한쪽 파일이 없을 때」 갈래도 놓아야 한다).
    let mut picked_local: Vec<(KeyPath, Option<Item>)> = Vec::new();
    let mut picked_remote: Vec<(KeyPath, Option<Item>)> = Vec::new();
    for key in all {
        let (b, l, r) = (lb.get(key), ll.get(key), lr.get(key));
        let (bc, lc, rc) = (b.map(|x| &x.1), l.map(|x| &x.1), r.map(|x| &x.1));
        if lc == rc {
            // 받은 값이 이 기기 값으로 돌아왔다 — 검토 대기였다면 풀린다.
            continue;
        }
        let hold = HeldKey {
            key: key.clone(),
            local: l.map(|x| text_of(&x.0)),
            remote: r.map(|x| text_of(&x.0)),
        };
        // 들고 있던 키이고 이 기기 값이 그대로면 계속 든다 — 받지도 않고, 기준과 다르다고 이 기기 값을 보내지도 않는다(받은 값을
        // 되돌리지 않는다). 받은 값이 또 바뀌었으면 최신 것을 든다.
        if held.get(key).is_some_and(|at| at.as_ref() == lc) {
            holding.push(hold);
            continue;
        }
        if lc == bc {
            if reviewed(kind, key) {
                holding.push(hold);
            } else {
                to_local.push((key.clone(), r.map(|x| x.0.clone())));
            }
        } else if rc == bc {
            to_remote.push((key.clone(), l.map(|x| x.0.clone())));
        } else if let Some(pick) = picks.get(&dotted(key)).filter(|p| {
            // 사람이 본 값이 지금 값 그대로일 때만 — 그 사이 바뀌었으면 다시 충돌로 보인다.
            p.local == hold.local && p.remote == hold.remote && p.base == b.map(|x| text_of(&x.0))
        }) {
            let chosen = match pick.pick {
                SyncPick::Local => l,
                SyncPick::Remote => r,
                SyncPick::Base => b,
            };
            let cc = chosen.map(|x| &x.1);
            let item = chosen.map(|x| x.0.clone());
            if cc != lc {
                to_local.push((key.clone(), item.clone()));
                picked_local.push((key.clone(), item.clone()));
            }
            if cc != rc {
                to_remote.push((key.clone(), item.clone()));
                picked_remote.push((key.clone(), item));
            }
        } else {
            conflicts.push(conflict(key, l, r, b));
        }
    }

    let mut local_doc = local_full.clone();
    let local_change = if to_local.is_empty() {
        Change::Keep
    } else {
        match &mut local_doc {
            Some(doc) => apply(
                doc,
                &to_local,
                &mut conflicts,
                (&lb, &ll, &lr),
                grafts(kind),
            ),
            // 이 기기에 없던 파일: 저장소의 동기화 부분에서 검토 대기 키를 뺀 것(병합에 충돌이 없으면 받을 키가 그것 전부다).
            None => match remote_synced.clone() {
                Some(mut doc) => {
                    for h in &holding {
                        remove(doc.as_item_mut(), &h.key);
                    }
                    place(
                        &mut doc,
                        &picked_local,
                        &mut conflicts,
                        (&lb, &ll, &lr),
                        false,
                    );
                    if has_leaves(&doc) {
                        Change::Write(doc.to_string())
                    } else {
                        Change::Keep
                    }
                }
                None => Change::Keep,
            },
        }
    };
    let mut remote_doc = remote_synced.clone();
    let remote_change = if to_remote.is_empty() && ignored.is_empty() {
        Change::Keep
    } else {
        match &mut remote_doc {
            Some(doc) => apply(doc, &to_remote, &mut conflicts, (&lb, &ll, &lr), false),
            // 저장소에 없는 파일. 기준에도 없으면 이 기기 파일이 처음 가는 것이라 동기화 부분을 서식째 보낸다(보낼 키가 그것
            // 전부다). 기준에 있었으면 저장소가 지운 것이다 — 이 기기 문서를 통째로 보내면 방금 받은 지움과 들고 있는 키가
            // 되살아나므로, 빈 문서에 이 기기의 바뀜(`to_remote`)만 놓는다(델타 리뷰 2 F3).
            None if lb.is_empty() => match local_synced.clone() {
                Some(mut doc) => {
                    place(
                        &mut doc,
                        &picked_remote,
                        &mut conflicts,
                        (&lb, &ll, &lr),
                        false,
                    );
                    if has_leaves(&doc) {
                        Change::Write(doc.to_string())
                    } else {
                        Change::Keep
                    }
                }
                None => Change::Keep,
            },
            None => {
                let mut doc = DocumentMut::new();
                match apply(&mut doc, &to_remote, &mut conflicts, (&lb, &ll, &lr), false) {
                    Change::Delete => Change::Keep,
                    write => write,
                }
            }
        }
    };
    if !conflicts.is_empty() {
        conflicts.sort_by(|a, b| a.key.cmp(&b.key));
        conflicts.dedup_by(|a, b| a.key == b.key);
        return Ok(FileMerge {
            local: Change::Keep,
            remote: Change::Keep,
            conflicts,
            ignored,
            held: Vec::new(),
        });
    }
    Ok(FileMerge {
        local: local_change,
        remote: remote_change,
        conflicts,
        ignored,
        held: holding,
    })
}

/// 바뀜을 문서에 놓는다. 놓을 수 없는 키는 충돌로 더한다.
fn place(
    doc: &mut DocumentMut,
    changes: &[(KeyPath, Option<Item>)],
    conflicts: &mut Vec<KeyConflict>,
    leaves: (&Leaves, &Leaves, &Leaves),
    graft: bool,
) {
    let (lb, ll, lr) = leaves;
    for (key, item) in changes {
        let placed = match item {
            Some(item) => set(doc.as_item_mut(), key, item, graft),
            None => {
                remove(doc.as_item_mut(), key);
                true
            }
        };
        if !placed {
            conflicts.push(conflict(key, ll.get(key), lr.get(key), lb.get(key)));
        }
    }
}

/// 바뀜을 문서에 놓는다. 놓을 수 없는 키는 충돌로 더한다. 잎이 남지 않으면 지운다.
fn apply(
    doc: &mut DocumentMut,
    changes: &[(KeyPath, Option<Item>)],
    conflicts: &mut Vec<KeyConflict>,
    leaves: (&Leaves, &Leaves, &Leaves),
    graft: bool,
) -> Change {
    place(doc, changes, conflicts, leaves, graft);
    if has_leaves(doc) {
        Change::Write(doc.to_string())
    } else {
        Change::Delete
    }
}

fn conflict(
    key: &KeyPath,
    local: Option<&(Item, Value)>,
    remote: Option<&(Item, Value)>,
    base: Option<&(Item, Value)>,
) -> KeyConflict {
    KeyConflict {
        key: key.clone(),
        local: local.map(|x| text_of(&x.0)),
        remote: remote.map(|x| text_of(&x.0)),
        base: base.map(|x| text_of(&x.0)),
    }
}

fn parse(text: Option<&str>, which: &str) -> Result<Option<DocumentMut>, String> {
    text.map(|t| {
        t.parse::<DocumentMut>()
            .map_err(|e| format!("{which} is not valid TOML: {}", toml_error(t, &e)))
    })
    .transpose()
}

/// TOML 오류를 줄 · 칸 위치와 오류 종류로만(리뷰 F1). `toml_edit` 의 `Display` 는 틀린 줄의 원문을 싣는다 — 그 줄에 비밀 값이
/// 있으면 화면 · 마지막 결과(`state.json`) · 시작 동기화 로그로 나간다.
pub fn toml_error(text: &str, e: &toml_edit::TomlError) -> String {
    let kind = e.message().lines().next().unwrap_or("syntax error").trim();
    match e.span() {
        Some(span) => {
            let before = &text[..span.start.min(text.len())];
            let line = before.matches('\n').count() + 1;
            let column = before.rsplit('\n').next().map_or(0, |l| l.chars().count()) + 1;
            format!("{kind} at line {line}, column {column}")
        }
        None => kind.to_owned(),
    }
}

/// 키 → (잎, 장식을 뺀 값).
type Leaves = BTreeMap<KeyPath, (Item, Value)>;

fn leaves_of(doc: Option<&DocumentMut>) -> Leaves {
    let mut out = BTreeMap::new();
    if let Some(doc) = doc {
        collect(doc.as_table(), &mut Vec::new(), &mut out);
    }
    out
}

fn collect(table: &dyn TableLike, prefix: &mut Vec<String>, out: &mut Leaves) {
    for (name, item) in table.iter() {
        prefix.push(name.to_owned());
        match item.as_table_like() {
            Some(inner) if !item.is_array_of_tables() => collect(inner, prefix, out),
            _ => {
                if let Some(value) = canonical(item) {
                    out.insert(prefix.clone(), (item.clone(), value));
                }
            }
        }
        prefix.pop();
    }
}

fn has_leaves(doc: &DocumentMut) -> bool {
    !leaves_of(Some(doc)).is_empty()
}

/// 장식을 뺀 값(같음 판정).
fn canonical(item: &Item) -> Option<Value> {
    let mut table = Table::new();
    table.insert("v", item.clone());
    pw_core::config::merge::to_json(&table).remove("v")
}

/// 잎의 TOML 글(장식 없이).
pub fn text_of(item: &Item) -> String {
    match item {
        Item::Value(v) => v.clone().decorated("", "").to_string(),
        Item::Table(t) => t.clone().into_inline_table().to_string(),
        Item::ArrayOfTables(a) => a.clone().into_array().to_string(),
        Item::None => String::new(),
    }
}

/// `key` 에 `item` 을 둔다. 길 위에 표가 아닌 것이 있거나 그 자리가 표면(잎이 아니면) 거짓. `graft` 면 그 자리에 있던 값의 비밀
/// 이름 잎을 새 값에 옮겨 둔다(이 기기 문서 — 받은 값은 비밀 잎을 담지 않는다).
fn set(at: &mut Item, key: &[String], item: &Item, graft: bool) -> bool {
    let Some((first, rest)) = key.split_first() else {
        return false;
    };
    let inline = matches!(at, Item::Value(toml_edit::Value::InlineTable(_)));
    let Some(table) = at.as_table_like_mut() else {
        return false;
    };
    if rest.is_empty() {
        if let Some(existing) = table.get(first)
            && existing.is_table_like()
            && !existing.is_array_of_tables()
        {
            return false;
        }
        let mut item = if inline {
            match item.clone().into_value() {
                Ok(v) => Item::Value(v),
                Err(_) => return false,
            }
        } else {
            item.clone()
        };
        if graft && let Some(old) = table.get(first) {
            graft_secrets(old, &mut item);
        }
        // 있던 키면 값만 바꿔 그 키 위의 주석 · 자리를 남긴다.
        match table.get_mut(first) {
            Some(slot) => *slot = item,
            None => {
                table.insert(first, item);
            }
        }
        return true;
    }
    if table.get(first).is_none() {
        let fresh = if inline {
            Item::Value(toml_edit::Value::InlineTable(InlineTable::new()))
        } else {
            let mut t = Table::new();
            t.set_implicit(true);
            Item::Table(t)
        };
        table.insert(first, fresh);
    }
    match table.get_mut(first) {
        Some(next) if next.is_table_like() && !next.is_array_of_tables() => {
            set(next, rest, item, graft)
        }
        _ => false,
    }
}

/// `key` 를 지운다. 지워 비게 된 표도 걷는다.
fn remove(at: &mut Item, key: &[String]) {
    let Some((first, rest)) = key.split_first() else {
        return;
    };
    let Some(table) = at.as_table_like_mut() else {
        return;
    };
    if rest.is_empty() {
        table.remove(first);
        return;
    }
    let emptied = match table.get_mut(first) {
        Some(next) if next.is_table_like() && !next.is_array_of_tables() => {
            remove(next, rest);
            next.as_table_like().is_some_and(TableLike::is_empty)
        }
        _ => false,
    };
    if emptied {
        table.remove(first);
    }
}

/// 동기화하지 않는 것을 문서에서 뺀다. 뺀 키를 돌려준다(배열 안 표에서 뺀 것은 그 배열의 키).
///
/// - 설정 키 표가 「안 함」 이라 한 키(비밀 · 기기 고유) — 키 표가 있는 파일만.
/// - **비밀 이름 잎**(`pw_core::secret::is_secret_key` — 판정 2026-12-04, V1-30 리뷰 전): 키 표의 줄 아래 맵 · 표에 없는 자리 ·
///   실행 구성 · DB 연결 파일의 잎 가운데 이름이 비밀 꼴인 것, 배열 안 표의 것까지 어느 깊이든. 표의 줄 그 자체는 줄의 표지를
///   따른다(`db.redis_key_separator` 는 줄이다). 잎만 본다 — 표(`password = { kind = "keychain" }` 같은 참조)는 아래로 내려간다.
///   키맵 · 테마는 보지 않는다(`key` 가 단축키 이름이다).
pub fn strip_not_synced(doc: &mut DocumentMut, kind: FileKind) -> Vec<KeyPath> {
    strip_counting(doc, kind).0
}

/// [`strip_not_synced`] — 뺀 키와 뺀 비밀 이름 잎의 수.
fn strip_counting(doc: &mut DocumentMut, kind: FileKind) -> (Vec<KeyPath>, usize) {
    let mut removed = Vec::new();
    let mut secrets = 0;
    match kind {
        FileKind::Settings | FileKind::ProjectSettings => {
            strip_in(
                doc.as_item_mut(),
                &mut Vec::new(),
                &mut removed,
                &mut secrets,
            );
        }
        FileKind::Reviewed => {
            strip_secrets(
                doc.as_item_mut(),
                &mut Vec::new(),
                &mut removed,
                &mut secrets,
            );
        }
        FileKind::Other => {}
    }
    (removed, secrets)
}

/// 이 기기 문서의 비밀 이름 잎의 수(동기화하지 않는 잎 — [`strip_not_synced`] 의 규칙). 읽지 못하면 0.
pub fn secret_leaf_count(kind: FileKind, text: Option<&str>) -> usize {
    text.and_then(|t| t.parse::<DocumentMut>().ok())
        .map_or(0, |mut doc| strip_counting(&mut doc, kind).1)
}

/// [`strip_not_synced`] 를 거친 글(검토 화면에 보일 이 기기 파일). 읽지 못하면 그대로.
pub fn without_secrets(kind: FileKind, text: &str) -> String {
    match text.parse::<DocumentMut>() {
        Ok(mut doc) => {
            strip_not_synced(&mut doc, kind);
            doc.to_string()
        }
        Err(_) => text.to_owned(),
    }
}

fn strip_in(
    at: &mut Item,
    prefix: &mut Vec<String>,
    removed: &mut Vec<KeyPath>,
    secrets: &mut usize,
) {
    let Some(table) = at.as_table_like_mut() else {
        return;
    };
    let names: Vec<String> = table.iter().map(|(k, _)| k.to_owned()).collect();
    for name in names {
        prefix.push(name.clone());
        let path: Vec<&str> = prefix.iter().map(String::as_str).collect();
        let before = removed.len();
        match keys::find(&path) {
            Some(row) if row.sync == KeySync::NotSynced => {
                table.remove(&name);
                removed.push(prefix.clone());
            }
            Some(_) => {
                // 동기화되는 줄 아래(맵 · 배열 안 표)의 비밀 이름 잎.
                if let Some(next) = table.get_mut(&name) {
                    strip_secrets_inside(next, prefix, removed, secrets);
                }
            }
            None => match table.get_mut(&name) {
                Some(next) if next.is_table_like() && !next.is_array_of_tables() => {
                    strip_in(next, prefix, removed, secrets);
                }
                Some(_) if is_secret_key(&name) => {
                    table.remove(&name);
                    removed.push(prefix.clone());
                    *secrets += 1;
                }
                Some(next) => strip_secrets_inside(next, prefix, removed, secrets),
                None => {}
            },
        }
        if removed.len() > before
            && table
                .get(&name)
                .is_some_and(|next| next.as_table_like().is_some_and(TableLike::is_empty))
        {
            table.remove(&name);
        }
        prefix.pop();
    }
}

/// `at`(표 또는 배열) 아래의 비밀 이름 잎을 뺀다 — `at` 의 이름 자체는 보지 않는다.
fn strip_secrets_inside(
    at: &mut Item,
    prefix: &mut Vec<String>,
    removed: &mut Vec<KeyPath>,
    secrets: &mut usize,
) {
    let found = match at {
        Item::ArrayOfTables(array) => array.iter_mut().map(|t| strip_secret_leaves(t)).sum(),
        Item::Value(toml_edit::Value::Array(array)) => strip_array(array),
        _ if at.is_table_like() => {
            strip_secrets(at, prefix, removed, secrets);
            0
        }
        _ => 0,
    };
    if found > 0 {
        removed.push(prefix.clone());
        *secrets += found;
    }
}

/// 표 `at` 아래 어느 깊이든 비밀 이름 잎을 뺀다.
fn strip_secrets(
    at: &mut Item,
    prefix: &mut Vec<String>,
    removed: &mut Vec<KeyPath>,
    secrets: &mut usize,
) {
    let Some(table) = at.as_table_like_mut() else {
        return;
    };
    let names: Vec<String> = table.iter().map(|(k, _)| k.to_owned()).collect();
    for name in names {
        prefix.push(name.clone());
        let before = removed.len();
        match table.get_mut(&name) {
            Some(next) if next.is_table_like() && !next.is_array_of_tables() => {
                strip_secrets(next, prefix, removed, secrets);
            }
            Some(_) if is_secret_key(&name) => {
                table.remove(&name);
                removed.push(prefix.clone());
                *secrets += 1;
            }
            Some(next) => strip_secrets_inside(next, prefix, removed, secrets),
            None => {}
        }
        if removed.len() > before
            && table
                .get(&name)
                .is_some_and(|next| next.as_table_like().is_some_and(TableLike::is_empty))
        {
            table.remove(&name);
        }
        prefix.pop();
    }
}

/// 배열 안 표(어느 깊이든)의 비밀 이름 잎을 뺀다. 뺀 수.
fn strip_secret_leaves(table: &mut dyn TableLike) -> usize {
    let mut any = 0;
    let names: Vec<String> = table.iter().map(|(k, _)| k.to_owned()).collect();
    for name in names {
        let Some(next) = table.get_mut(&name) else {
            continue;
        };
        if next.is_table_like() && !next.is_array_of_tables() {
            if let Some(inner) = next.as_table_like_mut() {
                any += strip_secret_leaves(inner);
            }
        } else if is_secret_key(&name) {
            table.remove(&name);
            any += 1;
        } else {
            match next {
                Item::ArrayOfTables(array) => {
                    for t in array.iter_mut() {
                        any += strip_secret_leaves(t);
                    }
                }
                Item::Value(toml_edit::Value::Array(array)) => any += strip_array(array),
                _ => {}
            }
        }
    }
    any
}

fn strip_array(array: &mut toml_edit::Array) -> usize {
    let mut any = 0;
    for value in array.iter_mut() {
        match value {
            toml_edit::Value::InlineTable(t) => any += strip_secret_leaves(t),
            toml_edit::Value::Array(inner) => any += strip_array(inner),
            _ => {}
        }
    }
    any
}

/// 이 기기 문서에 새 값을 둘 때, 그 자리에 있던 값의 비밀 이름 잎이 새 값에 없으면 옮겨 둔다(표는 같은 이름끼리). 받은 값은
/// 비밀 잎을 담지 않으므로 이렇게 해야 이 기기의 비밀이 남는다.
///
/// 배열 안 표는 **배열 길이가 같고 그 자리 원소의 비밀 아닌 잎이 받은 원소와 똑같을 때만** 옮긴다(리뷰 B2): 다른 기기가 앞에 단계를
/// 끼우거나 그 원소를 바꿨으면 같은 자리가 같은 것이 아니다 — 이 기기 비밀이 다른 기기가 정한 명령의 환경으로 가지 않게 옮기지
/// 않고, 빠지는 수는 검토 항목 · 결과로 알린다([`secret_leaf_count`]).
pub fn graft_secrets(old: &Item, new: &mut Item) {
    match (old, new) {
        (Item::ArrayOfTables(old), Item::ArrayOfTables(new)) => {
            if old.len() != new.len() {
                return;
            }
            for (o, n) in old.iter().zip(new.iter_mut()) {
                if same_without_secrets(&Item::Table(o.clone()), &Item::Table(n.clone())) {
                    graft_table(o, n);
                }
            }
        }
        (Item::Value(toml_edit::Value::Array(old)), Item::Value(toml_edit::Value::Array(new))) => {
            graft_array(old, new);
        }
        (old, new) => {
            if let (Some(o), Some(n)) = (old.as_table_like(), new.as_table_like_mut()) {
                graft_table(o, n);
            }
        }
    }
}

fn graft_table(old: &dyn TableLike, new: &mut dyn TableLike) {
    for (name, value) in old.iter() {
        match new.get_mut(name) {
            Some(slot) => graft_secrets(value, slot),
            None if is_secret_key(name)
                && !(value.is_table_like() && !value.is_array_of_tables()) =>
            {
                new.insert(name, value.clone());
            }
            None => {}
        }
    }
}

fn graft_array(old: &toml_edit::Array, new: &mut toml_edit::Array) {
    if old.len() != new.len() {
        return;
    }
    for (o, n) in old.iter().zip(new.iter_mut()) {
        if !same_without_secrets(&Item::Value(o.clone()), &Item::Value(n.clone())) {
            continue;
        }
        match (o, n) {
            (toml_edit::Value::InlineTable(o), toml_edit::Value::InlineTable(n)) => {
                graft_table(o, n)
            }
            (toml_edit::Value::Array(o), toml_edit::Value::Array(n)) => graft_array(o, n),
            _ => {}
        }
    }
}

/// 두 배열 원소가 비밀 이름 잎을 뺀 값으로 같은가.
fn same_without_secrets(a: &Item, b: &Item) -> bool {
    let strip = |item: &Item| {
        let mut item = item.clone();
        match &mut item {
            Item::Table(t) => {
                strip_secret_leaves(t);
            }
            Item::Value(toml_edit::Value::InlineTable(t)) => {
                strip_secret_leaves(t);
            }
            Item::Value(toml_edit::Value::Array(a)) => {
                strip_array(a);
            }
            _ => {}
        }
        canonical(&item)
    };
    strip(a) == strip(b)
}

/// 이 기기 문서에 값을 놓을 때 비밀 잎을 옮기는 파일인가(키맵 · 테마는 거르지 않으니 옮길 것도 없다).
fn grafts(kind: FileKind) -> bool {
    kind != FileKind::Other
}

/// 키를 사람이 읽는 점 꼴로(`settings_get` 의 `key` 와 같다 — 맨 이름이 아닌 조각은 큰따옴표).
pub fn dotted(key: &[String]) -> String {
    key.iter()
        .map(|part| {
            if !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                part.clone()
            } else {
                serde_json::to_string(part).unwrap_or_default()
            }
        })
        .collect::<Vec<_>>()
        .join(".")
}

#[cfg(test)]
mod tests;
