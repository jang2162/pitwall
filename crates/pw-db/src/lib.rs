//! DB 코어(`docs/design/02-tech-stack.md` 「DB 계층: DBX 구조 참고」, 14-m3-plan.md).
//!
//! 드라이버는 `pw_db_driver` 의 trait 로만 부른다 — 이 크레이트는 드라이버 크레이트(`pw-db-driver-*`)에 의존하지 않는다
//! (결정 M3-D3, `tests/driver_free.rs`). 드라이버는 데스크톱 크레이트가 [`DriverRegistry`] 에 넣는다.
//!
//! - [`registry`]: 드라이버 등록부(M3-01)와 그 목록 RPC `db.driver.list`(M3-14 · M3-13 이 지원 플래그를 읽는다).
//! - [`config`] · [`secret`] · [`trust`]: 연결 설정 파일 · 비밀 · 신뢰 게이트(M3-02).
//! - [`desktop_secret`]: 원격 Relay 의 비밀 저장소 — 링크로 붙은 Desktop 의 키체인에 묻는다(18-m7-plan M7-12).
//! - [`connection`] · [`session`] · [`gate`] · [`execute`]: 연결 관리자 · 세션 · 실행 관문 · 실행 파이프라인(M3-05).
//! - [`tunnel`]: SSH 터널을 연결 관리자에 붙이는 자리(M3-11 — 터널 자체는 `pw_db_driver::tunnel`).
//! - [`schema`]: 스키마 탐색 RPC · 캐시(M3-10).
//! - [`edit`]: 그리드 편집 적용 RPC(M3-12).
//! - [`kv`]: Redis RPC(M3-22).
//! - [`kv_tool`]: Redis 의 MCP 툴 메서드(`db_kv_scan` · `db_kv_get` — 16-m5-plan.md M5-19). 관문은 [`gate::db_grant_for_agent`].
//! - [`mark_memory`]: 표지 기억(앱 실행을 넘어 영속 — M5-17b)을 사람이 그 프로젝트 창에서 보고 푸는 RPC.
//! - [`ssh_hosts`]: 연결 편집 다이얼로그의 `~/.ssh/config` 호스트 이름 목록(M3-14).
//! - [`settings`]: 전역 설정의 `[db]` 읽기와 설정 창 「DB」 페이지 RPC(M3-20).
//! - [`tools`]: MCP 툴 메서드(`db_connection_list` · `db_schema` — 16-m5-plan.md M5-06, `db_query` — M5-07). 관문은
//!   [`gate::db_grant_for_agent`].
//! - [`script`]: 에이전트의 SQL 실행 파이프라인(`sql` · `file` 입력, 여러 문장, 감사 상세 — M5-07, `db_execute` M5-18 이 함께 쓴다).
//! - [`execute_tool`]: DB 쓰기 툴 메서드(`db_execute` — 16-m5-plan.md M5-18). 관문은 [`gate::db_grant_for_agent`], 파이프라인은
//!   [`script`].
//! - [`tool_plan`]: 에이전트 DB 툴의 승인 계획(`db_execute` · 프로덕션 `ask` 의 조회 — M5-18).
//! - [`run_sql`]: 실행 구성의 `sql` 종류(17-m6-plan M6-09 — 프로세스 없이 [`script`] 의 파일 여럿 · 트랜잭션 방식으로, 실행
//!   관리자 `pw_run::runs` 의 실행 하나로 돈다)와 창의 `run.sql.start`.
//! - [`connection_tool`]: DB 연결 쓰기 툴 메서드(`db_connection_upsert` · `db_connection_test` — 16-m5-plan.md M5-17). 관문은
//!   [`gate::db_grant_to_open`](「이 연결 열기」 승인).
//!
//! 모듈 배치의 주인은 M3-01 이다. 이후 행은 자기 모듈을 채우고, 메서드 등록 줄을 하나씩 더한다(14 「공유 부품의 주인」).

pub mod agent_user;
mod bind;
pub mod config;
pub mod connection;
pub mod connection_tool;
pub mod desktop_secret;
pub mod edit;
pub mod execute;
pub mod execute_tool;
pub mod flow_step;
pub mod gate;
pub mod kv;
pub mod kv_tool;
pub mod mark_memory;
pub mod registry;
pub mod run_sql;
pub mod schema;
pub mod script;
pub mod secret;
pub mod session;
pub mod settings;
pub mod ssh_hosts;
pub mod tool_plan;
pub mod tools;
pub mod trust;
pub mod tunnel;

pub use registry::{DriverRegistry, RegisterError};
pub use session::{DbSessions, register};

// 이벤트 · 오류 `data` 의 타입 — 메서드가 참조하지 않으므로 생성기에 따로 등록한다.
pw_rpc::rpc_type!(
    session::DbSessionChanged,
    execute::DbQueryProgress,
    gate::DbConfirmRequired,
    schema::DbSchemaChanged,
    settings::DbSettingRefused,
    connection_tool::DbSecretRequested,
    run_sql::RunSqlConfirmRequired,
);
