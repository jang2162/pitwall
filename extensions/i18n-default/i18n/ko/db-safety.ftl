### DB 안전장치 화면 부품(apps/desktop/src/db/safety, 14-m3-plan.md M3-19): 연결 표지 · 위험 쿼리 확인 · 거절 문장 · TLS 표지 ·
### 세션 알림 · 상태바 `db` 항목.

## 연결 표지 — 색만으로 가르지 않게 라벨을 함께 둔다(10-ui.md 「접근성」).

db-label-production = 프로덕션
db-label-read-only = 읽기 전용

## 연결 결과의 TLS 상태(`ServerInfo.tls`).

db-tls-unverified = 서버 인증서 검증 안 함
db-tls-unverified-hint = 암호화되지만 서버 인증서를 확인하지 않아 가짜 서버인지 알 수 없습니다. 확인하려면 연결 설정에서 sslmode를 verify-full로 변경하세요.
db-tls-plaintext = 평문
db-tls-plaintext-hint = 비밀번호, 쿼리, 결과가 암호화되지 않은 채 전송됩니다.

## 위험 등급(`RiskGrade`).

db-grade-read = 조회
db-grade-write = 쓰기
db-grade-unbounded-write = 범위 없는 쓰기
db-grade-ddl = 스키마 변경
db-grade-destructive = 되돌릴 수 없음

## 위험 쿼리 확인 다이얼로그의 제목(가장 높은 등급).

db-confirm-title-read = 문장을 실행할까요?
db-confirm-title-write = 데이터를 변경할까요?
db-confirm-title-unbounded-write = 범위가 정해지지 않은 변경을 실행할까요?
db-confirm-title-ddl = 스키마를 변경할까요?
db-confirm-title-destructive = 되돌릴 수 없는 문장을 실행할까요?
db-confirm-title-unread = 분석하지 못한 문장을 실행할까요?

## 위험 쿼리 확인 다이얼로그.

# $grade: 등급 이름
db-confirm-grade = 등급: { $grade }
# $connection: 연결 이름
db-confirm-connection = 연결: { $connection }
# $connection: 연결 이름
db-confirm-production = 프로덕션 연결입니다: { $connection }
# $connection: 연결 이름
db-confirm-name-prompt = 실행하려면 연결 이름을 입력하세요: { $connection }
db-confirm-name = 연결 이름
db-confirm-name-mismatch = 연결 이름이 다릅니다
# $count: 문장 수
db-confirm-statements = { $count ->
        [one] 문장 하나
       *[other] 문장 { $count }개
    }
# $count: 보이지 않은 문장 수
db-confirm-more = 외 { $count }개
db-confirm-unparsed = 분석하지 못한 문장
# $index: 문장 번호(1부터)
db-confirm-statement = { $index }번 문장
db-confirm-cancel = 취소
db-confirm-run = 실행
## Redis 명령의 확인(argv 한 줄 — 글 인자와 바이트 인자를 가른다).

db-confirm-kv-command = 보낼 명령
# 글이 아니라 바이트인 인자의 표지(hex 옆)
db-confirm-kv-bytes = 바이트
# 보이지 않는 글자(방향 제어 · 0폭 · 제어 문자)를 ⟨U+XXXX⟩ 로 바꿔 보인 글 인자의 표지
db-confirm-kv-invisible = 보이지 않는 문자 포함
# $count: 보이지 않은 인자 수
db-confirm-kv-more = 외 인수 { $count }개

db-confirm-rejected-hash-mismatch = 실행할 문장이 변경되었습니다. 다시 확인하세요.
db-confirm-rejected-grade-too-low = 더 위험한 문장이 있습니다. 다시 확인하세요.
db-confirm-rejected-name-mismatch = 입력한 연결 이름이 다릅니다. 다시 입력하세요.
db-confirm-rejected-other = 확인이 처리되지 않았습니다. 다시 확인하세요.

## 트랜잭션 효과(`DbTxEffect`)와 취소 확인(3002).

db-effect-implicit-commit = 이 문장을 실행하면 열린 트랜잭션이 먼저 커밋됩니다. 이 문장이 실패해도 이전 변경은 커밋됩니다.
db-cancel-rollback-title = 쓰기를 취소하고 롤백할까요?
db-cancel-rollback-body = 트랜잭션 전체가 롤백되어 이 탭에서 커밋하지 않은 변경이 모두 사라집니다.
db-cancel-rollback-confirm = 취소하고 롤백

## 까닭(`RiskReason`) — 문장마다 등급 옆에 보인다.

db-reason-unparsed = 분석하지 못한 문장이라 되돌릴 수 없는 문장으로 취급합니다
db-reason-too-large = 너무 커서 분석하지 못한 문장이라 되돌릴 수 없는 문장으로 취급합니다
db-reason-too-deep = 중첩이 깊어 분석하지 못한 문장이라 되돌릴 수 없는 문장으로 취급합니다
db-reason-drop = 객체, 열 또는 파티션을 삭제합니다
db-reason-truncate = 테이블의 모든 행을 삭제합니다
db-reason-copy-program = DB 서버에서 셸 명령을 실행합니다
db-reason-changes-sql-reading = 서버가 SQL을 해석하는 방식(문자열, 백슬래시, 문자 집합)을 변경해 실행할 수 없습니다
db-reason-ddl = 스키마나 권한을 만들거나 변경합니다
db-reason-missing-where = WHERE가 없어 모든 행이 변경됩니다
db-reason-unbounded-where = WHERE의 조건이 범위를 좁히지 않습니다(항상 참이거나 서브쿼리)
db-reason-multi-table = 조인이나 여러 테이블에 걸친 변경이라 범위를 확인할 수 없습니다
db-reason-or-replace = 충돌하는 다른 행이 삭제될 수 있습니다(OR REPLACE)
db-reason-merge = 여러 행을 추가, 수정, 삭제할 수 있습니다(MERGE)
db-reason-dml = 행을 추가, 수정하거나 삭제합니다
db-reason-locking-read = 읽은 행을 잠급니다(FOR UPDATE, FOR SHARE)
db-reason-side-effect-function = 데이터나 상태를 변경할 수 있는 함수를 호출합니다
db-reason-server-admin = 다른 세션이나 서버 전체에 영향을 주는 관리 작업입니다
db-reason-replication-reset = 바이너리 · 릴레이 로그와 복제 위치를 삭제하며 되돌릴 수 없습니다
db-reason-select-into = 조회 결과를 변수, 파일 또는 새 테이블에 저장합니다
db-reason-transaction-control = 트랜잭션을 시작하거나 끝냅니다
db-reason-session-state = 세션 설정을 변경합니다
db-reason-lock = 테이블을 잠그거나 잠금을 해제합니다
db-reason-procedural = 프로시저나 준비된 문장을 실행합니다. 안에서 하는 일은 확인할 수 없습니다.
db-reason-attach = 다른 DB 파일을 연결하거나 해제합니다
db-reason-pragma = SQLite 설정(PRAGMA)을 읽거나 변경합니다
db-reason-maintenance = 테이블을 정리하거나 분석합니다(VACUUM, ANALYZE, OPTIMIZE)
db-reason-data-transfer = 파일이나 외부에서 데이터를 가져오거나 내보냅니다
db-reason-other = 분류하지 못한 문장이라 쓰기로 취급합니다

## 거절 문장 — Host 가 돌리지 않은 까닭(`data.reason`).

db-refusal-read-only-connection = 읽기 전용 연결이라 실행하지 않았습니다. 조회만 할 수 있습니다.
db-refusal-untrusted = 신뢰하지 않은 프로젝트라 DB에 연결할 수 없습니다. 프로젝트를 신뢰한 뒤 다시 연결하세요.
db-refusal-not-project-window = DB 연결은 해당 프로젝트의 탭에서만 사용할 수 있습니다
db-refusal-not-a-query = 조회 문장 하나만 실행할 수 있어 실행하지 않았습니다
db-refusal-changes-sql-reading = 서버가 SQL을 해석하는 방식을 변경하는 문장이라 실행하지 않았습니다. 위험한 문장을 가려낼 수 없게 됩니다.
# $message: Host 가 준 까닭
db-refusal-transaction-statement = 실행할 수 없는 트랜잭션 문장입니다: { $message }
db-refusal-busy = 이 탭에서 다른 문장을 실행하고 있습니다
db-refusal-config-changed = 연결 설정이 변경되었습니다. 다시 연결하세요.
db-refusal-transaction-open = 열린 트랜잭션이 있어 자동 커밋으로 변경할 수 없습니다. 먼저 커밋하거나 롤백하세요.

## 세션 알림(`DbSessionNotice`).

# $message: 서버 · 드라이버의 오류
db-notice-rolled-back = 트랜잭션이 롤백되었습니다: { $message }
db-notice-committed-implicitly = 이 문장 때문에 열린 트랜잭션이 커밋되었습니다. 문장이 실패했어도 이전 변경은 커밋되었습니다.
db-notice-transaction-ended = 트랜잭션이 끝났지만 커밋되었는지 롤백되었는지 알 수 없습니다. 다른 연결에서 확인하세요.
# $message: 그 단계의 오류
db-notice-transaction-ended-message = 트랜잭션이 끝났지만 커밋되었는지 롤백되었는지 알 수 없습니다. 다른 연결에서 확인하세요. ({ $message })
# $message: 묻지 못한 까닭
db-notice-transaction-unknown = 트랜잭션이 열려 있는지 확인하지 못했습니다({ $message })
db-notice-transaction-opened = 실행한 문장이 트랜잭션을 시작했습니다. 커밋하거나 롤백할 때까지 유지됩니다.
db-notice-connection-lost = 연결이 끊겼습니다
db-notice-connection-lost-rolled-back = 연결이 끊겨 열린 트랜잭션이 롤백되었습니다
db-notice-connection-lost-outcome-unknown = 커밋하는 중에 연결이 끊겨 결과를 알 수 없습니다. 다른 연결에서 확인하세요.
db-notice-config-changed = 연결 설정이 변경되었습니다. 다시 연결하세요.
# $until: 보존이 끝나는 시각
db-notice-unattended = 프로젝트 탭이 닫혀 열린 트랜잭션을 { $until }까지 유지합니다. 그때까지 프로젝트를 다시 열지 않으면 롤백합니다.
db-notice-unattended-rolled-back = 프로젝트를 다시 열지 않아 트랜잭션을 롤백했습니다

## 상태바 `db` 항목(지금 탭의 세션).

db-status-mode-auto = 자동 커밋
db-status-mode-manual = 수동 커밋
# $elapsed: 트랜잭션이 열린 뒤 지난 시간(분:초)
db-status-transaction = TX { $elapsed }
# $elapsed: 트랜잭션이 열린 뒤 지난 시간(분:초)
db-status-failed = TX 실패 { $elapsed }, 롤백 필요
db-status-disconnected = 연결 끊김
db-status-config-changed = 설정 변경됨, 다시 연결 필요
# $connection: 연결 이름
# $mode: 커밋 방식
db-status-hint = { $connection } · { $mode }

## DB 접근 묻기(apps/desktop/src/db/safety/access-prompt.tsx, 14-m3-plan.md M3-13 — 3101 비밀 필요 · 3102 확인 필요).

db-access-cancel = 취소
# $connection: 연결 이름
db-access-secret-title = { $connection } 비밀번호
db-access-secret-missing = 저장된 비밀번호가 없습니다
db-access-secret-target-changed = 저장한 뒤 연결 대상이 변경되어 비밀번호를 보내지 않았습니다. 이 대상에 사용할 비밀번호를 입력하세요.
db-access-secret-unavailable = 키체인이 잠겨 있거나 사용할 수 없습니다
db-access-secret-label = 비밀번호
db-access-secret-save = 저장하고 연결
db-access-approve-title-env = 환경 변수의 값을 이 연결에 보낼까요?
db-access-approve-title-file = 프로젝트 밖의 SQLite 파일을 열까요?
db-access-approve-title-tunnel = SSH 터널을 열까요?
db-access-approve-title-cert-files = 인증서 파일을 TLS 연결에 사용할까요?
db-access-approve-hint = 저장소에 커밋된 연결 설정입니다. 내용이 변경되면 다시 확인합니다.
db-access-approve = 승인하고 연결
db-access-previous = 이전에 승인한 값
db-access-now = 현재 값
db-access-variable = 환경 변수
db-access-path = 파일
db-access-destination = SSH 서버
db-access-driver = 드라이버
db-access-host = 호스트
db-access-port = 포트
db-access-user = 사용자
db-access-tunnel = 터널
db-access-sslmode = sslmode
db-access-sslrootcert = 루트 인증서
db-access-sslcert = 클라이언트 인증서
db-access-sslkey = 클라이언트 키
db-access-none = (없음)
# $error: 오류 글
db-access-failed = 완료하지 못했습니다: { $error }
db-access-sending = 전송 중입니다. 지금 취소해도 이미 보낸 값은 저장되어 다음 연결에 사용됩니다.
