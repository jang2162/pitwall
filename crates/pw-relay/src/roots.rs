//! `roots` 밖은 프로젝트로 등록하지 않는다(18-m7-plan M7-04 ③ · 메인 판정 M7-P5 — 「Relay 가 노출하는 프로젝트 경로는
//! 화이트리스트」, 08). 레지스트리의 모든 등록이 지나는 `Registry::create` 가 심링크 · `..` 를 푼 실제 경로로 묻는다 — `roots` 안의
//! 심링크가 밖을 가리켜도 그 실제 경로는 밖이라 거절된다. `roots` 자체도 같은 규칙(`pw_core::registry::path::normalize`)으로 푼다.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use pw_core::registry::path::normalize;
use pw_core::registry::{RootPolicy, RootRefusal};

/// 정규화한 `roots`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Roots {
    allowed: Vec<PathBuf>,
}

impl Roots {
    /// `relay.toml` 의 `roots`. 절대 경로가 아닌 것은 버린다(설정 읽기가 이미 거절한다).
    pub fn new(roots: &[PathBuf]) -> Self {
        Self {
            allowed: roots.iter().filter_map(|r| normalize(r).ok()).collect(),
        }
    }

    pub fn allowed(&self) -> &[PathBuf] {
        &self.allowed
    }

    /// 정규화한 실제 경로 `real` 이 `roots` 중 하나와 같거나 그 아래인가(구성 요소 단위).
    pub fn allows(&self, real: &Path) -> bool {
        self.allowed.iter().any(|root| real.starts_with(root))
    }

    /// 받지 않은 까닭. `config` 는 그 머신의 `relay.toml`(안내에 짚는다).
    pub fn refusal(&self, config: Option<&Path>) -> RootRefusal {
        let empty = self.allowed.is_empty();
        RootRefusal {
            reason: if empty {
                "this machine allows no project folders yet — add one to `roots` in relay.toml on that machine".to_owned()
            } else {
                "outside the folders this machine allows — see `roots` in relay.toml on that machine".to_owned()
            },
            empty,
            config: config.map(Path::to_path_buf),
        }
    }

    /// 레지스트리에 넣는 판정(고정 — 파일을 다시 읽지 않는다).
    pub fn policy(self) -> RootPolicy {
        Arc::new(move |real: &Path| {
            if self.allows(real) {
                Ok(())
            } else {
                Err(self.refusal(None))
            }
        })
    }
}

/// 파일의 지금 모습(바뀌었는지 보는 데만 쓴다). 없으면 `None`.
fn stamp(path: &Path) -> Option<(Option<SystemTime>, u64)> {
    std::fs::metadata(path)
        .ok()
        .map(|m| (m.modified().ok(), m.len()))
}

/// `relay.toml` 을 따라가는 판정(18-m7-plan M7-06 ⑦ — 실기 F-2). 데몬이 뜰 때 읽은 `initial` 로 시작하고, **판정을 부를 때마다
/// 파일의 수정 시각 · 크기를 보고 바뀌었으면 다시 읽는다** — 사람이 그 머신에서 `roots` 를 고친 뒤 데몬을 다시 띄우지 않아도 다음
/// 「체크아웃 추가」 가 새 목록을 본다. 파일 감시 대신 이 길을 고른 까닭: 판정은 등록(`Registry::create`)과 목록 거르기에서만 쓰이므로
/// 그때 보면 늦지 않고, 감시 스레드 · 이벤트 순서(저장 직후 누른 [추가] 가 감시보다 먼저 오는 일)가 없다. 다시 읽기가 실패하면(틀린
/// 값) 앞의 목록을 그대로 쓰고 경고를 남긴다 — 고친 줄 모르는 경계로 넓히지 않는다(fail-closed). 거절에는 그 파일 경로를 싣는다.
pub fn followed_policy(config: PathBuf, home: Option<PathBuf>, initial: Roots) -> RootPolicy {
    let seen = Mutex::new((stamp(&config), initial));
    Arc::new(move |real: &Path| {
        let mut guard = seen.lock().unwrap_or_else(PoisonError::into_inner);
        let now = stamp(&config);
        if now != guard.0 {
            guard.0 = now;
            match crate::config::load(&config, home.as_deref()) {
                Ok(read) => {
                    let roots = Roots::new(&read.roots);
                    tracing::info!(target: "pw_relay", roots = ?roots.allowed(), "relay.toml changed; using its roots");
                    guard.1 = roots;
                }
                Err(e) => {
                    tracing::warn!(target: "pw_relay", %e, "relay.toml changed but cannot be read; keeping the roots it had")
                }
            }
        }
        if guard.1.allows(real) {
            Ok(())
        } else {
            Err(guard.1.refusal(Some(&config)))
        }
    })
}

#[cfg(test)]
mod tests {
    use pw_core::bus::EventBus;
    use pw_core::config::AppPaths;
    use pw_core::registry::{NewProject, Registry};

    use super::*;

    fn registry(dir: &Path, roots: &[PathBuf]) -> Registry {
        let registry = Registry::new(AppPaths::under(&dir.join("app")), None, EventBus::new(16));
        registry.set_root_policy(Roots::new(roots).policy());
        registry
    }

    fn create(registry: &Registry, root: &Path) -> Result<(), String> {
        registry
            .create(NewProject {
                root: root.to_path_buf(),
                ..NewProject::default()
            })
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// `roots` 안은 받고, 밖 · `roots` 안의 심링크로 밖을 가리키는 경로 · `..` 로 빠져나간 경로는 거절한다(18-m7-plan M7-04 시험 ①).
    #[test]
    fn only_folders_inside_the_roots_are_registered() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        for d in [
            allowed.join("app"),
            allowed.join("deep/er"),
            outside.clone(),
        ] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::os::unix::fs::symlink(&outside, allowed.join("escape")).unwrap();
        let registry = registry(dir.path(), std::slice::from_ref(&allowed));

        assert_eq!(create(&registry, &allowed.join("app")), Ok(()));
        assert_eq!(create(&registry, &allowed.join("deep/er")), Ok(()));
        for refused in [
            outside.clone(),
            allowed.join("escape"),
            allowed.join("../outside"),
            base.clone(),
        ] {
            let err = create(&registry, &refused).expect_err(&refused.display().to_string());
            assert!(err.contains("relay.toml"), "{err}");
        }
        // 접두 글자가 같은 이웃 폴더(`allowed-2`)는 안이 아니다.
        let sibling = base.join("allowed-2");
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(create(&registry, &sibling).is_err());
        assert_eq!(registry.list().unwrap().len(), 2);
    }

    /// `roots` 가 심링크면 그 실제 경로가 뿌리다. `roots` 가 비면 아무것도 등록되지 않는다.
    #[test]
    fn roots_are_resolved_and_empty_roots_allow_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let real = base.join("real");
        std::fs::create_dir_all(real.join("p")).unwrap();
        std::os::unix::fs::symlink(&real, base.join("alias")).unwrap();
        let registry = registry(dir.path(), &[base.join("alias")]);
        assert_eq!(create(&registry, &real.join("p")), Ok(()));

        let empty = registry_at(dir.path(), "empty");
        let err = create(&empty, &real.join("p")).unwrap_err();
        assert!(err.contains("allows no project folders"), "{err}");
    }

    /// `roots` 를 좁히면 밖에 남은 프로젝트는 목록 · 찾기 · 경로 풀기에서 숨고(열 수 없다), 숨긴 것으로 보인다. 다시 넓히면 보인다
    /// (M7-04 리뷰 권고 5 — 18-m7-plan M7-12 이월).
    #[test]
    fn narrowing_the_roots_hides_projects_left_outside() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let (kept, left) = (base.join("a/kept"), base.join("b/left"));
        for d in [&kept, &left] {
            std::fs::create_dir_all(d).unwrap();
        }
        let registry = registry(dir.path(), &[base.join("a"), base.join("b")]);
        create(&registry, &kept).unwrap();
        create(&registry, &left).unwrap();
        let left_id = registry.resolve(&left).unwrap().unwrap().project.id;
        registry.recent(10).unwrap();
        registry.mark_opened(&left_id).unwrap();

        registry.set_root_policy(Roots::new(&[base.join("a")]).policy());
        let names: Vec<String> = registry
            .list()
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, ["kept"]);
        assert!(registry.get(&left_id).is_err());
        assert!(registry.resolve(&left).unwrap().is_none());
        assert!(registry.recent(10).unwrap().is_empty());
        let hidden: Vec<String> = registry
            .hidden_by_root_policy()
            .unwrap()
            .into_iter()
            .map(|p| p.id)
            .collect();
        assert_eq!(hidden, std::slice::from_ref(&left_id));

        registry.set_root_policy(Roots::new(std::slice::from_ref(&base)).policy());
        assert_eq!(registry.list().unwrap().len(), 2);
        assert!(registry.get(&left_id).is_ok());
    }

    /// 실기 F-2: 데몬이 뜬 뒤 그 머신에서 `relay.toml` 의 `roots` 를 고치면 다시 띄우지 않아도 다음 등록이 새 목록을 본다. 거절에는
    /// 그 파일 자리를 싣는다(화면이 「그 머신의 relay.toml 에 넣으라」 고 짚는다). 틀린 값으로 고치면 앞의 목록을 그대로 쓴다.
    #[test]
    fn the_roots_follow_relay_toml_without_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let (a, b) = (base.join("a/app"), base.join("b/app"));
        for d in [&a, &b] {
            std::fs::create_dir_all(d).unwrap();
        }
        let config = base.join("relay.toml");
        // 처음 설치한 Relay — 파일이 없다.
        let registry = Registry::new(AppPaths::under(&base.join("app")), None, EventBus::new(16));
        registry.set_root_policy(followed_policy(config.clone(), None, Roots::new(&[])));
        let refused = registry
            .create(NewProject {
                root: a.clone(),
                ..NewProject::default()
            })
            .unwrap_err();
        match refused {
            pw_core::registry::RegistryError::OutsideRoots { refusal, .. } => {
                assert!(refusal.empty);
                assert_eq!(refusal.config.as_deref(), Some(config.as_path()));
            }
            other => panic!("{other:?}"),
        }

        std::fs::write(&config, format!("roots = [{:?}]\n", base.join("a"))).unwrap();
        assert_eq!(create(&registry, &a), Ok(()));
        assert!(create(&registry, &b).is_err());

        // 틀린 값 — 앞의 목록(`a`)을 그대로 쓴다(넓히지도 비우지도 않는다).
        std::fs::write(&config, "roots = \"not a list\"\n").unwrap();
        assert!(create(&registry, &b).is_err());
        assert_eq!(registry.list().unwrap().len(), 1);

        std::fs::write(
            &config,
            format!("roots = [{:?}, {:?}]\n", base.join("a"), base.join("b")),
        )
        .unwrap();
        assert_eq!(create(&registry, &b), Ok(()));
    }

    fn registry_at(dir: &Path, name: &str) -> Registry {
        let registry = Registry::new(AppPaths::under(&dir.join(name)), None, EventBus::new(16));
        registry.set_root_policy(Roots::new(&[]).policy());
        registry
    }
}
