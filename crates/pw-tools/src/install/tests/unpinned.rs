//! 고정하지 않는 번들(06-roadmap.md 결정 D86 — kotlin-lsp): 배포처 `<주소>.sha256` 과 대조해 설치한다. 대조값을 못 얻거나 다르면
//! 설치하지 않는다(「체크섬 없음」 설치 없음). 업데이트 · 되돌리기는 다른 번들과 같다.

use crate::methods::ToolChecksum;
use crate::test_http::Reply;

use super::*;

const BIN: &str = "demo/bin/demo";

fn demo_archive(marker: &str) -> Vec<u8> {
    targz(&[
        Entry::Dir("demo/"),
        Entry::Dir("demo/bin/"),
        Entry::File(
            BIN,
            format!("#!/bin/sh\necho {marker}\n").into_bytes(),
            0o755,
        ),
    ])
}

fn demo_pkg(version: &str) -> Value {
    files_pkg(
        "demo",
        version,
        &[("demo.tar.gz", &format!("/demo-{version}.tar.gz"))],
        &[("demo", BIN)],
        &["MIT"],
    )
}

/// `demo` 가 번들이지만 고정하지 않는 registry(고정 행 없음).
fn unpinned_registry(version: &str) -> Arc<ToolsRegistry> {
    let json = json!({"registry": "test", "packages": [demo_pkg(version)]}).to_string();
    let mut pinned = pinned_toml(&[]);
    pinned.bundled = vec!["demo".into()];
    pinned.unpinned = vec!["demo".into()];
    Arc::new(ToolsRegistry::with_parts(
        pinned,
        Overrides::default(),
        Index::from_snapshot_json(&json).unwrap(),
    ))
}

/// 판 `version` 의 보관 파일과 배포처 체크섬(실제 꼴 — `<해시> *<이름>`)을 가짜 서버에 둔다.
fn serve(fx: &Fx, version: &str, body: &[u8], checksum: Option<String>) {
    let path = format!("/demo-{version}.tar.gz");
    fx.server.route(&path, Reply::Body(body.to_vec()));
    if let Some(line) = checksum {
        fx.server
            .route(&format!("{path}.sha256"), Reply::Body(line.into_bytes()));
    }
}

fn line_for(body: &[u8], version: &str) -> String {
    format!("{} *demo-{version}.tar.gz\n", sha256_hex(body))
}

async fn install(installer: &Arc<ToolsInstaller>) -> Result<methods::ToolInstallResult, RpcError> {
    installer
        .install(&settings_grant(), "demo", None, None, false)
        .await
}

/// 배포처 체크섬과 같으면 설치하고, 확인 값 · 결과 · 설치 기록의 체크섬 상태는 `vendor` 다(고정 해시와 다르게 보인다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_matching_distributor_checksum_installs_as_vendor() {
    let fx = Fx::new().await;
    let body = demo_archive("v1");
    serve(&fx, "1.0.0", &body, Some(line_for(&body, "1.0.0")));
    let installer = fx.installer(unpinned_registry("1.0.0"), Limits::default());
    let ask = install(&installer).await.expect_err("asks first");
    assert_eq!(ask.code, code::CONFIRM_REQUIRED);
    assert_eq!(ask.data.as_ref().unwrap()["checksum"], "vendor");
    fx.consent(&installer, "demo");
    let result = install(&installer).await.unwrap();
    assert_eq!(result.outcome, InstallOutcome::Installed);
    assert_eq!(result.checksum, ToolChecksum::Vendor);
    let record = fx.layout().read_record("demo").unwrap().unwrap();
    assert_eq!(record.current, "1.0.0");
    assert_eq!(
        record.current_entry().unwrap().checksum,
        ToolChecksum::Vendor
    );
    assert_eq!(fx.server.hits("/demo-1.0.0.tar.gz.sha256"), 1);
}

/// 받은 파일이 배포처 체크섬과 다르면 설치 전체가 실패하고(단계 `checksum`) 아무것도 남지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_distributor_checksum_mismatch_refuses_the_install() {
    let fx = Fx::new().await;
    let body = demo_archive("v1");
    let other = demo_archive("tampered");
    serve(&fx, "1.0.0", &body, Some(line_for(&other, "1.0.0")));
    let installer = fx.installer(unpinned_registry("1.0.0"), Limits::default());
    fx.consent(&installer, "demo");
    let err = install(&installer).await.unwrap_err();
    assert_eq!(err.code, code::INSTALL_FAILED, "{err:?}");
    assert_eq!(err.data.as_ref().unwrap()["stage"], "checksum");
    assert!(
        err.message.contains("distributor's checksum"),
        "{}",
        err.message
    );
    assert!(fx.layout().read_record("demo").unwrap().is_none());
    assert!(!fx.layout().version_dir("demo", "1.0.0").exists());
}

/// 배포처 체크섬을 얻지 못하면(없음 · 서버 오류 · 꼴이 틀림) 받지도 않고 설치하지 않는다 — 「체크섬 없음」 으로 떨어지지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_distributor_checksum_nothing_is_installed() {
    for (case, checksum) in [
        ("missing", None),
        ("server error", Some(Reply::Status(503))),
        (
            "not a hash",
            Some(Reply::Body(b"<html>sorry</html>".to_vec())),
        ),
    ] {
        let fx = Fx::new().await;
        let body = demo_archive("v1");
        serve(&fx, "1.0.0", &body, None);
        if let Some(reply) = checksum {
            fx.server.route("/demo-1.0.0.tar.gz.sha256", reply);
        }
        let installer = fx.installer(unpinned_registry("1.0.0"), Limits::default());
        fx.consent(&installer, "demo");
        let err = install(&installer).await.unwrap_err();
        assert_eq!(err.code, code::INSTALL_FAILED, "{case}: {err:?}");
        assert_eq!(err.data.as_ref().unwrap()["stage"], "checksum", "{case}");
        assert!(
            err.message.contains("not installing"),
            "{case}: {}",
            err.message
        );
        assert_eq!(
            fx.server.hits("/demo-1.0.0.tar.gz"),
            0,
            "{case}: downloaded anyway"
        );
        assert!(fx.layout().read_record("demo").unwrap().is_none(), "{case}");
    }
}

/// 확인은 체크섬 상태가 약해질 때만 다시 묻는다: 고정 해시(`pinned`)로 확인한 패키지가 고정하지 않는 번들이 되면 한 번 묻고, 그
/// 뒤 `vendor` 판끼리는 묻지 않는다(결정 D86 — 판마다 묻지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn consent_is_asked_again_once_when_pinned_becomes_vendor() {
    let fx = Fx::new().await;
    let body = demo_archive("v1");
    serve(&fx, "1.0.0", &body, Some(line_for(&body, "1.0.0")));
    let installer = fx.installer(unpinned_registry("1.0.0"), Limits::default());
    // 예전 Pitwall(고정 번들)에서 확인한 기록.
    let (resolved, licenses, _) = installer.resolve("demo").unwrap();
    let store = ConsentStore::new(&fx.state());
    store
        .record(
            "demo",
            ConsentEntry {
                licenses: licenses.clone(),
                source_domains: source_domains(&resolved),
                version: "0.9.0".into(),
                confirmed_at_ms: 1,
                checksum: Some(ToolChecksum::Pinned),
            },
        )
        .unwrap();
    let ask = install(&installer)
        .await
        .expect_err("pinned → vendor asks again");
    assert_eq!(ask.code, code::CONFIRM_REQUIRED);
    fx.consent(&installer, "demo");
    install(&installer).await.unwrap();

    // 새 판(여전히 `vendor`)은 묻지 않는다.
    let body2 = demo_archive("v2");
    serve(&fx, "2.0.0", &body2, Some(line_for(&body2, "2.0.0")));
    installer.registry().replace_index_for_tests(
        Index::from_snapshot_json(
            &json!({"registry": "test2", "packages": [demo_pkg("2.0.0")]}).to_string(),
        )
        .unwrap(),
    );
    let updated = installer
        .install(&settings_grant(), "demo", None, None, true)
        .await
        .unwrap();
    assert_eq!(updated.version, "2.0.0");
}

/// 업데이트 알림 · 업데이트 · 되돌리기: registry 의 판이 설치본보다 새면 `tools.updates` 에 `vendor` 로 나오고, 업데이트는 이전 판을
/// 남기며, 되돌리기는 링크만 돌린다(다시 받지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unpinned_bundle_updates_and_rolls_back() {
    let fx = Fx::new().await;
    let v1 = demo_archive("v1");
    let v2 = demo_archive("v2");
    serve(&fx, "1.0.0", &v1, Some(line_for(&v1, "1.0.0")));
    serve(&fx, "2.0.0", &v2, Some(line_for(&v2, "2.0.0")));
    let installer = fx.installer(unpinned_registry("1.0.0"), Limits::default());
    fx.consent(&installer, "demo");
    install(&installer).await.unwrap();
    assert!(methods::updates_of(&installer).unwrap().items.is_empty());

    installer.registry().replace_index_for_tests(
        Index::from_snapshot_json(
            &json!({"registry": "test2", "packages": [demo_pkg("2.0.0")]}).to_string(),
        )
        .unwrap(),
    );
    let updates = methods::updates_of(&installer).unwrap();
    assert_eq!(updates.items.len(), 1);
    let u = &updates.items[0];
    assert_eq!(
        (
            u.installed.as_str(),
            u.available.as_str(),
            u.checksum,
            u.confirm_required
        ),
        ("1.0.0", "2.0.0", ToolChecksum::Vendor, false)
    );
    let updated = installer
        .install(&settings_grant(), "demo", None, None, true)
        .await
        .unwrap();
    assert_eq!(
        (updated.version.as_str(), updated.previous.as_deref()),
        ("2.0.0", Some("1.0.0"))
    );
    assert_eq!(updated.checksum, ToolChecksum::Vendor);

    let back = installer.rollback(&settings_grant(), "demo").await.unwrap();
    assert_eq!(back.current, "1.0.0");
    assert_eq!(back.previous.as_deref(), Some("2.0.0"));
    assert_eq!(
        fx.server.hits("/demo-1.0.0.tar.gz"),
        1,
        "rollback downloads nothing"
    );
}

/// 고정하지 않는 번들의 정의가 받은 파일 꼴이 아니면(npm 등 — 배포처 체크섬을 얻을 길이 없다) 설치하지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unpinned_bundle_that_is_not_a_file_download_is_refused() {
    let fx = Fx::new().await;
    let json = json!({"registry": "test", "packages": [{
        "name": "demo", "description": "test", "homepage": "https://example.test",
        "licenses": ["MIT"], "languages": [], "categories": ["LSP"],
        "source": {"id": "pkg:npm/demo@1.0.0"},
        "bin": {"demo": "npm:demo"},
    }]})
    .to_string();
    let mut pinned = pinned_toml(&[]);
    pinned.bundled = vec!["demo".into()];
    pinned.unpinned = vec!["demo".into()];
    let registry = Arc::new(ToolsRegistry::with_parts(
        pinned,
        Overrides::default(),
        Index::from_snapshot_json(&json).unwrap(),
    ));
    let installer = fx.installer(registry, Limits::default());
    let err = install(&installer).await.unwrap_err();
    assert_eq!(err.code, code::UNSUPPORTED, "{err:?}");
    assert_eq!(err.data.as_ref().unwrap()["reason"], "checksum");
}
