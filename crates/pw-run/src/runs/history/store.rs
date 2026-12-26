//! 실행 기록의 디스크(`$STATE/runs/`): `history.db`(SQLite), 끝난 실행의 가린 로그 `logs/<프로젝트>/<runId>.log`, 산 Host 의 잠금
//! `live/<host>.lock`. 폴더는 0700, 파일은 0600 이다. 같은 폴더를 여러 프로세스(Desktop · Relay)가 함께 쓴다.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use pw_core::copies::{self, PendingCopy};
use pw_core::registry::state::valid_id;
use rusqlite::{Connection, OptionalExtension as _, Row, TransactionBehavior, params};

use super::{Ended, HistoryLimits, HistoryQuery, HistorySettings, Record, RunLogState, RunOutcome};
use crate::runs::{LaunchedBy, RunExit, RunInfo, now_ms};

const FILE: &str = "history.db";
const LOGS: &str = "logs";
const LIVE: &str = "live";
const BUSY: Duration = Duration::from_secs(2);
/// 잠금 파일을 만든 뒤 잠글 때까지 봐주는 시간.
const LOCK_GRACE: Duration = Duration::from_secs(60);

/// 판 `i` → `i + 1`. id 는 `AUTOINCREMENT` — 지운 번호를 다시 쓰지 않는다(쪽 넘기기의 커서다).
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE runs (
         id          INTEGER PRIMARY KEY AUTOINCREMENT,
         run_id      TEXT NOT NULL UNIQUE,
         host        TEXT NOT NULL,
         project_id  TEXT NOT NULL,
         config      TEXT NOT NULL,
         name        TEXT NOT NULL,
         kind        TEXT NOT NULL,
         config_type TEXT,
         by_agent    INTEGER NOT NULL,
         client      TEXT,
         worktree    TEXT,
         cwd         TEXT,
         profile     TEXT,
         started_at  INTEGER NOT NULL,
         ended_at    INTEGER,
         outcome     TEXT NOT NULL,
         exit_code   INTEGER,
         exit_signal TEXT,
         stopped     INTEGER NOT NULL DEFAULT 0,
         unexpected  INTEGER NOT NULL DEFAULT 0,
         restart_of  TEXT,
         log         TEXT NOT NULL,
         log_bytes   INTEGER NOT NULL DEFAULT 0
     );
     CREATE INDEX runs_project ON runs(project_id, id);
     CREATE INDEX runs_started ON runs(started_at);
     CREATE INDEX runs_open ON runs(host) WHERE outcome = 'running';
     CREATE INDEX runs_logs ON runs(ended_at) WHERE log = 'kept';",
    // `RunExit::remote` 의 JSON. 칸만 더해 앞 판의 앱도 같은 파일을 읽고 쓴다.
    "ALTER TABLE runs ADD COLUMN exit_remote TEXT;",
];

#[allow(clippy::cast_possible_truncation)] // 단계는 몇 개다.
const SCHEMA: u32 = MIGRATIONS.len() as u32;

const COLUMNS: &str = "id, run_id, project_id, config, name, kind, config_type, by_agent, client, worktree, cwd, profile,
     started_at, ended_at, outcome, exit_code, exit_signal, stopped, unexpected, restart_of, log, log_bytes, exit_remote";

pub(super) struct Store {
    dir: PathBuf,
    host: String,
    limits: HistoryLimits,
    open: Mutex<Option<Opened>>,
}

struct Opened {
    conn: Connection,
    /// 이 Host 가 살아 있다는 잠금. 프로세스가 어떻게 끝나든 OS 가 푼다.
    _live: fs::File,
}

impl Store {
    pub fn new(dir: PathBuf, host: String, limits: HistoryLimits) -> Self {
        Self {
            dir,
            host,
            limits,
            open: Mutex::default(),
        }
    }

    pub fn limits(&self) -> HistoryLimits {
        self.limits
    }

    pub fn exists(&self) -> bool {
        self.dir.join(FILE).is_file()
    }

    /// 켤 때 한 번: 앞서 죽은 Host 의 실행을 「결과를 모름」 으로 고치고, 줄 없는 로그 파일을 지우고, 정리한다.
    pub fn recover(&self) {
        if !self.exists() {
            return;
        }
        self.warn("recover", self.with(|conn| self.close_dead_hosts(conn)));
        self.prune();
        self.warn("sweep", self.sweep());
    }

    pub fn started(&self, info: &RunInfo, config_type: Option<String>) {
        let (by_agent, client) = match &info.launched_by {
            LaunchedBy::Window { .. } => (false, None),
            LaunchedBy::Agent { client, .. } => (true, client.as_deref()),
        };
        let written = self.with(|conn| {
            conn.execute(
                "INSERT INTO runs (run_id, host, project_id, config, name, kind, config_type, by_agent, client, worktree,
                                   cwd, profile, started_at, outcome, restart_of, log)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'running', ?14, 'running')",
                params![
                    info.run_id,
                    self.host,
                    info.project_id,
                    info.config,
                    info.name,
                    info.kind,
                    config_type,
                    by_agent,
                    client,
                    info.worktree,
                    info.cwd,
                    info.profile,
                    info.started_at,
                    info.restart_of,
                ],
            )
        });
        self.warn("record a started run", written);
    }

    pub fn ended(&self, ended: Ended, settings: HistorySettings) {
        let Ended { info, stopped, log } = ended;
        let (state, bytes) = match log {
            _ if !settings.logs => (RunLogState::Off, 0),
            None => (RunLogState::NotKept, 0),
            Some((tail, secrets)) => {
                let masked = secrets.mask_tail(&tail.window, tail.cut, self.limits.log);
                drop(tail);
                match self.write_log(&info.project_id, &info.run_id, &masked) {
                    Ok(()) => (RunLogState::Kept, masked.len()),
                    Err(e) => {
                        tracing::warn!(target: "pw_run", run = %info.run_id, %e, "cannot save the log of a finished run");
                        (RunLogState::Failed, 0)
                    }
                }
            }
        };
        let exit = info.exit.unwrap_or_default();
        let written = self.with(|conn| {
            conn.execute(
                "UPDATE runs SET outcome = 'exited', ended_at = ?2, exit_code = ?3, exit_signal = ?4, stopped = ?5,
                                 unexpected = ?6, log = ?7, log_bytes = ?8, exit_remote = ?9
                 WHERE run_id = ?1 AND outcome = 'running'",
                params![
                    info.run_id,
                    info.ended_at.unwrap_or_else(now_ms),
                    exit.code,
                    exit.signal,
                    stopped,
                    info.unexpected_exit,
                    log_name(state),
                    i64::try_from(bytes).unwrap_or(i64::MAX),
                    exit.remote.and_then(|r| serde_json::to_string(&r).ok()),
                ],
            )
        });
        // 줄이 없으면(시작을 쓰지 못했다 · 그사이 지웠다) 로그도 두지 않는다 — 찾을 길이 없는 파일이 된다.
        if !matches!(written, Ok(1)) {
            let _ = fs::remove_file(self.log_path(&info.project_id, &info.run_id));
        }
        self.warn("record a finished run", written);
        self.prune();
    }

    /// 기한 · 수 · 합계를 넘은 것을 지운다. 기록의 기한보다 먼저 만든 복사본([`copies`])도 지운다.
    pub fn prune(&self) {
        if !self.exists() {
            return;
        }
        let now = now_ms();
        let before = |age: Duration| now - i64::try_from(age.as_millis()).unwrap_or(i64::MAX);
        if let Some(cutoff) = SystemTime::now().checked_sub(self.limits.records) {
            let removed = copies::remove_older(&self.dir.join(FILE), cutoff);
            self.warn("remove expired copies", removed.map_err(|e| e.to_string()));
        }
        let gone = self.with(|conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let mut gone: Vec<(String, String)> = Vec::new();
            {
                let mut kept = tx.prepare(
                    "SELECT project_id, run_id, ended_at, log_bytes FROM runs WHERE log = 'kept'
                     ORDER BY ended_at DESC, id DESC",
                )?;
                let mut rows = kept.query([])?;
                let mut of_project = std::collections::HashMap::<String, usize>::new();
                let mut total = 0u64;
                while let Some(row) = rows.next()? {
                    let (project, run): (String, String) = (row.get(0)?, row.get(1)?);
                    let ended: i64 = row.get(2)?;
                    let bytes = u64::try_from(row.get::<_, i64>(3)?).unwrap_or(0);
                    let count = of_project.entry(project.clone()).or_default();
                    if ended < before(self.limits.logs)
                        || *count >= self.limits.logs_per_project
                        || total + bytes > self.limits.logs_total
                    {
                        gone.push((project, run));
                    } else {
                        *count += 1;
                        total += bytes;
                    }
                }
                let mut expire =
                    tx.prepare("UPDATE runs SET log = 'expired', log_bytes = 0 WHERE run_id = ?1")?;
                for (_, run) in &gone {
                    expire.execute([run])?;
                }
            }
            tx.execute(
                "DELETE FROM runs WHERE started_at < ?1 AND outcome != 'running'",
                [before(self.limits.records)],
            )?;
            tx.commit()?;
            Ok(gone)
        });
        match gone {
            Ok(gone) => self.remove_logs(&gone),
            Err(_) => self.warn("prune", gone),
        }
    }

    pub fn list(&self, query: &HistoryQuery) -> Result<(Vec<Record>, bool), String> {
        if !self.exists() {
            return Ok((Vec::new(), false));
        }
        let mut records = self.with(|conn| {
            conn.prepare(&format!(
                "SELECT {COLUMNS} FROM runs
                 WHERE project_id = ?1 AND (?2 IS NULL OR config = ?2) AND (?3 IS NULL OR id < ?3)
                 ORDER BY id DESC LIMIT ?4"
            ))?
            .query_map(
                params![
                    query.project_id,
                    query.config,
                    query.before,
                    i64::try_from(query.limit.saturating_add(1)).unwrap_or(i64::MAX),
                ],
                record,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()
        })?;
        let more = records.len() > query.limit;
        records.truncate(query.limit);
        Ok((records, more))
    }

    pub fn last_starts(&self) -> Result<std::collections::BTreeMap<String, i64>, String> {
        if !self.exists() {
            return Ok(Default::default());
        }
        self.with(|conn| {
            conn.prepare("SELECT project_id, MAX(started_at) FROM runs GROUP BY project_id")?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
    }

    pub fn get(&self, project_id: &str, run_id: &str) -> Result<Option<Record>, String> {
        if !self.exists() {
            return Ok(None);
        }
        self.with(|conn| {
            conn.query_row(
                &format!("SELECT {COLUMNS} FROM runs WHERE project_id = ?1 AND run_id = ?2"),
                params![project_id, run_id],
                record,
            )
            .optional()
        })
    }

    pub fn log(&self, record: &Record) -> Result<Option<Vec<u8>>, String> {
        if record.log != RunLogState::Kept {
            return Ok(None);
        }
        let path = self.log_path(&record.project_id, &record.run_id);
        match fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    }

    /// 복사본([`copies`])은 모두 지운다: 그 프로젝트의 기록이 거기에도 있다. 하나라도 못 지우면 기록도 지우지 않고 오류다.
    pub fn clear(&self, project_id: &str) -> Result<usize, String> {
        let file = self.dir.join(FILE);
        if !self.exists() {
            return copies::remove_all(&file)
                .map(|()| 0)
                .map_err(|e| e.to_string());
        }
        let gone = self.with(|conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let gone = tx
                .prepare("SELECT project_id, run_id FROM runs WHERE project_id = ?1 AND outcome != 'running'")?
                .query_map([project_id], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
            tx.execute(
                "DELETE FROM runs WHERE project_id = ?1 AND outcome != 'running'",
                [project_id],
            )?;
            copies::remove_all(&file).map_err(copy_failed)?;
            tx.commit()?;
            Ok(gone)
        })?;
        self.remove_logs(&gone);
        Ok(gone.len())
    }

    fn close_dead_hosts(&self, conn: &mut Connection) -> rusqlite::Result<()> {
        let hosts = conn
            .prepare("SELECT DISTINCT host FROM runs WHERE outcome = 'running' AND host != ?1")?
            .query_map([&self.host], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for host in hosts.iter().filter(|host| !self.lives(host)) {
            let n = conn.execute(
                "UPDATE runs SET outcome = 'unknown', log = 'lost' WHERE host = ?1 AND outcome = 'running'",
                [host],
            )?;
            tracing::info!(target: "pw_run", runs = n, "marked the runs of a Pitwall that quit unexpectedly");
        }
        Ok(())
    }

    /// 그 Host 가 아직 살아 있는가 — 잠금을 쥐고 있으면 살아 있다.
    fn lives(&self, host: &str) -> bool {
        if !valid_id(host) {
            return false;
        }
        match fs::File::open(self.live_path(host)) {
            Ok(file) => matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)),
            Err(_) => false,
        }
    }

    /// 쓸모없어진 파일: 죽은 Host 의 잠금, 기록에 없는 로그(로그를 쓴 뒤 줄을 고치기 전에 죽었다).
    fn sweep(&self) -> Result<(), String> {
        for name in names(&self.dir.join(LIVE)) {
            // 막 켜진 Host 는 파일을 만들고 아직 잠그지 않았을 수 있다 — 그때 지우면 살아 있는 Host 가 죽은 것으로 보인다.
            let old = fs::metadata(self.dir.join(LIVE).join(&name))
                .and_then(|m| m.modified())
                .is_ok_and(|at| at.elapsed().is_ok_and(|age| age > LOCK_GRACE));
            if let Some(host) = name.strip_suffix(".lock")
                && old
                && host != self.host
                && !self.lives(host)
            {
                let _ = fs::remove_file(self.live_path(host));
            }
        }
        for project in names(&self.dir.join(LOGS)) {
            let dir = self.dir.join(LOGS).join(&project);
            for name in names(&dir) {
                let run = name.strip_suffix(".log").unwrap_or(&name);
                // 다른 프로세스가 지금 쓰는 것은 건드리지 않는다 — 그 실행의 줄은 아직 `running` 이다.
                let used = self
                    .get(&project, run)?
                    .is_some_and(|r| matches!(r.log, RunLogState::Kept | RunLogState::Running));
                if !used {
                    let _ = fs::remove_file(dir.join(&name));
                }
            }
            let _ = fs::remove_dir(&dir);
        }
        Ok(())
    }

    fn live_path(&self, host: &str) -> PathBuf {
        self.dir.join(LIVE).join(format!("{host}.lock"))
    }

    fn log_path(&self, project_id: &str, run_id: &str) -> PathBuf {
        self.dir
            .join(LOGS)
            .join(project_id)
            .join(format!("{run_id}.log"))
    }

    fn write_log(&self, project_id: &str, run_id: &str, bytes: &[u8]) -> io::Result<()> {
        // 경로의 두 마디 모두 우리가 만든 id 다. 아니면 폴더 밖에 쓸 수 있다.
        if !valid_id(project_id) || !valid_id(run_id) {
            return Err(io::Error::other("not a project or run id"));
        }
        let path = self.log_path(project_id, run_id);
        let dir = path.parent().expect("a log is in a folder");
        private_dir(dir)?;
        // 이름이 붙기 전부터 본인만 읽는다(`tempfile` 은 0600 으로 만든다). 쓰다 죽으면 이름 없는 조각이 남지 않는다.
        let mut file = tempfile::Builder::new().prefix(".tmp-").tempfile_in(dir)?;
        file.write_all(bytes)?;
        file.persist(&path).map(drop).map_err(|e| e.error)
    }

    fn remove_logs(&self, runs: &[(String, String)]) {
        for (project, run) in runs {
            let path = self.log_path(project, run);
            if let Err(e) = fs::remove_file(&path)
                && e.kind() != io::ErrorKind::NotFound
            {
                tracing::warn!(target: "pw_run", path = %path.display(), %e, "cannot remove the log of a run");
            }
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>) -> Result<T, String> {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if open.is_none() {
            *open = Some(self.connect()?);
        }
        let result = f(&mut open.as_mut().expect("just opened").conn);
        result.map_err(|e| format!("{}: {e}", self.dir.join(FILE).display()))
    }

    fn connect(&self) -> Result<Opened, String> {
        let at = |path: &Path| {
            let path = path.display().to_string();
            move |e: io::Error| format!("{path}: {e}")
        };
        private_dir(&self.dir).map_err(at(&self.dir))?;
        let live_dir = self.dir.join(LIVE);
        private_dir(&live_dir).map_err(at(&live_dir))?;
        let live_path = self.live_path(&self.host);
        private_file(&live_path).map_err(at(&live_path))?;
        let live = fs::File::open(&live_path).map_err(at(&live_path))?;
        live.lock().map_err(at(&live_path))?;
        let file = self.dir.join(FILE);
        private_file(&file).map_err(at(&file))?;
        let conn = open_db(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        Ok(Opened { conn, _live: live })
    }

    fn warn<T>(&self, what: &str, result: Result<T, String>) {
        if let Err(e) = result {
            tracing::warn!(target: "pw_run", %e, what, "the run history was not updated");
        }
    }
}

fn copy_failed(e: io::Error) -> rusqlite::Error {
    rusqlite::Error::InvalidPath(PathBuf::from(e.to_string()))
}

fn open_db(file: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(file)?;
    conn.busy_timeout(BUSY)?;
    let _ =
        conn.pragma_update_and_check(None, "journal_mode", "wal", |row| row.get::<_, String>(0));
    // 앱이 죽어도 커밋한 것은 남는다. 전원이 나갈 때 마지막 몇 줄을 잃는 것은 받아들인다 — 실행마다 디스크를 기다리지 않는다.
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    let version: u32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version < SCHEMA {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // 다른 프로세스가 먼저 올렸을 수 있다 — 잠금 안에서 다시 본다.
        let version: u32 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version < SCHEMA {
            let copy = copies::copy_database(file, version, BUSY).map_err(copy_failed)?;
            for step in &MIGRATIONS[version as usize..] {
                tx.execute_batch(step)?;
            }
            tx.pragma_update(None, "user_version", SCHEMA)?;
            let kept = copy
                .map(PendingCopy::keep)
                .transpose()
                .map_err(copy_failed)?;
            tx.commit()?;
            if let Some(kept) = kept {
                kept.prune();
            }
        }
    }
    Ok(conn)
}

fn record(row: &Row<'_>) -> rusqlite::Result<Record> {
    let outcome = match row.get_ref(14)?.as_str()? {
        "running" => RunOutcome::Running,
        "exited" => RunOutcome::Exited,
        // 뒤 판이 더한 값도 「모름」 이다.
        _ => RunOutcome::Unknown,
    };
    let exit = RunExit {
        code: row.get(15)?,
        signal: row.get(16)?,
        // 뒤 판이 더한 까닭은 읽지 못한다 — 끝 코드 없이 보인다.
        remote: row
            .get::<_, Option<String>>(22)?
            .and_then(|text| serde_json::from_str(&text).ok()),
    };
    Ok(Record {
        id: row.get(0)?,
        run_id: row.get(1)?,
        project_id: row.get(2)?,
        config: row.get(3)?,
        name: row.get(4)?,
        kind: row.get(5)?,
        config_type: row.get(6)?,
        by_agent: row.get(7)?,
        client: row.get(8)?,
        worktree: row.get(9)?,
        cwd: row.get(10)?,
        profile: row.get(11)?,
        started_at: row.get(12)?,
        ended_at: row.get(13)?,
        exit: (outcome == RunOutcome::Exited).then_some(exit),
        outcome,
        stopped: row.get(17)?,
        unexpected_exit: row.get(18)?,
        restart_of: row.get(19)?,
        log: log_state(row.get_ref(20)?.as_str()?),
        log_bytes: u64::try_from(row.get::<_, i64>(21)?).unwrap_or(0),
    })
}

const LOG_STATES: [(RunLogState, &str); 7] = [
    (RunLogState::Running, "running"),
    (RunLogState::Kept, "kept"),
    (RunLogState::Off, "off"),
    (RunLogState::NotKept, "not_kept"),
    (RunLogState::Expired, "expired"),
    (RunLogState::Lost, "lost"),
    (RunLogState::Failed, "failed"),
];

fn log_name(state: RunLogState) -> &'static str {
    LOG_STATES
        .iter()
        .find(|(s, _)| *s == state)
        .map_or("failed", |(_, name)| name)
}

fn log_state(name: &str) -> RunLogState {
    LOG_STATES
        .iter()
        .find(|(_, n)| *n == name)
        .map_or(RunLogState::Failed, |(state, _)| *state)
}

fn names(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect()
}

/// 0700 폴더. 이미 있으면 권한을 좁힌다 — 이 폴더들은 우리만 만든다.
fn private_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    fs::create_dir_all(dir)
}

/// 0600 파일(없으면 만든다). SQLite 는 `-wal` · `-shm` 을 본 파일과 같은 권한으로 만든다.
fn private_file(file: &Path) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
        options.mode(0o600).open(file)?;
        fs::set_permissions(file, fs::Permissions::from_mode(0o600))
    }
    #[cfg(not(unix))]
    options.open(file).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn old_file(file: &Path) {
        let conn = Connection::open(file).unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute(
            "INSERT INTO runs (run_id, host, project_id, config, name, kind, by_agent, started_at, outcome, log)
             VALUES ('r', 'h', 'p', 'c', 'n', 'shell', 0, 1, 'exited', 'none')",
            [],
        )
        .unwrap();
    }

    fn state(file: &Path) -> (u32, i64) {
        let conn = Connection::open(file).unwrap();
        (
            conn.pragma_query_value(None, "user_version", |r| r.get(0))
                .unwrap(),
            conn.query_row("SELECT COUNT(*) FROM runs", [], |r| r.get(0))
                .unwrap(),
        )
    }

    /// 구조를 올리면 올리기 전의 파일이 옆에 하나 남는다 — 여럿이 동시에 열어도 하나다. 새 파일은 남기지 않는다.
    #[test]
    fn an_upgrade_keeps_one_copy_of_the_older_file() {
        const OPENERS: usize = 6;
        for round in 0..10 {
            let tmp = tempfile::tempdir().unwrap();
            let file = tmp.path().join(FILE);
            old_file(&file);
            let barrier = std::sync::Barrier::new(OPENERS);
            std::thread::scope(|scope| {
                for _ in 0..OPENERS {
                    scope.spawn(|| {
                        barrier.wait();
                        open_db(&file).map(drop).unwrap();
                    });
                }
            });
            assert_eq!(state(&file), (SCHEMA, 1), "round {round}");
            let mut left = names(tmp.path());
            // 여러 연결이 한꺼번에 닫히면 SQLite 가 `-wal` · `-shm` 을 남기기도 한다.
            left.retain(|name| !name.ends_with("-wal") && !name.ends_with("-shm"));
            left.sort();
            assert_eq!(left, ["history.db", "history.db.v1"], "round {round}");
            assert_eq!(state(&tmp.path().join("history.db.v1")), (1, 1));
        }
        let new = tempfile::tempdir().unwrap();
        drop(open_db(&new.path().join(FILE)).unwrap());
        assert_eq!(names(new.path()), ["history.db"]);
    }

    /// 복사하지 못하면 구조를 올리지 않고 열기가 실패한다.
    #[test]
    fn without_a_copy_the_file_is_not_upgraded() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join(FILE);
        old_file(&file);
        let blocker = tmp.path().join("history.db.copying");
        fs::create_dir(&blocker).unwrap();
        let error = open_db(&file).map(drop).unwrap_err().to_string();
        assert!(error.contains("cannot keep a copy"), "{error}");
        assert_eq!(state(&file), (1, 1));
        fs::remove_dir(&blocker).unwrap();
        drop(open_db(&file).unwrap());
        assert_eq!(state(&file), (SCHEMA, 1));
    }
}
