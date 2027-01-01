### 모든 창이 함께 쓰는 문자열: 액션, 액션 찾기 · Search Everywhere, 테마 · 언어 고르기, 키맵 파일 오류, 다음에서 열기.

# 그 언어로 쓴 그 언어의 이름. 언어 고르기는 언어마다 그 언어의 이 메시지로 이름을 보여 준다.
language-name = 한국어

window-title-settings = 설정

action-find = 액션 검색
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

find-action-label = 액션 검색
find-action-placeholder = 액션 이름
find-action-empty = 검색 결과가 없습니다
# $reason: OS 가 그 키를 가져가는 이유
find-action-reserved = 운영체제가 쓰는 키({ $reason })
# OS 가 그 키로 하는 일(위 글의 $reason)
reserved-key-hide-app = 앱 가리기
reserved-key-minimize-window = 창 최소화
reserved-key-quit-app = 앱 종료
reserved-key-switch-app = 앱 전환
reserved-key-spotlight = Spotlight
reserved-key-input-source = 입력 소스 전환
reserved-key-mission-control = Mission Control
reserved-key-app-windows = 앱 윈도우
reserved-key-force-quit = 강제 종료
reserved-key-close-window = 창 닫기
reserved-key-security-screen = 보안 화면
reserved-key-lock = 잠금
reserved-key-show-desktop = 바탕 화면 보기

theme-switcher-label = 테마
theme-system = 시스템 테마
theme-light = 라이트 테마
theme-dark = 다크 테마

# $error: keymap.toml 의 문제
keymap-file-error = 키맵 파일에 오류가 있어 이전 키맵을 사용합니다: { $error }
# $warnings: 경고들을 "; " 로 이은 것
keymap-file-warning = 키맵 파일 경고: { $warnings }


## Search Everywhere(⇧⇧)와 그 탭 — 파일로 이동(⌘⇧O) · 최근 파일(⌘E) · 프로젝트 스위처(⌘⇧P). src/search-everywhere.

action-search-everywhere = 통합 검색
action-goto-file = 파일로 이동
action-recent-files = 최근 파일
action-project-switcher = 프로젝트 전환
search-everywhere-label = 통합 검색
search-recent-files-label = 최근 파일
search-tab-all = 전체
search-tab-files = 파일
search-tab-actions = 액션
search-tab-projects = 프로젝트
search-tab-branches = 브랜치
search-tab-runs = 실행
search-tab-db = DB
# 전체 탭의 묶음 제목
search-recent-runs = 최근 실행
search-queries = 저장한 쿼리
search-db-objects = 테이블 · 뷰
search-settings = 설정
# 실행 구성의 줄 끝: 고르면 바로 실행한다. 흐름의 줄 끝: 고르면 연다
search-run-now = 실행
search-open = 열기
search-flow = 흐름 · { $steps }단계
# $what 은 실행 구성의 종류(npm, cargo …), $machine 은 실행할 머신의 이름
search-on-machine = { $what } · { $machine }
# $group 은 설정 창의 메뉴 이름
search-setting-in = 설정 › { $group }
search-placeholder-all = 파일 · 심볼 · 실행 · DB · 설정 · 액션 · 프로젝트 · 브랜치
search-placeholder-files = 파일 이름(이름:줄)
search-placeholder-projects = 프로젝트 이름
search-placeholder-branches = 브랜치 · 태그 이름
search-placeholder-runs = 실행 구성 · 흐름 이름
search-placeholder-db-objects = 저장한 쿼리 · 테이블 · 뷰 이름(테이블과 뷰는 탐색기에서 불러온 것만)
search-placeholder-recent-files = 파일 이름
search-empty = 검색 결과가 없습니다
search-more = 더 보기
search-no-recent-files = 최근 연 파일이 없습니다
search-files-searching = 검색 중…
search-files-busy = 다른 파일 검색이 진행 중입니다. 잠시 뒤 자동으로 다시 검색합니다.
# $message: 실패 이유
search-failed = 검색하지 못했습니다: { $message }
# $shown: 보이는 수, $matched: 맞은 수
search-files-truncated = { $matched }개 중 { $shown }개 표시
# $line: 갈 줄(1부터)
search-files-at-line = { $line }줄
search-recent-badge = 최근
search-current-project = 이 탭
# 묶음(한 저장소의 여러 머신 체크아웃)의 머신 표지 — 웰컴 · 프로젝트 스위처의 프로젝트 줄
machine-this = 이 컴퓨터
machine-marks-label = 머신
machine-mark-title = 머신: { $machine }
machine-on = { $machine }의 체크아웃에서 실행합니다
search-db-table = 테이블
search-db-view = 뷰
# $key: ⌘↩ · Ctrl+Enter
search-db-open-data = { $key } 데이터 열기
search-db-none = 불러온 이름이 없습니다. DB 탐색기에서 연결을 펼치세요.
search-db-untrusted = 프로젝트를 신뢰해야 DB 객체를 검색할 수 있습니다
search-db-truncated = 이름이 많아 일부만 검색했습니다

## 심볼로 이동(⌘⌥O) · 클래스로 이동(⌘O) · Search Everywhere 의 심볼 탭(M4-16). src/search-everywhere/symbol-tab.tsx.

action-goto-symbol = 심볼로 이동
action-goto-class = 클래스로 이동
search-tab-symbols = 심볼
search-classes-label = 클래스로 이동
search-placeholder-symbols = 함수 · 타입 · 메서드 이름
search-placeholder-classes = 클래스 · 구조체 · 인터페이스 · 열거 이름
search-symbols-busy = 심볼 인덱스가 사용 중입니다. 잠시 뒤 자동으로 다시 검색합니다.
search-symbols-waiting-server = 언어 서버의 응답을 기다리는 중…
search-symbols-suspended = 파일 목록 만들기가 취소되어 심볼을 검색하지 못했습니다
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

settings-theme = 테마
settings-size = 화면 크기
settings-size-note = 양옆 버튼, 탭 줄, 상단 막대, 상태바의 크기입니다
settings-size-default = 기본
settings-size-compact = 작게
settings-language = 언어
settings-language-system = 시스템
# $error: 설정을 저장하지 못한 이유
settings-language-failed = 언어를 변경하지 못했습니다: { $error }

settings-orca-title = Orca에서 Pitwall 열기
settings-orca-intro = Orca의 Settings → General → Open in menu에 앱을 추가하고 아래 값을 입력하세요.
settings-orca-label = 라벨
settings-orca-command = 명령
settings-orca-copy = 복사
# $value: 복사할 값
settings-orca-copy-value = { $value } 복사
settings-orca-copied = 복사했습니다
# $error: 클립보드에 쓰지 못한 이유
settings-orca-copy-failed = 복사하지 못했습니다: { $error }
settings-orca-checking = 확인하는 중…
# $error: 검사가 실패한 이유
settings-orca-check-failed = 확인하지 못했습니다: { $error }
settings-orca-recheck = 다시 확인
settings-orca-installed = 설치됨
settings-orca-not-installed = 설치되지 않음
settings-orca-other-link = 다른 앱에 연결됨
settings-orca-not-a-link = 설치할 수 없음
settings-orca-on-path = PATH에 있음
settings-orca-not-on-path = PATH에 없음
settings-orca-other-on-path = PATH의 pitwall이 다른 파일임
# 설치 위치에는 없지만 PATH 의 pitwall 이 이미 이 앱이다
settings-orca-works-from-path = PATH에 있음(다른 위치)
# $target: 설치 위치(/usr/local/bin/pitwall)
settings-orca-detail-installed = { $target }에 설치되어 있습니다.
settings-orca-detail-missing = { $target }에 Shell 명령이 없습니다.
# $points: 링크가 가리키는 경로
settings-orca-detail-other-link = 다른 파일에 연결되어 있습니다: { $target } → { $points }
settings-orca-detail-not-a-link = { $target }에 Pitwall이 만들지 않은 파일이 있어 설치할 수 없습니다. 파일을 직접 옮기거나 삭제한 뒤 다시 확인하세요.
# $path: PATH 에서 찾은 pitwall 의 경로
settings-orca-detail-works-from-path = Orca가 { $path }에서 이 앱을 실행합니다. Shell 명령을 따로 설치하지 않아도 됩니다.
# $path: PATH 에서 찾은 pitwall 의 경로
settings-orca-detail-other-on-path = Orca가 다른 파일을 실행합니다: { $path }
# $resolved: 그 경로의 심링크를 푼 실제 경로
settings-orca-detail-resolved = 실제 파일: { $resolved }
settings-orca-install = Shell 명령 설치
settings-orca-installing = 설치하는 중…
# $app: 이 앱 바이너리, $target: 설치 위치
settings-orca-source-development-build = 개발 빌드({ $app })는 { $target }에 설치할 수 없습니다. 설치를 시험하려면 PITWALL_SHELL_COMMAND_TARGET에 임시 폴더의 절대 경로를 지정하고 앱을 실행하세요.
# $app: 이 앱 바이너리
settings-orca-source-transient = 임시 위치({ $app })에서 실행 중이라 설치할 수 없습니다. Pitwall을 응용 프로그램 폴더로 옮겨 연 뒤 설치하세요.
# $target: 설치 위치
settings-orca-absolute = Orca가 PATH에서 이 앱을 찾지 못합니다. 명령에 절대 경로를 입력하세요: { $target }
# $reason: 로그인 셸 환경을 읽지 못한 이유
settings-orca-path-fallback = 로그인 셸 환경을 읽지 못해 앱의 PATH에서 찾았습니다. Orca의 PATH와 다를 수 있습니다({ $reason }).
settings-orca-worktree = Orca가 만든 워크트리에 커밋하지 않은 .pitwall/*.local.toml을 복사하려면 저장소 루트의 .worktreeinclude에 경로를 한 줄씩 적으세요. 예: .pitwall/project.local.toml(glob은 지원하지 않음). 복사하지 않으면 메인 저장소의 파일을 사용합니다.

## 설정 창 「DB」(M3-20) — 값의 범위는 Host 가 판정한다.
settings-db-title = DB
settings-db-intro = 변경한 값은 다음 실행과 연결부터 적용됩니다.
settings-db-loading = 불러오는 중…
settings-db-failed = 설정을 변경하지 못했습니다: { $error }
settings-db-grid-max-rows = 결과 그리드의 최대 행 수
settings-db-grid-max-bytes = 결과 그리드의 최대 크기
settings-db-cell-max-bytes = 셀의 최대 크기
settings-db-redis-response-timeout = Redis 응답 제한 시간
settings-db-redis-key-separator = Redis 키 구분자
settings-db-connect-timeout = 기본 연결 제한 시간
settings-db-unit-rows = 행
settings-db-unit-bytes = 바이트
settings-db-unit-seconds = 초
settings-db-apply = 적용
settings-db-reset = 기본값으로
settings-db-default = 기본 { $value }
settings-db-range = 범위 { $min } ~ { $max }{ $unit }
settings-db-now = 현재 { $value }
settings-db-not-integer = 정수를 입력하세요
settings-db-out-of-range = { $min } ~ { $max } 사이의 정수를 입력하세요
settings-db-not-text = 텍스트를 입력하세요
settings-db-bad-separator = 공백과 제어 문자를 빼고 1 ~ { $max }자로 입력하세요
settings-db-file-refused = settings.toml의 { $key } 값이 올바르지 않아 기본값을 사용합니다: { $reason }

## 다음에서 열기(⌥F1)와 기본 외부 도구로 열기(⌘⌥E).

action-open-with = 다음에서 열기…
action-open-with-default = 기본 외부 도구로 열기

open-with-label = 다음에서 열기
# $project: 프로젝트 이름
open-with-title = 다음에서 열기: { $project }
open-with-placeholder = 도구 이름
open-with-empty = 검색 결과가 없습니다
open-with-loading = 도구 목록을 불러오는 중…
open-with-default-badge = 기본
# $reason: open-with-problem-* 문장 하나
open-with-unavailable = 사용할 수 없음: { $reason }
open-with-no-default = 기본 도구가 없습니다. 아래에서 선택하거나 settings.toml의 [open_with] default에 지정하세요.
# $tool: 설정이 고른 도구 id
open-with-unknown-default = 기본 도구 ‘{ $tool }’: 이 시스템에서 사용할 수 없습니다. 다른 도구를 선택하세요.
# $tool: 도구 이름, $reason: open-with-problem-* 문장 하나
open-with-failed = { $tool }에서 열지 못했습니다: { $reason }
# $command: 실행한 명령줄(터미널에서 직접 해 볼 수 있게)
open-with-command = 명령: { $command }
open-with-dismiss = 닫기
open-with-default-tool = 기본 외부 도구
open-with-list-failed = 외부 도구 목록을 불러오지 못했습니다: { $error }
open-with-problem-unknown-tool = 이 시스템에서 사용할 수 없는 도구입니다
# $message: settings.toml 의 문제
open-with-problem-invalid-tool = 설정이 올바르지 않습니다({ $message })
# $variable: 중괄호 없는 템플릿 변수 이름(예: branch)
open-with-problem-missing-variable = 명령에 필요한 {"{"}{ $variable }{"}"} 값이 없습니다
# $path: 프로젝트 폴더
open-with-problem-project-root-missing = 프로젝트 폴더가 없습니다: { $path }
# $program: 실행 파일 이름, $source: login | process(찾아본 PATH)
open-with-problem-not-found =
    { $source ->
        [login] 로그인 셸의 PATH에 ‘{ $program }’ 명령이 없습니다
       *[process] 앱의 PATH에 ‘{ $program }’ 명령이 없습니다(로그인 셸의 PATH를 읽지 못함)
    }
# $path: 번들 폴더
open-with-problem-bundle-path = 앱 번들은 열면 실행되므로 열지 않았습니다: { $path }
# $program: 실행 파일 경로, $message: OS 오류
open-with-problem-spawn-failed = 실행하지 못했습니다: { $program }({ $message })
# $code: 종료 코드, 신호로 끝났으면 "signal"
open-with-problem-exited =
    { $code ->
        [signal] 명령이 신호로 종료되었습니다
       *[other] 명령이 종료 코드 { $code }로 끝났습니다
    }

## 언어 서버 상태(상태바 `lsp` 항목 · 상태 팝업 · 탭 위 배너)와 도구 관리(설정 창 「도구」 · 라이선스 · 출처 확인 다이얼로그 · 업데이트 알림) — 15-m4-plan M4-17.

## 상태바 항목. 상태마다 글자가 다르다(색만으로 가르지 않는다 — 10-ui 「접근성 · 기타」).

lsp-status-starting = 시작 중
lsp-status-ready = 준비됨
# $title: 서버가 알린 진행 제목, $percent: 0 ~ 100
lsp-status-progress = { $title } { $percent }%
lsp-status-progress-unknown = { $title }…
lsp-status-error = 오류
lsp-status-crashed = 오류로 중지됨
lsp-status-expired = 만료됨, 업데이트 필요
lsp-status-restart-needed = 다시 시작 필요
lsp-status-restart-suggested = 다시 시작 권장
lsp-status-not-installed = 설치 필요
lsp-status-runtime-missing = 런타임 없음
lsp-status-untrusted = 신뢰 필요
lsp-status-disabled = 꺼짐
lsp-status-stopped = 중지됨
lsp-status-offline = 연결 끊김
# $count: 같은 문서를 맡는 다른 서버 수
lsp-status-more = +{ $count }
# $server: 서버 id
lsp-status-hint = 언어 서버 { $server } 상태 보기

## 상태 팝업

lsp-status-popup-title = 언어 서버
lsp-status-root = 루트
lsp-status-version = 버전
lsp-status-found = 위치
lsp-status-found-settings = 설정에 지정한 경로
lsp-status-found-project-local = 프로젝트 안
lsp-status-found-path = 런타임 환경의 PATH
lsp-status-found-installed = Pitwall에서 설치
lsp-status-unknown = -
lsp-status-restart = 다시 시작
lsp-status-stop = 중지
lsp-status-log = 로그 열기
lsp-status-disable = 이 프로젝트에서 끄기
lsp-status-enable = 이 프로젝트에서 켜기
lsp-status-ask-again = 설치 안내 다시 보기
lsp-status-install = 설치…
lsp-status-update = 업데이트
lsp-status-close = 닫기
# $file: 쓴 개인 설정 파일
lsp-status-disabled-note = 개인 설정 { $file }에 저장했습니다. 커밋되지 않습니다.
lsp-status-action-failed = 언어 서버 작업을 완료하지 못했습니다
# $server: 서버 id
lsp-status-log-title = { $server } 로그
lsp-status-log-empty = 로그가 없습니다
lsp-status-log-truncated = 마지막 256 KiB만 표시합니다
# $message: 띄우지 못한 까닭
lsp-status-failed-detail = 시작하지 못했습니다: { $message }
lsp-status-crashed-detail = 3분 안에 다섯 번 비정상 종료되어 중지했습니다. ‘다시 시작’을 누르세요.
lsp-status-expired-detail = { $server } 언어 서버가 만료되었습니다. ‘업데이트’를 누르면 최신 버전을 설치하고 다시 시작합니다.
lsp-status-update-failed = { $server } 업데이트 실패
lsp-status-expired-external = { $server } 언어 서버가 만료되었습니다. Pitwall에서 설치한 서버가 아니므로 실행 파일을 직접 새 버전으로 교체한 뒤 다시 시작하세요: { $path }
lsp-status-no-newer-build = { $server } 언어 서버가 만료되었지만 새 버전이 아직 없습니다. 나중에 다시 업데이트하세요.

## 서버를 띄울 수 없는 까닭(배너 · 팝업)

# $tool: JDK · Node · Python, $needed: 판 범위(>=25), $install: mise 명령
lsp-runtime-missing = 언어 서버에 { $tool } { $needed } 버전이 필요합니다. `{ $install }` 명령으로 설치하세요. 프로젝트에 고정한 버전은 바뀌지 않습니다.
lsp-untrusted = 프로젝트를 신뢰해야 언어 서버를 사용할 수 있습니다
lsp-trust = 신뢰…

## 탭 위 배너

# $language: 언어 이름, $server: 서버 이름, $license: 라이선스(SPDX)
lsp-banner-not-installed = { $language } 언어 서버 { $server }({ $license })가 설치되지 않았습니다
lsp-banner-not-installed-plain = { $language } 언어 서버가 설치되지 않았습니다: { $server }
lsp-banner-install = 설치
lsp-banner-settings = 설정
lsp-banner-dont-ask = 이 프로젝트에서 다시 묻지 않기
# $server: 서버 이름
lsp-banner-installing = { $server } 설치 중…
lsp-banner-failed = 설치하지 못했습니다: { $message }
# 다른 머신 문서의 배너 · 알림(18-m7-plan M7-31) — 머신 이름은 Desktop 별명이다.
lsp-banner-on-machine = { $machine }: { $text }
lsp-banner-offline = { $machine } 연결 끊김. 다시 연결되면 언어 서버 상태를 확인합니다.

## 라이선스 · 출처 확인 다이얼로그(처음 한 번 — 결정 M4-D2)

# $name: 패키지, $version: 판
tools-confirm-title = { $name } { $version } 설치
tools-confirm-update-title = { $name } { $version } 버전으로 업데이트
tools-confirm-machine = 설치할 머신: { $machine }
tools-confirm-intro = 처음 설치하는 패키지입니다. 출처와 라이선스를 확인하세요.
tools-confirm-changed = 버전, 라이선스 또는 출처가 변경되었습니다. 다시 확인하세요.
tools-confirm-description = 설명
tools-confirm-version = 버전
tools-confirm-license = 라이선스
tools-confirm-source = 출처
tools-confirm-integrity = 무결성
tools-confirm-integrity-pinned = Pitwall에 고정된 SHA-256으로 확인
tools-confirm-integrity-none = 체크섬이 없어 받은 파일이 변조되었는지 확인할 수 없습니다
tools-confirm-integrity-vendor = 배포처의 체크섬으로 확인합니다. 전송 중 변조는 막지만 배포처 서버가 침해된 경우는 막지 못합니다.
tools-confirm-size = 다운로드 크기
tools-confirm-size-unknown = 알 수 없음
tools-confirm-note = 참고
tools-confirm-homepage = 홈페이지
tools-confirm-cancel = 취소
tools-confirm-install = 설치
tools-confirm-update = 업데이트

## 설정 창 「도구」

tools-title = 도구
tools-intro = 언어 서버와 포매터를 Mason registry에서 설치합니다.
tools-loading = 불러오는 중…
# $error: 오류 원문
tools-load-failed = 불러오지 못했습니다: { $error }
tools-installed = 설치된 도구
tools-installed-empty = 설치된 도구가 없습니다
tools-col-name = 이름
tools-col-version = 버전
tools-col-language = 언어
tools-col-category = 분류
tools-col-license = 라이선스
tools-col-size = 크기
tools-col-checksum = 체크섬
tools-col-servers = 사용하는 서버
tools-col-actions = 작업
tools-checksum-pinned = 고정 해시
tools-checksum-none = 체크섬 없음
tools-checksum-vendor = 배포처 체크섬
# $version: 이전 판
tools-previous = 이전 버전 { $version }
# $problem: 쓸 수 없는 까닭
tools-problem = 다시 설치 필요: { $problem }
# $version: 받을 판
tools-update-to = 업데이트({ $version })
tools-rollback = 이전 버전 복원
tools-uninstall = 제거
tools-log = 설치 로그
tools-log-empty = 설치 로그가 없습니다
tools-log-close = 닫기
tools-search = registry 검색
tools-search-placeholder = 이름 · 설명
tools-filter-category = 분류
tools-filter-language = 언어
tools-filter-all = 전체
tools-install = 설치
tools-installed-badge = 설치됨
tools-bundled = 기본 번들
tools-deprecated = 더 이상 관리되지 않음
# $reason: 지원하지 않는 까닭
tools-unsupported = 이 기기에는 설치할 수 없습니다({ $reason })
# $count: 보인 결과 수
tools-truncated = 결과가 많아 { $count }개만 표시합니다
tools-search-empty = 검색 결과가 없습니다
tools-registry = registry
# $version: 지금 판, $pinned: 고정 판
tools-registry-version = 버전 { $version } · 고정 { $pinned }
# $time: 받은 때
tools-registry-checked = 마지막 확인 { $time }
tools-registry-snapshot = 앱에 포함된 목록 사용 중
tools-registry-latest = 최신 registry 사용(하루에 한 번 확인)
tools-registry-fetching = 가져오는 중…
# $error: 오류 원문
tools-registry-error = 마지막 업데이트 실패: { $error }
# $name: 패키지
tools-busy = { $name } 작업 중…
# $name: 패키지, $message: 오류 원문
tools-failed = { $name }: { $message }
tools-open-failed = { $url } 열기 실패: { $message }
# $name: 패키지, $version: 판
tools-done = { $name } { $version }
# $runtime: node · python
tools-runtime-missing = { $runtime } 필요. `mise use -g { $runtime }` 명령으로 설치하세요.

## 업데이트 알림 · 액션

action-tools-manage = 도구 관리 열기
# $count: 업데이트가 있는 도구 수
tools-updates-title = 도구 업데이트 { $count }개
# 체크아웃 추가(브랜치 팝업 「+ 원격 체크아웃 추가…」 · 원격 호스트의 [체크아웃 추가…]) — 묶음에 다른 머신의 체크아웃을 더한다
checkout-add-action = 원격 체크아웃 추가…
checkout-add-title = 원격 체크아웃 추가
# $project: 더할 묶음(프로젝트) 이름
checkout-add-into = ‘{ $project }’ 프로젝트에 다른 머신의 체크아웃을 추가합니다. 공통 커밋이 있는 같은 저장소만 추가할 수 있습니다.
checkout-add-new = 이 머신의 저장소로 새 프로젝트를 만듭니다. 이 컴퓨터에는 체크아웃이 생기지 않습니다.
checkout-add-machine = 머신
checkout-add-no-machines = 연결한 적이 있는 머신이 없습니다. 새 탭의 ‘원격 호스트’에서 먼저 연결하세요.
checkout-add-path = 경로
checkout-add-path-hint = 머신의 절대 경로(Relay의 roots 안)
checkout-add-submit = 추가
checkout-add-cancel = 취소
checkout-add-close = 닫기
# $machine: 머신 이름
checkout-add-running = { $machine }의 커밋 기록을 확인하는 중…
checkout-add-connecting = { $machine }에 연결하는 중…
checkout-add-added = 체크아웃을 추가했습니다
checkout-add-allow-large = 그대로 추가
# $count: 센 파일 수의 하한
checkout-add-large = 이 경로에 파일이 { $count }개 넘게 있습니다. 저장소 폴더가 맞는지 확인하세요.
checkout-add-not-git = git 저장소가 아닙니다
checkout-add-no-commits = 커밋이 없는 체크아웃이라 같은 저장소인지 확인할 수 없습니다
checkout-add-second-clone = 이 머신에는 이 프로젝트의 다른 클론이 이미 있습니다. 머신마다 하나만 추가할 수 있습니다. 기존 체크아웃에서 워크트리를 만들어 사용하세요.
checkout-add-already = 이미 추가된 체크아웃입니다. 브랜치 메뉴에서 선택하세요.
# $machine: 머신 이름
checkout-add-no-common = { $machine }의 체크아웃과 공통 커밋이 없습니다. 같은 저장소가 아닙니다.
checkout-add-shallow = 얕은 클론이라 { $machine }의 체크아웃과 같은 저장소인지 확인할 수 없습니다. 커밋 기록을 더 가져온 뒤(git fetch --deepen) 다시 추가하세요.
checkout-add-other-bundle = 이미 다른 프로젝트에 추가된 체크아웃입니다
checkout-add-changed = 확인하는 동안 프로젝트의 체크아웃이 변경되었습니다. 다시 추가하세요.
# $machine: 그 머신 이름 — 개인 전용 프로젝트인데 그 머신의 Pitwall 이 개인 전용으로 만들지 못한다(결정 D87)
checkout-add-config-mode = 이 프로젝트는 개인 전용이라 설정을 저장소 밖에 저장하지만, { $machine }의 Pitwall은 이를 지원하지 않는 이전 버전입니다. 업데이트한 뒤 다시 추가하세요.
# $seconds: 시간 상한(초)
checkout-add-timed-out = { $seconds }초 안에 같은 저장소인지 확인하지 못해 중지했습니다. 다시 시도하세요.
checkout-add-cancelled = 추가를 취소했습니다
checkout-add-cancelled-added = 취소하기 전에 체크아웃이 추가되었습니다. 브랜치 메뉴에서 확인하세요.
# $machine: 머신 이름, $path: 그 머신의 경로, $config: 그 머신의 relay.toml
checkout-add-outside-roots = { $machine }에서 Pitwall에 허용한 폴더가 아닙니다: { $path }. { $config }의 `roots`에 이 폴더나 상위 폴더를 추가하고 다시 시도하세요. Relay를 다시 시작하지 않아도 됩니다.
checkout-add-no-roots = { $machine }에서 Pitwall에 허용한 폴더가 없습니다. { $config }의 `roots`에 { $path } 폴더나 상위 폴더를 추가하고 다시 시도하세요. Relay를 다시 시작하지 않아도 됩니다.
# $machine: 머신 이름, $detail: 그 머신이 말한 까닭
checkout-add-refused = { $machine }에서 거절했습니다: { $detail }
checkout-add-all-taken = 연결한 모든 머신에 이미 이 프로젝트의 체크아웃이 있습니다. 머신마다 하나만 추가할 수 있습니다. 다른 폴더가 필요하면 워크트리를 만드세요.
checkout-add-unavailable = 머신에 연결되어 있지 않습니다. 원격 호스트에서 연결한 뒤 다시 추가하세요.
# $message: 실패 이유
checkout-add-failed = 체크아웃을 추가하지 못했습니다: { $message }

## 사람에게 보이는 RPC 오류(packages/rpc-client `setRpcErrorDescriber` — 창의 언어).

# 요청이나 응답이 링크 틀 상한을 넘어 그 요청만 실패했다(crates/pw-link mux.rs — M7-32). $size: 그 크기, $limit: 상한(둘 다 단위 포함)
rpc-error-message-too-large = 요청이나 응답의 크기({ $size })가 원격 연결의 한도({ $limit })를 넘어 실패했습니다. 파일 수나 범위를 줄여 다시 시도하세요.

# 원격 머신의 Host 알림 하나가 다른 머신과의 링크 한도를 넘어 빠졌다(19-v1-plan V1-17)
notification-dropped-too-large = 다른 머신에서 온 알림이 너무 커서 표시하지 못했습니다

## 설정 창의 왼쪽 메뉴. `settings-find-*` 는 화면에 보이지 않는 이름이다 — 검색이 이 말로도 그 묶음을 찾는다.
settings-group-app = 앱
settings-group-work = 작업
settings-group-agents = 에이전트
settings-group-device = 기기
settings-group-project = 프로젝트
settings-pane-look = 외관과 언어
settings-pane-editor = 에디터와 터미널
settings-pane-update = 업데이트
settings-pane-git = Git
settings-pane-run = 실행
settings-pane-db = DB
settings-pane-tools = 언어 서버와 포매터
settings-pane-agent-tools = 권한과 툴
settings-pane-agent-connect = 연결
settings-pane-sync = 설정 동기화
settings-pane-cli = 명령줄과 Orca
settings-pane-project = 프로젝트별 설정
settings-agent-connect-title = 에이전트 연결
settings-servers-title = 언어 서버와 디버거
settings-diagnostics-title = 진단 정보
settings-nav = 설정 메뉴
settings-version = 현재 버전
settings-check-updates = 업데이트 확인
settings-checking-updates = 확인하는 중…
settings-check-updates-failed = 업데이트를 확인하지 못했습니다: { $error }
settings-open-settings-file = 설정 파일 열기
settings-project-of = 프로젝트별 설정: { $name }
settings-find-look = theme dark light mode density 다크 라이트 모드
settings-find-editor = editor terminal 폰트
settings-find-update = update version preview 새 버전
settings-find-git = git 깃
settings-find-run = run history 기록
settings-find-db = database sql 데이터베이스
settings-find-tools = language server formatter debugger lsp dap 디버거
settings-find-agent-tools = mcp agent permission 승인
settings-find-agent-connect = mcp agent
settings-find-sync = sync backup 백업
settings-find-cli = cli shell command 셸 명령
settings-find-project = project

settings-keys-search = 설정 검색
settings-keys-other = 기타 설정
settings-keys-loading = 설정을 불러오는 중…
settings-keys-failed = 설정을 불러오거나 저장하지 못했습니다: { $error }
settings-keys-none = 검색 결과가 없습니다
settings-keys-not-connected = Host에 연결되어 있지 않습니다
settings-keys-project = 프로젝트
settings-keys-project-none = 프로젝트 선택
settings-keys-pick-project = 설정을 변경할 프로젝트를 선택하세요
settings-keys-layer-pick = 저장 위치
settings-keys-layer-shared = 공유(project.toml, 커밋됨)
settings-keys-layer-personal = 개인(project.local.toml, 커밋 안 됨)
settings-keys-layer-personal-folder = 개인(설정 폴더의 projects/)
settings-keys-personal-only-project = 개인 전용 프로젝트라 공유 설정 파일이 없습니다
settings-keys-writes-to = 저장 파일: { $path }
settings-keys-open-file = 파일 열기
settings-keys-open-failed = 파일을 열지 못했습니다: { $path }
settings-keys-file-missing = 파일이 없습니다. 설정을 처음 변경할 때 만듭니다.
settings-keys-link = 이 파일이나 .pitwall 폴더가 링크라 프로젝트 밖을 가리킬 수 있어 열거나 저장하지 않습니다. 링크 대신 일반 파일을 사용하세요.
settings-keys-hidden-chars = 값에 보이지 않는 문자가 있습니다:
settings-keys-expand = 펼치기({ $count }자)
settings-keys-collapse = 접기
settings-keys-secret-structured = 목록이나 표 형식의 값은 여기서 수정할 수 없습니다. ‘파일 열기’에서 수정하세요.
settings-keys-layer-builtin = 내장 기본값
settings-keys-layer-global = 전역
settings-keys-layer-shared-tag = 공유
settings-keys-layer-personal-tag = 개인
settings-keys-personal-only = 개인 파일에만 저장 가능
settings-keys-reset = 기본값으로
# 공유 탭에서 개인 레이어가 그 키를 이긴다(V1 실기 2회차 F-6). $file 은 개인 파일의 이름(project.local.toml).
settings-keys-overridden = 개인 파일({ $file })의 값이 우선 적용됩니다. 여기서 변경한 값은 개인 값을 삭제해야 적용됩니다.
settings-keys-overridden-clear = 개인 값 삭제
settings-keys-default = 기본값 { $value }
settings-keys-unset = 지정 안 함
settings-update-channel-stable = 정식
settings-update-channel-preview = 시험
settings-update-channel-hint = 시험을 선택하면 출시 전 버전도 받습니다. 정식으로 바꾸면 더 높은 정식 버전이 나올 때까지 현재 버전을 사용합니다.
settings-keys-name = 이름
settings-keys-not-json = JSON 형식이 아닙니다
settings-keys-secret = 비밀 값이라 표시하지 않음
settings-keys-secret-new = 새 값(Enter로 저장)
settings-keys-scope-global = 전역 설정
settings-keys-scope-project = 프로젝트 설정
settings-keys-scope-both = 전역 · 프로젝트 설정
settings-keys-kind-bool = 참/거짓
settings-keys-kind-int = 정수
settings-keys-kind-text = 텍스트
settings-keys-kind-choice = 선택
settings-keys-kind-text-list = 텍스트 목록
settings-keys-kind-choice-list = 선택 목록
settings-keys-kind-text-map = 이름과 텍스트 표
settings-keys-kind-table = 표
settings-keys-refused-bad-key = 설정 키 형식이 올바르지 않습니다: { $key }
settings-keys-refused-unknown = 등록되지 않은 설정 키입니다: { $key }
settings-keys-refused-scope = 이 키는 { $allowed }에만 저장할 수 있습니다
settings-keys-refused-layer = 이 키는 개인 파일에만 저장할 수 있습니다
settings-keys-refused-type = 값의 형식이 올바르지 않습니다. 필요한 형식: { $expected }
settings-keys-refused-range = { $min } ~ { $max } 사이의 값을 입력하세요
settings-keys-refused-choice = 다음 중 하나를 입력하세요: { $choices }
settings-keys-refused-denied = 저장할 수 없습니다: { $error }

## 설정 > 동기화(V1-30 — settings/sync-section.tsx)
settings-sync-title = 설정 동기화
settings-sync-intro = 비공개 git 저장소로 다른 기기와 설정을 맞춥니다. 비밀 값, 기기 고유 값, settings.local.toml은 제외됩니다.
settings-sync-two-ways = 이미 dotfiles로 설정 폴더를 맞추고 있다면 켜지 마세요.
settings-sync-network = 켜면 앱을 시작할 때마다 저장소에 접속합니다.
settings-sync-loading = 동기화 설정을 불러오는 중…
settings-sync-failed = 동기화 설정을 불러오지 못했습니다: { $error }
settings-sync-repo = 저장소 주소
settings-sync-enable = 켜고 동기화
settings-sync-disable = 끄기
settings-sync-off = 꺼짐. 저장소와 저장소의 설정은 그대로 있습니다.
settings-sync-run = 지금 동기화
settings-sync-running = 동기화하는 중…
settings-sync-device = 이 기기 이름: { $name }
settings-sync-last-none = 동기화 기록 없음
settings-sync-last-synced = 마지막 동기화 { $time } · 이 기기에서 변경한 파일 { $written }개
settings-sync-last-pushed = 저장소로 보냈습니다
settings-sync-last-conflicts = { $time } 같은 설정이 양쪽에서 다르게 변경되어 중지했습니다. 변경한 파일은 없습니다.
settings-sync-last-failed = { $time } 동기화하지 못했습니다: { $reason }
settings-sync-last-written = 중지하기 전에 변경한 파일: { $files }
settings-sync-message = 자세히:
settings-sync-ignored = 받은 파일에서 동기화하지 않는 설정을 제외했습니다: { $keys }
settings-sync-action-failed = 완료하지 못했습니다: { $error }
settings-sync-reason-not-configured = 동기화가 꺼져 있거나 저장소 주소가 없습니다
settings-sync-reason-invalid-address = https, ssh 또는 user@host:path 형식의 주소를 입력하세요
settings-sync-reason-unexpected-git-config = 동기화 저장소의 git 설정에 Pitwall이 넣지 않은 값이 있습니다. 이 폴더를 삭제한 뒤 다시 시도하세요
settings-sync-reason-busy = 다른 동기화가 진행 중입니다
settings-sync-reason-git = git 명령이 실패했습니다. 인증과 네트워크를 확인하세요
settings-sync-reason-unsafe-repository = 저장소에 링크, 서브모듈 또는 잘못된 경로가 있어 중지했습니다. 변경한 파일은 없습니다
settings-sync-reason-too-large = 저장소가 너무 큽니다. 변경한 파일은 없습니다
settings-sync-reason-invalid-file = 이 기기나 저장소의 파일이 올바른 TOML(UTF-8) 형식이 아닙니다
settings-sync-reason-file-changed = 동기화하는 동안 이 기기의 파일이 변경되었습니다. 다시 동기화하세요
settings-sync-reason-remote-moved = 다른 기기에서 먼저 변경했습니다. 다시 동기화하세요
settings-sync-reason-io = 파일을 저장하지 못했습니다
settings-sync-reason-cancelled = 취소했습니다
settings-sync-reason-first-sync-choice = 시작 방법을 선택하세요
settings-sync-first-title = 저장소에 이미 설정이 있습니다
settings-sync-first-intro = 이 기기에도 설정이 있습니다. 어느 쪽을 사용할지 선택하세요.
settings-sync-first-overwrite = 이 기기의 설정으로 덮어쓰기
settings-sync-first-overwrite-note = 저장소에만 있는 값과 파일은 삭제됩니다.
settings-sync-first-take = 저장소의 설정 가져오기
settings-sync-first-take-note = 이 기기에만 있는 값과 파일은 삭제됩니다. 명령, 서버, 승인 정책은 검토한 뒤 적용됩니다.
settings-sync-first-merge = 병합
settings-sync-first-merge-note = 양쪽 값이 다른 설정은 하나씩 선택합니다.
settings-sync-conflicts-title = 충돌한 설정
settings-sync-conflicts-intro = 설정마다 남길 값을 선택하세요. 모두 선택해야 동기화할 수 있습니다.
settings-sync-conflict-local = 이 기기
settings-sync-conflict-remote = 다른 기기
settings-sync-conflict-base = 마지막 동기화
settings-sync-conflict-apply = 선택한 값으로 동기화
settings-sync-value-none = (없음)
settings-sync-review-title = 검토 대기 { $count }개
settings-sync-review-intro = 다른 기기에서 변경한 명령, 서버, 접속 대상, 승인 정책입니다. 수락해야 이 기기에 적용됩니다.
settings-sync-review-kept = 검토하지 않은 변경 { $count }개가 남아 있습니다. 같은 저장소로 다시 켜면 검토할 수 있습니다.
settings-sync-review-whole-file = 파일 전체
settings-sync-review-local = 현재 값
settings-sync-review-remote = 받은 값
settings-sync-review-from = { $device } · { $time }
settings-sync-review-from-unknown = 알 수 없는 기기 · { $time }
settings-sync-review-changed = 검토하는 동안 받은 값이 다시 변경되었습니다
settings-sync-review-reasked = 거절한 값이 다른 기기에서 다시 변경되었습니다
settings-sync-review-accept = 수락
settings-sync-review-discard = 거절
settings-sync-review-accept-all = 모두 수락
settings-sync-review-discard-all = 모두 거절
settings-sync-review-item-failed = { $key }: { $error }
settings-sync-review-secrets-dropped = 수락하면 이 기기의 비밀 값 { $count }개가 삭제됩니다. 목록의 순서가 달라 옮길 수 없습니다. 수락한 뒤 다시 입력하세요.
settings-sync-secrets-dropped = 이 기기의 비밀 값 { $count }개가 삭제되었습니다. 목록의 순서가 달라 옮기지 못했습니다. 다시 입력하세요.

## 프로젝트 탭 줄(src/tabs/tab-strip.tsx)

tabs-label = 프로젝트 탭
# 프로젝트가 아니라 새 탭 화면인 탭의 이름, 「+」 단추의 이름.
tabs-new-tab = 새 탭
tabs-close = { $name } 닫기
tabs-unsaved = 저장하지 않은 편집
tabs-approvals = MCP 승인 대기 { $count }건
tabs-machine = { $name }에서 작업 중
tabs-dead = 비정상 종료됨
# 웹뷰의 프로세스가 죽은 탭의 페이지(src/tabs/crashed-tab.tsx). $name: 프로젝트 이름
tabs-crashed-title = ‘{ $name }’ 탭이 비정상 종료되었습니다
tabs-crashed-title-unnamed = 탭이 비정상 종료되었습니다
tabs-crashed-lost = 다음 내용이 사라졌습니다:
tabs-crashed-lost-edits = 저장하지 않은 편집
tabs-crashed-lost-terminals = 이 컴퓨터에서 실행 중이던 터미널
tabs-crashed-kept = 저장한 파일과 실행 중인 작업은 그대로 있습니다.
tabs-crashed-reload = 다시 열기
tabs-crashed-close = 탭 닫기
# $command: show | newTab | close | closeOthers | move | reveal | reorder
tabs-failed =
    { $command ->
        [show] 탭을 표시하지 못했습니다: { $message }
        [newTab] 새 탭을 열지 못했습니다: { $message }
        [close] 탭을 닫지 못했습니다: { $message }
        [closeOthers] 다른 탭을 닫지 못했습니다: { $message }
        [move] 탭을 이동하지 못했습니다: { $message }
        [reveal] 폴더를 열지 못했습니다: { $message }
       *[other] 탭 순서를 변경하지 못했습니다: { $message }
    }
tabs-dismiss = 알림 닫기
tabs-menu-close = 닫기
tabs-menu-close-others = 다른 탭 닫기
tabs-menu-move-to-new-window = 탭을 새 창으로 이동
tabs-menu-move-to-window = 탭을 다른 창으로 이동
# $platform: mac | win | linux
tabs-menu-reveal =
    { $platform ->
        [mac] Finder에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
tabs-action-next = 다음 프로젝트 탭
tabs-action-previous = 이전 프로젝트 탭
tabs-action-new = 새 탭
tabs-action-close = 프로젝트 탭 닫기
tabs-action-close-others = 다른 프로젝트 탭 닫기
tabs-action-move-to-new-window = 프로젝트 탭을 새 창으로 이동
tabs-action-move-to-window = 프로젝트 탭을 다른 창으로 이동
# $platform: mac | win | linux
tabs-action-reveal =
    { $platform ->
        [mac] 프로젝트를 Finder에서 보기
        [win] 프로젝트를 탐색기에서 보기
       *[other] 프로젝트를 파일 관리자에서 보기
    }

# 부품(단추 · 창 · 입력)이 스스로 다는 이름
part-close = 닫기
part-maximize = 크게 보기
part-clear-search = 검색어 지우기
part-show-password = 비밀번호 보기
part-hide-password = 비밀번호 숨기기
part-draw-failed = 화면을 표시하지 못했습니다
part-draw-again = 다시 시도
