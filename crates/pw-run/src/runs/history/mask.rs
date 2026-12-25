//! 끝난 실행의 로그에서 비밀을 가린다(22-run-history-plan 「비밀 가리기」 — 무엇을 가리고 무엇을 못 잡는지의 정본). 디스크에 쓰는 것은 이
//! 모듈을 지난 바이트뿐이다.
//!
//! 비밀의 꼴(퍼센트 · JSON 이스케이프 · base64 — [`pw_redact::Redactor`])은 `.http` · DB 오류와 같다. 여기서 더하는 것은 **터미널
//! 출력**이라 생기는 것이다. 같은 출력을 세 벌로 본다([`Secrets::covered`]):
//!
//! 1. 원래 바이트 — 터미널 제어 안에 든 비밀(창 제목 `ESC ]0;…`)이 있다. 짝이 없는 이스케이프가 뒤의 글을 삼키지도 않는다.
//! 2. 터미널 제어와 `\r` 을 걷은 것 — 강조 색이 값 가운데 끼거나, PTY 가 `\n` 을 `\r\n` 으로 바꾼 여러 줄 값.
//! 3. 공백까지 걷은 것 — 폭에 맞춰 접힌 값, 줄바꿈을 잃은 여러 줄 값. 짧은 값은 서로 다른 낱말이 이어져 맞을 수 있어
//!    [`WRAPPED_MIN`] 글자부터다.
//!
//! 출력이 몇 번에 나뉘어 왔는지는 보지 않는다 — 끝난 뒤 이어진 버퍼 하나를 본다. 대신 **잘린 자리**가 셋 있다([`Secrets::mask_tail`]):
//! 남길 크기의 앞 경계는 [`Secrets::reach`] 만큼 앞에서부터 보고 정하고, 버퍼가 이미 앞을 버렸으면 그 길이만큼은 쓰지 않으며(값의 뒷부분이
//! 이름 없이 남아 있을 수 있다), 값의 앞부분에서 출력이 끝났으면 그 앞부분도 가린다.

use std::collections::BTreeMap;
use std::fmt;
use std::ops::Range;

use pw_redact::{MASK, MIN_MASK_CHARS, Redactor};
use pw_runtime::RuntimeEnv;

use crate::config::shown;

/// 공백을 걷고 견주는 값의 최소 글자 수(머리 주석 3).
const WRAPPED_MIN: usize = 16;
/// 앞 경계를 줄 처음에 맞추려고 더 버리는 상한.
const ALIGN_MAX: usize = 4 * 1024;

/// 실행 하나가 받은 비밀.
#[derive(Clone, Default)]
pub struct Secrets {
    redactor: Redactor,
    wrapped: Redactor,
    /// 넣은 값 그대로 — 출력의 끝에서 값의 앞부분을 찾는다.
    plain: Vec<String>,
    /// 가장 긴 값의 바이트.
    longest: usize,
}

/// 값을 보이지 않는다.
impl fmt::Debug for Secrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Secrets")
            .field("count", &self.plain.len())
            .finish()
    }
}

impl Secrets {
    /// 프로세스 실행의 비밀. `given` 은 구성이 준 env(이름을 보지 않고 모두), `runtime` 은 그 아래의 런타임 환경(이름이 비밀 단어인 것만),
    /// `argv` 는 띄운 명령(비밀 이름의 대입 · URL 의 비밀번호).
    pub fn of_process(
        given: &BTreeMap<String, String>,
        runtime: &RuntimeEnv,
        argv: &[String],
    ) -> Self {
        let mut out = Self::default();
        for (name, value) in given {
            out.add_env(name, value);
        }
        for (name, value) in &runtime.vars {
            let (Some(name), Some(value)) = (name.to_str(), value.to_str()) else {
                continue;
            };
            if shown::is_secret_name(name) {
                out.add_env(name, value);
            } else {
                out.add_url_passwords(value);
            }
        }
        out.add_command(argv);
        out
    }

    fn add_env(&mut self, name: &str, value: &str) {
        self.add(value);
        self.add_url_passwords(value);
        if shown::is_secret_name(name) {
            // `Bearer <토큰>` 의 토큰만 찍힐 수 있다.
            for part in value.split_whitespace() {
                self.add(part);
            }
        }
    }

    fn add_url_passwords(&mut self, value: &str) {
        for (start, end) in shown::url_passwords(value) {
            self.add(&value[start..end]);
        }
    }

    fn add_command(&mut self, argv: &[String]) {
        for arg in argv {
            self.add_url_passwords(arg);
            // 셸 글은 한 칸에 명령 전체가 든다.
            for word in arg.split_whitespace() {
                if let Some((name, value)) = word.split_once('=')
                    && shown::is_secret_name(name.trim_start_matches('-'))
                {
                    self.add(value.trim_matches(['"', '\'']));
                }
            }
        }
        for pair in argv.windows(2) {
            if let Some(name) = pair[0].strip_prefix('-')
                && !name.contains('=')
                && shown::is_secret_name(name.trim_start_matches('-'))
            {
                self.add(&pair[1]);
            }
        }
    }

    /// 값 하나. 여러 줄이면 줄마다도 — 앞에 이름을 붙여 줄마다 찍는 프로그램(compose)이 있다. 짧은 값([`MIN_MASK_CHARS`])은 넣지 않는다.
    pub fn add(&mut self, value: &str) {
        let value = value.replace('\r', "");
        self.add_one(&value);
        self.add_one(value.trim());
        if value.contains('\n') {
            for line in value.lines() {
                self.add_one(line.trim());
            }
        }
        let joined: String = value.split_whitespace().collect();
        if joined.chars().count() >= WRAPPED_MIN {
            self.wrapped.add(&joined);
        }
    }

    fn add_one(&mut self, value: &str) {
        if value.trim().is_empty()
            || value.chars().count() < MIN_MASK_CHARS
            || self.plain.iter().any(|v| v == value)
        {
            return;
        }
        self.redactor.add(value);
        self.longest = self.longest.max(value.len());
        self.plain.push(value.to_owned());
    }

    /// 경계에 걸린 값을 알아보려면 그 앞에서 더 봐야 하는 바이트 — 가장 긴 값이 가장 길게 부푼 꼴(`\u00XX`)과, 끼어든 터미널 제어.
    pub fn reach(&self) -> usize {
        self.longest.saturating_mul(6).saturating_add(1024)
    }

    /// 출력의 끝부분을 가려 `keep` 바이트 안으로 준다. `window` 는 끝에서 `keep` + [`Self::reach`] 바이트(모자라면 있는 만큼), `cut` 은
    /// `window` 앞에 이미 버려졌거나 넘기지 않은 출력이 있는가.
    pub fn mask_tail(&self, window: &[u8], cut: bool, keep: usize) -> Vec<u8> {
        let covered = self.covered(window);
        let mut start = window.len().saturating_sub(keep);
        if cut {
            start = start.max(self.reach().min(window.len()));
        }
        if start > 0 {
            // 줄 처음에서 시작한다 — 값의 일부도, 이스케이프의 뒷부분도 아닌 자리다. 줄이 아주 길면 그 자리에서.
            let near = &window[start..window.len().min(start + ALIGN_MAX)];
            if window[start - 1] != b'\n'
                && let Some(at) = near.iter().position(|&b| b == b'\n')
            {
                start += at + 1;
            }
        }
        let mut out = Vec::with_capacity(window.len() - start);
        let mut at = start;
        for range in covered {
            if range.end <= at {
                continue;
            }
            if range.start > at {
                out.extend_from_slice(&window[at..range.start]);
            }
            out.extend_from_slice(MASK.as_bytes());
            at = range.end;
        }
        out.extend_from_slice(&window[at..]);
        // 가린 글은 값보다 길 수 있다.
        if out.len() > keep {
            let mut from = out.len() - keep;
            while from < out.len() && out[from] & 0b1100_0000 == 0b1000_0000 {
                from += 1;
            }
            out.drain(..from);
        }
        out
    }

    /// 가릴 범위 — 차례대로, 겹치지 않고, UTF-8 문자를 가르지 않는다.
    fn covered(&self, bytes: &[u8]) -> Vec<Range<usize>> {
        if self.plain.is_empty() {
            return Vec::new();
        }
        let mut found = self.redactor.find(bytes);
        let plain = View::without_controls(bytes);
        found.extend(
            self.redactor
                .find(&plain.bytes)
                .into_iter()
                .map(|r| plain.raw(r)),
        );
        if !self.wrapped.is_empty() {
            let joined = plain.without_spaces();
            found.extend(
                self.wrapped
                    .find(&joined.bytes)
                    .into_iter()
                    .map(|r| joined.raw(r)),
            );
        }
        for value in &self.plain {
            let value = value.as_bytes();
            let longest = value.len().saturating_sub(1).min(plain.bytes.len());
            if let Some(n) = (MIN_MASK_CHARS..=longest)
                .rev()
                .find(|&n| plain.bytes.ends_with(&value[..n]))
            {
                found.push(plain.raw(plain.bytes.len() - n..plain.bytes.len()));
            }
        }
        for range in &mut found {
            let inside = |at: usize| {
                bytes
                    .get(at)
                    .is_some_and(|b| b & 0b1100_0000 == 0b1000_0000)
            };
            while range.start > 0 && inside(range.start) {
                range.start -= 1;
            }
            while inside(range.end) {
                range.end += 1;
            }
        }
        found.sort_by_key(|r| r.start);
        let mut merged: Vec<Range<usize>> = Vec::with_capacity(found.len());
        for range in found {
            match merged.last_mut() {
                Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
                _ => merged.push(range),
            }
        }
        merged
    }
}

/// 걷어 낸 바이트와 그 원래 자리.
struct View {
    bytes: Vec<u8>,
    at: Vec<usize>,
}

impl View {
    fn raw(&self, range: Range<usize>) -> Range<usize> {
        self.at[range.start]..self.at[range.end - 1] + 1
    }

    /// 터미널 제어(`super::super::tool::clean_line` 이 걷는 것)와 줄바꿈 · 탭 밖의 제어 문자를 걷는다. 이스케이프는 그 줄에서 끝난 것으로
    /// 본다 — 짝이 없는 것이 뒤의 출력을 모두 삼키지 않게.
    fn without_controls(bytes: &[u8]) -> Self {
        let mut out = Self {
            bytes: Vec::with_capacity(bytes.len()),
            at: Vec::with_capacity(bytes.len()),
        };
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                0x1b => i = escape_end(bytes, i + 1),
                b if b == b'\n' || b == b'\t' || (b >= 0x20 && b != 0x7f) => {
                    out.bytes.push(b);
                    out.at.push(i);
                    i += 1;
                }
                _ => i += 1,
            }
        }
        out
    }

    fn without_spaces(&self) -> Self {
        let kept = || {
            self.bytes
                .iter()
                .zip(&self.at)
                .filter(|(b, _)| !b.is_ascii_whitespace())
        };
        Self {
            bytes: kept().map(|(b, _)| *b).collect(),
            at: kept().map(|(_, at)| *at).collect(),
        }
    }
}

/// `ESC` 바로 뒤(`i`)에서 시작하는 이스케이프의 다음 자리.
fn escape_end(bytes: &[u8], i: usize) -> usize {
    let line = |from: usize, last: &dyn Fn(u8) -> bool| {
        let mut j = from;
        while j < bytes.len() && bytes[j] != b'\n' {
            j += 1;
            if last(bytes[j - 1]) {
                break;
            }
        }
        j
    };
    match bytes.get(i) {
        Some(b'[') => line(i + 1, &|b| (0x40..=0x7e).contains(&b)),
        Some(b']' | b'P' | b'X' | b'^' | b'_') => {
            let end = line(i + 1, &|b| b == 0x07 || b == 0x1b);
            // `ESC \` 로 끝났으면 `\` 까지.
            if bytes.get(end.wrapping_sub(1)) == Some(&0x1b) && bytes.get(end) == Some(&b'\\') {
                end + 1
            } else {
                end
            }
        }
        Some(0x20..=0x2f) => line(i + 1, &|b| !(0x20..=0x2f).contains(&b)),
        Some(b'\n') | None => i,
        Some(_) => i + 1,
    }
}

#[cfg(test)]
mod tests;
