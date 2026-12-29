//! 저장한 원격 호스트의 `connect_timeout` — 명령을 보낼 때의 연결 시간 제한(26-ssh-connect-plan.md 「연결 시간 제한」).

use std::time::Duration;

/// 칸이 없을 때의 값.
pub const DEFAULT: Duration = Duration::from_secs(60);
pub const MIN: Duration = Duration::from_secs(5);
pub const MAX: Duration = Duration::from_secs(60 * 60);

/// 글(`30s` · `5m` · `1h`).
pub fn parse(text: &str) -> Option<Duration> {
    let (number, unit) = text.split_at(text.find(|c: char| !c.is_ascii_digit())?);
    let seconds = match unit {
        "s" => 1,
        "m" => 60,
        "h" => 60 * 60,
        _ => return None,
    };
    let limit = Duration::from_secs(number.parse::<u64>().ok()?.checked_mul(seconds)?);
    (MIN..=MAX).contains(&limit).then_some(limit)
}

/// [`parse`] 이 읽는 글로.
pub fn text(limit: Duration) -> String {
    match limit.as_secs() {
        s if s % 3600 == 0 => format!("{}h", s / 3600),
        s if s % 60 == 0 => format!("{}m", s / 60),
        s => format!("{s}s"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_limit_is_written_the_way_it_is_read() {
        for (limit, written) in [(5, "5s"), (90, "90s"), (300, "5m"), (3600, "1h")] {
            let limit = Duration::from_secs(limit);
            assert_eq!(text(limit), written);
            assert_eq!(parse(written), Some(limit));
        }
    }
}
