//! `run.overview`: 모든 프로젝트의 도는 실행을 이름과 상태만, 프로젝트를 고르지 않은 창에만.

use pw_rpc::protocol::{STREAM_CHUNK, STREAM_CREDIT, STREAM_END, StreamChunk, StreamEnd};
use pw_rpc::{Caller, Outbound, code};
use serde_json::{Value, json};

use super::*;

struct Watch {
    session: pw_rpc::Session,
    rx: tokio::sync::mpsc::UnboundedReceiver<Outbound>,
}

impl Watch {
    fn open(f: &Fixture, scope: ConnectionScope, window: Option<&str>) -> Self {
        let mut router = Router::new();
        methods::register(&mut router, f.runs.clone());
        let caller = Caller {
            role: Role::Owner,
            scope,
            window: window.map(str::to_owned),
        };
        let (session, rx) = Session::new(Arc::new(router), EventHub::new(), caller);
        session.handle_value(
            json!({"jsonrpc": "2.0", "id": 1, "method": "run.overview", "params": null}),
        );
        Self { session, rx }
    }

    /// 다음 항목, 끝났으면 그 오류.
    async fn next(&mut self) -> Result<Value, Value> {
        loop {
            let message = tokio::time::timeout(Duration::from_secs(10), self.rx.recv())
                .await
                .expect("timed out")
                .expect("session closed");
            match message {
                Outbound::Response(r) => match r.outcome {
                    Err(e) => return Err(serde_json::to_value(e).unwrap()),
                    Ok(opened) => self.session.handle_value(json!({
                        "jsonrpc": "2.0", "method": STREAM_CREDIT,
                        "params": {"streamId": opened["streamId"], "credit": 64}
                    })),
                },
                Outbound::Notification(n) if n.method == STREAM_CHUNK => {
                    return Ok(n.params_as::<StreamChunk>().unwrap().data);
                }
                Outbound::Notification(n) if n.method == STREAM_END => {
                    let end: StreamEnd = n.params_as().unwrap();
                    return Err(serde_json::to_value(end.outcome).unwrap()["error"].clone());
                }
                Outbound::Notification(n) => panic!("unexpected notification {}", n.method),
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_shows_the_names_and_states_of_every_projects_runs() {
    let f = Fixture::fake(RunLimits::default());
    f.shell_config("one", "echo the-command-line");
    let mut watch = Watch::open(&f, ConnectionScope::Host, Some("new-tab"));
    assert_eq!(watch.next().await, Ok(json!({"runs": [], "last": []})));

    let first = f.start("one");
    let now = watch.next().await.unwrap();
    assert_eq!(
        now["runs"],
        json!([{
            "runId": first.run_id, "projectId": f.project, "name": "one", "kind": "process",
            "state": "running", "ready": null, "phase": null, "byAgent": false, "startedAt": first.started_at,
        }]),
        "이름과 상태만 싣는다"
    );
    let (other, root) = f.project("other", true);
    f.config(
        &root,
        "two",
        "name = \"two\"\ntype = \"shell\"\ncommand = \"x\"",
    );
    let grant = exec_grant(
        &ConnectionScope::Project(other.clone()),
        &other,
        &Launch::Process,
    )
    .unwrap();
    f.runs
        .start(
            &grant,
            None,
            None,
            &RunStartParams {
                project_id: other.clone(),
                config_id: "two".into(),
                ..RunStartParams::default()
            },
        )
        .unwrap();
    let now = watch.next().await.unwrap();
    let projects: Vec<_> = now["runs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["projectId"].as_str().unwrap())
        .collect();
    assert_eq!(projects, [f.project.as_str(), other.as_str()]);

    let (_, fake) = f.fake_launcher().last();
    fake.output.exited(RunExit {
        code: Some(0),
        signal: None,
        remote: None,
    });
    let now = watch.next().await.unwrap();
    assert_eq!(now["runs"].as_array().unwrap().len(), 1, "{now}");
    assert_eq!(
        now["last"].as_array().unwrap().len(),
        2,
        "끝난 것도 마지막 실행이다"
    );
}

/// 프로젝트 탭 · 에이전트 · 창이 없는 연결은 다른 프로젝트의 실행이 있다는 것을 알지 못한다. `run.list` 의 규칙은 그대로다. 보는
/// 창이 없으면 듣는 것도 없다.
#[tokio::test(flavor = "multi_thread")]
async fn only_a_window_without_a_project_opens_the_overview() {
    let f = Fixture::fake(RunLimits::default());
    f.shell_config("one", "true");
    f.start("one");
    let idle = f.bus.subscriber_count();
    for (scope, window) in [
        (ConnectionScope::Project(f.project.clone()), Some("w")),
        (ConnectionScope::Agent, None),
        (ConnectionScope::Host, None),
    ] {
        let refused = Watch::open(&f, scope.clone(), window).next().await;
        let refused = refused.expect_err("opened");
        assert_eq!(refused["code"], json!(code::PERMISSION_DENIED), "{scope:?}");
    }
    let mut host = f.client_in(ConnectionScope::Host);
    let list = host.call("run.list", json!({"projectId": f.project})).await;
    assert!(list.outcome.is_err(), "한 프로젝트의 목록은 그 탭만 읽는다");
    assert_eq!(f.bus.subscriber_count(), idle);
    let mut watch = Watch::open(&f, ConnectionScope::Host, Some("new-tab"));
    watch.next().await.unwrap();
    assert_eq!(f.bus.subscriber_count(), idle + 1);
    drop(watch);
    let deadline = Instant::now() + Duration::from_secs(10);
    while f.bus.subscriber_count() > idle {
        assert!(Instant::now() < deadline, "닫은 뒤에도 듣는다");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}
