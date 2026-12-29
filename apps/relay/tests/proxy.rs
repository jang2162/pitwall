//! 바이너리 시험: `pitwall-relay proxy` 가 데몬을 띄우고 붙는다(18-m7-plan M7-04 ②). 실제 SSH 는 쓰지 않는다 — 임시
//! `PITWALL_*_DIR` 로 이 기기에서 띄운다.

#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall-relay");

/// 갓 띄운 프로세스의 사건을 기다리는 감시 상한 — 「빠르다」 의 기준이 아니다. macOS 는 실행 파일 검사가 끝날 때까지 프로세스를 첫
/// 명령 앞에 세워 두므로(바쁜 기기에서 몇 초씩) 짧게 두지 않는다.
const STUCK: Duration = Duration::from_secs(60);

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

fn relay(root: &Path, args: &[&str]) -> Command {
    // 시험이 모르는 데몬(동시에 뜬 proxy 가 늦게 띄워 시험이 끈 데몬 뒤에 자리를 쥔 것 등)이 시험 뒤에 30분 남지 않게 유휴 시한을
    // 짧게 둔다. 시험이 relay.toml 을 따로 쓰면 그것을 쓴다.
    let config = root.join("config/relay/relay.toml");
    if !config.exists() {
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        std::fs::write(
            &config,
            "schema = 1\n[idle]\nexit_after = \"10s\"\n[listen]\ninterfaces = []\n",
        )
        .unwrap();
    }
    let mut command = Command::new(BIN);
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

fn frame(value: &serde_json::Value) -> Vec<u8> {
    let body = serde_json::to_vec(value).unwrap();
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend(body);
    out
}

/// `Content-Length` 틀 하나를 읽는다.
fn read_frame(read: &mut impl Read) -> serde_json::Value {
    let mut header = Vec::new();
    let mut byte = [0u8; 1];
    while !header.ends_with(b"\r\n\r\n") {
        assert_eq!(
            read.read(&mut byte).unwrap(),
            1,
            "the proxy closed before a frame"
        );
        header.push(byte[0]);
    }
    let header = String::from_utf8(header).unwrap();
    let length: usize = header
        .trim()
        .strip_prefix("Content-Length: ")
        .expect("Content-Length")
        .parse()
        .unwrap();
    let mut body = vec![0u8; length];
    read.read_exact(&mut body).unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// proxy 하나를 띄워 `status` 를 묻고 답을 받는다. proxy 는 stdin 을 닫으면 끝난다.
fn status_through_proxy(root: &Path) -> (serde_json::Value, Duration) {
    let started = Instant::now();
    let mut proxy = relay(root, &["proxy"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = proxy.stdin.take().unwrap();
    stdin
        .write_all(&frame(&serde_json::json!({"kind": "status"})))
        .unwrap();
    stdin.flush().unwrap();
    let mut stdout = proxy.stdout.take().unwrap();
    let answer = read_frame(&mut stdout);
    let took = started.elapsed();
    drop(stdin);
    finish(proxy);
    assert_eq!(answer["kind"], serde_json::json!("result"), "{answer}");
    (answer["body"].clone(), took)
}

fn finish(mut child: Child) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while child.try_wait().unwrap().is_none() {
        assert!(
            Instant::now() < deadline,
            "the proxy did not end after stdin closed"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn alive(pid: i32) -> bool {
    // SAFETY: 신호 0 은 존재만 묻는다.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// 시험이 띄운 데몬을 끝낸다(SIGTERM) — 끝날 때까지 기다린다.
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

/// 같은 판 proxy 둘이(동시에 떠도) 데몬 하나에 붙는다 — 둘째는 첫째가 띄운 데몬에 붙거나, 둘이 함께 띄운 데몬 중 소켓 자리를 쥔
/// 하나에 붙는다(18-m7-plan M7-04 시험 ⑤). 데몬 기동 → 첫 응답 시간을 잰다(가벼움 — M7-P13 의 출발값 < 300 ms).
#[test]
fn two_proxies_of_one_version_share_one_daemon() {
    let dir = Root::new();
    let root = dir.path().to_path_buf();
    let other = root.clone();
    let (first, second) = std::thread::scope(|s| {
        let a = s.spawn(|| status_through_proxy(&root));
        let b = s.spawn(|| status_through_proxy(&other));
        (a.join().unwrap(), b.join().unwrap())
    });
    let pid = first.0["pid"].as_i64().unwrap() as i32;
    let _daemon = Daemon(pid);
    assert_eq!(
        first.0["pid"], second.0["pid"],
        "two daemons for one version"
    );
    eprintln!(
        "proxy spawn -> first answer: {:?} / {:?} (two proxies at once)",
        first.1, second.1
    );

    // 세 번째 proxy 는 떠 있는 데몬에 곧바로 붙는다.
    let (third, took) = status_through_proxy(&root);
    assert_eq!(third["pid"], first.0["pid"]);
    eprintln!("proxy -> running daemon answer: {took:?}");

    // 판 하나에 소켓 하나 — `$STATE/relay/<채널>-<판>.sock`(0600) 과 폴더(0700).
    use std::os::unix::fs::PermissionsExt;
    let state = root.join("state/relay");
    let socket = state.join(format!(
        "{}-{}.sock",
        option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
        env!("CARGO_PKG_VERSION")
    ));
    assert_eq!(
        std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        std::fs::metadata(&state).unwrap().permissions().mode() & 0o777,
        0o700
    );
    // 로그는 `$STATE/relay/logs/relay.<날짜>.log`.
    let logs: Vec<_> = std::fs::read_dir(state.join("logs"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(
        logs.iter()
            .any(|name| name.starts_with("relay.") && name.ends_with(".log")),
        "{logs:?}"
    );
}

/// 데몬이 연결을 닫으면(여기서는 답하고 닫는다) proxy 는 stdin 이 열려 있어도 끝난다. 끝나지 않으면 원격에 proxy 와 ssh 세션이 남고,
/// 데몬이 죽었을 때 데스크톱은 하트비트가 끊길 때에야 안다.
#[test]
fn a_proxy_ends_when_the_daemon_closes_even_while_stdin_is_open() {
    let dir = Root::new();
    let mut proxy = relay(dir.path(), &["proxy"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = proxy.stdin.take().unwrap();
    stdin
        .write_all(&frame(&serde_json::json!({"kind": "status"})))
        .unwrap();
    let mut stdout = proxy.stdout.take().unwrap();
    let answer = read_frame(&mut stdout);
    let _daemon = Daemon(answer["body"]["pid"].as_i64().unwrap() as i32);
    finish(proxy);
    drop(stdin);
}

/// 띄운 데몬이 받기 전에 끝나면(여기서는 `relay.toml` 이 틀려 뜨지 않는다) proxy 는 상한을 기다리지 않고 끝난 까닭 · 로그 자리와 함께
/// 끝난다. 걸린 시간은 재지 않는다 — 문구가 「끝난 것을 보았다」(상한까지 기다린 것이 아니라)를 가른다.
#[test]
fn a_daemon_that_does_not_come_up_ends_the_proxy_with_a_diagnostic() {
    let dir = Root::new();
    std::fs::create_dir_all(dir.path().join("config/relay")).unwrap();
    std::fs::write(
        dir.path().join("config/relay/relay.toml"),
        "root = [\"/x\"]\n",
    )
    .unwrap();
    let output = relay(dir.path(), &["proxy"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty(), "the proxy wrote to stdout");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("ended before it accepted"), "{stderr}");
    assert!(stderr.contains("could not read relay.toml"), "{stderr}");
    assert!(stderr.contains("logs"), "{stderr}");
}

/// 데몬이 늦으면 proxy 는 기다리는 중이라는 것과 로그 자리를 stderr 에 한 줄 쓰고 계속 기다린다. stdout 은 링크 바이트뿐이다.
/// 곧바로 붙은 proxy 는 stderr 에 아무것도 쓰지 않는다.
#[test]
fn a_slow_daemon_is_announced_once_on_stderr_and_still_joined() {
    let dir = Root::new();
    let held = common::HeldDaemon::new(dir.path().join("config/relay/relay.toml"));
    let run = |held: Option<common::HeldDaemon>| {
        let mut proxy = relay(dir.path(), &["proxy"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = proxy.stdin.take().unwrap();
        stdin
            .write_all(&frame(&serde_json::json!({"kind": "status"})))
            .unwrap();
        let mut stderr = BufReader::new(proxy.stderr.take().unwrap());
        let mut said = String::new();
        if let Some(held) = held {
            // 알림이 온 뒤에야 데몬을 놓아준다.
            stderr.read_line(&mut said).unwrap();
            held.release();
        }
        let mut stdout = proxy.stdout.take().unwrap();
        let answer = read_frame(&mut stdout);
        drop(stdin);
        let mut rest = Vec::new();
        stdout.read_to_end(&mut rest).unwrap();
        assert!(rest.is_empty(), "{:?}", String::from_utf8_lossy(&rest));
        stderr.read_to_string(&mut said).unwrap();
        assert!(proxy.wait().unwrap().success(), "{said}");
        (answer, said)
    };
    let (answer, said) = run(Some(held));
    let _daemon = Daemon(answer["body"]["pid"].as_i64().unwrap() as i32);
    assert_eq!(said.lines().count(), 1, "{said}");
    assert!(
        said.contains("still waiting for the relay daemon"),
        "{said}"
    );
    let logs = dir.path().join("state/relay/logs");
    assert!(said.contains(&*logs.to_string_lossy()), "{said}");

    let (_, said) = run(None);
    assert_eq!(said, "");
}

/// `status` 는 떠 있는 데몬이 없으면 띄우지 않고 3 으로 끝난다.
#[test]
fn status_without_a_daemon_does_not_start_one() {
    let dir = Root::new();
    let output = relay(dir.path(), &["status"]).output().unwrap();
    assert_eq!(output.status.code(), Some(3));
    assert!(
        !dir.path()
            .join("state/relay")
            .join(format!(
                "{}-{}.sock",
                option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
                env!("CARGO_PKG_VERSION")
            ))
            .exists()
    );
}

/// 같은 판 데몬을 직접 둘 띄우면 둘째는 판 잠금을 못 쥐고 곧 0 으로 끝난다 — 첫째의 소켓 파일(inode)은 그대로이고 `status` 는
/// 첫째가 답한다(리뷰 F3: 잠금이 빠지면 둘째가 첫째의 소켓을 지우고 새로 열어 첫째가 고아가 된다).
#[test]
fn a_second_daemon_of_the_same_version_leaves_the_first_in_place() {
    use std::os::unix::fs::MetadataExt;

    let dir = Root::new();
    let root = dir.path();
    let socket = root.join("state/relay").join(format!(
        "{}-{}.sock",
        option_env!("PITWALL_RELEASE_CHANNEL").unwrap_or("dev"),
        env!("CARGO_PKG_VERSION")
    ));
    let status = || {
        let out = relay(root, &["status"]).output().unwrap();
        out.status
            .success()
            .then(|| serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap())
    };
    let mut first = Spawned(
        relay(root, &["daemon"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let first_pid = first.0.id() as i32;
    let deadline = Instant::now() + STUCK;
    let answer = loop {
        if let Some(answer) = status() {
            break answer;
        }
        if let Some(exit) = first.0.try_wait().unwrap() {
            panic!("the first daemon ended before it answered: {exit:?}");
        }
        assert!(Instant::now() < deadline, "the first daemon did not answer");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(answer["pid"], serde_json::json!(first_pid));
    let inode = std::fs::metadata(&socket).unwrap().ino();

    let mut second = Spawned(
        relay(root, &["daemon"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + STUCK;
    let exit = loop {
        if let Some(exit) = second.0.try_wait().unwrap() {
            break exit;
        }
        assert!(Instant::now() < deadline, "the second daemon kept running");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(exit.success(), "{exit:?}");
    assert_eq!(
        std::fs::metadata(&socket).unwrap().ino(),
        inode,
        "the socket was replaced"
    );
    assert_eq!(status().unwrap()["pid"], serde_json::json!(first_pid));
}

/// 시험이 직접 띄운 데몬 — 버리면 끝내고(SIGTERM) 기다린다.
struct Spawned(Child);

impl Drop for Spawned {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            // SAFETY: 이 시험이 띄운 자식의 pid 다.
            unsafe { libc::kill(self.0.id() as i32, libc::SIGTERM) };
        }
        let _ = self.0.wait();
    }
}
