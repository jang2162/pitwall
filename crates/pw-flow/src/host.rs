//! 흐름을 앱의 DB 관문 · 실행 관리자에 잇는다(25-flow-plan.md 「실행」 · 「허락」).
//!
//! - **허락은 [`FlowPlan`] 하나에 대한 것이다.** 흐름 파일, 저장한 쿼리, 실행 구성, 푼 연결의 대상과 사용자, 푼 명령, 입력값을 한 번 읽어
//!   지문([`FlowPlan::hash`])을 만들고, 실행은 그때 읽은 것만 쓴다. 단계마다 그 앞에서 모두 다시 읽어 지문이 다르면 멈춘다.
//! - DB 는 다른 호출과 같은 관문([`pw_db::gate`])과 연결 자리의 재확인을 지난다. 명령은 실행 구성과 같은 풀기와 지문이다
//!   ([`pw_run::runs::step`]).
//! - **에이전트가 띄운 흐름에서 앞 단계의 값이 든 명령은 그 앞에서 풀린 내용을 보이고 다시 묻는다** — 시작할 때의 허락은 적힌 글만 봤다.
//! - 답([`Flows::answer`])은 그 프로젝트의 창만 한다.
//! - SSH 단계의 서버는 실행 구성 `ssh` 와 같은 길로 풀고 같은 방식으로 묻는다([`pw_run::runs::ssh_step`]). 앞 단계의 값이 든 명령은 어느
//!   방식에서도 풀린 내용을 보이고 묻는다. 운영 서버면 사람이 띄운 흐름도 그렇다.
//! - 흐름이 부르는 흐름은 바깥과 함께 읽고 푼다. 지문도 허락도 하나다.
//! - 결과 · 입력값 · 오류의 글은 메모리에만 있다. 실행의 로그에는 단계 이름, 상태, 수, 끝 코드, 시간만 쓴다.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use pw_core::BoxFuture;
use pw_core::bus::{EventBus, Scope};
use pw_core::config::AppPaths;
use pw_core::registry::Registry;
use pw_core::registry::agent::agent_grant;
use pw_core::registry::plan::{
    Approved, FlowCommandChange, FlowSshChange, FlowStepChange, FlowValue, PlanChange,
};
use pw_core::registry::run_seen::SeenHash;
use pw_db::DbSessions;
use pw_db::flow_step::{StepError, StepLimits, StepStatement, StepTarget, reason};
use pw_db::gate::{DbGrant, db_grant_for_agent};
use pw_rpc::{ConnectionScope, RpcError, SessionId, code};
use pw_run::config::{RunConfigPlace, shown};
use pw_run::piped::PipedEnd;
use pw_run::runs::ssh::{SshAgentRule, SshEnd};
use pw_run::runs::ssh_step::{SshStep, SshStepSource};
use pw_run::runs::step::{StepCommand, StepSource};
use pw_run::runs::{
    DEFAULT_SIZE, LaunchedBy, NewRun, Relaunch, RunExit, RunInfo, RunKind, RunMeta, RunOutput,
    RunPhase, RunRemoteEnd, RunRemoteReason, RunSecrets, Runs,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::check::{MAX_DEPTH, input_values, run_order};
use crate::file::{
    self, CommandSource, CommandStep, Flow, Param, QueryStep, SqlSource, SshSource, Step, StepKind,
};
use crate::resume::{
    Collected, Compared, FlowKnownValue, FlowResumeProblem, Kept, KnownValues, MAX_KEPT, Prints,
};
use crate::run::{
    CommandCall, CommandDone, Done, FailureKind, FlowCall, FlowEnd, Given, MAX_BYTES, MAX_ROWS,
    Machinery, QueryCall, QueryDone, RowsDiffer, StepFailure, StepReason, StepReport, StepState,
    reports, run,
};
use crate::store::{Project, Store, digest};

/// [`RunInfo::kind`].
pub const KIND: &str = "flow";
/// 답을 기다리는 시간. 지나면 거부다.
const ANSWER_WAIT: Duration = Duration::from_secs(10 * 60);
/// 묻는 동안 바뀐 것이 있는지 보는 사이.
const ASK_LOOK: Duration = Duration::from_secs(1);
/// 상태를 쥐고 있는 흐름 수.
const KEPT: usize = 20;
const LIMITS: StepLimits = StepLimits {
    rows: MAX_ROWS,
    bytes: MAX_BYTES,
};
/// 오류에 붙이는 표준 오류의 끝부분(바이트).
const STDERR_SHOWN: usize = 2000;

/// 도는 흐름의 상태가 바뀌었다(프로젝트 범위). payload 는 [`FlowChanged`].
pub const TOPIC_FLOW_CHANGED: &str = "flow.changed";
pw_rpc::rpc_event!(TOPIC_FLOW_CHANGED, roles: [Owner]);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FlowChanged {
    pub run_id: String,
}

/// 실행 구성의 열쇠와 겹치지 않는다(구성 id 에는 `:` 이 없다).
pub fn seen_key(id: &str) -> String {
    format!("{KIND}:{id}")
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, RpcError> + Send + 'static,
) -> Result<T, RpcError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?
}

/// Host 를 만든 뒤 붙이는 것.
pub struct HostParts {
    pub paths: AppPaths,
    pub projects: Registry,
    pub bus: EventBus,
}

#[derive(Clone)]
pub struct Flows {
    inner: Arc<Inner>,
}

struct Inner {
    sessions: Arc<DbSessions>,
    runs: Runs,
    host: OnceLock<HostParts>,
    live: Mutex<VecDeque<Arc<Live>>>,
    next: AtomicU64,
    answer_wait: Duration,
    /// 시험이 [`Flows::end`] 의 두 걸음 사이에 끼어드는 자리.
    #[cfg(test)]
    between: Mutex<Option<Box<dyn Fn() + Send>>>,
    /// 시험이 [`Flows::status`] 의 두 읽기 사이에 끼어드는 자리.
    #[cfg(test)]
    reading: Mutex<Option<Box<dyn Fn() + Send>>>,
}

/// 누가 돌리는가.
#[derive(Clone)]
pub enum Who {
    /// 그 프로젝트의 창.
    Window(DbGrant),
    Agent {
        scope: ConnectionScope,
        session: SessionId,
    },
}

/// 어느 흐름인가.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub project_id: String,
    pub worktree: Option<String>,
    pub id: String,
}

enum PlannedStep {
    Query {
        grant: Box<DbGrant>,
        statement: Box<StepStatement>,
    },
    Command(Box<StepCommand>),
    Ssh(Box<SshStep>),
    Confirm,
    Flow(Box<Body>),
}

/// 흐름 하나를 읽고 푼 것. 부르는 흐름은 그 단계 안에 있다.
struct Body {
    id: String,
    text: String,
    flow: Flow,
    steps: Vec<PlannedStep>,
    /// 단계마다 실제로 돌 것의 지문.
    identity: Vec<Value>,
}

impl Body {
    /// 바깥 단계들의 번호를 따라간 안쪽 흐름.
    fn at(&self, path: &[usize]) -> &Self {
        path.iter().fold(self, |body, at| match &body.steps[*at] {
            PlannedStep::Flow(inner) => inner,
            _ => body,
        })
    }

    fn identity(&self) -> Value {
        json!({ "flow": self.id, "text": self.text, "steps": self.identity })
    }

    fn each_mut(&mut self, f: &mut dyn FnMut(&mut PlannedStep)) {
        for step in &mut self.steps {
            match step {
                PlannedStep::Flow(inner) => inner.each_mut(f),
                step => f(step),
            }
        }
    }
}

/// 돌 단계 하나와 그 자리.
struct Placed<'a> {
    /// 바깥 단계들의 id, 바깥부터.
    inside: Vec<String>,
    path: String,
    step: &'a Step,
    planned: &'a PlannedStep,
}

/// 안쪽 단계의 자리.
fn joined(prefix: &str, id: &str) -> String {
    if prefix.is_empty() {
        id.to_owned()
    } else {
        format!("{prefix}/{id}")
    }
}

/// 한 겹의 끝난 단계들.
fn level(done: &Done, prefix: &str) -> Done {
    done.iter()
        .filter_map(|(path, value)| {
            let id = if prefix.is_empty() {
                path.as_str()
            } else {
                path.strip_prefix(prefix)?.strip_prefix('/')?
            };
            (!id.contains('/')).then(|| (id.to_owned(), value.clone()))
        })
        .collect()
}

/// 읽고 푼 흐름. 허락과 실행의 단위다.
pub struct FlowPlan {
    target: Target,
    inputs: Map<String, Value>,
    body: Body,
    hash: String,
    recordable: bool,
    /// 에이전트가 띄우면 SSH 단계마다 그 서버의 승인 방식. 지문에는 없다 — 사람이 본 지문과 견줘야 한다.
    rules: Vec<(String, SshAgentRule)>,
    /// 다시 하지 않는 단계들(이어서 하기).
    done: Done,
}

impl FlowPlan {
    pub fn hash(&self) -> &str {
        &self.hash
    }

    pub fn flow(&self) -> &Flow {
        &self.body.flow
    }

    pub(crate) fn inputs(&self) -> &Map<String, Value> {
        &self.inputs
    }

    /// 맨 바깥 흐름의 쿼리 단계의 증거와 문장.
    pub(crate) fn query(&self, step: usize) -> Option<(&DbGrant, &StepStatement)> {
        match self.body.steps.get(step)? {
            PlannedStep::Query { grant, statement } => Some((grant, statement)),
            _ => None,
        }
    }

    /// 「사람이 본 내용」 으로 기록할 지문. 기록할 수 없는 명령이 있으면 없다 — 늘 묻는다. 이어서 하는 실행은 일부만 보이므로 기록하지 않는다.
    pub fn seen(&self) -> Option<SeenHash> {
        (self.recordable && self.done.is_empty())
            .then(|| SeenHash::parse(&self.hash))
            .flatten()
    }

    /// 돌 단계 전부(부르는 흐름의 것까지), 도는 차례로.
    fn all(&self) -> Vec<Placed<'_>> {
        fn walk<'a>(body: &'a Body, inside: &[String], done: &Done, out: &mut Vec<Placed<'a>>) {
            let prefix = inside.join("/");
            for at in run_order(&body.flow).unwrap_or_default() {
                let step = &body.flow.steps[at];
                let path = joined(&prefix, &step.id);
                if done.contains_key(&path) {
                    continue;
                }
                let planned = &body.steps[at];
                out.push(Placed {
                    inside: inside.to_vec(),
                    path,
                    step,
                    planned,
                });
                if let PlannedStep::Flow(inner) = planned {
                    let mut inside = inside.to_vec();
                    inside.push(step.id.clone());
                    walk(inner, &inside, done, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.body, &[], &self.done, &mut out);
        out
    }

    /// 단계의 자리마다 지문. 흐름 단계의 것은 부르는 흐름의 입력과 출력의 선언까지 덮는다.
    fn prints(&self) -> Prints {
        fn walk(body: &Body, prefix: &str, out: &mut Prints) {
            for (at, step) in body.flow.steps.iter().enumerate() {
                let path = joined(prefix, &step.id);
                let what = match &body.steps[at] {
                    PlannedStep::Flow(inner) => {
                        walk(inner, &path, out);
                        let (inputs, outputs) = (&inner.flow.inputs, &inner.flow.outputs);
                        format!("{step:?} {inputs:?} {outputs:?}")
                    }
                    _ => format!("{step:?} {}", body.identity[at]),
                };
                out.insert(path, digest(&what));
            }
        }
        let mut out = Prints::new();
        walk(&self.body, "", &mut out);
        out
    }

    /// 이어서 할 때 남은 단계에 들어갈, 이미 아는 값. 부르는 흐름의 안까지 본다.
    pub(crate) fn known(&self) -> Vec<FlowKnownValue> {
        fn walk(
            body: &Body,
            prefix: &str,
            (inputs, unseen): (&Map<String, Value>, &BTreeSet<String>),
            done: &Done,
            out: &mut KnownValues,
        ) {
            let steps = body.flow.steps.iter().filter_map(|s| {
                let value = done.get(&joined(prefix, &s.id))?.clone()?;
                Some((s.id.clone(), value))
            });
            let steps: BTreeMap<String, Value> = steps.collect();
            let scope = crate::value::Scope {
                inputs,
                unseen,
                steps: &steps,
                item: None,
            };
            for at in run_order(&body.flow).unwrap_or_default() {
                let step = &body.flow.steps[at];
                let path = joined(prefix, &step.id);
                if done.contains_key(&path) {
                    continue;
                }
                out.add(&path, step, &scope);
                let (StepKind::Flow(call), PlannedStep::Flow(inner)) =
                    (&step.kind, &body.steps[at])
                else {
                    continue;
                };
                // 아직 모르는 입력은 뺀다. 그것을 쓰는 안쪽의 칸은 모르는 값이 된다.
                let (mut inputs, mut unseen) = (Map::new(), BTreeSet::new());
                for (name, param) in &call.inputs {
                    let value = match param {
                        Param::Literal(v) => Some(v.clone()),
                        Param::Template(t) => {
                            if t.unseen(&scope) {
                                unseen.insert(name.clone());
                            }
                            t.resolve(&scope).ok()
                        }
                    };
                    inputs.extend(value.map(|v| (name.clone(), v)));
                }
                walk(inner, &path, (&inputs, &unseen), done, out);
            }
        }
        let mut out = KnownValues::default();
        let inputs = (&self.inputs, &BTreeSet::new());
        walk(&self.body, "", inputs, &self.done, &mut out);
        out.list
    }

    /// 맨 바깥 흐름의 이 단계가(부르는 흐름의 안까지) DB 를 바꾸는가.
    pub(crate) fn step_writes(&self, at: usize) -> bool {
        let outer = self.flow().steps.get(at).map(|s| s.id.as_str());
        self.all().iter().any(|p| {
            outer == Some(p.inside.first().unwrap_or(&p.path).as_str())
                && matches!(p.planned, PlannedStep::Query { statement, .. } if statement.is_write())
        })
    }

    fn any(&self, f: impl Fn(&PlannedStep) -> bool) -> bool {
        self.all().iter().any(|p| f(p.planned))
    }

    pub fn writes(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Query { statement, .. } if statement.is_write()))
    }

    pub fn commands(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Command(_)))
    }

    /// 서버에 명령을 보내는가.
    pub fn sends(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Ssh(_)))
    }

    /// 운영 표시가 있는 DB 를 쓰는가.
    pub fn production(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Query { statement, .. } if statement.is_production()))
    }

    /// 운영 서버에 보내는가. 사람도 매번 확인한다.
    pub fn production_server(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Ssh(ssh) if ssh.production()))
    }

    /// 명령을 보내는 서버들의 이름(겹침 없이).
    pub fn servers(&self) -> BTreeSet<String> {
        self.all()
            .iter()
            .filter_map(|p| match p.planned {
                PlannedStep::Ssh(ssh) => Some(ssh.host().to_owned()),
                _ => None,
            })
            .collect()
    }

    /// SSH 단계들을 묻지 않아도 되는가. 가장 엄한 서버를 따른다. `saw` 는 사람이 이 흐름을 봤는가다.
    pub fn servers_unasked(&self, saw: bool) -> bool {
        self.rules.iter().all(|(_, rule)| match rule {
            SshAgentRule::Never => true,
            SshAgentRule::Saved => saw,
            SshAgentRule::Ask | SshAgentRule::Session => false,
        })
    }

    /// 「세션 동안」 으로 허락할 수 있으면 그 서버의 열쇠: 이 흐름이 하는 일이 한 서버의 명령과 읽기뿐이고, 그 서버가 그 방식일 때.
    pub fn session_server(&self) -> Option<String> {
        if self.writes() || self.commands() || self.needs_approval() {
            return None;
        }
        if self.rules.iter().any(|(_, r)| *r != SshAgentRule::Session) {
            return None;
        }
        let all = self.all();
        let mut keys = all.iter().filter_map(|p| match p.planned {
            PlannedStep::Ssh(ssh) => Some(ssh.session_key()),
            _ => None,
        });
        let first = keys.next()?;
        keys.all(|k| k == first).then_some(first)
    }

    pub fn rules(&self) -> &[(String, SshAgentRule)] {
        &self.rules
    }

    /// 사람이 이름을 쳐야 하는 연결 — 운영 연결의 파괴적인 문장(콘솔과 같은 규칙).
    pub fn names_to_type(&self) -> BTreeSet<String> {
        self.all()
            .iter()
            .filter_map(|p| match p.planned {
                PlannedStep::Query { statement: s, .. }
                    if s.is_production() && s.is_destructive() =>
                {
                    Some(s.connection_name().to_owned())
                }
                _ => None,
            })
            .collect()
    }

    /// 운영 연결을 묻고 쓰는 에이전트의 증거가 있는가.
    pub fn needs_approval(&self) -> bool {
        self.any(|s| matches!(s, PlannedStep::Query { grant, .. } if grant.needs_approval()))
    }

    pub fn approve(&mut self, approved: &Approved) {
        self.body.each_mut(&mut |step| {
            if let PlannedStep::Query { grant, .. } = step {
                grant.approve(approved);
            }
        });
    }

    /// 사람에게 보일 내용 전부, 도는 차례로. 부르는 흐름의 단계는 그것을 부르는 단계의 바로 뒤에 온다.
    pub fn changes(&self) -> Vec<PlanChange> {
        let mut out = Vec::new();
        if !self.inputs.is_empty() {
            let values = self.inputs.iter();
            out.push(PlanChange::FlowInputs {
                values: values
                    .map(|(name, value)| FlowValue {
                        name: name.clone(),
                        value: plain(value),
                    })
                    .collect(),
            });
        }
        for placed in self.all() {
            let step = placed.step;
            let mut change = FlowStepChange {
                id: step.id.clone(),
                name: step.title().to_owned(),
                step_kind: step.kind.type_name().to_owned(),
                when: step.when.as_ref().map(ToString::to_string),
                retry: step.retry,
                inside: placed.inside,
                ..FlowStepChange::default()
            };
            let mut sql = None;
            match (&step.kind, placed.planned) {
                (StepKind::Query(q), PlannedStep::Query { statement, .. }) => {
                    change.writes = q.write;
                    change.batch = q.batch.as_ref().map(ToString::to_string);
                    change.expect_rows =
                        q.expect_rows.map(|n| u32::try_from(n).unwrap_or(u32::MAX));
                    change.params = written(&q.params);
                    sql = Some(statement.change());
                }
                (StepKind::Command(c), PlannedStep::Command(command)) => {
                    change.command = Some(FlowCommandChange {
                        stdin: c.stdin.as_ref().map(ToString::to_string),
                        ..command_change(command, None)
                    });
                }
                (StepKind::Ssh(_), PlannedStep::Ssh(ssh)) => change.ssh = Some(ssh.shown(None)),
                (StepKind::Flow(call), _) => {
                    change.flow = Some(call.flow.clone());
                    change.params = written(&call.inputs);
                }
                (StepKind::Confirm(c), _) => {
                    change.message = Some(c.message.clone());
                    change.show = c.show.iter().map(ToString::to_string).collect();
                }
                // 계획은 단계의 종류대로 만든다([`Flows::plan`]).
                _ => {}
            }
            out.push(PlanChange::FlowStep(Box::new(change)));
            out.extend(sql);
        }
        out
    }
}

/// 적힌 그대로의 이름과 값.
fn written(params: &BTreeMap<String, Param>) -> Vec<FlowValue> {
    params
        .iter()
        .map(|(name, param)| FlowValue {
            name: name.clone(),
            value: match param {
                Param::Template(t) => t.to_string(),
                Param::Literal(v) => v.to_string(),
            },
        })
        .collect()
}

/// 글이면 그대로, 나머지는 JSON.
fn plain(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// 명령의 내용. `filled` 가 있으면 푼 인자와 환경이다.
fn command_change(command: &StepCommand, filled: Option<&CommandCall>) -> FlowCommandChange {
    let s = command.shown();
    let args = match filled {
        Some(call) if !call.args.is_empty() => call.args.clone(),
        _ => s.argv.iter().skip(1).cloned().collect(),
    };
    let env = s.env.iter().map(|var| FlowValue {
        name: var.name.clone(),
        value: match filled.and_then(|c| c.env.get(&var.name)) {
            Some(value) => shown::env_value(&var.name, value),
            None => var.value.clone(),
        },
    });
    FlowCommandChange {
        program: s.argv.first().cloned().unwrap_or_default(),
        args,
        folder: s.cwd.clone(),
        profile: s.profile.clone(),
        env: env.collect(),
        env_files: s
            .env_files
            .iter()
            .map(|f| FlowValue {
                name: f.path.clone(),
                value: f.sha256.clone(),
            })
            .collect(),
        runs: s.definition.clone(),
        stdin: filled.and_then(|c| c.stdin.clone()),
        may_download: s.may_download,
        secret_looking: s.secret_looking,
    }
}

/// Something a running flow asks the person.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowAsk {
    pub ask_id: String,
    /// Digest of what is shown. The answer has to carry it.
    pub hash: String,
    pub step: String,
    pub step_name: String,
    pub kind: FlowAskKind,
    pub message: Option<String>,
    /// Values a `confirm` step shows.
    pub items: Vec<FlowAskItem>,
    /// The command as it will run.
    pub command: Option<FlowCommandChange>,
    /// The command as it will be sent to the server.
    #[serde(default)]
    pub ssh: Option<FlowSshChange>,
    /// Unix milliseconds. It is refused after this.
    #[specta(type = pw_rpc::JsNumber)]
    pub expires_at: u64,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum FlowAskKind {
    /// A `confirm` step.
    Confirm,
    /// A command that an agent's flow filled with values of earlier steps.
    Command,
    /// The same for a command sent to a server. For a production server also in a flow the person started.
    Ssh,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowAskItem {
    pub label: String,
    pub text: String,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum FlowState {
    Running,
    /// Waits for the person's answer (`ask`).
    Asking,
    Done,
    Failed,
    Stopped,
    /// The last step may or may not have happened. Nothing is tried again.
    Unknown,
}

impl FlowState {
    fn ended(self) -> bool {
        !matches!(self, Self::Running | Self::Asking)
    }
}

/// A flow that runs or ran in this app run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowStatus {
    pub run_id: String,
    pub flow_id: String,
    pub state: FlowState,
    /// In the order of the file. The steps of a flow that a step calls come right after it.
    pub steps: Vec<StepReport>,
    /// Steps that did not run again, with the results of the run this one goes on from.
    #[serde(default)]
    pub kept: Vec<String>,
    /// It can go on from where it stopped (`flow.resumePlan`).
    #[serde(default)]
    pub resumable: bool,
    pub ask: Option<FlowAsk>,
    /// Values of `[outputs]`, kept in memory only.
    #[specta(type = Option<pw_rpc::JsonValue>)]
    pub outputs: Option<Value>,
    pub error: Option<String>,
}

/// 화면에 보이는 결과의 상한. 뒤 단계가 쓰는 값은 자르지 않는다 — 이것은 사람이 볼 앞부분이다.
const SHOWN_ROWS: usize = 200;
const SHOWN_BYTES: usize = 256 * 1024;

/// The beginning of what a step gave. Kept in memory only.
#[derive(
    Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowStepResult {
    /// Rows of a query, or items of a list of objects that a command wrote.
    #[specta(type = Option<Vec<pw_rpc::JsonValue>>)]
    pub rows: Option<Vec<Value>>,
    /// Text a command wrote.
    pub text: Option<String>,
    /// There was more than this.
    pub cut: bool,
}

impl FlowStepResult {
    fn of(value: &Value) -> Option<Self> {
        let list = |rows: &[Value]| {
            let mut bytes = 0;
            let shown: Vec<Value> = rows
                .iter()
                .take(SHOWN_ROWS)
                .take_while(|row| {
                    bytes += row.to_string().len();
                    bytes <= SHOWN_BYTES
                })
                .cloned()
                .collect();
            Self {
                cut: shown.len() < rows.len(),
                rows: Some(shown),
                text: None,
            }
        };
        let text = |all: &str| {
            let end = (0..=all.len().min(SHOWN_BYTES))
                .rev()
                .find(|i| all.is_char_boundary(*i))
                .unwrap_or(0);
            Self {
                rows: None,
                text: Some(all[..end].to_owned()),
                cut: end < all.len(),
            }
        };
        if let Some(Value::Array(rows)) = value.get("rows") {
            return Some(list(rows));
        }
        match value.get("json") {
            Some(Value::Array(items)) if items.iter().all(Value::is_object) => {
                return Some(list(items));
            }
            Some(json) => {
                return Some(text(
                    &serde_json::to_string_pretty(json).unwrap_or_default(),
                ));
            }
            None => {}
        }
        value.get("text").and_then(Value::as_str).map(text)
    }
}

/// Flows that wait for the person, in every project. Names and time limits only.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowWaiting {
    pub items: Vec<FlowWaitingItem>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowWaitingItem {
    pub run_id: String,
    pub project_id: String,
    pub name: String,
    pub step_name: String,
    pub kind: FlowAskKind,
    pub by_agent: bool,
    #[specta(type = pw_rpc::JsNumber)]
    pub expires_at: u64,
}

/// 도는(돈) 흐름 하나.
struct Live {
    run_id: String,
    target: Target,
    project_id: String,
    name: String,
    by_agent: bool,
    /// 끝난 단계의 결과 앞부분. 메모리에만 있고 창만 읽는다([`Flows::result`]).
    results: Mutex<BTreeMap<String, FlowStepResult>>,
    /// 이을 수 있는 앞 결과. 상태가 끝으로 바뀌기 전에 놓인다([`Flows::end`]).
    kept: Mutex<Later>,
    status: Mutex<(FlowStatus, Option<oneshot::Sender<bool>>)>,
}

impl Live {
    /// 끝난 실행의 앞 결과. 도는 중이면 놓였어도 `None` 이다. 두 잠금을 함께 잡지 않으므로 상태를 먼저 읽는다 — 끝난 상태를 본 뒤에는
    /// 결과가 이미 놓여 있다.
    fn kept_at_end(&self) -> Option<MutexGuard<'_, Later>> {
        let state = lock(&self.status).0.state;
        state.ended().then(|| lock(&self.kept))
    }

    fn not_ended() -> RpcError {
        RpcError::new(code::CONFLICT, "this run has not ended yet")
    }

    /// 이을 계획이 쓸 앞 결과. 버렸거나 이을 것이 없으면 `None`.
    fn later(&self) -> Result<Option<Box<Kept>>, RpcError> {
        match &*self.kept_at_end().ok_or_else(Self::not_ended)? {
            Later::Kept(kept) => Ok(Some(kept.clone())),
            _ => Ok(None),
        }
    }

    /// 앞 결과를 가져간다. 먼저 온 것만 받는다.
    fn take_later(&self) -> Result<Box<Kept>, RpcError> {
        let mut kept = self.kept_at_end().ok_or_else(Self::not_ended)?;
        match std::mem::replace(&mut *kept, Later::Gone) {
            Later::Kept(k) => Ok(k),
            other => {
                *kept = other;
                Err(RpcError::new(
                    code::CONFLICT,
                    "this run was resumed already, or its results are gone",
                ))
            }
        }
    }
}

/// 끝난 뒤 이을 수 있는가.
enum Later {
    /// 아직 돈다.
    Running,
    Kept(Box<Kept>),
    /// 버렸거나 이을 것이 없다. 도는 중에 버리면 끝나도 남기지 않는다.
    Gone,
}

/// 이어서 하는 실행이 앞 실행에서 받는 것.
struct Resumed {
    run_id: String,
    reports: Vec<StepReport>,
    results: BTreeMap<String, FlowStepResult>,
}

struct FlowRun(CancellationToken);

impl RunKind for FlowRun {
    fn kind(&self) -> &'static str {
        KIND
    }

    fn stop(&self) {
        self.0.cancel();
    }
}

impl Flows {
    pub fn new(sessions: Arc<DbSessions>, runs: Runs) -> Self {
        Self::with_answer_wait(sessions, runs, ANSWER_WAIT)
    }

    /// 시험이 답을 기다리는 시간을 줄인다.
    #[doc(hidden)]
    pub fn with_answer_wait(sessions: Arc<DbSessions>, runs: Runs, answer_wait: Duration) -> Self {
        Self {
            inner: Arc::new(Inner {
                sessions,
                runs,
                host: OnceLock::new(),
                live: Mutex::default(),
                next: AtomicU64::new(1),
                answer_wait,
                #[cfg(test)]
                between: Mutex::default(),
                #[cfg(test)]
                reading: Mutex::default(),
            }),
        }
    }

    /// 프로젝트 창이 닫히면 그 프로젝트의 앞 결과를 버린다.
    fn drop_with_projects(&self) {
        let flows = Arc::downgrade(&self.inner);
        self.inner.runs.on_project_closed(move |project| {
            if let Some(inner) = flows.upgrade() {
                Self { inner }.forget(|l| l.project_id == project);
            }
        });
    }

    fn forget(&self, which: impl Fn(&Live) -> bool) {
        for live in lock(&self.inner.live).iter().filter(|l| which(l)) {
            *lock(&live.kept) = Later::Gone;
        }
    }

    pub(crate) fn sessions(&self) -> &DbSessions {
        &self.inner.sessions
    }

    pub fn attach(&self, host: HostParts) {
        let _ = self.inner.host.set(host);
        self.drop_with_projects();
    }

    pub(crate) fn host(&self) -> Result<&HostParts, RpcError> {
        self.inner
            .host
            .get()
            .ok_or_else(|| RpcError::internal("the flow service is not attached to a host"))
    }

    /// 그 워크트리의 파일들(블로킹).
    pub(crate) fn store(
        &self,
        project_id: &str,
        worktree: Option<&str>,
    ) -> Result<Store, RpcError> {
        let host = self.host()?;
        let project = host
            .projects
            .get(project_id)
            .map_err(|e| RpcError::new(code::NOT_FOUND, e.to_string()))?;
        Ok(Store::new(RunConfigPlace::new(
            &host.paths,
            &project,
            worktree,
        )?))
    }

    /// 검사가 보는 것(블로킹). 신뢰하지 않은 프로젝트면 거절한다.
    pub(crate) fn project(
        &self,
        project_id: &str,
        worktree: Option<&str>,
    ) -> Result<(Store, Project), RpcError> {
        let store = self.store(project_id, worktree)?;
        let connections = self.inner.sessions.sql_connections(project_id, worktree)?;
        Ok((store.clone(), Project::new(store, connections)))
    }

    /// 저장된 흐름을 지금 읽고 푼다. 부작용이 없다 — 연결을 열지 않고 비밀도 읽지 않는다.
    pub async fn plan(
        &self,
        who: &Who,
        target: &Target,
        inputs: &Map<String, Value>,
    ) -> Result<FlowPlan, RpcError> {
        let text = {
            let (flows, target) = (self.clone(), target.clone());
            blocking(move || {
                flows
                    .store(&target.project_id, target.worktree.as_deref())?
                    .flow_text(&target.id)
            })
            .await?
        };
        self.plan_text(who, target, text, inputs).await
    }

    /// [`Self::plan`] 을 저장하지 않은 글로(`flow_preview`).
    pub(crate) async fn plan_text(
        &self,
        who: &Who,
        target: &Target,
        text: String,
        inputs: &Map<String, Value>,
    ) -> Result<FlowPlan, RpcError> {
        let (flows, w, t, given) = (self.clone(), who.clone(), target.clone(), inputs.clone());
        // 저장한 쿼리와 부르는 흐름의 글은 여기서 한 번 읽고, 뒤에서는 이 글만 쓴다.
        let (read, inputs) = blocking(move || {
            let (store, project) = flows.project(&t.project_id, t.worktree.as_deref())?;
            let read = flows.read(&w, &t, &store, &project, &t.id, text, &mut Vec::new())?;
            let inputs =
                input_values(&read.flow.inputs, &given).map_err(RpcError::invalid_params)?;
            Ok((read, inputs))
        })
        .await?;
        let mut facts = Facts {
            recordable: true,
            rules: Vec::new(),
        };
        let body = self.resolved(target, read, &mut facts).await?;
        let hash = digest(
            &json!({
                "worktree": target.worktree,
                "inputs": inputs,
                "body": body.identity(),
            })
            .to_string(),
        );
        Ok(FlowPlan {
            target: target.clone(),
            inputs,
            body,
            hash,
            recordable: facts.recordable,
            rules: facts.rules,
            done: Done::new(),
        })
    }

    /// 흐름 하나와 그것이 부르는 흐름들을 읽고 반쯤 푼다(블로킹). 검사([`Project::sound`])가 고리와 깊이를 막지만, 그 뒤에 파일이 바뀌었을 수
    /// 있어 읽으면서 다시 본다.
    #[allow(clippy::too_many_arguments)] // 되부름이 물려주는 것들이다.
    fn read(
        &self,
        who: &Who,
        target: &Target,
        store: &Store,
        project: &Project,
        id: &str,
        text: String,
        outer: &mut Vec<String>,
    ) -> Result<Read, RpcError> {
        if outer.iter().any(|o| o == id) || outer.len() > MAX_DEPTH {
            return Err(RpcError::invalid_params(format!(
                "the flow `{id}` calls itself, or the flows call each other too deep"
            )));
        }
        let flow = project.sound(Some(id), &text)?;
        outer.push(id.to_owned());
        let steps = flow
            .steps
            .iter()
            .map(|step| self.half(who, target, store, project, id, step, outer))
            .collect::<Result<Vec<_>, _>>()?;
        outer.pop();
        Ok(Read {
            id: id.to_owned(),
            text,
            flow,
            steps,
        })
    }

    /// 연결의 대상까지 푼다. 연결을 열지는 않는다.
    fn resolved<'a>(
        &'a self,
        target: &'a Target,
        read: Read,
        facts: &'a mut Facts,
    ) -> BoxFuture<'a, Result<Body, RpcError>> {
        Box::pin(async move {
            let mut steps = Vec::with_capacity(read.steps.len());
            let mut identity = Vec::with_capacity(read.steps.len());
            for half in read.steps {
                let (step, id) = match half {
                    Half::Query {
                        grant,
                        sql,
                        write,
                        connection,
                    } => {
                        let at = StepTarget {
                            worktree: target.worktree.clone(),
                            connection,
                        };
                        let sessions = &self.inner.sessions;
                        let statement = sessions.plan_step(&grant, at, sql, write).await?;
                        let id = statement.identity();
                        (
                            PlannedStep::Query {
                                grant: Box::new(grant),
                                statement: Box::new(statement),
                            },
                            id,
                        )
                    }
                    Half::Command(command) => {
                        let id = command.identity();
                        facts.recordable &= id.recordable;
                        (PlannedStep::Command(command), json!(id.hash))
                    }
                    Half::Ssh { step, rule } => {
                        facts.recordable &= step.identity().recordable;
                        if let Some(rule) = rule {
                            facts.rules.push((step.host().to_owned(), rule));
                        }
                        let id = json!([step.identity().hash, step.production()]);
                        (PlannedStep::Ssh(step), id)
                    }
                    Half::Confirm => (PlannedStep::Confirm, Value::Null),
                    Half::Flow(inner) => {
                        let inner = self.resolved(target, *inner, &mut *facts).await?;
                        let id = inner.identity();
                        (PlannedStep::Flow(Box::new(inner)), id)
                    }
                };
                steps.push(step);
                identity.push(id);
            }
            Ok(Body {
                id: read.id,
                text: read.text,
                flow: read.flow,
                steps,
                identity,
            })
        })
    }

    #[allow(clippy::too_many_arguments)] // [`Self::read`] 와 같다.
    fn half(
        &self,
        who: &Who,
        target: &Target,
        store: &Store,
        project: &Project,
        flow: &str,
        step: &Step,
        outer: &mut Vec<String>,
    ) -> Result<Half, RpcError> {
        let worktree = target.worktree.as_deref();
        let key = format!("{}:{}", seen_key(flow), step.id);
        Ok(match &step.kind {
            StepKind::Query(q) => Half::Query {
                grant: self.grant(who, target, &q.connection)?,
                sql: query_text(q, store)?,
                write: q.write,
                connection: q.connection.clone(),
            },
            StepKind::Command(c) => {
                let source = source(step.title(), c);
                let command =
                    self.inner
                        .runs
                        .plan_step(&target.project_id, worktree, &key, &source)?;
                Half::Command(Box::new(command))
            }
            StepKind::Ssh(s) => {
                let source = ssh_source(step.title(), s);
                let ssh = self.inner.runs.plan_ssh_step(
                    &target.project_id,
                    worktree,
                    &key,
                    &source,
                    step.timeout,
                )?;
                // 에이전트에게 닫힌 서버와 운영 서버는 여기서 거절한다 — 묻기 전이고, 도는 중에 닫아도 다음 단계 앞에서 걸린다.
                let rule = match who {
                    Who::Agent { .. } => Some(ssh.agent_rule()?),
                    Who::Window(_) => None,
                };
                Half::Ssh {
                    step: Box::new(ssh),
                    rule,
                }
            }
            StepKind::Flow(call) => {
                let text = store.flow_text(&call.flow)?;
                let inner = self.read(who, target, store, project, &call.flow, text, outer)?;
                Half::Flow(Box::new(inner))
            }
            StepKind::Confirm(_) => Half::Confirm,
        })
    }

    /// 그 연결의 증거. 에이전트면 운영 표시와 「사람이 연 연결」 을 본다.
    fn grant(&self, who: &Who, target: &Target, connection: &str) -> Result<DbGrant, RpcError> {
        match who {
            Who::Window(grant) => Ok(grant.clone()),
            Who::Agent { scope, session } => {
                let agent = agent_grant(scope, &self.host()?.projects, &target.project_id)?;
                db_grant_for_agent(
                    &self.inner.sessions,
                    &agent,
                    *session,
                    target.worktree.as_deref(),
                    connection,
                    None,
                )
            }
        }
    }

    /// 판정(창의 확인이나 에이전트의 승인)을 지난 계획을 실행 하나로 띄운다. 판정은 부르는 쪽이 한다. 같은 흐름의 앞 결과는 버린다.
    pub(crate) fn start(
        &self,
        plan: FlowPlan,
        who: Who,
        launched_by: LaunchedBy,
    ) -> Result<RunInfo, RpcError> {
        let target = plan.target.clone();
        let info = self.launch(plan, who, launched_by, None)?;
        self.forget(|l| l.target == target && l.run_id != info.run_id);
        Ok(info)
    }

    fn launch(
        &self,
        plan: FlowPlan,
        who: Who,
        launched_by: LaunchedBy,
        resumed: Option<Resumed>,
    ) -> Result<RunInfo, RpcError> {
        let cancel = CancellationToken::new();
        let (id, started) = oneshot::channel::<Arc<Live>>();
        let flow = plan.flow();
        let new = NewRun {
            project_id: plan.target.project_id.clone(),
            config: seen_key(&plan.target.id),
            name: flow.name.clone(),
            launched_by,
            worktree: plan.target.worktree.clone(),
            cwd: None,
            profile: None,
            relaunch: Relaunch::None,
            size: DEFAULT_SIZE,
            restart_of: resumed.as_ref().map(|r| r.run_id.clone()),
            meta: RunMeta {
                name: Some(flow.name.clone()),
                config_type: Some(KIND.to_owned()),
                ready: None,
                content: Some(plan.hash.clone()),
                // 로그에는 단계의 이름과 수뿐이라 가릴 것이 없다.
                secrets: RunSecrets {
                    saved: Some(Default::default()),
                    read: Default::default(),
                },
            },
        };
        let (old, results) = match resumed {
            Some(r) => (r.reports, r.results),
            None => Default::default(),
        };
        let steps = nested_reports(&plan.body, "")
            .into_iter()
            .map(|new| {
                let kept = finished_in(&plan.done, &new.id);
                old.iter()
                    .find(|r| kept && r.id == new.id)
                    .cloned()
                    .unwrap_or(new)
            })
            .collect();
        let status = FlowStatus {
            run_id: String::new(),
            flow_id: plan.target.id.clone(),
            state: FlowState::Running,
            steps,
            kept: plan.done.keys().cloned().collect(),
            resumable: false,
            ask: None,
            outputs: None,
            error: None,
        };
        let target = plan.target.clone();
        let name = flow.name.clone();
        let by_agent = matches!(who, Who::Agent { .. });
        let (flows, stop) = (self.clone(), cancel.clone());
        let info = self.inner.runs.start_kind(new, move |output| {
            tokio::spawn(async move {
                // 실행 번호를 받은 뒤에 시작한다. 못 받으면 실행이 표에 들지 못한 것이다.
                if let Ok(live) = started.await {
                    flows.drive(plan, who, live, output, cancel).await;
                }
            });
            Ok(Arc::new(FlowRun(stop)) as Arc<dyn RunKind>)
        })?;
        let live = Arc::new(Live {
            run_id: info.run_id.clone(),
            project_id: target.project_id.clone(),
            target,
            name,
            by_agent,
            results: Mutex::new(results),
            kept: Mutex::new(Later::Running),
            status: Mutex::new((
                FlowStatus {
                    run_id: info.run_id.clone(),
                    ..status
                },
                None,
            )),
        });
        {
            let mut kept = lock(&self.inner.live);
            kept.push_back(Arc::clone(&live));
            while kept.len() > KEPT {
                // 도는 것은 버리지 않는다.
                let Some(at) = kept.iter().position(|l| lock(&l.status).0.state.ended()) else {
                    break;
                };
                kept.remove(at);
            }
        }
        let _ = id.send(live);
        Ok(info)
    }

    async fn drive(
        &self,
        plan: FlowPlan,
        who: Who,
        live: Arc<Live>,
        output: RunOutput,
        cancel: CancellationToken,
    ) {
        let total = plan.flow().steps.len();
        let kept = match plan.done.len() {
            0 => String::new(),
            n => format!(", {n} results kept from an earlier run"),
        };
        output
            .write(format!("{} — {total} steps{kept}\r\n", one_line(&plan.flow().name)).as_bytes());
        let mut machine = Machine {
            flows: self.clone(),
            who,
            live: Arc::clone(&live),
            output,
            cancel: cancel.clone(),
            path: Vec::new(),
            prefix: String::new(),
            collected: Arc::new(Mutex::new(Collected::of(plan.done.clone()))),
            unknown: Arc::default(),
            plan: Arc::new(plan),
        };
        let plan = Arc::clone(&machine.plan);
        let given = Given {
            inputs: &plan.inputs,
            unseen: &BTreeSet::new(),
            done: &level(&plan.done, ""),
        };
        let end = run(&plan.body.flow, given, &mut machine, &cancel).await;
        let mut exit = RunExit {
            code: Some(1),
            ..RunExit::default()
        };
        let (state, outputs, error) = match end {
            FlowEnd::Done { outputs } => {
                exit.code = Some(0);
                (FlowState::Done, Some(Value::Object(outputs)), None)
            }
            FlowEnd::Failed { message, .. } => (FlowState::Failed, None, Some(message)),
            FlowEnd::Stopped => (FlowState::Stopped, None, None),
            FlowEnd::Unknown {
                message, reason, ..
            } => {
                // 끝 코드를 적으면 실패나 성공으로 읽힌다.
                exit = RunExit {
                    code: None,
                    signal: None,
                    remote: Some(RunRemoteEnd {
                        reason: RunRemoteReason::ConnectionLost,
                        may_still_run: reason == StepReason::MayStillRun,
                        started: None,
                        connect_timed_out: false,
                    }),
                };
                (FlowState::Unknown, None, Some(message))
            }
        };
        let collected = std::mem::take(&mut *lock(&machine.collected));
        let unknown = lock(&machine.unknown).take();
        let later = (state != FlowState::Done)
            .then(|| {
                Kept::new(
                    collected,
                    plan.prints(),
                    plan.inputs.clone(),
                    unknown,
                    now(),
                )
            })
            .flatten();
        self.end(&live, later, state, outputs, error);
        let word = match state {
            FlowState::Done => "done",
            FlowState::Stopped => "stopped",
            FlowState::Unknown => "unknown: the last step may or may not have happened",
            _ => "failed",
        };
        machine.output.write(format!("{word}\r\n").as_bytes());
        self.changed(&live);
        machine.output.exited(exit);
    }

    /// 앞 결과를 먼저 두고 상태를 끝으로 바꾼다. 거꾸로면 끝났는데 이을 수 없다고 답하는 틈이 생긴다.
    fn end(
        &self,
        live: &Live,
        later: Option<Kept>,
        state: FlowState,
        outputs: Option<Value>,
        error: Option<String>,
    ) {
        self.keep(live, later);
        #[cfg(test)]
        if let Some(between) = lock(&self.inner.between).as_ref() {
            between();
        }
        let mut status = lock(&live.status);
        status.0.state = state;
        status.0.outputs = outputs;
        status.0.error = error;
        status.0.ask = None;
        status.1 = None;
    }

    /// 앞 결과를 둔다. 도는 사이에 버리라고 했으면 두지 않고, 모두 합쳐 상한을 넘으면 오래된 것부터 버린다.
    fn keep(&self, live: &Live, later: Option<Kept>) {
        let all = lock(&self.inner.live);
        {
            let mut kept = lock(&live.kept);
            *kept = match (&*kept, later) {
                (Later::Running, Some(later)) => Later::Kept(Box::new(later)),
                _ => Later::Gone,
            };
        }
        let mut room = MAX_KEPT;
        for live in all.iter().rev() {
            let mut kept = lock(&live.kept);
            if let Later::Kept(k) = &*kept {
                match room.checked_sub(k.bytes) {
                    Some(left) => room = left,
                    None => *kept = Later::Gone,
                }
            }
        }
    }

    /// 멈춘 곳부터 이을 계획. 이을 수 없으면 `plan` 이 없고 까닭이 있다. 부작용이 없다.
    pub(crate) async fn plan_resume(
        &self,
        window: &DbGrant,
        run_id: &str,
    ) -> Result<Resume, RpcError> {
        let live = self.find(window.project_id(), run_id)?;
        let kept = live.later()?;
        let mut out = Resume {
            flow_id: live.target.id.clone(),
            target: live.target.clone(),
            kept: None,
            compared: Compared::default(),
            problem: None,
            message: None,
            plan: None,
        };
        let Some(kept) = kept else {
            out.problem = Some(FlowResumeProblem::Gone);
            return Ok(out);
        };
        let who = Who::Window(window.clone());
        match self.plan(&who, &live.target, &kept.inputs).await {
            Err(e) => {
                out.problem = Some(FlowResumeProblem::CannotRun);
                out.message = Some(reason(e));
            }
            Ok(mut plan) => {
                out.compared = kept.compare(&plan.prints());
                if out.compared.done_changed.is_empty() {
                    plan.done = kept.done.clone();
                    plan.hash = digest(
                        &json!([plan.hash, run_id, kept.done.keys().collect::<Vec<_>>()])
                            .to_string(),
                    );
                    out.plan = Some(plan);
                } else {
                    out.problem = Some(FlowResumeProblem::DoneChanged);
                }
            }
        }
        out.kept = Some(kept);
        Ok(out)
    }

    /// 확인을 받은 계획으로 잇는다. 실행 하나는 한 번만 잇는다 — 두 창이 함께 눌러도 먼저 온 것만 돈다.
    pub(crate) fn resume(
        &self,
        plan: FlowPlan,
        window: &DbGrant,
        run_id: &str,
        launched_by: LaunchedBy,
    ) -> Result<RunInfo, RpcError> {
        let live = self.find(window.project_id(), run_id)?;
        let taken = live.take_later()?;
        let resumed = Resumed {
            run_id: run_id.to_owned(),
            reports: lock(&live.status).0.steps.clone(),
            results: lock(&live.results).clone(),
        };
        let who = Who::Window(window.clone());
        let started = self.launch(plan, who, launched_by, Some(resumed));
        if started.is_err() {
            // 띄우지 못했으면 아무것도 돌지 않았다.
            *lock(&live.kept) = Later::Kept(taken);
        }
        self.changed(&live);
        started
    }

    fn changed(&self, live: &Live) {
        let Some(host) = self.inner.host.get() else {
            return;
        };
        let payload = FlowChanged {
            run_id: live.run_id.clone(),
        };
        let scope = Scope::Project(live.project_id.clone());
        if let Err(e) = host.bus.publish(scope, TOPIC_FLOW_CHANGED, &payload) {
            tracing::warn!(target: "pw_flow", %e, "cannot publish a flow event");
        }
    }

    fn find(&self, project_id: &str, run_id: &str) -> Result<Arc<Live>, RpcError> {
        lock(&self.inner.live)
            .iter()
            .find(|l| l.run_id == run_id && l.project_id == project_id)
            .cloned()
            .ok_or_else(|| {
                RpcError::new(
                    code::NOT_FOUND,
                    format!("run `{run_id}` is not a flow of this app run"),
                )
            })
    }

    pub(crate) fn status(&self, project_id: &str, run_id: &str) -> Result<FlowStatus, RpcError> {
        let live = self.find(project_id, run_id)?;
        // 상태를 먼저 읽는다([`Live::kept_at_end`] 와 같은 까닭).
        let status = lock(&live.status).0.clone();
        #[cfg(test)]
        if let Some(reading) = lock(&self.inner.reading).as_ref() {
            reading();
        }
        let resumable = status.state.ended() && matches!(&*lock(&live.kept), Later::Kept(_));
        Ok(FlowStatus {
            resumable,
            ..status
        })
    }

    /// 단계 하나의 결과. 창의 증거가 있어야 한다 — 결과에는 고객 정보가 들 수 있다.
    pub(crate) fn result(
        &self,
        window: &DbGrant,
        run_id: &str,
        step: &str,
    ) -> Result<Option<FlowStepResult>, RpcError> {
        if window.is_agent() {
            return Err(RpcError::new(
                code::PERMISSION_DENIED,
                "only the person sees the result of a step",
            ));
        }
        let live = self.find(window.project_id(), run_id)?;
        let result = lock(&live.results).get(step).cloned();
        Ok(result)
    }

    /// 사람의 답을 기다리는 흐름들. 이름과 시한만이다.
    pub(crate) fn waiting(&self) -> FlowWaiting {
        let live = lock(&self.inner.live);
        let items = live.iter().filter_map(|l| {
            let status = lock(&l.status);
            let ask = status.0.ask.as_ref()?;
            Some(FlowWaitingItem {
                run_id: l.run_id.clone(),
                project_id: l.project_id.clone(),
                name: l.name.clone(),
                step_name: ask.step_name.clone(),
                kind: ask.kind,
                by_agent: l.by_agent,
                expires_at: ask.expires_at,
            })
        });
        FlowWaiting {
            items: items.collect(),
        }
    }

    /// [`Self::waiting`] 이 바뀔 때마다 지금의 전부를 보낸다.
    pub(crate) async fn watch_waiting(
        &self,
        sink: pw_rpc::StreamSink<FlowWaiting>,
    ) -> Result<(), RpcError> {
        let mut changes = self
            .host()?
            .bus
            .subscribe(pw_core::Filter::all().topics([TOPIC_FLOW_CHANGED]));
        let mut sent = None;
        loop {
            let now = self.waiting();
            if sent.as_ref() != Some(&now) {
                sink.send(now.clone()).await?;
                sent = Some(now);
            }
            if changes.recv().await.is_none() {
                return Ok(());
            }
            while changes.try_recv().is_some() {}
        }
    }

    /// 물음에 답한다. `window` 는 그 프로젝트 창의 증거다 — 에이전트의 증거로는 답할 수 없다. 먼저 온 답 하나만 듣고, 보인 내용의
    /// 지문이 다르면 받지 않는다.
    pub(crate) fn answer(
        &self,
        window: &DbGrant,
        run_id: &str,
        ask_id: &str,
        hash: &str,
        allow: bool,
    ) -> Result<(), RpcError> {
        if window.is_agent() {
            return Err(RpcError::new(
                code::PERMISSION_DENIED,
                "only the person answers what a flow asks",
            ));
        }
        let live = self.find(window.project_id(), run_id)?;
        let mut status = lock(&live.status);
        let same = status
            .0
            .ask
            .as_ref()
            .is_some_and(|a| a.ask_id == ask_id && a.hash == hash);
        let sent = status
            .1
            .take_if(|_| same)
            .is_some_and(|tx| tx.send(allow).is_ok());
        if sent {
            Ok(())
        } else {
            Err(RpcError::new(
                code::CONFLICT,
                "the flow no longer waits for this answer",
            ))
        }
    }
}

/// [`Flows::plan_resume`] 의 답.
pub(crate) struct Resume {
    pub flow_id: String,
    pub target: Target,
    pub kept: Option<Box<Kept>>,
    pub compared: Compared,
    pub problem: Option<FlowResumeProblem>,
    pub message: Option<String>,
    pub plan: Option<FlowPlan>,
}

/// 읽고 반쯤 푼 흐름.
struct Read {
    id: String,
    text: String,
    flow: Flow,
    steps: Vec<Half>,
}

/// 푸는 동안 모으는 것.
struct Facts {
    recordable: bool,
    rules: Vec<(String, SshAgentRule)>,
}

fn now() -> u64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    u64::try_from(now.as_millis()).unwrap_or(u64::MAX)
}

/// 처음 상태. 부르는 흐름의 단계는 그것을 부르는 단계의 바로 뒤에 온다.
fn nested_reports(body: &Body, prefix: &str) -> Vec<StepReport> {
    let mut out = Vec::new();
    for (mut report, step) in reports(&body.flow).into_iter().zip(&body.steps) {
        report.id = joined(prefix, &report.id);
        if let PlannedStep::Ssh(ssh) = step {
            report.server = Some(ssh.host().to_owned());
        }
        let path = report.id.clone();
        out.push(report);
        if let PlannedStep::Flow(inner) = step {
            out.extend(nested_reports(inner, &path));
        }
    }
    out
}

/// 다시 하지 않는 단계이거나 그런 흐름 단계의 안인가.
fn finished_in(done: &Done, path: &str) -> bool {
    done.keys().any(|d| {
        path == d
            || path
                .strip_prefix(d.as_str())
                .is_some_and(|r| r.starts_with('/'))
    })
}

fn ssh_source<'a>(name: &'a str, step: &'a file::SshStep) -> SshStepSource<'a> {
    match &step.what {
        SshSource::Saved { config, profile } => SshStepSource::Saved {
            config,
            profile: profile.as_deref(),
        },
        SshSource::Script {
            host,
            script,
            args,
            env,
        } => SshStepSource::Script {
            name,
            host,
            script,
            args: args.iter().map(ToString::to_string).collect(),
            env: env
                .iter()
                .map(|(name, value)| (name.clone(), value.to_string()))
                .collect(),
        },
    }
}

enum Half {
    Query {
        grant: DbGrant,
        sql: String,
        write: bool,
        connection: String,
    },
    Command(Box<StepCommand>),
    Ssh {
        step: Box<SshStep>,
        /// 에이전트가 띄우면 그 서버의 승인 방식.
        rule: Option<SshAgentRule>,
    },
    Confirm,
    Flow(Box<Read>),
}

fn query_text(q: &QueryStep, store: &Store) -> Result<String, RpcError> {
    match &q.sql {
        SqlSource::Text(sql) => Ok(sql.clone()),
        SqlSource::Saved(id) => store
            .query_text(id)
            .and_then(|text| crate::query_file::parse(id, &text))
            .map(|q| q.sql)
            .map_err(RpcError::invalid_params),
    }
}

fn source<'a>(name: &'a str, step: &'a CommandStep) -> StepSource<'a> {
    match &step.what {
        CommandSource::Saved { config, profile } => StepSource::Saved {
            config,
            profile: profile.as_deref(),
        },
        CommandSource::Program {
            program,
            args,
            env,
            cwd,
        } => StepSource::Program {
            name,
            program,
            args: args.iter().map(ToString::to_string).collect(),
            env: env
                .iter()
                .map(|(name, value)| (name.clone(), value.to_string()))
                .collect::<BTreeMap<_, _>>(),
            cwd: cwd.as_deref(),
        },
    }
}

/// 사람에게 물을 때의 값. 목록은 항목마다 한 줄이다.
fn listed(value: &Value) -> String {
    match value {
        Value::Array(items) if !items.is_empty() => {
            let lines: Vec<String> = items.iter().map(|i| format!("  {i}")).collect();
            format!("[\n{}\n]", lines.join(",\n"))
        }
        _ => plain(value),
    }
}

/// 이름의 제어 문자가 로그의 줄을 흉내 내지 못하게.
fn one_line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

/// [`Machine::ask`] 가 보이는 것.
enum Asked {
    Confirm(Option<String>, Vec<FlowAskItem>),
    Command(Box<FlowCommandChange>),
    Ssh(Box<FlowSshChange>),
}

struct Machine {
    flows: Flows,
    plan: Arc<FlowPlan>,
    who: Who,
    live: Arc<Live>,
    output: RunOutput,
    cancel: CancellationToken,
    /// 이 흐름을 부르는 단계들의 번호와 자리. 맨 바깥이면 비었다.
    path: Vec<usize>,
    prefix: String,
    collected: Arc<Mutex<Collected>>,
    /// 되었는지 모르는 단계.
    unknown: Arc<Mutex<Option<String>>>,
}

impl Machine {
    fn body(&self) -> &Body {
        self.plan.body.at(&self.path)
    }

    /// SSH 단계가 연결을 기다리는 상태를 그 단계의 상태에 적는 것.
    fn phases(&self, step: usize) -> impl FnMut(Option<RunPhase>) + Send + 'static {
        let id = joined(&self.prefix, &self.body().flow.steps[step].id);
        let (flows, live) = (self.flows.clone(), Arc::clone(&self.live));
        move |phase| {
            if let Some(kept) = lock(&live.status).0.steps.iter_mut().find(|s| s.id == id) {
                kept.phase = phase;
            }
            flows.changed(&live);
        }
    }

    /// 묻고 기다린다. 멈춤 · 시한도 여기서 끝난다.
    async fn ask(
        &mut self,
        at: usize,
        what: Asked,
        timeout: Option<Duration>,
    ) -> Result<(), StepFailure> {
        let step = &self.body().flow.steps[at];
        let id = joined(&self.prefix, &step.id);
        let (kind, message, items, command, ssh) = match what {
            Asked::Confirm(message, items) => (FlowAskKind::Confirm, message, items, None, None),
            Asked::Command(c) => (FlowAskKind::Command, None, Vec::new(), Some(*c), None),
            Asked::Ssh(c) => (FlowAskKind::Ssh, None, Vec::new(), None, Some(*c)),
        };
        let wait = timeout.unwrap_or(self.flows.inner.answer_wait);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let ask = FlowAsk {
            ask_id: self
                .flows
                .inner
                .next
                .fetch_add(1, Ordering::Relaxed)
                .to_string(),
            hash: digest(&json!([id, kind, message, items, command, ssh]).to_string()),
            step: id,
            step_name: step.title().to_owned(),
            kind,
            message,
            items,
            command,
            ssh,
            expires_at: u64::try_from((now + wait).as_millis()).unwrap_or(u64::MAX),
        };
        let (tx, rx) = oneshot::channel();
        {
            let mut status = lock(&self.live.status);
            status.0.state = FlowState::Asking;
            status.0.ask = Some(ask);
            status.1 = Some(tx);
        }
        self.flows.changed(&self.live);
        // 묻는 사이에 흐름이 바뀌면 답을 기다리지 않는다 — 사람이 옛 내용을 보고 있다.
        let (flows, plan, who) = (self.flows.clone(), Arc::clone(&self.plan), self.who.clone());
        let changed = async move {
            loop {
                tokio::time::sleep(ASK_LOOK).await;
                if let Err(why) = still_same(&flows, &plan, &who).await {
                    return why;
                }
            }
        };
        let answer = tokio::select! {
            biased;
            () = self.cancel.cancelled() => Err(StepFailure::Stopped),
            why = changed => Err(StepFailure::Changed(why)),
            answer = tokio::time::timeout(wait, rx) => match answer {
                Ok(Ok(true)) => Ok(()),
                Ok(_) => Err(StepFailure::Refused("the person refused it".to_owned())),
                Err(_) => Err(StepFailure::Unanswered),
            },
        };
        {
            let mut status = lock(&self.live.status);
            status.0.state = FlowState::Running;
            status.0.ask = None;
            status.1 = None;
        }
        self.flows.changed(&self.live);
        answer
    }
}

/// 허락받은 내용이 지금도 그대로인가. 아니면 까닭.
async fn still_same(flows: &Flows, plan: &FlowPlan, who: &Who) -> Result<(), String> {
    let now = flows
        .plan(who, &plan.target, &plan.inputs)
        .await
        .map_err(|e| format!("the flow can no longer run: {}", reason(e)))?;
    if now.rules != plan.rules {
        return Err(
            "how a server asks about commands of agents changed while the flow was running"
                .to_owned(),
        );
    }
    if now.body.identity() == plan.body.identity() {
        Ok(())
    } else {
        Err("the flow, or something it uses, changed while it was running".to_owned())
    }
}

fn db_failure(e: StepError) -> StepFailure {
    match e {
        StepError::Failed(why) => StepFailure::failed(why),
        StepError::Connect(ref why) => StepFailure::Failed {
            message: e.to_string(),
            exit_code: None,
            kind: FailureKind::Connection(why.clone()),
        },
        StepError::RowsDiffer {
            item,
            expected,
            got,
        } => StepFailure::Failed {
            message: e.to_string(),
            exit_code: None,
            kind: FailureKind::RowsDiffer(RowsDiffer {
                item,
                expected,
                got,
            }),
        },
        StepError::Cancelled => StepFailure::Stopped,
        StepError::TimedOut => StepFailure::TimedOut,
        StepError::CommitUnknown(_) => StepFailure::Unknown {
            message: e.to_string(),
            reason: StepReason::CommitUnknown,
        },
    }
}

impl Machinery for Machine {
    async fn unchanged(&mut self) -> Result<(), String> {
        still_same(&self.flows, &self.plan, &self.who).await
    }

    async fn query(
        &mut self,
        step: usize,
        call: QueryCall,
        timeout: Option<Duration>,
    ) -> Result<QueryDone, StepFailure> {
        let PlannedStep::Query { grant, statement } = &self.body().steps[step] else {
            return Err(StepFailure::Final("the step is not a query".to_owned()));
        };
        let sessions = &self.flows.inner.sessions;
        if statement.is_write() {
            let expect = match &self.body().flow.steps[step].kind {
                StepKind::Query(q) => q.expect_rows,
                _ => None,
            };
            return sessions
                .write_step(grant, statement, &call.items, expect, timeout, &self.cancel)
                .await
                .map(QueryDone::Changed)
                .map_err(db_failure);
        }
        read(sessions, grant, statement, &call, timeout, &self.cancel).await
    }

    async fn command(
        &mut self,
        step: usize,
        call: CommandCall,
        timeout: Option<Duration>,
    ) -> Result<CommandDone, StepFailure> {
        let plan = Arc::clone(&self.plan);
        let PlannedStep::Command(command) = &plan.body.at(&self.path).steps[step] else {
            return Err(StepFailure::Final("the step is not a command".to_owned()));
        };
        if call.from_steps && matches!(self.who, Who::Agent { .. }) {
            let filled = command_change(command, Some(&call));
            self.ask(step, Asked::Command(Box::new(filled)), None)
                .await?;
            // 답을 기다리는 사이에 바뀌었을 수 있다.
            self.unchanged().await.map_err(StepFailure::Changed)?;
        }
        let secrets = command.secrets();
        let piped = command
            .command(
                (&call.args, &call.env),
                call.stdin.map(String::into_bytes),
                MAX_BYTES,
                timeout,
            )
            .map_err(|e| StepFailure::Final(reason(e)))?;
        let done = piped
            .run(&self.cancel)
            .await
            .map_err(|e| StepFailure::Final(format!("the command could not start: {e}")))?;
        match done.end {
            PipedEnd::Exited(Some(0)) => Ok(CommandDone {
                exit_code: 0,
                stdout: done.stdout,
            }),
            PipedEnd::Exited(code) => Err(exited(code, &secrets, &done.stderr_tail)),
            PipedEnd::TimedOut => Err(StepFailure::TimedOut),
            PipedEnd::Cancelled => Err(StepFailure::Stopped),
            PipedEnd::OutputTooLarge => Err(too_much()),
            PipedEnd::OutputHeldOpen => Err(StepFailure::failed(
                "the command ended, but something it started still holds its output",
            )),
        }
    }

    async fn ssh(
        &mut self,
        step: usize,
        call: CommandCall,
        _: Option<Duration>,
    ) -> Result<CommandDone, StepFailure> {
        let plan = Arc::clone(&self.plan);
        let PlannedStep::Ssh(ssh) = &plan.body.at(&self.path).steps[step] else {
            return Err(StepFailure::Final("the step is not an ssh step".to_owned()));
        };
        let filled = (call.args.as_slice(), &call.env);
        // 시작할 때 사람이 본 것은 적힌 글뿐이다. 운영 서버는 사람이 띄운 흐름에서도 보내는 그대로를 보인다.
        if call.from_steps && (matches!(self.who, Who::Agent { .. }) || ssh.production()) {
            let shown = Box::new(ssh.shown(Some(filled)));
            self.ask(step, Asked::Ssh(shown), None).await?;
            // 답을 기다리는 사이에 바뀌었을 수 있다.
            self.unchanged().await.map_err(StepFailure::Changed)?;
        }
        let secrets = ssh.secrets(filled);
        let done = ssh
            .run(filled, MAX_BYTES, &self.cancel, self.phases(step))
            .await
            .map_err(|e| StepFailure::Final(reason(e)))?;
        match done.end {
            SshEnd::Exited { .. } if done.too_large => Err(too_much()),
            SshEnd::Exited { code: 0 } => Ok(CommandDone {
                exit_code: 0,
                stdout: done.stdout,
            }),
            SshEnd::Exited { code } => Err(exited(Some(code), &secrets, &done.stderr_tail)),
            SshEnd::NotConnected { message, timed_out } => Err(StepFailure::Failed {
                message: format!("the server `{}` could not be reached", ssh.host()),
                exit_code: None,
                kind: match timed_out {
                    Some(limit) => FailureKind::ConnectTimedOut {
                        limit,
                        // 첫 줄은 까닭이 이미 말한다. ssh 가 남긴 글만 보인다.
                        said: message
                            .split_once('\n')
                            .map(|(_, said)| said.trim().to_owned())
                            .unwrap_or_default(),
                    },
                    None => FailureKind::Server(message),
                },
            }),
            SshEnd::NotStarted => Err(StepFailure::NotStarted),
            SshEnd::Stopped {
                confirmed: false, ..
            }
            | SshEnd::Lost => Err(StepFailure::Unknown {
                message: format!(
                    "the command may still run on `{}`: Pitwall could not confirm how it ended",
                    ssh.host()
                ),
                reason: StepReason::MayStillRun,
            }),
            SshEnd::Stopped { .. } if done.too_large => Err(too_much()),
            SshEnd::Stopped {
                timed_out: true, ..
            } => Err(StepFailure::TimedOut),
            SshEnd::Stopped { .. } => Err(StepFailure::Stopped),
        }
    }

    fn flow(
        &mut self,
        step: usize,
        call: FlowCall,
    ) -> BoxFuture<'_, Result<Map<String, Value>, StepFailure>> {
        Box::pin(async move {
            let plan = Arc::clone(&self.plan);
            let mut path = self.path.clone();
            path.push(step);
            let prefix = joined(&self.prefix, &self.body().flow.steps[step].id);
            let inner = plan.body.at(&path);
            // 앞 단계의 값은 여기서야 안다 — 꼴과 식을 다시 본다.
            let inputs = input_values(&inner.flow.inputs, &call.inputs)
                .map_err(|why| StepFailure::Final(format!("the flow `{}`: {why}", inner.id)))?;
            let done = level(&plan.done, &prefix);
            let mut machine = Self {
                flows: self.flows.clone(),
                plan: Arc::clone(&self.plan),
                who: self.who.clone(),
                live: Arc::clone(&self.live),
                output: self.output.clone(),
                cancel: self.cancel.clone(),
                path,
                prefix,
                collected: Arc::clone(&self.collected),
                unknown: Arc::clone(&self.unknown),
            };
            let given = Given {
                inputs: &inputs,
                unseen: &call.unseen,
                done: &done,
            };
            let cancel = self.cancel.clone();
            match run(&inner.flow, given, &mut machine, &cancel).await {
                FlowEnd::Done { outputs } => Ok(outputs),
                FlowEnd::Failed { step, message } => Err(StepFailure::Final(match step {
                    Some(step) => format!("{step}: {message}"),
                    None => message,
                })),
                FlowEnd::Stopped => Err(StepFailure::Stopped),
                FlowEnd::Unknown {
                    step,
                    message,
                    reason,
                } => Err(StepFailure::Unknown {
                    message: format!("{step}: {message}"),
                    reason,
                }),
            }
        })
    }

    async fn confirm(
        &mut self,
        step: usize,
        shown: Vec<(String, Value)>,
        timeout: Option<Duration>,
    ) -> Result<(), StepFailure> {
        let plan = Arc::clone(&self.plan);
        let message = match &plan.body.at(&self.path).flow.steps[step].kind {
            StepKind::Confirm(c) => Some(c.message.clone()),
            _ => None,
        };
        let items = shown
            .into_iter()
            .map(|(label, value)| FlowAskItem {
                label,
                text: listed(&value),
            })
            .collect();
        self.ask(step, Asked::Confirm(message, items), timeout)
            .await
    }

    fn result(&mut self, step: usize, value: &Value) {
        let id = joined(&self.prefix, &self.body().flow.steps[step].id);
        if let Some(shown) = FlowStepResult::of(value) {
            lock(&self.live.results).insert(id.clone(), shown);
        }
        lock(&self.collected).add(id, Some(value.clone()));
    }

    fn report(&mut self, report: &StepReport) {
        let mut report = report.clone();
        report.id = joined(&self.prefix, &report.id);
        match report.state {
            StepState::Skipped => lock(&self.collected).add(report.id.clone(), None),
            // 가장 안쪽 단계가 먼저 온다.
            StepState::Unknown => {
                lock(&self.unknown).get_or_insert_with(|| report.id.clone());
            }
            _ => {}
        }
        {
            let mut status = lock(&self.live.status);
            if let Some(kept) = status.0.steps.iter_mut().find(|s| s.id == report.id) {
                report.server.clone_from(&kept.server);
                kept.clone_from(&report);
            }
        }
        if let Some(line) = log_line(&report) {
            self.output.write(line.as_bytes());
        }
        self.flows.changed(&self.live);
    }
}

/// 0 이 아닌 코드나 신호로 끝난 명령.
fn exited(code: Option<i32>, secrets: &RunSecrets, stderr_tail: &[u8]) -> StepFailure {
    let ended = match code {
        Some(code) => format!("the command ended with exit code {code}"),
        None => "the command was ended by a signal".to_owned(),
    };
    // 상한에서 잘렸으면 앞에 값의 뒷부분만 남았을 수 있다.
    let cut = stderr_tail.len() >= pw_run::piped::STDERR_TAIL;
    let said = secrets.read.mask_tail(stderr_tail, cut, STDERR_SHOWN);
    let said = String::from_utf8_lossy(&said);
    let said = said.trim();
    StepFailure::Failed {
        message: if said.is_empty() {
            ended
        } else {
            format!("{ended}\n{said}")
        },
        exit_code: code,
        kind: FailureKind::Exited(said.to_owned()),
    }
}

fn too_much() -> StepFailure {
    StepFailure::failed(format!(
        "the command wrote more than {} MiB",
        MAX_BYTES >> 20
    ))
}

pub(crate) async fn read(
    sessions: &DbSessions,
    grant: &DbGrant,
    statement: &StepStatement,
    call: &QueryCall,
    timeout: Option<Duration>,
    cancel: &CancellationToken,
) -> Result<QueryDone, StepFailure> {
    // `batch` 가 있는 읽기는 항목마다 돌려 이어 붙인다. 한도는 모두 합친 것이다.
    let mut all = Vec::new();
    let mut user = None;
    let mut bytes = 0;
    for values in &call.items {
        let left = StepLimits {
            rows: LIMITS.rows - all.len(),
            bytes: LIMITS.bytes - bytes,
        };
        let out = sessions
            .read_step(grant, statement, values, left, timeout, cancel)
            .await
            .map_err(db_failure)?;
        if call.items.len() > 1 {
            bytes += out.rows.iter().map(|r| r.to_string().len()).sum::<usize>();
        }
        all.extend(out.rows);
        user = out.reader;
    }
    Ok(QueryDone::Rows { rows: all, user })
}

/// 기록에 남는 한 줄: 이름, 상태, 수, 끝 코드, 시간. 오류의 글은 값을 옮길 수 있어 싣지 않는다.
fn log_line(r: &StepReport) -> Option<String> {
    let word = match r.state {
        StepState::Waiting | StepState::Running => return None,
        StepState::Done => "done",
        StepState::Skipped => "skipped",
        StepState::Failed => "failed",
        StepState::Stopped => "stopped",
        StepState::Unknown => "unknown",
    };
    let outer = r.id.rsplit_once('/').map(|(outer, _)| format!("{outer}/"));
    let mut line = format!("{}{}: {word}", outer.unwrap_or_default(), one_line(&r.name));
    let mut add = |text: String| {
        line.push_str(", ");
        line.push_str(&text);
    };
    if let Some(n) = r.row_count {
        add(format!("{n} rows"));
    }
    if let Some(n) = r.affected_rows {
        add(format!("{n} rows changed"));
    }
    if let Some(code) = r.exit_code {
        add(format!("exit code {code}"));
    }
    if let Some(server) = &r.server {
        add(format!("server {}", one_line(server)));
    }
    if matches!(
        r.reason,
        Some(StepReason::Server | StepReason::ConnectTimedOut | StepReason::NotStarted)
    ) {
        add(if r.ran_before {
            "last try not connected, an earlier try ran".to_owned()
        } else {
            "not connected".to_owned()
        });
    }
    if let Some(user) = &r.db_user {
        add(format!("database user {}", one_line(user)));
    }
    if r.tries > 1 {
        add(format!("{} tries", r.tries));
    }
    if let Some(ms) = r.elapsed_ms {
        add(format!("{ms} ms"));
    }
    line.push_str("\r\n");
    Some(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 답을 받지 못한 커밋은 되었을 수 있다 — 실패로 적지 않는다.
    #[test]
    fn a_commit_without_an_answer_is_not_a_failure() {
        let failure = db_failure(StepError::CommitUnknown("connection reset".to_owned()));
        assert!(matches!(
            failure,
            StepFailure::Unknown {
                reason: StepReason::CommitUnknown,
                ..
            }
        ));
    }

    fn flows() -> Flows {
        let runtime = Arc::new(pw_runtime::Runtime::new(pw_runtime::LoginShell::new(
            None,
            Duration::from_secs(1),
        )));
        let connections = pw_db::config::Connections::new(
            Arc::new(pw_db::secret::MemorySecretStore::default()),
            Arc::new(pw_db::secret::RuntimeEnv(Arc::clone(&runtime))),
        );
        let sessions = DbSessions::new(Arc::new(connections), pw_db::DriverRegistry::new());
        Flows::new(Arc::new(sessions), Runs::new(runtime))
    }

    /// 도는 실행 하나.
    fn running(flows: &Flows) -> Arc<Live> {
        let live = Arc::new(Live {
            run_id: "r".to_owned(),
            target: Target {
                project_id: "p".to_owned(),
                worktree: None,
                id: "f".to_owned(),
            },
            project_id: "p".to_owned(),
            name: "f".to_owned(),
            by_agent: false,
            results: Mutex::default(),
            kept: Mutex::new(Later::Running),
            status: Mutex::new((
                FlowStatus {
                    run_id: "r".to_owned(),
                    flow_id: "f".to_owned(),
                    state: FlowState::Running,
                    steps: Vec::new(),
                    kept: Vec::new(),
                    resumable: false,
                    ask: None,
                    outputs: None,
                    error: None,
                },
                None,
            )),
        });
        lock(&flows.inner.live).push_back(Arc::clone(&live));
        live
    }

    fn fail(flows: &Flows, live: &Live) {
        let mut done = Collected::default();
        done.add("a".to_owned(), Some(json!({ "rows": [] })));
        let later = Kept::new(done, Prints::default(), Map::new(), None, 0);
        assert!(later.is_some());
        flows.end(live, later, FlowState::Failed, None, Some("no".to_owned()));
    }

    fn told(flows: &Flows) -> (FlowState, bool) {
        let status = flows.status("p", "r").unwrap();
        (status.state, status.resumable)
    }

    /// 앞 결과는 놓였고 상태는 아직 도는 순간: 이을 수 있다고 하지 않고, 이으라고 해도 결과를 잃지 않는다.
    #[test]
    fn a_run_can_go_on_from_the_moment_it_has_ended_and_not_before() {
        let flows = flows();
        let live = running(&flows);
        let seen = Arc::new(Mutex::new(Vec::new()));
        *lock(&flows.inner.between) = Some(Box::new({
            let (flows, live, seen) = (flows.clone(), Arc::clone(&live), Arc::clone(&seen));
            move || {
                let refused = |e: RpcError| (e.code, e.message);
                lock(&seen).push((
                    told(&flows),
                    live.later().map(|_| ()).map_err(refused),
                    live.take_later().map(|_| ()).map_err(refused),
                ));
            }
        }));
        fail(&flows, &live);
        let not_yet = Err((code::CONFLICT, "this run has not ended yet".to_owned()));
        assert_eq!(
            *lock(&seen),
            [((FlowState::Running, false), not_yet.clone(), not_yet)]
        );
        assert_eq!(told(&flows), (FlowState::Failed, true));
        assert!(live.later().unwrap().is_some());
        assert!(live.take_later().is_ok());
        assert_eq!(told(&flows), (FlowState::Failed, false));
        assert!(live.take_later().is_err());
    }

    /// 상태와 앞 결과를 읽는 사이에 실행이 끝나도 두 답이 어긋나지 않는다.
    #[test]
    fn a_run_that_ends_while_its_status_is_read_is_told_as_running() {
        let flows = flows();
        let live = running(&flows);
        *lock(&flows.inner.reading) = Some(Box::new({
            let flows = flows.clone();
            move || fail(&flows, &live)
        }));
        assert_eq!(told(&flows), (FlowState::Running, false));
        *lock(&flows.inner.reading) = None;
        assert_eq!(told(&flows), (FlowState::Failed, true));
    }

    /// 기록의 로그는 에이전트도 읽는다. 앞 시도에서 돌았으면 「연결하지 못함」 만 적지 않는다.
    #[test]
    fn the_log_tells_a_last_try_that_did_not_connect_from_a_command_that_never_ran() {
        let flow = file::parse(
            "schema = 1\nname = \"x\"\n[[steps]]\nid = \"s\"\ntype = \"ssh\"\nhost = \"h\"\nscript = \"x\"\n",
        )
        .unwrap();
        let mut report = StepReport::new(&flow.steps[0]);
        report.state = StepState::Failed;
        report.reason = Some(StepReason::ConnectTimedOut);
        let line = log_line(&report).unwrap();
        assert!(line.contains(", not connected"), "{line}");
        report.ran_before = true;
        let line = log_line(&report).unwrap();
        assert!(
            line.contains(", last try not connected, an earlier try ran"),
            "{line}"
        );
    }

    #[test]
    fn a_list_is_asked_with_one_line_per_item() {
        let files = json!([{ "id": 17 }, { "id": 9007199254740993_i64 }]);
        assert_eq!(
            listed(&files),
            "[\n  {\"id\":17},\n  {\"id\":9007199254740993}\n]"
        );
        assert_eq!(listed(&json!([])), "[]");
        assert_eq!(listed(&json!("a\nb")), "a\nb");
    }
}
