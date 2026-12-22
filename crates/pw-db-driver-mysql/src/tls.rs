//! MySQL TLS(결정 M3-D10): `sslmode` 의 계획(`pw_db_driver::TlsPlan`)을 `mysql_async` 의 `SslOpts` 로 옮긴다.
//!
//! - **루트는 OS 신뢰 저장소뿐이다.** `mysql_async` 의 `rustls-tls` 기능은 `webpki-roots` 를 늘 링크하지만 내장 루트를 늘 끄고
//!   (`disable_built_in_roots`) [`RootSource`] 가 준 루트(기본은 `rustls-native-certs` 가 읽은 OS 루트)와 설정의 `root_cert` 만 넣는다.
//!   OS 의 폐기 확인 · 기업 정책은 보지 않는다 — `mysql_async` 가 verifier 를 받지 않는다(14 「M3 에서 하지 않는 것」).
//! - **TLS 이름은 설정의 DB 호스트다** — 터널로 `127.0.0.1:<로컬 포트>` 에 붙어도 `with_danger_tls_hostname_override` 로 그 이름을 쓴다.
//! - `require` · `prefer` · `allow` 는 인증서를 검증하지 않는다(`accept_invalid_certs`). 그래도 `mysql_async` 는 CA 파일을 읽으므로
//!   틀린 파일이면 이때도 붙지 못한다. 그 오류가 난 뒤에 [`LocalFailure`] 가 어느 파일인지 가린다(서버 인증서의 문제가 아니다).
//! - **`verify-ca`(사슬만)는 받지 않는다**([`SSL_MODES`]). `mysql_async` 0.37 의 「이름 검증 건너뛰기」(`skip_domain_validation`)는
//!   rustls 오류의 글에서 `NotValidForName` 을 찾는데 rustls 0.23 의 글(`certificate not valid for name …`)에는 그 낱말이 없어 이름이
//!   틀리면 늘 거절한다 — 고르면 말없이 `verify-full` 이 된다. 받지 않는 값을 다른 값으로 바꿔 붙지 않으므로(`TlsPlan::new`) 연결 편집
//!   다이얼로그(M3-14)가 고를 수 없게 지원 목록에서 뺀다. 인증서가 내민 이름으로 다시 붙는 우회는 그 이름이 rustls 오류의 `Debug`
//!   글로만 오므로 쓰지 않는다.

use std::io;
use std::path::Path;
use std::sync::Arc;

use mysql_async::{ClientIdentity, DriverError, Error, IoError, SslOpts};
use pw_db_driver::TlsPlan;
use pw_db_driver::tls::{TlsFile, client_pair_error, file_error, local_reason};
use pw_db_types::{DbError, DbErrorKind, SslMode, Target, TlsSettings};
use rustls::pki_types::pem::{self, PemObject};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs1KeyDer};
use rustls::{ClientConfig, RootCertStore};

/// 이 드라이버가 받는 `sslmode` — `verify-ca` 를 뺀 전부(머리 주석).
pub const SSL_MODES: [SslMode; 5] = [
    SslMode::Disable,
    SslMode::Allow,
    SslMode::Prefer,
    SslMode::Require,
    SslMode::VerifyFull,
];

/// 설정의 TLS 계획. `verify-ca` 는 까닭과 대안을 실어 거절한다 — 붙어 보기 전이다.
pub(crate) fn plan(settings: &TlsSettings, target: &Target) -> Result<TlsPlan, DbError> {
    if settings.mode == SslMode::VerifyCa && matches!(target, Target::Network { .. }) {
        return Err(DbError::new(
            DbErrorKind::Invalid,
            "the MySQL driver does not support sslmode verify-ca (mysql_async cannot skip only the name check) \
             — use verify-full, or make the certificate name match the host",
        ));
    }
    TlsPlan::new(settings, target, &SSL_MODES)
}

/// OS 루트(DER)를 주는 자리. 기본은 [`native_roots`]. 시험은 시험 CA 를 더한 공급자를 넣는다(`MysqlDriver::with_root_source`).
pub type RootSource = Arc<dyn Fn() -> Result<Vec<Vec<u8>>, String> + Send + Sync>;

/// OS 신뢰 저장소의 루트 가운데 webpki 가 신뢰 앵커로 읽는 것만. 읽지 못하는 항목 하나가 연결 전체를 막지 않게 거른다 —
/// `mysql_async` 는 루트 하나라도 넣지 못하면 연결을 실패시킨다.
pub fn native_roots() -> Result<Vec<Vec<u8>>, String> {
    let loaded = rustls_native_certs::load_native_certs();
    let mut store = RootCertStore::empty();
    let roots: Vec<Vec<u8>> = loaded
        .certs
        .into_iter()
        .filter(|cert| store.add(cert.clone()).is_ok())
        .map(|cert| cert.as_ref().to_vec())
        .collect();
    if roots.is_empty() {
        let why = loaded.errors.first().map(ToString::to_string);
        return Err(format!(
            "no usable root certificates in the OS trust store{}",
            why.map(|w| format!(": {w}")).unwrap_or_default()
        ));
    }
    Ok(roots)
}

/// `mysql_async` 의 오류 가운데 이 컴퓨터의 TLS 파일에서 났을 수 있는 것. 그 글은 어느 파일인지 말하지 않고, 인증서 파일이 틀린 것은
/// 서버 인증서의 오류와 같은 꼴이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LocalFailure {
    /// 읽은 파일로 TLS 설정을 만들지 못했다.
    Setup,
    /// 파일을 읽지 못했거나, 네트워크 오류다 — `mysql_async` 는 둘을 같은 꼴로 낸다.
    Io(io::ErrorKind, Option<i32>),
}

impl LocalFailure {
    pub(crate) fn of(error: &Error) -> Option<Self> {
        match error {
            Error::Io(IoError::Tls(_)) | Error::Driver(DriverError::NoKeyFound) => {
                Some(Self::Setup)
            }
            Error::Io(IoError::Io(e)) => Some(Self::Io(e.kind(), e.raw_os_error())),
            _ => None,
        }
    }

    /// 그 오류가 난 파일을 다시 읽어 가린다. 지금은 문제가 없으면 `None` — 부른 쪽이 `mysql_async` 의 글로 알린다. 붙는 것을 막는
    /// 검사가 아니다: `mysql_async` 가 파일을 읽는 때(서버가 TLS 를 한다고 한 뒤)와 받는 꼴은 그쪽이 정한다. 블로킹이다.
    pub(crate) fn name_file(self, settings: &TlsSettings) -> Option<DbError> {
        match self {
            Self::Setup => check_files(settings).err(),
            Self::Io(kind, code) => files(settings).find_map(|(file, path)| {
                let e = std::fs::read(path).err()?;
                ((e.kind(), e.raw_os_error()) == (kind, code)).then(|| file_error(file, path, e))
            }),
        }
    }
}

/// `mysql_async` 가 읽는 차례의 파일들. 클라이언트 인증서가 반쪽만 있으면 `ssl_opts` 가 먼저 거절한다.
fn files(settings: &TlsSettings) -> impl Iterator<Item = (TlsFile, &Path)> {
    [
        (TlsFile::Ca, &settings.root_cert),
        (TlsFile::ClientCertificate, &settings.client_cert),
        (TlsFile::ClientKey, &settings.client_key),
    ]
    .into_iter()
    .filter_map(|(file, path)| Some((file, path.as_deref()?)))
}

/// 파일들을 `mysql_async`(`load_root_certs` · `ClientIdentity::load` · `build_tls_connector`)와 같은 규칙으로 다시 읽어 틀린 것을
/// 찾는다. CA 는 PEM 이 없으면 DER 로, 클라이언트 인증서 · 키는 UTF-8 이 아니면 DER 로 읽는다. 빈 CA 파일은 그쪽이 받으므로 틀린
/// 것이 아니다.
fn check_files(settings: &TlsSettings) -> Result<(), DbError> {
    let read = |file, path: &Path| std::fs::read(path).map_err(|e| file_error(file, path, e));
    if let Some(path) = &settings.root_cert {
        let bad = |why: String| file_error(TlsFile::Ca, path, why);
        let data = read(TlsFile::Ca, path)?;
        let mut certs = pem_certs(&data).map_err(|e| bad(e.to_string()))?;
        if certs.is_empty() && !data.is_empty() {
            certs.push(CertificateDer::from(data));
        }
        let mut store = RootCertStore::empty();
        for cert in certs {
            store.add(cert).map_err(|e| bad(local_reason(&e)))?;
        }
    }
    let (Some(cert), Some(key)) = (&settings.client_cert, &settings.client_key) else {
        return Ok(());
    };
    let bad_cert = |why: String| file_error(TlsFile::ClientCertificate, cert, why);
    let bad_key = |why: String| file_error(TlsFile::ClientKey, key, why);
    let data = read(TlsFile::ClientCertificate, cert)?;
    let chain = if std::str::from_utf8(&data).is_err() {
        vec![CertificateDer::from(data)]
    } else {
        pem_certs(&data).map_err(|e| bad_cert(e.to_string()))?
    };
    let data = read(TlsFile::ClientKey, key)?;
    let private = if std::str::from_utf8(&data).is_err() {
        PrivateKeyDer::Pkcs1(PrivatePkcs1KeyDer::from(data))
    } else {
        PrivateKeyDer::from_pem_slice(&data).map_err(|e| match e {
            pem::Error::NoItemsFound => bad_key("no private key in the file".to_owned()),
            e => bad_key(e.to_string()),
        })?
    };
    ClientConfig::builder()
        .with_root_certificates(RootCertStore::empty())
        .with_client_auth_cert(chain, private)
        .map(|_| ())
        .map_err(|e| match &e {
            rustls::Error::NoCertificatesPresented => {
                bad_cert("no certificate in the file".to_owned())
            }
            rustls::Error::InvalidCertificate(_) => bad_cert(local_reason(&e)),
            // 공급자가 키를 읽지 못한 것(rustls 의 `load_private_key`).
            rustls::Error::General(why) => bad_key(why.clone()),
            _ => client_pair_error(cert, key, &e),
        })
}

fn pem_certs(data: &[u8]) -> Result<Vec<CertificateDer<'static>>, pem::Error> {
    CertificateDer::pem_slice_iter(data).collect()
}

/// TLS 로 붙을 때의 `SslOpts`. `tls_name` 은 이름 검증 · SNI 에 쓸 이름(설정의 DB 호스트).
pub(crate) fn ssl_opts(
    plan: &TlsPlan,
    settings: &TlsSettings,
    os_roots: Vec<Vec<u8>>,
    tls_name: String,
) -> Result<SslOpts, DbError> {
    let mut roots: Vec<_> = os_roots.into_iter().map(Into::into).collect();
    if let Some(path) = &settings.root_cert {
        roots.push(path.clone().into());
    }
    let identity = match (&settings.client_cert, &settings.client_key) {
        (Some(cert), Some(key)) => {
            Some(ClientIdentity::new(cert.clone().into(), key.clone().into()))
        }
        (None, None) => None,
        _ => {
            return Err(DbError::new(
                DbErrorKind::Invalid,
                "a client certificate needs both the certificate and the key",
            ));
        }
    };
    Ok(SslOpts::default()
        .with_disable_built_in_roots(true)
        .with_root_certs(roots)
        .with_client_identity(identity)
        .with_danger_accept_invalid_certs(!plan.verify_chain)
        .with_danger_tls_hostname_override(Some(tls_name)))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use pw_db_types::{SocketTarget, SslMode, Target};

    use super::*;

    fn tunnelled() -> Target {
        Target::Network {
            host: "db.internal".into(),
            port: 3306,
            connect_to: Some(SocketTarget {
                host: "127.0.0.1".into(),
                port: 50_123,
            }),
        }
    }

    /// 14-m3-plan.md M3-07 ⑥ 의 구성 시험: TLS 를 쓰는 어느 `sslmode` 에서나 내장 루트가 꺼져 있고, 루트는 공급자가 준 것뿐이며,
    /// TLS 이름은 터널이 아니라 설정의 DB 호스트다. `disable` 은 TLS 를 시도하지 않고(`TlsAttempt::Never` — 드라이버가 `SslOpts` 를
    /// 만들지 않는다), `allow` · `prefer` 는 TLS 쪽 시도에 이 `SslOpts` 를 쓴다.
    #[test]
    fn every_mode_turns_the_built_in_roots_off_and_uses_only_the_supplied_roots() {
        let supplied = vec![b"root one".to_vec(), b"root two".to_vec()];
        let expected =
            SslOpts::default().with_root_certs(supplied.iter().cloned().map(Into::into).collect());
        for mode in SSL_MODES {
            let plan = TlsPlan::new(&TlsSettings::mode(mode), &tunnelled(), &SSL_MODES).unwrap();
            let name = plan.server_name.clone().unwrap();
            let opts = ssl_opts(&plan, &TlsSettings::mode(mode), supplied.clone(), name).unwrap();
            assert!(opts.disable_built_in_roots(), "{mode:?}");
            assert_eq!(opts.root_certs(), expected.root_certs(), "{mode:?}");
            assert_eq!(
                opts.tls_hostname_override(),
                Some("db.internal"),
                "{mode:?}"
            );
            assert_eq!(opts.accept_invalid_certs(), !plan.verify_chain, "{mode:?}");
            assert!(!opts.skip_domain_validation(), "{mode:?}");
        }
    }

    #[test]
    fn a_configured_ca_is_added_after_the_os_roots_and_half_an_identity_is_refused() {
        let mut settings = TlsSettings::mode(SslMode::VerifyFull);
        settings.root_cert = Some(PathBuf::from("/etc/pitwall/ca.pem"));
        let plan = TlsPlan::new(&settings, &tunnelled(), &SSL_MODES).unwrap();
        let opts = ssl_opts(&plan, &settings, vec![b"os".to_vec()], "db.internal".into()).unwrap();
        let expected = SslOpts::default().with_root_certs(vec![
            b"os".to_vec().into(),
            PathBuf::from("/etc/pitwall/ca.pem").into(),
        ]);
        assert_eq!(opts.root_certs(), expected.root_certs());

        settings.client_cert = Some(PathBuf::from("/etc/pitwall/client.pem"));
        let half = ssl_opts(&plan, &settings, vec![], "db.internal".into());
        assert_eq!(half.unwrap_err().kind, DbErrorKind::Invalid);
    }

    #[test]
    fn verify_ca_is_refused_rather_than_turned_into_verify_full() {
        let refused = plan(&TlsSettings::mode(SslMode::VerifyCa), &tunnelled()).unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Invalid);
        assert!(
            refused.message.contains("verify-full"),
            "the refusal names the alternative: {refused}"
        );
        for mode in SSL_MODES {
            assert!(
                plan(&TlsSettings::mode(mode), &tunnelled()).is_ok(),
                "{mode:?}"
            );
        }
    }
}
