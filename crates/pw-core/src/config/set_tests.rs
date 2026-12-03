use std::fs;

use serde_json::json;

use super::*;

// 시험용 줄: `sample.program`(사람만 — 에이전트가 쓰지 못함), `sample.remote`(링크로 Relay 에 써도 됨).
crate::setting_keys! {
    SettingKey::new("sample.program", keys::KeyKind::Text, "시험", "test").scope(keys::KeyScope::Both),
    SettingKey::new("sample.remote", keys::KeyKind::Bool, "시험", "test")
        .remote_writable()
        .agent_writable(),
}
use crate::bus::{DEFAULT_CAPACITY, EventBus};
use crate::config::PROJECT_DIR;
use crate::registry::NewProject;
use crate::registry::path::normalize;

// 표의 시험 키(`sample.flag` · `sample.count` · `sample.mine` · `sample.*.on`)는 `keys_tests` 가 등록한다.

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
    fn set(
        &self,
        scope: ConfigScope,
        key: &str,
        value: Option<Value>,
    ) -> Result<ConfigSetResult, RpcError> {
        let project_id = (scope != ConfigScope::Global).then(|| self.id.clone());
        set(
            &self.paths,
            &self.registry,
            &ConfigSetParams {
                scope,
                project_id,
                key: key.to_owned(),
                value,
            },
        )
    }

    fn settings(&self) -> PathBuf {
        self.paths.config.join("settings.toml")
    }
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

fn refusal(e: &RpcError) -> KeyRefusal {
    assert_eq!(e.code, code::INVALID_PARAMS, "{e:?}");
    let data: ConfigSetRefused = serde_json::from_value(e.data.clone().unwrap()).unwrap();
    data.reason
}

#[test]
fn a_key_outside_the_table_is_not_written() {
    let f = fixture(ConfigMode::Repository);
    let e = f
        .set(ConfigScope::Global, "sample.nope", Some(json!(true)))
        .unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::Unknown);
    let e = f
        .set(ConfigScope::Global, "sample..flag", Some(json!(true)))
        .unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::BadKey);
    // 지우기도 표를 지난다.
    let e = f.set(ConfigScope::Global, "sample.nope", None).unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::Unknown);
    assert!(!f.settings().exists());
}

#[test]
fn a_value_of_the_wrong_type_is_not_written() {
    let f = fixture(ConfigMode::Repository);
    let e = f
        .set(ConfigScope::Global, "sample.flag", Some(json!("yes")))
        .unwrap_err();
    assert!(matches!(refusal(&e), KeyRefusal::Type { .. }));
    let e = f
        .set(ConfigScope::Global, "sample.count", Some(json!(99)))
        .unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::Range { min: 1, max: 10 });
    assert!(!f.settings().exists());
}

#[test]
fn a_global_key_is_written_and_deleted() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(&f.paths.config).unwrap();
    fs::write(
        f.settings(),
        "schema = 1\n# mine\n[sample]\ncount = 2 # two\n",
    )
    .unwrap();
    let r = f
        .set(ConfigScope::Global, "sample.flag", Some(json!(true)))
        .unwrap();
    assert!(r.changed);
    assert_eq!(r.path, f.settings().display().to_string());
    assert_eq!(
        read(&f.settings()),
        "schema = 1\n# mine\n[sample]\ncount = 2 # two\nflag = true\n"
    );
    assert!(
        !f.set(ConfigScope::Global, "sample.flag", Some(json!(true)))
            .unwrap()
            .changed
    );
    assert!(
        f.set(ConfigScope::Global, "sample.flag", None)
            .unwrap()
            .changed
    );
    assert_eq!(
        read(&f.settings()),
        "schema = 1\n# mine\n[sample]\ncount = 2 # two\n"
    );
    // 별표 마디의 키도 그 이름 그대로 쓴다.
    f.set(
        ConfigScope::Global,
        r#"sample."a.b".on"#,
        Some(json!(false)),
    )
    .unwrap();
    assert!(
        read(&f.settings()).ends_with("[sample.\"a.b\"]\non = false\n"),
        "{}",
        read(&f.settings())
    );
}

#[test]
fn the_scope_picks_the_file() {
    let f = fixture(ConfigMode::Repository);
    let shared = f.root.join(PROJECT_DIR).join("project.toml");
    let personal = f.root.join(PROJECT_DIR).join("project.local.toml");
    let r = f
        .set(ConfigScope::Shared, "sample.count", Some(json!(4)))
        .unwrap();
    assert_eq!(r.path, shared.display().to_string());
    let r = f
        .set(ConfigScope::Personal, "sample.count", Some(json!(5)))
        .unwrap();
    assert_eq!(r.path, personal.display().to_string());
    assert!(read(&shared).contains("count = 4"), "{}", read(&shared));
    assert!(read(&personal).contains("count = 5"), "{}", read(&personal));
    assert!(!f.settings().exists());
    // 개인에만 놓이는 키는 공유 파일에 쓰지 않는다.
    let e = f
        .set(ConfigScope::Shared, "sample.mine", Some(json!("x")))
        .unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::Layer);
    assert!(!read(&shared).contains("mine"));
    f.set(ConfigScope::Personal, "sample.mine", Some(json!("x")))
        .unwrap();
    assert!(read(&personal).contains(r#"mine = "x""#));
    // 전역에만 놓이는 키는 프로젝트에 쓰지 않는다.
    let e = f
        .set(ConfigScope::Personal, "sample.flag", Some(json!(true)))
        .unwrap_err();
    assert_eq!(
        refusal(&e),
        KeyRefusal::Scope {
            allowed: crate::config::keys::KeyScope::Global
        }
    );
}

#[test]
fn a_personal_only_project_writes_its_folder_and_has_no_shared_file() {
    let f = fixture(ConfigMode::Personal);
    let project = f.registry.get(&f.id).unwrap();
    let r = f
        .set(ConfigScope::Personal, "sample.count", Some(json!(6)))
        .unwrap();
    let file = f
        .paths
        .personal_project_dir(&project.slug)
        .join("project.toml");
    assert_eq!(r.path, file.display().to_string());
    assert!(read(&file).contains("count = 6"));
    let e = f
        .set(ConfigScope::Shared, "sample.count", Some(json!(6)))
        .unwrap_err();
    assert_eq!(e.code, code::INVALID_PARAMS);
    assert!(!f.root.join(PROJECT_DIR).exists());
}

#[test]
fn project_ids_follow_the_scope() {
    let f = fixture(ConfigMode::Repository);
    let call = |scope, project_id: Option<&str>| {
        set(
            &f.paths,
            &f.registry,
            &ConfigSetParams {
                scope,
                project_id: project_id.map(str::to_owned),
                key: "sample.count".to_owned(),
                value: Some(json!(2)),
            },
        )
    };
    assert_eq!(
        call(ConfigScope::Global, Some(&f.id)).unwrap_err().code,
        code::INVALID_PARAMS
    );
    assert_eq!(
        call(ConfigScope::Shared, None).unwrap_err().code,
        code::INVALID_PARAMS
    );
    assert_eq!(
        call(ConfigScope::Shared, Some("nope")).unwrap_err().code,
        code::INVALID_PARAMS
    );
}

fn policy(relay: bool) -> WritePolicy {
    WritePolicy {
        settings_window: Arc::new(|label: &str| label == "settings"),
        relay,
    }
}

fn gate(
    scope: ConnectionScope,
    window: Option<&str>,
    key: &str,
    target: ConfigScope,
    project_id: Option<&str>,
    relay: bool,
) -> Result<(), RpcError> {
    let params = ConfigSetParams {
        scope: target,
        project_id: project_id.map(str::to_owned),
        key: key.to_owned(),
        value: None,
    };
    let def = row(&params).unwrap();
    caller_may_write(&scope, window, def, &params, &policy(relay))
}

fn reason(e: RpcError) -> String {
    assert_eq!(e.code, code::PERMISSION_DENIED, "{e:?}");
    e.data
        .and_then(|d| d.get("reason").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_default()
}

/// 에이전트 · 단일 파일 창은 거절, 다른 프로젝트의 창도 거절(V1-20 리뷰 F2 — 파일 범위).
#[test]
fn only_a_persons_window_may_write() {
    let p = |id: &str| ConnectionScope::Project(id.into());
    assert!(
        gate(
            p("a"),
            None,
            "sample.count",
            ConfigScope::Shared,
            Some("a"),
            false
        )
        .is_ok()
    );
    assert_eq!(
        reason(
            gate(
                p("a"),
                None,
                "sample.count",
                ConfigScope::Shared,
                Some("b"),
                false
            )
            .unwrap_err()
        ),
        "otherProject"
    );
    assert_eq!(
        reason(
            gate(
                ConnectionScope::Agent,
                None,
                "sample.count",
                ConfigScope::Shared,
                Some("a"),
                false
            )
            .unwrap_err()
        ),
        "agentSession"
    );
    let file = pw_rpc::Caller::file(pw_rpc::Role::Owner, PathBuf::from("/x/a.txt")).scope;
    let e = gate(
        file,
        None,
        "sample.count",
        ConfigScope::Shared,
        Some("a"),
        false,
    )
    .unwrap_err();
    assert_eq!(e.code, code::PERMISSION_DENIED);
    assert_eq!(e.data.unwrap()["scope"], json!("file"));
}

/// 전역 범위와 사람만 정하는 키(에이전트가 쓰지 못하는 키)는 설정 창만 쓴다 — 프로젝트 창은 그 프로젝트의 공유 · 개인만(리뷰 F3).
#[test]
fn the_global_settings_and_program_keys_take_the_settings_window() {
    let p = || ConnectionScope::Project("a".into());
    // 설정 창은 전역도, 사람만 정하는 키도 쓴다.
    assert!(
        gate(
            ConnectionScope::Host,
            Some("settings"),
            "sample.flag",
            ConfigScope::Global,
            None,
            false
        )
        .is_ok()
    );
    assert!(
        gate(
            ConnectionScope::Host,
            Some("settings"),
            "sample.program",
            ConfigScope::Personal,
            Some("a"),
            false
        )
        .is_ok()
    );
    // 프로젝트 창: 전역은 안 되고, 자기 프로젝트의 에이전트가 쓸 수 있는 키는 된다.
    assert_eq!(
        reason(
            gate(
                p(),
                Some("project-a"),
                "sample.count",
                ConfigScope::Global,
                None,
                false
            )
            .unwrap_err()
        ),
        "notSettingsWindow"
    );
    assert!(
        gate(
            p(),
            Some("project-a"),
            "sample.count",
            ConfigScope::Personal,
            Some("a"),
            false
        )
        .is_ok()
    );
    assert_eq!(
        reason(
            gate(
                p(),
                Some("project-a"),
                "sample.program",
                ConfigScope::Personal,
                Some("a"),
                false
            )
            .unwrap_err()
        ),
        "notSettingsWindow"
    );
    // 설정 창이 아닌 Host 범위 창 · 창 없는 Host 연결도 전역은 쓰지 못한다.
    assert_eq!(
        reason(
            gate(
                ConnectionScope::Host,
                Some("welcome"),
                "sample.flag",
                ConfigScope::Global,
                None,
                false
            )
            .unwrap_err()
        ),
        "notSettingsWindow"
    );
    assert_eq!(
        reason(
            gate(
                ConnectionScope::Host,
                None,
                "sample.flag",
                ConfigScope::Global,
                None,
                false
            )
            .unwrap_err()
        ),
        "noWindow"
    );
}

/// Relay 의 Host 는 링크로 오는 쓰기를 표가 연 키만 받는다 — 설정 창 label 이어도(리뷰 B1).
#[test]
fn a_relay_takes_only_the_keys_open_to_remote_writes() {
    let e = gate(
        ConnectionScope::Host,
        Some("settings"),
        "sample.flag",
        ConfigScope::Global,
        None,
        true,
    )
    .unwrap_err();
    assert_eq!(reason(e), "editOnThatMachine");
    assert!(
        gate(
            ConnectionScope::Host,
            Some("settings"),
            "sample.remote",
            ConfigScope::Global,
            None,
            true
        )
        .is_ok()
    );
    // 같은 키가 Desktop 에서는 된다.
    assert!(
        gate(
            ConnectionScope::Host,
            Some("settings"),
            "sample.flag",
            ConfigScope::Global,
            None,
            false
        )
        .is_ok()
    );
}

/// `*` 마디가 같은 부모의 고정 키 이름을 집지 않는다 — 스칼라 키 아래에 표를 만들지 않는다(리뷰 F1).
#[test]
fn a_star_does_not_take_a_fixed_key_name() {
    let f = fixture(ConfigMode::Repository);
    let e = f
        .set(ConfigScope::Shared, "sample.flag.on", Some(json!(true)))
        .unwrap_err();
    assert_eq!(refusal(&e), KeyRefusal::Unknown);
    assert!(!f.root.join(PROJECT_DIR).join("project.toml").exists());
    // 고정 이름이 아닌 마디는 받는다.
    f.set(ConfigScope::Shared, "sample.rust.on", Some(json!(true)))
        .unwrap();
}

/// 공유 파일이 링크면, 또는 `.pitwall` 이 프로젝트 밖으로 풀리면 쓰지 않는다(리뷰 F2).
#[cfg(unix)]
#[test]
fn a_linked_shared_file_is_not_written() {
    let f = fixture(ConfigMode::Repository);
    let outside = f._tmp.path().join("outside.toml");
    fs::write(&outside, "schema = 1\n").unwrap();
    let dir = f.root.join(PROJECT_DIR);
    fs::create_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("project.toml")).unwrap();
    let e = f
        .set(ConfigScope::Shared, "sample.count", Some(json!(4)))
        .unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "{e:?}");
    assert_eq!(read(&outside), "schema = 1\n");

    // `.pitwall` 폴더 자체가 프로젝트 밖을 가리키는 링크 — 파일은 링크가 아니라 `write_key` 의 링크 거절로는 막히지 않는다.
    let g = fixture(ConfigMode::Repository);
    let elsewhere = g._tmp.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, g.root.join(PROJECT_DIR)).unwrap();
    let e = g
        .set(ConfigScope::Shared, "sample.count", Some(json!(4)))
        .unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "{e:?}");
    assert!(!elsewhere.join("project.toml").exists());
}

/// git 이 추적하는 `project.local.toml` 은 개인 설정이 아니라 쓰지 않는다(리뷰 F2).
#[cfg(unix)]
#[test]
fn a_tracked_personal_file_is_not_written() {
    use crate::config::tracked::tests::git;
    let f = fixture(ConfigMode::Repository);
    let local = f.root.join(PROJECT_DIR).join("project.local.toml");
    fs::create_dir_all(local.parent().unwrap()).unwrap();
    fs::write(&local, "schema = 1\n").unwrap();
    git(&f.root, &["init", "-q"]);
    git(&f.root, &["add", "-f", ".pitwall/project.local.toml"]);
    let e = f
        .set(ConfigScope::Personal, "sample.count", Some(json!(4)))
        .unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "{e:?}");
    assert_eq!(read(&local), "schema = 1\n");
}

/// RPC 로 부르면 쓴 뒤 전역 설정을 다시 읽는다 — 바로 다음 `config.get` 이 새 값이다.
#[tokio::test]
async fn the_rpc_writes_and_reloads_the_global_settings() {
    use crate::Host as _;

    let tmp = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(tmp.path());
    let host = crate::LocalHost::builder("h")
        .config(paths.clone())
        .config_writes(policy(false))
        .build();
    let mut conn = host
        .connect(pw_rpc::Caller::new(pw_rpc::Role::Owner).in_window("settings"))
        .await
        .unwrap();
    let mut call = async |id: i64, method: &str, params: Value| -> Value {
        conn.sink
            .send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), conn.source.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame["id"], json!(id), "{frame}");
        frame
    };
    let keys: Vec<SettingKeyInfo> =
        serde_json::from_value(call(1, "config.keys", Value::Null).await["result"].clone())
            .unwrap();
    let flag = keys.iter().find(|k| k.key == "sample.flag").unwrap();
    assert_eq!(flag.default, Some(json!(false)));
    let frame = call(
        2,
        "config.set",
        json!({"scope": "global", "key": "sample.flag", "value": true}),
    )
    .await;
    assert_eq!(frame["result"]["changed"], json!(true), "{frame}");
    let global = &host.config().unwrap().global;
    assert_eq!(
        global.snapshot().get("settings", "sample.flag"),
        Some(&json!(true))
    );
    let frame = call(
        3,
        "config.set",
        json!({"scope": "global", "key": "sample.nope", "value": true}),
    )
    .await;
    assert_eq!(
        frame["error"]["code"],
        json!(code::INVALID_PARAMS),
        "{frame}"
    );
    assert_eq!(
        frame["error"]["data"]["reason"]["kind"],
        json!("unknown"),
        "{frame}"
    );
}

/// 프로젝트 창이 Host 범위 연결을 열어도(데스크톱 `caller_for` 는 그것을 준다) 설정 창 label 이 아니면 다른 프로젝트 · 자기
/// 프로젝트의 공유 · 개인 어느 것도 쓰지 못한다 — 설정 창인지는 연결 범위가 아니라 창 label 이 정한다(델타 리뷰 D1).
#[test]
fn a_project_window_on_a_host_connection_writes_nothing() {
    for (target, project) in [
        (ConfigScope::Shared, Some("b")),
        (ConfigScope::Personal, Some("b")),
        (ConfigScope::Shared, Some("a")),
    ] {
        let e = gate(
            ConnectionScope::Host,
            Some("project-a"),
            "sample.count",
            target,
            project,
            false,
        )
        .unwrap_err();
        assert_eq!(reason(e), "notSettingsWindow", "{target:?} {project:?}");
    }
    let e = gate(
        ConnectionScope::Host,
        None,
        "sample.count",
        ConfigScope::Shared,
        Some("b"),
        false,
    )
    .unwrap_err();
    assert_eq!(reason(e), "noWindow");
    // 같은 쓰기를 설정 창은 한다.
    assert!(
        gate(
            ConnectionScope::Host,
            Some("settings"),
            "sample.count",
            ConfigScope::Shared,
            Some("b"),
            false
        )
        .is_ok()
    );
}

/// 글자 그대로 `"*"` 인 이름(`mcp.tools."*"` 꼴 — 모든 툴의 glob)은 `*` 줄의 이름으로 쓴다(델타 리뷰 R1).
#[test]
fn a_literal_star_name_is_a_name() {
    let f = fixture(ConfigMode::Repository);
    f.set(ConfigScope::Shared, r#"sample."*".on"#, Some(json!(true)))
        .unwrap();
    let shared = read(&f.root.join(PROJECT_DIR).join("project.toml"));
    assert!(shared.contains(r#"[sample."*"]"#), "{shared}");
}
