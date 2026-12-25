//! 프로젝트 100개의 git 요약 비용(23-overview-plan.md 「재 본 값」). 시한을 단언하지 않는다 — `--run-ignored all --no-capture` 로 돌려
//! 읽는다. 저장소 하나에 파일 `PW_OVERVIEW_FILES`(기본 1000)개.

use std::time::Instant;

use super::status::{Fx, rt};
use super::*;
use crate::status::overview::GitOverviewParams;
use crate::testing::TestRepo;

const PROJECTS: usize = 100;

#[test]
#[ignore = "measurement"]
fn measure_the_overview_of_100_projects() {
    let files: usize = std::env::var("PW_OVERVIEW_FILES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1000);
    let f = Fx::new();
    let template = TestRepo::with_commit();
    for n in 0..files {
        let dir = template.root().join(format!("src/d{}", n / 50));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(format!("f{n}.txt")),
            format!("file {n}\n").repeat(40),
        )
        .unwrap();
    }
    template.git(&["add", "-A"]);
    template.git(&["commit", "-qm", "files"]);
    template.add_bare_remote("origin");
    template.git(&["push", "-qu", "origin", "HEAD"]);
    template.git(&["commit", "-q", "--allow-empty", "-m", "ahead"]);
    let base = template.base().join("many");
    fs::create_dir_all(&base).unwrap();
    let ids: Vec<String> = (0..PROJECTS)
        .map(|n| {
            let root = base.join(format!("p{n}"));
            let ok = std::process::Command::new("cp")
                .args(["-R"])
                .arg(template.root())
                .arg(&root)
                .status()
                .unwrap();
            assert!(ok.success());
            // 복사한 파일의 stat 을 index 에 맞춘다 — 사람이 쓰던 저장소처럼.
            template.git_in(&root, &["status", "--porcelain"]);
            fs::write(root.join("changed.txt"), "x").unwrap();
            f.project(&root)
        })
        .collect();
    let all = |at_once: usize, fresh: bool| {
        let started = Instant::now();
        rt().block_on(async {
            let mut waiting = ids.iter();
            let mut running = tokio::task::JoinSet::new();
            loop {
                while running.len() < at_once
                    && let Some(id) = waiting.next()
                {
                    let status = Arc::clone(&f.status);
                    let project_id = id.clone();
                    running.spawn(async move {
                        let one = Instant::now();
                        let got = status
                            .overview(GitOverviewParams { project_id, fresh })
                            .await
                            .unwrap();
                        assert_eq!((got.changes, got.ahead), (Some(1), Some(1)));
                        one.elapsed()
                    });
                }
                if running.join_next().await.is_none() {
                    break;
                }
            }
        });
        started.elapsed()
    };
    eprintln!("files per project: {files}");
    eprintln!("100 projects, first:          {:?}", all(100, false));
    eprintln!("100 projects, kept 60 s:      {:?}", all(100, false));
    eprintln!("100 projects, counted again:  {:?}", all(100, true));
    eprintln!("100 projects, one at a time:  {:?}", all(1, true));
}
