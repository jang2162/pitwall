//! 앱에 링크한 내장 문법(결정 M1-D3 의 19개와 V1-25 의 HTTP). 내장 언어 확장의 `builtin_grammar` 가 여기의 이름을 가리킨다. 판본 · 출처는
//! `scripts/grammars.toml` 이고, 문법 크레이트는 `Cargo.toml`, 저장소에 넣은 C 소스는 `build.rs` 가 빌드한다.

use tree_sitter::Language;
use tree_sitter_language::LanguageFn;

#[cfg(feature = "highlight-grammars")]
unsafe extern "C" {
    fn tree_sitter_dockerfile() -> *const ();
    fn tree_sitter_http() -> *const ();
}

/// SAFETY: `build.rs` 가 tree-sitter CLI 가 만든 Dockerfile 파서(`grammars/dockerfile/parser.c`)를 링크한다.
#[cfg(feature = "highlight-grammars")]
const DOCKERFILE: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_dockerfile) };

/// SAFETY: `build.rs` 가 tree-sitter CLI 가 만든 HTTP 파서(`grammars/http/parser.c`)를 링크한다.
#[cfg(feature = "highlight-grammars")]
const HTTP: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_http) };

/// 강조에만 쓰는 문법 — 정의 쿼리(`tags.scm`)가 없어 심볼 색인이 쓰지 않는다. `highlight-grammars` 기능이 꺼진 빌드(Relay)에는 없다
/// (Cargo.toml 의 그 기능 주석).
pub const HIGHLIGHT_ONLY: [&str; 10] = [
    "bash",
    "css",
    "dockerfile",
    "html",
    "http",
    "json",
    "markdown",
    "sql",
    "toml",
    "yaml",
];

/// (이름, 문법). 이름은 tree-sitter 의 문법 이름이다.
const GRAMMARS: &[(&str, LanguageFn)] = &[
    #[cfg(feature = "highlight-grammars")]
    ("bash", tree_sitter_bash::LANGUAGE),
    ("c", tree_sitter_c::LANGUAGE),
    ("cpp", tree_sitter_cpp::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("css", tree_sitter_css::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("dockerfile", DOCKERFILE),
    ("go", tree_sitter_go::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("html", tree_sitter_html::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("http", HTTP),
    ("java", tree_sitter_java::LANGUAGE),
    ("javascript", tree_sitter_javascript::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("json", tree_sitter_json::LANGUAGE),
    ("kotlin", tree_sitter_kotlin::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    // 블록 문법만. 인라인 문법(`INLINE_LANGUAGE`)은 언어 주입이 생길 때 함께 쓴다(`scripts/grammars.toml` 의 markdown 행).
    ("markdown", tree_sitter_md::LANGUAGE),
    ("python", tree_sitter_python::LANGUAGE),
    ("rust", tree_sitter_rust::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("sql", tree_sitter_sequel::LANGUAGE),
    #[cfg(feature = "highlight-grammars")]
    ("toml", tree_sitter_toml_ng::LANGUAGE),
    ("tsx", tree_sitter_typescript::LANGUAGE_TSX),
    ("typescript", tree_sitter_typescript::LANGUAGE_TYPESCRIPT),
    #[cfg(feature = "highlight-grammars")]
    ("yaml", tree_sitter_yaml::LANGUAGE),
];

/// 이름의 내장 문법.
pub fn language(name: &str) -> Option<Language> {
    GRAMMARS
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, f)| Language::new(*f))
}

/// 이 빌드에 링크하지 않은(기능으로 뺀) 내장 문법인가. 이름이 내장 문법 목록에 아예 없으면 `false` 다.
pub fn left_out(name: &str) -> bool {
    !cfg!(feature = "highlight-grammars") && HIGHLIGHT_ONLY.contains(&name)
}

/// 내장 문법 이름들(시험용).
pub fn names() -> impl Iterator<Item = &'static str> {
    GRAMMARS.iter().map(|(n, _)| *n)
}
