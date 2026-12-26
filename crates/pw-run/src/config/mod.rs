//! 실행 구성(17-m6-plan M6-01 — 메인 판정 M6-P4): `.pitwall/run/<id>.toml` 의 타입 · 검증 · JSON Schema · 정규형, 파일 읽기
//! ([`read`]), 쓰기([`write`]), `run.config.*` RPC([`methods`]), 종류마다의 argv([`argv`]).
//!
//! 파일(첫 줄 `schema = 1`, `<id>` 는 파일 이름):
//!
//! ```toml
//! schema = 1
//! name = "Dev Server"
//! type = "gradle"               # 종류 — 아래 갈래
//! tasks = ["bootRun"]
//! cwd = "backend"               # 프로젝트 루트 기준. 루트 밖(`..` · 링크로 밖)이면 쓸 수 없다
//! env = { SPRING_PROFILES_ACTIVE = "local" }
//! env_file = [".env.local"]     # 목록, 프로젝트 루트 안만
//! [profiles.prod-like]          # 실행 선택기에서 고르는 덮어쓰기 — `env` 는 키별로 얹고 `args` 는 통째로 바꾼다(M6-03)
//! env = { SPRING_PROFILES_ACTIVE = "prod" }
//! [debug]                       # 디버그 세션(M6-17)이 읽는다 — `adapter` · `mode` 밖의 키는 어댑터 틀의 자리
//! mode = "attach"
//! port = 5005
//! [ready]                       # 있으면 서버다 — 사슬이 끝이 아니라 준비를 기다린다([`ready`])
//! port = 8080
//! ```
//!
//! - **종류**([`RunKindConfig`]): `shell` 만 글(`command` — 로그인 셸의 `-c`)이고, 그 밖은 필드에서 argv 를 만든다 — 필드를 셸
//!   글로 이어 붙이지 않는다([`argv`]). 종류를 더하는 행(M6-09 `sql` · M6-21 `compound`)은 갈래 하나와 [`argv::argv`] ·
//!   [`validate`] 의 갈래를 더한다. `sql`(M6-09)은 프로세스가 아니다 — argv 가 없고(`argv` 가 거절한다) `pw_db::run_sql` 이
//!   DB 실행 경로로 돌린다.
//! - **키 이름**: 파일은 snake_case(`env_file`), RPC 는 camelCase(`envFile`) — 둘이 다른 키는 [`FILE_KEYS`] 표 하나로 옮긴다.
//! - **모르는 키**는 읽을 때 무시하고(새 버전 Pitwall 이 더한 키), 쓸 때 그대로 둔다([`write`]). 모르는 `type` · 형식 오류 ·
//!   검증 실패는 버리지 않고 「쓸 수 없음(까닭)」 이다([`read`]).
//! - **정규형**([`RunConfig::canonical`]): 파싱한 값의 JSON(키 정렬 · 공백 없음) — 주석 · 공백 · 키 순서 · 레이어 나눔과 무관하다.
//!   「사람이 본 구성」 해시(M6-11)의 「구성 전체를 파싱한 값」 이 이것이다.

pub mod argv;
pub mod graph;
pub mod methods;
pub mod read;
pub mod ready;
pub mod root;
pub mod shown;
pub mod tool;
pub mod write;

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use read::{LoadedRunConfig, RunConfigPlace, RunConfigSet, UnusableRunConfig, read};
pub use ready::{ReadyConfig, ReadyWhen};
pub use write::{RunConfigEdit, RunConfigLocation, apply, plan, plan_file, write};

/// 실행 구성 파일의 스키마 버전.
pub const SCHEMA: u32 = 1;
/// 설정 폴더(`.pitwall/` · 개인 전용 폴더) 안의 실행 구성 폴더.
pub const DIR: &str = "run";

/// 파일 키(snake_case)와 RPC 키(camelCase)가 다른 최상위 키: (파일, RPC). 한 낱말 키는 같으므로 여기에 없다. 여러 낱말 키를
/// 더하면 여기에 더한다 — 시험 `multi_word_keys_are_mapped` 가 스키마의 camelCase 키를 이 표와 맞춰 본다.
pub const FILE_KEYS: &[(&str, &str)] = &[("env_file", "envFile")];

/// One run configuration: the common fields plus the kind (`type`, [`RunKindConfig`]). Doc comments of the configuration types are
/// English — they become the JSON Schema descriptions an agent reads (M6-13, decision M5-D39).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunConfig {
    /// Display name (run selector, console tab).
    pub name: String,
    #[serde(flatten)]
    pub kind: RunKindConfig,
    /// Working directory, relative to the project root (inside the active worktree). Defaults to the project root. A path that
    /// resolves outside the root (`..`, a symbolic link) makes the configuration unusable.
    #[serde(default)]
    pub cwd: Option<String>,
    /// Environment variables (name to value), applied over the runtime environment and `envFile`.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// `.env` files relative to the project root, applied in order. A file outside the root makes the configuration unusable.
    #[serde(default)]
    pub env_file: Vec<String>,
    /// Named overrides picked in the run selector.
    #[serde(default)]
    pub profiles: BTreeMap<String, RunProfile>,
    /// How to debug this configuration. Without it the configuration cannot be debugged.
    #[serde(default)]
    pub debug: Option<DebugConfig>,
    /// Configuration ids that run first, in this order, each to its end: this configuration starts only after every one of
    /// them exited with code 0 (an `sql` configuration fits here — seed or migrate, then the server), or became ready when it
    /// has `ready`. A failure stops there and nothing after it starts. A reference that does not exist or that loops back
    /// makes the configuration unusable.
    #[serde(default)]
    pub before: Vec<String>,
    /// Marks a server and says when it is ready.
    #[serde(default)]
    pub ready: Option<ReadyConfig>,
}

/// The kind of configuration (`type`) and its fields. Every kind except `shell` builds its command line from these fields, one
/// field value per argument — nothing is joined into a shell string.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum RunKindConfig {
    /// A shell command line, passed verbatim to the login shell's `-c` (pipes and expansions are the shell's).
    Shell { command: String },
    /// A program with its arguments, started as written — no shell, so no pipes or expansions. For any tool without a kind of
    /// its own (`uv run pytest`).
    Command {
        /// A program name looked up in the runtime environment's PATH, or a path (with `/`) relative to `cwd`.
        program: String,
        #[serde(default)]
        args: Vec<String>,
    },
    /// A `package.json` script. The package manager (npm, pnpm, yarn, bun) follows the lockfile.
    Npm {
        script: String,
        /// Arguments passed to the script.
        #[serde(default)]
        args: Vec<String>,
    },
    /// Gradle tasks. Uses the `gradlew` wrapper when there is one.
    Gradle { tasks: Vec<String> },
    /// Maven goals. Uses the `mvnw` wrapper when there is one.
    Maven { tasks: Vec<String> },
    /// `cargo <command> <args…>`.
    Cargo {
        command: String,
        #[serde(default)]
        args: Vec<String>,
    },
    /// `go <command> [package] <args…>`.
    Go {
        command: String,
        #[serde(default)]
        package: Option<String>,
        #[serde(default)]
        args: Vec<String>,
    },
    /// `python -m <module>` or `python <script>`; exactly one of the two.
    Python {
        #[serde(default)]
        module: Option<String>,
        #[serde(default)]
        script: Option<String>,
        #[serde(default)]
        args: Vec<String>,
    },
    /// `docker compose [-f <file>] up [services…]`, `file` passed as its path inside the project root. Stopping sends SIGINT
    /// first so compose stops the containers.
    DockerCompose {
        #[serde(default)]
        services: Vec<String>,
        /// Compose file relative to the project root. Without it compose finds its own.
        #[serde(default)]
        file: Option<String>,
    },
    /// `mise run <task>`.
    MiseTask { task: String },
    /// SQL files run on a database connection. No process is started: Pitwall runs the statements itself, through the same
    /// path as the SQL console and `db_execute`, and classifies the files every time it runs them — a file that gains a
    /// write asks again, whatever the configuration says.
    Sql {
        /// Connection id (`.pitwall/db/<id>.toml`).
        connection: String,
        /// SQL files relative to the project root, run in this order (at most 64, together at most 5 MiB). A file outside the
        /// root makes the configuration unusable.
        files: Vec<String>,
        /// How the files are grouped into transactions. A failing statement always stops the run.
        #[serde(default)]
        transaction: SqlTransaction,
    },
    /// A command sent once to a saved server over SSH. The server's `sh` reads the script whatever the login shell is.
    /// `cwd`, `[debug]` and `[ready]` do not apply, and it cannot be a step of a chain. The server's production mark and what
    /// agents may do there are only in the person's own settings, never here.
    Ssh {
        /// Name of a saved server (`[[remote_hosts]]` in the person's settings).
        host: String,
        /// POSIX `sh` script. Refer to `args` as `"$1"`, `"$2"`; do not paste values into the script.
        script: String,
        /// Passed as they are, with no expansion on either side.
        #[serde(default)]
        args: Vec<String>,
        /// Time limit, a whole number with a unit: `30s`, `5m`, `1h`. From `1s` to `1h`; `60s` when left out. Time spent
        /// asking the person for a password does not count.
        #[serde(default)]
        timeout: Option<String>,
    },
    /// Other configurations run together as one: `sequence` starts each one after the one before it exited with code 0 (a
    /// failure stops there), `parallel` starts them all at once. No process of its own — `cwd`, `env`, `envFile`, profiles
    /// and `[debug]` do not apply.
    Compound {
        /// Configuration ids, in order.
        configs: Vec<String>,
        #[serde(default)]
        mode: CompoundMode,
    },
}

/// How a `compound` configuration starts its configurations.
#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum CompoundMode {
    /// One after another: each starts after the one before it exited with code 0.
    #[default]
    Sequence,
    /// All at once.
    Parallel,
}

impl CompoundMode {
    /// 파일의 값(`sequence` · `parallel`).
    pub fn name(self) -> &'static str {
        match self {
            CompoundMode::Sequence => "sequence",
            CompoundMode::Parallel => "parallel",
        }
    }
}

/// `sql` 구성의 파일 수 상한(17-m6-plan M6-09 ①). 합계 크기 상한(5 MiB — `db_query` · `db_execute` 의 `file` 하나와 같다)은 실행할
/// 때 읽으며 본다(`pw_db::run_sql::MAX_TOTAL_BYTES`).
pub const SQL_MAX_FILES: usize = 64;

/// How an `sql` configuration's files are grouped into transactions.
#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum SqlTransaction {
    /// Every file in one transaction: if any statement fails, nothing of the run is kept.
    #[default]
    All,
    /// One transaction per file: a failure rolls back that file only — the files before it stay committed.
    PerFile,
    /// No transaction: every statement commits on its own, so the statements before a failure stay. For statements that
    /// cannot run inside a transaction (PostgreSQL `CREATE INDEX CONCURRENTLY`, `VACUUM`).
    None,
}

impl SqlTransaction {
    /// 파일의 값(`all` · `per_file` · `none`).
    pub fn name(self) -> &'static str {
        match self {
            SqlTransaction::All => "all",
            SqlTransaction::PerFile => "per_file",
            SqlTransaction::None => "none",
        }
    }
}

impl RunKindConfig {
    /// 파일의 `type` 값.
    pub fn type_name(&self) -> &'static str {
        match self {
            RunKindConfig::Shell { .. } => "shell",
            RunKindConfig::Command { .. } => "command",
            RunKindConfig::Npm { .. } => "npm",
            RunKindConfig::Gradle { .. } => "gradle",
            RunKindConfig::Maven { .. } => "maven",
            RunKindConfig::Cargo { .. } => "cargo",
            RunKindConfig::Go { .. } => "go",
            RunKindConfig::Python { .. } => "python",
            RunKindConfig::DockerCompose { .. } => "docker-compose",
            RunKindConfig::MiseTask { .. } => "mise-task",
            RunKindConfig::Sql { .. } => "sql",
            RunKindConfig::Ssh { .. } => "ssh",
            RunKindConfig::Compound { .. } => "compound",
        }
    }

    /// 프로필의 `args` 가 바꾸는 인자 자리가 있는 종류인가.
    pub fn takes_args(&self) -> bool {
        matches!(
            self,
            RunKindConfig::Command { .. }
                | RunKindConfig::Npm { .. }
                | RunKindConfig::Cargo { .. }
                | RunKindConfig::Go { .. }
                | RunKindConfig::Python { .. }
                | RunKindConfig::Ssh { .. }
        )
    }
}

/// `ssh` 명령의 시간 제한(24-ssh-commands-plan.md 「명령을 보내는 법」).
pub const SSH_TIMEOUT: Duration = Duration::from_secs(60);
const SSH_TIMEOUT_MIN: Duration = Duration::from_secs(1);
pub const SSH_TIMEOUT_MAX: Duration = Duration::from_secs(60 * 60);

/// `timeout` 글을 푼다. 없으면 [`SSH_TIMEOUT`].
pub fn ssh_timeout(text: Option<&str>) -> Result<Duration, String> {
    match text {
        None => Ok(SSH_TIMEOUT),
        Some(text) => ready::duration(text)
            .filter(|d| (SSH_TIMEOUT_MIN..=SSH_TIMEOUT_MAX).contains(d))
            .ok_or_else(|| {
                "timeout must be a whole number with a unit (`ms`, `s`, `m`, `h`) from `1s` to `1h`"
                    .to_owned()
            }),
    }
}

/// A profile (`[profiles.<name>]`): overrides applied over the configuration when it is picked.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunProfile {
    /// Applied key by key over the configuration's `env`.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// Replaces the kind's `args` as a whole. Only for kinds with `args` (command, npm, cargo, go, python, ssh).
    #[serde(default)]
    pub args: Option<Vec<String>>,
}

/// `[debug]`. Keys other than `adapter` and `mode` (`program`, `port`, `pid` …) fill the debug adapter's launch or attach
/// template and are kept as written.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DebugConfig {
    /// Debug adapter id. Without it the adapter is chosen by language.
    #[serde(default)]
    pub adapter: Option<String>,
    #[serde(default)]
    pub mode: DebugMode,
    /// The adapter template's other keys, as written in the file.
    #[serde(flatten)]
    #[specta(type = BTreeMap<String, pw_rpc::JsonValue>)]
    pub settings: BTreeMap<String, Value>,
}

/// `launch` starts the program under the debugger; `attach` only connects to a program that is already running.
#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum DebugMode {
    #[default]
    Launch,
    Attach,
}

impl DebugConfig {
    /// `[debug] connect = { port = 5678, host = "127.0.0.1" }` — 디버그 대상이 이미 띄운 어댑터(debugpy `--listen`)의 주소
    /// (17-m6-plan.md M6-19b). 없으면 `None`. attach 구성에서만, 주소는 loopback 만(`host` 생략 · `127.0.0.1` · `::1` · `localhost`
    /// — `localhost` 는 이름을 풀지 않고 `127.0.0.1` 로 본다), `listen` · `pid` 와 함께 쓰지 않는다. 그 어댑터 정의가 허락하는지(`attach_connect`)는 디버그 시작이 본다.
    pub fn connect(&self) -> Result<Option<std::net::SocketAddr>, String> {
        use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
        let Some(value) = self.settings.get("connect") else {
            return Ok(None);
        };
        if self.mode != DebugMode::Attach {
            return Err("debug.connect is only for `mode = \"attach\"`".to_owned());
        }
        // 대상이 띄운 어댑터에 붙는 길은 어댑터를 듣게 하거나 주입하는 다른 attach 꼴과 함께 쓰지 않는다 — 그 값이 상대에게 그대로 간다.
        if let Some(key) = ["listen", "pid"]
            .into_iter()
            .find(|k| self.settings.contains_key(*k))
        {
            return Err(format!(
                "debug.connect cannot be used with debug.{key} — connect attaches to an adapter the program already started"
            ));
        }
        let Value::Object(table) = value else {
            return Err("debug.connect must be a table like { port = 5678 }".to_owned());
        };
        if let Some(key) = table
            .keys()
            .find(|k| !matches!(k.as_str(), "port" | "host"))
        {
            return Err(format!(
                "debug.connect has an unknown key `{key}` (only `port` and `host`)"
            ));
        }
        let port = table
            .get("port")
            .and_then(Value::as_u64)
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p != 0)
            .ok_or("debug.connect.port must be a port number from 1 to 65535")?;
        let ip = match table.get("host") {
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
            Some(Value::String(host)) => match host.as_str() {
                "127.0.0.1" | "localhost" => IpAddr::V4(Ipv4Addr::LOCALHOST),
                "::1" | "[::1]" => IpAddr::V6(Ipv6Addr::LOCALHOST),
                other => {
                    return Err(format!(
                        "debug.connect.host `{other}` is not allowed — a debug adapter is only reached on 127.0.0.1, ::1 or localhost"
                    ));
                }
            },
            Some(_) => return Err("debug.connect.host must be a string".to_owned()),
        };
        Ok(Some(SocketAddr::new(ip, port)))
    }
}

impl RunConfig {
    /// 정규형: 파싱한 값을 RPC 의 키 이름(camelCase)으로 JSON 으로 쓴 것 — 객체 키는 모든 깊이에서 사전순, 공백 없음, 빈 값도
    /// 적는다(없는 `cwd` 는 `null`, 빈 `env` 는 `{}`). 예외는 뒤에 더한 필드다([`Self::drop_unset`] — 없는 것과 같은 글이라 그 전에
    /// 기록한 해시가 그대로 맞는다). 같은 구성(주석 · 공백 · 키 순서 · `env` 를 인라인 표로 쓰든 `[env]` 로
    /// 쓰든, 어느 레이어에 적었든)이면 같은 글이다. 「사람이 본 구성」 해시(M6-11)의 「구성 전체를 파싱한 값」 이다.
    pub fn canonical(&self) -> String {
        let mut value = serde_json::to_value(self).expect("a run config serializes to JSON");
        if let Value::Object(map) = &mut value {
            self.drop_unset(map);
        }
        let mut out = String::new();
        write_sorted(&value, &mut out);
        out
    }
}

impl RunConfig {
    /// 처음 스키마 뒤에 더한 필드가 비었으면 `map`(이 구성의 JSON)에서 뺀다 — 그 필드가 생기기 전에 기록한 「사람이 본 구성」 해시가
    /// 그대로 맞고, 파일에도 빈 칸을 적지 않는다. 필드를 더하면 여기에 더한다(빠뜨리면 모든 구성을 한 번씩 다시 묻는다 — 시험
    /// `the_canonical_form_of_an_old_config_did_not_change`).
    pub(crate) fn drop_unset(&self, map: &mut serde_json::Map<String, Value>) {
        if self.before.is_empty() {
            map.remove("before");
        }
        if self.ready.is_none() {
            map.remove("ready");
        }
        if matches!(&self.kind, RunKindConfig::Npm { args, .. } if args.is_empty()) {
            map.remove("args");
        }
    }
}

fn write_sorted(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            out.push('{');
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for (i, key) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(key.clone()).to_string());
                out.push(':');
                write_sorted(&map[key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_sorted(item, out);
            }
            out.push(']');
        }
        scalar => out.push_str(&scalar.to_string()),
    }
}

/// RPC 의 구성 타입이 받는 JSON Schema(`schemars`). 폼(M6-07 — 생성물 `schema.json` 의 `run.config.save` 입력에도 같은 것이
/// 들어 있다)과 MCP 입력 검증(M6-13)이 같은 것을 쓴다.
pub fn json_schema() -> schemars::Schema {
    schemars::schema_for!(RunConfig)
}

/// 구성 id(= 파일 이름): 영문자 · 숫자 · `-` · `_`, 1~64 글자. `.` 을 받지 않는다 — `a.local` 은 `a` 의 개인 파일과 겹친다.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 환경 변수 이름: `[A-Za-z_][A-Za-z0-9_]*`, 256 바이트까지.
pub fn valid_env_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    name.len() <= 256
        && bytes
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// 구성이 쓸 수 있는 꼴인가 — 저장(`run.config.save`)은 이것을 지나야 하고, 읽은 파일이 지나지 못하면 「쓸 수 없음」 이다.
/// `root` 는 프로젝트 루트(활성 워크트리 안)다 — `cwd` · `envFile` · compose `file` 이 그 안으로 풀리는지 디스크에서 본다
/// ([`root::inside`]).
pub fn validate(config: &RunConfig, root: &std::path::Path) -> Result<(), String> {
    text("name", &config.name)?;
    if config.name.chars().any(char::is_control) {
        return Err("name must not contain control characters".to_owned());
    }
    validate_kind(&config.kind, root)?;
    if let Some(cwd) = &config.cwd {
        root::inside(root, cwd).map_err(|why| format!("cwd {why}"))?;
    }
    validate_env("env", &config.env)?;
    for file in &config.env_file {
        root::inside(root, file).map_err(|why| format!("env_file {why}"))?;
    }
    for (name, profile) in &config.profiles {
        if name.is_empty() || name.chars().any(|c| c.is_control() || c == '.') {
            return Err(format!(
                "profile name {name:?} must be non-empty without dots or control characters"
            ));
        }
        validate_env(&format!("profiles.{name}.env"), &profile.env)?;
        if let Some(args) = &profile.args {
            if !config.kind.takes_args() {
                return Err(format!(
                    "profiles.{name}.args: type `{}` takes no args",
                    config.kind.type_name()
                ));
            }
            argv_items(&format!("profiles.{name}.args"), args)?;
        }
    }
    if let Some(debug) = &config.debug {
        if let Some(adapter) = &debug.adapter {
            text("debug.adapter", adapter)?;
        }
        debug.connect()?;
    }
    if let Some(ready) = &config.ready {
        if matches!(
            config.kind,
            RunKindConfig::Sql { .. } | RunKindConfig::Compound { .. }
        ) {
            return Err(format!(
                "`ready` does not apply to type `{}`: it runs no process of its own",
                config.kind.type_name()
            ));
        }
        ready.parse()?;
    }
    references("before", &config.before)?;
    if matches!(config.kind, RunKindConfig::Ssh { .. }) {
        let unused = [
            ("cwd", config.cwd.is_some()),
            ("debug", config.debug.is_some()),
            ("ready", config.ready.is_some()),
            ("before", !config.before.is_empty()),
        ];
        if let Some((key, _)) = unused.iter().find(|(_, set)| *set) {
            return Err(format!(
                "`{key}` does not apply to type `ssh`: the command runs once on the server"
            ));
        }
    }
    if matches!(config.kind, RunKindConfig::Compound { .. }) {
        let unused = [
            ("cwd", config.cwd.is_some()),
            ("env", !config.env.is_empty()),
            ("env_file", !config.env_file.is_empty()),
            ("profiles", !config.profiles.is_empty()),
            ("debug", config.debug.is_some()),
        ];
        if let Some((key, _)) = unused.iter().find(|(_, set)| *set) {
            return Err(format!(
                "a compound config runs no process of its own, so `{key}` does not apply — set it on the configurations it runs"
            ));
        }
    }
    Ok(())
}

/// 다른 구성을 가리키는 id 목록(`before` · 복합 구성의 `configs`) — 꼴만 본다. 있는지 · 순환은 [`graph`] 가 구성 전체로 본다.
fn references(what: &str, ids: &[String]) -> Result<(), String> {
    for (i, id) in ids.iter().enumerate() {
        if !valid_id(id) {
            return Err(format!(
                "{what}[{i}] must be a run configuration id (1-64 letters, digits, `-` or `_`)"
            ));
        }
    }
    Ok(())
}

fn validate_kind(kind: &RunKindConfig, root: &std::path::Path) -> Result<(), String> {
    match kind {
        RunKindConfig::Shell { command } => {
            text("command", command)?;
            no_nul("command", command)
        }
        RunKindConfig::Command { program, args } => {
            arg("program", program)?;
            argv_items("args", args)
        }
        RunKindConfig::Npm { script, args } => {
            arg("script", script)?;
            argv_items("args", args)
        }
        RunKindConfig::Gradle { tasks } | RunKindConfig::Maven { tasks } => {
            if tasks.is_empty() {
                return Err("tasks is empty".to_owned());
            }
            argv_items("tasks", tasks)
        }
        RunKindConfig::Cargo { command, args } => {
            arg("command", command)?;
            argv_items("args", args)
        }
        RunKindConfig::Go {
            command,
            package,
            args,
        } => {
            arg("command", command)?;
            if let Some(package) = package {
                arg("package", package)?;
            }
            argv_items("args", args)
        }
        RunKindConfig::Python {
            module,
            script,
            args,
        } => {
            match (module, script) {
                (Some(m), None) => arg("module", m)?,
                (None, Some(s)) => arg("script", s)?,
                _ => {
                    return Err(
                        "a python config needs exactly one of `module` and `script`".to_owned()
                    );
                }
            }
            argv_items("args", args)
        }
        RunKindConfig::DockerCompose { services, file } => {
            for (i, service) in services.iter().enumerate() {
                arg(&format!("services[{i}]"), service)?;
            }
            if let Some(file) = file {
                root::inside(root, file).map_err(|why| format!("file {why}"))?;
            }
            Ok(())
        }
        RunKindConfig::MiseTask { task } => arg("task", task),
        RunKindConfig::Sql {
            connection, files, ..
        } => {
            text("connection", connection)?;
            no_nul("connection", connection)?;
            if files.is_empty() {
                return Err("files is empty".to_owned());
            }
            if files.len() > SQL_MAX_FILES {
                return Err(format!("files has more than {SQL_MAX_FILES} entries"));
            }
            for (i, file) in files.iter().enumerate() {
                root::inside(root, file).map_err(|why| format!("files[{i}] {why}"))?;
            }
            Ok(())
        }
        RunKindConfig::Ssh {
            host,
            script,
            args,
            timeout,
        } => {
            arg("host", host)?;
            if host.chars().any(char::is_control) {
                return Err("host must not contain control characters".to_owned());
            }
            text("script", script)?;
            no_nul("script", script)?;
            argv_items("args", args)?;
            ssh_timeout(timeout.as_deref()).map(|_| ())
        }
        RunKindConfig::Compound { configs, .. } => {
            if configs.is_empty() {
                return Err("configs is empty".to_owned());
            }
            references("configs", configs)
        }
    }
}

fn validate_env(what: &str, env: &BTreeMap<String, String>) -> Result<(), String> {
    for (name, value) in env {
        if !valid_env_name(name) {
            return Err(format!(
                "{what}: `{name}` is not an environment variable name"
            ));
        }
        // 값은 오류 글에 쓰지 않는다(비밀일 수 있다 — M6-03).
        if value.contains('\0') {
            return Err(format!("{what}.{name}: the value contains a NUL character"));
        }
    }
    Ok(())
}

fn text(what: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        Err(format!("{what} is empty"))
    } else {
        Ok(())
    }
}

fn no_nul(what: &str, value: &str) -> Result<(), String> {
    if value.contains('\0') {
        Err(format!("{what} contains a NUL character"))
    } else {
        Ok(())
    }
}

/// argv 한 칸이 될 필수 값.
/// 이름 자리(`script` · `program` · `command` · `package` · `module` · `task` · 서비스)라 `-` 로 시작하면 받지 않는다 — 그 프로그램이 옵션으로
/// 읽어(`npm run --prefix=…`, `python3 -c …`) 실행 선택기 · 승인 계획에 「`npm run <이름>`」 으로 보이는 것과 다른 일을 한다.
/// 감지된 태스크의 이름은 저장소가 정한다(M6-04). 옵션이 정상인 자리(`args` · `tasks`)는 그대로다.
fn arg(what: &str, value: &str) -> Result<(), String> {
    text(what, value)?;
    no_nul(what, value)?;
    if value.starts_with('-') {
        return Err(format!(
            "{what} must not start with `-` (it would be read as an option); put options in `args`"
        ));
    }
    Ok(())
}

/// argv 칸들(빈 칸은 받는다 — `""` 도 인자다).
fn argv_items(what: &str, items: &[String]) -> Result<(), String> {
    items
        .iter()
        .enumerate()
        .try_for_each(|(i, item)| no_nul(&format!("{what}[{i}]"), item))
}

#[cfg(test)]
mod tests;
