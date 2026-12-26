//! 곳마다 다른 값(24-ssh-commands-plan.md): `config.places { projectId }` — 실행 구성과 DB 연결에서 이 머신의 개인 파일이 덮은 값. 화면이
//! 붙어 있는 머신마다 부르고 옆으로 잇는다. 다른 머신의 Host 도 자기 것을 답한다.
//!
//! - 값마다 공유 파일의 값과 이 머신이 쓰는 값을 함께 준다. 개인 파일이 덮지 않은 값은 싣지 않는다 — 저장소가 같으면 어느 머신에서나 같다.
//! - 읽기는 `config.values` 와 같다: 디스크에 쓰지 않고, 비밀 이름의 값은 싣지 않는다. git 이 추적하는 `.local.toml` 은 개인 파일이 아니다
//!   ([`LayerOrigin::Shared`] 로 읽힌다).
//! - 그 프로젝트 탭과 창의 Host 범위 연결만 읽는다. MCP 세션은 `run_config_list` 를 쓴다.

use pw_rpc::{ConnectionScope, Ctx, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::tool::{SettingEntry, SettingLayer, entries, read_error};
use super::values::hidden;
use super::{AppPaths, LayerOrigin, LayerValue};
use crate::registry::Registry;

/// 보는 폴더: 실행 구성 · DB 연결. 따로 읽는다 — 하나가 깨져도 다른 쪽은 보인다.
const FOLDERS: [&[&str]; 2] = [&["db"], &["run"]];

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPlacesParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPlaces {
    /// 덮은 값이 있는 파일만, id 순.
    pub files: Vec<ConfigPlaceFile>,
    /// 읽지 못한 파일(사람이 읽을 영어 문장 — 내용은 싣지 않는다). 그 폴더의 값은 `files` 에 없다.
    pub problems: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPlaceFile {
    /// `run/<구성 id>` · `db/<연결 id>`.
    pub id: String,
    /// 공유 파일이 없다 — 이 머신에만 있는 구성이다.
    pub only_here: bool,
    /// 키 이름순.
    pub values: Vec<ConfigPlaceValue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPlaceValue {
    pub key: String,
    /// 공유 파일에 이 키가 있다.
    pub in_shared: bool,
    /// 공유 파일의 값. 없거나 비밀이면 `null`.
    #[specta(type = pw_rpc::JsonValue)]
    pub shared: Value,
    /// 이 머신이 쓰는 값. 비밀이면 `null`.
    #[specta(type = pw_rpc::JsonValue)]
    pub here: Value,
    /// 비밀 이름의 값이라 싣지 않았다.
    pub redacted: bool,
}

rpc_method! {
    /// 이 머신의 개인 파일이 덮은 실행 구성 · DB 연결의 값. 비밀 값은 싣지 않는다. 그 프로젝트 탭과 창의 Host 범위 연결만.
    pub ConfigPlacesMethod: "config.places" {
        params: ConfigPlacesParams,
        result: ConfigPlaces,
        tier: Read,
        roles: [Owner],
    }
}

fn may_read(ctx: &Ctx, project: &str) -> Result<(), RpcError> {
    match ctx.scope() {
        ConnectionScope::Project(own) if own == project => Ok(()),
        ConnectionScope::Host if ctx.window().is_some() => Ok(()),
        _ => Err(RpcError::new(
            code::PERMISSION_DENIED,
            "only a window of this project may read its values",
        )),
    }
}

/// 본체(블로킹).
fn places(
    paths: &AppPaths,
    registry: &Registry,
    project_id: &str,
) -> Result<ConfigPlaces, RpcError> {
    let project = registry
        .get(project_id)
        .map_err(crate::registry::methods::rpc_error)?;
    let (mut files, mut problems) = (Vec::new(), Vec::new());
    for folder in FOLDERS {
        let loaded = project
            .config_source(paths, project.root())
            .and_then(|source| source.without_writes().in_folders(folder).load_layered());
        match loaded {
            Ok(loaded) => files.extend(loaded.layers.iter().filter_map(|(id, l)| file(id, l))),
            Err(e) => {
                let e = read_error(e);
                let why = e.data.as_ref().and_then(Value::as_str);
                problems.push(why.unwrap_or(&e.message).to_owned());
            }
        }
    }
    Ok(ConfigPlaces { files, problems })
}

/// 파일 하나에서 이 머신이 덮은 값. 없으면 `None`.
fn file(id: &str, layers: &[LayerValue]) -> Option<ConfigPlaceFile> {
    // 폴더 밖의 파일(`project`)은 설정 창이 본다.
    id.contains('/').then_some(())?;
    let of = |local: bool| -> Vec<_> {
        layers
            .iter()
            .filter(|l| l.origin != LayerOrigin::Builtin)
            .filter(|l| (l.origin == LayerOrigin::Local) == local)
            .map(|l| {
                let layer = if local {
                    SettingLayer::Personal
                } else {
                    SettingLayer::Shared
                };
                (layer, l.value.clone())
            })
            .collect()
    };
    let (shared, local) = (of(false), of(true));
    let shared_entries = hidden(entries(&shared, None));
    let all: Vec<_> = shared.iter().cloned().chain(local).collect();
    let values: Vec<ConfigPlaceValue> = hidden(entries(&all, None))
        .into_iter()
        .filter(|e| e.layer == SettingLayer::Personal)
        .map(
            |SettingEntry {
                 key,
                 value,
                 redacted,
                 ..
             }| {
                let before = shared_entries.iter().find(|e| e.key == key);
                ConfigPlaceValue {
                    in_shared: before.is_some(),
                    shared: before.map(|e| e.value.clone()).unwrap_or_default(),
                    redacted: redacted || before.is_some_and(|e| e.redacted),
                    here: value,
                    key,
                }
            },
        )
        // 같은 값으로 덮은 것은 다른 값이 아니다. 비밀은 견줄 수 없어 남긴다.
        .filter(|v| v.redacted || v.shared != v.here)
        .collect();
    (!values.is_empty()).then(|| ConfigPlaceFile {
        id: id.to_owned(),
        only_here: shared.is_empty(),
        values,
    })
}

pub fn register(router: &mut Router, paths: AppPaths, registry: Registry) {
    router.unary(
        ConfigPlacesMethod,
        move |ctx, params: ConfigPlacesParams| {
            let gate = may_read(&ctx, &params.project_id);
            let (paths, registry) = (paths.clone(), registry.clone());
            async move {
                gate?;
                tokio::task::spawn_blocking(move || places(&paths, &registry, &params.project_id))
                    .await
                    .map_err(|e| RpcError::internal(e.to_string()))?
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::bus::{DEFAULT_CAPACITY, EventBus};
    use crate::registry::NewProject;

    /// 개인 파일이 덮은 값만, 공유 값과 함께. 비밀은 이름만, 같은 값 · 다른 폴더의 파일은 없다.
    #[test]
    fn only_values_this_machine_overrides_are_listed_with_the_shared_one() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("work");
        for (file, text) in [
            ("project.local.toml", "lsp = { a = 1 }\n"),
            (
                "run/api.toml",
                "name = \"api\"\ncwd = \"web\"\n[env]\nPORT = \"3000\"\nAPI_TOKEN = \"shared-t\"\n",
            ),
            (
                "run/api.local.toml",
                "name = \"api\"\n[env]\nPORT = \"4000\"\nAPI_TOKEN = \"mine-t\"\nMY_TOKEN = \"mine-only\"\n",
            ),
            ("run/plain.toml", "name = \"plain\"\n"),
            ("run/mine.local.toml", "name = \"mine\"\n"),
            (
                "db/main.toml",
                "host = \"localhost\"\n[ssh_tunnel]\nhost_ref = \"a\"\n",
            ),
            ("db/main.local.toml", "[ssh_tunnel]\nhost_ref = \"b\"\n"),
        ] {
            let path = root.join(".pitwall").join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, format!("schema = 1\n{text}")).unwrap();
        }
        let paths = AppPaths::under(&tmp.path().join("app"));
        let registry = Registry::new(paths.clone(), None, EventBus::new(DEFAULT_CAPACITY));
        let id = registry
            .create(NewProject {
                root,
                ..NewProject::default()
            })
            .unwrap()
            .id;
        let got = serde_json::to_value(places(&paths, &registry, &id).unwrap()).unwrap();
        let value = |key: &str, shared: Value, here: Value, redacted: bool| json!({"key": key, "inShared": redacted || !shared.is_null(), "shared": shared, "here": here, "redacted": redacted});
        assert_eq!(
            got,
            json!({"files": [
                {"id": "db/main", "onlyHere": false, "values": [
                    value("ssh_tunnel.host_ref", json!("a"), json!("b"), false)]},
                {"id": "run/api", "onlyHere": false, "values": [
                    value("env.API_TOKEN", Value::Null, Value::Null, true),
                    {"key": "env.MY_TOKEN", "inShared": false, "shared": null, "here": null, "redacted": true},
                    value("env.PORT", json!("3000"), json!("4000"), false)]},
                {"id": "run/mine", "onlyHere": true, "values": [
                    value("name", Value::Null, json!("mine"), false)]},
            ], "problems": []})
        );
        // 깨진 실행 구성은 이름만 알리고 DB 연결은 그대로 보인다.
        let broken = registry
            .get(&id)
            .unwrap()
            .root()
            .join(".pitwall/run/api.toml");
        std::fs::write(broken, "name = \"hunter2").unwrap();
        let got = places(&paths, &registry, &id).unwrap();
        assert_eq!(got.files.len(), 1);
        assert!(got.problems[0].contains("api.toml") && !got.problems[0].contains("hunter2"));
    }
}
