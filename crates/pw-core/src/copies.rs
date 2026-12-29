//! 구조를 올리기 전에 남기는 복사본: 이름 꼴, SQLite 파일의 복사, 오래된 것 지우기.
//!
//! 이름은 `<원본 이름>.v<올리기 전 버전>` 이고 겹치면 `.1`, `.2` … 를 붙인다. 원본마다 최근 [`KEEP`] 개만 남긴다. 설정 파일은
//! 보관 폴더에([`crate::config::migrate`]), SQLite 파일은 원본 옆에 둔다. 규칙은 03-architecture 「구조를 올리기 전의 복사본」.

use std::cmp::Reverse;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rusqlite::types::{ToSqlOutput, ValueRef};
use rusqlite::{Connection, ErrorCode, OpenFlags};

/// 원본마다 남기는 복사본의 수.
pub const KEEP: usize = 3;

/// SQLite 파일을 복사하는 동안의 이름 꼬리. 끝난 뒤에야 복사본의 이름을 얻는다 — 쓰다 만 것이 복사본으로 보이지 않게.
const PARTIAL: &str = ".copying";

/// 아직 이름을 얻지 않은 복사본. [`Self::keep`] 하지 않고 버리면 지워진다 — 올리지 못한 열기를 되풀이해도 쌓이지 않는다.
#[must_use]
pub struct PendingCopy {
    file: PathBuf,
    version: u32,
    partial: PathBuf,
}

/// 이름을 얻은 복사본. 올리기를 커밋한 뒤 [`Self::prune`] 을 부른다.
#[must_use]
pub struct KeptCopy {
    file: PathBuf,
    path: PathBuf,
}

/// `file` 의 커밋된 내용을 옆에 복사한다. 표가 하나도 없는 파일(방금 만든 것)이면 `None`.
///
/// **부르는 쪽이 `file` 의 쓰기 잠금(`BEGIN IMMEDIATE`)을 쥐고 그 안에서 읽은 버전을 준다.** 그동안 아무도 커밋하지 못하므로
/// 복사본은 곧 올릴 내용과 정확히 같고, 임시 이름도 한 프로세스만 쓴다. 복사는 따로 연 연결의 `VACUUM INTO` 가 한다: 트랜잭션 안의
/// 연결로는 할 수 없고, 읽기라 WAL 의 프레임까지 담으며, 결과가 `-wal` 없이 홀로 온전한 파일 하나다. 잠겨 있어 실패했으면 오류의
/// 종류가 `ResourceBusy` 다.
pub fn copy_database(file: &Path, version: u32, busy: Duration) -> io::Result<Option<PendingCopy>> {
    copy(file, version, busy).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("cannot keep a copy before changing its structure: {e}"),
        )
    })
}

fn copy(file: &Path, version: u32, busy: Duration) -> io::Result<Option<PendingCopy>> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let source = Connection::open_with_flags(file, flags).map_err(sqlite)?;
    source.busy_timeout(busy).map_err(sqlite)?;
    let empty: bool = source
        .query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
            r.get(0)
        })
        .map_err(sqlite)?;
    if empty {
        return Ok(None);
    }
    let permissions = fs::metadata(file)?.permissions();
    let partial = with_suffix(file, PARTIAL);
    // 복사하다 죽은 앱이 남긴 것. 링크나 폴더면 우리 것이 아니다 — 아래 `create_new` 가 그 이름을 대며 실패한다.
    if fs::symlink_metadata(&partial).is_ok_and(|m| m.file_type().is_file()) {
        fs::remove_file(&partial).map_err(named(&partial))?;
    }
    // 원본의 권한을 얻기 전에도 본인만 읽는다. SQLite 는 빈 파일에 이어 쓴다.
    private_new(&partial).map_err(named(&partial))?;
    let pending = PendingCopy {
        file: file.to_path_buf(),
        version,
        partial,
    };
    source
        .execute("VACUUM INTO ?1", [path_value(&pending.partial)?])
        .map_err(sqlite)?;
    drop(source);
    let copied = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&pending.partial)
        .map_err(named(&pending.partial))?;
    copied.sync_all().map_err(named(&pending.partial))?;
    copied
        .set_permissions(permissions)
        .map_err(named(&pending.partial))?;
    Ok(Some(pending))
}

impl PendingCopy {
    /// 복사본에 이름을 준다. 올린 내용을 **커밋하기 직전에** 부른다: 커밋 뒤에 죽으면 복사본 없이 올라간 파일이 남는다.
    pub fn keep(self) -> io::Result<KeptCopy> {
        let stem = with_suffix(&self.file, &format!(".v{}", self.version));
        // 빈 파일로 이름을 먼저 차지해 이미 있는 것을 덮지 않는다.
        let path = reserve(&stem)?;
        if let Err(e) = crate::config::robust::retrying(|| fs::rename(&self.partial, &path))
            .map_err(named(&path))
        {
            let _ = fs::remove_file(&path);
            return Err(e);
        }
        // 전원이 나가도 이름이 남게 한다. 폴더를 동기화하지 못하는 파일 시스템에서는 넘어간다.
        #[cfg(unix)]
        if let Some(dir) = path.parent() {
            let _ = fs::File::open(dir).and_then(|dir| dir.sync_all());
        }
        Ok(KeptCopy {
            file: self.file.clone(),
            path,
        })
    }
}

impl Drop for PendingCopy {
    fn drop(&mut self) {
        // 이름을 얻었으면 이미 없다.
        let _ = fs::remove_file(&self.partial);
    }
}

impl KeptCopy {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 오래된 복사본을 지운다. 새 구조를 커밋한 뒤에 부른다.
    pub fn prune(self) {
        prune(&self.file, &self.path);
    }
}

/// 판 올림 잠금 파일(`<원본 이름>-upgrade`). 내용은 없다 — 지우지 않고 둔다(지우면 기다리던 쪽과 새로 연 쪽이 다른 파일을 잠근다).
pub fn upgrade_lock_path(file: &Path) -> PathBuf {
    with_suffix(file, "-upgrade")
}

/// `file`(SQLite)의 판 올림을 프로세스 사이에서 한 번에 하나만 하게 OS 파일 잠금을 쥔다(돌려준 파일을 버리면 풀린다, 프로세스가 죽어도
/// 풀린다).
///
/// 앞 판 파일을 여럿이 처음 함께 열면 먼저 온 하나가 복사하고 올리는 동안 쓰기 잠금을 오래 쥔다. 디스크가 느리면 나머지가 busy 대기
/// 2초를 넘겨 `database is locked` 로 떨어졌다(CI 의 Windows: 감사 로그 run 45519711273, 레지스트리 run 52604817271). 잠금은 줄을
/// 세우고, 기다린 쪽은 판을 다시 읽어 이미 올랐으면 쓰기 잠금 없이 넘어간다. 평상 쓰기(올림이 필요 없는 열기)는 이 잠금을 쥐지 않는다.
/// 쥔 뒤에도 `BEGIN IMMEDIATE` 안에서 판을 다시 읽는다 — 이 잠금을 모르는 판의 프로세스와도 맞게. 권고 잠금이라 이 잠금을 아는
/// 코드끼리만 줄을 선다. `wait` 안에 못 쥐면 `TimedOut`.
pub fn upgrade_lock(file: &Path, wait: Duration) -> io::Result<fs::File> {
    let path = upgrade_lock_path(file);
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let lock = options.open(&path).map_err(named(&path))?;
    let deadline = std::time::Instant::now() + wait;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(fs::TryLockError::WouldBlock) => {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!(
                        "{}: another process held the upgrade lock for {wait:?}",
                        path.display()
                    ),
                ));
            }
            Err(fs::TryLockError::Error(e)) => return Err(named(&path)(e)),
        }
    }
}

/// `<stem>`, `<stem>.1`, `<stem>.2` … 가운데 없는 첫 이름을 빈 파일로 만든다.
fn reserve(stem: &Path) -> io::Result<PathBuf> {
    let mut candidate = stem.to_path_buf();
    for n in 1u32.. {
        match private_new(&candidate) {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                candidate = with_suffix(stem, &format!(".{n}"));
            }
            Err(e) => return Err(named(&candidate)(e)),
        }
    }
    unreachable!("a free name exists")
}

/// `original` 의 복사본 가운데 최근 [`KEEP`] 개만 남긴다. `original` 은 복사본의 이름에서 `.v<버전>` 을 뺀 경로다(그 파일이 없어도
/// 된다). 방금 남긴 `newest` 는 시계가 뒤로 갔어도 가장 새것으로 친다.
///
/// 순서는 수정 시각이다: 지운 번호를 다시 쓰므로 이름의 번호는 순서가 아니다. 지우지 못해도 알리지 않는다 — 자료는 이미 올라갔고 다음
/// 올리기에서 다시 지운다.
pub(crate) fn prune(original: &Path, newest: &Path) {
    let Ok(mut copies) = copies_of(original) else {
        return;
    };
    copies.sort_by_key(|copy| Reverse((copy.path == newest, copy.modified, copy.number)));
    for old in copies.into_iter().skip(KEEP) {
        let _ = fs::remove_file(old.path);
    }
}

/// `file`(SQLite)의 복사본을 모두 지운다 — 기록을 지울 때 복사본에 든 같은 기록도 없앤다. 복사하다 죽은 앱이 남긴 조각도 지운다.
///
/// **부르는 쪽이 `file` 의 쓰기 잠금을 쥔다**(파일이 있으면). 그동안 다른 프로세스가 지울 기록이 든 복사본을 새로 만들지 못하고,
/// 조각도 지금 쓰는 것이 아니다. 하나라도 지우지 못하면 오류다.
pub fn remove_all(file: &Path) -> io::Result<()> {
    remove(file, |_| true)
}

/// `file`(SQLite)의 복사본 가운데 `cutoff` 보다 먼저 만든 것을 지운다. 안의 행은 모두 복사본보다 먼저 쓰였다.
pub fn remove_older(file: &Path, cutoff: SystemTime) -> io::Result<()> {
    remove(file, |modified| modified < cutoff)
}

fn remove(file: &Path, gone: impl Fn(SystemTime) -> bool) -> io::Result<()> {
    let mut paths: Vec<_> = copies_of(file)?
        .into_iter()
        .filter(|copy| gone(copy.modified))
        .map(|copy| copy.path)
        .collect();
    let partial = with_suffix(file, PARTIAL);
    if let Ok(m) = fs::symlink_metadata(&partial)
        && m.file_type().is_file()
        && gone(m.modified()?)
    {
        paths.push(partial);
    }
    for path in paths {
        match fs::remove_file(&path) {
            // 다른 프로세스가 먼저 지웠다.
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            result => result.map_err(named(&path))?,
        }
    }
    Ok(())
}

struct Copy {
    path: PathBuf,
    modified: SystemTime,
    number: (u32, u32),
}

/// 지워도 되는 `original` 의 복사본: 이름이 앱이 만드는 꼴과 정확히 같은 보통 파일. 링크, 폴더, 다른 이름은 넣지 않는다.
fn copies_of(original: &Path) -> io::Result<Vec<Copy>> {
    let (Some(dir), Some(name)) = (original.parent(), original.file_name()) else {
        return Ok(Vec::new());
    };
    let entries = match fs::read_dir(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.map_err(named(dir))?,
    };
    let mut copies = Vec::new();
    for entry in entries {
        let entry = entry.map_err(named(dir))?;
        let Some(number) = copy_number(&entry.file_name(), name) else {
            continue;
        };
        let path = entry.path();
        // 링크를 따르지 않는다.
        let metadata = match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            metadata => metadata.map_err(named(&path))?,
        };
        if metadata.file_type().is_file() {
            copies.push(Copy {
                modified: metadata.modified().map_err(named(&path))?,
                path,
                number,
            });
        }
    }
    Ok(copies)
}

/// 이름이 `<original>.v<버전>` 이나 `<original>.v<버전>.<번호>` 면 그 둘(번호가 없으면 0). 앱이 쓰지 않는 표기(`v01`, `.0`)는 아니다.
fn copy_number(name: &OsStr, original: &OsStr) -> Option<(u32, u32)> {
    fn number(text: &str) -> Option<u32> {
        let n: u32 = text.parse().ok()?;
        (n.to_string() == text).then_some(n)
    }
    let rest = name
        .to_str()?
        .strip_prefix(original.to_str()?)?
        .strip_prefix(".v")?;
    match rest.split_once('.') {
        None => Some((number(rest)?, 0)),
        Some((version, n)) => Some((number(version)?, number(n).filter(|n| *n > 0)?)),
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// 본인만 읽는 새 파일. 이미 있으면 오류다. Windows 에서는 방금 지운 이름이 잠깐 접근 거부로 남는다 — 다른 프로세스가 오래된
/// 복사본을 지우는 순간이라 다시 해 본다.
pub(crate) fn private_new(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    crate::config::robust::retrying(|| options.open(path))
}

fn named(path: &Path) -> impl Fn(io::Error) -> io::Error + '_ {
    move |e| io::Error::new(e.kind(), format!("{}: {e}", path.display()))
}

fn sqlite(e: rusqlite::Error) -> io::Error {
    let kind = match e.sqlite_error_code() {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => io::ErrorKind::ResourceBusy,
        Some(ErrorCode::DiskFull) => io::ErrorKind::StorageFull,
        _ => io::ErrorKind::Other,
    };
    io::Error::new(kind, e)
}

/// 경로를 SQL 값으로. unix 의 경로는 UTF-8 이 아닐 수 있어 바이트 그대로 준다.
fn path_value(path: &Path) -> io::Result<ToSqlOutput<'_>> {
    #[cfg(unix)]
    let bytes = {
        use std::os::unix::ffi::OsStrExt;
        path.as_os_str().as_bytes()
    };
    #[cfg(not(unix))]
    let bytes = path
        .to_str()
        .ok_or_else(|| io::Error::other(format!("{} is not Unicode", path.display())))?
        .as_bytes();
    Ok(ToSqlOutput::Borrowed(ValueRef::Text(bytes)))
}

#[cfg(test)]
mod tests;
