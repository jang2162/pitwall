//! 설정 키 표의 RPC(`docs/design/19-v1-plan.md` V1-20): `config.keys`(표 읽기)와 `config.set`(키 하나 쓰기).
//!
//! - **쓰기는 표가 판정한다**([`super::keys`]): 표에 없는 키 · 그 자리(전역 · 공유 · 개인)에 놓이지 않는 키 · 타입이 틀린 값은 쓰지
//!   않고 `INVALID_PARAMS`(`data` 는 [`ConfigSetRefused`] — 창이 번역한다). `value: null` 은 그 키를 지운다(기본값으로).
//! - 파일은 [`super::write::write_key`] 로 그 키 하나만 고친다(주석 · 다른 키 보존, 같은 값이면 쓰지 않는다). 자리마다의 파일:
//!   전역은 `$CONFIG/settings.toml`, 공유는 메인 체크아웃의 `.pitwall/project.toml`, 개인은 저장소 프로젝트면
//!   `ConfigSource::local_file`(`project.local.toml` — 워크트리에 없으면 메인 체크아웃 것), 개인 전용 프로젝트면
//!   `$CONFIG/projects/<slug>/project.toml`. 개인 전용 프로젝트에는 공유 자리가 없다(거절).
//! - 저장소 안 파일은 [`super::write::prepare_repository_local`] 을 지난다(링크 · 프로젝트 밖으로 풀리는 `.pitwall` 거절). 개인
//!   파일은 [`ConfigSource::prepare_local_write`] 로 — git 이 추적하는 `.local.toml` 은 쓰지 않는다.
//! - 쓴 뒤 그 설정을 다시 읽는다(전역은 Host 의 저장소, 프로젝트는 열린 프로젝트의 저장소 — 부르는 쪽이 넘긴 `reload`). 파일 감시도
//!   반영하지만 화면이 쓰고 바로 읽을 때 늦지 않게.
//! - **누가 쓰는가**([`caller_may_write`], V1-20 리뷰 B1 · F3 메인 판정): MCP 세션(에이전트 범위)은 거절한다 — 에이전트의 쓰기는
//!   승인을 지나는 `settings_set`(V1-22)이다. 단일 파일 창도 거절한다. **전역 범위 쓰기와 사람만 정하는 키**(에이전트가 쓰지 못하는
//!   키 — 실행 파일을 정하는 키 · MCP 정책)와 다른 프로젝트 쓰기는 설정 창만 쓴다. **설정 창은 연결 범위가 아니라 transport 가 준
//!   그 창의 label 로 정한다** — 프로젝트 창도 Host 범위 연결을 열 수 있으므로 Host 범위에서는 설정 창 label 이 아니면 아무것도
//!   쓰지 못한다(`tools.install` 의 `tool_grant` 와 같은 결). 프로젝트 창은 `Project` 범위 연결로 자기 프로젝트의 공유 · 개인 범위만
//!   쓴다. **Relay 의 Host**(그 머신에 붙는 연결은 모두 링크다)는 표가 `remote_writable` 로 연
//!   키만 받고 나머지는 `editOnThatMachine`(18-m7-plan M7-25 와 같은 오류)이다 — 지금은 연 키가 없다.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pw_rpc::{ConnectionScope, JsonValue, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::keys::{self, ConfigScope, KeyRefusal, SettingKey, SettingKeyInfo};
use super::write::{self, Links, WriteError};
use super::{AppPaths, ConfigStore};
use crate::registry::{ConfigMode, Registry, RegistryError};

/// 프로젝트 설정 파일 id.
const PROJECT_FILE: &str = "project";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSetParams {
    /// 쓸 자리: 전역 · 프로젝트 공유 · 프로젝트 개인.
    pub scope: ConfigScope,
    /// `shared` · `personal` 이면 그 프로젝트. `global` 이면 없어야 한다.
    #[serde(default)]
    pub project_id: Option<String>,
    /// 점 키(`db.grid_max_rows`, `lsp.rust-analyzer.enabled`). 점 · 공백이 든 이름은 큰따옴표로 감싼다.
    pub key: String,
    /// 새 값. `null` 이면 그 키를 지운다(기본값으로).
    #[specta(type = Option<JsonValue>)]
    #[serde(default)]
    pub value: Option<Value>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSetResult {
    /// 고친(또는 고칠) 파일.
    pub path: String,
    /// 바꿨으면 참. 이미 그 값(지우기면 이미 없음)이면 거짓.
    pub changed: bool,
}

/// 쓰기를 거절한 까닭(`INVALID_PARAMS` 의 `data`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSetRefused {
    pub key: String,
    pub reason: KeyRefusal,
}

rpc_method! {
    /// 설정 키 표 — 등록된 키마다 타입 · 기본값 · 범위 · 레이어 · 설명(ko · en) · 비밀 · 에이전트가 쓸 수 있나. 키 이름순.
    pub ConfigKeys: "config.keys" {
        params: (),
        result: Vec<SettingKeyInfo>,
        tier: Read,
        roles: [Owner],
    }

    /// 설정 키 하나를 전역 · 프로젝트 공유 · 프로젝트 개인 파일에 쓴다(`value: null` 이면 지운다). 표가 판정한다 — 표에 없는 키 ·
    /// 그 자리에 놓이지 않는 키 · 타입이 틀린 값은 쓰지 않고 `INVALID_PARAMS`(`data` 는 `ConfigSetRefused`). 쓴 뒤 그 설정을 다시
    /// 읽는다(`config.changed`).
    pub ConfigSet: "config.set" {
        params: ConfigSetParams,
        result: ConfigSetResult,
        tier: Write,
        roles: [Owner],
    }
}

/// 열린 프로젝트의 설정 저장소를 찾는 함수(열려 있지 않으면 `None`).
pub type OpenProjectConfig = Arc<dyn Fn(&str) -> Option<ConfigStore> + Send + Sync>;

/// 누가 쓸 수 있는가(조립하는 쪽이 넘긴다 — `pw_host`). 기본은 가장 막는 쪽이다: 설정 창이 없고, 링크 쓰기를 받는 Host 가 아니다.
#[derive(Clone)]
pub struct WritePolicy {
    /// 창 label 이 설정 창인가.
    pub settings_window: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    /// 이 Host 가 Relay 인가 — 연결이 모두 링크로 오므로 `remote_writable` 키만 받는다.
    pub relay: bool,
}

impl Default for WritePolicy {
    fn default() -> Self {
        Self {
            settings_window: Arc::new(|_| false),
            relay: false,
        }
    }
}

/// 쓴 뒤 다시 읽을 것: 전역 저장소와, 열린 프로젝트의 저장소를 찾는 함수.
#[derive(Clone)]
pub struct Reload {
    pub global: ConfigStore,
    pub project: OpenProjectConfig,
}

pub fn register(
    router: &mut Router,
    paths: AppPaths,
    registry: Registry,
    reload: Reload,
    policy: WritePolicy,
) {
    router.unary(ConfigKeys, |_ctx, ()| async move {
        Ok(keys::all().into_iter().map(SettingKeyInfo::from).collect())
    });
    router.unary(ConfigSet, move |ctx, params: ConfigSetParams| {
        let gate = row(&params)
            .and_then(|def| caller_may_write(ctx.scope(), ctx.window(), def, &params, &policy));
        let (paths, registry, reload) = (paths.clone(), registry.clone(), reload.clone());
        async move {
            gate?;
            let project = params.project_id.clone();
            let result = tokio::task::spawn_blocking(move || set(&paths, &registry, &params))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))??;
            if result.changed {
                let store = match &project {
                    None => Some(reload.global.clone()),
                    Some(id) => (reload.project)(id),
                };
                if let Some(store) = store {
                    // 다시 읽기가 실패해도(사람이 손으로 깨뜨린 다른 파일) 쓰기는 끝났다 — 저장소가 그 실패를 알린다.
                    let _ = tokio::task::spawn_blocking(move || store.reload()).await;
                }
            }
            Ok(result)
        }
    });
}

fn denied(message: impl Into<String>, reason: &str) -> RpcError {
    RpcError::new(code::PERMISSION_DENIED, message)
        .with_data(serde_json::json!({ "reason": reason }))
}

/// 연결이 하려는 일 — 설정 읽기(`config.values`)인가 키 하나 쓰기(`config.set`)인가. 두 메서드가 [`caller_may`] 한 판정을 지난다
/// (읽기 · 쓰기의 문이 갈라지지 않게 — V1-21).
#[derive(Clone, Copy)]
pub enum Access<'a> {
    /// 설정 값 읽기. 전역은 설정 창만, 프로젝트는 설정 창과 그 프로젝트의 창.
    Read,
    /// `key` 를 `scope` 자리에 쓰기. `def` 는 표의 줄.
    Write {
        def: &'a SettingKey,
        key: &'a str,
        scope: ConfigScope,
    },
}

/// 연결이 이 키를 이 자리에 써도 되는가(모듈 문서). `window` 는 연결을 연 창의 label.
pub fn caller_may_write(
    scope: &ConnectionScope,
    window: Option<&str>,
    def: &SettingKey,
    params: &ConfigSetParams,
    policy: &WritePolicy,
) -> Result<(), RpcError> {
    caller_may(
        scope,
        window,
        Access::Write {
            def,
            key: &params.key,
            scope: params.scope,
        },
        params.project_id.as_deref(),
        policy,
    )
}

/// 연결이 `project_id`(없으면 전역)의 설정에 `access` 를 해도 되는가 — `config.set` · `config.values` 의 하나뿐인 연결 판정.
/// 읽기는 전역이면 「사람만」 자리(설정 창만)로 본다. **Relay 는 링크로 오는 읽기를 모두 거절한다** — 그 머신의 설정 경로 · 값을
/// 이 Desktop 창에 보일 필요가 아직 없다(V1-21 메인 판정, 쓰기와 같은 `editOnThatMachine`).
pub fn caller_may(
    scope: &ConnectionScope,
    window: Option<&str>,
    access: Access<'_>,
    project_id: Option<&str>,
    policy: &WritePolicy,
) -> Result<(), RpcError> {
    let (method, verb) = match access {
        Access::Read => ("config.values", "read"),
        Access::Write { .. } => ("config.set", "write"),
    };
    match scope {
        ConnectionScope::File(_) => return Err(RpcError::outside_file_scope(method)),
        ConnectionScope::Agent => {
            let tool = match access {
                Access::Read => "settings_get",
                Access::Write { .. } => "settings_set",
            };
            return Err(denied(
                format!("an agent session cannot call {method}; use the {tool} tool"),
                "agentSession",
            ));
        }
        ConnectionScope::Host | ConnectionScope::Project(_) => {}
    }
    if policy.relay {
        match access {
            Access::Write { def, .. } if def.remote_writable => {}
            Access::Write { key, .. } => {
                return Err(denied(
                    format!(
                        "`{key}` of this machine is changed only on that machine: edit its settings file there"
                    ),
                    "editOnThatMachine",
                ));
            }
            Access::Read => {
                return Err(denied(
                    "the settings of this machine are read and changed only on that machine",
                    "editOnThatMachine",
                ));
            }
        }
    }
    let settings_only = match access {
        Access::Write { def, scope, .. } => scope == ConfigScope::Global || !def.agent_writable,
        Access::Read => project_id.is_none(),
    };
    match scope {
        // Host 범위 연결은 어느 창이든 열 수 있다(데스크톱 `ipc.rs` `caller_for` — 프로젝트 창도 이 머신 Host 를 고르면 Host
        // 범위다). 그래서 Host 범위에서는 키 · 자리와 상관없이 **설정 창 label**(transport 가 정한 값 — 웹뷰가 주장할 수 없다)만
        // 받는다(`tool_grant` 와 같은 결, V1-20 델타 리뷰 D1). 프로젝트 창의 쓰기는 `Project` 범위 연결로만 온다.
        ConnectionScope::Host => match window {
            Some(label) if (policy.settings_window)(label) => Ok(()),
            Some(_) => Err(denied(
                format!(
                    "only the settings window may {verb} settings through a host connection; a project window \
                     {verb}s its own project's settings through its project connection"
                ),
                "notSettingsWindow",
            )),
            None if !policy.relay => Err(denied(
                format!("only the settings window may {verb} settings through a host connection"),
                "noWindow",
            )),
            None => Ok(()),
        },
        ConnectionScope::Project(own) => {
            if let Some(id) = project_id.filter(|id| id != own) {
                return Err(denied(
                    format!(
                        "a window of project `{own}` cannot {verb} the settings of project `{id}`"
                    ),
                    "otherProject",
                ));
            }
            if settings_only {
                return Err(denied(
                    format!(
                        "a project window {verb}s only its project's shared and personal settings, and not a key \
                         that picks a program; use the settings window"
                    ),
                    "notSettingsWindow",
                ));
            }
            Ok(())
        }
        ConnectionScope::File(_) | ConnectionScope::Agent => unreachable!("refused above"),
    }
}

/// 표의 줄(없으면 `config.set` 과 같은 거절).
fn row(params: &ConfigSetParams) -> Result<&'static SettingKey, RpcError> {
    let segments =
        keys::parse_key(&params.key).ok_or_else(|| refusal(&params.key, KeyRefusal::BadKey))?;
    let path: Vec<&str> = segments.iter().map(String::as_str).collect();
    keys::find(&path).ok_or_else(|| refusal(&params.key, KeyRefusal::Unknown))
}

pub(crate) fn refusal(key: &str, reason: KeyRefusal) -> RpcError {
    RpcError::invalid_params(reason.message(key)).with_data(
        serde_json::to_value(ConfigSetRefused {
            key: key.to_owned(),
            reason,
        })
        .unwrap_or(Value::Null),
    )
}

/// `config.set` 본체(블로킹 — 파일 IO). 연결의 판정([`caller_may_write`])은 부르는 쪽이 먼저 한다.
pub fn set(
    paths: &AppPaths,
    registry: &Registry,
    params: &ConfigSetParams,
) -> Result<ConfigSetResult, RpcError> {
    let refused = |reason: KeyRefusal| refusal(&params.key, reason);
    let segments = keys::parse_key(&params.key).ok_or_else(|| refused(KeyRefusal::BadKey))?;
    let path: Vec<&str> = segments.iter().map(String::as_str).collect();
    let def = keys::find(&path).ok_or_else(|| refused(KeyRefusal::Unknown))?;
    keys::check_place(def, params.scope).map_err(refused)?;
    let value = match &params.value {
        None | Some(Value::Null) => None,
        Some(v) => Some(keys::check_value(def.kind, v).map_err(refused)?),
    };
    let (file, kind, links) = target(paths, registry, params)?;
    let changed = write::write_key(&file, kind, &path, value, links).map_err(write_error)?;
    Ok(ConfigSetResult {
        path: file.display().to_string(),
        changed,
    })
}

/// 쓸 파일 · 그 종류(`schema` 판정) · 링크 규칙. 쓰기 전 준비(`.pitwall/.gitignore` 줄)까지 한다.
fn target(
    paths: &AppPaths,
    registry: &Registry,
    params: &ConfigSetParams,
) -> Result<(PathBuf, &'static str, Links), RpcError> {
    let found = locate(paths, registry, params.scope, params.project_id.as_deref())?;
    let links = found.prepare()?;
    Ok((found.file, found.kind, links))
}

/// 키 하나를 쓸 파일([`locate`] — 아직 아무것도 쓰지 않았다).
pub(crate) struct Target {
    pub file: PathBuf,
    /// `schema` 판정에 쓰는 종류.
    pub kind: &'static str,
    /// 저장소에 커밋되는 공유 파일인가.
    pub committed: bool,
    prepare: Prepare,
}

/// 쓰기 전에 볼 것.
enum Prepare {
    /// 저장소 밖의 사람 파일(전역 · 개인 전용 프로젝트) — 링크를 따라간다.
    Follow,
    /// 저장소 안 개인 파일(`ConfigSource::prepare_local_write`).
    Local(super::ConfigSource),
    /// 공유 파일 `.pitwall/project.toml` — 그 체크아웃.
    Shared(PathBuf),
}

impl Target {
    /// 판정만 한다 — 쓰지 않는다(승인을 청하는 툴의 계획 단계). 쓸 때의 링크 규칙.
    pub(crate) fn check(&self) -> Result<Links, RpcError> {
        match &self.prepare {
            Prepare::Follow => Ok(Links::Follow),
            Prepare::Local(source) => source.check_local_write(&self.file).map_err(write_error),
            Prepare::Shared(root) => write::check_repository_local(root, &self.file)
                .map(|_| Links::Refuse)
                .map_err(write_error),
        }
    }

    /// 쓰기 전 준비([`Self::prepare`])가 `.pitwall/.gitignore` 에 [`write::LOCAL_IGNORE`] 줄을 더할 것이면(파일이 없으면 만든다) 그
    /// `.gitignore` 경로. 저장소 안의 파일을 새로 만들 때만이다 — 승인을 청하는 툴이 계획에 이 부수효과를 보인다.
    pub(crate) fn adds_local_ignore(&self) -> Option<PathBuf> {
        if matches!(self.prepare, Prepare::Follow) || std::fs::symlink_metadata(&self.file).is_ok()
        {
            return None;
        }
        let dir = self.file.parent()?;
        write::lacks_local_ignore(dir).then(|| dir.join(".gitignore"))
    }

    /// 판정하고 쓰기 전 준비를 한다(새 개인 파일이면 `.pitwall/.gitignore` 에 `*.local.toml`). 쓸 때의 링크 규칙.
    pub(crate) fn prepare(&self) -> Result<Links, RpcError> {
        match &self.prepare {
            Prepare::Follow => Ok(Links::Follow),
            Prepare::Local(source) => source.prepare_local_write(&self.file).map_err(write_error),
            Prepare::Shared(root) => {
                shared_write(root, &self.file)?;
                Ok(Links::Refuse)
            }
        }
    }
}

/// `scope` 자리의 파일을 찾는다. 아무것도 쓰지 않는다.
pub(crate) fn locate(
    paths: &AppPaths,
    registry: &Registry,
    scope: ConfigScope,
    project_id: Option<&str>,
) -> Result<Target, RpcError> {
    let project_id = match (scope, project_id) {
        (ConfigScope::Global, None) => {
            return Ok(Target {
                file: paths.config.join(write::SETTINGS_FILE),
                kind: "settings",
                committed: false,
                prepare: Prepare::Follow,
            });
        }
        (ConfigScope::Global, Some(_)) => {
            return Err(RpcError::invalid_params(
                "the global scope takes no `projectId`",
            ));
        }
        (_, None) => {
            return Err(RpcError::invalid_params(
                "a project scope needs a `projectId`",
            ));
        }
        (_, Some(id)) => id,
    };
    let project = registry.get(project_id).map_err(registry_error)?;
    let root = project.root().to_path_buf();
    let source = project
        .config_source(paths, &root)
        .map_err(|e| RpcError::internal(e.to_string()))?;
    let file = project_file(&source, project.config_mode, scope).ok_or_else(|| {
        RpcError::invalid_params(format!(
            "project `{project_id}` keeps its settings only in the personal folder; it has no shared settings"
        ))
    })?;
    match (scope, project.config_mode) {
        (ConfigScope::Personal, ConfigMode::Personal) => Ok(Target {
            file,
            kind: PROJECT_FILE,
            committed: false,
            prepare: Prepare::Follow,
        }),
        (ConfigScope::Personal, ConfigMode::Repository) => Ok(Target {
            file,
            kind: PROJECT_FILE,
            committed: false,
            prepare: Prepare::Local(source),
        }),
        (_, ConfigMode::Repository) => Ok(Target {
            file,
            kind: PROJECT_FILE,
            committed: true,
            prepare: Prepare::Shared(root),
        }),
        (_, ConfigMode::Personal) => unreachable!("project_file has no shared file here"),
    }
}

/// 프로젝트의 `scope` 자리 파일(쓰기 준비 없이 경로만). 개인 전용 프로젝트의 공유 자리 · 전역은 `None`. [`locate`] 와
/// `config.values` 의 「파일로 열기」 가 같은 경로를 쓴다 — 쓰는 파일과 여는 파일이 갈라지지 않게.
pub(super) fn project_file(
    source: &super::ConfigSource,
    mode: ConfigMode,
    scope: ConfigScope,
) -> Option<PathBuf> {
    match (scope, mode) {
        (ConfigScope::Global, _) | (ConfigScope::Shared, ConfigMode::Personal) => None,
        (ConfigScope::Personal, ConfigMode::Repository) => Some(source.local_file(PROJECT_FILE)),
        _ => Some(source.dir().join(format!("{PROJECT_FILE}.toml"))),
    }
}

/// 공유 파일 `.pitwall/project.toml` 을 쓰기 전: 링크면 · `.pitwall` 이 프로젝트 밖으로 풀리면 거절한다.
fn shared_write(root: &Path, file: &Path) -> Result<(), RpcError> {
    write::prepare_repository_local(root, file).map_err(write_error)
}

pub(crate) fn write_error(e: WriteError) -> RpcError {
    match e {
        WriteError::Refused { .. } | WriteError::Busy { .. } | WriteError::Changed { .. } => {
            RpcError::new(code::CONFLICT, e.to_string())
        }
        e => RpcError::internal(e.to_string()),
    }
}

pub(crate) fn registry_error(e: RegistryError) -> RpcError {
    match e {
        RegistryError::NotFound(_) => RpcError::invalid_params(e.to_string()),
        e => RpcError::internal(e.to_string()),
    }
}

#[cfg(test)]
#[path = "set_tests.rs"]
mod tests;
