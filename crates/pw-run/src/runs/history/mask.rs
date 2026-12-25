//! 실행의 출력에서 비밀을 가린다(22-run-history-plan 「비밀 가리기」 — 무엇을 가리고 무엇을 못 잡는지의 정본). 디스크에 쓰는 것과
//! 에이전트에게 주는 것은 이 모듈을 지난 것뿐이다. 둘이 가리는 값은 다르다([`RunSecrets`]).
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
//!
//! 에이전트가 읽는 산 버퍼([`Secrets::cover`])는 읽을 범위의 앞뒤로 [`Secrets::reach`] 만큼 더 보고 정한다 — 경계에 걸린 값은 양쪽에서 다
//! 가려진다. 도는 실행이 값의 앞부분까지만 찍었으면 그 자리부터는 아직 주지 않는다(나머지가 온 뒤 한 번에 가린다).

use std::collections::BTreeMap;
use std::fmt;
use std::ops::Range;

use pw_redact::{MASK, MIN_MASK_CHARS, Redactor};
use pw_runtime::RuntimeEnv;

use crate::config::shown;

/// 공백을 걷고 견주는 값의 최소 글자 수(머리 주석 3).
const WRAPPED_MIN: usize = 16;
/// 끊긴 값으로 보는 최소 바이트 — 이보다 짧게 겹친 것은 우연일 때가 많다. 공백을 걷고 견줄 때는 [`WRAPPED_CUT`].
const CUT: usize = 3;
const WRAPPED_CUT: usize = 8;
/// 한 번에 훑는 크기. 걷은 벌과 자리표가 원래 바이트의 수십 배라 8 MiB 를 통째로 만들지 않는다.
const CHUNK: usize = 256 * 1024;
/// 앞 경계를 줄 처음에 맞추려고 더 버리는 상한.
const ALIGN_MAX: usize = 4 * 1024;

/// 실행 하나가 받은 비밀 — 어디에 내느냐에 따라 두 벌이다.
#[derive(Debug, Clone, Default)]
pub struct RunSecrets {
    /// 디스크에 쓸 때: 구성이 준 env 는 이름을 보지 않고 모두. `None` 이면 끝난 뒤 로그를 쓰지 않는다 — 무엇을 가려야 하는지 모르는
    /// 출력이거나(시험 · 새 종류), 조회 결과다(`sql`).
    pub saved: Option<Secrets>,
    /// 에이전트가 읽을 때(`run_logs` · `debug_state`): 이름이 비밀 단어인 것만. `HOST=localhost` 의 `localhost` 까지 가리면 에이전트가
    /// 로그로 고장을 찾지 못한다(주인 결정, 2026-12-26).
    pub read: Secrets,
}

impl RunSecrets {
    /// 프로세스 실행의 비밀. `given` 은 구성이 준 env, `runtime` 은 그 아래의 런타임 환경, `argv` 는 띄운 명령.
    pub fn of_process(
        given: &BTreeMap<String, String>,
        runtime: &RuntimeEnv,
        argv: &[String],
    ) -> Self {
        Self {
            saved: Some(Secrets::collect(given, runtime, argv, true)),
            read: Secrets::collect(given, runtime, argv, false),
        }
    }

    /// 로그를 디스크에 쓰지 않는 실행이 쓴 비밀(`sql` 의 DB 비밀번호).
    pub fn not_saved<'a>(values: impl IntoIterator<Item = &'a str>) -> Self {
        let mut read = Secrets::default();
        for value in values {
            read.add(value);
        }
        Self { saved: None, read }
    }
}

/// [`Secrets::cover`] 의 답(`window` 안의 자리).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Cover {
    /// 가릴 범위 — 차례대로, 겹치지 않는다.
    pub hidden: Vec<Range<usize>>,
    /// 여기부터는 아직 주지 않는다 — 값의 앞부분일 수 있는 자리에서 출력이 멈춰 있다. 없으면 `window` 의 끝.
    pub until: usize,
}

/// 가릴 값들.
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
    /// `given` 은 구성이 준 env(`every` 면 이름을 보지 않고 모두), `runtime` 은 그 아래의 런타임 환경(이름이 비밀 단어인 것만), `argv` 는
    /// 띄운 명령(비밀 이름의 대입 · URL 의 비밀번호).
    fn collect(
        given: &BTreeMap<String, String>,
        runtime: &RuntimeEnv,
        argv: &[String],
        every: bool,
    ) -> Self {
        let mut out = Self::default();
        for (name, value) in given {
            if every || shown::is_secret_name(name) {
                out.add_env(name, value);
            } else {
                out.add_url_passwords(value);
            }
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

    /// 글 하나(끝난 글)를 가린다.
    pub fn mask_text(&self, text: &str) -> String {
        String::from_utf8_lossy(&self.mask_tail(text.as_bytes(), false, usize::MAX)).into_owned()
    }

    /// 산 버퍼의 `window` 에서 가릴 자리. `cut` 은 `window` 가 버퍼의 처음이고 그 앞이 이미 버려졌는가, `open` 은 `window` 가 버퍼의
    /// 끝이고 출력이 더 올 수 있는가, `last` 는 `window` 가 끝난 출력의 끝인가.
    pub fn cover(&self, window: &[u8], cut: bool, open: bool, last: bool) -> Cover {
        let mut cover = Cover {
            hidden: Vec::new(),
            until: window.len(),
        };
        if self.plain.is_empty() {
            return cover;
        }
        let mut found = self.matches(window);
        if last {
            found.extend(self.unfinished(window));
        }
        if cut {
            let head = &window[..window.len().min(self.reach())];
            if let Some(end) = self.cut_at_start(head) {
                found.push(0..end);
            }
        }
        cover.hidden = tidy(window, found);
        if open {
            let from = window.len().saturating_sub(self.reach());
            if let Some(at) = self.cut_at_end(&window[from..]) {
                let at = from + at;
                // 이미 가린 값 안이면 그 뒤까지는 준다.
                cover.until = cover
                    .hidden
                    .iter()
                    .find(|r| r.contains(&at))
                    .map_or(at, |r| r.end);
            }
        }
        cover
    }

    fn cut_at_end(&self, bytes: &[u8]) -> Option<usize> {
        let plain = View::without_controls(bytes);
        let joined = plain.without_spaces();
        [
            self.redactor.cut_at_end(bytes, CUT),
            self.redactor
                .cut_at_end(&plain.bytes, CUT)
                .map(|at| plain.at[at]),
            self.wrapped
                .cut_at_end(&joined.bytes, WRAPPED_CUT)
                .map(|at| joined.at[at]),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn cut_at_start(&self, bytes: &[u8]) -> Option<usize> {
        let plain = View::without_controls(bytes);
        let joined = plain.without_spaces();
        [
            self.redactor.cut_at_start(bytes, CUT),
            self.redactor
                .cut_at_start(&plain.bytes, CUT)
                .map(|end| plain.at[end - 1] + 1),
            self.wrapped
                .cut_at_start(&joined.bytes, WRAPPED_CUT)
                .map(|end| joined.at[end - 1] + 1),
        ]
        .into_iter()
        .flatten()
        .max()
    }

    /// 가릴 범위 — 차례대로, 겹치지 않고, UTF-8 문자를 가르지 않는다. `bytes` 의 끝이 출력의 끝이다.
    fn covered(&self, bytes: &[u8]) -> Vec<Range<usize>> {
        if self.plain.is_empty() {
            return Vec::new();
        }
        let mut found = self.matches(bytes);
        found.extend(self.unfinished(bytes));
        tidy(bytes, found)
    }

    /// 값이 든 자리 모두(겹칠 수 있고 차례가 없다). [`CHUNK`] 씩, 앞뒤로 [`Self::reach`] 를 겹쳐 훑는다.
    fn matches(&self, bytes: &[u8]) -> Vec<Range<usize>> {
        let reach = self.reach();
        let step = CHUNK.max(reach.saturating_mul(4));
        let mut found = Vec::new();
        let mut at = 0;
        while at < bytes.len() {
            let from = at.saturating_sub(reach);
            let to = bytes.len().min(at + step + reach);
            found.extend(
                self.matches_in(&bytes[from..to])
                    .into_iter()
                    .map(|r| from + r.start..from + r.end),
            );
            at += step;
        }
        found
    }

    fn matches_in(&self, bytes: &[u8]) -> Vec<Range<usize>> {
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
        found
    }

    /// 출력이 값의 앞부분에서 끝났으면 그 앞부분.
    fn unfinished(&self, bytes: &[u8]) -> Vec<Range<usize>> {
        let from = bytes.len().saturating_sub(self.reach());
        let plain = View::without_controls(&bytes[from..]);
        let mut found = Vec::new();
        for value in &self.plain {
            let value = value.as_bytes();
            let longest = value.len().saturating_sub(1).min(plain.bytes.len());
            if let Some(n) = (MIN_MASK_CHARS..=longest)
                .rev()
                .find(|&n| plain.bytes.ends_with(&value[..n]))
            {
                let raw = plain.raw(plain.bytes.len() - n..plain.bytes.len());
                found.push(from + raw.start..from + raw.end);
            }
        }
        found
    }
}

/// UTF-8 문자 경계까지 넓히고, 차례대로 겹치지 않게 합친다.
fn tidy(bytes: &[u8], mut found: Vec<Range<usize>>) -> Vec<Range<usize>> {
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
                // 8비트 제어(U+0080 ~ U+009F) — `clean_line` 이 걷으므로 값 가운데 끼면 걷은 뒤에야 이어진다.
                0xc2 if matches!(bytes.get(i + 1), Some(0x80..=0x9f)) => {
                    i = match bytes[i + 1] {
                        0x9b => csi_end(bytes, i + 2),
                        0x9d | 0x90 | 0x98 | 0x9e | 0x9f => string_end(bytes, i + 2),
                        _ => i + 2,
                    };
                }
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

/// 그 줄 안에서 `last` 인 바이트의 다음 자리. 없으면 줄 끝.
fn line_until(bytes: &[u8], from: usize, last: impl Fn(u8) -> bool) -> usize {
    let mut at = from;
    while at < bytes.len() && bytes[at] != b'\n' {
        at += 1;
        if last(bytes[at - 1]) {
            break;
        }
    }
    at
}

/// CSI 의 매개변수(`i`)부터 끝 글자의 다음 자리.
fn csi_end(bytes: &[u8], i: usize) -> usize {
    line_until(bytes, i, |b| (0x40..=0x7e).contains(&b))
}

/// 문자열 이스케이프(OSC · DCS 등)의 다음 자리: BEL · `ESC \` · 8비트 ST(U+009C)까지.
fn string_end(bytes: &[u8], i: usize) -> usize {
    let mut from = i;
    loop {
        let end = line_until(bytes, from, |b| b == 0x07 || b == 0x1b || b == 0x9c);
        if end == from {
            return end;
        }
        match bytes[end - 1] {
            // U+009C 가 아니라 다른 문자의 둘째 · 셋째 바이트다.
            0x9c if end < 2 || bytes[end - 2] != 0xc2 => from = end,
            0x1b if bytes.get(end) == Some(&b'\\') => return end + 1,
            _ => return end,
        }
    }
}

/// `ESC` 바로 뒤(`i`)에서 시작하는 이스케이프의 다음 자리.
fn escape_end(bytes: &[u8], i: usize) -> usize {
    match bytes.get(i) {
        Some(b'[') => csi_end(bytes, i + 1),
        Some(b']' | b'P' | b'X' | b'^' | b'_') => string_end(bytes, i + 1),
        Some(0x20..=0x2f) => {
            let mut at = i + 1;
            while matches!(bytes.get(at), Some(0x20..=0x2f)) {
                at += 1;
            }
            char_end(bytes, at)
        }
        Some(_) => char_end(bytes, i),
        None => i,
    }
}

/// `i` 의 문자 다음 자리(`clean_line` 은 바이트가 아니라 문자 하나를 걷는다). 줄바꿈은 넘지 않는다.
fn char_end(bytes: &[u8], i: usize) -> usize {
    match bytes.get(i) {
        Some(b'\n') | None => i,
        Some(&b) if b >= 0xc0 => {
            let rest = bytes[i + 1..]
                .iter()
                .take(3)
                .take_while(|b| *b & 0b1100_0000 == 0b1000_0000);
            i + 1 + rest.count()
        }
        Some(_) => i + 1,
    }
}

#[cfg(test)]
mod tests;
