//! 저장소에서 온 이름은 git 에 언제나 이름으로 간다 — 브랜치 · 태그 · 파일 · 서브모듈 · 스태시 메시지 · 워크트리 폴더의 이름이
//! `-` 로 시작해도 하려던 일이 그 이름으로 끝난다. 원격 이름과 리비전 입력은 git 을 띄우기 전에 거절한다(`branch/tests/branch.rs`,
//! `history/tests/input.rs`, 아래 원격).

use std::fs;

use crate::branch::{GitCheckoutTarget, checkout, create, tag};
use crate::conflict::methods::{
    ConflictChoice, ConflictPick, GitConflictParams, GitConflictResolveParams,
};
use crate::history::methods::{
    GitCommitsParams, GitMergeParams, GitRebaseParams, Pick, merge, pick, rebase,
};
use crate::history::{FastForward, HistoryOutcome};
use crate::remote::fetch;
use crate::stage::methods::{
    GitDiscardParams, GitPathsParams, GitStashApplyParams, GitStashPushParams,
};
use crate::testing::write::{Window, WriteFixture};
use crate::write::GitPromptAnswer;

/// git 이 옵션으로 알아듣는 이름들.
const TAGS: [&str; 3] = ["refs/tags/--quiet", "refs/tags/--no-commit", "refs/tags/-n"];

fn proceed(f: &WriteFixture) -> Window {
    Window::open(&f.write, &f.project, |_| Some(GitPromptAnswer::Proceed))
}

/// `main` 과 갈라진 `other` 의 커밋 하나에 [`TAGS`] 를 단다. `main` 에 있다. `other` 의 끝을 돌려준다.
fn tagged(f: &WriteFixture) -> String {
    f.repo.git(&["checkout", "-q", "-b", "other"]);
    let other = f.repo.commit_file("o.txt", "o\n", "other");
    f.repo.checkout("main");
    f.repo.commit_file("m.txt", "m\n", "main");
    for name in TAGS {
        f.repo.git(&["update-ref", name, &other]);
    }
    other
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refs_reach_history_commands_as_revisions() {
    for name in TAGS {
        let f = WriteFixture::new(true);
        let _window = proceed(&f);
        let other = tagged(&f);
        let done = rebase(
            f.write.clone(),
            f.caller(),
            GitRebaseParams {
                project_id: f.project.clone(),
                worktree: None,
                upstream: name.to_owned(),
                branch: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(done.outcome, HistoryOutcome::Done, "{name}");
        assert_eq!(f.repo.rev_parse("HEAD^"), other, "rebased onto {name}");

        let f = WriteFixture::new(true);
        let _window = proceed(&f);
        let other = tagged(&f);
        merge(
            f.write.clone(),
            f.caller(),
            GitMergeParams {
                project_id: f.project.clone(),
                worktree: None,
                rev: name.to_owned(),
                fast_forward: FastForward::Allow,
            },
        )
        .await
        .unwrap();
        assert_eq!(f.repo.rev_parse("HEAD^2"), other, "merged {name}");

        let f = WriteFixture::new(true);
        let _window = proceed(&f);
        tagged(&f);
        pick(
            f.write.clone(),
            f.caller(),
            GitCommitsParams {
                project_id: f.project.clone(),
                worktree: None,
                commits: vec![name.to_owned()],
            },
            Pick::CherryPick,
        )
        .await
        .unwrap();
        assert!(f.repo.root().join("o.txt").is_file(), "picked {name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refs_reach_branch_commands_as_revisions() {
    let f = WriteFixture::new(true);
    let _window = proceed(&f);
    let other = tagged(&f);
    for (i, name) in TAGS.into_iter().enumerate() {
        for go in [false, true] {
            create(
                &f.write,
                f.caller(),
                f.project.clone(),
                None,
                format!("b{i}-{go}"),
                Some(name.to_owned()),
                go,
                vec![],
            )
            .await
            .unwrap();
            assert_eq!(f.repo.rev_parse(&format!("refs/heads/b{i}-{go}")), other);
        }
        tag(
            &f.write,
            f.caller(),
            f.project.clone(),
            None,
            format!("t{i}"),
            Some(name.to_owned()),
            None,
        )
        .await
        .unwrap();
        assert_eq!(f.repo.rev_parse(&format!("refs/tags/t{i}")), other);
        f.repo.checkout("main");
        checkout(
            &f.write,
            f.caller(),
            f.project.clone(),
            None,
            GitCheckoutTarget::Commit {
                rev: name.to_owned(),
            },
        )
        .await
        .unwrap();
        assert_eq!(f.repo.head(), other);
        f.repo.checkout("main");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_remote_that_reads_as_an_option_is_refused() {
    let f = WriteFixture::new(true);
    for remote in ["-v", "--all", "--multiple"] {
        let refused = fetch(
            &f.write,
            f.caller(),
            f.project.clone(),
            None,
            Some(remote.to_owned()),
            false,
        )
        .await
        .unwrap_err();
        assert_eq!(
            pw_rpc::RpcError::from(refused).code,
            pw_rpc::code::INVALID_PARAMS
        );
    }
}

/// 이름이 `-` 로 시작하는 폴더의 워크트리에서, 이름이 옵션인 파일을 올리고 내리고 되돌린다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn files_and_worktrees_are_reached_by_name() {
    let f = WriteFixture::new(true);
    let _window = proceed(&f);
    let tree = f.repo.add_worktree("--bare", "side");
    let names = ["--all", "-f", "--pathspec-from-file=x"];
    for name in names {
        fs::write(tree.join(name), "one\n").unwrap();
    }
    fs::write(tree.join("left.txt"), "left\n").unwrap();
    let paths = |worktree: &std::path::Path| GitPathsParams {
        project_id: f.project.clone(),
        worktree: Some(worktree.display().to_string()),
        paths: names.map(str::to_owned).to_vec(),
    };
    let cached = || f.repo.git_in(&tree, &["diff", "--cached", "--name-only"]);
    f.write.stage(f.caller(), paths(&tree)).await.unwrap();
    assert_eq!(cached(), "--all\n--pathspec-from-file=x\n-f\n");
    f.write.unstage(f.caller(), paths(&tree)).await.unwrap();
    assert_eq!(cached(), "");
    f.write.stage(f.caller(), paths(&tree)).await.unwrap();
    f.repo.git_in(&tree, &["commit", "-q", "-m", "odd names"]);

    for name in names {
        fs::write(tree.join(name), "two\n").unwrap();
    }
    f.write
        .discard(
            f.caller(),
            GitDiscardParams {
                project_id: f.project.clone(),
                worktree: Some(tree.display().to_string()),
                paths: names[..2].iter().map(|n| (*n).to_owned()).collect(),
                confirmed: true,
            },
        )
        .await
        .unwrap();
    let read = |name: &str| fs::read_to_string(tree.join(name)).unwrap();
    assert_eq!(
        names.map(read),
        ["one\n", "one\n", "two\n"],
        "only the chosen files went back"
    );
    assert_eq!(read("left.txt"), "left\n");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stash_message_is_kept_as_written() {
    let f = WriteFixture::new(true);
    let _window = proceed(&f);
    f.repo.write("README.md", "changed\n");
    let made = f
        .write
        .stash_push(
            f.caller(),
            GitStashPushParams {
                project_id: f.project.clone(),
                worktree: None,
                message: Some("--all".into()),
                include_untracked: false,
            },
        )
        .await
        .unwrap()
        .stash
        .unwrap();
    assert_eq!(made.message, "On main: --all");
    f.write
        .stash_pop(
            f.caller(),
            GitStashApplyParams {
                project_id: f.project.clone(),
                worktree: None,
                index: made.index,
                commit: made.commit,
                reinstate_index: false,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(f.repo.root().join("README.md")).unwrap(),
        "changed\n"
    );
}

/// 양쪽이 바꾼 `--ours`(파일)와 `--cached`(서브모듈)를 한쪽 고르기로 푼다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conflicts_are_resolved_by_name() {
    let f = WriteFixture::new(true);
    let r = &f.repo;
    let (one, two) = (r.head(), r.commit_file("x.txt", "x\n", "x"));
    let link = |commit: &str| {
        let info = format!("160000,{commit},--cached");
        r.git(&["update-index", "--add", "--cacheinfo", &info]);
    };
    let commit = |text: &str, module: &str| {
        r.write("--ours", text);
        r.git(&["add", "--", "--ours"]);
        link(module);
        r.git(&["commit", "-q", "-m", text]);
        r.head()
    };
    fs::create_dir(r.root().join("--cached")).unwrap();
    commit("base\n", &one);
    r.git(&["checkout", "-q", "-b", "theirs"]);
    let theirs = commit("theirs\n", &two);
    r.checkout("main");
    commit("ours\n", &theirs);
    assert!(
        !r.try_git_in(r.root(), &["merge", "theirs"])
            .status
            .success()
    );

    let _window = proceed(&f);
    for path in ["--ours", "--cached"] {
        let shown = f
            .write
            .git()
            .conflict(&GitConflictParams {
                project_id: f.project.clone(),
                worktree: None,
                path: path.to_owned(),
            })
            .unwrap();
        f.write
            .resolve(
                f.caller(),
                GitConflictResolveParams {
                    project_id: f.project.clone(),
                    path: path.to_owned(),
                    side: Some(ConflictChoice {
                        pick: ConflictPick::Theirs,
                        expected_version: shown.version,
                    }),
                    ..GitConflictResolveParams::default()
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(r.git(&["ls-files", "--unmerged"]), "");
    assert_eq!(r.git(&["cat-file", "blob", ":--ours"]), "theirs\n");
    assert_eq!(r.rev_parse(":--cached"), two);
}
