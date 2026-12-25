### 에디터 거터의 git 변경 표시 · 인라인 diff 팝업 · blame(apps/desktop/src/git/gutter).

## 액션(액션 찾기에 보인다).

git-gutter-action-next-change = 다음 변경
git-gutter-action-previous-change = 이전 변경
git-gutter-action-toggle-blame = blame 주석 켜기/끄기
git-gutter-action-blame-revision = 리비전의 파일을 blame 주석과 함께 열기

## 변경 표시(거터 막대 · 삼각형의 툴팁).

git-gutter-marker-added = 추가한 줄. 눌러서 변경 보기
git-gutter-marker-modified = 수정한 줄. 눌러서 변경 보기
git-gutter-marker-deleted = 삭제한 줄. 눌러서 변경 보기

## 인라인 diff 팝업.

git-gutter-popup-label = 변경 미리보기
git-gutter-popup-revert = 되돌리기
git-gutter-popup-stage = 스테이징
git-gutter-popup-previous = 이전 변경
git-gutter-popup-next = 다음 변경
git-gutter-popup-close = 닫기
# 몇 번째 변경인지. $index: 1부터, $count: 전체
git-gutter-popup-position = { $index } / { $count }
git-gutter-stage-dirty = 저장한 뒤 스테이징할 수 있습니다
git-gutter-stage-read-only = 읽기 전용 문서라 되돌릴 수 없습니다
git-gutter-staged-already = 이미 스테이징된 변경입니다
git-gutter-stage-inexact = 이 변경만 정확히 스테이징할 수 없습니다. 커밋 툴 윈도우에서 줄을 선택하세요.
git-gutter-stage-disk-changed = 디스크의 파일이 이 문서와 달라 스테이징하지 않았습니다
git-gutter-stage-failed = 스테이징하지 못했습니다: { $message }

## 거터를 끈 까닭(에디터 위 막대).

# $driver: .gitattributes 의 filter 속성이 고른 드라이버 이름(lfs 등)
git-gutter-off-filter = 필터 드라이버 `{ $driver }`를 사용하는 파일이라 Git 변경을 표시하지 않습니다
git-gutter-off-dismiss = 닫기

## blame.

git-blame-uncommitted = 커밋 안 됨
# 현재 줄 끝의 흐린 글씨. $author: 작성자, $when: 「3일 전」 같은 상대 시각, $subject: 커밋 제목
git-blame-inline = { $author }, { $when } · { $subject }
# 주석 칸 툴팁의 작성자 줄(해시 다음 줄, 제목은 그 아래). $date: 작성 시각
git-blame-tooltip-author = { $author } <{ $email }> · { $date }
git-blame-boundary = 첫 커밋이거나 얕은 클론의 끝입니다. 이 줄이 더 오래되었을 수 있습니다.
git-blame-click = 눌러서 Git 로그에서 보기
git-blame-no-moves = 파일 안에서 옮긴 줄은 옮긴 커밋으로 표시됩니다
git-blame-loading = blame을 불러오는 중…
git-blame-failed = blame을 불러오지 못했습니다: { $message }
git-blame-menu-previous = 이 커밋 이전의 blame
git-blame-menu-close = blame 주석 닫기
git-blame-menu-history = 파일 히스토리
