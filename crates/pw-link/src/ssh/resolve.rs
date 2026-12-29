//! 서버 이름이 실제로 어디로 붙는가 — `ssh -G` 가 푼 것([`SshAddress`], 24-ssh-commands-plan.md 「실제 주소」).
//!
//! - 승인은 이름이 아니라 푼 주소에 묶는다. 붙을 때는 [`Ssh::pinned`] 로 **승인한 그 주소를 명령줄에 못박는다** — `~/.ssh/config` 가 승인과
//!   실행 사이에 바뀌어도 다른 곳으로 가지 않는다(ssh 는 명령줄에 먼저 나온 값을 쓴다).
//! - `ssh -G` 는 원격에 붙지 않지만 사람의 설정에 있는 `Match exec` 명령은 돌린다 — 붙을 때 ssh 가 돌리는 것과 같다.
//! - 거쳐 가는 서버(`ProxyJump`)도 푼다. 그쪽 주소가 바뀌면 다른 곳을 거치므로 지문이 달라진다. 못박는 것은 마지막 서버뿐이다.

use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;

use super::{Remote, Ssh, SshError, SshTarget, build_argv, tail};

/// `ssh -G` 한 번의 시한.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);
/// 푸는 거쳐 가는 서버의 수.
const MAX_JUMPS: usize = 8;

/// 풀린 주소. `Serialize` 한 글이 지문에 든다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SshAddress {
    /// 소문자, 끝의 점 없이.
    pub host: String,
    pub port: u16,
    pub user: String,
    pub host_key_alias: Option<String>,
    /// `ProxyJump` 글 그대로.
    pub proxy_jump: Option<String>,
    /// `ProxyCommand` 글 그대로.
    pub proxy_command: Option<String>,
    /// 거쳐 가는 서버마다 푼 주소(`user@host:port`).
    pub jumps: Vec<String>,
    /// `ConnectTimeout`. 어디로 붙는지가 아니라 지문에 넣지 않는다.
    #[serde(skip)]
    pub connect_timeout: Option<Duration>,
}

impl SshAddress {
    /// 사람에게 보일 글.
    pub fn shown(&self) -> String {
        let host = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        let mut out = format!("{}@{host}:{}", self.user, self.port);
        if !self.jumps.is_empty() {
            out.push_str(&format!(" via {}", self.jumps.join(", ")));
        } else if let Some(command) = &self.proxy_command {
            out.push_str(&format!(" via the command `{command}`"));
        }
        out
    }

    /// 같은 서버로 보는가. 사용자는 보지 않는다. 포트도 보지 않는다 — 한 서버의 sshd 가 포트 둘을 들을 수 있다. 이 컴퓨터(루프백)만 포트로
    /// 가른다: 터널 · 컨테이너가 포트마다 다른 서버다. 이름과 IP 주소, DNS 의 다른 이름은 같은 서버인지 알 수 없다.
    pub fn same_server(&self, other: &Self) -> bool {
        let loopback = |h: &str| h == "localhost" || h == "::1" || h.starts_with("127.");
        self.host == other.host && (!loopback(&self.host) || self.port == other.port)
    }

    fn pins(&self) -> Vec<String> {
        let mut pins = vec![
            format!("HostName={}", self.host),
            format!("Port={}", self.port),
            format!("User={}", self.user),
        ];
        if let Some(alias) = &self.host_key_alias {
            pins.push(format!("HostKeyAlias={alias}"));
        }
        // 둘 가운데 먼저 나온 것이 다른 것을 막는다.
        pins.push(match (&self.proxy_jump, &self.proxy_command) {
            (Some(jump), _) => format!("ProxyJump={jump}"),
            (None, Some(command)) => format!("ProxyCommand={command}"),
            (None, None) => "ProxyCommand=none".to_owned(),
        });
        pins
    }
}

/// `ssh -G` 의 글에서.
fn parse(text: &str) -> Option<SshAddress> {
    let value = |key: &str| {
        text.lines().find_map(|line| {
            let (k, v) = line.split_once(' ')?;
            (k.eq_ignore_ascii_case(key)).then(|| v.trim().to_owned())
        })
    };
    let set = |key: &str| value(key).filter(|v| !v.is_empty() && v != "none");
    Some(SshAddress {
        host: value("hostname")?
            .trim_end_matches('.')
            .to_ascii_lowercase(),
        port: value("port")?.parse().ok()?,
        user: value("user")?,
        host_key_alias: set("hostkeyalias"),
        proxy_jump: set("proxyjump"),
        proxy_command: set("proxycommand"),
        jumps: Vec::new(),
        connect_timeout: set("connecttimeout")
            .and_then(|v| v.parse().ok())
            .filter(|secs| *secs > 0)
            .map(Duration::from_secs),
    })
}

/// `ProxyJump` 한 칸(`[user@]host[:port]` · `ssh://…`)의 목적지.
fn jump_target(jump: &str) -> Option<SshTarget> {
    let rest = jump.strip_prefix("ssh://").unwrap_or(jump);
    let (user, rest) = match rest.rsplit_once('@') {
        Some((user, rest)) => (Some(user.to_owned()), rest),
        None => (None, rest),
    };
    let (host, port) = match rest.strip_prefix('[') {
        Some(v6) => {
            let (host, tail) = v6.split_once(']')?;
            (host, tail.strip_prefix(':'))
        }
        None => match rest.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (rest, None),
        },
    };
    let target = SshTarget {
        host: host.to_owned(),
        user,
        port: match port {
            Some(port) => Some(port.parse().ok()?),
            None => None,
        },
    };
    target.check().is_ok().then_some(target)
}

/// 거쳐 가는 서버를 풀 때 물려주는 옵션: 설정 파일(`-F`)뿐이다. ssh 도 거쳐 가는 연결에 그것만 물려준다.
fn config_file(options: &[String]) -> Vec<String> {
    let mut i = options.iter();
    while let Some(option) = i.next() {
        if option == "-F" {
            return i
                .next()
                .map(|f| vec!["-F".into(), f.clone()])
                .unwrap_or_default();
        }
        if let Some(file) = option.strip_prefix("-F") {
            return vec!["-F".into(), file.to_owned()];
        }
    }
    Vec::new()
}

impl Ssh {
    /// 이 서버의 풀린 주소. 원격에 붙지 않는다.
    pub async fn resolve(&self) -> Result<SshAddress, SshError> {
        let mut address = self.resolve_one(&self.target, &self.options).await?;
        let options = config_file(&self.options);
        for jump in address.proxy_jump.clone().iter().flat_map(|j| j.split(',')) {
            if address.jumps.len() == MAX_JUMPS {
                return Err(SshError::Invalid("too many jump hosts".into()));
            }
            let target = jump_target(jump.trim())
                .ok_or_else(|| SshError::Invalid("cannot read the ProxyJump setting".into()))?;
            let via = self.resolve_one(&target, &options).await?;
            address.jumps.push(via.shown());
        }
        Ok(address)
    }

    async fn resolve_one(
        &self,
        target: &SshTarget,
        options: &[String],
    ) -> Result<SshAddress, SshError> {
        let mut command = tokio::process::Command::new(&self.program);
        command.args(build_argv(target, options, Remote::Config)?);
        if let Some(env) = &self.env {
            command.env_clear();
            command.envs(env.iter().map(|(k, v)| (k, v)));
        }
        command.stdin(Stdio::null()).kill_on_drop(true);
        let output = tokio::time::timeout(RESOLVE_TIMEOUT, command.output())
            .await
            .map_err(|_| SshError::TimedOut {
                seconds: RESOLVE_TIMEOUT.as_secs(),
                stderr: String::new(),
            })?
            .map_err(SshError::Spawn)?;
        if !output.status.success() {
            return Err(SshError::Connect {
                stderr: tail(&output.stderr),
            });
        }
        parse(&String::from_utf8_lossy(&output.stdout))
            .ok_or_else(|| SshError::Invalid("cannot read the output of `ssh -G`".into()))
    }

    /// `address` 로만 붙게 못박는다(머리 주석).
    pub fn pinned(mut self, address: &SshAddress) -> Self {
        let pins = address
            .pins()
            .into_iter()
            .flat_map(|pin| ["-o".to_owned(), pin]);
        self.options = pins.chain(std::mem::take(&mut self.options)).collect();
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(host: &str, port: u16) -> SshAddress {
        SshAddress {
            host: host.into(),
            port,
            user: "u".into(),
            host_key_alias: None,
            proxy_jump: None,
            proxy_command: None,
            jumps: Vec::new(),
            connect_timeout: None,
        }
    }

    #[test]
    fn the_output_of_ssh_g_is_read_and_none_means_unset() {
        let got = parse("host web\nuser dev\nhostname Web.Example.com.\nport 2200\nproxyjump none\nproxycommand nc %h %p\n").unwrap();
        assert_eq!((got.host.as_str(), got.port), ("web.example.com", 2200));
        assert_eq!(got.proxy_jump, None);
        assert_eq!(got.proxy_command.as_deref(), Some("nc %h %p"));
        assert!(parse("user dev\nport 22\n").is_none());
        for (written, read) in [
            ("connecttimeout none", None),
            ("connecttimeout 0", None),
            ("connecttimeout 90", Some(90)),
            ("", None),
        ] {
            let got = parse(&format!("user u\nhostname h\nport 22\n{written}\n")).unwrap();
            assert_eq!(
                got.connect_timeout,
                read.map(Duration::from_secs),
                "{written}"
            );
            assert!(!serde_json::to_string(&got).unwrap().contains("imeout"));
        }
    }

    #[test]
    fn the_same_host_on_another_port_is_the_same_server_except_on_this_computer() {
        assert!(at("web", 22).same_server(&at("web", 2200)));
        assert!(!at("127.0.0.1", 1).same_server(&at("127.0.0.1", 2)));
        assert!(!at("web", 22).same_server(&at("db", 22)));
    }

    #[test]
    fn jump_hosts_are_read_like_ssh_reads_them() {
        let target = |j: &str| jump_target(j).map(|t| (t.user, t.host, t.port));
        assert_eq!(target("bastion"), Some((None, "bastion".into(), None)));
        assert_eq!(
            target("ops@bastion:2200"),
            Some((Some("ops".into()), "bastion".into(), Some(2200)))
        );
        assert_eq!(
            target("ssh://ops@[fe80::1]:22"),
            Some((Some("ops".into()), "fe80::1".into(), Some(22)))
        );
        assert_eq!(target("-oProxyCommand=x"), None);
    }
}
