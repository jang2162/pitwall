//! 검토 대기(19-v1-plan V1-28 S1 판정 A — 받기 전에 사람이 확인한다).
//!
//! - 다른 기기에서 바뀌어 온 값 가운데 이 기기에서 무엇을 실행하거나 어디에 닿거나 무엇을 승인할지 정하는 것은 쓰지 않고 여기 둔다:
//!   설정 키 표의 `SyncedWithReview` 줄과 표 밖의 몇 자리(`crate::merge::reviewed`)는 **키 단위**로, 실행 구성 · DB 연결
//!   파일(`crate::targets::FileKind::Reviewed`)은 **파일째**로. 같은 동기화의 다른 키는 그대로 쓴다 — 검토 대기가 나머지를 막지
//!   않는다. 보낼 때는 이 기기 값을 그대로 보낸다.
//! - 자리는 `$DATA/sync/pending.json`(유닉스는 0600 — 받은 값에 명령 · 주소가 든다). 시한은 없다: 사람이 받거나 버리기 전에는
//!   영원히 쓰지 않는다. 앱 시작 동기화도 같다.
//! - 들고 있는 동안: 이 기기 값이 그대로면 받지도 보내지도 않는다(기준은 이미 받은 값이라, 보내면 다른 기기의 바뀜을 되돌린다).
//!   받은 값이 또 바뀌면 최신 것으로 바꾸고 `changed` 를 세운다. 받은 값이 이 기기 값으로 돌아오면 저절로 풀린다. 사람이 그 사이
//!   이 기기 값을 고치면 검토 대기가 아니라 이 기기의 바뀜이다(다음 동기화가 보낸다 — 다른 기기가 또 바꿨으면 충돌).
//! - **받기**: 받은 값을 이 기기 파일에 쓴다(그 자리의 값이 둘 때 그대로일 때만). 기준 커밋은 이미 받은 값을 담고 있어 다음
//!   동기화가 충돌 없이 맞는다. **버리기**: 이 기기 값을 그대로 두고 검토 대기에서 뺀다 — 다음 동기화는 이 기기 값이 기준과
//!   다르고 저장소는 기준 그대로라 이 기기 값을 보낸다(버린 값이 되돌아오지 않는다).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::merge::{self, KeyPath};

/// 검토 대기 파일(`$DATA/sync/pending.json`).
pub const PENDING_FILE: &str = "pending.json";

/// 검토 대기 하나(디스크 꼴).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    /// `$CONFIG` 기준 경로.
    pub file: String,
    /// 키. `None` 이면 파일째.
    pub key: Option<KeyPath>,
    /// 둘 때의 이 기기 값(키면 TOML 값 글, 파일이면 내용). 없으면 `None`.
    pub local: Option<String>,
    /// 받은 값(같은 꼴).
    pub remote: Option<String>,
    /// 받은 값을 보낸 기기(그 커밋의 `Pitwall-Device` 꼬리말 — 다른 기기가 적은 글이다).
    pub from: Option<String>,
    /// 받은 값의 커밋 시각(유닉스 밀리초).
    pub at: u64,
    /// 검토 대기 동안 받은 값이 또 바뀌었다.
    pub changed: bool,
    /// 사람이 버린 버전을 다른 기기가 또 바꿔 다시 묻는다 — 검토하는 동안 바뀐 것(`changed`)과 다르다(V1 실기 3회차 O-21: 버린
    /// 뒤 다시 물을 때도 「검토하는 동안 또 바뀌었다」 가 나왔다). 둘이 함께 서지 않는다.
    #[serde(default)]
    pub reasked: bool,
    /// 이 기기에 값이 없을 때 사람이 버렸다 — 저장소의 그 값은 지우지 않고 이 기기에만 쓰지 않는다. 받은 값(`remote`)이 이
    /// 버전 그대로인 동안 다시 묻지도, 이 기기의 없음을 보내지도 않는다. 받은 값이 또 바뀌면 다시 검토 대기가 된다(델타 리뷰 2
    /// F2 — 코디네이터 판정: 버리기는 「이 기기에 쓰지 않기」 이지 「다른 기기에서 지우기」 가 아니다).
    #[serde(default)]
    pub rejected: bool,
}

impl Pending {
    /// RPC 의 id(`<파일>#<점 키>`, 파일째면 `<파일>#`).
    pub fn id(&self) -> String {
        format!(
            "{}#{}",
            self.file,
            self.key.as_deref().map(merge::dotted).unwrap_or_default()
        )
    }
}

/// 검토 대기 하나(RPC 꼴 — 값은 글로만 싣는다. 그리기는 V1-30).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct SyncReviewItem {
    pub id: String,
    pub file: String,
    /// 점 키. `null` 이면 파일째(실행 구성 · DB 연결).
    pub key: Option<String>,
    /// 이 기기 값(TOML 글 또는 파일 내용). 없으면 `null`.
    pub local: Option<String>,
    /// 받은 값.
    pub remote: Option<String>,
    /// 보낸 기기의 이름(그 기기가 적은 글).
    pub from: Option<String>,
    /// 받은 값의 커밋 시각(유닉스 밀리초).
    #[specta(type = pw_rpc::JsNumber)]
    pub at: u64,
    /// 검토 대기 동안 받은 값이 또 바뀌었다.
    pub changed: bool,
    /// 버린 버전을 다른 기기가 또 바꿔 다시 묻는다(`changed` 와 함께 서지 않는다). 이 꼴은 `state.json` 의 마지막 결과로
    /// 디스크에도 남는다 — 이 칸이 없던 판의 파일을 읽게 기본값을 둔다.
    #[serde(default)]
    pub reasked: bool,
    /// 받으면 빠지는 이 기기의 비밀 이름 잎 수(받은 배열 안 표에 옮기지 못한 것 — 값 · 이름은 싣지 않는다).
    #[specta(type = pw_rpc::JsNumber)]
    #[serde(default)]
    pub secrets_dropped: u32,
}

impl From<&Pending> for SyncReviewItem {
    fn from(p: &Pending) -> Self {
        Self {
            id: p.id(),
            file: p.file.clone(),
            key: p.key.as_deref().map(merge::dotted),
            // 파일째 항목의 이 기기 값은 들 때의 파일 원문이다 — 비밀 이름 잎은 보이지 않는다(키 항목의 값은 병합이 이미 뺀
            // 잎의 글이다).
            local: match (
                &p.key,
                crate::targets::classify(&p.file, Default::default()),
            ) {
                (None, Some(kind)) => p.local.as_deref().map(|t| merge::without_secrets(kind, t)),
                _ => p.local.clone(),
            },
            remote: p.remote.clone(),
            from: p.from.clone(),
            at: p.at,
            changed: p.changed,
            reasked: p.reasked,
            secrets_dropped: 0,
        }
    }
}

/// 검토 대기를 읽는다. 없으면 빈 목록이다. **있는데 읽지 못하면 오류다** — 빈 목록으로 보면 들고 있던 값이 「이 기기의 바뀜」
/// 으로 보내져 사람이 버리지 않은 것을 버린 꼴이 된다(델타 리뷰 2 F4). 부르는 쪽은 동기화를 멈추고 까닭과 경로를 보인다.
pub fn load(dir: &Path) -> Result<Vec<Pending>, String> {
    let path = dir.join(PENDING_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
            format!(
                "{} cannot be read ({}); nothing was synced so the settings waiting for review are not lost — \
                 fix or remove that file",
                path.display(),
                json_error(&e)
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

/// JSON 오류를 위치와 종류로만 — `serde_json` 의 글은 틀린 값(`invalid type: string "…"`)을 실을 수 있고, 이 파일은 이 기기의
/// 값을 담는다(리뷰 F1).
pub fn json_error(e: &serde_json::Error) -> String {
    let kind = match e.classify() {
        serde_json::error::Category::Io => "cannot read",
        serde_json::error::Category::Syntax => "not valid JSON",
        serde_json::error::Category::Data => "unexpected content",
        serde_json::error::Category::Eof => "ends early",
    };
    format!("{kind} at line {}, column {}", e.line(), e.column())
}

/// 사람에게 보일 검토 대기(이 기기에 없던 값을 버린 것은 빼고).
pub fn visible(pending: &[Pending]) -> impl Iterator<Item = &Pending> {
    pending.iter().filter(|p| !p.rejected)
}

/// 검토 대기를 쓴다(임시 파일 + rename, 유닉스는 0600).
pub fn save(dir: &Path, pending: &[Pending]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join(PENDING_FILE);
    let tmp = dir.join(format!(".{PENDING_FILE}.{}.tmp", std::process::id()));
    let bytes = serde_json::to_vec_pretty(pending).map_err(|e| e.to_string())?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let write = || -> std::io::Result<()> {
        use std::io::Write as _;
        let mut file = options.open(&tmp)?;
        #[cfg(unix)]
        file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        file.write_all(&bytes)?;
        file.sync_all()
    };
    write().map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("{}: {e}", path.display()))
}

/// 동기화가 새로 만든 검토 대기 `held` 를 앞 목록 `before` 와 견준다: 받은 값이 같으면 앞 것(보낸 기기 · 시각 · `changed`)을
/// 그대로, 달라졌으면 최신 것으로 바꾸고 `changed` 를 세운다 — 앞 것이 버린 버전이었으면 `changed` 대신 `reasked`(다시 묻는다).
pub fn carry(before: &[Pending], held: Vec<Pending>) -> Vec<Pending> {
    held.into_iter()
        .map(|mut new| {
            match before
                .iter()
                .find(|old| old.file == new.file && old.key == new.key)
            {
                // 같은 버전이면 앞 것 그대로(버린 표지 · 보낸 기기 · 때 · `changed`).
                Some(old) if old.remote == new.remote => old.clone(),
                // 받은 값이 또 바뀌었다 — 버린 것이었어도 다시 묻는다. 버린 것이었으면 검토하는 동안 바뀐 것이 아니다.
                Some(old) => {
                    new.changed = !old.rejected;
                    new.reasked = old.rejected;
                    new.rejected = false;
                    new
                }
                None => new,
            }
        })
        .collect()
}
