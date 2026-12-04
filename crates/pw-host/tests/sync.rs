//! 19-v1-plan V1-29: 설정 동기화 메서드(`sync.*`)는 Desktop 조립에서 설정 창만 부르고, Relay 조립에는 없다 — 링크로 붙은 다른
//! 기기가 그 머신의 동기화 저장소 주소를 정하거나 동기화를 돌리지 못한다.

mod common;

use std::sync::Arc;
use std::time::Duration;

use pw_core::Host as _;
use pw_rpc::{Caller, Role};
use serde_json::{Value, json};

async fn call(assembled: &pw_host::Assembled, window: &str, method: &str, params: Value) -> Value {
    let mut conn = assembled
        .host
        .connect(Caller::new(Role::Owner).in_window(window))
        .await
        .unwrap();
    conn.sink.send(json!({
        "jsonrpc": "2.0", "id": 1, "method": method, "params": params
    }));
    tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_settings_window_of_the_desktop_sets_up_sync() {
    let tmp = tempfile::tempdir().unwrap();
    let desktop = common::assemble_with_settings_window(
        &tmp.path().join("desktop"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    let configure = json!({"repo": "git@example.com:me/settings.git", "enabled": false});
    let refused = call(&desktop, "project-a", "sync.configure", configure.clone()).await;
    assert_eq!(
        refused["error"]["data"]["reason"],
        json!("notSettingsWindow")
    );
    assert!(!tmp.path().join("desktop/data/sync").exists());
    let done = call(&desktop, "settings", "sync.configure", configure).await;
    assert_eq!(
        done["result"]["repo"],
        json!("git@example.com:me/settings.git"),
        "{done}"
    );
    for (method, params) in [
        ("sync.review.list", Value::Null),
        ("sync.review.accept", json!({})),
        ("sync.review.discard", json!({})),
        // 충돌 고르기 · 첫 동기화 갈래를 실은 동기화도 같은 관문이다(V1-30).
        (
            "sync.run",
            json!({
                "resolutions": [{"file": "settings.toml", "key": "editor.font_size", "pick": "remote",
                    "local": "16", "remote": "14", "base": "13"}],
                "first": "takeRepository",
            }),
        ),
    ] {
        let refused = call(&desktop, "project-a", method, params.clone()).await;
        assert_eq!(
            refused["error"]["data"]["reason"],
            json!("notSettingsWindow"),
            "{method}"
        );
        let done = call(&desktop, "settings", method, params).await;
        assert!(done["error"].is_null(), "{method}: {done}");
    }
    let status = call(&desktop, "settings", "sync.status", Value::Null).await;
    assert_eq!(status["result"]["enabled"], json!(false), "{status}");

    let relay = common::assemble_relay(
        &tmp.path().join("relay"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    let names: Vec<String> = relay
        .host
        .router()
        .methods()
        .into_iter()
        .map(|m| m.name.to_string())
        .collect();
    assert!(names.iter().any(|n| n == "config.keys"));
    assert!(!names.iter().any(|n| n.starts_with("sync.")), "{names:?}");
}
