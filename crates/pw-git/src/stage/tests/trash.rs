//! `git.trashUntracked`: 고른 것 가운데 지금도 추적하지 않는 파일만 휴지통으로 옮긴다. 사람의 휴지통 대신 임시 폴더로 옮긴다.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::proceed;
use crate::stage::methods::{GitTrashUntrackedParams, GitTrashUntrackedResult};
use crate::testing::write::{Window, WriteFixture};
use crate::write::{GitPromptAnswer, GitPromptRequest, WriteError};

/// 휴지통 자리. 옮긴 것을 차례대로 적는다.
struct Bin {
    dir: tempfile::TempDir,
    moved: Arc<Mutex<Vec<PathBuf>>>,
}

fn bin(f: &WriteFixture) -> Bin {
    let dir = tempfile::tempdir().unwrap();
    let moved = Arc::new(Mutex::new(Vec::new()));
    let (to, log) = (dir.path().to_path_buf(), Arc::clone(&moved));
    *f.write.trash_mover.lock().unwrap() = Some(Arc::new(move |path: &Path| {
        let n = log.lock().unwrap().len();
        std::fs::rename(path, to.join(n.to_string())).map_err(|e| e.to_string())?;
        log.lock().unwrap().push(path.to_path_buf());
        Ok(())
    }));
    Bin { dir, moved }
}

async fn trash(f: &WriteFixture, paths: &[&str]) -> GitTrashUntrackedResult {
    f.write
        .trash_untracked(f.caller(), params(f, paths, true))
        .await
        .unwrap()
}

fn params(f: &WriteFixture, paths: &[&str], confirmed: bool) -> GitTrashUntrackedParams {
    GitTrashUntrackedParams {
        project_id: f.project.clone(),
        worktree: None,
        paths: paths.iter().map(|p| (*p).to_owned()).collect(),
        confirmed,
    }
}

fn there(f: &WriteFixture, path: &str) -> bool {
    std::fs::symlink_metadata(f.repo.root().join(path)).is_ok()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_chosen_untracked_files_go_to_the_trash() {
    let f = WriteFixture::new(true);
    let bin = bin(&f);
    let _window = proceed(&f);
    let odd = ["-rf", "한글 파일.txt", "줄\n바꿈", "*.txt", "dir/new.txt"];
    for path in odd {
        f.repo.write(path, path);
    }
    f.repo.write("other.txt", "stays");
    let done = trash(&f, &odd).await;
    assert_eq!(done.removed, odd);
    assert!(done.kept.is_empty() && done.failed.is_empty(), "{done:?}");
    for (n, path) in odd.iter().enumerate() {
        assert!(!there(&f, path), "{path}");
        let kept = std::fs::read_to_string(bin.dir.path().join(n.to_string())).unwrap();
        assert_eq!(kept, *path, "the content is in the trash");
    }
    // 글롭으로 읽히지 않았다. 비게 된 폴더는 그대로 둔다.
    assert!(there(&f, "other.txt") && there(&f, "dir"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_no_longer_untracked_is_left_alone() {
    let f = WriteFixture::new(true);
    f.repo
        .commit_file(".gitignore", "*.env\nbuild/\n", "ignore");
    let bin = bin(&f);
    let _window = proceed(&f);
    for path in [
        "staged.txt",
        "intent.txt",
        "secret.env",
        "build/out.bin",
        "folder/a.txt",
        "folder/secret.env",
        "nested/file.txt",
    ] {
        f.repo.write(path, "keep me");
    }
    f.repo.git(&["add", "staged.txt"]);
    f.repo.git(&["add", "--intent-to-add", "intent.txt"]);
    f.repo.git(&["init", "--quiet", "nested"]);
    let asked = [
        "README.md",
        "staged.txt",
        "intent.txt",
        "secret.env",
        "build",
        "build/out.bin",
        // 폴더째 옮기면 그 안의 무시된 파일까지 사라진다.
        "folder",
        "nested",
        "nested/file.txt",
        "gone.txt",
    ];
    let done = trash(&f, &asked).await;
    assert_eq!(done.kept, asked);
    assert!(
        done.removed.is_empty() && done.failed.is_empty(),
        "{done:?}"
    );
    assert!(bin.moved.lock().unwrap().is_empty());
    for path in &asked[..asked.len() - 1] {
        assert!(there(&f, path), "{path}");
    }
}

/// 확인하는 동안(또는 앞 파일을 옮기는 동안) 터미널에서 `git add` 했다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_added_meanwhile_is_kept() {
    let f = WriteFixture::new(true);
    f.repo.write("a.txt", "a");
    f.repo.write("b.txt", "b");
    let root = f.repo.root().to_path_buf();
    let moved = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&moved);
    *f.write.trash_mover.lock().unwrap() = Some(Arc::new(move |path: &Path| {
        log.lock().unwrap().push(path.to_path_buf());
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
        let added = std::process::Command::new("git")
            .args(["add", "b.txt"])
            .current_dir(&root)
            .status()
            .unwrap();
        assert!(added.success());
        Ok(())
    }));
    let _window = proceed(&f);
    let done = trash(&f, &["a.txt", "b.txt"]).await;
    assert_eq!(done.removed, ["a.txt"]);
    assert_eq!(done.kept, ["b.txt"]);
    assert_eq!(moved.lock().unwrap().len(), 1);
    assert!(there(&f, "b.txt"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_the_trash_refuses_stays_and_the_others_go() {
    let f = WriteFixture::new(true);
    f.repo.write("no.txt", "stays");
    f.repo.write("yes.txt", "goes");
    *f.write.trash_mover.lock().unwrap() = Some(Arc::new(|path: &Path| {
        if path.ends_with("no.txt") {
            return Err("this volume has no trash".into());
        }
        std::fs::remove_file(path).map_err(|e| e.to_string())
    }));
    let _window = proceed(&f);
    let done = trash(&f, &["no.txt", "yes.txt"]).await;
    assert_eq!(done.removed, ["yes.txt"]);
    assert_eq!(done.failed.len(), 1, "{done:?}");
    assert_eq!(done.failed[0].path, "no.txt");
    assert_eq!(
        done.failed[0].reason,
        pw_fs::ops::FsTrashReason::Unavailable
    );
    assert_eq!(
        std::fs::read_to_string(f.repo.root().join("no.txt")).unwrap(),
        "stays"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn links_lose_only_themselves_and_nothing_outside_is_reached() {
    let f = WriteFixture::new(true);
    let bin = bin(&f);
    let _window = proceed(&f);
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("precious.txt"), "precious").unwrap();
    f.repo.write("real.txt", "real");
    let link = |to: &Path, at: &str| {
        std::os::unix::fs::symlink(to, f.repo.root().join(at)).unwrap();
    };
    link(Path::new("real.txt"), "inside-link");
    link(outside.path(), "outside-dir");
    link(&outside.path().join("precious.txt"), "outside-file");

    let done = trash(
        &f,
        &[
            "inside-link",
            "outside-dir",
            "outside-file",
            "outside-dir/precious.txt",
        ],
    )
    .await;
    assert_eq!(done.removed, ["inside-link"]);
    assert!(there(&f, "real.txt"), "the link's target stays");
    // 밖을 가리키는 링크는 파일 서비스가 거절한다. 링크 아래의 경로는 추적하지 않는 파일이 아니다.
    let failed: Vec<_> = done.failed.iter().map(|x| x.path.as_str()).collect();
    assert_eq!(failed, ["outside-dir", "outside-file"]);
    assert_eq!(done.kept, ["outside-dir/precious.txt"]);
    assert_eq!(bin.moved.lock().unwrap().len(), 1);
    assert_eq!(
        std::fs::read_to_string(outside.path().join("precious.txt")).unwrap(),
        "precious"
    );

    for path in ["../precious.txt", "/etc/hosts", "a/../../b", "", "a\\b"] {
        let refused = f
            .write
            .trash_untracked(f.caller(), params(&f, &["real.txt", path], true))
            .await
            .unwrap_err();
        assert!(matches!(refused, WriteError::Rpc(_)), "{path}: {refused:?}");
    }
    assert!(there(&f, "real.txt"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_goes_without_the_confirmation_or_past_an_unsaved_document() {
    let f = WriteFixture::new(true);
    let bin = bin(&f);
    f.repo.write("draft.txt", "on disk");
    let refused = f
        .write
        .trash_untracked(f.caller(), params(&f, &["draft.txt"], false))
        .await
        .unwrap_err();
    assert!(matches!(refused, WriteError::Rpc(_)), "{refused:?}");

    // 창이 저장하지 않은 문서를 보이고 사람이 그만두었다. 창에는 이 파일만 묻는다.
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    let window = Window::open(&f.write, &f.project, move |request| {
        if let GitPromptRequest::Unsaved { paths, .. } = &request {
            log.lock().unwrap().push(paths.clone());
        }
        Some(GitPromptAnswer::Cancel)
    });
    let refused = f
        .write
        .trash_untracked(f.caller(), params(&f, &["draft.txt"], true))
        .await
        .unwrap_err();
    assert!(matches!(refused, WriteError::Cancelled), "{refused:?}");
    drop(window);
    assert_eq!(*asked.lock().unwrap(), [Some(vec!["draft.txt".to_owned()])]);
    assert!(there(&f, "draft.txt") && bin.moved.lock().unwrap().is_empty());
}
