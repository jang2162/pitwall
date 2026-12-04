//! 감지 · 계획 · 적용의 몸통(크레이트 문서). RPC 와 창 판정은 `lib.rs`, 여기는 홈 · PATH 를 받는 함수다 — 시험은 가짜 홈과 가짜
//! CLI 로 부른다.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use pw_rpc::{RpcError, code};
use serde_json::{Value, json};

use crate::json::{JsonDoc, JsonEditError};
use crate::process::{self, ProcessEnv, Timeouts};
use crate::toml::TomlDoc;
use crate::{
    McpClientAction, McpClientApplyParams, McpClientChange, McpClientCommandLine, McpClientEntry,
    McpClientId, McpClientPlan, McpClientPlanParams, McpClientScope, McpClientTarget,
    McpClientUnchanged, McpClientWriter, McpClientsView, McpServerCommand,
};

/// 클라이언트 설정에 쓰는 서버 이름.
pub const SERVER_NAME: &str = "pitwall";
/// 등록할 명령의 인자.
pub const SERVER_ARGS: &[&str] = &["mcp"];

/// 등록할 Pitwall CLI 의 절대 경로: 「Shell 명령 설치」 의 위치(`target`)가 이 앱(`app`)을 가리키면 그 위치(앱을 옮겨도 설치를
/// 다시 하면 이어진다), 아니면 이 앱 바이너리의 실제 경로.
pub fn pitwall_program(
    target: &Result<PathBuf, String>,
    app: &Result<PathBuf, String>,
) -> Result<PathBuf, String> {
    let app = app.clone()?;
    let app = fs::canonicalize(&app)
        .map_err(|e| format!("cannot locate the app binary {}: {e}", app.display()))?;
    if let Ok(target) = target
        && pw_open_with::cli::install_state(target, &app) == pw_open_with::cli::CliInstall::ThisApp
    {
        return Ok(target.clone());
    }
    Ok(app)
}

/// 감지 · 계획 · 적용이 보는 바깥.
#[derive(Debug, Clone)]
pub struct Env {
    /// 사람의 홈(시험은 가짜 홈).
    pub home: PathBuf,
    /// CLI 를 찾을 PATH 와 CLI 에 줄 환경(로그인 셸).
    pub process: ProcessEnv,
    /// 원본을 둘 폴더(`$STATE/backup`).
    pub backup_dir: PathBuf,
    /// 등록할 Pitwall CLI 의 절대 경로. 구하지 못했으면 까닭.
    pub program: Result<PathBuf, String>,
    /// CLI 의 시한(`--version` · 등록 명령).
    pub timeouts: Timeouts,
}

impl Env {
    fn command(&self) -> Result<McpServerCommand, String> {
        let program = self.program.clone()?;
        Ok(McpServerCommand {
            program: program.display().to_string(),
            args: SERVER_ARGS.iter().map(|s| (*s).to_owned()).collect(),
        })
    }
}

/// 클라이언트의 설정 파일 꼴.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Json,
    Toml,
}

impl McpClientId {
    const ALL: [Self; 3] = [Self::ClaudeCode, Self::Codex, Self::Cursor];

    fn format(self) -> Format {
        match self {
            Self::Codex => Format::Toml,
            Self::ClaudeCode | Self::Cursor => Format::Json,
        }
    }

    /// 범위의 설정 파일. Codex 의 프로젝트 파일은 신뢰한 프로젝트에서만 읽힌다(Codex 의 설정 층 — 05 「클라이언트 자동 등록」).
    fn config_path(
        self,
        scope: McpClientScope,
        home: &Path,
        root: Option<&Path>,
    ) -> Option<PathBuf> {
        match (self, scope) {
            (Self::ClaudeCode, McpClientScope::Global) => Some(home.join(".claude.json")),
            (Self::ClaudeCode, McpClientScope::Project) => Some(root?.join(".mcp.json")),
            (Self::Codex, McpClientScope::Global) => Some(home.join(".codex").join("config.toml")),
            (Self::Codex, McpClientScope::Project) => {
                Some(root?.join(".codex").join("config.toml"))
            }
            (Self::Cursor, McpClientScope::Global) => Some(home.join(".cursor").join("mcp.json")),
            (Self::Cursor, McpClientScope::Project) => Some(root?.join(".cursor").join("mcp.json")),
        }
    }

    /// 공식 CLI 의 이름. 그 범위에 쓸 CLI 가 없으면 `None`(`codex mcp add` 는 전역 `~/.codex/config.toml` 에만 쓴다).
    fn cli(self, scope: McpClientScope) -> Option<&'static str> {
        match (self, scope) {
            (Self::ClaudeCode, _) => Some("claude"),
            (Self::Codex, McpClientScope::Global) => Some("codex"),
            _ => None,
        }
    }

    /// 설치된 것 같은가 — 홈의 설정 폴더 · 파일, 또는 CLI 가 PATH 에 있다(판을 말하지 않아도).
    fn installed(self, env: &Env) -> bool {
        let home = &env.home;
        let cli = self.cli(McpClientScope::Global).is_some_and(|name| {
            pw_runtime::program::find_program(name, &env.process.path).is_some()
        });
        cli || match self {
            Self::ClaudeCode => home.join(".claude.json").exists() || home.join(".claude").is_dir(),
            Self::Codex => home.join(".codex").is_dir(),
            Self::Cursor => home.join(".cursor").is_dir(),
        }
    }
}

/// 클라이언트 설정의 `pitwall` 값(JSON 클라이언트 — Claude Code · Cursor 문서의 stdio 꼴). 필드 차례대로 쓰인다. 토큰 · env 는
/// 싣지 않는다(stdio 라 비밀이 없다).
#[derive(serde::Serialize)]
struct JsonEntry<'a> {
    r#type: &'static str,
    command: &'a str,
    args: &'a [String],
}

fn json_entry(cmd: &McpServerCommand) -> JsonEntry<'_> {
    JsonEntry {
        r#type: "stdio",
        command: &cmd.program,
        args: &cmd.args,
    }
}

/// 있는 항목이 등록할 명령과 같은가 — `command` · `args` 만 본다.
fn same(existing: &Value, cmd: &McpServerCommand) -> bool {
    existing.get("command").and_then(Value::as_str) == Some(cmd.program.as_str())
        && existing
            .get("args")
            .and_then(Value::as_array)
            .is_some_and(|a| {
                a.iter()
                    .map(Value::as_str)
                    .eq(cmd.args.iter().map(|s| Some(s.as_str())))
            })
}

/// 읽거나 쓰지 않는 까닭.
#[derive(Debug, Clone)]
enum Problem {
    Unreadable(String),
    /// 프로젝트 범위의 경로 조각이 링크다(그 조각). 전역의 끊긴 링크도.
    Linked(String),
}

/// 읽고 쓸 실제 자리.
struct Located {
    /// 설정상의 경로(`~/.claude.json`).
    configured: PathBuf,
    /// 실제로 읽고 쓸 경로. 전역은 링크를 푼 것, 프로젝트는 `configured` 그대로(링크면 거절).
    real: PathBuf,
}

/// 설정 파일의 실제 자리.
/// - **프로젝트**: 루트 아래의 조각(`.mcp.json`, `.cursor`, `.cursor/mcp.json` …) 가운데 하나라도 링크면 거절한다 — 저장소에 커밋된
///   링크가 사람의 홈이나 다른 폴더의 파일을 쓰게 하는 길을 막는다(사람은 「프로젝트 파일」 을 승인했다).
/// - **전역**: 사람이 둔 dotfiles 링크일 수 있으니 따르되, 링크를 푼 경로를 계획에 보이고 그 경로에 쓴다. 끊긴 링크는 거절.
fn locate(
    configured: PathBuf,
    scope: McpClientScope,
    root: Option<&Path>,
) -> Result<Located, Problem> {
    if scope == McpClientScope::Project {
        let root = root.expect("a project path has a root");
        let rel = configured.strip_prefix(root).expect("under the root");
        let mut cur = root.to_path_buf();
        for part in rel.components() {
            cur.push(part);
            if fs::symlink_metadata(&cur).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(Problem::Linked(cur.display().to_string()));
            }
        }
        return Ok(Located {
            real: configured.clone(),
            configured,
        });
    }
    let real = match fs::canonicalize(&configured) {
        Ok(real) => real,
        Err(_) if fs::symlink_metadata(&configured).is_ok() => {
            // 있는데 풀리지 않는다 — 끊긴 링크. 링크를 파일로 바꿔 끼우지 않는다.
            return Err(Problem::Linked(configured.display().to_string()));
        }
        Err(_) => match (configured.parent(), configured.file_name()) {
            (Some(dir), Some(name)) => {
                fs::canonicalize(dir).map_or_else(|_| configured.clone(), |d| d.join(name))
            }
            _ => configured.clone(),
        },
    };
    Ok(Located { configured, real })
}

/// 파일을 읽은 것.
struct Read {
    /// 실제로 읽은(쓸) 경로.
    path: PathBuf,
    /// 설정상의 경로가 링크라 `path` 와 다르면 그 경로.
    via: Option<PathBuf>,
    /// 없으면 `None`.
    text: Option<String>,
    /// 그 파일의 `pitwall` 항목 — 읽지 못했거나 링크면 까닭.
    existing: Result<Option<Value>, Problem>,
}

fn read(
    client: McpClientId,
    scope: McpClientScope,
    configured: PathBuf,
    root: Option<&Path>,
) -> Read {
    let located = match locate(configured.clone(), scope, root) {
        Ok(l) => l,
        Err(problem) => {
            return Read {
                path: configured,
                via: None,
                text: None,
                existing: Err(problem),
            };
        }
    };
    let via = (located.real != located.configured).then(|| located.configured.clone());
    let path = located.real;
    let text = match fs::read_to_string(&path) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => {
            return Read {
                path,
                via,
                text: None,
                existing: Err(Problem::Unreadable(e.to_string())),
            };
        }
    };
    let existing = match (&text, client.format()) {
        (None, _) => Ok(None),
        (Some(t), Format::Json) => JsonDoc::parse(t)
            .and_then(|d| d.server(SERVER_NAME))
            .map_err(|e| Problem::Unreadable(json_reason(e))),
        (Some(t), Format::Toml) => TomlDoc::parse(t)
            .map(|d| d.server(SERVER_NAME))
            .map_err(|e| Problem::Unreadable(e.0)),
    };
    Read {
        path,
        via,
        text,
        existing,
    }
}

fn json_reason(e: JsonEditError) -> String {
    match e {
        JsonEditError::Unreadable(why) => why,
        JsonEditError::NotAnObject(what) => format!("{what} is not a JSON object"),
    }
}

fn entry_of(read: &Read, cmd: Option<&McpServerCommand>) -> McpClientEntry {
    match &read.existing {
        Err(Problem::Unreadable(reason)) => McpClientEntry::Unreadable {
            reason: reason.clone(),
        },
        Err(Problem::Linked(link)) => McpClientEntry::Linked { link: link.clone() },
        Ok(None) => McpClientEntry::Absent,
        Ok(Some(v)) if cmd.is_some_and(|c| same(v, c)) => McpClientEntry::Same,
        Ok(Some(v)) => McpClientEntry::Different {
            existing: pretty(v),
        },
    }
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).expect("a value serializes")
}

/// 쓰는 길: 그 범위의 CLI 가 PATH 에 있고 판을 말하면 CLI.
fn writer(client: McpClientId, scope: McpClientScope, env: &Env) -> McpClientWriter {
    client
        .cli(scope)
        .map_or(McpClientWriter::File, |name| cli_writer(name, env))
}

fn cli_writer(name: &str, env: &Env) -> McpClientWriter {
    let Some(found) = pw_runtime::program::find_program(name, &env.process.path) else {
        return McpClientWriter::File;
    };
    match process::version(&found, &env.home, &env.process, env.timeouts.version) {
        Some(version) => McpClientWriter::Cli {
            program: found.display().to_string(),
            version,
        },
        None => McpClientWriter::File,
    }
}

/// CLI 마다 한 번, 함께 판을 묻는다 — 설정 창을 열 때 CLI 의 시한이 더해지지 않게.
fn cli_writers(env: &Env) -> Vec<(&'static str, McpClientWriter)> {
    const NAMES: [&str; 2] = ["claude", "codex"];
    std::thread::scope(|s| {
        let handles: Vec<_> = NAMES
            .iter()
            .map(|name| s.spawn(move || (*name, cli_writer(name, env))))
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("a version probe does not panic"))
            .collect()
    })
}

fn scopes(root: Option<&Path>) -> Vec<McpClientScope> {
    match root {
        Some(_) => vec![McpClientScope::Global, McpClientScope::Project],
        None => vec![McpClientScope::Global],
    }
}

/// 감지(`mcp.clients.detect`).
pub fn detect(env: &Env, root: Option<&Path>) -> McpClientsView {
    let command = env.command();
    let writers = cli_writers(env);
    let mut targets = Vec::new();
    for scope in scopes(root) {
        for client in McpClientId::ALL {
            let writer = client.cli(scope).map_or(McpClientWriter::File, |name| {
                writers
                    .iter()
                    .find(|(n, _)| *n == name)
                    .map(|(_, w)| w.clone())
                    .expect("every cli is probed")
            });
            if let Some(t) = target(env, root, client, scope, command.as_ref().ok(), writer) {
                targets.push(t);
            }
        }
    }
    McpClientsView {
        command_problem: command.as_ref().err().cloned(),
        command: command.ok(),
        targets,
    }
}

fn target(
    env: &Env,
    root: Option<&Path>,
    client: McpClientId,
    scope: McpClientScope,
    cmd: Option<&McpServerCommand>,
    writer: McpClientWriter,
) -> Option<McpClientTarget> {
    let path = client.config_path(scope, &env.home, root)?;
    let read = read(client, scope, path, root);
    Some(McpClientTarget {
        client,
        scope,
        installed: client.installed(env),
        config_path: read.path.display().to_string(),
        entry: entry_of(&read, cmd),
        writer,
    })
}

/// 계획과 그것을 실행할 것.
struct Planned {
    plan: McpClientPlan,
    work: Option<Work>,
}

enum Work {
    Cli(Vec<McpClientCommandLine>),
    File { path: PathBuf, after: String },
}

fn refused(message: impl Into<String>, reason: &str) -> RpcError {
    RpcError::new(code::INVALID_PARAMS, message.into()).with_data(json!({ "reason": reason }))
}

fn planned(env: &Env, root: Option<&Path>, p: &McpClientPlanParams) -> Result<Planned, RpcError> {
    if p.scope == McpClientScope::Project && root.is_none() {
        return Err(refused(
            "a project registration needs projectId",
            "noProject",
        ));
    }
    let Some(path) = p.client.config_path(p.scope, &env.home, root) else {
        return Err(refused(
            "this client has no project registration",
            "noProjectScope",
        ));
    };
    let cmd = match (p.action, env.command()) {
        (_, Ok(cmd)) => Some(cmd),
        (McpClientAction::Unregister, Err(_)) => None,
        (McpClientAction::Register, Err(why)) => {
            return Err(RpcError::new(
                code::NOT_FOUND,
                format!("cannot locate the pitwall command: {why}"),
            )
            .with_data(json!({ "reason": "noCommand" })));
        }
    };
    let read = read(p.client, p.scope, path, root);
    let existing = match &read.existing {
        Err(Problem::Unreadable(reason)) => {
            return Ok(Planned {
                plan: McpClientPlan::Unreadable {
                    reason: reason.clone(),
                },
                work: None,
            });
        }
        Err(Problem::Linked(link)) => {
            return Ok(Planned {
                plan: McpClientPlan::Linked { link: link.clone() },
                work: None,
            });
        }
        Ok(v) => v.clone(),
    };
    let unchanged = |reason| Planned {
        plan: McpClientPlan::Unchanged { reason },
        work: None,
    };
    match (p.action, &existing) {
        (McpClientAction::Register, Some(v)) if cmd.as_ref().is_some_and(|c| same(v, c)) => {
            return Ok(unchanged(McpClientUnchanged::AlreadyRegistered));
        }
        (McpClientAction::Register, Some(v)) if !p.replace => {
            return Ok(Planned {
                plan: McpClientPlan::Conflict {
                    existing: pretty(v),
                },
                work: None,
            });
        }
        (McpClientAction::Unregister, None) => {
            return Ok(unchanged(McpClientUnchanged::NotRegistered));
        }
        _ => {}
    }
    let committable = p.scope == McpClientScope::Project;
    let (change, work) = match writer(p.client, p.scope, env) {
        McpClientWriter::Cli { program, .. } => {
            let cwd = match p.scope {
                McpClientScope::Project => root.expect("checked above").to_path_buf(),
                McpClientScope::Global => env.home.clone(),
            };
            let commands = cli_commands(p, &program, &cwd, cmd.as_ref(), existing.is_some());
            (
                McpClientChange::Cli {
                    commands: commands.clone(),
                },
                Work::Cli(commands),
            )
        }
        McpClientWriter::File => {
            let before = read.text.as_deref().unwrap_or("");
            let after = edited(p, before, cmd.as_ref()).map_err(|reason| {
                // 읽을 때 걸렀으므로 여기 오지 않는다 — 와도 쓰지 않는다.
                RpcError::internal(format!("cannot edit {}: {reason}", read.path.display()))
            })?;
            let shown = read.path.display().to_string();
            (
                McpClientChange::File {
                    diff: crate::diff::unified(&shown, before, &after),
                    path: shown,
                    via: read.via.as_ref().map(|v| v.display().to_string()),
                    created: read.text.is_none(),
                },
                Work::File {
                    path: read.path.clone(),
                    after,
                },
            )
        }
    };
    let digest = digest(&change, read.text.as_deref(), p);
    Ok(Planned {
        plan: McpClientPlan::Ready {
            change,
            committable,
            backup: read
                .text
                .is_some()
                .then(|| env.backup_dir.display().to_string()),
            digest,
        },
        work: Some(work),
    })
}

fn cli_commands(
    p: &McpClientPlanParams,
    program: &str,
    cwd: &Path,
    cmd: Option<&McpServerCommand>,
    exists: bool,
) -> Vec<McpClientCommandLine> {
    let argv = |args: &[&str]| -> Vec<String> {
        std::iter::once(program.to_owned())
            .chain(args.iter().map(|s| (*s).to_owned()))
            .collect()
    };
    let claude_scope = match p.scope {
        McpClientScope::Global => "user",
        McpClientScope::Project => "project",
    };
    let remove = match p.client {
        McpClientId::ClaudeCode => argv(&["mcp", "remove", "--scope", claude_scope, SERVER_NAME]),
        _ => argv(&["mcp", "remove", SERVER_NAME]),
    };
    let mut lines = Vec::new();
    if exists {
        // 바꾸기 · 해제 — `mcp add` 는 같은 이름이 있으면 실패하거나 덮으므로 먼저 지운다.
        lines.push(remove);
    }
    if p.action == McpClientAction::Register {
        let cmd = cmd.expect("a register plan has the command");
        let mut add = match p.client {
            McpClientId::ClaudeCode => argv(&[
                "mcp",
                "add",
                "--transport",
                "stdio",
                "--scope",
                claude_scope,
                SERVER_NAME,
                "--",
            ]),
            _ => argv(&["mcp", "add", SERVER_NAME, "--"]),
        };
        add.push(cmd.program.clone());
        add.extend(cmd.args.iter().cloned());
        lines.push(add);
    }
    let cwd = cwd.display().to_string();
    lines
        .into_iter()
        .map(|argv| McpClientCommandLine {
            argv,
            cwd: cwd.clone(),
        })
        .collect()
}

/// 파일을 고친 새 원문.
fn edited(
    p: &McpClientPlanParams,
    before: &str,
    cmd: Option<&McpServerCommand>,
) -> Result<String, String> {
    match (p.client.format(), p.action) {
        (Format::Json, McpClientAction::Register) => JsonDoc::parse(before)
            .and_then(|d| d.set_server(SERVER_NAME, &json_entry(cmd.expect("register"))))
            .map_err(json_reason),
        (Format::Json, McpClientAction::Unregister) => {
            // 같은 키가 둘 이상이면 모두 지운다 — 마지막 것만 지우면 앞의 것이 다시 살아난다.
            let mut text = JsonDoc::parse(before)
                .and_then(|d| d.remove_server(SERVER_NAME))
                .map_err(json_reason)?
                .ok_or_else(|| "no pitwall entry".to_owned())?;
            while let Some(next) = JsonDoc::parse(&text)
                .and_then(|d| d.remove_server(SERVER_NAME))
                .map_err(json_reason)?
            {
                text = next;
            }
            Ok(text)
        }
        (Format::Toml, McpClientAction::Register) => {
            let cmd = cmd.expect("register");
            TomlDoc::parse(before)
                .map(|d| d.set_server(SERVER_NAME, &cmd.program, &cmd.args))
                .map_err(|e| e.0)
        }
        (Format::Toml, McpClientAction::Unregister) => TomlDoc::parse(before)
            .map_err(|e| e.0)?
            .remove_server(SERVER_NAME)
            .ok_or_else(|| "no pitwall entry".to_owned()),
    }
}

/// 사람이 본 계획의 해시(FNV-1a 64) — 바뀔 내용, 그때의 원문, 요청. 같은 프로세스 안의 비교라 암호 해시가 필요 없다.
fn digest(change: &McpClientChange, before: Option<&str>, p: &McpClientPlanParams) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for b in bytes {
            h ^= u64::from(*b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        // 조각 사이의 경계.
        h ^= 0xff;
        h = h.wrapping_mul(0x0100_0000_01b3);
    };
    feed(&serde_json::to_vec(change).expect("a change serializes"));
    feed(&serde_json::to_vec(p).expect("params serialize"));
    match before {
        Some(text) => feed(text.as_bytes()),
        None => feed(b"\0absent"),
    }
    format!("{h:016x}")
}

/// 계획(`mcp.clients.plan`). 아무것도 쓰지 않는다.
pub fn plan(
    env: &Env,
    root: Option<&Path>,
    p: &McpClientPlanParams,
) -> Result<McpClientPlan, RpcError> {
    planned(env, root, p).map(|planned| planned.plan)
}

/// 승인한 계획대로 쓴다(`mcp.clients.apply`). 다시 세운 계획의 해시가 `digest` 와 다르면 쓰지 않는다.
pub fn apply(
    env: &Env,
    root: Option<&Path>,
    params: &McpClientApplyParams,
) -> Result<McpClientTarget, RpcError> {
    let p = params.plan_params();
    let planned = planned(env, root, &p)?;
    let (McpClientPlan::Ready { digest, .. }, Some(work)) = (&planned.plan, planned.work) else {
        return Err(stale());
    };
    if *digest != params.digest {
        return Err(stale());
    }
    let path = p
        .client
        .config_path(p.scope, &env.home, root)
        .expect("planned above");
    // 계획이 `ready` 면 자리가 풀렸다(링크 거절은 계획에서 끝났다).
    let real =
        locate(path, p.scope, root).map_or_else(|_| unreachable!("planned above"), |l| l.real);
    backup(env, &p, &real)?;
    match work {
        Work::Cli(commands) => {
            for line in &commands {
                run_cli(line, env)?;
            }
        }
        Work::File { path, after } => write(&path, &after)?,
    }
    let cmd = env.command().ok();
    let writer = writer(p.client, p.scope, env);
    Ok(target(env, root, p.client, p.scope, cmd.as_ref(), writer).expect("the scope has a file"))
}

fn stale() -> RpcError {
    RpcError::new(
        code::CONFLICT,
        "the client settings changed since the change was shown: look at the new change and approve again",
    )
    .with_data(json!({ "reason": "stale" }))
}

fn run_cli(line: &McpClientCommandLine, env: &Env) -> Result<(), RpcError> {
    tracing::info!(argv = ?line.argv, cwd = %line.cwd, "registering pitwall through the client cli");
    let out = process::run(
        &line.argv,
        Path::new(&line.cwd),
        &env.process,
        env.timeouts.run,
    )
    .map_err(|e| cli_failed(&e))?;
    if out.success {
        return Ok(());
    }
    let detail = [out.stderr.trim(), out.stdout.trim()]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .to_owned();
    Err(cli_failed(&format!(
        "{} exited with {}: {detail}",
        line.argv.join(" "),
        out.code
            .map_or_else(|| "a signal".to_owned(), |c| c.to_string())
    )))
}

fn cli_failed(detail: &str) -> RpcError {
    RpcError::new(code::INTERNAL_ERROR, detail.to_owned())
        .with_data(json!({ "reason": "cliFailed" }))
}

/// 클라이언트 · 범위 · 파일 이름마다 남기는 백업 수(이 기기의 `$STATE` — 기기마다). 넘으면 오래된 것부터 지운다.
pub const BACKUP_KEEP: usize = 10;

/// 원본을 `$STATE/backup/<시각>-<번호>-<클라이언트>-<범위>-<파일 이름>` 에 둔다. 원본이 없으면 하지 않는다.
///
/// 원본에는 다른 MCP 서버의 토큰(`env`)이 들 수 있다. 그래서 폴더는 0700, 파일은 0600 으로 만들고 원본이 더 좁으면 원본 권한을
/// 따른다(unix). Windows 는 권한을 따로 주지 않는다 — `$STATE` 는 사용자 프로필(`%LOCALAPPDATA%`) 아래라 그 사용자의 ACL 을
/// 물려받는다.
fn backup(env: &Env, p: &McpClientPlanParams, path: &Path) -> Result<Option<PathBuf>, RpcError> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let Ok(bytes) = fs::read(path) else {
        return Ok(None);
    };
    let failed = |what: &Path, e: std::io::Error| {
        RpcError::internal(format!("cannot back up to {}: {e}", what.display()))
    };
    fs::create_dir_all(&env.backup_dir).map_err(|e| failed(&env.backup_dir, e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&env.backup_dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| failed(&env.backup_dir, e))?;
    }
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let suffix = backup_suffix(p, path);
    let file = env.backup_dir.join(format!(
        "{millis}-{}{suffix}",
        COUNTER.fetch_add(1, Ordering::Relaxed),
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let original = fs::metadata(path).map_or(0o600, |m| m.permissions().mode());
        options.mode(original & 0o600);
    }
    {
        use std::io::Write;
        let mut out = options.open(&file).map_err(|e| failed(&file, e))?;
        out.write_all(&bytes).map_err(|e| failed(&file, e))?;
    }
    tracing::info!(original = %path.display(), backup = %file.display(), "backed up a client setting");
    prune_backups(&env.backup_dir, &suffix);
    Ok(Some(file))
}

/// `-<클라이언트>-<범위>-<파일 이름>`.
fn backup_suffix(p: &McpClientPlanParams, path: &Path) -> String {
    let client = serde_json::to_value(p.client).expect("an id serializes");
    let scope = serde_json::to_value(p.scope).expect("a scope serializes");
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    format!(
        "-{}-{}-{name}",
        client.as_str().unwrap_or_default(),
        scope.as_str().unwrap_or_default()
    )
}

/// 같은 꼬리(`suffix`)의 백업을 새것 [`BACKUP_KEEP`] 개만 남긴다. 실패는 기록만 한다(등록은 이미 끝났다).
fn prune_backups(dir: &Path, suffix: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut ours: Vec<((u128, u64), PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let head = name.strip_suffix(suffix)?;
            let (millis, n) = head.split_once('-')?;
            Some(((millis.parse().ok()?, n.parse().ok()?), e.path()))
        })
        .collect();
    ours.sort_by_key(|(key, _)| std::cmp::Reverse(*key));
    for (_, old) in ours.into_iter().skip(BACKUP_KEEP) {
        if let Err(e) = fs::remove_file(&old) {
            tracing::warn!(backup = %old.display(), %e, "cannot remove an old backup");
        }
    }
}

/// 원자적으로 쓴다. 있는 파일은 `write_atomic`(권한 보존), 없는 파일은 폴더를 만들고 고유한 임시 파일(`create_new` — 미리 심은
/// 링크를 따르지 않는다) → rename. `path` 는 [`locate`] 가 푼 실제 경로다.
fn write(path: &Path, text: &str) -> Result<(), RpcError> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let failed =
        |e: std::io::Error| RpcError::internal(format!("cannot write {}: {e}", path.display()));
    if path.exists() {
        return pw_core::config::migrate::write_atomic(path, text).map_err(failed);
    }
    let dir = path
        .parent()
        .ok_or_else(|| failed(ErrorKind::NotFound.into()))?;
    fs::create_dir_all(dir).map_err(failed)?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    let tmp = dir.join(format!(
        ".{name}.{}.{}.{nanos}.pitwall-tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    {
        use std::io::Write;
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(failed)?;
        out.write_all(text.as_bytes()).map_err(failed)?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        failed(e)
    })
}
