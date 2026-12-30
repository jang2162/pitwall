//! 릴리스 워크플로(`.github/workflows/release.yml`)의 구조 규칙. actionlint 는 문법만 보므로, 어느 잡이 비밀 · 쓰기 토큰을
//! 갖고 어느 잡이 저장소 코드를 돌리는지는 여기서 지킨다(CONTRIBUTING.md 「릴리스」).
//!
//! 잡은 `jobs:` 아래 두 칸 들여쓴 `<이름>:` 줄로 가른다. 주석 줄은 보지 않는다.
//! 보지 않는 것: 식의 의미(조건이 실제로 참이 되는지), 재사용 워크플로 · 합성 액션 안의 단계.

const WORKFLOW: &str = include_str!("../../../.github/workflows/release.yml");
const MISE: &str = include_str!("../../../mise.toml");
const PNPM_LOCK: &str = include_str!("../../../pnpm-lock.yaml");

/// (잡 이름, 주석을 뺀 줄들).
fn jobs() -> Vec<(String, Vec<&'static str>)> {
    let mut lines = WORKFLOW.lines().skip_while(|l| *l != "jobs:").skip(1);
    let mut out: Vec<(String, Vec<&'static str>)> = Vec::new();
    for line in lines.by_ref() {
        let is_job = line.starts_with("  ")
            && !line.starts_with("   ")
            && line.ends_with(':')
            && !line.trim_start().starts_with('#');
        if is_job {
            out.push((line.trim().trim_end_matches(':').to_owned(), Vec::new()));
        } else if let Some((_, body)) = out.last_mut()
            && !line.trim_start().starts_with('#')
        {
            body.push(line);
        }
    }
    assert!(
        out.len() >= 5,
        "잡을 가르지 못했다: {:?}",
        out.iter().map(|j| &j.0).collect::<Vec<_>>()
    );
    out
}

fn job(name: &str) -> Vec<&'static str> {
    jobs()
        .into_iter()
        .find(|(n, _)| n == name)
        .unwrap_or_else(|| panic!("잡 {name} 이 없다"))
        .1
}

fn text(body: &[&str]) -> String {
    body.join("\n")
}

/// `mise.toml` 의 `<도구> = "<버전>"`.
fn mise_version(tool: &str) -> String {
    MISE.lines()
        .find_map(|l| l.strip_prefix(&format!("{tool} = \"")))
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or_else(|| panic!("mise.toml 에 {tool} 이 없다"))
        .to_owned()
}

/// 잡마다 고른 도구만 쓴다. 하나라도 빠지면 mise 가 나머지를 조용히 받으러 가고, 그 요청이 막힌 날에만 릴리스가 실패한다.
#[test]
fn mise_installs_only_the_tools_a_job_picks() {
    let env: Vec<&str> = WORKFLOW.lines().take_while(|l| *l != "jobs:").collect();
    for name in ["MISE_TASK_RUN_AUTO_INSTALL", "MISE_EXEC_AUTO_INSTALL"] {
        let off = format!("  {name}: \"false\"");
        assert!(env.contains(&off.as_str()), "{name} 이 켜져 있다");
        assert_eq!(
            WORKFLOW.matches(&format!("{name}:")).count(),
            1,
            "{name} 을 덮는 곳이 있다"
        );
    }
    for (name, body) in jobs() {
        let body = text(&body);
        assert_eq!(
            body.matches("uses: jdx/mise-action@").count(),
            body.matches("install_args:").count(),
            "{name} 이 도구를 고르지 않는다"
        );
    }
}

/// 운영 updater 키 Secret 은 sign-updater 잡만 참조한다 — 조건식 안에서도. 다른 잡(특히 PR 코드가 도는 build)의 runner 에
/// 그 값이 내려가지 않게.
#[test]
fn only_sign_updater_references_the_production_updater_key() {
    let outside_jobs = WORKFLOW
        .lines()
        .take_while(|l| *l != "jobs:")
        .filter(|l| !l.trim_start().starts_with('#'))
        .any(|l| l.contains("secrets.TAURI_SIGNING"));
    assert!(!outside_jobs, "워크플로 수준 env 에 운영 키가 있다");
    for (name, body) in jobs() {
        let uses = body
            .iter()
            .filter(|l| l.contains("secrets.TAURI_SIGNING"))
            .count();
        if name == "sign-updater" {
            assert!(uses > 0, "sign-updater 가 운영 키를 쓰지 않는다");
        } else {
            assert_eq!(uses, 0, "{name} 잡이 운영 updater 키를 참조한다");
        }
    }
}

/// 비밀(sign-updater) · 쓰기 토큰(publish)을 가진 잡은 저장소를 checkout 하지도, 저장소 코드를 빌드 · 실행하지도 않는다.
#[test]
fn privileged_jobs_do_not_run_repository_code() {
    for name in ["sign-updater", "publish"] {
        let body = text(&job(name));
        for forbidden in [
            "actions/checkout",
            "cargo ",
            "pnpm install",
            "mise run",
            "pnpm --filter",
        ] {
            assert!(
                !body.contains(forbidden),
                "{name} 잡에 {forbidden:?} 가 있다"
            );
        }
    }
}

/// sign-updater · publish 는 push 이벤트이면서 plan 이 공개로 판정했을 때만 돈다.
#[test]
fn privileged_jobs_run_only_for_published_tag_pushes() {
    for name in ["sign-updater", "publish"] {
        let body = job(name);
        let condition = body
            .iter()
            .find(|l| l.trim_start().starts_with("if:"))
            .unwrap_or_else(|| panic!("{name} 잡에 if 가 없다"));
        assert!(
            condition.contains("github.event_name == 'push'"),
            "{name}: {condition}"
        );
        assert!(
            condition.contains("needs.plan.outputs.publish == 'true'"),
            "{name}: {condition}"
        );
    }
}

/// build 잡은 늘 일회용 키로 서명하고 그 .sig 를 모으지 않는다. manifest 는 sign-updater 다음이다.
#[test]
fn the_build_job_signs_with_a_throwaway_key_and_keeps_no_signatures() {
    let build = job("build");
    assert!(text(&build).contains("signer generate"));
    assert!(
        !build
            .iter()
            .any(|l| l.contains("cp ") && l.contains(".sig")),
        "build 잡이 .sig 를 산출물에 모은다"
    );
    let manifest = text(&job("manifest"));
    assert!(
        manifest.contains("needs: [plan, build, sign-updater]"),
        "{manifest}"
    );
}

/// 재서명은 버전을 서명에 싣고(앱의 requireSignedVersion), 저장소와 같은 도구 버전을 쓴다.
#[test]
fn sign_updater_binds_the_version_with_the_locked_tools() {
    let body = text(&job("sign-updater"));
    assert!(body.contains("--app-version \"$VERSION\""), "{body}");
    let cli = PNPM_LOCK
        .lines()
        .find_map(|l| l.trim().strip_prefix("'@tauri-apps/cli@"))
        .and_then(|rest| rest.strip_suffix("':"))
        .expect("pnpm-lock.yaml 의 @tauri-apps/cli");
    for pinned in [
        format!("@tauri-apps/cli@{cli}"),
        format!("node@{}", mise_version("node")),
        format!("npm:pnpm@{}", mise_version("\"npm:pnpm\"")),
    ] {
        assert!(
            body.contains(&pinned),
            "sign-updater 가 {pinned} 를 쓰지 않는다"
        );
    }
}

/// publish 재실행: draft 면 덮어 올려 공개하고, 이미 공개됐으면 손대지 않고 실패한다.
#[test]
fn publish_resumes_a_draft_and_refuses_a_published_release() {
    let body = job("publish");
    let branch = |label: &str| {
        let start = body
            .iter()
            .position(|l| l.trim() == label)
            .unwrap_or_else(|| panic!("publish 에 {label} 분기가 없다"));
        let end = body[start..]
            .iter()
            .position(|l| l.trim_end().ends_with(";;"))
            .map_or(body.len(), |i| start + i + 1);
        text(&body[start..end])
    };
    assert!(branch("draft)").contains("--clobber"));
    let published = branch("published)");
    assert!(published.contains("exit 1"), "{published}");
    assert!(!published.contains("gh release upload"), "{published}");
    assert!(branch("none)").contains("--draft"));
}

/// 올라간 자산의 이름 · 크기를 만든 것과 견준 뒤에만 공개한다. 빠진 채 공개되면 앱의 업데이트가 조용히 멈추고 되돌릴 수 없다.
#[test]
fn publish_compares_the_uploaded_assets_before_leaving_the_draft() {
    let body = text(&job("publish"));
    let at = |needle: &str| {
        body.find(needle)
            .unwrap_or_else(|| panic!("publish 에 {needle} 이 없다: {body}"))
    };
    let compared = at("if ! diff -u want.txt got.txt; then");
    assert!(at("sha256sum -- *") < at("gh release create"), "{body}");
    assert!(at("gh release create") < compared, "{body}");
    assert!(at("gh release upload") < compared, "{body}");
    assert!(compared < at("--draft=false"), "{body}");
    assert_eq!(body.matches("--draft=false").count(), 1, "{body}");
}

/// DMG 도 공증 · staple 한다(번들러는 앱만 한다). staple 이 파일을 바꾸므로 검사 · 체크섬 · 올리기보다 앞이고, dry-run 도 같은 길이다.
#[test]
fn the_disk_image_is_notarized_before_it_is_verified_and_collected() {
    let steps = steps(&job("build"));
    let position = |needle: &str| {
        steps
            .iter()
            .position(|s| s.contains(needle))
            .unwrap_or_else(|| panic!("build 잡에 {needle} 이 없다"))
    };
    let notarize = position("notarytool submit \"$dmg\"");
    let step = &steps[notarize];
    assert!(step.contains("stapler staple \"$dmg\""), "{step}");
    assert!(
        step.contains("if: matrix.platform == 'macos'\n"),
        "공개 실행에서만 돌면 dry-run 이 시험하지 못한다: {step}"
    );
    assert!(!step.contains("continue-on-error"), "{step}");
    let verify = position("report/verify-macos.log");
    assert!(
        steps[verify].contains("context:primary-signature"),
        "{}",
        steps[verify]
    );
    assert!(position("tauri build") < notarize);
    assert!(notarize < verify && verify < position("name: Collect artifacts"));
}

/// 서명의 요구 조건이 직전 정식과 달라지면 공개하지 않는다. dry-run 도 같은 길이고, 로그인 없이 받는다(토큰 · Secret 이 없다). 견줄 앱이
/// 없는 것은 실패가 아니다.
#[test]
fn the_signing_requirement_is_compared_with_the_last_stable_before_anything_is_collected() {
    let steps = steps(&job("build"));
    let position = |needle: &str| steps.iter().position(|s| s.contains(needle)).unwrap();
    let compare = position("codesign -d -r-");
    let step = &steps[compare];
    assert!(position("report/verify-macos.log") < compare, "{step}");
    assert!(compare < position("name: Collect artifacts"), "{step}");
    assert!(step.contains("if: matrix.platform == 'macos'\n"), "{step}");
    assert!(step.contains("releases/latest/download/"), "{step}");
    assert!(!step.contains("secrets."), "{step}");
    assert!(!step.contains("github.token"), "{step}");
    assert!(!step.contains("continue-on-error"), "{step}");
    // 견주지 못한 까닭마다 알리고 0 으로 끝난다. 다르면 1 이다.
    assert_eq!(step.matches("|| skip ").count(), 4, "{step}");
    assert!(step.contains("::warning::"), "{step}");
    assert!(step.contains("exit 1"), "{step}");
}

/// Relay 바이너리(18-m7-plan M7-05)는 공개하는 실행만 아티팩트로 올린다 — dry-run 은 항목 · `file` 결과 · 체크섬(글)만.
#[test]
fn relay_binaries_are_uploaded_only_by_publishing_runs() {
    let body = job("relay");
    let uploads: Vec<usize> = body
        .iter()
        .enumerate()
        .filter(|(_, l)| l.contains("actions/upload-artifact"))
        .map(|(i, _)| i)
        .collect();
    assert_eq!(uploads.len(), 2, "{}", text(&body));
    let mut binary_uploads = 0;
    for start in uploads {
        let step = text(&body[start..(start + 6).min(body.len())]);
        if step.contains("pitwall-relay-") {
            binary_uploads += 1;
            assert!(
                step.contains("if: needs.plan.outputs.binaries == 'true'"),
                "{step}"
            );
            assert!(step.contains("name: release-relay-"), "{step}");
        } else {
            assert!(step.contains("name: report-relay-"), "{step}");
        }
    }
    assert_eq!(binary_uploads, 1);
    // 빌드는 저장소 스크립트(정적 링크 · 크기 상한 판정)를 지나고, 채널을 plan 에서 받아 박는다.
    let all = text(&body);
    assert!(all.contains("node scripts/relay-build.mjs"), "{all}");
    assert!(
        all.contains("PITWALL_RELEASE_CHANNEL: ${{ needs.plan.outputs.channel }}"),
        "{all}"
    );
    // 매트릭스는 자산 표(`pw_release::relay::PLATFORMS`)와 같다 — 플랫폼 · 타깃 짝이 하나씩.
    let platforms = body
        .iter()
        .filter(|l| l.trim_start().starts_with("- platform:"))
        .count();
    assert_eq!(platforms, pw_release::relay::PLATFORMS.len(), "{all}");
    for platform in &pw_release::relay::PLATFORMS {
        let pair = format!("- platform: {}\n", platform.asset);
        let at = all
            .find(&pair)
            .unwrap_or_else(|| panic!("no relay matrix entry for {}", platform.asset));
        let entry: String = all[at..].lines().take(3).collect::<Vec<_>>().join("\n");
        assert!(
            entry.contains(&format!("target: {}", platform.rust_target)),
            "{entry}"
        );
    }
}

/// Relay 매니페스트는 세 플랫폼이 다 있어야 만들고, 공개 실행은 올릴 바이너리를 다시 해시해 견준다. 서명은 sign-updater 가 같은 운영
/// 키 · 판 묶기로 하고, publish 가 매니페스트를 Release 에 붙인다.
#[test]
fn the_relay_manifest_is_complete_checked_signed_and_published() {
    let manifest = text(&job("relay-manifest"));
    assert!(manifest.contains("--complete true"), "{manifest}");
    assert!(manifest.contains("--check binaries"), "{manifest}");
    assert!(!manifest.contains("secrets."), "{manifest}");
    let sign = text(&job("sign-updater"));
    assert!(
        sign.contains("needs: [plan, build, relay-manifest]"),
        "{sign}"
    );
    assert!(
        sign.contains("signer sign --app-version \"$VERSION\" relay/relay-manifest.json"),
        "{sign}"
    );
    assert!(
        sign.contains("mv relay/relay-manifest.json.sig signatures/"),
        "{sign}"
    );
    let publish = text(&job("publish"));
    assert!(publish.contains("name: relay-manifest"), "{publish}");
}

/// 워크플로 전체에서 Relay 바이너리(`pitwall-relay-*` 또는 relay 바이너리 아티팩트)를 올리는 업로드는 모두 공개하는 실행에서만이다 — 새 잡이
/// 바이너리를 조건 없이 올리면 실패한다(M7-05 리뷰 권고 5).
#[test]
fn every_relay_binary_upload_is_for_publishing_runs_only() {
    let mut seen = 0;
    for (name, body) in jobs() {
        for (i, line) in body.iter().enumerate() {
            if !line.contains("actions/upload-artifact") {
                continue;
            }
            let end = body[i + 1..]
                .iter()
                .position(|l| l.trim_start().starts_with("- "))
                .map_or(body.len(), |n| i + 1 + n);
            let step = text(&body[i..end]);
            let binaries = step.contains("pitwall-relay-")
                || step.contains("name: release-relay-")
                || step.contains("path: binaries");
            if binaries {
                seen += 1;
                assert!(
                    step.contains("if: needs.plan.outputs.binaries == 'true'"),
                    "{name}: {step}"
                );
            }
        }
    }
    assert!(seen >= 1, "no relay binary upload found");
}

/// 18-m7-plan M7-08: Desktop 빌드도 Relay 와 같은 채널을 박는다 — 없으면 Desktop 은 `dev` 로 Relay(`stable` 등)를 찾아 원격 파일
/// 이름 · 핸드셰이크가 갈린다.
#[test]
fn the_desktop_build_bakes_the_same_release_channel_as_the_relay() {
    let build = text(&job("build"));
    assert!(
        build.contains("PITWALL_RELEASE_CHANNEL: ${{ needs.plan.outputs.channel }}"),
        "{build}"
    );
}

/// 잡 본문을 단계(`      - ` 로 시작하는 줄부터 다음 단계 전까지)로 가른다.
fn steps(body: &[&'static str]) -> Vec<String> {
    let mut out: Vec<Vec<&str>> = Vec::new();
    let mut in_steps = false;
    for line in body {
        if line.trim() == "steps:" {
            in_steps = true;
        } else if in_steps && line.starts_with("      - ") {
            out.push(vec![line]);
        } else if let Some(step) = out.last_mut() {
            step.push(line);
        }
    }
    out.iter().map(|s| s.join("\n")).collect()
}

/// 공개 실행의 manifest 잡은 운영 키의 서명(updater 산출물 · Relay 매니페스트)을 앱의 updater 공개키로 검증한다 — 산출물 · 서명 ·
/// Relay 매니페스트를 받은 뒤, `latest.json` 을 만들기 전에. publish 는 manifest 가 성공해야 돈다. 짝이 아닌 키로 서명한 판이
/// 공개되면 되돌릴 수 없다(CONTRIBUTING 「⚠ updater 개인 키를 잃으면」).
#[test]
fn published_signatures_are_verified_against_the_app_key_before_publish() {
    let steps = steps(&job("manifest"));
    let position = |what: &str, needle: &str| {
        steps
            .iter()
            .position(|s| s.contains(needle))
            .unwrap_or_else(|| panic!("manifest 잡에 {what} 단계가 없다: {steps:#?}"))
    };
    let verify = position("서명 검증", "pw-release -- verify-signatures");
    let step = &steps[verify];
    assert!(
        step.contains("--dir artifacts --tauri-conf apps/desktop/src-tauri/tauri.conf.json"),
        "{step}"
    );
    assert!(
        step.contains("if: needs.plan.outputs.publish == 'true'"),
        "{step}"
    );
    assert!(!step.contains("continue-on-error"), "{step}");
    let artifacts = position("산출물 받기", "pattern: release-*");
    let relay = position("Relay 매니페스트 받기", "name: relay-manifest");
    assert!(
        steps[relay].contains("path: artifacts")
            && steps[relay].contains("if: needs.plan.outputs.publish == 'true'"),
        "{}",
        steps[relay]
    );
    let manifest = position("latest.json 만들기", "pw-release -- manifest");
    assert!(
        artifacts < verify && relay < verify && verify < manifest,
        "{steps:#?}"
    );
    let publish_job = job("publish");
    let publish = text(&publish_job);
    assert!(
        publish.contains("needs: [plan, manifest, relay-manifest]"),
        "{publish}"
    );
    // publish 가 manifest 의 실패에 막히는 것은 잡 `if` 에 상태 함수가 없어 암묵 `success()` 가 붙기 때문이다. `always()` 등을
    // 담으면 서명 검증이 실패해도 Release 가 나간다(manifest 잡은 `!cancelled()` 를 쓰므로 publish 만 본다). 잡 `if` 는 여러 줄
    // 블록일 수 있어 더 깊이 들여 쓴 다음 줄까지 읽고, 식의 함수 이름은 대소문자를 가리지 않으므로 소문자 · 공백 없이 본다.
    let condition: String = publish_job
        .iter()
        .skip_while(|l| !l.starts_with("    if:"))
        .enumerate()
        .take_while(|(i, l)| *i == 0 || l.starts_with("      "))
        .map(|(_, l)| l.to_lowercase().split_whitespace().collect::<String>())
        .collect();
    assert!(
        condition.starts_with("if:"),
        "publish 잡에 if 가 없다: {publish}"
    );
    for status in ["always()", "cancelled()", "failure()"] {
        assert!(
            !condition.contains(status),
            "publish 잡의 if 가 {status} 를 담는다: {condition}"
        );
    }
}

/// 라이선스 고지(`THIRD_PARTY_NOTICES.md`)와 `LICENSE` 가 앱 번들(`bundle.resources` — macOS 는 `Contents/Resources/`)과
/// Release 자산(manifest 잡이 `release-manifest` 에 싣고 publish 가 `release-*` 를 모두 붙인다)에 함께 나간다(02 「라이선스 검사」).
#[test]
fn the_license_notices_ship_in_the_bundle_and_as_release_assets() {
    let conf: serde_json::Value = serde_json::from_str(include_str!(
        "../../../apps/desktop/src-tauri/tauri.conf.json"
    ))
    .unwrap();
    let resources = &conf["bundle"]["resources"];
    let src_tauri =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/src-tauri");
    for name in ["THIRD_PARTY_NOTICES.md", "LICENSE"] {
        let source = format!("../../../{name}");
        assert_eq!(resources[&source], name, "bundle.resources: {resources}");
        assert!(src_tauri.join(&source).is_file(), "{source}");
    }
    let upload = steps(&job("manifest"))
        .into_iter()
        .find(|s| s.contains("name: release-manifest"))
        .expect("manifest 잡이 release-manifest 를 올리지 않는다");
    for line in ["latest.json", "THIRD_PARTY_NOTICES.md", "LICENSE"] {
        assert!(
            upload.lines().any(|l| l.trim() == line),
            "release-manifest 에 {line} 이 없다: {upload}"
        );
    }
    let publish = text(&job("publish"));
    assert!(publish.contains("pattern: release-*"), "{publish}");
    assert!(publish.contains("assets/*"), "{publish}");
}
