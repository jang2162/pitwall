//! DB 없이 도는 TLS 시험의 가짜 서버 — 그 자리에서 만든 인증서를 내밀고 악수까지만 한다. 드라이버가 자기 프로토콜로 TLS 를 시작하게
//! 하는 앞말([`Preamble`])만 흉내 내므로, 드라이버의 `connect` 를 끝까지 지나 `DbError.tls_problem` 이 실리는지 본다.
//!
//! 인증서를 시험마다 만드는 까닭: 유효 기간이 시험의 대상이고, macOS 의 신뢰 평가는 유효 기간이 긴 인증서를 다른 오류보다 먼저
//! 거절해 저장소에 둔 100년짜리 인증서로는 갈래를 볼 수 없다.

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use base64::Engine;
use pw_db_types::{ConnectionSpec, DbErrorKind, SocketTarget, SslMode, Target, TlsProblem};
use rcgen::{BasicConstraints, CertificateParams, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair};
use time::{Duration, OffsetDateTime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::crypto::ring;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};

use crate::DbDriver;

/// 서버 인증서의 이름.
pub const SERVER_NAME: &str = "db.pitwall.test";

/// TLS 악수 전에 그 DB 의 프로토콜이 주고받는 것.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Preamble {
    /// `SSLRequest`(8 바이트)를 받고 `S`.
    Postgres,
    /// 서버 핸드셰이크 v10(`CLIENT_SSL`)을 보내고 `SSLRequest` 패킷을 받는다.
    Mysql,
    /// 없다 — 처음부터 TLS 다.
    None,
}

/// 시험 CA.
pub struct Authority {
    issuer: Issuer<'static, KeyPair>,
    der: CertificateDer<'static>,
}

/// CA 가 서명한 서버 인증서(이름은 [`SERVER_NAME`])와 키.
pub struct Issued {
    cert: CertificateDer<'static>,
    key: Vec<u8>,
}

impl Default for Authority {
    fn default() -> Self {
        Self::new()
    }
}

impl Authority {
    pub fn new() -> Self {
        let mut params = params(&[], -1, 300);
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "Pitwall fake TLS CA");
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![rcgen::KeyUsagePurpose::KeyCertSign];
        let key = KeyPair::generate().unwrap();
        let der = params.self_signed(&key).unwrap().der().clone();
        Self {
            issuer: Issuer::new(params, key),
            der,
        }
    }

    /// CA 인증서를 PEM 파일로 쓴다(`sslrootcert`).
    pub fn write_pem(&self, path: &Path) {
        std::fs::write(path, pem("CERTIFICATE", &self.der)).unwrap();
    }

    /// 지금부터 `from` 일 뒤에 시작해 `until` 일 뒤에 끝나는 서버 인증서.
    pub fn issue(&self, from: i64, until: i64) -> Issued {
        let mut params = params(&[SERVER_NAME.to_owned()], from, until);
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, SERVER_NAME);
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.key_usages = vec![rcgen::KeyUsagePurpose::DigitalSignature];
        let key = KeyPair::generate().unwrap();
        Issued {
            cert: params.signed_by(&key, &self.issuer).unwrap().der().clone(),
            key: key.serialize_der(),
        }
    }
}

impl Issued {
    /// 자기가 서명한 1년짜리 서버 인증서. `ca` 는 CA 표시, `server_auth` 는 서버 인증 용도 — `(true, false)` 가 `openssl req -x509`
    /// 의 기본값이다.
    pub fn self_signed(ca: bool, server_auth: bool) -> Self {
        let mut params = params(&[SERVER_NAME.to_owned()], -1, 365);
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, SERVER_NAME);
        params.is_ca = if ca {
            IsCa::Ca(BasicConstraints::Unconstrained)
        } else {
            IsCa::ExplicitNoCa
        };
        if server_auth {
            params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        }
        let key = KeyPair::generate().unwrap();
        Self {
            cert: params.self_signed(&key).unwrap().der().clone(),
            key: key.serialize_der(),
        }
    }

    /// 인증서와 키를 PEM 파일로 쓴다(클라이언트 인증서 시험의 `sslcert` · `sslkey`).
    pub fn write_pem(&self, cert: &Path, key: &Path) {
        std::fs::write(cert, pem("CERTIFICATE", &self.cert)).unwrap();
        std::fs::write(key, pem("PRIVATE KEY", &self.key)).unwrap();
    }
}

fn params(names: &[String], from: i64, until: i64) -> CertificateParams {
    let mut params = CertificateParams::new(names).unwrap();
    params.distinguished_name = rcgen::DistinguishedName::new();
    let now = OffsetDateTime::now_utc();
    params.not_before = now + Duration::days(from);
    params.not_after = now + Duration::days(until);
    params
}

fn pem(label: &str, der: &[u8]) -> String {
    let body = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|line| std::str::from_utf8(line).unwrap())
        .collect();
    format!(
        "-----BEGIN {label}-----\n{}\n-----END {label}-----\n",
        lines.join("\n")
    )
}

/// 127.0.0.1 의 빈 포트에서 그 인증서로 TLS 를 받는다. 악수가 끝나면(또는 드라이버가 거절하면) 연결을 닫는다.
pub async fn serve(preamble: Preamble, issued: &Issued) -> SocketAddr {
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(issued.key.clone()));
    let config = ServerConfig::builder_with_provider(Arc::new(ring::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![issued.cert.clone()], key)
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                if speak(preamble, &mut client).await.is_ok() {
                    let _ = acceptor.accept(client).await;
                }
            });
        }
    });
    address
}

async fn speak(preamble: Preamble, client: &mut TcpStream) -> std::io::Result<()> {
    match preamble {
        Preamble::Postgres => {
            client.read_exact(&mut [0_u8; 8]).await?;
            client.write_all(b"S").await
        }
        Preamble::Mysql => {
            client.write_all(&mysql_greeting(CLIENT_SSL)).await?;
            // `SSLRequest`: 머리 4 + 능력 4 · 최대 패킷 4 · 문자 집합 1 · 채움 23.
            client.read_exact(&mut [0_u8; 36]).await.map(|_| ())
        }
        Preamble::None => Ok(()),
    }
}

const CLIENT_SSL: u32 = 0x0800;

/// 서버 핸드셰이크 v10. 능력은 `PROTOCOL_41` · `TRANSACTIONS` · `SECURE_CONNECTION` · `PLUGIN_AUTH` 와 `extra`.
fn mysql_greeting(extra: u32) -> Vec<u8> {
    let capabilities: u32 = 0x0200 | 0x2000 | 0x8000 | 0x0008_0000 | extra;
    let [low0, low1, high0, high1] = capabilities.to_le_bytes();
    let mut payload = vec![10];
    payload.extend_from_slice(b"8.4.6\0");
    payload.extend_from_slice(&1_u32.to_le_bytes());
    payload.extend_from_slice(b"12345678\0");
    payload.extend_from_slice(&[low0, low1, 45, 2, 0, high0, high1, 21]);
    payload.extend_from_slice(&[0; 10]);
    payload.extend_from_slice(b"123456789012\0");
    payload.extend_from_slice(b"caching_sha2_password\0");
    mysql_packet(0, &payload)
}

fn mysql_packet(sequence: u8, payload: &[u8]) -> Vec<u8> {
    let mut packet = (payload.len() as u32).to_le_bytes()[..3].to_vec();
    packet.push(sequence);
    packet.extend_from_slice(payload);
    packet
}

/// TLS 를 못 하는 MySQL. 누구든 들이고, 드라이버가 붙으며 묻는 값(`SELECT …` 한 행)에만 답한다 — 평문으로 붙는 것까지 본다.
pub async fn serve_mysql_without_tls() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            tokio::spawn(answer_mysql(client));
        }
    });
    address
}

async fn answer_mysql(mut client: TcpStream) -> std::io::Result<()> {
    const OK: [u8; 7] = [0, 0, 0, 2, 0, 0, 0];
    const EOF: [u8; 5] = [0xfe, 0, 0, 2, 0];
    const COM_QUERY: u8 = 3;
    client.write_all(&mysql_greeting(0)).await?;
    // 로그인. 비밀번호는 보지 않는다.
    let (sequence, _) = read_mysql_packet(&mut client).await?;
    client.write_all(&mysql_packet(sequence + 1, &OK)).await?;
    loop {
        let (_, command) = read_mysql_packet(&mut client).await?;
        let query = match command.split_first() {
            Some((&COM_QUERY, query)) => String::from_utf8_lossy(query).into_owned(),
            _ => return Ok(()),
        };
        let Some(columns) = query.strip_prefix("SELECT ") else {
            client.write_all(&mysql_packet(1, &OK)).await?;
            continue;
        };
        let values: Vec<&str> = columns
            .split(',')
            .map(|column| match column.trim() {
                "VERSION()" => "8.4.6",
                "@@max_allowed_packet" => "16777216",
                "@@wait_timeout" => "28800",
                _ => "1",
            })
            .collect();
        let mut packets = vec![vec![values.len() as u8]];
        packets.extend(values.iter().map(|_| mysql_text_column()));
        packets.push(EOF.to_vec());
        packets.push(values.iter().flat_map(|value| mysql_text(value)).collect());
        packets.push(EOF.to_vec());
        for (sequence, payload) in (1..).zip(&packets) {
            client.write_all(&mysql_packet(sequence, payload)).await?;
        }
    }
}

async fn read_mysql_packet(client: &mut TcpStream) -> std::io::Result<(u8, Vec<u8>)> {
    let mut header = [0_u8; 4];
    client.read_exact(&mut header).await?;
    let length = u32::from_le_bytes([header[0], header[1], header[2], 0]);
    let mut payload = vec![0; length as usize];
    client.read_exact(&mut payload).await?;
    Ok((header[3], payload))
}

/// 길이를 앞에 단 짧은 글(251 바이트 미만).
fn mysql_text(text: &str) -> Vec<u8> {
    let mut bytes = vec![text.len() as u8];
    bytes.extend_from_slice(text.as_bytes());
    bytes
}

/// `VAR_STRING`(utf8mb4) 열 하나의 정의.
fn mysql_text_column() -> Vec<u8> {
    let mut column = ["def", "", "", "", "c", ""]
        .into_iter()
        .flat_map(mysql_text)
        .collect::<Vec<u8>>();
    column.extend_from_slice(&[12, 45, 0, 255, 0, 0, 0, 0xfd, 0, 0, 0, 0, 0]);
    column
}

/// 가짜 서버에 붙는 설정 — TCP 는 터널처럼 `address` 로, TLS 이름은 `host` 로.
pub fn spec(driver: &str, address: SocketAddr, host: &str, mode: SslMode) -> ConnectionSpec {
    let mut spec = ConnectionSpec::new(
        driver,
        Target::Network {
            host: host.into(),
            port: address.port(),
            connect_to: Some(SocketTarget {
                host: address.ip().to_string(),
                port: address.port(),
            }),
        },
    );
    spec.tls.mode = mode;
    spec.user = Some("pitwall".into());
    spec
}

async fn problem_of(driver: &dyn DbDriver, spec: ConnectionSpec) -> Option<TlsProblem> {
    let error = driver
        .connect(spec)
        .await
        .err()
        .expect("the certificate is refused");
    assert_eq!(error.kind, DbErrorKind::Tls, "{error}");
    error.tls_problem
}

/// OS 검증기(`rustls-platform-verifier`)가 아직 유효하지 않은 인증서에 내는 갈래. macOS 는 -67818(만료 — 실측), Windows 는
/// `CERT_E_EXPIRED` 로 유효 기간의 앞과 뒤를 가르지 않는다. Linux 는 webpki 라 가른다.
pub const OS_VERIFIER_NOT_YET_VALID: TlsProblem = if cfg!(target_os = "linux") {
    TlsProblem::NotYetValid
} else {
    TlsProblem::Expired
};

/// 드라이버의 `verify-full` 이 거절한 까닭이 갈래로 실리는가: 모르는 CA, 다른 이름, 아직 유효하지 않음(`not_yet_valid` — 검증기마다
/// 다르다). `dir` 은 CA 파일을 둘 빈 폴더다.
pub async fn assert_certificate_problems(
    driver: &dyn DbDriver,
    preamble: Preamble,
    dir: &Path,
    not_yet_valid: TlsProblem,
) {
    let authority = Authority::new();
    let ca = dir.join("ca.pem");
    authority.write_pem(&ca);
    let with_ca = |address, host| {
        let mut spec = spec(driver.id(), address, host, SslMode::VerifyFull);
        spec.tls.root_cert = Some(ca.clone());
        spec
    };
    let good = serve(preamble, &authority.issue(-1, 200)).await;
    let unknown = spec(driver.id(), good, SERVER_NAME, SslMode::VerifyFull);
    assert_eq!(
        problem_of(driver, unknown).await,
        Some(TlsProblem::UnknownIssuer)
    );
    assert_eq!(
        problem_of(driver, with_ca(good, "other.pitwall.test")).await,
        Some(TlsProblem::NameMismatch)
    );
    let future = serve(preamble, &authority.issue(30, 200)).await;
    assert_eq!(
        problem_of(driver, with_ca(future, SERVER_NAME)).await,
        Some(not_yet_valid)
    );
}

/// 자체 서명 인증서 하나를 그대로 내미는 서버. 서버용이 아닌 인증서(CA 표시가 있고 용도가 없는 `openssl req -x509` 의 기본값)는 CA 로
/// 지정하든 아니든 거절되고 그 까닭이 갈래로 실린다 — 화면이 CA 를 지정하라고 권하지 않게. 안내대로 다시 발급한 것은 지정하면 악수가
/// 끝난다. `usage_required` 는 CA 표시가 없어도 용도가 없으면 거절하는 검증기(macOS)인가다.
pub async fn assert_self_signed_certificates(
    driver: &dyn DbDriver,
    preamble: Preamble,
    dir: &Path,
    usage_required: bool,
) {
    let ca = dir.join("self.pem");
    let connect = async |issued: &Issued, trusted: bool| {
        issued.write_pem(&ca, &dir.join("self.key"));
        let address = serve(preamble, issued).await;
        let mut spec = spec(driver.id(), address, SERVER_NAME, SslMode::VerifyFull);
        spec.tls.root_cert = trusted.then(|| ca.clone());
        driver.connect(spec).await.err().unwrap()
    };
    let openssl_default = Issued::self_signed(true, false);
    for trusted in [false, true] {
        let error = connect(&openssl_default, trusted).await;
        assert_eq!(
            error.tls_problem,
            Some(TlsProblem::WrongPurpose),
            "trusted: {trusted}, {error}"
        );
    }
    let no_usage = connect(&Issued::self_signed(false, false), false).await;
    let expected = if usage_required {
        TlsProblem::WrongPurpose
    } else {
        TlsProblem::UnknownIssuer
    };
    assert_eq!(no_usage.tls_problem, Some(expected), "{no_usage}");

    let reissued = Issued::self_signed(false, true);
    let unknown = connect(&reissued, false).await;
    assert_eq!(
        unknown.tls_problem,
        Some(TlsProblem::UnknownIssuer),
        "{unknown}"
    );
    // 악수가 끝나면 가짜 서버가 끊는다 — 남는 오류는 TLS 의 것이 아니다.
    let accepted = connect(&reissued, true).await;
    assert_ne!(accepted.kind, DbErrorKind::Tls, "{accepted}");
}

/// macOS 의 OS 검증기를 쓰는 드라이버: 유효 기간이 10년인 인증서는 CA 를 지정해도 거절되고, 그 까닭이 갈래로 실린다.
#[cfg(target_os = "macos")]
pub async fn assert_long_validity_is_named(driver: &dyn DbDriver, preamble: Preamble, dir: &Path) {
    let authority = Authority::new();
    let ca = dir.join("ca.pem");
    authority.write_pem(&ca);
    let address = serve(preamble, &authority.issue(-1, 3650)).await;
    let mut spec = spec(driver.id(), address, SERVER_NAME, SslMode::VerifyFull);
    assert_eq!(
        problem_of(driver, spec.clone()).await,
        Some(TlsProblem::ValidityTooLong)
    );
    spec.tls.root_cert = Some(ca);
    assert_eq!(
        problem_of(driver, spec).await,
        Some(TlsProblem::ValidityTooLong)
    );
}
