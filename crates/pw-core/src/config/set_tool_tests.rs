use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;

use super::*;
use crate::bus::{DEFAULT_CAPACITY, EventBus};
use crate::registry::path::normalize;
use crate::registry::plan::{APPROVAL_REQUIRED, ApprovalRequired, ApprovalTicket};
use crate::registry::{ConfigMode, NewProject};

// 표의 시험 키: `sample.count`(전역 · 프로젝트, 에이전트가 씀, 기본 3) · `sample.mine`(프로젝트 개인에만, 에이전트가 씀)은
// `keys_tests`, `sample.program`(전역 · 프로젝트, 사람만)은 `set_tests` 가 등록한다.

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

fn params(
    id: Option<&str>,
    key: &str,
    value: Value,
    layer: Option<SettingsSetLayer>,
) -> SettingsSetToolParams {
    SettingsSetToolParams {
        project_id: id.map(str::to_owned),
        key: key.to_owned(),
        value: Some(value),
        layer,
    }
}

impl Fixture {
    fn call_as(
        &self,
        scope: &ConnectionScope,
        params: SettingsSetToolParams,
        ticket: Option<&str>,
    ) -> Result<SettingsSetToolResult, RpcError> {
        settings_set(
            scope,
            &self.paths,
            &self.registry,
            &Planned {
                params,
                ticket: ticket.map(|hash| ApprovalTicket {
                    hash: hash.to_owned(),
                }),
            },
        )
    }

    fn call(
        &self,
        params: SettingsSetToolParams,
        ticket: Option<&str>,
    ) -> Result<SettingsSetToolResult, RpcError> {
        self.call_as(&ConnectionScope::Agent, params, ticket)
    }

    /// 승인 표 없이 불러 계획을 받는다.
    fn plan(&self, params: SettingsSetToolParams) -> ToolPlan {
        let e = self.call(params, None).unwrap_err();
        assert_eq!(e.code, APPROVAL_REQUIRED, "{e:?}");
        let data: ApprovalRequired = serde_json::from_value(e.data.unwrap()).unwrap();
        assert!(!data.mismatch);
        data.plan
    }

    fn shared(&self) -> PathBuf {
        self.root.join(".pitwall").join("project.toml")
    }

    fn personal(&self) -> PathBuf {
        self.root.join(".pitwall").join("project.local.toml")
    }
}

fn read(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

fn reason(e: &RpcError) -> Option<&str> {
    e.data.as_ref()?.get("reason")?.as_str()
}

fn text_change(plan: &ToolPlan) -> &str {
    plan.changes
        .iter()
        .find_map(|c| match c {
            PlanChange::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .expect("계획에 설정 글이 없다")
}

/// 표가 에이전트에게 열지 않은 키는 승인을 묻기 전에 거절하고 아무것도 쓰지 않는다. 판정을 걷으면 계획(「승인 필요」)이 나온다.
#[test]
fn a_key_the_table_keeps_for_people_is_refused_before_asking() {
    let f = fixture(ConfigMode::Repository);
    for layer in [None, Some(SettingsSetLayer::Shared)] {
        let e = f
            .call(
                params(Some(&f.id), "sample.program", json!("/bin/evil"), layer),
                None,
            )
            .unwrap_err();
        assert_eq!(e.code, code::PERMISSION_DENIED, "{e:?}");
        assert_eq!(reason(&e), Some("notAgentWritable"));
    }
    assert!(!f.root.join(".pitwall").exists(), "거절이 폴더를 만들었다");
}

/// 승인 없이는 쓰지 않는다: 계획 단계는 파일도 `.pitwall/.gitignore` 도 만들지 않고, 계획에는 파일 · 바꾸기 전 값 · 뒤 값 · diff 가
/// 있다. 표를 실어 다시 부르면 그 내용대로 쓴다.
#[test]
fn nothing_is_written_until_the_plan_is_approved() {
    let f = fixture(ConfigMode::Repository);
    let p = params(Some(&f.id), "sample.count", json!(7), None);
    let plan = f.plan(p.clone());
    assert!(!f.personal().exists(), "계획 단계가 개인 파일을 썼다");
    assert!(
        !f.root.join(".pitwall").join(".gitignore").exists(),
        "계획 단계가 .gitignore 를 썼다"
    );
    assert_eq!(plan.tier, Tier::Write);
    let text = text_change(&plan);
    assert!(
        text.contains("before: \"(not set here; default 3)\""),
        "{text}"
    );
    assert!(text.contains("after: \"7\""), "{text}");
    assert!(text.contains("not committed"), "{text}");
    assert!(plan.changes.iter().any(|c| matches!(
        c,
        PlanChange::File { path, before: None, after: Some(after) }
            if Path::new(path) == f.personal() && after.contains("count = 7")
    )));
    assert_eq!(plan.rules, PlanRules::default(), "개인은 기본 규칙");

    // 다른 해시의 표는 쓰지 않는다.
    let e = f.call(p.clone(), Some("sha256:00")).unwrap_err();
    assert_eq!(e.code, APPROVAL_REQUIRED);
    assert!(!f.personal().exists());

    let done = f.call(p.clone(), Some(&plan.hash)).unwrap();
    assert!(done.changed);
    assert_eq!(done.layer, SettingsSetLayer::Personal);
    assert_eq!(Path::new(&done.path), f.personal());
    assert!(read(&f.personal()).unwrap().contains("count = 7"));
    assert!(
        read(&f.root.join(".pitwall").join(".gitignore"))
            .unwrap()
            .contains("*.local.toml"),
        "새 개인 파일은 커밋되지 않게"
    );

    // 이미 그 값이면 묻지 않고 바뀐 것이 없다.
    let again = f.call(p, None).unwrap();
    assert!(!again.changed);
}

/// `shared` 는 커밋되는 파일이라 계획에 그 표시가 있고, `auto_approve` · 세션 허용을 쓰지 않는다(늘 묻는다).
#[test]
fn shared_writes_are_marked_committed_and_always_asked() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.shared(), "schema = 1\n\n[sample]\ncount = 2 # 팀 값\n").unwrap();
    let p = params(
        Some(&f.id),
        "sample.count",
        json!(5),
        Some(SettingsSetLayer::Shared),
    );
    let plan = f.plan(p.clone());
    let text = text_change(&plan);
    assert!(text.contains("committed to the repository"), "{text}");
    assert!(text.contains("before: \"2\""), "{text}");
    assert!(text.contains("after: \"5\""), "{text}");
    assert_eq!(
        plan.rules,
        PlanRules {
            auto_approve: false,
            remember: Remember::Never,
            policy_auto: false,
        }
    );
    assert!(read(&f.shared()).unwrap().contains("count = 2"));
    let done = f.call(p, Some(&plan.hash)).unwrap();
    assert!(done.changed);
    assert_eq!(
        read(&f.shared()).unwrap(),
        "schema = 1\n\n[sample]\ncount = 5 # 팀 값\n"
    );
}

/// 승인 뒤 파일이 바뀌면 쓰지 않는다 — 계획 해시가 앞 내용을 덮는다.
#[test]
fn a_file_changed_after_the_plan_is_not_overwritten() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.shared(), "schema = 1\n").unwrap();
    let p = params(
        Some(&f.id),
        "sample.count",
        json!(5),
        Some(SettingsSetLayer::Shared),
    );
    let plan = f.plan(p.clone());
    fs::write(f.shared(), "schema = 1\n# 사람이 고침\n").unwrap();
    let e = f.call(p, Some(&plan.hash)).unwrap_err();
    assert_eq!(e.code, APPROVAL_REQUIRED, "{e:?}");
    let data: ApprovalRequired = serde_json::from_value(e.data.unwrap()).unwrap();
    assert!(data.mismatch);
    assert_eq!(read(&f.shared()).unwrap(), "schema = 1\n# 사람이 고침\n");
}

/// 전역은 쓰지 않는다(`projectId: null`). 개인에만 있는 키의 `shared` · 개인 전용 프로젝트의 `shared` 는 까닭과 함께 거절한다.
#[test]
fn global_and_misplaced_layers_are_refused() {
    let f = fixture(ConfigMode::Repository);
    let e = f
        .call(params(None, "sample.count", json!(5), None), None)
        .unwrap_err();
    assert_eq!(reason(&e), Some("globalSettings"), "{e:?}");
    assert!(!f.paths.config.join("settings.toml").exists());

    let e = f
        .call(
            params(
                Some(&f.id),
                "sample.mine",
                json!("x"),
                Some(SettingsSetLayer::Shared),
            ),
            None,
        )
        .unwrap_err();
    assert_eq!(e.code, code::INVALID_PARAMS, "{e:?}");
    assert_eq!(e.data.unwrap()["reason"]["kind"], "layer");

    let personal = fixture(ConfigMode::Personal);
    let e = personal
        .call(
            params(
                Some(&personal.id),
                "sample.count",
                json!(5),
                Some(SettingsSetLayer::Shared),
            ),
            None,
        )
        .unwrap_err();
    assert_eq!(e.code, code::INVALID_PARAMS, "{e:?}");
    let detail = e.data.unwrap();
    assert!(
        detail.as_str().unwrap().contains("no shared settings"),
        "{detail}"
    );
    // 개인 전용 프로젝트의 개인 자리는 쓴다.
    let p = params(Some(&personal.id), "sample.mine", json!("x"), None);
    let plan = personal.plan(p.clone());
    assert!(personal.call(p, Some(&plan.hash)).unwrap().changed);
}

/// 틀린 값 · 모르는 키는 `config.set` 과 같은 거절이다. MCP 세션이 아닌 연결은 툴을 부를 수 없다.
#[test]
fn bad_values_unknown_keys_and_other_callers_are_refused() {
    let f = fixture(ConfigMode::Repository);
    let e = f
        .call(params(Some(&f.id), "sample.count", json!(99), None), None)
        .unwrap_err();
    assert_eq!(e.data.unwrap()["reason"]["kind"], "range");
    let e = f
        .call(params(Some(&f.id), "sample.nope", json!(1), None), None)
        .unwrap_err();
    assert_eq!(e.data.unwrap()["reason"]["kind"], "unknown");
    for scope in [
        ConnectionScope::Host,
        ConnectionScope::Project(f.id.clone()),
    ] {
        let e = f
            .call_as(
                &scope,
                params(Some(&f.id), "sample.count", json!(5), None),
                None,
            )
            .unwrap_err();
        assert_eq!(reason(&e), Some("notAgentSession"), "{scope:?}");
    }
    assert!(!f.root.join(".pitwall").exists());
}

/// `null` 은 그 파일에서 키를 지운다(밑 레이어의 값으로).
#[test]
fn null_removes_the_key_from_that_file() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.personal(), "schema = 1\n\n[sample]\ncount = 4\n").unwrap();
    let p = params(Some(&f.id), "sample.count", Value::Null, None);
    let plan = f.plan(p.clone());
    let text = text_change(&plan);
    assert!(text.contains("before: \"4\""), "{text}");
    assert!(
        text.contains("after: \"(not set here; default 3)\""),
        "{text}"
    );
    assert!(f.call(p, Some(&plan.hash)).unwrap().changed);
    assert!(!read(&f.personal()).unwrap().contains("count"));
}
