---
load: reference
when: "macOS 앱·DMG 의 공증(notarytool)·staple 단계를 쓰거나 고치거나, 공증이 실패할 때"
---

# 공증

## 공증 결과는 도구를 믿지 말고 `spctl` 로 따로 검사한다

```bash
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose=4 "$APP" 2>&1 | tee spctl.txt
grep -q 'source=Notarized Developer ID' spctl.txt || { echo "::error::공증되지 않았다"; exit 1; }
```

- **Why:** 빌드 도구는 공증 자격이 없거나 불완전하면 「공증을 건너뛴다」 는 경고만 남기고 **빌드를 성공시킨다.** 그대로 나간 앱은 서명돼 있어도 다른 맥에서 Gatekeeper 가 막는다. 종료 코드만 보면 서명만 된 앱도 통과하는 경우가 있다.
- **How to apply:** 인증서 시크릿은 있는데 공증 시크릿이 없으면 빌드 전에 죽게 한다(`github-release` 「워크플로 권한과 시크릿」 의 일부만 있음 절).

## 앱도 DMG 도 공증하고 둘 다 staple 한다

```bash
umask 077
key="$RUNNER_TEMP/AuthKey_${APPLE_API_KEY}.p8"
printf '%s' "$APPLE_API_PRIVATE_KEY_BASE64" | base64 --decode > "$key"
auth=(--key "$key" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")

# 앱(도구가 이미 공증하지 않았다면): zip 으로 보내고 앱에 staple
ditto -c -k --keepParent "$APP" "$RUNNER_TEMP/app.zip"
# 아래 submit 함수로 "$RUNNER_TEMP/app.zip" 을 보낸 뒤
xcrun stapler staple "$APP"

# DMG: 서명 → 공증 → staple → 검사
codesign --force --timestamp --sign "$identity" "$DMG"
# submit "$DMG"
xcrun stapler staple "$DMG" && xcrun stapler validate "$DMG"
spctl --assess --type open --context context:primary-signature --verbose=4 "$DMG"
```

- **Why:** 빌드 도구는 대개 DMG 에 **서명만** 하고 공증하지 않는다 — 내려받은 DMG 를 열 때 Gatekeeper 가 경고한다. DMG 만 공증하면 그 안에서 꺼낸 앱이 처음 열릴 때 Apple 서버에 물어야 해서, 오프라인이거나 느리면 막힌다. 앱에 staple 해 두면 묻지 않는다.
- **How to apply:** 키 파일 이름은 `AuthKey_<KeyID>.p8` 로 둔다(notarytool 관례). 대기는 `--wait --timeout 60m`, 잡의 `timeout-minutes` 는 120 을 준다 — 공증은 Apple 쪽 큐라 길어질 수 있다.

## 공증이 실패하면 같은 스텝에서 공증 로그를 찍고 죽는다

```bash
submit() {
  xcrun notarytool submit "$1" "${auth[@]}" --wait --timeout 60m --output-format json > notary.json || true
  status=$(plutil -extract status raw -o - notary.json 2>/dev/null || echo unknown)
  if [ "$status" != Accepted ]; then
    id=$(plutil -extract id raw -o - notary.json 2>/dev/null || true)
    [ -n "$id" ] && xcrun notarytool log "$id" "${auth[@]}" || cat notary.json
    echo "::error::공증 결과: $status"; exit 1
  fi
}
```

- **Why:** 공증 거절의 원인(서명 안 된 안쪽 실행 파일, runtime 꺼짐, 타임스탬프 없음)은 `notarytool log` 의 `issues[].message` 에만 있다. 로그를 안 찍으면 맥에서 자격을 넣고 따로 조회해야 한다.
- **How to apply:** 맥에서 지난 기록은 `xcrun notarytool history "${auth[@]}"` 로 본다.

## `HTTP 403 … A required agreement is missing or has expired` 는 코드 문제가 아니다

- **Why:** Apple 이 새 계약을 내면 동의할 때까지 공증 API 가 403 을 낸다. 실제로 릴리스 중에 이것으로 멈춘 일이 있다. 코드를 고치거나 태그를 다시 달 일이 아니다.
- **How to apply:** Account Holder 가 developer.apple.com/account 와 App Store Connect 「비즈니스」 의 대기 중인 계약에 동의하고, 몇 분 뒤 Actions 에서 「Re-run all jobs」 한다. 태그는 그대로 둔다.

## C/C++ 의존성이 있으면 최소 macOS 를 `MACOSX_DEPLOYMENT_TARGET` 으로 내보낸다

```bash
export MACOSX_DEPLOYMENT_TARGET=<최소 macOS, 설정 파일 한 곳에서 읽는다>
```

- **Why:** 값이 없으면 cmake·cc 로 빌드한 오브젝트는 **러너의 macOS** 를 대상으로 컴파일되는데, 실행 파일에는 컴파일러 기본 최소 버전이 적힌다. 더 낮은 macOS 에서 앱이 열린 뒤 없는 API 를 불러 깨진다 — 공증은 이것을 잡지 않는다.
- **How to apply:** 최소 버전은 번들 설정(`LSMinimumSystemVersion` 을 만드는 값) 한 곳에서 읽어 내보낸다. 정할 때는 `vtool -show-build <실행 파일>` 의 `minos` 로 실제 값을 잰다.
