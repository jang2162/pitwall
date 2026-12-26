//! 프로젝트 창의 흐름 RPC(25-flow-plan.md). 쓰기 · 실행 · 답은 그 프로젝트 창의 연결만 한다([`db_grant`] 와 같은 판정).

use pw_core::registry::plan::PlanChange;
use pw_core::registry::run_seen::{SeenBy, SeenPlace};
use pw_db::gate::db_grant;
use pw_rpc::{ConnectionScope, Router, RpcError, code, rpc_method};
use pw_run::config::{RunConfigEdit, apply};
use pw_run::runs::{LaunchedBy, RunInfo};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::check::Problem;
use crate::file::{Flow, MAX_BYTES, StepKind, parse};
use crate::host::{FlowStatus, Flows, Target, Who, blocking, seen_key};
use crate::query_file::{self, SavedQuery};
use crate::store::{Store, digest};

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
    /// Why it cannot run. A file made by a newer Pitwall says so here and is not rewritten.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowQuerySummary {
    pub id: String,
    pub query: Option<SavedQuery>,
    pub problem: Option<String>,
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
    pub layout: Option<String>,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowCheckParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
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
    pub text: String,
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

/// What the person has to see before the flow runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowConfirm {
    pub hash: String,
    pub name: String,
    pub writes: bool,
    pub production: bool,
    /// Asked every time: the flow writes to a database, or a command has no lasting fingerprint.
    pub every_time: bool,
    /// Connection names to type: production connections with a destructive statement.
    pub type_names: Vec<String>,
    pub changes: Vec<PlanChange>,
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

    /// Run a flow. Content the person has not seen, and any flow that writes to a database, is refused with what to show
    /// (`FlowConfirm`) until it is confirmed.
    pub FlowRunMethod: "flow.run" {
        params: FlowRunParams,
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

fn summary(id: String, parsed: Result<Flow, String>, problem: Option<String>) -> FlowSummary {
    match parsed {
        Ok(flow) => FlowSummary {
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
            name: Some(flow.name),
            description: flow.description,
            problem,
        },
        Err(why) => FlowSummary {
            id,
            name: None,
            description: None,
            steps: 0,
            writes: false,
            commands: false,
            problem: Some(why),
        },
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
        let read = |id: &str| {
            let text = store.flow_text(id).map_err(pw_db::flow_step::reason)?;
            let flow = parse(&text).map_err(|e| e.to_string())?;
            Ok::<_, String>((text, flow))
        };
        if !trusted {
            let flows = store
                .flow_ids()
                .into_iter()
                .map(|id| FlowSummary {
                    name: read(&id).ok().map(|(_, flow)| flow.name),
                    id,
                    description: None,
                    steps: 0,
                    writes: false,
                    commands: false,
                    problem: None,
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
            .map(|id| match read(&id) {
                Ok((text, flow)) => {
                    let problem = project.sound(&text).err().map(pw_db::flow_step::reason);
                    summary(id, Ok(flow), problem)
                }
                Err(why) => summary(id, Err(why), None),
            })
            .collect();
        let queries = store
            .query_ids()
            .into_iter()
            .map(|id| {
                let query = store
                    .query_text(&id)
                    .and_then(|text| query_file::parse(&id, &text));
                let (query, problem) = match query {
                    Ok(query) => (Some(query), None),
                    Err(why) => (None, Some(why)),
                };
                FlowQuerySummary { id, query, problem }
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
            problems: project.problems(&text).1,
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
            project.sound(text)?;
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

    fn save_layout(&self, scope: &ConnectionScope, p: &FlowLayoutParams) -> Result<(), RpcError> {
        db_grant(scope, &p.project_id)?;
        too_large(&p.text)?;
        toml::from_str::<toml::Table>(&p.text)
            .map_err(|e| RpcError::invalid_params(e.message().to_owned()))?;
        let (store, _) = self.project(&p.project_id, p.worktree.as_deref())?;
        store.flow_text(&p.id)?;
        apply(
            store.place(),
            &store.layout_edit(&p.id, Some(p.text.clone()))?,
        )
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
        let every_time = plan.writes() || seen.is_none();
        let known = !every_time
            && seen
                .as_ref()
                .is_some_and(|hash| projects.human_saw(&target.project_id, &key, hash));
        let names = plan.names_to_type();
        let confirmed = p.confirmed.as_deref() == Some(plan.hash())
            && names.iter().all(|name| p.typed.contains(name));
        if !known && !confirmed {
            let data = FlowConfirm {
                hash: plan.hash().to_owned(),
                name: plan.flow().name.clone(),
                writes: plan.writes(),
                production: plan.production(),
                every_time,
                type_names: names.into_iter().collect(),
                changes: plan.changes(),
            };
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
                    problems: project.problems(&p.text).1,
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
    router.unary(FlowRunMethod, move |ctx, p: FlowRunParams| {
        let (f, scope) = (f.clone(), ctx.scope().clone());
        let window = ctx.window().map(str::to_owned);
        async move { f.run_from_window(&scope, window, p).await }
    });
    let f = flows.clone();
    router.unary(FlowStatusMethod, move |_, p: FlowStatusParams| {
        let f = f.clone();
        async move { f.status(&p.project_id, &p.run_id) }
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
