//! 새 탭 화면과 다른 머신의 링크를 함께 지나는 시험. 진짜 화면(Vitest — `apps/desktop/src/welcome/remote-links.host.test.tsx`)을 띄워 앱과 같은
//! Host 두 개에 잇는다: 이 컴퓨터의 Host(진짜 `RemoteHosts` 가 링크를 붙잡고 놓는다)와 다른 머신 `mini` 의 Host. 가짜는 ssh 로 붙는 것
//! ([`Mini`])뿐이다. 화면만의 시험은 Host 를 흉내 내므로, 화면이 놓은 링크를 Host 가 닫아 요청이 거부로 끝나는 것을 보지 못한다.
//!
//! 화면은 연결마다 소켓 하나를 연다. 첫 줄이 고른 것(`{"hostId": …}` 또는 시험의 명령 `{"control": …}`)이고 그 뒤는 줄마다 메시지 하나다.
#![cfg(unix)] // Windows 에서 node 를 띄우는 길은 확인하지 못했다.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pw_core::{Connection, FrameSink, FrameSource, Host, HostError, HostRouter, Target};
use pw_mcp::SessionRequest;
use pw_remote::{Backend, ConnectError, HostEntry, Link, Progress, RemoteHostSource, RemoteHosts};
use pw_rpc::{Caller, Role};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::TcpListener;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio_util::sync::CancellationToken;

use super::ToolHost;

/// 다른 머신의 id.
const MINI: &str = "SHA256:mini";
/// 화면 쪽 시험의 수. 줄면 이 시험이 실패한다.
const SCREEN_TESTS: u64 = 4;

/// ssh 로 붙는 것의 가짜: 늘 `mini` 의 Host 에 곧바로 붙는다.
struct Mini {
    host: Arc<dyn Host>,
    /// 맺은 링크들. 모두 끄면 상대가 끊은 것이다 — 버려진 붙기의 것이 마지막일 수 있어 하나만 적지 않는다.
    links: Mutex<Vec<CancellationToken>>,
    /// 참이면 새로 붙지 못한다.
    unreachable: AtomicBool,
}

impl Backend for Mini {
    fn hosts(&self, _settings: Option<&Value>) -> (Vec<HostEntry>, Vec<String>) {
        let entry = HostEntry {
            name: "mini".into(),
            host: "192.0.2.10".into(),
            user: None,
            port: None,
            source: RemoteHostSource::Settings,
            ssh_args: Vec::new(),
            direct: None,
            ssh: true,
            access: Default::default(),
        };
        (vec![entry], Vec::new())
    }

    fn connect<'a>(
        &'a self,
        _entry: &'a HostEntry,
        _expect: Option<&'a str>,
        _progress: &'a (dyn Fn(Progress) + Send + Sync),
    ) -> pw_core::BoxFuture<'a, Result<Link, ConnectError>> {
        Box::pin(async move {
            if self.unreachable.load(Ordering::SeqCst) {
                std::future::pending::<()>().await;
            }
            let open = CancellationToken::new();
            self.links.lock().unwrap().push(open.clone());
            let (closed, close) = (open.clone(), open.clone());
            Ok(Link {
                host: Arc::new(Linked {
                    host: Arc::clone(&self.host),
                    open,
                }),
                machine: MINI.into(),
                closed: Box::pin(async move {
                    closed.cancelled().await;
                    "the link closed".into()
                }),
                resuming: None,
                close: Box::new(move || close.cancel()),
            })
        })
    }

    fn check<'a>(&'a self, _entry: &'a HostEntry) -> pw_core::BoxFuture<'a, Option<bool>> {
        Box::pin(async { None })
    }
}

/// 링크 너머의 Host. 링크가 닫히면 그 위의 연결이 모두 끝난다.
struct Linked {
    host: Arc<dyn Host>,
    open: CancellationToken,
}

impl Host for Linked {
    fn id(&self) -> &str {
        MINI
    }

    fn connect(&self, caller: Caller) -> pw_core::BoxFuture<'_, Result<Connection, HostError>> {
        Box::pin(async move {
            let Connection { sink, source } = self.host.connect(caller).await?;
            let sink: Arc<Mutex<Option<Box<dyn FrameSink>>>> = Arc::new(Mutex::new(Some(sink)));
            Ok(Connection {
                sink: Box::new(LinkedSink(Arc::clone(&sink))),
                source: Box::new(LinkedSource {
                    source: Some(source),
                    sink,
                    open: self.open.clone(),
                }),
            })
        })
    }

    fn is_remote(&self) -> bool {
        true
    }
}

struct LinkedSink(Arc<Mutex<Option<Box<dyn FrameSink>>>>);

impl FrameSink for LinkedSink {
    fn send(&self, frame: Value) {
        if let Some(sink) = self.0.lock().unwrap().as_ref() {
            sink.send(frame);
        }
    }
}

struct LinkedSource {
    source: Option<Box<dyn FrameSource>>,
    sink: Arc<Mutex<Option<Box<dyn FrameSink>>>>,
    open: CancellationToken,
}

impl FrameSource for LinkedSource {
    fn recv(&mut self) -> pw_core::BoxFuture<'_, Option<Value>> {
        Box::pin(async move {
            let source = self.source.as_mut()?;
            tokio::select! {
                frame = source.recv() => frame,
                () = self.open.cancelled() => {
                    // 그 머신의 Host 도 연결을 잃는다.
                    self.source = None;
                    self.sink.lock().unwrap().take();
                    None
                }
            }
        })
    }
}

struct Machines {
    here: ToolHost,
    mini: ToolHost,
    mini_project: String,
    router: Arc<HostRouter>,
    remote: RemoteHosts,
    backend: Arc<Mini>,
    /// 다른 창이 붙잡은 링크.
    other_window: Mutex<Option<pw_remote::Use>>,
}

type Reader = Lines<BufReader<OwnedReadHalf>>;

async fn write(out: &mut OwnedWriteHalf, frame: &Value) -> std::io::Result<()> {
    out.write_all(format!("{frame}\n").as_bytes()).await
}

impl Machines {
    fn new() -> Self {
        let (here, mini) = (ToolHost::app(), ToolHost::app());
        mini.global_settings("[mcp.tools]\nrun_config_upsert = true\n");
        let mini_project = mini.project("far-app");
        let router = Arc::new(HostRouter::new());
        router.add_host(here.host.clone()).unwrap();
        let backend = Arc::new(Mini {
            host: mini.host.clone(),
            links: Mutex::default(),
            unreachable: AtomicBool::new(false),
        });
        let remote = here.remote.clone();
        remote.attach_backend(backend.clone());
        remote.attach_router(Arc::clone(&router));
        Self {
            here,
            mini,
            mini_project,
            router,
            remote,
            backend,
            other_window: Mutex::default(),
        }
    }

    async fn serve(self: Arc<Self>, socket: tokio::net::TcpStream) {
        let (read, mut out) = socket.into_split();
        let mut lines = BufReader::new(read).lines();
        let Ok(Some(first)) = lines.next_line().await else {
            return;
        };
        let first: Value = serde_json::from_str(&first).unwrap();
        if let Some(command) = first["control"].as_str() {
            let answer = self.control(command).await;
            let _ = write(&mut out, &answer).await;
            return;
        }
        let host = first["hostId"].as_str().unwrap();
        self.window(host, lines, out).await;
    }

    /// 새 탭 창의 연결 하나(`ipc.rs` 의 `rpc_connect` 와 같은 길 — 다른 머신의 것은 정한 메서드만 지난다).
    async fn window(&self, host: &str, mut lines: Reader, mut out: OwnedWriteHalf) {
        let caller = Caller::new(Role::Owner).in_window("welcome-1");
        let conn = match self
            .router
            .connect(&Target::HostId(host.into()), caller)
            .await
        {
            Ok(conn) => conn,
            Err(e) => {
                let _ = write(&mut out, &json!({ "refused": e.to_string() })).await;
                return;
            }
        };
        let _ = write(&mut out, &json!({ "open": true })).await;
        let Connection { sink, mut source } = conn;
        loop {
            tokio::select! {
                line = lines.next_line() => {
                    let Ok(Some(line)) = line else { return };
                    let frame: Value = serde_json::from_str(&line).unwrap();
                    let method = frame["method"].as_str().unwrap();
                    assert!(host == crate::LOCAL_HOST_ID || crate::ipc::overview_admits(method), "{method}");
                    sink.send(frame);
                }
                frame = source.recv() => {
                    let Some(frame) = frame else { return };
                    if write(&mut out, &frame).await.is_err() {
                        return;
                    }
                }
            }
        }
    }

    async fn control(&self, command: &str) -> Value {
        match command {
            // `mini` 의 에이전트가 청하고, 끝난 글을 돌려준다.
            "ask" => {
                let session = self.mini.session(SessionRequest::default()).await;
                let config = json!({ "name": "dev", "type": "shell", "command": "echo hi" });
                let args = json!({ "projectId": self.mini_project, "id": "dev", "config": config });
                let result = session.call("run_config_upsert", args).await;
                session.close().await;
                json!({ "error": result.is_error == Some(true), "text": super::text(&result) })
            }
            "otherWindowHolds" => {
                let held = self.remote.hold_from("mini", Some("project-x")).unwrap();
                *self.other_window.lock().unwrap() = Some(held);
                Value::Null
            }
            "otherWindowLeaves" => {
                self.other_window.lock().unwrap().take();
                Value::Null
            }
            "peerDrops" => {
                self.backend.unreachable.store(true, Ordering::SeqCst);
                for link in self.backend.links.lock().unwrap().drain(..) {
                    link.cancel();
                }
                Value::Null
            }
            "reachable" => {
                self.backend.unreachable.store(false, Ordering::SeqCst);
                Value::Null
            }
            other => panic!("no such command: {other}"),
        }
    }
}

/// 새 탭에서 다른 머신에 연결하고 현황으로 옮겨도 그 머신의 요청에 답할 수 있고, 링크가 어떻게 닫히든(이 탭의 [연결 해제], 붙잡던 다른 창이 떠남,
/// 상대가 끊음) 그 요청은 답할 수 없는 줄로 바뀐다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_new_tab_and_the_links_it_holds_agree() {
    let machines = Arc::new(Machines::new());
    assert!(machines.here.host.registry().is_some());
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let serving = tokio::spawn({
        let machines = Arc::clone(&machines);
        async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(Arc::clone(&machines).serve(socket));
            }
        }
    });
    let desktop = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let vitest = desktop.join("node_modules/vitest/vitest.mjs");
    assert!(
        vitest.exists(),
        "vitest is not installed; run `pnpm install`"
    );
    let screen = tokio::process::Command::new("node")
        .arg(&vitest)
        .args([
            "run",
            "--reporter=json",
            "src/welcome/remote-links.host.test.tsx",
        ])
        .env("PW_TEST_HOST_PORT", port.to_string())
        .current_dir(desktop)
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(200), screen)
        .await
        .expect("the screen tests did not end")
        .expect("node did not start");
    serving.abort();
    let said = String::from_utf8_lossy(&out.stdout);
    let report: Value = said
        .find('{')
        .and_then(|at| serde_json::from_str(&said[at..]).ok())
        .unwrap_or_default();
    assert!(
        out.status.success() && report["numPassedTests"] == SCREEN_TESTS,
        "{said}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
}
