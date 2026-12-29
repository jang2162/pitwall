//! `remote.*` 의 입출력 타입(TS 로 나간다).

use serde::{Deserialize, Serialize};

/// 호스트 항목이 어디서 왔나.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteHostSource {
    /// 전역 설정의 `[[remote_hosts]]`.
    Settings,
    /// `~/.ssh/config` 의 `Host` 줄(와일드카드 없음).
    SshConfig,
}

/// 붙는 단계(진단 칸의 차례 — 18-m7-plan M7-08 ②).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteStage {
    /// 직접 연결(QUIC + Noise — 18-m7-plan M7-24 ④)을 먼저 해 본다. 기억한 머신이 있을 때만.
    Direct,
    /// ssh 로 붙어 원격 OS · 아키텍처를 본다.
    Ssh,
    /// 같은 판의 Relay 를 올리고(이미 있으면 그대로) 이 기기를 페어링한다.
    Install,
    /// `pitwall-relay proxy` 가 데몬을 띄우고 잇는다.
    Daemon,
    /// 링크 핸드셰이크(판 · 기기 증명 · 머신 id).
    Handshake,
}

/// 실패의 종류. 화면이 사람의 말로 옮기고, 다시 붙기를 할지 가른다([`RemoteFailureKind::retryable`]).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteFailureKind {
    /// 호스트 키가 known_hosts 의 것과 다르다 — 덮는 길이 없다(사람이 known_hosts 를 고친다).
    HostKeyChanged,
    /// 호스트 키를 받지 않았다(취소 · 답 없음).
    HostKeyNotAccepted,
    /// ssh 가 붙지 못했다(연결 · 시간 초과) 또는 ssh 를 띄우지 못했다.
    Ssh,
    /// macOS 가 이 앱의 로컬 네트워크 접근을 막았을 수 있다 — ssh 가 「`connect to host … port 22: Undefined error: 0`」 로 끝난다(LAN
    /// 주소만). 막혔으면 사람이 「시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크」 에서 Pitwall 을 켜야 붙는다. 앱 서명이 바뀌면
    /// (판 올림 · 다시 지음) 허용이 풀려 다시 생길 수 있다(18-m7-plan M7-30). 같은 글이 잠에서 깬 직후 망이 아직 서지 않았을 때도 나와
    /// (V1 실기 1회차 F-3) 차단으로 단정하지 않는다 — 붙었다 끊긴 뒤의 이 실패는 백오프로 다시 한다([`Self::retryable`]).
    LocalNetworkBlocked,
    /// ssh 가 로그인하지 못했다(암호 질문을 취소했거나 틀린 답 · 받는 키가 없음). 저절로 다시 하지 않는다 — 다시 하면 같은 질문을
    /// 되풀이한다.
    Auth,
    /// 지원 밖 플랫폼 — 아무것도 올리지 않았다.
    Unsupported,
    /// 설치 · 페어링이 실패했다.
    Install,
    /// 판이 다르다.
    VersionMismatch,
    /// Relay 가 이 기기를 받지 않았다.
    Rejected,
    /// 링크가 서지 않았거나 끊겼다.
    Link,
    /// 이 머신이 이미 다른 호스트 이름으로 붙어 있다.
    AlreadyConnected,
    /// 원격 호스트를 쓸 수 없다(설정 · 부품 없음).
    Unavailable,
}

impl RemoteFailureKind {
    /// 끊긴 뒤 저절로 다시 붙어 볼 실패인가. 호스트 키 · 판 · 페어링 · 플랫폼처럼 사람이 손대야 하는 것은 아니다. 로컬 네트워크
    /// 차단 꼴은 다시 한다 — 그 링크가 이 프로세스에서 섰으니 허용은 있었고, 잠에서 깬 직후의 일시 실패와 글이 같다(F-3). 정말
    /// 막혔어도 다시 하기는 곧바로 실패할 뿐이고, 사람이 허용을 켜면 그대로 붙는다.
    pub fn retryable(self) -> bool {
        matches!(
            self,
            RemoteFailureKind::Ssh
                | RemoteFailureKind::Link
                | RemoteFailureKind::LocalNetworkBlocked
        )
    }
}

/// 실패 하나. `message` 는 영어 원문(진단), 화면은 `kind` 로 말을 고른다. 비밀(askpass 답)은 들지 않는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFailure {
    pub stage: RemoteStage,
    pub kind: RemoteFailureKind,
    pub message: String,
}

/// 호스트 하나의 연결 상태(18-m7-plan M7-08 ② — 끊김 → 붙는 중 → 붙음 → 다시 붙는 중).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RemoteStatus {
    /// 링크가 없다. `byUser` 면 사람이 끊었다 — 다시 붙지 않는다. 마지막 실패가 있으면 `error`.
    Disconnected {
        by_user: bool,
        error: Option<RemoteFailure>,
    },
    /// 붙는 중(지금 단계).
    Connecting { stage: RemoteStage },
    /// 붙었다. `machine` 은 증명된 머신 id(Relay 기기 공개키 지문).
    Connected { machine: String },
    /// 링크가 잠깐 끊겨 이어 붙는 중이다(18-m7-plan M7-09 ① — 링크 상태 `Reconnecting`). 채널 · 스트림 · 그 머신의 연결은 그대로
    /// 살아 있고, 이어 붙으면 `connected` 로 돌아간다. 이어 붙기 시한이 지나면 링크가 닫혀 `reconnecting`(새로 붙기)이 된다.
    /// 창은 이 동안 그 머신의 탭을 읽기 전용으로 보인다(M7-14).
    Resuming { machine: String },
    /// 끊긴 뒤 다시 붙기를 기다린다(지수 백오프). `attempt` 는 1부터.
    Reconnecting {
        attempt: u32,
        #[specta(type = pw_rpc::JsNumber)]
        retry_in_ms: u64,
        error: RemoteFailure,
    },
    /// 기억한 머신 id 와 다른 머신이 답했다(SSH 호스트 키 변경과 같은 취급 — 메인 판정 M7-P6). 사람이 「이 머신을 새로 믿기」
    /// (`remote.trustMachine`)를 고르기 전에는 붙지 않는다.
    MachineChanged { expected: String, found: String },
}

impl RemoteStatus {
    pub fn idle() -> Self {
        RemoteStatus::Disconnected {
            by_user: false,
            error: None,
        }
    }
}

/// 링크 없이 본 마지막 상태(메인 판정 M7-P6 — 마지막 링크 상태와 그 시각).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteLastLinkState {
    Connected,
    Disconnected,
    Failed,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLastLink {
    pub state: RemoteLastLinkState,
    /// 유닉스 시각(ms).
    #[specta(type = pw_rpc::JsNumber)]
    pub at: i64,
}

/// 에이전트가 이 서버에 명령을 보낼 때 언제 묻는가(설정 `agent_approval`).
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
#[serde(rename_all = "lowercase")]
pub enum RemoteAgentApproval {
    #[default]
    Ask,
    Saved,
    Session,
    Never,
}

impl RemoteAgentApproval {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Saved => "saved",
            Self::Session => "session",
            Self::Never => "never",
        }
    }
}

/// 서버의 에이전트 칸(24-ssh-commands-plan.md 「서버 목록의 새 칸」). 읽지 못한 값은 엄한 쪽으로 읽은 것이다.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccess {
    pub production: bool,
    /// 에이전트에게 이름을 보이고 명령을 받는다.
    pub agent: bool,
    pub agent_approval: RemoteAgentApproval,
    /// 명령을 보낼 때의 연결 시간 제한(`30s` · `5m` · `1h`). 없으면 기본값이다(26-ssh-connect-plan.md 「연결 시간 제한」).
    #[serde(default)]
    pub connect_timeout: Option<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSetAccessParams {
    /// 항목 이름.
    pub name: String,
    pub access: RemoteAccess,
}

/// 원격 호스트 하나(`remote.hosts.list`).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostInfo {
    /// 항목 이름(별명 또는 `~/.ssh/config` 의 호스트 이름). `remote.*` 는 이것으로 고른다.
    pub name: String,
    /// ssh 목적지.
    pub host: String,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub source: RemoteHostSource,
    /// 기억한 머신 id(처음 붙은 뒤).
    pub machine: Option<String>,
    pub status: RemoteStatus,
    pub last_link: Option<RemoteLastLink>,
    /// 지금 링크가 무엇으로 붙었나(붙어 있을 때만 — 18-m7-plan M7-24 ④).
    #[serde(default)]
    pub via: Option<RemoteVia>,
    /// 마지막(또는 지금) 붙기에서 직접 연결을 해 보았나(18-m7-plan M7-30). 진단 칸이 해 보지 않은 「직접 연결」 을 ✓ 로 보이지
    /// 않게 — 아는 직접 연결 주소가 없으면 QUIC 없이 SSH 로 바로 간다(M7-24 리뷰 F3).
    #[serde(default)]
    pub direct_tried: bool,
    /// 마지막(또는 지금) 붙기에서 직접 연결 링크가 섰나 — 선 뒤에 실패해도(링크 닫힘 · 이미 붙은 머신) 참이다. 진단 칸이 그
    /// 붙기에서 거치지 않은 SSH 단계를 ✓ 로 보이지 않게(18-m7-plan M7-30 리뷰 F1).
    #[serde(default)]
    pub direct_stood: bool,
    /// 이 호스트의 링크를 쥔 에이전트 세션 수(다른 머신을 겨눈 MCP 호출 — 18-m7-plan M7-29). 창이 모두 닫혀도 이것이 0 이 아니면
    /// 링크가 남는다 — 원격 호스트 패널이 「에이전트 세션이 쓰는 중」 으로 보인다.
    #[serde(default)]
    pub agent_sessions: u32,
    /// 이 호스트의 링크를 쥔 **다른 창** 수 — 목록을 부른 창은 빼고, 창(웹뷰 label)마다 하나로 센다. 한 창이 문서 링크 ·
    /// 포워딩 · 체크아웃 추가 다이얼로그를 함께 쥐어도 하나다. 창을 모르는 쓰기(원격 기기 · 시험)는 쓰기마다 하나로 센다. 에이전트
    /// 세션은 따로 센다(`agent_sessions`). 웰컴의 [끊기] 가 다른 창이 쓰는 링크면 먼저 묻는다(V1 실기 1회차 후속 A). 목록을 읽을
    /// 때의 수다(이 수만 바뀌어서는 `remote.status` 를 내지 않는다).
    #[serde(default)]
    pub other_windows: u32,
    /// 직접 연결의 포트(해 보지 않으면 `null`).
    #[serde(default)]
    pub direct_port: Option<u16>,
    /// SSH 로 붙을 수 있는가(`false` 면 직접 연결만 — 코드로 페어링한 수동 배치 Relay).
    pub ssh: bool,
    /// `~/.ssh/config` 에만 있는 호스트는 기본값이다 — 명령을 보내려면 전역 설정에 저장한다.
    #[serde(default)]
    pub access: RemoteAccess,
}

/// 링크가 무엇으로 붙었나. 사람에게 보인다 — 직접 연결이 안 되어 SSH 로 떨어졌으면 `ssh` 다.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteVia {
    /// QUIC + Noise(같은 LAN · tailnet).
    Direct,
    /// SSH(`pitwall-relay proxy` 의 stdio).
    Ssh,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostList {
    pub hosts: Vec<RemoteHostInfo>,
    /// 읽지 못한 설정 항목 등(사람이 읽을 영어 문장).
    pub warnings: Vec<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostParams {
    /// 항목 이름.
    pub name: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTrustMachineParams {
    pub name: String,
    /// 사람이 본 새 머신 id(`machineChanged` 의 `found`). 그사이 다른 id 가 왔으면 거절한다.
    pub machine: String,
}

/// 가벼운 상태 확인(`ssh -O check`).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostCheck {
    /// 사람의 ControlMaster 가 떠 있는가. 마스터 설정이 없으면(확인할 수 없음) `null` — 그때는 `lastLink` 를 본다.
    pub master: Option<bool>,
    pub last_link: Option<RemoteLastLink>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteLogLevel {
    Info,
    /// 붙기는 됐지만 사람이 알아야 할 것(직접 연결이 다른 머신에 닿아 SSH 로 떨어짐 등).
    Warn,
    Error,
}

/// 연결 로그 한 줄(18-m7-plan M7-08 ④). 비밀(askpass 답)은 남지 않는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogEntry {
    /// 유닉스 시각(ms).
    #[specta(type = pw_rpc::JsNumber)]
    pub at: i64,
    pub stage: Option<RemoteStage>,
    pub level: RemoteLogLevel,
    /// 영어 원문(ssh stderr 의 끝부분 포함 — 제어 · 양방향 글자 제거).
    pub text: String,
}

/// `remote.status` 이벤트.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatusChanged {
    pub name: String,
    pub status: RemoteStatus,
    /// 붙어 있으면 무엇으로 붙었나.
    #[serde(default)]
    pub via: Option<RemoteVia>,
    /// 마지막(또는 지금) 붙기에서 직접 연결을 해 보았나([`RemoteHostInfo::direct_tried`]).
    #[serde(default)]
    pub direct_tried: bool,
    /// 마지막(또는 지금) 붙기에서 직접 연결 링크가 섰나([`RemoteHostInfo::direct_stood`]).
    #[serde(default)]
    pub direct_stood: bool,
    /// 링크를 쥔 에이전트 세션 수([`RemoteHostInfo::agent_sessions`]). 이 수만 바뀌어도 같은 상태로 한 번 더 온다.
    #[serde(default)]
    pub agent_sessions: u32,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemotePromptAnswerParams {
    #[specta(type = pw_rpc::JsNumber)]
    pub prompt_id: u64,
    pub answer: pw_git::write::GitPromptAnswer,
}

/// 떠 있는 옛 판 Relay 데몬 하나(18-m7-plan M7-07b ② — 사람이 본 그대로). 이 값 그대로 `remote.stopOld` 에 실어 보낸다 — 그사이
/// pid · 실행 · 터미널 · 붙은 링크 수가 바뀌었으면 끝내지 않는다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOldRelay {
    /// 원격 바이너리 이름(`pitwall-relay-{채널}-{판}`).
    pub file: String,
    /// 이름에서 읽은 판(읽지 못하면 `null`).
    pub version: Option<String>,
    pub channel: Option<String>,
    pub pid: u32,
    pub runs: u32,
    pub terminals: u32,
    /// 그 데몬에 붙은 링크 수(아직 옛 판인 다른 Desktop). 0 보다 크면 끝낼 때 그 연결도 끊긴다(M7-07 리뷰 R2).
    pub links: u32,
}

/// 답하지 않는 옛 판 Relay(데몬이 있는지 모른다 — `status` 가 3 이 아닌 오류). 끝내기 단추가 없다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSilentRelay {
    pub file: String,
    pub version: Option<String>,
}

/// 원격의 `~/.local/bin/pitwall`(메인 판정 M7-P12 — 사람이 고를 때만 둔다).
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Default,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteCommandLink {
    /// 없다.
    #[default]
    Absent,
    /// Relay 가 둔 링크(이 판으로 — 판이 바뀌면 붙을 때 옮긴다).
    Linked,
    /// 사람의 다른 파일 · 링크 — 건드리지 않는다.
    Other,
}

/// 붙은 뒤 본 원격 Relay 들(`remote.relays` — 붙을 때마다 조사 → 링크 옮기기 → 정리가 한 번 돈다).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRelays {
    /// 조사한 링크의 머신 id(증명된 것). `remote.stopOld` · `remote.linkCommand` 는 이 머신에만 간다.
    pub machine: String,
    pub old: Vec<RemoteOldRelay>,
    pub silent: Vec<RemoteSilentRelay>,
    pub command: RemoteCommandLink,
    /// 이번 정리에서 지운 옛 판 바이너리 이름.
    pub removed: Vec<String>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStopOldParams {
    pub name: String,
    /// 사람이 본 머신(`RemoteRelays::machine`). 그 호스트가 지금 다른 머신에 붙어 있으면 거절한다.
    pub machine: String,
    /// 사람이 본 그 데몬(`RemoteRelays::old` 의 하나 그대로).
    pub seen: RemoteOldRelay,
}

/// [옛 판 끝내기] 의 결과.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RemoteStopOutcome {
    /// 끝났다.
    Stopped,
    /// SIGTERM 은 보냈고 20초 안에 끝나지 않았다(실행 트리를 끝내는 중일 수 있다).
    Stopping,
    /// 사람이 본 뒤 바뀌었다 — 보내지 않았다. `now` 를 다시 보이고 다시 묻는다.
    Changed { now: RemoteOldRelay },
    /// 이미 없다.
    Gone,
    /// 답하지 않아 있는지 모른다 — 보내지 않았다.
    NoAnswer,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLinkCommandParams {
    pub name: String,
    /// 사람이 본 머신(`RemoteRelays::machine`).
    pub machine: String,
    /// 켜기(이 판 바이너리로 링크) · 끄기(Relay 의 링크를 걷음).
    pub on: bool,
}

/// `remote.relays` 이벤트(그 호스트의 `remote.relays` 가 바뀌었다 — 다시 읽는다).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRelaysChanged {
    pub name: String,
}

/// 포트 포워딩이 어디서 왔나(18-m7-plan M7-22 ①).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteForwardOrigin {
    /// 원격 호스트 설정의 `[[remote_hosts.port_forwards]]` — 붙을 때 연다.
    Settings,
    /// 실행 탭 포트의 「로컬로 포워딩」 — 연 창이 쥐는 동안(그 실행이 사는 동안).
    Run,
}

/// 포워딩을 열지 못한 까닭의 종류.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteForwardFailureKind {
    /// 설정의 `local_host` 가 루프백이 아니다 — 열지 않는다(결정 M7-D12).
    NotLoopback,
    /// 이 컴퓨터에서 그 로컬 포트를 이미 누가 쓴다.
    PortInUse,
    /// 그 로컬 포트를 이 컴퓨터의 포워딩이 방금 놓았고 OS 가 아직 쥐고 있다(끝난 연결의 `TIME_WAIT` — 19-v1-plan V1-32). 잠시 뒤
    /// 다시 열 수 있다.
    PortRecentlyUsed,
    /// 그 밖의 듣기 실패.
    Bind,
}

/// 포워딩을 열지 못한 까닭.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForwardFailure {
    pub kind: RemoteForwardFailureKind,
    /// 영어 원문.
    pub message: String,
}

/// 포워딩의 지금 상태.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum RemoteForwardState {
    /// 로컬 루프백에서 듣는다.
    Listening,
    /// 열지 못했다(설정의 포워딩 — 실행 탭의 포워딩은 열지 못하면 목록에 남지 않고 오류로 끝난다).
    Failed { error: RemoteForwardFailure },
}

/// 포트 포워딩 하나(`remote.forwards.list` 의 줄).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForward {
    /// 이 앱이 사는 동안 유일한 번호(`remote.forward.close`).
    #[specta(type = pw_rpc::JsNumber)]
    pub id: u64,
    /// 원격 호스트 이름.
    pub name: String,
    pub origin: RemoteForwardOrigin,
    /// 듣는 로컬 주소(설정 그대로 — 열지 못했으면 루프백이 아닐 수 있다).
    pub local_host: String,
    /// 듣는 로컬 포트(OS 가 고른 포트면 고른 값).
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub state: RemoteForwardState,
    /// 이 포워딩이 이은 연결 수(연 뒤로 모두 — 끝난 것도 센다, 상한을 넘어 곧 닫은 것은 빼고 — 19-v1-plan V1-07).
    #[specta(type = pw_rpc::JsNumber)]
    pub connections: u64,
    /// 그 연결들이 두 방향으로 옮긴 바이트(로컬 → 원격 + 원격 → 로컬). 목록을 읽을 때의 값이고, 이벤트는 연결이 열리고 닫힐
    /// 때만 낸다 — 한 연결이 도는 동안은 다시 읽어야 는다.
    #[specta(type = pw_rpc::JsNumber)]
    pub bytes: u64,
}

/// `remote.forwards` 이벤트 — 그 호스트의 포워딩 목록이 바뀌었다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForwardsChanged {
    pub name: String,
    pub forwards: Vec<RemoteForward>,
}

/// `remote.forwards.list` 의 입력. `name` 이 없으면 모든 호스트.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForwardsParams {
    #[serde(default)]
    pub name: Option<String>,
}

/// `remote.forward.open` 의 입력 — 그 호스트의 `localhost:remotePort` 를 로컬로. `localPort` 가 없으면 같은 번호, `0` 이면 OS 가
/// 빈 포트를 고른다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForwardOpenParams {
    pub name: String,
    pub remote_port: u16,
    #[serde(default)]
    pub local_port: Option<u16>,
}

/// `remote.forward.close` 의 입력.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteForwardCloseParams {
    #[specta(type = pw_rpc::JsNumber)]
    pub id: u64,
}

/// 기기 화면(18-m7-plan M7-23 ③): 그 호스트가 지금 `machine` 에 붙어 있을 때만 그 Relay 의 `relay.*` 를 부른다.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDevicesParams {
    pub name: String,
    /// 사람이 본 머신(붙은 상태의 `machine`). 그 호스트가 지금 다른 머신에 붙어 있으면 부르지 않는다.
    pub machine: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteUnpairDeviceParams {
    pub name: String,
    pub machine: String,
    /// 해제할 기기 id(`relay.devices` 의 `device`).
    pub device: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairCodeParams {
    pub name: String,
    pub machine: String,
    /// 그 코드로 붙는 기기의 role.
    pub role: pw_rpc::Role,
    /// 그 기기의 이름(없으면 기기가 댄 이름).
    #[serde(default)]
    pub device_name: Option<String>,
}

/// 직접 연결 주소와 6자리 코드로 수동 배치 Relay 에 이 Desktop 을 페어링한다(18-m7-plan M7-24 · M7-23 판정 5).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairDirectParams {
    /// 호스트 이름 · IP(검색 결과에서 고르거나 사람이 친다).
    pub address: String,
    /// 직접 연결 포트(없으면 7420).
    #[serde(default)]
    pub port: Option<u16>,
    /// Relay 터미널(`pitwall-relay pair`) · 기기 칸에 보인 6자리 코드.
    pub code: String,
    /// 이 호스트 항목의 이름(설정 `[[remote_hosts]]` 의 `nickname`).
    pub nickname: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairDirectResult {
    /// 새 호스트 항목 이름.
    pub name: String,
    /// 증명된 머신 id(Relay 기기 키 지문 — 이 호스트에 기억했다).
    pub machine: String,
    /// 코드를 만든 사람이 고른 role.
    pub role: pw_rpc::Role,
}

/// 검색 결과 하나(18-m7-plan M7-24 ③).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDiscovered {
    pub source: RemoteDiscoverySource,
    /// 사람이 읽는 이름(Tailscale 기기 이름 · MagicDNS). LAN 광고는 이름을 싣지 않으므로 주소다.
    pub label: String,
    /// 붙을 주소(호스트 이름 · IP).
    pub address: String,
    pub port: u16,
    /// 그 주소에 직접 연결 받는 쪽이 있는가(QUIC 핸드셰이크만 본다 — 누구인지는 페어링 · 기억한 키가 판정한다).
    pub listening: bool,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum RemoteDiscoverySource {
    /// 로컬 Tailscale 의 기기 목록.
    Tailscale,
    /// LAN mDNS 광고.
    Lan,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDiscovery {
    pub found: Vec<RemoteDiscovered>,
    /// 검색하지 못한 까닭(Tailscale 이 없음 등 — 사람이 읽을 영어 문장).
    pub notes: Vec<String>,
}

/// 「이 머신에 상주시키기」(18-m7-plan M7-24 ⑤ — 사람이 고를 때만).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteResidentParams {
    pub name: String,
    pub machine: String,
    pub on: bool,
}

/// 그 머신의 이 판 Relay 가 상주인가(읽기만).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteResidentStatusParams {
    pub name: String,
    pub machine: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct RemoteResident {
    pub resident: bool,
}
