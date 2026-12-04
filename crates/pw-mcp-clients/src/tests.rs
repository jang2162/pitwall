//! 가짜 홈 · 가짜 CLI 로 감지 · 계획 · 적용을 본다(19-v1-plan V1-23 완료 기준). 사람의 진짜 홈은 건드리지 않는다 — 홈 · PATH ·
//! 백업 폴더 · 등록할 명령이 모두 임시 폴더다.

use std::fs;
use std::path::{Path, PathBuf};

use pw_rpc::{ConnectionScope, code};
use serde_json::{Value, json};

use super::*;
use crate::process::ProcessEnv;

struct Fake {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    project: PathBuf,
    bin: PathBuf,
    backup: PathBuf,
    program: PathBuf,
}

impl Fake {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(tmp.path()).unwrap();
        let home = base.join("home");
        let project = base.join("repo");
        let bin = base.join("bin");
        for d in [&home, &project, &bin] {
            fs::create_dir_all(d).unwrap();
        }
        Self {
            // 공백이 든 경로 — 인자 배열이 한 인자로 넘기는지 본다.
            program: base.join("Pitwall App").join("pitwall"),
            backup: base.join("state").join("backup"),
            home,
            project,
            bin,
            _tmp: tmp,
        }
    }

    /// PATH 는 `bin` 하나(빈 폴더면 CLI 가 없다).
    fn env(&self) -> Env {
        Env {
            home: self.home.clone(),
            process: ProcessEnv {
                path: self.bin.clone().into_os_string(),
                vars: Default::default(),
            },
            backup_dir: self.backup.clone(),
            program: Ok(self.program.clone()),
            timeouts: Default::default(),
        }
    }

    fn file(&self, rel: &[&str]) -> PathBuf {
        rel.iter().fold(self.home.clone(), |p, r| p.join(r))
    }

    fn backups(&self) -> Vec<String> {
        match fs::read_dir(&self.backup) {
            Ok(dir) => {
                let mut names: Vec<String> = dir
                    .map(|e| fs::read_to_string(e.unwrap().path()).unwrap())
                    .collect();
                names.sort();
                names
            }
            Err(_) => Vec::new(),
        }
    }
}

fn params(
    client: McpClientId,
    scope: McpClientScope,
    action: McpClientAction,
) -> McpClientPlanParams {
    McpClientPlanParams {
        client,
        scope,
        project_id: None,
        action,
        replace: false,
    }
}

fn apply_params(p: &McpClientPlanParams, digest: &str) -> McpClientApplyParams {
    McpClientApplyParams {
        client: p.client,
        scope: p.scope,
        project_id: p.project_id.clone(),
        action: p.action,
        replace: p.replace,
        digest: digest.to_owned(),
    }
}

fn ready(plan: &McpClientPlan) -> (&McpClientChange, &str) {
    match plan {
        McpClientPlan::Ready { change, digest, .. } => (change, digest),
        other => panic!("not ready: {other:?}"),
    }
}

/// 계획 → 그 해시로 적용.
fn approve(env: &Env, root: Option<&Path>, p: &McpClientPlanParams) -> McpClientTarget {
    let plan = plan(env, root, p).unwrap();
    let (_, digest) = ready(&plan);
    apply(env, root, &apply_params(p, digest)).unwrap()
}

/// 사람의 `~/.claude.json`(다른 키 · 다른 서버 · 네 칸 들여쓰기 · 숫자 표기)에 `pitwall` 만 더해진다. 다른 바이트는 그대로이고,
/// 원본이 백업되고, 해제하면 원문 그대로 돌아온다. 통째 쓰기(값으로 읽어 다시 쓰기)로 되돌리면 앞뒤 원문 비교가 실패한다.
#[test]
fn registering_adds_only_the_entry_and_unregistering_takes_only_it() {
    let f = Fake::new();
    let original = "{\n    \"numStartups\": 12,\n    \"theme\": \"dark\",\n    \"ratio\": 1.50,\n    \"mcpServers\": {\n        \"github\": {\"command\": \"gh\", \"args\": []}\n    },\n    \"projects\": {}\n}\n";
    let path = f.file(&[".claude.json"]);
    fs::write(&path, original).unwrap();
    let env = f.env();
    let p = params(
        McpClientId::ClaudeCode,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    let plan = plan(&env, None, &p).unwrap();
    let (change, _) = ready(&plan);
    let McpClientChange::File { diff, created, .. } = change else {
        panic!("no cli on the path — the file is edited: {change:?}");
    };
    assert!(!created);
    assert!(diff.contains("+        \"pitwall\": {"), "{diff}");
    assert!(!diff.contains("-    \"numStartups\""), "{diff}");
    // 계획은 아무것도 쓰지 않는다.
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    let target = approve(&env, None, &p);
    assert_eq!(target.entry, McpClientEntry::Same);
    let after = fs::read_to_string(&path).unwrap();
    let program = serde_json::to_string(&f.program.display().to_string()).unwrap();
    let expected = original.replace(
        "\"args\": []}\n    },",
        &format!(
            "\"args\": []}},\n        \"pitwall\": {{\n            \"type\": \"stdio\",\n            \"command\": {program},\n            \"args\": [\n                \"mcp\"\n            ]\n        }}\n    }},"
        ),
    );
    assert_eq!(after, expected);
    assert_eq!(f.backups(), vec![original.to_owned()]);

    let un = params(
        McpClientId::ClaudeCode,
        McpClientScope::Global,
        McpClientAction::Unregister,
    );
    let target = approve(&env, None, &un);
    assert_eq!(target.entry, McpClientEntry::Absent);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

/// `toml_edit` 이 문자열 값을 적는 꼴. 역슬래시가 든 값(Windows 경로)은 리터럴 문자열(`'C:\…'`)로 적어 Rust 의 `{:?}`
/// (`"C:\\…"`)와 다르다(CI run 47308333863).
fn toml_string(text: &str) -> String {
    toml_edit::Value::from(text).to_string()
}

/// Codex 의 TOML: 주석 · 다른 키가 남고 `[mcp_servers.pitwall]` 만 더해진다. 해제하면 원문.
#[test]
fn codex_toml_keeps_comments() {
    let f = Fake::new();
    let original =
        "# codex settings\nmodel = \"o3\" # pinned\n\n[mcp_servers.other]\ncommand = \"x\"\n";
    let path = f.file(&[".codex", "config.toml"]);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, original).unwrap();
    let env = f.env();
    let p = params(
        McpClientId::Codex,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    let target = approve(&env, None, &p);
    assert_eq!(target.entry, McpClientEntry::Same);
    assert!(target.installed);
    let after = fs::read_to_string(&path).unwrap();
    assert_eq!(
        after,
        format!(
            "{original}\n[mcp_servers.pitwall]\ncommand = {}\nargs = [\"mcp\"]\n",
            toml_string(&f.program.display().to_string())
        )
    );
    let doc: toml_edit::DocumentMut = after.parse().unwrap();
    assert_eq!(
        doc["mcp_servers"]["pitwall"]["command"].as_str(),
        Some(f.program.display().to_string().as_str())
    );
    let un = params(
        McpClientId::Codex,
        McpClientScope::Global,
        McpClientAction::Unregister,
    );
    approve(&env, None, &un);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

/// 프로젝트 범위: 없던 `.mcp.json` · `.cursor/mcp.json` · `.codex/config.toml` 을 만든다. 계획은 커밋될 수 있는 파일이라고 알리고, 원본이 없으니 백업은 없다.
#[test]
fn project_files_are_created_and_marked_committable() {
    let f = Fake::new();
    let env = f.env();
    for (client, rel) in [
        (McpClientId::ClaudeCode, vec![".mcp.json"]),
        (McpClientId::Cursor, vec![".cursor", "mcp.json"]),
    ] {
        let p = params(client, McpClientScope::Project, McpClientAction::Register);
        let plan = plan(&env, Some(&f.project), &p).unwrap();
        let McpClientPlan::Ready {
            committable,
            backup,
            change: McpClientChange::File { created, .. },
            ..
        } = &plan
        else {
            panic!("{plan:?}");
        };
        assert!(committable);
        assert!(created);
        assert_eq!(*backup, None);
        approve(&env, Some(&f.project), &p);
        let path = rel.iter().fold(f.project.clone(), |p, r| p.join(r));
        let written: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(
            written,
            json!({ "mcpServers": { "pitwall": {
                "type": "stdio",
                "command": f.program.display().to_string(),
                "args": ["mcp"],
            } } })
        );
    }
    // Codex 의 프로젝트 파일(신뢰한 프로젝트에서 Codex 가 읽는다) — CLI 는 전역에만 쓰므로 늘 파일 길이다.
    let p = params(
        McpClientId::Codex,
        McpClientScope::Project,
        McpClientAction::Register,
    );
    assert!(matches!(
        plan(&env, Some(&f.project), &p).unwrap(),
        McpClientPlan::Ready {
            committable: true,
            change: McpClientChange::File { created: true, .. },
            ..
        }
    ));
    approve(&env, Some(&f.project), &p);
    assert_eq!(
        fs::read_to_string(f.project.join(".codex").join("config.toml")).unwrap(),
        format!(
            "[mcp_servers.pitwall]\ncommand = {}\nargs = [\"mcp\"]\n",
            toml_string(&f.program.display().to_string())
        )
    );
    // 전역 계획은 커밋되는 파일이 아니다.
    let p = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    assert!(matches!(
        plan(&env, None, &p).unwrap(),
        McpClientPlan::Ready {
            committable: false,
            ..
        }
    ));
}

/// 승인(그 계획의 해시) 없이는 쓰지 않는다 — 틀린 해시, 계획 뒤에 파일이 바뀐 경우 모두 `CONFLICT` 이고 파일 · 백업이 그대로다.
#[test]
fn nothing_is_written_without_the_approved_digest() {
    let f = Fake::new();
    let path = f.file(&[".cursor", "mcp.json"]);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "{\"mcpServers\": {}}").unwrap();
    let env = f.env();
    let p = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    let err = apply(&env, None, &apply_params(&p, "0000000000000000")).unwrap_err();
    assert_eq!(err.code, code::CONFLICT);
    assert_eq!(err.data, Some(json!({ "reason": "stale" })));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{\"mcpServers\": {}}");

    let shown = plan(&env, None, &p).unwrap();
    let (_, digest) = ready(&shown);
    // 사람이 보는 사이 다른 것이 파일을 바꿨다.
    fs::write(&path, "{\"mcpServers\": {}, \"x\": 1}").unwrap();
    let err = apply(&env, None, &apply_params(&p, digest)).unwrap_err();
    assert_eq!(err.code, code::CONFLICT);
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{\"mcpServers\": {}, \"x\": 1}"
    );
    assert!(f.backups().is_empty());
}

/// 다른 `pitwall` 항목이 있으면 등록 계획은 `conflict` 이고(덮지 않는다), 「바꾸기」(`replace`)만 그 항목을 바꾼다.
#[test]
fn a_different_entry_is_not_overwritten_without_asking() {
    let f = Fake::new();
    let path = f.file(&[".cursor", "mcp.json"]);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let original =
        "{\"mcpServers\": {\"pitwall\": {\"command\": \"/old/pitwall\", \"args\": [\"mcp\"]}}}";
    fs::write(&path, original).unwrap();
    let env = f.env();
    let view = detect(&env, None);
    let cursor = view
        .targets
        .iter()
        .find(|t| t.client == McpClientId::Cursor)
        .unwrap();
    assert!(matches!(
        &cursor.entry,
        McpClientEntry::Different { existing } if existing.contains("/old/pitwall")
    ));

    let mut p = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    let shown = plan(&env, None, &p).unwrap();
    assert!(
        matches!(&shown, McpClientPlan::Conflict { existing } if existing.contains("/old/pitwall")),
        "{shown:?}"
    );
    // conflict 계획에는 해시가 없다 — 무엇을 줘도 쓰지 않는다.
    assert!(apply(&env, None, &apply_params(&p, "")).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    p.replace = true;
    let target = approve(&env, None, &p);
    assert_eq!(target.entry, McpClientEntry::Same);
}

/// 이미 같은 항목 · 없는 항목은 할 것이 없다. 읽지 못하는 파일은 쓰지 않는다.
#[test]
fn unchanged_and_unreadable_plans_write_nothing() {
    let f = Fake::new();
    let env = f.env();
    let un = params(
        McpClientId::ClaudeCode,
        McpClientScope::Global,
        McpClientAction::Unregister,
    );
    assert_eq!(
        plan(&env, None, &un).unwrap(),
        McpClientPlan::Unchanged {
            reason: McpClientUnchanged::NotRegistered
        }
    );
    let path = f.file(&[".claude.json"]);
    fs::write(&path, "{ not json").unwrap();
    let p = params(
        McpClientId::ClaudeCode,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    assert!(matches!(
        plan(&env, None, &p).unwrap(),
        McpClientPlan::Unreadable { .. }
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ not json");
}

/// 감지: 홈에 설정 폴더가 있는 클라이언트만 설치됨, 프로젝트를 주면 그 프로젝트의 둘이 더해진다.
#[test]
fn detect_reports_installed_clients_and_paths() {
    let f = Fake::new();
    fs::create_dir_all(f.file(&[".cursor"])).unwrap();
    let env = f.env();
    let view = detect(&env, None);
    assert_eq!(
        view.command,
        Some(McpServerCommand {
            program: f.program.display().to_string(),
            args: vec!["mcp".to_owned()],
        })
    );
    let installed: Vec<(McpClientId, bool)> = view
        .targets
        .iter()
        .map(|t| (t.client, t.installed))
        .collect();
    assert_eq!(
        installed,
        vec![
            (McpClientId::ClaudeCode, false),
            (McpClientId::Codex, false),
            (McpClientId::Cursor, true),
        ]
    );
    assert!(
        view.targets
            .iter()
            .all(|t| t.writer == McpClientWriter::File)
    );
    let view = detect(&env, Some(&f.project));
    let project: Vec<(McpClientId, String)> = view
        .targets
        .iter()
        .filter(|t| t.scope == McpClientScope::Project)
        .map(|t| (t.client, t.config_path.clone()))
        .collect();
    assert_eq!(
        project,
        vec![
            (
                McpClientId::ClaudeCode,
                f.project.join(".mcp.json").display().to_string()
            ),
            (
                McpClientId::Codex,
                f.project
                    .join(".codex")
                    .join("config.toml")
                    .display()
                    .to_string()
            ),
            (
                McpClientId::Cursor,
                f.project
                    .join(".cursor")
                    .join("mcp.json")
                    .display()
                    .to_string()
            ),
        ]
    );
}

/// 설정 창의 Host 연결만 — 다른 창 · 창 없음 · 프로젝트 · 파일 창 · MCP 세션(에이전트)은 거절. 판정은 transport 가 정한 label 로.
#[test]
fn only_the_settings_window_may_register() {
    let settings = |label: &str| label == "settings";
    assert!(settings_window_only(&ConnectionScope::Host, Some("settings"), &settings).is_ok());
    let refused = [
        (ConnectionScope::Host, Some("welcome"), "notSettingsWindow"),
        (ConnectionScope::Host, None, "noWindow"),
        (
            ConnectionScope::Project("p".into()),
            Some("settings"),
            "notSettingsWindow",
        ),
        (
            pw_rpc::Caller::file(pw_rpc::Role::Owner, "/f".into()).scope,
            Some("settings"),
            "notSettingsWindow",
        ),
        (ConnectionScope::Agent, Some("settings"), "agentSession"),
    ];
    for (scope, window, reason) in refused {
        let err = settings_window_only(&scope, window, &settings).unwrap_err();
        assert_eq!(err.code, code::PERMISSION_DENIED, "{scope:?} {window:?}");
        assert_eq!(err.data, Some(json!({ "reason": reason })));
    }
}

/// 공식 CLI 의 길: 가짜 `claude` · `codex` 가 받은 인자를 한 줄에 하나씩 적는다. 등록할 명령의 경로(공백이 든)가 한 인자로
/// 넘어가고, 셸을 거치지 않는다. 바꾸기는 지우기 → 더하기 차례다. 파일은 CLI 의 일이라 Pitwall 이 고치지 않는다(백업만).
#[cfg(unix)]
mod cli {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// 받은 인자를 `log` 에 `\0` 로 이어 한 줄로 적는다. `--version` 이면 판을 말한다.
    fn fake_cli(bin: &Path, name: &str, log: &Path) {
        let path = bin.join(name);
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nif [ \"$1\" = --version ]; then echo '2.1.300 (fake)'; exit 0; fi\nfor a in \"$@\"; do printf '%s\\0' \"$a\" >> '{log}'; done\necho >> '{log}'\npwd >> '{log}'\n",
                log = log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn calls(log: &Path) -> Vec<(Vec<String>, String)> {
        let text = fs::read_to_string(log).unwrap_or_default();
        let lines: Vec<&str> = text.lines().collect();
        lines
            .chunks(2)
            .map(|c| {
                (
                    c[0].split('\0')
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .collect(),
                    c[1].to_owned(),
                )
            })
            .collect()
    }

    #[test]
    fn the_cli_gets_an_argument_array() {
        let f = Fake::new();
        let log = f.bin.join("calls.log");
        fake_cli(&f.bin, "claude", &log);
        fake_cli(&f.bin, "codex", &log);
        let env = f.env();
        let claude = f.bin.join("claude").display().to_string();
        let codex = f.bin.join("codex").display().to_string();
        let program = f.program.display().to_string();

        let view = detect(&env, Some(&f.project));
        let writers: Vec<_> = view
            .targets
            .iter()
            .map(|t| (t.client, t.scope, t.writer.clone()))
            .collect();
        assert_eq!(
            writers,
            vec![
                (
                    McpClientId::ClaudeCode,
                    McpClientScope::Global,
                    McpClientWriter::Cli {
                        program: claude.clone(),
                        version: "2.1.300 (fake)".into()
                    }
                ),
                (
                    McpClientId::Codex,
                    McpClientScope::Global,
                    McpClientWriter::Cli {
                        program: codex.clone(),
                        version: "2.1.300 (fake)".into()
                    }
                ),
                (
                    McpClientId::Cursor,
                    McpClientScope::Global,
                    McpClientWriter::File
                ),
                (
                    McpClientId::ClaudeCode,
                    McpClientScope::Project,
                    McpClientWriter::Cli {
                        program: claude.clone(),
                        version: "2.1.300 (fake)".into()
                    }
                ),
                (
                    McpClientId::Codex,
                    McpClientScope::Project,
                    McpClientWriter::File
                ),
                (
                    McpClientId::Cursor,
                    McpClientScope::Project,
                    McpClientWriter::File
                ),
            ]
        );
        // 판을 묻기만 했다 — 등록 명령은 아직 없다.
        assert!(calls(&log).is_empty());

        let p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        let shown = plan(&env, None, &p).unwrap();
        let (change, _) = ready(&shown);
        let expected = vec![
            claude.clone(),
            "mcp".into(),
            "add".into(),
            "--transport".into(),
            "stdio".into(),
            "--scope".into(),
            "user".into(),
            "pitwall".into(),
            "--".into(),
            program.clone(),
            "mcp".into(),
        ];
        assert_eq!(
            change,
            &McpClientChange::Cli {
                commands: vec![McpClientCommandLine {
                    argv: expected.clone(),
                    cwd: f.home.display().to_string(),
                }]
            }
        );
        approve(&env, None, &p);
        assert_eq!(
            calls(&log),
            vec![(expected[1..].to_vec(), f.home.display().to_string())]
        );

        // 프로젝트 범위: 그 루트에서 `--scope project`.
        fs::remove_file(&log).unwrap();
        let mut p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Project,
            McpClientAction::Register,
        );
        p.project_id = Some("p".into());
        approve(&env, Some(&f.project), &p);
        let got = calls(&log);
        assert_eq!(got.len(), 1);
        assert_eq!(
            got[0].0[..7],
            [
                "mcp",
                "add",
                "--transport",
                "stdio",
                "--scope",
                "project",
                "pitwall"
            ]
        );
        assert_eq!(got[0].1, f.project.display().to_string());

        // Codex 의 바꾸기: 다른 항목이 있으면 묻고, `replace` 면 지우기 → 더하기. 원본은 백업된다.
        fs::remove_file(&log).unwrap();
        let codex_file = f.file(&[".codex", "config.toml"]);
        fs::create_dir_all(codex_file.parent().unwrap()).unwrap();
        let original = "[mcp_servers.pitwall]\ncommand = \"/old\"\n";
        fs::write(&codex_file, original).unwrap();
        let mut p = params(
            McpClientId::Codex,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        assert!(matches!(
            plan(&env, None, &p).unwrap(),
            McpClientPlan::Conflict { .. }
        ));
        assert!(calls(&log).is_empty());
        p.replace = true;
        approve(&env, None, &p);
        let got: Vec<Vec<String>> = calls(&log).into_iter().map(|(argv, _)| argv).collect();
        assert_eq!(
            got,
            vec![
                vec!["mcp".to_owned(), "remove".into(), "pitwall".into()],
                vec![
                    "mcp".to_owned(),
                    "add".into(),
                    "pitwall".into(),
                    "--".into(),
                    program.clone(),
                    "mcp".into()
                ],
            ]
        );
        // 가짜 CLI 는 파일을 고치지 않는다 — Pitwall 도 고치지 않았다.
        assert_eq!(fs::read_to_string(&codex_file).unwrap(), original);
        assert_eq!(f.backups(), vec![original.to_owned()]);
    }

    /// CLI 가 실패하면 그 출력과 함께 오류다.
    #[test]
    fn a_failing_cli_reports_its_output() {
        let f = Fake::new();
        let path = f.bin.join("claude");
        fs::write(
            &path,
            "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 2.0.0; exit 0; fi\necho 'already exists' >&2\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        let env = f.env();
        let p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        let shown = plan(&env, None, &p).unwrap();
        let (_, digest) = ready(&shown);
        let err = apply(&env, None, &apply_params(&p, digest)).unwrap_err();
        assert_eq!(err.data, Some(json!({ "reason": "cliFailed" })));
        assert!(err.message.contains("already exists"), "{}", err.message);
    }

    /// `--version` 이 판을 말하지 않으면 CLI 를 쓰지 않고 파일을 고친다.
    #[test]
    fn a_cli_without_a_version_falls_back_to_the_file() {
        let f = Fake::new();
        let path = f.bin.join("claude");
        fs::write(&path, "#!/bin/sh\nexit 3\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        let view = detect(&f.env(), None);
        assert_eq!(view.targets[0].writer, McpClientWriter::File);
        assert!(view.targets[0].installed);
    }
}

/// `mcpServers` 에 `pitwall` 이 두 번 있으면 해제가 둘 다 지운다 — 마지막 것만 지우면 앞의 것이 살아난다(리뷰 R6).
#[test]
fn unregistering_removes_every_duplicate_key() {
    let f = Fake::new();
    let path = f.file(&[".cursor", "mcp.json"]);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(
        &path,
        "{\"mcpServers\": {\"pitwall\": {\"command\": \"/a\"}, \"other\": 1, \"pitwall\": {\"command\": \"/b\"}}}",
    )
    .unwrap();
    let env = f.env();
    let un = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Unregister,
    );
    let target = approve(&env, None, &un);
    assert_eq!(target.entry, McpClientEntry::Absent);
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{\"mcpServers\": {\"other\": 1}}"
    );
}

/// 백업은 클라이언트 · 범위 · 파일마다 새것 [`clients::BACKUP_KEEP`] 개만 남는다(리뷰 R5). 다른 꼬리의 백업은 건드리지 않는다.
#[test]
fn old_backups_are_pruned_per_client_and_scope() {
    let f = Fake::new();
    let env = f.env();
    let cursor = f.file(&[".cursor", "mcp.json"]);
    fs::create_dir_all(cursor.parent().unwrap()).unwrap();
    fs::write(&cursor, "{}").unwrap();
    fs::write(f.file(&[".claude.json"]), "{}").unwrap();
    // 다른 클라이언트의 백업 하나.
    approve(
        &env,
        None,
        &params(
            McpClientId::ClaudeCode,
            McpClientScope::Global,
            McpClientAction::Register,
        ),
    );
    let reg = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Register,
    );
    let un = params(
        McpClientId::Cursor,
        McpClientScope::Global,
        McpClientAction::Unregister,
    );
    for _ in 0..7 {
        approve(&env, None, &reg);
        approve(&env, None, &un);
    }
    let names: Vec<String> = fs::read_dir(&f.backup)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    let of = |suffix: &str| names.iter().filter(|n| n.ends_with(suffix)).count();
    assert_eq!(of("-cursor-global-mcp.json"), clients::BACKUP_KEEP);
    assert_eq!(of("-claudeCode-global-.claude.json"), 1);
    // 남은 것은 가장 새것들이다 — 마지막 백업(해제 직전 원본)은 등록된 내용이다.
    let mut newest: Vec<&String> = names
        .iter()
        .filter(|n| n.ends_with("-cursor-global-mcp.json"))
        .collect();
    newest.sort_by_key(|n| {
        let (m, rest) = n.split_once('-').unwrap();
        let (c, _) = rest.split_once('-').unwrap();
        (m.parse::<u128>().unwrap(), c.parse::<u64>().unwrap())
    });
    let last = fs::read_to_string(f.backup.join(newest.last().unwrap())).unwrap();
    assert!(last.contains("pitwall"), "{last}");
}

/// 리뷰 반영(F1 · F2 · R1 ~ R3): 권한 · 링크 · 가짜 CLI. 심링크와 `#!/bin/sh` 가짜 CLI 가 필요해 unix 만.
#[cfg(unix)]
mod review {
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::time::Duration;

    use super::*;

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn script(bin: &Path, name: &str, body: &str) {
        let path = bin.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// F1: 원본 0600 → 백업 0600 · 폴더 0700, 원본이 더 좁으면(0400) 원본 권한, 넓으면(0644) 0600. 쓴 대상 파일은 원래 권한 그대로.
    #[test]
    fn backups_never_widen_the_original_permissions() {
        for (original, expected) in [(0o600, 0o600), (0o400, 0o400), (0o644, 0o600)] {
            let f = Fake::new();
            let path = f.file(&[".claude.json"]);
            fs::write(
                &path,
                "{\"mcpServers\": {\"x\": {\"env\": {\"TOKEN\": \"secret\"}}}}",
            )
            .unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(original)).unwrap();
            let env = f.env();
            let p = params(
                McpClientId::ClaudeCode,
                McpClientScope::Global,
                McpClientAction::Register,
            );
            if original == 0o400 {
                // 읽기 전용 원본은 고칠 수 없다 — 백업까지만 본다(쓰기 실패는 기대한 것).
                let shown = plan(&env, None, &p).unwrap();
                let (_, digest) = ready(&shown);
                let _ = apply(&env, None, &apply_params(&p, digest));
            } else {
                approve(&env, None, &p);
                assert_eq!(mode(&path), original, "the written file keeps its mode");
            }
            assert_eq!(mode(&f.backup), 0o700);
            let backups: Vec<PathBuf> = fs::read_dir(&f.backup)
                .unwrap()
                .map(|e| e.unwrap().path())
                .collect();
            assert_eq!(backups.len(), 1);
            assert_eq!(mode(&backups[0]), expected, "original {original:o}");
        }
    }

    /// F2: 저장소의 `.mcp.json` 이 사람의 `~/.claude.json` 을 가리키는 링크면 감지는 `linked`, 계획은 `linked`(해시 없음), 무엇을
    /// 줘도 쓰지 않는다.
    #[test]
    fn a_linked_project_file_is_refused() {
        let f = Fake::new();
        let home_file = f.file(&[".claude.json"]);
        fs::write(&home_file, "{}").unwrap();
        let link = f.project.join(".mcp.json");
        symlink(&home_file, &link).unwrap();
        let env = f.env();
        let view = detect(&env, Some(&f.project));
        let t = view
            .targets
            .iter()
            .find(|t| t.client == McpClientId::ClaudeCode && t.scope == McpClientScope::Project)
            .unwrap();
        assert_eq!(
            t.entry,
            McpClientEntry::Linked {
                link: link.display().to_string()
            }
        );
        let mut p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Project,
            McpClientAction::Register,
        );
        p.project_id = Some("p".into());
        assert_eq!(
            plan(&env, Some(&f.project), &p).unwrap(),
            McpClientPlan::Linked {
                link: link.display().to_string()
            }
        );
        assert!(apply(&env, Some(&f.project), &apply_params(&p, "")).is_err());
        assert_eq!(fs::read_to_string(&home_file).unwrap(), "{}");
        assert!(!f.backup.exists());
    }

    /// F2: `.cursor` 폴더가 저장소 밖을 가리키는 링크면(파일은 없음) 그 너머에 `mcp.json` 을 만들지 않는다.
    #[test]
    fn a_linked_project_folder_is_refused() {
        let f = Fake::new();
        let elsewhere = f.home.join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        let link = f.project.join(".cursor");
        symlink(&elsewhere, &link).unwrap();
        let env = f.env();
        let p = params(
            McpClientId::Cursor,
            McpClientScope::Project,
            McpClientAction::Register,
        );
        assert_eq!(
            plan(&env, Some(&f.project), &p).unwrap(),
            McpClientPlan::Linked {
                link: link.display().to_string()
            }
        );
        assert!(apply(&env, Some(&f.project), &apply_params(&p, "")).is_err());
        assert!(!elsewhere.join("mcp.json").exists());
    }

    /// F2: 전역 설정이 사람이 둔 dotfiles 링크면 따르되, 계획은 링크를 푼 실제 경로(`path`)와 링크(`via`)를 보이고 그 파일에 쓴다.
    /// 링크는 링크로 남는다.
    #[test]
    fn a_linked_global_file_shows_and_writes_the_real_path() {
        let f = Fake::new();
        let dotfiles = f.home.join("dotfiles");
        fs::create_dir_all(&dotfiles).unwrap();
        let real = dotfiles.join("claude.json");
        fs::write(&real, "{}").unwrap();
        let link = f.file(&[".claude.json"]);
        symlink(&real, &link).unwrap();
        let env = f.env();
        let p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        let shown = plan(&env, None, &p).unwrap();
        let (change, _) = ready(&shown);
        let McpClientChange::File {
            path, via, diff, ..
        } = change
        else {
            panic!("{change:?}");
        };
        assert_eq!(path, &real.display().to_string());
        assert_eq!(via.as_deref(), Some(link.display().to_string().as_str()));
        assert!(
            diff.starts_with(&format!("--- {}", real.display())),
            "{diff}"
        );
        let target = approve(&env, None, &p);
        assert_eq!(target.config_path, real.display().to_string());
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert!(fs::read_to_string(&real).unwrap().contains("pitwall"));
    }

    /// R1: CLI 길에서 다른 항목 A 를 보고 「바꾸기」 를 승인했는데 그 사이 B 로 바뀌면 — 부를 명령줄은 같아도 — `stale` 이고 CLI 를
    /// 부르지 않는다(해시가 원문을 먹는다).
    #[test]
    fn a_cli_replacement_goes_stale_when_the_entry_changes() {
        let f = Fake::new();
        let log = f.bin.join("calls.log");
        script(
            &f.bin,
            "codex",
            &format!(
                "if [ \"$1\" = --version ]; then echo 0.80.0; exit 0; fi\necho \"$@\" >> '{}'",
                log.display()
            ),
        );
        let path = f.file(&[".codex", "config.toml"]);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "[mcp_servers.pitwall]\ncommand = \"/a\"\n").unwrap();
        let env = f.env();
        let mut p = params(
            McpClientId::Codex,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        p.replace = true;
        let shown = plan(&env, None, &p).unwrap();
        let (_, digest) = ready(&shown);
        fs::write(&path, "[mcp_servers.pitwall]\ncommand = \"/b\"\n").unwrap();
        let after = plan(&env, None, &p).unwrap();
        assert_eq!(
            ready(&after).0,
            ready(&shown).0,
            "the command lines are the same"
        );
        let err = apply(&env, None, &apply_params(&p, digest)).unwrap_err();
        assert_eq!(err.data, Some(json!({ "reason": "stale" })));
        assert!(!log.exists());
    }

    /// R2: CLI 는 주어진 환경만 받는다 — 이 시험 프로세스의 변수(`CARGO_MANIFEST_DIR`)는 새지 않는다.
    #[test]
    fn the_cli_gets_only_the_given_environment() {
        assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
        let f = Fake::new();
        let seen = f.bin.join("env.txt");
        script(
            &f.bin,
            "claude",
            &format!(
                "if [ \"$1\" = --version ]; then echo 2.0.0; exit 0; fi\n/usr/bin/env > '{}'",
                seen.display()
            ),
        );
        let mut env = f.env();
        env.process.vars.insert("PW_GIVEN".into(), "yes".into());
        approve(
            &env,
            None,
            &params(
                McpClientId::ClaudeCode,
                McpClientScope::Global,
                McpClientAction::Register,
            ),
        );
        let text = fs::read_to_string(&seen).unwrap();
        assert!(text.lines().any(|l| l == "PW_GIVEN=yes"), "{text}");
        assert!(!text.contains("CARGO_MANIFEST_DIR="), "{text}");
    }

    /// R3: 끝나지 않는 CLI 는 시한에 꺼지고 오류다(시한을 1초로 준다 — 시험이 기다리는 것은 시한 자체다).
    #[test]
    fn a_hung_cli_is_stopped_at_its_deadline() {
        let f = Fake::new();
        script(
            &f.bin,
            "claude",
            "if [ \"$1\" = --version ]; then echo 2.0.0; exit 0; fi\nexec /bin/sleep 300",
        );
        let mut env = f.env();
        env.timeouts.run = Duration::from_secs(1);
        let p = params(
            McpClientId::ClaudeCode,
            McpClientScope::Global,
            McpClientAction::Register,
        );
        let shown = plan(&env, None, &p).unwrap();
        let (_, digest) = ready(&shown);
        let started = std::time::Instant::now();
        let err = apply(&env, None, &apply_params(&p, digest)).unwrap_err();
        assert_eq!(err.data, Some(json!({ "reason": "cliFailed" })));
        assert!(err.message.contains("did not finish"), "{}", err.message);
        assert!(started.elapsed() < Duration::from_secs(60));
    }
}
