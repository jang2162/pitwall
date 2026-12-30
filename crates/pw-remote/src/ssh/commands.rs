//! 저장한 서버에 명령을 보내는 것(`pw_run::runs::ssh::SshCommands` 의 구현 — 24-ssh-commands-plan.md). 데스크톱 앱이 실행 관리자에 붙인다.
//!
//! - **서버는 전역 설정의 `[[remote_hosts]]` 뿐이다.** `~/.ssh/config` 에만 있는 이름은 받지 않는다 — 승인 방식과 운영 표시를 둘 자리가 없다.
//!   설정은 부를 때마다 디스크에서 다시 읽는다: 사람이 방금 막은 서버에 묵은 값으로 보내지 않는다.
//! - **운영 서버 판정**: 운영으로 적힌 항목을 모두 풀어 주소로 견준다([`SshAddress::same_server`]). 하나라도 풀지 못하거나 항목을 읽지 못했으면
//!   같은 서버일 수 있다고 본다 — 에이전트는 막고 사람은 매번 확인한다.
//! - 푼 값([`Ready`])은 그때의 주소와 ssh 옵션을 쥔다. 보낼 때 다시 풀지 않고 그 주소를 명령줄에 못박는다.

use std::sync::Arc;
use std::time::Duration;

use pw_core::BoxFuture;
use pw_core::config::{AppPaths, ConfigSource};
use pw_link::remote_hosts::{self, AgentAccess, AgentApproval, RemoteHostSettings};
use pw_link::ssh::command::{self, SshCommandEnd, SshScript, SshStream, StopCause};
use pw_link::ssh::resolve::SshAddress;
use pw_link::ssh::{Ssh, SshError};
use pw_rpc::{RpcError, code};
use pw_run::runs::ssh::{
    RunPhase, SshAgentRule, SshCommand, SshCommands, SshDestination, SshEnd, SshEvent, SshSink,
};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::HostAskpass;

/// 저장한 서버들.
pub struct SavedServers {
    paths: AppPaths,
    askpass: Option<Arc<dyn HostAskpass>>,
    /// 시험: ssh 의 환경(없으면 앱의 환경).
    env: Option<Vec<(std::ffi::OsString, std::ffi::OsString)>>,
}

impl SavedServers {
    pub fn new(paths: AppPaths, askpass: Option<Arc<dyn HostAskpass>>) -> Self {
        Self {
            paths,
            askpass,
            env: None,
        }
    }

    /// 시험: ssh 의 환경을 통째로 준다.
    pub fn with_env(mut self, env: Vec<(std::ffi::OsString, std::ffi::OsString)>) -> Self {
        self.env = Some(env);
        self
    }

    /// 지금의 `remote_hosts` 값.
    fn settings(&self) -> Result<Option<Value>, RpcError> {
        let snapshot = ConfigSource::global(&self.paths)
            .without_writes()
            .load()
            .map_err(|e| RpcError::internal(format!("cannot read the settings: {e}")))?;
        Ok(snapshot.get("settings", remote_hosts::KEY).cloned())
    }

    fn ssh(&self, host: &RemoteHostSettings) -> Result<Ssh, SshError> {
        let mut ssh = Ssh::new(host.target.clone(), host.ssh_args.clone())?;
        if let Some(env) = &self.env {
            ssh = ssh.env(env.clone());
        }
        if let Some(askpass) = &self.askpass {
            ssh = ssh.askpass(askpass.for_host(host.name()));
        }
        Ok(ssh)
    }

    async fn resolve_now(&self, name: &str) -> Result<Ready, RpcError> {
        let settings = self.settings()?;
        let (hosts, _) = remote_hosts::read(settings.as_ref(), None);
        let mut named = hosts.iter().filter(|h| h.name() == name);
        let host = named.next().ok_or_else(|| no_server(name))?;
        if named.next().is_some() {
            return Err(RpcError::invalid_params(format!(
                "more than one saved server is named `{}`; give them different names",
                shown(name)
            )));
        }
        if !host.ssh {
            return Err(RpcError::invalid_params(format!(
                "the saved server `{}` is not reached over ssh (`ssh = false`)",
                shown(name)
            )));
        }
        let ssh = self.ssh(host).map_err(|e| cannot_resolve(name, &e))?;
        let address = ssh.resolve().await.map_err(|e| cannot_resolve(name, &e))?;
        let production = host.access.production
            || remote_hosts::unreadable_production(settings.as_ref())
            || self.same_as_a_production_server(&hosts, &address).await;
        let fingerprint = serde_json::json!({ "address": address, "sshArgs": host.ssh_args });
        let limit = connect_limit(host, &address);
        Ok(Ready {
            name: name.to_owned(),
            shown: address.shown(),
            fingerprint: fingerprint.to_string(),
            access: host.access,
            production,
            ssh: Arc::new(ssh.pinned(&address).timeout(limit)),
            #[cfg(all(test, unix))]
            limit,
        })
    }

    async fn same_as_a_production_server(
        &self,
        hosts: &[RemoteHostSettings],
        address: &SshAddress,
    ) -> bool {
        for host in hosts.iter().filter(|h| h.access.production) {
            let resolved = match self.ssh(host) {
                Ok(ssh) => ssh.resolve().await,
                Err(e) => Err(e),
            };
            match resolved {
                Ok(other) if !other.same_server(address) => {}
                Ok(_) => return true,
                Err(e) => {
                    tracing::warn!(target: "pw_remote", %e, "a production server could not be resolved; commands are treated as going to it");
                    return true;
                }
            }
        }
        false
    }
}

/// 연결 시간 제한: 호스트의 칸, 기본값보다 긴 `ConnectTimeout`, 기본값의 차례다. `ConnectTimeout` 이 이 값보다 짧으면 ssh 가 먼저 끝낸다.
fn connect_limit(host: &RemoteHostSettings, address: &SshAddress) -> Duration {
    host.connect_timeout.unwrap_or_else(|| {
        address
            .connect_timeout
            .unwrap_or_default()
            .clamp(pw_link::connect_limit::DEFAULT, pw_link::connect_limit::MAX)
    })
}

fn shown(name: &str) -> String {
    pw_link::ssh::clean_text(name)
}

fn no_server(name: &str) -> RpcError {
    RpcError::new(
        code::NOT_FOUND,
        format!("no saved server is named `{}`", shown(name)),
    )
}

fn cannot_resolve(name: &str, e: &SshError) -> RpcError {
    RpcError::invalid_params(format!(
        "cannot work out where the saved server `{}` is: {e}",
        shown(name)
    ))
}

/// 블로킹 스레드에서 비동기를 기다린다.
fn wait<T>(work: impl Future<Output = Result<T, RpcError>>) -> Result<T, RpcError> {
    tokio::runtime::Handle::try_current()
        .map_err(|_| RpcError::internal("ssh commands need the async runtime"))?
        .block_on(work)
}

impl SshCommands for SavedServers {
    fn resolve(&self, host: &str) -> Result<Arc<dyn SshDestination>, RpcError> {
        Ok(Arc::new(wait(self.resolve_now(host))?))
    }

    fn agent_hosts(&self) -> Result<Vec<String>, RpcError> {
        let (hosts, _) = remote_hosts::read(self.settings()?.as_ref(), None);
        let open: Vec<&RemoteHostSettings> = hosts
            .iter()
            .filter(|h| h.access.agent && !h.access.production && h.ssh)
            .collect();
        wait(async {
            let mut names = Vec::new();
            for host in open {
                // 풀지 못한 서버는 보이지 않는다. 다른 이름으로 운영 서버인 것도 같다.
                if let Ok(ready) = self.resolve_now(host.name()).await
                    && !ready.production
                {
                    names.push(host.name().to_owned());
                }
            }
            Ok(names)
        })
    }
}

/// DB 터널이 같은 목록을 쓴다. 이름이 겹치거나 SSH 로 붙지 않는 항목은 없는 것으로 본다.
impl pw_db::tunnel::TunnelServers for SavedServers {
    fn find(&self, name: &str) -> Option<pw_db::tunnel::SavedServer> {
        let settings = self.settings().ok()?;
        let (hosts, _) = remote_hosts::read(settings.as_ref(), None);
        let mut named = hosts.iter().filter(|h| h.name() == name);
        let host = named.next().filter(|h| h.ssh)?;
        if named.next().is_some() {
            return None;
        }
        let target = &host.target;
        let mut options = host.ssh_args.clone();
        let mut address = target.host.clone();
        if let Some(user) = &target.user {
            options.extend(["-l".to_owned(), user.clone()]);
            address = format!("{user}@{address}");
        }
        if let Some(port) = target.port {
            options.extend(["-p".to_owned(), port.to_string()]);
            address = format!("{address}:{port}");
        }
        // 옵션(`ProxyCommand` 등)은 다른 서버로 보낼 수 있다 — 사람이 보는 주소에 함께 싣는다.
        if !host.ssh_args.is_empty() {
            address = format!("{address} {}", host.ssh_args.join(" "));
        }
        Some(pw_db::tunnel::SavedServer {
            route: pw_db::tunnel::TunnelRoute {
                host: target.host.clone(),
                options,
            },
            address,
        })
    }

    fn names(&self) -> Vec<String> {
        let settings = self.settings().ok().flatten();
        let (hosts, _) = remote_hosts::read(settings.as_ref(), None);
        let mut names: Vec<String> = Vec::new();
        for host in hosts.iter().filter(|h| h.ssh) {
            if !names.iter().any(|n| n == host.name()) {
                names.push(host.name().to_owned());
            }
        }
        names
    }
}

struct Ready {
    name: String,
    shown: String,
    fingerprint: String,
    access: AgentAccess,
    production: bool,
    ssh: Arc<Ssh>,
    #[cfg(all(test, unix))]
    limit: Duration,
}

fn script(command: SshCommand) -> SshScript {
    SshScript {
        script: command.script,
        args: command.args,
        env: command.env,
        timeout: command.timeout,
    }
}

impl SshDestination for Ready {
    fn name(&self) -> &str {
        &self.name
    }

    fn address(&self) -> &str {
        &self.shown
    }

    fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    fn production(&self) -> bool {
        self.production
    }

    fn agent_rule(&self) -> Result<SshAgentRule, RpcError> {
        // 열지 않은 서버는 없는 서버와 같은 오류다 — 이름이 있다는 것을 알리지 않는다.
        if !self.access.agent {
            return Err(no_server(&self.name));
        }
        if self.production {
            return Err(RpcError::new(
                code::PERMISSION_DENIED,
                format!(
                    "`{}` is a production server; agents cannot send commands to it",
                    shown(&self.name)
                ),
            )
            .with_data(serde_json::json!({ "reason": "productionServer" })));
        }
        Ok(match self.access.approval {
            AgentApproval::Ask => SshAgentRule::Ask,
            AgentApproval::Saved => SshAgentRule::Saved,
            AgentApproval::Session => SshAgentRule::Session,
            AgentApproval::Never => SshAgentRule::Never,
        })
    }

    fn check(&self, command: &SshCommand) -> Result<(), String> {
        script(command.clone()).check()
    }

    fn run(
        &self,
        command: SshCommand,
        cancel: CancellationToken,
        mut output: SshSink,
    ) -> BoxFuture<'static, SshEnd> {
        let ssh = Arc::clone(&self.ssh);
        Box::pin(async move {
            let end = ssh
                .command_once(&script(command), &cancel, |event| match event {
                    command::SshEvent::Output(_, []) => {}
                    command::SshEvent::Output(stream, bytes) => output(SshEvent::Output {
                        stderr: stream == SshStream::Stderr,
                        bytes,
                    }),
                    command::SshEvent::Waiting { asking: true, .. } => {
                        output(SshEvent::Phase(Some(RunPhase::prompt())));
                    }
                    command::SshEvent::Waiting { counted, limit, .. } => {
                        output(SshEvent::Phase(Some(RunPhase::connecting(counted, limit))));
                    }
                    command::SshEvent::Connected => output(SshEvent::Phase(None)),
                })
                .await;
            match end {
                SshCommandEnd::Exited { code } => SshEnd::Exited { code },
                SshCommandEnd::NotConnected(e) => match e {
                    // 첫 줄은 우리 말이고 그 뒤가 ssh 의 말이다.
                    SshError::TimedOut { seconds, stderr } => SshEnd::NotConnected {
                        message: format!("ssh did not connect within {seconds} s\n{stderr}"),
                        timed_out: Some(Duration::from_secs(seconds)),
                    },
                    e => SshEnd::NotConnected {
                        message: e.to_string(),
                        timed_out: None,
                    },
                },
                SshCommandEnd::NotStarted => SshEnd::NotStarted,
                SshCommandEnd::Stopped { cause, confirmed } => SshEnd::Stopped {
                    timed_out: cause == StopCause::TimedOut,
                    confirmed,
                },
                SshCommandEnd::Lost => SshEnd::Lost,
            }
        })
    }
}

#[cfg(all(test, unix))]
mod tests;
