use serde_json::json;

use super::*;

// 시험용 키 — 이 시험 바이너리에만 링크된다(`set_tests` 도 쓴다).
crate::setting_keys! {
    SettingKey::new("sample.api_token", KeyKind::Text, "시험", "test")
        .scope(KeyScope::Both)
        .secret(),
    SettingKey::new("sample.machine", KeyKind::Text, "시험", "test").machine_local(),
    SettingKey::new(
        "sample.flag",
        KeyKind::Bool,
        "시험",
        "test",
    )
    .default_value(KeyDefault::Bool(false))
    .agent_writable(),
    SettingKey::new(
        "sample.count",
        KeyKind::Int { min: 1, max: 10 },
        "시험",
        "test",
    )
    .default_value(KeyDefault::Int(3))
    .scope(KeyScope::Both)
    .agent_writable(),
    SettingKey::new(
        "sample.mine",
        KeyKind::Text,
        "시험",
        "test",
    )
    .scope(KeyScope::Project)
    .layers(KeyLayers::Personal)
    .agent_writable(),
    SettingKey::new(
        "sample.*.on",
        KeyKind::Bool,
        "시험",
        "test",
    )
    .default_value(KeyDefault::Bool(true))
    .scope(KeyScope::Both)
    .agent_writable(),
    SettingKey::new(
        "sample.count.on",
        KeyKind::Int { min: 0, max: 1 },
        "시험",
        "test",
    )
    .scope(KeyScope::Both)
    .agent_writable(),
}

fn path(key: &str) -> Vec<String> {
    parse_key(key).unwrap()
}

fn find_key(key: &str) -> Option<&'static SettingKey> {
    let segments = path(key);
    find(&segments.iter().map(String::as_str).collect::<Vec<_>>())
}

#[test]
fn keys_parse_with_quoted_segments() {
    assert_eq!(path("db.grid_max_rows"), ["db", "grid_max_rows"]);
    assert_eq!(
        path(r#"mcp.tools."dev.pitwall.ext-kafka.*""#),
        ["mcp", "tools", "dev.pitwall.ext-kafka.*"]
    );
    assert_eq!(path(r#""a \"b\"".c"#), [r#"a "b""#, "c"]);
    for bad in [
        "", "a.", ".a", "a..b", "a b", r#"a."b"#, r#"a.""."#, r#""a"b"#,
    ] {
        assert_eq!(parse_key(bad), None, "{bad}");
    }
}

#[test]
fn a_star_matches_one_segment_and_an_exact_segment_wins() {
    assert_eq!(find_key("sample.rust.on").unwrap().key, "sample.*.on");
    assert_eq!(find_key("sample.count.on").unwrap().key, "sample.count.on");
    assert!(find_key("sample.rust.off").is_none());
    assert!(find_key("sample.a.b.on").is_none());
    assert!(find_key("nothing.here").is_none());
}

#[test]
fn values_are_checked_by_type() {
    let kind = |k: &str| find_key(k).unwrap().kind;
    assert_eq!(
        check_value(kind("sample.flag"), &json!(true))
            .unwrap()
            .as_bool(),
        Some(true)
    );
    assert!(matches!(
        check_value(kind("sample.flag"), &json!("true")),
        Err(KeyRefusal::Type { .. })
    ));
    assert_eq!(
        check_value(kind("sample.count"), &json!(10))
            .unwrap()
            .as_integer(),
        Some(10)
    );
    assert_eq!(
        check_value(kind("sample.count"), &json!(11)).unwrap_err(),
        KeyRefusal::Range { min: 1, max: 10 }
    );
    assert!(matches!(
        check_value(kind("sample.count"), &json!(2.5)),
        Err(KeyRefusal::Type { .. })
    ));
    let choice = KeyKind::Choice(&["a", "b"]);
    assert!(check_value(choice, &json!("a")).is_ok());
    assert!(matches!(
        check_value(choice, &json!("c")),
        Err(KeyRefusal::Choice { .. })
    ));
    let list = KeyKind::ChoiceList(&["read", "write"]);
    assert!(check_value(list, &json!(["read", "read"])).is_ok());
    assert!(matches!(
        check_value(list, &json!(["exec"])),
        Err(KeyRefusal::Choice { .. })
    ));
    assert!(matches!(
        check_value(KeyKind::TextList, &json!(["a", 1])),
        Err(KeyRefusal::Type { .. })
    ));
    assert_eq!(
        check_value(KeyKind::TextList, &json!(["zsh", "-l"]))
            .unwrap()
            .to_string()
            .trim(),
        r#"["zsh", "-l"]"#
    );
    assert!(check_value(KeyKind::TextMap, &json!({"A": "1"})).is_ok());
    assert!(matches!(
        check_value(KeyKind::TextMap, &json!({"A": 1})),
        Err(KeyRefusal::Type { .. })
    ));
    assert!(check_value(KeyKind::Table, &json!({"a": {"b": [1, "x"]}})).is_ok());
    assert!(matches!(
        check_value(KeyKind::Table, &json!({"a": null})),
        Err(KeyRefusal::Type { .. })
    ));
    assert!(matches!(
        check_value(KeyKind::Table, &json!([1])),
        Err(KeyRefusal::Type { .. })
    ));
}

#[test]
fn a_key_is_written_only_where_it_belongs() {
    let key = |k: &str| find_key(k).unwrap();
    assert_eq!(
        check_place(key("sample.flag"), ConfigScope::Shared),
        Err(KeyRefusal::Scope {
            allowed: KeyScope::Global
        })
    );
    assert!(check_place(key("sample.flag"), ConfigScope::Global).is_ok());
    assert_eq!(
        check_place(key("sample.mine"), ConfigScope::Global),
        Err(KeyRefusal::Scope {
            allowed: KeyScope::Project
        })
    );
    assert_eq!(
        check_place(key("sample.mine"), ConfigScope::Shared),
        Err(KeyRefusal::Layer)
    );
    assert!(check_place(key("sample.mine"), ConfigScope::Personal).is_ok());
    assert!(check_place(key("sample.count"), ConfigScope::Shared).is_ok());
}

/// 이 바이너리에 링크된 표(코어의 키 + 시험 키)에 겹친 키가 없고, 비밀이면 에이전트가 쓰지 못하고, 기본값이 자기 타입을 지난다.
#[test]
fn the_table_is_consistent() {
    assert_eq!(duplicates(), Vec::<&str>::new());
    for def in all() {
        assert!(!(def.secret && def.agent_writable), "{}", def.key);
        // 비밀은 동기화에 싣지 않는다(19-v1-plan V1-28 — 비밀은 키체인, 기기 사이로 나르지 않는다).
        if def.secret {
            assert_eq!(def.sync, KeySync::NotSynced, "{}", def.key);
        }
        if let Some(default) = def.default.to_json() {
            check_value(def.kind, &default)
                .unwrap_or_else(|e| panic!("{}: default {default}: {e:?}", def.key));
        }
        assert!(!def.ko.is_empty() && !def.en.is_empty(), "{}", def.key);
    }
    // 코어가 등록한 MCP 정책 키는 에이전트가 쓰지 못한다(05 「프로젝트」 의 `settings_set`).
    for key in [
        "mcp.auto_approve",
        "mcp.policy.approval_timeout_secs",
        "mcp.policy.production",
    ] {
        assert!(!find_key(key).unwrap().agent_writable, "{key}");
    }
}

/// 새 줄의 기본 칸과, 비밀 · 기기 고유 표시가 동기화를 끈다.
#[test]
fn a_new_row_takes_the_defaults_and_secret_rows_are_not_synced() {
    let row = SettingKey::new("a.b", KeyKind::Bool, "ko", "en");
    assert_eq!(row.default, KeyDefault::None);
    assert_eq!(row.scope, KeyScope::Global);
    assert_eq!(row.layers, KeyLayers::Any);
    assert!(!row.secret && !row.agent_writable);
    assert_eq!(row.sync, KeySync::Synced);
    let secret = row.agent_writable().secret();
    assert!(secret.secret && !secret.agent_writable);
    assert_eq!(secret.sync, KeySync::NotSynced);
    assert_eq!(row.machine_local().sync, KeySync::NotSynced);
    // 받을 때 검토: 동기화하는 줄만 바꾸고, 동기화 안 함(비밀 · 기기 고유)은 그대로 둔다 — 어느 순서로 달아도.
    assert_eq!(row.review_on_receive().sync, KeySync::SyncedWithReview);
    assert_eq!(row.secret().review_on_receive().sync, KeySync::NotSynced);
    assert_eq!(row.review_on_receive().secret().sync, KeySync::NotSynced);
    assert_eq!(
        row.machine_local().review_on_receive().sync,
        KeySync::NotSynced
    );
    let token = find_key("sample.api_token").unwrap();
    assert_eq!((token.secret, token.sync), (true, KeySync::NotSynced));
    assert_eq!(find_key("sample.machine").unwrap().sync, KeySync::NotSynced);
    assert_eq!(find_key("sample.flag").unwrap().sync, KeySync::Synced);
}
