//! 실제 링크의 포워더(`LinkForwarder`)가 옮긴 바이트를 포워딩 목록의 수치로 넘긴다(19-v1-plan V1-07 리뷰 F2). 같은 프로세스의
//! Relay(`pw_link::serve`)에 메모리 전송으로 붙은 `pw_link::RemoteHost` 를 쓴다 — SSH 는 거치지 않는다.

use std::sync::atomic::AtomicU64;

use pw_link::{Pairing, PairingTable, RelayIdentity, RelayParts};
use pw_rpc::Role;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_link_forwarder_counts_the_bytes_it_carries() {
    let relay_key = Arc::new(DeviceKey::generate().unwrap());
    let desktop_key = Arc::new(DeviceKey::generate().unwrap());
    let parts = RelayParts::new(
        Arc::new(RelayIdentity {
            key: Arc::clone(&relay_key),
            versions: versions(),
        }),
        PairingTable::new(vec![Pairing {
            key: desktop_key.public(),
            role: Role::Owner,
            name: "mac".into(),
        }]),
        Arc::new(pw_core::LocalHost::new("relay")) as Arc<dyn pw_core::Host>,
        LinkLimits::default(),
    );
    let (transport, acceptor) = pw_link::transport::memory(1 << 20);
    tokio::spawn(async move {
        while let Some(stream) = acceptor.accept().await {
            let parts = parts.clone();
            tokio::spawn(async move {
                let _ = pw_link::serve(stream, &parts).await;
            });
        }
    });
    let remote = Arc::new(RemoteHost::new(
        "mini",
        Arc::new(transport) as Arc<dyn pw_link::Transport>,
        Arc::new(pw_link::DesktopIdentity {
            key: desktop_key,
            versions: versions(),
        }),
        pw_link::Expect::Machine(relay_key.id()),
        LinkLimits::default(),
    ));
    remote.attach().await.unwrap();

    // 그 머신의 루프백 echo 서버(포워딩 대상).
    let echo = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = echo.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = echo.accept().await {
            tokio::spawn(async move {
                let (mut r, mut w) = socket.split();
                let _ = tokio::io::copy(&mut r, &mut w).await;
            });
        }
    });
    let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut client = tokio::net::TcpStream::connect(local.local_addr().unwrap())
        .await
        .unwrap();
    let (accepted, _) = local.accept().await.unwrap();

    let bytes = Arc::new(AtomicU64::new(0));
    let forwarder = LinkForwarder(Arc::downgrade(&remote));
    let carried = tokio::spawn(crate::Forwarder::carry(
        &forwarder,
        accepted,
        pw_link::forward::ForwardTo::new("127.0.0.1", port),
        Arc::clone(&bytes),
    ));
    client.write_all(b"hello").await.unwrap();
    let mut got = [0u8; 5];
    tokio::time::timeout(Duration::from_secs(10), client.read_exact(&mut got))
        .await
        .expect("no answer")
        .unwrap();
    assert_eq!(&got, b"hello");
    drop(client);
    tokio::time::timeout(Duration::from_secs(10), carried)
        .await
        .expect("the forward did not end")
        .unwrap()
        .unwrap();
    assert_eq!(bytes.load(Ordering::SeqCst), 10);
}
