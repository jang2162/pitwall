### DB 연결 편집 다이얼로그(apps/desktop/src/db/connection, 14-m3-plan.md M3-14): 일반 · SSH 터널 · SSL · 옵션 탭, 저장 위치,
### [연결 테스트].

## 액션(액션 찾기에 보이는 이름).

action-db-connection-add = DB 연결 추가
action-db-connection-edit = DB 연결 편집

## 제목 · 불러오기.

db-conn-title-new = 새 DB 연결
db-conn-title-edit = 연결 편집: { $name }
db-conn-loading = 불러오는 중…
db-conn-load-failed = 연결 설정을 불러오지 못했습니다: { $message }
db-conn-not-found = 연결을 찾을 수 없습니다: ‘{ $id }’. 설정 파일이 삭제되었거나 다른 워크트리의 연결입니다.
db-conn-invalid = 설정 파일이 올바르지 않습니다. 파일을 직접 수정하세요: { $message }
db-conn-config-problem = 프로젝트 설정을 불러오지 못했습니다: { $problem }

## 탭.

db-conn-tab-general = 일반
db-conn-tab-ssh = SSH 터널
db-conn-tab-ssl = SSL
db-conn-tab-options = 옵션

## 일반 탭.

db-conn-field-id = 연결 ID
db-conn-field-id-hint = 파일 이름으로 사용하며 저장한 뒤에는 변경할 수 없습니다
db-conn-field-name = 이름
db-conn-field-driver = 드라이버
db-conn-driver = { $driver ->
    [postgres] PostgreSQL
    [mysql] MySQL / MariaDB
    [sqlite] SQLite
    [redis] Redis
   *[other] { $driver }
}
db-conn-field-host = 호스트
db-conn-field-host-tunnel = SSH 서버에서 접속할 호스트 이름
db-conn-field-port = 포트
db-conn-field-port-default = 기본 { $port }
db-conn-field-database = 데이터베이스
db-conn-field-database-redis = DB 번호
db-conn-field-user = 사용자
db-conn-field-path = 파일
db-conn-field-path-hint = 상대 경로는 프로젝트 기준입니다
db-conn-required = 필수 항목입니다: { $field }

## 비밀번호 — 값은 키체인에만 넣고(`db.secret.set`) 설정 파일 · 화면 상태에 두지 않는다.

db-conn-password = 비밀번호
db-conn-password-source-none = 없음
db-conn-password-source-keychain = 키체인
db-conn-password-source-env = 환경 변수
db-conn-password-stored = 저장됨. 변경하려면 새로 입력하세요.
db-conn-password-missing = 저장된 비밀번호가 없습니다
db-conn-password-target-changed = 저장한 뒤 연결 대상(호스트, 포트, 사용자, 터널, TLS)이 변경되어 비밀번호를 사용하지 않습니다. 다시 입력하세요.
db-conn-password-unavailable = 키체인이 잠겨 있거나 사용할 수 없습니다
db-conn-password-after-approval = 연결을 승인한 뒤 저장된 비밀번호를 확인합니다
db-conn-password-untrusted = 프로젝트를 신뢰해야 비밀번호를 저장하고 연결을 테스트할 수 있습니다
db-conn-password-hint = 키체인에만 저장됩니다
db-conn-env-variable = 변수 이름
db-conn-env-hint = 프로젝트의 런타임 환경에서 읽습니다. 처음 연결할 때와 대상이 변경되면 승인을 요청합니다.
db-conn-state-problem = 승인 기록을 읽지 못해 모든 승인을 다시 요청합니다. 기록 파일을 수정하거나 삭제하세요: { $problem }

## SSH 터널 탭.

db-conn-ssh-use = SSH 터널 사용
db-conn-ssh-host = SSH 서버
db-conn-ssh-pick = ~/.ssh/config의 호스트
db-conn-ssh-direct = 직접 입력
db-conn-ssh-direct-placeholder = ssh://[user@]host[:port]
db-conn-ssh-no-hosts = ~/.ssh/config에 호스트가 없습니다. 직접 입력하세요.
db-conn-ssh-untrusted = 프로젝트를 신뢰해야 ~/.ssh/config의 호스트 목록을 볼 수 있습니다
db-conn-ssh-hint = 시스템 ssh의 설정(~/.ssh/config, 에이전트, ProxyJump, known_hosts)을 그대로 사용합니다. 처음 연결할 때 승인을 요청합니다.

## SSL 탭.

db-conn-ssl-mode = sslmode
db-conn-ssl-auto = 자동(이 컴퓨터는 disable, 그 외에는 verify-full)
db-conn-ssl-unverified = 서버 인증서를 검증하지 않습니다
db-conn-ssl-plaintext = 암호화하지 않습니다(평문)
db-conn-ssl-unsupported = { $driver } 드라이버에서 지원하지 않습니다: { $mode }
db-conn-ssl-unsupported-mysql-verify-ca = 이 드라이버는 이름 검증만 생략할 수 없습니다. verify-full을 사용하세요.
db-conn-ssl-unsupported-chosen = 이 드라이버에서 지원하지 않는 sslmode입니다. 다른 값을 선택하세요.
db-conn-ssl-followed = 호스트에 맞춰 sslmode가 변경되었습니다: { $from } → { $to }
db-conn-ssl-rootcert = CA 인증서
db-conn-ssl-cert = 클라이언트 인증서
db-conn-ssl-key = 클라이언트 키
db-conn-ssl-path-hint = 상대 경로는 프로젝트 기준입니다. 처음 연결할 때 승인을 요청합니다.

## 옵션 탭.

db-conn-read-only = 읽기 전용
db-conn-read-only-hint = 조회만 실행할 수 있습니다
db-conn-production = 프로덕션
db-conn-production-hint = 빨간색으로 표시하고, 조회가 아닌 문장은 실행하기 전에 확인합니다
db-conn-color = 색
db-conn-color-none = 없음
db-conn-color-tag = { $tag ->
    [red] 빨강
    [orange] 주황
    [yellow] 노랑
    [green] 초록
    [blue] 파랑
    [purple] 보라
    [gray] 회색
   *[other] { $tag }
}
db-conn-connect-timeout = 연결 제한 시간(초)
db-conn-connect-timeout-hint = 1 ~ 600초. 비워 두면 10초

## 저장 위치.

db-conn-location = 저장 위치
db-conn-location-shared = 공유(.pitwall/db/{ $id }.toml, 커밋됨)
db-conn-location-local = 개인(.pitwall/db/{ $id }.local.toml, 커밋 안 됨)
db-conn-location-local-hint = 두 파일이 모두 있으면 개인 파일의 값이 우선합니다

## 단추 · 결과.

db-conn-test = 연결 테스트
db-conn-testing = 테스트 중…
db-conn-save = 저장
db-conn-saving = 저장 중…
db-conn-cancel = 취소
db-conn-test-ok = 연결했습니다(서버 { $version })
db-conn-test-ok-no-version = 연결했습니다
db-conn-test-tls = { $tls ->
    [verified] TLS 사용, 서버 인증서 검증됨
    [unverified] TLS 사용, 서버 인증서 검증 안 함
    [plaintext] 암호화 안 함(평문)
   *[other] 파일 DB(TLS 없음)
}
db-conn-test-failed = 연결하지 못했습니다: { $message }
db-conn-test-secret = 비밀번호를 입력하고 다시 테스트하세요
db-conn-test-approval = 연결하기 전에 승인이 필요합니다({ $kind ->
    [env] 환경 변수
    [file] 프로젝트 밖 파일
    [tunnel] SSH 터널
   *[other] 인증서 파일
}). 저장한 뒤 연결할 때 승인을 요청합니다.

## 서버 인증서 검증 실패(10-ui.md §2.5) — 탐색기의 연결 행과 연결 테스트 결과.

# $problem: 드라이버가 인증서를 거절한 까닭. macOS · Windows 의 검증기는 「아직 유효하지 않음」 도 만료로 낸다.
db-conn-tls-problem = { $problem ->
    [unknownIssuer] 신뢰할 수 없는 서버 인증서입니다. 발급한 CA가 이 컴퓨터의 신뢰 목록에 없습니다.
    [nameMismatch] 서버 인증서와 호스트 이름이 다릅니다
    [expired] 서버 인증서가 만료되었거나 아직 유효하지 않습니다
    [notYetValid] 서버 인증서가 아직 유효하지 않습니다
    [revoked] 서버 인증서가 폐기되었습니다
    [validityTooLong] 서버 인증서의 유효 기간이 이 컴퓨터의 제한보다 깁니다
    [wrongPurpose] 서버용 인증서가 아닙니다
   *[other] 서버 인증서가 거절되었습니다
}
# $problem: 드라이버가 인증서를 거절한 까닭
db-conn-tls-problem-hint = { $problem ->
    [unknownIssuer] SSL 탭의 ‘CA 인증서’에 CA를 지정하세요. 또는 검증 없이 암호화만 사용하세요(require).
    [nameMismatch] 인증서에 있는 호스트 이름으로 연결하세요. 또는 검증 없이 암호화만 사용하세요(require).
    [expired] 이 컴퓨터의 시계를 확인하고 인증서를 새로 발급받으세요. 또는 검증 없이 암호화만 사용하세요(require).
    [notYetValid] 이 컴퓨터의 시계와 인증서의 시작일을 확인하세요. 또는 검증 없이 암호화만 사용하세요(require).
    [revoked] 키가 유출되었을 수 있습니다. 서버 관리자에게 새 인증서를 요청하세요.
    [validityTooLong] 유효 기간이 더 짧은 인증서를 발급받으세요(macOS는 최대 825일). CA를 지정해도 해결되지 않습니다. 또는 검증 없이 암호화만 사용하세요(require).
    [wrongPurpose] CA가 아니고 서버 인증 용도(serverAuth)가 있는 인증서를 발급받으세요. 이 인증서를 CA로 지정해도 해결되지 않습니다. 또는 검증 없이 암호화만 사용하세요(require).
   *[other] 서버 인증서를 교체하세요. 또는 검증 없이 암호화만 사용하세요(require).
}
db-conn-tls-details = 자세히
db-conn-tls-edit = 연결 편집
db-conn-tls-open-ssl = SSL 탭 열기
db-conn-tls-use-require = 검증 없이 암호화만 사용(require)
# 탐색기의 좁은 행(기본 폭 260px)에서 쓰는 같은 단추 — 전체 뜻은 확인 창이 말한다.
db-conn-tls-use-require-short = 검증 없이 연결…
db-conn-tls-require-note = require를 사용하면 서버 인증서를 확인하지 않아 가짜 서버에 연결되어도 알 수 없습니다.
db-conn-tls-require-mismatch = 인증서의 이름이 다릅니다. 의도한 서버가 아닐 수 있습니다.
# $name: 연결 이름
db-conn-tls-require-title = ‘{ $name }’ 연결에서 인증서 검증을 끌까요?
db-conn-tls-require-body = 이 연결의 sslmode를 require로 저장하고 다시 연결합니다. 암호화는 유지되지만 가짜 서버에 연결되어도 알 수 없습니다. 다시 검증하려면 연결 편집에서 verify-full을 선택하세요.
# $place: 어느 설정 파일인가, $file: 파일 이름
db-conn-tls-require-file = { $place ->
    [local] 저장 파일: .pitwall/db/{ $file }(개인, 커밋 안 됨)
    [personalProject] 저장 파일: 개인 설정 폴더의 db/{ $file }(저장소 밖)
   *[shared] 저장 파일: .pitwall/db/{ $file }(공유)
}
# 확인 창의 위험 표시(그림)의 이름.
db-conn-tls-require-danger = 연결의 보안이 낮아집니다
db-conn-tls-require-shared = 공유 파일입니다. 커밋하면 팀 전체가 서버 인증서를 확인하지 않게 됩니다.
db-conn-tls-require-confirm = 저장하고 연결
# $name: 연결 이름
db-conn-tls-require-changed = 연결 설정이 변경되어 저장하지 않았습니다: ‘{ $name }’
db-conn-tls-require-changed-body = 연결 설정을 확인하고 다시 시도하세요.
# $message: 오류 글
db-conn-tls-require-failed = sslmode를 저장하지 못했습니다: { $message }

db-conn-save-failed = 저장하지 못했습니다: { $message }
db-conn-secret-failed = 설정은 저장했지만 비밀번호는 저장하지 못했습니다: { $message }

## 에이전트용 표지 기억(16-m5-plan 결정 M5-D37 — M5-17b). 한 번 프로덕션 · 읽기 전용이었던 대상은 앱을 다시 켜도 기억한다.

db-conn-marks-title = 에이전트용 보호 기록
db-conn-marks-remembered = { $marks ->
    [both] 에이전트는 이 연결의 대상을 프로덕션, 읽기 전용으로 취급합니다. 설정에서 표시를 끄거나 앱을 다시 시작해도 유지됩니다.
    [readOnly] 에이전트는 이 연결의 대상을 읽기 전용으로 취급합니다. 설정에서 표시를 끄거나 앱을 다시 시작해도 유지됩니다.
   *[production] 에이전트는 이 연결의 대상을 프로덕션으로 취급합니다. 설정에서 표시를 끄거나 앱을 다시 시작해도 유지됩니다.
}
db-conn-marks-configured = 저장된 연결 설정에 아직 표시가 켜져 있어 해제해도 다시 기록됩니다. 먼저 옵션에서 표시를 끄고 저장하세요.
db-conn-marks-forget = 보호 해제…
db-conn-marks-confirm-title = ‘{ $name }’ 대상의 보호를 해제할까요?
db-conn-marks-confirm-body = 모든 프로젝트에서 해제되며, 같은 서버를 가리키는 다른 연결에도 적용됩니다. 이후 연결 설정에 표시가 없으면 에이전트가 승인 한 번으로 이 대상을 열 수 있습니다. 대상이 더 이상 프로덕션이나 읽기 전용이 아닐 때만 해제하세요.
db-conn-marks-confirm = 해제
db-conn-marks-forgotten = 보호를 해제했습니다. 이제 연결 설정의 표시만 적용됩니다.
db-conn-marks-forgotten-again = 저장된 설정에 표시가 켜져 있어 다시 기록되었습니다
db-conn-marks-failed = 보호를 해제하지 못했습니다: { $message }
