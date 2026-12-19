---
load: reference
when: "macOS 릴리스 잡의 인증서 가져오기·키체인·codesign 단계를 쓰거나 고치거나, codesign 이 실패할 때"
---

# 서명

## 러너에 Developer ID G2 중간 인증서를 넣고 해시로 확인한다

```yaml
- name: Apple 중간 인증서(Developer ID G2)
  run: |
    cer="$RUNNER_TEMP/DeveloperIDG2CA.cer"
    curl -fsSL --retry 3 -o "$cer" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
    echo "f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a  $cer" | shasum -a 256 -c -
    sudo security add-certificates -k /Library/Keychains/System.keychain "$cer" || true
    security find-certificate -c "Developer ID Certification Authority" /Library/Keychains/System.keychain >/dev/null
```

- **Why:** 서명 인증서의 발급자(G2 중간 인증서)가 키체인에 없으면 인증서가 **무효로 잡혀 codesign 이 실패**한다. 러너 이미지에 늘 있다고 기대할 수 없다. 첫 릴리스 직전에 이것으로 막혀 이 단계를 넣은 일이 있다. 도구(Tauri 번들러 등)가 키체인을 대신 만들어 줘도 이 단계는 필요하다.
- **How to apply:** 해시가 계속 맞지 않으면 https://www.apple.com/certificateauthority/ 에서 값을 다시 확인한다. 받은 인증서를 해시 없이 믿지 않는다.

## 키체인을 직접 만들면 partition list 와 검색 목록까지 설정하고, identity 는 인증서에서 읽는다

```bash
keychain="$RUNNER_TEMP/signing.keychain-db"
kp="$(openssl rand -hex 24)"; echo "::add-mask::$kp"
umask 077
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$RUNNER_TEMP/cert.p12"
security create-keychain -p "$kp" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$kp" "$keychain"
security import "$RUNNER_TEMP/cert.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
rm -f "$RUNNER_TEMP/cert.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$kp" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
identity="$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application/ {print $2; exit}')"
[ -n "$identity" ] || { echo "::error::Developer ID Application 인증서가 없다"; exit 1; }
```

- **Why:** partition list 를 설정하지 않으면 codesign 이 개인 키에 접근할 때 허용 대화상자를 띄우려 해, 화면 없는 러너에서 멈추거나 실패한다. 잠금 시간을 늘리지 않으면 긴 빌드 중에 키체인이 잠긴다. 검색 목록에 넣지 않으면 codesign 이 그 키체인을 찾지 않는다. identity 를 시크릿 이름 문자열로 받으면 오타 하나로 실패하고 시크릿이 하나 는다 — 가져온 인증서의 SHA-1 을 쓰면 둘 다 없다.
- **How to apply:** 키체인 암호도 시크릿으로 두지 않고 실행 중에 만들어 mask 한다. 기존 검색 목록을 지우지 말고 앞에 끼운다 — `.p12` 에 중간 인증서가 들었으면 codesign 이 거기서 찾는다.

## 안쪽 실행 파일부터 서명하고 번들은 마지막에 서명한다

```bash
codesign --force --options runtime --timestamp --entitlements Entitlements.plist \
  --sign "$identity" --identifier <번들 식별자>.<도구> "$APP/Contents/MacOS/<동봉 실행 파일>"
codesign --force --options runtime --timestamp --entitlements Entitlements.plist --sign "$identity" "$APP"
```

- **Why:** 번들을 서명한 뒤에 파일을 넣거나 바꾸면 봉인이 깨져 Gatekeeper 가 거절한다. 공증은 hardened runtime(`--options runtime`)과 보안 타임스탬프(`--timestamp`)를 요구한다. `--deep` 으로 서명하면 안쪽 실행 파일마다 다른 entitlements·식별자를 줄 수 없다.
- **How to apply:** `--deep` 은 검사(`codesign --verify --deep --strict`)에만 쓴다. 빌드 도구가 번들을 서명한 **뒤에** 파일을 더해야 하면 도구의 서명을 끄고(서명 환경 변수를 `env -u` 로 지우고 빌드) 위 순서로 직접 서명한다.

## entitlements 는 기본으로 두지 않고, 막힌 동작이 확인될 때 그 하나만 더한다

- **Why:** 샌드박스 없는 앱은 entitlement 없이 hardened runtime 아래에서 돈다(WebKit JIT 는 WebContent 프로세스가 처리한다). 필요 없는 entitlement 는 hardened runtime 의 보호를 깎는다. 반대로 필요한 것이 빠지면 **오류 없이** 막힌다 — 마이크를 쓰는 앱은 `com.apple.security.device.audio-input` 이 없으면 권한 요청 창 없이 녹음이 무음이 된다. 마이크를 여는 실행 파일 **모두**(동봉 CLI 포함)에 필요하다.
- **How to apply:** 거절은 `log show --last 5m --predicate 'process == "<실행 파일>"'` 로 확인하고, 서명 뒤 `codesign -d --entitlements - --xml "$exe"` 로 들어갔는지 본다. 권한을 쓰면 Info.plist 의 사용 문구(`NS…UsageDescription`)도 함께 넣는다.

## 서명 뒤에 Developer ID 와 hardened runtime 을 검사한다

```bash
codesign --verify --deep --strict --verbose=2 "$APP"
info=$(codesign -dv --verbose=4 "$APP" 2>&1)
grep -q '^Authority=Developer ID Application:' <<<"$info" || { echo "::error::Developer ID 로 서명되지 않았다"; exit 1; }
grep -qE '^CodeDirectory .*flags=0x[0-9a-f]*\(.*runtime.*\)' <<<"$info" || { echo "::error::hardened runtime 이 꺼져 있다"; exit 1; }
```

- **Why:** 개발용 인증서나 ad-hoc 서명으로도 codesign 은 성공한다. 그대로 공증에 보내면 거절되거나, 공증을 건너뛰는 도구에서는 서명 안 된 것과 다름없는 앱이 나간다.
- **How to apply:** `-dv` 만 쓰면 `Authority=` 줄이 나오지 않아 Developer ID 서명도 아니라고 읽힌다 — `--verbose=4` 를 함께 준다. 출력은 **변수에 받은 뒤** grep 한다. `codesign … | grep -q` 는 grep 이 먼저 끝나 codesign 이 SIGPIPE 를 받고, `pipefail` 아래에서 맞아도 실패로 읽힌다. runtime 플래그는 고정 값(`0x10000`)으로 비교하지 않는다 — ad-hoc 이면 `0x10002(adhoc,runtime)` 처럼 다른 비트가 붙는다.

## 서명 재료는 정리 스텝과 `trap` 으로 이중으로 지운다

```yaml
- name: 서명 재료 정리
  if: always()
  run: |
    rm -f "$RUNNER_TEMP"/cert.p12 "$RUNNER_TEMP"/AuthKey_*.p8
    security delete-keychain "$RUNNER_TEMP/signing.keychain-db" 2>/dev/null || true
```

- **Why:** 스텝 안의 `trap` 은 취소 같은 경우에 돌지 않는다. 셀프 호스트·재사용 러너에서는 남은 키체인과 키 파일이 다음 잡에 보인다.
- **How to apply:** 파일 시크릿은 `umask 077` 로 `$RUNNER_TEMP` 에만 푼다. 작업 디렉터리에 풀면 산출물·artifact 에 섞일 수 있다.
