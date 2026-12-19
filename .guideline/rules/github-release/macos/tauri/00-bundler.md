---
load: reference
when: "tauri build 로 macOS 앱을 서명·공증하는 릴리스 스텝(타깃·환경 변수·DMG)을 쓰거나 고칠 때"
---

# 번들러로 서명할 때

## 번들러가 서명하게 두면 키체인은 만들지 않되, 중간 인증서와 공증 검사는 그대로 한다

```yaml
- name: 빌드·서명·앱 공증
  env:
    APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
    APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
    APPLE_API_ISSUER: ${{ secrets.APPLE_API_ISSUER }}
    APPLE_API_KEY: ${{ secrets.APPLE_API_KEY }}
    APPLE_API_KEY_PATH: ${{ runner.temp }}/AuthKey_${{ secrets.APPLE_API_KEY }}.p8
    TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
  run: CI=true pnpm tauri build --target universal-apple-darwin --config '{"bundle":{"createUpdaterArtifacts":true}}'
```

- **Why:** `APPLE_CERTIFICATE` 를 주면 번들러가 임시 키체인을 만들어 서명하고, `APPLE_API_*` 가 있으면 앱을 공증·staple 한다. 하지만 **공증 변수가 없거나 `.p8` 를 찾지 못하면 「skipping app notarization」 경고만 남기고 성공한다.** 인증서 변수와 identity 가 둘 다 없으면 서명까지 건너뛰고 성공한다(자격이 있는데 Apple 이 거절하면 빌드가 실패한다). 그리고 번들러는 DMG 에 서명만 하고 공증하지 않는다.
- **How to apply:**
  - 이 스텝 앞에 `macos` 「서명」 의 G2 중간 인증서 스텝을 둔다.
  - `.p8` 는 앞 스텝에서 `APPLE_API_KEY_PATH` 자리에 푼다(`macos` 「공증」).
  - 이 스텝 뒤에 `macos` 「공증」 의 spctl 검사와 **DMG 공증·staple** 을 둔다.
  - 시크릿은 이 스텝의 `env` 에만 둔다.

## 번들러가 서명한 뒤에 번들에 파일을 넣지 않는다

동봉할 실행 파일(CLI, 사이드카)은 `bundle.externalBin`·`bundle.resources` 로 번들러가 넣게 한다. 번들 뒤에 넣어야 하면 번들러 서명을 끈다.

```bash
env -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD -u APPLE_SIGNING_IDENTITY \
    -u APPLE_API_ISSUER -u APPLE_API_KEY -u APPLE_API_KEY_PATH \
    pnpm tauri build --bundles app
# 파일을 넣은 뒤 macos 「서명」 의 순서(안쪽 → 번들)로 직접 서명하고, 앱 공증도 직접 한다
```

- **Why:** 서명한 번들에 파일을 더하면 봉인이 깨져 Gatekeeper 가 거절한다. 번들러는 그것을 모른다.
- **How to apply:**
  - 이 길을 고르면 「번들러가 서명하게 두면 …」 절의 env 를 빼고 빌드 스텝에 시크릿을 주지 않는다 — 빌드와 서명을 스텝으로 나눌 수 있게 된다.
  - updater 를 쓰면 `createUpdaterArtifacts` 를 켜지 않는다. 번들러가 만든 `.app.tar.gz` 에는 **서명하기 전 앱**이 들어간다. 서명·공증·staple 을 마친 앱으로 묶음을 직접 만든다.
    ```bash
    COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs -czf "$OUT/$base.app.tar.gz" -C "$(dirname "$APP")" "$(basename "$APP")"
    pnpm tauri signer sign --app-version "$VERSION" "$OUT/$base.app.tar.gz"
    ```
  - Developer ID 서명·공증이 안 된 앱으로는 묶음과 `latest.json` 을 만들지 않는다. 임시 서명 앱을 업데이트로 받으면 사용자가 준 권한(마이크·접근성)이 풀린다.

## universal 빌드는 두 Rust 타깃을 툴체인째 설치한다

```bash
rustup toolchain install "$(mise current rust)" --profile minimal --no-self-update \
  --target aarch64-apple-darwin,x86_64-apple-darwin
```

- **Why:** mise 캐시가 맞으면 rust 가 「설치됨」 으로 건너뛰어지는데, 새 러너의 rustup 에는 그 판이 없다. 그러면 `rustup target add` 가 deprecated 자동 설치로 넘어가 다른 판을 깔거나 실패한다. 버전 고정 없는 `dtolnay/rust-toolchain@stable` 은 저장소가 고정한 판과 어긋난다.
- **How to apply:** 판은 저장소의 고정 자리(`mise.toml`, `rust-toolchain.toml`) 하나에서 읽는다. 빌드 뒤 `macos` 「산출물 검사」 의 `lipo` 검사를 한다.

## 최소 macOS 를 `bundle.macOS.minimumSystemVersion` 에 적는다

- **Why:** 적지 않으면 10.13 이 들어가, 시험한 적 없는 macOS 에도 설치되고 실행 중에 깨질 수 있다.
- **How to apply:** 번들러 빌드에는 이 값이 `MACOSX_DEPLOYMENT_TARGET` 으로도 들어간다. `cargo build` 를 따로 부르는 실행 파일에는 직접 내보낸다(`macos` 「공증」).

## CI 에서는 `CI=true` 로 DMG 꾸미기를 건너뛴다

- **Why:** 번들러의 DMG 스크립트는 Finder AppleScript 로 창을 꾸미는데, 화면 없는 셸에서 `Failed running AppleScript`(exit 64)로 죽는다. `CI=true` 면 번들러가 꾸미기를 건너뛴다.
- **How to apply:** 패키지 스크립트에 박아 둔다(`"build:mac": "CI=true tauri build --target universal-apple-darwin"`). 에이전트 셸에서 로컬로 DMG 를 만들 때도 같다.

## 파일 이름에 공백이 있으면 올리기 전에 바꾼다

```bash
base="<앱-이름>_${VERSION}_universal"
cp "$BUNDLE/dmg/"*.dmg "$OUT/$base.dmg"
cp "$BUNDLE/macos/"*.app.tar.gz "$OUT/$base.app.tar.gz"
cp "$BUNDLE/macos/"*.app.tar.gz.sig "$OUT/$base.app.tar.gz.sig"
```

- **Why:** 번들러는 `productName` 그대로(공백 포함) 파일을 만들고, GitHub 는 올릴 때 공백을 점으로 바꾼다. 그러면 `latest.json` 의 URL 이 아무것도 가리키지 않아 **업데이트가 조용히 실패**한다.
- **How to apply:** 바꾼 이름을 `latest.json` 을 만드는 스크립트와 자산 목록 대조(`want.txt`)가 같이 쓴다. 이름과 URL 이 맞는지 테스트로 지킨다.
