<!-- source: docs/manual/en/how-to/connect-an-agent.md @ v0.2.0 -->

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

## 에이전트가 한 일 보기

**에이전트 활동** 툴 윈도우를 여세요. 승인 대기와 호출 기록이 있습니다. 기록은 기본으로 90일 동안 보관합니다.

## Pitwall 이 꺼져 있을 때

`pitwall mcp` 는 시작되지만 프로젝트와 설정을 읽는 툴(`project_list`, `project_info`, `settings_get`)만 동작합니다. 다른 툴을 쓰려면 Pitwall 을 시작하세요.

## 다음 문서

- 같은 툴을 터미널에서 쓰려면 [명령 참조](../reference.md)
- `[mcp]` 설정은 [설정](../configuration.md#에이전트)
