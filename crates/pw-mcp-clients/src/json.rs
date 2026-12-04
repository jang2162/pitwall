//! JSON 설정 파일(`~/.claude.json` · `.mcp.json` · `~/.cursor/mcp.json`)의 `mcpServers.<이름>` 하나만 고치는 편집기.
//!
//! 파일을 값으로 읽어 다시 쓰지 않는다 — 원문에서 그 멤버의 바이트 자리를 찾아 그 자리만 바꾼다. 그래서 다른 키의 순서 · 들여쓰기 ·
//! 숫자 표기(`1.0` · `1e3`) · 이스케이프가 그대로 남는다(19-v1-plan V1-23 「통째 쓰기 금지」). 새로 쓰는 멤버의 들여쓰기는 이웃
//! 멤버를 따른다.
//!
//! 엄격한 JSON 만 고친다 — `serde_json` 이 읽지 못하는 파일(주석 · 끝의 쉼표 등)은 [`JsonEditError::Unreadable`] 이고 쓰지 않는다.
//! 엄격한 JSON 인 것을 먼저 확인하므로 아래의 훑기는 문법 오류를 다루지 않는다.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::Value;

/// 고칠 수 없는 파일.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonEditError {
    /// JSON 으로 읽히지 않는다(까닭은 `serde_json` 의 글).
    Unreadable(String),
    /// 최상위나 `mcpServers` 가 객체가 아니다.
    NotAnObject(&'static str),
}

/// 원문과 그 위의 훑은 자리.
pub struct JsonDoc<'a> {
    text: &'a str,
    /// 앞의 BOM 을 뺀 몸이 시작하는 자리.
    body: usize,
    root: Option<Obj>,
}

#[derive(Debug, Clone)]
struct Obj {
    /// `{` 의 자리.
    open: usize,
    /// `}` 의 자리.
    close: usize,
    members: Vec<Member>,
}

#[derive(Debug, Clone)]
struct Member {
    key: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
    /// 값이 객체면 그 자리.
    object: Option<Obj>,
}

/// 들여쓰기 한 칸을 모를 때.
const DEFAULT_UNIT: &str = "  ";

impl<'a> JsonDoc<'a> {
    /// 읽는다. 빈 파일(공백만)은 빈 객체로 본다.
    pub fn parse(text: &'a str) -> Result<Self, JsonEditError> {
        let body = if text.starts_with('\u{feff}') { 3 } else { 0 };
        if text[body..].trim().is_empty() {
            return Ok(Self {
                text,
                body,
                root: None,
            });
        }
        let value: Value = serde_json::from_str(&text[body..])
            .map_err(|e| JsonEditError::Unreadable(e.to_string()))?;
        if !value.is_object() {
            return Err(JsonEditError::NotAnObject("the top level"));
        }
        let mut scan = Scan {
            b: text.as_bytes(),
            i: body,
            text,
        };
        scan.ws();
        let root = scan.object();
        Ok(Self {
            text,
            body,
            root: Some(root),
        })
    }

    /// `mcpServers.<name>` 의 값. 없으면 `None`.
    pub fn server(&self, name: &str) -> Result<Option<Value>, JsonEditError> {
        let Some(servers) = self.servers()? else {
            return Ok(None);
        };
        Ok(last(&servers.members, name).map(|m| {
            serde_json::from_str(&self.text[m.value_start..m.value_end])
                .expect("the file was checked as JSON")
        }))
    }

    /// `mcpServers.<name>` 을 `value` 로 둔(없으면 더한) 새 원문. `value` 의 필드 차례가 그대로 쓰인다(`serde_json::Value` 는
    /// 키를 정렬하므로 순서를 지키려면 struct 를 넘긴다).
    pub fn set_server(&self, name: &str, value: &impl Serialize) -> Result<String, JsonEditError> {
        let servers = BTreeMap::from([(name, value)]);
        let Some(root) = &self.root else {
            // 빈 파일: 새로 쓴다.
            let doc = BTreeMap::from([("mcpServers", &servers)]);
            return Ok(format!(
                "{}{}\n",
                &self.text[..self.body],
                render(&doc, "", DEFAULT_UNIT)
            ));
        };
        let unit = self.unit();
        match self.servers()? {
            None => Ok(self.insert(root, "mcpServers", &servers, &unit)),
            Some(servers) => match last(&servers.members, name) {
                Some(m) => {
                    let rendered = if self.inline(&servers) {
                        compact(value)
                    } else {
                        render(value, &self.line_indent(m.key_start), &unit)
                    };
                    Ok(splice(self.text, m.value_start..m.value_end, &rendered))
                }
                None => Ok(self.insert(&servers, name, value, &unit)),
            },
        }
    }

    /// `mcpServers.<name>` 을 지운 새 원문. 없으면 `None`. 다른 멤버 · 빈 `mcpServers` 는 남긴다.
    pub fn remove_server(&self, name: &str) -> Result<Option<String>, JsonEditError> {
        let Some(servers) = self.servers()? else {
            return Ok(None);
        };
        let members = &servers.members;
        let Some(j) = members.iter().rposition(|m| m.key == name) else {
            return Ok(None);
        };
        let range = if members.len() == 1 {
            servers.open + 1..servers.close
        } else if j > 0 {
            members[j - 1].value_end..members[j].value_end
        } else {
            members[0].key_start..members[1].key_start
        };
        Ok(Some(splice(self.text, range, "")))
    }

    fn servers(&self) -> Result<Option<Obj>, JsonEditError> {
        let Some(root) = &self.root else {
            return Ok(None);
        };
        match last(&root.members, "mcpServers") {
            None => Ok(None),
            Some(m) => match &m.object {
                Some(o) => Ok(Some(o.clone())),
                None => Err(JsonEditError::NotAnObject("mcpServers")),
            },
        }
    }

    /// 객체 끝에 멤버 하나를 더한 원문.
    fn insert(&self, obj: &Obj, key: &str, value: &impl Serialize, unit: &str) -> String {
        let key_text = serde_json::to_string(key).expect("a string serializes");
        if self.inline(obj) {
            let text = format!("{key_text}: {}", compact(value));
            return match obj.members.last() {
                Some(m) => splice(self.text, m.value_end..m.value_end, &format!(", {text}")),
                None => splice(self.text, obj.open + 1..obj.close, &text),
            };
        }
        match obj.members.last() {
            Some(m) => {
                let indent = self.line_indent(m.key_start);
                let text = format!(",\n{indent}{key_text}: {}", render(value, &indent, unit));
                splice(self.text, m.value_end..m.value_end, &text)
            }
            None => {
                let outer = self.line_indent(obj.open);
                let indent = format!("{outer}{unit}");
                let text = format!(
                    "\n{indent}{key_text}: {}\n{outer}",
                    render(value, &indent, unit)
                );
                splice(self.text, obj.open + 1..obj.close, &text)
            }
        }
    }

    /// 한 줄로 쓴 객체인가 — 멤버가 있고 `{` 와 `}` 사이에 줄바꿈이 없다. 빈 객체는 여러 줄로 연다(파일 전체가 한 줄이면 빼고).
    fn inline(&self, obj: &Obj) -> bool {
        let inside = &self.text[obj.open..obj.close];
        if obj.members.is_empty() {
            return !self.text[self.body..].trim_end().contains('\n');
        }
        !inside.contains('\n')
    }

    /// `pos` 가 든 줄의 앞 공백.
    fn line_indent(&self, pos: usize) -> String {
        let start = self.text[..pos].rfind('\n').map_or(self.body, |n| n + 1);
        self.text[start..]
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .collect()
    }

    /// 들여쓰기 한 칸 — 최상위 첫 멤버의 앞 공백. 한 줄 파일 · 빈 객체면 두 칸.
    fn unit(&self) -> String {
        let Some(root) = &self.root else {
            return DEFAULT_UNIT.to_owned();
        };
        match root.members.first() {
            Some(m) if self.text[root.open..m.key_start].contains('\n') => {
                let indent = self.line_indent(m.key_start);
                let outer = self.line_indent(root.open);
                match indent.strip_prefix(&outer) {
                    Some(unit) if !unit.is_empty() => unit.to_owned(),
                    _ => DEFAULT_UNIT.to_owned(),
                }
            }
            _ => DEFAULT_UNIT.to_owned(),
        }
    }
}

fn last<'m>(members: &'m [Member], key: &str) -> Option<&'m Member> {
    // 같은 키가 둘이면 serde_json 처럼 뒤의 것이 이긴다.
    members.iter().rev().find(|m| m.key == key)
}

fn splice(text: &str, range: std::ops::Range<usize>, with: &str) -> String {
    let mut out = String::with_capacity(text.len() + with.len());
    out.push_str(&text[..range.start]);
    out.push_str(with);
    out.push_str(&text[range.end..]);
    out
}

fn compact(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("a value serializes")
}

/// 여러 줄 JSON. 둘째 줄부터 `indent` 를 앞에 붙인다(첫 줄은 키 뒤에 놓인다).
fn render(value: &impl Serialize, indent: &str, unit: &str) -> String {
    let mut out = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(unit.as_bytes());
    let mut ser = serde_json::Serializer::with_formatter(&mut out, formatter);
    value.serialize(&mut ser).expect("a value serializes");
    let text = String::from_utf8(out).expect("serde_json writes UTF-8");
    text.replace('\n', &format!("\n{indent}"))
}

/// 엄격한 JSON 으로 확인한 원문의 훑기.
struct Scan<'a> {
    text: &'a str,
    b: &'a [u8],
    i: usize,
}

impl Scan<'_> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    /// `{` 에서 시작해 `}` 다음에서 끝난다.
    fn object(&mut self) -> Obj {
        let open = self.i;
        self.i += 1;
        let mut members = Vec::new();
        loop {
            self.ws();
            match self.b[self.i] {
                b'}' => break,
                b',' => {
                    self.i += 1;
                    continue;
                }
                _ => {}
            }
            let key_start = self.i;
            self.string();
            let key: String = serde_json::from_str(&self.text[key_start..self.i])
                .expect("the file was checked as JSON");
            self.ws();
            self.i += 1; // `:`
            self.ws();
            let value_start = self.i;
            let object = if self.b[self.i] == b'{' {
                Some(self.object())
            } else {
                self.value();
                None
            };
            members.push(Member {
                key,
                key_start,
                value_start,
                value_end: self.i,
                object,
            });
        }
        let close = self.i;
        self.i += 1;
        Obj {
            open,
            close,
            members,
        }
    }

    fn string(&mut self) {
        self.i += 1;
        while self.b[self.i] != b'"' {
            if self.b[self.i] == b'\\' {
                self.i += 1;
            }
            self.i += 1;
        }
        self.i += 1;
    }

    /// 객체가 아닌 값 하나(배열은 안의 괄호 · 글자열을 건너뛴다).
    fn value(&mut self) {
        match self.b[self.i] {
            b'"' => self.string(),
            b'[' | b'{' => {
                let mut depth = 0usize;
                loop {
                    match self.b[self.i] {
                        b'"' => {
                            self.string();
                            continue;
                        }
                        b'[' | b'{' => depth += 1,
                        b']' | b'}' => {
                            depth -= 1;
                            if depth == 0 {
                                self.i += 1;
                                return;
                            }
                        }
                        _ => {}
                    }
                    self.i += 1;
                }
            }
            _ => {
                while self.i < self.b.len()
                    && !matches!(
                        self.b[self.i],
                        b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r'
                    )
                {
                    self.i += 1;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[derive(serde::Serialize)]
    struct Entry {
        r#type: &'static str,
        command: &'static str,
        args: [&'static str; 1],
    }

    fn entry() -> Entry {
        Entry {
            r#type: "stdio",
            command: "/opt/pitwall",
            args: ["mcp"],
        }
    }

    /// 다른 키 · 순서 · 숫자 표기 · 이스케이프 · 들여쓰기(네 칸)가 그대로이고 새 멤버만 이웃의 들여쓰기로 더해진다.
    #[test]
    fn adding_keeps_every_other_byte() {
        let before = "{\n    \"numStartups\": 1.50,\n    \"tips\": \"a\\u0041\",\n    \"mcpServers\": {\n        \"other\": { \"command\": \"x\" }\n    },\n    \"z\": [1,2]\n}\n";
        let doc = JsonDoc::parse(before).unwrap();
        let after = doc.set_server("pitwall", &entry()).unwrap();
        assert_eq!(
            after,
            "{\n    \"numStartups\": 1.50,\n    \"tips\": \"a\\u0041\",\n    \"mcpServers\": {\n        \"other\": { \"command\": \"x\" },\n        \"pitwall\": {\n            \"type\": \"stdio\",\n            \"command\": \"/opt/pitwall\",\n            \"args\": [\n                \"mcp\"\n            ]\n        }\n    },\n    \"z\": [1,2]\n}\n"
        );
        // 지우면 원문 그대로다.
        let removed = JsonDoc::parse(&after)
            .unwrap()
            .remove_server("pitwall")
            .unwrap()
            .unwrap();
        assert_eq!(removed, before);
    }

    #[test]
    fn a_missing_servers_object_is_added_at_the_end() {
        let before = "{\n  \"a\": true\n}\n";
        let after = JsonDoc::parse(before)
            .unwrap()
            .set_server("pitwall", &json!({ "command": "p" }))
            .unwrap();
        assert_eq!(
            after,
            "{\n  \"a\": true,\n  \"mcpServers\": {\n    \"pitwall\": {\n      \"command\": \"p\"\n    }\n  }\n}\n"
        );
    }

    #[test]
    fn empty_and_missing_files_get_a_new_document() {
        for before in ["", "\n", "{}", "{}\n"] {
            let after = JsonDoc::parse(before)
                .unwrap()
                .set_server("pitwall", &json!({ "command": "p" }))
                .unwrap();
            let parsed: Value = serde_json::from_str(&after).unwrap();
            assert_eq!(
                parsed,
                json!({ "mcpServers": { "pitwall": { "command": "p" } } }),
                "{before:?}"
            );
        }
    }

    #[test]
    fn an_existing_entry_is_replaced_in_place() {
        let before =
            "{\"mcpServers\": {\"a\": 1, \"pitwall\": {\"command\": \"old\"}, \"b\": 2}, \"x\": 0}";
        let doc = JsonDoc::parse(before).unwrap();
        assert_eq!(
            doc.server("pitwall").unwrap(),
            Some(json!({ "command": "old" }))
        );
        let after = doc
            .set_server("pitwall", &json!({ "command": "new" }))
            .unwrap();
        assert_eq!(
            after,
            "{\"mcpServers\": {\"a\": 1, \"pitwall\": {\"command\":\"new\"}, \"b\": 2}, \"x\": 0}"
        );
    }

    /// 첫 · 가운데 · 끝 · 하나뿐인 멤버를 지운다 — 남은 글이 JSON 이고 다른 멤버가 그대로다.
    #[test]
    fn removing_takes_only_that_member() {
        let cases = [
            (
                "{\"mcpServers\": {\"pitwall\": 1, \"b\": 2}}",
                "{\"mcpServers\": {\"b\": 2}}",
            ),
            (
                "{\"mcpServers\": {\"a\": 1, \"pitwall\": 2, \"b\": 3}}",
                "{\"mcpServers\": {\"a\": 1, \"b\": 3}}",
            ),
            (
                "{\n  \"mcpServers\": {\n    \"a\": 1,\n    \"pitwall\": {\n      \"x\": [1]\n    }\n  }\n}",
                "{\n  \"mcpServers\": {\n    \"a\": 1\n  }\n}",
            ),
            (
                "{\"mcpServers\": {\"pitwall\": 1}, \"k\": 0}",
                "{\"mcpServers\": {}, \"k\": 0}",
            ),
        ];
        for (before, expected) in cases {
            let after = JsonDoc::parse(before)
                .unwrap()
                .remove_server("pitwall")
                .unwrap()
                .unwrap();
            assert_eq!(after, expected);
        }
        assert_eq!(
            JsonDoc::parse("{\"mcpServers\": {\"a\": 1}}")
                .unwrap()
                .remove_server("pitwall")
                .unwrap(),
            None
        );
    }

    /// 키에 이스케이프가 든 글자열 · 값 안의 괄호 · 따옴표를 건너뛴다.
    #[test]
    fn strings_with_braces_and_escapes_do_not_confuse_the_scan() {
        let before =
            "{\"we\\\"ird}\": \"{[\\\"]}\", \"arr\": [{\"a\": \"}\"}], \"mcpServers\": {}}";
        let after = JsonDoc::parse(before)
            .unwrap()
            .set_server("pitwall", &json!(1))
            .unwrap();
        assert_eq!(
            after,
            "{\"we\\\"ird}\": \"{[\\\"]}\", \"arr\": [{\"a\": \"}\"}], \"mcpServers\": {\"pitwall\": 1}}"
        );
    }

    #[test]
    fn non_json_and_wrong_shapes_are_refused() {
        assert!(matches!(
            JsonDoc::parse("{ // comment\n}"),
            Err(JsonEditError::Unreadable(_))
        ));
        assert!(matches!(
            JsonDoc::parse("[]"),
            Err(JsonEditError::NotAnObject(_))
        ));
        let doc = JsonDoc::parse("{\"mcpServers\": []}").unwrap();
        assert!(matches!(
            doc.set_server("pitwall", &json!(1)),
            Err(JsonEditError::NotAnObject("mcpServers"))
        ));
    }

    #[test]
    fn a_byte_order_mark_stays() {
        let before = "\u{feff}{\n\t\"a\": 1\n}";
        let after = JsonDoc::parse(before)
            .unwrap()
            .set_server("pitwall", &json!(1))
            .unwrap();
        assert_eq!(
            after,
            "\u{feff}{\n\t\"a\": 1,\n\t\"mcpServers\": {\n\t\t\"pitwall\": 1\n\t}\n}"
        );
    }
}
