//! 터미널 · 실행 세션의 프로세스 트리 끝내기와 프로세스 정보(유닉스).
//!
//! PTY 의 셸은 `setsid` 로 새 세션의 리더가 되므로(portable-pty) 셸이 띄운 것은 모두 그 세션에 든다. 대화형 셸은 작업마다 프로세스
//! 그룹을 따로 만들므로(`sleep 100 &`) 셸의 프로세스 그룹만 죽이면 남는다 — 세션 id(`getsid`)로 찾는다. 셸이 먼저 죽어 자식이
//! init 으로 넘어가도 세션 id 는 그대로라 찾을 수 있다.
//!
//! 스스로 `setsid` 한 프로세스는 세션을 떠났다. 터미널([`Reach::Session`])은 그것을 건드리지 않는다 — 사람이 터미널에서 띄운 데몬은
//! 터미널보다 오래 살아야 한다. 실행([`Reach::SessionAndChildren`])은 끝내기를 시작할 때 세션의 프로세스의 **자손**(부모 pid 를 따라)도
//! 함께 끝낸다 — 실행이 띄운 것이 `setsid` 로 빠져나가 포트를 쥔 채 남지 않게. 한 번 찾은 자손은 부모가 먼저 죽어 init 으로
//! 넘어가도 계속 본다. 닿지 않는 것은 끝내기를 시작하기 **전에** 이미 부모를 떠난 것(두 번 fork 한 데몬)이다 — macOS 에는 cgroup 이
//! 없다.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use libc::pid_t;

/// 끝낼 범위.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// 세션의 프로세스만(터미널).
    Session,
    /// 세션의 프로세스와 그 자손(세션을 떠났어도 — 실행).
    SessionAndChildren,
}

/// 세션 `leaders` 의 프로세스에 SIGHUP(멈춘 것은 SIGCONT 로 깨운다)을 보내고, `grace` 안에 다 끝나지 않으면 남은 것에 SIGKILL 을
/// 보낸다(기다림은 한 번). 끝날 때까지 블로킹한다.
pub fn terminate_sessions(leaders: &[pid_t], grace: Duration) {
    end_sessions(leaders, &[(libc::SIGHUP, grace)], Reach::Session);
}

/// 세션 `leaders` 의 프로세스(`reach`)를 단계마다 신호 하나로 끝내 본다 — 단계의 신호(멈춘 것은 SIGCONT 로 깨운다)를 보내고 그
/// 시간 안에 다 끝나면 멈춘다. 모든 단계 뒤에 남은 것에는 SIGKILL 을 보낸다. 끝날 때까지 블로킹한다. 실행(`crate::runs`)의 중지는
/// `[(SIGTERM, 5 s)]`, compose 는 그 앞에 `(SIGINT, …)` 이고, 터미널은 `[(SIGHUP, 300 ms)]` 다.
pub fn end_sessions(leaders: &[pid_t], steps: &[(libc::c_int, Duration)], reach: Reach) {
    end_sessions_known(leaders, steps, reach, &[]);
}

/// [`end_sessions`] 에 앞서 찾은 자손 `known`(pid, 시작 시각)을 더한다 — 실행의 포트 폴링(`crate::runs::ports`)이 도는 동안 본
/// 후손(세션을 떠나 부모가 먼저 끝난 것 포함)이다. 그 pid 는 **지금의 시작 시각이 같을 때만** 신호를 받는다 — 끝난 뒤 그 번호를
/// 받은 남의 프로세스는 닿지 않는다. [`Reach::SessionAndChildren`] 일 때만 쓰인다.
pub fn end_sessions_known(
    leaders: &[pid_t],
    steps: &[(libc::c_int, Duration)],
    reach: Reach,
    known: &[(pid_t, u64)],
) {
    let mut known: BTreeMap<pid_t, Option<u64>> = known
        .iter()
        .map(|&(pid, start)| (pid, Some(start)))
        .collect();
    end_known(leaders, steps, reach, &mut known);
}

/// 띄운 프로세스(새 세션의 리더) 하나의 세션과 자손을 **도는 동안** 기록해 두었다가 끝낸다 — 태스크 감지(17-m6-plan M6-05)가 띄운
/// gradle 의 1회용 데몬은 스스로 `setsid` 하고, 클라이언트가 먼저 끝나면 init 으로 넘어가 부모로는 찾을 수 없다. 도는 동안
/// [`Self::observe`] 가 본 자손은 (pid, 시작 시각)으로 남아 끝낼 때 함께 끝난다. 닿지 않는 것은 관찰 사이(약 100 ms)에 태어나
/// 부모를 떠난 것이다.
#[derive(Debug)]
pub struct Descendants {
    leader: pid_t,
    known: BTreeMap<pid_t, Option<u64>>,
}

impl Descendants {
    pub fn new(leader: pid_t) -> Self {
        Self {
            leader,
            known: BTreeMap::new(),
        }
    }

    /// 지금의 세션 프로세스와 자손을 기록한다.
    pub fn observe(&mut self) {
        let _ = targets(&[self.leader], Reach::SessionAndChildren, &mut self.known);
    }

    /// 기록한 것과 지금 찾은 것을 단계마다 신호로 끝내고, 남은 것은 SIGKILL. 끝날 때까지 블로킹한다.
    pub fn end(mut self, steps: &[(libc::c_int, Duration)]) {
        end_known(
            &[self.leader],
            steps,
            Reach::SessionAndChildren,
            &mut self.known,
        );
    }
}

fn end_known(
    leaders: &[pid_t],
    steps: &[(libc::c_int, Duration)],
    reach: Reach,
    known: &mut BTreeMap<pid_t, Option<u64>>,
) {
    for &(signal, grace) in steps {
        let targets = targets(leaders, reach, known);
        signal_all(leaders, &targets, signal);
        signal_all(leaders, &targets, libc::SIGCONT);
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if targets_left(leaders, reach, known) {
                std::thread::sleep(Duration::from_millis(10));
            } else {
                return;
            }
        }
    }
    let left = targets(leaders, reach, known);
    if !left.is_empty() {
        tracing::debug!(target: "pw_run", ?leaders, ?left, "killing session processes that outlived the stop signals");
    }
    signal_all(leaders, &left, libc::SIGKILL);
}

fn targets_left(leaders: &[pid_t], reach: Reach, known: &mut BTreeMap<pid_t, Option<u64>>) -> bool {
    !targets(leaders, reach, known).is_empty()
}

fn signal_all(leaders: &[pid_t], targets: &[pid_t], signal: libc::c_int) {
    // 셸의 프로세스 그룹은 목록을 못 읽는 OS 에서도 닿게 따로 보낸다.
    for &leader in leaders {
        // SAFETY: kill(2) 은 메모리를 건드리지 않는다. 음수 pid 는 그 프로세스 그룹이다.
        unsafe { libc::kill(-leader, signal) };
    }
    for &pid in targets {
        // SAFETY: 위와 같다.
        unsafe { libc::kill(pid, signal) };
    }
}

/// 끝낼 프로세스: 세션 `leaders` 의 것(좀비가 아닌 것, `getsid` 가 읽히는 것), [`Reach::SessionAndChildren`] 이면 그 자손과 앞서
/// 찾은 것(`known`) 가운데 아직 있는 것.
fn targets(
    leaders: &[pid_t],
    reach: Reach,
    known: &mut BTreeMap<pid_t, Option<u64>>,
) -> Vec<pid_t> {
    let all = all_pids();
    let mut found: BTreeSet<pid_t> = all
        .iter()
        .copied()
        .filter(|&pid| pid > 0 && session_of(pid).is_some_and(|sid| leaders.contains(&sid)))
        .collect();
    if reach == Reach::SessionAndChildren {
        let parents: Vec<(pid_t, pid_t)> = all
            .iter()
            .copied()
            .filter(|&pid| pid > 0 && session_of(pid).is_some())
            .filter_map(|pid| parent_of(pid).map(|parent| (pid, parent)))
            .collect();
        loop {
            let before = found.len();
            for &(pid, parent) in &parents {
                if found.contains(&parent) {
                    found.insert(pid);
                }
            }
            if found.len() == before {
                break;
            }
        }
        // 앞서 찾은 것은 같은 프로세스일 때만 — 끝난 뒤 그 pid 가 남에게 다시 나갔으면 시작 시각이 다르다(리뷰 R4).
        found.extend(known.iter().filter_map(|(&pid, &started)| {
            (session_of(pid).is_some() && start_time(pid) == started).then_some(pid)
        }));
        for &pid in &found {
            known.entry(pid).or_insert_with(|| start_time(pid));
        }
    }
    found.into_iter().collect()
}

/// 지금 있는 프로세스마다의 (pid, 부모, 세션, 시작 시각) — 실행의 포트 읽기(`crate::runs::ports`)가 한 번 훑어 모든 실행의 트리를
/// 가른다. `getsid` 가 읽히지 않는 것(좀비 · 사라진 것)은 뺀다.
pub(crate) fn processes() -> Vec<(pid_t, Option<pid_t>, pid_t, Option<u64>)> {
    all_pids()
        .into_iter()
        .filter(|&pid| pid > 0)
        .filter_map(|pid| {
            let session = session_of(pid)?;
            let (parent, started) = parent_and_start(pid);
            Some((pid, parent, session, started))
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn parent_and_start(pid: pid_t) -> (Option<pid_t>, Option<u64>) {
    bsd_info(pid).map_or((None, None), |info| {
        (
            pid_t::try_from(info.pbi_ppid).ok(),
            Some(info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec),
        )
    })
}

#[cfg(target_os = "linux")]
fn parent_and_start(pid: pid_t) -> (Option<pid_t>, Option<u64>) {
    proc_stat(pid).map_or((None, None), |stat| {
        (
            stat.get(1).and_then(|p| p.parse().ok()),
            stat.get(19).and_then(|t| t.parse().ok()),
        )
    })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn parent_and_start(_pid: pid_t) -> (Option<pid_t>, Option<u64>) {
    (None, None)
}

fn session_of(pid: pid_t) -> Option<pid_t> {
    // SAFETY: getsid(2) 는 메모리를 건드리지 않는다.
    let sid = unsafe { libc::getsid(pid) };
    (sid >= 0).then_some(sid)
}

#[cfg(target_os = "macos")]
fn all_pids() -> Vec<pid_t> {
    // 첫 호출은 크기만 본다. 그 사이에 늘 수 있으므로 넉넉히 잡는다.
    // SAFETY: 널 버퍼 · 크기 0 이면 프로세스 수만 돌려준다.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let Ok(count) = usize::try_from(count) else {
        return Vec::new();
    };
    let mut pids: Vec<pid_t> = vec![0; count + 64];
    let bytes = libc::c_int::try_from(pids.len() * size_of::<pid_t>()).unwrap_or(libc::c_int::MAX);
    // SAFETY: 버퍼와 그 바이트 크기를 함께 넘긴다.
    let filled = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    pids.truncate(usize::try_from(filled).unwrap_or(0));
    pids
}

#[cfg(target_os = "linux")]
fn all_pids() -> Vec<pid_t> {
    std::fs::read_dir("/proc")
        .map(|entries| {
            entries
                .filter_map(|e| e.ok()?.file_name().to_str()?.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

/// 목록을 읽지 못하는 OS: 셸의 프로세스 그룹에만 신호가 간다.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn all_pids() -> Vec<pid_t> {
    Vec::new()
}

/// 프로세스가 시작한 시각(같은 pid 가 다른 프로세스로 다시 쓰였는지 가른다). 읽지 못하면 `None`.
#[cfg(target_os = "macos")]
pub fn start_time(pid: pid_t) -> Option<u64> {
    bsd_info(pid).map(|info| info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
}

/// 부모 pid. 읽지 못하면 `None`.
#[cfg(target_os = "macos")]
pub fn parent_of(pid: pid_t) -> Option<pid_t> {
    bsd_info(pid).and_then(|info| pid_t::try_from(info.pbi_ppid).ok())
}

/// 프로세스의 작업 폴더의 (장치, inode). 읽지 못하면 `None`.
#[cfg(target_os = "macos")]
pub fn cwd_identity(pid: pid_t) -> Option<(u64, u64)> {
    let info = vnode_paths(pid)?;
    let stat = &info.pvi_cdir.vip_vi.vi_stat;
    Some((u64::from(stat.vst_dev), stat.vst_ino))
}

/// 프로세스의 작업 폴더. 읽지 못하면 `None`.
#[cfg(target_os = "macos")]
pub fn cwd_of(pid: pid_t) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt as _;
    let info = vnode_paths(pid)?;
    // libc 는 MAXPATHLEN 바이트를 32 × 32 로 적는다.
    let bytes: Vec<u8> = info
        .pvi_cdir
        .vip_path
        .iter()
        .flatten()
        .map(|c| c.cast_unsigned())
        .take_while(|c| *c != 0)
        .collect();
    (!bytes.is_empty()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&bytes)))
}

#[cfg(target_os = "macos")]
fn vnode_paths(pid: pid_t) -> Option<libc::proc_vnodepathinfo> {
    // SAFETY: 모두 0 인 C 구조체는 올바른 값이다.
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = libc::c_int::try_from(size_of::<libc::proc_vnodepathinfo>()).ok()?;
    // SAFETY: 구조체와 그 바이트 크기를 함께 넘긴다.
    let filled = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            (&raw mut info).cast(),
            size,
        )
    };
    (filled == size).then_some(info)
}

/// 폴더 메타데이터의 (장치, inode) — [`cwd_identity`] 와 같은 꼴(macOS 의 `st_dev` 는 32비트다).
#[cfg(target_os = "macos")]
pub fn dir_identity(meta: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt as _;
    #[allow(clippy::cast_possible_truncation)] // st_dev 는 32비트 값을 64비트로 늘려 준 것이다.
    (u64::from(meta.dev() as u32), meta.ino())
}

#[cfg(target_os = "macos")]
fn bsd_info(pid: pid_t) -> Option<libc::proc_bsdinfo> {
    // SAFETY: 모두 0 인 C 구조체는 올바른 값이다.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = libc::c_int::try_from(size_of::<libc::proc_bsdinfo>()).ok()?;
    // SAFETY: 구조체와 그 바이트 크기를 함께 넘긴다.
    let filled =
        unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
    (filled == size).then_some(info)
}

#[cfg(target_os = "linux")]
pub fn parent_of(pid: pid_t) -> Option<pid_t> {
    proc_stat(pid)?.get(1)?.parse().ok()
}

/// `/proc/<pid>/stat` 의 22번째 칸(부팅 뒤 클럭 틱).
#[cfg(target_os = "linux")]
pub fn start_time(pid: pid_t) -> Option<u64> {
    proc_stat(pid)?.get(19)?.parse().ok()
}

#[cfg(target_os = "linux")]
pub fn cwd_identity(pid: pid_t) -> Option<(u64, u64)> {
    std::fs::metadata(format!("/proc/{pid}/cwd"))
        .ok()
        .map(|meta| dir_identity(&meta))
}

#[cfg(target_os = "linux")]
pub fn cwd_of(pid: pid_t) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

#[cfg(target_os = "linux")]
pub fn dir_identity(meta: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt as _;
    (meta.dev(), meta.ino())
}

/// `/proc/<pid>/stat` 의 셋째 칸부터(상태 · 부모 pid …). 이름(`(…)`)에 공백 · 괄호가 있을 수 있어 마지막 `)` 뒤를 읽는다.
#[cfg(target_os = "linux")]
fn proc_stat(pid: pid_t) -> Option<Vec<String>> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    Some(
        stat[stat.rfind(')')? + 1..]
            .split_whitespace()
            .map(str::to_owned)
            .collect(),
    )
}

/// 정보를 읽지 못하는 OS: 자손을 따라가지 못하고 작업 폴더를 다시 보지 못한다.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn parent_of(_pid: pid_t) -> Option<pid_t> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn start_time(_pid: pid_t) -> Option<u64> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn cwd_identity(_pid: pid_t) -> Option<(u64, u64)> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn dir_identity(meta: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt as _;
    (meta.dev(), meta.ino())
}

#[cfg(test)]
mod tests {
    use std::os::unix::process::CommandExt as _;
    use std::process::{Child, Command};

    use super::*;

    /// 새 세션의 리더로 `sleep` 을 띄운다(이 시험 프로세스의 세션 밖).
    fn session_leader() -> Child {
        let mut command = Command::new("sleep");
        command.arg("30");
        // SAFETY: fork 뒤 exec 앞에서 setsid(2) 만 부른다.
        unsafe {
            command.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        command.spawn().unwrap()
    }

    fn reaped_within(child: &mut Child, within: Duration) -> bool {
        let deadline = Instant::now() + within;
        while Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    /// 앞서 찾은 자손은 지금의 시작 시각이 같을 때만 신호를 받는다 — 같은 번호의 남의 프로세스(여기서는 시작 시각이 다르다고
    /// 기록된 것)는 살아남고, 맞는 시작 시각이면 세션 · 부모와 상관없이 끝난다.
    #[test]
    fn a_known_descendant_is_ended_only_when_its_start_still_matches() {
        let steps = [(libc::SIGTERM, Duration::from_secs(1))];
        let mut other = Command::new("sleep").arg("30").spawn().unwrap();
        let other_pid = pid_t::try_from(other.id()).unwrap();
        let started = start_time(other_pid).unwrap();

        let mut leader = session_leader();
        let leader_pid = pid_t::try_from(leader.id()).unwrap();
        end_sessions_known(
            &[leader_pid],
            &steps,
            Reach::SessionAndChildren,
            &[(other_pid, started + 1)],
        );
        assert!(reaped_within(&mut leader, Duration::from_secs(2)));
        let survived = !reaped_within(&mut other, Duration::from_millis(300));
        assert!(survived, "a process whose start differs was signalled");

        let mut leader = session_leader();
        let leader_pid = pid_t::try_from(leader.id()).unwrap();
        end_sessions_known(
            &[leader_pid],
            &steps,
            Reach::SessionAndChildren,
            &[(other_pid, started)],
        );
        assert!(reaped_within(&mut leader, Duration::from_secs(2)));
        let ended = reaped_within(&mut other, Duration::from_secs(2));
        if !ended {
            let _ = other.kill();
            let _ = other.wait();
        }
        assert!(ended, "the known descendant outlived the stop");
    }

    #[test]
    fn this_process_is_listed_in_its_own_session() {
        let me = pid_t::try_from(std::process::id()).unwrap();
        assert!(all_pids().contains(&me));
        let sid = session_of(me).unwrap();
        assert!(targets(&[sid], Reach::Session, &mut BTreeMap::new()).contains(&me));
        assert!(start_time(me).is_some_and(|t| t > 0));
        assert!(parent_of(me).is_some_and(|parent| parent > 0));
        let cwd = std::fs::metadata(std::env::current_dir().unwrap()).unwrap();
        assert_eq!(cwd_identity(me), Some(dir_identity(&cwd)));
    }
}
