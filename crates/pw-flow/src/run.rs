//! 흐름을 차례로 돌린다(25-flow-plan.md 「실행」). 무엇을 어떻게 돌리는지는 [`Machinery`] 가 하고, 여기는 차례 · 조건 · 값 · 멈춤 · 다시
//! 하기만 정한다.
//!
//! - 단계마다 그 앞에서 [`Machinery::unchanged`] 를 본다 — 도는 사이에 파일이나 연결이 바뀌었으면 다음 단계로 가지 않는다.
//! - 값은 단계가 도는 그때 한 번 푼다. 앞 단계의 값은 SQL 에는 매개변수로만, 명령에는 인자 하나로만 간다.
//! - 실패하면 거기서 멈춘다. 끝난 단계는 되돌리지 않는다.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use crate::check::run_order;
use pw_core::BoxFuture;
use pw_run::runs::RunPhase;
use pw_run::runs::ssh::shown_secs;

use crate::file::{
    CommandSource, CommandStep, Flow, FlowStep, Output, Param, QueryStep, SshSource, SshStep, Step,
    StepKind,
};
use crate::value::{Scope, Template};

/// 단계 하나의 결과가 넘지 못하는 크기.
pub const MAX_ROWS: usize = 10_000;
pub const MAX_BYTES: usize = 10 << 20;

/// 다시 하기 사이의 기다림. 셋째부터는 마지막 것이다.
const RETRY_WAIT: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(3),
    Duration::from_secs(10),
];

/// 단계가 끝나지 못한 까닭.
#[derive(Debug, Clone, PartialEq)]
pub enum StepFailure {
    /// 다시 하면 될 수도 있다.
    Failed {
        message: String,
        exit_code: Option<i32>,
        kind: FailureKind,
    },
    TimedOut,
    /// 사람이 멈췄다.
    Stopped,
    /// 서버에 보내기 전에 사람이 멈췄다 — 돌지 않은 것이 확실하다.
    NotStarted,
    /// 사람이 거부했다.
    Refused(String),
    /// 답이 시한까지 오지 않았다.
    Unanswered,
    /// 도는 사이에 흐름이나 그것이 쓰는 것이 바뀌었다.
    Changed(String),
    /// 다시 하지 않는다.
    Final(String),
    /// 했는지 하지 않았는지 모른다 — 도는 중에 끊긴 SSH 명령, 답을 받지 못한 커밋. 실패로도 성공으로도 적지 않고, 어느 단계든 저절로
    /// 다시 하지 않는다.
    Unknown {
        message: String,
        reason: StepReason,
    },
}

/// 화면이 제 언어로 말할 수 있는 실패의 갈래.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FailureKind {
    Other,
    /// 명령이 0 이 아닌 코드나 신호로 끝났다. 명령이 오류 출력에 적은 글.
    Exited(String),
    /// DB 에 연결하지 못했다. DB 나 터널이 준 글.
    Connection(String),
    /// 서버에 연결하지 못했다 — 아무것도 돌지 않았다. ssh 가 준 글.
    Server(String),
    /// 연결 시간 제한이 지났다 — 아무것도 돌지 않았다.
    ConnectTimedOut {
        limit: Duration,
        said: String,
    },
    RowsDiffer(RowsDiffer),
}

impl StepFailure {
    pub fn failed(message: impl Into<String>) -> Self {
        Self::Failed {
            message: message.into(),
            exit_code: None,
            kind: FailureKind::Other,
        }
    }
}

/// 풀린 쿼리 단계.
#[derive(Debug, Clone, PartialEq)]
pub struct QueryCall {
    /// 항목마다의 매개변수. `batch` 가 없으면 하나다.
    pub items: Vec<Map<String, Value>>,
}

/// 풀린 명령 단계. 저장한 실행 구성이면 `args` 와 `env` 가 비었다 — 구성의 것을 그대로 쓴다.
#[derive(Debug, Clone, PartialEq)]
pub struct CommandCall {
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub stdin: Option<String>,
    /// 인자 · 환경 · 입력에 앞 단계의 값이 들었다 — 시작할 때의 허락이 덮지 못한 내용이다.
    pub from_steps: bool,
}

/// 풀린 흐름 단계.
#[derive(Debug, Clone, PartialEq)]
pub struct FlowCall {
    pub inputs: Map<String, Value>,
    /// 앞 단계의 값이 든 입력들. 안쪽에서 이 입력을 쓰는 명령도 사람이 보지 못한 명령이다.
    pub unseen: BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommandDone {
    pub exit_code: i32,
    pub stdout: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum QueryDone {
    Rows {
        rows: Vec<Value>,
        /// 에이전트용 DB 사용자로 붙었으면 그 이름.
        user: Option<String>,
    },
    Changed(u64),
}

/// 단계를 실제로 돌리는 것. `step` 은 [`Flow::steps`] 의 번호다.
pub trait Machinery: Send {
    /// 허락받은 내용이 그대로인가. 아니면 무엇이 바뀌었는지.
    fn unchanged(&mut self) -> impl Future<Output = Result<(), String>> + Send;

    fn query(
        &mut self,
        step: usize,
        call: QueryCall,
        timeout: Option<Duration>,
    ) -> impl Future<Output = Result<QueryDone, StepFailure>> + Send;

    fn command(
        &mut self,
        step: usize,
        call: CommandCall,
        timeout: Option<Duration>,
    ) -> impl Future<Output = Result<CommandDone, StepFailure>> + Send;

    /// 저장한 서버에 보낸다. `call.stdin` 은 없다.
    fn ssh(
        &mut self,
        step: usize,
        call: CommandCall,
        timeout: Option<Duration>,
    ) -> impl Future<Output = Result<CommandDone, StepFailure>> + Send;

    /// 다른 흐름을 돌리고 그 `[outputs]` 를 받는다. 다시 [`run`] 을 부르므로 상자에 담는다.
    fn flow(
        &mut self,
        step: usize,
        call: FlowCall,
    ) -> BoxFuture<'_, Result<Map<String, Value>, StepFailure>>;

    /// 사람에게 묻는다. `shown` 은 (적힌 글, 값)이다.
    fn confirm(
        &mut self,
        step: usize,
        shown: Vec<(String, Value)>,
        timeout: Option<Duration>,
    ) -> impl Future<Output = Result<(), StepFailure>> + Send;

    /// 끝난 단계의 값.
    fn result(&mut self, step: usize, value: &Value);

    /// 단계의 상태가 바뀌었다.
    fn report(&mut self, report: &StepReport);
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Waiting,
    Running,
    Done,
    /// `when` did not hold, or a step it needs was skipped.
    Skipped,
    Failed,
    Stopped,
    /// It may or may not have happened: the connection was lost while it ran.
    Unknown,
}

/// What one step did. Results, SQL, and input values are never here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StepReport {
    /// `outer/inner` for a step of a flow that the step `outer` calls.
    pub id: String,
    pub name: String,
    pub state: StepState,
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub elapsed_ms: Option<u64>,
    /// Rows read.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub row_count: Option<u64>,
    /// Rows changed.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub affected_rows: Option<u64>,
    pub exit_code: Option<i32>,
    /// The separate database user it read with, if there is one.
    pub db_user: Option<String>,
    /// The saved server an `ssh` step sent its command to.
    #[serde(default)]
    pub server: Option<String>,
    /// How many times it ran.
    pub tries: u32,
    /// An earlier try of this `ssh` step ran its command, and it failed. `phase` and the reasons that say nothing ran are
    /// about the last try only.
    #[serde(default)]
    pub ran_before: bool,
    /// With `running`: what an `ssh` step still waits for. This try has not started the command while this is set (see
    /// `ranBefore`).
    #[serde(default)]
    pub phase: Option<RunPhase>,
    /// Why it failed. Kept in memory only: it can quote values.
    pub error: Option<String>,
    /// The kind of failure, when Pitwall knows it.
    pub reason: Option<StepReason>,
    /// With `connectTimedOut`: the connection time limit, in seconds.
    #[serde(default)]
    pub connect_limit_secs: Option<u32>,
    /// With a `reason`: the original words of the command or the database. Kept in memory only, like `error`.
    pub detail: Option<String>,
    /// With `rowsDiffer`.
    pub rows_differ: Option<RowsDiffer>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum StepReason {
    TimedOut,
    Refused,
    /// Nobody answered in time.
    Unanswered,
    /// The flow or something it uses changed while it ran.
    Changed,
    /// The command ended with a code other than 0, or without `exitCode` by a signal.
    Exited,
    /// The database could not be reached.
    Connection,
    /// The server could not be reached. Nothing ran there, unless `ranBefore`.
    Server,
    /// The server was not reached within the connection time limit. Nothing ran there, unless `ranBefore`.
    ConnectTimedOut,
    /// With `stopped`: it was stopped before the command was sent. Nothing ran on the server.
    NotStarted,
    /// With `unknown`: the command may still run on the server.
    MayStillRun,
    /// With `unknown`: the database did not say whether the change was saved.
    CommitUnknown,
    /// Another number of rows changed than the step expects. The step was rolled back.
    RowsDiffer,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RowsDiffer {
    /// Which item, from 1, when the step runs for each item.
    pub item: Option<u32>,
    #[specta(type = pw_rpc::JsNumber)]
    pub expected: u64,
    /// Empty when the database did not say.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub got: Option<u64>,
}

impl StepReport {
    pub(crate) fn new(step: &Step) -> Self {
        Self {
            id: step.id.clone(),
            name: step.title().to_owned(),
            state: StepState::Waiting,
            elapsed_ms: None,
            row_count: None,
            affected_rows: None,
            exit_code: None,
            db_user: None,
            server: None,
            tries: 0,
            ran_before: false,
            phase: None,
            error: None,
            reason: None,
            connect_limit_secs: None,
            detail: None,
            rows_differ: None,
        }
    }
}

/// 흐름의 끝.
#[derive(Debug, Clone, PartialEq)]
pub enum FlowEnd {
    /// 모두 끝났다. `outputs` 는 메모리에만 있는 값이다. 건너뛴 단계의 값을 쓰는 출력은 없다.
    Done {
        outputs: Map<String, Value>,
    },
    Failed {
        step: Option<String>,
        message: String,
    },
    Stopped,
    /// 마지막 단계가 되었는지 모른다.
    Unknown {
        step: String,
        message: String,
        reason: StepReason,
    },
}

/// 앞 실행에서 끝난 단계들. 건너뛴 단계면 값이 없다.
pub type Done = BTreeMap<String, Option<Value>>;

/// 한 번의 실행에 주는 것.
#[derive(Clone, Copy)]
pub struct Given<'a> {
    /// [`crate::check::input_values`] 를 지난 값.
    pub inputs: &'a Map<String, Value>,
    /// [`FlowCall::unseen`].
    pub unseen: &'a BTreeSet<String>,
    /// 다시 하지 않고 결과를 쓰는 단계들(이어서 하기).
    pub done: &'a Done,
}

/// 처음 상태 — 파일에 적힌 차례다.
pub fn reports(flow: &Flow) -> Vec<StepReport> {
    flow.steps.iter().map(StepReport::new).collect()
}

/// `flow` 는 [`crate::check::check`] 를 지난 흐름이다.
pub async fn run(
    flow: &Flow,
    given: Given<'_>,
    machinery: &mut impl Machinery,
    cancel: &CancellationToken,
) -> FlowEnd {
    let (inputs, unseen) = (given.inputs, given.unseen);
    let Some(order) = run_order(flow) else {
        return FlowEnd::Failed {
            step: None,
            message: "the steps wait for each other in a circle".to_owned(),
        };
    };
    let mut results: BTreeMap<String, Value> = BTreeMap::new();
    let mut skipped: Vec<&str> = Vec::new();
    for at in order {
        let step = &flow.steps[at];
        match given.done.get(&step.id) {
            Some(Some(value)) => {
                results.insert(step.id.clone(), value.clone());
                continue;
            }
            Some(None) => {
                skipped.push(&step.id);
                continue;
            }
            None => {}
        }
        let mut report = StepReport::new(step);
        if cancel.is_cancelled() {
            return FlowEnd::Stopped;
        }
        let scope = Scope {
            inputs,
            unseen,
            steps: &results,
            item: None,
        };
        // 앞 단계를 건너뛰었으면 그 값이 없으니 뒤도 건너뛴다.
        let run_it = if step.needs.iter().any(|n| skipped.contains(&n.as_str())) {
            Ok(false)
        } else {
            step.when.as_ref().map_or(Ok(true), |when| {
                when.value.resolve(&scope).and_then(|v| when.holds(&v))
            })
        };
        match run_it {
            Ok(true) => {}
            Ok(false) => {
                skipped.push(&step.id);
                report.state = StepState::Skipped;
                machinery.report(&report);
                continue;
            }
            Err(why) => return failed(machinery, report, StepFailure::Final(why)),
        }
        report.state = StepState::Running;
        machinery.report(&report);
        let started = Instant::now();
        let done = tries(step, at, &scope, machinery, &mut report, cancel).await;
        report.elapsed_ms = Some(u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX));
        match done {
            Ok(value) => {
                machinery.result(at, &value);
                results.insert(step.id.clone(), value);
                report.state = StepState::Done;
                report.error = None;
                machinery.report(&report);
            }
            Err(why) => return failed(machinery, report, why),
        }
    }
    let scope = Scope {
        inputs,
        unseen,
        steps: &results,
        item: None,
    };
    let mut outputs = Map::new();
    for (name, template) in &flow.outputs {
        let from_skipped = template.references().any(|r| {
            matches!(r, crate::value::Reference::Step { id, .. } if skipped.contains(&id.as_str()))
        });
        if from_skipped {
            continue;
        }
        match template.resolve(&scope) {
            Ok(value) => {
                outputs.insert(name.clone(), value);
            }
            Err(why) => {
                return FlowEnd::Failed {
                    step: None,
                    message: format!("output `{name}`: {why}"),
                };
            }
        }
    }
    FlowEnd::Done { outputs }
}

fn failed(machinery: &mut impl Machinery, mut report: StepReport, why: StepFailure) -> FlowEnd {
    report.reason = match &why {
        StepFailure::TimedOut => Some(StepReason::TimedOut),
        StepFailure::Refused(_) => Some(StepReason::Refused),
        StepFailure::Unanswered => Some(StepReason::Unanswered),
        StepFailure::Changed(_) => Some(StepReason::Changed),
        StepFailure::NotStarted => Some(StepReason::NotStarted),
        _ => None,
    };
    let message = match why {
        StepFailure::Stopped | StepFailure::NotStarted => {
            report.state = StepState::Stopped;
            machinery.report(&report);
            return FlowEnd::Stopped;
        }
        StepFailure::Unknown { message, reason } => {
            report.state = StepState::Unknown;
            report.reason = Some(reason);
            report.error = Some(message.clone());
            machinery.report(&report);
            return FlowEnd::Unknown {
                step: report.id,
                message,
                reason,
            };
        }
        StepFailure::Failed {
            message,
            exit_code,
            kind,
        } => {
            report.exit_code = exit_code;
            let (reason, said) = match kind {
                FailureKind::Other => (None, None),
                FailureKind::Exited(said) => (Some(StepReason::Exited), Some(said)),
                FailureKind::Connection(said) => (Some(StepReason::Connection), Some(said)),
                FailureKind::Server(said) => (Some(StepReason::Server), Some(said)),
                FailureKind::ConnectTimedOut { limit, said } => {
                    report.connect_limit_secs = Some(shown_secs(limit));
                    (Some(StepReason::ConnectTimedOut), Some(said))
                }
                FailureKind::RowsDiffer(rows) => {
                    report.rows_differ = Some(rows);
                    (Some(StepReason::RowsDiffer), None)
                }
            };
            report.reason = reason;
            report.detail = said.filter(|s| !s.is_empty());
            // 이 글은 에이전트가 흐름의 오류로 읽는다. 돌지 않은 것으로 읽히지 않게.
            match reason {
                Some(StepReason::Server | StepReason::ConnectTimedOut) if report.ran_before => {
                    format!("{message} on the last try; an earlier try ran the command")
                }
                _ => message,
            }
        }
        StepFailure::TimedOut => "it took longer than its time limit".to_owned(),
        StepFailure::Unanswered => "nobody answered in time".to_owned(),
        StepFailure::Refused(message)
        | StepFailure::Changed(message)
        | StepFailure::Final(message) => message,
    };
    report.state = StepState::Failed;
    report.error = Some(message.clone());
    machinery.report(&report);
    FlowEnd::Failed {
        step: Some(report.id),
        message,
    }
}

async fn tries(
    step: &Step,
    at: usize,
    scope: &Scope<'_>,
    machinery: &mut impl Machinery,
    report: &mut StepReport,
    cancel: &CancellationToken,
) -> Result<Value, StepFailure> {
    // 다시 해도 되는 단계만 — 파일의 검사와 겹으로 본다.
    let again = match &step.kind {
        StepKind::Query(q) if !q.write => step.retry,
        StepKind::Query(_) | StepKind::Command(_) | StepKind::Ssh(_) if step.idempotent => {
            step.retry
        }
        _ => 0,
    };
    loop {
        // 다시 할 때도 본다 — 기다리는 사이에 바뀌었을 수 있다.
        machinery.unchanged().await.map_err(StepFailure::Changed)?;
        if cancel.is_cancelled() {
            return Err(StepFailure::Stopped);
        }
        report.tries += 1;
        if report.tries > 1 {
            machinery.report(report);
        }
        let error = match once(step, at, scope, machinery, report).await {
            Ok(value) => return Ok(value),
            Err(e @ (StepFailure::Failed { .. } | StepFailure::TimedOut))
                if report.tries <= again =>
            {
                e
            }
            // 앞 시도에서 돌았으면 「돌지 않음」 이라고 하지 않는다.
            Err(StepFailure::NotStarted) if report.ran_before => return Err(StepFailure::Stopped),
            Err(e) => return Err(e),
        };
        tracing::info!(target: "pw_flow", step = %step.id, tries = report.tries, timed_out = error == StepFailure::TimedOut, "a flow step failed and is tried again");
        let wait = RETRY_WAIT[(report.tries as usize - 1).min(RETRY_WAIT.len() - 1)];
        // 연결하지 못한 것만 화면에 「다시 연결」 로 보인다. 다른 실패는 명령이 돌았을 수 있다.
        let unsent = matches!(
            &error,
            StepFailure::Failed {
                kind: FailureKind::Server(_) | FailureKind::ConnectTimedOut { .. },
                ..
            }
        );
        report.ran_before |= matches!(step.kind, StepKind::Ssh(_)) && !unsent;
        if unsent {
            report.phase = Some(RunPhase::retry_wait(wait));
            machinery.report(report);
            report.phase = None;
        }
        tokio::select! {
            () = cancel.cancelled() => {
                return Err(if unsent && !report.ran_before {
                    StepFailure::NotStarted
                } else {
                    StepFailure::Stopped
                });
            }
            () = tokio::time::sleep(wait) => {}
        }
    }
}

async fn once(
    step: &Step,
    at: usize,
    scope: &Scope<'_>,
    machinery: &mut impl Machinery,
    report: &mut StepReport,
) -> Result<Value, StepFailure> {
    match &step.kind {
        StepKind::Query(q) => {
            let call = query_call(q, scope).map_err(StepFailure::Final)?;
            // 할 것이 없는 쓰기는 DB 에 가지 않는다.
            let done = if q.write && call.items.is_empty() {
                QueryDone::Changed(0)
            } else {
                machinery.query(at, call, step.timeout).await?
            };
            match done {
                QueryDone::Rows { rows, user } => {
                    let count = rows.len() as u64;
                    report.row_count = Some(count);
                    report.db_user = user;
                    Ok(json!({ "rows": rows, "row_count": count, "affected_rows": 0 }))
                }
                QueryDone::Changed(n) => {
                    report.affected_rows = Some(n);
                    Ok(json!({ "rows": [], "row_count": 0, "affected_rows": n }))
                }
            }
        }
        StepKind::Command(c) => {
            let call = command_call(c, scope).map_err(StepFailure::Final)?;
            let done = machinery.command(at, call, step.timeout).await?;
            finished(c.output, done, report)
        }
        StepKind::Ssh(s) => {
            let call = ssh_call(s, scope).map_err(StepFailure::Final)?;
            let done = machinery.ssh(at, call, step.timeout).await?;
            finished(s.output, done, report)
        }
        StepKind::Flow(f) => {
            let call = flow_call(f, scope).map_err(StepFailure::Final)?;
            let outputs = Value::Object(machinery.flow(at, call).await?);
            if weight(&outputs) > MAX_BYTES {
                return Err(StepFailure::failed(format!(
                    "the outputs of the flow are larger than {} MiB",
                    MAX_BYTES >> 20
                )));
            }
            Ok(json!({ "outputs": outputs }))
        }
        StepKind::Confirm(c) => {
            let shown = c
                .show
                .iter()
                .map(|t| Ok((t.to_string(), t.resolve(scope)?)))
                .collect::<Result<Vec<_>, String>>()
                .map_err(StepFailure::Final)?;
            machinery.confirm(at, shown, step.timeout).await?;
            Ok(Value::Object(Map::new()))
        }
    }
}

fn finished(
    kind: Output,
    done: CommandDone,
    report: &mut StepReport,
) -> Result<Value, StepFailure> {
    report.exit_code = Some(done.exit_code);
    if done.exit_code != 0 {
        return Err(StepFailure::Failed {
            message: format!("the command ended with exit code {}", done.exit_code),
            exit_code: Some(done.exit_code),
            kind: FailureKind::Exited(String::new()),
        });
    }
    output(kind, done)
}

/// 값이 메모리에서 차지하는 어림(바이트).
pub(crate) fn weight(value: &Value) -> usize {
    match value {
        Value::String(s) => s.len() + 24,
        Value::Array(items) => 24 + items.iter().map(weight).sum::<usize>(),
        Value::Object(map) => {
            24 + map
                .iter()
                .map(|(k, v)| k.len() + 24 + weight(v))
                .sum::<usize>()
        }
        _ => 24,
    }
}

/// 흐름 단계의 입력을 푼다.
pub fn flow_call(f: &FlowStep, scope: &Scope<'_>) -> Result<FlowCall, String> {
    let mut call = FlowCall {
        inputs: Map::new(),
        unseen: BTreeSet::new(),
    };
    for (name, param) in &f.inputs {
        let value = match param {
            Param::Literal(v) => v.clone(),
            Param::Template(t) => {
                if t.unseen(scope) {
                    call.unseen.insert(name.clone());
                }
                t.resolve(scope).map_err(|why| format!("`{name}`: {why}"))?
            }
        };
        call.inputs.insert(name.clone(), value);
    }
    Ok(call)
}

/// 쿼리 단계의 값을 푼다.
pub fn query_call(q: &QueryStep, scope: &Scope<'_>) -> Result<QueryCall, String> {
    let params = |scope: &Scope<'_>| {
        q.params
            .iter()
            .map(|(name, param)| {
                let value = match param {
                    Param::Literal(v) => v.clone(),
                    Param::Template(t) => {
                        t.resolve(scope).map_err(|why| format!("`{name}`: {why}"))?
                    }
                };
                Ok((name.clone(), value))
            })
            .collect::<Result<Map<_, _>, String>>()
    };
    let Some(batch) = &q.batch else {
        return Ok(QueryCall {
            items: vec![params(scope)?],
        });
    };
    let Value::Array(items) = batch.resolve(scope)? else {
        return Err("`batch` is not a list".to_owned());
    };
    if items.len() > MAX_ROWS {
        return Err(format!("`batch` has more than {MAX_ROWS} items"));
    }
    let items = items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            params(&Scope {
                item: Some(item),
                ..*scope
            })
            .map_err(|why| format!("item {}: {why}", i + 1))
        })
        .collect::<Result<_, _>>()?;
    Ok(QueryCall { items })
}

/// 명령 단계의 값을 푼다. 칸 하나가 인자 하나다.
pub fn command_call(c: &CommandStep, scope: &Scope<'_>) -> Result<CommandCall, String> {
    let mut call = CommandCall {
        args: Vec::new(),
        env: BTreeMap::new(),
        stdin: None,
        from_steps: c.stdin.as_ref().is_some_and(|t| t.unseen(scope)),
    };
    if let CommandSource::Program { args, env, .. } = &c.what {
        fill(&mut call, (args, env), c.allow_leading_dash, scope)?;
    }
    if let Some(stdin) = &c.stdin {
        let text = match stdin.resolve(scope).map_err(|e| format!("stdin: {e}"))? {
            Value::String(s) => s,
            other => other.to_string(),
        };
        call.stdin = Some(text);
    }
    Ok(call)
}

/// SSH 단계의 값을 푼다. 값은 원격 스크립트의 인자와 환경 변수로만 간다.
pub fn ssh_call(s: &SshStep, scope: &Scope<'_>) -> Result<CommandCall, String> {
    let mut call = CommandCall {
        args: Vec::new(),
        env: BTreeMap::new(),
        stdin: None,
        from_steps: false,
    };
    if let SshSource::Script { args, env, .. } = &s.what {
        fill(&mut call, (args, env), s.allow_leading_dash, scope)?;
    }
    Ok(call)
}

fn fill(
    call: &mut CommandCall,
    (args, env): (&[Template], &BTreeMap<String, Template>),
    allow_leading_dash: bool,
    scope: &Scope<'_>,
) -> Result<(), String> {
    let clean = |what: &str, text: String| {
        if text.contains('\0') {
            Err(format!("{what} has a NUL character"))
        } else {
            Ok(text)
        }
    };
    for (i, arg) in args.iter().enumerate() {
        let what = format!("args[{i}]");
        if !allow_leading_dash
            && arg
                .dash_from_value(scope)
                .map_err(|e| format!("{what}: {e}"))?
        {
            return Err(format!(
                "{what} starts with `-`, which the program would read as an option; set `allow_leading_dash = true` on this step if that is meant"
            ));
        }
        let text = arg
            .resolve_text(scope)
            .map_err(|e| format!("{what}: {e}"))?;
        call.args.push(clean(&what, text)?);
        call.from_steps |= arg.unseen(scope);
    }
    for (name, value) in env {
        let what = format!("env.{name}");
        let text = value
            .resolve_text(scope)
            .map_err(|e| format!("{what}: {e}"))?;
        call.env.insert(name.clone(), clean(&what, text)?);
        call.from_steps |= value.unseen(scope);
    }
    Ok(())
}

fn output(kind: Output, done: CommandDone) -> Result<Value, StepFailure> {
    let code = done.exit_code;
    if kind == Output::None {
        return Ok(json!({ "exit_code": code }));
    }
    let text = String::from_utf8(done.stdout)
        .map_err(|_| StepFailure::failed("the command's output is not UTF-8 text"))?;
    if kind == Output::Text {
        // 셸의 `$(…)` 처럼 끝의 줄바꿈은 값이 아니다.
        return Ok(json!({ "text": text.trim_end_matches(['\n', '\r']), "exit_code": code }));
    }
    let value: Value = serde_json::from_str(&text).map_err(|e| {
        // 오류에 출력의 글을 싣지 않는다.
        StepFailure::failed(format!(
            "the command's output is not JSON (line {}, column {})",
            e.line(),
            e.column()
        ))
    })?;
    if let Value::Array(list) = &value
        && list.len() > MAX_ROWS
    {
        return Err(StepFailure::failed(format!(
            "the command's output has more than {MAX_ROWS} items"
        )));
    }
    Ok(json!({ "json": value, "exit_code": code }))
}

#[cfg(test)]
mod tests;
