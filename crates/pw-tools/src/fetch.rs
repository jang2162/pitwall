//! 받기 — HTTPS 만(리다이렉트도), 크기 상한(결정 M4-D17).
//!
//! registry 산출물(M4-03)이 쓰고, 설치기(M4-04)가 같은 규칙 위에 넓힌다 — [`Fetcher::download`] 는 파일로 흘려 쓰며 SHA-256 을
//! 함께 세고, 설치용 클라이언트([`Fetcher::for_install`])는 전체 시한 대신 쉬는 시간 시한을 둔다(수백 MB 를 받는 동안 끊지 않게).
//! 받은 바이트는 미신뢰다 — 해시 확인은 부르는 쪽이 한다.
//!
//! 리다이렉트는 reqwest 에 맡기지 않고 직접 따라간다 — 주소마다(첫 주소와 리다이렉트 마다) 「HTTPS 만」 과 호출별 허용 호스트
//! ([`Fetcher::only_hosts`])를 보고, 거절한 주소에는 요청을 보내지 않는다. reqwest 의 리다이렉트 정책은 클라이언트에 하나라
//! 호출마다 다른 호스트 목록을 둘 수 없다(M7-34).

use std::sync::Arc;
use std::time::Duration;

use sha2::{Digest, Sha256};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// 설치 받기: 이만큼 바이트가 오지 않으면 끊는다(전체 시한은 없다).
const INSTALL_READ_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_REDIRECTS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    /// 리다이렉트가 상한([`MAX_REDIRECT_HOPS`])을 넘었다.
    TooManyRedirects,
    /// `https://` 가 아니다(리다이렉트 대상 포함).
    Insecure(String),
    /// 호출이 정한 허용 호스트([`Fetcher::only_hosts`]) 밖이다(리다이렉트 대상 포함). 그 호스트.
    HostNotAllowed(String),
    /// 상한을 넘었다.
    TooLarge { limit: usize },
    /// 2xx 가 아닌 답.
    Status(u16),
    /// 연결 · 시한 · TLS 등.
    Network(String),
    /// 받은 것을 디스크에 쓰지 못했다.
    Io(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::TooManyRedirects => write!(f, "more than {MAX_REDIRECTS} redirects"),
            FetchError::Insecure(url) => write!(f, "refusing a non-https URL: {url}"),
            FetchError::HostNotAllowed(host) => {
                write!(
                    f,
                    "refusing {host}, which is not one of the known hosts for this download"
                )
            }
            FetchError::TooLarge { limit } => write!(f, "response is larger than {limit} bytes"),
            FetchError::Status(code) => write!(f, "server answered {code}"),
            FetchError::Network(e) => write!(f, "network error: {e}"),
            FetchError::Io(e) => write!(f, "cannot write the download: {e}"),
        }
    }
}

impl std::error::Error for FetchError {}

/// 리다이렉트를 따라가는 횟수의 상한.
pub const MAX_REDIRECT_HOPS: usize = MAX_REDIRECTS;

/// 호출별 허용 호스트 검사([`Fetcher::only_hosts`]): 받을 주소(첫 주소 · 리다이렉트 대상)를 받아 허용이면 참.
pub type HostCheck = Arc<dyn Fn(&reqwest::Url) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct Fetcher {
    client: reqwest::Client,
    loopback_http: bool,
    hosts: Option<HostCheck>,
    /// 받기 하나(리다이렉트 사슬과 본문 전체)의 시한. 클라이언트의 시한은 요청(hop)마다 걸리므로 리다이렉트를 직접 따라가는
    /// 지금은 따로 둔다 — 없으면 hop 수만큼 길어진다(M7-34 리뷰 권고 1). 쉬는 시간 시한만 두는 설치용은 `None`.
    total: Option<Duration>,
}

/// `https://` 이거나, 시험에서만 `http://127.0.0.1`.
fn allowed(url: &reqwest::Url, loopback_http: bool) -> bool {
    match url.scheme() {
        "https" => url.host_str().is_some_and(|h| !h.is_empty()),
        "http" => {
            loopback_http
                && matches!(
                    url.host(),
                    Some(url::Host::Ipv4(ip)) if ip.is_loopback()
                )
        }
        _ => false,
    }
}

impl Fetcher {
    pub fn new() -> Result<Fetcher, FetchError> {
        Fetcher::build(false)
    }

    /// 시험의 가짜 HTTP 서버(`http://127.0.0.1:<포트>`)를 받는다. 그 밖은 [`Fetcher::new`] 와 같다.
    #[cfg(test)]
    pub(crate) fn for_loopback_tests() -> Fetcher {
        Fetcher::build(true).unwrap()
    }

    /// 시한을 줄인 시험용.
    #[cfg(test)]
    pub(crate) fn for_loopback_tests_with_timeout(timeout: Duration) -> Fetcher {
        Fetcher::build_with(true, timeout).unwrap()
    }

    /// 설치기(M4-04)의 받기: 전체 시한 없이 쉬는 시간 시한([`INSTALL_READ_TIMEOUT`])만 둔다. 그 밖(HTTPS 만 · 리다이렉트 검사)은
    /// [`Fetcher::new`] 와 같다.
    pub fn for_install() -> Result<Fetcher, FetchError> {
        Fetcher::build_inner(false, Timeouts::Idle(INSTALL_READ_TIMEOUT))
    }

    /// [`Fetcher::for_install`] 의 시험용(가짜 HTTP 서버).
    #[cfg(test)]
    pub(crate) fn for_install_loopback_tests() -> Fetcher {
        Fetcher::build_inner(true, Timeouts::Idle(INSTALL_READ_TIMEOUT)).unwrap()
    }

    fn build(loopback_http: bool) -> Result<Fetcher, FetchError> {
        Fetcher::build_with(loopback_http, REQUEST_TIMEOUT)
    }

    fn build_with(loopback_http: bool, timeout: Duration) -> Result<Fetcher, FetchError> {
        Fetcher::build_inner(loopback_http, Timeouts::Total(timeout))
    }

    fn build_inner(loopback_http: bool, timeouts: Timeouts) -> Result<Fetcher, FetchError> {
        // 데스크톱 업데이터와 같은 암호 제공자(ring). 이미 걸려 있으면 그대로 둔다.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let mut builder = reqwest::Client::builder();
        if loopback_http {
            // 시험의 가짜 서버(127.0.0.1)에 사람 · CI 의 프록시 설정이 끼지 않게.
            builder = builder.no_proxy();
        }
        builder = match timeouts {
            Timeouts::Total(timeout) => builder
                .connect_timeout(CONNECT_TIMEOUT.min(timeout))
                .timeout(timeout),
            Timeouts::Idle(idle) => builder
                .connect_timeout(CONNECT_TIMEOUT.min(idle))
                .read_timeout(idle),
        };
        let client = builder
            .user_agent(concat!("pitwall/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| FetchError::Network(e.to_string()))?;
        let total = match timeouts {
            Timeouts::Total(timeout) => Some(timeout),
            Timeouts::Idle(_) => None,
        };
        Ok(Fetcher {
            client,
            loopback_http,
            hosts: None,
            total,
        })
    }

    /// 같은 클라이언트로, 받을 주소마다(첫 주소 · 리다이렉트 대상) `check` 가 허락한 호스트만 받는 받기. 거절하면
    /// [`FetchError::HostNotAllowed`] 이고 그 주소에는 요청을 보내지 않는다.
    pub fn only_hosts(&self, check: HostCheck) -> Fetcher {
        Fetcher {
            hosts: Some(check),
            ..self.clone()
        }
    }

    /// 주소 하나를 보낸다 — 리다이렉트(301 · 302 · 303 · 307 · 308)는 상한([`MAX_REDIRECTS`])까지 따라가며, 보내기 전마다 주소를
    /// 검사한다. 답의 상태는 부르는 쪽이 본다.
    async fn send(&self, url: &str, accept: Option<&str>) -> Result<reqwest::Response, FetchError> {
        let mut current =
            reqwest::Url::parse(url).map_err(|_| FetchError::Insecure(url.to_owned()))?;
        let mut redirects = 0;
        loop {
            if !allowed(&current, self.loopback_http) {
                return Err(FetchError::Insecure(if redirects == 0 {
                    url.to_owned()
                } else {
                    current.to_string()
                }));
            }
            if let Some(check) = &self.hosts
                && !check(&current)
            {
                return Err(FetchError::HostNotAllowed(
                    current.host_str().unwrap_or_default().to_owned(),
                ));
            }
            let mut request = self.client.get(current.clone());
            if let Some(accept) = accept {
                request = request.header("Accept", accept);
            }
            let response = request.send().await.map_err(|e| classify(&e))?;
            let follow = matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308);
            let Some(location) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .filter(|_| follow)
            else {
                return Ok(response);
            };
            if redirects >= MAX_REDIRECTS {
                return Err(FetchError::TooManyRedirects);
            }
            current = location
                .to_str()
                .ok()
                .and_then(|l| current.join(l).ok())
                .ok_or_else(|| {
                    FetchError::Network("a redirect without a usable Location".into())
                })?;
            redirects += 1;
        }
    }

    /// 받기 전체를 [`Self::total`] 시한 안에 둔다.
    async fn within_total<T>(
        &self,
        work: impl Future<Output = Result<T, FetchError>>,
    ) -> Result<T, FetchError> {
        match self.total {
            Some(total) => tokio::time::timeout(total, work).await.unwrap_or_else(|_| {
                Err(FetchError::Network(format!(
                    "the download took longer than {} s",
                    total.as_secs_f32()
                )))
            }),
            None => work.await,
        }
    }

    /// `url` 을 받아 바이트로. `limit` 을 넘으면 받다가 멈춘다.
    pub async fn get(
        &self,
        url: &str,
        limit: usize,
        accept: Option<&str>,
    ) -> Result<Vec<u8>, FetchError> {
        self.within_total(self.get_inner(url, limit, accept)).await
    }

    async fn get_inner(
        &self,
        url: &str,
        limit: usize,
        accept: Option<&str>,
    ) -> Result<Vec<u8>, FetchError> {
        let mut response = self.send(url, accept).await?;
        let status = response.status();
        if !status.is_success() {
            return Err(FetchError::Status(status.as_u16()));
        }
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(FetchError::TooLarge { limit });
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| classify(&e))? {
            if body.len() + chunk.len() > limit {
                return Err(FetchError::TooLarge { limit });
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}

/// [`Fetcher::download`] 의 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Downloaded {
    /// 받은 바이트 수.
    pub size: u64,
    /// 소문자 16진수 SHA-256.
    pub sha256: String,
}

impl Fetcher {
    /// `url` 을 `file` 에 흘려 쓰며 SHA-256 을 센다. `limit` 은 이 파일이 쓸 수 있는 바이트(`Content-Length` 가 넘으면 받지 않고,
    /// 흘려 받다가 넘으면 그 자리에서 멈춘다). `progress` 는 받은 조각마다 그 바이트 수로 불린다. 실패하면 파일에 쓴 것은 부르는
    /// 쪽이 지운다.
    pub async fn download(
        &self,
        url: &str,
        file: &mut std::fs::File,
        limit: u64,
        progress: impl FnMut(u64),
    ) -> Result<Downloaded, FetchError> {
        self.within_total(self.download_inner(url, file, limit, progress))
            .await
    }

    async fn download_inner(
        &self,
        url: &str,
        file: &mut std::fs::File,
        limit: u64,
        mut progress: impl FnMut(u64),
    ) -> Result<Downloaded, FetchError> {
        use std::io::Write as _;
        let mut response = self.send(url, None).await?;
        let status = response.status();
        if !status.is_success() {
            return Err(FetchError::Status(status.as_u16()));
        }
        let too_large = || FetchError::TooLarge {
            limit: usize::try_from(limit).unwrap_or(usize::MAX),
        };
        if response.content_length().is_some_and(|n| n > limit) {
            return Err(too_large());
        }
        let mut hasher = Sha256::new();
        let mut size: u64 = 0;
        while let Some(chunk) = response.chunk().await.map_err(|e| classify(&e))? {
            let n = chunk.len() as u64;
            if size + n > limit {
                return Err(too_large());
            }
            file.write_all(&chunk)
                .map_err(|e| FetchError::Io(e.to_string()))?;
            hasher.update(&chunk);
            size += n;
            progress(n);
        }
        file.flush().map_err(|e| FetchError::Io(e.to_string()))?;
        Ok(Downloaded {
            size,
            sha256: hex(&hasher.finalize()),
        })
    }
}

#[derive(Clone, Copy)]
enum Timeouts {
    /// 요청 전체의 시한.
    Total(Duration),
    /// 바이트가 오지 않는 시간의 시한.
    Idle(Duration),
}

/// reqwest 오류 안에 [`FetchError`] 가 있으면 그것, 아니면 네트워크 오류.
fn classify(e: &reqwest::Error) -> FetchError {
    let mut source: Option<&dyn std::error::Error> = Some(e);
    while let Some(s) = source {
        if let Some(f) = s.downcast_ref::<FetchError>() {
            return f.clone();
        }
        source = s.source();
    }
    FetchError::Network(e.to_string())
}

/// 소문자 16진수 SHA-256.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(digest: &[u8]) -> String {
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}
