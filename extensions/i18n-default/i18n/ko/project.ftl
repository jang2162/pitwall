### 프로젝트 창: 툴 윈도우 이름과 열기 액션, 에디터 탭, 파일 트리, 상태바, 백그라운드 작업, 알림, 런타임 환경, 프로젝트 신뢰, 파일 감시.

## 툴 윈도우 이름. id 는 툴 윈도우 id(src/layout/project-layout.ts 의 PANELS)를 kebab-case 로 쓴 것이다.

tool-window-project = 프로젝트
tool-window-commit = 커밋
tool-window-database = DB 탐색기
tool-window-flow = 흐름
tool-window-search = 검색
tool-window-structure = 구조
tool-window-run = 실행
tool-window-debug = 디버그
tool-window-problems = 문제
tool-window-terminal = 터미널
tool-window-git = Git
tool-window-query-results = 쿼리 결과
tool-window-search-results = 검색 결과
tool-window-notifications = 알림
tool-window-agent = 에이전트 활동

# $name: 툴 윈도우 이름(tool-window-*)
action-tool-window = { $name } 툴 윈도우
action-tool-window-hide-all = 모든 툴 윈도우 숨기기
action-tool-window-last = 마지막 툴 윈도우로 이동
action-focus-editor = 에디터로 이동
action-layout-preset-default = 레이아웃: 기본
action-layout-preset-git-review = 레이아웃: Git 리뷰
action-layout-preset-db = 레이아웃: DB
action-tool-window-stretch-left = 툴 윈도우 경계를 왼쪽으로
action-tool-window-stretch-right = 툴 윈도우 경계를 오른쪽으로
action-tool-window-stretch-up = 툴 윈도우 경계를 위로
action-tool-window-stretch-down = 툴 윈도우 경계를 아래로

tool-window-bar-left = 왼쪽 툴 윈도우
tool-window-bar-right = 오른쪽 툴 윈도우
tool-window-bar-bottom = 하단 툴 윈도우
tool-window-bar-left-bottom = 왼쪽 아래 툴 윈도우
tool-window-bar-right-bottom = 오른쪽 아래 툴 윈도우
# 툴 윈도우 머리(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46): ⋮ 옵션 메뉴 · — 감추기 단추의 이름과 「옮기기」 항목.
tool-window-header-options = 옵션
tool-window-header-hide = 숨기기
tool-window-header-move-to = 이동
tool-window-header-place-left-top = 왼쪽 위
tool-window-header-place-left-bottom = 왼쪽 아래
tool-window-header-place-right-top = 오른쪽 위
tool-window-header-place-right-bottom = 오른쪽 아래
tool-window-header-place-bottom = 하단
tool-window-header-place-centre = 가운데
tool-window-header-place-floating = 떠 있는 창
# 탭 그룹을 통째로 끌 때 포인터를 따라다닌다. $count: 그룹의 탭 수
dragged-tabs = 탭 { $count }개
# $name: 툴 윈도우 이름(tool-window-*)
tool-window-placeholder = { $name } 툴 윈도우

## 에디터 탭(src/editor). 탭 하나 = 파일 하나, 가운데 그룹이 에디터 그룹이다.

editor-empty = 열린 파일이 없습니다
editor-loading = 불러오는 중…
# $message: 오류 원문
editor-read-failed = 파일을 읽지 못했습니다: { $message }
# $size: 파일 크기(단위 포함, 예: 72.4 MiB)
editor-too-large = 50 MiB가 넘는 파일은 열 수 없습니다({ $size })
# 일반 파일이 아닌 것(FIFO · 장치 · 소켓)은 열면 멈추거나 끝이 없다
editor-special-file = 일반 파일이 아니라서 열 수 없습니다(FIFO, 장치, 소켓)
# $size: 보일 크기(단위 포함, 예: 1.0 MiB)
editor-show-head = 앞부분 { $size } 보기
editor-show-hex = hex로 보기
# $shown: 보인 크기, $size: 파일 크기(둘 다 단위 포함)
editor-head-notice = 앞부분 { $shown }만 표시 중(전체 { $size }) · 읽기 전용
editor-binary-as-text = 바이너리 파일을 텍스트로 표시 중(읽을 수 없는 바이트는 �) · 읽기 전용
editor-read-only-large = 5 MiB가 넘는 파일이라 읽기 전용입니다. 구문 강조와 줄바꿈은 꺼집니다.
# 에디터 팝업(M4-07)의 액션 줄 — 화면 읽기 프로그램이 읽는 이름.
lsp-popup-actions = 팝업 동작
# 내비게이션(M4-08): 선언 · 구현 · 사용처 · 빠른 문서와 그 위치 팝업, 루트 밖 문서(외부 소스 탭).
action-lsp-goto-declaration = 선언으로 이동
action-lsp-goto-implementation = 구현으로 이동
action-lsp-find-usages = 사용처 찾기
action-lsp-quick-documentation = 빠른 문서
# $count: 위치 수
lsp-locations-definitions = 선언 { $count }곳
lsp-locations-implementations = 구현 { $count }곳
# $name: 심볼 이름, $count: 사용처 수
lsp-locations-usages = ‘{ $name }’ 사용처 { $count }곳
lsp-locations-none = 검색 결과가 없습니다
# 위치 팝업의 키 안내(⌘↩ · Ctrl+Enter 는 플랫폼마다 다르게 적는다). $key: 키
lsp-locations-pin = { $key } 검색 결과에 고정
# 루트 밖 문서(외부 소스) 탭의 머리. $server: 그 위치를 돌려준 언어 서버
lsp-outside-bar = 외부 소스 · 읽기 전용 · { $server }
# 디버그 프레임의 루트 밖 소스 탭 머리(M6-18). $adapter: 디버그 어댑터 id
debug-source-bar = 디버그 소스 · 읽기 전용 · { $adapter }
# $message: 오류 원문
lsp-outside-failed = 외부 소스를 열지 못했습니다: { $message }
# $encoding: 짐작한 인코딩 이름(예: EUC-KR, UTF-16LE)
editor-read-only-encoding = UTF-8이 아닌 파일({ $encoding }) · 읽기 전용
editor-read-only-lossy = 손상된 바이트(�)가 있는 파일 · 읽기 전용
# 다른 머신의 문서인데 그 머신과 링크가 끊겼다(src/editor/text-viewer.tsx). $machine: 머신 이름(별명)
editor-offline = { $machine } 연결 끊김. 다시 연결될 때까지 읽기 전용입니다. 저장하지 않은 편집은 탭에 남아 있습니다.
# 링크가 실패로 멈췄다(V1 실기 1회차 O-3) — 까닭은 새 탭의 「원격 호스트」 의 그 호스트 줄
editor-offline-stopped = 자동으로 다시 연결하지 않습니다. 이유는 새 탭의 ‘원격 호스트’에서 확인하세요.
editor-offline-retry = 다시 시도
# 사람이 새 탭에서 끊은 링크(후속 A 리뷰 R-2) — 저절로 다시 붙지 않는다. $machine: 그 머신의 이름(별명)
editor-offline-by-user = { $machine } 연결이 해제되어 읽기 전용입니다. 새 탭의 ‘원격 호스트’에서 다시 연결하세요. 저장하지 않은 편집은 탭에 남아 있습니다.
# hex 뷰어(M1-23)
editor-hex-label = hex · 읽기 전용 · 16바이트/줄
editor-hex-goto-title = 오프셋으로 이동
editor-hex-goto-input = 오프셋(예: 4096, 0x1000)
# $current: 지금 오프셋, $last: 마지막 바이트의 오프셋(둘 다 0x 16진수)
editor-hex-goto-hint = 현재 { $current } · 마지막 { $last }
editor-hex-goto-invalid = 10진수(4096)나 16진수(0x1000, 1000h)로 입력하세요
# $message: 오류 원문
editor-hex-read-failed = 바이트를 읽지 못했습니다: { $message }
# 이미지 뷰어(M1-22)
editor-image-fit = 맞춤
editor-image-actual = 실제 크기
editor-image-zoom = 배율
# $width $height: 픽셀
editor-image-dimensions = { $width } × { $height } px
# $message: 오류
editor-image-read-failed = 이미지를 읽지 못했습니다: { $message }
# Markdown 뷰어(M1-22)
editor-markdown-mode = Markdown 보기
editor-markdown-editor = 에디터
editor-markdown-preview = 미리보기
editor-markdown-split = 나란히
editor-markdown-image-too-large = 50 MiB가 넘는 이미지라 표시하지 않습니다: { $size }
editor-markdown-image-limit = 문서의 이미지가 한도(100 MiB, 50장)를 넘어 표시하지 않습니다
# $path: 열려던 경로
editor-open-failed = 파일을 열지 못했습니다: { $path }
editor-copy-path-failed = 경로를 복사하지 못했습니다
editor-tab-pinned = 고정됨
editor-tab-pin = 탭 고정
editor-tab-unpin = 탭 고정 해제
editor-switcher-label = 탭 전환기
# 탭 머리의 미저장 표시(●)의 이름.
editor-tab-unsaved = 저장하지 않은 편집
# $path: 저장하려던 파일
editor-save-failed = 저장하지 못했습니다: { $path }
# 저장하지 못한 알림의 본문: 편집하는 사이 디스크의 파일이 UTF-8 이 아니게 됐거나 쓰기 권한이 없어졌다.
editor-save-read-only = 파일이 읽기 전용으로 변경되었습니다. 편집은 탭에 남아 있습니다.
# 저장하지 못한 알림의 본문: 다른 머신에 쓸 내용이 조각 쓰기의 상한보다 크다. $limit: 상한(단위 포함)
editor-save-too-large-for-link = 원격 저장 한도({ $limit })를 넘었습니다. 편집은 탭에 남아 있습니다.
# 저장하지 못한 알림의 본문: 다른 머신의 문서인데 그 머신과 링크가 끊겼다.
editor-save-offline = 머신과 연결이 끊겼습니다. 편집은 탭에 남아 있습니다. 다시 연결한 뒤 저장하세요.
# 고른 글을 끌어 놓았는데 그 자리에 넣을 수 없었다. 아무것도 바뀌지 않았다.
editor-drop-refused = 고른 글을 놓지 못했습니다
editor-drop-refused-body = 원래 글은 그대로 있습니다.
# 고른 글을 다른 문서로 끌어 옮겼는데, 넣은 뒤 원래 문서에서 지우지 못했다.
editor-drop-kept = 원래 자리의 글을 지우지 못했습니다
editor-drop-kept-body = 고른 글이 두 문서에 모두 있습니다.

## 외부 변경 배너(src/editor/disk-banner.tsx). 디스크의 파일이 이 탭의 내용과 달라졌을 때.

editor-disk-changed = 디스크의 파일이 변경되었습니다. 이 탭에 저장하지 않은 편집이 있습니다.
editor-disk-take = 디스크 버전 사용
editor-disk-keep = 내 편집 유지
editor-disk-compare = 비교
editor-disk-compare-close = 비교 닫기
editor-disk-compare-mine = 내 편집
editor-disk-compare-disk = 디스크
editor-disk-deleted = 디스크에서 파일이 삭제되었습니다. 저장하면 다시 만듭니다.
# $path: 같은 내용으로 새로 생긴 파일
editor-disk-renamed = 파일 이름이 변경된 것 같습니다: { $path }
editor-disk-open-renamed = 새 이름으로 열기
editor-disk-dismiss = 닫기

## 미저장 확인(src/editor/unsaved-dialog.tsx). 탭 · 창을 닫거나 앱을 끝낼 때.

editor-unsaved-title = 변경 사항을 저장할까요?
# $count: 파일 수, $files: 파일 이름(줄마다 하나)
editor-unsaved-body =
    { $count ->
        [1] 저장하지 않으면 이 파일의 편집이 사라집니다:
       *[other] 저장하지 않으면 파일 { $count }개의 편집이 사라집니다:
    }
    { $files }
editor-unsaved-save = 저장
editor-unsaved-discard = 저장 안 함
editor-unsaved-cancel = 취소
# 「저장」 이 끝나지 않았다(충돌 · 실패). 그 탭의 배너 · 알림을 본다.
editor-unsaved-save-incomplete = 저장하지 못한 파일이 있어 닫지 않았습니다

action-editor-close-tab = 탭 닫기
# ⌘W · 메뉴 「닫기」: 에디터 탭이 있으면 탭, 없으면 창(10-ui 「탭 · 에디터 영역」).
action-editor-close-tab-or-window = 탭 또는 창 닫기
# 프로젝트 탭에서의 같은 액션: 보고 있는 파일 탭을, 열린 파일이 없으면 프로젝트 탭을 닫는다.
action-editor-close-tab-or-project = 에디터 탭 또는 프로젝트 탭 닫기
action-editor-close-other-tabs = 다른 탭 모두 닫기
action-editor-split-right = 오른쪽으로 분할
# 에디터 탭 하나를 제 창으로 떼어 낸다. 되돌아가는 곳은 프로젝트 탭이 있는 창이다.
action-editor-move-to-new-window = 새 창으로 이동
action-editor-move-to-project-window = 프로젝트 창으로 이동
editor-new-window-failed = 새 창을 열지 못했습니다
action-editor-toggle-pin = 탭 고정/고정 해제
action-editor-toggle-maximized = 에디터 최대화/복원
action-editor-copy-path = 절대 경로 복사
# $platform: mac | win | linux
action-editor-reveal =
    { $platform ->
        [mac] Finder에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
action-editor-switcher = 탭 전환기
# ⌘S: 활성 탭의 문서를 저장한다(자동 저장 없음, 결정 M1-D13).
action-editor-save = 저장
action-editor-save-all = 모두 저장

## 에디터 조작(M1-18): 찾기 · 바꾸기 막대(src/editor/find-bar.tsx), 줄로 이동(goto-line.tsx), 편집 키(editor-ops.ts),
## 상태바의 에디터 항목(editor-status.tsx).

action-editor-find = 찾기
action-editor-replace = 바꾸기
action-editor-goto-line = 줄로 이동
action-editor-undo = 실행 취소
action-editor-redo = 다시 실행
action-editor-duplicate-line = 줄 복제
action-editor-delete-line = 줄 삭제
action-editor-move-line-up = 줄을 위로 이동
action-editor-move-line-down = 줄을 아래로 이동
action-editor-comment-line = 줄 주석 전환
action-editor-select-next-occurrence = 다음 일치 항목에 커서 추가
action-editor-skip-occurrence = 다음 일치 항목 건너뛰기
action-editor-unskip-occurrence = 건너뛴 일치 항목으로 돌아가기
action-editor-unselect-occurrence = 마지막에 추가한 커서 해제
action-editor-select-all-occurrences = 모든 일치 항목 선택
action-editor-add-cursor-above = 위 줄에 커서 추가
action-editor-add-cursor-below = 아래 줄에 커서 추가
action-editor-add-cursors-to-line-ends = 선택한 줄 끝마다 커서 추가
action-editor-next-cursor = 다음 커서로 이동
action-editor-previous-cursor = 이전 커서로 이동
action-editor-toggle-column-mode = 컬럼 선택 모드
action-editor-single-cursor = 커서 하나만 남기기
# 언어 서버의 자동완성 · 시그니처 도움말(M4-11)
action-editor-completion = 자동완성
action-editor-parameter-info = 시그니처 도움말
# $cap: 모든 일치 선택의 상한(멀티 커서, M4-14)
editor-occurrences-capped = 일치 항목이 { $cap }개를 넘어 커서 주변 { $cap }곳만 선택했습니다
# $cap: 둘 수 있는 커서 수
editor-cursors-capped = 커서는 { $cap }개까지 추가할 수 있습니다
action-editor-open-as-text = 텍스트로 열기
action-editor-open-as-hex = hex로 열기
action-editor-open-as-default = 기본 뷰어로 열기
action-hex-goto-offset = 오프셋으로 이동

editor-find-label = 파일에서 찾기
editor-find-search = 찾을 내용
editor-find-replace = 바꿀 내용
editor-find-case = 대소문자 구분
editor-find-word = 단어 단위
editor-find-regexp = 정규식
editor-find-previous = 이전 일치(⇧↩)
editor-find-next = 다음 일치(↩)
editor-find-replace-one = 바꾸기
editor-find-replace-all = 모두 바꾸기
editor-find-close = 닫기(Esc)
editor-find-invalid = 잘못된 정규식
editor-find-none = 검색 결과가 없습니다
# 큰 문서에서 아직 일치를 하나도 못 찾은 채 세는 중
editor-find-counting = 세는 중…
# $total: 일치 수(상한에서 멈췄으면 「9999+」 처럼 글자)
editor-find-count = { $total }개
# $current: 고른 일치의 차례, $total: 일치 수
editor-find-count-current = { $current }/{ $total }

## 내비게이션 기록(M4-09, src/editor/navigation-ui.tsx): 뒤로 · 앞으로(⌘[ · ⌘]) · 「최근 위치」 팝업(⌘⇧E).

nav-action-back = 뒤로
nav-action-forward = 앞으로
nav-action-recent-locations = 최근 위치
nav-recent-empty = 위치 기록이 없습니다

editor-goto-title = 줄로 이동
editor-goto-input = 줄[:열]
# $cursor: 지금 커서(줄:열), $lines: 문서의 줄 수
editor-goto-hint = 현재 { $cursor } · 전체 { $lines }줄
editor-goto-invalid = 줄 또는 줄:열로 입력하세요(예: 120:5)
editor-goto-go = 이동
editor-goto-cancel = 취소

# $line · $column: 커서
status-editor-cursor = { $line }:{ $column }
# $chars: 고른 글자 수, $breaks: 고른 범위의 줄바꿈 수
status-editor-selection =
    { $breaks ->
        [0] { $chars }자
       *[other] { $chars }자, 줄바꿈 { $breaks }개
    }
status-editor-cursor-hint = 줄로 이동
# $count: 커서 수(둘 이상 — 멀티 커서, M4-14)
status-editor-cursors = 커서 { $count }개
# 컬럼 선택 모드가 켜져 있다(⌘⇧8)
status-editor-column-mode = 컬럼
status-editor-column-mode-hint = 컬럼 선택 모드: ⇧+화살표 키나 드래그로 사각형 영역을 선택합니다
# $ending: lf | crlf | cr | mixed
status-editor-line-ending =
    { $ending ->
        [lf] LF
        [crlf] CRLF
        [cr] CR
       *[other] 혼합
    }
status-editor-line-ending-hint = 줄 구분 기호
status-editor-encoding-hint = 파일 인코딩
# $encoding: 인코딩 이름(UTF-8)
status-editor-encoding-lossy = { $encoding }(손상된 바이트 있음)
status-editor-language-hint = 이 파일의 언어 변경
language-plain-text = 일반 텍스트
language-popup-label = 언어 선택
language-popup-placeholder = 언어 이름
language-popup-empty = 검색 결과가 없습니다
# $language: 판별한 언어 이름
language-popup-detect = 자동 감지({ $language })
language-popup-popular = 자주 쓰는 언어
language-popup-all = 모든 언어

## 파일 트리(src/file-tree). 프로젝트 툴 윈도우의 내용이다.

file-tree-label = 프로젝트 파일
file-tree-no-root = 프로젝트를 불러오는 중…
file-tree-loading = 불러오는 중…
# $message: Host 의 오류 문장
file-tree-read-failed = 불러오지 못했습니다: { $message }
file-tree-outside = 프로젝트 밖을 가리킴
file-tree-ignored-hide = 무시된 파일 숨기기
file-tree-ignored-show = 무시된 파일 표시
# 누르면 켜고 끄는 버튼. 켜면 `docs/guides` 처럼 한 줄이 된다
file-tree-join-folders = 하위 폴더 하나뿐인 폴더 이어서 표시
tree-search-label = 트리에서 검색
# 여럿을 골라 끈 메뉴 항목의 이유
tree-one-only = 하나만 선택하세요
tree-search-none = 검색 결과가 없습니다
file-tree-copy-relative-path = 상대 경로 복사
action-file-tree-select-in = 프로젝트 뷰에서 선택
action-file-tree-toggle-ignored = 무시된 파일 표시/숨기기
action-file-tree-new-file = 새 파일
action-file-tree-new-folder = 새 폴더
action-file-tree-rename = 이름 바꾸기(프로젝트 뷰)
action-file-tree-delete = 삭제(프로젝트 뷰)
action-file-tree-open-in-terminal = 터미널에서 열기
# 「다음에서 열기」(⌥F1) 팝업의 첫 항목.
open-with-project-view = 프로젝트 뷰
open-with-project-view-no-file = 열린 파일이 없습니다
open-with-project-view-outside = 프로젝트에 포함되지 않은 파일입니다

## 파일 조작(src/file-tree/file-ops.ts · file-dialogs.tsx, M1-21). 트리의 우클릭 메뉴 · ⇧F6 · ⌫ · 드래그 · Finder 드롭.

file-ops-menu-new-file = 새 파일…
file-ops-menu-new-folder = 새 폴더…
file-ops-menu-rename = 이름 바꾸기…
file-ops-menu-delete = 삭제…
file-ops-menu-open-in-terminal = 터미널에서 열기
file-ops-name-new-file = 새 파일
file-ops-name-new-folder = 새 폴더
file-ops-name-rename = 이름 바꾸기
# $folder: 만들 폴더의 경로(프로젝트 기준)
file-ops-name-in = ‘{ $folder }’ 폴더에 만듭니다
# $path: 바꿀 항목의 경로(프로젝트 기준)
file-ops-name-rename-of = ‘{ $path }’의 이름을 바꿉니다
file-ops-name-label = 이름
file-ops-name-empty = 이름을 입력하세요
file-ops-name-separator = 이름에 /와 \는 사용할 수 없습니다
file-ops-name-dots = 사용할 수 없는 이름입니다
file-ops-ok = 확인
file-ops-cancel = 취소
file-ops-delete-title = 휴지통으로 이동할까요?
# $count: 항목 수, $name: 경로(프로젝트 기준, 여럿이면 줄마다 하나)
file-ops-delete-body =
    { $count ->
        [1] { $name }
       *[other]
            항목 { $count }개:
            { $name }
    }
# $files: 파일 이름(줄마다 하나). 그 탭은 닫지 않고 「지워짐」 배너로 남는다 — 저장하면 다시 만든다.
file-ops-delete-unsaved =
    다음 파일에는 저장하지 않은 편집이 있습니다. 탭은 닫히지 않습니다:
    { $files }
file-ops-delete-confirm = 휴지통으로 이동
file-ops-permanent-title = 영구 삭제할까요?
# $files: 항목 이름(줄마다 하나), $reason: 휴지통의 오류 문장
file-ops-permanent-body =
    휴지통으로 이동하지 못했습니다({ $reason }). 다음 항목이 영구 삭제되며 되돌릴 수 없습니다:
    { $files }
file-ops-permanent-confirm = 영구 삭제
# $name: 겹치는 이름
file-ops-exists = 같은 이름이 이미 있습니다: ‘{ $name }’
# $message: 오류 원문
file-ops-create-failed = 만들지 못했습니다: { $message }
file-ops-rename-failed = 이름을 변경하지 못했습니다: { $message }
file-ops-move-failed = 이동하지 못했습니다: { $message }
file-ops-copy-failed = 복사하지 못했습니다: { $message }
file-ops-delete-failed = 삭제하지 못했습니다: { $message }
# $files: 항목 이름(줄마다 하나)
file-ops-delete-permission =
    권한이 없어 삭제하지 못했습니다:
    { $files }
file-ops-drop-task = 항목 복사
# $files: 원본 이름(줄마다 하나)
file-ops-drop-conflicts =
    같은 이름이 있어 복사하지 않았습니다:
    { $files }
file-ops-drop-skipped =
    특수 파일(FIFO, 소켓, 장치)이라 복사하지 않았습니다:
    { $files }
file-ops-drop-cancelled = 복사를 중지했습니다. 이미 복사한 항목은 남아 있습니다.
file-ops-drop-failed = 항목을 복사하지 못했습니다: { $message }

## 툴바(src/layout/project-toolbar.tsx). 단추 이름은 그 단추가 부르는 액션의 이름이라 여기 없다.

toolbar-label = 툴바

## 상태바

status-bar-label = 상태바
status-host-connecting = 연결 중…
status-host-failed = 연결 실패
# 「원격 연결」 항목의 툴팁. $hostId: Host id, $version: 버전, $platform: 그 Host 의 OS/아키텍처(예: macos/aarch64)
status-host-detail = { $hostId } · v{ $version } · { $platform }

## 백그라운드 작업

task-list-label = 백그라운드 작업
# $title: 작업 이름
task-cancel = ‘{ $title }’ 취소
# $count: 상태바에 보이지 않는 다른 작업 수
task-more = +{ $count }
# $title: 작업 이름
task-failed = 작업 실패: { $title }
task-start-failed = 작업을 시작하지 못했습니다
task-cancel-failed = 작업을 취소하지 못했습니다
task-uncancellable = 취소할 수 없음
# Host 가 보내는 작업 제목(`task-title-*` id).
task-title-indexing-files = 파일 목록 만드는 중
task-title-bundle-add-member = 커밋 기록 확인하는 중
task-title-indexing-symbols = 심볼 인덱스 만드는 중
task-title-git-continue = git 작업 계속하는 중
task-title-git-abort = git 작업 중단하는 중
task-title-git-skip = git 작업의 단계 건너뛰는 중
task-title-git-commit = git 커밋하는 중
task-title-git-stage = 변경 사항 스테이징하는 중
task-title-git-unstage = 스테이징 해제하는 중
task-title-git-discard = 변경 사항 버리는 중
task-title-git-trash-untracked = 추적되지 않는 파일을 휴지통으로 이동하는 중
task-title-git-stash-push = stash 만드는 중
task-title-git-stash-apply = stash 적용하는 중
task-title-git-stash-pop = stash 꺼내는 중
task-title-git-stash-drop = stash 삭제하는 중
task-title-git-status = git 상태 불러오는 중
task-title-git-resolve = git 충돌 해결하는 중
task-title-git-merge = git merge 하는 중
task-title-git-cherry-pick = git cherry-pick 하는 중
task-title-git-revert = git revert 하는 중
task-title-git-rebase = git rebase 하는 중
task-title-git-reset = git reset 하는 중
task-title-git-checkout = 체크아웃하는 중
task-title-git-send-receive = 보낸 커밋을 받는 중
task-title-git-send-apply = 받은 커밋을 적용하는 중
task-title-git-branch-create = 브랜치 만드는 중
task-title-git-branch-rename = 브랜치 이름 변경하는 중
task-title-git-branch-delete = 브랜치 삭제하는 중
task-title-git-tag-create = 태그 만드는 중
task-title-git-fetch = 원격을 가져오는 중
task-title-git-pull = pull 하는 중
task-title-git-push = push 하는 중
action-task-demo = 데모 작업 실행
action-task-demo-invalid = 데모 작업 실행(잘못된 인수, 오류 알림 확인용)

## 알림

notifications-empty = 알림이 없습니다
notifications-clear = 모두 삭제
# $count: 아직 보지 않은 오류 알림 수 — 오른쪽 툴 윈도우 바의 알림 단추 이름 · 배지(V1-41)
tool-window-bar-notifications =
    { $count ->
        [0] 알림
       *[other] 알림, 확인하지 않은 오류 { $count }개
    }
# $level: info | warning | error
notification-level =
    { $level ->
        [error] 오류
        [warning] 경고
       *[info] 정보
    }

# $title: 알림 제목, $count: 합친 횟수(2 이상)
notification-repeated = { $title } (×{ $count })

## 런타임 환경

action-runtime-reload = 런타임 환경 새로고침
runtime-reload-failed = 런타임 환경을 새로고침하지 못했습니다
# 상태바 항목(src/runtime/runtime-status.tsx): 어느 제공자가 환경을 만들었는지, 물러났으면 경고.
status-runtime-mise = mise
# $files: mise 설정 파일(줄마다 하나)
status-runtime-mise-hint =
    런타임 환경: mise. 누르면 새로고침합니다.
    { $files }
# $problem: loginShell | notInstalled | notTrusted | failed
status-runtime-fallback =
    { $problem ->
        [notInstalled] mise 없음
        [notTrusted] mise 신뢰 필요
        [failed] mise 실패
       *[loginShell] 로그인 셸 오류
    }
# $problem: 위와 같음, $reason: 오류 원문
status-runtime-fallback-hint =
    { $problem ->
        [notInstalled] 로그인 셸 PATH에 mise가 없어 로그인 셸 환경을 사용합니다.
        [notTrusted] mise가 이 프로젝트의 설정을 신뢰하지 않아 로그인 셸 환경을 사용합니다. 프로젝트에서 `mise trust`를 실행한 뒤 새로고침하세요.
        [failed] mise가 실패해 로그인 셸 환경을 사용합니다.
       *[loginShell] 로그인 셸 환경을 읽지 못해 앱의 환경을 사용합니다.
    }
    { $reason }
    누르면 새로고침합니다.

## 프로젝트 신뢰. 미신뢰 프로젝트에서는 런타임 제공자(mise 등)를 돌리지 않고 로그인 셸 환경만 쓴다.

status-trust-needed = 신뢰하지 않은 프로젝트
status-trust-needed-hint = 신뢰하기 전에는 로그인 셸 환경만 사용합니다. 누르면 신뢰 여부를 선택합니다.
status-trust-unsavable = 신뢰를 저장할 수 없음
status-trust-unsavable-hint = 프로젝트 목록 파일에 저장할 수 없어 이 프로젝트를 신뢰할 수 없습니다. 로그인 셸 환경만 사용합니다.
# $name: 프로젝트 이름
trust-dialog-title = ‘{ $name }’ 프로젝트를 신뢰할까요?
# 프로젝트 이름 · 폴더 이름을 읽지 못했을 때
trust-dialog-title-unnamed = 이 프로젝트를 신뢰할까요?
trust-dialog-body =
    신뢰하면 런타임 설정(mise.toml 등)이 적용되며, 이 설정은 프로젝트의 스크립트를 실행할 수 있습니다.
    신뢰하지 않으면 로그인 셸 환경만 사용합니다. 상태바에서 변경할 수 있습니다.
trust-dialog-trust = 신뢰
trust-dialog-distrust = 신뢰하지 않음
action-project-trust = 이 프로젝트 신뢰…
action-project-untrust = 이 프로젝트 신뢰 해제
trust-save-failed = 프로젝트 신뢰를 저장하지 못했습니다
# 신뢰 저장이 시한 안에 답을 받지 못했다(V1 실기 2회차 F-1). 저장됐을 수도 있다 — 상태바가 다시 읽은 값을 보인다.
trust-save-no-answer = { $seconds }초 동안 응답이 없습니다. 저장되었는지 상태바의 신뢰 표시에서 확인하세요.
bundle-changed = 이 프로젝트의 체크아웃이 변경되었습니다. 다시 열어야 적용됩니다.
bundle-changed-reopen = 다시 열기
bundle-changed-failed = 다시 열지 못했습니다

## 다시 연 창의 마지막 활성 체크아웃(V1 실기 1회차 O-6, src/layout/worktree-session.ts).

last-checkout-machine-gone = { $machine } 머신이 프로젝트에서 제거되어 메인 체크아웃을 열었습니다
last-checkout-gone = 마지막에 사용한 체크아웃이 없어져 메인 체크아웃을 열었습니다: { $checkout }

## 파일 감시. 한도 경고는 Host 가 알림(notification.show)으로 낸다(crates/pw-fs/src/watch). 상태바 항목은 src/fs/file-watch.tsx.

# $root: 감시하는 루트, $seconds: 폴링 간격(초)
fs-watch-limit = 파일 감시 한도(fs.inotify.max_user_watches)를 넘어 일부 폴더는 { $seconds }초마다 확인합니다

status-file-watch-polling = 파일 변경 확인 지연
# $roots: 폴링으로 보는 루트(줄마다 하나)
status-file-watch-polling-hint =
    파일 감시 한도(fs.inotify.max_user_watches)를 넘어 다음 폴더의 변경은 늦게 표시됩니다.
    { $roots }

## 터미널 툴 윈도우

terminal-tabs-label = 터미널 탭
# $index: 같은 이름의 탭 번호(1부터). 1 이면 번호를 붙이지 않는다.
terminal-tab-name =
    { $index ->
        [1] 로컬
       *[other] 로컬 ({ $index })
    }
# 다른 머신의 셸 탭(머신 이름은 옆의 표지가 글로 보인다). $index: 탭 번호
terminal-tab-name-remote =
    { $index ->
        [1] 원격
       *[other] 원격 ({ $index })
    }
terminal-tab-exited = 종료됨
terminal-new-tab = 새 터미널 탭
# $name: 탭 이름
terminal-close-tab = ‘{ $name }’ 닫기
terminal-rename-input = 탭 이름
# $code: 종료 코드. 신호로 끝났으면 none.
terminal-exited =
    { $code ->
        [none] [프로세스가 종료되었습니다]
       *[other] [프로세스가 종료되었습니다: 종료 코드 { $code }]
    }
# $message: Host 가 알린 이유
terminal-start-failed = [터미널을 열지 못했습니다: { $message }]
terminal-no-host = Host에 연결되어 있지 않아 터미널을 열 수 없습니다
terminal-copy-failed = 선택한 텍스트를 복사하지 못했습니다
terminal-paste-failed = 클립보드의 내용을 붙여넣지 못했습니다
# 경로에 제어 문자가 있거나 셸을 모를 때(따옴표 규칙을 모른다)
terminal-drop-refused = 이 셸에 안전하게 입력할 수 없는 경로가 있어 붙여넣지 않았습니다
# 터미널 · 실행 콘솔의 링크에 마우스를 올렸을 때의 도움말. 줄마다 하나다.
# 보이는 글이 그 주소가 아닐 때(프로그램이 다른 주소를 숨겼을 수 있다). $url: 여는 주소
terminal-link-hint-differs = 표시된 텍스트와 실제 주소가 다릅니다
terminal-link-hint-real = 실제 주소: { $url }
# 이름을 잘못 읽을 수 있는 주소(‘@’ 앞의 이름, 닮은 글자의 도메인). $host: 접속하는 호스트
terminal-link-hint-host = 실제 호스트: { $host }
# $key: ⌘ 또는 Ctrl
terminal-link-hint-open = { $key }+클릭하여 열기
# 터미널 · 실행 콘솔의 우클릭 메뉴
terminal-menu = 터미널 메뉴
terminal-menu-open = 열기
terminal-menu-copy-url = 주소 복사
terminal-menu-copy-path = 경로 복사
terminal-menu-copy = 복사
terminal-menu-paste = 붙여넣기
action-terminal-new-tab = 터미널: 새 탭
action-terminal-close-tab = 터미널: 탭 닫기
action-terminal-rename-tab = 터미널: 탭 이름 바꾸기
action-terminal-copy = 터미널: 복사
action-terminal-paste = 터미널: 붙여넣기
# 고른 체크아웃에서 새 탭(다른 기능이 체크아웃을 실어 부른다 — 키 없음)
action-terminal-new-tab-in = 터미널: 선택한 체크아웃에서 새 탭
# 다른 머신의 링크가 다시 붙는 중일 때 탭 머리의 표지
terminal-tab-read-only = 읽기 전용
# $machine: 머신 이름
terminal-tab-read-only-hint = { $machine }에 다시 연결하는 중이라 입력할 수 없습니다
# 다른 머신의 셸인데 그 머신과의 연결이 끊겼을 때(셸은 그 머신에서 돌 수 있다 — 다시 붙으면 잇는다)
terminal-tab-disconnected = 끊김
# $bytes: 다시 붙는 동안 그 머신의 버퍼에서 버려진 앞의 바이트 수
terminal-dropped = [연결이 끊긴 동안 앞부분 { $bytes }바이트가 삭제되었습니다]
# 새 탭을 열 체크아웃 고르기(10-ui.md 2.9 「실행 · 터미널의 대상」)
terminal-target = 새 터미널의 체크아웃
## 원격에서 도는 것이 있는 탭 · 창을 닫을 때(10-ui.md 2.9 「끊긴 머신」)
# $name: 탭 이름, $machine: 머신 이름
remote-close-title-tab = ‘{ $name }’ 터미널이 { $machine }에서 실행 중입니다
# $terminals · $runs: 다른 머신에서 도는 터미널 · 실행 수
remote-close-title-window = 다른 머신에서 실행 중: 터미널 { $terminals }개 · 실행 { $runs }개
remote-close-body = 계속 실행하면 프로젝트를 다시 열 때 이어서 볼 수 있습니다.
remote-close-end = 중지하고 닫기
remote-close-keep = 계속 실행하고 닫기
remote-close-cancel = 취소
# $limit: 머신당 떼어 둘 수 있는 터미널 수
remote-close-limit-title = 닫은 뒤에도 계속 실행할 수 있는 터미널은 머신마다 { $limit }개입니다
# $mine: 끝날 이 프로젝트의 터미널 수, $others: 끝날 다른 프로젝트의 터미널 수
remote-close-limit-body = 계속하면 가장 오래된 터미널이 종료됩니다. 이 프로젝트 { $mine }개 · 다른 프로젝트 { $others }개.
remote-close-limit-confirm = 오래된 터미널 종료하고 닫기
# $message: 그 머신이 알린 이유(미신뢰 프로젝트의 터미널은 둘 수 없다 — 연결과 함께 끝난다)
remote-close-keep-failed = 계속 실행할 수 없습니다: { $message }

# $machine: 그 머신 이름 — 다시 연 창이 두고 닫은 머신에 다시 붙지 못했다(terminal/reattach.tsx)
remote-reattach-failed = { $machine }에 다시 연결하지 못했습니다. 이 머신에서 실행 중인 터미널과 실행이 표시되지 않습니다.
remote-reattach-changed = { $machine } 주소에서 다른 머신이 응답해 연결하지 않았습니다. 실행 중인 터미널과 실행이 표시되지 않습니다.
remote-reattach-gone = 이 프로젝트에서 { $machine } 체크아웃이 제거되었습니다. 실행 중인 터미널과 실행이 표시되지 않습니다.
remote-reattach-retry = 다시 시도
remote-reattach-dismiss = 닫기

## 전체에서 찾기(src/search). ⌘⇧F 팝업과 「검색 결과」 툴 윈도우.

action-find-in-files = 파일 내용 검색
find-placeholder = 검색할 내용
find-match-case = 대소문자 구분
find-whole-word = 단어 단위
find-regex = 정규식
find-exclude-vendored = 벤더 · 생성 파일 제외
find-scope-project = 프로젝트
find-scope-folder = 폴더
find-folder-label = 검색할 폴더(프로젝트 기준)
find-mask-label = 파일 마스크
find-mask-placeholder = 예: *.rs, !*_test.rs
find-searching = 검색 중…
# $lines: 일치한 줄 수, $files: 파일 수
find-summary = { $lines }줄 · 파일 { $files }개
# 결과 상한(1만 줄)을 넘었을 때
find-more = 더 있음
find-cancelled = 중지됨
# $message: Host 가 알린 이유(잘못된 정규식 · 글롭 등)
find-failed = 검색하지 못했습니다: { $message }
# Host 의 동시 검색 상한에 걸렸다
find-busy = 다른 검색이 진행 중이라 시작하지 못했습니다. 잠시 뒤 다시 검색하세요.
find-empty = 검색 결과가 없습니다
find-stop = 중지
find-pin = 툴 윈도우에서 열기
find-preview-label = 미리보기
find-preview-loading = 불러오는 중…
# $message: Host 가 알린 이유
find-preview-failed = 미리보기를 불러오지 못했습니다: { $message }
find-results-empty = 고정한 검색 결과가 없습니다. ‘파일 내용 검색’에서 ‘툴 윈도우에서 열기’를 누르세요.
# $query: 찾은 글자
find-results-title = ‘{ $query }’
find-in-folder = 이 폴더에서 검색

## Git. 쓰기를 끈 경고는 Host 가 알림(notification.show)으로 한 번 낸다(crates/pw-git). 본문은 그 git 실행 파일의 경로다.

# $version: 그 git 의 버전(읽지 못했으면 그 이유), $required: 쓰기에 필요한 가장 낮은 버전
git-too-old = git { $version } 버전에서는 커밋, 브랜치 같은 변경 작업을 할 수 없습니다. { $required } 이상으로 업데이트하세요.

## DB. 아무도 다시 붙지 않은 열린 트랜잭션을 Host 가 롤백하면 알림(notification.show)으로 낸다(crates/pw-db/src/session.rs). 같은 롤백은
## 다음에 창이 열릴 때 db.session.unattendedRollbacks 로도 읽힌다.

# $connection: 연결 이름, $minutes: 창이 돌아오기를 기다린 시간(분)
db-unattended-transaction-rolled-back = { $connection }: { $minutes }분 동안 프로젝트를 다시 열지 않아 트랜잭션을 롤백했습니다
# $connection: 연결 이름
db-closed-transaction-rolled-back = { $connection }: 프로젝트 탭이 닫혀 트랜잭션을 롤백했습니다

## git 인증(src/git/git-prompts.tsx). git 이나 ssh 가 암호 · 토큰 · 키 암호 · 호스트 키 확인을 묻는다.
## 다이얼로그의 질문은 git · ssh 가 준 문장 그대로이고 번역하지 않는다.

# $asker: git | ssh(원격 호스트를 붙이는 ssh)
git-askpass-title =
    { $asker ->
        [ssh] ssh 인증 정보 입력
       *[git] git 인증 정보 입력
    }
git-askpass-confirm-title =
    { $asker ->
        [ssh] ssh 확인 요청
       *[git] git 확인 요청
    }
git-askpass-host-key-title = 처음 연결하는 호스트입니다. 연결할까요?
git-askpass-machine = 요청한 머신: { $machine }
git-askpass-notice-title =
    { $asker ->
        [ssh] ssh가 보안 키를 기다립니다
       *[git] git이 보안 키를 기다립니다
    }
# $host: 이 Desktop 의 원격 호스트 목록에 있는 이름
git-askpass-remote-host = 원격 호스트: { $host }
# 뜬 뒤 칸이나 단추를 잠근 동안
git-askpass-locked = 실수로 누르지 않도록 잠시 잠겨 있습니다
git-askpass-input = 답
git-askpass-submit = 확인
git-askpass-cancel = 취소
git-askpass-yes = 예
git-askpass-no = 아니오
git-askpass-dismiss = 닫기

## git 상태(src/git/git-status-mark.tsx). 파일 트리 행 · 에디터 탭의 글자(M · A · D …)가 읽히는 이름과 툴팁.

git-status-added = 추가됨
git-status-modified = 수정됨
git-status-deleted = 삭제됨
git-status-renamed = 이름 변경됨
git-status-copied = 복사됨
git-status-type-changed = 종류 변경됨
git-status-untracked = 추적되지 않음
git-status-conflicted = 충돌
git-status-conflict-both-modified = 충돌: 양쪽에서 수정
git-status-conflict-both-added = 충돌: 양쪽에서 추가
git-status-conflict-both-deleted = 충돌: 양쪽에서 삭제
git-status-conflict-added-by-us = 충돌: 한쪽에서만 추가
git-status-conflict-added-by-them = 충돌: 한쪽에서만 추가
git-status-conflict-deleted-by-us = 충돌: 한쪽에서 삭제
git-status-conflict-deleted-by-them = 충돌: 한쪽에서 삭제
# $change: 변경 이름(git-status-*)
git-status-staged = 스테이징됨: { $change }
# $change: 변경 이름(git-status-*)
git-status-unstaged = 작업 트리: { $change }
# 폴더의 색: 그 아래에 바뀐 파일이 있다
git-status-folder = 변경된 파일 있음

## 브랜치(src/git/branch-*.tsx, M2-13). 상태바의 브랜치 항목 · 브랜치 팝업(⌃⇧B) · VCS 작업 팝업(⌃V).
action-git-branches = 브랜치…
action-git-vcs-operations = VCS 작업…
# 상태바 항목의 툴팁: 잡은 저장소(작업 트리 꼭대기)
branch-status-repository = 저장소: { $path }
# 스크린 리더 이름. $name: 「main ↑1↓2 MERGING」
branch-status-label = 브랜치 { $name }
branch-status-unsupported = 지원하지 않는 저장소
branch-status-unsupported-detail = 이 저장소의 ref 형식(reftable)을 지원하지 않아 git 기능을 사용할 수 없습니다. 터미널의 git은 사용할 수 있습니다.
branch-status-detached = 분리된 HEAD
# 진행 중 작업의 표지(git 의 프롬프트와 같은 글). $kind: merge · rebase · cherryPick · revert · bisect · am
branch-status-operation = { $kind ->
        [merge] MERGING
        [rebase] REBASING
        [cherryPick] CHERRY-PICKING
        [revert] REVERTING
        [bisect] BISECTING
       *[other] AM
    }
branch-popup-label = 브랜치
branch-popup-placeholder = 브랜치 · 태그 · 워크트리 검색
branch-popup-empty = 검색 결과가 없습니다
branch-popup-loading = 브랜치를 불러오는 중…
branch-popup-no-repository = git 저장소가 아닙니다
branch-popup-failed = 브랜치를 불러오지 못했습니다: { $message }
branch-group-favorites = 즐겨찾기
branch-group-local = 로컬
branch-group-remote = 원격
branch-group-tags = 태그
branch-group-worktrees = 워크트리
branch-group-checkouts = 다른 머신의 체크아웃
branch-new = 새 브랜치…
branch-current = 현재
branch-favorite = 즐겨찾기에 추가
branch-unfavorite = 즐겨찾기에서 제거
branch-worktree-main = 메인
branch-worktree-current = 이 탭
branch-worktree-missing = 폴더 없음
branch-worktree-locked = 잠김
branch-worktree-other = 이 탭에서 열 수 없음
branch-back = 뒤로
branch-checkout = 체크아웃
# 원격 브랜치를 따를 로컬 브랜치 이름을 묻는다(같은 이름이 이미 있을 때). $local: 원격 브랜치(origin/x)
branch-checkout-tracking = { $local } 브랜치를 추적할 로컬 브랜치 이름
branch-new-from = { $name }에서 새 브랜치…
branch-merge = { $name } → { $current } merge
branch-rebase = { $current } 브랜치를 { $name } 위로 rebase
branch-compare = { $current } 브랜치와 비교
branch-rename = 이름 바꾸기…
# $count: 고른 브랜치 수
branch-delete-many = 브랜치 { $count }개 삭제
branch-one-only = 브랜치를 하나만 선택하세요
branch-local-only = 로컬 브랜치만 삭제할 수 있습니다
branch-not-current = 현재 브랜치에는 사용할 수 없습니다
branch-pick-first = 브랜치를 선택하세요
branch-tree-current = 현재 브랜치
# $commit: 짧은 해시
branch-tree-detached = 분리된 HEAD ({ $commit })
branch-tree-ahead = 푸시하지 않은 커밋 { $count }개
branch-tree-behind = 풀하지 않은 커밋 { $count }개
branch-tree-even = 원격 브랜치와 같습니다
branch-tree-as-of-fetch = 마지막으로 가져온(fetch) 때 기준입니다
# $name: 원격 브랜치 이름
branch-tree-gone = 원격에서 삭제된 브랜치: { $name }
branch-tree-no-upstream = 연결된 원격 브랜치가 없습니다
# $ago: 지난 시간(「3시간 전」)
branch-tree-fetched = { $ago } 가져옴
branch-tree-never-fetched = 가져온 적 없음
branch-tree-tools = 브랜치 도구
branch-tree-expand-all = 모두 펼치기
branch-tree-collapse-all = 모두 접기
branch-delete = 삭제
branch-new-hint = { $start }에서 만들고 체크아웃합니다
branch-name-empty = 이름을 입력하세요
branch-name-bad = 사용할 수 없거나 이미 있는 이름입니다
branch-merge-title = { $name } 브랜치를 { $current }에 merge할까요?
branch-rebase-title = { $current } 브랜치를 { $name } 위로 rebase할까요?
branch-history-body = 충돌이 나면 멈춥니다. 해결한 뒤 계속하거나 중단할 수 있습니다.
branch-proceed = 진행
branch-result-checked-out = { $name } 브랜치를 체크아웃했습니다
branch-result-created = { $name } 브랜치를 만들었습니다
branch-result-renamed = 브랜치 이름을 변경했습니다: { $name }
# $commit: 지운 브랜치가 가리키던 짧은 해시 — 같은 이름으로 다시 만들 수 있다
branch-result-deleted = { $name } 브랜치를 삭제했습니다({ $commit })
branch-result-merged = { $name } 브랜치를 merge했습니다
branch-result-rebased = { $name } 위로 rebase했습니다
branch-result-up-to-date = 이미 최신입니다
branch-result-stopped = 충돌로 멈췄습니다. 충돌을 해결한 뒤 계속하세요.
branch-result-failed = { $what } 실패
branch-compare-missing = 이 탭에서는 비교할 수 없습니다
vcs-popup-label = VCS 작업
vcs-popup-placeholder = 작업 검색
vcs-popup-empty = 사용할 수 있는 git 작업이 없습니다

## git 문서(src/git/documents · src/git/diff, M2-15): diff 뷰 · 커밋 상세 · 두 커밋 비교 · 리비전의 파일. 해시는 앞 7글자다.

action-git-show-commit = 커밋 상세 열기
action-git-compare-commits = 두 커밋 비교
action-git-open-revision-file = 리비전의 파일 열기
action-diff-next-change = 다음 변경(diff)
action-diff-previous-change = 이전 변경(diff)
git-doc-commit-title = 커밋 { $hash }
git-doc-compare-title = { $a } ↔ { $b }
git-doc-revision-title = { $name } ({ $hash })
# 리비전 blame 문서(M2-17). $name: 파일 이름, $hash: 짧은 해시
git-doc-blame-title = { $name } (blame { $hash })
git-doc-loading = 불러오는 중…
git-doc-failed = 열지 못했습니다: { $message }
git-doc-bad-args = { $action }: 전달한 값이 올바르지 않습니다
git-doc-author = 작성자
git-doc-committer = 커미터
git-doc-parents = 부모
git-doc-no-parents = 없음(루트 커밋)
git-doc-shallow = 얕은 클론이라 부모 커밋이 없습니다
git-doc-files = 변경된 파일 { $count }개
git-doc-no-files = 변경된 파일이 없습니다
git-doc-compare-heading = { $a } → { $b }
git-doc-revision-bar = 리비전 { $hash } · 읽기 전용
git-doc-pick-file = 파일을 선택하세요
git-diff-mode = diff 보기
git-diff-split = 나란히
git-diff-unified = 통합
git-diff-ignore-whitespace = 공백 무시
git-diff-next = 다음 변경
git-diff-previous = 이전 변경
git-diff-changes = 변경 { $count }곳
git-diff-unchanged-lines = 변경되지 않은 줄 $줄
git-diff-generated = 자동 생성 파일이라 접어 두었습니다(+{ $added } −{ $removed })
git-diff-expand = 펼치기
git-diff-too-large = 파일이 너무 커서 diff를 표시할 수 없습니다
git-diff-binary = 바이너리 파일이라 diff를 표시할 수 없습니다
git-diff-submodule = 서브모듈 커밋 { $old } → { $new }
git-diff-submodule-none = (없음)
git-diff-error = 파일을 읽지 못했습니다: { $message }
git-diff-no-content-change = 내용은 변경되지 않았습니다
git-diff-mode-change = 모드 { $old } → { $new }
git-diff-renamed = 이전 이름: { $old }
git-diff-side-unreadable = 한쪽 내용을 텍스트로 표시할 수 없습니다

## rename · 코드 액션 · 일괄 편집(15-m4-plan M4-12)
lsp-edit-action-rename = 이름 바꾸기
lsp-edit-action-code-actions = 코드 액션과 빠른 수정 보기
lsp-edit-action-undo-last = 마지막 일괄 편집 되돌리기
lsp-edit-quick-fix = 빠른 수정
lsp-edit-rename-input = 새 이름
lsp-edit-rename-hint = ↩ 이름 바꾸기 · Esc 취소
lsp-edit-rename-invalid = 여기서는 이름을 변경할 수 없습니다
# $message: 언어 서버가 준 까닭
lsp-edit-rename-invalid-reason = 여기서는 이름을 변경할 수 없습니다: { $message }
# 서버가 진행(색인 등)을 걸고 있어 답을 믿을 수 없다 — rename 의 까닭 없는 거절, 그 사이의 포맷 답(M4-13)
lsp-server-not-ready = 언어 서버를 준비하는 중입니다. 잠시 뒤 다시 시도하세요.
# $message: 언어 서버가 준 오류
lsp-edit-rename-failed = 이름을 변경하지 못했습니다: { $message }
lsp-edit-code-actions = 코드 액션
lsp-edit-code-actions-none = 사용할 수 있는 코드 액션이 없습니다
# $message: 언어 서버 · 적용기가 준 오류
lsp-edit-code-action-failed = 코드 액션을 적용하지 못했습니다: { $message }
lsp-edit-machines = 두 머신의 파일을 함께 변경하는 편집이라 적용하지 않았습니다. 변경한 파일은 없습니다.
lsp-edit-outside-checkout = 다른 체크아웃의 파일을 변경하는 편집이라 적용하지 않았습니다. 변경한 파일은 없습니다. 다른 워크트리의 파일이면 그 워크트리로 전환한 뒤 다시 시도하세요.
lsp-edit-stale = 파일이 변경되었습니다. 다시 시도하세요.
# $files: 다른 창에서 연 파일 이름(쉼표로 이음)
lsp-edit-foreign = 다른 탭이나 창에서 열린 파일이 있습니다. 저장한 뒤 다시 시도하세요: { $files }
lsp-edit-ended = 명령이 끝나 편집을 적용하지 않았습니다
# $message: 거절한 까닭(영어 원문)
lsp-edit-refused = 적용할 수 없는 편집입니다: { $message }
# $message: 오류 원문
lsp-edit-failed = 편집을 적용하지 못했습니다: { $message }
# $count: 디스크에 쓴 파일 수(에디터에만 넣은 문서 포함)
lsp-edit-applied = 파일 { $count }개를 변경했습니다
# $files: 파일 이름 목록
lsp-edit-editor-only = 저장하지 않은 편집이 있어 디스크에는 저장하지 않았습니다: { $files }
lsp-edit-not-written = 파일이 변경되어 저장하지 못했습니다: { $files }
lsp-edit-undo = 되돌리기
# $count: 되돌린 파일 수
lsp-edit-reverted = 파일 { $count }개를 되돌렸습니다
lsp-edit-not-reverted = 이후에 수정되어 되돌리지 않은 파일: { $files }
lsp-edit-nothing-to-undo = 되돌릴 편집이 없습니다
# $count: 바뀔 파일 수
lsp-edit-preview-title = 변경할 파일 { $count }개
lsp-edit-preview-apply = 적용
lsp-edit-preview-cancel = 취소
lsp-edit-preview-editor-only = 저장하지 않은 편집이 있어 에디터에만 적용
# $lines: 바뀌는 줄 수
lsp-edit-preview-lines = { $lines }줄
lsp-edit-preview-create = 새 파일
# $from: 옛 이름
lsp-edit-preview-rename = 이전 이름: { $from }
lsp-edit-preview-delete = 삭제

# 포맷(15-m4-plan M4-13, src/lsp/format.ts)
lsp-format-action = 코드 포맷
lsp-format-no-formatter = 이 언어의 포매터가 없습니다
lsp-format-stale = 문서가 변경되어 포맷 결과를 적용하지 않았습니다. 다시 시도하세요.
lsp-format-timed-out = 10초 안에 끝나지 않아 포맷을 중지했습니다. 문서는 변경되지 않았습니다.
# $message: 언어 서버가 준 오류
lsp-format-failed = 포맷하지 못했습니다: { $message }
# $message: 거절한 까닭(영어 원문)
lsp-format-refused = 언어 서버의 포맷 결과를 적용할 수 없습니다: { $message }

## 구조 툴 윈도우 · 파일 구조 팝업(src/structure, M4-10). 서버가 준 이름은 글로만 보인다.
# 출처 표지. $server: 언어 서버 id(rust-analyzer)
structure-source-lsp = LSP · { $server }
structure-source-index = 인덱스
structure-source-label = 심볼 출처
structure-tree = 구조
structure-follow-cursor = 커서 따라가기
structure-sort-name = 이름순 정렬
structure-empty-none = 열린 파일이 없습니다
structure-empty-loading = 심볼을 불러오는 중…
structure-empty-symbols = 심볼이 없습니다
structure-failed = 심볼을 불러오지 못했습니다
structure-truncated = 심볼이 많아 일부만 표시합니다
structure-too-large = 파일이 너무 커서 심볼을 표시할 수 없습니다
structure-server-failed = 언어 서버가 응답하지 않아 이전 심볼을 표시합니다
structure-action-file-structure = 파일 구조
structure-popup-placeholder = 심볼 이름 필터
structure-popup-empty = 검색 결과가 없습니다
# $count: 보이지 않는 줄 수
structure-popup-more = { $count }줄 더 있습니다. 검색어를 더 입력하세요.
# 화면 읽기 프로그램용 줄 이름. $name: 심볼 이름, $kind: 종류
structure-row = { $name }, { $kind }
structure-kind-module = 모듈
structure-kind-class = 클래스
structure-kind-method = 메서드
structure-kind-property = 속성
structure-kind-field = 필드
structure-kind-constructor = 생성자
structure-kind-enum = 열거형
structure-kind-interface = 인터페이스
structure-kind-function = 함수
structure-kind-variable = 변수
structure-kind-constant = 상수
structure-kind-value = 값
structure-kind-enum-member = 열거 항목
structure-kind-struct = 구조체
structure-kind-event = 이벤트
structure-kind-operator = 연산자
structure-kind-type-parameter = 타입 매개변수
structure-kind-trait = 트레이트
structure-kind-type-alias = 타입 별칭
structure-kind-macro = 매크로
structure-kind-impl = 구현
structure-kind-symbol = 심볼

# 진단 · 문제 툴 윈도우(M4-06 — src/lsp/problems.tsx · diagnostics.ts)
lsp-problems-title = 문제
lsp-problems-current-file = 현재 파일
lsp-problems-project = 프로젝트
lsp-problems-filter = 심각도 필터
lsp-problems-loading = 진단을 불러오는 중…
lsp-problems-empty = 문제가 없습니다
lsp-problems-no-file = 열린 파일이 없습니다
# $perFile · $perProject: 상한(파일당 · 프로젝트)
lsp-problems-truncated = 진단이 많아 일부만 표시합니다(파일당 { $perFile }개, 프로젝트 { $perProject }개까지)
# $count: 그 파일에서 보이는 진단 수, $truncated: yes · no(상한에 걸림)
lsp-problems-file-count =
    { $truncated ->
        [yes] { $count }개 이상
       *[no] { $count }개
    }
lsp-severity-error = 오류
lsp-severity-warning = 경고
lsp-severity-information = 정보
lsp-severity-hint = 힌트
# $server: 언어 서버 id, $code: 출처와 진단 코드(예: rustc E0308)
lsp-diagnostic-source = { $server } · { $code }
lsp-diagnostic-open-docs = 설명 보기
lsp-diagnostic-related = 관련 위치
# 상태바 항목. $errors · $warnings: 수, $truncated: yes · no
lsp-problems-status =
    { $truncated ->
        [yes] 오류 { $errors }개 이상, 경고 { $warnings }개 이상. 문제 툴 윈도우 열기
       *[no] 오류 { $errors }개, 경고 { $warnings }개. 문제 툴 윈도우 열기
    }
action-editor-next-error = 다음 오류
action-editor-previous-error = 이전 오류

## 창 안을 나눈 칸의 손잡이 이름. 화면 읽기 프로그램이 크기(「240픽셀」)와 함께 읽는다.

pane-branches = 브랜치 목록 너비
pane-commit-detail = 커밋 상세 너비
pane-changed-files = 변경 파일 높이
pane-chosen-commits = 선택한 커밋 높이
pane-changes-tree = 변경 파일 너비
pane-commit-message = 커밋 메시지 높이
pane-diff-old = 왼쪽 버전 너비
pane-history = 히스토리 목록 높이
pane-merge-left = 왼쪽 버전 너비
pane-merge-right = 오른쪽 버전 너비
pane-redis-keys = 키 목록 너비
pane-redis-console = 명령 콘솔 높이
pane-cell-detail = 셀 상세 너비
pane-cell-editor = 값 편집 너비
pane-run-history = 실행 기록 너비
pane-frames = 프레임 너비
pane-find-preview = 미리보기 높이

## 파일 목록의 메뉴 · 단축키(git/files/file-menu.tsx): 변경 파일, 커밋 툴 윈도우, 충돌 목록.

git-files-open = 파일 열기
git-files-open-revision = 이 리비전의 파일 열기
git-files-diff = diff 열기
git-files-diff-local = 작업 폴더의 파일과 비교
files-copy = 복사
action-files-copy = 파일 복사
git-files-copy-name = 파일 이름 복사
git-files-select-all = 파일 모두 선택
# $count: 고른 파일 수. 메뉴의 접근성 이름
git-files-chosen = 파일 { $count }개
# 여기부터 항목이 꺼진 이유. $max: 한 번에 여는 파일 수
git-files-too-many = 한 번에 { $max }개까지 열 수 있습니다
git-files-one-only = 파일을 하나만 선택하세요
git-files-other-machine = 다른 머신에 있는 파일입니다
git-files-no-history = 커밋한 적이 없는 파일입니다
git-files-missing = 지금 작업 폴더에 없는 파일입니다
git-files-folder = 파일이 아니라 폴더입니다
git-files-outside = 프로젝트 폴더 밖에 있는 파일입니다
# $count: 그런 이름의 수
git-files-copied-quoted = 이름에 줄바꿈이나 제어 문자가 있어 { $count }개를 따옴표로 감싸 복사했습니다
git-files-copied-hidden = 복사한 이름 { $count }개에 보이지 않는 문자가 있습니다
# $message: 오류 원문
git-files-failed = 파일 작업을 하지 못했습니다: { $message }
