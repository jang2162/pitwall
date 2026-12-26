//! 저장한 쿼리 `.pitwall/queries/<id>.sql`(25-flow-plan.md 「저장한 쿼리」).
//!
//! 머리의 주석 줄만 읽는다 — 첫 SQL 뒤의 `-- @…` 는 그냥 주석이다. SQL 은 파일 전체 그대로다(주석은 서버가 지나친다).

use serde::{Deserialize, Serialize};

use crate::file::InputKind;
use crate::value::has_reference;

/// A saved query.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SavedQuery {
    pub id: String,
    /// `@name`, or the id.
    pub name: String,
    /// `@connection`: the connection it was written for.
    pub connection: Option<String>,
    /// `@param` lines in the order written.
    pub params: Vec<QueryParam>,
    /// The whole file.
    pub sql: String,
    /// Header lines Pitwall does not know. They are kept as they are.
    pub unknown: Vec<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct QueryParam {
    pub name: String,
    pub kind: InputKind,
}

fn kind(text: &str) -> Option<InputKind> {
    Some(match text {
        "text" | "string" | "date" | "timestamp" | "uuid" | "json" => InputKind::String,
        "integer" | "int" | "bigint" => InputKind::Integer,
        "number" | "numeric" | "decimal" | "float" => InputKind::Number,
        "boolean" | "bool" => InputKind::Boolean,
        _ => return None,
    })
}

pub fn parse(id: &str, text: &str) -> Result<SavedQuery, String> {
    if has_reference(text) {
        return Err(
            "a saved query cannot contain `${…}`; use a parameter such as `:month`".to_owned(),
        );
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut query = SavedQuery {
        id: id.to_owned(),
        name: id.to_owned(),
        connection: None,
        params: Vec::new(),
        sql: text.to_owned(),
        unknown: Vec::new(),
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some(comment) = line.strip_prefix("--") else {
            break;
        };
        let Some(tag) = comment.trim().strip_prefix('@') else {
            continue;
        };
        let (key, rest) = tag.split_once(char::is_whitespace).unwrap_or((tag, ""));
        let rest = rest.trim();
        match key {
            "name" if !rest.is_empty() => rest.clone_into(&mut query.name),
            "connection" if !rest.is_empty() => query.connection = Some(rest.to_owned()),
            "param" => {
                let mut words = rest.split_whitespace();
                let (Some(name), Some(kind)) = (words.next(), words.next().and_then(kind)) else {
                    return Err(format!(
                        "`-- @{tag}` is not a parameter; write `-- @param <name> <text|integer|number|boolean>`"
                    ));
                };
                if query.params.iter().any(|p| p.name == name) {
                    return Err(format!("the parameter `{name}` is declared twice"));
                }
                query.params.push(QueryParam {
                    name: name.to_owned(),
                    kind,
                });
            }
            _ => query.unknown.push(line.to_owned()),
        }
    }
    Ok(query)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_header_is_read_and_the_file_is_the_sql() {
        let text = "-- @name 실패한 청구서\n-- @connection local-pg\n-- @param month text\n-- @owner 팀\n\n\
                    select id from invoices where month = :month; -- @param no\n";
        let q = parse("failed-invoices", text).unwrap();
        assert_eq!(q.name, "실패한 청구서");
        assert_eq!(q.connection.as_deref(), Some("local-pg"));
        assert_eq!(
            q.params,
            [QueryParam {
                name: "month".into(),
                kind: InputKind::String
            }]
        );
        assert_eq!(q.unknown, ["-- @owner 팀"]);
        assert_eq!(q.sql, text);
        assert_eq!(parse("plain", "select 1").unwrap().name, "plain");
    }

    #[test]
    fn a_broken_parameter_line_and_a_reference_are_refused() {
        for bad in [
            "-- @param month\nselect 1",
            "-- @param month money\nselect 1",
            "-- @param a text\n-- @param a integer\nselect 1",
            "select ${inputs.month}",
            "select 1 -- $${x}",
        ] {
            assert!(parse("q", bad).is_err(), "{bad}");
        }
    }
}
