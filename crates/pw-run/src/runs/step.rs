//! 흐름의 명령 단계(25-flow-plan.md)가 쓰는 풀기. 실행 구성과 **같은 함수**([`Runs::resolve_process`])로 풀고 같은 지문을 쓴다 — 흐름이
//! 실행 구성보다 느슨한 길이 되지 않게.
//!
//! 띄우기는 [`crate::piped`] 다. 푼 것([`StepCommand`])만으로 띄우고, 구성도 `.env` 도 다시 읽지 않는다.

use std::collections::BTreeMap;
use std::time::Duration;

use pw_rpc::RpcError;

use super::confirm::{Launching, RunShown};
use super::{Resolved, RunSecrets, Runs, config_of, granted_cwd, keep_path_first};
use crate::config::{RunConfig, RunKindConfig, validate};
use crate::piped::PipedCommand;

/// 끝낼 때 SIGTERM 뒤 기다리는 시간. 실행의 중지와 같다.
const GRACE: Duration = Duration::from_secs(5);

/// 무엇을 돌리는가.
pub enum StepSource<'a> {
    /// 흐름 파일에 적은 명령. `args` 와 `env` 의 값은 적힌 글 그대로다(값의 자리를 풀기 전).
    Program {
        name: &'a str,
        program: &'a str,
        args: Vec<String>,
        env: BTreeMap<String, String>,
        cwd: Option<&'a str>,
    },
    /// 저장한 실행 구성.
    Saved {
        config: &'a str,
        profile: Option<&'a str>,
    },
}

/// 푼 명령.
pub struct StepCommand {
    resolved: Resolved,
    saved: bool,
}

/// 명령의 지문. 프로그램, 인자, 환경의 이름과 값, 작업 폴더, `.env` 와 런타임 파일의 내용, 정의 본문을 덮는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepIdentity {
    pub hash: String,
    /// 「사람이 본 내용」 으로 기록할 수 있는 지문인가. 아니면 늘 묻는다.
    pub recordable: bool,
}

/// 흐름의 단계로 돌릴 수 있는 구성인가. 아니면 까닭.
pub fn usable(id: &str, config: &RunConfig) -> Result<(), String> {
    let why = match &config.kind {
        RunKindConfig::Sql { .. } => "is an SQL configuration; use a `query` step",
        RunKindConfig::Ssh { .. } => "sends a command to a server, which a flow cannot do yet",
        RunKindConfig::Compound { .. } => "runs several configurations; use one step for each",
        _ if !config.before.is_empty() => "runs other configurations first; use one step for each",
        _ if config.ready.is_some() => "is a server, which does not end",
        _ => return Ok(()),
    };
    Err(format!("the run configuration `{id}` {why}"))
}

impl Runs {
    /// 명령을 지금 푼다(블로킹). 신뢰하지 않은 프로젝트면 아무것도 읽지 않고 거절한다. `key` 는 지문에 드는 이름이다.
    pub fn plan_step(
        &self,
        project_id: &str,
        worktree: Option<&str>,
        key: &str,
        source: &StepSource<'_>,
    ) -> Result<StepCommand, RpcError> {
        let (project, place) = self.config_place(project_id, worktree)?;
        let (key, config, profile, saved) = match source {
            StepSource::Saved { config, profile } => {
                let (key, found) = config_of(&place, config)?;
                usable(config, &found).map_err(RpcError::invalid_params)?;
                (key, found, *profile, true)
            }
            StepSource::Program {
                name,
                program,
                args,
                env,
                cwd,
            } => {
                let config = RunConfig {
                    name: (*name).to_owned(),
                    kind: RunKindConfig::Command {
                        program: (*program).to_owned(),
                        args: args.clone(),
                    },
                    cwd: cwd.map(str::to_owned),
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
        Ok(StepCommand { resolved, saved })
    }
}

impl StepCommand {
    pub fn identity(&self) -> StepIdentity {
        match self.resolved.seen_hash() {
            Ok(hash) => StepIdentity {
                hash: hash.as_str().to_owned(),
                recordable: true,
            },
            Err(_) => StepIdentity {
                hash: Launching {
                    resolved: &self.resolved,
                }
                .once_token(),
                recordable: false,
            },
        }
    }

    /// 사람에게 보일 내용. 비밀 이름의 환경 값은 가렸다.
    pub fn shown(&self) -> RunShown {
        Launching {
            resolved: &self.resolved,
        }
        .shown(self.identity().recordable)
    }

    /// 이 명령이 받는 비밀.
    pub fn secrets(&self) -> RunSecrets {
        RunSecrets::of_process(
            self.resolved.run_env.vars(),
            &self.resolved.runtime,
            &self.resolved.argv,
        )
    }

    /// 띄울 것. `filled` 는 흐름 파일에 적은 명령의 인자와 환경을 푼 것이다 — 프로그램 · 작업 폴더 · 런타임은 풀 때의 것이고 바꿀 수 없다.
    /// 저장한 구성이면 `filled` 를 쓰지 않는다.
    pub fn command(
        &self,
        filled: (&[String], &BTreeMap<String, String>),
        stdin: Option<Vec<u8>>,
        output_limit: usize,
        timeout: Option<Duration>,
    ) -> Result<PipedCommand, RpcError> {
        let r = &self.resolved;
        let mut argv = r.argv.clone();
        let mut vars = r.run_env.vars().clone();
        if !self.saved {
            argv.truncate(1);
            argv.extend_from_slice(filled.0);
            vars.extend(filled.1.clone());
        }
        let mut env = crate::shell::child_env(&crate::env::apply(&r.runtime, &vars));
        keep_path_first(&mut argv, &mut env, &r.login_shell);
        Ok(PipedCommand {
            argv,
            cwd: granted_cwd(&r.cwd)?,
            env,
            stdin,
            output_limit,
            timeout,
            grace: GRACE,
        })
    }
}
