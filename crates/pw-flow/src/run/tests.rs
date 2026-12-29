use super::*;
use crate::file::{parse, tests::REISSUE};

type Commands = Box<dyn FnMut(&CommandCall) -> Result<CommandDone, StepFailure> + Send>;
type Queries = Box<dyn FnMut(usize, &QueryCall) -> Result<QueryDone, StepFailure> + Send>;

/// 부른 것을 적는 가짜 기계.
struct Fake {
    log: Vec<String>,
    queries: Queries,
    commands: Commands,
    confirms: Vec<Vec<(String, Value)>>,
    calls: Vec<FlowCall>,
    answer: Result<(), StepFailure>,
    /// 이만큼 본 뒤에 바뀐다.
    changes_after: Option<usize>,
    looked: usize,
    last: BTreeMap<String, StepReport>,
}

fn said(text: &str) -> Result<CommandDone, StepFailure> {
    Ok(CommandDone {
        exit_code: 0,
        stdout: text.into(),
    })
}

impl Default for Fake {
    fn default() -> Self {
        Self {
            log: Vec::new(),
            queries: Box::new(|_, call| Ok(QueryDone::Changed(call.items.len() as u64))),
            commands: Box::new(|_| said("")),
            confirms: Vec::new(),
            calls: Vec::new(),
            answer: Ok(()),
            changes_after: None,
            looked: 0,
            last: BTreeMap::new(),
        }
    }
}

impl Machinery for Fake {
    async fn unchanged(&mut self) -> Result<(), String> {
        self.looked += 1;
        match self.changes_after {
            Some(n) if self.looked > n => Err("the flow file changed".to_owned()),
            _ => Ok(()),
        }
    }
    async fn query(
        &mut self,
        step: usize,
        call: QueryCall,
        _: Option<Duration>,
    ) -> Result<QueryDone, StepFailure> {
        self.log.push(format!(
            "query {step} {}",
            Value::from_iter(call.items.clone())
        ));
        (self.queries)(step, &call)
    }
    async fn command(
        &mut self,
        step: usize,
        call: CommandCall,
        _: Option<Duration>,
    ) -> Result<CommandDone, StepFailure> {
        self.log.push(format!("command {step} {:?}", call.args));
        (self.commands)(&call)
    }
    async fn ssh(
        &mut self,
        step: usize,
        call: CommandCall,
        _: Option<Duration>,
    ) -> Result<CommandDone, StepFailure> {
        self.log.push(format!("ssh {step} {:?}", call.args));
        (self.commands)(&call)
    }
    fn flow(
        &mut self,
        step: usize,
        call: FlowCall,
    ) -> BoxFuture<'_, Result<Map<String, Value>, StepFailure>> {
        self.log.push(format!(
            "flow {step} {}",
            Value::Object(call.inputs.clone())
        ));
        self.calls.push(call);
        Box::pin(async { Ok(Map::from_iter([("n".to_owned(), json!(7))])) })
    }
    async fn confirm(
        &mut self,
        step: usize,
        shown: Vec<(String, Value)>,
        _: Option<Duration>,
    ) -> Result<(), StepFailure> {
        self.log.push(format!("confirm {step}"));
        self.confirms.push(shown);
        self.answer.clone()
    }
    fn result(&mut self, _: usize, _: &Value) {}
    fn report(&mut self, report: &StepReport) {
        self.last.insert(report.id.clone(), report.clone());
    }
}

impl Fake {
    fn state(&self, id: &str) -> StepState {
        self.last[id].state
    }
}

async fn go(text: &str, inputs: Value, fake: &mut Fake) -> FlowEnd {
    let flow = parse(text).unwrap_or_else(|e| panic!("{e}\n{text}"));
    let inputs = inputs.as_object().unwrap().clone();
    with(&flow, &inputs, fake, &CancellationToken::new()).await
}

async fn with(
    flow: &Flow,
    inputs: &Map<String, Value>,
    fake: &mut Fake,
    cancel: &CancellationToken,
) -> FlowEnd {
    let given = Given {
        inputs,
        unseen: &BTreeSet::new(),
        done: &Done::new(),
    };
    run(flow, given, fake, cancel).await
}

fn message(end: &FlowEnd) -> &str {
    match end {
        FlowEnd::Failed { message, .. } => message,
        other => panic!("expected a failure, got {other:?}"),
    }
}

fn flow(steps: &str) -> String {
    format!("schema = 1\nname = \"t\"\n{steps}")
}

const NASTY: &str = "'; drop table invoices; --\n\"가\" ${inputs.month} $(id)";

fn failed_rows(n: usize) -> Queries {
    Box::new(move |step, call| {
        Ok(if step == 0 {
            QueryDone::Rows {
                rows: vec![json!({ "id": 17, "customer_id": "c1" }); n],
                user: Some("app_ro".to_owned()),
            }
        } else {
            QueryDone::Changed(call.items.len() as u64)
        })
    })
}

#[tokio::test]
async fn the_design_example_hands_each_result_to_the_next_step() {
    let mut fake = Fake {
        queries: failed_rows(2),
        commands: Box::new(|call| {
            assert_eq!(call.args.last().unwrap(), "2026-11");
            assert!(
                call.stdin
                    .as_ref()
                    .unwrap()
                    .contains("\"customer_id\":\"c1\"")
            );
            assert!(call.from_steps);
            said(
                &json!({ "files": [{ "id": 17, "path": NASTY }, { "id": 18, "path": "b" }] })
                    .to_string(),
            )
        }),
        ..Fake::default()
    };
    let end = go(REISSUE, json!({ "month": "2026-11" }), &mut fake).await;
    let FlowEnd::Done { outputs } = end else {
        panic!("{end:?}");
    };
    assert_eq!(outputs["updated"], 2);
    // 값은 글자 그대로 매개변수로 간다 — 안의 `${…}` 도 다시 풀지 않는다.
    assert!(
        fake.log[2].contains(&json!({ "id": 17, "path": NASTY }).to_string()),
        "{}",
        fake.log[2]
    );
    assert_eq!(fake.last["failed"].row_count, Some(2));
    assert_eq!(fake.last["failed"].db_user.as_deref(), Some("app_ro"));
    assert_eq!(fake.last["mark"].affected_rows, Some(2));
}

#[tokio::test]
async fn a_skipped_step_skips_what_needs_it() {
    let mut fake = Fake {
        queries: failed_rows(0),
        ..Fake::default()
    };
    let end = go(REISSUE, json!({ "month": "2026-11" }), &mut fake).await;
    assert_eq!(
        end,
        FlowEnd::Done {
            outputs: Map::new()
        }
    );
    assert_eq!(fake.log.len(), 1, "{:?}", fake.log);
    assert_eq!(fake.state("render"), StepState::Skipped);
    assert_eq!(fake.state("mark"), StepState::Skipped);
}

#[tokio::test]
async fn nothing_runs_after_a_failure() {
    let mut fake = Fake {
        queries: failed_rows(1),
        commands: Box::new(|_| {
            Ok(CommandDone {
                exit_code: 2,
                stdout: b"secret output".to_vec(),
            })
        }),
        ..Fake::default()
    };
    let end = go(REISSUE, json!({ "month": "2026-11" }), &mut fake).await;
    assert_eq!(message(&end), "the command ended with exit code 2");
    assert_eq!(fake.last["render"].exit_code, Some(2));
    assert_eq!(fake.last["render"].reason, Some(StepReason::Exited));
    assert_eq!(fake.log.len(), 2);
    assert!(!fake.last.contains_key("mark"));
}

#[tokio::test]
async fn a_change_while_it_runs_stops_it_before_the_next_step() {
    let mut fake = Fake {
        queries: failed_rows(1),
        changes_after: Some(1),
        ..Fake::default()
    };
    let end = go(REISSUE, json!({ "month": "2026-11" }), &mut fake).await;
    assert_eq!(message(&end), "the flow file changed");
    assert_eq!(fake.log.len(), 1, "{:?}", fake.log);
}

#[tokio::test(start_paused = true)]
async fn only_steps_that_are_safe_to_repeat_are_tried_again() {
    let query = |more: &str| {
        flow(&format!(
            "[[steps]]\nid = \"q\"\ntype = \"query\"\nconnection = \"local-pg\"\nsql = \"select 1\"\nretry = 2\n{more}"
        ))
    };
    let flaky = |fails: u32| -> Queries {
        let mut left = fails;
        Box::new(move |_, _| {
            if left == 0 {
                return Ok(QueryDone::Changed(1));
            }
            left -= 1;
            Err(StepFailure::failed("connection reset"))
        })
    };
    // (칸, 실패 횟수, 되는가, 돈 횟수)
    for (more, fails, works, ran) in [
        ("", 2, true, 3),
        ("", 3, false, 3),
        ("access = \"write\"\n", 1, false, 1),
        ("access = \"write\"\nidempotent = true\n", 1, true, 2),
    ] {
        let mut fake = Fake {
            queries: flaky(fails),
            ..Fake::default()
        };
        let end = go(&query(more), json!({}), &mut fake).await;
        assert_eq!(matches!(end, FlowEnd::Done { .. }), works, "{more:?}");
        assert_eq!(fake.log.len(), ran, "{more:?}");
        assert_eq!(fake.last["q"].tries as usize, ran, "{more:?}");
    }
    // 끝을 모르는 커밋은 다시 하지 않는다.
    let mut fake = Fake {
        queries: Box::new(|_, _| Err(StepFailure::Final("outcome unknown".to_owned()))),
        ..Fake::default()
    };
    go(
        &query("access = \"write\"\nidempotent = true\n"),
        json!({}),
        &mut fake,
    )
    .await;
    assert_eq!(fake.log.len(), 1);
}

#[tokio::test]
async fn a_value_that_looks_like_an_option_stops_the_command() {
    let command = |more: &str| {
        flow(&format!(
            "[inputs.name]\ntype = \"string\"\n[[steps]]\nid = \"c\"\ntype = \"command\"\nprogram = \"rm\"\nargs = [\"--\", \"${{inputs.name}}\", \"--name=${{inputs.name}}\"]\n{more}"
        ))
    };
    let mut fake = Fake::default();
    let end = go(&command(""), json!({ "name": "-rf" }), &mut fake).await;
    assert!(message(&end).contains("starts with `-`"), "{end:?}");
    assert!(fake.log.is_empty(), "{:?}", fake.log);
    // 파일에 적은 `--name=` 은 사람이 적은 옵션이다.
    go(&command(""), json!({ "name": "a b" }), &mut fake).await;
    go(
        &command("allow_leading_dash = true\n"),
        json!({ "name": "-rf" }),
        &mut fake,
    )
    .await;
    assert_eq!(
        fake.log,
        [
            r#"command 0 ["--", "a b", "--name=a b"]"#,
            r#"command 0 ["--", "-rf", "--name=-rf"]"#
        ]
    );
}

#[tokio::test]
async fn output_that_is_not_what_the_step_promised_fails_without_quoting_it() {
    let text =
        flow("[[steps]]\nid = \"c\"\ntype = \"command\"\nprogram = \"x\"\noutput = \"json\"\n");
    let many = Value::from(vec![1; MAX_ROWS + 1]).to_string();
    for (out, says) in [
        ("password=hunter2", "not JSON"),
        (many.as_str(), "more than 10000"),
    ] {
        let out = out.to_owned();
        let mut fake = Fake {
            commands: Box::new(move |_| said(&out)),
            ..Fake::default()
        };
        let end = go(&text, json!({}), &mut fake).await;
        assert!(message(&end).contains(says), "{end:?}");
        assert!(!message(&end).contains("hunter2"), "{end:?}");
    }
}

#[tokio::test]
async fn a_batch_over_the_limit_or_empty_sends_nothing() {
    let rows = |n: usize| {
        format!(
            "[[steps]]\nid = \"w\"\ntype = \"query\"\nconnection = \"local-pg\"\naccess = \"write\"\nneeds = [\"c\"]\nsql = \"delete from t where id = :id\"\nbatch = \"${{steps.c.json}}\"\nparams = {{ id = \"${{item}}\" }}\n# {n}\n"
        )
    };
    for (n, ok) in [(0, true), (MAX_ROWS, true), (MAX_ROWS + 1, false)] {
        let text = flow(&format!(
            "[[steps]]\nid = \"c\"\ntype = \"command\"\nprogram = \"x\"\noutput = \"json\"\n{}",
            rows(n)
        ));
        // 목록의 한도는 명령의 출력에도 있다 — 객체로 감싸 `batch` 의 한도를 본다.
        let text = text.replace("steps.c.json}", "steps.c.json.ids}");
        let mut fake = Fake {
            commands: Box::new(move |_| said(&json!({ "ids": vec![1; n] }).to_string())),
            ..Fake::default()
        };
        let end = go(&text, json!({}), &mut fake).await;
        assert_eq!(matches!(end, FlowEnd::Done { .. }), ok, "{n}");
        let sent = fake.log.iter().filter(|l| l.starts_with("query")).count();
        assert_eq!(sent, usize::from(n == MAX_ROWS), "{n}");
    }
}

#[tokio::test]
async fn a_refused_confirmation_stops_the_flow_and_shows_what_was_written() {
    let text = flow(
        "[inputs.month]\ntype = \"string\"\n[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nmessage = \"Go on?\"\nshow = [\"${inputs.month}\"]\n[[steps]]\nid = \"c\"\ntype = \"command\"\nprogram = \"x\"\nneeds = [\"ok\"]\n",
    );
    let mut fake = Fake {
        answer: Err(StepFailure::Refused("refused".to_owned())),
        ..Fake::default()
    };
    let end = go(&text, json!({ "month": NASTY }), &mut fake).await;
    assert_eq!(message(&end), "refused");
    assert_eq!(fake.log, ["confirm 0"]);
    assert_eq!(
        fake.confirms,
        [[("${inputs.month}".to_owned(), Value::from(NASTY))]]
    );
}

#[tokio::test]
async fn stopping_ends_it_between_steps_and_while_it_waits_to_try_again() {
    let flow_ = parse(REISSUE).unwrap();
    let inputs = json!({ "month": "2026-11" }).as_object().unwrap().clone();
    let cancel = CancellationToken::new();
    let mut fake = Fake {
        queries: {
            let cancel = cancel.clone();
            Box::new(move |step, call| {
                cancel.cancel();
                failed_rows(1)(step, call)
            })
        },
        ..Fake::default()
    };
    assert_eq!(
        with(&flow_, &inputs, &mut fake, &cancel).await,
        FlowEnd::Stopped
    );
    assert_eq!(fake.log.len(), 1);
}

/// 되었는지 모르는 단계는 두 번 해도 된다고 적었어도 다시 하지 않고, 흐름의 끝도 실패가 아니다.
#[tokio::test(start_paused = true)]
async fn a_step_that_may_have_happened_is_never_tried_again() {
    let text = flow(
        "[[steps]]\nid = \"s\"\ntype = \"ssh\"\nhost = \"box\"\nscript = \"x\"\nretry = 3\nidempotent = true\n[[steps]]\nid = \"after\"\ntype = \"command\"\nprogram = \"x\"\nneeds = [\"s\"]\n",
    );
    let mut fake = Fake {
        commands: Box::new(|_| {
            Err(StepFailure::Unknown {
                message: "lost".to_owned(),
                reason: StepReason::MayStillRun,
            })
        }),
        ..Fake::default()
    };
    let end = go(&text, json!({}), &mut fake).await;
    assert!(
        matches!(&end, FlowEnd::Unknown { step, .. } if step == "s"),
        "{end:?}"
    );
    assert_eq!(fake.log.len(), 1, "{:?}", fake.log);
    assert_eq!(fake.state("s"), StepState::Unknown);
    assert_eq!(fake.last["s"].reason, Some(StepReason::MayStillRun));
}

#[tokio::test]
async fn a_called_flow_learns_which_inputs_came_from_a_step() {
    let text = flow(
        "[inputs.a]\ntype = \"string\"\n[[steps]]\nid = \"q\"\ntype = \"query\"\nconnection = \"local-pg\"\nsql = \"select 1\"\n[[steps]]\nid = \"f\"\ntype = \"flow\"\nflow = \"x\"\nneeds = [\"q\"]\ninputs = { plain = \"${inputs.a}\", filled = \"n${steps.q.affected_rows}\", fixed = 3 }\n[outputs]\nn = \"${steps.f.outputs.n}\"\n",
    );
    let mut fake = Fake::default();
    let end = go(&text, json!({ "a": "A" }), &mut fake).await;
    assert!(
        matches!(&end, FlowEnd::Done { outputs } if outputs["n"] == 7),
        "{end:?}"
    );
    assert_eq!(
        Value::Object(fake.calls[0].inputs.clone()),
        json!({ "plain": "A", "filled": "n1", "fixed": 3 })
    );
    assert_eq!(fake.calls[0].unseen, BTreeSet::from(["filled".to_owned()]));
}

/// 이어서 하기: 끝난 단계는 부르지 않고 그 결과를 쓴다. 건너뛴 것은 건너뛴 채다.
#[tokio::test]
async fn finished_steps_are_not_run_again() {
    let flow_ = parse(REISSUE).unwrap();
    let inputs = json!({ "month": "2026-11" }).as_object().unwrap().clone();
    let done = Done::from([
        (
            "failed".to_owned(),
            Some(json!({ "rows": [], "row_count": 1 })),
        ),
        (
            "render".to_owned(),
            Some(json!({ "json": { "files": [{ "id": 1, "path": "p" }] } })),
        ),
    ]);
    let mut fake = Fake::default();
    let given = Given {
        inputs: &inputs,
        unseen: &BTreeSet::new(),
        done: &done,
    };
    let end = run(&flow_, given, &mut fake, &CancellationToken::new()).await;
    assert!(matches!(end, FlowEnd::Done { .. }), "{end:?}");
    assert_eq!(fake.log, [r#"query 2 [{"id":1,"path":"p"}]"#]);
    let done = Done::from([("failed".to_owned(), None)]);
    let mut fake = Fake::default();
    let given = Given {
        inputs: &inputs,
        unseen: &BTreeSet::new(),
        done: &done,
    };
    run(&flow_, given, &mut fake, &CancellationToken::new()).await;
    assert_eq!(fake.log, [""; 0]);
}

/// 다시 하는 SSH 단계의 마지막 시도가 붙지 못했을 때, 앞 시도에서 명령이 돌았으면 그렇다고 한다. 모두 붙지 못했을 때만 돌지 않은 것이다.
#[tokio::test(start_paused = true)]
async fn a_last_try_that_did_not_connect_does_not_deny_an_earlier_one_that_ran() {
    let ssh = flow(
        "[[steps]]\nid = \"s\"\ntype = \"ssh\"\nhost = \"box\"\nscript = \"x\"\nretry = 1\nidempotent = true\n",
    );
    let failed = |kind| StepFailure::Failed {
        message: "no".to_owned(),
        exit_code: None,
        kind,
    };
    let limit = Duration::from_secs(60);
    let exited = failed(FailureKind::Exited(String::new()));
    let refused = failed(FailureKind::Server("refused".to_owned()));
    let late = failed(FailureKind::ConnectTimedOut {
        limit,
        said: String::new(),
    });
    for (first, second, reason, ran) in [
        (&exited, &late, StepReason::ConnectTimedOut, true),
        (&StepFailure::TimedOut, &refused, StepReason::Server, true),
        (&refused, &late, StepReason::ConnectTimedOut, false),
        (&late, &refused, StepReason::Server, false),
    ] {
        let mut ends = vec![second.clone(), first.clone()];
        let mut fake = Fake {
            commands: Box::new(move |_| Err(ends.pop().expect("only two tries"))),
            ..Fake::default()
        };
        let end = go(&ssh, json!({}), &mut fake).await;
        let step = &fake.last["s"];
        assert_eq!(
            (step.tries, step.reason, step.ran_before),
            (2, Some(reason), ran),
            "{first:?} {second:?}"
        );
        assert_eq!(message(&end).contains("an earlier try ran"), ran, "{end:?}");
    }
}
