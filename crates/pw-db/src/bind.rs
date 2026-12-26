//! 툴이 준 이름 붙은 매개변수를 문장의 바인드 값으로(25-flow-plan.md 「값」). 값은 SQL 글에 들어가지 않는다 — 분류도 자리 표시로 바꾼 글로
//! 하므로 값이 문장의 뜻을 바꾸지 못한다.

use pw_core::registry::plan::PlanChange;
use pw_db_sql::params::{NamedSql, named};
use pw_db_types::{CellLimit, DbValue, SqlDialect};
use pw_rpc::RpcError;
use serde_json::{Map, Value};

use crate::gate::Planned;

/// 자리 표시로 바꾼 글과 그 값.
pub(crate) struct Bound {
    pub sql: NamedSql,
    values: Map<String, Value>,
}

/// JSON 값을 바인드 값으로. 목록과 객체는 JSON 글로 간다.
pub(crate) fn db_value(value: &Value) -> DbValue {
    match value {
        Value::Null => DbValue::Null,
        Value::Bool(b) => DbValue::Bool(*b),
        Value::Number(n) => match (n.as_i64(), n.as_u64()) {
            (Some(i), _) => DbValue::int(i),
            (_, Some(u)) => DbValue::int(u),
            _ => DbValue::float(n.as_f64().unwrap_or(f64::NAN)),
        },
        // 바인드 값이다 — 셀 상한으로 자르지 않는다.
        Value::String(s) => DbValue::text(s, CellLimit(usize::MAX)),
        other => DbValue::Json(other.to_string()),
    }
}

/// `source` 의 이름을 자리 표시로 바꾼다. 이름과 값은 꼭 맞아야 한다 — 남는 값은 오타이거나 문장에서 빠진 조건이다.
pub(crate) fn bind(
    dialect: SqlDialect,
    source: &str,
    values: &Map<String, Value>,
) -> Result<Bound, RpcError> {
    let sql = named(dialect, source).map_err(|e| RpcError::invalid_params(e.to_string()))?;
    let names = sql.names();
    if let Some(name) = names.iter().find(|n| !values.contains_key(**n)) {
        return Err(RpcError::invalid_params(format!(
            "the SQL uses `:{name}`, but `params` has no `{name}`"
        )));
    }
    if let Some(name) = values.keys().find(|k| !names.contains(k.as_str())) {
        return Err(RpcError::invalid_params(format!(
            "`params` has `{name}`, but the SQL does not use `:{name}`"
        )));
    }
    Ok(Bound {
        sql,
        values: values.clone(),
    })
}

/// 콘솔: 편집기의 글 전부에서 고른 문장만 값을 채운다. 고르지 않은 문장의 이름에는 값이 없어도 된다. 위치(`range`)는 사람이 적은 글의
/// 것이다.
pub(crate) fn plan_bound(
    dialect: SqlDialect,
    source: &str,
    selected: Option<&[u32]>,
    values: &Map<String, Value>,
) -> Result<Vec<Planned>, RpcError> {
    let sql = named(dialect, source).map_err(|e| RpcError::invalid_params(e.to_string()))?;
    let chosen = |at: usize| selected.is_none_or(|s| s.iter().any(|i| *i as usize == at));
    let used: std::collections::BTreeSet<&str> = sql
        .statements
        .iter()
        .enumerate()
        .filter(|(at, _)| chosen(*at))
        .flat_map(|(_, names)| names.iter().map(String::as_str))
        .collect();
    if let Some(name) = used.iter().find(|n| !values.contains_key(**n)) {
        return Err(RpcError::invalid_params(format!(
            "the SQL uses `:{name}`, but `params` has no `{name}`"
        )));
    }
    if let Some(name) = values.keys().find(|k| !used.contains(k.as_str())) {
        return Err(RpcError::invalid_params(format!(
            "`params` has `{name}`, but the SQL does not use `:{name}`"
        )));
    }
    let mut planned = crate::gate::plan(dialect, &sql.text, selected)?;
    Bound {
        sql,
        values: values.clone(),
    }
    .attach(dialect, source, &mut planned);
    let written = pw_db_sql::split::split(dialect, source);
    for statement in &mut planned {
        // 자리 표시는 문장을 더하거나 빼지 않는다.
        let at = written.get(statement.index as usize);
        statement.range = at
            .ok_or_else(|| RpcError::internal("the statements do not match"))?
            .range;
    }
    Ok(planned)
}

/// 고른 문장들이 쓰는 이름(처음 나온 차례). 이름으로 읽을 수 없는 글이면 없다.
pub(crate) fn names_used(
    dialect: SqlDialect,
    source: &str,
    selected: Option<&[u32]>,
) -> Vec<String> {
    let Ok(sql) = named(dialect, source) else {
        return Vec::new();
    };
    let mut names: Vec<String> = Vec::new();
    for (at, used) in sql.statements.into_iter().enumerate() {
        if selected.is_some_and(|s| !s.iter().any(|i| *i as usize == at)) {
            continue;
        }
        for name in used {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

impl Bound {
    /// 바꾼 글([`NamedSql::text`])로 만든 문장들에 값을 단다. `source` 는 사람이 적은 글이다 — 승인 화면은 그 글을 보인다.
    pub fn attach(&self, dialect: SqlDialect, source: &str, planned: &mut [Planned]) {
        let written = pw_db_sql::split::split(dialect, source);
        for statement in planned {
            let at = statement.index as usize;
            statement.params = self
                .sql
                .statements
                .get(at)
                .into_iter()
                .flatten()
                .map(|name| self.values.get(name).map_or(DbValue::Null, db_value))
                .collect();
            statement.written = written.get(at).map(|s| s.text(source).to_owned());
        }
    }

    /// 승인 화면에 보일 값. 값이 없으면 `None`.
    pub fn change(&self) -> Option<PlanChange> {
        (!self.values.is_empty()).then(|| PlanChange::Text {
            label: "Parameters".to_owned(),
            text: self
                .values
                .iter()
                .map(|(name, value)| format!(":{name} = {value}"))
                .collect::<Vec<_>>()
                .join("\n"),
        })
    }
}
