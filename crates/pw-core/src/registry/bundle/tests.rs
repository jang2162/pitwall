//! 묶음 시험(18-m7-plan M7-10). 원격 없이 돈다 — 「다른 머신」 은 자기 `$DATA` 를 가진 두 번째 레지스트리를 [`LocalMachine`] 으로
//! 감싼 가짜 원격 Host 다(그 머신의 레지스트리 · 디스크를 읽는 길이 로컬과 같다). 저장소는 실제 `git` 으로 만든다.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use super::add::{
    AddMemberOutcome, AddMemberRejection, AddTo, BundleMachine, CheckoutFacts, LocalMachine,
    MachineFuture, RemoteMachines, add_member, count_files,
};
use super::*;
use crate::bus::{DEFAULT_CAPACITY, EventBus};
use crate::config::AppPaths;
use crate::registry::{NewProject, Project, path, state, store};

const MINI: &str = "SHA256:mini-fingerprint";
const PC: &str = "SHA256:pc-fingerprint";

/// 가짜 원격 머신: 그 머신의 레지스트리와 디스크. `large` 면 파일 수 확인이 늘 「많다」 다. `gate` 가 있으면 등록 직전에 다른 더하기가
/// 같은 자리에 올 때까지(최대 1초) 기다린다 — 두 더하기의 판정이 겹치게 한다.
struct FakeMachine {
    inner: LocalMachine,
    large: bool,
    gate: Option<Arc<tokio::sync::Barrier>>,
    registers: AtomicUsize,
    /// 설정 모드를 모르는 옛 Host 인 척한다(결정 D87).
    old_host: std::sync::atomic::AtomicBool,
}

impl BundleMachine for FakeMachine {
    fn inspect<'a>(&'a self, path: &'a str) -> MachineFuture<'a, CheckoutFacts> {
        self.inner.inspect(path)
    }
    fn project_root<'a>(&'a self, project_id: &'a str) -> MachineFuture<'a, Option<String>> {
        self.inner.project_root(project_id)
    }
    fn contained<'a>(
        &'a self,
        path: &'a str,
        commits: &'a [String],
    ) -> MachineFuture<'a, Vec<String>> {
        self.inner.contained(path, commits)
    }
    fn reaches_files<'a>(&'a self, path: &'a str, limit: u64) -> MachineFuture<'a, bool> {
        if self.large {
            Box::pin(async { Ok(true) })
        } else {
            self.inner.reaches_files(path, limit)
        }
    }
    fn register<'a>(
        &'a self,
        path: &'a str,
        mode: crate::registry::ConfigMode,
    ) -> MachineFuture<'a, super::add::Registered> {
        Box::pin(async move {
            self.registers.fetch_add(1, Ordering::SeqCst);
            if let Some(gate) = &self.gate {
                let _ = tokio::time::timeout(Duration::from_secs(1), gate.wait()).await;
            }
            let mut made = self.inner.register(path, mode).await?;
            // 설정 모드를 모르는 옛 Host 흉내 — 모드를 무시하고 기본으로 만들고 알리지 않는다.
            if self.old_host.load(Ordering::SeqCst) {
                self.inner.unregister(&made.project_id).await?;
                made = self
                    .inner
                    .register(path, crate::registry::ConfigMode::default())
                    .await?;
                made.config_mode = None;
            }
            Ok(made)
        })
    }
    fn unregister<'a>(&'a self, project_id: &'a str) -> MachineFuture<'a, ()> {
        self.inner.unregister(project_id)
    }
}

struct Remotes(HashMap<String, Arc<dyn BundleMachine>>);

impl RemoteMachines for Remotes {
    fn machine(&self, id: &str) -> Option<Arc<dyn BundleMachine>> {
        self.0.get(id).cloned()
    }
}

struct Fixture {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    /// Desktop(이 머신)의 레지스트리.
    desktop: Registry,
    /// 가짜 원격 머신 `MINI` · `PC` 의 레지스트리.
    mini: Registry,
    pc: Registry,
    fakes: HashMap<String, Arc<FakeMachine>>,
}

fn registry(dir: &Path) -> Registry {
    Registry::new(AppPaths::under(dir), None, EventBus::new(DEFAULT_CAPACITY))
}

impl Fixture {
    fn new() -> Self {
        Self::with(false, None)
    }

    fn with_large(large: bool) -> Self {
        Self::with(large, None)
    }

    fn with(large: bool, gate: Option<Arc<tokio::sync::Barrier>>) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = path::simplify(fs::canonicalize(tmp.path()).unwrap());
        let desktop = registry(&base.join("desktop-app"));
        let mini = registry(&base.join("mini-app"));
        let pc = registry(&base.join("pc-app"));
        let fake = |r: &Registry| {
            Arc::new(FakeMachine {
                inner: LocalMachine::new(r.clone()),
                large,
                gate: gate.clone(),
                registers: AtomicUsize::new(0),
                old_host: std::sync::atomic::AtomicBool::new(false),
            })
        };
        let fakes = HashMap::from([(MINI.to_owned(), fake(&mini)), (PC.to_owned(), fake(&pc))]);
        let f = Self {
            _tmp: tmp,
            base,
            desktop,
            mini,
            pc,
            fakes,
        };
        f.desktop.set_remote_machines(f.remotes());
        f
    }

    /// 다른 Desktop 레지스트리(같은 파일을 여는 다른 프로세스)에도 같은 원격 머신을 꽂는다.
    fn remotes(&self) -> Arc<Remotes> {
        Arc::new(Remotes(
            self.fakes
                .iter()
                .map(|(id, m)| (id.clone(), m.clone() as Arc<dyn BundleMachine>))
                .collect(),
        ))
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.base.join(rel)
    }

    /// `rel` 에 커밋 둘(`seed` 가 다르면 다른 역사)을 가진 저장소를 만든다.
    fn repo(&self, rel: &str, seed: &str) -> PathBuf {
        let dir = self.path(rel);
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        fs::write(dir.join("a.txt"), seed).unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", &format!("root {seed}")]);
        fs::write(dir.join("b.txt"), "second").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "second"]);
        dir
    }

    fn clone(&self, from: &Path, rel: &str, depth: Option<&str>) -> PathBuf {
        let dir = self.path(rel);
        let url = format!("file://{}", from.display());
        let mut args = vec!["clone", "-q"];
        if let Some(d) = depth {
            args.extend(["--depth", d]);
        }
        args.extend([url.as_str(), dir.to_str().unwrap()]);
        git(&self.base, &args);
        dir
    }

    fn project(&self, registry: &Registry, root: &Path) -> Project {
        registry
            .create(NewProject {
                root: root.to_path_buf(),
                ..NewProject::default()
            })
            .unwrap()
    }

    async fn add(&self, to: AddTo<'_>, machine: &str, path: &Path) -> AddMemberOutcome {
        add_member(&self.desktop, to, machine, path.to_str().unwrap(), false)
            .await
            .unwrap()
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=pitwall-test",
            "-c",
            "user.email=test@pitwall.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
            "-c",
            "protocol.file.allow=always",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git 실행 파일이 있어야 묶음 시험을 돌린다");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn added(outcome: AddMemberOutcome) -> ProjectBundle {
    match outcome {
        AddMemberOutcome::Added { bundle } => bundle,
        other => panic!("더해져야 한다: {other:?}"),
    }
}

fn rejection(outcome: AddMemberOutcome) -> AddMemberRejection {
    match outcome {
        AddMemberOutcome::Rejected { reason } => reason,
        other => panic!("거절돼야 한다: {other:?}"),
    }
}

// ① 공통 커밋이 없는 체크아웃은 더하지 않는다. 그 머신의 레지스트리에도 흔적이 없다.
#[tokio::test]
async fn a_checkout_without_a_common_commit_is_not_added() {
    let f = Fixture::new();
    let p = f.project(&f.desktop, &f.repo("local/app", "one"));
    let other = f.repo("mini/other", "two");

    let reason = rejection(f.add(AddTo::Bundle(&p.id), MINI, &other).await);
    assert_eq!(
        reason,
        AddMemberRejection::NoCommonCommit {
            machine: LOCAL_MACHINE.into()
        }
    );
    assert!(
        f.mini.list().unwrap().is_empty(),
        "거절된 더하기가 원격 레지스트리에 쓰면 안 된다"
    );
    let bundle = f.desktop.bundle(&p.id).unwrap();
    assert!(bundle.implicit);
    assert_eq!(bundle.members.len(), 1);
}

// ① 같은 역사의 클론은 더해지고, 암묵 묶음이 행 있는 묶음이 된다. 원격에 프로젝트가 없으면 그 머신에 만든다.
#[tokio::test]
async fn a_clone_with_common_history_is_added_and_registered_on_that_machine() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    // 원격에 커밋이 더 있어도(앞서 나간 쪽) 공통 커밋이 있다.
    fs::write(remote.join("c.txt"), "ahead").unwrap();
    git(&remote, &["add", "."]);
    git(&remote, &["commit", "-q", "-m", "ahead"]);

    let bundle = added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    assert!(!bundle.implicit);
    assert!(bundle.id.starts_with(BUNDLE_ID_PREFIX));
    assert_eq!(bundle.name, p.name);
    let registered = f.mini.list().unwrap();
    assert_eq!(registered.len(), 1);
    assert_eq!(
        bundle
            .members
            .iter()
            .map(|m| (m.machine.as_str(), m.project_id.as_str()))
            .collect::<Vec<_>>(),
        [
            (LOCAL_MACHINE, p.id.as_str()),
            (MINI, registered[0].id.as_str())
        ]
    );
    // 로컬 프로젝트 id 는 더는 묶음 id 가 아니고, 목록에 묶음 한 줄로 나온다.
    assert!(matches!(
        f.desktop.bundle(&p.id),
        Err(RegistryError::NotFound(_))
    ));
    assert_eq!(f.desktop.bundles().unwrap(), std::slice::from_ref(&bundle));
    assert_eq!(
        f.desktop.bundle_of(MINI, &registered[0].id).unwrap(),
        Some(bundle)
    );
}

// ① 얕은 클론: 깊이 안에 공통 조상이 있으면 더하고, 없으면 「모른다」 로 거절한다.
#[tokio::test]
async fn a_shallow_clone_is_judged_within_its_depth() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let shallow = f.clone(&local, "mini/app", Some("1"));
    added(f.add(AddTo::Bundle(&p.id), MINI, &shallow).await);

    let q = f.project(&f.desktop, &f.repo("local/other", "two"));
    let source = f.repo("src/third", "three");
    let unrelated = f.clone(&source, "mini/third", Some("1"));
    let reason = rejection(f.add(AddTo::Bundle(&q.id), MINI, &unrelated).await);
    assert_eq!(
        reason,
        AddMemberRejection::ShallowUnknown {
            machine: LOCAL_MACHINE.into()
        }
    );
}

// ①b 이미 멤버가 있는 머신의 두 번째 클론은 더하지 않는다 — 로컬 Host 로.
#[tokio::test]
async fn a_second_clone_on_the_local_machine_is_not_added() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let second = f.clone(&local, "local/app-copy", None);

    let reason = rejection(f.add(AddTo::Bundle(&p.id), LOCAL_MACHINE, &second).await);
    assert_eq!(
        reason,
        AddMemberRejection::SecondClone {
            member_project_id: p.id.clone()
        }
    );
    // 워크트리는 같은 클론이라 이미 그 멤버의 체크아웃으로 나온다.
    let wt = f.path("local/app-wt");
    git(&local, &["worktree", "add", "-q", wt.to_str().unwrap()]);
    let reason = rejection(f.add(AddTo::Bundle(&p.id), LOCAL_MACHINE, &wt).await);
    assert_eq!(
        reason,
        AddMemberRejection::AlreadyCheckout {
            member_project_id: p.id.clone()
        }
    );
    assert_eq!(
        f.desktop.list().unwrap().len(),
        1,
        "두 번째 클론을 등록하면 안 된다"
    );
}

// ①b 이미 멤버가 있는 머신의 두 번째 클론은 더하지 않는다 — 가짜 원격 Host 로.
#[tokio::test]
async fn a_second_clone_on_a_remote_machine_is_not_added() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let first = f.clone(&local, "mini/app", None);
    let bundle = added(f.add(AddTo::Bundle(&p.id), MINI, &first).await);
    let second = f.clone(&local, "mini/app-copy", None);

    let reason = rejection(f.add(AddTo::Bundle(&bundle.id), MINI, &second).await);
    let member = bundle.member(MINI).unwrap().project_id.clone();
    assert_eq!(
        reason,
        AddMemberRejection::SecondClone {
            member_project_id: member
        }
    );
    assert_eq!(f.mini.list().unwrap().len(), 1);
    assert_eq!(f.desktop.bundle(&bundle.id).unwrap(), bundle);
}

// ② 멤버 둘 이상인 묶음의 멤버는 다른 묶음에 들지 않는다. 멤버 하나뿐인 묶음의 멤버는 옮겨 온다.
#[tokio::test]
async fn a_member_of_a_bundle_with_two_members_does_not_join_another() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    let first = added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    let q = f.project(&f.desktop, &f.clone(&local, "local/app-2", None));

    let reason = rejection(f.add(AddTo::Bundle(&q.id), MINI, &remote).await);
    assert_eq!(
        reason,
        AddMemberRejection::InOtherBundle {
            bundle_id: first.id.clone()
        }
    );
    assert_eq!(f.desktop.bundle(&first.id).unwrap(), first);
    assert!(f.desktop.bundle(&q.id).unwrap().implicit);

    // 원격만인 묶음(멤버 하나)의 멤버는 옮겨 오고 그 묶음은 사라진다.
    let lone = f.clone(&local, "mini/lone", None);
    let s = f.project(&f.desktop, &f.clone(&local, "local/app-3", None));
    f.desktop.delete(&s.id).unwrap();
    let remote_only = added(f.add(AddTo::NewRemote, MINI, &lone).await);
    assert_eq!(remote_only.members.len(), 1);
    assert!(remote_only.local_project().is_none());
    let moved = added(f.add(AddTo::Bundle(&q.id), MINI, &lone).await);
    assert_eq!(moved.members.len(), 2);
    assert!(matches!(
        f.desktop.bundle(&remote_only.id),
        Err(RegistryError::NotFound(_))
    ));
}

// ③ 빼기는 묶음에서만 — 그 머신의 레지스트리와 파일은 그대로다. 로컬 하나로 줄면 암묵 묶음으로 돌아간다.
#[tokio::test]
async fn removing_a_member_leaves_that_machine_registry_alone() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    let bundle = added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    let before = f.mini.list().unwrap();

    f.desktop.remove_bundle_member(&bundle.id, MINI).unwrap();
    assert_eq!(f.mini.list().unwrap(), before);
    assert!(remote.join("a.txt").exists());
    assert_eq!(f.desktop.list().unwrap().len(), 1);
    assert!(matches!(
        f.desktop.bundle(&bundle.id),
        Err(RegistryError::NotFound(_))
    ));
    let back = f.desktop.bundle(&p.id).unwrap();
    assert!(back.implicit);
    assert_eq!(f.desktop.bundle_of(MINI, &before[0].id).unwrap(), None);
}

// ④ 암묵 묶음의 창 label 과 `project.state` 는 M7 전과 같다 — 옛(v4) 레지스트리의 프로젝트를 이전 없이 연다.
#[tokio::test]
async fn an_implicit_bundle_keeps_the_window_label_and_state_of_its_project() {
    let f = Fixture::new();
    let app = f.base.join("old-app");
    let paths = AppPaths::under(&app);
    fs::create_dir_all(&paths.data).unwrap();
    // v5 전의 파일: 묶음 표가 없는 스키마로 프로젝트와 창 상태를 둔다.
    let file = paths.data.join(store::FILE_NAME);
    let old = store::open_with(&file, store::BUSY_TIMEOUT, &store::MIGRATIONS[..4]);
    assert_eq!(
        old.status,
        store::StorageStatus::Ok {
            path: file.display().to_string()
        }
    );
    let root = f.repo("local/app", "one");
    old.conn
        .execute(
            "INSERT INTO projects (id, name, host, config_mode, slug, created_at)
             VALUES ('0123456789abcdef', 'app', 'local', 'repository', 'app', 1)",
            [],
        )
        .unwrap();
    old.conn
        .execute(
            "INSERT INTO project_roots (project_id, position, path) VALUES ('0123456789abcdef', 0, ?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
    drop(old);
    let saved = serde_json::json!({ "layout": "kept" });
    let state_file = state::state_file(&paths.data, "0123456789abcdef");
    fs::create_dir_all(state_file.parent().unwrap()).unwrap();
    fs::write(&state_file, saved.to_string()).unwrap();

    let registry = registry(&app);
    let bundles = registry.bundles().unwrap();
    assert_eq!(bundles.len(), 1);
    let bundle = &bundles[0];
    assert!(bundle.implicit);
    assert_eq!(bundle.id, "0123456789abcdef");
    assert_eq!(window_label(&bundle.id), "project-0123456789abcdef");
    assert_eq!(
        registry.project_state(&bundle.id).unwrap().state,
        Some(saved)
    );
}

// ⑤ 묶음 id 와 로컬 프로젝트 id 는 겹치지 않는다(프로젝트 id 로 묶음 행을 찾지 않고, 묶음 id 로 프로젝트를 찾지 않는다).
#[tokio::test]
async fn bundle_ids_never_overlap_project_ids() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let bundle = added(
        f.add(
            AddTo::Bundle(&p.id),
            MINI,
            &f.clone(&local, "mini/app", None),
        )
        .await,
    );
    let projects = f.desktop.list().unwrap();
    assert!(
        projects.iter().all(|p| !is_bundle_row_id(&p.id)),
        "{projects:?}"
    );
    assert!(is_bundle_row_id(&bundle.id));
    assert!(projects.iter().all(|p| p.id != bundle.id));
    assert!(
        state::valid_id(&bundle.id),
        "창 상태 폴더 이름으로 쓸 수 있어야 한다"
    );
    assert!(matches!(
        f.desktop.get(&bundle.id),
        Err(RegistryError::NotFound(_))
    ));
}

#[tokio::test]
async fn the_last_send_target_is_kept_per_source_member() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let bundle = added(
        f.add(
            AddTo::Bundle(&p.id),
            MINI,
            &f.clone(&local, "mini/app", None),
        )
        .await,
    );
    let target = CheckoutRef {
        machine: MINI.into(),
        worktree: Some("/w/ci".into()),
    };

    let after = f
        .desktop
        .set_last_send_target(&bundle.id, LOCAL_MACHINE, Some(&target))
        .unwrap();
    assert_eq!(
        after.member(LOCAL_MACHINE).unwrap().last_target,
        Some(target)
    );
    assert_eq!(after.member(MINI).unwrap().last_target, None);
    let elsewhere = CheckoutRef {
        machine: "SHA256:other".into(),
        worktree: None,
    };
    assert!(
        f.desktop
            .set_last_send_target(&bundle.id, LOCAL_MACHINE, Some(&elsewhere))
            .is_err()
    );
    // 대상 머신을 빼면 그 기억도 지운다.
    f.desktop.remove_bundle_member(&bundle.id, MINI).unwrap();
    assert!(
        f.desktop.bundle(&p.id).unwrap().members[0]
            .last_target
            .is_none()
    );
}

#[tokio::test]
async fn deleting_the_local_project_takes_it_out_of_its_bundle() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let bundle = added(
        f.add(
            AddTo::Bundle(&p.id),
            MINI,
            &f.clone(&local, "mini/app", None),
        )
        .await,
    );
    f.desktop.delete(&p.id).unwrap();
    let left = f.desktop.bundle(&bundle.id).unwrap();
    assert_eq!(left.members.len(), 1);
    assert!(
        left.local_project().is_none(),
        "원격 멤버만인 묶음으로 남는다"
    );
}

// ③(F9-10) 파일이 많은 원격 경로는 경고로 멈추고, 사람이 넘기면 더한다.
#[tokio::test]
async fn a_large_remote_directory_asks_before_adding() {
    let f = Fixture::with_large(true);
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    let outcome = f.add(AddTo::Bundle(&p.id), MINI, &remote).await;
    assert_eq!(
        outcome,
        AddMemberOutcome::LargeDirectory {
            at_least: add::LARGE_DIRECTORY_FILES
        }
    );
    assert!(f.mini.list().unwrap().is_empty());
    let outcome = add_member(
        &f.desktop,
        AddTo::Bundle(&p.id),
        MINI,
        remote.to_str().unwrap(),
        true,
    )
    .await
    .unwrap();
    added(outcome);
}

#[test]
fn counting_files_stops_at_the_limit_and_skips_git() {
    let tmp = tempfile::tempdir().unwrap();
    for i in 0..5 {
        fs::write(tmp.path().join(format!("f{i}")), "").unwrap();
    }
    fs::create_dir_all(tmp.path().join(".git/objects")).unwrap();
    for i in 0..10 {
        fs::write(tmp.path().join(format!(".git/objects/o{i}")), "").unwrap();
    }
    assert_eq!(count_files(tmp.path(), 100), 5);
    assert_eq!(count_files(tmp.path(), 3), 3);
}

#[tokio::test]
async fn a_machine_that_is_not_connected_is_an_error() {
    let f = Fixture::new();
    let p = f.project(&f.desktop, &f.repo("local/app", "one"));
    let e = add_member(&f.desktop, AddTo::Bundle(&p.id), "SHA256:away", "/x", false)
        .await
        .unwrap_err();
    assert_eq!(
        e,
        add::AddMemberError::MachineUnavailable("SHA256:away".into())
    );
}

// 같은 저장소 판정의 역방향: 기존 멤버가 얕은 클론이면 그 멤버는 새 체크아웃의 루트를 갖지 않는다 — 새 체크아웃이 멤버의 얕은
// 경계 커밋을 가졌는지로 더한다(리뷰 M2).
#[tokio::test]
async fn a_full_clone_joins_a_bundle_whose_member_is_a_shallow_clone() {
    let f = Fixture::new();
    let full = f.repo("local/app", "one");
    let shallow = f.clone(&full, "mini/app", Some("1"));
    let remote_only = added(f.add(AddTo::NewRemote, MINI, &shallow).await);

    let bundle = added(
        f.add(AddTo::Bundle(&remote_only.id), LOCAL_MACHINE, &full)
            .await,
    );
    assert_eq!(bundle.id, remote_only.id);
    assert_eq!(bundle.members.len(), 2);
    assert!(bundle.local_project().is_some());
}

/// 두 더하기를 한꺼번에 돌린다.
async fn both(
    a: impl std::future::Future<Output = AddMemberOutcome>,
    b: impl std::future::Future<Output = AddMemberOutcome>,
) -> [AddMemberOutcome; 2] {
    let (a, b) = tokio::join!(a, b);
    [a, b]
}

/// 하나는 더해지고 하나는 「묶음이 바뀌었다」 로 거절됐다. (더해진 묶음, 거절된 쪽의 머신 번호)
fn one_added_one_changed(outcomes: [AddMemberOutcome; 2]) -> (ProjectBundle, usize) {
    match outcomes {
        [
            AddMemberOutcome::Added { bundle },
            AddMemberOutcome::Rejected { reason },
        ] => {
            assert_eq!(
                reason,
                AddMemberRejection::BundleChanged {
                    bundle_id: bundle.id.clone()
                }
            );
            (bundle, 1)
        }
        [
            AddMemberOutcome::Rejected { reason },
            AddMemberOutcome::Added { bundle },
        ] => {
            assert_eq!(
                reason,
                AddMemberRejection::BundleChanged {
                    bundle_id: bundle.id.clone()
                }
            );
            (bundle, 0)
        }
        other => panic!("하나만 더해져야 한다: {other:?}"),
    }
}

// 권고 1: 같은 묶음(암묵)에 두 머신을 동시에 더하면 차례로 돈다 — 둘째는 첫째가 끝난 뒤 시작해 판정 전에 「묶음이 바뀌었다」
// 로 거절되고(NotFound 오류가 아니다), 그 머신에 등록하러 가지도 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_adds_to_one_bundle_take_turns() {
    let f = Fixture::with(false, Some(Arc::new(tokio::sync::Barrier::new(2))));
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let on_mini = f.clone(&local, "mini/app", None);
    let on_pc = f.clone(&local, "pc/app", None);

    let outcomes = both(
        f.add(AddTo::Bundle(&p.id), MINI, &on_mini),
        f.add(AddTo::Bundle(&p.id), PC, &on_pc),
    )
    .await;
    let (bundle, loser) = one_added_one_changed(outcomes);
    let (lost, lost_registry) = [(MINI, &f.mini), (PC, &f.pc)][loser];
    assert_eq!(
        f.fakes[lost].registers.load(Ordering::SeqCst),
        0,
        "둘째는 판정 전에 멈춰야 한다"
    );
    assert!(lost_registry.list().unwrap().is_empty());
    assert_eq!(bundle.members.len(), 2);
}

// 권고 1: 다른 프로세스(같은 state.db 를 연 다른 Desktop — 잠금을 나누지 않는다)가 같은 묶음에 먼저 붙이면, 붙이기 트랜잭션이 멤버가
// 판정 때와 다른 것을 보고 거절하고, 판정 뒤 만든 등록을 되돌린다(거절된 더하기는 흔적을 남기지 않는다).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_add_that_loses_a_race_leaves_no_registration() {
    let f = Fixture::with(false, Some(Arc::new(tokio::sync::Barrier::new(2))));
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let other_process = registry(&f.base.join("desktop-app"));
    other_process.set_remote_machines(f.remotes());
    let on_mini = f.clone(&local, "mini/app", None);
    let on_pc = f.clone(&local, "pc/app", None);

    let outcomes = both(
        async {
            add_member(
                &f.desktop,
                AddTo::Bundle(&p.id),
                MINI,
                on_mini.to_str().unwrap(),
                false,
            )
            .await
            .unwrap()
        },
        async {
            add_member(
                &other_process,
                AddTo::Bundle(&p.id),
                PC,
                on_pc.to_str().unwrap(),
                false,
            )
            .await
            .unwrap()
        },
    )
    .await;
    let (bundle, loser) = one_added_one_changed(outcomes);
    let (lost, lost_registry) = [(MINI, &f.mini), (PC, &f.pc)][loser];
    assert_eq!(
        f.fakes[lost].registers.load(Ordering::SeqCst),
        1,
        "둘 다 판정을 지나 등록했다"
    );
    assert!(
        lost_registry.list().unwrap().is_empty(),
        "거절된 쪽의 등록이 남았다"
    );
    assert_eq!(f.desktop.bundle(&bundle.id).unwrap().members.len(), 2);
}

// 권고 4: 머신 id 를 옮긴다(M7-P6 「이 머신을 새로 믿기」) — 멤버와 마지막 보내기 대상 둘 다. 한 묶음에 두 id 가 함께 있으면 거절하고
// 아무것도 바꾸지 않는다. `local` 은 옮기지 않는다.
#[tokio::test]
async fn renaming_a_machine_moves_its_members_and_send_targets() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let bundle = added(
        f.add(
            AddTo::Bundle(&p.id),
            MINI,
            &f.clone(&local, "mini/app", None),
        )
        .await,
    );
    let target = CheckoutRef {
        machine: MINI.into(),
        worktree: None,
    };
    f.desktop
        .set_last_send_target(&bundle.id, LOCAL_MACHINE, Some(&target))
        .unwrap();
    let remote = bundle.member(MINI).unwrap().project_id.clone();

    // 같은 묶음에 두 id 가 있으면 거절, 그대로다.
    let with_pc = added(
        f.add(
            AddTo::Bundle(&bundle.id),
            PC,
            &f.clone(&local, "pc/app", None),
        )
        .await,
    );
    // 표의 열쇠도 막지만(DB 오류) 사람이 읽을 까닭으로 거절한다.
    assert!(matches!(
        f.desktop.rename_bundle_machine(MINI, PC),
        Err(RegistryError::InvalidPath { .. })
    ));
    assert_eq!(f.desktop.bundle(&bundle.id).unwrap(), with_pc);
    assert!(
        f.desktop
            .rename_bundle_machine(LOCAL_MACHINE, "SHA256:x")
            .is_err()
    );
    assert!(
        f.desktop
            .rename_bundle_machine(MINI, LOCAL_MACHINE)
            .is_err()
    );

    const NEW: &str = "SHA256:mini-new";
    assert_eq!(
        f.desktop.rename_bundle_machine(MINI, NEW).unwrap(),
        std::slice::from_ref(&bundle.id)
    );
    let moved = f.desktop.bundle(&bundle.id).unwrap();
    assert_eq!(moved.member(NEW).unwrap().project_id, remote);
    assert!(moved.member(MINI).is_none());
    assert!(moved.member(PC).is_some());
    assert_eq!(
        moved.member(LOCAL_MACHINE).unwrap().last_target,
        Some(CheckoutRef {
            machine: NEW.into(),
            worktree: None
        })
    );
    assert_eq!(
        f.desktop.bundle_of(NEW, &remote).unwrap().map(|b| b.id),
        Some(bundle.id.clone())
    );
}

// 권고 1: 붙이기 트랜잭션은 판정 때 본 멤버 목록과 지금 목록을 견준다 — 다르면 붙이지 않는다(새 멤버는 지금 멤버들과 판정하지 않았다).
#[tokio::test]
async fn attaching_refuses_when_the_members_changed_since_judging() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let bundle = added(
        f.add(
            AddTo::Bundle(&p.id),
            MINI,
            &f.clone(&local, "mini/app", None),
        )
        .await,
    );
    let judged = &bundle.members[..1];

    let attached = f
        .desktop
        .attach_bundle_member(Some(&bundle.id), judged, PC, "f00d", "app")
        .unwrap();
    assert_eq!(
        attached,
        Attached::BundleChanged {
            bundle_id: bundle.id.clone()
        }
    );
    assert_eq!(f.desktop.bundle(&bundle.id).unwrap(), bundle);
}

// M7-08: 다른 머신의 Host 로 묻는 `HostMachine`(`machine.*` RPC) — 가짜 머신과 같은 판정이 RPC 를 지나도 같다. 원격 머신
// `MINI` 의 자리는 그 `$DATA` 로 뜬 Host 다. 되돌리기(`unregister`)도 RPC 로 닿는다. Host 범위가 아닌 연결은 거절한다.
#[tokio::test]
async fn a_machine_behind_a_host_is_judged_through_its_rpc() {
    use crate::{Host, LocalHost};
    use pw_rpc::{Caller, ConnectionScope, Role};
    use serde_json::json;

    let f = Fixture::new();
    let mini_host: Arc<dyn Host> = Arc::new(LocalHost::with_config(
        "mini",
        AppPaths::under(&f.base.join("mini-app")),
    ));
    let behind = Arc::new(machine::HostMachine::new(MINI, Arc::clone(&mini_host)));
    f.desktop
        .set_remote_machines(Arc::new(Remotes(HashMap::from([(
            MINI.to_owned(),
            behind.clone() as Arc<dyn BundleMachine>,
        )]))));
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    let other = f.repo("mini/other", "two");

    let reason = rejection(f.add(AddTo::Bundle(&p.id), MINI, &other).await);
    assert_eq!(
        reason,
        AddMemberRejection::NoCommonCommit {
            machine: LOCAL_MACHINE.into()
        }
    );
    let bundle = added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    let registered = f.mini.list().unwrap();
    assert_eq!(registered.len(), 1);
    assert_eq!(
        bundle.member(MINI).map(|m| m.project_id.clone()),
        Some(registered[0].id.clone())
    );
    assert_eq!(
        behind.project_root(&registered[0].id).await.unwrap(),
        Some(registered[0].roots[0].clone())
    );
    assert_eq!(behind.project_root("nope").await.unwrap(), None);
    behind.unregister(&registered[0].id).await.unwrap();
    assert!(f.mini.list().unwrap().is_empty());

    // 프로젝트 창 범위의 연결은 `machine.*` 를 받지 않는다.
    let mut conn = mini_host
        .connect(Caller {
            role: Role::Owner,
            scope: ConnectionScope::Project("x".into()),
            window: None,
        })
        .await
        .unwrap();
    conn.sink.send(
        json!({"jsonrpc": "2.0", "id": 1, "method": "machine.inspect",
        "params": {"path": remote.to_str().unwrap()}}),
    );
    let answer = conn.source.recv().await.unwrap();
    assert_eq!(
        answer["error"]["code"],
        json!(pw_rpc::code::PERMISSION_DENIED)
    );
}

// M7-08 리뷰 F3: `machine.*` 의 모든 메서드는 Host 범위 연결만 받는다 — 메서드마다 따로 있는 검사를 표로 본다.
#[tokio::test]
async fn every_machine_method_takes_only_a_host_connection() {
    use crate::{Host, LocalHost};
    use pw_rpc::{Caller, ConnectionScope, Role};
    use serde_json::json;

    let f = Fixture::new();
    let host = LocalHost::with_config("mini", AppPaths::under(&f.base.join("mini-app")));
    let path = json!({ "path": f.base.display().to_string() });
    let project = json!({ "projectId": "nope" });
    let table = [
        ("machine.inspect", path.clone()),
        ("machine.projectRoot", project.clone()),
        (
            "machine.contained",
            json!({ "path": f.base.display().to_string(), "commits": [] }),
        ),
        (
            "machine.reachesFiles",
            json!({ "path": f.base.display().to_string(), "limit": 1 }),
        ),
        ("machine.register", path),
        ("machine.unregister", project),
    ];
    let declared: std::collections::BTreeSet<&str> = host
        .router()
        .methods()
        .into_iter()
        .map(|m| m.name)
        .filter(|n| n.starts_with("machine."))
        .collect();
    assert_eq!(declared, table.iter().map(|(m, _)| *m).collect());
    for (method, params) in &table {
        for scope in [ConnectionScope::Project("x".into()), ConnectionScope::Agent] {
            let mut conn = host
                .connect(Caller {
                    role: Role::Owner,
                    scope: scope.clone(),
                    window: None,
                })
                .await
                .unwrap();
            conn.sink
                .send(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}));
            let answer = conn.source.recv().await.unwrap();
            assert_eq!(
                answer["error"]["code"],
                json!(pw_rpc::code::PERMISSION_DENIED),
                "{method} {scope:?}: {answer}"
            );
        }
    }
    assert!(
        f.mini.list().unwrap().is_empty(),
        "a refused register made a project"
    );
}

// 18-m7-plan M7-11(M7-10 리뷰 권고 2): 같은 저장소 판정의 시간 상한 · 취소 · 진행.

/// 경로 읽기가 끝나지 않는 머신. 읽기 future 가 버려지면 `dropped` 가 선다.
struct Hanging {
    dropped: Arc<std::sync::atomic::AtomicBool>,
}

impl BundleMachine for Hanging {
    fn inspect<'a>(&'a self, _path: &'a str) -> MachineFuture<'a, CheckoutFacts> {
        let stop = super::add::StopOnDrop(Arc::clone(&self.dropped));
        Box::pin(async move {
            let _stop = stop;
            std::future::pending().await
        })
    }
    fn project_root<'a>(&'a self, _: &'a str) -> MachineFuture<'a, Option<String>> {
        Box::pin(async { Ok(None) })
    }
    fn contained<'a>(&'a self, _: &'a str, _: &'a [String]) -> MachineFuture<'a, Vec<String>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn reaches_files<'a>(&'a self, _: &'a str, _: u64) -> MachineFuture<'a, bool> {
        Box::pin(async { Ok(false) })
    }
    fn register<'a>(
        &'a self,
        _: &'a str,
        _: crate::registry::ConfigMode,
    ) -> MachineFuture<'a, super::add::Registered> {
        Box::pin(async { panic!("a judgement that never ends must not register") })
    }
    fn unregister<'a>(&'a self, _: &'a str) -> MachineFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}

const HANG: &str = "SHA256:hanging";

fn hanging_remotes() -> (Arc<Remotes>, Arc<std::sync::atomic::AtomicBool>) {
    let dropped = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let machine = Hanging {
        dropped: Arc::clone(&dropped),
    };
    (
        Arc::new(Remotes(HashMap::from([(
            HANG.to_owned(),
            Arc::new(machine) as Arc<dyn BundleMachine>,
        )]))),
        dropped,
    )
}

#[tokio::test]
async fn a_judgement_past_its_time_limit_stops_and_leaves_the_bundle_alone() {
    let f = Fixture::new();
    let (remotes, dropped) = hanging_remotes();
    f.desktop.set_remote_machines(remotes);
    let p = f.project(&f.desktop, &f.repo("local/app", "one"));
    let stages = std::sync::Mutex::new(Vec::new());
    let stage = |s: super::add::AddStage| stages.lock().unwrap().push(s);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        super::add::add_member_watched(
            &f.desktop,
            AddTo::Bundle(&p.id),
            HANG,
            "/remote/app",
            false,
            super::add::AddWatch {
                timeout: Duration::from_millis(200),
                stage: &stage,
            },
        ),
    )
    .await
    .expect("the time limit did not stop the judgement");
    assert_eq!(
        result,
        Err(super::add::AddMemberError::TimedOut { seconds: 0 })
    );
    assert!(dropped.load(Ordering::SeqCst), "the read was not dropped");
    assert_eq!(
        stages.into_inner().unwrap(),
        vec![super::add::AddStage::Inspect {
            machine: HANG.to_owned()
        }]
    );
    assert_eq!(f.desktop.bundle(&p.id).unwrap().members.len(), 1);
}

/// 역사 걷기는 멈춤 깃발을 본다 — 블로킹 스레드의 걷기는 future 를 버려도 저절로 멈추지 않는다. 깃발은 이 머신의 읽기
/// future 가 버려질 때 선다.
#[test]
fn the_history_walk_stops_on_its_flag_and_the_flag_rises_when_the_read_is_dropped() {
    let f = Fixture::new();
    let repo = f.repo("local/app", "one");
    let stop = std::sync::atomic::AtomicBool::new(false);
    assert!(history::bottoms(&repo, &stop).unwrap().is_some());
    stop.store(true, Ordering::SeqCst);
    assert_eq!(
        history::bottoms(&repo, &stop),
        Err(history::WalkError::Stopped)
    );
    let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    drop(super::add::StopOnDrop(Arc::clone(&flag)));
    assert!(flag.load(Ordering::SeqCst));
}

/// `bundle.addMember` 은 Host 작업으로 돈다: 진행이 `task.progress` 로 나가고, 요청을 취소하면 작업이 취소되며, 작업을
/// 취소하면(상태바 · `task.cancel`) 요청이 `cancelled` 로 끝난다. 끝나지 않는 판정의 읽기는 어느 쪽이든 버려진다.
#[tokio::test]
async fn adding_runs_as_a_host_task_that_reports_progress_and_both_cancels_reach_each_other() {
    use crate::bus::{Filter, Scope};
    use crate::task::{
        TOPIC_FINISHED, TOPIC_PROGRESS, TaskFinishedEvent, TaskProgressEvent, TaskStatus,
    };
    use crate::{Host, LocalHost, Received};
    use pw_rpc::{Caller, Role};
    use serde_json::{Value, json};

    let tmp = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(tmp.path()).unwrap();
    let host = LocalHost::with_config("local", AppPaths::under(&base.join("app")));
    let registry = host.registry().unwrap().clone();
    let root = base.join("app-repo");
    fs::create_dir_all(&root).unwrap();
    let p = registry
        .create(NewProject {
            root,
            ..NewProject::default()
        })
        .unwrap();
    let mut events = host.bus().subscribe(
        Filter::all()
            .scope(Scope::Host)
            .topics([TOPIC_PROGRESS, TOPIC_FINISHED]),
    );
    let mut conn = host.connect(Caller::new(Role::Owner)).await.unwrap();

    for cancel_the_task in [false, true] {
        let (remotes, dropped) = hanging_remotes();
        registry.set_remote_machines(remotes);
        let id = if cancel_the_task { 2 } else { 1 };
        conn.sink.send(
            json!({"jsonrpc": "2.0", "id": id, "method": "bundle.addMember",
            "params": {"bundleId": p.id, "machine": HANG, "path": "/remote/app"}}),
        );
        let progress = match tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
        {
            Some(Received::Event(e)) if e.topic == TOPIC_PROGRESS => {
                serde_json::from_value::<TaskProgressEvent>(e.payload.clone()).unwrap()
            }
            other => panic!("expected progress, got {other:?}"),
        };
        assert_eq!(progress.title, super::methods::ADD_TASK_TITLE);
        assert_eq!(progress.progress.done, 1);
        if cancel_the_task {
            conn.sink
                .send(json!({"jsonrpc": "2.0", "id": 9, "method": "task.cancel",
                "params": {"taskId": progress.task_id}}));
        } else {
            conn.sink
                .send(json!({"jsonrpc": "2.0", "method": "request.cancel",
                "params": {"id": id}}));
        }
        let finished = loop {
            match tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .unwrap()
            {
                Some(Received::Event(e)) if e.topic == TOPIC_FINISHED => {
                    break serde_json::from_value::<TaskFinishedEvent>(e.payload.clone()).unwrap();
                }
                Some(Received::Event(_)) => {}
                other => panic!("expected the task to finish, got {other:?}"),
            }
        };
        assert_eq!(finished.task_id, progress.task_id);
        assert_eq!(
            finished.status,
            TaskStatus::Cancelled,
            "cancel_the_task: {cancel_the_task}"
        );
        let answer: Value = loop {
            let frame = tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
                .await
                .unwrap()
                .unwrap();
            if frame.get("id") == Some(&json!(id)) {
                break frame;
            }
        };
        assert_eq!(
            answer["error"]["code"],
            json!(pw_rpc::code::CANCELLED),
            "{answer}"
        );
        assert!(dropped.load(Ordering::SeqCst), "the read was not dropped");
    }
    assert_eq!(registry.bundle(&p.id).unwrap().members.len(), 1);
}

/// 리뷰 권고 2: 진행 알림은 읽기 → 견주기 → 붙이기 차례로 나간다 — 붙이기(판정이 끝난 뒤)도 알린다.
#[tokio::test]
async fn the_stages_are_reported_in_order_up_to_attaching() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);
    let stages = std::sync::Mutex::new(Vec::new());
    let stage = |s: super::add::AddStage| stages.lock().unwrap().push(s);
    let outcome = super::add::add_member_watched(
        &f.desktop,
        AddTo::Bundle(&p.id),
        MINI,
        remote.to_str().unwrap(),
        false,
        super::add::AddWatch {
            timeout: Duration::from_secs(30),
            stage: &stage,
        },
    )
    .await
    .unwrap();
    added(outcome);
    use super::add::AddStage::{Attach, Compare, Inspect};
    assert_eq!(
        stages.into_inner().unwrap(),
        vec![
            Inspect {
                machine: MINI.to_owned()
            },
            Compare {
                machine: LOCAL_MACHINE.to_owned()
            },
            Attach {
                machine: MINI.to_owned()
            },
        ]
    );
}

// M7-11b: 창 상태는 창이 보는 묶음을 따라간다. 행 있는 묶음 id 로 부르면 로컬 멤버의 파일(암묵 → 행 있는 묶음이 돼도 옮기지 않는다),
// 원격만인 묶음은 그 묶음 id 의 파일이고, 나중에 로컬 멤버가 붙으면 그 파일을 이어 읽는다. 쓰기는 그 묶음 창의 연결만.
#[tokio::test]
async fn a_bundle_window_keeps_its_state_through_becoming_a_row_and_writes_only_from_its_window() {
    use pw_rpc::ConnectionScope;
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let saved = serde_json::json!({ "layout": "before the add" });
    f.desktop.set_project_state(&p.id, &saved).unwrap();

    // 암묵 → 행 있는 묶음: 묶음 id 로도 로컬 id 로도 같은 파일이다.
    let remote = f.clone(&local, "mini/app", None);
    let bundle = added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    assert!(is_bundle_row_id(&bundle.id));
    assert_eq!(
        f.desktop.project_state(&bundle.id).unwrap().state,
        Some(saved.clone())
    );
    let next = serde_json::json!({ "layout": "from the bundle window" });
    f.desktop.set_project_state(&bundle.id, &next).unwrap();
    assert_eq!(
        f.desktop.project_state(&p.id).unwrap().state,
        Some(next.clone())
    );

    // 쓰기: 그 묶음 창의 연결(로컬 멤버 범위)만. 다른 프로젝트 · Host · 묶음 id 를 흉내 낸 다른 묶음 범위는 거절.
    let other = f.project(&f.desktop, &f.repo("local/other", "two"));
    let may =
        |scope: ConnectionScope, id: &str| f.desktop.may_write_project_state(&scope, id).unwrap();
    assert!(may(ConnectionScope::Project(p.id.clone()), &bundle.id));
    assert!(may(ConnectionScope::Project(p.id.clone()), &p.id));
    assert!(!may(ConnectionScope::Project(other.id.clone()), &bundle.id));
    assert!(!may(ConnectionScope::Host, &bundle.id));
    assert!(!may(
        ConnectionScope::Project("b-0000000000000000".into()),
        &bundle.id
    ));

    // 원격만인 묶음: 묶음 id 의 파일, 그 묶음 범위만 쓴다.
    let pc_repo = f.repo("pc/app", "three");
    let only = added(f.add(AddTo::NewRemote, PC, &pc_repo).await);
    assert_eq!(only.local_project(), None);
    assert!(may(ConnectionScope::Project(only.id.clone()), &only.id));
    assert!(!may(ConnectionScope::Project(p.id.clone()), &only.id));
    assert!(!may(ConnectionScope::Host, &only.id));
    let remote_only = serde_json::json!({ "layout": "remote only" });
    f.desktop.set_project_state(&only.id, &remote_only).unwrap();
    assert!(state::state_file(&f.desktop.inner.paths.data, &only.id).exists());

    // 그 묶음에 로컬 멤버가 붙으면 열쇠는 로컬 id 가 되고, 아직 그 파일이 없으면 묶음 id 의 파일을 이어 읽는다.
    let joined = f.clone(&pc_repo, "local/pc-app", None);
    let with_local = added(f.add(AddTo::Bundle(&only.id), LOCAL_MACHINE, &joined).await);
    assert_eq!(with_local.id, only.id);
    assert_eq!(
        f.desktop.project_state(&only.id).unwrap().state,
        Some(remote_only)
    );

    // 레지스트리에 없는 묶음 id 는 없는 것이다.
    assert!(matches!(
        f.desktop.project_state("b-ffffffffffffffff"),
        Err(RegistryError::NotFound(_))
    ));
}

// 실기 F-1: 「체크아웃 추가」 의 경로 `~/…` 는 **그 머신**의 홈으로 편다(18-m7-plan M7-30) — 그 머신의 레지스트리가 아는 홈이다.
// Desktop 의 홈이 아니다(Desktop 홈 아래에는 그 경로가 없다). 펼친 절대 경로로 등록한다.
#[tokio::test]
async fn a_tilde_path_is_expanded_with_that_machines_home() {
    const HOMED: &str = "SHA256:homed-fingerprint";
    let f = Fixture::new();
    let home = f.path("homed-home");
    let homed = Registry::new(
        AppPaths::under(&f.base.join("homed-app")),
        Some(home.clone()),
        EventBus::new(DEFAULT_CAPACITY),
    );
    let mut machines: HashMap<String, Arc<dyn BundleMachine>> = f
        .fakes
        .iter()
        .map(|(id, m)| (id.clone(), m.clone() as Arc<dyn BundleMachine>))
        .collect();
    machines.insert(HOMED.into(), Arc::new(LocalMachine::new(homed.clone())));
    f.desktop.set_remote_machines(Arc::new(Remotes(machines)));
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    f.clone(&local, "homed-home/work/app", None);
    // 기대값은 그 머신의 경로 규칙(`Path::join`)으로 만든다 — Windows 에서 등록된 루트는 `\` 로 이어진다.
    let remote = home.join("work").join("app");

    let outcome = add_member(&f.desktop, AddTo::Bundle(&p.id), HOMED, "~/work/app", false)
        .await
        .unwrap();
    let bundle = added(outcome);
    let registered = homed.list().unwrap();
    assert_eq!(registered.len(), 1);
    assert_eq!(registered[0].roots, [remote.display().to_string()]);
    assert_eq!(
        bundle.member(HOMED).map(|m| m.project_id.clone()),
        Some(registered[0].id.clone())
    );
}

// 실기 F-1 · F-2: 그 머신 Host 의 거절은 까닭을 잃지 않고 화면까지 온다 — `internal error` 로 뭉개지 않는다. `roots` 밖이면 코드는
// invalid params, 데이터에 `reason: outsideRoots` · 그 머신의 `relay.toml` 자리 · 머신 id. 그 밖의 거절(절대 경로가 아님)도 그
// 머신의 문장을 싣는다.
#[tokio::test]
async fn a_refusal_from_that_machines_host_keeps_its_reason() {
    use crate::{Host, LocalHost};
    use pw_rpc::code;

    let f = Fixture::new();
    let mini = LocalHost::with_config("mini", AppPaths::under(&f.base.join("mini-host")));
    mini.registry()
        .unwrap()
        .set_root_policy(Arc::new(|_: &Path| {
            Err(crate::registry::RootRefusal {
                reason: "this machine allows no project folders yet".into(),
                empty: true,
                config: Some(PathBuf::from("/home/me/.config/pitwall/relay/relay.toml")),
            })
        }));
    let mini_host: Arc<dyn Host> = Arc::new(mini);
    let behind = Arc::new(machine::HostMachine::new(MINI, mini_host));
    f.desktop
        .set_remote_machines(Arc::new(Remotes(HashMap::from([(
            MINI.to_owned(),
            behind as Arc<dyn BundleMachine>,
        )]))));
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let remote = f.clone(&local, "mini/app", None);

    let e = add_member(
        &f.desktop,
        AddTo::Bundle(&p.id),
        MINI,
        remote.to_str().unwrap(),
        false,
    )
    .await
    .unwrap_err();
    let shown = methods::add_error(e);
    assert_eq!(shown.code, code::INVALID_PARAMS, "{shown:?}");
    let data = shown.data.clone().unwrap();
    assert_eq!(data["reason"], "outsideRoots", "{shown:?}");
    assert_eq!(data["empty"], true);
    assert_eq!(data["config"], "/home/me/.config/pitwall/relay/relay.toml");
    assert_eq!(data["machine"], MINI);
    assert!(
        shown.message.contains("allows no project folders"),
        "{shown:?}"
    );

    let e = add_member(
        &f.desktop,
        AddTo::Bundle(&p.id),
        MINI,
        "relative/app",
        false,
    )
    .await
    .unwrap_err();
    let shown = methods::add_error(e);
    assert_eq!(shown.code, code::INVALID_PARAMS, "{shown:?}");
    let data = shown.data.clone().unwrap();
    assert_eq!(data["reason"], "machineRefused", "{shown:?}");
    assert_eq!(data["machine"], MINI);
    assert!(shown.message.contains("must be absolute"), "{shown:?}");
}

/// 개인 전용으로 바꾼 로컬 프로젝트(`p`)와 그 저장소의 MINI 클론.
fn personal_with_clone(f: &Fixture) -> (Project, PathBuf) {
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    f.desktop
        .update(
            &p.id,
            crate::registry::ProjectPatch {
                config_mode: Some(crate::registry::ConfigMode::Personal),
                ..Default::default()
            },
        )
        .unwrap();
    let remote = f.clone(&local, "mini/app", None);
    (p, remote)
}

/// 결정 D87(실기 3회차 O-15): 개인 전용 묶음에 더한 원격 체크아웃은 그 머신에서도 개인 전용으로 등록된다 — 저장소 `.pitwall/` 을
/// 읽지 않는다.
#[tokio::test]
async fn a_checkout_added_to_a_personal_bundle_is_registered_personal_on_that_machine() {
    let f = Fixture::new();
    let (p, remote) = personal_with_clone(&f);
    added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    let registered = f.mini.list().unwrap();
    assert_eq!(registered.len(), 1);
    assert_eq!(
        registered[0].config_mode,
        crate::registry::ConfigMode::Personal
    );
}

/// D87: 그 머신에 이미 있던 프로젝트는 묶음에 들어도 모드를 바꾸지 않는다(화면이 다른 모드를 알린다).
#[tokio::test]
async fn an_existing_project_on_that_machine_keeps_its_mode() {
    let f = Fixture::new();
    let (p, remote) = personal_with_clone(&f);
    let before = f.project(&f.mini, &remote);
    assert_eq!(before.config_mode, crate::registry::ConfigMode::Repository);
    added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    assert_eq!(
        f.mini.get(&before.id).unwrap().config_mode,
        crate::registry::ConfigMode::Repository
    );
}

/// D87: 설정 모드를 모르는 옛 Host 는 기본(저장소)으로 만든다 — 개인 전용 묶음이면 그 등록을 되돌리고 더하지 않는다.
#[tokio::test]
async fn an_old_host_that_cannot_make_a_personal_project_is_refused() {
    let f = Fixture::new();
    let (p, remote) = personal_with_clone(&f);
    f.fakes[MINI].old_host.store(true, Ordering::SeqCst);
    let outcome = f.add(AddTo::Bundle(&p.id), MINI, &remote).await;
    assert_eq!(
        outcome,
        AddMemberOutcome::Rejected {
            reason: AddMemberRejection::ConfigModeUnsupported {
                machine: MINI.to_owned()
            }
        }
    );
    assert!(
        f.mini.list().unwrap().is_empty(),
        "the registration was undone"
    );
}

/// D87: 다른 머신의 Host(`machine.register` RPC)를 지나도 개인 전용으로 등록된다 — 모드가 와이어로 간다.
#[tokio::test]
async fn a_personal_mode_reaches_the_machine_behind_a_host() {
    use crate::LocalHost;
    let f = Fixture::new();
    let mini_host: Arc<dyn crate::Host> = Arc::new(LocalHost::with_config(
        "mini",
        AppPaths::under(&f.base.join("mini-app")),
    ));
    let behind = Arc::new(machine::HostMachine::new(MINI, mini_host));
    f.desktop
        .set_remote_machines(Arc::new(Remotes(HashMap::from([(
            MINI.to_owned(),
            behind as Arc<dyn BundleMachine>,
        )]))));
    let (p, remote) = personal_with_clone(&f);
    added(f.add(AddTo::Bundle(&p.id), MINI, &remote).await);
    let registered = f.mini.list().unwrap();
    assert_eq!(registered.len(), 1);
    assert_eq!(
        registered[0].config_mode,
        crate::registry::ConfigMode::Personal
    );
}

// 19-v1-plan V1-06: 원격만인 묶음의 「열었음」 — 묶음 행에 적어 최근 순서가 로컬 프로젝트와 한 줄로 견주어진다.
#[tokio::test]
async fn opening_a_remote_only_bundle_moves_it_up_the_recent_list() {
    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let only = added(
        f.add(AddTo::NewRemote, MINI, &f.clone(&local, "mini/only", None))
            .await,
    );
    assert_eq!(only.opened_at, None);

    let opened = |id: &str| f.desktop.mark_bundle_opened(id).unwrap().opened_at.unwrap();
    let first = opened(&p.id);
    let remote = opened(&only.id);
    assert!(remote > first, "{remote} > {first}");
    assert_eq!(f.desktop.bundle(&only.id).unwrap().opened_at, Some(remote));
    // 로컬 프로젝트를 다시 열면 그쪽이 앞이다 — 두 표의 시각이 한 차례다.
    let again = opened(&p.id);
    assert!(again > remote);
    assert_eq!(f.desktop.get(&p.id).unwrap().opened_at, Some(again));

    // 행 있는 묶음(로컬 멤버 있음)은 로컬 프로젝트와 묶음 행 둘 다에 적는다.
    let row = added(
        f.add(AddTo::Bundle(&p.id), PC, &f.clone(&local, "pc/app", None))
            .await,
    );
    let at = opened(&row.id);
    assert!(at > again);
    assert!(f.desktop.get(&p.id).unwrap().opened_at.unwrap() < at);
    assert!(matches!(
        f.desktop.mark_bundle_opened("b-ffffffffffffffff"),
        Err(RegistryError::NotFound(_))
    ));
}

/// `bundle.update` 를 그 연결로 부른 응답 프레임.
async fn bundle_update(
    host: &crate::LocalHost,
    caller: pw_rpc::Caller,
    params: serde_json::Value,
) -> serde_json::Value {
    use crate::Host;
    let mut conn = host.connect(caller).await.unwrap();
    conn.sink.send(serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "bundle.update", "params": params
    }));
    tokio::time::timeout(Duration::from_secs(5), conn.source.recv())
        .await
        .expect("an answer")
        .expect("open connection")
}

// 19-v1-plan V1-06: 묶음 이름 · 즐겨찾기 · 태그는 이 머신 사람의 창만 바꾼다. 암묵 묶음은 그 로컬 프로젝트의 것이다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bundle_is_renamed_only_from_a_window_of_this_machine() {
    use pw_rpc::{Caller, Role, code};
    use serde_json::json;

    let f = Fixture::new();
    let local = f.repo("local/app", "one");
    let p = f.project(&f.desktop, &local);
    let only = added(
        f.add(AddTo::NewRemote, MINI, &f.clone(&local, "mini/only", None))
            .await,
    );
    // 같은 레지스트리 파일을 여는 Host(창이 붙는 그 Host 의 자리).
    let host = crate::LocalHost::with_config("local", AppPaths::under(&f.base.join("desktop-app")));
    let window = || Caller::new(Role::Owner).in_window("welcome");

    let frame = bundle_update(
        &host,
        window(),
        json!({"id": only.id, "patch": {"name": "  Mini app  ", "favorite": true, "tags": ["b", "a", "a", " "]}}),
    )
    .await;
    assert!(frame.get("error").is_none(), "{frame}");
    assert_eq!(frame["result"]["name"], "Mini app");
    let now = f.desktop.bundle(&only.id).unwrap();
    assert_eq!(
        (now.name.as_str(), now.favorite, now.tags.clone()),
        ("Mini app", true, vec!["a".to_owned(), "b".to_owned()])
    );
    assert_eq!(now.members, only.members, "멤버는 그대로");

    // 고칠 것만 바꾼다.
    let frame = bundle_update(
        &host,
        window(),
        json!({"id": only.id, "patch": {"favorite": false}}),
    )
    .await;
    assert!(frame.get("error").is_none(), "{frame}");
    let now = f.desktop.bundle(&only.id).unwrap();
    assert_eq!((now.name.as_str(), now.favorite), ("Mini app", false));

    // 암묵 묶음: 그 로컬 프로젝트의 이름이다.
    let frame = bundle_update(
        &host,
        window(),
        json!({"id": p.id, "patch": {"name": "Local"}}),
    )
    .await;
    assert!(frame.get("error").is_none(), "{frame}");
    assert_eq!(f.desktop.get(&p.id).unwrap().name, "Local");
    assert_eq!(f.desktop.bundle(&p.id).unwrap().name, "Local");

    // 빈 이름 · 없는 묶음.
    for (id, patch) in [
        (only.id.as_str(), json!({"name": "  "})),
        ("b-ffffffffffffffff", json!({"name": "x"})),
    ] {
        let frame = bundle_update(&host, window(), json!({"id": id, "patch": patch})).await;
        assert_eq!(
            frame["error"]["code"],
            json!(code::INVALID_PARAMS),
            "{frame}"
        );
    }

    // 에이전트 · 링크로 온 연결 · 창 없는 연결은 거절하고 아무것도 바꾸지 않는다.
    let refused = [
        (Caller::agent(Role::Owner), "agentSession"),
        (
            Caller::new(Role::Owner).in_window("SHA256:dev/project-b-1"),
            "linkConnection",
        ),
        (Caller::new(Role::Owner), "noWindow"),
    ];
    for (caller, reason) in refused {
        let frame = bundle_update(
            &host,
            caller,
            json!({"id": only.id, "patch": {"name": "Taken"}}),
        )
        .await;
        assert_eq!(
            frame["error"]["code"],
            json!(code::PERMISSION_DENIED),
            "{reason}: {frame}"
        );
        assert_eq!(frame["error"]["data"]["reason"], reason, "{frame}");
    }
    assert_eq!(f.desktop.bundle(&only.id).unwrap().name, "Mini app");
}
