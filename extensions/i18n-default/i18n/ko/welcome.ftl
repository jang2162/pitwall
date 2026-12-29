### 웰컴 창(S1 · S2 · S3, docs/design/10-ui.md 「S1. 웰컴 / 프로젝트 런처」 ~ 「S3. 프로젝트 생성 · 자동 감지」). 키는 apps/desktop/src/welcome/strings.ts 가 화면에 잇는다.

welcome-nav-label = 새 탭
welcome-nav-projects = 프로젝트
welcome-nav-remote-hosts = 원격 호스트

welcome-list-label = 프로젝트 목록
welcome-list-search = 프로젝트 검색
welcome-list-empty = 프로젝트가 없습니다
welcome-list-no-match = 검색 결과가 없습니다
welcome-list-favorite = 즐겨찾기
# 행의 현재 브랜치(스크린 리더 이름 · 툴팁). git 을 실행하지 않고 HEAD 를 읽는다(git.projectBranches)
welcome-list-branch = 브랜치 { $name }

welcome-button-new-project = 새 프로젝트…
welcome-button-open-folder = 폴더 열기…

welcome-menu-open = 열기
# $platform: mac | win | linux
welcome-menu-reveal =
    { $platform ->
        [mac] Finder에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
welcome-menu-remove = 목록에서 제거

welcome-action-new-project = 새 프로젝트
welcome-action-open-folder = 폴더 열기
welcome-action-open = 선택한 프로젝트 열기
# $platform: mac | win | linux
welcome-action-reveal =
    { $platform ->
        [mac] 선택한 프로젝트를 Finder에서 보기
        [win] 선택한 프로젝트를 탐색기에서 보기
       *[other] 선택한 프로젝트를 파일 관리자에서 보기
    }
welcome-action-remove = 선택한 프로젝트를 목록에서 제거
welcome-action-create = 프로젝트 만들기

welcome-drop = 폴더를 놓으면 새 프로젝트를 만듭니다

# $reason: 레지스트리 파일을 새로 만든 이유, $backup: 옛 파일 경로
welcome-storage-recovered = 프로젝트 목록 파일이 손상되어 새로 만들었습니다({ $reason }). 이전 파일: { $backup }
welcome-storage-read-only = 프로젝트 목록이 읽기 전용이라 변경할 수 없습니다({ $reason })
welcome-storage-memory = 프로젝트 목록 파일을 열지 못해 목록이 비어 보이며 변경할 수 없습니다({ $reason })

welcome-find-label = 프로젝트 선택
# $path: 열려는 파일 · 폴더
welcome-find-title = { $path }에 사용할 프로젝트
welcome-find-search = 폴더 경로
welcome-find-empty = 검색 결과가 없습니다
welcome-find-loading = 프로젝트 후보를 찾는 중…
welcome-find-recommended = 추천
welcome-find-worktree-main = 워크트리의 메인 저장소
welcome-find-pick-folder = 폴더 직접 선택…
welcome-find-file-only = 프로젝트 없이 파일만 열기

# $name: 만들 프로젝트 이름
welcome-create-title = 새 프로젝트
welcome-create-name = 이름
welcome-create-root = 폴더
welcome-create-change-root = 변경
welcome-create-choose-root = 선택…
welcome-create-root-none = 선택 안 함
welcome-create-config-mode = 설정 저장 위치
welcome-create-repository = 저장소의 .pitwall/(커밋됨)
welcome-create-personal = 개인 전용(저장소 밖)
welcome-create-cancel = 취소
welcome-create-submit = 만들기

# $path: 열려던 파일
welcome-notice-file-not-in-project = 새 프로젝트에 포함되지 않은 파일이라 열지 않았습니다: { $path }

# $what: 아래 welcome-error-* 중 하나, $message: 오류 문장
welcome-error-action = { $what } 실패: { $message }
welcome-error-open = 프로젝트 열기
welcome-error-remove = 목록에서 제거
welcome-error-pick-folder = 폴더 선택
# $platform: mac | win | linux
welcome-error-reveal =
    { $platform ->
        [mac] Finder에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
welcome-error-create = 프로젝트 만들기
welcome-error-find-project = 프로젝트 선택 요청 읽기
welcome-error-open-file = 파일 열기
welcome-error-candidates = 프로젝트 후보 검색

# 원격 호스트 탭(S8 — 18-m7-plan M7-08). 목록은 설정의 [[remote_hosts]] 와 ~/.ssh/config 의 Host 이름이다.
welcome-remote-label = 원격 호스트 목록
welcome-remote-empty = 원격 호스트가 없습니다
welcome-remote-add-hint = 호스트를 추가하려면 ~/.ssh/config나 settings.toml의 [[remote_hosts]]에 등록하세요.
welcome-remote-source-settings = 설정
welcome-remote-source-ssh-config = ssh config
welcome-remote-connect = 연결
welcome-remote-disconnect = 연결 해제
welcome-remote-retry = 다시 시도
welcome-remote-show-log = 연결 로그
welcome-remote-hide-log = 로그 닫기
welcome-remote-trust = 이 머신을 새로 신뢰
welcome-remote-stages = 연결 단계
welcome-remote-stage-direct = 직접 연결
welcome-remote-stage-ssh = SSH
welcome-remote-stage-install = 설치
welcome-remote-stage-daemon = 데몬
welcome-remote-stage-handshake = 핸드셰이크
welcome-remote-stage-skipped = 이번 연결에서는 시도하지 않음
welcome-remote-stage-fell-back = 직접 연결에 실패해 SSH로 연결함
welcome-remote-status-idle = 연결 안 됨
welcome-remote-status-by-user = 연결 해제됨
# $stage: 지금 단계 이름
welcome-remote-status-connecting = 연결 중: { $stage }
welcome-remote-status-connected = 연결됨
welcome-remote-status-resuming = 연결이 끊겨 다시 연결하는 중
# $seconds: 다음 시도까지 초, $attempt: 몇 번째 시도
welcome-remote-status-reconnecting = { $seconds }초 뒤 다시 연결({ $attempt }번째)
# $expected: 기억한 머신 id, $found: 지금 답한 머신 id
welcome-remote-status-machine-changed = 이전과 다른 머신이 응답했습니다. 이전 { $expected }, 현재 { $found }. 머신을 교체한 것이 맞을 때만 신뢰하세요.
# $stage: 실패한 단계 이름
welcome-remote-failed = { $stage } 단계에서 실패
# 실패로 멈춘 뒤 — 저절로 다시 붙지 않는다(V1 실기 1회차 F-3 · O-3)
welcome-remote-stopped = 자동으로 다시 연결하지 않습니다. ‘다시 시도’를 누르세요.
# 실패 글이 이미 [다시 시도] 를 말하는 갈래(인증 · 로컬 네트워크)에 붙이는 짧은 꼴(후속 A 리뷰 P-4)
welcome-remote-stopped-short = 자동으로 다시 연결하지 않습니다.
welcome-remote-failure-host-key-changed = 호스트 키가 변경되어 ssh가 연결을 거절했습니다. 서버가 맞는지 확인한 뒤 known_hosts를 직접 수정하세요.
welcome-remote-failure-host-key-not-accepted = 호스트 키를 승인하지 않아 연결하지 않았습니다.
welcome-remote-failure-ssh = ssh로 연결하지 못했습니다.
welcome-remote-failure-local-network-blocked = macOS가 Pitwall의 로컬 네트워크 접근을 차단했을 수 있습니다. 시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 Pitwall을 켜고 다시 시도하세요. 앱을 업데이트하면 다시 꺼질 수 있습니다. 잠자기에서 막 깨어난 경우에는 잠시 뒤 다시 시도하세요.
# 다시 붙는 중(백오프)의 같은 실패 — 그동안 [다시 시도] 단추가 없고, 허용을 켜면 다음 시도에서 저절로 붙는다(후속 A 리뷰 R-1)
welcome-remote-failure-local-network-blocked-retrying = macOS가 Pitwall의 로컬 네트워크 접근을 차단했을 수 있습니다. 시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 Pitwall을 켜면 자동으로 다시 연결합니다. 잠자기에서 막 깨어난 경우에는 잠시 기다리세요.
welcome-remote-failure-auth = ssh로 로그인하지 못했습니다. 암호나 키를 확인하고 ‘다시 시도’를 누르세요.
welcome-remote-failure-unsupported = 지원하지 않는 원격 플랫폼입니다. 설치한 파일은 없습니다.
welcome-remote-failure-install = Relay를 설치하거나 페어링하지 못했습니다.
welcome-remote-failure-version-mismatch = Relay의 버전이 이 앱과 다릅니다.
welcome-remote-failure-rejected = Relay가 이 기기의 연결을 거절했습니다.
welcome-remote-failure-link = 연결이 끊겼습니다.
welcome-remote-failure-already-connected = 이 머신은 다른 호스트 이름으로 이미 연결되어 있습니다.
welcome-remote-failure-unavailable = 원격 호스트를 사용할 수 없습니다.
# $when: 마지막 링크 상태의 시각
welcome-remote-last-connected = 마지막 상태: 연결됨 ({ $when })
welcome-remote-last-disconnected = 마지막 상태: 끊김 ({ $when })
welcome-remote-last-failed = 마지막 상태: 실패 ({ $when })
welcome-remote-master = SSH 마스터 연결 있음
# $name: 호스트 이름
welcome-remote-log-title = { $name } 연결 로그
welcome-remote-log-empty = 연결 기록이 없습니다
# 끊기 단추 아래 — 다시 붙는 중일 때(M7-09 리뷰 권고 7)
welcome-remote-disconnect-holds = 연결을 해제해도 원격의 실행과 터미널은 2분 동안 유지됩니다.
# [끊기] 전에 묻기 — 다른 프로젝트 탭이나 에이전트 세션이 그 링크를 쓸 때만(후속 A). $count: 수
welcome-remote-disconnect-ask-windows = 다른 프로젝트 탭 { $count }개
welcome-remote-disconnect-ask-agents = 에이전트 { $count }개
# $users: 위 둘을 「 · 」 로 이은 것
welcome-remote-disconnect-ask = { $users }에서 이 연결을 사용 중입니다. 해제하면 모두 연결이 끊깁니다. 원격의 실행과 터미널은 유지됩니다.
welcome-remote-disconnect-ask-unknown = 다른 프로젝트 탭이나 에이전트가 이 연결을 사용 중일 수 있습니다. 해제하면 모두 연결이 끊깁니다. 원격의 실행과 터미널은 유지됩니다.
welcome-remote-disconnect-ask-title = 연결 해제 확인
welcome-remote-disconnect-cancel = 취소
welcome-remote-old-title = 이전 버전 Relay
# $version: 옛 판, $runs: 남은 실행 수, $terminals: 남은 터미널 수
welcome-remote-old-left = 이전 버전 Relay { $version }에 실행 { $runs }개와 터미널 { $terminals }개가 남아 있습니다.
# $links: 그 옛 판에 붙은 다른 Desktop 연결 수
welcome-remote-old-links = 다른 Desktop { $links }대도 이 Relay에 연결되어 있습니다. 종료하면 함께 끊깁니다.
welcome-remote-old-stop = 이전 버전 종료
# $links: 함께 끊기는 연결 수
welcome-remote-old-stop-links = 이전 버전 종료(연결 { $links }개도 끊김)
# $version: 답하지 않는 옛 판
welcome-remote-old-silent = 이전 버전 Relay { $version }: 응답이 없어 종료할 수 없습니다.
welcome-remote-old-stopped = 이전 버전 Relay를 종료했습니다.
welcome-remote-old-stopping = 이전 버전 Relay를 종료하는 중입니다.
welcome-remote-old-changed = 남아 있는 실행이나 터미널의 수가 변경되어 종료하지 않았습니다. 확인하고 다시 시도하세요.
welcome-remote-old-gone = 이미 종료된 Relay입니다.
welcome-remote-old-no-answer = 이전 버전 Relay가 응답하지 않아 종료하지 못했습니다.
welcome-remote-command = 원격에서 pitwall 명령 사용(~/.local/bin/pitwall)
welcome-remote-command-other = ~/.local/bin/pitwall에 다른 파일이 있어 설치할 수 없습니다.

## 기기 칸(18-m7-plan M7-23 ③) — 그 Relay 의 페어링 표
welcome-remote-devices-show = 기기
welcome-remote-devices-hide = 기기 닫기
welcome-remote-devices-title = 페어링된 기기
welcome-remote-devices-unreadable = 기기 목록을 불러오지 못했습니다.
welcome-remote-devices-unnamed = (이름 없음)
welcome-remote-devices-you = 이 기기
welcome-remote-devices-role-owner = owner(모든 권한)
welcome-remote-devices-role-mobile = mobile(조회와 허용된 조작)
welcome-remote-devices-role-readonly = readonly(조회만)
# $when: 페어링한 시각
welcome-remote-devices-paired-at = 페어링 { $when }
# $when: 마지막으로 붙은 시각
welcome-remote-devices-last-seen = 마지막 사용 { $when }
welcome-remote-devices-unknown = 알 수 없음
welcome-remote-devices-never = 없음
welcome-remote-devices-unpair = 해제
welcome-remote-devices-unpair-confirm = 해제
welcome-remote-devices-cancel = 취소
welcome-remote-devices-confirm-title = 기기 해제 확인
# $name: 해제할 기기의 이름
welcome-remote-devices-confirm = ‘{ $name }’ 기기의 연결과 터미널이 바로 끊기고, 다시 페어링하기 전에는 연결할 수 없습니다.
welcome-remote-devices-confirm-self = 이 연결이 바로 끊깁니다. 다시 연결하려면 SSH로 페어링해야 합니다.
welcome-remote-devices-confirm-last-owner = 이 기기는 Relay의 마지막 owner입니다. 해제하면 관리할 기기가 없어지며, SSH로 다시 페어링해야만 연결할 수 있습니다.
welcome-remote-devices-code-role = 새 기기의 역할
welcome-remote-devices-show-code = 코드 만들기
# $until: 코드가 끝나는 시각
welcome-remote-devices-code-hint = 새 기기에 이 코드를 입력하세요. { $until }까지 한 번만 사용할 수 있고, 세 번 틀리거나 새 코드를 만들면 만료됩니다.

## 직접 연결(18-m7-plan M7-24) — QUIC + Noise · 코드 페어링 · 검색 · 상주
welcome-remote-via-direct = 직접 연결(QUIC)
welcome-remote-via-ssh = SSH
# $count: 이 호스트의 링크를 쥔 에이전트 세션 수(그 머신을 겨눈 MCP 호출)
welcome-remote-agents = 에이전트 세션 { $count }개 사용 중
welcome-remote-agents-hint = 창을 모두 닫아도 에이전트 세션이 끝날 때까지 연결이 유지됩니다.
welcome-remote-resident = 로그인할 때 Relay 자동 실행
welcome-remote-resident-hint = Linux에서 로그아웃한 뒤에도 유지하려면 `loginctl enable-linger`를 실행하세요.
welcome-remote-devices-wide = 이 Relay는 공인 주소를 포함한 모든 네트워크에서 직접 연결을 받습니다. relay.toml의 [listen] interfaces가 "all"입니다.
# $addresses: 듣는 주소들
welcome-remote-devices-listening = 직접 연결 주소: { $addresses }
welcome-remote-devices-not-listening = SSH로만 연결할 수 있습니다.
welcome-remote-direct-open = 코드로 연결…
welcome-remote-direct-title = 코드로 연결
welcome-remote-direct-hint = 원격 머신에서 `pitwall-relay pair`를 실행하거나, 이미 연결된 기기의 ‘기기’에서 코드를 만드세요.
welcome-remote-direct-search = 주변 검색
welcome-remote-direct-searching = 검색 중…
welcome-remote-direct-source-tailscale = Tailscale
welcome-remote-direct-source-lan = LAN
welcome-remote-direct-listening = 응답함(신원은 페어링할 때 확인)
welcome-remote-direct-not-listening = 응답 없음
welcome-remote-direct-nothing = 검색 결과가 없습니다. 주소를 직접 입력하세요.
welcome-remote-direct-address = 주소
welcome-remote-direct-port = 포트
welcome-remote-direct-code = 코드(6자리)
welcome-remote-direct-nickname = 호스트 이름
welcome-remote-direct-pair = 페어링
welcome-remote-direct-cancel = 닫기
# $name: 더한 호스트 이름
welcome-remote-direct-paired = ‘{ $name }’ 호스트를 추가했습니다.

# 현황(docs/design/23-overview-plan.md)
overview-title = 현황
overview-waiting = 승인을 기다리는 요청
overview-running = 실행 중
overview-history = 요청 이력
overview-view = 내용 보기
overview-go-to = 프로젝트로 이동
overview-answered = 다른 창에서 이미 답한 요청입니다
overview-ended = 대기 시간이 지났거나 에이전트가 취소한 요청입니다
overview-answer-failed = 응답을 보내지 못했습니다. 다시 시도하세요.
# 요청 줄 버튼의 접근성 이름. $action: 버튼의 글, $project: 프로젝트, $tool: 툴
overview-on-request = { $action }: { $project }, { $tool }
# 다른 메뉴를 보는 동안 ‘현황’ 메뉴에 붙는 수의 접근성 이름
overview-nav-waiting = 승인 대기 { $count }
overview-by-agent = 에이전트가 실행
overview-no-project = 프로젝트 없음
overview-just-now = 방금
overview-root-missing = 폴더를 찾을 수 없습니다
overview-git-failed = Git 상태를 불러오지 못했습니다
overview-retry = 다시 시도
overview-history-filter = 상태 필터
overview-history-all = 모든 상태
overview-history-more = 더 보기
overview-history-failed = 요청 이력을 불러오지 못했습니다
overview-history-no-match = 해당하는 요청이 없습니다
overview-history-empty = 요청 이력이 없습니다
overview-allowed-once = 이번만 허용
overview-allowed-session = 세션 동안 허용
overview-allowed-failed = 허용했으나 실패
overview-changes = 변경된 파일 { $count }개
overview-ahead = 푸시하지 않은 커밋 { $count }개
overview-runs = 실행 중 { $count }개
overview-agents = 연결된 에이전트 { $count }개
overview-state-allowed = 허용
overview-state-auto = 자동 승인
overview-state-denied = 거부
overview-state-timed-out = 시간 초과
overview-state-cancelled = 에이전트가 취소
overview-state-app-closed = 앱 종료
overview-state-no-window = 표시할 창 없음
overview-state-backlog = 대기 한도 초과
overview-state-changed = 대상이 바뀌어 실행 안 함

## 원격 호스트의 명령 권한(docs/design/24-ssh-commands-plan.md, src/welcome/remote-access.tsx)
remote-access-open = 명령 권한…
# $name: 호스트 이름
remote-access-title = 명령 권한: { $name }
remote-access-production = 운영 서버
remote-access-production-hint = 에이전트의 명령을 모두 막습니다. 내가 보내는 명령도 매번 확인합니다.
remote-access-agent = 에이전트의 명령 허용
remote-access-agent-hint = 에이전트에게 호스트의 이름을 알리고 명령을 받습니다. 주소와 사용자는 알리지 않습니다.
remote-access-connect = 연결 시간 제한
remote-access-connect-hint = 예: 30s, 5m. 비우면 60초입니다. 휴대폰이나 브라우저에서 로그인을 승인하는 호스트는 길게 정하세요. Pitwall 창에서 비밀번호를 입력하는 시간은 세지 않습니다.
remote-access-connect-invalid = 30s, 5m, 1h처럼 입력하세요. 5초부터 1시간까지 정할 수 있습니다.
remote-access-approval = 승인 방식
remote-access-ask = 명령마다 승인
remote-access-ask-hint = 명령을 보낼 때마다 내용을 보고 승인합니다.
remote-access-saved = 확인한 구성은 승인 없이
remote-access-saved-hint = 직접 확인한 실행 구성은 바로 실행합니다. 내용이나 주소가 바뀌면 다시 승인을 요청합니다.
remote-access-session = 세션 동안 허용
remote-access-session-hint = 처음에 승인을 요청합니다. ‘이 세션 동안 허용’을 누르면 그 에이전트의 연결이 끝날 때까지 요청하지 않습니다.
remote-access-never = 승인 없이 모두 실행
remote-access-never-hint = 모든 명령을 바로 실행하고 요청 이력에 남깁니다.
remote-access-never-warning = 로그나 쿼리 결과에 섞인 글에 속은 에이전트가 이 호스트에서 어떤 명령이든 실행할 수 있습니다. 파일 삭제나 데이터 변경도 막지 못합니다.
remote-access-save = 저장
remote-access-cancel = 취소
remote-access-mark-production = 운영
# $approval: 승인 방식(remote-access-ask 등)
remote-access-mark-agent = 에이전트: { $approval }
# $message: 오류 문장
remote-access-save-failed = 저장하지 못했습니다: { $message }

## 현황의 원격 호스트와 다른 머신(src/welcome/overview.tsx)
overview-open-hosts = 에이전트가 승인 없이 명령을 보낼 수 있는 호스트
# $when: 끊긴 때(「3분 전」 · 「방금」)
overview-stale = 연결 끊김, { $when } 기준
