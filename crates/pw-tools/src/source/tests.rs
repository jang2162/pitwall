//! 받기(HTTPS 만 · 리다이렉트 · 크기 · 시한) · zip 풀기(폴더 밖 이름 · 링크 · 폭탄) · `checksums.txt` · 태그 꼴.

use std::sync::Arc;
use std::time::{Duration, Instant};

use super::*;
use crate::fetch::{FetchError, MAX_REDIRECT_HOPS};
use crate::test_http::{FakeServer, Reply, zip_of};

#[tokio::test]
async fn fetch_refuses_non_https_urls_and_redirects() {
    let server = FakeServer::start().await;
    server.route("/ok", Reply::Body(b"hello".to_vec()));
    // 실제 받기(시험용이 아닌 것)는 루프백 http 도 받지 않는다.
    let real = Fetcher::new().unwrap();
    assert!(matches!(
        real.get(&server.url("/ok"), 1024, None).await,
        Err(FetchError::Insecure(_))
    ));
    assert_eq!(server.total(), 0, "nothing is sent for a refused URL");
    for bad in [
        "http://example.com/x",
        "ftp://example.com/x",
        "file:///etc/passwd",
        "not a url",
    ] {
        assert!(
            matches!(
                real.get(bad, 1024, None).await,
                Err(FetchError::Insecure(_))
            ),
            "{bad}"
        );
    }

    let f = Fetcher::for_loopback_tests();
    assert_eq!(
        f.get(&server.url("/ok"), 1024, None).await.unwrap(),
        b"hello"
    );
    // https 가 아닌 곳으로의 리다이렉트는 따라가지 않는다.
    server.route(
        "/to-http",
        Reply::Redirect("http://example.com/registry.json.zip".into()),
    );
    assert!(matches!(
        f.get(&server.url("/to-http"), 1024, None).await,
        Err(FetchError::Insecure(u)) if u.starts_with("http://example.com/")
    ));
    // 같은 서버 안의 리다이렉트는 상한까지 따라간다.
    server.route("/hop", Reply::Redirect(server.url("/ok")));
    assert_eq!(
        f.get(&server.url("/hop"), 1024, None).await.unwrap(),
        b"hello"
    );
    server.route("/loop", Reply::Redirect(server.url("/loop")));
    assert_eq!(
        f.get(&server.url("/loop"), 1024, None).await,
        Err(FetchError::TooManyRedirects)
    );
    assert_eq!(server.hits("/loop"), MAX_REDIRECT_HOPS + 1);
    server.route("/missing", Reply::Status(404));
    assert_eq!(
        f.get(&server.url("/missing"), 1024, None).await,
        Err(FetchError::Status(404))
    );
}

/// M7-34: 호출별 허용 호스트(`Fetcher::only_hosts`)는 첫 주소와 리다이렉트 마다 보고, 거절한 주소에는 요청을 보내지 않는다. 허용
/// 안의 다른 호스트로의 리다이렉트는 따라간다. 걸지 않은 받기는 그대로다.
#[tokio::test]
async fn only_hosts_checks_every_redirect_before_sending() {
    let (a, b, c) = (
        FakeServer::start().await,
        FakeServer::start().await,
        FakeServer::start().await,
    );
    b.route("/ok", Reply::Body(b"from b".to_vec()));
    c.route("/ok", Reply::Body(b"from c".to_vec()));
    a.route("/to-b", Reply::Redirect(b.url("/ok")));
    a.route("/to-c", Reply::Redirect(c.url("/ok")));
    let allowed: Vec<String> = [&a, &b].iter().map(|s| s.base.clone()).collect();
    let check: crate::fetch::HostCheck = Arc::new(move |u: &reqwest::Url| {
        let origin = u.origin().ascii_serialization();
        allowed.contains(&origin)
    });
    let plain = Fetcher::for_loopback_tests();
    let only = plain.only_hosts(check);
    assert_eq!(
        only.get(&a.url("/to-b"), 1024, None).await.unwrap(),
        b"from b"
    );
    assert!(matches!(
        only.get(&a.url("/to-c"), 1024, None).await,
        Err(FetchError::HostNotAllowed(_))
    ));
    assert!(matches!(
        only.get(&c.url("/ok"), 1024, None).await,
        Err(FetchError::HostNotAllowed(_))
    ));
    let mut file = tempfile::tempfile().unwrap();
    assert!(matches!(
        only.download(&a.url("/to-c"), &mut file, 1024, |_| {})
            .await,
        Err(FetchError::HostNotAllowed(_))
    ));
    assert_eq!(c.total(), 0, "nothing is sent to a refused host");
    assert_eq!(
        plain.get(&a.url("/to-c"), 1024, None).await.unwrap(),
        b"from c"
    );
}

/// M7-34 리뷰 권고 1: 리다이렉트를 직접 따라가도 시한은 받기 전체에 하나다 — hop 하나하나는 시한 안이어도 사슬 전체가 넘으면
/// 멈춘다(hop 마다의 시한만이면 hop 수만큼 길어진다).
#[tokio::test]
async fn the_timeout_covers_the_whole_redirect_chain() {
    let server = FakeServer::start().await;
    let hop = Duration::from_millis(400);
    server.route("/a", Reply::SlowRedirect(server.url("/b"), hop));
    server.route("/b", Reply::SlowRedirect(server.url("/c"), hop));
    server.route("/c", Reply::SlowRedirect(server.url("/ok"), hop));
    server.route("/ok", Reply::Body(b"done".to_vec()));
    let f = Fetcher::for_loopback_tests_with_timeout(Duration::from_millis(1000));
    let err = f.get(&server.url("/a"), 1024, None).await.unwrap_err();
    assert!(matches!(err, FetchError::Network(_)), "{err:?}");
    assert_eq!(server.hits("/ok"), 0, "the chain stopped before its end");
    let mut file = tempfile::tempfile().unwrap();
    assert!(matches!(
        f.download(&server.url("/a"), &mut file, 1024, |_| {}).await,
        Err(FetchError::Network(_))
    ));
    // 사슬 하나는 시한 안이면 끝까지 간다.
    let roomy = Fetcher::for_loopback_tests_with_timeout(Duration::from_secs(20));
    assert_eq!(
        roomy.get(&server.url("/c"), 1024, None).await.unwrap(),
        b"done"
    );
}

#[tokio::test]
async fn fetch_stops_at_the_size_limit_and_the_timeout() {
    let server = FakeServer::start().await;
    server.route("/sized", Reply::Body(vec![b'x'; 2048]));
    server.route("/unsized", Reply::Unsized(vec![b'x'; 2048]));
    server.route("/exact", Reply::Unsized(vec![b'x'; 1024]));
    let f = Fetcher::for_loopback_tests();
    for path in ["/sized", "/unsized"] {
        assert_eq!(
            f.get(&server.url(path), 1024, None).await,
            Err(FetchError::TooLarge { limit: 1024 }),
            "{path}"
        );
    }
    assert_eq!(
        f.get(&server.url("/exact"), 1024, None)
            .await
            .unwrap()
            .len(),
        1024
    );

    server.route("/hang", Reply::Hang);
    let f = Fetcher::for_loopback_tests_with_timeout(Duration::from_millis(500));
    let start = Instant::now();
    assert!(matches!(
        f.get(&server.url("/hang"), 1024, None).await,
        Err(FetchError::Network(_))
    ));
    // 시한(0.5 s)으로 끝난다 — 넉넉한 감시 상한은 기기 부하를 견디게 둔다.
    assert!(
        start.elapsed() < Duration::from_secs(20),
        "{:?}",
        start.elapsed()
    );
}

#[test]
fn unzip_takes_registry_json_and_rejects_unsafe_archives() {
    let good = zip_of(&[("registry.json", b"[]")]);
    assert_eq!(unzip_registry(&good).unwrap(), b"[]");

    let reject = |bytes: &[u8], what: &str| {
        let e = unzip_with(bytes, 1024, 4).unwrap_err();
        assert!(e.contains(what), "{e}");
    };
    reject(
        &zip_of(&[("registry.json", b"[]"), ("../evil", b"x")]),
        "outside",
    );
    reject(
        &zip_of(&[("registry.json", b"[]"), ("a/../../evil", b"x")]),
        "outside",
    );
    reject(
        &zip_of(&[("registry.json", b"[]"), ("/etc/evil", b"x")]),
        "outside",
    );
    reject(
        &zip_of(&[("registry.json", b"[]"), ("C:/evil", b"x")]),
        "outside",
    );
    reject(
        &zip_of(&[("registry.json", b"[]"), ("a\\..\\evil", b"x")]),
        "outside",
    );
    reject(
        &zip_of(&[
            ("registry.json", b"[]"),
            ("a", b""),
            ("b", b""),
            ("c", b""),
            ("d", b""),
        ]),
        "entries",
    );
    reject(&zip_of(&[("other.json", b"[]")]), "no registry.json");
    // 압축 폭탄: 1 MiB 의 같은 글자는 1 KiB 남짓으로 줄지만 풀면 상한(1 KiB)을 넘는다.
    let bomb = zip_of(&[("registry.json", &vec![b' '; 1 << 20])]);
    assert!(bomb.len() < 8 * 1024, "{}", bomb.len());
    reject(&bomb, "unpacks to");
    // 두 항목의 합으로 넘는 것도.
    reject(
        &zip_of(&[("registry.json", &[b' '; 600]), ("pad", &[b' '; 600])]),
        "unpacks to",
    );

    let mut link = std::io::Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut link);
        let opts = zip::write::SimpleFileOptions::default();
        w.start_file("registry.json", opts).unwrap();
        std::io::Write::write_all(&mut w, b"[]").unwrap();
        w.add_symlink("link", "/etc/passwd", opts).unwrap();
        w.finish().unwrap();
    }
    reject(&link.into_inner(), "symbolic link");
    assert!(unzip_registry(b"not a zip").is_err());
}

#[test]
fn checksums_and_tags() {
    let sums = "B083DF38b9f548ac40a9341c5f573c5f1bb228b9f97cc166fa8350e4bf973b94  registry.json\n\
                2ef62c6eda948f975d80d2b0841ea944d1a538ae3c6b6d04ed7a55037cdeba7a *registry.json.zip\n\
                zz  other\n";
    assert_eq!(
        checksum_for(sums, "registry.json").as_deref(),
        Some("b083df38b9f548ac40a9341c5f573c5f1bb228b9f97cc166fa8350e4bf973b94")
    );
    assert_eq!(
        checksum_for(sums, "registry.json.zip").as_deref(),
        Some("2ef62c6eda948f975d80d2b0841ea944d1a538ae3c6b6d04ed7a55037cdeba7a")
    );
    assert_eq!(checksum_for(sums, "other"), None);
    assert_eq!(checksum_for(sums, "missing"), None);

    for ok in ["2026-11-01-batty-dew", "2025-01-02-a-b2-c"] {
        assert!(valid_version(ok), "{ok}");
    }
    for bad in [
        "",
        "2026-11-01",
        "2026-11-01-",
        "2026-11-01-Batty-dew",
        "2026-11-01-a/../b",
        "../2026-11-01-a",
        "2026_11_01-a",
        "2026-11-01-a--b",
        &format!("2026-11-01-{}", "a".repeat(64)),
    ] {
        assert!(!valid_version(bad), "{bad}");
    }
}

/// 리뷰 F7: 실제 HTTPS(rustls · 루트 인증서 · github.com → 객체 저장소 리다이렉트)로 고정 판 산출물을 받아 고정 해시와 견준다.
/// 네트워크가 필요해 기본 시험에서 빠진다 — `cargo nextest run -p pw-tools --run-ignored only -E 'test(/live_tools_/)'`
/// (CONTRIBUTING.md 「도구 registry」).
#[tokio::test]
#[ignore = "network: downloads the pinned registry artifact from GitHub"]
async fn live_tools_the_pinned_registry_artifact_downloads_over_https() {
    let pinned = crate::pinned::Pinned::builtin();
    let f = Fetcher::new().unwrap();
    let zip = f
        .get(&pinned.registry.url, MAX_REGISTRY_ZIP_BYTES, None)
        .await
        .unwrap();
    assert_eq!(sha256_hex(&zip), pinned.registry.sha256);
    let json = unzip_registry(&zip).unwrap();
    assert_eq!(sha256_hex(&json), pinned.registry.json_sha256);
}
