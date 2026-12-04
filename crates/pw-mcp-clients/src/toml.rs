//! Codex 설정(`~/.codex/config.toml`)의 `[mcp_servers.<이름>]` 하나만 고치는 편집기. `toml_edit` 의 문서로 고쳐 다른 키 · 주석 ·
//! 서식이 그대로 남는다(통째 쓰기 금지 — 19-v1-plan V1-23).

use serde_json::{Value, json};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Table};

/// 고칠 수 없는 파일. 글은 사람에게 보인다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TomlEditError(pub String);

pub struct TomlDoc {
    doc: DocumentMut,
}

const SERVERS: &str = "mcp_servers";

impl TomlDoc {
    pub fn parse(text: &str) -> Result<Self, TomlEditError> {
        let doc = text
            .parse::<DocumentMut>()
            .map_err(|e| TomlEditError(e.to_string()))?;
        if let Some(item) = doc.get(SERVERS)
            && item.as_table_like().is_none()
        {
            return Err(TomlEditError(format!("{SERVERS} is not a table")));
        }
        Ok(Self { doc })
    }

    /// `mcp_servers.<name>` 을 JSON 으로(문자열 · 수 · 불리언 · 배열 · 표만 — 날짜는 글로).
    pub fn server(&self, name: &str) -> Option<Value> {
        let servers = self.doc.get(SERVERS)?.as_table_like()?;
        servers.get(name).map(item_json)
    }

    /// `command` · `args` 로 둔(없으면 더한) 새 원문. 있던 항목의 다른 키(`env` 등)는 지운다 — 다른 항목을 바꾸는 것은 사람이
    /// 「바꾸기」 를 고른 뒤이고 승인 화면에 그 diff 가 보인다.
    pub fn set_server(&self, name: &str, command: &str, args: &[String]) -> String {
        let mut doc = self.doc.clone();
        if doc.get(SERVERS).is_none() {
            let mut servers = Table::new();
            // `[mcp_servers]` 머리를 따로 쓰지 않는다 — `[mcp_servers.pitwall]` 만 생긴다.
            servers.set_implicit(true);
            doc.insert(SERVERS, Item::Table(servers));
        }
        let mut arr = Array::new();
        for a in args {
            arr.push(a.as_str());
        }
        // `mcp_servers = { … }` 나 `mcp_servers.x = …`(점 키) 아래에는 표 머리를 둘 수 없다 — 인라인 표로 더한다.
        let inline_parent =
            doc[SERVERS].is_inline_table() || doc[SERVERS].as_table().is_some_and(Table::is_dotted);
        let servers = doc[SERVERS].as_table_like_mut().expect("checked in parse");
        if inline_parent {
            let mut t = InlineTable::new();
            t.insert("command", command.into());
            t.insert("args", arr.into());
            servers.insert(name, Item::Value(t.into()));
        } else {
            let mut t = Table::new();
            t.insert("command", toml_edit::value(command));
            t.insert("args", toml_edit::value(arr));
            match servers.get_mut(name) {
                // 자리를 지킨다 — 같은 머리 줄 · 앞의 주석이 그대로다.
                Some(Item::Table(old)) => {
                    let decor = old.decor().clone();
                    *old = t;
                    *old.decor_mut() = decor;
                }
                _ => {
                    servers.insert(name, Item::Table(t));
                }
            }
        }
        doc.to_string()
    }

    /// `mcp_servers.<name>` 을 지운 새 원문. 없으면 `None`.
    pub fn remove_server(&self, name: &str) -> Option<String> {
        let mut doc = self.doc.clone();
        let servers = doc.get_mut(SERVERS)?.as_table_like_mut()?;
        servers.remove(name)?;
        Some(doc.to_string())
    }
}

fn item_json(item: &Item) -> Value {
    match item {
        Item::None => Value::Null,
        Item::Value(v) => value_json(v),
        Item::Table(t) => Value::Object(
            t.iter()
                .map(|(k, v)| (k.to_owned(), item_json(v)))
                .collect(),
        ),
        Item::ArrayOfTables(a) => Value::Array(
            a.iter()
                .map(|t| {
                    Value::Object(
                        t.iter()
                            .map(|(k, v)| (k.to_owned(), item_json(v)))
                            .collect(),
                    )
                })
                .collect(),
        ),
    }
}

fn value_json(v: &toml_edit::Value) -> Value {
    use toml_edit::Value as V;
    match v {
        V::String(s) => json!(s.value()),
        V::Integer(i) => json!(i.value()),
        V::Float(f) => json!(f.value()),
        V::Boolean(b) => json!(b.value()),
        V::Datetime(d) => json!(d.value().to_string()),
        V::Array(a) => Value::Array(a.iter().map(value_json).collect()),
        V::InlineTable(t) => Value::Object(
            t.iter()
                .map(|(k, v)| (k.to_owned(), value_json(v)))
                .collect(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args() -> Vec<String> {
        vec!["mcp".to_owned()]
    }

    /// 주석 · 다른 키 · 다른 서버 · 빈 줄이 그대로이고 새 표만 다른 서버 뒤에 더해진다. 지우면 원문 그대로다.
    #[test]
    fn adding_keeps_comments_and_other_keys() {
        let head = "# my codex\nmodel = \"o3\"   # fast\n\n[mcp_servers.other]\ncommand = \"x\"\nargs = [ \"a\" ]\n";
        let tail = "\n[profiles.p]\nmodel = \"y\"\n";
        let before = format!("{head}{tail}");
        let doc = TomlDoc::parse(&before).unwrap();
        assert_eq!(doc.server("pitwall"), None);
        let after = doc.set_server("pitwall", "/opt/pitwall", &args());
        assert_eq!(
            after,
            format!(
                "{head}\n[mcp_servers.pitwall]\ncommand = \"/opt/pitwall\"\nargs = [\"mcp\"]\n{tail}"
            )
        );
        let doc = TomlDoc::parse(&after).unwrap();
        assert_eq!(
            doc.server("pitwall"),
            Some(json!({ "command": "/opt/pitwall", "args": ["mcp"] }))
        );
        assert_eq!(doc.remove_server("pitwall").unwrap(), before);
    }

    #[test]
    fn an_empty_file_gets_only_the_new_table() {
        let after = TomlDoc::parse("")
            .unwrap()
            .set_server("pitwall", "/p", &args());
        assert_eq!(
            after,
            "[mcp_servers.pitwall]\ncommand = \"/p\"\nargs = [\"mcp\"]\n"
        );
    }

    #[test]
    fn an_existing_table_is_replaced_where_it_stands() {
        let before = "a = 1\n\n# ours\n[mcp_servers.pitwall]\ncommand = \"old\"\nenv = { K = \"v\" }\n\n[z]\nb = 2\n";
        let after = TomlDoc::parse(before)
            .unwrap()
            .set_server("pitwall", "/new", &args());
        assert_eq!(
            after,
            "a = 1\n\n# ours\n[mcp_servers.pitwall]\ncommand = \"/new\"\nargs = [\"mcp\"]\n\n[z]\nb = 2\n"
        );
    }

    #[test]
    fn an_inline_servers_table_stays_inline() {
        let before = "mcp_servers = { other = { command = \"x\" } }\n";
        let after = TomlDoc::parse(before)
            .unwrap()
            .set_server("pitwall", "/p", &args());
        let doc = TomlDoc::parse(&after).unwrap();
        assert_eq!(doc.server("other"), Some(json!({ "command": "x" })));
        assert_eq!(
            doc.server("pitwall"),
            Some(json!({ "command": "/p", "args": ["mcp"] }))
        );
        assert!(after.starts_with("mcp_servers = {"), "{after}");
    }

    #[test]
    fn broken_files_are_refused() {
        assert!(TomlDoc::parse("a = ").is_err());
        assert!(TomlDoc::parse("mcp_servers = 3").is_err());
    }
}
