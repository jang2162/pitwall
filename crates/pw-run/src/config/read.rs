//! 실행 구성 읽기 — 설정 계층(03 「설정 계층」 · D9)의 `run/<id>` 파일을 **파일 하나씩** 읽는다.
//!
//! 레이어 · 폴백 · 병합은 `pw_core::config::ConfigSource` 와 같다: 공유 `run/<id>.toml` 위에 개인 `run/<id>.local.toml` 을 키별로
//! 덮고(`pw_core::config::merge`), 연결 워크트리면 개인 파일이 없을 때 메인 체크아웃의 것을 쓴다(파일 단위). 개인 전용 프로젝트는
//! 같은 구조가 `$CONFIG/projects/<slug>/run/` 에 있다. 디스크에 쓰지 않는다(`ConfigSource::without_writes` 와 같이 구버전 파일은
//! 메모리에서만 올린다) — 목록만 봐도 커밋된 파일이 바뀌면 안 된다.
//!
//! `ConfigSource::load` 와 다른 것 하나: 그것은 파일 하나라도 깨지면 전체가 실패하지만, 여기는 구성마다 따로 판정해 깨진 것을
//! 「쓸 수 없음(까닭)」 으로 남긴다(외부 도구 목록과 같다 — 고치려던 구성이 목록에서 사라지고 다른 것이 돌면 안 된다). 모르는
//! `type` · TOML 형식 오류 · 앱보다 새 `schema` · 검증 실패 · 쓸 수 없는 id · 대상 없는 링크가 모두 그렇다.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use pw_core::config::merge::{merge, to_json};
use pw_core::config::migrate::{MigrateError, Schemas};
use pw_core::config::{AppPaths, ConfigSource, LayerOrigin};
use pw_core::registry::path::{WorktreeRootError, worktree_root};
use pw_core::registry::{ConfigMode, Project};
use pw_rpc::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use toml_edit::DocumentMut;

use super::{DIR, FILE_KEYS, RunConfig, valid_id, validate};

/// 한 프로젝트(활성 워크트리 하나)의 실행 구성 자리.
#[derive(Clone)]
pub struct RunConfigPlace {
    pub project_id: String,
    /// 활성 워크트리 안의 프로젝트 루트(없으면 주 루트). `cwd` · `env_file` 의 기준.
    pub root: PathBuf,
    /// 활성 워크트리의 설정(공유 파일을 읽고 쓰는 곳, 연결 워크트리면 개인 파일은 메인 체크아웃으로 폴백).
    pub(crate) source: ConfigSource,
    /// 저장소 안의 `.pitwall/` 인가(개인 전용 폴더가 아닌가) — 쓸 때 링크를 따르지 않는다(`write` 머리 주석).
    pub(crate) repository: bool,
}

impl RunConfigPlace {
    /// `worktree` 는 창의 활성 워크트리 꼭대기(`ActiveWorktree.top`). 그 프로젝트의 연결 워크트리가 아니면 invalid params.
    pub fn new(
        paths: &AppPaths,
        project: &Project,
        worktree: Option<&str>,
    ) -> Result<Self, RpcError> {
        let root = match worktree {
            None => project.root().to_path_buf(),
            Some(top) => worktree_root(project.root(), Path::new(top)).map_err(|e| match e {
                WorktreeRootError::Relative => {
                    RpcError::invalid_params(format!("worktree `{top}` must be an absolute path"))
                }
                WorktreeRootError::NotOurs => RpcError::invalid_params(format!(
                    "`{top}` is not a worktree of project `{}`",
                    project.id
                )),
            })?,
        };
        let config_error = |e: pw_core::config::ConfigError| RpcError::internal(e.to_string());
        Ok(Self {
            project_id: project.id.clone(),
            source: project.config_source(paths, &root).map_err(config_error)?,
            repository: project.config_mode == ConfigMode::Repository,
            root,
        })
    }

    /// 설정 폴더(`<활성 워크트리 루트>/.pitwall` 또는 개인 전용 폴더).
    pub fn config_dir(&self) -> &Path {
        self.source.dir()
    }

    /// 공유 파일들의 폴더(`<활성 워크트리 루트>/.pitwall/run` 또는 개인 전용 폴더의 `run`).
    pub fn shared_dir(&self) -> PathBuf {
        self.source.dir().join(DIR)
    }

    /// 개인 전용 프로젝트라 읽지 않는 저장소의 구성 파일(`<루트>/.pitwall/run/*.toml`) 수. 개인 전용으로 전환하면 저장소 `.pitwall/` 은
    /// 읽지 않는다(03-architecture.md 「설정 계층」) — 화면 · 툴이 그 까닭을 알린다(실기 3회차 O-15). 저장소 설정을 읽는 프로젝트면 0.
    /// 링크는 따르지 않고 파일만 센다.
    pub fn repository_skipped(&self) -> u32 {
        if self.repository {
            return 0;
        }
        let Ok(entries) = fs::read_dir(self.root.join(".pitwall").join(DIR)) else {
            return 0;
        };
        let count = entries
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_type().is_ok_and(|t| t.is_file())
                    && e.path().extension().is_some_and(|x| x == "toml")
            })
            .take(10_000)
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }
}

/// 레이어 파일 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunConfigLayer {
    /// `shared`(`<id>.toml`) · `local`(`<id>.local.toml`).
    pub origin: LayerOrigin,
    pub path: String,
}

/// 쓸 수 있는 구성 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedRunConfig {
    pub id: String,
    pub config: RunConfig,
    /// 아래(공유)부터.
    pub layers: Vec<RunConfigLayer>,
}

/// 쓸 수 없는 구성 하나 — 목록에 남는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct UnusableRunConfig {
    pub id: String,
    /// 파일의 `name`(읽을 수 있었으면). 실행 선택기가 id 대신 보인다.
    pub name: Option<String>,
    /// 왜 쓸 수 없는가(어느 파일 · 무엇). 환경 변수 값은 담지 않는다.
    pub reason: String,
    pub layers: Vec<RunConfigLayer>,
}

/// 한 프로젝트의 구성들(id 순).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunConfigSet {
    pub configs: Vec<LoadedRunConfig>,
    pub unusable: Vec<UnusableRunConfig>,
    /// 폴더 자체를 읽지 못한 까닭(권한 등). 그러면 그 폴더의 구성은 목록에 없다.
    pub problem: Option<String>,
}

impl RunConfigSet {
    pub fn get(&self, id: &str) -> Option<&LoadedRunConfig> {
        self.configs.iter().find(|c| c.id == id)
    }

    /// 쓸 수 있든 없든 그 id 가 목록에 있는가.
    pub fn contains(&self, id: &str) -> bool {
        self.get(id).is_some() || self.unusable.iter().any(|u| u.id == id)
    }

    /// 대소문자만 다른 다른 구성(대소문자를 가리지 않는 파일 시스템에서는 같은 파일이다).
    pub fn case_twin(&self, id: &str) -> Option<&str> {
        self.configs
            .iter()
            .map(|c| c.id.as_str())
            .chain(self.unusable.iter().map(|u| u.id.as_str()))
            .find(|other| *other != id && other.eq_ignore_ascii_case(id))
    }
}

/// 찾은 파일(아직 읽지 않음).
#[derive(Default)]
struct Files {
    shared: Option<PathBuf>,
    local: Option<PathBuf>,
}

/// 프로젝트의 실행 구성을 모두 읽는다. 디스크에 쓰지 않는다.
pub fn read(place: &RunConfigPlace) -> RunConfigSet {
    let mut set = RunConfigSet::default();
    let mut found: BTreeMap<String, Files> = BTreeMap::new();
    let mut problems = Vec::new();
    let primary = place.source.dir().join(DIR);
    match list(&primary) {
        Ok(files) => {
            for (id, local, path) in files {
                let entry = found.entry(id).or_default();
                if local {
                    entry.local = Some(path);
                } else {
                    entry.shared = Some(path);
                }
            }
        }
        Err(e) => problems.push(e),
    }
    if let Some(fallback) = place.source.local_fallback_dir() {
        match list(&fallback.join(DIR)) {
            Ok(files) => {
                for (id, local, path) in files {
                    if local {
                        let entry = found.entry(id).or_default();
                        if entry.local.is_none() {
                            entry.local = Some(path);
                        }
                    }
                }
            }
            Err(e) => problems.push(e),
        }
    }
    for (id, files) in found {
        match load_one(&place.root, place.repository, &id, &files) {
            Ok(loaded) => set.configs.push(loaded),
            Err(unusable) => set.unusable.push(*unusable),
        }
    }
    unusable_references(&mut set);
    if !problems.is_empty() {
        set.problem = Some(problems.join("; "));
    }
    set
}

/// 구성 사이의 참조(`before` · 복합 구성 — `super::graph`)가 깨진 구성을 「쓸 수 없음」 으로 옮긴다(없는 구성 · 쓸 수 없는 구성 ·
/// 순환 · 깊이 · 단계 수).
fn unusable_references(set: &mut RunConfigSet) {
    let configs: BTreeMap<String, RunConfig> = set
        .configs
        .iter()
        .map(|c| (c.id.clone(), c.config.clone()))
        .collect();
    let unusable = set.unusable.iter().map(|u| u.id.clone()).collect();
    let broken = super::graph::check(&configs, &unusable);
    if broken.is_empty() {
        return;
    }
    let (keep, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut set.configs)
        .into_iter()
        .partition(|c| !broken.contains_key(&c.id));
    set.configs = keep;
    for loaded in gone {
        set.unusable.push(UnusableRunConfig {
            reason: broken[&loaded.id].clone(),
            name: Some(loaded.config.name),
            id: loaded.id,
            layers: loaded.layers,
        });
    }
    set.unusable.sort_by(|a, b| a.id.cmp(&b.id));
}

fn layers_of(files: &Files) -> Vec<RunConfigLayer> {
    [
        (LayerOrigin::Shared, &files.shared),
        (LayerOrigin::Local, &files.local),
    ]
    .into_iter()
    .filter_map(|(origin, path)| {
        path.as_ref().map(|p| RunConfigLayer {
            origin,
            path: p.display().to_string(),
        })
    })
    .collect()
}

fn load_one(
    root: &Path,
    repository: bool,
    id: &str,
    files: &Files,
) -> Result<LoadedRunConfig, Box<UnusableRunConfig>> {
    let layers = layers_of(files);
    let unusable = |name: Option<String>, reason: String| {
        Box::new(UnusableRunConfig {
            id: id.to_owned(),
            name,
            reason,
            layers: layers.clone(),
        })
    };
    let mut value = Map::new();
    let schemas = Schemas::builtin();
    for path in [&files.shared, &files.local].into_iter().flatten() {
        let layer = read_layer(path, repository, schemas.get(DIR))
            .map_err(|reason| unusable(None, reason))?;
        merge(&mut value, layer);
    }
    let name = value.get("name").and_then(Value::as_str).map(str::to_owned);
    if !valid_id(id) {
        return Err(unusable(
            name,
            format!("the id `{id}` (the file name) must be 1-64 letters, digits, `-` or `_`"),
        ));
    }
    let config = from_file_value(value).map_err(|reason| unusable(name.clone(), reason))?;
    validate(&config, root).map_err(|reason| unusable(name.clone(), reason))?;
    Ok(LoadedRunConfig {
        id: id.to_owned(),
        config,
        layers,
    })
}

/// 레이어 파일 하나의 값(`schema` 를 뺀 것). 구버전은 메모리에서만 올린다(디스크에 쓰지 않는다).
///
/// 까닭 글에는 **파일 내용을 싣지 않는다** — TOML 오류는 줄 · 칸과 문법 설명만(설정 계층의 오류 글은 그 줄을 그대로 싣는다),
/// 구성 꼴 오류의 값은 [`redact`] 가 걷는다. 그 글은 실행 선택기 · 실행 툴(M6-12)로 나가고, 파일에는 env 값(비밀)이 있다.
/// 저장소 안(`repository`)의 구성 파일이 체크아웃 밖으로 풀리는 링크면 읽지 않는다(17-m6-plan M6-01 리뷰 2) — 쓰기와 같은 규칙이고,
/// 개인 전용 폴더는 dotfiles 링크를 따른다.
fn read_layer(
    path: &Path,
    repository: bool,
    migrator: Option<&pw_core::config::migrate::Migrator>,
) -> Result<Map<String, Value>, String> {
    if repository && let Some(checkout) = path.ancestors().nth(3) {
        let real = fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let inside = fs::canonicalize(checkout).is_ok_and(|c| real.starts_with(c));
        if !inside {
            return Err(format!(
                "{} is a link that points outside the project; Pitwall does not read it — replace it with a plain file",
                path.display()
            ));
        }
    }
    let text = pw_core::config::robust::read_config(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    let mut doc: DocumentMut = text.parse().map_err(|e: toml_edit::TomlError| {
        let at = e.span().map_or(0, |span| span.start);
        let line = text[..at.min(text.len())].matches('\n').count() + 1;
        let column = text[..at.min(text.len())]
            .rsplit('\n')
            .next()
            .map_or(0, |l| l.chars().count())
            + 1;
        format!(
            "{}: not valid TOML at line {line}, column {column}: {}",
            path.display(),
            e.message()
        )
    })?;
    if let Some(migrator) = migrator {
        match migrator.migrate(&mut doc) {
            Ok(_) => {}
            Err(MigrateError::FutureVersion { found, supported }) => {
                return Err(format!(
                    "{}: `schema = {found}` is newer than this app reads (up to {supported}); update Pitwall to use it",
                    path.display()
                ));
            }
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
    let mut map = to_json(doc.as_table());
    map.remove(pw_core::config::migrate::SCHEMA_KEY);
    Ok(map)
}

/// serde 오류 글에서 파일의 값을 걷는다(`invalid type: string "…"` · ``integer `5` `` 등 — 키 이름 · 종류 이름은 남긴다).
pub(crate) fn redact(message: &str) -> String {
    let mut out = String::with_capacity(message.len());
    let mut rest = message;
    loop {
        let next = [
            ("string \"", '"'),
            ("integer `", '`'),
            ("floating point `", '`'),
            ("boolean `", '`'),
            ("character `", '`'),
        ]
        .into_iter()
        .filter_map(|(open, close)| rest.find(open).map(|at| (at, open, close)))
        .min_by_key(|(at, _, _)| *at);
        let Some((at, open, close)) = next else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..at]);
        out.push_str(open.trim_end_matches(['"', '`']).trim_end());
        let after = &rest[at + open.len()..];
        // 닫는 글자까지 건너뛴다(문자열 안의 `\"` 는 닫는 것이 아니다).
        let mut escaped = false;
        let end = after.char_indices().find(|(_, c)| {
            let hit = *c == close && !escaped;
            escaped = *c == '\\' && !escaped;
            hit
        });
        rest = end.map_or("", |(i, c)| &after[i + c.len_utf8()..]);
    }
}

/// 병합한 파일 값(파일 키 — snake_case)을 구성으로. 검증([`validate`])은 하지 않는다.
pub fn from_file_value(mut value: Map<String, Value>) -> Result<RunConfig, String> {
    for (file, rpc) in FILE_KEYS {
        // RPC 이름으로 적은 키는 파일 키가 아니다 — 모르는 키로 두면 조용히 무시되므로 알린다.
        if value.contains_key(*rpc) {
            return Err(format!("unknown key `{rpc}`; the file key is `{file}`"));
        }
        if let Some(v) = value.remove(*file) {
            value.insert((*rpc).to_owned(), v);
        }
    }
    serde_json::from_value(Value::Object(value)).map_err(|e| redact(&e.to_string()))
}

/// 구성을 파일 값(파일 키 — snake_case)으로. 없는 값(`null`)은 뺀다.
pub fn to_file_value(config: &RunConfig) -> Map<String, Value> {
    let Value::Object(mut map) = serde_json::to_value(config).expect("a run config serializes")
    else {
        unreachable!("a run config is an object")
    };
    for (file, rpc) in FILE_KEYS {
        if let Some(v) = map.remove(*rpc) {
            map.insert((*file).to_owned(), v);
        }
    }
    config.drop_unset(&mut map);
    map
}

/// `dir/*.toml` 의 (id, 개인 파일인가, 경로). 숨김 파일은 건너뛴다. 폴더가 없으면 빈 목록. 대상 없는 심링크도 목록에 든다 — 읽을
/// 때 「쓸 수 없음」 이 된다(조용히 빠지면 「구성이 사라졌다」 로만 보인다).
fn list(dir: &Path) -> Result<Vec<(String, bool, PathBuf)>, String> {
    let read = match fs::read_dir(dir) {
        Ok(read) => read,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("cannot list {}: {e}", dir.display())),
    };
    let mut out = Vec::new();
    for item in read {
        let item = item.map_err(|e| format!("cannot list {}: {e}", dir.display()))?;
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let Some(stem) = name.strip_suffix(".toml") else {
            continue;
        };
        let path = item.path();
        match fs::metadata(&path) {
            Ok(meta) if !meta.is_file() => continue,
            _ => {}
        }
        let (id, local) = match stem.strip_suffix(".local") {
            Some(id) => (id, true),
            None => (stem, false),
        };
        out.push((id.to_owned(), local, path));
    }
    Ok(out)
}
