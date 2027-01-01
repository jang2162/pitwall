### SQL 콘솔(M3-15, apps/desktop/src/db/console): 위 막대 · 결과 · 실행 계획 · 열린 트랜잭션 확인 · 액션.

db-console-title = SQL 콘솔
# $connection: 연결 이름
db-console-tab-title = { $connection } 콘솔

## 위 막대

db-console-connection = 연결
db-console-no-connection = 연결 선택
db-console-database = DB
db-console-database-default = (연결 설정의 DB)
db-console-schema = 스키마
db-console-schema-default = (서버 기본)
db-console-connect = 연결
db-console-disconnect = 연결 해제
db-console-run = 실행
db-console-run-hint = 선택한 문장을 실행합니다. 선택하지 않으면 커서가 있는 문장을 실행합니다.
db-console-run-production = 프로덕션 연결은 ‘연결’을 먼저 누르세요
db-console-run-production-stopped = 프로덕션 연결이라 실행하지 않았습니다. 확인하고 다시 실행하세요.
db-console-cancel = 취소
db-console-cancel-hint = 실행 중인 쿼리를 취소합니다
db-console-explain = 실행 계획
db-console-mode = TX
db-console-commit = 커밋
db-console-rollback = 롤백
db-console-not-connected = 연결되어 있지 않습니다
db-console-failed = 오류가 발생한 트랜잭션입니다. 롤백만 할 수 있습니다.
db-console-disconnected = 연결이 끊겼습니다. ‘연결’을 눌러 다시 연결하세요.
db-console-config-changed = 연결 설정이 변경되었습니다. 커밋하거나 롤백한 뒤 다시 연결하세요.
db-console-choose-locked = 트랜잭션이 열려 있는 동안에는 연결, DB, 스키마를 변경할 수 없습니다.

## 결과

db-console-results = 쿼리 결과
# $index: 문장 차례(1부터)
db-console-result-tab = 결과 { $index }
db-console-plan = 실행 계획
db-console-results-empty = 실행 결과가 없습니다
db-console-plan-cost = 비용
db-console-plan-rows = 행
db-console-plan-empty = 실행 계획이 없습니다
db-console-resize = 콘솔과 결과의 크기 조절

## 열린 트랜잭션 확인(탭 닫기 · 창 닫기 · 앱 종료)

db-console-close-title = 트랜잭션을 커밋할까요?
db-console-close-failed-title = 트랜잭션을 롤백할까요?
db-console-close-body = 롤백하면 커밋하지 않은 변경이 사라집니다.
db-console-close-failed-body = 오류가 발생한 트랜잭션이라 롤백한 뒤 닫을 수 있습니다. 커밋하지 않은 변경이 사라집니다.
db-console-close-cancel = 취소
db-console-close-rollback = 롤백
db-console-close-commit = 커밋

## 액션

db-console-action-open = 새 SQL 콘솔
db-console-action-run = SQL 실행
db-console-action-run-all = 콘솔 전체 실행
db-console-action-cancel = 쿼리 취소
db-console-action-explain = 실행 계획 보기

## 오류 · 알림

# $message: 까닭
db-console-load-failed = 콘솔 내용을 불러오지 못해 읽기 전용이며 저장되지 않습니다: { $message }
db-console-reload = 다시 시도
# $message: 까닭
db-console-save-failed = 콘솔 내용을 저장하지 못했습니다: { $message }
# $message: Host 가 준 오류
db-console-error = { $message }
db-console-nothing-to-run = 실행할 문장이 없습니다
db-console-explain-one = 실행 계획은 한 문장씩만 볼 수 있습니다. 문장 하나에 커서를 두세요.
db-console-unattended-title = 트랜잭션을 롤백했습니다
# $connection: 연결 이름, $since: 트랜잭션을 연 시각, $minutes: 보존한 시간(분)
db-console-unattended-body = { $connection }: { $since }에 시작한 트랜잭션입니다. { $minutes }분 동안 프로젝트를 다시 열지 않았습니다.
# $connection: 연결 이름
db-console-unattended-body-unknown = { $connection }: 프로젝트 탭이 닫혔습니다.
