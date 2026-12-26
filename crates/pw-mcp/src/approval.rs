//! 승인 요청의 라우팅(16-m5-plan.md M5-12 ③ ④, 결정 M5-D29 · M5-D5 — 05-mcp.md 「감사 로그」 의 「승인 요청 라우팅」).
//!
//! 창은 떠 있는 동안 `mcp.approvals { projectId? }` 스트림을 열어 둔다([`Approvals::listen`] — `git.prompts` 와 같은 꼴). 세션이
//! 승인을 청하면([`Approvals::ask`]) 허브가 요청을 보일 창을 고르고, 창은 다이얼로그를 띄워 `mcp.approval.answer` 로 답한다
//! ([`Approvals::answer`]). 답 · 시한 초과 · 묻던 쪽이 그만둠(세션 끊김 · 호출 취소 — future 를 버림)이면 요청을 거두고
//! 보이던 창에 닫힘([`McpApprovalEvent::Closed`])을 보낸다.
//!
//! - **프로젝트 요청**은 그 프로젝트 창(연결 범위가 그 프로젝트 — `connection_may_write` 와 같은 판정)에만 보이고 그 창만 답한다.
//!   듣는 그 프로젝트 창이 없으면 대기를 보는 창([`Approvals::watch`])이 있을 때만 기다리고, 그것도 없으면 **기다리지 않고**
//!   거절한다([`AskError::NoWindow`]). 묻는 도중 답할 창이 모두 떠나면 [`AskError::WindowLeft`].
//! - **현황**(23-overview-plan.md — 프로젝트를 고르지 않은 화면): 창은 [`Approvals::watch`] 로 모든 프로젝트의 대기를 이름과 상태만
//!   본다. 거기서는 [거절] 만 된다. 허용은 그 연결이 [`Approvals::open`] 으로 내용을 받은 요청에만 된다
//!   ([`AnswerError::NotOpened`]) — 화면이 아니라 이 허브가 지킨다. 프로젝트 탭의 연결은 대기의 수만 본다. 프로젝트 탭에 묶이는
//!   답([`McpApprovalAnswer::Window`], CLI 의 [`McpApprovalAnswer::Machine`])은 현황에서 받지 않는다 — 묶일 탭이 없을 수 있다.
//! - **프로젝트 없는 요청**(`project_register` · `open_with_upsert`)은 가장 최근에 앞에 있던 창 하나에 보인다([`Approvals::focused`]
//!   — 앱이 창 포커스를 알린다. 포커스를 모르면 가장 최근에 듣기 시작한 창). 요청에 「이 프로젝트의 것이 아니다」 표지
//!   (`notThisProject`)가 실린다. 그 창의 연결만 답한다. 그 창이 떠나면 다음 창으로 옮기고, 창이 하나도 없으면 거절한다.
//! - **CLI 허용**(결정 M5-D5): CLI 요청에 [`McpApprovalAnswer::Window`] 로 답하면 「그 프로젝트 창이 열려 있는 동안 CLI 로 온
//!   호출 전부」 에 그 툴(계획이 열쇠를 정하면 그 툴의 그 열쇠 — [`Allowance`])을 묻지 않는다([`Approvals::cli_allowed`]). 그
//!   프로젝트를 듣는 창이 모두 떠나면 사라진다.
//! - **프로젝트 없는 요청의 후보는 창의 연결뿐이다** — 창 식별자([`Approvals::listen`] 의 `window`)가 없는 연결(창 없는 Host
//!   범위 연결 등)에는 보내지 않는다. 창이 사라지면 앱이 [`Approvals::window_closed`] 로 포커스 순서에서 뺀다.
//! - 한 창의 대기는 id 순서로 보인다(화면이 차례로 띄운다).
//! - **세션당 대기 상한**([`MAX_PENDING_PER_SESSION`] — 16-m5-plan M5-14): 한 MCP 세션의 대기가 상한에 닿아 있으면 새 요청은
//!   창에 보이지 않고 곧바로 거절된다([`AskError::Backlog`]). 에이전트가 승인 요청을 쌓아 화면과 시한 대기를 채우지 못하게 —
//!   앞의 요청 하나가 끝나면 다시 받는다. 다른 세션에는 닿지 않는다.
//! - 앱이 끝날 때 [`Approvals::shutdown`] 이 대기를 모두 거둔다.
//!
//! - **붙은 사람이 없는 Host**(18-m7-plan M7-20 — 결정 M7-D10 ④): 창이 없는 Host(Relay)는 [`Approvals::require_attendance`] 로
//!   「붙은 owner Desktop 이 있는가」 를 건다. 그것이 거짓인 동안 세션은 `write` 이상을 헤드리스처럼 거절한다 — `auto_approve` ·
//!   정책 자동도 돌지 않는다([`Approvals::attended`], 판정은 `crate::policy::decide` · `crate::server`). 걸지 않은 Host(Desktop)는 늘 참이다.
//!
//! 에이전트 범위 연결(MCP 세션)은 듣지도 답하지도 못한다 — `mcp.*` 의 문(`methods::WindowsOnly`)이 거절한다. 에이전트가 자기
//! 요청에 스스로 답하는 길이 없다.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pw_core::registry::plan::{Remember, ToolPlan};
use pw_core::registry::state::scope_may_write;
use pw_rpc::{ConnectionScope, SessionId, Tier};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot, watch};

/// 사람의 답.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum McpApprovalAnswer {
    /// [거절].
    Deny,
    /// [이번만 허용].
    Once,
    /// [이 세션 동안 허용] — 그 세션 · 그 프로젝트 · 그 툴(계획이 열쇠를 정하면 그 툴의 그 열쇠).
    Session,
    /// CLI 요청의 [이 프로젝트 창이 열려 있는 동안 CLI 허용](결정 M5-D5).
    Window,
    /// 다른 머신을 겨눈 `write` · `exec` 의 [이 세션 동안 이 머신 허용](18-m7-plan M7-18 — D57 ⑤). 그 세션의 그 머신 `write` ·
    /// `exec` 에 닿고, 미신뢰 대상 · `dangerous` · 사람이 띄운 실행 · 호출마다 청하는 승인에는 닿지 않는다. CLI 요청이면
    /// [이 프로젝트 창이 열려 있는 동안 CLI 에 이 머신 허용](D61 의 꼴)이다.
    Machine,
}

/// 창에 보이는 승인 요청.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpApprovalRequest {
    /// 이 앱 안에서 요청마다 다르다. 답할 때 쓴다.
    #[specta(type = pw_rpc::JsNumber)]
    pub id: u64,
    /// 대상 프로젝트. 프로젝트 없는 쓰기면 `null`.
    pub project_id: Option<String>,
    /// 다른 머신을 겨눈 호출이면 그 머신 id(`checkout` 입력 — 18-m7-plan M7-18). 이 머신이면 `null`. 화면은 이 id 를 Desktop 의
    /// 별명으로 보인다(Relay 가 댄 이름이 아니다 — M7-P19).
    pub machine: Option<String>,
    /// 이 요청은 받은 창의 프로젝트 것이 아니다(프로젝트 없는 요청 — 가장 최근에 앞에 있던 창에 뜬다. 결정 M5-D29).
    pub not_this_project: bool,
    /// 요청한 MCP 세션(감사 행의 `session`).
    pub session: String,
    /// 요청 에이전트(`이름 버전`). 에이전트가 적은 글이다 — 화면이 거른다.
    pub client: Option<String>,
    /// CLI(`pitwall-cli`)로 온 호출이다 — 셋째 답이 [`McpApprovalAnswer::Window`] 다.
    pub cli: bool,
    pub tool: String,
    /// 툴의 선언 등급.
    pub tier: Tier,
    /// 툴이 만든 계획(요약 · 바뀔 것 · 해시).
    pub plan: ToolPlan,
    /// 이 요청이 받는 답. `dangerous` · 기억하지 않는 계획(`open_with_upsert`)은 [거절] · [이번만 허용] 둘이다.
    pub answers: Vec<McpApprovalAnswer>,
    /// 시한(초).
    #[specta(type = pw_rpc::JsNumber)]
    pub timeout_secs: u64,
    /// 시한이 끝나는 시각(Unix 밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub expires_at: i64,
}

/// `mcp.approvals` 스트림의 항목.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpApprovalEvent {
    /// 새 요청(또는 듣기 시작할 때 아직 대기 중인 요청).
    Open { request: Box<McpApprovalRequest> },
    /// 그 요청을 거뒀다(답 · 시한 초과 · 세션 끊김 · 호출 취소 · 앱 종료). 떠 있는 다이얼로그를 내린다.
    Closed {
        #[specta(type = pw_rpc::JsNumber)]
        id: u64,
    },
}

/// 현황의 목록에 보이는 대기 하나 — 이름과 상태뿐이다. 바뀔 내용(명령줄 · SQL 문장 · 파일)은 `mcp.approval.open` 이 준다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpWaitingRequest {
    /// [`McpApprovalRequest::id`].
    #[specta(type = pw_rpc::JsNumber)]
    pub id: u64,
    /// 대상 프로젝트. 프로젝트 없는 쓰기면 `null`.
    pub project_id: Option<String>,
    /// 다른 머신을 겨눈 호출이면 그 머신 id.
    pub machine: Option<String>,
    /// 요청 에이전트(`이름 버전`). 에이전트가 적은 글이다 — 화면이 거른다.
    pub client: Option<String>,
    pub cli: bool,
    pub tool: String,
    pub tier: Tier,
    /// 계획의 한 줄 요약([`ToolPlan::summary`]). 에이전트가 고른 이름이 섞인다 — 화면이 거른다.
    pub summary: String,
    /// 시한(초).
    #[specta(type = pw_rpc::JsNumber)]
    pub timeout_secs: u64,
    /// 시한이 끝나는 시각(Unix 밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub expires_at: i64,
}

/// `mcp.waiting` 스트림의 항목 — 바뀔 때마다 지금의 전부.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct McpWaiting {
    /// 이 Host 에서 기다리는 요청의 수.
    pub total: u32,
    /// 그 가운데 이 연결의 승인 창에는 뜨지 않는 것 — 다른 프로젝트의 요청. 프로젝트 탭이 알림을 낼지 이것으로 정한다.
    pub elsewhere: u32,
    /// 그 가운데 듣는 탭이 하나도 없는 것. 있는 것은 그 탭이 OS 알림을 낸다.
    pub unheard: u32,
    /// 기다리는 요청(id 순). 프로젝트 탭의 연결에는 `null` 이다 — 다른 프로젝트의 것이라 수만 준다.
    pub requests: Option<Vec<McpWaitingRequest>>,
}

/// 허용이 기억하는 단위(프로젝트를 뺀 부분): 툴 이름과 계획이 정한 열쇠(`Remember::Key` — 없으면 그 툴 전부)와 계획 등급. 툴
/// 이름이 늘 들어 있어 한 툴의 허용이 같은 열쇠를 내는 다른 툴에 닿지 않는다. 계획 등급이 들어 있어 계획 등급을 낮추는 툴
/// (`catalog::LOWERED_PLAN_TIERS`)의 낮은 계획에 준 허용이 같은 툴의 높은 계획에 닿지 않는다(17-m6-plan M6-10 — 등급이 같을 때만
/// 닿는다).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Allowance {
    pub tool: String,
    pub key: Option<String>,
    pub tier: Tier,
}

/// 세션이 청하는 것. [`Approvals::ask`].
#[derive(Debug, Clone)]
pub struct ApprovalAsk {
    pub project_id: Option<String>,
    /// 다른 머신을 겨눈 호출이면 그 머신 id([`McpApprovalRequest::machine`]).
    pub machine: Option<String>,
    pub session: String,
    pub client: Option<String>,
    pub cli: bool,
    pub tool: String,
    pub tier: Tier,
    pub plan: ToolPlan,
    pub answers: Vec<McpApprovalAnswer>,
    /// [`McpApprovalAnswer::Window`] 로 답하면 기억할 것.
    pub remember: Option<Allowance>,
    /// CLI 요청을 [`McpApprovalAnswer::Machine`] 으로 답하면 기억할 머신 id(창이 열려 있는 동안 CLI 에 이 머신 허용).
    pub remember_machine: Option<String>,
    pub timeout: Duration,
}

/// 한 MCP 세션(감사 행의 `session`)이 한꺼번에 기다리게 할 수 있는 승인 요청 수. 넘는 요청은 [`AskError::Backlog`].
pub const MAX_PENDING_PER_SESSION: usize = 8;

/// 이미 답한 요청의 id 를 기억하는 수([`AnswerError::Answered`]).
const REMEMBERED_ANSWERS: usize = 256;

/// 답 없이 끝난 까닭.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskError {
    /// 그 세션의 대기가 이미 [`MAX_PENDING_PER_SESSION`] 개다 — 창에 보이지 않았다.
    Backlog,
    /// 요청을 보일 창이 없다(그 프로젝트 창 · 프로젝트 없는 요청이면 아무 창).
    NoWindow,
    /// 묻는 도중 답할 창이 모두 떠났다.
    WindowLeft,
    /// 시한 안에 답이 없었다.
    TimedOut,
    /// 앱이 끝난다.
    Shutdown,
}

/// 답을 받지 않은 까닭.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerError {
    /// 그런 대기 요청이 없다(시한이 지났거나 거뒀거나, 모르는 id 다).
    NotFound,
    /// 다른 창이 먼저 답했다. 먼저 온 답만 효과가 있다.
    Answered,
    /// 현황의 연결이 내용을 받지([`Approvals::open`]) 않고 허용하려 했다.
    NotOpened,
    /// 그 요청에 답할 창의 연결이 아니다.
    NotYours,
    /// 그 요청이 받지 않는 답이다.
    NotOffered,
}

/// 창의 연결 하나(Host 의 RPC 세션). 프로젝트 없는 요청은 그것을 받은 연결만 답한다.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Connection(String);

impl Connection {
    /// 그 RPC 세션.
    pub fn of(session: SessionId) -> Self {
        Self(format!("{session:?}"))
    }

    /// 이름으로(시험 · 핸들러 밖).
    pub fn named(name: &str) -> Self {
        Self(name.to_owned())
    }
}

/// 답하는 연결.
#[derive(Debug, Clone)]
pub struct Answerer<'a> {
    pub scope: &'a ConnectionScope,
    pub connection: Connection,
}

/// 승인 허브. 복제하면 같은 표다.
#[derive(Clone, Default)]
pub struct Approvals {
    inner: Arc<Shared>,
}

/// 「붙은 사람이 있는가」([`Approvals::require_attendance`]).
pub type Attendance = Arc<dyn Fn() -> bool + Send + Sync>;

/// 프로젝트 없는 요청을 보일 Desktop 고르기([`Approvals::choose_front_by`]): 마지막으로 사람 입력이 있던 Desktop 의 기기 id. 모르면
/// `None`(그 요청은 거절된다).
pub type FrontDesktop = Arc<
    dyn Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Option<String>> + Send>>
        + Send
        + Sync,
>;

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    /// 걸리지 않았으면 늘 붙은 것으로 본다(Desktop — 창이 이 프로세스 안에 있다).
    attendance: Mutex<Option<Attendance>>,
    /// 걸리지 않았으면 프로젝트 없는 요청은 포커스 순서로 고른다(Desktop).
    front_desktop: Mutex<Option<FrontDesktop>>,
    /// 승인을 지나는 중인 호출 수([`Approvals::hold`]) — 끝낼 때 그 호출들이 감사 기록을 큐에 넣을 때까지 기다린다.
    holding: AtomicUsize,
}

#[derive(Default)]
struct State {
    next_request: u64,
    next_listener: u64,
    next_focus: u64,
    listeners: BTreeMap<u64, Listening>,
    /// 대기를 보는 창([`Approvals::watch`]). 순번은 `listeners` 와 함께 쓴다.
    watchers: BTreeMap<u64, Watching>,
    /// 최근에 답한 요청([`REMEMBERED_ANSWERS`] 개까지).
    answered: VecDeque<u64>,
    /// 창 식별자(웹뷰 label) → 앞에 온 순번.
    focus: HashMap<String, u64>,
    pending: BTreeMap<u64, Pending>,
    /// CLI 허용: (프로젝트, 열쇠).
    cli: BTreeSet<(String, Allowance)>,
    /// CLI 의 머신 허용: (프로젝트, 머신 id).
    cli_machines: BTreeSet<(String, String)>,
    closed: bool,
}

struct Listening {
    project: Option<String>,
    window: Option<String>,
    connection: Connection,
    tx: mpsc::UnboundedSender<McpApprovalEvent>,
}

struct Watching {
    window: Option<String>,
    connection: Connection,
    /// 이 탭의 프로젝트 — 수만 본다. 없으면 현황이라 모든 프로젝트의 대기를 본다.
    project: Option<String>,
    /// 이 연결이 내용을 받은 요청.
    opened: BTreeSet<u64>,
    tx: watch::Sender<McpWaiting>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Route {
    /// 그 프로젝트를 듣는 창 전부.
    Project(String),
    /// 그 듣기 하나(프로젝트 없는 요청).
    Listener(u64),
}

struct Pending {
    request: McpApprovalRequest,
    route: Route,
    remember: Option<Allowance>,
    remember_machine: Option<String>,
    reply: Option<oneshot::Sender<Result<McpApprovalAnswer, AskError>>>,
}

impl State {
    fn live(&self) -> impl Iterator<Item = (&u64, &Listening)> {
        self.listeners.iter().filter(|(_, l)| !l.tx.is_closed())
    }

    fn hears(&self, project: &str) -> bool {
        self.live()
            .any(|(_, l)| l.project.as_deref() == Some(project))
    }

    /// 대기를 보는 창이 있는가 — 그 프로젝트 탭이 없어도 사람이 요청을 알아채고 답할 수 있다. 창 식별자가 없는 연결은 세지 않는다.
    fn watched(&self) -> bool {
        self.watchers.values().any(|w| w.window.is_some())
    }

    /// 그 프로젝트의 요청에 답할 창이 있는가.
    fn answerable(&self, project: &str) -> bool {
        self.hears(project) || self.watched()
    }

    /// 아직 답이 없는 요청.
    fn waiting(&self) -> impl Iterator<Item = &McpApprovalRequest> {
        self.pending
            .values()
            .filter(|p| p.reply.is_some())
            .map(|p| &p.request)
    }

    fn snapshot(&self, project: Option<&str>, connection: &Connection) -> McpWaiting {
        let count = |keep: &dyn Fn(&Route) -> bool| {
            let n = self
                .pending
                .values()
                .filter(|p| p.reply.is_some() && keep(&p.route))
                .count();
            u32::try_from(n).unwrap_or(u32::MAX)
        };
        McpWaiting {
            total: count(&|_| true),
            elsewhere: count(&|route| match route {
                Route::Project(p) => project != Some(p.as_str()),
                Route::Listener(id) => self
                    .listeners
                    .get(id)
                    .is_none_or(|l| l.connection != *connection),
            }),
            unheard: count(&|route| matches!(route, Route::Project(p) if !self.hears(p))),
            requests: project
                .is_none()
                .then(|| self.waiting().map(McpWaitingRequest::of).collect()),
        }
    }

    /// 대기가 바뀌었다 — 보는 창에 지금의 것을 준다.
    fn tell(&self) {
        for w in self.watchers.values() {
            w.tx.send_if_modified(|now| {
                let next = self.snapshot(w.project.as_deref(), &w.connection);
                let changed = *now != next;
                *now = next;
                changed
            });
        }
    }

    /// 현황의 연결로 답할 수 있는 이 연결의 보기.
    fn overview(&self, by: &Answerer<'_>) -> Option<&Watching> {
        if *by.scope != ConnectionScope::Host {
            return None;
        }
        self.watchers
            .values()
            .find(|w| w.project.is_none() && w.window.is_some() && w.connection == by.connection)
    }

    /// 답할 창이 모두 떠난 프로젝트 요청을 끝낸다.
    fn end_unanswerable(&mut self) {
        let gone: Vec<u64> = self
            .pending
            .iter()
            .filter(
                |(_, p)| matches!(&p.route, Route::Project(project) if !self.answerable(project)),
            )
            .map(|(id, _)| *id)
            .collect();
        for id in gone {
            if let Some(reply) = self.pending.get_mut(&id).and_then(|p| p.reply.take()) {
                let _ = reply.send(Err(AskError::WindowLeft));
            }
        }
        self.tell();
    }

    fn gone(&self, id: u64) -> AnswerError {
        if self.answered.contains(&id) {
            AnswerError::Answered
        } else {
            AnswerError::NotFound
        }
    }

    /// 프로젝트 없는 요청을 보일 창: 가장 최근에 앞에 온 창의 가장 최근 듣기, 포커스를 모르면 가장 최근 듣기. 창 식별자가 없는
    /// 연결은 후보가 아니다. Relay 에서는 창 식별자가 붙은 Desktop 의 label(`<기기 id>/<label>` — `pw_link::link_window`)이고 창
    /// 이벤트가 오지 않아([`Approvals::focused`] 를 부르는 자리가 없다) 늘 「가장 최근 듣기」 다(18-m7-plan M7-11).
    fn front(&self) -> Option<u64> {
        self.live()
            .filter(|(_, l)| l.window.is_some())
            .max_by_key(|(id, l)| {
                let focus = l
                    .window
                    .as_ref()
                    .and_then(|w| self.focus.get(w))
                    .copied()
                    .unwrap_or(0);
                (focus, **id)
            })
            .map(|(id, _)| *id)
    }

    /// 기기 `device` 의 창(링크의 label `<기기 id>/<label>`)으로 듣는 것 가운데 가장 최근 것.
    fn front_of(&self, device: &str) -> Option<u64> {
        self.live()
            .filter(|(_, l)| {
                l.window
                    .as_deref()
                    .and_then(|w| w.rsplit_once('/'))
                    .is_some_and(|(d, _)| d == device)
            })
            .map(|(id, _)| *id)
            .max()
    }

    fn send(&mut self, route: &Route, event: &McpApprovalEvent) {
        match route {
            Route::Project(project) => {
                for l in self.listeners.values() {
                    if l.project.as_deref() == Some(project.as_str()) {
                        let _ = l.tx.send(event.clone());
                    }
                }
            }
            Route::Listener(id) => {
                if let Some(l) = self.listeners.get(id) {
                    let _ = l.tx.send(event.clone());
                }
            }
        }
    }
}

impl McpWaitingRequest {
    fn of(request: &McpApprovalRequest) -> Self {
        Self {
            id: request.id,
            project_id: request.project_id.clone(),
            machine: request.machine.clone(),
            client: request.client.clone(),
            cli: request.cli,
            tool: request.tool.clone(),
            tier: request.tier,
            summary: request.plan.summary.clone(),
            timeout_secs: request.timeout_secs,
            expires_at: request.expires_at,
        }
    }
}

/// 현황에서 받는 답인가. 프로젝트 탭이 열려 있는 동안만 서는 허용은 아니다. 서버에 보내는 명령은 이번만 허용한다
/// (24-ssh-commands-plan.md 「승인」).
fn offered_in_overview(request: &McpApprovalRequest, answer: McpApprovalAnswer) -> bool {
    match answer {
        McpApprovalAnswer::Window => false,
        McpApprovalAnswer::Machine => !request.cli,
        McpApprovalAnswer::Session => {
            !matches!(request.plan.rules.remember, Remember::Server { .. })
        }
        McpApprovalAnswer::Deny | McpApprovalAnswer::Once => true,
    }
}

impl Approvals {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// 창 하나가 듣기 시작한다. `project` 는 그 창의 프로젝트(프로젝트 창이면 — 범위 판정은 부르는 쪽이 했다), `window` 는 창
    /// 식별자(포커스 순서에 쓴다), `connection` 은 그 연결(프로젝트 없는 요청에 답할 수 있는지 가른다). 아직 대기 중인 그 창의
    /// 요청이 먼저 온다. 돌려준 것을 버리면 듣기를 그만둔다.
    pub fn listen(
        &self,
        project: Option<&str>,
        window: Option<&str>,
        connection: Connection,
    ) -> Listener {
        let (tx, rx) = mpsc::unbounded_channel();
        let mut state = self.lock();
        state.next_listener += 1;
        let id = state.next_listener;
        for pending in state.pending.values() {
            if matches!(&pending.route, Route::Project(p) if Some(p.as_str()) == project) {
                let _ = tx.send(McpApprovalEvent::Open {
                    request: Box::new(pending.request.clone()),
                });
            }
        }
        state.listeners.insert(
            id,
            Listening {
                project: project.map(str::to_owned),
                window: window.map(str::to_owned),
                connection,
                tx,
            },
        );
        state.tell();
        Listener {
            approvals: self.clone(),
            id,
            rx,
        }
    }

    /// 창이 대기를 보기 시작한다. `project` 가 없으면 모든 프로젝트의 대기를 이름과 상태만(현황 — 범위 판정은 부르는 쪽이 했다), 있으면 그 탭에 수만.
    /// 이 창이 있는 동안 탭이 없는 프로젝트의 요청도 기다린다. 돌려준 것을 버리면 그만 본다.
    pub fn watch(
        &self,
        project: Option<&str>,
        window: Option<&str>,
        connection: Connection,
    ) -> Watcher {
        let mut state = self.lock();
        state.next_listener += 1;
        let id = state.next_listener;
        let (tx, rx) = watch::channel(state.snapshot(project, &connection));
        state.watchers.insert(
            id,
            Watching {
                window: window.map(str::to_owned),
                connection,
                project: project.map(str::to_owned),
                opened: BTreeSet::new(),
                tx,
            },
        );
        Watcher {
            approvals: self.clone(),
            id,
            rx,
            first: true,
        }
    }

    /// 현황의 연결이 요청 하나의 내용을 연다. 그 연결은 이 뒤에 그 요청을 허용할 수 있다. 돌려주는 답은 현황에서 받는 것뿐이다.
    pub fn open(&self, by: &Answerer<'_>, id: u64) -> Result<McpApprovalRequest, AnswerError> {
        let mut state = self.lock();
        if state.overview(by).is_none() {
            return Err(AnswerError::NotYours);
        }
        let Some(pending) = state.pending.get(&id).filter(|p| p.reply.is_some()) else {
            return Err(state.gone(id));
        };
        let mut request = pending.request.clone();
        let whole = pending.request.clone();
        request
            .answers
            .retain(|answer| offered_in_overview(&whole, *answer));
        // 한 연결이 두 번 보고 있으면 둘 다에 적는다 — 답할 때 어느 것을 찾든 같다.
        for w in state.watchers.values_mut() {
            if w.project.is_none() && w.connection == by.connection {
                w.opened.insert(id);
            }
        }
        Ok(request)
    }

    /// 창이 없는 Host(Relay)가 「붙은 owner Desktop 이 있는가」 를 건다(결정 M7-D10 ④). 거짓인 동안 세션은 `write` 이상을 헤드리스처럼
    /// 거절한다 — 승인을 물을 사람이 없는 동안 `auto_approve` · 정책 자동으로 쓰기가 돌지 않게(로컬의 D61 — 앱이 꺼져 있으면 코어 툴만).
    pub fn require_attendance(&self, attended: Attendance) {
        *self
            .inner
            .attendance
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(attended);
    }

    /// 붙은 사람이 있는가. [`Self::require_attendance`] 를 걸지 않았으면 참.
    pub fn attended(&self) -> bool {
        let attendance = self
            .inner
            .attendance
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        attendance.is_none_or(|attended| attended())
    }

    /// 창이 없는 Host(Relay)가 프로젝트 없는 요청의 행선지를 「마지막으로 사람 입력이 있던 owner Desktop」 으로 건다(결정 M7-D3 —
    /// 열기 요청과 같은 길, `pw_core::open::desks`). 건 뒤에는 요청마다 그 Desktop 의 기기 id 를 묻고, 창 label 이 그 기기의 것
    /// (`<기기 id>/<label>` — 링크의 label)인 듣기 가운데 가장 최근 것 하나에 보인다. 모르거나 그 Desktop 에 듣는 창이 없으면 거절이다
    /// — 다른 Desktop 으로 떨어지지 않는다. 입력 시각은 Desktop 이 내고 Relay 는 비교만 한다.
    pub fn choose_front_by(&self, front: FrontDesktop) {
        *self
            .inner
            .front_desktop
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(front);
    }

    /// 창 `window` 가 앞으로 왔다(앱의 창 이벤트).
    pub fn focused(&self, window: &str) {
        let mut state = self.lock();
        state.next_focus += 1;
        let seq = state.next_focus;
        state.focus.insert(window.to_owned(), seq);
    }

    /// 창 `window` 가 사라졌다 — 포커스 순서에서 뺀다.
    pub fn window_closed(&self, window: &str) {
        self.lock().focus.remove(window);
    }

    /// 그 프로젝트 창이 열려 있는 동안의 CLI 허용이 있는가.
    pub fn cli_allowed(&self, project: &str, allowance: &Allowance) -> bool {
        self.lock()
            .cli
            .contains(&(project.to_owned(), allowance.clone()))
    }

    /// 그 프로젝트 창이 열려 있는 동안의 CLI 머신 허용이 있는가.
    pub fn cli_machine_allowed(&self, project: &str, machine: &str) -> bool {
        self.lock()
            .cli_machines
            .contains(&(project.to_owned(), machine.to_owned()))
    }

    /// 그 프로젝트를 듣는 창이 있는가 — 다른 머신을 겨누는 호출은 묶음 창이 열려 있어야 한다(05 「체크아웃」).
    pub fn hears(&self, project: &str) -> bool {
        self.lock().hears(project)
    }

    /// 대기 중인 요청 수.
    pub fn pending(&self) -> usize {
        self.lock().pending.len()
    }

    /// 듣는 창(연결) 수.
    pub fn listeners(&self) -> usize {
        self.lock().live().count()
    }

    /// 창에 묻고 답을 기다린다. 보일 창이 없으면 기다리지 않는다. 이 future 를 버리면 요청을 거둔다(창에 닫힘이 간다).
    pub async fn ask(&self, ask: ApprovalAsk) -> Result<McpApprovalAnswer, AskError> {
        // 프로젝트 없는 요청이고 행선지를 고르는 길이 걸렸으면(Relay) 그 Desktop 을 먼저 묻는다 — 묻는 동안 잠그지 않는다.
        let chooser = match ask.project_id {
            Some(_) => None,
            None => self
                .inner
                .front_desktop
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone(),
        };
        let desktop = match chooser {
            Some(choose) => Some(choose().await.ok_or(AskError::NoWindow)?),
            None => None,
        };
        let (rx, _closing) = {
            let mut state = self.lock();
            if state.closed {
                return Err(AskError::Shutdown);
            }
            let route = match (&ask.project_id, &desktop) {
                (Some(project), _) if state.answerable(project) => Route::Project(project.clone()),
                (Some(_), _) => return Err(AskError::NoWindow),
                (None, Some(device)) => {
                    Route::Listener(state.front_of(device).ok_or(AskError::NoWindow)?)
                }
                (None, None) => Route::Listener(state.front().ok_or(AskError::NoWindow)?),
            };
            let waiting = state
                .pending
                .values()
                .filter(|p| p.reply.is_some() && p.request.session == ask.session)
                .count();
            if waiting >= MAX_PENDING_PER_SESSION {
                return Err(AskError::Backlog);
            }
            state.next_request += 1;
            let id = state.next_request;
            let request = McpApprovalRequest {
                id,
                not_this_project: ask.project_id.is_none(),
                project_id: ask.project_id,
                machine: ask.machine,
                session: ask.session,
                client: ask.client,
                cli: ask.cli,
                tool: ask.tool,
                tier: ask.tier,
                plan: ask.plan,
                answers: ask.answers,
                timeout_secs: ask.timeout.as_secs(),
                expires_at: expires_at(ask.timeout),
            };
            state.send(
                &route,
                &McpApprovalEvent::Open {
                    request: Box::new(request.clone()),
                },
            );
            let (tx, rx) = oneshot::channel();
            state.pending.insert(
                id,
                Pending {
                    request,
                    route,
                    remember: ask.remember,
                    remember_machine: ask.remember_machine,
                    reply: Some(tx),
                },
            );
            state.tell();
            (
                rx,
                Closing {
                    approvals: self.clone(),
                    id,
                },
            )
        };
        match tokio::time::timeout(ask.timeout, rx).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(AskError::WindowLeft),
            Err(_) => Err(AskError::TimedOut),
        }
    }

    /// 창의 답. 그 요청에 답할 연결이고 그 요청이 받는 답이면 묻던 쪽에 넘긴다.
    pub fn answer(
        &self,
        by: &Answerer<'_>,
        id: u64,
        answer: McpApprovalAnswer,
    ) -> Result<(), AnswerError> {
        self.answer_seen(by, id, answer).map(|_| ())
    }

    /// [`Self::answer`] 인데, 허용(거절이 아닌 답)이 묻던 쪽에 닿았고 그 요청이 프로젝트의 것이면 그 프로젝트와 계획의 「사람이 본
    /// 구성」 단계([`pw_core::registry::plan::ToolPlan::seen`])를 돌려준다 — `mcp.approval.answer` 가 그 창의 연결 범위로 기록한다
    /// (17-m6-plan M6-14 ③). 묻던 쪽이 이미 그만뒀으면(끊긴 세션 — 돌지 않는다) 돌려주지 않는다.
    pub fn answer_seen(
        &self,
        by: &Answerer<'_>,
        id: u64,
        answer: McpApprovalAnswer,
    ) -> Result<Option<(String, Vec<pw_core::registry::plan::PlanSeen>)>, AnswerError> {
        let mut state = self.lock();
        let Some(pending) = state.pending.get(&id) else {
            // 답할 수 없는 연결에는 그 요청이 끝난 까닭을 알리지 않는다.
            return Err(match by.scope {
                ConnectionScope::Agent | ConnectionScope::File(_) => AnswerError::NotFound,
                ConnectionScope::Host | ConnectionScope::Project(_) => state.gone(id),
            });
        };
        let shown = match &pending.route {
            Route::Project(project) => scope_may_write(by.scope, project),
            Route::Listener(listener) => state
                .listeners
                .get(listener)
                .is_some_and(|l| l.connection == by.connection),
        };
        // 내용이 가지 않은 연결이면 현황의 길이다: 거절은 되고, 허용은 내용을 연 요청에만 된다.
        if !shown {
            let Some(watching) = state.overview(by) else {
                return Err(AnswerError::NotYours);
            };
            if answer != McpApprovalAnswer::Deny && !watching.opened.contains(&id) {
                return Err(AnswerError::NotOpened);
            }
            if !offered_in_overview(&pending.request, answer) {
                return Err(AnswerError::NotOffered);
            }
        }
        if !pending.request.answers.contains(&answer) {
            return Err(AnswerError::NotOffered);
        }
        let remember = match (&pending.route, &pending.remember, answer) {
            (Route::Project(project), Some(allowance), McpApprovalAnswer::Window) => {
                Some((project.clone(), allowance.clone()))
            }
            _ => None,
        };
        let remember_machine = match (&pending.route, &pending.remember_machine, answer) {
            (Route::Project(project), Some(machine), McpApprovalAnswer::Machine) => {
                Some((project.clone(), machine.clone()))
            }
            _ => None,
        };
        // 다른 머신을 겨눈 계획의 「사람이 본 구성」 은 이 머신의 기록이 아니다 — 그 실행이 도는 머신의 구성 열쇠 · 해시다. 이 머신
        // 프로젝트(묶음의 이 머신 멤버 창)의 `run_seen` 에 쓰면 이 머신의 같은 열쇠 기록을 덮고, 털린 Relay 가 실은 해시로 이 머신
        // 구성이 정책 자동이 된다(M7-D9 — 다른 머신 호출에 정책 자동 미적용, 리뷰 F2). 그 머신의 기록은 그 머신 Relay 의 몫(M7-20).
        let seen = match (&pending.route, answer) {
            (_, McpApprovalAnswer::Deny) => None,
            // 「사람이 본 구성」 은 그 프로젝트 탭의 연결만 기록할 수 있다(`run_seen::SeenBy`). 현황에서 허용한 실행은 다음에 다시 묻는다.
            _ if !shown => None,
            _ if pending.request.machine.is_some() => None,
            (Route::Project(project), _) if !pending.request.plan.seen.is_empty() => {
                Some((project.clone(), pending.request.plan.seen.clone()))
            }
            _ => None,
        };
        let pending = state.pending.get_mut(&id).expect("위에서 찾았다");
        let reply = pending.reply.take().ok_or(AnswerError::Answered)?;
        if reply.send(Ok(answer)).is_err() {
            // 묻던 쪽이 막 그만뒀다 — 허용을 기억하지 않는다.
            state.tell();
            return Err(AnswerError::NotFound);
        }
        if state.answered.len() == REMEMBERED_ANSWERS {
            state.answered.pop_front();
        }
        state.answered.push_back(id);
        state.tell();
        if let Some(entry) = remember {
            state.cli.insert(entry);
        }
        if let Some(entry) = remember_machine {
            state.cli_machines.insert(entry);
        }
        Ok(seen)
    }

    /// 승인을 지나는 호출 하나 — 버릴 때까지 [`Self::shutdown_and_wait`] 가 기다린다.
    pub fn hold(&self) -> Hold {
        self.inner.holding.fetch_add(1, Ordering::SeqCst);
        Hold {
            approvals: self.clone(),
        }
    }

    /// 앱이 끝난다: 대기를 모두 거두고(묻던 쪽은 [`AskError::Shutdown`]) 새 요청을 받지 않는다.
    pub fn shutdown(&self) {
        let mut state = self.lock();
        state.closed = true;
        for pending in state.pending.values_mut() {
            if let Some(reply) = pending.reply.take() {
                let _ = reply.send(Err(AskError::Shutdown));
            }
        }
        state.tell();
    }

    /// [`Self::shutdown`] 뒤 승인을 지나던 호출이 모두 끝날 때까지(감사 기록을 큐에 넣을 때까지) 기다린다 — `deadline` 까지.
    /// 블로킹이다(앱 종료 길).
    pub fn shutdown_and_wait(&self, deadline: Instant) -> bool {
        self.shutdown();
        while self.inner.holding.load(Ordering::SeqCst) > 0 {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        true
    }
}

/// [`Approvals::hold`] 의 가드.
pub struct Hold {
    approvals: Approvals,
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.approvals.inner.holding.fetch_sub(1, Ordering::SeqCst);
    }
}

/// 요청이 끝나면(답 · 시한 · future 를 버림) 표에서 빼고 보이던 창에 닫힘을 보낸다.
struct Closing {
    approvals: Approvals,
    id: u64,
}

impl Drop for Closing {
    fn drop(&mut self) {
        let mut state = self.approvals.lock();
        if let Some(pending) = state.pending.remove(&self.id) {
            state.send(&pending.route, &McpApprovalEvent::Closed { id: self.id });
            state.tell();
        }
    }
}

/// 한 창의 듣기. 버리면 빠진다.
pub struct Listener {
    approvals: Approvals,
    id: u64,
    rx: mpsc::UnboundedReceiver<McpApprovalEvent>,
}

impl Listener {
    pub async fn recv(&mut self) -> Option<McpApprovalEvent> {
        self.rx.recv().await
    }

    pub fn try_recv(&mut self) -> Option<McpApprovalEvent> {
        self.rx.try_recv().ok()
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let mut state = self.approvals.lock();
        let Some(left) = state.listeners.remove(&self.id) else {
            return;
        };
        // 그 프로젝트를 듣는 창이 모두 떠났다 — CLI 허용이 사라지고, 대기를 보는 창도 없으면 그 프로젝트의 대기를 끝낸다.
        if let Some(project) = &left.project
            && !state.hears(project)
        {
            state.cli.retain(|(p, _)| p != project);
            state.cli_machines.retain(|(p, _)| p != project);
            state.end_unanswerable();
        }
        // 이 창에 보이던 프로젝트 없는 요청은 다음 창으로 옮긴다. 창이 없으면 거절.
        let moved: Vec<u64> = state
            .pending
            .iter()
            .filter(|(_, p)| p.route == Route::Listener(self.id))
            .map(|(id, _)| *id)
            .collect();
        for id in moved {
            match state.front() {
                Some(next) => {
                    let route = Route::Listener(next);
                    let pending = state.pending.get_mut(&id).expect("위에서 골랐다");
                    pending.route = route.clone();
                    let event = McpApprovalEvent::Open {
                        request: Box::new(pending.request.clone()),
                    };
                    state.send(&route, &event);
                }
                None => {
                    let pending = state.pending.get_mut(&id).expect("위에서 골랐다");
                    if let Some(reply) = pending.reply.take() {
                        let _ = reply.send(Err(AskError::WindowLeft));
                    }
                }
            }
        }
    }
}

/// 한 창의 대기 보기([`Approvals::watch`]). 버리면 빠진다.
pub struct Watcher {
    approvals: Approvals,
    id: u64,
    rx: watch::Receiver<McpWaiting>,
    first: bool,
}

impl Watcher {
    /// 처음에는 지금의 것, 그 뒤에는 바뀔 때마다. 사이에 여러 번 바뀌었으면 마지막 것만 온다.
    pub async fn recv(&mut self) -> Option<McpWaiting> {
        if std::mem::take(&mut self.first) {
            return Some(self.rx.borrow_and_update().clone());
        }
        self.rx.changed().await.ok()?;
        Some(self.rx.borrow_and_update().clone())
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        let mut state = self.approvals.lock();
        state.watchers.remove(&self.id);
        state.end_unanswerable();
    }
}

fn expires_at(timeout: Duration) -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    i64::try_from(now + timeout.as_millis()).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> ToolPlan {
        ToolPlan::builder("test.write", Tier::Write, &serde_json::json!({})).build()
    }

    fn ask(project: Option<&str>, cli: bool) -> ApprovalAsk {
        ApprovalAsk {
            project_id: project.map(str::to_owned),
            machine: None,
            remember_machine: None,
            session: "s1".into(),
            client: Some("agent 1".into()),
            cli,
            tool: "fake_write".into(),
            tier: Tier::Write,
            plan: plan(),
            answers: vec![
                McpApprovalAnswer::Deny,
                McpApprovalAnswer::Once,
                if cli {
                    McpApprovalAnswer::Window
                } else {
                    McpApprovalAnswer::Session
                },
            ],
            remember: Some(fake_write()),
            timeout: Duration::from_secs(300),
        }
    }

    fn fake_write() -> Allowance {
        Allowance {
            tool: "fake_write".into(),
            key: None,
            tier: Tier::Write,
        }
    }

    /// 실패가 멈춤이 아니라 실패로 나오게 시한을 둔다.
    async fn within<F: Future>(f: F) -> F::Output {
        tokio::time::timeout(Duration::from_secs(10), f)
            .await
            .expect("timed out")
    }

    fn conn(n: u64) -> Connection {
        Connection::named(&n.to_string())
    }

    async fn opened(listener: &mut Listener) -> McpApprovalRequest {
        match within(listener.recv()).await {
            Some(McpApprovalEvent::Open { request }) => *request,
            other => panic!("{other:?}"),
        }
    }

    /// 리뷰 F2: 다른 머신을 겨눈 계획의 「사람이 본 구성」 은 허용해도 돌려주지 않는다 — 이 머신 프로젝트의 `run_seen` 에 쓰이지
    /// 않는다. 이 머신 계획은 그대로 돌려준다(대조).
    #[tokio::test]
    async fn a_remote_plans_seen_configuration_is_not_recorded_here() {
        let approvals = Approvals::default();
        let scope = ConnectionScope::Project("p".into());
        let by = Answerer {
            scope: &scope,
            connection: conn(1),
        };
        let mut listener = approvals.listen(Some("p"), Some("w"), conn(1));
        for machine in [None, Some("SHA256:mini")] {
            let mut request = ask(Some("p"), false);
            request.machine = machine.map(str::to_owned);
            request.plan = ToolPlan::builder("test.run", Tier::Exec, &serde_json::json!({}))
                .seen("dev", "sha256:seen")
                .build();
            let asking = tokio::spawn({
                let approvals = approvals.clone();
                async move { approvals.ask(request).await }
            });
            let shown = opened(&mut listener).await;
            let seen = approvals
                .answer_seen(&by, shown.id, McpApprovalAnswer::Once)
                .unwrap();
            match machine {
                None => assert_eq!(
                    seen.map(|(p, s)| (p, s.len())),
                    Some(("p".to_owned(), 1)),
                    "이 머신 계획은 기록한다(대조)"
                ),
                Some(_) => assert_eq!(
                    seen, None,
                    "다른 머신 계획의 seen 을 이 머신에 기록하려 했다"
                ),
            }
            assert_eq!(within(asking).await.unwrap(), Ok(McpApprovalAnswer::Once));
            let _ = within(listener.recv()).await;
        }
    }

    #[tokio::test]
    async fn no_window_of_the_project_is_an_immediate_refusal() {
        let approvals = Approvals::default();
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::NoWindow)
        );
        // 다른 프로젝트의 창 · 프로젝트 없는 창은 그 프로젝트의 요청을 받지 않는다.
        let _other = approvals.listen(Some("q"), Some("w-q"), conn(1));
        let _welcome = approvals.listen(None, Some("welcome"), conn(2));
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::NoWindow)
        );
        // 프로젝트 없는 요청은 창이 하나도 없으면 거절이다.
        let empty = Approvals::default();
        assert_eq!(empty.ask(ask(None, false)).await, Err(AskError::NoWindow));
    }

    #[tokio::test]
    async fn only_the_project_window_answers_and_the_answer_must_be_offered() {
        let approvals = Approvals::default();
        let mut window = approvals.listen(Some("p"), Some("w-p"), conn(1));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), false)).await })
        };
        let request = opened(&mut window).await;
        assert_eq!(request.project_id.as_deref(), Some("p"));
        assert!(!request.not_this_project);
        let other = ConnectionScope::Project("q".into());
        let host = ConnectionScope::Host;
        let agent = ConnectionScope::Agent;
        for scope in [&other, &host, &agent] {
            assert_eq!(
                approvals.answer(
                    &Answerer {
                        scope,
                        connection: conn(1)
                    },
                    request.id,
                    McpApprovalAnswer::Once
                ),
                Err(AnswerError::NotYours),
                "{scope:?}"
            );
        }
        let mine = ConnectionScope::Project("p".into());
        let by = Answerer {
            scope: &mine,
            connection: conn(9),
        };
        assert_eq!(
            approvals.answer(&by, request.id, McpApprovalAnswer::Window),
            Err(AnswerError::NotOffered)
        );
        approvals
            .answer(&by, request.id, McpApprovalAnswer::Session)
            .unwrap();
        assert_eq!(
            within(asking).await.unwrap(),
            Ok(McpApprovalAnswer::Session)
        );
        assert_eq!(
            within(window.recv()).await,
            Some(McpApprovalEvent::Closed { id: request.id })
        );
        assert_eq!(
            approvals.answer(&by, request.id, McpApprovalAnswer::Once),
            Err(AnswerError::Answered),
            "이미 답했다"
        );
        assert_eq!(approvals.pending(), 0);
    }

    /// 세션당 대기 상한(16-m5-plan M5-14): 그 세션의 아홉째 요청은 창에 보이지 않고 곧바로 거절되고 앞 여덟은 그대로 기다린다. 하나가
    /// 끝나면 다시 받는다. 다른 세션의 요청은 상한에 닿지 않는다.
    #[tokio::test]
    async fn a_session_cannot_pile_up_more_than_the_pending_limit() {
        let approvals = Approvals::default();
        let mut window = approvals.listen(Some("p"), Some("w-p"), conn(1));
        let mut asking = Vec::new();
        for _ in 0..MAX_PENDING_PER_SESSION {
            let approvals = approvals.clone();
            asking.push(tokio::spawn(async move {
                approvals.ask(ask(Some("p"), false)).await
            }));
        }
        let mut shown = Vec::new();
        for _ in 0..MAX_PENDING_PER_SESSION {
            shown.push(opened(&mut window).await);
        }
        assert_eq!(approvals.pending(), MAX_PENDING_PER_SESSION);
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::Backlog)
        );
        assert!(
            window.try_recv().is_none(),
            "넘친 요청은 창에 보이지 않는다"
        );
        assert_eq!(
            approvals.pending(),
            MAX_PENDING_PER_SESSION,
            "앞 여덟은 그대로다"
        );
        assert!(asking.iter().all(|t| !t.is_finished()));
        // 다른 세션은 상한과 무관하다.
        let other = {
            let approvals = approvals.clone();
            tokio::spawn(async move {
                approvals
                    .ask(ApprovalAsk {
                        session: "s2".into(),
                        ..ask(Some("p"), false)
                    })
                    .await
            })
        };
        let other_request = opened(&mut window).await;
        assert_eq!(other_request.session, "s2");
        // 하나에 답하면 그 세션이 다시 묻는다.
        let mine = ConnectionScope::Project("p".into());
        let by = Answerer {
            scope: &mine,
            connection: conn(1),
        };
        approvals
            .answer(&by, shown[0].id, McpApprovalAnswer::Deny)
            .unwrap();
        assert_eq!(
            within(asking.remove(0)).await.unwrap(),
            Ok(McpApprovalAnswer::Deny)
        );
        assert_eq!(
            within(window.recv()).await,
            Some(McpApprovalEvent::Closed { id: shown[0].id })
        );
        let again = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), false)).await })
        };
        let request = opened(&mut window).await;
        assert_eq!(request.session, "s1");
        approvals.shutdown();
        assert_eq!(within(again).await.unwrap(), Err(AskError::Shutdown));
        assert_eq!(within(other).await.unwrap(), Err(AskError::Shutdown));
    }

    /// 시한은 가짜 시계(tokio 의 멈춘 시간)로 본다.
    #[tokio::test(start_paused = true)]
    async fn an_unanswered_request_times_out_and_is_withdrawn() {
        let approvals = Approvals::default();
        let mut window = approvals.listen(Some("p"), None, conn(1));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), false)).await })
        };
        let request = opened(&mut window).await;
        assert_eq!(request.timeout_secs, 300);
        tokio::time::advance(Duration::from_secs(299)).await;
        assert_eq!(approvals.pending(), 1);
        tokio::time::advance(Duration::from_secs(2)).await;
        assert_eq!(within(asking).await.unwrap(), Err(AskError::TimedOut));
        assert_eq!(
            within(window.recv()).await,
            Some(McpApprovalEvent::Closed { id: request.id })
        );
    }

    /// 묻던 future 를 버리면(세션 끊김 · 호출 취소) 요청이 거둬지고, 그 뒤의 [허용] 은 받지 않는다.
    #[tokio::test]
    async fn dropping_the_ask_withdraws_it_and_a_late_answer_is_refused() {
        let approvals = Approvals::default();
        let mut window = approvals.listen(Some("p"), None, conn(1));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), true)).await })
        };
        let request = opened(&mut window).await;
        asking.abort();
        let _ = asking.await;
        assert_eq!(
            within(window.recv()).await,
            Some(McpApprovalEvent::Closed { id: request.id })
        );
        let mine = ConnectionScope::Project("p".into());
        assert_eq!(
            approvals.answer(
                &Answerer {
                    scope: &mine,
                    connection: conn(1)
                },
                request.id,
                McpApprovalAnswer::Window
            ),
            Err(AnswerError::NotFound)
        );
        assert!(
            !approvals.cli_allowed("p", &fake_write()),
            "거둔 요청의 CLI 허용을 기억했다"
        );
    }

    #[tokio::test]
    async fn the_cli_allowance_lasts_while_a_project_window_listens() {
        let approvals = Approvals::default();
        let mut first = approvals.listen(Some("p"), Some("w1"), conn(1));
        let second = approvals.listen(Some("p"), Some("w1"), conn(2));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), true)).await })
        };
        let request = opened(&mut first).await;
        let mine = ConnectionScope::Project("p".into());
        approvals
            .answer(
                &Answerer {
                    scope: &mine,
                    connection: conn(1),
                },
                request.id,
                McpApprovalAnswer::Window,
            )
            .unwrap();
        assert_eq!(within(asking).await.unwrap(), Ok(McpApprovalAnswer::Window));
        assert!(approvals.cli_allowed("p", &fake_write()));
        assert!(!approvals.cli_allowed(
            "p",
            &Allowance {
                tool: "other_tool".into(),
                key: None,
                tier: Tier::Write,
            }
        ));
        assert!(
            !approvals.cli_allowed(
                "p",
                &Allowance {
                    tier: Tier::Exec,
                    ..fake_write()
                }
            ),
            "다른 계획 등급"
        );
        assert!(!approvals.cli_allowed("q", &fake_write()));
        drop(first);
        assert!(
            approvals.cli_allowed("p", &fake_write()),
            "아직 그 프로젝트 창이 듣는다"
        );
        drop(second);
        assert!(
            !approvals.cli_allowed("p", &fake_write()),
            "창을 닫으면 사라진다"
        );
    }

    #[tokio::test]
    async fn closing_the_last_project_window_ends_its_requests() {
        let approvals = Approvals::default();
        let window = approvals.listen(Some("p"), None, conn(1));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(Some("p"), false)).await })
        };
        while approvals.pending() == 0 {
            tokio::task::yield_now().await;
        }
        drop(window);
        assert_eq!(within(asking).await.unwrap(), Err(AskError::WindowLeft));
    }

    /// 프로젝트 없는 요청은 가장 최근에 앞에 온 창 하나에 「이 프로젝트의 것이 아니다」 로 보이고 그 창의 연결만 답한다.
    #[tokio::test]
    async fn a_projectless_request_goes_to_the_front_window_only() {
        let approvals = Approvals::default();
        let mut a = approvals.listen(Some("p"), Some("w-a"), conn(1));
        let mut b = approvals.listen(None, Some("w-b"), conn(2));
        // 포커스를 모르면 가장 최근에 듣기 시작한 창(b). a 가 앞으로 오면 a.
        approvals.focused("w-b");
        approvals.focused("w-a");
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(None, false)).await })
        };
        let request = opened(&mut a).await;
        assert!(request.not_this_project);
        assert_eq!(request.project_id, None);
        assert!(b.try_recv().is_none(), "다른 창에 보였다");
        let host = ConnectionScope::Host;
        assert_eq!(
            approvals.answer(
                &Answerer {
                    scope: &host,
                    connection: conn(2)
                },
                request.id,
                McpApprovalAnswer::Once
            ),
            Err(AnswerError::NotYours)
        );
        // 그 창이 떠나면 다음 창으로 옮긴다.
        drop(a);
        let moved = opened(&mut b).await;
        assert_eq!(moved.id, request.id);
        approvals
            .answer(
                &Answerer {
                    scope: &host,
                    connection: conn(2),
                },
                request.id,
                McpApprovalAnswer::Deny,
            )
            .unwrap();
        assert_eq!(within(asking).await.unwrap(), Ok(McpApprovalAnswer::Deny));
    }

    #[tokio::test]
    async fn without_focus_the_latest_listener_gets_the_projectless_request() {
        let approvals = Approvals::default();
        let mut older = approvals.listen(None, Some("w-old"), conn(1));
        let mut newer = approvals.listen(Some("p"), Some("w-new"), conn(2));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(None, false)).await })
        };
        opened(&mut newer).await;
        assert!(older.try_recv().is_none());
        drop(newer);
        drop(older);
        assert_eq!(within(asking).await.unwrap(), Err(AskError::WindowLeft));
    }

    #[tokio::test]
    async fn shutdown_withdraws_everything() {
        let approvals = Approvals::default();
        let _window = approvals.listen(Some("p"), None, conn(1));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move {
                let _hold = approvals.hold();
                approvals.ask(ask(Some("p"), false)).await
            })
        };
        while approvals.pending() == 0 {
            tokio::task::yield_now().await;
        }
        let waiter = {
            let approvals = approvals.clone();
            std::thread::spawn(move || {
                approvals.shutdown_and_wait(Instant::now() + Duration::from_secs(5))
            })
        };
        assert_eq!(within(asking).await.unwrap(), Err(AskError::Shutdown));
        assert!(waiter.join().unwrap());
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::Shutdown)
        );
    }

    /// 창 식별자가 없는 연결(창 없는 Host 범위 연결 등)은 프로젝트 없는 요청의 후보가 아니다.
    #[tokio::test]
    async fn a_connection_without_a_window_never_gets_a_projectless_request() {
        let approvals = Approvals::default();
        let mut windowless = approvals.listen(None, None, conn(1));
        assert_eq!(
            within(approvals.ask(ask(None, false))).await,
            Err(AskError::NoWindow),
            "창이 없는 연결만 있다"
        );
        let mut window = approvals.listen(Some("p"), Some("w-p"), conn(2));
        let later = approvals.listen(None, None, conn(3));
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(None, false)).await })
        };
        let request = opened(&mut window).await;
        assert!(request.not_this_project);
        assert!(windowless.try_recv().is_none());
        drop(later);
        // 창이 떠나면 창 없는 연결로 옮기지 않고 거절한다.
        drop(window);
        assert_eq!(within(asking).await.unwrap(), Err(AskError::WindowLeft));
        assert!(windowless.try_recv().is_none());
    }

    /// 사라진 창은 포커스 순서에서 빠진다 — 같은 식별자의 듣기가 남아 있어도 앞에 온 순번을 잃는다.
    #[tokio::test]
    async fn a_closed_window_leaves_the_focus_order() {
        let approvals = Approvals::default();
        let mut a = approvals.listen(None, Some("w-a"), conn(1));
        let mut b = approvals.listen(None, Some("w-b"), conn(2));
        approvals.focused("w-b");
        approvals.focused("w-a");
        approvals.window_closed("w-a");
        let asking = {
            let approvals = approvals.clone();
            tokio::spawn(async move { approvals.ask(ask(None, false)).await })
        };
        let request = opened(&mut b).await;
        assert!(a.try_recv().is_none(), "닫힌 창의 순번이 남았다");
        drop(b);
        let moved = opened(&mut a).await;
        assert_eq!(moved.id, request.id);
        drop(a);
        assert_eq!(within(asking).await.unwrap(), Err(AskError::WindowLeft));
    }

    /// [이번만 허용] · [거절] 은 CLI 허용으로 기억하지 않는다 — [창이 열려 있는 동안 CLI 허용] 만.
    #[tokio::test]
    async fn only_the_window_answer_is_remembered_for_the_cli() {
        let approvals = Approvals::default();
        let mut window = approvals.listen(Some("p"), Some("w-p"), conn(1));
        let scope = ConnectionScope::Project("p".into());
        for answer in [McpApprovalAnswer::Once, McpApprovalAnswer::Deny] {
            let asking = {
                let approvals = approvals.clone();
                tokio::spawn(async move { approvals.ask(ask(Some("p"), true)).await })
            };
            let request = opened(&mut window).await;
            approvals
                .answer(
                    &Answerer {
                        scope: &scope,
                        connection: conn(1),
                    },
                    request.id,
                    answer,
                )
                .unwrap();
            assert_eq!(within(asking).await.unwrap(), Ok(answer));
            assert_eq!(
                within(window.recv()).await,
                Some(McpApprovalEvent::Closed { id: request.id })
            );
            assert!(
                !approvals.cli_allowed("p", &fake_write()),
                "{answer:?} 를 CLI 허용으로 기억했다"
            );
        }
    }

    const HOST: ConnectionScope = ConnectionScope::Host;

    fn host(n: u64) -> Answerer<'static> {
        Answerer {
            scope: &HOST,
            connection: conn(n),
        }
    }

    fn asking(
        approvals: &Approvals,
        ask: ApprovalAsk,
    ) -> tokio::task::JoinHandle<Result<McpApprovalAnswer, AskError>> {
        let approvals = approvals.clone();
        tokio::spawn(async move { approvals.ask(ask).await })
    }

    /// 현황이 받은 다음 목록 가운데 대기가 `n` 개인 것.
    async fn listed(watcher: &mut Watcher, n: usize) -> Vec<McpWaitingRequest> {
        loop {
            let now = within(watcher.recv()).await.expect("the hub is alive");
            let requests = now.requests.expect("the overview sees the requests");
            assert_eq!(now.total as usize, requests.len());
            if requests.len() == n {
                return requests;
            }
        }
    }

    /// 탭이 없는 프로젝트의 요청은 대기를 보는 창이 있으면 기다리고, 현황에서 거절하면 묻던 쪽이 거절을 받는다.
    #[tokio::test]
    async fn a_request_without_a_tab_waits_for_the_overview_and_can_be_denied_there() {
        let approvals = Approvals::default();
        let mut overview = approvals.watch(None, Some("new-tab"), conn(1));
        assert!(listed(&mut overview, 0).await.is_empty());
        let waiting = asking(&approvals, ask(Some("p"), false));
        let shown = listed(&mut overview, 1).await.remove(0);
        assert_eq!(shown.project_id.as_deref(), Some("p"));
        assert_eq!(shown.tool, "fake_write");
        // 뒤에 연 그 프로젝트 탭도 같은 요청을 받는다.
        let mut tab = approvals.listen(Some("p"), Some("w-p"), conn(2));
        assert_eq!(opened(&mut tab).await.id, shown.id);
        approvals
            .answer(&host(1), shown.id, McpApprovalAnswer::Deny)
            .unwrap();
        assert_eq!(within(waiting).await.unwrap(), Ok(McpApprovalAnswer::Deny));
        assert!(listed(&mut overview, 0).await.is_empty());
        assert_eq!(
            within(tab.recv()).await,
            Some(McpApprovalEvent::Closed { id: shown.id }),
            "프로젝트 탭의 창도 내려간다"
        );
    }

    /// 목록에서는 허용할 수 없다 — 내용을 연 연결만, 연 요청만.
    #[tokio::test]
    async fn the_overview_allows_only_a_request_whose_content_it_opened() {
        let approvals = Approvals::default();
        let mut first = approvals.watch(None, Some("new-tab"), conn(1));
        let _second = approvals.watch(None, Some("new-tab-2"), conn(2));
        let one = asking(&approvals, ask(Some("p"), false));
        let a = listed(&mut first, 1).await.remove(0).id;
        let two = asking(&approvals, ask(Some("q"), false));
        let b = listed(&mut first, 2).await.remove(1).id;
        for answer in [McpApprovalAnswer::Once, McpApprovalAnswer::Session] {
            assert_eq!(
                approvals.answer(&host(1), a, answer),
                Err(AnswerError::NotOpened),
                "{answer:?}"
            );
        }
        let request = approvals.open(&host(1), a).unwrap();
        assert_eq!(request.plan, plan());
        assert_eq!(
            approvals.answer(&host(2), a, McpApprovalAnswer::Once),
            Err(AnswerError::NotOpened),
            "다른 창이 연 것으로는 허용할 수 없다"
        );
        assert_eq!(
            approvals.answer(&host(1), b, McpApprovalAnswer::Once),
            Err(AnswerError::NotOpened),
            "다른 요청을 연 것으로는 허용할 수 없다"
        );
        approvals
            .answer(&host(1), a, McpApprovalAnswer::Once)
            .unwrap();
        assert_eq!(within(one).await.unwrap(), Ok(McpApprovalAnswer::Once));
        assert!(!two.is_finished());
        two.abort();
    }

    /// 현황이 아닌 연결은 다른 프로젝트의 요청을 열지도 답하지도 못한다: 수만 보는 프로젝트 탭 · 보고 있지 않은 연결 · 창이 없는
    /// 연결 · 에이전트.
    #[tokio::test]
    async fn only_a_window_showing_the_overview_opens_or_answers_other_projects() {
        let approvals = Approvals::default();
        let mut tab = approvals.watch(Some("q"), Some("w-q"), conn(1));
        let _windowless = approvals.watch(None, None, conn(2));
        let waiting = asking(&approvals, ask(Some("p"), false));
        let now = loop {
            let now = within(tab.recv()).await.unwrap();
            if now.total == 1 {
                break now;
            }
        };
        assert_eq!(now.requests, None, "프로젝트 탭은 수만 본다");
        let q = ConnectionScope::Project("q".into());
        for (scope, connection) in [
            (&q, conn(1)),
            (&HOST, conn(1)),
            (&HOST, conn(2)),
            (&HOST, conn(3)),
            (&ConnectionScope::Agent, conn(1)),
        ] {
            let by = Answerer { scope, connection };
            assert_eq!(approvals.open(&by, 1), Err(AnswerError::NotYours), "{by:?}");
            assert_eq!(
                approvals.answer(&by, 1, McpApprovalAnswer::Deny),
                Err(AnswerError::NotYours),
                "{by:?}"
            );
        }
        // 같은 연결이 모두 보고 있어도 범위가 프로젝트 · 에이전트면 현황이 아니다.
        let _all = approvals.watch(None, Some("w-q"), conn(5));
        for scope in [&q, &ConnectionScope::Agent] {
            let by = Answerer {
                scope,
                connection: conn(5),
            };
            assert_eq!(approvals.open(&by, 1), Err(AnswerError::NotYours), "{by:?}");
        }
        assert!(!waiting.is_finished());
        waiting.abort();
    }

    /// 두 창이 함께 답하면 먼저 온 것만 받는다. 끝난 요청은 다시 열지도 허용하지도 못한다.
    #[tokio::test]
    async fn the_first_answer_wins_and_an_ended_request_cannot_be_allowed_again() {
        let approvals = Approvals::default();
        let mut overview = approvals.watch(None, Some("new-tab"), conn(1));
        let mut tab = approvals.listen(Some("p"), Some("w-p"), conn(2));
        let p = ConnectionScope::Project("p".into());
        let by_tab = Answerer {
            scope: &p,
            connection: conn(2),
        };
        let waiting = asking(&approvals, ask(Some("p"), false));
        let id = opened(&mut tab).await.id;
        approvals.open(&host(1), id).unwrap();
        approvals
            .answer(&by_tab, id, McpApprovalAnswer::Deny)
            .unwrap();
        assert_eq!(
            approvals.answer(&host(1), id, McpApprovalAnswer::Once),
            Err(AnswerError::Answered)
        );
        assert_eq!(within(waiting).await.unwrap(), Ok(McpApprovalAnswer::Deny));
        listed(&mut overview, 0).await;
        // 묻던 쪽이 떠난 뒤에도 같다.
        assert_eq!(
            approvals.answer(&host(1), id, McpApprovalAnswer::Once),
            Err(AnswerError::Answered)
        );
        assert_eq!(approvals.open(&host(1), id), Err(AnswerError::Answered));
        assert_eq!(approvals.open(&host(1), 99), Err(AnswerError::NotFound));
    }

    /// 프로젝트 탭은 자기 승인 창에 뜨는 요청을 「다른 프로젝트의 것」 으로 세지 않고, 그 프로젝트의 탭이 열리면 듣는 탭이 없는 수가 준다.
    #[tokio::test]
    async fn a_tab_counts_the_requests_it_does_not_show_itself() {
        async fn counts(w: &mut Watcher, total: u32) -> (u32, u32) {
            loop {
                let now = within(w.recv()).await.unwrap();
                if now.total == total {
                    return (now.elsewhere, now.unheard);
                }
            }
        }
        let approvals = Approvals::default();
        let mut tab = approvals.watch(Some("q"), Some("w-q"), conn(1));
        let _own = approvals.listen(Some("q"), Some("w-q"), conn(1));
        let _free = approvals.listen(None, Some("new-tab"), conn(2));
        let mut overview = approvals.watch(None, Some("new-tab"), conn(2));
        let mine = asking(&approvals, ask(Some("q"), false));
        assert_eq!(counts(&mut tab, 1).await, (0, 0), "이 탭의 승인 창에 뜬다");
        let other = asking(&approvals, ask(Some("p"), false));
        assert_eq!(counts(&mut tab, 2).await, (1, 1));
        approvals.focused("new-tab");
        let free = asking(&approvals, ask(None, false));
        assert_eq!(counts(&mut tab, 3).await, (2, 1), "새 탭 화면에 떴다");
        assert_eq!(counts(&mut overview, 3).await, (2, 1));
        let _late = approvals.listen(Some("p"), Some("w-p"), conn(3));
        assert_eq!(counts(&mut tab, 3).await, (2, 0));
        for task in [mine, other, free] {
            task.abort();
        }
    }

    /// 답할 창이 모두 닫히면 끝난다. 탭이 없는 프로젝트의 요청은 마지막 현황이 닫힐 때다.
    #[tokio::test]
    async fn closing_every_window_ends_the_waiting_requests() {
        let approvals = Approvals::default();
        let first = approvals.watch(None, Some("new-tab"), conn(1));
        let mut second = approvals.watch(None, Some("new-tab-2"), conn(2));
        let tab = approvals.listen(Some("p"), Some("w-p"), conn(3));
        let waiting = asking(&approvals, ask(Some("p"), false));
        listed(&mut second, 1).await;
        drop(tab);
        drop(first);
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished(), "아직 현황이 하나 있다");
        assert_eq!(approvals.pending(), 1);
        drop(second);
        assert_eq!(within(waiting).await.unwrap(), Err(AskError::WindowLeft));
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::NoWindow),
            "창이 없으면 기다리지 않는다"
        );
        // 창이 없는 연결이 보고 있는 것은 창이 아니다.
        let _windowless = approvals.watch(None, None, conn(4));
        assert_eq!(
            within(approvals.ask(ask(Some("p"), false))).await,
            Err(AskError::NoWindow)
        );
    }

    /// 현황만 보고 있어도 시한은 같다.
    #[tokio::test(start_paused = true)]
    async fn a_request_seen_only_in_the_overview_times_out() {
        let approvals = Approvals::default();
        let mut overview = approvals.watch(None, Some("new-tab"), conn(1));
        let waiting = asking(&approvals, ask(Some("p"), false));
        let id = listed(&mut overview, 1).await.remove(0).id;
        approvals.open(&host(1), id).unwrap();
        tokio::time::advance(Duration::from_secs(301)).await;
        assert_eq!(within(waiting).await.unwrap(), Err(AskError::TimedOut));
        assert_eq!(
            approvals.answer(&host(1), id, McpApprovalAnswer::Once),
            Err(AnswerError::NotFound)
        );
    }

    /// 프로젝트 탭에 묶이는 허용은 현황에서 고를 수 없고, 현황에서 허용한 것은 「사람이 본 구성」 으로 돌려주지 않는다.
    #[tokio::test]
    async fn the_overview_grants_nothing_tied_to_a_project_tab() {
        let approvals = Approvals::default();
        let mut overview = approvals.watch(None, Some("new-tab"), conn(1));
        let mut cli = ask(Some("p"), true);
        cli.answers.push(McpApprovalAnswer::Machine);
        cli.remember_machine = Some("m".into());
        cli.plan = ToolPlan::builder("test.run", Tier::Exec, &serde_json::json!({}))
            .seen("dev", "sha256:seen")
            .build();
        let waiting = asking(&approvals, cli);
        let id = listed(&mut overview, 1).await.remove(0).id;
        assert_eq!(
            approvals.open(&host(1), id).unwrap().answers,
            [McpApprovalAnswer::Deny, McpApprovalAnswer::Once]
        );
        for answer in [McpApprovalAnswer::Window, McpApprovalAnswer::Machine] {
            assert_eq!(
                approvals.answer(&host(1), id, answer),
                Err(AnswerError::NotOffered),
                "{answer:?}"
            );
        }
        assert_eq!(
            approvals.answer_seen(&host(1), id, McpApprovalAnswer::Once),
            Ok(None)
        );
        assert_eq!(within(waiting).await.unwrap(), Ok(McpApprovalAnswer::Once));
        assert!(!approvals.cli_allowed("p", &fake_write()));
        assert!(!approvals.cli_machine_allowed("p", "m"));
    }
}
