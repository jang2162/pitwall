//! 사슬 중지의 판정(`chain` 머리 주석 「중지」). 띄우는 중인 사슬의 단계를 사람이 멈추면 사슬은 「멈춤」 으로 끝난다 — 단계의 끝이
//! 신호여도 「실패」 가 아니다.

use std::sync::mpsc;

use super::*;
use crate::config::graph::Node;
use crate::runs::chain::{ChainExec, ChainStepRun, RunChainEvent, RunChainState, TOPIC_CHAIN};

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
        });
        if let Some(ended) = lock(&self.chain_ended).take() {
            // 시한이 지나면 그냥 돌아간다 — 멈추지 않고 판정으로 넘어간다.
            let _ = ended.recv_timeout(Duration::from_secs(5));
        }
    }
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
    }
}

/// 창의 `run.stop` 이 띄우는 중인 사슬(`slow` 를 기다린 뒤 `server`)의 `slow` 를 멈춘다. `slow` 의 끝(신호)을 사슬이 중지보다
/// 먼저 보더라도 사슬은 「멈춤」 으로 끝나고 `server` 를 띄우지 않는다 — 「실패(신호)」 면 사람이 멈춘 것이 실패로 보인다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stopped_step_ends_the_chain_stopped_even_when_its_exit_is_seen_first() {
    let f = Fixture::fake(RunLimits::default());
    let mut events = f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(f.project.clone()))
            .topics([TOPIC_CHAIN]),
    );
    let (ended_tx, ended_rx) = mpsc::channel();
    let ended_rx = Mutex::new(Some(ended_rx));
    let server_launched = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let (runs, project) = (f.runs.clone(), f.project.clone());
    let slow = ChainStepRun {
        key: "slow".into(),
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
        launch: Box::new(move |_recheck, _ctl| {
            launched.store(true, Ordering::SeqCst);
            Box::pin(async { Err(RpcError::internal("server must not start")) })
        }),
    };

    let (exec, first) = ChainExec::new(
        &f.runs,
        &f.project,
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
    f.runs.stop(&f.project, &slow.run_id).unwrap();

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
        });
    }
}

/// 띄운 실행이 사슬에 붙기 전에 온 중지(창은 `run.started` 로 그 실행을 본다 — 사슬은 띄우기가 돌아온 뒤에 붙인다)도 사슬을
/// 멈춘다: 그 실행이 이미 끝났어도 사슬은 「멈춤」 으로 끝나고 남은 단계를 띄우지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_stopped_before_it_joins_the_chain_ends_the_chain_stopped() {
    let f = Fixture::fake(RunLimits::default());
    let mut events = f.bus.subscribe(
        Filter::all()
            .scope(Scope::Project(f.project.clone()))
            .topics([TOPIC_CHAIN]),
    );
    let server_launched = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let (runs, project) = (f.runs.clone(), f.project.clone());
    let slow = ChainStepRun {
        key: "slow".into(),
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
        launch: Box::new(move |_recheck, _ctl| {
            launched.store(true, Ordering::SeqCst);
            Box::pin(async { Err(RpcError::internal("server must not start")) })
        }),
    };

    let (exec, _first) = ChainExec::new(
        &f.runs,
        &f.project,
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
