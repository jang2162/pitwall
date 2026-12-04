//! MCP 클라이언트 자동 등록(docs/design/05-mcp.md 「클라이언트 자동 등록」 · F10-5, 19-v1-plan V1-23 — 판정 Q5 ①).
//!
//! 에이전트 클라이언트(Claude Code · Codex · Cursor)의 설정에 Pitwall 의 MCP 서버(`pitwall` 항목 — 명령은 Pitwall CLI 의 절대
//! 경로와 `mcp`)를 더하고 지운다.
//!
//! - **감지**(`mcp.clients.detect`): 클라이언트마다 설치 여부(설정 폴더 · 파일, 또는 CLI 가 PATH 에 있음), 설정 파일 경로, 그
//!   파일의 `pitwall` 항목(없음 · 우리 것과 같음 · 다름 · 파일을 읽지 못함), 쓰는 길.
//! - **쓰는 길 둘**(Q5 ①): 공식 CLI(`claude mcp add` · `codex mcp add`)가 로그인 셸 PATH 에 있고 `--version` 이 판을 말하면 그
//!   CLI 를 인자 배열로 부른다(셸을 거치지 않는다). 아니면(Cursor 는 늘) 파일을 키 단위로 고친다 — JSON 은 그 멤버의 바이트 자리만
//!   ([`json`]), TOML 은 `toml_edit` 로([`toml`]). 다른 키 · 서식 · 주석이 남는다. 쓰기 전 원본을 `$STATE/backup/` 에 두고, 같은
//!   폴더의 임시 파일에 써서 rename 한다(심링크면 가리키는 파일 · 권한 보존 — `pw_core::config::migrate::write_atomic`).
//! - **승인**: 「계획 → 승인 → 해시」. `mcp.clients.plan` 은 아무것도 쓰지 않고 바뀔 내용(diff, 또는 부를 CLI 명령줄)과 그 해시를
//!   준다. `mcp.clients.apply` 는 같은 요청과 그 해시를 받아 계획을 다시 세우고, 해시가 같을 때만 쓴다 — 사람이 본 것과 다른 것은
//!   쓰지 않는다(그 사이 파일이 바뀌면 `CONFLICT` · `stale`).
//! - **설정 창 전용**: 세 메서드 모두 설정 창의 Host 연결만 받는다(창 label 판정 — transport 가 정한 `Caller.window`, 웹뷰가 주장할
//!   수 없다. V1-20 리뷰 D1 과 같은 꼴). 프로젝트 · 파일 · 웰컴 창과 MCP 세션(에이전트)은 `PERMISSION_DENIED`. 툴(`mcp`)이 아니다.
//! - **덮지 않는다**: 다른 `pitwall` 항목이 있으면 등록 계획은 `conflict` 이고, 사람이 「바꾸기」 를 고른 요청(`replace`)만 바꾼다.
//!   해제는 그 항목만 지운다(빈 `mcpServers` 는 남긴다).
//! - **범위**: 전역(Claude Code `~/.claude.json` 의 user 범위 · Codex `~/.codex/config.toml` · Cursor `~/.cursor/mcp.json`)과
//!   프로젝트(Claude Code `<루트>/.mcp.json` · Codex `<루트>/.codex/config.toml`(Codex 는 신뢰한 프로젝트에서만 읽는다) · Cursor
//!   `<루트>/.cursor/mcp.json`). 프로젝트 파일은 저장소에 커밋될 수 있다 — 계획의 `committable` 이 그것을 승인 화면에 알린다.
//!   프로젝트 경로의 조각이 링크면 쓰지 않는다(`linked`). 전역은 링크를 풀어 그 경로를 계획에 보이고 그 경로에 쓴다.
//! - **비밀 없음**: stdio 등록이라 토큰이 없다. 클라이언트 설정에 토큰 · env 를 쓰지 않는다.

pub mod clients;
pub mod diff;
pub mod json;
pub mod process;
pub mod toml;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use pw_core::registry::Registry as Projects;
use pw_rpc::{ConnectionScope, Ctx, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::json;

pub use clients::{Env, apply, detect, pitwall_program, plan};

/// 클라이언트.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum McpClientId {
    ClaudeCode,
    Codex,
    Cursor,
}

/// 등록 범위.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum McpClientScope {
    /// 사람의 홈에 있는 클라이언트 설정 — 모든 프로젝트.
    Global,
    /// 프로젝트 루트의 파일 — 그 프로젝트에서만. 저장소에 커밋될 수 있다.
    Project,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum McpClientAction {
    Register,
    Unregister,
}

/// 등록할 명령 — Pitwall CLI 의 절대 경로와 인자.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpServerCommand {
    pub program: String,
    pub args: Vec<String>,
}

/// 설정 파일의 `pitwall` 항목.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpClientEntry {
    Absent,
    /// 등록할 명령과 같다(`command` · `args`).
    Same,
    /// 다른 `pitwall` 항목. `existing` 은 그 항목(JSON 글).
    Different {
        existing: String,
    },
    /// 파일을 읽지 못했다(JSON · TOML 이 아니다 등) — 쓰지 않는다.
    Unreadable {
        reason: String,
    },
    /// 프로젝트 범위의 경로 조각 `link` 가 링크다(또는 전역의 끊긴 링크) — 링크 너머에 쓰지 않는다.
    Linked {
        link: String,
    },
}

/// 쓰는 길.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpClientWriter {
    /// 공식 CLI. `program` 은 찾은 절대 경로, `version` 은 `--version` 의 첫 줄.
    Cli { program: String, version: String },
    /// 파일을 키 단위로 고친다.
    File,
}

/// 클라이언트 하나 · 범위 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientTarget {
    pub client: McpClientId,
    pub scope: McpClientScope,
    /// 클라이언트가 이 기기에 있는 것 같은가(설정 폴더 · 파일, 또는 CLI).
    pub installed: bool,
    /// 설정 파일(절대 경로).
    pub config_path: String,
    pub entry: McpClientEntry,
    pub writer: McpClientWriter,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientsView {
    /// 등록할 명령. 구하지 못했으면 `null` 이고 `commandProblem` 이 까닭이다(등록 계획도 거절된다).
    pub command: Option<McpServerCommand>,
    pub command_problem: Option<String>,
    /// 전역 셋, `projectId` 를 줬으면 그 프로젝트의 둘(Claude Code · Cursor).
    pub targets: Vec<McpClientTarget>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientsDetectParams {
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientPlanParams {
    pub client: McpClientId,
    pub scope: McpClientScope,
    /// 범위가 `project` 일 때 그 프로젝트.
    #[serde(default)]
    pub project_id: Option<String>,
    pub action: McpClientAction,
    /// 다른 `pitwall` 항목을 바꾼다(사람이 「바꾸기」 를 골랐다). 아니면 등록 계획은 `conflict` 다.
    #[serde(default)]
    pub replace: bool,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientApplyParams {
    pub client: McpClientId,
    pub scope: McpClientScope,
    #[serde(default)]
    pub project_id: Option<String>,
    pub action: McpClientAction,
    #[serde(default)]
    pub replace: bool,
    /// 승인한 계획의 `digest`.
    pub digest: String,
}

impl McpClientApplyParams {
    pub fn plan_params(&self) -> McpClientPlanParams {
        McpClientPlanParams {
            client: self.client,
            scope: self.scope,
            project_id: self.project_id.clone(),
            action: self.action,
            replace: self.replace,
        }
    }
}

/// 부를 CLI 명령줄 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpClientCommandLine {
    pub argv: Vec<String>,
    pub cwd: String,
}

/// 바뀔 내용.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpClientChange {
    /// 차례로 부를 CLI 명령(바꾸기는 지우기 · 더하기 둘).
    Cli { commands: Vec<McpClientCommandLine> },
    /// 파일의 unified diff. `created` 면 파일을 새로 만든다.
    ///
    /// `path` 는 실제로 쓸 경로(링크를 푼 것), `via` 는 설정상의 경로가 링크라 다르면 그 경로(전역만 — 사람이 둔 dotfiles 링크).
    File {
        path: String,
        via: Option<String>,
        diff: String,
        created: bool,
    },
}

/// 계획 — 아무것도 쓰지 않았다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpClientPlan {
    /// 승인하면 쓴다. `committable` 은 프로젝트 파일(저장소에 커밋될 수 있다), `backup` 은 쓰기 전 원본을 둘 `$STATE/backup/`
    /// 폴더(원본이 없으면 `null`). `digest` 를 `mcp.clients.apply` 에 그대로 준다.
    Ready {
        change: McpClientChange,
        committable: bool,
        backup: Option<String>,
        digest: String,
    },
    /// 다른 `pitwall` 항목이 있다 — 바꿀지 사람에게 묻는다(`replace`).
    Conflict { existing: String },
    /// 할 것이 없다.
    Unchanged { reason: McpClientUnchanged },
    /// 파일을 읽지 못해 쓰지 않는다.
    Unreadable { reason: String },
    /// 경로 조각 `link` 가 링크라 쓰지 않는다(`McpClientEntry::Linked`).
    Linked { link: String },
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum McpClientUnchanged {
    AlreadyRegistered,
    NotRegistered,
}

rpc_method! {
    /// 에이전트 클라이언트(Claude Code · Codex · Cursor)의 설치 여부와 `pitwall` 항목(전역, `projectId` 를 주면 그 프로젝트의
    /// 파일도). 설정 창 전용.
    pub McpClientsDetect: "mcp.clients.detect" {
        params: McpClientsDetectParams,
        result: McpClientsView,
        tier: Read,
        roles: [Owner],
    }

    /// 등록 · 해제의 계획 — 바뀔 diff 또는 부를 CLI 명령줄과 그 해시. 아무것도 쓰지 않는다. 설정 창 전용.
    pub McpClientsPlan: "mcp.clients.plan" {
        params: McpClientPlanParams,
        result: McpClientPlan,
        tier: Read,
        roles: [Owner],
    }

    /// 사람이 승인한 계획(`digest`)대로 쓴다. 계획을 다시 세워 해시가 다르면 쓰지 않는다(`CONFLICT`, `data.reason = "stale"`).
    /// 설정 창 전용.
    pub McpClientsApply: "mcp.clients.apply" {
        params: McpClientApplyParams,
        result: McpClientTarget,
        tier: Exec,
        roles: [Owner],
    }
}

/// 창 label 이 설정 창인가.
pub type SettingsWindow = Arc<dyn Fn(&str) -> bool + Send + Sync>;
/// 부를 때마다 환경(홈 · 로그인 셸 PATH · 등록할 명령 · 백업 폴더)을 구한다.
pub type EnvSource = Arc<dyn Fn() -> Result<Env, RpcError> + Send + Sync>;

/// 이 사용자의 바깥: 홈, 로그인 셸 PATH · 환경(`runtime`), 등록할 명령([`pitwall_program`] — 「Shell 명령 설치」 의 `target` 과
/// 앱 바이너리 `app`), 백업 폴더(`$STATE/backup`).
pub fn this_user(
    runtime: Arc<pw_runtime::Runtime>,
    target: Result<PathBuf, String>,
    app: Result<PathBuf, String>,
    backup_dir: PathBuf,
) -> EnvSource {
    Arc::new(move || {
        let home = std::env::home_dir()
            .ok_or_else(|| RpcError::internal("cannot locate the home directory"))?;
        let (layer, _) = runtime.login_shell_env();
        Ok(Env {
            home,
            process: process::ProcessEnv {
                path: layer.env.path.clone(),
                vars: layer.env.vars.clone(),
            },
            backup_dir: backup_dir.clone(),
            program: pitwall_program(&target, &app),
            timeouts: process::Timeouts::default(),
        })
    })
}

pub struct McpClients {
    env: EnvSource,
    settings_window: SettingsWindow,
    projects: OnceLock<Projects>,
}

impl McpClients {
    pub fn new(env: EnvSource, settings_window: SettingsWindow) -> Self {
        Self {
            env,
            settings_window,
            projects: OnceLock::new(),
        }
    }

    /// 프로젝트 레지스트리(프로젝트 범위의 루트). Host 를 만든 뒤 붙인다.
    pub fn attach(&self, projects: Projects) {
        let _ = self.projects.set(projects);
    }

    fn project_root(&self, project_id: Option<&str>) -> Result<Option<PathBuf>, RpcError> {
        let Some(id) = project_id else {
            return Ok(None);
        };
        let projects = self
            .projects
            .get()
            .ok_or_else(|| RpcError::internal("mcp clients are not attached to a host"))?;
        let project = projects
            .get(id)
            .map_err(|_| RpcError::new(code::NOT_FOUND, format!("no such project: {id}")))?;
        Ok(Some(project.root().to_path_buf()))
    }

    pub fn detect(&self, params: &McpClientsDetectParams) -> Result<McpClientsView, RpcError> {
        let root = self.project_root(params.project_id.as_deref())?;
        Ok(clients::detect(&(self.env)()?, root.as_deref()))
    }

    pub fn plan(&self, params: &McpClientPlanParams) -> Result<McpClientPlan, RpcError> {
        let root = self.project_root(params.project_id.as_deref())?;
        clients::plan(&(self.env)()?, root.as_deref(), params)
    }

    pub fn apply(&self, params: &McpClientApplyParams) -> Result<McpClientTarget, RpcError> {
        let root = self.project_root(params.project_id.as_deref())?;
        clients::apply(&(self.env)()?, root.as_deref(), params)
    }
}

/// 설정 창의 Host 연결만(모듈 문서). 거절은 `PERMISSION_DENIED` 와 `data.reason`.
pub fn settings_window_only(
    scope: &ConnectionScope,
    window: Option<&str>,
    settings_window: &dyn Fn(&str) -> bool,
) -> Result<(), RpcError> {
    let reason = match scope {
        ConnectionScope::Host => match window {
            Some(label) if settings_window(label) => return Ok(()),
            Some(_) => "notSettingsWindow",
            None => "noWindow",
        },
        ConnectionScope::Project(_) => "notSettingsWindow",
        ConnectionScope::File(_) => "notSettingsWindow",
        // MCP 세션 — 에이전트가 자기 클라이언트 설정을 고치지 못한다.
        ConnectionScope::Agent => "agentSession",
    };
    tracing::info!(target: "pw_mcp_clients", reason, "mcp client registration refused for this connection");
    Err(RpcError::new(
        code::PERMISSION_DENIED,
        "only the settings window registers pitwall with agent clients",
    )
    .with_data(json!({ "reason": reason })))
}

fn gate(ctx: &Ctx, clients: &McpClients) -> Result<(), RpcError> {
    settings_window_only(ctx.scope(), ctx.window(), clients.settings_window.as_ref())
}

/// 핸들러를 붙인다. 디스크 · 프로세스는 블로킹 스레드에서.
pub fn register(router: &mut Router, clients: Arc<McpClients>) {
    let c = Arc::clone(&clients);
    router.unary(
        McpClientsDetect,
        move |ctx, params: McpClientsDetectParams| {
            let c = Arc::clone(&c);
            async move {
                gate(&ctx, &c)?;
                blocking(move || c.detect(&params)).await
            }
        },
    );
    let c = Arc::clone(&clients);
    router.unary(McpClientsPlan, move |ctx, params: McpClientPlanParams| {
        let c = Arc::clone(&c);
        async move {
            gate(&ctx, &c)?;
            blocking(move || c.plan(&params)).await
        }
    });
    router.unary(McpClientsApply, move |ctx, params: McpClientApplyParams| {
        let c = Arc::clone(&clients);
        async move {
            gate(&ctx, &c)?;
            blocking(move || c.apply(&params)).await
        }
    });
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, RpcError> + Send + 'static,
) -> Result<T, RpcError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?
}

#[cfg(test)]
mod tests;
