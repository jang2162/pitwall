---
load: reference
when: "릴리스 워크플로의 권한·시크릿·액션 고정·dry-run·동시 실행을 정하거나 고칠 때"
---

# 워크플로 권한과 시크릿

## 기본 권한은 `contents: read`, 쓰기는 공개하는 잡 하나에만 준다

```yaml
permissions: { contents: read }
jobs:
  publish:
    needs: [plan, build]
    if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/') && needs.plan.outputs.publish == 'true'
    permissions: { contents: write }
```

- **Why:** dry-run·빌드 잡의 `GITHUB_TOKEN` 이 Release·태그를 쓸 수 없어야 「dry-run 은 공개하지 않는다」 가 구조로 보장된다. 워크플로 전체에 write 를 주면 같은 잡에서 도는 `install`·테스트·빌드가 쓰기 토큰 옆에서 돈다.
- **How to apply:**
  - 잡을 나눌 수 있으면 쓰기 잡은 **checkout 하지 않고** 앞 잡의 artifact 만 받아 올린다 — 쓰기 토큰이 있는 러너에서 저장소 코드가 돌지 않는다.
  - 레지스트리 OIDC 게시가 필요하면 그 잡에만 `id-token: write` 를 더한다.

## 시크릿은 그 값을 쓰는 스텝의 `env` 에만 둔다

잡·워크플로 `env` 에 두지 않는다. 빌드와 서명을 스텝으로 나눠 빌드 스텝에는 시크릿이 없게 한다.

- **Why:** 잡 env 의 값은 그 잡의 모든 스텝 — 패키지 설치, 서드파티 액션, 의존성의 빌드 스크립트(`build.rs`, `postinstall`) — 이 본다. 리뷰에서 이것을 지적받아 잡 env 의 서명 시크릿을 스텝으로 옮긴 일이 있다.
- **How to apply:** 스텝 `if` 에서는 `secrets.*` 를 직접 못 본다. 유무만 앞 스텝의 출력으로 내보낸다. 스크립트에 넘긴 뒤 원래 변수는 `unset` 한다. `set -x` 를 쓰지 않는다.

## 시크릿이 빠졌는지는 긴 빌드 전에 이름으로 알리고, 일부만 있으면 죽는다

```bash
missing=""
for n in <시크릿 이름들>; do [ -z "${!n}" ] && missing="$missing $n"; done
[ -z "$missing" ] || { echo "::error::GitHub 시크릿이 없다:$missing"; exit 1; }
```

- **Why:** 빠진 시크릿이 20분 넘는 빌드 뒤에야 드러나면 그 시간이 버려진다. 서명 없는 빌드를 허용하는 저장소에서는 일부만 넣은 실수가 **조용히 서명 없는 산출물**로 나간다.
- **How to apply:** 값은 찍지 않는다. 서명 없는 경로를 둔다면 「전부 있음 → 서명」, 「전부 없음 → 서명 없음」, 「일부 → 실패」 세 갈래로 나눈다. 태그 실행은 「전부 있음」 만 허용한다.

## 액션은 커밋 SHA 로 고정하고 옆 주석에 버전을 적는다

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

- **Why:** 태그(`@v4`)는 옮겨질 수 있다. 릴리스 잡은 시크릿과 쓰기 토큰을 가지므로, 옮겨진 태그가 가리키는 코드가 그것을 그대로 받는다.
- **How to apply:** 판을 올릴 때 SHA 와 주석을 같이 고친다.

## 공개 판정은 ref 가 아니라 이벤트까지 본다

공개는 `push` 이벤트의 태그일 때만이다. PR(릴리스 파일을 바꾼 것)과 `workflow_dispatch` 는 같은 길을 타되 공개하지 않는 dry-run 이다.

```yaml
on:
  push: { tags: ["v*"] }
  pull_request:
    paths: [.github/workflows/release.yml, <릴리스 스크립트>/**, <버전 원천 파일>]
  workflow_dispatch:
```

- **Why:** ref 만 보면 태그를 골라 `workflow_dispatch` 한 실행이 공개 실행과 구별되지 않는다. 버전을 올린 PR 이 dry-run 을 저절로 타게 하면, 새 버전의 파일 이름 경로를 태그 전에 미리 탄다.
- **How to apply:**
  - 포크 PR 은 시크릿이 없으니 건너뛴다(`github.event.pull_request.head.repo.full_name == github.repository`).
  - 계획(버전·prerelease·공개 여부)을 `$GITHUB_STEP_SUMMARY` 에 남긴다.
  - **공개 저장소에서 dry-run 은 서명된 설치 파일을 artifact 로 올리지 않는다.** 공개 저장소의 artifact 는 로그인한 누구나 받는다 — 병합 안 된 코드의 서명된 바이너리가 배포되는 셈이다. 체크섬·로그만 올리거나, 서명 없는 산출물만 올린다.

## 같은 ref 의 릴리스는 직렬로 돌리고 태그 실행은 취소하지 않는다

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

- **Why:** 공개 도중 취소되면 반쯤 올라간 초안이 남는다. 레지스트리의 「이미 있나」 판정을 하는 워크플로는 두 실행이 겹치면 서로의 결과를 못 본다 — 그런 워크플로는 ref 가 아니라 워크플로 하나로 묶는다(`group: release`, `cancel-in-progress: false`, `queue: max`). `queue: max` 가 없으면 도는 중에 태그 둘이 더 들어올 때 먼저 기다리던 릴리스가 취소된다.
- **How to apply:** 잡마다 `timeout-minutes` 를 둔다(가벼운 잡 15, 빌드·공증 120). 도구·인증서 내려받기는 재시도한다(`curl --retry 3`, `MISE_HTTP_RETRIES`).
