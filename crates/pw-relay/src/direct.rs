//! 직접 연결 듣기를 데몬에 잇는다(18-m7-plan M7-24 ① ②): `[listen]` 이 고른 인터페이스 주소마다 QUIC 엔드포인트를 열어
//! [`Daemon::serve_direct`] 로 받고, [`crate::listen::RESCAN_EVERY`] 마다 인터페이스를 다시 읽어 맞춘다. LAN 주소에는 mDNS 광고를
//! 낸다(`crate::advertise`). `"all"` 이면 시작할 때 경고를 남긴다(Desktop 기기 화면도 [`ListenState`] 로 경고한다).
//!
//! 넘겨주기(19-v1-plan V1-08 · 18 G5): 더 높은 판이 `handover` 를 보내면([`Daemon::hand_over`]) 모든 엔드포인트를 닫고 광고를 걷고,
//! 그 포트가 정말 비었는지 본 뒤 답하고 끝난다 — 그 뒤로 다시 묶지 않는다. 그 포트를 쓰던 직접 연결 링크는 끊긴다(UDP 포트 하나에
//! 그 위의 QUIC 연결이 모두 실린다 — 포트를 놓으며 연결을 살릴 길이 없다). 소켓의 링크(SSH)는 이 루프와 무관하다.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use pw_link::quic::QuicListener;

use crate::daemon::Daemon;
use crate::listen::{self, Address, ListenConfig, ListenState, Listening};

/// 열린 엔드포인트 하나와 그 받기 태스크.
struct Open {
    listener: Arc<QuicListener>,
    task: tokio::task::JoinHandle<()>,
}

/// 넘겨주기에서 닫은 포트가 비기를 기다리는 상한(열린 QUIC 연결이 있으면 끝맺기 동안 소켓이 남는다).
pub const RELEASE_WAIT: Duration = Duration::from_secs(5);

/// 데몬이 끝날 때까지(또는 넘겨줄 때까지) 돈다. `scan` 은 인터페이스 주소를 읽는다(시험은 가짜를 넣는다).
pub async fn run(
    daemon: Daemon,
    config: ListenConfig,
    codes: Arc<dyn pw_link::CodeBook>,
    state: ListenState,
    scan: impl Fn() -> Vec<Address> + Send + 'static,
) {
    let interfaces = config.interfaces.clone();
    run_on(daemon, config, codes, state, move || {
        let found = scan();
        let wanted = listen::select(&found, &interfaces);
        (found, wanted)
    })
    .await;
}

/// [`run`] 의 몸통 — `pick` 이 (찾은 주소, 들을 주소)를 낸다. 시험은 고르기([`listen::select`])가 늘 빼는 루프백을 들을 주소로 준다.
pub async fn run_on(
    daemon: Daemon,
    config: ListenConfig,
    codes: Arc<dyn pw_link::CodeBook>,
    state: ListenState,
    pick: impl Fn() -> (Vec<Address>, Vec<IpAddr>) + Send + 'static,
) {
    if !config.enabled() {
        tracing::info!("relay.toml [listen] has no interfaces; not listening for direct links");
        return;
    }
    if config.wide() {
        tracing::warn!(
            port = config.port,
            "relay.toml [listen] interfaces has \"all\": direct links are accepted on every interface, public addresses included"
        );
    }
    let mut control = daemon.direct_control();
    let mut listening: Listening<Open> = Listening::new(config.port);
    let mut advertiser = if config.advertises() {
        match crate::advertise::Advertiser::new(config.port) {
            Ok(advertiser) => Some(advertiser),
            Err(e) => {
                tracing::warn!(%e, "cannot start the LAN advertisement; direct links still work by address");
                None
            }
        }
    } else {
        None
    };
    let close = |open: &Open| {
        open.listener.close();
        open.task.abort();
    };
    loop {
        let (found, wanted) = pick();
        let changes = listening.reconcile(
            &wanted,
            |addr| {
                let listener = Arc::new(QuicListener::bind(addr)?);
                let task = tokio::spawn({
                    let (daemon, listener, codes) =
                        (daemon.clone(), Arc::clone(&listener), Arc::clone(&codes));
                    async move { daemon.serve_direct(listener, codes).await }
                });
                Ok(Open { listener, task })
            },
            close,
        );
        for addr in &changes.opened {
            tracing::info!(%addr, "listening for direct links");
        }
        for addr in &changes.closed {
            tracing::info!(%addr, "an interface address went away; stopped listening there");
        }
        for (addr, why) in &changes.failed {
            tracing::warn!(%addr, %why, "cannot listen for direct links on this address (is the port taken?)");
        }
        let addresses = listening.addresses();
        state.set(&config, &addresses);
        if let Some(advertiser) = advertiser.as_mut() {
            advertiser.set(lan_addresses(&found, &addresses));
        }
        tokio::select! {
            () = tokio::time::sleep(listen::RESCAN_EVERY) => {}
            Some(ack) = control.recv() => {
                let held = listening.addresses();
                listening.reconcile(&[], |_| Err(std::io::Error::other("closing")), close);
                drop(listening);
                drop(advertiser);
                state.clear();
                let freed = wait_free(&held).await;
                let _ = ack.send(freed);
                tracing::info!(addresses = held.len(), "handed the direct-connection port over; not listening for direct links any more");
                return;
            }
        }
    }
}

/// 닫은 주소들의 UDP 포트가 빌 때까지(묶어 보고 곧 놓는다) [`RELEASE_WAIT`] 안에서 기다린다. 빈 주소들을 돌려준다.
async fn wait_free(addresses: &[SocketAddr]) -> Vec<SocketAddr> {
    let deadline = tokio::time::Instant::now() + RELEASE_WAIT;
    let mut left: Vec<SocketAddr> = addresses.to_vec();
    let mut freed = Vec::new();
    loop {
        left.retain(|addr| {
            if std::net::UdpSocket::bind(addr).is_ok() {
                freed.push(*addr);
                false
            } else {
                true
            }
        });
        if left.is_empty() || tokio::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    for addr in &left {
        tracing::warn!(%addr, "the direct-connection port did not come free in time after handing it over");
    }
    freed
}

/// 듣는 주소 가운데 LAN 주소(광고는 LAN 에만).
fn lan_addresses(found: &[Address], listening: &[SocketAddr]) -> Vec<IpAddr> {
    listening
        .iter()
        .map(SocketAddr::ip)
        .filter(|ip| found.iter().any(|a| a.ip == *ip && listen::is_lan(a)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(interface: &str, ip: &str) -> Address {
        Address {
            interface: interface.to_owned(),
            ip: ip.parse().unwrap(),
        }
    }

    /// 18-m7-plan C5: 광고는 듣는 주소 가운데 LAN 주소에만 낸다 — `"all"` 로 공인 · Tailscale · CGNAT 주소에서도 들어도 그 주소들은
    /// 광고 대상이 아니다(mDNS 데몬은 이 주소의 인터페이스만 켠다 — `Advertiser::set`).
    #[test]
    fn only_listening_lan_addresses_are_advertised() {
        let found = vec![
            address("en0", "192.168.1.20"),
            address("en1", "203.0.113.7"),
            address("en1", "2001:db8::7"),
            address("eth1", "100.70.1.2"),
            address("tailscale0", "100.88.0.1"),
            address("utun4", "fd7a:115c:a1e0::1234"),
            address("docker0", "172.17.0.1"),
            address("en3", "fd12:3456::9"),
            address("en4", "10.0.0.5"),
        ];
        // 듣는 주소(`all`) — 10.0.0.5 는 찾았지만 듣지 못했다(포트를 다른 것이 쥠).
        let listening: Vec<SocketAddr> = [
            "192.168.1.20",
            "203.0.113.7",
            "2001:db8::7",
            "100.70.1.2",
            "100.88.0.1",
            "fd7a:115c:a1e0::1234",
            "172.17.0.1",
            "fd12:3456::9",
        ]
        .iter()
        .map(|ip| SocketAddr::new(ip.parse().unwrap(), 7420))
        .collect();
        let advertised: Vec<IpAddr> = ["192.168.1.20", "172.17.0.1", "fd12:3456::9"]
            .iter()
            .map(|ip| ip.parse().unwrap())
            .collect();
        assert_eq!(lan_addresses(&found, &listening), advertised);
    }
}
