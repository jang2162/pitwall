---
load: reference
when: "guideline-manage·ruler 를 설치하거나 버전을 올리거나, package.json 의 prepare 를 고치거나, .gitignore 에 줄을 더할 때"
---

# 설치와 `.gitignore`

## `guideline-manage` 와 ruler 는 devDependency 로 고정하고 설치본으로 부른다

`pnpx @intellectronica/ruler apply` 가 아니라 `pnpm exec guideline apply` 로 부른다(또는 그것을 감싼 패키지 스크립트). `prepare` 는 `guideline apply` 를 부른다.

- **Why:** `pnpx` 는 `pnpm dlx` 의 별칭이라 `node_modules` 를 무시하고 부를 때마다 레지스트리의 **최신본**을 받는다. 사람과 시점마다 다른 ruler 가 생성물을 만들게 된다. 설치본으로 부르면 lockfile 이 버전의 단일 원천이 된다. 다만 설치본이 없으면 `pnpm exec` 는 PATH 의 전역판을 오류 없이 부르므로, 새 체크아웃에서는 의존성을 먼저 설치한다. `prepare` 가 `ruler apply` 만 부르면 클론과 새 워크트리에서 `.ruler/<스택>/`·`ruler.toml` 이 없는 채로 ruler 가 돌아, 공용 지침이 빠진 `AGENTS.md` 와 모든 에이전트 몫의 파일이 생긴다.
- **How to apply:** `package.json` 의 `devDependencies` 에 `guideline-manage` 와 `@intellectronica/ruler` 를 넣고 `"prepare": "guideline apply"` 로 둔다. `package.json` 이 없는 저장소는 셋업 단계(Orca 면 `orca.yaml` 의 `scripts.setup`)에서 `guideline apply` 를 부른다.

## `.gitignore` 의 도구 블록은 손으로 고치지 않는다

생성물은 커밋하지 않고, `.gitignore` 의 `# START guideline generated files` … `# END guideline generated files` 블록과 `# START Ruler Generated Files` … `# END Ruler Generated Files` 블록이 가린다. 두 블록은 apply 가 갱신한다.

- **Why:** apply 가 블록 안을 다시 쓰므로 손으로 넣은 줄은 다음 apply 에서 사라진다.
- **How to apply:** 새 생성물 경로를 가려야 하면 소스나 `ruler.project.toml` 을 고치고 apply 를 돌려 블록이 스스로 바뀌게 한다. 생성물이 아닌 파일을 가려야 하면 블록 **바깥**에 적는다. 나만 쓰는 파일은 `.gitignore` 대신 `"$(git rev-parse --git-common-dir)/info/exclude"` 에 쓴다.
