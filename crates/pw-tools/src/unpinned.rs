//! 고정하지 않는 번들(06-roadmap.md 결정 D86 — kotlin-lsp)의 무결성: 배포처 체크섬.
//!
//! kotlin-server 는 EAP 빌드라 빌드 날짜 + 30일에 만료된다 — 판 · 해시를 앱 바이너리에 고정하면 한 달마다 썩는다. 그래서 판은
//! 최신 registry 의 정의를 따르고([`crate::ToolsRegistry::index_for`]), 받은 파일은 고정 해시 대신 **배포처가 파일 옆에 올린
//! `<주소>.sha256`** 과 대조한다. `scripts/tools-registry-bump.mjs` 가 고정 해시를 적을 때 읽는 것과 같은 출처다(kotlin-lsp 의
//! GitHub 릴리스에는 자산이 없어 API `digest` 가 없다 — 확인 2026-12-01).
//!
//! 한계(문서에 그대로 적는다 — 07 「LSP · DAP · 포매터 설치 — Mason registry」 의 「Kotlin 예외」): 파일과 대조값이 **같은 서버**라 그 서버가 뚫리면 막지 못한다. 막는 것은
//! 전송 · 미러 · CDN 의 변조뿐이라 HTTPS 위에 더하는 몫이 작다. 그래서 체크섬 상태를 고정 해시(`pinned`)와 다른 `vendor` 로
//! 기록 · 표시한다. 대조값을 못 얻으면(오프라인 · 404 · 꼴이 틀림) 설치하지 않는다 — 「체크섬 없음」 으로 설치하는 길은 없다.
//!
//! 대조값을 얻는 곳은 [`expected_sha256`] 하나다. 더 강한 출처(서명 · 다른 서버의 값)로 바꿀 때는 이 함수만 바꾼다.
//!
//! 고정하지 않아도 되는 패키지와 그 정의가 받을 수 있는 호스트는 [`ALLOWED`] 가 정한다(리뷰 권고 — D86 이 허락한 범위 밖으로
//! 넓어지지 않게, 받은 최신 registry 가 주소를 다른 호스트로 바꾸면 그 판을 설치하지 않게). 정의의 주소뿐 아니라 받기(파일과
//! `.sha256`)의 **리다이렉트 마다** 그 호스트를 이 목록으로 본다 — 설치기가 받기에 호출별 허용 호스트를 건다
//! ([`crate::fetch::Fetcher::only_hosts`], M7-34). 관측된 리다이렉트 대상 `download-cdn.jetbrains.com` 이 목록에 있다(확인
//! 2026-12-01).

use crate::fetch::{FetchError, Fetcher};

/// 고정하지 않아도 되는 패키지(06-roadmap.md 결정 D86) → 그 정의의 받을 주소가 가리켜도 되는 호스트. `registry.toml` 의 `unpinned`
/// 는 이 안에 있어야 한다(`registry_tool check`).
pub const ALLOWED: &[(&str, &[&str])] = &[
    (
        "kotlin-lsp",
        &["download.jetbrains.com", "download-cdn.jetbrains.com"],
    ),
    // 설치기 시험의 가짜 패키지(가짜 서버 주소).
    #[cfg(test)]
    ("demo", &["fake.test", "cdn.fake.test"]),
];

/// `name` 이 고정하지 않아도 되는 패키지면 그 호스트 목록.
pub fn allowed_hosts(name: &str) -> Option<&'static [&'static str]> {
    ALLOWED.iter().find(|(n, _)| *n == name).map(|(_, h)| *h)
}

/// 받을 주소 `url` 이 `name` 의 허용 호스트인가.
pub fn host_allowed(name: &str, url: &str) -> bool {
    let Some(hosts) = allowed_hosts(name) else {
        return false;
    };
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|h| hosts.contains(&h.as_str()))
}

/// 판 `candidate` 가 `installed` 보다 새가. 두 판의 숫자 마디(첫 숫자부터 `.` 로 나눈 것 — `kotlin-lsp/v271.3588.0` → 271 · 3588 · 0)를
/// 견준다. 어느 쪽이든 그 꼴이 아니면 `None`(견줄 수 없다).
pub fn is_newer(candidate: &str, installed: &str) -> Option<bool> {
    fn parts(v: &str) -> Option<Vec<u64>> {
        let start = v.find(|c: char| c.is_ascii_digit())?;
        v[start..].split('.').map(|p| p.parse().ok()).collect()
    }
    Some(parts(candidate)? > parts(installed)?)
}

/// `<주소>.sha256` 의 상한(바이트). `sha256sum` 꼴 한 줄 — 64자 해시와 파일 이름.
const MAX_CHECKSUM_BYTES: usize = 4 * 1024;

/// 받을 파일 `url` 의 배포처 SHA-256(소문자 16진수). 받기 규칙(HTTPS 만 · 리다이렉트도 · 상한)은 `fetcher` 의 것이다. 못 얻으면
/// 사람에게 보일 까닭.
pub async fn expected_sha256(fetcher: &Fetcher, url: &str) -> Result<String, String> {
    let checksum_url = format!("{url}.sha256");
    let body = fetcher
        .get(&checksum_url, MAX_CHECKSUM_BYTES, None)
        .await
        .map_err(|e| match e {
            FetchError::Status(code) => format!(
                "the distributor publishes no checksum for this file ({checksum_url}: HTTP {code}) — not installing"
            ),
            FetchError::HostNotAllowed(host) => format!(
                "the distributor's checksum ({checksum_url}) was redirected to {host}, which is not one of this tool's known hosts — not installing"
            ),
            e => format!(
                "could not get the distributor's checksum ({checksum_url}: {e}) — not installing; check the network and try again"
            ),
        })?;
    parse_checksum(&body).ok_or_else(|| {
        format!("the distributor's checksum {checksum_url} is not a SHA-256 — not installing")
    })
}

/// `sha256sum` 꼴(`<64자 16진수>[ *]<이름>` 또는 해시만)의 첫 칸. 대소문자는 소문자로.
pub fn parse_checksum(body: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(body).ok()?.trim();
    let first = text.split_whitespace().next()?;
    let rest = &text[first.len()..];
    // 여러 줄이면 다른 파일의 값이 섞인 것이다 — 어느 줄인지 고르지 않는다.
    if rest.contains('\n') {
        return None;
    }
    (first.len() == 64 && first.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| first.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_and_hosts() {
        assert_eq!(
            is_newer("kotlin-lsp/v271.3588.0", "kotlin-lsp/v263.7084.0"),
            Some(true)
        );
        assert_eq!(
            is_newer("kotlin-lsp/v263.7084.0", "kotlin-lsp/v271.3588.0"),
            Some(false)
        );
        assert_eq!(
            is_newer("kotlin-lsp/v271.3588.0", "kotlin-lsp/v271.3588.0"),
            Some(false)
        );
        assert_eq!(
            is_newer("kotlin-lsp/v271.10.0", "kotlin-lsp/v271.9.0"),
            Some(true)
        );
        assert_eq!(is_newer("latest", "kotlin-lsp/v271.3588.0"), None);
        assert!(host_allowed(
            "kotlin-lsp",
            "https://download.jetbrains.com/language-server/kotlin-server/1/x.tar.gz"
        ));
        assert!(!host_allowed("kotlin-lsp", "https://evil.example/x.tar.gz"));
        assert!(!host_allowed(
            "kotlin-lsp",
            "https://download.jetbrains.com.evil.example/x"
        ));
        assert!(!host_allowed(
            "rust-analyzer",
            "https://download.jetbrains.com/x"
        ));
    }

    #[test]
    fn reads_the_vendor_checksum_line() {
        let h = "b403bf8a54bd458e3ba6731cf8abb3340be08b439c03576dfc02b13faf3694b8";
        // download.jetbrains.com 의 실제 꼴(263.7084.0 aarch64 .sit 의 .sha256).
        assert_eq!(
            parse_checksum(format!("{h} *kotlin-server-263.7084.0-aarch64.sit").as_bytes()),
            Some(h.into())
        );
        assert_eq!(parse_checksum(format!("{h}\n").as_bytes()), Some(h.into()));
        assert_eq!(parse_checksum(h.to_uppercase().as_bytes()), Some(h.into()));
        for bad in [
            String::new(),
            "not a hash".into(),
            h[..63].to_owned(),
            format!("{h}0"),
            format!("{h}  a.sit\n{h}  b.sit"),
            "<html>404</html>".into(),
        ] {
            assert_eq!(parse_checksum(bad.as_bytes()), None, "{bad}");
        }
    }
}
