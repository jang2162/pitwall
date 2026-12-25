//! 서버의 준비(22-run-history-plan 「준비 조건」) — `[ready]` 가 있는 실행을 보고 있다가 준비를 가른다. 조건의 꼴은
//! `crate::config::ready` 다.
//!
//! - **포트**: 그 실행의 프로세스 트리가 듣거나(`super::ports` 의 폴링) 루프백으로 이어지면 준비다. 띄우기 전부터 열려 있던 포트는
//!   루프백 연결로 판정하지 않는다 — 다른 프로그램의 포트에 붙은 채 다음 단계가 돈다. compose 는 예외다(포트를 docker 가 들어 트리에
//!   없다 — 이미 떠 있는 컨테이너에 붙는 `up` 도 준비다). 이어지면 바로 끊고 다시 묻지 않는다.
//! - **로그**: 줄마다 터미널 제어를 걷은 글에 정규식을 맞춘다. 아직 줄바꿈이 오지 않은 마지막 줄도 본다(프롬프트).
//! - 시한이 지나면 `timedOut` 이고, 그 뒤에도 끝날 때까지 본다 — 늦게라도 준비되면 `ready` 다. 서버를 끄지 않는다.

use std::sync::{Arc, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::time::{Instant, MissedTickBehavior};

use super::tool::clean_line;
use super::{Inner, Run, RunExit, RunState, lock, now_ms};
use crate::config::{ReadyConfig, ReadyWhen};
use crate::pty::CHUNK;

/// 준비 상태가 바뀔 때 버스로 내는 이벤트(프로젝트 범위). payload 는 `RunInfo`.
pub const TOPIC_READY: &str = "run.ready";
pw_rpc::rpc_event!(TOPIC_READY, roles: [Owner, Mobile, Readonly]);

/// 포트를 보는 간격. 시한이 지난 뒤에는 뜸하게 본다.
const POLL: Duration = Duration::from_millis(200);
const POLL_LATE: Duration = Duration::from_secs(2);
const CONNECT: Duration = Duration::from_millis(500);
/// 줄바꿈이 오지 않은 줄에서 보는 앞부분의 상한 — 줄바꿈 없이 쏟아지는 출력을 조각마다 처음부터 다시 훑지 않게.
const PARTIAL_MAX: usize = 8 * 1024;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RunReadyState {
    /// Started, not ready yet.
    Waiting,
    Ready,
    /// Not ready within its `timeout`. It keeps running, and becomes `ready` if it gets there later.
    TimedOut,
}

/// Readiness of a server — a run whose configuration has `ready`.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunReady {
    pub state: RunReadyState,
    /// The port it waits for, if `ready.port` is set.
    pub port: Option<u16>,
    /// The regular expression it waits for in the output, if `ready.log` is set.
    pub log: Option<String>,
    #[specta(type = pw_rpc::JsNumber)]
    pub timeout_ms: u64,
    /// When it became ready (Unix milliseconds).
    #[specta(type = Option<pw_rpc::JsNumber>)]
    pub ready_at: Option<i64>,
}

/// 실행 하나가 쥔 준비 조건.
#[derive(Debug, Clone)]
pub(super) struct Condition {
    when: ReadyWhen,
    pub(super) timeout: Duration,
    /// 띄우기 전부터 그 포트가 열려 있었고, 그 실행의 트리가 듣는 것만 믿는다(머리 주석 「포트」).
    own_port_only: bool,
}

impl Condition {
    /// 띄우기 **전에** 부른다(블로킹 — 포트가 이미 열려 있는지 본다). `compose` 는 포트를 docker 가 듣는 실행.
    pub(super) fn before_launch(config: &ReadyConfig, compose: bool) -> Result<Self, String> {
        let (when, timeout) = config.parse()?;
        let own_port_only = match when {
            ReadyWhen::Port(port) => {
                !compose
                    && loopback(port)
                        .iter()
                        .any(|at| std::net::TcpStream::connect_timeout(at, CONNECT).is_ok())
            }
            ReadyWhen::Log(_) => false,
        };
        Ok(Self {
            when,
            timeout,
            own_port_only,
        })
    }

    pub(super) fn waiting(&self) -> RunReady {
        RunReady {
            state: RunReadyState::Waiting,
            port: match self.when {
                ReadyWhen::Port(port) => Some(port),
                ReadyWhen::Log(_) => None,
            },
            log: match &self.when {
                ReadyWhen::Port(_) => None,
                ReadyWhen::Log(pattern) => Some(pattern.as_str().to_owned()),
            },
            timeout_ms: u64::try_from(self.timeout.as_millis()).unwrap_or(u64::MAX),
            ready_at: None,
        }
    }

    /// 사람이 읽을 까닭(시한을 넘긴 사슬의 오류).
    pub(super) fn text(&self) -> String {
        match &self.when {
            ReadyWhen::Port(port) if self.own_port_only => {
                format!("port {port}, which another program was already using when it started")
            }
            ReadyWhen::Port(port) => format!("port {port}"),
            ReadyWhen::Log(_) => "the line in `ready.log`".to_owned(),
        }
    }
}

fn loopback(port: u16) -> [std::net::SocketAddr; 2] {
    [
        (std::net::Ipv4Addr::LOCALHOST, port).into(),
        (std::net::Ipv6Addr::LOCALHOST, port).into(),
    ]
}

async fn accepts(port: u16) -> bool {
    for at in loopback(port) {
        if let Ok(Ok(_)) = tokio::time::timeout(CONNECT, tokio::net::TcpStream::connect(at)).await {
            return true;
        }
    }
    false
}

/// 출력에서 줄을 하나씩 꺼내 맞춘다.
#[derive(Default)]
struct Lines {
    next: u64,
    partial: Vec<u8>,
}

impl Lines {
    /// 지금까지 쌓인 출력에 맞는 줄이 있는가.
    fn matched(&mut self, run: &Run, pattern: &regex::Regex) -> bool {
        loop {
            let slice = run.with_log(|log| log.read(self.next, CHUNK));
            if slice.bytes.is_empty() {
                return !self.partial.is_empty() && pattern.is_match(&clean_line(&self.partial));
            }
            if slice.from > self.next {
                // 보기 전에 버퍼에서 버려졌다 — 앞 조각과 이어 붙이면 없던 줄이 생긴다.
                self.partial.clear();
            }
            self.next = slice.end();
            for piece in slice.bytes.split_inclusive(|&b| b == b'\n') {
                let line = piece.strip_suffix(b"\n");
                let body = line.unwrap_or(piece);
                let room = PARTIAL_MAX.saturating_sub(self.partial.len());
                self.partial
                    .extend_from_slice(&body[..body.len().min(room)]);
                if line.is_some() {
                    let text = clean_line(&self.partial);
                    self.partial.clear();
                    if pattern.is_match(&text) {
                        return true;
                    }
                }
            }
        }
    }
}

/// 준비될 때까지(또는 끝날 때까지) 본다. 시작을 알린 뒤에 띄운다 — `run.ready` 가 `run.started` 보다 먼저 나가지 않게.
pub(super) async fn watch(run: Arc<Run>, runs: Weak<Inner>, condition: Condition) {
    let deadline = Instant::now() + condition.timeout;
    let mut late = false;
    let mut changed = run.subscribe();
    let mut lines = Lines::default();
    let mut poll = tokio::time::interval(POLL);
    poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let by_port = matches!(condition.when, ReadyWhen::Port(_));
    let mut look = true;
    loop {
        changed.borrow_and_update();
        if run.state() == RunState::Exited {
            return;
        }
        let ready = match &condition.when {
            ReadyWhen::Port(port) => {
                run.listens(*port) || (look && !condition.own_port_only && accepts(*port).await)
            }
            ReadyWhen::Log(pattern) => lines.matched(&run, pattern),
        };
        if ready {
            set(&run, &runs, RunReadyState::Ready);
            return;
        }
        tokio::select! {
            next = changed.changed() => {
                if next.is_err() {
                    return;
                }
                // 출력이 올 때마다 포트를 두드리지 않는다.
                look = false;
            }
            _ = poll.tick(), if by_port => look = true,
            () = tokio::time::sleep_until(deadline), if !late => {
                late = true;
                poll = tokio::time::interval(POLL_LATE);
                poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
                set(&run, &runs, RunReadyState::TimedOut);
            }
        }
    }
}

fn set(run: &Run, runs: &Weak<Inner>, state: RunReadyState) {
    {
        let status = lock(&run.status);
        let mut ready = lock(&run.ready);
        let Some(ready) = ready.as_mut().filter(|_| status.state != RunState::Exited) else {
            return;
        };
        ready.state = state;
        if state == RunReadyState::Ready {
            ready.ready_at = Some(now_ms());
        }
    }
    run.bump();
    if let Some(inner) = runs.upgrade() {
        super::ports::announce_as(&inner, run, TOPIC_READY);
    }
}

/// 사슬이 서버 단계를 기다린 결과.
pub(super) enum Waited {
    Ready,
    TimedOut,
    Exited(RunExit),
}

/// 준비되거나 끝나거나 `timeout` 이 지날 때까지 기다린다. 시한은 부른 때부터다 — 이미 돌던 서버를 다시 쓰는 사슬도 제 시한을 다 쓴다.
pub(super) async fn wait(run: &Run, timeout: Duration) -> Waited {
    let mut changed = run.subscribe();
    let until = Instant::now() + timeout;
    loop {
        changed.borrow_and_update();
        if let Some(exit) = lock(&run.status).exit.clone() {
            return Waited::Exited(exit);
        }
        if lock(&run.ready)
            .as_ref()
            .is_none_or(|r| r.state == RunReadyState::Ready)
        {
            return Waited::Ready;
        }
        tokio::select! {
            next = changed.changed() => {
                if next.is_err() {
                    return Waited::Exited(RunExit::default());
                }
            }
            () = tokio::time::sleep_until(until) => return Waited::TimedOut,
        }
    }
}
