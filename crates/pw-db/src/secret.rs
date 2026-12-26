//! 비밀 — 비밀마다 키체인 항목과 대상 묶기, `env` 참조(M3-02, 결정 M3-D12).
//!
//! - 키체인 항목 하나 = 비밀 하나: 서비스 [`SERVICE`], 계정 `<프로젝트 id>/<연결 id>/<키>`([`account`]).
//! - **대상 묶기**: 항목에는 값과 함께 저장할 때의 대상([`DbSecretTarget`] — 드라이버 · 호스트 · 포트 · 사용자 · 터널 `host_ref` ·
//!   `sslmode` 와 인증서 경로)을 적는다. 쓸 때 지금 설정의 대상과 다르면 그 비밀을 쓰지 않고 「비밀 필요」 로 답한다 — 커밋된 설정을
//!   누가 바꿔 호스트를 갈아 끼우거나 TLS 를 내려도 저장한 비밀이 사람 모르게 나가지 않는다.
//!   비밀이 필요하다는 답(`3101`)은 지금 대상과, 대상이 바뀐 것이면 저장할 때의 대상을 함께 싣는다(값은 싣지 않는다). `db.secret.set` 은
//!   창이 사람에게 보여 준 대상을 받아 지금 설정과 다르면 거절한다 — 사람이 본 적 없는 대상에 묶이지 않는다.
//! - 목록(`db.connection.list`)은 키체인을 읽지 않는다: 저장할 때 대상의 사본을 확인 기록(`db.json`, [`crate::trust`])에도 적고 목록은
//!   그것으로 상태를 정한다. 값과 대상의 정본은 키체인 항목이고, 연결을 열 때(`resolve`)만 읽는다.
//! - 값은 RPC 응답 · 로그 · 알림 어디에도 나가지 않는다: 값은 [`Secret`] 으로만 들고(`Debug` 가 가린다), 이 모듈의 로그는 계정 ·
//!   이유만 적는다. `db.secret.set` 의 입력 타입도 `Debug` 에서 값을 가린다.
//! - 키체인은 [`SecretStore`] 뒤에 있다. 앱은 [`KeyringStore`](OS 키체인), 시험은 [`MemorySecretStore`] 를 쓴다 — 시험이 사람의
//!   키체인을 건드리지 않는다.
//! - `env` 참조의 값은 [`EnvLookup`] 으로 그 프로젝트의 런타임 환경에서 읽는다(연결을 열 때만, [`crate::trust`]).

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fmt;
use std::path::Path;
use std::sync::Arc;

use pw_db_types::{DriverKind, Secret, SslMode};
use pw_rpc::{ConnectionScope, Router, RpcError, code as rpc_code, rpc_method};
use pw_runtime::Runtime;
use serde::{Deserialize, Serialize};

use crate::config::{
    Connections, DbConnectionConfig, DbPasswordRef, check_connection_id, lock, not_found,
    require_project_window,
};

/// 키체인 서비스 이름(14-m3-plan.md M3-02).
pub const SERVICE: &str = "dev.pitwall.db";
/// 비밀 값의 길이 상한(바이트).
pub const SECRET_LIMIT: usize = 64 * 1024;

/// 비밀의 종류.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    PartialOrd,
    Ord,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum DbSecretKey {
    Password,
    /// 에이전트용 사용자의 비밀번호(`crate::agent_user`).
    AgentPassword,
}

impl DbSecretKey {
    pub const ALL: [Self; 2] = [Self::Password, Self::AgentPassword];

    pub fn id(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::AgentPassword => "agentPassword",
        }
    }
}

impl DbSecretKey {
    /// 확인 기록(`db.json`)의 대상 사본의 열쇠.
    fn approval_key(self, connection_id: &str) -> String {
        match self {
            Self::Password => connection_id.to_owned(),
            Self::AgentPassword => crate::agent_user::approval_key(connection_id),
        }
    }
}

/// 키체인 항목의 계정: `<프로젝트 id>/<연결 id>/<키>`. 프로젝트 id(16진수)와 연결 id 에는 `/` 가 없다.
pub fn account(project_id: &str, connection_id: &str, key: DbSecretKey) -> String {
    format!("{project_id}/{connection_id}/{}", key.id())
}

/// 다른 머신 체크아웃의 비밀이 Desktop 키체인에 놓이는 계정: `<머신 id>/<프로젝트 id>/<연결 id>/<키>`(결정 D47 — 머신 id 는 링크가
/// 서명으로 증명한 Relay 키의 지문, 프로젝트 id 는 그 머신 레지스트리의 것. 18-m7-plan M7-12 ②). 묶음은 열쇠에 없다 — 멤버를 다른
/// 묶음으로 옮겨도 비밀이 따라온다. 끝의 세 마디(프로젝트 · 연결 · 키)에 `/` 가 없어 머신 id 에 `/` 가 있어도 다른 계정과 겹치지
/// 않고, 로컬 계정([`account`])보다 마디가 하나 많다.
pub fn machine_account(
    machine: &str,
    project_id: &str,
    connection_id: &str,
    key: DbSecretKey,
) -> String {
    format!("{machine}/{}", account(project_id, connection_id, key))
}

/// 그 머신의 계정 목록을 두는 항목(값은 계정 이름의 JSON 배열 — 비밀 값이 아니다). 키체인은 계정을 나열하지 못해, 「이 머신을 새로
/// 믿기」 가 옛 머신 id 의 비밀을 지울 때(메인 판정 M7-P6) 이것을 읽는다. 끝 마디 `index` 는 [`DbSecretKey::id`] 가 아니다.
pub fn machine_index_account(machine: &str) -> String {
    format!("{machine}/index")
}

/// 비밀을 부른 창의 요청 하나 — 그 창(링크로 온 연결이면 Relay 가 붙인 `<기기 id>/<label>`)과 요청 id(JSON 글 — `7` · `"a"`).
/// 원격 Relay 는 Desktop 에 청할 때 이것을 대고, Desktop 은 그 요청이 지금 기다리는 중이고 비밀이 필요한 메서드일 때만 답한다
/// (18-m7-plan M7-12 리뷰 F1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretCall {
    pub window: String,
    pub request: String,
}

impl SecretCall {
    /// 이 태스크에서 지금 도는 창의 요청(`pw_rpc::current_call`). 창이 없거나 요청 밖이면 `None`. 핸들러 future 안(블로킹 구간에
    /// 들어가기 전)에서 부른다.
    pub fn current() -> Option<Self> {
        let call = pw_rpc::current_call()?;
        Some(Self {
            window: call.window?,
            request: serde_json::to_string(&call.request).ok()?,
        })
    }
}

/// 비밀을 읽게 한 흐름이 누구의 것인가(18-m7-plan M7-12 ② ④). 연결을 여는 자리([`crate::connection`]) · 비밀을 넣고 지우는 자리가
/// 키체인을 쓰는 블로킹 구간에 [`with_asker`] 로 세우고, 「Desktop 에 묻는」 저장소(`crate::desktop_secret::DesktopSecrets` — 원격
/// Relay)가 본다. 다른 저장소는 보지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretAsker {
    /// 그 프로젝트 창(사람)의 증거와, 알면 그 비밀을 부른 요청.
    Window(Option<SecretCall>),
    /// 창의 사슬(`run.start` · `run.restart` · `debug.start` 의 `sql` 단계 — 19-v1-plan V1-18): 그 요청 안에서 그 요청을 대고 묻되,
    /// 받은 답을 `into` 에 받아 둔다. 이미 받아 둔 계정은 다시 묻지 않는다(Desktop 은 밝힌 연결마다 한 번만 답한다).
    Holding {
        call: SecretCall,
        into: Arc<HeldSecrets>,
    },
    /// 창의 사슬 단계를 띄울 때: [`Self::Holding`] 으로 받아 둔 것만 쓰고 **묻지 않는다** — 요청에 답한 뒤라 Desktop 은 답하지 않는다.
    Held(Arc<HeldSecrets>),
    /// 에이전트(MCP 세션)의 증거 — Desktop 에 묻지 않는다(D48 · D60).
    Agent,
}

/// 창의 사슬 하나가 그 요청 안에서 받아 둔 비밀(계정 → 받은 항목, 없음이면 `None`). 메모리에만 있고 디스크 · 로그에 쓰지 않는다
/// (`Debug` 는 계정 수만). **그 계정을 쓰는 단계가 모두 띄워지면 곧바로 버린다**(리뷰 권고 2): 단계마다 [`Self::claim`] 으로 계정을
/// 쥐고, 그 단계가 연결을 연 뒤(또는 띄우지 않고 버려지면) 놓는다 — 마지막으로 놓을 때 그 항목을 지운다. 쥔 단계가 없는 계정은
/// 받아 두지 않는다. 사슬이 멈추면 남은 단계가 버려지며 함께 놓인다.
#[derive(Default)]
pub struct HeldSecrets {
    items: std::sync::Mutex<BTreeMap<String, Option<Secret>>>,
    /// 계정 → 그것을 쓸 남은 단계 수.
    users: std::sync::Mutex<BTreeMap<String, usize>>,
}

impl HeldSecrets {
    /// 받아 둔 것(받지 않았으면 바깥 `None`).
    pub fn get(&self, account: &str) -> Option<Option<Secret>> {
        lock(&self.items).get(account).cloned()
    }

    /// 받은 것을 둔다 — 그 계정을 쥔 단계가 있을 때만.
    pub fn keep(&self, account: &str, item: Option<Secret>) {
        let users = lock(&self.users);
        if users.get(account).is_some_and(|n| *n > 0) {
            lock(&self.items).insert(account.to_owned(), item);
        }
    }

    /// 단계 하나가 그 계정을 쥔다. 돌려준 것을 버리면 놓는다.
    pub fn claim(self: &Arc<Self>, account: String) -> HeldClaim {
        *lock(&self.users).entry(account.clone()).or_default() += 1;
        HeldClaim {
            held: Arc::clone(self),
            account,
        }
    }

    /// 받아 둔 계정 수(시험).
    pub fn len(&self) -> usize {
        lock(&self.items).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// [`HeldSecrets::claim`] 의 쥠. 버리면 놓고, 그 계정을 쥔 단계가 더 없으면 받아 둔 항목을 지운다.
pub struct HeldClaim {
    held: Arc<HeldSecrets>,
    account: String,
}

impl Drop for HeldClaim {
    fn drop(&mut self) {
        let mut users = lock(&self.held.users);
        let left = users.get_mut(&self.account).map(|n| {
            *n = n.saturating_sub(1);
            *n
        });
        if left == Some(0) {
            users.remove(&self.account);
            lock(&self.held.items).remove(&self.account);
        }
    }
}

impl fmt::Debug for HeldSecrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "HeldSecrets({} account(s))", self.len())
    }
}

impl PartialEq for HeldSecrets {
    fn eq(&self, other: &Self) -> bool {
        std::ptr::eq(self, other)
    }
}

impl Eq for HeldSecrets {}

#[cfg(test)]
mod held_tests {
    use super::*;

    /// 리뷰 권고 2: 받아 둔 비밀은 그 계정을 쥔 마지막 단계가 놓을 때 지워진다. 쥔 단계가 없는 계정은 받아 두지 않는다.
    #[test]
    fn a_held_secret_is_dropped_when_its_last_step_lets_go() {
        let held = Arc::new(HeldSecrets::default());
        let first = held.claim("p/dev/password".into());
        let second = held.claim("p/dev/password".into());
        let other = held.claim("p/ci/password".into());
        held.keep("p/dev/password", Some(Secret::new("dev-secret")));
        held.keep("p/ci/password", Some(Secret::new("ci-secret")));
        held.keep("p/unclaimed/password", Some(Secret::new("nobody")));
        assert_eq!(held.len(), 2);
        drop(other);
        assert_eq!(held.get("p/ci/password"), None);
        drop(first);
        assert_eq!(
            held.get("p/dev/password"),
            Some(Some(Secret::new("dev-secret")))
        );
        drop(second);
        assert!(held.is_empty());
    }
}

impl SecretAsker {
    /// 창의 증거 + 지금 도는 요청([`SecretCall::current`]). 핸들러 future 안에서 부른다.
    pub fn window() -> Self {
        Self::Window(SecretCall::current())
    }
}

thread_local! {
    static ASKER: std::cell::RefCell<Option<SecretAsker>> = const { std::cell::RefCell::new(None) };
}

/// `f` 가 도는 동안 이 스레드의 [`current_asker`] 를 `asker` 로 둔다(끝나면 앞의 값으로 — 패닉해도).
pub fn with_asker<R>(asker: SecretAsker, f: impl FnOnce() -> R) -> R {
    struct Restore(Option<SecretAsker>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let before = self.0.take();
            ASKER.with(|a| *a.borrow_mut() = before);
        }
    }
    let _restore = Restore(ASKER.with(|a| a.borrow_mut().replace(asker)));
    f()
}

/// 이 스레드에서 지금 비밀을 읽게 한 흐름. 세운 곳이 없으면 `None` — 묻는 저장소는 묻지 않는다(fail-closed).
pub fn current_asker() -> Option<SecretAsker> {
    ASKER.with(|a| a.borrow().clone())
}

/// 비밀을 보내도 되는 대상. 이 중 하나라도 바뀌면 저장한 비밀을 쓰지 않는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbSecretTarget {
    pub driver: DriverKind,
    pub host: Option<String>,
    /// Port in use (the driver's default if not set).
    pub port: Option<u16>,
    pub user: Option<String>,
    /// 터널 목적지(`ssh_tunnel.host_ref`).
    pub tunnel: Option<String>,
    /// 쓰이는 `sslmode`(적지 않았으면 기본값).
    pub sslmode: SslMode,
    pub sslrootcert: Option<String>,
    pub sslcert: Option<String>,
    pub sslkey: Option<String>,
}

impl DbSecretTarget {
    pub fn of(config: &DbConnectionConfig) -> Self {
        Self {
            driver: config.driver,
            host: config.host.clone(),
            port: config.effective_port(),
            user: config.user.clone(),
            tunnel: config.ssh_tunnel.as_ref().map(|t| t.host_ref.clone()),
            sslmode: config.effective_ssl_mode(),
            sslrootcert: config.sslrootcert.clone(),
            sslcert: config.sslcert.clone(),
            sslkey: config.sslkey.clone(),
        }
    }
}

/// 비밀을 쓰지 못하는 이유.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SecretMissing {
    /// 키체인에 항목이 없다(또는 읽을 수 없는 항목).
    Missing,
    /// 저장할 때의 대상과 지금 설정이 다르다 — 그 비밀은 쓰지 않는다.
    TargetChanged,
    /// 키체인을 쓸 수 없다(잠김 · 서비스 없음 등).
    Unavailable,
}

/// 키체인 항목에 넣는 것(JSON). 값과 대상을 한 항목에 둔다 — 둘을 따로 고칠 수 없다.
#[derive(Serialize, Deserialize)]
struct Item {
    v: u32,
    target: DbSecretTarget,
    value: Secret,
}

/// 키체인 접근의 실패. 메시지에 값을 넣지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreError(pub String);

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for StoreError {}

/// 비밀 저장소(서비스 [`SERVICE`] 아래의 계정 → 문자열).
pub trait SecretStore: Send + Sync {
    /// 없으면 `Ok(None)`.
    fn get(&self, account: &str) -> Result<Option<Secret>, StoreError>;
    fn set(&self, account: &str, value: &Secret) -> Result<(), StoreError>;
    /// 없어도 `Ok`.
    fn delete(&self, account: &str) -> Result<(), StoreError>;

    /// 이 저장소가 비밀을 붙은 Desktop 에 묻는가(원격 Relay — `crate::desktop_secret::DesktopSecrets`). 그러면 창의 사슬은 띄우기
    /// 전에 그 요청 안에서 비밀을 받아 둔다(19-v1-plan V1-18 — [`SecretAsker::Holding`]). 키체인 · 메모리 저장소는 아니다.
    fn asks_desktop(&self) -> bool {
        false
    }

    /// 이 저장소가 Host 에 내는 메서드. 키체인 · 메모리 저장소는 없다. 「Desktop 에 묻는」 저장소(원격 Relay — 18-m7-plan M7-12)가
    /// 붙은 Desktop 이 청을 받고 답하는 `secret.requests` · `secret.answer` 를 낸다. Host 조립(`pw_host::assemble`)이 부른다.
    fn register(self: Arc<Self>, _router: &mut Router) {}
}

/// OS 키체인(`keyring` — macOS Keychain · Windows Credential Manager · Secret Service).
pub struct KeyringStore {
    service: String,
}

impl KeyringStore {
    /// 서비스 [`SERVICE`].
    pub fn new() -> Self {
        Self::with_service(SERVICE)
    }

    /// 다른 서비스 이름(사람이 고르는 시험 전용 이름 등).
    pub fn with_service(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, StoreError> {
        keyring::Entry::new(&self.service, account).map_err(|e| StoreError(e.to_string()))
    }
}

impl Default for KeyringStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretStore for KeyringStore {
    fn get(&self, account: &str) -> Result<Option<Secret>, StoreError> {
        match self.entry(account)?.get_password() {
            Ok(value) => Ok(Some(Secret::new(value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(StoreError(e.to_string())),
        }
    }

    fn set(&self, account: &str, value: &Secret) -> Result<(), StoreError> {
        self.entry(account)?
            .set_password(value.expose())
            .map_err(|e| StoreError(e.to_string()))
    }

    fn delete(&self, account: &str) -> Result<(), StoreError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(StoreError(e.to_string())),
        }
    }
}

/// 메모리 저장소(시험용 — 사람의 키체인을 건드리지 않는다). 읽은 계정을 센다.
#[derive(Default)]
pub struct MemorySecretStore {
    items: std::sync::Mutex<BTreeMap<String, Secret>>,
    reads: std::sync::Mutex<Vec<String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 들어 있는 계정.
    pub fn accounts(&self) -> Vec<String> {
        lock(&self.items).keys().cloned().collect()
    }

    /// 항목의 원문(값과 대상의 JSON).
    pub fn raw(&self, account: &str) -> Option<String> {
        lock(&self.items)
            .get(account)
            .map(|s| s.expose().to_owned())
    }

    /// 항목을 그대로 넣는다(옛 형식 · 깨진 항목 시험).
    pub fn put_raw(&self, account: &str, raw: &str) {
        lock(&self.items).insert(account.to_owned(), Secret::new(raw));
    }

    /// 지금까지 읽은 계정(순서대로).
    pub fn reads(&self) -> Vec<String> {
        lock(&self.reads).clone()
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> Result<Option<Secret>, StoreError> {
        lock(&self.reads).push(account.to_owned());
        Ok(lock(&self.items).get(account).cloned())
    }

    fn set(&self, account: &str, value: &Secret) -> Result<(), StoreError> {
        lock(&self.items).insert(account.to_owned(), value.clone());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), StoreError> {
        lock(&self.items).remove(account);
        Ok(())
    }
}

/// 프로젝트의 런타임 환경에서 변수 하나를 읽는다(`env` 참조를 푸는 자리).
pub trait EnvLookup: Send + Sync {
    /// `root` 는 프로젝트 루트. 없으면 `None`.
    fn var(&self, project_id: &str, root: &Path, name: &str) -> Option<Secret>;
}

/// 앱의 런타임 환경(`pw_runtime::Runtime::env` — 로그인 셸 · mise 등). 신뢰하지 않은 프로젝트에서는 런타임이 제공자를 돌리지
/// 않지만, 그 전에 신뢰 게이트가 막는다.
pub struct RuntimeEnv(pub Arc<Runtime>);

impl EnvLookup for RuntimeEnv {
    fn var(&self, project_id: &str, root: &Path, name: &str) -> Option<Secret> {
        let resolved = self.0.env(project_id, root);
        let value = if name == "PATH" {
            Some(resolved.env.path.clone())
        } else {
            resolved.env.vars.get(OsStr::new(name)).cloned()
        };
        value.and_then(|v| v.into_string().ok()).map(Secret::new)
    }
}

/// 키체인 항목 하나를 읽은 결과.
pub(crate) enum Stored {
    Usable(Secret),
    /// 쓸 수 없다. 대상이 바뀐 것이면 저장할 때의 대상(값이 아니라 대상만).
    Unusable(SecretMissing, Option<DbSecretTarget>),
}

/// 키체인 항목(값 + 대상의 JSON)의 크기 상한. Windows Credential Manager 는 UTF-16 으로 2560 바이트까지 받는다
/// (`CRED_MAX_CREDENTIAL_BLOB_SIZE`) — 넘으면 저장 순간에 「너무 깁니다」 로 거절한다.
pub(crate) fn item_fits(raw: &str, windows: bool) -> bool {
    if windows {
        raw.encode_utf16().count() * 2 <= 2560
    } else {
        raw.len() <= SECRET_LIMIT + 4096
    }
}

impl Connections {
    /// 저장한 비밀을 지금 설정의 대상으로 쓸 수 있는가. 대상이 다르면 값을 버리고 저장할 때의 대상을 돌려준다.
    pub(crate) fn stored_secret(
        &self,
        project_id: &str,
        connection_id: &str,
        key: DbSecretKey,
        config: &DbConnectionConfig,
    ) -> Stored {
        let account = account(project_id, connection_id, key);
        let raw = match self.secrets.get(&account) {
            Ok(Some(raw)) => raw,
            Ok(None) => return Stored::Unusable(SecretMissing::Missing, None),
            Err(e) => {
                tracing::warn!(target: "pw_db", %account, %e, "cannot read the keychain");
                return Stored::Unusable(SecretMissing::Unavailable, None);
            }
        };
        let item: Item = match serde_json::from_str(raw.expose()) {
            Ok(item) => item,
            Err(_) => {
                tracing::warn!(target: "pw_db", %account, "unreadable keychain item; asking again");
                return Stored::Unusable(SecretMissing::Missing, None);
            }
        };
        if item.target != DbSecretTarget::of(config) {
            tracing::info!(target: "pw_db", %account, "the connection target changed since the secret was saved; not using it");
            return Stored::Unusable(SecretMissing::TargetChanged, Some(item.target));
        }
        Stored::Usable(item.value)
    }

    /// `db.secret.set`. 신뢰한 프로젝트만 — 미신뢰 설정의 대상으로 키체인 항목을 만들지 않는다.
    pub fn set_secret(
        &self,
        scope: &ConnectionScope,
        params: &DbSecretSetParams,
    ) -> Result<(), RpcError> {
        require_project_window(scope, &params.project_id)?;
        let trusted = self.trust_gate(&params.project_id, params.worktree.as_deref())?;
        check_connection_id(&params.connection_id)?;
        if params.value.expose().len() > SECRET_LIMIT {
            return Err(RpcError::invalid_params(format!(
                "a secret is at most {SECRET_LIMIT} bytes"
            )));
        }
        let _writing = lock(&self.writing);
        let loaded = self.load(trusted.id(), params.worktree.as_deref())?;
        let connection = loaded
            .get(&params.connection_id)
            .ok_or_else(|| not_found(&params.connection_id))?;
        let config = connection.config.as_ref().map_err(|e| {
            RpcError::invalid_params(format!("the connection config is invalid: {e}"))
        })?;
        let config = &match params.key {
            DbSecretKey::Password => config.clone(),
            DbSecretKey::AgentPassword => {
                self.agent_config(&loaded, &params.connection_id, config)?
            }
        };
        if config.password != Some(DbPasswordRef::Keychain) {
            return Err(RpcError::invalid_params(
                "the connection does not keep its password in the keychain (`password = { secret_ref = \"keychain\" }`)",
            ));
        }
        // 창이 보여 준 대상과 지금 설정이 다르면(그 사이 `git pull` 등) 사람이 본 적 없는 대상에 묶지 않는다.
        let target = DbSecretTarget::of(config);
        if target != params.target {
            return Err(RpcError::new(
                rpc_code::CONFLICT,
                "the connection target changed since it was shown; ask again",
            )
            .with_data(
                serde_json::json!({ "connectionId": params.connection_id, "target": target }),
            ));
        }
        // 목록의 상태 판정이 쓰는 대상 사본(db.json)을 쓸 수 있는지 먼저 본다 — 깨진 기록은 덮지 않는다.
        self.approvals_for_write(trusted.id())?;
        let item = Item {
            v: 1,
            target: target.clone(),
            value: params.value.clone(),
        };
        let raw = serde_json::to_string(&item).map_err(|e| RpcError::internal(e.to_string()))?;
        if !item_fits(&raw, cfg!(windows)) {
            return Err(RpcError::invalid_params(
                "the secret is too long for this system's keychain",
            ));
        }
        let account = account(&params.project_id, &params.connection_id, params.key);
        self.secrets
            .set(&account, &Secret::new(raw))
            .map_err(|e| RpcError::internal(format!("cannot write the keychain: {e}")))?;
        let id = params.key.approval_key(&params.connection_id);
        self.update_approvals(trusted.id(), move |a| {
            a.secrets.insert(id, target);
        })?;
        tracing::info!(target: "pw_db", %account, "db secret saved");
        Ok(())
    }

    /// `db.secret.clear`.
    pub fn clear_secret(
        &self,
        scope: &ConnectionScope,
        params: &DbSecretClearParams,
    ) -> Result<(), RpcError> {
        require_project_window(scope, &params.project_id)?;
        check_connection_id(&params.connection_id)?;
        let account = account(&params.project_id, &params.connection_id, params.key);
        self.secrets
            .delete(&account)
            .map_err(|e| RpcError::internal(format!("cannot write the keychain: {e}")))?;
        tracing::info!(target: "pw_db", %account, "db secret cleared");
        let _writing = lock(&self.writing);
        let id = params.key.approval_key(&params.connection_id);
        self.update_approvals(&params.project_id, move |a| {
            a.secrets.remove(&id);
        })
    }

    /// 연결을 지울 때 그 연결의 비밀을 모두 지운다.
    pub(crate) fn clear_all_secrets(&self, project_id: &str, connection_id: &str) {
        for key in DbSecretKey::ALL {
            let account = account(project_id, connection_id, key);
            if let Err(e) = self.secrets.delete(&account) {
                tracing::warn!(target: "pw_db", %account, %e, "cannot remove a db secret");
            }
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSecretSetParams {
    pub project_id: String,
    /// 활성 워크트리의 꼭대기(`ActiveWorktree.top`, 절대 경로). 공유 설정을 그 워크트리에서 읽는다.
    #[serde(default)]
    pub worktree: Option<String>,
    pub connection_id: String,
    pub key: DbSecretKey,
    /// 창이 사람에게 보여 준 대상(`db.connection.get` · `3101` 의 `target`). 지금 설정과 다르면 conflict.
    pub target: DbSecretTarget,
    #[specta(type = String)]
    #[schemars(with = "String")]
    pub value: Secret,
}

impl fmt::Debug for DbSecretSetParams {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DbSecretSetParams")
            .field("project_id", &self.project_id)
            .field("worktree", &self.worktree)
            .field("connection_id", &self.connection_id)
            .field("key", &self.key)
            .field("target", &self.target)
            .field("value", &self.value)
            .finish()
    }
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbSecretClearParams {
    pub project_id: String,
    pub connection_id: String,
    pub key: DbSecretKey,
}

rpc_method! {
    /// 비밀을 키체인에 넣는다 — 창이 보여 준 대상(드라이버 · 호스트 · 포트 · 사용자 · 터널 · `sslmode` 와 인증서 경로)과 함께.
    /// 그 대상이 지금 설정과 다르면 conflict. 연결 설정이 `password = { secret_ref = "keychain" }` 이어야 한다. 그 프로젝트 창의
    /// 연결 + 신뢰한 프로젝트만. 값은 돌려주지 않는다.
    pub DbSecretSet: "db.secret.set" {
        params: DbSecretSetParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }

    /// 비밀을 키체인에서 지운다(없어도 성공). 그 프로젝트 창의 연결만.
    pub DbSecretClear: "db.secret.clear" {
        params: DbSecretClearParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }
}

pub(crate) fn register(router: &mut Router, connections: Arc<Connections>) {
    async fn blocking<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, RpcError> + Send + 'static,
    ) -> Result<T, RpcError> {
        tokio::task::spawn_blocking(f)
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?
    }
    let (set, clear) = (Arc::clone(&connections), connections);
    router
        .unary(DbSecretSet, move |ctx, params: DbSecretSetParams| {
            let (c, scope) = (Arc::clone(&set), ctx.scope().clone());
            async move {
                let asker = SecretAsker::window();
                blocking(move || with_asker(asker, || c.set_secret(&scope, &params))).await
            }
        })
        .unary(DbSecretClear, move |ctx, params: DbSecretClearParams| {
            let (c, scope) = (Arc::clone(&clear), ctx.scope().clone());
            async move {
                let asker = SecretAsker::window();
                blocking(move || with_asker(asker, || c.clear_secret(&scope, &params))).await
            }
        });
}

#[cfg(test)]
mod tests {
    use super::item_fits;

    /// Windows Credential Manager 의 한도(UTF-16 2560 바이트)를 넘는 항목은 저장 전에 거절한다. 다른 OS 는 값 상한 + 대상.
    #[test]
    fn a_keychain_item_fits_the_platform_limit() {
        assert!(item_fits(&"a".repeat(1280), true));
        assert!(!item_fits(&"a".repeat(1281), true));
        assert!(!item_fits(&"가".repeat(1281), true));
        assert!(item_fits(&"a".repeat(40_000), false));
        assert!(!item_fits(&"a".repeat(80_000), false));
    }
}
