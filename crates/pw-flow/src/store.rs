//! 흐름과 저장한 쿼리의 파일(25-flow-plan.md 「파일」). 쓰기는 실행 구성과 같은 길([`pw_run::config::apply`])이다 — 저장소 안의 링크를 따라가지
//! 않고, 읽은 뒤 바뀐 파일을 덮지 않는다.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use pw_db_types::SqlDialect;
use pw_rpc::{RpcError, code};
use pw_run::config::{RunConfig, RunConfigEdit, RunConfigPlace, RunConfigSet, plan_file, read};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::check::{Known, Problem, ProblemCode, blocked, check};
use crate::file::{FileError, Flow, MAX_BYTES, parse, valid_id};
use crate::query_file::SavedQuery;

pub const FLOWS: &str = "flow";
pub const QUERIES: &str = "queries";
/// 폴더 하나에서 읽는 파일 수.
const MAX_FILES: usize = 1000;

/// 활성 워크트리 하나의 파일들.
#[derive(Clone)]
pub struct Store {
    place: RunConfigPlace,
}

/// Where one node is in the drawing.
#[derive(
    Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
pub struct NodePlace {
    pub x: f64,
    pub y: f64,
}

/// 단계 id → 자리. 파일은 `[<id>]` 마다 `x` · `y` 다.
pub type Layout = BTreeMap<String, NodePlace>;

/// 글의 지문(`sha256:<hex>`).
pub fn digest(text: &str) -> String {
    let hash = Sha256::digest(text.as_bytes());
    let mut out = String::from("sha256:");
    for byte in hash {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn wrong_id(what: &str, id: &str) -> RpcError {
    RpcError::invalid_params(format!(
        "{what} id `{id}` must be 1-64 letters, digits, `-` or `_`"
    ))
}

/// 보통 파일만, 상한까지만 읽는다. 없으면 `None`.
fn read_text(path: &Path) -> Result<Option<String>, String> {
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("it cannot be read: {e}")),
    };
    if !meta.is_file() {
        return Err("it is not a file".to_owned());
    }
    if meta.len() > MAX_BYTES as u64 {
        return Err(format!("it is larger than {} KiB", MAX_BYTES >> 10));
    }
    std::fs::read_to_string(path)
        .map(Some)
        .map_err(|e| format!("it cannot be read: {e}"))
}

impl Store {
    pub fn new(place: RunConfigPlace) -> Self {
        Self { place }
    }

    pub fn place(&self) -> &RunConfigPlace {
        &self.place
    }

    fn text(&self, rel: &str) -> Result<Option<String>, String> {
        read_text(&self.place.config_dir().join(rel))
    }

    /// 폴더의 id 들(이름 순). `<id>.layout.toml` 처럼 id 가 아닌 이름은 뺀다.
    fn ids(&self, folder: &str, extension: &str) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(self.place.config_dir().join(folder)) else {
            return Vec::new();
        };
        let mut ids: Vec<String> = entries
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let id = name.strip_suffix(extension)?;
                valid_id(id).then(|| id.to_owned())
            })
            .take(MAX_FILES)
            .collect();
        ids.sort();
        ids
    }

    pub fn flow_ids(&self) -> Vec<String> {
        self.ids(FLOWS, ".toml")
    }

    pub fn query_ids(&self) -> Vec<String> {
        self.ids(QUERIES, ".sql")
    }

    pub fn flow_text(&self, id: &str) -> Result<String, RpcError> {
        if !valid_id(id) {
            return Err(wrong_id("flow", id));
        }
        self.text(&format!("{FLOWS}/{id}.toml"))
            .map_err(|why| RpcError::invalid_params(format!("flow `{id}` cannot be used: {why}")))?
            .ok_or_else(|| RpcError::new(code::NOT_FOUND, format!("flow `{id}` does not exist")))
    }

    /// 노드의 자리. 없거나 읽지 못하면 없는 것이다 — 화면이 스스로 놓는다.
    pub fn layout(&self, id: &str) -> Option<Layout> {
        if !valid_id(id) {
            return None;
        }
        let text = self
            .text(&format!("{FLOWS}/{id}.layout.toml"))
            .ok()
            .flatten()?;
        toml::from_str(&text).ok()
    }

    pub fn query_text(&self, id: &str) -> Result<String, String> {
        if !valid_id(id) {
            return Err(format!("`{id}` is not a saved query id"));
        }
        match self.text(&format!("{QUERIES}/{id}.sql")) {
            Ok(Some(text)) => Ok(text),
            Ok(None) => Err(format!("there is no saved query `{id}`")),
            Err(why) => Err(format!("the saved query `{id}`: {why}")),
        }
    }

    /// 흐름 파일의 쓰기 계획. `None` 이면 지운다. 지울 때는 자리 파일도 함께다([`Self::layout_edit`]).
    pub fn flow_edit(&self, id: &str, text: Option<String>) -> Result<RunConfigEdit, RpcError> {
        if !valid_id(id) {
            return Err(wrong_id("flow", id));
        }
        self.no_twin("flow", id, &self.flow_ids())?;
        plan_file(&self.place, &format!("{FLOWS}/{id}.toml"), text)
    }

    pub fn layout_edit(&self, id: &str, text: Option<String>) -> Result<RunConfigEdit, RpcError> {
        if !valid_id(id) {
            return Err(wrong_id("flow", id));
        }
        plan_file(&self.place, &format!("{FLOWS}/{id}.layout.toml"), text)
    }

    pub fn query_edit(&self, id: &str, text: Option<String>) -> Result<RunConfigEdit, RpcError> {
        if !valid_id(id) {
            return Err(wrong_id("saved query", id));
        }
        self.no_twin("saved query", id, &self.query_ids())?;
        plan_file(&self.place, &format!("{QUERIES}/{id}.sql"), text)
    }

    /// 대소문자만 다른 파일은 macOS · Windows 에서 같은 파일이다.
    fn no_twin(&self, what: &str, id: &str, ids: &[String]) -> Result<(), RpcError> {
        match ids
            .iter()
            .find(|other| *other != id && other.eq_ignore_ascii_case(id))
        {
            Some(twin) => Err(RpcError::new(
                code::CONFLICT,
                format!(
                    "{what} `{twin}` differs from `{id}` only in case; change `{twin}` instead"
                ),
            )),
            None => Ok(()),
        }
    }
}

/// 화면이 제 언어로 말할, 파일을 쓸 수 없는 까닭의 갈래.
pub(crate) fn file_code(e: &FileError) -> ProblemCode {
    match e {
        FileError::Newer { .. } => ProblemCode::NewerFile,
        FileError::Unknown(_) => ProblemCode::UnknownPart,
        FileError::Invalid(_) => ProblemCode::Unreadable,
    }
}

/// 검사가 보는 프로젝트의 것.
pub struct Project {
    store: Store,
    connections: BTreeMap<String, Result<SqlDialect, String>>,
    configs: RunConfigSet,
}

impl Project {
    pub fn new(store: Store, connections: BTreeMap<String, Result<SqlDialect, String>>) -> Self {
        let configs = read(store.place());
        Self {
            store,
            connections,
            configs,
        }
    }

    /// 읽고 검사한다. 읽을 수 없는 글이면 막는 문제 하나다.
    /// `id` 는 이 글이 저장될(또는 저장된) 이름이다. 모르면 자기를 부르는 고리를 다 찾지 못한다.
    pub fn problems(&self, id: Option<&str>, text: &str) -> (Option<Flow>, Vec<Problem>) {
        match parse(text) {
            Ok(flow) => {
                let problems = check(id, &flow, self);
                (Some(flow), problems)
            }
            Err(e) => (
                None,
                vec![Problem {
                    blocks: true,
                    step: None,
                    field: None,
                    message: e.to_string(),
                    code: file_code(&e),
                    names: e.line().iter().map(u32::to_string).collect(),
                }],
            ),
        }
    }

    /// 돌리거나 저장할 수 있는 흐름. 아니면 막는 까닭들.
    pub fn sound(&self, id: Option<&str>, text: &str) -> Result<Flow, RpcError> {
        match self.problems(id, text) {
            (Some(flow), problems) if !blocked(&problems) => Ok(flow),
            (_, problems) => {
                let why: Vec<String> = problems
                    .iter()
                    .filter(|p| p.blocks)
                    .map(|p| match &p.step {
                        Some(step) => format!("{step}: {}", p.message),
                        None => p.message.clone(),
                    })
                    .collect();
                Err(RpcError::new(code::INVALID_PARAMS, why.join("; "))
                    .with_data(serde_json::json!({ "reason": "problems", "problems": problems })))
            }
        }
    }
}

impl Known for Project {
    fn connection(&self, id: &str) -> Result<SqlDialect, String> {
        self.connections
            .get(id)
            .cloned()
            .unwrap_or_else(|| Err(format!("there is no DB connection `{id}`")))
    }

    fn query(&self, id: &str) -> Result<SavedQuery, String> {
        crate::query_file::parse(id, &self.store.query_text(id)?)
    }

    fn run_config(&self, id: &str, profile: Option<&str>) -> Result<(), String> {
        self.usable(id, profile, pw_run::runs::step::usable)
    }

    fn ssh_config(&self, id: &str, profile: Option<&str>) -> Result<(), String> {
        self.usable(id, profile, pw_run::runs::ssh_step::usable)
    }

    fn flow(&self, id: &str) -> Result<Flow, String> {
        let text = self.store.flow_text(id).map_err(pw_db::flow_step::reason)?;
        parse(&text).map_err(|e| format!("the flow `{id}` cannot be used: {e}"))
    }
}

impl Project {
    fn usable(
        &self,
        id: &str,
        profile: Option<&str>,
        kind: fn(&str, &RunConfig) -> Result<(), String>,
    ) -> Result<(), String> {
        let Some(found) = self.configs.get(id) else {
            return Err(match self.configs.unusable.iter().find(|u| u.id == id) {
                Some(unusable) => format!(
                    "the run configuration `{id}` cannot be used: {}",
                    unusable.reason
                ),
                None => format!("there is no run configuration `{id}`"),
            });
        };
        kind(id, &found.config)?;
        match profile {
            Some(p) if !found.config.profiles.contains_key(p) => {
                Err(format!("the run configuration `{id}` has no profile `{p}`"))
            }
            _ => Ok(()),
        }
    }
}
