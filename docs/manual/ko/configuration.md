<!-- source: docs/manual/en/configuration.md @ v1.0.0-preview.1 -->

# 설정

Pitwall 이 설정을 두는 곳과 자주 쓰는 항목을 설명합니다. 기본값을 바꾸려는 사람을 위한 문서입니다.

## 설정 바꾸기

**Pitwall** 메뉴에서 **설정…** 을 여세요. 설정 창은 항목마다 설명과 그 값을 정한 파일을 보여 줍니다. 파일을 직접 고쳐도 됩니다.

## 파일

| 파일 | 내용 |
| --- | --- |
| `~/.config/pitwall/settings.toml` | 모든 프로젝트에 쓰는 내 설정 |
| `~/.config/pitwall/settings.local.toml` | 이 컴퓨터에만 쓰는 설정 |
| `~/.config/pitwall/keymap.toml` | 내 단축키 |
| `<project>/.pitwall/project.toml` | 팀이 함께 쓰는 설정 |
| `<project>/.pitwall/project.local.toml` | 이 프로젝트의 내 설정 |
| `<project>/.pitwall/run/<id>.toml` | 실행 구성 하나 |
| `<project>/.pitwall/db/<id>.toml` | 비밀번호를 뺀 데이터베이스 연결 하나 |

비밀번호는 이 파일이 아니라 시스템 키체인에 들어갑니다. `~/.config/pitwall` 대신 다른 폴더를 쓰려면 `PITWALL_CONFIG_DIR` 에 절대 경로를 넣으세요.

`update.channel` 같은 항목은 이렇게 씁니다.

```toml
schema = 1

[update]
channel = "preview"
```

## 항목

### 일반

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `ui.language` | 글 | `"system"` | UI 언어: `system`, `ko`, `en` 또는 다른 언어 태그 |
| `update.channel` | 선택 | `"stable"` | 업데이트 채널: `stable` 또는 `preview` |
| `update.check_on_startup` | 참·거짓 | `true` | 앱을 시작할 때 GitHub 에서 새 버전을 확인합니다. 꺼도 메뉴 항목은 동작합니다 |
| `diagnostics.crash_reports` | 참·거짓 | `false` | 크래시 리포트 전송 동의입니다. 아직 아무것도 보내지 않습니다 |
| `git.path` | 글 | 없음 | `git` 실행 파일입니다. 없으면 로그인 셸 `PATH` 의 `git` 을 씁니다 |
| `terminal.shell` | 목록 | 없음 | 터미널의 셸 명령입니다. 없으면 `$SHELL -l` 을 씁니다 |

### 에디터와 언어 서버

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `editor.font_family` | 글 | 없음 | 코드 글꼴입니다. 없으면 시스템 고정폭 글꼴을 씁니다 |
| `editor.font_size` | 정수, 6 ~ 72 | `13` | 코드 글꼴 크기(px)입니다 |
| `lsp.lightbulb` | 참·거짓 | `true` | 줄에 코드 액션이 있으면 전구를 보입니다 |
| `lsp.idle_shutdown_minutes` | 정수, 0 ~ 1440 | `10` | 마지막 파일을 닫은 뒤 언어 서버가 더 도는 시간(분)입니다 |
| `lsp.<id>.enabled` | 참·거짓 | `true` | 이 언어 서버를 씁니다 |
| `lsp.<id>.path` | 글 | 없음 | 서버 실행 파일입니다. 없으면 프로젝트, `PATH`, 설치본 순서로 찾습니다 |
| `lsp.<id>.settings` | 표 | 없음 | 서버에 넘기는 설정입니다 |
| `dap.<id>.enabled` | 참·거짓 | `true` | 이 디버그 어댑터를 씁니다 |
| `dap.<id>.path` | 글 | 없음 | 디버그 어댑터 실행 파일입니다 |

### 데이터베이스

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `db.grid_max_rows` | 정수, 1 ~ 1000000 | `100000` | 결과 그리드가 담는 최대 행 수입니다 |
| `db.grid_max_bytes` | 정수, 1 MiB ~ 256 MiB | `67108864` | 결과 그리드가 담는 최대 셀 바이트입니다 |
| `db.cell_max_bytes` | 정수, 1 KiB ~ 16 MiB | `1048576` | 셀 하나의 최대 바이트입니다. 더 긴 값은 잘립니다 |
| `db.connect_timeout` | 정수, 1 ~ 600 | `10` | 연결을 기다리는 시간(초)입니다 |
| `db.redis_response_timeout` | 정수, 1 ~ 600 | `30` | Redis 응답을 기다리는 시간(초)입니다 |
| `db.redis_key_separator` | 글 | `":"` | Redis 키 트리의 구분자입니다 |
| `db.unattended_transaction_minutes` | 정수, 1 ~ 1440 | `10` | 창을 닫은 뒤 열린 트랜잭션을 남겨 두는 시간(분)입니다 |

### 에이전트

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `mcp.preset` | 선택 | `"standard"` | 노출하는 툴: `read-only`, `standard`, `full` |
| `mcp.auto_approve` | 목록 | `[]` | 묻지 않고 허용하는 등급: `read`, `write`, `exec` |
| `mcp.tools.<name>` | 참·거짓 | 없음 | 툴 하나를 켜거나 끕니다. 이름에 패턴을 쓸 수 있습니다 |
| `mcp.groups.<name>` | 참·거짓 | 없음 | `db`, `git` 같은 툴 그룹을 켜거나 끕니다 |
| `mcp.policy.production` | 선택 | `"block"` | 프로덕션 데이터베이스에 대한 에이전트 호출: `block` 또는 `ask` |
| `mcp.policy.approval_timeout_secs` | 정수, 1 ~ 86400 | `300` | 승인 답을 기다리는 시간(초)입니다 |
| `mcp.audit.retention_days` | 정수, 0 ~ 3650 | `90` | 호출 기록을 보관하는 날 수입니다. `0` 이면 지우지 않습니다 |
| `mcp.http.enabled` | 참·거짓 | `false` | 이 컴퓨터에서 토큰으로 HTTP 에이전트를 받습니다 |
| `mcp.http.port` | 정수, 1 ~ 65535 | `7425` | HTTP 엔드포인트의 포트입니다 |

### 외부 도구

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `open_with.default` | 글 | 없음 | `⌘⌥E` 로 여는 도구의 id 입니다 |
| `open_with.tools.<id>.label` | 글 | 없음 | 도구의 이름입니다. 새 도구에 필요합니다 |
| `open_with.tools.<id>.command` | 목록 | 없음 | 폴더를 여는 명령입니다. `{project_root}` 가 바뀌어 들어갑니다 |
| `open_with.tools.<id>.file_command` | 목록 | 없음 | 파일을 여는 명령입니다. `{file}` 과 `{line}` 이 바뀌어 들어갑니다 |

## 단축키

`keymap.toml` 에 바인딩을 더하세요. `mode = "add"` 를 쓰지 않으면 그 액션의 기본 키를 바꿉니다.

```toml
schema = 1

[[bindings]]
action = "search.gotoFile"
key = "cmd+p"
```

## 실행 구성

앱에서 만들거나 `.pitwall/run/` 에 파일을 쓰세요.

```toml
schema = 1
name = "Dev Server"
type = "shell"
command = "pnpm dev"
```

## 다음 문서

- [에이전트 연결하기](how-to/connect-an-agent.md)
- [문제 해결](troubleshooting.md)
