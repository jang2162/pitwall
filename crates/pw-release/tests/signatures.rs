//! 공개 실행의 서명 검사(`pw_release::verify_signatures` — `pw-release verify-signatures`). 시험 입력은
//! `tests/fixtures/signatures/`:
//!
//! - `updater.pub` — **시험 전용** minisign 공개키(Tauri 서명 도구의 꼴). 비밀키는 저장소에 없다(만들고 버렸다). 운영 키도,
//!   `tests/fixtures/relay/updater.pub` 의 키도 아니다.
//! - `release/` — 공개 실행의 산출물 폴더 꼴: 가짜 updater 산출물 셋(글 한 줄)과 `relay-manifest.json`(`fixtures/relay` 의 것과 같은
//!   바이트), 그리고 각각을 그 키로 `tauri signer sign --app-version 1.2.3` 한 `.sig`.
//! - `other-key.*.sig` 는 다른 키로, `other-version.app.tar.gz.sig` 는 `--app-version 1.2.4` 로 서명했다.
//!
//! 다시 만드는 법: `pnpm --filter @pitwall/desktop exec tauri signer generate --ci -p <암호> -w <임시>/a.key` 로 키를 만들고
//! `a.key.pub` 를 `updater.pub` 로, `tauri signer sign -k "$(cat a.key)" -p <암호> --app-version 1.2.3 <파일>` 로 서명한 뒤
//! 비밀키를 지운다.

use std::path::{Path, PathBuf};

use pw_release::{updater_pubkey, verify_signatures};

const VERSION: &str = "1.2.3";

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/signatures")
        .join(name)
}

fn public_key() -> String {
    std::fs::read_to_string(fixture("updater.pub")).unwrap()
}

/// `release/` 를 임시 폴더로 옮긴 사본 — 시험이 서명 하나를 바꿔 끼운다.
fn release_copy() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for entry in std::fs::read_dir(fixture("release")).unwrap() {
        let path = entry.unwrap().path();
        std::fs::copy(&path, dir.path().join(path.file_name().unwrap())).unwrap();
    }
    dir
}

fn error(dir: &Path, version: &str) -> String {
    verify_signatures(dir, &public_key(), version)
        .unwrap_err()
        .to_string()
}

/// 짝인 키 · 같은 판의 서명은 넷 다 통과한다.
#[test]
fn signatures_from_the_paired_key_verify() {
    let verified = verify_signatures(&fixture("release"), &public_key(), VERSION).unwrap();
    assert_eq!(
        verified,
        [
            "Pitwall.app.tar.gz",
            "Pitwall_1.2.3_amd64.AppImage",
            "Pitwall_1.2.3_x64_en-US.msi",
            "relay-manifest.json",
        ]
    );
}

/// 다른 키의 서명은 updater 산출물이든 Relay 매니페스트든 실패한다 — 운영 키가 앱 공개키의 짝이 아닌 경우.
#[test]
fn a_signature_from_another_key_fails() {
    let dir = release_copy();
    std::fs::copy(
        fixture("other-key.app.tar.gz.sig"),
        dir.path().join("Pitwall.app.tar.gz.sig"),
    )
    .unwrap();
    let e = error(dir.path(), VERSION);
    assert!(
        e.starts_with("Pitwall.app.tar.gz: the signature does not verify"),
        "{e}"
    );

    let dir = release_copy();
    std::fs::copy(
        fixture("other-key.relay-manifest.json.sig"),
        dir.path().join("relay-manifest.json.sig"),
    )
    .unwrap();
    let e = error(dir.path(), VERSION);
    assert!(
        e.starts_with("relay-manifest.json: the relay manifest signature does not verify"),
        "{e}"
    );
}

/// 짝인 키라도 다른 판으로 서명했으면 실패한다 — 산출물 하나만 달라도, 폴더 전체가 다른 판이어도.
#[test]
fn a_signature_for_another_version_fails() {
    let dir = release_copy();
    std::fs::copy(
        fixture("other-version.app.tar.gz.sig"),
        dir.path().join("Pitwall.app.tar.gz.sig"),
    )
    .unwrap();
    assert_eq!(
        error(dir.path(), VERSION),
        "Pitwall.app.tar.gz: signed for 1.2.4, not 1.2.3"
    );
    assert_eq!(
        error(&fixture("release"), "1.2.4"),
        "Pitwall.app.tar.gz: signed for 1.2.3, not 1.2.4"
    );
}

/// 서명은 산출물의 바이트를 덮는다 — 서명 뒤에 바뀐 산출물, 다른 산출물의 서명, 빠진 서명은 실패한다.
#[test]
fn a_changed_artifact_or_a_missing_signature_fails() {
    let dir = release_copy();
    std::fs::write(dir.path().join("Pitwall_1.2.3_x64_en-US.msi"), "changed\n").unwrap();
    let e = error(dir.path(), VERSION);
    assert!(
        e.starts_with("Pitwall_1.2.3_x64_en-US.msi: the signature does not verify"),
        "{e}"
    );

    let dir = release_copy();
    std::fs::copy(
        dir.path().join("Pitwall_1.2.3_x64_en-US.msi"),
        dir.path().join("Pitwall.app.tar.gz"),
    )
    .unwrap();
    std::fs::copy(
        dir.path().join("Pitwall_1.2.3_x64_en-US.msi.sig"),
        dir.path().join("Pitwall.app.tar.gz.sig"),
    )
    .unwrap();
    assert_eq!(
        error(dir.path(), VERSION),
        "Pitwall.app.tar.gz: the signature is for another file (\"Pitwall_1.2.3_x64_en-US.msi\")"
    );

    let dir = release_copy();
    std::fs::remove_file(dir.path().join("Pitwall_1.2.3_amd64.AppImage.sig")).unwrap();
    let e = error(dir.path(), VERSION);
    assert!(e.contains("Pitwall_1.2.3_amd64.AppImage.sig"), "{e}");
}

/// CLI 는 공개키를 데스크톱의 `tauri.conf.json` 에서 읽는다 — 앱에 든 것과 같은 값이다.
#[test]
fn the_public_key_is_read_from_the_shipped_tauri_conf() {
    let conf = include_str!("../../../apps/desktop/src-tauri/tauri.conf.json");
    let key = updater_pubkey(conf).unwrap();
    assert!(
        key.starts_with("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6"),
        "{key}"
    );
    assert!(updater_pubkey("{}").is_err());
}
