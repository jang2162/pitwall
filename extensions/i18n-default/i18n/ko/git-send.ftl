### 커밋 보내기 · 가져오기(apps/desktop/src/git/send): 다른 머신 체크아웃으로 커밋을 보내고 가져오는 팝업 · 확인 · 알림(18-m7-plan M7-17).

action-git-send = 다른 체크아웃으로 보내기…
action-git-receive = 다른 체크아웃에서 가져오기…

## 대상을 고르는 팝업.

git-send-pick-send = 보낼 체크아웃
git-send-pick-receive = 가져올 체크아웃
git-send-pick-placeholder = 체크아웃 검색
git-send-pick-empty = 이 프로젝트에 다른 머신의 체크아웃이 없습니다
git-send-main = 메인 체크아웃
git-send-last = 마지막 대상

## 확인.

# $branch: 브랜치, $from: 원본 머신, $to: 대상 머신
git-send-confirm-title = { $branch }: { $from } → { $to }
git-send-from = 원본
git-send-to = 대상
git-send-loading = 원본 브랜치를 불러오는 중…
git-send-not-branch = 원본 체크아웃이 브랜치에 있지 않아 보낼 수 없습니다
git-send-not-connected = 머신에 연결되어 있지 않습니다
git-send-uncommitted = 커밋하지 않은 변경은 보내지 않습니다
# $runs: 실행 수, $terminals: 터미널 수
git-send-target-busy = 대상 체크아웃에서 실행 { $runs }개와 터미널 { $terminals }개가 실행 중입니다. 보내면 이 체크아웃의 파일이 바뀝니다.
git-send-no-force = 대상 브랜치에 다른 커밋이 있으면 덮어쓰지 않고 중지합니다
# 가져오기 확인(18-m7-plan M7-27 · B11). 에이전트 갈래의 승인 화면 「Git hooks」 와 같은 사실이다. $to: 대상 머신 이름
git-send-receive-hooks = 가져오는 동안 { $to }에서 저장소의 git 훅이 실행됩니다. core.hooksPath가 작업 트리 안이면 가져온 커밋에 포함된 훅이 실행될 수 있습니다.
git-send-go = 보내기
git-send-go-receive = 가져오기

## 진행 · 끝.

# $to: 대상 머신
git-send-progress = { $to }: 커밋 보내는 중
git-send-cancel = 보내기 취소
# $branch: 브랜치, $to: 대상 머신
git-send-created = { $to }에 { $branch } 브랜치를 만들고 체크아웃했습니다
# $branch: 브랜치, $to: 대상 머신, $range: 「이전 해시 → 지금 해시」
git-send-moved = { $to }의 { $branch } 브랜치를 업데이트하고 체크아웃했습니다: { $range }
# $branch: 브랜치, $to: 대상 머신
git-send-same = { $to }의 { $branch } 브랜치가 이미 같은 커밋입니다. 체크아웃했습니다.
git-send-uncommitted-left = 커밋하지 않은 변경은 보내지 않았습니다
# $count: LFS 포인터로 남은 파일 수
git-send-lfs = LFS 파일 { $count }개를 받지 않았습니다. 대상 머신에서 git lfs pull을 실행하세요.
git-send-run-there = 대상에서 실행
git-send-terminal-there = 대상에서 터미널 열기
# $branch: 브랜치, $to: 대상 머신
git-send-stopped = { $to }의 { $branch } 브랜치를 업데이트하지 못했습니다. 대상은 변경되지 않았습니다.
# $ref: 받은 커밋을 둔 전용 ref
git-send-incoming = 받은 커밋은 { $ref }에 있습니다
git-send-reason = { $reason ->
    [diverged] 대상 브랜치에 원본에 없는 커밋이 있습니다
    [branchMoved] 선택한 뒤 대상 브랜치가 변경되었습니다
    [incomingMoved] 받은 커밋을 저장한 ref가 변경되었습니다
    [inOtherWorktree] 대상 머신의 다른 워크트리에서 이 브랜치를 사용 중입니다
   *[blocked] git이 거절했습니다
}
git-send-failed = 커밋 보내기 실패
