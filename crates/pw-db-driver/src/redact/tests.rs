use std::sync::Arc;

use pw_db_types::{DbErrorKind, RiskGrade, Secret};
use pw_redact::MASK;

use super::*;
use crate::fake::{FakeDriver, FakeResponse};

fn spec(password: &str) -> ConnectionSpec {
    let mut spec = FakeDriver::spec();
    spec.password = Some(Secret::new(password));
    spec
}

async fn connect_error(fake: &Arc<FakeDriver>, password: &str, message: &str) -> String {
    fake.fail_connect(DbError::new(DbErrorKind::Auth, message));
    let guarded = guard(Arc::clone(fake) as Arc<dyn DbDriver>);
    match guarded.connect(spec(password)).await {
        Ok(_) => panic!("the fake was told to fail"),
        Err(e) => e.message,
    }
}

/// 완료 기준(V1-19): 비밀번호를 되풀이하는 드라이버 오류가 가려져 나온다 — 글자 그대로 · 퍼센트 인코딩(대소문자 16진) · `+` 공백
/// 꼴 모두. 감싸지 않은 드라이버는 그대로 싣는다(이 시험이 가리기를 보고 있다는 대조).
#[tokio::test]
async fn a_driver_error_that_repeats_the_password_comes_out_masked() {
    let password = "s3cret pass/word!";
    let cases = [
        format!("password authentication failed for password \"{password}\""),
        "cannot connect to redis://:s3cret%20pass%2Fword%21@db:6379".to_owned(),
        "cannot connect to redis://:s3cret+pass%2fword!@db:6379".to_owned(),
    ];
    for message in &cases {
        let fake = Arc::new(FakeDriver::new());
        let shown = connect_error(&fake, password, message).await;
        assert!(shown.contains(MASK), "{shown}");
        for piece in ["s3cret", "pass%2", "pass/word", "pass/"] {
            assert!(!shown.contains(piece), "{piece} in {shown}");
        }
        // 대조: 감싸지 않으면 그대로다.
        fake.fail_connect(DbError::new(DbErrorKind::Auth, message.clone()));
        let raw = match fake.connect(spec(password)).await {
            Ok(_) => panic!("the fake was told to fail"),
            Err(e) => e.message,
        };
        assert_eq!(&raw, message);
    }
}

/// 연결을 연 뒤의 오류(문장 실행)도, 연결 테스트도 같은 비밀로 가린다.
#[tokio::test]
async fn errors_after_connecting_and_of_the_connection_test_are_masked_too() {
    let password = "hunter2-long";
    let fake = Arc::new(FakeDriver::new());
    fake.respond(
        "ALTER",
        FakeResponse::error(DbError::new(
            DbErrorKind::Server,
            format!("syntax error at or near \"{password}\""),
        )),
    );
    let guarded = guard(Arc::clone(&fake) as Arc<dyn DbDriver>);
    let DbConnection::Sql(mut conn) = guarded.connect(spec(password)).await.unwrap().connection
    else {
        panic!("the fake is an sql driver");
    };
    let failed = match conn
        .execute(ExecuteRequest::new(
            format!("ALTER USER me PASSWORD '{password}'"),
            RiskGrade::Write,
        ))
        .await
    {
        Err(e) => e,
        Ok(_) => match conn.fetch(FetchLimit::FIRST_SCREEN).await {
            Err(e) => e,
            Ok(_) => panic!("the fake was told to fail"),
        },
    };
    assert!(!failed.message.contains(password), "{}", failed.message);
    assert!(failed.message.contains(MASK), "{}", failed.message);
    let _ = conn.close().await;

    fake.fail_connect(DbError::new(
        DbErrorKind::Auth,
        format!("bad password {password}"),
    ));
    let tested = guarded.test(spec(password)).await.unwrap_err();
    assert_eq!(tested.message, format!("bad password {MASK}"));
}

/// 짧은 비밀(6글자 미만 — `.http` 의 규칙과 같다)과 비밀이 없는 연결은 문장을 바꾸지 않는다. 코드 · 종류도 그대로다.
#[tokio::test]
async fn short_secrets_and_connections_without_one_keep_the_message() {
    let fake = Arc::new(FakeDriver::new());
    let message = "password authentication failed for user \"dev\" (password dev1)";
    assert_eq!(connect_error(&fake, "dev1", message).await, message);

    fake.fail_connect(DbError::new(DbErrorKind::Auth, message));
    let guarded = guard(Arc::clone(&fake) as Arc<dyn DbDriver>);
    let e = match guarded.connect(FakeDriver::spec()).await {
        Ok(_) => panic!("the fake was told to fail"),
        Err(e) => e,
    };
    assert_eq!(e.message, message);
    assert_eq!(e.kind, DbErrorKind::Auth);
}
