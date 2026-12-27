### Git 다이얼로그(apps/desktop/src/git/dialogs): 위험 작업 확인 · 푸시 · 풀 · fetch · 브랜치 이름 · [되돌리기] · 설정 창 「Git」.

action-git-push = 푸시…
action-git-pull = 프로젝트 업데이트…
action-git-fetch = 가져오기(fetch)

## 함께 쓰는 것.

git-dialog-cancel = 취소
git-dialog-danger = 되돌릴 수 없음
git-dialog-no-project = Git은 프로젝트 탭에서만 사용할 수 있습니다
git-dialog-no-repository = Git 저장소가 아닙니다
# $what: 실패한 작업
git-dialog-failed = { $what } 실패
# 다른 머신의 체크아웃에서 연 푸시 · 풀 · fetch 의 다이얼로그 제목 · 알림. $machine: 그 머신 이름(별명), $text: 원래 글
git-on-machine = { $machine }: { $text }

## reset · 되돌리기가 잃을 것(git.resetPreview).

# $count: 잃을 변경 수
git-lost-count = { $count ->
        [one] 다음 변경이 사라집니다:
       *[other] 다음 변경 { $count }개가 사라집니다:
    }
# $count: 보이지 않은 줄 수
git-lost-more = 외 { $count }개
git-lost-nothing = 사라지는 변경이 없습니다
git-lost-unverifiable = 사라질 변경이 너무 많아 모두 표시할 수 없어 실행하지 않습니다
git-lost-changed = 작업 트리가 변경되었습니다. 목록을 다시 확인하세요.

## 브랜치 만들기 · 이름 바꾸기 · 지우기.

git-branch-name = 브랜치 이름
git-branch-create-title = 새 브랜치
# $from: 시작할 곳
git-branch-create-from = { $from }에서 만듭니다
git-branch-create-checkout = 만든 뒤 체크아웃
git-branch-create = 만들기
# $name: 지금 브랜치 이름
git-branch-rename-title = { $name } 이름 바꾸기
git-branch-rename = 이름 바꾸기
git-branch-name-empty = 브랜치 이름을 입력하세요
git-branch-name-invalid = Git에서 사용할 수 없는 이름입니다
git-branch-name-taken = 같은 이름의 브랜치가 있습니다
# $name: 브랜치
git-branch-force-title = 병합하지 않은 { $name } 브랜치를 삭제할까요?
# $name: 브랜치, $commit: 그 끝의 짧은 해시
git-branch-force-body = { $name }({ $commit })에 병합하지 않은 커밋이 있습니다. 삭제하면 이 커밋은 브랜치에 남지 않습니다. git 메시지:
## 여러 브랜치 삭제

git-branches-delete-title = 브랜치 { $count }개를 삭제할까요?
git-branches-delete-confirm = { $count }개 삭제
git-branches-delete-nothing = 삭제할 수 있는 브랜치가 없습니다
git-branches-delete-kept = 삭제하지 않는 브랜치 { $count }개
git-branches-delete-not-merged = 병합 안 됨
git-branches-delete-unpushed = 푸시하지 않은 커밋 { $count }개
git-branches-delete-unpushed-unknown = 푸시 여부를 알 수 없음
git-branches-delete-as-of-fetch = 푸시하지 않은 커밋 수는 마지막으로 가져온(fetch) 때 기준입니다.
git-branches-delete-current = 현재 브랜치
# $path: 그 브랜치를 쓰는 워크트리의 폴더
git-branches-delete-used-by = 다른 워크트리에서 사용 중: { $path }
git-branches-delete-gone = 이미 없는 브랜치
git-branches-delete-moved = 확인하는 동안 브랜치가 변경되었습니다
git-branches-deleted = 브랜치 { $count }개를 삭제했습니다
git-branches-delete-failed = 브랜치 { $count }개를 삭제하지 못했습니다
git-branch-force-confirm = 강제 삭제
# $name: 브랜치, $commit: 가리키던 짧은 해시
git-branch-deleted = { $name } 브랜치를 삭제했습니다(이전 위치 { $commit })

## ref 를 옮긴 작업의 [되돌리기].

git-undo = 되돌리기
# $ref: 브랜치, $from / $to: 짧은 해시(없었으면 ∅)
git-undo-moved = { $ref }: { $from } → { $to }
# $commit: 돌아갈 짧은 해시
git-undo-title = { $commit } 커밋으로 되돌릴까요?
git-undo-confirm = 되돌리기
# $ref: 브랜치
git-undo-done = { $ref } 변경을 되돌렸습니다
# $name: 브랜치
git-undo-restored-many = 브랜치 { $count }개를 복원했습니다
git-undo-restored = { $name } 브랜치를 복원했습니다
# $name: 브랜치
git-undo-removed = { $name } 브랜치를 삭제했습니다
git-undo-failed = 되돌리지 못했습니다
# 본문은 줄마다 「브랜치: 복원하지 못한 설정」. git-undo-upstream 이 그 설정의 하나다.
git-undo-settings-missing = 브랜치는 복원했지만 일부 설정은 복원하지 못했습니다
git-undo-upstream = upstream
# $name: 브랜치, $commit: 지금 가리키는 짧은 해시(없으면 ∅)
git-undo-moved-since = { $name } 브랜치가 { $commit } 커밋으로 이동해 되돌리지 않았습니다

## reset 확인.

# $mode: soft · mixed · keep · hard, $commit: 짧은 해시
git-reset-title = { $commit } 커밋으로 reset --{ $mode }
git-reset-confirm = Reset

## 푸시 다이얼로그(⌘⇧K).

git-push-title = 푸시
git-push-loading = 푸시할 대상을 확인하는 중…
# $branch: 로컬 브랜치, $remote: 원격 이름, $remoteRef: 원격의 ref
git-push-target = { $branch } → { $remote } : { $remoteRef }
# $source: 대상을 정한 것
git-push-source = { $source ->
        [input] 직접 선택한 대상
        [pushRefspec] 원격의 push 설정에 따른 대상
       *[pushDefault] push.default 설정에 따른 대상
    }
git-push-terminal = 터미널의 git push와 다릅니다:
# $value: push.default
git-push-terminal-default = push.default = { $value }
# $refspecs: 설정의 push refspec
git-push-terminal-configured = 설정의 push: { $refspecs }
# $sends: git 이 보낼 것
git-push-terminal-sends = 터미널에서 보내는 것: { $sends }
git-push-terminal-nothing = 터미널에서는 아무것도 보내지 않습니다
# $message: git 의 거절 이유
git-push-terminal-refuses = 터미널에서는 거절됩니다: { $message }
# $reason: git 이 push 를 거절할 이유
git-push-refused = { $reason ->
        [nothing] push.default가 ‘nothing’이라 푸시할 대상이 없습니다.
        [matching] push.default가 ‘matching’입니다. Pitwall은 여러 브랜치를 한 번에 푸시하지 않습니다.
        [noUpstream] 이 브랜치에 upstream이 없습니다.
        [upstreamNameDiffers] upstream 브랜치의 이름이 다릅니다.
        [notUpstreamRemote] 이 브랜치의 upstream 원격이 아닙니다.
        [multipleUpstreams] 이 브랜치의 upstream이 여러 개입니다.
        [notPushedByConfig] 원격의 push 설정에 이 브랜치가 없습니다.
        [mirror] mirror로 설정한 원격입니다.
        [invalidConfig] push 설정이 올바르지 않습니다.
       *[unqualifiedDestination] push 설정의 대상이 짧은 이름이라 원격의 ref를 정할 수 없습니다.
    }
git-push-candidates = 푸시할 대상을 선택하세요:
# $count: 보낼 커밋 수
git-push-commits = 푸시할 커밋 { $count }개
git-push-commits-more = 나머지는 표시하지 않습니다
git-push-no-commits = 새 커밋 없이 ref만 푸시합니다
git-push-set-upstream = upstream으로 설정
git-push-force = 강제 푸시(force-with-lease)
git-push-force-unavailable = 원격에 이 브랜치가 없어 강제 푸시가 필요하지 않습니다
git-push-force-title = 강제 푸시할까요?
# $remoteRef: 원격의 ref, $commit: 마지막으로 본 짧은 해시
git-push-force-body = 원격의 { $remoteRef }(마지막 확인 { $commit })를 덮어씁니다. 원격에만 있는 커밋은 사라집니다. 그사이 원격이 변경되었으면 푸시하지 않습니다(--force-with-lease).
git-push-force-confirm = 강제 푸시
git-push-send = 푸시
git-push-sending = 푸시하는 중…
git-push-changed = 푸시할 대상이 변경되었습니다. 다시 확인하세요.
git-push-rejected = git이 푸시를 거절했습니다:
git-push-pull = 풀…
# $branch, $remote, $remoteRef: 실제로 보낸 곳
git-push-done = 푸시했습니다: { $branch } → { $remote } : { $remoteRef }
# $refspec: 보낸 refspec
git-push-done-refspec = 푸시한 refspec: { $refspec }
git-push-cancelling = 취소하는 중…
git-push-uncancellable = 취소할 수 없어 끝날 때까지 기다립니다
git-push-too-late = 이미 푸시를 시작해 취소하지 못했습니다
git-push-outcome-unknown = 취소하는 동안 푸시가 시작되어 결과를 알 수 없습니다. 원격을 새로고침하세요.
# $remoteRef: 원격의 ref, $commit: 끈 직후 읽은 짧은 해시
git-push-remote-right-after = 취소 직후 원격의 { $remoteRef }: { $commit }. 이후 변경되었을 수 있습니다.
# $remoteRef: 원격의 ref
git-push-remote-right-after-gone = 취소 직후 원격에 { $remoteRef } 없음. 이후 만들어졌을 수 있습니다.
git-push-reread = 원격 새로고침
# $remoteRef: 원격의 ref, $commit: 끝난 뒤 다시 읽은 짧은 해시
git-push-remote-now = 현재 원격의 { $remoteRef }: { $commit }
# $remoteRef: 원격의 ref
git-push-remote-gone = 원격에 { $remoteRef } 없음
# $error: git 의 원문
git-push-remote-unread = 원격을 새로고침하지 못했습니다: { $error }
git-push-unknown = 연결이 끊겨 푸시되었는지 알 수 없습니다. 원격을 새로고침(fetch)하여 확인하세요.

## 풀 다이얼로그(⌘T).

git-pull-title = 프로젝트 업데이트
git-pull-mode = 방법
git-pull-merge = Merge
git-pull-rebase = Rebase
git-pull-remote = 원격
git-pull-branch = 브랜치
# $name: upstream 브랜치
git-pull-upstream = upstream: { $name }
git-pull-no-upstream = 이 브랜치에 upstream이 없습니다. 원격 브랜치를 선택하세요.
git-pull-send = 업데이트
git-pull-done = 업데이트했습니다
git-pull-stopped = 충돌로 멈췄습니다. 커밋 툴 윈도우에서 충돌을 해결한 뒤 계속하거나 중단하세요.

## fetch.

git-fetch-done = 모든 원격을 가져왔습니다
git-fetch-running = 원격을 가져오는 중…
git-fetch-cancelled = 가져오기를 취소했습니다
git-fetch-cancel = 취소

## 설정 창 › Git(10-ui S7).

settings-git-title = Git
settings-git-path = 실행 파일
# $value: [git] path 설정
settings-git-configured = 설정한 값: { $value }
settings-git-not-configured = 로그인 셸의 PATH에서 찾음
settings-git-version = 버전
# $minimum: 쓰기가 되는 가장 낮은 버전
settings-git-minimum = { $minimum } 이상 필요
settings-git-writes = 변경 작업
settings-git-writes-on = 사용 가능
# $program: 찾은 이름
settings-git-not-found = 사용할 수 없음: { $program } 없음
# $version: 찾은 버전, $minimum: 쓰기가 되는 가장 낮은 버전
settings-git-too-old = 사용할 수 없음: { $version } 버전({ $minimum } 이상 필요)
# $reason: git --version 을 읽지 못한 이유
settings-git-unreadable = 사용할 수 없음: 버전을 확인하지 못했습니다({ $reason })
settings-git-shell-path = 신뢰한 프로젝트에서는 런타임(mise)의 git을 먼저 사용할 수 있습니다.
# $reason: 로그인 셸을 읽지 못한 이유
settings-git-process-path = 로그인 셸을 읽지 못해({ $reason }) 앱의 PATH에서 찾았습니다.
settings-git-checking = 확인하는 중…
# $error: 오류
settings-git-failed = 확인하지 못했습니다: { $error }
settings-git-recheck = 다시 확인
