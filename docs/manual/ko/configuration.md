<!-- source: docs/manual/en/configuration.md @ v0.7.0-preview.1 -->

# 설정

Pitwall 이 설정을 두는 곳과 자주 쓰는 항목을 설명합니다. 기본값을 바꾸려는 사람을 위한 문서입니다.

## 설정 바꾸기

**Pitwall** 메뉴에서 **설정…** 을 여세요. 왼쪽 메뉴에서 묶음을 고르거나, 위의 검색 칸에 찾는 말을 치세요. 검색은 모든 묶음에서 찾고, `editor.font_size` 같은 항목 이름으로도 찾습니다.

프로젝트 하나에만 쓰는 값은 **프로젝트별 설정** 에서 프로젝트를 골라 바꿉니다. 파일을 직접 고쳐도 됩니다. 왼쪽 아래의 **설정 파일 열기** 가 내 `settings.toml` 을 엽니다.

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
| `ui.density` | 선택 | `"default"` | 양옆 버튼, 탭 줄, 상단 막대, 상태바의 크기: `default`(기본) 또는 `compact`(작게). 기기끼리 동기화하지 않습니다 |
| `update.channel` | 선택 | `"stable"` | 업데이트 채널: `stable`(정식) 또는 `preview`(시험) |
| `update.check_on_startup` | 참·거짓 | `true` | 앱을 시작할 때 GitHub 에서 새 버전을 확인합니다. 꺼도 메뉴와 설정 창의 업데이트 확인은 동작합니다 |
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
| `db.unattended_transaction_minutes` | 정수, 1 ~ 1440 | `10` | 프로젝트 탭을 닫은 뒤 열린 트랜잭션을 남겨 두는 시간(분)입니다 |

### 에이전트

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `mcp.preset` | 선택 | `"standard"` | 노출하는 툴: `read-only`, `standard`, `full` |
| `mcp.auto_approve` | 목록 | `[]` | 자동 승인하는 등급: `read`, `write`, `exec` |
| `mcp.tools.<name>` | 참·거짓 | 없음 | 툴 하나를 켜거나 끕니다. 이름에 패턴을 쓸 수 있습니다 |
| `mcp.groups.<name>` | 참·거짓 | 없음 | `db`, `git` 같은 툴 그룹을 켜거나 끕니다 |
| `mcp.policy.production` | 선택 | `"block"` | 프로덕션 데이터베이스에 대한 에이전트 호출: `block` 또는 `ask` |
| `mcp.policy.approval_timeout_secs` | 정수, 1 ~ 86400 | `300` | 승인 답을 기다리는 시간(초)입니다 |
| `mcp.audit.retention_days` | 정수, 0 ~ 3650 | `90` | 호출 기록을 보관하는 날 수입니다. `0` 이면 지우지 않습니다 |
| `mcp.http.enabled` | 참·거짓 | `false` | 이 컴퓨터에서 토큰으로 HTTP 에이전트를 받습니다 |
| `mcp.http.port` | 정수, 1 ~ 65535 | `7425` | HTTP 엔드포인트의 포트입니다 |

### 실행 기록

전역 `settings.toml` 에서만 동작합니다.

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `run.history.enabled` | 참·거짓 | `true` | 실행 기록을 90일 동안 보관합니다. 끄면 이후의 실행은 기록과 로그를 남기지 않습니다 |
| `run.history.logs` | 참·거짓 | `true` | 끝난 실행의 로그를 비밀 값을 가려 저장합니다 |

### 외부 도구

| 항목 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `open_with.default` | 글 | 없음 | `⌘⌥E` 로 여는 도구의 id 입니다 |
| `open_with.tools.<id>.label` | 글 | 없음 | 도구의 이름입니다. 새 도구에 필요합니다 |
| `open_with.tools.<id>.command` | 목록 | 없음 | 폴더를 여는 명령입니다. `{project_root}` 가 바뀌어 들어갑니다 |
| `open_with.tools.<id>.file_command` | 목록 | 없음 | 파일을 여는 명령입니다. `{file}` 과 `{line}` 이 바뀌어 들어갑니다 |

## 단축키

`keymap.toml` 에 바인딩을 추가하세요. `mode = "add"` 를 쓰지 않으면 그 액션의 기본 키를 바꿉니다.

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

셸을 거치지 않고 프로그램을 실행하려면 `command` 를 쓰세요. `args` 의 항목 하나가 인수 하나입니다.

```toml
schema = 1
name = "Tests"
type = "command"
program = "uv"
args = ["run", "pytest", "-q"]
```

Pitwall 0.2.0 이하에서는 `command` 구성과, 그것을 `before` 에 적은 구성을 사용할 수 없습니다.

### 서버가 준비될 때까지 기다리기

구성 편집에서 다른 구성에 필요한 서버의 **준비 조건**을 고르거나, 파일에 `[ready]` 를 추가하세요.

```toml
schema = 1
name = "Database"
type = "docker-compose"
services = ["db"]

[ready]
port = 5432
timeout = "60s"
```

그러면 `before = ["database"]` 를 적은 구성은 그 포트에 연결될 때 시작합니다. `port` 대신 `log` 에 출력 한 줄과 맞는 정규식을 적을 수도 있습니다. `timeout` 은 `1s` 부터 `1h` 까지입니다.

서버가 먼저 끝나거나 시간이 지나면 나머지는 시작하지 않습니다. 이미 실행 중인 서버는 그대로 사용하며, 끝난 서버를 자동으로 다시 시작하지 않습니다. 중지하지 않은 서버가 끝나면 **다시 실행** 버튼이 있는 알림이 뜹니다.

### 원격 호스트에 명령 보내기

호스트를 내 `settings.toml` 에 저장하세요. 프로젝트 파일에 적은 `[[remote_hosts]]` 는 효과가 없습니다.

```toml
[[remote_hosts]]
nickname = "staging"
host = "staging"          # ~/.ssh/config 의 이름이나 주소
```

그다음 **구성 편집…** 에서 종류가 `ssh` 인 실행 구성을 추가하거나 직접 적으세요.

```toml
schema = 1
name = "Staging disk"
type = "ssh"
host = "staging"
script = 'df -h "$1"'
args = ["/var/lib"]
timeout = "30s"
```

로그인 셸이 무엇이든 호스트의 `sh` 가 스크립트를 한 번 실행합니다. 값은 `args` 나 `env` 에 넣으세요. 그대로 전달됩니다. `timeout` 은 `1s` 부터 `1h` 까지이고 기본값은 `60s` 입니다. 실행을 중지하면 호스트의 명령도 끝냅니다. 끝난 것을 확인하지 못하면 아직 실행 중일 수 있다고 표시합니다.

연결을 기다리는 동안에는 **연결 중** 으로 표시합니다. 이때 중지하거나 60초 안에 연결되지 않으면 명령은 실행되지 않습니다. 휴대폰이나 브라우저에서 로그인을 승인하는 호스트처럼 연결이 오래 걸리면 `connect_timeout` 을 늘리세요. `timeout` 은 연결된 뒤부터 셉니다. Pitwall 창에서 비밀번호를 입력하는 시간은 어느 쪽에도 넣지 않습니다.

처음 실행할 때와 내용이 바뀌었을 때 주소, 스크립트, 인수를 보여 주고 확인합니다. 운영 서버는 매번 확인합니다.

운영 서버로 표시하거나 에이전트에게 허용하려면 새 탭에서 **원격 호스트** 를 고르고 그 호스트의 **명령 권한…** 을 누르세요. [원격 호스트에 보내는 명령](how-to/connect-an-agent.md#원격-호스트에-보내는-명령)을 보세요. 고른 것은 `settings.toml` 에 저장됩니다.

| `[[remote_hosts]]` 의 키 | 기본값 | **명령 권한…** 의 항목 |
| --- | --- | --- |
| `production` | `false` | **운영 서버** |
| `agent` | `false` | **에이전트의 명령 허용** |
| `agent_approval` | `"ask"` | **승인 방식**: `ask`, `saved`, `session`, `never` |
| `connect_timeout` | `"60s"` | **연결 시간 제한**: `5s` 부터 `1h` 까지. 비우면 60초이고, `~/.ssh/config` 의 `ConnectTimeout` 이 더 길면 그 값 |

`ssh` 구성은 `before` 나 복합 구성의 단계로 사용할 수 없습니다. Pitwall 0.2.0 이하에서는 `ssh` 구성을 사용할 수 없습니다.

데이터베이스 연결의 SSH 터널에도 저장한 호스트의 이름을 쓸 수 있습니다.

### 머신별 값 비교하기

개인 파일(`*.local.toml`)은 실행 구성이나 데이터베이스 연결을 한 머신에서만 바꿉니다. 이 값을 나란히 보려면 **구성 편집…** 을 열고 **머신별 값 비교…** 를 누르세요. 이 컴퓨터와, 프로젝트에 든 머신 가운데 연결된 것이 표에 나옵니다. 비밀 값은 있다는 것만 보이고 값은 보이지 않습니다.

## 실행 기록

**실행** 툴 윈도우의 왼쪽 목록에 도는 실행과 지난 실행이 함께 나옵니다. **지난 실행** 에서 하나를 고르면 오른쪽에 그 로그가 보입니다. 걸린 시간과 종료 코드는 로그 위에 있습니다. 원격 머신의 프로젝트에서는 그 머신의 기록이 보입니다.

누가, 어디서, 언제 실행했는지와 걸린 시간, 종료 코드를 90일 동안 보관합니다. 로그는 마지막 1 MiB 를 7일 동안 저장합니다. 프로젝트마다 최근에 끝난 실행 20개, 모두 합쳐 200 MiB 까지입니다. `sql` 구성의 로그에는 쿼리 결과가 있어 저장하지 않습니다.

로그를 저장하기 전에 다음 값을 가립니다.

- 구성의 `env`, `env_file`, 프로필에 있는 모든 값
- `GITHUB_TOKEN` 처럼 이름이 비밀을 가리키는 다른 환경 변수의 값
- 명령에 있는 URL 의 비밀번호와 `--token=…` 같은 값

> [!WARNING]
> 모든 비밀 값을 가리지는 못합니다. 6자보다 짧은 값, 해시처럼 형태가 바뀐 값, 프로그램이 직접 만들거나 읽은 비밀은 그대로 남습니다. 로그에 이런 값이 나올 수 있으면 `run.history.logs = false` 로 설정하세요.

저장하지 않으려면 설정의 **실행**에서 **실행 기록 저장**이나 **끝난 실행의 로그 저장**을 끄세요. 이미 저장된 것은 **지난 실행** 옆의 휴지통 버튼으로 삭제합니다.

파일은 `~/.local/state/pitwall/runs/` 에 있습니다. 내 사용자 계정만 읽을 수 있습니다.

## 다음 문서

- [에이전트 연결하기](how-to/connect-an-agent.md)
- [문제 해결](troubleshooting.md)
