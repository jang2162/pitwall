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
    // 맵 · 테이블 타입의 비밀 줄(이름도 잎 이름도 평범하다) — 잎(`sample.plain_map.inner`)은 표의 줄이 아니라 그 조상이 비밀이다.
    crate::config::keys::SettingKey::new("sample.plain_map", keys::KeyKind::TextMap, "시험", "test")
        .scope(keys::KeyScope::Both)
        .secret(),
    crate::config::keys::SettingKey::new("sample.plain_table", keys::KeyKind::Table, "시험", "test")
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
            path: Some(f.paths.config.join("settings.toml").display().to_string()),
            exists: true,
            link: false,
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
        .map(|t| (t.scope, t.path.clone().unwrap_or_default(), t.exists))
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

/// 파일마다 그 파일에 적힌 값이 따로 실린다 — 개인 레이어가 이긴 키도 공유 파일의 값을 안다(V1 실기 2회차 F-6: 설정 창의 공유 탭이 공유
/// 파일의 값을 보이고, 개인 파일이 이긴다고 알린다).
#[test]
fn each_file_carries_its_own_values_under_the_winning_one() {
    let f = fixture(ConfigMode::Repository);
    f.set(ConfigScope::Global, "sample.count", json!(1));
    f.set(ConfigScope::Shared, "sample.count", json!(4));
    f.set(ConfigScope::Personal, "sample.count", json!(7));

    let project = f.values(true);
    assert_eq!(entry(&project, "sample.count").value, json!(7));
    assert_eq!(
        entry(&project, "sample.count").layer,
        SettingLayer::Personal
    );
    let of = |layer: SettingLayer| -> Vec<(String, Value)> {
        project
            .layers
            .iter()
            .filter(|l| l.layer == layer)
            .flat_map(|l| {
                assert!(l.entries.iter().all(|e| e.layer == layer), "{l:?}");
                l.entries.iter().map(|e| (e.key.clone(), e.value.clone()))
            })
            .collect()
    };
    assert_eq!(
        of(SettingLayer::Global),
        vec![("sample.count".to_owned(), json!(1))]
    );
    assert!(of(SettingLayer::Shared).contains(&("sample.count".to_owned(), json!(4))));
    assert!(of(SettingLayer::Personal).contains(&("sample.count".to_owned(), json!(7))));
    // 차례는 합치는 차례(아래 레이어부터)다 — 내장 기본값 레이어는 원본마다 하나씩 끼어 있다.
    let files: Vec<_> = project
        .layers
        .iter()
        .map(|l| l.layer)
        .filter(|l| *l != SettingLayer::Builtin)
        .collect();
    assert_eq!(
        files,
        vec![
            SettingLayer::Global,
            SettingLayer::Shared,
            SettingLayer::Personal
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
            .map(|t| (t.scope, t.path.clone().unwrap_or_default(), t.exists))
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

/// 표가 비밀로 적은 줄이 맵 · 테이블 타입이면 그 아래 잎도 가린다(조상 판정 — V1-21 리뷰 F2). 잎 이름은 비밀 단어가 아니다.
#[test]
fn the_leaves_under_a_secret_table_row_are_not_carried() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(&f.paths.config).unwrap();
    fs::write(
        f.paths.config.join("settings.toml"),
        r#"schema = 1

[sample.plain_map]
inner = "s3cret-map"

[sample.plain_table.deep]
x = "s3cret-table"
"#,
    )
    .unwrap();
    let values = f.values(false);
    let text = serde_json::to_string(&values).unwrap();
    assert!(!text.contains("s3cret"), "{text}");
    for key in ["sample.plain_map.inner", "sample.plain_table.deep.x"] {
        let e = entry(&values, key);
        assert!(e.redacted, "{key}");
        assert_eq!(e.value, Value::Null, "{key}");
    }
}

/// 공유 `.pitwall/project.toml` 이 프로젝트 밖 파일로 가는 링크면 `config.set` 이 쓰지 않듯 `targets` 도 경로를 싣지 않는다 —
/// 「파일로 열기」 가 링크 너머를 편집 창에 열지 못하게(V1-21 리뷰 F1).
#[cfg(unix)]
#[test]
fn a_linked_shared_file_has_no_path_to_open() {
    let f = fixture(ConfigMode::Repository);
    let outside = f.root.parent().unwrap().join("outside.toml");
    fs::write(&outside, "schema = 1\n").unwrap();
    let dir = f.root.join(PROJECT_DIR);
    fs::create_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("project.toml")).unwrap();
    let values = f.values(true);
    let shared = values
        .targets
        .iter()
        .find(|t| t.scope == ConfigScope::Shared)
        .unwrap();
    assert_eq!(
        shared,
        &ConfigTarget {
            scope: ConfigScope::Shared,
            path: None,
            exists: false,
            link: true,
        }
    );
    // 개인 자리는 링크가 아니다 — 경로가 그대로 실린다.
    let personal = values
        .targets
        .iter()
        .find(|t| t.scope == ConfigScope::Personal)
        .unwrap();
    assert!(!personal.link);
    assert_eq!(
        personal.path.as_deref(),
        Some(
            dir.join("project.local.toml")
                .display()
                .to_string()
                .as_str()
        )
    );
    // 같은 자리의 쓰기도 거절된다(같은 판정).
    let refused = set(
        &f.paths,
        &f.registry,
        &ConfigSetParams {
            scope: ConfigScope::Shared,
            project_id: Some(f.id.clone()),
            key: "sample.count".into(),
            value: Some(json!(4)),
        },
    );
    assert!(refused.is_err());
    assert_eq!(fs::read_to_string(&outside).unwrap(), "schema = 1\n");
}

/// `.pitwall` 폴더 자체가 프로젝트 밖으로 가는 링크면 공유 · 개인 어느 자리도 경로가 없다.
#[cfg(unix)]
#[test]
fn a_linked_pitwall_folder_has_no_paths_to_open() {
    let f = fixture(ConfigMode::Repository);
    let outside = f.root.parent().unwrap().join("elsewhere");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("project.toml"), "schema = 1\n").unwrap();
    std::os::unix::fs::symlink(&outside, f.root.join(PROJECT_DIR)).unwrap();
    let values = f.values(true);
    for scope in [ConfigScope::Shared, ConfigScope::Personal] {
        let t = values.targets.iter().find(|t| t.scope == scope).unwrap();
        assert!(t.link, "{scope:?}");
        assert_eq!(t.path, None, "{scope:?}");
    }
    let global = values
        .targets
        .iter()
        .find(|t| t.scope == ConfigScope::Global)
        .unwrap();
    assert!(!global.link);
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
