//! 드라이버 오류. 실행 스트림의 `error` 항목(M3-05)이 그대로 싣는다 — 비밀 값을 메시지에 넣지 않는다.

use std::fmt;

use serde::{Deserialize, Serialize};

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbError {
    pub kind: DbErrorKind,
    /// Human-readable text (may be the server's message as is).
    pub message: String,
    /// The server's error code (PG SQLSTATE `25006`, MySQL error number `1792`, etc.).
    pub code: Option<String>,
    /// True only when the server or driver rolled back the whole transaction — the pipeline (M3-05) sets the session
    /// state to idle and tells the person (e.g. a write inside a manual SQLite transaction was cancelled). Missing
    /// means false.
    #[serde(default)]
    pub rolled_back: bool,
    /// Why the server certificate was refused, when a TLS error is a certificate check (`kind` is `tls`). The window
    /// turns it into the reason and the way out (10-ui.md §2.5, the database explorer's certificate failure row).
    /// Missing means not a certificate check (or a driver that does not tell).
    #[serde(default)]
    pub tls_problem: Option<TlsProblem>,
}

/// Why the server certificate failed verification (`sslmode` `verify-ca` · `verify-full`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum TlsProblem {
    /// The CA that issued it is not in this computer's trust store nor the connection's `sslrootcert` (a self-signed
    /// or private CA).
    UnknownIssuer,
    /// It is not valid for the configured host name.
    NameMismatch,
    /// It has expired. The macOS and Windows verifiers also report a certificate that is not valid yet this way.
    Expired,
    /// It is not valid yet.
    NotYetValid,
    /// It was revoked. The key may have leaked, so the window does not offer to connect without verifying.
    Revoked,
    /// Its validity period is longer than the OS allows (macOS refuses such a certificate even when its CA is trusted).
    ValidityTooLong,
    /// It was not issued for a server: a CA certificate used as the server certificate (`openssl req -x509` makes one by
    /// default), or one without the server authentication usage where the verifier asks for it (macOS). Setting it as
    /// the connection's `sslrootcert` does not help.
    WrongPurpose,
    /// Refused for another reason (bad signature, encoding …). `message` holds the only explanation.
    Other,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum DbErrorKind {
    /// Could not reach the server (name resolution · TCP · tunnel).
    Connect,
    /// Authentication failed.
    Auth,
    /// TLS negotiation or certificate verification failed.
    Tls,
    /// A budget (connect · response · idle timeout) was exceeded.
    Timeout,
    /// Cancelled (including SQLite's `interrupted`).
    Cancelled,
    /// Gave up waiting for a lock (SQLite `busy`).
    Busy,
    /// A write was refused on a read-only transaction or connection (PG 25006 · MySQL 1792 · SQLite `readonly`).
    ReadOnly,
    /// A feature the driver does not support (a trait method whose capability flag is off).
    Unsupported,
    /// The server refused the statement (syntax · constraint · permission, etc.). `code` holds the server's code.
    Server,
    /// The connection was lost. It reconnects only when the person asks for it (decision M3-D13).
    Disconnected,
    /// The request was wrong (`fetch` without a cursor, an unknown savepoint, etc.).
    Invalid,
}

impl DbError {
    pub fn new(kind: DbErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            code: None,
            rolled_back: false,
            tls_problem: None,
        }
    }

    /// 서버 인증서 검증이 실패했다(`kind` 는 `Tls`).
    pub fn with_tls_problem(mut self, problem: TlsProblem) -> Self {
        self.tls_problem = Some(problem);
        self
    }

    /// 이 오류와 함께 트랜잭션 전체가 되돌려졌다.
    pub fn with_rolled_back(mut self) -> Self {
        self.rolled_back = true;
        self
    }

    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }

    pub fn unsupported(what: &str) -> Self {
        Self::new(
            DbErrorKind::Unsupported,
            format!("{what} is not supported by this driver"),
        )
    }

    pub fn cancelled() -> Self {
        Self::new(DbErrorKind::Cancelled, "cancelled")
    }

    pub fn timeout(what: &str) -> Self {
        Self::new(DbErrorKind::Timeout, format!("{what} timed out"))
    }
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.code {
            Some(code) => write!(f, "{} ({code})", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for DbError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolled_back_is_camel_case_and_defaults_to_false() {
        let error = DbError::new(DbErrorKind::Cancelled, "interrupted").with_rolled_back();
        assert_eq!(serde_json::to_value(&error).unwrap()["rolledBack"], true);
        let old: DbError =
            serde_json::from_str(r#"{"kind":"server","message":"x","code":null}"#).unwrap();
        assert!(!old.rolled_back);
        assert_eq!(old.tls_problem, None);
    }

    #[test]
    fn the_tls_problem_is_camel_case() {
        let error = DbError::new(DbErrorKind::Tls, "x").with_tls_problem(TlsProblem::UnknownIssuer);
        assert_eq!(
            serde_json::to_value(&error).unwrap()["tlsProblem"],
            "unknownIssuer"
        );
    }
}
