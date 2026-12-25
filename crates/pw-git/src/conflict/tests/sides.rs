//! 두 쪽이 누구의 것인가: 진짜 git 으로 멈춘 충돌마다 `sides` 의 이름과, 그 `mine` 을 골랐을 때 파일에 사람의 변경이 남는지 본다.
//! git 의 ours · theirs 는 rebase 에서 뒤집힌다 — ours 를 고르면 옮기던 내 커밋의 변경이 빠진다.

use std::fs;

use super::*;
use crate::conflict::methods::{
    ConflictChoice, ConflictPick, GitConflictParams, GitConflictResolveParams, GitConflictsParams,
};
use crate::conflict::sides::{ConflictSideName, ConflictSideRole, ConflictSides};
use crate::testing::write::{Window, WriteFixture};
use crate::write::{Askpass, GitPromptAnswer};

const PATH: &str = "conflict.txt";

fn stop(r: &TestRepo, args: &[&str]) {
    let out = r.try_git_in(r.root(), args);
    assert!(!out.status.success(), "git {args:?} should stop");
}

/// 충돌을 만든 저장소의 `sides`, 그리고 ours · theirs 를 각각 골랐을 때 파일의 내용.
fn read(start: fn(&TestRepo)) -> (ConflictSides, String, String) {
    let one = |pick: ConflictPick| {
        let repo = TestRepo::with_commit();
        start(&repo);
        block_on(async {
            let f = WriteFixture::with_repo(repo, true, Askpass::default());
            let _window = Window::open(&f.write, &f.project, |_| Some(GitPromptAnswer::Proceed));
            let git = f.write.git();
            let list = git
                .conflicts(&GitConflictsParams {
                    project_id: f.project.clone(),
                    worktree: None,
                })
                .unwrap();
            let detail = git
                .conflict(&GitConflictParams {
                    project_id: f.project.clone(),
                    worktree: None,
                    path: PATH.to_owned(),
                })
                .unwrap();
            assert_eq!(list.sides, detail.sides, "the list and the file agree");
            f.write
                .resolve(
                    f.caller(),
                    GitConflictResolveParams {
                        project_id: f.project.clone(),
                        path: PATH.to_owned(),
                        side: Some(ConflictChoice {
                            pick,
                            expected_version: detail.version,
                        }),
                        ..GitConflictResolveParams::default()
                    },
                )
                .await
                .unwrap();
            let text = fs::read_to_string(f.repo.root().join(PATH)).unwrap();
            (list.sides, text)
        })
    };
    let (sides, ours) = one(ConflictPick::Ours);
    let (again, theirs) = one(ConflictPick::Theirs);
    assert_eq!(sides, again, "the test repository is deterministic");
    (sides, ours, theirs)
}

/// 이름의 (역할, 브랜치, 제목).
fn name(n: &ConflictSideName) -> (ConflictSideRole, Option<&str>, Option<&str>) {
    (n.role, n.branch.as_deref(), n.subject.as_deref())
}

const HEAD_MAIN: (ConflictSideRole, Option<&str>, Option<&str>) =
    (ConflictSideRole::Head, Some("main"), None);

#[test]
fn a_merge_keeps_mine_on_the_checked_out_branch() {
    let (sides, ours, theirs) = read(|r| drop(r.start_conflicting_merge()));
    assert_eq!((ours.as_str(), theirs.as_str()), ("ours\n", "theirs\n"));
    assert_eq!(sides.mine, Some(ConflictPick::Ours));
    assert_eq!(name(&sides.ours), HEAD_MAIN);
    assert_eq!(
        name(&sides.theirs),
        (ConflictSideRole::Commit, Some("theirs"), Some("theirs"))
    );
}

#[test]
fn a_merge_names_the_branch_that_was_merged_when_several_point_at_it() {
    let (sides, ..) = read(|r| {
        r.diverge();
        r.git(&["branch", "another", "theirs"]);
        stop(r, &["merge", "theirs"]);
    });
    assert_eq!(sides.theirs.branch.as_deref(), Some("theirs"));
}

/// `main`(내 브랜치, 내용 `ours`)을 `theirs` 위로 옮긴다. git 의 ours 는 옮겨 갈 `theirs` 다.
fn assert_rebase(start: fn(&TestRepo), onto: &str) {
    let (sides, ours, theirs) = read(start);
    assert_eq!(
        (ours.as_str(), theirs.as_str()),
        ("theirs\n", "ours\n"),
        "git's ours drops my change in a rebase"
    );
    assert_eq!(sides.mine, Some(ConflictPick::Theirs));
    assert_eq!(
        name(&sides.ours),
        (ConflictSideRole::Onto, Some(onto), None)
    );
    assert_eq!(
        name(&sides.theirs),
        (ConflictSideRole::Commit, Some("main"), Some("ours"))
    );
}

#[test]
fn a_rebase_has_mine_on_the_replayed_commit() {
    assert_rebase(|r| drop(r.start_conflicting_rebase()), "theirs");
}

#[test]
fn a_rebase_with_the_apply_backend_has_mine_on_the_replayed_commit() {
    assert_rebase(
        |r| {
            r.diverge();
            stop(r, &["rebase", "--apply", "theirs"]);
        },
        "theirs",
    );
}

#[test]
fn a_pull_with_rebase_names_the_remote_branch() {
    assert_rebase(
        |r| {
            r.diverge();
            let remote = r.base().join("remote.git");
            let remote = remote.to_str().unwrap();
            r.git(&["init", "--quiet", "--bare", remote]);
            r.git(&["remote", "add", "origin", remote]);
            r.git(&["push", "--quiet", "origin", "theirs"]);
            r.git(&["branch", "--quiet", "-D", "theirs"]);
            stop(r, &["pull", "--quiet", "--rebase", "origin", "theirs"]);
        },
        "origin/theirs",
    );
}

/// `rebase -r` 의 merge 단계: HEAD 는 이미 옮긴 내 커밋이라 merge 와 같다.
#[test]
fn a_merge_step_inside_a_rebase_is_read_as_a_merge() {
    let (sides, ours, theirs) = read(|r| {
        r.commit_file(PATH, "base\n", "base");
        r.git(&["branch", "upstream"]);
        r.git(&["checkout", "--quiet", "-b", "side"]);
        r.commit_file(PATH, "side\n", "side");
        r.checkout("main");
        r.commit_file(PATH, "mine\n", "mine");
        stop(r, &["merge", "side"]);
        r.write(PATH, "resolved\n");
        r.commit_all("Merge branch 'side'");
        r.checkout("upstream");
        r.commit_file("other.txt", "upstream\n", "upstream");
        r.checkout("main");
        stop(r, &["rebase", "--rebase-merges", "upstream"]);
        assert!(r.root().join(".git/rebase-merge").is_dir());
    });
    assert_eq!((ours.as_str(), theirs.as_str()), ("mine\n", "side\n"));
    assert_eq!(sides.mine, Some(ConflictPick::Ours));
    assert_eq!(sides.theirs.subject.as_deref(), Some("side"));
}

#[test]
fn a_cherry_pick_keeps_mine_on_the_checked_out_branch() {
    let (sides, ours, theirs) = read(|r| drop(r.start_conflicting_cherry_pick()));
    assert_eq!((ours.as_str(), theirs.as_str()), ("ours\n", "theirs\n"));
    assert_eq!(sides.mine, Some(ConflictPick::Ours));
    assert_eq!(name(&sides.ours), HEAD_MAIN);
    assert_eq!(
        name(&sides.theirs),
        (ConflictSideRole::Commit, None, Some("theirs"))
    );
}

#[test]
fn a_revert_names_the_reverted_commit() {
    let (sides, ours, theirs) = read(|r| {
        r.commit_file(PATH, "before\n", "before");
        r.commit_file(PATH, "bad\n", "bad");
        r.commit_file(PATH, "later\n", "later");
        stop(r, &["revert", "--no-edit", "HEAD~1"]);
    });
    assert_eq!((ours.as_str(), theirs.as_str()), ("later\n", "before\n"));
    assert_eq!(sides.mine, Some(ConflictPick::Ours));
    assert_eq!(name(&sides.ours), HEAD_MAIN);
    assert_eq!(
        name(&sides.theirs),
        (ConflictSideRole::Revert, None, Some("bad"))
    );
}

#[test]
fn an_applied_mail_names_the_patch() {
    let (sides, ours, theirs) = read(|r| {
        r.diverge();
        let out = r.base().join("patches");
        let out = out.to_str().unwrap();
        r.git(&["format-patch", "--quiet", "-1", "theirs", "-o", out]);
        let patch = fs::read_dir(out).unwrap().next().unwrap().unwrap().path();
        stop(r, &["am", "--3way", patch.to_str().unwrap()]);
    });
    assert_eq!((ours.as_str(), theirs.as_str()), ("ours\n", "theirs\n"));
    assert_eq!(sides.mine, Some(ConflictPick::Ours));
    assert_eq!(name(&sides.ours), HEAD_MAIN);
    assert_eq!(
        name(&sides.theirs),
        (ConflictSideRole::Patch, None, Some("theirs"))
    );
}

/// 진행 중 작업이 없으면 어느 쪽이 내 것인지 정하지 않는다: stash 는 theirs, squash 는 ours 가 내 것이라 서로 반대다.
#[test]
fn a_conflict_without_an_operation_does_not_claim_a_side() {
    let (stash, ours, theirs) = read(|r| {
        r.commit_file(PATH, "base\n", "base");
        r.write(PATH, "my stash\n");
        r.git(&["stash", "--quiet"]);
        r.commit_file(PATH, "committed\n", "committed");
        stop(r, &["stash", "pop"]);
    });
    assert_eq!(
        (ours.as_str(), theirs.as_str()),
        ("committed\n", "my stash\n")
    );
    let (squash, ..) = read(|r| {
        r.diverge();
        stop(r, &["merge", "--squash", "theirs"]);
    });
    for sides in [stash, squash] {
        assert_eq!(sides.mine, None);
        assert_eq!(name(&sides.ours), HEAD_MAIN);
        assert_eq!(name(&sides.theirs), (ConflictSideRole::Unknown, None, None));
    }
}
