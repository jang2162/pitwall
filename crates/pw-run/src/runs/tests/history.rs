//! 실행 관리자를 지나는 실행 기록(22-run-history-plan RH-05 · RH-06): 무엇이 디스크에 닿는가, 끄기, 앱을 끌 때, RPC 와 툴.

use super::*;
use crate::runs::history::methods::{RunHistoryList, RunHistoryLog};
use crate::runs::history::tool::{RunToolHistory, RunToolHistoryParams};
use crate::runs::history::{RunLogState, RunOutcome};
use crate::runs::tool::RunToolLauncher;

const TOKEN: &str = "tok_9f8e7d6c5b4a/+x";

struct Recorded {
    f: Fixture,
    settings: Arc<Mutex<HistorySettings>>,
}

fn recorded(f: Fixture) -> Recorded {
    let settings = Arc::new(Mutex::new(HistorySettings {
        enabled: true,
        logs: true,
    }));
    attach(&f.runs, &f, &settings);
    Recorded { f, settings }
}

fn attach(runs: &Runs, f: &Fixture, settings: &Arc<Mutex<HistorySettings>>) {
    let settings = Arc::clone(settings);
    runs.attach_history(
        &f.tmp.path().join("state"),
        HistoryLimits::default(),
        move || *lock(&settings),
    );
}

fn exited(code: i32) -> RunExit {
    RunExit {
        code: Some(code),
        signal: None,
        remote: None,
    }
}

/// `state` 아래 모든 파일(기록 DB · 저널 · 로그)의 바이트.
fn everything_on_disk(f: &Fixture) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    let mut dirs = vec![f.tmp.path().join("state")];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                out.push((path, bytes));
            }
        }
    }
    out
}

/// 이 단계의 완료 기준: 앱을 껐다 켜도 실패한 실행의 로그가 보이고, 환경 변수로 준 토큰은 어느 파일에도 없다 — 두 번에 나뉘어 찍혀도,
/// URL 인코딩 · base64 로 찍혀도, 여러 줄이어도.
#[tokio::test]
async fn yesterdays_failed_run_is_readable_and_its_token_is_masked() {
    let r = recorded(Fixture::fake(RunLimits::default()));
    let f = &r.f;
    f.config(
        &f.root.clone(),
        "test",
        &format!(
            "name = \"Tests\"\ntype = \"command\"\nprogram = \"test\"\nargs = [\"--password=argument-secret\"]\n\
             env = {{ API_TOKEN = {}, PEM = \"line-one-abc\\nline-two-def\" }}",
            toml_str(TOKEN)
        ),
    );
    let info = f.start("test");
    let (_, run) = f.fake_launcher().last();
    let (a, b) = TOKEN.split_at(7);
    run.output.write(b"connecting with ");
    run.output.write(a.as_bytes());
    run.output.write(b.as_bytes());
    run.output.write(b"\r\nGET /?t=tok_9f8e7d6c5b4a%2F%2Bx\r\n");
    run.output
        .write(format!("Basic {}\r\n", STANDARD.encode(format!("me:{TOKEN}"))).as_bytes());
    run.output.write(
        b"web | line-one-abc\r\nweb | line-two-def\r\nused argument-secret\r\nFAILED 1 test\r\n",
    );
    run.output.exited(exited(1));
    let first = f.runs.history().unwrap();
    assert!(first.settle(Duration::from_secs(20)));

    let disk = everything_on_disk(f);
    assert!(
        disk.iter()
            .any(|(path, _)| path.extension().is_some_and(|e| e == "log"))
    );
    for (path, bytes) in &disk {
        for secret in [
            "9f8e7d6c5b4a",
            "line-one",
            "line-two",
            "argument-secret",
            "OWY4ZTdkNmM1",
        ] {
            assert!(
                !bytes.windows(secret.len()).any(|w| w == secret.as_bytes()),
                "{secret} is in {}",
                path.display()
            );
        }
    }

    // 앱을 다시 켠 것과 같은 새 관리자.
    let again = Fixture::fake(RunLimits::default()).runs;
    attach(&again, f, &r.settings);
    let (record, log) = {
        let history = again.history().unwrap();
        let record = history.get(&f.project, &info.run_id).unwrap().unwrap();
        let log = history.log(&record).unwrap().unwrap();
        (record, String::from_utf8(log).unwrap())
    };
    assert_eq!(
        (record.name.as_str(), record.outcome),
        ("Tests", RunOutcome::Exited)
    );
    assert_eq!(record.config_type.as_deref(), Some("command"));
    assert_eq!(record.exit, Some(exited(1)));
    assert!(
        log.starts_with("connecting with ••••••\r\nGET /?t=••••••\r\n"),
        "{log}"
    );
    assert!(log.ends_with("used ••••••\r\nFAILED 1 test\r\n"), "{log}");
}

/// 띄우기가 돌아오기 전에 끝난 프로그램도 시작 · 끝이 차례대로 남는다. 앱이 띄우지 못한 것은 남지 않는다.
#[tokio::test]
async fn a_program_that_ends_at_once_is_recorded() {
    let r = recorded(Fixture::fake(RunLimits::default()));
    r.f.shell_config("quick", "true");
    r.f.fake_launcher()
        .exit_at_launch
        .store(true, Ordering::SeqCst);
    let info = r.f.start("quick");
    let history = r.f.runs.history().unwrap();
    let record = history.get(&r.f.project, &info.run_id).unwrap().unwrap();
    assert_eq!(
        (record.outcome, record.exit.clone()),
        (RunOutcome::Exited, Some(exited(0)))
    );
    assert_eq!(history.log(&record).unwrap().unwrap(), b"bye\n");
}

/// 끄면 그 뒤의 것부터 남지 않는다. 로그만 끄면 기록은 남는다.
#[tokio::test]
async fn turning_it_off_stops_the_records_or_only_the_logs() {
    let r = recorded(Fixture::fake(RunLimits::default()));
    let f = &r.f;
    f.shell_config("a", "true");
    let run = |id: &str| {
        let info = f.start(id);
        let (_, run) = f.fake_launcher().last();
        (info.run_id, run)
    };
    let (logged, first) = run("a");
    // 도는 사이에 로그를 끈다.
    lock(&r.settings).logs = false;
    first.output.write(b"confidential\n");
    first.output.exited(exited(0));
    lock(&r.settings).enabled = false;
    let (off, second) = run("a");
    second.output.exited(exited(0));
    let history = f.runs.history().unwrap();
    let record = history.get(&f.project, &logged).unwrap().unwrap();
    assert_eq!(
        (record.outcome, record.log),
        (RunOutcome::Exited, RunLogState::Off)
    );
    assert_eq!(history.get(&f.project, &off).unwrap(), None);
    for (path, bytes) in everything_on_disk(f) {
        assert!(
            !bytes.windows(12).any(|w| w == b"confidential"),
            "{}",
            path.display()
        );
    }
}

/// 비밀을 넘기지 않은 종류(`sql`)의 출력은 디스크에 닿지 않는다.
#[tokio::test]
async fn output_whose_secrets_are_not_known_is_not_saved() {
    let r = recorded(Fixture::fake(RunLimits::default()));
    let f = &r.f;
    let new = NewRun {
        project_id: f.project.clone(),
        config: "seed".into(),
        name: "Seed".into(),
        launched_by: LaunchedBy::Window { window: None },
        worktree: None,
        cwd: None,
        profile: None,
        relaunch: Relaunch::None,
        size: DEFAULT_SIZE,
        restart_of: None,
        meta: RunMeta::default(),
    };
    let info = f
        .runs
        .start_kind(new, |output| {
            output.write(b"customer row\n");
            output.exited(exited(0));
            Ok(Arc::new(FakeRun {
                output,
                stops: AtomicUsize::new(0),
                inputs: Mutex::default(),
            }) as Arc<dyn RunKind>)
        })
        .unwrap();
    let history = f.runs.history().unwrap();
    let record = history.get(&f.project, &info.run_id).unwrap().unwrap();
    assert_eq!(record.log, RunLogState::NotKept);
    for (path, bytes) in everything_on_disk(f) {
        assert!(
            !bytes.windows(8).any(|w| w == b"customer"),
            "{}",
            path.display()
        );
    }
}

/// 앱을 끄면 도는 실행(실제 프로세스)을 끝내고 그 끝까지 적은 뒤 돌아온다. 사람이 끈 것이라 서버도 뜻밖의 끝이 아니다.
#[tokio::test(flavor = "multi_thread")]
async fn quitting_the_app_records_its_runs_as_stopped() {
    let r = recorded(Fixture::real());
    let f = &r.f;
    f.config(
        &f.root.clone(),
        "server",
        "name = \"server\"\ntype = \"shell\"\ncommand = \"echo up; exec sleep 600\"\n[ready]\nlog = \"^up$\"",
    );
    let mut ready = f.bus.subscribe(Filter::all().topics([TOPIC_READY]));
    let info = f.start("server");
    tokio::time::timeout(Duration::from_secs(20), ready.recv())
        .await
        .expect("not ready");
    tokio::task::spawn_blocking(crate::shutdown).await.unwrap();
    let record = f
        .runs
        .history()
        .unwrap()
        .on_disk(&f.project, &info.run_id)
        .unwrap();
    assert_eq!(
        (record.outcome, record.stopped, record.unexpected_exit),
        (RunOutcome::Exited, true, false)
    );
    assert_eq!(record.log, RunLogState::Kept);
}

/// 창의 RPC 는 그 프로젝트 창만, 툴은 에이전트만. 에이전트에게는 가린 로그와 사람 · 에이전트만 알린다.
#[tokio::test]
async fn the_history_is_read_within_the_project() {
    let r = recorded(Fixture::fake(RunLimits::default()));
    let f = &r.f;
    let (other, _) = f.project("other", true);
    f.config(
        &f.root.clone(),
        "job",
        &format!(
            "name = \"Job\"\ntype = \"command\"\nprogram = \"job\"\nenv = {{ T = {} }}",
            toml_str(TOKEN)
        ),
    );
    let info = f.start("job");
    let (_, run) = f.fake_launcher().last();
    run.output
        .write(format!("one\r\n\x1b[31mtwo {TOKEN}\x1b[0m\r\nthree\r\n").as_bytes());
    run.output.exited(exited(3));

    let mut client = f.client();
    let list: RunHistoryList = client
        .ok("run.history.list", json!({"projectId": f.project}))
        .await;
    assert_eq!(
        (list.entries.len(), list.more, list.enabled, list.logs),
        (1, false, true, true)
    );
    let entry = &list.entries[0];
    assert_eq!(
        (entry.run_id.as_str(), entry.launched_by),
        (info.run_id.as_str(), RunToolLauncher::Person)
    );
    let of_run = json!({"projectId": f.project, "runId": info.run_id});
    let log: RunHistoryLog = client.ok("run.history.log", of_run.clone()).await;
    let bytes = STANDARD.decode(log.data.unwrap()).unwrap();
    assert_eq!(
        String::from_utf8(bytes).unwrap(),
        "one\r\n\x1b[31mtwo ••••••\x1b[0m\r\nthree\r\n"
    );

    for (scope, method) in [
        (ConnectionScope::Project(other.clone()), "run.history.list"),
        (ConnectionScope::Project(other.clone()), "run.history.log"),
        (ConnectionScope::Project(other.clone()), "run.history.clear"),
        (ConnectionScope::Agent, "run.history.log"),
        (ConnectionScope::Host, "run.history.list"),
    ] {
        let e = f.client_in(scope).error(method, of_run.clone()).await;
        assert_eq!(e.code, code::PERMISSION_DENIED, "{method}");
    }
    // 다른 프로젝트의 실행은 제 프로젝트로 물어도 없는 실행이다.
    let e = f
        .client_in(ConnectionScope::Project(other.clone()))
        .error(
            "run.history.log",
            json!({"projectId": other, "runId": info.run_id}),
        )
        .await;
    assert_eq!(e.code, code::NOT_FOUND);

    let tool = |project: &str, run_id: Option<&str>, grep: Option<&str>| {
        f.runs.tool_history(
            &ConnectionScope::Agent,
            &RunToolHistoryParams {
                project_id: project.to_owned(),
                run_id: run_id.map(str::to_owned),
                grep: grep.map(str::to_owned),
                ..RunToolHistoryParams::default()
            },
        )
    };
    let RunToolHistory {
        runs,
        next_cursor,
        log,
    } = tool(&f.project, None, None).unwrap();
    assert_eq!((runs.len(), next_cursor, log), (1, None, None));
    assert_eq!(runs[0].exit.as_ref().unwrap().code, Some(3));
    let one = tool(&f.project, Some(&info.run_id), Some("^t")).unwrap();
    let log = one.log.unwrap();
    assert_eq!((log.text.as_str(), log.lines), ("two ••••••\nthree", 2));
    assert_eq!(
        tool(&other, Some(&info.run_id), None).unwrap_err().code,
        code::NOT_FOUND
    );
    assert_eq!(tool(&other, None, None).unwrap().runs, Vec::new());

    let cleared: Value = client
        .ok("run.history.clear", json!({"projectId": f.project}))
        .await;
    assert_eq!(cleared["removed"], 1);
    assert_eq!(tool(&f.project, None, None).unwrap().runs, Vec::new());
}
