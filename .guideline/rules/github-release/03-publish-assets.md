---
load: reference
when: "GitHub Release 를 만들고 자산(설치 파일·체크섬·매니페스트)을 붙이는 단계를 쓰거나 고칠 때"
---

# GitHub Release 만들기

## 초안으로 만들고, 올라간 목록을 대조한 뒤에 공개한다

```bash
gh release create "$TAG" --draft --verify-tag --title "<제품> $VERSION" --generate-notes dist/*
ls dist | sort > want.txt
gh release view "$TAG" --json assets --jq '.assets[].name' | sort > got.txt
diff -u want.txt got.txt || { echo "::error::올라간 자산이 다르다 — 초안으로 남긴다"; exit 1; }
gh release edit "$TAG" --draft=false --latest
```

- **Why:** 올리는 도중이나 실패한 뒤에 `releases/latest` 가 자산(업데이트 매니페스트 등)이 빠진 Release 를 가리키면, 다운로드 링크가 깨지고 앱 업데이트가 **조용히** 멈춘다. 초안은 `releases/latest` 에 잡히지 않으니 실패해도 사용자에게 닿지 않는다.
- **How to apply:** 공개를 자동으로 할지, 사람이 확인하고 「Publish release」 를 누를지는 저장소가 정한다. 어느 쪽이든 초안을 거친다. 레지스트리 게시가 본 게시이고 Release 는 덧붙이는 기록이면 초안 없이 만들어도 된다.

## 구성요소를 따로 내는 저장소는 「Latest」 를 가질 하나를 정한다

나머지 구성요소의 릴리스는 `gh release create … --latest=false` 로 만든다.

- **Why:** `releases/latest` 는 저장소에 하나뿐이다. 다른 구성요소의 릴리스가 그 자리를 가져가면 앱 업데이트와 다운로드 링크가 엉뚱한 릴리스를 본다.
- **How to apply:** 초안을 공개할 때도 같다(`gh release edit <태그> --draft=false --latest=false`).

## 재실행은 멱등으로 만든다 — 초안이면 이어 올리고, 공개됐으면 손대지 않고 죽는다

```bash
if draft=$(gh release view "$TAG" --json isDraft --jq .isDraft 2>/dev/null); then
  [ "$draft" = true ] || { echo "::error::$TAG 는 이미 공개됐다 — 버전을 올려 새로 낸다"; exit 1; }
  gh release upload "$TAG" --clobber assets/*
else
  gh release create "$TAG" --draft --verify-tag --generate-notes assets/*
fi
```

- **Why:** create 만 하면 실패한 실행이 남긴 초안 때문에 재실행이 죽어, 사람이 초안을 지워야 한다. 반대로 「있으면 무조건 `--clobber`」 는 공개된 자산까지 덮어 **이미 받은 사람과 바이트가 달라진다** — 실제로 그렇게 썼다가 초안일 때만으로 고쳤다.
- **How to apply:** Release 가 레지스트리 게시 뒤에 붙는 기록이면 「있으면 건너뛴다」 도 된다(손으로 만든 것을 덮지 않는다).

## `gh release create` 에는 늘 `--verify-tag` 를 붙인다

- **Why:** 태그가 원격에 없으면 gh 가 그 이름으로 **새 태그를 만들어** 엉뚱한 커밋에 Release 를 붙인다.
- **How to apply:** `gh release create "$TAG" --verify-tag …`

## 자산 이름에는 공백을 쓰지 않고, 이름 꼴을 바꾸지 않는다

이름은 영숫자와 `. _ -` 만 쓴다. 꼴은 `<제품>_<버전>_<os>_<arch>.<확장자>` 처럼 정하고 고정한다.

- **Why:** GitHub 는 올릴 때 공백을 점으로 바꾼다(`App Name_1.0.dmg` → `App.Name_1.0.dmg`). 그러면 매니페스트·문서에 적은 URL 이 아무것도 가리키지 않는다. 설치된 앱과 문서가 `releases/latest/download/<이름>` 을 보므로 꼴을 바꾸면 옛 클라이언트가 깨진다.
- **How to apply:** 올리기 전에 그 꼴로 복사·이름 변경하고, 이름 검사를 스크립트나 테스트에 둔다. 「항상 최신」 링크를 줄 자산은 이름에 버전을 넣지 않는 것도 방법이다.

## 자산마다 sha256 을 만들어 함께 붙인다

```bash
if command -v sha256sum >/dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
(cd dist && "${sum[@]}" -- *) > dist/SHA256SUMS
```

- **Why:** 받은 사람이 파일이 올린 것과 같은지 확인할 길이 있어야 한다. macOS 러너에는 `sha256sum` 이 없을 수 있다.
- **How to apply:** 한 파일(`SHA256SUMS`)로 모을지 파일마다 `<파일>.sha256` 을 둘지 저장소가 정하고, 자산 목록 대조(`want.txt`)에 포함한다. Windows `sha256sum` 은 이름 앞에 `*` 를 붙이니 읽을 때 뗀다.

## 릴리스 노트는 자동으로 만들고, 사람의 요약은 뒤에 더한다

- **Why:** 노트를 손으로 쓰는 단계가 있으면 그것 때문에 릴리스가 미뤄지거나, 노트가 실제 변경과 어긋난다.
- **How to apply:**
  - 기본은 `--generate-notes`.
  - 접두 태그끼리만 비교해야 하면(모노레포 구성요소) 직전 태그를 `git describe --tags --abbrev=0 --match '<접두>*' "${TAG}^"` 로 찾아 그 사이 커밋 제목으로 만들고 `--notes-file` 로 넘긴다. 첫 판은 처음부터 센다. 이 단계에는 「태그와 버전」 의 태그 받기가 필요하다.
  - 사람의 요약은 `gh release edit <태그> --notes-file <파일>` 로 더한다.
