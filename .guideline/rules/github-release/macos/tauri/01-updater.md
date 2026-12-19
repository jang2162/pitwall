---
load: reference
when: "Tauri updater 의 서명 키·latest.json·업데이트 묶음을 만들거나 고치거나, 설치된 앱이 업데이트를 받지 못할 때"
---

# updater

## updater 산출물은 릴리스 빌드에서만 켠다

`bundle.createUpdaterArtifacts` 는 `tauri.conf.json` 에 두지 않고, 릴리스 빌드에 `--config '{"bundle":{"createUpdaterArtifacts":true}}'`(또는 `--config tauri.release.conf.json`)로 합친다.

- **Why:** 설정 파일에서 켜 두면 updater 비밀 키가 없는 사람의 로컬 빌드가 서명 단계에서 실패한다.
- **How to apply:** 릴리스용 설정 조각을 파일로 두면 테스트가 그 값을 지킬 수 있다.

## `requireSignedVersion: true` 를 켜고, 서명에 버전이 실리게 한다

- **Why:** 이 설정이 없으면 옛날에 정상 서명한 묶음을 **더 높은 버전이라고 속여** `latest.json` 에 걸 수 있다 — 서명은 맞으니 앱이 받는다. 켜면 앱이 서명의 trusted comment 에 든 버전을 매니페스트 버전과 대조한다.
- **How to apply:** `tauri build` 중에 서명하면 버전이 들어간다. 빌드 뒤에 따로 서명하면 `tauri signer sign --app-version "$VERSION" <파일>` 로 버전을 넣는다. CLI 와 `tauri-plugin-updater` 가 모두 2.12.0 이상이어야 한다. 이 설정을 켠 앱은 버전이 없는 서명(옛 CLI, `--app-version` 빠뜨림)을 모두 거절한다.

## 올리기 전에 `.sig` 를 앱에 박힌 공개 키로 검증한다

빌드 전에는 `plugins.updater.pubkey` 가 자리 표시 값이면 죽고, 빌드 뒤에는 `.sig` 의 키 ID 가 그 공개 키와 같은지, trusted comment 의 버전이 `$VERSION` 인지 본다.

```bash
grep -q REPLACE_WITH_ src-tauri/tauri.conf.json && { echo "::error::updater pubkey 가 자리 표시 값이다"; exit 1; }
<서명 검증 스크립트> "$OUT/$base.app.tar.gz" "$OUT/$base.app.tar.gz.sig" --version "$VERSION"
```

- **Why:** CI 의 비밀 키와 앱의 공개 키가 짝이 아니어도 **빌드는 성공한다.** 그 릴리스를 받은 기존 사용자의 업데이트는 서명 불일치로 조용히 실패하고, 공개 뒤에는 되돌릴 수 없다.
- **How to apply:** 검증 스크립트는 minisign 서명을 읽어 키 ID 를 비교하고, ED 서명이면 BLAKE2b-512 로 줄인 뒤 공개 키로 검증한다. 「키 ID 가 다르다」 가 나오면 보관한 짝을 찾아 시크릿을 고친다 — **앱의 공개 키를 바꾸지 않는다**(설치된 앱은 옛 공개 키를 갖고 있다).

## `latest.json` 은 모든 플랫폼 항목을 채우고, universal 묶음은 두 macOS 키에 같이 적는다

```json
{
  "version": "X.Y.Z",
  "notes": "https://github.com/<owner>/<repo>/releases/tag/vX.Y.Z",
  "pub_date": "<RFC 3339>",
  "platforms": {
    "darwin-aarch64": { "signature": "<.sig 내용>", "url": "https://github.com/<owner>/<repo>/releases/download/vX.Y.Z/<앱-이름>_X.Y.Z_universal.app.tar.gz" },
    "darwin-x86_64":  { "signature": "<같은 값>", "url": "<같은 값>" }
  }
}
```

- **Why:** 앱은 `<os>-<arch>-<설치 형식>`(macOS 는 `darwin-aarch64-app`)을 먼저 찾고, 없으면 `<os>-<arch>` 를 찾는다(플러그인 2.10 이상. 그 전 판은 뒤의 것만 찾는다). 한 아키텍처만 적으면 다른 쪽 설치본은 업데이트를 못 받는다. 플러그인은 버전을 비교하기 **전에** 파일 전체를 검사하므로, 빈 항목 하나가 모든 플랫폼의 업데이트를 깬다.
- **How to apply:** `url` 은 https 이고 실제 자산 이름(공백 없음)을 가리킨다. Linux 를 같이 내면 `linux-x86_64-appimage` 키를 쓴다(`tauri-plugin-updater` 2.10 이상). 맨 `linux-x86_64` 를 쓰면 deb·rpm 설치본도 그 키로 내려와 AppImage 를 받으려 든다. AppImage 만 내는 저장소는 맨 키를 써도 된다. 매니페스트를 만드는 스크립트는 빠진 플랫폼·빈 값에서 죽는다.

## 한 저장소에서 여러 제품을 릴리스하면 `releases/latest` 대신 고정 릴리스를 본다

`endpoints` 를 `releases/download/<앱>-latest/latest.json` 으로 두고, 버전 릴리스를 공개한 **뒤** 그 고정 릴리스의 `latest.json` 만 갈아 끼운다.

- **Why:** 「Latest」 는 저장소에 하나다. 다른 제품의 릴리스가 Latest 가 되면 거기에는 `latest.json` 이 없어 업데이트가 멈춘다.
- **How to apply:** 버전 릴리스는 `--latest=false` 로 낸다. 갈아 끼우는 잡은 한 줄로 세우고(`concurrency`), 이미 더 높은 버전을 가리키면 건너뛴다. 고정 릴리스와 그 태그는 지우지 않는다. 첫 배포 전에 정한다 — 설치된 앱은 옛 주소를 계속 본다.

## 업데이트 묶음 안의 앱도 staple 돼 있는지 본다

```bash
mkdir -p "$RUNNER_TEMP/chk" && tar -xzf "$OUT/$base.app.tar.gz" -C "$RUNNER_TEMP/chk"
xcrun stapler validate "$RUNNER_TEMP/chk/<앱 이름>.app"
```

- **Why:** 업데이트로 설치되는 것은 DMG 가 아니라 `.app.tar.gz` 안의 앱이다. DMG 만 확인하면 업데이트 사용자만 Gatekeeper 에 막힌다.
- **How to apply:** `latest.json` 은 Release 의 **마지막** 자산으로 확인하고, 초안 → 목록 대조 → 공개 순서(`github-release` 「GitHub Release 만들기」)를 지킨다. `latest.json` 이 없는 Release 가 latest 가 되면 업데이트가 멈춘다.

## 운영 updater 키는 저장소 코드를 돌리지 않는 잡에서만 쓴다(PR dry-run 이 있을 때)

- **Why:** 시크릿을 참조하는 잡의 러너에는 그 값이 내려가서, 같은 잡에서 도는 PR 코드(빌드 스크립트, npm 의존성)가 읽을 수 있다. updater 키는 새면 바꿀 수 없다. 태그 실행에서만 키를 쓰는 저장소는 이 위험이 작다.
- **How to apply:** 빌드 잡은 일회용 키(`tauri signer generate` 를 실행 중에)로 서명하고 그 `.sig` 는 버린다. 공개 실행에서만 checkout 하지 않는 서명 잡이 artifact 를 받아, lockfile 과 같은 판의 CLI 로 다시 서명한다 — `pnpm dlx @tauri-apps/cli@<판> signer sign --app-version "$VERSION" <파일>`. 공개 키와의 대조(「올리기 전에 …」 절)는 **다시 서명한 `.sig`** 로 공개 직전에 한다. `tauri signer sign` 은 앱의 공개 키와 짝인지 보지 않는다. 서명 잡에서는 도구 캐시를 복원하지 않는다.

## updater 키를 꼭 바꿔야 하면 옛 키로 한 번 더 낸다

- **Why:** 설치된 앱은 박힌 공개 키로만 검증한다. 새 공개 키를 넣은 버전을 새 키로 서명하면 옛 설치본이 받지 못한다.
- **How to apply:** 새 공개 키를 넣은 버전을 **옛 키로 서명해** 한 번 내고, 그다음 버전부터 새 키로 서명한다. 옛 키를 잃었으면 이 길은 없다 — 사용자에게 DMG 를 다시 받으라고 알린다.
