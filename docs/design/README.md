# Pitwall 설계 문서

> IntelliJ에서 "에이전트가 대신하지 못하는 부분"만 남긴 가벼운 프로젝트 통합 관리 앱.
> 코드 작성은 Orca/에이전트가, **보고 · 조회 · 실행 · 디버깅 · 깃 관리**는 Pitwall이 맡는다.

| 문서 | 내용 |
|---|---|
| [01-product.md](01-product.md) | 목표, 비목표, 사용 시나리오, 핵심 원칙 |
| [02-tech-stack.md](02-tech-stack.md) | 기술 스택 선정과 근거, 대안 비교 |
| [03-architecture.md](03-architecture.md) | 프로세스 구조, 모듈 구성, 데이터 저장, 원격 구조 |
| [04-features.md](04-features.md) | 기능 정의 (기능별 요구사항 · 범위 · 우선순위) |
| [05-mcp.md](05-mcp.md) | 에이전트용 MCP 서버 설계 (툴 목록, 권한 모델, 같은 툴의 CLI) |
| [06-roadmap.md](06-roadmap.md) | 마일스톤, MVP 범위, 리스크, **결정 기록** |
| [07-extensibility.md](07-extensibility.md) | 테마 · UI 언어 · 코드 언어 · 플러그인 확장 구조 |
| [08-remote-mobile.md](08-remote-mobile.md) | Relay 기반 원격 연결 (Zed 방식 설치 · 재연결), 모바일(보류) |
| [09-references.md](09-references.md) | 참고 앱 조사와 시사점 |
| [10-ui.md](10-ui.md) | 화면 구성 · UI 스택 · 키보드/마우스 조작 |
| [11-m0-plan.md](11-m0-plan.md) | M0(기반) 작업 분할 |
| [12-m1-plan.md](12-m1-plan.md) | M1(탐색) 작업 분할 · M1 결정 |
| [13-m2-plan.md](13-m2-plan.md) | M2(Git) 작업 분할 · M2 결정(결정 필요) |
| [14-m3-plan.md](14-m3-plan.md) | M3(DB) 작업 분할 · M3 결정 |
| [15-m4-plan.md](15-m4-plan.md) | M4(LSP · 편집) 작업 분할 · M4 결정 |
| [16-m5-plan.md](16-m5-plan.md) | M5(MCP · 에이전트 연동) 작업 분할 · M5 결정 |
| [17-m6-plan.md](17-m6-plan.md) | M6(실행 · 디버그) 작업 분할 · M6 결정 |
| [18-m7-plan.md](18-m7-plan.md) | M7(원격) 작업 분할 · M7 결정 |
| [19-v1-plan.md](19-v1-plan.md) | V1(v1.0 준비 — M7 이월 · P1 · `.http` 확장 · 설정 동기화) 작업 분할 · 결정(초안) |
| [20-project-tabs.md](20-project-tabs.md) | 프로젝트 탭 — 한 창에 프로젝트 여럿 · 시작 화면은 「새 탭」(D90) 설계 · 작업 분할 · 결정 |
| [21-ui-migration.md](21-ui-migration.md) | 화면을 `@develma/ui` 로 옮기기 — 색 · 크기 · 대화상자 규칙 · 작업 분할 · 결정 |
| [22-run-history-plan.md](22-run-history-plan.md) | 실행 보강 — 일반 명령 · uv · cargo · go 감지 · 준비 조건 · 실행 기록과 비밀 가리기(D92) 설계 · 작업 분할 · 결정 |
| [23-overview-plan.md](23-overview-plan.md) | 현황 — 프로젝트를 고르지 않은 화면 · 탭이 없는 프로젝트의 요청에 답하기 · 요청 이력(D94) 설계 · 작업 분할 · 결정 |
| [24-ssh-commands-plan.md](24-ssh-commands-plan.md) | SSH 명령: 저장한 서버에 명령 보내기, 서버마다 에이전트의 승인 방식, 작업 분할과 결정 |
| [25-flow-plan.md](25-flow-plan.md) | 흐름: 쿼리와 명령을 이어 돌리기, 저장한 쿼리, 에이전트용 읽기 전용 DB 사용자, 작업 분할과 결정 |
| [26-ssh-connect-plan.md](26-ssh-connect-plan.md) | SSH 명령의 연결: 「연결 중」 보이기, 연결 시간 제한, 돌지 않은 명령을 확실히 가르기, 작업 분할과 결정(설계, 고르기 전) |

## 한 줄 요약

- **Tauri 2 + Rust 코어 + React/TypeScript UI**
- 코어는 UI와 분리된 **헤드리스 "Host" 서비스**로 설계 → 같은 API를 UI · MCP · 원격(SSH)이 공유
- Git = 읽기 `gitoxide`, 쓰기 `git CLI` / DB = 네이티브 드라이버(`tokio-postgres` · `mysql_async` · `rusqlite` · `redis`) + 공통 trait / 디버깅 = **DAP** / 코드 인텔리전스 = **LSP + tree-sitter**
- 에디터는 "뷰어 우선, 가벼운 편집" (CodeMirror 6)
- **macOS 우선**, Linux/Windows 지원
- 확장: 선언형 확장(테마 · 언어 · 키맵) + WASM 플러그인, 내장 기능도 확장 API 위에서 구현
- 원격: 원격 머신에 **Pitwall Relay** 설치 → 직접 연결(LAN · Tailscale), SSH 대체. 중계 서버 없음. 원격 머신의 체크아웃은 같은 프로젝트 안에서 워크트리처럼 고르고, 커밋은 머신 사이를 origin 없이 직접 건넌다
- 모바일: **보류** (MVP · 로드맵 제외)
- MCP: 툴별 on/off · 프리셋 · 등급별 자동 승인. 같은 툴을 CLI(`pitwall tool`)로도 부른다
- DB 계층은 DBX(Apache-2.0) 구조 참고 + SQL 위험도 분류 · Redis 명령 분류 코드 차용(고지)
- MVP: 탐색 · Git · DB(PG/MySQL/SQLite/Redis). 실행 · 디버그는 후순위
- 라이선스: MIT
