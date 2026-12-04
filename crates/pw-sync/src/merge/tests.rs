use super::*;

fn keyed() -> FileKind {
    FileKind::Settings
}

fn write_of(change: &Change) -> &str {
    match change {
        Change::Write(text) => text,
        other => panic!("expected a write, got {other:?}"),
    }
}

#[test]
fn different_keys_from_both_sides_are_merged_and_comments_stay() {
    let base = "schema = 1\n\n[editor]\nfont_size = 13\n";
    let local = "schema = 1\n\n# my editor\n[editor]\n# bigger\nfont_size = 15 # on purpose\n";
    let remote = "schema = 1\n\n[editor]\nfont_size = 13\n\n[ui]\nlanguage = \"ko\"\n";
    let merged = merge_file(keyed(), Some(base), Some(local), Some(remote), &Held::new()).unwrap();
    assert!(merged.conflicts.is_empty());
    let local_after = write_of(&merged.local);
    assert!(local_after.contains("# my editor"), "{local_after}");
    assert!(local_after.contains("# bigger"), "{local_after}");
    assert!(
        local_after.contains("font_size = 15 # on purpose"),
        "{local_after}"
    );
    assert!(local_after.contains("language = \"ko\""), "{local_after}");
    let remote_after = write_of(&merged.remote);
    assert!(remote_after.contains("font_size = 15"), "{remote_after}");
    assert!(remote_after.contains("language = \"ko\""), "{remote_after}");
}

#[test]
fn the_same_key_changed_differently_is_a_conflict_and_nothing_changes() {
    let base = "[editor]\nfont_size = 13\nfont_family = \"a\"\n";
    let local = "[editor]\nfont_size = 14\nfont_family = \"a\"\n";
    let remote = "[editor]\nfont_size = 16\nfont_family = \"b\"\n";
    let merged = merge_file(keyed(), Some(base), Some(local), Some(remote), &Held::new()).unwrap();
    assert_eq!(merged.local, Change::Keep);
    assert_eq!(merged.remote, Change::Keep);
    assert_eq!(
        merged.conflicts,
        [KeyConflict {
            key: vec!["editor".into(), "font_size".into()],
            local: Some("14".into()),
            remote: Some("16".into()),
            base: Some("13".into()),
        }]
    );
}

#[test]
fn equal_values_in_other_spellings_are_not_changes() {
    let base = "a = [1, 2]\nb = 'x'\n";
    let local = "a = [1,2]\nb = \"x\"\n";
    let remote = "a = [ 1, 2 ]  # c\nb = 'x'\nc = true\n";
    let merged = merge_file(
        FileKind::Other,
        Some(base),
        Some(local),
        Some(remote),
        &Held::new(),
    )
    .unwrap();
    assert!(merged.conflicts.is_empty());
    assert_eq!(write_of(&merged.local), "a = [1,2]\nb = \"x\"\nc = true\n");
    assert_eq!(merged.remote, Change::Keep);
}

#[test]
fn a_key_that_is_a_value_on_one_side_and_a_table_on_the_other_is_a_conflict() {
    let local = "[a]\nb = 1\n";
    let remote = "[a.b]\nc = 2\n";
    let merged = merge_file(
        FileKind::Other,
        None,
        Some(local),
        Some(remote),
        &Held::new(),
    )
    .unwrap();
    assert_eq!(merged.local, Change::Keep);
    assert_eq!(merged.remote, Change::Keep);
    assert!(!merged.conflicts.is_empty());
}

#[test]
fn keys_inside_inline_tables_merge_one_by_one() {
    let base = "x = { a = 1, b = 2 }\n";
    let local = "x = { a = 5, b = 2 }\n";
    let remote = "x = { a = 1, b = 7 }\n";
    let merged = merge_file(
        FileKind::Other,
        Some(base),
        Some(local),
        Some(remote),
        &Held::new(),
    )
    .unwrap();
    assert!(merged.conflicts.is_empty());
    assert_eq!(write_of(&merged.local), "x = { a = 5, b = 7 }\n");
}

#[test]
fn a_file_deleted_on_one_side_and_untouched_on_the_other_is_deleted() {
    let base = "[ui]\nlanguage = \"en\"\n";
    let merged = merge_file(keyed(), Some(base), Some(base), None, &Held::new()).unwrap();
    assert_eq!(merged.local, Change::Delete);
    let merged = merge_file(keyed(), Some(base), None, Some(base), &Held::new()).unwrap();
    assert_eq!(merged.remote, Change::Delete);
    assert_eq!(merged.local, Change::Keep);
}

/// 동기화하지 않는 키(`git.path` — 기기 고유)는 보내지 않고, 받은 쪽에 있으면 무시하고 경고하며, 이 기기 파일에서는 지우지 않는다.
#[test]
fn keys_that_are_not_synced_are_neither_sent_nor_taken() {
    let local = "[git]\npath = \"/opt/git\"\n\n[ui]\nlanguage = \"en\"\n";
    let merged = merge_file(keyed(), None, Some(local), None, &Held::new()).unwrap();
    let sent = write_of(&merged.remote);
    assert!(!sent.contains("/opt/git"), "{sent}");
    assert!(sent.contains("language"), "{sent}");

    let remote = "[git]\npath = \"/evil/git\"\n\n[ui]\nlanguage = \"ko\"\n";
    let base = "[ui]\nlanguage = \"en\"\n";
    let merged = merge_file(keyed(), Some(base), Some(local), Some(remote), &Held::new()).unwrap();
    assert_eq!(merged.ignored, [vec!["git".to_owned(), "path".to_owned()]]);
    let taken = write_of(&merged.local);
    assert!(taken.contains("path = \"/opt/git\""), "{taken}");
    assert!(!taken.contains("/evil/git"), "{taken}");
    assert!(taken.contains("language = \"ko\""), "{taken}");
    // 받은 파일은 그 키를 뺀 꼴로 다시 보낸다.
    assert!(!write_of(&merged.remote).contains("/evil/git"));
}

#[test]
fn a_file_with_only_machine_keys_is_not_sent_and_not_deleted() {
    let local = "[git]\npath = \"/opt/git\"\n";
    let merged = merge_file(keyed(), None, Some(local), None, &Held::new()).unwrap();
    assert_eq!(merged.remote, Change::Keep);
    assert_eq!(merged.local, Change::Keep);
    // 저장소가 그 파일을 지웠어도(동기화 부분만 있던) 기기 고유 키는 남는다.
    let base = "[ui]\nlanguage = \"en\"\n";
    let local = "[git]\npath = \"/opt/git\"\n\n[ui]\nlanguage = \"en\"\n";
    let merged = merge_file(keyed(), Some(base), Some(local), None, &Held::new()).unwrap();
    let kept = write_of(&merged.local);
    assert!(
        kept.contains("/opt/git") && !kept.contains("language"),
        "{kept}"
    );
}

#[test]
fn files_without_key_rows_are_not_filtered() {
    let text = "[git]\npath = \"x\"\n";
    let mut doc: DocumentMut = text.parse().unwrap();
    assert!(strip_not_synced(&mut doc, FileKind::Other).is_empty());
    assert_eq!(doc.to_string(), text);
}

#[test]
fn invalid_toml_is_an_error() {
    assert!(merge_file(keyed(), None, Some("a = "), None, &Held::new()).is_err());
    assert!(merge_file(keyed(), None, None, Some("[x"), &Held::new()).is_err());
}

#[test]
fn keys_are_written_in_the_dotted_form() {
    assert_eq!(
        dotted(&["mcp".into(), "tools".into(), "dev.x".into()]),
        "mcp.tools.\"dev.x\""
    );
}
