//! 묶음 RPC(`bundle.*`, 18-m7-plan M7-10). 묶음은 Desktop 의 것이라 모두 owner 만이고 **MCP 툴로 내놓지 않는다** — 에이전트는
//! M7-18 · 19 의 세션 툴(`checkout` 입력 · `checkout_list`)로 묶음을 읽는다. 읽기는 `read`, 바꾸기는 `write` 다. 멤버를 빼는 것은
//! 묶음의 기록만 바꾸고 그 머신의 등록 · 파일은 그대로라 `dangerous` 가 아니다. 이름 · 즐겨찾기 · 태그(`bundle.update` — 19-v1-plan
//! V1-06)는 **이 머신 사람의 창 연결만** 바꾼다 — MCP 세션(`Agent` 범위)과 링크로 온 연결(창 label 이 `<기기 id>/<label>` —
//! `pw_link::link_window`), 창 없는 연결은 거절한다.

use pw_rpc::ConnectionScope;

use pw_rpc::{Router, RpcError, code, rpc_method};
use serde::{Deserialize, Serialize};

use super::add::{
    AddMemberError, AddMemberOutcome, AddStage, AddTo, AddWatch, JUDGE_TIMEOUT, add_member_watched,
};
use super::{BundlePatch, CheckoutRef, ProjectBundle};
use crate::registry::methods::rpc_error;
use crate::registry::{Registry, RegistryError};
use crate::task::{TaskProgress, TaskSpawner};

/// 「체크아웃 추가」 작업의 제목(i18n 메시지 id — `task-title-*`, 웹뷰가 옮긴다).
pub const ADD_TASK_TITLE: &str = "task-title-bundle-add-member";

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct BundleIdParams {
    pub id: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct AddBundleMemberParams {
    /// 더할 묶음(암묵 묶음이면 로컬 프로젝트 id). `null` 이면 원격만인 새 묶음을 만든다(원격 호스트 시트).
    #[serde(default)]
    pub bundle_id: Option<String>,
    /// 머신 id(이 머신이면 `local`).
    pub machine: String,
    /// 그 머신의 절대 경로.
    pub path: String,
    /// 파일이 많은 원격 경로의 경고(`largeDirectory`)를 사람이 넘겼다.
    #[serde(default)]
    pub allow_large: Option<bool>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoveBundleMemberParams {
    pub bundle_id: String,
    pub machine: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SetLastSendTargetParams {
    pub bundle_id: String,
    /// 원본 멤버의 머신 id.
    pub source: String,
    /// `null` 이면 지운다.
    #[serde(default)]
    pub target: Option<CheckoutRef>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBundleParams {
    /// 묶음 id(암묵 묶음이면 그 로컬 프로젝트 id).
    pub id: String,
    pub patch: BundlePatch,
}

rpc_method! {
    /// 묶음 전부(이름순): 행 있는 묶음과, 어느 묶음에도 들지 않은 로컬 프로젝트의 암묵 묶음(id = 프로젝트 id).
    pub BundleList: "bundle.list" {
        params: (),
        result: Vec<ProjectBundle>,
        tier: Read,
        roles: [Owner],
    }

    /// 묶음 하나. 없으면 invalid params 오류.
    pub BundleGet: "bundle.get" {
        params: BundleIdParams,
        result: ProjectBundle,
        tier: Read,
        roles: [Owner],
    }

    /// 「체크아웃 추가」: 머신과 그 머신의 경로를 묶음의 멤버로 더한다. 판정에서 멈추면 `rejected` · `largeDirectory` 를
    /// 돌려준다(오류가 아니다). 그 머신에 닿지 못하면 not found 오류(`data.reason = "machineUnavailable"`). Host 작업으로 돌아 진행이
    /// `task.progress` 로 나가고 상태바에서 취소된다. 판정이 시간 상한을 넘기면 cancelled 오류(`data.reason = "judgeTimedOut"`),
    /// 취소되면 cancelled 오류(`"cancelled"`). **붙이기 단계(진행 3/3)에 들어간 뒤의 취소는 요청만 끝낸다 — 멤버는 붙는다**
    /// (`project.changed` 로 보인다).
    pub BundleAddMember: "bundle.addMember" {
        params: AddBundleMemberParams,
        result: AddMemberOutcome,
        tier: Write,
        roles: [Owner],
    }

    /// 멤버를 묶음에서만 뺀다. 그 머신의 프로젝트 등록과 파일은 그대로 둔다.
    pub BundleRemoveMember: "bundle.removeMember" {
        params: RemoveBundleMemberParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }

    /// 묶음의 이름 · 즐겨찾기 · 태그를 바꾼다(웰컴 · 스위처의 줄). 암묵 묶음은 그 로컬 프로젝트의 것을 바꾼다. 이 머신 사람의 창
    /// 연결만 — MCP 세션 · 링크로 온 연결 · 창 없는 연결은 permission denied(`data.reason` 은 `agentSession` · `linkConnection` ·
    /// `noWindow`). 빈 이름은 invalid params 오류.
    pub BundleUpdate: "bundle.update" {
        params: UpdateBundleParams,
        result: ProjectBundle,
        tier: Write,
        roles: [Owner],
    }

    /// 원본 멤버마다 마지막 보내기 대상을 적는다(보내기 화면이 다음에 먼저 고른다).
    pub BundleSetLastSendTarget: "bundle.setLastSendTarget" {
        params: SetLastSendTargetParams,
        result: ProjectBundle,
        tier: Write,
        roles: [Owner],
    }
}

pub(crate) fn add_error(e: AddMemberError) -> RpcError {
    match e {
        AddMemberError::Registry(e) => rpc_error(e),
        AddMemberError::MachineUnavailable(machine) => RpcError::new(
            code::NOT_FOUND,
            format!("machine `{machine}` is not connected"),
        )
        .with_data(serde_json::json!({ "reason": "machineUnavailable", "machine": machine })),
        // 이 머신에서 읽지 못한 것(git 읽기 등) — 문장을 메시지에 둔다(`internal error` 한 마디로 감추지 않는다, 실기 F-1).
        AddMemberError::Machine(e) => RpcError::new(code::INTERNAL_ERROR, e.clone())
            .with_data(serde_json::json!({ "reason": "machineRead", "detail": e })),
        // 그 머신 Host 의 거절: 코드는 그대로, 데이터에 머신을 더한다. `reason` 이 있으면(예: `outsideRoots`) 그대로 둬 화면이 옮긴다.
        AddMemberError::Remote {
            machine,
            code,
            message,
            data,
        } => {
            let detail = match &data {
                Some(serde_json::Value::String(text)) => text.clone(),
                _ => message.clone(),
            };
            let mut data = match data {
                Some(serde_json::Value::Object(map)) if map.contains_key("reason") => map,
                _ => {
                    let mut map = serde_json::Map::new();
                    map.insert("reason".into(), "machineRefused".into());
                    map.insert("detail".into(), detail.clone().into());
                    map
                }
            };
            data.insert("machine".into(), machine.into());
            RpcError::new(code, detail).with_data(serde_json::Value::Object(data))
        }
        AddMemberError::TimedOut { seconds } => RpcError::new(
            code::CANCELLED,
            format!("checking the checkout took longer than {seconds} s"),
        )
        .with_data(serde_json::json!({ "reason": "judgeTimedOut", "seconds": seconds })),
        AddMemberError::Stopped => {
            RpcError::new(code::CANCELLED, "checking the checkout was cancelled")
                .with_data(serde_json::json!({ "reason": "cancelled" }))
        }
    }
}

/// 진행 알림의 글(작업 메시지 — 사람이 보는 칸은 제목이고 이것은 풀이다).
fn stage_message(stage: &AddStage) -> TaskProgress {
    let (done, message) = match stage {
        AddStage::Inspect { machine } => (1, format!("reading the checkout on {machine}")),
        AddStage::Compare { machine } => (2, format!("looking for a common commit with {machine}")),
        AddStage::Attach { machine } => (3, format!("adding the checkout on {machine}")),
    };
    TaskProgress {
        done,
        total: Some(3),
        message: Some(message),
    }
}

/// `bundle.update` 의 관문: 이 머신 사람의 창 연결만. 링크로 온 연결의 창 label 은 `<기기 id>/<label>` 이다(`pw_link::link_window`
/// — pw-core 는 pw-link 에 기대지 않아 같은 꼴을 여기서 본다. Desktop 의 창 label 에는 `/` 가 없다).
fn human_window_only(ctx: &pw_rpc::Ctx, id: &str) -> Result<(), RpcError> {
    let refuse = |reason: &str, message: &str| {
        Err(RpcError::new(code::PERMISSION_DENIED, message.to_owned())
            .with_data(serde_json::json!({ "reason": reason, "bundleId": id })))
    };
    if matches!(ctx.scope(), ConnectionScope::Agent) {
        return refuse(
            "agentSession",
            "an mcp session cannot change a project bundle",
        );
    }
    match ctx.window() {
        None => refuse(
            "noWindow",
            "only a Pitwall window can change a project bundle",
        ),
        Some(label) if label.contains('/') => refuse(
            "linkConnection",
            "a linked device cannot change a project bundle on this machine",
        ),
        Some(_) => Ok(()),
    }
}

/// `bundle.*` 핸들러를 붙인다(`registry::methods::register` 가 부른다).
pub fn register(router: &mut Router, registry: &Registry, tasks: &TaskSpawner) {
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
    router.unary(BundleList, move |_ctx, ()| {
        blocking(r.clone(), Registry::bundles)
    });
    let r = registry.clone();
    router.unary(BundleGet, move |_ctx, params| {
        blocking(r.clone(), move |r| r.bundle(&params.id))
    });
    // 같은 저장소 판정은 큰 저장소에서 오래 걸린다(M7-10 리뷰 권고 2) — Host 작업으로 돌려 상태바에 진행이 보이고 거기서 취소할 수
    // 있다. 요청을 취소하면(연결이 닫혀도) 작업도 취소되고, 판정은 [`JUDGE_TIMEOUT`] 을 넘기면 멈춘다. 판정이 끝난 등록 · 붙이기는
    // 취소돼도 끝까지 한다(`add_member_watched`).
    let (r, t) = (registry.clone(), tasks.clone());
    router.unary(BundleAddMember, move |_ctx, params| {
        let (r, t) = (r.clone(), t.clone());
        async move {
            let (done_tx, done_rx) = tokio::sync::oneshot::channel();
            let task = t.spawn(ADD_TASK_TITLE, move |ctx| async move {
                let to = match params.bundle_id.as_deref() {
                    Some(id) => AddTo::Bundle(id),
                    None => AddTo::NewRemote,
                };
                let report = |stage: AddStage| ctx.report(stage_message(&stage));
                let outcome = add_member_watched(
                    &r,
                    to,
                    &params.machine,
                    &params.path,
                    params.allow_large.unwrap_or(false),
                    AddWatch {
                        timeout: JUDGE_TIMEOUT,
                        stage: &report,
                    },
                )
                .await;
                let failed = outcome.as_ref().err().map(ToString::to_string);
                let _ = done_tx.send(outcome);
                failed.map_or(Ok(()), Err)
            });
            let _cancel = task.cancel_on_drop();
            match done_rx.await {
                Ok(outcome) => outcome.map_err(add_error),
                // 작업이 끝을 알리지 않고 사라졌다 — 상태바 · `task.cancel` 로 취소됐다.
                Err(_) => Err(add_error(AddMemberError::Stopped)),
            }
        }
    });
    let r = registry.clone();
    router.unary(BundleRemoveMember, move |_ctx, params| {
        blocking(r.clone(), move |r| {
            r.remove_bundle_member(&params.bundle_id, &params.machine)
        })
    });
    let r = registry.clone();
    router.unary(BundleUpdate, move |ctx, params| {
        let r = r.clone();
        async move {
            human_window_only(&ctx, &params.id)?;
            blocking(r, move |r| r.update_bundle(&params.id, &params.patch)).await
        }
    });
    let r = registry.clone();
    router.unary(BundleSetLastSendTarget, move |_ctx, params| {
        blocking(r.clone(), move |r| {
            r.set_last_send_target(&params.bundle_id, &params.source, params.target.as_ref())
        })
    });
}
