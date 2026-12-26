<!-- source: docs/manual/en/reference.md @ v0.4.0-preview.1 -->

# 명령 참조

`pitwall` 명령의 모든 형식입니다. 터미널이나 스크립트에서 Pitwall 을 부르는 사람을 위한 문서입니다.

## `pitwall [<path>[:<line>[:<column>]]]...`

폴더와 파일을 앱에서 엽니다. 상대 경로는 현재 폴더에서 시작합니다.

```bash
pitwall ~/code/shop
pitwall src/main.rs:42:7
```

## `pitwall mcp [--project <path>]`

표준 입출력으로 MCP 서버를 실행합니다. 에이전트가 이 명령을 시작합니다. 실행 중인 앱에 연결합니다. 앱이 없으면 프로젝트와 설정을 읽는 툴만 동작합니다.

## `pitwall tool`

에이전트와 같은 툴을 같은 검사로 부릅니다.

| 명령 | 결과 |
| --- | --- |
| `pitwall tool list` | 노출된 툴과 그 등급, 설명 |
| `pitwall tool <tool> --help` | 툴 하나의 설명, 등급, 입력 |
| `pitwall tool <tool> [--<flag> <value>]... [--input <json>\|-]` | 툴을 부르고 JSON 문서 하나를 출력 |

모든 형식에 쓰는 옵션:

| 옵션 | 뜻 |
| --- | --- |
| `--project <path>` | 쓸 프로젝트입니다. 기본은 현재 폴더입니다 |
| `--checkout <machine>:<path>` | 워크트리를 다루는 툴이 쓸 다른 머신의 체크아웃입니다. 앱이 떠 있어야 합니다 |
| `--input <json>` | 입력 전체를 담은 JSON 객체입니다. `-` 는 표준 입력에서 읽습니다 |

`maxCount` 같은 필드는 `--max-count` 플래그가 됩니다. 플래그가 `--input` 의 필드보다 우선합니다.

```bash
pitwall tool git_log --limit 5
```

종료 코드:

| 코드 | 뜻 |
| --- | --- |
| `0` | 호출이 성공했습니다 |
| `1` | 툴이 실패했거나 앱과의 연결이 끊겼습니다 |
| `2` | 명령줄이 잘못됐습니다 |
| `3` | 호출이 거부됐습니다. 노출되지 않았거나, 거부했거나, 앱이 필요합니다 |
| `130` | `Ctrl+C` 로 호출을 멈췄습니다 |

## 다음 문서

- [에이전트 연결하기](how-to/connect-an-agent.md)
- [설정](configuration.md)
