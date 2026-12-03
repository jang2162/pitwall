use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use pw_rpc::ConnectionScope;
use serde_json::json;

use super::*;
use crate::bus::{DEFAULT_CAPACITY, EventBus};
use crate::config::PROJECT_DIR;
use crate::config::set::{ConfigSetParams, set};
use crate::config::tool::SettingLayer;
use crate::registry::path::normalize;
use crate::registry::{ConfigMode, NewProject};

// 이름은 비밀 단어가 아닌데 표가 비밀로 적은 줄 — 이름 판정과 따로 표의 `secret` 을 본다.
crate::setting_keys! {
    crate::config::keys::SettingKey::new("sample.plain_word", keys::KeyKind::Text, "시험", "test")
        .scope(keys::KeyScope::Both)
        .secret(),
}

// 표의 시험 키(`sample.api_token`(비밀) · `sample.flag` · `sample.count` · `sample.mine`)는 `keys_tests` 가 등록한다.

struct Fixture {
    _tmp: tempfile::TempDir,
    paths: AppPaths,
    registry: Registry,
    root: PathBuf,
    id: String,
}

fn fixture(mode: ConfigMode) -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let base = normalize(tmp.path()).unwrap();
    let root = base.join("work").join("alpha");
    fs::create_dir_all(&root).unwrap();
    let paths = AppPaths::under(&base.join("app"));
    let registry = Registry::new(paths.clone(), None, EventBus::new(DEFAULT_CAPACITY));
    let id = registry
        .create(NewProject {
            root: root.clone(),
            config_mode: mode,
            ..NewProject::default()
        })
        .unwrap()
        .id;
    Fixture {
        _tmp: tmp,
        paths,
        registry,
        root,
        id,
    }
}

impl Fixture {
    fn set(&self, scope: ConfigScope, key: &str, value: Value) {
        let project_id = (scope != ConfigScope::Global).then(|| self.id.clone());
        set(
            &self.paths,
            &self.registry,
            &ConfigSetParams {
                scope,
                project_id,
                key: key.to_owned(),
                value: Some(value),
            },
        )
        .unwrap();
    }

    fn values(&self, project: bool) -> ConfigValues {
        values(
            &self.paths,
            &self.registry,
            &ConfigValuesParams {
                project_id: project.then(|| self.id.clone()),
            },
        )
        .unwrap()
    }
}

fn entry<'a>(values: &'a ConfigValues, key: &str) -> &'a SettingEntry {
    values
        .entries
        .iter()
        .find(|e| e.key == key)
        .unwrap_or_else(|| panic!("no `{key}` in {:?}", values.entries))
}

/// 키마다 값을 정한 레이어가 실리고, 자리마다의 파일은 `config.set` 이 쓴 파일과 같다.
#[test]
fn each_value_carries_its_layer_and_the_files_match_the_writes() {
    let f = fixture(ConfigMode::Repository);
    f.set(ConfigScope::Global, "sample.flag", json!(true));
    f.set(ConfigScope::Global, "sample.count", json!(2));
    f.set(ConfigScope::Shared, "sample.count", json!(4));
    f.set(ConfigScope::Personal, "sample.mine", json!("m"));

    let global = f.values(false);
    assert_eq!(global.project_id, None);
    assert_eq!(entry(&global, "sample.count").value, json!(2));
    assert_eq!(entry(&global, "sample.count").layer, SettingLayer::Global);
    assert!(global.entries.iter().all(|e| e.key != "sample.mine"));
    assert_eq!(
        global.targets,
        vec![ConfigTarget {
            scope: ConfigScope::Global,
            path: f.paths.config.join("settings.toml").display().to_string(),
            exists: true,
        }]
    );

    let project = f.values(true);
    assert_eq!(project.project_id.as_deref(), Some(f.id.as_str()));
    assert_eq!(entry(&project, "sample.flag").layer, SettingLayer::Global);
    assert_eq!(entry(&project, "sample.count").value, json!(4));
    assert_eq!(entry(&project, "sample.count").layer, SettingLayer::Shared);
    assert_eq!(entry(&project, "sample.mine").layer, SettingLayer::Personal);
    let dir = f.root.join(PROJECT_DIR);
    let scopes: Vec<_> = project
        .targets
        .iter()
        .map(|t| (t.scope, t.path.clone(), t.exists))
        .collect();
    assert_eq!(
        scopes,
        vec![
            (
                ConfigScope::Global,
                f.paths.config.join("settings.toml").display().to_string(),
                true
            ),
            (
                ConfigScope::Shared,
                dir.join("project.toml").display().to_string(),
                true
            ),
            (
                ConfigScope::Personal,
                dir.join("project.local.toml").display().to_string(),
                true
            ),
        ]
    );
}

/// 개인 전용 프로젝트에는 공유 자리가 없고, 개인 자리는 `$CONFIG/projects/<slug>/project.toml` 이다 — 파일이 아직 없어도 경로가 온다.
#[test]
fn a_personal_only_project_has_only_its_folder() {
    let f = fixture(ConfigMode::Personal);
    let values = f.values(true);
    let slug = f.registry.get(&f.id).unwrap().slug;
    assert_eq!(
        values
            .targets
            .iter()
            .map(|t| (t.scope, t.path.clone(), t.exists))
            .collect::<Vec<_>>(),
        vec![
            (
                ConfigScope::Global,
                f.paths.config.join("settings.toml").display().to_string(),
                false
            ),
            (
                ConfigScope::Personal,
                f.paths
                    .config
                    .join("projects")
                    .join(slug)
                    .join("project.toml")
                    .display()
                    .to_string(),
                false
            ),
        ]
    );
}

/// 비밀 값은 응답 어디에도 실리지 않는다: 표의 비밀 키, 이름이 비밀을 가리키는 키, 값 안에 비밀 이름의 키가 든 값(env 표 ·
/// 배열 안 테이블). `redacted` 만 참이고 값은 `null` 이다.
#[test]
fn secret_values_are_not_carried() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(&f.paths.config).unwrap();
    fs::write(
        f.paths.config.join("settings.toml"),
        r#"schema = 1

[sample]
api_token = "s3cret-table"
plain_word = "s3cret-plain"
count = 2

[other]
password = "s3cret-name"
env = { API_TOKEN = "s3cret-env", PLAIN = "plain" }
servers = [{ name = "a", auth = "s3cret-array" }]
"#,
    )
    .unwrap();
    let values = f.values(false);
    let text = serde_json::to_string(&values).unwrap();
    assert!(!text.contains("s3cret"), "{text}");
    assert!(!text.contains("[redacted]"), "{text}");
    for key in [
        "sample.api_token",
        "sample.plain_word",
        "other.password",
        "other.env.API_TOKEN",
        "other.servers",
    ] {
        let e = entry(&values, key);
        assert!(e.redacted, "{key}");
        assert_eq!(e.value, Value::Null, "{key}");
    }
    let plain = entry(&values, "other.env.PLAIN");
    assert!(!plain.redacted);
    assert_eq!(plain.value, json!("plain"));
    assert_eq!(entry(&values, "sample.count").value, json!(2));
}

fn policy(relay: bool) -> WritePolicy {
    WritePolicy {
        settings_window: Arc::new(|label: &str| label == "settings"),
        relay,
    }
}

fn read_gate(
    scope: ConnectionScope,
    window: Option<&str>,
    project_id: Option<&str>,
    relay: bool,
) -> Result<(), String> {
    caller_may(&scope, window, Access::Read, project_id, &policy(relay)).map_err(|e| {
        e.data
            .and_then(|d| d.get("reason").and_then(Value::as_str).map(str::to_owned))
            .unwrap_or_else(|| format!("code {}", e.code))
    })
}

/// 읽기는 `config.set` 과 같은 판정을 지난다: 전역은 설정 창만, 프로젝트는 설정 창과 그 프로젝트의 창, MCP 세션 · 단일 파일 창 ·
/// Relay(링크)는 거절.
#[test]
fn reads_take_the_same_gate_as_writes() {
    let p = |id: &str| ConnectionScope::Project(id.into());
    assert_eq!(
        read_gate(ConnectionScope::Host, Some("settings"), None, false),
        Ok(())
    );
    assert_eq!(
        read_gate(ConnectionScope::Host, Some("settings"), Some("a"), false),
        Ok(())
    );
    assert_eq!(
        read_gate(ConnectionScope::Host, Some("project-a"), Some("a"), false),
        Err("notSettingsWindow".into())
    );
    assert_eq!(
        read_gate(ConnectionScope::Host, None, None, false),
        Err("noWindow".into())
    );
    assert_eq!(read_gate(p("a"), None, Some("a"), false), Ok(()));
    assert_eq!(
        read_gate(p("a"), None, Some("b"), false),
        Err("otherProject".into())
    );
    assert_eq!(
        read_gate(p("a"), None, None, false),
        Err("notSettingsWindow".into())
    );
    assert_eq!(
        read_gate(ConnectionScope::Agent, None, Some("a"), false),
        Err("agentSession".into())
    );
    assert!(read_gate(file_scope(), None, None, false).is_err());
    for (scope, window, project) in [
        (ConnectionScope::Host, Some("settings"), None),
        (ConnectionScope::Host, None, None),
        (p("a"), None, Some("a")),
    ] {
        assert_eq!(
            read_gate(scope, window, project, true),
            Err("editOnThatMachine".into())
        );
    }
}

/// RPC: 설정 창은 읽고, 다른 창의 Host 범위 연결은 거절한다.
#[tokio::test(flavor = "multi_thread")]
async fn the_rpc_reads_only_for_the_settings_window() {
    use crate::Host as _;

    let tmp = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(tmp.path());
    fs::create_dir_all(&paths.config).unwrap();
    fs::write(
        paths.config.join("settings.toml"),
        "schema = 1\n[sample]\ncount = 7\n",
    )
    .unwrap();
    let host = crate::LocalHost::builder("h")
        .config(paths.clone())
        .config_writes(policy(false))
        .build();
    for (window, ok) in [("settings", true), ("project-a", false)] {
        let mut conn = host
            .connect(pw_rpc::Caller::new(pw_rpc::Role::Owner).in_window(window))
            .await
            .unwrap();
        conn.sink
            .send(json!({"jsonrpc": "2.0", "id": 1, "method": "config.values", "params": {}}));
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), conn.source.recv())
            .await
            .unwrap()
            .unwrap();
        if ok {
            let values: ConfigValues = serde_json::from_value(frame["result"].clone()).unwrap();
            assert_eq!(entry(&values, "sample.count").value, json!(7));
        } else {
            assert_eq!(
                frame["error"]["data"]["reason"],
                json!("notSettingsWindow"),
                "{frame}"
            );
        }
    }
}

fn file_scope() -> ConnectionScope {
    pw_rpc::Caller::file(pw_rpc::Role::Owner, PathBuf::from("/x")).scope
}
