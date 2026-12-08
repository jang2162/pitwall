//! `settings_set` 툴 메서드(`docs/design/19-v1-plan.md` V1-22, `docs/design/05-mcp.md` 「프로젝트」). `write`, 그룹 `project`, 코어
//! 툴이라 헤드리스 Host 에도 붙는다 — `settings_get` 과 짝이고, 헤드리스 세션은 승인 경로가 없어 `headless_write` 로 거절된다.
//!
//! - **쓸 수 있는 키**: 설정 키 표([`super::keys`])의 `agent_writable` 이 참인 키만. 거짓인 키(MCP 정책 · 실행 파일을 정하는 키 ·
//!   비밀 · 사람만 정하는 키)는 승인을 묻기 전에 `PERMISSION_DENIED`(`data.reason = "notAgentWritable"`)다.
//! - **자리**: 그 프로젝트의 공유(`layer: "shared"` — 커밋되는 `.pitwall/project.toml`)와 개인(`layer: "personal"`, 기본 —
//!   `project.local.toml` · 개인 전용 프로젝트의 `$CONFIG/projects/<slug>/project.toml`)뿐이다. **전역 설정은 쓰지 않는다** — 전역은
//!   설정 창만 쓴다(`config.set` 의 `caller_may_write`). `projectId` 가 `null` 이면 거절이다. 표가 그 레이어에 놓지 않는 키(개인에만
//!   있는 키를 `shared` 로)와 개인 전용 프로젝트의 `shared` 는 `config.set` 과 같은 판정으로 거절한다.
//! - 관문은 `agent_grant`(MCP 세션 · 레지스트리에 있는 프로젝트). 파일 쓰기라 창 범위 관문이 필요 없다.
//!
//! # 두 단계(`crate::registry::plan` 머리 주석)
//!
//! 1. 승인 표 없이 오면 **아무것도 쓰지 않고**(`.pitwall/.gitignore` 줄도) 계획을 만든다: 쓸 파일 · 그 키의 바꾸기 전 값과 뒤 값 ·
//!    파일 앞뒤 내용(diff). 해시는 파일의 앞 내용을 덮는다. 이미 그 값이면 승인을 묻지 않고 `changed: false` 로 돌아온다.
//!    그 파일에 키가 없으면 「전」 에 **지금 실제로 쓰이는 값과 그 레이어**(`settings_get` 과 같은 병합 — 비밀은 가렸다)를 함께
//!    싣는다(V1 실기 2회차 O-10 — 기본값만 보여 다른 레이어의 값이 쓰이고 있는 줄 몰랐다).
//! 2. 승인 표가 맞으면 계획 때 만든 내용 그대로 쓴다([`write::apply_planned`]) — 그 사이 파일이 바뀌었으면 쓰지 않고
//!    `PERMISSION_DENIED`(`planChanged`).
//!
//! `shared` 는 저장소에 커밋되는 파일이라 계획에 그 표시를 두고 `auto_approve` · 세션 허용을 쓰지 않는다 — 늘 사람에게 묻는다
//! (V1-22 메인 판정 2026-12-03).
//!
//! 감사 로그에는 값 원문이 남지 않는다 — `pw_mcp::audit` 의 원문 키(`value`)가 글자 수만 남긴다.

use pw_rpc::{ConnectionScope, JsonValue, Router, RpcError, Tier, code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::AppPaths;
use super::keys::{self, ConfigScope, KeyRefusal, SettingKey};
use super::set::{Reload, Target, locate, refusal};
use super::tool::{SettingLayer, entries, read_layers};
use super::values::hidden;
use super::write::{self, PlannedEdit, WriteError};
use crate::registry::Registry;
use crate::registry::plan::{PlanChange, PlanRules, Planned, Remember, ToolPlan};

/// 이 툴 메서드의 RPC 이름.
const METHOD: &str = "config.tool.set";

/// Which project settings file to write.
#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum SettingsSetLayer {
    /// The shared project settings committed to the repository (`.pitwall/project.toml`). A person is always asked.
    Shared,
    /// The personal project settings that are not committed (`.pitwall/project.local.toml`, or the project file in the
    /// personal folder for a personal-only project).
    #[default]
    Personal,
}

impl From<SettingsSetLayer> for ConfigScope {
    fn from(layer: SettingsSetLayer) -> Self {
        match layer {
            SettingsSetLayer::Shared => ConfigScope::Shared,
            SettingsSetLayer::Personal => ConfigScope::Personal,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSetToolParams {
    /// The project whose settings to change. When the session has a project, leaving the key out means the session's
    /// project. Global settings cannot be changed with this tool (`null` is refused).
    #[serde(default)]
    pub project_id: Option<String>,
    /// The settings key, tables and key joined with dots (`db.grid_max_rows`). Quote a name containing dots or spaces
    /// with double quotes, as `settings_get` does.
    pub key: String,
    /// The new value. `null` removes the key from that file (back to the value of the layers below).
    #[specta(type = Option<JsonValue>)]
    #[serde(default)]
    pub value: Option<Value>,
    /// Which file to write: `personal` (default, not committed) or `shared` (committed to the repository).
    #[serde(default)]
    pub layer: Option<SettingsSetLayer>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSetToolResult {
    pub project_id: String,
    pub key: String,
    pub layer: SettingsSetLayer,
    /// The settings file that was (or would have been) changed.
    pub path: String,
    /// Whether the file changed. `false` when the key already had that value (no approval was asked).
    pub changed: bool,
}

rpc_method! {
    /// Change one settings key of a project, in its personal settings (default, not committed) or its shared settings
    /// (`layer: "shared"`, committed to the repository). Needs approval in Pitwall: the request shows the file, the
    /// value before and after, and the file's diff. Only keys an agent may write: MCP policy (`[mcp]`), keys that pick
    /// a program to run (`git.path`, `open_with.tools`, language and debug server commands, `terminal.shell`), secrets
    /// and a few consent keys are refused, and global settings are not written — a person changes those in the
    /// settings window. `settings_get` shows the current values.
    pub ConfigToolSet: "config.tool.set" {
        params: Planned<SettingsSetToolParams>,
        result: SettingsSetToolResult,
        tier: Write,
        roles: [Owner],
        mcp: { group: "project", name: "settings_set" },
    }
}

/// 핸들러를 붙인다. 레지스트리 · 설정 파일을 디스크에서 읽고 쓰므로 블로킹 스레드에서 한다.
pub fn register(router: &mut Router, paths: AppPaths, registry: Registry, reload: Reload) {
    router.unary(
        ConfigToolSet,
        move |ctx, input: Planned<SettingsSetToolParams>| {
            let (paths, registry, reload, scope) = (
                paths.clone(),
                registry.clone(),
                reload.clone(),
                ctx.scope().clone(),
            );
            async move {
                let result = tokio::task::spawn_blocking(move || {
                    settings_set(&scope, &paths, &registry, &input)
                })
                .await
                .map_err(|e| RpcError::internal(e.to_string()))??;
                if result.changed
                    && let Some(store) = (reload.project)(&result.project_id)
                {
                    // 다시 읽기가 실패해도 쓰기는 끝났다 — 저장소가 그 실패를 알린다(`config.set` 과 같다).
                    let _ = tokio::task::spawn_blocking(move || store.reload()).await;
                }
                Ok(result)
            }
        },
    );
}

/// 계획 때 정한 쓰기.
struct PlannedSet {
    def: &'static SettingKey,
    target: Target,
    edit: Option<PlannedEdit>,
    /// 쓰기 전 준비가 줄을 더할 `.pitwall/.gitignore`.
    ignore: Option<std::path::PathBuf>,
}

/// `settings_set` 의 본체(블로킹).
pub fn settings_set(
    scope: &ConnectionScope,
    paths: &AppPaths,
    registry: &Registry,
    input: &Planned<SettingsSetToolParams>,
) -> Result<SettingsSetToolResult, RpcError> {
    let params = &input.params;
    let Some(project_id) = params.project_id.as_deref() else {
        if !matches!(scope, ConnectionScope::Agent) {
            return Err(crate::config::tool::not_agent_session());
        }
        return Err(denied(
            "settings_set changes project settings only; a person changes the global settings in the Pitwall settings window",
            "globalSettings",
        ));
    };
    let grant = crate::registry::agent::agent_grant(scope, registry, project_id)?;
    let layer = params.layer.unwrap_or_default();
    let planned = plan(paths, registry, project_id, layer, params)?;
    let result = |changed| SettingsSetToolResult {
        project_id: project_id.to_owned(),
        key: params.key.clone(),
        layer,
        path: planned.target.file.display().to_string(),
        changed,
    };
    let Some(edit) = &planned.edit else {
        return Ok(result(false));
    };
    let project = grant.project();
    let in_effect = || in_effect(paths, project, &params.key);
    // 이 줄 위에는 부작용이 없다 — 승인 표가 없거나 맞지 않으면 계획을 실은 「승인 필요」 로 돌아간다.
    input.approve(plan_view(&planned, edit, layer, params, in_effect))?;
    apply(&planned.target, edit)?;
    Ok(result(true))
}

/// 승인을 지난 쓰기: 쓰기 전 준비(링크 · 프로젝트 밖 판정을 다시 하고 `.gitignore` 줄)와 계획한 내용 그대로 쓰기. 계획 뒤 파일이
/// 링크로 바뀌었으면 저장소 안 파일은 쓰지 않는다 — 준비와 [`write::apply_planned`] 의 링크 규칙이 각각 막는다(겹친 가드).
fn apply(target: &Target, edit: &PlannedEdit) -> Result<(), RpcError> {
    let links = target.prepare()?;
    write::apply_planned(edit, links).map_err(|e| match e {
        WriteError::Changed { .. } => RpcError::new(
            code::PERMISSION_DENIED,
            format!("{e}; call settings_set again to see the new plan"),
        )
        .with_data(serde_json::json!({ "reason": "planChanged" })),
        e => super::set::write_error(e),
    })
}

/// 판정하고 고칠 내용을 만든다. 쓰지 않는다.
fn plan(
    paths: &AppPaths,
    registry: &Registry,
    project_id: &str,
    layer: SettingsSetLayer,
    params: &SettingsSetToolParams,
) -> Result<PlannedSet, RpcError> {
    let refused = |reason: KeyRefusal| refusal(&params.key, reason);
    let segments = keys::parse_key(&params.key).ok_or_else(|| refused(KeyRefusal::BadKey))?;
    let path: Vec<&str> = segments.iter().map(String::as_str).collect();
    let def = keys::find(&path).ok_or_else(|| refused(KeyRefusal::Unknown))?;
    if !def.agent_writable {
        return Err(denied(
            format!(
                "`{}` is changed only by a person in the Pitwall settings window (MCP policy, a key that picks a program to run, a secret or a consent)",
                params.key
            ),
            "notAgentWritable",
        ));
    }
    // 커밋되는 공유 파일은 신뢰한 프로젝트에서만(V1-22 리뷰 R5 메인 판정) — 미신뢰 저장소의 커밋 파일을 에이전트가 고쳐 다른
    // 사람에게 퍼지게 하지 않는다. 개인 파일은 다른 설정 쓰기 툴(`run_config_upsert` · `db_connection_upsert`)처럼 승인을 지나 쓴다.
    if layer == SettingsSetLayer::Shared && !registry.is_trusted(project_id) {
        return Err(RpcError::new(
            code::PERMISSION_DENIED,
            "trust the project in Pitwall before changing its shared settings; its personal settings (`layer: \"personal\"`) can be changed now",
        )
        .with_data(serde_json::json!({ "reason": "untrusted", "projectId": project_id })));
    }
    let scope = ConfigScope::from(layer);
    keys::check_place(def, scope).map_err(refused)?;
    let value = match &params.value {
        None | Some(Value::Null) => None,
        Some(v) => Some(keys::check_value(def.kind, v).map_err(refused)?),
    };
    let target = locate(paths, registry, scope, Some(project_id))?;
    target.check()?;
    let edit = write::plan_key(&target.file, target.kind, &path, value.as_ref())
        .map_err(|e| plan_error(&target.file, e))?;
    let ignore = target.adds_local_ignore();
    Ok(PlannedSet {
        def,
        target,
        edit,
        ignore,
    })
}

/// 계획을 만들지 못한 까닭. 파일이 TOML 이 아니면 파서의 글(문제 줄의 값을 인용한다) 대신 줄 · 열과 짧은 까닭만 싣는다 —
/// `settings_get` 이 파서의 글을 싣지 않는 것과 같은 까닭(V1-22 리뷰 R3).
fn plan_error(file: &std::path::Path, e: WriteError) -> RpcError {
    let WriteError::Invalid { .. } = &e else {
        return super::set::write_error(e);
    };
    let Ok(text) = std::fs::read_to_string(file) else {
        return super::set::write_error(e);
    };
    let Err(parse) = text.parse::<toml_edit::DocumentMut>() else {
        // TOML 은 읽힌다 — 새 `schema` · 표가 아닌 자리 같은 까닭이고, 그 글에는 키 이름만 든다.
        return super::set::write_error(e);
    };
    let at = parse.span().map(|span| {
        let before = &text[..span.start.min(text.len())];
        let line = before.matches('\n').count() + 1;
        let column = before.rsplit('\n').next().unwrap_or("").chars().count() + 1;
        format!(" at line {line}, column {column}")
    });
    let reason: String = parse
        .message()
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    RpcError::internal(format!(
        "{}: not valid TOML{} ({reason}); fix the file first, `settings_get` shows which file",
        file.display(),
        at.unwrap_or_default()
    ))
}

/// 그 프로젝트(메인 체크아웃)에서 `key` 에 지금 쓰이는 값과 그 레이어 — 설정 창의 `config.values` 와 같은 병합 · 가리기(이름이
/// 비밀인 키 · 표가 `secret` 으로 적은 키는 값 없이 — [`super::values::hidden`]). 키가 표(그 아래 잎)이거나 어느 레이어에도 없거나
/// 읽지 못하면 `None`(계획은 기본값으로 보인다 — 읽기 실패로 계획을 막지 않는다).
fn in_effect(
    paths: &AppPaths,
    project: &crate::registry::Project,
    key: &str,
) -> Option<(InEffect, SettingLayer)> {
    let (layers, _) = read_layers(paths, Some((project, project.root()))).ok()?;
    let found = hidden(entries(&layers, Some(key)));
    match found.as_slice() {
        [entry] if entry.key == key => {
            let value = if entry.redacted {
                InEffect::Hidden
            } else {
                InEffect::Value(entry.value.clone())
            };
            Some((value, entry.layer))
        }
        _ => None,
    }
}

/// 지금 쓰이는 값. 비밀이면 값 없이.
enum InEffect {
    Value(Value),
    Hidden,
}

/// 레이어의 사람 이름(계획의 글).
fn layer_name(layer: SettingLayer) -> &'static str {
    match layer {
        SettingLayer::Builtin => "the built-in default",
        SettingLayer::Global => "the global settings",
        SettingLayer::Shared => "the shared project settings",
        SettingLayer::Personal => "the personal project settings",
    }
}

/// 승인 요청이 보일 계획. 해시는 입력 · 파일의 앞 내용 · 뒤 내용을 덮는다(파일 변경으로). `in_effect` 는 이 파일에 키가 없을 때만
/// 부른다(지금 쓰이는 값 · 레이어 — [`in_effect`]).
fn plan_view(
    planned: &PlannedSet,
    edit: &PlannedEdit,
    layer: SettingsSetLayer,
    params: &SettingsSetToolParams,
    in_effect: impl FnOnce() -> Option<(InEffect, SettingLayer)>,
) -> ToolPlan {
    let segments = keys::parse_key(&params.key).unwrap_or_default();
    let path: Vec<&str> = segments.iter().map(String::as_str).collect();
    let file = edit.path.display().to_string();
    let unset = || match planned.def.default.to_json() {
        Some(default) => format!("(not set here; default {default})"),
        None => "(not set here)".to_owned(),
    };
    let before = match write::value_text(edit.before.as_deref(), &path) {
        Some(text) => text,
        None => match in_effect() {
            Some((InEffect::Value(value), from)) => {
                format!(
                    "(not set here; in effect {value} from {})",
                    layer_name(from)
                )
            }
            Some((InEffect::Hidden, from)) => format!(
                "(not set here; a hidden value in effect from {})",
                layer_name(from)
            ),
            None => unset(),
        },
    };
    let after = write::value_text(Some(&edit.after), &path).unwrap_or_else(unset);
    let place = if planned.target.committed {
        "shared project settings — committed to the repository"
    } else {
        "personal project settings — not committed"
    };
    // 값은 인용해 보인다(`{:?}`) — 키 이름 · 글 값이 줄 구조를 깨지 못하게.
    let mut builder = ToolPlan::builder(METHOD, Tier::Write, params)
        .summary(format!("Set {:?} in the {place}", params.key))
        .change(PlanChange::Text {
            label: "setting".to_owned(),
            text: format!(
                "key: {:?}\nfile: {file:?}\nwhere: {place}\nbefore: {before:?}\nafter: {after:?}",
                params.key
            ),
        })
        .change(PlanChange::File {
            path: file.clone(),
            before: edit.before.clone(),
            after: Some(edit.after.clone()),
        });
    // 새 파일이면 쓰기 전 준비가 `.pitwall/.gitignore` 를 고친다(커밋되는 파일) — 사람이 보게 계획에 싣는다(V1-22 리뷰 R2).
    if let Some(ignore) = &planned.ignore {
        builder = builder.change(PlanChange::Text {
            label: "also".to_owned(),
            text: format!(
                "adds the line {:?} to {:?} (created if missing) so personal settings files are not committed",
                write::LOCAL_IGNORE,
                ignore.display().to_string()
            ),
        });
    }
    builder = builder.target("file", &file).target("layer", &layer);
    if planned.target.committed {
        builder = builder.rules(PlanRules {
            auto_approve: false,
            remember: Remember::Never,
            policy_auto: false,
        });
    }
    builder.build()
}

fn denied(message: impl Into<String>, reason: &str) -> RpcError {
    RpcError::new(code::PERMISSION_DENIED, message)
        .with_data(serde_json::json!({ "reason": reason }))
}

#[cfg(test)]
#[path = "set_tool_tests.rs"]
mod tests;
