//! `{{name}}` 풀기와 비밀 가리기.
//!
//! 찾는 차례: 파일 변수(`@name = …` — 그 값 안의 `{{…}}` 도 푼다, 깊이 [`MAX_DEPTH`]) → 고른 환경(개인 파일이 공유 파일을 이긴다)
//! → 동적 변수 `{{$timestamp}}`(Unix 초). 그 밖의 `$` 변수(`$processEnv` · `$dotenv` 등 — 기기의 환경 · 파일을 읽는 것)는 받지
//! 않는다. 없는 변수는 오류이고 글에는 이름만 싣는다.
//!
//! 개인 환경 파일에서 온 값을 쓰면 그 값을 [`Redactor`] 에 넣는다 — Host 는 돌려주는 모든 글(응답 머리 · 본문 · 보낸 URL · 오류)을
//! 가린 뒤에 내보낸다. 파일 변수가 비밀을 품으면 그 변수를 거친 글에도 비밀이 그대로 들어 있으므로 같은 값으로 가려진다.

use std::collections::BTreeMap;

use crate::env::Environment;
use crate::parse::{FileVar, is_var_name};

/// 파일 변수가 다른 변수를 품는 깊이의 상한(서로 가리키는 변수를 끊는다).
pub const MAX_DEPTH: usize = 8;
/// 가린 자리에 들어가는 글.
pub const MASK: &str = "••••••";

/// 변수를 풀지 못한 까닭(이름만).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VarError(pub String);

/// 비밀 값 목록. [`Self::redact`] 가 글에서 그 값을 [`MASK`] 로 바꾼다.
#[derive(Debug, Clone, Default)]
pub struct Redactor {
    secrets: Vec<String>,
}

impl Redactor {
    /// 비밀 하나. 서버가 되돌려 준 글 · 보낸 URL · 오류에는 다른 꼴로 다시 나올 수 있어(V1-26 리뷰 F2) 그 꼴들도 함께 넣는다:
    /// 퍼센트 인코딩(대문자 · 소문자 16진, 공백 `+`, URL 파서가 경로 · 쿼리에 넣는 꼴), JSON 문자열 이스케이프(`\/` 포함), base64(표준 · URL 꼴 — 다른 글 가운데 실린
    /// 경우도, [`base64_runs`]). 짧은 값(한두 글자)도 가린다 — 응답의 같은 글이 함께 가려질 수 있지만 비밀을 드러내지 않는 쪽을
    /// 고른다. 잡지 못하는 꼴: 그 밖의 변환(해시 · 다른 인코딩 · 대소문자를 바꾼 글).
    pub fn add(&mut self, secret: &str) {
        if secret.is_empty() {
            return;
        }
        let encoded = percent_encode(secret);
        let lower = lower_hex(&encoded);
        let mut forms = vec![
            secret.to_owned(),
            encoded.replace("%20", "+"),
            lower.replace("%20", "+"),
            encoded,
            lower,
            secret.replace('/', "\\/"),
        ];
        if let Ok(json) = serde_json::to_string(secret) {
            forms.push(json[1..json.len() - 1].to_owned());
            forms.push(json[1..json.len() - 1].replace('/', "\\/"));
        }
        // URL 파서가 쿼리 · 경로에 넣을 때의 꼴 — 공백 · `"` · `<` 등만 인코딩하고 `/` `+` `=` 는 그대로 둔다.
        if let Ok(u) = url::Url::parse(&format!("http://h/{secret}?{secret}")) {
            let path = u.path().trim_start_matches('/');
            // 경로의 `?` · `#` 는 쿼리 · 조각으로 갈려 그 꼴이 아니다 — 쿼리만 쓴다.
            if !secret.contains(['?', '#']) {
                forms.push(path.to_owned());
                forms.push(lower_hex(path));
            }
            if let Some(q) = u.query() {
                forms.push(q.to_owned());
                forms.push(lower_hex(q));
            }
        }
        forms.extend(base64_runs(secret.as_bytes()));
        for s in forms {
            if !s.is_empty() && !self.secrets.contains(&s) {
                self.secrets.push(s);
            }
        }
        // 긴 것부터 — 한 비밀이 다른 비밀을 품어도 긴 쪽이 통째로 가려진다.
        self.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }

    pub fn is_empty(&self) -> bool {
        self.secrets.is_empty()
    }

    pub fn redact(&self, text: &str) -> String {
        let mut out = text.to_owned();
        for secret in &self.secrets {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), MASK);
            }
        }
        out
    }
}

/// RFC 3986 의 unreserved 밖 바이트를 모두 `%XX` 로.
fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `%XX` 의 16진을 소문자로.
fn lower_hex(encoded: &str) -> String {
    let mut out = String::with_capacity(encoded.len());
    let mut hex = 0;
    for c in encoded.chars() {
        if c == '%' {
            hex = 2;
            out.push(c);
        } else if hex > 0 {
            hex -= 1;
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// base64(패딩 없이).
fn base64(bytes: &[u8]) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(char::from(B64[(n >> (18 - 6 * i)) as usize & 63]));
        }
    }
    out
}

/// 비밀 바이트가 base64 글 안 어디에 실려도(앞에 다른 바이트가 0 · 1 · 2개 — 예: `Basic` 의 `user:비밀`) 비밀 바이트만으로 정해지는
/// 글자들. 표준 · URL 꼴 둘. 네 글자 미만이면 넣지 않는다(다른 글을 지나치게 가리지 않게) — 그 둘레의 한두 글자는 가려지지 않는다.
fn base64_runs(secret: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    for k in 0..3usize {
        let mut bytes = vec![0u8; k];
        bytes.extend_from_slice(secret);
        let text = base64(&bytes);
        // 글자 c 는 비트 [6c, 6c+6) — 모두 비밀 바이트 [8k, 8(k+n)) 안이어야 한다.
        let (lo, hi) = (8 * k, 8 * (k + secret.len()));
        let run: String = text
            .chars()
            .enumerate()
            .filter(|(c, _)| 6 * c >= lo && 6 * c + 6 <= hi)
            .map(|(_, ch)| ch)
            .collect();
        if run.len() >= 4 {
            out.push(run.replace('+', "-").replace('/', "_"));
            out.push(run);
        }
    }
    out
}

/// 변수를 푸는 자리: 파일 변수와 고른 환경.
pub struct Scope<'a> {
    file: BTreeMap<&'a str, &'a str>,
    env: &'a Environment,
    now: u64,
}

impl<'a> Scope<'a> {
    pub fn new(vars: &'a [FileVar], env: &'a Environment, now_unix_secs: u64) -> Self {
        // 같은 이름이면 뒤의 것이 이긴다.
        let file = vars
            .iter()
            .map(|v| (v.name.as_str(), v.value.as_str()))
            .collect();
        Scope {
            file,
            env,
            now: now_unix_secs,
        }
    }

    /// `text` 의 `{{…}}` 를 모두 푼다. 개인 파일의 값을 쓰면 `redactor` 에 넣는다.
    pub fn substitute(&self, text: &str, redactor: &mut Redactor) -> Result<String, VarError> {
        self.expand(text, redactor, 0)
    }

    fn expand(
        &self,
        text: &str,
        redactor: &mut Redactor,
        depth: usize,
    ) -> Result<String, VarError> {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(open) = rest.find("{{") {
            out.push_str(&rest[..open]);
            let after = &rest[open + 2..];
            let Some(close) = after.find("}}") else {
                out.push_str(&rest[open..]);
                return Ok(out);
            };
            let name = after[..close].trim();
            out.push_str(&self.value(name, redactor, depth)?);
            rest = &after[close + 2..];
        }
        out.push_str(rest);
        Ok(out)
    }

    fn value(&self, name: &str, redactor: &mut Redactor, depth: usize) -> Result<String, VarError> {
        if let Some(dynamic) = name.strip_prefix('$') {
            return match dynamic {
                "timestamp" => Ok(self.now.to_string()),
                _ => Err(VarError(format!(
                    "dynamic variable `${}` is not supported",
                    dynamic.split_whitespace().next().unwrap_or_default()
                ))),
            };
        }
        if !is_var_name(name) {
            return Err(VarError(format!("`{{{{{name}}}}}` is not a variable name")));
        }
        if let Some(value) = self.file.get(name) {
            if depth >= MAX_DEPTH {
                return Err(VarError(format!(
                    "variable `{name}` refers to itself or nests deeper than {MAX_DEPTH}"
                )));
            }
            return self.expand(value, redactor, depth + 1);
        }
        if let Some((value, secret)) = self.env.values.get(name) {
            if *secret {
                redactor.add(value);
            }
            return Ok(value.clone());
        }
        Err(VarError(format!("variable `{name}` is not defined")))
    }
}
