---
load: reference
when: "릴리스 워크플로의 트리거·태그 형식·버전 가드를 만들거나 고칠 때"
---

# 태그와 버전

## 릴리스는 태그에서만 돌고, 태그 꼴은 스크립트로 좁힌다

트리거는 글롭으로 넓게 받고(`tags: ["v*"]`), 첫 단계에서 정규식으로 정확히 거른다. 받는 꼴은 `vX.Y.Z` 와 정한 prerelease 꼴 하나뿐이다. 빌드 메타데이터(`+…`)와 앞자리 0 은 거절한다.

```bash
re='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-preview\.(0|[1-9][0-9]*))?$'
[[ "$GITHUB_REF_NAME" =~ $re ]] || { echo "::error::태그 꼴이 아니다: $GITHUB_REF_NAME"; exit 1; }
```

- **Why:** 태그는 파일 이름과 다운로드 URL 에 그대로 들어가고, 패키지 관리자마다 prerelease 해석이 다르다 — dpkg·rpm 은 `X.Y.Z-preview.N` 을 `X.Y.Z` 보다 높게 보고, MSI 는 prerelease 를 숫자로만 받는다. 아무 꼴이나 받으면 그 차이가 설치된 쪽에서야 드러난다. 글롭만으로는 이 꼴을 표현할 수 없다.
- **How to apply:** 모노레포에서 구성요소 하나만 내면 접두를 붙인다(`<구성요소>-v*`). 정규식도 접두를 포함해 쓴다.

## 태그는 `v<소스 버전>` 과 같아야 하고, 다르면 빌드 전에 죽는다

버전의 원천은 소스(매니페스트)다. CI 는 맨 앞에서 태그와 원천을 비교한다. 버전이 여러 파일에 있으면 `version:check <태그>` 로 전부를 본다.

```yaml
- name: 태그와 소스 버전
  env: { TAG: "${{ github.ref_name }}" }
  run: |
    version=$(node -p 'require("./package.json").version')   # 원천 파일을 읽는다
    test "$TAG" = "v$version" || { echo "::error::태그 $TAG ≠ v$version"; exit 1; }
```

- **Why:** **가장 흔한 사고는 태그만 달고 매니페스트를 안 올리는 것**이다. 그대로 나가면 레지스트리·번들에 태그와 다른 버전이 실리고, 업데이트 판정이 틀어진다. 반대로 태그에서 버전을 주입하면(ldflags 등) 로컬 빌드가 다른 버전을 내고 CI 가 소스를 고쳐야 한다 — 소스를 원천으로 두면 같은 커밋은 어디서 빌드해도 같은 버전이다.
- **How to apply:** 걸렸으면 「릴리스 절차」의 실패 복구 표대로 태그를 지우고 다시 단다. 태그 뒤에 버전 커밋을 붙이는 것으로는 풀리지 않는다.

## 태그 커밋이 `origin/main` 의 조상이 아니면 아무것도 만들지 않는다

```yaml
- uses: actions/checkout@<sha> # vX
  with: { fetch-depth: 0 }
- run: git merge-base --is-ancestor "$GITHUB_SHA" origin/main || { echo "::error::태그 커밋이 main 위에 없다"; exit 1; }
```

- **Why:** 태그만 달면 리뷰를 거치지 않은 브랜치 커밋의 코드와 워크플로로 공개까지 간다. `fetch-depth: 0` 이 없으면 이력이 없어 merge-base 를 계산하지 못한다.
- **How to apply:** 이 검사는 그 커밋의 워크플로가 스스로 집행하므로 우회할 수 있다. 태그 ruleset(`SETUP.md` 6)과 함께 둔다.

## 직전 태그를 보는 단계가 있으면 태그를 따로 받고, 못 받으면 죽는다

기본 checkout 은 그 태그의 ref 하나만 가져온다(`fetch-depth: 0` 이면 태그도 온다). 릴리스 노트 범위, 「바뀌었는데 버전을 안 올렸나」 같은 가드처럼 직전 태그가 필요하면 checkout 옵션에 기대지 말고 명시해 받는다.

```yaml
- run: git fetch origin '+refs/tags/*:refs/tags/*'
- run: git tag --list '<태그 접두>*' --sort=-v:refname   # 받은 목록을 로그에 남긴다
```

- **Why:** 태그를 받지 않으면 `git describe` 가 늘 빈 값을 받아, 직전 태그와 비교하는 가드가 **아무것도 비교하지 않고 조용히 통과**했다. `|| true` 로 실패를 삼키면 「직전 태그 없음」 과 「첫 릴리스」 를 가를 수 없다.
- **How to apply:** 직전 태그가 없는 것이 정상인 경우(첫 릴리스)만 명시적으로 분기한다.

## prerelease 태그는 Release 를 prerelease 로 만든다

```bash
flags=(--draft --verify-tag --generate-notes)
[ "$PRERELEASE" = true ] && flags+=(--prerelease)
```

안정판만 내는 저장소는 공개할 때 `--latest` 를 명시한다.

- **Why:** `releases/latest` 는 prerelease·초안을 건너뛴다. 설치된 앱과 문서는 그 주소를 보므로, prerelease 표시가 빠지면 안정판 사용자에게 preview 가 간다.
- **How to apply:** 빠진 판을 손으로 여러 개 채울 때는 오래된 판부터 만들고 가장 새 판에만 `--latest` 를 준다.
