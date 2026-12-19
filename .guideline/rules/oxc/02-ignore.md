---
load: reference
when: ".oxfmtrc.json 을 만들거나 고칠 때, 또는 손대지 않은 지침 사본이 guideline status 에 「프로젝트에서 고침」 으로 나올 때"
---

# 포매터에서 뺄 것

## 받은 지침 사본 `.guideline/` 은 포매터에서 뺀다

`.oxfmtrc.json` 의 `ignorePatterns` 에 `.guideline/**` 를 넣는다. md 만이 아니라 폴더 전체를 뺀다.

```json
{ "ignorePatterns": [".guideline/**"] }
```

- **Why:** `.guideline/` 은 서버 원본을 그대로 받은 사본이고 커밋된다. 포매터가 표 정렬이나 목록 기호를 바꾸면 사본이 원본과 달라져 `guideline status` 에 「프로젝트에서 고침」 으로 잡히고, 다음 `update` 가 그 파일을 건너뛴다. 저장소 전체를 검사하는 훅은 사본 때문에 실패한다.
- **How to apply:**
  - 이미 다시 포맷된 사본은 서버 원본과 비교해 차이가 포맷뿐인지 본 뒤 `guideline update --force` 로 맞춘다. 내용을 고친 사본이면 `--force` 하지 말고 `guideline propose` 로 올린다.
  - 훅이 파일 목록을 넘기면 `--no-error-on-unmatched-pattern` 을 함께 준다. 넘긴 파일이 모두 제외 대상이면 oxfmt 와 oxlint 가 「대상 없음」 으로 실패해 **지침만 갱신한 커밋이 막힌다.**
