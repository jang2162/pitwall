### DB 탐색기 툴 윈도우(apps/desktop/src/db/explorer, 14-m3-plan.md M3-13).

db-explorer-label = DB 탐색기

## 툴바.

db-explorer-add = 연결 추가
db-explorer-refresh = 새로고침
db-explorer-find = 검색
db-explorer-find-placeholder = 테이블 · 뷰 이름

## 빈 상태 · 목록 상태.

db-explorer-empty = DB 연결이 없습니다
db-explorer-untrusted = 프로젝트를 신뢰해야 연결할 수 있습니다
# $error: 오류 글
db-explorer-list-failed = 연결 목록을 불러오지 못했습니다: { $error }
# $problem: 설정을 읽지 못한 까닭
db-explorer-config-problem = 프로젝트 설정을 불러오지 못했습니다: { $problem }
# $problem: 확인 기록을 읽지 못한 까닭(파일 경로 포함)
db-explorer-state-problem = 승인 기록을 읽지 못해 비밀번호와 승인을 모두 다시 요청합니다. 기록 파일을 수정하거나 삭제하세요: { $problem }

## 연결 상태(색이 아니라 글자로도 보인다).

db-explorer-status-idle = 연결 안 됨
db-explorer-status-connecting = 연결 중
db-explorer-status-connected = 연결됨
db-explorer-status-lost = 끊김
db-explorer-status-config-changed = 설정 변경됨, 다시 연결 필요
db-explorer-status-secret-required = 비밀번호 필요
db-explorer-status-approval-required = 승인 필요
db-explorer-status-untrusted = 신뢰 필요
db-explorer-status-invalid = 설정 오류
# $message: 끊긴 까닭
db-explorer-status-lost-hint = 연결이 끊겼습니다: { $message }. 다시 펼치면 연결합니다.
db-explorer-status-config-changed-hint = 연결 설정이 변경되었습니다. 펼치면 새 설정으로 연결합니다.

## 트리의 묶음.

db-explorer-group-tables = 테이블
db-explorer-group-views = 뷰
db-explorer-detail-columns = 열
db-explorer-detail-indexes = 인덱스
db-explorer-detail-foreign-keys = 외래 키
# $filter: 찾는 글
db-explorer-filtered = ‘{ $filter }’ 검색 결과

## 상태 줄.

db-explorer-loading = 불러오는 중…
db-explorer-more = 더 보기
db-explorer-none = 없음
# $error: 오류 글
db-explorer-failed = 불러오지 못했습니다: { $error }

## 항목.

db-explorer-not-null = NOT NULL
db-explorer-primary-key = 기본 키
db-explorer-unique = 고유
db-explorer-partial = 부분 인덱스

## 우클릭 메뉴.

db-explorer-menu-new-console = 새 콘솔
db-explorer-menu-ddl = DDL 보기
db-explorer-menu-reveal = DB 탐색기에서 선택
db-explorer-menu-row-count = 행 수
db-explorer-menu-copy-name = 이름 복사
db-explorer-menu-table-data = 테이블 데이터 열기
db-explorer-menu-open-redis = 열기
db-explorer-menu-edit = 연결 편집
db-explorer-menu-delete = 삭제
db-explorer-menu-connect = 연결
db-explorer-menu-disconnect = 연결 해제
db-explorer-row-count-other-database = 연결의 기본 DB가 아닌 테이블의 행 수는 콘솔에서 확인하세요

## 연결 삭제 확인.

# $name: 연결 이름
db-explorer-delete-title = ‘{ $name }’ 연결을 삭제할까요?
db-explorer-delete-body = 공유 · 개인 설정 파일, 저장한 비밀번호, 승인 기록이 모두 삭제되며 되돌릴 수 없습니다.
db-explorer-delete-confirm = 삭제

## 알림.

db-explorer-row-count-title = 행 수
# $name: 테이블 이름, $count: 행 수
db-explorer-row-count-body = { $name }: { $count }행
# $action: 동작 이름, $error: 오류 글
db-explorer-action-failed = { $action } 실패: { $error }
# $name: 이름
db-explorer-copied = 복사했습니다: { $name }

## DDL 문서(`⌘B`).

# $name: 객체 이름
db-explorer-ddl-title = { $name } DDL
db-explorer-ddl-read = DDL 불러오기
db-explorer-ddl-reload = 새로고침
db-explorer-ddl-restored = DDL을 불러오려면 DB에 연결해야 합니다
