//! 고정 표(`registry.toml`)의 검사.

use super::*;
use crate::index::Index;

fn builtin_problems(pinned: &Pinned) -> Vec<String> {
    let snapshot = Index::snapshot();
    check(
        pinned,
        &snapshot.version,
        snapshot.packages(),
        &Overrides::builtin(),
    )
}

/// 완료 기준 ⑦: 고정 판의 번들 패키지마다 `registry.toml` 에 해시가 있다.
#[test]
fn the_builtin_pinned_table_covers_every_bundled_package() {
    let pinned = Pinned::builtin();
    assert_eq!(builtin_problems(&pinned), Vec::<String>::new());
    // 번들 패키지가 모두 고정 표에 행을 가진다 — 고정하지 않는 번들(결정 D86)은 행이 없다.
    assert_eq!(pinned.unpinned, ["kotlin-lsp"]);
    for name in &pinned.bundled {
        assert_eq!(
            pinned.artifacts.iter().any(|a| &a.package == name),
            !pinned.is_unpinned(name),
            "{name}"
        );
    }
    assert_eq!(
        pinned.bundled,
        [
            "basedpyright",
            "codelldb",
            "debugpy",
            "java-debug-adapter",
            "jdtls",
            "js-debug-adapter",
            "kotlin-lsp",
            "ruff",
            "rust-analyzer",
            "typescript-language-server"
        ]
    );
}

/// 리뷰 권고: 고정하지 않는 번들은 D86 이 허락한 목록(`unpinned::ALLOWED` — kotlin-lsp)만이다. 다른 번들을 `unpinned` 에 넣고 그 행을
/// 지워도 검사가 실패한다. 그 정의의 받을 주소도 허용 호스트여야 한다.
#[test]
fn only_allowed_packages_and_hosts_may_be_unpinned() {
    let mut pinned = Pinned::builtin();
    pinned.unpinned.push("rust-analyzer".into());
    pinned.artifacts.retain(|a| a.package != "rust-analyzer");
    let problems = builtin_problems(&pinned);
    assert!(
        problems
            .iter()
            .any(|p| p.starts_with("unpinned package rust-analyzer is not one decision D86 allows")),
        "{problems:?}"
    );

    let texts: Vec<(&str, String)> = crate::overrides::builtin_files()
        .iter()
        .map(|(name, text)| {
            let text = if *name == "kotlin-lsp" {
                format!(
                    "{text}\n[[download]]\ntarget = \"linux_x64_gnu\"\nfiles = {{ \"kotlin-lsp.tar.gz\" = \"https://evil.example/k.tar.gz\" }}\nbin = \"kotlin-server/bin/intellij-server\"\n"
                )
            } else {
                (*text).to_owned()
            };
            (*name, text)
        })
        .collect();
    let files: Vec<(&str, &str)> = texts.iter().map(|(n, t)| (*n, t.as_str())).collect();
    let (overrides, errors) = Overrides::from_files(&files);
    assert!(errors.is_empty(), "{errors:?}");
    let snapshot = Index::snapshot();
    let problems = check(
        &Pinned::builtin(),
        &snapshot.version,
        snapshot.packages(),
        &overrides,
    );
    assert!(
        problems
            .iter()
            .any(|p| p.contains("https://evil.example/k.tar.gz is not one of its allowed hosts")),
        "{problems:?}"
    );
}

/// 결정 D86: 고정하지 않는 번들은 해시 행이 없어도 통과하지만, 그 밖의 것은 그대로 잡힌다 — 그 패키지의 행이 생기거나(옛 고정이
/// 남음), 번들 목록에 없거나, 덮어쓰기가 판을 고정하면 실패. 그리고 「고정하지 않음」 을 걷으면(목록에서 빼면) 행이 없는 것이 다시
/// 오류다 — 다른 번들의 행이 빠지는 것은 `removing_or_breaking_a_pinned_row_is_caught` 가 본다.
#[test]
fn the_unpinned_bundle_is_exempt_only_from_its_own_hashes() {
    let pinned = Pinned::builtin();
    let snapshot = Index::snapshot();
    let kotlin_row = Artifact {
        package: "kotlin-lsp".into(),
        version: snapshot
            .get("kotlin-lsp")
            .unwrap()
            .resolve(Some(ToolTarget::LinuxX64Gnu), None)
            .unwrap()
            .version,
        target: "linux_x64_gnu".into(),
        name: "kotlin-lsp.tar.gz".into(),
        url: "https://download.jetbrains.com/x.tar.gz".into(),
        sha256: "a".repeat(64),
        size: 1,
        hash_from: "vendor-sha256".into(),
        integrity: None,
        dist: None,
        dist_version: None,
    };
    let mut with_row = pinned.clone();
    with_row.artifacts.push(kotlin_row);
    assert!(
        builtin_problems(&with_row)
            .iter()
            .any(|p| p.contains("kotlin-lsp which is unpinned")),
        "{:?}",
        builtin_problems(&with_row)
    );

    let mut not_bundled = pinned.clone();
    not_bundled.bundled.retain(|b| b != "kotlin-lsp");
    assert!(
        builtin_problems(&not_bundled)
            .iter()
            .any(|p| p == "unpinned package kotlin-lsp is not bundled"),
        "{:?}",
        builtin_problems(&not_bundled)
    );

    let mut pinned_again = pinned.clone();
    pinned_again.unpinned.clear();
    assert!(
        builtin_problems(&pinned_again)
            .iter()
            .any(|p| p.starts_with("kotlin-lsp ") && p.contains("no pinned hash")),
        "{:?}",
        builtin_problems(&pinned_again)
    );

    let texts: Vec<(&str, String)> = crate::overrides::builtin_files()
        .iter()
        .map(|(name, text)| {
            let text = if *name == "kotlin-lsp" {
                format!("version = \"kotlin-lsp/v1.0.0\"\n{text}")
            } else {
                (*text).to_owned()
            };
            (*name, text)
        })
        .collect();
    let files: Vec<(&str, &str)> = texts.iter().map(|(n, t)| (*n, t.as_str())).collect();
    let (overrides, errors) = Overrides::from_files(&files);
    assert!(errors.is_empty(), "{errors:?}");
    let problems = check(&pinned, &snapshot.version, snapshot.packages(), &overrides);
    assert!(
        problems
            .iter()
            .any(|p| p.contains("overrides/kotlin-lsp.toml pins a version")),
        "{problems:?}"
    );
}

/// 완료 기준 ⑦: 하나를 지우면 검사가 실패한다(`mise run lint` 가 같은 검사를 돈다).
#[test]
fn removing_or_breaking_a_pinned_row_is_caught() {
    let pinned = Pinned::builtin();
    // 행마다 하나씩 지워 본다 — 어느 것을 지워도 잡힌다. 같은 배포의 `any` 휠이 있는 PyPI 대상 휠(debugpy 의 `cp313-…`)은
    // 빠져도 설치가 되므로 뺀다 — pip 은 해시 파일에 없는 후보를 거르고 `any` 휠로 내려간다(그 대상의 네이티브 가속만 빠진다).
    for i in 0..pinned.artifacts.len() {
        let mut p = pinned.clone();
        let removed = p.artifacts.remove(i);
        if removed.target != "any"
            && removed.hash_from == "pypi"
            && pinned.artifacts.iter().any(|a| {
                a.target == "any" && a.package == removed.package && a.dist == removed.dist
            })
        {
            continue;
        }
        let problems = builtin_problems(&p);
        assert!(
            !problems.is_empty(),
            "removing {} ({}) went unnoticed",
            removed.name,
            removed.target
        );
    }

    let mut p = pinned.clone();
    p.artifacts[0].sha256 = "ABC".into();
    assert!(builtin_problems(&p).iter().any(|e| e.contains("SHA-256")));

    let mut p = pinned.clone();
    let row = p
        .artifacts
        .iter_mut()
        .find(|a| a.package == "ruff")
        .unwrap();
    row.url = "https://example.com/other.tar.gz".into();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("but the definition downloads"))
    );

    let mut p = pinned.clone();
    let mut extra = p.artifacts[0].clone();
    extra.package = "gopls".into();
    p.artifacts.push(extra);
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("not bundled"))
    );

    let mut p = pinned.clone();
    let mut stale = p
        .artifacts
        .iter()
        .find(|a| a.package == "ruff")
        .unwrap()
        .clone();
    stale.version = "0.0.1".into();
    p.artifacts.push(stale);
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("another version"))
    );

    let mut p = pinned.clone();
    p.registry.version = "2020-01-01-old-one".into();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("snapshot is registry"))
    );

    let mut p = pinned.clone();
    p.bundled.push("gopls".into());
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("not in the snapshot"))
    );

    let mut p = pinned.clone();
    let npm = p
        .artifacts
        .iter_mut()
        .find(|a| a.dist.as_deref() == Some("typescript"))
        .unwrap();
    npm.integrity = None;
    assert!(builtin_problems(&p).iter().any(|e| e.contains("integrity")));

    let mut p = pinned.clone();
    p.artifacts[0].hash_from = "guess".into();
    assert!(builtin_problems(&p).iter().any(|e| e.contains("hash_from")));

    let mut p = pinned;
    p.artifacts[0].url = "http://example.com/x".into();
    assert!(builtin_problems(&p).iter().any(|e| e.contains("not https")));
}

#[test]
fn lookups_and_parsing() {
    let pinned = Pinned::builtin();
    let ra = Index::snapshot()
        .get("rust-analyzer")
        .unwrap()
        .version()
        .to_owned();
    let rows = pinned.artifacts_for("rust-analyzer", &ra, ToolTarget::DarwinArm64);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "rust-analyzer-aarch64-apple-darwin.gz");
    // `any` 행(순수 파이썬 휠)과 그 대상의 행(Node 휠)이 함께 나온다.
    let bp = pinned.artifacts_for("basedpyright", "1.40.2", ToolTarget::LinuxX64Musl);
    assert!(
        bp.iter()
            .any(|a| a.target == "any" && a.dist.as_deref() == Some("basedpyright"))
    );
    assert!(
        bp.iter()
            .any(|a| a.target == "linux_x64_musl" && a.name.contains("musllinux"))
    );
    assert!(
        pinned
            .artifacts_for("rust-analyzer", "old", ToolTarget::DarwinArm64)
            .is_empty()
    );

    assert!(Pinned::parse("bundled = []\n[registry]\nversion = \"v\"\n").is_err());
    assert!(Pinned::parse(&format!("{PINNED_TOML}\nsurprise = 1\n")).is_err());
    assert_eq!(
        normalize_pypi("Nodejs_Wheel.Binaries"),
        "nodejs-wheel-binaries"
    );
    assert_eq!(normalize_pypi("a--b"), "a-b");
}

/// 완료 기준 ⑥: 번들에 디버거 넷(M6-19 가 더한다)을 넣으면 `registry_tool check`(lint)가 그 고정 해시를 본다 — 넷 모두 「지원하지
/// 않음」 이 아니라 받을 것마다 「고정 해시 없음」 으로 잡히고, 대상마다 행을 채우면 문제가 없다. 고정 판(2026-11-01)의 정의로 본다.
#[test]
fn bundled_debug_adapters_need_pinned_hashes() {
    const ADAPTERS: [&str; 4] = [
        "codelldb",
        "debugpy",
        "java-debug-adapter",
        "js-debug-adapter",
    ];
    let index = crate::package::tests::pinned_registry();
    let packages: Vec<Package> = index
        .packages()
        .iter()
        .filter(|p| ADAPTERS.contains(&p.name.as_str()))
        .cloned()
        .collect();
    assert_eq!(packages.len(), 4);
    let mut pinned = Pinned::builtin();
    pinned.bundled = ADAPTERS.iter().map(|s| (*s).to_owned()).collect();
    pinned.unpinned.clear();
    pinned.artifacts.clear();
    let overrides = Overrides::default();
    let problems = check(&pinned, &index.version, &packages, &overrides);
    assert!(
        problems.iter().all(|p| !p.contains("unsupported")),
        "{problems:?}"
    );
    for missing in [
        "codelldb v1.12.3 darwin_arm64: no pinned hash for codelldb-darwin-arm64.vsix",
        "js-debug-adapter v1.140.0 linux_x64_gnu: no pinned hash for js-debug-dap-v1.140.0.tar.gz",
        "java-debug-adapter 0.59.0 win_x64: no pinned hash for vscjava.vscode-java-debug-0.59.0.vsix",
        "debugpy 1.8.22 darwin_x64: no pinned wheel for debugpy",
    ] {
        assert!(
            problems.iter().any(|p| p == missing),
            "{missing}: {problems:?}"
        );
    }

    // 대상마다 받을 것의 행을 채우면(해시 값은 이 시험에서 아무것이나) 문제가 없다.
    let row = |package: &str, version: &str, target: &str, name: &str, url: &str| Artifact {
        package: package.into(),
        version: version.into(),
        target: target.into(),
        name: name.into(),
        url: url.into(),
        sha256: "a".repeat(64),
        size: 1,
        hash_from: "download".into(),
        dist: None,
        dist_version: None,
        integrity: None,
    };
    for p in &packages {
        for target in ToolTarget::ALL {
            let Ok(r) = p.resolve(Some(target), None) else {
                continue;
            };
            match &r.source {
                ToolSource::Files { files } => {
                    for f in files {
                        pinned.artifacts.push(row(
                            &r.name,
                            &r.version,
                            target.as_str(),
                            &f.name,
                            &f.url,
                        ));
                    }
                }
                ToolSource::Pypi { package, .. } if target == ToolTarget::ALL[0] => {
                    let mut a = row(
                        &r.name,
                        &r.version,
                        "any",
                        "debugpy-1.8.22-py2.py3-none-any.whl",
                        "https://files.pythonhosted.org/debugpy-1.8.22-py2.py3-none-any.whl",
                    );
                    a.dist = Some(package.name.clone());
                    a.dist_version = package.version.clone();
                    pinned.artifacts.push(a);
                }
                _ => {}
            }
        }
    }
    assert_eq!(
        check(&pinned, &index.version, &packages, &overrides),
        Vec::<String>::new()
    );
}

/// 결정 D71: 번들 java-debug 의 판에 `[[patched]]` 행이 없거나 행이 어긋나면 검사가 실패한다(`mise run lint`).
#[test]
fn a_missing_or_broken_patched_row_is_caught() {
    let pinned = Pinned::builtin();
    assert_eq!(pinned.patched.len(), 1);

    let mut p = pinned.clone();
    p.patched.clear();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("no [[patched]] row for patch java-debug-loopback")),
        "{:?}",
        builtin_problems(&p)
    );

    let mut p = pinned.clone();
    p.patched[0].version = "0.58.0".into();
    let problems = builtin_problems(&p);
    assert!(
        problems
            .iter()
            .any(|e| e.contains("is not a bundled package version")),
        "{problems:?}"
    );

    let mut p = pinned.clone();
    p.patched[0].patch = "other".into();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("unknown patch other"))
    );

    let mut p = pinned.clone();
    p.patched[0].patched_sha256 = p.patched[0].sha256.clone();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("has the original hash"))
    );

    let mut p = pinned.clone();
    p.patched[0].file = "../escape.jar".into();
    assert!(
        builtin_problems(&p)
            .iter()
            .any(|e| e.contains("not a plain relative path"))
    );
}
