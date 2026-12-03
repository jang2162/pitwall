//! V1-25 `.http` 언어: 파일 판별(`pw-lang`) → 내장 확장 `extensions/lang-http` → 문법(`http`)이 이어지고, 강조 쿼리가 요청 줄 ·
//! 머리 · 본문을 서로 다른 토큰으로 가른다. `.rest` 는 Linguist 에서 reStructuredText 라 설정 매핑으로만 HTTP 가 된다
//! (`extensions/lang-http/extension.toml` 머리 주석).

use std::sync::Arc;

use pw_ext::Registry;
use pw_lang::{Attrs, Contributed, Input, Mapping};
use pw_syntax::methods::{SyntaxHighlightsParams, SyntaxOpenParams, TextRange};
use pw_syntax::{Syntax, SyntaxToken};
use semver::Version;
use serde_json::json;

const REQUEST: &str = "### 목록\n\
GET https://example.com/api/users HTTP/1.1\n\
Content-Type: application/json\n\
\n\
{\"page\": 2}\n";

fn registry() -> Arc<Registry> {
    Arc::new(Registry::from_roots(
        &Version::new(0, 0, 0),
        pw_ext::builtin::roots(),
    ))
}

/// 판별 결과(Linguist 이름).
fn detect(path: &str, mapping: &Mapping, contributed: &Contributed) -> Option<String> {
    pw_lang::detect(
        Input {
            repo_path: path,
            project_path: path,
            head: Some(REQUEST),
        },
        &Attrs::default(),
        mapping,
        contributed,
    )
    .language
}

/// 그 파일을 판별해 내장 확장의 언어 기여로 열고, 고른 문법과 (원문, 토큰) 구간을 돌려준다.
fn open(path: &str, mapping: &Mapping) -> (String, Option<String>, Vec<(String, SyntaxToken)>) {
    let registry = registry();
    let contributed = Contributed::from_registry(&registry);
    let linguist = detect(path, mapping, &contributed).expect("detected");
    let language = registry
        .language_for_linguist(&linguist)
        .unwrap_or_else(|| panic!("no built-in extension contributes `{linguist}`"));
    let syntax = Syntax::new(registry.clone());
    let grammar = syntax
        .open(SyntaxOpenParams {
            doc_id: path.to_owned(),
            language: linguist.clone(),
            text: REQUEST.to_owned(),
        })
        .unwrap()
        .grammar;
    let units: Vec<u16> = REQUEST.encode_utf16().collect();
    let spans = syntax
        .highlights(&SyntaxHighlightsParams {
            doc_id: path.to_owned(),
            range: TextRange {
                from: 0,
                to: u32::try_from(units.len()).unwrap(),
            },
        })
        .unwrap()
        .spans
        .iter()
        .map(|s| {
            (
                String::from_utf16(&units[s.from as usize..s.to as usize]).unwrap(),
                s.token,
            )
        })
        .collect();
    (language.id, grammar, spans)
}

/// 원문이 `text` 인 구간의 토큰. 본문 · 주석 구간은 끝 줄바꿈까지 들므로 끝 공백은 빼고 견준다.
fn token_of<'a>(spans: &'a [(String, SyntaxToken)], text: &str) -> Option<&'a SyntaxToken> {
    spans
        .iter()
        .find(|(t, _)| t.trim_end() == text)
        .map(|(_, token)| token)
}

#[test]
fn an_http_file_opens_as_http_and_splits_request_line_headers_and_body() {
    let (id, grammar, spans) = open("api/users.http", &Mapping::default());
    assert_eq!(id, "http");
    assert_eq!(grammar.as_deref(), Some("http"));

    // 요청 줄 · 머리 · 본문이 각각 다른 토큰이다.
    let method = token_of(&spans, "GET");
    let url = token_of(&spans, "https://example.com/api/users");
    let header_name = token_of(&spans, "Content-Type");
    let header_value = token_of(&spans, "application/json");
    let body = token_of(&spans, "{\"page\": 2}");
    assert_eq!(method, Some(&SyntaxToken::FunctionMethod), "{spans:?}");
    assert_eq!(url, Some(&SyntaxToken::StringSpecial), "{spans:?}");
    assert_eq!(header_name, Some(&SyntaxToken::Constant), "{spans:?}");
    assert_eq!(header_value, Some(&SyntaxToken::String), "{spans:?}");
    assert_eq!(body, Some(&SyntaxToken::MarkupRaw), "{spans:?}");
}

#[test]
fn a_rest_file_stays_restructuredtext_until_the_settings_map_it_to_http() {
    let registry = registry();
    let contributed = Contributed::from_registry(&registry);
    // 확장은 `.rest` 를 기여하지 않는다 — Linguist 의 판정(reStructuredText, GitHub 와 같다)이 그대로다.
    assert_eq!(
        detect("api.rest", &Mapping::default(), &contributed).as_deref(),
        Some("reStructuredText")
    );

    let mut warnings = Vec::new();
    let mapping = Mapping::from_settings(
        None,
        Some(&json!({ "*.rest": "HTTP" })),
        &contributed,
        &mut warnings,
    );
    assert_eq!(warnings, Vec::<String>::new());
    let (id, grammar, spans) = open("api.rest", &mapping);
    assert_eq!(id, "http");
    assert_eq!(grammar.as_deref(), Some("http"));
    assert_eq!(token_of(&spans, "GET"), Some(&SyntaxToken::FunctionMethod));
}
