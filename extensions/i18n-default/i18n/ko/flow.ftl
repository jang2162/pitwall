# 흐름(docs/design/25-flow-plan.md, src/flow): 툴 윈도우 「흐름」, 편집기, 실행 확인, 실행 보기, 저장한 쿼리.

## 목록

flow-flows = 흐름
flow-new = 새 흐름
flow-queries = 저장한 쿼리
flow-new-query = 새 쿼리
# $count: 단계 수
flow-steps = { $count }단계
flow-writes = DB 쓰기
flow-untrusted = 신뢰하지 않은 프로젝트입니다. 신뢰하면 내용을 보고 실행할 수 있습니다.
flow-trust = 프로젝트 신뢰…
flow-empty = 저장한 흐름이 없습니다
flow-empty-hint = 쿼리와 명령을 이어 한 번에 실행합니다.
flow-no-queries = 저장한 쿼리가 없습니다
flow-list-failed = 흐름 목록을 불러오지 못했습니다
flow-retry = 다시 시도
# $name: 흐름의 이름
flow-run-named = ‘{ $name }’ 실행
flow-delete = 삭제
flow-delete-title =
    { $kind ->
        [query] ‘{ $name }’ 쿼리를 삭제할까요?
       *[flow] ‘{ $name }’ 흐름을 삭제할까요?
    }
# $count: 흐름이나 쿼리의 수(둘 이상)
flow-delete-many-title =
    { $kind ->
        [query] 쿼리 { $count }개를 삭제할까요?
       *[flow] 흐름 { $count }개를 삭제할까요?
    }
# $count: 지울 수(둘 이상)
flow-delete-count = { $count }개 삭제
flow-delete-failed = 삭제하지 못했습니다
flow-delete-changed = 확인하는 동안 파일이 변경되거나 삭제되었습니다
flow-delete-body = 흐름 파일을 삭제합니다. 지난 실행 기록은 남습니다.
flow-delete-query-body = 쿼리 파일을 삭제합니다. 이 쿼리를 쓰는 흐름은 실행할 수 없게 됩니다.
flow-name = 이름
flow-file = 파일 이름
flow-file-rule = 영문 소문자, 숫자, -, _만 쓸 수 있습니다.
flow-file-taken = 같은 이름의 파일이 있습니다.
flow-create = 만들기
flow-cancel = 취소

## 편집기

flow-save = 저장
flow-saving = 저장 중
flow-run = 실행…
flow-stop = 중지
flow-arrange = 자동 정렬
flow-undo = 실행 취소
flow-redo = 다시 실행
flow-no-problem = 문제 없음
# $count: 문제 수
flow-problems = 문제 { $count }개
# $count: 권고 수
flow-advice = 권장 { $count }개
flow-unsaved = 저장하지 않음
flow-loading = 불러오는 중
flow-load-failed = 흐름을 열지 못했습니다
flow-missing = 흐름 파일이 없습니다
flow-read-only = 이 버전이 모르는 항목이 있어 편집할 수 없습니다. 새 버전에서 만든 파일일 수 있습니다.
flow-disk-changed = 파일이 다른 곳에서 바뀌었습니다. 저장하지 않은 편집이 있어 그대로 두었습니다.
flow-disk-removed = 파일이 다른 곳에서 삭제되었습니다.
flow-take-disk = 파일 내용으로 바꾸기
flow-keep-mine = 내 편집 유지
flow-save-failed = 흐름을 저장하지 못했습니다
flow-move-failed = 옮긴 단계의 자리를 저장하지 못했습니다
flow-add = 단계 추가
flow-resize-steps = 단계 목록 너비
flow-resize-side = 단계 설정 너비
flow-add-hint = 끌어다 놓거나 눌러서 추가하세요.
flow-configs = 실행 구성
flow-settings = 흐름 설정
flow-graph = 흐름 그림
flow-list = 단계 목록
# $kind: query, command, confirm
flow-kind =
    { $kind ->
        [query] 쿼리
        [command] 명령
        [ssh] SSH 명령
        [flow] 흐름
        [unknown] 알 수 없는 단계
       *[confirm] 확인
    }
flow-step-name = 이름
flow-description = 설명
flow-before = 앞 단계
flow-before-hint = 이 단계보다 먼저 끝나야 하는 단계
flow-when = 실행 조건
flow-when-always = 항상
flow-when-value = 조건으로 볼 값
flow-when-op = 비교
flow-when-than = 비교할 값
flow-connection = DB 연결
flow-choose = 선택하세요
flow-sql = SQL
flow-sql-hint = 값은 :이름으로 적고 아래에서 고르세요.
flow-sql-from = SQL을 적는 곳
flow-sql-here = 이 단계에 직접
flow-access = DB에 쓰기
flow-access-hint = 켜면 실행할 때마다 확인합니다.
flow-params = 매개변수
flow-choose-value = 값 선택
flow-type-value = 직접 입력
flow-batch = 항목마다 실행
flow-batch-none = 한 번만 실행
flow-batch-hint = 모든 항목을 한 트랜잭션에서 실행합니다.
flow-expect-each = 항목마다 바뀔 행 수
flow-expect = 바뀔 행 수
flow-expect-hint = 다르면 이 단계의 변경을 모두 되돌립니다.
flow-command-from = 실행할 것
flow-command-here = 프로그램 직접 입력
flow-program = 프로그램
flow-args = 인수
flow-args-hint = 한 줄에 하나씩
flow-dash = -로 시작하는 값 허용
flow-stdin = 표준 입력
flow-output = 출력 형식
# $kind: text, json, none
flow-output-kind =
    { $kind ->
        [json] JSON
        [none] 사용 안 함
       *[text] 글자
    }
flow-timeout = 시간 제한
flow-timeout-hint = 예: 30s, 5m
flow-message = 메시지
flow-show = 보여 줄 값
flow-none = 없음
flow-remove = 단계 삭제
flow-inputs = 입력값
flow-add-input = 입력값 추가
flow-remove-input = 입력값 삭제
flow-input-id = 변수 이름
flow-input-label = 표시할 이름
flow-input-required = 필수
flow-input-default = 기본값
flow-type = 형식
# $kind: string, integer, number, boolean
flow-type-name =
    { $kind ->
        [integer] 정수
        [number] 숫자
        [boolean] 참/거짓
       *[string] 글자
    }

## 그림의 낭독 안내

flow-aria-node = Enter로 고릅니다. 고른 뒤 화살표 키로 옮기고 Delete로 삭제합니다. 잇는 것은 오른쪽 양식의 ‘앞 단계’에서 합니다.
flow-aria-edge = Enter로 고르고 Delete로 끊습니다.
flow-aria-moved = 옮겼습니다. 가로 { $x }, 세로 { $y }
flow-aria-controls = 그림 보기 조절
flow-aria-zoom-in = 확대
flow-aria-zoom-out = 축소
flow-aria-fit = 전체 보기
flow-aria-handle = 잇는 점

## 값의 자리

# $name: 입력값의 이름
flow-value-input = 입력값: { $name }
# $step: 단계의 이름
flow-value-rows = { $step }: 행 목록
flow-value-count = { $step }: 행 수
flow-value-text = { $step }: 출력
flow-value-changed = { $step }: 바뀐 행 수
flow-value-exit = { $step }: 종료 코드
flow-value-json = { $step }: JSON 전체
# $field: 칸의 이름
flow-value-field = { $step }: JSON의 { $field }
flow-value-json-field = { $step }: JSON의 칸…
flow-value-field-name = 칸 이름
flow-value-item = 항목 전체
flow-value-item-field = 항목: { $field }
flow-value-item-of = 항목의 칸 이름

## 잇기

# $step: 받는 단계의 이름
flow-pick = ‘{ $step }’에 넘길 값
flow-pick-hint = 순서만 정하려면 ‘순서만 연결’을 고르세요.
flow-pick-order = 순서만 연결
flow-pick-stdin = 표준 입력으로
flow-pick-arg = 인수로
flow-pick-batch = 항목마다 실행할 목록으로
flow-pick-show = 보여 줄 값으로
flow-pick-param = 매개변수로: { $name }
flow-pick-to = 넣을 곳
flow-connect = 연결
flow-circle = 앞 단계로 되돌아가는 선은 이을 수 없습니다

## 문제와 권장

# $names: 이름들
flow-problem-notBefore = 앞 단계가 아닌 ‘{ $names }’의 값은 쓸 수 없습니다. 선을 다시 잇거나 다른 값을 고르세요.
flow-problem-noStep = ‘{ $names }’ 단계가 없습니다.
flow-problem-noInput = ‘{ $names }’ 입력값이 없습니다.
flow-problem-noConnection = ‘{ $names }’ DB 연결이 없습니다.
flow-problem-missingParam = 매개변수 ‘{ $names }’의 값을 고르세요.
flow-problem-unusedParam = SQL에 없는 매개변수입니다: ‘{ $names }’
flow-problem-emptySql = SQL을 입력하세요.
flow-problem-manyStatements = 단계 하나에는 SQL 문장을 하나만 적을 수 있습니다. 지금은 { $names }개입니다.
flow-problem-valueInSql = SQL에는 {"${"}…{"}"}를 쓸 수 없습니다. :이름으로 적고 값을 고르세요.
flow-problem-noProgram = 실행할 프로그램을 입력하세요.
flow-problem-circle = 단계가 서로를 기다립니다. 선 하나를 끊으세요.
flow-problem-secretName = 비밀 값의 이름으로 보입니다: ‘{ $names }’. 비밀 값은 흐름에 적지 마세요.
flow-problem-valueInScript = 스크립트에는 {"${"}…{"}"}를 쓸 수 없습니다. 값은 인수로 넘겨 "$1"로 읽고, 셸 변수는 $이름으로 적으세요.
flow-problem-noFlow = ‘{ $names }’ 흐름을 찾을 수 없습니다.
flow-problem-flowProblem = ‘{ $names }’ 흐름에 고칠 문제가 있습니다. 그 흐름을 열어 고치세요.
flow-problem-flowCircle = ‘{ $names }’ 흐름을 부르면 자기 자신을 다시 부르게 됩니다. 다른 흐름을 고르세요.
flow-problem-flowTooDeep = 흐름은 { $names }겹까지만 부를 수 있습니다.
flow-problem-flowTooLarge = 부르는 흐름까지 합쳐 단계는 { $names }개까지입니다.
flow-problem-missingInput = 부르는 흐름의 입력값 ‘{ $names }’의 값을 고르세요.
flow-problem-adviseConfirm = 앞 단계의 결과로 바로 DB를 바꿉니다. 사이에 확인 단계를 넣는 것이 좋습니다.
flow-problem-adviseOneWrite = DB를 바꾸는 단계가 여럿입니다. 중간에 실패하면 앞 단계의 변경은 남습니다.
flow-problem-adviseWriteLast = DB를 바꾸는 단계 뒤에 다른 단계가 있습니다. 뒤에서 실패해도 바뀐 내용은 남습니다.
# 파일을 쓸 수 없는 까닭. $line 은 줄 번호나 none.
flow-problem-unreadable =
    { $line ->
        [none] 파일을 읽지 못했습니다. 파일을 열어 고치세요.
       *[other] { $line }번째 줄을 읽지 못했습니다. 파일을 열어 고치세요.
    }
flow-problem-unknownPart =
    { $line ->
        [none] 이 버전이 모르는 항목이 있습니다. Pitwall을 업데이트하거나 파일을 열어 고치세요.
       *[other] { $line }번째 줄에 이 버전이 모르는 항목이 있습니다. Pitwall을 업데이트하거나 파일을 열어 고치세요.
    }
flow-problem-newerFile = 더 새로운 버전에서 만든 파일입니다. Pitwall을 업데이트하세요.
flow-has-problems = 고칠 문제가 있습니다. 흐름을 열어 확인하세요.
flow-query-unreadable = 쿼리 파일을 읽지 못했습니다. 파일을 열어 고치세요.

## 실행 확인

flow-confirm-title = ‘{ $name }’ 흐름을 실행합니다
flow-confirm-writes = DB를 바꾸는 단계가 있어 실행할 때마다 확인합니다.
flow-confirm-command = 처음 보는 내용이거나 지난번과 달라졌습니다. 확인한 뒤 실행하세요.
flow-confirm-unsaved = 저장한 내용으로 실행합니다. 먼저 저장하세요.
flow-content = 실행할 내용
flow-run-now = 실행
flow-inputs-changed = 입력값이 바뀌어 실행할 내용을 다시 확인하고 있습니다
flow-input-invalid = 입력값을 확인하세요
flow-plan-failed = 실행할 내용을 확인하지 못했습니다
flow-plan-changed = 확인하는 동안 내용이 바뀌었습니다. 다시 확인하세요.
# $list: 목록이 오는 곳
flow-plan-batch = { $list } 항목마다 한 번씩 실행합니다.
flow-plan-once = 한 번 실행합니다.
# $count: 행 수
flow-plan-expect-each = 항목마다 { $count }행이 바뀌어야 합니다. 다르면 이 단계의 변경을 모두 되돌립니다.
flow-plan-expect = { $count }행이 바뀌어야 합니다. 다르면 이 단계의 변경을 모두 되돌립니다.
flow-plan-expect-none = 바뀔 행 수를 정하지 않았습니다. 몇 행이 바뀌어도 저장됩니다.
flow-plan-params = 매개변수에 들어갈 값
# $condition: 조건
flow-plan-when = { $condition }일 때만 실행합니다.
# $count: 다시 하는 횟수
flow-plan-retry = 실패하면 { $count }번까지 다시 실행합니다.
flow-plan-folder = 폴더
flow-plan-profile = 프로필
flow-plan-env = 환경 변수
flow-plan-env-files = 환경 변수 파일
flow-plan-runs = 실제로 실행되는 내용
flow-plan-stdin = 표준 입력
flow-plan-show = 보여 줄 값
flow-plan-download = 실행하기 전에 패키지를 내려받을 수 있습니다.
flow-plan-secret = 비밀 값으로 보이는 글이 그대로 들어 있습니다.
flow-plan-values = 입력값

## 실행 보기

# $state: waiting, running, done, skipped, failed, stopped, asking, unknown
flow-state =
    { $state ->
        [running] 실행 중
        [connecting] 연결 중
        [done] 완료
        [skipped] 건너뜀
        [failed] 실패
        [stopped] 중지됨
        [asking] 확인 대기
        [unknown] 결과를 알 수 없음
       *[waiting] 대기
    }
flow-result = 결과
flow-log = 로그
flow-back = 편집으로 돌아가기
flow-show-run = 실행 보기
flow-rows-read = { $count }행
flow-rows-changed = { $count }행 변경
flow-exit = 종료 코드 { $code }
flow-tries = { $count }번 실행
# 다시 하는 단계가 도는 동안. $count: 몇 번째인가
flow-attempt = { $count }번째 시도
# 연결을 기다리는 SSH 단계. $time: 연결 시간 제한이나 다시 연결하기까지의 시간. $ran: 앞 시도에서 명령이 돌았으면 true
flow-phase-connecting =
    { $ran ->
        [true] 다시 연결하는 중입니다. 앞 시도에서 명령이 실행되었습니다. { $time } 안에 연결되지 않으면 중지합니다.
       *[false] 명령은 아직 실행되지 않았습니다. { $time } 안에 연결되지 않으면 중지합니다.
    }
flow-phase-prompt = 로그인 창의 답을 기다립니다. 답을 기다리는 시간은 연결 시간 제한에 넣지 않습니다.
flow-phase-retryWait =
    { $ran ->
        [true] 연결하지 못했습니다. { $time } 뒤 다시 연결합니다. 앞 시도에서 명령이 실행되었습니다.
       *[false] 연결하지 못했습니다. { $time } 뒤 다시 연결합니다. 명령은 아직 실행되지 않았습니다.
    }
flow-seconds = { $count }초
flow-minutes = { $count }분
flow-change-connect-limit = 연결 시간 제한 바꾸기…
# $name: 원격 호스트의 이름
flow-connect-limit-no-host = 원격 호스트 ‘{ $name }’의 설정을 열지 못했습니다
flow-db-user = DB 사용자: { $user }
flow-not-undone = 앞서 끝난 단계는 되돌리지 않습니다.
flow-reason-timedOut = 시간 제한이 지났습니다.
flow-reason-refused = 확인 단계에서 중지했습니다.
flow-reason-unanswered = 제한 시간 안에 답하지 않아 중지했습니다.
flow-reason-changed = 실행하는 동안 흐름이나 흐름이 쓰는 파일이 바뀌어 중지했습니다.
flow-reason-exited =
    { $code ->
        [none] 명령이 신호를 받아 중간에 종료되었습니다.
       *[other] 명령이 실패했습니다(종료 코드 { $code }).
    }
flow-reason-connection = DB에 연결하지 못했습니다. 연결 설정을 확인하세요.
flow-reason-server =
    { $ran ->
        [true] 마지막 시도는 원격 호스트에 연결하지 못했습니다. 앞 시도에서 명령이 실행되었습니다.
       *[false] 원격 호스트에 연결하지 못했습니다. 명령은 실행되지 않았습니다.
    }
# $time: flow-seconds 나 flow-minutes
flow-reason-connectTimedOut =
    { $ran ->
        [true] 마지막 시도는 { $time } 안에 원격 호스트에 연결하지 못했습니다. 앞 시도에서 명령이 실행되었습니다. 원격 호스트가 켜져 있는지와 네트워크를 확인하세요. 연결이 원래 오래 걸리는 호스트라면 연결 시간 제한을 늘리세요.
       *[false] { $time } 안에 원격 호스트에 연결하지 못했습니다. 명령은 실행되지 않았습니다. 원격 호스트가 켜져 있는지와 네트워크를 확인하세요. 연결이 원래 오래 걸리는 호스트라면 연결 시간 제한을 늘리세요.
    }
flow-reason-notStarted = 연결하기 전에 중지했습니다. 명령은 실행되지 않았습니다.
flow-reason-mayStillRun = 실행하는 동안 연결이 끊겼습니다. 명령이 원격 호스트에서 아직 실행 중일 수 있습니다. 다시 실행하기 전에 원격 호스트에서 확인하세요.
flow-reason-commitUnknown = 변경을 저장하는 동안 연결이 끊겼습니다. 저장되었을 수 있습니다. 다시 실행하기 전에 DB에서 확인하세요.
flow-reason-rowsDiffer =
    { $got ->
        [none] 바뀐 행 수를 확인할 수 없어 이 단계의 변경을 모두 되돌렸습니다. { $expected }행이 바뀌어야 합니다.
       *[other] { $expected }행이 바뀌어야 하는데 { $got }행이 바뀌어, 이 단계의 변경을 모두 되돌렸습니다.
    }
flow-reason-item = { $item }번째 항목:
flow-memory = 결과는 앱을 켜 둔 동안만 볼 수 있습니다.
flow-no-result = 표시할 결과가 없습니다
flow-result-cut = 앞부분만 표시합니다.
flow-run-gone = 이 실행의 내용은 더 볼 수 없습니다
flow-ended = ‘{ $name }’ 실행이 끝났습니다
flow-unknown = ‘{ $name }’ 실행의 결과를 알 수 없습니다
flow-failed = ‘{ $name }’ 실행에 실패했습니다

## 확인 단계와 명령에 넘길 값

flow-ask-title = ‘{ $name }’의 확인 단계
flow-ask-left = { $time } 뒤 자동으로 중지
flow-ask-proceed = 계속
flow-ask-stop = 여기서 중지
flow-ask-open = 내용 보기
flow-ask-waiting = ‘{ $name }’ 흐름이 확인을 기다립니다
flow-ask-gone = 흐름이 바뀌거나 끝나 확인 창을 닫았습니다
flow-filled-title = 명령에 넘길 값을 확인하세요
flow-filled = 에이전트가 실행한 흐름입니다. 앞 단계의 결과가 들어간 명령은 실행하기 전에 확인합니다.
flow-allow-once = 이번만 허용
flow-deny = 거부
flow-waiting-open = 프로젝트 열기

## 쿼리와 매개변수

flow-save-query = 쿼리로 저장…
flow-save-query-title = 쿼리 저장
flow-save-query-hint = 콘솔과 흐름에서 함께 씁니다.
flow-save-query-failed = 쿼리를 저장하지 못했습니다
flow-values-title = 매개변수 값
flow-values-hint = 값은 SQL 문장에 끼워 넣지 않고 따로 보냅니다.
flow-value-null = NULL

## 에이전트용 DB 사용자

flow-agent-user = 에이전트용 DB 사용자
flow-agent-on = 에이전트와 흐름의 읽기에 다른 사용자 사용
flow-agent-hint = 읽기 권한만 있는 사용자를 권합니다. 이 사용자로 연결하지 못하면 읽기가 실패하고, 연결의 원래 사용자로 다시 시도하지 않습니다.
flow-agent-user-name = 사용자
flow-agent-password = 비밀번호
flow-agent-kept = 키체인에 저장됨
flow-agent-no-password = 저장한 비밀번호가 없습니다
flow-agent-example = 사용자를 만드는 SQL 예시
flow-agent-copy = 복사
flow-agent-test = 이 사용자로 연결 테스트
flow-agent-testing = 연결 확인 중
flow-agent-ok = 연결했습니다. 쓰기 권한은 없습니다.
flow-agent-unknown = 연결했습니다. 권한은 확인하지 못했습니다.
# $rights: 권한 목록
flow-agent-can-write = 이 사용자는 쓰기 권한이 있습니다: { $rights }
flow-agent-save = 사용자 저장
flow-agent-save-failed = 에이전트용 DB 사용자를 저장하지 못했습니다
flow-agent-gone = 에이전트용 DB 사용자 파일이 없어졌습니다. 지금은 에이전트가 연결의 원래 사용자로 읽습니다.
flow-agent-off-title = 에이전트용 DB 사용자를 끌까요?
flow-agent-off-body = 끄면 에이전트와 흐름이 다시 연결의 원래 사용자(‘{ $user }’)로 읽습니다. 원래 사용자의 권한이 더 넓을 수 있습니다.
flow-agent-off = 끄기
flow-agent-after-save = 연결을 저장한 뒤에 설정할 수 있습니다.

## 승인 창

flow-approval-graph = 흐름의 변경
flow-mark =
    { $mark ->
        [added] 추가
        [removed] 삭제
       *[changed] 변경
    }

## 다른 흐름과 SSH 명령

flow-flow = 흐름
flow-other-flows = 다른 흐름
flow-timeout-ssh = 예: 30s, 5m. 비우면 60초입니다.
flow-host = 원격 호스트
flow-host-production = { $name } (운영 서버)
flow-script = 스크립트
flow-script-hint = 값은 인수로 넘기고 스크립트에서 "$1", "$2"로 읽으세요.
flow-script-here = 스크립트 직접 입력
flow-call-hint = 이 흐름의 단계도 실행하기 전에 모두 함께 확인합니다.
flow-open-flow = 흐름 열기
flow-run-host = 원격 호스트: { $host }
flow-run-inside = 이 흐름의 단계
flow-plan-production = 운영 서버
flow-plan-calls = 다른 흐름을 실행합니다. 그 흐름의 단계가 아래에 이어집니다.
flow-value-output = { $step }: { $field }

## 이어서 실행

flow-resume = 이어서 실행…
flow-restart = 처음부터 실행…
flow-resume-title = ‘{ $name }’ 흐름을 이어서 실행합니다
flow-resume-from = ‘{ $step }’ 단계부터 실행합니다.
flow-resume-kept = 다시 실행하지 않는 단계
flow-resume-kept-age = { $minutes }분 전 실행의 결과를 그대로 씁니다. 그동안 바뀐 데이터는 반영되지 않습니다.
flow-resume-kept-step = 앞 실행의 결과입니다. 다시 실행하지 않았습니다.
flow-resume-changed = 앞 실행 뒤에 바뀐 단계가 { $count }개 있습니다. 아래에 ‘바뀜’으로 표시했습니다.
flow-resume-changed-mark = 바뀜
flow-resume-checked = ‘{ $step }’ 단계가 실행되지 않은 것을 확인했습니다
flow-resume-checked-hint = 연결이 끊겨 결과를 알 수 없습니다. 이미 실행되었다면 두 번 실행하게 됩니다. 원격 호스트나 DB에서 먼저 확인하세요.
flow-resume-blocked = 이어서 실행할 수 없습니다
flow-resume-done-changed = 끝난 단계가 바뀌었습니다: { $steps }. 앞 실행의 결과를 쓸 수 없으니 처음부터 실행하세요.
flow-resume-gone = 앞 실행의 결과가 남아 있지 않습니다. 처음부터 실행하세요.
flow-resume-go = 이어서 실행
flow-resume-removed = 앞 실행 뒤에 지워진 단계: { $steps }
flow-resume-cannot-run = 지금 흐름을 실행할 수 없습니다. 편집기에서 문제를 고친 뒤 다시 시도하세요.
flow-resume-quoted = ‘{ $name }’
flow-resume-values = 앞 실행의 결과로 들어갈 값
flow-resume-value-hidden = 비밀 이름의 환경 변수에 들어가 숨겼습니다({ $length }자)
flow-resume-value-length = 전체 { $length }자
flow-resume-value-cut = 전체 { $length }자 가운데 앞 { $shown }자
flow-resume-value-more = 펼치기
flow-resume-value-less = 접기

## 긴 확인 창

flow-below = 아래에 내용이 더 있습니다. 끝까지 확인해야 허용할 수 있습니다.
flow-show-below = 아래 내용 보기
flow-pick-input = 입력값 ‘{ $name }’
