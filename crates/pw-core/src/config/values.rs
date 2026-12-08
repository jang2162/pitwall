//! 설정 창이 읽는 설정 값(`docs/design/19-v1-plan.md` V1-21): `config.values { projectId? }` — 키마다 값과 그 값을 정한 레이어,
//! 읽은 파일, `config.set` 이 자리마다 쓸 파일.
//!
//! - **읽기는 `settings_get` 과 같다**([`super::tool::read_layers`] · [`super::tool::entries`]) — 디스크에 쓰지 않고 부를 때마다
//!   읽는다. 프로젝트는 레지스트리의 아무 프로젝트나(열려 있지 않아도) 메인 체크아웃 기준이다(`config.set` 이 쓰는 자리와 같다).
//! - **문은 `config.set` 과 하나다**([`super::set::caller_may`] 의 [`Access::Read`]): 전역만 읽는 부름은 설정 창만, 프로젝트
//!   읽기는 설정 창과 그 프로젝트의 창(아래 — 응답에 전역 레이어가 함께 실린다). MCP 세션(`settings_get` 을 쓴다) · 단일 파일 창 · Relay 로 링크된 연결은 거절한다.
//! - **비밀 값은 싣지 않는다**: 키 이름이 비밀을 가리키는 값, 값 안에 비밀 이름의 키가 든 값(배열 안 테이블 · env 표), 표가 `secret`
//!   으로 적은 키는 `value: null` · `redacted: true` 로만 싣는다(`settings_get` 의 `[redacted]` 자리 글도 남기지 않는다).
//! - 파일 경로는 그 머신의 경로 그대로다. 창은 사람이 「파일로 열기」 를 누를 때만 그 경로를 연다. 저장소 안 자리(공유 · 저장소
//!   프로젝트의 개인)는 [`write::check_repository_local`](`config.set` 의 쓰기 문과 같은 함수)을 지나야 경로가 실린다 — 링크이거나
//!   `.pitwall` 이 프로젝트 밖으로 풀리면 `link: true` 에 경로 없음(V1-21 리뷰 F1). 설정 창의 「파일로 열기」 는
//!   경로가 아니라 자리를 보내고 데스크톱 명령 `open_settings_file` 이 [`settings_file`](같은 [`locate`])로 경로를 정해 연다.
//! - **전역만 읽는 부름은 설정 창만**이다. 프로젝트 읽기(`projectId`)는 그 프로젝트의 창도 하는데, 응답은 병합 결과라 전역 레이어의
//!   값(비밀 제외)과 전역 `settings.toml` 의 경로 · `targets` 의 `global` 이 함께 실린다(V1-21 리뷰 R-b — 프로젝트 창은 `config.get`
//!   으로 병합 값을 이미 본다).

use std::path::{Path, PathBuf};

use pw_rpc::{Router, RpcError, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::keys::{self, ConfigScope};
use super::set::{Access, WritePolicy, caller_may, project_file};
use super::tool::{SettingEntry, SettingLayer, SettingsFileInfo, entries, read_layers};
use super::{AppPaths, write};
use crate::registry::{ConfigMode, Project, Registry, RegistryError};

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
    /// 그 머신의 경로. 아직 없을 수 있다(처음 쓸 때 만든다). `link` 면 싣지 않는다.
    pub path: Option<String>,
    pub exists: bool,
    /// 저장소 안 자리(공유 · 저장소 프로젝트의 개인)의 파일이 링크이거나 `.pitwall` 이 프로젝트 밖으로 풀린다 —
    /// `config.set` 이 쓰지 않는 자리라 경로를 싣지 않고 창은 열지 않는다([`write::check_repository_local`], V1-21 리뷰 F1).
    pub link: bool,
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
    /// 레이어(파일)마다 그 레이어에 적힌 값 — `entries` 를 합친 차례(아래 레이어부터, 내장 기본값 레이어는 원본마다 끼어 있다). `entries` 는 이긴 값만 싣는다 — 설정 창이 고른 자리
    /// (공유)의 값과 그 위 레이어(개인)가 이긴다는 것을 함께 보이는 데 쓴다(V1 실기 2회차 F-6). 비밀은 `entries` 와 같이 싣지 않는다.
    pub layers: Vec<LayerValues>,
}

/// 파일 하나(레이어 하나)에 적힌 값.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LayerValues {
    pub layer: SettingLayer,
    /// 그 파일의 잎마다(키 이름순). `layer` 는 모두 이 레이어다.
    pub entries: Vec<SettingEntry>,
}

rpc_method! {
    /// 설정 창의 값 읽기: 키마다 값 · 레이어(builtin · global · shared · personal), 읽은 파일, `config.set` 이 자리마다 쓸 파일.
    /// `projectId` 가 없으면 전역, 있으면 그 프로젝트(메인 체크아웃). 비밀 값은 싣지 않는다(`redacted`). 전역만 읽는 부름은 설정 창만,
    /// 프로젝트 읽기는 설정 창과 그 프로젝트의 창(`config.set` 과 같은 판정) — 프로젝트 읽기의 응답에는 병합된 전역 레이어의 값 ·
    /// 경로도 실린다. 저장소 안 자리의 파일이 링크면 그 `targets` 는 경로 없이 `link`.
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
                match locate(&source, &project, &root, scope) {
                    None => {}
                    Some(Located::Link) => targets.push(ConfigTarget {
                        scope,
                        path: None,
                        exists: false,
                        link: true,
                    }),
                    Some(Located::File(file)) => targets.push(target(scope, &file)),
                }
            }
            read_layers(paths, Some((&project, &root)))?
        }
    };
    let by_layer = layers
        .iter()
        .map(|one| LayerValues {
            layer: one.0,
            entries: hidden(entries(std::slice::from_ref(one), None)),
        })
        .collect();
    Ok(ConfigValues {
        project_id: params.project_id.clone(),
        entries: hidden(entries(&layers, None)),
        files,
        targets,
        layers: by_layer,
    })
}

/// 비밀 값을 걷는다: 이름이 비밀을 가리키거나 값 안에 비밀이 든 값, 표가 `secret` 으로 적은 줄(과 그 아래 잎)은 `value: null` ·
/// `redacted: true`.
pub(super) fn hidden(list: Vec<SettingEntry>) -> Vec<SettingEntry> {
    list.into_iter()
        .map(|mut entry| {
            if entry.redacted || table_secret(&entry.key) {
                entry.value = Value::Null;
                entry.redacted = true;
            }
            entry
        })
        .collect()
}

/// 프로젝트의 한 자리가 가리키는 파일.
enum Located {
    File(PathBuf),
    /// 저장소 안 자리의 파일이 링크이거나 `.pitwall` 이 프로젝트 밖으로 풀린다([`write::check_repository_local`]).
    Link,
}

/// 프로젝트 `scope` 자리의 파일 — `config.set` 이 쓰는 자리([`project_file`])에, 저장소 안이면 쓰기 문과 같은 링크 판정. 자리가
/// 없으면(개인 전용 프로젝트의 공유) `None`. `config.values` 의 `targets` 와 설정 창의 「파일로 열기」([`settings_file`])가 함께 쓴다.
fn locate(
    source: &super::ConfigSource,
    project: &Project,
    root: &Path,
    scope: ConfigScope,
) -> Option<Located> {
    let file = project_file(source, project.config_mode, scope)?;
    let in_repository = project.config_mode == ConfigMode::Repository;
    if in_repository && write::check_repository_local(root, &file).is_err() {
        return Some(Located::Link);
    }
    Some(Located::File(file))
}

/// 설정 창의 「파일로 열기」 가 열 파일(V1-21 리뷰 — 창은 경로가 아니라 자리를 보내고 경로는 여기서 정한다, 웹뷰가 경로를 바꿔 넣을
/// 길이 없게). 전역은 `$CONFIG/settings.toml`, 프로젝트는 [`locate`] — 링크면 · 자리가 없으면 · 파일이 아직 없으면 거절 글.
pub fn settings_file(
    paths: &AppPaths,
    registry: &Registry,
    project_id: Option<&str>,
    scope: ConfigScope,
) -> Result<PathBuf, String> {
    let file = match (scope, project_id) {
        (ConfigScope::Global, None) => paths.config.join(write::SETTINGS_FILE),
        (ConfigScope::Global, Some(_)) => return Err("the global scope takes no project".into()),
        (_, None) => return Err("a project scope needs a project".into()),
        (_, Some(id)) => {
            let project = registry.get(id).map_err(|e| e.to_string())?;
            let root = project.root().to_path_buf();
            let source = project
                .config_source(paths, &root)
                .map_err(|e| e.to_string())?;
            match locate(&source, &project, &root, scope) {
                None => return Err(format!("project `{id}` has no {scope:?} settings file")),
                Some(Located::Link) => {
                    return Err(format!(
                        "the {scope:?} settings file of project `{id}` (or its .pitwall folder) is a link, \
                         so it is not opened"
                    ));
                }
                Some(Located::File(file)) => file,
            }
        }
    };
    if !file.is_file() {
        return Err(format!("`{}` does not exist yet", file.display()));
    }
    Ok(file)
}

fn target(scope: ConfigScope, path: &Path) -> ConfigTarget {
    ConfigTarget {
        scope,
        path: Some(path.display().to_string()),
        exists: path.is_file(),
        link: false,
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
