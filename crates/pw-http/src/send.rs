//! 요청 하나를 보내고 응답을 받는다.
//!
//! - **리다이렉트**: 기본은 따른다(최대 [`Limits::max_redirects`]). 요청에 `# @no-redirect` 가 있으면 3xx 를 그대로 돌려준다.
//! - **TLS 검증**: 기본은 켠다(플랫폼 검증기 — reqwest 의 rustls). 사람이 그 요청에 「검증 끄기」 를 고르면 끄고, 응답에
//!   [`HttpResponse::insecure`] 를 실어 화면이 그 응답마다 경고한다. 파일 · 환경 파일로는 끌 수 없다(저장소의 파일이 사람 모르게
//!   검증을 끄지 않게).
//! - **응답 크기 상한**: 본문은 [`Limits::max_body`] 까지만 읽고 나머지는 받지 않는다([`HttpResponse::truncated`]).
//! - **시한**: 요청 전체(연결 · 보내기 · 본문 읽기)에 [`Limits::timeout`].
//! - 압축은 청하지 않는다(`Accept-Encoding` 을 보내지 않는다 — 사람이 머리로 적으면 그대로 보내고 본문은 받은 바이트 그대로다).
//!
//! 돌려주는 모든 글(머리 값 · 본문 · 보낸 URL · 오류)은 [`Redactor`] 로 가린 뒤다. 로그에는 메서드 · 상태 · 크기 · 시간만 남긴다
//! (URL · 머리 · 본문 · 변수 값은 남기지 않는다).

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::vars::Redactor;

/// 보내기의 상한.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// 응답 본문을 이만큼까지만 읽는다.
    pub max_body: usize,
    /// 요청 전체의 시한.
    pub timeout: Duration,
    pub max_redirects: usize,
}

/// 응답 본문의 기본 상한(1 MiB). 화면은 이것을 글로 그린다.
pub const DEFAULT_MAX_BODY: usize = 1024 * 1024;
/// 기본 시한.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
/// 사람이 고를 수 있는 시한의 범위.
pub const TIMEOUT_RANGE: std::ops::RangeInclusive<Duration> =
    Duration::from_secs(1)..=Duration::from_secs(300);

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_body: DEFAULT_MAX_BODY,
            timeout: DEFAULT_TIMEOUT,
            max_redirects: 10,
        }
    }
}

/// 변수를 푼 요청.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub follow_redirects: bool,
}

/// 보내기 선택(사람이 고른 것).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Options {
    /// TLS 인증서 검증을 끈다.
    pub insecure: bool,
    pub limits: Limits,
    /// 시스템 프록시 설정을 따른다(시험의 가짜 서버는 끈다).
    pub system_proxy: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            insecure: false,
            limits: Limits::default(),
            system_proxy: true,
        }
    }
}

/// 응답 머리 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpHeader {
    pub name: String,
    pub value: String,
}

/// `http.send` 의 답.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    /// 보낸 메서드.
    pub method: String,
    /// 보낸 URL(변수를 푼 뒤 — 비밀은 가렸다).
    pub url: String,
    /// 리다이렉트를 따랐으면 마지막 URL(가렸다). 아니면 `null`.
    pub final_url: Option<String>,
    pub status: u16,
    /// 상태의 이유 글(`OK` 등). 모르는 코드면 `null`.
    pub reason: Option<String>,
    /// `HTTP/1.1` 등.
    pub version: String,
    /// 받은 차례 그대로(같은 이름이 여럿일 수 있다). 값은 가렸다.
    pub headers: Vec<HttpHeader>,
    /// 본문 글(UTF-8 로 읽힐 때만 — 가렸다). 바이너리면 `null`.
    pub body: Option<String>,
    /// 본문이 UTF-8 이 아니다(글로 그리지 않는다).
    pub binary: bool,
    /// 읽은 본문 바이트 수(상한까지).
    #[specta(type = pw_rpc::JsNumber)]
    pub body_bytes: u64,
    /// 상한에서 잘랐다 — 나머지는 받지 않았다.
    pub truncated: bool,
    /// 읽는 상한(바이트).
    #[specta(type = pw_rpc::JsNumber)]
    pub max_body: u64,
    /// 첫 바이트를 보낸 때부터 본문을 다 읽을 때까지(밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub elapsed_ms: u64,
    /// TLS 검증을 끄고 보냈다(화면이 경고한다).
    pub insecure: bool,
    /// 본문 끝의 응답 처리기를 돌리지 않았다.
    pub handlers_skipped: bool,
}

/// 보내기 실패.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendError {
    pub reason: SendFailure,
    /// 가린 글.
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SendFailure {
    /// URL · 메서드 · 머리가 HTTP 로 보낼 수 없는 꼴이다.
    Invalid,
    Connect,
    Timeout,
    Redirect,
    Other,
}

fn invalid(message: impl Into<String>) -> SendError {
    SendError {
        reason: SendFailure::Invalid,
        message: message.into(),
    }
}

/// http · https 만. 스킴이 없으면 http 로 본다.
fn checked_url(url: &str) -> Result<reqwest::Url, SendError> {
    let url = url.trim();
    let full = if url.contains("://") {
        url.to_owned()
    } else {
        format!("http://{url}")
    };
    let parsed =
        reqwest::Url::parse(&full).map_err(|e| invalid(format!("the URL is not valid: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(invalid(format!(
            "only http and https URLs are sent (not `{}`)",
            parsed.scheme()
        )));
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err(invalid("the URL has no host"));
    }
    Ok(parsed)
}

fn client(options: &Options, follow: bool) -> Result<reqwest::Client, SendError> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let limits = options.limits;
    let mut builder = reqwest::Client::builder()
        .timeout(limits.timeout)
        .connect_timeout(limits.timeout.min(Duration::from_secs(10)))
        .user_agent(concat!("pitwall/", env!("CARGO_PKG_VERSION")))
        .redirect(if follow {
            reqwest::redirect::Policy::limited(limits.max_redirects)
        } else {
            reqwest::redirect::Policy::none()
        });
    if !options.system_proxy {
        builder = builder.no_proxy();
    }
    if options.insecure {
        builder = builder.tls_danger_accept_invalid_certs(true);
    }
    builder.build().map_err(|e| SendError {
        reason: SendFailure::Other,
        message: format!("cannot build the HTTP client: {}", e.without_url()),
    })
}

fn classify(e: reqwest::Error, redactor: &Redactor) -> SendError {
    let reason = if e.is_timeout() {
        SendFailure::Timeout
    } else if e.is_redirect() {
        SendFailure::Redirect
    } else if e.is_connect() {
        SendFailure::Connect
    } else if e.is_builder() || e.is_request() && e.url().is_none() {
        SendFailure::Invalid
    } else {
        SendFailure::Other
    };
    // URL 은 떼고(비밀이 쿼리에 있을 수 있다), 남은 글도 가린다. 원인 사슬을 이어 적는다(「error sending request」 만으로는 모른다).
    let e = e.without_url();
    let mut message = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(s) = source {
        message.push_str(": ");
        message.push_str(&s.to_string());
        source = s.source();
    }
    SendError {
        reason,
        message: redactor.redact(&message),
    }
}

/// 보낸다. `handlers_skipped` 는 답에 그대로 싣는다.
pub async fn send(
    request: &Prepared,
    options: &Options,
    redactor: &Redactor,
    handlers_skipped: bool,
) -> Result<HttpResponse, SendError> {
    let url = checked_url(&request.url).map_err(|e| SendError {
        message: redactor.redact(&e.message),
        ..e
    })?;
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| invalid(format!("`{}` is not an HTTP method", request.method)))?;
    let client = client(options, request.follow_redirects)?;
    let mut builder = client.request(method.clone(), url.clone());
    for (name, value) in &request.headers {
        let name = reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| {
            invalid(format!(
                "`{}` is not a valid header name",
                redactor.redact(name)
            ))
        })?;
        let value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| invalid(format!("the value of header `{name}` is not valid")))?;
        builder = builder.header(name, value);
    }
    if let Some(body) = &request.body {
        builder = builder.body(body.clone());
    }
    let max = options.limits.max_body;
    let started = Instant::now();
    let read = async {
        let mut response = builder.send().await?;
        let mut body: Vec<u8> = Vec::new();
        let mut truncated = false;
        while let Some(chunk) = response.chunk().await? {
            let room = max - body.len();
            if chunk.len() > room {
                body.extend_from_slice(&chunk[..room]);
                truncated = true;
                break;
            }
            body.extend_from_slice(&chunk);
        }
        Ok::<_, reqwest::Error>((response, body, truncated))
    };
    // 본문 읽기까지 시한 안이다(reqwest 의 `timeout` 이 본문 읽기도 덮지만 상한을 한 번 더 건다).
    let (response, body, truncated) = tokio::time::timeout(options.limits.timeout, read)
        .await
        .map_err(|_| SendError {
            reason: SendFailure::Timeout,
            message: format!(
                "no complete response within {} s",
                options.limits.timeout.as_secs()
            ),
        })?
        .map_err(|e| classify(e, redactor))?;
    let elapsed = started.elapsed();
    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| HttpHeader {
            name: name.as_str().to_owned(),
            value: redactor.redact(&String::from_utf8_lossy(value.as_bytes())),
        })
        .collect();
    let final_url = (response.url() != &url).then(|| redactor.redact(response.url().as_str()));
    let (text, binary) = match String::from_utf8(body.clone()) {
        Ok(text) => (Some(redactor.redact(&text)), false),
        // 잘린 끝이 UTF-8 문자 가운데일 수 있다 — 그 몇 바이트만 빼고 다시 본다.
        Err(_) if truncated => match std::str::from_utf8(&body) {
            Err(e) if e.error_len().is_none() => (
                Some(redactor.redact(&String::from_utf8_lossy(&body[..e.valid_up_to()]))),
                false,
            ),
            _ => (None, true),
        },
        Err(_) => (None, true),
    };
    tracing::info!(
        target: "pw_http",
        method = %method,
        status = status.as_u16(),
        bytes = body.len(),
        truncated,
        insecure = options.insecure,
        elapsed_ms = elapsed.as_millis() as u64,
        "request sent"
    );
    Ok(HttpResponse {
        method: method.to_string(),
        url: redactor.redact(url.as_str()),
        final_url,
        status: status.as_u16(),
        reason: status.canonical_reason().map(str::to_owned),
        version: format!("{:?}", response.version()),
        headers,
        body: text,
        binary,
        body_bytes: body.len() as u64,
        truncated,
        max_body: max as u64,
        elapsed_ms: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
        insecure: options.insecure,
        handlers_skipped,
    })
}
