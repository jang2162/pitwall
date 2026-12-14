# V1 성능 재측정 후속 ② — 넘은 기준 조사

이 문서는 잰 시점의 기록이다. 원본은 [V1 재측정 보고서](2026-12-13-v1-perf-report.md) §3 · §4 · §5 · §7 이다. 목표는 넘은 기준마다 **같은 날 옛 번들과 지금 번들을 나란히 재서** 「코드 탓인가 기기 탓인가」 를 가르고, 코드 탓이면 원인 후보를 좁히는 것이다. **제품 코드는 고치지 않았다.** 하네스는 셋을 고쳤다 — §7 의 진단(`13239d90` · `ffc0e200`)과 고침(`70911191`), 외부 화면에서 A/B 를 재는 `--any-displays`(`6db9963d`, 코디네이터 판정 2026-12-15). 재는 법과 판정 관례는 `CONTRIBUTING.md` 「성능 기준선」 이 정본이다.

**상태: 작성 중.** §3(외부 화면 A/B) · §5 · §7 은 끝났다. §4 와 §3 의 기준선 조건 측정은 「내장 화면 하나」 조건을 기다린다 — 측정 동안 이 기기에 외부 모니터 셋이 붙어 있고 내장 화면이 꺼져 있었다(덮개 닫힘으로 보인다).

## 0. 판정 요약

| 항목(원본 절) | 같은 날 옛 번들 | 지금 | 판정 | 원인 후보 |
| --- | --- | --- | --- | --- |
| §3 콜드 스타트 +78 – 161 ms(목표 < 1.5 s 안) | M7 끝 **593 · 595 ms**(외부 화면, 5회씩 두 실행) | **578 · 604 ms** | **기기** — 같은 날 번갈아 재면 차이가 없다. 외부 화면 A/B 라 기준선과는 견주지 않는다 | — (첫 청크 +152 KB 는 콜드 스타트에 드러나지 않는다, §2) |
| §3 유휴 메모리 +4 – 8 MB(목표 < 300 MB 안) | M7 끝 205.8 · 204.5 MB | 209.1 · 211.1 MB | **코드**(+4 – 6 MB) | WebContent +3 MB(첫 청크 — i18n 두 언어 문자열 · 설정 화면), `pitwall` +2 MB(§2) |
| §4 run-flood `vsyncMs` 23 ms | (내장 화면 조건 대기) | | | |
| §5 Relay 유휴 RSS(맥미니, 목표 < 30 MiB) | M7 끝 **29.09 – 29.16 MiB**(3회) | **30.55 – 30.64 MiB**(3회) | **코드** | 기동 때 MCP 툴 카탈로그의 JSON 스키마(V1 의 코드 툴 · 설정 툴) +245 KB 와 커진 바이너리의 `__TEXT` 상주 +0.7 MB(§4) |
| §7 remote-fuzzy 첫 회 실패 | — | 고치기 전: 세 실행 모두 첫 회만 실패. 고친 뒤: 3회 모두 통과 | **하네스** — 신뢰 묻기가 아직 열린 채로 ⌘⇧O 를 보냈다. 고쳤다(`70911191`) | 제품은 모달이 열려 있는 동안 창 단위 키를 받지 않는다(의도된 동작) — §5 |

## 1. 번들 · 바이너리

| 이름 | 커밋 | 어디서 | 확인 |
| --- | --- | --- | --- |
| M7 끝 앱(`m7-end`) | `51efeea1`(M7-26d — main `423e3fe4` + `tools.updates` 고침) | 워크트리 `m7-26d` 의 `target/release/perf-m6/Pitwall.app`(2026-12-02 12:30 빌드)을 이 워크트리 `target/perf-old/m7-end/` 로 복사 | 빌드 시각이 `bfe4a717`(12:23, 하네스만) 뒤 · `4af3dc47`(12:33) 앞이다. `51efeea1..ebe92762` 사이의 앱 코드 변경은 없다(`crates/pw-perf` 만). M7 보고서 §7 「새 방식」 표의 `m7-26d` 와 같은 번들이다 |
| M6 끝 앱(`m6-end`) | `2b175494` | 워크트리 `m7-26d` 의 `target/perf-old/m6-end/Pitwall.app`(12-02 13:02 — 그 워크트리가 `git archive` 로 풀어 지은 것)을 `target/perf-old/m6-end/` 로 복사 | M7 보고서 §7 의 기록 |
| 지금 앱(`now`) | `13239d90`(main `8cf3edb4` + §7 진단 한 줄 — 하네스 파일만) | 이 워크트리에서 `tauri build --bundles app`(perf-m7 의 `buildBundle` 과 같은 명령), `target/perf-old/now/` 에 복사 | 2026-12-15 01:46 |
| 지금 원격 측정 번들 | `13239d90` · `ffc0e200` · `70911191` + feature `perf-remote`(§7 의 하네스를 바꿀 때마다 다시 지었다 — 앱 코드는 같다) | `target/release/perf-m7-remote/Pitwall.app` | 01:50 · 05:29 · 05:33 |
| M7 끝 Relay | `51efeea1` | 임시 `git worktree add --detach` 에서 `mise run relay-build`(`relay` 프로필), 끝에 워크트리를 지웠다 | 42,352,704 B, sha256 `f5edca7a…` |
| 지금 Relay | `13239d90` | 이 워크트리에서 `mise run relay-build` | 43,534,592 B(12-13 측정과 같은 크기), sha256 `b99e08de…` |

하네스(`scripts/perf-*.mjs` · `pw-perf*`)는 모든 측정에서 지금 커밋의 것이다.

## 2. §3 빈 프로젝트의 콜드 스타트 · 유휴 메모리 — 콜드는 기기, 메모리는 코드

**조건.** 내장 화면 조건이 오지 않아 외부 모니터 셋(Dell AW3821DW 3840 × 1600 @ 144 Hz · LG HDR QHD 1440 × 2560 @ 144 Hz · DP 2560 × 1440 @ 100 Hz, 내장 화면 꺼짐) 그대로 `perf-m7 --any-displays --app <번들> --tag <이름>-ext --only empty --max-load 4.5` 를 번갈아 두 짝 쟀다(2026-12-15 04:59 – 05:14). **이 값은 같은 날 A/B 로만 판정하고 기준선(M7 끝 493 ms 등)과 견주지 않는다**(코디네이터 판정). 단계마다 입력 유휴 603 – 1276 s 에서 시작했고 1분 load 1.46 – 2.71, 모든 회가 유효(5 + 예열 1)다. 조건 파일의 `dirty` 는 첫 실행 뒤로 true 다 — 앞 실행의 측정 복사본이 아직 미추적이었다(앱 코드는 같다).

| 번들 | 실행 | 콜드 중앙값(범위) | 띄움 → `main` | `main` → 첫 프레임 | 유휴(최솟값) 중앙값 | WebContent(전형 회) | `pitwall` | GPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| M7 끝 | `045922` | 593 ms(581 – 675) | 126 ms | 487 ms(467 – 538) | 205.8 MB(204.4 – 318.4) | 113.1 – 115.0 MB | 64.8 – 66.1 MB | 13.1 – 13.7 MB |
| 지금 | `050306` | 578 ms(560 – 607) | 112 ms | 465 ms(460 – 467) | 209.1 MB(201.7 – 222.1) | 111.3 – 128.6 MB | 64.1 – 67.5 MB | 13.1 – 13.9 MB |
| M7 끝 | `050650` | 595 ms(553 – 612) | 127 ms | 466 ms(456 – 477) | 204.5 MB(197.3 – 205.6) | 107.9 – 114.7 MB | 62.9 – 65.2 MB | 13.2 – 13.8 MB |
| 지금 | `051034` | 604 ms(581 – 632) | 130 ms | 479 ms(465 – 489) | 211.1 MB(203.9 – 214.4) | 112.8 – 120.5 MB | 65.5 – 68.7 MB | 13.1 – 13.9 MB |

결과 파일: `2026-12-15-m7-perf-empty-<m7-end|now>-ext-<실행>.json|.summary.md`, 조건 `2026-12-15-m7-perf-conditions-<…>-ext-<실행>.json`(`anyDisplays: true`, `displays` 에 세 화면).

**콜드 스타트 — 기기.** 같은 날 번갈아 재면 두 번들의 중앙값이 578 – 604 ms 안에 섞인다(지금이 한 번은 15 ms 빠르고 한 번은 9 ms 느리다). `main` → 첫 프레임도 465 – 487 ms 로 섞인다. 12-13 의 「M7 끝보다 +78 – 161 ms」 는 그날의 기기 상태(또는 M7 끝 측정 날 12-02 와의 차이)다. 외부 화면 조건이라 내장 화면 하나에서도 같은지는 아직 재지 못했다(§3 의 기준선 조건 측정이 그것을 잰다).

**유휴 메모리 — 코드(+4 – 6 MB).** 두 짝 모두 지금이 크다(205.8 → 209.1, 204.5 → 211.1 MB). 몫은 WebContent 약 +3 MB(전형 회 113 – 115 → 116 – 119 MB)와 `pitwall` 약 +2 MB(64 – 65 → 65 – 67 MB)다. 06 목표(300 MB)까지 89 MB 남아 목표 안이다.

**첫 청크.** 같은 명령(`vite build`)으로 두 커밋의 웹뷰를 지어 견줬다 — `index-*.js` 는 **3,800,272 → 3,952,634 B(+152 KB, +4.0 %)** 다. 소스맵으로 생성 바이트를 소스별로 나누면([`2026-12-15-first-chunk-by-source.txt`](2026-12-15-first-chunk-by-source.txt), 나눈 몫 +141 KB):

| 소스 | 늘어난 바이트 |
| --- | --- |
| `extensions/i18n-default`(번역 문자열 — `apps/desktop/src/i18n/localization.ts` 가 `import.meta.glob(…, { eager: true })` 로 **en · ko 두 언어를 모두** 첫 청크에 넣는다) | +43.5 KB |
| `src/settings`(V1-21 설정 화면) | +36.6 KB |
| `src/http`(`.http`, 새로 생김) | +12.3 KB |
| `src/lsp` | +9.7 KB |
| 나머지(`run` · `layout` · `debug` · `git` · `terminal` · `welcome` · `mcp` · `checkout` 등) | 각 3 – 5 KB |

**원인 후보(고치지 않았다).** 유휴 메모리의 WebContent 몫은 첫 청크가 커진 것(번역 문자열 두 언어 · 설정 화면이 지연 로딩이 아니다)이 가장 그럴듯하다 — 쓰지 않는 언어의 문자열을 지연 로딩하면 그 몫이 빠진다. `pitwall` 몫(+2 MB)은 재지 않았다(Host 기동 때의 새 일 — 자동 등록 · 동기화 상태 · MCP 카탈로그. §4 의 Relay 에서 본 카탈로그 스키마가 데스크톱 Host 에도 있다면 같은 몫이 든다).

## 3. §4 run-flood 콘솔 프레임

내장 화면 하나 조건을 기다린다(작성 중).

## 4. §5 Relay 유휴 RSS — 코드 탓

**값.** 같은 맥미니(`jang2162@mac-mini.vpn.develma.com`, NetBird), 같은 시험(`perf-m7 --remote … --relay-bin <바이너리> --only relay-footprint --no-build --tag relay-<이름>`, 시험 `measure_relay_footprint_over_ssh`), 2026-12-15 01:54 – 01:57 에 번갈아 3회씩 쟀다. 원격 1분 load 1.33 – 2.03.

| 바이너리 | 유휴 RSS, 프로젝트 없음 | RSS, 프로젝트 하나 | 기동 → 첫 `status` | 실행 |
| --- | --- | --- | --- | --- |
| M7 끝 | 29.16 · 29.09 · 29.11 MiB | 36.20 · 36.14 · 36.27 MiB | 52.7 · 51.1 · 49.6 ms | `015449` · `015638` · `015709` |
| 지금 | 30.55 · 30.56 · 30.64 MiB | 37.70 · 37.80 · 37.77 MiB | 59.5 · 58.8 · 54.6 ms | `015622` · `015654` · `015724` |
| 차이 | **+1.45 MiB**(회 사이 폭 0.1 MiB 의 열 배 넘게) | +1.55 MiB | +5 – 10 ms | |

결과 파일: `2026-12-15-m7-perf-relay-footprint-relay-<m7-end|now>-<실행>.json|.summary.md`, 조건 `2026-12-15-m7-perf-conditions-relay-…`.

**판정: 코드.** 같은 날 · 같은 기기 · 같은 하네스에서 회 사이 폭(0.1 MiB)을 크게 넘는 차이가 세 번 모두 같은 쪽으로 났다. 12-13 의 30.5 MiB 는 흔들림이 아니다. M7 끝 바이너리는 오늘도 목표(< 30 MiB) 안이다.

**어디가 늘었나 — `vmmap --summary`**([`2026-12-15-relay-idle-vmmap.txt`](2026-12-15-relay-idle-vmmap.txt)). 같은 바이너리를 맥미니에 올려 시험과 같은 꼴(빈 설정 폴더, 첫 `status` 뒤 3초)로 데몬을 띄우고 번갈아 두 번씩 봤다. 스레드는 둘 다 9개다.

| 영역 | M7 끝 | 지금 | 차이 |
| --- | --- | --- | --- |
| RSS(`ps`) | 29,968 · 29,872 KiB | 31,360 · 31,392 KiB | +1.4 MiB |
| `Malloc Small` 상주(더러운 힙) | 10.1 MB | 10.8 MB | **+0.7 MB** |
| malloc 할당 수 · 할당 바이트 | 39,930 · 6,407 KB | 41,894 · 6,822 KB | +1,964 · +415 KB |
| `__TEXT` 상주(깨끗한 코드 페이지) | 152.0 – 152.1 MB | 152.7 – 152.8 MB | **+0.7 MB** |
| `__DATA` · `__DATA_CONST` 더러운 몫 | 192 · 1,440 KB | 208 · 1,472 KB | +16 · +32 KB |
| Physical footprint | 13.6 – 13.7 MB | 14.3 – 14.4 MB | +0.7 MB |

RSS 의 늘어난 몫은 반씩이다 — 더러운 힙 +0.7 MB, 커진 바이너리(+1.18 MB)의 코드 페이지 +0.7 MB. footprint(더러운 몫)만 보면 +0.7 MB 다.

**힙의 출처 — `malloc_history -callTree`**([`2026-12-15-relay-idle-malloc-by-function.txt`](2026-12-15-relay-idle-malloc-by-function.txt)). 두 커밋을 심볼을 남긴 `relay` 프로필(`CARGO_PROFILE_RELAY_STRIP=none`, 나머지 같음)로 다시 지어 `MallocStackLogging=1` 로 띄우고 살아 있는 블록을 함수별(포함)로 견줬다. 전체 +1,961 블록 · +420 KB 로 `vmmap` 과 맞는다.

| 함수(포함) | 블록 | 바이트 |
| --- | --- | --- |
| `pw_mcp::catalog::Catalog::linked`(기동 때 MCP 툴 카탈로그 — 툴마다 입출력 스키마를 schemars 로 만든다) | +1,687 | **+245 KB** |
| `pw_host::assemble_as` | +635 | +82 KB |
| `pw_ext::registry::Registry::add` | +12 | +77 KB |

카탈로그 안에서 새로 생긴 스키마는 V1 이 더한 툴의 것이다 — `pw_lsp::code_tools` 의 `FindReferencesToolResult`(+66 KB) · `GotoDefinitionToolResult`(+61 KB) · `CodeLocation` 목록(+58 KB) · `CodeToolUnavailable`(+46 KB), 설정 툴의 `SettingEntry` 목록(+31 KB) · `SettingsSetToolResult`(+22 KB).

**원인 후보(고치지 않았다).**

1. **MCP 툴 카탈로그를 데몬 기동 때 통째로 만든다.** Relay 데몬은 에이전트가 붙기 전에도 모든 툴의 JSON 스키마를 들고 있다. V1 의 코드 툴 · 설정 툴이 그 몫을 +245 KB 늘렸다. 툴이 늘 때마다 같이 는다. 첫 MCP 세션 때 만들거나(지연) 스키마를 직렬화된 정적 문자열로 두면 이 몫은 유휴에서 빠진다.
2. **바이너리가 1.18 MB 커져 기동 때 닿는 코드 페이지가 0.7 MB 늘었다.** 깨끗한 페이지라 메모리 압박 때 버려지지만 RSS 에는 든다.

M7-P13 의 30 MiB 를 다시 지키려면 1 이 힙 쪽의 가장 큰 몫이다(늘어난 할당 바이트 +420 KB 의 6할). 2 는 기능이 느는 한 계속 는다 — 기준을 RSS 대신 footprint 로 볼지(06 밖 기준이라 18 의 M7-P13 을 고칠 일)는 코디네이터의 판정이다.

**정리.** 맥미니의 `~/pw-probe-vmmap` 은 지웠다. 홈의 최상위 목록과 `~/.cache/pitwall` 의 목록 지문이 시작 전과 같고, `pitwall` · Relay 프로세스가 없다. 시험 단계의 `remoteCleanup` 은 결과 조건 파일에 있다.

## 5. §7 원격 신뢰를 거절한 회의 ⌘⇧O — 하네스 탓, 고쳤다

**진단.** `apps/desktop/src/perf-scenario-remote.ts` 의 `fuzzy` 가 팝업을 기다리다 시간이 다 되면, 그때 신뢰 묻기가 DOM 에 있는지 · 다른 대화상자 · 초점을 오류에 싣게 했다(`popupBlockers`, `13239d90`). 그것으로 가르지 못해, 키를 보낸 순간의 상태 · 키맵이 키를 받았는지(`dispatchEvent` 가 막혔는지) · 시간 초과 뒤 한 번 더 보낸 키로 열리는지를 더 실었다(`ffc0e200` — 두 번째 키로 열려도 그 회는 실패로 남긴다).

**재현**(외부 화면 그대로 `--any-displays`, 맥미니 NetBird, `perf-m7 --no-build --remote … --only stream-fixture,remote-fuzzy`):

| 실행 | 하네스 | 회 1(`trustDeclined` 1) | 회 2 · 3(`trustDeclined` 0) |
| --- | --- | --- | --- |
| `052559` | `13239d90` | 실패 — 「timed out waiting for the go-to-file popup (trust dialog absent, dialogs 0, focus body)」 | 통과 |
| `052655` | `13239d90` | 실패 — 같은 글 | 통과 |
| `053056` | `ffc0e200` | 실패 — 「**at the key: trust dialog in the DOM (first button disabled)**, dialogs 1 ["trust-dialog"], focus body, **key handled false**; at the timeout: trust dialog absent, dialogs 0, focus body; **a second key handled true, popup opened**」 | 통과 |
| `053327` | `70911191`(고침) | **통과**(`checkout_switched` 206 ms) | 통과(104 – 106 ms) |

**판정: 하네스.** `checkout_switched` 는 「신뢰하지 않음」 을 누른 같은 폴링에서 원격 트리 행을 보면 끝났다. 그때 묻기는 아직 DOM 에 있다 — 거절을 저장하는 동안 첫 버튼이 비활성인 채로 남는다. 묻기가 열린 동안 키맵은 창 단위 키를 받지 않으므로(`key handled false`) 곧바로 보낸 ⌘⇧O 가 버려졌다. 10초 뒤에는 묻기가 닫혀 있었고 두 번째 키는 받혀 팝업이 열렸다. 그러니 원본 §7 의 후보 2(「거절 뒤에도 대화상자가 다시 읽기가 끝날 때까지 남는다」)는 아니다 — 묻기는 약 0.1초 안에 닫힌다(고친 뒤 첫 회의 `checkout_switched` 206 ms 대 묻기 없는 회 104 – 106 ms).

**고침**(`70911191`). `checkout_switched` 는 원격 트리 행이 보이고 **신뢰 묻기가 DOM 에서 사라진 때** 끝난다(`remoteCheckoutShown`). 시험 `the remote checkout counts as shown only once the trust prompt has left the DOM`(`perf-scenario-remote.test.ts`, 7개 통과) — 묻기 검사를 걷으면 그 시험이 실패한다(1 실패 · 6 통과로 확인 뒤 복구). 거절을 지나는 회의 `checkout_switched` 는 묻기가 닫히는 시간만큼 길어진다(약 +100 ms). 이 값은 판정 항목이 아니다.

**제품 쪽에 남는 것.** 모달이 열려 있는 동안 키를 받지 않는 것은 의도된 동작이다. 사람이 「신뢰하지 않음」 을 누르고 0.1초 안에 ⌘⇧O 를 누르면 같은 일이 일어나지만, 그 키는 버려질 뿐 다른 해가 없다 — 고칠 일로 보지 않는다(재현 단계: 원격 체크아웃으로 처음 바꿔 신뢰 묻기가 뜨면 「신뢰하지 않음」 을 누르고 곧바로 ⌘⇧O).

**정리.** 네 실행 모두 하네스의 `remoteCleanup` 이 `left: []` · `relayProcesses: []` · `.cache/pitwall` 바뀜 없음을 적었다(조건 파일). 픽스처 원본(`target/perf-git/graph`)이 이 워크트리에 없어 첫 시도(05:14)는 시작 전에 멈췄고 — 그 조건 파일은 지웠다 — `mise run perf-git-repos` 로 만든 뒤 다시 쟀다.
