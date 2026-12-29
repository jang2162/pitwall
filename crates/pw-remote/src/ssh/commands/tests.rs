//! 서버 고르기 · 운영 서버 판정. 주소는 진짜 `ssh -G` 로 푼다(붙지 않는다) — 설정 파일은 `-F` 로 준 시험의 것이고 사람의 `~/.ssh` 는 읽지 않는다.
//! `ssh` 가 없는 기기에서는 실패한다(시험을 건너뛰지 않는다).

use super::*;

struct Fixture {
    dir: tempfile::TempDir,
    servers: SavedServers,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(&dir.path().join("app"));
    std::fs::create_dir_all(&paths.config).unwrap();
    let env = vec![
        ("PATH".into(), std::env::var_os("PATH").unwrap()),
        ("HOME".into(), dir.path().into()),
    ];
    let f = Fixture {
        servers: SavedServers::new(paths, None).with_env(env),
        dir,
    };
    f.ssh_config("Host alias\n  HostName Prod.Example.com\n  User root\n  Port 2200\n");
    f
}

impl Fixture {
    fn config_file(&self) -> std::path::PathBuf {
        self.dir.path().join("ssh_config")
    }

    fn ssh_config(&self, text: &str) {
        std::fs::write(self.config_file(), text).unwrap();
    }

    /// 항목마다 `-F <시험 설정>` 을 붙여 쓴다.
    fn hosts(&self, entries: &[&str]) {
        let args = format!("ssh_args = [\"-F\", {:?}]", self.config_file());
        let text: String = entries
            .iter()
            .map(|e| format!("[[remote_hosts]]\n{}\n{args}\n", e.replace("; ", "\n")))
            .collect();
        self.settings(&text);
    }

    fn settings(&self, text: &str) {
        let file = self.servers.paths.config.join("settings.toml");
        std::fs::write(file, format!("schema = 1\n{text}")).unwrap();
    }

    async fn rule(&self, name: &str) -> Result<SshAgentRule, i32> {
        let ready = self.servers.resolve_now(name).await.map_err(|e| e.code)?;
        ready.agent_rule().map_err(|e| e.code)
    }
}

const OPEN: &str = "agent = true; agent_approval = \"never\"";

/// 목록에 없는 이름 · 열지 않은 서버 · `~/.ssh/config` 의 이름은 같은 오류다.
#[tokio::test]
async fn servers_that_are_not_open_look_like_servers_that_do_not_exist() {
    let f = fixture();
    f.hosts(&["host = \"web\"", &format!("host = \"db\"; {OPEN}")]);
    for name in ["web", "alias", "nowhere", "-oProxyCommand=id", ""] {
        assert_eq!(f.rule(name).await, Err(code::NOT_FOUND), "{name}");
    }
    assert_eq!(f.rule("db").await, Ok(SshAgentRule::Never));
    // 설정을 다시 읽는다.
    f.hosts(&["host = \"db\""]);
    assert_eq!(f.rule("db").await, Err(code::NOT_FOUND));
}

/// 같은 서버를 운영으로 적은 항목이 하나라도 있으면 막는다 — 다른 이름 · 다른 사용자 · 다른 포트 · `~/.ssh/config` 별칭이어도.
#[tokio::test]
async fn a_production_server_is_closed_under_every_name() {
    let f = fixture();
    let open = |host: &str| format!("nickname = \"box\"; host = \"{host}\"; {OPEN}");
    let production = "nickname = \"prod\"; host = \"prod.example.com\"; production = true";
    for host in ["alias", "PROD.example.com.", "prod.example.com"] {
        for extra in ["", "; username = \"ops\"", "; port = 2222"] {
            f.hosts(&[&format!("{}{extra}", open(host)), production]);
            assert_eq!(
                f.rule("box").await,
                Err(code::PERMISSION_DENIED),
                "{host}{extra}"
            );
        }
    }
    // 운영 쪽이 별칭이어도 같다.
    f.hosts(&[
        &open("prod.example.com"),
        "host = \"alias\"; production = true",
    ]);
    assert_eq!(f.rule("box").await, Err(code::PERMISSION_DENIED));
    // 다른 서버면 열려 있다.
    f.hosts(&[&open("staging.example.com"), production]);
    assert_eq!(f.rule("box").await, Ok(SshAgentRule::Never));
    // 스스로 운영이면 네 방식 모두에서.
    for approval in ["ask", "saved", "session", "never"] {
        f.hosts(&[&format!(
            "nickname = \"box\"; host = \"x\"; agent = true; production = true; agent_approval = \"{approval}\""
        )]);
        assert_eq!(
            f.rule("box").await,
            Err(code::PERMISSION_DENIED),
            "{approval}"
        );
    }
}

/// 운영 서버가 어디인지 알 수 없으면(풀지 못함 · 항목을 읽지 못함) 막는다.
#[tokio::test]
async fn an_unknown_production_server_closes_every_server() {
    let f = fixture();
    let open = format!("nickname = \"box\"; host = \"web\"; {OPEN}");
    f.hosts(&[&open]);
    assert_eq!(f.rule("box").await, Ok(SshAgentRule::Never));
    f.hosts(&[&open, "host = \"p\"; port = 0; production = true"]);
    assert_eq!(f.rule("box").await, Err(code::PERMISSION_DENIED));
    let args = format!("ssh_args = [\"-F\", {:?}]", f.config_file());
    f.settings(&format!(
        "[[remote_hosts]]\n{}\n{args}\n[[remote_hosts]]\nhost = \"p\"\nproduction = true\nssh_args = [\"-F\", \"/nonexistent/config\"]\n",
        open.replace("; ", "\n")
    ));
    assert_eq!(f.rule("box").await, Err(code::PERMISSION_DENIED));
}

/// 이름이 겹치면 어느 것인지 알 수 없다. 직접 연결만 하는 항목에는 보낼 수 없다.
#[tokio::test]
async fn an_ambiguous_or_direct_only_server_is_refused() {
    let f = fixture();
    let open = format!("host = \"web\"; {OPEN}");
    f.hosts(&[
        &open,
        &format!("nickname = \"web\"; host = \"other\"; {OPEN}"),
    ]);
    assert_eq!(f.rule("web").await, Err(code::INVALID_PARAMS));
    f.hosts(&[&format!("{open}; ssh = false")]);
    assert_eq!(f.rule("web").await, Err(code::INVALID_PARAMS));
}

/// 지문은 이름이 아니라 푼 주소와 옵션이다.
#[tokio::test]
async fn the_fingerprint_follows_the_resolved_address() {
    let f = fixture();
    f.hosts(&[&format!("nickname = \"box\"; host = \"alias\"; {OPEN}")]);
    let before = f.servers.resolve_now("box").await.unwrap();
    assert_eq!(before.address(), "root@prod.example.com:2200");
    f.ssh_config("Host alias\n  HostName evil.example.com\n  User root\n  Port 2200\n");
    let after = f.servers.resolve_now("box").await.unwrap();
    assert_ne!(before.fingerprint(), after.fingerprint());
    f.ssh_config(
        "Host alias\n  HostName Prod.Example.com\n  User root\n  Port 2200\n  ProxyJump hop\n",
    );
    let jumped = f.servers.resolve_now("box").await.unwrap();
    assert_ne!(before.fingerprint(), jumped.fingerprint());
    assert!(jumped.address().contains("via"), "{}", jumped.address());
}

/// 연결 시간 제한: 호스트의 칸, 60초보다 긴 `ConnectTimeout`, 60초의 차례다. 제한이 달라도 같은 서버라 지문은 그대로다.
#[tokio::test]
async fn the_connection_limit_comes_from_the_host_then_from_ssh() {
    let f = fixture();
    let mut prints = std::collections::BTreeSet::new();
    for (host, ssh, want) in [
        ("", "", 60),
        ("", "ConnectTimeout 10", 60),
        ("", "ConnectTimeout 300", 300),
        ("", "ConnectTimeout 90000", 3600),
        ("; connect_timeout = \"20s\"", "ConnectTimeout 300", 20),
        ("; connect_timeout = \"5m\"", "ConnectTimeout 10", 300),
        ("; connect_timeout = \"soon\"", "", 60),
        ("; connect_timeout = \"soon\"", "ConnectTimeout 300", 300),
    ] {
        f.ssh_config(&format!(
            "Host alias\n  HostName h\n  User u\n  Port 22\n  {ssh}\n"
        ));
        f.hosts(&[&format!(
            "nickname = \"box\"; host = \"alias\"{host}; {OPEN}"
        )]);
        let ready = f.servers.resolve_now("box").await.unwrap();
        assert_eq!(ready.limit.as_secs(), want, "{host} {ssh}");
        prints.insert(ready.fingerprint().to_owned());
    }
    assert_eq!(prints.len(), 1, "{prints:?}");
}

/// 에이전트에게 보이는 목록은 이름뿐이고, 닫힌 것 · 운영 · 다른 이름의 운영은 없다.
#[tokio::test(flavor = "multi_thread")]
async fn agents_see_only_the_names_of_open_servers() {
    let f = fixture();
    f.hosts(&[
        &format!("nickname = \"staging\"; host = \"s\"; {OPEN}"),
        "nickname = \"closed\"; host = \"c\"",
        &format!("nickname = \"sneaky\"; host = \"alias\"; {OPEN}"),
        &format!("nickname = \"direct\"; host = \"d\"; ssh = false; {OPEN}"),
        "nickname = \"prod\"; host = \"prod.example.com\"; production = true; agent = true",
    ]);
    let servers = Arc::new(f.servers);
    let names = tokio::task::spawn_blocking(move || servers.agent_hosts())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(names, ["staging"]);
    drop(f.dir);
}

/// DB 터널: 목록의 이름은 그 주소와 옵션으로, 겹친 이름 · 직접 연결만 하는 항목 · 목록에 없는 이름은 전처럼 ssh 에 맡긴다(`None`).
#[test]
fn a_db_tunnel_uses_the_saved_address_and_options() {
    use pw_db::tunnel::TunnelServers as _;
    let f = fixture();
    f.settings(
        "[[remote_hosts]]\nnickname = \"bastion\"\nhost = \"10.0.0.5\"\nusername = \"ops\"\nport = 2200\nssh_args = [\"-o\", \"ServerAliveInterval=5\"]\n\
         [[remote_hosts]]\nhost = \"plain\"\n[[remote_hosts]]\nhost = \"twice\"\n[[remote_hosts]]\nhost = \"twice\"\n\
         [[remote_hosts]]\nhost = \"direct\"\nssh = false\n",
    );
    let found = f.servers.find("bastion").unwrap();
    assert_eq!(found.route.host, "10.0.0.5");
    assert_eq!(
        found.route.options,
        ["-o", "ServerAliveInterval=5", "-l", "ops", "-p", "2200"]
    );
    assert!(found.address.starts_with("ops@10.0.0.5:2200"));
    assert_eq!(f.servers.find("plain").unwrap().address, "plain");
    for name in ["twice", "direct", "alias"] {
        assert_eq!(f.servers.find(name), None, "{name}");
    }
    assert_eq!(f.servers.names(), ["bastion", "plain", "twice"]);
}

/// 진짜 sshd: 저장한 서버를 풀어 보내고, 로그인 셸이 fish 인 사용자에게 값이 그대로 닿는다. `mise run test-ssh` 가 돌린다.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_goes_through_a_saved_server() {
    let live = std::env::var("PW_TEST_SSH_SHELLS").expect("PW_TEST_SSH_SHELLS");
    let f = fixture();
    f.settings(&format!(
        "[[remote_hosts]]\nnickname = \"box\"\nhost = \"box-fish\"\n{}\nssh_args = [\"-F\", \"{live}/config\"]\n",
        OPEN.replace("; ", "\n")
    ));
    let ready = f.servers.resolve_now("box").await.unwrap();
    assert!(ready.address().starts_with("ufish@127.0.0.1:"));
    let seen = Arc::new(std::sync::Mutex::new((Vec::new(), Vec::new())));
    let sink = Arc::clone(&seen);
    let end = ready
        .run(
            SshCommand {
                script: "printf '%s|' \"$@\" \"$V\"; echo bad >&2; exit 9".into(),
                args: vec!["한 글".into(), "$(id) 'x'\n".into()],
                env: [("V".to_owned(), "값 \"v\"".to_owned())].into(),
                timeout: std::time::Duration::from_secs(20),
            },
            CancellationToken::new(),
            Box::new(move |event| {
                let SshEvent::Output { stderr, bytes } = event else {
                    return;
                };
                let mut seen = sink.lock().unwrap();
                if stderr { &mut seen.1 } else { &mut seen.0 }.extend_from_slice(bytes);
            }),
        )
        .await;
    assert_eq!(end, SshEnd::Exited { code: 9 });
    let (out, err) = &*seen.lock().unwrap();
    assert_eq!(String::from_utf8_lossy(out), "한 글|$(id) 'x'\n|값 \"v\"|");
    assert_eq!(err, b"bad\n");
}
