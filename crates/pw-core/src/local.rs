//! `LocalHost`: 데스크톱 프로세스 안의 Host. pw-rpc [`Router`] 를 in-process 로 품는다.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use pw_rpc::{Caller, EventHub, Outbound, Router, RpcError, Session};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio_util::sync::CancellationToken;

use crate::ProjectId;
use crate::bus::{DEFAULT_CAPACITY, EventBus, Filter, Received, Scope};
use crate::config::methods::{ConfigGet, ConfigPathsInfo, ConfigPathsMethod, ConfigView};
use crate::config::{AppPaths, ConfigSource, ConfigStore, DEFAULT_DEBOUNCE, PathEnv};
use crate::host::{BoxFuture, Connection, FrameSink, FrameSource, Host, HostError, HostId};
use crate::methods::{
    DemoTaskParams, DemoTaskUpdate, HostDemoTask, HostInfo, HostInfoMethod, HostPing, Pong,
    TaskCancel, TaskList,
};
use crate::registry::Registry;
use crate::task::{TOPIC_PROGRESS, TaskCtx, TaskProgress, TaskProgressEvent, TaskSpawner};

/// 프로젝트 하나를 다루는 모듈들이 받는 문맥(`docs/design/03-architecture.md` 「코어 모듈」 절).
#[derive(Clone)]
pub struct ProjectContext {
    id: ProjectId,
    root: Arc<Path>,
    bus: EventBus,
    tasks: TaskSpawner,
    cancel: CancellationToken,
    config: Option<ConfigStore>,
}

impl ProjectContext {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    /// 이 프로젝트 범위로 이벤트를 낸다. RPC 의 `events.subscribe({ projectId })` 구독자에게도 간다.
    pub fn publish<T: Serialize>(&self, topic: &str, payload: &T) -> serde_json::Result<usize> {
        self.bus
            .publish(Scope::Project(self.id.clone()), topic, payload)
    }

    /// 이 프로젝트 범위의 작업. 프로젝트가 닫히면 함께 취소된다.
    pub fn tasks(&self) -> &TaskSpawner {
        &self.tasks
    }

    /// 프로젝트가 닫히면 취소된다. 모듈은 여기에 자기 수명주기를 건다.
    pub fn cancellation(&self) -> &CancellationToken {
        &self.cancel
    }

    /// 프로젝트 설정. [`LocalHost::open_project_with_config`] 로 연 프로젝트만 있다.
    pub fn config(&self) -> Option<&ConfigStore> {
        self.config.as_ref()
    }
}

/// Host 범위 설정: 해석된 앱 디렉터리와 전역 설정(`$CONFIG`).
#[derive(Clone)]
pub struct HostConfig {
    pub paths: AppPaths,
    pub global: ConfigStore,
}

type Projects = Arc<Mutex<HashMap<ProjectId, ProjectContext>>>;

pub struct LocalHost {
    id: HostId,
    router: Arc<Router>,
    hub: EventHub,
    bus: EventBus,
    tasks: TaskSpawner,
    cancel: CancellationToken,
    projects: Projects,
    config: Option<HostConfig>,
    registry: Option<Registry>,
}

impl LocalHost {
    /// 설정 없는 Host. `config.*` 메서드가 없다.
    pub fn new(id: impl Into<HostId>) -> Self {
        Self::builder(id).build()
    }

    /// 전역 설정(`paths.config`)을 읽어 든 Host. `config.paths` · `config.get` 과 프로젝트 레지스트리(`project.*`)를 처리한다.
    /// 전역 설정을 읽지 못해도 내장 기본값으로 뜬다([`ConfigStore::open`]). 파일 감시는 [`Self::watch_config`] 로 켠다.
    pub fn with_config(id: impl Into<HostId>, paths: AppPaths) -> Self {
        Self::builder(id).config(paths).build()
    }

    /// 설정과 코어 밖 메서드(로그 · 진단 등)를 골라 붙여 만든다. `new` · `with_config` 도 이것의 줄임이다.
    pub fn builder(id: impl Into<HostId>) -> LocalHostBuilder {
        LocalHostBuilder {
            id: id.into(),
            paths: None,
            read_only_registry: false,
            registry_timings: None,
            open_requests: None,
            extensions: Vec::new(),
            config_writes: None,
        }
    }

    fn build(
        id: HostId,
        paths: Option<AppPaths>,
        read_only_registry: bool,
        registry_timings: Option<crate::registry::Timings>,
        open_requests: Option<crate::open::OpenRequests>,
        extensions: Vec<Extension>,
        config_writes: Option<crate::config::set::WritePolicy>,
    ) -> Self {
        let hub = EventHub::new();
        let bus = EventBus::with_rpc_hub(DEFAULT_CAPACITY, hub.clone());
        let cancel = CancellationToken::new();
        let tasks = TaskSpawner::new(bus.clone(), Scope::Host, cancel.child_token());
        let config = paths.map(|paths| HostConfig {
            global: ConfigStore::open(ConfigSource::global(&paths), bus.clone(), Scope::Host),
            paths,
        });
        // 레지스트리는 처음 쓰일 때 `$DATA/state.db` 를 연다 — Host 를 만들기만 해서는 디스크에 쓰지 않는다.
        let registry = config.as_ref().map(|c| {
            let registry = Registry::with_timings(
                c.paths.clone(),
                PathEnv::current().home,
                bus.clone(),
                registry_timings.unwrap_or_default(),
            );
            if read_only_registry {
                registry.reading_only()
            } else {
                registry
            }
        });
        let projects = Projects::default();
        let mut router = build_router(&id, &bus, &tasks, config.as_ref(), &projects);
        if let Some(registry) = &registry {
            crate::registry::methods::register(&mut router, registry, &tasks);
        }
        // 코어 툴 메서드(결정 M5-D3 — 헤드리스 Host 도 처리한다).
        if let (Some(config), Some(registry)) = (&config, &registry) {
            crate::config::tool::register(&mut router, config.paths.clone(), registry.clone());
            let open = Arc::clone(&projects);
            let reload = crate::config::set::Reload {
                global: config.global.clone(),
                project: Arc::new(move |id: &str| {
                    open.lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .get(id)
                        .and_then(|ctx| ctx.config().cloned())
                }),
            };
            crate::config::set::register(
                &mut router,
                config.paths.clone(),
                registry.clone(),
                reload.clone(),
                config_writes.clone().unwrap_or_default(),
            );
            crate::config::values::register(
                &mut router,
                config.paths.clone(),
                registry.clone(),
                config_writes.unwrap_or_default(),
            );
            crate::config::places::register(&mut router, config.paths.clone(), registry.clone());
            crate::config::set_tool::register(
                &mut router,
                config.paths.clone(),
                registry.clone(),
                reload,
            );
            crate::registry::tool::register(&mut router, registry.clone());
        }
        // 창을 열 수 있는 Host(앱)만 — 헤드리스 Host 에는 없다(결정 M5-D3 · M5-D24).
        if let (Some(requests), Some(registry)) = (open_requests, &registry) {
            crate::open::register(&mut router, requests, registry.clone());
        }
        // 코어 메서드를 먼저 붙이고 확장을 붙인다. 같은 이름을 두 번 붙이면 Router 가 패닉한다.
        for extend in extensions {
            extend(&mut router);
        }
        let router = Arc::new(router);
        Self {
            id,
            router,
            hub,
            bus,
            tasks,
            cancel,
            projects,
            config,
            registry,
        }
    }

    pub fn config(&self) -> Option<&HostConfig> {
        self.config.as_ref()
    }

    /// 프로젝트 레지스트리(`project.*`). 설정(앱 디렉터리)을 붙여 만든 Host 에만 있다.
    pub fn registry(&self) -> Option<&Registry> {
        self.registry.as_ref()
    }

    /// 전역 설정 파일 감시를 켠다. Host 가 버려지면 멈춘다. 설정 없는 Host 면 아무것도 하지 않는다.
    pub fn watch_config(&self, runtime: &tokio::runtime::Handle) -> notify::Result<()> {
        match &self.config {
            Some(config) => {
                config
                    .global
                    .watch(runtime, DEFAULT_DEBOUNCE, self.cancel.child_token())
            }
            None => Ok(()),
        }
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    /// Host 범위(프로젝트 밖)의 작업.
    pub fn tasks(&self) -> &TaskSpawner {
        &self.tasks
    }

    pub fn router(&self) -> &Router {
        &self.router
    }

    pub fn open_project(&self, id: ProjectId, root: PathBuf) -> Result<ProjectContext, HostError> {
        self.open(id, root, None)
    }

    /// 설정을 붙여 연다. `source` 는 저장소 모드면 [`ConfigSource::project`], 개인 전용이면 [`ConfigSource::personal`].
    /// 설정 변경 이벤트는 이 프로젝트 범위로 나간다. 파일 감시는 `ctx.config()` 의 [`ConfigStore::watch`] 에
    /// `ctx.cancellation()` 을 넘겨 켠다 — 그러면 프로젝트를 닫을 때 함께 멈춘다.
    pub fn open_project_with_config(
        &self,
        id: ProjectId,
        root: PathBuf,
        source: ConfigSource,
    ) -> Result<ProjectContext, HostError> {
        self.open(id, root, Some(source))
    }

    fn open(
        &self,
        id: ProjectId,
        root: PathBuf,
        source: Option<ConfigSource>,
    ) -> Result<ProjectContext, HostError> {
        let lock = || self.projects.lock().unwrap_or_else(PoisonError::into_inner);
        if lock().contains_key(&id) {
            return Err(HostError::ProjectAlreadyOpen(id));
        }
        // 설정 읽기(디스크 IO · 마이그레이션 쓰기)는 프로젝트 표의 락 밖에서 한다. 그 락은 `config.get` 핸들러도 잡는다.
        let config = source
            .map(|source| ConfigStore::open(source, self.bus.clone(), Scope::Project(id.clone())));
        let mut projects = lock();
        // 락을 놓은 사이에 같은 id 가 열렸으면 그쪽이 이긴다. 이쪽이 읽은 설정은 버린다.
        if projects.contains_key(&id) {
            return Err(HostError::ProjectAlreadyOpen(id));
        }
        let cancel = self.cancel.child_token();
        let ctx = ProjectContext {
            id: id.clone(),
            root: root.into(),
            bus: self.bus.clone(),
            tasks: self
                .tasks
                .scoped(Scope::Project(id.clone()), cancel.clone()),
            cancel,
            config,
        };
        projects.insert(id, ctx.clone());
        Ok(ctx)
    }

    pub fn project(&self, id: &str) -> Option<ProjectContext> {
        let projects = self.projects.lock().unwrap_or_else(PoisonError::into_inner);
        projects.get(id).cloned()
    }

    /// 프로젝트를 닫는다. 그 프로젝트의 취소 토큰을 취소하므로 프로젝트 범위 작업이 모두 멈춘다.
    pub fn close_project(&self, id: &str) -> bool {
        let removed = self
            .projects
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        match removed {
            Some(ctx) => {
                ctx.cancel.cancel();
                true
            }
            None => false,
        }
    }
}

type Extension = Box<dyn FnOnce(&mut Router)>;

/// [`LocalHost::builder`]. 설정과 메서드 확장을 함께 고를 수 있다.
pub struct LocalHostBuilder {
    id: HostId,
    paths: Option<AppPaths>,
    read_only_registry: bool,
    registry_timings: Option<crate::registry::Timings>,
    open_requests: Option<crate::open::OpenRequests>,
    extensions: Vec<Extension>,
    config_writes: Option<crate::config::set::WritePolicy>,
}

impl LocalHostBuilder {
    /// 전역 설정을 읽는다([`LocalHost::with_config`] 와 같다).
    #[must_use]
    pub fn config(mut self, paths: AppPaths) -> Self {
        self.paths = Some(paths);
        self
    }

    /// 레지스트리를 읽기만 한다([`Registry::read_only`]). 앱 없이 뜬 `pitwall mcp` 처럼 레지스트리를 소유하지 않는 프로세스가 쓴다.
    #[must_use]
    pub fn read_only_registry(mut self) -> Self {
        self.read_only_registry = true;
        self
    }

    /// 레지스트리가 잠긴 파일을 다루는 시간([`Registry::with_timings`] — 시험용). 없으면 기본값이다.
    #[must_use]
    pub fn registry_timings(mut self, timings: crate::registry::Timings) -> Self {
        self.registry_timings = Some(timings);
        self
    }

    /// `project_open` 툴 메서드(`project.tool.open`)를 붙이고 그 요청을 `requests` 로 보낸다. 창을 열 수 있는 Host(앱)만 준다 —
    /// 설정(레지스트리)이 없는 Host 에는 붙지 않는다.
    #[must_use]
    pub fn open_requests(mut self, requests: crate::open::OpenRequests) -> Self {
        self.open_requests = Some(requests);
        self
    }

    /// `config.set` 을 누가 쓸 수 있는가(설정 창 판정 · Relay 인가). 없으면 가장 막는 쪽([`WritePolicy::default`]).
    ///
    /// [`WritePolicy::default`]: crate::config::set::WritePolicy
    #[must_use]
    pub fn config_writes(mut self, policy: crate::config::set::WritePolicy) -> Self {
        self.config_writes = Some(policy);
        self
    }

    /// `host.*` · `config.*` · `project.*` 에 더해 붙일 메서드. 여러 번 부르면 부른 순서대로 붙는다.
    #[must_use]
    pub fn methods(mut self, extend: impl FnOnce(&mut Router) + 'static) -> Self {
        self.extensions.push(Box::new(extend));
        self
    }

    pub fn build(self) -> LocalHost {
        LocalHost::build(
            self.id,
            self.paths,
            self.read_only_registry,
            self.registry_timings,
            self.open_requests,
            self.extensions,
            self.config_writes,
        )
    }
}

impl Drop for LocalHost {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

impl Host for LocalHost {
    fn id(&self) -> &str {
        &self.id
    }

    fn connect(&self, caller: Caller) -> BoxFuture<'_, Result<Connection, HostError>> {
        let (session, rx) = Session::new(Arc::clone(&self.router), self.hub.clone(), caller);
        Box::pin(async move {
            Ok(Connection {
                sink: Box::new(LocalSink(session)),
                source: Box::new(LocalSource(rx)),
            })
        })
    }
}

/// pw-rpc 세션을 품는다. 버리면 `Session` 의 `Drop` 이 진행 중 요청 · 스트림을 취소하고 구독을 걷는다.
struct LocalSink(Session);

impl FrameSink for LocalSink {
    fn send(&self, frame: Value) {
        self.0.handle_value(frame);
    }
}

struct LocalSource(UnboundedReceiver<Outbound>);

impl FrameSource for LocalSource {
    fn recv(&mut self) -> BoxFuture<'_, Option<Value>> {
        Box::pin(async move {
            let message = self.0.recv().await?;
            // Outbound 는 세션이 만든 값이라 직렬화가 실패하지 않는다.
            Some(serde_json::to_value(message).unwrap_or(Value::Null))
        })
    }
}

fn build_router(
    host_id: &str,
    bus: &EventBus,
    tasks: &TaskSpawner,
    config: Option<&HostConfig>,
    projects: &Projects,
) -> Router {
    let mut router = Router::new();
    if let Some(config) = config {
        let paths = ConfigPathsInfo::from(&config.paths);
        let global = config.global.clone();
        let projects = Arc::clone(projects);
        router
            .unary(ConfigPathsMethod, move |_ctx, ()| {
                let paths = paths.clone();
                async move { Ok(paths) }
            })
            .unary(ConfigGet, move |ctx, params| {
                let view = match params.project_id {
                    None => Ok(ConfigView::from(&global)),
                    // 파일 범위 호출자(단일 파일 창)에게 프로젝트의 설정을 보이지 않는다.
                    Some(_) if ctx.file_scope().is_some() => {
                        Err(RpcError::outside_file_scope("config.get"))
                    }
                    Some(id) => {
                        let projects = projects.lock().unwrap_or_else(PoisonError::into_inner);
                        match projects.get(&id) {
                            None => Err(RpcError::invalid_params(format!(
                                "project `{id}` is not open"
                            ))),
                            Some(ctx) => ctx.config().map(ConfigView::from).ok_or_else(|| {
                                RpcError::invalid_params(format!(
                                    "project `{id}` was opened without config"
                                ))
                            }),
                        }
                    }
                };
                async move { view }
            });
    }
    let ping_host = host_id.to_owned();
    let info = HostInfo {
        host_id: host_id.to_owned(),
        kind: "local".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
    };
    let bus = bus.clone();
    let tasks = tasks.clone();
    router
        .unary(HostPing, move |_ctx, params| {
            let host_id = ping_host.clone();
            async move {
                Ok(Pong {
                    nonce: params.nonce,
                    host_id,
                })
            }
        })
        .unary(HostInfoMethod, move |_ctx, ()| {
            let info = info.clone();
            async move { Ok(info) }
        })
        .unary(TaskList, {
            let tasks = tasks.clone();
            move |_ctx, params| {
                let running = tasks.running(params.project_id.as_deref());
                async move { Ok(running) }
            }
        })
        .unary(TaskCancel, {
            let tasks = tasks.clone();
            move |_ctx, params| {
                let cancelled = tasks.cancel(params.task_id);
                async move { Ok(cancelled) }
            }
        })
        .stream(HostDemoTask, move |_ctx, params, sink| {
            let bus = bus.clone();
            let tasks = tasks.clone();
            async move {
                if params.steps == 0 || params.steps > DemoTaskParams::MAX_STEPS {
                    return Err(RpcError::invalid_params(format!(
                        "steps must be 1..={}",
                        DemoTaskParams::MAX_STEPS
                    )));
                }
                if !DemoTaskParams::INTERVAL_MS.contains(&params.interval_ms) {
                    return Err(RpcError::invalid_params(format!(
                        "intervalMs must be {:?}",
                        DemoTaskParams::INTERVAL_MS
                    )));
                }
                // 작업을 띄우기 전에 구독한다. 먼저 띄우면 첫 진행 알림을 놓칠 수 있다.
                let mut events = bus.subscribe(
                    Filter::all()
                        .scope(tasks.scope().clone())
                        .topics([TOPIC_PROGRESS]),
                );
                let mut handle = tasks.spawn("demo", move |ctx| demo_work(ctx, params));
                // 스트림이 취소되면(stream.cancel · 연결 닫힘) pw-rpc 가 이 future 를 버린다. 그때 작업도 멈춘다.
                let _cancel_task = handle.cancel_on_drop();
                let task_id = handle.id();
                let mut bus_open = true;
                loop {
                    // 종료는 버스가 아니라 작업 상태로 본다. 구독은 Host 범위 전체를 받으므로, 이 핸들러가 credit 을
                    // 기다리는 동안 다른 작업의 알림이 상한을 넘게 쌓이면 이 작업의 종료 알림이 버려질 수 있다.
                    // biased 로 남은 진행 알림을 먼저 비워 마지막 진행이 종료보다 앞서 나가게 한다.
                    let received = tokio::select! {
                        biased;
                        received = events.recv(), if bus_open => received,
                        status = handle.wait() => {
                            sink.send(DemoTaskUpdate::Finished {
                                task_id,
                                outcome: status,
                            })
                            .await?;
                            return Ok(());
                        }
                    };
                    // 밀린 진행 알림(Lagged)은 버려져도 된다 — 다음 알림이 더 새 값이다.
                    let event = match received {
                        Some(Received::Event(event)) => event,
                        Some(Received::Lagged(_)) => continue,
                        None => {
                            bus_open = false;
                            continue;
                        }
                    };
                    let e: TaskProgressEvent = decode(&event.payload)?;
                    if e.task_id == task_id {
                        sink.send(DemoTaskUpdate::Progress {
                            task_id,
                            progress: e.progress,
                        })
                        .await?;
                    }
                }
            }
        });
    router
}

fn decode<T: serde::de::DeserializeOwned>(payload: &Value) -> Result<T, RpcError> {
    serde_json::from_value(payload.clone()).map_err(|e| RpcError::internal(e.to_string()))
}

async fn demo_work(ctx: TaskCtx, params: DemoTaskParams) -> Result<(), String> {
    let total = u64::from(params.steps);
    for done in 1..=total {
        tokio::time::sleep(std::time::Duration::from_millis(params.interval_ms)).await;
        ctx.report(TaskProgress {
            done,
            total: Some(total),
            message: Some(format!("step {done}/{total}")),
        });
    }
    Ok(())
}
