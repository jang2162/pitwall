# 할 일 종류별 처리

`SKILL.md` 「할 일 처리」 가 이 표에서 나온 `kind` 의 줄만 찾아 쓴다.

| kind | 처리 |
| --- | --- |
| `mcp-build` | `data.text` 는 원본 `mcp/<이름>/README.md` 다. 그 `## 반영할 때 항목 만들기` 절대로(`guideline list` 에서는 「반영할 때 README로 생성」 로 보인다) 이 프로젝트의 값을 읽어 항목을 만든다. 쓰기 전에 만든 항목과 값마다 어디서 읽었는지 보여 주고 확인받는다. 읽은 원문에 사용자 정보·토큰(`https://<사용자>:<토큰>@…`)이 있으면 원문을 옮기지 않고 뽑은 값만 적는다. 자리는 `.ruler/ruler.project.toml` 의 `[mcp_servers.<이름>]` 이다(서버가 에이전트마다 다르면 `[agents.<에이전트>.mcp_servers.<이름>]`). `.ruler/ruler.toml` 은 `guideline apply` 가 다시 만든다. 다른 서버·키·서식은 건드리지 않는다 |
| `env` | 설정할 환경 변수(`data.vars`)와 README 의 발급 방법을 알린다 |
| `setup` | `docs/guideline/<스택>/SETUP.md` 를 읽고 `## 확인` 으로 이미 됐는지 본 뒤, 안 됐으면 `## 세팅` 을 사용자와 함께 한다. 프로젝트가 아직 그 기술을 쓰지 않아도 건너뛰지 않는다 — 스택을 고른 것이 그 기술을 들이기로 한 결정이고, 세팅이 들이는 단계다. 할 수 없는 단계는 건너뛰지 말고 사용자에게 알린다 |
| `conflict` | 같은 이름의 파일·항목이 이미 있고 원본과 다르다. 차이를 보여 주고 고르게 한다 |
| `skipped` | 프로젝트에서 고친 파일이라 건너뛰었다. 원본에 올릴지(`guideline propose`), 덮어쓸지(`guideline update --force`) 묻는다 |
| `override` | 바꿈 절이 원본에 없는 파일·절을 가리킨다. 바꿈 절의 첫 줄을 고친다 |
| `subagents-off` | 서브에이전트 사본은 `.guideline/` 에 있지만 조합하지 않았다. `.ruler/ruler.project.toml` 에 `[agents] enabled = true` 를 켤지 묻고(켜면 `.gitignore` 에 생성물이 추가된다), 켜면 `guideline apply` 를 돌린다 |
| `ruler-apply` | 안내한 명령을 실행해도 되는지 묻는다 |
| `apply` | 에이전트 파일(생성물)이 낡았다(`status` 에서, 또는 쓰지 못한 채 끝난 이전 뒤). `guideline apply` 를 돌린다. 커밋하기 전에 돌린다. 안 그러면 `git add -A` 가 옛 사본을 다시 넣는다 |
| `agents-mismatch` | `guideline.json` 의 `agents` 와 `.ruler/ruler.project.toml` 의 `default_agents` 가 다르다(한쪽을 손으로 고쳤다). ruler 는 `default_agents` 를 따른다. 프로젝트가 쓰는 에이전트를 사용자에게 물은 뒤 `guideline agents add <이름> --json` 이나 `guideline agents remove <이름> --json` 으로 맞춘다. 이 일로 폼을 띄우지 않는다 |
| `agents-unreadable` | `.ruler/ruler.project.toml` 의 `default_agents` 가 여러 줄 배열이라 CLI 가 코딩 에이전트를 비교하거나 바꿀 수 없다. 같은 이름 그대로 한 줄 배열(`default_agents = ["claude", "codex"]`)로 고친다(사용자에게 확인을 받고) |
| `root-apply` | git 루트에 아직 `.ruler/ruler.toml` 이 없어 모노레포 단위의 `apply` 가 ruler 를 돌지 않았다. git 루트에서 `guideline apply` 를 먼저 돌리고(또는 거기에 `nested = true` 인 `.ruler/ruler.toml` 을 직접 두고) 단위에서 다시 돌린다 |
| `unit-update` | git 루트의 `guideline apply`·`update`·`pick`·`pick --local`(모두 아래 단위도 조합한다)이 아래의 단위 하나가 아직 옛 배치라 조합하지 않았다. 그 단위에서 `guideline update` 를 돌린다(서버 필요) |
| `unit-problem` | git 루트의 `guideline apply`·`update`·`pick`·`pick --local` 이 아래의 단위 하나를 열지 못했다(이유가 뒤따른다). 고치거나, 그 단위에서 `guideline apply` 를 돌려 오류를 본다 |
| `unit-write-failed` | git 루트의 `guideline apply`·`update`·`pick`·`pick --local` 이 아래 단위 하나의 생성물을 다 쓰지 못했다(오류에 단위가 나온다). ruler 는 그래도 돌았으니 그 단위의 `AGENTS.md` 등 에이전트 파일을 믿지 않는다. 문구의 원인을 고친 뒤 git 루트에서 `guideline apply` 를 다시 돌린다 |
| `root-ruler-toml` | git 루트가 guideline 프로젝트가 아니고 `.ruler/ruler.toml` 도 없어 `apply` 가 단위만 조합하고 ruler 는 돌지 않았다. 거기에 `nested = true` 인 `.ruler/ruler.toml` 을 두고 커밋하게 한 뒤 `guideline apply` 를 다시 돌린다 |
| `removed-upstream` | 알리고, 지우려면 `guideline pick` 을 하자고 한다. 사용자가 폼 없이 반영하라고 했으면 그 블록을 `remove` 에 넣어 「추천해서 받기」 6 으로 뺀다(0.30 이상). `scope: "personal"` 이면 개인으로 더한 블록이다: `guideline pick --local` 을 하자고 한다 |
| `setup-personal` | 개인 범위로만 받은 스택에 세팅 문서가 있다. `docs/guideline/<스택>/SETUP.md` 를 읽고 `setup` 처럼 진행하되, **커밋되는 파일(`package.json`, 커밋되는 설정 파일, `.gitignore`, `.ruler/ruler.project.toml` 등)은 바꾸지 않는다**: 개인 범위는 프로젝트를 그대로 두어야 한다. 그 밖에서 끝나는 단계(작업자의 머신, 추적되지 않는 파일)는 한다. 커밋되는 파일을 바꿔야 하는 단계는 하지 않고, 조용히 건너뛰지도 않는다: 무엇을 바꾸게 되는지 사용자에게 알린다 |
| `personal-ignored` | 이 작업자가 개인으로 뺀 블록을 프로젝트가 고정으로 정해 그 뺌을 무시하고 블록을 받았다. 사용자에게 알린다. 뺌은 `guideline pick --local` 에서 정리할 수 있다 |
| `personal-shadowed` | 개인으로 더한 블록이 프로젝트가 다른 출처에서 고른 블록과 최종 이름이 같아, 프로젝트 사본을 쓰고 개인 사본은 쓰지 않는다. `pick --local` 에서 나왔으면 저장하지 않은 것이다. 다른 명령에서 나왔으면 `guideline pick --local` 에서 정리하자고 한다 |
| `personal-revision` | 개인 사본과 프로젝트 사본이 한 출처의 다른 리비전이다(예: 다른 워크트리에서 `update`). 바꿈이 가리키는 절이 어긋날 수 있다. `guideline update` 로 맞춘다 |
| `personal-sync` | 개인 사본을 받지 못했다: 쓰기 오류, 또는 읽을 수 없는 개인 잠금(문구에 나온 파일을 지운다). 프로젝트 반영은 끝났다. 고친 뒤 `guideline update` 를 다시 돌린다 |
| `local-bad` | 개인 선택(`local.json`)을 읽을 수 없어 프로젝트 선택만으로 조합했다. 문구를 보여 주고, 사용자가 그 파일을 고치거나 지운 뒤(지우면 개인 선택이 사라진다) `guideline apply` 를 돌린다 |
| `role-missing` | 이 워크트리의 역할이 어느 단위에도 정의돼 있지 않아 공통 개인 선택만 썼다. 정의할지(`guideline pick --local --role <이름> --json`) 지울지(`guideline role use --none --json`) 사용자에게 묻는다 |
| `role-bad` | 워크트리의 역할 파일에 올바른 역할 이름이 없어 역할 없이 조합했다. 어느 역할을 쓸지 사용자에게 물은 뒤 `guideline role use <이름> --json` 이나 `guideline role use --none --json` |
| `ruler-leftover` | 작업자의 개인 선택 때문에만 ruler 가 만들거나 바꾼 것을 그대로 두었다: 손으로 둔 것이 남았거나 추적되거나 claude·codex·opencode 밖 에이전트의 것이거나 그런 다른 에이전트의 설정 또는 손으로 둔 설정의 백업인 설정 파일·폴더(`.mcp.json`, `.claude/skills`, `.cursor/mcp.json`, `.mcp.json.bak` …), 또는 이번 조합에서 빠졌지만 그런 다른 에이전트의 설정에 남은 MCP 서버. 사용자에게 보여 주고 직접 지우지 않는다 |
| `override-target` | 바꿈이 조합한 사본(프로젝트 사본 위에 개인 사본을 얹은 것)에 없는 파일·절을 가리킨다. 바꿈의 첫 줄을 고치거나, 리비전이 어긋났으면(`personal-revision`) `guideline update` 를 돌린다. 개인 범위가 없는 프로젝트에서도 나온다 |
| `missing-requires` | 받은 블록(`item`)이 필요로 하는 블록(`data.missing`, 원본 키)을 받지 않았다. 빠진 블록을 알리고, 그 블록을 담은 추천 파일(`{"<빠진 블록>": "<item> 이 필요로 함"}`)을 써서 `guideline pick --recommend <파일> --json` 을 「추천해서 받기」 처럼 띄운다 — 폼 제출이 확인이다. 출처가 여럿이면(`item` 이 `<출처>:` 로 시작) `--source <출처>` 를 붙인다 |
| `blocked` | 원본 경고로 반영하지 못했거나, `.guideline/` 의 파일을 조합하지 못했다(문구에 그 경로가 있다). 사본은 그대로 있다. 원본(또는 그 파일)을 고치자고 보고한다 |
| `no-copy` | 고른 항목인데 `.guideline/` 에 사본이 없어(막힘, 또는 만들어야 하는 MCP 항목) 조합하지 않았다. `guideline update` 로 이유를 본다 |
| `override-unchosen` | `.guideline/overrides/<스택>/` 이 고르지 않은 스택의 것이라 조합하지 않았다. 스택을 고를지, 바꿈을 지울지 묻는다 |
| `leftover` | 폼에서 체크를 풀었거나 원본이 고른 스택에서 뺐지만 사본이 원본과 달라 지우지 않았다. 차이를 보여 주고 지울지 묻는다 |
| `nested-off` | git 루트의 `.ruler/ruler.project.toml` 에 `nested = true` 를 켤지 묻는다. 켜지 않으면 ruler 가 이 디렉터리의 지침을 만들지 않는다 |
| `mcp-conflict` | 받은 MCP 표를 `.ruler/ruler.toml` 에 넣지 못했다: 프로젝트의 `ruler.project.toml` 에 같은 이름의 표가 이미 있거나(프로젝트 것을 둔다) TOML 모양이 겹친다. 표를 보여 주고 정리하게 한다. 받은 MCP 표를 프로젝트에서 고쳤다면 `.guideline/mcp/<이름>/server.json` 을 고쳐 `guideline propose`(`guideline-export` 스킬)로 올린다. 고친 표는 `ruler.project.toml` 에 남고, `status` 에는 MCP 가 current 로 보이지만 이 할 일을 다시 낸다 |
| `untracked` | 이제 생성물인데 git 이 아직 추적 중이거나, CLI 가 git 인덱스에서 뺐거나(`git rm --cached`, 파일은 디스크에 남는다), git 에 물어보지 못해 명령을 알려 준다. 명령을 보여 주고 사용자가 허락할 때만 실행한다. `git status` 를 확인하고 커밋하라고 알린다 |
| `stray-ruler-output` | ruler 가 `.ruler/ruler.toml` 없이 돌아(보통 클론 직후의 `ruler apply`) 모든 에이전트 몫을 썼다. CLI 는 ruler 표시가 있는 `CLAUDE.md` 를 지웠거나, 표시가 없거나 설정으로 판정할 수 없어(여러 줄 `default_agents`) 두었다. 사용자에게 알린다. 두었다면 `AGENTS.md` 를 Claude Code 에게서 가리는지 보고 지우기 전에 묻는다. 검사는 `CLAUDE.md` 만 하므로 ruler 가 쓴 다른 에이전트의 파일은 남아 있을 수 있다 |
| `migrated` | 프로젝트를 새 배치로 옮겼다. 무엇이 옮겨졌는지, `git status` 로 확인하고 커밋해야 함을 알린다. 나머지 할 일을 처리한다 |
| `manifest-v3` | `guideline.json` 을 버전 3(스택 단위)으로 다시 썼고, 고른 스택의 나머지 파일이 더해졌다. 알리고, `guideline.json` 을 함께 커밋하게 한다 |
| `prepare` | `package.json` 의 `prepare` 가 `ruler apply` 대신 `guideline apply` 를 돌게 바뀌었다. 바뀐 것을 보여 주고 사용자가 확인해 커밋한다 |
| `dev-dependency` | `guideline-manage` 가 이 프로젝트의 의존성에 없어 `prepare` 를 바꾸지 않았다. 그 전까지 클론의 `prepare` 는 ruler 만 돌아 지침 없는 `AGENTS.md` 를 만든다. 안내한 명령(개발 의존성으로 추가)을 실행하고 `guideline apply` 를 돌리면 `prepare` 가 바뀐다. 고칠 때까지 `status`·`update` 가 다시 낸다 |
| `prepare-manual` | `package.json` 의 `prepare` 가 인자를 붙여 `ruler apply` 를 불러, 그 인자를 받지 않는 `guideline apply` 로 바꾸지 않았다. 보여 주고 사용자가 손으로 `guideline apply` 로 바꾼다(ruler 설정은 `.ruler/ruler.project.toml` 에). 고칠 때까지 `status`·`update` 가 다시 낸다 |
| `apply-hook` | `package.json` 이 없어 클론 뒤에 에이전트 파일을 만들어 줄 곳이 없다. 프로젝트의 세팅 단계에 `guideline apply` 를 더한다(Orca 면 `orca.yaml` 의 `scripts.setup`) |
| `adopted` | `propose` 가 뺀 사본이다. 처음 받을 때 이미 원본과 달랐다 — 옛 판이면 올리는 순간 원본 변경을 되돌린다. 차이를 보여 주고, 프로젝트에서 고친 것이 맞을 때만 `guideline propose --only <항목>` 으로 올린다. 옛 판이면 `guideline update --force` 로 맞추자고 한다 |
| `alias` | 별칭 문제다. 「스택 위치가 변경됐습니다」 면 그 자리의 바꿈 파일을 새 자리(`.guideline/overrides/<새 이름>/`)로 옮기자고 한다. 「원본에 해당 블록이 없습니다」·「두 블록에 같은 별칭을 지정했습니다」 면 `guideline.json` 의 `aliases` 를 고친다 |
