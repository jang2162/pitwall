//! 흐름을 앱의 DB 관문 · 실행 관리자에 잇는다(25-flow-plan.md 「실행」 · 「허락」).
//!
//! - **허락은 [`FlowPlan`] 하나에 대한 것이다.** 흐름 파일, 저장한 쿼리, 실행 구성, 푼 연결의 대상과 사용자, 푼 명령, 입력값을 한 번 읽어
//!   지문([`FlowPlan::hash`])을 만들고, 실행은 그때 읽은 것만 쓴다. 단계마다 그 앞에서 모두 다시 읽어 지문이 다르면 멈춘다.
//! - DB 는 다른 호출과 같은 관문([`pw_db::gate`])과 연결 자리의 재확인을 지난다. 명령은 실행 구성과 같은 풀기와 지문이다
//!   ([`pw_run::runs::step`]).
//! - **에이전트가 띄운 흐름에서 앞 단계의 값이 든 명령은 그 앞에서 풀린 내용을 보이고 다시 묻는다** — 시작할 때의 허락은 적힌 글만 봤다.
//! - 답([`Flows::answer`])은 그 프로젝트의 창만 한다.
//! - 결과 · 입력값 · 오류의 글은 메모리에만 있다. 실행의 로그에는 단계 이름, 상태, 수, 끝 코드, 시간만 쓴다.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use pw_core::bus::{EventBus, Scope};
use pw_core::config::AppPaths;
use pw_core::registry::Registry;
use pw_core::registry::agent::agent_grant;
use pw_core::registry::plan::{Approved, FlowCommandChange, FlowStepChange, FlowValue, PlanChange};
use pw_core::registry::run_seen::SeenHash;
use pw_db::DbSessions;
use pw_db::flow_step::{StepError, StepLimits, StepStatement, StepTarget, reason};
use pw_db::gate::{DbGrant, db_grant_for_agent};
use pw_rpc::{ConnectionScope, RpcError, SessionId, code};
use pw_run::config::{RunConfigPlace, shown};
use pw_run::piped::PipedEnd;
use pw_run::runs::step::{StepCommand, StepSource};
use pw_run::runs::{
    DEFAULT_SIZE, LaunchedBy, NewRun, Relaunch, RunExit, RunInfo, RunKind, RunMeta, RunOutput,
    RunSecrets, Runs,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::check::{input_values, run_order};
use crate::file::{CommandSource, CommandStep, Flow, Param, QueryStep, SqlSource, StepKind};
use crate::run::{
    CommandCall, CommandDone, FailureKind, FlowEnd, MAX_BYTES, MAX_ROWS, Machinery, QueryCall,
    QueryDone, RowsDiffer, StepFailure, StepReport, StepState, reports, run,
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
    Confirm,
}

/// 읽고 푼 흐름. 허락과 실행의 단위다.
pub struct FlowPlan {
    target: Target,
    flow: Flow,
    inputs: Map<String, Value>,
    steps: Vec<PlannedStep>,
    hash: String,
    recordable: bool,
}

impl FlowPlan {
    pub fn hash(&self) -> &str {
        &self.hash
    }

    pub fn flow(&self) -> &Flow {
        &self.flow
    }

    pub(crate) fn inputs(&self) -> &Map<String, Value> {
        &self.inputs
    }

    /// 쿼리 단계의 증거와 문장.
    pub(crate) fn query(&self, step: usize) -> Option<(&DbGrant, &StepStatement)> {
        match self.steps.get(step)? {
            PlannedStep::Query { grant, statement } => Some((grant, statement)),
            _ => None,
        }
    }

    /// 「사람이 본 내용」 으로 기록할 지문. 기록할 수 없는 명령이 있으면 없다 — 늘 묻는다.
    pub fn seen(&self) -> Option<SeenHash> {
        self.recordable
            .then(|| SeenHash::parse(&self.hash))
            .flatten()
    }

    fn statements(&self) -> impl Iterator<Item = &StepStatement> {
        self.steps.iter().filter_map(|s| match s {
            PlannedStep::Query { statement, .. } => Some(statement.as_ref()),
            _ => None,
        })
    }

    pub fn writes(&self) -> bool {
        self.statements().any(StepStatement::is_write)
    }

    pub fn commands(&self) -> bool {
        self.steps
            .iter()
            .any(|s| matches!(s, PlannedStep::Command(_)))
    }

    pub fn production(&self) -> bool {
        self.statements().any(StepStatement::is_production)
    }

    /// 사람이 이름을 쳐야 하는 연결 — 운영 연결의 파괴적인 문장(콘솔과 같은 규칙).
    pub fn names_to_type(&self) -> BTreeSet<String> {
        self.statements()
            .filter(|s| s.is_production() && s.is_destructive())
            .map(|s| s.connection_name().to_owned())
            .collect()
    }

    /// 운영 연결을 묻고 쓰는 에이전트의 증거가 있는가.
    pub fn needs_approval(&self) -> bool {
        self.steps
            .iter()
            .any(|s| matches!(s, PlannedStep::Query { grant, .. } if grant.needs_approval()))
    }

    pub fn approve(&mut self, approved: &Approved) {
        for step in &mut self.steps {
            if let PlannedStep::Query { grant, .. } = step {
                grant.approve(approved);
            }
        }
    }

    /// 사람에게 보일 내용 전부, 도는 차례로.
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
        for at in run_order(&self.flow).unwrap_or_default() {
            let step = &self.flow.steps[at];
            let mut change = FlowStepChange {
                id: step.id.clone(),
                name: step.title().to_owned(),
                step_kind: step.kind.type_name().to_owned(),
                when: step.when.as_ref().map(ToString::to_string),
                retry: step.retry,
                ..FlowStepChange::default()
            };
            let mut sql = None;
            match (&step.kind, &self.steps[at]) {
                (StepKind::Query(q), PlannedStep::Query { statement, .. }) => {
                    change.writes = q.write;
                    change.batch = q.batch.as_ref().map(ToString::to_string);
                    change.expect_rows =
                        q.expect_rows.map(|n| u32::try_from(n).unwrap_or(u32::MAX));
                    change.params = q
                        .params
                        .iter()
                        .map(|(name, param)| FlowValue {
                            name: name.clone(),
                            value: match param {
                                Param::Template(t) => t.to_string(),
                                Param::Literal(v) => v.to_string(),
                            },
                        })
                        .collect();
                    sql = Some(statement.change());
                }
                (StepKind::Command(c), PlannedStep::Command(command)) => {
                    change.command = Some(FlowCommandChange {
                        stdin: c.stdin.as_ref().map(ToString::to_string),
                        ..command_change(command, None)
                    });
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
}

/// A flow that runs or ran in this app run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowStatus {
    pub run_id: String,
    pub flow_id: String,
    pub state: FlowState,
    /// In the order of the file.
    pub steps: Vec<StepReport>,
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
    project_id: String,
    name: String,
    by_agent: bool,
    /// 끝난 단계의 결과 앞부분. 메모리에만 있고 창만 읽는다([`Flows::result`]).
    results: Mutex<BTreeMap<String, FlowStepResult>>,
    status: Mutex<(FlowStatus, Option<oneshot::Sender<bool>>)>,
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
            }),
        }
    }

    pub(crate) fn sessions(&self) -> &DbSessions {
        &self.inner.sessions
    }

    pub fn attach(&self, host: HostParts) {
        let _ = self.inner.host.set(host);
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
        // 저장한 쿼리의 글은 여기서 한 번 읽고, 뒤에서는 이 글만 쓴다.
        let (text, flow, inputs, halves) = blocking(move || {
            let worktree = t.worktree.as_deref();
            let (store, project) = flows.project(&t.project_id, worktree)?;
            let flow = project.sound(&text)?;
            let inputs = input_values(&flow.inputs, &given).map_err(RpcError::invalid_params)?;
            let halves = flow
                .steps
                .iter()
                .map(|step| flows.half(&w, &t, &store, step))
                .collect::<Result<Vec<_>, _>>()?;
            Ok((text, flow, inputs, halves))
        })
        .await?;
        let mut steps = Vec::with_capacity(halves.len());
        let mut identity = Vec::with_capacity(halves.len());
        let mut recordable = true;
        for half in halves {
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
                    recordable &= id.recordable;
                    (PlannedStep::Command(command), json!(id.hash))
                }
                Half::Confirm => (PlannedStep::Confirm, Value::Null),
            };
            steps.push(step);
            identity.push(id);
        }
        let hash = digest(
            &json!({
                "flow": target.id,
                "worktree": target.worktree,
                "text": text,
                "inputs": inputs,
                "steps": identity,
            })
            .to_string(),
        );
        Ok(FlowPlan {
            target: target.clone(),
            flow,
            inputs,
            steps,
            hash,
            recordable,
        })
    }

    fn half(
        &self,
        who: &Who,
        target: &Target,
        store: &Store,
        step: &crate::file::Step,
    ) -> Result<Half, RpcError> {
        let worktree = target.worktree.as_deref();
        Ok(match &step.kind {
            StepKind::Query(q) => Half::Query {
                grant: self.grant(who, target, &q.connection)?,
                sql: query_text(q, store)?,
                write: q.write,
                connection: q.connection.clone(),
            },
            StepKind::Command(c) => {
                let key = format!("{}:{}", seen_key(&target.id), step.id);
                let command = self.inner.runs.plan_step(
                    &target.project_id,
                    worktree,
                    &key,
                    &source(step.title(), c),
                )?;
                Half::Command(Box::new(command))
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

    /// 판정(창의 확인이나 에이전트의 승인)을 지난 계획을 실행 하나로 띄운다. 판정은 부르는 쪽이 한다.
    pub(crate) fn start(
        &self,
        plan: FlowPlan,
        who: Who,
        launched_by: LaunchedBy,
    ) -> Result<RunInfo, RpcError> {
        let cancel = CancellationToken::new();
        let (id, started) = oneshot::channel::<Arc<Live>>();
        let new = NewRun {
            project_id: plan.target.project_id.clone(),
            config: seen_key(&plan.target.id),
            name: plan.flow.name.clone(),
            launched_by,
            worktree: plan.target.worktree.clone(),
            cwd: None,
            profile: None,
            relaunch: Relaunch::None,
            size: DEFAULT_SIZE,
            restart_of: None,
            meta: RunMeta {
                name: Some(plan.flow.name.clone()),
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
        let status = FlowStatus {
            run_id: String::new(),
            flow_id: plan.target.id.clone(),
            state: FlowState::Running,
            steps: reports(&plan.flow),
            ask: None,
            outputs: None,
            error: None,
        };
        let project_id = plan.target.project_id.clone();
        let name = plan.flow.name.clone();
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
            project_id,
            name,
            by_agent,
            results: Mutex::default(),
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
                let Some(at) = kept.iter().position(|l| {
                    !matches!(
                        lock(&l.status).0.state,
                        FlowState::Running | FlowState::Asking
                    )
                }) else {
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
        let total = plan.flow.steps.len();
        output.write(format!("{} — {total} steps\r\n", one_line(&plan.flow.name)).as_bytes());
        let mut machine = Machine {
            flows: self.clone(),
            plan: Arc::new(plan),
            who,
            live: Arc::clone(&live),
            output,
            cancel: cancel.clone(),
        };
        let plan = Arc::clone(&machine.plan);
        let end = run(&plan.flow, &plan.inputs, &mut machine, &cancel).await;
        let (state, outputs, error, code) = match end {
            FlowEnd::Done { outputs } => (FlowState::Done, Some(Value::Object(outputs)), None, 0),
            FlowEnd::Failed { message, .. } => (FlowState::Failed, None, Some(message), 1),
            FlowEnd::Stopped => (FlowState::Stopped, None, None, 1),
        };
        {
            let mut status = lock(&live.status);
            status.0.state = state;
            status.0.outputs = outputs;
            status.0.error = error;
            status.0.ask = None;
            status.1 = None;
        }
        let word = match state {
            FlowState::Done => "done",
            FlowState::Stopped => "stopped",
            _ => "failed",
        };
        machine.output.write(format!("{word}\r\n").as_bytes());
        self.changed(&live);
        machine.output.exited(RunExit {
            code: Some(code),
            signal: None,
            remote: None,
        });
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
        Ok(lock(&self.find(project_id, run_id)?.status).0.clone())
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

enum Half {
    Query {
        grant: DbGrant,
        sql: String,
        write: bool,
        connection: String,
    },
    Command(Box<StepCommand>),
    Confirm,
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

struct Machine {
    flows: Flows,
    plan: Arc<FlowPlan>,
    who: Who,
    live: Arc<Live>,
    output: RunOutput,
    cancel: CancellationToken,
}

impl Machine {
    /// 묻고 기다린다. 멈춤 · 시한도 여기서 끝난다.
    async fn ask(
        &mut self,
        at: usize,
        kind: FlowAskKind,
        message: Option<String>,
        items: Vec<FlowAskItem>,
        command: Option<FlowCommandChange>,
        timeout: Option<Duration>,
    ) -> Result<(), StepFailure> {
        let step = &self.plan.flow.steps[at];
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
            hash: digest(&json!([step.id, kind, message, items, command]).to_string()),
            step: step.id.clone(),
            step_name: step.title().to_owned(),
            kind,
            message,
            items,
            command,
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
    if now.hash == plan.hash {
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
        StepError::CommitUnknown(_) => StepFailure::Final(e.to_string()),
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
        let PlannedStep::Query { grant, statement } = &self.plan.steps[step] else {
            return Err(StepFailure::Final("the step is not a query".to_owned()));
        };
        let sessions = &self.flows.inner.sessions;
        if statement.is_write() {
            let expect = match &self.plan.flow.steps[step].kind {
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
        let PlannedStep::Command(command) = &plan.steps[step] else {
            return Err(StepFailure::Final("the step is not a command".to_owned()));
        };
        if call.from_steps && matches!(self.who, Who::Agent { .. }) {
            let filled = command_change(command, Some(&call));
            self.ask(
                step,
                FlowAskKind::Command,
                None,
                Vec::new(),
                Some(filled),
                None,
            )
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
            PipedEnd::Exited(code) => {
                let ended = match code {
                    Some(code) => format!("the command ended with exit code {code}"),
                    None => "the command was ended by a signal".to_owned(),
                };
                // 상한에서 잘렸으면 앞에 값의 뒷부분만 남았을 수 있다.
                let cut = done.stderr_tail.len() >= pw_run::piped::STDERR_TAIL;
                let said = secrets.read.mask_tail(&done.stderr_tail, cut, STDERR_SHOWN);
                let said = String::from_utf8_lossy(&said);
                let said = said.trim();
                Err(StepFailure::Failed {
                    message: if said.is_empty() {
                        ended
                    } else {
                        format!("{ended}\n{said}")
                    },
                    exit_code: code,
                    kind: FailureKind::Exited(said.to_owned()),
                })
            }
            PipedEnd::TimedOut => Err(StepFailure::TimedOut),
            PipedEnd::Cancelled => Err(StepFailure::Stopped),
            PipedEnd::OutputTooLarge => Err(StepFailure::failed(format!(
                "the command wrote more than {} MiB",
                MAX_BYTES >> 20
            ))),
            PipedEnd::OutputHeldOpen => Err(StepFailure::failed(
                "the command ended, but something it started still holds its output",
            )),
        }
    }

    async fn confirm(
        &mut self,
        step: usize,
        shown: Vec<(String, Value)>,
        timeout: Option<Duration>,
    ) -> Result<(), StepFailure> {
        let plan = Arc::clone(&self.plan);
        let message = match &plan.flow.steps[step].kind {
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
        self.ask(step, FlowAskKind::Confirm, message, items, None, timeout)
            .await
    }

    fn result(&mut self, step: usize, value: &Value) {
        if let Some(shown) = FlowStepResult::of(value) {
            let id = self.plan.flow.steps[step].id.clone();
            lock(&self.live.results).insert(id, shown);
        }
    }

    fn report(&mut self, report: &StepReport) {
        {
            let mut status = lock(&self.live.status);
            if let Some(kept) = status.0.steps.iter_mut().find(|s| s.id == report.id) {
                kept.clone_from(report);
            }
        }
        if let Some(line) = log_line(report) {
            self.output.write(line.as_bytes());
        }
        self.flows.changed(&self.live);
    }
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
    };
    let mut line = format!("{}: {word}", one_line(&r.name));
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
