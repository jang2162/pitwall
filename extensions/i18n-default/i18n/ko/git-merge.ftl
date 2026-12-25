### 충돌 해결(apps/desktop/src/git/merge): 진행 중 작업 배너 · 충돌 목록 다이얼로그 · 3-way 머지 문서.

## 액션(액션 찾기에 보인다).

git-merge-action-resolve-conflicts = 충돌 해결…
git-merge-action-open = 머지 도구로 열기
git-merge-action-continue = 진행 중인 git 작업 계속
git-merge-action-skip = 진행 중인 git 작업의 현재 단계 건너뛰기
git-merge-action-abort = 진행 중인 git 작업 중단

# 진행 중 작업의 이름. $kind: merge · rebase · cherryPick · revert · bisect · am
git-merge-kind = { $kind ->
        [merge] 머지
        [rebase] 리베이스
        [cherryPick] 체리픽
        [revert] 커밋 되돌리기(revert)
        [bisect] bisect
       *[other] 패치 적용(am)
    }

## 진행 중 작업 배너(에디터 영역 위 · 커밋 툴 윈도우).

git-merge-banner-label = 진행 중인 git 작업
# $kind: git-merge-kind 의 글
git-merge-banner-title = { $kind } 진행 중
# $branch: 리베이스하는 브랜치, $onto: 대상 커밋(짧은 해시)
git-merge-banner-rebase = { $branch } → { $onto }
# $current · $total: 단계
git-merge-banner-step = { $current }/{ $total } 단계
# $count: 지금 단계 뒤에 남은 단계
git-merge-banner-remaining = 남은 단계 { $count }개
# $count: 충돌 중인 파일 수
git-merge-banner-conflicts = { $count ->
        [0] 충돌 없음
       *[other] 충돌 파일 { $count }개
    }
git-merge-banner-resolve = 충돌 해결…
git-merge-banner-continue = 계속
git-merge-banner-skip = 건너뛰기
git-merge-banner-abort = 중단

## 중단 확인(결정 M2-D6 ① — 진행 중 작업 중단).

# $kind: git-merge-kind 의 글
git-merge-abort-title = 진행 중인 { $kind } 작업을 중단할까요?
git-merge-abort-body = HEAD와 작업 트리가 작업을 시작하기 전으로 돌아갑니다. 해결한 충돌도 사라집니다.
git-merge-abort-confirm = 중단
# $count: 결과 칸을 고쳤지만 저장하지 않은 머지 탭 수
git-merge-abort-unsaved = 저장하지 않은 머지 탭 { $count }개의 수정 내용도 사라집니다.

## 결과 알림.

# $kind: git-merge-kind 의 글
git-merge-result-done = { $kind } 완료
git-merge-result-stopped = 다음 단계에서 충돌이 발생했습니다. 해결한 뒤 계속하세요.
git-merge-result-skipped = 단계를 건너뛰었습니다
git-merge-result-aborted = { $kind } 작업을 중단했습니다
# $action: 하려던 일(액션 이름)
git-merge-result-failed = { $action } 실패

## 충돌의 두 쪽. git 의 ours · theirs 는 rebase 에서 뒤집히므로 그 말을 쓰지 않는다(src/git/merge/sides.tsx).

# $side: mine(사람의 변경) · other(상대의 변경) · current(지금 HEAD — 누구의 것인지 모를 때) · incoming(stash 등 적용하던 것)
git-merge-side = { $side ->
        [mine] 내 버전
        [other] 상대 버전
        [current] 현재 버전
       *[incoming] 적용할 버전
    }
# $role: head · onto · commit · revert · patch · unknown, $name: 「브랜치 · 짧은 해시 제목」 가운데 있는 것
git-merge-side-name = { $role ->
        [revert] { $name } 커밋을 되돌린 내용
        [patch] 패치 { $name }
       *[other] { $name }
    }
# $label: git-merge-side, $name: git-merge-side-name
git-merge-side-titled = { $label }: { $name }
# 무엇을 적용했는지 git 이 남기지 않았다
git-merge-side-unknown = stash나 squash 등으로 적용한 변경

## 충돌 목록 다이얼로그.

git-merge-conflicts-title = 충돌 파일
git-merge-conflicts-loading = 충돌을 불러오는 중…
git-merge-conflicts-empty = 충돌이 없습니다
# $message: 오류 원문
git-merge-conflicts-failed = 충돌을 불러오지 못했습니다: { $message }
git-merge-conflicts-merge = 병합…
git-merge-conflicts-close = 닫기
git-merge-conflicts-changed = 파일이 변경되어 목록을 새로고침했습니다. 다시 선택하세요.
# 충돌의 갈래(index 단계). $kind: bothModified · bothAdded · addedByUs · addedByThem · deletedByUs · deletedByThem · bothDeleted
git-merge-conflict-kind = { $kind ->
        [bothModified] 양쪽에서 수정
        [bothAdded] 양쪽에서 추가
        [addedByUs] 내 쪽에서만 추가
        [addedByThem] 상대 쪽에서만 추가
        [deletedByUs] 내 쪽에서 삭제
        [deletedByThem] 상대 쪽에서 삭제
       *[other] 양쪽에서 삭제
    }
# 누구의 것인지 모를 때의 갈래. $kind: 위와 같다
git-merge-conflict-kind-unknown = { $kind ->
        [bothModified] 양쪽에서 수정
        [bothAdded] 양쪽에서 추가
        [addedByUs] 현재 버전에만 추가
        [addedByThem] 적용할 버전에만 추가
        [deletedByUs] 현재 버전에서 삭제
        [deletedByThem] 적용할 버전에서 삭제
       *[other] 양쪽에서 삭제
    }
# [병합…] 을 끈 까닭. $reason: binary · large · deleted · submodule · symlink · other
git-merge-pick-only = { $reason ->
        [binary] 바이너리 파일이라 병합할 수 없습니다. 한쪽 버전을 선택하세요.
        [large] 5 MiB가 넘어 병합할 수 없습니다. 한쪽 버전을 선택하세요.
        [deleted] 한쪽에서 삭제한 파일입니다. 삭제한 쪽을 선택하면 파일이 삭제됩니다.
        [submodule] 서브모듈이라 병합할 수 없습니다. 한쪽 버전을 선택하세요.
        [symlink] 심볼릭 링크라 병합할 수 없습니다. 한쪽 버전을 선택하세요.
       *[other] 자동 병합 결과가 없습니다. 한쪽 버전을 선택하세요.
    }

## 3-way 머지 문서(에디터 탭).

# $name: 파일 이름
git-merge-title = { $name } (머지)
git-merge-loading = 충돌을 불러오는 중…
# $message: 오류 원문
git-merge-failed = 충돌을 불러오지 못했습니다: { $message }
git-merge-gone = 이미 해결된 파일입니다
git-merge-pane-result = 결과
# $count: 아직 고르지 않은 충돌 수
git-merge-unresolved = { $count ->
        [0] 모든 충돌을 선택했습니다
       *[other] 남은 충돌 { $count }개
    }
git-merge-clean = 직접 선택할 충돌이 없습니다. 확인하고 저장하세요.
git-merge-apply-non-conflicting = 충돌 없는 변경 모두 적용
git-merge-compare-base = base와 비교
git-merge-previous = 이전 충돌
git-merge-next = 다음 충돌
git-merge-save = 저장하고 해결
git-merge-apply-left = 결과에 넣기(≫)
git-merge-apply-right = 결과에 넣기(≪)
git-merge-ignore = 무시(✕)
# $side: git-merge-side 와 같다
git-merge-pick = { $side ->
        [mine] 내 버전으로 해결
        [other] 상대 버전으로 해결
        [current] 현재 버전으로 해결
       *[incoming] 적용할 버전으로 해결
    }
git-merge-side-missing = 이 버전에는 파일이 없습니다. 선택하면 삭제됩니다.
# $count: 아직 고르지 않은 충돌 수
git-merge-save-unresolved-title = 충돌 { $count }개를 선택하지 않고 저장할까요?
git-merge-save-unresolved-body = 선택하지 않은 곳은 현재 결과 그대로(비어 있으면 빈 채로) 저장되고 해결된 것으로 표시됩니다.
git-merge-save-unresolved-confirm = 저장
# $path: 저장소 기준 경로
git-merge-saved = 충돌을 해결했습니다: { $path }
git-merge-save-conflict = 파일이 변경되어 저장하지 않고 다시 불러왔습니다. 결과는 그대로 있습니다. 다시 저장하면 덮어씁니다.
git-merge-all-resolved = 충돌을 모두 해결했습니다. 진행 중인 작업을 계속하세요.
