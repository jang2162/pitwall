### 웰컴 창(S1 · S2 · S3, docs/design/10-ui.md 「S1. 웰컴 / 프로젝트 런처」 ~ 「S3. 프로젝트 생성 · 자동 감지」). 키는 apps/desktop/src/welcome/strings.ts 가 화면에 잇는다.

welcome-nav-label = 새 탭
welcome-nav-projects = 프로젝트
welcome-nav-remote-hosts = 원격 호스트
welcome-nav-extensions = 확장
# 아직 없는 탭에 붙는 설명.
welcome-nav-not-yet = 아직 없다

welcome-list-label = 프로젝트 목록
welcome-list-search = 프로젝트 검색
welcome-list-empty = 등록된 프로젝트가 없다. 새 프로젝트를 만들거나 폴더를 연다.
welcome-list-no-match = 맞는 프로젝트가 없다
welcome-list-favorite = 즐겨찾기
# 행의 현재 브랜치(스크린 리더 이름 · 툴팁). git 을 실행하지 않고 HEAD 를 읽는다(git.projectBranches)
welcome-list-branch = 브랜치 { $name }

welcome-button-new-project = 새 프로젝트…
welcome-button-open-folder = 폴더 열기…

welcome-menu-open = 열기
# $platform: mac | win | linux
welcome-menu-reveal =
    { $platform ->
        [mac] Finder 에서 보기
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
        [mac] 선택한 프로젝트를 Finder 에서 보기
        [win] 선택한 프로젝트를 탐색기에서 보기
       *[other] 선택한 프로젝트를 파일 관리자에서 보기
    }
welcome-action-remove = 선택한 프로젝트를 목록에서 제거
welcome-action-create = 프로젝트 만들기

welcome-drop = 폴더를 놓으면 새 프로젝트를 만든다

# $reason: 레지스트리 파일을 새로 만든 이유, $backup: 옛 파일 경로
welcome-storage-recovered = 프로젝트 목록 파일이 손상돼 새로 만들었다({ $reason }). 옛 파일: { $backup }
welcome-storage-read-only = 프로젝트 목록을 읽기만 한다 — 바꿀 수 없다({ $reason })
welcome-storage-memory = 프로젝트 목록 파일을 열지 못했다 — 목록이 비어 보이고 바꿀 수 없다({ $reason })

welcome-find-label = 프로젝트 찾기
# $path: 열려는 파일 · 폴더
welcome-find-title = { $path } 를 열 프로젝트
welcome-find-search = 폴더 경로
welcome-find-empty = 맞는 후보가 없다
welcome-find-loading = 후보를 찾는 중…
welcome-find-recommended = 추천
welcome-find-worktree-main = 워크트리의 메인 저장소
welcome-find-pick-folder = 폴더 직접 선택…
welcome-find-file-only = 프로젝트 없이 파일만 열기

# $name: 만들 프로젝트 이름
welcome-create-title = 새 프로젝트: { $name }
welcome-create-name = 이름
welcome-create-root = 루트
welcome-create-change-root = 변경
welcome-create-choose-root = 선택…
welcome-create-root-none = 고르지 않음
welcome-create-config-mode = 설정 저장
welcome-create-repository = .pitwall/ 에 저장(커밋)
welcome-create-personal = 개인 전용
welcome-create-detected = 감지됨
welcome-create-detected-empty = 감지된 항목이 없다
welcome-create-cancel = 취소
welcome-create-submit = 만들기

# $path: 열려던 파일
welcome-notice-file-not-in-project = 만든 프로젝트가 { $path } 를 담지 않아 프로젝트 탭만 열었다

# $what: 아래 welcome-error-* 중 하나, $message: 오류 문장
welcome-error-action = { $what } 실패: { $message }
welcome-error-open = 프로젝트 열기
welcome-error-remove = 목록에서 제거
welcome-error-pick-folder = 폴더 선택
# $platform: mac | win | linux
welcome-error-reveal =
    { $platform ->
        [mac] Finder 에서 보기
        [win] 탐색기에서 보기
       *[other] 파일 관리자에서 보기
    }
welcome-error-create = 프로젝트 만들기
welcome-error-find-project = 프로젝트 찾기 요청 읽기
welcome-error-open-file = 파일 열기
welcome-error-candidates = 루트 후보 찾기

# 원격 호스트 탭(S8 — 18-m7-plan M7-08). 목록은 설정의 [[remote_hosts]] 와 ~/.ssh/config 의 Host 이름이다.
welcome-remote-label = 원격 호스트 목록
welcome-remote-empty = 원격 호스트가 없다. ~/.ssh/config 에 Host 를 적거나 설정(settings.toml)에 [[remote_hosts]] 를 더한다.
welcome-remote-add-hint = 원격 호스트는 ~/.ssh/config 의 Host 와 설정의 [[remote_hosts]] 에서 온다 — 고른 뒤 [연결].
welcome-remote-source-settings = 설정
welcome-remote-source-ssh-config = ssh config
welcome-remote-connect = 연결
welcome-remote-disconnect = 끊기
welcome-remote-retry = 다시 시도
welcome-remote-show-log = 연결 로그
welcome-remote-hide-log = 로그 닫기
welcome-remote-trust = 이 머신을 새로 믿기
welcome-remote-stages = 연결 단계
welcome-remote-stage-direct = 직접 연결
welcome-remote-stage-ssh = SSH
welcome-remote-stage-install = 설치
welcome-remote-stage-daemon = 데몬
welcome-remote-stage-handshake = 핸드셰이크
welcome-remote-stage-skipped = 이번 연결에서 해 보지 않았다
welcome-remote-stage-fell-back = 해 보았으나 서지 않아 SSH 로 넘어갔다
welcome-remote-status-idle = 끊김
welcome-remote-status-by-user = 끊음
# $stage: 지금 단계 이름
welcome-remote-status-connecting = 붙는 중 — { $stage }
welcome-remote-status-connected = 연결됨
welcome-remote-status-resuming = 잠깐 끊김 — 이어 붙는 중
# $seconds: 다음 시도까지 초, $attempt: 몇 번째 시도
welcome-remote-status-reconnecting = 다시 붙는 중 — { $seconds }초 뒤 ({ $attempt }번째)
# $expected: 기억한 머신 id, $found: 지금 답한 머신 id
welcome-remote-status-machine-changed = 다른 머신이 답했다 — 기억한 { $expected }, 지금 { $found }. SSH 호스트 키가 바뀐 것과 같다 — 그 머신이 맞을 때만 새로 믿는다.
# $stage: 실패한 단계 이름
welcome-remote-failed = { $stage } 단계에서 실패
# 실패로 멈춘 뒤 — 저절로 다시 붙지 않는다(V1 실기 1회차 F-3 · O-3)
welcome-remote-stopped = 저절로 다시 붙지 않는다 — [다시 시도] 로 다시 한다.
# 실패 글이 이미 [다시 시도] 를 말하는 갈래(인증 · 로컬 네트워크)에 붙이는 짧은 꼴(후속 A 리뷰 P-4)
welcome-remote-stopped-short = 저절로 다시 붙지 않는다.
welcome-remote-failure-host-key-changed = 호스트 키가 바뀌었다 — ssh 가 거절했다. known_hosts 는 직접 고친다.
welcome-remote-failure-host-key-not-accepted = 호스트 키를 받지 않았다.
welcome-remote-failure-ssh = ssh 가 붙지 못했다(연결 · 인증).
welcome-remote-failure-local-network-blocked = macOS 가 Pitwall 의 로컬 네트워크 접근을 막았을 수 있다(잠에서 깬 직후 망이 아직 서지 않았을 때도 같은 오류다). 막혔으면 시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 Pitwall 을 켜고 [다시 시도] 한다. 앱을 새 판으로 올리면 다시 꺼질 수 있다.
# 다시 붙는 중(백오프)의 같은 실패 — 그동안 [다시 시도] 단추가 없고, 허용을 켜면 다음 시도에서 저절로 붙는다(후속 A 리뷰 R-1)
welcome-remote-failure-local-network-blocked-retrying = macOS 가 Pitwall 의 로컬 네트워크 접근을 막았을 수 있다(잠에서 깬 직후 망이 아직 서지 않았을 때도 같은 오류다). 막혔으면 시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 Pitwall 을 켠다 — 켜면 다음 시도에서 저절로 붙는다.
welcome-remote-failure-auth = ssh 가 로그인하지 못했다(암호 취소 · 틀린 답 · 받는 키 없음) — [다시 시도] 로 다시 묻는다.
welcome-remote-failure-unsupported = 지원하지 않는 원격 플랫폼이다 — 아무것도 올리지 않았다.
welcome-remote-failure-install = Relay 설치 · 페어링이 실패했다.
welcome-remote-failure-version-mismatch = Relay 의 판이 이 앱과 다르다.
welcome-remote-failure-rejected = Relay 가 이 기기를 받지 않았다.
welcome-remote-failure-link = 링크가 서지 않았거나 끊겼다.
welcome-remote-failure-already-connected = 이 머신은 다른 호스트 이름으로 이미 붙어 있다.
welcome-remote-failure-unavailable = 원격 호스트를 쓸 수 없다.
# $when: 마지막 링크 상태의 시각
welcome-remote-last-connected = 마지막: 연결됨 ({ $when })
welcome-remote-last-disconnected = 마지막: 끊김 ({ $when })
welcome-remote-last-failed = 마지막: 실패 ({ $when })
welcome-remote-master = SSH 마스터 연결 있음
# $name: 호스트 이름
welcome-remote-log-title = { $name } 연결 로그
welcome-remote-log-empty = 아직 기록이 없다
# 끊기 단추 아래 — 다시 붙는 중일 때(M7-09 리뷰 권고 7)
welcome-remote-disconnect-holds = 끊어도 Relay 가 이어 붙기 시한(2분) 동안 그 머신의 실행 · 터미널을 쥐고 있다.
# [끊기] 전에 묻기 — 다른 프로젝트 탭이나 에이전트 세션이 그 링크를 쓸 때만(후속 A). $count: 수
welcome-remote-disconnect-ask-windows = 다른 프로젝트 탭 { $count }개
welcome-remote-disconnect-ask-agents = 에이전트 { $count }개
# $users: 위 둘을 「 · 」 로 이은 것
welcome-remote-disconnect-ask = { $users }가 이 연결을 쓴다 — 끊으면 그 링크도 모두 끊긴다(실행 · 터미널은 남는다).
welcome-remote-disconnect-ask-unknown = 다른 프로젝트 탭이나 에이전트가 이 연결을 쓰고 있을 수 있다(쓰는 수를 읽지 못했다) — 끊으면 그 링크도 모두 끊긴다(실행 · 터미널은 남는다).
welcome-remote-disconnect-ask-title = 연결 끊기 확인
welcome-remote-disconnect-cancel = 취소
welcome-remote-old-title = 옛 판 Relay
# $version: 옛 판, $runs: 남은 실행 수, $terminals: 남은 터미널 수
welcome-remote-old-left = 옛 판 Relay { $version } 에 실행 { $runs }개 · 터미널 { $terminals }개가 남았다.
# $links: 그 옛 판에 붙은 다른 Desktop 연결 수
welcome-remote-old-links = 다른 Desktop 연결 { $links }개가 이 옛 판에 붙어 있다 — 끝내면 그 연결도 끊긴다.
welcome-remote-old-stop = 옛 판 끝내기
# $links: 함께 끊기는 연결 수
welcome-remote-old-stop-links = 옛 판 끝내기 (연결 { $links }개도 끊김)
# $version: 답하지 않는 옛 판
welcome-remote-old-silent = 옛 판 Relay { $version } 이 답하지 않는다 — 끝내지 않는다.
welcome-remote-old-stopped = 옛 판 Relay 를 끝냈다.
welcome-remote-old-stopping = 끝내라고 보냈다 — 아직 실행을 끝내는 중이다.
welcome-remote-old-changed = 본 뒤에 바뀌어 끝내지 않았다 — 지금 수를 보고 다시 고른다.
welcome-remote-old-gone = 그 옛 판 Relay 는 이미 끝났다.
welcome-remote-old-no-answer = 그 옛 판 Relay 가 답하지 않아 끝내지 않았다.
welcome-remote-command = 원격에서 pitwall 명령 쓰기 (~/.local/bin/pitwall)
welcome-remote-command-other = ~/.local/bin/pitwall 에 다른 파일이 있어 두지 않는다.

## 기기 칸(18-m7-plan M7-23 ③) — 그 Relay 의 페어링 표
welcome-remote-devices-show = 기기
welcome-remote-devices-hide = 기기 닫기
welcome-remote-devices-title = 이 Relay 에 페어링된 기기
welcome-remote-devices-unreadable = 기기 목록을 읽지 못했다.
welcome-remote-devices-unnamed = (이름 없음)
welcome-remote-devices-you = 이 Desktop
welcome-remote-devices-role-owner = owner — 전체
welcome-remote-devices-role-mobile = mobile — 조회 + 허용된 조작
welcome-remote-devices-role-readonly = readonly — 조회만
# $when: 페어링한 시각
welcome-remote-devices-paired-at = 페어링 { $when }
# $when: 마지막으로 붙은 시각
welcome-remote-devices-last-seen = 마지막 접속 { $when }
welcome-remote-devices-unknown = 모름
welcome-remote-devices-never = 없음
welcome-remote-devices-unpair = 해제
welcome-remote-devices-unpair-confirm = 해제한다
welcome-remote-devices-cancel = 취소
welcome-remote-devices-confirm-title = 기기 해제 확인
# $name: 해제할 기기의 이름
welcome-remote-devices-confirm = { $name } 을 해제하면 그 기기의 연결 · 터미널이 곧바로 끊기고 다시 붙지 못한다.
welcome-remote-devices-confirm-self = 이 Desktop 을 해제하면 이 연결도 곧바로 끊긴다. 다시 붙으려면 SSH 로 다시 페어링한다.
welcome-remote-devices-confirm-last-owner = 이 Desktop 은 이 Relay 의 마지막 owner 기기다 — 해제하면 이 Relay 를 관리할 기기가 없고, 다시 닿는 길은 SSH 로 다시 페어링하는 것뿐이다.
welcome-remote-devices-code-role = 새 기기의 role
welcome-remote-devices-show-code = 코드 띄우기
# $until: 코드가 끝나는 시각
welcome-remote-devices-code-hint = 새 기기에서 이 코드를 입력한다 — { $until } 까지, 세 번 틀리면 끝, 한 번 쓰면 끝. 새 코드를 띄우면 이 코드는 끝난다.

## 직접 연결(18-m7-plan M7-24) — QUIC + Noise · 코드 페어링 · 검색 · 상주
welcome-remote-via-direct = 직접 연결(QUIC)
welcome-remote-via-ssh = SSH
# $count: 이 호스트의 링크를 쥔 에이전트 세션 수(그 머신을 겨눈 MCP 호출)
welcome-remote-agents = 에이전트 세션 { $count }개가 쓰는 중
welcome-remote-agents-hint = 에이전트 세션이 이 링크를 쥐고 있다. 창을 모두 닫아도 그 세션이 끝날 때까지 링크가 남는다.
welcome-remote-resident = 이 머신에 상주시키기 (로그인할 때 Relay 를 띄운다 — 끄면 SSH 로 띄울 때만 산다)
welcome-remote-resident-hint = 로그인할 때 Relay 를 띄운다. Pitwall 을 새 판으로 올려도 그대로 새 판이 이어 띄운다. Linux 에서 로그아웃 뒤에도 살리려면 `loginctl enable-linger` 가 따로 든다.
welcome-remote-devices-wide = 이 Relay 는 모든 인터페이스(공인 주소 포함)에서 직접 연결을 받는다 — relay.toml 의 [listen] interfaces 에 "all" 이 있다.
# $addresses: 듣는 주소들
welcome-remote-devices-listening = 직접 연결을 받는 주소: { $addresses }
welcome-remote-devices-not-listening = 직접 연결을 받지 않는다(SSH 만).
welcome-remote-direct-open = 코드로 Relay 붙이기…
welcome-remote-direct-title = 코드로 Relay 붙이기
welcome-remote-direct-hint = 원격 머신에서 `pitwall-relay pair` 로 띄운 6자리 코드(또는 붙은 Desktop 의 기기 칸에서 띄운 코드)를 입력한다. 주소는 검색 결과에서 고르거나 친다.
welcome-remote-direct-search = 검색
welcome-remote-direct-searching = 찾는 중…
welcome-remote-direct-source-tailscale = Tailscale
welcome-remote-direct-source-lan = LAN
welcome-remote-direct-listening = 응답함(누구인지는 페어링이 확인한다)
welcome-remote-direct-not-listening = 응답 없음
welcome-remote-direct-nothing = 찾은 것이 없다 — 주소를 친다.
welcome-remote-direct-address = 주소
welcome-remote-direct-port = 포트
welcome-remote-direct-code = 코드(6자리)
welcome-remote-direct-nickname = 이 호스트의 이름
welcome-remote-direct-pair = 페어링
welcome-remote-direct-cancel = 닫기
# $name: 더한 호스트 이름
welcome-remote-direct-paired = { $name } 을 더했다 — 그 머신에만 직접 연결로 붙는다.
