//! `pw-perf-m7 --app <번들> --out <폴더> <종류> --project <로컬 저장소> --remote <user@host[:port]> --remote-path <원격 절대 경로>
//! --relay-dist <폴더> [--ssh-arg <인자>]… [--runs N] [--timeout-secs S]`: 18-m7-plan M7-26 ③ · ④ 의 앱 안 원격 시나리오
//! (`remote-typing` · `remote-git-graph` · `remote-fuzzy` — apps/desktop/src/perf-scenario-remote.ts)를 돈다. 번들은 cargo feature
//! `perf-remote` 로 지은 측정 번들이어야 한다 — 기본 번들은 개발 Relay 를 원격에 올리지 않고(서명 매니페스트만) 기기 키를 키체인에
//! 둔다. 차례와 결과 복사는 `scripts/perf-m7.mjs`(`mise run perf-m7`), 방법은 CONTRIBUTING.md 「성능 기준선」 의 「M7 측정」.
//!
//! 회마다: 임시 `PITWALL_*_DIR` 넷, `--project`(원격 체크아웃과 같은 저장소)를 미신뢰로 등록(묻기는 답한 채), 전역 설정에 원격
//! 호스트 하나(별명 `perf-remote` — `--remote` 의 사용자 · 호스트 · 포트와 `--ssh-arg` 들), 앱에 `PITWALL_RELAY_DEV_DIST`
//! (`--relay-dist`) · 시나리오 · 인자(`--remote-path`)를 주고 띄워 `scenario_done`(또는 `scenario_error`)까지 기다린다. 웹뷰가
//! 남긴 표시(로컬 · 원격의 같은 측정 짝)를 모아 `<out>/result.json` · `summary.md` 에 쓴다. 판정은 하지 않는다 — ③ 은 로컬과
//! 원격을 견주어 적고, ④ 는 06 「성능 목표」 의 로컬 값을 참고로 싣는다. 종료 코드: 0 — 모든 회가 끝까지 돌았다, 3 — 결과는 썼지만
//! 끝까지 돈 회가 요청의 절반보다 적다, 1 — 측정이 실패했다.

/// 결과 요약(시험이 본다).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod report {
    use serde_json::{Value, json};

    /// 전역 설정에 적는 원격 호스트의 별명(perf-scenario-remote.ts 의 `HOST_NAME`).
    pub const HOST_NAME: &str = "perf-remote";
    /// 시나리오가 남기는 측정 짝(로컬 표시, 원격 표시).
    pub fn pair(kind: &str) -> Option<(&'static str, &'static str)> {
        match kind {
            "remote-typing" => Some(("local_typing", "remote_typing")),
            "remote-git-graph" => Some(("local_git_graph", "remote_git_graph")),
            "remote-fuzzy" => Some(("local_fuzzy", "remote_fuzzy")),
            _ => None,
        }
    }

    /// `user@host[:port]` → (사용자, 호스트, 포트).
    pub fn parse_remote(text: &str) -> Result<(String, String, Option<u16>), String> {
        let (user, rest) = text
            .split_once('@')
            .ok_or_else(|| format!("--remote wants user@host[:port], got {text}"))?;
        let (host, port) = match rest.rsplit_once(':') {
            Some((h, p)) => (
                h,
                Some(p.parse().map_err(|_| format!("bad port in {text}"))?),
            ),
            None => (rest, None),
        };
        if user.is_empty() || host.is_empty() {
            return Err(format!("--remote wants user@host[:port], got {text}"));
        }
        Ok((user.to_owned(), host.to_owned(), port))
    }

    /// 원격 호스트 하나를 적은 전역 설정(`[[remote_hosts]]` — `pw_link::remote_hosts`). 직접 연결(QUIC)은 끈다 — LAN SSH 를 잰다.
    pub fn settings(user: &str, host: &str, port: Option<u16>, ssh_args: &[String]) -> String {
        let q = |s: &str| serde_json::to_string(s).unwrap_or_default();
        let mut text = format!(
            "schema = 1\n[[remote_hosts]]\nnickname = {}\nhost = {}\nusername = {}\ndirect = false\n",
            q(HOST_NAME),
            q(host),
            q(user)
        );
        if let Some(port) = port {
            text.push_str(&format!("port = {port}\n"));
        }
        if !ssh_args.is_empty() {
            let args: Vec<String> = ssh_args.iter().map(|a| q(a)).collect();
            text.push_str(&format!("ssh_args = [{}]\n", args.join(", ")));
        }
        text
    }

    /// 회들의 요약: 끝까지 돈 회 수와, 그 회들의 로컬 · 원격 표시.
    pub fn summary(kind: &str, runs: &[Value]) -> Value {
        let Some((local, remote)) = pair(kind) else {
            return json!({"error": format!("unknown kind {kind}")});
        };
        let done: Vec<&Value> = runs.iter().filter(|r| r["done"] == json!(true)).collect();
        json!({
            "runs": runs.len(),
            "completed": done.len(),
            "local": done.iter().map(|r| r["marks"][local].clone()).collect::<Vec<_>>(),
            "remote": done.iter().map(|r| r["marks"][remote].clone()).collect::<Vec<_>>(),
            "connect_ms": done.iter().map(|r| r["marks"]["remote_connected"]["ms"].clone()).collect::<Vec<_>>(),
            "errors": runs.iter().filter_map(|r| r["error"].as_str()).collect::<Vec<_>>(),
        })
    }

    fn num(v: &Value) -> String {
        v.as_f64().map_or("—".into(), |x| format!("{x:.1}"))
    }

    /// 사람이 읽는 요약(로컬 · 원격을 한 표에).
    pub fn markdown(kind: &str, target: &str, runs: &[Value]) -> String {
        let s = summary(kind, runs);
        let mut out = format!(
            "## M7 measurement: {kind}\n\n- remote: {target}\n- runs completed: {} of {}\n",
            s["completed"], s["runs"]
        );
        for e in s["errors"].as_array().into_iter().flatten() {
            out.push_str(&format!("- error: {e}\n"));
        }
        out.push('\n');
        let rows: Vec<(String, String, String)> = match kind {
            "remote-typing" => {
                let row = |what: &str, f: &dyn Fn(&Value) -> String| {
                    (
                        what.to_owned(),
                        s["local"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                        s["remote"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                    )
                };
                vec![
                    row("dispatch p50 ms", &|v| num(&v["dispatchP50Ms"])),
                    row("dispatch max ms", &|v| num(&v["dispatchMaxMs"])),
                    row("longest main-thread block ms", &|v| {
                        num(&v["blocks"]["maxMs"])
                    }),
                    row("blocks over 50 ms", &|v| v["blocks"]["over50"].to_string()),
                ]
            }
            "remote-git-graph" => {
                let row = |what: &str, key: &str| {
                    let f = |v: &Value| num(&v[key]);
                    (
                        what.to_owned(),
                        s["local"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                        s["remote"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                    )
                };
                vec![
                    row("⌘9 → first hash drawn, ms (06: < 500)", "firstDrawMs"),
                    row("⌘9 → next frame, ms", "openMs"),
                    row("⌘9 → every row (1 s still), ms", "allRowsMs"),
                    row("rows", "rows"),
                ]
            }
            _ => {
                let row = |what: &str, f: &dyn Fn(&Value) -> String| {
                    (
                        what.to_owned(),
                        s["local"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                        s["remote"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(f)
                            .collect::<Vec<_>>()
                            .join(" / "),
                    )
                };
                vec![
                    row("first query → first result frame, ms", &|v| {
                        num(&v["first"]["frameMs"])
                    }),
                    row("warm query → first result frame p50, ms", &|v| {
                        num(&v["warm"]["frame"]["p50"])
                    }),
                    row("warm query → first result frame max, ms", &|v| {
                        num(&v["warm"]["frame"]["max"])
                    }),
                ]
            }
        };
        out.push_str("| item | local (per run) | remote (per run) |\n|---|---|---|\n");
        for (what, l, r) in rows {
            out.push_str(&format!("| {what} | {l} | {r} |\n"));
        }
        out.push_str(&format!(
            "\nconnect (install + pair + link) ms per run: {}\n",
            s["connect_ms"]
                .as_array()
                .into_iter()
                .flatten()
                .map(num)
                .collect::<Vec<_>>()
                .join(" / ")
        ));
        out
    }
}

#[cfg(target_os = "macos")]
mod drive {
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    use pw_core::config::AppPaths;
    use pw_perf::instance::{self, Run};
    use pw_perf::marks;
    use serde_json::{Value, json};

    pub struct Opts {
        pub binary: PathBuf,
        pub app: PathBuf,
        pub out: PathBuf,
        pub kind: String,
        pub project: PathBuf,
        pub remote: String,
        pub remote_path: String,
        pub relay_dist: PathBuf,
        pub ssh_args: Vec<String>,
        pub runs: usize,
        pub timeout_secs: u64,
    }

    /// 표시 이름들(시나리오가 남기는 것).
    const EVENTS: [&str; 11] = [
        "local_typing",
        "remote_typing",
        "local_git_graph",
        "remote_git_graph",
        "local_fuzzy",
        "remote_fuzzy",
        "remote_connected",
        "remote_member_added",
        "checkout_switched",
        "scenario_done",
        "scenario_error",
    ];

    fn setup(scratch: &Path, name: &str, project: &Path) -> Result<Run, String> {
        let root = scratch.join(name);
        let paths = AppPaths::under(&root);
        pw_perf::register_untrusted(&paths, project)?;
        Ok(Run {
            marks: root.join("marks.jsonl"),
            root,
            paths,
            project: project.to_path_buf(),
        })
    }

    fn all_marks(run: &Run) -> Vec<marks::Mark> {
        marks::parse(&std::fs::read_to_string(&run.marks).unwrap_or_default())
    }

    pub fn runs(
        opts: &Opts,
        scratch: &Path,
        write: &dyn Fn(&[Value]),
    ) -> Result<Vec<Value>, String> {
        let (user, host, port) = super::report::parse_remote(&opts.remote)?;
        let mut out = Vec::new();
        for i in 0..opts.runs {
            let run = setup(scratch, &format!("run-{i}"), &opts.project)?;
            std::fs::create_dir_all(&run.paths.config).map_err(|e| e.to_string())?;
            std::fs::write(
                run.paths.config.join("settings.toml"),
                super::report::settings(&user, &host, port, &opts.ssh_args),
            )
            .map_err(|e| e.to_string())?;
            let extra: Vec<(OsString, OsString)> = vec![
                (pw_perf::SCENARIO_ENV.into(), opts.kind.clone().into()),
                (
                    "PITWALL_PERF_SCENARIO_ARG".into(),
                    opts.remote_path.clone().into(),
                ),
                (
                    "PITWALL_RELAY_DEV_DIST".into(),
                    opts.relay_dist.clone().into(),
                ),
            ];
            let load_start = instance::load1();
            let app = match instance::launch(&opts.binary, &run, &extra) {
                Ok(app) => app,
                Err(e) => {
                    let strays = instance::kill_strays(&opts.binary);
                    instance::remove_webview_store(&run);
                    instance::keep(&run, &opts.out.join(format!("run-{i}")));
                    eprintln!("pw-perf-m7: run {i}: launch failed: {e}");
                    out.push(json!({"index": i, "done": false, "error": format!("launch: {e}"), "strays_killed": strays}));
                    write(&out);
                    continue;
                }
            };
            let started = Instant::now();
            let mut locked = false;
            let finished = loop {
                let all = all_marks(&run);
                if marks::first(&all, "scenario_done", None).is_some() {
                    break Ok(());
                }
                if let Some(m) = marks::first(&all, "scenario_error", None) {
                    break Err(m.data.clone().map(|d| d.to_string()).unwrap_or_default());
                }
                if started.elapsed() > Duration::from_secs(opts.timeout_secs) {
                    break Err(format!("no scenario_done in {} s", opts.timeout_secs));
                }
                locked |= instance::screen_locked();
                std::thread::sleep(Duration::from_millis(500));
            };
            let all = all_marks(&run);
            let mut got = serde_json::Map::new();
            for event in EVENTS {
                if let Some(m) = marks::first(&all, event, None) {
                    got.insert(event.into(), m.data.clone().unwrap_or(Value::Null));
                }
            }
            let hidden =
                app.frame_hidden || instance::hidden_before(&run, app.pid, instance::epoch_ms());
            let load_end = instance::load1();
            let down = instance::shut_down(&opts.binary, &app, &run)?;
            instance::keep(&run, &opts.out.join(format!("run-{i}")));
            match &finished {
                Ok(()) => eprintln!("pw-perf-m7: {} run {i}: done", opts.kind),
                Err(e) => eprintln!("pw-perf-m7: {} run {i}: {e}", opts.kind),
            }
            out.push(json!({
                "index": i, "done": finished.is_ok(), "error": finished.err(),
                "cold_start_ms": app.frame_ms, "marks": got,
                "screen_locked": locked, "hidden": hidden,
                "load1_start": load_start, "load1_end": load_end, "shutdown": down,
            }));
            write(&out);
        }
        Ok(out)
    }
}

#[cfg(target_os = "macos")]
fn parse(args: &[String]) -> Result<drive::Opts, String> {
    let mut o = drive::Opts {
        binary: Default::default(),
        app: Default::default(),
        out: Default::default(),
        kind: String::new(),
        project: Default::default(),
        remote: String::new(),
        remote_path: String::new(),
        relay_dist: Default::default(),
        ssh_args: Vec::new(),
        runs: 1,
        timeout_secs: 900,
    };
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut value = || {
            it.next()
                .cloned()
                .ok_or_else(|| format!("{a} needs a value"))
        };
        match a.as_str() {
            "--app" => o.app = value()?.into(),
            "--out" => o.out = value()?.into(),
            "--project" => {
                o.project =
                    std::fs::canonicalize(value()?).map_err(|e| format!("--project: {e}"))?
            }
            "--remote" => o.remote = value()?,
            "--remote-path" => o.remote_path = value()?,
            "--relay-dist" => {
                o.relay_dist =
                    std::fs::canonicalize(value()?).map_err(|e| format!("--relay-dist: {e}"))?
            }
            "--ssh-arg" => o.ssh_args.push(value()?),
            "--runs" => {
                o.runs = value()?
                    .parse::<usize>()
                    .map_err(|_| "--runs needs a number")?
                    .max(1)
            }
            "--timeout-secs" => {
                o.timeout_secs = value()?
                    .parse()
                    .map_err(|_| "--timeout-secs needs a number")?
            }
            k if report::pair(k).is_some() => o.kind = k.to_owned(),
            other => return Err(format!("unknown argument {other}")),
        }
    }
    if o.kind.is_empty() {
        return Err("give the kind: remote-typing, remote-git-graph or remote-fuzzy".into());
    }
    for (what, empty) in [
        ("--app", o.app.as_os_str().is_empty()),
        ("--out", o.out.as_os_str().is_empty()),
        ("--project", o.project.as_os_str().is_empty()),
        ("--remote", o.remote.is_empty()),
        ("--relay-dist", o.relay_dist.as_os_str().is_empty()),
    ] {
        if empty {
            return Err(format!("{what} is required"));
        }
    }
    if !o.remote_path.starts_with('/') {
        return Err("--remote-path must be an absolute path on the remote machine".into());
    }
    o.binary = std::fs::canonicalize(o.app.join("Contents/MacOS/pitwall"))
        .map_err(|e| format!("{}: {e}", o.app.join("Contents/MacOS/pitwall").display()))?;
    Ok(o)
}

#[cfg(target_os = "macos")]
fn main() -> std::process::ExitCode {
    use serde_json::json;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let opts = match parse(&args) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("pw-perf-m7: {e}");
            return std::process::ExitCode::from(1);
        }
    };
    let result = (|| -> Result<u8, String> {
        std::fs::create_dir_all(&opts.out).map_err(|e| e.to_string())?;
        let scratch = std::env::temp_dir().join(format!("pw-m7-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
        let base = json!({
            "schema": "pitwall-perf-m7/1",
            "kind": opts.kind,
            "app": opts.app.display().to_string(),
            "remote": opts.remote,
            "remote_path": opts.remote_path,
            "project": opts.project.display().to_string(),
            "environment": pw_perf::instance::environment(),
            "definition": "per run a fresh measurement bundle (release + cargo feature perf-remote) on the local repository (untrusted); the in-app scenario measures the local checkout, connects the remote host over SSH (installing the dev relay and pairing on first contact), adds the remote checkout of the same repository to the window's bundle, switches the active checkout to it and measures it the same way (apps/desktop/src/perf-scenario-remote.ts)",
        });
        let write = |runs: &[serde_json::Value]| {
            let mut r = base.clone();
            r["summary"] = report::summary(&opts.kind, runs);
            r["runs"] = json!(runs);
            let _ = std::fs::write(
                opts.out.join("result.json"),
                format!("{}\n", serde_json::to_string_pretty(&r).unwrap_or_default()),
            );
            let _ = std::fs::write(
                opts.out.join("summary.md"),
                report::markdown(&opts.kind, &opts.remote, runs),
            );
        };
        write(&[]);
        let runs = drive::runs(&opts, &scratch, &write)?;
        let _ = std::fs::remove_dir_all(&scratch);
        let done = runs.iter().filter(|r| r["done"] == json!(true)).count();
        print!("{}", report::markdown(&opts.kind, &opts.remote, &runs));
        Ok(if done * 2 < opts.runs.max(1) { 3 } else { 0 })
    })();
    match result {
        Ok(code) => std::process::ExitCode::from(code),
        Err(e) => {
            eprintln!("pw-perf-m7: {e}");
            std::process::ExitCode::from(1)
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("pw-perf-m7 runs on macOS only");
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::report::*;
    use serde_json::json;

    #[test]
    fn the_remote_host_settings_carry_the_target_and_turn_off_direct() {
        let text = settings("me", "mini.local", Some(2222), &["-i".into(), "/k".into()]);
        assert_eq!(
            text,
            "schema = 1\n[[remote_hosts]]\nnickname = \"perf-remote\"\nhost = \"mini.local\"\nusername = \"me\"\ndirect = false\nport = 2222\nssh_args = [\"-i\", \"/k\"]\n"
        );
        let value: toml::Value = toml::from_str(&text).unwrap();
        let (hosts, warnings) = pw_link::remote_hosts::read(
            Some(&serde_json::to_value(&value["remote_hosts"]).unwrap()),
            None,
        );
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].name(), HOST_NAME);
        assert_eq!(
            hosts[0].direct, None,
            "direct connection is off — this measures LAN SSH"
        );
        assert_eq!(
            parse_remote("me@mini.local").unwrap(),
            ("me".into(), "mini.local".into(), None)
        );
        assert_eq!(parse_remote("me@h:22").unwrap().2, Some(22));
        assert!(parse_remote("mini.local").is_err());
    }

    #[test]
    fn the_summary_pairs_local_and_remote_of_completed_runs() {
        let runs = vec![
            json!({"done": true, "marks": {"local_typing": {"dispatchP50Ms": 0.4}, "remote_typing": {"dispatchP50Ms": 0.5}, "remote_connected": {"ms": 900.0}}}),
            json!({"done": false, "error": "launch: x", "marks": {}}),
        ];
        let s = summary("remote-typing", &runs);
        assert_eq!(s["completed"], 1);
        assert_eq!(s["local"][0]["dispatchP50Ms"], 0.4);
        assert_eq!(s["remote"][0]["dispatchP50Ms"], 0.5);
        assert_eq!(s["errors"], json!(["launch: x"]));
        let md = markdown("remote-typing", "me@mini", &runs);
        assert!(md.contains("| dispatch p50 ms | 0.4 | 0.5 |"), "{md}");
        assert!(md.contains("900.0"), "{md}");
        assert!(pair("typing").is_none());
    }
}
