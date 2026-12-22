//! `git.combinedChanges`: Git 로그에서 고른 커밋 여럿의 합친 변경 파일. 이어진 범위는 진짜 git 의 `git diff <옛것>^ <새것>` 과
//! 견주고, 떨어진 선택 · 같은 파일을 여러 커밋이 바꿈 · 더했다가 지움 · 머지 커밋 · 이름 바뀜은 정한 뜻대로인지 본다.

use super::*;
use crate::diff::combined::COMBINED_COMMITS_MAX;
use crate::diff::methods::{CombinedFile, GitCombinedChanges, GitCombinedChangesParams};

impl Repo {
    /// `commits` 는 로그 차례(새것부터)다.
    fn combined(&self, commits: &[&str]) -> Result<GitCombinedChanges, pw_rpc::RpcError> {
        self.f.git.combined_changes(&GitCombinedChangesParams {
            project_id: self.id.clone(),
            worktree: None,
            commits: commits.iter().map(|c| (*c).to_owned()).collect(),
        })
    }

    fn files(&self, commits: &[&str]) -> Vec<CombinedFile> {
        self.combined(commits).unwrap().files
    }
}

/// 견줄 꼴: 상태 · 경로 · 옛 경로.
fn shape(files: &[CombinedFile]) -> Vec<(FileStatus, String, Option<String>)> {
    files
        .iter()
        .map(|f| (f.status, f.path.clone(), f.old_path.clone()))
        .collect()
}

fn git_shape(r: &TestRepo, from: &str, to: &str) -> Vec<(FileStatus, String, Option<String>)> {
    let mut out: Vec<_> = git_patches(r, &[from, to])
        .into_iter()
        .map(|p| (p.status, p.path, p.old_path))
        .collect();
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

fn numbered(range: std::ops::RangeInclusive<u32>) -> String {
    range.map(|i| format!("line {i}\n")).collect()
}

fn file<'a>(files: &'a [CombinedFile], path: &str) -> &'a CombinedFile {
    files
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| panic!("{path} is not in {files:?}"))
}

#[test]
fn a_contiguous_range_matches_git_diff_from_the_oldest_parent_to_the_newest() {
    let r = TestRepo::with_commit();
    r.write("keep.txt", &numbered(1..=10));
    r.write("gone.txt", "bye\n");
    r.write("old/name.txt", &numbered(1..=20));
    let base = r.commit_all("base");
    r.write("keep.txt", &numbered(1..=11));
    r.write("new.txt", "new\n");
    let c1 = r.commit_all("one");
    fs::create_dir_all(r.root().join("new")).unwrap();
    r.git(&["mv", "old/name.txt", "new/name.txt"]);
    r.git(&["rm", "-q", "gone.txt"]);
    let c2 = r.commit_all("two");
    r.write("keep.txt", &numbered(1..=12));
    r.write("new.txt", "newer\n");
    let c3 = r.commit_all("three");
    let repo = Repo::new(r);
    let result = repo.combined(&[&c3, &c2, &c1]).unwrap();
    assert_eq!(result.commits, vec![c3.clone(), c2, c1]);
    assert_eq!(shape(&result.files), git_shape(&repo.r, &base, &c3));
    let keep = file(&result.files, "keep.txt");
    assert_eq!(keep.old_commit.as_deref(), Some(base.as_str()));
    assert_eq!(keep.new_commit, c3);
}

#[test]
fn a_range_from_the_root_commit_starts_at_the_empty_tree() {
    let r = TestRepo::new();
    let root = r.commit_file("a.txt", "one\n", "root");
    r.write("a.txt", "two\n");
    r.write("b.txt", "b\n");
    let next = r.commit_all("next");
    let repo = Repo::new(r);
    let files = repo.files(&[&next, &root]);
    assert_eq!(shape(&files), git_shape(&repo.r, EMPTY_TREE, &next));
    let a = file(&files, "a.txt");
    assert_eq!(a.status, FileStatus::Added);
    assert_eq!(a.old_commit, None);
    assert_eq!(a.new_commit, next);
    // 그 파일의 diff 는 빈 트리 → 마지막 커밋으로 연다.
    let diff = repo.diff(Some(DiffSide::Empty), commit(&next));
    assert_eq!(diff.old_commit, None);
    assert_eq!(
        shape_of_diff(&diff),
        git_shape(&repo.r, EMPTY_TREE, &next),
        "the empty side is the empty tree"
    );
}

fn shape_of_diff(diff: &GitDiff) -> Vec<(FileStatus, String, Option<String>)> {
    diff.files
        .iter()
        .map(|f| (f.status, f.path.clone(), f.old_path.clone()))
        .collect()
}

#[test]
fn a_gap_leaves_out_files_only_the_unselected_commit_changed() {
    let r = TestRepo::with_commit();
    r.write("shared.txt", &numbered(1..=10));
    r.write("between.txt", "x\n");
    let base = r.commit_all("base");
    r.write("shared.txt", &numbered(1..=11));
    r.write("first.txt", "first\n");
    let a = r.commit_all("a");
    // 고르지 않는 커밋: shared.txt 도 바꾸고 between.txt 만 따로 바꾼다.
    r.write("shared.txt", &numbered(1..=12));
    r.write("between.txt", "y\n");
    r.commit_all("b (not selected)");
    r.write("shared.txt", &numbered(1..=13));
    let c = r.commit_all("c");
    let repo = Repo::new(r);
    let files = repo.files(&[&c, &a]);
    assert_eq!(
        shape(&files),
        vec![
            (FileStatus::Added, "first.txt".into(), None),
            (FileStatus::Modified, "shared.txt".into(), None),
        ],
        "between.txt is changed only by the unselected commit"
    );
    // shared.txt 는 처음 바꾼 커밋의 부모 → 마지막으로 바꾼 커밋 — 사이 커밋의 변경도 그 diff 에 든다.
    let shared = file(&files, "shared.txt");
    assert_eq!(shared.old_commit.as_deref(), Some(base.as_str()));
    assert_eq!(shared.new_commit, c);
    let first = file(&files, "first.txt");
    assert_eq!(first.old_commit.as_deref(), Some(base.as_str()));
    assert_eq!(first.new_commit, a);
}

#[test]
fn a_file_changed_by_several_commits_is_one_entry_spanning_them() {
    let r = TestRepo::with_commit();
    let base = r.commit_file("f.txt", "1\n", "base");
    let c1 = r.commit_file("f.txt", "2\n", "one");
    let c2 = r.commit_file("f.txt", "3\n", "two");
    let c3 = r.commit_file("other.txt", "o\n", "three");
    let repo = Repo::new(r);
    let files = repo.files(&[&c3, &c2, &c1]);
    let f = file(&files, "f.txt");
    assert_eq!(f.status, FileStatus::Modified);
    assert_eq!(f.old_commit.as_deref(), Some(base.as_str()));
    assert_eq!(
        f.new_commit, c2,
        "the last commit that changed it, not the newest selected"
    );
    assert_eq!(files.len(), 2);
}

#[test]
fn added_then_deleted_and_changed_then_reverted_files_drop_out() {
    let r = TestRepo::with_commit();
    r.write("back.txt", "same\n");
    let base = r.commit_all("base");
    r.write("temp.txt", "t\n");
    r.write("back.txt", "changed\n");
    let c1 = r.commit_all("add temp, change back");
    r.git(&["rm", "-q", "temp.txt"]);
    r.write("back.txt", "same\n");
    r.write("stays.txt", "s\n");
    let c2 = r.commit_all("remove temp, revert back");
    let repo = Repo::new(r);
    let files = repo.files(&[&c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Added, "stays.txt".into(), None)]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c2));
}

#[test]
fn deleted_then_added_again_is_a_modification() {
    let r = TestRepo::with_commit();
    let base = r.commit_file("f.txt", "old\n", "base");
    r.git(&["rm", "-q", "f.txt"]);
    let c1 = r.commit_all("delete");
    let c2 = r.commit_file("f.txt", "new\n", "add again");
    let repo = Repo::new(r);
    let files = repo.files(&[&c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Modified, "f.txt".into(), None)]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c2));
    assert_eq!(
        file(&files, "f.txt").old_commit.as_deref(),
        Some(base.as_str())
    );
}

#[test]
fn a_rename_chain_keeps_the_first_path_as_the_old_path() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["mv", "a.txt", "b.txt"]);
    let c1 = r.commit_all("a → b");
    r.write("b.txt", &numbered(1..=31));
    let c2 = r.commit_all("edit b");
    r.git(&["mv", "b.txt", "c.txt"]);
    let c3 = r.commit_all("b → c");
    let repo = Repo::new(r);
    let files = repo.files(&[&c3, &c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Renamed, "c.txt".into(), Some("a.txt".into()))]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c3));
    let c = file(&files, "c.txt");
    assert_eq!(c.old_commit.as_deref(), Some(base.as_str()));
    assert_eq!(c.new_commit, c3);
}

#[test]
fn a_merge_commit_is_compared_with_its_first_parent() {
    let r = TestRepo::with_commit();
    let base = r.commit_file("main.txt", "m\n", "base");
    r.git(&["checkout", "-q", "-b", "side"]);
    r.commit_file("side.txt", "s\n", "side");
    r.git(&["checkout", "-q", "main"]);
    let m1 = r.commit_file("main.txt", "m2\n", "main moves");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.rev_parse("HEAD");
    let after = r.commit_file("main.txt", "m3\n", "after");
    let repo = Repo::new(r);
    // 머지 커밋만: 첫 부모(main) 와 견주므로 side 가 더한 파일이다.
    assert_eq!(
        shape(&repo.files(&[&merge])),
        vec![(FileStatus::Added, "side.txt".into(), None)]
    );
    // 이어진 첫 부모 줄: base 다음부터 after 까지 = `git diff base after`.
    let files = repo.files(&[&after, &merge, &m1]);
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &after));
    assert_eq!(
        file(&files, "side.txt").old_commit.as_deref(),
        Some(m1.as_str())
    );
}

#[test]
fn a_merge_chosen_with_its_side_commits_lists_each_file_once() {
    let r = TestRepo::with_commit();
    r.write("edited.txt", &numbered(1..=10));
    r.write("gone.txt", "bye\n");
    r.write("old.txt", &numbered(20..=50));
    r.write("main.txt", "m\n");
    let base = r.commit_all("base");
    r.git(&["checkout", "-q", "-b", "side"]);
    r.write("added.txt", "a\n");
    r.write("edited.txt", &numbered(1..=11));
    r.git(&["rm", "-q", "gone.txt"]);
    r.git(&["mv", "old.txt", "new.txt"]);
    let side = r.commit_all("side");
    r.git(&["checkout", "-q", "main"]);
    let main = r.commit_file("main.txt", "m2\n", "main moves");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.rev_parse("HEAD");
    let repo = Repo::new(r);
    // 머지는 첫 부모와 견주므로 곁가지가 한 추가 · 지움 · 이름 바뀜이 머지에도 다시 나온다.
    for order in [[&merge, &main, &side], [&merge, &side, &main]] {
        let files = repo.files(&order.map(String::as_str));
        assert_eq!(shape(&files), git_shape(&repo.r, &base, &merge));
        assert_eq!(file(&files, "added.txt").new_commit, merge);
    }
}

#[test]
fn a_path_reused_after_a_renamed_file_is_deleted_is_a_new_file() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["mv", "a.txt", "b.txt"]);
    let c1 = r.commit_all("a → b");
    r.git(&["rm", "-q", "b.txt"]);
    let c2 = r.commit_all("delete b");
    let c3 = r.commit_file("b.txt", "unrelated\n", "another b");
    let repo = Repo::new(r);
    let files = repo.files(&[&c3, &c2, &c1]);
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c3));
}

#[test]
fn the_same_commit_twice_counts_once_and_too_many_commits_are_refused() {
    let r = TestRepo::with_commit();
    let c1 = r.commit_file("f.txt", "1\n", "one");
    let repo = Repo::new(r);
    let result = repo.combined(&[&c1, "HEAD"]).unwrap();
    assert_eq!(result.commits, vec![c1.clone()]);
    assert_eq!(
        shape(&result.files),
        vec![(FileStatus::Added, "f.txt".into(), None)]
    );

    let many: Vec<&str> = std::iter::repeat_n(c1.as_str(), COMBINED_COMMITS_MAX + 1).collect();
    let err = repo.combined(&many).unwrap_err();
    assert!(format!("{err:?}").contains("too many commits"), "{err:?}");
    assert!(repo.combined(&[]).is_err());
}

#[test]
fn generated_files_are_flagged() {
    let r = TestRepo::with_commit();
    r.write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    r.write("src.ts", "export {}\n");
    let c1 = r.commit_all("lock");
    let repo = Repo::new(r);
    let files = repo.files(&[&c1]);
    assert!(file(&files, "pnpm-lock.yaml").generated);
    assert!(!file(&files, "src.ts").generated);
}
