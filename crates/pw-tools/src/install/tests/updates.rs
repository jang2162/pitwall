//! `tools.updates` 의 네트워크(M7-26 ① — 06 D56 가벼움): 웹뷰가 창을 띄울 때마다 부르므로 설치본이 없으면 registry 를 받지 않는다.

use std::time::SystemTime;

use crate::pinned::PinnedRegistry;

use crate::source::{Endpoints, RegistryMode};
use crate::test_http::{Reply, zip_of};

use super::*;

const PINNED_ZIP: &str = "/pinned/registry.json.zip";

/// 고정 판을 가짜 서버의 zip 으로 가리키고 그 판의 캐시가 없는(새 프로필) registry.
fn registry_without_the_pinned_cache(fx: &Fx) -> Arc<ToolsRegistry> {
    let json = br#"[]"#.to_vec();
    let zip = zip_of(&[("registry.json", &json)]);
    fx.server.route(PINNED_ZIP, Reply::Body(zip.clone()));
    let builtin = Pinned::builtin();
    let pinned = Pinned {
        registry: PinnedRegistry {
            version: "2026-11-01-pinned-one".into(),
            url: fx.server.url(PINNED_ZIP),
            sha256: sha256_hex(&zip),
            json_sha256: sha256_hex(&json),
        },
        bundled: builtin.bundled,
        unpinned: builtin.unpinned,
        artifacts: Vec::new(),
        patched: Vec::new(),
    };
    let r = ToolsRegistry::with_parts(pinned, Overrides::default(), Index::snapshot())
        .with_test_network(
            Endpoints {
                latest_api: fx.server.url("/api/latest"),
                release_base: fx.server.url("/download"),
            },
            Arc::new(SystemTime::now),
        );
    r.attach_fixed(fx.tmp.path().join("cache"), RegistryMode::Pinned);
    Arc::new(r)
}

/// 받기는 뒤에서 돈다(`ensure` 가 띄운다) — 받은 수가 `want` 가 되거나 1초가 지날 때까지 기다린다.
async fn hits_after(fx: &Fx, path: &str, want: usize) -> usize {
    for _ in 0..100 {
        if fx.server.hits(path) >= want {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    fx.server.hits(path)
}

/// 설치본이 없으면 `tools.updates` 는 고정 판 캐시가 없어도 받지 않는다(빈 프로젝트 기동이 GitHub 로 나가지 않는다). 설치본이
/// 생기면 지금처럼 고정 판을 받아 견준다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn updates_without_installed_tools_do_not_fetch_the_registry() {
    let fx = Fx::new().await;
    let registry = registry_without_the_pinned_cache(&fx);
    let installer = fx.installer(Arc::clone(&registry), Limits::default());

    let answer = methods::updates(&installer).await.unwrap();
    assert!(answer.items.is_empty());
    // 받았다면 뒤에서 하나가 온다 — 기다려도 0 이어야 한다.
    assert_eq!(hits_after(&fx, PINNED_ZIP, 1).await, 0);
    assert_eq!(fx.server.hits("/api/latest"), 0);

    // 설치본(기록 파일)이 하나라도 있으면 지금 판을 준비한다 — 고정 판 캐시가 없으므로 받는다.
    let dir = fx.layout().package_dir("demo");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(fx.layout().record_path("demo"), b"{}").unwrap();
    methods::updates(&installer).await.unwrap();
    assert_eq!(hits_after(&fx, PINNED_ZIP, 1).await, 1);
    assert_eq!(fx.server.hits("/api/latest"), 0);
}
