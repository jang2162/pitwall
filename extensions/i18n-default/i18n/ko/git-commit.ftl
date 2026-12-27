### 커밋 툴 윈도우(⌘0, apps/desktop/src/git/commit): 바뀐 파일 그룹 · 체크 · 커밋 메시지 칸 · 훅 출력 · stash · diff 미리보기의
### hunk · 줄 체크(부분 스테이징).

git-commit-title = 커밋

## 위 막대

git-commit-refresh = 새로고침
git-commit-rollback = 변경 사항 버리기
git-commit-show-diff = diff 열기
git-commit-by-folder = 폴더별로 묶기

## 그룹. 파일 체크 = 스테이징(스테이징됨 그룹은 체크돼 있고 누르면 스테이징을 푼다).

git-commit-group-conflicts = 충돌
git-commit-group-staged = 스테이징됨
git-commit-group-changes = 변경
git-commit-group-untracked = 추적되지 않음
git-commit-group-stash = Stash
# $name: 그룹 이름, $count: 파일 수
git-commit-group-count = { $name } ({ $count })
git-commit-partial = 부분
git-commit-stage = 스테이징
git-commit-unstage = 스테이징 해제
git-commit-stage-all = 모두 스테이징
git-commit-unstage-all = 모두 스테이징 해제
git-commit-stage-folder = 이 폴더의 파일 스테이징
git-commit-unstage-folder = 이 폴더의 파일 스테이징 해제
git-commit-conflict-hint = 머지 도구에서 충돌을 해결하세요
git-commit-no-changes = 변경된 파일이 없습니다
git-commit-no-repository = Git 저장소가 없습니다
git-commit-unsupported = 지원하지 않는 저장소
git-commit-no-project = 프로젝트 탭에서만 사용할 수 있습니다

## 메시지 칸

git-commit-message = 커밋 메시지
git-commit-history = 메시지 기록
git-commit-history-empty = 커밋 메시지 기록이 없습니다
git-commit-amend = Amend
git-commit-signoff = Sign-off
git-commit-run = 커밋
git-commit-run-and-push = 커밋 후 푸시
git-commit-running = 커밋하는 중…
git-commit-nothing-staged = 스테이징된 변경이 없습니다
git-commit-empty-message = 커밋 메시지를 입력하세요
git-commit-template-unedited = 템플릿이 그대로입니다. 커밋 메시지를 입력하세요.

## 커밋 결과 · 훅 출력

git-commit-output = 훅 출력
git-commit-output-failed = 커밋하지 못했습니다. 훅 · git 출력
git-commit-output-close = 닫기
# $hash: 만든 커밋(짧은 해시)
git-commit-done = 커밋했습니다: { $hash }
# $previous: 고치기 전 커밋, $hash: 새 커밋(짧은 해시)
git-commit-amended = 커밋을 수정했습니다: { $previous } → { $hash }
git-commit-push-unavailable = 커밋했습니다. 푸시 창은 열 수 없습니다.
# $message: 오류 원문
git-commit-failed = 실패: { $message }

## 변경 되돌리기(작업 트리 변경 버리기 — 되돌릴 수 없다)

git-commit-rollback-title = 변경 사항을 버릴까요?
# $count: 파일 수
git-commit-rollback-body = 파일 { $count }개의 스테이징을 해제하고 HEAD의 내용으로 되돌립니다. 버린 변경은 되돌릴 수 없습니다.
git-commit-rollback-confirm = 변경 사항 버리기
# $count: 파일 수
git-commit-rollback-kept = 새 파일 { $count }개는 삭제하지 않습니다:
# $path: 파일 경로
git-commit-rollback-kept-without-staged = { $path }: 디스크의 내용만 남고 스테이징한 내용은 사라집니다
# $count: 서브모듈 수
git-commit-rollback-untouched = 서브모듈 { $count }개는 변경하지 않습니다:
git-commit-rollback-changed = 파일 상태가 변경되었습니다. 목록을 다시 확인하세요.
git-commit-rollback-unstable = 파일 상태가 계속 변경되어 버리지 않았습니다. 잠시 뒤 다시 시도하세요.
# $files: 줄마다 파일 하나
git-commit-rollback-untracked = 추적되지 않는 파일은 삭제하지 않았습니다: { $files }
git-commit-rollback-none = 버릴 변경을 선택하세요
# $count: 더 있는 줄 수
git-commit-more = 외 { $count }개

## diff 미리보기의 hunk · 줄 체크

git-commit-hunk-stage = 이 묶음 스테이징
git-commit-hunk-unstage = 이 묶음 스테이징 해제
git-commit-line-stage = 이 줄 스테이징
git-commit-line-unstage = 이 줄 스테이징 해제
git-commit-hunk-revert = 이 묶음 버리기
git-commit-hunk-revert-title = 이 변경 묶음을 버릴까요?
git-commit-hunk-revert-body = + 줄은 파일에서 삭제되고 - 줄은 복원됩니다. 버린 변경은 되돌릴 수 없습니다.
git-commit-hunk-changed = 파일이 변경되어 diff를 새로고침했습니다

## Stash

git-commit-stash-create = Stash 만들기…
# 「Stash」 그룹의 머리 줄에 있는 단추. 좁은 툴 윈도우에서 옆의 체크박스와 자리를 나눈다
git-commit-stash-create-short = 만들기…
git-commit-stash-include-untracked = 추적되지 않는 파일 포함
git-commit-stash-name = Stash 메시지
git-commit-stash-hint = 비워 두면 git의 기본 메시지를 사용합니다
git-commit-stash-apply = 적용
git-commit-stash-pop = 꺼내기
git-commit-stash-drop = 삭제
git-commit-stash-one-only = Stash를 하나만 선택하세요
git-commit-stash-drop-title = Stash를 삭제할까요?
# $name: stash 이름(stash@{"{"}0{"}"} 메시지)
git-commit-stash-drop-body = { $name }의 변경이 삭제되며 되돌릴 수 없습니다.
git-commit-stash-nothing = Stash에 넣을 변경이 없습니다
git-commit-stash-conflicted = Stash를 적용했지만 충돌이 있습니다. 충돌 그룹에서 해결하세요.
git-commit-stash-changed = Stash 목록이 변경되어 새로고침했습니다
git-commit-stash-empty = Stash가 없습니다

## 액션(액션 찾기 · 키맵)

git-commit-action-open = 커밋…
git-commit-action-run = 커밋 실행
git-commit-action-run-and-push = 커밋 후 푸시
git-commit-action-rollback = 변경 사항 버리기

## 추적되지 않는 파일을 휴지통으로(git/commit/commit-ops.ts `trash`)

git-commit-trash = 휴지통으로 이동…
git-commit-trash-title = 추적되지 않는 파일 { $count }개를 휴지통으로 이동할까요?
git-commit-trash-body = 커밋한 적이 없는 파일이라 Git으로는 되돌릴 수 없습니다. 휴지통에서 복원할 수 있습니다.
git-commit-trash-danger = Git으로 되돌릴 수 없는 작업
git-commit-trash-confirm = 휴지통으로 이동
git-commit-trash-repository = 별도 저장소라 휴지통으로 이동할 수 없습니다
git-commit-trash-other-machine = 다른 머신의 파일은 휴지통으로 이동할 수 없습니다
git-commit-trash-kept = 그사이 상태가 바뀐 파일 { $count }개는 그대로 두었습니다
git-commit-trash-failed = 휴지통으로 이동하지 못한 파일 { $count }개는 그대로 두었습니다
