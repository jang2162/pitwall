### DB 결과 그리드(M3-16, apps/desktop/src/db/grid): 상태 줄 · 필터 · 복사 · 셀 상세. SQL 콘솔 · 테이블 데이터 · Redis 화면이 함께 쓴다.

db-grid-label = 쿼리 결과

## 상태 줄

# $count: 받은 행 수
db-grid-loading = 불러오는 중… { $count }행
# $count: 행 수
db-grid-rows = { $count }행
# $visible: 거른 뒤 보이는 행 수, $total: 받은 행 수
db-grid-filtered = { $visible } / { $total }행
# $ms: 걸린 시간(밀리초)
db-grid-elapsed = { $ms } ms
# $count: 받은 행 수, $size: 받은 셀 크기(예: 64.0 MiB)
db-grid-capped = 최대치까지만 불러옴({ $count }행 · { $size })
db-grid-capped-hint = 설정의 최대 행 수나 최대 크기에 도달했습니다. 나머지를 보려면 쿼리의 범위를 좁히세요.
# $count: 바뀐 행 수
db-grid-affected = { $count }행 변경됨
db-grid-cancelled = 취소됨
# $message: 오류 문장
db-grid-failed = 실패: { $message }
db-grid-no-columns = 결과 행이 없는 문장입니다

## 필터(보유한 행 위에서 — 서버로 다시 묻지 않는다)

db-grid-filter = 불러온 행 필터
db-grid-filter-all-columns = 모든 열
db-grid-filter-column = 필터할 열
db-grid-filter-clear = 필터 초기화

## 복사(⌘C 는 TSV, ⌘⇧C 는 형식을 고른다)

db-grid-copy = 복사
db-grid-copy-as = 다른 형식으로 복사…
db-grid-copy-as-title = 다른 형식으로 복사
db-grid-format-csv = CSV
db-grid-format-json = JSON
db-grid-format-insert = INSERT 문
db-grid-format-tsv = TSV
# $format: 형식 이름, $count: 행 수
db-grid-copied = { $count }행을 { $format } 형식으로 복사했습니다
db-grid-copy-nothing = 셀을 선택하세요
# $row: 행 번호(1부터), $column: 열 이름
db-grid-copy-truncated = 일부만 불러온 셀(행 { $row } · { $column })이 있어 INSERT 문으로 복사할 수 없습니다
db-grid-copy-unsupported = 이 DB의 INSERT 문으로 표현할 수 없는 값이 있어 복사할 수 없습니다
db-grid-copy-nul = NUL 문자가 있는 값은 이 DB의 INSERT 문으로 복사할 수 없습니다
db-grid-copy-too-large = 선택한 셀이 너무 많아 INSERT 문으로 복사할 수 없습니다
# $limit: 크기 상한(예: 1.0 GiB)
db-grid-copy-clipboard-too-large = 클립보드 한도({ $limit })를 넘었습니다. 셀을 더 적게 선택하세요.
# $message: 오류 문장
db-grid-copy-failed = 복사하지 못했습니다: { $message }

## 셀 값

# 화면 읽기 프로그램이 읽는 NULL(글자 「NULL」 과 갈린다)
db-grid-null-value = NULL 값

## 셀 상세 패널(더블클릭 · ↩)

db-grid-detail = 셀 상세
db-grid-detail-show = 셀 상세 보기
db-grid-detail-close = 셀 상세 닫기
db-grid-detail-none = 셀을 선택하세요
db-grid-detail-text = 텍스트
db-grid-detail-json = JSON
db-grid-detail-hex = Hex
db-grid-detail-json-invalid = JSON 형식이 아니라 텍스트로 표시합니다
# $size: 원래 크기, $received: 받은 앞부분 크기
db-grid-detail-truncated = 전체 { $size } 중 앞부분 { $received }만 불러왔습니다
# $count: 더 있는 항목 수
db-grid-detail-more = 외 { $count }개
# $shown: 보이는 앞부분 크기, $size: 받은 크기
db-grid-detail-hex-partial = 불러온 { $size } 중 앞부분 { $shown }만 표시합니다
db-grid-detail-expand = 펼치기
db-grid-detail-collapse = 접기
