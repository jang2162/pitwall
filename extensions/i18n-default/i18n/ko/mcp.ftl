### MCP — 상태바 항목 · 새 탭 화면의 연결 수(16-m5-plan M5-10)와 「에이전트 활동」 툴 윈도우(M5-13). 키는 apps/desktop/src/mcp/strings.ts 가 화면에 잇는다.
### 승인 다이얼로그(M5-14) · 설정 > MCP(M5-15)도 이 파일에 `mcp-…` 묶음으로 더한다.
### MCP 메시지(툴 설명 · 오류 문장)는 번역하지 않는다 — 에이전트가 읽는 영어 계약이다.

## 상태바 항목(10-ui.md 「S4. 프로젝트 창」 그림의 「MCP 2」)

# $count: 이 프로젝트를 세션 프로젝트로 가진 MCP 세션 수(0 이면 항목이 없다)
mcp-status-label = MCP { $count }
# $count: 위와 같다
mcp-status-hint = 연결된 에이전트 { $count }개. 에이전트 활동 열기

## 「에이전트 활동」 패널의 「연결된 에이전트」 칸(M5-13 — M5-10 의 세션 목록 팝업에서 옮겼다)

mcp-sessions-title = 연결된 에이전트
mcp-sessions-empty = 연결된 에이전트가 없습니다
mcp-sessions-unknown-client = 알 수 없는 클라이언트
# $time: 시작 시각(지역 시간)
mcp-sessions-started = { $time } 시작
# $count: 그 세션이 받은 툴 호출 수
mcp-sessions-calls = 호출 { $count }회

## 새 탭 화면 상태바(10-ui.md 「S1. 웰컴」 그림)

# $count: 이 앱에 열린 MCP 세션 수 전부
mcp-welcome-connections = MCP 연결 { $count }개

## 「에이전트 활동」 툴 윈도우(16-m5-plan M5-13)

mcp-activity-approvals-title = 승인 대기
mcp-activity-approvals-empty = 승인 요청이 없습니다
# $count: 목록에 그리지 않은 대기 요청 수(앞 줄만 그린다)
mcp-activity-approvals-more = 외 { $count }개
# $agent: 요청 에이전트, $tool: 툴 이름 — 줄을 누르면 승인 다이얼로그를 다시 연다
mcp-activity-approvals-open = { $agent }의 { $tool } 승인 창 열기
mcp-activity-log-title = 호출 기록
# 패널이 읽을 호출 로그의 머신: 이 Desktop 또는 창 묶음의 다른 머신(그 머신 링크로 읽는다)
mcp-activity-machine = 머신
# 고른 머신의 링크가 붙어 있지 않다 — 패널이 링크를 열지는 않는다
mcp-activity-machine-offline = 연결되어 있지 않습니다. 이 머신에 연결하면 에이전트 활동을 볼 수 있습니다.
mcp-activity-column-time = 시각
mcp-activity-column-client = 클라이언트
mcp-activity-column-tool = 툴
mcp-activity-column-args = 인수
mcp-activity-column-outcome = 결과
mcp-activity-column-duration = 소요 시간
mcp-activity-column-approval = 승인
mcp-activity-outcome-ok = 성공
mcp-activity-outcome-error = 실패
mcp-activity-outcome-denied = 거부
# 실행 전에 쓴 행의 끝이 아직 없다 — 도는 중이거나 끝을 쓰기 전에 프로세스가 죽었다
mcp-activity-outcome-started = 결과 알 수 없음
mcp-activity-approval-auto = 자동
mcp-activity-approval-once = 이번만
mcp-activity-approval-session = 세션 동안
mcp-activity-approval-window = 탭이 열린 동안
# 툴이 자기 규칙(사람이 본 실행 구성 · 조회만 하는 sql 구성)으로 묻지 않은 호출
mcp-activity-approval-policy = 규칙
# 다른 머신을 겨눈 호출이 그 머신의 허용(이 세션 동안 · 창이 열린 동안의 CLI)으로 지나갔다
mcp-activity-approval-machine = 머신 허용
# 승인을 지나지 않은 호출(read · 거절)
mcp-activity-approval-none = 없음
# 프로젝트 없는 호출의 표지
mcp-activity-no-project = 프로젝트 없음
# $ms: 걸린 시간(밀리초)
mcp-activity-duration = { $ms } ms
mcp-activity-filter-outcome = 결과 필터
mcp-activity-filter-tool = 툴 필터
mcp-activity-filter-client = 클라이언트 필터
mcp-activity-filter-all-outcomes = 모든 결과
mcp-activity-filter-all-tools = 모든 툴
mcp-activity-filter-all-clients = 모든 클라이언트
mcp-activity-loading = 불러오는 중…
mcp-activity-empty = 호출 기록이 없습니다
mcp-activity-empty-filtered = 검색 결과가 없습니다
# $message: 오류 문장
mcp-activity-load-failed = 호출 기록을 불러오지 못했습니다: { $message }
mcp-activity-clear = 기록 삭제
mcp-activity-clear-title = 호출 기록을 삭제할까요?
mcp-activity-clear-body = 이 프로젝트의 호출 기록이 모두 삭제되며 되돌릴 수 없습니다. 프로젝트 없는 호출의 기록은 남습니다. 업데이트 전에 보관한 모든 프로젝트의 호출 기록 복사본도 함께 삭제됩니다.
mcp-activity-clear-confirm = 삭제
mcp-activity-clear-cancel = 취소
mcp-activity-clear-failed = 호출 기록을 삭제하지 못했습니다

## 승인 다이얼로그 · OS 알림(16-m5-plan M5-14)

# 모든 프로젝트에서 승인을 기다리는 요청(docs/design/23-overview-plan.md)
mcp-waiting-count = 승인 대기 { $count }
mcp-waiting-elsewhere = 다른 프로젝트의 요청이 승인을 기다립니다
mcp-waiting-open = 현황 열기
mcp-waiting-notify-body = 현황에서 내용을 확인하세요

mcp-approval-title = 에이전트가 승인을 요청했습니다
mcp-approval-not-this-project = 이 프로젝트의 요청이 아닙니다. 프로젝트가 없는 쓰기라 가장 최근에 사용한 탭에 표시했습니다.
mcp-approval-project = 프로젝트
mcp-approval-agent = 에이전트
mcp-approval-unknown-agent = 이름을 밝히지 않은 에이전트
mcp-approval-cli = CLI(pitwall tool)에서 호출
mcp-approval-tool = 툴
mcp-approval-machine = 머신
mcp-approval-machine-note = 다른 머신에서 실행됩니다. 자동 승인은 적용되지 않습니다.
mcp-approval-agent-on = { $machine }의 에이전트
mcp-approval-agent-on-note = 다른 머신에서 실행 중인 에이전트의 요청입니다. 해당 머신의 자동 승인 규칙이 적용됩니다.
mcp-approval-tier = 등급
mcp-approval-tier-read = 읽기
mcp-approval-tier-write = 쓰기
mcp-approval-tier-exec = 실행
mcp-approval-tier-dangerous = 위험
mcp-approval-summary = 요약
mcp-approval-agent-text = 아래 내용은 에이전트가 보냈습니다. 보이지 않는 문자는 ⟨U+…⟩로 표시합니다.
# $count: 바뀔 것의 수
mcp-approval-changes = 변경 { $count }개
mcp-approval-no-changes = 변경 목록이 없습니다. 요약을 확인하세요.
mcp-approval-file-added = 새 파일
mcp-approval-file-deleted = 삭제할 파일
mcp-approval-file-modified = 수정할 파일
mcp-approval-unchanged-lines = 변경되지 않은 줄 $개
# $count: 보이는 앞부분의 글자 수
mcp-approval-text-cut = 내용이 길어 앞 { $count }자만 표시합니다. 승인하면 전체에 적용됩니다.
mcp-approval-invisible = 보이지 않는 문자 포함
mcp-approval-sql-connection = 연결
mcp-approval-sql-file = 파일
mcp-approval-sql-irreversible = 되돌릴 수 없습니다. 트랜잭션 밖에서 커밋되는 문장이 있습니다.
# $count: 문장 수
mcp-approval-sql-statements = 문장 { $count }개
# $n: 문장 번호(1 기준), $line: 시작 줄
mcp-approval-sql-statement = 문장 { $n } · { $line }줄
# $n: 그 파일 안의 문장 번호(1 기준), $file: 파일(프로젝트 루트 기준), $line: 시작 줄
mcp-approval-sql-statement-in = 문장 { $n } · { $file } { $line }줄
mcp-approval-sql-transaction-all = 모든 파일을 한 트랜잭션으로 실행합니다. 하나라도 실패하면 모두 롤백됩니다.
mcp-approval-sql-transaction-per-file = 파일마다 별도 트랜잭션으로 실행합니다
mcp-approval-sql-transaction-none = 트랜잭션 없이 실행합니다. 문장마다 바로 커밋됩니다.
mcp-approval-sql-keeps-files = 실패해도 앞 파일의 변경은 남습니다
mcp-approval-sql-keeps-statements = 실패해도 앞 문장의 변경은 남습니다
# $count: 접어 보이지 않은 조회 문장 수(조회가 아닌 문장은 늘 모두 보인다)
mcp-approval-sql-folded-reads = 조회 문장 { $count }개는 접었습니다. 조회가 아닌 문장은 모두 표시됩니다.
# $time: 남은 시간(분:초)
mcp-approval-remaining = 남은 시간 { $time }
# $index: 이 요청의 차례, $total: 이 창의 대기 수
mcp-approval-position = { $index } / { $total }
mcp-approval-locked = 실수로 허용하지 않도록 잠시 잠겨 있습니다
mcp-approval-deny = 거부
mcp-approval-once = 이번만 허용
mcp-approval-session = 이 세션 동안 허용
mcp-approval-session-server = ‘이 세션 동안 허용’은 ‘{ $host }’에 대한 허용입니다. 이 에이전트가 세션 동안 ‘{ $host }’에 보내는 다른 명령도 묻지 않고 실행합니다.
mcp-approval-window = 이 프로젝트 탭이 열려 있는 동안 CLI 허용
mcp-approval-allow-machine = 이 세션 동안 { $machine } 허용
mcp-approval-allow-machine-cli = 이 프로젝트 탭이 열려 있는 동안 { $machine }에서 CLI 허용
mcp-approval-notify-title = Pitwall 승인 요청
# $agent: 요청 에이전트(이름을 알리지 않았으면 「에이전트」), $tool: 툴 이름
mcp-approval-notify-body = { $agent }: { $tool } 승인을 기다립니다
mcp-approval-notify-agent = 에이전트

## 설정 > MCP (16-m5-plan M5-15)

mcp-settings-loading = 불러오는 중…
# $error: Host 의 오류 글
mcp-settings-failed = MCP 설정을 불러오지 못했습니다: { $error }
mcp-settings-open-file = 파일 열기
# $path: 설정 파일
mcp-settings-open-failed = 파일을 열지 못했습니다: { $path }
# $warning: Host 가 쓰지 않은 값에 대해 남긴 글(영어 그대로)
mcp-settings-warning = 설정 파일에서 적용하지 않은 값: { $warning }
mcp-settings-preset = 프리셋
mcp-settings-preset-read-only = read-only(조회)
mcp-settings-preset-standard = standard(조회, 쓰기)
mcp-settings-preset-full = full(실행과 DB 쓰기를 포함한 모든 툴)
mcp-settings-auto-approve = 자동 승인
mcp-settings-auto-approve-note = 위험 등급과 다른 머신에서 실행되는 호출은 항상 승인을 요청합니다.
mcp-settings-retention = 에이전트 활동 보관 기간
mcp-settings-retention-unit = 일
# $max: 상한 일수, $days: 기본 일수
mcp-settings-retention-hint = 0 ~ { $max }일 · 0은 삭제하지 않음 · 기본 { $days }일
mcp-settings-apply = 적용
mcp-settings-reset = 기본값으로
mcp-settings-groups = 툴 그룹
mcp-settings-group-default = 프리셋에 따름
mcp-settings-group-on = 켜기
mcp-settings-group-off = 끄기
mcp-settings-tools = 툴
mcp-settings-search = 툴 검색
# $count: 보이는 툴 수
mcp-settings-tools-count = 툴 { $count }개
mcp-settings-no-tools = 검색 결과가 없습니다
mcp-settings-column-on = 사용
mcp-settings-column-name = 이름
mcp-settings-column-tier = 등급
mcp-settings-column-group = 그룹
mcp-settings-column-calls = 호출(30일)
mcp-settings-column-why = 적용된 규칙
mcp-settings-schema-show = 입력 스키마
mcp-settings-schema-hide = 입력 스키마 닫기
# $key: 프리셋 이름
mcp-settings-rule-preset = 프리셋 { $key }
mcp-settings-rule-tool = 이 툴의 설정
# $key: glob
mcp-settings-rule-glob = 패턴 { $key }
# $key: 그룹 이름
mcp-settings-rule-group = 그룹 { $key }
mcp-settings-rule-shared = 공유 프로젝트 설정에서 끔
mcp-settings-project = 프로젝트별 설정 보기
mcp-settings-connect-project = 프로젝트에 등록
mcp-settings-project-none = 없음
mcp-settings-project-files = 프로젝트 설정 파일
mcp-settings-file-shared = .pitwall/project.toml(공유, 권한을 줄이는 값만 적용)
mcp-settings-file-local = .pitwall/project.local.toml(개인)
mcp-settings-file-personal = project.toml(개인 전용 프로젝트)
mcp-settings-file-missing = 없음
mcp-settings-project-overrides = 이 프로젝트의 [mcp] 설정
mcp-settings-project-no-overrides = 이 프로젝트에는 [mcp] 설정이 없습니다.
# $file: 어느 프로젝트 파일
mcp-settings-override-from = ({ $file })
mcp-settings-project-auto-approve = 이 프로젝트의 자동 승인
mcp-settings-project-auto-approve-none = 없음
mcp-settings-project-note = 아래 스위치는 전역 설정을 변경합니다. 프로젝트 설정이 있으면 이 프로젝트에서는 결과가 다를 수 있습니다.
mcp-settings-project-sets = 이 프로젝트에서 지정한 값
# $state: 켬 · 끔, $why: 그 프로젝트에서 정한 규칙
mcp-settings-in-project = 이 프로젝트에서: { $state }({ $why })
mcp-settings-differs-badge = 전역과 다름
mcp-settings-state-on = 켜짐
mcp-settings-state-off = 꺼짐
mcp-settings-register = 에이전트에 등록
mcp-settings-register-intro = 직접 등록하려면 아래 명령을 실행하거나 에이전트 설정에 추가하세요. PATH에 pitwall 명령이 있어야 합니다.
mcp-settings-register-claude-code = Claude Code (모든 프로젝트)
mcp-settings-register-codex = Codex
mcp-settings-register-cursor = Cursor (~/.cursor/mcp.json)
mcp-settings-copy = 복사
mcp-settings-copied = 복사했습니다
# $error: 복사하지 못한 까닭
mcp-settings-copy-failed = 복사하지 못했습니다: { $error }
mcp-settings-refused-unknown-preset = 없는 프리셋입니다.
mcp-settings-refused-dangerous = 위험 등급은 자동 승인할 수 없습니다.
mcp-settings-refused-unknown-tier = 없는 등급입니다.
mcp-settings-refused-unknown-group = 없는 툴 그룹입니다.
mcp-settings-refused-unknown-tool = 없는 툴입니다.
mcp-settings-refused-retention = 0 이상의 정수를 입력하세요.
mcp-settings-refused-port = 1 ~ 65535 사이의 포트 번호를 입력하세요.
mcp-settings-http-title = HTTP 연결
mcp-settings-http-intro = stdio를 지원하지 않는 에이전트가 이 컴퓨터(127.0.0.1, ::1)에서 연결할 때 사용합니다. 이 컴퓨터의 다른 사용자도 토큰을 알면 연결할 수 있습니다.
mcp-settings-http-enabled = HTTP 연결 허용
mcp-settings-http-port = 포트
mcp-settings-http-address = 주소
mcp-settings-http-off = 꺼짐
mcp-settings-http-listening = 연결 대기 중
mcp-settings-http-port-in-use = 다른 프로그램이 이 포트를 사용 중입니다. 다른 포트를 입력하세요. 앱을 방금 다시 시작했다면 잠시 뒤 자동으로 다시 시도합니다.
mcp-settings-http-bind-failed = 이 포트를 열지 못했습니다.
mcp-settings-http-invalid-port = 설정 파일의 포트 값이 올바르지 않습니다.
mcp-settings-http-token-unavailable = 토큰 파일을 읽거나 저장하지 못해 연결을 받을 수 없습니다.
mcp-settings-http-token = 토큰
mcp-settings-http-token-none = 토큰이 없습니다. HTTP 연결을 켜면 발급됩니다.
mcp-settings-http-token-note = 저장 위치: { $file }
mcp-settings-http-show = 보기
mcp-settings-http-hide = 숨기기
mcp-settings-http-regenerate = 토큰 재발급
mcp-settings-http-regenerate-confirm = 현재 토큰은 바로 폐기되고 HTTP로 연결된 세션이 모두 끊깁니다. 에이전트 설정의 토큰도 변경해야 합니다.
mcp-settings-http-regenerate-yes = 재발급
mcp-settings-http-cancel = 취소
mcp-settings-http-regenerated = 토큰을 재발급했습니다. 에이전트 설정의 토큰을 변경하세요.
mcp-settings-http-token-failed = 토큰 작업을 완료하지 못했습니다: { $error }
mcp-settings-http-clients = 클라이언트 설정 예시
mcp-settings-http-clients-note = <token>을 위의 토큰으로 바꾸세요.
mcp-settings-refused-edit-on-that-machine = 다른 머신의 HTTP 연결은 여기서 켤 수 없습니다. 해당 머신의 settings.toml에서 [mcp.http]를 수정하세요.
mcp-settings-refused-bad-value = 사용할 수 없는 값입니다.

## DB 연결의 비밀 입력 요청(16-m5-plan M5-17 ②)
# $name: 연결 이름
mcp-db-secret-request-title = ‘{ $name }’ 연결의 비밀번호 입력
mcp-db-secret-request-body = 에이전트가 이 연결을 사용하려면 비밀번호가 필요합니다. 입력한 비밀번호는 에이전트에게 전달되지 않습니다.
mcp-db-secret-request-action = 비밀번호 입력
mcp-clients-title = 자동 등록
mcp-clients-intro = 에이전트 설정에 Pitwall을 추가하거나 제거합니다. 변경 내용을 확인하고 승인해야 저장됩니다.
mcp-clients-loading = 에이전트를 찾는 중…
# $error: 까닭
mcp-clients-failed = 에이전트를 찾지 못했습니다: { $error }
# $program: pitwall 명령의 절대 경로
mcp-clients-command = 등록할 명령: { $program } mcp
# $why: 명령을 찾지 못한 까닭
mcp-clients-command-problem = pitwall 명령을 찾지 못해 등록할 수 없습니다: { $why }
mcp-clients-scope-global = 모든 프로젝트
mcp-clients-scope-project = 이 프로젝트
mcp-clients-project-hint = 위에서 프로젝트를 선택하면 해당 프로젝트에만 등록할 수 있습니다.
mcp-clients-not-installed = 이 컴퓨터에 없음
mcp-clients-entry-absent = 등록 안 됨
mcp-clients-entry-same = 등록됨
mcp-clients-entry-different = 다른 pitwall 설정이 있음
# $reason: 파일을 읽지 못한 까닭
mcp-clients-entry-unreadable = 설정 파일을 읽지 못해 변경할 수 없습니다: { $reason }
# $version: 클라이언트 CLI 의 판
mcp-clients-writer-cli = CLI 명령으로 등록({ $version })
mcp-clients-writer-file = 설정 파일 수정
# $link: 링크인 경로
mcp-clients-entry-linked = 링크라서 프로젝트 밖의 파일을 변경할 수 있어 수정하지 않습니다: { $link }
# $link: 설정상의 링크, $path: 링크가 가리키는 파일
mcp-clients-approval-via = 링크가 가리키는 파일에 저장합니다: { $link } → { $path }
mcp-clients-register = 등록…
mcp-clients-unregister = 등록 해제…
mcp-clients-replace = 교체…
mcp-clients-approval-title = 변경 내용을 저장할까요?
mcp-clients-approval-cli = 다음 명령을 실행합니다:
# $cwd: 명령을 실행할 폴더
mcp-clients-approval-cwd = 위치 { $cwd }
mcp-clients-approval-file = 다음 내용을 저장합니다:
mcp-clients-approval-created = 파일을 새로 만듭니다.
mcp-clients-approval-codex-trust = Codex에서 이 프로젝트를 신뢰해야 설정이 적용됩니다.
mcp-clients-approval-committable = 프로젝트 폴더의 파일이라 저장소에 커밋될 수 있습니다.
# $dir: 백업 폴더
mcp-clients-approval-backup = 백업 위치: { $dir }
mcp-clients-approve = 저장
mcp-clients-cancel = 취소
mcp-clients-conflict = 다른 pitwall 설정이 이미 있습니다. 교체하면 덮어씁니다:
mcp-clients-conflict-replace = 교체할 내용 보기
mcp-clients-unchanged-already-registered = 이미 등록되어 있습니다.
mcp-clients-unchanged-not-registered = 등록되어 있지 않습니다.
mcp-clients-stale = 설정이 변경되었습니다. 새 내용을 확인하세요.
# $error: 쓰지 못한 까닭
mcp-clients-apply-failed = 저장하지 못했습니다: { $error }
mcp-clients-done = 저장했습니다.

## 승인 창의 SSH 명령(docs/design/24-ssh-commands-plan.md)
mcp-approval-ssh-host = 원격 호스트
mcp-approval-ssh-address = 주소
mcp-approval-ssh-timeout = 시간 제한
mcp-approval-ssh-seconds = { $count }초
mcp-approval-ssh-script = 스크립트
mcp-approval-ssh-args = 인수
mcp-approval-ssh-env = 환경 변수
