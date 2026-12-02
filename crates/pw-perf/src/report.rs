//! 결과: 기계가 읽는 JSON(`result.json`)과 사람이 읽는 요약(`summary.md`).

use serde::Serialize;

use crate::stats::{Summary, summarize};

/// 목표(docs/design/06-roadmap.md 「성능 목표 (검증 기준)」). 넘어도 측정은 실패하지 않는다 — 기록만 한다.
pub const TARGET_COLD_START_MS: f64 = 1500.0;
/// 06 의 「300MB」 는 300 × 10^6 바이트로 본다(MB 보다 엄격한 쪽). 요약도 MB(10^6) 로 적는다.
pub const TARGET_IDLE_FOOTPRINT_BYTES: u64 = 300 * MB;
const MB: u64 = 1_000_000;
/// 유휴 메모리를 뜨는 때(첫 프레임 뒤 초). 회의 값은 이 표본 중 합이 가장 작은 것이다 — WebContent 는 GC · 해제 시점으로 같은 코드에서도
/// 회마다 수십 MB 흔들려(M7-26d 의 `123332` — 같은 웹뷰 코드에서 186 – 237 MB, 앞 실행 145 – 150) 표본 하나는 「코드가 무거워졌는가」 를
/// 가르지 못한다. 가장 작은 값은 그 시점에 실제로 붙들고 있던 것의 위쪽 한계다(사람 판정 2026-12-02).
pub const IDLE_SAMPLES_SECS: [u64; 3] = [10, 20, 30];
const GIB: u64 = 1 << 30;

/// 무엇에서 무엇까지 쟀는가. 결과 파일만 받은 사람도 읽을 수 있게 결과에 함께 싣는다(정본은 CONTRIBUTING.md
/// 「성능 기준선」 절).
pub const DEFINITIONS: Definitions = Definitions {
    start: "wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project)",
    end: "the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt",
    idle: "memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded",
    memory: "sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone",
    cache: "warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians",
};

#[derive(Debug, Clone, Serialize)]
pub struct Definitions {
    pub start: &'static str,
    pub end: &'static str,
    pub idle: &'static str,
    pub memory: &'static str,
    pub cache: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct Report {
    pub schema: u32,
    pub definitions: Definitions,
    pub build: Build,
    pub commit: Commit,
    pub os: Os,
    pub hardware: Hardware,
    pub settings: Settings,
    pub runs: Vec<Run>,
    /// 중앙값에 든 회 수(준비 회와 제외한 회를 뺀 것).
    pub valid_runs: usize,
    /// 유효한 회가 `--runs` 의 절반보다 적을 때의 경고([`too_few_valid`]). 있으면 pw-perf 는 3 으로 끝난다.
    pub warning: Option<String>,
    pub summary: Summaries,
    pub targets: Targets,
}

#[derive(Debug, Clone, Serialize)]
pub struct Build {
    /// `release` · `debug` · `unknown`. 바이너리가 놓인 `target/<프로필>/` 로 판정한다. 기준선은 release 번들만이다.
    pub profile: String,
    pub app: String,
    pub binary: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Commit {
    pub sha: Option<String>,
    /// 측정할 때 작업 트리에 커밋하지 않은 변경이 있었는가.
    pub dirty: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Os {
    pub name: String,
    pub version: Option<String>,
    pub build: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hardware {
    pub model: Option<String>,
    pub cpu: Option<String>,
    pub cpus: Option<u32>,
    pub memory_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Settings {
    pub runs: usize,
    pub warmup: usize,
    pub idle_secs: u64,
    /// 유휴 메모리 표본을 뜬 때(첫 프레임 뒤 초) — [`IDLE_SAMPLES_SECS`]. 회의 `memory` 는 그중 합이 가장 작은 표본이다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub idle_samples_secs: Vec<u64>,
    /// `--project` 로 연 폴더(없으면 회마다 만든 빈 프로젝트). 기준선이 어떤 프로젝트의 것인지 결과가 말해야 한다(M2-22).
    pub project: Option<String>,
    /// 사람이 붙인 이름(`--label` — 예: 같은 측정을 두 번들로 잴 때 어느 번들인지, M3-21).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// 유휴 표본 전에 연 DB 연결(`--db-idle`, M3-21 「DB 연결 하나를 연 프로젝트」). 있으면 유휴 시간은 그 연결의 세션이 열린 때부터다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub db_connection: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Run {
    pub index: usize,
    pub warmup: bool,
    /// 기준선에서 뺀 이유(창이 첫 프레임 전에 가려졌다, 화면이 잠겼다). `None` 이면 유효한 회다.
    pub excluded: Option<String>,
    /// 시작 → 첫 프레임.
    pub cold_start_ms: f64,
    /// 시작 → 띄운 프로세스(CLI)가 `main` 에 들어온 때.
    pub launcher_main_ms: Option<f64>,
    /// 시작 → 떼어 띄운 앱 프로세스가 `main` 에 들어온 때.
    pub app_main_ms: Option<f64>,
    /// 첫 프레임 → DB 연결의 세션이 열린 때(`--db-idle` 만 — 콘솔에서 [연결] 을 눌러 세션이 열리기까지).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub db_connected_ms: Option<f64>,
    pub launcher_pid: u32,
    pub app_pid: u32,
    /// 메모리를 합친 묶음의 키: 책임 프로세스가 이 pid 인 프로세스를 모았다(앱 pid 이거나 띄운 pid).
    pub group: u32,
    /// 띄운 프로세스와 첫 프레임을 낸 프로세스가 다른가(CLI 콜드 스타트는 앱을 떼어 다시 띄운다).
    pub detached: bool,
    /// 이 회의 유휴 메모리 — 표본이 여럿이면 합이 가장 작은 것([`least_sample`]).
    pub memory: Memory,
    /// 유휴 표본 전부(뜬 때 · 프로세스별 값). 판정은 `memory`(가장 작은 합)로 한다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub memory_samples: Vec<MemorySample>,
    /// 끄고 나서도 남은 프로세스(pid). 비어야 한다.
    pub leftovers: Vec<u32>,
    /// SIGTERM 으로 끝나지 않아 SIGKILL 을 보냈는가.
    pub killed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Memory {
    pub footprint_bytes: u64,
    pub rss_bytes: u64,
    pub processes: Vec<Process>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemorySample {
    /// 첫 프레임 뒤 초.
    pub at_secs: u64,
    pub memory: Memory,
}

/// 유휴 표본의 때: `--idle-samples` 가 있으면 그것, `--idle-secs S` 만 있으면 `[S]`(예전 방식 — 표본 하나), 둘 다 없으면
/// [`IDLE_SAMPLES_SECS`]. 비거나 0 이 든 목록은 거절하고 오름차순 · 중복 없이 둔다.
pub fn idle_samples_of(
    samples: Option<Vec<u64>>,
    idle_secs: Option<u64>,
) -> Result<Vec<u64>, String> {
    let mut list = match (samples, idle_secs) {
        (Some(list), _) => list,
        (None, Some(s)) => vec![s],
        (None, None) => IDLE_SAMPLES_SECS.to_vec(),
    };
    if list.is_empty() || list.contains(&0) {
        return Err("--idle-samples needs seconds above 0".into());
    }
    list.sort_unstable();
    list.dedup();
    Ok(list)
}

/// 합(`footprint_bytes`)이 가장 작은 표본. 같으면 이른 것.
pub fn least_sample(samples: &[MemorySample]) -> Option<&MemorySample> {
    samples.iter().reduce(|best, s| {
        if s.memory.footprint_bytes < best.memory.footprint_bytes {
            s
        } else {
            best
        }
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct Process {
    pub pid: u32,
    pub name: String,
    pub footprint_bytes: u64,
    pub rss_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Summaries {
    pub cold_start_ms: Option<Summary>,
    pub app_main_ms: Option<Summary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub db_connected_ms: Option<Summary>,
    pub footprint_bytes: Option<Summary>,
    pub rss_bytes: Option<Summary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Targets {
    pub cold_start_ms: f64,
    pub idle_footprint_bytes: u64,
    /// 중앙값이 목표 안인가. 값이 없으면 `None`.
    pub cold_start_met: Option<bool>,
    pub idle_footprint_met: Option<bool>,
}

pub fn valid_runs(runs: &[Run]) -> usize {
    runs.iter()
        .filter(|r| !r.warmup && r.excluded.is_none())
        .count()
}

/// 유효한 회가 요청한 측정 회 수의 절반보다 적은가 — 중앙값이 몇 회의 값일 뿐이라 기준선으로 읽으면 안 된다.
pub fn too_few_valid(valid: usize, requested: usize) -> Option<String> {
    (valid * 2 < requested).then(|| {
        format!(
            "only {valid} of {requested} measured runs are valid (the rest were excluded or failed — see the runs and failed runs); the medians are not a baseline — rerun with the project window unobscured"
        )
    })
}

/// 준비 운전(warm-up)과 제외한 회를 뺀 회만 모은다.
pub fn summarize_runs(runs: &[Run]) -> Summaries {
    let measured: Vec<&Run> = runs
        .iter()
        .filter(|r| !r.warmup && r.excluded.is_none())
        .collect();
    let values = |f: &dyn Fn(&Run) -> Option<f64>| -> Option<Summary> {
        summarize(&measured.iter().filter_map(|r| f(r)).collect::<Vec<_>>())
    };
    Summaries {
        cold_start_ms: values(&|r| Some(r.cold_start_ms)),
        app_main_ms: values(&|r| r.app_main_ms),
        db_connected_ms: values(&|r| r.db_connected_ms),
        footprint_bytes: values(&|r| Some(r.memory.footprint_bytes as f64)),
        rss_bytes: values(&|r| Some(r.memory.rss_bytes as f64)),
    }
}

pub fn targets(summary: &Summaries) -> Targets {
    Targets {
        cold_start_ms: TARGET_COLD_START_MS,
        idle_footprint_bytes: TARGET_IDLE_FOOTPRINT_BYTES,
        cold_start_met: summary
            .cold_start_ms
            .map(|s| s.median < TARGET_COLD_START_MS),
        idle_footprint_met: summary
            .footprint_bytes
            .map(|s| s.median < TARGET_IDLE_FOOTPRINT_BYTES as f64),
    }
}

fn mb(bytes: f64) -> String {
    format!("{:.1}", bytes / MB as f64)
}

fn met(value: Option<bool>) -> &'static str {
    match value {
        Some(true) => "within target",
        Some(false) => "over target",
        None => "no value",
    }
}

/// 사람이 읽는 요약(GitHub job summary 에도 그대로 붙인다).
/// 요약 머리의 빌드 · 커밋 · OS · 하드웨어 줄(개행 없이). git 시나리오 요약(`crate::git`)도 쓴다.
pub fn environment(build: &Build, commit: &Commit, os: &Os, hw: &Hardware) -> String {
    let sha = match (&commit.sha, commit.dirty) {
        (Some(sha), Some(true)) => format!("`{sha}` (uncommitted changes)"),
        (Some(sha), _) => format!("`{sha}`"),
        (None, _) => "unknown".into(),
    };

    format!(
        "- build: {} (`{}`)\n- commit: {sha}\n- os: {} {} ({})\n- hardware: {} · {} · {} CPUs · {} GiB",
        build.profile,
        build.app,
        os.name,
        os.version.as_deref().unwrap_or("?"),
        os.build.as_deref().unwrap_or("?"),
        hw.model.as_deref().unwrap_or("?"),
        hw.cpu.as_deref().unwrap_or("?"),
        hw.cpus.map_or("?".into(), |n| n.to_string()),
        hw.memory_bytes
            .map_or("?".into(), |b| (b / GIB).to_string()),
    )
}

/// 회 표의 footprint 칸: 판정 값(가장 작은 합), 표본이 여럿이면 뒤에 표본마다의 합.
fn footprint_cell(run: &Run) -> String {
    let least = mb(run.memory.footprint_bytes as f64);
    if run.memory_samples.len() < 2 {
        return least;
    }
    let all: Vec<String> = run
        .memory_samples
        .iter()
        .map(|s| format!("{}s {}", s.at_secs, mb(s.memory.footprint_bytes as f64)))
        .collect();
    format!("{least} ({})", all.join(" · "))
}

/// 요약의 「idle =」 글: 표본이 여럿이면 그 때들과 「가장 작은 합」.
fn idle_label(settings: &Settings) -> String {
    match settings.idle_samples_secs.as_slice() {
        [] => format!("{}s after the first frame", settings.idle_secs),
        [one] => format!("{one}s after the first frame"),
        many => format!(
            "least sum of the samples at {} s after the first frame",
            many.iter()
                .map(u64::to_string)
                .collect::<Vec<_>>()
                .join(" · ")
        ),
    }
}

pub fn markdown(report: &Report) -> String {
    let mut out = String::new();
    let push = |out: &mut String, line: String| {
        out.push_str(&line);
        out.push('\n');
    };
    push(&mut out, "## Pitwall performance baseline".into());
    push(&mut out, String::new());
    if let Some(warning) = &report.warning {
        push(&mut out, format!("> **Warning:** {warning}."));
        push(&mut out, String::new());
    }
    if report.build.profile != "release" {
        push(
            &mut out,
            format!(
                "> **Not a baseline:** measured a `{}` build. Baselines are release bundles.",
                report.build.profile
            ),
        );
        push(&mut out, String::new());
    }
    push(
        &mut out,
        environment(&report.build, &report.commit, &report.os, &report.hardware),
    );
    push(
        &mut out,
        format!(
            "- runs: {} measured ({} valid, {} excluded) + {} warm-up · idle = {} · MB = 10^6 bytes",
            report.settings.runs,
            report.valid_runs,
            report
                .runs
                .iter()
                .filter(|r| !r.warmup && r.excluded.is_some())
                .count(),
            report.settings.warmup,
            idle_label(&report.settings)
        ),
    );
    if let Some(project) = &report.settings.project {
        push(&mut out, format!("- project: `{project}`"));
    }
    if let Some(label) = &report.settings.label {
        push(&mut out, format!("- label: {label}"));
    }
    if let Some(db) = &report.settings.db_connection {
        push(
            &mut out,
            format!(
                "- DB connection opened before the idle sample: {db} (idle = {}s after its session opened)",
                report.settings.idle_secs
            ),
        );
    }
    push(&mut out, String::new());
    push(&mut out, "| metric | median | min – max | target |".into());
    push(&mut out, "| --- | --- | --- | --- |".into());
    let s = &report.summary;
    let t = &report.targets;
    if let Some(c) = s.cold_start_ms {
        push(
            &mut out,
            format!(
                "| cold start → project window first frame | {:.0} ms | {:.0} – {:.0} ms | < {:.0} ms ({}) |",
                c.median,
                c.min,
                c.max,
                t.cold_start_ms,
                met(t.cold_start_met)
            ),
        );
    }
    if let Some(m) = s.footprint_bytes {
        push(
            &mut out,
            format!(
                "| idle memory (phys_footprint, app + WebKit) | {} MB | {} – {} MB | < {} MB ({}) |",
                mb(m.median),
                mb(m.min),
                mb(m.max),
                t.idle_footprint_bytes / MB,
                met(t.idle_footprint_met)
            ),
        );
    }
    if let Some(r) = s.rss_bytes {
        push(
            &mut out,
            format!(
                "| idle memory (RSS, same processes; reference) | {} MB | {} – {} MB | |",
                mb(r.median),
                mb(r.min),
                mb(r.max)
            ),
        );
    }
    if let Some(c) = s.db_connected_ms {
        push(
            &mut out,
            format!(
                "| first frame → DB session opened (console [Connect]) | {:.0} ms | {:.0} – {:.0} ms | |",
                c.median, c.min, c.max
            ),
        );
    }
    if let Some(a) = s.app_main_ms {
        push(
            &mut out,
            format!(
                "| start → detached app process enters `main` | {:.0} ms | {:.0} – {:.0} ms | |",
                a.median, a.min, a.max
            ),
        );
    }
    push(&mut out, String::new());
    push(
        &mut out,
        "| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |".into(),
    );
    push(&mut out, "| --- | --- | --- | --- | --- | --- |".into());
    for run in &report.runs {
        let names: Vec<String> = run
            .memory
            .processes
            .iter()
            .map(|p| format!("{} {}", p.name, mb(p.footprint_bytes as f64)))
            .collect();
        push(
            &mut out,
            format!(
                "| {}{}{} | {:.0} | {} | {} | {} | {} |",
                run.index,
                if run.warmup { " (warm-up)" } else { "" },
                run.excluded
                    .as_deref()
                    .map_or(String::new(), |why| format!(" (excluded: {why})")),
                run.cold_start_ms,
                run.app_main_ms.map_or("?".into(), |v| format!("{v:.0}")),
                footprint_cell(run),
                mb(run.memory.rss_bytes as f64),
                names.join(" · ")
            ),
        );
    }
    push(&mut out, String::new());
    let d = &report.definitions;
    push(
        &mut out,
        format!(
            "Start: {}. End: {}. Memory: {}; {}. Cache: {}.",
            d.start, d.end, d.memory, d.idle, d.cache
        ),
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(index: usize, warmup: bool, cold: f64, footprint: u64) -> Run {
        Run {
            index,
            warmup,
            excluded: None,
            cold_start_ms: cold,
            launcher_main_ms: Some(5.0),
            app_main_ms: Some(40.0),
            db_connected_ms: None,
            launcher_pid: 1,
            app_pid: 2,
            group: 2,
            detached: true,
            memory: Memory {
                footprint_bytes: footprint,
                rss_bytes: footprint * 2,
                processes: Vec::new(),
            },
            memory_samples: Vec::new(),
            leftovers: Vec::new(),
            killed: false,
        }
    }

    fn mem(footprint: u64) -> Memory {
        Memory {
            footprint_bytes: footprint,
            rss_bytes: 0,
            processes: Vec::new(),
        }
    }

    /// 유휴 메모리는 10 · 20 · 30 초 표본 중 합이 가장 작은 것이다(같으면 이른 것). 표본은 모두 결과에 남고 요약 칸에 보인다.
    #[test]
    fn the_idle_value_is_the_least_sample_and_every_sample_is_kept() {
        let samples: Vec<MemorySample> = [(10, 300 * MB), (20, 250 * MB), (30, 260 * MB)]
            .into_iter()
            .map(|(at_secs, b)| MemorySample {
                at_secs,
                memory: mem(b),
            })
            .collect();
        assert_eq!(least_sample(&samples).unwrap().at_secs, 20);
        let tie = [
            MemorySample {
                at_secs: 10,
                memory: mem(5),
            },
            MemorySample {
                at_secs: 20,
                memory: mem(5),
            },
        ];
        assert_eq!(least_sample(&tie).unwrap().at_secs, 10);
        assert!(least_sample(&[]).is_none());

        let mut r = report(None);
        r.settings.idle_samples_secs = IDLE_SAMPLES_SECS.to_vec();
        r.runs[0].memory = least_sample(&samples).unwrap().memory.clone();
        r.runs[0].memory_samples = samples;
        r.summary = summarize_runs(&r.runs);
        let md = markdown(&r);
        assert!(
            md.contains("idle = least sum of the samples at 10 · 20 · 30 s after the first frame"),
            "{md}"
        );
        assert!(
            md.contains("| 250.0 (10s 300.0 · 20s 250.0 · 30s 260.0) |"),
            "{md}"
        );
        assert_eq!(r.summary.footprint_bytes.unwrap().median, (250 * MB) as f64);
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["runs"][0]["memory_samples"][2]["at_secs"], 30);
        assert_eq!(json["settings"]["idle_samples_secs"][1], 20);
    }

    #[test]
    fn idle_sample_times_default_to_ten_twenty_thirty() {
        assert_eq!(idle_samples_of(None, None).unwrap(), [10, 20, 30]);
        assert_eq!(idle_samples_of(None, Some(15)).unwrap(), [15]);
        assert_eq!(
            idle_samples_of(Some(vec![30, 10, 10]), Some(5)).unwrap(),
            [10, 30]
        );
        assert!(idle_samples_of(Some(vec![]), None).is_err());
        assert!(idle_samples_of(Some(vec![0, 10]), None).is_err());
    }

    #[test]
    fn warm_up_runs_stay_out_of_the_medians() {
        let runs = [
            run(0, true, 5000.0, 900 * MB),
            run(1, false, 700.0, 200 * MB),
            run(2, false, 900.0, 250 * MB),
            run(3, false, 800.0, 220 * MB),
        ];
        let s = summarize_runs(&runs);
        let cold = s.cold_start_ms.unwrap();
        assert_eq!((cold.median, cold.max, cold.n), (800.0, 900.0, 3));
        assert_eq!(s.footprint_bytes.unwrap().median, (220 * MB) as f64);
        let t = targets(&s);
        assert_eq!(t.cold_start_met, Some(true));
        assert_eq!(t.idle_footprint_met, Some(true));
    }

    #[test]
    fn excluded_runs_stay_out_of_the_medians() {
        let mut hidden = run(2, false, 47000.0, 100 * MB);
        hidden.excluded = Some("window hidden before its first frame".into());
        let runs = [run(1, false, 500.0, 116 * MB), hidden];
        let cold = summarize_runs(&runs).cold_start_ms.unwrap();
        assert_eq!((cold.median, cold.max, cold.n), (500.0, 500.0, 1));
    }

    #[test]
    fn fewer_valid_runs_than_half_the_request_warn() {
        assert_eq!(too_few_valid(3, 5), None);
        assert_eq!(too_few_valid(2, 4), None);
        assert!(too_few_valid(2, 5).unwrap().contains("only 2 of 5"));
        assert!(too_few_valid(0, 1).is_some());
        let mut hidden = run(2, false, 47000.0, 100 * MB);
        hidden.excluded = Some("hidden".into());
        let runs = [run(0, true, 900.0, 1), run(1, false, 500.0, 1), hidden];
        assert_eq!(valid_runs(&runs), 1);
    }

    /// 06 의 300MB 는 10^6 바이트 단위다 — 300 × 10^6 과 300 MiB(314.6 × 10^6) 사이의 값은 넘은 것으로 본다.
    #[test]
    fn the_memory_target_is_in_decimal_megabytes() {
        let runs = [run(0, false, 500.0, 305_000_000)];
        assert_eq!(
            targets(&summarize_runs(&runs)).idle_footprint_met,
            Some(false)
        );
        let runs = [run(0, false, 500.0, 299_000_000)];
        assert_eq!(
            targets(&summarize_runs(&runs)).idle_footprint_met,
            Some(true)
        );
    }

    #[test]
    fn a_median_over_the_target_is_reported_not_failed() {
        let runs = [run(0, false, 1600.0, 310 * MB)];
        let t = targets(&summarize_runs(&runs));
        assert_eq!(t.cold_start_met, Some(false));
        assert_eq!(t.idle_footprint_met, Some(false));
    }

    fn report(project: Option<&str>) -> Report {
        let runs = vec![run(1, false, 500.0, 120 * MB)];
        let summary = summarize_runs(&runs);
        Report {
            schema: 1,
            definitions: DEFINITIONS,
            build: Build {
                profile: "release".into(),
                app: "Pitwall.app".into(),
                binary: "pitwall".into(),
            },
            commit: Commit {
                sha: None,
                dirty: None,
            },
            os: Os {
                name: "macOS".into(),
                version: None,
                build: None,
            },
            hardware: Hardware {
                model: None,
                cpu: None,
                cpus: None,
                memory_bytes: None,
            },
            settings: Settings {
                runs: 1,
                warmup: 0,
                idle_secs: 10,
                idle_samples_secs: Vec::new(),
                project: project.map(str::to_owned),
                label: None,
                db_connection: None,
            },
            valid_runs: 1,
            warning: None,
            targets: targets(&summary),
            summary,
            runs,
        }
    }

    #[test]
    fn the_measured_project_is_named_in_the_result_and_the_summary() {
        let named = report(Some("/tmp/graph"));
        assert!(markdown(&named).contains("- project: `/tmp/graph`"));
        let json = serde_json::to_value(&named).unwrap();
        assert_eq!(json["settings"]["project"], "/tmp/graph");
        let empty = report(None);
        assert!(!markdown(&empty).contains("- project:"));
        assert!(serde_json::to_value(&empty).unwrap()["settings"]["project"].is_null());
    }

    /// 「DB 연결 하나를 연 프로젝트」(M3-21)는 결과와 요약이 그 연결과 세션이 열린 시간을 말한다. 없으면 그 줄 · 키가 없다.
    #[test]
    fn an_opened_db_connection_is_named_in_the_result_and_the_summary() {
        let mut r = report(None);
        assert!(!markdown(&r).contains("DB connection"));
        assert!(
            serde_json::to_value(&r).unwrap()["settings"]
                .get("db_connection")
                .is_none()
        );
        r.settings.db_connection = Some("postgres 127.0.0.1:5432/perf".into());
        r.settings.label = Some("default bundle".into());
        r.runs[0].db_connected_ms = Some(80.0);
        r.summary = summarize_runs(&r.runs);
        let md = markdown(&r);
        assert!(
            md.contains(
                "- DB connection opened before the idle sample: postgres 127.0.0.1:5432/perf"
            ),
            "{md}"
        );
        assert!(md.contains("- label: default bundle"), "{md}");
        assert!(
            md.contains("| first frame → DB session opened (console [Connect]) | 80 ms"),
            "{md}"
        );
        assert_eq!(
            serde_json::to_value(&r).unwrap()["runs"][0]["db_connected_ms"],
            80.0
        );
    }
}
