//! 데스크톱이 읽는 설정 키의 표 줄(`pw_core::config::keys`, 19-v1-plan V1-20): 업데이트 채널 · 크래시 리포트(이 크레이트가 읽는다)와
//! 웹뷰가 `config.get` 으로 읽는 키(`[editor]` 글꼴 · `[lsp] lightbulb`). 웹뷰 쪽 기본값은 TS 원본과 대조한다(아래 시험).
//!
//! 「에이전트가 쓸 수 있나」: `update.channel` 은 받아 설치할 앱 실행 파일을 정하고, `update.check_on_startup` 은 사람이 고르는 네트워크 요청이고, `diagnostics.crash_reports` 는 사람이 고르는
//! 외부 전송 동의(D22 opt-in)라 모두 거짓이다.

use pw_core::config::keys::{KeyDefault, KeyKind, SettingKey};

/// `[editor] font_size` 의 범위(`apps/desktop/src/editor/editor-font.ts` 의 `FONT_SIZE_RANGE`).
const FONT_SIZE: (i64, i64) = (6, 72);

pw_core::setting_keys! {
    SettingKey::new(
        crate::update::CHANNEL_KEY,
        KeyKind::Choice(&["stable", "preview"]),
        "업데이트 채널",
        "Update channel",
    )
    .default_value(KeyDefault::Text("stable"))
    // 기기마다 고른다(19-v1-plan V1-28) — 동기화하지 않는다.
    .machine_local(),
    SettingKey::new(
        crate::update::CHECK_ON_STARTUP_KEY,
        KeyKind::Bool,
        "앱을 시작할 때 새 버전 확인(GitHub에 접속)",
        "Check for a new version when the app starts (sends a request to GitHub). Check for Updates… in the menu works even when this is off",
    )
    .default_value(KeyDefault::Bool(true))
    // 네트워크 요청을 끈 것은 그 기기에서 고른 것이다. 채널과 같이 동기화하지 않는다.
    .machine_local(),
    SettingKey::new(
        crate::diag::CRASH_REPORTS_KEY,
        KeyKind::Bool,
        "크래시 리포트 전송 동의. 아직 전송하지 않으며 ‘진단 정보 복사’에만 표시됩니다",
        "Consent to send crash reports. Nothing is sent yet; the value only appears in Copy Diagnostic Info (sending comes after v1.0)",
    )
    .default_value(KeyDefault::Bool(false))
    // 외부 전송 동의(D22)는 그 기기에서 준다 — 한 기기의 동의가 다른 기기의 전송을 켜지 않게 동기화하지 않는다.
    .machine_local(),
    SettingKey::new(
        crate::density::DENSITY_KEY,
        KeyKind::Choice(crate::density::DENSITIES),
        "버튼 레일, 탭 줄, 상단 막대, 상태바의 크기: default(기본) 또는 compact(작게)",
        "Size of the button rails, tab strip, top bar and status bar: default or compact",
    )
    .default_value(KeyDefault::Text("default"))
    // 화면이 작은 기기에서만 줄인다. 다른 기기까지 줄이지 않게 동기화하지 않는다.
    .machine_local()
    .agent_writable(),
    SettingKey::new(
        "editor.font_family",
        KeyKind::Text,
        "코드 글꼴(CSS font-family). 비워 두면 시스템 고정폭 글꼴",
        "Code font (a CSS font-family value). Without it the system monospace font (SF Mono, Menlo, Consolas, DejaVu Sans Mono)",
    )
    .agent_writable(),
    SettingKey::new(
        "editor.font_size",
        KeyKind::Int { min: FONT_SIZE.0, max: FONT_SIZE.1 },
        "코드 글꼴 크기(px)",
        "Code font size in pixels",
    )
    .default_value(KeyDefault::Int(13))
    .agent_writable(),
    SettingKey::new(
        "lsp.lightbulb",
        KeyKind::Bool,
        "코드 액션이 있는 줄에 전구 표시",
        "Shows a light bulb in the gutter when the cursor line has code actions",
    )
    .default_value(KeyDefault::Bool(true))
    .agent_writable(),
}

#[cfg(test)]
mod tests {
    use pw_core::config::keys::{self, KeyDefault, KeyKind};

    fn table(key: &str) -> &'static keys::SettingKey {
        keys::find(&key.split('.').collect::<Vec<_>>())
            .unwrap_or_else(|| panic!("`{key}` is not in the settings key table"))
    }

    /// 표의 기본값이 이 크레이트 · 웹뷰가 키가 없을 때 쓰는 값과 같다(한쪽을 바꾸면 실패한다). 웹뷰 쪽은 TS 원본의 글로 본다 — 그
    /// 상수의 꼴이 바뀌면 이 시험도 함께 고친다.
    #[test]
    fn the_desktop_rows_match_their_readers() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = pw_core::config::AppPaths::under(tmp.path());
        let global = pw_core::config::ConfigStore::open(
            pw_core::config::ConfigSource::global(&paths)
                .with_defaults([("settings", "schema = 1\n")]),
            pw_core::bus::EventBus::new(pw_core::bus::DEFAULT_CAPACITY),
            pw_core::bus::Scope::Host,
        );
        assert_eq!(
            table(crate::update::CHANNEL_KEY).default,
            KeyDefault::Text(match crate::update::channel(&global) {
                crate::update::Channel::Stable => "stable",
                crate::update::Channel::Preview => "preview",
            })
        );
        assert_eq!(
            table(crate::update::CHECK_ON_STARTUP_KEY).default,
            KeyDefault::Bool(crate::update::check_on_startup(&global))
        );
        assert_eq!(
            table(crate::diag::CRASH_REPORTS_KEY).default,
            KeyDefault::Bool(crate::diag::crash_reports_enabled(&global))
        );
        let font = include_str!("../../src/editor/editor-font.ts");
        let KeyKind::Int { min, max } = table("editor.font_size").kind else {
            panic!("font_size is an integer");
        };
        assert!(
            font.contains(&format!("FONT_SIZE_RANGE = {{ min: {min}, max: {max} }}")),
            "editor-font.ts FONT_SIZE_RANGE differs from the table"
        );
        let KeyDefault::Int(size) = table("editor.font_size").default else {
            panic!("font_size has a default");
        };
        let styles = include_str!("../../src/styles.css");
        let body = &styles[styles.find("\nbody {").expect("body rule")..];
        let body = &body[..body.find('}').unwrap()];
        // body 의 크기는 UI 본문 토큰(`--text-ui-base`, 19-v1-plan V1-44)이다 — 그 토큰을 정한 `@theme` 블록의 값을 따라간다(뒤의
        // 다른 블록이 같은 이름을 다시 정하는 것은 보지 않는다 — 토큰은 `@theme` 에서만 정한다).
        let theme = &styles[styles.find("\n@theme {").expect("@theme block")..];
        let theme = &theme[..theme.find("\n}").expect("end of the @theme block")];
        assert!(
            body.contains("font-size: var(--text-ui-base);")
                && theme.contains(&format!("\n  --text-ui-base: {size}px;")),
            "the editor inherits the body font size; styles.css differs from the table"
        );
        let edit = include_str!("../../src/lsp/edit-ui.tsx");
        assert_eq!(table("lsp.lightbulb").default, KeyDefault::Bool(true));
        assert!(
            edit.contains("settings?.lsp?.lightbulb !== false"),
            "edit-ui.tsx no longer defaults the light bulb to on"
        );
    }

    /// 앱 바이너리에 링크된 표: 겹친 키가 없고, 19-v1-plan V1-20 이 싣게 한 절의 키가 모두 있고(기능 크레이트의 등록이 링크에서
    /// 빠지지 않았다), 내장 기본값(`BUILTIN_SETTINGS`)의 값이 표의 기본값과 같다.
    #[test]
    fn the_linked_table_holds_every_section() {
        assert_eq!(keys::duplicates(), Vec::<&str>::new());
        for row in keys::all() {
            if row.secret {
                assert_eq!(row.sync, keys::KeySync::NotSynced, "{}", row.key);
            }
        }
        for key in [
            "mcp.preset",
            "mcp.auto_approve",
            "mcp.tools.x",
            "mcp.groups.db",
            "mcp.audit.retention_days",
            "run.history.enabled",
            "run.history.logs",
            "mcp.policy.production",
            "mcp.http.port",
            "db.grid_max_rows",
            "db.unattended_transaction_minutes",
            "git.path",
            "ui.language",
            "ui.density",
            "editor.font_size",
            "terminal.shell",
            "open_with.default",
            "open_with.tools.zed.command",
            "update.channel",
            "update.check_on_startup",
            "diagnostics.crash_reports",
            "lsp.idle_shutdown_minutes",
            "lsp.lightbulb",
            "lsp.rust-analyzer.path",
            "dap.js-debug.enabled",
        ] {
            table(key);
        }
        let tmp = tempfile::tempdir().unwrap();
        let paths = pw_core::config::AppPaths::under(tmp.path());
        let builtin = pw_core::config::ConfigSource::global(&paths).builtin_snapshot();
        let settings = builtin.file("settings").unwrap().value.clone();
        let mut checked = 0;
        for (table_name, values) in settings.as_object().unwrap() {
            let Some(values) = values.as_object() else {
                continue;
            };
            for (name, value) in values {
                let Some(row) = keys::find(&[table_name.as_str(), name.as_str()]) else {
                    assert_eq!(
                        table_name, "sample",
                        "{table_name}.{name} is built in but not in the table"
                    );
                    continue;
                };
                assert_eq!(
                    row.default.to_json().as_ref(),
                    Some(value),
                    "{table_name}.{name}"
                );
                checked += 1;
            }
        }
        assert!(checked >= 4, "{checked}");
        // 에이전트가 쓰지 못하는 키(05 「프로젝트」 의 `settings_set`).
        for key in [
            "mcp.preset",
            "git.path",
            "update.check_on_startup",
            "open_with.tools.zed.command",
            "lsp.ra.path",
            "terminal.shell",
        ] {
            assert!(!table(key).agent_writable, "{key}");
        }
    }

    /// 설정 동기화(19-v1-plan V1-28)에 싣지 않는 기기 고유 키: 실행 파일 · 셸의 자리, 다른 기기에서 포트를 여는 MCP HTTP, 기기마다
    /// 고르는 업데이트 채널과 시작 확인, 그 기기에서 준 외부 전송 동의. 나머지 줄은 비밀이 아니면 싣는다 — 목록 밖 줄을 기기 고유로 바꾸면
    /// (또는 목록의 표지를 걷으면) 실패한다.
    #[test]
    fn the_machine_local_rows_are_not_synced() {
        let machine_local = [
            "git.path",
            "terminal.shell",
            "lsp.*.path",
            "dap.*.path",
            "mcp.http.enabled",
            "mcp.http.port",
            "update.channel",
            "update.check_on_startup",
            "diagnostics.crash_reports",
            "ui.density",
        ];
        // 받은 바뀜을 사람이 검토한 뒤에만 쓰는 키(19-v1-plan V1-28 S1 판정 A): 실행 파일 · 명령 · 인자 · 환경 변수 · 서버 설정,
        // 도구 정의, 에이전트 승인 정책. 목록 밖 줄에 표지를 달거나 목록의 표지를 걷으면 실패한다.
        let reviewed = [
            "open_with.default",
            "open_with.tools.*.label",
            "open_with.tools.*.command",
            "open_with.tools.*.file_command",
            "open_with.tools.*.platforms",
            "lsp.*.enabled",
            "lsp.*.args",
            "lsp.*.env",
            "lsp.*.settings",
            "dap.*.enabled",
            "dap.*.args",
            "dap.*.env",
            "mcp.preset",
            "mcp.tools.*",
            "mcp.groups.*",
            "mcp.auto_approve",
            "mcp.policy.approval_timeout_secs",
            "mcp.policy.production",
        ];
        for row in keys::all() {
            let expected = if row.secret || machine_local.contains(&row.key) {
                keys::KeySync::NotSynced
            } else if reviewed.contains(&row.key) {
                keys::KeySync::SyncedWithReview
            } else {
                keys::KeySync::Synced
            };
            assert_eq!(row.sync, expected, "{}", row.key);
        }
        for key in machine_local.into_iter().chain(reviewed) {
            assert!(
                keys::all().iter().any(|row| row.key == key),
                "{key} is not in the table"
            );
        }
    }
}
