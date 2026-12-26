use rusqlite::TransactionBehavior;

use super::*;

const BUSY: Duration = Duration::from_secs(2);

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// `age` 초 전에 고친 파일.
fn aged(path: &Path, age: u64) {
    fs::write(path, path.file_name().unwrap().to_str().unwrap()).unwrap();
    set_age(path, age);
}

fn set_age(path: &Path, age: u64) {
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(age))
        .unwrap();
}

fn database(file: &Path) -> Connection {
    let conn = Connection::open(file).unwrap();
    conn.pragma_update_and_check(None, "journal_mode", "wal", |_| Ok(()))
        .unwrap();
    conn.execute_batch(
        "CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT);
         INSERT INTO t (x) VALUES ('one'), ('two');
         PRAGMA user_version = 4;",
    )
    .unwrap();
    conn
}

fn read(file: &Path) -> (u32, Vec<String>) {
    let conn = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let version = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    let rows = conn
        .prepare("SELECT x FROM t ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    (version, rows)
}

/// 쓰기 잠금을 쥔 연결이 있고 내용이 아직 `-wal` 에만 있어도, 복사본은 그 파일 하나로 온전하다.
#[test]
fn a_copy_holds_what_is_only_in_the_wal_and_stands_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    let mut conn = database(&file);
    let wal = fs::metadata(tmp.path().join("a.db-wal")).unwrap().len();
    assert!(wal > 0, "the rows are still in the wal");
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let pending = copy_database(&file, 4, BUSY).unwrap().unwrap();
    // 복사한 뒤에 고친 것은 들어가지 않는다.
    tx.execute_batch("INSERT INTO t (x) VALUES ('three')")
        .unwrap();
    let kept = pending.keep().unwrap();
    tx.commit().unwrap();

    assert_eq!(kept.path(), tmp.path().join("a.db.v4"));
    let alone = tempfile::tempdir().unwrap();
    let moved = alone.path().join("restored.db");
    fs::copy(kept.path(), &moved).unwrap();
    assert_eq!(read(&moved), (4, vec!["one".into(), "two".into()]));
    let check: String = Connection::open(&moved)
        .unwrap()
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check, "ok");
    kept.prune();
    assert_eq!(
        names(tmp.path()),
        ["a.db", "a.db-shm", "a.db-wal", "a.db.v4"]
    );
}

#[test]
fn an_empty_database_is_not_copied() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    drop(Connection::open(&file).unwrap());
    fs::write(&file, "").unwrap();
    assert!(copy_database(&file, 0, BUSY).unwrap().is_none());
    assert_eq!(names(tmp.path()), ["a.db"]);
}

/// 올리지 못하고 버린 복사본은 남지 않는다.
#[test]
fn a_copy_that_was_not_kept_is_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    drop(database(&file));
    drop(copy_database(&file, 4, BUSY).unwrap().unwrap());
    assert_eq!(names(tmp.path()), ["a.db"]);
}

/// 복사하다 죽은 앱이 남긴 조각은 다음 복사가 치운다.
#[test]
fn a_partial_copy_left_by_a_crash_is_replaced() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    drop(database(&file));
    fs::write(tmp.path().join("a.db.copying"), "half").unwrap();
    let kept = copy_database(&file, 4, BUSY)
        .unwrap()
        .unwrap()
        .keep()
        .unwrap();
    assert_eq!(read(kept.path()).1, ["one", "two"]);
    assert_eq!(names(tmp.path()), ["a.db", "a.db.v4"]);
}

/// 임시 이름 자리에 있는 폴더 · 링크는 우리 것이 아니다 — 건드리지 않고 그 이름을 대며 실패한다.
#[test]
fn something_else_at_the_partial_name_is_left_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    drop(database(&file));
    let partial = tmp.path().join("a.db.copying");
    fs::create_dir(&partial).unwrap();
    fs::write(partial.join("mine"), "x").unwrap();
    let error = copy_database(&file, 4, BUSY).map(drop).unwrap_err();
    assert!(error.to_string().contains("a.db.copying"), "{error}");
    assert_eq!(names(&partial), ["mine"]);

    #[cfg(unix)]
    {
        fs::remove_dir_all(&partial).unwrap();
        let target = tmp.path().join("target");
        fs::write(&target, "keep me").unwrap();
        std::os::unix::fs::symlink(&target, &partial).unwrap();
        assert!(copy_database(&file, 4, BUSY).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep me");
        assert!(fs::symlink_metadata(&partial).unwrap().is_symlink());
    }
}

/// 이미 있는 이름은 덮지 않는다 — 링크가 가리키는 곳도 쓰지 않는다.
#[test]
fn an_existing_copy_is_not_overwritten() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a.db");
    drop(database(&file));
    fs::write(tmp.path().join("a.db.v4"), "older").unwrap();
    let kept = copy_database(&file, 4, BUSY)
        .unwrap()
        .unwrap()
        .keep()
        .unwrap();
    assert_eq!(kept.path(), tmp.path().join("a.db.v4.1"));
    assert_eq!(
        fs::read_to_string(tmp.path().join("a.db.v4")).unwrap(),
        "older"
    );
}

#[cfg(unix)]
#[test]
fn a_copy_has_the_permissions_of_the_original() {
    use std::os::unix::fs::PermissionsExt;
    for mode in [0o600, 0o640, 0o644] {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("a.db");
        drop(database(&file));
        fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
        let pending = copy_database(&file, 4, BUSY).unwrap().unwrap();
        let kept = pending.keep().unwrap();
        let copied = fs::metadata(kept.path()).unwrap().permissions().mode() & 0o777;
        assert_eq!(copied, mode, "{copied:o}");
    }
}

/// 경로에 SQL 이나 URI 에서 뜻이 있는 글자가 있어도 그 자리에 복사한다.
#[test]
fn a_path_with_quotes_and_spaces_is_copied_in_place() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("한글 it's 100% #1");
    fs::create_dir(&dir).unwrap();
    let file = dir.join("a.db");
    drop(database(&file));
    let kept = copy_database(&file, 4, BUSY)
        .unwrap()
        .unwrap()
        .keep()
        .unwrap();
    assert_eq!(kept.path(), dir.join("a.db.v4"));
    assert_eq!(names(&dir), ["a.db", "a.db.v4"]);
}

#[test]
fn only_the_three_latest_copies_stay() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    // 번호와 버전은 순서가 아니다: 지운 번호를 다시 쓰고, 되살린 옛 파일을 다시 올리면 낮은 버전이 새것이다.
    aged(&at("a.db.v9"), 500);
    aged(&at("a.db.v2"), 400);
    aged(&at("a.db.v5.12"), 300);
    aged(&at("a.db.v5"), 200);
    aged(&at("a.db.v3.1"), 100);
    aged(&at("a.db.v3"), 0);
    prune(&at("a.db"), &at("a.db.v3"));
    assert_eq!(names(tmp.path()), ["a.db.v3", "a.db.v3.1", "a.db.v5"]);
}

/// 시계가 뒤로 가 방금 남긴 것이 가장 오래돼 보여도 그것은 지우지 않는다.
#[test]
fn the_copy_just_made_is_never_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    for (n, age) in [("a.db.v1", 10), ("a.db.v2", 20), ("a.db.v3", 30)] {
        aged(&at(n), age);
    }
    aged(&at("a.db.v4"), 9_999);
    prune(&at("a.db"), &at("a.db.v4"));
    assert_eq!(names(tmp.path()), ["a.db.v1", "a.db.v2", "a.db.v4"]);
}

/// 앱이 만드는 꼴과 조금이라도 다르면 세지도 지우지도 않는다. 모두 진짜 복사본보다 오래됐다.
#[test]
fn files_the_app_did_not_name_are_left_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    // Windows 는 이름 끝의 점을 떼어 진짜 복사본의 이름이 된다.
    let others: Vec<&str> = [
        "a.db",
        "a.db-wal",
        "a.db-upgrade",
        "a.db.copying",
        "a.db.corrupt",
        "a.db.corrupt.1",
        "a.db.v",
        "a.db.v+1",
        "a.db.v-1",
        "a.db.v01",
        "a.db.v1 copy",
        "a.db.v1.",
        "a.db.v1.0",
        "a.db.v1.01",
        "a.db.v1.1.1",
        "a.db.v1.bak",
        "a.db.v1a",
        "a.db.v99999999999",
        "a.db.vx",
        "b.db.v1",
        "my-a.db.v1",
        "xa.db.v1",
    ]
    .into_iter()
    .filter(|name| !(cfg!(windows) && name.ends_with('.')))
    .collect();
    for name in &others {
        aged(&at(name), 9_000);
    }
    for (n, age) in [
        ("a.db.v1", 40),
        ("a.db.v2", 30),
        ("a.db.v3", 20),
        ("a.db.v4", 0),
    ] {
        aged(&at(n), age);
    }
    prune(&at("a.db"), &at("a.db.v4"));
    let mut left: Vec<String> = others.iter().map(|s| (*s).to_owned()).collect();
    left.extend(["a.db.v2", "a.db.v3", "a.db.v4"].map(str::to_owned));
    left.sort();
    assert_eq!(names(tmp.path()), left);
}

/// 이름이 꼭 맞아도 폴더와 링크는 지우지 않고, 세 개에 넣어 세지도 않는다. 링크가 가리키는 파일도 그대로다.
#[test]
fn folders_and_links_are_neither_removed_nor_counted() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    fs::create_dir(at("a.db.v1")).unwrap();
    fs::write(at("a.db.v1").join("mine"), "x").unwrap();
    let mut left = vec!["a.db.v1".to_owned()];
    #[cfg(unix)]
    {
        aged(&at("mine.txt"), 9_000);
        std::os::unix::fs::symlink(at("mine.txt"), at("a.db.v2")).unwrap();
        std::os::unix::fs::symlink(at("nowhere"), at("a.db.v2.1")).unwrap();
        left.extend(["a.db.v2", "a.db.v2.1", "mine.txt"].map(str::to_owned));
    }
    for (n, age) in [
        ("a.db.v3", 40),
        ("a.db.v4", 30),
        ("a.db.v5", 20),
        ("a.db.v6", 0),
    ] {
        aged(&at(n), age);
    }
    prune(&at("a.db"), &at("a.db.v6"));
    left.extend(["a.db.v4", "a.db.v5", "a.db.v6"].map(str::to_owned));
    left.sort();
    assert_eq!(names(tmp.path()), left);
}

/// 지울 수 없는 폴더에서도 조용히 끝난다.
#[test]
fn a_folder_that_cannot_be_read_is_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    prune(
        &tmp.path().join("missing/a.db"),
        &tmp.path().join("missing/a.db.v1"),
    );
}

/// 모두 지울 때도 앱이 만든 복사본과 조각만 지운다. 원본과 그 옆의 다른 것, 폴더, 링크는 그대로다.
#[test]
fn removing_all_takes_only_the_copies_and_the_partial() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    let mut left = ["a.db", "a.db-wal", "a.db.v1.bak", "a.db.v01", "b.db.v1"]
        .map(str::to_owned)
        .to_vec();
    for name in &left {
        aged(&at(name), 0);
    }
    fs::create_dir(at("a.db.v7")).unwrap();
    left.push("a.db.v7".to_owned());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(at("a.db"), at("a.db.v8")).unwrap();
        left.push("a.db.v8".to_owned());
    }
    for name in ["a.db.v1", "a.db.v1.1", "a.db.v2", "a.db.v3", "a.db.copying"] {
        aged(&at(name), 0);
    }
    remove_all(&at("a.db")).unwrap();
    left.sort();
    assert_eq!(names(tmp.path()), left);
    remove_all(&tmp.path().join("missing/a.db")).unwrap();
}

#[test]
fn only_copies_made_before_the_cutoff_are_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let at = |name: &str| tmp.path().join(name);
    for (name, age) in [
        ("a.db.v1", 300),
        ("a.db.v2", 200),
        ("a.db.v3", 100),
        ("a.db.copying", 10),
    ] {
        aged(&at(name), age);
    }
    remove_older(&at("a.db"), SystemTime::now() - Duration::from_secs(150)).unwrap();
    assert_eq!(names(tmp.path()), ["a.db.copying", "a.db.v3"]);
}
