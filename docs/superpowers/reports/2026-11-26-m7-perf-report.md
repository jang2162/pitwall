# M7 성능 · 가벼움 확인 — M7-26 (초안, 1단계)

이 문서는 잰 시점의 기록이다. 측정 방법은 `CONTRIBUTING.md` 「성능 기준선」 의 「M7 측정」(`mise run perf-m7` — `scripts/perf-m7.mjs`), 완료 기준은 `docs/design/18-m7-plan.md` 의 M7-26 행, 견줄 값은 ① M6 끝 측정 [`2026-11-19-m6-perf-report.md`](2026-11-19-m6-perf-report.md) · M5 끝 표, ② 메인 판정 M7-P13 의 출발값이다.

**1단계(2026-11-26)에서 잰 것은 ② Linux(relay-live 컨테이너)와 ⑤(같은 컨테이너)뿐이다.** ① 은 기기가 기준선 조건이 아니라 재지 않았고, ② macOS · ④ 는 맥미니의 SSH 주소가 오면, ③ · ④ 측정은 앱 안 시나리오가 생기면 잰다.

## 0. 판정 요약

| 항목 | 목표 | 이번 값 | 판정 |
| --- | --- | --- | --- |
| ① 원격을 쓰지 않는 Desktop 콜드 스타트 · 유휴 메모리 | M6 끝과 같은 범위(기준선 조건에서 다시 — M6 은 판정 안 함, M5 끝 467 ms · 234.9 MB) | — | **남음** — 기준선 조건(내장 화면 하나 · 입력 없음 · load ≤ 4.5 · 무거운 프로세스 없음 · 깨끗한 커밋)이 필요. `mise run perf-m7 -- --max-load 4.5 --only empty,idle-procs,idle-remote` |
| ① 원격 호스트가 설정돼 있어도 링크 · ssh 가 없다 | `idle-remote`: 자손 0 · `run-ports` 없음 · 앱의 인터넷 소켓 0 | — | **남음** — 위와 같은 실행(하네스는 있다, 실제 앱으로는 아직 돌리지 않음) |
| ② Relay 유휴 RSS, 프로젝트 없음 — Linux | < 30 MiB | **27.1 MiB** | **판정 안 함**(목표 안) — `relay` 프로필이 아닌 thin LTO 빌드(§2) |
| ② Relay RSS, 프로젝트 하나(LSP 없이) — Linux | < 80 MiB | **31.6 MiB** | **판정 안 함**(목표 안) — 같은 까닭 |
| ② 데몬 기동 → 첫 `status` — Linux | < 300 ms | **32.8 ms** | **판정 안 함**(목표 안) — 같은 까닭 |
| ② 원격 디스크: 바이너리 한 판 — Linux aarch64 | < 56 MiB | 54.6 MiB(thin LTO). CI 의 x86_64 `relay` 프로필은 **55.9 MiB**(58,589,576 B) | **판정 안 함** — thin LTO. x86_64 는 상한까지 0.1 MiB(§2 관찰) |
| ② 원격 디스크: 상태(로그 제외) — Linux | < 10 MiB | 0.2 MiB(로그 8 KiB) | **판정 안 함**(목표 안) — 데몬 한 번 · 프로젝트 하나 뒤 |
| ② 같은 것들 — macOS arm64(맥미니) | 위와 같다 | — | **남음** — 맥미니 SSH 주소. `--remote user@host --relay-bin <macOS arm64 relay>` |
| ③ 원격 탭 타이핑 지연 = 로컬 탭 | 로컬 `typing` 과 같다 | — | **남음** — 앱이 원격 체크아웃 탭을 열어 치는 앱 안 시나리오(하네스 단계 `remote-typing` 은 「not measured」) |
| ④ 원격 git 그래프 첫 화면(10만 커밋) · 원격 퍼지 검색(10만 파일) | 06 「성능 목표」 의 로컬 값(참고) | — | **남음** — 원격 대상 + 앱 안 시나리오. 픽스처를 원격에 만드는 단계(`stream-fixture`)는 있다 |
| ⑤ 끊김 뒤 다시 붙어 실행 출력이 이어지기까지 — Linux 컨테이너 | 목표 없음(기록) | **중앙값 81 ms**(71 – 107, 3회, 매번 같은 링크로 이어 붙음) | 기록 — 링크 수준(앱 화면 아님, §3) |

## 1. 조건

| 항목 | 값 |
| --- | --- |
| 커밋 | `9c1fa038`(main) + 이 행의 하네스 변경(커밋 전 — `dirty` true). Relay 소스(`apps/relay/src` · `crates/pw-relay` 등)는 main 그대로이고 바뀐 것은 측정 시험(`apps/relay/tests/live.rs`)뿐이다 |
| 시각(KST) | 2026-11-26 21:24 – 21:25(본 실행 `212422`) |
| 기기 · OS | Mac17,9 · Apple M5 Pro · 15 CPU · 48 GiB · macOS 27.2.1 (26B131) — M5 · M6 끝과 같다 |
| 화면 | 내장 Color LCD 하나(3024 × 1964 Retina) — ② · ⑤ 는 화면과 무관 |
| 이 기기 부하 | 1분 load 측정 시작 12.66 · 11.26(그날 25 ~ 47 사이를 오갔다 — 다른 워크트리의 rustc · ld, mds_stores, Docker VM). 사람이 쓰는 중 |
| 원격(컨테이너) | relay-live 와 같은 alpine 3.22(digest 고정) · openssh · git, Docker Desktop VM(arm64, 4 CPU · 7.7 GiB). 측정 때 컨테이너 load 0.54 · 0.38 |
| Relay 바이너리 | `pitwall-relay-0.0.0-linux-aarch64-thinlto` 57,241,176 B, ELF aarch64 정적 · stripped. **`relay` 프로필에 `CARGO_PROFILE_RELAY_LTO=thin` 만 바꿔** `rust:1.99-alpine` 컨테이너에서 지었다(§2) |
| Docker 디스크 | 시작 전 VM 여유 1.9 GB(98 %). 사람의 판정으로 이름 있는 빌드 볼륨 여섯(pw-repro-target · pw-m4-05-target · pw-lsp-target · pw-lsp-target-reverted · pw-pty-target · pw-m608-target — 쓰는 컨테이너 없음을 보고)을 지워 19.2 GB, 빌드 뒤 17.7 GB |

조건 기록: [`2026-11-26-m7-perf-conditions-212422.json`](2026-11-26-m7-perf-conditions-212422.json).

## 2. ② Relay — Linux(relay-live 컨테이너)

[`…-relay-footprint-212422.json`](2026-11-26-m7-perf-relay-footprint-212422.json) · [`.summary.md`](2026-11-26-m7-perf-relay-footprint-212422.summary.md). 방법은 `tests/footprint.rs`(M7-04 — 같은 기기)를 SSH 대상에서 한 것: 데몬을 띄운 때부터 `status` 가 성공할 때까지를 원격 시계로(5 ms 마다), 3초 뒤 RSS, 링크로 붙어 `crates/pw-relay` 사본(git 저장소)을 등록해 파일 검색 · git 상태를 읽은 3초 뒤 RSS, 바이너리 크기와 네 뿌리의 `du`(로그 제외). Linux 의 RSS 는 `/proc/<pid>/status` 의 `VmRSS`(busybox `ps` 에 `-p` 가 없다).

| 항목 | Linux aarch64(이번, thin LTO) | macOS arm64(M7-04, `relay` 프로필) | M7-P13 |
| --- | --- | --- | --- |
| 유휴 RSS, 프로젝트 없음 | 27.1 MiB | 22.9 MiB | < 30 |
| RSS, 프로젝트 하나(LSP 없이) | 31.6 MiB | 32.5 MiB | < 80 |
| 기동 → 첫 `status` | 32.8 ms | 23 ms | < 300 |
| 바이너리 한 판 | 54.6 MiB | 41.2 MiB | < 56 |
| 2판 | 109.2 MiB(2 × 한 판) | — | 2판까지 |
| 상태(로그 제외) | 0.2 MiB | — | < 10 |

**판정하지 않은 까닭.** `relay` 프로필(fat LTO)의 마지막 링크가 Docker VM(7.7 GiB)에서 메모리 부족으로 죽었다(rustc `SIGKILL`). 그래서 같은 프로필에 LTO 만 thin 으로 바꿔 지었다 — 배포물과 다른 바이너리다. RSS · 기동은 LTO 방식에 크게 기대지 않을 것으로 보지만 확인하지 않았다. 배포물 그대로 재려면: Docker VM 메모리를 늘리거나(사람의 설정), CI 의 `relay-live` 잡이 지은 x86_64 바이너리를 x86_64 Linux 에서 재거나, `relay-live` 잡에 이 측정을 더한다.

**관찰(판정 밖).** CI(run 45581582423, main `9c1fa038`)의 Linux x86_64 `relay` 프로필 바이너리가 **58,589,576 B = 55.9 MiB 로 상한 56.0 MiB 까지 0.1 MiB** 다. Relay 에 무엇이든 더하는 다음 변경이 `relay-build` 의 상한 검사에서 실패할 수 있다.

## 3. ⑤ 다시 붙기 — Linux 컨테이너

[`…-relay-reattach-212422.json`](2026-11-26-m7-perf-relay-reattach-212422.json) · [`.summary.md`](2026-11-26-m7-perf-relay-reattach-212422.summary.md). 원격 실행 하나(`while :; do date +%s; sleep 0.1; done`)를 `run.attach` 로 받는 동안 `docker pause` 로 컨테이너를 얼리고(네트워크가 조용해짐), 링크가 `Reconnecting` 을 본 뒤 1초 더 얼려 두었다가 `unpause` 한 때부터 그 스트림에 다음 출력이 올 때까지를 잰다. `quick_limits`(ping 1 s · dead_after 5 s — relay-live 의 끊김 시나리오와 같다).

| 회 | 되살림 → 다음 출력 | 되살림 → `Connected`(위끝) | 같은 링크 |
| --- | --- | --- | --- |
| 0 | 107 ms | 107 ms | 예 |
| 1 | 81 ms | 81 ms | 예 |
| 2 | 71 ms | 71 ms | 예 |

읽는 법: 이것은 링크 · 스트림 수준이다 — 끊김을 알아채는 시간(dead_after 5 s)은 들지 않고, 앱 화면(콘솔)에 그려지기까지도 들지 않는다. `Connected` 값은 출력을 받은 뒤에 본 것이라 위끝이다. SSH 대상(맥미니)에서는 컨테이너가 없어 이 기기의 `ssh` 프로세스를 죽여 끊는다(그 길은 아직 돌려 보지 않았다).

## 4. 하네스

| 부품 | 자리 |
| --- | --- |
| 한 번에 돌리기 | `mise run perf-m7`(`scripts/perf-m7.mjs`, 시험 `scripts/perf-m7.test.mjs`) — 단계 `empty` · `idle-procs` · `idle-remote` · `relay-footprint` · `relay-reattach` · `stream-fixture`(`--remote` 때), 「재지 않음」 단계 `remote-typing` · `stream` |
| ① 원격 설정 있음 | `pw-perf-m6 idle-procs --remote-host <주소>`(전역 설정에 `[[remote_hosts]]` 하나, 앱의 인터넷 소켓 `lsof -i` 를 1초마다) |
| ② · ⑤ | `apps/relay/tests/live.rs` 의 `measure_relay_footprint_over_ssh` · `measure_relay_reattach_over_ssh`(`#[ignore]`, `PW_PERF_M7 <json>` 줄) |
| ④ 픽스처 | `stream-fixture` — `target/perf-git/graph` 의 git bundle → 원격 `~/pw-perf-m7/graph`(commit-graph), 원격 셸로 `~/pw-perf-m7/files` 10만 파일 |

## 5. 남은 측정 — 무엇이 필요한가

- **① (이 기기)**: 기준선 조건에서 `mise run perf-m7 -- --max-load 4.5 --only empty,idle-procs,idle-remote`(번들 빌드 포함). 앱이 앞에 뜨고 키 · 마우스 입력은 보내지 않는다.
- **② macOS · ⑤ SSH**: 맥미니 주소, 호스트 키를 이 기기 `~/.ssh/known_hosts` 에, macOS arm64 `relay` 프로필 바이너리(`mise run relay-build`). 맥미니에 `sha256sum` 이 있어야 한다(설치 확인이 쓴다 — 없으면 `live_relay_ready` 가 실패로 알린다). `mise run perf-m7 -- --remote <user@host> --relay-bin target/relay-dist/pitwall-relay-<판>-macos-aarch64 --only relay-footprint,relay-reattach,stream-fixture`.
- **② Linux 판정**: fat LTO 로 지은 배포물(위 §2).
- **③ · ④**: 앱이 원격 호스트에 붙어 그 체크아웃의 탭 · git 그래프 · 퍼지 검색을 여는 앱 안 시나리오(`apps/desktop/src/perf-scenario*.ts` 꼴)와 그것을 띄우는 드라이버 단계.
