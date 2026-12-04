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

// 가리개는 DB 드라이버 오류(19-v1-plan V1-19)와 함께 쓰려고 `pw-redact` 로 옮겼다 — 이름은 그대로 이 모듈에서도 보인다.
pub use pw_redact::{MASK, MIN_MASK_CHARS, Redactor};

/// 파일 변수가 다른 변수를 품는 깊이의 상한(서로 가리키는 변수를 끊는다).
pub const MAX_DEPTH: usize = 8;

/// 변수를 풀지 못한 까닭(이름만).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VarError(pub String);

/// 변수를 푼 글과 그 보이는 꼴(개인 값의 자리는 [`MASK`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Substituted {
    pub text: String,
    pub shown: String,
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
        self.expand(text, redactor, 0, false)
    }

    /// [`Self::substitute`] 와 함께, 개인 파일의 값을 넣은 자리를 길이와 상관없이 [`MASK`] 로 둔 보이는 꼴.
    pub fn substitute_shown(
        &self,
        text: &str,
        redactor: &mut Redactor,
    ) -> Result<Substituted, VarError> {
        Ok(Substituted {
            text: self.expand(text, redactor, 0, false)?,
            shown: self.expand(text, redactor, 0, true)?,
        })
    }

    fn expand(
        &self,
        text: &str,
        redactor: &mut Redactor,
        depth: usize,
        mask: bool,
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
            out.push_str(&self.value(name, redactor, depth, mask)?);
            rest = &after[close + 2..];
        }
        out.push_str(rest);
        Ok(out)
    }

    fn value(
        &self,
        name: &str,
        redactor: &mut Redactor,
        depth: usize,
        mask: bool,
    ) -> Result<String, VarError> {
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
            return self.expand(value, redactor, depth + 1, mask);
        }
        if let Some((value, secret)) = self.env.values.get(name) {
            if *secret {
                redactor.place(value);
                if mask {
                    return Ok(MASK.to_owned());
                }
            }
            return Ok(value.clone());
        }
        Err(VarError(format!("variable `{name}` is not defined")))
    }
}
