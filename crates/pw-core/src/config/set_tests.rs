use std::fs;

use serde_json::json;

use super::*;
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

#[test]
fn only_a_persons_window_may_write() {
    let params = |project_id: Option<&str>| ConfigSetParams {
        scope: ConfigScope::Global,
        project_id: project_id.map(str::to_owned),
        key: "sample.flag".to_owned(),
        value: None,
    };
    assert!(caller_may_write(&ConnectionScope::Host, &params(None)).is_ok());
    assert!(caller_may_write(&ConnectionScope::Project("a".into()), &params(Some("a"))).is_ok());
    assert!(caller_may_write(&ConnectionScope::Project("a".into()), &params(None)).is_ok());
    assert_eq!(
        caller_may_write(&ConnectionScope::Project("a".into()), &params(Some("b")))
            .unwrap_err()
            .code,
        code::PERMISSION_DENIED
    );
    assert_eq!(
        caller_may_write(&ConnectionScope::Agent, &params(None))
            .unwrap_err()
            .code,
        code::PERMISSION_DENIED
    );
}

/// RPC 로 부르면 쓴 뒤 전역 설정을 다시 읽는다 — 바로 다음 `config.get` 이 새 값이다.
#[tokio::test]
async fn the_rpc_writes_and_reloads_the_global_settings() {
    use crate::Host as _;

    let tmp = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(tmp.path());
    let host = crate::LocalHost::with_config("h", paths.clone());
    let mut conn = host
        .connect(pw_rpc::Caller::new(pw_rpc::Role::Owner))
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
