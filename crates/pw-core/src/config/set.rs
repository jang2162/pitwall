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
//! - 사람의 창만 부른다: MCP 세션(에이전트 범위)은 거절한다 — 에이전트의 쓰기는 승인을 지나는 `settings_set`(V1-22)이다. 프로젝트
//!   창은 자기 프로젝트와 전역만 쓴다. 단일 파일 창은 부르지 못한다.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pw_rpc::{ConnectionScope, JsonValue, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::keys::{self, ConfigScope, KeyRefusal, SettingKeyInfo};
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

/// 쓴 뒤 다시 읽을 것: 전역 저장소와, 열린 프로젝트의 저장소를 찾는 함수.
#[derive(Clone)]
pub struct Reload {
    pub global: ConfigStore,
    pub project: OpenProjectConfig,
}

pub fn register(router: &mut Router, paths: AppPaths, registry: Registry, reload: Reload) {
    router.unary(ConfigKeys, |_ctx, ()| async move {
        Ok(keys::all().into_iter().map(SettingKeyInfo::from).collect())
    });
    router.unary(ConfigSet, move |ctx, params: ConfigSetParams| {
        let (paths, registry, reload, scope) = (
            paths.clone(),
            registry.clone(),
            reload.clone(),
            ctx.scope().clone(),
        );
        async move {
            caller_may_write(&scope, &params)?;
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

/// 연결이 이 쓰기를 해도 되는가(모듈 문서).
fn caller_may_write(scope: &ConnectionScope, params: &ConfigSetParams) -> Result<(), RpcError> {
    match scope {
        ConnectionScope::Host => Ok(()),
        ConnectionScope::Project(own) => match &params.project_id {
            Some(id) if id != own => Err(RpcError::new(
                code::PERMISSION_DENIED,
                format!("a window of project `{own}` cannot write the settings of project `{id}`"),
            )),
            _ => Ok(()),
        },
        ConnectionScope::File(_) => Err(RpcError::outside_file_scope("config.set")),
        ConnectionScope::Agent => Err(RpcError::new(
            code::PERMISSION_DENIED,
            "an agent session cannot call config.set; use the settings_set tool",
        )
        .with_data(serde_json::json!({ "reason": "agentSession" }))),
    }
}

/// `config.set` 본체(블로킹 — 파일 IO).
pub fn set(
    paths: &AppPaths,
    registry: &Registry,
    params: &ConfigSetParams,
) -> Result<ConfigSetResult, RpcError> {
    let refused = |reason: KeyRefusal| {
        RpcError::invalid_params(reason.message(&params.key)).with_data(
            serde_json::to_value(ConfigSetRefused {
                key: params.key.clone(),
                reason,
            })
            .unwrap_or(Value::Null),
        )
    };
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

/// 쓸 파일 · 그 종류(`schema` 판정) · 링크 규칙.
fn target(
    paths: &AppPaths,
    registry: &Registry,
    params: &ConfigSetParams,
) -> Result<(PathBuf, &'static str, Links), RpcError> {
    let project_id = match (params.scope, &params.project_id) {
        (ConfigScope::Global, None) => {
            return Ok((
                paths.config.join(write::SETTINGS_FILE),
                "settings",
                Links::Follow,
            ));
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
    let file_name = format!("{PROJECT_FILE}.toml");
    match (params.scope, project.config_mode) {
        (ConfigScope::Personal, ConfigMode::Personal) => {
            Ok((source.dir().join(file_name), PROJECT_FILE, Links::Follow))
        }
        (ConfigScope::Personal, ConfigMode::Repository) => {
            let file = source.local_file(PROJECT_FILE);
            let links = source.prepare_local_write(&file).map_err(write_error)?;
            Ok((file, PROJECT_FILE, links))
        }
        (ConfigScope::Shared, ConfigMode::Personal) => Err(RpcError::invalid_params(format!(
            "project `{project_id}` keeps its settings only in the personal folder; it has no shared settings"
        ))),
        (_, ConfigMode::Repository) => {
            let file = source.dir().join(file_name);
            shared_write(&root, &file)?;
            Ok((file, PROJECT_FILE, Links::Refuse))
        }
        (ConfigScope::Global, _) => unreachable!("handled above"),
    }
}

/// 공유 파일 `.pitwall/project.toml` 을 쓰기 전: 링크면 · `.pitwall` 이 프로젝트 밖으로 풀리면 거절한다.
fn shared_write(root: &Path, file: &Path) -> Result<(), RpcError> {
    write::prepare_repository_local(root, file).map_err(write_error)
}

fn write_error(e: WriteError) -> RpcError {
    match e {
        WriteError::Refused { .. } | WriteError::Busy { .. } | WriteError::Changed { .. } => {
            RpcError::new(code::CONFLICT, e.to_string())
        }
        e => RpcError::internal(e.to_string()),
    }
}

fn registry_error(e: RegistryError) -> RpcError {
    match e {
        RegistryError::NotFound(_) => RpcError::invalid_params(e.to_string()),
        e => RpcError::internal(e.to_string()),
    }
}

#[cfg(test)]
#[path = "set_tests.rs"]
mod tests;
