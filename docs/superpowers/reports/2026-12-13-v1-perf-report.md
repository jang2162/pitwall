# V1 성능 재측정 — 06 「2. 성능 목표」

이 문서는 잰 시점의 기록이다. 할 일은 `docs/design/19-v1-plan.md` 「그 뒤 — 사람이 할 것」 1번의 「06 「2. 성능 목표」 의 재측정(`scripts/perf-*.mjs`)」, 목표는 `docs/design/06-roadmap.md` 「2. 성능 목표 (검증 기준)」, 재는 법과 판정 관례(중앙값, 「없다」 꼴은 최댓값, 스크롤은 `withinVsync` · `vsyncMs`, 유휴 메모리는 10 · 20 · 30초 표본의 가장 작은 합)는 `CONTRIBUTING.md` 「성능 기준선」 이 정본이다. 견줄 값은 마일스톤마다 마지막 보고서다 — [M2](2026-10-30-m2-perf-report.md) · [M3](2026-11-01-m3-perf-report.md) · [M4](2026-11-10-m4-perf-report.md)(이월 대응은 `15-m4-plan.md`) · [M5](2026-11-17-m5-perf-report-2.md) · [M6](2026-11-19-m6-perf-report.md) · [M7](2026-11-26-m7-perf-report.md)(3단계 2026-12-02 포함).

**상태: 진행 중.** `perf-m5` · `perf-m6` · `perf-m7`(맥미니 포함) · `perf-m3`(`db-fake` 제외)을 쟀다. `perf-m3` 의 `db-fake`, `perf-m4`, `perf-m2` 는 **기다림** — 사람이 기기로 돌아와(2026-12-13 21:46 부터 입력, 22:07 덮개 닫힘 · 22:08 다시 열림, 22:34 까지 입력) 앞으로 띄우는 허락이 끝났다. 사람이 600초 넘게 자리를 비우면 `db-fake` → `perf-m4` → `perf-m2` 차례로 잰다(코디네이터 판정). 2026-12-14 09:00 까지 못 재면 「못 잼 — 사람이 기기를 씀」 으로 적는다.

## 0. 판정 요약

### 06 의 행

| 06 행 | 목표 | 이번 값 | 직전 마일스톤 값 | 판정 |
| --- | --- | --- | --- | --- |
| 콜드 스타트 → 프로젝트 창 | < 1.5 s | **654 ms**(648 – 677, 유효 5 — `…-m5-perf-empty-201756`). 같은 번들 · 하네스의 다른 단계: 571(`…-m6-perf-empty-203836`) · 573(`…-m7-perf-empty-210521`) · 593 ms(`…-m3-perf-empty-default-213126`) | M7 끝 493 ms(`2026-12-02-m7-perf-empty-115744`) | **목표 안.** M7 끝보다 78 – 161 ms 늘었다(§3 「늘어난 몫」) |
| 유휴 메모리(LSP 제외, 프로젝트 1개) | < 300 MB | **223.8 MB**(213.3 – 333.2, 유효 5 — `…-m5-perf-empty-201756`). 219.7(`…-m6-…-203836`) · 222.6(`…-m7-…-210521`) · 223.0 MB(`…-m3-…-empty-default-213126`) | M7 끝 215.4 MB(새 방식, `2026-12-02-m7-perf-empty-m7-26d-130304` — 조건 밖) | **목표 안.** M7 끝보다 4 – 8 MB(§3) |
| git 그래프 첫 화면(10만 커밋) | < 500 ms, 스크롤 60fps | 기다림(`perf-m2`). 참고: 원격 시나리오의 같은 창 로컬 ⌘9 → 첫 해시 38 – 40 ms(`…-m7-perf-remote-git-graph-210521`) | M2 88.0 / 134.0 ms(있음 / 없음), 스크롤 ≥ 0.99 · 17 ms | **기다림** |
| 파일 퍼지 검색(10만 파일) | 키 입력당 < 30 ms | 재지 않음 — 이 행은 `scripts/perf-*` 이 아니라 M1-12 의 release 시험(`search.files` p95)이 잰다. 참고: 원격 시나리오의 같은 창 로컬 질의 → 첫 결과 프레임 33 – 36 ms(`…-remote-fuzzy-210521` · `…-212910` — 화면까지라 06 의 잣대와 다르다) | M7 끝 로컬 32 – 35 ms(같은 참고 값) | **범위 밖** |
| 쿼리 결과 10만 행 그리드 | 스크롤 60fps, 스트리밍 표시 | 로컬 PG: fling 1.00 · 17 ms, 스트리밍 중 1.00 · 17 ms(208.5 프레임), 유효 4(`…-m3-perf-db-pg-213126`). 가짜 드라이버: 기다림 | M3 1.00 · 17 ms(가짜 · PG), 스트리밍 1.00 · 17 ms | **PG 목표 안**, 가짜 기다림 |
| 쿼리 결과 첫 화면(로컬 DB, 10만 행) | < 500 ms | **54.5 ms**(48 – 55, 유효 4 — `…-m3-perf-db-pg-213126`) | M3 PG 57 ms · 가짜 48 ms | **목표 안**(가짜 기다림) |
| 스키마 탐색기 첫 화면(테이블 1만) | < 500 ms | 기다림(`db-fake`) | M3 33 ms | **기다림** |
| Redis 키 브라우저(키 100만) | < 500 ms, 스크롤 60fps | 기다림(`db-fake`) | M3 50 ms · 1.00 · 17 ms | **기다림** |
| 자동완성(LSP — Pitwall 쪽) | < 50 ms | 기다림(`perf-m4`) | M4 22.5 ms | **기다림** |
| 진단 표시 | < 50 ms | 기다림 | M4 7.1 ms | **기다림** |
| 정의로 이동 | < 100 ms | 기다림 | M4 28.0 ms | **기다림** |
| 타이핑 지연(LSP 켬) | 켬 − 끔 p95 ≤ +2 ms | 기다림 | M4 +3 ms(목표 밖), 이월 대응 뒤 2026-11-12 +4 ms(`2026-11-12-m4-perf-typing-211115`) — 2026-11-13 툴팁 층 고침 뒤 판정 측정이 아직 없다(`15-m4-plan.md` 이월 표) | **기다림** |
| 심볼 인덱스(파일 2만 · 심볼 50만) | 첫 색인 < 15 s · +120 MB 이하 · 질의 키당 < 30 ms | 기다림 | M4 앱 2.66 s / Host 시험 4.15 s · 힙 +38.6 MiB(이월 대응 뒤 51.9 MiB) · 질의 최대 7.7 ms. ⌘⌥O 첫 키 32 → 16 ms(`2026-11-12-m4-perf-symbols-211115`) | **기다림** |
| 문제 툴 윈도우(진단 1만) | 첫 화면 < 200 ms, 스크롤 60fps | 기다림 | M4 21 ms · 1.00 · 17 ms | **기다림** |

### 06 밖 — 마일스톤 완료 기준(M5 · M6 · M7 하네스가 함께 재는 것)

| 항목 | 목표 | 이번 값 | 직전 값 | 판정 |
| --- | --- | --- | --- | --- |
| M5 `pitwall tool project_list` 벽시계 — 헤드리스 · 앱 있음 | 기록 | 9.9 ms(9.5 – 10.3, 20회) · 9.8 ms(9.5 – 12.6)(`…-m5-perf-cli-headless-201756` · `…-cli-app-201756`) | M5 9.3 · 8.3 ms | 기록 |
| M5 MCP 세션 하나의 유휴 메모리 증가분(붙은 뒤 40 – 60 s) | 기록 | −5.0 MB(세션 218.9 대 대조 223.8, 각 4), 프록시 7.4 MB(`…-m5-perf-mcp-idle-201756`) | M5 +1.6 MB, 프록시 6.2 MB | 기록(대조 회끼리 폭 안) |
| M6 빈 프로젝트가 아무것도 띄우지 않는다(미신뢰 · 신뢰) | 자손 0 · `run-ports` 없음 · 소켓 0 | 둘 다 「nothing spawned」, 3회씩(`…-m6-perf-idle-procs-203836` · `…-idle-procs-trusted-203836`) | M6 · M7 같음 | **목표 안** |
| M6 초당 10 MB 실행의 콘솔 프레임 | `withinVsync` ≥ 0.95 · `vsyncMs` ≤ 17 | **1.00 · 23 ms**(3회 모두 23 ms — `…-m6-perf-run-flood-203836`) | M6 0.99 · 19 ms(외부 화면 · 유효 1 — 판정 안 함) | **목표 밖**(§4) |
| M6 Host 메모리 ≤ 링 버퍼 총량(64 MiB) | 최댓값 − 실행 전 ≤ 67.1 MB | 44.8 MB(37.9 – 47.1, 3) | M6 22.4 – 48.8 MB | **목표 안** |
| M6 디버그 어댑터가 세션 끝 2초 안에 끝남 | 누르기 전 자손 0 · ≤ 2000 ms | 18회 모두 통과, 가장 늦은 것 js-debug 1265 ms(`…-m6-perf-debug-end-203836`) | M6 18회 통과 · 1276 ms | **목표 안** |
| M7 원격 호스트가 설정돼 있어도 링크 · ssh 가 없다 | 자손 0 · `run-ports` 없음 · 소켓 0 | 「nothing spawned」(3회, `…-m7-perf-idle-remote-210521`). 메모리는 3회 모두 가려짐으로 빠졌다 | M7 같음(소켓 2 → 고친 뒤 0) | **목표 안** |
| M7-P13 Relay 유휴 RSS, 프로젝트 없음 — macOS arm64(맥미니) | < 30 MiB | **30.5 MiB**(`…-m7-perf-relay-footprint-210521`) | M7 28.8 MiB | **목표 밖**(§5) |
| M7-P13 Relay RSS, 프로젝트 하나(LSP 없이) | < 80 MiB | 37.8 MiB | M7 36.1 MiB | **목표 안** |
| M7-P13 데몬 기동 → 첫 `status` | < 300 ms | 62.4 ms | M7 56.3 ms | **목표 안** |
| M7-P13 원격 디스크: 바이너리 한 판 · 상태 | < 56 MiB · < 10 MiB | 41.5 MiB(43,534,592 B — 2판 83.0 MiB) · 0.2 MiB | M7 44.7 MiB · 0.2 MiB | **목표 안** |
| M7 ⑤ 끊김 뒤 다시 붙어 실행 출력이 이어지기까지(맥미니, `ssh` 를 죽여 끊음) | 기록 | 중앙값 201 ms(197 – 281, 3회, 매번 같은 링크 — `…-m7-perf-relay-reattach-210521`) | M7 167 ms(LAN) | 기록(이번은 NetBird 경유) |
| M7 ③ 원격 탭 타이핑 = 로컬 | 로컬과 같다 | dispatch p50 1 / 1 ms, 최대 6 – 9 / 2 – 3 ms, 막힘 최대 17 – 18 / 14 – 17 ms, 50 ms 넘는 막힘 0 / 0(3회 — `…-m7-perf-remote-typing-210521`) | M7 같은 꼴(1회) | **목표 안 — 원격 = 로컬** |
| M7 ④ 원격 git 그래프 · 퍼지(06 로컬 값은 참고) | 참고 | 그래프 ⌘9 → 첫 해시 195 / 11 / 68 ms(로컬 38 – 40). 퍼지 첫 질의 50 – 600 ms, 이어진 질의 p50 36 – 50 · 최대 82 – 117 ms(로컬 33 – 36), 각 6회 중 4회 — 신뢰 묻기를 거절한 회는 실패(§6) | M7 그래프 34 ms · 퍼지 83 / 50 · 100 ms | 참고 |

목표를 넘은 것: **둘** — M6 콘솔 프레임 `vsyncMs` 23 ms(§4), M7-P13 Relay 유휴 RSS 30.5 MiB(§5). 06 의 행에서 넘은 것은 지금까지 없다(기다림 아홉 행 · 범위 밖 한 행).

## 1. 조건

| 항목 | 값 |
| --- | --- |
| 워크트리 · 브랜치 | `/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf`(Orca), `jang2162/v1-perf` — main `47af31eb` 에서 시작 |
| 커밋 | 앱 코드는 모두 `47af31eb`(main). 단계마다 앞 스크립트의 복사본을 커밋한 뒤 돌려 `commit.dirty` 는 모두 false: m5 `47af31eb` · m6 `74b30f61` · m7 `34105818` · m7 재측정 `cdb94290` · m3 `c9f41bf9`(그 사이 커밋은 `docs/superpowers/reports/` 의 복사본뿐) |
| 기기 · OS | Mac17,9 · Apple M5 Pro · 15 CPU · 48 GiB · macOS 27.2.1 (26B131) — M5 ~ M7 과 같다 |
| 화면 | 내장 Color LCD 하나(3024 × 1964 Retina), 외부 모니터 없음 — 단계마다 같았다 |
| 부하 기준 | 1분 load ≤ 4.5(`--max-load 4.5`, M5 ~ M7 과 같다 — 코디네이터 판정). `perf-m3` 은 그 옵션이 없어(코어 수 15 까지 기다린다) 시작 전에 load 를 보고 띄웠다 |
| 시작 전 정리 | **고아 `hooks/pre-receive` 프로세스 39개**가 1분 load 를 9 – 10 으로 잡고 있어 코디네이터 허락으로 그 pid 만 껐다(§7). 끈 뒤 load 1.6 |
| 깨어 있기 | 측정 동안 `caffeinate -d -i`(화면 · 시스템 잠자기 막기 — `-u` 는 쓰지 않음) |
| 도커 | colima 는 시작 전에 꺼져 있었다. `perf-m3` 을 위해 2026-12-13 21:31 에 켰다(코디네이터 허락) — 끄는 때는 §8 |
| 맥미니 | `jang2162@mac-mini.vpn.develma.com`(NetBird — WireGuard 터널 경유 SSH, LAN 아님), Darwin arm64, 원격 load 1.5 – 1.8 |

단계마다의 조건(시작 · 끝 load, 기다린 시간, 입력 유휴, CPU 상위):

| 스크립트 · 단계 | 시각(KST) | 시작 load | 입력 유휴(시작) | 판정에 쓰나 | 조건 파일 |
| --- | --- | --- | --- | --- | --- |
| m5 `empty` · `cli-*` · `mcp-idle` | 20:21 – 20:38 | 3.82 → 2.5 | 358 · 583 s(늘어남) | 예. `mcp-idle` 의 2회는 가려짐으로 빠짐 | `2026-12-13-m5-perf-conditions-201756.json` |
| m6 `empty` | 20:43 – | 4.47(끝 7.97 — 그 사이 다른 작업 `java` 474 % · `ld64.lld`) | 139 s(20:35 트랙패드 입력) | 예 — 단 측정 중 부하가 올랐다. 값은 m5 · m7 과 같은 범위 | `2026-12-13-m6-perf-conditions-203836.json` |
| m6 `idle-procs` · `-trusted` · `run-flood` · `debug-end` | – 21:03 | 3.89 · 2.99 · 2.00 · 2.45 | 439 · 82 · 205 · 1 s | 예(`debug-end` 시작 직전 입력 — 프레임 · 메모리를 재지 않는 단계) | 같음 |
| m7 `empty` · `idle-procs` | 21:05 – | 4.09 · 3.31 | 222 · 73 s | 예 | `2026-12-13-m7-perf-conditions-210521.json` |
| m7 `idle-remote` | 21:17 – | 2.51 | **0 s**(21:17:48 트랙패드 입력), `com.apple.Virtualization` 60 % | 자손 · 소켓 판정만. 메모리 3회 모두 가려짐 | 같음 |
| m7 Relay 둘 · 픽스처 · 원격 셋 | – 21:28 | 이 기기 3.5 – 9.5(Relay 시험 빌드 직후) · 원격 1.5 – 1.8 | 109 · 328 · 364 s | 예(Relay 는 원격 쪽 값) | 같음 |
| m7 `remote-fuzzy` 다시 | 21:29 – 21:31 | 3.56 | — | 참고 | `2026-12-13-m7-perf-conditions-212910.json` |
| m3 `empty-default` | 21:35 – 21:39 | **5.57**(번들 빌드 직후 — 4.5 위) | — | 참고(같은 값이 m5 · m6 · m7 에 있다) | `2026-12-13-m3-perf-conditions-213126.json` |
| m3 `empty-fake` · `db-idle` | 21:39 – 21:47 | 1.88 · 2.58 | — | 예 | 같음 |
| m3 `db-fake` | 21:47 – 22:30 | 3.54 | 21:46 트랙패드 입력, 22:07 덮개 닫힘, 22:34 까지 입력 | **아니오 — 유효 0**(6회 모두 가려짐 · 420 s 시간 초과, 한 회는 화면 잠김) | 같음 |
| m3 `db-pg` | 22:30 – 22:35 | 1.34 | 사람이 쓰는 중(22:34 입력) | 판정은 하되 표시 — 5회 중 4회 유효(가려지지 않음 · 잠기지 않음) | 같음 |

## 2. 단계별 결과

### M5(`perf-m5`, 실행 `201756`)

- `empty`: 콜드 654 ms(648 – 677) · `main` 진입 134 ms · 유휴 223.8 MB(213.3 – 333.2), 5회 유효([`…-empty-201756`](2026-12-13-m5-perf-empty-201756.summary.md)). 333.2 MB 회는 WebContent 만 242 MB 인 회다(M5 ~ M7 에도 있던 GC 시점 꼴).
- `cli-headless` · `cli-app`: 9.9 · 9.8 ms([`…-cli-headless-201756`](2026-12-13-m5-perf-cli-headless-201756.summary.md) · [`…-cli-app-201756`](2026-12-13-m5-perf-cli-app-201756.summary.md)).
- `mcp-idle`: −5.0 MB(붙은 뒤 10초 +14.3 MB), 프록시 7.4 MB([`…-mcp-idle-201756`](2026-12-13-m5-perf-mcp-idle-201756.summary.md)).

### M6(`perf-m6`, 실행 `203836`)

- `empty`: 콜드 571 ms(567 – 598) · `main` 121 ms · 유휴 219.7 MB(214.6 – 225.7), 5회 유효([`…-empty-203836`](2026-12-13-m6-perf-empty-203836.summary.md)).
- `idle-procs` · `idle-procs-trusted`: 「nothing spawned」, `pitwall` 깨어남 0.07 · 0.03 /s, 인터럽트 8.78 /s, CPU 1.0 ms/s, 스레드 27 · 28([`…-idle-procs-203836`](2026-12-13-m6-perf-idle-procs-203836.summary.md) · [`…-trusted-203836`](2026-12-13-m6-perf-idle-procs-trusted-203836.summary.md)).
- `run-flood`: §4([`…-run-flood-203836`](2026-12-13-m6-perf-run-flood-203836.summary.md)).
- `debug-end`: codelldb exit 37.1 · stop 163.0, debugpy 19.0 · 31.5, js-debug 1241.8 · 1255.2 ms, 18회 통과([`…-debug-end-203836`](2026-12-13-m6-perf-debug-end-203836.summary.md)).

### M7(`perf-m7`, 실행 `210521` · `remote-fuzzy` 다시 `212910`)

- `empty`: 콜드 573 ms(552 – 581) · `main` 122 ms · 유휴 222.6 MB(213.2 – 250.8)([`…-empty-210521`](2026-12-13-m7-perf-empty-210521.summary.md)).
- `idle-procs` · `idle-remote`: 「nothing spawned」(원격 호스트 설정 있음 포함), 인터넷 소켓 0([`…-idle-procs-210521`](2026-12-13-m7-perf-idle-procs-210521.summary.md) · [`…-idle-remote-210521`](2026-12-13-m7-perf-idle-remote-210521.summary.md)).
- `relay-footprint`: §5([`…-relay-footprint-210521`](2026-12-13-m7-perf-relay-footprint-210521.summary.md)). Relay 는 이 커밋에서 `mise run relay-build`(`relay` 프로필 — 배포물과 같은 프로필)로 지은 `pitwall-relay-0.0.0-macos-aarch64`.
- `relay-reattach`: 201 · 281 · 197 ms([`…-relay-reattach-210521`](2026-12-13-m7-perf-relay-reattach-210521.summary.md)).
- `stream-fixture`: 원격 `graph` 99,840 커밋 · `files` 10만 파일([`…-stream-fixture-210521`](2026-12-13-m7-perf-stream-fixture-210521.summary.md)).
- `remote-typing` · `remote-git-graph` · `remote-fuzzy`: §0 표([`…-remote-typing-210521`](2026-12-13-m7-perf-remote-typing-210521.summary.md) · [`…-remote-git-graph-210521`](2026-12-13-m7-perf-remote-git-graph-210521.summary.md) · [`…-remote-fuzzy-210521`](2026-12-13-m7-perf-remote-fuzzy-210521.summary.md) · [`…-remote-fuzzy-212910`](2026-12-13-m7-perf-remote-fuzzy-212910.summary.md)). 그래프의 「모든 행(1초 멈춤까지)」 은 원격 1.6 – 5.7 s 에 7,200 · 70,200 · 100,003 행에서 멈췄다 — 1초 멈춤이 터널의 묶음 사이에 끼면 다 오기 전에 끝난다(첫 화면 목표 밖, 참고).
- 연결(설치 · 페어링 · 링크): 타이핑 첫 회 9.2 s, 그 뒤 2.5 – 4.4 s.

### M3(`perf-m3`, 실행 `213126`)

- 번들 판정: 기본 번들에 가짜 표지 없음 · 가짜 번들에 있음(`defaultHasFake` false · `fakeHasFake` true).
- `empty-default` · `empty-fake`: 콜드 593 · 588 ms, 유휴 223.0 · 217.2 MB — 두 번들의 차이 5.8 MB 는 회 사이 폭(212 – 224) 안([`…-empty-default-213126`](2026-12-13-m3-perf-empty-default-213126.summary.md) · [`…-empty-fake-213126`](2026-12-13-m3-perf-empty-fake-213126.summary.md)).
- `db-idle`: 콜드 584 ms · 유휴 241.3 MB(239.6 – 244.6, 유효 3) · [연결] → 세션 393 ms([`…-db-idle-213126`](2026-12-13-m3-perf-db-idle-213126.summary.md)). M3 224.6 MB 는 옛 방식(표본 하나)이라 견주지 않는다.
- `db-pg`: §0 표. 시나리오 직후 메모리 749.2 MB(참고)([`…-db-pg-213126`](2026-12-13-m3-perf-db-pg-213126.summary.md)).
- `db-fake`: 유효 0 — 기다림([`…-db-fake-213126`](2026-12-13-m3-perf-db-fake-213126.summary.md) — 실패 회의 까닭: 「hidden at the end」, 한 회 「screen locked while waiting」).

### M4 · M2

기다림.

## 3. 빈 프로젝트가 M7 끝보다 늘어난 몫

M7 끝 값과 같은 하네스(새 방식의 유휴 메모리)로 견준다. M7 끝 번들은 이번에 다시 재지 않았다 — 아래 차이에는 그날과 오늘의 기기 상태 차이가 섞인다.

| 항목 | 이번(4 실행의 범위) | M7 끝 `115744`(콜드 기준) · `130304`(유휴 기준) | 차이 |
| --- | --- | --- | --- |
| 콜드 스타트 | 571 – 654 ms | 493 ms · 539 ms | +78 – 161 ms |
| — 띄움 → `main` 진입 | 121 – 134 ms | 98 ms · 110 ms | +11 – 36 ms |
| — `main` → 첫 프레임 | 450 – 520 ms | 395 ms · 429 ms | **+55 – 125 ms** |
| 유휴 메모리(최솟값 합) | 219.7 – 223.8 MB | — · 215.4 MB | +4.3 – 8.4 MB |
| — WebContent(전형 회 — WebContent 만 큰 회 둘(242.4 · 162.6 MB)은 뺐다) | 124 – 134 MB | 122 – 129 MB | +2 – 5 MB |
| — `pitwall` | 58.8 – 65.1 MB | 60.2 – 60.7 MB | −1 – +4 MB |
| — WebKit GPU | 14.4 – 16.8 MB | 14.5 – 16.5 MB | 같음 |
| — 나머지(SandboxHelper · Networking · SetStoreUpdateService) | 12.8 MB | 12.6 MB | 같음 |

- **콜드 스타트의 늘어난 몫은 대부분 `main` 뒤, 웹뷰가 첫 프레임을 그리기까지다.** `main` 진입까지도 10 – 35 ms 늘었다. 원인 후보(재지 않았다): V1 이 첫 화면 묶음에 더한 모듈(설정 화면 · 자동 등록 · `.http` · 동기화 — 지연 로딩이 아니면 첫 청크 `index-*.js` 가 커진다), Host 기동 때의 새 일(자동 등록 · 동기화 상태 읽기). 가를 방법: M7 끝 번들(`m7-26d` 와 같은 커밋)을 `perf-m7 --app <번들> --tag m7-end --only empty` 로 같은 날 나란히 잰다(이번에는 하지 않았다 — 사람이 돌아와 측정 시간이 모자랐다).
- **유휴 메모리의 늘어난 몫(4 – 8 MB)은 WebContent(+2 – 5 MB)와 `pitwall`(+0 – 4 MB)이 나눠 갖는다.** GPU · 나머지는 같다. 06 목표(300 MB)까지는 76 MB 남는다.

## 4. 목표를 넘은 것 ① — M6 콘솔 프레임(`run-flood`)

- 값: 3회 모두 `withinVsync` 1.00 · `vsyncMs` 23 ms(간격 p95 28 – 29 · 최대 34 – 37 ms), rAF 작업 p95 1 ms, 메인 스레드 가장 긴 막힘 29 – 36 ms. 콘솔이 그린 양 0.6 MB/s(프로그램은 10 MB/s). WebContent 최대 +345 MB.
- 조건: 내장 화면 하나(120 Hz — 웹뷰 rAF 는 60 Hz 로 묶인다), load 2.00 → 2.45, 입력 유휴 205 s, 가려짐 0. 기준선 조건에서 처음 판정한 값이다 — M6 의 19 ms 는 외부 화면 · 유효 1회라 판정하지 않았다.
- 읽는 법: 간격 중앙값이 23 ms 라 몫(1.5 × 중앙값 안)은 1.00 이지만, 프레임이 60 Hz 갱신 1.4번마다 하나다(약 43 fps). rAF 콜백 자체는 1 ms 라, 시간은 콜백 밖(레이아웃 · 페인트, 또는 IPC 로 받은 출력 묶음을 처리하는 메인 스레드 작업 — 막힘 최대 29 – 36 ms)에서 든다.
- 원인 후보(고치지 않았다 — 코디네이터에게 넘긴다): ① 출력 묶음을 받는 IPC 처리(이벤트당 JSON 파싱 · 링 버퍼 쓰기)가 메인 스레드를 프레임마다 10 ms 넘게 쥔다 ② 콘솔 그리기(xterm 계열 렌더러의 다시 칠하기)가 내장 Retina 화면(외부 1x 보다 픽셀이 많다)에서 비싸다 — M6 의 외부 화면 19 ms 와의 차이가 이것과 맞다 ③ M6 끝 뒤 V1 이 콘솔 · 실행 경로에 더한 것(실행 콘솔의 다른 머신 표지 등). 가를 방법: M6 끝 번들을 같은 날 내장 화면에서 `perf-m6 --only run-flood` 로 재고(①②는 M6 에도 있었다면 같은 23 ms 가 나온다), 웹 인스펙터가 열리는 개발 번들로 그 20초의 프레임 타임라인을 본다.

## 5. 목표를 넘은 것 ② — Relay 유휴 RSS(맥미니)

- 값: 프로젝트 없음 30.5 MiB(목표 < 30 MiB, M7-P13), 프로젝트 하나 37.8 MiB, 기동 62.4 ms, 바이너리 41.5 MiB. M7(2026-11-26) 은 28.8 · 36.1 MiB · 56.3 ms · 44.7 MiB.
- 측정은 한 번(`PW_PERF_RUNS=1` — M7 과 같다)이고 원격 load 1.6 – 1.8 이다. 0.5 MiB 넘음은 회 사이 흔들림 안일 수 있다 — 같은 바이너리를 3회 재면 가를 수 있다(이번에는 하지 않았다).
- 원인 후보: V1 이 Relay 에 더한 기능(원격 체크아웃의 `.http` 보내기 — HTTP 클라이언트, 원격 신뢰 저장 · 다시 읽기, 상주 판 올림 V1-08, 원격 rename · 외부 소스 탭 경로)의 기동 시 초기화(정적 테이블 · 스레드 풀 · TLS 설정). 바이너리는 3.2 MiB 작아졌으므로 코드 양보다 기동 때 미리 만드는 것을 본다. 가를 방법: M7 끝 커밋의 Relay 를 같은 맥미니에서 같은 시험으로 재고(`--relay-bin`), 차이가 남으면 `heap`/`vmmap` 으로 유휴 데몬의 영역을 견준다.

## 6. 관찰 — 원격 신뢰를 거절한 회에서 ⌘⇧O 가 열리지 않는다

- `remote-fuzzy` 는 두 실행(`210521` · `212910`) 모두 **첫 회만** 「timed out waiting for the go-to-file popup」 으로 실패했다. 두 번 모두 그 회만 원격 신뢰 묻기가 떠 하네스가 「신뢰하지 않음」 을 눌렀다(`checkout_switched.trustDeclined` 1). 거절이 원격에 기억된 뒤의 회(`trustDeclined` 0)는 통과했다. `remote-typing` 의 첫 회도 거절했지만 키맵을 쓰지 않아 통과했다.
- 원인 후보: ① 하네스 — `checkout_switched` 는 거절 버튼을 누른 같은 폴링에서 트리 행을 보면 끝나고, 곧바로 `body` 에 ⌘⇧O 를 보낸다. 그때 신뢰 대화상자가 아직 닫히는 중이면(모달이 열려 있으면 키맵이 창 단위 액션을 막는다) 키가 버려진다 ② 제품 — V1 실기 2회차 후속 고침(F-1 `3b11ede7` — 신뢰 저장 뒤 다시 읽기를 15초 시한으로 기다린다) 뒤로 「신뢰하지 않음」 을 눌러도 대화상자가 다시 읽기가 끝날 때까지 남는다. 가를 방법: 실패한 회의 앱 로그 · 시간 초과 때 DOM 에 `TRUST_DIALOG` 가 남아 있는지 보는 진단 한 줄을 시나리오에 더한다. M7 3단계(2026-12-02, 1회)는 통과했다 — 그 회가 거절을 지났는지는 기록이 없다.

## 7. 관찰 — push 취소 시험이 남기는 고아 훅 프로세스

- 시작 때 `/bin/sh hooks/pre-receive` 39개가 떠 있었다: 부모 pid 1, 시작 2026-12-07 23:12 ~ 12-12 19:03(실행 하나에 1 – 2초 간격으로 둘씩 — 20번쯤의 시험 실행), 작업 폴더는 모두 지워진 `$TMPDIR/.tmp*/server.git`, 각자 `sleep 0.05` 를 되풀이. 다른 일 없이 1분 load 를 9 – 10 으로 잡았다. 코디네이터 허락으로 그 pid 만 껐다.
- 가장 그럴듯한 출처: `crates/pw-git/src/remote/tests/cancel.rs` 의 `remote_that_holds_after_the_pack`(V1-01 — 2026-12-03). 원격 `pre-receive` 훅이 `while [ ! -f '<base>/release' ]; do sleep 0.05; done` 로 기다린다. 훅은 가짜 `ssh` 가 `setpgrp` 로 push 의 프로세스 그룹 밖에 띄운 `git receive-pack` 의 자식이라 push 를 끝내도 남는다.
- 이 훅을 쓰는 시험 다섯 가운데 **둘은 push 를 이미 끊은 뒤 `release` 를 쓰고 곧바로 끝난다** — `a_push_stopped_as_its_pack_starts_says_the_outcome_is_unknown` 과 `reading_an_unresponsive_remote_after_a_cancel_gives_up_within_its_limit`(둘 다 `STOP_RACES_THE_PACK`). 그 뒤 시험이 끝나 TempDir 가 지워지는 데 훅의 다음 확인(0.05초)보다 짧게 걸리면 훅은 `release` 를 보지 못하고, 폴더가 없으니 영영 기다린다. 시험이 통과해도 남는 경합이다. 나머지 셋(`cancel_after_the_pack` 를 부르는 둘과 `a_task_cancel_after_the_pack_starts_…`)은 `release` 뒤에 push 의 답(훅이 끝나야 온다)을 기다리므로 통과하면 남지 않는다 — 실패하면(되돌림 실증 · 시간 초과) 남을 수 있다. 「실행 하나에 1 – 2초 간격으로 둘」 은 앞의 둘과 맞는다(코드로 따진 추정 — 재현은 하지 않았다).
- 고치지 않았다. 고칠 길: 훅이 기다리는 폴더가 사라지면 끝나게(`while [ -d '<base>' ] && [ ! -f … ]`), 또는 그 두 시험이 `release` 를 쓴 뒤 훅 pid 가 사라질 때까지 기다린다(`until(… !alive(hook))` — 같은 파일의 `alive` 를 쓴다).

## 8. 못 잰 것

| 단계 | 까닭 | 다시 잴 때 |
| --- | --- | --- |
| `perf-m3` `db-fake`(가짜 그리드 · 스키마 탐색기 · Redis) | 기다림 — 사람이 기기를 썼다(위 §1) | `mise run perf-m3 -- --only db-fake`(colima 를 켠 채) |
| `perf-m4` 전부 | 기다림 | `mise run perf-m4` |
| `perf-m2` 전부 | 기다림 | `mise run perf-m2` |
| 06 「파일 퍼지 검색」 | 범위 밖 — `scripts/perf-*` 이 아니라 M1-12 의 release 시험이 잰다 | `12-m1-plan.md` M1-12 행의 명령 |
| M7 끝 번들과 나란히 재기(§3 · §4 · §5 의 가르기) | 하지 않음 — 브리프 범위 밖이고 시간이 모자랐다 | `perf-m7 --app <M7 끝 번들> --tag m7-end --only empty` 등 |

## 9. 정리

(측정이 끝나면 채운다 — 앱 pid 없음 · 도커 컨테이너 꺼짐 · colima · 맥미니 시작 전과 같음 · 키체인 · 웹뷰 저장소.)
