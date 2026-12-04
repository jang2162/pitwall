use std::sync::Arc;

use pw_db_types::{DbErrorKind, RiskGrade, Secret};
use pw_redact::MASK;

use super::*;
use crate::fake::kv::FakeKvDriver;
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

/// 감싸개가 메서드마다 가린다(리뷰 권고 1) — 행을 읽는 중의 오류(`fetch`)와 KV 명령(`command`)의 오류. 트레이트에 메서드가 늘어
/// 감싸개가 빠뜨리면 그 메서드의 오류는 가려지지 않는다.
#[tokio::test]
async fn a_fetch_error_and_a_kv_command_error_are_masked() {
    let password = "fetch-and-command-secret";
    let fake = Arc::new(FakeDriver::new());
    fake.respond(
        "SELECT",
        FakeResponse::rows(10).failing_after(
            2,
            DbError::new(DbErrorKind::Server, format!("lost after {password}")),
        ),
    );
    let guarded = guard(Arc::clone(&fake) as Arc<dyn DbDriver>);
    let DbConnection::Sql(mut conn) = guarded.connect(spec(password)).await.unwrap().connection
    else {
        panic!("the fake is an sql driver");
    };
    conn.execute(ExecuteRequest::new("SELECT 1", RiskGrade::Read))
        .await
        .unwrap();
    let mut failed = None;
    for _ in 0..4 {
        if let Err(e) = conn.fetch(FetchLimit::rows(1)).await {
            failed = Some(e);
            break;
        }
    }
    let failed = failed.expect("the fetch fails after two rows");
    assert_eq!(failed.message, format!("lost after {MASK}"));
    let _ = conn.close().await;

    let kv = Arc::new(FakeKvDriver::new());
    kv.fail_commands(Some(DbError::new(
        DbErrorKind::Server,
        format!("ERR AUTH {password} rejected"),
    )));
    let guarded = guard(Arc::clone(&kv) as Arc<dyn DbDriver>);
    let mut kv_spec = FakeKvDriver::spec(0);
    kv_spec.password = Some(Secret::new(password));
    let DbConnection::Kv(mut conn) = guarded.connect(kv_spec).await.unwrap().connection else {
        panic!("the fake is a kv driver");
    };
    let failed = conn.command(vec!["PING".into()]).await.unwrap_err();
    assert_eq!(failed.message, format!("ERR AUTH {MASK} rejected"));
}
