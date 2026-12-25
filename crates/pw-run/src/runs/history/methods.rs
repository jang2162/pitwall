//! 실행 기록 RPC(`run.history.*`). 그 프로젝트 창의 연결만이다 — `run.list` 와 같은 판정이다. 에이전트는 [`super::tool`] 의 툴을 쓴다.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pw_core::registry::state::scope_may_write;
use pw_rpc::{ConnectionScope, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{HistoryQuery, Record, RunLogState, RunOutcome};
use crate::runs::chain::blocking;
use crate::runs::tool::RunToolLauncher;
use crate::runs::{RunExit, RunId, Runs, no_such_run};

/// 한 번에 주는 기록의 기본 · 상한.
const LIMIT: u32 = 50;
const LIMIT_MAX: u32 = 200;

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryListParams {
    pub project_id: String,
    /// 이 구성(열쇠)의 것만.
    #[serde(default)]
    pub config: Option<String>,
    /// 다음 쪽: 받은 마지막 기록의 `id`. 그보다 오래된 것을 준다.
    #[serde(default)]
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub before: Option<i64>,
    /// 기본 50, 상한 200.
    #[serde(default)]
    pub limit: Option<u32>,
}

/// 실행 기록 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryEntry {
    /// 차례(최신이 크다) — 쪽 넘기기의 `before`.
    #[specta(type = pw_rpc::JsNumber)]
    pub id: i64,
    pub run_id: RunId,
    /// 구성 열쇠. 그 구성이 지금은 없을 수 있다.
    pub config: String,
    pub name: String,
    /// `process` · `sql` · `debug`.
    pub kind: String,
    /// 구성의 종류(`npm` · `command` …).
    pub config_type: Option<String>,
    pub launched_by: RunToolLauncher,
    /// 띄운 에이전트의 클라이언트 이름(에이전트가 정한 글).
    pub client: Option<String>,
    pub worktree: Option<String>,
    pub cwd: Option<String>,
    pub profile: Option<String>,
    #[specta(type = pw_rpc::JsNumber)]
    pub started_at: i64,
    /// 도는 중이거나 결과를 모르면 `null`.
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub ended_at: Option<i64>,
    pub outcome: RunOutcome,
    pub exit: Option<RunExit>,
    /// 사람 · 에이전트가 멈췄거나 앱을 꺼서 끝났다.
    pub stopped: bool,
    /// 서버가 스스로 끝났다.
    pub unexpected_exit: bool,
    pub restart_of: Option<RunId>,
    pub log: RunLogState,
    #[specta(type = pw_rpc::JsNumber)]
    pub log_bytes: u64,
}

impl From<Record> for RunHistoryEntry {
    fn from(r: Record) -> Self {
        Self {
            id: r.id,
            run_id: r.run_id,
            config: r.config,
            name: r.name,
            kind: r.kind,
            config_type: r.config_type,
            launched_by: if r.by_agent {
                RunToolLauncher::Agent
            } else {
                RunToolLauncher::Person
            },
            client: r.client,
            worktree: r.worktree,
            cwd: r.cwd,
            profile: r.profile,
            started_at: r.started_at,
            ended_at: r.ended_at,
            outcome: r.outcome,
            exit: r.exit,
            stopped: r.stopped,
            unexpected_exit: r.unexpected_exit,
            restart_of: r.restart_of,
            log: r.log,
            log_bytes: r.log_bytes,
        }
    }
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryList {
    /// 최신부터.
    pub entries: Vec<RunHistoryEntry>,
    /// 더 오래된 것이 있다.
    pub more: bool,
    /// 지금 새 실행을 기록하는가(전역 설정 `run.history.enabled`).
    pub enabled: bool,
    /// 지금 끝난 실행의 로그를 저장하는가(`run.history.logs`).
    pub logs: bool,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryLogParams {
    pub project_id: String,
    pub run_id: RunId,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryLog {
    pub entry: RunHistoryEntry,
    /// 가린 로그(터미널 바이트)의 base64. `entry.log` 가 `kept` 가 아니면 `null`.
    pub data: Option<String>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryClearParams {
    pub project_id: String,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunHistoryCleared {
    /// 지운 기록의 수.
    pub removed: u32,
}

rpc_method! {
    /// 그 프로젝트의 지난 실행(앱을 껐다 켠 뒤에도 90일), 최신부터. 도는 실행도 든다. 앱이 도중에 죽은 실행은 `unknown` 이다. 이 Host 의
    /// 것만이다 — 다른 머신의 기록은 그 머신의 Host 가 준다. 그 프로젝트 창의 연결만(아니면 permission denied).
    pub RunHistoryListMethod: "run.history.list" {
        params: RunHistoryListParams,
        result: RunHistoryList,
        tier: Read,
        roles: [Owner],
    }

    /// 끝난 실행의 저장된 로그(마지막 1 MiB, 비밀 값을 가린 것). 없는 기록 · 다른 프로젝트의 것은 not found.
    pub RunHistoryLogMethod: "run.history.log" {
        params: RunHistoryLogParams,
        result: RunHistoryLog,
        tier: Read,
        roles: [Owner],
    }

    /// 그 프로젝트의 끝난 기록과 로그를 모두 지운다. 되돌릴 수 없다. 도는 실행의 기록은 남는다.
    pub RunHistoryClearMethod: "run.history.clear" {
        params: RunHistoryClearParams,
        result: RunHistoryCleared,
        tier: Write,
        roles: [Owner],
    }
}

pub(super) fn limit(asked: Option<u32>) -> usize {
    asked.unwrap_or(LIMIT).clamp(1, LIMIT_MAX) as usize
}

pub(super) fn failed(e: String) -> RpcError {
    RpcError::new(code::STORAGE_UNAVAILABLE, "the run history is unavailable")
        .with_data(serde_json::Value::String(e))
}

fn own_window(scope: &ConnectionScope, project_id: &str) -> Result<(), RpcError> {
    if scope_may_write(scope, project_id) {
        return Ok(());
    }
    Err(RpcError::new(
        code::PERMISSION_DENIED,
        "only the project's own window may read or clear its run history",
    )
    .with_data(json!({ "projectId": project_id })))
}

impl Runs {
    fn history_list(&self, params: RunHistoryListParams) -> Result<RunHistoryList, RpcError> {
        let Some(history) = self.history() else {
            return Ok(RunHistoryList::default());
        };
        let settings = history.settings();
        let (records, more) = history
            .list(&HistoryQuery {
                project_id: params.project_id,
                config: params.config,
                before: params.before,
                limit: limit(params.limit),
            })
            .map_err(failed)?;
        Ok(RunHistoryList {
            entries: records.into_iter().map(Into::into).collect(),
            more,
            enabled: settings.enabled,
            logs: settings.logs,
        })
    }

    /// 그 실행의 기록과 저장된 로그. 로그 파일이 사라졌으면(사람이 지웠다) 없는 것으로 준다.
    pub(super) fn history_log(
        &self,
        project_id: &str,
        run_id: &str,
    ) -> Result<(Record, Option<Vec<u8>>), RpcError> {
        let history = self.history().ok_or_else(|| no_such_run(run_id))?;
        let mut record = history
            .get(project_id, run_id)
            .map_err(failed)?
            .ok_or_else(|| no_such_run(run_id))?;
        let log = history.log(&record).map_err(failed)?;
        if record.log == RunLogState::Kept && log.is_none() {
            record.log = RunLogState::Expired;
        }
        Ok((record, log))
    }
}

pub(in crate::runs) fn register(router: &mut Router, runs: Runs) {
    super::tool::register(router, runs.clone());
    let (list, log, clear) = (runs.clone(), runs.clone(), runs);
    router
        .unary(
            RunHistoryListMethod,
            move |ctx, params: RunHistoryListParams| {
                let runs = list.clone();
                let allowed = own_window(ctx.scope(), &params.project_id);
                async move {
                    allowed?;
                    blocking(move || runs.history_list(params)).await
                }
            },
        )
        .unary(
            RunHistoryLogMethod,
            move |ctx, params: RunHistoryLogParams| {
                let runs = log.clone();
                let allowed = own_window(ctx.scope(), &params.project_id);
                async move {
                    allowed?;
                    blocking(move || {
                        let (record, log) = runs.history_log(&params.project_id, &params.run_id)?;
                        Ok(RunHistoryLog {
                            entry: record.into(),
                            data: log.map(|bytes| STANDARD.encode(bytes)),
                        })
                    })
                    .await
                }
            },
        )
        .unary(
            RunHistoryClearMethod,
            move |ctx, params: RunHistoryClearParams| {
                let runs = clear.clone();
                let allowed = own_window(ctx.scope(), &params.project_id);
                async move {
                    allowed?;
                    blocking(move || {
                        let removed = match runs.history() {
                            Some(history) => history.clear(&params.project_id).map_err(failed)?,
                            None => 0,
                        };
                        Ok(RunHistoryCleared {
                            removed: u32::try_from(removed).unwrap_or(u32::MAX),
                        })
                    })
                    .await
                }
            },
        );
}
