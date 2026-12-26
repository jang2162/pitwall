//! 실행(`docs/design/02-tech-stack.md` 「레포 구조」 의 `pw-run`). 내장 터미널의 PTY 세션(M1-08), 실행 구성(M6-01), 같은 PTY 위의
//! 실행 관리자(M6-02).
//!
//! - [`config`]: 실행 구성 `.pitwall/run/<id>.toml` 의 타입 · 읽기 · 쓰기 · argv · `run.config.*` RPC.
//! - [`detect`]: 태스크 감지 — 파일 없는 가상 구성(`run.config.list` 의 `detected`)과 감지기 목록.
//! - [`env`]: 실행의 env — `.env` 문법 · 덮는 순서(런타임 → `env_file` → `env` → 프로필) · 「사람이 본 구성」 해시의 env 입력(M6-03 — 해시는 [`seen`]).
//! - [`seen`]: 「사람이 본 구성」 해시의 내용(M6-11 — 저장 · 판정은 `pw_core::registry::run_seen`).
//! - [`shell`]: 띄울 셸의 argv 와 환경(결정 M1-D14).
//! - `integration`(유닉스): 셸의 시작 파일 뒤에 런타임 제공자의 PATH 를 다시 앞에 둔다.
//! - [`pty`]: PTY 하나 — 상한 있는 출력 버퍼, 순서 지키는 입력, 크기, 끝내기.
//! - [`methods`]: `terminal.*` RPC.
//! - [`hosted`]: Host 수명 터미널(원격 Host — 18-m7-plan M7-09 ②). 떼기 · 다시 붙기 · 목록.
//! - [`runs`]: 실행 관리자(M6-02) — Host 범위의 실행 · 로그 링 버퍼 · 프로세스 트리 끝내기, `run.*` RPC.
//!
//! **로컬 Host 의 터미널**([`Lifetime::Connection`])은 그것을 연 `terminal.create` 스트림과 수명이 같다. 스트림이 어떻게 끝나든(셸 종료, `terminal.close`, `stream.cancel`,
//! 연결이 닫혀 세션이 스트림을 버림) 셸의 세션에 든 프로세스를 모두 끝낸다. 앱이 끝날 때는 Drop 이 돌지 않으므로(Tauri 는
//! `std::process::exit` 로 끝난다) 앱이 [`shutdown`] 을 부른다.
//!
//! `terminalId` 는 그 터미널을 연 RPC 세션(연결) 안에서만 유효하다 — 다른 창 · 다른 연결이 같은 번호로 부르면 없는 터미널이다
//! (03-architecture.md 「RPC 설계」).
//!
//! **원격 Host(Relay)의 터미널**([`Lifetime::Host`])은 실행처럼 Host 의 것이다 — 연결이 닫혀도 떼어진 터미널로 남고
//! `terminal.attach { terminalId, since }` 로 다시 붙는다. `terminalId` 는 Host 안에서 유일하고 그 프로젝트의 창만 쓴다([`hosted`]).

pub mod config;
pub mod detect;
pub mod env;
pub mod hosted;
#[cfg(unix)]
pub mod integration;
pub mod methods;
pub mod piped;
pub mod pty;
pub mod runs;
pub mod seen;
pub mod shell;
#[cfg(unix)]
mod tree;
#[cfg(unix)]
mod unix_pty;

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pw_core::config::ConfigStore;
use pw_core::registry::exec::{ExecGrant, Launch, exec_grant};
use pw_core::registry::path::{WorktreeRootError, normalize, worktree_link, worktree_root};
use pw_core::registry::{Project, Registry as Projects, RegistryError};
use pw_rpc::{ConnectionScope, RpcError, SessionId, StreamSink, code};
use pw_runtime::Runtime;

pub use crate::hosted::{DETACHED_LIMIT, Lifetime, TERMINAL_LOG};
use crate::hosted::{Hosted, Hosting};
use crate::methods::{
    TerminalAttachEvent, TerminalAttachParams, TerminalCreateParams, TerminalDetached,
    TerminalEvent, TerminalId, TerminalInfo,
};
use crate::pty::{CHUNK, Pty, Spec};

/// 이 프로세스가 띄운 모든 터미널의 셸 · 실행([`runs`])과 그 세션의 프로세스를 끝낸다(SIGHUP · SIGHUP 을 무시하면 300 ms 뒤
/// SIGKILL). 끝날 때까지 블로킹한다. 앱이 끝나기 직전(Tauri `RunEvent::Exit`)에 부른다 — 그 뒤 `std::process::exit` 라 Drop 이 돌지
/// 않는다. 실행의 PTY 도 같은 세션 목록에 들므로 중지 중(SIGTERM 의 5초 안)인 실행도 여기서 끝난다.
pub fn shutdown() {
    runs::quitting();
    pty::shutdown_all();
    // 끝난 실행의 기록까지 쓰고 나간다(22-run-history-plan 「실행 기록과 로그」).
    runs::quit();
}

/// 셸이 끝난 뒤 남은 출력을 기다리는 시간. 셸이 띄운 백그라운드 프로세스가 PTY 를 쥐고 있으면 EOF 가 오지 않는다.
pub(crate) const DRAIN_AFTER_EXIT: Duration = Duration::from_millis(200);

/// Host 를 만든 뒤에 붙이는 것(Host 의 메서드는 Host 를 만드는 중에 붙으므로).
#[derive(Clone)]
pub struct HostParts {
    /// 전역 설정(`[terminal] shell`).
    pub global: ConfigStore,
    pub projects: Projects,
}

/// 열린 터미널과 그것을 연 RPC 세션.
type Sessions = Mutex<HashMap<TerminalId, (SessionId, Arc<Pty>)>>;

/// 한 Host 의 터미널들.
pub struct Terminals {
    runtime: Arc<Runtime>,
    host: OnceLock<HostParts>,
    sessions: Arc<Sessions>,
    next_id: AtomicU32,
    lifetime: Lifetime,
    hosting: Arc<Hosting>,
}

impl Terminals {
    /// 로컬 Host 의 터미널([`Lifetime::Connection`] — 연결이 닫히면 끝난다).
    pub fn new(runtime: Arc<Runtime>) -> Self {
        Self::with_lifetime(runtime, Lifetime::Connection)
    }

    /// 수명을 고른다. 원격 Host(Relay)는 [`Lifetime::host`].
    pub fn with_lifetime(runtime: Arc<Runtime>, lifetime: Lifetime) -> Self {
        let max_detached = match lifetime {
            Lifetime::Connection => 0,
            Lifetime::Host { max_detached } => max_detached,
        };
        Self {
            runtime,
            host: OnceLock::new(),
            sessions: Arc::default(),
            next_id: AtomicU32::new(1),
            lifetime,
            hosting: Arc::new(Hosting::new(max_detached)),
        }
    }

    pub fn lifetime(&self) -> Lifetime {
        self.lifetime
    }

    fn hosted_mode(&self) -> bool {
        matches!(self.lifetime, Lifetime::Host { .. })
    }

    /// 두 번째부터는 무시한다.
    pub fn attach(&self, parts: HostParts) {
        let projects = parts.projects.clone();
        self.hosting
            .set_trust(Arc::new(move |project: &str| projects.is_trusted(project)));
        let _ = self.host.set(parts);
    }

    fn host(&self) -> Result<&HostParts, RpcError> {
        self.host
            .get()
            .ok_or_else(|| RpcError::internal("terminals are not attached to a host"))
    }

    /// `owner` 세션이 연 터미널. 다른 세션의 것은 없는 것으로 본다.
    fn owned(&self, owner: SessionId, id: TerminalId) -> Option<Arc<Pty>> {
        lock(&self.sessions)
            .get(&id)
            .filter(|(session, _)| *session == owner)
            .map(|(_, pty)| Arc::clone(pty))
    }

    fn session(&self, owner: SessionId, id: TerminalId) -> Result<Arc<Pty>, RpcError> {
        self.owned(owner, id)
            .ok_or_else(|| RpcError::invalid_params(format!("terminal {id} is not running")))
    }

    pub fn input(&self, owner: SessionId, id: TerminalId, data: Vec<u8>) -> Result<(), RpcError> {
        if self.session(owner, id)?.write(data) {
            Ok(())
        } else {
            Err(RpcError::invalid_params(format!(
                "terminal {id} is not running"
            )))
        }
    }

    pub fn resize(
        &self,
        owner: SessionId,
        id: TerminalId,
        cols: u16,
        rows: u16,
    ) -> Result<(), RpcError> {
        check_size(cols, rows)?;
        self.session(owner, id)?
            .resize(cols, rows)
            .map_err(RpcError::internal)
    }

    /// 없는 터미널(다른 세션의 것 포함)이면 아무것도 하지 않는다.
    pub fn close(&self, owner: SessionId, id: TerminalId) {
        if let Some(pty) = self.owned(owner, id) {
            tracing::info!(target: "pw_run", terminal = id, "closing the terminal");
            pty.terminate();
        }
    }

    /// `terminal.input`. Host 수명이면 그 프로젝트의 창만(세션과 상관없이 — 다시 붙은 창도 쓴다), 로컬이면 그 터미널을 연 세션만.
    pub fn input_from(
        &self,
        owner: SessionId,
        scope: &ConnectionScope,
        id: TerminalId,
        data: Vec<u8>,
    ) -> Result<(), RpcError> {
        if !self.hosted_mode() {
            return self.input(owner, id, data);
        }
        if self.hosting.find(scope, id)?.pty().write(data) {
            Ok(())
        } else {
            Err(RpcError::invalid_params(format!(
                "terminal {id} is not running"
            )))
        }
    }

    /// `terminal.resize`([`Self::input_from`] 과 같은 판정).
    pub fn resize_from(
        &self,
        owner: SessionId,
        scope: &ConnectionScope,
        id: TerminalId,
        cols: u16,
        rows: u16,
    ) -> Result<(), RpcError> {
        if !self.hosted_mode() {
            return self.resize(owner, id, cols, rows);
        }
        check_size(cols, rows)?;
        self.hosting
            .find(scope, id)?
            .pty()
            .resize(cols, rows)
            .map_err(RpcError::internal)
    }

    /// `terminal.cwd`([`Self::input_from`] 과 같은 판정). OS 가 모르면 `None`.
    pub fn cwd_from(
        &self,
        owner: SessionId,
        scope: &ConnectionScope,
        id: TerminalId,
    ) -> Result<Option<String>, RpcError> {
        let pty = if self.hosted_mode() {
            Arc::clone(self.hosting.find(scope, id)?.pty())
        } else {
            self.session(owner, id)?
        };
        Ok(pty
            .cwd()
            .and_then(|cwd| cwd.into_os_string().into_string().ok()))
    }

    /// `terminal.close`. Host 수명이면 그 프로젝트 창이 아닌 범위는 `PERMISSION_DENIED`, 없는 터미널(다른 프로젝트의 것 포함)은
    /// 아무것도 하지 않는다.
    pub fn close_from(
        &self,
        owner: SessionId,
        scope: &ConnectionScope,
        id: TerminalId,
    ) -> Result<(), RpcError> {
        if !self.hosted_mode() {
            self.close(owner, id);
            return Ok(());
        }
        match self.hosting.find(scope, id) {
            Ok(hosted) => {
                self.hosting.close(&hosted);
                Ok(())
            }
            Err(e) if e.code == code::PERMISSION_DENIED => Err(e),
            Err(_) => Ok(()),
        }
    }

    /// `terminal.detach`: 이 연결의 스트림을 떼고 셸은 둔다([`hosted`]). 로컬 Host 는 떼지 않는다(invalid params).
    pub fn detach(
        &self,
        owner: SessionId,
        scope: &ConnectionScope,
        id: TerminalId,
        end_oldest: bool,
    ) -> Result<TerminalDetached, RpcError> {
        hosted::window_project(scope)?;
        if !self.hosted_mode() {
            return Err(RpcError::invalid_params(
                "terminals on this machine end with their window",
            ));
        }
        let hosted = self.hosting.find(scope, id)?;
        // 미신뢰 프로젝트의 터미널은 연결 수명이다 — 떼어 두지 않는다.
        self.hosting.require_trust(&hosted.project)?;
        let ended = self.hosting.detach(&hosted, owner, end_oldest)?;
        Ok(TerminalDetached { ended })
    }

    /// `terminal.list`: 그 프로젝트의 Host 수명 터미널. 그 프로젝트의 창만(아니면 `PERMISSION_DENIED`). 로컬 Host 는 늘 비었다.
    pub fn list(
        &self,
        scope: &ConnectionScope,
        project_id: &str,
    ) -> Result<Vec<TerminalInfo>, RpcError> {
        if !pw_core::registry::state::scope_may_write(scope, project_id) {
            return Err(RpcError::new(
                code::PERMISSION_DENIED,
                "only the project's own window may list its terminals",
            )
            .with_data(serde_json::json!({ "projectId": project_id })));
        }
        Ok(self.hosting.list(project_id))
    }

    /// `terminal.attach` 스트림 본체: 떼어진(또는 다른 창이 붙은) 터미널에 붙어 `since` 부터 출력을 받는다.
    pub async fn attach_stream(
        self: Arc<Self>,
        owner: SessionId,
        scope: &ConnectionScope,
        params: TerminalAttachParams,
        sink: StreamSink<TerminalAttachEvent>,
    ) -> Result<(), RpcError> {
        let hosted = self.hosting.find(scope, params.terminal_id)?;
        self.hosting.require_trust(&hosted.project)?;
        let since = params.since.unwrap_or(0);
        let attachment = self.hosting.attach(&hosted, owner);
        let from = hosted.first_from(since);
        sink.send(TerminalAttachEvent::Attached {
            terminal: Box::new(hosted.info()),
            from,
            dropped: from.saturating_sub(since),
        })
        .await?;
        let delivered = hosted::follow(
            &hosted,
            from,
            &sink,
            attachment.cancel(),
            |offset, data| TerminalAttachEvent::Output { offset, data },
            |code| TerminalAttachEvent::Exited { code },
        )
        .await?;
        if delivered {
            self.hosting.finished(hosted.id);
        }
        Ok(())
    }

    /// 떼어진 터미널의 수(시험 · 진단).
    pub fn detached_count(&self) -> usize {
        self.hosting.detached_count()
    }

    /// [`Self::follow_trust`] 가 받는 구독(레지스트리 변경). Host 를 만든 직후에 연다.
    pub fn subscribe_trust(bus: &pw_core::EventBus) -> pw_core::bus::Subscription {
        bus.subscribe(
            pw_core::Filter::all()
                .scope(pw_core::Scope::Host)
                .topics([pw_core::registry::TOPIC_CHANGED]),
        )
    }

    /// 신뢰가 바뀔 때마다(`project.changed` 의 `trust`) 신뢰를 잃은 프로젝트의 원격 터미널을 모두(붙은 것 · 떼어진 것) 끝낸다
    /// (18-m7-plan M7-09 ② · 리뷰 2.2). 그 신뢰를 쓰는 프로젝트(워크트리 프로젝트 포함 — `Registry::trust_followers`)를 함께 본다.
    /// 이벤트를 놓치면(`Lagged`) 터미널이 있는 프로젝트를 모두 다시 본다. 구독이 닫히면 끝난다.
    pub async fn follow_trust(
        self: Arc<Self>,
        mut events: pw_core::bus::Subscription,
        registry: Projects,
    ) {
        use pw_core::bus::Received;
        use pw_core::registry::{ChangeKind, ProjectChanged};
        while let Some(received) = events.recv().await {
            let changed: Option<String> = match received {
                Received::Event(event) => match serde_json::from_value(event.payload.clone()) {
                    Ok(ProjectChanged {
                        kind: ChangeKind::Trust,
                        project_id,
                    }) => Some(project_id),
                    _ => continue,
                },
                Received::Lagged(_) => None,
            };
            let (this, registry) = (Arc::clone(&self), registry.clone());
            let done = tokio::task::spawn_blocking(move || {
                let candidates = match changed {
                    Some(project) => registry
                        .trust_followers(&project)
                        .unwrap_or_else(|_| this.hosting.projects()),
                    None => this.hosting.projects(),
                };
                let untrusted: Vec<String> = candidates
                    .into_iter()
                    .filter(|p| !registry.is_trusted(p))
                    .collect();
                this.hosting.end_all_of(&untrusted);
            });
            if let Err(e) = done.await {
                tracing::warn!(target: "pw_run", %e, "terminal trust handler failed");
            }
        }
    }

    /// 열린 터미널의 수. Relay 데몬의 유휴 판정이 본다(18-m7-plan M7-04 ④).
    pub fn count(&self) -> usize {
        lock(&self.sessions).len()
    }

    /// 열린 터미널의 출력 읽기 상태([`Pty::output_state`] — 시험의 실패 메시지).
    #[doc(hidden)]
    pub fn output_state(&self, id: TerminalId) -> Option<String> {
        self.pty(id).map(|pty| pty.output_state())
    }

    /// 열린 터미널의 PTY(시험용).
    #[doc(hidden)]
    pub fn pty(&self, id: TerminalId) -> Option<Arc<Pty>> {
        lock(&self.sessions)
            .get(&id)
            .map(|(_, pty)| Arc::clone(pty))
    }

    /// `terminal.create` 스트림 본체. 셸은 그 프로젝트의 창(`scope` 가 그 프로젝트)만 띄운다([`exec_grant`]) — 다른 프로젝트 창 ·
    /// 웰컴 · 설정 · 파일 창이면 아무것도 띄우지 않고 `PERMISSION_DENIED` 로 끝난다.
    pub async fn run(
        self: Arc<Self>,
        owner: SessionId,
        scope: &ConnectionScope,
        params: TerminalCreateParams,
        sink: StreamSink<TerminalEvent>,
    ) -> Result<(), RpcError> {
        let grant = exec_grant(scope, &params.project_id, &Launch::Process)?;
        check_size(params.cols, params.rows)?;
        // 레지스트리 읽기 · 로그인 셸 기다리기 · 띄우기는 블로킹이다. 스트림이 그사이 버려지면 결과(`Live`)도 버려져 띄운 셸이 끝난다.
        let this = Arc::clone(&self);
        let start_params = params.clone();
        let (live, started) =
            tokio::task::spawn_blocking(move || this.start(owner, &grant, &start_params))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))??;
        if self.hosted_mode() {
            return self.run_hosted(owner, &params, live, started, sink).await;
        }
        sink.send(started).await?;
        pump(&live.pty, &sink).await?;
        let code = live.pty.exited().await;
        tracing::info!(target: "pw_run", terminal = live.id, ?code, "terminal exited");
        sink.send(TerminalEvent::Exited { code }).await
    }

    /// Host 수명 터미널의 `terminal.create`: 셸을 Host 의 것으로 두고(출력은 링으로) 이 스트림을 그 첫 붙기로 한다. 스트림이 끝나도
    /// (취소 · 연결이 닫힘) 셸은 떼어진 터미널로 남는다.
    async fn run_hosted(
        &self,
        owner: SessionId,
        params: &TerminalCreateParams,
        live: Live,
        started: TerminalEvent,
        sink: StreamSink<TerminalEvent>,
    ) -> Result<(), RpcError> {
        let (shell, cwd) = match &started {
            TerminalEvent::Started { shell, cwd, .. } => (shell.clone(), cwd.clone()),
            _ => (Vec::new(), String::new()),
        };
        let hosted = Arc::new(Hosted::new(
            live,
            params.project_id.clone(),
            params.worktree.clone(),
            shell,
            cwd,
        ));
        let id = hosted.id;
        self.hosting.insert(Arc::clone(&hosted));
        let attachment = self.hosting.attach(&hosted, owner);
        tokio::spawn(hosted::pump(Arc::clone(&hosted)));
        sink.send(started).await?;
        let delivered = hosted::follow(
            &hosted,
            0,
            &sink,
            attachment.cancel(),
            |offset, data| TerminalEvent::Output {
                data,
                offset: Some(offset),
            },
            |code| TerminalEvent::Exited { code },
        )
        .await?;
        if delivered {
            self.hosting.finished(id);
        }
        Ok(())
    }

    fn start(
        &self,
        owner: SessionId,
        grant: &ExecGrant,
        params: &TerminalCreateParams,
    ) -> Result<(Live, TerminalEvent), RpcError> {
        let host = self.host()?;
        let project = host
            .projects
            .get(grant.project_id())
            .map_err(registry_error)?;
        // 워크트리는 `cwd` 를 줬어도 검사한다 — 위조한 워크트리 인자를 조용히 무시하지 않는다.
        let in_worktree = match &params.worktree {
            Some(top) => Some(
                worktree_root(project.root(), Path::new(top))
                    .map_err(|e| worktree_error(e, top, &project.id))?,
            ),
            None => None,
        };
        let cwd = match (&params.cwd, in_worktree) {
            (Some(dir), _) => project_dir(&project, Path::new(dir))?,
            (None, Some(root)) => root,
            (None, None) => {
                normalize(project.root()).unwrap_or_else(|_| project.root().to_path_buf())
            }
        };
        if !cwd.is_dir() {
            return Err(RpcError::invalid_params(format!(
                "cwd `{}` is not a directory",
                cwd.display()
            )));
        }
        let runtime = self.runtime.env(&project.id, &cwd);
        let snapshot = host.global.snapshot();
        let setting = snapshot.get("settings", shell::SETTINGS_KEY);
        let argv = shell::argv(setting, &runtime.env);
        let env = shell::child_env(&runtime.env);
        // 기본 셸이면 시작 파일 뒤에 제공자의 PATH 를 다시 앞에 둔다(integration.rs). 설정으로 고른 셸은 손대지 않는다.
        #[cfg(unix)]
        let (mut argv, mut env) = (argv, env);
        #[cfg(unix)]
        let shell_files = if matches!(shell::configured(setting), Ok(None)) {
            let base = self.runtime.login_shell_env().0.env.path;
            let front = integration::provider_front(&runtime.env.path, &base);
            match integration::integrate(&argv, &front, runtime.env.get("ZDOTDIR")) {
                Ok(Some(found)) => {
                    argv = found.argv;
                    for (name, value) in found.env {
                        env.retain(|(n, _)| *n != name);
                        env.push((name, value));
                    }
                    found.dir
                }
                Ok(None) => None,
                Err(e) => {
                    tracing::warn!(target: "pw_run", error = %e, "cannot set up the shell integration; the provider's PATH may come after the shell's own");
                    None
                }
            }
        } else {
            None
        };
        let spec = Spec {
            argv: argv.iter().map(OsString::from).collect(),
            cwd: cwd.clone(),
            env,
            cols: params.cols,
            rows: params.rows,
            kind: pty::Kind::Terminal,
        };
        let pty = Arc::new(Pty::spawn(&spec).map_err(|reason| {
            tracing::warn!(target: "pw_run", ?argv, cwd = %cwd.display(), %reason, "cannot start the terminal");
            RpcError::internal(reason)
        })?);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        lock(&self.sessions).insert(id, (owner, Arc::clone(&pty)));
        tracing::info!(
            target: "pw_run",
            terminal = id, pid = ?pty.pid(), ?argv, cwd = %cwd.display(),
            env_from_login_shell = runtime.login_shell,
            "terminal started"
        );
        let started = TerminalEvent::Started {
            terminal_id: id,
            pid: pty.pid(),
            shell: argv,
            cwd: cwd.display().to_string(),
        };
        let live = Live {
            id,
            pty,
            sessions: Arc::clone(&self.sessions),
            #[cfg(unix)]
            _shell_files: shell_files,
        };
        Ok((live, started))
    }
}

/// 출력을 EOF 까지 보낸다. 셸이 끝났는데 EOF 가 오지 않으면(백그라운드 프로세스가 PTY 를 쥐고 있다) 출력이
/// [`DRAIN_AFTER_EXIT`] 동안 없을 때 그만둔다.
async fn pump(pty: &Pty, sink: &StreamSink<TerminalEvent>) -> Result<(), RpcError> {
    let mut exited = false;
    loop {
        let next = if exited {
            tokio::time::timeout(DRAIN_AFTER_EXIT, pty.peek(CHUNK))
                .await
                .unwrap_or(None)
        } else {
            tokio::select! {
                next = pty.peek(CHUNK) => next,
                _ = pty.exited() => {
                    exited = true;
                    continue;
                }
            }
        };
        let Some(bytes) = next else {
            return Ok(());
        };
        // 보낸 뒤에 버퍼에서 뺀다 — credit 을 기다리는 청크도 버퍼 상한에 든다.
        sink.send(TerminalEvent::Output {
            data: STANDARD.encode(&bytes),
            offset: None,
        })
        .await?;
        pty.consume(bytes.len());
    }
}

/// 살아 있는 터미널. 버려지면(스트림이 끝나거나 버려짐) 목록에서 빼고 프로세스 트리를 끝낸다.
pub(crate) struct Live {
    pub(crate) id: TerminalId,
    pub(crate) pty: Arc<Pty>,
    sessions: Arc<Sessions>,
    /// 셸이 시작 파일을 읽는 동안 있어야 하는 임시 폴더(integration.rs). 터미널이 끝나면 지운다.
    #[cfg(unix)]
    _shell_files: Option<tempfile::TempDir>,
}

impl Drop for Live {
    fn drop(&mut self) {
        lock(&self.sessions).remove(&self.id);
        self.pty.terminate();
    }
}

fn check_size(cols: u16, rows: u16) -> Result<(), RpcError> {
    if cols == 0 || rows == 0 {
        return Err(RpcError::invalid_params(format!(
            "terminal size must be positive, got {cols}x{rows}"
        )));
    }
    Ok(())
}

/// `dir` 을 정규화한 것. 프로젝트의 루트 안이거나, 연결 워크트리 안이면서 메인 체크아웃 쪽 대응 경로가 루트 안이어야 한다
/// (`pw_runtime::Runtime::get` 의 `dir` 과 같은 규칙).
fn project_dir(project: &Project, dir: &Path) -> Result<PathBuf, RpcError> {
    let dir = normalize(dir).map_err(|_| {
        RpcError::invalid_params(format!("cwd `{}` must be an absolute path", dir.display()))
    })?;
    let roots: Vec<PathBuf> = project
        .roots
        .iter()
        .filter_map(|r| normalize(Path::new(r)).ok())
        .collect();
    let inside = |path: &Path| roots.iter().any(|root| path.starts_with(root));
    let via_worktree = || {
        worktree_link(&dir)
            .and_then(|link| link.map_to_main(&dir))
            .is_some_and(|main| inside(&main))
    };
    if inside(&dir) || via_worktree() {
        Ok(dir)
    } else {
        Err(RpcError::invalid_params(format!(
            "cwd `{}` is not inside project `{}`",
            dir.display(),
            project.id
        )))
    }
}

fn worktree_error(e: WorktreeRootError, top: &str, project: &str) -> RpcError {
    RpcError::invalid_params(match e {
        WorktreeRootError::Relative => format!("worktree `{top}` must be an absolute path"),
        WorktreeRootError::NotOurs => format!("`{top}` is not a worktree of project `{project}`"),
    })
}

fn registry_error(e: RegistryError) -> RpcError {
    match e {
        RegistryError::Db(_) => RpcError::internal(e.to_string()),
        RegistryError::Unavailable(_) => {
            RpcError::new(code::STORAGE_UNAVAILABLE, "storage unavailable")
                .with_data(serde_json::Value::String(e.to_string()))
        }
        _ => RpcError::invalid_params(e.to_string()),
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(all(test, unix))]
mod tests;
