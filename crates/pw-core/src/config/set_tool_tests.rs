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
//
// `sample.box` 는 잎을 품는 표 키다(리뷰 R-5). `sample.agent_password` 는 표가 비밀로 적지 않았지만 이름이 비밀인 키다 — 표의 비밀
// 키와 달리 에이전트가 쓸 수 있다(델타 리뷰 D-R1). 이름은 평범한데 표가 비밀로 적은 `sample.plain_word` 는 `values_tests` 가 등록한다.
crate::setting_keys! {
    keys::SettingKey::new("sample.box", keys::KeyKind::Table, "시험", "test")
        .scope(keys::KeyScope::Both)
        .agent_writable(),
    keys::SettingKey::new("sample.agent_password", keys::KeyKind::Text, "시험", "test")
        .scope(keys::KeyScope::Both)
        .agent_writable(),
}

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
    // 공유 쓰기는 신뢰한 프로젝트에서만이라 기본은 신뢰한다 — 미신뢰는 `an_untrusted_project_takes_personal_but_not_shared` 가 본다.
    registry.set_trust(&id, true).unwrap();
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

/// 쓸 파일에 키가 없으면 「전」 이 기본값이 아니라 지금 실제로 쓰이는 값과 그 레이어를 보인다(V1 실기 2회차 O-10 — 전역 · 공유의
/// 값이 쓰이고 있는데 「기본 3」 만 보였다).
#[test]
fn the_plan_shows_the_value_in_effect_when_the_file_has_no_value() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(&f.paths.config).unwrap();
    fs::write(
        f.paths.config.join("settings.toml"),
        "schema = 1\n\n[sample]\ncount = 5\n",
    )
    .unwrap();
    let text = text_change(&f.plan(params(Some(&f.id), "sample.count", json!(7), None))).to_owned();
    assert!(
        text.contains("before: \"(not set here; in effect 5 from the global settings)\""),
        "{text}"
    );

    // 공유 파일의 값이 전역보다 위다.
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.shared(), "schema = 1\n\n[sample]\ncount = 2\n").unwrap();
    let text = text_change(&f.plan(params(Some(&f.id), "sample.count", json!(7), None))).to_owned();
    assert!(
        text.contains("before: \"(not set here; in effect 2 from the shared project settings)\""),
        "{text}"
    );

    // 공유에 쓰는데 개인 파일의 값이 이기고 있으면 그것을 보인다.
    fs::write(f.shared(), "schema = 1\n").unwrap();
    fs::write(f.personal(), "schema = 1\n\n[sample]\ncount = 9\n").unwrap();
    let text = text_change(&f.plan(params(
        Some(&f.id),
        "sample.count",
        json!(7),
        Some(SettingsSetLayer::Shared),
    )))
    .to_owned();
    assert!(
        text.contains("before: \"(not set here; in effect 9 from the personal project settings)\""),
        "{text}"
    );
}

/// 이름이 비밀인 키는 다른 레이어에서 쓰이는 값을 계획에 싣지 않는다 — 「전」 은 가린 값이 쓰인다는 것과 그 레이어만 보인다(델타
/// 리뷰 D-R1). 계획 어디에도(글 · 파일 diff · 대상) 그 값이 없다.
#[test]
fn a_secret_named_value_in_effect_is_hidden_from_the_plan() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(
        f.shared(),
        "schema = 1\n\n[sample]\nagent_password = \"shared-pw-42\"\n",
    )
    .unwrap();
    let plan = f.plan(params(
        Some(&f.id),
        "sample.agent_password",
        json!("new-pw"),
        None,
    ));
    let text = text_change(&plan).to_owned();
    assert!(
        text.contains(
            "before: \"(not set here; a hidden value in effect from the shared project settings)\""
        ),
        "{text}"
    );
    let whole = serde_json::to_string(&plan).unwrap();
    assert!(!whole.contains("shared-pw-42"), "{whole}");
    assert!(!whole.contains("[redacted]"), "{whole}");
}

/// 표가 비밀로 적은 키는 이름이 평범해도 「지금 쓰이는 값」 이 값 없이 나온다 — 이름 판정(`tool::entries`)이 거르지
/// 않는 것을 표의 `secret` 으로 거른다(`values::hidden`). 그런 키는 에이전트가 쓸 수 없어(`the_table_is_consistent`) `settings_set` 으로는
/// 이 갈래에 닿지 않으므로 `in_effect` 를 바로 부른다(델타 리뷰 D-R1).
#[test]
fn a_table_secret_value_in_effect_is_hidden() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(
        f.shared(),
        "schema = 1\n\n[sample]\nplain_word = \"table-secret-42\"\n",
    )
    .unwrap();
    let project = f.registry.get(&f.id).unwrap();
    let found = in_effect(&f.paths, &project, "sample.plain_word");
    assert!(
        matches!(found, Some((InEffect::Hidden, SettingLayer::Shared))),
        "{:?}",
        found.map(|(value, layer)| match value {
            InEffect::Value(v) => format!("{v} from {layer:?}"),
            InEffect::Hidden => format!("hidden from {layer:?}"),
        })
    );
}

/// 표 키(그 아래 잎)는 지금 쓰이는 값을 하나로 보이지 않고 기본값 꼴로 둔다 — 잎이 하나여도, 여럿이어도(리뷰 R-5).
#[test]
fn a_table_key_in_effect_falls_back_to_the_default_text() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(&f.paths.config).unwrap();
    for table in ["a = 1\n", "a = 1\nb = 2\n"] {
        fs::write(
            f.paths.config.join("settings.toml"),
            format!("schema = 1\n\n[sample.box]\n{table}"),
        )
        .unwrap();
        let text = text_change(&f.plan(params(Some(&f.id), "sample.box", json!({ "a": 5 }), None)))
            .to_owned();
        assert!(
            text.contains("before: \"(not set here)\""),
            "{table:?}: {text}"
        );
    }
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
    // 세션이 아닌 연결은 `projectId: null` 이어도 「전역」 이 아니라 「세션 아님」 이다(리뷰 R4).
    let e = f
        .call_as(
            &ConnectionScope::Host,
            params(None, "sample.count", json!(5), None),
            None,
        )
        .unwrap_err();
    assert_eq!(reason(&e), Some("notAgentSession"), "{e:?}");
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

/// 미신뢰 프로젝트: 개인은 다른 설정 쓰기 툴처럼 승인을 지나 쓰고, 커밋되는 공유는 묻기 전에 거절한다(리뷰 R5 메인 판정).
#[test]
fn an_untrusted_project_takes_personal_but_not_shared() {
    let f = fixture(ConfigMode::Repository);
    f.registry.set_trust(&f.id, false).unwrap();
    let e = f
        .call(
            params(
                Some(&f.id),
                "sample.count",
                json!(5),
                Some(SettingsSetLayer::Shared),
            ),
            None,
        )
        .unwrap_err();
    assert_eq!(e.code, code::PERMISSION_DENIED, "{e:?}");
    assert_eq!(reason(&e), Some("untrusted"));
    assert!(!f.shared().exists());
    let p = params(Some(&f.id), "sample.count", json!(5), None);
    let plan = f.plan(p.clone());
    assert!(f.call(p, Some(&plan.hash)).unwrap().changed);
}

/// 공유 파일이 프로젝트 밖 파일을 가리키는 링크면, 또는 `.pitwall` 이 프로젝트 밖으로 풀리면 승인을 묻기 전에 거절하고 링크 너머를
/// 읽어 계획에 싣지도, 쓰지도 않는다(리뷰 F1 — 계획 단계의 `Target::check`).
#[cfg(unix)]
#[test]
fn links_out_of_the_project_are_refused_before_asking() {
    let f = fixture(ConfigMode::Repository);
    let outside = f._tmp.path().join("outside.toml");
    fs::write(&outside, "schema = 1\n").unwrap();
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    std::os::unix::fs::symlink(&outside, f.shared()).unwrap();
    let shared = params(
        Some(&f.id),
        "sample.count",
        json!(5),
        Some(SettingsSetLayer::Shared),
    );
    let e = f.call(shared, None).unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "묻기 전에 거절해야 한다: {e:?}");
    assert_eq!(read(&outside).unwrap(), "schema = 1\n");

    let g = fixture(ConfigMode::Repository);
    let elsewhere = g._tmp.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, g.root.join(".pitwall")).unwrap();
    for layer in [Some(SettingsSetLayer::Shared), None] {
        let e = g
            .call(params(Some(&g.id), "sample.count", json!(5), layer), None)
            .unwrap_err();
        assert_eq!(e.code, code::CONFLICT, "{layer:?}: {e:?}");
    }
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
}

/// git 이 추적하는 `project.local.toml` 은 개인 설정이 아니라 승인을 묻기 전에 거절한다(리뷰 F1).
#[cfg(unix)]
#[test]
fn a_tracked_personal_file_is_refused_before_asking() {
    use crate::config::tracked::tests::git;
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.personal(), "schema = 1\n").unwrap();
    git(&f.root, &["init", "-q"]);
    git(&f.root, &["add", "-f", ".pitwall/project.local.toml"]);
    let e = f
        .call(params(Some(&f.id), "sample.count", json!(5), None), None)
        .unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "묻기 전에 거절해야 한다: {e:?}");
    assert_eq!(read(&f.personal()).unwrap(), "schema = 1\n");
}

/// 쓰기 단계: 계획 뒤 공유 파일이 같은 내용의 밖 파일을 가리키는 링크로 바뀌면 쓰지 않는다(리뷰 F1 — 쓰기 전 준비와 쓰기의 링크
/// 규칙. 둘이 같은 것을 막는 겹친 가드다).
#[cfg(unix)]
#[test]
fn a_file_turned_into_a_link_after_the_plan_is_not_written() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.shared(), "schema = 1\n").unwrap();
    let p = params(
        Some(&f.id),
        "sample.count",
        json!(5),
        Some(SettingsSetLayer::Shared),
    );
    let planned = plan(&f.paths, &f.registry, &f.id, SettingsSetLayer::Shared, &p).unwrap();
    let outside = f._tmp.path().join("outside.toml");
    fs::write(&outside, "schema = 1\n").unwrap();
    fs::remove_file(f.shared()).unwrap();
    std::os::unix::fs::symlink(&outside, f.shared()).unwrap();
    let e = apply(&planned.target, planned.edit.as_ref().unwrap()).unwrap_err();
    assert_eq!(e.code, code::CONFLICT, "{e:?}");
    assert_eq!(read(&outside).unwrap(), "schema = 1\n");
}

/// 새 개인 파일을 만들면 `.pitwall/.gitignore` 를 고친다 — 그 부수효과가 계획에 보인다. 줄이 이미 있으면 보이지 않는다(리뷰 R2).
#[test]
fn the_plan_shows_the_gitignore_line_it_adds() {
    let f = fixture(ConfigMode::Repository);
    let p = params(Some(&f.id), "sample.count", json!(5), None);
    let also = |plan: &ToolPlan| {
        plan.changes.iter().any(|c| {
            matches!(c, PlanChange::Text { label, text } if label == "also" && text.contains("*.local.toml"))
        })
    };
    assert!(also(&f.plan(p.clone())));
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(f.root.join(".pitwall/.gitignore"), "*.local.toml\n").unwrap();
    assert!(!also(&f.plan(p)));
}

/// 깨진 TOML 은 파서의 글(문제 줄의 값) 대신 줄 · 열만 알린다(리뷰 R3).
#[test]
fn a_broken_file_is_reported_without_its_text() {
    let f = fixture(ConfigMode::Repository);
    fs::create_dir_all(f.root.join(".pitwall")).unwrap();
    fs::write(
        f.personal(),
        "schema = 1\n[sample]\ncount = canary-value-6b20fe\n",
    )
    .unwrap();
    let e = f
        .call(params(Some(&f.id), "sample.count", json!(5), None), None)
        .unwrap_err();
    let text = format!("{} {}", e.message, e.data.clone().unwrap_or_default());
    assert!(text.contains("line 3"), "{text}");
    assert!(
        !text.contains("canary") && !text.contains("6b20fe"),
        "값이 오류에 실렸다: {text}"
    );
}

/// RPC 로 쓰면 열린 프로젝트의 설정을 곧바로 다시 읽는다(리뷰 R1).
#[tokio::test]
async fn the_rpc_reloads_the_open_projects_settings() {
    use crate::Host as _;

    let tmp = tempfile::tempdir().unwrap();
    let base = normalize(tmp.path()).unwrap();
    let paths = AppPaths::under(&base.join("app"));
    let host = crate::LocalHost::builder("h").config(paths.clone()).build();
    let registry = host.registry().unwrap().clone();
    let root = base.join("work").join("alpha");
    fs::create_dir_all(&root).unwrap();
    let project = registry
        .create(NewProject {
            root: root.clone(),
            ..NewProject::default()
        })
        .unwrap();
    let source = project.config_source(&paths, &root).unwrap();
    let ctx = host
        .open_project_with_config(project.id.clone(), root, source)
        .unwrap();
    let mut conn = host
        .connect(pw_rpc::Caller {
            role: pw_rpc::Role::Owner,
            scope: ConnectionScope::Agent,
            window: None,
        })
        .await
        .unwrap();
    let mut call = async |id: i64, params: Value| -> Value {
        conn.sink.send(
            json!({"jsonrpc": "2.0", "id": id, "method": "config.tool.set", "params": params}),
        );
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), conn.source.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame["id"], json!(id), "{frame}");
        frame
    };
    let args = json!({"projectId": project.id, "key": "sample.count", "value": 7});
    let asked = call(1, args.clone()).await;
    let hash = asked["error"]["data"]["plan"]["hash"].clone();
    assert!(hash.is_string(), "{asked}");
    let mut approved = args;
    approved["pitwall/approval"] = json!({ "hash": hash });
    let done = call(2, approved).await;
    assert_eq!(done["result"]["changed"], json!(true), "{done}");
    assert_eq!(
        ctx.config()
            .unwrap()
            .snapshot()
            .get("project", "sample.count"),
        Some(&json!(7))
    );
}
