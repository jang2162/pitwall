//! 실행 기록(22-run-history-plan 「실행 기록과 로그」 — 무엇을 얼마나 두는지의 정본). `$STATE/runs/` 에 둔다.
//!
//! - **쓰기는 스레드 하나가 차례대로** 한다 — 실행의 시작 · 끝은 async 작업에서 오고, 가리기와 SQLite · 파일 쓰기는 블로킹이다. 읽기는
//!   밀린 쓰기를 기다린 뒤([`History::settle`]) 읽으므로 끝난 것을 본 창이 곧바로 물어도 그 줄이 있다.
//! - **쓰지 못해도 실행은 막지 않는다.** 경고 로그만 남긴다.
//! - **가리지 않은 로그는 이 스레드의 메모리 밖으로 나가지 않는다**([`mask`]). 비밀을 넘기지 않은 실행(`RunMeta::secrets` 가 `None` —
//!   `sql`)의 로그는 쓰지 않는다: 무엇을 가려야 하는지 모르는 출력을 쓰는 길이 없다.
//! - **앱이 죽었을 때**: 도는 실행의 줄은 `running` 으로 남는다. 다음에 켤 때 그 Host 가 쥐던 잠금 파일(`live/<host>.lock`)이 풀려 있으면
//!   `unknown` 으로 고친다. pid 가 아니라 잠금으로 보는 것은 같은 폴더를 쓰는 다른 프로세스(Desktop · Relay)가 살아 있을 수 있고,
//!   pid 는 다시 나가기 때문이다.
//! - 실행을 한 번도 띄우지 않으면 스레드도 파일도 만들지 않는다.

pub mod mask;
pub mod methods;
mod store;
pub mod tool;

use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use pw_core::config::ConfigStore;
use serde::{Deserialize, Serialize};

use super::{RunExit, RunId, RunInfo};
use mask::Secrets;
use store::Store;

pw_core::setting_keys! {
    pw_core::config::keys::SettingKey::new(
        "run.history.enabled",
        pw_core::config::keys::KeyKind::Bool,
        "실행 기록 저장. 끄면 이후의 실행은 기록과 로그를 남기지 않습니다",
        "Keep a history of runs. When off, later runs leave no record and no log",
    )
    .default_value(pw_core::config::keys::KeyDefault::Bool(true)),
    pw_core::config::keys::SettingKey::new(
        "run.history.logs",
        pw_core::config::keys::KeyKind::Bool,
        "끝난 실행의 로그를 비밀 값을 가려 7일 동안 저장. 6자보다 짧거나 형태가 바뀐 비밀 값은 가려지지 않습니다",
        "Keep the log of finished runs for 7 days with secret values masked. Secrets shorter than 6 characters or printed in another form are not masked",
    )
    .default_value(pw_core::config::keys::KeyDefault::Bool(true)),
}

const MIB: u64 = 1024 * 1024;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// 무엇을 얼마나 두는가. 시험은 줄여 쓴다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HistoryLimits {
    /// 기록 한 줄.
    pub records: Duration,
    /// 끝난 실행의 로그.
    pub logs: Duration,
    pub logs_per_project: usize,
    pub logs_total: u64,
    /// 로그 하나.
    pub log: usize,
    /// 정리의 간격.
    pub prune_every: Duration,
}

impl Default for HistoryLimits {
    fn default() -> Self {
        Self {
            records: 90 * DAY,
            logs: 7 * DAY,
            logs_per_project: 20,
            logs_total: 200 * MIB,
            log: 1024 * 1024,
            prune_every: DAY,
        }
    }
}

/// 지금 남기는가(전역 설정 `run.history.*` — 프로젝트 설정은 보지 않는다: 저장소를 받아 온 것만으로 기록이 꺼지지 않게).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HistorySettings {
    pub enabled: bool,
    pub logs: bool,
}

impl HistorySettings {
    pub fn read(global: &ConfigStore) -> Self {
        let snapshot = global.snapshot();
        let on = |key: &str| {
            snapshot
                .get("settings", key)
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true)
        };
        let enabled = on("run.history.enabled");
        Self {
            enabled,
            logs: enabled && on("run.history.logs"),
        }
    }
}

type SettingsSource = Arc<dyn Fn() -> HistorySettings + Send + Sync>;

/// How a recorded run ended.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RunOutcome {
    /// Not ended yet.
    Running,
    /// Ended — see `exit`.
    Exited,
    /// Pitwall quit unexpectedly while it ran, so how it ended is not known.
    Unknown,
}

/// Whether the log of a recorded run is kept.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RunLogState {
    /// The run has not ended; read it with `run_logs`.
    Running,
    Kept,
    /// Saving logs was turned off in the settings.
    Off,
    /// Logs of this kind of run are not saved (`sql` — the output holds query results).
    NotKept,
    /// Removed: older than 7 days, not among the project's latest 20, or over the total size.
    Expired,
    /// Pitwall quit unexpectedly before the log was saved.
    Lost,
    /// It could not be written.
    Failed,
}

/// 기록 한 줄.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// 줄의 차례(쪽 넘기기의 커서). 지운 번호를 다시 쓰지 않는다.
    pub id: i64,
    pub run_id: RunId,
    pub project_id: String,
    pub config: String,
    pub name: String,
    pub kind: String,
    pub config_type: Option<String>,
    pub by_agent: bool,
    pub client: Option<String>,
    pub worktree: Option<String>,
    pub cwd: Option<String>,
    pub profile: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub outcome: RunOutcome,
    pub exit: Option<RunExit>,
    pub stopped: bool,
    pub unexpected_exit: bool,
    pub restart_of: Option<RunId>,
    pub log: RunLogState,
    pub log_bytes: u64,
}

/// 끝난 실행의 로그 끝부분(가리기 전 — 쓰는 스레드가 가린다).
pub(super) struct Tail {
    pub window: Vec<u8>,
    /// `window` 앞에 출력이 더 있었다.
    pub cut: bool,
}

/// 실행의 끝.
pub(super) struct Ended {
    pub info: RunInfo,
    pub stopped: bool,
    /// 비밀을 모르는 실행이면 `None`.
    pub log: Option<(Tail, Secrets)>,
}

enum Job {
    Started(Box<RunInfo>, Option<String>),
    Ended(Box<Ended>),
    /// 앞의 일이 모두 끝났다고 알린다.
    Settle(Sender<()>),
}

/// 한 Host 의 실행 기록. 복제해도 같은 것이다.
#[derive(Clone)]
pub struct History {
    store: Arc<Store>,
    settings: SettingsSource,
    /// 쓰는 스레드. 처음 쓸 때 띄운다.
    writer: Arc<Mutex<Option<Sender<Job>>>>,
}

impl History {
    /// `$STATE/runs/`. 앞서 남긴 것이 있으면 뒤에서 고치고(앱이 죽은 실행) 정리한다. `host` 는 이 Host 를 가르는 글이다(실행 id 의 앞글).
    pub fn open(state: &Path, host: &str, limits: HistoryLimits, settings: SettingsSource) -> Self {
        let history = Self {
            store: Arc::new(Store::new(state.join("runs"), host.to_owned(), limits)),
            settings,
            writer: Arc::default(),
        };
        if history.store.exists() {
            history.writer();
        }
        history
    }

    pub fn limits(&self) -> HistoryLimits {
        self.store.limits()
    }

    pub(super) fn settings(&self) -> HistorySettings {
        (self.settings)()
    }

    fn writer(&self) -> Option<Sender<Job>> {
        let mut writer = self.writer.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(tx) = &*writer {
            return Some(tx.clone());
        }
        let (tx, jobs) = mpsc::channel();
        let (store, settings) = (Arc::clone(&self.store), Arc::clone(&self.settings));
        let every = store.limits().prune_every;
        let spawned = std::thread::Builder::new()
            .name("run-history".into())
            .spawn(move || {
                store.recover();
                loop {
                    match jobs.recv_timeout(every) {
                        Ok(Job::Started(info, config_type)) => store.started(&info, config_type),
                        Ok(Job::Ended(ended)) => store.ended(*ended, settings()),
                        Ok(Job::Settle(done)) => {
                            let _ = done.send(());
                        }
                        Err(RecvTimeoutError::Timeout) => store.prune(),
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            });
        match spawned {
            Ok(_) => {
                *writer = Some(tx.clone());
                Some(tx)
            }
            Err(e) => {
                tracing::warn!(target: "pw_run", %e, "cannot start the run history writer");
                None
            }
        }
    }

    pub(super) fn started(&self, info: RunInfo, config_type: Option<String>) {
        if let Some(writer) = self.writer() {
            let _ = writer.send(Job::Started(Box::new(info), config_type));
        }
    }

    pub(super) fn ended(&self, ended: Ended) {
        if let Some(writer) = self.writer() {
            let _ = writer.send(Job::Ended(Box::new(ended)));
        }
    }

    /// 지금까지 넘긴 것이 다 쓰일 때까지 기다린다(블로킹). 다 쓰였으면 참.
    pub fn settle(&self, wait: Duration) -> bool {
        let writer = self
            .writer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let Some(writer) = writer else {
            return true;
        };
        let (done, settled) = mpsc::channel();
        writer.send(Job::Settle(done)).is_ok() && settled.recv_timeout(wait).is_ok()
    }

    /// 밀린 쓰기를 기다리지 않고 지금 디스크에 있는 것(앱이 끝난 뒤 남는 것)을 본다.
    #[cfg(all(test, unix))] // 부르는 시험이 unix 에만 있다.
    pub(super) fn on_disk(&self, project_id: &str, run_id: &str) -> Option<Record> {
        self.store.get(project_id, run_id).unwrap()
    }

    /// 그 프로젝트의 기록, 최신부터(블로킹). 더 있으면 참.
    pub fn list(&self, query: &HistoryQuery) -> Result<(Vec<Record>, bool), String> {
        self.settle(READ_WAIT);
        self.store.list(query)
    }

    /// 프로젝트마다 마지막 시작 시각(Unix 밀리초, 블로킹).
    pub fn last_starts(&self) -> Result<std::collections::BTreeMap<String, i64>, String> {
        self.store.last_starts()
    }

    /// 그 프로젝트의 그 실행(블로킹).
    pub fn get(&self, project_id: &str, run_id: &str) -> Result<Option<Record>, String> {
        self.settle(READ_WAIT);
        self.store.get(project_id, run_id)
    }

    /// 저장한 로그(가린 바이트 — 블로킹). 없으면 `None`.
    pub fn log(&self, record: &Record) -> Result<Option<Vec<u8>>, String> {
        self.store.log(record)
    }

    /// 그 프로젝트의 끝난 기록과 로그를 모두 지운다(블로킹). 지운 기록의 수.
    pub fn clear(&self, project_id: &str) -> Result<usize, String> {
        self.settle(READ_WAIT);
        self.store.clear(project_id)
    }
}

/// 읽기 앞에 밀린 쓰기를 기다리는 상한 — 넘으면 있는 대로 읽는다.
const READ_WAIT: Duration = Duration::from_secs(2);

/// [`History::list`] 의 조건.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HistoryQuery {
    pub project_id: String,
    pub config: Option<String>,
    /// 이 줄보다 앞의(오래된) 것만.
    pub before: Option<i64>,
    pub limit: usize,
}

#[cfg(test)]
mod tests;
