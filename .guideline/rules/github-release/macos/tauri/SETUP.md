# github-release/macos/tauri 세팅

`github-release/macos` 세팅을 마친 뒤 한다. updater 를 쓰지 않으면 4 만 한다.

## 확인

- `tauri.conf.json` 의 `plugins.updater.pubkey` 가 자리 표시 값(`REPLACE_WITH_…`)이 아니다.
- updater 비밀 키 원본과 비밀번호가 저장소 밖 두 곳에 있다.
- `gh secret list -R <owner>/<repo>` 에 `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 가 있다.
- 저장소가 공개다.
- 앱의 설정에 「업데이트 채널」 이 있고 기본이 「정식」 이다. `-preview.N` 태그로 낸 Release 가 prerelease 이고 `latest.json` 을 갖는다.

## 세팅

1. **(사람, 로컬)** updater 서명 키를 **비밀번호를 걸어** 만든다. 앱마다 따로 만든다 — 같은 Apple 팀의 다른 앱 키를 다시 쓰지 않는다(한 키가 새거나 사라지면 두 앱이 함께 업데이트를 잃는다).
   ```bash
   pnpm tauri signer generate -w ~/<릴리스 폴더>/<앱>-updater.key   # 비밀번호를 묻는다. 비우지 않는다
   ```
2. **(사람)** 키를 보관한다. 비밀번호 관리자 항목(키 내용 + 비밀번호)과 암호화한 오프라인 매체(키 파일만, 비밀번호는 따로). GitHub Secret 은 다시 읽을 수 없으니 보관처가 아니다. **키나 비밀번호를 잃으면 설치된 모든 앱이 업데이트를 거절하고, 사용자가 DMG 를 다시 받아야 한다.** 첫 릴리스 전이면 키를 바꿔도 되지만, 그 뒤에는 바꾸지 않는다.
3. **(저장소)** `tauri.conf.json` 을 설정해 커밋한다. 공개 키(`.key.pub` 한 줄)는 비밀이 아니다.
   ```json
   {
     "identifier": "<역도메인>.<앱>",
     "bundle": { "macOS": { "hardenedRuntime": true } },
     "plugins": {
       "updater": {
         "pubkey": "<.key.pub 내용>",
         "endpoints": ["https://github.com/<owner>/<repo>/releases/latest/download/latest.json"],
         "requireSignedVersion": true
       }
     }
   }
   ```
   `bundle.createUpdaterArtifacts` 는 이 파일에 두지 않는다(「updater」 파일).
4. **(저장소)** `tauri.conf.json` 의 `version` 은 셋 중 하나로 한다. ① 두지 않는다(`Cargo.toml` 의 버전을 쓴다). ② 숫자로 두고 `version:set` 이 맞추는 자리에 넣는다. ③ `package.json` 경로를 적는다(**설정 파일이 있는 폴더 기준** 상대 경로). 어느 쪽이든 빌드 뒤 Info.plist 의 버전을 검사한다(`macos` 「산출물 검사」).
5. **(사람, GitHub)** 시크릿을 등록한다.

   | 시크릿 | 값 | 명령 |
   | --- | --- | --- |
   | `TAURI_SIGNING_PRIVATE_KEY` | 비밀 키 파일 내용 | `gh secret set TAURI_SIGNING_PRIVATE_KEY -R <owner>/<repo> < ~/<릴리스 폴더>/<앱>-updater.key` |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 키 비밀번호 | `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R <owner>/<repo>` |

6. **(사람, GitHub)** 저장소를 공개로 둔다. 설치된 앱이 로그인 없이 `releases/latest/download/latest.json` 을 읽어야 한다.
7. **(저장소)** 릴리스 워크플로에 「번들러로 서명할 때」, 「updater」 파일의 단계를 넣고, 앱에는 「앱 안의 업데이트」 파일대로 확인·설치·다시 시작을 넣어 로컬 서버로 한 번 끝까지 돌린다. 첫 릴리스 뒤에는 그다음 릴리스에서 **옛 버전 설치본이 업데이트를 받는지** 확인해야 updater 경로가 검증된다.
8. **(저장소)** 「시험 버전과 업데이트 채널」(`github-release/macos`)과 「Tauri 의 업데이트 채널」 파일대로 채널을 넣는다. 사람이 실제 앱으로 확인할 버전은 이 채널로 낸다.
