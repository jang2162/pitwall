//! 다른 머신을 겨누는 호출(05-mcp.md 「체크아웃」 · 「다른 머신을 겨누는 호출」, 18-m7-plan M7-18).
//!
//! - **`checkout` 입력**(메인 판정 M7-P10): 세션이 입력에 `worktree` 를 받는 툴의 스키마에 선택 입력 `checkout { machine, worktree? }`
//!   를 더하고, 호출 때 떼어 낸다. **Host 는 `checkout` 을 모른다**(D57 ④) — 원격 Host 로 가는 입력은 그 머신 레지스트리의
//!   프로젝트 id 와 `worktree` 뿐이다.
//! - **묶음 풀기**: 세션의 `projectId` 는 Desktop 쪽 이름(로컬 프로젝트 id 또는 묶음 id)이다. 다른 머신의 프로젝트 id 는 받지
//!   않는다(머신 사이에 유일하지 않다 — M7-03 ⑥). 묶음과 머신 이름 · 링크는 Desktop 만 안다 — [`Machines`] 가 그것을 꽂는 자리이고,
//!   없으면(헤드리스 · 시험) 다른 머신을 겨누는 호출은 모두 거절한다(fail-closed).
//! - **연결 풀**: 세션은 머신마다 연결을 하나씩 둔다 — 처음 겨눌 때 [`Machines::connect`] 로 `Agent` 범위 연결을 열고(원격 Host 의
//!   `agent_grant` · `agent_run_grant` 가 그대로 돈다) 세션이 끝날 때까지 쥔다. 링크를 열어야 하는데 사람에게 묻는 질문(암호 ·
//!   호스트 키 · 처음 보는 머신)이 필요하면 열지 않는다(메인 판정 — 에이전트가 사람 화면에 SSH 질문을 띄우지 않는다).
//! - **승인**(결정 M7-D9): 다른 머신 호출에는 `auto_approve` · 정책 자동을 적용하지 않는다 — 원격이 낸 계획의 `policyAuto` ·
//!   `auto_approve` 는 넓히는 데 읽지 않는다(M7-P19). 「이 세션 동안 이 머신 허용」 은 그 세션의 그 머신 `write` · `exec` 에
//!   닿는다. 판정은 `server` 의 `approve_remote`.

use std::collections::HashMap;
use std::sync::Arc;

use pw_core::registry::bundle::{LOCAL_MACHINE, ProjectBundle};
use pw_core::{BoxFuture, Connection};
use serde_json::{Map, Value, json};

use crate::client::HostClient;

/// 세션이 더하는 선택 입력의 꼭대기 키.
pub const CHECKOUT: &str = "checkout";

/// 다른 머신과 묶음 · 그 머신의 링크를 아는 것(Desktop 이 꽂는다 — `Services::machines`).
pub trait Machines: Send + Sync {
    /// Desktop 의 프로젝트 이름(로컬 프로젝트 id 또는 묶음 id)의 묶음. 모르는 이름이면 `None`. 로컬 프로젝트 하나뿐이면 암묵 묶음.
    fn bundle(&self, project_id: &str) -> Result<Option<ProjectBundle>, String>;
    /// 모든 묶음(`project_list` 가 묶음을 실을 때).
    fn bundles(&self) -> Result<Vec<ProjectBundle>, String>;
    /// 에이전트가 적은 머신(별명 · 머신 id · `local`)의 머신 id. 모르면 `None`.
    fn machine_id(&self, name: &str) -> Option<String>;
    /// 머신 id 의 사람 이름(Desktop 의 별명 — Relay 가 댄 이름이 아니다, M7-P19). 모르면 `None`.
    fn machine_name(&self, machine: &str) -> Option<String>;
    /// 그 머신 Host 에 `Agent` 범위 연결을 연다. 링크가 없으면 사람에게 묻지 않고 붙을 수 있을 때만 붙인다.
    fn connect<'a>(&'a self, machine: &'a str) -> BoxFuture<'a, Result<MachineLink, MachineError>>;
    /// [`Self::connect`] — 그 세션(`session`, 세션 풀의 키)이 쥔다. 원격 호스트 패널이 「에이전트 n개」 를 세션마다 하나로 센다
    /// (V1 실기 1회차 후속 A). 기본은 세션을 모르는 [`Self::connect`] 다.
    fn connect_for<'a>(
        &'a self,
        machine: &'a str,
        _session: &'a str,
    ) -> BoxFuture<'a, Result<MachineLink, MachineError>> {
        self.connect(machine)
    }
    /// 그 머신의 연결 상태 — 링크를 열지 않는 가벼운 확인(`checkout_list` — 18-m7-plan M7-19). 기본은 모른다.
    fn link_state<'a>(&'a self, _machine: &'a str) -> BoxFuture<'a, LinkState> {
        Box::pin(async { LinkState::Unknown })
    }
}

/// 다른 머신의 연결 상태([`Machines::link_state`]). 와이어 이름은 `checkout_list` 의 `state` 다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkState {
    /// 링크가 붙어 있다.
    Connected,
    /// 누가 붙는 중이다(그 붙기가 사람에게 묻는 중일 수 있다).
    Connecting,
    /// 붙어 있지 않지만 사람에게 묻지 않고 열 수 있다(ssh 공유 연결이 살아 있다).
    Available,
    /// 붙어 있지 않고 열려면 사람이 Pitwall 에서 먼저 붙여야 한다.
    Disconnected,
    Unknown,
}

impl LinkState {
    pub fn as_str(self) -> &'static str {
        match self {
            LinkState::Connected => "connected",
            LinkState::Connecting => "connecting",
            LinkState::Available => "available",
            LinkState::Disconnected => "disconnected",
            LinkState::Unknown => "unknown",
        }
    }
}

/// 열린 다른 머신 연결. `hold` 를 버리면 그 링크를 놓는다(세션이 끝날 때).
pub struct MachineLink {
    pub connection: Connection,
    pub hold: Box<dyn Send + Sync>,
}

/// 다른 머신에 붙지 못한 까닭(에이전트에게 가는 영어 문장).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MachineError {
    /// 링크를 열려면 사람이 답할 것이 있다(암호 · 호스트 키 · 처음 보는 머신 · 사람이 끊어 둠).
    NeedsPerson(String),
    /// 닿지 못했다(끊김 · 시한 · 그 밖).
    Unreachable(String),
}

impl MachineError {
    pub fn message(&self) -> &str {
        match self {
            MachineError::NeedsPerson(m) | MachineError::Unreachable(m) => m,
        }
    }
}

/// 에이전트가 준 `checkout`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckoutInput {
    pub machine: String,
    pub worktree: Option<String>,
}

/// 입력에서 `checkout` 을 떼어 읽는다. 없거나 `null` 이면 `None`.
pub fn take(args: &mut Map<String, Value>) -> Result<Option<CheckoutInput>, String> {
    let Some(value) = args.remove(CHECKOUT) else {
        return Ok(None);
    };
    let object = match value {
        Value::Null => return Ok(None),
        Value::Object(object) => object,
        _ => return Err("`checkout` must be an object { machine, worktree? }".into()),
    };
    if let Some(extra) = object
        .keys()
        .find(|k| k.as_str() != "machine" && k.as_str() != "worktree")
    {
        return Err(format!(
            "`checkout` has an unknown field `{extra}`; it takes `machine` and `worktree`"
        ));
    }
    let machine = match object.get("machine") {
        Some(Value::String(m)) if !m.trim().is_empty() => m.trim().to_owned(),
        _ => return Err("`checkout.machine` must be a machine name".into()),
    };
    let worktree = match object.get("worktree") {
        None | Some(Value::Null) => None,
        Some(Value::String(w)) if w.is_empty() => None,
        Some(Value::String(w)) => Some(w.clone()),
        Some(_) => return Err("`checkout.worktree` must be a path".into()),
    };
    Ok(Some(CheckoutInput { machine, worktree }))
}

/// 툴 입력 스키마에 더할 `checkout` 속성.
pub fn schema() -> Value {
    json!({
        "type": "object",
        "description": "Target another checkout of this project (another machine of its bundle, see project_list). \
    `machine` is the machine name shown in Pitwall (or `local` for this computer); `worktree` is the worktree path on that \
    machine (empty for its main checkout). Without it the call targets this session's checkout. `projectId` stays this \
    Desktop's project or bundle id: another machine's project ids are not accepted. Writes and runs on another machine ask \
    for approval once per machine in a session; `auto_approve` does not apply there.",
        "properties": {
            "machine": { "type": "string", "description": "Machine name shown in Pitwall, or `local`." },
            "worktree": {
                "type": ["string", "null"],
                "description": "Worktree path on that machine. Empty or null for the main checkout."
            }
        },
        "required": ["machine"],
        "additionalProperties": false
    })
}

/// `checkout` 을 더한 스키마.
pub fn with_checkout(mut schema: Map<String, Value>) -> Map<String, Value> {
    if let Some(Value::Object(properties)) = schema.get_mut("properties") {
        properties.insert(CHECKOUT.to_owned(), self::schema());
    }
    schema
}

/// 원격 대상 하나(승인 · 감사가 쓰는 것).
#[derive(Clone)]
pub struct RemoteAim {
    /// 머신 id.
    pub machine: String,
    /// 그 머신의 프로젝트 id(멤버).
    pub project: String,
    /// 승인을 물을 창의 프로젝트(묶음의 로컬 멤버 — 창이 그 id 로 듣는다). 감사 행의 프로젝트도 이것이다.
    pub routing: String,
    pub link: Arc<RemoteLink>,
}

/// 풀의 연결 하나.
pub struct RemoteLink {
    pub client: HostClient,
    _hold: Box<dyn Send + Sync>,
}

/// 세션의 연결 풀(머신 id → 연결). 로컬 Host 연결은 세션의 `client` 이고 여기 들지 않는다.
///
/// 잠금은 머신마다다(18-m7-plan B8): 한 머신의 링크를 여는 동안(최대 Desktop 의 `CONNECT_WAIT`) 다른 머신 호출은 막히지 않는다.
/// 표 잠금은 그 머신 칸을 찾는 동안만 쥔다.
pub struct Pool {
    links: std::sync::Mutex<HashMap<String, LinkSlot>>,
    /// 이 풀(세션)의 키 — 링크를 이 키로 쥔다([`Machines::connect_for`]). 프로세스 안에서 풀마다 다르다.
    key: String,
}

impl Default for Pool {
    fn default() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Self {
            links: std::sync::Mutex::default(),
            key: format!("mcp-session-{n}"),
        }
    }
}

/// 머신 하나의 칸 — 여는 동안 그 머신만 잠근다.
type LinkSlot = Arc<tokio::sync::Mutex<Option<Arc<RemoteLink>>>>;

impl Pool {
    /// 그 머신의 연결. 없으면 연다 — 같은 머신을 동시에 여는 호출은 하나만 연다.
    pub async fn get(
        &self,
        machines: &dyn Machines,
        machine: &str,
    ) -> Result<Arc<RemoteLink>, MachineError> {
        let slot = Arc::clone(
            self.links
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .entry(machine.to_owned())
                .or_default(),
        );
        let mut link = slot.lock().await;
        if let Some(link) = link.as_ref()
            && !link.client.closed()
        {
            return Ok(Arc::clone(link));
        }
        let MachineLink { connection, hold } = machines.connect_for(machine, &self.key).await?;
        let opened = Arc::new(RemoteLink {
            client: HostClient::new(connection),
            _hold: hold,
        });
        *link = Some(Arc::clone(&opened));
        Ok(opened)
    }

    /// 연 머신 수(시험). 지금 여는 중인 머신은 세지 않는다(그 칸 잠금을 기다리지 않는다).
    pub async fn opened(&self) -> usize {
        self.links
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .filter(|slot| slot.try_lock().is_ok_and(|link| link.is_some()))
            .count()
    }
}

/// 이 머신인가(`local` 또는 머신 이름 풀이가 이 머신).
pub fn is_local(machine: &str) -> bool {
    machine == LOCAL_MACHINE
}

/// 감사 인자 요약에 실을 대상 체크아웃(머신 id · 워크트리).
pub fn audit_value(machine: &str, worktree: Option<&str>) -> Value {
    json!({ "machine": machine, "worktree": worktree })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    /// 답하지 않는 연결(닫히지 않는다).
    struct Quiet;

    impl pw_core::FrameSink for Quiet {
        fn send(&self, _frame: Value) {}
    }

    impl pw_core::FrameSource for Quiet {
        fn recv(&mut self) -> BoxFuture<'_, Option<Value>> {
            Box::pin(std::future::pending())
        }
    }

    /// `slow` 를 여는 것은 풀릴 때까지 멈춘다(링크가 붙기를 기다리는 것 — 경합 끼워 넣기, 18-m7-plan B8).
    struct Gated {
        entered: tokio::sync::Notify,
        go: tokio::sync::Notify,
        connects: std::sync::Mutex<Vec<String>>,
        /// `connect_for` 가 받은 세션 키.
        sessions: std::sync::Mutex<Vec<String>>,
    }

    impl Machines for Gated {
        fn bundle(&self, _project_id: &str) -> Result<Option<ProjectBundle>, String> {
            Ok(None)
        }
        fn bundles(&self) -> Result<Vec<ProjectBundle>, String> {
            Ok(Vec::new())
        }
        fn machine_id(&self, name: &str) -> Option<String> {
            Some(name.to_owned())
        }
        fn machine_name(&self, machine: &str) -> Option<String> {
            Some(machine.to_owned())
        }
        fn connect<'a>(
            &'a self,
            machine: &'a str,
        ) -> BoxFuture<'a, Result<MachineLink, MachineError>> {
            Box::pin(async move {
                self.connects.lock().unwrap().push(machine.to_owned());
                if machine == "slow" {
                    self.entered.notify_one();
                    self.go.notified().await;
                }
                Ok(MachineLink {
                    connection: Connection {
                        sink: Box::new(Quiet),
                        source: Box::new(Quiet),
                    },
                    hold: Box::new(()),
                })
            })
        }
        fn connect_for<'a>(
            &'a self,
            machine: &'a str,
            session: &'a str,
        ) -> BoxFuture<'a, Result<MachineLink, MachineError>> {
            self.sessions.lock().unwrap().push(session.to_owned());
            self.connect(machine)
        }
    }

    /// 한 머신이 붙는 동안 다른 머신의 연결은 기다리지 않는다. 같은 머신을 동시에 여는 호출은 여전히 하나만 연다.
    #[tokio::test]
    async fn a_slow_machine_does_not_hold_up_another() {
        let machines = Arc::new(Gated {
            entered: tokio::sync::Notify::new(),
            go: tokio::sync::Notify::new(),
            connects: std::sync::Mutex::default(),
            sessions: std::sync::Mutex::default(),
        });
        let pool = Arc::new(Pool::default());
        let slow = |pool: Arc<Pool>, machines: Arc<Gated>| {
            tokio::spawn(async move { pool.get(&*machines, "slow").await.map(drop) })
        };
        let first = slow(Arc::clone(&pool), Arc::clone(&machines));
        machines.entered.notified().await;
        let second = slow(Arc::clone(&pool), Arc::clone(&machines));
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            pool.get(&*machines, "fast"),
        )
        .await
        .expect("another machine waited for the slow one")
        .unwrap();
        assert_eq!(pool.opened().await, 1);
        machines.go.notify_one();
        first.await.unwrap().unwrap();
        second.await.unwrap().unwrap();
        assert_eq!(*machines.connects.lock().unwrap(), ["slow", "fast"]);
        assert_eq!(pool.opened().await, 2);
    }

    /// 세션 풀은 자기 키로 링크를 연다 — 한 풀(세션)의 머신들은 같은 키, 다른 풀은 다른 키다. Desktop 이 「에이전트 n개」 를
    /// 세션마다 하나로 센다(V1 실기 1회차 후속 A).
    #[tokio::test]
    async fn a_pool_opens_its_links_under_its_own_session_key() {
        let machines = Gated {
            entered: tokio::sync::Notify::new(),
            go: tokio::sync::Notify::new(),
            connects: std::sync::Mutex::default(),
            sessions: std::sync::Mutex::default(),
        };
        let (one, two) = (Pool::default(), Pool::default());
        one.get(&machines, "a").await.unwrap();
        one.get(&machines, "b").await.unwrap();
        two.get(&machines, "a").await.unwrap();
        let sessions = machines.sessions.lock().unwrap().clone();
        assert_eq!(sessions.len(), 3, "{sessions:?}");
        assert_eq!(sessions[0], sessions[1]);
        assert_ne!(sessions[0], sessions[2]);
    }

    #[test]
    fn checkout_is_taken_out_of_the_input() {
        let mut a =
            args(json!({"projectId": "p", "checkout": {"machine": "mini", "worktree": "/w"}}));
        let c = take(&mut a).unwrap().unwrap();
        assert_eq!(c.machine, "mini");
        assert_eq!(c.worktree.as_deref(), Some("/w"));
        assert!(!a.contains_key(CHECKOUT));
    }

    #[test]
    fn a_bad_checkout_is_refused() {
        for bad in [
            json!("mini"),
            json!({}),
            json!({"machine": ""}),
            json!({"machine": "m", "host": "x"}),
            json!({"machine": "m", "worktree": 3}),
        ] {
            let mut a = args(json!({ "checkout": bad }));
            assert!(take(&mut a).is_err(), "{a:?}");
        }
        let mut a = args(json!({ "checkout": null }));
        assert_eq!(take(&mut a).unwrap(), None);
    }
}
