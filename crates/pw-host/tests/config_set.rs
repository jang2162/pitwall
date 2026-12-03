//! 19-v1-plan V1-20 리뷰 B1: 링크로 Relay 에 붙은 owner 가 `config.set` 으로 그 머신의 `[mcp.http]` 를 쓰지 못한다
//! (`mcp.settings.set` 의 `editOnThatMachine` 과 같은 거절 — 18-m7-plan M7-25). 같은 부름이 Desktop 조립에서는 이 까닭으로 막히지
//! 않는다(Relay 조립의 판정이라는 것을 보인다).

mod common;

use std::sync::Arc;
use std::time::Duration;

use pw_core::Host as _;
use pw_rpc::{Caller, Role};
use serde_json::{Value, json};

async fn set_reason(assembled: &pw_host::Assembled, key: &str) -> Value {
    set_in(assembled, "SHA256:ab/settings", key).await["error"]["data"]["reason"].clone()
}

/// Host 범위 연결을 창 `window` 로 열어 전역 `key = true` 를 쓰고 응답 틀을 돌려준다.
async fn set_in(assembled: &pw_host::Assembled, window: &str, key: &str) -> Value {
    let mut conn = assembled
        .host
        .connect(Caller::new(Role::Owner).in_window(window))
        .await
        .unwrap();
    conn.sink.send(json!({
        "jsonrpc": "2.0", "id": 1, "method": "config.set",
        "params": {"scope": "global", "key": key, "value": true}
    }));
    tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_linked_owner_cannot_turn_on_the_relay_mcp_http_endpoint() {
    let tmp = tempfile::tempdir().unwrap();
    let relay = common::assemble_relay(
        &tmp.path().join("relay"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    for key in ["mcp.http.enabled", "db.grid_max_rows"] {
        assert_eq!(
            set_reason(&relay, key).await,
            json!("editOnThatMachine"),
            "{key}"
        );
    }
    assert!(!tmp.path().join("relay/config/settings.toml").exists());
    let desktop = common::assemble(
        &tmp.path().join("desktop"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    assert_ne!(
        set_reason(&desktop, "mcp.http.enabled").await,
        json!("editOnThatMachine")
    );
}

/// Desktop 조립이 앱의 설정 창 판정을 `config.set` 에 넘긴다: 설정 창이 아닌 창의 Host 범위 연결은 거절, 설정 창은 쓴다(델타 리뷰
/// F4 — 판정을 늘 참 · 늘 거짓으로 바꾸면 한쪽이 실패한다).
#[tokio::test(flavor = "multi_thread")]
async fn the_desktop_takes_writes_only_from_its_settings_window() {
    let tmp = tempfile::tempdir().unwrap();
    let desktop = common::assemble_with_settings_window(
        tmp.path(),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    for window in ["welcome", "project-a"] {
        let frame = set_in(&desktop, window, "db.grid_max_rows").await;
        assert_eq!(
            frame["error"]["data"]["reason"],
            json!("notSettingsWindow"),
            "{window}: {frame}"
        );
    }
    let mut conn = desktop
        .host
        .connect(Caller::new(Role::Owner).in_window("settings"))
        .await
        .unwrap();
    conn.sink.send(json!({
        "jsonrpc": "2.0", "id": 1, "method": "config.set",
        "params": {"scope": "global", "key": "db.grid_max_rows", "value": 500}
    }));
    let frame = tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(frame["result"]["changed"], json!(true), "{frame}");
}

/// `config.values`(V1-21): Relay 는 링크로 오는 설정 읽기를 거절한다 — 그 머신의 설정 경로 · 값을 이 Desktop 창에 보이지 않는다
/// (`config.set` 과 같은 `editOnThatMachine`). Desktop 의 설정 창은 읽는다.
#[tokio::test(flavor = "multi_thread")]
async fn a_linked_owner_cannot_read_the_relay_settings() {
    let tmp = tempfile::tempdir().unwrap();
    let read = async |assembled: &pw_host::Assembled| -> Value {
        let mut conn = assembled
            .host
            .connect(Caller::new(Role::Owner).in_window("settings"))
            .await
            .unwrap();
        conn.sink.send(json!({
            "jsonrpc": "2.0", "id": 1, "method": "config.values", "params": {}
        }));
        tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
            .await
            .unwrap()
            .unwrap()
    };
    let relay = common::assemble_relay(
        &tmp.path().join("relay"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    let frame = read(&relay).await;
    assert_eq!(
        frame["error"]["data"]["reason"],
        json!("editOnThatMachine"),
        "{frame}"
    );
    let desktop = common::assemble_with_settings_window(
        &tmp.path().join("desktop"),
        Arc::new(pw_db::secret::MemorySecretStore::new()),
        tokio::runtime::Handle::current(),
    );
    let frame = read(&desktop).await;
    assert!(frame["result"]["entries"].is_array(), "{frame}");
}
