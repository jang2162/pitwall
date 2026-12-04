//! 조립한 Host 를 링크 너머에 둔 시험(18-m7-plan M7-03 ② · M7-02 ②). Relay 자리는 `pw_link::serve` 가 조립한 Host 를 메모리
//! 전송으로 내놓고, Desktop 자리는 `pw_link::RemoteHost` 다.
//!
//! - 링크의 role 은 링크가 증명한 기기의 role 이다 — `readonly` 기기의 링크가 `owner` · `Project` 범위를 주장해도 `fs.write` ·
//!   `mcp.approval.answer` 는 role 로 거절된다(자르기를 걷으면 실패).
//! - 페어링 표에 없는 기기의 링크는 서지 않는다 — owner · `Project` 범위를 얻지 못하고 승인 답에 닿지 못한다(증명 검사를 걷으면
//!   실패).
//! - 채널을 닫으면 Host 의 그 연결이 닫힌다 — 그 연결로 연 터미널의 셸이 끝난다.

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use pw_core::registry::NewProject;
use pw_core::{Connection, Host, HostError};
use pw_db::secret::MemorySecretStore;
use pw_link::{
    DesktopIdentity, DeviceKey, DialError, Expect, LinkLimits, Pairing, PairingTable, RejectReason,
    RelayIdentity, RelayParts, RemoteHost, Versions,
};
use pw_rpc::{Caller, ConnectionScope, Role};
use serde_json::json;

/// 연결 수를 세는 Relay 쪽 Host.
struct Counted {
    inner: pw_core::LocalHost,
    connects: AtomicUsize,
}

impl Host for Counted {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn connect(&self, caller: Caller) -> pw_core::BoxFuture<'_, Result<Connection, HostError>> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        self.inner.connect(caller)
    }
}

struct Linked {
    host: Arc<Counted>,
    /// 조립한 Host 의 남은 일(터미널의 출력 읽기 상태를 실패 메시지에 싣는다 — 19-v1-plan V1-36). 읽는 `output_state` 가 유닉스에만 있다.
    #[cfg(unix)]
    activity: pw_host::Activity,
    remote: RemoteHost,
    project: String,
    root: std::path::PathBuf,
}

/// 조립한 Host(프로젝트 하나)를 Relay 로 두고, `paired` role 로 페어링한(또는 하지 않은) Desktop 을 붙인다.
async fn linked(base: &std::path::Path, paired: Option<Role>) -> (Linked, Result<(), DialError>) {
    linked_as(base, paired, false).await
}

/// `relay` 면 Relay 의 조립(`assemble_relay` — Host 수명 터미널)을 링크 너머에 둔다.
async fn linked_as(
    base: &std::path::Path,
    paired: Option<Role>,
    relay: bool,
) -> (Linked, Result<(), DialError>) {
    let assemble = if relay {
        common::assemble_relay
    } else {
        common::assemble
    };
    // 터미널 시험이 사람의 셸 시작 파일에 기대지 않게(19-v1-plan V1-33).
    #[cfg(unix)]
    common::quiet_shell(&base.join("relay"));
    let assembled = assemble(
        &base.join("relay"),
        Arc::new(MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    let root = base.join("repo");
    std::fs::create_dir_all(&root).unwrap();
    let project = assembled
        .host
        .registry()
        .unwrap()
        .create(NewProject {
            root: root.clone(),
            ..Default::default()
        })
        .unwrap()
        .id;
    if relay {
        // Relay 의 터미널이 Host 수명인 것은 신뢰한 프로젝트뿐이다(미신뢰는 연결 수명 — 18-m7-plan M7-09 ②).
        assembled
            .host
            .registry()
            .unwrap()
            .set_trust(&project, true)
            .unwrap();
    }
    let host = Arc::new(Counted {
        inner: assembled.host,
        connects: AtomicUsize::new(0),
    });
    #[cfg(unix)]
    let activity = assembled.activity;
    let versions = Versions::new("0.0.0", "dev");
    let relay_key = Arc::new(DeviceKey::generate().unwrap());
    let desktop_key = Arc::new(DeviceKey::generate().unwrap());
    let pairings = PairingTable::new(
        paired
            .map(|role| Pairing {
                key: desktop_key.public(),
                role,
                name: "mac".into(),
            })
            .into_iter()
            .collect(),
    );
    let (transport, acceptor) = pw_link::transport::memory(256 * 1024);
    let parts = RelayParts {
        identity: Arc::new(RelayIdentity {
            key: Arc::clone(&relay_key),
            versions: versions.clone(),
        }),
        pairings,
        host: Arc::clone(&host) as Arc<dyn Host>,
        limits: LinkLimits::default(),
        resumes: pw_link::Resumes::default(),
    };
    tokio::spawn(async move {
        while let Some(stream) = acceptor.accept().await {
            let parts = parts.clone();
            tokio::spawn(async move {
                let _ = pw_link::serve(stream, &parts).await;
            });
        }
    });
    let remote = RemoteHost::new(
        "mini",
        Arc::new(transport),
        Arc::new(DesktopIdentity {
            key: desktop_key,
            versions,
        }),
        Expect::Machine(relay_key.id()),
        LinkLimits::default(),
    );
    let attached = remote.attach().await.map(|_| ());
    (
        Linked {
            host,
            #[cfg(unix)]
            activity,
            remote,
            project,
            root,
        },
        attached,
    )
}

/// 프로젝트 창의 주장(owner · 그 프로젝트 범위).
fn project_window(project: &str) -> Caller {
    Caller {
        role: Role::Owner,
        scope: ConnectionScope::Project(project.to_owned()),
        window: Some(format!("project-{project}")),
    }
}

fn base() -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let base = pw_core::registry::path::simplify(std::fs::canonicalize(tmp.path()).unwrap());
    (tmp, base)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_readonly_link_claiming_owner_cannot_write_or_answer_approvals() {
    let (_tmp, base) = base();
    let (linked, attached) = linked(&base, Some(Role::Readonly)).await;
    attached.unwrap();
    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();

    let file = linked.root.join("a.txt");
    let denied = common::call(
        &mut window,
        1,
        "fs.write",
        json!({
            "projectId": linked.project,
            "path": file.display().to_string(),
            "content": {"kind": "text", "text": "hello"},
        }),
    )
    .await
    .unwrap_err();
    assert_eq!(
        denied["code"],
        json!(pw_rpc::code::PERMISSION_DENIED),
        "{denied}"
    );
    assert_eq!(denied["data"]["role"], "readonly", "{denied}");
    assert!(!file.exists());

    let denied = common::call(
        &mut window,
        2,
        "mcp.approval.answer",
        json!({"id": 1, "answer": "once"}),
    )
    .await
    .unwrap_err();
    assert_eq!(
        denied["code"],
        json!(pw_rpc::code::PERMISSION_DENIED),
        "{denied}"
    );
    assert_eq!(denied["data"]["role"], "readonly", "{denied}");

    // 읽기는 된다.
    common::call(&mut window, 3, "host.info", serde_json::Value::Null)
        .await
        .unwrap();
}

/// 같은 주장이 증명된 owner 링크에서는 지난다 — 위 시험의 거절이 role 자르기 때문임을 보인다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_proven_owner_link_writes_with_its_project_scope() {
    let (_tmp, base) = base();
    let (linked, attached) = linked(&base, Some(Role::Owner)).await;
    attached.unwrap();
    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();
    let file = linked.root.join("a.txt");
    common::call(
        &mut window,
        1,
        "fs.write",
        json!({
            "projectId": linked.project,
            "path": file.display().to_string(),
            "content": {"kind": "text", "text": "hello"},
        }),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "hello");
}

/// 데몬 소켓에 붙었지만 기기 키를 증명하지 못한(페어링 표에 없는) 링크는 서지 않는다 — owner · `Project` 범위를 얻지 못하고
/// 승인 답(`mcp.approval.answer`)에 닿지 못한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unproven_link_gets_no_owner_scope_and_cannot_answer_approvals() {
    let (_tmp, base) = base();
    let (linked, attached) = linked(&base, None).await;
    assert_eq!(
        attached.unwrap_err(),
        DialError::Rejected(RejectReason::Unpaired)
    );
    let result = linked.remote.connect(project_window(&linked.project)).await;
    assert!(
        matches!(result, Err(HostError::Disconnected(_))),
        "{:?}",
        result.err()
    );
    assert_eq!(
        linked.host.connects.load(Ordering::SeqCst),
        0,
        "a connection reached the host"
    );
}

/// 채널을 닫으면 그 연결로 연 터미널의 셸이 끝난다(Host 의 연결 수명 — 18-m7-plan M7-03 시험 ②). Desktop 의 조립이다 — Relay 의
/// 조립은 아래 시험(Host 수명).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_channel_ends_the_terminal_shell_on_the_host() {
    let (_tmp, base) = base();
    let (linked, attached) = linked(&base, Some(Role::Owner)).await;
    attached.unwrap();
    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();
    let opened = common::call(
        &mut window,
        1,
        "terminal.create",
        json!({"projectId": linked.project, "cols": 80, "rows": 24}),
    )
    .await
    .unwrap();
    let stream = opened["streamId"].clone();
    window.sink.send(
        json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": stream, "credit": 1000}}),
    );
    let pid = loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(20), window.source.recv())
            .await
            .expect("no terminal output")
            .expect("connection closed");
        if frame["method"] == "stream.chunk" && frame["params"]["data"]["kind"] == "started" {
            break frame["params"]["data"]["pid"]
                .as_u64()
                .expect("the shell pid") as u32;
        }
    };
    assert!(alive(pid), "the shell is not running");

    drop(window);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while alive(pid) {
        assert!(
            std::time::Instant::now() < deadline,
            "the shell outlived the closed channel"
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// 스트림의 첫 항목 `kind` 가 나올 때까지 받아 그 항목을 준다.
#[cfg(unix)]
async fn stream_item(window: &mut Connection, kind: &str) -> serde_json::Value {
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(20), window.source.recv())
            .await
            .unwrap_or_else(|_| panic!("no {kind} item"))
            .expect("connection closed");
        if frame["method"] == "stream.chunk" && frame["params"]["data"]["kind"] == kind {
            return frame["params"]["data"].clone();
        }
    }
}

/// Relay 의 조립에서는 채널(연결)이 닫혀도 터미널의 셸이 살고, 새 채널이 `terminal.attach` 로 다시 붙어 입력 · 출력이 이어진다
/// (18-m7-plan M7-09 ② ③ — Relay 조립의 터미널을 연결 수명으로 되돌리면 실패).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_relay_terminal_outlives_the_channel_and_a_new_channel_attaches() {
    let (_tmp, base) = base();
    relay_terminal_round_trip(&base).await;
}

/// 사람의 셸 시작 파일이 무엇을 해도 링크 터미널 시험은 같다(19-v1-plan V1-33). 이 시험은 셸이 읽는 시작 파일 자리를 시끄럽게
/// 만든다 — `ZDOTDIR`(zsh) · `ENV`(대화형 sh)가 첫 입력을 먹는 파일을 가리킨다(oh-my-zsh 의 업데이트 질문처럼). `SHELL` · `HOME` 은
/// 사람의 것 그대로다. 시험 Host 가 기본 셸(`$SHELL -l`)을 띄우면(`common::quiet_shell` 을 걷으면) 사람의 셸이 zsh 인 기기에서
/// `echo` 가 먹혀 실패한다(bash 인 기기에서는 이 되돌림이 드러나지 않는다 — bash 는 둘 다 읽지 않는다).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_terminal_does_not_depend_on_the_humans_shell_startup_files() {
    let (_tmp, base) = base();
    let noisy = base.join("rc");
    std::fs::create_dir_all(&noisy).unwrap();
    // zsh 는 한 글자를, sh 는 한 줄을 먹는다 — 어느 쪽이든 `echo AGAIN-…` 이 돌지 않는다.
    std::fs::write(
        noisy.join(".zshrc"),
        "printf 'Update oh-my-zsh? [Y/n] '; read -k 1 -s _answer\n",
    )
    .unwrap();
    std::fs::write(
        noisy.join("env.sh"),
        "printf 'Update? [Y/n] '; read _answer\n",
    )
    .unwrap();
    // SAFETY: 이 시험은 제 프로세스에서 돈다(nextest). 환경을 읽는 Host · 로그인 셸을 띄우기 전에 바꾼다.
    unsafe {
        std::env::set_var("ZDOTDIR", &noisy);
        std::env::set_var("ENV", noisy.join("env.sh"));
    }
    relay_terminal_round_trip(&base).await;
}

/// Relay 조립의 터미널을 열고, 채널을 닫았다가 새 채널로 다시 붙어 입력을 보내고 그 출력을 받는다.
#[cfg(unix)]
async fn relay_terminal_round_trip(base: &std::path::Path) {
    let (linked, attached) = linked_as(base, Some(Role::Owner), true).await;
    attached.unwrap();
    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();
    let opened = common::call(
        &mut window,
        1,
        "terminal.create",
        json!({"projectId": linked.project, "cols": 80, "rows": 24}),
    )
    .await
    .unwrap();
    window.sink.send(
        json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": opened["streamId"], "credit": 1000}}),
    );
    let started = stream_item(&mut window, "started").await;
    let pid = started["pid"].as_u64().unwrap() as u32;
    let terminal = started["terminalId"].clone();
    drop(window);

    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();
    // 시간으로 짐작하지 않고 Relay 가 앞 채널의 끝을 처리해 터미널이 떼어진 것을 기다린다(V1-36).
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let mut id = 100;
    loop {
        let listed = common::call(
            &mut window,
            id,
            "terminal.list",
            json!({"projectId": linked.project}),
        )
        .await
        .unwrap();
        assert_eq!(listed["terminals"][0]["terminalId"], terminal, "{listed}");
        if listed["terminals"][0]["attached"] == false {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the terminal is still attached 20 s after its channel closed: {listed}"
        );
        id += 1;
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(alive(pid), "the relay's shell died with its channel");
    let opened = common::call(
        &mut window,
        2,
        "terminal.attach",
        json!({"terminalId": terminal, "since": 0}),
    )
    .await
    .unwrap();
    window.sink.send(
        json!({"jsonrpc": "2.0", "method": "stream.credit", "params": {"streamId": opened["streamId"], "credit": 1000}}),
    );
    let attached = stream_item(&mut window, "attached").await;
    // 셸이 이미 끝난 터미널에 붙었는지 · 출력이 멈췄는지를 가른다(CI run 45348060085 의 「no output item」 — 원인 미확인).
    assert_eq!(attached["terminal"]["exited"], false, "{attached}");
    // `common::call` 은 응답을 기다리는 동안 다른 프레임을 버린다 — 셸의 메아리 · 출력이 `terminal.input` 응답보다 먼저 오면(느린
    // CI) 그것까지 버려져 출력을 영영 기다렸다(19-v1-plan V1-36 의 「다시 붙은 뒤 출력 없음」, CI run 47308333863). 입력은 보내기만
    // 하고 그 응답은 아래 읽기에서 본다.
    window.sink.send(json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "terminal.input",
        "params": {"terminalId": terminal, "data": "echo AGAIN-$((6*7))\n"},
    }));
    let mut text = String::new();
    while !text.contains("AGAIN-42") {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(20), window.source.recv())
            .await
            .unwrap_or_else(|_| {
                panic!(
                    "no output for 20 s after {text:?} — shell {}; {}",
                    shell_state(pid),
                    output_state(&linked, &terminal)
                )
            })
            .expect("connection closed");
        if frame["id"] == 3 {
            assert!(frame.get("error").is_none(), "terminal.input: {frame}");
            continue;
        }
        assert_ne!(
            frame["method"],
            "stream.end",
            "{frame} after {text:?}; {}",
            output_state(&linked, &terminal)
        );
        if frame["method"] != "stream.chunk" {
            continue;
        }
        let item = &frame["params"]["data"];
        assert_eq!(item["kind"], "output", "{item} after {text:?}");
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(item["data"].as_str().unwrap())
            .unwrap();
        text.push_str(&String::from_utf8_lossy(&bytes));
    }
    common::call(
        &mut window,
        4,
        "terminal.close",
        json!({"terminalId": terminal}),
    )
    .await
    .unwrap();
}

/// Relay 쪽 PTY 의 출력 읽기 상태(`Pty::output_state`) — 「다시 붙은 뒤 출력 없음」 을 가른다(19-v1-plan V1-36).
#[cfg(unix)]
fn output_state(linked: &Linked, terminal: &serde_json::Value) -> String {
    let id = terminal
        .as_u64()
        .and_then(|id| u32::try_from(id).ok())
        .expect("terminal id");
    linked
        .activity
        .terminal_output_state(id)
        .unwrap_or_else(|| "the terminal is gone".into())
}

/// 셸의 상태 · 대기 자리 · 제어 터미널과, 그 터미널을 연 프로세스(`lsof` — 다른 프로세스가 물려받았는지, 19-v1-plan V1-37).
#[cfg(unix)]
fn shell_state(pid: u32) -> String {
    let run = |program: &str, args: &[&str]| {
        std::process::Command::new(program)
            .args(args)
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
            .unwrap_or_else(|e| format!("{program}: {e}"))
    };
    let ps = run("ps", &["-o", "stat=,wchan=,tty=", "-p", &pid.to_string()]);
    let holders = held_tty(&ps)
        .map(|tty| run("lsof", &["-F", "pc", &format!("/dev/{tty}")]).replace('\n', " "))
        .unwrap_or_default();
    format!("[{ps}] tty held by [{holders}]")
}

/// `ps -o stat=,wchan=,tty=` 의 줄에서 제어 터미널 이름. 쥔 터미널이 없으면 macOS 는 `??`, Linux 는 `?` 를 낸다.
#[cfg(unix)]
fn held_tty(ps: &str) -> Option<&str> {
    ps.split_whitespace()
        .nth(2)
        .filter(|tty| !matches!(*tty, "??" | "?"))
}

#[cfg(unix)]
#[test]
fn a_shell_without_a_terminal_names_none() {
    assert_eq!(held_tty("Ss+ - ttys004"), Some("ttys004"));
    assert_eq!(held_tty("Ss - ??"), None);
    assert_eq!(held_tty("Ss do_wait ?"), None);
}

#[cfg(unix)]
fn alive(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// 18-m7-plan M7-14: 다른 머신 체크아웃의 `run.start` 는 **그 머신의** 신뢰 · 구성으로 돈다 — 미신뢰 프로젝트면 그 머신이 링크 너머로
/// `untrusted` 를 낸다(Desktop 쪽 판정이 아니다). 신뢰한 뒤 사람이 화면에서 확인하고 띄우면(첫 실행 확인 7001 → 해시) 「사람이 본
/// 구성」 기록이 그 머신(Relay)의 `state.db` 에 남는다(M6-11 — 다음 에이전트 실행이 그 머신에서 그 기록을 본다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_remote_run_starts_under_that_machines_trust_and_is_recorded_there() {
    let (_tmp, base) = base();
    let (linked, attached) = linked_as(&base, Some(Role::Owner), true).await;
    attached.unwrap();
    let registry = linked.host.inner.registry().unwrap().clone();
    let dir = linked.root.join(".pitwall/run");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("dev.toml"),
        "schema = 1\nname = \"dev\"\ntype = \"shell\"\ncommand = \"sleep 30\"\n",
    )
    .unwrap();
    registry.set_trust(&linked.project, false).unwrap();
    let mut window = linked
        .remote
        .connect(project_window(&linked.project))
        .await
        .unwrap();
    let start = |confirmed: serde_json::Value| json!({ "projectId": linked.project, "configId": "dev", "confirmed": confirmed });

    let refused = common::call(&mut window, 1, "run.start", start(json!(null)))
        .await
        .unwrap_err();
    assert_eq!(
        refused["code"],
        json!(pw_rpc::code::PERMISSION_DENIED),
        "{refused}"
    );
    assert_eq!(refused["data"]["reason"], "untrusted", "{refused}");
    assert_eq!(registry.run_seen(&linked.project, "dev").unwrap(), None);

    // 그 머신에서 신뢰한 뒤: 처음은 확인을 묻고(7001), 본 해시를 실어 띄우면 그 머신에 기록이 남는다.
    registry.set_trust(&linked.project, true).unwrap();
    let asked = common::call(&mut window, 2, "run.start", start(json!(null)))
        .await
        .unwrap_err();
    assert_eq!(asked["code"], json!(7001), "{asked}");
    let hash = asked["data"]["hash"].clone();
    let run = common::call(&mut window, 3, "run.start", start(hash))
        .await
        .unwrap();
    assert!(
        registry.run_seen(&linked.project, "dev").unwrap().is_some(),
        "the person's run was not recorded on that machine"
    );
    let stopped = common::call(&mut window, 4, "run.stop", json!({ "runId": run["runId"] })).await;
    assert!(stopped.is_ok(), "{stopped:?}");
}
