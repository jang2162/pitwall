//! 멈춘 곳부터 잇기의 규칙(25-flow-plan.md 「이어서 하기」). 무엇을 이을 수 있고 무엇이 막는지는 이 파일에만 있다 — 잇는 길은
//! [`crate::host::Flows`] 다.
//!
//! - 끝난 단계는 다시 하지 않고 그 결과를 쓴다. 그래서 **끝난 단계는 그때 그대로여야 한다**: 단계의 글, 저장한 쿼리, 실행 구성, 푼 연결과
//!   서버, 운영 표시. 하나라도 다르면 막는다 — 옛 DB 의 결과가 새 DB 의 쓰기로 가지 않게.
//! - 남은 단계만 바뀌었으면 무엇이 바뀌었는지 보이고 묻는다. 승인은 늘 새로 받는다.
//! - 되었는지 모르는 단계는 사람이 「실행되지 않았다」 고 확인해야 다시 한다.
//! - 결과는 메모리에만 있고 실행 하나는 한 번만 잇는다.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use pw_run::config::shown::is_secret_name;

use crate::file::Step;
use crate::run::{Done, weight};
use crate::value::{Reference, Scope};

/// 모든 흐름의 앞 결과를 합친 상한(바이트, 어림). 넘으면 오래된 것부터 버린다.
pub const MAX_KEPT: usize = 64 << 20;

/// 단계의 자리(`바깥/안`)마다 그 내용의 지문.
pub type Prints = BTreeMap<String, String>;

/// 도는 동안 모으는, 끝난 단계의 결과.
#[derive(Debug, Clone, Default)]
pub struct Collected {
    pub done: Done,
    bytes: usize,
    /// 상한을 넘어 버렸다 — 이 실행은 이을 수 없다.
    over: bool,
}

fn under(path: &str, outer: &str) -> bool {
    path.strip_prefix(outer).is_some_and(|r| r.starts_with('/'))
}

impl Collected {
    pub fn of(done: Done) -> Self {
        Self {
            bytes: done.values().flatten().map(weight).sum(),
            done,
            over: false,
        }
    }

    /// 끝났거나 건너뛴 단계. 흐름 단계가 끝나면 그 안의 결과는 필요 없다.
    pub fn add(&mut self, path: String, value: Option<Value>) {
        if self.over {
            return;
        }
        let inner: Vec<String> = self
            .done
            .keys()
            .filter(|p| under(p, &path))
            .cloned()
            .collect();
        for path in inner {
            self.bytes -= self.done.remove(&path).flatten().as_ref().map_or(0, weight);
        }
        self.bytes += value.as_ref().map_or(0, weight);
        self.done.insert(path, value);
        if self.bytes > MAX_KEPT {
            *self = Self {
                over: true,
                ..Self::default()
            };
        }
    }
}

/// 실패하거나 멈춘 실행의 앞 결과.
#[derive(Debug, Clone)]
pub struct Kept {
    pub done: Done,
    pub bytes: usize,
    pub prints: Prints,
    pub inputs: Map<String, Value>,
    /// 되었는지 모르는 단계.
    pub unknown: Option<String>,
    /// 끝난 때(Unix 밀리초).
    pub ended_at: u64,
}

impl Kept {
    /// 이을 것이 없으면 `None`.
    pub fn new(
        collected: Collected,
        prints: Prints,
        inputs: Map<String, Value>,
        unknown: Option<String>,
        ended_at: u64,
    ) -> Option<Self> {
        (!collected.over && !collected.done.is_empty()).then_some(Self {
            done: collected.done,
            bytes: collected.bytes,
            prints,
            inputs,
            unknown,
            ended_at,
        })
    }

    /// 지금의 내용과 견준다.
    pub fn compare(&self, now: &Prints) -> Compared {
        let done = |path: &str| self.done.keys().any(|d| d == path || under(path, d));
        // 안쪽 단계가 끝났으면 그것을 부르는 단계(입력, 부르는 흐름)도 그대로여야 한다.
        let calls_done = |path: &str| self.done.keys().any(|d| under(d, path));
        let all: BTreeSet<&String> = self.prints.keys().chain(now.keys()).collect();
        let mut out = Compared::default();
        for path in all {
            let (before, after) = (self.prints.get(path), now.get(path));
            if before == after {
                continue;
            }
            if done(path) || calls_done(path) {
                out.done_changed.push(path.clone());
            } else if after.is_some() {
                out.changed.push(path.clone());
            } else {
                out.removed.push(path.clone());
            }
        }
        out
    }
}

/// [`Kept::compare`] 의 답.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Compared {
    /// 끝난 단계인데 달라졌다 — 이을 수 없다.
    pub done_changed: Vec<String>,
    /// 남은 단계 가운데 달라졌거나 새로 생긴 것.
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

/// 확인 창에 보이는 값 하나의 상한(바이트). 넘으면 앞부분만 준다.
const VALUE_BYTES: usize = 64 << 10;
/// 확인 창 하나에 싣는 값을 모두 합친 상한. 넘은 뒤의 값은 길이만 준다.
const VALUES_BYTES: usize = 1 << 20;

/// What a value written in a remaining step is filled with, as the finished steps gave it. Kept in memory only.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FlowKnownValue {
    /// The step that uses it, `outer/inner` inside a called flow.
    pub step: String,
    /// As written: `${steps.<id>.…}` or `${inputs.<name>}`.
    pub written: String,
    /// The beginning of the value. Text as it is, anything else as JSON. Empty when `hidden`.
    pub text: String,
    /// Characters of the whole value. More than `text` has when only its beginning is given.
    pub length: u32,
    /// It goes into an environment variable whose name says it is a secret.
    pub hidden: bool,
}

/// [`FlowKnownValue`] 를 모은다.
#[derive(Default)]
pub struct KnownValues {
    pub list: Vec<FlowKnownValue>,
    bytes: usize,
}

impl KnownValues {
    /// 이 단계의 칸들 가운데 사람이 아직 보지 못한 값이고 지금 아는 것. 앞으로 돌 단계의 결과와 `item` 은 모른다.
    pub fn add(&mut self, path: &str, step: &Step, scope: &Scope<'_>) {
        let from = self.list.len();
        for (env, template) in step.templates() {
            let secret = env.is_some_and(is_secret_name);
            for reference in template.references() {
                let seen = match reference {
                    Reference::Input(name) => !scope.unseen.contains(name),
                    Reference::Step { .. } => false,
                    Reference::Item(_) => true,
                };
                let Some(value) = (!seen).then(|| scope.get(reference).ok()).flatten() else {
                    continue;
                };
                let written = reference.to_string();
                let known = self.list[from..].iter_mut().find(|v| v.written == written);
                if let Some(known) = known {
                    if secret {
                        known.hidden = true;
                        known.text.clear();
                    }
                    continue;
                }
                let whole = match value {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                let room = VALUE_BYTES.min(VALUES_BYTES - self.bytes);
                let text = if secret { "" } else { beginning(&whole, room) };
                self.bytes += text.len();
                self.list.push(FlowKnownValue {
                    step: path.to_owned(),
                    written,
                    length: u32::try_from(whole.chars().count()).unwrap_or(u32::MAX),
                    text: text.to_owned(),
                    hidden: secret,
                });
            }
        }
    }
}

fn beginning(text: &str, max: usize) -> &str {
    let end = (0..=text.len().min(max))
        .rev()
        .find(|i| text.is_char_boundary(*i))
        .unwrap_or(0);
    &text[..end]
}

/// Why a flow cannot go on from where it stopped.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum FlowResumeProblem {
    /// Its results are gone: it was resumed or run again, the project was closed, or newer results took the room.
    Gone,
    /// Steps that finished (`steps`) are not what they were, or use another connection or server.
    DoneChanged,
    /// The flow cannot run as it is now (`message`).
    CannotRun,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn prints(list: &[(&str, &str)]) -> Prints {
        list.iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    fn kept(done: &[&str], before: &[(&str, &str)]) -> Kept {
        let mut c = Collected::default();
        for path in done {
            c.add((*path).to_owned(), Some(json!({ "rows": [] })));
        }
        Kept::new(c, prints(before), Map::new(), None, 0).unwrap()
    }

    #[test]
    fn a_finished_step_must_be_what_it_was_and_the_rest_may_change() {
        let k = kept(&["a"], &[("a", "1"), ("b", "1"), ("c", "1")]);
        assert_eq!(k.compare(&k.prints), Compared::default());
        let now = k.compare(&prints(&[("a", "1"), ("b", "2"), ("d", "1")]));
        assert_eq!(now.done_changed, Vec::<String>::new());
        assert_eq!(
            (now.changed, now.removed),
            (vec!["b".into(), "d".into()], vec!["c".into()])
        );
        for now in [prints(&[("a", "2")]), prints(&[("b", "1")])] {
            assert_eq!(k.compare(&now).done_changed, ["a"]);
        }
    }

    #[test]
    fn a_called_flow_counts_as_finished_with_everything_inside_it() {
        let before = [
            ("call", "1"),
            ("call/x", "1"),
            ("call/y", "1"),
            ("callx", "1"),
        ];
        let change = |path: &str| {
            let mut now = prints(&before);
            now.insert(path.to_owned(), "2".to_owned());
            now
        };
        // 다 끝난 흐름 단계는 안의 어느 것도 달라지면 안 된다.
        let whole = kept(&["call"], &before);
        assert_eq!(whole.compare(&change("call/y")).done_changed, ["call/y"]);
        assert_eq!(whole.compare(&change("callx")).changed, ["callx"]);
        // 안쪽 하나만 끝났으면 그것과 그것을 부르는 단계다.
        let part = kept(&["call/x"], &before);
        assert_eq!(part.compare(&change("call")).done_changed, ["call"]);
        assert_eq!(part.compare(&change("call/y")).changed, ["call/y"]);
    }

    /// 비밀 이름의 환경 변수에 드는 값은 다른 칸에도 쓰였어도 내보내지 않는다. 긴 값은 앞부분과 길이다.
    #[test]
    fn known_values_hide_secrets_and_cut_long_ones() {
        let flow = crate::file::parse(
            "schema = 1\nname = \"x\"\n[[steps]]\nid = \"b\"\ntype = \"command\"\nprogram = \"p\"\n\
             args = [\"${steps.a.text}\", \"${steps.a.json.token}\", \"${steps.later.text}\", \"${inputs.seen}\", \"${inputs.filled}\"]\n\
             env = { API_TOKEN = \"${steps.a.json.token}\" }\n",
        )
        .unwrap();
        let long = "가".repeat(VALUE_BYTES);
        let steps = BTreeMap::from([(
            "a".to_owned(),
            json!({ "text": long, "json": { "token": "do-not-show" } }),
        )]);
        let inputs = json!({ "seen": 1, "filled": [1, 2] });
        let mut known = KnownValues::default();
        known.add(
            "c/b",
            &flow.steps[0],
            &Scope {
                inputs: inputs.as_object().unwrap(),
                unseen: &BTreeSet::from(["filled".to_owned()]),
                steps: &steps,
                item: None,
            },
        );
        let got: Vec<_> = known
            .list
            .iter()
            .map(|v| (v.written.as_str(), v.length as usize, v.hidden))
            .collect();
        assert_eq!(
            got,
            [
                ("${steps.a.text}", VALUE_BYTES, false),
                ("${steps.a.json.token}", 11, true),
                ("${inputs.filled}", 5, false)
            ]
        );
        assert!(known.list.iter().all(|v| v.step == "c/b"));
        assert_eq!(known.list[1].text, "");
        assert_eq!(known.list[2].text, "[1,2]");
        let shown = &known.list[0].text;
        assert!(long.starts_with(shown.as_str()) && shown.len() > VALUE_BYTES - 4);
        assert!(shown.len() <= VALUE_BYTES);
    }

    #[test]
    fn a_finished_flow_step_replaces_what_was_inside_and_too_much_is_not_kept() {
        let mut c = Collected::default();
        c.add("call/x".into(), Some(json!("a")));
        c.add("call/z".into(), None);
        c.add("call".into(), Some(json!("b")));
        assert_eq!(c.done.keys().collect::<Vec<_>>(), ["call"]);
        assert_eq!(c.bytes, weight(&json!("b")));
        c.add("big".into(), Some(Value::String("x".repeat(MAX_KEPT))));
        c.add("small".into(), Some(json!(1)));
        assert!(Kept::new(c, Prints::new(), Map::new(), None, 0).is_none());
    }
}
