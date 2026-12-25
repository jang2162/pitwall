//! 비밀 가리기 — 글(응답 · 오류)에서 비밀 값을 [`MASK`] 로 바꾼다.
//!
//! `.http` 실행기(19-v1-plan V1-26 — `pw-http` 의 개인 환경 값)와 DB 드라이버 오류(V1-19 — `pw_db_driver::redact` 의 그 연결이 받은
//! 비밀)가 같은 규칙을 쓴다: 퍼센트 · URL 인코딩은 정규화해 견주고, JSON 이스케이프 · base64 꼴도 가리며, [`MIN_MASK_CHARS`] 글자보다
//! 짧은 비밀은 다른 글에서 가리지 않는다.

use std::ops::Range;

/// 가린 자리에 들어가는 글.
pub const MASK: &str = "••••••";

/// 비밀을 다른 글(응답 머리 · 본문, 서버가 준 URL, 오류)에서 부분 문자열로 가리는 최소 글자 수. 이보다 짧은 비밀(`1` · `dev`)은
/// 다른 글에서 가리지 않는다 — 흔한 글자를 모두 가리면 응답을 읽을 수 없고, 가린 자리의 무늬가 도리어 값을 드러낸다(V1-26 델타
/// 리뷰 R2). 우리가 변수를 넣은 자리(`.http` 의 보낸 URL 의 그 칸 — `pw_http::vars::Substituted::shown`)는 길이와 상관없이 늘 가리고, `http.environments`
/// 가 짧은 개인 값의 이름을 알려 화면이 「응답에서 가려지지 않는다」 를 보인다.
pub const MIN_MASK_CHARS: usize = 6;

/// 비밀 값 목록. [`Self::redact`] 가 글에서 그 값을 [`MASK`] 로 바꾼다.
#[derive(Debug, Clone, Default)]
pub struct Redactor {
    /// 정규화(퍼센트를 풀고 `+` → 공백)한 비밀 바이트 — 긴 것부터.
    normalized: Vec<Vec<u8>>,
    /// 그대로 견줄 꼴(JSON 이스케이프 · base64) — 긴 것부터.
    exact: Vec<String>,
    /// 우리가 넣은 개인 값(길이와 상관없이) — 리다이렉트 URL 의 쿼리 값 · 경로 조각이 통째로 이것이면 가린다([`Self::redact_url`]).
    placed: Vec<String>,
}

/// 글을 정규화한다: `%XX`(대 · 소문자 16진)는 그 바이트로, `+`(글자든 `%2B` 든)는 공백으로, 그 밖은 그대로. 정규화한 바이트마다 원래 글의 범위를
/// 함께 준다. 인코더마다 다른 꼴(`encodeURIComponent` 는 `!` 를 두고, Python `quote` 는 `/` 를 두고, Java `URLEncoder` 는 `~` 를
/// `%7E` · 공백을 `+` 로, 대소문자가 섞인 16진)이 모두 같은 바이트가 된다.
fn normalize(bytes: &[u8]) -> (Vec<u8>, Vec<(usize, usize)>) {
    let hex = |b: u8| char::from(b).to_digit(16);
    let (mut out, mut spans) = (
        Vec::with_capacity(bytes.len()),
        Vec::with_capacity(bytes.len()),
    );
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    // `+` 는 공백과 같은 칸으로 — 글자 `+` 가 폼 인코딩에서 공백이므로, 둘을 가르지 않아야 `%2B` 와 `+` 가 맞는다.
                    let b = u8::try_from(h * 16 + l).unwrap_or(0);
                    out.push(if b == b'+' { b' ' } else { b });
                    spans.push((i, i + 3));
                    i += 3;
                    continue;
                }
                out.push(b'%');
                spans.push((i, i + 1));
            }
            b'+' => {
                out.push(b' ');
                spans.push((i, i + 1));
            }
            b => {
                out.push(b);
                spans.push((i, i + 1));
            }
        }
        i += 1;
    }
    (out, spans)
}

impl Redactor {
    /// 비밀 하나([`MIN_MASK_CHARS`] 글자 이상만 — 짧은 것은 넣지 않는다). 다른 글에는 다른 꼴로 다시 나올 수 있어 그 꼴들도 함께
    /// 가린다: 퍼센트 · URL 인코딩은 정규화해 견주고(인코더 · 대소문자와 상관없이 — [`normalize`]), JSON 문자열 이스케이프(`\/`
    /// 포함)와 base64(표준 · URL 꼴 — 다른 글 가운데 실린 경우도, [`base64_runs`])는 그 꼴 그대로 견준다. 잡지 못하는 꼴: 그 밖의
    /// 변환(해시 · 다른 인코딩 · 대소문자를 바꾼 글), base64 둘레의 한두 글자.
    pub fn add(&mut self, secret: &str) {
        if secret.chars().count() < MIN_MASK_CHARS {
            return;
        }
        let (normalized, _) = normalize(secret.as_bytes());
        if !self.normalized.contains(&normalized) {
            self.normalized.push(normalized);
            self.normalized.sort_by_key(|s| std::cmp::Reverse(s.len()));
        }
        // 글자 그대로도 — 정규화는 비밀 끝의 `%` 가 글에서 뒤의 16진과 묶이면 갈린다(델타 리뷰 2 F2 의 무작위 시험이 찾음).
        let mut forms = vec![secret.to_owned(), secret.replace('/', "\\/")];
        if let Ok(json) = serde_json::to_string(secret) {
            forms.push(json[1..json.len() - 1].to_owned());
            forms.push(json[1..json.len() - 1].replace('/', "\\/"));
        }
        forms.extend(base64_runs(secret.as_bytes()));
        for s in forms {
            if !s.is_empty() && !self.exact.contains(&s) {
                self.exact.push(s);
            }
        }
        self.exact.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }

    /// 개인 값 하나를 넣었다(길이와 상관없이 기억 — [`Self::redact_url`]). 긴 값은 [`Self::add`] 로도 가린다.
    pub fn place(&mut self, value: &str) {
        if !value.is_empty() && !self.placed.iter().any(|v| v == value) {
            self.placed.push(value.to_owned());
        }
        self.add(value);
    }

    /// 서버가 준 URL(리다이렉트 단계)을 가린다: [`Self::redact`] 에 더해, 쿼리 값이나 경로 조각이 (퍼센트를 풀어) 우리가 넣은 개인
    /// 값과 **통째로** 같으면 그 칸을 가린다 — 짧은 값도. 같은 origin 의 끝 빗금 리다이렉트처럼 넣은 값이 그대로 이어지는 경우다
    /// (델타 리뷰 2 R1). 일부만 같은 칸은 둔다(지나친 가림을 피한다).
    pub fn redact_url(&self, url: &str) -> String {
        let placed = |part: &str| {
            let (bytes, _) = normalize(part.as_bytes());
            self.placed
                .iter()
                .any(|v| normalize(v.as_bytes()).0 == bytes)
        };
        let (head, query) = match url.split_once('?') {
            Some((h, q)) => (h, Some(q)),
            None => (url, None),
        };
        // 경로: 스킴 · 호스트 뒤의 조각만(`scheme://host` 는 그대로).
        let path_from = head.find("://").map_or(0, |i| {
            head[i + 3..].find('/').map_or(head.len(), |j| i + 3 + j)
        });
        let mut out = head[..path_from].to_owned();
        let segments: Vec<String> = head[path_from..]
            .split('/')
            .map(|seg| {
                if !seg.is_empty() && placed(seg) {
                    MASK.to_owned()
                } else {
                    seg.to_owned()
                }
            })
            .collect();
        out.push_str(&segments.join("/"));
        if let Some(q) = query {
            let (q, fragment) = match q.split_once('#') {
                Some((q, f)) => (q, Some(f)),
                None => (q, None),
            };
            let pairs: Vec<String> = q
                .split('&')
                .map(|pair| match pair.split_once('=') {
                    Some((k, v)) if !v.is_empty() && placed(v) => format!("{k}={MASK}"),
                    _ => pair.to_owned(),
                })
                .collect();
            out.push('?');
            out.push_str(&pairs.join("&"));
            if let Some(f) = fragment {
                out.push('#');
                out.push_str(f);
            }
        }
        self.redact(&out)
    }

    pub fn is_empty(&self) -> bool {
        self.normalized.is_empty()
    }

    /// 바이트 열에서 비밀이 든 범위 모두(겹칠 수 있고 차례가 없다) — [`Self::redact`] 와 같은 꼴들이다. 글이 아닌 것(프로그램의 출력 —
    /// 깨진 UTF-8 · 터미널 제어가 든 바이트)을 가리는 쪽이 원래 바이트의 자리를 알아야 할 때 쓴다.
    pub fn find(&self, bytes: &[u8]) -> Vec<Range<usize>> {
        let mut found = Vec::new();
        if self.normalized.is_empty() {
            return found;
        }
        let (norm, spans) = normalize(bytes);
        for secret in self.normalized.iter().filter(|s| !s.is_empty()) {
            found.extend(
                memchr::memmem::find_iter(&norm, secret)
                    .map(|at| spans[at].0..spans[at + secret.len() - 1].1),
            );
        }
        for secret in &self.exact {
            found.extend(
                memchr::memmem::find_iter(bytes, secret.as_bytes()).map(|at| at..at + secret.len()),
            );
        }
        found
    }

    /// 글이 비밀의 **앞부분**에서 끝났으면 그 시작 자리. `min` 바이트보다 짧게 겹친 것은 보지 않는다. 아직 오는 중인 출력을 읽는 쪽이
    /// 쓴다 — 값의 나머지는 다음에 온다.
    pub fn cut_at_end(&self, bytes: &[u8], min: usize) -> Option<usize> {
        // 퍼센트 꼴이 `%` · `%4` 에서 끊겼으면 그 앞까지로 견준다.
        let escape = (1..=2).find(|&n| bytes.len() >= n && bytes[bytes.len() - n] == b'%');
        let (norm, spans) = normalize(&bytes[..bytes.len() - escape.unwrap_or(0)]);
        let normalized = self.normalized.iter().filter_map(|secret| {
            let n = overlap(secret.len(), norm.len(), min, |n| {
                norm.ends_with(&secret[..n])
            })?;
            Some(spans[norm.len() - n].0)
        });
        let exact = self.exact.iter().filter_map(|secret| {
            let secret = secret.as_bytes();
            let n = overlap(secret.len(), bytes.len(), min, |n| {
                bytes.ends_with(&secret[..n])
            })?;
            Some(bytes.len() - n)
        });
        normalized.chain(exact).min()
    }

    /// 글이 비밀의 **뒷부분**으로 시작하면 그 끝 자리 — 앞이 버려진 글에 쓴다.
    pub fn cut_at_start(&self, bytes: &[u8], min: usize) -> Option<usize> {
        // `%40` 의 가운데에서 시작했으면 남은 16진 글자를 건너뛴다.
        let hex = |n: usize| bytes.len() >= n && bytes[..n].iter().all(u8::is_ascii_hexdigit);
        let normalized = (0..=2).filter(|&skip| hex(skip)).filter_map(|skip| {
            let (norm, spans) = normalize(&bytes[skip..]);
            self.normalized
                .iter()
                .filter_map(|secret| {
                    let n = overlap(secret.len(), norm.len(), min, |n| {
                        norm.starts_with(&secret[secret.len() - n..])
                    })?;
                    Some(skip + spans[n - 1].1)
                })
                .max()
        });
        let exact = self.exact.iter().filter_map(|secret| {
            let secret = secret.as_bytes();
            overlap(secret.len(), bytes.len(), min, |n| {
                bytes.starts_with(&secret[secret.len() - n..])
            })
        });
        normalized.chain(exact).max()
    }

    pub fn redact(&self, text: &str) -> String {
        let mut out = self.redact_normalized(text);
        for secret in &self.exact {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), MASK);
            }
        }
        out
    }

    /// 정규화한 글에서 비밀을 찾아 원래 글의 그 범위를 가린다.
    fn redact_normalized(&self, text: &str) -> String {
        if self.normalized.is_empty() {
            return text.to_owned();
        }
        let (norm, spans) = normalize(text.as_bytes());
        let mut covered = vec![false; text.len()];
        for secret in &self.normalized {
            let n = secret.len();
            let mut i = 0;
            while i + n <= norm.len() {
                if &norm[i..i + n] == secret.as_slice() {
                    // 퍼센트 꼴의 비밀은 다중 바이트 문자의 한 바이트만 적을 수 있다(`abcdef%C3` 가 `abcdefé` 의 `é` 첫 바이트와
                    // 맞는다) — 가린 범위를 원래 글의 문자 경계까지 넓힌다(델타 리뷰 2 F2).
                    let (mut start, mut end) = (spans[i].0, spans[i + n - 1].1);
                    while !text.is_char_boundary(start) {
                        start -= 1;
                    }
                    while !text.is_char_boundary(end) {
                        end += 1;
                    }
                    covered[start..end].iter_mut().for_each(|c| *c = true);
                    i += n;
                } else {
                    i += 1;
                }
            }
        }
        if !covered.contains(&true) {
            return text.to_owned();
        }
        let mut out = String::with_capacity(text.len());
        let mut i = 0;
        while i < text.len() {
            if covered[i] {
                out.push_str(MASK);
                while i < text.len() && covered[i] {
                    i += 1;
                }
            } else {
                // 가린 범위는 문자 경계까지 넓혔으므로 여기는 문자 경계다.
                let ch = text[i..].chars().next().expect("a char boundary");
                out.push(ch);
                i += ch.len_utf8();
            }
        }
        out
    }
}

/// 비밀의 일부가 글의 끝(처음)과 겹치는 가장 긴 길이. 비밀 전체는 [`Redactor::find`] 의 몫이다.
fn overlap(secret: usize, text: usize, min: usize, fits: impl Fn(usize) -> bool) -> Option<usize> {
    (min.max(1)..secret.min(text + 1)).rev().find(|&n| fits(n))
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
