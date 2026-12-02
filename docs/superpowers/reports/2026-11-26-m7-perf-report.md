# M7 성능 · 가벼움 확인 — M7-26 (초안, 3단계)

이 문서는 잰 시점의 기록이다. 측정 방법은 `CONTRIBUTING.md` 「성능 기준선」 의 「M7 측정」(`mise run perf-m7` — `scripts/perf-m7.mjs`), 완료 기준은 `docs/design/18-m7-plan.md` 의 M7-26 행, 견줄 값은 ① M6 끝 측정 [`2026-11-19-m6-perf-report.md`](2026-11-19-m6-perf-report.md) · M5 끝 표, ② 메인 판정 M7-P13 의 출발값이다.

**1단계(2026-11-26)에서 잰 것은 ② Linux(relay-live 컨테이너)와 ⑤(같은 컨테이너)뿐이다. 2단계(같은 날)는 맥미니(LAN SSH)를 대상으로 ② macOS · ⑤ 를 재고, ③ · ④ 의 앱 안 시나리오를 짓고 한 번 돌려 보았다.** ① 은 이 기기가 기준선 조건이 아니라 재지 않았고, ③ · ④ 의 원격 값은 아직 없다 — 앱 안 단계가 체크아웃 바꾸기에서 멈췄고, 고친 뒤 다시 돌리려 하자 macOS 「로컬 네트워크」 허용이 풀려 앱의 ssh 가 맥미니에 붙지 못했다(§6).

**3단계(2026-12-02)는 ① 을 기준선 조건에서 재고(§7), ③ · ④ 를 맥미니에 NetBird(WireGuard 터널) 경유 SSH 로 한 회씩 돌렸다(§8).** ① 콜드 스타트는 M6 끝 안이다. 유휴 메모리는 처음에 M6 끝 값을 넘어 「실패」 로 적었으나, 표본 하나(첫 프레임 10초 뒤)가 GC 시점에 흔들린다는 것이 드러나 **판정 방식을 「10 · 20 · 30초 표본의 가장 작은 합」 으로 바꾸고(사람 판정 2026-12-02) 기준선을 같은 하네스로 다시 재는 중이다 — 판정은 그 뒤로 미룬다**(§7 「새 방식」). ③ 은 원격 = 로컬, ④ 는 원격 값을 참고로 싣는다.

## 0. 판정 요약

| 항목 | 목표 | 이번 값 | 판정 |
| --- | --- | --- | --- |
| ① 원격을 쓰지 않는 Desktop 콜드 스타트 | M6 끝과 같은 범위(M6 528 ms — 판정 안 함 조건, M5 끝 467 ms) | **493 ms**(485 – 526, 유효 5) | **목표 안** — M6 끝보다 35 ms 짧다. M5 끝보다는 26 ms(5.6 %) 길다(§7) |
| ① 원격을 쓰지 않는 Desktop 유휴 메모리 | M6 끝과 같은 범위(M6 230.4 MB — 판정 안 함 조건, M5 끝 234.9 MB) | 옛 방식(10초 표본 하나): 252.2 MB(`115744`) · 314.3 MB(`123332`, 같은 웹뷰 코드). **새 방식(10 · 20 · 30초 최솟값, 같은 하네스로 M6 끝 번들과 나란히 — 조건 밖)**: 지금 **215.4 MB**(211.5 – 217.0, 유효 3) · M6 끝 번들 **212.7 MB**(207.4 – 214.3, 유효 3) | **판정 안 함 — 조건**(사람 입력이 있었다 — `HIDIdleTime` 0 · 77 – 213 초, 가려진 창으로 회가 빠졌다, 측정 중 load 4 – 10). 참고로 같은 방식에서는 M6 끝 대비 **+2.7 MB(1.3 %)** — 옛 방식의 +21.8 MB 는 대부분 10초 표본의 흔들림이었다. M5 끝은 아직 재지 못했다(남음 — §7 「새 방식」). 넘으면 원인 후보는 첫 화면 묶음 3,469 → 3,800 KB |
| ① 원격 호스트가 설정돼 있어도 링크 · ssh 가 없다 | `idle-remote`: 자손 0 · `run-ports` 없음 · 앱의 인터넷 소켓 0 | 자손 0 · `run-ports` 없음(3회 모두). **인터넷 소켓은 회마다 2개** — GitHub(`github.com` · CDN 185.199.110.133, 443)로, 원격 호스트가 없는 `idle-procs` 에서도 같다 | **링크 · ssh 없음 — 목표 안.** 하네스의 엄격 판정(소켓 0)은 「something spawned」 — 소켓은 원격이 아니라 도구 registry 가져오기로 본다(§7 관찰) |
| ② Relay 유휴 RSS, 프로젝트 없음 — Linux | < 30 MiB | **27.1 MiB** | **판정 안 함**(목표 안) — `relay` 프로필이 아닌 thin LTO 빌드(§2) |
| ② Relay RSS, 프로젝트 하나(LSP 없이) — Linux | < 80 MiB | **31.6 MiB** | **판정 안 함**(목표 안) — 같은 까닭 |
| ② 데몬 기동 → 첫 `status` — Linux | < 300 ms | **32.8 ms** | **판정 안 함**(목표 안) — 같은 까닭 |
| ② 원격 디스크: 바이너리 한 판 — Linux aarch64 | < 56 MiB | 54.6 MiB(thin LTO). CI 의 x86_64 `relay` 프로필은 **55.9 MiB**(58,589,576 B) | **판정 안 함** — thin LTO. x86_64 는 상한까지 0.1 MiB(§2 관찰) |
| ② 원격 디스크: 상태(로그 제외) — Linux | < 10 MiB | 0.2 MiB(로그 8 KiB) | **판정 안 함**(목표 안) — 데몬 한 번 · 프로젝트 하나 뒤 |
| ② Relay 유휴 RSS, 프로젝트 없음 — macOS arm64(맥미니) | < 30 MiB | **28.8 MiB** | **목표 안** — `relay` 프로필(배포물과 같은 프로필) · 맥미니 load 1.9 (§2b) |
| ② Relay RSS, 프로젝트 하나(LSP 없이) — macOS | < 80 MiB | **36.1 MiB** | **목표 안** |
| ② 데몬 기동 → 첫 `status` — macOS | < 300 ms | **56.3 ms** | **목표 안** |
| ② 원격 디스크: 바이너리 한 판 — macOS arm64 | < 56 MiB | **44.7 MiB**(46,829,120 B), 2판 89.3 MiB | **목표 안** |
| ② 원격 디스크: 상태(로그 제외) — macOS | < 10 MiB | **0.2 MiB**(로그 4 KiB) | **목표 안** |
| ③ 원격 탭 타이핑 지연 = 로컬 탭 | 로컬 `typing` 과 같다 | 같은 창 · 같은 방법(300키): 로컬 dispatch p50 1 ms · 최대 6 ms · 막힘 최대 17 ms, **원격 1 ms · 3 ms · 14 ms**, 50 ms 넘는 것 둘 다 0 | **목표 안 — 원격 = 로컬**(맥미니, NetBird 경유 SSH · 이 기기 load 2.8, §8). 체크아웃 바꾸기 고침(`remoteTreeRow`)도 실기에서 통과 |
| ④ 원격 git 그래프 첫 화면(10만 커밋) · 원격 퍼지 검색(10만 파일) | 06 「성능 목표」 의 로컬 값(참고 — < 500 ms · 키 입력당 < 30 ms) | 그래프: ⌘9 → 첫 해시 **34 ms**(로컬 86), 모든 행(100,003) 16.8 s(로컬 0.57 s). 퍼지: 첫 질의 **83 ms**(로컬 32), 이어진 질의 p50 50 ms · 최대 100 ms(로컬 33 · 35) | **참고로 싣는다**(목표는 로컬 값). 그래프 첫 화면은 500 ms 안. 퍼지는 키 입력당 30 ms 를 넘는다 — 링크 왕복(NetBird 터널)이 든다(§8) |
| ⑤ 끊김 뒤 다시 붙어 실행 출력이 이어지기까지 — Linux 컨테이너 | 목표 없음(기록) | **중앙값 81 ms**(71 – 107, 3회, 매번 같은 링크로 이어 붙음) | 기록 — 링크 수준(앱 화면 아님, §3) |
| ⑤ 같은 것 — 맥미니(LAN SSH, 이 기기의 `ssh` 를 죽여 끊음) | 목표 없음(기록) | **중앙값 167 ms**(164 – 170, 3회, 매번 같은 링크) | 기록 — 링크 수준. 이 기기 load 12.4(측정 쪽 조건 아님) |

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

## 2b. ② Relay — macOS arm64(맥미니, 2단계)

[`…-relay-footprint-215509.json`](2026-11-26-m7-perf-relay-footprint-215509.json) · [`.summary.md`](2026-11-26-m7-perf-relay-footprint-215509.summary.md) · 조건 [`…-conditions-215509.json`](2026-11-26-m7-perf-conditions-215509.json). 방법은 §2 와 같다. 대상 `jang2162@byeonghyeon-ui-Macmini.local`(LAN, mDNS), Darwin arm64, 측정 때 원격 load 1.88 · 1.93 · 1.88. 바이너리는 이 기기에서 `mise run relay-build`(`relay` 프로필 — fat LTO · opt-level z · strip, 배포물과 같은 프로필)로 지은 `pitwall-relay-0.0.0-macos-aarch64`(46,829,120 B). 원격의 측정 자리는 `~/pitwall-perf-m7/t-measure-*`(측정 시험의 `PW_TEST_RELAY_REMOTE_DIR`) — 끝나고 지웠다(§6).

| 항목 | macOS arm64 맥미니(이번) | macOS arm64(M7-04, 이 기기) | M7-P13 |
| --- | --- | --- | --- |
| 유휴 RSS, 프로젝트 없음 | 28.8 MiB | 22.9 MiB | < 30 |
| RSS, 프로젝트 하나(LSP 없이) | 36.1 MiB | 32.5 MiB | < 80 |
| 기동 → 첫 `status` | 56.3 ms | 23 ms | < 300 |
| 바이너리 한 판 | 44.7 MiB | 41.2 MiB | < 56 |
| 상태(로그 제외) | 0.2 MiB | — | < 10 |

판정: 다섯 모두 목표 안. 유휴 RSS 는 상한까지 1.2 MiB 다 — M7-04 의 22.9 MiB 보다 5.9 MiB 크다(그 사이 M7-05 ~ M7-25 가 Relay 에 기능을 더했다). 바이너리도 41.2 → 44.7 MiB 로 컸다.

## 3b. ⑤ 다시 붙기 — 맥미니(LAN SSH, 2단계)

[`…-relay-reattach-215509.json`](2026-11-26-m7-perf-relay-reattach-215509.json) · [`.summary.md`](2026-11-26-m7-perf-relay-reattach-215509.summary.md). SSH 대상이라 컨테이너를 얼리는 대신 이 기기의 `ssh … proxy` 프로세스를 죽인 때부터 다음 실행 출력까지: 164 · 167 · 170 ms(중앙값 167), 세 번 모두 같은 링크로 이어 붙었다. 끊김을 알아채는 시간은 들지 않는다(죽인 쪽이 바로 안다) — 컨테이너의 81 ms 보다 큰 것은 새 SSH 연결(LAN 왕복 · 키 교환)이 드는 까닭으로 본다.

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
| 한 번에 돌리기 | `mise run perf-m7`(`scripts/perf-m7.mjs`, 시험 `scripts/perf-m7.test.mjs`) — 단계 `empty` · `idle-procs` · `idle-remote` · `relay-footprint` · `relay-reattach`, `--remote` 때 `stream-fixture` · `remote-typing` · `remote-git-graph` · `remote-fuzzy` |
| ③ · ④ 앱 안 시나리오 | `apps/desktop/src/perf-scenario-remote.ts`(같은 창에서 로컬 → `remote.connect` → `bundle.addMember` → 체크아웃 바꾸기 → 원격, 같은 방법), 드라이버 `pw-perf-m7`(`crates/pw-perf/src/bin`). **재는 빌드는 제품 빌드(release) + cargo feature `perf-remote`**(측정 번들 `target/release/perf-m7-remote/Pitwall.app`) — 그 feature 로만 개발 Relay 받기(`PITWALL_RELAY_DEV_DIST`)와 메모리 기기 키(측정 모드)가 열린다. 지킴 `scripts/perf-features.mjs`(`mise run lint`) |
| ① 원격 설정 있음 | `pw-perf-m6 idle-procs --remote-host <주소>`(전역 설정에 `[[remote_hosts]]` 하나, 앱의 인터넷 소켓 `lsof -i` 를 1초마다) |
| ② · ⑤ | `apps/relay/tests/live.rs` 의 `measure_relay_footprint_over_ssh` · `measure_relay_reattach_over_ssh`(`#[ignore]`, `PW_PERF_M7 <json>` 줄) |
| ④ 픽스처 | `stream-fixture` — `target/perf-git/graph` · `target/perf-m7-files`(10만 파일, 커밋 하나)의 git bundle → 원격 `~/pitwall-perf-m7/graph` · `files`(clone, commit-graph). 원격 체크아웃이 로컬 프로젝트와 같은 저장소여야 묶음에 더해진다(M7-10) |

## 5. 남은 측정 — 무엇이 필요한가

- **① (이 기기)**: 3단계에서 잼(§7). 다시 잴 때 `mise run perf-m7 -- --max-load 4.5 --only empty,idle-procs,idle-remote`(번들 빌드 포함). 앱이 앞에 뜨고 키 · 마우스 입력은 보내지 않는다.
- **② macOS · ⑤ SSH**(2단계에서 잼 — 아래는 다시 잴 때): 맥미니 주소, 호스트 키를 이 기기 `~/.ssh/known_hosts` 에, macOS arm64 `relay` 프로필 바이너리(`mise run relay-build`). 맥미니에 `sha256sum` 이 있어야 한다(설치 확인이 쓴다 — 없으면 `live_relay_ready` 가 실패로 알린다). `mise run perf-m7 -- --remote <user@host> --relay-bin target/relay-dist/pitwall-relay-<판>-macos-aarch64 --only relay-footprint,relay-reattach,stream-fixture`.
- **② Linux 판정**: fat LTO 로 지은 배포물(위 §2).
- **③ · ④**: 3단계에서 맥미니에 NetBird 경유로 한 회씩 잼(§8). 같은 LAN(mDNS) 에서 다시 잴 때는 측정 번들에 「로컬 네트워크」 허용이 필요하다(§6) — NetBird 경로(utun)에서는 허용 창이 뜨지 않았고 필요하지 않았다. 명령은 `mise run perf-m7 -- --short --no-build --max-load 60 --remote <user@host> --only stream-fixture,remote-typing,remote-git-graph,remote-fuzzy`.

## 6. 2단계 — 앱 안 원격 시나리오를 돌려 본 것(판정 안 함 — 이 기기 조건)

| 실행(시각) | 결과 | 기록 |
| --- | --- | --- |
| `222000` | `local_typing` ✓(dispatch p50 1 ms · 최대 3 ms, 막힘 최대 16 ms · 50 ms 넘는 것 0, 300키 5,001줄 파일) → `remote_connected` ✓ **7.1 s**(ssh → install → handshake — 개발 Relay 를 처음 올리고 SSH 페어링까지) → `remote_member_added` ✓ 98 ms → `checkout_switched` ✗ 5분 시간 초과 | [`…-remote-typing-short-222000.json`](2026-11-26-m7-perf-remote-typing-short-222000.json), 픽스처 [`…-stream-fixture-short-222000`](2026-11-26-m7-perf-stream-fixture-short-222000.summary.md), 조건 [`…-conditions-short-222000.json`](2026-11-26-m7-perf-conditions-short-222000.json). 이 기기 load 16.9 |
| 2026-11-30 `150619` | 원격에 닿지 않음 — 이 기기가 맥미니와 다른 망(en0 192.168.100.203, 맥미니 192.168.0.236)이라 mDNS 이름이 풀리지 않았다. 하네스의 첫 ssh 가 30분 기다렸다 → `ConnectTimeout=15` 를 넣었다. 원격에는 아무것도 만들지 않았다 | 조건 파일은 지웠다(단계 없음) |
| `223441`(앞 둘 `223105` · `223216` 도 같아 결과 파일은 지웠다) | `remote_connected` ✗ — 연결 로그 「ssh: connect to host byeonghyeon-ui-macmini.local port 22: Undefined error: 0」 | [`…-remote-typing-short-223441.json`](2026-11-26-m7-perf-remote-typing-short-223441.json) |

- **체크아웃 바꾸기가 멈춘 까닭(추정 · 고침 · 실기 미확인).** 시나리오는 원격 트리의 행을 창 안 꼴(`pitwall-remote://<머신>/…`)의 `data-path` 로만 알아봤다. 파일 트리는 활성 체크아웃 연결이 돌려준 그 머신의 경로(`/Users/…/pitwall-perf-m7/graph/perf`)를 그대로 쓴다(`file-tree/project-view.tsx` — `fs.list` 의 경로). 원격 체크아웃 뿌리(시나리오 인자) 아래의 행도 원격으로 보게 고쳤고(`remoteTreeRow`), 다시 멈추면 시간 초과 글에 활성 체크아웃 열쇠와 트리 행 셋을 싣는다.
- **로컬 네트워크 허용.** macOS 는 앱(과 앱이 띄운 `ssh`)이 LAN 주소에 붙을 때 그 앱의 「로컬 네트워크」 허용을 요구한다. 허용이 없거나 거절되면 `ssh` 가 「connect to host … port 22: Undefined error: 0」 으로 끝난다 — 사람에게는 원인이 보이지 않는다(Pitwall 은 「ssh could not connect」 로만 보인다). 같은 명령을 터미널에서 돌리면 붙는다(터미널 앱의 허용). 측정 번들은 ad-hoc 서명이라 **다시 지을 때마다 서명이 바뀌어 허용이 풀린다**(첫 번들 `222000` 은 붙었고, 다시 지은 번들은 세 번 모두 막혔다). 사람이 「시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크」 에서 측정 번들을 켜야 한다.
- **제품 쪽 후속(이월 메모에 넣을 문장).** 「macOS 에서 LAN 원격 호스트에 붙을 때 `ssh` 가 `connect to host … : Undefined error: 0`(EHOSTUNREACH 없이 errno 0)으로 끝나면 로컬 네트워크 개인정보 차단으로 알아보고, 연결 진단(웰컴 「원격」 · 체크아웃 추가)에 「시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 Pitwall 을 켜세요」 안내를 띄운다(`pw_remote` 의 `RemoteFailureKind` 에 그 갈래 — M7-08 진단). 서명이 바뀌는 판 올림 뒤에도 허용이 풀릴 수 있다.」
- **맥미니에 남긴 것.** 실행마다 끝에 정리했다: 시작 때 없던 `~/.local/share/pitwall` · `~/.config/pitwall` · `~/.local/state/pitwall` 을 지우고, 시작 때 있던 `~/.cache/pitwall`(사람의 Pitwall 캐시 — `registry/` 하나)은 새 최상위 항목이 없어 지운 것이 없고 지문이 시작과 같았다(「바뀜」 없음). `~/pitwall-perf-m7`(픽스처 · 측정 자리 — 222000 끝에 201,220 KiB, 그 뒤 108,664 KiB)을 지웠다. 정리 뒤 남은 경로 없음 · `pgrep -f pitwall-relay` 빈 것(조건 파일의 `remoteCleanup`). ② · ⑤ 실행(`215509`)은 정리를 넣기 전이라 `~/pitwall-perf-m7/t-measure-*`(92,556 KiB)가 남았다가 다음 실행 끝에 함께 지워졌다.
- **사람의 키체인.** 측정 번들은 측정 모드에서 기기 키를 메모리에만 둔다. 실행 전 로그인 키체인의 「Pitwall Device Key」 항목 0개, `222000` 이 붙은(페어링한) 뒤에도 0개(`security dump-keychain` 의 서비스 이름 세기).

## 7. 3단계 — ① Desktop 기준선(2026-12-02)

[`…-empty-115744.json`](2026-12-02-m7-perf-empty-115744.json) · [`.summary.md`](2026-12-02-m7-perf-empty-115744.summary.md) · [`…-idle-procs-115744`](2026-12-02-m7-perf-idle-procs-115744.summary.md) · [`…-idle-remote-115744`](2026-12-02-m7-perf-idle-remote-115744.summary.md) · 조건 [`…-conditions-115744.json`](2026-12-02-m7-perf-conditions-115744.json).

| 조건 | 값 |
| --- | --- |
| 커밋 | `11f71b54`(main `b6214e59` + 이 행의 하네스 고침 · 3단계 원격 기록) — `dirty` false. 앱 코드는 main 그대로 |
| 시각(KST) | 2026-12-02 11:59:50 – 12:07:10(실행 `115744`) |
| 화면 | 내장 Color LCD 하나(3024 × 1964 Retina, 1512 × 982 @ 120 Hz) — M5 기준선과 같다. 단계마다 같았다 |
| 사람 입력 | 없음 — `HIDIdleTime` 이 단계 시작마다 335 · 439 · 562 초로 줄지 않고 늘었다 |
| 화면 잠금 | 아님(기다린 잠금 0초) |
| 부하 | 1분 load: 번들 빌드 뒤 13.65 에서 4.5 아래가 되기까지 하네스가 90초 기다림 → `empty` 시작 3.95, `idle-procs` 1.79, `idle-remote` 1.42, 끝 1.34. 시작 때 CPU 상위는 WindowServer 28 % 뿐 |
| 기기 · OS | Mac17,9 · Apple M5 Pro · 15 CPU · 48 GiB · macOS 27.2.1 (26B131) — M5 · M6 끝과 같다 |

| 항목 | 이번(기준선 조건) | M6 끝(외부 2560 × 1440 두 대 · 입력 있음 — 판정 안 함) | M5 끝(기준선 조건) |
| --- | --- | --- | --- |
| 콜드 스타트 중앙값 | **493 ms**(485 – 526) | 528 ms(526 – 580, 유효 3) | 467 ms |
| 유휴 메모리 중앙값(phys_footprint, 앱 + WebKit) | **252.2 MB**(249.4 – 338.5) | 230.4 MB(228.5 – 273.6) | 234.9 MB |
| — WebContent(전형 회) | 145 – 150 MB | 128 – 132 MB | 136 – 137 MB |
| — `pitwall` | 67 – 69 MB | 67.5 – 69 MB | 59 – 61 MB |
| — WebKit GPU | 20.8 – 25.0 MB | 17.4 – 18.2 MB | 20.7 – 24.9 MB |
| 유휴 자손(`idle-procs` · `idle-remote`) | 0 · 0 | 0 | — |

**판정(옛 방식 — 아래 「새 방식」 이 대신한다): 콜드 스타트 목표 안, 유휴 메모리 실패**(18 M7-26 완료 기준 「①의 값이 M6 기준선을 넘으면 실패」 — 허용폭이 적혀 있지 않아 중앙값 그대로 견줌).

**원인(프로세스별 비교 — 코드를 짚은 것은 아니다).**

- `pitwall`(Rust 프로세스 — Host 가 그 안에 있다)은 M6 끝과 같다(67 – 69 MB). M5 → M6 에서 이미 +8 MB 였다.
- 늘어난 것은 **WebContent(웹뷰 JS 힙 · DOM)** 다. 같은 내장 화면의 M5 끝보다 약 +10 MB(136 → 146 MB 남짓). M7 이 프런트에 더한 원격 화면(웰컴 「원격」 · 체크아웃 추가 · 원격 상태 · 원격 트리 등)의 번들 · 초기 상태로 본다 — 무엇이 몇 MB 인지는 재지 않았다(다음 행이 할 일: 웹뷰 힙 스냅숏을 M6 끝 커밋과 견줘 원격 쪽 모듈이 빈 프로젝트에서도 올라오는지 본다).
- M6 끝 값(230.4 MB)이 작은 것은 일부 **화면 조건 차이**다 — 외부 1x 화면이라 WebContent(128 – 132 MB) · GPU(17 – 18 MB)가 내장 Retina 화면의 M5(136 · 21 – 25 MB)보다 작게 나왔다. 그래서 이번 252.2 MB 는 M6 대비 +21.8 MB 지만 같은 화면 조건의 M5 대비로는 +17.3 MB 다.
- 5회 중 2회(338.5 · 282.2 MB)는 WebContent 만 커진 회다(237.6 · 180.9 MB) — M5 · M6 에도 있던 꼴(GC 시점)이라 중앙값에는 들지 않는다.

**관찰(판정 밖) — 새 프로필의 기동이 GitHub 로 나간다.** `idle-procs` · `idle-remote` 모두 회마다 `pitwall` 의 인터넷 소켓 2개(`github.com` 20.200.245.247:443 · GitHub CDN 185.199.110.133:443)가 유휴 창에 열려 있었다. 업데이트 시작 확인은 이 실행에서 꺼져 있었다(`update check on startup is off for this run` — 코어 로그). 주소 꼴(github.com 릴리스 → CDN 리다이렉트)과 캐시가 없는 새 측정 프로필이라는 점에서 **도구 registry 고정 판 가져오기**(`pw-tools` `RegistryService::ensure` → `fetch_pinned` — 고정 판 캐시가 없으면 받는다)로 추정한다 — 로그에 그 줄이 없어 확인하지 않았다. 원격 호스트 설정과 무관하고 ssh · 링크가 아니므로 ① 의 「링크 · ssh 가 없다」 는 목표 안으로 본다. 다만 하네스는 소켓이 있으면 `verdict` 를 「something spawned」 로 적는다(자손 0 인데도) — 판정 글이 원인을 가린다.

**뒤따른 원인 확인(M7-26d, 2026-12-02 12:31 — 판정 안 함: load 5.8 · 1회).** ① 위 「관찰」 의 소켓은 추정대로 도구 registry 고정 판 받기였다 — 웹뷰가 창을 띄울 때(하루 한 번) 부르는 `tools.updates` 가 고정 판 캐시 없는 새 프로필에서 `ensure` 로 `registry.json.zip` 을 받았다(설치본이 없어 견줄 것도 없는데). 설치본이 없으면 받지 않게 고쳤고(`51efeea1`), 하네스는 소켓을 모든 idle 회에서 판정하고 「internet sockets open」 으로 따로 적는다(`bfe4a717`). 고친 번들의 `idle-procs` 는 소켓 0 · 「nothing spawned」([`…-idle-procs-short-123151`](2026-12-02-m7-perf-idle-procs-short-123151.summary.md)). ② 그와 함께 **`pitwall` 이 67 – 69 → 59.5 – 61.0 MB**(M5 끝 59 – 61 과 같다) — M5 → M6 에 늘었던 약 8 MB 는 이 받기(TLS 클라이언트 · 파싱한 고정 판 색인)였다. `empty` 1회 합계 248.4 MB(WebContent 151.1 · `pitwall` 59.5 · GPU 25.0 — [`…-empty-short-123151`](2026-12-02-m7-perf-empty-short-123151.summary.md)). ③ **WebContent 는 줄이지 못했다.** 웹뷰 첫 청크(`index-*.js`, 모든 창이 처음에 받는 하나뿐인 청크)는 M5 끝 3,469 KB → M6 끝 3,640 → 지금 3,800 KB(최소화 뒤), 모듈별(최소화 전)로 M5 대비 run +131 KB · debug +75 · i18n +65 · welcome +42 · xterm 검색 +32 · git +31 · terminal +27 · checkout +25 — 한 모듈이 몰아 늘린 것이 아니다. `schema` 청크(804 → 1,104 KB)는 지연 로딩이라 기동과 무관하다. 기동 뒤 WebContent 의 `footprint` 범주는 `WebKit Malloc` 87 MB · 그래픽 16 MB · JIT 코드 8 MB — 힙 스냅숏(웹 인스펙터)은 출시 번들에서 열 수 없어 모듈별 힙은 재지 못했다. 같은 화면의 M5 대비 WebContent 약 +10 MB 는 기본 레이아웃이 그리는 기능(run · terminal · checkout 연결 등)과 코드 증가의 합으로 본다.

**같은 번들의 기준선 조건 측정(M7-26d, 2026-12-02 12:33 – 12:41, 실행 `123332`, 커밋 `4af3dc47` · dirty false — 웹뷰 코드는 `115744` 와 같다).** 조건: 내장 화면 하나 · `HIDIdleTime` 483 · 585 초 · load 2.02 · 1.89 · 잠금 아님. 콜드 스타트 **515 ms**(489 – 548). 유휴 메모리 **314.3 MB**(278.6 – 332.7, 유효 5) — **`pitwall` 은 5회 모두 58.4 – 61.6 MB**(고침 전 67 – 69)인데 **WebContent 가 5회 모두 186 – 237 MB** 였다(`115744` 의 전형 회 145 – 150, 큰 회 2번 181 · 238). 웹뷰 코드가 같은 번들에서 WebContent 가 회마다 40 – 90 MB 갈리므로, 이 칸은 GC · 해제 시점이 정한다 — 기동 10초 뒤 표본 하나의 중앙값은 「코드가 무거워졌는가」 를 가르지 못한다. 18 M7-26 의 규칙대로 적으면 **실패(314.3 > 230.4 MB)** 지만 원인은 이 브랜치의 변경이 아니다([`…-empty-123332`](2026-12-02-m7-perf-empty-123332.summary.md) · [`…-idle-procs-123332`](2026-12-02-m7-perf-idle-procs-123332.summary.md) — 소켓 0 · 「nothing spawned」). 표본을 여럿(예: 10 · 20 · 30 초)으로 하거나 WebContent 의 `footprint` 범주(`WebKit Malloc` 의 dirty)만 따로 보는 방법이 필요하다.

**새 방식 — 10 · 20 · 30초 표본의 최솟값(M7-26d, 사람 판정 2026-12-02, 하네스 `1341ecff`).** 유휴 메모리는 첫 프레임 10 · 20 · 30초 뒤에 표본을 뜨고 합이 가장 작은 것을 그 회의 값으로 한다(프로세스별 값 · 표본마다의 합은 결과의 `memory_samples` 에 모두 남는다, CONTRIBUTING.md 「성능 기준선」 「유휴 메모리」). 옛 방식의 기준선과는 견주지 않고, 견줄 커밋의 번들을 따로 지어 같은 하네스로 다시 잰다(`perf-m7 --app <번들> --tag <이름>`).

| 번들(커밋) | 실행 | 조건 | 콜드 | 유휴(최솟값) 중앙값 | WebContent | `pitwall` | GPU | `idle-procs` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 지금(`m7-26d` — main `423e3fe4` + `tools.updates` 고침, 앱 코드는 `51efeea1`) | `130304` | load 시작 4.44 · 4.26(올라감), `HIDIdleTime` 0 · 0 — **사람 입력 있음**, 6회 중 2회 가려짐으로 빠짐 | 539 ms | **215.4 MB**(211.5 – 217.0, 유효 3) | 122 – 129 | 60.2 – 60.7 | 14.5 – 16.5 | 208.2 – 217.7 MB(중앙 213.9), 소켓 0 · nothing spawned |
| M6 끝(`2b175494`) | `131138` | load 4.22 · 4.03, `HIDIdleTime` 213 · 77 초, 6회 중 3회 가려짐으로 빠짐 | 514 ms | **212.7 MB**(207.4 – 214.3, 유효 3) | 118 – 122 | 62.0 – 65.0 | 14.4 – 16.9 | 210.5 – 211.0 MB(유효 2), **소켓 2**(고정 판 registry 받기 — 고치기 전) |
| M5 끝(`f42cf4ce`) | — | 준비 회 도중 멈춤(사람이 기기를 다시 씀) | — | **남음** | — | — | — | — |

- **판정 안 함 — 조건**(입력 · 가려짐 · 측정 중 load). 같은 조건에서 나란히 잰 참고 값으로는 지금이 M6 끝보다 **+2.7 MB(1.3 %)** 이고, WebContent +4 – 7 MB · `pitwall` −2 – 4 MB(받기 고침)다. 넘으면 원인 후보는 첫 화면 묶음(`index-*.js`) 3,469(M5) → 3,640(M6) → 3,800 KB(§7 위 「원인 확인」).
- 10초 표본은 회마다 240 – 318 MB 로 크고 들쭉날쭉했고, 대부분의 회에서 최솟값은 30초 표본이었다 — 옛 방식의 252 · 314 MB 는 주로 이 시점의 값이다. GPU 가 이 두 실행에서 14 – 17 MB 로 앞 실행(20 – 25)보다 작다 — 둘 다 같은 내장 화면이라 견줌은 같은 실행 안에서만 한다.
- **남음 — 사람이 기기를 비울 때**: 세 번들을 같은 조건(내장 화면 하나 · 입력 없음 · load ≤ 4.5 · 잠금 아님)에서 다시 잰다. 번들은 지어 두었다 — 지금 `target/release/perf-m6/Pitwall.app`, M6 끝 `target/perf-old/m6-end/Pitwall.app`, M5 끝 `target/perf-old/m5-end/Pitwall.app`(워크트리 `m7-26d` 안, 옛 커밋은 `git archive` 로 풀어 고치지 않고 지었다). 명령(워크트리에서, bash): `for t in "target/release/perf-m6/Pitwall.app m7-26d" "target/perf-old/m6-end/Pitwall.app m6-end" "target/perf-old/m5-end/Pitwall.app m5-end"; do set -- $t; mise run perf-m7 -- --app "$1" --tag "$2" --max-load 4.5 --only empty,idle-procs; done` — zsh 에서는 `set -- ${=t}`.

## 8. 3단계 — ③ · ④ 원격(맥미니, NetBird 경유, 2026-12-02)

대상 `jang2162@mac-mini.vpn.develma.com`(NetBird IP 10.90.65.122 — **WireGuard 터널 경유 SSH, LAN 이 아니다**. 지연이 같은 LAN 과 다를 수 있다). 측정 번들 `target/release/perf-m7-remote/Pitwall.app` 은 2026-11-26 에 지은 그대로(다시 짓지 않음). 맥미니 1분 load 시작 ≈ 1.2. 이 기기: 내장 화면 하나, 1분 load 2.4 – 3.0, 잠금 아님.

| 실행 | 결과 | 기록 |
| --- | --- | --- |
| `115016` | `stream-fixture` ✓ → `remote-typing` ✗ **기동 실패**(「no first frame in 60 s … window hidden 1x」 — 앱 창이 첫 프레임 전에 가려졌다. 단계 시작 `HIDIdleTime` 59 초 — 사람이 기기를 막 떠나던 때) → `remote-git-graph` ✓ → `remote-fuzzy` ✓ | [`…-remote-git-graph-short-115016`](2026-12-02-m7-perf-remote-git-graph-short-115016.summary.md) · [`…-remote-fuzzy-short-115016`](2026-12-02-m7-perf-remote-fuzzy-short-115016.summary.md) · [`…-remote-typing-short-115016`](2026-12-02-m7-perf-remote-typing-short-115016.summary.md)(실패 기록) · 조건 [`…-conditions-short-115016.json`](2026-12-02-m7-perf-conditions-short-115016.json) |
| `115332` | `stream-fixture` ✓ → `remote-typing` ✓(위 실패 단계만 다시) | [`…-remote-typing-short-115332`](2026-12-02-m7-perf-remote-typing-short-115332.summary.md) · 조건 [`…-conditions-short-115332.json`](2026-12-02-m7-perf-conditions-short-115332.json)(`dirty` true — 앞 실행의 기록 파일이 커밋 전이었다. 앱 · 하네스는 `2ddc11ea` 그대로) |

| ③ 타이핑(300키, 같은 창) | 로컬 | 원격 |
| --- | --- | --- |
| dispatch p50 | 1 ms | 1 ms |
| dispatch 최대 | 6 ms | 3 ms |
| 메인 스레드 막힘 최대 | 17 ms | 14 ms |
| 50 ms 넘는 막힘 | 0 | 0 |

| ④ | 로컬 | 원격 |
| --- | --- | --- |
| git 그래프 ⌘9 → 첫 해시 | 86 ms | 34 ms |
| ⌘9 → 다음 프레임 | 152 ms | 67 ms |
| ⌘9 → 모든 행(1초 멈춤까지) | 568 ms | 16,767 ms |
| 퍼지 첫 질의 → 첫 결과 프레임 | 32 ms | 83 ms |
| 이어진 질의 p50 · 최대 | 33 · 35 ms | 50 · 100 ms |

연결(설치 · 페어링 · 링크): 타이핑 14.6 s · 그래프 17.7 s · 퍼지 3.2 s(이미 설치된 Relay 에 붙음).

- **③ 판정: 원격 = 로컬.** 키 입력은 링크를 기다리지 않는다(설계대로 — 문서가 웹뷰에 있다).
- **④ 읽는 법.** 그래프 첫 화면은 원격이 로컬보다 빠르게 나왔다(첫 쪽이 작게 먼저 오는 스트림 — 로컬은 같은 창에서 먼저 돌아 캐시가 차갑다). 모든 행이 오기까지는 16.8 s 로 길다 — 10만 행을 터널로 받는다(첫 화면 목표 밖, 참고). 퍼지는 질의마다 링크 왕복이 들어 키 입력당 50 – 100 ms 다. 이 측정의 로컬 값(32 – 35 ms)도 「질의 → 결과 첫 프레임」 이라 06 의 「키 입력당 < 30 ms」(검색 계산) 와 같은 잣대는 아니다.
- **로컬 네트워크 허용.** NetBird 경로(utun 인터페이스 · 10.90/16)에서는 허용 창이 뜨지 않았고 앱의 ssh 가 바로 붙었다 — macOS 의 「로컬 네트워크」 차단은 LAN 주소에만 걸린다고 본다(§6 의 LAN 실패와 대조).
- **맥미니 정리 — 하네스 버그를 찾아 고침.** 두 실행 모두 끝에 시작 때 없던 `~/.local/share/pitwall` · `~/.config/pitwall` · `~/.local/state/pitwall` · `~/pitwall-perf-m7`(109,488 KiB)를 지웠고 `~/.cache/pitwall` 은 새 항목 없음 · 지문 같음(「바뀜」 없음)이었다. 그러나 **Relay 데몬은 「killed」 라 적히고도 살아 있었다**(70921 · 71726). 맥미니의 로그인 셸이 zsh 라 정리 줄의 따옴표 없는 `$pids` · `$found` 가 낱말로 쪼개지지 않아 `kill` 이 인자 하나로 실패했다(오류는 `2>/dev/null` 로 묻힘) — zsh 에서는 「시작 때 돌던 것은 끄지 않는다」 비교도 깨져 사람의 데몬까지 끌 목록에 들어갔다(그 `kill` 도 같은 까닭으로 실패). 두 데몬은 측정이 띄운 것(설치 자리가 시작 때 없었다)이라 pid 로 껐고, 끝에 맥미니에 `pitwall-relay` 프로세스 없음 · 위 경로 없음을 확인했다. 하네스는 명령 치환으로 펼치게 고쳤다(`remoteCleanup`, 시험을 sh · zsh 두 셸로 — 옛 구현은 zsh 갈래만 실패). 2단계(2026-11-26)의 `remoteCleanup` 기록도 같은 까닭으로 「killed」 가 실제와 달랐을 수 있다.

