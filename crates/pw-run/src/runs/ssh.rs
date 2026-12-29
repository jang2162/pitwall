//! 저장한 서버에 명령을 한 번 보내는 실행(24-ssh-commands-plan.md) — 실행 구성의 `ssh` 와 에이전트의 `ssh_run`(`super::ssh_tool`).
//!
//! 서버 목록과 ssh 를 아는 것은 `pw_remote` 다. pw-run 은 그것에 의존하지 않으므로 [`SshCommands`] 로 받는다([`Runs::attach_ssh`]).
//! 붙이지 않은 Host(Relay)에서는 SSH 명령이 돌지 않는다.
//!
//! - **푼 것을 그대로 쓴다.** [`SshCommands::resolve`] 가 낸 [`SshDestination`] 은 그때 푼 주소와 설정을 쥐고 있다. 확인 · 승인 · 띄우기가 같은
//!   값을 쓰고, 띄울 때 이름을 다시 풀지 않는다.
//! - **지문**: 스크립트 · 인자 · 환경 변수 · 시간 제한은 구성의 정규형과 푼 argv 로, 주소는 정의 본문([`Resolved::definition`])으로 「사람이
//!   본 구성」 해시에 든다. 창의 확인과 에이전트의 승인이 같은 해시를 본다.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pw_core::BoxFuture;
use pw_rpc::RpcError;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use super::history::mask::Secrets;
use super::{NewRun, RunExit, RunInfo, RunKind, RunOutput, Runs, lock, now_ms};
use crate::config::{RunConfig, RunKindConfig, ssh_timeout};
use crate::env::RunEnv;

/// [`RunInfo::kind`].
pub const KIND: &str = "ssh";
/// 스트림마다 따로 쥐는 끝부분.
const CAPTURE: usize = 1024 * 1024;

/// 보낼 명령. 값은 모두 원격 셸이 풀지 않은 글자 그대로다.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshCommand {
    pub script: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub timeout: Duration,
}

/// 값을 보이지 않는다.
impl std::fmt::Debug for SshCommand {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshCommand")
            .field("scriptLen", &self.script.len())
            .field("argc", &self.args.len())
            .field("envKeys", &self.env.keys().collect::<Vec<_>>())
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// 에이전트의 명령을 언제 묻는가(서버마다 사람이 고른다).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SshAgentRule {
    Ask,
    Saved,
    Session,
    Never,
}

/// 원격 명령의 끝.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SshEnd {
    Exited {
        code: i32,
    },
    /// 원격에 닿지 못했다 — 아무것도 돌지 않았다. `message` 는 ssh 의 진단이다.
    NotConnected {
        message: String,
        /// 연결 시간 제한이 지났으면 그 제한.
        timed_out: Option<Duration>,
    },
    /// 스크립트를 보내기 전에 취소했다 — 아무것도 돌지 않았다.
    NotStarted,
    /// 취소 · 시간 제한. `confirmed` 가 거짓이면 원격에서 아직 돌 수 있다.
    Stopped {
        timed_out: bool,
        confirmed: bool,
    },
    /// 도는 중에 연결이 끊겼다.
    Lost,
}

/// 명령을 보내는 동안 생기는 일.
#[derive(Debug, Clone, Copy)]
pub enum SshEvent<'a> {
    Output {
        stderr: bool,
        bytes: &'a [u8],
    },
    /// 연결을 기다린다. `None` 이면 연결됐다.
    Phase(Option<RunPhase>),
}

/// 출력과 연결의 상태를 받는 자리.
pub type SshSink = Box<dyn FnMut(SshEvent<'_>) + Send>;

/// 연결을 기다리는 상태가 바뀔 때 버스로 내는 이벤트(프로젝트 범위). payload 는 `RunInfo`.
pub const TOPIC_PHASE: &str = "run.phase";
pw_rpc::rpc_event!(TOPIC_PHASE, roles: [Owner, Mobile, Readonly]);

/// What a command sent over SSH waits for. It has not started on the server while this is set.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunPhase {
    pub kind: RunPhaseKind,
    /// When it started (Unix milliseconds). For `connecting`, moved later by the time a person took to answer, so that
    /// `limitSecs` counts from here.
    #[specta(type = pw_rpc::JsNumber)]
    pub since: i64,
    /// `connecting`: the connection time limit. `retryWait`: how long it waits.
    pub limit_secs: Option<u32>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RunPhaseKind {
    Connecting,
    /// A person is asked for a password or about a host key in a Pitwall window. Not counted toward the limit.
    Prompt,
    /// The connection failed and is tried again.
    RetryWait,
}

/// 화면에 보이는 초. 반올림해 0 이 되지 않게 올린다.
pub fn shown_secs(limit: Duration) -> u32 {
    u32::try_from(limit.as_millis().div_ceil(1000)).unwrap_or(u32::MAX)
}

impl RunPhase {
    fn new(kind: RunPhaseKind, counted: Duration, limit: Option<Duration>) -> Self {
        Self {
            kind,
            since: now_ms() - i64::try_from(counted.as_millis()).unwrap_or(0),
            limit_secs: limit.map(shown_secs),
        }
    }

    /// `counted` 는 `limit` 에서 이미 센 시간이다.
    pub fn connecting(counted: Duration, limit: Duration) -> Self {
        Self::new(RunPhaseKind::Connecting, counted, Some(limit))
    }

    pub fn prompt() -> Self {
        Self::new(RunPhaseKind::Prompt, Duration::ZERO, None)
    }

    pub fn retry_wait(wait: Duration) -> Self {
        Self::new(RunPhaseKind::RetryWait, Duration::ZERO, Some(wait))
    }
}

/// 저장한 서버들.
pub trait SshCommands: Send + Sync + 'static {
    /// 목록의 이름을 지금 푼다. 블로킹한다(`ssh -G`). 원격에 붙지 않는다.
    fn resolve(&self, host: &str) -> Result<Arc<dyn SshDestination>, RpcError>;
    /// 에이전트에게 보일 이름들(운영 서버는 뺀다). 블로킹한다.
    fn agent_hosts(&self) -> Result<Vec<String>, RpcError>;
}

/// 푼 서버 하나.
pub trait SshDestination: Send + Sync + 'static {
    /// 목록의 이름.
    fn name(&self) -> &str;
    /// 사람에게 보일 실제 주소.
    fn address(&self) -> &str;
    /// 실제 주소와 붙는 데 쓰는 설정 전부. 이것이 다르면 다른 서버로 본다.
    fn fingerprint(&self) -> &str;
    /// 같은 서버로 풀리는 항목 가운데 운영 서버로 적힌 것이 있다(또는 알 수 없다). 사람도 매번 확인한다.
    fn production(&self) -> bool;
    /// 에이전트의 명령을 언제 묻는가. 받지 않는 서버면 그 거절.
    fn agent_rule(&self) -> Result<SshAgentRule, RpcError>;
    /// 보낼 수 있는가(크기 · 글자). 묻기 전에 본다. 오류 글에 값을 싣지 않는다.
    fn check(&self, command: &SshCommand) -> Result<(), String>;
    /// 푼 그 주소로 명령을 보낸다. `cancel` 이 켜지면 원격 프로세스를 끝낸다. 버려지면 연결을 닫는다.
    fn run(
        &self,
        command: SshCommand,
        cancel: CancellationToken,
        output: SshSink,
    ) -> BoxFuture<'static, SshEnd>;
}

/// 띄울 SSH 명령 하나.
#[derive(Clone)]
pub(crate) struct SshLaunch {
    pub destination: Arc<dyn SshDestination>,
    pub command: SshCommand,
}

/// Why a command sent over SSH ended without an exit code.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunRemoteEnd {
    pub reason: RunRemoteReason,
    /// The command may still be running on the server: Pitwall could not confirm that it ended.
    pub may_still_run: bool,
    /// `false`: it is certain that the command did not start on the server.
    #[serde(default)]
    pub started: Option<bool>,
    /// With `notConnected`: the connection time limit ran out.
    #[serde(default)]
    pub connect_timed_out: bool,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RunRemoteReason {
    /// The server was not reached; nothing ran.
    NotConnected,
    /// Stopped by a person, an agent or Pitwall closing.
    Stopped,
    /// Stopped at the time limit.
    TimedOut,
    /// The connection dropped while the command ran; its result is not known.
    ConnectionLost,
}

fn exit_of(end: &SshEnd) -> RunExit {
    let remote = |reason, may_still_run| RunExit {
        remote: Some(RunRemoteEnd {
            reason,
            may_still_run,
            started: None,
            connect_timed_out: false,
        }),
        ..RunExit::default()
    };
    let not_run = |reason, connect_timed_out| RunExit {
        remote: Some(RunRemoteEnd {
            reason,
            may_still_run: false,
            started: Some(false),
            connect_timed_out,
        }),
        ..RunExit::default()
    };
    match end {
        SshEnd::Exited { code } => RunExit {
            code: Some(*code),
            ..RunExit::default()
        },
        SshEnd::NotConnected { timed_out, .. } => {
            not_run(RunRemoteReason::NotConnected, timed_out.is_some())
        }
        SshEnd::NotStarted => not_run(RunRemoteReason::Stopped, false),
        SshEnd::Stopped {
            timed_out,
            confirmed,
        } => remote(
            if *timed_out {
                RunRemoteReason::TimedOut
            } else {
                RunRemoteReason::Stopped
            },
            !confirmed,
        ),
        SshEnd::Lost => remote(RunRemoteReason::ConnectionLost, true),
    }
}

/// 한 스트림의 끝부분.
#[derive(Default)]
struct Tail {
    kept: VecDeque<u8>,
    total: u64,
}

impl Tail {
    fn push(&mut self, bytes: &[u8]) {
        self.total += bytes.len() as u64;
        self.kept
            .extend(&bytes[bytes.len().saturating_sub(CAPTURE)..]);
        let over = self.kept.len().saturating_sub(CAPTURE);
        self.kept.drain(..over);
    }
}

/// One output stream of a command sent over SSH.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SshText {
    /// The end of what the command wrote so far, secrets masked.
    pub text: String,
    /// All bytes the command wrote to this stream so far.
    #[specta(type = pw_rpc::JsNumber)]
    pub bytes: u64,
    /// `text` leaves out the start of the stream.
    pub truncated: bool,
}

/// 도는(또는 끝난) SSH 명령.
pub(crate) struct SshRun {
    cancel: CancellationToken,
    out: Mutex<Tail>,
    err: Mutex<Tail>,
}

impl SshRun {
    /// (표준 출력, 표준 오류)의 마지막 `keep` 바이트를 가려 낸다.
    pub fn texts(&self, secrets: &Secrets, keep: usize) -> (SshText, SshText) {
        let text = |tail: &Mutex<Tail>| {
            let (window, total) = {
                let tail = lock(tail);
                let from = tail
                    .kept
                    .len()
                    .saturating_sub(keep.saturating_add(secrets.reach()));
                (
                    tail.kept.range(from..).copied().collect::<Vec<u8>>(),
                    tail.total,
                )
            };
            let cut = (window.len() as u64) < total;
            let shown = secrets.mask_tail(&window, cut, keep);
            SshText {
                truncated: cut || window.len() > keep,
                text: String::from_utf8_lossy(&shown).into_owned(),
                bytes: total,
            }
        };
        (text(&self.out), text(&self.err))
    }
}

impl RunKind for SshRun {
    fn kind(&self) -> &'static str {
        KIND
    }

    fn stop(&self) {
        self.cancel.cancel();
    }
}

/// 콘솔은 터미널이다 — 홀로 온 `\n` 앞에 `\r` 을 넣는다. 두 스트림이 한 콘솔에 온 차례대로 섞인다.
#[derive(Default)]
struct Console {
    after_cr: bool,
}

impl Console {
    fn lines(&mut self, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(bytes.len() + 16);
        for &b in bytes {
            if b == b'\n' && !self.after_cr {
                out.push(b'\r');
            }
            self.after_cr = b == b'\r';
            out.push(b);
        }
        out
    }
}

impl SshLaunch {
    /// 보이고 해시하는 글 — 이 컴퓨터에서 띄우지 않는다.
    pub fn shown_argv(&self) -> Vec<String> {
        [KIND, self.destination.name(), &self.command.script]
            .into_iter()
            .map(str::to_owned)
            .chain(self.command.args.iter().cloned())
            .collect()
    }
}

impl Runs {
    /// 저장한 서버에 명령을 보내는 것을 붙인다. 두 번째부터는 무시한다.
    pub fn attach_ssh(&self, ssh: Arc<dyn SshCommands>) {
        let _ = self.inner.ssh.set(ssh);
    }

    pub(super) fn ssh(&self) -> Result<Arc<dyn SshCommands>, RpcError> {
        self.inner
            .ssh
            .get()
            .cloned()
            .ok_or_else(|| RpcError::invalid_params("ssh commands cannot run in this Pitwall host"))
    }

    /// `ssh` 구성이면 지금 푼 서버와 명령. 블로킹한다.
    pub(super) fn resolve_ssh(
        &self,
        config: &RunConfig,
        profile: Option<&str>,
        env: &RunEnv,
    ) -> Result<Option<SshLaunch>, RpcError> {
        let RunKindConfig::Ssh {
            host,
            script,
            args,
            timeout,
        } = &config.kind
        else {
            return Ok(None);
        };
        // 없는 프로필은 env 를 풀 때 거절했다.
        let args = profile
            .and_then(|p| config.profiles.get(p))
            .and_then(|p| p.args.as_ref())
            .unwrap_or(args);
        let launch = SshLaunch {
            destination: self.ssh()?.resolve(host)?,
            command: SshCommand {
                script: script.clone(),
                args: args.clone(),
                env: env.vars().clone(),
                timeout: ssh_timeout(timeout.as_deref()).map_err(RpcError::invalid_params)?,
            },
        };
        launch
            .destination
            .check(&launch.command)
            .map_err(RpcError::invalid_params)?;
        Ok(Some(launch))
    }

    /// 명령을 보내고 실행 하나로 띄운다. 판정은 부르는 쪽이 한다([`Runs::start_kind`] 와 같다). tokio 런타임 안에서 부른다.
    pub(super) fn start_ssh(
        &self,
        new: NewRun,
        launch: SshLaunch,
    ) -> Result<(RunInfo, Arc<SshRun>), RpcError> {
        launch
            .destination
            .check(&launch.command)
            .map_err(RpcError::invalid_params)?;
        let tokio = tokio::runtime::Handle::try_current()
            .map_err(|_| RpcError::internal("ssh commands need the async runtime"))?;
        let run = Arc::new(SshRun {
            cancel: CancellationToken::new(),
            out: Mutex::default(),
            err: Mutex::default(),
        });
        let kind = Arc::clone(&run);
        let info = self.start_kind(new, move |output: RunOutput| {
            let (sink_run, sink_output) = (Arc::clone(&kind), output.clone());
            let mut console = Console::default();
            let sink: SshSink = Box::new(move |event| match event {
                SshEvent::Output { stderr, bytes } => {
                    lock(if stderr { &sink_run.err } else { &sink_run.out }).push(bytes);
                    sink_output.write(&console.lines(bytes));
                }
                SshEvent::Phase(phase) => sink_output.phase(phase),
            });
            let work = launch
                .destination
                .run(launch.command, kind.cancel.clone(), sink);
            tokio.spawn(async move {
                let end = work.await;
                if let SshEnd::NotConnected { message, .. } = &end {
                    let mut text = message.trim_end().to_owned();
                    text.push('\n');
                    output.write(&Console::default().lines(text.as_bytes()));
                }
                output.exited(exit_of(&end));
            });
            Ok(kind as Arc<dyn RunKind>)
        })?;
        Ok((info, run))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stream_keeps_its_end_and_counts_everything() {
        let run = SshRun {
            cancel: CancellationToken::new(),
            out: Mutex::default(),
            err: Mutex::default(),
        };
        let mut secrets = Secrets::default();
        secrets.add("hunter2-token");
        for part in ["start hunter2", "-token end ", "한글"] {
            lock(&run.out).push(part.as_bytes());
        }
        let (out, err) = run.texts(&secrets, 4096);
        assert!(!out.text.contains("hunter2"), "{out:?}");
        assert!(out.text.starts_with("start ") && out.text.ends_with(" end 한글"));
        assert!(!out.truncated);
        assert_eq!((err.bytes, err.truncated), (0, false));
        lock(&run.err).push(&vec![b'x'; CAPTURE + 7]);
        let (_, err) = run.texts(&secrets, 100);
        assert_eq!(err.text.len(), 100);
        assert!(err.truncated);
        assert_eq!(err.bytes, CAPTURE as u64 + 7);
    }

    #[test]
    fn only_a_lone_newline_gets_a_carriage_return() {
        let mut c = Console::default();
        assert_eq!(c.lines(b"a\nb\r"), b"a\r\nb\r");
        assert_eq!(c.lines(b"\nc"), b"\nc");
    }
}
