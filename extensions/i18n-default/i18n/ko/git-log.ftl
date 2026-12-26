### Git 로그 툴 윈도우(⌘9, apps/desktop/src/git/log): 브랜치 패널 · 필터 바 · 그래프 목록 · 커밋 상세 · 우클릭 메뉴 · 확인 대화상자.

git-log-list = 커밋 로그

## 브랜치 패널. 누르면 그 브랜치로 거른다(⌘ 를 누르면 여럿).

git-log-branches = 브랜치
git-log-branches-head = HEAD
git-log-branches-local = 로컬
git-log-branches-remote = 원격
git-log-branches-tags = 태그
git-log-branches-all = 모든 브랜치

## 필터 바. 텍스트 칸은 16진 7글자 이상이고 그 접두로 시작하는 커밋이 있으면 해시 접두로, 아니면 메시지로 찾는다.

git-log-filter-text = 텍스트/해시
git-log-filter-regex = 정규식
git-log-filter-match-case = 대소문자 구분
git-log-filter-branch = 브랜치
# $count: 고른 브랜치 수
git-log-filter-branch-count = 브랜치 { $count }개
git-log-filter-author = 작성자
git-log-filter-mine = 내 커밋만
git-log-filter-mine-active = 내 커밋
git-log-filter-mine-unknown = 이 저장소에 커밋 메일(user.email)이 설정되어 있지 않습니다
git-log-filter-date = 날짜
git-log-filter-since = 부터
git-log-filter-until = 까지
git-log-filter-path = 경로
git-log-filter-path-hint = 저장소 기준 경로. 여러 개는 쉼표로 구분하고, 쉼표가 있는 경로는 큰따옴표로 감싸세요.
git-log-filter-clear = 필터 초기화
git-log-filter-no-graph = 필터를 사용하면 그래프는 표시되지 않습니다

## 목록의 상태 줄.

git-log-loading = 불러오는 중…
# $count: 커밋 수
git-log-count = 커밋 { $count }개
# $count: 필터에 맞는 커밋 수
git-log-matched = 검색된 커밋 { $count }개
# $count: 해시 접두로 찾은 커밋 수
git-log-matched-hash = 해시로 찾은 커밋 { $count }개
# $message: Host 의 오류 원문
git-log-failed = 로그를 불러오지 못했습니다: { $message }
git-log-empty = 커밋이 없습니다
git-log-no-project = 프로젝트 탭에서만 열 수 있습니다

## 오른쪽 커밋 상세.

git-log-detail-none = 커밋을 선택하세요
# $count: 바뀐 파일 수
git-log-detail-files = 변경 파일 ({ $count })
git-log-detail-files-loading = 변경 파일 불러오는 중…
git-log-detail-parents = 부모
git-log-detail-root = 없음(루트 커밋)
git-log-detail-author = 작성자
git-log-detail-committer = 커미터
git-log-detail-contained-in = 포함하는 브랜치 · 태그
git-log-detail-contained-loading = 검색 중…
git-log-detail-contained-none = 없음
git-log-detail-generated = 자동 생성
git-log-detail-open-commit = 커밋 상세 탭으로 열기
# $count: 고른 커밋 수
git-log-detail-commits = 커밋 { $count }개
# $count: 고른 커밋 수, $max: 변경을 합칠 수 있는 커밋 수의 상한
git-log-detail-too-many = 커밋 { $count }개를 선택했습니다. 합친 변경은 { $max }개까지 볼 수 있습니다.
# $message: Host 의 오류 원문
git-log-detail-failed = 상세 정보를 불러오지 못했습니다: { $message }

## 우클릭 메뉴와 라벨 끌어 놓기 메뉴.

# $name: 브랜치 이름
git-log-menu-checkout-branch = { $name } 체크아웃
git-log-menu-checkout-revision = 이 커밋 체크아웃(분리된 HEAD)
git-log-menu-new-branch = 새 브랜치…
git-log-menu-new-tag = 새 태그…
# $count: 고른 커밋 수
git-log-menu-cherry-pick = { $count ->
        [1] Cherry-pick
       *[other] 커밋 { $count }개 Cherry-pick
    }
git-log-menu-revert = { $count ->
        [1] 커밋 되돌리기(Revert)
       *[other] 커밋 { $count }개 되돌리기(Revert)
    }
git-log-menu-reset = 이 커밋으로 reset
# $mode: soft · mixed · hard · keep
git-log-menu-reset-mode = 이 커밋으로 reset --{ $mode }
git-log-menu-copy-hash = 해시 복사
git-log-menu-show-commit = 커밋 상세 탭으로 열기
git-log-menu-compare = 두 커밋 비교 탭으로 열기
git-log-menu-parent = 부모 커밋으로 이동
git-log-menu-child = 자식 커밋으로 이동
git-log-menu-no-parent = 첫 커밋이라 부모가 없습니다
git-log-menu-no-child = 이 목록에 자식 커밋이 없습니다
git-log-menu-undo-commit = 마지막 커밋 취소…
# $source: 끈 라벨, $target: 놓은 자리
git-log-menu-merge = { $source } → { $target } merge
# $target: 지금 브랜치가 아닌 놓은 자리
git-log-menu-merge-needs-checkout = merge하려면 먼저 { $target } 브랜치를 체크아웃하세요
git-log-menu-rebase = { $source } 브랜치를 { $target } 위로 rebase
# $a, $b: 비교할 두 쪽
git-log-menu-compare-refs = { $a } ↔ { $b } 비교

## 확인 대화상자.

git-log-dialog-new-tag = 새 태그
# $rev: 짧은 해시
git-log-dialog-from = { $rev }에서 만듭니다
git-log-dialog-name-empty = 이름을 입력하세요
git-log-dialog-name-invalid = 사용할 수 없는 이름입니다

## 쓰기의 결과.

# $ref: 움직인 ref, $from · $to: 짧은 해시
git-log-result-moved = { $ref }: { $from } → { $to }
git-log-result-undo = 되돌리기
git-log-result-dismiss = 닫기
git-log-result-stopped = 충돌로 멈췄습니다
git-log-result-stopped-body = 커밋 툴 윈도우에서 충돌을 해결한 뒤 계속하거나 중단하세요
git-log-result-up-to-date = 변경된 내용이 없습니다
# $action: 메뉴 항목 이름
git-log-result-failed = { $action } 실패
git-log-result-copied = 해시를 복사했습니다

## 다른 화면이 로그에서 커밋을 고르게 할 때(액션 git.log.reveal — blame 주석 · 파일 히스토리).

git-log-reveal-action = Git 로그에서 커밋 선택
git-log-reveal-cleared = 필터에 맞지 않는 커밋이라 필터를 초기화했습니다
git-log-reveal-cleared-body = 브랜치, 텍스트, 작성자, 날짜, 경로 필터를 모두 초기화했습니다
# 알림의 단추 — 푼 필터를 되살린다
git-log-reveal-restore = 필터 복원
git-log-reveal-missing = Git 로그에 없는 커밋입니다
# $rev: 짧은 해시
git-log-reveal-missing-body = { $rev }: 어느 브랜치, 태그, HEAD에도 포함되지 않습니다
# $message: Host 의 오류 원문
git-log-reveal-failed = 커밋을 찾지 못했습니다: { $message }

## 마지막 커밋 취소(git/log/log-ops.ts `undoLastCommit`)

git-log-undo-title = 마지막 커밋을 취소할까요?
# $subject: 커밋 제목, $rev: 짧은 해시
git-log-undo-body =
    ‘{ $subject }’({ $rev }) 커밋을 취소합니다.
    변경은 모두 스테이징된 채로 남습니다.
# $refs: 이 커밋이 있는 원격 브랜치
git-log-undo-pushed = 이미 푸시한 커밋입니다({ $refs }). 취소해도 원격에는 남고, 다시 푸시하려면 강제 푸시해야 합니다.
git-log-undo-not-pushed = 아직 푸시하지 않은 커밋입니다.
git-log-undo-push-unknown = 푸시한 커밋인지 확인하지 못했습니다.
git-log-undo-confirm = 커밋 취소
git-log-undo-keep = 그대로 두기
git-log-undo-changed = 마지막 커밋이 바뀌어 취소하지 않았습니다
git-log-undo-detached = 브랜치를 체크아웃하지 않은 상태에서는 취소할 수 없습니다
git-log-undo-merge = 머지 커밋은 취소할 수 없습니다
git-log-undo-root = 첫 커밋은 취소할 수 없습니다
git-log-undo-shallow = 기록의 일부만 받은 저장소라 이전 커밋이 없습니다
git-log-undo-busy = 진행 중인 병합이나 리베이스를 먼저 끝내세요
