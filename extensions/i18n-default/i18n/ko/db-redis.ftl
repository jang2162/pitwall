### Redis 키 문서(M3-18, apps/desktop/src/db/redis): 위 막대 · 키 트리 · 값 뷰어 · 명령 콘솔.

# $connection: 연결 이름, $database: DB 번호
db-redis-title = { $connection } · DB { $database }
db-redis-action-open = Redis 키 열기
db-redis-open-bad-args = 연결 정보가 없어 Redis 키를 열 수 없습니다

## 위 막대

db-redis-connect = 연결
db-redis-disconnect = 연결 해제
db-redis-connecting = 연결하는 중…
db-redis-not-connected = 연결되어 있지 않습니다
db-redis-database = DB 번호
db-redis-pattern = 키 패턴
db-redis-pattern-placeholder = 패턴(예: user:*). 비워 두면 모든 키
db-redis-separator = 구분자
db-redis-rescan = 다시 검색
db-redis-stop = 중지
# $message: 까닭
db-redis-connect-failed = 연결하지 못했습니다: { $message }

## 키 트리

db-redis-keys = Redis 키
# $count: 받은 키 수
db-redis-scanning = 키 { $count }개 · 검색 중…
# $count: 받은 키 수, $ms: 걸린 시간(밀리초)
db-redis-scanned = 키 { $count }개 · { $ms } ms
# $count: 받은 키 수
db-redis-scan-stopped = 키 { $count }개 · 중지됨
# $count: 받은 키 수
db-redis-scan-capped = 키 { $count }개까지만 불러왔습니다. 패턴으로 범위를 좁히세요.
# $message: 까닭
db-redis-scan-failed = 키를 검색하지 못했습니다: { $message }
db-redis-no-keys = 검색 결과가 없습니다
db-redis-bytes-key = 바이트 키

## 타입

db-redis-type-string = string
db-redis-type-hash = hash
db-redis-type-list = list
db-redis-type-set = set
db-redis-type-zset = zset
db-redis-type-stream = stream
db-redis-type-json = JSON

## 값 뷰어

db-redis-pick-key = 키를 선택하세요
db-redis-missing = 삭제되었거나 만료된 키입니다
# $ttl: 남은 수명(예: 12 s)
db-redis-ttl = TTL { $ttl }
db-redis-no-ttl = 만료 없음
db-redis-ttl-expired = 만료됨
# $size: 크기(예: 1.2 KiB)
db-redis-size = 크기 { $size }
# $count: 전체 원소 수
db-redis-total = 전체 { $count }
# $page: 쪽 번호(1부터)
db-redis-page = { $page }페이지
db-redis-prev-page = 이전 페이지
db-redis-next-page = 다음 페이지
db-redis-reload = 새로고침
db-redis-view-text = 텍스트
db-redis-view-json = JSON
db-redis-view-hex = hex
# $type: Redis 가 돌려준 타입 이름
db-redis-unsupported = 표시할 수 없는 타입입니다: { $type }
# $message: 까닭
db-redis-read-failed = 값을 불러오지 못했습니다: { $message }
db-redis-loading = 불러오는 중…

## 열 이름(값 표)

db-redis-col-field = field
db-redis-col-value = value
db-redis-col-member = member
db-redis-col-score = score
db-redis-col-index = index
db-redis-col-id = id

## 키 동작(우클릭 · 값 뷰어)

db-redis-open-value = 값 보기
db-redis-edit-ttl = TTL 수정
db-redis-clear-ttl = TTL 제거
db-redis-delete = 삭제
db-redis-rename = 이름 바꾸기
db-redis-copy-name = 이름 복사
# $key: 키 이름
db-redis-ttl-title = TTL 수정: { $key }
db-redis-ttl-seconds = 새 TTL(초)
db-redis-ttl-invalid = 1 이상의 정수(초)를 입력하세요
# $key: 키 이름
db-redis-rename-title = 이름 바꾸기: { $key }
db-redis-rename-to = 새 이름
db-redis-rename-same = 현재 이름과 같습니다
db-redis-apply = 변경
db-redis-cancel = 취소
# $target: 대상 키 이름
db-redis-overwrite-note = 같은 이름의 키가 이미 있습니다: { $target }. 이름을 변경하면 기존 키의 값은 사라집니다.
# $key: 키 이름
db-redis-deleted = 삭제했습니다: { $key }
# $from: 옛 이름, $to: 새 이름
db-redis-renamed = 이름을 변경했습니다: { $from } → { $to }
# $key: 키 이름
db-redis-ttl-changed = TTL을 변경했습니다: { $key }
# $key: 키 이름
db-redis-ttl-cleared = TTL을 제거했습니다: { $key }
db-redis-key-gone = 삭제되었거나 만료된 키라 변경하지 않았습니다
# $message: 까닭
db-redis-action-failed = 완료하지 못했습니다: { $message }
db-redis-name-copied = 키 이름을 복사했습니다

## 명령 콘솔

db-redis-console = 명령
db-redis-console-placeholder = 명령(예: HGETALL user:1)
db-redis-console-send = 보내기
db-redis-console-needs-session = 먼저 연결하세요
db-redis-console-bytes-arg = UTF-8이 아닌 인자(\xHH)는 콘솔에서 보낼 수 없습니다
# $message: 까닭
db-redis-console-parse-failed = 명령을 해석하지 못했습니다: { $message }
## 나누지 못한 까닭(Host 의 `KvParseRefusal` — redis-cli 와 같은 규칙)
db-redis-console-parse-too-large = 명령이 4 MiB를 넘습니다
db-redis-console-parse-newline = 명령은 한 번에 한 줄만 입력하세요
db-redis-console-parse-nul = NUL 문자는 "\x00"으로 입력하세요
db-redis-console-parse-empty = 명령을 입력하세요
db-redis-console-parse-unterminated-quote = 따옴표가 닫히지 않았습니다
db-redis-console-parse-closing-quote = 닫는 따옴표 뒤에 공백을 입력하세요
db-redis-console-cancelled = 취소하여 보내지 않았습니다
db-redis-console-busy = 다른 확인 창이 열려 있어 보내지 않았습니다
# $message: 까닭
db-redis-console-key-too-large = 키의 값이 너무 커서 보내지 않았습니다. 값 뷰어에서 확인하세요: { $message }
# $message: 까닭
db-redis-console-failed = 실패: { $message }
# $command: 명령 이름
db-redis-blocked-not-allowed = 콘솔에서 사용할 수 없는 명령입니다: { $command }
# $command: 명령 이름
db-redis-blocked-blocking = 응답을 기다리는 동안 연결을 차지하는 명령이라 사용할 수 없습니다: { $command }
# $command: 명령 이름
db-redis-blocked-scan-count = { $command }의 COUNT가 너무 큽니다. 키 트리를 사용하세요.
db-redis-reply-nil = (nil)
# $value: 정수
db-redis-reply-integer = (integer) { $value }
# $value: 실수
db-redis-reply-double = (double) { $value }
# $message: 서버의 오류 글
db-redis-reply-error = (error) { $message }
db-redis-reply-empty = (empty array)
# $elements: 원래 원소 수, $size: 원래 크기
db-redis-reply-truncated = 응답이 커서 일부만 표시합니다(전체 { $elements }개 · { $size })
