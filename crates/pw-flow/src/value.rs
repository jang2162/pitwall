//! 값의 자리 `${…}` 를 읽고 푼다(25-flow-plan.md 「값」).
//!
//! **푼 값은 다시 읽지 않는다** — 앞 단계의 결과에 `${…}` 라는 글자가 있어도 글자다.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

/// 값 하나를 가리키는 것.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Reference {
    Input(String),
    Step {
        id: String,
        path: Vec<String>,
    },
    /// `batch` 의 지금 항목.
    Item(Vec<String>),
}

impl std::fmt::Display for Reference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Input(name) => write!(f, "${{inputs.{name}}}"),
            Self::Step { id, path } => write!(f, "${{steps.{id}.{}}}", path.join(".")),
            Self::Item(path) if path.is_empty() => f.write_str("${item}"),
            Self::Item(path) => write!(f, "${{item.{}}}", path.join(".")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Part {
    Text(String),
    Value(Reference),
}

/// 값의 자리가 든 글.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Template(Vec<Part>);

/// 글에 값의 자리가 있는가(글자 그대로의 `$${` 도 센다). 값을 넣을 수 없는 칸은 이것이 참이면 거절한다.
pub fn has_reference(text: &str) -> bool {
    text.contains("${")
}

fn name(text: &str) -> bool {
    !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
}

fn reference(body: &str) -> Result<Reference, String> {
    let wrong = || {
        format!(
            "`${{{body}}}` is not a value; use `${{inputs.name}}`, `${{steps.id.rows}}` or `${{item.name}}` \
             (write `$${{` for the characters themselves)"
        )
    };
    let mut parts = body.split('.').map(str::to_owned);
    let root = parts.next().unwrap_or_default();
    let rest: Vec<String> = parts.collect();
    if rest.iter().any(|p| !name(p)) {
        return Err(wrong());
    }
    match (root.as_str(), rest.as_slice()) {
        ("inputs", [input]) => Ok(Reference::Input(input.clone())),
        ("steps", [id, path @ ..]) if !path.is_empty() => Ok(Reference::Step {
            id: id.clone(),
            path: path.to_vec(),
        }),
        ("item", _) => Ok(Reference::Item(rest)),
        _ => Err(wrong()),
    }
}

impl Template {
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut parts = Vec::new();
        let mut plain = String::new();
        let mut rest = text;
        while let Some(at) = rest.find("${") {
            let (before, after) = rest.split_at(at);
            if let Some(kept) = before.strip_suffix('$') {
                plain.push_str(kept);
                plain.push_str("${");
                rest = &after[2..];
                continue;
            }
            plain.push_str(before);
            let Some(end) = after.find('}') else {
                return Err(format!("`{after}` has no closing `}}`"));
            };
            let value = reference(&after[2..end])?;
            if !plain.is_empty() {
                parts.push(Part::Text(std::mem::take(&mut plain)));
            }
            parts.push(Part::Value(value));
            rest = &after[end + 1..];
        }
        plain.push_str(rest);
        if !plain.is_empty() {
            parts.push(Part::Text(plain));
        }
        Ok(Self(parts))
    }

    pub fn references(&self) -> impl Iterator<Item = &Reference> {
        self.0.iter().filter_map(|p| match p {
            Part::Value(r) => Some(r),
            Part::Text(_) => None,
        })
    }

    /// 앞 단계의 결과(`steps` · `item`)가 드는가 — 시작할 때는 모르는 값이다.
    pub fn from_steps(&self) -> bool {
        self.references().any(|r| !matches!(r, Reference::Input(_)))
    }

    /// 시작할 때 사람이 보지 못한 값이 드는가: 앞 단계의 결과이거나, 바깥 흐름이 앞 단계의 결과로 채운 입력이다.
    pub fn unseen(&self, scope: &Scope<'_>) -> bool {
        self.references().any(|r| match r {
            Reference::Input(name) => scope.unseen.contains(name),
            _ => true,
        })
    }

    /// 칸 전체가 값 하나인가. 그러면 꼴이 그대로 간다.
    pub fn whole(&self) -> Option<&Reference> {
        match self.0.as_slice() {
            [Part::Value(r)] => Some(r),
            _ => None,
        }
    }

    pub fn resolve(&self, scope: &Scope<'_>) -> Result<Value, String> {
        if let Some(r) = self.whole() {
            return scope.get(r).cloned();
        }
        let mut out = String::new();
        for part in &self.0 {
            match part {
                Part::Text(t) => out.push_str(t),
                Part::Value(r) => out.push_str(&text(r, scope.get(r)?)?),
            }
        }
        Ok(Value::String(out))
    }

    /// 글자 하나로(인자 · 환경 변수). 목록과 빈 값은 글자가 아니다.
    pub fn resolve_text(&self, scope: &Scope<'_>) -> Result<String, String> {
        match self.whole() {
            Some(r) => text(r, scope.get(r)?),
            None => match self.resolve(scope)? {
                Value::String(s) => Ok(s),
                other => Ok(other.to_string()),
            },
        }
    }

    /// 푼 글의 첫 글자가 값에서 온 `-` 인가 — 프로그램이 옵션으로 읽는다.
    pub fn dash_from_value(&self, scope: &Scope<'_>) -> Result<bool, String> {
        for part in &self.0 {
            let (piece, from_value) = match part {
                Part::Text(t) => (t.clone(), false),
                Part::Value(r) => (text(r, scope.get(r)?)?, true),
            };
            if !piece.is_empty() {
                return Ok(from_value && piece.starts_with('-'));
            }
        }
        Ok(false)
    }
}

/// 파일에 적힌 글.
impl std::fmt::Display for Template {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.iter().try_for_each(|part| match part {
            Part::Text(t) => f.write_str(&t.replace("${", "$${")),
            Part::Value(r) => r.fmt(f),
        })
    }
}

fn text(reference: &Reference, value: &Value) -> Result<String, String> {
    match value {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        Value::Bool(b) => Ok(b.to_string()),
        Value::Null => Err(format!("{reference} is empty (null)")),
        Value::Array(_) | Value::Object(_) => Err(format!(
            "{reference} is a list or an object, which cannot be put in text; choose one of its values"
        )),
    }
}

/// 푸는 때의 값들.
#[derive(Debug, Clone, Copy)]
pub struct Scope<'a> {
    pub inputs: &'a Map<String, Value>,
    /// 바깥 흐름이 앞 단계의 결과로 채운 입력들.
    pub unseen: &'a BTreeSet<String>,
    /// 끝난 단계의 결과.
    pub steps: &'a BTreeMap<String, Value>,
    pub item: Option<&'a Value>,
}

impl<'a> Scope<'a> {
    pub fn get(&self, reference: &Reference) -> Result<&'a Value, String> {
        let missing = || format!("{reference} has no value");
        let (mut at, path): (&'a Value, &[String]) = match reference {
            Reference::Input(name) => return self.inputs.get(name).ok_or_else(missing),
            Reference::Step { id, path } => (self.steps.get(id).ok_or_else(missing)?, path),
            Reference::Item(path) => (self.item.ok_or_else(missing)?, path),
        };
        for key in path {
            at = match at {
                Value::Object(map) => map.get(key),
                Value::Array(list) => key.parse::<usize>().ok().and_then(|i| list.get(i)),
                _ => None,
            }
            .ok_or_else(missing)?;
        }
        Ok(at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn with<T>(f: impl FnOnce(&Scope<'_>) -> T) -> T {
        let inputs = json!({"month": "2026-11", "n": 3, "dash": "-rf", "empty": ""});
        let steps = BTreeMap::from([(
            "failed".to_owned(),
            json!({"rows": [{"id": 17, "name": "가 ${inputs.month}", "none": null}], "row_count": 1}),
        )]);
        let item = json!({"id": 9, "path": "-x"});
        f(&Scope {
            inputs: inputs.as_object().unwrap(),
            unseen: &BTreeSet::from(["dash".to_owned()]),
            steps: &steps,
            item: Some(&item),
        })
    }

    fn resolved(text: &str) -> Result<Value, String> {
        with(|s| Template::parse(text)?.resolve(s))
    }

    #[test]
    fn a_whole_field_keeps_the_values_shape_and_text_around_it_makes_text() {
        assert_eq!(resolved("${steps.failed.row_count}").unwrap(), json!(1));
        assert_eq!(
            resolved("${steps.failed.rows}").unwrap()[0]["id"],
            json!(17)
        );
        assert_eq!(resolved("n=${inputs.n}!").unwrap(), json!("n=3!"));
        assert_eq!(resolved("${steps.failed.rows.0.id}").unwrap(), json!(17));
        assert_eq!(resolved("plain").unwrap(), json!("plain"));
    }

    #[test]
    fn a_resolved_value_is_not_read_again() {
        assert_eq!(
            resolved("${steps.failed.rows.0.name}").unwrap(),
            json!("가 ${inputs.month}")
        );
        assert_eq!(
            resolved("<${steps.failed.rows.0.name}>").unwrap(),
            json!("<가 ${inputs.month}>")
        );
    }

    /// 앞 단계의 값은 입력으로 이름을 바꿔도 못 본 값이다.
    #[test]
    fn an_input_filled_from_a_step_counts_as_not_seen() {
        with(|s| {
            let unseen = |t: &str| Template::parse(t).unwrap().unseen(s);
            assert!(unseen("${steps.failed.row_count}") && unseen("a ${inputs.dash}"));
            assert!(!unseen("${inputs.month}") && !unseen("dash"));
        });
    }

    #[test]
    fn the_characters_themselves_can_be_written() {
        assert_eq!(
            resolved("$${inputs.month} ${inputs.month}").unwrap(),
            json!("${inputs.month} 2026-11")
        );
        assert!(has_reference("$${x}"));
    }

    #[test]
    fn what_is_not_a_value_is_refused() {
        for bad in [
            "${}",
            "${month}",
            "${inputs}",
            "${inputs.a.b}",
            "${steps.failed}",
            "${inputs.a b}",
            "${env.HOME}",
            "${inputs.month",
            "${steps..rows}",
        ] {
            assert!(Template::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn missing_and_shapeless_values_are_errors_not_empty_text() {
        for bad in [
            "${inputs.nope}",
            "${steps.gone.rows}",
            "${steps.failed.rows.5.id}",
        ] {
            assert!(resolved(bad).unwrap_err().contains("no value"), "{bad}");
        }
        assert!(
            resolved("a ${steps.failed.rows}")
                .unwrap_err()
                .contains("list")
        );
        assert!(
            resolved("a ${steps.failed.rows.0.none}")
                .unwrap_err()
                .contains("null")
        );
        with(|s| {
            assert!(
                Template::parse("${steps.failed.rows.0.none}")
                    .unwrap()
                    .resolve_text(s)
                    .is_err()
            );
        });
    }

    #[test]
    fn a_leading_dash_counts_only_when_a_value_brought_it() {
        with(|s| {
            let dash = |t: &str| Template::parse(t).unwrap().dash_from_value(s).unwrap();
            assert!(dash("${inputs.dash}"));
            assert!(dash("${inputs.empty}${item.path}"));
            assert!(!dash("--month=${inputs.dash}"));
            assert!(!dash("--month"));
            assert!(!dash("${inputs.month}"));
        });
    }
}
