//! 흐름의 SSH 단계(25-flow-plan.md 「SSH 단계」)가 쓰는 풀기와 보내기. 실행 구성 `ssh` 와 **같은 함수**([`Runs::resolve_process`])로 풀고
//! 같은 지문을 쓴다 — 서버의 승인 방식, 운영 표시, 실제 주소를 흐름이 돌아가지 못하게.
//!
//! 푼 것([`SshStep`])만으로 보내고, 구성도 서버 이름도 다시 읽지 않는다.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pw_core::registry::plan::{FlowSshChange, FlowValue};
use pw_rpc::RpcError;
use tokio_util::sync::CancellationToken;

use super::history::mask::RunSecrets;
use super::ssh::{RunPhase, SshAgentRule, SshCommand, SshEnd, SshEvent, SshLaunch, SshSink};
use super::step::StepIdentity;
use super::{Resolved, Runs, config_of, lock};
use crate::config::{RunConfig, RunKindConfig, shown, validate};
use crate::piped::STDERR_TAIL;

/// 무엇을 보내는가.
pub enum SshStepSource<'a> {
    /// 흐름 파일에 적은 스크립트. `args` 와 `env` 의 값은 적힌 글 그대로다(값의 자리를 풀기 전).
    Script {
        name: &'a str,
        host: &'a str,
        script: &'a str,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    /// 저장한 `ssh` 실행 구성.
    Saved {
        config: &'a str,
        profile: Option<&'a str>,
    },
}

/// 푼 SSH 명령.
pub struct SshStep {
    identity: StepIdentity,
    launch: SshLaunch,
    saved: bool,
}

/// 보낸 명령의 끝.
#[derive(Debug)]
pub struct SshStepDone {
    pub end: SshEnd,
    pub stdout: Vec<u8>,
    pub stderr_tail: Vec<u8>,
    /// 표준 출력이 상한을 넘어 멈췄다.
    pub too_large: bool,
}

/// 흐름의 SSH 단계로 돌릴 수 있는 구성인가. 아니면 까닭.
pub fn usable(id: &str, config: &RunConfig) -> Result<(), String> {
    let why = match &config.kind {
        RunKindConfig::Ssh { .. } if config.before.is_empty() => return Ok(()),
        RunKindConfig::Ssh { .. } => "runs other configurations first; use one step for each",
        _ => "does not send a command to a server; use a `command` step",
    };
    Err(format!("the run configuration `{id}` {why}"))
}

impl Runs {
    /// 명령과 서버를 지금 푼다(블로킹, `ssh -G`). 원격에 붙지 않는다. `timeout` 은 단계에 적은 시간 제한이다.
    pub fn plan_ssh_step(
        &self,
        project_id: &str,
        worktree: Option<&str>,
        key: &str,
        source: &SshStepSource<'_>,
        timeout: Option<Duration>,
    ) -> Result<SshStep, RpcError> {
        let (project, place) = self.config_place(project_id, worktree)?;
        let (key, config, profile, saved) = match source {
            SshStepSource::Saved { config, profile } => {
                let (key, found) = config_of(&place, config)?;
                usable(config, &found).map_err(RpcError::invalid_params)?;
                (key, found, *profile, true)
            }
            SshStepSource::Script {
                name,
                host,
                script,
                args,
                env,
            } => {
                let config = RunConfig {
                    name: (*name).to_owned(),
                    kind: RunKindConfig::Ssh {
                        host: (*host).to_owned(),
                        script: (*script).to_owned(),
                        args: args.clone(),
                        timeout: None,
                    },
                    cwd: None,
                    env: env.clone(),
                    env_file: Vec::new(),
                    profiles: BTreeMap::new(),
                    debug: None,
                    before: Vec::new(),
                    ready: None,
                };
                validate(&config, &place.root).map_err(RpcError::invalid_params)?;
                (key.to_owned(), config, None, false)
            }
        };
        let resolved = self.resolve_process(&project.id, &place.root, &key, &config, profile)?;
        SshStep::new(resolved, timeout, saved)
    }
}

impl SshStep {
    fn new(resolved: Resolved, timeout: Option<Duration>, saved: bool) -> Result<Self, RpcError> {
        let hash = resolved.seen_hash().map_err(RpcError::invalid_params)?;
        let mut launch = resolved
            .ssh
            .ok_or_else(|| RpcError::internal("the step has no server"))?;
        if let Some(timeout) = timeout {
            launch.command.timeout = timeout;
        }
        Ok(Self {
            identity: StepIdentity {
                hash: hash.as_str().to_owned(),
                recordable: true,
            },
            launch,
            saved,
        })
    }

    /// 스크립트, 인자, 환경, 푼 주소와 ssh 옵션을 덮는다. 단계에 적은 시간 제한은 흐름의 글이 덮는다.
    pub fn identity(&self) -> &StepIdentity {
        &self.identity
    }

    pub fn host(&self) -> &str {
        self.launch.destination.name()
    }

    pub fn production(&self) -> bool {
        self.launch.destination.production()
    }

    /// 에이전트의 명령을 언제 묻는가. 받지 않는 서버면 그 거절 — `ssh_run` 과 같은 오류다.
    pub fn agent_rule(&self) -> Result<SshAgentRule, RpcError> {
        self.launch.destination.agent_rule()
    }

    /// 「세션 동안」 이 기억하는 열쇠. `ssh_run` 과 같다.
    pub fn session_key(&self) -> String {
        self.launch.session_key()
    }

    /// `filled` 는 푼 인자와 환경이다. 저장한 구성이면 쓰지 않는다.
    fn command(&self, filled: Option<(&[String], &BTreeMap<String, String>)>) -> SshCommand {
        let mut command = self.launch.command.clone();
        if let Some((args, env)) = filled.filter(|_| !self.saved) {
            command.args = args.to_vec();
            command.env.extend(env.clone());
        }
        command
    }

    /// 사람에게 보일 내용. 비밀 이름의 환경 값은 가렸다.
    pub fn shown(&self, filled: Option<(&[String], &BTreeMap<String, String>)>) -> FlowSshChange {
        let command = self.command(filled);
        let to = &self.launch.destination;
        let secret_looking = std::iter::once(&command.script)
            .chain(&command.args)
            .any(|text| shown::secret_looking(text));
        FlowSshChange {
            host: to.name().to_owned(),
            address: to.address().to_owned(),
            production: to.production(),
            timeout_secs: u32::try_from(command.timeout.as_secs()).unwrap_or(u32::MAX),
            env: command
                .env
                .iter()
                .map(|(name, value)| FlowValue {
                    name: name.clone(),
                    value: shown::env_value(name, value),
                })
                .collect(),
            script: command.script,
            args: command.args,
            secret_looking,
        }
    }

    /// 이 명령이 받는 비밀.
    pub fn secrets(&self, filled: (&[String], &BTreeMap<String, String>)) -> RunSecrets {
        let launch = SshLaunch {
            destination: Arc::clone(&self.launch.destination),
            command: self.command(Some(filled)),
        };
        RunSecrets::of_process(
            &launch.command.env,
            &pw_runtime::RuntimeEnv::default(),
            &launch.shown_argv(),
        )
    }

    /// 보내고 끝을 기다린다. 표준 출력이 `limit` 을 넘으면 멈춘다. 연결을 기다리는 상태는 `phase` 에 준다. 다시 하지 않는다.
    pub async fn run(
        &self,
        filled: (&[String], &BTreeMap<String, String>),
        limit: usize,
        cancel: &CancellationToken,
        mut phase: impl FnMut(Option<RunPhase>) + Send + 'static,
    ) -> Result<SshStepDone, RpcError> {
        #[derive(Default)]
        struct Got {
            out: Vec<u8>,
            err: Vec<u8>,
            over: bool,
        }
        let command = self.command(Some(filled));
        let to = &self.launch.destination;
        to.check(&command).map_err(RpcError::invalid_params)?;
        let got = Arc::new(Mutex::new(Got::default()));
        let stop = cancel.child_token();
        let sink: SshSink = {
            let (got, stop) = (Arc::clone(&got), stop.clone());
            Box::new(move |event| {
                let (stderr, bytes) = match event {
                    SshEvent::Output { stderr, bytes } => (stderr, bytes),
                    SshEvent::Phase(now) => return phase(now),
                };
                let mut got = lock(&got);
                if stderr {
                    got.err.extend_from_slice(bytes);
                    let over = got.err.len().saturating_sub(STDERR_TAIL);
                    got.err.drain(..over);
                } else if got.out.len() + bytes.len() > limit {
                    got.over = true;
                    stop.cancel();
                } else if !got.over {
                    got.out.extend_from_slice(bytes);
                }
            })
        };
        let end = to.run(command, stop, sink).await;
        let got = std::mem::take(&mut *lock(&got));
        Ok(SshStepDone {
            end,
            stdout: got.out,
            stderr_tail: got.err,
            too_large: got.over,
        })
    }
}
