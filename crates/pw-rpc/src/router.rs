//! 메서드 레지스트리. 선언한 메서드에 핸들러를 붙이고, 등록된 메서드를 열거한다.

use std::collections::HashMap;
use std::future::Future;
use std::marker::PhantomData;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::Semaphore;
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use crate::error::RpcError;
use crate::events::EventHub;
use crate::message::{Outbound, notification};
use crate::method::{MethodMeta, Role, StreamMethod, UnaryMethod};
use crate::protocol::{STREAM_CHUNK, StreamChunk, StreamId};
use crate::session::lock;

pub(crate) type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;
pub(crate) type UnaryFn =
    dyn Fn(Ctx, Value) -> Result<BoxFuture<Result<Value, RpcError>>, RpcError> + Send + Sync;
pub(crate) type StreamFn =
    dyn Fn(Ctx, Value, RawSink) -> Result<BoxFuture<Result<(), RpcError>>, RpcError> + Send + Sync;

pub(crate) enum Handler {
    Unary(Box<UnaryFn>),
    Stream(Box<StreamFn>),
}

pub(crate) struct Entry {
    pub meta: MethodMeta,
    pub handler: Handler,
}

/// 호출자. transport 가 연결을 인증한 뒤 세션을 만들 때 정한다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Caller {
    pub role: Role,
    /// 이 연결이 무엇을 위해 열렸는가([`ConnectionScope`]).
    pub scope: ConnectionScope,
    /// 이 연결을 연 창의 식별자(데스크톱은 웹뷰 label). transport 가 정하고 웹뷰가 보낸 값이 아니다. 새로고침 · 웹뷰 재시작으로
    /// 연결이 바뀌어도 같은 창이면 같다 — 연결에 묶인 자원을 같은 창의 새 연결이 이어받을 때 핸들러가 이것으로 가른다(DB 세션,
    /// 14-m3-plan.md M3-05). 모르면(원격 · 시험) `None`.
    pub window: Option<String>,
}

/// 연결의 범위. role 이 「무엇을 할 수 있나」 라면 이것은 「어디에 닿나」 다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum ConnectionScope {
    /// Host 를 직접 고른 연결(`hostId`). role 이 허용하는 전부.
    #[default]
    Host,
    /// 프로젝트로 고른 연결(`projectId`, Host Router 가 채운다 — `pw_core::HostRouter::connect`). 데스크톱의 프로젝트 창이 자기
    /// 프로젝트로 연결한다. 디스패처는 이것으로 막는 것이 없다(role 이 허용하는 전부 — Host 범위와 같다) — 「그 프로젝트의 연결만」
    /// 이 필요한 핸들러가 [`Ctx::scope`] 로 본다(`project.state.set`, git 쓰기, `fs.*` 쓰기, 실행 — `terminal.create` ·
    /// `openWith.run`).
    Project(String),
    /// 파일 하나에만 닿는 연결([`Caller::file`]).
    File(Arc<FileScope>),
    /// MCP 세션의 연결([`Caller::agent`], 결정 M5-D27). Host 범위도 창 범위도 아니다 — 창 범위가 필요한 판정(쓰기 · 실행 · DB ·
    /// 도구 설치 · 언어 서버)은 이것을 거절하고, 툴 메서드만 MCP 세션용 관문(`pw_core::registry::agent::agent_grant`)으로 받는다.
    /// 디스패처는 이것으로 막는 것이 없다(role 이 허용하는 전부 — 막는 것은 핸들러의 관문이다).
    Agent,
}

impl Caller {
    pub fn new(role: Role) -> Self {
        Self {
            role,
            scope: ConnectionScope::Host,
            window: None,
        }
    }

    /// 이 연결을 연 창([`Caller::window`]).
    #[must_use]
    pub fn in_window(mut self, window: impl Into<String>) -> Self {
        self.window = Some(window.into());
        self
    }

    /// 파일 하나에만 닿는 호출자(단일 파일 창, `docs/design/12-m1-plan.md` M1-24). 디스패처는 `file_scope: true` 로 선언한
    /// 메서드만 받고([`MethodMeta::file_scope`](crate::MethodMeta::file_scope)), 이벤트는 Host 범위와
    /// [`FileScope::event_scope`] 만 구독하게 한다. 경로를 받는 핸들러는 [`Ctx::file_scope`] 로 그 파일 밖을 거절한다.
    /// `path` 는 transport 가 정한 실제 경로다(웹뷰가 보낸 값이 아니다).
    pub fn file(role: Role, path: PathBuf) -> Self {
        Self {
            role,
            scope: ConnectionScope::File(Arc::new(FileScope { path })),
            window: None,
        }
    }

    /// MCP 세션의 호출자([`ConnectionScope::Agent`]). 창이 없다.
    pub fn agent(role: Role) -> Self {
        Self {
            role,
            scope: ConnectionScope::Agent,
            window: None,
        }
    }

    /// 파일 범위 호출자면 그 파일.
    pub fn file_scope(&self) -> Option<&FileScope> {
        match &self.scope {
            ConnectionScope::File(file) => Some(file),
            ConnectionScope::Host | ConnectionScope::Project(_) | ConnectionScope::Agent => None,
        }
    }
}

/// 파일 범위 호출자가 닿는 파일.
#[derive(Debug, PartialEq, Eq)]
pub struct FileScope {
    path: PathBuf,
}

impl FileScope {
    /// 정규화한 실제 경로.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 이 파일의 이벤트(`fs.changed`)가 나가는 구독 범위 — `events.subscribe` 의 `projectId` 자리. 프로젝트 id 와 겹치지 않게
    /// `file:` 로 시작한다.
    pub fn event_scope(&self) -> String {
        format!("{FILE_EVENT_SCOPE_PREFIX}{}", self.path.display())
    }
}

impl RpcError {
    /// 파일 범위 호출자([`Caller::file`])가 그 범위 밖을 불렀다(`PERMISSION_DENIED`). 디스패처가 쓰고, 입력에 따라 범위를 넘는
    /// `file_scope` 메서드(프로젝트를 받는 것 등)도 같은 오류로 거절한다.
    pub fn outside_file_scope(method: &str) -> Self {
        RpcError::new(crate::error::code::PERMISSION_DENIED, "permission denied")
            .with_data(serde_json::json!({ "method": method, "scope": "file" }))
    }
}

/// [`FileScope::event_scope`] 의 접두사.
pub const FILE_EVENT_SCOPE_PREFIX: &str = "file:";

/// 세션(연결) 하나의 id. 한 프로세스 안에서 세션마다 다르고 다시 쓰이지 않는다. 연결에 묶인 자원(터미널 등)을 다른 연결이
/// 건드리지 못하게 핸들러가 이것으로 가른다(03-architecture.md 「RPC 설계」 「그 Host 세션 안에서만 유효하다」).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SessionId(pub(crate) u64);

/// 핸들러가 받는 호출 문맥.
#[derive(Clone)]
pub struct Ctx {
    pub(crate) session: SessionId,
    pub(crate) caller: Caller,
    pub(crate) cancel: CancellationToken,
    /// 부른 쪽이 이 호출을 취소했다(`request.cancel` — 세션이 토큰을 취소하기 전에 세운다).
    pub(crate) by_caller: Arc<std::sync::atomic::AtomicBool>,
    /// 세션(연결)의 뿌리 토큰. 핸들러에는 자식만 준다([`Ctx::connection_closed`]) — 핸들러가 연결 전체를 취소하지 못하게.
    pub(crate) closed: CancellationToken,
    pub(crate) events: EventHub,
    pub(crate) point: PointOfNoReturn,
}

impl Ctx {
    pub fn caller(&self) -> &Caller {
        &self.caller
    }

    /// 이 호출이 온 연결의 범위.
    pub fn scope(&self) -> &ConnectionScope {
        &self.caller.scope
    }

    /// 이 호출이 온 연결을 연 창([`Caller::window`]). 모르면 `None`.
    pub fn window(&self) -> Option<&str> {
        self.caller.window.as_deref()
    }

    /// 파일 범위 호출자면 그 파일. 경로를 받는 `file_scope` 메서드는 이것이 있으면 그 파일 밖을 거절한다.
    pub fn file_scope(&self) -> Option<&FileScope> {
        self.caller.file_scope()
    }

    /// 이 호출이 온 세션.
    pub fn session(&self) -> SessionId {
        self.session
    }

    /// 이 호출의 취소 토큰.
    ///
    /// 핸들러의 future 는 취소되면 다음 `.await` 지점에서 버려진다. 그러므로 `.await` 없이 오래 도는 일
    /// (`spawn_blocking` 안의 작업 등)만 이 토큰을 직접 확인하면 된다. 예외는 [`Ctx::point_of_no_return`] 을 세운 뒤다 —
    /// 그 뒤에는 버려지지 않고, 이 토큰은 취소돼도 핸들러는 끝까지 돈다.
    pub fn cancellation(&self) -> &CancellationToken {
        &self.cancel
    }

    pub fn events(&self) -> &EventHub {
        &self.events
    }

    /// 이 호출이 온 연결이 닫히면(창이 닫혀 transport 가 세션을 닫으면) 취소되는 토큰. 호출 하나의 토큰([`Ctx::cancellation`])과
    /// 달리 그 호출이 끝나거나 취소돼도 살아 있다 — 연결에 묶인 자원(DB 세션 등)을 호출 뒤에도 쥔 핸들러가, 연결이 닫히면 그 자원을
    /// 닫는 데 쓴다.
    pub fn connection_closed(&self) -> CancellationToken {
        self.closed.child_token()
    }

    /// 이 호출이 **부른 쪽의 취소**(`request.cancel`)로 취소됐는가 — 연결이 닫혀 취소된 것(창이 닫힘 · 링크가 끊김)은 아니다.
    /// 부른 쪽이 사라져도 끝까지 가야 하는 일(git 쓰기 — `pw_git::write` 머리 주석 4)이 사람이 누른 [취소] 만 받아 멈추는 데 쓴다.
    /// 세션은 `request.cancel` 을 받으면 이 표지를 세운 뒤 호출 토큰을 취소한다 — 호출 토큰이 취소된 것을 본 뒤에 부르면 둘을 가른다.
    /// 그 뒤 연결이 곧 닫혀도(취소한 쪽이 마지막 쥠을 놓음) 표지는 남는다(리뷰 권고 — 뿌리 토큰으로 가르면 그 경합에서 거짓이었다).
    pub fn cancelled_by_caller(&self) -> bool {
        self.by_caller.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// 이 호출의 「되돌릴 수 없는 지점」 표지([`PointOfNoReturn`]). 되돌릴 수 없는 효과(DB 커밋)를 내기 직전에 세운다.
    pub fn point_of_no_return(&self) -> PointOfNoReturn {
        self.point.clone()
    }
}

/// 호출 하나의 「되돌릴 수 없는 지점」 표지 — 핸들러가 **되돌릴 수 없는 효과를 내기 직전**(`db_execute` 의 커밋)에
/// [`Self::pass`] 로 세운다(16-m5-plan M5-18 이월 — 커밋 뒤 취소를 결과 · 감사에 남기기).
///
/// 세션은 취소(`request.cancel` · 세션 닫힘)가 오면 핸들러 future 를 그 자리에서 버린다. 표지가 선 뒤에는 버리지 않고 핸들러를
/// 끝까지 기다려 그 결과로 답한다 — 효과가 났는데 「취소됨」 으로 답하지 않게. **취소를 무시하는 일반 수단이 아니다**: 효과를
/// 정한 뒤 그 효과를 끝내고 답하는 데만 쓴다. 표지 뒤의 일은 짧아야 한다(취소한 쪽은 답을 시한까지만 기다린다 —
/// `pw_mcp::client`). 표지를 세우지 않는 핸들러의 취소 동작은 그대로다.
///
/// 세움과 취소가 겹치면 한 잠금 안에서 가른다: 취소가 먼저면 [`Self::pass`] 가 `false` 를 돌려주고(핸들러는 효과를 내지 말고
/// 되돌린다 — 세션이 곧 버린다), 표지가 먼저면 그 뒤의 취소는 핸들러를 버리지 않는다. 스트림 호출에서는 늘 `false` 다 — 스트림은
/// 취소되면 그대로 버려진다.
///
/// 핸들러가 띄운 태스크로 옮겨 쓸 수 있다(`Clone` · `Send`). 표지가 선 뒤에도 [`Ctx::cancellation`] 의 토큰은 취소될 수 있다 —
/// 표지 뒤의 일은 그 토큰을 보지 않는다.
#[derive(Clone)]
pub struct PointOfNoReturn {
    state: Arc<Mutex<PointState>>,
    cancel: CancellationToken,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PointState {
    /// 아직 서지 않았다 — 취소되면 버려진다.
    Open,
    /// 섰다 — 취소돼도 끝까지 돈다.
    Passed,
    /// 취소로 버려졌다(버려진다). 스트림 호출은 처음부터 이것이다.
    Abandoned,
}

impl PointOfNoReturn {
    pub(crate) fn new(cancel: CancellationToken) -> Self {
        Self {
            state: Arc::new(Mutex::new(PointState::Open)),
            cancel,
        }
    }

    /// 세울 수 없는 표지(스트림 호출).
    pub(crate) fn unavailable(cancel: CancellationToken) -> Self {
        Self {
            state: Arc::new(Mutex::new(PointState::Abandoned)),
            cancel,
        }
    }

    /// 표지를 세운다. `true` 면 섰다 — 이제 취소돼도 핸들러는 버려지지 않으니 효과를 내고 답한다. `false` 면 이미 취소됐다 —
    /// 효과를 내지 말고 되돌린다. 두 번 불러도 같은 답이다.
    pub fn pass(&self) -> bool {
        let mut state = lock(&self.state);
        if *state == PointState::Open {
            *state = if self.cancel.is_cancelled() {
                PointState::Abandoned
            } else {
                PointState::Passed
            };
        }
        *state == PointState::Passed
    }

    /// 세션이 취소를 보고 부른다. 표지가 서지 않았으면 버림으로 정하고 `true`(핸들러를 버린다), 섰으면 `false`(끝까지 기다린다).
    pub(crate) fn abandon(&self) -> bool {
        let mut state = lock(&self.state);
        if *state == PointState::Open {
            *state = PointState::Abandoned;
        }
        *state == PointState::Abandoned
    }
}

/// 스트림 하나의 공유 상태. sink 와 세션이 함께 갖는다.
pub(crate) struct StreamState {
    pub credit: Semaphore,
    /// `stream.end` 가 이미 나갔는가. 청크 전송과 end 전송을 이 잠금 하나로 직렬화한다 —
    /// 핸들러가 sink 를 떼어 낸 태스크로 옮겨도 end 뒤에는 청크가 나가지 못한다.
    /// credit 을 닫는 것만으로는 이미 permit 을 얻은 send 와의 경합이 남는다.
    pub ended: Mutex<bool>,
}

impl StreamState {
    pub fn new() -> Self {
        // 초기 credit 0. 클라이언트가 응답의 streamId 를 알기 전에 청크가 나가지 않는다.
        Self {
            credit: Semaphore::new(0),
            ended: Mutex::new(false),
        }
    }
}

pub(crate) struct RawSink {
    pub stream_id: StreamId,
    pub state: Arc<StreamState>,
    pub out: UnboundedSender<Outbound>,
}

/// 스트림 핸들러가 청크를 보내는 곳.
pub struct StreamSink<T> {
    raw: RawSink,
    _item: PhantomData<fn(T)>,
}

impl<T: Serialize> StreamSink<T> {
    pub fn stream_id(&self) -> StreamId {
        self.raw.stream_id
    }

    /// credit 이 생길 때까지 기다린 뒤 청크 하나를 보내고 credit 1 을 쓴다.
    ///
    /// 백프레셔는 이 대기 하나로 걸린다 — 클라이언트가 credit 을 주지 않으면 핸들러가 여기서 멈춘다.
    /// 스트림이 이미 끝났거나 취소됐으면 아무것도 보내지 않고 `CANCELLED` 를 돌려준다.
    pub async fn send(&self, item: T) -> Result<(), RpcError> {
        // 직렬화를 credit 보다 먼저 한다. 보내지 못할 항목이 credit 을 쓰지 않게.
        let data = serde_json::to_value(item).map_err(|e| RpcError::internal(e.to_string()))?;
        // 스트림이 끝나면 credit 이 닫혀 기다리던 send 도 여기서 깨어나 오류로 끝난다.
        let permit = self
            .raw
            .state
            .credit
            .acquire()
            .await
            .map_err(|_| RpcError::cancelled())?;
        permit.forget();
        let ended = lock(&self.raw.state.ended);
        if *ended {
            return Err(RpcError::cancelled());
        }
        let chunk = StreamChunk {
            stream_id: self.raw.stream_id,
            data,
        };
        self.raw
            .out
            .send(notification(STREAM_CHUNK, &chunk))
            .map_err(|_| RpcError::cancelled())
    }
}

fn decode<P: DeserializeOwned>(params: Value) -> Result<P, RpcError> {
    serde_json::from_value(params).map_err(|e| RpcError::invalid_params(e.to_string()))
}

/// 메서드 레지스트리. 다 채운 뒤 `Arc` 로 세션들이 공유한다.
#[derive(Default)]
pub struct Router {
    entries: HashMap<&'static str, Entry>,
}

impl Router {
    pub fn new() -> Self {
        Self::default()
    }

    /// unary 메서드에 핸들러를 붙인다.
    ///
    /// # Panics
    /// 같은 이름이 이미 등록돼 있거나 메타데이터가 [`MethodMeta::validate`] 를 통과하지 못하면 패닉한다(프로그래밍 오류).
    pub fn unary<M, F, Fut>(&mut self, _method: M, handler: F) -> &mut Self
    where
        M: UnaryMethod,
        F: Fn(Ctx, M::Params) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<M::Result, RpcError>> + Send + 'static,
    {
        let erased = move |ctx: Ctx,
                           params: Value|
              -> Result<BoxFuture<Result<Value, RpcError>>, RpcError> {
            let fut = handler(ctx, decode(params)?);
            Ok(Box::pin(async move {
                let result = fut.await?;
                serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
            }))
        };
        self.insert(M::META, Handler::Unary(Box::new(erased)))
    }

    /// 스트림 메서드에 핸들러를 붙인다. 핸들러가 `Ok` 로 끝나면 스트림은 completed, `Err` 면 failed 로 닫힌다.
    ///
    /// # Panics
    /// 같은 이름이 이미 등록돼 있거나 메타데이터가 [`MethodMeta::validate`] 를 통과하지 못하면 패닉한다(프로그래밍 오류).
    pub fn stream<M, F, Fut>(&mut self, _method: M, handler: F) -> &mut Self
    where
        M: StreamMethod,
        F: Fn(Ctx, M::Params, StreamSink<M::Item>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), RpcError>> + Send + 'static,
    {
        let erased = move |ctx: Ctx,
                           params: Value,
                           raw: RawSink|
              -> Result<BoxFuture<Result<(), RpcError>>, RpcError> {
            let sink = StreamSink {
                raw,
                _item: PhantomData,
            };
            Ok(Box::pin(handler(ctx, decode(params)?, sink)))
        };
        self.insert(M::META, Handler::Stream(Box::new(erased)))
    }

    fn insert(&mut self, meta: MethodMeta, handler: Handler) -> &mut Self {
        // rpc_method! 는 이 검사를 컴파일 타임에 한다. Method 를 손으로 구현한 경우를 여기서 막는다.
        if let Err(reason) = meta.validate() {
            panic!("rpc method `{}` is invalid: {reason}", meta.name);
        }
        let previous = self.entries.insert(meta.name, Entry { meta, handler });
        assert!(
            previous.is_none(),
            "rpc method `{}` registered twice",
            meta.name
        );
        self
    }

    /// 이름이 `prefix` 로 시작하는 메서드를 걷어 낸다(걷은 개수). 조립이 끝난 뒤 그 Host 에 없어야 할 갈래를 빼는 데 쓴다 — Relay 는
    /// 묶음(`bundle.`)을 받지 않는다(18-m7-plan M7-04, M7-10 리뷰 권고 6).
    pub fn remove_prefix(&mut self, prefix: &str) -> usize {
        let before = self.entries.len();
        self.entries.retain(|name, _| !name.starts_with(prefix));
        before - self.entries.len()
    }

    /// 등록된 메서드의 메타데이터를 이름순으로.
    pub fn methods(&self) -> Vec<&MethodMeta> {
        let mut metas: Vec<_> = self.entries.values().map(|e| &e.meta).collect();
        metas.sort_by_key(|m| m.name);
        metas
    }

    pub(crate) fn entry(&self, name: &str) -> Option<&Entry> {
        self.entries.get(name)
    }
}

#[cfg(test)]
mod point_tests {
    use super::PointOfNoReturn;
    use tokio_util::sync::CancellationToken;

    /// 호출 토큰이 이미 취소됐으면 세션이 아직 그 취소를 보지 못했어도 표지는 서지 않는다 — 먼저 온 취소가 이긴다(리뷰 R15).
    #[test]
    fn a_cancelled_call_cannot_pass_even_before_the_session_abandons_it() {
        let token = CancellationToken::new();
        let point = PointOfNoReturn::new(token.clone());
        token.cancel();
        assert!(!point.pass());
        assert!(point.abandon(), "the session then drops the handler");
    }

    /// 선 뒤에는 세션이 버리지 못하고, 두 번 세워도 같은 답이다.
    #[test]
    fn a_passed_point_is_not_abandoned() {
        let token = CancellationToken::new();
        let point = PointOfNoReturn::new(token.clone());
        assert!(point.pass());
        token.cancel();
        assert!(!point.abandon());
        assert!(point.pass());
    }
}
