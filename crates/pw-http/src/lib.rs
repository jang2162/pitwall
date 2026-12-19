//! `.http` 요청 파일의 코어 실행기(19-v1-plan V1-26 · 「판정 필요」 Q3 ①, 결정 D88).
//!
//! 언어 · 문법은 내장 확장 `extensions/lang-http` 의 것이고(V1-25), 그 확장의 실행기 기여(`[contributes.runners.http] builtin =
//! "http"`)가 이 크레이트를 고른다 — 실행 코드는 확장에 없다(L1 은 선언형이다, 07 「확장 단위와 계층」). 외부 확장은 실행기를 걸 수 없다(레지스트리가
//! 내장 확장의 것만 등록한다).
//!
//! - [`parse`] — `###` 블록 · 파일 변수 · 요청 줄 · 머리 · 본문(JetBrains HTTP Client · VS Code REST Client 의 공통부).
//! - [`env`] — 환경 파일(공유 `http-client.env.json` · 개인 `http-client.private.env.json`).
//! - [`vars`] — `{{name}}` 풀기와 비밀 가리기.
//! - [`send`] — 보내기(리다이렉트 · TLS 검증 · 응답 크기 상한 · 시한).
//! - [`methods`] — `http.send` · `http.environments` · `http.runners` RPC. MCP 툴은 없다(V1 — 에이전트는 `curl` 이 있다).
//!
//! **보내기는 사람이 누를 때만이다**: 파일을 열거나 저장하는 것으로는 아무것도 보내지 않고, 에이전트(MCP 세션) · 다른 프로젝트 창은
//! `http.send` 를 부르지 못한다. 실행 구성 · 프로젝트 설정에도 `.http` 를 보내는 종류가 없다.

pub mod env;
pub mod methods;
pub mod parse;
pub mod send;
pub mod vars;

#[cfg(test)]
mod tests;
