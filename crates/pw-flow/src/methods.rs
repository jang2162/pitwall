//! 프로젝트 창의 흐름 RPC(25-flow-plan.md). 쓰기 · 실행 · 답은 그 프로젝트 창의 연결만 한다([`db_grant`] 와 같은 판정).

use pw_core::registry::plan::PlanChange;
use pw_core::registry::run_seen::{SeenBy, SeenPlace};
use pw_db::gate::{DbGrant, db_grant};
use pw_rpc::{ConnectionScope, Router, RpcError, code, rpc_method};
use pw_run::config::{RunConfigEdit, apply};
use pw_run::runs::{LaunchedBy, RunInfo};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use std::collections::BTreeMap;

use crate::check::{Problem, ProblemCode};
use crate::edit::{self, FlowEdit};
use crate::file::{Flow, Input, MAX_BYTES, StepKind, parse};
use crate::host::{
    FlowPlan, FlowStatus, FlowStepResult, FlowWaiting, Flows, Target, Who, blocking, seen_key,
};
use crate::query_file::{self, SavedQuery};
use crate::resume::{FlowKnownValue, FlowResumeProblem};
use crate::store::{NodePlace, Store, digest, file_code};

/// 자리 파일의 노드 수. 지운 단계의 것이 남을 수 있어 단계의 상한보다 넉넉하다.
const MAX_PLACES: usize = 500;

/// 확인이 필요하다. `data` 는 [`FlowConfirm`].
pub const CONFIRM_REQUIRED: i32 = 7201;
pw_rpc::rpc_type!(FlowConfirm);

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowListParams {
    pub project_id: String,
    /// 활성 워크트리의 꼭대기. 없으면 주 체크아웃.
    #[serde(default)]
    pub worktree: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowSummary {
    pub id: String,
    /// The file's `name`. Empty when the file cannot be read.
    pub name: Option<String>,
    pub description: Option<String>,
    pub steps: u32,
    /// Has a step that changes a database.
    pub writes: bool,
    /// Has a step that runs a command.
    pub commands: bool,
    /// Has a step that sends a command to a server.
    #[serde(default)]
    pub servers: bool,
    /// Ids of the flows its steps call.
    #[serde(default)]
    pub calls: Vec<String>,
    /// What a flow that calls it can fill in.
    #[serde(default)]
    pub inputs: BTreeMap<String, Input>,
    /// Names of its `[outputs]`, which the steps after a call can use.
    #[serde(default)]
    pub outputs: Vec<String>,
    /// Why it cannot run. A file made by a newer Pitwall says so here and is not rewritten.
    pub problem: Option<String>,
    /// With `problem`: its kind, for a screen in another language. `other`: the file is read but the flow has problems.
    pub problem_code: Option<ProblemCode>,
    /// The line that could not be read.
    pub problem_line: Option<u32>,
    /// Digest of the file as listed, which `flow.save` needs to delete it. Empty in a project that is not trusted, and when
    /// the file could not be read at all.
    #[serde(default)]
    pub hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowQuerySummary {
    pub id: String,
    pub query: Option<SavedQuery>,
    pub problem: Option<String>,
    /// Digest of the file, which `flow.saveQuery` needs to change it.
    pub hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowList {
    /// False: only names are given, and nothing runs until the person trusts the project.
    pub trusted: bool,
    pub flows: Vec<FlowSummary>,
    pub queries: Vec<FlowQuerySummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowFile {
    pub id: String,
    pub text: String,
    /// Digest of `text`. Saving sends it back so a file changed meanwhile is not overwritten.
    pub hash: String,
    /// Where the nodes are. Missing: the editor places them.
    pub layout: Option<BTreeMap<String, NodePlace>>,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowCheckParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    /// 저장된(또는 저장할) 이름. 있으면 자기를 부르는 고리도 찾는다.
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowChecked {
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowSaveParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub id: String,
    /// 없으면 지운다.
    pub text: Option<String>,
    /// 고치거나 지울 때 읽었던 내용의 지문. 새 파일이면 없다.
    #[serde(default)]
    pub before: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowSaved {
    /// Digest of the saved text. Empty when it was deleted.
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowLayoutParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub id: String,
    pub places: BTreeMap<String, NodePlace>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowEditParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    /// [`FlowCheckParams::id`].
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
    /// 없으면 읽고 검사만 한다.
    #[serde(default)]
    pub edits: Vec<FlowEdit>,
}

/// A draft as the editor sees it. Nothing is saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowDraft {
    pub text: String,
    /// The file as JSON. Missing when the text is not TOML.
    #[specta(type = Option<pw_rpc::JsonValue>)]
    pub model: Option<Value>,
    pub problems: Vec<Problem>,
    /// False: it has something this version does not know, so it is not rewritten.
    pub editable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowResultParams {
    pub project_id: String,
    pub run_id: String,
    /// 단계 id.
    pub step: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowRunParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub id: String,
    #[serde(default)]
    #[specta(type = std::collections::BTreeMap<String, pw_rpc::JsonValue>)]
    pub inputs: Map<String, Value>,
    /// 확인 창에서 본 [`FlowConfirm::hash`].
    #[serde(default)]
    pub confirmed: Option<String>,
    /// 사람이 친 연결 이름([`FlowConfirm::type_names`]).
    #[serde(default)]
    pub typed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowPlanParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub id: String,
    #[serde(default)]
    #[specta(type = std::collections::BTreeMap<String, pw_rpc::JsonValue>)]
    pub inputs: Map<String, Value>,
}

/// What the person has to see before the flow runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowConfirm {
    pub hash: String,
    pub name: String,
    pub writes: bool,
    /// It uses a production database.
    pub production: bool,
    /// It sends a command to a production server.
    #[serde(default)]
    pub production_server: bool,
    /// Asked every time: the flow writes to a database, sends a command to a production server, goes on from an earlier
    /// run, or has a command with no lasting fingerprint.
    pub every_time: bool,
    /// Connection names to type: production connections with a destructive statement.
    pub type_names: Vec<String>,
    pub changes: Vec<PlanChange>,
    /// The person has seen exactly this, so it can run without asking.
    pub known: bool,
}

/// Going on from where a flow stopped: what is kept, what changed, and what the person has to confirm. Nothing runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowResumePlan {
    pub flow_id: String,
    /// Why it cannot go on. Then there is no `confirm`.
    pub problem: Option<FlowResumeProblem>,
    /// With `cannotRun`: what is wrong with the flow now.
    pub message: Option<String>,
    /// With `doneChanged`: the finished steps that are not what they were.
    pub steps: Vec<String>,
    /// Steps that do not run again. Their results are used as they are.
    pub kept: Vec<String>,
    /// When the earlier run ended (Unix milliseconds): how old the kept results are.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub ended_at: Option<u64>,
    /// Remaining steps that changed since then, or are new.
    pub changed: Vec<String>,
    /// Remaining steps that are gone.
    pub removed: Vec<String>,
    /// The step that may or may not have happened. The person has to say that it did not (`checked`).
    pub unknown: Option<String>,
    /// What the kept results put into the remaining steps. Only in the answer of `flow.resumePlan`.
    #[serde(default)]
    #[specta(optional)]
    pub values: Vec<FlowKnownValue>,
    pub confirm: Option<FlowConfirm>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowResumeParams {
    pub project_id: String,
    pub run_id: String,
    /// 확인 창에서 본 [`FlowConfirm::hash`].
    pub confirmed: String,
    /// 사람이 친 연결 이름([`FlowConfirm::type_names`]).
    #[serde(default)]
    pub typed: Vec<String>,
    /// 사람이 [`FlowResumePlan::unknown`] 의 단계가 실행되지 않은 것을 확인했다.
    #[serde(default)]
    pub checked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowStatusParams {
    pub project_id: String,
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowAnswerParams {
    pub project_id: String,
    pub run_id: String,
    pub ask_id: String,
    /// 보고 답하는 내용의 지문.
    pub hash: String,
    pub allow: bool,
}

rpc_method! {
    pub FlowListMethod: "flow.list" {
        params: FlowListParams,
        result: FlowList,
        tier: Read,
        roles: [Owner],
    }

    pub FlowGetMethod: "flow.get" {
        params: FlowParams,
        result: FlowFile,
        tier: Read,
        roles: [Owner],
    }

    /// Check a draft without saving it.
    pub FlowCheckMethod: "flow.check" {
        params: FlowCheckParams,
        result: FlowChecked,
        tier: Read,
        roles: [Owner],
    }

    /// Change keys of a draft and check it. The rest of the text (comments, order) stays. Nothing is saved.
    pub FlowEditMethod: "flow.edit" {
        params: FlowEditParams,
        result: FlowDraft,
        tier: Read,
        roles: [Owner],
    }

    /// The beginning of what a finished step gave, for the project's window only. Kept in memory until the app closes.
    pub FlowResultMethod: "flow.result" {
        params: FlowResultParams,
        result: Option<FlowStepResult>,
        tier: Read,
        roles: [Owner],
    }

    /// Flows of every project that wait for the person: names and time limits only, for the window without a project.
    pub FlowWaitingMethod: "flow.waiting" {
        params: (),
        stream: FlowWaiting,
        tier: Read,
        roles: [Owner],
    }

    /// Save or delete a flow file. A flow with a problem that blocks it is not saved.
    pub FlowSaveMethod: "flow.save" {
        params: FlowSaveParams,
        result: FlowSaved,
        tier: Write,
        roles: [Owner],
    }

    /// Save where the nodes are. The flow file and what the person approved stay as they are.
    pub FlowSaveLayoutMethod: "flow.saveLayout" {
        params: FlowLayoutParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }

    /// Save or delete a saved query.
    pub FlowSaveQueryMethod: "flow.saveQuery" {
        params: FlowSaveParams,
        result: FlowSaved,
        tier: Write,
        roles: [Owner],
    }

    /// What `flow.run` would run with these inputs. Nothing runs.
    pub FlowPlanMethod: "flow.plan" {
        params: FlowPlanParams,
        result: FlowConfirm,
        tier: Read,
        roles: [Owner],
    }

    /// Run a flow. Content the person has not seen, and any flow that writes to a database, is refused with what to show
    /// (`FlowConfirm`) until it is confirmed.
    pub FlowRunMethod: "flow.run" {
        params: FlowRunParams,
        result: RunInfo,
        tier: Exec,
        roles: [Owner],
    }

    /// What going on from where a flow stopped would keep and run. Only the project's window can.
    pub FlowResumePlanMethod: "flow.resumePlan" {
        params: FlowStatusParams,
        result: FlowResumePlan,
        tier: Read,
        roles: [Owner],
    }

    /// Go on from where a flow stopped, as confirmed. One run goes on once. Only the project's window can.
    pub FlowResumeMethod: "flow.resume" {
        params: FlowResumeParams,
        result: RunInfo,
        tier: Exec,
        roles: [Owner],
    }

    pub FlowStatusMethod: "flow.status" {
        params: FlowStatusParams,
        result: FlowStatus,
        tier: Read,
        roles: [Owner],
    }

    /// Answer what a running flow asks. Only the project's window can.
    pub FlowAnswerMethod: "flow.answer" {
        params: FlowAnswerParams,
        result: (),
        tier: Exec,
        roles: [Owner],
    }
}

fn summary(id: String, flow: Flow, problem: Option<String>, hash: Option<String>) -> FlowSummary {
    FlowSummary {
        id,
        steps: u32::try_from(flow.steps.len()).unwrap_or(u32::MAX),
        writes: flow
            .steps
            .iter()
            .any(|s| matches!(&s.kind, StepKind::Query(q) if q.write)),
        commands: flow
            .steps
            .iter()
            .any(|s| matches!(s.kind, StepKind::Command(_))),
        servers: flow
            .steps
            .iter()
            .any(|s| matches!(s.kind, StepKind::Ssh(_))),
        calls: flow
            .steps
            .iter()
            .filter_map(|s| match &s.kind {
                StepKind::Flow(call) => Some(call.flow.clone()),
                _ => None,
            })
            .collect(),
        inputs: flow.inputs,
        outputs: flow.outputs.into_keys().collect(),
        name: Some(flow.name),
        description: flow.description,
        problem_code: problem.is_some().then_some(ProblemCode::Other),
        problem_line: None,
        problem,
        hash,
    }
}

/// 읽지 못한 흐름.
fn unread(
    id: String,
    why: String,
    code: ProblemCode,
    line: Option<u32>,
    hash: Option<String>,
) -> FlowSummary {
    FlowSummary {
        id,
        name: None,
        description: None,
        steps: 0,
        writes: false,
        commands: false,
        servers: false,
        calls: Vec::new(),
        inputs: BTreeMap::new(),
        outputs: Vec::new(),
        problem: Some(why),
        problem_code: Some(code),
        problem_line: line,
        hash,
    }
}

/// 읽은 내용이 사람이 본 것과 같을 때만 쓴다.
fn save(store: &Store, edit: &RunConfigEdit, before: Option<&str>) -> Result<FlowSaved, RpcError> {
    if edit.before.as_deref().map(digest).as_deref() != before {
        return Err(RpcError::new(
            code::CONFLICT,
            "the file changed after it was read; nothing was written",
        ));
    }
    apply(store.place(), edit)?;
    Ok(FlowSaved {
        hash: edit.after.as_deref().map(digest),
    })
}

pub(crate) fn too_large(text: &str) -> Result<(), RpcError> {
    if text.len() > MAX_BYTES {
        return Err(RpcError::invalid_params(format!(
            "the text is larger than {} KiB",
            MAX_BYTES >> 10
        )));
    }
    Ok(())
}

impl Flows {
    /// 목록(블로킹). 신뢰하지 않은 프로젝트면 이름만이다.
    pub(crate) fn list(
        &self,
        project_id: &str,
        worktree: Option<&str>,
    ) -> Result<FlowList, RpcError> {
        let store = self.store(project_id, worktree)?;
        let trusted = self.host()?.projects.is_trusted(project_id);
        let text = |id: &str| {
            store
                .flow_text(id)
                .map_err(|e| (pw_db::flow_step::reason(e), ProblemCode::Unreadable, None))
        };
        let read = |text: &str| parse(text).map_err(|e| (e.to_string(), file_code(&e), e.line()));
        if !trusted {
            let flows = store
                .flow_ids()
                .into_iter()
                .map(|id| FlowSummary {
                    name: text(&id)
                        .and_then(|text| read(&text))
                        .ok()
                        .map(|flow| flow.name),
                    id,
                    description: None,
                    steps: 0,
                    writes: false,
                    commands: false,
                    servers: false,
                    calls: Vec::new(),
                    inputs: BTreeMap::new(),
                    outputs: Vec::new(),
                    problem: None,
                    problem_code: None,
                    problem_line: None,
                    hash: None,
                })
                .collect();
            return Ok(FlowList {
                trusted,
                flows,
                queries: Vec::new(),
            });
        }
        let (store, project) = self.project(project_id, worktree)?;
        let flows = store
            .flow_ids()
            .into_iter()
            .map(|id| {
                let text = text(&id);
                let hash = text.as_ref().ok().map(|text| digest(text));
                match text.and_then(|text| Ok((read(&text)?, text))) {
                    Ok((flow, text)) => {
                        let problem = project
                            .sound(Some(&id), &text)
                            .err()
                            .map(pw_db::flow_step::reason);
                        summary(id, flow, problem, hash)
                    }
                    Err((why, code, line)) => unread(id, why, code, line, hash),
                }
            })
            .collect();
        let queries = store
            .query_ids()
            .into_iter()
            .map(|id| {
                let text = store.query_text(&id);
                let hash = text.as_ref().ok().map(|text| digest(text));
                let query = text.and_then(|text| query_file::parse(&id, &text));
                let (query, problem) = match query {
                    Ok(query) => (Some(query), None),
                    Err(why) => (None, Some(why)),
                };
                FlowQuerySummary {
                    id,
                    query,
                    problem,
                    hash,
                }
            })
            .collect();
        Ok(FlowList {
            trusted,
            flows,
            queries,
        })
    }

    pub(crate) fn file(&self, p: &FlowParams) -> Result<FlowFile, RpcError> {
        let (store, project) = self.project(&p.project_id, p.worktree.as_deref())?;
        let text = store.flow_text(&p.id)?;
        Ok(FlowFile {
            id: p.id.clone(),
            hash: digest(&text),
            layout: store.layout(&p.id),
            problems: project.problems(Some(&p.id), &text).1,
            text,
        })
    }

    fn save_flow(
        &self,
        scope: &ConnectionScope,
        p: &FlowSaveParams,
    ) -> Result<FlowSaved, RpcError> {
        db_grant(scope, &p.project_id)?;
        let (store, project) = self.project(&p.project_id, p.worktree.as_deref())?;
        if let Some(text) = &p.text {
            too_large(text)?;
            project.sound(Some(&p.id), text)?;
        }
        let edit = store.flow_edit(&p.id, p.text.clone())?;
        self.keep_unknown(&edit)?;
        let saved = save(&store, &edit, p.before.as_deref())?;
        if p.text.is_none() {
            apply(store.place(), &store.layout_edit(&p.id, None)?)?;
        }
        Ok(saved)
    }

    /// 새 판이 만든 파일(모르는 `schema` · 모르는 칸)은 고쳐 쓰지 않는다 — 뜻을 모르는 칸을 지우게 된다. 지우는 것은 된다.
    pub(crate) fn keep_unknown(&self, edit: &RunConfigEdit) -> Result<(), RpcError> {
        let (Some(before), Some(_)) = (&edit.before, &edit.after) else {
            return Ok(());
        };
        match parse(before) {
            Err(e) if e.is_unknown() => Err(RpcError::new(
                code::CONFLICT,
                format!("the file is not rewritten: {e}"),
            )),
            _ => Ok(()),
        }
    }

    fn draft(&self, p: &FlowEditParams) -> Result<FlowDraft, RpcError> {
        too_large(&p.text)?;
        let (_, project) = self.project(&p.project_id, p.worktree.as_deref())?;
        let text = edit::apply(&p.text, &p.edits).map_err(RpcError::invalid_params)?;
        too_large(&text)?;
        Ok(FlowDraft {
            model: text
                .parse::<toml::Table>()
                .ok()
                .and_then(|table| serde_json::to_value(table).ok()),
            problems: project.problems(p.id.as_deref(), &text).1,
            editable: !matches!(parse(&text), Err(e) if e.is_unknown()),
            text,
        })
    }

    fn save_layout(&self, scope: &ConnectionScope, p: &FlowLayoutParams) -> Result<(), RpcError> {
        db_grant(scope, &p.project_id)?;
        if p.places.len() > MAX_PLACES
            || p.places.iter().any(|(id, at)| {
                !crate::file::valid_id(id) || !at.x.is_finite() || !at.y.is_finite()
            })
        {
            return Err(RpcError::invalid_params("the places are not usable"));
        }
        let text = toml::to_string(&p.places).map_err(|e| RpcError::internal(e.to_string()))?;
        let (store, _) = self.project(&p.project_id, p.worktree.as_deref())?;
        store.flow_text(&p.id)?;
        apply(store.place(), &store.layout_edit(&p.id, Some(text))?)
    }

    fn save_query(
        &self,
        scope: &ConnectionScope,
        p: &FlowSaveParams,
    ) -> Result<FlowSaved, RpcError> {
        db_grant(scope, &p.project_id)?;
        let (store, _) = self.project(&p.project_id, p.worktree.as_deref())?;
        if let Some(text) = &p.text {
            too_large(text)?;
            query_file::parse(&p.id, text).map_err(RpcError::invalid_params)?;
        }
        save(
            &store,
            &store.query_edit(&p.id, p.text.clone())?,
            p.before.as_deref(),
        )
    }

    /// 사람에게 보일 것과, 이미 본 내용인가.
    fn to_confirm(&self, target: &Target, plan: &FlowPlan) -> Result<FlowConfirm, RpcError> {
        let seen = plan.seen();
        let every_time = plan.writes() || plan.production_server() || seen.is_none();
        let projects = &self.host()?.projects;
        let known = !every_time
            && seen.as_ref().is_some_and(|hash| {
                projects.human_saw(&target.project_id, &seen_key(&target.id), hash)
            });
        Ok(FlowConfirm {
            hash: plan.hash().to_owned(),
            name: plan.flow().name.clone(),
            writes: plan.writes(),
            production: plan.production(),
            production_server: plan.production_server(),
            every_time,
            type_names: plan.names_to_type().into_iter().collect(),
            changes: plan.changes(),
            known,
        })
    }

    async fn plan_for_window(
        &self,
        scope: &ConnectionScope,
        p: FlowPlanParams,
    ) -> Result<FlowConfirm, RpcError> {
        let who = Who::Window(db_grant(scope, &p.project_id)?);
        let target = Target {
            project_id: p.project_id,
            worktree: p.worktree,
            id: p.id,
        };
        let plan = self.plan(&who, &target, &p.inputs).await?;
        self.to_confirm(&target, &plan)
    }

    async fn run_from_window(
        &self,
        scope: &ConnectionScope,
        window: Option<String>,
        p: FlowRunParams,
    ) -> Result<RunInfo, RpcError> {
        let who = Who::Window(db_grant(scope, &p.project_id)?);
        let by = SeenBy::window(scope, &p.project_id, SeenPlace::Run)?;
        let target = Target {
            project_id: p.project_id,
            worktree: p.worktree,
            id: p.id,
        };
        let plan = self.plan(&who, &target, &p.inputs).await?;
        let projects = self.host()?.projects.clone();
        let key = seen_key(&target.id);
        let seen = plan.seen();
        let data = self.to_confirm(&target, &plan)?;
        let confirmed = p.confirmed.as_deref() == Some(plan.hash())
            && data.type_names.iter().all(|name| p.typed.contains(name));
        if !data.known && !confirmed {
            return Err(RpcError::new(
                CONFIRM_REQUIRED,
                format!("show what flow `{}` runs and confirm it", target.id),
            )
            .with_data(serde_json::to_value(&data).unwrap_or_default()));
        }
        if let Some(hash) = seen {
            let _ = blocking(move || {
                if let Err(e) = projects.record_run_seen(&by, &[(key, hash)]) {
                    // 기록하지 못하면 다음에 한 번 더 묻는다.
                    tracing::warn!(target: "pw_flow", %e, "cannot record that the person saw a flow");
                }
                Ok(())
            })
            .await;
        }
        self.start(plan, who, LaunchedBy::Window { window })
    }

    async fn resume_for_window(
        &self,
        window: &DbGrant,
        run_id: &str,
    ) -> Result<(FlowResumePlan, Option<FlowPlan>), RpcError> {
        let r = self.plan_resume(window, run_id).await?;
        let confirm = r
            .plan
            .as_ref()
            .map(|plan| self.to_confirm(&r.target, plan))
            .transpose()?;
        let shown = FlowResumePlan {
            flow_id: r.flow_id,
            problem: r.problem,
            message: r.message,
            steps: r.compared.done_changed,
            kept: r.kept.iter().flat_map(|k| k.done.keys().cloned()).collect(),
            ended_at: r.kept.as_ref().map(|k| k.ended_at),
            changed: r.compared.changed,
            removed: r.compared.removed,
            unknown: r.kept.and_then(|k| k.unknown),
            values: Vec::new(),
            confirm,
        };
        Ok((shown, r.plan))
    }

    async fn resume_from_window(
        &self,
        scope: &ConnectionScope,
        window: Option<String>,
        p: FlowResumeParams,
    ) -> Result<RunInfo, RpcError> {
        let grant = db_grant(scope, &p.project_id)?;
        let (shown, plan) = self.resume_for_window(&grant, &p.run_id).await?;
        let (Some(plan), Some(confirm)) = (plan, &shown.confirm) else {
            return Err(RpcError::new(
                code::CONFLICT,
                "the flow cannot go on from where it stopped",
            )
            .with_data(serde_json::to_value(&shown).unwrap_or_default()));
        };
        if shown.unknown.is_some() && !p.checked {
            return Err(RpcError::invalid_params(
                "the last step may have happened; the person has to check that it did not",
            ));
        }
        if p.confirmed != confirm.hash || !confirm.type_names.iter().all(|n| p.typed.contains(n)) {
            return Err(RpcError::new(
                CONFIRM_REQUIRED,
                "what would run changed; show it and confirm it again",
            )
            .with_data(serde_json::to_value(&shown).unwrap_or_default()));
        }
        self.resume(plan, &grant, &p.run_id, LaunchedBy::Window { window })
    }
}

pub fn register(router: &mut Router, flows: &Flows) {
    let f = flows.clone();
    router.unary(FlowListMethod, move |_, p: FlowListParams| {
        let f = f.clone();
        async move { blocking(move || f.list(&p.project_id, p.worktree.as_deref())).await }
    });
    let f = flows.clone();
    router.unary(FlowGetMethod, move |_, p: FlowParams| {
        let f = f.clone();
        async move { blocking(move || f.file(&p)).await }
    });
    let f = flows.clone();
    router.unary(FlowCheckMethod, move |_, p: FlowCheckParams| {
        let f = f.clone();
        async move {
            blocking(move || {
                too_large(&p.text)?;
                let (_, project) = f.project(&p.project_id, p.worktree.as_deref())?;
                Ok(FlowChecked {
                    problems: project.problems(p.id.as_deref(), &p.text).1,
                })
            })
            .await
        }
    });
    let f = flows.clone();
    router.unary(FlowSaveMethod, move |ctx, p: FlowSaveParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move { blocking(move || f.save_flow(&scope, &p)).await }
    });
    let f = flows.clone();
    router.unary(FlowSaveLayoutMethod, move |ctx, p: FlowLayoutParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move { blocking(move || f.save_layout(&scope, &p)).await }
    });
    let f = flows.clone();
    router.unary(FlowSaveQueryMethod, move |ctx, p: FlowSaveParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move { blocking(move || f.save_query(&scope, &p)).await }
    });
    let f = flows.clone();
    router.unary(FlowPlanMethod, move |ctx, p: FlowPlanParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move { f.plan_for_window(&scope, p).await }
    });
    let f = flows.clone();
    router.unary(FlowRunMethod, move |ctx, p: FlowRunParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        let window = ctx.window().map(str::to_owned);
        async move { f.run_from_window(&scope, window, p).await }
    });
    let f = flows.clone();
    router.unary(FlowResumePlanMethod, move |ctx, p: FlowStatusParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move {
            let grant = db_grant(&scope, &p.project_id)?;
            let (mut shown, plan) = f.resume_for_window(&grant, &p.run_id).await?;
            shown.values = plan.map(|p| p.known()).unwrap_or_default();
            Ok(shown)
        }
    });
    let f = flows.clone();
    router.unary(FlowResumeMethod, move |ctx, p: FlowResumeParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        let window = ctx.window().map(str::to_owned);
        async move { f.resume_from_window(&scope, window, p).await }
    });
    let f = flows.clone();
    router.unary(FlowEditMethod, move |_, p: FlowEditParams| {
        let f = f.clone();
        async move { blocking(move || f.draft(&p)).await }
    });
    let f = flows.clone();
    router.unary(FlowStatusMethod, move |ctx, p: FlowStatusParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        // 상태에는 출력과 오류의 글이 있다 — 그 프로젝트의 창만 본다.
        async move {
            db_grant(&scope, &p.project_id)?;
            f.status(&p.project_id, &p.run_id)
        }
    });
    let f = flows.clone();
    router.unary(FlowResultMethod, move |ctx, p: FlowResultParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move { f.result(&db_grant(&scope, &p.project_id)?, &p.run_id, &p.step) }
    });
    let f = flows.clone();
    router.stream(FlowWaitingMethod, move |ctx, (), sink| {
        let f = f.clone();
        let allowed = pw_core::registry::state::only_overview(&ctx);
        async move {
            allowed?;
            f.watch_waiting(sink).await
        }
    });
    let f = flows.clone();
    router.unary(FlowAnswerMethod, move |ctx, p: FlowAnswerParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        async move {
            let window = db_grant(&scope, &p.project_id)?;
            f.answer(&window, &p.run_id, &p.ask_id, &p.hash, p.allow)
        }
    });
    crate::tool::register(router, flows);
}
