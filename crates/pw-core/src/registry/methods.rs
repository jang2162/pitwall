//! 프로젝트 레지스트리 RPC(`project.*`).
//!
//! 권한 등급과 role:
//! - 목록 · 최근 · 조회 · 저장소 상태는 `read`, 모든 role. 레지스트리 안의 것만 돌려준다. 요약(`project.info`)도 `read` · 모든 role 이다 —
//!   등록된 루트 바로 아래의 파일 이름만 본다.
//!
//! MCP 툴(`mcp: true`)은 `project.list` · `project.info` 둘이다(`docs/design/05-mcp.md` 「툴 레지스트리」 절).
//! - 해석 · 후보는 `read` 지만 **owner 만**: 받은 임의의 경로를 따라 디스크를 본다(있는지, `.git` · 빌드 파일이 있는지).
//!   readonly · mobile 기기가 이것으로 Host 의 파일 시스템을 더듬을 수 있으면 「조회만」의 범위를 넘는다.
//! - 생성 · 수정 · 삭제 · 「열었음」 기록은 `write`, owner 만(등급의 기본값). 지우는 것은 레지스트리 행뿐이고 폴더 · 설정 파일은
//!   건드리지 않아 다시 등록하면 되돌아오므로 `dangerous` 가 아니다. 「열었음」도 최근 목록 순서만 바꾸지만 레지스트리 파일을
//!   쓰는 조작이라 `write` 로 둔다.
//! - 신뢰(`project.trust` · `project.setTrust` · `project.claimTrustPrompt`, [`super::trust`]): 읽기는 `read` · 모든 role, 바꾸기와
//!   「묻기 차례 잡기」 는 `write` · owner 만. **MCP 툴로 내놓지 않는다** — 신뢰는 프로젝트 코드 실행을 여는 결정이라 사람만
//!   바꾼다(에이전트가 자기가 돌 프로젝트를 스스로 신뢰하지 못하게).
//! - 상태(`project.state.get` · `project.state.set`, [`super::state`]): 프로젝트 창의 레이아웃 · 탭 묶음. 둘 다 owner 만이고(읽기
//!   `read`, 쓰기 `write`) **MCP 툴로 내놓지 않는다** — 창이 저장하고 다시 여는 UI 상태라 에이전트가 볼 일이 없다.
//! - SQL 콘솔 파일(`project.console.list` · `read` · `write` · `delete`, [`super::consoles`] — M3-15): 상태와 같은 규칙이다(owner
//!   만, 쓰기 · 지우기는 그 프로젝트 창의 연결만, MCP 툴 아님).

use std::path::PathBuf;

use pw_rpc::{ConnectionScope, JsonValue, Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};

use super::consoles::{ConsoleFile, ConsoleText};
use super::info::ProjectInfo;
use super::state::{ProjectState, connection_may_write};
use super::trust::ProjectTrust;
use super::{
    ConfigMode, NewProject, Project, ProjectPatch, Registry, RegistryError, Resolution,
    RootCandidate, StorageStatus,
};

/// `project.recent` 의 기본 개수.
pub const DEFAULT_RECENT: u32 = 20;

#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RecentParams {
    /// 없으면 20.
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIdParams {
    pub id: String,
}

// `docs/design/03-architecture.md` 「RPC 설계」. 아래 문서 주석은 에이전트가 읽는 툴 스키마에 실리므로 영어로 쓰고 문서를 가리키지 않는다.
/// The project a feature method works on. The MCP server fills this key in when
/// the session has a project.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScopedParams {
    /// Project id (`id` from `project_list`).
    pub project_id: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectParams {
    /// 절대 경로. 있는 폴더여야 한다.
    pub root: String,
    /// 없으면 루트 폴더 이름.
    #[serde(default)]
    pub name: Option<String>,
    /// 없으면 `repository`.
    #[serde(default)]
    pub config_mode: Option<ConfigMode>,
    #[serde(default)]
    pub favorite: Option<bool>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectParams {
    pub id: String,
    pub patch: ProjectPatch,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct PathParams {
    /// 절대 경로. 파일이든 폴더든, 없는 경로든 된다.
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectStateParams {
    pub project_id: String,
    /// 상태 전체(JSON 객체). 저장된 것을 통째로 바꾼다.
    #[specta(type = JsonValue)]
    pub state: serde_json::Value,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleParams {
    pub project_id: String,
    /// 콘솔 id(영소문자 · 숫자 · `-`, 1~64자 — 파일은 `<id>.sql`).
    pub console_id: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct WriteConsoleParams {
    pub project_id: String,
    pub console_id: String,
    /// 콘솔의 글 전부(16 MiB 까지). 저장된 것을 통째로 바꾼다.
    pub text: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SetTrustParams {
    pub id: String,
    pub trusted: bool,
}

rpc_method! {
    /// All registered projects, sorted by name.
    pub ProjectList: "project.list" {
        params: (),
        result: Vec<Project>,
        tier: Read,
        mcp: true,
    }

    /// Project summary: roots, build files, languages guessed from the build files, the settings folder and the
    /// settings file names in it. An unknown id is an invalid params error.
    pub ProjectInfoMethod: "project.info" {
        params: ProjectScopedParams,
        result: ProjectInfo,
        tier: Read,
        mcp: true,
    }

    /// 최근에 연 프로젝트, 최근 것부터. 연 적 없는 프로젝트는 빠진다.
    pub ProjectRecent: "project.recent" {
        params: RecentParams,
        result: Vec<Project>,
        tier: Read,
    }

    /// 프로젝트 하나. 없으면 invalid params 오류.
    pub ProjectGet: "project.get" {
        params: ProjectIdParams,
        result: Project,
        tier: Read,
    }

    /// 레지스트리 파일(`$DATA/state.db`)의 상태. `readOnly` · `memory` 면 쓰기 메서드가 오류로 거절된다 — 웰컴 화면은 정상이 아니면
    /// `reason` 을 배너로 보여 준다.
    pub ProjectStorage: "project.storage" {
        params: (),
        result: StorageStatus,
        tier: Read,
    }

    /// 프로젝트를 등록한다. 루트는 정규화해(심링크 · `..` 를 풀어) 저장하고, 이미 다른 프로젝트의 루트면 오류다.
    pub ProjectCreate: "project.create" {
        params: CreateProjectParams,
        result: Project,
        tier: Write,
    }

    /// 이름 · 즐겨찾기 · 태그 · 설정 저장 방식을 바꾼다. 루트와 slug 는 바꾸지 않는다.
    pub ProjectUpdate: "project.update" {
        params: UpdateProjectParams,
        result: Project,
        tier: Write,
    }

    /// 레지스트리에서 지운다. 프로젝트 폴더와 설정 파일은 그대로 둔다.
    pub ProjectDelete: "project.delete" {
        params: ProjectIdParams,
        result: (),
        tier: Write,
    }

    /// 프로젝트를 열었다고 기록한다(최근 목록 순서).
    pub ProjectMarkOpened: "project.markOpened" {
        params: ProjectIdParams,
        result: Project,
        tier: Write,
    }

    /// 프로젝트의 신뢰. 워크트리 프로젝트는 메인 저장소 프로젝트의 신뢰를 따른다(`ownerId`). 없는 id 면 invalid params 오류.
    pub ProjectTrustGet: "project.trust" {
        params: ProjectIdParams,
        result: ProjectTrust,
        tier: Read,
    }

    /// 프로젝트를 신뢰하거나 해제한다. 신뢰를 가진 프로젝트(`ownerId`)로 `project.changed`(`kind: trust`)가 나간다.
    pub ProjectSetTrust: "project.setTrust" {
        params: SetTrustParams,
        result: ProjectTrust,
        tier: Write,
    }

    /// 신뢰 확인 다이얼로그를 띄울 차례인가. 아직 묻지 않은 프로젝트면 미신뢰로 기록하고 `true` — 같은 프로젝트의 창이 여럿이어도
    /// 처음 부른 하나만 `true` 를 받는다. 이미 물었으면 `false`.
    pub ProjectClaimTrustPrompt: "project.claimTrustPrompt" {
        params: ProjectIdParams,
        result: bool,
        tier: Write,
    }

    /// 프로젝트 창의 상태(`$DATA/projects/<id>/state.json`). 없거나 읽지 못했으면 `state: null`(읽지 못한 이유는 `problem`).
    /// `projectId` 는 창 id — 로컬 프로젝트 id 이거나 행 있는 묶음 id(`b-…` — 그 묶음의 로컬 멤버 프로젝트의 파일, 로컬 멤버가
    /// 없으면 묶음 id 의 파일). 레지스트리에 없는 id 면 invalid params 오류.
    pub ProjectStateGet: "project.state.get" {
        params: ProjectScopedParams,
        result: ProjectState,
        tier: Read,
        roles: [Owner],
    }

    /// 프로젝트 창의 상태를 통째로 바꾼다. 원자적으로 쓰고, JSON 객체가 아니거나 1 MiB 를 넘으면 invalid params 오류. 그 창의
    /// 연결만 쓴다(묶음 id 면 그 묶음 창의 연결 — `Registry::may_write_project_state`), 아니면 permission denied.
    pub ProjectStateSet: "project.state.set" {
        params: SetProjectStateParams,
        result: (),
        tier: Write,
    }

    /// 프로젝트의 SQL 콘솔 파일(`$DATA/projects/<id>/consoles/*.sql`), 이름순. 레지스트리에 없는 id 면 invalid params 오류.
    pub ProjectConsoleList: "project.console.list" {
        params: ProjectScopedParams,
        result: Vec<ConsoleFile>,
        tier: Read,
        roles: [Owner],
    }

    /// SQL 콘솔 하나의 글. 없으면 `text: null`. 16 MiB 를 넘거나 UTF-8 이 아니면 invalid params 오류.
    pub ProjectConsoleRead: "project.console.read" {
        params: ConsoleParams,
        result: ConsoleText,
        tier: Read,
        roles: [Owner],
    }

    /// SQL 콘솔 하나를 통째로 쓴다(원자적). 그 프로젝트 창만, 16 MiB 를 넘으면 invalid params 오류.
    pub ProjectConsoleWrite: "project.console.write" {
        params: WriteConsoleParams,
        result: (),
        tier: Write,
    }

    /// SQL 콘솔 하나를 지운다(없으면 아무것도 하지 않는다). 그 프로젝트 창만.
    pub ProjectConsoleDelete: "project.console.delete" {
        params: ConsoleParams,
        result: (),
        tier: Write,
    }

    /// 경로를 포함하는 프로젝트(가장 깊은 루트). 등록되지 않은 git 워크트리 안이면 메인 저장소의 프로젝트와 그 워크트리.
    /// 없으면 `null` — 그때는 `project.candidates` 로 루트 후보를 보여 준다.
    pub ProjectResolve: "project.resolve" {
        params: PathParams,
        result: Option<Resolution>,
        tier: Read,
        roles: [Owner],
    }

    /// 경로의 루트 후보: 워크트리의 메인 저장소, 가장 가까운 `.git`, 빌드 파일이 있는 상위 폴더(가까운 것부터).
    /// 홈 디렉터리와 그 위, 파일 시스템 루트는 넣지 않는다.
    pub ProjectCandidates: "project.candidates" {
        params: PathParams,
        result: Vec<RootCandidate>,
        tier: Read,
        roles: [Owner],
    }
}

/// 레지스트리 오류의 RPC 오류. 프로젝트를 찾아 쓰는 다른 크레이트의 메서드(`pw-fs`)도 같은 코드로 답하게 이것을 쓴다.
pub fn rpc_error(e: RegistryError) -> RpcError {
    match e {
        RegistryError::Db(_) => RpcError::internal(e.to_string()),
        // 입력이 아니라 Host 쪽 상태라 invalid params 가 아니고, UI 가 배너를 갱신하도록 일반 내부 오류와 코드를 가른다.
        RegistryError::Unavailable(_) => {
            RpcError::new(code::STORAGE_UNAVAILABLE, "storage unavailable")
                .with_data(serde_json::Value::String(e.to_string()))
        }
        // 화면이 「그 머신의 `relay.toml` 에 넣으라」 고 안내한다(18-m7-plan M7-06 ⑦ — 경계는 그 머신에서 넓힌다).
        RegistryError::OutsideRoots { path, refusal } => RpcError::new(
            code::INVALID_PARAMS,
            format!("{}: {}", path.display(), refusal.reason),
        )
        .with_data(serde_json::json!({
            "reason": "outsideRoots",
            "path": path.display().to_string(),
            "empty": refusal.empty,
            "config": refusal.config.map(|c| c.display().to_string()),
        })),
        _ => RpcError::invalid_params(e.to_string()),
    }
}

/// 신뢰를 바꾸는 RPC(`project.setTrust` · `project.claimTrustPrompt`)는 MCP 세션(`ConnectionScope::Agent`)을 거절한다 — 「신뢰는
/// 툴로 바꿀 수 없다」(16-m5-plan.md 결정 M5-D18)를 툴 목록이 아니라 핸들러가 지킨다. 다른 범위는 role 만 본다(웰컴 · 프로젝트 창이
/// 신뢰를 정한다).
fn refuse_agent(ctx: &pw_rpc::Ctx, project_id: &str) -> Result<(), RpcError> {
    match ctx.scope() {
        ConnectionScope::Agent => Err(RpcError::new(
            code::PERMISSION_DENIED,
            "an mcp session cannot change project trust",
        )
        .with_data(serde_json::json!({ "reason": "agentSession", "projectId": project_id }))),
        ConnectionScope::Host | ConnectionScope::Project(_) | ConnectionScope::File(_) => Ok(()),
    }
}

/// `project.*` 핸들러를 붙인다. 레지스트리는 디스크를 동기로 읽고 쓰므로 블로킹 스레드에서 돌린다.
pub fn register(router: &mut Router, registry: &Registry, tasks: &crate::task::TaskSpawner) {
    super::bundle::methods::register(router, registry, tasks);
    super::bundle::machine::register(router, registry);
    async fn blocking<T: Send + 'static>(
        registry: Registry,
        f: impl FnOnce(&Registry) -> Result<T, RegistryError> + Send + 'static,
    ) -> Result<T, RpcError> {
        tokio::task::spawn_blocking(move || f(&registry))
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?
            .map_err(rpc_error)
    }

    let r = registry.clone();
    router.unary(ProjectList, move |_ctx, ()| {
        blocking(r.clone(), Registry::list)
    });
    let r = registry.clone();
    router.unary(ProjectRecent, move |_ctx, params| {
        let limit = params.limit.unwrap_or(DEFAULT_RECENT) as usize;
        blocking(r.clone(), move |r| r.recent(limit))
    });
    let r = registry.clone();
    router.unary(ProjectGet, move |_ctx, params| {
        blocking(r.clone(), move |r| r.get(&params.id))
    });
    let r = registry.clone();
    router.unary(ProjectInfoMethod, move |_ctx, params| {
        blocking(r.clone(), move |r| r.info(&params.project_id))
    });
    let r = registry.clone();
    router.unary(ProjectStorage, move |_ctx, ()| {
        blocking(r.clone(), |r| Ok(r.status()))
    });
    let r = registry.clone();
    router.unary(ProjectCreate, move |_ctx, params| {
        blocking(r.clone(), move |r| {
            r.create(NewProject {
                root: PathBuf::from(params.root),
                name: params.name,
                config_mode: params.config_mode.unwrap_or_default(),
                favorite: params.favorite.unwrap_or(false),
                tags: params.tags.unwrap_or_default(),
            })
        })
    });
    let r = registry.clone();
    router.unary(ProjectUpdate, move |_ctx, params| {
        blocking(r.clone(), move |r| r.update(&params.id, params.patch))
    });
    let r = registry.clone();
    router.unary(ProjectDelete, move |_ctx, params| {
        blocking(r.clone(), move |r| r.delete(&params.id))
    });
    let r = registry.clone();
    router.unary(ProjectMarkOpened, move |_ctx, params| {
        blocking(r.clone(), move |r| r.mark_opened(&params.id))
    });
    let r = registry.clone();
    router.unary(ProjectTrustGet, move |_ctx, params| {
        blocking(r.clone(), move |r| r.trust(&params.id))
    });
    let r = registry.clone();
    router.unary(ProjectSetTrust, move |ctx, params| {
        let r = r.clone();
        async move {
            refuse_agent(&ctx, &params.id)?;
            blocking(r, move |r| r.set_trust(&params.id, params.trusted)).await
        }
    });
    let r = registry.clone();
    router.unary(ProjectClaimTrustPrompt, move |ctx, params| {
        let r = r.clone();
        async move {
            refuse_agent(&ctx, &params.id)?;
            blocking(r, move |r| r.claim_trust_prompt(&params.id)).await
        }
    });
    let r = registry.clone();
    router.unary(ProjectStateGet, move |_ctx, params| {
        blocking(r.clone(), move |r| r.project_state(&params.project_id))
    });
    let r = registry.clone();
    router.unary(ProjectStateSet, move |ctx, params| {
        let r = r.clone();
        async move {
            let scope = ctx.scope().clone();
            let id = params.project_id.clone();
            let allowed =
                blocking(r.clone(), move |r| r.may_write_project_state(&scope, &id)).await?;
            if !allowed {
                return Err(RpcError::new(
                    code::PERMISSION_DENIED,
                    "only the project's own window may save its state",
                ));
            }
            blocking(r, move |r| {
                r.set_project_state(&params.project_id, &params.state)
            })
            .await
        }
    });
    let r = registry.clone();
    router.unary(ProjectConsoleList, move |_ctx, params| {
        blocking(r.clone(), move |r| r.consoles(&params.project_id))
    });
    let r = registry.clone();
    router.unary(ProjectConsoleRead, move |_ctx, params| {
        blocking(r.clone(), move |r| {
            r.read_console(&params.project_id, &params.console_id)
        })
    });
    let r = registry.clone();
    router.unary(ProjectConsoleWrite, move |ctx, params| {
        let r = r.clone();
        async move {
            if !connection_may_write(&ctx, &params.project_id) {
                return Err(RpcError::new(
                    code::PERMISSION_DENIED,
                    "only the project's own window may save its consoles",
                ));
            }
            blocking(r, move |r| {
                r.write_console(&params.project_id, &params.console_id, &params.text)
            })
            .await
        }
    });
    let r = registry.clone();
    router.unary(ProjectConsoleDelete, move |ctx, params| {
        let r = r.clone();
        async move {
            if !connection_may_write(&ctx, &params.project_id) {
                return Err(RpcError::new(
                    code::PERMISSION_DENIED,
                    "only the project's own window may remove its consoles",
                ));
            }
            blocking(r, move |r| {
                r.delete_console(&params.project_id, &params.console_id)
            })
            .await
        }
    });
    let r = registry.clone();
    router.unary(ProjectResolve, move |_ctx, params| {
        blocking(r.clone(), move |r| r.resolve(&PathBuf::from(params.path)))
    });
    let r = registry.clone();
    router.unary(ProjectCandidates, move |_ctx, params| {
        blocking(r.clone(), move |r| {
            r.candidates(&PathBuf::from(params.path))
        })
    });
}
