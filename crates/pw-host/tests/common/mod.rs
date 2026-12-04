//! 시험 도우미: 임시 폴더의 부품으로 조립한 Host. 사람의 키체인 · 설정 · 「Shell 명령」 대상을 건드리지 않는다.

#![allow(dead_code, reason = "each test binary uses a part of the helpers")]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use pw_core::config::AppPaths;
use pw_host::{Assembled, CliParts, HostParts, SecretStore};
use serde_json::{Value, json};

/// `dir` 아래 앱 폴더로, 주어진 비밀 저장소와 런타임 핸들로 조립한다.
pub fn assemble(
    dir: &Path,
    secrets: Arc<dyn SecretStore>,
    tokio: tokio::runtime::Handle,
) -> Assembled {
    pw_host::assemble(parts(dir, secrets, tokio))
}

/// [`assemble`] 과 같되 창 label 이 `settings` 이면 설정 창이다(`config.set` · 도구 설치의 창 판정을 보는 시험).
pub fn assemble_with_settings_window(
    dir: &Path,
    secrets: Arc<dyn SecretStore>,
    tokio: tokio::runtime::Handle,
) -> Assembled {
    let mut parts = parts(dir, secrets, tokio);
    parts.settings_window = Arc::new(|label: &str| label == "settings");
    pw_host::assemble(parts)
}

/// [`assemble`] 과 같되 Relay 의 Host(`pw_host::assemble_relay`).
pub fn assemble_relay(
    dir: &Path,
    secrets: Arc<dyn SecretStore>,
    tokio: tokio::runtime::Handle,
) -> Assembled {
    pw_host::assemble_relay(parts(dir, secrets, tokio))
}

fn parts(dir: &Path, secrets: Arc<dyn SecretStore>, tokio: tokio::runtime::Handle) -> HostParts {
    HostParts {
        id: "local".into(),
        paths: AppPaths::under(dir),
        diagnostics: Arc::new(pw_diag::Diagnostics::new(dir.join("logs"), "0.0.0")),
        extensions: Arc::new(pw_ext::Registry::default()),
        i18n: Arc::new(pw_i18n::I18n::new(pw_i18n::Catalog::default(), Vec::new())),
        fs: Arc::new(pw_fs::Fs::new()),
        askpass: pw_git::write::Askpass::default(),
        open_requests: pw_core::open::OpenRequests::default(),
        mcp_sessions: pw_mcp::sessions::Sessions::default(),
        secrets,
        db_drivers: pw_host::db::drivers(),
        cli: CliParts {
            target: Err("not in tests".into()),
            app: Err("not in tests".into()),
            source: pw_open_with::cli::CliSource::Ok,
        },
        settings_window: Arc::new(|_: &str| false),
        tokio,
    }
}

/// 응답 하나를 기다린다(사이의 알림은 건너뛴다). 성공이면 `Ok(result)`, 오류면 `Err(error)`. 건너뛰는 알림에는 스트림 조각
/// (`stream.chunk`)도 든다 — 출력을 받아야 하는 스트림이 열려 있는 동안에는 쓰지 않는다(19-v1-plan V1-36).
pub async fn call(
    connection: &mut pw_core::Connection,
    id: i64,
    method: &str,
    params: Value,
) -> Result<Value, Value> {
    connection
        .sink
        .send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(20), connection.source.recv())
            .await
            .unwrap_or_else(|_| panic!("{method}: no reply"))
            .expect("connection closed");
        if frame["id"] == json!(id) {
            return match frame.get("error") {
                Some(error) => Err(error.clone()),
                None => Ok(frame["result"].clone()),
            };
        }
    }
}

/// 시험 Host(앱 폴더 `dir`)의 터미널이 띄울 셸을 사람의 시작 파일을 읽지 않는 `sh` 로 둔다(전역 `[terminal] shell`,
/// 19-v1-plan V1-33). 기본 셸(`$SHELL -l`)은 이 기기 사람의 `~/.zshrc` 를 읽는다 — oh-my-zsh 의 업데이트 질문이 첫 입력 글자를
/// 먹어 링크 터미널 시험이 실패했다. `sh -c` 는 시작 파일을 읽지 않고, `ENV`(대화형 sh 가 읽는 파일)를 걷은 뒤 대화형 `sh` 로 바뀐다.
/// 조립하기 전에 부른다.
#[cfg(unix)]
pub fn quiet_shell(dir: &Path) {
    let config = dir.join("config");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("settings.toml"),
        "[terminal]\nshell = [\"/bin/sh\", \"-c\", \"unset ENV BASH_ENV; exec /bin/sh -i\"]\n",
    )
    .unwrap();
}
