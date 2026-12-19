---
load: reference
when: "서명·공증하는 macOS 앱의 새 버전을 내거나, 그 릴리스 실행이 실패해 복구할 때"
---

# macOS 릴리스

`github-release` 의 「릴리스 절차」 를 따르고, macOS 앱에서는 아래를 더한다.

## 버전은 번들에 실리는 모든 자리에서 같아야 한다

- **Why:** 번들 버전(`CFBundleShortVersionString`)은 빌드 도구 설정에서, 실행 파일이 보고하는 버전은 언어 매니페스트에서 오는 일이 많다. 둘이 어긋나면 화면·로그·업데이트 판정이 서로 다른 버전을 말한다.
- **How to apply:** `version:set <버전>` 으로 모든 자리를 함께 올리고, CI 첫 스텝에서 `version:check <태그>` 로 본다. 빌드 뒤에는 「산출물 검사」 의 Info.plist 검사가 한 번 더 본다.

## 태그를 밀고 실행이 끝날 때까지 기다린다 — 보통 10~45분이다

- **Why:** 대부분은 빌드 시간이고 공증은 보통 몇 분이지만, 공증은 Apple 쪽 큐라 길어질 수 있다. 그동안 실행을 취소하거나 태그를 다시 밀면 반쯤 만든 초안과 겹친다.
- **How to apply:** 실행이 끝나면 「산출물 검사」 의 「다른 맥에서 내려받아 연다」 를 한다.

## 실패는 메시지로 원인을 가른다

| 메시지 | 원인 | 할 일 |
| --- | --- | --- |
| `failed to import keychain certificate`, `MAC verification failed` | `.p12` base64 나 비밀번호가 틀림 | 다시 내보내 시크릿을 고치고 재실행 |
| `Developer ID 로 서명되지 않았다` | 인증서 종류가 Development·Distribution | Developer ID Application 으로 다시 발급 |
| codesign 이 인증서를 무효로 봄 | G2 중간 인증서 없음 | 「서명」 의 중간 인증서 스텝을 넣고 태그를 다시 단다 |
| `공증되지 않았다`(spctl) | 도구가 공증을 조용히 건너뜀 | 빌드 로그에서 공증을 건너뛴다는 경고를 찾고, 공증 시크릿을 고친 뒤 재실행 |
| 공증 결과 `Invalid` | 서명·runtime·타임스탬프 문제 | 바로 위에 찍힌 공증 로그의 `issues[].message` 를 본다 |
| `HTTP 403 … agreement is missing or has expired` | Apple 계약 미동의 | Account Holder 가 동의한 뒤 재실행. 태그는 그대로 |
| `universal 이 아니다` | 한 타깃의 툴체인 누락 | 툴체인 설치 스텝을 고치고 태그를 다시 단다 |

- **Why:** 원인이 시크릿·계정(커밋 밖)이면 재실행으로 충분하고, 워크플로·코드(커밋 안)면 태그를 다시 달아야 한다. 메시지를 보지 않고 매번 태그를 다시 달면 이력만 어지러워진다.
- **How to apply:** 공개 전 실패는 초안으로 남아 사용자에게 닿지 않는다. 표에 없는 실패는 `github-release` 의 실패 복구 표로 간다.

## 인증서는 만료 전에 같은 팀에서 다시 발급하고 시크릿만 바꾼다

- **Why:** Developer ID 인증서는 기한이 있다. 만료되면 그 뒤 릴리스의 서명이 실패한다. 이미 서명·공증해 배포한 앱은 타임스탬프 덕에 계속 열린다.
- **How to apply:** 「세팅」 3~4 로 새 인증서를 만들고 `APPLE_CERTIFICATE`·`APPLE_CERTIFICATE_PASSWORD` 만 바꾼다. 같은 팀이면 식별자와 공증 키는 그대로다. 원본 보관처의 사본도 바꾼다.
