//! `sslmode` 를 libpq 뜻대로 푼 TLS 계획(결정 M3-D10). TLS 라이브러리 · 루트 저장소는 드라이버 크레이트가 고른다 — 여기는
//! 드라이버 셋(PG · MySQL · Redis)이 같은 뜻으로 읽게 하는 표 하나다.
//!
//! - 무엇을 시도하는가: `disable` 은 평문만, `allow` 는 평문을 먼저(서버가 요구하면 TLS), `prefer` 는 TLS 를 먼저(안 되면
//!   평문), `require` · `verify-ca` · `verify-full` 은 TLS 만.
//! - 무엇을 검증하는가: `verify-ca` 는 사슬만, `verify-full` 은 사슬과 이름. 나머지는 검증하지 않는다(화면에 「서버 인증서를
//!   검증하지 않음」 — M3-19).
//! - TLS 이름은 늘 설정의 DB 호스트다 — 터널로 `127.0.0.1:<로컬 포트>` 에 붙어도 같다.
//! - 서버 인증서 검증이 실패하면 셋이 같은 갈래(`TlsProblem`)와 같은 글로 알린다([`certificate_error`]) — 창이 까닭과 풀 길
//!   (연결 편집 · `require` 로 바꾸기)을 보인다(10-ui.md §2.5 「서버 인증서 검증 실패」).

use std::error::Error as StdError;

use pw_db_types::{DbError, DbErrorKind, SslMode, Target, TlsProblem, TlsSettings, TlsStatus};
use rustls::CertificateError;

/// 무엇을 시도하는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlsAttempt {
    /// 평문만(`disable`).
    Never,
    /// 평문을 먼저, 서버가 거절하면 TLS(`allow`).
    PlainFirst,
    /// TLS 를 먼저, 서버가 TLS 를 못 하면 평문(`prefer`).
    TlsFirst,
    /// TLS 만(`require` · `verify-ca` · `verify-full`).
    Required,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsPlan {
    pub attempt: TlsAttempt,
    /// 인증서 사슬을 루트(OS 신뢰 저장소 + 설정의 `root_cert`)까지 검증한다.
    pub verify_chain: bool,
    /// 인증서의 이름이 [`TlsPlan::server_name`] 과 맞는지 본다.
    pub verify_name: bool,
    /// TLS 이름(SNI · 이름 검증). 설정의 DB 호스트. 파일 DB 는 `None`.
    pub server_name: Option<String>,
}

impl TlsPlan {
    /// 설정을 푼다. 드라이버가 받지 않는 `sslmode`(`supported` 밖)는 거절한다 — 받지 않는 값을 다른 값으로 바꿔 붙지 않는다.
    pub fn new(
        settings: &TlsSettings,
        target: &Target,
        supported: &[SslMode],
    ) -> Result<Self, DbError> {
        let server_name = match target {
            Target::Network { host, .. } => Some(host.clone()),
            Target::File { .. } => None,
        };
        if server_name.is_none() {
            return Ok(Self {
                attempt: TlsAttempt::Never,
                verify_chain: false,
                verify_name: false,
                server_name,
            });
        }
        if !supported.contains(&settings.mode) {
            return Err(DbError::new(
                DbErrorKind::Invalid,
                format!(
                    "sslmode {:?} is not supported by this driver",
                    settings.mode
                ),
            ));
        }
        let (attempt, verify_chain, verify_name) = match settings.mode {
            SslMode::Disable => (TlsAttempt::Never, false, false),
            SslMode::Allow => (TlsAttempt::PlainFirst, false, false),
            SslMode::Prefer => (TlsAttempt::TlsFirst, false, false),
            SslMode::Require => (TlsAttempt::Required, false, false),
            SslMode::VerifyCa => (TlsAttempt::Required, true, false),
            SslMode::VerifyFull => (TlsAttempt::Required, true, true),
        };
        Ok(Self {
            attempt,
            verify_chain,
            verify_name,
            server_name,
        })
    }

    /// 연결 결과의 TLS 상태. `used_tls` 는 실제로 TLS 로 붙었는지(`allow` · `prefer` 는 어느 쪽이든 될 수 있다).
    pub fn status(&self, used_tls: bool) -> TlsStatus {
        if self.server_name.is_none() {
            TlsStatus::NotApplicable
        } else if !used_tls {
            TlsStatus::Plaintext
        } else if self.verify_chain && self.verify_name {
            TlsStatus::Verified
        } else {
            TlsStatus::Unverified
        }
    }
}

/// 오류 사슬에서 rustls 오류를 찾는다. tokio-rustls 는 그것을 `io::Error` 에 싸서 돌려주는데, `io::Error::source` 는 싼 오류
/// 자신이 아니라 그 다음을 주므로 `io::Error` 는 `get_ref` 로 연다.
pub fn rustls_error<'a>(mut error: &'a (dyn StdError + 'static)) -> Option<&'a rustls::Error> {
    loop {
        if let Some(tls) = error.downcast_ref::<rustls::Error>() {
            return Some(tls);
        }
        if let Some(inner) = error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
        {
            error = inner;
            continue;
        }
        error = error.source()?;
    }
}

/// rustls 오류가 서버 인증서 검증 실패면 그 갈래.
///
/// macOS 의 OS 검증기(`rustls-platform-verifier` 0.7)는 신뢰 평가 오류 가운데 몇만 rustls 갈래로 옮기고(이름 · 사슬을 만들지
/// 못함 · 폐기) 나머지는 `Other` 에 Security 프레임워크의 글과 번호(`…: -67818`)를 실어 준다. 모르는 CA(스스로 서명한 CA)는
/// 「사슬을 만들지 못함」 이라 `UnknownIssuer` 로 온다(시험 CA 의 PG 로 실측 — `live_pg_tls_verify_full_trusts_only_the_given_roots`).
/// 만료 · 아직 유효하지 않음 · 사람이 불신으로 둔 인증서(errSecNotTrusted)는 `Other` 로 와서 그 번호로 가른다.
pub fn tls_problem(error: &rustls::Error) -> Option<TlsProblem> {
    let rustls::Error::InvalidCertificate(certificate) = error else {
        return None;
    };
    Some(match certificate {
        CertificateError::UnknownIssuer => TlsProblem::UnknownIssuer,
        CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
            TlsProblem::NameMismatch
        }
        CertificateError::Expired | CertificateError::ExpiredContext { .. } => TlsProblem::Expired,
        CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => {
            TlsProblem::NotYetValid
        }
        CertificateError::Revoked => TlsProblem::Revoked,
        CertificateError::Other(other) => apple_trust_problem(&other.to_string()),
        _ => TlsProblem::Other,
    })
}

/// macOS 신뢰 평가의 오류 번호(Security 프레임워크 `SecBase.h`)를 갈래로. 글의 끝이 `: <번호>` 다.
fn apple_trust_problem(text: &str) -> TlsProblem {
    let code = text.rsplit_once(": ").map(|(_, code)| code.trim());
    match code {
        // errSecNotTrusted
        Some("-67843") => TlsProblem::UnknownIssuer,
        // errSecCertificateExpired
        Some("-67818") => TlsProblem::Expired,
        // errSecCertificateNotValidYet
        Some("-67819") => TlsProblem::NotYetValid,
        // errSecHostNameMismatch
        Some("-67602") => TlsProblem::NameMismatch,
        _ => TlsProblem::Other,
    }
}

/// 서버 인증서 검증 실패의 [`DbError`] — 사람 말의 까닭 뒤에 rustls 의 글을 괄호로 붙인다. 화면은 `tls_problem` 으로 제 말의
/// 글과 풀 길을 보이고, 에이전트 · 로그는 이 글을 읽는다.
pub fn certificate_error(problem: TlsProblem, detail: &rustls::Error) -> DbError {
    let reason = match problem {
        TlsProblem::UnknownIssuer => {
            "the server certificate is not trusted: the CA that issued it is not in this computer's trust store \
             — set the CA certificate (sslrootcert), or use sslmode require to encrypt without verifying"
        }
        TlsProblem::NameMismatch => "the server certificate is not valid for the host name",
        TlsProblem::Expired => "the server certificate has expired",
        TlsProblem::NotYetValid => "the server certificate is not valid yet",
        TlsProblem::Revoked => "the server certificate has been revoked",
        TlsProblem::Other => "the server certificate was refused",
    };
    DbError::new(DbErrorKind::Tls, format!("{reason} ({detail})")).with_tls_problem(problem)
}

/// 오류 사슬에 서버 인증서 검증 실패가 있으면 그 [`DbError`].
pub fn certificate_error_in(error: &(dyn StdError + 'static)) -> Option<DbError> {
    let tls = rustls_error(error)?;
    Some(certificate_error(tls_problem(tls)?, tls))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use pw_db_types::SocketTarget;

    use super::*;

    fn tunnelled() -> Target {
        Target::Network {
            host: "db.internal".into(),
            port: 5432,
            connect_to: Some(SocketTarget {
                host: "127.0.0.1".into(),
                port: 50_123,
            }),
        }
    }

    #[test]
    fn modes_follow_libpq() {
        let table = [
            (
                SslMode::Disable,
                TlsAttempt::Never,
                false,
                false,
                TlsStatus::Plaintext,
            ),
            (
                SslMode::Allow,
                TlsAttempt::PlainFirst,
                false,
                false,
                TlsStatus::Unverified,
            ),
            (
                SslMode::Prefer,
                TlsAttempt::TlsFirst,
                false,
                false,
                TlsStatus::Unverified,
            ),
            (
                SslMode::Require,
                TlsAttempt::Required,
                false,
                false,
                TlsStatus::Unverified,
            ),
            (
                SslMode::VerifyCa,
                TlsAttempt::Required,
                true,
                false,
                TlsStatus::Unverified,
            ),
            (
                SslMode::VerifyFull,
                TlsAttempt::Required,
                true,
                true,
                TlsStatus::Verified,
            ),
        ];
        for (mode, attempt, chain, name, status) in table {
            let plan = TlsPlan::new(&TlsSettings::mode(mode), &tunnelled(), &SslMode::ALL).unwrap();
            assert_eq!(
                (plan.attempt, plan.verify_chain, plan.verify_name),
                (attempt, chain, name),
                "{mode:?}"
            );
            // 터널로 붙어도 TLS 이름은 설정의 DB 호스트다.
            assert_eq!(plan.server_name.as_deref(), Some("db.internal"));
            let used_tls = attempt != TlsAttempt::Never;
            assert_eq!(plan.status(used_tls), status, "{mode:?}");
            assert_eq!(plan.status(false), TlsStatus::Plaintext);
        }
    }

    #[test]
    fn unsupported_modes_are_refused_and_files_have_no_tls() {
        let redis = [SslMode::Disable, SslMode::Require, SslMode::VerifyFull];
        let refused = TlsPlan::new(&TlsSettings::mode(SslMode::Prefer), &tunnelled(), &redis);
        assert_eq!(refused.unwrap_err().kind, DbErrorKind::Invalid);

        let file = Target::File {
            path: PathBuf::from("/tmp/a.db"),
        };
        let plan = TlsPlan::new(&TlsSettings::mode(SslMode::VerifyFull), &file, &[]).unwrap();
        assert_eq!(plan.attempt, TlsAttempt::Never);
        assert_eq!(plan.status(false), TlsStatus::NotApplicable);
    }

    fn invalid(certificate: CertificateError) -> rustls::Error {
        rustls::Error::InvalidCertificate(certificate)
    }

    #[test]
    fn certificate_errors_pick_the_problem() {
        let other = |text: &str| {
            invalid(CertificateError::Other(rustls::OtherError(Arc::new(
                std::io::Error::other(text.to_owned()),
            ))))
        };
        let table = [
            (
                invalid(CertificateError::UnknownIssuer),
                TlsProblem::UnknownIssuer,
            ),
            (
                invalid(CertificateError::NotValidForName),
                TlsProblem::NameMismatch,
            ),
            (invalid(CertificateError::Expired), TlsProblem::Expired),
            (
                invalid(CertificateError::NotValidYet),
                TlsProblem::NotYetValid,
            ),
            (invalid(CertificateError::Revoked), TlsProblem::Revoked),
            (invalid(CertificateError::BadSignature), TlsProblem::Other),
            (
                other("“db” certificate is not trusted: -67843"),
                TlsProblem::UnknownIssuer,
            ),
            (
                other("“db” certificate has expired: -67818"),
                TlsProblem::Expired,
            ),
            (other("something else: -1"), TlsProblem::Other),
        ];
        for (error, problem) in table {
            assert_eq!(tls_problem(&error), Some(problem), "{error}");
        }
        assert_eq!(tls_problem(&rustls::Error::HandshakeNotComplete), None);
    }

    #[test]
    fn the_problem_is_found_inside_io_errors_and_named_once() {
        // tokio-rustls 가 싸 주는 꼴: io::Error(rustls::Error). 그 위를 또 다른 오류가 `source` 로 싸도 찾는다.
        #[derive(Debug)]
        struct Outer(std::io::Error);
        impl std::fmt::Display for Outer {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("error performing TLS handshake")
            }
        }
        impl StdError for Outer {
            fn source(&self) -> Option<&(dyn StdError + 'static)> {
                Some(&self.0)
            }
        }
        let io = || {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                invalid(CertificateError::UnknownIssuer),
            )
        };
        let error = certificate_error_in(&Outer(io())).unwrap();
        assert_eq!(error.kind, DbErrorKind::Tls);
        assert_eq!(error.tls_problem, Some(TlsProblem::UnknownIssuer));
        assert!(
            error
                .message
                .starts_with("the server certificate is not trusted")
                && error
                    .message
                    .ends_with("(invalid peer certificate: UnknownIssuer)"),
            "{error}"
        );
        assert!(certificate_error_in(&io()).is_some());
        assert!(certificate_error_in(&std::io::Error::other("reset")).is_none());
        let handshake = std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            rustls::Error::HandshakeNotComplete,
        );
        assert!(certificate_error_in(&handshake).is_none());
    }
}
