use serde_json::json;

use super::*;

/// 확정한 설계의 예(25-flow-plan.md 「파일」).
pub(crate) const REISSUE: &str = include_str!("../example-reissue.toml");

fn why(text: &str) -> String {
    parse(text).unwrap_err().to_string()
}

fn one(step: &str) -> String {
    format!("schema = 1\nname = \"n\"\n[[steps]]\nid = \"a\"\n{step}\n")
}

#[test]
fn the_design_example_is_read() {
    let flow = parse(REISSUE).unwrap();
    assert_eq!(flow.name, "실패한 청구서 다시 만들기");
    assert_eq!(
        flow.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        ["failed", "render", "mark"]
    );
    let StepKind::Query(first) = &flow.steps[0].kind else {
        panic!()
    };
    assert!(!first.write, "a query without `access` only reads");
    let StepKind::Query(last) = &flow.steps[2].kind else {
        panic!()
    };
    assert!(last.write && last.batch.is_some());
    assert_eq!(last.expect_rows, Some(1));
    assert_eq!(flow.steps[1].timeout, Some(Duration::from_secs(300)));
}

#[test]
fn a_newer_schema_is_told_apart_from_a_broken_file() {
    let newer = REISSUE.replace("schema = 1", "schema = 2\nfuture = true");
    assert_eq!(parse(&newer), Err(FileError::Newer { schema: 2 }));
    for bad in [
        "name = \"x\"",
        "schema = 0\nname = \"x\"",
        "schema = \"1\"\nname = \"x\"",
        "schema = [",
    ] {
        assert!(matches!(parse(bad), Err(FileError::Invalid(_))), "{bad}");
    }
}

/// 까닭은 목록에 한 줄로 보인다.
#[test]
fn what_is_wrong_with_a_file_is_one_line_with_its_place() {
    for (text, says) in [
        (
            "schema = 1\nname = \"x\"\nforeach = 1\n",
            "line 3: unknown field `foreach`",
        ),
        ("schema = 1\nname = 3\n", "line 2: "),
        ("schema = 1\nname = \"x\"\n[[steps]\n", "line 3: "),
    ] {
        let why = parse(text).unwrap_err().to_string();
        assert!(why.starts_with(says), "{why}");
        assert_eq!(why.lines().count(), 1, "{why}");
    }
}

#[test]
fn unknown_fields_make_the_flow_unusable_wherever_they_are() {
    for (from, to) in [
        ("name = \"실패", "colour = \"red\"\nname = \"실패"),
        ("label = ", "hint = \"x\"\nlabel = "),
        ("expect_rows = 1", "expect_rows = 1\nexpectRows = 1"),
        ("op = \">\", than = 0", "op = \">\", than = 0, else = 1"),
        ("[outputs]", "[schedule]\nat = \"9:00\"\n[outputs]"),
    ] {
        let text = REISSUE.replacen(from, to, 1);
        assert_ne!(text, REISSUE);
        assert!(why(&text).contains("unknown field"), "{to}: {}", why(&text));
    }
}

#[test]
fn a_field_of_another_step_type_is_refused() {
    assert!(
        why(&one(
            "type = \"query\"\nconnection = \"c\"\nsql = \"select 1\"\nprogram = \"rm\""
        ))
        .contains("no `program`")
    );
    assert!(
        why(&one(
            "type = \"command\"\nprogram = \"ls\"\nsql = \"select 1\""
        ))
        .contains("no `sql`")
    );
    assert!(why(&one("type = \"confirm\"\nmessage = \"m\"\nstdin = \"x\"")).contains("no `stdin`"));
    for kind in ["ssh", "flow", "loop", ""] {
        assert!(
            why(&one(&format!("type = \"{kind}\""))).contains("it must be"),
            "{kind}"
        );
    }
}

#[test]
fn a_step_says_exactly_one_thing_to_do() {
    for bad in [
        "type = \"query\"\nconnection = \"c\"",
        "type = \"query\"\nconnection = \"c\"\nsql = \"select 1\"\nquery = \"q\"",
        "type = \"query\"\nsql = \"select 1\"",
        "type = \"query\"\nconnection = \"c\"\nsql = \"select 1\"\naccess = \"rw\"",
        "type = \"query\"\nconnection = \"c\"\nsql = \"select 1\"\nparams = { a = [1] }",
        "type = \"command\"",
        "type = \"command\"\nprogram = \"ls\"\nrun = \"dev\"",
        "type = \"command\"\nrun = \"dev\"\nargs = [\"x\"]",
        "type = \"command\"\nprogram = \"ls\"\nprofile = \"p\"",
        "type = \"command\"\nprogram = \"ls\"\noutput = \"yaml\"",
        "type = \"command\"\nprogram = \"ls\"\ntimeout = \"0s\"",
        "type = \"command\"\nprogram = \"ls\"\ntimeout = \"25h\"",
        "type = \"command\"\nprogram = \"ls\"\ntimeout = \"5\"",
        "type = \"command\"\nprogram = \"ls\"\nretry = 6",
        "type = \"confirm\"",
        "type = \"command\"\nprogram = \"ls\"\nargs = [\"${nope}\"]",
    ] {
        assert!(parse(&one(bad)).is_err(), "{bad}");
    }
}

#[test]
fn names_that_would_not_fit_in_a_reference_are_refused() {
    for id in ["", "1a", "a.b", "a b", "가", "-a"] {
        let text = REISSUE.replace("id = \"failed\"", &format!("id = \"{id}\""));
        assert!(parse(&text).is_err(), "{id}");
    }
    assert!(parse(&REISSUE.replace("[inputs.month]", "[inputs.\"대상 달\"]")).is_err());
}

#[test]
fn a_condition_compares_numbers_as_numbers() {
    let when = |op, than| When {
        value: Template::default(),
        op,
        than,
    };
    assert!(when(Op::Gt, json!(9)).holds(&json!(10)).unwrap());
    // DB 의 큰 정수와 소수는 글자로 온다.
    assert!(
        when(Op::Gt, json!(9))
            .holds(&json!("9007199254740993"))
            .unwrap()
    );
    assert!(when(Op::Eq, json!(1)).holds(&json!(1.0)).unwrap());
    assert!(when(Op::Ne, json!("a")).holds(&json!("b")).unwrap());
    assert!(!when(Op::Eq, json!("1")).holds(&json!(true)).unwrap());
    assert!(when(Op::Eq, json!(true)).holds(&json!(true)).unwrap());
    assert!(when(Op::Lt, json!("a")).holds(&json!("b")).is_err());
    assert!(when(Op::Gt, json!(0)).holds(&json!(null)).is_err());
}
