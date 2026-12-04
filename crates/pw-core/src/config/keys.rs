//! 설정 키 표(`docs/design/19-v1-plan.md` V1-20 — 04 F11-6 · 06 D59): 설정 키마다 키 · 타입 · 기본값 · 허용 범위(전역 · 프로젝트) ·
//! 레이어(공유 · 개인) · 설명(ko · en) · 비밀 · 「에이전트가 쓸 수 있나」 를 한 자리에 둔다. 설정 창(V1-21)이 그리는 일반 편집기와
//! 키 하나 쓰기(`config.set` — [`super::set`]), 에이전트의 `settings_set`(V1-22)이 이 표로 판정한다.
//!
//! - **기능 크레이트가 자기 키를 등록한다**([`setting_keys!`] — `inventory`). 코어는 기능을 모른다. 표는 링크된 크레이트의 키만
//!   본다 — 데스크톱 · 헤드리스 Host 바이너리가 모든 기능 크레이트를 링크한다.
//! - 키는 점으로 이은 마디다. `*` 마디는 아무 이름 하나(`lsp.*.enabled` 의 서버 id, `mcp.tools.*` 의 툴 이름 · glob)다. 이름이
//!   점 · 공백을 담으면 큰따옴표로 감싼다(`settings_get` 의 `key` 와 같은 꼴 — [`parse_key`]).
//! - 기본값은 그 기능이 키가 없을 때 쓰는 값이다. 기능의 상수와 같은지는 그 기능 크레이트의 시험이 대조한다(기능의 기본값을 바꾸면
//!   그 시험이 실패한다). 값이 없으면(`None`) 기능이 그때그때 정한다(설명이 무엇을 쓰는지 적는다 — `[git] path` 는 PATH 의 `git`).
//! - 타입 판정은 값의 모양(불 · 정수와 범위 · 글 · 고르기 · 목록 · 표)까지다. 그 너머(모르는 툴 · 그룹 이름, 구분자의 글자)는 기능의
//!   읽기가 경고하고 버린다 — 기능마다의 쓰기 RPC(`db.settings.set` · `mcp.settings.set`)는 그대로 자기 판정을 한다.
//! - **「에이전트가 쓸 수 있나」**(`agent_writable`)는 05-mcp.md 「프로젝트」 의 `settings_set` 규칙이다: MCP 정책(`[mcp]` 전부) ·
//!   실행 파일을 정하는 키(`[git] path` · `[open_with.tools]` · `[lsp.<id>]` 의 명령 · `[terminal] shell`) · 비밀은 거짓이다.

use std::collections::HashSet;

use pw_rpc::{JsNumber, JsonValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[doc(hidden)]
pub use pw_rpc::__private::inventory as __inventory;

/// 표의 한 줄. 기능 크레이트가 [`setting_keys!`] 로 등록한다.
///
/// 줄은 [`SettingKey::new`] 에서 시작해 기본값과 다른 칸만 고친다(const 빌더). 칸을 더할 때는 `new` 가 기본값을 주므로 이미
/// 등록된 줄을 고치지 않는다. `new` 의 기본: 기본값 없음 · 전역에만 · 레이어 무관 · 비밀 아님 · **에이전트가 쓰지 못함**(쓸 수
/// 있는 키가 [`Self::agent_writable`] 로 밝힌다) · 링크로 Relay 에 쓰지 못함 · 동기화함.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingKey {
    /// 점으로 이은 키(`db.grid_max_rows`, `lsp.*.enabled`). `*` 마디는 아무 이름 하나.
    pub key: &'static str,
    pub kind: KeyKind,
    pub default: KeyDefault,
    pub scope: KeyScope,
    pub layers: KeyLayers,
    /// 설명(한국어 · 영어). 설정 창이 UI 언어로 고른다.
    pub ko: &'static str,
    pub en: &'static str,
    /// 값이 비밀인가 — 내보내는 곳(감사 · 툴 결과)은 길이만 싣는다.
    pub secret: bool,
    /// 에이전트(`settings_set`)가 쓸 수 있는가(모듈 문서).
    pub agent_writable: bool,
    /// 링크로 붙은 다른 기기가 이 머신(Relay)의 이 키를 `config.set` 으로 써도 되는가. 지금은 어느 키도 아니다 — 원격 설정 화면이
    /// 생기면 키마다 연다(V1-20 리뷰 B1, 18-m7-plan M7-25 의 `editOnThatMachine` 과 같은 결).
    pub remote_writable: bool,
    /// 기기 사이 설정 동기화(19-v1-plan V1-28 · D89)에 싣는가. 비밀과 기기 고유 값(`settings.local.toml` 에 둘 것)은 싣지 않는다.
    pub sync: KeySync,
}

impl SettingKey {
    /// 줄의 시작 — 나머지 칸은 기본값(타입 문서).
    pub const fn new(key: &'static str, kind: KeyKind, ko: &'static str, en: &'static str) -> Self {
        Self {
            key,
            kind,
            default: KeyDefault::None,
            scope: KeyScope::Global,
            layers: KeyLayers::Any,
            ko,
            en,
            secret: false,
            agent_writable: false,
            remote_writable: false,
            sync: KeySync::Synced,
        }
    }

    /// 키가 없을 때 기능이 쓰는 값.
    pub const fn default_value(mut self, default: KeyDefault) -> Self {
        self.default = default;
        self
    }

    pub const fn scope(mut self, scope: KeyScope) -> Self {
        self.scope = scope;
        self
    }

    pub const fn layers(mut self, layers: KeyLayers) -> Self {
        self.layers = layers;
        self
    }

    /// 에이전트가 `settings_set` 으로 쓸 수 있다.
    pub const fn agent_writable(mut self) -> Self {
        self.agent_writable = true;
        self
    }

    /// 링크로 붙은 기기가 Relay 에서 이 키를 쓸 수 있다.
    pub const fn remote_writable(mut self) -> Self {
        self.remote_writable = true;
        self
    }

    /// 값이 비밀이다 — 에이전트가 쓰지 못하고 동기화하지 않는다.
    pub const fn secret(mut self) -> Self {
        self.secret = true;
        self.agent_writable = false;
        self.sync = KeySync::NotSynced;
        self
    }

    /// 기기마다 다른 값이다(`settings.local.toml` 에 둘 것) — 동기화하지 않는다.
    pub const fn machine_local(mut self) -> Self {
        self.sync = KeySync::NotSynced;
        self
    }

    /// 받은 값이 이 기기에서 무엇을 실행하거나 어디에 닿거나 무엇을 승인할지 정한다 — 동기화하되 받은 바뀜은 사람이 검토한 뒤에만
    /// 쓴다(19-v1-plan V1-28 S1 판정 A). 비밀 · 기기 고유 표지가 먼저면 그대로 둔다(동기화 안 함이 이긴다).
    pub const fn review_on_receive(mut self) -> Self {
        if matches!(self.sync, KeySync::Synced) {
            self.sync = KeySync::SyncedWithReview;
        }
        self
    }
}

/// 설정 동기화에 싣는가.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum KeySync {
    Synced,
    /// 동기화하되, 다른 기기에서 바뀌어 온 값은 사람이 검토하고 받기 전에는 쓰지 않는다 — 실행 파일 · 명령 · 인자 · 환경 변수 ·
    /// 네트워크 대상 · 승인 정책을 정하는 키.
    SyncedWithReview,
    /// 비밀 · 기기 고유 값.
    NotSynced,
}

pw_rpc::__private::inventory::collect!(SettingKey);

/// 기능 크레이트가 자기 설정 키를 표에 더한다. 값은 상수 식이어야 한다.
///
/// ```ignore
/// pw_core::setting_keys! {
///     SettingKey::new("db.grid_max_rows", KeyKind::Int { min: 1, max: 1_000_000 }, "…", "…")
///         .default_value(KeyDefault::Int(100_000))
///         .agent_writable(),
/// }
/// ```
#[macro_export]
macro_rules! setting_keys {
    ($($def:expr),* $(,)?) => {
        $( $crate::config::keys::__inventory::submit! { $def } )*
    };
}

/// 값의 타입.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyKind {
    Bool,
    /// 정수, 양 끝 포함.
    Int {
        min: i64,
        max: i64,
    },
    Text,
    /// 이 가운데 하나의 글.
    Choice(&'static [&'static str]),
    /// 글의 배열(명령의 argv 등).
    TextList,
    /// 이 가운데에서 고른 글의 배열(겹쳐도 된다).
    ChoiceList(&'static [&'static str]),
    /// 값이 글인 표(`env`).
    TextMap,
    /// 아무 표(언어 서버의 `settings`).
    Table,
}

/// 키가 없을 때 기능이 쓰는 값.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyDefault {
    /// 정해진 값이 없다 — 기능이 그때그때 정한다(설명이 적는다).
    None,
    Bool(bool),
    Int(i64),
    Text(&'static str),
    List(&'static [&'static str]),
}

impl KeyDefault {
    pub fn to_json(self) -> Option<Value> {
        match self {
            KeyDefault::None => None,
            KeyDefault::Bool(b) => Some(Value::Bool(b)),
            KeyDefault::Int(n) => Some(Value::from(n)),
            KeyDefault::Text(t) => Some(Value::from(t)),
            KeyDefault::List(items) => Some(Value::from(items.to_vec())),
        }
    }
}

/// 키가 놓일 수 있는 설정.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum KeyScope {
    /// 전역 `settings.toml` 에만(사람의 화면 취향 · 실행할 명령을 정하는 키 · 앱 하나에 하나인 것).
    Global,
    /// 프로젝트 설정에만.
    Project,
    /// 둘 다 — 프로젝트가 전역을 덮는다.
    Both,
}

/// 프로젝트 설정에서 키가 놓일 수 있는 레이어. 전역에만 있는 키는 [`KeyLayers::Any`] 다.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum KeyLayers {
    /// 커밋되는 공유(`.pitwall/project.toml`)와 개인 둘 다.
    Any,
    /// 개인(`project.local.toml` · 개인 전용 `$CONFIG/projects/<slug>/`)에만 — 공유 레이어의 값은 기능이 읽지 않는다.
    Personal,
}

/// 쓸 자리(`config.set` 의 `scope`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ConfigScope {
    /// 전역 `$CONFIG/settings.toml`.
    Global,
    /// 프로젝트의 커밋되는 `.pitwall/project.toml`(메인 체크아웃).
    Shared,
    /// 프로젝트의 개인 파일 — 저장소 프로젝트는 `.pitwall/project.local.toml`, 개인 전용 프로젝트는
    /// `$CONFIG/projects/<slug>/project.toml`.
    Personal,
}

/// 쓰기를 거절한 까닭(`config.set` 의 `INVALID_PARAMS` 의 `data.reason`). 창이 번역한다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum KeyRefusal {
    /// 키를 읽을 수 없다(빈 마디 · 닫히지 않은 따옴표).
    BadKey,
    /// 표에 없는 키.
    Unknown,
    /// 그 설정(전역 · 프로젝트)에 놓이지 않는 키.
    Scope { allowed: KeyScope },
    /// 공유 레이어에 놓이지 않는 키(개인에만).
    Layer,
    /// 값의 타입이 틀렸다.
    Type { expected: KeyKindInfo },
    /// 정수가 범위 밖.
    Range {
        #[specta(type = JsNumber)]
        min: i64,
        #[specta(type = JsNumber)]
        max: i64,
    },
    /// 고를 수 없는 글.
    Choice { choices: Vec<String> },
}

impl KeyRefusal {
    /// 로그 · 오류 글(영어).
    pub fn message(&self, key: &str) -> String {
        match self {
            KeyRefusal::BadKey => format!("`{key}` is not a valid settings key"),
            KeyRefusal::Unknown => format!("`{key}` is not a known settings key"),
            KeyRefusal::Scope { allowed } => {
                let place = match allowed {
                    KeyScope::Global => "the global settings",
                    KeyScope::Project => "project settings",
                    KeyScope::Both => "the global or project settings",
                };
                format!("`{key}` belongs in {place} only")
            }
            KeyRefusal::Layer => {
                format!("`{key}` is read only from personal project settings, not the shared file")
            }
            KeyRefusal::Type { expected } => format!("`{key}` must be {}", expected.describe()),
            KeyRefusal::Range { min, max } => format!("`{key}` must be {min} to {max}"),
            KeyRefusal::Choice { choices } => {
                format!("`{key}` must be one of {}", choices.join(", "))
            }
        }
    }
}

/// [`KeyKind`] 의 직렬화 꼴.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum KeyKindInfo {
    Bool,
    Int {
        #[specta(type = JsNumber)]
        min: i64,
        #[specta(type = JsNumber)]
        max: i64,
    },
    Text,
    Choice {
        choices: Vec<String>,
    },
    TextList,
    ChoiceList {
        choices: Vec<String>,
    },
    TextMap,
    Table,
}

impl KeyKindInfo {
    fn describe(&self) -> String {
        match self {
            KeyKindInfo::Bool => "true or false".to_owned(),
            KeyKindInfo::Int { min, max } => format!("an integer from {min} to {max}"),
            KeyKindInfo::Text => "a string".to_owned(),
            KeyKindInfo::Choice { choices } => format!("one of {}", choices.join(", ")),
            KeyKindInfo::TextList => "an array of strings".to_owned(),
            KeyKindInfo::ChoiceList { choices } => {
                format!("an array of {}", choices.join(", "))
            }
            KeyKindInfo::TextMap => "a table of strings".to_owned(),
            KeyKindInfo::Table => "a table".to_owned(),
        }
    }
}

impl From<KeyKind> for KeyKindInfo {
    fn from(kind: KeyKind) -> Self {
        let owned = |c: &[&str]| c.iter().map(|s| (*s).to_owned()).collect();
        match kind {
            KeyKind::Bool => KeyKindInfo::Bool,
            KeyKind::Int { min, max } => KeyKindInfo::Int { min, max },
            KeyKind::Text => KeyKindInfo::Text,
            KeyKind::Choice(c) => KeyKindInfo::Choice { choices: owned(c) },
            KeyKind::TextList => KeyKindInfo::TextList,
            KeyKind::ChoiceList(c) => KeyKindInfo::ChoiceList { choices: owned(c) },
            KeyKind::TextMap => KeyKindInfo::TextMap,
            KeyKind::Table => KeyKindInfo::Table,
        }
    }
}

/// 설명 두 벌.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
pub struct KeyDescription {
    pub ko: String,
    pub en: String,
}

/// `config.keys` 의 한 줄.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SettingKeyInfo {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: KeyKindInfo,
    /// 키가 없을 때 기능이 쓰는 값. 없으면 기능이 그때그때 정한다(설명).
    #[specta(type = Option<JsonValue>)]
    pub default: Option<Value>,
    pub scope: KeyScope,
    pub layers: KeyLayers,
    pub description: KeyDescription,
    pub secret: bool,
    pub agent_writable: bool,
    pub remote_writable: bool,
    pub sync: KeySync,
}

impl From<&SettingKey> for SettingKeyInfo {
    fn from(k: &SettingKey) -> Self {
        Self {
            key: k.key.to_owned(),
            kind: k.kind.into(),
            default: k.default.to_json(),
            scope: k.scope,
            layers: k.layers,
            description: KeyDescription {
                ko: k.ko.to_owned(),
                en: k.en.to_owned(),
            },
            secret: k.secret,
            agent_writable: k.agent_writable,
            remote_writable: k.remote_writable,
            sync: k.sync,
        }
    }
}

/// 등록된 키 전부, 키 이름순.
pub fn all() -> Vec<&'static SettingKey> {
    let mut keys: Vec<_> = pw_rpc::__private::inventory::iter::<SettingKey>().collect();
    keys.sort_by(|a, b| a.key.cmp(b.key));
    keys
}

/// 두 번 등록된 키(시험이 본다 — 비어야 한다).
pub fn duplicates() -> Vec<&'static str> {
    let mut seen = HashSet::new();
    all()
        .into_iter()
        .filter(|k| !seen.insert(k.key))
        .map(|k| k.key)
        .collect()
}

/// 이 키(마디들)에 맞는 줄. 정확한 마디가 `*` 보다 앞선다(`lsp.idle_shutdown_minutes` 와 `lsp.*` 꼴이 함께 있을 때).
///
/// `*` 는 **같은 부모 아래 고정 마디 이름을 집지 않는다**: `lsp.lightbulb` 이 줄로 있으면 `lsp.lightbulb.enabled` 는 `lsp.*.enabled`
/// 가 아니다(없는 키) — 그대로 받으면 스칼라 키 자리에 표를 만든다(V1-20 리뷰 F1).
pub fn find(path: &[&str]) -> Option<&'static SettingKey> {
    let rows: Vec<&'static SettingKey> =
        pw_rpc::__private::inventory::iter::<SettingKey>().collect();
    let mut best: Option<(&'static SettingKey, usize)> = None;
    for def in &rows {
        let pattern: Vec<&str> = def.key.split('.').collect();
        if pattern.len() != path.len() {
            continue;
        }
        let mut exact = 0;
        let fits = pattern.iter().zip(path).enumerate().all(|(i, (p, s))| {
            if *p == "*" {
                !s.is_empty() && !is_fixed_name(&rows, &path[..i], s)
            } else if p == s {
                exact += 1;
                true
            } else {
                false
            }
        });
        if fits && best.is_none_or(|(_, e)| exact > e) {
            best = Some((def, exact));
        }
    }
    best.map(|(def, _)| def)
}

/// `parent` 아래 마디 `name` 이 어느 줄의 고정 마디인가(그 줄의 길이와 상관없이).
fn is_fixed_name(rows: &[&'static SettingKey], parent: &[&str], name: &str) -> bool {
    rows.iter().any(|def| {
        let pattern: Vec<&str> = def.key.split('.').collect();
        // 다른 줄의 그 자리가 `*` 면 고정 이름이 아니다 — 글자 그대로 `"*"` 인 이름(`mcp.tools."*"` — 모든 툴의 glob)도 받는다.
        pattern.len() > parent.len()
            && pattern[parent.len()] != "*"
            && pattern[parent.len()] == name
            && pattern.iter().zip(parent).all(|(p, s)| *p == "*" || p == s)
    })
}

/// 점 키를 마디로 가른다(`mcp.tools."dev.x.*"` → `mcp` · `tools` · `dev.x.*`). 따옴표 마디는 JSON 글 꼴이다(`settings_get` 의
/// 결과 `key` 와 같은 꼴). 빈 마디 · 닫히지 않은 따옴표 · 따옴표 없이 쓴 허용되지 않는 글자는 `None`.
pub fn parse_key(key: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut rest = key.trim();
    loop {
        let segment;
        if let Some(after) = rest.strip_prefix('"') {
            let mut escaped = false;
            let end = after.char_indices().find_map(|(i, c)| {
                if escaped {
                    escaped = false;
                    None
                } else if c == '\\' {
                    escaped = true;
                    None
                } else if c == '"' {
                    Some(i)
                } else {
                    None
                }
            })?;
            segment = serde_json::from_str::<String>(&rest[..end + 2]).ok()?;
            rest = &after[end + 1..];
        } else {
            let end = rest.find('.').unwrap_or(rest.len());
            let bare = &rest[..end];
            if bare.is_empty()
                || !bare
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                return None;
            }
            segment = bare.to_owned();
            rest = &rest[end..];
        }
        if segment.is_empty() {
            return None;
        }
        out.push(segment);
        if rest.is_empty() {
            return Some(out);
        }
        rest = rest.strip_prefix('.')?;
    }
}

/// `def` 를 `scope` 에 `value` 로 써도 되는가. 되면 파일에 쓸 TOML 값.
pub fn check(
    def: &SettingKey,
    scope: ConfigScope,
    value: &Value,
) -> Result<toml_edit::Value, KeyRefusal> {
    check_place(def, scope)?;
    check_value(def.kind, value)
}

/// `def` 가 `scope` 에 놓일 수 있는가(지우기도 이것을 지난다).
pub fn check_place(def: &SettingKey, scope: ConfigScope) -> Result<(), KeyRefusal> {
    let fits = matches!(
        (scope, def.scope),
        (ConfigScope::Global, KeyScope::Global | KeyScope::Both)
            | (
                ConfigScope::Shared | ConfigScope::Personal,
                KeyScope::Project | KeyScope::Both
            )
    );
    if !fits {
        return Err(KeyRefusal::Scope { allowed: def.scope });
    }
    if scope == ConfigScope::Shared && def.layers == KeyLayers::Personal {
        return Err(KeyRefusal::Layer);
    }
    Ok(())
}

/// 값의 타입 판정만.
pub fn check_value(kind: KeyKind, value: &Value) -> Result<toml_edit::Value, KeyRefusal> {
    let wrong = || KeyRefusal::Type {
        expected: kind.into(),
    };
    let text_array = |value: &Value| -> Option<Vec<String>> {
        value
            .as_array()?
            .iter()
            .map(|v| v.as_str().map(str::to_owned))
            .collect()
    };
    match kind {
        KeyKind::Bool => value.as_bool().map(Into::into).ok_or_else(wrong),
        KeyKind::Int { min, max } => {
            let n = value.as_i64().ok_or_else(wrong)?;
            if (min..=max).contains(&n) {
                Ok(n.into())
            } else {
                Err(KeyRefusal::Range { min, max })
            }
        }
        KeyKind::Text => value.as_str().map(Into::into).ok_or_else(wrong),
        KeyKind::Choice(choices) => {
            let text = value.as_str().ok_or_else(wrong)?;
            if choices.contains(&text) {
                Ok(text.into())
            } else {
                Err(KeyRefusal::Choice {
                    choices: choices.iter().map(|s| (*s).to_owned()).collect(),
                })
            }
        }
        KeyKind::TextList => {
            let items = text_array(value).ok_or_else(wrong)?;
            Ok(toml_edit::Value::Array(items.into_iter().collect()))
        }
        KeyKind::ChoiceList(choices) => {
            let items = text_array(value).ok_or_else(wrong)?;
            if let Some(_bad) = items.iter().find(|i| !choices.contains(&i.as_str())) {
                return Err(KeyRefusal::Choice {
                    choices: choices.iter().map(|s| (*s).to_owned()).collect(),
                });
            }
            Ok(toml_edit::Value::Array(items.into_iter().collect()))
        }
        KeyKind::TextMap => {
            let map = value.as_object().ok_or_else(wrong)?;
            let mut table = toml_edit::InlineTable::new();
            for (k, v) in map {
                table.insert(k, v.as_str().ok_or_else(wrong)?.into());
            }
            Ok(toml_edit::Value::InlineTable(table))
        }
        KeyKind::Table => match value {
            Value::Object(_) => to_toml(value).ok_or_else(wrong),
            _ => Err(wrong()),
        },
    }
}

/// JSON → TOML 값. `null` 은 TOML 에 없어 `None`.
fn to_toml(value: &Value) -> Option<toml_edit::Value> {
    Some(match value {
        Value::Null => return None,
        Value::Bool(b) => (*b).into(),
        Value::Number(n) => match n.as_i64() {
            Some(i) => i.into(),
            None => n.as_f64()?.into(),
        },
        Value::String(s) => s.as_str().into(),
        Value::Array(items) => toml_edit::Value::Array(
            items
                .iter()
                .map(to_toml)
                .collect::<Option<toml_edit::Array>>()?,
        ),
        Value::Object(map) => {
            let mut table = toml_edit::InlineTable::new();
            for (k, v) in map {
                table.insert(k, to_toml(v)?);
            }
            toml_edit::Value::InlineTable(table)
        }
    })
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
