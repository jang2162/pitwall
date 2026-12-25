---
name: guideline-sync
description: 지침 서버의 지침 중 이 프로젝트에 맞는 것을 골라 반영하고, 최신으로 맞추고, CLI 가 남긴 할 일을 처리한다. "지침 받아와", "지침 내보내", "공용 지침 적용", "guideline 동기화", "지침 최신으로" 같은 요청에 쓴다.
requires: [skills/guideline-export]
---

<!-- 이 파일은 지침 서버가 처음 시작할 때 씨앗으로 넣는다. 이후로는 원본으로 관리한다(웹 편집·제안). 팀 사정에 맞게 고쳐도 된다. -->

# guideline-sync

**이 스킬은 지침을 받을 프로젝트에서 실행한다.** 파일을 쓰는 것은 `guideline` CLI 다. 받은 지침은 `.guideline/` 의 사본이고, `guideline apply` 가 그 사본으로 에이전트 파일(생성물: `.ruler/<스택>/`, `.ruler/guideline.md`, `docs/guideline/`, `.ruler/ruler.toml` 등, `.gitignore` 에 적힌다)을 조합한다. 이 스킬은 CLI 를 부르고, CLI 가 혼자 하지 못한 일(할 일 목록)을 처리한다.

## 전제 확인

1. 프로젝트의 devDependency 에 `guideline-manage` 가 있으면 이 문서의 `guideline` 을 모두 `pnpm exec guideline` 으로 부른다 — 전역판은 버전이 달라 다른 결과를 낼 수 있다. 없으면 `guideline help` 가 되는지 보고, 안 되면 `npm install -g guideline-manage` 로 설치하자고 안내하고 멈춘다.
2. 서버 주소: 이 프로젝트의 `guideline.json` 의 `sources.<출처>.server`(옛 형식이면 최상위 `server`), 없으면 환경 변수 `GUIDELINE_SERVER`. 둘 다 없으면 사용자에게 묻고 명령마다 `--server <URL>` 을 붙인다.
3. 「로그인이 필요합니다」 가 나오면 사용자에게 `! guideline login --server <URL>` 을 실행하게 한다. 브라우저에서 「발급」 을 누르면 토큰이 저장된다.
4. 이 디렉터리에 `.ruler/` 가 없으면 명령이 「ruler 프로젝트가 아닙니다」 로 멈춘다. 그대로 알리고 멈춘다 — 기존 지침을 ruler 로 옮기는 일은 사용자가 한다.
5. 모노레포의 하위 디렉터리(자기 `.ruler/` 가 있는 곳)에서 실행하면 그 디렉터리만 다룬다. 스킬·서브에이전트·MCP 는 git 루트에서 받는다(하위에서는 「반영하지 못했습니다」 로 보인다). `pick --local` 의 개인 폼은 하위 디렉터리에서도 그것들을 막지 않는다. 대신 git 루트의 개인 선택에서 더한다.
6. **출처가 여럿일 수 있다.** `guideline.json` 의 `sources` 에 출처(지침 서버)마다 `server`·`items`·`aliases` 가 있다. 명령은 모든 출처를 다루고, 한 출처만 다룰 때는 `--source <이름>` 을 붙인다. 새 출처는 `guideline pick --source <이름> --server <URL>` 로 추가한다.
7. **프로젝트가 옛 배치(사본이 `.ruler/<스택>/`)로 받은 것이면** `status`·`propose`·`apply` 가 「이 프로젝트는 이전 배치를 사용합니다」 라며 코드 2 로 멈춘다. `guideline update --json` 을 한 번 돌린다: 프로젝트를 `.guideline/` 로 옮긴다(서버가 필요하고, 디렉터리 안의 추적 파일에 커밋 안 된 변경이 있으면 「먼저 변경 사항을 커밋하거나 다른 곳에 보관하세요」 며 멈추니 사용자에게 먼저 커밋하게 한다). 그 뒤 사용자가 `git status` 를 확인하고 커밋한다.
8. **「이름이 충돌합니다」 로 멈추면**(코드 2) 두 출처가 같은 이름의 스택·스킬·서브에이전트·MCP 를 준 것이다. 내용은 서로 다르다. 안내에 나온 별칭(예: `"rules/base": "company-base"`)을 사용자에게 보여 주고, 고른 이름을 `guideline.json` 의 `sources.<출처>.aliases` 에 써서 다시 `guideline pick --source <출처>` 를 한다.

## 무엇을 할지

먼저 `guideline status --json` 으로 상태를 보고 한 줄로 알린다(뒤처진 항목 수, 프로젝트에서 고친 파일).

| 요청 | 명령 |
| --- | --- |
| 처음 받기, 항목 추가·빼기("지침 내보내", "이 스택 추가") | `guideline pick --json` |
| 프로젝트에 맞는 지침을 골라 달라("맞는 지침 받아와", "알아서 골라") | 아래 「추천해서 받기」 |
| 폼 없이 추천대로 반영("확인 없이 그냥 반영해") | 아래 「추천해서 받기」 6 — 사용자가 그렇게 말했을 때만 |
| 고른 그대로 최신으로("지침 최신으로") | `guideline update --json` |
| 새로 클론한 뒤나 새 워크트리, 또는 `status` 가 생성물이 낡았다고 할 때 | `guideline apply --json`(서버가 필요 없다). 그 전에 `ruler apply` 만 돌리지 않는다 |
| 코딩 에이전트를 더하거나 뺀다(「codex 도 쓰자」, 「opencode 는 빼」) | `guideline agents add <이름> --json` / `guideline agents remove <이름> --json`(claude·codex·opencode, 서버 없이). 폼을 띄우지 않는다 — 기존 프로젝트의 폼으로는 에이전트를 못 바꾼다. 지금 목록은 `guideline agents --json` |
| 이 작업자가 받는 것만 바꾸기("나만", "프로젝트는 그대로 두고") | `guideline pick --local --json` — 아래 「개인 범위」 |
| 이 작업자가 쓰는 도구에 맞게 골라 달라("내 작업 방식에 맞는 것 더해") | 아래 「개인 범위」 3 |
| 워크트리마다 다른 선택("이 워크트리에만 프런트엔드 스택", "이 워크트리를 백엔드 역할로") | 아래 「개인 범위」 6 |
| 새 프로젝트("새 프로젝트에 지침") | `guideline pick --new <이름 또는 경로> --json` |
| 고친 사본을 원본에 올리기("이 수정 공용으로") | `guideline propose --dry-run` 으로 보여 주고, 맞으면 `guideline propose --title "<제목>"`. 보내면 어떻게 되는지는 dry-run 이 알린다(`--json` 이면 `mode`). `apply`(「보내면 바로 반영됩니다」)면 보내기 전에 사용자에게 검토 없이 바로 반영된다고 알리고, 사용자가 검토를 원하면 `--review` 를 붙인다 |

## pick

1. `guideline pick --json` 을 **시간 제한 없이 백그라운드로** 실행한다. stderr 의 `폼: <주소>` 를 사용자에게 알린다 — 브라우저가 열리지 않았으면 그 주소를 열게 한다.
2. **폼 제출이 사용자의 확인이다.** 반영하기 전에 다시 묻지 않는다.
3. 종료 코드: 0 이면 반영이 끝났다(stdout 의 JSON 에 쓴 파일과 할 일이 있다). 3 이면 사용자가 취소했거나 폼이 만료됐다 — 아무것도 쓰지 않았다. 멈추고 알린다. 1·2 면 stderr 를 그대로 보고한다.

## 추천해서 받기

1. `guideline list --json` 으로 원본 목록을 읽는다. 블록 키는 `categories`·`labels`·`requires` 맵의 키와 같다: `rules/<스택>`, `skills/<이름>`, `agents/<이름>.md`, `mcp/<이름>`. 지침 파일의 `when` 은 그 파일을 언제 읽는지, 스택의 `when`(JSON 의 `stacks[].when`, 부모 스택은 `stacks[].parent`)은 어떤 프로젝트·작업에 필요한지다. 최상위 스택에도 `when` 이 있을 수 있다. 스택은 중첩된다: `rules/browser/browseros-neo` 는 `rules/browser` 의 하위 스택이다.
2. 프로젝트의 설정 파일·패키지·쓰는 도구를 보고 블록을 고른다. **스택의 `when` 을 읽고 이 프로젝트에 맞는 스택을 고른다.** `when` 은 이미 쓰고 있는 것만이 아니라 받으면 도움이 되는 조건을 말한다 — 조건이 프로젝트에 맞으면 그 도구의 흔적이 아직 없어도 고른다(예: 웹 백엔드가 있으면 `container-deploy`). 폼이 고른 하위 스택의 상위 스택도 함께 체크하므로 상위 스택은 적지 않아도 된다. 이유는 프로젝트에서 찾은 근거로 쓴다(예: 「`lefthook.yml` 이 있음」, 「`src/server.ts` 에 HTTP 서버가 있음」). 근거가 없는 블록은 넣지 않는다. 단 배포 방식(`deploy` 분류)처럼 어느 것을 쓰는지 저장소에서 가릴 수 없는 블록은 빼 버리지 말고, 폼을 띄우기 전에 사용자에게 한 번 묻는다(「이 서비스를 deploy-agent 로 배포하나요, compose 로 직접 배포하나요?」). 답이 없으면 추천에서 빼고 보고에 그 블록을 적는다.
3. 추천을 JSON 파일로 쓴다 — `{"rules/base": "모든 프로젝트 공통", "rules/lefthook": "lefthook.yml 이 있음"}`. 필요한 블록(`requires`)은 폼이 함께 체크하므로 따로 넣지 않아도 된다. 프로젝트에 있는 블록을 빼려면 `{"add": {"<블록 키>": "<이유>"}, "remove": {"<블록 키>": "<이유>"}}` 로 쓴다(그냥 객체는 더함이다). 스택을 빼면 그 하위 스택도 빠진다. 0.26 보다 옛 서버는 더함만 체크된 폼을 연다.
4. `guideline pick --recommend <파일> --json` 을 「pick」 절처럼 백그라운드로 돌린다. 폼은 추천이 미리 체크된 채로 열린다. 사용자에게 폼에서 훑어보고 제출하라고 알린다 — **폼 제출이 확인이다.** 폼에 「에이전트 추천」 표시가 없으면 서버가 0.19 보다 옛 버전이다 — 사용자에게 알리고 폼에서 직접 고르게 한다.
5. 출처가 여럿이면 `--source <이름>` 을 붙여 출처마다 한다(코드 2 로 멈추면 이것이다). 원본에 없는 키면 코드 2 로 멈추고 그 키를 알린다 — 목록을 다시 읽고 고친다. 다만 원본에서 사라졌어도 프로젝트가 받고 있는 블록(`removed-upstream` 할 일의 블록, `guideline.json` 의 `items` 에 있음)은 `remove` 에 넣을 수 있다: 고정 블록이어도 빠지고 그 사본이 지워진다(0.30 이상). 고정 블록이나 그것을 품은 스택의 뺌, 더하고 빼는 같은 키, 빼라고 추천한 스택 안의 더함도 코드 2 다.
6. **폼 없이(`--yes`).** 사용자가 폼 없이 반영하라고 했거나 같은 요청에서 확인이 필요 없다고 했을 때만 `--yes` 를 붙인다: `guideline pick --recommend <파일> --yes --json`. 그 밖에는 늘 폼을 연다. `--yes` 는 폼이 처음 체크해 보였을 것 그대로 — 프로젝트의 지금 블록에 더함과 그것이 필요로 하는 블록을 더하고 뺌을 뺀 것 — 를 반영하고, 제출한 폼과 같은 결과를 낸다. 프로젝트에서 고친 파일은 그대로 둔다(`update` 처럼 `skipped`·`leftover` 할 일). 원본에 없는 `.guideline/` 의 파일도 그대로 둔다. 작업 트리에 커밋하지 않은 변경이 있거나 git 저장소가 아니면 아무것도 쓰지 않고 코드 2 로 멈춘다: 사용자에게 먼저 커밋하게 하거나 폼을 연다. `--new` 와는 쓸 수 없다.

## 개인 범위

1. `guideline pick --local` 은 이 단위에서 이 작업자가 받는 것만 바꾼다: 프로젝트 선택에 더하거나 뺄 블록이다. 개인 선택은 git 공용 디렉터리(`<git 공용 디렉터리>/guideline/units/<단위 키>/local.json`)에 저장되고, 그 클론의 모든 워크트리가 함께 쓰며, 커밋되지 않는다. `guideline.json`·`guideline-lock.json`·`.guideline/`·`.gitignore` 는 그대로다. 개인 범위에서만 나온 생성물은 git 의 `info/exclude` 에 적힌다. git 저장소가 필요하고(아니면 코드 2), 개인 폼을 아는 서버가 필요하다(아니면 「지침 서버가 이전 버전이라 pick --local을 사용할 수 없습니다」, 코드 1).
2. `guideline pick --local --json` 을 「pick」 절처럼 백그라운드로 돌린다. **폼 제출이 사용자의 확인이다.** 코드 3 이면 취소된 것이고 아무것도 쓰지 않았다.
3. 추천할 때는 「추천해서 받기」 처럼 `guideline list --json` 을 읽되, 프로젝트 파일이 아니라 이 작업자의 작업과 도구로 판단한다. `when` 이 도구를 말하는 스택(「<도구>를 쓰는 작업」)은 그 도구를 쓰는 작업자에게 맞는다. 무엇을 쓰는지 보이지 않으면 사용자에게 묻는다. 추천은 `{"add": {"<블록 키>": "<이유>"}, "remove": {"<블록 키>": "<이유>"}}` 로 쓰고(그냥 `{"<블록 키>": "<이유>"}` 는 더함이다), `guideline pick --local --recommend <파일> --json` 을 돌린다. 폼은 추천이 체크되고 표시된 채로 열린다. 원본에 없는 키, 고정 블록이나 그것을 품은 스택의 뺌은 폼을 열기 전에 코드 2 로 멈춘다. 「추천해서 받기」 6 처럼 사용자가 폼 없이 반영하라고 했을 때만 `--yes` 를 붙인다: 폼이 처음 체크해 보였을 것을 그대로 저장한다(머신 기본값으로는 저장하지 않는다). `--role <이름>` 과도 쓸 수 있다.
4. **고정** 블록(`guideline.json` 의 `sources.<이름>.required`, 프로젝트 pick 폼에서 표시)과 그 위의 스택은 개인 선택으로 뺄 수 없다.
5. `pick --local` 은 개인 사본을 프로젝트 잠금의 리비전으로 받는다. `guideline update` 가 프로젝트와 개인 사본을 함께 최신으로 맞춘다.
6. **개인 역할.** 워크트리마다 역할 하나를 쓸 수 있다: 공통 개인 선택 위에 얹는, 이름 붙은 더함·뺌 겹이다. 역할을 정의하거나 고치려면 `guideline pick --local --role <이름> --json`(영소문자·숫자·`-` 이름. 없는 역할은 만들고, 그 폼에서 공통 선택이 더한 블록에는 「내 공통 선택」 이 붙는다). 그것만으로 워크트리가 그 역할로 바뀌지는 않는다: `guideline role use <이름> --json` 이 역할을 `<git 디렉터리>/guideline/role`(이 워크트리만)에 쓰고 git 루트에서 반영한다. `guideline role use --none --json` 은 역할을 지우고, `guideline role --json` 은 역할과 단위마다 정의된 역할을 보인다. `role use` 가 반영 일부가 실패했다고 하면 역할은 그대로다: 원인을 고친 뒤 `guideline apply --json`. 공통 선택이 받은 스택 아래 블록만 역할에서 빼면 그 스택은 남는다 — 그것도 빼려면 스택 자체를 뺀다.

## 할 일 처리

`pick`·`update`·`status`·`apply` 의 JSON 에 있는 `todos` 를 하나씩 처리한다.
`scope: "personal"` 이 붙은 할 일은 개인 사본에서 나온 것이다: `setup-personal`, `removed-upstream`, 그리고 문구가 「개인 사본:」 으로 시작하는 다른 종류. 같은 종류처럼 처리하되 그것 때문에 커밋되는 파일을 바꾸지 않는다. 바꿔야 하는 단계는 사용자에게 알린다.

`kind` 마다 [todos.md](todos.md) 에서 **나온 것의 줄만** 찾아 그대로 한다. 표를 통째로 읽지 않는다.

```bash
grep -F '| `<kind>` |' <이 스킬 폴더>/todos.md
```

줄이 없는 `kind` 면 할 일의 문구를 따르고, 그것으로 모자라면 `<서버 주소>/llms.txt` 의 「에이전트가 할 일」 표를 본다.

## 멈추는 곳

커밋하지 않는다. 바뀐 파일 목록과 처리한 할 일, 남은 할 일을 보고한다. 생성물은 `.gitignore` 에 적혀 커밋되지 않고, `.guideline/`·`guideline.json`·`guideline-lock.json`·`.ruler/ruler.project.toml` 은 커밋한다고 알린다. MCP 를 반영했으면 Codex 는 신뢰한 프로젝트에서만 `.codex/config.toml` 을 읽는다는 것도 알린다.

## 지킬 것

- **`.guideline/` 의 사본(`overrides/` 만 빼고 모두)은 직접 고치지 않고, 생성물(`.ruler/<스택>/`, `.ruler/guideline.md`, `docs/guideline/`, `.ruler/ruler.toml`)도 고치지 않는다.** CLI 가 쓰고, 생성물은 다음 `guideline apply` 가 덮어쓴다. ruler 설정은 `.ruler/ruler.project.toml` 에 둔다.
- 이 프로젝트에만 다르게 할 것은 바꿈에 쓴다(관리 지침이 자리와 형식을 말한다). 받은 스택 폴더(`.guideline/rules/<스택>/`, 하위 폴더 포함) 안에 프로젝트 파일을 두지 않는다. 「원본에서 삭제됨」 으로 보인다.
- **git 공용 디렉터리의 개인 사본(`<git 공용 디렉터리>/guideline/units/<단위 키>/.guideline/`)은 고치지 않는다.** `guideline update` 가 덮어쓰고 `guideline propose` 는 보내지 않는다. 이 작업자가 받는 것을 바꾸려면 `guideline pick --local` 을 쓴다.
- **비밀값을 프로젝트 파일에 쓰지 않는다.** 사용자가 값을 알려 줘도 환경 변수로 두라고 안내한다.
