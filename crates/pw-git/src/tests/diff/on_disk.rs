//! 커밋의 파일 ↔ 작업 폴더의 파일(`from` 커밋 · `to` 작업 트리 · `pair`): 추적하는 파일은 `git diff <커밋> -- <경로>` 와 같은 hunk 이고,
//! 추적하지 않는 파일 · 이름이 바뀐 파일도 견주며, 저장소 밖은 읽지 않는다.

use super::*;
use crate::diff::methods::GitDiffPair;

fn pair(repo: &Repo, rev: &str, old: &str, new: &str) -> Result<Vec<DiffFile>, pw_rpc::RpcError> {
    let params = GitDiffParams {
        pair: Some(GitDiffPair {
            old_path: old.to_owned(),
            new_path: new.to_owned(),
        }),
        ..repo.params(Some(commit(rev)), DiffSide::WorkTree)
    };
    repo.f.git.diff(&params).map(|d| d.files)
}

fn lines(file: &DiffFile) -> Vec<String> {
    file.hunks
        .iter()
        .flat_map(|h| &h.lines)
        .map(|l| l.text.clone())
        .collect()
}

#[test]
fn a_file_of_a_commit_is_compared_with_the_file_on_disk() {
    let r = TestRepo::with_commit();
    let first = r.commit_file("-rf", "one\ntwo\n", "first");
    r.commit_file("-rf", "one\nTWO\n", "second");
    r.git(&["rm", "--quiet", "--cached", "--", "-rf"]);
    r.write("-rf", "one\nTWO\nthree\n");
    r.write("new name.txt", "one\ntwo\n");
    r.write("same.txt", "x");
    let repo = Repo::new(r);

    // 스테이징에서 지웠어도 디스크의 것을 본다. `-` 로 시작하는 이름도 경로다.
    let got = pair(&repo, &first, "-rf", "-rf").unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].status, FileStatus::Modified);
    assert_eq!((got[0].added, got[0].removed), (2, 1));
    assert_eq!(lines(&got[0]), ["one", "two", "TWO", "three"]);
    assert_eq!(got[0].new_id, None);

    let moved = pair(&repo, &first, "-rf", "new name.txt").unwrap();
    assert_eq!(moved[0].status, FileStatus::Renamed);
    assert_eq!((moved[0].added, moved[0].removed), (0, 0));

    let gone = pair(&repo, &first, "-rf", "nowhere.txt").unwrap();
    assert_eq!(gone[0].status, FileStatus::Deleted);
    let added = pair(&repo, &first, "nowhere.txt", "same.txt").unwrap();
    assert_eq!(added[0].status, FileStatus::Added);
    assert!(pair(&repo, &first, "no", "no").unwrap().is_empty());
}

#[test]
fn an_unchanged_file_has_no_difference_even_with_converted_line_ends() {
    let r = TestRepo::with_commit();
    let lf = r.commit_file("lf.txt", "a\nb\n", "lf");
    let crlf = r.commit_file("crlf.txt", "a\r\nb\r\n", "crlf");
    r.git(&["config", "core.autocrlf", "true"]);
    r.write("lf.txt", "a\r\nb\r\n");
    let repo = Repo::new(r);
    assert_eq!(pair(&repo, &lf, "lf.txt", "lf.txt").unwrap(), []);
    assert_eq!(pair(&repo, &crlf, "crlf.txt", "crlf.txt").unwrap(), []);
}

#[test]
fn it_never_reads_outside_the_repository_and_needs_one_file() {
    let r = TestRepo::with_commit();
    let rev = r.commit_file("dir/file.txt", "inside\n", "file");
    let outside = r.base().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("file.txt"), "SECRET\n").unwrap();
    fs::remove_dir_all(r.root().join("dir")).unwrap();
    std::os::unix::fs::symlink(&outside, r.root().join("dir")).unwrap();
    std::os::unix::fs::symlink(outside.join("file.txt"), r.root().join("link")).unwrap();
    let repo = Repo::new(r);

    let refused = pair(&repo, &rev, "dir/file.txt", "dir/file.txt").unwrap_err();
    assert!(format!("{refused:?}").contains("symlink"), "{refused:?}");
    // 링크는 가리키는 글자만 견준다.
    let link = pair(&repo, &rev, "dir/file.txt", "link").unwrap();
    assert_eq!(link[0].status, FileStatus::TypeChanged);
    assert!(!format!("{link:?}").contains("SECRET"), "{link:?}");
    for path in ["../outside/file.txt", "/etc/hosts"] {
        let got = pair(&repo, &rev, "dir/file.txt", path);
        assert!(got.is_err(), "{path}: {got:?}");
    }

    let whole = repo.params(Some(commit(&rev)), DiffSide::WorkTree);
    let refused = repo.f.git.diff(&whole).unwrap_err();
    assert!(format!("{refused:?}").contains("`pair`"), "{refused:?}");
}
