//! `git.combinedChanges`: Git 로그에서 고른 커밋 여럿의 합친 변경 파일. 이어진 범위는 진짜 git 의 `git diff <옛것>^ <새것>` 과
//! 견주고, 떨어진 선택 · 같은 파일을 여러 커밋이 바꿈 · 더했다가 지움 · 머지 커밋 · 이름 바뀜은 정한 뜻대로인지 본다. 목록의 줄을
//! 열면(`git.diff` 의 `pair`) 그 줄이 말하는 짝이 나오는지도 본다. 무작위 이력은 `random.rs`.

mod random;

use super::*;
use crate::diff::combined::COMBINED_COMMITS_MAX;
use crate::diff::methods::{
    CombinedFile, GitCombinedChanges, GitCombinedChangesParams, GitDiffPair, stoppable,
};

impl Repo {
    /// `commits` 는 로그 차례(새것부터)다.
    fn combined(&self, commits: &[&str]) -> Result<GitCombinedChanges, pw_rpc::RpcError> {
        self.combined_until(commits, &|| false)
    }

    fn combined_until(
        &self,
        commits: &[&str],
        stopped: &dyn Fn() -> bool,
    ) -> Result<GitCombinedChanges, pw_rpc::RpcError> {
        let params = GitCombinedChangesParams {
            project_id: self.id.clone(),
            worktree: None,
            commits: commits.iter().map(|c| (*c).to_owned()).collect(),
        };
        self.f.git.combined_changes(&params, stopped)
    }

    /// 목록의 줄을 여는 요청(`apps/desktop/src/git/log/commit-detail.tsx` 의 `combinedDiffSpec` 과 같은 꼴).
    fn open_params(&self, f: &CombinedFile) -> GitDiffParams {
        let from = f.old_commit.as_deref().map_or(DiffSide::Empty, commit);
        GitDiffParams {
            pair: Some(GitDiffPair {
                old_path: f.old_path.clone().unwrap_or_else(|| f.path.clone()),
                new_path: f.path.clone(),
            }),
            ..self.params(Some(from), commit(&f.new_commit))
        }
    }

    fn open(&self, f: &CombinedFile) -> DiffFile {
        let mut files = self.f.git.diff(&self.open_params(f)).unwrap().files;
        assert_eq!(files.len(), 1, "{f:?} opens as one file, not {files:?}");
        files.remove(0)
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

/// 목록이 이름 바뀜으로 이은 파일은, 양끝의 닮음이 50% 를 밑돌아도 그 옛 파일과 견줘 열린다.
#[test]
fn a_renamed_file_rewritten_later_opens_against_the_file_it_came_from() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["mv", "a.txt", "z.txt"]);
    let c1 = r.commit_all("a → z");
    r.write("z.txt", &(numbered(1..=18) + &numbered(101..=112)));
    let c2 = r.commit_all("rewrite a part");
    r.write("z.txt", &(numbered(1..=6) + &numbered(101..=124)));
    let c3 = r.commit_all("rewrite more");
    let repo = Repo::new(r);
    // 양끝만 보면 짝이 지어지지 않는 이력이어야 이 시험에 뜻이 있다.
    assert_eq!(
        git_shape(&repo.r, &base, &c3),
        vec![
            (FileStatus::Deleted, "a.txt".into(), None),
            (FileStatus::Added, "z.txt".into(), None),
        ]
    );
    let files = repo.files(&[&c3, &c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Renamed, "z.txt".into(), Some("a.txt".into()))]
    );
    let opened = repo.open(&files[0]);
    assert_eq!(opened.status, FileStatus::Renamed);
    assert_eq!(
        (opened.path.as_str(), opened.old_path.as_deref()),
        ("z.txt", Some("a.txt"))
    );
    // 줄 1 ~ 6 은 그대로고 나머지 24줄이 바뀌었다 — 더한 파일로 열리면 30줄이 모두 더한 줄이다.
    assert_eq!((opened.added, opened.removed), (24, 24));
}

/// 옮긴 뒤 옛 자리에 다른 파일이 생기면 목록은 수정 + 추가이고, 각 줄이 제 경로로 열린다.
#[test]
fn a_new_file_at_the_old_path_of_a_rename_is_listed_and_opened_on_its_own() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["mv", "a.txt", "z.txt"]);
    let c1 = r.commit_all("a → z");
    r.write("a.txt", "another file\n");
    r.write("z.txt", &numbered(1..=31));
    let c2 = r.commit_all("new a, edit z");
    let repo = Repo::new(r);
    let files = repo.files(&[&c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![
            (FileStatus::Modified, "a.txt".into(), None),
            (FileStatus::Added, "z.txt".into(), None),
        ]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c2));
    let (a, z) = (repo.open(&files[0]), repo.open(&files[1]));
    assert_eq!((a.path.as_str(), a.added, a.removed), ("a.txt", 1, 30));
    assert_eq!((z.path.as_str(), z.added, z.removed), ("z.txt", 31, 0));
}

/// 사이의 커밋을 고르지 않아도 이름 바뀜 줄은 제 짝으로 열린다(옛 자리에 새 파일이 있는 커밋까지 가도).
#[test]
fn a_rename_across_a_gap_opens_its_own_pair() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    r.commit_all("base");
    r.git(&["mv", "a.txt", "z.txt"]);
    let c1 = r.commit_all("a → z");
    r.write("a.txt", "another file\n");
    r.commit_all("new a (not selected)");
    r.write("z.txt", &numbered(1..=31));
    let c3 = r.commit_all("edit z");
    let repo = Repo::new(r);
    let files = repo.files(&[&c3, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Renamed, "z.txt".into(), Some("a.txt".into()))]
    );
    let opened = repo.open(&files[0]);
    assert_eq!(opened.old_path.as_deref(), Some("a.txt"));
    assert_eq!((opened.added, opened.removed), (1, 0));
}

#[test]
fn a_pair_needs_two_commits_and_no_paths() {
    let r = TestRepo::with_commit();
    let c1 = r.commit_file("a.txt", "1\n", "one");
    let repo = Repo::new(r);
    let pair = |old: &str, new: &str| {
        Some(GitDiffPair {
            old_path: old.into(),
            new_path: new.into(),
        })
    };
    let ask = |params: GitDiffParams| repo.f.git.diff(&params);
    let commits = || repo.params(None, commit(&c1));
    let invalid = |params: GitDiffParams| {
        assert_eq!(ask(params).unwrap_err().code, pw_rpc::code::INVALID_PARAMS);
    };
    invalid(GitDiffParams {
        pair: pair("a.txt", "a.txt"),
        ..repo.params(None, DiffSide::WorkTree)
    });
    invalid(GitDiffParams {
        pair: pair("a.txt", "a.txt"),
        ..repo.params(None, DiffSide::Index)
    });
    invalid(GitDiffParams {
        pair: pair("a.txt", "a.txt"),
        paths: Some(vec!["a.txt".into()]),
        ..commits()
    });
    invalid(GitDiffParams {
        pair: pair("/a.txt", "a.txt"),
        ..commits()
    });
    // 양쪽에 다 없으면 바뀐 파일이 없다.
    let none = ask(GitDiffParams {
        pair: pair("no.txt", "no.txt"),
        ..commits()
    });
    assert!(none.unwrap().files.is_empty());
}

/// `a → b` 뒤 새 `a` 가 생기고 `b` 가 지워지면 남는 것은 `a` 의 수정 하나다.
#[test]
fn a_path_vacated_by_a_rename_and_filled_again_is_one_modification() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["mv", "a.txt", "b.txt"]);
    let c1 = r.commit_all("a → b");
    let c2 = r.commit_file("a.txt", "new a\n", "another a");
    r.git(&["rm", "-q", "b.txt"]);
    let c3 = r.commit_all("delete b");
    let repo = Repo::new(r);
    let files = repo.files(&[&c3, &c2, &c1]);
    assert_eq!(
        shape(&files),
        vec![(FileStatus::Modified, "a.txt".into(), None)]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &c3));
}

/// 곁가지가 이름을 바꾼 뒤 지운 파일은 머지까지 골라도 지움 한 줄이다.
#[test]
fn a_file_renamed_then_deleted_on_a_side_branch_is_one_deletion() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["checkout", "-q", "-b", "side"]);
    r.git(&["mv", "a.txt", "b.txt"]);
    let s1 = r.commit_all("a → b");
    r.git(&["rm", "-q", "b.txt"]);
    let s2 = r.commit_all("delete b");
    r.git(&["checkout", "-q", "main"]);
    let m1 = r.commit_file("main.txt", "m\n", "main moves");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.head();
    let repo = Repo::new(r);
    let files = repo.files(&[&merge, &m1, &s2, &s1]);
    assert_eq!(
        shape(&files),
        vec![
            (FileStatus::Deleted, "a.txt".into(), None),
            (FileStatus::Added, "main.txt".into(), None),
        ]
    );
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &merge));
}

/// 본줄이 이름을 바꾼 파일을 곁가지가 옛 이름으로 고쳤으면, 어느 갈래를 먼저 합치든 이름 바뀜 하나다.
#[test]
fn a_side_branch_edit_of_a_file_renamed_on_main_is_one_rename_in_either_order() {
    let r = TestRepo::with_commit();
    r.write("a.txt", &numbered(1..=30));
    let base = r.commit_all("base");
    r.git(&["checkout", "-q", "-b", "side"]);
    r.write("a.txt", &numbered(1..=31));
    let side = r.commit_all("edit a");
    r.git(&["checkout", "-q", "main"]);
    r.git(&["mv", "a.txt", "b.txt"]);
    let main = r.commit_all("a → b");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.head();
    let repo = Repo::new(r);
    for order in [[&merge, &side, &main], [&merge, &main, &side]] {
        let files = repo.files(&order.map(String::as_str));
        assert_eq!(
            shape(&files),
            vec![(FileStatus::Renamed, "b.txt".into(), Some("a.txt".into()))]
        );
        assert_eq!(shape(&files), git_shape(&repo.r, &base, &merge));
        assert_eq!(repo.open(&files[0]).added, 1);
    }
}

/// 범위의 앞보다 먼저 갈라진 갈래를 머지까지 고르면, 옛 쪽은 갈라진 자리가 아니라 범위의 앞이다 — 고르지 않은 본줄 커밋의 변경이
/// diff 에 섞이지 않는다.
#[test]
fn a_branch_forked_before_the_range_is_compared_with_the_range_start() {
    let r = TestRepo::with_commit();
    r.write("f.txt", &numbered(1..=30));
    r.commit_all("fork point");
    r.git(&["checkout", "-q", "-b", "side"]);
    r.write("f.txt", &(numbered(1..=30) + "side\n"));
    let side = r.commit_all("edit the end");
    r.git(&["checkout", "-q", "main"]);
    r.write("f.txt", &("main\n".to_owned() + &numbered(1..=30)));
    let base = r.commit_all("edit the start (not selected)");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.head();
    let repo = Repo::new(r);
    let files = repo.files(&[&merge, &side]);
    assert_eq!(shape(&files), git_shape(&repo.r, &base, &merge));
    let opened = repo.open(&files[0]);
    assert_eq!((opened.added, opened.removed), (1, 0));
}

/// 범위의 앞보다 옛 커밋도 (곁가지를 거쳐 이어지게) 골랐으면 양끝으로 맞추지 않는다 — 맞추면 그 커밋만 바꾼 파일이 사라진다.
#[test]
fn an_older_commit_reached_through_a_side_branch_keeps_its_own_files() {
    let r = TestRepo::with_commit();
    let old = r.commit_file("old.txt", "o\n", "older, on main");
    r.git(&["checkout", "-q", "-b", "side"]);
    let side = r.commit_file("side.txt", "s\n", "side");
    r.git(&["checkout", "-q", "main"]);
    r.commit_file("main.txt", "m\n", "main moves (not selected)");
    r.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let merge = r.head();
    let repo = Repo::new(r);
    assert_eq!(
        shape(&repo.files(&[&merge, &side, &old])),
        vec![
            (FileStatus::Added, "old.txt".into(), None),
            (FileStatus::Added, "side.txt".into(), None),
        ]
    );
}

/// 위와 같은 고름에서, `base` 가 그 옛 커밋보다 이른 시각이어도(시계가 틀린 기기) 옛 커밋의 파일이 남는다.
#[test]
fn an_older_commit_is_found_behind_a_commit_with_a_skewed_clock() {
    let r = TestRepo::with_commit();
    let at = |time: u32, args: &[&str]| {
        let status = r
            .command_in(r.root())
            .env(
                "GIT_COMMITTER_DATE",
                format!("{} +0000", 1_700_000_000 + time),
            )
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
        r.head()
    };
    let add = |path: &str| {
        r.write(path, "x\n");
        r.git(&["add", path]);
    };
    add("old.txt");
    let old = at(100, &["commit", "-qm", "older, on main"]);
    r.git(&["checkout", "-q", "-b", "side"]);
    add("side.txt");
    let side = at(150, &["commit", "-qm", "side"]);
    r.git(&["checkout", "-q", "main"]);
    add("main.txt");
    at(10, &["commit", "-qm", "a wrong clock (not selected)"]);
    let merge = at(200, &["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    let repo = Repo::new(r);
    assert_eq!(
        shape(&repo.files(&[&merge, &side, &old])),
        vec![
            (FileStatus::Added, "old.txt".into(), None),
            (FileStatus::Added, "side.txt".into(), None),
        ]
    );
}

/// 멈추라면 다음 커밋으로 넘어가기 전에 `CANCELLED` 로 끝난다.
#[test]
fn it_stops_between_commits() {
    let r = TestRepo::with_commit();
    let commits: Vec<String> = (0..6)
        .map(|i| r.commit_file("f.txt", &format!("{i}\n"), "edit"))
        .collect();
    let repo = Repo::new(r);
    let commits: Vec<&str> = commits.iter().rev().map(String::as_str).collect();
    let asked = std::cell::Cell::new(0);
    let err = repo
        .combined_until(&commits, &|| {
            asked.set(asked.get() + 1);
            asked.get() == 3
        })
        .unwrap_err();
    assert_eq!(err.code, pw_rpc::code::CANCELLED);
    assert_eq!(
        asked.get(),
        3,
        "it asks before each commit and does not go on"
    );
}

/// 부른 쪽이 취소해 future 가 버려지면 블로킹 스레드의 물음이 참이 된다(시간이 아니라 그 사건을 기다린다).
#[tokio::test]
async fn dropping_the_call_tells_the_worker_to_stop() {
    let (started, has_started) = tokio::sync::oneshot::channel();
    let (ended, has_ended) = tokio::sync::oneshot::channel();
    let call = tokio::spawn(stoppable(move |stopped| {
        started.send(()).unwrap();
        while !stopped() {
            std::thread::yield_now();
        }
        ended.send(()).unwrap();
        Ok(())
    }));
    has_started.await.unwrap();
    call.abort();
    has_ended.await.unwrap();
}
