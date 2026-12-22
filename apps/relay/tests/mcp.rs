//! 바이너리 시험: `pitwall-relay mcp`(18-m7-plan M7-20 ①). 원격 머신의 에이전트가 이 명령으로 그 머신의 Relay 에 붙는다 — 데몬이
//! 없으면 띄우고(헤드리스는 없다) MCP 소켓에 붙어 stdio 를 잇는다. 사람이 고른 `pitwall` 링크(M7-P12)로 불러도 같다. 실제 SSH 는
//! 쓰지 않는다 — 임시 `PITWALL_*_DIR` 로 이 기기에서 띄운다.

#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall-relay");

/// 시험의 임시 루트. 시험이 실패하면 지우지 않는다 — 시험이 띄우게 한 데몬이 늦게 떠도(바쁜 기기에서 받기 시한을 넘김) 지워진 폴더의
/// 기본 설정(유휴 30분 · LAN 듣기)이 아니라 이 루트의 설정(유휴 10초 · 듣기 없음)을 읽고 스스로 끝나게(V1-08 리뷰 권고 6).
struct Root(Option<tempfile::TempDir>);

impl Root {
    fn new() -> Self {
        Self(Some(tempfile::tempdir().unwrap()))
    }

    fn path(&self) -> &Path {
        self.0.as_ref().unwrap().path()
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        if std::thread::panicking()
            && let Some(dir) = self.0.take()
        {
            eprintln!(
                "keeping {} for a daemon that may still start",
                dir.keep().display()
            );
        }
    }
}

fn relay(program: &Path, root: &Path, args: &[&str]) -> Command {
    let config = root.join("config/relay/relay.toml");
    if !config.exists() {
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        std::fs::write(
            &config,
            "schema = 1\n[idle]\nexit_after = \"10s\"\n[listen]\ninterfaces = []\n",
        )
        .unwrap();
    }
    let mut command = Command::new(program);
    command.args(args);
    for (var, leaf) in [
        ("PITWALL_CONFIG_DIR", "config"),
        ("PITWALL_DATA_DIR", "data"),
        ("PITWALL_STATE_DIR", "state"),
        ("PITWALL_CACHE_DIR", "cache"),
    ] {
        command.env(var, root.join(leaf));
    }
    // 데몬은 `$HOME` 의 상주 단위를 읽는다 — 진짜 HOME 에 닿지 않게(리뷰 F1, 진짜면 바이너리가 멈춘다).
    command
        .env("HOME", root.join("home"))
        .env("XDG_CONFIG_HOME", root.join("home/.config"));
    command
}

fn alive(pid: i32) -> bool {
    // SAFETY: 신호 0 은 존재만 묻는다.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// 시험이 띄운 데몬을 끝낸다(SIGTERM).
struct Daemon(i32);

impl Drop for Daemon {
    fn drop(&mut self) {
        // SAFETY: 이 시험이 띄운 데몬의 pid 다.
        unsafe { libc::kill(self.0, libc::SIGTERM) };
        let deadline = Instant::now() + Duration::from_secs(10);
        while alive(self.0) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn daemon_of(root: &Path) -> Daemon {
    let out = relay(Path::new(BIN), root, &["status"]).output().unwrap();
    assert!(out.status.success(), "{out:?}");
    let status: Value = serde_json::from_slice(&out.stdout).unwrap();
    Daemon(i32::try_from(status["pid"].as_i64().unwrap()).unwrap())
}

/// MCP 세션 하나: initialize → tools/list. 돌려주는 것은 툴 목록.
fn session(program: &Path, root: &Path, args: &[&str]) -> Vec<Value> {
    let mut child = relay(program, root, args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut send = |frame: Value| {
        let mut line = serde_json::to_vec(&frame).unwrap();
        line.push(b'\n');
        stdin.write_all(&line).unwrap();
        stdin.flush().unwrap();
    };
    send(
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "remote-agent", "version": "1"}}}),
    );
    let Some(first) = lines.next() else {
        // stdout 이 닫혔다 — `mcp` 가 끝났다. 그 까닭(stderr)과 종료 코드를 실패에 싣는다.
        let status = child.wait().unwrap();
        let mut said = String::new();
        std::io::Read::read_to_string(&mut child.stderr.take().unwrap(), &mut said).unwrap();
        panic!("no initialize answer: `mcp` ended with {status:?}: {said}");
    };
    let init: Value = serde_json::from_str(&first.unwrap()).unwrap();
    assert!(init["result"]["serverInfo"].is_object(), "{init}");
    send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    send(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}));
    let listed = loop {
        let frame: Value =
            serde_json::from_str(&lines.next().expect("no tools/list answer").unwrap()).unwrap();
        if frame["id"] == json!(2) {
            break frame;
        }
    };
    drop(send);
    drop(stdin);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success(), "{status:?}");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "`mcp` did not end after stdin closed"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    listed["result"]["tools"].as_array().unwrap().clone()
}

/// 데몬이 없으면 `mcp` 가 띄우고 붙는다. 세션은 앱 세션이다(헤드리스 안내가 없고 코어 밖 툴이 있다) · `checkout` 을 내지 않는다.
/// `pitwall` 이름(사람이 고른 링크)으로 부른 `pitwall mcp` 도 같은 데몬에 붙는다. Desktop 의 `$STATE/mcp` 에 쓰지 않는다.
#[test]
fn mcp_starts_the_daemon_and_serves_the_relay_session() {
    let dir = Root::new();
    let root = dir.path().canonicalize().unwrap();
    let tools = session(Path::new(BIN), &root, &["mcp"]);
    let _daemon = daemon_of(&root);
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"run_config_upsert"), "{names:?}");
    assert!(names.contains(&"project_list"), "{names:?}");
    for tool in &tools {
        assert!(
            tool["inputSchema"]["properties"].get("checkout").is_none(),
            "{}",
            tool["name"]
        );
    }

    let link = root.join("bin/pitwall");
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(BIN, &link).unwrap();
    let again = session(&link, &root, &["mcp"]);
    assert_eq!(again.len(), tools.len());
    assert!(
        !root.join("state/mcp").exists(),
        "the relay wrote under the desktop's state"
    );
}

/// `mcp` 의 모르는 인자는 쓰는 법과 2.
#[test]
fn mcp_refuses_unknown_arguments() {
    let dir = Root::new();
    let out = relay(Path::new(BIN), dir.path(), &["mcp", "--headless"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stderr).contains("usage: pitwall-relay mcp"));
    assert!(out.stdout.is_empty());
}

/// `pitwall-relay tool`(M7-P12): 데몬이 없으면 띄우고 그 MCP 소켓에 CLI 로 붙는다. `list` 는 Relay 의 툴, 붙은 owner Desktop 이 없는
/// 동안 `write` 이상은 거절(종료 3 — M7-D10 ④, `auto_approve` 에 들어도). `pitwall tool` 링크로도 같다.
#[test]
fn tool_starts_the_daemon_and_is_judged_like_an_agent() {
    let dir = Root::new();
    let root = dir.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("config/relay")).unwrap();
    std::fs::write(
        root.join("config/relay/settings.toml"),
        "schema = 1\n[mcp]\nauto_approve = [\"write\"]\n",
    )
    .unwrap();
    let listed = relay(Path::new(BIN), &root, &["tool", "list"])
        .output()
        .unwrap();
    // 먼저 본다 — 데몬이 없으면 `daemon_of` 가 `status` 의 실패로 이 까닭을 가린다.
    assert!(listed.status.success(), "{listed:?}");
    let _daemon = daemon_of(&root);
    let out = String::from_utf8_lossy(&listed.stdout);
    assert!(out.contains("run_config_upsert"), "{out}");

    let link = root.join("bin/pitwall");
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(BIN, &link).unwrap();
    let refused = relay(&link, &root, &["tool", "project_register", "--root", "/"])
        .output()
        .unwrap();
    assert_eq!(refused.status.code(), Some(3), "{refused:?}");
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains("no Pitwall desktop is connected"),
        "{refused:?}"
    );
}

/// 데몬이 늦어도 `tool` 의 stdout 은 툴의 출력뿐이고 정상으로 끝난다 — 기다린다는 한 줄은 stderr 에만 있다. 떠 있는 데몬에 붙으면
/// stderr 는 비어 있다.
#[test]
fn a_slow_daemon_is_announced_on_stderr_without_touching_the_tool_output() {
    let dir = Root::new();
    let root = dir.path().canonicalize().unwrap();
    let held = common::HeldDaemon::new(root.join("config/relay/relay.toml"));
    let mut child = relay(Path::new(BIN), &root, &["tool", "list"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stderr = BufReader::new(child.stderr.take().unwrap());
    let mut said = String::new();
    stderr.read_line(&mut said).unwrap();
    held.release();
    let slow = child.wait_with_output().unwrap();
    std::io::Read::read_to_string(&mut stderr, &mut said).unwrap();
    assert!(slow.status.success(), "{slow:?}: {said}");
    let _daemon = daemon_of(&root);
    assert_eq!(said.lines().count(), 1, "{said}");
    assert!(
        said.starts_with("pitwall tool: still waiting for the relay daemon"),
        "{said}"
    );

    let quick = relay(Path::new(BIN), &root, &["tool", "list"])
        .output()
        .unwrap();
    assert!(quick.status.success(), "{quick:?}");
    assert!(quick.stderr.is_empty(), "{quick:?}");
    assert!(!quick.stdout.is_empty());
    assert_eq!(
        String::from_utf8_lossy(&slow.stdout),
        String::from_utf8_lossy(&quick.stdout)
    );
}

/// 데몬이 늦어도 `mcp` 의 stdout 첫 줄은 MCP 답이고, stdin 을 닫으면 정상으로 끝난다.
#[test]
fn a_slow_daemon_is_announced_on_stderr_without_touching_the_mcp_stream() {
    let dir = Root::new();
    let root = dir.path().canonicalize().unwrap();
    let held = common::HeldDaemon::new(root.join("config/relay/relay.toml"));
    let mut child = relay(Path::new(BIN), &root, &["mcp"])
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "remote-agent", "version": "1"}}})
    )
    .unwrap();
    let mut stderr = BufReader::new(child.stderr.take().unwrap());
    let mut said = String::new();
    stderr.read_line(&mut said).unwrap();
    held.release();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let first = lines.next().expect("no initialize answer").unwrap();
    let init: Value = serde_json::from_str(&first).unwrap();
    assert_eq!(init["id"], json!(1), "{init}");
    assert!(init["result"]["serverInfo"].is_object(), "{init}");
    let _daemon = daemon_of(&root);
    drop(stdin);
    std::io::Read::read_to_string(&mut stderr, &mut said).unwrap();
    assert!(child.wait().unwrap().success(), "{said}");
    assert_eq!(said.lines().count(), 1, "{said}");
    assert!(
        said.starts_with("pitwall-relay mcp: still waiting for the relay daemon"),
        "{said}"
    );
}
