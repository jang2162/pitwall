//! 준비 조건 `[ready]`(22-run-history-plan 「준비 조건」) — 타입과 판정. 있으면 그 구성은 서버다: 사슬이 끝이 아니라 준비를 기다린다
//! (`crate::runs::chain`). 도는 실행을 보고 준비를 가르는 것은 `crate::runs::ready` 다.

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// `timeout` 이 없을 때의 시한.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);
const MIN_TIMEOUT: Duration = Duration::from_secs(1);
const MAX_TIMEOUT: Duration = Duration::from_secs(60 * 60);
/// `log` 정규식의 글자 수 · 컴파일한 크기의 상한(`run_logs` 의 `grep` 과 같다). 저장소가 정하는 글이다.
const MAX_PATTERN_CHARS: usize = 1000;
const PATTERN_SIZE_LIMIT: usize = 1024 * 1024;

/// `[ready]`: marks the configuration as a server and says when it is ready. Configurations that run it first (`before`, a
/// `compound` sequence) go on once it is ready instead of waiting for it to exit. Set exactly one of `port` and `log`. Not
/// for `sql` and `compound`.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ReadyConfig {
    /// Ready once this TCP port accepts connections on the machine the configuration runs on.
    #[serde(default)]
    pub port: Option<u16>,
    /// Ready once a line of the output matches this regular expression (Rust `regex` syntax, up to 1000 characters; terminal
    /// escapes are removed first).
    #[serde(default)]
    pub log: Option<String>,
    /// How long to wait, a whole number with a unit: `500ms`, `30s`, `5m`, `1h`. From `1s` to `1h`; `60s` when left out.
    #[serde(default)]
    pub timeout: Option<String>,
}

/// 준비를 가르는 것.
#[derive(Debug, Clone)]
pub enum ReadyWhen {
    Port(u16),
    Log(regex::Regex),
}

impl ReadyConfig {
    /// 판정에 쓸 꼴로. 틀렸으면 그 까닭(어느 키인가).
    pub fn parse(&self) -> Result<(ReadyWhen, Duration), String> {
        let when = match (self.port, &self.log) {
            (Some(0), None) => {
                return Err("ready.port must be a port number from 1 to 65535".into());
            }
            (Some(port), None) => ReadyWhen::Port(port),
            (None, Some(pattern)) => ReadyWhen::Log(pattern_of(pattern)?),
            _ => return Err("ready needs exactly one of `port` and `log`".to_owned()),
        };
        let timeout = match &self.timeout {
            None => DEFAULT_TIMEOUT,
            Some(text) => duration(text)
                .filter(|d| (MIN_TIMEOUT..=MAX_TIMEOUT).contains(d))
                .ok_or(
                    "ready.timeout must be a whole number with a unit (`ms`, `s`, `m`, `h`) from `1s` to `1h`",
                )?,
        };
        Ok((when, timeout))
    }
}

fn pattern_of(pattern: &str) -> Result<regex::Regex, String> {
    if pattern.is_empty() {
        return Err("ready.log is empty".to_owned());
    }
    if pattern.chars().count() > MAX_PATTERN_CHARS {
        return Err(format!(
            "ready.log must be at most {MAX_PATTERN_CHARS} characters"
        ));
    }
    regex::RegexBuilder::new(pattern)
        .size_limit(PATTERN_SIZE_LIMIT)
        .build()
        // 정규식 오류 글은 그 글을 그대로 싣는다 — 까닭에는 파일 내용을 싣지 않는다(`read` 의 규칙).
        .map_err(|_| "ready.log is not a valid regular expression".to_owned())
}

pub(super) fn duration(text: &str) -> Option<Duration> {
    let unit = text.find(|c: char| !c.is_ascii_digit())?;
    let n: u64 = text[..unit].parse().ok()?;
    let millis = match &text[unit..] {
        "ms" => 1,
        "s" => 1000,
        "m" => 60 * 1000,
        "h" => 60 * 60 * 1000,
        _ => return None,
    };
    n.checked_mul(millis).map(Duration::from_millis)
}
