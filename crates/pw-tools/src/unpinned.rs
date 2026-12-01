//! 고정하지 않는 번들(06-roadmap.md 결정 D86 — kotlin-lsp)의 무결성: 배포처 체크섬.
//!
//! kotlin-server 는 EAP 빌드라 빌드 날짜 + 30일에 만료된다 — 판 · 해시를 앱 바이너리에 고정하면 한 달마다 썩는다. 그래서 판은
//! 최신 registry 의 정의를 따르고([`crate::ToolsRegistry::index_for`]), 받은 파일은 고정 해시 대신 **배포처가 파일 옆에 올린
//! `<주소>.sha256`** 과 대조한다. `scripts/tools-registry-bump.mjs` 가 고정 해시를 적을 때 읽는 것과 같은 출처다(kotlin-lsp 의
//! GitHub 릴리스에는 자산이 없어 API `digest` 가 없다 — 확인 2026-12-01).
//!
//! 한계(문서에 그대로 적는다 — 07 §4.4 「Kotlin 예외」): 파일과 대조값이 **같은 서버**라 그 서버가 뚫리면 막지 못한다. 막는 것은
//! 전송 · 미러 · CDN 의 변조뿐이라 HTTPS 위에 더하는 몫이 작다. 그래서 체크섬 상태를 고정 해시(`pinned`)와 다른 `vendor` 로
//! 기록 · 표시한다. 대조값을 못 얻으면(오프라인 · 404 · 꼴이 틀림) 설치하지 않는다 — 「체크섬 없음」 으로 설치하는 길은 없다.
//!
//! 대조값을 얻는 곳은 [`expected_sha256`] 하나다. 더 강한 출처(서명 · 다른 서버의 값)로 바꿀 때는 이 함수만 바꾼다.

use crate::fetch::{FetchError, Fetcher};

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
