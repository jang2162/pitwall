//! 18-m7-plan M7-01 완료 기준 ②: pw-host 의 의존 그래프(`cargo tree -p pw-host` 와 같은 범위 — 일반 · 빌드 의존, 그리고 pw-host
//! 자신의 dev 의존)에 tauri 가 없다 — Relay 의 타깃 넷과 이 기기의 타깃마다. Relay 는 창 없이 같은 Host 를 띄운다 — 어느
//! 타깃에서든 tauri 를 들이는 의존이 생기면 실패한다.

use std::collections::{BTreeSet, HashMap};

use serde_json::Value;

/// 이 기기의 타깃(`cargo -vV` 의 `host:`).
fn host_triple() -> String {
    let output = std::process::Command::new(env!("CARGO"))
        .arg("-vV")
        .output()
        .unwrap();
    let text = String::from_utf8(output.stdout).unwrap();
    text.lines()
        .find_map(|l| l.strip_prefix("host: "))
        .unwrap_or_else(|| panic!("no host line in {text}"))
        .to_owned()
}

/// 그 타깃에서 pw-host 가 닿는 패키지 이름(일반 · 빌드 의존, 그리고 pw-host 자신의 dev 의존 — `cargo tree` 와 같다).
/// `--filter-platform` 이 그 타깃의 `cfg` 로 의존을 가른다 — 필터 없이 모든 타깃의 합집합을 보면 오프라인에서 모든 타깃의
/// 패키지가 있어야 해, 자기 타깃만 받은 캐시(macOS arm64 CI 에 x86_64 전용 `curve25519-dalek-derive` 가 없었다)에서 실패한다.
fn reached_on(target: &str) -> BTreeSet<String> {
    let output = std::process::Command::new(env!("CARGO"))
        .args(["metadata", "--format-version", "1", "--offline"])
        .args(["--filter-platform", target, "--manifest-path"])
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{target}: {} (CI 는 시험 전에 이 타깃의 패키지를 `cargo fetch --target` 으로 받는다)",
        String::from_utf8_lossy(&output.stderr)
    );
    let metadata: Value = serde_json::from_slice(&output.stdout).unwrap();
    let names: HashMap<&str, &str> = metadata["packages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["id"].as_str().unwrap(), p["name"].as_str().unwrap()))
        .collect();
    let nodes: HashMap<&str, &Value> = metadata["resolve"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap(), n))
        .collect();
    let root = names
        .iter()
        .find_map(|(id, name)| (*name == "pw-host").then_some(*id))
        .unwrap();
    let mut seen = BTreeSet::new();
    let mut stack = vec![(root, true)];
    while let Some((id, is_root)) = stack.pop() {
        if !seen.insert(id) {
            continue;
        }
        for dep in nodes[id]["deps"].as_array().unwrap() {
            // 일반 의존은 kind 가 null, 빌드 의존은 "build". dev 의존은 pw-host 자신의 것만 본다(cargo tree 와 같다).
            let follows = dep["dep_kinds"].as_array().unwrap().iter().any(|k| {
                let kind = k["kind"].as_str();
                kind.is_none() || kind == Some("build") || (is_root && kind == Some("dev"))
            });
            if follows {
                stack.push((dep["pkg"].as_str().unwrap(), false));
            }
        }
    }
    seen.iter().map(|id| names[id].to_owned()).collect()
}

/// Relay 가 나가는 타깃 넷(`pw_release::relay::PLATFORMS` — 자산 표와 같은 출처)과 이 기기의 타깃마다 따로 본다. 하나라도
/// tauri 가 끼면 실패한다 — CI 러너(macOS arm64 · Linux gnu · Windows)에 없는 musl · macOS x86_64 전용 의존도 여기서 잡힌다.
#[test]
fn pw_host_does_not_depend_on_tauri() {
    let mut targets: Vec<String> = pw_release::relay::PLATFORMS
        .iter()
        .map(|p| p.rust_target.to_owned())
        .collect();
    let host = host_triple();
    if !targets.contains(&host) {
        targets.push(host);
    }
    for target in &targets {
        let reached = reached_on(target);
        // 그래프를 실제로 따라갔는지: 조립이 잇는 기능 크레이트가 보여야 한다.
        for expected in ["pw-db", "pw-git", "pw-mcp", "tokio"] {
            assert!(
                reached.contains(expected),
                "{target}: {expected} not in {reached:?}"
            );
        }
        let tauri: Vec<_> = reached
            .iter()
            .filter(|name| *name == "tauri" || name.starts_with("tauri-"))
            .collect();
        assert!(tauri.is_empty(), "{target}: pw-host reaches {tauri:?}");
    }
}

/// `cargo tree -p <패키지> -i pw-link` 의 첫 줄(pw-link 와 그 패키지에서 켜진 기능).
fn pw_link_features_of(package: &str) -> String {
    let output = std::process::Command::new(env!("CARGO"))
        .args(["tree", "--offline", "-e", "normal,build", "-i", "pw-link"])
        .args(["-f", "{p} [{f}]", "-p", package, "--manifest-path"])
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Cargo.toml"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let first = text.lines().next().unwrap_or_default().to_owned();
    assert!(first.starts_with("pw-link "), "{text}");
    first
}

/// 18-m7-plan M7-08(메인 판정): pw-host 가 원격 호스트 관리(`pw-remote`)를 링크해도 **Relay 바이너리에는 SSH 부트스트랩
/// (`pw-link/bootstrap` — 받기 · 매니페스트 검증 · 설치)이 들지 않는다**(M7-06 의 결정). 데스크톱 앱만 `pw-remote/ssh` 로 켠다 —
/// 그쪽에 기능이 보이는 것으로 이 시험이 기능을 실제로 읽는지도 본다.
#[test]
fn the_relay_does_not_link_the_ssh_bootstrap() {
    let relay = pw_link_features_of("pitwall-relay");
    assert!(!relay.contains("bootstrap"), "{relay}");
    let host = pw_link_features_of("pw-host");
    assert!(!host.contains("bootstrap"), "{host}");
    let desktop = pw_link_features_of("pitwall-desktop");
    assert!(desktop.contains("bootstrap"), "{desktop}");
}

/// `cargo tree -p <패키지> -e normal,build` 의 패키지 이름(Relay 빌드 스크립트 `scripts/relay-build.mjs` 의 `cargo rustc -p
/// pitwall-relay` 와 같은 기능 해석).
fn tree_names(package: &str, target: &str) -> BTreeSet<String> {
    let output = std::process::Command::new(env!("CARGO"))
        .args([
            "tree",
            "--offline",
            "-e",
            "normal,build",
            "--prefix",
            "none",
        ])
        .args([
            "-f",
            "{p}",
            "--target",
            target,
            "-p",
            package,
            "--manifest-path",
        ])
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Cargo.toml"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{package} {target}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .map(str::to_owned)
        .collect()
}

/// `cargo tree -p <패키지> -i pw-syntax` 의 첫 줄(pw-syntax 와 그 패키지에서 켜진 기능).
fn pw_syntax_features_of(package: &str) -> String {
    let output = std::process::Command::new(env!("CARGO"))
        .args(["tree", "--offline", "-e", "normal,build", "-i", "pw-syntax"])
        .args(["-f", "{p} [{f}]", "-p", package, "--manifest-path"])
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Cargo.toml"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let first = text.lines().next().unwrap_or_default().to_owned();
    assert!(first.starts_with("pw-syntax "), "{text}");
    first
}

/// 강조에만 쓰는 문법의 크레이트(Dockerfile · HTTP 는 pw-syntax 의 build.rs 가 짓는다 — 기능으로 본다).
const HIGHLIGHT_ONLY_CRATES: [&str; 8] = [
    "tree-sitter-bash",
    "tree-sitter-css",
    "tree-sitter-html",
    "tree-sitter-json",
    "tree-sitter-md",
    "tree-sitter-sequel",
    "tree-sitter-toml-ng",
    "tree-sitter-yaml",
];

/// 사람의 판정(ci-fix13, Relay 크기 상한 M7-P13): **Relay 바이너리에는 강조에만 쓰는 문법(pw-syntax 의 `highlight-grammars`)이
/// 들지 않는다** — 원격 탭의 강조는 Desktop 의 로컬 Host 가 한다(18-m7-plan M7-11 ⑥). 같은 그래프의 다른 크레이트가 그 기능을 켜면
/// (기능 합집합) Relay 에도 켜지므로 Relay 의 그래프 그대로 본다. 데스크톱 앱에는 켜져 있다 — 이 시험이 기능을 실제로 읽는지도 본다.
#[test]
fn the_relay_does_not_link_the_highlight_only_grammars() {
    let relay = pw_syntax_features_of("pitwall-relay");
    assert!(!relay.contains("highlight-grammars"), "{relay}");
    let desktop = pw_syntax_features_of("pitwall-desktop");
    assert!(desktop.contains("highlight-grammars"), "{desktop}");

    let mut targets: Vec<String> = pw_release::relay::PLATFORMS
        .iter()
        .map(|p| p.rust_target.to_owned())
        .collect();
    let host = host_triple();
    if !targets.contains(&host) {
        targets.push(host);
    }
    for target in &targets {
        let names = tree_names("pitwall-relay", target);
        // 그래프를 실제로 따라갔는지: 색인에 쓰는 문법은 남는다.
        for kept in ["pw-syntax", "tree-sitter-rust", "tree-sitter-kotlin"] {
            assert!(names.contains(kept), "{target}: {kept} not in {names:?}");
        }
        let linked: Vec<_> = HIGHLIGHT_ONLY_CRATES
            .iter()
            .filter(|name| names.contains(**name))
            .collect();
        assert!(linked.is_empty(), "{target}: the relay links {linked:?}");
    }
}
