# V1 성능 재측정 후속 ② — 넘은 기준 조사

이 문서는 잰 시점의 기록이다. 원본은 [V1 재측정 보고서](2026-12-13-v1-perf-report.md) §3 · §4 · §5 · §7 이다. 목표는 넘은 기준마다 **같은 날 옛 번들과 지금 번들을 나란히 재서** 「코드 탓인가 기기 탓인가」 를 가르고, 코드 탓이면 원인 후보를 좁히는 것이다. **제품 코드는 고치지 않았다.** 하네스는 §7 의 진단 한 줄(`13239d90`)만 더했다. 재는 법과 판정 관례는 `CONTRIBUTING.md` 「성능 기준선」 이 정본이다.

**상태: 작성 중.** §5 는 끝났다. §3 · §4 · §7 은 사람이 자리를 비우기를 기다린다.

## 0. 판정 요약

| 항목(원본 절) | 같은 날 옛 번들 | 지금 | 판정 | 원인 후보 |
| --- | --- | --- | --- | --- |
| §5 Relay 유휴 RSS(맥미니, 목표 < 30 MiB) | M7 끝 **29.09 – 29.16 MiB**(3회) | **30.55 – 30.64 MiB**(3회) | **코드** | 기동 때 MCP 툴 카탈로그의 JSON 스키마(V1 의 코드 툴 · 설정 툴) +245 KB 와 커진 바이너리의 `__TEXT` 상주 +0.7 MB(§4) |

## 1. 번들 · 바이너리

| 이름 | 커밋 | 어디서 | 확인 |
| --- | --- | --- | --- |
| M7 끝 앱(`m7-end`) | `51efeea1`(M7-26d — main `423e3fe4` + `tools.updates` 고침) | 워크트리 `m7-26d` 의 `target/release/perf-m6/Pitwall.app`(2026-12-02 12:30 빌드)을 이 워크트리 `target/perf-old/m7-end/` 로 복사 | 빌드 시각이 `bfe4a717`(12:23, 하네스만) 뒤 · `4af3dc47`(12:33) 앞이다. `51efeea1..ebe92762` 사이의 앱 코드 변경은 없다(`crates/pw-perf` 만). M7 보고서 §7 「새 방식」 표의 `m7-26d` 와 같은 번들이다 |
| M6 끝 앱(`m6-end`) | `2b175494` | 워크트리 `m7-26d` 의 `target/perf-old/m6-end/Pitwall.app`(12-02 13:02 — 그 워크트리가 `git archive` 로 풀어 지은 것)을 `target/perf-old/m6-end/` 로 복사 | M7 보고서 §7 의 기록 |
| 지금 앱(`now`) | `13239d90`(main `8cf3edb4` + §7 진단 한 줄 — 하네스 파일만) | 이 워크트리에서 `tauri build --bundles app`(perf-m7 의 `buildBundle` 과 같은 명령), `target/perf-old/now/` 에 복사 | 2026-12-15 01:46 |
| 지금 원격 측정 번들 | `13239d90` + feature `perf-remote` | `target/release/perf-m7-remote/Pitwall.app` | 01:50 |
| M7 끝 Relay | `51efeea1` | 임시 `git worktree add --detach` 에서 `mise run relay-build`(`relay` 프로필), 끝에 워크트리를 지웠다 | 42,352,704 B, sha256 `f5edca7a…` |
| 지금 Relay | `13239d90` | 이 워크트리에서 `mise run relay-build` | 43,534,592 B(12-13 측정과 같은 크기), sha256 `b99e08de…` |

하네스(`scripts/perf-*.mjs` · `pw-perf*`)는 모든 측정에서 지금 커밋의 것이다.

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
