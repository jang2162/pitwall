//! 상주(18-m7-plan M7-24 ⑤ · 시험 ③) — 실제 바이너리. 단위 파일은 사람이 `resident on` 을 고를 때만 생긴다: 데몬이 떠서 끝나도
//! 생기지 않고, `off` 는 서비스 관리자에서 내리고 파일을 지운다. 서비스 관리자(`launchctl` · `systemctl`)는 인자를 적는 가짜다 — 이
//! 기기의 launchd 를 건드리지 않는다.

#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall-relay");

fn fake_managers(dir: &Path) -> PathBuf {
    let bin = dir.join("fakebin");
    std::fs::create_dir_all(&bin).unwrap();
    for name in ["launchctl", "systemctl"] {
        let path = bin.join(name);
        std::fs::write(
            &path,
            format!(
                "#!/bin/sh\necho \"{name} $*\" >> \"{}\"\n",
                dir.join("calls.log").display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
    }
    bin
}

fn relay(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(BIN);
    command
        .args(args)
        .env_clear()
        .env("HOME", home)
        .env("PATH", fake_managers(home))
        .env("PITWALL_DATA_DIR", home.join("data"))
        .env("PITWALL_STATE_DIR", home.join("state"))
        .env("PITWALL_CONFIG_DIR", home.join("config"))
        .env("PITWALL_CACHE_DIR", home.join("cache"));
    command
}

fn unit_files(home: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for dir in ["Library/LaunchAgents", ".config/systemd/user"] {
        if let Ok(entries) = std::fs::read_dir(home.join(dir)) {
            found.extend(entries.flatten().map(|e| e.path()));
        }
    }
    found
}

fn calls(home: &Path) -> String {
    std::fs::read_to_string(home.join("calls.log")).unwrap_or_default()
}

fn status(home: &Path) -> serde_json::Value {
    let out = relay(home, &["resident", "status"]).output().unwrap();
    assert!(out.status.success(), "{out:?}");
    serde_json::from_slice(&out.stdout).unwrap()
}

/// 데몬이 떠서 유휴로 끝나도 단위 파일이 생기지 않는다(기본은 상주가 아니다). 서비스 관리자도 부르지 않는다.
#[test]
fn a_daemon_run_leaves_no_unit_behind() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let config = home.join("config/relay");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("relay.toml"),
        "schema = 1\n[idle]\nexit_after = 1\n[listen]\ninterfaces = []\n",
    )
    .unwrap();
    let mut child = relay(home, &["daemon"]).spawn().unwrap();
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success(), "{status:?}");
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the idle daemon did not exit"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(unit_files(home).is_empty(), "{:?}", unit_files(home));
    assert_eq!(calls(home), "");
    assert_eq!(status(home)["resident"], false);
}

/// `resident on` 이 단위를 쓰고 올리며, `off` 가 내리고 지운다. 그 뒤 상태는 꺼짐이다.
#[test]
fn resident_on_and_off_write_and_remove_the_unit() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let on = relay(home, &["resident", "on"]).output().unwrap();
    assert!(on.status.success(), "{on:?}");
    let answer: serde_json::Value =
        serde_json::from_slice(on.stdout.split(|b| *b == b'\n').next().unwrap()).unwrap();
    assert_eq!(answer["resident"], true);
    let files = unit_files(home);
    assert_eq!(files.len(), 1, "{files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    assert!(text.contains("--resident"), "{text}");
    let up = calls(home);
    assert!(
        up.contains("launchctl bootstrap") || up.contains("systemctl --user enable --now"),
        "{up}"
    );
    assert_eq!(status(home)["resident"], true);

    let off = relay(home, &["resident", "off"]).output().unwrap();
    assert!(off.status.success(), "{off:?}");
    assert!(unit_files(home).is_empty());
    let down = calls(home);
    assert!(
        down.contains("launchctl bootout") || down.contains("systemctl --user disable --now"),
        "{down}"
    );
    assert_eq!(status(home)["resident"], false);
}

fn write_idle_config(home: &Path) {
    let config = home.join("config/relay");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("relay.toml"),
        "schema = 1\n[idle]\nexit_after = 1\n[listen]\ninterfaces = []\n",
    )
    .unwrap();
}

/// 데몬이 소켓으로 답할 때까지 기다린다(`status` 가 성공).
fn wait_until_serving(home: &Path, child: &mut std::process::Child) {
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            panic!("the daemon ended before serving: {status:?}");
        }
        if relay(home, &["status", "--json"])
            .output()
            .unwrap()
            .status
            .success()
        {
            return;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the daemon did not serve"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// 18-m7-plan C5: `daemon --resident` 는 `[idle] exit_after` 를 따르지 않는다. 시각을 재지 않고 사건으로 견준다 — 상주 데몬이 먼저
/// 답하기 시작한 뒤 같은 설정(유휴 1초)의 보통 데몬을 띄우고, 보통 데몬이 유휴로 끝나기를 기다린다. 상주가 유휴를 따른다면 먼저
/// 떴으니 그때는 이미 끝났다.
#[test]
fn a_resident_daemon_outlives_the_idle_exit() {
    let resident_dir = tempfile::tempdir().unwrap();
    let plain_dir = tempfile::tempdir().unwrap();
    let (resident_home, plain_home) = (resident_dir.path(), plain_dir.path());
    write_idle_config(resident_home);
    write_idle_config(plain_home);
    let mut resident = relay(resident_home, &["daemon", "--resident"])
        .spawn()
        .unwrap();
    wait_until_serving(resident_home, &mut resident);
    // 보통 데몬은 답하기를 기다리지 않는다 — 유휴 1초라 바쁜 기기에서는 `status` 가 처음 붙기 전에 끝날 수 있다(V1-08 이 본 흔들림).
    // 성공으로 끝나기만 보면 된다(뜬 뒤 유휴 시한을 지났다).
    let mut plain = relay(plain_home, &["daemon"]).spawn().unwrap();
    let started = Instant::now();
    loop {
        if let Some(status) = plain.try_wait().unwrap() {
            assert!(status.success(), "{status:?}");
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the idle daemon did not exit"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    let ended = resident.try_wait().unwrap();
    // 끝내기 전에 판정을 기록하고, 상주 데몬은 시험이 끈다(SIGTERM).
    if ended.is_none() {
        unsafe {
            libc::kill(resident.id() as libc::pid_t, libc::SIGTERM);
        }
        let _ = resident.wait();
    }
    assert_eq!(ended, None, "the resident daemon ended on the idle exit");
    assert!(unit_files(resident_home).is_empty());
}

/// 판 바이너리 자리에 이 빌드를 둔다(`$DATA/relay/pitwall-relay-dev-<판>` — 판은 `PITWALL_RELAY_DEV_VERSION` 으로 흉내). 하드 링크가
/// 안 되면 복사한다.
fn place_version(home: &Path, version: &str) -> PathBuf {
    let dir = home.join("data/relay");
    std::os::unix::fs::DirBuilderExt::mode(std::fs::DirBuilder::new().recursive(true), 0o700)
        .create(&dir)
        .unwrap();
    let path = dir.join(format!("pitwall-relay-dev-{version}"));
    if std::fs::hard_link(BIN, &path).is_err() {
        std::fs::copy(BIN, &path).unwrap();
    }
    path
}

/// 시험이 띄운 데몬 — 시험이 실패해 풀려도 끈다(상주 데몬은 스스로 끝나지 않는다).
struct Daemon(std::process::Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            unsafe {
                libc::kill(self.0.id() as libc::pid_t, libc::SIGTERM);
            }
            let _ = self.0.wait();
        }
    }
}

fn versioned(home: &Path, binary: &Path, version: &str, args: &[&str]) -> Command {
    let mut command = Command::new(binary);
    command
        .args(args)
        .env_clear()
        .env("HOME", home)
        .env("PATH", fake_managers(home))
        .env("PITWALL_DATA_DIR", home.join("data"))
        .env("PITWALL_STATE_DIR", home.join("state"))
        .env("PITWALL_CONFIG_DIR", home.join("config"))
        .env("PITWALL_CACHE_DIR", home.join("cache"))
        .env("PITWALL_RELAY_DEV_VERSION", version);
    command
}

/// 19-v1-plan V1-08 · 18 G4: 1.0.0 에서 상주를 켜고 2.0.0 데몬이 뜨면(판 바꾸기 — Desktop 이 새 판을 깔고 SSH 로 띄움) 상주 단위
/// 파일은 한 바이트도 바뀌지 않고, 단위가 띄우는 판 독립 진입점이 2.0.0 을 가리킨다. 서비스 관리자는 다시 부르지 않는다. 새 판
/// 데몬은 상주를 잇는다 — 같은 유휴 설정의 보통 데몬이 유휴로 끝난 뒤에도 떠 있다(사건으로 견준다).
#[test]
fn an_upgrade_moves_the_entry_point_and_leaves_the_unit_alone() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    write_idle_config(home);
    let old = place_version(home, "1.0.0");
    let new = place_version(home, "2.0.0");
    let on = versioned(home, &old, "1.0.0", &["resident", "on"])
        .output()
        .unwrap();
    assert!(on.status.success(), "{on:?}");
    let files = unit_files(home);
    assert_eq!(files.len(), 1, "{files:?}");
    let unit = std::fs::read(&files[0]).unwrap();
    let entry = home.join("data/relay/pitwall-relay-dev-current");
    assert!(
        String::from_utf8_lossy(&unit).contains(&*entry.to_string_lossy()),
        "the unit does not start the entry point"
    );
    assert!(!String::from_utf8_lossy(&unit).contains("pitwall-relay-dev-1.0.0"));
    assert_eq!(
        std::fs::canonicalize(&entry).unwrap(),
        std::fs::canonicalize(&old).unwrap()
    );
    let calls_after_on = calls(home);

    let mut daemon = Daemon(versioned(home, &new, "2.0.0", &["daemon"]).spawn().unwrap());
    let started = Instant::now();
    loop {
        if let Some(status) = daemon.0.try_wait().unwrap() {
            panic!("the 2.0.0 daemon ended before serving: {status:?}");
        }
        if versioned(home, &new, "2.0.0", &["status", "--json"])
            .output()
            .unwrap()
            .status
            .success()
        {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the 2.0.0 daemon did not serve"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let unit_now = std::fs::read(&files[0]).unwrap();
    let entry_now = std::fs::canonicalize(&entry).unwrap();
    let calls_now = calls(home);

    // 상주를 이었는가 — 같은 설정의 보통 데몬(상주 꺼짐)이 유휴로 끝날 때까지 기다린 뒤 견준다.
    let plain_dir = tempfile::tempdir().unwrap();
    write_idle_config(plain_dir.path());
    let mut plain = relay(plain_dir.path(), &["daemon"]).spawn().unwrap();
    let started = Instant::now();
    let plain_ended = loop {
        if let Some(status) = plain.try_wait().unwrap() {
            break status;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the idle daemon did not exit"
        );
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(plain_ended.success(), "{plain_ended:?}");
    let ended = daemon.0.try_wait().unwrap();
    drop(daemon);

    assert_eq!(unit_now, unit, "the unit file changed on upgrade");
    assert_eq!(entry_now, std::fs::canonicalize(&new).unwrap());
    assert_eq!(
        calls_now, calls_after_on,
        "the upgrade called the service manager"
    );
    assert_eq!(ended, None, "the 2.0.0 daemon did not carry the residency");
    let status = versioned(home, &new, "2.0.0", &["resident", "status"])
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");
}

/// 진입점이 가리키는 판이 지워졌으면 `resident status` 가 그 판과 고치는 명령을 밝히고 실패한다(Desktop 의 상주 상자가 오류로 보인다).
#[test]
fn a_missing_entry_point_version_fails_the_status_clearly() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let old = place_version(home, "1.0.0");
    let new = place_version(home, "2.0.0");
    let on = versioned(home, &old, "1.0.0", &["resident", "on"])
        .output()
        .unwrap();
    assert!(on.status.success(), "{on:?}");
    std::fs::remove_file(&old).unwrap();
    let status = versioned(home, &new, "2.0.0", &["resident", "status"])
        .output()
        .unwrap();
    assert!(!status.status.success(), "{status:?}");
    let stderr = String::from_utf8_lossy(&status.stderr);
    assert!(stderr.contains("pitwall-relay-dev-1.0.0"), "{stderr}");
    assert!(stderr.contains("pitwall-relay resident on"), "{stderr}");
}

/// 18 G5 · G4 의 바이너리 연결: 1.0.0 상주 데몬이 떠 있는 머신에 2.0.0 데몬이 뜨면 2.0.0 이 1.0.0 에 넘겨받기를 보내고, 1.0.0 은
/// 상주에서 내려와 유휴 규칙(1초)으로 끝난다. 넘겨받기를 보내지 않으면 1.0.0 은 끝나지 않아 이 시험이 실패한다. 직접 연결 듣기는
/// 꺼 둔다(`[listen] interfaces = []` — 이 기기의 LAN 주소에 묶지 않는다). 포트 넘겨받기 자체는 `pw-relay` 의 `tests/handover.rs`.
#[test]
fn a_newer_daemon_takes_over_from_the_resident_older_one() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    write_idle_config(home);
    let old = place_version(home, "1.0.0");
    let new = place_version(home, "2.0.0");
    let mut older = Daemon(
        versioned(home, &old, "1.0.0", &["daemon", "--resident"])
            .spawn()
            .unwrap(),
    );
    let started = Instant::now();
    while !versioned(home, &old, "1.0.0", &["status", "--json"])
        .output()
        .unwrap()
        .status
        .success()
    {
        assert!(older.0.try_wait().unwrap().is_none(), "1.0.0 ended early");
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "1.0.0 did not serve"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let _newer = Daemon(versioned(home, &new, "2.0.0", &["daemon"]).spawn().unwrap());
    let started = Instant::now();
    let ended = loop {
        if let Some(status) = older.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the resident 1.0.0 daemon did not step down after 2.0.0 started"
        );
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(ended.success(), "{ended:?}");
}

/// 리뷰 F1 의 재현: 같은 채널의 남의 단위(다른 설치의 진입점을 띄우고 환경 변수를 더한 plist · service)가 있는 HOME 에서 다른
/// `PITWALL_*_DIR` 의 데몬이 떠도 단위는 한 바이트도 바뀌지 않고, 그 데몬은 상주가 되지 않는다(유휴로 끝난다).
#[test]
fn a_daemon_leaves_another_installs_unit_alone() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    write_idle_config(home);
    let plist = home.join("Library/LaunchAgents/dev.pitwall.relay.dev.plist");
    let service = home.join(".config/systemd/user/pitwall-relay-dev.service");
    let theirs_plist = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\">\n<dict>\n\
        \t<key>Label</key>\n\t<string>dev.pitwall.relay.dev</string>\n\
        \t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>/opt/my/pitwall-relay-dev-current</string>\n\
        \t\t<string>daemon</string>\n\t\t<string>--resident</string>\n\t</array>\n\
        \t<key>EnvironmentVariables</key>\n\t<dict>\n\t\t<key>FOO</key>\n\t\t<string>bar</string>\n\t</dict>\n\
        </dict>\n</plist>\n";
    let theirs_service = "[Service]\nExecStart=/opt/my/pitwall-relay-dev-current daemon --resident\nEnvironment=FOO=bar\n";
    for (path, text) in [(&plist, theirs_plist), (&service, theirs_service)] {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let mut daemon = Daemon(relay(home, &["daemon"]).spawn().unwrap());
    let started = Instant::now();
    let ended = loop {
        if let Some(status) = daemon.0.try_wait().unwrap() {
            break Some(status);
        }
        if started.elapsed() > Duration::from_secs(20) {
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    drop(daemon);
    assert_eq!(std::fs::read_to_string(&plist).unwrap(), theirs_plist);
    assert_eq!(std::fs::read_to_string(&service).unwrap(), theirs_service);
    assert!(
        std::fs::symlink_metadata(home.join("data/relay/pitwall-relay-dev-current")).is_err(),
        "the daemon pointed an entry point for a unit it did not write"
    );
    let ended = ended.expect("the daemon took the residency of a unit it did not write");
    assert!(ended.success(), "{ended:?}");
    assert_eq!(calls(home), "");
}

/// 리뷰 F2: 진입점으로 상주를 이은 2.0.0 데몬(서비스 관리자 밖)도 `resident off` 뒤에는 상주에서 내려와 유휴 규칙(1초)으로 끝난다.
#[test]
fn resident_off_takes_the_carrying_daemon_down_too() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    write_idle_config(home);
    let old = place_version(home, "1.0.0");
    let new = place_version(home, "2.0.0");
    let on = versioned(home, &old, "1.0.0", &["resident", "on"])
        .output()
        .unwrap();
    assert!(on.status.success(), "{on:?}");
    let mut daemon = Daemon(versioned(home, &new, "2.0.0", &["daemon"]).spawn().unwrap());
    let started = Instant::now();
    while !versioned(home, &new, "2.0.0", &["status", "--json"])
        .output()
        .unwrap()
        .status
        .success()
    {
        assert!(daemon.0.try_wait().unwrap().is_none(), "2.0.0 ended early");
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "2.0.0 did not serve"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let off = versioned(home, &new, "2.0.0", &["resident", "off"])
        .output()
        .unwrap();
    assert!(off.status.success(), "{off:?}");
    let started = Instant::now();
    let ended = loop {
        if let Some(status) = daemon.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the daemon carrying the residency did not step down after `resident off`"
        );
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(ended.success(), "{ended:?}");
}
