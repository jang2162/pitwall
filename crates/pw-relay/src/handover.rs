//! 판이 갈린 데몬 사이의 넘겨받기(19-v1-plan V1-08 · 18 G5). 판마다 데몬이 따로라(소켓 `<채널>-<판>.sock` — `crate::socket`) 판
//! 바꾸기 동안 옛 판 데몬과 새 판 데몬이 함께 뜬다. 직접 연결 포트(기본 7420)는 하나라 먼저 뜬 판이 쥐었다 — 새 판이 뜨면 **같은
//! 채널의 더 낮은 판 데몬마다** 좁은 명령 `handover` 를 보내([`take_over`]) 그 포트와 상주를 넘겨받는다. 옛 판은 듣기를 닫고 포트가
//! 빈 것을 본 뒤 답한다(`crate::daemon::Daemon::hand_over`) — 새 판은 그 답을 받은 뒤 묶는다(시간으로 짐작하지 않는다).
//!
//! 고른 쪽: **새 판이 요청한다.** 옛 판은 판 바꾸기를 알 길이 없다(새 판 바이너리를 까는 것은 Desktop 이고, 옛 판 데몬은 그 사이
//! 아무 일도 받지 않는다) — 새 판 데몬이 뜨는 것이 판 바꾸기의 사건이다. 요청은 더 낮은 판에만 가고, 받는 쪽도 더 높은 판의
//! 요청만 따른다 — 옛 판 Desktop 이 붙어 옛 판 데몬이 뒤에 떠도 포트를 되가져가지 않는다.
//!
//! - **SSH 링크는 끊기지 않는다**: 넘겨주기는 직접 연결 듣기만 닫는다. 소켓과 그 위의 링크 · 실행 · 터미널은 그대로다. 옛 판의
//!   **직접 연결** 링크는 끊긴다(그 Desktop 은 다시 붙을 때 SSH 로 떨어지거나 새 판으로 간다).
//! - **옛 판이 답하지 않으면**: [`HANDOVER_TIMEOUT`] 뒤 기다리기를 그치고 경고를 남긴다(아래 문장). 새 판은 그대로 뜨고, 직접 연결
//!   듣기는 인터페이스를 다시 읽을 때마다(`crate::listen::RESCAN_EVERY`) 그 포트를 다시 묶어 본다 — 옛 판이 유휴로 끝나면 그때 쥔다.
//!   V1-08 전의 옛 판은 `handover` 를 모르고 「첫 틀이 링크도 명령도 아니다」 로 거절한다 — 같은 길이다.
//! - 다른 채널(`stable` 과 `preview`)의 데몬은 묻지 않는다 — 먼저 뜬 쪽이 쥔다(08 「연결 · 재연결」).

use std::path::{Path, PathBuf};
use std::time::Duration;

use pw_core::config::AppPaths;
use serde_json::{Value, json};

use crate::command::Command;

/// 옛 판 데몬 하나의 답을 기다리는 상한. 옛 판은 포트가 비기를 `crate::direct::RELEASE_WAIT`(5초)까지 기다린 뒤 답한다.
pub const HANDOVER_TIMEOUT: Duration = Duration::from_secs(10);

/// 넘겨받을 옛 판 데몬 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Older {
    /// 판(소켓 이름의 것).
    pub version: String,
    pub socket: PathBuf,
}

/// 옛 판 데몬 하나의 답.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// 놓았다 — 답의 몸통(`released` · `steppedDown`).
    Released(Value),
    /// 거절했다(V1-08 전의 판 · 더 높은 판이 아니라고 봄 등) — 그 문장.
    Refused(String),
    /// [`HANDOVER_TIMEOUT`] 안에 답하지 않았다.
    Silent,
    /// 붙지 못했다(그사이 끝남 등).
    Unreachable(String),
}

/// 소켓 이름(`<접두><채널>-<판>.sock` — 접두는 대체 자리의 `<해시>-`, [`crate::socket::endpoint_dirs`])의 판.
fn socket_version(file: &str, channel: &str, prefix: &str) -> Option<String> {
    file.strip_suffix(".sock")?
        .strip_prefix(prefix)?
        .strip_prefix(&format!("{channel}-"))
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
}

/// 같은 채널의 더 낮은 판 데몬들 — 소켓이 놓일 수 있는 두 자리에서 소켓 이름으로 찾고, 데몬 자리를 쥔 것만 낸다
/// (`crate::socket::held`). 판을 semver 로 읽을 수 없는 이름은 뺀다. 낮은 판부터.
pub fn older_daemons(
    paths: &AppPaths,
    channel: &str,
    version: &str,
    temp: &Path,
    uid: u32,
) -> Vec<Older> {
    let Ok(mine) = semver::Version::parse(version) else {
        return Vec::new();
    };
    let channel = crate::socket::version_slug(channel);
    let mut found: Vec<(semver::Version, Older)> = Vec::new();
    for (dir, prefix) in crate::socket::endpoint_dirs(paths, temp, uid) {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().into_owned();
            let Some(theirs) = socket_version(&file, &channel, &prefix) else {
                continue;
            };
            let Ok(parsed) = semver::Version::parse(&theirs) else {
                continue;
            };
            if parsed >= mine {
                continue;
            }
            let socket = entry.path();
            if !matches!(crate::socket::held(&socket), Ok(true)) {
                continue;
            }
            found.push((
                parsed,
                Older {
                    version: theirs,
                    socket,
                },
            ));
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found.into_iter().map(|(_, older)| older).collect()
}

/// 옛 판 데몬마다 `handover` 를 보내고 답을 기다린다(한 데몬에 `timeout`). 답마다 로그를 남긴다 — 놓지 않은 옛 판이 있으면 그 판이
/// 끝날 때까지 직접 연결은 그 판에 닿는다(SSH 는 그대로).
pub async fn take_over(
    older: &[Older],
    uid: u32,
    versions: &pw_link::Versions,
    timeout: Duration,
) -> Vec<Outcome> {
    let body = json!({ "version": versions.app, "releaseChannel": versions.release_channel });
    let mut outcomes = Vec::with_capacity(older.len());
    for daemon in older {
        let asked = tokio::time::timeout(
            timeout,
            crate::command::request(&daemon.socket, uid, Command::Handover, body.clone()),
        )
        .await;
        let outcome = match asked {
            Ok(Ok(Ok(body))) => Outcome::Released(body),
            Ok(Ok(Err(message))) => Outcome::Refused(message),
            Ok(Err(e)) => Outcome::Unreachable(e.to_string()),
            Err(_) => Outcome::Silent,
        };
        match &outcome {
            Outcome::Released(body) => tracing::info!(
                from = %daemon.version,
                released = %body["released"],
                "took the direct-connection port over from the older relay"
            ),
            Outcome::Refused(why) => tracing::warn!(
                from = %daemon.version,
                %why,
                "the older relay did not hand the direct-connection port over; direct links reach it until it exits (ssh links are not affected)"
            ),
            Outcome::Silent => tracing::warn!(
                from = %daemon.version,
                timeout_s = timeout.as_secs(),
                "the older relay did not answer the handover in time; direct links reach it until it exits (ssh links are not affected)"
            ),
            Outcome::Unreachable(why) => tracing::info!(
                from = %daemon.version,
                %why,
                "the older relay is gone; nothing to take over"
            ),
        }
        outcomes.push(outcome);
    }
    outcomes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_names_give_their_version() {
        assert_eq!(
            socket_version("dev-1.2.3.sock", "dev", ""),
            Some("1.2.3".into())
        );
        assert_eq!(
            socket_version(
                "0123456789abcdef-dev-1.2.3-beta.1.sock",
                "dev",
                "0123456789abcdef-"
            ),
            Some("1.2.3-beta.1".into())
        );
        for (file, channel) in [
            ("dev-1.2.3.lock", "dev"),
            ("stable-1.2.3.sock", "dev"),
            ("dev-.sock", "dev"),
            ("mcp.sock", "dev"),
        ] {
            assert_eq!(socket_version(file, channel, ""), None, "{file}");
        }
    }
}
