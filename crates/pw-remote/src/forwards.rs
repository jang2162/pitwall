//! 포트 포워딩의 로컬 쪽(18-m7-plan M7-22 — F7-11 · F9-6). 이 컴퓨터의 루프백 포트에서 듣고, 받은 TCP 연결 하나마다 그 호스트의
//! 지금 링크로 채널 하나를 연다(`pw_link::forward` — Relay 가 그 머신에서 `remote_host:remote_port` 로 잇는다).
//!
//! - **두 갈래**: 원격 호스트 설정의 `[[remote_hosts.port_forwards]]` 는 그 호스트가 붙을 때 연다(붙어 있는 동안 — 끊기 · 쓰는 창이
//!   모두 닫힘에서 닫는다). 실행 탭 포트의 「로컬로 포워딩」 은 `remote.forward.open` 스트림이 열린 동안이다 — 창이 그 실행이 끝나면
//!   스트림을 닫는다. 실행 탭의 포워딩은 원격 쪽이 늘 `localhost` 다. 설정의 `remote_host` 도 그 머신의 루프백만이다 —
//!   원격 머신을 발판으로 다른 호스트에 닿지 않는다(메인 판정 2026-11-24).
//! - **로컬은 루프백에만**(결정 M7-D12): 설정의 `local_host` 가 루프백이 아니면 그 포워딩은 열지 않고 목록에 까닭(`notLoopback`)을
//!   보이며 연결 로그에 경고를 남긴다. 듣기 전에 [`pw_link::forward::local_addr`] 와 [`pw_link::forward::bind`] 가 두 번 본다.
//! - 로컬 포트가 이미 쓰이면 설정의 포워딩은 `portInUse` 로 목록에 남고, 실행 탭의 포워딩은 그 번호를 실은 오류로 끝난다 — 창이 다른
//!   포트를 고르게 한다.
//! - **닫힘**(메인 판정 2026-11-24): 링크가 끊기면(`reconnecting` · `disconnected`) · 머신이 바뀌면(`machineChanged`) · 쓰는 창이 모두
//!   닫히면 · 설정에서 그 호스트를 지우면 그 호스트의 포워딩을 모두 닫는다(실행 탭의 스트림도 끝난다). 설정에서 지운 포워딩도 닫는다.
//!   설정의 포워딩은 다음에 붙을 때 다시 연다. **이어 붙는 동안(`resuming` — M7-09)은 둔다** — 채널이 그대로라 연결도 산다.
//! - **설정에 더하면 곧바로**(19-v1-plan V1-07 · G3): 설정이 바뀌면(`config.changed`) 지금 붙은 호스트의 설정 포워딩을 그 자리에서
//!   연다 — 다음 붙음을 기다리지 않는다. 한 호스트의 설정 포워딩 열기는 한 번에 하나다(붙을 때 여는 것과 설정이 바뀌어 여는 것이
//!   같은 포워딩을 두 번 열거나, 옛 링크에서 연 것이 아직 쥔 포트를 새 링크의 것이 `portInUse` 로 보지 않게).
//! - **링크 세대로 판정**(G18): 표에 넣는 것은 듣기를 열기 시작한 그 링크(세대)가 아직 지금 링크일 때만이다. 끊김 → 곧 다시 붙음이
//!   여는 사이에 끝나도 옛 링크에서 연 것은 새 링크에 남지 않는다(실행 탭은 오류로 끝나고, 설정의 것은 새 링크가 다시 연다).
//! - **닫힘을 기다리고 연다**(V1-07 리뷰 B1): 항목을 버리면 듣기 태스크는 abort 로 닫히는데 abort 는 비동기라 소켓이 곧바로
//!   닫히지 않는다. 버린 듣기 태스크를 호스트마다 모아 두고, 새로 듣기를 열기 전에 그것이 끝난 것(소켓 drop)을 기다린다 — 끊김 →
//!   곧 다시 붙음에서 새 링크가 옛 링크의 소켓을 「쓰는 중」 으로 보고 `portInUse` 로 남지 않게.
//! - **끈 포워딩의 연결은 RST 로 끊고 다 닫힐 때까지 기다린다**(19-v1-plan V1-32): 받은 연결 소켓은 듣는 소켓과 같은 로컬 포트를
//!   쓴다. 살아 있으면 그 포트를 `SO_REUSEADDR` 없이 다시 묶을 수 없고(위 「덮지 않는다」), 이쪽이 먼저 닫으면(FIN) `TIME_WAIT` 가
//!   남아 역시 묶을 수 없다(macOS 30초 · Linux 60초). 그래서 듣기 태스크는 버려지면 받은 연결을 `SO_LINGER = 0` 으로 닫고(RST —
//!   `TIME_WAIT` 가 남지 않는다) 그 연결 태스크가 모두 끝난 뒤에 끝난다 — 끄고 곧바로 같은 포트로 다시 열 수 있다. 남의 포트를
//!   덮는 길(`SO_REUSEADDR` · `SO_REUSEPORT`)은 쓰지 않는다. 끄기 전에 이미 끝난 연결 중 이쪽이 먼저 닫은 것(원격 서버가 먼저 닫음)의
//!   `TIME_WAIT` 는 남는다 — 그 포트를 이 포워딩이 [`RECENTLY_RELEASED`] 안에 놓았으면 「쓰는 중」 대신 「방금 쓰던 포트라 잠시 뒤
//!   다시」 로 알린다([`ForwardOpenError::PortRecentlyUsed`] · [`RemoteForwardFailureKind::PortRecentlyUsed`]).
//! - **사람이 끈 설정 포워딩**(리뷰 F1): [끄기] 한 설정 포워딩은 그 링크 세대 동안 다시 열지 않는다 — 설정이 바뀌어도. 다음에 붙을 때
//!   다시 연다. 설정 바뀜은 전역 `settings` 파일이 바뀐 것만 본다.
//! - **수치**: 목록의 줄마다 이은 연결 수와 두 방향 바이트(V1-07). 연결이 열리고 닫힐 때 목록 이벤트를 낸다.
//! - **한 호스트에 동시에 잇는 연결은 [`MAX_CONNECTIONS`] 까지** — 루프백 포트는 이 컴퓨터의 어느 프로세스든 열 수 있으므로, 연결을
//!   몰아 열어 링크의 채널 상한(창 · 셸 · LSP 의 채널과 같이 쓴다)을 채우지 못하게. 넘는 연결은 곧 닫는다.
//! - MCP 툴이 없다(메인 판정 M7-P15). RPC 는 owner · Host 범위 연결만이다(`methods.rs`).

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use pw_core::{BoxFuture, Scope};
use pw_link::forward::{self, DEFAULT_REMOTE_HOST, ForwardError, ForwardSetting, ForwardTo};
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, oneshot, watch};

use crate::{
    RemoteError, RemoteForward, RemoteForwardFailure, RemoteForwardFailureKind,
    RemoteForwardOrigin, RemoteForwardState, RemoteForwardsChanged, RemoteHosts, RemoteLogLevel,
    lock, read,
};

/// 포워딩 목록이 바뀔 때 내는 토픽(payload [`RemoteForwardsChanged`]). 호스트 이름 · 포트를 실으므로 owner 만.
pub const TOPIC_FORWARDS: &str = "remote.forwards";
pw_rpc::rpc_event!(TOPIC_FORWARDS, roles: [Owner]);

/// 끈 포워딩이 놓은 로컬 포트를 「방금 쓰던 포트」 로 보는 동안 — `TIME_WAIT`(macOS 30초 · Linux 60초)보다 넉넉히(V1-32).
pub const RECENTLY_RELEASED: Duration = Duration::from_secs(120);

/// 한 호스트에 동시에 잇는 포워딩 연결의 상한(링크 채널 상한 256 의 1/4 — 출발값).
pub const MAX_CONNECTIONS: usize = 64;

/// 붙은 머신의 링크로 로컬 TCP 연결 하나를 원격 대상에 잇는 것(`pw_link::RemoteHost::forward`). 연결이 끝날 때까지 돈다.
pub trait Forwarder: Send + Sync {
    /// 두 방향으로 옮긴 바이트를 `bytes` 에 더한다(포워딩 목록의 수치 — 19-v1-plan V1-07).
    fn carry(
        &self,
        socket: TcpStream,
        to: ForwardTo,
        bytes: Arc<AtomicU64>,
    ) -> BoxFuture<'static, Result<(), String>>;
}

/// 실행 탭 포워딩을 열지 못한 까닭.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ForwardOpenError {
    Remote(RemoteError),
    /// 이 컴퓨터에서 그 로컬 포트를 이미 누가 쓴다.
    PortInUse(u16),
    /// 그 로컬 포트를 이 포워딩이 방금 놓았고 OS 가 아직 쥐고 있다(끝난 연결의 `TIME_WAIT` — V1-32). 잠시 뒤 다시 연다.
    PortRecentlyUsed(u16),
    Bind(String),
}

impl std::fmt::Display for ForwardOpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Remote(e) => e.fmt(f),
            Self::PortInUse(port) => ForwardError::PortInUse(*port).fmt(f),
            Self::PortRecentlyUsed(port) => write!(f, "{}", recently_used(*port)),
            Self::Bind(why) => write!(f, "cannot listen: {why}"),
        }
    }
}

/// 열린(또는 열지 못한 설정의) 포워딩 하나.
struct Entry {
    info: RemoteForward,
    /// 듣기 태스크(받은 연결의 태스크도 그 안에서 돈다). 버리면 멈춤 신호가 가고(연결을 RST 로 끊고 끝난다) 태스크는 `closing` 에
    /// 넘긴다.
    task: Option<Listening>,
    /// 버린 듣기 태스크를 넘길 곳(그 호스트의 다음 열기가 기다린다).
    closing: Closing,
    /// 이 항목을 넣은 링크 세대.
    epoch: u64,
    /// 실행 탭 포워딩의 스트림이 보는 것. 닫으면 `None`.
    watch: Option<watch::Sender<Option<RemoteForward>>>,
    /// 설정의 포워딩이면 그 설정(다시 붙을 때 같은 것을 두 번 열지 않게).
    setting: Option<ForwardSetting>,
    /// 이은 연결 수 · 바이트(듣기 태스크가 더한다).
    meter: Arc<Meter>,
}

/// 포워딩 하나의 수치(19-v1-plan V1-07).
#[derive(Default)]
struct Meter {
    connections: AtomicU64,
    bytes: Arc<AtomicU64>,
}

/// 듣는 중인 포워딩의 태스크와 멈춤 신호(버리면 멈춘다).
struct Listening {
    task: tokio::task::JoinHandle<()>,
    stop: oneshot::Sender<()>,
}

/// 멈추게 했지만 아직 끝났다고 보지 못한 듣기 태스크(호스트마다)와, 끈 포워딩이 놓은 로컬 포트.
#[derive(Default)]
struct ClosingState {
    tasks: HashMap<String, Vec<tokio::task::JoinHandle<()>>>,
    released: HashMap<u16, Instant>,
}

type Closing = Arc<std::sync::Mutex<ClosingState>>;

impl Drop for Entry {
    fn drop(&mut self) {
        if let Some(Listening { task, stop }) = self.task.take() {
            drop(stop);
            let mut closing = lock(&self.closing);
            let tasks = closing.tasks.entry(self.info.name.clone()).or_default();
            tasks.retain(|t| !t.is_finished());
            tasks.push(task);
            closing
                .released
                .retain(|_, at| at.elapsed() < RECENTLY_RELEASED);
            closing
                .released
                .insert(self.info.local_port, Instant::now());
        }
        if let Some(watch) = &self.watch {
            watch.send_replace(None);
        }
    }
}

/// 포워딩 표(호스트마다).
#[derive(Default)]
pub(crate) struct Forwards {
    next_id: u64,
    entries: Vec<Entry>,
    /// 호스트마다 동시 연결 상한.
    slots: HashMap<String, Arc<Semaphore>>,
    /// 호스트마다 설정 포워딩 열기를 한 번에 하나로(붙음 · 설정 바뀜이 겹칠 때).
    opening: HashMap<String, Arc<tokio::sync::Mutex<()>>>,
    /// 버린 듣기 태스크(리뷰 B1).
    closing: Closing,
    /// 호스트마다 사람이 [끄기] 한 설정 포워딩과 그 링크 세대(리뷰 F1 — 그 세대 동안 다시 열지 않는다).
    turned_off: HashMap<String, (u64, Vec<ForwardSetting>)>,
}

/// 실행 탭 포워딩을 쥐는 것. 버리면 닫는다(`remote.forward.open` 스트림이 닫힘).
pub struct ForwardUse {
    hosts: RemoteHosts,
    pub id: u64,
    /// 지금 포워딩(닫히면 `None`).
    pub watch: watch::Receiver<Option<RemoteForward>>,
}

impl Drop for ForwardUse {
    fn drop(&mut self) {
        self.hosts.close_forward(self.id);
    }
}

impl RemoteHosts {
    /// 포워딩 목록(`remote.forwards.list`). `name` 이 없으면 모든 호스트.
    pub fn forwards(&self, name: Option<&str>) -> Vec<RemoteForward> {
        lock(&self.inner.forwards)
            .entries
            .iter()
            .filter(|e| name.is_none_or(|n| e.info.name == n))
            .map(|e| RemoteForward {
                connections: e.meter.connections.load(Ordering::Relaxed),
                bytes: e.meter.bytes.load(Ordering::Relaxed),
                ..e.info.clone()
            })
            .collect()
    }

    /// 실행 탭 포트의 「로컬로 포워딩」(`remote.forward.open`): 그 호스트의 `localhost:remote_port` 를 이 컴퓨터의 루프백
    /// `local_port`(없으면 같은 번호, `0` 이면 OS 가 고름)로. 돌려준 것을 쥐는 동안 연다.
    pub async fn open_forward(
        &self,
        name: &str,
        remote_port: u16,
        local_port: Option<u16>,
    ) -> Result<ForwardUse, ForwardOpenError> {
        self.entry(name).map_err(ForwardOpenError::Remote)?;
        let epoch = self.link_epoch(name).ok_or_else(not_linked)?;
        let to = ForwardTo::new(DEFAULT_REMOTE_HOST, remote_port);
        to.check()
            .map_err(|e| ForwardOpenError::Remote(RemoteError::Conflict(e)))?;
        let addr = forward::local_addr(None, local_port.unwrap_or(remote_port))
            .map_err(|e| ForwardOpenError::Bind(e.to_string()))?;
        self.closed(name).await;
        let listener = match forward::bind(addr).await {
            Ok(listener) => listener,
            Err(ForwardError::PortInUse(port)) if self.just_ours(port).await => {
                return Err(ForwardOpenError::PortRecentlyUsed(port));
            }
            Err(ForwardError::PortInUse(port)) => return Err(ForwardOpenError::PortInUse(port)),
            Err(other) => return Err(ForwardOpenError::Bind(other.to_string())),
        };
        let local = listener
            .local_addr()
            .map_err(|e| ForwardOpenError::Bind(e.to_string()))?;
        let (tx, rx) = watch::channel(None);
        let meter = Arc::new(Meter::default());
        let task = self.spawn_accept(name, listener, to.clone(), Arc::clone(&meter));
        self.gap().await;
        let id = self
            .push_if_linked(
                epoch,
                Entry {
                    info: RemoteForward {
                        id: 0,
                        name: name.to_owned(),
                        origin: RemoteForwardOrigin::Run,
                        local_host: local.ip().to_string(),
                        local_port: local.port(),
                        remote_host: to.host.clone(),
                        remote_port,
                        state: RemoteForwardState::Listening,
                        connections: 0,
                        bytes: 0,
                    },
                    task: Some(task),
                    closing: self.closing(),
                    epoch,
                    watch: Some(tx),
                    setting: None,
                    meter,
                },
            )
            .ok_or_else(not_linked)?;
        self.publish_forwards(name);
        self.note(
            name,
            None,
            RemoteLogLevel::Info,
            &format!("forwarding {local} to localhost:{remote_port} on the remote host"),
        );
        Ok(ForwardUse {
            hosts: self.clone(),
            id,
            watch: rx,
        })
    }

    /// 포워딩 하나를 끈다(`remote.forward.close` — 상태바 · 원격 호스트 시트). 실행 탭의 것이면 그 스트림이 끝난다. 설정의 것은
    /// 다시 붙을 때 다시 연다.
    pub fn close_forward(&self, id: u64) -> bool {
        self.remove_forward(id, true)
    }

    /// 표에서 하나를 뺀다. `by_user` 면(사람의 [끄기]) 설정의 것을 그 링크 세대 동안 기억한다 — 설정에서 지워 닫는 것은 기억하지
    /// 않는다(다시 더하면 열리게).
    fn remove_forward(&self, id: u64, by_user: bool) -> bool {
        let removed = {
            let mut table = lock(&self.inner.forwards);
            table
                .entries
                .iter()
                .position(|e| e.info.id == id)
                .map(|at| table.entries.remove(at))
        };
        match removed {
            Some(entry) => {
                let name = entry.info.name.clone();
                if by_user && let Some(setting) = &entry.setting {
                    let mut table = lock(&self.inner.forwards);
                    let off = table
                        .turned_off
                        .entry(name.clone())
                        .or_insert_with(|| (entry.epoch, Vec::new()));
                    if off.0 != entry.epoch {
                        *off = (entry.epoch, Vec::new());
                    }
                    off.1.push(setting.clone());
                }
                drop(entry);
                self.publish_forwards(&name);
                true
            }
            None => false,
        }
    }

    /// 그 호스트의 포워딩을 모두 닫는다(사람이 끊음 · 쓰는 창이 모두 닫힘). 슬롯 잠금을 쥔 채 부를 수 있다(로그를 남기지 않는다).
    pub(crate) fn close_host_forwards(&self, name: &str) {
        let removed: Vec<Entry> = {
            let mut table = lock(&self.inner.forwards);
            let (gone, kept) = std::mem::take(&mut table.entries)
                .into_iter()
                .partition(|e| e.info.name == name);
            table.entries = kept;
            table.slots.remove(name);
            gone
        };
        if !removed.is_empty() {
            drop(removed);
            self.publish_forwards(name);
        }
    }

    /// 설정이 바뀐 뒤: 목록에서 사라진 호스트의 포워딩과, 설정에서 지운 포워딩을 닫는다(18-m7-plan M7-22).
    pub(crate) fn prune_forwards(&self) {
        // 표의 호스트와 [끄기] 를 기억한 호스트(표가 비어도 그 기억은 설정을 따라 지운다).
        let names: std::collections::BTreeSet<String> = {
            let table = lock(&self.inner.forwards);
            table
                .entries
                .iter()
                .map(|e| e.info.name.clone())
                .chain(table.turned_off.keys().cloned())
                .collect()
        };
        if names.is_empty() {
            return;
        }
        let Some(backend) = self.backend() else {
            return;
        };
        let snapshot = read(&self.inner.host)
            .and_then(|h| h.settings)
            .map(|s| s.snapshot());
        let settings = snapshot
            .as_ref()
            .and_then(|s| s.get("settings", crate::pw_link_key()));
        let (entries, _) = backend.hosts(settings);
        for name in names {
            if !entries.iter().any(|e| e.name == name) {
                lock(&self.inner.forwards).turned_off.remove(&name);
                self.close_host_forwards(&name);
                continue;
            }
            let wanted = backend.port_forwards(settings, &name);
            // 설정에서 지운 것은 [끄기] 기억도 지운다 — 다시 넣으면 새 포워딩이라 연다(V1-07 델타 리뷰 F1-a).
            if let Some((_, off)) = lock(&self.inner.forwards).turned_off.get_mut(&name) {
                off.retain(|s| wanted.contains(s));
            }
            let gone: Vec<u64> = lock(&self.inner.forwards)
                .entries
                .iter()
                .filter(|e| {
                    e.info.name == name && e.setting.as_ref().is_some_and(|s| !wanted.contains(s))
                })
                .map(|e| e.info.id)
                .collect();
            for id in gone {
                self.remove_forward(id, false);
            }
        }
    }

    /// 설정이 바뀐 뒤(`config.changed`): 지운 것을 닫고(`prune_forwards`), 지금 붙은 호스트마다 더한 설정 포워딩을 곧바로 연다
    /// (19-v1-plan V1-07 · G3).
    pub(crate) async fn settings_changed(&self) {
        self.prune_forwards();
        let linked: Vec<(String, u64)> = lock(&self.inner.slots)
            .iter()
            .filter(|(_, slot)| linked(&slot.status.borrow()))
            .map(|(name, slot)| (name.clone(), slot.link_epoch))
            .collect();
        for (name, epoch) in linked {
            self.open_configured_forwards(&name, epoch).await;
        }
    }

    /// 그 호스트가 지금 포워딩을 둘 수 있으면(링크가 섰거나 이어 붙는 중) 그 링크 세대.
    fn link_epoch(&self, name: &str) -> Option<u64> {
        lock(&self.inner.slots)
            .get(name)
            .filter(|slot| linked(&slot.status.borrow()))
            .map(|slot| slot.link_epoch)
    }

    /// 붙은 뒤 · 설정이 바뀐 뒤: 링크 세대 `epoch` 에 그 호스트의 설정 포워딩을 연다(이미 연 것은 그대로). 한 호스트에 한 번에
    /// 하나씩 돈다.
    pub(crate) async fn open_configured_forwards(&self, name: &str, epoch: u64) {
        let opening = Arc::clone(
            lock(&self.inner.forwards)
                .opening
                .entry(name.to_owned())
                .or_default(),
        );
        let _opening = opening.lock().await;
        // 기다리는 사이에 다른 링크로 바뀌었으면 그 링크의 열기가 따로 돈다.
        if self.link_epoch(name) != Some(epoch) {
            return;
        }
        self.closed(name).await;
        let Some(backend) = self.backend() else {
            return;
        };
        let snapshot = read(&self.inner.host)
            .and_then(|h| h.settings)
            .map(|s| s.snapshot());
        let settings = snapshot
            .as_ref()
            .and_then(|s| s.get("settings", crate::pw_link_key()));
        // 설정에서 지운 호스트는 열지 않는다(`prune_forwards` 가 닫은 것을 되살리지 않게).
        if !backend.hosts(settings).0.iter().any(|e| e.name == name) {
            return;
        }
        let wanted = backend.port_forwards(settings, name);
        let mut changed = false;
        for setting in wanted {
            let open = {
                let table = lock(&self.inner.forwards);
                table
                    .entries
                    .iter()
                    .any(|e| e.info.name == name && e.setting.as_ref() == Some(&setting))
                    || table
                        .turned_off
                        .get(name)
                        .is_some_and(|(at, off)| *at == epoch && off.contains(&setting))
            };
            if open {
                continue;
            }
            let to = ForwardTo::new(
                setting
                    .remote_host
                    .clone()
                    .unwrap_or_else(|| DEFAULT_REMOTE_HOST.to_owned()),
                setting.remote_port,
            );
            let local_host = setting
                .local_host
                .clone()
                .unwrap_or_else(|| "127.0.0.1".to_owned());
            let bound = match forward::local_addr(setting.local_host.as_deref(), setting.local_port)
            {
                Ok(addr) => forward::bind(addr).await,
                Err(e) => Err(e),
            };
            let just_ours = match &bound {
                Err(ForwardError::PortInUse(port)) => self.just_ours(*port).await,
                _ => false,
            };
            let meter = Arc::new(Meter::default());
            let (state, task, local_port) = match bound {
                Ok(listener) => {
                    let port = listener
                        .local_addr()
                        .map_or(setting.local_port, |a| a.port());
                    let task = self.spawn_accept(name, listener, to.clone(), Arc::clone(&meter));
                    (RemoteForwardState::Listening, Some(task), port)
                }
                Err(e) => {
                    let (kind, e) = match e {
                        ForwardError::NotLoopback(_) => {
                            (RemoteForwardFailureKind::NotLoopback, e.to_string())
                        }
                        ForwardError::PortInUse(port) if just_ours => (
                            RemoteForwardFailureKind::PortRecentlyUsed,
                            recently_used(port),
                        ),
                        ForwardError::PortInUse(_) => {
                            (RemoteForwardFailureKind::PortInUse, e.to_string())
                        }
                        ForwardError::Bind(_) => (RemoteForwardFailureKind::Bind, e.to_string()),
                    };
                    tracing::warn!(target: "pw_remote", host = name, error = %e, "a port forward was not opened");
                    self.note(
                        name,
                        None,
                        RemoteLogLevel::Error,
                        &format!(
                            "port forward {} → {}:{} was not opened: {e}",
                            setting.local_port, to.host, to.port
                        ),
                    );
                    (
                        RemoteForwardState::Failed {
                            error: RemoteForwardFailure { kind, message: e },
                        },
                        None,
                        setting.local_port,
                    )
                }
            };
            self.gap().await;
            // 여는 사이에 링크가 끊겼으면(다시 붙었어도) 두지 않는다(끊길 때 닫은 것을 되살리지 않게 — G18).
            let pushed = self.push_if_linked(
                epoch,
                Entry {
                    info: RemoteForward {
                        id: 0,
                        name: name.to_owned(),
                        origin: RemoteForwardOrigin::Settings,
                        local_host,
                        local_port,
                        remote_host: to.host,
                        remote_port: to.port,
                        state,
                        connections: 0,
                        bytes: 0,
                    },
                    task,
                    closing: self.closing(),
                    epoch,
                    watch: None,
                    setting: Some(setting),
                    meter,
                },
            );
            if pushed.is_none() {
                break;
            }
            changed = true;
        }
        if changed {
            self.publish_forwards(name);
        }
    }

    /// 링크가 붙어 있고(`connected` · `resuming`) 그 링크가 듣기를 열기 시작한 링크(세대 `epoch`)일 때만 표에 넣고 그 id 를 준다.
    /// 판정과 넣기가 슬롯 잠금 안이다 — 끊김(`set_status`)이 같은 잠금 안에서 그 호스트의 표를 닫으므로, 끊긴 뒤에 들어가 듣는
    /// 소켓이 남는 일이 없다(18-m7-plan B9). 세대를 보므로 끊김 → 곧 다시 붙음이 그 사이에 끝났어도 옛 링크의 것은 들어가지
    /// 않는다(G18). 넣지 못하면 `entry` 를 버린다(듣기가 끝난다). 잠금 차례는 늘 슬롯 → 표다.
    fn push_if_linked(&self, epoch: u64, mut entry: Entry) -> Option<u64> {
        let slots = lock(&self.inner.slots);
        let up = slots
            .get(&entry.info.name)
            .is_some_and(|s| s.link_epoch == epoch && linked(&s.status.borrow()));
        if !up {
            drop(slots);
            drop(entry);
            return None;
        }
        // 시험: 판정과 넣기 사이에 끊김을 들이민다 — 슬롯 잠금을 쥐고 있으므로 끊김은 넣기 뒤로 밀려 이 항목을 닫는다.
        #[cfg(test)]
        if let Some(between) = lock(&self.inner.forward_insert).take() {
            between();
        }
        let mut table = lock(&self.inner.forwards);
        table.next_id += 1;
        entry.info.id = table.next_id;
        if let Some(watch) = &entry.watch {
            watch.send_replace(Some(entry.info.clone()));
        }
        let id = entry.info.id;
        table.entries.push(entry);
        Some(id)
    }

    /// 듣기를 연 뒤 · 표에 넣기 전. 시험이 끊김을 끼워 넣는 자리다(프로덕션에서는 아무것도 하지 않는다).
    async fn gap(&self) {
        #[cfg(test)]
        {
            let gate = lock(&self.inner.forward_gap).take();
            if let Some((entered, go)) = gate {
                let _ = entered.send(());
                let _ = go.await;
            }
        }
    }

    /// 듣기 태스크. 받은 연결마다 그 호스트의 지금 링크로 잇는다.
    fn spawn_accept(
        &self,
        name: &str,
        listener: tokio::net::TcpListener,
        to: ForwardTo,
        meter: Arc<Meter>,
    ) -> Listening {
        let slots = Arc::clone(
            lock(&self.inner.forwards)
                .slots
                .entry(name.to_owned())
                .or_insert_with(|| Arc::new(Semaphore::new(MAX_CONNECTIONS))),
        );
        let (hosts, name) = (self.clone(), name.to_owned());
        #[cfg(test)]
        let linger = lock(&self.inner.forward_linger).take();
        let (stop, mut stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            // 소켓을 이 블록의 지역으로 옮긴다 — 아래 시험의 멈춤(뒤에 선언)이 먼저 버려져 소켓을 쥔 채 멈춘다.
            let listener = listener;
            #[cfg(test)]
            let _linger = Linger(linger);
            let mut connections = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    _ = &mut stopped => break,
                    accepted = listener.accept() => {
                        let Ok((socket, _)) = accepted else { continue };
                        let Ok(permit) = Arc::clone(&slots).try_acquire_owned() else {
                            tracing::info!(target: "pw_remote", host = %name, "too many forwarded connections; closed one");
                            continue;
                        };
                        let Some(forwarder) = hosts.forwarder(&name) else {
                            // 링크가 없다(다시 붙는 중) — 연결을 닫는다.
                            continue;
                        };
                        let to = to.clone();
                        meter.connections.fetch_add(1, Ordering::Relaxed);
                        let bytes = Arc::clone(&meter.bytes);
                        connections.spawn(async move {
                            let _permit = permit;
                            let reset = Reset::of(&socket);
                            let carried = forwarder.carry(socket, to, bytes).await;
                            reset.disarm();
                            if let Err(why) = carried {
                                tracing::debug!(target: "pw_remote", %why, "a forwarded connection was refused");
                            }
                        });
                        hosts.publish_forwards(&name);
                    }
                    Some(_) = connections.join_next(), if !connections.is_empty() => {
                        // 연결이 끝났다 — 바이트가 늘었다.
                        hosts.publish_forwards(&name);
                    }
                }
            }
            // 꺼졌다 — 살아 있는 연결을 RST 로 끊고([`Reset`]) 그 소켓이 모두 닫힐 때까지 기다린다(V1-32).
            connections.abort_all();
            while connections.join_next().await.is_some() {}
        });
        Listening { task, stop }
    }

    /// 묶지 못한 `port` 가 「방금 이 포워딩이 쓰던 포트」 인가: 이 컴퓨터의 끈 포워딩이 [`RECENTLY_RELEASED`] 안에 놓았고(기억),
    /// 지금 그 포트로 듣는 것이 없다(남은 것은 끝난 연결의 `TIME_WAIT` 뿐). 그 사이 다른 프로그램이 그 포트를 잡았으면 「쓰는 중」
    /// 이다(V1-32 리뷰 R5).
    async fn just_ours(&self, port: u16) -> bool {
        let remembered = lock(&self.closing())
            .released
            .get(&port)
            .is_some_and(|at| at.elapsed() < RECENTLY_RELEASED);
        remembered && !listened(port).await
    }

    /// 버린 듣기 태스크를 넘길 곳.
    fn closing(&self) -> Closing {
        Arc::clone(&lock(&self.inner.forwards).closing)
    }

    /// 그 호스트에서 버린 듣기 태스크가 모두 끝날(듣는 소켓이 닫힐) 때까지 기다린다(리뷰 B1). 새로 듣기를 열기 전에 부른다.
    async fn closed(&self, name: &str) {
        let tasks = lock(&self.closing()).tasks.remove(name).unwrap_or_default();
        #[cfg(test)]
        if !tasks.is_empty()
            && let Some(waiting) = lock(&self.inner.forward_waiting).take()
        {
            let _ = waiting.send(());
        }
        for task in tasks {
            let _ = task.await;
        }
    }

    /// 그 호스트의 지금 링크의 포워더.
    fn forwarder(&self, name: &str) -> Option<Arc<dyn Forwarder>> {
        lock(&self.inner.slots)
            .get(name)
            .and_then(|s| s.forwarder.clone())
    }

    fn publish_forwards(&self, name: &str) {
        let forwards = self.forwards(Some(name));
        if let Some(host) = read(&self.inner.host) {
            let _ = host.bus.publish(
                Scope::Host,
                TOPIC_FORWARDS,
                &RemoteForwardsChanged {
                    name: name.to_owned(),
                    forwards,
                },
            );
        }
    }
}

/// 받은 연결 하나가 끊기지 않고 버려지면(끈 포워딩이 연결 태스크를 멈춤) 그 소켓을 RST 로 닫는다 — `SO_LINGER = 0`. 이쪽이 먼저
/// 닫는 보통 닫기(FIN)는 그 로컬 포트에 `TIME_WAIT` 를 남겨 같은 포트를 곧바로 다시 묶지 못하게 한다(V1-32). 연결이 제 길로
/// 끝나면 [`Self::disarm`] — 보통으로 닫는다(보내지 못한 바이트를 버리지 않게).
struct Reset(Option<socket2::Socket>);

impl Reset {
    /// 같은 소켓을 가리키는 두 번째 핸들을 쥔다(옵션은 소켓의 것이라 어느 핸들로 걸어도 마지막 닫기에 든다).
    fn of(socket: &TcpStream) -> Self {
        Self(socket2::SockRef::from(socket).try_clone().ok())
    }

    fn disarm(mut self) {
        self.0.take();
    }
}

impl Drop for Reset {
    fn drop(&mut self) {
        if let Some(socket) = self.0.take() {
            let _ = socket.set_linger(Some(Duration::ZERO));
        }
    }
}

/// 이 컴퓨터의 루프백(`127.0.0.1` · `::1`)에서 `port` 로 듣는 것이 있는가 — 붙어 보면 안다(곧 닫는다). 답이 없으면(시한) 없다고 본다.
async fn listened(port: u16) -> bool {
    const PROBE: Duration = Duration::from_millis(500);
    for ip in [
        std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
        std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
    ] {
        if let Ok(Ok(_)) = tokio::time::timeout(
            PROBE,
            TcpStream::connect(std::net::SocketAddr::new(ip, port)),
        )
        .await
        {
            return true;
        }
    }
    false
}

fn recently_used(port: u16) -> String {
    format!(
        "local port {port} was just used by a port forward on this computer and is still held by the system; try again in a moment"
    )
}

/// 포워딩을 둘 수 있는 상태(링크가 섰거나 이어 붙는 중 — 채널이 그대로).
fn linked(status: &crate::RemoteStatus) -> bool {
    matches!(
        status,
        crate::RemoteStatus::Connected { .. } | crate::RemoteStatus::Resuming { .. }
    )
}

fn not_linked() -> ForwardOpenError {
    ForwardOpenError::Remote(RemoteError::Conflict(
        "the remote host is not connected; connect it first".into(),
    ))
}

/// 시험: 버려질 때 받을 때까지 멈춘다(그동안 듣는 소켓이 살아 있다).
#[cfg(test)]
struct Linger(Option<std::sync::mpsc::Receiver<()>>);

#[cfg(test)]
impl Drop for Linger {
    fn drop(&mut self) {
        if let Some(rx) = self.0.take() {
            let _ = rx.recv_timeout(std::time::Duration::from_secs(10));
        }
    }
}
