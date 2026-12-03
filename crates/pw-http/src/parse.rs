//! `.http` 파일을 블록으로 나눈다(JetBrains HTTP Client · VS Code REST Client 의 공통부 — 19-v1-plan V1-26).
//!
//! - `###` 로 시작하는 줄이 블록을 나눈다(뒤의 글은 요청 이름).
//! - 블록 안에서 요청 줄 앞에는 빈 줄 · 주석(`#` · `//`) · 파일 변수(`@name = value`)가 온다. 주석이 `@no-redirect` 이면 그 요청은
//!   리다이렉트를 따르지 않는다(JetBrains 의 태그). 다른 태그는 무시한다.
//! - 요청 줄은 `METHOD URL [HTTP/x.y]` 이거나 URL 만(GET). 다음 줄이 공백 뒤 `?` · `&` 로 시작하면 URL 을 잇는다.
//! - 그 뒤 빈 줄까지가 머리(`Name: value`), 빈 줄 뒤 블록 끝까지가 본문이다(끝의 빈 줄은 뺀다).
//! - 본문 끝의 응답 처리기(`> {% … %}` · `> file.js` · `>> file`)는 돌리지 않는다 — 떼어 내고 [`Request::handlers_skipped`] 로 알린다.
//!   본문을 파일에서 읽는 `< path` 는 거절한다(파일을 읽어 보내는 길을 두지 않는다).
//!
//! 파일 변수는 파일 전체에서 모은다(어느 블록에 적혀도 모든 요청이 본다 — REST Client 와 같다). 같은 이름이면 뒤의 것이 이긴다.

/// 파일 변수 하나(`@name = value`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileVar {
    pub name: String,
    pub value: String,
    /// 1부터.
    pub line: u32,
}

/// 요청 블록 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    /// 요청 줄(1부터).
    pub line: u32,
    /// 블록의 첫 줄 · 끝 줄(1부터, 끝 포함). 블록 안 어느 줄로도 이 요청을 고른다.
    pub first_line: u32,
    pub last_line: u32,
    pub method: String,
    /// 변수를 풀기 전의 URL.
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    /// `# @no-redirect`.
    pub no_redirect: bool,
    /// 본문 끝의 응답 처리기를 떼어 냈다(돌리지 않았다).
    pub handlers_skipped: bool,
}

/// 파일을 읽은 결과.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HttpFile {
    pub vars: Vec<FileVar>,
    /// 블록의 범위와 요청(요청 줄이 없는 블록 — 변수만 있는 머리 등 — 은 `Err` 로 까닭을 둔다).
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    pub first_line: u32,
    pub last_line: u32,
    pub request: Result<Request, ParseError>,
}

/// 블록을 요청으로 읽지 못한 까닭. 글에 파일의 값을 싣지 않는다(줄 번호 · 머리 이름만).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub line: u32,
    pub kind: ParseErrorKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseErrorKind {
    /// 블록에 요청 줄이 없다.
    NoRequest,
    /// 머리 줄에 `:` 가 없다.
    BadHeader,
    /// `< path` 본문(파일에서 읽기)은 받지 않는다.
    ExternalBody,
}

impl ParseError {
    pub fn message(&self) -> String {
        match self.kind {
            ParseErrorKind::NoRequest => {
                format!("line {}: this block has no request line", self.line)
            }
            ParseErrorKind::BadHeader => {
                format!(
                    "line {}: a header line must look like `Name: value`",
                    self.line
                )
            }
            ParseErrorKind::ExternalBody => format!(
                "line {}: request bodies read from a file (`< path`) are not supported",
                self.line
            ),
        }
    }
}

impl HttpFile {
    /// `line`(1부터)이 든 블록의 요청.
    pub fn request_at(&self, line: u32) -> Option<&Result<Request, ParseError>> {
        self.blocks
            .iter()
            .find(|b| (b.first_line..=b.last_line).contains(&line))
            .map(|b| &b.request)
    }
}

fn is_comment(trimmed: &str) -> bool {
    trimmed.starts_with('#') || trimmed.starts_with("//")
}

fn comment_text(trimmed: &str) -> &str {
    trimmed
        .strip_prefix("//")
        .or_else(|| trimmed.strip_prefix('#'))
        .unwrap_or(trimmed)
        .trim()
}

fn is_separator(line: &str) -> bool {
    line.starts_with("###")
}

/// `@name = value` 이면 (이름, 값).
fn file_var(trimmed: &str) -> Option<(String, String)> {
    let rest = trimmed.strip_prefix('@')?;
    let (name, value) = rest.split_once('=')?;
    let name = name.trim();
    is_var_name(name).then(|| (name.to_owned(), value.trim().to_owned()))
}

/// 변수 이름: 글자 · `_` 로 시작하고 글자 · 숫자 · `_` · `-` · `.`.
pub fn is_var_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// 응답 처리기 줄(`> …` · `>> …` · `>>! …`).
fn is_handler(line: &str) -> bool {
    line.starts_with("> ") || line.starts_with(">> ") || line.starts_with(">>! ") || line == ">"
}

/// 요청 줄을 (메서드, URL)로. 첫 낱말이 대문자 낱말이면 메서드, 아니면 줄 전체가 URL 이다(GET). 끝의 `HTTP/x.y` 는 버린다.
fn request_line(trimmed: &str) -> (String, String) {
    let mut parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() > 1 && parts.last().is_some_and(|p| p.starts_with("HTTP/")) {
        parts.pop();
    }
    match parts.split_first() {
        Some((first, rest))
            if !rest.is_empty() && first.chars().all(|c| c.is_ascii_uppercase()) =>
        {
            ((*first).to_owned(), rest.join(" "))
        }
        _ => ("GET".to_owned(), parts.join(" ")),
    }
}

/// 파일을 읽는다. 실패하지 않는다 — 읽지 못한 블록은 [`Block::request`] 에 까닭을 둔다.
pub fn parse(text: &str) -> HttpFile {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut file = HttpFile::default();
    let mut start = 0usize;
    while start < lines.len() {
        // 블록: start 부터 다음 구분 줄 앞까지. 구분 줄은 다음 블록의 첫 줄이다.
        let mut end = start + 1;
        while end < lines.len() && !is_separator(lines[end]) {
            end += 1;
        }
        let request = block(&lines, start, end, &mut file.vars);
        file.blocks.push(Block {
            first_line: line_no(start),
            last_line: line_no(end - 1),
            request,
        });
        start = end;
    }
    file
}

fn line_no(index: usize) -> u32 {
    u32::try_from(index + 1).unwrap_or(u32::MAX)
}

fn block(
    lines: &[&str],
    start: usize,
    end: usize,
    vars: &mut Vec<FileVar>,
) -> Result<Request, ParseError> {
    let mut i = start;
    if is_separator(lines[i]) {
        i += 1;
    }
    let mut no_redirect = false;
    // 요청 줄 앞.
    let request_at = loop {
        if i >= end {
            return Err(ParseError {
                line: line_no(start),
                kind: ParseErrorKind::NoRequest,
            });
        }
        let trimmed = lines[i].trim();
        if trimmed.is_empty() {
        } else if let Some((name, value)) = file_var(trimmed) {
            vars.push(FileVar {
                name,
                value,
                line: line_no(i),
            });
        } else if is_comment(trimmed) {
            if comment_text(trimmed) == "@no-redirect" {
                no_redirect = true;
            }
        } else {
            break i;
        }
        i += 1;
    };
    let (method, mut url) = request_line(lines[request_at].trim());
    i = request_at + 1;
    // URL 잇기(공백 뒤 `?` · `&`).
    while i < end {
        let line = lines[i];
        let trimmed = line.trim_start();
        if line.len() != trimmed.len() && (trimmed.starts_with('?') || trimmed.starts_with('&')) {
            url.push_str(trimmed.trim_end());
            i += 1;
        } else {
            break;
        }
    }
    let mut headers = Vec::new();
    while i < end {
        let trimmed = lines[i].trim();
        if trimmed.is_empty() {
            i += 1;
            break;
        }
        if is_comment(trimmed) {
            i += 1;
            continue;
        }
        let Some((name, value)) = trimmed.split_once(':') else {
            return Err(ParseError {
                line: line_no(i),
                kind: ParseErrorKind::BadHeader,
            });
        };
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
        i += 1;
    }
    let mut body: Vec<&str> = lines[i.min(end)..end].to_vec();
    let mut handlers_skipped = false;
    if let Some(at) = body.iter().position(|l| is_handler(l)) {
        handlers_skipped = true;
        body.truncate(at);
    }
    while body.last().is_some_and(|l| l.trim().is_empty()) {
        body.pop();
    }
    if let Some(at) = body.iter().position(|l| l.starts_with("< ")) {
        return Err(ParseError {
            line: line_no(i + at),
            kind: ParseErrorKind::ExternalBody,
        });
    }
    let body = (!body.is_empty()).then(|| body.join("\n"));
    Ok(Request {
        line: line_no(request_at),
        first_line: line_no(start),
        last_line: line_no(end - 1),
        method,
        url,
        headers,
        body,
        no_redirect,
        handlers_skipped,
    })
}
