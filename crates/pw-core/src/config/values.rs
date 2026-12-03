//! 설정 창이 읽는 설정 값(`docs/design/19-v1-plan.md` V1-21): `config.values { projectId? }` — 키마다 값과 그 값을 정한 레이어,
//! 읽은 파일, `config.set` 이 자리마다 쓸 파일.
//!
//! - **읽기는 `settings_get` 과 같다**([`super::tool::read_layers`] · [`super::tool::entries`]) — 디스크에 쓰지 않고 부를 때마다
//!   읽는다. 프로젝트는 레지스트리의 아무 프로젝트나(열려 있지 않아도) 메인 체크아웃 기준이다(`config.set` 이 쓰는 자리와 같다).
//! - **문은 `config.set` 과 하나다**([`super::set::caller_may`] 의 [`Access::Read`]): 전역은 설정 창만, 프로젝트는 설정 창과 그
//!   프로젝트의 창. MCP 세션(`settings_get` 을 쓴다) · 단일 파일 창 · Relay 로 링크된 연결은 거절한다.
//! - **비밀 값은 싣지 않는다**: 키 이름이 비밀을 가리키는 값, 값 안에 비밀 이름의 키가 든 값(배열 안 테이블 · env 표), 표가 `secret`
//!   으로 적은 키는 `value: null` · `redacted: true` 로만 싣는다(`settings_get` 의 `[redacted]` 자리 글도 남기지 않는다).
//! - 파일 경로는 그 머신의 경로 그대로다. 창은 사람이 「파일로 열기」 를 누를 때만 그 경로를 연다.

use std::path::Path;

use pw_rpc::{Router, RpcError, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::keys::{self, ConfigScope};
use super::set::{Access, WritePolicy, caller_may, project_file};
use super::tool::{SettingEntry, SettingsFileInfo, entries, read_layers};
use super::{AppPaths, write};
use crate::registry::{Registry, RegistryError};

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigValuesParams {
    /// 없으면 전역 설정, 있으면 그 프로젝트의 병합된 설정(전역 위에 프로젝트).
    #[serde(default)]
    pub project_id: Option<String>,
}

/// `config.set` 이 한 자리에 쓸 파일.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigTarget {
    pub scope: ConfigScope,
    /// 그 머신의 경로. 아직 없을 수 있다(처음 쓸 때 만든다).
    pub path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigValues {
    /// 프로젝트의 값이면 그 id, 전역이면 `null`.
    pub project_id: Option<String>,
    /// 파일에 적힌 값(잎마다) — 키 이름순. 비밀이면 `value` 는 `null`, `redacted` 는 참.
    pub entries: Vec<SettingEntry>,
    /// 값을 읽은 파일(아래 레이어부터). 내장 기본값은 없다.
    pub files: Vec<SettingsFileInfo>,
    /// 자리마다 `config.set` 이 쓸 파일: 전역은 `global` 하나, 프로젝트는 `shared`(저장소 프로젝트만) · `personal`.
    pub targets: Vec<ConfigTarget>,
}

rpc_method! {
    /// 설정 창의 값 읽기: 키마다 값 · 레이어(builtin · global · shared · personal), 읽은 파일, `config.set` 이 자리마다 쓸 파일.
    /// `projectId` 가 없으면 전역, 있으면 그 프로젝트(메인 체크아웃). 비밀 값은 싣지 않는다(`redacted`). 전역은 설정 창만, 프로젝트는
    /// 설정 창과 그 프로젝트의 창이 읽는다(`config.set` 과 같은 판정).
    pub ConfigValuesMethod: "config.values" {
        params: ConfigValuesParams,
        result: ConfigValues,
        tier: Read,
        roles: [Owner],
    }
}

pub fn register(router: &mut Router, paths: AppPaths, registry: Registry, policy: WritePolicy) {
    router.unary(
        ConfigValuesMethod,
        move |ctx, params: ConfigValuesParams| {
            let gate = caller_may(
                ctx.scope(),
                ctx.window(),
                Access::Read,
                params.project_id.as_deref(),
                &policy,
            );
            let (paths, registry) = (paths.clone(), registry.clone());
            async move {
                gate?;
                tokio::task::spawn_blocking(move || values(&paths, &registry, &params))
                    .await
                    .map_err(|e| RpcError::internal(e.to_string()))?
            }
        },
    );
}

/// `config.values` 본체(블로킹 — 파일 IO). 연결의 판정은 부르는 쪽이 먼저 한다.
pub fn values(
    paths: &AppPaths,
    registry: &Registry,
    params: &ConfigValuesParams,
) -> Result<ConfigValues, RpcError> {
    let global = paths.config.join(write::SETTINGS_FILE);
    let mut targets = vec![target(ConfigScope::Global, &global)];
    let (layers, files) = match &params.project_id {
        None => read_layers(paths, None)?,
        Some(id) => {
            let project = registry.get(id).map_err(|e| match e {
                RegistryError::NotFound(_) => RpcError::invalid_params(e.to_string()),
                e => RpcError::internal(e.to_string()),
            })?;
            let root = project.root().to_path_buf();
            let source = project
                .config_source(paths, &root)
                .map_err(|e| RpcError::internal(e.to_string()))?;
            for scope in [ConfigScope::Shared, ConfigScope::Personal] {
                if let Some(file) = project_file(&source, project.config_mode, scope) {
                    targets.push(target(scope, &file));
                }
            }
            read_layers(paths, Some((&project, &root)))?
        }
    };
    let entries = entries(&layers, None)
        .into_iter()
        .map(|mut entry| {
            if entry.redacted || table_secret(&entry.key) {
                entry.value = Value::Null;
                entry.redacted = true;
            }
            entry
        })
        .collect();
    Ok(ConfigValues {
        project_id: params.project_id.clone(),
        entries,
        files,
        targets,
    })
}

fn target(scope: ConfigScope, path: &Path) -> ConfigTarget {
    ConfigTarget {
        scope,
        path: path.display().to_string(),
        exists: path.is_file(),
    }
}

/// 표가 이 키(또는 그 조상 — 표의 줄이 테이블 값이면 잎은 그 아래다)를 비밀로 적었는가.
fn table_secret(key: &str) -> bool {
    let Some(segments) = keys::parse_key(key) else {
        return false;
    };
    let path: Vec<&str> = segments.iter().map(String::as_str).collect();
    (1..=path.len()).any(|n| keys::find(&path[..n]).is_some_and(|def| def.secret))
}

#[cfg(test)]
#[path = "values_tests.rs"]
mod tests;
