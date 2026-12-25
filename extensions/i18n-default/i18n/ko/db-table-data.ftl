### 테이블 데이터(M3-17, apps/desktop/src/db/table-data): 위 막대 · 편집 · 변경 제출 미리보기 · 닫기 확인 · 액션.

db-table-data-title = 테이블 데이터
# $table: 테이블 이름
db-table-data-tab-title = { $table }

## 위 막대

db-table-data-connect = 연결
db-table-data-disconnect = 연결 해제
db-table-data-where = WHERE
db-table-data-where-placeholder = 예: id > 10 AND name LIKE 'a%'
db-table-data-order-by = ORDER BY
db-table-data-order-by-placeholder = 예: created_at DESC
db-table-data-read = 새로고침
db-table-data-read-hint = WHERE와 ORDER BY를 적용해 새로고침(Enter)
db-table-data-add-row = 행 추가
db-table-data-delete-row = 행 삭제
db-table-data-submit = 제출
db-table-data-revert = 변경 사항 버리기
# $count: 변경 수(고친 행 · 추가 행 · 지울 행)
db-table-data-pending = 제출하지 않은 변경 { $count }개
db-table-data-not-connected = 연결되어 있지 않습니다
db-table-data-disconnected = 연결이 끊겼습니다. ‘연결’을 눌러 다시 연결하세요.
db-table-data-pending-blocks-read = 제출하지 않은 변경이 있습니다. 제출하거나 버린 뒤 새로고침하세요.
# $message: 오류 글
db-table-data-error = 오류: { $message }
# $statements: 문장 수, $rows: 바뀐 행 수
db-table-data-applied = 변경을 제출했습니다(문장 { $statements }개, { $rows }행).

## 편집이 꺼진 까닭

db-table-data-block-read-only = 읽기 전용 연결이라 수정할 수 없습니다.
db-table-data-block-no-key = 기본 키나 NOT NULL 고유 키가 없는 테이블이라 수정할 수 없습니다.
db-table-data-block-key-not-in-result = 결과에 키 열이 없어 수정할 수 없습니다.
# $message: 오류 글
db-table-data-block-failed = 키를 확인하지 못해 수정할 수 없습니다: { $message }

## 변경 표지(그리드의 접근성 글)

db-table-data-mark-changed = 변경됨
db-table-data-mark-inserted = 추가할 행
db-table-data-mark-deleted = 삭제할 행

## 셀 편집

# $column: 열 이름
db-table-data-edit-label = { $column } 값
db-table-data-edit-null = NULL
db-table-data-edit-apply = 적용
db-table-data-edit-cancel = 취소
db-table-data-edit-key = 키 열은 수정할 수 없습니다. 행을 삭제하고 새로 추가하세요.
db-table-data-edit-truncated = 값의 일부만 불러와 수정할 수 없습니다.
db-table-data-edit-deleted = 삭제할 행은 수정할 수 없습니다. ‘행 삭제’를 다시 눌러 삭제를 취소하세요.
db-table-data-fk-null = 값이 NULL이라 연결된 행이 없습니다.
db-table-data-fk-pending = 추가하거나 수정한 값은 제출한 뒤에 외래 키로 이동할 수 있습니다.

## 변경 제출 미리보기

db-table-data-preview-title = 제출할 변경 확인
db-table-data-preview-own = 한 트랜잭션으로 적용하고 커밋합니다. 문장마다 정확히 한 행이 변경되지 않으면 모두 롤백합니다.
db-table-data-preview-open = 열린 트랜잭션 안에서 적용합니다. 커밋은 따로 해야 합니다. 실패하면 이 변경만 되돌립니다.
# $count: 문장 수
db-table-data-preview-statements = 문장 { $count }개
db-table-data-preview-apply = 적용
db-table-data-preview-cancel = 취소
db-table-data-preview-applying = 적용하는 중…

## 적용 실패

# $change: 변경(「수정 1」 등), $rows: 영향 행 수
db-table-data-fail-row-count = { $change }: 변경된 행이 { $rows }개입니다. 다른 세션에서 행을 변경하거나 삭제했을 수 있습니다.
db-table-data-fail-changed = 세션이 변경되었습니다. 다시 제출하세요.
# $message: DB 의 오류 글
db-table-data-fail-db = DB에서 거절했습니다: { $message }
# $reason: Host 의 까닭 이름, $column: 열 이름(없으면 빈 글)
db-table-data-fail-invalid = 적용할 수 없는 변경입니다({ $reason }{ $column })
db-table-data-undone-edit = 모두 롤백했습니다. 변경된 데이터는 없습니다.
db-table-data-undone-savepoint = 이 변경만 되돌렸습니다. 열린 트랜잭션의 이전 변경은 남아 있습니다.
db-table-data-undone-transaction = 서버가 트랜잭션 전체를 종료했습니다. 세션 알림을 확인하세요.
db-table-data-undone-unknown = 롤백되었는지 알 수 없습니다. 다른 연결에서 테이블을 확인하세요.
# $index: 1부터
db-table-data-change-update = 수정 { $index }
db-table-data-change-insert = 추가 { $index }
db-table-data-change-delete = 삭제 { $index }

## 닫기 확인

db-table-data-close-title = 제출하지 않고 닫을까요?
# $table: 테이블 이름, $count: 변경 수
db-table-data-close-body = { $table }의 변경 { $count }개가 사라지며 되돌릴 수 없습니다.
db-table-data-close-confirm = 변경 사항 버리고 닫기

## 액션

db-table-data-action-open = 테이블 데이터 열기
db-table-data-action-submit = 변경 제출
db-table-data-action-revert = 테이블 변경 사항 버리기
db-table-data-action-add-row = 행 추가
db-table-data-action-delete-row = 행 삭제
