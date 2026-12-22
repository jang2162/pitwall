//! 서버 인증서를 OS 신뢰 저장소로 보는 검증기(PG · Redis, 결정 M3-D10). `rustls-platform-verifier` 의 판정을 그대로 따르고,
//! 거절의 까닭만 하나 더 가린다.
//!
//! macOS 의 신뢰 평가는 오류 하나만 내고 모르는 발급자가 인증서의 용도보다 먼저다. 그래서 서버용이 아닌 인증서(`openssl req -x509`
//! 의 기본값처럼 서버 인증 용도가 없는 것)는 「모르는 발급자」 로만 오는데, 그 말대로 CA 를 지정해도 이번에는 용도로 거절된다. 모르는
//! 발급자면 그 인증서를 믿는다고 치고 한 번 더 물어, 용도도 틀렸으면 그 오류를 낸다. 거절을 다른 거절로 바꿀 뿐 통과로 바꾸지 않는다.

use std::sync::Arc;

use pw_db_types::TlsProblem;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error, SignatureScheme};
use rustls_platform_verifier::Verifier;

use crate::tls::tls_problem;

/// OS 신뢰 저장소에 `extra_roots`(설정의 `sslrootcert`)를 더한 검증기. `extra_roots` 를 읽지 못하면 `InvalidCertificate` 다.
pub fn os_verifier(
    extra_roots: Vec<CertificateDer<'static>>,
    provider: Arc<CryptoProvider>,
) -> Result<Arc<dyn ServerCertVerifier>, Error> {
    Ok(Arc::new(OsVerifier {
        inner: Verifier::new_with_extra_roots(extra_roots, provider.clone())?,
        provider,
    }))
}

#[derive(Debug)]
struct OsVerifier {
    inner: Verifier,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for OsVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let verify = |verifier: &Verifier| {
            verifier.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)
        };
        verify(&self.inner).map_err(|refused| {
            if tls_problem(&refused) != Some(TlsProblem::UnknownIssuer) {
                return refused;
            }
            let itself = vec![end_entity.clone().into_owned()];
            Verifier::new_with_extra_roots(itself, self.provider.clone())
                .and_then(|trusting| verify(&trusting))
                .err()
                .filter(|error| tls_problem(error) == Some(TlsProblem::WrongPurpose))
                .unwrap_or(refused)
        })
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}
