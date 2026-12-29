# 03. 아키텍처

## 1. 전체 구조

```
┌──────────────────────── Desktop (Tauri) ─────────────────────────┐
│  React UI (프로젝트 탭 N개)                                         │
│     │  JSON-RPC (Tauri IPC)  + 이벤트 스트림                         │
│  ┌──▼──────────────────────────────────────────────────────────┐  │
│  │ Host Router  — project_id → Host 연결로 라우팅                │  │
│  └──┬───────────────────────────────┬──────────────────────────┘  │
│     │ in-process                    │ pw-link (QUIC 직접 / SSH)     │
│  ┌──▼──────────────┐                │                             │
│  │ Local Host      │                │                             │
│  │ (pw-core 등)     │                │                             │
│  └──▲──────────────┘                │                             │
│     │                               │                             │
│  MCP Server (rmcp)  ── stdio / Streamable HTTP(127.0.0.1) ◄── 에이전트 │
└─────────────────────────────────────┼─────────────────────────────┘
                                      ▼
                        ┌────── 원격 머신 ───────┐
                        │ pitwall-relay (동일 코어)│
                        │ fs / git / lsp / dap /  │
                        │ run / db(옵션)           │
                        └────────────────────────┘
```

**핵심: "Host" = 한 머신에서 프로젝트를 다루는 헤드리스 서비스.**
- 로컬 프로젝트 → 데스크톱 프로세스 안의 Local Host가 처리
- 원격 머신의 프로젝트 → 원격에 설치된 `pitwall-relay`가 처리, 데스크톱은 같은 RPC를 `pw-link` 위로 전달
- 두 Host 는 같은 조립(`crates/pw-host` — 기능 크레이트의 메서드 등록과 그 사이의 붙임)으로 만든다. Desktop 과 Relay 는 부품(`HostParts` — 비밀 저장소 · askpass · 열기 요청 자리 · tokio 런타임 핸들 등)만 다르게 넣는다. `pw-host` 는 tauri 에 의존하지 않는다(18-m7-plan M7-01)
- 같은 저장소의 로컬 · 원격 체크아웃은 사람에게 프로젝트 하나다 — 머신마다의 프로젝트를 Desktop 이 묶음으로 잇고, Host 는 다른 머신의 체크아웃을 알지 못한다(08-remote-mobile.md 「프로젝트와 체크아웃 (D57)」)
- (보류) 모바일을 붙일 경우에도 같은 RPC를 `pw-link`로 사용하도록 role 메타데이터를 유지
- 확장(`pw-ext`)은 Host 안에서 로드 → 원격 Relay에서도 같은 확장이 동작
- UI와 MCP는 Host가 로컬인지 원격인지 몰라도 된다

## 2. 코어 모듈 (Host 내부)

| 모듈 | 책임 | 주요 이벤트 |
|---|---|---|
| `workspace` | 프로젝트 열기/닫기, 설정 로드, 모듈 수명주기 | `project.opened`, `config.changed` |
| `fs` | 파일 트리, 읽기/쓰기, 감시, 파일/텍스트 검색 | `fs.changed` |
| `git` | status/log/graph/blame/diff, 쓰기 작업, 저장소 감시 | `git.refsChanged`, `git.statusChanged` |
| `index` | tree-sitter 파싱, 심볼 인덱스 | (진행은 `Task`) |
| `lsp` | 언어 서버 수명주기, 요청 프록시, 진단 집계 | `lsp.diagnostics`, `lsp.status` |
| `runtime` | 런타임 환경 해석 (mise · direnv · asdf · 로그인 셸 · 수동), 디렉터리별 env 캐시 — §5-1 | `runtime.changed` |
| `run` | 실행 구성, 태스크 감지, 프로세스/PTY, 로그 버퍼 | `run.started`, `run.exited`(프로젝트 범위, payload `RunInfo` — 17-m6-plan M6-02), `run.ports`(포트가 바뀔 때, payload `RunInfo` — M6-08) — 출력은 스트림 `run.attach { runId, since }` |
| `dap` | 디버그 세션, 브레이크포인트, 스택/변수 | `debug.stopped` · `debug.continued` · `debug.output` · `debug.ended` · `debug.breakpoints`(이벤트 이름은 기능 이름 — 구현 `crates/pw-debug`, 17-m6-plan M6-17) |
| `db` | 연결 풀, 쿼리 실행(스트리밍), 스키마 캐시 | `db.queryProgress`, `db.schemaChanged` |
| `secrets` | 키체인 접근 (로컬에서만; 원격 Relay에는 필요 시 전달) | |

- 모든 모듈은 `ProjectContext`(루트 경로, 설정, 이벤트 버스, 취소 토큰)를 받는다
- 파일 감시(M1-06, 12-m1-plan.md 결정 M1-D7): 프로젝트 탭이 `fs.watch { projectId, worktree? }` 스트림을 여는 동안 Host 가 창의 루트(활성 워크트리가 있으면 그 안의 프로젝트 루트)를 감시한다. 스트림이 닫히면(창이 닫히거나 연결이 끊김) 놓고, 활성 워크트리가 바뀌면 창이 닫고 다시 연다. 같은 루트를 보는 창이 여럿이면 OS 감시는 하나다. 바뀐 경로는 프로젝트 범위 토픽 `fs.changed { root, worktree, paths, kinds, rescan }` 로 나간다 — 디바운스는 고정 창(쉬던 중 첫 이벤트가 75 ms 창을 연다)이라 계속 쓰는 동안에도 75 ms 마다 나간다. `kinds[i]` 는 창이 닫힐 때 디스크를 보고 정해 `removed` 는 확실하고 `created` · `modified` 는 힌트다. `modified` 도 받는 쪽이 처음 보는 새 경로일 수 있다(rename 으로 들어온 경로 — 다른 폴더 · 루트 밖에서 옮겨 온 항목, 원자 쓰기로 새로 만든 파일). 목록 · 인덱스를 가진 쪽은 자기가 모르는 경로의 `modified` 를 생성으로 다룬다. `rescan` 이면(OS 큐 넘침 · 감시 오류 · 창 하나에 4096 경로 초과) `paths` 가 비고 받는 쪽이 루트를 다시 읽는다. `.git/` 안은 거르고(다시 읽으라는 OS 플래그도 `.git/` 안 경로에 붙은 것은 따르지 않는다), 심링크는 따르지 않는다(루트 밖을 가리키는 링크 너머의 변경은 오지 않는다). ignore 된 폴더 안의 변경은 재귀 감시(macOS · Windows)에서 그 폴더(가장 바깥의 ignore 된 폴더) 경로 하나의 `modified` 로 접히고(받는 쪽은 그 아래 펼친 것을 다시 읽는다), Linux 는 그 폴더를 감시하지 않아 오지 않는다. Linux 는 새 폴더에 감시를 건 뒤 그 폴더를 읽어, 감시가 붙기 전에 생긴 항목(폴더를 만들고 곧바로 쓰기 · `cp -r` · 압축 풀기)도 `created` 로 낸다. 한도를 넘은 뒤에 거는 폴더는 모두 5초 폴링이고(경고는 Host 에서 루트마다 한 번), 폴링으로 보는 동안 창의 상태바에 「파일 감시: 폴링」 항목이 남는다. 에이전트식 쓰기(임시 파일 → rename)의 대상은 변경 하나로 보이고, 임시 파일 경로는 OS 의 「생성」 이 정확한 곳(Linux · Windows)에서만 뺀다 — macOS FSEvents 는 같은 경로의 최근 기록을 플래그로 합쳐 주어, 그것을 믿고 빼면 방금 만든 파일의 진짜 삭제를 잃는다(그래서 macOS 에서는 임시 파일 경로가 `removed` 로 함께 온다). 스트림의 항목은 감시 방식(`recursive` · `folders` · `polling`)이다. `paths` 는 알린 때의 실제 경로일 뿐이다 — 받는 쪽이 디스크를 다시 볼 때는 그사이 중간 구성 요소가 링크로 바뀌었을 수 있으므로, 목록 · 응답에 넣기 전에 정규화한 실제 경로가 루트(활성 워크트리 포함) 안인지 다시 판정한다(결정 M1-D8)
- 저장소 감시(M2-02, `crates/pw-git` 의 `watch` 모듈): 프로젝트 탭이 `git.watch { projectId, worktree? }` 스트림을 여는 동안 그 저장소의 바뀜을 프로젝트 범위 토픽 `git.statusChanged { worktree, paths? }`(`paths` 가 없으면 전체를 다시 읽는다) · `git.refsChanged { worktree }`(ref · HEAD · 진행 중 작업)로 낸다. `worktree` 는 연 창의 활성 워크트리라 다른 워크트리 창은 버린다. 작업 트리는 따로 감시하지 않고 같은 창의 `fs.changed` 를 저장소 기준 경로로 옮긴다(`rescan` · 버스 큐 넘침 · `.gitignore` · `.gitattributes` 는 전체). git 디렉터리(연결 워크트리면 그 git 디렉터리와 공유 git 디렉터리)는 Host 안의 OS 감시로 따로 본다 — 루트 밖일 수 있지만 무엇이 바뀌었는지 가르는 데만 쓰고 경로 · 내용을 RPC 로 내보내지 않는다(결정 M1-D8 의 ignore 파일과 같은 규칙이라 루트 밖 접근 금지에 걸리지 않는다). 서브모듈의 git 디렉터리(공유 git 디렉터리의 `modules/<이름>/`)는 `HEAD` · `refs/` · `packed-refs` 만 보고, 바뀌면(서브모듈 안의 커밋 · 체크아웃 — 부모 저장소에서는 서브모듈 포인터가 바뀐 것으로 보인다) `git.statusChanged` 전체를 낸다. 디바운스는 `fs.changed` 와 같은 75 ms 창이다. 같은 (프로젝트, 워크트리)를 보는 창이 여럿이면 감시는 하나이고 마지막 스트림이 닫히면 놓는다. 저장소가 없으면 아무것도 감시하지 않고, 그 「없음」 은 창끼리 나누지 않는다 — 나중에 `git init` 하면 창이 스트림을 다시 열어 저장소를 받는다(창이 다시 여는 때는 10-ui.md 「마우스 · 트랙패드」 의 「Git」 절). 신뢰가 바뀌면 저장소를 다시 열고 두 토픽을 전체로 낸다
- 파일 목록 인덱스(M1-12, 12-m1-plan.md 결정 M1-D5 · M1-D4, `crates/pw-fs` 의 `index` 모듈): 감시가 루트를 처음 걸 때 그 루트의 파일 목록을 메모리에 만들고(`ignore` 병렬 걷기, 만들 때마다 프로젝트 범위 작업 — 제목은 Fluent id `task-title-indexing-files`) 마지막 감시 임대가 풀릴 때 버린다. 디스크 캐시는 없다. 작업을 취소하면 그 목록을 버리고 그 만들기를 기다리던 요청은 「취소됨」(`CANCELLED`)으로 끝나며, 감시가 살아 있는 동안 다음 요청 · `rescan` · 버스 큐 넘침이 다시 만든다(그사이의 경로 변경은 버린다). 목록에는 파일만 들고, ignore 된 것과 `.git` 안은 빠지며 숨김 파일은 든다(`.github/…` · `.env.example`). 심링크는 `search.text` 와 같다(실제 대상이 루트 안인 링크만 따라가고, 링크를 지난 파일은 링크 쪽 경로). 루트 자체가 연 때와 다른 실제 경로로 풀리면 목록이 비어 있다. 갱신은 버스의 `fs.changed` 로: 경로마다 지금 디스크를 다시 봐 폴더면 그 아래를 다시 걷고 없으면 그 아래를 지운다(종류는 보지 않는다 — 처음 보는 경로가 `modified` 로 와도 넣는다). 넣기 전에 정규화한 실제 경로가 루트 안 · `.git` 밖인지 다시 판정하고(중간 폴더가 그사이 루트 밖 링크로 바뀌었을 수 있다, 결정 M1-D8), 루트에서 그 경로까지 이름이 부모 폴더에 글자 그대로 있어야 넣는다(대소문자를 가리지 않는 볼륨에서 `Foo.rs` → `foo.rs` 의 옛 이름이 열려도 넣지 않게). 한 묶음에 폴더와 그 아래 경로가 함께 오면 가장 바깥 것만 다시 걷는다. ignore 파일 · `.gitattributes` 가 바뀌면 그 폴더 아래를 다시 걷고, `rescan` · 버스 큐 넘침이면 처음부터 다시 만든다 — 다시 만드는 동안은 옛 목록으로 답하고 그사이 온 변경은 다 만든 뒤 적용한다(65,536 경로를 넘으면 모으지 않고 한 번 더 처음부터 걷는다). 루트 안 폴더 링크 너머의 링크 쪽 항목은 감시가 실제 경로로 알려 다음 다시 만들기까지 갱신되지 않는다. `search.files { projectId, worktree?, query, limit? }`(기본 100, 최대 1000, 질의 256자): 공백으로 가른 낱말이 모두 상대 경로에 맞아야 하고(frizbee 퍼지, 오타 없음, 대문자가 있을 때만 대소문자를 가림), 점수는 낱말마다 경로 점수 + 파일 이름에도 맞으면 그 점수를 더한 것, 벤더 · 생성 파일(M1-02)은 절반이다. 순서는 점수 · 짧은 경로 · 경로순, 일치 위치는 상대 경로의 UTF-16 위치(파일 이름에서 맞았으면 그쪽)다. 처음 만드는 중이면 다 만들 때까지 기다린다. 감시하지 않는 루트(창 없이 부른 요청 · 창과 다른 `worktree`)는 걸어서 만든 목록을 다 걸은 때부터 3초 동안 같은 루트의 요청끼리 나눠 쓰고(동시에 온 요청도 걷기는 한 번, 그동안은 디스크 변경을 따라가지 않는다, 한 번에 4 루트까지) 그 뒤 놓는다. 자원 상한: 감시하지 않는 루트의 걷기와 매칭은 Host 전체에서 4개까지 함께 돌고(`search.text` 와 따로 센다), 차례를 5초 안에 받지 못하면 「바쁨」 오류다 — Readonly · Mobile 기기도 부르는 Read 메서드라서다. 메모리 실측(합성 저장소, release, 2026-10-21): 10만 파일은 목록을 둔 프로세스 최고 약 60 MB(빌드 0.3 s), 100만 파일은 빌드 2.7 s · 빌드 뒤 상주 약 0.33 GB · 질의 중 최고 약 0.8 GB(매칭 하나가 많이 맞는 짧은 질의에서 100 MB 안팎을 잠깐 쓴다). 동시 32 요청도 상한 덕에 최고 약 0.75 GB 로 한 사람이 칠 때와 비슷하다
- 심볼 인덱스(M4-15, 15-m4-plan.md, `crates/pw-index`): 파일 목록 인덱스의 목록을 따라간다 — 같은 수명(감시하는 루트마다, 마지막 감시가 풀리면 버림)과 같은 제외(ignore · `.git` · 벤더 · 생성 판정), 그리고 1 MiB 를 넘는 파일 · 정의 쿼리가 없는 언어는 뺀다. 목록은 파일 목록 인덱스의 관찰 훅(`pw_fs::index::FileListObserver` — 감시 걸기 · 다 만든 목록 · 적용한 변경 · 마지막 감시가 풀림을 적용된 순서대로)으로 받고, 목록 · 변경은 채널에 넣기만 해 파일 검색 · `fs.changed` 적용을 막지 않는다. 감시를 걸 때 「만드는 중」 자리를 곧바로 두므로 목록이 오기 전의 요청도 기다린다. 파일 목록 작업이 취소되면(훅의 `suspended`) 그 루트는 상태 `suspended` 로 파일 목록을 다시 만들 때까지 찾지 않는다(`unindexed`) — 그사이의 변경이 오지 않아 옛 심볼을 믿을 수 없다. 내용으로 판정하는 생성 파일(minified · `Code generated … DO NOT EDIT` · `@generated` 머리 — `pw_lang::generated::generated_or_marked`)도 뺀다. 언어는 경로로 판별하고(`pw_lang::detect` 의 Linguist 단계와 확장의 확장자 — 설정의 `[languages.mapping]` · `.gitattributes` 는 보지 않는다), 정의 쿼리가 있는 언어일 때만 파일을 읽는다. 문법은 언어 확장의 `builtin_grammar`, 쿼리는 그 `queries/<id>/tags.scm`(출처표 `scripts/grammars.toml` 의 `tags`). 처음 목록이 오면 모든 파일을 코어 수 − 1 스레드로 파싱하고 그동안은 프로젝트 범위 작업(Fluent id `task-title-indexing-symbols`)이며 요청은 다 만들 때까지 기다린다. 작업을 취소하면 심볼을 버리고 기다리던 요청은 `CANCELLED`, 다음 요청이 다시 만든다(그사이의 목록 변경은 받아 둔다). 갱신은 목록의 변경마다 바뀐 파일만이고, 목록을 처음부터 다시 만들면 크기 · 수정 시각이 달라진 파일만 다시 읽는다. 다시 읽는 동안은 옛 심볼로 답한다. 디스크 캐시는 없다(첫 판 — M4-19 의 측정 뒤 필요하면). 파싱만 하므로 미신뢰 프로젝트에서도 돈다(결정 M4-D8). 심볼은 이름 · 종류 · 컨테이너(정의 범위를 엄격히 품는 가장 안쪽 심볼) · 정의 범위 · 이름 범위이고 위치는 줄 · UTF-16 글자다. 종류는 정의 캡처(`@definition.<종류>`)를 정의 노드의 문법 종류로 다듬는다(구조체 · 열거 · 트레이트 · 타입 별칭을 가른다, 타입 안 함수는 메서드, 함수 안의 값은 버린다). 같은 이름 노드를 여러 패턴이 잡으면 쿼리에서 앞 패턴이 이긴다(tree-sitter tags 와 같다). RPC(tier Read, `mcp` 없음 — 결정 M4-D21): `index.symbols.search { projectId, worktree?, query, kinds?, limit?, offset? }`(기본 100 · 최대 1000, `offset` 최대 10만, 질의 256자 — 낱말이 모두 이름에 맞아야 하고 frizbee 퍼지, 순서는 점수 · 짧은 이름 · 경로 · 위치. `kinds` 가 없으면 Rust 의 `impl` 은 빠진다. 감시하지 않는 루트는 `unindexed`), `index.file.symbols { projectId, worktree?, path, text? }`(색인에 다 읽은 것이 있으면 그것, `text` 를 주면 그 내용, 아니면 디스크 — 아웃라인 대체, 심볼마다 `parent` 색인), `index.status`(루트마다 상태 · 파일 · 심볼 · 남은 파일 수). 파일 하나는 파싱 + 쿼리 매칭 2 s 안(넘으면 심볼 없음), 글자 위치는 텍스트를 한 번 훑어 구한다(한 줄이 긴 파일도 선형). 매칭 · 텍스트 파싱은 Host 전체 4개까지(5 s 안에 차례를 받지 못하면 「바쁨」). 측정(합성 저장소 파일 2만 · 심볼 50만 · 심볼당 약 445 B, release, 스레드 7 로 「8 코어」 조건, M5 Pro · 부하 평균 약 23, 2026-11-02, 세 번): 첫 색인 4.1 ~ 7.8 s, Rust 힙 +38.6 MiB · RSS 약 +53 MiB, 질의 키 입력당 최대 11 ~ 22 ms(`crates/pw-index/tests/perf.rs`). 미신뢰 저장소에서도 감시만 걸면 모든 코드 파일을 파싱한다 — 구문 강조(연 파일만)보다 파서 노출 범위가 넓다(결정 M4-D8 이 받아들인 면)
- Host → 창 알림: 버스 토픽 `notification.show { level, message, args?, body? }`(Host 또는 프로젝트 범위). `message` 는 Fluent 메시지 id 라 창이 자기 언어로 제목을 만들고, `body` 는 원문이다. 프로젝트 탭이 Host 범위와 자기 프로젝트 범위를 구독해 토스트 · 알림 기록으로 띄운다(10-ui.md 「빈 상태 · 오류 상태」). 버스는 지난 이벤트를 남기지 않으므로 창이 없을 때 낸 알림은 사라진다 — 놓치면 안 되는 상태는 출처를 읽는 길(상태바 등)을 따로 둔다
- 장기 작업은 `Task` 추상(진행률, 취소)으로 통일 → UI 상태바 / MCP 둘 다 표시 가능. 작업 제목이 `task-title-` 로 시작하면 Fluent 메시지 id 다(`extensions/i18n-default/i18n/*/project.ftl`, 원격 창은 Host 와 다른 언어일 수 있어 알림과 같은 방식) — 창이 자기 언어로 만들고, 그 밖의 제목은 그대로 보인다. 진행 · 종료는 버스 토픽 `task.progress` · `task.finished`(범위는 띄운 곳 — Host 또는 프로젝트)로 나가고, 구독 전에 시작한 작업은 `task.list { projectId? }`(Host 범위 + 그 프로젝트) 로 읽으며, 띄운 쪽이 아니어도 `task.cancel { taskId }`(tier write — Owner 만)로 멈춘다. 둘의 범위는 연결의 프로젝트가 아니라 params 다: `task.cancel` 은 같은 Host 의 모든 작업을 멈출 수 있고 `task.list` 는 params 의 프로젝트를 읽는다(이벤트 구독과 같은 규칙 — 원격 Relay 에 연결별 프로젝트 제한이 생기면 이 둘도 그 검사에 넣는다). 프로젝트 탭 상태바는 이 셋으로 작업을 보이고 실패는 오류 알림으로 낸다(10-ui.md 「빈 상태 · 오류 상태」) 결과를 모르게 될 수 있는 일(팩을 보내기 시작한 git push)은 Task 를 막는다(`TaskCtx::shield`): 그 뒤 `task.cancel` 은 작업을 끝내지 않고 요청을 기록해 본문에 알리고, 본문이 멈출 수 없게 되면 `task.list` · `task.progress` 의 `cancellable` 이 거짓이다(상태바는 취소 단추 대신 「취소할 수 없음」 — 19-v1-plan.md V1-01). 막지 않은 작업은 그대로다.

## 3. 프로세스 · 창 모델

- **한 프로세스, 창 여럿, 프로젝트마다 탭 하나.** 창은 「탭 줄 + 보이는 탭 하나」 이고 탭마다 웹뷰 하나를 둔다(20-project-tabs.md 「창과 탭」 · 「한 webview 냐, 탭마다 webview 냐」). 한 프로젝트의 탭은 앱 전체에서 하나다. 설정 창과 단일 파일 창은 탭이 아니라 별도 창이다. 프로젝트의 체크아웃이 여러 머신에 있어도 프로젝트 탭은 하나이고, 그 탭이 쓰는 머신마다 Host 연결을 하나씩 둔다 — 활성 체크아웃의 머신과, 그 안에 열린 파일 · 터미널 등의 체크아웃의 머신(08-remote-mobile.md 「프로젝트와 체크아웃 (D57)」 의 「창과 활성 체크아웃」)
- **「창」 이라는 말**: 설계 문서가 연결 · 권한 · 구독 · 상태를 말하며 「창」 이라고만 쓴 것은 웹뷰 하나다 — 프로젝트 탭 · 새 탭 화면 · 설정 창 · 단일 파일 창. 코드의 「창 label」 도 그 웹뷰의 label 이고, 탭이 든 OS 창의 label(`main-<n>`)이 아니다. 자리 · 크기 · 제목 · 앞뒤 · 닫기 단추를 말할 때는 OS 창이다. 마일스톤 계획(11-m0-plan.md ~ 19-v1-plan.md)의 「프로젝트 창」 은 프로젝트 탭, 「웰컴 창」 은 새 탭 화면이다
- 프로젝트 탭을 닫으면 해당 프로젝트의 LSP/DAP/실행 프로세스 정리 (실행 중 프로세스는 확인 후 — 실행은 「4. RPC 설계」 의 실행 줄, 17-m6-plan M6-06 ⑥)
- 단일 인스턴스: 두 번째 실행(`pitwall path`)은 기존 인스턴스에 인자와 cwd 를 전달하고 종료. 받은 앱은 그 프로젝트의 탭을 보이거나 「드는 창」(20-project-tabs.md 「창과 탭」)에 새 탭으로 열고 그 창을 앞으로 가져온다. 첫 실행도 같은 열기 경로를 지난다(04 F2 「명령줄 규칙」) — 지난 창 · 탭을 되살린 뒤에 연다. 키는 앱 identifier 하나다 — release 는 그대로 하나, **debug 빌드는 identifier 에 「빌드한 크레이트 폴더 + `$DATA`」의 해시를 붙여** 워크트리마다 · 데이터 폴더마다 갈린다(여러 워크트리의 dev 앱이 서로에게 전달되지 않게). release 빌드도 `PITWALL_DATA_DIR` 로 기본이 아닌 `$DATA` 를 주면 identifier 에 그 `$DATA` 의 해시를 붙인다 — 기본 `$DATA` 의 정식 앱은 키 하나 그대로이고, 임시 데이터로 띄운 release 빌드(성능 측정 · 시험)는 정식 앱과 인자를 주고받지 않는다. 그래서 Windows · Linux 에서는 키가 갈린 빌드마다 웹뷰 데이터 폴더(localStorage)도 따로다. macOS WKWebView 는 키가 아니라 번들 identifier 로 저장소를 정하므로, 기본이 아닌 `$DATA` 로 뜬 앱(debug 포함)은 그 `$DATA` 로 정한 별도 웹뷰 저장소(`data_store_identifier`, macOS 14+)를 쓴다
- 새 탭 화면(20-project-tabs.md 「새 탭 화면」): 최근 프로젝트, 원격 호스트, 새 프로젝트

## 4. RPC 설계

- JSON-RPC 2.0, 메서드명 `<module>.<action>` (예: `git.log`, `db.query.execute`)
- Host Router 는 연결 단위로 라우팅한다. 클라이언트는 `projectId`(또는 프로젝트가 없는 창은 `hostId`)로 Host 연결을 열고, 그 연결의 요청 · 스트림 · 구독 id 는 그 Host 세션 안에서만 유효하다. 기능 메서드의 params 에는 여전히 `projectId` 를 넣어 Host 안에서 `ProjectContext` 를 고른다. 여러 Host 의 프로젝트를 한 세션에서 다루는 클라이언트(MCP 서버)는 Host 별 연결을 하나씩 두고 요청마다 `projectId` 로 연결을 고른다(원격 Host 가 생기는 M7 부터 — 그때까지 MCP 세션은 로컬 Host 하나에 붙는다). 프로젝트를 다른 Host 로 다시 묶으면 그 프로젝트의 기존 연결은 닫고 새로 연다. 프로젝트 탭도 여러 Host 를 다루는 클라이언트다 — 체크아웃이 여러 머신에 있으면 머신마다 그 머신의 프로젝트로 연 연결을 두고, 탭 · 툴 윈도우가 자기 체크아웃의 연결을 쓴다(08-remote-mobile.md 「프로젝트와 체크아웃 (D57)」). 원격 Host 의 프로젝트는 (Host, 그 Host 의 프로젝트 id)로 고른다(`Target::Member { host, project }`) — 프로젝트 id 는 머신마다 따로 만들어 머신 사이에 유일하지 않다. 그래서 라우터의 표는 (Host, 프로젝트 id)를 키로 두고, `projectId` 만 댄 대상은 이 머신의 Host 의 프로젝트로만 읽는다(18-m7-plan M7-03 ⑥).
- 대용량 응답(로그, 쿼리 결과, git log)은 **스트림**: `streamId`를 반환하고 `stream.chunk` 알림으로 전달, 백프레셔는 credit 방식
- 터미널(`terminal.create`, `crates/pw-run`)은 스트림 하나가 터미널 하나다. 셸의 작업 디렉터리는 `cwd`(프로젝트 루트나 그 연결 워크트리 안), 없으면 `worktree`(창의 활성 워크트리 꼭대기, `fs.*` · `openWith.run` 의 `worktree` 와 같다) 안의 프로젝트 루트, 둘 다 없으면 주 루트다 — 창은 워크트리의 꼭대기만 알고 그 안의 프로젝트 루트(모노레포의 하위 폴더일 수 있다)는 Host 가 `pw_core::registry::path::worktree_root` 로 정한다. 그 프로젝트의 연결 워크트리가 아닌 `worktree`(위조한 `.git` 파일 포함)는 `cwd` 가 있어도 invalid params 다. 항목은 `started { terminalId, pid, shell, cwd }` → `output { data }`(PTY 바이트의 base64 — 청크 경계가 UTF-8 문자 가운데일 수 있다) … → `exited { code }`(마지막 항목, 출력을 다 보낸 뒤. 신호로 끝났으면 `code` 가 `null`) 순서다. 입력 · 크기 · 닫기는 `terminalId` 로 `terminal.input` · `terminal.resize` · `terminal.close` 를 부른다. `terminal.cwd` 는 셸 프로세스의 지금 폴더(macOS `proc_pidinfo` · Linux `/proc/<pid>/cwd`, Windows 는 `null`), `terminal.home` 은 그 머신의 홈이다 — 출력의 상대 경로와 `~` 를 푸는 데 쓴다. `terminalId` 는 **그 터미널을 연 세션(연결) 안에서만** 유효하다 — 다른 창 · 다른 연결이 같은 번호를 보내면 없는 터미널이다(입력 · 크기는 invalid params, 닫기는 아무것도 하지 않는다. Host 는 세션마다 다른 `pw_rpc::SessionId` 로 가른다). **스트림이 끝나면(셸 종료 · `terminal.close` · `stream.cancel` · 연결이 닫혀 세션이 스트림을 버림) 셸의 세션에 든 프로세스를 모두 끝낸다**(SIGHUP, 300 ms 안에 안 끝난 것은 SIGKILL — 대화형 셸은 작업마다 프로세스 그룹을 따로 만들므로 세션 id 로 찾는다). Windows 는 셸만 죽이고 ConPTY 를 닫는다 — 콘솔에 붙은 프로세스는 함께 끝나고, 그 터미널에서 띄운 GUI 앱(`code .`, `start notepad`)은 남는다. 실행(`run.*`)과 달리 터미널의 셸은 작업 객체(job object)에 넣지 않는다 — Windows 의 작업 객체는 자식이 벗어날 수 없어, 넣으면 터미널을 닫을 때 그 앱까지 끝난다(v1-tail 리뷰 F1, `pw_run::pty::Kind`). 스트림 없이 사는 터미널이 없으므로 종료를 알리는 버스 이벤트는 따로 없다. credit 1 은 청크 하나이고 터미널 청크는 16 KiB 이하다. 소비자가 읽지 않을 때 터미널 하나가 쌓는 출력 — Host 버퍼(512 KiB)와 credit 을 받아 이미 내보낸 청크(window × 16 KiB, TS 클라이언트 기본 window 32 면 512 KiB) — 은 기본 window 에서 1 MiB 를 넘지 않는다. Host 버퍼가 차면 PTY 를 읽지 않아 셸이 쓰기에서 멈춘다. window 를 더 크게 주는 클라이언트는 그만큼(청크 수 × 16 KiB) 더 받기로 한 것이다 원격 Host(Relay)의 터미널은 실행처럼 Host 의 것이다 — `terminalId` 는 Host 안에서 유일하고, 연결이 닫히면 떼어진 터미널로 남아 `terminal.attach { terminalId, since }` 로 다시 붙는다(머신당 16개 — 넘으면 가장 오래 떼어진 것부터 끝낸다, `terminal.detach` 는 넘기 전에 conflict 로 묻는다 — `data.wouldEnd` 는 끝날 이 프로젝트의 번호, `data.otherProjects` 는 끝날 다른 프로젝트 터미널의 수(번호는 주지 않는다, M7-14)). 출력은 붙은 스트림과 상관없이 링 버퍼(512 KiB)로 읽고 `output` 에 `offset` 이 실리며, 버려진 앞은 `attached` 의 `dropped`(잃은 바이트)로 알린다. 그 터미널의 붙기 · 목록(`terminal.list`) · 입력 · 크기 · 닫기 · 떼기는 그 프로젝트의 창(`Project` 범위) · owner 만 받고 다른 프로젝트의 번호는 없는 터미널이다. 사람이 탭을 닫으면 끝내고 [두고 닫기] 면 떼어 둔다. 미신뢰 프로젝트의 원격 터미널은 연결 수명이다(떼기 · 붙기는 permission denied `untrusted`, 연결이 닫히면 끝남 — 띄우기 · 입력 · 크기 · 닫기는 로컬과 같다), 신뢰를 거두면 그 프로젝트의 원격 터미널은 붙은 것 · 떼어진 것 모두 끝난다. 로컬 Host 는 지금 그대로(18-m7-plan M7-09 · 메인 판정 M7-P8 — `pw_run::hosted`)
- 실행(`run.*`, 17-m6-plan M6-02 — `crates/pw-run` 의 `runs`)은 터미널과 달리 Host 의 것이다 — `runId` 는 Host 안에서 유일한 글이고(연결마다의 번호가 아니다), 연결이 닫혀도 실행은 돈다. 그 프로젝트 탭은 `run.attach { runId, since }` 로 그 출력을 오프셋부터 본다 — 항목은 `attached { run, from, dropped }`(`since` 앞이 버퍼에서 버려졌으면 `from` 이 크고 그 차이가 `dropped`) → `output { offset, data }`(PTY 바이트의 base64) … → `exited { exit }`(끝났으면, 출력을 다 보낸 뒤)이고, 스트림을 끊었다 받은 끝 오프셋을 `since` 로 다시 붙으면 잃은 출력이 없다(M7 의 다시 붙기가 이 꼴을 쓴다). 출력은 실행마다 링 버퍼다 — 실행 중 8 MiB, 끝나면 마지막 1 MiB 로 줄여 프로젝트마다 최근 20개, 모든 실행을 합쳐 64 MiB(넘으면 가장 오래 끝난 실행부터 목록에서 뺀다 — 17-m6-plan 메인 판정 M6-P3). 끝난 실행의 마지막 1 MiB 는 비밀을 가려 디스크에도 7일 두고, 실행 기록은 90일 둔다 — `run.history.*`(06-roadmap.md D92, 22-run-history-plan.md). 상한과 합은 줄 색인까지 센다(한 줄에 8 바이트 — 빈 줄만 쓰는 프로그램도 상한 안이다). 실행 중인 실행은 빼지 않으므로 실행 중인 것만으로는 64 MiB 를 넘을 수 있다(각자 8 MiB). 띄우기(`run.start { projectId, worktree?, configId, profile? }` — `exec_grant`) · 입력 · 크기 · 중지 · 다시 실행은 그 프로젝트 탭만이고, `runId` 를 받는 RPC 는 모두 그 실행의 프로젝트로 판정한다 — 다른 프로젝트 탭이 보낸 `runId` 는 없는 실행과 같은 `NOT_FOUND` 다(있다는 것을 알리지 않는다). 프로젝트 탭이 아닌 연결(Host · 에이전트 범위)은 띄우기 · 입력 · 크기 · 중지가 `runId` 와 상관없이 `PERMISSION_DENIED`, 보기(`run.attach`)는 없는 실행이고, 파일 창은 디스패처가 먼저 거절한다. 미신뢰 프로젝트는 띄우지 않는다(`PERMISSION_DENIED`, `data.reason = "untrusted"`). 중지는 실행의 세션 전체와 그 자손(부모 pid 를 따라 — `setsid` 로 세션을 떠난 자식 포함, 한 번 찾은 것은 부모가 먼저 죽어도 계속 본다)에 SIGTERM, 5초 안에 끝나지 않은 것은 SIGKILL 이고(compose 는 SIGINT 를 먼저, 10초), 리더가 스스로 끝나도 세션에 남은 프로세스를 같은 방법으로 끝낸 뒤 `exited` 를 낸다. 실행이 도는 동안 포트 폴링(아래, M6-08)이 본 후손도 함께 끝낸다 — 세션을 떠나 부모가 먼저 끝나 init 으로 넘어간 것까지(지금의 시작 시각이 폴링이 기록한 것과 같을 때만, 시작 시각을 못 읽은 것은 넣지 않는다). 닿지 않는 것은 두 폴링(2초) 사이에 태어나 부모를 떠나고 그 부모도 끝난 프로세스다 — 두 번 fork 한 데몬 등. 한 번 찾은 pid 는 시작 시각이 같을 때만 다시 신호를 받는다(그 번호가 남의 프로세스로 다시 나가도 닿지 않는다) — 실행의 프로세스 트리는 세션과 그때의 자손이다(macOS 에는 cgroup 이 없다). 터미널은 세션만 끝낸다(사람이 띄운 데몬은 남는다). 다시 실행은 앞 실행의 프로세스 트리가 끝난 것을 본 뒤 새 `runId` 로 띄운다(`restartOf`). 창에서 띄우면(`run.start` · `run.restart`) 띄운 값(argv · 작업 폴더 · `.env` 를 포함한 env · 정의 본문)이 「사람이 본 구성」 으로 기록된다(`pw_run::seen::hash` → `Registry::record_run_seen` — 기록하지 못해도 실행은 막지 않는다, M6-11). 그 해시가 이미 「사람이 본 구성」 이 아니면 창의 길은 띄우지 않고 `7001`(첫 실행 확인 — `data` 는 `RunConfirmRequired { hash, shown }`)로 답하고, 사람이 확인한 `hash` 를 `run.start { confirmed }` · `run.restart { runId, confirmed }` 로 실어 다시 부르면 띄운다(17-m6-plan M6-07 ⑥ — `pw_run::runs::confirm`, 다시 실행은 앞 실행을 멈추기 전에 본다). 구성 편집 화면은 `run.config.preview`(저장할 글 — 「TOML 보기」) · `run.config.save`(편집 화면이 보인 구성 파일이 해시의 전부이면 「사람이 본 구성」 — `SeenPlace::Save`) · `run.config.delete` 를 쓰고, git 이 추적하거나 받아 온 `run/*.local.toml` 은 목록에서 공유 레이어로 보이고 지우기를 거절한다(conflict `trackedLocalFile`, M6-07 ⑤). env 는 런타임 환경 위에 `env_file` → `env` → 프로필 차례로 얹는다(`pw_run::env`, M6-03). `shell` 종류는 로그인 셸(`$SHELL -l -c`)이라 그 시작 파일이 PATH 를 다시 세운다 — macOS `/etc/profile` 의 `path_helper` 는 `/etc/paths` 의 폴더를 앞에 두고, Debian 의 `/etc/profile` 은 PATH 를 통째로 바꾼다(둘 다 실측). 그래서 명령 앞에 「실행의 PATH(런타임 환경 + `.env`)를 다시 맨 앞에, 시작 파일이 더한 것은 그 뒤에」 를 붙인다 — 값은 env 이름 `PITWALL_RUN_PATH` 로 넘기고 명령 전에 지운다. 사람이 `.env` · `mise.toml` 로 고른 도구가 이긴다(시험 `a_login_shell_keeps_the_run_path_first`). 셸을 거치지 않는 종류는 그 순서 그대로다. 감싼 셸은 프로그램의 env 로 돌므로 `SHELLOPTS` · `PS4` 같은 셸 변수는 셸 안에서 코드를 돌릴 수 있다 — 그 env 를 정한 쪽은 `NODE_OPTIONS` 로도 같은 일을 하므로 새 권한은 아니다. 시작 · 끝은 프로젝트 범위 이벤트 `run.started` · `run.exited` 다. 실행의 프로세스 트리가 듣는 TCP 포트는 `RunInfo.ports`(포트 · 주소 · 「모든 주소」 — `0.0.0.0` · `::` 에 들으면 다른 기기에서 닿는다)이고 바뀌면 `run.ports` 를 낸다(17-m6-plan M6-08). Host 의 실행 관리자 하나에 스레드 하나가 끝나지 않은 실행이 있는 동안만 2초마다 읽는다 — 프로세스 목록은 한 번 훑어 모든 실행의 트리를 가르고 소켓은 트리의 pid 만 본다. 방법은 플랫폼 API 다(메인 판정 M6-P12 — macOS libproc 의 fd · 소켓 정보, Linux `/proc/<pid>/fd` 의 소켓 inode 와 `/proc/net/tcp{,6}`, Windows `GetExtendedTcpTable` 의 소유 pid · Toolhelp 의 부모 pid). 트리는 세션 · 그 자손(`setsid` 한 것 포함)과 앞선 폴링에서 찾은 것(부모가 먼저 끝나 init 으로 넘어가도)이고, 찾은 것은 (pid, 시작 시각)으로 기억해 그 번호가 남에게 다시 나가면 닿지 않는다. 다른 사용자의 프로세스는 macOS · Linux 에서 fd 를 읽지 못해 빠진다. 끝난 실행의 포트는 빈 목록이다. 잰 비용(debug 빌드, 실행 20개 · 실행마다 후손 15개): macOS 프로세스 1341개에서 한 번 읽기 중앙값 6.5 ms, Linux 컨테이너 324개에서 11.6 ms. 끝내기는 프로젝트 탭이 닫힐 때(창이 사라져 함께 닫힐 때 포함)와 앱이 끝날 때(`pw_run::shutdown` 이 터미널과 함께 끝낸다)다. 실행이 남은 채 프로젝트 탭을 닫으려 하면(탭의 ✕ · ⌘W · 창 닫기 · 앱 종료) 그 탭이 먼저 `run.list` 로 도는 실행을 다시 세어 「실행 중 N개 — 끝내고 닫기 / 취소」 를 묻는다(처음 포커스 [취소], 실행마다 사람 · 에이전트(클라이언트 이름) 중 누가 띄웠는지 — M6-06, `apps/desktop/src/run/run-close.tsx`). 「끝내고 닫기」 는 닫기를 막지 않을 뿐이고 끝내기는 탭이 사라질 때 Host 가 한다. Host 에 닿지 못하면 창의 탭이 아는 실행으로 센다. 탭을 다시 불러오기와 웹뷰 프로세스의 죽음은 탭을 없애지 않으므로 실행이 그대로다(죽은 탭은 웹뷰가 묻지 못해 닫을 때 Rust 가 네이티브 대화상자로 묻는다 — 20-project-tabs.md 「탭 줄」 의 「닫기 확인」)
- 디버그 세션(`debug.*`, 17-m6-plan M6-17 — `crates/pw-debug`)은 실행 하나다(메인 판정 M6-P15 — 종류 `debug`, 같은 `runId` · 콘솔 · `run.attach` · `run.stop`). `debug.start` 는 `pw_dap::debug_grant`(그 프로젝트 탭 + 신뢰)를 지난 뒤 실행과 같은 판정으로 구성을 읽고(작업 폴더는 루트 안, `.env` · 프로필은 M6-03) 어댑터를 띄운다 — 미신뢰 · 다른 프로젝트 탭 · 에이전트 범위는 어댑터를 띄우지 않고 거절이다. 어댑터의 `runInTerminal` 은 그 실행의 PTY 로 띄운다(런타임 환경 위에 어댑터의 env, 셸 없이 argv, 작업 폴더 두 번 확인 — 실행 관리자의 `PtyLauncher`). `mode = "attach"` 는 아무것도 띄우지 않고 붙기만 하고 끝낼 때 대상을 두고 끊는다. `runId` 를 받는 `debug.*` 는 `run.*` 와 같은 판정이다(다른 프로젝트의 것은 없는 실행, 프로젝트 탭이 아닌 연결은 조회가 없는 실행 · 제어와 `debug.evaluate`(exec)가 거절). 다시 실행(`run.restart`)은 하지 않는다. 프레임 소스가 루트 밖 일반 파일이거나 어댑터가 쥔 것(`sourceReference`)이면 `debug.stack` 이 그 프레임에 읽기 토큰을 달고 창은 `debug.source { runId, token }` 으로만 읽는다(17-m6-plan M6-18 — 결정 M4-D13 과 같은 규칙: 어댑터가 프레임으로 보고한 자리에만, 128비트 토큰이 그 연결 · 실행 · 자리에 묶임, 일반 파일만 · 5 MiB · 토큰을 만들 때 푼 실제 경로를 한 번 열어 그 핸들로 판정(unix 는 `O_NOFOLLOW | O_NONBLOCK`, 장치 · inode 가 같을 때만)하고 그 핸들에서 상한까지만 읽음, 쓰기 없음. `sourceReference > 0` 이면 경로가 있어도 어댑터의 `source` 로(DAP 규약). 결과의 경로는 실제 경로이고 보고한 경로가 다르면 `reported` 로 따로. 그 프로젝트의 창 연결만 부르고 에이전트 · Host 범위는 거절, 실행이 끝나거나 연결이 닫히면 토큰이 죽는다)
- 이벤트 구독: `events.subscribe({ projectId, topics })`. `projectId` 를 빼면 Host 범위(프로젝트에 속하지 않는 이벤트 — 전역 설정 변경 등)를 받는다. 프로젝트 없는 창은 이것으로 구독한다. 이벤트 하나를 보내지 못하고 버리면(원격 링크의 틀 상한 64 MiB 를 넘는 이벤트 — 19-v1-plan V1-17) 그 구독에 `events.dropped`(`{ subscriptionId, topic, reason, bytes, limit }`)가 온다 — 받는 쪽은 그 토픽의 상태를 다시 읽는다(`RpcClient.subscribe` 의 셋째 인자. 웹뷰: 쿼리 무효화 규칙은 그 토픽의 키를 무효화하고, 파일 감시는 열린 문서 · 파일 트리를, git · 실행 · 작업 · 디버그 · DB 탐색기 · LSP 상태는 목록을 다시 읽는다. 다시 읽을 것이 없는 Host 알림 · 실행 사슬 소식은 「하나가 너무 커서 빠졌다」 를 알리고, 셋째 인자 없는 구독은 rpc-client 가 경고를 남긴다). 실행 출력(`run.attach` 스트림)의 조각이 넘으면 「출력 일부가 너무 커서 빠졌다」 한 줄을 적고 받은 끝부터 한 번 다시 붙는다
- **연결 범위**: 호출자(`pw_rpc::Caller`)는 role 과 함께 그 연결이 닿는 범위(`ConnectionScope`)를 싣는다 — `Host`(Host 를 직접 고름), `Project(id)`(프로젝트로 고른 연결 — Host Router 가 `Target` 에서 채운다. 디스패처가 막는 것은 없어 role 이 허용하는 전부에 닿고(Host 범위와 같다), 핸들러가 `Ctx::scope` 로 본다 — 지금 보는 것은 `project.state.set`, git 쓰기 전부(쓰기 실행기의 진입점, 13-m2-plan.md M2-06), `git.prompts` · `git.prompt.answer`, 파일 쓰기(아래)로, 그 프로젝트로 연 연결만 쓴다), `File`(아래), `Agent`(MCP 세션 — 아래 「MCP 세션의 연결 범위」). 데스크톱 앱의 프로젝트 탭은 자기 프로젝트로 연결하고(`{projectId}`), 새 탭 화면 · 설정 창과 창의 UI 로그는 Host 로 연결한다. 프로젝트로 연결하는 것은 그 묶음의 탭(label `project-<묶음 id>` — 로컬 멤버 하나뿐이면 묶음 id 가 그 프로젝트 id, 레지스트리를 확인하고 Rust 가 만든다)뿐이다 — 그 탭 묶음의 멤버가 아닌 대상(다른 프로젝트 · 다른 머신의 같은 id)은 거절한다(`apps/desktop/src-tauri/src/ipc.rs` `caller_for` · `window_admits`). 원격 멤버로 연 연결(`{member: {host, project}}`)은 그 머신 프로젝트의 `Project` 범위다(18-m7-plan M7-10 · M7-11). 묶음 창이 자기 id 로 연 창 연결은 그 묶음의 로컬 멤버 범위이고, 로컬 멤버가 없는 묶음(원격만)이면 이 머신 Host 에 **그 묶음 id 범위**로 열린다(묶음 id 는 레지스트리의 프로젝트가 아니다 — 18-m7-plan M7-11b, `ipc.rs` `window_target`). 그 연결은 읽기 등급과 닫힌 표의 쓰기 — 그 창의 상태(`project.state.set`) · 체크아웃 추가(`bundle.addMember`) · 작업 취소 · UI 로그 — 만 Host 에 넘기고 나머지(도구 설치 · 터미널 · 파일 쓰기 등)는 `PERMISSION_DENIED` 로 답한다(`ipc.rs` `BUNDLE_WINDOW_WRITES` — `Project(_)` 만 보는 관문이 묶음 id 를 프로젝트로 받지 않게). 로컬 프로젝트는 탭을 띄울 때(`launch.rs` 의 `prepare_bundle`), 원격 멤버는 창이 그 멤버로 처음 연결할 때, 원격만인 묶음 id 는 그 창이 처음 연결할 때 Host Router 에 묶는다.
- **파일 쓰기의 연결 범위**(2026-10-27, M2-07 재리뷰 — 메인 결정): 프로젝트의 파일을 바꾸는 것 — `fs.write` · `fs.create` · `fs.rename` · `fs.copy` · `fs.trash` 와 Finder 드롭 들여오기(데스크톱 `import_drop`) — 은 경로 판정(결정 M1-D8) 전에 연결이 정한 범위로 판정한다(요청의 `projectId` 가 아니다). `Project(id)` 연결은 그 프로젝트 안만이고, 그 안의 범위는 요청의 `reach` 가 밝힌다(2026-12-04, 19-v1-plan V1-38). `reach: "project"` — 사람이 고른 파일 작업(탐색기의 만들기 · 이름 바꾸기 · 복사 · 지우기, 사람이 연 문서의 저장, 드롭 들여오기) — 는 프로젝트의 등록 루트 전체와 밝힌 워크트리(읽기 범위와 같다)에 쓴다. 밝히지 않으면(`checkout` — 언어 서버의 여러 파일 편집 길, 언어 서버가 고친 열린 문서의 저장 포함 — 사람의 ⌘S · 모두 저장만 `project`) 요청이 밝힌 체크아웃 안만이다: `worktree` 를 밝히면 그 워크트리 안의 프로젝트 루트만(메인 체크아웃은 밖), 밝히지 않으면 등록 루트에서 그 아래의 같은 저장소 연결 워크트리(`.worktrees/x`)를 뺀 범위. 판정은 실제 경로로 하므로 다른 체크아웃을 가리키는 링크 폴더 아래도 밖이고, 이름 바꾸기는 원본 · 대상 둘 다, 복사의 원본은 읽기 범위면 된다(밖이면 invalid params). 체크아웃 범위는 또 같은 저장소의 연결 워크트리를 안에 품은 폴더(`<메인>/.worktrees`)를 옮기거나 지우지 않고(그 안의 체크아웃이 함께 간다 — 꼭대기 목록은 프로젝트 루트를 담은 저장소 전부의 `.git/worktrees/*/gitdir` 에서 얻는다 — 중첩 저장소 프로젝트 안의 바깥 저장소 워크트리도), 저장소 관리 폴더 아래 — 경로 마디 `.git`(대소문자 무시, Windows 의 끝 `.` · 공백과 짧은 이름 `GIT~1` 포함)이 든 곳: 메인의 `.git/` 와 그 `modules/`, 워크트리 · 서브모듈의 `.git` 파일, 새로 만드는 `.git` — 를 만들거나 고치거나 지우지 않는다(V1-38 리뷰 — 훅 · `config` 와 관리 폴더를 바꾸는 `.git` 파일이 코드 실행까지 가는 길이다). 서브모듈의 작업 파일, 연결 워크트리와 같은 이름 자리의 일반 폴더, 다른 저장소의 연결 워크트리는 그 체크아웃 안이다. 막으려는 것은 털린 언어 서버가 고른 편집이지 사람이 고른 파일 작업이 아니다. `reach` 는 요청이 밝히는 값이라, 연결 자체(웹뷰 · 원격 피어)를 믿지 못하는 경우는 이 판정이 좁히지 않는다. 편집 길은 쓰기 전에 웹뷰에서도 같은 범위로 편집 전체를 본다(이 머신 · 다른 머신 문서 모두 — 하나라도 밖이면, 옮기거나 지우는 폴더 안에 다른 체크아웃이 있어도 아무것도 쓰지 않는다. 실제 경로의 `.git` 마디는 적용기가 거절한다), `File(path)` 연결은 그 파일(과 원자 쓰기의 임시 파일)만, Host 연결(새 탭 화면 · 설정 창, 창의 UI 로그)은 프로젝트 파일을 쓰지 못한다. 범위가 맞지 않으면 `PERMISSION_DENIED` 이고 아무것도 바꾸지 않는다(파일 범위 연결이 그 파일 밖 경로를 대면 M1-24 대로 루트 밖 — invalid params). 판정은 한 곳이다 — `pw_fs::Fs::write_roots` 가 git 쓰기와 같은 함수(`pw_core::registry::state::scope_may_write`)로 보고, 쓸 경로를 고르는 판정(`pw_fs::scope::WriteRoots`)은 그것을 지난 값에만 있어 새 쓰기 메서드가 범위를 보지 않고는 쓸 경로를 얻지 못한다. Tauri 명령인 드롭 들여오기는 창 label 로 범위를 정한다(`project-<id>` 는 그 프로젝트, 나머지 창은 Host). `.git/config` 를 덮으면 훅 · `core.fsmonitor` · credential helper 로 코드 실행까지 가므로, git 쓰기를 그 프로젝트의 창으로 묶은 판정이 이 길로 새지 않게 한 것이다. 읽기(`fs.list` · `fs.stat` · `fs.read` · 검색)는 막지 않는다
- **실행의 연결 범위**(2026-10-27, M2-07 재리뷰 — 메인 결정): 프로젝트 안에서 프로세스를 띄우는 Exec 등급 RPC 도 파일 쓰기와 같은 자리에서 연결이 정한 범위로 판정한다. 지금은 `terminal.create` · `openWith.run` · `run.start` · `run.restart` 이고(`terminal.input` · `resize` · `close` 는 그 터미널을 연 연결만 부를 수 있어 따라 막히고, `run.input` · `run.resize` · `run.stop` 은 프로젝트 탭만 받으며 그 실행의 프로젝트로 판정한다), 작업 · mise 실행 RPC(M6)도 여기에 든다. `Project(id)` 연결은 그 프로젝트(활성 워크트리 포함) 안의 작업 디렉터리로만 띄우고, `File` 연결과 다른 프로젝트로 연 연결은 띄우지 못한다. Host 연결도 띄우지 못하되 예외가 하나다 — 새 탭 화면의 「다음에서 열기」 처럼 등록된 외부 도구(확장 + 전역 설정의 목록, 또는 프로젝트 · 전역 설정의 기본 도구 — 프로젝트 설정은 목록 안에서 고르기만 한다)로 레지스트리의 프로젝트 루트 그대로를 여는 것. `worktree` · `file` · `line` · `column` 을 넘기거나 목록에 없는 도구를 고르면 거절이다(웹뷰는 도구 id 만 고르고 명령은 설정이 정한다). 등록은 Host 연결이 할 수 있으므로(`project.create`) 이 예외는 웹뷰가 경로 · 인자를 넣는 것만 막는다. 결과는 아무 폴더를 사용자 도구의 고정 argv 로 여는 것까지다. 거절은 `PERMISSION_DENIED` 이고 아무것도 띄우지 않는다. MCP 세션(에이전트 범위)은 `exec_grant` 로 아무것도 띄우지 못한다 — 실행 툴만 승인을 지난 계획의 실행 내용(`RunSpec`)으로 `agent_run_grant` 를 받아 실행 관리자에 그 `RunSpec` 을 띄우게 하고(구성 · `.env` 를 다시 읽지 않는다), 셸 · 외부 도구 · 임의 argv 는 띄우지 못한다(17-m6-plan M6-10 · 결정 M6-P10 — 허가의 틀과 실행 관리자의 에이전트 갈래 `pw_run::runs::Runs::start_agent` 는 지금 구현, 그것을 부르는 실행 툴 `run_start` · `run_restart`(M6-14 — `pw_run::runs::exec_tool`)도 지금 구현). 허가의 작업 폴더는 판정 때 정규화한 경로라, 에이전트 갈래는 띄우는 자리에서 두 번 다시 본다 — 띄우기 바로 앞(런타임 환경을 기다린 뒤)에 폴더를 열어 그 실제 경로가 허가의 경로인지 보고 그 핸들을 확인이 끝날 때까지 쥐며(그동안 inode 번호가 새 폴더에 다시 나가지 않는다 — ext4 는 곧바로 다시 준다), 띄운 뒤 프로그램이 돌기 전에 그 프로세스의 실제 작업 폴더의 (장치, inode)가 쥔 핸들의 것과 같은지 본다. 프로그램은 감싼 셸(`/bin/sh -c 'command read -r _ < "$1" && shift && exec "$@"'`)이 0700 임시 폴더의 FIFO 에서 한 줄을 받아야 `exec` 된다 — 확인이 맞을 때만 Host 가 그 줄을 쓰고, 아니면 쓰지 않고 닫아 끝낸다(PTY 에는 아무것도 쓰지 않아 출력 · 터미널 설정이 그대로다). 띄우는 동안 중지가 오면 풀지 않고 끝낸다. 그 사이 한 구성 요소가 심링크로 바뀌었거나 폴더가 사라졌으면(portable-pty 는 작업 폴더가 없으면 조용히 `$HOME` 에서 띄운다) 프로그램은 한 줄도 돌지 않고 실패한다(`PERMISSION_DENIED`, `data.reason = "cwd_changed"` — M6-02, 창의 `run.start` 도 같다). 판정은 한 곳이다 — `pw_core::registry::exec::exec_grant` 가 쓰기와 같은 함수(`scope_may_write`)로 보고, 띄우는 함수(`pw_run` 터미널의 시작, `pw_open_with` 의 실행)는 그것만 만드는 `ExecGrant` 를 받아야 하며 띄울 프로젝트도 그 값이 정한다. 그래서 새 실행 길이 판정을 건너뛰면 컴파일되지 않는다. Read 등급인데 프로세스를 띄우는 `runtime.get`(신뢰한 프로젝트에서 mise · 로그인 셸)과 git 읽기 CLI(신뢰한 프로젝트만), `runtime.reload` · `cli.status`(고정 로그인 셸), `git.executable`(설정 창 「Git」 — 로그인 셸 PATH 의 git 을 고정 argv `git --version` 으로, 작업 디렉터리는 어느 프로젝트 안도 아닌 곳, 요청에 인자 · 경로를 넣는 자리가 없다 — 13-m2-plan.md M2-20)와, Host 예외 경로가 부르는 런타임 환경(신뢰 프로젝트면 mise — 그 PATH 로 도구를 찾는다)은 이번에 막지 않는다(이월) — 신뢰한 프로젝트의 고정 명령뿐이고, 그 명령이 읽는 설정(`mise.toml` · `.git/config`)을 써 넣는 길은 위 파일 쓰기 · git 쓰기 범위로 막혔다
- **파일 범위 연결**(단일 파일 창, 12-m1-plan M1-24): 파일 하나(`Caller::file`, 정규화한 실제 경로)를 범위로 실은 연결은 그 파일에만 닿는다. 파일은 transport 가 정한다 — 데스크톱 앱은 창을 만들 때 label(`file-*`)에 적어 둔 것을 쓰고(`apps/desktop/src-tauri/src/ipc.rs` `caller_for`, 웹뷰가 보낸 값이 아니다), 그 창은 Host 로만 연결한다(`projectId` 대상 거절). 디스패처는 선언에 `file_scope: true` 를 단 메서드만 받고 나머지는 `PERMISSION_DENIED`(`data.scope = "file"`)다 — 새 메서드는 말없이 열리지 않는다. 지금 연 것은 경로 없는 앱 정보 · 문자열(`host.ping` · `host.info` · `i18n.*` · `keymap.get` · `keymap.list` · `theme.get` · `theme.list` · `log.write` · `lang.list` · `syntax.*`), `config.get` · `lang.detect`(프로젝트를 대면 거절), 그리고 `fs.stat` · `fs.read` · `fs.readBytes`(hex 페이지) · `fs.write` · `fs.watch` 다. `fs.*` 는 요청의 프로젝트 · 워크트리를 보지 않고 그 파일 하나를 루트로 판정한다(`pw_fs::scope::Roots::file` — 결정 M1-D8 의 규칙 그대로, 「루트 안」 만 「그 파일 자체」 로 좁힌 것). 같은 폴더의 다른 파일 · `..` · 다른 파일을 가리키는 링크 · 그 파일 아래 경로는 루트 밖이고, 쓰기는 그 파일 자체만이다(원자 쓰기의 임시 파일은 RPC 가 이름을 고르지 않는다). `fs.watch` 는 그 파일이 든 폴더를 비재귀로 보고 그 파일의 변경만 `fs.changed` 로 낸다(`pw_fs::watch::file`). 그 이벤트의 범위는 `file:<경로>`(`FileScope::event_scope`)이고 파일 범위 연결은 Host 범위와 이 범위만 구독할 수 있다. 파일 범위 연결은 MCP 로 열리지 않는다. 앱 명령도 창 종류별 기본 거절이다 — RPC 밖의 데스크톱 앱 명령(Tauri `invoke`)은 이 범위를 지나지 않으므로, 창 종류마다 그 창이 쓰는 명령만 열고 목록에 없는 명령은 어느 창에서도 거절한다(`apps/desktop/src-tauri/src/app_commands.rs`). 단일 파일 창은 새 탭 화면의 명령(`path_kind` · `open_file_window` · `take_pending_find_project`)을 부르지 못한다
- **MCP 세션의 연결 범위**(16-m5-plan.md 결정 M5-D27): MCP 세션(`pitwall mcp` · `pitwall tool`)은 Host 범위도 창 범위도 아닌 제 범위로 붙는다. 창 범위가 필요한 판정(파일 쓰기 · git 쓰기 · 실행 · DB — 위 `scope_may_write` 를 지나는 것 전부)은 MCP 세션을 거절하고, 툴 메서드([05-mcp.md](05-mcp.md) 「툴 레지스트리」)만 MCP 세션용 관문을 받는다 — 관문은 범위가 MCP 세션이고 그 프로젝트가 레지스트리에 있을 때만 값을 준다. 툴 하나에 `mcp` 를 잘못 달아도 창의 권한이 나가지 않게 하는 것이다. 범위는 `pw_rpc::ConnectionScope::Agent`(`Caller::agent`), 관문은 `pw_core::registry::agent::agent_grant` 다. 범위를 보지 않는 Host 급 RPC(프로젝트 등록 · 전역 설정 등)는 MCP 세션도 받는다 — 막는 것은 툴로 내놓지 않는다는 것(툴 목록 시험)이다. 신뢰 변경만은 핸들러가 MCP 세션을 거절한다(`project.setTrust` · `project.claimTrustPrompt`)
- **git RPC 의 경로**(`git.*`, 13-m2-plan M2-02 — 2026-10-26 메인 세션 결정): 저장소 작업 트리 기준 상대 경로, 구분자 `/`(git porcelain 과 같다, Windows 도 `/`). 작업 트리 꼭대기는 `""`. 응답은 기준이 되는 `workTree`(절대 경로)를 함께 준다. 입력 경로(`git.status` 의 `paths` 등)와 이벤트(`git.statusChanged` 의 `paths`)도 같은 꼴이다. `fs.*` 의 절대 경로와 다르다 — 화면은 `workTree` 와 이어 절대 경로를 만든다
- 타입 정의 단일 소스: Rust 구조체 → specta(TS) / schemars(JSON Schema, MCP)
- 프로젝트 전용 오류 코드는 `-32000..=-32099` 에서 고르고 `pw_rpc::code` 한 곳에 둔다(생성기가 TS 상수로 내보낸다): `PERMISSION_DENIED`(-32001, role) · `CANCELLED`(-32002) · `STORAGE_UNAVAILABLE`(-32003, §5-0) · `CONFLICT`(-32004, 기대한 디스크 상태와 달라 쓰지 않음 — `fs.write` 의 기대 `version`, `data` 에 지금 상태) · `NOT_FOUND`(-32005, 대상 파일 · 폴더가 없음)

## 5. 데이터 저장

### 5-0. 파일 위치 — XDG 규칙 (D27)

macOS · Linux 모두 **XDG Base Directory** 규칙을 따른다 (mise · gh · Zed 등 개발 도구 관례, `~/Library/Application Support` 대신). Windows는 표준 폴더에 대응시킨다.

| 이름 | 용도 | macOS / Linux 기본값 | Windows |
|---|---|---|---|
| `$CONFIG` | **사람이 편집하는 설정만** | `$XDG_CONFIG_HOME/pitwall` → `~/.config/pitwall` | `%APPDATA%\pitwall\config` |
| `$DATA` | 앱이 관리하는 영구 데이터 | `$XDG_DATA_HOME/pitwall` → `~/.local/share/pitwall` | `%LOCALAPPDATA%\pitwall\data` |
| `$STATE` | 로그 · 백업 · 감사 기록 | `$XDG_STATE_HOME/pitwall` → `~/.local/state/pitwall` | `%LOCALAPPDATA%\pitwall\state` |
| `$CACHE` | 지워도 되는 캐시 | `$XDG_CACHE_HOME/pitwall` → `~/.cache/pitwall` | `%LOCALAPPDATA%\pitwall\cache` |

- 환경 변수로 개별 덮어쓰기: `PITWALL_CONFIG_DIR`, `PITWALL_DATA_DIR`, `PITWALL_STATE_DIR`, `PITWALL_CACHE_DIR` (테스트 · 포터블 실행용)
  - 우선순위: `PITWALL_*_DIR`(그 폴더 자체) → `XDG_*_HOME`/`pitwall` → 홈 아래 XDG 기본값. 빈 값은 없는 것으로 본다
  - `PITWALL_*_DIR` 가 상대 경로면 시작 오류(실행 위치마다 다른 폴더가 되므로). 상대 경로인 `XDG_*_HOME` 은 XDG 명세대로 무시
  - Windows 는 `XDG_*` 를 보지 않는다. 구현: `pw_core::config::paths`
- **`$CONFIG` 규칙**: 텍스트(TOML)만, 비밀 · 기기 고유 상태 · 캐시 없음 → **chezmoi · yadm 등 dotfiles 도구로 그대로 동기화 가능**
- **기기 간 설정 동기화는 두 길이다: dotfiles(D27) 또는 앱 동기화(D89) — 둘을 함께 켜지 않는다**(같은 파일을 두 도구가 쓴다). 앱 동기화는 위 규칙 위에서 같은 파일을 사람이 준 git 저장소로 맞춘다 — 저장소 · 기준 커밋 · 검토 대기는 `$DATA/sync/`(§5 표), 무엇을 싣는지 · 병합 · 받을 때 검토는 19-v1-plan V1-28 · V1-29(구현 `crates/pw-sync`). 설정 창의 「동기화」 절(V1-30 — `settings/sync-section.tsx`)이 주소 · 켜기 · 끄기(저장소는 남긴다) · 지금 동기화 · 마지막 결과 · 검토 대기(받기 · 버리기 — 버린 값을 다른 기기가 또 바꿔 다시 물으면 「검토하는 동안 또 바뀜」 과 다른 표지 「다시 물음」 이다. 끈 동안에는 검토 대기 목록과 단추를 숨기고 남은 수만 보이며 대기 자료는 지우지 않는다 — 다른 저장소로 켜면 비운다)를 다룬다. 같은 키가 양쪽에서 다르게 바뀌면 아무것도 쓰지 않고 멈추고, 사람이 키마다 이 기기 · 다른 기기 · 마지막 동기화 때 값 가운데 하나를 고르면 `sync.run { resolutions }` 가 고른 키에만 그 값을 두고 나머지는 보통대로 맞춘다(본 값이 그 사이 바뀌었으면 다시 충돌). 이 기기와 저장소가 둘 다 설정을 담은 채 함께 동기화한 적이 없으면(첫 켜기 · 저장소를 바꾼 뒤) `firstSyncChoice` 로 멈추고 「이 기기 것으로 덮기 · 저장소 것 받기 · 합치기」 를 묻는다(`sync.run { first }` — 받기에서도 받을 때 검토는 그대로다). 한쪽이 비었으면 묻지 않는다
  - 설정 파일이 심링크면 따라가서 읽고, 마이그레이션은 링크가 아니라 **대상 파일**을 고친다(권한 유지). 대상이 없는 심링크는 건너뛰고 알림(`brokenLink`)으로 남긴다
- 기기 고유 값이 필요하면 `settings.local.toml`(같은 폴더, dotfiles에서 제외 권장 — 앱 동기화는 싣지 않는다)으로 분리
- 원격 Relay 는 `$CONFIG` · `$DATA` · `$STATE` · `$CACHE` 아래 `relay/` 를 뿌리로 쓴다 — `~/.config/pitwall/relay/relay.toml`, 바이너리 · 레지스트리 `~/.local/share/pitwall/relay/`. 같은 머신의 Desktop 과 아무것도 나누지 않는다(18-m7-plan M7-04 ⑦ — 구현 `pw_relay::paths::relay_paths`). 데몬 소켓은 `$STATE/relay/<채널>-<판>.sock`(채널 · 판마다 따로 — 18-m7-plan M7-07)이고, 그 경로가 `sun_path` 한도(103 바이트)를 넘으면 `$TMPDIR/pw-relay-<uid>/<해시 8자>-<채널>-<판>.sock`(구현 `pw_relay::socket::endpoint` — macOS 임시 폴더에서도 preview 판 이름이 한도 안에 들도록 짧게 둔다)
- 설정 화면의 "파일로 열기"는 `$CONFIG`의 실제 파일을 연다. "설정 폴더 열기" · "경로 복사" 액션 제공
- **설정 키 표**(19-v1-plan V1-20 — 구현 `pw_core::config::keys`): 키마다 타입 · 기본값 · 허용 범위(전역 · 프로젝트 · 둘 다) · 프로젝트에서 놓일 레이어(공유 · 개인) · 설명(ko · en) · 비밀 · 「에이전트가 쓸 수 있나」 · 동기화(D89 — 비밀 · 기기 고유 값은 「안 함」, 나머지는 「함」. 표의 줄 아래 맵 · 표에 없는 자리 · 실행 구성 · DB 연결 파일의 잎 가운데 이름이 비밀 꼴인 것(`pw_core::secret::is_secret_key`, 배열 안 표까지 어느 깊이든)도 동기화하지 않는다 — 보내지 않고, 받은 것은 들이지 않고 이 기기 값을 둔다(받은 배열 안 표는 같은 자리 원소의 비밀 아닌 잎이 같을 때만 그 원소에 이 기기 비밀을 옮기고(끝에 덧붙이면 앞 원소들은 남는다), 못 옮긴 수를 검토 항목 · 결과에 알린다 — 지움은 세지 않는다. V1-30 리뷰 B2 · 델타 리뷰))를 한 줄로 둔다. 기능 크레이트가 자기 키를 등록하고(`pw_core::setting_keys!` — 줄은 `SettingKey::new(키, 타입, ko, en)` 에서 시작해 기본과 다른 칸만 고치는 const 빌더라 칸을 더해도 등록된 줄을 고치지 않는다) 코어는 기능을 모른다 — 표는 바이너리에 링크된 크레이트의 키다. `[run]` 표에는 설정 키가 없다(실행 구성은 `.pitwall/run/*.toml` 파일이다). 읽기 `config.keys`(read, owner), 키 하나 쓰기 `config.set { scope: global | shared | personal, projectId?, key, value }`(write, owner — `value: null` 은 지운다)는 표에 없는 키 · 그 자리에 놓이지 않는 키 · 타입(범위 · 고르기 포함)이 틀린 값을 쓰지 않고 `INVALID_PARAMS`(`data` 는 `ConfigSetRefused`)이다. 쓰는 파일은 전역 `settings.toml`, 공유 `.pitwall/project.toml`(메인 체크아웃), 개인 `project.local.toml`(`ConfigSource::local_file` — 개인 전용 프로젝트는 `$CONFIG/projects/<slug>/project.toml`, 공유 자리가 없다)이고 `write_key` 로 그 키 하나만 고친 뒤 그 설정을 다시 읽는다. MCP 세션 · 단일 파일 창 · 다른 프로젝트의 창은 부르지 못한다. 전역 범위 · 사람만 정하는 키(에이전트가 쓰지 못하는 키 — 실행 파일을 정하는 키 · MCP 정책) · 다른 프로젝트 쓰기는 설정 창만 하고, 프로젝트 탭은 `Project` 범위 연결로 자기 프로젝트의 공유 · 개인 범위만 쓴다. **설정 창은 연결 범위가 아니라 transport 가 정한 그 창의 label 로 정한다**(웹뷰가 주장할 수 없는 값 — 데스크톱 `ipc.rs` `caller_for`) — 프로젝트 탭도 이 머신 Host 를 고르면 Host 범위 연결을 받으므로, Host 범위 연결은 설정 창 label 이 아니면 아무것도 쓰지 못한다(`tools.install` 의 `tool_grant` 와 같은 결). 글자 그대로 `"*"` 인 이름(`mcp.tools."*"`)은 `*` 줄의 이름으로 쓴다. Relay 의 Host 는 링크로 오는 쓰기를 표가 `remote_writable` 로 연 키만 받는다 — 지금은 없다(`editOnThatMachine`, 18-m7-plan M7-25 와 같은 결). `*` 마디는 같은 부모의 고정 키 이름을 집지 않는다(`lsp.lightbulb.enabled` 는 없는 키). 기능마다의 쓰기 RPC(`db.settings.set` · `mcp.settings.set` 등)는 그대로 자기 판정을 한다
- **설정 화면**(19-v1-plan V1-21 — `settings-window.tsx` · `key-table.tsx`): 「전역」 · 「프로젝트」 탭과 검색. 전역 탭은 기능별 절(언어 · Git · DB · 실행 · MCP · 도구 · Orca)을 위에 그대로 두고 그 절들이 맡지 않는 표의 키를 일반 편집기(키 · 설명 · 값을 정한 레이어 · 「기본값으로」)로 그린다. 프로젝트 탭은 프로젝트와 쓸 레이어(공유 `project.toml` · 개인 `project.local.toml`, 개인 전용 프로젝트는 개인만)를 고른다. 값 · 레이어는 **`config.values { projectId? }`**(read, owner — `settings_get` 과 같은 읽기, 프로젝트는 열려 있지 않아도 메인 체크아웃 기준)로 읽고 쓰기는 `config.set` 이 그 키 하나만 쓴다. `config.values` 의 문은 `config.set` 과 한 함수(`pw_core::config::set::caller_may` — 전역만 읽는 부름은 설정 창만, 프로젝트 읽기는 설정 창과 그 프로젝트의 창이고, 프로젝트 읽기의 응답은 병합 결과라 전역 레이어의 값(비밀 제외)과 전역 `settings.toml` 의 경로 · `targets` 의 `global` 이 함께 실린다)이고, MCP 세션(`settings_get` 을 쓴다) · 단일 파일 창은 거절, **Relay 는 링크로 오는 읽기를 모두 거절**한다(`editOnThatMachine` — 그 머신의 설정 경로 · 값을 Desktop 창에 보일 필요가 아직 없다). 비밀 값은 응답에 싣지 않는다(이름이 비밀인 키 · 값 안에 비밀 이름의 키가 든 값 · 표의 `secret` 키 — `value: null`, `redacted`). 응답의 `targets` 는 자리마다 `config.set` 이 쓸 파일(그 머신의 경로)이고, 화면의 「파일로 열기」 는 사람이 누를 때 그 경로만 연다. 저장소 안 자리(공유 · 저장소 프로젝트의 개인)는 쓰기 문과 같은 판정(`write::check_repository_local` — 파일이 링크이거나 `.pitwall` 이 프로젝트 밖으로 풀리면 거절)을 지나야 경로가 실리고, 아니면 `link: true` 에 경로 없이 화면은 「링크라 열지도 쓰지도 않는다」 를 보인다. 「파일로 열기」 는 경로가 아니라 자리(범위 · 프로젝트)를 데스크톱 명령 `open_settings_file`(설정 창만)에 보내고, 열 파일은 같은 자리 판정(`config::values::settings_file` — 링크면 거절)으로 Host 쪽에서 정한다 — 웹뷰가 경로를 바꿔 넣을 길이 없다. 사람이 고른 파일을 여는 `open_file_window`(새 탭 화면의 「파일만 열기」 등)는 이 판정을 하지 않는다. 화면은 키 이름 · 값의 양방향 · 제어 · 폭 없는 문자를 `\u{…}` 표지로 그리고, 아주 긴 값은 접어 보인다


| 범위 | 위치 (§5-0 XDG) | 형식 | 내용 |
|---|---|---|---|
| 전역 설정 | `$CONFIG/` | TOML | `settings.toml`(전역 설정 · 원격 호스트 · 외부 도구), `keymap.toml`, `themes/`, 개인 전용 프로젝트 설정 `projects/<slug>/` |
| 앱 데이터 | `$DATA/` | SQLite · 바이너리 | `state.db`(프로젝트 레지스트리 · 최근 목록 · 사람이 본 실행 구성 `run_seen` — v4, 구현 `pw_core::registry::run_seen`, 17-m6-plan M6-11. 내용 해시만 두고 그 프로젝트 탭의 연결만 쓴다. Desktop 의 묶음 `bundles` · `bundle_members` — v5, 구현 `pw_core::registry::bundle`, 18-m7-plan M7-10. 로컬 프로젝트 하나뿐인 묶음은 행이 없다), `projects/<id>/`(열린 탭 · 레이아웃 · 브레이크포인트(`breakpoints.json` — 프로젝트 루트 기준 상대 경로, 워크트리가 함께 쓴다, 17-m6-plan M6-17. 에이전트가 두거나 바꾼 것에는 `agent` 표지 — M6-20) · 쿼리 히스토리 — 창 상태는 `state.json`, `project.state.*`, 10-ui.md §5.2 「상태 복원」. 창 상태는 창이 보는 묶음의 것이다: 행 있는 묶음 id 로 부르면 그 묶음의 로컬 멤버 프로젝트의 파일이고(암묵 묶음이 행을 얻거나 잃어도 옮기지 않는다), 로컬 멤버가 없는 묶음은 `projects/<묶음 id>/state.json` 이다(나중에 로컬 멤버가 붙으면 이어 읽는다 — `pw_core::registry::Registry::project_state`, 18-m7-plan M7-11b). DB 연결의 확인 기록 — `env` 참조의 (변수, 대상) · 루트 밖 SQLite 경로 — 은 `db.json`, 14-m3-plan.md M3-02. SQL 콘솔의 글은 `consoles/<콘솔 id>.sql`, `project.console.*`, 14-m3-plan.md M3-15. 사람이 「태스크 읽기」 로 읽은 gradle · maven 태스크 이름은 `run-tasks.json` — 빌드 파일 · 런타임 원천 파일의 sha256 이 열쇠, `run.tasks.refresh`, 17-m6-plan M6-05), `extensions/`, `tools/`(LSP · DAP 설치본, §07 4.4), `relay/` — **Relay 가 사는 머신의** 것이다: Relay 바이너리(두 판까지) · 기기 키(`device.key`) · 페어링 표(`pairings.json`) · Relay 의 레지스트리(`state.db` — 18-m7-plan M7-04 ⑦). Desktop 의 `$DATA` 에는 두지 않는다. Desktop 이 올릴 바이너리는 `$CACHE/relay-dist/`, 묶음은 `state.db`(`bundles` · `bundle_members` — M7-10). `relay/` 는 어느 칸에서든 Relay 의 뿌리다 — Desktop 은 `relay/` 라는 이름을 쓰지 않는다. 기기 간 설정 동기화(D89 — 19-v1-plan V1-29)는 `sync/` 다: `repo/`(맨 저장소 — 받은 내용을 체크아웃하지 않는다), `state.json`(주소 · 켜기 · 기준 커밋 · 기기 이름 · 마지막 결과 — 기기의 것이라 `$CONFIG` 에 두지 않는다), `pending.json`(검토 대기 — 받은 바뀜 가운데 실행 · 접속 · 승인을 정해 사람이 받거나 버리기 전까지 쓰지 않은 키 · 파일, 0600), `hooks-empty/`(동기화 git 의 빈 훅 폴더) |
| 상태 · 로그 | `$STATE/` | 텍스트 · SQLite | `logs/`, `backup/`(설정 파일의 마이그레이션 원본), MCP 감사 로그 `mcp/audit.db`, 실행 기록 `runs/history.db` · 끝난 실행의 가린 로그 `runs/logs/`(22-run-history-plan.md), 실행 중 앱의 MCP 소켓 `run/`([05-mcp.md](05-mcp.md) 「로컬 소켓과 헤드리스」)와 git askpass 소켓 · 도우미 스크립트(같은 `run/`, 13-m2-plan.md M2-06) |
| 캐시 | `$CACHE/` | 다양 | registry 캐시, 원격 파일 캐시 — 지워도 재생성(심볼 인덱스는 첫 판에서 메모리만 — M4-15) |
| 프로젝트 공유 설정 | `<project>/.pitwall/project.toml`, `run/*.toml`, `db/*.toml` | TOML | 커밋 가능. 실행 구성, DB 연결(비밀 제외), 기본 외부 도구 고르기(명령은 정의하지 못한다 — 「`[open_with]`」) |
| 비밀 | OS 키체인 | | DB 비밀번호, SSH 패스프레이즈, 토큰. 설정 파일에는 `secret_ref`만 |

- **하이브리드 정책 (D9)**: `.pitwall/*.toml`은 커밋, 개인용 덮어쓰기는 `.pitwall/*.local.toml` — 프로젝트 생성 시 `.pitwall/.gitignore`에 `*.local.toml` 과 `.backup/` 자동 추가(15-m4-plan M4-17: `*.local.toml` 을 처음 만드는 쓰기(`LspServers::write_local` · `pw-db` 개인 연결)는 `.pitwall/.gitignore` 에 `*.local.toml` 이 없으면 더한다 — 프로젝트 생성 화면이 아직 없어 이것이 D9 의 유일한 구현 자리다(`pw_core::config::ConfigSource::prepare_local_write`). 저장소 안의 개인 파일은 링크를 따르지 않는다 — 그 파일이 심볼릭 링크이거나 쓸 폴더가 프로젝트(또는 그 워크트리) 밖으로 풀리면 쓰지 않고 어느 파일 · 왜를 알린다. 전역 설정 · 개인 전용 폴더는 링크 대상을 고친다(dotfiles)). **git 이 추적하거나 받아 온 `*.local.toml` 은 개인 덮어쓰기가 아니다** — 저장소가 강제로 커밋한 그 파일(인덱스에 있거나, checkout 이 중간에 실패해 인덱스에는 없지만 내용이 객체 DB 에 있는 것)은 공유 레이어로 읽고(넓히지 못한다), 판정을 못 하면 역시 공유 레이어다(`pw_core::config::tracked`, 05-mcp.md 「권한 모델」, 17-m6-plan m6-localpolicy). Pitwall 은 그런 파일에 개인 값을 쓰지 않는다
- 병합 순서: 내장 기본값 → `.pitwall/*.toml` → `.pitwall/*.local.toml`
  - 단위는 파일 id(`.pitwall/` 기준 경로에서 `.toml`/`.local.toml` 을 뗀 것: `project`, `db/local-pg`). 읽는 범위는 `.pitwall/*.toml` 과 `db/` 한 단계, 전역은 `$CONFIG/*.toml`(하위 폴더 제외). 실행 구성 `run/` 은 이 스냅숏에 들지 않는다 — `pw_run::config` 가 구성마다 따로 읽는다(아래 실행 구성 줄)
  - 병합 규칙: 양쪽이 테이블이면 키별 재귀 병합, 그 밖(스칼라 · 배열 · 테이블의 배열 · 타입이 다른 값)은 위 레이어가 통째로 이긴다. 배열은 이어 붙이지 않는다. 위 레이어에서 키를 지우는 문법은 없다(`pw_core::config::merge`)
  - 파일 하나라도 읽기 · 파싱 · 마이그레이션에 실패하면 그 설정 전체가 실패다. 다시 읽기(파일 감시)에서 실패하면 **이전 설정을 유지**하고 `config.error` 이벤트를 낸다. 처음 읽기에서 실패하면 내장 기본값만으로 시작한다. 성공했고 값이 바뀐 파일 id 나 알림(마이그레이션 · 새 스키마)이 있으면 `config.changed`
  - 설정 파일 하나는 1 MiB 까지 읽는다(`pw_core::config::robust::MAX_CONFIG_BYTES`) — 넘으면 읽기 실패다(실행 구성도 같다)
  - **프로젝트 설정을 읽지 못하면 그 프로젝트의 MCP 정책은 전역으로 떨어지지 않는다**(fail-closed — 17-m6-plan M6-01 리뷰 1): 어느 레이어든 읽지 못하면(대상 없는 링크 포함 — 설정 계층은 그것을 알림으로 두고 건너뛰지만 정책 읽기는 실패로 본다) 정책을 모르는 것으로 보고, 그 프로젝트를 겨누는 에이전트 호출(MCP 세션 · DB 툴의 관문)은 거절된다(`project_config_unreadable` — 05-mcp.md 「권한 모델」). 사람의 화면은 읽지 못한 파일과 까닭을 보인다
  - 「전체 실패」 는 메모리의 설정에 대한 것이다. **디스크의 마이그레이션은 파일 단위로 일어난다** — 다른 파일이 깨져 있어도 앞선 파일의 마이그레이션은 쓰인다(원본은 백업)
- 워크트리 폴백: 프로젝트 루트가 연결 워크트리(`git worktree add`) 안이면 `.local.toml` 이 없을 때 메인 체크아웃의 같은 위치 `.pitwall/` 의 것을 쓴다. **파일 단위 폴백**이다 — 워크트리에 `<id>.local.toml` 이 있으면 그것만 쓰고 메인 쪽과 병합하지 않는다. 다만 워크트리의 그 파일이 git 추적 파일(브랜치에 커밋된 것)이면 개인 레이어가 아니라 공유 레이어이고, 개인 레이어는 메인 체크아웃의 것이다. 메인 체크아웃의 추적 파일은 폴백으로 읽지 않는다. 워크트리의 개인 파일은 그 워크트리의 읽기에만 들고 메인 체크아웃(메인 프로젝트)의 읽기에는 들지 않는다. 판정은 `.git` 파일 → gitdir 의 `commondir` 로 하고 git 을 실행하지 않는다(`pw_core::config::gitdir`). 워크트리로 보는 조건은 둘이다 — gitdir 의 `gitdir`(되돌림 포인터)이 그 `.git` 파일을 가리키고, gitdir 이 실제 경로로 **`<commondir>/worktrees/<이름>` 바로 아래**다(git 은 관리 폴더를 언제나 그 자리에 만든다). 둘째가 없으면 관리 폴더 · `commondir` · 되돌림 포인터를 모두 제 폴더 안에 둔 위조 `.git` 하나로 아무 폴더나 남의 저장소의 워크트리가 되어 그 프로젝트의 신뢰(§5-1 「신뢰」)와 파일 루트를 물려받는다. gitdir 에 `commondir` 이 없으면(서브모듈 · `git init/clone --separate-git-dir`) 워크트리가 아니라 그 `.git` 파일의 폴더 자신을 메인 루트로 하는 저장소이고, 받지 않는 것은 두 경우뿐이다 — gitdir 이 다른 작업 트리의 내장 `.git`(이름이 `.git` 이고 부모가 그 폴더가 아니다)이거나, gitdir 의 `config` 의 `core.worktree` 가 그 폴더가 아닌 곳을 가리킨다(서브모듈이면 git 이 그 폴더를 되가리키게 적는다). separate-git-dir 의 저장소 폴더는 git 이 되돌림을 남기지 않아 남의 것을 가리키는지 가를 수 없지만, 신뢰는 프로젝트 경로로만 정하므로(§5-1) 그 폴더는 저장소 주인 프로젝트의 신뢰를 물려받지 않는다(`pw-git` 의 저장소 해석이 이 판정을 쓴다)
- DB 연결 설정(`db/*.toml`, 14-m3-plan.md M3-02)은 활성 워크트리를 따른다 — 공유 파일은 활성 워크트리의 것을 읽고 쓰고, 개인 `.local.toml` 은 메인 체크아웃에 하나만 쓰며, 확인 기억(`$DATA/projects/<id>/db.json`)도 프로젝트 하나에 하나다
- 실행 구성(`run/*.toml`, 17-m6-plan M6-01 — `pw_run::config`)도 활성 워크트리를 따른다(공유 파일은 활성 워크트리의 것, 개인 `.local.toml` 은 지금 읽히는 것 — 워크트리에 없으면 메인 체크아웃의 것). 다만 **구성마다 따로 읽는다**(위 설정 스냅숏에 들지 않으므로 깨진 실행 구성 하나가 정책 · DB 연결 · 노출 읽기를 깨지 않는다) — 위의 「파일 하나라도 실패하면 전체가 실패」 와 달리, 모르는 `type` · 형식 오류 · 앱보다 새 `schema` · 루트 밖 `cwd` 인 구성은 목록에서 빠지지 않고 「쓸 수 없음(까닭)」 으로 남는다(고치려던 구성 대신 다른 것이 돌면 안 된다). 까닭 글에는 파일의 값을 싣지 않는다(TOML 오류는 줄 · 칸만). 쓰기는 `pw_run::config` 의 `plan` → `apply`(묶음 `write`)만이고 주석 · 모르는 키(최상위 · 프로필 안)를 지킨다. 저장소 안의 구성 파일은 공유 · 개인 모두 링크를 따르지 않는다 — 읽기도 체크아웃 밖으로 풀리는 링크는 읽지 않는다
- 레포를 건드리고 싶지 않은 프로젝트는 "개인 전용" 모드로 전환 → 같은 파일 구조를 `$CONFIG/projects/<slug>/`에 저장 (사람이 편집하는 설정이므로 `$CONFIG`). 전환하면 저장소 `.pitwall/` 은 읽지 않는다 — 그 저장소에 `.pitwall/run/*.toml` 이 있으면 실행 선택기 · `run_config_list`(`note`)가 읽지 않은 수와 까닭을 알린다(실기 3회차 O-15)
  - slug 는 프로젝트 레지스트리가 정하고 경로 한 칸(`[A-Za-z0-9._-]`, `.` 으로 시작하지 않음)만 받는다. 그 폴더의 마이그레이션 원본은 `$STATE/backup/projects/<slug>/`(`$CONFIG` 에 TOML 외 파일을 두지 않으므로)
  - 레지스트리가 만드는 slug 는 더 좁다: 이름에서 소문자로 만들고(대소문자를 무시하는 파일 시스템에서 `App` · `app` 이 같은 폴더다), 끝의 `.` 를 떼고, Windows 장치 이름(`con` 등)은 `_` 를 붙인다. 이름에서 아무것도 남지 않으면 `project`, 48바이트까지. 레지스트리에 있거나 **디스크에 그 폴더가 이미 있으면**(지운 프로젝트의 설정 등) `-2`, `-3` … 을 붙인다. 프로젝트 이름을 바꿔도 slug 는 그대로다. 구현: `pw_core::registry::slug`
- 프로젝트 레지스트리 `$DATA/state.db`(SQLite, `rusqlite`): 스키마 버전은 `PRAGMA user_version`, 단계별 마이그레이션은 쓰기 트랜잭션 하나 안에서 단계마다 savepoint 하나(실패하면 그 단계 전까지 올린 것이 남는다). 올리기 전에 복사본을 남긴다(아래 「구조를 올리기 전의 복사본」). 처음 쓰일 때 연다(데스크톱은 시작 직후 백그라운드에서 열어 상태를 로그에 남긴다)
  - 여러 프로세스(워크트리마다 띄운 앱, 이후 CLI)가 같은 파일을 쓴다(Relay 는 `$DATA/relay/state.db` 를 따로 쓴다). 쓰기와 마이그레이션은 모두 `BEGIN IMMEDIATE` 로 쓰기 잠금을 먼저 잡고(잠겨 있으면 2초까지 기다린다), 마이그레이션은 그 잠금 안에서 버전을 다시 읽어 다른 프로세스가 이미 올린 단계를 건너뛴다. 쓰기 잠금을 2초 안에 못 잡았어도 그 사이 다른 프로세스가 단계를 올렸으면(버전을 다시 읽어 본다) 실패가 아니다 앞 판의 파일을 올릴 때는 그 앞에 OS 파일 잠금 `state.db-upgrade` 로 줄을 선다(`pw_core::copies::upgrade_lock`, `audit.db` 와 같다) — 복사와 동기화가 느린 디스크에서 함께 연 쪽이 2초를 넘겨 `memory` 로 떨어지지 않게. 방금 만든 파일은 복사할 것이 없어 줄을 서지 않는다
  - **state.db 는 WAL 저널로 연다**(쓰는 연결이 열 때 `journal_mode=wal`). 이유: 커밋의 디스크 동기화가 느린 디스크(Windows CI 실측 약 70ms/트랜잭션)에서 rollback 저널은 쉬지 않고 쓰는 프로세스가 잠금을 곧바로 다시 잡아, busy 폴링으로 기다리는 다른 프로세스가 2초 안에 끼어들지 못했다(동시에 처음 연 레지스트리 넷 중 셋이 메모리로 빠졌다). WAL 은 읽기가 쓰기를 기다리지 않고 커밋의 동기화도 한 번이다. **WAL 은 로컬 파일 시스템을 전제한다**(`$DATA` 는 로컬). 파일 옆에 `state.db-wal` · `state.db-shm` 이 생기고 마지막 연결이 닫히며 걷힌다. 비정상 종료로 둘이 남은 파일이 손상이면, 검사 연결이 닫히며 남은 WAL 프레임을 손상된 파일에 옮기고 둘을 지운 뒤 파일을 옮긴다(프레임은 `.corrupt` 안에 남는다). 다른 프로세스가 열고 있어 둘이 남아 있으면 파일과 함께 옮긴다 — Windows 에서는 다른 프로세스가 연 파일을 옮길 수 없어 복구가 실패하고 `memory` 로 뜬다
    - **`PRAGMA synchronous = NORMAL`**(WAL 로 바뀐 연결에만): WAL + 기본 `FULL` 로도 Windows 러너에서 커밋이 약 28ms(동시 쓰기 시험 한 라운드 400 커밋 11.25s)였고 쓰기끼리 같은 기아가 남았다. 기아는 커밋이 쓰기 잠금을 쥐는 시간에 달렸다 — 쓰는 쪽은 놓자마자 다시 잡고, 기다리는 쪽은 폴링 간격(1ms 로 줄여도)으로 그 틈을 못 잡는다. 트랜잭션 안에 지연을 넣어 잰 문턱은 약 5ms(2ms 통과 · 5ms 가끔 실패 · 10ms 이상 늘 실패)이고, 그 시간의 대부분이 커밋마다의 디스크 동기화다. `NORMAL` 은 체크포인트 때만 동기화한다. 파일은 깨지지 않고, 전원이 나가면 마지막 커밋 몇 개를 잃을 수 있다 — 레지스트리는 다시 등록하면 되는 데이터라 받아들인다. rollback 저널에서는 `NORMAL` 이 드물게 파일을 깨뜨릴 수 있어(SQLite 문서) 전환에 실패한 연결은 `FULL` 그대로다. 대신 자기가 바꾸지 못했어도 연결이 WAL 로 쓰고 있으면 `NORMAL` 로 맞춘다 — 열기를 마칠 때(마이그레이션 뒤)와 쓰기를 커밋할 때마다 본다. 새 파일을 여러 연결이 동시에 처음 열면 한 연결이 바꾸는 동안 다른 연결의 바꾸기는 busy handler 없이 곧바로 거절되고, 그 연결은 다른 연결이 바꾼 WAL 로 따라가면서 `FULL` 로 남아 같은 기아를 냈다(M1 Windows CI 의 동시 쓰기 시험 실패. macOS 에서 넷씩 동시에 연 연결 120개 중 14~20개가 `FULL` 로 남았다). 바꾸기를 busy 시간 동안 다시 해 보는 방식은 쓰지 않는다 — 다른 연결이 쓰기 잠금을 쥐는 동안 열기가 그만큼 늦어진다. 연결은 트랜잭션을 열 때 모드를 알아채므로 열린 뒤에 다른 연결이 바꾸면 그 뒤 첫 쓰기 한 번은 `FULL` 이다
    - 옛 빌드가 만든 rollback 파일은 처음 여는 쓰는 연결이 바꾼다(모드는 파일 머리에 남는다). 다른 연결이 읽기 트랜잭션 중이라 못 바꾸면 그때는 rollback 으로 쓰고 다음 열기에서 다시 해 본다. 옛 빌드의 연결은 다음 접근에서 WAL 로 따라온다
    - 쓸 수 없는 폴더의 WAL 파일은 `-shm` 을 만들 수 없어 보통 연결로 읽히지 않는다. 그때는 읽기 전용 연결로, 그것도 안 되면 바뀌지 않는 파일(`immutable`)로 연다 — 이 사용자는 그 폴더에 `-wal` 을 만들 수 없어 이 사용자의 프로세스는 연 동안 파일을 바꾸지 않는다. 폴더 소유자 같은 다른 사용자가 같은 파일에 쓰면 낡은 결과나 깨진 읽기를 받을 수 있다(같은 `$DATA` 를 다른 사용자와 나눠 쓸 때뿐이고, 손상 판정이 나도 쓰기 금지 폴더라 파일은 옮겨지지 않고 `memory` 로 떨어진다)
  - 열기 실패가 앱을 막지 않는다. 상태(`project.storage`)마다:
    - **손상**(SQLite 가 아님 · 무결성 검사 실패): 파일을 `state.db.corrupt`(겹치면 `.1` …)로 옮기고 새로 만든다(`recovered`, 쓸 수 있다)
    - **앱보다 새 스키마**(앱을 내린 경우) · **이 프로세스가 쓸 수 없는 파일 · 폴더**: 읽기 전용으로 연다(`readOnly`). 폴더는 권한 비트가 아니라 옆에 임시 파일을 실제로 만들어 보고 판정한다(다른 사용자 소유 폴더 · 읽기 전용 볼륨도 잡는다). 목록 · 최근 · 해석은 되고 쓰기는 거절한다. 이 앱의 질의로 읽히지 않으면 아래 메모리로
    - **잠김**(2초를 넘김) · 권한 · 그 밖: 파일을 건드리지 않고 빈 메모리 DB 로 뜬다(`memory`). 목록이 비어 보이고 쓰기는 거절한다. 잠김이면 **5초 간격으로** 파일을 다시 열어 보고(재시도 열기는 250ms 만 기다린다, 간격 안의 호출은 메모리 결과를 바로 돌려준다), 열리면 파일로 돌아간다
  - **`readOnly` · `memory` 에서 쓰기(생성 · 수정 · 삭제 · 「열었음」)는 성공처럼 돌려주지 않고 오류로 거절한다** — 쓴 것이 종료 때 사라지지 않게. 오류 코드는 전용 `STORAGE_UNAVAILABLE`(-32003, `data` 에 이유)이라 일반 내부 오류와 구분된다. **M0-12 는 이 코드를 받으면 `project.storage` 를 다시 불러 배너를 갱신한다**
  - 최신 버전 파일을 여는 것은 쓰기 잠금을 잡지 않는다(올릴 단계가 있을 때만 잡는다) — 다른 프로세스가 쓰는 중에도 기다리지 않고 연다
  - **M0-12 새 탭 화면은 `project.storage` 가 `ok` 가 아니면 그 이유(`reason`)를 배너로 보여 준다**(`memory` 의 빈 목록이 「프로젝트가 사라졌다」로 읽히지 않게). 지금은 데스크톱 시작 로그만 남긴다
  - 레지스트리에서 지워도 프로젝트 폴더 · `.pitwall/` · 개인 전용 설정 폴더는 남는다. 변경은 Host 범위 이벤트 `project.changed`(`kind`: created · updated · deleted · opened · trust)
- 기존 설정 임포트 (편의): `.idea/runConfigurations/*.xml`, `.idea/dataSources.xml`, `.vscode/launch.json`, `.vscode/tasks.json`

### 설정 파일 스키마 버전 (D23)
- 모든 설정 파일(`project.toml`, `run/*.toml`, `db/*.toml`, `settings.toml`, `keymap.toml`, `relay.toml`) 첫 줄에 `schema = <정수>`
- 앱이 구버전 파일을 읽으면 **자동 마이그레이션** → 원본은 `.pitwall/.backup/<파일>.v<N>`(프로젝트) / `$STATE/backup/`(전역)에 보관 후 새 형식으로 저장
- 커밋되는 `.pitwall/` 파일이 마이그레이션되면 알림 표시 (팀원과 앱 버전이 다를 수 있으므로 "변경 사항 커밋 필요" 안내)
- 앱보다 **새 버전** 스키마 파일은 읽기 전용으로 열고 업데이트 안내 (덮어쓰지 않음)
  - `schema` 가 없으면 v0. 보관 이름은 `<설정 폴더 기준 경로>.v<원래 버전>`, 같은 이름이 있으면 `.1`, `.2` … 를 붙여 덮지 않는다. 원본 보관이 실패하면 파일을 쓰지 않는다
  - 다시 쓸 때 주석 · 키 순서는 보존된다(`toml_edit`). 새로 넣는 `schema` 는 최상위 값의 맨 앞에 두므로 파일 머리 주석은 그 아래로 밀린다
  - 새 형식은 같은 폴더의 임시 파일에 쓰고 rename 으로 바꿔 끼운다. Windows 의 바꿔 끼우기(`MoveFileExW`)는 원자적이지 않아 그 순간 같은 파일을 여는 다른 로더가 「없음」 · 접근 거부 · 공유 위반을 잠깐 받는다 — Windows 에서만 설정 파일 읽기 · 쓰기가 이 오류를 2초까지(Go 와 같은 값) 다시 시도한다(Go cmd/go 의 robustio 와 같은 방법). 구현: `pw_core::config::robust`. 경로 해석(`canonicalize`)이 바꿔 끼워진 옛 파일을 집어 `$Extend\$Deleted` 아래 경로를 돌려주면 그 경로는 다시 생기지 않으므로, 해석과 권한 읽기를 한 번에 원래 경로부터 다시 한다. 설정 파일 하나의 io 오류는 그 설정 파일 경로로 보고되므로, 메시지에 실패한 연산과 실제 경로(대상 · 임시 파일 · 보관본)를 붙인다
- 마이그레이션은 버전별 순차 함수(`v1→v2→v3`)로 구현, 각 단계 테스트 픽스처 유지

### 구조를 올리기 전의 복사본

앱을 앞 버전으로 되돌려도 자료를 열 수 있게, 구조를 올리기 전에 원본을 남긴다. 구현은 `pw_core::copies` 다.

| 자료 | 복사본의 자리 |
|---|---|
| 설정 파일 | `.pitwall/.backup/` · `$STATE/backup/`(위 「설정 파일 스키마 버전」) |
| `$DATA/state.db` · `$STATE/mcp/audit.db` · `$STATE/runs/history.db` | 원본 옆 |

- 이름은 `<원본>.v<올리기 전 버전>`, 겹치면 `.1`, `.2` … 를 붙인다. 올릴 것이 없거나 방금 만든 빈 DB 면 만들지 않는다
- DB 는 쓰기 잠금(`BEGIN IMMEDIATE`) 안에서 `VACUUM INTO` 로 복사한다: 그동안 아무도 커밋하지 못해 복사본이 올리기 직전의 내용과 같고, WAL 에만 있던 것까지 파일 하나에 담긴다. 쓰는 동안의 이름은 `<원본>.copying` 이고, 올린 것을 커밋하기 직전에 복사본의 이름을 얻는다. 올리지 못했으면 지운다 — 열기를 되풀이해도 쌓이지 않는다
- 복사본의 권한은 원본과 같다(설정 파일도). 다 쓰기 전에는 본인만 읽는다
- 여러 프로세스가 함께 열어도 한 번 올릴 때 하나만 생긴다
- **복사하지 못하면 구조를 올리지 않는다.** `state.db` 는 `memory`(빈 목록, 쓰기 거절)로 뜨고 배너가 까닭을 보인다. `audit.db` 는 열리지 않아 쓰기 툴이 감사 불가로 거절되고, `history.db` 는 열리지 않아 기록만 빠지고 실행은 된다. 뒤의 둘은 다음에 쓸 때, `state.db` 는 앱을 다시 켤 때 다시 해 본다
- 원본마다 최근 셋만 남긴다. 올리기까지 성공한 뒤에만 지우고, 이름이 위 꼴과 정확히 같은 보통 파일만 지운다(링크 · 폴더 · 다른 이름은 그대로). 설정의 보관 폴더가 링크면 지우지 않는다. 지우지 못해도 앱은 열린다
- **기록을 지우면 복사본도 지운다**(`audit.db` · `history.db`). 「기록 삭제」 는 한 프로젝트의 행만 지우지만 복사본에는 모든 프로젝트의 행이 섞여 있어, 그 DB 의 복사본을 모두 지운다. 행을 지우는 쓰기 잠금 안에서 하고, 하나라도 못 지우면 행도 지우지 않고 실패로 알린다. 보관 기간의 정리는 그 기간보다 먼저 만든 복사본(수정 시각)도 지운다 — 못 지우면 경고 로그만 남긴다
- 되살리기: Pitwall 과 `pitwall mcp` 를 모두 끄고, 원본과 그 `-wal` · `-shm` 을 다른 곳으로 옮긴 뒤 복사본의 이름을 원본으로 바꾼다
- Relay 도 같은 코드로 `$DATA/relay/` · `$STATE/relay/` 아래에 남긴다

### 로그 · 진단 (D22)
- 로그: `$STATE/logs/` 회전 로그(코어 · UI · LSP · DAP · Relay 별), 기본 7일 보관. DAP 만의 파일은 아직 없다 — 어댑터의 stderr 와 디버그 세션의 기록은 `tracing` 대상 `pw_dap` · `pw_debug` 줄로 코어 로그에 든다(17-m6-plan M6-15 · M6-17). 앱 없이 도는 서브커맨드는 자기 구성요소 파일에 쓴다 — `pitwall mcp` 는 `mcp.<날짜>.log`, `pitwall tool` 은 `cli.<날짜>.log`(호출마다 프로세스가 떠 앱의 `core` 와 섞이지 않게). 둘 다 stdout 이 계약(MCP 바이트 · 툴 결과)이라 경고 이상은 stderr 에도 쓴다. 기본(INFO)에서는 툴 인자가 로그에 남지 않지만 `PITWALL_LOG=debug` 면 rmcp 가 MCP 요청을 통째로 남겨 툴 인자도 그 파일에 들어간다(앱 없는 `pitwall tool` 은 서버도 같은 프로세스라 `cli.<날짜>.log` 에). 비밀은 인자로 받지 않는다(05-mcp.md 「CLI」)
- 사용 통계(텔레메트리) 수집 없음
- UI 언어: 전역 `settings.toml` 의 `[ui] language`(내장 기본값 `"system"` — OS 언어를 따른다). 고르기 · 쓰기 규칙은 [07-extensibility.md](07-extensibility.md) §4.1
- 업데이트 채널: 전역 `settings.toml` 의 `[update] channel`(`"stable"` 내장 기본값 | `"preview"`, 그 밖의 값은 경고를 남기고 stable). 시작할 때 확인할지: `[update] check_on_startup`(`true` 내장 기본값). 매니페스트 위치 · 확인 시점은 [02-tech-stack.md](02-tech-stack.md) §3-1
- 크래시 리포트: 기본 꺼짐. 켜면 크래시 시 스택 · 버전 · OS만 전송(경로 · 코드 · 비밀 제외), 전송 전 내용 확인 가능. **전송은 아직 없다(v1.0 뒤 — 2026-12-16 판정, 받을 곳도 정해지지 않았다)** — 지금 켜는 값은 "진단 정보 복사" 텍스트에만 실리고 설정 화면의 설명도 그렇게 적는다. 켜는 값은 전역 `settings.toml` 의 `[diagnostics] crash_reports`(내장 기본값 false, 설정 파일이 깨졌으면 꺼짐으로 본다)
- 설정 읽기 실패(`config.error`)와 다시 읽기 알림(마이그레이션 · 새 스키마 · 끊긴 심링크)은 코어 로그에 경고로 남긴다. TOML 오류의 원문 발췌는 걷는다
- "진단 정보 복사": 버전 · OS · 활성 기능 · 최근 오류 로그를 클립보드로 (이슈 제보용)

### 프로젝트 설정 예시

```toml
# .pitwall/project.toml
schema = 1
name = "billing-api"
[languages]
enabled = ["kotlin", "sql"]

[runtime]            # 선택 — 생략 시 자동 감지
provider = "auto"    # auto | mise | shell | none (M1, 결정 M1-D15). direnv · asdf 는 그 제공자와 함께 더한다
[runtime.env]        # 수동 덮어쓰기 (제공자 결과 위에 적용)
JAVA_HOME = "/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home"

[open_with]          # 이 프로젝트의 기본 외부 도구 — 등록된 도구 중에서 고르기만 한다(아래 「`[open_with]`」)
default = "zed"      # 외부 도구 id (04 F8)
```

```toml
# .pitwall/run/dev-server.toml — 스키마는 17-m6-plan M6-01(`pw_run::config`)
schema = 1
name = "Dev Server"
type = "gradle"               # shell | command(program · args) | npm | gradle | maven | cargo | go | python | docker-compose | mise-task | sql | compound(configs · mode = sequence | parallel — 프로세스가 없다)
tasks = ["bootRun"]           # shell 만 글(command — 로그인 셸의 -c)이고, 그 밖 종류는 필드 값 하나가 argv 한 칸이다(래퍼 gradlew 가 있으면 그것)
cwd = "."                     # 프로젝트 루트 기준. 루트 밖(.. · 링크 · 절대 경로)이면 쓸 수 없다
env = { SPRING_PROFILES_ACTIVE = "local" }
env_file = [".env.local"]     # 목록, 프로젝트 루트 안만(링크로 밖이면 거절), 파일 하나 5 MiB 까지. 변수 확장은 하지 않는다(`PATH=./bin:$PATH` 도 글자 그대로 — PATH 를 통째로 바꾼다). 덮는 순서는 런타임 환경 → env_file → env → 프로필 env(`pw_run::env` — 17-m6-plan M6-03)
before = ["migrate"]          # 먼저 끝까지 돌릴 구성 id(차례대로, 끝 코드 0 이어야 다음 — `[ready]` 가 있는 구성은 준비되면 다음). 없는 구성 · 순환 · 깊이 8 · 단계 32 초과면 쓸 수 없다(17-m6-plan M6-21 — `pw_run::config::graph`, 실행은 `pw_run::runs::chain`)
[profiles.prod-like]          # 실행 선택기에서 고르는 덮어쓰기 — env 는 키별로 얹고 args 는 통째로 바꾼다(args 는 command · npm · cargo · go · python 만)
env = { SPRING_PROFILES_ACTIVE = "prod" }
[ready]                       # 있으면 서버로 다룬다 — port 또는 log(정규식) 하나, timeout 기본 60s(22-run-history-plan.md 「준비 조건」)
port = 8080
timeout = "60s"
[debug]                       # ⌃D — 어댑터 정의의 launch · attach 틀이 읽는다(M6-17). adapter · mode 밖의 키는 그대로 넘긴다
adapter = "java-debug"
mode = "attach"               # launch | attach — JVM 번들 어댑터는 attach 만(17-m6-plan 결정 M6-P20)
port = 5005
```

```toml
# .pitwall/run/seed.toml — `sql` 종류(17-m6-plan M6-09): 프로세스 없이 그 DB 연결에서 SQL 콘솔 · db_execute 와 같은 실행 경로로 돈다
schema = 1
name = "Seed"
type = "sql"
connection = "local-pg"       # .pitwall/db/<id>.toml
files = ["db/seed.sql", "db/fixtures.sql"]   # 프로젝트 루트 기준, 순서대로. 실행할 때마다 읽어 분류한다(가장 높은 등급)
transaction = "all"           # all(기본 — 트랜잭션 하나) | per_file(파일마다 — 실패하면 그 파일만 롤백) | none(문장마다 자동 커밋 — CREATE INDEX CONCURRENTLY 등). 실패하면 늘 멈춘다
```

```toml
# .pitwall/db/local-pg.toml
name = "local postgres"
driver = "postgres"
host = "localhost"
port = 5432
database = "billing"
user = "app"
password = { secret_ref = "keychain" }
read_only = false
[ssh_tunnel]            # 선택
host_ref = "bastion"
```

### `[open_with]` — 외부 도구 설정 (04 F8)

도구 목록은 확장의 `[contributes.external_tools.<id>]`(기본 목록은 내장 확장 `extensions/external-tools`) 위에 **전역 설정**을 덮은 것이다. 구현: `crates/pw-open-with`

```toml
# $CONFIG/settings.toml (또는 settings.local.toml)
[open_with]
default = "zed"                                    # 기본 도구(⌘⌥E)

[open_with.tools.zed]                              # 등록된 도구 고치기 — 적은 키만 바꾼다
command = ["/opt/zed/bin/zed", "{project_root}"]

[open_with.tools.my-editor]                        # 새 도구 — label · command 가 있어야 한다
label = "My Editor"
command = ["my-editor", "{project_root}"]
file_command = ["my-editor", "--goto", "{file}:{line}"]
platforms = ["macos"]                              # (선택) 다른 플랫폼 도구를 이 OS 로 옮길 때도 쓴다
```

- 명령 형식은 매니페스트와 같다(argv 배열, 첫 요소에 변수 금지 — 04 F8 「기본 템플릿 예」, 07 「레지스트리」 표의 「외부 도구 명령」 행)
- 고칠 때 `command` 를 적으면 확장의 `file_command` 는 버린다(같이 적은 것만 남는다) — 실행 파일을 바꿨는데 파일을 열 때만 옛 실행 파일이 도는 일이 없게. `file_command` 만 적으면 그것만 바꾼다
- 형식이 틀린 도구는 목록에 「쓸 수 없음」 으로 남고 실행하면 그 이유를 알린다. 확장의 명령으로 조용히 물러나지 않는다 — 고치려던 명령 대신 옛 명령이 돌면 안 된다
- **프로젝트 설정**(`.pitwall/project.toml` · `.local.toml` · 개인 전용 `project.toml`)은 `[open_with] default` 로 **등록된 도구 중에서 고르기만** 한다. 명령을 정의하거나 바꿀 수 없다 — 저장소를 클론해 열기만 했는데 Pitwall 이 그 저장소가 정한 명령을 실행하면 안 된다(MCP 노출의 「공유 설정은 좁히기만」 과 같은 원리, 05 「툴 노출 설정」). 프로젝트 설정의 `[open_with.tools]` 는 경고하고 버린다
  - 프로젝트 설정은 **디스크에 쓰지 않고** 읽는다 — 외부 도구로 열었다고 커밋된 파일이 마이그레이션되거나 `.backup/` 이 생기지 않는다
- 기본 도구: 프로젝트 설정 → 전역 설정 순. 고른 도구가 이 OS 의 목록에 없으면 다음 것으로 넘어간다. 아무것도 없으면 **`⌘⌥E` 가 「다음에서 열기」 팝업을 열고** 기본 도구가 없다(또는 고른 도구를 쓸 수 없다)고 알린다 — 설치됐는지 모르는 도구(예: Orca)를 내장 기본값으로 두지 않는다

### `[terminal]` — 터미널 설정 (12-m1-plan.md 결정 M1-D14)

구현: `crates/pw-run`

```toml
# $CONFIG/settings.toml (또는 settings.local.toml)
[terminal]
shell = ["/opt/homebrew/bin/fish", "-l"]           # 터미널에 띄울 셸의 argv
```

- 없으면 `$SHELL -l` 이다. `$SHELL` 은 그 디렉터리의 런타임 환경(§5-1)의 것이고, 없거나 상대 경로면 사용자 계정의 셸, 그것도 없으면 `/bin/sh`. Windows 는 런타임 PATH 의 `pwsh.exe`, 없으면 `powershell.exe`
- 셸을 정하는 것은 실행할 명령을 정하는 것이라 **전역 설정에만** 있다(「`[open_with]`」 의 프로젝트 설정 규칙과 같은 이유)
- 형식이 틀리면(문자열 배열이 아니거나 비었으면) 로그에 경고를 남기고 기본 셸을 쓴다
- 셸의 환경은 런타임 환경 전체에 `TERM=xterm-256color` · `COLORTERM=truecolor` · `TERM_PROGRAM=Pitwall` 을 덮은 것이다(`TERM_PROGRAM_VERSION` 은 뺀다 — 앱을 띄운 터미널의 것이 남으면 `TERM_PROGRAM` 과 어긋난다). 런타임 환경은 보통 로그인 셸의 것이고, 로그인 셸을 읽지 못했으면 앱 프로세스의 환경이다(§5-1 의 물러남). 그 밖에 앱 프로세스의 환경을 따로 물려주지 않는다
- **`LC_ALL` · `LC_CTYPE` · `LANG` 이 모두 없으면(빈 값도 없는 것으로 본다) `LANG` 을 시스템 로캘의 UTF-8 판으로 넣는다**: macOS 는 시스템 설정의 지역(`defaults read -g AppleLocale`, 예: `ko_KR` → `ko_KR.UTF-8`)이고, 그 로캘이 `/usr/share/locale` 에 없거나 읽지 못하면 `en_US.UTF-8`. Linux 는 `C.UTF-8`. Windows 는 넣지 않는다. 셸 · 설정이 정한 값은 덮지 않는다. 왜: launchd 로 띄운 GUI 앱의 환경에는 `LANG` 이 없고 macOS 는 `/etc/zprofile` 만 그것을 채운다 — bash · fish 사용자이거나 로그인 셸을 읽지 못해 앱 환경으로 물러났으면 셸이 C 로캘로 떠 한글 입력 · 출력이 깨진다. Terminal.app · iTerm2 · VS Code(`terminal.integrated.detectLocale`)도 터미널 앱이 넣는다
- **런타임 제공자의 PATH 는 셸의 시작 파일 뒤에도 맨 앞이다(셸 통합)**: macOS 로그인 셸은 시작 파일(`/etc/zprofile` · `/etc/profile`)의 `path_helper` 로 `/etc/paths` · `/etc/paths.d`(`/opt/homebrew/bin` 등)를 PATH 앞에 올려, 제공자(mise 등)가 앞에 둔 폴더를 뒤로 민다. 기본 셸이 zsh · bash · fish 이고 제공자가 로그인 셸의 PATH 에 더한 항목이 있으면, 셸이 사용자의 시작 파일을 모두 읽은 뒤 그 항목만 PATH 맨 앞으로 옮긴다 — zsh 는 `ZDOTDIR` 을 터미널마다의 임시 폴더로 두어 그 폴더의 `.zshenv` 가 사용자의 `.zshenv` 를 읽은 직후 `ZDOTDIR` 을 사용자의 값으로 되돌리고 첫 프롬프트 직전(`precmd` 훅 한 번)에 PATH 를 고치게 한다 — 그 뒤의 시작 파일(`/etc/zshrc` 포함)이 감싸지 않은 셸과 같은 `ZDOTDIR` 을 봐야 macOS `/etc/zshrc` 의 `HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history` 가 임시 폴더로 가 명령 기록이 지워지지 않는다. 훅은 `emulate -L zsh` 로 사용자의 옵션(`KSH_ARRAYS` · `SH_WORD_SPLIT` 등)과 떨어져 돌고, 사용자 rc 가 `precmd_functions` 를 통째로 바꾸면 PATH 를 고치지 않는다; bash 는 로그인 셸 순서(`/etc/profile` → `~/.bash_profile` · `~/.bash_login` · `~/.profile` 중 처음 것)를 흉내 내는 `--rcfile` 대화형 셸로(로그인 셸로 표시되지 않는다), fish 는 `--init-command` 로. 사용자의 rc 가 앞에 넣은 폴더는 제공자 항목 바로 뒤에 그대로 남고, 사용자의 셸 rc 는 고치지 않는다. 제공자 항목이 없거나(로그인 셸 환경뿐) 그 밖의 셸 · 설정 `[terminal] shell` 로 고른 셸은 바꾸지 않는다. 래퍼 파일의 임시 폴더는 0700 으로 만들고 만든 뒤 이 사용자 소유 · 심링크 아님 · 0700 인지 확인해, 아니면 통합하지 않는다. 시험은 감싼 셸과 감싸지 않은 셸이 같은 `HISTFILE` · 시작 파일 순서 · 각 파일에서 본 `ZDOTDIR` 을 갖는지 본다(`crates/pw-run/src/integration.rs`, M1-15)
- **앱이 끝날 때**(⌘Q 등, Tauri `RunEvent::Exit`) 앱은 열린 터미널의 셸 세션을 모두 끝낸다(SIGHUP, 300 ms 안에 안 끝난 것은 SIGKILL — 끝날 때까지 기다린다, `pw_run::shutdown`). Tauri 는 그 뒤 `std::process::exit` 로 끝나 Drop 이 돌지 않으므로, 이것이 없으면 커널의 hangup 만 가서 SIGHUP 을 무시하는 자식 · `nohup` 이 남는다

### `[editor]` — 에디터 설정 (12-m1-plan.md 결정 M1-D17)

구현: `apps/desktop/src/editor/editor-font.ts`

```toml
# $CONFIG/settings.toml (또는 settings.local.toml)
[editor]
font_family = '"JetBrains Mono", monospace'   # CSS font-family 값 그대로. 없으면 시스템 고정폭(SF Mono → Menlo → Consolas → DejaVu Sans Mono)
font_size = 14                                # px. 없으면 13
```

- **전역 설정에만** 있다 — 글꼴은 사람의 화면 취향이라 저장소가 정하지 않는다
- 설정이 다시 읽히면(`config.changed`) 열린 에디터가 재시작 없이 바뀐다 — 뷰를 다시 만들지 않고 같은 뷰를 다시 구성해 커서 · 스크롤 · undo 가 남는다
- 틀린 값(문자열이 아니거나 빈 `font_family`, 수가 아니거나 6 ~ 72 밖의 `font_size`)은 없는 것으로 보고 기본값을 쓴다 — 설정 하나가 틀렸다고 에디터가 그려지지 않으면 안 된다

### `[lsp.<서버 id>]` — 언어 서버 설정 (15-m4-plan.md 결정 M4-D22)

서버 정의(실행 파일 이름 · 인자 · 설정 바탕)는 내장 언어 확장의 `[contributes.language_servers.<id>]` 다(07 §2). 설정은 그 위에 덮는다. 구현: `crates/pw-lsp-servers`(해석 · 합치기 · `lsp.servers.list`)

```toml
# $CONFIG/settings.toml 또는 .pitwall/project.toml (각각 .local.toml · 개인 전용 project.toml 도)
[lsp.rust-analyzer]
enabled = true                                  # false 면 그 서버를 쓰지 않는다
path = "/opt/rust-analyzer/bin/rust-analyzer"   # 실행 파일 — 절대 경로 · PATH 의 이름 · (프로젝트 설정만) 프로젝트 루트 기준 상대 경로
args = ["--log-file", "/tmp/ra.log"]            # 정의의 args 를 통째로 바꾼다
env = { RA_LOG = "info" }                       # 변수마다 정의의 env 위에 덮는다
features = { disable = ["formatting"] }         # 이 서버에 맡기지 않을 기능(정의의 것에 더한다)
install_prompt = false                          # 서버가 없을 때 탭 위 설치 안내를 띄우지 않는다(기본 true — 「이 프로젝트에서 묻지 않기」, M4-17)
[lsp.rust-analyzer.settings]                    # workspace/configuration 의 답 — 정의 → 전역 → 프로젝트 순으로 깊게 합친다
rust-analyzer = { cargo = { features = "all" } }
```

- 프로젝트 설정이 전역을 이긴다(키마다). `settings` 는 객체를 키마다 합치고 그 밖의 값(배열 포함)은 덮는다. `features.disable` 은 프로젝트 > 전역 중 하나를 정의의 목록에 더한다. 기능 이름은 `diagnostics` · `hover` · `definition` · `implementation` · `references` · `document_symbol` · `workspace_symbol` · `completion` · `signature_help` · `rename` · `code_action` · `formatting`
- **미신뢰 프로젝트에서는 공유 레이어(`.pitwall/project.toml`)를 읽지 않는다**(`.local.toml` · 개인 전용 · 전역만) — 커밋되는 설정이 고른 실행 파일 · 인자 · 환경을 해석 결과에 보이지도 않게. 저장소 안 `.pitwall/*.local.toml` 은 미신뢰에서도 읽힌다 — git 이 추적하거나 받아 오지 않은 것만(그런 개인 파일은 공유 레이어라 미신뢰에서 읽지 않는다, 17-m6-plan m6-localpolicy). 그래서 이것이 실행을 막는 장치는 아니다 — **실행을 막는 것은 결정 M4-D8**(미신뢰 프로젝트에서는 서버를 띄우지 않는다)
- 실행 파일 해석: 설정 `path` → 프로젝트 로컬(신뢰한 프로젝트만 — 정의의 `project_local`, 해석하는 디렉터리에서 프로젝트 루트까지 올라가며) → 그 디렉터리의 런타임 환경 PATH(정의가 `resolve_hint = "rustup"` 이면 rustup 프록시는 `rustup which` 가 성공할 때만 쓴다 — 신뢰한 프로젝트에서만, `RUSTUP_AUTO_INSTALL=0` 으로 돌리고, 그 변수를 모르는 rustup 1.28.1 전 판이면 돌리지 않고 건너뛴다) → Pitwall 설치본(`$DATA/tools`, 07 §4.4) → 「설치 필요」. **`path` 를 적었는데 쓸 수 없으면 다음 단계로 가지 않고 그렇다고 알린다** — 사람이 고른 경로가 틀린 것을 다른 실행 파일로 말없이 가리지 않는다. 판(`--version`)은 부르지 않는다(설치본만 설치 기록의 판)
- 형식이 틀린 키 · 모르는 키 · 등록되지 않은 서버 id 는 경고하고 그 값만 버린다(`lsp.servers.list` 의 `warnings` 와 로그). `[lsp]` 바로 아래의 표가 아닌 값(`idle_shutdown_minutes` 등)은 서버 전역 설정이다(M4-05). `lightbulb`(참 · 거짓, 기본 참)는 커서 줄에 코드 액션이 있으면 거터에 전구를 둘지다(M4-12 — 웹뷰가 읽는다)
- 해석하는 디렉터리(서버의 작업 공간 루트)는 프로젝트 루트 안의 있는 폴더여야 한다 — `..` · `.` 마디가 있거나 실제 경로(심볼릭 링크를 푼 것)가 루트 밖이면 거절하고, 프로젝트 로컬을 찾는 올라가기도 실제 경로로 루트에서 멈춘다. Windows 에서 경로로 적은 실행 파일(프로젝트 로컬 · 설정 경로)은 PATHEXT 확장자를 붙인 이름만 본다(`node_modules/.bin` 의 확장자 없는 sh 스크립트가 아니라 `.cmd`)
- 서버 프로세스의 환경은 그 디렉터리의 런타임 환경 위에 정의 · 설정의 `env` 를 덮은 것이고, 정의의 `requires` 로 찾은 런타임(결정 M4-D6)은 PATH 맨 앞에 그 `bin` 을, java 는 `JAVA_HOME` 도 넣는다(설정 `env` 의 `JAVA_HOME` 이 있으면 그것) — 그래서 PATH 에서 고른 런처도 프로젝트의 JDK 가 아니라 서버용 JDK 로 뜬다(`ServerSetup::env` · `with_runtime`)
- **디버그 어댑터의 `[dap.<어댑터 id>]`**(17-m6-plan M6-16 — 정의는 `[contributes.debug_adapters.<id>]`, 07 §2)는 `enabled` · `path` · `args` · `env` 만 위와 같은 규칙(프로젝트가 키마다 이긴다, `env` 는 변수마다, 미신뢰는 공유 레이어를 읽지 않는다)으로 받고, 언어 서버에만 있는 키(`settings` · `features` · `install_prompt`)와 등록되지 않은 어댑터 id 는 경고하고 버린다. 실행 파일 해석은 위의 순서와 **같은 함수**다(`pw_lsp_servers::resolve_executable` — 메인 판정 M6-P8). 언어 서버가 여는 어댑터(`start`)는 실행 파일 대신 그 서버의 명령으로 받은 포트에 붙고, 사람이 `path` 를 적었으면 그 실행 파일이다(`LspServers::adapter_setup`)
- 프로젝트 설정은 **디스크에 쓰지 않고** 읽는다(「`[open_with]`」 과 같다). 쓰는 것은 상태 팝업의 「이 프로젝트에서 끄기」(`enabled = false`)와 설치 배너의 「이 프로젝트에서 묻지 않기」(`install_prompt = false`)뿐이고, **커밋되지 않는 개인 파일 `project.local.toml` 에만** 쓴다(`lsp.server.setLocal` — 고칠 파일은 `ConfigSource::local_file`: 워크트리에 없으면 메인 체크아웃 것, 개인 전용이면 그 폴더. 15-m4-plan M4-17)

## 5-1. 런타임 환경 (D26)

GUI 앱은 터미널과 환경이 달라 프로젝트가 고정한 런타임 버전(Node/Java/Python 등)을 모른다. Pitwall은 **런타임 버전을 직접 설치 · 관리하지 않고**, 외부 도구가 계산한 환경을 받아 프로세스를 띄울 때 적용한다.

**비밀**: `RuntimeEnv` 는 사람의 환경 변수 전체라 비밀(토큰 · 키)을 담는다 — 그것이나 그것을 담은 값을 로그 · 오류 · 시험 메시지에 쓸 때 변수 값을 꺼내 쓰지 않는다(변수 이름 · 개수, 또는 PATH 만). 그래서 `RuntimeEnv` 의 `Debug` 는 손으로 써서 값을 찍지 않고(`crates/pw-runtime/src/env.rs`), 그것을 담은 값(언어 서버의 `ServerSetup` · `ServerConfig` — 설정의 `env` · `settings` 도 이름 · 키만, 실행 구성의 env 를 푼 `pw_run::env::RunEnv` — 변수 이름 · `.env` 경로 · 프로필만)도 같은 꼴이다. 새로 담는 타입도 `Debug` 를 derive 하지 않고 같은 규칙으로 쓴다

### 런타임 제공자 (Runtime Provider)

| 순서 | 제공자 | 감지 조건 | 환경 얻는 방법 |
|---|---|---|---|
| 1 | **mise** (우선 지원) | `mise` 실행 파일 존재 + 프로젝트에 `mise.toml` / `.mise.toml` / `.tool-versions` 등 | `mise env --json` (cwd = 대상 디렉터리) |
| 2 | direnv | `.envrc` 존재 + `direnv` 설치 | `direnv export json` |
| 3 | asdf | `.tool-versions` + `asdf` 설치 (mise 없을 때) | `asdf` shim 경로를 PATH에 추가 |
| 4 | **로그인 셸** (기본 대체) | 항상 | `$SHELL -lic env` 결과 (Orca의 PATH 가져오기와 같은 방식). 앱 시작을 막지 않게 처음 쓸 때 한 번 가져온다 |
| 5 | 수동 지정 | `.pitwall/project.toml`의 `[runtime]` | 설정값을 위 결과에 덮어씀 |

- 자동 선택이 기본, 프로젝트 설정에서 제공자 고정 가능 (`provider = "auto" | "mise" | "shell" | "none"` — M1 이 읽는 값, 결정 M1-D15(12-m1-plan.md §4). `"direnv"` · `"asdf"` 는 그 제공자가 들어올 때 더한다)
  - 뜻(M1-16, `pw_runtime::ProviderSetting`): `auto` 는 디렉터리에 맞는 제공자 하나(없으면 로그인 셸), `mise` 는 설정 파일을 찾지 못해도 mise 를 부른다, `shell` 은 로그인 셸만, `none` 은 런타임 환경을 만들지 않고 앱 프로세스의 환경(로그인 셸도 돌리지 않는다 — `provider` 가 `"none"`). 모르는 값 · 읽기 실패는 `auto`(경고 로그). 신뢰 게이트는 어느 값이든 그대로다
  - 설정은 그 디렉터리를 담은 루트(워크트리면 그 워크트리 안의 대응 루트)의 저장소 설정 · 개인 전용 설정에서 읽는다. 디스크에 쓰지 않고 읽는다(열기만 했다고 커밋된 `.pitwall/project.toml` 이 마이그레이션되지 않게)
- mise는 **필수 의존이 아님** — 없으면 로그인 셸 환경으로 동작
- 결과는 `RuntimeEnv { path, vars, tools: [{name, version, source_file}] }`로 통일
- **지금(`crates/pw-runtime`)은 1번 mise(M1-16)와 4번 로그인 셸(M1-03)** 이 있다 — 외부 도구 실행(04 F8)과 터미널(M1-08)이 쓴다. direnv · asdf 는 같은 trait(`RuntimeProvider`)로 더한다. Finder · Dock · `open` 으로 띄운 GUI 앱의 환경은 launchd 의 것(PATH `/usr/bin:/bin:/usr/sbin:/sbin`)이라 `zed` · `code` · `idea` 를 못 찾고 셸에서 정한 `JAVA_HOME` 도 없다(터미널에서 띄운 앱은 터미널 환경을 물려받아 가려진다)
  - 환경은 층으로 쌓인다: 앱 프로세스의 환경 → 로그인 셸(언제나) → 디렉터리에 맞는 제공자 하나(mise 등). 프로젝트 코드를 돌리는 제공자(`runs_project_code`)는 신뢰한 프로젝트에서만 고른다 — 신뢰 여부는 `Runtime` 의 입력이고 지금은 모두 미신뢰다(M1-05 가 채운다). 아래 층이 실패하면 그 아래 층으로 물러난다
  - `<셸> -l -i -c "printf 표식; /usr/bin/env -0; printf 표식"` 의 두 표식 사이의 **환경 전체**를 읽는다 — 시작 파일이 stdout 에 찍는 잡음은 표식 바깥이라 버려진다. 셸 고유 변수 `PWD` · `SHLVL` · `_` 와 표식 `PITWALL_RESOLVING_ENVIRONMENT` 는 버린다. 셸은 `$SHELL`, 없으면 계정의 셸(`getpwuid_r`). 셸은 디렉터리와 무관하게 한 번 돈다(시작 파일은 사용자 단위다)
  - 셸은 `setsid` 로 제어 터미널 없이 돈다(대화형 셸이 터미널을 잡으려다 멈추지 않게). 시작 파일이 무거운 일을 건너뛸 수 있게 `PITWALL_RESOLVING_ENVIRONMENT=1` 을 준다
  - 5초 안에 환경을 찍지 않으면 셸의 세션을 통째로 죽이고, 실패 · 시간 초과 · PATH 없음 · 출력 64 MiB 초과면 앱 프로세스의 환경으로 물러난다(`runtime.get` 의 `status` 가 `fallback`). **물러난 결과는 캐시하지 않아 다음 요청이 셸을 다시 돌린다** — 셸 설정을 고치면 앱을 다시 띄우지 않아도 된다. 무엇을 썼는지는 로그(`environment from the login shell` · `using the process environment`)로 남는다
  - **단, 시간 초과는 다르다 — 한 번 시간을 넘기면 그 뒤로는 셸을 기다리지 않는다**: 물러난 결과를 곧바로 주고, 30초(냉각)가 지날 때마다 그다음 요청이 셸을 **백그라운드로** 다시 돌린다(그 요청도 물러난 결과를 곧바로 받는다). 재시도가 성공하면 다음 요청부터 셸 환경이고, 물러난 환경을 받았던 프로젝트마다와 Host 범위에 `runtime.changed { reason: "loginShell" }` 를 한 번씩 낸다 — Host 범위는 프로젝트 없는 창(설정 창의 「Orca 에서 Pitwall 열기」 검사 `cli.status`)이 듣고 「다시 검사」 없이 다시 본다. 그러므로 셸을 기다리는 요청은 앱 시작 뒤 첫 시도와 「환경 다시 읽기」 뒤 첫 시도뿐이다. 「환경 다시 읽기」 는 냉각을 푼다. 왜: 시작 파일이 대화형 셸에서 `exec fish` · `exec tmux` 처럼 멈추면 매번 시간 초과라, 냉각 뒤 재시도를 기다리면 냉각이 끝날 때마다(터미널이면 그 뒤 첫 새 탭마다) 5초를 기다린다. 셸을 못 띄우는 것 · PATH 없음처럼 곧바로 끝나는 실패는 냉각하지 않는다
  - 셸 출력은 부른 스레드가 `poll(2)` 로 시간 제한까지만 읽고, 둘째 표식이 보이면 곧바로 파이프를 닫는다 — 시작 파일이 띄운 다른 세션의 프로세스가 stdout 을 쥐고 있어도 기다리거나 읽기 스레드를 남기지 않는다. 표식은 새로 읽은 구간만 찾는다(잡음이 길어도 출력 길이에 선형)
  - 앱 시작이 아니라 **처음 쓸 때** 가져오고(「다음에서 열기」 팝업을 열면 미리 시작한다), 성공한 결과는 (프로젝트, 디렉터리)마다 「환경 다시 읽기」 전까지 캐시한다. 동시에 여러 곳이 물어도 셸은 한 번 돈다
  - 자식은 앱 프로세스의 환경을 물려받지 않고 이 환경 전체만 받는다(PATH 는 절대 경로 항목만, `crates/pw-open-with`)
  - **mise(M1-16, `crates/pw-runtime/src/mise.rs`)**: 감지는 디렉터리와 그 위 폴더(사용자 홈 폴더 바로 아래까지 — 홈의 `~/.config/mise` 는 mise 의 전역 설정이다)의 mise 설정 파일(`mise.toml` · `.mise.toml` · `mise.local.toml` · `.config/mise/config.toml` · `.config/mise/conf.d/*.toml` · `.mise/config.toml` 등, `pw_runtime::mise::CONFIG_FILES`)이다. `.tool-versions` 만 있으면 asdf 의 파일이기도 하므로 로그인 셸 PATH 에 `mise` 가 있을 때만 쓴다. 감지는 파일만 보고 mise 를 실행하지 않는다
    - 환경: 로그인 셸 PATH(절대 경로 항목)의 `mise` 로 `mise env --json` 을 그 디렉터리에서 5초 제한으로 돌린다(자식 환경은 로그인 셸 환경 전체 + `NO_COLOR=1`, `setsid` · stdin `/dev/null`, 시간을 넘기면 세션째 죽인다). 나온 변수를 로그인 셸 환경 위에 덮는다 — `PATH` 는 mise 가 도구 폴더를 앞에 붙인 전체 값이다. `runtime.get` 의 `source` 는 찾은 설정 파일(`configFiles`), `tools` 는 아직 비어 있다(도구 · 버전 표시는 F14-4)
    - 실패의 갈래(`status.fallback.problem`): `notInstalled`(설정 파일이 있는데 PATH 에 mise 가 없음), `notTrusted`(mise 가 설정 파일을 신뢰하지 않음 — mise 2026 은 오류로 끝나고 2025 는 경고만 찍고 프로젝트 설정을 뺀 채 성공하므로 끝 코드가 아니라 stderr 의 `are not trusted` 로 가른다), `failed`(끝 코드 · 시간 초과 · JSON 이 아닌 출력). 로그인 셸 자체를 못 읽었으면 `loginShell`. 어느 것이든 로그인 셸 환경(또는 앱 프로세스 환경)으로 물러나고 남기지 않는다. **`failed` 는 냉각한다**: 멈추거나(시간 초과) 실패한 (프로젝트, 디렉터리)는 30초 동안 mise 를 다시 부르지 않고 같은 이유로 곧바로 물러난 환경을 준다(안 그러면 터미널을 열 때마다 5초를 기다린다). 「환경 다시 읽기」 · 그 프로젝트의 버전 파일 변경 · 신뢰 변경 · 파일 감시를 놓침은 냉각을 풀어 바로 다시 시도한다. `notInstalled` · `notTrusted` 는 곧바로 끝나는 실패라 냉각하지 않는다(`mise trust` · 설치 뒤 바로 다시 읽을 수 있게). 같은 (프로젝트, 디렉터리)에서 새 시도가 시작되면 앞서 돌던 `mise env` 는 세션째 끝내고(연속 편집으로 쌓이지 않게) 마지막 시도의 결과만 쓴다 — 끝난 앞선 시도를 기다리던 호출자는 물러난 환경을 받는다. 상태바의 런타임 항목(`apps/desktop/src/runtime/runtime-status.tsx`)이 경고와 원문 이유를 보이고, 누르면 「환경 다시 읽기」다. mise 가 환경을 만들었으면 「mise」, 로그인 셸만이면 그리지 않는다
    - 출력 형식은 고정한 mise 두 버전의 실제 출력 픽스처(`crates/pw-runtime/fixtures/mise/`)로 시험한다
  - RPC: `runtime.get { projectId, dir? }` → `{ provider, source, status, tools }`(`dir` 이 없으면 주 루트). `runtime.reload { projectId }`(액션 「런타임 환경 다시 읽기」) — 로그인 셸 환경과 모든 디렉터리의 캐시를 잊고, 캐시가 있던 프로젝트와 부른 프로젝트에 `runtime.changed { reason: "reload" }` 를 한 번씩 낸다(프로젝트 범위). 셸은 백그라운드로 곧 다시 돌고, 다음 요청은 그 결과를 기다린다. `runtime.get` 의 `dir` 은 레지스트리와 같은 규칙으로 정규화하고, 프로젝트 루트나 그 루트를 담은 연결 워크트리 안만 받는다(밖이면 invalid params) — 제공자가 호출자가 고른 아무 폴더에서 돌지 않게

### 적용 대상
모든 프로세스 실행은 `runtime` 모듈을 거친다: **내장 터미널, LSP 서버, DAP 어댑터, 실행 구성, 태스크, MCP를 통한 실행, git CLI 실행(훅 · credential helper · ssh · 서명 프로그램 포함 — 13-m2-plan M2-D8)**

### 캐시 · 무효화
- 키: (프로젝트, 디렉터리). 모노레포 하위 폴더별로 다른 버전 가능
- 무효화: `mise.toml` · `.tool-versions` · `.envrc` · `.nvmrc` 등 버전 파일 변경(파일 감시), 사용자 "환경 다시 읽기" 액션
  - 버전 파일(M1-16): Host 가 파일 감시(M1-06)의 `fs.changed` 를 따라가(`pw_runtime::follow_files`) 바뀐 경로에 버전 파일(`pw_runtime::mise::is_runtime_file` — mise 설정 · 조각 · `mise.<env>.toml` · `.tool-versions` · `.nvmrc` 등 언어별 버전 파일)이나 저장소 설정(`.pitwall/*.toml`, `[runtime] provider`)이 있거나 놓친 변경(`rescan`)이면 그 프로젝트의 디렉터리 캐시만 잊고 `runtime.changed { reason: "files" }` 를 한 번 낸다. 로그인 셸 환경과 다른 프로젝트의 캐시는 그대로다. 버스 이벤트를 놓치면(`Lagged`) 모든 디렉터리 캐시를 잊고 캐시가 있던 프로젝트마다 낸다. 실측: 실제 mise 2025.1.0 · 2026.4.3 에서 `mise.toml` 을 고치고 `runtime.changed` 까지 80 ms 안팎(디바운스 75 ms 포함)
  - 보지 않는 것: 창이 감시하지 않는 동안의 변경(감시는 창이 `fs.watch` 를 여는 동안만 산다), 감시 루트 밖의 설정(프로젝트 위 폴더의 `mise.toml`, mise 전역 설정), 개인 전용 설정(`$CONFIG/projects/<slug>/`)의 `[runtime] provider` — 이것들은 「환경 다시 읽기」 로 반영한다
- 런타임 변경 시 `runtime.changed` 이벤트 → 영향받는 LSP 재시작 제안, 새 터미널부터 적용

### 신뢰
- mise 설정은 hook · env 스크립트를 실행할 수 있음 → **신뢰된 프로젝트(F1-7)에서만** 제공자 실행
- 신뢰 전: 로그인 셸 환경만 사용, 상태바에 "런타임 환경 미적용(신뢰 필요)" 표시
- 저장(M1-05, 구현 `pw_core::registry::trust`): `state.db` v2 의 `project_trust`(프로젝트마다 한 행, 프로젝트를 지우면 함께 지워진다). 행이 없으면 **아직 묻지 않음**이고 미신뢰로 다룬다 — v1 의 기존 프로젝트는 행 없이 올라와 다음에 열 때 한 번 묻는다. RPC 는 `project.trust`(read, 모든 role) · `project.setTrust`(write, owner) · `project.claimTrustPrompt`(write, owner). **MCP 툴로 내놓지 않는다**(신뢰는 사람만 바꾼다). `readOnly` · `memory` 에서 쓰기 둘은 `STORAGE_UNAVAILABLE`
- **워크트리는 메인 저장소 프로젝트의 신뢰를 따른다**: 등록되지 않은 워크트리는 해석이 이미 메인 저장소 프로젝트로 연다. 워크트리를 따로 등록한 프로젝트는 그 루트를 메인 체크아웃 쪽으로 옮겨 그곳을 포함하는 등록 루트(해석 2 단계와 같은 규칙)의 프로젝트가 신뢰를 가진다(`ownerId`). 읽기 · 바꾸기 · 묻기 모두 그 프로젝트의 행이다. 메인 저장소가 등록되지 않았으면 자기 신뢰다
- 확인 다이얼로그의 처음 포커스는 [신뢰하지 않음] 이다(2026-10-30) — 뜬 순간 사람이 치던 Enter · Space 한 번으로 신뢰가 되지 않는다. [신뢰] 는 Tab 으로 옮겨 누른다. Esc · 바깥 누르기는 미신뢰다
- 확인 다이얼로그는 **한 번만**: 창은 띄우기 전에 `project.claimTrustPrompt` 를 부르고, 쓰기 트랜잭션 안에서 「묻지 않음」을 「미신뢰」로 바꾼 호출만 `true` 를 받는다 — 같은 프로젝트의 창 여럿(다른 프로세스 포함)이 동시에 열려도 하나만 묻는다. 답하지 않고 닫으면(Esc · 바깥 누르기) 미신뢰로 남고 상태바 항목 · 「이 프로젝트 신뢰…」 액션에서 다시 연다. **확인 창이 뜨기 전에 창이 닫히거나 웹뷰가 다시 로드돼도 같다** — 차례를 잡을 때 이미 미신뢰로 기록됐으므로 다시 묻지 않고 상태바에서 연다. 같은 값으로 바꾸기(이미 미신뢰인데 「신뢰하지 않음」)는 쓰지도 이벤트를 내지도 않는다
- 저장할 수 없는 레지스트리(`project.storage` 가 readOnly · memory)에서는 묻지 않고, 상태바 항목은 누를 수 없는 「런타임 환경 미적용(신뢰를 저장할 수 없음)」 이 되며 신뢰 · 해제 액션은 꺼진다. 저장이 `STORAGE_UNAVAILABLE` 로 거절되면 창이 `project.storage` 를 다시 읽는다
- 신뢰를 바꾸면(`project.changed` 의 `trust`) 앱이 그 신뢰를 쓰는 프로젝트들(신뢰를 가진 프로젝트와 그 신뢰를 따르는 워크트리 프로젝트, `Registry::trust_followers`)의 디렉터리 캐시만 버리고 각각 `runtime.changed`(`reason: trust`)를 낸다(`Runtime::trust_changed`) — 새 터미널부터 제공자 환경이 붙거나 빠진다. 로그인 셸 환경과 다른 프로젝트의 캐시는 그대로다. 수동 「환경 다시 읽기」(`reason: reload`)와 이유로 구분된다. 연결은 `crates/pw-host/src/trust.rs`
- 런타임 캐시 키는 (프로젝트, 디렉터리, **계산할 때 판정한 신뢰**)다. 꺼낼 때마다 지금 신뢰로 키를 만들므로, 신뢰를 가진 프로젝트가 바뀌어(메인 저장소 프로젝트의 등록 · 삭제 · 루트 변경 — 그때는 `trust` 이벤트가 없다) 신뢰가 달라져도 옛 신뢰로 만든 환경을 주지 않는다. 레지스트리 이벤트를 놓치면(`Lagged`) 무엇이 바뀌었는지 모르므로 전역 다시 읽기(`Runtime::reload_all`)를 한다
- mise 자체 신뢰(`mise trust`)가 안 된 경우 안내 + 버튼으로 실행 (사용자 확인 후)

### 미설치 버전
- 제공자가 "설치되지 않은 버전"을 보고하면 알림: [`mise install` 실행] (터미널 탭에서 실행해 출력 표시)

### 원격
- Relay도 같은 `runtime` 모듈 사용 → 원격 머신의 mise/셸 환경 기준

## 6. 원격 연결 구조

상세는 [08-remote-mobile.md](08-remote-mobile.md).
- 원격 머신에 `pitwall-relay`를 SSH 로 설치하고 SSH 채널로 자동 페어링(상주는 사람이 고를 때 · 코드 페어링은 수동 배치 — 18-m7-plan 결정 M7-D2 · D13)
- 연결: 직접(QUIC, LAN/Tailscale) → SSH stdio 순으로 시도. 직접 연결은 Noise(XX — 기기 키)로, SSH stdio 는 ssh 의 암호화 위에서 인증 · 암호화하고, 둘 다 링크 핸드셰이크에서 기기 키를 증명한다(08 「보안 모델」). 중계 서버(Hub)는 두지 않음
- Relay는 상주 데몬이므로 연결이 끊겨도 실행 중 프로세스 · 로그 · 디버그 세션 유지. 판을 올려도 상주는 이어진다 — 상주 단위는 판 독립 진입점(링크 `pitwall-relay-<채널>-current`)을 띄우고 새 판 데몬이 그 링크와 직접 연결 포트를 옛 판에서 넘겨받는다(SSH 링크는 그대로 — 08 「Relay 설치」 5 · 「연결 · 재연결」, 19-v1-plan V1-08)
- 포트 포워딩: 원격 머신 루프백의 웹 서버 등을 이 컴퓨터의 루프백으로 포워딩 — 사람의 브라우저 · 도구용(링크 채널 하나가 TCP 연결 하나, owner 링크만, MCP 툴 없음 — 18-m7-plan M7-22). 디버그 attach 는 포워딩한 포트가 아니라 원격 Host 에서 붙는다
- DB는 원격 머신의 체크아웃이면 Relay에서 직접 연결, 로컬 체크아웃은 SSH 터널 옵션 제공
- 한 프로젝트의 체크아웃이 여러 머신에 있을 수 있고, 커밋은 머신 사이를 origin 없이 직접 건넌다(08 「프로젝트와 체크아웃 (D57)」)

## 7. 보안


- MCP HTTP 서버는 `127.0.0.1`에만 바인드 + 켤 때 만들어 `$STATE/mcp/http-token`(0600)에 두는 Bearer 토큰 필수(「토큰 새로 만들기」 로 바꾼다), `Origin` · `Host` 는 루프백 주소만. 기본 꺼짐(18-m7-plan 결정 M7-D11). 켜지 않으면 MCP 는 네트워크 포트를 열지 않는다(stdio 와 로컬 소켓). 구현은 05-mcp.md 「전송 방식」 의 「Streamable HTTP — 지금 구현」(18-m7-plan M7-25 — `pw_mcp::http`)
- 위험 작업(DB 쓰기, 실행 구성의 임의 커맨드 실행)은 MCP · CLI(`pitwall tool` — 같은 세션 경로) 경유 시 UI 승인 필요 (→ 05-mcp.md). git 쓰기 작업은 MCP 툴로 내놓지 않는다(05-mcp.md 「Git」 표)
- 에이전트(MCP · CLI)의 DB 툴은 사람이 그 프로젝트 탭에서 이번 앱 실행 중에 같은 대상으로 연 연결만 쓴다 — 「연결은 사람이 누를 때만」(06-roadmap.md 결정 D48)의 에이전트 쪽이다. 연 적 없는 연결은 승인(`db_connection_test` 의 「이 연결 열기」)을 지나야 하고, 프로덕션 태그 연결은 기본으로 막는다(05-mcp.md 「DB」 표 아래 「에이전트의 DB 연결」 — 06-roadmap.md 결정 D60)
- `write` 이상의 툴 호출은 감사 행을 먼저 쓰고 못 쓰면 실행하지 않는다(05-mcp.md 「감사 로그」 — 06-roadmap.md 결정 D62)
- Relay ↔ 기기 간 직접 연결은 Noise 인증 · 암호화(SSH 링크는 ssh 위 기기 키 증명), Relay는 Tailscale/LAN 인터페이스에만 바인드(기본)
- RPC 메서드마다 필요 권한(role) 메타데이터 → Relay가 페어링 기기의 role로 검사 (readonly 등 제한 role)
- 파일 RPC(`fs.*`, `crates/pw-fs`)는 프로젝트 루트(활성 워크트리 안의 루트 포함) 안만 다룬다(12-m1-plan.md 결정 M1-D8). 경로는 절대 경로만 받아 레지스트리와 같은 정규화(`pw_core::registry::path::normalize`)를 지난다. 루트는 등록(워크트리면 그 루트를 계산할) 때 확정한 실제 경로이고, 요청마다 지금도 그 실제 경로로 풀리는지 본다 — 루트 폴더를 지우고 같은 이름의 루트 밖 링크를 두면 그 루트는 쓰지 않는다(그 아래 요청은 루트 밖으로 거절, 감시 · 파일 목록도 그 루트를 빼고 본다). **읽기**(읽기 · 목록 · 상태)는 심링크를 끝까지 푼 실제 경로가 루트 안일 때만이다 — 루트 안 심링크는 실제 대상이 루트 안일 때만 따르고, 밖을 가리키는 링크는 목록에 `outside` 로 표시만 하고 따르지 않는다(클론한 저장소의 링크 하나로 디스크를 열지 않게). **쓰기**는 실제 경로가 루트 안일 때만이고, 심링크는 대상 파일을 바꾼다(대상이 없거나 고리인 링크에는 쓰지 않는다). 같은 파일의 「version 확인 → rename」 은 Host 안에서 파일별로 묶여 같은 기대 `version` 의 두 쓰기 중 하나만 성공한다. 판정과 open 사이에 경로가 루트 밖 링크로 바뀌는 읽기 경합은 연 핸들의 실제 경로(macOS `F_GETPATH` · Linux `/proc/self/fd` · Windows `GetFinalPathNameByHandleW`)를 다시 판정해 버린다. 읽기 · 쓰기(쓰기 전에 지금 내용을 읽는다)는 일반 파일만 다룬다 — FIFO · 장치 · 소켓은 열기 전에 거절하고(링크를 따라가지 않고 본다), 그 뒤 바뀌는 경합도 막히지 않게(unix `O_NONBLOCK`) 열어 연 핸들의 종류를 다시 본다(FIFO 는 여는 것부터 쓰는 쪽이 올 때까지 막혀 그 요청을 영영 붙잡는다). 한계: 다른 프로세스의 쓰기와는 묶이지 않고, 판정과 rename 사이에 로컬 프로세스가 경로의 폴더를 루트 밖 링크로 바꾸는 쓰기 경합과 폴더 목록(`read_dir`)의 같은 경합은 막지 않으며(폴더 핸들 기준 `openat` · `renameat` 가 필요하다), 핸들 경로를 얻지 못하는 플랫폼에서는 읽기도 판정만 한다
- 텍스트 검색(`search.text`, `crates/pw-fs` 의 `search` 모듈)도 같은 범위다: 찾는 경로는 `fs.*` 와 같은 판정을 지나고, 걷기는 실제 대상이 루트 안인 심링크만 따라간다(`rg -L` 과 같되 루트 밖 · 풀리지 않는 링크는 잘라 낸다). 연 파일은 핸들의 실제 경로를 다시 판정하고, FIFO 에서 막히지 않게 연다(unix `O_NONBLOCK`). `.git` 안은 숨김 파일을 켜도, 링크나 찾는 경로로 직접 들어가도 찾지 않는다(실제 경로로 판정). ignore · 속성 파일은 그 저장소 꼭대기까지 루트 밖도 읽되 판정에만 쓴다(git · rg 와 같은 동작). 내용은 응답으로 나가지 않는다 — 읽는 것은 저장소 꼭대기까지의 `.gitignore` · `.gitattributes`, 루트 안의 `.ignore`, 그 저장소 git 디렉터리의 `info/exclude` · `info/attributes` 이고 모두 `pw-lang` 의 안전한 읽기(심링크 · 일반 파일 아님 · 1 MiB 초과는 무시)로 읽는다 — 걷기 안의 ignore 파일도 같다(`crates/pw-fs/src/ignore_rules.rs`. `ignore` 크레이트의 걷기는 ignore 파일을 링크를 따라 끝까지 읽어 `.gitignore -> /dev/zero` 링크 하나로 메모리가 끝없이 는다). 목록(`fs.list` 의 `ignored`)과 파일 감시(`fs.watch` 가 감시를 걸 폴더 · 변경을 접을 ignore 된 폴더를 고르는 판정)도 같은 모듈로 판정한다. 저장소 꼭대기 위(홈 폴더 등)의 파일은 읽지 않는다. 사람의 전역 gitignore(`core.excludesFile`)는 `ignore` 크레이트가 사람의 git 설정에서 찾고, 사람 자신의 파일이라 링크는 따르되 일반 파일 · 1 MiB 까지 읽는다. 자원 상한(Readonly · Mobile 기기도 부르는 Read 메서드라 상한이 방어선이다): Host 전체 동시 검색 2개(넘는 요청은 5초까지 차례를 기다리고, 넘으면 「바쁨」 오류) · 검색당 스레드 8개 · 정규식 컴파일 10 MiB · lazy DFA 캐시 스레드당 2 MiB(`regex` 크레이트의 기본값) · 줄 하나의 결과는 미리보기 크기에 비례한다. 검색기는 줄 하나를 통째로 버퍼에 담으므로(`rg` 와 같다) 5 MiB 넘는 파일은 Host 전체에서 2개씩만 찾고 그 줄 버퍼는 파일이 끝나면 버린다 — 긴 줄의 메모리가 2 × 50 MiB 남짓으로 묶인다
- 파일 조작(`fs.create` · `fs.rename` · `fs.copy` · `fs.trash`, `crates/pw-fs/src/ops.rs`, M1-21)은 write 등급(owner 만)이고 MCP 툴이 아니다. 조작은 항목 **자체**에 한다(이름을 바꾸거나 지우는 심링크는 링크가 바뀐다)지만 판정은 실제 대상으로 한다 — 원본이 루트 밖을 가리키는 링크면 거절하고, 대상은 들어갈 폴더를 실제 경로로 풀어 루트 안일 때만 받는다. 프로젝트 루트 자체는 바꾸거나 지울 수 없다. 같은 이름이 있으면 덮지 않고 `CONFLICT` 이며, 확인 뒤에 생긴 이름도 덮지 않도록 마지막 단계가 「없을 때만」 하는 OS 호출이다(`O_EXCL` · `mkdir` · macOS `renamex_np(RENAME_EXCL)` · Linux `renameat2(RENAME_NOREPLACE)` · Windows `MoveFileExW` — 복사는 임시 이름에 다 만든 뒤 그것으로 자리를 잡는다). 복사는 심링크를 따르지 않고 링크로 만들며 특수 파일은 건너뛴다. Finder 에서 들여오는 드롭은 원본이 루트 밖이라 RPC 가 아니라 데스크톱 command(`import_drop`, `apps/desktop/src-tauri/src/drop_import.rs`)로만 한다 — 원본은 그 창의 네이티브 드롭 이벤트가 준 경로뿐이고(웹뷰는 드롭 번호만 넘긴다, 한 번 쓰면 버리고 30초 뒤 버린다) 대상 폴더는 같은 쓰기 규칙이다
- 언어 서버가 돌려준 루트 밖 위치(라이브러리 · 표준 라이브러리 소스, `jdt://`)만 예외로 읽는다(15-m4-plan.md 결정 M4-D13): Host 가 그 응답에서 본 URI 를 이 세션의 읽기 토큰으로 기억하고 `lsp.document.read { token }` 으로만 읽는다 — 실제 경로를 다시 확인하고, 일반 파일만 · 5 MiB 상한 · 쓰기 없음, MCP · 원격 role 로는 열지 않는다. `fs.*` 의 루트 판정은 그대로다
- 확장은 WASM 샌드박스 + 설치 시 승인한 capability만 사용
- 프로젝트 설정의 실행 커맨드는 "신뢰된 프로젝트"에서만 실행 (VS Code Workspace Trust와 유사)
- 언어 서버(`crates/pw-lsp`, 15-m4-plan.md 결정 M4-D8)는 신뢰한 프로젝트에서만 띄운다 — 서버가 빌드 스크립트 · proc-macro · Gradle/Maven 빌드 · 프로젝트의 인터프리터를 돌리기 때문이다. 서버를 띄우는 함수는 신뢰와 실행의 연결 범위를 함께 지난 실행 허가(`LspGrant`)를 받는다. 미신뢰면 tree-sitter 심볼 인덱스 · 구문 강조만 된다
- git(`crates/pw-git`, 13-m2-plan.md 결정 M2-D8): 미신뢰 프로젝트에서는 git CLI 로 읽지 않는다 — 읽는 명령도 저장소 설정의 프로그램을 돌린다(`core.fsmonitor` 는 `git status` 만으로, `filter.<x>.clean` · `process`, `diff.external` · `diff.<x>.textconv`). 그 프로젝트의 읽기는 gix 로만 하고, gix 는 저장소 안의 설정(`.git/config` · `config.worktree` 와 그것이 include 한 파일)에서 프로그램 · 경로를 고르지 않게 연다(사람의 `safe.directory` 와 상관없이). 미신뢰 프로젝트의 읽기는 저장소가 고를 수 있는 프로그램을 하나도 띄우지 않는다 — 사람의 전역 · 시스템 설정에 있는 필터 드라이버도 저장소의 `.gitattributes` 가 고르므로(`filter=lfs` 가 `git lfs install` 이 쓴 `filter.lfs.*` 를 고르는 것처럼) 떼고 읽는다(textconv · fsmonitor 포함). 신뢰하면 git 과 같이 작업 트리 읽기(status · diff)에서 clean · process 필터 드라이버가 돈다(textconv · 외부 diff 는 신뢰해도 쓰지 않는다). 작업 트리 diff 가 서브모듈 안의 변경(`-dirty`)을 볼 때도 서브모듈을 바깥 프로젝트의 신뢰로 연다 — 서브모듈의 설정은 바깥 저장소의 `.git/modules` 안이라 같은 신뢰 영역이다. 바깥이 미신뢰면 git 프로세스 · 설정 · 필터 없이 읽는다. 커밋 메시지 칸에 채우는 `commit.template` 도 경로라 미신뢰 프로젝트는 저장소 안 설정의 값을 쓰지 않고, 사람의 전역 설정의 값이라도 상대 경로는 풀지 않으며 작업 트리 안을 지나는(링크로 가리키는 것 포함) 경로는 읽지 않는다. 신뢰와 상관없이 일반 파일만 비차단으로 열어 읽는다(M2-16). gix 가 git 설치의 설정 파일 위치를 찾으려고 프로세스마다 한 번 `git config` 를 묻는 것은 저장소와 무관하다(`pw_git::repo` 머리 주석). 사람이 누른 쓰기는 신뢰와 상관없이 git CLI 로 돈다 — 터미널에서 `git commit` 을 친 것과 같다(훅 · 필터 포함). 열린 저장소 핸들(`pw_git::Opened`)은 열 때의 신뢰를 들고 있으므로, 핸들을 들고 있는 쪽(감시 · 캐시)은 신뢰가 바뀌면(`ChangeKind::Trust`, `Git::is_current`) 다시 연다
- git 인증(askpass, `crates/pw-git` 의 `write::askpass`, 13-m2-plan.md M2-06): 쓰기 명령의 git · ssh 가 묻는 암호는 `pitwall askpass` 도우미가 앱의 로컬 소켓으로 넘겨 그 프로젝트 탭의 입력 다이얼로그로 묻는다. 소켓은 MCP 소켓과 같은 규칙이다 — 주 인스턴스만 열고, 경로는 단일 인스턴스 키와 `$STATE` 로 정하며, 그 사용자 전용 폴더(0700) · 소켓 0600 · 연결마다 상대 uid 검사. 도우미는 소켓 경로를 다시 계산하지 않고 git 의 환경으로 받고, 질문에는 쓰기 한 번마다 만든 토큰을 붙인다 — 앱은 지금 도는 쓰기의 토큰만 받는다(다른 인스턴스 · 끝난 쓰기의 토큰은 거절). 도우미는 인증을 물을 수 있는 쓰기(원격에 닿는 fetch · pull · push 등)에만 준다 — 계속 · 중단 · 커밋 같은 쓰기의 훅은 도우미를 받지 못해 진짜와 같은 암호 다이얼로그를 띄우지 못한다. 질문을 듣고 답하는 것은 그 프로젝트 탭의 연결뿐이다(연결 범위, `project.state.set` 과 같은 판정 — 다른 프로젝트 탭 · 새 탭 화면 · 설정 · 파일 창은 못 한다). 그 프로젝트를 듣는 탭이 없거나 묻는 도중 닫히면 기다리지 않고 실패한다. 질문의 문장(원격이 정할 수 있다)은 제어 문자 · 양방향 제어 문자를 빼고 길이를 잘라 창에 보낸다. ssh 가 `SSH_ASKPASS_PROMPT` 로 알리는 예 · 아니오(`confirm`) · 알림(`none`)은 그 꼴로 묻고, 도우미가 먼저 끝나면(ssh 가 알림을 거둠) 질문을 닫는다. 답(비밀)은 로그 · Task 진행 · 알림 · 저장 상태 어디에도 남기지 않는다 원격 머신(Relay)에서는 소켓을 따로 열지 않는다 — 도우미 스크립트를 데몬 소켓 옆에 두고, `pitwall-relay askpass` 가 데몬 소켓의 좁은 명령 `askpass` 로 같은 요청(토큰 · 질문)을 넘긴다(`pw_git::write::Askpass::serve_through` · `answer`, `pw_relay::narrow`). 질문은 같은 `git.prompts` 로 링크의 그 프로젝트 탭 연결에만 가고, 끝난 쓰기의 토큰 · 듣는 탭 없음 규칙도 같다. 다이얼로그는 머신 이름을 받으면 그것을 글로 보이고(`AskpassDialog` 의 `machine` — Desktop 의 별명), 질문 글은 Desktop 에서도 같은 규칙(제어 · 양방향 제어 문자를 빼고 512 자에서 자른다 — `askpassText`)으로 다시 걷는다 — Desktop 은 Relay 를 믿지 않는다(메인 판정 M7-P19). 프로젝트 탭은 활성 체크아웃의 연결로 `git.prompts` 를 듣고, 다른 머신이면 그 머신 이름을 다이얼로그에 준다(18-m7-plan M7-11 · M7-11b — `apps/desktop/src/layout/project-window.tsx`). 그 머신의 체크아웃이 활성이 아니면(보내기 대상 등) 그 기능이 그 머신 연결로 따로 듣는다(M7-17 `git/send/send-feature.tsx`) — 아무도 듣지 않으면 원격 git 의 암호 질문은 곧바로 실패한다(18-m7-plan M7-15).
