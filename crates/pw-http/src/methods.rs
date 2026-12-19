//! `http.*` RPC(19-v1-plan V1-26). UI 전용이라 MCP 툴이 아니다(「판정 필요」 Q3 — V1 의 `.http` 에는 툴이 없다, 05-mcp.md).
//!
//! - `http.send` — 사람이 에디터의 ▶ 을 눌러 **그 블록 하나**를 보낸다. 그 프로젝트의 창만 부른다(`scope_may_write` — 다른
//!   프로젝트 창 · Host · 에이전트 범위는 `PERMISSION_DENIED`). 미신뢰 프로젝트는 보내지 않는다(`PERMISSION_DENIED`,
//!   `data.reason = "untrusted"` — 실행 구성과 같은 꼴). 문서의 언어에 실행기 기여(`[contributes.runners.*] builtin = "http"`)가 없으면
//!   보내지 않는다(`INVALID_PARAMS`, `data.reason = "noRunner"`). 글은 창이 보낸 에디터의 글(저장 전 편집 포함)이고 환경 파일은 이
//!   Host 의 디스크에서 읽는다 — 원격 체크아웃이면 그 머신의 Host 가 받아 그 머신에서 보낸다(창은 그 머신 연결로 부른다).
//! - `http.environments` — 그 파일이 쓰는 환경 파일과 환경 이름(값은 싣지 않는다).
//! - `http.runners` — `http` 실행기가 걸린 언어 id(에디터가 ▶ 을 그릴 문서를 고른다).
//!
//! 파일을 열거나 저장하는 것만으로는 아무것도 보내지 않는다 — 보내기는 `http.send` 하나이고 그것을 부르는 것은 사람의 누름뿐이다.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use pw_core::registry::path::{normalize, worktree_root};
use pw_core::registry::state::scope_may_write;
use pw_core::registry::{Registry, RegistryError};
use pw_rpc::{Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::env::EnvSet;
use crate::parse::parse;
use crate::send::{HttpResponse, Options, Prepared, SendFailure, TIMEOUT_RANGE, send};
use crate::vars::{Redactor, Scope};

/// 이 크레이트의 실행기 이름(`[contributes.runners.*] builtin`).
pub const RUNNER: &str = "http";

/// 이 모듈의 오류 코드(`-32768..=-32000` 밖 — `pw_rpc::code` 의 계약).
pub mod code_http {
    /// 보냈지만(또는 보내려 했지만) 응답을 받지 못했다 — 연결 · 시한 · 리다이렉트 등. `data.reason` 에 갈래.
    pub const REQUEST_FAILED: i32 = 7101;
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpSendParams {
    pub project_id: String,
    /// 창의 활성 워크트리 꼭대기(`ActiveWorktree.top`). 있으면 `path` 가 그 워크트리 안이어야 한다.
    #[serde(default)]
    pub worktree: Option<String>,
    /// `.http` 파일의 절대 경로(이 Host 의 경로). 환경 파일을 그 폴더에서 프로젝트 루트까지 찾는다.
    pub path: String,
    /// 문서의 언어 id(에디터가 판별한 것). 그 언어에 실행기 기여가 있어야 보낸다.
    pub language: String,
    /// 에디터의 글(저장 전 편집 포함).
    pub text: String,
    /// 보낼 블록 안의 줄(1부터) — 그 블록 하나만 보낸다.
    pub line: u32,
    /// 환경 이름. 없으면 `$shared` 만.
    #[serde(default)]
    pub environment: Option<String>,
    /// TLS 인증서 검증을 끈다(사람이 고른 것 — 응답의 `insecure` 로 화면이 경고한다).
    #[serde(default)]
    pub insecure: bool,
    /// 시한(초, 1 ~ 300). 없으면 30.
    #[serde(default)]
    pub timeout_secs: Option<u32>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpEnvironmentsParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub path: String,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpEnvironments {
    /// 두 파일에 적힌 환경 이름(`$shared` 빼고), 이름순.
    pub environments: Vec<String>,
    /// 쓰는 공유 환경 파일(`http-client.env.json`)의 절대 경로. 없으면 `null`.
    pub shared_file: Option<String>,
    /// 쓰는 개인 환경 파일(`http-client.private.env.json`)의 절대 경로. 없으면 `null` — 화면이 「git 에 올리지 않는다」 를 안내한다.
    pub private_file: Option<String>,
    /// 개인 파일의 값 가운데 짧아서(6글자 미만) 응답 · 오류에서 가려지지 않는 변수의 이름 — 화면이 경고한다. 보낸 URL 의 그 자리는
    /// 가린다.
    pub short_secrets: Vec<String>,
    /// 있지만 링크가 프로젝트(그 체크아웃) 밖을 가리켜 읽지 않은 환경 파일(프로젝트 루트 기준 상대 경로) — 화면이 알린다.
    pub skipped_links: Vec<String>,
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpRunners {
    /// `http` 실행기가 걸린 언어.
    pub languages: Vec<HttpRunnerLanguage>,
}

/// 실행기가 걸린 언어 하나.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpRunnerLanguage {
    /// 확장의 언어 id(`http.send` 의 `language`).
    pub id: String,
    /// 그 언어의 Linguist 이름(에디터의 문서 언어와 견준다).
    pub linguist: String,
}

/// `http.resolve` 의 답.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct HttpResolved {
    pub method: String,
    /// 변수를 푼 URL(스킴이 없으면 `http://` 를 붙인 꼴, 개인 환경의 값은 가렸다).
    pub url: String,
}

rpc_method! {
    /// `.http` 파일의 요청 블록 하나를 이 Host 에서 보낸다(사람이 ▶ 을 누를 때 — 그 프로젝트 창만, 신뢰한 프로젝트만).
    pub HttpSend: "http.send" {
        params: HttpSendParams,
        result: HttpResponse,
        tier: Exec,
        roles: [Owner],
    }

    /// `.http` 파일이 쓰는 환경 파일과 환경 이름(값은 싣지 않는다).
    pub HttpEnvironmentsMethod: "http.environments" {
        params: HttpEnvironmentsParams,
        result: HttpEnvironments,
        tier: Read,
        roles: [Owner],
    }

    /// 보낼 요청의 메서드와 변수를 푼 URL(개인 환경의 값은 가렸다) — 보내지 않는다. ▶ 을 누르기 전에 어디로 가는지 보인다
    /// (V1-26 리뷰 F1). `http.send` 와 같은 관문(그 창 · 신뢰 · 실행기)을 지난다.
    pub HttpResolve: "http.resolve" {
        params: HttpSendParams,
        result: HttpResolved,
        tier: Read,
        roles: [Owner],
    }

    /// `http` 실행기가 걸린 언어 id.
    pub HttpRunnersMethod: "http.runners" {
        params: (),
        result: HttpRunners,
        tier: Read,
    }
}

/// Host 를 만든 뒤 채우는 것.
pub struct HostParts {
    pub projects: Registry,
}

/// 한 Host 의 `.http` 보내기.
pub struct Http {
    extensions: Arc<pw_ext::Registry>,
    host: OnceLock<HostParts>,
    options: Options,
}

impl Http {
    pub fn new(extensions: Arc<pw_ext::Registry>) -> Self {
        Self::with_options(extensions, Options::default())
    }

    /// 시험이 프록시 · 상한을 바꾼다.
    pub fn with_options(extensions: Arc<pw_ext::Registry>, options: Options) -> Self {
        Http {
            extensions,
            host: OnceLock::new(),
            options,
        }
    }

    /// 두 번째부터는 무시한다.
    pub fn attach(&self, parts: HostParts) {
        let _ = self.host.set(parts);
    }

    fn projects(&self) -> Result<&Registry, RpcError> {
        self.host
            .get()
            .map(|h| &h.projects)
            .ok_or_else(|| RpcError::new(code::INTERNAL_ERROR, "the host is not ready"))
    }

    /// `http` 실행기가 걸린 언어.
    pub fn languages(&self) -> Vec<HttpRunnerLanguage> {
        self.extensions
            .runners()
            .filter(|(_, r)| r.builtin.name == RUNNER)
            .filter_map(|(_, r)| {
                let (_, language) = self
                    .extensions
                    .languages()
                    .find(|(_, l)| l.id == r.language.name)?;
                Some(HttpRunnerLanguage {
                    id: language.id.clone(),
                    linguist: language.linguist.clone(),
                })
            })
            .collect()
    }

    /// 프로젝트(신뢰 여부는 따로) · 파일이 그 루트 안인지. (파일, 루트).
    fn place(
        &self,
        project_id: &str,
        worktree: Option<&str>,
        path: &str,
    ) -> Result<(PathBuf, PathBuf), RpcError> {
        let projects = self.projects()?;
        let project = projects.get(project_id).map_err(registry_error)?;
        let main = project
            .roots
            .first()
            .ok_or_else(|| RpcError::invalid_params("the project has no root"))?;
        let main =
            normalize(Path::new(main)).map_err(|_| RpcError::invalid_params("bad project root"))?;
        let root = match worktree {
            Some(top) => worktree_root(&main, Path::new(top)).map_err(|_| {
                RpcError::invalid_params("`worktree` is not a worktree of this project")
            })?,
            None => main,
        };
        let file = normalize(Path::new(path))
            .map_err(|_| RpcError::invalid_params("`path` must be an absolute path"))?;
        if !file.starts_with(&root) {
            return Err(RpcError::invalid_params("`path` is not inside the project"));
        }
        Ok((file, root))
    }

    /// `http.environments` 본체(블로킹).
    pub fn environments(
        &self,
        params: &HttpEnvironmentsParams,
    ) -> Result<HttpEnvironments, RpcError> {
        let (file, root) =
            self.place(&params.project_id, params.worktree.as_deref(), &params.path)?;
        let files = crate::env::find(&file, &root);
        let set = EnvSet::load(&files).map_err(|e| failed("environment", e.0))?;
        let show = |p: &Option<PathBuf>| p.as_ref().map(|p| p.display().to_string());
        Ok(HttpEnvironments {
            environments: set.names(),
            shared_file: show(&files.shared),
            private_file: show(&files.private),
            short_secrets: set.short_private(),
            skipped_links: files.skipped.clone(),
        })
    }

    /// `http.send` 의 준비(블로킹 — 프로젝트 · 신뢰 · 실행기 · 환경 파일 · 변수). 범위는 부르는 쪽이 봤다.
    pub fn prepare(&self, params: &HttpSendParams) -> Result<(Prepared, Redactor, bool), RpcError> {
        let projects = self.projects()?;
        let project = projects.get(&params.project_id).map_err(registry_error)?;
        if !projects.is_trusted(&project.id) {
            return Err(untrusted(&project.id));
        }
        let runner = self
            .extensions
            .runner_for_language(&params.language)
            .filter(|(_, r)| r.builtin.name == RUNNER);
        if runner.is_none() {
            return Err(failed(
                "noRunner",
                format!("no extension sends `{}` files", params.language),
            ));
        }
        let (file, root) =
            self.place(&params.project_id, params.worktree.as_deref(), &params.path)?;
        let parsed = parse(&params.text);
        let request = match parsed.request_at(params.line) {
            None => {
                return Err(failed(
                    "noRequest",
                    format!("line {} is not in a request block", params.line),
                ));
            }
            Some(Err(e)) => {
                return Err(RpcError::invalid_params(e.message())
                    .with_data(json!({ "reason": "parse", "line": e.line })));
            }
            Some(Ok(r)) => r,
        };
        let set = EnvSet::load(&crate::env::find(&file, &root))
            .map_err(|e| failed("environment", e.0))?;
        let env = set
            .environment(params.environment.as_deref())
            .map_err(|e| failed("environment", e.0))?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let scope = Scope::new(&parsed.vars, &env, now);
        let mut redactor = Redactor::default();
        let url = scope
            .substitute_shown(&request.url, &mut redactor)
            .map_err(|e| failed("variable", e.0))?;
        let mut sub = |text: &str| {
            scope
                .substitute(text, &mut redactor)
                .map_err(|e| failed("variable", e.0))
        };
        let mut headers = Vec::new();
        for (name, value) in &request.headers {
            headers.push((sub(name)?, sub(value)?));
        }
        let body = request.body.as_deref().map(&mut sub).transpose()?;
        let prepared = Prepared {
            method: request.method.clone(),
            shown_url: crate::send::shown_url(&url.shown),
            url: url.text,
            headers,
            body,
            follow_redirects: !request.no_redirect,
        };
        Ok((prepared, redactor, request.handlers_skipped))
    }

    fn options(&self, params: &HttpSendParams) -> Options {
        let mut options = self.options;
        options.insecure = params.insecure;
        if let Some(secs) = params.timeout_secs {
            options.limits.timeout = Duration::from_secs(u64::from(secs))
                .clamp(*TIMEOUT_RANGE.start(), *TIMEOUT_RANGE.end());
        }
        options
    }
}

fn failed(reason: &str, message: impl Into<String>) -> RpcError {
    RpcError::invalid_params(message.into()).with_data(json!({ "reason": reason }))
}

fn registry_error(e: RegistryError) -> RpcError {
    match e {
        RegistryError::NotFound(_) => RpcError::invalid_params(e.to_string()),
        other => RpcError::new(code::INTERNAL_ERROR, other.to_string()),
    }
}

/// 미신뢰 프로젝트(실행 구성의 `pw_run::runs::untrusted` 와 같은 꼴 — 메인 판정 M6-P6).
pub fn untrusted(project_id: &str) -> RpcError {
    RpcError::new(
        code::PERMISSION_DENIED,
        "trust the project before sending its HTTP requests",
    )
    .with_data(json!({ "reason": "untrusted", "projectId": project_id }))
}

fn window_only(project_id: &str) -> RpcError {
    RpcError::new(
        code::PERMISSION_DENIED,
        "only the project's own window may send its HTTP requests",
    )
    .with_data(json!({ "projectId": project_id }))
}

fn request_failed(reason: SendFailure, message: String) -> RpcError {
    if reason == SendFailure::Invalid {
        return RpcError::invalid_params(message).with_data(json!({ "reason": "invalid" }));
    }
    RpcError::new(code_http::REQUEST_FAILED, message).with_data(json!({ "reason": reason }))
}

/// 블로킹 일을 돌린다.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, RpcError> + Send + 'static,
) -> Result<T, RpcError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| RpcError::new(code::INTERNAL_ERROR, e.to_string()))?
}

pub fn register(router: &mut Router, http: Arc<Http>) {
    let (send_http, env_http, resolve_http, runners_http) = (
        Arc::clone(&http),
        Arc::clone(&http),
        Arc::clone(&http),
        http,
    );
    router
        .unary(HttpResolve, move |ctx, params: HttpSendParams| {
            let http = Arc::clone(&resolve_http);
            let allowed = scope_may_write(ctx.scope(), &params.project_id);
            async move {
                if !allowed {
                    return Err(window_only(&params.project_id));
                }
                let (prepared, redactor, _) = blocking(move || http.prepare(&params)).await?;
                Ok(HttpResolved {
                    method: prepared.method,
                    url: redactor.redact(&prepared.shown_url),
                })
            }
        })
        .unary(HttpSend, move |ctx, params: HttpSendParams| {
            let http = Arc::clone(&send_http);
            let allowed = scope_may_write(ctx.scope(), &params.project_id);
            async move {
                if !allowed {
                    return Err(window_only(&params.project_id));
                }
                let options = http.options(&params);
                let (prepared, redactor, skipped) = {
                    let http = Arc::clone(&http);
                    blocking(move || http.prepare(&params)).await?
                };
                send(&prepared, &options, &redactor, skipped)
                    .await
                    .map_err(|e| request_failed(e.reason, e.message))
            }
        })
        .unary(
            HttpEnvironmentsMethod,
            move |ctx, params: HttpEnvironmentsParams| {
                let http = Arc::clone(&env_http);
                let allowed = scope_may_write(ctx.scope(), &params.project_id);
                async move {
                    if !allowed {
                        return Err(window_only(&params.project_id));
                    }
                    blocking(move || http.environments(&params)).await
                }
            },
        )
        .unary(HttpRunnersMethod, move |_ctx, ()| {
            let languages = runners_http.languages();
            async move { Ok(HttpRunners { languages }) }
        });
}
