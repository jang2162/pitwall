### 모든 창이 함께 쓰는 문자열: 액션, 액션 찾기 · Search Everywhere, 테마 · 언어 고르기, 키맵 파일 오류, 다음에서 열기.

# 그 언어로 쓴 그 언어의 이름. 언어 고르기는 언어마다 그 언어의 이 메시지로 이름을 보여 준다.
language-name = 한국어

window-title-settings = 설정

action-find = 액션 찾기
action-settings = 설정
action-cli-install = Shell 명령 설치
action-window-close = 창 닫기
# $theme: light | dark | system
action-theme =
    { $theme ->
        [light] 테마: 라이트
        [dark] 테마: 다크
       *[system] 테마: 시스템
    }
# $name: 그 언어로 쓴 그 언어의 이름(그 언어의 language-name)
action-language = 언어: { $name }
action-language-system = 언어: 시스템

find-action-label = 액션 찾기
find-action-placeholder = 액션 이름
find-action-empty = 맞는 액션이 없다
# $reason: OS 가 그 키를 가져가는 이유
find-action-reserved = OS 예약 키({ $reason }) — 앱에 오지 않는다

theme-switcher-label = 테마
theme-system = 시스템 테마
theme-light = 라이트 테마
theme-dark = 다크 테마

# $error: keymap.toml 의 문제
keymap-file-error = 키맵 파일 오류 — 이전 키맵을 쓰는 중: { $error }
# $warnings: 경고들을 "; " 로 이은 것
keymap-file-warning = 키맵 파일 경고: { $warnings }


## Search Everywhere(⇧⇧)와 그 탭 — 파일로 이동(⌘⇧O) · 최근 파일(⌘E) · 프로젝트 스위처(⌘⇧P). src/search-everywhere.

action-search-everywhere = 모든 곳에서 찾기
action-goto-file = 파일로 이동
action-recent-files = 최근 파일
action-project-switcher = 프로젝트 전환
search-everywhere-label = 모든 곳에서 찾기
search-recent-files-label = 최근 파일
search-tab-all = 전체
search-tab-files = 파일
search-tab-actions = 액션
search-tab-projects = 프로젝트
search-tab-branches = 브랜치
search-tab-db-objects = DB 객체
search-placeholder-all = 파일 · 심볼 · 액션 · 프로젝트 · 브랜치 · DB 객체
search-placeholder-files = 파일 이름 — 「이름:줄」 이면 그 줄로
search-placeholder-projects = 프로젝트 이름
search-placeholder-branches = 브랜치 · 태그 이름
search-placeholder-db-objects = 테이블 · 뷰 이름(탐색기에서 읽은 것만)
search-placeholder-recent-files = 파일 이름
search-empty = 맞는 것이 없다
search-more = 더 보기
search-no-recent-files = 이 프로젝트에서 연 파일이 아직 없다
search-files-searching = 찾는 중…
search-files-busy = 파일 검색이 바쁘다 — 잠시 뒤 다시 찾는다
# $message: 실패 이유
search-failed = 찾지 못했다: { $message }
# $shown: 보이는 수, $matched: 맞은 수
search-files-truncated = { $matched }개 중 { $shown }개
# $line: 갈 줄(1부터)
search-files-at-line = { $line }줄
search-recent-badge = 최근
search-current-project = 이 탭
# 묶음(한 저장소의 여러 머신 체크아웃)의 머신 표지 — 웰컴 · 프로젝트 스위처의 프로젝트 줄
machine-this = 이 컴퓨터
machine-marks-label = 머신
machine-mark-title = 머신: { $machine }
machine-on = { $machine } 의 체크아웃에서 합니다
search-db-table = 테이블
search-db-view = 뷰
# $key: ⌘↩ · Ctrl+Enter
search-db-open-data = { $key } 데이터
search-db-none = 캐시된 이름이 없다 — DB 탐색기에서 연결을 펼치면 그 이름이 여기에 보인다
search-db-untrusted = 신뢰하지 않은 프로젝트라 DB 객체를 보이지 않는다
search-db-truncated = 캐시된 이름이 많아 앞부분만 찾는다

## 심볼로 이동(⌘⌥O) · 클래스로 이동(⌘O) · Search Everywhere 의 심볼 탭(M4-16). src/search-everywhere/symbol-tab.tsx.

action-goto-symbol = 심볼로 이동
action-goto-class = 클래스로 이동
search-tab-symbols = 심볼
search-classes-label = 클래스로 이동
search-placeholder-symbols = 함수 · 타입 · 메서드 이름
search-placeholder-classes = 클래스 · 구조체 · 인터페이스 · 열거 이름
search-symbols-busy = 심볼 인덱스가 바쁘다 — 잠시 뒤 다시 찾는다
search-symbols-waiting-server = 언어 서버의 결과를 기다리는 중…
search-symbols-suspended = 파일 목록이 취소돼 심볼을 찾지 못했다
search-symbols-rebuild = 다시 만들기
search-symbols-outside = 외부
# $line: 줄(1부터)
search-symbols-at = { $line }줄
search-symbol-kind-module = 모듈
search-symbol-kind-class = 클래스
search-symbol-kind-struct = 구조체
search-symbol-kind-interface = 인터페이스
search-symbol-kind-trait = 트레이트
search-symbol-kind-enum = 열거
search-symbol-kind-enumMember = 열거 항목
search-symbol-kind-typeAlias = 타입 별칭
search-symbol-kind-function = 함수
search-symbol-kind-method = 메서드
search-symbol-kind-constructor = 생성자
search-symbol-kind-field = 필드
search-symbol-kind-property = 속성
search-symbol-kind-constant = 상수
search-symbol-kind-variable = 변수
search-symbol-kind-macro = 매크로
search-symbol-kind-impl = 구현

## 설정 창의 외관과 「외부 도구 > Orca 에서 Pitwall 열기」(docs/design/04-features.md F8-6). 키는 apps/desktop/src/settings/strings.ts 가 잇는다.

settings-appearance = 외관
settings-theme = 테마
settings-language = 언어
settings-language-system = 시스템
# $error: 설정을 저장하지 못한 이유
settings-language-failed = 언어를 바꾸지 못했다: { $error }

settings-orca-title = Orca 에서 Pitwall 열기
settings-orca-intro = Orca 의 Settings → General → Open in menu 에 앱을 추가하고 아래 값을 적는다. Orca 는 워크트리 폴더나 파일의 절대 경로를 명령 뒤에 붙여 실행한다.
settings-orca-label = 라벨
settings-orca-command = 명령
settings-orca-copy = 복사
# $value: 복사할 값
settings-orca-copy-value = { $value } 복사
settings-orca-copied = 복사했다
# $error: 클립보드에 쓰지 못한 이유
settings-orca-copy-failed = 복사하지 못했다: { $error }
settings-orca-checking = 검사하는 중…
# $error: 검사가 실패한 이유
settings-orca-check-failed = 검사하지 못했다: { $error }
settings-orca-recheck = 다시 검사
settings-orca-installed = 설치됨
settings-orca-not-installed = 설치 안 됨
settings-orca-other-link = 다른 곳을 가리킴
settings-orca-not-a-link = 설치할 수 없음
settings-orca-on-path = PATH 에 있음
settings-orca-not-on-path = PATH 에 없음
settings-orca-other-on-path = PATH 의 pitwall 이 다른 것
# 설치 위치에는 없지만 PATH 의 pitwall 이 이미 이 앱이다
settings-orca-works-from-path = PATH 에 있음 (설치 위치 밖)
# $target: 설치 위치(/usr/local/bin/pitwall)
settings-orca-detail-installed = { $target } 가 이 앱을 가리킨다.
settings-orca-detail-missing = { $target } 에 Shell 명령이 없다.
# $points: 링크가 가리키는 경로
settings-orca-detail-other-link = { $target } 가 다른 곳을 가리킨다: { $points }
settings-orca-detail-not-a-link = { $target } 에 Pitwall 이 만들지 않은 파일이 있다. 「Shell 명령 설치」 는 이것을 바꾸지 않는다 — 직접 치운 뒤 다시 검사한다.
# $path: PATH 에서 찾은 pitwall 의 경로
settings-orca-detail-works-from-path = { $path } 가 이 앱을 띄우고 Orca 는 이것을 실행한다. { $target } 에 Shell 명령을 설치하지 않아도 된다.
# $path: PATH 에서 찾은 pitwall 의 경로
settings-orca-detail-other-on-path = PATH 에서 먼저 찾는 것은 { $path } 다. Orca 는 이것을 실행한다.
# $resolved: 그 경로의 심링크를 푼 실제 경로
settings-orca-detail-resolved = 실제 파일: { $resolved }
settings-orca-install = Shell 명령 설치
settings-orca-installing = 설치하는 중…
# $app: 이 앱 바이너리, $target: 설치 위치
settings-orca-source-development-build = 개발 빌드({ $app })는 { $target } 에 설치하지 않는다 — 이 Mac 의 pitwall 명령이 이 빌드를 가리키게 되고, 빌드를 지우면 끊긴다. 설치를 확인하려면 PITWALL_SHELL_COMMAND_TARGET 에 임시 폴더 안의 절대 경로를 주고 앱을 띄운다.
# $app: 이 앱 바이너리
settings-orca-source-transient = Pitwall 이 { $app } 에서 돌고 있다 — 디스크 이미지를 꺼내거나 Mac 을 재시작하면 사라지는 곳이다. Applications 폴더로 옮겨 연 뒤 설치한다.
# $target: 설치 위치
settings-orca-absolute = Orca 가 PATH 로 이 앱을 찾지 못한다. 명령 칸에 절대 경로 { $target } 를 적는다.
# $reason: 로그인 셸 환경을 읽지 못한 이유
settings-orca-path-fallback = 로그인 셸 환경을 읽지 못해 앱의 PATH 로 찾았다 — Orca 가 보는 PATH 와 다를 수 있다({ $reason }).
settings-orca-worktree = Orca 가 만든 워크트리에는 커밋하지 않은 .pitwall/*.local.toml 이 없다. Pitwall 은 그때 메인 저장소의 것을 읽는다. 워크트리에도 복사하려면 저장소 루트의 .worktreeinclude 에 .pitwall/project.local.toml 같은 리터럴 경로를 적는다(Orca 는 glob 을 받지 않는다).

## 설정 창 「DB」(M3-20) — 값의 범위는 Host 가 판정한다.
settings-db-title = DB
settings-db-intro = 전역 settings.toml 의 [db] 다. 바꾼 값은 다음 실행 · 다음 연결부터 쓰인다.
settings-db-loading = 읽는 중…
settings-db-failed = 설정을 바꾸지 못했다: { $error }
settings-db-grid-max-rows = 그리드 보유 행 상한
settings-db-grid-max-bytes = 그리드 보유 바이트 상한
settings-db-cell-max-bytes = 셀 상한
settings-db-redis-response-timeout = Redis 응답 타임아웃
settings-db-redis-key-separator = Redis 키 구분자(처음 값)
settings-db-connect-timeout = 연결 타임아웃 기본값
settings-db-unit-rows = 행
settings-db-unit-bytes = 바이트
settings-db-unit-seconds = 초
settings-db-apply = 적용
settings-db-reset = 기본값으로
settings-db-default = 기본 { $value }
settings-db-range = 범위 { $min } ~ { $max }{ $unit }
settings-db-now = 지금 { $value }
settings-db-not-integer = 정수여야 한다
settings-db-out-of-range = { $min } ~ { $max } 사이의 정수여야 한다
settings-db-not-text = 글이어야 한다
settings-db-bad-separator = 1 ~ { $max }글자여야 하고 공백 · 제어 문자가 없어야 한다
settings-db-file-refused = settings.toml 의 { $key } 를 쓰지 않고 기본값을 쓴다 — { $reason }

## 다음에서 열기(⌥F1)와 기본 외부 도구로 열기(⌘⌥E).

action-open-with = 다음에서 열기…
action-open-with-default = 기본 외부 도구로 열기

open-with-label = 다음에서 열기
# $project: 프로젝트 이름
open-with-title = 다음에서 열기: { $project }
open-with-placeholder = 도구 이름
open-with-empty = 맞는 도구가 없다
open-with-loading = 도구 목록을 읽는 중…
open-with-default-badge = 기본
# $reason: open-with-problem-* 문장 하나
open-with-unavailable = 쓸 수 없음: { $reason }
open-with-no-default = 기본 도구가 정해지지 않았다. 여기서 고르거나 settings.toml 의 [open_with] default 를 정한다.
# $tool: 설정이 고른 도구 id
open-with-unknown-default = 기본 도구 「{ $tool }」 는 이 시스템에서 쓸 수 없다. 여기서 고른다.
# $tool: 도구 이름, $reason: open-with-problem-* 문장 하나
open-with-failed = { $tool } 로 열지 못했다: { $reason }
# $command: 실행한 명령줄(터미널에서 직접 해 볼 수 있게)
open-with-command = 명령: { $command }
open-with-dismiss = 닫기
open-with-default-tool = 기본 외부 도구
open-with-list-failed = 외부 도구 목록을 읽지 못했다: { $error }
open-with-problem-unknown-tool = 이 시스템에서 쓸 수 없는 도구다
# $message: settings.toml 의 문제
open-with-problem-invalid-tool = 설정이 잘못됐다({ $message })
# $variable: 중괄호 없는 템플릿 변수 이름(예: branch)
open-with-problem-missing-variable = 명령이 쓰는 {"{"}{ $variable }{"}"} 의 값이 여기에는 없다
# $path: 프로젝트 폴더
open-with-problem-project-root-missing = 프로젝트 폴더 { $path } 가 없다
# $program: 실행 파일 이름, $source: login | process(찾아본 PATH)
open-with-problem-not-found =
    { $source ->
        [login] 「{ $program }」 를 로그인 셸 PATH 에서 찾지 못했다
       *[process] 「{ $program }」 를 앱의 PATH 에서 찾지 못했다(로그인 셸 PATH 를 읽지 못했다)
    }
# $path: 번들 폴더
open-with-problem-bundle-path = { $path } 는 앱 번들이라 「open」 이 보여 주지 않고 실행한다 — 실행하지 않았다
# $program: 실행 파일 경로, $message: OS 오류
open-with-problem-spawn-failed = { $program } 를 띄우지 못했다({ $message })
# $code: 종료 코드, 신호로 끝났으면 "signal"
open-with-problem-exited =
    { $code ->
        [signal] 명령이 신호로 끝났다
       *[other] 명령이 코드 { $code } 로 끝났다
    }

## 언어 서버 상태(상태바 `lsp` 항목 · 상태 팝업 · 탭 위 배너)와 도구 관리(설정 창 「도구」 · 라이선스 · 출처 확인 다이얼로그 · 업데이트 알림) — 15-m4-plan M4-17.

## 상태바 항목. 상태마다 글자가 다르다(색만으로 가르지 않는다 — 10-ui 「접근성 · 기타」).

lsp-status-starting = 시작 중
lsp-status-ready = 준비
# $title: 서버가 알린 진행 제목, $percent: 0 ~ 100
lsp-status-progress = { $title } { $percent }%
lsp-status-progress-unknown = { $title }…
lsp-status-error = 오류
lsp-status-crashed = 오류 — 멈춤
lsp-status-expired = 만료됨 — 업데이트 필요
lsp-status-restart-needed = 다시 시작 필요
lsp-status-restart-suggested = 다시 시작 제안
lsp-status-not-installed = 설치 필요
lsp-status-runtime-missing = 런타임 없음
lsp-status-untrusted = 미신뢰
lsp-status-disabled = 꺼짐
lsp-status-stopped = 멈춤
lsp-status-offline = 연결 끊김
# $count: 같은 문서를 맡는 다른 서버 수
lsp-status-more = +{ $count }
# $server: 서버 id
lsp-status-hint = 언어 서버 { $server } — 눌러서 상태 보기

## 상태 팝업

lsp-status-popup-title = 언어 서버
lsp-status-root = 루트
lsp-status-version = 판
lsp-status-found = 찾은 곳
lsp-status-found-settings = 설정의 경로
lsp-status-found-project-local = 프로젝트 안
lsp-status-found-path = 런타임 환경의 PATH
lsp-status-found-installed = Pitwall 설치본
lsp-status-unknown = —
lsp-status-restart = 다시 시작
lsp-status-stop = 멈추기
lsp-status-log = 로그 열기
lsp-status-disable = 이 프로젝트에서 끄기
lsp-status-enable = 이 프로젝트에서 켜기
lsp-status-ask-again = 설치 안내 다시 보기
lsp-status-install = 설치…
lsp-status-update = 업데이트
lsp-status-close = 닫기
# $file: 쓴 개인 설정 파일
lsp-status-disabled-note = { $file } 에 적었다 — 커밋되지 않는 개인 설정
lsp-status-action-failed = 언어 서버 동작 실패
# $server: 서버 id
lsp-status-log-title = { $server } 로그
lsp-status-log-empty = 로그가 없다
lsp-status-log-truncated = 앞부분은 생략했다(끝 256 KiB)
# $message: 띄우지 못한 까닭
lsp-status-failed-detail = 띄우지 못했다: { $message }
lsp-status-crashed-detail = 3분 안에 다섯 번 죽어 멈췄다 — [다시 시작] 으로 다시 띄운다
lsp-status-expired-detail = { $server } 언어 서버가 만료됐다(미리 보기 빌드는 빌드 날짜부터 30일 뒤 멈춘다). [업데이트] 가 최신 판을 설치하고 다시 띄운다.
lsp-status-update-failed = { $server } 를 업데이트하지 못했다
lsp-status-expired-external = { $server } 언어 서버가 만료됐다. 이 서버는 Pitwall 이 설치한 것이 아니다 — { $path }. 그 실행 파일을 새 판으로 바꾼 뒤 [다시 시작] 한다.
lsp-status-no-newer-build = { $server } 의 새 판이 아직 없다 — 지금 판도 만료됐다. 새 판이 나오면 다시 업데이트한다.

## 서버를 띄울 수 없는 까닭(배너 · 팝업)

# $tool: JDK · Node · Python, $needed: 판 범위(>=25), $install: mise 명령
lsp-runtime-missing = 서버용 { $tool } { $needed } 가 필요하다 — `{ $install }`(프로젝트 고정은 바꾸지 않는다)
lsp-untrusted = 프로젝트를 신뢰해야 언어 서버를 켠다
lsp-trust = 신뢰…

## 탭 위 배너

# $language: 언어 이름, $server: 서버 이름, $license: 라이선스(SPDX)
lsp-banner-not-installed = { $language } 언어 서버 { $server }({ $license })가 없다
lsp-banner-not-installed-plain = { $language } 언어 서버 { $server }가 없다
lsp-banner-install = 설치
lsp-banner-settings = 설정
lsp-banner-dont-ask = 이 프로젝트에서 묻지 않기
# $server: 서버 이름
lsp-banner-installing = { $server } 설치 중…
lsp-banner-failed = 설치하지 못했다: { $message }
# 다른 머신 문서의 배너 · 알림(18-m7-plan M7-31) — 머신 이름은 Desktop 별명이다.
lsp-banner-on-machine = { $machine }: { $text }
lsp-banner-offline = { $machine } 연결 끊김 — 다시 붙으면 언어 서버 상태를 다시 읽는다

## 라이선스 · 출처 확인 다이얼로그(처음 한 번 — 결정 M4-D2)

# $name: 패키지, $version: 판
tools-confirm-title = { $name } { $version } 설치
tools-confirm-update-title = { $name } { $version } 로 업데이트
tools-confirm-machine = { $machine } 에 설치합니다(그 머신의 설치기가 받는다)
tools-confirm-intro = 이 패키지를 처음 받는다. 출처와 라이선스를 확인한다.
tools-confirm-changed = 확인하는 사이 판 · 라이선스 · 출처가 바뀌었다. 바뀐 값을 다시 확인한다.
tools-confirm-description = 설명
tools-confirm-version = 판
tools-confirm-license = 라이선스
tools-confirm-source = 받을 곳
tools-confirm-integrity = 무결성
tools-confirm-integrity-pinned = Pitwall 이 고정한 SHA-256 으로 확인한다
tools-confirm-integrity-none = 체크섬 없음 — 받은 파일을 확인할 고정 해시가 없다
tools-confirm-integrity-vendor = 배포처 체크섬으로 확인한다(받는 파일과 같은 서버의 값 — 전송 · 미러 · CDN 의 변조는 막지만 그 서버의 침해는 막지 못한다). 체크섬을 받지 못하면 설치하지 않는다
tools-confirm-size = 받을 크기
tools-confirm-size-unknown = 알 수 없음
tools-confirm-note = 참고
tools-confirm-homepage = 홈페이지
tools-confirm-cancel = 취소
tools-confirm-install = 설치
tools-confirm-update = 업데이트

## 설정 창 「도구」

tools-title = 도구
tools-intro = 언어 서버 · 포매터를 Pitwall 의 데이터 폴더(tools)에 설치한다(Mason registry). 패키지를 처음 받을 때 라이선스 · 출처를 묻는다.
tools-loading = 읽는 중…
# $error: 오류 원문
tools-load-failed = 읽지 못했다: { $error }
tools-installed = 설치된 도구
tools-installed-empty = 설치된 도구가 없다
tools-col-name = 이름
tools-col-version = 판
tools-col-language = 언어
tools-col-category = 분류
tools-col-license = 라이선스
tools-col-size = 크기
tools-col-checksum = 체크섬
tools-col-servers = 쓰는 서버
tools-col-actions = 작업
tools-checksum-pinned = 고정 해시
tools-checksum-none = 체크섬 없음
tools-checksum-vendor = 배포처 체크섬(같은 서버)
# $version: 이전 판
tools-previous = 이전 판 { $version }
# $problem: 쓸 수 없는 까닭
tools-problem = 다시 설치 필요: { $problem }
# $version: 받을 판
tools-update-to = { $version } 로 업데이트
tools-rollback = 이전 판으로
tools-uninstall = 제거
tools-log = 설치 로그
tools-log-empty = 설치 로그가 없다
tools-log-close = 닫기
tools-search = registry 검색
tools-search-placeholder = 이름 · 설명
tools-filter-category = 분류
tools-filter-language = 언어
tools-filter-all = 모두
tools-install = 설치
tools-installed-badge = 설치됨
tools-bundled = 기본 번들
tools-deprecated = 더 이상 관리되지 않음
# $reason: 지원하지 않는 까닭
tools-unsupported = 이 기기에서 설치할 수 없다({ $reason })
# $count: 보인 결과 수
tools-truncated = 결과가 많아 { $count }개만 보인다
tools-search-empty = 맞는 패키지가 없다
tools-registry = registry
# $version: 지금 판, $pinned: 고정 판
tools-registry-version = 판 { $version } · 고정 { $pinned }
# $time: 받은 때
tools-registry-checked = 마지막 확인 { $time }
tools-registry-snapshot = 내장 스냅숏(받은 적 없음)
tools-registry-latest = 최신 registry 사용(하루 한 번 확인)
tools-registry-fetching = 가져오는 중…
# $error: 오류 원문
tools-registry-error = 마지막 가져오기 실패: { $error }
# $name: 패키지
tools-busy = { $name } 작업 중…
# $name: 패키지, $message: 오류 원문
tools-failed = { $name }: { $message }
tools-open-failed = { $url } 을 열지 못했다: { $message }
# $name: 패키지, $version: 판
tools-done = { $name } { $version }
# $runtime: node · python
tools-runtime-missing = { $runtime } 가 필요하다 — mise 로 설치한다(mise use -g { $runtime })

## 업데이트 알림 · 액션

action-tools-manage = 도구 관리 열기
# $count: 업데이트가 있는 도구 수
tools-updates-title = 도구 업데이트 { $count }개
# 체크아웃 추가(브랜치 팝업 「+ 원격 체크아웃 추가…」 · 원격 호스트의 [체크아웃 추가…]) — 묶음에 다른 머신의 체크아웃을 더한다
checkout-add-action = 원격 체크아웃 추가…
checkout-add-title = 원격 체크아웃 추가
# $project: 더할 묶음(프로젝트) 이름
checkout-add-into = 「{ $project }」 에 다른 머신의 체크아웃을 더합니다. 같은 저장소(공통 커밋이 있는 클론)여야 합니다.
checkout-add-new = 이 머신의 저장소로 새 프로젝트를 만듭니다. 이 컴퓨터에는 체크아웃이 없는 프로젝트가 됩니다.
checkout-add-machine = 머신
checkout-add-no-machines = 고를 머신이 없다 — 새 탭의 「원격 호스트」 에서 먼저 한 번 연결한다
checkout-add-path = 경로
checkout-add-path-hint = 그 머신의 절대 경로(Relay 의 roots 안)
checkout-add-submit = 추가
checkout-add-cancel = 취소
checkout-add-close = 닫기
# $machine: 머신 이름
checkout-add-running = { $machine } 의 체크아웃 역사를 확인하는 중… 진행은 상태바에도 보입니다
checkout-add-connecting = { $machine } 에 연결하는 중…
checkout-add-added = 체크아웃을 더했다
checkout-add-allow-large = 그대로 더하기
# $count: 센 파일 수의 하한
checkout-add-large = 이 경로에 파일이 { $count }개 넘게 있습니다. 저장소 폴더를 맞게 골랐는지 확인하세요 — 그대로 더할 수도 있습니다
checkout-add-not-git = 그 경로는 git 저장소가 아니다
checkout-add-no-commits = 그 체크아웃에는 아직 커밋이 없다 — 같은 저장소인지 볼 수 없다
checkout-add-second-clone = 그 머신에는 이 프로젝트의 체크아웃이 이미 있고, 이 경로는 따로 된 클론이다. 한 머신에는 체크아웃 하나 — 워크트리로 만들어 쓴다
checkout-add-already = 그 경로는 그 머신에 이미 있는 체크아웃(워크트리)이다 — 브랜치 팝업에 이미 나온다
# $machine: 머신 이름
checkout-add-no-common = { $machine } 의 체크아웃과 공통 커밋이 없다 — 같은 저장소가 아니다
checkout-add-shallow = 얕은 클론이라 { $machine } 의 체크아웃과 같은 저장소인지 알 수 없다 — 더 깊이 가져온 뒤 다시 한다
checkout-add-other-bundle = 그 체크아웃은 이미 다른 프로젝트에 묶여 있다
checkout-add-changed = 확인하는 사이 프로젝트의 체크아웃이 바뀌었다 — 다시 추가한다
# $machine: 그 머신 이름 — 개인 전용 프로젝트인데 그 머신의 Pitwall 이 개인 전용으로 만들지 못한다(결정 D87)
checkout-add-config-mode = 이 프로젝트는 설정을 저장소 밖에 둔다(개인 전용) — { $machine } 의 Pitwall 은 그렇게 만들지 못하는 옛 판이다. 업데이트한 뒤 다시 한다
# $seconds: 시간 상한(초)
checkout-add-timed-out = { $seconds }초 안에 같은 저장소인지 확인하지 못해 멈췄다. 역사가 아주 크거나 그 머신이 느리다 — 다시 해 본다
checkout-add-cancelled = 추가를 취소했다
checkout-add-cancelled-added = 취소했지만 이미 붙이는 단계였다 — 체크아웃이 더해졌다(브랜치 팝업에 나온다)
# $machine: 머신 이름, $path: 그 머신의 경로, $config: 그 머신의 relay.toml
checkout-add-outside-roots = { $path } 는 { $machine } 가 Pitwall 에 허락한 폴더 밖이다. { $machine } 에서 { $config } 의 `roots` 에 그 폴더(또는 그 위 폴더)를 넣는다 — 다시 띄우지 않아도 다음 [추가] 가 읽는다
checkout-add-no-roots = { $machine } 는 아직 Pitwall 에 허락한 폴더가 없다. { $machine } 에서 { $config } 의 `roots` 에 { $path }(또는 그 위 폴더)를 넣는다 — 다시 띄우지 않아도 다음 [추가] 가 읽는다
# $machine: 머신 이름, $detail: 그 머신이 말한 까닭
checkout-add-refused = { $machine } 가 거절했다: { $detail }
checkout-add-all-taken = 연결해 본 머신마다 이 프로젝트의 체크아웃이 이미 있다 — 한 머신에는 체크아웃 하나. 그 머신의 다른 폴더를 쓰려면 그 체크아웃의 워크트리로 만든다
checkout-add-unavailable = 그 머신에 연결되어 있지 않다 — 원격 호스트에서 연결한 뒤 다시 한다
# $message: 실패 이유
checkout-add-failed = 체크아웃을 더하지 못했다: { $message }

## 사람에게 보이는 RPC 오류(packages/rpc-client `setRpcErrorDescriber` — 창의 언어).

# 요청이나 응답이 링크 틀 상한을 넘어 그 요청만 실패했다(crates/pw-link mux.rs — M7-32). $size: 그 크기, $limit: 상한(둘 다 단위 포함)
rpc-error-message-too-large = 이 요청이나 그 응답({ $size })이 다른 머신과의 링크 한도 { $limit } 를 넘어 이 요청만 실패했다. 범위를 좁혀(파일 수 · 범위) 다시 한다.

# 원격 머신의 Host 알림 하나가 다른 머신과의 링크 한도를 넘어 빠졌다(19-v1-plan V1-17)
notification-dropped-too-large = 다른 머신의 알림 하나가 너무 커서 빠졌다

## 설정 창 — 표 기반 화면(V1-21)
settings-keys-tabs = 설정 범위
settings-keys-tab-global = 전역
settings-keys-tab-project = 프로젝트
settings-keys-search = 설정 검색
settings-keys-other = 그 밖의 설정
settings-keys-loading = 설정을 읽는 중…
settings-keys-failed = 설정을 읽거나 쓰지 못했다: { $error }
settings-keys-none = 맞는 설정이 없다
settings-keys-not-connected = Host 에 아직 연결되지 않았다
settings-keys-project = 프로젝트
settings-keys-project-none = (프로젝트 고르기)
settings-keys-pick-project = 설정을 볼 프로젝트를 고른다
settings-keys-layer-pick = 쓸 곳
settings-keys-layer-shared = 공유(project.toml — 커밋된다)
settings-keys-layer-personal = 개인(project.local.toml — 커밋되지 않는다)
settings-keys-layer-personal-folder = 개인(설정 폴더의 projects/ 아래)
settings-keys-personal-only-project = 이 프로젝트는 설정을 개인 폴더에만 둔다 — 공유 파일이 없다
settings-keys-writes-to = 쓰는 파일: { $path }
settings-keys-open-file = 파일로 열기
settings-keys-open-failed = { $path } 를 열지 못했다
settings-keys-file-missing = 아직 파일이 없다 — 처음 바꿀 때 만든다
settings-keys-link = 이 파일(또는 .pitwall 폴더)은 링크라 — 프로젝트 밖을 가리킬 수 있다 — 열지도 쓰지도 않는다. 링크를 걷고 보통 파일로 둔다
settings-keys-hidden-chars = 값에 보이지 않는 문자가 있다:
settings-keys-expand = 펼치기({ $count }자)
settings-keys-collapse = 접기
settings-keys-secret-structured = 목록 · 표 값이라 여기서 고칠 수 없다 — 「파일로 열기」 로 고친다
settings-keys-layer-builtin = 내장 기본값
settings-keys-layer-global = 전역
settings-keys-layer-shared-tag = 공유
settings-keys-layer-personal-tag = 개인
settings-keys-personal-only = 개인 파일에만
settings-keys-reset = 기본값으로
# 공유 탭에서 개인 레이어가 그 키를 이긴다(V1 실기 2회차 F-6). $file 은 개인 파일의 이름(project.local.toml).
settings-keys-overridden = 개인 파일({ $file })의 값이 이긴다 — 여기서 바꾼 값은 공유 파일에 쓰이고, 개인 값을 지워야 쓰인다
settings-keys-overridden-clear = 개인 값 지우기
settings-keys-default = 기본값 { $value }
settings-keys-unset = (정하지 않음)
settings-keys-name = 이름
settings-keys-not-json = JSON 이 아니다
settings-keys-secret = 비밀 — 값을 보이지 않는다
settings-keys-secret-new = 새 값(Enter 로 저장)
settings-keys-scope-global = 전역 설정
settings-keys-scope-project = 프로젝트 설정
settings-keys-scope-both = 전역 · 프로젝트 설정
settings-keys-kind-bool = 참 · 거짓
settings-keys-kind-int = 정수
settings-keys-kind-text = 글
settings-keys-kind-choice = 고르기
settings-keys-kind-text-list = 글 목록
settings-keys-kind-choice-list = 고르기 목록
settings-keys-kind-text-map = 이름 · 글 표
settings-keys-kind-table = 표
settings-keys-refused-bad-key = { $key } 는 설정 키 꼴이 아니다
settings-keys-refused-unknown = { $key } 는 설정 키 표에 없다
settings-keys-refused-scope = 이 키는 { $allowed }에만 둔다
settings-keys-refused-layer = 이 키는 개인 파일에만 둔다 — 공유 파일에 쓰지 않는다
settings-keys-refused-type = 값의 타입이 틀렸다 — { $expected } 여야 한다
settings-keys-refused-range = { $min } ~ { $max } 사이여야 한다
settings-keys-refused-choice = 다음 가운데 하나여야 한다: { $choices }
settings-keys-refused-denied = 쓸 수 없다: { $error }

## 설정 > 동기화(V1-30 — settings/sync-section.tsx)
settings-sync-title = 설정 동기화
settings-sync-intro = 이 기기의 설정을 사람이 정한 git 저장소(비공개 · SSH 또는 자격 증명 도우미)로 다른 기기와 맞춘다. 비밀 · 기기 고유 값 · settings.local.toml 은 싣지 않는다.
settings-sync-two-ways = 설정 폴더를 dotfiles 로 이미 맞추고 있다면 이것을 켜지 않는다 — 두 길을 함께 쓰지 않는다.
settings-sync-network = 켜 두면 앱을 시작할 때마다 저장소와 한 번 동기화한다(네트워크를 쓴다).
settings-sync-loading = 동기화 설정을 읽는 중…
settings-sync-failed = 동기화 설정을 읽지 못했다: { $error }
settings-sync-repo = 저장소 주소
settings-sync-enable = 켜고 동기화
settings-sync-disable = 끄기
settings-sync-off = 꺼져 있다. 저장소와 그 안의 설정은 그대로 남는다.
settings-sync-run = 지금 동기화
settings-sync-running = 동기화하는 중…
settings-sync-device = 이 기기 이름: { $name }
settings-sync-last-none = 아직 동기화하지 않았다
settings-sync-last-synced = { $time } 에 맞췄다 — 이 기기에 쓴 파일 { $written }개
settings-sync-last-pushed = 저장소로 보냈다
settings-sync-last-conflicts = { $time } — 같은 키가 양쪽에서 다르게 바뀌어 멈췄다. 아무 파일도 쓰지 않았다
settings-sync-last-failed = { $time } — 동기화하지 못했다: { $reason }
settings-sync-last-written = 멈추기 전에 쓴 파일: { $files }
settings-sync-message = 자세히:
settings-sync-ignored = 받은 파일에 동기화하지 않는 키가 있어 무시했다: { $keys }
settings-sync-action-failed = 하지 못했다: { $error }
settings-sync-reason-not-configured = 꺼져 있거나 저장소 주소가 없다
settings-sync-reason-invalid-address = 받을 수 없는 저장소 주소다(https · ssh · user@host:path 꼴만)
settings-sync-reason-unexpected-git-config = 동기화 저장소의 git 설정에 Pitwall 이 두지 않은 값이 있다 — 그 폴더를 지우고 다시 한다
settings-sync-reason-busy = 다른 동기화가 도는 중이다
settings-sync-reason-git = git 이 실패했다(인증 · 네트워크 포함)
settings-sync-reason-unsafe-repository = 저장소에 링크 · 서브모듈 · 이상한 경로가 있어 멈췄다. 아무것도 하지 않았다
settings-sync-reason-too-large = 저장소가 너무 크다. 아무것도 하지 않았다
settings-sync-reason-invalid-file = 이 기기나 저장소의 파일을 읽을 수 없다(TOML · UTF-8 이 아니다)
settings-sync-reason-file-changed = 동기화하는 사이 이 기기의 파일이 바뀌었다 — 다시 동기화한다
settings-sync-reason-remote-moved = 그 사이 다른 기기가 먼저 보냈다 — 다시 동기화한다
settings-sync-reason-io = 파일을 쓰지 못했다
settings-sync-reason-cancelled = 취소했다
settings-sync-reason-first-sync-choice = 어떻게 시작할지 골라야 한다
settings-sync-first-title = 이 저장소에는 이미 설정이 있다
settings-sync-first-intro = 이 기기도 설정을 갖고 있고 둘은 함께 동기화한 적이 없다. 어떻게 시작할지 고른다.
settings-sync-first-overwrite = 이 기기 것으로 덮기
settings-sync-first-overwrite-note = 저장소를 이 기기의 설정으로 바꾼다. 저장소에만 있던 값 · 파일은 지워진다.
settings-sync-first-take = 저장소 것 받기
settings-sync-first-take-note = 이 기기의 설정을 저장소 것으로 바꾼다. 이 기기에만 있던 값 · 파일은 지워진다. 명령 · 서버 · 승인 정책은 검토 대기로 간다.
settings-sync-first-merge = 합치기
settings-sync-first-merge-note = 키마다 합친다. 양쪽 값이 다른 키는 충돌로 보이고 하나씩 고른다.
settings-sync-conflicts-title = 충돌 — 키마다 남길 값을 고른다
settings-sync-conflicts-intro = 고른 값만 그 키에 쓰고 나머지는 보통대로 맞춘다. 모든 키를 골라야 동기화한다.
settings-sync-conflict-local = 이 기기
settings-sync-conflict-remote = 다른 기기
settings-sync-conflict-base = 마지막 동기화 때
settings-sync-conflict-apply = 고른 값으로 동기화
settings-sync-value-none = (없음)
settings-sync-review-title = 검토 대기 { $count }개
settings-sync-review-intro = 다른 기기에서 바뀌어 온 명령 · 서버 · 접속 대상 · 승인 정책이다. 받기 전에는 이 기기에 쓰지 않는다. 버리면 이 기기에 쓰지 않는다.
settings-sync-review-none = 검토할 것이 없다
settings-sync-review-kept = 검토 대기 { $count }개는 남아 있다 — 같은 저장소로 다시 켜면 받거나 버릴 수 있다
settings-sync-review-whole-file = 파일 전체
settings-sync-review-local = 이 기기 값
settings-sync-review-remote = 받은 값
settings-sync-review-from = { $device } 에서 · { $time }
settings-sync-review-from-unknown = 보낸 기기 모름 · { $time }
settings-sync-review-changed = 바뀜 — 검토하는 동안 받은 값이 또 바뀌었다
settings-sync-review-reasked = 다시 물음 — 버린 값을 다른 기기가 또 바꿨다
settings-sync-review-accept = 받기
settings-sync-review-discard = 버리기
settings-sync-review-accept-all = 전부 받기
settings-sync-review-discard-all = 전부 버리기
settings-sync-review-item-failed = { $key }: { $error }
settings-sync-review-secrets-dropped = 받으면 이 기기의 비밀 { $count }개가 빠진다 — 받은 목록의 자리가 바뀌어 옮기지 못한다. 받은 뒤 다시 넣는다.
settings-sync-secrets-dropped = 이 기기의 비밀 { $count }개가 빠졌다 — 받은 목록의 자리가 바뀌어 옮기지 못했다. 다시 넣는다.

## 프로젝트 탭 줄(src/tabs/tab-strip.tsx)

tabs-label = 프로젝트 탭
# 프로젝트가 아니라 새 탭 화면인 탭의 이름, 「+」 단추의 이름.
tabs-new-tab = 새 탭
tabs-close = { $name } 닫기
tabs-unsaved = 저장하지 않은 편집
tabs-approvals = MCP 승인 대기 { $count }건
tabs-machine = { $name } 에서 작업 중
tabs-dead = 예기치 않게 멈춤
# 웹뷰의 프로세스가 죽은 탭의 페이지(src/tabs/crashed-tab.tsx). $name: 프로젝트 이름
tabs-crashed-title = 「{ $name }」 탭이 예기치 않게 멈췄다
tabs-crashed-title-unnamed = 탭이 예기치 않게 멈췄다
tabs-crashed-lost = 이 탭에 있던 다음을 잃었다:
tabs-crashed-lost-edits = 저장하지 않은 편집
tabs-crashed-lost-terminals = 이 컴퓨터에서 돌던 터미널
tabs-crashed-kept = 저장한 파일과 실행 중이던 실행 구성은 그대로다. 다시 읽으면 프로젝트를 새로 연다.
tabs-crashed-reload = 다시 읽기
tabs-crashed-close = 탭 닫기
# $command: show | newTab | close | closeOthers | move | reveal | reorder
tabs-failed =
    { $command ->
        [show] 탭을 보이지 못했다: { $message }
        [newTab] 새 탭을 열지 못했다: { $message }
        [close] 탭을 닫지 못했다: { $message }
        [closeOthers] 다른 탭을 닫지 못했다: { $message }
        [move] 탭을 옮기지 못했다: { $message }
        [reveal] 폴더를 보이지 못했다: { $message }
       *[other] 탭의 차례를 바꾸지 못했다: { $message }
    }
tabs-dismiss = 알림 닫기
tabs-menu-close = 닫기
tabs-menu-close-others = 다른 탭 닫기
tabs-menu-move-to-new-window = 탭을 새 창으로 옮기기
tabs-menu-move-to-window = 탭을 다른 창으로 옮기기
# $platform: mac | win | linux
tabs-menu-reveal =
    { $platform ->
        [mac] Finder 에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
tabs-action-next = 다음 프로젝트 탭
tabs-action-previous = 이전 프로젝트 탭
tabs-action-new = 새 탭
tabs-action-close = 프로젝트 탭 닫기
tabs-action-close-others = 다른 프로젝트 탭 닫기
tabs-action-move-to-new-window = 프로젝트 탭을 새 창으로 옮기기
tabs-action-move-to-window = 프로젝트 탭을 다른 창으로 옮기기
# $platform: mac | win | linux
tabs-action-reveal =
    { $platform ->
        [mac] 프로젝트를 Finder 에서 보기
        [win] 프로젝트를 탐색기에서 보기
       *[other] 프로젝트를 파일 관리자에서 보기
    }

# 부품(단추 · 창 · 입력)이 스스로 다는 이름
part-close = 닫기
part-maximize = 크게 보기
part-clear-search = 검색어 지우기
part-show-password = 비밀번호 보기
part-hide-password = 비밀번호 숨기기
