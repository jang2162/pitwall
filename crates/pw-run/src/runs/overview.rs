//! 모든 프로젝트의 도는 실행(23-overview-plan.md): `run.overview`. `run.list` 는 그 프로젝트의 탭만 보지만(머리 주석 「범위」), 프로젝트를
//! 고르지 않은 화면은 **이름과 상태만** 모두 본다 — 명령줄 · 작업 폴더 · 로그 · 포트는 싣지 않는다. 보는 창이 없으면 아무것도 모으지
//! 않는다: 스트림이 열려 있는 동안만 이벤트를 듣고, 그때마다 지금의 전부를 다시 만든다.

use std::collections::BTreeMap;

use pw_core::{Filter, Subscription};
use serde::{Deserialize, Serialize};

use super::{
    LaunchedBy, RunId, RunInfo, RunPhase, RunReady, RunState, Runs, TOPIC_EXITED, TOPIC_PHASE,
    TOPIC_READY, TOPIC_STARTED,
};

/// 도는 실행 하나.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunOverviewItem {
    pub run_id: RunId,
    pub project_id: String,
    /// 구성의 `name`.
    pub name: String,
    /// 종류([`RunInfo::kind`]).
    pub kind: String,
    pub state: RunState,
    /// 서버의 준비 상태. 서버가 아니면 `null`.
    pub ready: Option<RunReady>,
    /// SSH 명령이 연결을 기다린다([`RunInfo::phase`]).
    #[serde(default)]
    pub phase: Option<RunPhase>,
    /// 에이전트가 띄웠다.
    pub by_agent: bool,
    /// 시작 시각(Unix 밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub started_at: i64,
}

/// 프로젝트 하나의 마지막 실행.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunLastStart {
    pub project_id: String,
    /// 시작 시각(Unix 밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub at: i64,
}

/// `run.overview` 스트림의 항목 — 바뀔 때마다 지금의 전부.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RunOverview {
    /// 끝나지 않은 실행(시작 순).
    pub runs: Vec<RunOverviewItem>,
    /// 프로젝트마다 마지막으로 실행을 시작한 때(프로젝트 id 순). 실행 기록을 껐으면 이번에 앱을 켠 뒤의 것만이다.
    pub last: Vec<RunLastStart>,
}

impl RunOverview {
    pub(super) fn of(mut infos: Vec<RunInfo>, saved: BTreeMap<String, i64>) -> Self {
        infos.sort_by(|a, b| (a.started_at, &a.run_id).cmp(&(b.started_at, &b.run_id)));
        let mut last = saved;
        for info in &infos {
            let at = last.entry(info.project_id.clone()).or_default();
            *at = (*at).max(info.started_at);
        }
        Self {
            runs: infos
                .into_iter()
                .filter(|info| info.state != RunState::Exited)
                .map(|info| RunOverviewItem {
                    by_agent: matches!(info.launched_by, LaunchedBy::Agent { .. }),
                    run_id: info.run_id,
                    project_id: info.project_id,
                    name: info.name,
                    kind: info.kind,
                    state: info.state,
                    ready: info.ready,
                    phase: info.phase,
                    started_at: info.started_at,
                })
                .collect(),
            last: last
                .into_iter()
                .map(|(project_id, at)| RunLastStart { project_id, at })
                .collect(),
        }
    }
}

/// 실행이 바뀌는 것을 듣는다. Host 에 붙지 않았으면 `None`.
pub(super) fn subscribe(runs: &Runs) -> Option<Subscription> {
    let host = runs.inner.host.get()?;
    Some(host.bus.subscribe(Filter::all().topics([
        TOPIC_STARTED,
        TOPIC_READY,
        TOPIC_PHASE,
        TOPIC_EXITED,
    ])))
}
