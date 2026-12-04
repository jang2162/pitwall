use std::fs;

use super::*;

fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, "schema = 1\n").unwrap();
}

/// 행의 완료 기준: 대상 목록이 `settings.local.toml` · `$DATA` 를 내지 않는다. `$DATA` 를 `$CONFIG` 안의 개인 전용 프로젝트 자리에
/// 두어(`PITWALL_DATA_DIR` 로 가능하다) 이름 규칙으로는 걸러지지 않게 한다 — 빼는 폴더 판정을 걷으면 실패한다.
#[test]
fn the_list_holds_the_synced_files_and_not_local_files_or_data() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("config");
    let data = config.join("projects").join("data");
    for rel in [
        "settings.toml",
        "settings.local.toml",
        "keymap.toml",
        "relay/relay.toml",
        "themes/dark.toml",
        "themes/dark.local.toml",
        "themes/notes.txt",
        "projects/app/project.toml",
        "projects/app/project.local.toml",
        "projects/app/run/dev.toml",
        "projects/app/db/main.toml",
        "projects/app/db/main.local.toml",
        "projects/app/.backup/project.toml.v0",
        "projects/app/other/x.toml",
        "projects/data/project.toml",
        "projects/data/state.toml",
        ".hidden.toml",
    ] {
        touch(&local_path(&config, rel));
    }
    let state = tmp.path().join("state");
    let listed = local_targets(&config, &[&data, &state], TargetOptions::default()).unwrap();
    assert_eq!(
        listed,
        [
            "keymap.toml",
            "projects/app/db/main.toml",
            "projects/app/project.toml",
            "projects/app/run/dev.toml",
            "settings.toml",
            "themes/dark.toml",
        ]
    );
    let without_projects =
        local_targets(&config, &[&data], TargetOptions { projects: false }).unwrap();
    assert_eq!(
        without_projects,
        ["keymap.toml", "settings.toml", "themes/dark.toml"]
    );
}

/// `$DATA` 가 링크로 `$CONFIG` 안을 가리켜도 그 아래는 내지 않는다.
#[cfg(unix)]
#[test]
fn data_reached_through_a_link_is_not_listed() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("config");
    touch(&local_path(&config, "projects/box/project.toml"));
    let data = tmp.path().join("data-link");
    std::os::unix::fs::symlink(config.join("projects").join("box"), &data).unwrap();
    let listed = local_targets(&config, &[&data], TargetOptions::default()).unwrap();
    assert!(listed.is_empty(), "{listed:?}");
}

#[test]
fn only_plain_names_are_targets() {
    let on = TargetOptions::default();
    assert_eq!(classify("settings.toml", on), Some(FileKind::Settings));
    assert_eq!(classify("keymap.toml", on), Some(FileKind::Other));
    assert_eq!(
        classify("projects/app/project.toml", on),
        Some(FileKind::ProjectSettings)
    );
    assert_eq!(
        classify("projects/app/run/dev.toml", on),
        Some(FileKind::Reviewed)
    );
    assert_eq!(
        classify(
            "projects/app/run/dev.toml",
            TargetOptions { projects: false }
        ),
        None
    );
    for path in [
        "settings.local.toml",
        "Settings.toml",
        "SETTINGS.TOML",
        "themes/x.local.toml",
        "themes/x.json",
        "themes/.x.toml",
        "themes/x.toml.",
        "themes/con.toml",
        "themes/COM1.toml",
        "themes/../settings.toml",
        "themes/./x.toml",
        "themes//x.toml",
        "/settings.toml",
        "themes\\x.toml",
        "themes/caf\u{e9}.toml",
        "projects/../../x/project.toml",
        "projects/app/run/sub/x.toml",
        "projects/app/hooks/x.toml",
        "relay/relay.toml",
        "projects/.git/project.toml",
    ] {
        assert_eq!(classify(path, on), None, "{path}");
    }
}
