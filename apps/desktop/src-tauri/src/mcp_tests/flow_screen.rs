//! 프로젝트 창의 화면(Vitest — `apps/desktop/src/flow/flow.host.test.tsx`)을 앱과 같은 Host, 진짜 DB, 진짜 프로세스에 이어 흐름 하나를 만들고
//! 돌린다(25-flow-plan.md 「화면」). 화면만의 시험은 Host 를, Host 의 시험은 화면을 흉내 내므로 둘 사이의 어긋남을 보지 못한다.
//!
//! SQLite 는 늘 돈다. 다른 DB 는 `PW_TEST_FLOW_DB` 에 연결 파일의 글을 주고 `--ignored` 로 돌린다.
#![cfg(unix)] // Windows 에서 node 를 띄우는 길은 확인하지 못했다.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pw_core::{Connection, HostRouter, Target};
use pw_rpc::{Caller, Role};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use super::ToolHost;
use super::run_exec::trusted;

const NASTY: &str = "'; drop table invoices; --\n\"큰따옴표\" 한글 $(touch pwned)";

struct Screen {
    host: ToolHost,
    router: HostRouter,
    id: String,
    root: PathBuf,
}

impl Screen {
    async fn new(connection: &str) -> Self {
        let host = ToolHost::app();
        let (id, root) = trusted(&host, "alpha");
        let router = HostRouter::new();
        router.add_host(host.host.clone()).unwrap();
        router
            .bind_project(id.clone(), crate::LOCAL_HOST_ID)
            .unwrap();
        let s = Self {
            host,
            router,
            id,
            root,
        };
        let db = s.root.join(".pitwall/db");
        std::fs::create_dir_all(&db).unwrap();
        std::fs::write(db.join("db.toml"), connection).unwrap();
        // 빈 파일은 빈 SQLite DB 다.
        std::fs::write(s.root.join("app.db"), "").unwrap();
        for sql in [
            "drop table if exists invoices",
            "create table invoices (id integer primary key, month varchar(20), status varchar(20), path varchar(200))",
            "insert into invoices (id, month, status) values (17, '2026-11', 'failed'), (18, '2026-11', 'failed'), (19, '2026-11', 'ready')",
        ] {
            s.console(sql).await;
        }
        let out = json!({ "files": [{ "id": 17, "path": NASTY }, { "id": 18, "path": "b.pdf" }] });
        std::fs::write(s.root.join("out.json"), out.to_string()).unwrap();
        s
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, Value> {
        self.host.window_call(&self.id, method, params).await
    }

    /// 흐름 하나로 준비하고 읽는다. 끝나면 그 파일을 지운다.
    async fn flow(&self, access: &str, sql: &str) -> Value {
        let file = self.root.join(".pitwall/flow/zz-test.toml");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let text = format!(
            "schema = 1\nname = \"t\"\n[[steps]]\nid = \"s\"\ntype = \"query\"\nconnection = \"db\"\naccess = \"{access}\"\nsql = {}\n[outputs]\nrows = \"${{steps.s.rows}}\"\n",
            json!(sql)
        );
        std::fs::write(&file, text).unwrap();
        let mut p = json!({ "projectId": self.id, "id": "zz-test" });
        let info = match self.call("flow.run", p.clone()).await {
            Err(e) if e["code"] == 7201 => {
                p["confirmed"] = e["data"]["hash"].clone();
                self.call("flow.run", p).await
            }
            other => other,
        };
        let info = info.unwrap_or_else(|e| panic!("{sql}: {e}"));
        let p = json!({ "projectId": self.id, "runId": info["runId"] });
        for _ in 0..500 {
            let status = self.call("flow.status", p.clone()).await.unwrap();
            if status["state"] != "running" {
                std::fs::remove_file(&file).unwrap();
                assert_eq!(status["state"], "done", "{sql}: {status}");
                return status["outputs"]["rows"].clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("{sql} never ended");
    }

    async fn console(&self, sql: &str) {
        self.flow("write", sql).await;
    }

    async fn control(&self, command: &str) -> Value {
        let read = |name: &str| std::fs::read_to_string(self.root.join(name)).ok();
        match command {
            "project" => json!({ "projectId": self.id, "nasty": NASTY }),
            "files" => json!({
                "flow": read(".pitwall/flow/reissue.toml"),
                "layout": read(".pitwall/flow/reissue.layout.toml"),
                "stdin": read("in.json").and_then(|t| serde_json::from_str::<Value>(&t).ok()),
            }),
            "rows" => {
                let rows = self
                    .flow("read", "select id, status, path from invoices order by id")
                    .await;
                let rows: Vec<Value> = rows
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|r| json!([r["id"], r["status"], r["path"]]))
                    .collect();
                json!({ "rows": rows })
            }
            other => panic!("no such command: {other}"),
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
            let _ = out.write_all(format!("{answer}\n").as_bytes()).await;
            return;
        }
        // 앱의 `rpc_connect` 와 같은 길이다. 창이 고른 대상 그대로 붙는다.
        let target: Target = serde_json::from_value(first["target"].clone()).unwrap();
        let caller = Caller::new(Role::Owner).in_window("project-1");
        let conn = self.router.connect(&target, caller).await;
        let opened = match &conn {
            Ok(_) => json!({ "open": true }),
            Err(e) => json!({ "refused": e.to_string() }),
        };
        let _ = out.write_all(format!("{opened}\n").as_bytes()).await;
        let Ok(Connection { sink, mut source }) = conn else {
            return;
        };
        loop {
            tokio::select! {
                line = lines.next_line() => {
                    let Ok(Some(line)) = line else { return };
                    sink.send(serde_json::from_str(&line).unwrap());
                }
                frame = source.recv() => {
                    let Some(frame) = frame else { return };
                    if out.write_all(format!("{frame}\n").as_bytes()).await.is_err() {
                        return;
                    }
                }
            }
        }
    }
}

async fn from_the_screen(connection: &str) {
    let screen = Arc::new(Screen::new(connection).await);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let serving = tokio::spawn({
        let screen = Arc::clone(&screen);
        async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(Arc::clone(&screen).serve(socket));
            }
        }
    });
    let desktop = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let vitest = desktop.join("node_modules/vitest/vitest.mjs");
    assert!(
        vitest.exists(),
        "vitest is not installed; run `pnpm install`"
    );
    let run = tokio::process::Command::new("node")
        .arg(&vitest)
        .args(["run", "--reporter=json", "src/flow/flow.host.test.tsx"])
        .env("PW_TEST_HOST_PORT", port.to_string())
        .current_dir(desktop)
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(120), run)
        .await
        .expect("the screen test did not end")
        .expect("node did not start");
    serving.abort();
    let said = String::from_utf8_lossy(&out.stdout);
    let report: Value = said
        .find('{')
        .and_then(|at| serde_json::from_str(&said[at..]).ok())
        .unwrap_or_default();
    assert!(
        out.status.success() && report["numPassedTests"] == 1,
        "{said}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        !screen.root.join("pwned").exists(),
        "a value ran as a command"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_flow_made_on_the_screen_runs_to_the_end() {
    from_the_screen("schema = 1\nname = \"db\"\ndriver = \"sqlite\"\npath = \"app.db\"\n").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs a database: PW_TEST_FLOW_DB is the text of a connection file"]
async fn a_flow_made_on_the_screen_runs_on_a_server() {
    from_the_screen(&std::env::var("PW_TEST_FLOW_DB").unwrap()).await;
}
