//! 돌리기 전의 검사(25-flow-plan.md). 저장 · 실행 · `flow_validate` 가 모두 이것 하나를 지난다 — 파일을 손으로 고쳐도 실행 앞에서 막힌다.
//!
//! 프로젝트의 것(연결, 저장한 쿼리, 실행 구성)은 부르는 쪽이 [`Known`] 으로 준다.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use pw_db_sql::params::{NamedSql, named};
use pw_db_sql::split::split;
use pw_db_types::SqlDialect;
use pw_run::config::shown::is_secret_name;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::file::{
    CommandSource, Flow, FlowStep, Input, InputKind, Output, Param, QueryStep, SqlSource,
    SshSource, SshStep, Step, StepKind,
};
use crate::query_file::SavedQuery;
use crate::value::{Reference, Template, has_reference};

/// 흐름이 부르는 흐름의 깊이. 맨 바깥은 0 이다.
pub const MAX_DEPTH: usize = 3;
/// 부르는 흐름까지 모두 합친 단계 수.
pub const MAX_ALL_STEPS: usize = 200;
const SSH_MAX: Duration = pw_run::config::SSH_TIMEOUT_MAX;

/// Something wrong with a flow, and how to fix it.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    /// The flow cannot be saved or run. Otherwise it is advice.
    pub blocks: bool,
    /// The step it is about. Empty for the flow itself.
    pub step: Option<String>,
    pub field: Option<String>,
    pub message: String,
    /// What kind it is, for a screen in another language. `other`: only `message` says it.
    pub code: ProblemCode,
    /// Names the message mentions, in the order of the message.
    pub names: Vec<String>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ProblemCode {
    Other,
    /// The file cannot be read. Names: the line, if known.
    Unreadable,
    /// The file has something this version does not know. Names: the line, if known.
    UnknownPart,
    /// A newer Pitwall made the file.
    NewerFile,
    /// Names: the step the value comes from.
    NotBefore,
    /// Names: the step.
    NoStep,
    /// Names: the input.
    NoInput,
    /// Names: the connection.
    NoConnection,
    /// Names: the parameter.
    MissingParam,
    /// Names: the parameter.
    UnusedParam,
    EmptySql,
    /// Names: how many.
    ManyStatements,
    ValueInSql,
    NoProgram,
    Circle,
    /// Names: the input or variable.
    SecretName,
    /// A value inside the script of an `ssh` step.
    ValueInScript,
    /// Names: the flow.
    NoFlow,
    /// The flow that is called has problems of its own. Names: the flow.
    FlowProblem,
    /// The flows call each other in a circle. Names: the flow.
    FlowCircle,
    /// Flows call flows too deep, or have too many steps together. Names: the limit.
    FlowTooDeep,
    FlowTooLarge,
    /// Names: the input of the flow that is called.
    MissingInput,
    AdviseConfirm,
    AdviseOneWrite,
    AdviseWriteLast,
}

/// 프로젝트에 있는 것.
pub trait Known {
    /// SQL 연결의 방언. 없는 연결이면 까닭.
    fn connection(&self, id: &str) -> Result<SqlDialect, String>;
    fn query(&self, id: &str) -> Result<SavedQuery, String>;
    /// 단계로 돌릴 수 있는 실행 구성인가.
    fn run_config(&self, id: &str, profile: Option<&str>) -> Result<(), String>;
    /// SSH 단계로 돌릴 수 있는 실행 구성인가.
    fn ssh_config(&self, id: &str, profile: Option<&str>) -> Result<(), String>;
    /// 저장된 다른 흐름. 읽지 못하면 까닭.
    fn flow(&self, id: &str) -> Result<Flow, String>;
}

/// 부르는 흐름에서 바깥이 알아야 하는 것.
#[derive(Debug, Clone)]
struct Called {
    flow: Flow,
    /// 그 안(더 안쪽까지)에 DB 를 바꾸는 단계가 있다.
    writes: bool,
    /// 그 안에 확인 단계가 있다.
    confirms: bool,
}

/// 부를 수 없는 까닭.
type CallFault = (ProblemCode, String, String);

struct Checker<'a> {
    flow: &'a Flow,
    known: &'a dyn Known,
    problems: Vec<Problem>,
    /// 흐름 단계의 id 마다 그것이 부르는 흐름.
    called: BTreeMap<String, Called>,
}

/// `id` 는 이 흐름이 저장될 이름이다. 알면 자기를 부르는 고리도 찾는다 — 모르는 고리는 실행할 때 거절된다.
pub fn check(id: Option<&str>, flow: &Flow, known: &dyn Known) -> Vec<Problem> {
    let mut c = Checker::new(flow, known);
    let mut stack: Vec<String> = id.into_iter().map(str::to_owned).collect();
    let mut steps = flow.steps.len();
    for step in &flow.steps {
        let StepKind::Flow(call) = &step.kind else {
            continue;
        };
        match call_flow(call, known, &mut stack, 1, &mut steps) {
            Ok(called) => {
                c.called.insert(step.id.clone(), called);
            }
            Err((code, name, why)) => {
                c.block(&step.id, "flow", why);
                c.coded(code, [&name]);
            }
        }
    }
    c.own()
}

/// 부르는 흐름과 그것이 부르는 흐름 모두를 읽고 검사한다. `steps` 는 지금까지의 단계 수다 — 한도를 넘으면 더 읽지 않는다.
fn call_flow(
    call: &FlowStep,
    known: &dyn Known,
    stack: &mut Vec<String>,
    depth: usize,
    steps: &mut usize,
) -> Result<Called, CallFault> {
    let id = &call.flow;
    let fault = |code, why: String| (code, id.clone(), why);
    if has_reference(id) {
        return Err(fault(
            ProblemCode::Other,
            "`flow` cannot contain `${…}`; which flow runs is fixed in the file".to_owned(),
        ));
    }
    if stack.contains(id) {
        return Err(fault(
            ProblemCode::FlowCircle,
            format!("the flow `{id}` would end up calling itself"),
        ));
    }
    if depth > MAX_DEPTH {
        return Err((
            ProblemCode::FlowTooDeep,
            MAX_DEPTH.to_string(),
            format!("flows call flows more than {MAX_DEPTH} deep"),
        ));
    }
    let flow = known
        .flow(id)
        .map_err(|why| fault(ProblemCode::NoFlow, why))?;
    *steps += flow.steps.len();
    if *steps > MAX_ALL_STEPS {
        return Err((
            ProblemCode::FlowTooLarge,
            MAX_ALL_STEPS.to_string(),
            format!(
                "the flow and the flows it calls have more than {MAX_ALL_STEPS} steps together"
            ),
        ));
    }
    stack.push(id.clone());
    let mut c = Checker::new(&flow, known);
    let mut found = Ok(());
    for step in &flow.steps {
        let StepKind::Flow(call) = &step.kind else {
            continue;
        };
        match call_flow(call, known, stack, depth + 1, steps) {
            Ok(called) => {
                c.called.insert(step.id.clone(), called);
            }
            Err(e) => {
                found = Err(e);
                break;
            }
        }
    }
    stack.pop();
    found?;
    let inner = c.called.values();
    let (writes, confirms) =
        inner.fold((false, false), |(w, a), i| (w || i.writes, a || i.confirms));
    if let Some(p) = c.own().into_iter().find(|p| p.blocks) {
        let step = p.step.map(|s| format!("{s}: ")).unwrap_or_default();
        return Err(fault(
            ProblemCode::FlowProblem,
            format!("the flow `{id}` cannot run: {step}{}", p.message),
        ));
    }
    let has = |f: fn(&StepKind) -> bool| flow.steps.iter().any(|s| f(&s.kind));
    Ok(Called {
        writes: writes || has(|k| matches!(k, StepKind::Query(q) if q.write)),
        confirms: confirms || has(|k| matches!(k, StepKind::Confirm(_))),
        flow,
    })
}

impl<'a> Checker<'a> {
    fn new(flow: &'a Flow, known: &'a dyn Known) -> Self {
        Self {
            flow,
            known,
            problems: Vec::new(),
            called: BTreeMap::new(),
        }
    }

    /// 이 흐름 하나의 검사. 부르는 흐름은 [`Self::called`] 에 있다.
    fn own(mut self) -> Vec<Problem> {
        self.all();
        self.problems
    }

    fn all(&mut self) {
        let c = self;
        let flow = c.flow;
        c.inputs();
        let reach = c.order();
        for step in &flow.steps {
            c.step(step, &reach);
        }
        for (name, template) in &flow.outputs {
            let all: BTreeSet<&str> = flow.steps.iter().map(|s| s.id.as_str()).collect();
            c.references(None, &format!("outputs.{name}"), template, &all, false);
        }
        c.advice(&reach);
    }
}

/// 막는 문제가 있는가.
pub fn blocked(problems: &[Problem]) -> bool {
    problems.iter().any(|p| p.blocks)
}

/// 단계를 돌릴 차례: 앞 단계가 모두 끝난 것 가운데 파일에 먼저 적힌 것. 순환이면 `None`.
pub fn run_order(flow: &Flow) -> Option<Vec<usize>> {
    let mut done = BTreeSet::new();
    let mut order = Vec::with_capacity(flow.steps.len());
    while order.len() < flow.steps.len() {
        let next = flow.steps.iter().position(|s| {
            !done.contains(s.id.as_str()) && s.needs.iter().all(|n| done.contains(n.as_str()))
        })?;
        done.insert(flow.steps[next].id.as_str());
        order.push(next);
    }
    Some(order)
}

/// 쿼리 단계의 글과 이름 붙은 매개변수.
pub fn step_sql(
    query: &QueryStep,
    dialect: SqlDialect,
    known: &dyn Known,
) -> Result<(String, NamedSql), String> {
    let text = match &query.sql {
        SqlSource::Text(sql) => sql.clone(),
        SqlSource::Saved(id) => known.query(id)?.sql,
    };
    if has_reference(&text) {
        return Err(
            "SQL cannot contain `${…}`; write a parameter such as `:id` and give its value in `params`"
                .to_owned(),
        );
    }
    let sql = named(dialect, &text).map_err(|e| e.to_string())?;
    match split(dialect, &sql.text).len() {
        1 => Ok((text, sql)),
        0 => Err("the SQL is empty".to_owned()),
        n => Err(format!(
            "a query step runs one statement, but this has {n}; use one step for each"
        )),
    }
}

/// 받은 입력값을 선언과 견주고 기본값을 채운다.
pub fn input_values(
    inputs: &BTreeMap<String, Input>,
    given: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    if let Some(name) = given.keys().find(|k| !inputs.contains_key(*k)) {
        return Err(format!("the flow has no input `{name}`"));
    }
    let mut out = Map::new();
    for (name, input) in inputs {
        let value = given
            .get(name)
            .filter(|v| !v.is_null())
            .or(input.default.as_ref());
        match value {
            Some(value) => {
                fits(input, value).map_err(|why| format!("input `{name}` {why}"))?;
                out.insert(name.clone(), value.clone());
            }
            None if input.required => return Err(format!("input `{name}` is required")),
            // 값이 없는 선택 입력은 넣지 않는다 — 쓰는 단계가 「값이 없다」 로 멈춘다.
            None => {}
        }
    }
    Ok(out)
}

fn fits(input: &Input, value: &Value) -> Result<(), String> {
    let ok = match input.kind {
        InputKind::String => value.is_string(),
        InputKind::Integer => value.is_i64() || value.is_u64(),
        InputKind::Number => value.is_number(),
        InputKind::Boolean => value.is_boolean(),
    };
    if !ok {
        return Err(format!(
            "must be {}",
            match input.kind {
                InputKind::String => "text",
                InputKind::Integer => "a whole number",
                InputKind::Number => "a number",
                InputKind::Boolean => "true or false",
            }
        ));
    }
    if let (Some(pattern), Value::String(text)) = (&input.pattern, value)
        && !whole_match(pattern)?.is_match(text)
    {
        return Err(format!("does not match `{pattern}`"));
    }
    Ok(())
}

/// `pattern` 은 글 전체에 맞아야 한다 — 앞뒤를 적지 않은 식이 일부만 맞는 값을 지나보내지 않게.
fn whole_match(pattern: &str) -> Result<regex::Regex, String> {
    regex::RegexBuilder::new(&format!(r"\A(?:{pattern})\z"))
        .size_limit(1 << 20)
        .build()
        .map_err(|_| format!("has a `pattern` that is not a regular expression: `{pattern}`"))
}

impl Checker<'_> {
    fn add(
        &mut self,
        blocks: bool,
        step: Option<&str>,
        field: Option<&str>,
        message: impl Into<String>,
    ) {
        self.problems.push(Problem {
            blocks,
            step: step.map(str::to_owned),
            field: field.map(str::to_owned),
            message: message.into(),
            code: ProblemCode::Other,
            names: Vec::new(),
        });
    }

    /// 방금 더한 문제의 코드와 이름.
    fn coded<const N: usize>(&mut self, code: ProblemCode, names: [&str; N]) {
        if let Some(last) = self.problems.last_mut() {
            last.code = code;
            last.names = names.map(str::to_owned).to_vec();
        }
    }

    fn block(&mut self, step: &str, field: &str, message: impl Into<String>) {
        self.add(true, Some(step), Some(field), message);
    }

    fn inputs(&mut self) {
        for (name, input) in &self.flow.inputs {
            let field = format!("inputs.{name}");
            if input.pattern.is_some() && input.kind != InputKind::String {
                self.add(
                    true,
                    None,
                    Some(&field),
                    "`pattern` is only for `string` inputs",
                );
            } else if let Some(Err(why)) = input.pattern.as_deref().map(whole_match) {
                self.add(true, None, Some(&field), format!("`{name}` {why}"));
            } else if let Some(Err(why)) = input.default.as_ref().map(|d| fits(input, d)) {
                self.add(
                    true,
                    None,
                    Some(&field),
                    format!("the default of `{name}` {why}"),
                );
            }
            if is_secret_name(name) {
                self.add(
                    true,
                    None,
                    Some(&field),
                    format!("`{name}` looks like a secret; inputs are shown and kept in memory. Put it in a `.env` file of a run configuration"),
                );
                self.coded(ProblemCode::SecretName, [name]);
            }
        }
    }

    /// 이름과 앞 단계. 단계마다 앞서 끝나는 단계 전부를 돌려준다.
    fn order(&mut self) -> BTreeMap<String, BTreeSet<String>> {
        let flow = self.flow;
        let mut seen = BTreeSet::new();
        for step in &flow.steps {
            if !seen.insert(step.id.as_str()) {
                self.block(
                    &step.id,
                    "id",
                    format!("two steps are called `{}`", step.id),
                );
            }
        }
        let mut sound = true;
        for step in &flow.steps {
            for need in &step.needs {
                if !seen.contains(need.as_str()) {
                    sound = false;
                    self.block(&step.id, "needs", format!("there is no step `{need}`"));
                }
            }
        }
        if sound && seen.len() == flow.steps.len() && run_order(flow).is_none() {
            self.add(
                true,
                None,
                Some("steps"),
                "the steps wait for each other in a circle; remove one `needs`",
            );
            self.coded(ProblemCode::Circle, []);
        }
        let mut reach: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for step in &flow.steps {
            let mut all = BTreeSet::new();
            let mut todo: Vec<&str> = step.needs.iter().map(String::as_str).collect();
            while let Some(id) = todo.pop() {
                if all.insert(id.to_owned())
                    && let Some(s) = flow.steps.iter().find(|s| s.id == id)
                {
                    todo.extend(s.needs.iter().map(String::as_str));
                }
            }
            reach.insert(step.id.clone(), all);
        }
        reach
    }

    fn references(
        &mut self,
        step: Option<&str>,
        field: &str,
        template: &Template,
        before: &BTreeSet<&str>,
        item: bool,
    ) {
        let flow = self.flow;
        for reference in template.references() {
            let (code, name, message) = match reference {
                Reference::Input(name) if !flow.inputs.contains_key(name) => (
                    ProblemCode::NoInput,
                    name.as_str(),
                    format!("{reference}: the flow has no input `{name}`"),
                ),
                Reference::Item(_) if !item => (
                    ProblemCode::Other,
                    "",
                    format!(
                        "{reference} can be used only in `params` of a query step with `batch`"
                    ),
                ),
                Reference::Step { id, path } => match flow.steps.iter().find(|s| s.id == *id) {
                    None => (
                        ProblemCode::NoStep,
                        id.as_str(),
                        format!("{reference}: there is no step `{id}`"),
                    ),
                    Some(_) if !before.contains(id.as_str()) => (
                        ProblemCode::NotBefore,
                        id.as_str(),
                        format!(
                            "{reference}: `{id}` does not run before this step; add it to `needs`"
                        ),
                    ),
                    Some(s) => match gives(s, path, self.called.get(id)) {
                        Ok(()) => continue,
                        Err(why) => (ProblemCode::Other, "", format!("{reference}: {why}")),
                    },
                },
                _ => continue,
            };
            self.add(true, step, Some(field), message);
            if code != ProblemCode::Other {
                self.coded(code, [name]);
            }
        }
    }

    fn step(&mut self, step: &Step, reach: &BTreeMap<String, BTreeSet<String>>) {
        let id = step.id.as_str();
        let before: BTreeSet<&str> = reach
            .get(id)
            .into_iter()
            .flatten()
            .map(String::as_str)
            .collect();
        if let Some(when) = &step.when {
            self.references(Some(id), "when", &when.value, &before, false);
            if when.value.whole().is_none() {
                self.block(
                    id,
                    "when",
                    "`when.value` must be one value, such as `${steps.a.row_count}`",
                );
            }
        }
        let changes = match &step.kind {
            StepKind::Query(q) => q.write,
            StepKind::Command(_) | StepKind::Ssh(_) => true,
            StepKind::Confirm(_) | StepKind::Flow(_) => false,
        };
        if matches!(step.kind, StepKind::Flow(_)) {
            let set = [
                ("timeout", step.timeout.is_some()),
                ("retry", step.retry > 0),
                ("idempotent", step.idempotent),
            ];
            for (field, _) in set.into_iter().filter(|(_, set)| *set) {
                self.block(
                    id,
                    field,
                    format!(
                        "a `flow` step has no `{field}`; write it on the steps of the flow it calls"
                    ),
                );
            }
        }
        if step.retry > 0 && matches!(step.kind, StepKind::Confirm(_)) {
            self.block(id, "retry", "a `confirm` step is not tried again");
        } else if step.retry > 0 && changes && !step.idempotent {
            self.block(
                id,
                "retry",
                "a write, a command or an `ssh` step is tried again only with `idempotent = true` (running it twice gives the same result)",
            );
        }
        match &step.kind {
            StepKind::Query(q) => self.query(id, q, &before),
            StepKind::Command(c) => {
                match &c.what {
                    CommandSource::Program {
                        program,
                        args,
                        env,
                        cwd,
                    } => {
                        if program.trim().is_empty() || program.chars().any(char::is_control) {
                            self.block(
                                id,
                                "program",
                                "`program` is empty or has control characters",
                            );
                            self.coded(ProblemCode::NoProgram, []);
                        }
                        if program.starts_with('-') {
                            self.block(id, "program", "`program` must not start with `-`");
                        }
                        if has_reference(program) {
                            self.block(id, "program", "`program` cannot contain `${…}`; which program runs is fixed in the file");
                        }
                        if let Some(cwd) = cwd {
                            if has_reference(cwd) {
                                self.block(id, "cwd", "`cwd` cannot contain `${…}`");
                            }
                            let path = std::path::Path::new(cwd);
                            // Windows 의 `/tmp` · `C:tmp` 는 절대 경로가 아니지만 루트에 이으면 루트를 벗어난다.
                            if path.components().any(|c| {
                                !matches!(
                                    c,
                                    std::path::Component::Normal(_) | std::path::Component::CurDir
                                )
                            }) {
                                self.block(id, "cwd", "`cwd` must be a folder inside the project, written from the project root");
                            }
                        }
                        self.given(id, args, env, &before);
                    }
                    CommandSource::Saved { config, profile } => {
                        if has_reference(config) || profile.as_deref().is_some_and(has_reference) {
                            self.block(id, "run", "`run` and `profile` cannot contain `${…}`");
                        } else if let Err(why) = self.known.run_config(config, profile.as_deref()) {
                            self.block(id, "run", why);
                        }
                    }
                }
                if let Some(stdin) = &c.stdin {
                    self.references(Some(id), "stdin", stdin, &before, false);
                }
            }
            StepKind::Ssh(s) => self.ssh(id, s, step.timeout, &before),
            StepKind::Flow(call) => self.call(id, call, &before),
            StepKind::Confirm(c) => {
                if has_reference(&c.message) {
                    self.block(
                        id,
                        "message",
                        "`message` cannot contain `${…}`; list values in `show`",
                    );
                }
                for (i, shown) in c.show.iter().enumerate() {
                    self.references(Some(id), &format!("show[{i}]"), shown, &before, false);
                }
            }
        }
    }

    /// 명령과 SSH 단계의 인자와 환경 변수.
    fn given(
        &mut self,
        id: &str,
        args: &[Template],
        env: &BTreeMap<String, Template>,
        before: &BTreeSet<&str>,
    ) {
        for (i, arg) in args.iter().enumerate() {
            self.references(Some(id), &format!("args[{i}]"), arg, before, false);
        }
        for (name, value) in env {
            let field = format!("env.{name}");
            if !pw_run::config::valid_env_name(name) {
                self.block(
                    id,
                    &field,
                    format!("`{name}` is not an environment variable name"),
                );
            }
            if is_secret_name(name) {
                self.block(id, &field, format!("`{name}` looks like a secret; this file is committed. Use `run` with a run configuration that reads a `.env` file"));
                self.coded(ProblemCode::SecretName, [name]);
            }
            self.references(Some(id), &field, value, before, false);
        }
    }

    /// 서버가 목록에 있는지는 여기서 보지 않는다 — 에이전트에게 열지 않은 서버가 있다는 것이 검사의 답으로 드러난다. 실행의 계획이 본다.
    fn ssh(&mut self, id: &str, s: &SshStep, timeout: Option<Duration>, before: &BTreeSet<&str>) {
        if timeout.is_some_and(|t| t > SSH_MAX) {
            self.block(id, "timeout", "an `ssh` step takes at most `1h`");
        }
        match &s.what {
            SshSource::Script {
                host,
                script,
                args,
                env,
            } => {
                if host.trim().is_empty()
                    || host.starts_with('-')
                    || host.chars().any(char::is_control)
                    || has_reference(host)
                {
                    self.block(
                        id,
                        "host",
                        "`host` must be the name of a saved server, with no `${…}`",
                    );
                }
                if script.trim().is_empty() || script.contains('\0') {
                    self.block(id, "script", "`script` is empty or has a NUL character");
                } else if has_reference(script) {
                    self.block(id, "script", "`script` cannot contain `${…}`; pass the value in `args` and read it as `\"$1\"`, and write shell variables as `$name`");
                    self.coded(ProblemCode::ValueInScript, []);
                }
                self.given(id, args, env, before);
            }
            SshSource::Saved { config, profile } => {
                if has_reference(config) || profile.as_deref().is_some_and(has_reference) {
                    self.block(id, "run", "`run` and `profile` cannot contain `${…}`");
                } else if let Err(why) = self.known.ssh_config(config, profile.as_deref()) {
                    self.block(id, "run", why);
                }
            }
        }
    }

    /// 부르는 흐름의 입력. 앞 단계의 값은 돌 때 [`input_values`] 가 다시 견준다.
    fn call(&mut self, id: &str, call: &FlowStep, before: &BTreeSet<&str>) {
        for (name, param) in &call.inputs {
            if let Param::Template(t) = param {
                self.references(Some(id), &format!("inputs.{name}"), t, before, false);
            }
        }
        let Some(called) = self.called.get(id) else {
            return;
        };
        let inputs = called.flow.inputs.clone();
        for (name, param) in &call.inputs {
            let field = format!("inputs.{name}");
            let Some(input) = inputs.get(name) else {
                self.block(
                    id,
                    &field,
                    format!("the flow `{}` has no input `{name}`", call.flow),
                );
                self.coded(ProblemCode::NoInput, [name]);
                continue;
            };
            let fixed = match param {
                Param::Literal(v) => Some(v.clone()),
                Param::Template(t) if t.references().next().is_none() => {
                    Some(Value::String(t.to_string().replace("$${", "${")))
                }
                Param::Template(_) => None,
            };
            if let Some(Err(why)) = fixed.map(|v| fits(input, &v)) {
                self.block(id, &field, format!("input `{name}` {why}"));
            }
        }
        for (name, input) in &inputs {
            if input.required && input.default.is_none() && !call.inputs.contains_key(name) {
                self.block(
                    id,
                    "inputs",
                    format!("the flow `{}` needs the input `{name}`", call.flow),
                );
                self.coded(ProblemCode::MissingInput, [name]);
            }
        }
    }

    fn query(&mut self, id: &str, q: &QueryStep, before: &BTreeSet<&str>) {
        if let Some(batch) = &q.batch {
            self.references(Some(id), "batch", batch, before, false);
            if batch.whole().is_none() {
                self.block(
                    id,
                    "batch",
                    "`batch` must be one list, such as `${steps.a.rows}`",
                );
            }
        }
        for (name, param) in &q.params {
            if let Param::Template(t) = param {
                self.references(
                    Some(id),
                    &format!("params.{name}"),
                    t,
                    before,
                    q.batch.is_some(),
                );
            }
        }
        if q.expect_rows.is_some() && !q.write {
            self.block(
                id,
                "expect_rows",
                "`expect_rows` is only for `access = \"write\"`",
            );
        }
        let field = match q.sql {
            SqlSource::Text(_) => "sql",
            SqlSource::Saved(_) => "query",
        };
        // 연결을 몰라도 자리(`${…}`)는 막는다.
        if let SqlSource::Text(sql) = &q.sql
            && has_reference(sql)
        {
            self.block(
                id,
                field,
                "SQL cannot contain `${…}`; write a parameter such as `:id` and give its value in `params`",
            );
            self.coded(ProblemCode::ValueInSql, []);
            return;
        }
        if has_reference(&q.connection) {
            self.block(id, "connection", "`connection` cannot contain `${…}`");
            return;
        }
        let dialect = match self.known.connection(&q.connection) {
            Ok(dialect) => dialect,
            Err(why) => {
                self.block(id, "connection", why);
                self.coded(ProblemCode::NoConnection, [&q.connection]);
                return;
            }
        };
        match step_sql(q, dialect, self.known) {
            Err(why) => {
                let count = match &q.sql {
                    SqlSource::Text(sql) => split(dialect, sql).len(),
                    SqlSource::Saved(_) => 1,
                };
                self.block(id, field, why);
                match count {
                    0 => self.coded(ProblemCode::EmptySql, []),
                    1 => {}
                    n => self.coded(ProblemCode::ManyStatements, [&n.to_string()]),
                }
            }
            Ok((_, sql)) => {
                let names = sql.names();
                for name in &names {
                    if !q.params.contains_key(*name) {
                        self.block(
                            id,
                            "params",
                            format!("the SQL uses `:{name}`, but `params` has no `{name}`"),
                        );
                        self.coded(ProblemCode::MissingParam, [name]);
                    }
                }
                for name in q.params.keys() {
                    if !names.contains(name.as_str()) {
                        self.block(
                            id,
                            "params",
                            format!("`params` has `{name}`, but the SQL does not use `:{name}`"),
                        );
                        self.coded(ProblemCode::UnusedParam, [name]);
                    }
                }
            }
        }
    }

    /// 앞 결과로 바로 DB 를 고치는 단계. 앞 단계의 값이 무엇인지는 돌아 봐야 안다 — 사람이 한 번 보게 권한다.
    fn advise_confirm(&mut self, reach: &BTreeMap<String, BTreeSet<String>>) {
        let flow = self.flow;
        for step in &flow.steps {
            let filled = |params: &BTreeMap<String, Param>| {
                params
                    .values()
                    .any(|p| matches!(p, Param::Template(t) if t.from_steps()))
            };
            let from_steps = match &step.kind {
                StepKind::Query(q) if q.write => {
                    q.batch.as_ref().is_some_and(Template::from_steps) || filled(&q.params)
                }
                StepKind::Flow(call) => {
                    let inner = self.called.get(&step.id);
                    inner.is_some_and(|i| i.writes && !i.confirms) && filled(&call.inputs)
                }
                _ => false,
            };
            let seen = |id: &String| {
                flow.steps
                    .iter()
                    .any(|s| s.id == *id && matches!(s.kind, StepKind::Confirm(_)))
            };
            if from_steps && !reach.get(&step.id).into_iter().flatten().any(seen) {
                self.add(false, Some(&step.id), None, "this write uses results of earlier steps without a `confirm` step before it; add one to see the values first");
                self.coded(ProblemCode::AdviseConfirm, []);
            }
        }
    }

    fn advice(&mut self, reach: &BTreeMap<String, BTreeSet<String>>) {
        let flow = self.flow;
        let Some(order) = run_order(flow) else {
            return;
        };
        let writes: Vec<usize> = (0..order.len())
            .filter(|i| {
                let step = &flow.steps[order[*i]];
                match &step.kind {
                    StepKind::Query(q) => q.write,
                    StepKind::Flow(_) => self.called.get(&step.id).is_some_and(|c| c.writes),
                    _ => false,
                }
            })
            .collect();
        if writes.len() > 1 {
            let id = &flow.steps[order[writes[0]]].id;
            self.add(false, Some(id), None, "the flow writes to a database in more than one step; if a later step fails, this one stays. One write as the last step is safer");
            self.coded(ProblemCode::AdviseOneWrite, []);
        } else if let [at] = writes.as_slice()
            && order[at + 1..]
                .iter()
                .any(|i| !matches!(flow.steps[*i].kind, StepKind::Confirm(_)))
        {
            let id = &flow.steps[order[*at]].id;
            self.add(false, Some(id), None, "steps run after this write; if one fails, the write stays. A write as the last step is safer");
            self.coded(ProblemCode::AdviseWriteLast, []);
        }
        self.advise_confirm(reach);
    }
}

/// 그 단계의 결과에 있는 칸인가. 부르는 흐름을 읽지 못했으면 그 문제가 따로 있다.
fn gives(step: &Step, path: &[String], called: Option<&Called>) -> Result<(), String> {
    let field = path[0].as_str();
    if let (StepKind::Flow(call), Some(called), "outputs", Some(name)) =
        (&step.kind, called, field, path.get(1))
    {
        return if called.flow.outputs.contains_key(name) {
            Ok(())
        } else {
            Err(format!("the flow `{}` has no output `{name}`", call.flow))
        };
    }
    let fields: &[&str] = match &step.kind {
        StepKind::Query(_) => &["rows", "row_count", "affected_rows"],
        StepKind::Flow(_) => &["outputs"],
        StepKind::Command(crate::file::CommandStep { output, .. })
        | StepKind::Ssh(SshStep { output, .. }) => match output {
            Output::Text => &["text", "exit_code"],
            Output::Json => &["json", "exit_code"],
            Output::None => &["exit_code"],
        },
        StepKind::Confirm(_) => {
            return Err(format!(
                "`{}` is a `confirm` step, which has no result",
                step.id
            ));
        }
    };
    if fields.contains(&field) {
        return Ok(());
    }
    let hint = match &step.kind {
        StepKind::Command(crate::file::CommandStep { output, .. })
        | StepKind::Ssh(SshStep { output, .. })
            if field == "json" && *output != Output::Json =>
        {
            " (set `output = \"json\"` on that step)"
        }
        _ => "",
    };
    Err(format!(
        "`{}` gives {}{hint}",
        step.id,
        fields
            .iter()
            .map(|f| format!("`{f}`"))
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

#[cfg(test)]
mod tests;
