### 네이티브 메뉴(apps/desktop/src-tauri/src/menu.rs). Rust 가 그린다. $app 은 앱 이름이다.

menu-app = Pitwall
menu-file = 파일
menu-edit = 편집
menu-window = 윈도우
menu-help = 도움말

menu-about = { $app } 정보
menu-settings = 설정…
menu-install-shell-command = Shell 명령 설치
menu-services = 서비스
menu-hide = { $app } 가리기
menu-hide-others = 기타 가리기
menu-show-all = 모두 보기
menu-quit = { $app } 종료

menu-new-tab = 새 탭
menu-new-window = 새 창
menu-close-project-tab = 프로젝트 탭 닫기
# ⌘W(키맵 액션 window.close): 에디터 탭이 있으면 그 탭, 없으면 프로젝트 탭을 닫는다.
menu-close = 닫기
# ⌘S(키맵 액션 editor.save): 활성 탭의 문서를 저장한다.
menu-save = 저장

menu-undo = 실행 취소
menu-redo = 다시 실행
menu-cut = 잘라내기
menu-copy = 복사
menu-paste = 붙여넣기
menu-select-all = 전체 선택
# 여러 커서의 명령을 묶은 하위 메뉴
menu-carets = 커서

menu-next-project-tab = 다음 프로젝트 탭
menu-previous-project-tab = 이전 프로젝트 탭
menu-move-tab-to-new-window = 탭을 새 창으로 이동
menu-move-tab-to-window = 탭을 다른 창으로 이동
menu-minimize = 최소화
menu-maximize = 확대/축소
menu-fullscreen = 전체 화면 전환

menu-search-everywhere = 통합 검색…
menu-find-action = 액션 검색…
menu-copy-diagnostics = 진단 정보 복사
menu-check-updates = 업데이트 확인…
# 새 버전을 찾은 뒤 menu-check-updates 대신 보인다. $version: 새 버전.
menu-update-available = { $version } 버전으로 업데이트…

## 「Shell 명령 설치」 결과 대화상자(apps/desktop/src-tauri/src/shell_command.rs). $target: 명령을 설치한 자리.

shell-command-title = Shell 명령 설치
shell-command-installed = { $target }에 ‘pitwall’ 명령을 설치했습니다.

    터미널에서 `pitwall <경로>`를 실행하면 Pitwall에서 열립니다.
shell-command-already = ‘pitwall’ 명령이 이미 설치되어 있습니다: { $target }
# $previous: 옛 링크가 가리키던 것
shell-command-replaced = { $target }에 ‘pitwall’ 명령을 설치했습니다.

    이전 링크를 교체했습니다: { $previous }
# $error: 실패한 이유
shell-command-failed = ‘pitwall’ 명령을 설치하지 못했습니다.

    { $error }

## 업데이트 대화상자(apps/desktop/src-tauri/src/update.rs). $app: 앱 이름, $current: 실행 중인 버전, $version: 새 버전.

update-title = 소프트웨어 업데이트
update-available = { $app } { $version } 버전이 있습니다. 현재 버전은 { $current }입니다.

    설치하고 다시 시작할까요?
update-install = 설치하고 다시 시작
update-later = 나중에
update-none = 최신 버전입니다({ $app } { $current }).
# $reason: update-reason-* 문장 중 하나
update-check-failed = 업데이트를 확인하지 못했습니다.

    { $reason }
# $reason: update-reason-* 문장 중 하나
update-install-failed = { $app } { $version } 버전을 설치하지 못했습니다. 현재 버전은 계속 사용할 수 있습니다.

    { $reason }
update-reason-no-manifest = 이 버전의 업데이트 정보가 없습니다. 릴리스 페이지에서 앱을 다운로드하세요.
update-reason-signature = 다운로드한 파일의 서명이 올바르지 않습니다.
update-reason-no-package = 새 버전에 이 기기용 파일이 없습니다.
update-reason-read-only = 앱을 업데이트할 수 없는 위치에서 실행 중입니다. { $app } 앱을 응용 프로그램 폴더로 옮겨 연 뒤 다시 시도하세요.
update-reason-permission = 앱을 업데이트할 권한이 없습니다. 관리자 계정으로 다시 시도하세요.
update-reason-app-moved = 앱을 원래 위치로 되돌리지 못해 다른 이름으로 남겼습니다. 릴리스 페이지에서 { $app } 앱을 다시 다운로드하세요.
update-reason-network = 서버가 응답하지 않습니다. 네트워크 연결을 확인하고 다시 시도하세요.
update-reason-other = 자세한 내용은 로그에서 확인하세요. 릴리스 페이지에서 직접 다운로드할 수도 있습니다.
# deb · rpm 설치본은 스스로 업데이트하지 않는다.
update-package-manager = 시스템 패키지(deb, rpm)로 설치한 { $app } { $current } 버전은 자동으로 업데이트되지 않습니다.

    패키지 관리자로 업데이트하거나 릴리스 페이지에서 새 패키지를 다운로드하세요.
# 업데이트를 받은 뒤 모든 창을 닫는 중에 한 창이 미저장 확인에서 [취소] 했다.
update-restart-cancelled = 저장하지 않은 편집이 있어 다시 시작하지 않았습니다.

    { $app } 앱을 종료할 때 업데이트가 설치됩니다.
update-already-running = 이미 업데이트를 확인하거나 다운로드하고 있습니다.
update-dev-build = 개발 빌드에서는 업데이트를 확인할 수 없습니다.

# 닫는 중에 페이지가 멈춘 탭. $name: 프로젝트 이름
tab-hung-title = 탭이 응답하지 않습니다
tab-hung = ‘{ $name }’ 탭이 응답하지 않아 저장하지 않은 편집이 있는지 확인할 수 없습니다.

    닫으면 저장하지 않은 편집이 사라집니다.
tab-hung-close = 저장하지 않고 닫기
tab-hung-wait = 기다리기

# 웹뷰가 죽거나 멈춰 스스로 묻지 못하는 탭을 닫으면 끝나는 실행. $name: 프로젝트 이름, $count: 실행 수, $runs: 실행 이름들
tab-runs-title = 실행 중 { $count }개
tab-runs = ‘{ $name }’ 탭을 닫으면 다음 실행과 자식 프로세스가 중지됩니다: { $runs }
tab-runs-close = 중지하고 닫기
tab-runs-wait = 취소
