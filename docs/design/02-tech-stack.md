# 02. 기술 스택

## 1. 결론

| 영역 | 선택 | 비고 |
|---|---|---|
| 앱 셸 | **Tauri 2** | 네이티브 WebView, 작은 번들 · 낮은 메모리 |
| 코어 언어 | **Rust** (tokio) | git/DB/LSP/DAP/PTY/SSH 생태계가 모두 Rust에 존재 |
| UI | **React 19 + TypeScript + Vite** | 가상화 리스트 · 그리드 · 에디터 생태계 |
| UI 상태 | Zustand + TanStack Query | 코어 이벤트 스트림 → 쿼리 캐시 무효화 |
| UI 컴포넌트 | `@develma/ui`(React Aria 기반, 공개 npm) + Tailwind v4 | 11개 앱이 함께 쓰는 디자인 시스템(06-roadmap.md D91). 키보드 접근성, 크기는 가장 촘촘한 `compact`. 옮기는 순서와 남기는 것은 [21-ui-migration.md](21-ui-migration.md), 전체 UI 스택은 [10-ui.md](10-ui.md) §3 |
| 레이아웃(도킹) | dockview | 탭/스플릿/도킹 패널 |
| 에디터 | **CodeMirror 6** | 경량, 뷰어 우선. Monaco 대비 번들 · 메모리 작음 |
| 구문 강조 | 코어: **tree-sitter** + 내장 언어는 네이티브 문법 크레이트를 정적 링크(외부 확장의 문법은 WASM — M8) / UI: 코어가 준 화면 범위의 캡처 구간을 CodeMirror decoration 으로 그린다. Lezer 문법은 쓰지 않는다 | 언어 범위는 tree-sitter 기준. 처음 정한 WASM 문법에서 되돌린 까닭과 잰 값은 [12-m1-plan.md](12-m1-plan.md) M1-D2 |
| Diff 뷰 | @codemirror/merge | side-by-side, inline |
| 터미널 | xterm.js + `portable-pty` | 실행 콘솔/터미널 공용 |
| Git 읽기 | **gitoxide (`gix`)** | log/graph/status/blame/diff를 빠르게 (blame 은 신뢰한 프로젝트에서 git CLI — 13-m2-plan.md 결정 M2-D1 판정) |
| Git 쓰기 | **git CLI** | commit/merge/rebase/checkout/push — 훅, 서명, credential helper 존중 |
| DB | **네이티브 드라이버**: PostgreSQL `tokio-postgres` + `deadpool-postgres`, MySQL/MariaDB `mysql_async`, SQLite `rusqlite`(로컬 저장소와 같은 판), Redis `redis` | 공통 trait + 지원 플래그 위에 드라이버마다 크레이트, 코어는 trait 로만 부른다(아래 「DB 계층: DBX 구조 참고」). TLS 는 rustls(`ring`) + OS 신뢰 저장소, SSH 터널은 시스템 `ssh`. MSSQL(`tiberius`)은 이후, Oracle 등은 JDBC 브리지 확장 검토 — 14-m3-plan.md 결정 M3-D1 ~ D4 · D10 · D11 |
| DB 그리드 | Glide Data Grid (canvas) | 수십만 행 가상 스크롤 |
| SQL 편집 | CodeMirror `@codemirror/lang-sql` + 스키마 기반 자동완성 | |
| 디버깅 | **DAP 클라이언트** (Rust 구현) | js-debug, debugpy, codelldb, delve, java-debug |
| 코드 인텔리전스 | **LSP 클라이언트** (`async-lsp` / `lsp-types`) | 서버 자동 설치 관리자 포함 |
| 파일 검색 | `ignore` + `frizbee`(퍼지, MIT) | .gitignore 존중. `nucleo` 는 MPL-2.0 이라 쓰지 않는다(아래 「라이선스 검사」 행) |
| 텍스트 검색 | `grep-searcher`/`grep-regex` (ripgrep 라이브러리) | |
| 심볼 인덱스 | tree-sitter tags(`tags.scm`) → 메모리 색인 + `frizbee` 퍼지 | LSP 미기동/미지원 언어 폴백. 디스크 캐시는 첫 판에 없다(15-m4-plan.md M4-15 — 측정 뒤 필요하면 M4-19 가 제안) |
| 파일 감시 | `notify` (+ debounce) | |
| 파일 위치 | **XDG Base Directory** (`etcetera` 크레이트, macOS도 XDG) | 03 §5-0 |
| 언어 판별 | **GitHub Linguist** 데이터(`languages.yml` · `heuristics.yml` 등) → 빌드 시 내장 테이블 | 07 §4.3 |
| LSP/DAP 설치 정보 | **Mason registry** (`package.yaml`, purl 기반) + 자체 설치기 | 07 §4.4 |
| 런타임 환경 | **mise** 연동(CLI 호출 · JSON 출력) 우선, direnv/asdf/로그인 셸 대체 | 필수 의존 아님 (03 §5-1) |
| 저장소 개발 도구 버전 | `mise.toml` (Rust · Node · pnpm 고정) | 워크트리 · CI · 에이전트 간 동일 버전 |
| 로컬 저장소 | SQLite (`rusqlite`) + TOML 설정 파일 | |
| 비밀 | `keyring` (macOS Keychain / Windows Credential / Secret Service) | |
| 원격 | **Pitwall Relay 데몬** + 연결 계층 `pw-link` (QUIC `quinn`, Noise `snow`, 코드 페어링 PAKE `spake2`, mDNS) | 직접 연결(LAN/Tailscale) → SSH(시스템 `ssh` — 08 「Relay 설치」, DB 터널도 같다: 14-m3-plan.md 결정 M3-D11) 대체. 중계 서버 없음 (08 참고). SSH 구현은 M7 이 Relay 를 만들 때 다시 판정할 수 있다 |
| 모바일 | (보류) React Native (Expo) 후보 | D13 — 로드맵 제외 |
| 라이선스 검사 | `cargo-deny`, `pnpm licenses list`(npm, `scripts/licenses.mjs`) | MIT 프로젝트 — 허용형 라이선스만. MPL-2.0 은 Tauri 전이 의존성에 한해 크레이트 단위 예외(수정 없이 사용, `deny.toml` `[[licenses.exceptions]]`). CC0-1.0(퍼블릭 도메인 헌정, 의무 없음)은 파일 감시 `notify` 에 한해 같은 방식의 크레이트 단위 예외. BSL-1.0(Boost, 허용형 · 바이너리 배포에 고지 의무 없음)은 클립보드 플러그인의 Windows 전용 전이 의존성(`clipboard-win` · `error-code`)에 한해 같은 방식의 크레이트 단위 예외 — 전역 허용 목록에는 넣지 않는다. CDLA-Permissive-2.0(데이터용 허용형)은 자동 업데이트(`tauri-plugin-updater` → `reqwest` → `rustls-platform-verifier`)가 끌어오는 `webpki-root-certs` 에 한해 같은 방식의 크레이트 단위 예외 — wasm32 전용 의존성이라 배포하는 3 OS 바이너리에 들어가지 않는다(`cargo tree -e normal -i webpki-root-certs --target <배포 타깃>` 이 비어 있다). 배포 타깃의 그래프에 들어오면 예외를 걷고 다시 판단한다. DB 드라이버의 두 예외(14-m3-plan.md 결정 M3-D14)도 같은 크레이트 단위다 — BSL-1.0 은 Redis 드라이버(`redis`)가 기능과 상관없이 늘 끌어오는 `xxhash-rust` 에 한해, CDLA-Permissive-2.0 은 MySQL 드라이버(`mysql_async` 의 rustls 기능)가 무조건 끌어오는 `webpki-roots` 에 한해. 둘 다 배포 바이너리에 들어간다 — `webpki-roots` 는 링크되지만 그 루트 데이터는 쓰지 않는다(내장 루트를 늘 끄고 OS 신뢰 저장소의 루트만 넣는다, 시험이 지킨다). npm 도 dev 전용 패키지에 한해 패키지 단위 예외(이유 필수, prod 에 나타나면 실패, `licenses/npm-exceptions.toml`). 배포물에 싣는 자리: 고지 `THIRD_PARTY_NOTICES.md` 와 `LICENSE` 는 앱 번들(`tauri.conf.json` 의 `bundle.resources` — macOS 는 `Contents/Resources/`)과 GitHub Release 자산 둘에 나간다(`crates/pw-release/tests/workflow.rs` 가 지킨다). 앱 안에서 여는 메뉴는 아직 없다(v1.0 뒤) |
| 확장 런타임 | `wasmtime` (WASM Component Model, WIT) | 권한 기반 샌드박스 (07 참고) |
| 테마 | 디자인 토큰 → CSS 변수, VS Code 테마 import | |
| UI 언어(i18n) | **Fluent** (`fluent-rs` / `@fluent/bundle`) | 코어 · 데스크톱 공용 리소스 |
| 문법 | 내장 언어는 tree-sitter 문법을 **앱에 네이티브로 링크**, 외부 확장의 언어는 **WASM으로 동적 로드**(M8) | 언어 추가를 확장으로. 내장을 WASM 으로 올리면 유휴 메모리가 결정 M1-D2 의 상한을 넘었다 |
| RPC | 자체 JSON-RPC 2.0 (serde) over Tauri IPC / stdio / WebSocket | 타입은 `ts-rs`/`specta`로 TS 생성 |
| MCP | **`rmcp`** (공식 Rust MCP SDK) | stdio + Streamable HTTP(HTTP 는 M7 — 06-roadmap.md 결정 D59) |
| 패키징 | Tauri bundler (dmg/msi/AppImage/deb), 자동 업데이트 plugin-updater | |
| 단일 인스턴스 | tauri-plugin-single-instance + deep-link | 파일 열기 → 기존 인스턴스로 전달 |
| 테스트 | Rust: cargo-nextest, insta / UI: Vitest, Playwright | |

## 2. 주요 결정과 근거

### 2.1 Tauri vs Electron vs 네이티브(GPUI 등)

| | Tauri 2 | Electron | GPUI(Zed) / 네이티브 |
|---|---|---|---|
| 메모리/번들 | ◎ (수십 MB) | △ (Chromium 포함) | ◎ |
| UI 생산성 | ◎ (웹) | ◎ (웹) | △ (생태계 작음, 직접 구현 많음) |
| 렌더링 일관성 | △ (OS WebView 차이, 특히 Linux WebKitGTK) | ◎ | ◎ |
| 시스템 작업(git/pty/ssh) | ◎ Rust | ○ Node 네이티브 모듈 | ◎ |

- "IntelliJ보다 가볍게"가 핵심 목표 → Electron 제외. 같은 이유로 VS Code 확장 · Code 포크로 옮기지 않는다(06-roadmap.md 결정 D56)
- GPUI는 성능은 최상이지만 DB 그리드 · git 그래프 · 폼 UI 등 구현량이 너무 큼
- **리스크**: Linux WebKitGTK 성능. 대응 → 무거운 뷰(그래프, 그리드)는 canvas 렌더링, 가상화 필수.
  최악의 경우 코어가 헤드리스이므로 UI만 Electron으로 교체 가능 (아키텍처상 보험).

### 2.2 에디터: CodeMirror 6 vs Monaco
- Monaco는 VS Code 수준 기능이지만 무겁고(수 MB, 워커 다수) 다중 인스턴스에 약함
- 편집 수준은 **L2 + 멀티 커서**로 결정 (D7) — CodeMirror 6이 자동완성 · 멀티 커서(`allowMultipleSelections`, 사각 선택)를 기본 지원하므로 충분 → CodeMirror 6
- LSP 기능(hover, go-to-def, diagnostics, completion)은 코어의 LSP 클라이언트 결과를 CodeMirror 확장으로 연결

### 2.3 Git: gitoxide + git CLI 하이브리드
- 그래프 · 로그 필터 · blame · diff는 대량 데이터 → in-process `gix`로 빠르게, 스트리밍. 예외로 blame 은 gix 가 파일 안에서 옮긴 줄을 찾지 못해 신뢰한 프로젝트에서 `git blame --incremental` 의 출력을 받는 대로 스트림한다(13-m2-plan.md 결정 M2-D1 판정 — 미신뢰 프로젝트는 gix)
- 쓰기 작업은 사용자 환경 그대로 동작해야 함 (pre-commit 훅, GPG/SSH 서명, credential helper, LFS)
  → `git` CLI 호출이 가장 안전. `libgit2`는 훅/서명 미지원 문제가 있어 제외
- 필요 시스템 요구사항: git ≥ 2.40

### 2.4 코드 인텔리전스: LSP + tree-sitter, 자체 인덱서 없음
- IntelliJ PSI 수준 인덱서는 비목표
- 1차: 언어별 LSP (rust-analyzer, tsserver/vtsls, pyright/basedpyright, gopls, jdtls, kotlin-lsp 등)
- 2차(폴백/즉시성): tree-sitter tags로 만든 심볼 인덱스 — LSP 기동 전에도 "심볼로 이동" 가능
- LSP · DAP · 포매터 설치 정보는 **Mason registry**를 데이터로 사용, 설치는 자체 설치기 → `$DATA/tools/` (07 §4.4)
- 파일 언어 판별은 **GitHub Linguist** 데이터 (07 §4.3)

### 2.5 디버깅: DAP
- 언어별 디버거를 직접 구현하지 않고 Debug Adapter Protocol만 구현
- 기본 번들 어댑터(06-roadmap.md 결정 D65 — 17-m6-plan 결정 M6-D2): `codelldb`(Rust) · `js-debug-adapter`(JavaScript/TypeScript — Node 만, 브라우저 디버깅은 뒤로) · `debugpy`(Python) · `java-debug-adapter`(Java — jdtls 플러그인, attach 만). Kotlin 은 같은 JDWP attach 로 확인만 하고 보장하지 않는다. `delve`(Go) 등 그 밖은 사람이 `[dap.<id>] path` 로 이미 설치한 어댑터를 쓴다(`golang` purl 설치기가 없다). 어댑터 정의 · 해석(`[dap.<id>] path` 포함) · 설치기는 있다(17-m6-plan M6-16), 디버그 세션 · 브레이크포인트 저장은 `pw-debug` 에 있다(M6-17), 번들 정의(내장 언어 확장 넷)와 고정 해시 · 실 어댑터 시험 `dap-live` 는 M6-19 가 더했다. java-debug 는 상류 jar 가 아니라 서버 소켓을 127.0.0.1 에만 묶도록 클래스 하나를 고친 jar 를 설치한다(06 결정 D71 — `crates/pw-tools/patches/java-debug/`). Node 의 attach(`node --inspect` 의 포트)는 M6-19b 가 고쳤다 — js-debug 는 DAP 명령 이름이 아니라 인자의 `request` 로 attach 기본값을 고르므로 정의의 틀이 `request` 를 싣는다. debugpy 는 `python -m debugpy --listen` 으로 띄운 대상에도 붙는다 — 구성의 `[debug] connect` 면 어댑터를 띄우지 않고 대상이 띄운 어댑터의 loopback 포트에 바로 붙는다(정의의 `attach_connect`, 상대를 믿지 않는다 — 17-m6-plan M6-19b)

### 2.6 RPC 계약 우선
- 코어 API는 Rust 타입으로 정의 → `specta`로 TS 타입 생성, MCP 툴 스키마도 같은 타입에서 `schemars`로 생성
- 하나의 정의에서 UI · MCP · 원격 프로토콜이 파생됨 → 불일치 방지

### 2.7 DB 계층: DBX 구조 참고

[DBX](https://github.com/t8y2/dbx)(Apache-2.0, Tauri 2 + Vue 3 + CodeMirror 6)는 Pitwall과 스택이 거의 같은 DB 클라이언트다. Apache-2.0은 MIT 프로젝트에서 차용 가능(라이선스 · NOTICE 고지, 변경 표기 필요). DBX 의 드라이버는 PG `tokio-postgres` + `deadpool-postgres`, MySQL `mysql_async`(둘 다 포크 패치), SQLite `rusqlite`, Redis `redis`, MSSQL `tiberius` 이고 sqlx 는 쓰지 않는다. 공통 드라이버 trait 는 없고 연결 종류의 enum 을 연산마다 분기한다.

Pitwall 의 선택과 DBX 에서 가져오는 것(14-m3-plan.md 결정 M3-D1 ~ D5 · D10 · D11 · D15):

- **드라이버는 네이티브**(「결론」 표의 DB 행) — 결과를 서버 커서에서 credit 만큼 읽고(PG 포털 · MySQL 결과 집합 스트리밍) PG 를 와이어 CancelRequest 로 취소하려면 프로토콜에 가까운 드라이버가 맞는다. crates.io 공개판만 쓴다(포크 git 은 `deny.toml` 이 거절한다). SQLite 는 로컬 저장소가 이미 쓰는 `rusqlite` 다 — `sqlx-sqlite` 는 그 판의 `libsqlite3-sys` 와 한 빌드에 들어가지 못한다(`links = "sqlite3"`)
- **공통 trait + 지원 플래그**, 드라이버마다 크레이트, 코어는 trait 로만 부른다. trait 의 입출력은 `pw-db-types` 의 serde 타입이라 프로세스 밖 구현(JDBC 브리지 F6-3b, 외부 확장 — 07 「확장 단위와 계층」)이 같은 trait 를 프록시로 구현할 수 있다
- **SQLite 는 메인 Host 안**에서 연다 — 연결마다 블로킹 스레드 하나, `busy_timeout`, 취소는 `interrupt`. 확장 로드는 늘 끈다. 별도 워커 프로세스를 두지 않는다(DBX 의 `dbx-sqlite-worker` 는 SSH 원격 호스트의 파일을 읽으려고 원격에 올리는 바이너리다 — Pitwall 의 원격 파일은 Relay 가 그 머신에서 연다, 08)
- **SSH 터널은 시스템 `ssh -L`** — 사람의 `~/.ssh/config` · 에이전트 · ProxyJump · known_hosts 를 그대로 쓴다(Relay 설치와 같은 원칙, 08). 인증 질문은 git 과 같은 askpass. DBX 는 in-process `russh` 다
- **TLS 루트는 OS 신뢰 저장소** — PG 와 Redis 는 `rustls-platform-verifier`(Redis 는 크레이트의 TLS 기능 대신 Pitwall 이 `tokio-rustls` 스트림을 만들어 연결에 넘긴다), MySQL 은 `mysql_async` 가 verifier 를 받지 못해 드라이버의 내장 루트를 끄고 `rustls-native-certs` 로 읽은 OS 루트만 넣는다. `sslmode` 는 libpq 뜻 그대로
- **DBX 에서 코드를 옮기는 것**은 둘이다 — SQL 위험도 분류의 AST 부분과 그 시험(`dbx-sql-core` 의 `sql_risk.rs`, 결함을 고쳐서), Redis 명령의 허용 목록 분류(`dbx-driver-redis` 의 `classify_command`). 옮길 때 `licenses/vendored.md` 와 `THIRD_PARTY_NOTICES.md` 에 기록한다(CONTRIBUTING.md 「의존성과 라이선스」). 나머지(크레이트 분할 · 실행 예산과 취소 · 스키마 탐색 질의 방식 · 큰 셀 처리)는 방식만 참고한다

| Pitwall | 대응하는 DBX 크레이트 | 역할 |
|---|---|---|
| `pw-db-types` | `dbx-types` | 연결 설정 · 값(`DbValue` — JS 안전 정수 · 문자열 decimal 등, 14 결정 M3-D8) · 결과 · 메타데이터 공용 타입 |
| `pw-db-sql` | `dbx-sql-core` · `dbx-sql-data`(DBX 는 넷으로 나눴다) | SQL 파싱(`sqlparser`), 방언, **위험도 분류**, 문장 나누기, 그리드 편집 DML 생성 — 한 크레이트 안의 모듈 |
| `pw-db-driver` | `dbx-driver-support`(공통 trait 는 DBX 에 없다) | 공통 trait · 지원 플래그, 실행 예산(타임아웃) · 취소, TLS 설정, SSH 터널(시스템 `ssh`) |
| `pw-db-driver-{pg,mysql,sqlite,redis}` | `dbx-driver-*`(SQLite 전용 크레이트는 DBX 에 없다) | 드라이버별 구현 (드라이버마다 크레이트 분리 → 빌드 · 의존성 · 라이선스 예외 격리) |
| `pw-db` | `dbx-core`(크기 · 범위는 비교 대상이 아니다) | 연결 관리 · 세션, 쿼리 실행/스트리밍, 실행 관문(연결 범위 · 위험도 등급 · read-only), 스키마 캐시 |
| (P2) JDBC 브리지 확장 | `dbx-driver-agent`, `agents/` | 별도 JVM 프로세스 + 드라이버 jar 설치 — 공통 trait 를 프로세스 밖에서 구현한다 |

DBX 도 MCP 서버(`dbx-mcp`)와 CLI 를 같은 코어 위에 둔다 — Pitwall 의 헤드리스 Host 원칙과 같다. 다만 Pitwall 은 위험도 판정 경로가 하나다(Host 의 분류를 UI · MCP 가 RPC 로 함께 쓴다 — DBX 는 Rust 와 TS 에 분류기가 따로 있고 CLI 는 MCP 정책과 다른 쓰기 판정을 쓴다).

## 3. 지원 플랫폼 — macOS 우선

| 플랫폼 | 등급 | 내용 |
|---|---|---|
| **macOS** (Apple Silicon 우선, x64) | **Tier 1** | 개발 · QA 기준 플랫폼. 서명 · 공증(notarization), Homebrew cask(v1.0 뒤 — 아래 §3-1 「macOS」), 유니버설 바이너리. 지원 하한 **macOS 14**(Sonoma — `tauri.conf.json` 의 `bundle.macOS.minimumSystemVersion`, 그보다 낮으면 설치 단계에서 막힌다). 이 하한은 시험해서 정한 값이 아니다 — 실기 · 측정은 macOS 27 에서만 했고, 앱 화면이 시스템 WebKit 위에서 돌아 오래된 판에서 조용히 깨지는 것을 막으려고 최근 판으로 잡았다(2026-12-16, 사람 — 19-v1-plan 「그 뒤 — 사람이 할 것」) |
| Linux (x64/arm64, AppImage/deb/rpm) | Tier 2 | CI 빌드 + 스모크 테스트, WebKitGTK 성능 검증 |
| Windows (x64/arm64, msi) | Tier 2 | CI 빌드 + 스모크 테스트, WebView2 |
| Relay (원격) | Linux x64/arm64(musl 정적) Tier 1, macOS Tier 1(arm64 · x64 아키텍처별 바이너리 — 유니버설 아님, 18-m7-plan 결정 M7-D4), Windows 원격은 이후(08 「제약」, 18-m7-plan 결정 M7-D4) | 원격 서버는 대부분 Linux이므로 Relay는 Linux도 1급 |
| 모바일 | 보류 | |

macOS 우선 항목:
- 네이티브 메뉴바, `⌘` 단축키 체계, 전체화면/탭 창, Keychain
- Finder 연동: "Pitwall로 열기" 빠른 동작(Quick Action), Dock 아이콘에 파일 드롭, `open -a Pitwall <path>`
- 외부 도구 감지: `/Applications`, JetBrains Toolbox 경로, `mdfind`로 번들 ID 검색
- 플랫폼 의존 코드는 `pw-platform` 크레이트에 격리 → 다른 OS 지원 시 구현만 추가

## 3-1. 배포 · 업데이트 (D21)

| 항목 | 결정 |
|---|---|
| 배포 위치 | **GitHub Releases** (설치 파일 + 그 릴리스의 업데이트 매니페스트 `latest.json`) |
| 자동 업데이트 | Tauri `plugin-updater` (서명된 업데이트 패키지 검증). 서명에 실린 버전이 매니페스트의 버전과 다르면 거절한다(`requireSignedVersion` — 옛 릴리스의 서명된 패키지에 높은 버전을 붙인 매니페스트로 되돌리지 못하게). 시작할 때 조용히 확인(새 버전이 있을 때만 묻는다) + 메뉴 「업데이트 확인…」. 시작 확인은 release 빌드가 기본 `$DATA` 로 떴고 전역 설정 `[update] check_on_startup`(내장 기본값 `true`)이 켜져 있을 때만 한다 — 개발 · 측정 · 시험 실행은 네트워크에 나가지 않는다. 찾은 버전은 「나중에」 를 골라도 메뉴 항목의 글자에 남는다. **받기와 서명 확인은 앱이 도는 중에, 설치는 앱이 끝날 때**(`RunEvent::Exit`) 한다 — 앱이 자기 실행 파일을 git 의 암호 도우미로 다시 띄우므로 도는 중에 바꿔 끼우면 옛 앱이 새 버전의 도우미와 말한다. 화면에는 실패한 까닭을 나눈 문장만 보이고 오류 원문은 로그에 남긴다. 끝날 때의 설치가 실패하면 다음에 뜬 앱이 알린다 |
| 첫 판 · 출시 범위 | 첫 판은 **`0.1.0`** 이고, preview 를 먼저 내지 않고 stable `v0.1.0` 을 바로 낸다(2026-12-21, 사람 — 2026-12-16 의 「첫 stable `1.0.0`, 그 앞에 preview `1.0.0-preview.1`」 을 바꿨다, 19-v1-plan 「그 뒤 — 사람이 할 것」). v0.1.0 Release 에는 macOS · Windows(미서명 MSI) · Linux(AppImage · deb · rpm) 자산이 **함께 나가지만 정식 지원은 macOS 뿐이다** — Linux · Windows 는 「함께 나가지만 정식 지원 아님」(§3 의 Tier 2 그대로, 릴리스 노트 `docs/release-notes/v0.1.0.md` 에도 적는다). 이유: 워크플로 · 매니페스트가 이미 세 OS 를 시험하고, macOS 만 내려면 updater 매니페스트에서 Linux · Windows 키를 뺐다가 그 OS 의 설치본이 생길 때 다시 넣어야 한다(2026-12-16, 사람 — 19-v1-plan 「그 뒤 — 사람이 할 것」). 다음 판은 `0.2.0`(2026-12-26, 사람) — 범위는 같고, `0.1.0` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.2.0.md`). 첫 preview 는 `0.3.0-preview.1`(2026-12-26) — preview 는 사람에게 묻지 않고 내고, stable 은 매번 묻는다(2026-12-26, 사람). 그다음 stable 은 `0.3.0` 이고 `0.2.0` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.3.0.md`). 다음 stable 은 `0.4.0` 이고 `0.3.0` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.4.0.md`). 그다음 stable 은 `0.5.0` 이고 `0.4.0` · `0.4.1` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.5.0.md`). `0.5.1` 과 `0.5.2` 는 그 고침 판이다. 그다음 stable 은 `0.6.0` 이고 `0.5.0` ~ `0.5.2` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.6.0.md`). 그다음 stable 은 `0.7.0` 이고 `0.6.0` 의 자료를 그대로 연다(릴리스 노트 `docs/release-notes/v0.7.0.md`). `0.4.1` 은 전체 화면인 창을 닫으면 앱이 끝나던 문제 하나만 고친다(2026-12-27, 사람, 릴리스 노트 `docs/release-notes/v0.4.1.md`) |
| 채널 | **stable / preview** 2개 — preview는 태그 `vX.Y.Z-preview.N`, 설정에서 선택(전역 `settings.toml` 의 `[update] channel`, 내장 기본값 `"stable"`). 화면은 「정식 / 시험」(영어 Stable / Preview)으로 부른다. 채널을 바꾸면 앞 채널에서 받아 둔 업데이트를 버린다 — 되돌린 뒤 앱을 껐는데 시험 버전이 설치되지 않게(묻고 받는 사이에 바꾼 것과 파일을 고친 것도 같다). 버전을 내리지는 않는다 — 낮은 버전이 새 자료를 열지 못할 수 있다 |
| 매니페스트 위치 | 릴리스마다 **그 릴리스의 자산**으로 `latest.json` 하나. stable 앱은 `releases/latest/download/latest.json`(GitHub 가 prerelease · draft 를 건너뛴다), preview 앱은 GitHub REST API 의 릴리스 목록에서 `latest.json` 을 가진 가장 높은 버전(stable 포함)의 것을 읽는다. 이유: preview 릴리스가 stable 매니페스트를 덮어쓸 자리가 구조적으로 없고, gh-pages 브랜치나 상설 릴리스 같은 저장소 인프라를 새로 두지 않는다. 대가: preview 확인은 GitHub API 의 인증 없는 한도(IP 당 시간당 60회)를 쓴다 — 넘으면 그 확인만 실패한다 |
| 버전 원천 | **소스**(워크스페이스 `Cargo.toml` 의 `version`). 태그는 그 커밋의 소스 버전과 같아야 하고 다르면 워크플로가 실패한다. 이유: 태그에서 버전을 써 넣으면 `CARGO_PKG_VERSION`(로그 · 확장 엔진 버전 · 진단)과 번들 버전이 갈리거나 CI 가 소스를 고쳐야 한다. 같은 커밋을 로컬에서 빌드해도 같은 버전이 나온다. 대가: 릴리스마다 버전을 올리는 커밋이 하나 필요하다 |
| macOS | **Apple Developer 계정**(연 $99)으로 서명 · 공증, **유니버설** dmg(앱과 dmg 를 각각 공증 · staple) + updater 패키지(`.app.tar.gz`, 두 아키텍처 키가 함께 쓴다), Homebrew cask 제공은 v1.0 뒤 — 첫 stable 의 dmg 주소가 생긴 뒤(cask 는 외부 저장소 — homebrew-cask 또는 자기 tap — 라 사람의 계정이 든다, 2026-12-16) |
| Windows | 코드 서명: v0.1.0 은 미서명(SmartScreen 안내 — 릴리스 노트). 서명은 정식 지원 때 결정. msi 만 낸다. MSI 버전은 prerelease 를 숫자로만 받아 preview 의 N 을 넷째 칸에 둔다(`0.1.0-preview.2` → `0.1.0.2`) |
| Linux | AppImage(자동 업데이트) / deb / rpm. **preview 는 AppImage 만, deb · rpm 은 stable 만** — 이유: 패키지 관리자(dpkg · rpm)가 `X.Y.Z-preview.N` 을 `X.Y.Z` 보다 높게 정렬해 preview 패키지에서 같은 X.Y.Z 의 stable 로 올라가지 못한다(rpm 은 Version 에 `-` 도 받지 않는다). preview 를 쓰는 Linux 사용자는 자동 업데이트되는 AppImage 를 쓴다. 매니페스트 키는 `linux-x86_64-appimage` 다 — 맨 `linux-x86_64` 를 쓰면 deb · rpm 설치본이 AppImage 를 받아 설치하려 든다. deb · rpm 설치본의 「업데이트 확인…」 은 패키지 관리자 안내를 띄운다 |
| Relay | Desktop과 같은 릴리스에 musl 정적 바이너리 · 서명 매니페스트 포함 (버전 정확히 일치, 08). Desktop 이 받아 검증한 뒤 SSH 로 올린다(18-m7-plan 결정 M7-D5) |
| 빌드 | GitHub Actions(`.github/workflows/release.yml`): 태그 푸시 → plan(태그 = 소스 버전, 태그 커밋이 main 의 조상) → 3개 OS 빌드 · 서명 · 공증 → updater 재서명(운영 키) → 매니페스트 → draft Release 에 자산을 다 올리고 이름 · 크기를 대조한 뒤 공개. 그 밖의 트리거(릴리스 파이프라인을 바꾼 PR, `workflow_dispatch`)는 **dry-run** — 같은 빌드와 Apple 서명 · 공증을 하고, 아티팩트로는 체크섬 · 검증 로그 · `latest.json` 같은 글만 남긴다(공개 저장소의 아티팩트는 누구나 받을 수 있어 서명된 바이너리를 올리지 않는다). 태그를 골라 `workflow_dispatch` 해도 dry-run 이다(공개 판정은 이벤트까지 본다). updater 서명은 build 잡이 늘 일회용 키로 하고, 공개 실행에서만 별도 잡(`sign-updater`)이 운영 키로 다시 서명한다 — 운영 updater 키 Secret 을 참조하는 잡은 그 하나뿐이고 그 잡은 저장소 코드를 돌리지 않는다. 이유: Secret 을 참조하는 잡의 runner 에는 값이 내려가 같은 잡의 PR 코드가 읽어 낼 수 있고, updater 키는 바꿀 수 없다. GitHub Environment 로 가두는 방법은 Secret 을 사람이 다시 넣어야 해서 쓰지 않았다. Release 를 쓰는 권한은 tag push 에서만 도는 잡에만 있다. 절차는 `CONTRIBUTING.md` 「릴리스」 |

## 4. 레포 구조 (예정)

```
pitwall/
├─ apps/
│  ├─ desktop/           # Tauri 앱 (src-tauri + React UI)
│  ├─ relay/             # pitwall-relay: 헤드리스 코어 데몬 (원격 설치용 겸 MCP 서버)
│  └─ (mobile/)          # 보류
├─ crates/
│  ├─ pw-core/           # 프로젝트/워크스페이스, 이벤트 버스, 설정
│  ├─ pw-host/           # Host 조립: 기능 크레이트의 메서드 등록 · 부품(비밀 저장소 · askpass · 열기 요청) — Desktop 과 Relay 가 같이 쓴다(18-m7-plan M7-01)
│  ├─ pw-rpc/            # RPC 타입/프로토콜, transport(IPC/stdio/ws)
│  ├─ pw-rpc-gen/        # RPC 선언 → TS 타입 · JSON Schema 생성기 (`mise run gen`, 출력은 packages/rpc-client)
│  ├─ pw-diag/           # 로그(tracing, 구성요소별 회전 파일) · 진단 정보 · 패닉 훅 (03 「로그 · 진단 (D22)」)
│  ├─ pw-perf/           # 콜드 스타트 · 유휴 메모리 측정 하네스 (`mise run perf`, 06 「성능 목표 (검증 기준)」)
│  ├─ pw-fs/             # 파일 트리, 감시, 검색
│  ├─ pw-git/            # gix 읽기 + CLI 쓰기
│  ├─ pw-db*/            # pw-db, pw-db-types, pw-db-sql, pw-db-driver(-pg/-mysql/-sqlite/-redis) (§2.7)
│  ├─ pw-flow/           # 흐름: 쿼리와 명령을 이어 돌리기. 파일 형식 · 검사 · 저장한 쿼리 · 실행(25-flow-plan.md)
│  ├─ pw-http/           # .http 요청 파일 — 파싱 · 환경 파일 · 변수 · 보내기(19-v1-plan V1-26)
│  ├─ pw-redact/         # 글에서 비밀 값 가리기(퍼센트 · JSON · base64 꼴, 6글자 미만은 두기) — `.http` 실행기(pw-http, 19-v1-plan V1-26)와 DB 드라이버 오류(pw-db-driver `redact`, V1-19)가 같이 쓴다
│  ├─ pw-lsp/            # LSP 클라이언트, 서버 관리자
│  ├─ pw-dap/            # DAP 클라이언트: 어댑터 프로세스 · 연결(stdio, 소켓 경로 — 0700 폴더의 unix 소켓 · named pipe, TCP 는 127.0.0.1 만) · 메시지 타입(직접 정의) · 세션 나무(역요청 runInTerminal · startDebugging) — 17-m6-plan M6-15
│  ├─ pw-debug/          # Host 의 디버그: 디버그 세션 = 실행 하나(실행 관리자의 종류 `debug` — runInTerminal 은 그 실행의 PTY), 실행 구성 `[debug]` → 어댑터 해석 · 요청 틀, 브레이크포인트 저장(`$DATA/projects/<id>/breakpoints.json`), `debug.*` RPC — 17-m6-plan M6-17
│  ├─ pw-wire/           # LSP · DAP 공용 `Content-Length` 틀: 머리 8 KiB · 본문 64 MiB 상한, 넘으면 그 프로세스를 죽인다(17-m6-plan 메인 판정 M6-P7)
│  ├─ pw-runtime/        # 런타임 제공자 (mise · direnv · asdf · 로그인 셸), (프로젝트, 디렉터리)별 env 캐시 — 지금은 로그인 셸 환경만(03 §5-1)
│  ├─ pw-open-with/      # 외부 도구로 열기: 도구 목록(확장 + 전역 설정) · 기본 도구 · 셸 없는 실행 (04 F8)
│  ├─ pw-run/            # 실행 구성, 프로세스/PTY 관리, 태스크 감지 — 지금은 터미널 PTY 세션(M1-08) · 실행 구성(17-m6-plan M6-01) · 파일만 읽는 태스크 감지(M6-04) · 프로세스를 띄우는 태스크 감지(mise tasks · gradle · maven — M6-05)
│  ├─ pw-spawn/          # 자식 프로세스를 띄우는(fork) 전용 장수 스레드 — Linux `PR_SET_PDEATHSIG` 는 fork 한 스레드에 묶인다(pw-lsp 의 언어 서버 · pw-db-driver 의 ssh 터널, M3-11). pw-platform 과 따로 둔 까닭: 드라이버 계약 크레이트도 쓰므로 의존을 가볍게(tokio · tracing 만)
│  ├─ pw-lang/           # 언어 판별 (Linguist 데이터 테이블, .gitattributes, 모드라인)
│  ├─ pw-syntax/         # 구문 분석 서비스: tree-sitter + 네이티브 내장 문법(WASM 문법은 `wasm` 기능), 문서 세션 · 강조 구간 RPC(`syntax.*`)
│  ├─ pw-tools/          # Mason registry 읽기 · 도구 설치기 (LSP/DAP/포매터)
│  ├─ pw-index/          # tree-sitter 심볼 인덱스
│  ├─ pw-link/           # 기기 키 · 페어링 · Noise 세션 · 전송(QUIC/SSH) · Tailscale 검색
│  ├─ pw-relay/          # Relay 데몬, 기기별 권한, SSH 설치 부트스트랩
│  ├─ pw-remote/         # Desktop 의 원격 호스트 목록 · 연결 상태 기계 · 연결 로그 · `remote.*` RPC(실제 SSH 는 기능 `ssh` — 앱만)
│  ├─ pw-ext/            # 확장 로더, 매니페스트, wasmtime 호스트, 기여 레지스트리
│  ├─ pw-i18n/           # Fluent 리소스 로딩
│  ├─ pw-platform/       # OS별 통합 (macOS 우선)
│  └─ pw-mcp/            # MCP 서버 (rmcp)
├─ packages/
│  ├─ ui/                # React 컴포넌트
│  ├─ rpc-client/        # 생성된 TS 타입 + 클라이언트 (데스크톱 · MCP 등 클라이언트 공용)
│  ├─ domain/            # 공용 상태/포맷 로직 (데스크톱 · MCP 등 클라이언트 공용)
│  ├─ logger/            # 웹뷰 로그를 묶어 코어의 `log.write` 로 보내는 로거
│  └─ ext-api/           # L3 UI 패널 확장용 TS API
├─ extensions/           # 내장 확장 (기본 테마, 언어, 외부 도구, 언어팩). 언어는 lang-<문법>/ — 강조 쿼리는
│                        # scripts/grammars.toml 의 고정 커밋에서 `mise run grammars` 로 만들어 커밋한다(문법은 pw-syntax 가 링크)
└─ docs/
```
- Rust: cargo workspace / TS: pnpm workspace
