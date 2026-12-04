//! 위치 기반 코드 MCP 툴 `goto_definition` · `find_references`(`docs/design/19-v1-plan.md` V1-24, `docs/design/05-mcp.md`
//! 「코드 인텔리전스」 — 결정 D59). `read`, 그룹 `code`, 앱의 Host 만(헤드리스 Host 는 언어 서버를 붙이지 않는다).
//!
//! UI 의 `lsp.definition` · `lsp.references`(`crate::navigation`)는 **창이 연 문서**(`docId` · UTF-16 오프셋)로 묻는다. 툴은 파일
//! 경로와 줄 · 열(1 부터, 열은 UTF-16 코드 단위)로 묻는다 — 밑의 길은 [`LspManager::ask_file`] 이다(19 Q4 ①).
//!
//! - **관문**: `agent_grant`(MCP 세션의 연결 범위 · 레지스트리에 있는 프로젝트). 창 · Host 범위의 호출자는 `PERMISSION_DENIED`
//!   (`notAgentSession`), 없는 프로젝트는 그 관문의 invalid params 그대로다. `worktree` 가 그 프로젝트의 워크트리가 아니면 invalid
//!   params(`diagnostics` 와 같은 규칙 — 앞 `~` 는 이 Host 의 홈으로 펼친다).
//! - **서버를 띄우지 않는다**(결정 M5-D18): 그 프로젝트 창이 띄운 서버가 있을 때만 묻는다. 창에 열린 파일이면 그 웹뷰 버전(미저장
//!   편집 기준), 아니면 Host 가 디스크에서 읽어 서버에 잠시 열고(`didOpen`) 묻고 닫는다. 서버가 없으면 빈 결과와 까닭(`noServer`),
//!   미신뢰 프로젝트는 빈 결과와 까닭(`untrusted`)이다.
//! - **결과 위치**: 프로젝트 루트(워크트리면 그 안) 안이면 그 루트 기준 상대 경로(`/` 구분), 밖(표준 라이브러리 · 의존성)이면 절대
//!   경로나 URI 와 `external`. 줄 미리보기는 루트 안 파일만 단다 — 물은 파일은 물은 글(창의 버전일 수 있다)에서. 결과는 경로 ·
//!   줄 · 열 차례다(쪽이 호출마다 같은 차례로 이어지게).
//! - **응답 크기**: [`crate::tools::RESPONSE_BUDGET`] 안에서 끊는다. `find_references` 는 그 자리부터 `nextCursor` 로 잇고(호출마다
//!   서버에 다시 묻는다), `goto_definition` 은 `truncated` 다.
//! - **다른 머신**: 툴 입력은 `worktree` 를 받으므로 세션이 `checkout` 을 풀어 그 머신의 Host 로 보낸다(05 「체크아웃」) — 이
//!   모듈은 그 머신 Host 에서 그 머신의 창이 띄운 서버에 묻는다.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use lsp_types::Position;
use pw_core::registry::agent::agent_grant;
use pw_ext::LspFeature;
use pw_rpc::{Ctx, Router, RpcError, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::document::DocText;
use crate::grant::real_path;
use crate::manager::{FileAnswer, FileRequest, LspManager};
use crate::navigation::{LOCATIONS_LIMIT, PREVIEW_CHARS, READ_LIMIT, raw_locations};
use crate::tools::{RESPONSE_BUDGET, blocking, project_root, take};
use crate::uri::uri_path;

/// `find_references` 의 `limit` 상한.
pub const REFERENCES_LIMIT: u32 = 1000;
/// `find_references` 가 서버의 답에서 다루는 위치 수의 상한(쪽의 `limit` 과 별개 — 서버가 준 전체를 쪽마다 처리하는 비용을
/// 묶는다, 리뷰 권고 2). 넘으면 서버가 준 차례로 앞쪽만 다루고 `truncated`.
pub const REFERENCES_TOTAL_LIMIT: usize = 10_000;

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct GotoDefinitionToolParams {
    pub project_id: String,
    /// Top of the worktree (absolute path). Empty means the session's worktree, or else the project's main checkout.
    /// invalid params if it is not a worktree of the project.
    #[serde(default)]
    pub worktree: Option<String>,
    /// The file: an absolute path, or a path relative to the project root (inside the worktree, for a worktree)
    /// (`src/lib.rs`).
    pub path: String,
    /// Line, from 1.
    pub line: u32,
    /// Column, from 1, in UTF-16 code units.
    pub column: u32,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct FindReferencesToolParams {
    pub project_id: String,
    /// Top of the worktree (absolute path). Empty means the session's worktree, or else the project's main checkout.
    /// invalid params if it is not a worktree of the project.
    #[serde(default)]
    pub worktree: Option<String>,
    /// The file: an absolute path, or a path relative to the project root (inside the worktree, for a worktree)
    /// (`src/lib.rs`).
    pub path: String,
    /// Line, from 1.
    pub line: u32,
    /// Column, from 1, in UTF-16 code units.
    pub column: u32,
    /// Include the declaration itself (default true).
    #[serde(default)]
    pub include_declaration: Option<bool>,
    /// `nextCursor` from the previous page. Empty means from the start.
    #[serde(default)]
    pub cursor: Option<String>,
    /// References per page, 1 – 1000 (default 100).
    #[serde(default)]
    pub limit: Option<u32>,
}

/// One location. Lines and columns are from 1; columns are in UTF-16 code units.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct CodeLocation {
    /// Path relative to the project root (inside the worktree, for a worktree), `/`-separated. If `external`, an
    /// absolute path, or the server's URI when it is not a file.
    pub path: String,
    /// Outside the project (standard library, dependencies) or not a file.
    pub external: bool,
    pub line: u32,
    pub column: u32,
    pub end_line: u32,
    pub end_column: u32,
    /// The text of that line (first 240 characters). Only for files inside the project.
    pub preview: Option<String>,
    /// The line text is withheld: the file is ignored (`.gitignore` etc.) or looks like a secret (`.env`, keys,
    /// credentials). The location itself is still given.
    pub preview_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GotoDefinitionToolResult {
    /// Id of the language server that answered.
    pub server: Option<String>,
    /// Definitions, in path · line · column order. Empty if the server found none.
    pub locations: Vec<CodeLocation>,
    /// More definitions than fit in one response; only the first ones are included.
    pub truncated: bool,
    /// Why the language server could not be asked (`locations` is then empty).
    pub unavailable: Option<CodeToolUnavailable>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindReferencesToolResult {
    /// Id of the language server that answered.
    pub server: Option<String>,
    /// One page of references, in path · line · column order.
    pub locations: Vec<CodeLocation>,
    /// All references the server returned (every page), up to 10000.
    pub total: u32,
    /// The server returned more than 10000 references; only the first 10000 (in the server's order) are paged.
    pub truncated: bool,
    /// The `cursor` for the next page. `null` on the last page.
    pub next_cursor: Option<String>,
    /// Why the language server could not be asked (`locations` is then empty).
    pub unavailable: Option<CodeToolUnavailable>,
}

/// Why the language server could not be asked.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CodeToolUnavailable {
    pub reason: CodeToolUnavailableReason,
    /// One line saying what the person should do (in English).
    pub message: String,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum CodeToolUnavailableReason {
    /// The project is not trusted, so language servers do not start.
    Untrusted,
    /// No running language server handles this file (none is defined for its language, or no Pitwall window started
    /// one, or it is still starting). This tool never starts a server.
    NoServer,
}

rpc_method! {
    /// Where the symbol at a position is defined, from the language server: give a file (`path`, absolute or relative to
    /// the project root) and a `line` · `column` (from 1; columns count UTF-16 code units). Locations inside the project
    /// come back relative to the project root with a preview of the line; ones outside it (standard library,
    /// dependencies) are absolute and `external`. Uses the language servers a Pitwall window of this project has started
    /// (they start when a file of that language is opened there) and never starts one: with no running server the result
    /// is empty with `unavailable.reason = "noServer"`. The file need not be open in a window; if it is, its unsaved
    /// editor text is what the server sees. An untrusted project runs no language servers (`unavailable.reason =
    /// "untrusted"`).
    pub GotoDefinitionTool: "lsp.tool.gotoDefinition" {
        params: GotoDefinitionToolParams,
        result: GotoDefinitionToolResult,
        tier: Read,
        roles: [Owner],
        mcp: { group: "code", name: "goto_definition" },
    }
}

rpc_method! {
    /// Where the symbol at a position is used, from the language server, one page at a time: give a file (`path`, absolute
    /// or relative to the project root) and a `line` · `column` (from 1; columns count UTF-16 code units).
    /// `includeDeclaration` (default true) also lists the declaration. Results are in path · line · column order;
    /// locations inside the project come back relative to the project root with a preview of the line, ones outside it are
    /// absolute and `external`. `total` counts every reference; follow `nextCursor` for the rest (each page asks the server
    /// again). Uses the language servers a Pitwall window of this project has started and never starts one: with no
    /// running server the result is empty with `unavailable.reason = "noServer"`. The file need not be open in a window;
    /// if it is, its unsaved editor text is what the server sees. An untrusted project runs no language servers
    /// (`unavailable.reason = "untrusted"`).
    pub FindReferencesTool: "lsp.tool.findReferences" {
        params: FindReferencesToolParams,
        result: FindReferencesToolResult,
        tier: Read,
        roles: [Owner],
        mcp: { group: "code", name: "find_references" },
    }
}

/// 툴 메서드의 핸들러를 붙인다(`crate::register` 가 부른다 — 앱의 Host 만 언어 서버를 붙인다).
pub fn register(router: &mut Router, manager: &LspManager) {
    let m = manager.clone();
    router.unary(GotoDefinitionTool, move |ctx, params| {
        let m = m.clone();
        async move { goto_definition(&m, &ctx, params).await }
    });
    let m = manager.clone();
    router.unary(FindReferencesTool, move |ctx, params| {
        let m = m.clone();
        async move { find_references(&m, &ctx, params).await }
    });
}

/// 툴 둘이 함께 받는 위치.
struct At {
    project_id: String,
    worktree: Option<String>,
    path: String,
    line: u32,
    column: u32,
}

/// 서버의 답을 결과 위치로 바꾼 것.
enum Located {
    Unavailable(CodeToolUnavailable),
    Found {
        server: String,
        /// 경로 · 줄 · 열 차례, 미리보기는 아직 없다.
        locations: Vec<Pending>,
        /// 물은 파일의 실제 경로와 물은 글(그 파일의 미리보기는 이 글에서).
        asked: (PathBuf, Arc<DocText>),
        /// 프로젝트 루트(워크트리면 그 안)의 실제 경로 — 미리보기를 숨길지 판정한다.
        root: PathBuf,
        /// 서버의 답이 `cap` 을 넘어 앞쪽만 다뤘다.
        capped: bool,
    },
}

/// 미리보기를 달기 전의 위치.
struct Pending {
    /// 루트 안 파일이면 그 실제 경로(미리보기를 읽는다).
    real: Option<PathBuf>,
    /// 루트 안 파일이면 링크를 따르기 전의 경로(서버의 URI · 물은 `path` 그대로) — 숨김은 이 이름과 링크 대상을 둘 다 본다
    /// (`pw_fs::agent` 머리 주석 「링크」, V1-34 리뷰 F1).
    named: Option<PathBuf>,
    location: CodeLocation,
}

fn untrusted() -> CodeToolUnavailable {
    CodeToolUnavailable {
        reason: CodeToolUnavailableReason::Untrusted,
        message: "the project is not trusted, so its language servers do not run; trust it in Pitwall to use this tool"
            .to_owned(),
    }
}

fn no_server(language: Option<&str>) -> CodeToolUnavailable {
    let message = match language {
        Some(language) => format!(
            "no language server for {language} is running for this project; one starts when a {language} file is opened in a Pitwall window of this project (this tool never starts one)"
        ),
        None => "Pitwall does not know a language server for this file's language".to_owned(),
    };
    CodeToolUnavailable {
        reason: CodeToolUnavailableReason::NoServer,
        message,
    }
}

/// 위치 하나로 서버에 묻고, 답을 결과 위치로 바꾼다(머리 주석).
async fn locate(
    manager: &LspManager,
    ctx: &Ctx,
    at: At,
    feature: LspFeature,
    method: &str,
    extra: Option<Value>,
    cap: usize,
) -> Result<Located, RpcError> {
    if at.line == 0 || at.column == 0 {
        return Err(RpcError::invalid_params("`line` and `column` start at 1"));
    }
    let projects = manager.projects()?;
    let scope = ctx.scope().clone();
    let checked = {
        let (project_id, worktree, path) =
            (at.project_id.clone(), at.worktree.clone(), at.path.clone());
        blocking(move || {
            let grant = agent_grant(&scope, &projects, &project_id)?;
            let root = project_root(&grant, worktree.as_deref())?;
            if !projects.is_trusted(&project_id) {
                return Ok(None);
            }
            let root = real_path(&root).ok_or_else(|| {
                RpcError::invalid_params(format!(
                    "cannot resolve the project root {}",
                    root.display()
                ))
            })?;
            let (file, text) = read_file(&root, &path)?;
            let named = joined(&root, &path);
            Ok(Some((root, file, named, text)))
        })
        .await?
    };
    let Some((root, file, asked_named, text)) = checked else {
        return Ok(Located::Unavailable(untrusted()));
    };
    let answer = manager
        .ask_file(
            ctx,
            FileRequest {
                project_id: &at.project_id,
                worktree: at.worktree.as_deref(),
                root: &root,
                path: &file,
                disk: Arc::new(text),
                feature,
                method,
                position: Position {
                    line: at.line - 1,
                    character: at.column - 1,
                },
                extra,
            },
        )
        .await?;
    let (result, server, text, uri) = match answer {
        FileAnswer::NoServer { language } => {
            return Ok(Located::Unavailable(no_server(language.as_deref())));
        }
        FileAnswer::Answered {
            result,
            server,
            text,
            uri,
        } => (result, server, text, uri),
    };
    // 경로 풀기(`real_path` — 위치마다 시스템 호출)와 정렬은 막히는 쪽에서(리뷰 권고 2).
    let (locations, capped, root, file) = blocking(move || {
        let mut raw = raw_locations(&result);
        let capped = raw.len() > cap;
        raw.truncate(cap);
        let mut locations: Vec<Pending> = raw
            .into_iter()
            .map(|(target, start, end)| {
                let (real, path) = place(&root, &target);
                let (real, named) = if target == uri {
                    (Some(file.clone()), Some(asked_named.clone()))
                } else {
                    let named = real.as_ref().and_then(|_| uri_path(&target));
                    (real, named)
                };
                Pending {
                    location: CodeLocation {
                        external: path.is_none(),
                        path: path.unwrap_or_else(|| display(&target)),
                        // 서버는 0 부터 — 툴은 1 부터.
                        line: start.line + 1,
                        column: start.character + 1,
                        end_line: end.line + 1,
                        end_column: end.character + 1,
                        preview: None,
                        preview_hidden: false,
                    },
                    real,
                    named,
                }
            })
            .collect();
        locations.sort_by(|a, b| {
            let key = |p: &Pending| {
                (
                    p.location.external,
                    p.location.path.clone(),
                    p.location.line,
                    p.location.column,
                )
            };
            key(a).cmp(&key(b))
        });
        locations.dedup_by(|a, b| a.location == b.location);
        Ok((locations, capped, root, file))
    })
    .await?;
    Ok(Located::Found {
        server,
        locations,
        asked: (file, text),
        root,
        capped,
    })
}

/// 툴의 `path` → 루트 안 파일의 실제 경로와 디스크의 글. 없는 파일 · 루트 밖 · 일반 파일이 아님 · 편집 등급 밖은 invalid params.
fn read_file(root: &Path, path: &str) -> Result<(PathBuf, DocText), RpcError> {
    let real = real_path(&joined(root, path))
        .ok_or_else(|| RpcError::invalid_params(format!("no such file `{path}`")))?;
    if !real.starts_with(root) {
        return Err(RpcError::invalid_params(format!(
            "`{path}` is outside the project root {}",
            root.display()
        )));
    }
    let file = pw_fs::scope::Roots::file(real.clone())
        .open_inside(&real)
        .map_err(|e| RpcError::invalid_params(format!("`{path}` cannot be read: {e}")))?;
    let mut bytes = Vec::new();
    file.take(READ_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| RpcError::invalid_params(format!("`{path}` cannot be read: {e}")))?;
    let text = DocText::new(
        String::from_utf8(bytes)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()),
    );
    if text.over_limit().is_some() {
        return Err(RpcError::invalid_params(format!(
            "`{path}` is too large for language servers (over {READ_LIMIT} bytes or a line over 10000 characters)"
        )));
    }
    Ok((real, text))
}

/// 툴의 `path`(상대면 루트 기준)를 링크를 따르지 않고 붙인 경로.
fn joined(root: &Path, path: &str) -> PathBuf {
    let given = Path::new(path);
    if given.is_absolute() {
        given.to_path_buf()
    } else {
        root.join(given)
    }
}

/// 서버가 준 URI → (루트 안 파일의 실제 경로, 루트 기준 상대 경로). 루트 밖 · 파일이 아니면 둘 다 없다.
fn place(root: &Path, uri: &str) -> (Option<PathBuf>, Option<String>) {
    let Some(real) = uri
        .starts_with("file:")
        .then(|| uri_path(uri))
        .flatten()
        .and_then(|p| real_path(&p))
    else {
        return (None, None);
    };
    let Ok(rel) = real.strip_prefix(root) else {
        return (None, None);
    };
    let rel = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    (Some(real), Some(rel))
}

/// 루트 밖 위치의 경로: 파일이면 절대 경로, 아니면 URI 그대로.
fn display(uri: &str) -> String {
    uri.starts_with("file:")
        .then(|| uri_path(uri))
        .flatten()
        .map_or_else(|| uri.to_owned(), |p| p.display().to_string())
}

/// 위치들에 줄 미리보기를 단다 — 물은 파일은 물은 글에서, 루트 안 다른 파일은 디스크에서. 에이전트에게 내용을 내보내면 안 되는
/// 파일(무시됨 · 비밀 파일 이름 — `pw_fs::agent::hidden`, 리뷰 F1)은 줄을 싣지 않고 `previewHidden` 만 단다. 원격 체크아웃에서도
/// 이 함수는 그 머신의 Host 에서 돈다 — 그 머신의 파일 · ignore 규칙으로 판정한다.
async fn with_previews(
    pending: Vec<Pending>,
    (asked, text): &(PathBuf, Arc<DocText>),
    root: &Path,
) -> Vec<CodeLocation> {
    let spots: Vec<(PathBuf, PathBuf, usize)> = pending
        .iter()
        .filter_map(|p| {
            let (real, named) = (p.real.as_ref()?, p.named.as_ref()?);
            Some((real.clone(), named.clone(), p.location.line as usize - 1))
        })
        .collect();
    let (asked_path, root) = (asked.clone(), root.to_path_buf());
    let (hidden, previews) = tokio::task::spawn_blocking(move || {
        let files = pw_fs::agent::AgentFiles::new(&root);
        // 이름(링크를 따르기 전)마다 판정한다 — 같은 실제 파일도 링크 이름에 따라 가려질 수 있다.
        let names: BTreeSet<&PathBuf> = spots.iter().map(|(_, named, _)| named).collect();
        let hidden: HashSet<PathBuf> = names
            .into_iter()
            .filter(|named| files.hidden(named).is_some())
            .cloned()
            .collect();
        // 물은 파일은 창의 글일 수 있어 디스크에서 읽지 않는다(아래에서 물은 글로).
        let mut wanted: BTreeMap<PathBuf, Vec<usize>> = BTreeMap::new();
        for (real, named, line) in spots {
            if !hidden.contains(&named) && real != asked_path {
                wanted.entry(real).or_default().push(line);
            }
        }
        (hidden, read_previews(wanted))
    })
    .await
    .unwrap_or_default();
    let asked_lines = split_lines(text.as_str());
    pending
        .into_iter()
        .map(
            |Pending {
                 real,
                 named,
                 mut location,
             }| {
                let line = location.line as usize - 1;
                match (&real, &named) {
                    (Some(_), Some(named)) if hidden.contains(named) => {
                        location.preview_hidden = true
                    }
                    (Some(real), Some(_)) if real == asked => {
                        location.preview = asked_lines.get(line).map(|l| preview(l))
                    }
                    (Some(real), Some(_)) => {
                        location.preview = previews.get(&(real.clone(), line)).cloned()
                    }
                    // 이름을 풀지 못한 루트 안 위치는 판정할 수 없다 — 가린다.
                    (Some(_), None) => location.preview_hidden = true,
                    (None, _) => {}
                }
                location
            },
        )
        .collect()
}

/// 글을 줄로 가른다(줄 끝은 LSP 의 `\r\n` · `\r` · `\n`). 한 번 훑는다 — 사용처가 한 파일에 수천 개여도 줄마다 처음부터 다시
/// 훑지 않게.
fn split_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let (mut start, mut at) = (0, 0);
    while at < bytes.len() {
        match bytes[at] {
            b'\n' => {
                lines.push(&text[start..at]);
                at += 1;
                start = at;
            }
            b'\r' => {
                lines.push(&text[start..at]);
                at += if bytes.get(at + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
                start = at;
            }
            _ => at += 1,
        }
    }
    lines.push(&text[start..]);
    lines
}

fn preview(line: &str) -> String {
    line.chars().take(PREVIEW_CHARS).collect()
}

/// 미리보기 줄들((실제 경로, 0 부터 센 줄) → 글). 편집 등급 안의 일반 파일만 읽는다(`pw_fs` 의 `open_inside` — FIFO · 장치 거절).
fn read_previews(wanted: BTreeMap<PathBuf, Vec<usize>>) -> HashMap<(PathBuf, usize), String> {
    let mut out = HashMap::new();
    for (path, lines) in wanted {
        let Ok(file) = pw_fs::scope::Roots::file(path.clone()).open_inside(&path) else {
            continue;
        };
        let mut bytes = Vec::new();
        if file.take(READ_LIMIT + 1).read_to_end(&mut bytes).is_err()
            || bytes.len() as u64 > READ_LIMIT
        {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let all = split_lines(&text);
        for line in lines {
            if let Some(l) = all.get(line) {
                out.insert((path.clone(), line), preview(l));
            }
        }
    }
    out
}

async fn goto_definition(
    manager: &LspManager,
    ctx: &Ctx,
    params: GotoDefinitionToolParams,
) -> Result<GotoDefinitionToolResult, RpcError> {
    let at = At {
        project_id: params.project_id,
        worktree: params.worktree,
        path: params.path,
        line: params.line,
        column: params.column,
    };
    let located = locate(
        manager,
        ctx,
        at,
        LspFeature::Definition,
        "textDocument/definition",
        None,
        LOCATIONS_LIMIT,
    )
    .await?;
    let (server, pending, asked, root, capped) = match located {
        Located::Unavailable(why) => {
            return Ok(GotoDefinitionToolResult {
                server: None,
                locations: Vec::new(),
                truncated: false,
                unavailable: Some(why),
            });
        }
        Located::Found {
            server,
            locations,
            asked,
            root,
            capped,
        } => (server, locations, asked, root, capped),
    };
    // 정의가 `LOCATIONS_LIMIT` 을 넘으면 서버가 준 차례로 앞쪽만(UI 의 `lsp.definition` 과 같은 상한).
    let mut truncated = capped;
    let all = with_previews(pending, &asked, &root).await;
    let mut budget = RESPONSE_BUDGET;
    let mut locations = Vec::with_capacity(all.len());
    for location in all {
        if !take(&mut budget, &location) && !locations.is_empty() {
            truncated = true;
            break;
        }
        locations.push(location);
    }
    Ok(GotoDefinitionToolResult {
        server: Some(server),
        locations,
        truncated,
        unavailable: None,
    })
}

/// 쪽 커서(불투명 글 — 안에 다음 쪽의 시작 자리가 든다).
fn cursor_of(offset: usize) -> String {
    format!("ref:{offset}")
}

fn parse_cursor(cursor: &str) -> Result<usize, RpcError> {
    cursor
        .strip_prefix("ref:")
        .and_then(|n| n.parse().ok())
        .ok_or_else(|| RpcError::invalid_params(format!("`{cursor}` is not a cursor of this tool")))
}

async fn find_references(
    manager: &LspManager,
    ctx: &Ctx,
    params: FindReferencesToolParams,
) -> Result<FindReferencesToolResult, RpcError> {
    let limit = params.limit.unwrap_or(pw_rpc::DEFAULT_LIST_LIMIT);
    if !(1..=REFERENCES_LIMIT).contains(&limit) {
        return Err(RpcError::invalid_params(format!(
            "`limit` must be 1 to {REFERENCES_LIMIT}"
        )));
    }
    let from = params
        .cursor
        .as_deref()
        .map(parse_cursor)
        .transpose()?
        .unwrap_or(0);
    let include = params.include_declaration.unwrap_or(true);
    let at = At {
        project_id: params.project_id,
        worktree: params.worktree,
        path: params.path,
        line: params.line,
        column: params.column,
    };
    let located = locate(
        manager,
        ctx,
        at,
        LspFeature::References,
        "textDocument/references",
        Some(json!({ "context": { "includeDeclaration": include } })),
        REFERENCES_TOTAL_LIMIT,
    )
    .await?;
    let (server, pending, asked, root, capped) = match located {
        Located::Unavailable(why) => {
            return Ok(FindReferencesToolResult {
                server: None,
                locations: Vec::new(),
                total: 0,
                truncated: false,
                next_cursor: None,
                unavailable: Some(why),
            });
        }
        Located::Found {
            server,
            locations,
            asked,
            root,
            capped,
        } => (server, locations, asked, root, capped),
    };
    let total = pending.len();
    let page: Vec<Pending> = pending
        .into_iter()
        .skip(from)
        .take(limit as usize)
        .collect();
    let page = with_previews(page, &asked, &root).await;
    let mut budget = RESPONSE_BUDGET;
    let mut locations = Vec::with_capacity(page.len());
    for location in page {
        // 첫 위치는 예산과 상관없이 싣는다 — 쪽이 비면 다음 커서가 나아가지 못한다.
        if !take(&mut budget, &location) && !locations.is_empty() {
            break;
        }
        locations.push(location);
    }
    let next = from + locations.len();
    let next_cursor = (next < total).then(|| cursor_of(next));
    Ok(FindReferencesToolResult {
        server: Some(server),
        locations,
        total: u32::try_from(total).unwrap_or(u32::MAX),
        truncated: capped,
        next_cursor,
        unavailable: None,
    })
}
