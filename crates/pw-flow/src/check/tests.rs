use serde_json::json;

use super::*;
use crate::file::{parse, tests::REISSUE};

struct Project;

impl Known for Project {
    fn connection(&self, id: &str) -> Result<SqlDialect, String> {
        match id {
            "local-pg" => Ok(SqlDialect::Postgres),
            _ => Err(format!("there is no DB connection `{id}`")),
        }
    }
    fn query(&self, id: &str) -> Result<SavedQuery, String> {
        match id {
            "failed-invoices" => crate::query_file::parse(
                id,
                "-- @param month text\nselect id, customer_id from invoices where month = :month",
            ),
            "two" => crate::query_file::parse(id, "select 1; select 2"),
            _ => Err(format!("there is no saved query `{id}`")),
        }
    }
    fn run_config(&self, id: &str, _: Option<&str>) -> Result<(), String> {
        (id == "render")
            .then_some(())
            .ok_or_else(|| format!("there is no run configuration `{id}`"))
    }
    fn ssh_config(&self, id: &str, _: Option<&str>) -> Result<(), String> {
        (id == "disk")
            .then_some(())
            .ok_or_else(|| format!("there is no run configuration `{id}`"))
    }
    fn flow(&self, id: &str) -> Result<Flow, String> {
        let text = called(id).ok_or_else(|| format!("flow `{id}` does not exist"))?;
        parse(&text).map_err(|e| e.to_string())
    }
}

/// 확인 단계를 권하는 것은 뺀다 — 설계의 예에 늘 붙는다.
fn problems(text: &str) -> Vec<Problem> {
    let mut found = every_problem(text);
    found.retain(|p| p.code != ProblemCode::AdviseConfirm);
    found
}

fn every_problem(text: &str) -> Vec<Problem> {
    check(
        Some("me"),
        &parse(text).unwrap_or_else(|e| panic!("{e}\n{text}")),
        &Project,
    )
}

/// 예에서 한 곳을 바꾸면 막히고, 까닭에 `says` 가 있다.
fn refused(from: &str, to: &str, says: &str) {
    let text = REISSUE.replacen(from, to, 1);
    assert_ne!(text, REISSUE, "{from}");
    let found = problems(&text);
    assert!(
        found.iter().any(|p| p.blocks && p.message.contains(says)),
        "{to}: expected {says:?} in {found:#?}"
    );
}

#[test]
fn the_design_example_can_run_and_is_advised_to_ask_first() {
    let found = every_problem(REISSUE);
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!(!blocked(&found));
    assert_eq!(found[0].code, ProblemCode::AdviseConfirm);
    assert_eq!(found[0].step.as_deref(), Some("mark"));
    // 확인 단계를 사이에 두면 권할 것이 없다. 뒤에 있는 것은 치지 않는다.
    let confirm = "[[steps]]\nid = \"check\"\ntype = \"confirm\"\nmessage = \"ok?\"\n";
    let asked = REISSUE
        .replacen("needs = [\"render\"]", "needs = [\"check\"]", 1)
        .replacen(
            "[[steps]]\nid = \"mark\"",
            &format!("{confirm}needs = [\"render\"]\n\n[[steps]]\nid = \"mark\""),
            1,
        );
    assert_eq!(every_problem(&asked), []);
    let after = REISSUE.replacen(
        "[outputs]",
        &format!("{confirm}needs = [\"mark\"]\n\n[outputs]"),
        1,
    );
    assert_eq!(every_problem(&after).len(), 1);
}

/// 화면이 제 언어로 말할 문제에는 코드와 이름이 있다.
#[test]
fn problems_a_screen_translates_carry_a_code_and_names() {
    let one = |from: &str, to: &str| {
        let found = problems(&REISSUE.replacen(from, to, 1));
        found
            .into_iter()
            .find(|p| p.code != ProblemCode::Other)
            .map(|p| (p.code, p.names))
            .unwrap_or_else(|| panic!("{to}"))
    };
    let names = |n: &str| vec![n.to_owned()];
    use ProblemCode as C;
    assert_eq!(
        one("needs = [\"render\"]", "needs = []"),
        (C::NotBefore, names("render"))
    );
    assert_eq!(
        one("\"local-pg\"", "\"gone\""),
        (C::NoConnection, names("gone"))
    );
    assert_eq!(
        one("month = :month", "month = :moon"),
        (C::MissingParam, names("moon"))
    );
    assert_eq!(
        one("${inputs.month}", "${inputs.moon}"),
        (C::NoInput, names("moon"))
    );
    assert_eq!(
        one("program = \"uv\"", "program = \"\""),
        (C::NoProgram, vec![])
    );
    assert_eq!(
        one("where month = :month and status = 'failed'\"", "\"").0,
        C::UnusedParam
    );
    let sql = "select id, customer_id from invoices where month = :month and status = 'failed'";
    assert_eq!(one(sql, ""), (C::EmptySql, vec![]));
    assert_eq!(
        one(sql, "select :month; select 2"),
        (C::ManyStatements, names("2"))
    );
}

#[test]
fn a_value_never_goes_into_the_text_of_sql_a_program_or_a_folder() {
    refused(
        "month = :month",
        "month = '${inputs.month}'",
        "SQL cannot contain",
    );
    refused(
        "month = :month",
        "month = :month /* $${x} */",
        "SQL cannot contain",
    );
    refused(
        "program = \"uv\"",
        "program = \"${inputs.month}\"",
        "`program` cannot contain",
    );
    refused(
        "program = \"uv\"",
        "program = \"uv\"\ncwd = \"${inputs.month}\"",
        "`cwd` cannot contain",
    );
    refused(
        "connection = \"local-pg\"",
        "connection = \"${inputs.month}\"",
        "`connection` cannot contain",
    );
    refused(
        "program = \"uv\"\nargs = [\"run\", \"scripts/render_invoices.py\", \"--month\", \"${inputs.month}\"]",
        "run = \"${inputs.month}\"",
        "`run` and `profile` cannot contain",
    );
}

/// SQL 의 자리를 막는 곳은 둘이다: 초안의 검사(연결을 몰라도)와, 실행이 문장을 만드는 `step_sql`. 하나가 빠져도 다른 하나가 가리지 않게 따로 본다.
#[test]
fn both_places_that_read_sql_refuse_a_value_in_its_text() {
    let text = REISSUE
        .replacen("month = :month", "month = '${inputs.month}'", 1)
        .replacen("\"local-pg\"", "\"not-here\"", 1);
    let found = problems(&text);
    assert!(
        found
            .iter()
            .any(|p| p.message.contains("SQL cannot contain")),
        "{found:#?}"
    );

    let flow = parse(&text).unwrap();
    let StepKind::Query(query) = &flow.steps[0].kind else {
        panic!("the first step is a query");
    };
    let refused = step_sql(query, SqlDialect::Postgres, &Project).unwrap_err();
    assert!(refused.contains("SQL cannot contain"), "{refused}");
}

#[test]
fn a_folder_stays_inside_the_project() {
    for cwd in ["/tmp", "../other", "a/../../b"] {
        refused(
            "program = \"uv\"",
            &format!("program = \"uv\"\ncwd = \"{cwd}\""),
            "inside the project",
        );
    }
}

#[test]
fn a_reference_points_at_something_that_exists_and_runs_before() {
    refused(
        "${inputs.month}\" }",
        "${inputs.year}\" }",
        "no input `year`",
    );
    refused(
        "stdin = \"${steps.failed.rows}\"",
        "stdin = \"${steps.gone.rows}\"",
        "no step `gone`",
    );
    refused(
        "stdin = \"${steps.failed.rows}\"",
        "stdin = \"${steps.mark.rows}\"",
        "add it to `needs`",
    );
    refused(
        "stdin = \"${steps.failed.rows}\"",
        "stdin = \"${steps.failed.json}\"",
        "gives `rows`",
    );
    refused(
        "stdin = \"${steps.failed.rows}\"",
        "stdin = \"${item.id}\"",
        "only in `params`",
    );
    refused(
        "output = \"json\"",
        "output = \"text\"",
        "set `output = \"json\"`",
    );
}

#[test]
fn an_earlier_step_can_be_reached_through_others() {
    let text = REISSUE.replace(
        "path = \"${item.path}\"",
        "path = \"${steps.failed.row_count}\"",
    );
    assert_eq!(problems(&text), []);
}

#[test]
fn circles_twins_and_missing_steps_are_found() {
    refused(
        "id = \"failed\"\ntype = \"query\"",
        "id = \"failed\"\ntype = \"query\"\nneeds = [\"mark\"]",
        "circle",
    );
    refused("needs = [\"failed\"]", "needs = [\"render\"]", "circle");
    refused(
        "needs = [\"failed\"]",
        "needs = [\"gone\"]",
        "no step `gone`",
    );
    refused("id = \"render\"", "id = \"failed\"", "two steps");
}

#[test]
fn the_names_in_the_sql_and_the_params_match_exactly() {
    refused(
        "params = { month = \"${inputs.month}\" }",
        "params = {}",
        "uses `:month`",
    );
    refused("where id = :id", "where id = 1", "does not use `:id`");
    refused(
        "status = 'failed'\"",
        "status = $1\"",
        "mixes named parameters",
    );
    refused(
        "status = 'failed'\"",
        "status = 'failed'; drop table invoices\"",
        "one statement",
    );
}

#[test]
fn what_the_step_uses_must_exist() {
    refused(
        "connection = \"local-pg\"",
        "connection = \"prod\"",
        "no DB connection `prod`",
    );
    let saved = |id: &str| {
        REISSUE.replace("sql = \"select id, customer_id from invoices where month = :month and status = 'failed'\"", &format!("query = \"{id}\""))
    };
    assert_eq!(problems(&saved("failed-invoices")), []);
    assert!(blocked(&problems(&saved("gone"))));
    assert!(blocked(&problems(&saved("two"))));
}

#[test]
fn only_reads_are_tried_again_without_a_word_from_the_person() {
    refused(
        "expect_rows = 1",
        "expect_rows = 1\nretry = 1",
        "idempotent = true",
    );
    refused(
        "timeout = \"5m\"",
        "timeout = \"5m\"\nretry = 1",
        "idempotent = true",
    );
    let ok = REISSUE
        .replace("timeout = \"5m\"", "retry = 1\nidempotent = true")
        .replace(
            "params = { month = \"${inputs.month}\" }",
            "params = { month = \"${inputs.month}\" }\nretry = 2",
        );
    assert_eq!(problems(&ok), []);
}

#[test]
fn secrets_are_not_written_into_the_file() {
    refused(
        "program = \"uv\"",
        "program = \"uv\"\nenv = { API_TOKEN = \"x\" }",
        "looks like a secret",
    );
    refused(
        "[inputs.month]",
        "[inputs.db_password]\ntype = \"string\"\n[inputs.month]",
        "looks like a secret",
    );
}

#[test]
fn a_write_before_the_end_is_advice_not_a_refusal() {
    let text = REISSUE.replace(
        "[outputs]",
        "[[steps]]\nid = \"after\"\ntype = \"command\"\nneeds = [\"mark\"]\nprogram = \"true\"\n[outputs]",
    );
    let found = problems(&text);
    assert!(
        !blocked(&found) && found.len() == 1 && found[0].step.as_deref() == Some("mark"),
        "{found:?}"
    );
}

#[test]
fn inputs_are_checked_whole() {
    let flow = parse(REISSUE).unwrap();
    let values = |v: Value| input_values(&flow.inputs, v.as_object().unwrap());
    assert_eq!(
        values(json!({"month": "2026-11"})).unwrap()["month"],
        json!("2026-11")
    );
    for bad in [
        json!({}),
        json!({"month": null}),
        json!({"month": 202611}),
        json!({"month": "2026-11'; drop"}),
        json!({"month": "2026-11\n"}),
        json!({"month": "2026-11", "x": 1}),
    ] {
        assert!(values(bad.clone()).is_err(), "{bad}");
    }
    // `pattern` 에 `^` · `$` 를 적지 않아도 일부만 맞는 값은 지나지 못한다.
    let loose = parse(&REISSUE.replace(r"'^\d{4}-\d{2}$'", r"'\d{4}|x'")).unwrap();
    let given = json!({"month": "--2026"});
    assert!(input_values(&loose.inputs, given.as_object().unwrap()).is_err());
}

#[test]
fn steps_run_in_file_order_once_what_they_need_is_done() {
    let flow = parse(REISSUE).unwrap();
    assert_eq!(run_order(&flow), Some(vec![0, 1, 2]));
    let mut turned = flow;
    turned.steps.reverse();
    assert_eq!(run_order(&turned), Some(vec![2, 1, 0]));
}

/// 부를 수 있는 흐름들.
fn called(id: &str) -> Option<String> {
    let calls = |to: &str| format!("[[steps]]\nid = \"c\"\ntype = \"flow\"\nflow = \"{to}\"\n");
    let steps = match id {
        "invoices" => return Some(REISSUE.to_owned()),
        "back" => calls("me"),
        "self" => calls("self"),
        "deep1" => calls("deep2"),
        "deep2" => calls("deep3"),
        "deep3" => calls("deep4"),
        "deep4" => "[[steps]]\nid = \"q\"\ntype = \"query\"\nconnection = \"local-pg\"\nsql = \"select 1\"\n".to_owned(),
        "broken" => "[[steps]]\nid = \"q\"\ntype = \"query\"\nconnection = \"gone\"\nsql = \"select 1\"\n".to_owned(),
        "wide" => (0..60)
            .map(|i| format!("[[steps]]\nid = \"w{i}\"\ntype = \"command\"\nprogram = \"true\"\n"))
            .collect(),
        _ => return None,
    };
    Some(format!("schema = 1\nname = \"{id}\"\n{steps}"))
}

fn steps(text: &str) -> Vec<Problem> {
    every_problem(&format!("schema = 1\nname = \"me\"\n{text}"))
}

/// 막는 첫 문제의 갈래.
fn blocks(text: &str) -> Option<ProblemCode> {
    steps(text).into_iter().find(|p| p.blocks).map(|p| p.code)
}

fn calling(flow: &str, more: &str) -> String {
    format!("[[steps]]\nid = \"call\"\ntype = \"flow\"\nflow = \"{flow}\"\n{more}")
}

#[test]
fn a_flow_that_would_call_itself_is_refused_however_far_the_circle_goes() {
    use ProblemCode as C;
    assert_eq!(blocks(&calling("me", "")), Some(C::FlowCircle));
    assert_eq!(blocks(&calling("back", "")), Some(C::FlowCircle));
    assert_eq!(blocks(&calling("self", "")), Some(C::FlowCircle));
    // 세 겹까지다.
    assert_eq!(blocks(&calling("deep2", "")), None);
    assert_eq!(blocks(&calling("deep1", "")), Some(C::FlowTooDeep));
    assert_eq!(blocks(&calling("gone", "")), Some(C::NoFlow));
    assert_eq!(blocks(&calling("broken", "")), Some(C::FlowProblem));
    assert_eq!(blocks(&calling("${inputs.x}", "")), Some(C::Other));
    let wide = |n: usize| -> String {
        (0..n)
            .map(|i| calling("wide", "").replace("\"call\"", &format!("\"c{i}\"")))
            .collect()
    };
    assert_eq!(blocks(&wide(3)), None);
    assert_eq!(blocks(&wide(4)), Some(C::FlowTooLarge));
}

#[test]
fn the_inputs_and_outputs_of_a_called_flow_are_checked() {
    use ProblemCode as C;
    let call = |inputs: &str| calling("invoices", inputs);
    assert_eq!(blocks(&call("inputs = { month = \"2026-11\" }\n")), None);
    assert_eq!(blocks(&call("")), Some(C::MissingInput));
    assert_eq!(
        blocks(&call("inputs = { month = \"November\" }\n")),
        Some(C::Other)
    );
    assert_eq!(
        blocks(&call("inputs = { month = \"2026-11\", moon = 1 }\n")),
        Some(C::NoInput)
    );
    let ok = call("inputs = { month = \"2026-11\" }\n");
    assert_eq!(blocks(&format!("{ok}timeout = \"5m\"\n")), Some(C::Other));
    let reads = |what: &str| format!("{ok}[outputs]\nn = \"${{steps.call.{what}}}\"\n");
    assert_eq!(blocks(&reads("outputs.updated")), None);
    assert_eq!(blocks(&reads("outputs.nope")), Some(C::Other));
    assert_eq!(blocks(&reads("rows")), Some(C::Other));
}

/// 앞 결과가 안쪽 흐름의 쓰기로 가면 바깥에서도 권한다.
#[test]
fn a_write_inside_a_called_flow_gets_the_same_advice() {
    let advice = |more: &str| -> Vec<ProblemCode> {
        let read = "[[steps]]\nid = \"m\"\ntype = \"query\"\nconnection = \"local-pg\"\nsql = \"select 1 as m\"\n";
        let text = format!(
            "{read}{}needs = [\"m\"]\ninputs = {{ month = \"${{steps.m.rows.0.m}}\" }}\n{more}",
            calling("invoices", "")
        );
        steps(&text).into_iter().map(|p| p.code).collect()
    };
    assert_eq!(advice(""), [ProblemCode::AdviseConfirm]);
    let after =
        "[[steps]]\nid = \"z\"\ntype = \"command\"\nprogram = \"true\"\nneeds = [\"call\"]\n";
    assert!(advice(after).contains(&ProblemCode::AdviseWriteLast));
}

#[test]
fn an_ssh_step_takes_values_only_as_arguments_and_environment() {
    use ProblemCode as C;
    let ssh = |host: &str, script: &str, more: &str| {
        format!(
            "[inputs.dir]\ntype = \"string\"\n[[steps]]\nid = \"s\"\ntype = \"ssh\"\nhost = \"{host}\"\nscript = '{script}'\n{more}"
        )
    };
    let fine = ssh(
        "box",
        "df \"$1\"",
        "args = [\"${inputs.dir}\"]\ntimeout = \"1h\"\n",
    );
    assert_eq!(steps(&fine), []);
    assert_eq!(
        blocks(&ssh("box", "df ${inputs.dir}", "")),
        Some(C::ValueInScript)
    );
    for bad in [
        ssh("-oProxyCommand=x", "df", ""),
        ssh("${inputs.dir}", "df", ""),
        ssh("box", " ", ""),
        ssh("box", "df", "timeout = \"2h\"\n"),
        ssh("box", "df", "retry = 1\n"),
    ] {
        assert_eq!(blocks(&bad), Some(C::Other), "{bad}");
    }
    assert_eq!(
        blocks(&ssh("box", "df", "env = { API_TOKEN = \"x\" }\n")),
        Some(C::SecretName)
    );
    // 저장한 구성은 종류를 본다.
    let saved = |id: &str| format!("[[steps]]\nid = \"s\"\ntype = \"ssh\"\nrun = \"{id}\"\n");
    assert_eq!(blocks(&saved("disk")), None);
    assert_eq!(blocks(&saved("render")), Some(C::Other));
}
