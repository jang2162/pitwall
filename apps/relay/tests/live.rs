//! `relay-live`(18-m7-plan M7-05 ③): 실제 `ssh` 로 Linux 컨테이너(sshd)에 Relay 를 올리고 `proxy` 로 붙어 링크 · RPC 를 돈다.
//! `scripts/relay-live.mjs` 가 컨테이너를 띄우고 이 시험만 돌린 뒤 실행 개수를 하한(scripts/relay-live.toml)과 견준다 — CI 의
//! `relay-live` 잡. **이 기기(개발자 맥)의 sshd 는 쓰지 않는다.**
//!
//! 환경(스크립트가 넘긴다):
//! - `PW_TEST_RELAY_SSH_URL` — `ssh://<사용자>@<호스트>:<포트>`. 없으면 이 파일의 시험이 목록에 없다(build.rs).
//! - `PW_TEST_RELAY_SSH_DIR` — 클라이언트 키(`client`)와 호스트 키를 박은 `known_hosts`. 호스트 키 확인을 끄지 않는다.
//! - `PW_TEST_RELAY_BIN` — 원격에 올릴 Relay 바이너리(원격 OS · 아키텍처의 것 — CI 는 x86_64 musl, `scripts/relay-build.mjs`).
//! - `PW_TEST_RELAY_CONTAINER` — 컨테이너 이름(끊김 시나리오가 `docker pause` 한다).
//!
//! 시나리오 대부분은 원격 `~/t-<이름>/` 에 따로 `PITWALL_*_DIR` 을 두고 손 절차로 올린다(임시 이름 → 원격 해시 → 0700 · rename,
//! 페어링 표 파일을 SSH 로). **설치기 시나리오**(`live_relay_the_installer_installs_pairs_and_reconnects` — M7-06)는 실제 설치기
//! (`pw_link::install`)로 컨테이너 사용자의 기본 `$DATA/relay/` 에 올리고 `pair --from-ssh` 로 페어링한다.
//!
//! 시나리오: 설치 · RPC 왕복, 다시 붙기(같은 데몬 — SSH 세션이 끝나도 데몬이 남는다), 끊김(컨테이너를 얼려 링크가 조용해짐 → 링크가
//! 끊겼다고 보고, 풀면 다시 붙어 같은 데몬), 페어링 안 된 기기 거절, 커밋 보내기(이 기기의 Relay 데몬 → 원격 체크아웃, M7-16 RPC).
//! 포트 포워딩(M7-22): 컨테이너 루프백의 http 서버를 이 기기 루프백 소켓으로 받는다.
//! 판 바꾸기(M7-07): 한 바이너리로 판 둘을 만든다 — 개발 채널 빌드는 `PITWALL_RELAY_DEV_VERSION` 을 판으로 쓴다(`pw_relay::version`).

#![cfg(all(unix, pw_live_relay))]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pw_core::{Connection, Host};
use pw_link::{
    DesktopIdentity, DeviceKey, Expect, LinkLimits, LinkState, LinkStream, Pairing, RemoteHost,
    Transport,
};
use pw_rpc::{Caller, ConnectionScope, Role};
use serde_json::{Value, json};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn env(name: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| panic!("{name} is not set (scripts/relay-live.mjs sets it)"))
}

/// SSH 대상. 키 · known_hosts 는 스크립트가 만든 것만 쓴다(`-F /dev/null` — 사람의 `~/.ssh/config` 를 읽지 않는다).
#[derive(Clone)]
struct Remote {
    user_host: String,
    port: String,
    dir: PathBuf,
}

impl Remote {
    fn from_env() -> Self {
        let url = env("PW_TEST_RELAY_SSH_URL");
        let rest = url.strip_prefix("ssh://").expect("ssh:// url");
        let (user_host, port) = rest.rsplit_once(':').expect("ssh://user@host:port");
        Self {
            user_host: user_host.to_owned(),
            port: port.to_owned(),
            dir: PathBuf::from(env("PW_TEST_RELAY_SSH_DIR")),
        }
    }

    /// 원격 명령 하나(`sh -c` 로 푼다 — 고정 글만 넘긴다).
    fn command(&self, remote: &str) -> Command {
        let mut command = Command::new("ssh");
        command.args(self.args()).arg(remote);
        command
    }

    fn args(&self) -> Vec<String> {
        let mut args = self.options();
        args.push(self.user_host.clone());
        args
    }

    /// 대상 없이 옵션만(`GIT_SSH_COMMAND` 에도 쓴다).
    fn options(&self) -> Vec<String> {
        let known = self.dir.join("known_hosts");
        vec![
            "-F".into(),
            "/dev/null".into(),
            "-T".into(),
            "-p".into(),
            self.port.clone(),
            "-i".into(),
            self.dir.join("client").display().to_string(),
            "-o".into(),
            "IdentitiesOnly=yes".into(),
            "-o".into(),
            "BatchMode=yes".into(),
            "-o".into(),
            "StrictHostKeyChecking=yes".into(),
            "-o".into(),
            format!("UserKnownHostsFile={}", known.display()),
            "-o".into(),
            "LogLevel=ERROR".into(),
            "-o".into(),
            "ConnectTimeout=10".into(),
        ]
    }

    /// 원격 명령을 돌리고 stdout. 실패하면 패닉.
    fn sh(&self, remote: &str) -> String {
        let out = self.command(remote).output().unwrap();
        assert!(
            out.status.success(),
            "ssh {remote}: {}\n{}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    /// stdin 을 원격 명령에 흘린다.
    fn sh_with_input(&self, remote: &str, input: &Path) {
        let out = self
            .command(remote)
            .stdin(std::fs::File::open(input).unwrap())
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "ssh {remote}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}

/// 원격의 시험 자리 하나: `~/t-<이름>/`(바이너리 · `PITWALL_*_DIR` · 작업 폴더).
struct Site {
    remote: Remote,
    base: String,
}

impl Site {
    fn new(name: &str) -> Self {
        let remote = Remote::from_env();
        let home = remote.sh("printf %s \"$HOME\"");
        let base = format!("{}/t-{name}", site_root(&home));
        // 앞 실행이 남긴 데몬 · 파일을 치운다(같은 컨테이너로 다시 돌릴 때).
        remote.sh(&format!(
            "{}; rm -rf '{base}' && mkdir -p '{base}/work'",
            pkill(&format!("{base}/pitwall-relay"))
        ));
        Self { remote, base }
    }

    fn bin(&self) -> String {
        format!("{}/pitwall-relay", self.base)
    }

    /// `PITWALL_*_DIR` 을 붙인 원격 명령.
    fn relay(&self, args: &str) -> String {
        format!(
            "env PITWALL_CONFIG_DIR='{b}/config' PITWALL_DATA_DIR='{b}/data' PITWALL_STATE_DIR='{b}/state' PITWALL_CACHE_DIR='{b}/cache' '{bin}' {args}",
            b = self.base,
            bin = self.bin()
        )
    }

    /// 바이너리를 올린다: 임시 이름 → 원격 해시 확인 → 0700 → rename(M7-06 의 설치 순서와 같다).
    fn install(&self) {
        let local = PathBuf::from(env("PW_TEST_RELAY_BIN"));
        let expected = sha256_local(&local);
        let tmp = format!("{}/.pitwall-relay.tmp", self.base);
        self.remote.sh_with_input(&format!("cat > '{tmp}'"), &local);
        let remote_sum = self.remote.sh(&format!("sha256sum '{tmp}'"));
        assert_eq!(
            remote_sum.split_whitespace().next(),
            Some(expected.as_str()),
            "the uploaded binary hash differs"
        );
        self.remote.sh(&format!(
            "chmod 700 '{tmp}' && mv -f '{tmp}' '{}'",
            self.bin()
        ));
        let version = self.remote.sh(&format!("'{}' --version", self.bin()));
        assert!(version.contains(VERSION), "{version}");
    }

    /// relay.toml(`roots` 와 짧은 유휴 시한)과 페어링 표(이 Desktop 키를 owner 로)를 쓴다.
    fn configure(&self, owners: &[&DeviceKey]) {
        // 페어링 표는 이 사용자만 여는 폴더에만 쓴다(`pw_link::device::private_dir`) — `tempdir` 은 umask 를 따라 0755 다.
        let dir = tempfile::Builder::new()
            .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .tempdir()
            .unwrap();
        let table = dir.path().join("pairings.json");
        pw_link::pairing::save(
            &table,
            &owners
                .iter()
                .map(|key| Pairing {
                    key: key.public(),
                    role: Role::Owner,
                    name: "relay-live".into(),
                })
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let toml = dir.path().join("relay.toml");
        std::fs::write(
            &toml,
            format!(
                "schema = 1\nroots = [\"{}/work\"]\n[idle]\nexit_after = \"60s\"\n",
                self.base
            ),
        )
        .unwrap();
        self.remote.sh(&format!(
            "mkdir -p '{b}/config/relay' '{b}/data/relay' && chmod 700 '{b}/data/relay'",
            b = self.base
        ));
        self.remote.sh_with_input(
            &format!("cat > '{}/config/relay/relay.toml'", self.base),
            &toml,
        );
        self.remote.sh_with_input(
            &format!(
                "umask 077 && cat > '{}/data/relay/pairings.json'",
                self.base
            ),
            &table,
        );
    }

    /// 판 `version` 을 내세우는 같은 바이너리(`PITWALL_RELAY_DEV_VERSION` — 개발 채널 빌드만, M7-07 판 바꾸기).
    fn relay_as(&self, version: &str, args: &str) -> String {
        format!(
            "env {}={version} {}",
            pw_relay::DEV_VERSION_ENV,
            self.relay(args)
        )
    }

    /// 원격 데몬의 `status`(데몬이 없으면 None).
    fn status(&self) -> Option<Value> {
        let out = self.remote.command(&self.relay("status")).output().unwrap();
        out.status
            .success()
            .then(|| serde_json::from_slice(&out.stdout).expect("status json"))
    }

    fn transport(&self) -> Arc<dyn Transport> {
        Arc::new(SshTransport {
            remote: self.remote.clone(),
            command: self.relay("proxy"),
        })
    }
}

/// 원격 시험 자리들의 뿌리: `PW_TEST_RELAY_REMOTE_DIR`(원격 `$HOME` 아래 상대 경로 — 측정 하네스가 사람 기기의 한 폴더에 모은다,
/// `scripts/perf-m7.mjs` 의 `REMOTE_FIXTURE`), 없으면 `$HOME`. 글자는 `[A-Za-z0-9._-]` 만 받는다(원격 셸의 작은따옴표 안에 든다).
fn site_root(home: &str) -> String {
    match std::env::var("PW_TEST_RELAY_REMOTE_DIR")
        .ok()
        .filter(|v| !v.is_empty())
    {
        Some(dir) => {
            assert!(
                dir.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                    && !dir.starts_with('.'),
                "PW_TEST_RELAY_REMOTE_DIR must be one plain folder name under $HOME, got {dir:?}"
            );
            format!("{home}/{dir}")
        }
        None => home.to_owned(),
    }
}

impl Drop for Site {
    fn drop(&mut self) {
        let _ = self
            .remote
            .command(&pkill(&format!("{}/pitwall-relay", self.base)))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// `pkill -f` 원격 명령(끝에 `2>/dev/null` 과 `true` — 없으면 1 로 끝난다).
///
/// 원격 셸(`sh -c "<명령 전체>"`)의 명령줄도 그 글을 담는다 — 글 그대로 `-f` 로 주면 pkill 이
/// 그 셸까지 죽여 ssh 가 255 로 끝난다(relay-live 9 개가 첫 정리에서 실패했다, CI run 45316714445).
/// 끝 글자를 `[x]` 로 감싸면 정규식은 같은 프로세스를 고르고, 셸의 명령줄(`…[x]`)은 맞지 않는다.
fn pkill(pattern: &str) -> String {
    assert!(
        pattern.is_ascii() && !pattern.contains(['\'', '[', ']']),
        "{pattern}"
    );
    let (head, last) = pattern.split_at(pattern.len() - 1);
    format!("pkill -f '{head}[{last}]' 2>/dev/null; true")
}

fn sha256_local(path: &Path) -> String {
    let out = Command::new("sha256sum").arg(path).output();
    let out = match out {
        Ok(out) if out.status.success() => out,
        _ => Command::new("shasum")
            .args(["-a", "256"])
            .arg(path)
            .output()
            .unwrap(),
    };
    String::from_utf8(out.stdout)
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .to_owned()
}

/// `ssh <대상> <relay> proxy` 의 stdio 가 링크 바이트 스트림이다(M7-06 의 전송과 같은 길). ssh 프로세스는 스트림을 버리면 죽는다.
struct SshTransport {
    remote: Remote,
    command: String,
}

struct ChildOut {
    out: tokio::process::ChildStdout,
    _child: tokio::process::Child,
}

impl tokio::io::AsyncRead for ChildOut {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.out).poll_read(cx, buf)
    }
}

impl Transport for SshTransport {
    fn describe(&self) -> String {
        "ssh (relay-live)".into()
    }

    fn open(&self) -> pw_core::BoxFuture<'_, std::io::Result<LinkStream>> {
        Box::pin(async move {
            let mut child = tokio::process::Command::new("ssh")
                .args(self.remote.args())
                .arg(&self.command)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .kill_on_drop(true)
                .spawn()?;
            let stdin = child.stdin.take().unwrap();
            let out = child.stdout.take().unwrap();
            Ok(LinkStream::new(ChildOut { out, _child: child }, stdin))
        })
    }
}

fn identity(key: Arc<DeviceKey>) -> Arc<DesktopIdentity> {
    Arc::new(DesktopIdentity {
        key,
        versions: pw_link::Versions::new(
            VERSION,
            option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
        ),
    })
}

fn quick_limits() -> LinkLimits {
    LinkLimits {
        ping_every: Duration::from_secs(1),
        dead_after: Duration::from_secs(5),
        ..LinkLimits::default()
    }
}

/// JSON-RPC 한 연결.
struct Rpc {
    conn: Connection,
    next: i64,
}

impl Rpc {
    fn new(conn: Connection) -> Self {
        Self { conn, next: 0 }
    }

    async fn call(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = self.next;
        self.conn
            .sink
            .send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(120), self.conn.source.recv())
                .await
                .unwrap_or_else(|_| panic!("{method}: no reply"))
                .unwrap_or_else(|| panic!("{method}: closed"));
            if frame["id"] == json!(id) {
                assert!(frame.get("error").is_none(), "{method}: {frame}");
                return frame["result"].clone();
            }
        }
    }

    /// 스트림을 열고 끝까지 받은 항목들.
    async fn stream(&mut self, method: &str, params: Value) -> Vec<Value> {
        let opened = self.call(method, params).await;
        let stream_id = opened["streamId"].clone();
        self.conn.sink.send(json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": stream_id, "credit": 1000}}));
        let mut items = Vec::new();
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(120), self.conn.source.recv())
                .await
                .expect("stream stalled")
                .expect("closed");
            match frame["method"].as_str() {
                Some("stream.chunk") if frame["params"]["streamId"] == stream_id => {
                    items.push(frame["params"]["data"].clone());
                }
                Some("stream.end") if frame["params"]["streamId"] == stream_id => {
                    assert_eq!(frame["params"]["status"], "completed", "{frame}");
                    return items;
                }
                _ => {}
            }
        }
    }
}

/// 프로젝트를 등록하고 그 창의 연결을 연다.
async fn project_window(host: &RemoteHost, root: &str) -> (String, Rpc) {
    let mut welcome = Rpc::new(host.connect(Caller::new(Role::Owner)).await.unwrap());
    let created = welcome.call("project.create", json!({"root": root})).await;
    let id = created["id"].as_str().unwrap().to_owned();
    let window = host
        .connect(Caller {
            role: Role::Owner,
            scope: ConnectionScope::Project(id.clone()),
            window: Some("relay-live".into()),
        })
        .await
        .unwrap();
    (id, Rpc::new(window))
}

/// 프로젝트 창처럼 `git.prompts` 를 듣고 오는 질문(미저장 확인)마다 「진행」 으로 답한다. 돌려준 태스크를 버리면 그만 듣는다.
async fn answer_prompts(host: &RemoteHost, project: &str) -> AbortOnDrop {
    let mut window = host
        .connect(Caller {
            role: Role::Owner,
            scope: ConnectionScope::Project(project.to_owned()),
            window: Some("relay-live-prompts".into()),
        })
        .await
        .unwrap();
    window.sink.send(
        json!({"jsonrpc": "2.0", "id": 1, "method": "git.prompts", "params": {"projectId": project}}),
    );
    let stream = loop {
        let frame = window.source.recv().await.expect("closed");
        if frame["id"] == json!(1) {
            assert!(frame.get("error").is_none(), "git.prompts: {frame}");
            break frame["result"]["streamId"].clone();
        }
    };
    window.sink.send(json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": stream, "credit": 1000}}));
    let project = project.to_owned();
    AbortOnDrop(tokio::spawn(async move {
        let mut next = 1;
        while let Some(frame) = window.source.recv().await {
            let event = &frame["params"]["data"];
            if frame["method"] == json!("stream.chunk") && event["kind"] == json!("open") {
                next += 1;
                window.sink.send(json!({
                    "jsonrpc": "2.0", "id": next, "method": "git.prompt.answer",
                    "params": {"projectId": project, "promptId": event["prompt"]["promptId"], "answer": {"kind": "proceed"}},
                }));
            }
        }
    }))
}

struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
}

/// 준비 확인(실행 개수 하한에서 뺀다): sshd 가 키로 받고 컨테이너의 git 설치가 끝났다. 컨테이너는 시작할 때 패키지를 받으므로
/// 180 s 까지 기다린다.
#[test]
fn live_relay_ready() {
    let remote = Remote::from_env();
    let started = Instant::now();
    loop {
        let ok = remote
            .command("command -v git && command -v sha256sum")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(180),
            "the sshd container did not come up"
        );
        std::thread::sleep(Duration::from_secs(2));
    }
    assert!(Path::new(&env("PW_TEST_RELAY_BIN")).is_file());
}

/// 설치 → `proxy` 로 붙기 → 프로젝트 등록 · 파일 검색 · git 상태(실제 ssh · 실제 Relay 바이너리 · Linux).
#[test]
fn live_relay_installs_and_answers_rpc_over_ssh() {
    let site = Site::new("install");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let repo = format!("{}/work/repo", site.base);
    site.remote.sh(&format!(
        "git init -q -b main '{repo}' && printf 'hello\\n' > '{repo}/hello.rs' && git -C '{repo}' -c user.name=t -c user.email=t@t add -A && git -C '{repo}' -c user.name=t -c user.email=t@t commit -qm one"
    ));
    runtime().block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(key),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        let machine = host.attach().await.unwrap();
        assert_eq!(host.link().unwrap().role(), Role::Owner);
        let (id, mut window) = project_window(&host, &repo).await;
        let files = window
            .call("search.files", json!({"projectId": id, "query": "hello"}))
            .await;
        assert!(files.to_string().contains("hello.rs"), "{files}");
        let status = window.call("git.status", json!({"projectId": id})).await;
        assert!(status.is_object(), "{status}");
        drop(window);
        host.detach();
        // 머신 id 는 Relay 기기 키의 지문이다 — 다시 붙어도 같다(다음 시험이 본다).
        assert!(!machine.to_string().is_empty());
    });
    assert_eq!(site.status().unwrap()["version"], VERSION);
}

/// 두 번째로 붙으면 같은 데몬이다. 앞 SSH 세션이 끝나도 데몬은 남는다(`proxy` 의 `setsid` — M7-04 가 넘긴 확인).
#[test]
fn live_relay_reattaches_to_the_same_daemon_after_the_ssh_session_ends() {
    let site = Site::new("reattach");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let rt = runtime();
    let first = rt.block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(Arc::clone(&key)),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        let machine = host.attach().await.unwrap();
        host.detach();
        machine
    });
    // ssh 프로세스는 끝났다. 데몬은 남아 있다.
    std::thread::sleep(Duration::from_secs(1));
    let before = site.status().expect("the daemon outlives the ssh session");
    let second = rt.block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(Arc::clone(&key)),
            Expect::Machine(first.clone()),
            LinkLimits::default(),
        );
        let machine = host.attach().await.unwrap();
        let status = site.status().unwrap();
        assert_eq!(status["links"], 1, "{status}");
        host.detach();
        machine
    });
    assert_eq!(first, second);
    assert_eq!(site.status().unwrap()["pid"], before["pid"]);
}

/// 끊김: 컨테이너를 얼리면(`docker pause` — 네트워크가 조용해진 것과 같다) 링크가 시한(`dead_after`) 안에 전송을 잃었다고 보고 이어
/// 붙기로 간다(`Reconnecting` — M7-09 ①: 링크는 `resume_within` 동안 채널을 쥐고 닫지 않는다). 풀면 같은 링크로 다시 붙고(`Connected`)
/// 데몬은 같다.
#[test]
fn live_relay_notices_a_silent_network_and_reattaches_after() {
    let container = env("PW_TEST_RELAY_CONTAINER");
    let site = Site::new("drop");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let before = runtime().block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(Arc::clone(&key)),
            Expect::FirstContact,
            quick_limits(),
        );
        host.attach().await.unwrap();
        let pid = site.status().unwrap()["pid"].clone();
        let link = host.link().unwrap();
        let mut state = host.state();
        let docker = |verb: &str| {
            let status = Command::new("docker")
                .args([verb, &container])
                .status()
                .unwrap();
            assert!(status.success(), "docker {verb}");
        };
        docker("pause");
        let started = Instant::now();
        let noticed = tokio::time::timeout(
            Duration::from_secs(30),
            state.wait_for(|s| *s == LinkState::Reconnecting),
        )
        .await
        .map(|r| r.map(|_| ()));
        let waited = started.elapsed();
        docker("unpause");
        noticed
            .expect("the link did not notice the silence within 30 s")
            .unwrap();
        assert!(
            waited <= quick_limits().dead_after + Duration::from_secs(5),
            "noticed after {waited:?}"
        );
        // 풀린 뒤 같은 링크로 다시 붙는다(이어 붙기 — 닫고 새로 붙지 않는다).
        tokio::time::timeout(
            Duration::from_secs(60),
            state.wait_for(|s| matches!(s, LinkState::Connected { .. })),
        )
        .await
        .expect("no reattach within 60 s")
        .unwrap();
        assert!(
            Arc::ptr_eq(&link, &host.link().unwrap()),
            "the link was replaced instead of resumed"
        );
        host.detach();
        pid
    });
    assert_eq!(site.status().unwrap()["pid"], before);
}

/// 페어링 표에 없는 기기의 링크는 거절이다(실제 바이너리 · 실제 ssh 위에서도).
#[test]
fn live_relay_refuses_an_unpaired_desktop() {
    let site = Site::new("unpaired");
    site.install();
    let paired = DeviceKey::generate().unwrap();
    site.configure(&[&paired]);
    let stranger = Arc::new(DeviceKey::generate().unwrap());
    runtime().block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(stranger),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        let e = host.attach().await.unwrap_err();
        assert!(format!("{e:?}").contains("Unpaired"), "{e:?}");
    });
}

/// M7-06 설치기: 시스템 ssh 로 감지 → 올리기(원격 해시 확인 · rename) → SSH 자동 페어링 → `proxy` 링크. 다시 붙으면 「이미 있음」 ·
/// 이미 페어링됨이고 같은 머신 id 다. 호스트 키는 스크립트가 만든 known_hosts 로 확인한다(끄지 않는다).
#[test]
fn live_relay_the_installer_installs_pairs_and_reconnects() {
    use pw_link::install::{Installer, Progress, RelayDist};
    use pw_link::ssh::{Ssh, SshTarget};

    struct Offline;
    impl pw_link::install::Fetch for Offline {
        fn get<'a>(
            &'a self,
            _url: &'a str,
            _max: u64,
        ) -> pw_core::BoxFuture<'a, std::io::Result<Vec<u8>>> {
            Box::pin(async { Err(std::io::Error::other("offline")) })
        }
    }

    let remote = Remote::from_env();
    // 앞 실행이 남긴 설치 · 데몬을 치운다. relay.toml 은 짧은 유휴 시한만.
    remote.sh(&format!(
        "{}; rm -rf \"$HOME/.local/share/pitwall\" && mkdir -p \"$HOME/.config/pitwall/relay\" && \
         printf 'schema = 1\\n[idle]\\nexit_after = \"30s\"\\n' > \"$HOME/.config/pitwall/relay/relay.toml\"",
        pkill("pitwall-relay-dev")
    ));
    // 개발 빌드 폴더(서명 없는 매니페스트 — debug 설치기의 출처).
    let dist = tempfile::tempdir().unwrap();
    let version = semver::Version::parse(VERSION).unwrap();
    let platform = pw_release::relay::PLATFORMS
        .iter()
        .find(|p| p.asset == "linux-x86_64")
        .unwrap();
    let name = pw_release::relay::asset_name(&version, platform);
    std::fs::copy(env("PW_TEST_RELAY_BIN"), dist.path().join(&name)).unwrap();
    let entry = pw_release::relay::describe(
        &dist.path().join(&name),
        &name,
        pw_release::relay::MAX_BINARY_BYTES,
    )
    .unwrap();
    let manifest = pw_release::relay::assemble(&version, &[entry], false).unwrap();
    std::fs::write(
        dist.path().join(pw_release::relay::MANIFEST_FILE),
        manifest.to_bytes(),
    )
    .unwrap();
    // SAFETY: 이 시험만 도는 프로세스다(nextest).
    unsafe { std::env::set_var(pw_release::relay::DEV_DIST_ENV, dist.path()) };

    let (user, host) = remote.user_host.split_once('@').expect("user@host");
    let mut options = remote.options();
    options.retain(|o| o != "-T");
    let ssh = Ssh::new(
        SshTarget {
            host: host.to_owned(),
            user: Some(user.to_owned()),
            port: None,
        },
        options,
    )
    .unwrap();
    let cache = tempfile::tempdir().unwrap();
    let installer = Installer::new(
        Arc::new(ssh),
        pw_link::Versions::new(
            VERSION,
            option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
        ),
        RelayDist::new(cache.path().join("relay-dist"), Arc::new(Offline)),
    )
    .unwrap();
    let key = Arc::new(DeviceKey::generate().unwrap());
    runtime().block_on(async {
        let first = installer
            .bootstrap(&key.public(), "relay-live", &|_| {})
            .await
            .unwrap();
        assert!(first.uploaded && first.paired_now, "{first:?}");
        let link = pw_link::dial(
            installer.transport().open().await.unwrap(),
            &identity(Arc::clone(&key)),
            &Expect::Machine(first.machine.clone()),
            quick_limits(),
        )
        .await
        .unwrap();
        assert_eq!(link.role(), Role::Owner);
        link.close();

        let seen = std::sync::Mutex::new(Vec::new());
        let again = installer
            .bootstrap(&key.public(), "relay-live", &|p| {
                seen.lock().unwrap().push(p)
            })
            .await
            .unwrap();
        assert!(!again.uploaded && !again.paired_now, "{again:?}");
        assert_eq!(again.machine, first.machine);
        assert!(seen.lock().unwrap().contains(&Progress::AlreadyInstalled));
        let link = pw_link::dial(
            installer.transport().open().await.unwrap(),
            &identity(Arc::clone(&key)),
            &Expect::Machine(first.machine.clone()),
            quick_limits(),
        )
        .await
        .unwrap();
        assert_eq!(link.role(), Role::Owner);
        link.close();
    });
    let listing = remote.sh("ls -la \"$HOME/.local/share/pitwall/relay\"");
    assert!(listing.contains("rwx------"), "{listing}");
    assert!(!listing.contains(".part."), "{listing}");
    let _ = remote
        .command(&pkill("pitwall-relay-dev"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// 이 기기에서 Relay 데몬 하나를 띄운다(로컬 Host 자리 — Desktop 의 로컬 Host 와 같은 조립). 유닉스 소켓으로 붙는다.
struct LocalDaemon {
    /// 데몬의 폴더 — 데몬이 끝날 때까지 둔다.
    _root: tempfile::TempDir,
    child: std::process::Child,
    socket: PathBuf,
}

impl LocalDaemon {
    fn start(key: &DeviceKey, work: &Path) -> Self {
        let root = tempfile::tempdir().unwrap();
        let dir = |leaf: &str| root.path().join(leaf);
        std::fs::create_dir_all(dir("config/relay")).unwrap();
        std::fs::write(
            dir("config/relay/relay.toml"),
            format!(
                "schema = 1\nroots = [{:?}]\n[idle]\nexit_after = \"60s\"\n",
                work.display().to_string()
            ),
        )
        .unwrap();
        pw_link::pairing::save(
            &dir("data/relay").join(pw_link::pairing::PAIRINGS_FILE),
            &[Pairing {
                key: key.public(),
                role: Role::Owner,
                name: "relay-live-local".into(),
            }],
        )
        .unwrap();
        let mut command = Command::new(env!("CARGO_BIN_EXE_pitwall-relay"));
        command
            .arg("daemon")
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        // 데몬은 시험 안에서 사람의 HOME 으로 뜨면 멈춘다(상주 단위를 건드리지 않게 — `relay.rs` 의 `test_home_guard`, V1-08 리뷰).
        // 다른 바이너리 시험처럼 임시 HOME 을 준다(CI run 47308333863 의 relay-live 가 이것 없이 「did not come up」).
        std::fs::create_dir_all(dir("home/.config")).unwrap();
        command
            .env("HOME", dir("home"))
            .env("XDG_CONFIG_HOME", dir("home/.config"));
        for (var, leaf) in [
            ("PITWALL_CONFIG_DIR", "config"),
            ("PITWALL_DATA_DIR", "data"),
            ("PITWALL_STATE_DIR", "state"),
            ("PITWALL_CACHE_DIR", "cache"),
        ] {
            command.env(var, dir(leaf));
        }
        let child = command.spawn().unwrap();
        // 데몬과 같은 규칙으로 소켓 자리를 낸다(채널 · 판이 든 이름, 길면 임시 폴더 — M7-07).
        let base = pw_core::config::AppPaths {
            config: dir("config"),
            data: dir("data"),
            state: dir("state"),
            cache: dir("cache"),
        };
        let socket = pw_relay::socket::endpoint(
            &pw_relay::paths::relay_paths(&base),
            option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
            VERSION,
            &std::env::temp_dir(),
            // SAFETY: 인자 없는 조회다.
            unsafe { libc::getuid() },
        )
        .unwrap();
        let started = Instant::now();
        while !socket.exists() {
            assert!(
                started.elapsed() < Duration::from_secs(20),
                "the local daemon did not come up"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        Self {
            _root: root,
            child,
            socket,
        }
    }

    fn transport(&self) -> Arc<dyn Transport> {
        Arc::new(UnixTransport(self.socket.clone()))
    }
}

impl Drop for LocalDaemon {
    fn drop(&mut self) {
        // SAFETY: 이 시험이 띄운 데몬이다.
        unsafe { libc::kill(self.child.id() as i32, libc::SIGTERM) };
        let _ = self.child.wait();
    }
}

struct UnixTransport(PathBuf);

impl Transport for UnixTransport {
    fn describe(&self) -> String {
        "unix".into()
    }

    fn open(&self) -> pw_core::BoxFuture<'_, std::io::Result<LinkStream>> {
        Box::pin(async move {
            let stream = tokio::net::UnixStream::connect(&self.0).await?;
            Ok(LinkStream::split(stream))
        })
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

/// 커밋 보내기(M7-16 RPC — M7-17 의 Desktop 이 잇는 순서): 이 기기의 체크아웃에서 만든 커밋을 원격 체크아웃으로. 원격의 브랜치가
/// 그 커밋이 되고, 원격 체크아웃의 origin 은 그대로다.
#[test]
fn live_relay_sends_a_commit_to_the_remote_checkout() {
    let site = Site::new("send");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    // 원격: 커밋 하나가 있는 main, origin 은 닿지 않는 자리.
    let remote_repo = format!("{}/work/repo", site.base);
    site.remote.sh(&format!(
        "git init -q -b main '{r}' && git -C '{r}' -c user.name=t -c user.email=t@t commit -q --allow-empty -m base && git -C '{r}' remote add origin /nonexistent/origin.git",
        r = remote_repo
    ));
    let base = site
        .remote
        .sh(&format!("git -C '{remote_repo}' rev-parse HEAD"))
        .trim()
        .to_owned();
    // 로컬: 원격 저장소를 ssh 로 clone 해 같은 base 위에 커밋 둘(보내기의 `theirs` 가 그 base 다).
    let work = tempfile::tempdir().unwrap();
    let work_root = work.path().canonicalize().unwrap();
    let local_repo = work_root.join("repo");
    let ssh_command = format!("ssh {}", site.remote.options().join(" "));
    let out = Command::new("git")
        .args(["clone", "-q"])
        .arg(format!("{}:{remote_repo}", site.remote.user_host))
        .arg(&local_repo)
        .env("GIT_SSH_COMMAND", &ssh_command)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "clone: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(git(&local_repo, &["rev-parse", "HEAD"]), base);
    git(&local_repo, &["switch", "-q", "-c", "feat/x"]);
    std::fs::write(local_repo.join("a.txt"), "a\n").unwrap();
    git(&local_repo, &["add", "-A"]);
    git(&local_repo, &["commit", "-qm", "a"]);
    std::fs::write(local_repo.join("b.txt"), "b\n").unwrap();
    git(&local_repo, &["add", "-A"]);
    git(&local_repo, &["commit", "-qm", "b"]);
    let commit = git(&local_repo, &["rev-parse", "HEAD"]);

    let local = LocalDaemon::start(&key, &work_root);
    runtime().block_on(async {
        let here = RemoteHost::new(
            "local",
            local.transport(),
            identity(Arc::clone(&key)),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        here.attach().await.unwrap();
        let there = RemoteHost::new(
            "live",
            site.transport(),
            identity(Arc::clone(&key)),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        there.attach().await.unwrap();
        let (src_id, mut src) = project_window(&here, local_repo.to_str().unwrap()).await;
        let (dst_id, mut dst) = project_window(&there, &remote_repo).await;
        // 받는 쪽 창은 미저장 문서 확인을 듣는다 — `git.send.apply` 는 작업 트리를 바꾸는 쓰기라 듣는 창이 없으면 돌지 않는다
        // (`pw_git::write` 의 NoWindow). 앞의 왕복들보다 먼저 연다(듣기가 Host 에 닿기 전에 apply 가 묻지 않게).
        let _prompts = answer_prompts(&there, &dst_id).await;
        let theirs = dst
            .call("git.send.theirs", json!({"projectId": dst_id, "branch": "feat/x"}))
            .await;
        assert_eq!(theirs["theirs"], json!([base]), "{theirs}");
        let items = src
            .stream(
                "git.send.prepare",
                json!({"projectId": src_id, "branch": "feat/x", "commit": commit, "theirs": theirs["theirs"]}),
            )
            .await;
        assert_eq!(items[0]["kind"], "info");
        let size = items[0]["size"].as_u64().unwrap();
        let begin = dst
            .call(
                "git.send.receive.begin",
                json!({"projectId": dst_id, "sourceMachine": "laptop", "branch": "feat/x", "commit": commit, "size": size}),
            )
            .await;
        let upload = begin["uploadId"].clone();
        for item in &items[1..] {
            dst.call(
                "git.send.receive.chunk",
                json!({"uploadId": upload, "offset": item["offset"], "data": item["data"]}),
            )
            .await;
        }
        let finished = dst
            .call("git.send.receive.finish", json!({"uploadId": upload}))
            .await;
        assert_eq!(finished["commit"], commit);
        let applied = dst
            .call(
                "git.send.apply",
                json!({"projectId": dst_id, "sourceMachine": "laptop", "branch": "feat/x", "commit": commit, "expected": null}),
            )
            .await;
        assert_eq!(applied["outcome"]["kind"], "applied", "{applied}");
        drop((src, dst));
        here.detach();
        there.detach();
    });
    assert_eq!(
        site.remote
            .sh(&format!("git -C '{remote_repo}' rev-parse feat/x"))
            .trim(),
        commit
    );
    assert_eq!(
        site.remote
            .sh(&format!("git -C '{remote_repo}' remote get-url origin"))
            .trim(),
        "/nonexistent/origin.git"
    );
}

/// 판 바꾸기(18-m7-plan M7-07 `relay-live` · 결정 M7-D6 ①): 판 A 의 링크로 터미널을 연 채로 판 B 로 붙으면 판 B 데몬이 따로 뜨고
/// 판 A 의 데몬 · 셸은 산다. 판 A 데몬의 `status` 가 남은 터미널을 센다. (실행 대신 터미널 — 실행은 신뢰 · 첫 실행 확인을 거쳐야 해서
/// 이 시나리오에서는 링크가 붙어 있는 동안 남는 터미널로 「남은 일」 을 만든다.)
#[test]
fn live_relay_a_new_version_starts_its_own_daemon_and_the_old_shell_lives() {
    let site = Site::new("upgrade");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let mut next = semver::Version::parse(VERSION).unwrap();
    next.patch += 1;
    next.pre = semver::Prerelease::EMPTY;
    let next = next.to_string();
    runtime().block_on(async {
        let old = RemoteHost::new(
            "old",
            site.transport(),
            identity(Arc::clone(&key)),
            Expect::FirstContact,
            quick_limits(),
        );
        old.attach().await.unwrap();
        let (id, mut window) = project_window(&old, &format!("{}/work", site.base)).await;
        let opened = window
            .call(
                "terminal.create",
                json!({"projectId": id, "cols": 80, "rows": 24}),
            )
            .await;
        window.conn.sink.send(json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": opened["streamId"], "credit": 1000}}));
        let shell = loop {
            let frame = tokio::time::timeout(Duration::from_secs(60), window.conn.source.recv())
                .await
                .expect("no terminal output")
                .expect("closed");
            if frame["method"] == "stream.chunk" && frame["params"]["data"]["kind"] == "started" {
                break frame["params"]["data"]["pid"].as_u64().unwrap();
            }
        };
        let old_status = site.status().expect("the old daemon");
        assert_eq!(old_status["terminals"], 1, "{old_status}");

        let new = RemoteHost::new(
            "new",
            Arc::new(SshTransport {
                remote: site.remote.clone(),
                command: site.relay_as(&next, "proxy"),
            }) as Arc<dyn Transport>,
            Arc::new(DesktopIdentity {
                key: Arc::clone(&key),
                versions: pw_link::Versions::new(
                    next.as_str(),
                    option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
                ),
            }),
            Expect::FirstContact,
            quick_limits(),
        );
        new.attach()
            .await
            .expect("the new version starts its own daemon");
        let out = site
            .remote
            .command(&site.relay_as(&next, "status --json"))
            .output()
            .unwrap();
        assert!(out.status.success(), "no new daemon");
        let new_status: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(new_status["version"], json!(next));
        assert_ne!(new_status["pid"], old_status["pid"], "two daemons");
        let still = site.status().expect("the old daemon still runs");
        assert_eq!(still["pid"], old_status["pid"]);
        assert_eq!(still["terminals"], 1, "{still}");
        site.remote.sh(&format!("kill -0 {shell}"));
        drop(window);
        new.detach();
        old.detach();
    });
}

/// 포트 포워딩(18-m7-plan M7-22): 컨테이너의 루프백에 듣는 http 서버(busybox `nc` 한 번 답)를 이 기기의 루프백 소켓 하나로 받는다 —
/// 실제 ssh · 실제 Relay 바이너리의 `forward` 채널. 원격 쪽 대상은 `localhost`(Relay 가 그 머신의 127.0.0.1 · ::1 로 잇는다).
#[test]
fn live_relay_forwards_a_container_http_server() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let site = Site::new("forward");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    // 한 번 답하는 http 서버(그 머신 안에서만 — 포트는 컨테이너 밖에 내지 않았다).
    site.remote.sh(
        "(printf 'HTTP/1.0 200 OK\\r\\nContent-Length: 13\\r\\n\\r\\nhello-forward' | nohup nc -l -p 18080 >/dev/null 2>&1 &); sleep 1",
    );
    runtime().block_on(async {
        let host = RemoteHost::new(
            "live",
            site.transport(),
            identity(key),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        host.attach().await.unwrap();
        let listener = pw_link::forward::bind(pw_link::forward::local_addr(None, 0).unwrap())
            .await
            .unwrap();
        let mut client = tokio::net::TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (accepted, _) = listener.accept().await.unwrap();
        let forwarding = host.forward(
            pw_link::forward::ForwardTo::new("localhost", 18080),
            accepted,
        );
        let forwarding = tokio::spawn(forwarding);
        client.write_all(b"GET / HTTP/1.0\r\n\r\n").await.unwrap();
        client.shutdown().await.unwrap();
        let mut got = Vec::new();
        tokio::time::timeout(Duration::from_secs(30), client.read_to_end(&mut got))
            .await
            .expect("no answer through the forward")
            .unwrap();
        let text = String::from_utf8_lossy(&got);
        assert!(text.contains("hello-forward"), "{text}");
        tokio::time::timeout(Duration::from_secs(30), forwarding)
            .await
            .expect("the forward did not end")
            .unwrap()
            .unwrap();
        host.detach();
    });
}

// ---- 측정(18-m7-plan M7-26 ② · ⑤) ----------------------------------------------------------------------------------------
//
// 손으로(또는 `scripts/perf-m7.mjs` 가) 돌리는 측정이다 — 판정하지 않고 `PW_PERF_M7 <json>` 한 줄을 stdout 에 낸다(하네스가 읽는다).
// `#[ignore]` 이고 이름이 `live_relay_` 로 시작하지 않아 relay-live 잡(필터 `live_relay`)에 들지 않는다. 대상은 relay-live 컨테이너
// 또는 `--remote` 로 준 SSH 대상(맥미니 등 — 하네스가 `PW_TEST_RELAY_SSH_URL` · `PW_TEST_RELAY_SSH_DIR` 을 맞춘다).

/// 원격에서 나노초 시각을 내는 셸 함수(GNU · busybox `date +%N`, 없으면 macOS 의 perl).
const NOW_NS: &str = r#"now() { d=$(date +%s%N 2>/dev/null); case "$d" in ''|*N) perl -MTime::HiRes=time -e 'printf("%.0f\n", time()*1e9)';; *) printf '%s\n' "$d";; esac; }"#;

fn emit(kind: &str, mut value: Value) {
    value["kind"] = json!(kind);
    value["remote"] = json!({
        "uname": Remote::from_env().sh("uname -sm").trim(),
        "load": Remote::from_env().sh("cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg").trim(),
    });
    println!("PW_PERF_M7 {value}");
}

fn rss_kib_remote(remote: &Remote, pid: u64) -> u64 {
    remote
        // busybox `ps`(alpine)는 `-p` 가 없다 — Linux 는 /proc 의 VmRSS(KiB, `ps -o rss` 와 같은 값), 아니면 `ps`.
        .sh(&format!(
            "if [ -r /proc/{pid}/status ]; then awk '/^VmRSS/ {{print $2}}' /proc/{pid}/status; else ps -o rss= -p {pid}; fi"
        ))
        .trim()
        .parse()
        .expect("ps rss")
}

/// `du -sk` 한 자리(없으면 0).
fn du_kib(remote: &Remote, path: &str) -> u64 {
    remote
        .sh(&format!("du -sk '{path}' 2>/dev/null | cut -f1; true"))
        .trim()
        .parse()
        .unwrap_or(0)
}

/// 이 저장소의 `crates/pw-relay` 를 원격 `<dir>/pw-relay` 로 올리고 git 저장소로 만든다(footprint.rs 가 로컬에서 쓰는 프로젝트와 같은 것).
fn upload_project(site: &Site, dir: &str) -> String {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates");
    let tar = tempfile::NamedTempFile::new().unwrap();
    let status = Command::new("tar")
        .arg("-C")
        .arg(&crates)
        .args(["--exclude", "target", "-cf"])
        .arg(tar.path())
        .arg("pw-relay")
        .env("COPYFILE_DISABLE", "1")
        .status()
        .unwrap();
    assert!(status.success(), "tar");
    site.remote.sh(&format!("mkdir -p '{dir}'"));
    site.remote
        .sh_with_input(&format!("tar -xf - -C '{dir}'"), tar.path());
    let repo = format!("{dir}/pw-relay");
    site.remote.sh(&format!(
        "git init -q -b main '{repo}' && git -C '{repo}' -c user.name=t -c user.email=t@t add -A && git -C '{repo}' -c user.name=t -c user.email=t@t commit -qm one"
    ));
    repo
}

/// ② 유휴 RSS(프로젝트 없음 · 프로젝트 하나 LSP 없이) · 데몬 기동 → 첫 `status` 응답 · 원격 디스크. 방법은 `tests/footprint.rs`(M7-04 —
/// 같은 기기) 그대로를 SSH 대상에서: 데몬을 띄운 때부터 `status` 가 성공할 때까지를 원격 시계로 잰다(5 ms 마다 다시 — SSH 왕복이 들지
/// 않는다), 3초 쉰 뒤 `ps -o rss`, 링크로 붙어 프로젝트 하나(`crates/pw-relay` 사본)를 등록하고 파일 검색 · git 상태를 읽고 3초 뒤
/// `ps -o rss`. 디스크는 바이너리 크기와 네 뿌리의 `du`(로그 `$STATE/relay/logs` 를 뺀다).
#[test]
#[ignore = "measurement (M7-26) — scripts/perf-m7.mjs runs it"]
fn measure_relay_footprint_over_ssh() {
    let site = Site::new("measure-footprint");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let b = &site.base;
    let started = site.remote.sh(&format!(
        "{NOW_NS}; t0=$(now); {daemon} </dev/null >/dev/null 2>'{b}/daemon.err' & pid=$!; i=0; \
         until {status} >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 2000 ] && exit 9; sleep 0.005; done; \
         t1=$(now); echo \"$pid $((t1-t0)) $i\"",
        daemon = site.relay("daemon"),
        status = site.relay("status"),
    ));
    let mut parts = started.split_whitespace();
    let pid: u64 = parts.next().unwrap().parse().unwrap();
    let first_ns: u64 = parts.next().unwrap().parse().unwrap();
    let polls: u64 = parts.next().unwrap().parse().unwrap();
    std::thread::sleep(Duration::from_secs(3));
    let idle = rss_kib_remote(&site.remote, pid);
    let repo = upload_project(&site, &format!("{b}/work"));
    let with_project = runtime().block_on(async {
        let host = RemoteHost::new(
            "measure",
            site.transport(),
            identity(key),
            Expect::FirstContact,
            LinkLimits::default(),
        );
        host.attach().await.unwrap();
        assert_eq!(
            site.status().unwrap()["pid"],
            json!(pid),
            "proxy reached another daemon"
        );
        let (id, mut window) = project_window(&host, &repo).await;
        window
            .call("search.files", json!({"projectId": id, "query": "rs"}))
            .await;
        window.call("git.status", json!({"projectId": id})).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        let rss = rss_kib_remote(&site.remote, pid);
        drop(window);
        host.detach();
        rss
    });
    let binary_bytes: u64 = site
        .remote
        .sh(&format!("wc -c < '{}'", site.bin()))
        .trim()
        .parse()
        .unwrap();
    let roots: u64 = ["config", "data", "state", "cache"]
        .iter()
        .map(|r| du_kib(&site.remote, &format!("{b}/{r}")))
        .sum();
    let logs = du_kib(&site.remote, &format!("{b}/state/relay/logs"));
    emit(
        "relay-footprint",
        json!({
            "binary_bytes": binary_bytes,
            "two_versions_bytes": binary_bytes * 2,
            "state_kib_without_logs": roots.saturating_sub(logs),
            "logs_kib": logs,
            "first_status_ms": first_ns as f64 / 1e6,
            "status_polls": polls,
            "idle_rss_kib": idle,
            "project_rss_kib": with_project,
            "pid": pid,
        }),
    );
}

/// `RpcError` 를 그대로 받는 호출(첫 실행 확인 7001 을 보기 위해).
async fn call_raw(rpc: &mut Rpc, method: &str, params: Value) -> Value {
    rpc.next += 1;
    let id = rpc.next;
    rpc.conn
        .sink
        .send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(120), rpc.conn.source.recv())
            .await
            .unwrap_or_else(|_| panic!("{method}: no reply"))
            .unwrap_or_else(|| panic!("{method}: closed"));
        if frame["id"] == json!(id) {
            return frame;
        }
    }
}

/// ⑤ 다시 붙기: 원격 실행 하나(0.1초마다 한 줄)의 출력을 `run.attach` 로 받는 동안 전송을 끊고, 되살린 때부터 그 스트림에 다음 출력이
/// 올 때까지(그리고 링크가 `Connected` 로 돌아올 때까지)를 잰다. 끊는 법: 컨테이너면 `docker pause`(네트워크가 조용해짐 — 링크가
/// `Reconnecting` 을 본 뒤 1초 더 얼려 두고 `unpause` 한 때가 기준), SSH 대상이면 이 기기의 `ssh` 프로세스를 죽인다(그때가 기준).
/// 회 수는 `PW_PERF_RUNS`(기본 3).
#[test]
#[ignore = "measurement (M7-26) — scripts/perf-m7.mjs runs it"]
fn measure_relay_reattach_over_ssh() {
    let container = std::env::var("PW_TEST_RELAY_CONTAINER")
        .ok()
        .filter(|v| !v.is_empty());
    let runs: usize = std::env::var("PW_PERF_RUNS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3);
    let site = Site::new("measure-reattach");
    site.install();
    let key = Arc::new(DeviceKey::generate().unwrap());
    site.configure(&[&key]);
    let project = format!("{}/work/tick", site.base);
    site.remote.sh(&format!(
        "mkdir -p '{project}/.pitwall/run' && printf '%s\\n' 'name = \"tick\"' 'type = \"shell\"' 'command = \"while :; do date +%s; sleep 0.1; done\"' > '{project}/.pitwall/run/tick.toml'"
    ));
    let results = runtime().block_on(async {
        let host = RemoteHost::new(
            "measure",
            site.transport(),
            identity(key),
            Expect::FirstContact,
            quick_limits(),
        );
        host.attach().await.unwrap();
        let mut welcome = Rpc::new(host.connect(Caller::new(Role::Owner)).await.unwrap());
        let created = welcome
            .call("project.create", json!({"root": project}))
            .await;
        let id = created["id"].as_str().unwrap().to_owned();
        welcome
            .call("project.setTrust", json!({"id": id, "trusted": true}))
            .await;
        let mut window = Rpc::new(
            host.connect(Caller {
                role: Role::Owner,
                scope: ConnectionScope::Project(id.clone()),
                window: Some("measure".into()),
            })
            .await
            .unwrap(),
        );
        let start = json!({"projectId": id, "configId": "tick"});
        let mut frame = call_raw(&mut window, "run.start", start.clone()).await;
        if frame["error"]["code"] == json!(7001) {
            let mut confirmed = start.clone();
            confirmed["confirmed"] = frame["error"]["data"]["hash"].clone();
            frame = call_raw(&mut window, "run.start", confirmed).await;
        }
        assert!(frame.get("error").is_none(), "run.start: {frame}");
        let run_id = frame["result"]["runId"].as_str().unwrap().to_owned();
        let opened = window
            .call("run.attach", json!({"runId": run_id}))
            .await;
        let stream = opened["streamId"].clone();
        window.conn.sink.send(json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": stream, "credit": 1_000_000}}));
        // 출력이 온 시각을 채널로(받는 쪽이 끊김 동안에도 계속 읽는다).
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Instant>();
        let Connection { sink, mut source } = window.conn;
        let reader = AbortOnDrop(tokio::spawn(async move {
            while let Some(frame) = source.recv().await {
                if frame["method"] == "stream.chunk"
                    && frame["params"]["streamId"] == stream
                    && frame["params"]["data"]["kind"] == "output"
                {
                    let _ = tx.send(Instant::now());
                }
            }
        }));
        tokio::time::timeout(Duration::from_secs(30), rx.recv())
            .await
            .expect("no run output")
            .unwrap();
        let mut state = host.state();
        let mut out = Vec::new();
        for i in 0..runs {
            let link = host.link().unwrap();
            let restored = if let Some(container) = &container {
                let docker = |verb: &str| {
                    let ok = Command::new("docker")
                        .args([verb, container])
                        .status()
                        .unwrap()
                        .success();
                    assert!(ok, "docker {verb}");
                };
                docker("pause");
                tokio::time::timeout(
                    Duration::from_secs(30),
                    state.wait_for(|s| *s == LinkState::Reconnecting),
                )
                .await
                .expect("the link did not notice the pause")
                .unwrap();
                tokio::time::sleep(Duration::from_secs(1)).await;
                while rx.try_recv().is_ok() {}
                docker("unpause");
                Instant::now()
            } else {
                while rx.try_recv().is_ok() {}
                let pattern = format!("{}/pitwall-relay", site.base);
                let (head, last) = pattern.split_at(pattern.len() - 1);
                let killed = Command::new("pkill")
                    .args(["-f", &format!("{head}[{last}]' proxy")])
                    .status()
                    .unwrap()
                    .success();
                assert!(killed, "no local ssh process to cut");
                Instant::now()
            };
            let output = tokio::time::timeout(Duration::from_secs(60), rx.recv())
                .await
                .expect("the run output did not resume within 60 s")
                .unwrap();
            tokio::time::timeout(
                Duration::from_secs(60),
                state.wait_for(|s| matches!(s, LinkState::Connected { .. })),
            )
            .await
            .expect("no reattach within 60 s")
            .unwrap();
            let connected = Instant::now();
            out.push(json!({
                "index": i,
                "cut": if container.is_some() { "docker pause" } else { "kill ssh" },
                "output_resumed_ms": output.saturating_duration_since(restored).as_secs_f64() * 1000.0,
                "connected_ms_upper": connected.saturating_duration_since(restored).as_secs_f64() * 1000.0,
                "same_link": Arc::ptr_eq(&link, &host.link().unwrap()),
            }));
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        drop(reader);
        drop(sink);
        drop(welcome);
        host.detach();
        out
    });
    emit("relay-reattach", json!({"runs": results}));
}
