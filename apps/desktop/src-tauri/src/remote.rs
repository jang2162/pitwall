//! 원격 호스트의 SSH 백엔드를 앱에 붙인다(18-m7-plan M7-08). 관리자(`pw_remote::RemoteHosts`)는 Host 조립이 만들고, 앱은 주
//! 인스턴스가 된 뒤(setup) 이것을 부른다:
//!
//! - **기기 키**: OS 키체인의 `KeychainKeyStore::for_instance(<단일 인스턴스 키>)` — 다른 `$DATA` · 다른 워크트리의 앱과 키를
//!   나누지 않는다(M7-03 이 남긴 자리). 처음 붙을 때 읽는다.
//! - **판**: `pw_remote::ssh::versions()` — 워크스페이스 판과 빌드에 박은 릴리스 채널(`PITWALL_RELEASE_CHANNEL`, release.yml 의
//!   build 잡). Relay 와 같은 값이라 원격 파일 이름 · 핸드셰이크가 맞는다.
//! - **질문**: ssh 의 호스트 키 확인 · 암호는 git 과 같은 askpass 소켓(D43)으로 `remote.prompts` 를 듣는 창에 간다.
//! - **받기**: `$CACHE/relay-dist/` 와 GitHub 릴리스(`HttpsFetch` — 서명 매니페스트로 검증, `pw_link::install`).

use std::sync::Arc;

use pw_core::config::AppPaths;
use pw_link::KeychainKeyStore;
use pw_link::install::HttpsFetch;
use pw_remote::RemoteHosts;
use pw_remote::ssh::{RemoteAskpass, SshBackend, SshParts};

/// 페어링 표에 남기는 이 기기의 이름(`[A-Za-z0-9._-]` — 원격의 `pitwall-relay pair` 가 받는 글자).
pub const DEVICE_NAME: &str = "pitwall-desktop";

/// 측정 번들의 문(cargo feature `perf-remote`, 18-m7-plan M7-26 메인 판정). 기본 · 출시 빌드에서 참이 되면
/// `scripts/perf-features.mjs`(`mise run lint`)가 실패한다.
const PERF_REMOTE: bool = cfg!(feature = "perf-remote");

/// 이 Desktop 의 기기 키를 둘 곳과 그 종류(`"keychain"` · `"memory"`). **측정 번들(`perf`)이 측정 모드(`measuring` —
/// `PITWALL_PERF_MARK`)로 뜬 때만** 메모리다 — 회마다 임시 `$DATA` 로 뜨는 측정 앱이 사람의 로그인 키체인에 항목을 남기거나(새 인스턴스
/// 키마다 하나) 빌드마다 바뀌는 서명 때문에 키체인 허용 창을 띄우지 않게. 둘 중 하나만으로는 키체인 그대로다.
fn device_keys(
    instance_key: &str,
    perf: bool,
    measuring: bool,
) -> (Arc<dyn pw_link::DeviceKeyStore>, &'static str) {
    if perf && measuring {
        (Arc::new(MemoryKeys::default()), "memory")
    } else {
        (
            Arc::new(KeychainKeyStore::for_instance(instance_key)),
            "keychain",
        )
    }
}

/// 프로세스 메모리에만 있는 기기 키(측정 번들 — [`device_keys`]). 처음 읽을 때 OS 난수로 만들고 같은 프로세스에서는 같은 키다. 앱이
/// 끝나면 사라지므로 원격의 페어링 표에는 회마다 새 키가 하나씩 남는다(측정 자리는 하네스가 지운다).
#[derive(Default)]
struct MemoryKeys {
    seed: std::sync::Mutex<Option<[u8; 32]>>,
}

impl pw_link::DeviceKeyStore for MemoryKeys {
    fn load_or_create(&self) -> Result<pw_link::DeviceKey, pw_link::device::KeyStoreError> {
        let mut seed = self
            .seed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if seed.is_none() {
            // `/dev/urandom` 을 직접 열면 Windows 에서 「경로를 찾을 수 없다」(os error 3)다 — OS 난수 API 를 쓴다.
            let mut fresh = [0u8; 32];
            getrandom::fill(&mut fresh)
                .map_err(|e| pw_link::device::KeyStoreError(e.to_string()))?;
            *seed = Some(fresh);
        }
        Ok(pw_link::DeviceKey::from_seed(
            seed.as_ref().expect("set above"),
        ))
    }
}

/// 관리자에 SSH 백엔드를 붙인다. 받기 클라이언트를 만들지 못하면 경고만 — 원격 호스트를 쓸 수 없을 뿐 앱은 뜬다.
pub fn attach(
    remote: &RemoteHosts,
    askpass: &pw_git::write::Askpass,
    paths: &AppPaths,
    instance_key: &str,
) {
    // 원격 Relay 가 청하는 DB 비밀은 이 Desktop 의 키체인(로컬과 같은 서비스, 계정에 머신 id — 18-m7-plan M7-12 ②)에서 답한다.
    remote.attach_secrets(Arc::new(pw_db::secret::KeyringStore::new()));
    let fetch = match HttpsFetch::new() {
        Ok(fetch) => fetch,
        Err(e) => {
            tracing::warn!(%e, "remote hosts disabled: cannot make the relay download client");
            return;
        }
    };
    remote.attach_backend(Arc::new(backend(
        remote,
        askpass,
        paths,
        instance_key,
        fetch,
    )));
}

/// 저장한 서버를 실행 관리자(명령 보내기)와 DB 터널에 붙인다(24-ssh-commands-plan.md). 암호와 호스트 키는 원격 호스트를 붙일 때와 같은 창에 묻는다.
pub fn attach_commands(
    runs: &pw_run::runs::Runs,
    db: &pw_db::DbSessions,
    remote: &RemoteHosts,
    askpass: &pw_git::write::Askpass,
    paths: AppPaths,
) {
    let askpass = RemoteAskpass::new(askpass.clone(), remote.prompts().clone());
    #[cfg(test)]
    let env = tests::ssh_env(&paths);
    let servers = pw_remote::ssh::commands::SavedServers::new(paths, Some(Arc::new(askpass)));
    #[cfg(test)]
    let servers = servers.with_env(env);
    let servers = Arc::new(servers);
    runs.attach_ssh(servers.clone());
    db.attach_servers(servers);
}

fn backend(
    remote: &RemoteHosts,
    askpass: &pw_git::write::Askpass,
    paths: &AppPaths,
    instance_key: &str,
    fetch: HttpsFetch,
) -> SshBackend {
    let measuring = std::env::var_os(crate::perf::MARK_ENV).is_some();
    SshBackend::new(SshParts {
        keys: device_keys(instance_key, PERF_REMOTE, measuring).0,
        dist: paths.cache.join("relay-dist"),
        fetch: Arc::new(fetch),
        askpass: Some(Arc::new(RemoteAskpass::new(
            askpass.clone(),
            remote.prompts().clone(),
        ))),
        device_name: DEVICE_NAME.to_owned(),
        home: std::env::home_dir(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 시험의 ssh: 사람의 `~/.ssh` 와 ssh 에이전트를 모르고, `<설정 폴더>/test-bin/ssh` 가 있으면 그것을 쓴다.
    pub(super) fn ssh_env(paths: &AppPaths) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
        let real = std::env::var_os("PATH").unwrap_or_default();
        let path =
            std::iter::once(paths.config.join("test-bin")).chain(std::env::split_paths(&real));
        vec![
            ("PATH".into(), std::env::join_paths(path).unwrap()),
            ("HOME".into(), paths.config.clone().into()),
        ]
    }
    use pw_link::DeviceKeyStore as _;

    /// 메모리 기기 키는 측정 번들(feature)과 측정 모드(변수)가 **둘 다** 있을 때만이다 — 하나만으로는 키체인(18-m7-plan M7-26 메인
    /// 판정 ① · ③). 메모리 키는 같은 저장소에서 같고 저장소마다 다르며, 키체인을 부르지 않는다(사람의 키체인에 쓰지 않는다 — ⑤).
    #[test]
    fn only_the_perf_bundle_in_measurement_mode_keeps_the_device_key_in_memory() {
        assert_eq!(device_keys("k", true, true).1, "memory");
        assert_eq!(device_keys("k", true, false).1, "keychain");
        assert_eq!(device_keys("k", false, true).1, "keychain");
        assert_eq!(device_keys("k", false, false).1, "keychain");
        assert_eq!(PERF_REMOTE, cfg!(feature = "perf-remote"));
        let store = MemoryKeys::default();
        let a = store.load_or_create().unwrap().public();
        assert_eq!(store.load_or_create().unwrap().public(), a);
        assert_ne!(MemoryKeys::default().load_or_create().unwrap().public(), a);
        // 메모리 저장소의 길에는 키체인 호출이 없다(소스로 본다 — 실제로 부르면 사람의 키체인에 항목이 생긴다).
        let source = include_str!("remote.rs");
        let body = source
            .split("impl pw_link::DeviceKeyStore for MemoryKeys")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .unwrap();
        assert!(
            !body.contains("keyring") && !body.contains("Keychain"),
            "{body}"
        );
    }

    /// 앱의 Host 는 원격 호스트 관리자를 갖고, SSH 백엔드를 붙이면 목록을 읽을 수 있다(「쓸 수 없음」 경고가 사라진다). 키체인은
    /// 붙이기만 해서는 읽지 않는다 — 이 시험이 사람의 키체인을 건드리지 않는다.
    #[test]
    fn the_app_host_lists_remote_hosts_once_the_ssh_backend_is_attached() {
        let dir = tempfile::tempdir().unwrap();
        let (_host, _db, remote) = crate::local_host_parts(
            AppPaths::under(dir.path()),
            Arc::new(pw_diag::Diagnostics::new(dir.path().join("logs"), "0.0.0")),
            Arc::new(pw_ext::Registry::default()),
            Arc::new(pw_i18n::I18n::new(pw_i18n::Catalog::default(), Vec::new())),
            Arc::new(pw_fs::Fs::new()),
            pw_git::write::Askpass::default(),
            pw_core::open::OpenRequests::default(),
            pw_mcp::sessions::Sessions::default(),
        );
        let remote = remote.expect("the desktop host manages remote hosts");
        assert_eq!(remote.list().warnings.len(), 1);
        let paths = AppPaths::under(dir.path());
        remote.attach_backend(Arc::new(backend(
            &remote,
            &pw_git::write::Askpass::default(),
            &paths,
            "pitwall-test-instance",
            HttpsFetch::new().unwrap(),
        )));
        assert!(
            remote.list().warnings.is_empty(),
            "{:?}",
            remote.list().warnings
        );
        assert_eq!(
            pw_remote::ssh::versions().release_channel,
            pw_remote::ssh::RELEASE_CHANNEL
        );
    }
}
