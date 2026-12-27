//! 흐름 파일(25-flow-plan.md 「파일」). 읽기만 한다 — 저장은 글을 통째로 쓴다.
//!
//! 모르는 `schema` 와 모르는 칸은 오류다. 뒤 판이 더한 칸의 뜻을 모르는 채 돌리거나 지우지 않는다.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::value::Template;

/// 이 판이 읽는 `schema`.
pub const SCHEMA: i64 = 1;
/// 파일의 크기 상한.
pub const MAX_BYTES: usize = 256 * 1024;
pub const MAX_STEPS: usize = 100;
pub const MAX_RETRY: u32 = 5;
const KINDS: [&str; 5] = ["query", "command", "confirm", "ssh", "flow"];
const TIMEOUT_MAX: Duration = Duration::from_secs(24 * 60 * 60);

/// 쓸 수 없는 파일의 까닭.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileError {
    /// 더 새로운 Pitwall 이 만든 파일.
    Newer {
        schema: i64,
    },
    /// 이 판이 모르는 칸이나 단계의 종류가 있다. 뒤 판이 더한 것일 수 있다.
    Unknown(FileFault),
    Invalid(FileFault),
}

/// 까닭과 그 자리.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFault {
    /// 1부터. 자리를 모르면 없다.
    pub line: Option<u32>,
    pub why: String,
}

impl From<String> for FileFault {
    fn from(why: String) -> Self {
        Self { line: None, why }
    }
}

impl FileFault {
    /// 목록과 툴 결과에 한 줄로 보인다. `toml` 의 글은 파일의 줄까지 그린 여러 줄이라 그 안의 까닭만 쓴다.
    fn of(text: &str, e: &toml::de::Error) -> Self {
        let line = e
            .span()
            .and_then(|s| text.get(..s.start))
            .and_then(|before| u32::try_from(before.matches('\n').count() + 1).ok());
        Self {
            line,
            why: e.message().trim_end().replace('\n', "; "),
        }
    }
}

impl FileError {
    /// 뜻을 모르는 것이 있는 파일인가 — 앱도 에이전트도 고쳐 쓰지 않는다.
    pub fn is_unknown(&self) -> bool {
        matches!(self, Self::Newer { .. } | Self::Unknown(_))
    }

    /// 읽지 못한 줄.
    pub fn line(&self) -> Option<u32> {
        match self {
            Self::Newer { .. } => None,
            Self::Unknown(fault) | Self::Invalid(fault) => fault.line,
        }
    }
}

impl std::fmt::Display for FileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Newer { schema } => write!(
                f,
                "this flow uses schema {schema}, which this version of Pitwall does not know (it knows {SCHEMA})"
            ),
            Self::Unknown(FileFault { line, why }) | Self::Invalid(FileFault { line, why }) => {
                if let Some(line) = line {
                    write!(f, "line {line}: ")?;
                }
                f.write_str(why)
            }
        }
    }
}

/// 읽은 흐름.
#[derive(Debug, Clone, PartialEq)]
pub struct Flow {
    pub name: String,
    pub description: Option<String>,
    pub inputs: BTreeMap<String, Input>,
    /// 파일에 적힌 차례.
    pub steps: Vec<Step>,
    pub outputs: BTreeMap<String, Template>,
}

/// One input of a flow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    #[serde(rename = "type")]
    pub kind: InputKind,
    #[serde(default)]
    pub label: Option<String>,
    /// A regular expression the whole text must match (only for `string`).
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    #[specta(type = Option<pw_rpc::JsonValue>)]
    pub default: Option<Value>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "lowercase")]
pub enum InputKind {
    String,
    Integer,
    Number,
    Boolean,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub id: String,
    pub name: Option<String>,
    pub needs: Vec<String>,
    pub when: Option<When>,
    pub timeout: Option<Duration>,
    pub retry: u32,
    /// 두 번 돌려도 결과가 같다고 사람이 적었다.
    pub idempotent: bool,
    pub kind: StepKind,
}

impl Step {
    /// 사람이 보는 이름.
    pub fn title(&self) -> &str {
        self.name.as_deref().unwrap_or(&self.id)
    }

    /// 값의 자리가 들 수 있는 칸 전부. 환경 변수면 그 이름도 준다.
    pub fn templates(&self) -> Vec<(Option<&str>, &Template)> {
        fn params(from: &BTreeMap<String, Param>) -> impl Iterator<Item = &Template> {
            from.values().filter_map(|p| match p {
                Param::Template(t) => Some(t),
                Param::Literal(_) => None,
            })
        }
        type Env = BTreeMap<String, Template>;
        fn call<'a>(
            args: &'a [Template],
            env: &'a Env,
        ) -> impl Iterator<Item = (Option<&'a str>, &'a Template)> {
            let env = env.iter().map(|(name, t)| (Some(name.as_str()), t));
            args.iter().map(|t| (None, t)).chain(env)
        }
        let mut out: Vec<_> = self.when.iter().map(|w| (None, &w.value)).collect();
        match &self.kind {
            StepKind::Query(q) => {
                out.extend(q.batch.iter().chain(params(&q.params)).map(|t| (None, t)));
            }
            StepKind::Command(c) => {
                if let CommandSource::Program { args, env, .. } = &c.what {
                    out.extend(call(args, env));
                }
                out.extend(c.stdin.iter().map(|t| (None, t)));
            }
            StepKind::Confirm(c) => out.extend(c.show.iter().map(|t| (None, t))),
            StepKind::Ssh(s) => {
                if let SshSource::Script { args, env, .. } = &s.what {
                    out.extend(call(args, env));
                }
            }
            StepKind::Flow(f) => out.extend(params(&f.inputs).map(|t| (None, t))),
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum StepKind {
    Query(QueryStep),
    Command(CommandStep),
    Confirm(ConfirmStep),
    Ssh(SshStep),
    Flow(FlowStep),
}

impl StepKind {
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::Query(_) => "query",
            Self::Command(_) => "command",
            Self::Confirm(_) => "confirm",
            Self::Ssh(_) => "ssh",
            Self::Flow(_) => "flow",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct QueryStep {
    pub connection: String,
    pub sql: SqlSource,
    pub write: bool,
    pub params: BTreeMap<String, Param>,
    pub batch: Option<Template>,
    pub expect_rows: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SqlSource {
    Text(String),
    /// 저장한 쿼리의 id.
    Saved(String),
}

/// 매개변수 하나. 글이면 값의 자리가 들 수 있고, 그 밖은 적은 그대로다.
#[derive(Debug, Clone, PartialEq)]
pub enum Param {
    Template(Template),
    Literal(Value),
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommandStep {
    pub what: CommandSource,
    pub stdin: Option<Template>,
    pub output: Output,
    pub allow_leading_dash: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum CommandSource {
    Program {
        program: String,
        args: Vec<Template>,
        env: BTreeMap<String, Template>,
        /// 프로젝트 루트 기준.
        cwd: Option<String>,
    },
    /// 저장한 실행 구성.
    Saved {
        config: String,
        profile: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    #[default]
    Text,
    Json,
    None,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ConfirmStep {
    pub message: String,
    pub show: Vec<Template>,
}

/// 저장한 서버에 보내는 명령. 표준 입력은 없다 — 원격의 명령은 빈 입력을 받는다.
#[derive(Debug, Clone, PartialEq)]
pub struct SshStep {
    pub what: SshSource,
    pub output: Output,
    pub allow_leading_dash: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SshSource {
    Script {
        /// 서버 목록의 이름.
        host: String,
        script: String,
        /// 스크립트의 `$1` · `$2` ….
        args: Vec<Template>,
        env: BTreeMap<String, Template>,
    },
    /// 저장한 `ssh` 실행 구성.
    Saved {
        config: String,
        profile: Option<String>,
    },
}

/// 다른 흐름을 부른다.
#[derive(Debug, Clone, PartialEq)]
pub struct FlowStep {
    pub flow: String,
    pub inputs: BTreeMap<String, Param>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct When {
    pub value: Template,
    pub op: Op,
    pub than: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Op {
    #[serde(rename = "==")]
    Eq,
    #[serde(rename = "!=")]
    Ne,
    #[serde(rename = ">")]
    Gt,
    #[serde(rename = ">=")]
    Ge,
    #[serde(rename = "<")]
    Lt,
    #[serde(rename = "<=")]
    Le,
}

impl std::fmt::Display for When {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let op = match self.op {
            Op::Eq => "==",
            Op::Ne => "!=",
            Op::Gt => ">",
            Op::Ge => ">=",
            Op::Lt => "<",
            Op::Le => "<=",
        };
        write!(f, "{} {op} {}", self.value, self.than)
    }
}

impl When {
    /// 견준다. 크고 작음은 수끼리만이다 — 글자끼리의 크기는 사람이 뜻한 것이 아닐 때가 많다(`"10" < "9"`).
    pub fn holds(&self, value: &Value) -> Result<bool, String> {
        let number = |v: &Value| match v {
            Value::Number(n) => n.as_f64(),
            // DB 의 큰 정수와 소수는 글자로 온다.
            Value::String(s) => s.parse::<f64>().ok().filter(|n| n.is_finite()),
            _ => None,
        };
        let ordered = || match (number(value), number(&self.than)) {
            (Some(a), Some(b)) => Ok((a, b)),
            _ => Err("`when` compares sizes of numbers only".to_owned()),
        };
        let same = || match (value, &self.than) {
            (Value::Number(_), _) | (_, Value::Number(_)) => {
                matches!((number(value), number(&self.than)), (Some(a), Some(b)) if a == b)
            }
            (a, b) => a == b,
        };
        Ok(match self.op {
            Op::Eq => same(),
            Op::Ne => !same(),
            Op::Gt => ordered().map(|(a, b)| a > b)?,
            Op::Ge => ordered().map(|(a, b)| a >= b)?,
            Op::Lt => ordered().map(|(a, b)| a < b)?,
            Op::Le => ordered().map(|(a, b)| a <= b)?,
        })
    }
}

// --- 파일의 꼴 --------------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFlow {
    #[serde(rename = "schema")]
    _schema: i64,
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    inputs: BTreeMap<String, RawInput>,
    #[serde(default)]
    steps: Vec<RawStep>,
    #[serde(default)]
    outputs: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawInput {
    #[serde(rename = "type")]
    kind: InputKind,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    pattern: Option<String>,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    default: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawWhen {
    value: String,
    op: Op,
    than: Value,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct RawStep {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    name: Option<String>,
    needs: Vec<String>,
    when: Option<RawWhen>,
    timeout: Option<String>,
    retry: Option<u32>,
    idempotent: Option<bool>,
    // query
    connection: Option<String>,
    sql: Option<String>,
    query: Option<String>,
    access: Option<String>,
    params: Option<BTreeMap<String, Value>>,
    batch: Option<String>,
    expect_rows: Option<u64>,
    // command
    program: Option<String>,
    args: Option<Vec<String>>,
    env: Option<BTreeMap<String, String>>,
    cwd: Option<String>,
    run: Option<String>,
    profile: Option<String>,
    stdin: Option<String>,
    output: Option<Output>,
    allow_leading_dash: Option<bool>,
    // confirm
    message: Option<String>,
    show: Option<Vec<String>>,
    // ssh
    host: Option<String>,
    script: Option<String>,
    // flow
    flow: Option<String>,
    inputs: Option<BTreeMap<String, Value>>,
}

impl RawStep {
    /// 이 종류의 것이 아닌데 적힌 칸.
    fn misplaced(&self, kind: &str) -> Option<&'static str> {
        const QUERY: &[&str] = &["query"];
        const COMMAND: &[&str] = &["command"];
        const BOTH: &[&str] = &["command", "ssh"];
        const CONFIRM: &[&str] = &["confirm"];
        let fields = [
            (QUERY, "connection", self.connection.is_some()),
            (QUERY, "sql", self.sql.is_some()),
            (QUERY, "query", self.query.is_some()),
            (QUERY, "access", self.access.is_some()),
            (QUERY, "params", self.params.is_some()),
            (QUERY, "batch", self.batch.is_some()),
            (QUERY, "expect_rows", self.expect_rows.is_some()),
            (COMMAND, "program", self.program.is_some()),
            (BOTH, "args", self.args.is_some()),
            (BOTH, "env", self.env.is_some()),
            (COMMAND, "cwd", self.cwd.is_some()),
            (BOTH, "run", self.run.is_some()),
            (BOTH, "profile", self.profile.is_some()),
            (COMMAND, "stdin", self.stdin.is_some()),
            (BOTH, "output", self.output.is_some()),
            (
                BOTH,
                "allow_leading_dash",
                self.allow_leading_dash.is_some(),
            ),
            (CONFIRM, "message", self.message.is_some()),
            (CONFIRM, "show", self.show.is_some()),
            (&["ssh"], "host", self.host.is_some()),
            (&["ssh"], "script", self.script.is_some()),
            (&["flow"], "flow", self.flow.is_some()),
            (&["flow"], "inputs", self.inputs.is_some()),
        ];
        fields
            .into_iter()
            .find(|(owners, _, set)| *set && !owners.contains(&kind))
            .map(|(_, field, _)| field)
    }
}

/// 흐름 id(= 파일 이름). 실행 구성과 같은 규칙이다 — `.` 이 없어 `<id>.layout.toml` 과 겹치지 않는다.
pub fn valid_id(id: &str) -> bool {
    pw_run::config::valid_id(id)
}

/// 단계 · 입력의 이름. 값의 자리(`${steps.<id>.…}`)에 그대로 들어간다.
fn valid_name(name: &str) -> bool {
    name.len() <= 64
        && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `10s` · `5m` · `1h`.
fn duration(text: &str) -> Option<Duration> {
    let split = text.find(|c: char| !c.is_ascii_digit())?;
    let (number, unit) = text.split_at(split);
    let number: u64 = number.parse().ok()?;
    let seconds = match unit {
        "s" => number,
        "m" => number.checked_mul(60)?,
        "h" => number.checked_mul(3600)?,
        _ => return None,
    };
    let d = Duration::from_secs(seconds);
    (!d.is_zero() && d <= TIMEOUT_MAX).then_some(d)
}

/// 파일의 글을 읽는다. 뜻의 검사(순환, 없는 연결 등)는 [`crate::check`] 다.
pub fn parse(text: &str) -> Result<Flow, FileError> {
    let invalid = |why: String| FileError::Invalid(why.into());
    if text.len() > MAX_BYTES {
        return Err(invalid(format!(
            "the file is larger than {} KiB",
            MAX_BYTES / 1024
        )));
    }
    let table: toml::Table = text
        .parse()
        .map_err(|e| FileError::Invalid(FileFault::of(text, &e)))?;
    match table.get("schema").map(|v| v.as_integer()) {
        Some(Some(SCHEMA)) => {}
        Some(Some(schema)) if schema > SCHEMA => return Err(FileError::Newer { schema }),
        None => return Err(invalid(format!("`schema = {SCHEMA}` is missing"))),
        _ => return Err(invalid(format!("`schema` must be {SCHEMA}"))),
    }
    let raw: RawFlow = toml::from_str(text).map_err(|e| {
        let fault = FileFault::of(text, &e);
        if e.message().starts_with("unknown field") {
            FileError::Unknown(fault)
        } else {
            FileError::Invalid(fault)
        }
    })?;
    let unknown_kind = raw.steps.iter().any(|s| !KINDS.contains(&s.kind.as_str()));
    flow(raw).map_err(|why| {
        if unknown_kind {
            FileError::Unknown(why.into())
        } else {
            invalid(why)
        }
    })
}

fn flow(raw: RawFlow) -> Result<Flow, String> {
    if raw.name.trim().is_empty() || raw.name.chars().any(char::is_control) {
        return Err("`name` is empty or has control characters".to_owned());
    }
    if raw.steps.is_empty() {
        return Err("the flow has no `[[steps]]`".to_owned());
    }
    if raw.steps.len() > MAX_STEPS {
        return Err(format!("a flow has at most {MAX_STEPS} steps"));
    }
    let mut inputs = BTreeMap::new();
    for (name, input) in raw.inputs {
        if !valid_name(&name) {
            return Err(format!(
                "input name `{name}` must be letters, digits, `-` or `_`"
            ));
        }
        inputs.insert(
            name,
            Input {
                kind: input.kind,
                label: input.label,
                pattern: input.pattern,
                required: input.required,
                default: input.default,
            },
        );
    }
    let steps = raw.steps.into_iter().map(step).collect::<Result<_, _>>()?;
    let outputs = raw
        .outputs
        .into_iter()
        .map(|(name, text)| {
            let t = Template::parse(&text).map_err(|e| format!("output `{name}`: {e}"))?;
            Ok((name, t))
        })
        .collect::<Result<_, String>>()?;
    Ok(Flow {
        name: raw.name,
        description: raw.description,
        inputs,
        steps,
        outputs,
    })
}

fn step(mut raw: RawStep) -> Result<Step, String> {
    let id = std::mem::take(&mut raw.id);
    if !valid_name(&id) {
        return Err(format!(
            "step id `{id}` must start with a letter and have only letters, digits, `-` or `_`"
        ));
    }
    let at = |why: String| format!("step `{id}`: {why}");
    let field = |name: &str, text: &str| {
        Template::parse(text).map_err(|e| format!("step `{id}`: `{name}`: {e}"))
    };
    let kind = raw.kind.clone();
    if !KINDS.contains(&kind.as_str()) {
        return Err(at(format!(
            "`type` is `{kind}`; it must be `query`, `command`, `confirm`, `ssh` or `flow`"
        )));
    }
    if let Some(name) = raw.misplaced(&kind) {
        return Err(at(format!("a `{kind}` step has no `{name}`")));
    }
    let when = raw
        .when
        .as_ref()
        .map(|w| {
            Ok::<_, String>(When {
                value: field("when.value", &w.value)?,
                op: w.op,
                than: w.than.clone(),
            })
        })
        .transpose()?;
    let timeout = raw
        .timeout
        .as_deref()
        .map(|t| {
            duration(t).ok_or_else(|| {
                at(format!(
                    "`timeout` is `{t}`; write a number with `s`, `m` or `h`, up to `24h`"
                ))
            })
        })
        .transpose()?;
    let retry = raw.retry.unwrap_or(0);
    if retry > MAX_RETRY {
        return Err(at(format!("`retry` is at most {MAX_RETRY}")));
    }
    let values = |what: &str, given: Option<BTreeMap<String, Value>>| {
        given
            .unwrap_or_default()
            .into_iter()
            .map(|(name, value)| {
                let param = match value {
                    Value::String(text) => {
                        Param::Template(field(&format!("{what}.{name}"), &text)?)
                    }
                    Value::Array(_) | Value::Object(_) => {
                        return Err(at(format!("`{what}.{name}` must be a single value")));
                    }
                    literal => Param::Literal(literal),
                };
                Ok((name, param))
            })
            .collect::<Result<BTreeMap<_, _>, String>>()
    };
    let texts = |given: Option<Vec<String>>| {
        given
            .unwrap_or_default()
            .iter()
            .map(|a| field("args", a))
            .collect::<Result<Vec<_>, _>>()
    };
    let variables = |given: Option<BTreeMap<String, String>>| {
        given
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| Ok::<_, String>((k.clone(), field(&format!("env.{k}"), &v)?)))
            .collect::<Result<BTreeMap<_, _>, _>>()
    };
    let step_kind = match kind.as_str() {
        "query" => {
            let sql = match (raw.sql.take(), raw.query.take()) {
                (Some(sql), None) => SqlSource::Text(sql),
                (None, Some(id)) => SqlSource::Saved(id),
                _ => {
                    return Err(at(
                        "write either `sql` or `query` (a saved query)".to_owned()
                    ));
                }
            };
            let write = match raw.access.as_deref() {
                None | Some("read") => false,
                Some("write") => true,
                Some(other) => {
                    return Err(at(format!(
                        "`access` is `{other}`; it must be `read` or `write`"
                    )));
                }
            };
            let params = values("params", raw.params.take())?;
            StepKind::Query(QueryStep {
                connection: raw
                    .connection
                    .take()
                    .ok_or_else(|| at("`connection` is missing".to_owned()))?,
                sql,
                write,
                params,
                batch: raw
                    .batch
                    .as_deref()
                    .map(|t| field("batch", t))
                    .transpose()?,
                expect_rows: raw.expect_rows,
            })
        }
        "command" => {
            let what = match (raw.program.take(), raw.run.take()) {
                (Some(program), None) => {
                    if raw.profile.is_some() {
                        return Err(at("`profile` goes with `run`".to_owned()));
                    }
                    CommandSource::Program {
                        program,
                        args: texts(raw.args.take())?,
                        env: variables(raw.env.take())?,
                        cwd: raw.cwd.take(),
                    }
                }
                (None, Some(config)) => {
                    if raw.args.is_some() || raw.env.is_some() || raw.cwd.is_some() {
                        return Err(at(
                            "a step that uses `run` takes its arguments, environment and folder from that configuration"
                                .to_owned(),
                        ));
                    }
                    CommandSource::Saved {
                        config,
                        profile: raw.profile.take(),
                    }
                }
                _ => {
                    return Err(at(
                        "write either `program` or `run` (a run configuration)".to_owned()
                    ));
                }
            };
            StepKind::Command(CommandStep {
                what,
                stdin: raw
                    .stdin
                    .as_deref()
                    .map(|t| field("stdin", t))
                    .transpose()?,
                output: raw.output.unwrap_or_default(),
                allow_leading_dash: raw.allow_leading_dash.unwrap_or(false),
            })
        }
        "ssh" => {
            let what = match (raw.host.take(), raw.script.take(), raw.run.take()) {
                (Some(host), Some(script), None) => {
                    if raw.profile.is_some() {
                        return Err(at("`profile` goes with `run`".to_owned()));
                    }
                    SshSource::Script {
                        host,
                        script,
                        args: texts(raw.args.take())?,
                        env: variables(raw.env.take())?,
                    }
                }
                (None, None, Some(config)) => {
                    if raw.args.is_some() || raw.env.is_some() {
                        return Err(at(
                            "a step that uses `run` takes its arguments and environment from that configuration"
                                .to_owned(),
                        ));
                    }
                    SshSource::Saved {
                        config,
                        profile: raw.profile.take(),
                    }
                }
                _ => {
                    return Err(at(
                        "write either `host` and `script`, or `run` (an `ssh` run configuration)"
                            .to_owned(),
                    ));
                }
            };
            StepKind::Ssh(SshStep {
                what,
                output: raw.output.unwrap_or_default(),
                allow_leading_dash: raw.allow_leading_dash.unwrap_or(false),
            })
        }
        "flow" => StepKind::Flow(FlowStep {
            flow: raw
                .flow
                .take()
                .ok_or_else(|| at("`flow` (the id of a flow) is missing".to_owned()))?,
            inputs: values("inputs", raw.inputs.take())?,
        }),
        _ => StepKind::Confirm(ConfirmStep {
            message: raw
                .message
                .take()
                .filter(|m| !m.trim().is_empty())
                .ok_or_else(|| at("`message` is missing".to_owned()))?,
            show: raw
                .show
                .take()
                .unwrap_or_default()
                .iter()
                .map(|t| field("show", t))
                .collect::<Result<_, _>>()?,
        }),
    };
    Ok(Step {
        id: id.clone(),
        name: raw.name,
        needs: raw.needs,
        when,
        timeout,
        retry,
        idempotent: raw.idempotent.unwrap_or(false),
        kind: step_kind,
    })
}

#[cfg(test)]
pub(crate) mod tests;
