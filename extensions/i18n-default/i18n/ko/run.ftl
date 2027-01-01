# 「실행」 툴 윈도우 · 콘솔 · 상태바 실행 수 · 닫기 확인(17-m6-plan M6-06, src/run).
# M6-07 · M6-08 · M6-09 · M6-18 이 실행 화면의 문구를 여기에 더한다.

## 「실행」 툴 윈도우

# 「실행」 툴 윈도우의 두 묶음
run-list-live = 실행 중
run-list-past = 지난 실행
run-toolbar-label = 실행 로그 도구
run-empty = 실행한 작업이 없습니다
run-no-host = Host에 연결되어 있지 않아 실행을 표시할 수 없습니다
# $state: running, stopping, exited
run-state =
    { $state ->
        [running] 실행 중
        [stopping] 중지 중
       *[exited] 종료됨
    }
# $code: 끝 코드
run-exit-code = 종료 코드 { $code }
# $signal: 실행을 끝낸 신호(예: 「Terminated: 15」)
run-exit-signal = { $signal }
# 끝 코드 없이 끝난 SSH 명령. $end: src/run/strings.ts 의 remoteEnd
run-exit-remote =
    { $end ->
        [notConnected] 연결하지 못함
        [connectTimedOut] 연결하지 못함
        [stopped] 중지됨
        [notStarted] 중지됨
        [timedOut] 시간 제한 초과
       *[unknown] 결과를 알 수 없음
    }
# SSH 명령이 연결을 기다린다. $kind: connecting, prompt, retryWait
run-phase =
    { $kind ->
        [prompt] 답을 기다리는 중
       *[connecting] 연결 중
    }
run-launched-by-window = 이 프로젝트 탭에서 실행
# $client: 에이전트의 클라이언트 이름(예: 「claude-code」)
run-launched-by-agent = 에이전트({ $client })가 실행
run-agent-unknown = 알 수 없는 클라이언트
# $time: 시작 시각
run-started-at = { $time } 시작
# $name: 실행 이름
run-close-tab = ‘{ $name }’ 닫기
run-rerun = 다시 실행
run-stop = 중지
run-scroll-lock = 스크롤 고정
run-clear = 콘솔 비우기
run-search = 콘솔에서 찾기
run-search-input = 콘솔에서 찾기
run-search-next = 다음 결과
run-search-previous = 이전 결과
run-search-close = 찾기 닫기
run-stop-failed = 실행을 중지하지 못했습니다
run-rerun-failed = 다시 실행하지 못했습니다
# $code: 끝 코드, 신호로 끝났으면 none. $signal: 신호 이름($code 가 none 일 때)
run-exited-line =
    { $code ->
        [none] [프로세스가 신호 { $signal }로 종료됨]
       *[other] [프로세스가 종료 코드 { $code }로 종료됨]
    }
run-exited-remote-line =
    { $end ->
        [notConnected] [원격 호스트에 연결하지 못해 명령을 실행하지 않음]
        [connectTimedOut] [연결 시간 제한이 지나 명령을 실행하지 않음. 제한은 원격 호스트의 ‘명령 권한’에서 바꿀 수 있음]
        [stopped] [중지됨]
        [notStarted] [연결하기 전에 중지해 명령을 실행하지 않음]
        [timedOut] [시간 제한이 지나 중지됨]
        [unconfirmed] [중지했지만 명령이 끝났는지 확인하지 못함. 원격 호스트에서 아직 실행 중일 수 있음]
        [lost] [연결이 끊겨 결과를 알 수 없음. 명령이 아직 실행 중일 수 있음]
       *[unknown] [연결이 끊겨 결과를 알 수 없음]
    }
# $bytes: 바이트 수
run-dropped-line = [앞부분 출력 { $bytes }바이트가 삭제되었습니다]
# 출력 한 조각이 다른 머신과의 링크 한도를 넘어 빠졌다(19-v1-plan V1-17)
run-too-large-line = [출력 일부가 너무 커서 표시하지 못했습니다]
# $message: Host 가 알린 까닭
run-attach-failed = [출력을 표시하지 못했습니다: { $message }]

## 포트 칩(M6-08 의 포트, src/run/run-ports.tsx 가 그린다)

# $port: TCP 포트 번호
run-port-label = :{ $port }
# $url: 칩이 여는 주소(http://localhost:<port>, IPv6 에만 듣으면 http://[::1]:<port>)
run-port-open = { $url } 열기
# 모든 주소(0.0.0.0 · ::)에 듣는 포트 — 다른 기기에서도 닿는다
run-port-all-addresses = 외부 접속 가능
# 다른 머신에서 도는 실행의 포트 — 그 머신의 포트라 이 컴퓨터의 브라우저로 열지 않는다. $port: 포트, $machine: 머신 이름
run-port-remote = { $machine }의 포트 { $port }입니다. 이 컴퓨터에서 열려면 로컬로 포워딩하세요.
# 다른 머신의 포트를 로컬로 포워딩하는 단추(18-m7-plan M7-22)
run-port-forward = 로컬로 포워딩
# 포워딩을 여는 중
run-port-forward-opening = 포워딩하는 중…
# 포워딩한 포트 — 칩이 포워딩이 실제로 듣는 루프백 주소를 연다. $url: http://127.0.0.1:<로컬 포트>(또는 http://[::1]:<로컬 포트>)
run-port-forwarded = { $url } 열기(포워딩됨)
run-port-forward-stop = 포워딩 중지
# 이 컴퓨터에서 그 로컬 포트를 이미 쓴다. $port: 포트 번호
run-port-forward-in-use = 이 컴퓨터에서 이미 사용 중인 포트입니다: { $port }. 다른 포트를 입력하세요.
# 이 컴퓨터의 포워딩이 방금 놓아 OS 가 아직 쥔 포트(끝난 연결의 TIME_WAIT). $port: 포트 번호
run-port-forward-just-used = 방금 사용한 포트라 아직 사용할 수 없습니다: { $port }. 1분쯤 뒤 다시 시도하거나 다른 포트를 입력하세요.
# 다른 로컬 포트를 넣는 칸(비우면 빈 포트를 골라 준다)
run-port-forward-other = 로컬 포트
run-port-forward-other-hint = 비워 두면 자동으로 선택합니다
run-port-forward-retry = 포워딩
# $message: Host 의 오류(영어)
run-port-forward-failed = 포워딩하지 못했습니다: { $message }

## 포트 포워딩 목록(상태바 · 원격 호스트 시트, src/run/forward-list.tsx)

run-forwards-title = 포트 포워딩
run-forwards-empty = 포트 포워딩이 없습니다
run-forwards-from-settings = 설정에 추가한 포워딩은 연결된 호스트에서 바로 열립니다.
# 포워딩 하나. $local: 이 컴퓨터의 주소, $remote: 원격 머신의 주소, $host: 원격 호스트 이름
run-forwards-row = { $local } → { $host }의 { $remote }
run-forwards-origin-settings = 설정
run-forwards-origin-run = 실행
run-forwards-off = 끄기
run-forwards-traffic = 연결 { $connections } · { $bytes }
# 열지 않은 설정의 포워딩. $host: 설정의 local_host
run-forwards-not-loopback = 열지 않음: local_host에는 127.0.0.1이나 ::1만 사용할 수 있습니다(현재 { $host })
# $port: 로컬 포트
run-forwards-port-in-use = 열지 않음: 이미 사용 중인 로컬 포트({ $port })
# 설정 포워딩: 방금 끈 포워딩이 쓰던 포트라 아직 잡혀 있다. $port: 로컬 포트
run-forwards-port-just-used = 열지 않음: 방금 사용한 로컬 포트({ $port }). 1분쯤 뒤 다시 연결하면 열립니다.
# $message: 오류(영어)
run-forwards-failed = 열지 않음: { $message }
# 상태바 항목. $count: 포워딩 수
run-forwards-status = 포워딩 { $count }
run-forwards-status-hint = 포트 포워딩 { $count }개 보기

## 상태바

# $count: 이 프로젝트에서 실행 중인 것
run-status-label = 실행 { $count }
# $count: 위와 같다
run-status-hint = 이 프로젝트에서 { $count }개 실행 중. 실행 툴 윈도우 열기

## 실행이 남은 채 프로젝트 탭을 닫을 때(M6-06 ⑥)

# $count: 아직 실행 중인 것
run-close-title = 실행 중 { $count }개
run-close-body = 프로젝트 탭을 닫으면 다음 실행과 자식 프로세스가 중지됩니다.
run-close-human = 직접 실행
# $client: 에이전트의 클라이언트 이름
run-close-agent = 에이전트({ $client })가 실행
run-close-confirm = 중지하고 닫기
run-close-cancel = 취소

## 실행 선택기 · 액션(M6-07, src/run/run-picker.tsx · run-actions.ts)

run-picker-label = 실행 구성
run-picker-none = 구성 없음
# $name: 구성 이름, $profile: 프로필 이름
run-picker-with-profile = { $name } · { $profile }
run-picker-choose = 실행 구성 선택
# 실행할 체크아웃 고르기(10-ui.md 2.9 「실행 · 터미널의 대상」)
run-target = 실행할 체크아웃
# 활성 체크아웃을 따르는 항목. $checkout: 지금 활성 체크아웃
run-target-active = 활성 체크아웃 사용({ $checkout })
# 체크아웃 이름. $machine: 머신 이름, $worktree: 워크트리 이름(메인 체크아웃이면 main)
run-target-checkout =
    { $worktree ->
        [main] { $machine } · 메인 체크아웃
       *[other] { $machine } · { $worktree }
    }
# 고른 체크아웃에서 실행 구성 고르기(다른 기능이 체크아웃을 실어 부른다 — 키 없음)
run-action-choose-in = 실행: 선택한 체크아웃에서 구성을 선택해 실행
run-picker-search = 구성 · 태스크 검색
run-picker-empty = 검색 결과가 없습니다
run-picker-group-configs = 구성
run-picker-group-detected = 감지됨
run-picker-group-unusable = 사용할 수 없음
# $count: 개인 전용 프로젝트라 읽지 않은 저장소 .pitwall/run/ 의 구성 파일 수
run-picker-repository-skipped = 개인 전용 프로젝트라 저장소(.pitwall/run/)의 구성 파일 { $count }개를 사용하지 않습니다.
# $machine: 그 머신 이름 — 그 체크아웃은 저장소 설정을 읽는데 이 컴퓨터의 프로젝트는 개인 전용이다(결정 D87)
run-picker-reads-repository = 이 컴퓨터의 프로젝트는 개인 전용이지만 { $machine }의 이 체크아웃은 저장소 설정(.pitwall/)을 사용합니다.
# $machine: 그 머신 이름 — 그 체크아웃은 개인 전용인데 이 컴퓨터의 프로젝트는 저장소 설정을 읽는다(결정 D87)
run-picker-personal-there = { $machine }의 이 체크아웃은 개인 전용이라 이 컴퓨터와 달리 저장소 설정(.pitwall/)을 사용하지 않습니다.
run-picker-group-more = 더 보기
# $detector: 감지기(npm · make · gradle …), $source: 감지 출처 파일 이름
run-picker-detected-from = { $detector } · { $source }
run-picker-save-detected = 구성으로 저장
run-picker-edit = 구성 편집…
run-picker-new = 새 구성…
# $detector: gradle · maven · mise
run-picker-read-tasks = { $detector } 태스크 불러오기
# $detector: 위와 같다
run-picker-reread-tasks = { $detector } 태스크 새로고침
# $detector: 위와 같다, $message: 까닭
run-picker-read-failed = { $detector } 태스크를 불러오지 못했습니다: { $message }
run-picker-run = 실행
run-picker-run-now = ‘{ $name }’ 실행
run-picker-debug = 디버그
run-picker-debug-none = 이 구성에는 [debug] 설정이 없습니다
# 실행할 체크아웃이 활성 체크아웃이 아닐 때 — 디버그는 활성 체크아웃에서 열린다
run-picker-debug-install-path = { $machine }에서 자동으로 설치할 수 없으면 어댑터를 직접 설치하고 설정에 경로를 입력하세요: [dap.{ $adapter }] path
run-picker-debug-active-only = 디버그는 활성 체크아웃에서만 사용할 수 있습니다. 실행할 체크아웃을 활성 체크아웃으로 변경하세요.
# $message: 오류 원문
run-picker-debug-failed = 디버그를 시작하지 못했습니다: { $message }
run-picker-stop = 중지
# $reason: 쓸 수 없는 까닭(Host 의 글)
run-picker-unusable-reason = 사용할 수 없음: { $reason }
# $message: Host 가 알린 까닭
run-picker-list-failed = 실행 구성을 불러오지 못했습니다: { $message }
# $message: Host 가 알린 까닭
run-start-failed = 실행하지 못했습니다: { $message }
run-action-current = 실행(현재 구성)
run-action-debug = 디버그(현재 구성)
run-action-choose = 구성을 선택해 실행
run-action-stop = 실행 중지
run-action-edit = 실행 구성 편집

## 첫 실행 확인(M6-07 ⑥, src/run/run-confirm-dialog.tsx)

# $name: 구성 이름
run-confirm-title = { $name } 구성을 처음 실행합니다
run-confirm-body = 에이전트나 다른 사람이 변경한 구성일 수 있습니다. 내용을 확인하고 실행하세요.
run-confirm-kind = 종류
run-confirm-command = 명령
run-confirm-definition = 실행할 정의
run-confirm-cwd = 작업 폴더
run-confirm-profile = 프로필
run-confirm-env = 환경 변수
run-confirm-env-none = 없음
run-confirm-env-files = .env 파일
run-confirm-masked = 비밀 값으로 보여 가렸습니다
run-confirm-secret-warning = 명령에 비밀번호나 토큰으로 보이는 값이 그대로 들어 있습니다. 확인하고 실행하세요.
run-confirm-not-recorded = 이 구성은 실행할 때마다 확인합니다.
run-confirm-order = 순서:
run-confirm-order-then = { $first } → { $next }
run-confirm-order-together = { $items } 동시에
run-confirm-sql-connections = 비밀번호를 사용하는 DB 연결:
run-confirm-run = 실행
run-confirm-cancel = 취소

## 구성 편집(M6-07 ③, src/run/config-editor.tsx)

run-editor-title-new = 새 실행 구성
# $name: 구성 이름
run-editor-title-edit = 실행 구성 편집: { $name }
run-editor-id = ID(파일 이름)
run-editor-id-hint = 영문자, 숫자, -, _ 64자까지
run-editor-name = 이름
run-editor-type = 종류
run-editor-cwd = 작업 폴더
run-editor-cwd-hint = 프로젝트 기준 경로. 비워 두면 프로젝트 폴더
run-editor-env = 환경 변수
run-editor-env-name = 이름
run-editor-env-value = 값
run-editor-env-add = 변수 추가
# $name: 변수 이름
run-editor-env-remove = { $name } 제거
run-editor-env-file = .env 파일
run-editor-env-file-hint = 프로젝트 기준 경로를 한 줄에 하나씩. 아래 파일의 값이 우선합니다.
run-editor-before = 먼저 실행
run-editor-before-hint = 구성 ID를 한 줄에 하나씩. 순서대로 모두 성공해야 이 구성을 실행합니다. 준비 조건이 있는 서버는 준비되면 다음으로 넘어갑니다.
run-editor-list-hint = 한 줄에 하나씩
run-editor-location = 저장 위치
run-editor-location-shared = 공유(.pitwall/run/<id>.toml, 커밋됨)
run-editor-location-local = 개인(<id>.local.toml, 이 기기에만 저장)
run-editor-form = 양식
run-editor-toml = TOML 보기
run-editor-toml-hint = 저장할 내용(읽기 전용)
# $path: 쓸 파일
run-editor-toml-path = { $path }
# $message: 미리보기를 만들지 못한 까닭
run-editor-toml-failed = 미리보기를 만들지 못했습니다: { $message }
# $field: 칸 이름
run-editor-required = 필수 항목입니다: { $field }
run-editor-save = 저장
run-editor-cancel = 취소
run-editor-delete = 삭제
# $message: Host 가 알린 까닭
run-editor-save-failed = 저장하지 못했습니다: { $message }
# $message: Host 가 알린 까닭
run-editor-delete-failed = 삭제하지 못했습니다: { $message }
run-editor-kept = 프로필과 [debug] 설정은 여기서 수정할 수 없으며 그대로 유지됩니다.

## 설정 창 「실행」(M6-07 ③)

run-settings-title = 실행
run-settings-body = 프로젝트 탭의 실행 구성 메뉴에서 ‘구성 편집…’을 선택하세요.

## 디버그(M6-18 — 「디버그」 툴 윈도우 · 브레이크포인트 거터 · 편집 · 목록, src/debug/)

debug-source-outside = 프로젝트 밖
debug-source-held = 디버거가 제공한 소스
# $adapter: 디버그 어댑터 id, $name: 어댑터가 그 소스에 준 이름(경로가 아니다)
debug-source-adapter = { $adapter } 소스 · { $name }
# $path: 실제 경로와 다를 때 프로그램이 보고한 경로
debug-source-reported = 디버거가 알린 경로 { $path }
debug-no-host = Host에 연결되지 않았습니다
debug-no-session = 디버그 세션이 없습니다
debug-sessions-label = 디버그 세션
# $state: running · stopped · ended
debug-state = { $state ->
    [running] 실행 중
    [stopped] 일시 정지됨
   *[ended] 종료됨
}
# $reason: 어댑터가 준 까닭(breakpoint · step · exception · pause …) — 그대로 보인다
debug-stopped-reason = 일시 정지됨: { $reason }
debug-resume = 계속
debug-pause = 일시 정지
debug-step-over = 스텝 오버
debug-step-into = 스텝 인투
debug-step-out = 스텝 아웃
debug-stop = 중지
debug-debugger = 디버거
debug-frames = 프레임
debug-threads = 스레드
debug-variables = 변수
debug-watches = 조사식
debug-console = 콘솔
debug-no-frames = 프로그램이 일시 정지되면 표시됩니다
debug-no-variables = 프레임을 선택하세요
debug-outside-frame = 프로젝트 밖의 소스(읽기 전용)
debug-add-watch = 조사식 추가…
debug-remove-watch = 조사식 삭제
debug-console-input = 평가할 식
debug-console-hint = Enter로 프로그램 안에서 실행하고, ↑ ↓로 이전 기록을 봅니다.
# $count: 다음 쪽이 더 읽는 자식 수
debug-more = { $count }개 더…
debug-value-cut = (일부만 표시)
debug-too-deep = (중첩이 깊어 표시할 수 없음)
# $message: 오류 원문
debug-read-failed = 읽지 못했습니다: { $message }
debug-start-failed = 디버그를 시작하지 못했습니다
debug-control-failed = 디버거 작업을 완료하지 못했습니다
# 활성 체크아웃을 옮긴 뒤 다른 머신에 남은 디버그 세션. $machine: 그 머신 이름, $count: 세션 수
debug-elsewhere-sessions = { $machine }에 디버그 세션 { $count }개
debug-elsewhere-disconnected = { $machine }에 디버그 세션 있음(연결 끊김)
debug-elsewhere-end = 중지
debug-elsewhere-end-title = { $machine }의 디버그 세션 중지
debug-elsewhere-end-failed = { $machine }의 디버그 세션을 중지하지 못했습니다
# $file: 파일 이름, $line: 줄 번호
debug-bp-title = 브레이크포인트 · { $file }:{ $line }
debug-bp-enabled = 사용
debug-bp-condition = 조건(참일 때만 멈춤)
debug-bp-log-message = 로그 메시지(멈추지 않음, { "{" }식{ "}" }은 값으로 표시)
debug-bp-hit-condition = 적중 횟수
debug-bp-remove = 삭제
debug-bp-done = 닫기
debug-bp-plain = 브레이크포인트
# $text: 적은 식 · 메시지 그대로
debug-bp-describe-condition = 조건: { $text }
debug-bp-describe-log = 로그: { $text }
debug-bp-describe-hit = 적중 횟수: { $text }
debug-bp-disabled = 꺼짐
# $message: 어댑터가 확인하지 못한 까닭(빌 수 있다)
debug-bp-unverified = 디버거가 확인하지 못했습니다 { $message }
debug-bp-agent = 에이전트가 추가
debug-bp-agent-expression = 에이전트가 추가. 이 식은 프로그램 안에서 실행됩니다.
debug-bp-list-title = 브레이크포인트
debug-bp-list-empty = 브레이크포인트가 없습니다
debug-bp-list-unsaved = 파일을 저장해야 적용됩니다
# $message: Host 의 까닭(영어)
debug-bp-list-problem = 저장된 브레이크포인트를 불러오지 못했습니다: { $message }
action-debug-step-over = 스텝 오버
action-debug-step-into = 스텝 인투
action-debug-step-out = 스텝 아웃
action-debug-resume = 디버그 계속
action-debug-pause = 디버그 일시 정지
action-debug-toggle-breakpoint = 브레이크포인트 추가/삭제
action-debug-view-breakpoints = 브레이크포인트 보기
action-debug-evaluate = 식 평가

## 사슬(before · 복합 구성 — run-chain.tsx)
run-chain-failed = { $config }: { $step } 단계에서 실패해 나머지를 실행하지 않았습니다: { $message }
run-chain-stopped = { $config }: { $step } 단계에서 중지되어 나머지를 실행하지 않았습니다
# 사슬 소식 하나가 다른 머신과의 링크 한도를 넘어 빠졌다(19-v1-plan V1-17)
run-chain-event-dropped = 실행 상태 알림이 너무 커서 표시하지 못했습니다. 실행 탭에서 상태를 확인하세요.

## .http 요청(19-v1-plan V1-26) — .http 파일의 ▶ 거터와 응답 패널.

http-send = { $machine }에서 이 요청 보내기
http-send-to = { $machine }에서 { $target } 보내기
http-request = 보낸 요청: { $target }
http-redirect = { $status } → { $url }
http-redirect-cross-origin-body = 다른 호스트로 본문을 다시 보내는 리다이렉트라 중지했습니다
http-redirect-downgrade = https에서 http로 바뀌는 리다이렉트라 중지했습니다
http-resolve-failed = 요청 주소를 확인하지 못했습니다: { $message }. 보내면 { $machine }에서 전송됩니다.
http-short-secrets = 다음 비밀 값은 짧아서 응답에서 가려지지 않습니다: { $names }
http-skipped-links = 프로젝트 밖을 가리키는 링크라 읽지 않은 파일: { $names }
http-sends-from = { $machine }에서 보냄
http-environment = 환경
http-no-environment = (없음)
http-insecure = TLS 인증서 검증 건너뛰기
http-insecure-warning = 이 요청은 TLS 인증서를 검증하지 않고 보냈습니다
http-private-hint = 비밀 값이 있는 http-client.private.env.json은 커밋하지 마세요(.gitignore에 추가)
http-idle = 요청 옆의 ▶을 누르세요
http-sending = 보내는 중…
http-failed = 보내지 못했습니다: { $message }
http-elapsed = { $ms } ms
http-truncated = 응답이 커서 { $limit }까지만 받았습니다
http-binary = 바이너리 본문은 표시할 수 없습니다({ $size })
http-handlers-skipped = 응답 처리 스크립트(> …)는 실행하지 않습니다
http-body = 본문
http-headers = 헤더
# 응답 칸 위 경계(끌어서 높이를 바꾼다 — 접근성 이름).
http-panel-resize = 응답 높이

## 실행 기록 · 서버의 준비(22-run-history-plan)

run-ready-waiting = 준비 중
run-ready-timed-out = 준비 시간 초과
run-unexpected-exit = 예기치 않게 종료됨
# $name: 구성 이름
run-unexpected-title = 서버가 예기치 않게 종료되었습니다: { $name }
# $server: 기다리는 서버, $config: 그 뒤에 실행할 구성
run-waiting-for = { $server } 준비를 기다리는 중입니다. 준비되면 { $config } 구성을 실행합니다.
# $port: 포트 번호
run-waiting-port = 포트 { $port }
run-waiting-log = 로그 확인
run-history-all = 모든 구성
run-history-filter = 구성 필터
run-history-off = 실행 기록을 저장하지 않도록 설정되어 있습니다
run-history-open-settings = 설정 열기
run-history-yesterday = 어제
run-history-seconds = { $s }초
run-history-minutes = { $m }분 { $s }초
run-history-hours = { $h }시간 { $m }분
run-history-unknown = 결과를 알 수 없음
run-history-stopped = 중지됨
# $state: 로그가 없는 이유
run-history-no-log = { $state ->
    [off] 로그를 저장하지 않도록 설정되어 있습니다
    [notKept] 쿼리 결과가 있어 로그를 저장하지 않습니다
    [expired] 보관 기간이 지나 로그를 삭제했습니다
    [lost] Pitwall이 예기치 않게 종료되어 로그가 없습니다
    [running] 실행 중입니다. 실행 탭에서 로그를 확인하세요.
   *[failed] 로그를 저장하지 못했습니다
}
run-history-clear = 기록 삭제
run-history-clear-title = 이 프로젝트의 실행 기록을 삭제할까요?
run-history-clear-body = 끝난 실행의 기록과 저장된 로그가 사라지며 되돌릴 수 없습니다. 업데이트 전에 보관한 모든 프로젝트의 실행 기록 복사본도 함께 삭제됩니다.
run-history-clear-confirm = 삭제
run-editor-program = 프로그램
run-editor-args = 인수
run-editor-command = 명령
run-editor-configs = 실행할 구성
run-editor-connection = DB 연결
run-editor-file = 파일
run-editor-files = SQL 파일
run-editor-mode = 실행 순서
run-editor-mode-sequence = 차례로 실행
run-editor-mode-parallel = 동시에 실행
run-editor-module = 모듈
run-editor-package = 패키지
run-editor-services = 서비스
run-editor-tasks = 태스크
run-editor-transaction = 트랜잭션
run-editor-transaction-all = 모든 파일을 하나로
run-editor-transaction-per-file = 파일마다 하나씩
run-editor-transaction-none = 사용 안 함
run-editor-kind-hint = { $type ->
    [shell] 로그인 셸에서 명령 한 줄을 실행합니다. 파이프와 변수 확장을 사용할 수 있습니다.
    [command] 셸을 거치지 않고 프로그램을 실행합니다. 파이프나 변수 확장이 필요하면 shell을 선택하세요.
    [npm] package.json의 스크립트를 실행합니다. 패키지 매니저(npm, pnpm, yarn, bun)는 lockfile에 따라 정해집니다.
    [gradle] Gradle 태스크를 실행합니다. 프로젝트에 gradlew가 있으면 그것을 사용합니다.
    [maven] Maven goal을 실행합니다. 프로젝트에 mvnw가 있으면 그것을 사용합니다.
    [cargo] cargo 명령을 실행합니다.
    [go] go 명령을 실행합니다.
    [python] Python 모듈이나 스크립트 가운데 하나를 실행합니다.
    [docker-compose] docker compose up을 실행합니다. 중지하면 컨테이너도 중지됩니다.
    [mise-task] mise 태스크를 실행합니다.
    [sql] SQL 파일을 DB 연결에서 순서대로 실행합니다.
    [ssh] 등록한 원격 호스트에 명령을 한 번 보냅니다. 계속 실행되는 서버에는 사용할 수 없습니다.
    [compound] 다른 구성을 함께 실행합니다. sequence는 앞 구성이 성공해야 다음을 시작하고, parallel은 동시에 시작합니다.
   *[other] { "" }
}
run-editor-ready = 준비 조건
run-editor-ready-hint = 이 구성을 ‘먼저 실행’에 적은 구성은 서버가 준비된 뒤에 시작합니다.
run-editor-ready-none = 사용 안 함
run-editor-ready-port = 포트에 연결되면
run-editor-ready-log = 로그에 나오면
run-editor-ready-pattern = 로그 한 줄과 맞는 정규식
run-editor-ready-timeout = 최대 대기 시간
run-editor-ready-timeout-hint = 1s ~ 1h. 비워 두면 60s
run-confirm-may-download = 실행하면 필요한 패키지를 다운로드하고 설치할 수 있습니다.
run-settings-history = 실행 기록 저장
run-settings-history-hint = 누가, 언제 실행했는지와 결과를 90일 동안 보관합니다.
run-settings-logs = 끝난 실행의 로그 저장
run-settings-logs-hint = 비밀 값을 가려 7일 동안 보관합니다. 6자보다 짧거나 형태가 바뀐 비밀 값은 가려지지 않습니다.
run-editor-ready-port-number = 포트
run-history-clear-failed = 기록을 삭제하지 못했습니다
# $error: Host 가 준 이유
run-history-list-failed = 실행 기록을 불러오지 못했습니다. { $error }
run-history-log-failed = 로그를 불러오지 못했습니다. { $error }
run-history-more = 더 보기
run-history-config-gone = 이 구성이 더 이상 없어 다시 실행할 수 없습니다
run-editor-ready-port-invalid = 1~65535 사이의 숫자를 입력하세요.

## 실행 구성 `ssh`(docs/design/24-ssh-commands-plan.md)
run-editor-ssh-host = 원격 호스트
run-editor-ssh-host-hint = settings.toml에 등록한 호스트입니다. 주소는 이 파일에 저장하지 않습니다.
# $name: 호스트 이름
run-editor-ssh-production = { $name }(운영)
run-editor-ssh-script = 스크립트
run-editor-ssh-script-hint = 원격 호스트의 sh가 한 번 실행합니다. 인수는 "$1", "$2"로 사용하세요.
run-editor-ssh-args-hint = 한 줄에 하나씩. 공백과 따옴표도 그대로 전달합니다.
run-editor-ssh-timeout = 시간 제한
run-confirm-ssh-production = 운영 서버에 명령을 보냅니다. 내용과 주소를 확인하세요.
# $name: 호스트 이름
run-confirm-ssh-title = ‘{ $name }’에 명령을 보냅니다

## 머신별 값 비교(src/run/places.tsx)
run-places-open = 머신별 값 비교…
run-places-title = 머신별 값 비교
run-places-hint = 개인 파일(*.local.toml)에서 바꾼 값만 표시합니다. 비밀 값은 표시하지 않습니다.
run-places-setting = 설정
run-places-shared = 공유 값
run-places-same = 공유 값 사용
run-places-none = 없음
run-places-secret = 비밀 값
run-places-unknown-host = 등록되지 않은 호스트
run-places-close = 닫기
run-places-empty = 머신별로 바꾼 값이 없습니다
run-places-loading = 불러오는 중…
# $message: 오류 문장
run-places-failed = 불러오지 못했습니다: { $message }
