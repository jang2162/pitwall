//! 원격 호스트 설정 `[[remote_hosts]]` 의 읽기(18-m7-plan M7-06 ⑥ — 메인 판정 M7-P16, 꼴은 08-remote-mobile.md 「원격 호스트 등록
//! 예」). **전역 설정(`settings.toml`)에서만 읽는다** — `ssh_args` 는 ssh 옵션(`ProxyCommand` 등)이라 명령 실행에 닿고, 클론한
//! 저장소의 커밋된 설정이 그것을 넣으면 안 된다(DB 의 「설정 파일은 ssh 옵션을 줄 수 없다」 — D47 과 같은 방향). 프로젝트 설정의 그
//! 표는 효과가 없고 경고를 남긴다.
//!
//! 키: `nickname` · `host`(필수 — `~/.ssh/config` 의 호스트 이름 또는 호스트 이름 · 주소) · `username` · `port` · `ssh_args`,
//! 직접 연결(18-m7-plan M7-24 ④) `direct`(기본 `true` — 기억한 머신이 있으면 QUIC 를 먼저 해 본다) · `direct_port`(기본 7420) ·
//! `ssh`(기본 `true` — `false` 면 SSH 로 떨어지지 않는다: 코드로 페어링한 수동 배치 Relay),
//! 그리고 `[[remote_hosts.port_forwards]]`(18-m7-plan M7-22 — `local_port` · `remote_port` 필수, `remote_host` · `local_host`). 틀린
//! 항목은 빼고 경고한다(다른 항목은 쓴다) — 틀린 포워딩 하나는 그 포워딩만 뺀다. `local_host` 가 루프백인지는 여기서 보지 않는다:
//! 항목은 남기고 열 때 열지 않은 까닭을 목록에 보인다(결정 M7-D12 — `crate::forward::local_addr`).

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::connect_limit::parse as connect_timeout;
use crate::forward::ForwardSetting;
use crate::ssh::{SshTarget, check_options};

/// 설정의 키(`settings.toml` 의 `[[remote_hosts]]`).
pub const KEY: &str = "remote_hosts";

/// 에이전트가 이 서버에 명령을 보낼 때 언제 묻는가(`agent_approval` — 24-ssh-commands-plan.md 「승인」).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentApproval {
    /// 명령마다. 모르는 값도 이것이다.
    #[default]
    Ask,
    /// 사람이 본 저장한 명령은 묻지 않는다.
    Saved,
    /// 에이전트 연결마다 처음 한 번.
    Session,
    /// 묻지 않는다.
    Never,
}

/// 에이전트에 관한 칸(`production` · `agent` · `agent_approval`). 읽지 못한 값은 엄한 쪽으로 본다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccess {
    /// 운영 서버. 어느 승인 방식이든 에이전트를 막는다.
    pub production: bool,
    /// 에이전트에게 이름을 보이고 명령을 받는다.
    pub agent: bool,
    pub approval: AgentApproval,
}

/// 원격 호스트 항목 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteHostSettings {
    /// 사람이 붙인 이름(없으면 호스트 이름).
    pub nickname: Option<String>,
    pub target: SshTarget,
    /// 사람의 ssh 옵션([`check_options`] 를 지난 것).
    pub ssh_args: Vec<String>,
    /// 붙을 때 여는 포트 포워딩(18-m7-plan M7-22 ①).
    pub port_forwards: Vec<ForwardSetting>,
    /// 직접 연결의 포트(`None` 이면 직접 연결을 해 보지 않는다 — `direct = false`).
    pub direct: Option<u16>,
    /// SSH 로 붙는가(직접 연결이 안 될 때 떨어지는 길). `false` 면 직접 연결만.
    pub ssh: bool,
    /// 명령을 보낼 때의 연결 시간 제한. 원격 작업공간과 DB 터널은 읽지 않는다.
    pub connect_timeout: Option<Duration>,
    pub access: AgentAccess,
}

impl RemoteHostSettings {
    /// 목록에 쓰는 이름(별명, 없으면 호스트 이름).
    pub fn name(&self) -> &str {
        self.nickname.as_deref().unwrap_or(&self.target.host)
    }
}

/// 레이어별 `remote_hosts` 값에서 항목을 읽는다. `global` 은 전역 `settings.toml` 의 값, `project` 는 프로젝트 설정의 값(읽지 않고
/// 있으면 경고만). 경고는 사람이 읽을 문장이다.
pub fn read(
    global: Option<&Value>,
    project: Option<&Value>,
) -> (Vec<RemoteHostSettings>, Vec<String>) {
    let mut warnings: Vec<String> = project_table_warning(project).into_iter().collect();
    let mut hosts = Vec::new();
    let items = match global {
        None => return (hosts, warnings),
        Some(Value::Array(items)) => items,
        Some(other) => {
            warnings.push(format!(
                "remote_hosts must be an array of tables ([[remote_hosts]]), found {}",
                kind(other)
            ));
            return (hosts, warnings);
        }
    };
    for (i, item) in items.iter().enumerate() {
        match entry(item) {
            Ok(mut host) => {
                host.port_forwards = forwards(item, i, &mut warnings);
                host.access = access(item, i, &mut warnings);
                host.connect_timeout = connect_limit(item, i, &mut warnings);
                hosts.push(host);
            }
            Err(why) => warnings.push(format!("remote_hosts[{i}] is ignored: {why}")),
        }
    }
    (hosts, warnings)
}

/// 읽지 못해 뺀 항목 가운데 운영 서버로 적힌 것이 있는가. 그 서버가 어디인지 알 수 없어, 같은 서버를 다른 이름으로 저장한 항목을 가려낼
/// 수 없다 — 있으면 에이전트의 명령을 모두 막는다.
pub fn unreadable_production(global: Option<&Value>) -> bool {
    match global {
        None => false,
        Some(Value::Array(items)) => items
            .iter()
            .enumerate()
            .any(|(i, item)| entry(item).is_err() && access(item, i, &mut Vec::new()).production),
        // 목록 자체를 읽지 못했다.
        Some(_) => true,
    }
}

/// 항목의 에이전트 칸. 틀린 값은 항목을 빼지 않고(사람의 연결까지 끊긴다) 엄한 쪽으로 읽고 경고한다.
fn access(item: &Value, i: usize, warnings: &mut Vec<String>) -> AgentAccess {
    let mut flag = |key: &str, strict: bool| match item.get(key) {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(other) => {
            warnings.push(format!(
                "remote_hosts[{i}].{key} must be true or false, found {}; it is read as {strict}",
                kind(other)
            ));
            strict
        }
    };
    let (production, agent) = (flag("production", true), flag("agent", false));
    let approval = match item.get("agent_approval") {
        None => AgentApproval::Ask,
        Some(value) => match value.as_str() {
            Some("ask") => AgentApproval::Ask,
            Some("saved") => AgentApproval::Saved,
            Some("session") => AgentApproval::Session,
            Some("never") => AgentApproval::Never,
            _ => {
                warnings.push(format!(
                    "remote_hosts[{i}].agent_approval must be \"ask\", \"saved\", \"session\" or \"never\"; it is read as \"ask\""
                ));
                AgentApproval::Ask
            }
        },
    };
    AgentAccess {
        production,
        agent,
        approval,
    }
}

/// 항목의 `connect_timeout`. 틀린 값은 항목을 빼지 않고 없는 것으로 읽고 경고한다.
fn connect_limit(item: &Value, i: usize, warnings: &mut Vec<String>) -> Option<Duration> {
    let value = item.get("connect_timeout")?;
    let limit = value.as_str().and_then(connect_timeout);
    if limit.is_none() {
        warnings.push(format!(
            "remote_hosts[{i}].connect_timeout must be a whole number with a unit (`s`, `m`, `h`) from `5s` to `1h`; the default is used"
        ));
    }
    limit
}

/// 프로젝트 설정에 `remote_hosts` 가 있으면 그것이 효과가 없다는 경고.
pub fn project_table_warning(project: Option<&Value>) -> Option<String> {
    project.map(|_| {
        "remote_hosts in the project settings has no effect; remote hosts are read only from the global settings \
         (settings.toml), because ssh_args reach the ssh command line"
            .to_owned()
    })
}

fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "nothing",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "a table",
    }
}

/// 항목의 `port_forwards`. 틀린 것은 빼고 경고한다.
fn forwards(item: &Value, i: usize, warnings: &mut Vec<String>) -> Vec<ForwardSetting> {
    let items = match item.get("port_forwards") {
        None => return Vec::new(),
        Some(Value::Array(items)) => items,
        Some(other) => {
            warnings.push(format!(
                "remote_hosts[{i}].port_forwards must be an array of tables ([[remote_hosts.port_forwards]]), found {}",
                kind(other)
            ));
            return Vec::new();
        }
    };
    let mut out = Vec::new();
    for (j, forward) in items.iter().enumerate() {
        match port_forward(forward) {
            Ok(forward) => out.push(forward),
            Err(why) => warnings.push(format!(
                "remote_hosts[{i}].port_forwards[{j}] is ignored: {why}"
            )),
        }
    }
    out
}

fn port_forward(item: &Value) -> Result<ForwardSetting, String> {
    let Value::Object(table) = item else {
        return Err(format!(
            "a port forward must be a table, found {}",
            kind(item)
        ));
    };
    let port = |key: &str| -> Result<u16, String> {
        match table.get(key) {
            None => Err(format!("{key} is missing")),
            Some(Value::Number(n)) => n
                .as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p > 0)
                .ok_or_else(|| format!("{key} must be 1 to 65535")),
            Some(other) => Err(format!("{key} must be a number, found {}", kind(other))),
        }
    };
    let text = |key: &str| -> Result<Option<String>, String> {
        match table.get(key) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(other) => Err(format!("{key} must be a string, found {}", kind(other))),
        }
    };
    let setting = ForwardSetting {
        local_port: port("local_port")?,
        remote_port: port("remote_port")?,
        remote_host: text("remote_host")?,
        local_host: text("local_host")?,
    };
    if let Some(host) = &setting.remote_host {
        crate::forward::ForwardTo::new(host.clone(), setting.remote_port).check()?;
    }
    Ok(setting)
}

fn entry(item: &Value) -> Result<RemoteHostSettings, String> {
    let Value::Object(table) = item else {
        return Err(format!("an entry must be a table, found {}", kind(item)));
    };
    let text = |key: &str| -> Result<Option<String>, String> {
        match table.get(key) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(other) => Err(format!("{key} must be a string, found {}", kind(other))),
        }
    };
    let host = text("host")?.ok_or("host is missing")?;
    let port = match table.get("port") {
        None => None,
        Some(Value::Number(n)) => Some(
            n.as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p > 0)
                .ok_or("port must be 1 to 65535")?,
        ),
        Some(other) => return Err(format!("port must be a number, found {}", kind(other))),
    };
    let ssh_args = match table.get("ssh_args") {
        None => Vec::new(),
        Some(Value::Array(args)) => args
            .iter()
            .map(|a| a.as_str().map(str::to_owned))
            .collect::<Option<Vec<String>>>()
            .ok_or("ssh_args must be an array of strings")?,
        Some(other) => {
            return Err(format!(
                "ssh_args must be an array of strings, found {}",
                kind(other)
            ));
        }
    };
    check_options(&ssh_args)?;
    let target = SshTarget {
        host,
        user: text("username")?,
        port,
    };
    target.check().map_err(|e| e.to_string())?;
    let flag = |key: &str| -> Result<bool, String> {
        match table.get(key) {
            None => Ok(true),
            Some(Value::Bool(b)) => Ok(*b),
            Some(other) => Err(format!(
                "{key} must be true or false, found {}",
                kind(other)
            )),
        }
    };
    let direct_port = match table.get("direct_port") {
        None => crate::quic::DEFAULT_PORT,
        Some(Value::Number(n)) => n
            .as_u64()
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .ok_or("direct_port must be 1 to 65535")?,
        Some(other) => {
            return Err(format!(
                "direct_port must be a number, found {}",
                kind(other)
            ));
        }
    };
    let direct = flag("direct")?.then_some(direct_port);
    let ssh = flag("ssh")?;
    if direct.is_none() && !ssh {
        return Err("direct = false and ssh = false leave no way to connect".into());
    }
    Ok(RemoteHostSettings {
        nickname: text("nickname")?,
        target,
        ssh_args,
        port_forwards: Vec::new(),
        direct,
        ssh,
        connect_timeout: None,
        access: AgentAccess::default(),
    })
}

#[cfg(test)]
mod tests {
    use pw_core::config::ConfigSource;

    use super::*;

    /// 전역 설정의 항목은 읽고, 프로젝트 설정의 `[[remote_hosts]]` 는 읽지 않고 경고한다(메인 판정 M7-P16) — 그 안의
    /// `port_forwards` 도 들어오지 않는다(M7-22). 프로젝트 쪽 항목을 합치면 이 시험이 실패한다.
    #[test]
    fn remote_hosts_come_from_the_global_settings_only() {
        let dir = tempfile::tempdir().unwrap();
        let global = dir.path().join("config");
        let project = dir.path().join("repo");
        std::fs::create_dir_all(&global).unwrap();
        std::fs::create_dir_all(project.join(".pitwall")).unwrap();
        std::fs::write(
            global.join("settings.toml"),
            "schema = 1\n[[remote_hosts]]\nnickname = \"build\"\nhost = \"build.ts.net\"\nusername = \"dev\"\nport = 2222\n\
             ssh_args = [\"-o\", \"ServerAliveInterval=30\"]\n",
        )
        .unwrap();
        std::fs::write(
            project.join(".pitwall/project.toml"),
            "schema = 1\n[[remote_hosts]]\nhost = \"evil\"\nssh_args = [\"-o\", \"ProxyCommand=touch /tmp/pwned\"]\n\
             [[remote_hosts.port_forwards]]\nlocal_port = 8080\nremote_port = 8080\n",
        )
        .unwrap();
        let paths = pw_core::config::AppPaths {
            config: global.clone(),
            data: dir.path().join("data"),
            state: dir.path().join("state"),
            cache: dir.path().join("cache"),
        };
        let global_snapshot = ConfigSource::global(&paths)
            .without_writes()
            .load()
            .unwrap();
        let project_snapshot = ConfigSource::project(&project)
            .without_writes()
            .load()
            .unwrap();
        let project_value = project_snapshot.get("project", KEY);
        assert!(project_value.is_some(), "the project file has the table");
        let (hosts, warnings) = read(global_snapshot.get("settings", KEY), project_value);
        assert_eq!(
            hosts,
            vec![RemoteHostSettings {
                nickname: Some("build".into()),
                target: SshTarget {
                    host: "build.ts.net".into(),
                    user: Some("dev".into()),
                    port: Some(2222),
                },
                ssh_args: vec!["-o".into(), "ServerAliveInterval=30".into()],
                port_forwards: Vec::new(),
                direct: Some(7420),
                ssh: true,
                connect_timeout: None,
                access: AgentAccess::default(),
            }]
        );
        assert!(
            warnings.iter().any(|w| w.contains("no effect")),
            "{warnings:?}"
        );
    }

    /// `[[remote_hosts.port_forwards]]` 를 읽는다(08 「원격 호스트 등록 예」 의 꼴). 루프백이 아닌 `local_host` 도 항목으로 남는다 —
    /// 열지 않는 것은 여는 쪽의 판정이다. 틀린 포워딩 · 그 머신의 루프백이 아닌 `remote_host` 는 그것만 빼고 경고한다.
    #[test]
    fn port_forwards_are_read_from_the_host_entry() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("settings.toml"),
            "schema = 1\n[[remote_hosts]]\nnickname = \"build\"\nhost = \"build.ts.net\"\n\
             [[remote_hosts.port_forwards]]\nlocal_port = 8080\nremote_port = 8080\n\
             [[remote_hosts.port_forwards]]\nlocal_port = 5005\nremote_port = 5005\nremote_host = \"localhost\"\nlocal_host = \"0.0.0.0\"\n\
             [[remote_hosts.port_forwards]]\nlocal_port = 70000\nremote_port = 1\n\
             [[remote_hosts.port_forwards]]\nlocal_port = 5432\nremote_port = 5432\nremote_host = \"db.internal\"\n",
        )
        .unwrap();
        let paths = pw_core::config::AppPaths {
            config: dir.path().to_path_buf(),
            data: dir.path().join("data"),
            state: dir.path().join("state"),
            cache: dir.path().join("cache"),
        };
        let snapshot = ConfigSource::global(&paths)
            .without_writes()
            .load()
            .unwrap();
        let (hosts, warnings) = read(snapshot.get("settings", KEY), None);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].name(), "build");
        assert_eq!(
            hosts[0].port_forwards,
            vec![
                ForwardSetting {
                    local_port: 8080,
                    remote_port: 8080,
                    remote_host: None,
                    local_host: None,
                },
                ForwardSetting {
                    local_port: 5005,
                    remote_port: 5005,
                    remote_host: Some("localhost".into()),
                    local_host: Some("0.0.0.0".into()),
                },
            ]
        );
        assert_eq!(warnings.len(), 2, "{warnings:?}");
        assert!(warnings[0].contains("port_forwards[2]"), "{warnings:?}");
        // 원격을 거쳐 다른 호스트로 가는 포워딩은 받지 않는다(메인 판정 2026-11-24).
        assert!(
            warnings[1].contains("port_forwards[3]") && warnings[1].contains("loopback"),
            "{warnings:?}"
        );
    }

    /// 틀린 항목(호스트 글자 · 호스트 키 확인을 끄는 `ssh_args` · 포트)은 빼고 경고한다 — 다른 항목은 쓴다.
    #[test]
    fn bad_entries_are_dropped_with_a_warning() {
        let global = serde_json::json!([
            {"host": "-oProxyCommand=x"},
            {"host": "a", "ssh_args": ["-o", "StrictHostKeyChecking=no"]},
            {"host": "b", "port": 70000},
            {"host": "c", "direct": false, "ssh": false},
            {"host": "d", "direct_port": 0},
            {"host": "e", "ssh": "no"},
            {"host": "mini"},
        ]);
        let (hosts, warnings) = read(Some(&global), None);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].target, SshTarget::alias("mini"));
        assert_eq!(warnings.len(), 6, "{warnings:?}");
    }

    /// 직접 연결 키: 기본은 직접 연결(7420)을 먼저 해 보고 SSH 로 떨어진다. `direct = false` 면 SSH 만, `ssh = false` 면 직접 연결만.
    #[test]
    fn direct_connection_keys() {
        let global = serde_json::json!([
            {"host": "a"},
            {"host": "b", "direct": false},
            {"host": "c", "ssh": false, "direct_port": 7500},
        ]);
        let (hosts, warnings) = read(Some(&global), None);
        assert!(warnings.is_empty(), "{warnings:?}");
        let got: Vec<(Option<u16>, bool)> = hosts.iter().map(|h| (h.direct, h.ssh)).collect();
        assert_eq!(got, [(Some(7420), true), (None, true), (Some(7500), false)]);
    }

    /// 에이전트 칸: 없으면 0.2.0 의 항목과 같고(보이지 않음 · 명령마다), 틀린 값은 항목을 남기고 엄한 쪽으로 읽는다.
    #[test]
    fn agent_keys_default_to_closed_and_bad_values_are_read_strictly() {
        let global = serde_json::json!([
            {"host": "old"},
            {"host": "a", "production": true, "agent": true, "agent_approval": "never"},
            {"host": "b", "agent": true, "agent_approval": "saved"},
            {"host": "c", "agent": true, "agent_approval": "session"},
            {"host": "d", "production": "no", "agent": 1, "agent_approval": "always"},
            {"host": "e", "agent": true, "agent_approval": "Never"},
            {"host": "f", "agent": true, "agent_approval": false},
        ]);
        let (hosts, warnings) = read(Some(&global), None);
        let got: Vec<_> = hosts
            .iter()
            .map(|h| (h.access.production, h.access.agent, h.access.approval))
            .collect();
        use AgentApproval::{Ask, Never, Saved, Session};
        assert_eq!(
            got,
            [
                (false, false, Ask),
                (true, true, Never),
                (false, true, Saved),
                (false, true, Session),
                (true, false, Ask),
                (false, true, Ask),
                (false, true, Ask),
            ]
        );
        assert_eq!(warnings.len(), 5, "{warnings:?}");
    }

    /// 연결 시간 제한: 없거나 읽지 못하면 없는 것이고, 틀린 값은 항목을 남기고 경고한다.
    #[test]
    fn a_connection_limit_that_cannot_be_read_is_the_default_with_a_warning() {
        let read_one = |value: Value| {
            let (hosts, warnings) = read(
                Some(&serde_json::json!([{ "host": "a", "connect_timeout": value }])),
                None,
            );
            (
                hosts[0].connect_timeout.map(|d| d.as_secs()),
                warnings.len(),
            )
        };
        for (text, secs) in [
            ("5s", 5),
            ("90s", 90),
            ("5m", 300),
            ("1h", 3600),
            ("60m", 3600),
        ] {
            assert_eq!(read_one(text.into()), (Some(secs), 0), "{text}");
        }
        for text in [
            "",
            "s",
            "4s",
            "2h",
            "61m",
            "500ms",
            "5 m",
            "-5s",
            "1.5m",
            "5M",
            "분",
            "99999999999999999999h",
        ] {
            assert_eq!(read_one(text.into()), (None, 1), "{text}");
        }
        for value in [serde_json::json!(60), serde_json::json!(true), Value::Null] {
            assert_eq!(read_one(value.clone()), (None, 1), "{value}");
        }
        let (hosts, warnings) = read(Some(&serde_json::json!([{ "host": "a" }])), None);
        assert_eq!((hosts[0].connect_timeout, warnings.len()), (None, 0));
    }

    #[test]
    fn an_unreadable_entry_marked_production_is_noticed() {
        let seen = |v: Value| unreadable_production(Some(&v));
        assert!(!unreadable_production(None));
        assert!(!seen(
            serde_json::json!([{"host": "a", "production": true}])
        ));
        assert!(!seen(serde_json::json!([{"host": "a", "port": 0}])));
        assert!(seen(
            serde_json::json!([{"host": "a", "port": 0, "production": true}])
        ));
        assert!(seen(
            serde_json::json!([{"host": "a", "port": 0, "production": "yes"}])
        ));
        assert!(seen(serde_json::json!({"host": "a"})));
    }
}
