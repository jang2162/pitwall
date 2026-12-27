//! 편집기가 흐름의 글을 고친다(25-flow-plan.md 「편집」). 글이 정본이다 — 칸 하나를 고칠 때 나머지 글(주석, 차례, 빈 줄)은 그대로 둔다.
//!
//! 고친 글은 돌려주기만 한다. 저장은 `flow.save` 가 읽었던 지문과 견줘 한다. 뜻을 모르는 파일(뒤 판의 `schema` · 모르는 칸)은 고치지
//! 않는다.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use toml_edit::{Array, ArrayOfTables, DocumentMut, InlineTable, Item, Table, TableLike};

use crate::file::parse;

/// 요청 하나의 고침 수.
pub const MAX_EDITS: usize = 500;

/// One change to the text of a flow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum FlowEdit {
    /// Set one key of a step, or of the flow itself when `step` is missing. `null` removes it.
    Set {
        #[serde(default)]
        step: Option<String>,
        path: Vec<String>,
        #[specta(type = pw_rpc::JsonValue)]
        value: Value,
    },
    /// Add a step after the others.
    AddStep {
        #[specta(type = pw_rpc::JsonValue)]
        step: Value,
    },
    /// Remove a step and its name in the `needs` of the others. Values taken from it stay, as problems to fix.
    RemoveStep { id: String },
}

/// 고친 글. 뜻을 모르는 파일이면 고치지 않는다.
pub fn apply(text: &str, edits: &[FlowEdit]) -> Result<String, String> {
    if edits.is_empty() {
        return Ok(text.to_owned());
    }
    if edits.len() > MAX_EDITS {
        return Err(format!("at most {MAX_EDITS} changes at a time"));
    }
    if let Err(e) = parse(text)
        && e.is_unknown()
    {
        return Err(format!("the file is not rewritten: {e}"));
    }
    let mut doc: DocumentMut = text
        .parse()
        .map_err(|e: toml_edit::TomlError| e.message().to_owned())?;
    for edit in edits {
        one(&mut doc, edit)?;
    }
    Ok(doc.to_string())
}

fn one(doc: &mut DocumentMut, edit: &FlowEdit) -> Result<(), String> {
    match edit {
        FlowEdit::Set {
            step: None,
            path,
            value,
        } => {
            if path.is_empty() || ["schema", "steps"].contains(&path[0].as_str()) {
                return Err("this key is not changed here".to_owned());
            }
            set(doc.as_table_mut(), path, value, true)
        }
        FlowEdit::Set {
            step: Some(id),
            path,
            value,
        } => {
            if path.is_empty() || ["id", "type"].contains(&path[0].as_str()) {
                return Err("this key is not changed here".to_owned());
            }
            let table = steps(doc)?
                .iter_mut()
                .find(|t| step_id(t) == Some(id))
                .ok_or_else(|| format!("there is no step `{id}`"))?;
            set(table, path, value, false)
        }
        FlowEdit::AddStep { step } => {
            let Value::Object(fields) = step else {
                return Err("a step is a table".to_owned());
            };
            let id = fields.get("id").and_then(Value::as_str).unwrap_or_default();
            let steps = steps(doc)?;
            if id.is_empty() || steps.iter().any(|t| step_id(t) == Some(id)) {
                return Err(format!("a step called `{id}` cannot be added"));
            }
            let mut table = Table::new();
            fill(&mut table, fields)?;
            // 앞 단계와 빈 줄 하나로 떨어지게.
            table.decor_mut().set_prefix("\n");
            steps.push(table);
            Ok(())
        }
        FlowEdit::RemoveStep { id } => {
            let steps = steps(doc)?;
            let at = steps
                .iter()
                .position(|t| step_id(t) == Some(id))
                .ok_or_else(|| format!("there is no step `{id}`"))?;
            steps.remove(at);
            for table in steps.iter_mut() {
                let Some(needs) = table.get_mut("needs").and_then(Item::as_array_mut) else {
                    continue;
                };
                needs.retain(|n| n.as_str() != Some(id));
                if needs.is_empty() {
                    table.remove("needs");
                }
            }
            Ok(())
        }
    }
}

/// 새 표의 칸 차례(문서의 예와 같다). 여기 없는 것은 뒤에 온다.
const ORDER: [&str; 34] = [
    "id",
    "type",
    "name",
    "label",
    "needs",
    "when",
    "connection",
    "access",
    "sql",
    "query",
    "batch",
    "params",
    "expect_rows",
    "flow",
    "inputs",
    "run",
    "profile",
    "host",
    "script",
    "program",
    "args",
    "env",
    "cwd",
    "stdin",
    "output",
    "allow_leading_dash",
    "message",
    "show",
    "pattern",
    "required",
    "default",
    "timeout",
    "retry",
    "idempotent",
];

fn fill(table: &mut Table, fields: &serde_json::Map<String, Value>) -> Result<(), String> {
    let mut fields: Vec<_> = fields.iter().collect();
    fields.sort_by_key(|(key, _)| {
        let known = ORDER.iter().position(|k| k == key);
        known.unwrap_or(ORDER.len())
    });
    for (key, value) in fields {
        table.insert(key, Item::Value(toml(value)?));
    }
    Ok(())
}

fn step_id(table: &Table) -> Option<&str> {
    table.get("id")?.as_str()
}

fn steps(doc: &mut DocumentMut) -> Result<&mut ArrayOfTables, String> {
    let item = doc
        .as_table_mut()
        .entry("steps")
        .or_insert_with(|| Item::ArrayOfTables(ArrayOfTables::new()));
    if item.is_array() {
        // `steps = [{ … }]` 로 적은 파일.
        let list = std::mem::take(item)
            .into_array_of_tables()
            .map_err(|_| "`steps` is not a list of tables".to_owned())?;
        *item = Item::ArrayOfTables(list);
    }
    item.as_array_of_tables_mut()
        .ok_or_else(|| "`steps` is not a list of tables".to_owned())
}

/// 칸 하나. 없는 중간 표는 만들고, 비게 된 표는 지운다. `sections` 면 새 표를 `[머리]` 꼴로 만든다.
fn set(
    table: &mut dyn TableLike,
    path: &[String],
    value: &Value,
    sections: bool,
) -> Result<(), String> {
    let (key, rest) = path.split_first().ok_or("an empty path")?;
    if rest.is_empty() {
        if value.is_null() {
            table.remove(key);
            return Ok(());
        }
        if let (true, Value::Object(fields)) = (sections, value) {
            let mut section = Table::new();
            fill(&mut section, fields)?;
            table.insert(key, Item::Table(section));
            return Ok(());
        }
        let mut new = toml(value)?;
        // 값 뒤의 주석과 앞의 빈칸을 지킨다.
        if let Some(old) = table.get(key).and_then(Item::as_value) {
            *new.decor_mut() = old.decor().clone();
        }
        match table.get_mut(key) {
            Some(item) => *item = Item::Value(new),
            None => {
                table.insert(key, Item::Value(new));
            }
        }
        return Ok(());
    }
    if table.get(key).is_none() {
        if value.is_null() {
            return Ok(());
        }
        let empty = if sections {
            let mut t = Table::new();
            t.set_implicit(true);
            Item::Table(t)
        } else {
            Item::Value(InlineTable::new().into())
        };
        table.insert(key, empty);
    }
    let inner = table
        .get_mut(key)
        .and_then(Item::as_table_like_mut)
        .ok_or_else(|| format!("`{key}` is not a table"))?;
    set(inner, rest, value, sections)?;
    if inner.is_empty() {
        table.remove(key);
    }
    Ok(())
}

fn toml(value: &Value) -> Result<toml_edit::Value, String> {
    Ok(match value {
        Value::Null => return Err("a value is empty".to_owned()),
        Value::Bool(b) => (*b).into(),
        Value::Number(n) => match (n.as_i64(), n.as_f64()) {
            (Some(i), _) => i.into(),
            (None, Some(f)) if f.is_finite() => f.into(),
            _ => return Err("a number is too large".to_owned()),
        },
        Value::String(s) => s.as_str().into(),
        Value::Array(list) => {
            let mut array = Array::new();
            for v in list {
                array.push(toml(v)?);
            }
            array.into()
        }
        Value::Object(fields) => {
            let mut table = InlineTable::new();
            for (key, v) in fields {
                table.insert(key, toml(v)?);
            }
            table.into()
        }
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::file::tests::REISSUE;

    fn set(step: Option<&str>, path: &[&str], value: Value) -> FlowEdit {
        FlowEdit::Set {
            step: step.map(str::to_owned),
            path: path.iter().map(|p| (*p).to_owned()).collect(),
            value,
        }
    }

    /// 앞뒤 글에서 다른 줄만.
    fn changed(before: &str, after: &str) -> (Vec<String>, Vec<String>) {
        let lines = |a: &str, b: &str| {
            a.lines()
                .filter(|l| !b.lines().any(|o| o == *l))
                .map(str::to_owned)
                .collect()
        };
        (lines(before, after), lines(after, before))
    }

    #[test]
    fn one_key_changes_one_line_and_its_comment_stays() {
        let text = REISSUE.replacen(
            "output = \"json\"",
            "output = \"json\"   # keep this comment",
            1,
        );
        let out = apply(&text, &[set(Some("render"), &["output"], json!("text"))]).unwrap();
        let (gone, new) = changed(&text, &out);
        assert_eq!((gone.len(), new.len()), (1, 1), "{out}");
        assert!(new[0].starts_with("output = \"text\"") && new[0].contains("# "));
    }

    #[test]
    fn nested_keys_are_made_and_taken_away() {
        let out = apply(
            REISSUE,
            &[set(Some("failed"), &["params", "region"], json!("kr"))],
        )
        .unwrap();
        assert!(out.contains("region = \"kr\""), "{out}");
        let back = apply(
            &out,
            &[set(Some("failed"), &["params", "region"], Value::Null)],
        )
        .unwrap();
        assert!(!back.contains("region"));
        // 하나뿐이던 것을 지우면 빈 표가 남지 않는다.
        let none = apply(
            REISSUE,
            &[set(Some("failed"), &["params", "month"], Value::Null)],
        )
        .unwrap();
        assert!(
            !none.contains("params = { }") && !none.contains("params = {}"),
            "{none}"
        );
        let input = json!({ "type": "integer", "label": "개수" });
        let out = apply(REISSUE, &[set(None, &["inputs", "count"], input)]).unwrap();
        assert!(out.contains("[inputs.count]\ntype = \"integer\""), "{out}");
        assert!(parse(&out).is_ok(), "{out}");
    }

    #[test]
    fn steps_come_and_go_with_their_place_in_needs() {
        let step = json!({ "id": "check", "type": "confirm", "message": "계속할까요?", "needs": ["render"] });
        let out = apply(
            REISSUE,
            &[
                FlowEdit::AddStep { step: step.clone() },
                set(Some("mark"), &["needs"], json!(["check"])),
            ],
        )
        .unwrap();
        assert!(
            out.contains("[[steps]]\nid = \"check\"\ntype = \"confirm\"\nneeds ="),
            "{out}"
        );
        let flow = parse(&out).unwrap();
        assert_eq!(flow.steps.len(), 4);
        assert_eq!(flow.steps[2].needs, ["check"]);
        assert_eq!(flow.outputs.len(), 1, "{out}");
        assert!(apply(&out, &[FlowEdit::AddStep { step }]).is_err());
        let gone = apply(&out, &[FlowEdit::RemoveStep { id: "check".into() }]).unwrap();
        let flow = parse(&gone).unwrap();
        assert_eq!(flow.steps.len(), 3);
        assert!(flow.steps[2].needs.is_empty());
    }

    /// 여러 줄 SQL, 따옴표, 역슬래시, 한글이 그대로 돌아온다.
    #[test]
    fn any_text_comes_back_as_it_was() {
        for text in [
            "select 1\nfrom \"t\"\nwhere a = '''x'''",
            "역슬래시 \\ 와 \"\"\" 와 '\t'",
            "끝의 줄바꿈\n",
            "\n앞의 줄바꿈",
            "\r\n",
            "${steps.a.rows} # 주석 아님",
        ] {
            let out = apply(REISSUE, &[set(Some("failed"), &["sql"], json!(text))]).unwrap();
            let table: toml::Table = out.parse().unwrap();
            assert_eq!(table["steps"][0]["sql"].as_str(), Some(text), "{out}");
        }
    }

    #[test]
    fn a_file_with_unknown_meaning_and_fixed_keys_are_left_alone() {
        let edit = [set(None, &["name"], json!("새 이름"))];
        for text in [
            REISSUE.replacen("schema = 1", "schema = 2", 1),
            REISSUE.replacen("[[steps]]", "[[steps]]\nforeach = \"x\"", 1),
        ] {
            assert!(apply(&text, &edit).unwrap_err().contains("not rewritten"));
        }
        for bad in [
            set(None, &["schema"], json!(2)),
            set(None, &["steps"], json!([])),
            set(Some("failed"), &["id"], json!("x")),
            set(Some("failed"), &["type"], json!("command")),
            set(Some("nope"), &["name"], json!("x")),
            set(Some("failed"), &[], json!("x")),
        ] {
            assert!(
                apply(REISSUE, std::slice::from_ref(&bad)).is_err(),
                "{bad:?}"
            );
        }
        // 고칠 것이 없으면 글이 그대로다.
        assert_eq!(apply(REISSUE, &[]).unwrap(), REISSUE);
    }
}
