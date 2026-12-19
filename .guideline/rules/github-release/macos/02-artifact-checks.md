---
load: reference
when: "macOS 앱의 번들 식별자·universal 빌드·DMG 생성·Info.plist 검사를 정하거나 고칠 때"
---

# 산출물 검사

## 번들 식별자는 첫 배포 전에 정하고 바꾸지 않는다

꼴은 `<역도메인>.<앱>`, 개발 빌드는 `<역도메인>.<앱>.dev` 처럼 따로 둔다. `.app` 으로 끝내지 않는다.

- **Why:** 식별자가 바뀌면 macOS 는 다른 앱으로 본다 — 업데이트가 이어지지 않고, 사용자가 준 권한(TCC: 마이크·접근성 등), 환경 설정, 캐시가 새 앱에 없다. 개발 빌드와 설치본이 같은 식별자면 단일 인스턴스 잠금이 서로를 잡는다. `.app` 으로 끝나면 번들 확장자와 겹친다.
- **How to apply:** 실행 파일 이름이 다른 곳(로그 경로, 권한 문구)에 쓰이면 그것도 고정한다.

## universal 이면 빌드 뒤 두 아키텍처를 확인한다

```bash
archs=$(lipo -archs "$APP/Contents/MacOS/<실행 파일>")
for a in arm64 x86_64; do
  case " $archs " in *" $a "*) ;; *) echo "::error::universal 이 아니다: $archs"; exit 1 ;; esac
done
```

- **Why:** 한 타깃의 툴체인이 빠져도 빌드가 성공하는 경로가 있다. Apple Silicon 러너에서 만든 arm64 단독 앱은 Intel 맥에서 열리지 않는데, CI 에서는 아무것도 실패하지 않는다.
- **How to apply:** 동봉 실행 파일도 같이 본다. arm64 만 낼 거면 그 결정을 README 와 자산 이름(`_aarch64`)에 드러낸다.

## 빌드 뒤 Info.plist 의 버전·식별자·실행 파일 이름을 검사한다

```bash
plist="$APP/Contents/Info.plist"
test "$(plutil -extract CFBundleShortVersionString raw "$plist")" = "$VERSION"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = "<번들 식별자>"
test "$(plutil -extract CFBundleExecutable raw "$plist")" = "<실행 파일>"
```

- **Why:** 설정이 합쳐지지 않거나 바뀌어도 빌드는 성공한다. 버전이 어긋나면 업데이트 판정이 틀어지고, 식별자가 바뀌면 다른 앱이 된다. 권한을 쓰는 앱은 사용 문구(`NSMicrophoneUsageDescription` 등)가 없으면 macOS 가 **묻지 않고** 막는다.
- **How to apply:** 권한을 쓰면 그 사용 문구 키의 존재도, 최소 OS(`LSMinimumSystemVersion`)도 같은 스텝에서 본다.

## CI 에서 DMG 를 만들 때 Finder 꾸미기를 건너뛴다

```bash
stage="$RUNNER_TEMP/dmg"; mkdir -p "$stage"
ditto "$APP" "$stage/$(basename "$APP")"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "<앱>" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$DMG"
```

- **Why:** DMG 창 배치를 Finder AppleScript 로 꾸미는 스크립트는 화면 없는 셸(CI, 에이전트 셸)에서 `Failed running AppleScript`(exit 64)로 죽고 `rw.*.dmg` 중간 파일을 남긴다.
- **How to apply:** 빌드 도구가 DMG 를 만들면 그 도구의 CI 모드(꾸미기 건너뛰기)를 켠다. 직접 만들면 위처럼 `hdiutil` 로 한다.

## 결과는 다른 맥에서 내려받아 연다

```bash
spctl --assess --type open --context context:primary-signature -v ~/Downloads/<DMG>   # source=Notarized Developer ID
```

- **Why:** 빌드한 맥과 러너에서는 격리 속성(quarantine)이 없어 Gatekeeper 가 제대로 검사하지 않는다. 사용자가 겪는 것은 **브라우저로 내려받은** 파일이다.
- **How to apply:** 다른 맥이나 다른 계정에서 Release 페이지의 DMG 를 브라우저로 받아, 경고 없이 열리는지와 위 출력을 본다. 앱을 DMG 안이나 「다운로드」 폴더에서 바로 실행하면 자리 이동·업데이트가 `Read-only file system` 으로 실패한다 — 사용자 안내에 「응용 프로그램으로 옮긴 뒤 실행」 을 적는다.
