//! 실행 기록의 디스크(22-run-history-plan RH-05). 실행 관리자를 지나는 것(가리기 · 설정 · 끄기)은 `runs::tests::history` 다.

use std::fs;
use std::path::PathBuf;

use super::*;
use crate::runs::{LaunchedBy, RunState, now_ms};

const LONG: Duration = Duration::from_secs(20);

struct Fixture {
    tmp: tempfile::TempDir,
    limits: HistoryLimits,
}

impl Fixture {
    fn new() -> Self {
        Self {
            tmp: tempfile::tempdir().unwrap(),
            limits: HistoryLimits::default(),
        }
    }

    fn dir(&self) -> PathBuf {
        self.tmp.path().join("runs")
    }

    fn open(&self, host: &str) -> History {
        History::open(
            self.tmp.path(),
            host,
            self.limits,
            Arc::new(|| HistorySettings {
                enabled: true,
                logs: true,
            }),
        )
    }

    fn logs(&self) -> Vec<String> {
        let mut out = Vec::new();
        for project in fs::read_dir(self.dir().join("logs")).into_iter().flatten() {
            for log in fs::read_dir(project.unwrap().path()).unwrap() {
                out.push(log.unwrap().file_name().into_string().unwrap());
            }
        }
        out.sort();
        out
    }
}

fn info(project: &str, run_id: &str, config: &str) -> RunInfo {
    RunInfo {
        run_id: run_id.to_owned(),
        project_id: project.to_owned(),
        config: config.to_owned(),
        name: format!("The {config}"),
        kind: "process".to_owned(),
        launched_by: LaunchedBy::Window { window: None },
        worktree: None,
        cwd: Some("/p".to_owned()),
        profile: None,
        pid: Some(1),
        state: RunState::Running,
        exit: None,
        started_at: now_ms(),
        ended_at: None,
        restart_of: None,
        log_start: 0,
        log_end: 0,
        ports: Vec::new(),
        ready: None,
        phase: None,
        unexpected_exit: false,
    }
}

/// 띄워 `code` 로 끝난 실행 하나.
fn ran(history: &History, mut info: RunInfo, code: i32, log: &str) {
    history.started(info.clone(), Some("command".to_owned()));
    info.exit = Some(RunExit {
        code: Some(code),
        signal: None,
        remote: None,
    });
    info.state = RunState::Exited;
    info.ended_at.get_or_insert_with(now_ms);
    history.ended(Ended {
        info,
        stopped: false,
        log: Some((
            Tail {
                window: log.as_bytes().to_vec(),
                cut: false,
            },
            Secrets::default(),
        )),
    });
}

fn all(history: &History, project: &str) -> Vec<Record> {
    let (records, more) = history
        .list(&HistoryQuery {
            project_id: project.to_owned(),
            limit: 100,
            ..HistoryQuery::default()
        })
        .unwrap();
    assert!(!more);
    records
}

fn ids(records: &[Record]) -> Vec<&str> {
    records.iter().map(|r| r.run_id.as_str()).collect()
}

/// 실행을 띄우기 전에는 아무것도 만들지 않는다. 띄운 뒤의 기록은 다시 켠 앱이 그대로 읽는다.
#[test]
fn a_record_outlives_the_app() {
    let f = Fixture::new();
    let history = f.open("h1");
    assert_eq!(all(&history, "p1"), Vec::new());
    assert!(!f.dir().exists(), "opening the history wrote to the disk");
    ran(&history, info("p1", "h1-1", "test"), 1, "boom\n");
    ran(&history, info("p2", "h1-2", "other"), 0, "x");
    assert!(history.settle(LONG));
    drop(history);

    let again = f.open("h2");
    let records = all(&again, "p1");
    assert_eq!(ids(&records), ["h1-1"]);
    let r = &records[0];
    assert_eq!(r.outcome, RunOutcome::Exited);
    assert_eq!(r.exit.as_ref().unwrap().code, Some(1));
    assert_eq!((r.log, r.log_bytes), (RunLogState::Kept, 5));
    assert_eq!(again.log(r).unwrap().unwrap(), b"boom\n");
    // 다른 프로젝트의 실행은 없는 것이다.
    assert_eq!(again.get("p1", "h1-2").unwrap(), None);
}

#[test]
fn the_list_is_read_in_pages_from_the_latest() {
    let f = Fixture::new();
    let history = f.open("h");
    for n in 1..=5 {
        let config = if n % 2 == 0 { "even" } else { "odd" };
        ran(&history, info("p", &format!("h-{n}"), config), 0, "");
    }
    let page = |before, config: Option<&str>| {
        history
            .list(&HistoryQuery {
                project_id: "p".to_owned(),
                config: config.map(str::to_owned),
                before,
                limit: 2,
            })
            .unwrap()
    };
    let (first, more) = page(None, None);
    assert_eq!((ids(&first), more), (vec!["h-5", "h-4"], true));
    let (second, more) = page(Some(first[1].id), None);
    assert_eq!((ids(&second), more), (vec!["h-3", "h-2"], true));
    let (last, more) = page(Some(second[1].id), None);
    assert_eq!((ids(&last), more), (vec!["h-1"], false));
    assert_eq!(ids(&page(None, Some("even")).0), ["h-4", "h-2"]);
}

/// 본인만 읽는다 — 앞서 있던 폴더의 권한이 넓어도 좁힌다.
#[cfg(unix)]
#[test]
fn only_the_owner_can_read_it() {
    use std::os::unix::fs::PermissionsExt as _;
    let f = Fixture::new();
    fs::create_dir(f.dir()).unwrap();
    fs::set_permissions(f.dir(), fs::Permissions::from_mode(0o755)).unwrap();
    let history = f.open("h");
    ran(&history, info("p", "h-1", "test"), 0, "log");
    assert!(history.settle(LONG));
    let mut seen = 0;
    let mut dirs = vec![f.dir()];
    while let Some(dir) = dirs.pop() {
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700, "{}", dir.display());
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                assert_eq!(mode(&path), 0o600, "{}", path.display());
                seen += 1;
            }
        }
    }
    // history.db · -wal · -shm · 잠금 · 로그.
    assert!(seen >= 3, "{seen}");
}

/// 로그는 기한 · 프로젝트마다의 수 · 합계 가운데 먼저 닿는 것으로 지우고, 기록은 남는다.
#[test]
fn old_logs_expire_and_their_records_stay() {
    let mut f = Fixture::new();
    f.limits.logs_per_project = 3;
    f.limits.logs_total = 25;
    let history = f.open("h");
    let mut old = info("a", "h-old", "x");
    old.ended_at = Some(now_ms() - 8 * 24 * 60 * 60 * 1000);
    ran(&history, old, 0, "1234567890");
    for n in 1..=4 {
        ran(&history, info("a", &format!("h-a{n}"), "x"), 0, "1234");
    }
    let kept = |project: &str| -> Vec<String> {
        all(&history, project)
            .iter()
            .filter(|r| r.log == RunLogState::Kept)
            .map(|r| r.run_id.clone())
            .collect()
    };
    assert_eq!(kept("a"), ["h-a4", "h-a3", "h-a2"]);
    // 다른 프로젝트의 큰 로그가 합계를 넘기면 오래된 것부터 빠진다.
    ran(&history, info("b", "h-b1", "x"), 0, "123456789012345678");
    assert_eq!(kept("b"), ["h-b1"]);
    assert_eq!(kept("a"), ["h-a4"]);
    assert_eq!(f.logs(), ["h-a4.log", "h-b1.log"]);
    let records = all(&history, "a");
    assert_eq!(records.len(), 5);
    let expired = records.iter().find(|r| r.run_id == "h-old").unwrap();
    assert_eq!(expired.log, RunLogState::Expired);
    assert_eq!(history.log(expired).unwrap(), None);
}

#[test]
fn records_are_removed_after_their_time() {
    let f = Fixture::new();
    let history = f.open("h");
    let day = 24 * 60 * 60 * 1000;
    let mut old = info("p", "h-1", "x");
    old.started_at = now_ms() - 91 * day;
    old.ended_at = Some(old.started_at + 1000);
    let mut newer = info("p", "h-2", "x");
    newer.started_at = now_ms() - 89 * day;
    newer.ended_at = Some(newer.started_at + 1000);
    ran(&history, old, 0, "");
    ran(&history, newer, 0, "");
    assert_eq!(ids(&all(&history, "p")), ["h-2"]);
}

/// 앱이 죽었다: 끝을 쓰지 못한 실행은 다음에 켤 때 「결과를 모름」 이다. 같은 폴더를 쓰는 산 Host 의 도는 실행은 그대로다.
#[test]
fn only_the_runs_of_a_dead_host_become_unknown() {
    let f = Fixture::new();
    let (dead, alive) = (f.open("dead"), f.open("alive"));
    dead.started(info("p", "dead-1", "x"), None);
    alive.started(info("p", "alive-1", "x"), None);
    assert!(dead.settle(LONG) && alive.settle(LONG));
    // 프로세스가 죽으면 OS 가 잠금을 푼다 — 여기서는 연결을 버려 흉내 낸다.
    let store = Arc::downgrade(&dead.store);
    drop(dead);
    while store.strong_count() > 0 {
        std::thread::yield_now();
    }
    let next = f.open("next");
    let records = all(&next, "p");
    let outcome = |id: &str| {
        let r = records.iter().find(|r| r.run_id == id).unwrap();
        (r.outcome, r.log, r.ended_at)
    };
    assert_eq!(
        outcome("dead-1"),
        (RunOutcome::Unknown, RunLogState::Lost, None)
    );
    assert_eq!(
        outcome("alive-1"),
        (RunOutcome::Running, RunLogState::Running, None)
    );
    // 산 Host 는 제 실행의 끝을 그대로 적는다.
    let mut done = info("p", "alive-1", "x");
    done.exit = Some(RunExit::default());
    alive.ended(Ended {
        info: done,
        stopped: true,
        log: None,
    });
    assert!(alive.settle(LONG));
    let r = next.get("p", "alive-1").unwrap().unwrap();
    assert_eq!(
        (r.outcome, r.stopped, r.log),
        (RunOutcome::Exited, true, RunLogState::NotKept)
    );
}

#[test]
fn clearing_removes_one_projects_ended_runs() {
    let f = Fixture::new();
    let history = f.open("h");
    ran(&history, info("a", "h-1", "x"), 0, "log");
    ran(&history, info("b", "h-2", "x"), 0, "log");
    history.started(info("a", "h-3", "x"), None);
    assert_eq!(history.clear("a").unwrap(), 1);
    assert_eq!(ids(&all(&history, "a")), ["h-3"]);
    assert_eq!(ids(&all(&history, "b")), ["h-2"]);
    assert_eq!(f.logs(), ["h-2.log"]);
    // 지운 번호를 다시 쓰지 않는다 — 앞서 받은 쪽의 커서가 다른 줄을 가리키지 않게.
    ran(&history, info("a", "h-4", "x"), 0, "");
    assert!(all(&history, "a")[0].id > 3);
}

/// 기록을 지우면 복사본도 지운다. 복사본을 못 지우면 기록도 로그도 지우지 않고 실패한다.
#[test]
fn clearing_removes_the_copies_too() {
    let f = Fixture::new();
    let history = f.open("h");
    ran(&history, info("a", "h-1", "x"), 0, "log");
    assert!(history.settle(LONG));
    let copies = || {
        let mut names: Vec<String> = fs::read_dir(f.dir())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.contains(".v"))
            .collect();
        names.sort();
        names
    };
    for name in ["history.db.v1", "history.db.v1.1", "history.db.v1.bak"] {
        fs::write(f.dir().join(name), "x").unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |mode| fs::set_permissions(f.dir(), fs::Permissions::from_mode(mode)).unwrap();
        mode(0o500);
        let error = history.clear("a").unwrap_err();
        mode(0o700);
        assert!(error.contains("history.db.v1"), "{error}");
        assert_eq!(ids(&all(&history, "a")), ["h-1"]);
        assert_eq!(f.logs(), ["h-1.log"]);
    }
    assert_eq!(history.clear("a").unwrap(), 1);
    assert_eq!(copies(), ["history.db.v1.bak"]);
}

/// 정리는 기록의 기한보다 먼저 만든 복사본도 지운다.
#[test]
fn copies_are_removed_after_the_time_of_the_records() {
    let f = Fixture::new();
    let history = f.open("h");
    ran(&history, info("p", "h-1", "x"), 0, "");
    assert!(history.settle(LONG));
    for (name, days) in [("history.db.v1", 91), ("history.db.v1.1", 89)] {
        let path = f.dir().join(name);
        fs::write(&path, "x").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60))
            .unwrap();
    }
    ran(&history, info("p", "h-2", "x"), 0, "");
    assert!(history.settle(LONG));
    assert!(!f.dir().join("history.db.v1").exists());
    assert!(f.dir().join("history.db.v1.1").exists());
}

/// 줄을 고치기 전에 죽어 남은 로그 파일은 다음에 켤 때 지운다.
#[test]
fn a_log_without_a_record_is_removed() {
    let f = Fixture::new();
    let history = f.open("h");
    ran(&history, info("p", "h-1", "x"), 0, "log");
    assert!(history.settle(LONG));
    fs::write(f.dir().join("logs/p/h-9.log"), "left over").unwrap();
    fs::write(f.dir().join("logs/p/.tmp-x"), "left over").unwrap();
    let next = f.open("next");
    assert!(next.settle(LONG));
    assert_eq!(f.logs(), ["h-1.log"]);
}

/// 프로젝트 · 실행 id 는 경로의 한 마디다. 그 꼴이 아니면 쓰지 않는다.
#[test]
fn an_id_that_is_a_path_is_not_written() {
    let f = Fixture::new();
    let history = f.open("h");
    ran(&history, info("../../escape", "h-1", "x"), 0, "log");
    assert_eq!(all(&history, "../../escape")[0].log, RunLogState::Failed);
    assert_eq!(f.logs(), Vec::<String>::new());
    assert!(!f.tmp.path().join("escape").exists());
}
