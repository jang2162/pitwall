<!-- source: docs/manual/en/how-to/connect-an-agent.md @ v0.3.0-preview.1 -->

# 에이전트 연결하기

코딩 에이전트가 MCP(Model Context Protocol)로 Pitwall 의 툴을 쓰게 합니다. Claude Code, Codex, Cursor 나 다른 MCP 클라이언트를 쓰는 사람을 위한 문서입니다.

## 설정 창에서 Pitwall 등록하기

1. **설정…** 을 열고 **MCP** 를 고르세요.
2. **자동 등록** 에서 에이전트를 찾아 **등록…** 을 누르세요.
3. Pitwall 이 보여 주는 변경을 읽고 **저장** 을 누르세요.

저장하기 전에는 아무것도 쓰지 않습니다. 설정 파일이 이미 있으면 먼저 백업 폴더에 복사합니다.

## 직접 Pitwall 등록하기

먼저 `pitwall` 명령을 설치하세요([시작하기](../getting-started.md#5-pitwall-명령-설치하기) 참고).

Claude Code, 모든 프로젝트:

```bash
claude mcp add --transport stdio --scope user pitwall -- pitwall mcp
```

Codex:

```bash
codex mcp add pitwall -- pitwall mcp
```

Cursor, `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pitwall": { "command": "pitwall", "args": ["mcp"] }
  }
}
```

`pitwall mcp` 는 에이전트가 도는 폴더의 프로젝트를 씁니다. 다른 프로젝트를 고르려면 `--project <path>` 를 붙이세요.

## 에이전트가 할 수 있는 일 정하기

툴마다 등급이 있고, 등급이 Pitwall 이 언제 묻는지 정합니다.

| 등급 | 예 | 묻는가 |
| --- | --- | --- |
| `read` | `git_status`, `db_query`, `run_logs`, `run_history` | 묻지 않습니다. 데이터베이스 연결을 열 때는 물을 수 있습니다 |
| `write` | `run_config_upsert`, `settings_set` | 묻습니다 |
| `exec` | `run_stop` | 묻습니다. 신뢰한 프로젝트이고 그 실행 구성을 본 적이 있으면 묻지 않습니다 |
| `dangerous` | `db_execute` | 매번 묻습니다 |

승인 창에서 **거부**, **이번만 허용**, **이 세션 동안 허용** 가운데 고르세요.

프리셋은 에이전트에게 보이는 툴을 정합니다.

| 프리셋 | 노출하는 툴 |
| --- | --- |
| `read-only` | 조회 툴 |
| `standard`(기본값) | 조회와 쓰기 툴 |
| `full` | 실행과 데이터베이스 쓰기까지 모든 툴 |

**설정…** 의 **MCP** 에서 툴 하나나 그룹을 따로 켜고 끌 수도 있습니다.

> [!WARNING]
> 프로덕션으로 표시한 데이터베이스는 기본으로 에이전트를 막습니다. 호출마다 직접 답하려는 때에만 `mcp.policy.production = "ask"` 로 바꾸세요.

## 실행 출력의 비밀 값

에이전트가 실행의 출력이나 디버그 세션의 변수를 읽을 때 Pitwall 은 다음 값을 `••••••` 로 바꿉니다.

- `API_TOKEN` 처럼 이름이 비밀을 가리키는 환경 변수의 값. 구성, 프로필, `.env` 파일, 셸에서 온 값이 모두 해당합니다.
- 명령에 있는 URL 의 비밀번호와 `--token=…` 같은 값
- `sql` 구성이 사용하는 데이터베이스 비밀번호

다른 값은 그대로 보이므로 에이전트는 `HOST=localhost` 를 읽을 수 있습니다. 내가 보는 콘솔에는 모두 그대로 나옵니다.

> [!WARNING]
> 모든 비밀 값을 가리지는 못합니다. 6자보다 짧은 값, 해시처럼 형태가 바뀐 값, 이름이 평범한 변수의 값, 프로그램이 직접 만들거나 읽은 비밀은 그대로 보입니다. Pitwall 0.2.0 이하는 이 출력을 가리지 않습니다. 원격 머신의 버전이 0.2.0 이하일 때도 같습니다.

## 다른 프로젝트의 요청에 답하기

프로젝트 탭이 열려 있지 않아도 요청은 기다립니다. 상태 바에 기다리는 요청의 수가 보입니다. 그 수를 누르거나 `⌘⇧T` 를 눌러 **현황** 을 여세요.

- 허용하려면 **내용 보기** 로 내용을 먼저 확인하세요. 목록에서는 거부만 할 수 있습니다.
- **요청 이력** 에는 지난 요청과 결과가 있습니다. SQL 과 명령의 원문은 없습니다. 지난 요청은 다시 허용할 수 없습니다.

탭을 모두 닫으면 기다리던 요청은 거부됩니다. 원격 머신에서 실행 중인 에이전트의 요청은 현황에 나오지 않습니다.

## 에이전트가 한 일 보기

**에이전트 활동** 툴 윈도우를 여세요. 승인 대기와 호출 기록이 있습니다. 기록은 기본으로 90일 동안 보관합니다.

## Pitwall 이 꺼져 있을 때

`pitwall mcp` 는 시작되지만 프로젝트와 설정을 읽는 툴(`project_list`, `project_info`, `settings_get`)만 동작합니다. 다른 툴을 쓰려면 Pitwall 을 시작하세요.

## 다음 문서

- 같은 툴을 터미널에서 쓰려면 [명령 참조](../reference.md)
- `[mcp]` 설정은 [설정](../configuration.md#에이전트)
