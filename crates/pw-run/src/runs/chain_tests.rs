//! 사슬 중지의 판정(`chain` 머리 주석 「중지」) — 프로세스 · 셸 없이 가짜 종류로 사건 순서를 강제한다. `runs::tests` 와 달리 유닉스
//! 전용 픽스처(가짜 로그인 셸)를 쓰지 않으므로 모든 플랫폼에서 돈다.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use pw_core::bus::{DEFAULT_CAPACITY, EventBus, Filter, Received, Scope, Subscription};
use pw_core::config::AppPaths;
use pw_core::registry::Registry;
use pw_rpc::RpcError;
use pw_runtime::{LoginShell, Runtime};

use super::chain::{ChainExec, ChainStepRun, RunChainEvent, RunChainState, TOPIC_CHAIN};
use super::{
    HostParts, LaunchedBy, NewRun, ProcessLauncher, ProcessSpec, Relaunch, RunExit, RunInfo,
    RunKind, RunLimits, RunMeta, RunOutput, RunState, Runs, cwd_changed, lock, process,
    project_closed, stopped_while_starting,
};
use crate::config::graph::Node;

/// 프로세스를 띄우지 않는 실행기 — 이 시험들은 [`Runs::start_kind`] 로 가짜 종류만 띄운다.
struct NoProcesses;

impl ProcessLauncher for NoProcesses {
    fn launch(
        &self,
        _spec: &ProcessSpec,
        _output: RunOutput,
    ) -> Result<Arc<dyn RunKind>, RpcError> {
        Err(RpcError::internal("no processes in these tests"))
    }
}

struct Fixture {
    _tmp: tempfile::TempDir,
    runs: Runs,
    bus: EventBus,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let paths = AppPaths::under(&tmp.path().join("app"));
    let bus = EventBus::new(DEFAULT_CAPACITY);
    let projects = Registry::new(paths.clone(), None, bus.clone());
    let runtime = Arc::new(Runtime::new(LoginShell::new(None, Duration::from_secs(5))));
    let runs = Runs::with(runtime, Arc::new(NoProcesses), RunLimits::default());
    runs.attach(HostParts {
        paths,
        projects,
        bus: bus.clone(),
    });
    Fixture {
        _tmp: tmp,
        runs,
        bus,
    }
}

/// 이 시험만의 프로젝트 id — `project_closed` 는 이 프로세스의 모든 실행 관리자에 닿는다(`cargo test` 는 시험을 한 프로세스에서
/// 돌린다).
fn project(name: &str) -> String {
    format!("chain-tests-{name}-{}", std::process::id())
}

fn new_run(project: &str, key: &str) -> NewRun {
    NewRun {
        project_id: project.to_owned(),
        config: key.to_owned(),
        name: key.to_owned(),
        launched_by: LaunchedBy::Window { window: None },
        worktree: None,
        cwd: None,
        profile: None,
        relaunch: Relaunch::None,
        size: (80, 24),
        restart_of: None,
        meta: RunMeta::default(),
    }
}

fn chain_events(f: &Fixture, project: &str) -> Subscription {
    f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(project.to_owned()))
            .topics([TOPIC_CHAIN]),
    )
}

fn last_chain_event(events: &mut Subscription) -> RunChainEvent {
    let mut last = None;
    while let Some(Received::Event(e)) = events.try_recv() {
        last = Some(serde_json::from_value::<RunChainEvent>(e.payload.clone()).unwrap());
    }
    last.expect("chain events")
}

fn reason(result: Result<Vec<RunInfo>, RpcError>) -> String {
    let e = result.expect_err("the chain did not start everything");
    e.data.expect("error data")["reason"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// 중지를 받으면 곧바로 끝을 알리는 종류.
struct ExitsOnStop(RunOutput);

impl RunKind for ExitsOnStop {
    fn kind(&self) -> &'static str {
        process::KIND
    }

    fn stop(&self) {
        self.0.exited(RunExit {
            code: None,
            signal: Some("Terminated: 15".into()),
            remote: None,
        });
    }
}

/// 띄우자마자 끝 코드 `code` 로 끝나는 단계(`before` 의 준비 단계).
fn ends_at_once(runs: &Runs, project: &str, key: &'static str, code: i32) -> ChainStepRun {
    let (runs, project) = (runs.clone(), project.to_owned());
    ChainStepRun {
        key: key.into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                runs.start_kind(new_run(&project, key), |output| {
                    output.exited(RunExit {
                        code: Some(code),
                        signal: None,
                        remote: None,
                    });
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    }
}

/// 띄우기 안(재확인 — 앞 단계가 끝난 뒤, 이 단계가 실행 표에 들기 전)에서 `close` 프로젝트의 창이 닫히고, 그 뒤에 띄우는 단계.
fn launched_after_a_close(
    runs: &Runs,
    project: &str,
    key: &'static str,
    close: &str,
    launched: &Arc<AtomicBool>,
) -> ChainStepRun {
    let (runs, project, close, launched) = (
        runs.clone(),
        project.to_owned(),
        close.to_owned(),
        Arc::clone(launched),
    );
    ChainStepRun {
        key: key.into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                project_closed(&close);
                launched.store(true, Ordering::SeqCst);
                runs.start_kind(new_run(&project, key), |output| {
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    }
}

fn not_launched(key: &'static str, launched: &Arc<AtomicBool>) -> ChainStepRun {
    let launched = Arc::clone(launched);
    ChainStepRun {
        key: key.into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            launched.store(true, Ordering::SeqCst);
            Box::pin(async { Err(RpcError::internal("this step must not start")) })
        }),
    }
}

fn sequence(n: usize) -> Node {
    Node::Sequence((0..n).map(Node::Step).collect())
}

/// 사슬의 끝. 시한은 판정이 아니라 되돌린 코드에서 시험이 멈추지 않게 하는 안전판이다(nextest 에는 시한이 없다).
async fn ended<T>(chain: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), chain)
        .await
        .expect("the chain did not end within 10 s")
}

/// R3: 앞 단계(`prep`)가 끝 코드 0 으로 끝난 뒤 · 마지막 단계(`server`)가 실행 표에 들기 전(띄우기 안의 재확인)에 창이 닫히면 —
/// 그때 멈출 실행이 표에 하나도 없어도 — 사슬은 「멈춤」(`chainStopped`)으로 끝나고 띄우던 `server` 는 곧바로 끝난다(호출 취소와
/// 같다 — 띄운 그 자리에서 사슬에 들며 멈춘다). `server` 를 마지막 단계로 두어 고치기 전 코드에서도 기다리지 않고 「다 띄움」 으로
/// 끝난다(가운데 단계면 그 끝을 끝없이 기다린다).
#[tokio::test]
async fn closing_the_window_between_steps_stops_the_chain() {
    let f = fixture();
    let project = project("between");
    let mut events = chain_events(&f, &project);
    let server = Arc::default();
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![
            ends_at_once(&f.runs, &project, "prep", 0),
            launched_after_a_close(&f.runs, &project, "server", &project, &server),
        ],
        None,
    );
    let result = ended(exec.run(sequence(2))).await;
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Stopped, "{end:?}");
    assert_eq!(reason(result), "chainStopped");
    assert!(
        server.load(Ordering::SeqCst),
        "the test did not reach the close"
    );
    let left: Vec<_> = f
        .runs
        .list(&project)
        .into_iter()
        .filter(|r| r.state != RunState::Exited)
        .collect();
    assert!(left.is_empty(), "runs left after the close: {left:?}");
}

/// R3: 사슬이 첫 단계를 띄우기 전에 창이 닫히면 아무 단계도 띄우지 않고 「멈춤」 으로 끝난다.
#[tokio::test]
async fn closing_the_window_before_the_first_step_starts_nothing() {
    let f = fixture();
    let project = project("before-first");
    let mut events = chain_events(&f, &project);
    let launched = Arc::default();
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![
            not_launched("prep", &launched),
            not_launched("server", &launched),
        ],
        None,
    );
    project_closed(&project);
    let result = ended(exec.run(sequence(2))).await;
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Stopped, "{end:?}");
    assert_eq!(reason(result), "chainStopped");
    assert!(
        !launched.load(Ordering::SeqCst),
        "a step started after the close"
    );
}

/// 다른 프로젝트의 창이 닫혀도 이 프로젝트의 사슬은 그대로 끝까지 띄운다.
#[tokio::test]
async fn closing_another_projects_window_leaves_the_chain_alone() {
    let f = fixture();
    let project = project("mine");
    let other = self::project("other");
    let mut events = chain_events(&f, &project);
    let server = Arc::default();
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![
            ends_at_once(&f.runs, &project, "prep", 0),
            launched_after_a_close(&f.runs, &project, "server", &other, &server),
        ],
        None,
    );
    let launched = ended(exec.run(sequence(2)))
        .await
        .expect("the chain started");
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Done, "{end:?}");
    let server = f.runs.find(&project, &launched[1].run_id).unwrap();
    assert_eq!(server.state(), RunState::Running);
    f.runs.stop_project(&project);
}

/// 스스로 실패한 단계(끝 코드 1 — 누구도 멈추지 않았다)는 사슬이 그 끝을 보기 전에 창이 닫혀도 「실패」(`stepFailed`)다 — 창
/// 닫기가 진짜 실패를 「멈춤」 으로 가리지 않는다. 런타임이 스레드 하나라 사슬 태스크는 시험이 기다릴 때만 돈다: 끝남과 창 닫기가
/// 사슬이 끝을 보기 전에 함께 일어난다.
#[tokio::test(flavor = "current_thread")]
async fn a_step_that_failed_on_its_own_stays_failed_when_the_window_closes() {
    let f = fixture();
    let project = project("failed");
    let mut events = chain_events(&f, &project);
    let output: Arc<Mutex<Option<RunOutput>>> = Arc::default();
    let server = Arc::default();
    let (runs, project_id, slot) = (f.runs.clone(), project.clone(), Arc::clone(&output));
    let prep = ChainStepRun {
        key: "prep".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                runs.start_kind(new_run(&project_id, "prep"), |output| {
                    *lock(&slot) = Some(output.clone());
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    };
    let (exec, first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![prep, not_launched("server", &server)],
        None,
    );
    let chain = tokio::spawn(exec.run(sequence(2)));
    first.await.unwrap().expect("prep started");
    let output = lock(&output).take().expect("prep's output");
    output.exited(RunExit {
        code: Some(1),
        signal: None,
        remote: None,
    });
    project_closed(&project);
    let result = ended(chain).await.unwrap();
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Failed, "{end:?}");
    assert_eq!(end.step.as_deref(), Some("prep"));
    assert_eq!(reason(result), "stepFailed");
    assert!(!server.load(Ordering::SeqCst), "server started");
}

/// 리뷰 F1: 창이 단계가 **뜨는 도중**(실행 표에 든 뒤 · 종류가 서기 전 — 프로세스라면 감싼 셸이 문 앞에서 기다리는 동안)에 닫히면
/// 그 띄우기는 `stoppedWhileStarting` 오류로 돌아온다. 중지로만 생기는 오류이므로 사슬은 「멈춤」(`chainStopped`)으로 끝난다.
#[tokio::test]
async fn closing_the_window_while_a_step_is_starting_stops_the_chain() {
    let f = fixture();
    let project = project("while-starting");
    let mut events = chain_events(&f, &project);
    let (runs, project_id) = (f.runs.clone(), project.clone());
    let server = ChainStepRun {
        key: "server".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                runs.start_kind(new_run(&project_id, "server"), |output| {
                    // 종류가 서기 전 — 표에는 이미 들었다(`stop_project` 가 이 실행을 멈춘다).
                    project_closed(&project_id);
                    if output.stop_requested() {
                        return Err(stopped_while_starting());
                    }
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    };
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![ends_at_once(&f.runs, &project, "prep", 0), server],
        None,
    );
    let result = ended(exec.run(sequence(2))).await;
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Stopped, "{end:?}");
    assert_eq!(reason(result), "chainStopped");
}

/// 리뷰 K: 뜨는 도중의 단계를 **그 실행의 id 로** `run.stop` 하면(창 닫기가 아니다 — 사슬은 아직 아무도 멈추지 않았다) 그 띄우기는
/// `stoppedWhileStarting` 으로 돌아오고, 사슬은 스스로를 멈춘다: 병렬로 이미 도는 갈래(`worker`)도 멈추고 끝은 「멈춤」 이다.
#[tokio::test]
async fn stopping_a_starting_step_by_id_stops_the_whole_chain() {
    let f = fixture();
    let project = project("stop-by-id");
    let mut events = chain_events(&f, &project);
    let (runs, project_id) = (f.runs.clone(), project.clone());
    let worker = ChainStepRun {
        key: "worker".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                runs.start_kind(new_run(&project_id, "worker"), |output| {
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    };
    let (runs, project_id) = (f.runs.clone(), project.clone());
    let server = ChainStepRun {
        key: "server".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                runs.start_kind(new_run(&project_id, "server"), |output| {
                    // 종류가 서기 전 — 표에 든 이 실행을 id 로 멈춘다(`run.list` 로 본 쪽의 `run.stop`).
                    runs.stop(&project_id, &output.run.id)?;
                    if output.stop_requested() {
                        return Err(stopped_while_starting());
                    }
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })
            })
        }),
    };
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "both",
        LaunchedBy::Window { window: None },
        vec![worker, server],
        None,
    );
    let result = ended(exec.run(Node::Parallel(vec![Node::Step(0), Node::Step(1)]))).await;
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Stopped, "{end:?}");
    assert_eq!(reason(result), "chainStopped");
    let left: Vec<_> = f
        .runs
        .list(&project)
        .into_iter()
        .filter(|r| r.state != RunState::Exited)
        .collect();
    assert!(left.is_empty(), "the worker branch kept running: {left:?}");
}

/// 창이 닫힌 그때 단계가 스스로 띄우지 못했으면(중지와 상관없는 띄우기 오류 — 여기서는 작업 폴더가 바뀜) 사슬은 「실패」 다 —
/// 띄우기 오류 가운데 「멈춤」 으로 읽는 것은 `stoppedWhileStarting` 뿐이다.
#[tokio::test]
async fn a_launch_failure_stays_failed_when_the_window_closes() {
    let f = fixture();
    let project = project("launch-failed");
    let mut events = chain_events(&f, &project);
    let project_id = project.clone();
    let server = ChainStepRun {
        key: "server".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                project_closed(&project_id);
                Err(cwd_changed(
                    "the run's working directory changed".to_owned(),
                ))
            })
        }),
    };
    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project,
        "server",
        LaunchedBy::Window { window: None },
        vec![ends_at_once(&f.runs, &project, "prep", 0), server],
        None,
    );
    let result = ended(exec.run(sequence(2))).await;
    let end = last_chain_event(&mut events);
    assert_eq!(end.state, RunChainState::Failed, "{end:?}");
    assert_eq!(reason(result), "cwd_changed");
}

// ---- 사람이 멈춘 단계(v1-chain-stop-flake — `runs::tests::chain_stop` 에서 옮겼다: 모든 플랫폼에서 돌게) ----

/// 중지를 받으면 곧바로 끝을 알리고, 사슬이 끝날 때까지(시한 5초) 돌아가지 않는 종류. 실제 프로세스라면 끝을 보는 쪽(다른
/// 스레드)이 `stop` 을 부른 스레드보다 먼저 달리는 경우 — macOS CI 에서 한 번 본 순서 — 를 늘 그렇게 만든다.
struct ExitsBeforeStopReturns {
    output: RunOutput,
    chain_ended: Mutex<Option<mpsc::Receiver<()>>>,
}

impl RunKind for ExitsBeforeStopReturns {
    fn kind(&self) -> &'static str {
        process::KIND
    }

    fn stop(&self) {
        self.output.exited(RunExit {
            code: None,
            signal: Some("Terminated: 15".into()),
            remote: None,
        });
        if let Some(ended) = lock(&self.chain_ended).take() {
            // 시한이 지나면 그냥 돌아간다 — 멈추지 않고 판정으로 넘어간다.
            let _ = ended.recv_timeout(Duration::from_secs(5));
        }
    }
}

/// 창의 `run.stop` 이 띄우는 중인 사슬(`slow` 를 기다린 뒤 `server`)의 `slow` 를 멈춘다. `slow` 의 끝(신호)을 사슬이 중지보다
/// 먼저 보더라도 사슬은 「멈춤」 으로 끝나고 `server` 를 띄우지 않는다 — 「실패(신호)」 면 사람이 멈춘 것이 실패로 보인다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stopped_step_ends_the_chain_stopped_even_when_its_exit_is_seen_first() {
    let f = fixture();
    let project_id = project("exit-seen-first");
    let mut events = f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(project_id.clone()))
            .topics([TOPIC_CHAIN]),
    );
    let (ended_tx, ended_rx) = mpsc::channel();
    let ended_rx = Mutex::new(Some(ended_rx));
    let server_launched = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let (runs, project) = (f.runs.clone(), project_id.clone());
    let slow = ChainStepRun {
        key: "slow".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            let chain_ended = Mutex::new(lock(&ended_rx).take());
            Box::pin(async move {
                runs.start_kind(new_run(&project, "slow"), |output| {
                    Ok(Arc::new(ExitsBeforeStopReturns {
                        output,
                        chain_ended,
                    }) as Arc<dyn RunKind>)
                })
            })
        }),
    };
    let launched = Arc::clone(&server_launched);
    let server = ChainStepRun {
        key: "server".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            launched.store(true, Ordering::SeqCst);
            Box::pin(async { Err(RpcError::internal("server must not start")) })
        }),
    };

    let (exec, first) = ChainExec::new(
        &f.runs,
        &project_id,
        "server",
        LaunchedBy::Window { window: None },
        vec![slow, server],
        None,
    );
    let chain = tokio::spawn(async move {
        let result = exec
            .run(Node::Sequence(vec![Node::Step(0), Node::Step(1)]))
            .await;
        let _ = ended_tx.send(());
        result
    });
    let slow = first.await.unwrap().unwrap();

    // 창의 `run.stop`.
    f.runs.stop(&project_id, &slow.run_id).unwrap();

    let result = tokio::time::timeout(Duration::from_secs(10), chain)
        .await
        .expect("the chain ended")
        .unwrap();
    let mut last = None;
    while let Some(Received::Event(e)) = events.try_recv() {
        last = Some(serde_json::from_value::<RunChainEvent>(e.payload.clone()).unwrap());
    }
    let last = last.expect("chain events");
    assert_eq!(last.state, RunChainState::Stopped, "{last:?}");
    let reason = result.unwrap_err().data.unwrap()["reason"].clone();
    assert_eq!(reason, "chainStopped");
    assert!(!server_launched.load(Ordering::SeqCst), "server started");
}

/// 띄운 실행이 사슬에 붙기 전에 온 중지(창은 `run.started` 로 그 실행을 본다 — 사슬은 띄우기가 돌아온 뒤에 붙인다)도 사슬을
/// 멈춘다: 그 실행이 이미 끝났어도 사슬은 「멈춤」 으로 끝나고 남은 단계를 띄우지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_stopped_before_it_joins_the_chain_ends_the_chain_stopped() {
    let f = fixture();
    let project_id = project("before-joining");
    let mut events = f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(project_id.clone()))
            .topics([TOPIC_CHAIN]),
    );
    let server_launched = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let (runs, project) = (f.runs.clone(), project_id.clone());
    let slow = ChainStepRun {
        key: "slow".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            Box::pin(async move {
                let info = runs.start_kind(new_run(&project, "slow"), |output| {
                    Ok(Arc::new(ExitsOnStop(output)) as Arc<dyn RunKind>)
                })?;
                // 창의 `run.stop` — 사슬이 이 실행을 붙이기 전.
                runs.stop(&project, &info.run_id)?;
                Ok(info)
            })
        }),
    };
    let launched = Arc::clone(&server_launched);
    let server = ChainStepRun {
        key: "server".into(),
        server: None,
        launch: Box::new(move |_recheck, _ctl| {
            launched.store(true, Ordering::SeqCst);
            Box::pin(async { Err(RpcError::internal("server must not start")) })
        }),
    };

    let (exec, _first) = ChainExec::new(
        &f.runs,
        &project_id,
        "server",
        LaunchedBy::Window { window: None },
        vec![slow, server],
        None,
    );
    let result = tokio::time::timeout(
        Duration::from_secs(10),
        exec.run(Node::Sequence(vec![Node::Step(0), Node::Step(1)])),
    )
    .await
    .expect("the chain ended");
    let mut last = None;
    while let Some(Received::Event(e)) = events.try_recv() {
        last = Some(serde_json::from_value::<RunChainEvent>(e.payload.clone()).unwrap());
    }
    let last = last.expect("chain events");
    assert_eq!(last.state, RunChainState::Stopped, "{last:?}");
    let reason = result.unwrap_err().data.unwrap()["reason"].clone();
    assert_eq!(reason, "chainStopped");
    assert!(!server_launched.load(Ordering::SeqCst), "server started");
}
