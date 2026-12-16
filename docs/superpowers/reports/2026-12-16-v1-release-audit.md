# V1 릴리스 준비 점검 (2026-12-16)

브리프: 코디네이터 체크아웃의 `.superpowers/handoff/v1-release-audit-brief.md`. 점검만 했다 — 제품 코드 · 워크플로 · 설계 문서는 고치지 않았다. 기준 커밋 `7f516fd2`(main = origin/main).

## 1. 한 줄 결론

**에이전트 몫이 남았다 — 13개, 그 가운데 릴리스 전에 꼭 할 것이 3개다(A1 Windows 의 mise 설치 실패, A2 preview 판에서 내장 확장이 모두 거절됨 — preview 를 먼저 낼 때, A3 판 올리기).** 지금 태그를 밀면 `release.yml` 의 Windows 빌드가 mise 설치에서 실패해 `sign-updater` · `manifest` · `publish` 가 돌지 않으므로 macOS 판도 나가지 않는다(`release.yml:459-460` `sign-updater` 의 `needs: build`, `:518-521` `manifest` 의 `needs.build.result == 'success'`).

나눔: 막음 3(A1 · A2 · A3 — A2 는 preview 를 먼저 낼 때), 결정 3(A5 · A7 · A8), 권고 7(A4 · A6 · A9 · A10 · A11 · A12 · A13). 사람 몫은 「3」 의 H1 ~ H9.

## 2. 에이전트 몫

「막음」 = 릴리스 전에 꼭. 「권고」 = 릴리스는 나가지만 고치는 편이 맞다. 「결정」 = 사람이 고른 뒤에 에이전트가 고친다.

| # | 파일:줄 | 무엇이 빠졌나 | 고칠 내용 | 막는가 |
|---|---|---|---|---|
| A1 | `.github/workflows/release.yml:87,149,348,411,464,527` · `.github/workflows/ci.yml:50,105,167,205,259,305,334,397,453,523,616,672` (18곳) | `jdx/mise-action` 이 v5.0.1(`7a4e45a5…`)에 고정돼 있다. GitHub 의 `windows-latest` 이미지(`win25-vs2026`)에 `unzip` 이 없어 mise 를 풀지 못한다 — `##[error]Unable to locate executable file: unzip`. main CI 의 Windows 잡 셋(`lint` · `test · rust` · `test · ts`)이 **2026-12-11 부터 push 마다 실패**한다(run 48849431050 ~ 49475278222, 9회 모두 이 줄). `release.yml` 의 `build (windows)` 도 같은 단계를 지나므로 실패하고, `sign-updater`(needs: build) · `manifest`(build 성공 요구) · `publish` 가 건너뛰어진다 — macOS 자산도 나가지 않는다 | 18곳을 `unzip` 없이 푸는 판으로 올린다. 수정은 **v5.1.0** 에 들어갔다(릴리스 노트 「Windows: mise installs without `unzip`」, PR jdx/mise-action#650). 최신 v5.6.2 는 커밋 `409a78585f16b1cb5a75497118d8054c35839b01`, v5.1.1 은 `2d8d4cafcbd33be2ea37d2b6f5ad595363d1f1ca`. v5.4.0 부터 Windows 의 `MISE_DATA_DIR` 이 `D:\mise` 로 바뀌고 v5.6.2 는 「Breaking Changes」 절이 있다(`version` 을 고정해 쓰는 이 저장소는 해당이 적어 보이나 확인 필요). 주석의 판(`# v5.0.1`)도 함께 고친다. 올린 뒤 main CI 와 release dry-run(`workflow_dispatch`) 둘 다 초록인지 본다 | **막음** |
| A2 | `crates/pw-ext/src/registry.rs:393` (내장 확장 24개의 `extension.toml` 은 모두 `engines = { pitwall = "*" }`) | 앱 판이 prerelease(`X.Y.Z-preview.N`)면 **내장 확장이 하나도 올라오지 않는다.** semver 1.0.28 의 `VersionReq::matches` 는 prerelease 판을 같은 `major.minor.patch` 의 prerelease 비교자가 있을 때만 맞춘다 — `*` 는 비교자가 없다. 실증(저장소 밖 scratch 크레이트, `semver = "=1.0.28"`): `*` 가 `0.0.0` · `1.0.0` 은 맞추고 `1.0.0-preview.1` · `0.1.0-preview.2` 는 맞추지 않는다. 판이 `0.0.0` 이라 개발 · 실기 · 측정 어디서도 드러나지 않았고, 판을 바꾸는 dry-run 도 빌드만 하므로 잡지 못한다. preview 앱은 기본 테마 · 번역 · 키맵 · 언어 문법 없이 뜬다(registry.rs:393 이 오류를 넣고 `error_count` 가 늘면 `extensions` 에 넣지 않는다 — :414) | 엔진 비교에서 앱 판의 prerelease 를 떼고 본다(`Version { pre: Prerelease::EMPTY, ..engine.clone() }` 로 `matches`) — 사용자 확장의 `">=1.0"` 같은 범위도 preview 앱에서 맞게 된다. 또는 내장 확장(`root.is_builtin()`)은 엔진 검사를 건너뛴다(머리 주석 「내장 확장은 앱과 함께 빌드되므로 어느 앱 버전에도 맞는다」 의 뜻 그대로). 시험: `Registry::load` 를 엔진 `1.0.0-preview.1` 로 불러 내장 확장 수가 `0.0.0` 때와 같은지(되돌리면 0 이 되어 실패) | **막음 — preview 를 먼저 낼 때**(stable `1.0.0` 만 내면 권고. 그래도 첫 preview 전에는 막는다) |
| A3 | `Cargo.toml:10` (`version = "0.0.0"`), `Cargo.lock` | 판이 `0.0.0` 이다. 태그는 소스 판과 같아야 하므로(`pw_release::plan`) 판을 올리는 커밋 없이는 어떤 태그도 `plan` 에서 실패한다. **첫 stable 판의 값은 설계 어디에도 정해져 있지 않다**(06 「1」 의 마일스톤 이름 `v1.0`, 19 Q1 은 단계 이름만 정했다). `tauri.conf.json` 에는 `version` 이 없고(앱이 Cargo 판을 쓴다 — `pw-release` 시험이 지킨다) `package.json` 의 `0.0.0` 은 쓰지 않는다(CONTRIBUTING 「릴리스」) — 셋이 어긋날 자리는 없다 | 사람이 판을 정한 뒤(권고 `1.0.0`, preview 를 먼저 내면 `1.0.0-preview.1`) 워크스페이스 판과 `Cargo.lock` 을 올리는 커밋을 PR 로 낸다(CONTRIBUTING 「릴리스」 「순서」 ①). 그 PR 이 `Cargo.toml` 을 바꾸므로 release dry-run 이 저절로 돈다 | **막음** |
| A4 | `.github/workflows/release.yml:514-581`(`manifest` 잡), `crates/pw-release/src/main.rs` | 운영 updater 키(`TAURI_SIGNING_PRIVATE_KEY`)가 앱에 든 공개키(`tauri.conf.json:20`, key id `AF309700BC962203`)의 짝인지 **아무것도 보지 않는다.** `sign-updater` 는 공개 실행에서만 돌아 dry-run 으로는 한 번도 운영 키로 서명해 본 적이 없다. 짝이 아니면 서명 · 공개는 성공하고, 그 판을 설치한 앱은 그 뒤 모든 업데이트를 거절한다(CONTRIBUTING 「⚠ updater 개인 키를 잃으면」 과 같은 결과 — 되돌릴 수 없다) | `manifest` 잡(저장소를 checkout 하고 키는 없다)에서 공개 실행일 때 `pw-release` 의 새 서브커맨드(가칭 `verify-signatures`)로 `.app.tar.gz` · `.msi` · `.AppImage` · `relay-manifest.json` 의 `.sig` 를 `tauri.conf.json` 의 `pubkey` 로 검증하고 서명에 실린 판이 plan 의 판과 같은지 본다. `pw_release::relay::verify` 가 이미 `minisign_verify` 로 같은 일을 한다. 실패하면 `publish` 전에 멈춘다 — Release 가 만들어지지 않는다. 빌드의 같은 경고(「4」)는 일회용 키 때문에 매번 나므로 쓸 수 없고, `tauri signer sign` 은 짝을 보지 않는다(「4」에서 확인). 사람 몫 H3 이 대신할 수 있지만 그것은 한 번 보는 것이고 이것은 매 릴리스를 본다 | 권고(강) |
| A5 | `.github/workflows/release.yml:118-139`, `crates/pw-release/src/lib.rs:191-195`, `docs/design/06-roadmap.md:16`, `docs/design/02-tech-stack.md:130-144` | 06 은 「macOS 정식 출시 → Linux/Windows 순차」, D38 은 Linux WebKitGTK 실측을 Linux 출시 준비로 미뤘고 02 는 Windows 코드 서명을 「출시 시점에 결정」 으로 둔다. 그런데 `release.yml` 은 stable 태그 하나로 **macOS · Windows(미서명 MSI) · Linux(AppImage · deb · rpm)를 한 Release 에 함께 공개**하고, 매니페스트는 세 OS 가 다 있어야 만들어진다(`manifest` · `sign-updater` 의 `count -ne 3`). 설계의 「순차」 와 코드가 갈라져 있다 | 사람이 고른다: ① 그대로 셋 다 낸다 — 02 §3-1 · 06 「1」 에 「v1.0 의 Linux · Windows 자산은 함께 나가지만 정식 지원은 macOS 다」 를 적고 릴리스 노트에도 적는다 ② stable 에서 macOS 만 낸다 — `plan` 에 플랫폼 목록을 더하고 `build` 매트릭스 · `sign-updater` 의 개수 · `manifest` 의 `PLATFORMS` 를 그것에 맞춘다(시험 `crates/pw-release/tests/workflow.rs` 함께). 권고: ① — 코드가 이미 세 OS 를 시험하고 있고, ② 는 updater 매니페스트에서 Linux · Windows 키를 빼는 일이라 그 OS 의 설치본이 생기면 다시 넣어야 한다 | 결정 |
| A6 | `apps/desktop/src-tauri/tauri.conf.json:24-34`(`bundle`), `.github/workflows/release.yml:612-639`(`publish`) | `THIRD_PARTY_NOTICES.md`(「Pitwall includes the following third-party software」)와 `LICENSE` 가 **앱 번들에도 Release 자산에도 없다.** 앱 코드 어디서도 읽지 않는다(`grep THIRD_PARTY_NOTICES apps/` 0줄). MIT · Apache-2.0 · BSD 는 바이너리 배포에 고지 동봉을, CDLA-Permissive-2.0(MySQL 드라이버가 끌어오는 `webpki-root-certs`, 02 「라이선스 검사」 행)은 라이선스 문 제공을 요구한다 | `bundle.resources` 에 `../../../THIRD_PARTY_NOTICES.md` · `../../../LICENSE` 를 넣고(macOS 는 `Contents/Resources/`), 정보 창이나 도움말 메뉴에서 열 수 있게 한다. 최소한 `publish` 가 두 파일을 Release 자산으로 붙인다. 02 「라이선스 검사」 행에 「배포물에 싣는 자리」 를 한 줄 더한다 | 권고(릴리스 전) |
| A7 | `apps/desktop/src-tauri/src/settings_keys.rs:22-30`, `docs/design/03-architecture.md:166`, `docs/design/04-features.md:313`(F11-10, P1) | 설정 화면의 `diagnostics.crash_reports` 설명이 「크래시 때 스택 · 버전 · OS 만 보낸다(… 보내기 전에 내용을 보인다)」 인데 **전송 코드가 없다**(`crates/pw-diag/src/panic.rs` 머리 주석 「전송 코드는 아직 없다」). 03 은 「아직 없다」 없이 동작하는 것처럼 적었다. 켜도 아무것도 가지 않는다 — 보낼 곳(서버)도 정해지지 않았다(01 「서버 없음」) | 사람이 고른다: ① v1.0 에 전송을 넣는다(받을 곳부터 결정) ② 뒤로 미룬다 — 키 설명을 「아직 보내지 않는다 — 진단 정보 복사에만 실린다」 로 고치거나 설정 화면에서 감추고, 03:166 · 04 F11-10 에 「전송은 아직 없다」 를 적는다. 권고 ② | 결정 · 권고 |
| A8 | `docs/design/04-features.md:270`(F9-1, P1), `06-roadmap.md:144`(D74), `08-remote-mobile.md:56`, `18-m7-plan.md:151` | Relay 의 한 줄 설치 스크립트 · Homebrew · apt 를 네 문서가 「v1.0 전」 으로 적었다. 저장소에 없고(`git ls-files` 에 `install.sh` · Formula 없음) 19 의 범위 · 「하지 않는 것」 어디에도 없다 | 사람이 고른다: v1.0 전에 만든다(19 에 행을 더한다) / v1.0 뒤로 미룬다 — 네 곳의 「v1.0 전」 을 새 시점으로 고친다. SSH 설치 · 수동 배치 + 페어링으로 Relay 는 지금도 쓸 수 있다(18:151) | 결정 |
| A9 | `docs/design/02-tech-stack.md:118,139` | macOS 의 「Homebrew cask 제공(M0 이후)」 — cask 가 없고 시점이 「M0 이후」 로 열려 있다 | 시점을 정해 적는다(예: 「v1.0 뒤 — 첫 stable 의 dmg 주소가 생긴 뒤」). cask 는 외부 저장소(homebrew-cask 또는 자기 tap)라 사람의 계정이 든다 | 권고(문서) |
| A10 | `docs/design/19-v1-plan.md:144` | 「V1 전부가 main 에 있고 CI 가 초록이다(`d54cc2bb`, run 47542855700)」 — 지금은 아니다(A1, 2026-12-11 부터 main push 의 Windows 잡 실패). macOS `test · rust` 도 두 번 흔들렸다(run 49469016022 `mcp_tests::run_chain::stopping_a_step_stops_a_chain_that_is_still_starting`, run 49081659526 `pw-fs watch::tests::external_changes_arrive_within_300ms`) | A1 병합 뒤 그 줄 아래에 「2026-12-11 ~ (A1 커밋): Windows 잡이 mise-action 의 `unzip` 으로 실패 — v5.x 로 올려 닫음」 을 더한다. 흔들린 둘 가운데 `external_changes_arrive_within_300ms` 는 `CONTRIBUTING.md:103` 「남은 흔들림」 에 이미 있고, `run_chain::stopping_a_step_stops_a_chain_that_is_still_starting`(`run_chain.rs:666` 의 단언, CI macOS)은 없다 — 새 흔들림으로 다룬다(그 절 첫 문단) | 권고(문서) |
| A11 | `apps/desktop/src-tauri/tauri.conf.json:24`(`bundle` — `macOS` 절 없음) | `bundle.macOS.minimumSystemVersion` 이 없어 Tauri 기본값(10.13)이 `LSMinimumSystemVersion` 에 들어간다. 이 기기(macOS 27)와 CI runner 밖에서 돌려 본 적이 없다. 낮은 판에서는 설치는 되고 실행 중 깨질 수 있다 | 사람이 지원 하한을 정하면 `"macOS": { "minimumSystemVersion": "<판>" }` 을 넣고 02 §3 표의 macOS 행에 적는다. 서명 관련 키(`hardenedRuntime` 기본 true, `entitlements` 없음)는 그대로 둬도 된다 — 아래 「부록 4」 | 권고 |
| A12 | `.github/workflows/release.yml:612-639` | 릴리스 노트는 `--generate-notes`(PR 목록)뿐이다. 이 저장소는 main 에 직접 병합해 PR 이 적어 첫 Release 의 자동 노트가 거의 비고, `latest.json` 의 `notes` 는 Release 주소다. 설계에 릴리스 노트의 자리 · 내용 규칙이 없다(「아직 없다」 표시도 없다) | 첫 판 노트 초안을 문서로 쓴다(06 「1」 의 v1.0 행 · 19 범위 · 알려진 제약 — A5 · A7 의 결정, Windows 미서명 SmartScreen 안내(02:140), Linux WebKitGTK 미측정(D38)). 사람이 `gh release edit` 로 붙인다 | 권고 |
| A13 | `.github/workflows/release.yml:319-399`(`relay` 잡) | Relay 잡 넷과 `relay-manifest` 잡은 M7 에 더해졌고, **release 워크플로는 그 뒤 한 번도 돌지 않았다**(마지막 실행 2026-11-11, run 42954604299 — 잡 목록에 relay 가 없다). CI `relay-live` 는 Linux x86_64 하나만 짓는다(53.4 MiB / 상한 56.0 MiB, run 49475278222). linux-aarch64 · macOS 둘의 크기 상한 · `file` 판정은 CI 에서 본 적이 없다(macOS aarch64 는 로컬 `mise run relay-build` 로 43,534,592 B — 실기 4회차 `v1-e2e4-report.md` 6행. x86_64 Linux 의 여유는 2.6 MiB 뿐이다) | 코드 고칠 것은 없다 — A1 뒤 사람의 dry-run(H6)이 이 잡을 처음 태운다. 실패하면 그 잡의 로그로 행을 연다 | 권고(확인) |

## 3. 사람 몫 체크리스트 (순서대로)

**H1. 판정 네 가지를 내린다.** ① 첫 stable 판 번호(A3 — 권고 `1.0.0`) ② preview 를 먼저 낼지(권고: 낸다 — H7. 그러면 A2 가 막음이 된다) ③ Linux · Windows 자산을 v1.0.0 에 함께 낼지(A5) ④ 크래시 리포트 · Relay 설치 스크립트를 v1.0 전에 할지(A7 · A8). 확인: 판정을 19-v1-plan 「그 뒤 — 사람이 할 것」 에 적는다(에이전트가 적어도 된다).

**H2. 에이전트 몫 A1 · A2 · A3(+ A4 · A6 권고)을 병합하고 main CI 가 초록인지 본다.**
- 명령: `gh run list --workflow ci.yml --branch main --limit 1` → `success`.
- 확인: Windows 잡 셋의 「Run jdx/mise-action」 단계가 성공(`gh run view <id> --json jobs --jq '.jobs[]|"\(.name) \(.conclusion)"'`).

**H3. updater 개인 키가 앱의 공개키 짝인지 확인한다(되돌릴 수 없는 실수를 막는 단계).** 보관한 키 파일로 한 번 서명해 앱의 공개키로 검증한다. A4 를 넣었으면 워크플로가 매번 보지만, 첫 판 전에 손으로 한 번 본다.
```bash
brew install minisign                     # 검증 도구(한 번)
mkdir -p /tmp/pw-key && echo test > /tmp/pw-key/t.txt
read -rs TAURI_SIGNING_PRIVATE_KEY_PASSWORD && export TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # 셸 기록에 남기지 않는다
pnpm --filter @pitwall/desktop exec tauri signer sign -f <보관한 키 파일> /tmp/pw-key/t.txt
base64 -d -i /tmp/pw-key/t.txt.sig > /tmp/pw-key/t.txt.minisig
minisign -V -m /tmp/pw-key/t.txt -x /tmp/pw-key/t.txt.minisig \
  -P RWQDIpa8AJcwr488p+ydC+N0/yTrrXnRCi4X1mDri9Po8dS1zaSe+ZEA       # tauri.conf.json:20 의 공개키
rm -rf /tmp/pw-key; unset TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```
- 확인: `Signature and comment signature verified`. 아니면 태그를 밀지 않는다.
- GitHub 의 `TAURI_SIGNING_PRIVATE_KEY` · `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`(2026-10-19 설정) 값이 이 파일과 같은지 확신이 없으면 이 파일로 다시 넣는다: `gh secret set TAURI_SIGNING_PRIVATE_KEY < <키 파일>`, `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD`(입력을 묻는다).
- 키 파일 · 암호가 저장소 밖 두 곳 이상에 있는지 본다(CONTRIBUTING 「⚠」).

**H4. Apple 자격이 살아 있는지 본다.** Secrets 아홉 개는 모두 있다(`gh secret list` — `APPLE_API_ISSUER` · `APPLE_API_KEY` · `APPLE_API_KEY_P8` · `APPLE_CERTIFICATE` · `APPLE_CERTIFICATE_PASSWORD` · `APPLE_SIGNING_IDENTITY` · `KEYCHAIN_PASSWORD` · `TAURI_SIGNING_PRIVATE_KEY` · `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, 모두 2026-10-19). 마지막 실서명 · 공증 성공은 2026-11-11 이다(run 42954604299 — `source=Notarized Developer ID`, `TeamIdentifier=7M5CDA7V54`).
- developer.apple.com → Membership: 연회비가 유효한가. → Certificates: Developer ID Application 인증서 만료일.
- App Store Connect → 사용자 및 액세스 → 통합 → App Store Connect API: `APPLE_API_KEY` 의 키가 폐기되지 않았는가.
- 확인은 H6 의 dry-run 이 대신한다(공증까지 실제로 한다).

**H5. 태그 ruleset 을 만든다.** 지금 저장소에 ruleset 이 하나도 없다(`gh api repos/jang2162/pitwall/rulesets` → `[]`). CONTRIBUTING 「태그 ruleset」 이 요구한다.
- Settings → Rules → Rulesets → New ruleset → New tag ruleset: 대상 `v*`, Restrict creations · updates · deletions, Bypass list 에 Repository admin.
- 확인: `gh api repos/jang2162/pitwall/rulesets --jq '.[].name'` 에 하나가 나온다.

**H6. release dry-run 을 main 에서 돌린다.**
- 명령: `gh workflow run release.yml --ref main` → `gh run list --workflow release.yml --limit 1` 로 id → `gh run watch <id>`.
- 확인: `plan` · `build (macos|windows|linux)` · `relay (4)` · `relay manifest` · `updater manifest` 가 성공, `sign updater artifacts` · `publish` 는 skipped. `report-macos` 의 `verify-macos.log` 에 `x86_64 arm64` · `The validate action worked!` · `source=Notarized Developer ID`. `report-relay-*` 의 크기가 상한(56.0 MiB) 안(A13 — linux-aarch64 · macOS 는 처음 짓는다). `release-manifest` 의 `latest.json` 에 키 넷(`darwin-aarch64` · `darwin-x86_64` · `linux-x86_64-appimage` · `windows-x86_64`).

**H7. (권고) preview 로 먼저 서명 · 업데이트 왕복을 본다.** A2 가 병합돼 있어야 한다. 노타리 된 진짜 번들은 아직 아무도 실행해 본 적이 없다 — dry-run 은 설치 파일을 올리지 않고, 실기 1 ~ 4회차는 dev(debug) 빌드로 했다(`v1-e2e4-report.md` 6행 「빌드: dev(debug) `mise run dev`」).
1. 판을 `1.0.0-preview.1` 로 올리는 PR(A3 과 같은 꼴) → 병합 → `git fetch origin && git tag v1.0.0-preview.1 origin/main && git push origin v1.0.0-preview.1`. (`origin/main` 이 그 판 커밋인지 먼저 `git show origin/main:Cargo.toml | grep -m1 '^version'` 으로 본다.)
2. Release 의 dmg 를 받아(브라우저 — quarantine 이 붙어야 Gatekeeper 를 탄다) `/Applications` 에 넣고 연다. 확인: 경고 없이 뜬다, `spctl -a -vv /Applications/Pitwall.app` → `source=Notarized Developer ID`, 기본 테마 · 한국어/영어 문장 · 키맵이 있다(A2), 원격 호스트에 Relay 를 올린다(릴리스 매니페스트 검증 경로 — CONTRIBUTING 「Relay 배포물」 마지막 줄).
3. `$CONFIG/settings.toml` 에 `[update] channel = "preview"` → 판 `1.0.0-preview.2` 를 같은 순서로 낸다 → 앱 메뉴 「업데이트 확인…」 → 설치 → 다시 뜬 앱의 판이 preview.2.

**H8. stable 판을 낸다.**
1. 판을 `1.0.0` 으로 올리는 PR → 그 PR 의 release dry-run 초록 → 병합.
2. `git fetch origin && git show origin/main:Cargo.toml | grep -m1 '^version'`(= `"1.0.0"`) → `git tag v1.0.0 origin/main && git push origin v1.0.0`.
3. `gh run watch <id>` — 이번에는 `sign updater artifacts` · `publish` 까지 성공.
4. 확인: `gh release view v1.0.0 --json isDraft,isPrerelease,assets --jq '{isDraft,isPrerelease,n:(.assets|length)}'` → draft · prerelease 아님. 자산: `Pitwall_1.0.0_universal.dmg` · `Pitwall.app.tar.gz` · MSI · AppImage · deb · rpm(A5 ① 일 때) · 각 updater 산출물의 `.sig` 셋 · `latest.json` · `pitwall-relay-1.0.0-*` 넷 · `relay-manifest.json` · `relay-manifest.json.sig`. `curl -sL https://github.com/jang2162/pitwall/releases/latest/download/latest.json | jq -r .version` → `1.0.0`.
5. H7 을 했으면 preview.2 앱(채널 preview)에서 「업데이트 확인…」 → `1.0.0` 으로 오른다 — stable 이 더 높으므로 preview 채널도 받는다(`update.rs` `newest_manifest`).

**H9. 릴리스 노트를 붙인다.** `gh release edit v1.0.0 --notes-file <A12 초안>`. 알려진 제약(Windows 미서명 · Linux 미측정 · A7 결정)을 적는다.

## 4. 드라이런 결과

`release.yml` 「Build」 단계(macOS)를 서명 없이 그대로 흉내 냈다 — 일회용 updater 키(잡과 같은 `tauri signer generate --ci`), `APPLE_*` 를 모두 지운 환경, `CI=true`(dmg 단계가 Finder 를 띄우지 않게), `PITWALL_RELEASE_CHANNEL=stable`, `CARGO_INCREMENTAL=0` · `CARGO_BUILD_JOBS=4`. 빈 `target/` 에서 시작했다. 스크립트는 저장소 밖(`/tmp/pw-release-audit/dryrun.sh`)에 두었다. 서명 · 공증 · 업로드는 하지 않았고 앱을 띄우지 않았다.

```bash
pnpm --filter @pitwall/desktop tauri build --bundles app,dmg \
  --config src-tauri/tauri.release.conf.json --target universal-apple-darwin
```

| 항목 | 결과 |
|---|---|
| 종료 코드 | **0** |
| 걸린 시간 | **592 초**(07:39:22Z ~ 07:49:14Z) — 아키텍처마다 cargo `release` 4분 52초 · 4분 27초, 번들 약 30초 |
| `Pitwall.app` | `target/universal-apple-darwin/release/bundle/macos/Pitwall.app` — 274 MB, `lipo -archs` → `x86_64 arm64`, `codesign -dv` → `Signature=adhoc`(서명 identity 없음 — 기대대로), `Info.plist`: `CFBundleShortVersionString` `0.0.0` · `LSMinimumSystemVersion` **`10.13`**(A11) · `CFBundleIdentifier` `dev.pitwall.desktop`, `Contents/Resources/` 에는 `icon.icns` 하나뿐(**고지 파일 없음 — A6**), `Contents/MacOS/` 에는 `pitwall` 하나(사이드카 없음) |
| dmg | `target/universal-apple-darwin/release/bundle/dmg/Pitwall_0.0.0_universal.dmg` — 87,007,281 B |
| updater 산출물 | `…/bundle/macos/Pitwall.app.tar.gz` 89,330,906 B(85.19 MiB) + `.sig` 424 B(일회용 키) |
| 경고 | `Warn The updater secret key from TAURI_SIGNING_PRIVATE_KEY does not match the public key from plugins > updater > pubkey` — 일회용 키라 기대한 것(CI 11-11 로그에도 같은 줄). **이 검사는 빌드에만 있다** — 같은 CLI(2.12.2)의 `tauri signer sign --app-version` 은 짝이 아닌 키로 서명해도 아무 경고를 내지 않았다(시험 키로 확인). 운영 키를 쓰는 `sign-updater` 는 이 길이므로 짝 검사가 없다(A4) |
| 그 밖 | 웹뷰 빌드의 vite 청크 크기 경고(`build.chunkSizeWarningLimit`) — 기존 것 |

`actionlint` 1.7.12 를 `release.yml` · `ci.yml` 에 돌렸다 — 출력 없음, 종료 코드 0.

## 5. 못 본 것

- **운영 키 · Apple 자격의 지금 상태.** Secret 값은 읽을 수 없다(이름 아홉 개와 설정 날짜만). Apple 쪽 마지막 성공은 2026-11-11 dry-run 이다. updater 운영 키는 어떤 실행에서도 쓰인 적이 없다(H3).
- **노타리 된 번들의 실행.** 서명 · 공증은 11-11 dry-run 이 했지만 그 번들은 올리지 않으므로 아무도 띄워 본 적이 없다. hardened runtime 에서 걸릴 만한 것(JIT · 동적 로딩)은 코드로만 봤다 — 부록 4.
- **Windows · Linux 설치 파일의 실행.** 이 기기에서 돌리지 않았다. Windows 의 MSI 빌드는 A1 때문에 2026-12-11 뒤로 CI 에서도 돈 적이 없다.
- **`jdx/mise-action` v5.1.0 ~ v5.6.2 로 올렸을 때 이 저장소의 다른 잡이 깨지는지.** 릴리스 노트만 읽었다.
- **`release.yml` 의 relay 잡 넷** — 한 번도 돌지 않았다(A13).
- **`run_chain::stopping_a_step_stops_a_chain_that_is_still_starting` 의 실패 원인** — CI 로그의 단언 줄만 봤다(A10).

## 부록 — 브리프 「볼 것」 1 ~ 6 의 판정 근거

1. **`release.yml` 이 돌 수 있는가.** 트리거: `v*` 태그 push(공개) · `release.yml` 등 9개 경로를 바꾼 같은 저장소 PR · `workflow_dispatch`(dry-run). Secret 이름 9개(위 H4)가 모두 저장소에 있다. 빌드 대상: macOS 는 `universal-apple-darwin` 하나(`app,dmg`), Windows `msi`, Linux 는 plan 의 `linux_bundles`. `latest.json` 은 `manifest` 잡이 `pw-release manifest` 로 만들고 `publish` 가 그 Release 의 자산으로 올린다(주소 `releases/download/<tag>/<파일>`). 채널: 태그의 prerelease 가 `preview.N` 이면 preview(GitHub prerelease), 없으면 stable. `actionlint` 1.7.12(`mise.toml` 고정): `release.yml` · `ci.yml` 오류 0(종료 코드 0). **막는 것은 A1 하나**다.
2. **updater 설정.** `tauri.conf.json:20` 의 `pubkey` 는 실제 minisign 공개키다(`untrusted comment: minisign public key: AF309700BC962203`, `e2b50d5d` 2026-10-19 부터). `endpoints` 는 일부러 비웠다 — `update.rs:43-51` 이 채널로 정한다(시험 `the_shipped_updater_config_requires_signed_versions` 가 지킨다). stable 앱이 보는 `https://github.com/jang2162/pitwall/releases/latest/download/latest.json` 은 `publish` 가 올리는 자리(그 Release 의 `latest.json` — GitHub 가 `latest` 에서 prerelease · draft 를 건너뛴다)와 같고, preview 는 `api.github.com/repos/jang2162/pitwall/releases?per_page=30` 의 목록에서 고른다. 저장소는 공개(`visibility: PUBLIC`)라 인증 없이 받는다. 서명 검증은 꺼져 있지 않다 — `dangerousInsecureTransportProtocol` 없음, `requireSignedVersion: true`(tauri-plugin-updater 2.14.1 의 `Config::require_signed_version` 으로 실재), `sign-updater` 가 `--app-version` 으로 판을 싣는다. Relay 매니페스트도 같은 키 · 같은 자리(`crates/pw-link/src/install.rs:53` `releases/download/v<판>/…`).
3. **판 번호.** 워크스페이스 `Cargo.toml:10` `0.0.0`, 데스크톱 · Relay 크레이트는 `version.workspace = true`, `tauri.conf.json` 은 판 없음, `package.json` 다섯(`apps/desktop` · `packages/*`)은 `0.0.0` 이지만 쓰이지 않는다. 서로 어긋날 자리는 없고 값만 정하면 된다(A3). 첫 stable 판은 설계에 없다.
4. **번들 · 서명.** identifier `dev.pitwall.desktop`(앱 데이터 경로는 identifier 와 상관없이 `pitwall/` — `pw-core/src/config/paths.rs:12` — 바꾸면 웹뷰 저장소 · 단일 인스턴스 키만 갈린다), 아이콘 다섯(32 · 128 · 128@2x · icns · ico), `bundle.macOS` 절 없음 — hardened runtime 은 Tauri 기본(켬, 11-11 로그 `Runtime Version=26.5.0`), entitlements 없음, `minimumSystemVersion` 없음(A11). entitlements 가 필요한 것이 앱에 드는지 봤다: wasmtime(JIT)은 `pw-syntax` 의 `wasm` 기능에만 있고 앱은 켜지 않는다(`cargo tree -p pitwall-desktop -e normal --target aarch64-apple-darwin -i wasmtime` → 그래프에 없음), `libloading` 도 앱 그래프에 없다. 키체인은 `keyring` 4.2.0 의 기본(파일 키체인 — 접근 그룹 entitlement 불필요, 실기 4회차에서 동작). 사이드카(`externalBin`) · 함께 싣는 바이너리는 없다 — Relay 는 앱에 들지 않고 Release 자산으로 따로 나가며, 원격에 SSH 로 올라가 quarantine 이 붙지 않으므로 Developer ID 서명 대상이 아니다(링커의 ad-hoc 서명만 — `release.yml:319-323` 주석). dmg 는 Tauri 가 같은 identity 로 서명한다(11-11 로그 `Bundling Pitwall_0.0.0_universal.dmg … Signing with identity`). 공증 · 스테이플은 `.app` 에 한다.
5. **로컬 드라이런.** 「4」.
6. **출시에 걸리는 빈칸.** 릴리스 노트(A12), 라이선스 고지 동봉(A6), 크래시 리포트(A7), Relay 설치 스크립트 · brew · apt(A8), Homebrew cask(A9). 설계 문서에 「아직 없다」 로 적힌 것 가운데 출시와 닿는 것은 찾지 못했다 — 오히려 위 넷은 「아직 없다」 표시 없이 있는 것처럼 또는 「v1.0 전」 으로 적혀 있다.
