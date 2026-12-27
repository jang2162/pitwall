//! 흐름 — 쿼리와 명령을 이어 돌린다(정본은 `docs/design/25-flow-plan.md`).
//!
//! - [`value`]: `${steps.a.rows}` 같은 값의 자리와 풀기.
//! - [`file`]: `.pitwall/flow/<id>.toml` 읽기. 모르는 `schema` · 모르는 칸이면 쓸 수 없는 흐름이다.
//! - [`query_file`]: 저장한 쿼리 `.pitwall/queries/<id>.sql`.
//! - [`check`]: 돌리기 전의 검사. 저장과 실행이 같은 검사를 지난다.
//! - [`edit`]: 편집기가 글을 고치기. 주석과 차례를 지킨다.
//! - [`run`]: 단계를 차례로 돌리기. [`resume`]: 멈춘 곳부터 잇기의 규칙.
//! - [`store`]: 파일 읽고 쓰기. [`host`]: DB 관문 · 실행 관리자에 잇기와 허락. [`methods`]: 창의 RPC. [`tool`]: 에이전트의 툴.

pub mod check;
pub mod edit;
pub mod file;
pub mod host;
pub mod methods;
pub mod query_file;
pub mod resume;
pub mod run;
pub mod store;
pub mod tool;
pub mod value;
