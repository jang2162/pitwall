//! 프로세스 트리를 끝내고 다 끝나기를 기다리기(19-v1-plan 「병합 뒤 남은 것」 — ci-v1b 보고서).
//!
//! Windows 는 자식을 Job Object 에 넣어 트리째 끝낸다(`TerminateJobObject`). 그 호출은 끝내기를 시작할 뿐 기다리지 않는다 — 부른 쪽이
//! 띄운 프로세스 하나(git)를 거둬도 Job 안의 다른 프로세스(`git-remote-https` · `index-pack` · 훅의 자식)는 아직 살아 파일을 쥐고 있을
//! 수 있다. 그 사이 남은 잠금 파일을 지우거나 같은 저장소에 다음 git 을 띄우면 공유 위반이나 「잠금이 있다」 로 실패한다. 그래서 끝낼
//! 때는 Job 의 활성 프로세스 수가 0 이 될 때까지 [`WAIT_LIMIT`] 까지 기다린다([`Job::terminate`] 뒤 [`Job::wait_until_empty`]). 넘으면
//! 경고만 남기고 돌아간다 — 영영 끝나지 않는 프로세스(커널 드라이버에 걸린 I/O 등) 하나가 취소 · 중지를 멈추게 하지 않는다.
//!
//! 「활성 수가 0」 만으로는 「그 프로세스들이 핸들을 다 놓았다」 가 되지 않는다 — 커널이 Job 의 활성 수를 줄이는 것과 그 프로세스의
//! 핸들 표를 닫는 것의 차례는 문서에 없고(v1-tail 리뷰 R1), Windows CI 에서 활성 수가 0 이 된 뒤에도 끝낸 셸의 자식이 파일을 쥐고
//! 있었다(ci-v1c — CI run 48002963770, pw-run `ending_returns_once_the_shells_children_have_let_go_of_their_files`). 프로세스 객체는
//! 그 프로세스의 커널 객체가 모두 닫힌 뒤에 신호 상태가 된다(「Terminating a Process」 문서의 차례). 그래서 [`Job::terminate`] 는
//! 끝내기 전에 Job 안의 프로세스를 `JobObjectBasicProcessIdList` 로 받아 `OpenProcess(SYNCHRONIZE)` 로 열어 두고, 기다리기는 그
//! 핸들이 모두 신호 상태가 되고 활성 수도 0 일 때 빈 것으로 본다. pid 를 받은 뒤 · 열기 전에 끝나 다른 프로세스가 그 pid 를 받았으면
//! 그 프로세스는 이 Job 에 없으므로(`IsProcessInJob`) 버린다. 목록을 받은 뒤 · 끝내기 전에 새로 든 프로세스는 활성 수로만 본다.
//!
//! 끝내는 중인 Job 에는 프로세스를 넣을 수 없다 — `AssignProcessToJobObject` 가 `ERROR_ACCESS_DENIED` 로 실패한다(ci-v1c — 같은
//! CI run 의 pw-run `ending_a_run_waits_for_what_is_still_in_its_job` 이 끝내기 바로 뒤에 넣으려다 실패했다. 문서에 적힌 규칙이
//! 아니라 CI 에서 본 것이다. Job 이 이미 빈 뒤에 넣은 pw-git `windows_cancel` 은 같은 run 에서 성공했다).
//!
//! 기다리는 규칙([`until_empty`] · [`until_empty_blocking`])은 모든 플랫폼에서 시험한다. Job 은 Windows 에만 있다.
//!
//! 쓰는 곳: pw-git 의 취소(`cli::terminate`), pw-run 의 Windows 실행 끝내기(`Pty::end_known`) — 둘은 기다린다. pw-lsp · pw-dap 의 서버
//! 끝내기는 Job 만 같이 쓰고 기다리지 않는다(유닉스도 SIGKILL 만 보내고 기다리지 않는 동기 함수다).

use std::io;
use std::time::{Duration, Instant};

/// 끝낸 Job 이 빌 때까지 기다리는 상한.
pub const WAIT_LIMIT: Duration = Duration::from_secs(5);

/// 남은 프로세스 수를 다시 읽는 간격.
pub const POLL: Duration = Duration::from_millis(10);

/// 기다린 결과.
#[derive(Debug)]
pub enum Emptied {
    /// 남은 프로세스가 없다.
    Empty,
    /// 상한이 지났는데 이만큼 남았다.
    Left(u32),
    /// 남은 수를 읽지 못했다.
    Unreadable(io::Error),
}

impl Emptied {
    /// 비지 않았으면 경고를 남긴다. `what` 은 끝낸 것(로그에만).
    pub fn warn_unless_empty(&self, what: &str) {
        match self {
            Self::Empty => {}
            Self::Left(n) => tracing::warn!(
                target: "pw_spawn",
                what,
                left = n,
                limit_ms = u64::try_from(WAIT_LIMIT.as_millis()).unwrap_or(u64::MAX),
                "processes are still ending after the wait limit; going on without them"
            ),
            Self::Unreadable(e) => tracing::warn!(
                target: "pw_spawn",
                what,
                %e,
                "cannot read how many processes are left; going on without waiting"
            ),
        }
    }
}

/// `count`(남은 프로세스 수)가 0 을 줄 때까지 [`POLL`] 마다 다시 읽는다. `limit` 이 지나면 [`Emptied::Left`], 읽지 못하면
/// [`Emptied::Unreadable`].
pub async fn until_empty(mut count: impl FnMut() -> io::Result<u32>, limit: Duration) -> Emptied {
    let deadline = Instant::now() + limit;
    loop {
        match count() {
            Ok(0) => return Emptied::Empty,
            Ok(n) if Instant::now() >= deadline => return Emptied::Left(n),
            Ok(_) => tokio::time::sleep(POLL).await,
            Err(e) => return Emptied::Unreadable(e),
        }
    }
}

/// [`until_empty`] 의 블로킹 판(런타임 밖의 스레드에서 끝낼 때).
pub fn until_empty_blocking(
    mut count: impl FnMut() -> io::Result<u32>,
    limit: Duration,
) -> Emptied {
    let deadline = Instant::now() + limit;
    loop {
        match count() {
            Ok(0) => return Emptied::Empty,
            Ok(n) if Instant::now() >= deadline => return Emptied::Left(n),
            Ok(_) => std::thread::sleep(POLL),
            Err(e) => return Emptied::Unreadable(e),
        }
    }
}

#[cfg(windows)]
pub use windows::Job;

#[cfg(windows)]
mod windows {
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::sync::{Mutex, PoisonError};
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };

    use super::{Emptied, until_empty, until_empty_blocking};

    /// 끝내기 전에 받는 프로세스 목록의 상한(이보다 많으면 나머지는 활성 수로만 본다).
    const LISTED: usize = 1024;

    /// 프로세스를 넣은 Job. 넣기 전에 그 프로세스가 띄운 자식은 Job 밖이다 — 띄운 직후에 넣는다.
    #[derive(Debug)]
    pub struct Job {
        handle: HANDLE,
        /// 끝내기 전에 열어 둔 안의 프로세스 핸들(머리 주석). 기다리기가 신호 상태가 된 것을 걷는다.
        ending: Mutex<Vec<OwnedHandle>>,
    }

    // SAFETY: Job 핸들은 어느 스레드에서 써도 되는 커널 객체 핸들이다.
    unsafe impl Send for Job {}
    // SAFETY: `&self` 메서드는 커널 호출(`TerminateJobObject` · `SetInformationJobObject` · `QueryInformationJobObject`)과
    // 뮤텍스로 감싼 프로세스 핸들 목록뿐이고, 커널이 같은 핸들의 동시 호출을 직렬화한다. 취소가 `&Job` 을 await 너머로 쥔다(pw-git 의 `GitCommand::output` future 가 `Send`).
    unsafe impl Sync for Job {}

    impl Job {
        /// `process` 를 새 Job 에 넣는다. Job 핸들이 닫히면(이 값을 버리면) 안의 프로세스가 모두 끝난다
        /// (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) — [`Self::release`] 로 그 제한을 풀 수 있다.
        pub fn assign(process: RawHandle) -> io::Result<Self> {
            Self::create(process, true)
        }

        /// `process` 를 새 Job 에 넣되, 핸들이 닫혀도 안의 프로세스는 둔다 — 끝내기는 [`Self::terminate`] 로만 한다.
        pub fn assign_keeping(process: RawHandle) -> io::Result<Self> {
            Self::create(process, false)
        }

        fn create(process: RawHandle, kill_on_close: bool) -> io::Result<Self> {
            // SAFETY: 이름 없는 Job 을 만든다. 실패하면 null 이다.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self {
                handle,
                ending: Mutex::new(Vec::new()),
            };
            if kill_on_close {
                job.set_kill_on_close(true)?;
            }
            // SAFETY: 두 핸들 모두 살아 있다(`process` 는 부른 쪽의 Child 가 쥐고 있다).
            if unsafe { AssignProcessToJobObject(job.handle, process as HANDLE) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        fn set_kill_on_close(&self, on: bool) -> io::Result<()> {
            // SAFETY: 0 으로 채운 구조체는 「제한 없음」 이다.
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            if on {
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            }
            // SAFETY: `info` 의 크기와 종류를 맞춰 넘긴다.
            let ok = unsafe {
                SetInformationJobObject(
                    self.handle,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&info).cast(),
                    u32::try_from(std::mem::size_of_val(&info)).unwrap_or(u32::MAX),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        /// 안의 프로세스를 모두 끝내기 시작한다 — 기다리지 않는다. 실패(이미 빈 Job)는 무시한다. 끝내기 전에 안의 프로세스를 열어
        /// 두어 기다리기([`Self::wait_until_empty`])가 그것들이 다 끝나기(핸들을 놓기)를 본다(머리 주석).
        pub fn terminate(&self) {
            let opened = self.open_processes();
            lock(&self.ending).extend(opened);
            // SAFETY: 살아 있는 Job 핸들이다.
            unsafe {
                TerminateJobObject(self.handle, 1);
            }
        }

        /// `process` 를 이 Job 에 더 넣는다(시험이 붙잡는 프로세스를 넣는다). 끝내는 중인 Job 에는 넣을 수 없다 — 안의 프로세스가
        /// 다 끝난 뒤에 넣는다(머리 주석).
        pub fn add(&self, process: RawHandle) -> io::Result<()> {
            // SAFETY: 두 핸들 모두 살아 있다(`process` 는 부른 쪽이 쥐고 있다).
            if unsafe { AssignProcessToJobObject(self.handle, process as HANDLE) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        /// 지금 Job 안의 프로세스를 `SYNCHRONIZE` 로 연다. 목록을 읽지 못하면 빈 목록이다(기다리기는 활성 수로만 본다).
        fn open_processes(&self) -> Vec<OwnedHandle> {
            // 머리 뒤에 pid 칸이 `LISTED` 개 들어갈 만큼. `usize` 로 잡아 정렬을 맞춘다. 머리(u32 둘) 뒤가 pid 칸이다.
            let offset = std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList)
                / std::mem::size_of::<usize>();
            let words = offset + LISTED;
            let mut buffer = vec![0usize; words];
            let size = u32::try_from(words * std::mem::size_of::<usize>()).unwrap_or(u32::MAX);
            // SAFETY: `buffer` 는 `JOBOBJECT_BASIC_PROCESS_ID_LIST` 머리와 pid 칸 `LISTED` 개를 담는다. 칸이 모자라면 커널은
            // `ERROR_MORE_DATA` 와 함께 들어가는 만큼 채운다 — 그때도 채운 만큼(`NumberOfProcessIdsInList`)은 쓴다.
            let ok = unsafe {
                QueryInformationJobObject(
                    self.handle,
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast(),
                    size,
                    std::ptr::null_mut(),
                )
            };
            // SAFETY: 위에서 커널이 머리를 채웠거나(성공 · 모자람) 0 그대로다.
            let list = unsafe { &*buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
            if ok == 0 && list.NumberOfProcessIdsInList == 0 {
                return Vec::new();
            }
            let listed = (list.NumberOfProcessIdsInList as usize).min(LISTED);
            buffer[offset..offset + listed]
                .iter()
                .filter_map(|&pid| self.open_member(u32::try_from(pid).ok()?))
                .collect()
        }

        /// `pid` 를 열되 이 Job 의 프로세스일 때만 돌려준다 — 목록을 읽은 뒤 끝나 그 pid 를 다른 프로세스가 받았으면 버린다.
        fn open_member(&self, pid: u32) -> Option<OwnedHandle> {
            // SAFETY: 실패하면 null 이다.
            let raw = unsafe {
                OpenProcess(
                    PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    pid,
                )
            };
            if raw.is_null() {
                return None;
            }
            // SAFETY: 방금 연 핸들이고 이 값만 쥔다.
            let process = unsafe { OwnedHandle::from_raw_handle(raw as RawHandle) };
            let mut member = 0;
            // SAFETY: 두 핸들 모두 살아 있다.
            let ok = unsafe {
                IsProcessInJob(process.as_raw_handle() as HANDLE, self.handle, &mut member)
            };
            (ok != 0 && member != 0).then_some(process)
        }

        /// 끝내기 전에 연 프로세스 중 아직 끝나지 않은 수. 끝난 것은 걷는다.
        fn still_ending(&self) -> u32 {
            let mut ending = lock(&self.ending);
            // SAFETY: 살아 있는 프로세스 핸들이다. 0 ms — 기다리지 않고 신호 상태만 본다.
            ending.retain(
                |p| unsafe { WaitForSingleObject(p.as_raw_handle() as HANDLE, 0) } != WAIT_OBJECT_0,
            );
            u32::try_from(ending.len()).unwrap_or(u32::MAX)
        }

        /// 기다리기가 보는 남은 수 — 끝내기 전에 연 프로세스 중 아직 끝나지 않은 것과 활성 수 중 큰 쪽(둘 다 0 이어야 빈 것).
        pub fn remaining(&self) -> io::Result<u32> {
            let active = self.active_processes()?;
            Ok(active.max(self.still_ending()))
        }

        /// 지금 Job 안에서 살아 있는 프로세스 수.
        pub fn active_processes(&self) -> io::Result<u32> {
            // SAFETY: 0 으로 채운 구조체를 커널이 채운다.
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
            // SAFETY: `info` 의 크기와 종류를 맞춰 넘긴다. 돌려받는 길이는 쓰지 않는다(null).
            let ok = unsafe {
                QueryInformationJobObject(
                    self.handle,
                    JobObjectBasicAccountingInformation,
                    std::ptr::from_mut(&mut info).cast(),
                    u32::try_from(std::mem::size_of_val(&info)).unwrap_or(u32::MAX),
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(info.ActiveProcesses)
        }

        /// Job 이 빌 때까지 `limit` 까지 기다린다([`Self::terminate`] 뒤에 부른다). 비지 않았으면 `what` 으로 경고를 남긴다.
        pub async fn wait_until_empty(&self, what: &str, limit: Duration) -> Emptied {
            let emptied = until_empty(|| self.remaining(), limit).await;
            emptied.warn_unless_empty(what);
            emptied
        }

        /// [`Self::wait_until_empty`] 의 블로킹 판.
        pub fn wait_until_empty_blocking(&self, what: &str, limit: Duration) -> Emptied {
            let emptied = until_empty_blocking(|| self.remaining(), limit);
            emptied.warn_unless_empty(what);
            emptied
        }

        /// 남은 프로세스는 두고 닫는다(정상으로 끝난 뒤 — git 이 떼어 띄운 `gc --auto` 등). 제한을 풀지 못하면 남은 것이 이 Job 과
        /// 함께 끝난다 — 그 오류를 돌려준다.
        pub fn release(self) -> io::Result<()> {
            self.set_kill_on_close(false)
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: 이 구조체만 이 핸들을 쥐고 있다.
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }

    fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        m.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    /// 줄어드는 수를 0 이 될 때까지 다시 읽고서야 빈 것으로 본다 — 처음 읽은 수가 0 이 아니면 그 자리에서 돌아가지 않는다.
    #[tokio::test]
    async fn waits_until_no_process_is_left() {
        let left = Cell::new(3u32);
        let reads = Cell::new(0u32);
        let count = || {
            reads.set(reads.get() + 1);
            let n = left.get();
            left.set(n.saturating_sub(1));
            Ok(n)
        };
        assert!(matches!(
            until_empty(count, WAIT_LIMIT).await,
            Emptied::Empty
        ));
        assert_eq!(reads.get(), 4);

        left.set(3);
        reads.set(0);
        let count = || {
            reads.set(reads.get() + 1);
            let n = left.get();
            left.set(n.saturating_sub(1));
            Ok(n)
        };
        assert!(matches!(
            until_empty_blocking(count, WAIT_LIMIT),
            Emptied::Empty
        ));
        assert_eq!(reads.get(), 4);
    }

    /// 끝나지 않는 프로세스가 있으면 상한까지만 기다리고 남은 수를 준다.
    #[tokio::test]
    async fn stops_waiting_at_the_limit() {
        let limit = Duration::from_millis(100);
        let started = Instant::now();
        assert!(matches!(
            until_empty(|| Ok(2), limit).await,
            Emptied::Left(2)
        ));
        assert!(started.elapsed() >= limit);
        let started = Instant::now();
        assert!(matches!(
            until_empty_blocking(|| Ok(2), limit),
            Emptied::Left(2)
        ));
        assert!(started.elapsed() >= limit);
    }

    /// 수를 읽지 못하면 기다리지 않고 그 오류를 준다.
    #[tokio::test]
    async fn an_unreadable_count_stops_the_wait() {
        let fail = || Err(io::Error::other("closed"));
        assert!(matches!(
            until_empty(fail, WAIT_LIMIT).await,
            Emptied::Unreadable(_)
        ));
        assert!(matches!(
            until_empty_blocking(fail, WAIT_LIMIT),
            Emptied::Unreadable(_)
        ));
    }

    /// Windows: 자식을 여럿 띄운 프로세스를 Job 에 넣고 끝내면, 기다리기가 돌아온 그 자리에서 Job 에 산 프로세스가 없다.
    /// `TerminateJobObject` 는 끝내기를 시작만 한다 — 기다리지 않으면 그 자리의 수가 0 이 아니다(완료 기준: 기다리지 않으면 실패).
    #[cfg(windows)]
    #[tokio::test]
    async fn a_terminated_job_is_empty_once_the_wait_returns() {
        use std::os::windows::io::AsRawHandle;
        use std::process::Command;

        // cmd 가 Job 에 들어갈 틈(1초)을 두고 ping 을 스물 띄운 뒤 자기도 ping 으로 버틴다(ping 은 어느 Windows 에나 있다).
        let mut child = Command::new("cmd.exe")
            .args([
                "/d",
                "/c",
                "ping -n 2 127.0.0.1 >nul & (for /L %i in (1,1,20) do @start /b ping -n 60 127.0.0.1 >nul) & ping -n 60 127.0.0.1 >nul",
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let job = Job::assign(child.as_raw_handle()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while job.active_processes().unwrap() < 21 {
            assert!(Instant::now() < deadline, "the children did not start");
            std::thread::sleep(POLL);
        }
        job.terminate();
        let emptied = job.wait_until_empty("test", WAIT_LIMIT).await;
        assert!(matches!(emptied, Emptied::Empty), "{emptied:?}");
        assert_eq!(job.active_processes().unwrap(), 0);
        let _ = child.wait();
    }
}
