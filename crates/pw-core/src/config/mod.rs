//! 설정 계층 — `docs/design/03-architecture.md` 「5. 데이터 저장」(파일 위치 · 범위 · 병합 · 스키마 버전).
//!
//! - [`paths`]: `$CONFIG`/`$DATA`/`$STATE`/`$CACHE` 해석(XDG, `PITWALL_*_DIR`, Windows).
//! - [`ConfigSource`]: 어디서 읽는가(저장소 `.pitwall/` · 개인 전용 `$CONFIG/projects/<slug>/` · 전역 `$CONFIG/`)와 읽기.
//! - [`merge`]: 레이어 병합 규칙.
//! - [`migrate`]: `schema` 버전 · 단계별 마이그레이션 · 원본 보관.
//! - [`gitdir`]: 연결 워크트리 → 메인 체크아웃(`.local.toml` 폴백).
//! - [`robust`]: Windows 의 rename 바꿔 끼우기 순간의 일시 오류 다시 시도(파일 쓰기 `pw-fs` 도 쓴다).
//! - [`ConfigStore`]: 현재 스냅숏 · 다시 읽기 · 파일 감시 · 이벤트.
//! - [`methods`]: 읽기 전용 RPC(`config.paths`, `config.get`).
//! - [`keys`]: 설정 키 표(키 · 타입 · 기본값 · 범위 · 레이어 · 설명 · 비밀 · 에이전트가 쓸 수 있나 — 기능 크레이트가 등록한다).
//! - [`set`]: 표로 판정하는 키 하나 쓰기와 표 읽기 RPC(`config.set`, `config.keys`).
//! - [`tool`]: 설정 조회 MCP 툴 메서드(`settings_get` — 디스크에 쓰지 않고 읽는다).
//! - [`tracked`]: 저장소 안의 개인 파일(`*.local.toml`)이 git 추적 파일인가 — 추적 파일은 사람의 레이어로 받지 않는다.
//! - [`write`]: 전역 `settings.toml` 의 한 키 쓰기(언어 설정 · 설정 창의 DB 페이지).
//! - [`mcp_policy`]: MCP 승인 정책(`[mcp] auto_approve` · `[mcp.policy]` — 사람의 설정에서만)의 읽기. MCP 세션과 DB 툴의 관문이 함께 쓴다.

pub mod gitdir;
pub mod keys;
pub mod mcp_policy;
pub mod merge;
pub mod methods;
pub mod migrate;
pub mod paths;
pub mod places;
pub mod robust;
pub mod set;
pub mod set_tool;
mod source;
mod store;
pub mod tool;
pub mod tracked;
pub mod values;
pub mod write;

pub use paths::{AppPaths, OsFamily, PathEnv, PathError};
pub use source::{
    ConfigError, ConfigFile, ConfigLayer, ConfigNotice, ConfigSnapshot, ConfigSource, LayerOrigin,
    LayerValue, LayeredSnapshot, PROJECT_BACKUP_DIR, PROJECT_DIR,
};
pub use store::{
    ConfigChanged, ConfigFault, ConfigStore, DEFAULT_DEBOUNCE, TOPIC_CHANGED, TOPIC_ERROR,
};
