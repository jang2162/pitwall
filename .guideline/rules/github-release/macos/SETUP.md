# github-release/macos 세팅

앱을 처음 서명·공증해 낼 때 한다. `github-release` 세팅을 먼저 마친다. 같은 Apple 팀에서 이미 다른 앱을 내고 있으면 1~6 은 건너뛰고, 보관한 원본에서 7 의 시크릿만 이 저장소에 다시 등록한다(다른 저장소의 시크릿은 옮길 수 없다).

비밀 파일은 저장소 밖 폴더 하나에 모은다.

```bash
mkdir -p ~/<릴리스 폴더> && chmod 700 ~/<릴리스 폴더> && cd ~/<릴리스 폴더>
```

## 확인

- 로컬에서 `security find-identity -v -p codesigning` 에 `"Developer ID Application: <이름> (<TEAMID>)"` 줄이 있다.
- `xcrun notarytool history --key AuthKey_<KeyID>.p8 --key-id <KeyID> --issuer <IssuerID>` 가 오류 없이 목록을 낸다.
- `gh secret list -R <owner>/<repo>` 에 아래 7 의 시크릿이 모두 있다.

## 세팅

1. **(사람, Apple)** Apple Developer Program 에 가입한다. 인증서 발급과 API 「액세스 요청」 은 **Account Holder** 가 한다.
2. **(사람, 키체인 접근)** 인증서 요청 파일을 만든다. 키체인 접근 → 인증서 지원 → 「인증 기관에서 인증서 요청」 → 이메일·이름 → 「디스크에 저장됨」. 결과는 `CertificateSigningRequest.certSigningRequest`.
3. **(사람, Apple)** https://developer.apple.com/account/resources/certificates/add 에서 **Developer ID Application** 을 고른다 — Apple Development·Apple Distribution 이 아니다(그것으로도 서명은 되지만 배포용이 아니라 Gatekeeper 가 막는다). 프로필 종류는 기본 **G2 Sub-CA**. CSR 을 올리고 `.cer` 를 받아 두 번 눌러 로그인 키체인에 넣는다. `security find-identity -v -p codesigning` 에 위 줄이 나오면 된다.
4. **(사람, 키체인 접근)** `.p12` 로 내보낸다. 로그인 키체인의 **「내 인증서」 탭**에서 내보내야 개인 키가 함께 들어간다. 형식 .p12, 내보내기 비밀번호를 정한다.
   ```bash
   openssl base64 -A -in DeveloperID.p12 -out DeveloperID.p12.base64.txt
   ```
5. **(사람, App Store Connect)** 공증용 API 키를 만든다. https://appstoreconnect.apple.com/access/integrations/api → 팀 키(처음이면 Account Holder 가 「액세스 요청」) → 「API 키 생성」, 이름 `<앱>-notary`, 액세스 **Developer**. 표의 Key ID, 표 위의 Issuer ID 를 적는다. `AuthKey_<KeyID>.p8` 는 **한 번만 받을 수 있다** — 바로 보관하고, 잃으면 폐기하고 새로 만든다.
   ```bash
   openssl base64 -A -in AuthKey_<KeyID>.p8 -out AuthKey.p8.base64.txt
   xcrun notarytool history --key AuthKey_<KeyID>.p8 --key-id <KeyID> --issuer <IssuerID>   # 자격 확인
   ```
6. **(사람)** 원본(`.p12` 와 비밀번호, `.p8`)을 저장소 밖 두 곳(비밀번호 관리자, 암호화한 오프라인 매체)에 보관한다.
7. **(사람, GitHub)** 시크릿을 등록한다. 이름은 Tauri 번들러 등 도구가 그대로 읽는 `APPLE_*` 를 쓴다.

   | 시크릿 | 값 | 명령 |
   | --- | --- | --- |
   | `APPLE_CERTIFICATE` | `.p12` base64 한 줄 | `gh secret set APPLE_CERTIFICATE -R <owner>/<repo> < DeveloperID.p12.base64.txt` |
   | `APPLE_CERTIFICATE_PASSWORD` | `.p12` 내보내기 비밀번호 | `gh secret set APPLE_CERTIFICATE_PASSWORD -R <owner>/<repo>` |
   | `APPLE_API_ISSUER` | Issuer ID | `gh secret set APPLE_API_ISSUER -R <owner>/<repo>` |
   | `APPLE_API_KEY` | Key ID | `gh secret set APPLE_API_KEY -R <owner>/<repo>` |
   | `APPLE_API_PRIVATE_KEY_BASE64` | `.p8` base64 한 줄 | `gh secret set APPLE_API_PRIVATE_KEY_BASE64 -R <owner>/<repo> < AuthKey.p8.base64.txt` |

   서명 identity 와 키체인 암호는 시크릿으로 두지 않는다 — 「서명」 파일대로 실행 중에 정한다. 등록이 끝나면 `*.base64.txt` 를 지운다.
8. **(저장소)** 번들 식별자를 정한다(「산출물 검사」 파일의 식별자 절). 첫 배포 뒤에는 바꾸지 않는다.
9. **(저장소)** 릴리스 워크플로에 「서명」, 「공증」, 「산출물 검사」 파일의 단계를 넣고, 시크릿 없이 도는 수동 실행(서명 없는 DMG)으로 빌드 경로부터 확인한다. 첫 태그 릴리스는 「macOS 릴리스」 파일대로 한다.
