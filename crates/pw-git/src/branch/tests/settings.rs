//! 지운 브랜치의 설정(`branch.<이름>`): git 이 함께 지우는 것을 결과에 싣고, 되살리면 설정 파일의 그 절이 전과 같다 — 여러 값 · 값 없는
//! 항목 · `-` 로 시작하는 값 · 원격이 없어진 업스트림도. 되살리지 못한 키는 브랜치를 만든 채로 알린다.

use super::super::*;
use crate::testing::write::WriteFixture;

fn setting(key: &str, value: &str) -> GitBranchSetting {
    GitBranchSetting {
        key: key.into(),
        value: Some(value.into()),
    }
}

/// 저장소 설정 파일의 `branch.*` 항목(git 이 읽은 대로).
fn branch_config(f: &WriteFixture) -> String {
    let out = f.repo.try_git_in(
        f.repo.root(),
        &["config", "--local", "--get-regexp", "^branch\\."],
    );
    String::from_utf8(out.stdout).unwrap()
}

async fn remove(f: &WriteFixture, name: &str) -> (GitRefMove, Vec<GitBranchSetting>) {
    let deleted = delete(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        name.into(),
        true,
        None,
    )
    .await
    .unwrap();
    let Deleted::Deleted {
        moved, settings, ..
    } = deleted
    else {
        panic!("expected a deletion, got {deleted:?}");
    };
    (moved, settings)
}

async fn bring_back(
    f: &WriteFixture,
    name: &str,
    start: Option<String>,
    settings: Vec<GitBranchSetting>,
) -> Result<Branch, WriteError> {
    create(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        name.into(),
        start,
        false,
        settings,
    )
    .await
    .map(|(branch, _)| branch)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restored_branch_has_the_whole_section_it_had() {
    let f = WriteFixture::new(true);
    for name in ["feat/x", "feat/x.y", "feat"] {
        // `feat` 와 `feat/x` 는 함께 있을 수 없다. 설정은 남아 있을 수 있다.
        if name != "feat" {
            f.repo.branch(name);
        }
        f.repo
            .git(&["config", &format!("branch.{name}.remote"), "origin"]);
    }
    // 원격 추적 브랜치는 없다 — 업스트림은 그래도 설정대로 되살린다.
    for (key, value) in [
        ("merge", "refs/heads/feat/x"),
        ("merge", "refs/heads/다른-것"),
        ("pushRemote", "--upload-pack=touch pwned"),
        ("description", "첫 줄\n둘째 = \"줄\" # ;\\"),
        ("note", ""),
    ] {
        f.repo
            .git(&["config", "--add", &format!("branch.feat/x.{key}"), value]);
    }
    let file = f.repo.root().join(".git/config");
    let mut text = std::fs::read_to_string(&file).unwrap();
    text.push_str("[branch \"feat/x\"]\n\trebase\n[include]\n\tpath = more\n");
    std::fs::write(&file, text).unwrap();
    std::fs::write(
        f.repo.root().join(".git/more"),
        "[branch \"feat/x\"]\n\tmergeOptions = --no-ff\n",
    )
    .unwrap();
    let before = branch_config(&f);

    let (moved, settings) = remove(&f, "feat/x").await;
    assert_eq!(
        settings,
        [
            setting("remote", "origin"),
            setting("merge", "refs/heads/feat/x"),
            setting("merge", "refs/heads/다른-것"),
            setting("pushremote", "--upload-pack=touch pwned"),
            setting("description", "첫 줄\n둘째 = \"줄\" # ;\\"),
            setting("note", ""),
            setting("rebase", "true"),
        ],
        "neither the settings of feat/x.y and feat nor those of an included file"
    );
    assert_eq!(
        branch_config(&f),
        "branch.feat/x.y.remote origin\nbranch.feat.remote origin\n"
    );

    let branch = bring_back(&f, "feat/x", moved.previous.clone(), settings)
        .await
        .unwrap();
    assert_eq!(branch.commit, moved.previous);
    assert_eq!(branch.missing_settings, Vec::<String>::new());
    let sorted = |text: &str| {
        // 값 없는 `rebase` 는 `true` 로 돌아온다 — git 에는 같은 뜻이다.
        let text = text.replace("branch.feat/x.rebase\n", "branch.feat/x.rebase true\n");
        let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
        lines.sort();
        lines
    };
    assert_eq!(sorted(&branch_config(&f)), sorted(&before));
    let merges = f.repo.git(&["config", "--get-all", "branch.feat/x.merge"]);
    assert_eq!(merges, "refs/heads/feat/x\nrefs/heads/다른-것\n");
    assert!(!f.repo.root().join("pwned").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn odd_remote_names_come_back_and_git_reads_the_same_upstream() {
    for remote in ["-x", "--global", "--end-of-options", ".", "a b", "원격.둘"] {
        let f = WriteFixture::new(true);
        f.repo.branch("feat");
        // `git config` 에 `-` 로 시작하는 이름의 값을 넣는 길로 만든다.
        f.repo.git(&["config", "branch.feat.remote", remote]);
        f.repo
            .git(&["config", "branch.feat.merge", "refs/heads/-main"]);
        let read = || {
            f.repo.git(&[
                "for-each-ref",
                "--format=%(upstream:remotename) %(upstream:remoteref)",
                "refs/heads/feat",
            ])
        };
        let before = (read(), branch_config(&f));
        let (moved, settings) = remove(&f, "feat").await;
        let branch = bring_back(&f, "feat", moved.previous, settings)
            .await
            .unwrap();
        assert_eq!(branch.missing_settings, Vec::<String>::new(), "{remote}");
        assert_eq!((read(), branch_config(&f)), before, "{remote}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_branch_whose_settings_could_not_be_written_is_there_and_says_which() {
    let f = WriteFixture::new(true);
    let start = Some(f.repo.head());
    let settings = vec![
        setting("remote", "origin"),
        setting("merge", "refs/heads/main"),
        GitBranchSetting {
            key: "description".into(),
            value: None,
        },
    ];
    // UTF-8 이 아니던 값은 되살리지 못하고, 그사이 다른 값이 생긴 것은 덮지 않는다.
    f.repo.git(&["config", "branch.a.remote", "elsewhere"]);
    let a = bring_back(&f, "a", start.clone(), settings.clone())
        .await
        .unwrap();
    assert_eq!(a.missing_settings, ["remote", "description"]);
    assert_eq!(
        branch_config(&f),
        "branch.a.remote elsewhere\nbranch.a.merge refs/heads/main\n"
    );

    // 다른 git 이 설정 파일을 잡고 있다.
    let lock = f.repo.root().join(".git/config.lock");
    std::fs::write(&lock, "").unwrap();
    let b = bring_back(&f, "b", start, settings).await.unwrap();
    std::fs::remove_file(lock).unwrap();
    assert_eq!(b.commit.as_deref(), Some(f.repo.head().as_str()));
    assert_eq!(b.missing_settings, ["remote", "merge", "description"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settings_reach_only_the_section_of_that_branch() {
    let f = WriteFixture::new(true);
    let before = std::fs::read_to_string(f.repo.root().join(".git/config")).unwrap();
    for key in ["", "x.remote", "-x", "a b", "a\nb", "a=b", "원격"] {
        let e = bring_back(&f, "feat", None, vec![setting(key, "v")])
            .await
            .unwrap_err();
        assert!(
            matches!(&e, WriteError::Rpc(e) if e.code == rpc_code::INVALID_PARAMS),
            "{key}"
        );
    }
    let refused = create(
        &f.write,
        f.caller(),
        f.project.clone(),
        None,
        "feat".into(),
        None,
        true,
        vec![setting("remote", "origin")],
    )
    .await;
    assert!(refused.is_err());
    for name in ["-D", "--global"] {
        assert!(
            bring_back(&f, name, None, vec![setting("remote", "x")])
                .await
                .is_err()
        );
    }
    assert_eq!(f.repo.git(&["branch", "--list", "feat"]), "");
    let after = std::fs::read_to_string(f.repo.root().join(".git/config")).unwrap();
    assert_eq!(after, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repository_without_a_config_file_still_deletes() {
    let f = WriteFixture::new(true);
    f.repo.branch("done");
    std::fs::remove_file(f.repo.root().join(".git/config")).unwrap();
    let (_, settings) = remove(&f, "done").await;
    assert!(settings.is_empty());
}

#[test]
fn a_value_that_is_not_utf8_is_told_apart() {
    let list = b"branch.a.description\n\xff\0branch.a.remote\norigin\0branch.a.b.remote\nx\0";
    assert_eq!(
        parse_settings(list, "a"),
        [
            GitBranchSetting {
                key: "description".into(),
                value: None
            },
            setting("remote", "origin"),
        ]
    );
}
