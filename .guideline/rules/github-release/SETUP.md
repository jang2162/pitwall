# github-release 세팅

첫 릴리스 전에 저장소마다 한 번 한다. 산출물별 준비(레지스트리 계정, 서명 인증서, 키)는 이 세팅을 마친 뒤 그 산출물 스택의 세팅 문서대로 한다.

## 확인

- `.github/workflows/` 에 태그 트리거 릴리스 워크플로가 있고 **기본 브랜치에 병합돼 있다**.
- 버전 원천이 한 곳으로 정해져 있다(아래 1).
- `gh api repos/<owner>/<repo>/rulesets` 에 릴리스 태그(`v*`) 대상 ruleset 이 있다.
- 그 워크플로가 dry-run 으로 한 번 끝까지 돌았다.

## 세팅

1. **버전 원천을 한 곳으로 정한다.** 언어의 매니페스트(`package.json`, 워크스페이스 `Cargo.toml` 등) 하나가 원천이다. 버전이 여러 파일에 적혀야 하면 원천에서 나머지를 맞추는 스크립트(`version:set <버전>` / `version:check [태그]`)를 둔다. lockfile 에 버전이 실리면(`Cargo.lock`) 그것도 맞춘다 — `--locked` 빌드가 어긋난 lock 을 거절한다. 첫 번호를 정하고, 이미 있는 태그는 건드리지 않는다.
2. **태그 이름 꼴을 정한다.** 단일 산출물은 `v<SemVer>`, 모노레포에서 구성요소 하나만 내면 `<구성요소>-v<SemVer>`. prerelease 를 낼 거면 꼴 하나(`-preview.N` 등)만 정한다(「태그와 버전」 파일).
3. **릴리스 워크플로를 쓴다.** 「태그와 버전」, 「워크플로 권한과 시크릿」, 「GitHub Release 만들기」 파일을 따른다. 처음부터 dry-run 경로(PR·`workflow_dispatch`)를 함께 둔다.
4. **Actions 설정을 본다.** Settings → Actions → General → Workflow permissions 를 「Read repository contents」 로 두고, 쓰기는 워크플로 YAML 의 잡 `permissions` 로만 준다.
5. **시크릿을 등록한다**(필요한 이름은 산출물 스택의 세팅 문서). 값은 파일에서 바로 넣어 셸 기록에 남기지 않는다.
   ```bash
   gh secret set <이름> -R <owner>/<repo> < <파일>
   gh secret set <이름> -R <owner>/<repo>          # 짧은 값은 입력을 묻는다
   ```
   - 파일 시크릿(인증서·키)은 **한 줄 base64** 로 넣는다(`openssl base64 -A -in <파일> -out <파일>.base64.txt`). 여러 줄 값은 로그 가림이 줄 단위로 어긋날 수 있다.
   - GitHub Secret 은 다시 읽을 수 없다. **원본은 저장소 밖 두 곳**(비밀번호 관리자, 암호화한 오프라인 매체)에 둔다. 등록이 끝나면 중간 파일(`*.base64.txt`)을 지운다.
6. **태그 ruleset 을 건다.** Settings → Rules → Rulesets → New tag ruleset → 대상 `v*`(또는 `<구성요소>-v*`) → Restrict creations / updates / deletions → Bypass 는 Repository admin. 워크플로 안의 「태그 커밋이 main 위인가」 검사는 그 태그 커밋의 워크플로가 집행하므로, 검사를 지운 커밋에 태그를 달면 뚫린다 — ruleset 이 그 구멍을 막는다. 삭제까지 막으면 「실패 복구」의 태그 다시 달기도 관리자만 할 수 있다.
7. **워크플로를 기본 브랜치에 먼저 병합한다.** `workflow_dispatch` 는 기본 브랜치에 그 파일이 있어야 부를 수 있다. 병합 전 첫 시험은 그 워크플로를 바꾼 PR 의 dry-run 으로 한다.
8. **dry-run 을 한 번 통과시킨다.** 계획(버전·태그·공개 여부), 산출물 이름, 자산 목록을 실행 요약에서 본다.
9. 산출물 스택의 세팅 문서를 마친다. 첫 실제 릴리스는 「릴리스 절차」 파일대로 한다.
