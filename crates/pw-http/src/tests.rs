//! 19-v1-plan V1-26 완료 기준(Rust): 가짜 HTTP 서버로 요청 → 응답(변수 · 환경 치환 포함), 개인 환경 값이 응답 · 로그 · 오류에
//! 없다, 미신뢰는 거절, 응답 상한에서 자른다, 실행기 기여가 없으면 보내지 않는다, 그 프로젝트 창만 보낸다.

use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pw_core::bus::{DEFAULT_CAPACITY, EventBus};
use pw_core::config::AppPaths;
use pw_core::registry::path::normalize;
use pw_core::registry::{NewProject, Registry as Projects};
use pw_rpc::{Caller, ConnectionScope, EventHub, Id, Outbound, Response, Role, Router, Session};
use semver::Version;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::methods::{HostParts, Http, code_http, register};
use crate::parse::{ParseErrorKind, parse};
use crate::send::{Limits, Options};

// --- 가짜 HTTP 서버 -------------------------------------------------------------------------------------------------------------

/// 받은 요청(머리 + 본문 원문)을 모으고 `respond` 의 답을 돌려준다. `None` 이면 답하지 않고 연결을 잡고 있는다(시한 시험).
struct Server {
    addr: SocketAddr,
    seen: Arc<Mutex<Vec<String>>>,
}

impl Server {
    async fn start(respond: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static) -> Server {
        Self::start_slow(Duration::ZERO, respond).await
    }

    /// 답하기 전에 `delay` 를 쉰다.
    async fn start_slow(
        delay: Duration,
        respond: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let respond = Arc::new(respond);
        let log = Arc::clone(&seen);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    return;
                };
                let respond = Arc::clone(&respond);
                let log = Arc::clone(&log);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let head_end = loop {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break i + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..head_end]).to_lowercase();
                    let length = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    while buf.len() < head_end + length {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let raw = String::from_utf8_lossy(&buf).into_owned();
                    log.lock().unwrap().push(raw.clone());
                    tokio::time::sleep(delay).await;
                    match respond(&raw) {
                        Some(bytes) => {
                            let _ = socket.write_all(&bytes).await;
                            let _ = socket.shutdown().await;
                        }
                        None => tokio::time::sleep(Duration::from_secs(60)).await,
                    }
                });
            }
        });
        Server { addr, seen }
    }

    fn requests(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
}

fn reply(status: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("\r\n");
    let mut bytes = out.into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

// --- Host 쪽 ------------------------------------------------------------------------------------------------------------------

struct Fixture {
    tmp: tempfile::TempDir,
    projects: Projects,
    http: Arc<Http>,
    project: String,
    root: PathBuf,
}

const SECRET: &str = "s3cr3t-T0KEN-xyz";

fn builtin() -> Arc<pw_ext::Registry> {
    Arc::new(pw_ext::Registry::from_roots(
        &Version::new(0, 0, 0),
        pw_ext::builtin::roots(),
    ))
}

impl Fixture {
    fn new() -> Self {
        Self::with(builtin(), Limits::default())
    }

    fn with(extensions: Arc<pw_ext::Registry>, limits: Limits) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&tmp.path().join("app"));
        let projects = Projects::new(paths, None, EventBus::new(DEFAULT_CAPACITY));
        let http = Arc::new(Http::with_options(
            extensions,
            Options {
                insecure: false,
                limits,
                system_proxy: false,
            },
        ));
        http.attach(HostParts {
            projects: projects.clone(),
        });
        let mut f = Fixture {
            tmp,
            projects,
            http,
            project: String::new(),
            root: PathBuf::new(),
        };
        let (project, root) = f.project("project", true);
        f.project = project;
        f.root = root;
        f
    }

    fn project(&self, name: &str, trusted: bool) -> (String, PathBuf) {
        let root = self.tmp.path().join(name);
        fs::create_dir_all(&root).unwrap();
        let id = self
            .projects
            .create(NewProject {
                root: root.clone(),
                ..NewProject::default()
            })
            .unwrap()
            .id;
        if trusted {
            self.projects.set_trust(&id, true).unwrap();
        }
        (id, normalize(&root).unwrap())
    }

    /// `rel` 은 `/` 로 가른다 — 돌려준 경로를 Host 가 내는 경로와 견주므로 Windows 에서도 그 OS 의 구분자로 잇는다
    /// (`root.join("api/x")` 는 `\api/x` 가 되어 Host 의 `\api\x` 와 어긋났다, CI run 47308333863).
    fn write(&self, rel: &str, text: &str) -> PathBuf {
        let path = rel
            .split('/')
            .fold(self.root.clone(), |path, part| path.join(part));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    fn client(&self, scope: ConnectionScope) -> Client {
        let mut router = Router::new();
        register(&mut router, Arc::clone(&self.http));
        let (session, rx) = Session::new(
            Arc::new(router),
            EventHub::new(),
            Caller {
                role: Role::Owner,
                scope,
                window: Some("project-window".into()),
            },
        );
        Client {
            session,
            rx,
            next_id: 1,
        }
    }

    fn window(&self) -> Client {
        self.client(ConnectionScope::Project(self.project.clone()))
    }

    fn send_params(&self, path: &Path, text: &str, line: u32, env: Option<&str>) -> Value {
        json!({
            "projectId": self.project,
            "path": path.display().to_string(),
            "language": "http",
            "text": text,
            "line": line,
            "environment": env,
        })
    }
}

struct Client {
    session: Session,
    rx: UnboundedReceiver<Outbound>,
    next_id: i64,
}

impl Client {
    async fn call(&mut self, method: &str, params: Value) -> Response {
        let id = self.next_id;
        self.next_id += 1;
        self.session
            .handle_value(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        loop {
            let message = tokio::time::timeout(Duration::from_secs(20), self.rx.recv())
                .await
                .expect("timed out")
                .expect("session closed");
            if let Outbound::Response(r) = message
                && r.id == Id::Number(id)
            {
                return r;
            }
        }
    }

    async fn ok(&mut self, method: &str, params: Value) -> Value {
        let r = self.call(method, params).await;
        r.result_as::<Value>()
            .unwrap_or_else(|e| panic!("{method}: {e:?}"))
    }

    async fn err(&mut self, method: &str, params: Value) -> pw_rpc::RpcError {
        let r = self.call(method, params).await;
        r.outcome.expect_err("expected an error")
    }
}

/// 공유 · 개인 환경 파일(개인 파일의 토큰이 비밀).
fn environments(f: &Fixture, addr: SocketAddr) {
    f.write(
        "http-client.env.json",
        &format!(r#"{{"$shared": {{"host": "127.0.0.1:{}"}}, "dev": {{"user": "dev-user"}}, "prod": {{"user": "prod-user"}}}}"#, addr.port()),
    );
    f.write(
        "http-client.private.env.json",
        &format!(r#"{{"dev": {{"token": "{SECRET}"}}}}"#),
    );
}

const FILE: &str = "\
@base = http://{{host}}

### first
GET {{base}}/first
X-Which: first

### second
# @name create
POST {{base}}/items?user={{user}}
Authorization: Bearer {{token}}
Content-Type: application/json

{\"owner\": \"{{user}}\", \"n\": 1}

> {% client.test(\"ok\", () => true) %}
";

/// 1. ▶ 은 그 블록 하나만 보낸다 — 파일 변수 · 공유 · 개인 환경이 풀린 채로. 응답은 상태 · 머리 · 본문 · 시간을 싣는다.
#[tokio::test]
async fn sends_only_the_block_under_the_line_with_file_and_environment_variables() {
    let server = Server::start(|_| {
        Some(reply(
            "201 Created",
            &[("X-Answer", "yes")],
            br#"{"id": 7}"#,
        ))
    })
    .await;
    let f = Fixture::new();
    environments(&f, server.addr);
    let path = f.write("api/items.http", FILE);
    let mut c = f.window();
    // 둘째 블록의 본문 줄(13)을 골랐다.
    let r = c
        .ok("http.send", f.send_params(&path, FILE, 13, Some("dev")))
        .await;
    let seen = server.requests();
    assert_eq!(seen.len(), 1, "only one block is sent: {seen:?}");
    let raw = &seen[0];
    assert!(
        raw.starts_with("POST /items?user=dev-user HTTP/1.1\r\n"),
        "{raw}"
    );
    assert!(
        raw.contains(&format!("authorization: Bearer {SECRET}\r\n")),
        "{raw}"
    );
    assert!(raw.ends_with(r#"{"owner": "dev-user", "n": 1}"#), "{raw}");
    assert!(
        !raw.contains("client.test"),
        "the response handler is not sent: {raw}"
    );
    assert_eq!(r["status"], 201);
    assert_eq!(r["reason"], "Created");
    assert_eq!(r["body"], r#"{"id": 7}"#);
    assert_eq!(r["handlersSkipped"], true);
    assert_eq!(r["truncated"], false);
    assert!(r["elapsedMs"].is_u64());
    assert!(
        r["headers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["name"] == "x-answer" && h["value"] == "yes"),
        "{r}"
    );

    // 첫 블록(줄 4) — 다른 환경 · 개인 값 없이.
    let r = c
        .ok("http.send", f.send_params(&path, FILE, 4, Some("prod")))
        .await;
    assert_eq!(r["status"], 201);
    let seen = server.requests();
    assert_eq!(seen.len(), 2);
    assert!(
        seen[1].starts_with("GET /first HTTP/1.1\r\n"),
        "{}",
        seen[1]
    );
    assert!(seen[1].contains("x-which: first\r\n"), "{}", seen[1]);
}

/// 2. 개인 환경 파일의 값은 응답(서버가 되돌려 준 머리 · 본문 · 보낸 URL) · 로그 · 오류에 남지 않는다. 공유 값은 가리지 않는다.
#[tokio::test]
async fn private_environment_values_stay_out_of_the_response_logs_and_errors() {
    // 받은 요청을 본문 · 머리로 그대로 되돌려 준다(echo 서버).
    let server = Server::start(|raw| {
        let auth = raw
            .lines()
            .find_map(|l| l.strip_prefix("authorization: "))
            .unwrap_or_default()
            .trim()
            .to_owned();
        Some(reply("200 OK", &[("X-Echo", &auth)], raw.as_bytes()))
    })
    .await;
    let f = Fixture::new();
    environments(&f, server.addr);
    let text = "GET http://{{host}}/echo?t={{token}}&u={{user}}\nAuthorization: Bearer {{token}}\n";
    let path = f.write("echo.http", text);

    let logs = Arc::new(Mutex::new(Vec::<u8>::new()));
    let writer = Arc::clone(&logs);
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .with_writer(move || Capture(Arc::clone(&writer)))
        .finish();
    // 전역 구독자 — 준비 단계(`spawn_blocking` 스레드)의 로그도 잡는다. nextest 는 시험마다 프로세스가 따로다; 같은 프로세스에서
    // 이미 걸려 있으면(cargo test) 이 시험의 캡처는 비고 아래 「캡처가 됐다」 단언이 알린다.
    tracing::subscriber::set_global_default(subscriber)
        .expect("one global subscriber per test process");

    let mut c = f.window();
    let r = c
        .ok("http.send", f.send_params(&path, text, 1, Some("dev")))
        .await;
    // 서버는 비밀을 받았다(보내기는 된다).
    assert!(server.requests()[0].contains(SECRET));
    let shown = r.to_string();
    assert!(
        !shown.contains(SECRET),
        "the secret is in the response: {shown}"
    );
    assert!(
        shown.contains("dev-user"),
        "shared values are not masked: {shown}"
    );
    assert!(shown.contains(crate::vars::MASK), "{shown}");

    // 오류: 닫힌 포트로 — 오류 글에 비밀이 없다.
    let closed = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let bad = format!("GET http://127.0.0.1:{closed}/x?t={{{{token}}}}\n");
    let e = c
        .err("http.send", f.send_params(&path, &bad, 1, Some("dev")))
        .await;
    assert_eq!(e.code, code_http::REQUEST_FAILED);
    assert!(!format!("{e:?}").contains(SECRET), "{e:?}");

    // 변수 오류도 이름만.
    let e = c
        .err(
            "http.send",
            f.send_params(
                &path,
                "GET http://{{host}}/{{token}}{{nope}}\n",
                1,
                Some("dev"),
            ),
        )
        .await;
    assert_eq!(e.data.as_ref().unwrap()["reason"], "variable");
    assert!(!format!("{e:?}").contains(SECRET), "{e:?}");

    let logs = String::from_utf8(logs.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("request sent"), "the log is captured: {logs}");
    assert!(!logs.contains(SECRET), "the secret is in the log: {logs}");
}

struct Capture(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// 3. 미신뢰 프로젝트는 보내지 않는다(실행 구성과 같은 `untrusted`).
#[tokio::test]
async fn an_untrusted_project_sends_nothing() {
    let server = Server::start(|_| Some(reply("200 OK", &[], b"ok"))).await;
    let mut f = Fixture::new();
    let (project, root) = f.project("untrusted", false);
    f.project = project;
    f.root = root;
    let text = format!("GET http://{}/x\n", server.addr);
    let path = f.write("a.http", &text);
    let e = f
        .window()
        .err("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(e.code, pw_rpc::code::PERMISSION_DENIED);
    assert_eq!(e.data.as_ref().unwrap()["reason"], "untrusted");
    assert!(server.requests().is_empty());
}

/// 4. 그 프로젝트 창만 보낸다 — 에이전트(MCP 세션) · Host 연결 · 다른 프로젝트 창은 거절이고 아무것도 나가지 않는다.
#[tokio::test]
async fn only_the_projects_own_window_sends() {
    let server = Server::start(|_| Some(reply("200 OK", &[], b"ok"))).await;
    let f = Fixture::new();
    let (other, _) = f.project("other", true);
    let text = format!("GET http://{}/x\n", server.addr);
    let path = f.write("a.http", &text);
    for scope in [
        ConnectionScope::Agent,
        ConnectionScope::Host,
        ConnectionScope::Project(other),
    ] {
        let e = f
            .client(scope.clone())
            .err("http.send", f.send_params(&path, &text, 1, None))
            .await;
        assert_eq!(e.code, pw_rpc::code::PERMISSION_DENIED, "{scope:?}");
        // 환경 이름 · 파일 경로(V1-26 리뷰 F3)와 풀린 URL(F1)도 그 창만 읽는다.
        for method in ["http.environments", "http.resolve"] {
            let e = f
                .client(scope.clone())
                .err(method, f.send_params(&path, &text, 1, None))
                .await;
            assert_eq!(
                e.code,
                pw_rpc::code::PERMISSION_DENIED,
                "{method} {scope:?}"
            );
        }
    }
    assert!(server.requests().is_empty());
    // 창은 된다.
    f.window()
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(server.requests().len(), 1);
}

/// 5. 응답 본문은 상한에서 자른다(나머지는 받지 않는다).
#[tokio::test]
async fn the_response_body_is_cut_at_the_limit() {
    let big = "x".repeat(5000);
    let server = Server::start(move |_| Some(reply("200 OK", &[], big.as_bytes()))).await;
    let f = Fixture::with(
        builtin(),
        Limits {
            max_body: 1024,
            ..Limits::default()
        },
    );
    let text = format!("GET http://{}/big\n", server.addr);
    let path = f.write("a.http", &text);
    let r = f
        .window()
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(r["truncated"], true);
    assert_eq!(r["bodyBytes"], 1024);
    assert_eq!(r["maxBody"], 1024);
    assert_eq!(r["body"].as_str().unwrap().len(), 1024);
}

/// 6. 리다이렉트는 따른다 — `# @no-redirect` 면 3xx 를 그대로.
#[tokio::test]
async fn redirects_are_followed_unless_the_request_says_no_redirect() {
    let server = Server::start(|raw| {
        Some(if raw.starts_with("GET /from ") {
            reply("302 Found", &[("Location", "/to")], b"")
        } else {
            reply("200 OK", &[], b"landed")
        })
    })
    .await;
    let f = Fixture::new();
    let text = format!(
        "GET http://{}/from\n\n###\n# @no-redirect\nGET http://{}/from\n",
        server.addr, server.addr
    );
    let path = f.write("a.http", &text);
    let mut c = f.window();
    let r = c
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(
        (r["status"].clone(), r["body"].clone()),
        (json!(200), json!("landed"))
    );
    assert!(r["finalUrl"].as_str().unwrap().ends_with("/to"), "{r}");
    let r = c
        .ok("http.send", f.send_params(&path, &text, 5, None))
        .await;
    assert_eq!(r["status"], 302);
    assert_eq!(r["finalUrl"], Value::Null);
}

/// 7. 시한을 넘으면 실패(`timeout`).
#[tokio::test]
async fn a_request_past_its_timeout_fails() {
    let server = Server::start(|_| None).await;
    let f = Fixture::new();
    let text = format!("GET http://{}/slow\n", server.addr);
    let path = f.write("a.http", &text);
    let mut params = f.send_params(&path, &text, 1, None);
    params["timeoutSecs"] = json!(1);
    let e = f.window().err("http.send", params).await;
    assert_eq!(e.code, code_http::REQUEST_FAILED);
    assert_eq!(e.data.as_ref().unwrap()["reason"], "timeout");
}

/// 8. 실행기 기여가 없으면(확장을 뺐다) 보내지 않는다 — `.http` 의 실행기는 확장이 건다(D88 · Q3 ①).
#[tokio::test]
async fn without_the_runner_contribution_nothing_is_sent() {
    let server = Server::start(|_| Some(reply("200 OK", &[], b"ok"))).await;
    let roots = pw_ext::builtin::roots()
        .into_iter()
        .filter(|r| r.display(None) != "builtin:lang-http");
    let f = Fixture::with(
        Arc::new(pw_ext::Registry::from_roots(&Version::new(0, 0, 0), roots)),
        Limits::default(),
    );
    let text = format!("GET http://{}/x\n", server.addr);
    let path = f.write("a.http", &text);
    let mut c = f.window();
    let e = c
        .err("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(e.data.as_ref().unwrap()["reason"], "noRunner");
    assert!(server.requests().is_empty());
    assert_eq!(
        c.ok("http.runners", Value::Null).await["languages"],
        json!([])
    );
    // 내장 확장이 있으면 `http` 가 실행기 언어다.
    let g = Fixture::new();
    assert_eq!(
        g.window().ok("http.runners", Value::Null).await["languages"],
        json!([{ "id": "http", "linguist": "HTTP" }])
    );
}

/// 9. TLS 검증 끄기는 사람이 그 요청에 고른 것뿐이고 응답에 실려 화면이 경고한다. 파일 밖(프로젝트 밖) 경로는 거절.
#[tokio::test]
async fn insecure_is_reported_back_and_paths_outside_the_project_are_refused() {
    let server = Server::start(|_| Some(reply("200 OK", &[], b"ok"))).await;
    let f = Fixture::new();
    let text = format!("GET http://{}/x\n", server.addr);
    let path = f.write("a.http", &text);
    let mut c = f.window();
    let r = c
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(r["insecure"], false);
    let mut params = f.send_params(&path, &text, 1, None);
    params["insecure"] = json!(true);
    let r = c.ok("http.send", params).await;
    assert_eq!(r["insecure"], true);
    let outside = f.tmp.path().join("elsewhere.http");
    fs::write(&outside, &text).unwrap();
    let e = c
        .err("http.send", f.send_params(&outside, &text, 1, None))
        .await;
    assert_eq!(e.code, pw_rpc::code::INVALID_PARAMS);
    assert_eq!(server.requests().len(), 2);
}

/// 10. `http.environments` — 이름과 파일만(값은 싣지 않는다). 가까운 폴더의 파일이 이긴다.
#[tokio::test]
async fn environments_list_names_and_files_without_values() {
    let f = Fixture::new();
    environments(&f, "127.0.0.1:1".parse().unwrap());
    let path = f.write("api/a.http", "GET http://x\n");
    let near = f.write("api/http-client.env.json", r#"{"local": {"a": "1"}}"#);
    let r = f
        .window()
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": path.display().to_string() }),
        )
        .await;
    assert_eq!(r["environments"], json!(["dev", "local"]));
    assert_eq!(r["sharedFile"], json!(near.display().to_string()));
    assert_eq!(
        r["privateFile"],
        json!(
            f.root
                .join("http-client.private.env.json")
                .display()
                .to_string()
        )
    );
    assert!(!r.to_string().contains(SECRET));
}

// --- 파일 읽기 ----------------------------------------------------------------------------------------------------------------

#[test]
fn blocks_split_on_separators_and_keep_their_line_ranges() {
    let file = parse(FILE);
    assert_eq!(file.blocks.len(), 3);
    assert_eq!(file.vars.len(), 1);
    // 머리 블록(변수만)은 요청이 아니다.
    assert_eq!(
        file.blocks[0].request.as_ref().unwrap_err().kind,
        ParseErrorKind::NoRequest
    );
    let second = file.request_at(13).unwrap().as_ref().unwrap();
    assert_eq!(
        (second.line, second.first_line, second.last_line),
        (9, 7, 16)
    );
    assert_eq!(second.method, "POST");
    assert_eq!(second.headers.len(), 2);
    assert!(second.handlers_skipped);
    let first = file.request_at(3).unwrap().as_ref().unwrap();
    assert_eq!(
        (first.method.as_str(), first.url.as_str()),
        ("GET", "{{base}}/first")
    );
    assert_eq!(first.body, None);
}

#[test]
fn a_bare_url_is_a_get_and_continuation_lines_extend_it() {
    let file = parse("https://example.com/a\n    ?x=1\n    &y=2\nAccept: */*\n");
    let r = file.request_at(1).unwrap().as_ref().unwrap();
    assert_eq!(
        (r.method.as_str(), r.url.as_str()),
        ("GET", "https://example.com/a?x=1&y=2")
    );
    assert_eq!(r.headers, [("Accept".to_owned(), "*/*".to_owned())]);
}

#[test]
fn file_bodies_and_bad_headers_are_refused() {
    let file = parse("POST http://x\n\n< ./secret.json\n");
    assert_eq!(
        file.request_at(1).unwrap().as_ref().unwrap_err().kind,
        ParseErrorKind::ExternalBody
    );
    let file = parse("GET http://x\nnot a header\n");
    assert_eq!(
        file.request_at(1).unwrap().as_ref().unwrap_err().kind,
        ParseErrorKind::BadHeader
    );
}

// --- 리뷰 반영(V1-26 리뷰 B1 · F1 · F2 · F3) ------------------------------------------------------------------------------------

/// 다른 origin 으로 받은 요청을 모으는 서버(B) — 무엇이든 200.
async fn landing() -> Server {
    Server::start(|_| Some(reply("200 OK", &[], b"landed"))).await
}

/// B1. 다른 origin 으로의 리다이렉트에는 사람의 머리(모든 머리 — `X-Api-Key` · `Cookie` · `Authorization`)가 따라가지 않고,
/// Referer 도 없다. 307 · 308 이 다른 origin 으로 본문을 다시 보내라 하면 멈춘다(리뷰어의 PoC 를 뒤집은 것).
#[tokio::test]
async fn a_redirect_to_another_origin_carries_no_secret() {
    let b = landing().await;
    let to = format!("http://{}/land", b.addr);
    let a = Server::start(move |raw| {
        Some(
            if raw.starts_with("GET /from") || raw.starts_with("POST /post307") {
                let status = if raw.starts_with("GET") {
                    "302 Found"
                } else {
                    "307 Temporary Redirect"
                };
                reply(status, &[("Location", &to)], b"")
            } else {
                reply("200 OK", &[], b"same")
            },
        )
    })
    .await;
    let f = Fixture::new();
    environments(&f, a.addr);
    let text = format!(
        "GET http://{a}/from?t={{{{token}}}}\nX-Api-Key: {{{{token}}}}\nCookie: s={{{{token}}}}\nAuthorization: Bearer {{{{token}}}}\n\n###\nPOST http://{a}/post307\nContent-Type: text/plain\n\nbody={{{{token}}}}\n",
        a = a.addr
    );
    let path = f.write("r.http", &text);
    let mut c = f.window();

    let r = c
        .ok("http.send", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    assert_eq!(r["status"], 200);
    let landed = b.requests();
    assert_eq!(landed.len(), 1, "{landed:?}");
    let raw = landed[0].to_lowercase();
    assert!(
        !raw.contains(&SECRET.to_lowercase()),
        "a secret followed the redirect: {raw}"
    );
    for header in ["x-api-key", "cookie", "authorization", "referer"] {
        assert!(
            !raw.contains(&format!("\r\n{header}:")),
            "{header} followed the redirect: {raw}"
        );
    }
    assert_eq!(r["redirects"][0]["status"], 302);
    assert_eq!(
        r["redirects"][0]["url"],
        json!(format!("http://{}/land", b.addr))
    );
    assert_eq!(r["redirectStopped"], Value::Null);

    // 307 + 본문 → 다른 origin: 보내지 않고 그 307 을 돌려준다.
    let r = c
        .ok("http.send", f.send_params(&path, &text, 7, Some("dev")))
        .await;
    assert_eq!(r["status"], 307);
    assert_eq!(r["redirectStopped"], "crossOriginBody");
    assert_eq!(
        b.requests().len(),
        1,
        "the body was not sent to the other host"
    );
}

/// B1. 같은 origin 의 리다이렉트는 머리 · 본문(307)을 그대로 싣는다 — 다만 Referer 는 없다.
#[tokio::test]
async fn a_same_origin_redirect_keeps_headers_and_body_but_sends_no_referer() {
    let a = Server::start(|raw| {
        Some(if raw.starts_with("POST /from?") {
            reply("307 Temporary Redirect", &[("Location", "/to")], b"")
        } else {
            reply("200 OK", &[], b"ok")
        })
    })
    .await;
    let f = Fixture::new();
    let text = format!(
        "POST http://{}/from?q=1\nX-Api-Key: k1\n\npayload\n",
        a.addr
    );
    let path = f.write("s.http", &text);
    let r = f
        .window()
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(r["status"], 200);
    let seen = a.requests();
    assert_eq!(seen.len(), 2);
    let second = seen[1].to_lowercase();
    assert!(second.starts_with("post /to "), "{second}");
    assert!(second.contains("x-api-key: k1"), "{second}");
    assert!(second.ends_with("payload"), "{second}");
    assert!(!second.contains("\r\nreferer:"), "{second}");
}

/// B1 · B1'. 리다이렉트 판정: https → http 강등은 멈추고, 다른 origin 으로 본문을 다시 보내는 단계는 상태 코드 · 메서드와 상관없이
/// 멈추고, origin 은 스킴 · 호스트 · 포트로 가른다. 다음 단계의 메서드 · 본문(303 · POST 의 301/302 는 GET · 본문 없음).
#[test]
fn the_redirect_judgement_stops_downgrades_and_cross_origin_bodies() {
    use crate::send::{RedirectStop, follow_method, judge};
    use reqwest::Method;
    let u = |s: &str| reqwest::Url::parse(s).unwrap();
    let first = u("https://api.example.com/a").origin();
    let at = u("https://api.example.com/a");
    let same = u("https://api.example.com/b");
    let port = u("https://api.example.com:8443/b");
    let evil = u("https://evil.example.com/b");
    assert_eq!(
        judge(&at, &u("http://api.example.com/b"), &first, false),
        Err(RedirectStop::Downgrade)
    );
    assert_eq!(judge(&at, &same, &first, false), Ok(false));
    assert_eq!(judge(&at, &same, &first, true), Ok(false));
    assert_eq!(judge(&at, &port, &first, false), Ok(true));
    assert_eq!(judge(&at, &evil, &first, false), Ok(true));
    assert_eq!(
        judge(&at, &evil, &first, true),
        Err(RedirectStop::CrossOriginBody)
    );
    assert_eq!(
        judge(&at, &port, &first, true),
        Err(RedirectStop::CrossOriginBody)
    );

    let body = "b".to_owned();
    let next = |status, method: Method| {
        let (m, b) = follow_method(status, &method, Some(&body));
        (m.to_string(), b.is_some())
    };
    assert_eq!(next(303, Method::PUT), ("GET".into(), false));
    assert_eq!(next(303, Method::HEAD), ("HEAD".into(), false));
    assert_eq!(next(302, Method::POST), ("GET".into(), false));
    assert_eq!(next(301, Method::POST), ("GET".into(), false));
    for method in [Method::PUT, Method::PATCH, Method::DELETE] {
        for status in [301, 302, 307, 308] {
            assert_eq!(
                next(status, method.clone()),
                (method.to_string(), true),
                "{method} {status}"
            );
        }
    }
    assert_eq!(next(307, Method::POST), ("POST".into(), true));
}

/// B1'. PUT · PATCH · DELETE 가 301 · 302 로 다른 origin 에 보내져도 본문(과 그 안의 비밀)은 가지 않고 멈춘다(델타 리뷰 PoC).
#[tokio::test]
async fn a_body_never_follows_a_301_or_302_to_another_origin() {
    let b = landing().await;
    let to = format!("http://{}/land", b.addr);
    let a = Server::start(move |raw| {
        let status = if raw.starts_with("PATCH") {
            "301 Moved Permanently"
        } else {
            "302 Found"
        };
        Some(reply(status, &[("Location", &to)], b""))
    })
    .await;
    let f = Fixture::new();
    environments(&f, a.addr);
    let mut text = String::new();
    for method in ["PUT", "PATCH", "DELETE"] {
        text.push_str(&format!(
            "###\n{method} http://{}/x\n\nbody={{{{token}}}}\n\n",
            a.addr
        ));
    }
    let path = f.write("m.http", &text);
    let mut c = f.window();
    for (line, method) in [(2, "PUT"), (7, "PATCH"), (12, "DELETE")] {
        let r = c
            .ok("http.send", f.send_params(&path, &text, line, Some("dev")))
            .await;
        assert_eq!(r["redirectStopped"], "crossOriginBody", "line {line}: {r}");
        assert_eq!(r["redirects"], json!([]));
        assert_eq!(r["method"], method);
    }
    let sent = a.requests();
    assert_eq!(sent.len(), 3);
    assert!(
        sent.iter().all(|r| r.contains(&format!("body={SECRET}"))),
        "{sent:?}"
    );
    assert!(
        b.requests().is_empty(),
        "the body went to the other origin: {:?}",
        b.requests()
    );
}

/// 델타 리뷰 F1'. A → B → A: B 를 거쳐 처음 origin 으로 돌아와도 사람의 머리는 되살아나지 않는다.
#[tokio::test]
async fn headers_stay_off_after_leaving_the_first_origin_even_when_coming_back() {
    let a_port = Arc::new(std::sync::OnceLock::<SocketAddr>::new());
    let back = Arc::clone(&a_port);
    let b = Server::start(move |_| {
        let a = back.get().unwrap();
        Some(reply(
            "302 Found",
            &[("Location", &format!("http://{a}/again"))],
            b"",
        ))
    })
    .await;
    let to_b = format!("http://{}/b", b.addr);
    let a = Server::start(move |raw| {
        Some(if raw.starts_with("GET /first") {
            reply("302 Found", &[("Location", &to_b)], b"")
        } else {
            reply("200 OK", &[], b"back")
        })
    })
    .await;
    a_port.set(a.addr).unwrap();
    let f = Fixture::new();
    environments(&f, a.addr);
    let text = format!("GET http://{}/first\nX-Api-Key: {{{{token}}}}\n", a.addr);
    let path = f.write("aba.http", &text);
    let r = f
        .window()
        .ok("http.send", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    assert_eq!(r["body"], "back");
    let seen = a.requests();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].to_lowercase().contains("x-api-key"), "{}", seen[0]);
    let again = seen[1].to_lowercase();
    assert!(again.starts_with("get /again"), "{again}");
    assert!(
        !again.contains("x-api-key") && !again.contains(&SECRET.to_lowercase()),
        "{again}"
    );
}

/// 델타 리뷰 F1'. 303 뒤의 GET 에는 본문이 없다(같은 origin).
#[tokio::test]
async fn a_303_drops_the_body() {
    let a = Server::start(|raw| {
        Some(if raw.starts_with("PUT /save") {
            reply("303 See Other", &[("Location", "/done")], b"")
        } else {
            reply("200 OK", &[], b"done")
        })
    })
    .await;
    let f = Fixture::new();
    let text = format!(
        "PUT http://{}/save\nContent-Type: text/plain\n\npayload\n",
        a.addr
    );
    let path = f.write("see.http", &text);
    let r = f
        .window()
        .ok("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(r["body"], "done");
    let second = a.requests()[1].clone();
    assert!(second.starts_with("GET /done "), "{second}");
    assert!(
        !second.contains("payload") && !second.to_lowercase().contains("content-length: 7"),
        "{second}"
    );
}

/// 델타 리뷰 F1'. 끝없는 리다이렉트는 상한(10)에서 `redirect` 실패이고 요청은 상한 + 1 번이다.
#[tokio::test]
async fn endless_redirects_stop_at_the_limit() {
    let a = Server::start(|_| Some(reply("302 Found", &[("Location", "/loop")], b""))).await;
    let f = Fixture::new();
    let text = format!("GET http://{}/loop\n", a.addr);
    let path = f.write("loop.http", &text);
    let e = f
        .window()
        .err("http.send", f.send_params(&path, &text, 1, None))
        .await;
    assert_eq!(e.code, code_http::REQUEST_FAILED);
    assert_eq!(e.data.as_ref().unwrap()["reason"], "redirect");
    assert_eq!(a.requests().len(), 11);
}

/// 델타 리뷰 F1'. 시한은 리다이렉트 사슬 전체에 걸린다 — 단계마다는 시한 안이어도(0.3 s × 8) 합이 넘으면 끝난다. 요청마다의 시한
/// (reqwest)이 아니라 전체 시한이 끊었는지는 오류 글로 가른다.
#[tokio::test]
async fn the_timeout_covers_the_whole_redirect_chain() {
    let a = Server::start_slow(Duration::from_millis(300), |raw| {
        let n: u32 = raw
            .split_whitespace()
            .nth(1)
            .and_then(|p| p.strip_prefix("/hop"))
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        Some(if n < 8 {
            reply("302 Found", &[("Location", &format!("/hop{}", n + 1))], b"")
        } else {
            reply("200 OK", &[], b"end")
        })
    })
    .await;
    let f = Fixture::new();
    let text = format!("GET http://{}/hop0\n", a.addr);
    let path = f.write("slow.http", &text);
    let mut params = f.send_params(&path, &text, 1, None);
    params["timeoutSecs"] = json!(1);
    let e = f.window().err("http.send", params).await;
    assert_eq!(e.data.as_ref().unwrap()["reason"], "timeout");
    assert!(
        e.message.contains("no complete response within 1 s"),
        "{}",
        e.message
    );
    assert!(a.requests().len() < 9, "{}", a.requests().len());
}

/// F1. `http.resolve` 는 보내지 않고 메서드와 변수를 푼 URL 을 준다 — 개인 환경의 값은 가렸다.
#[tokio::test]
async fn resolve_shows_the_target_without_sending_and_masks_private_values() {
    let server = Server::start(|_| Some(reply("200 OK", &[], b"ok"))).await;
    let f = Fixture::new();
    environments(&f, server.addr);
    let text = "POST {{host}}/items?u={{user}}&t={{token}}\n";
    let path = f.write("v.http", text);
    let r = f
        .window()
        .ok("http.resolve", f.send_params(&path, text, 1, Some("dev")))
        .await;
    assert_eq!(r["method"], "POST");
    assert_eq!(
        r["url"],
        json!(format!(
            "http://{}/items?u=dev-user&t={}",
            server.addr,
            crate::vars::MASK
        ))
    );
    assert!(server.requests().is_empty());
}

/// F2. 비밀이 URL · 퍼센트(대 · 소문자) · base64 꼴로 돌아와도 응답 · 오류 · 로그에서 가린다.
#[tokio::test]
async fn encoded_forms_of_a_secret_are_masked_too() {
    const ODD: &str = "a/b+c d=e~Zz9!";
    const B64: &str = "YS9iK2MgZD1lflp6OSE"; // base64(ODD), 패딩 뺌
    const BASIC: &str = "dXNlcjphL2IrYyBkPWV+Wno5IQ"; // base64("user:" + ODD)
    let server = Server::start(|raw| {
        let body = format!(
            "{raw}\nupper=a%2Fb%2Bc%20d%3De~Zz9%21\nlower=a%2fb%2bc%20d%3de~Zz9%21\nform=a%2Fb%2Bc+d%3De~Zz9%21\nb64={B64}=\nbasic=Basic {BASIC}==\njson=a\\/b+c d=e~Zz9!\njs=a%2Fb%2Bc%20d%3De~Zz9!\npy=a/b%2Bc%20d%3De~Zz9%21\njava=a%2Fb%2Bc+d%3De%7EZz9%21\nmixed=a%2fb%2Bc%20d%3De%7eZz9%21"
        );
        Some(reply("200 OK", &[("X-B64", B64)], body.as_bytes()))
    })
    .await;
    let f = Fixture::new();
    f.write("http-client.env.json", r#"{"dev": {}}"#);
    f.write(
        "http-client.private.env.json",
        &format!(
            r#"{{"dev": {{"odd": {}}}}}"#,
            serde_json::to_string(ODD).unwrap()
        ),
    );

    let logs = Arc::new(Mutex::new(Vec::<u8>::new()));
    let writer = Arc::clone(&logs);
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .with_writer(move || Capture(Arc::clone(&writer)))
        .finish();
    tracing::subscriber::set_global_default(subscriber)
        .expect("one global subscriber per test process");

    let text = format!("GET http://{}/e/{{{{odd}}}}?v={{{{odd}}}}\n", server.addr);
    let path = f.write("e.http", &text);
    let mut c = f.window();
    let r = c
        .ok("http.send", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    // 서버는 URL 파서의 꼴(공백만 %20)로 받았다.
    assert!(
        server.requests()[0].contains("?v=a/b+c%20d=e~Zz9!"),
        "{}",
        server.requests()[0]
    );
    let shown = r.to_string();
    for form in [
        "a/b+c%20d=e~Zz9!",
        "a%2Fb%2Bc%20d%3De~Zz9%21",
        "a%2fb%2bc%20d%3de~Zz9%21",
        "a%2Fb%2Bc+d%3De~Zz9%21",
        B64,
        &BASIC[4..BASIC.len() - 2],
        "a\\\\/b+c d=e~Zz9!",
        "a%2Fb%2Bc%20d%3De~Zz9!",
        "a/b%2Bc%20d%3De~Zz9%21",
        "a%2Fb%2Bc+d%3De%7EZz9%21",
        "a%2fb%2Bc%20d%3De%7eZz9%21",
        ODD,
    ] {
        assert!(
            !shown.contains(form),
            "`{form}` is in the response: {shown}"
        );
    }

    let closed = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let bad = format!("GET http://127.0.0.1:{closed}/{{{{odd}}}}?v={{{{odd}}}}\n");
    let e = c
        .err("http.send", f.send_params(&path, &bad, 1, Some("dev")))
        .await;
    let e = format!("{e:?}");
    for form in [ODD, "a/b+c%20d=e~Zz9!", "a%2Fb%2Bc%20d%3De~Zz9%21"] {
        assert!(!e.contains(form), "`{form}` is in the error: {e}");
    }
    let logs = String::from_utf8(logs.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("request sent"), "{logs}");
    for form in [ODD, "a/b+c%20d=e~Zz9!", "a%2Fb%2Bc%20d%3De~Zz9%21", B64] {
        assert!(!logs.contains(form), "`{form}` is in the log: {logs}");
    }
}

/// F3. `http.environments` 는 그 창의 프로젝트(와 그 체크아웃) 밖 파일을 읽지 않는다 — 밖의 경로 · 이 프로젝트의 것이 아닌 워크트리는
/// 거절이고 밖의 환경 파일 이름이 나오지 않는다.
#[tokio::test]
async fn environments_never_read_outside_the_project() {
    let f = Fixture::new();
    let outside = f.tmp.path().join("elsewhere");
    fs::create_dir_all(&outside).unwrap();
    fs::write(
        outside.join("http-client.env.json"),
        r#"{"leak": {"a": "1"}}"#,
    )
    .unwrap();
    fs::write(outside.join("a.http"), "GET http://x\n").unwrap();
    let mut c = f.window();
    let e = c
        .err(
            "http.environments",
            json!({ "projectId": f.project, "path": outside.join("a.http").display().to_string() }),
        )
        .await;
    assert_eq!(e.code, pw_rpc::code::INVALID_PARAMS);
    assert!(!format!("{e:?}").contains("leak"));
    let e = c
        .err(
            "http.environments",
            json!({
                "projectId": f.project,
                "worktree": outside.display().to_string(),
                "path": outside.join("a.http").display().to_string(),
            }),
        )
        .await;
    assert_eq!(e.code, pw_rpc::code::INVALID_PARAMS);
    // 프로젝트 안의 파일은 루트에서 멈춘다 — 루트 위(`tmp`)의 환경 파일을 읽지 않는다.
    fs::write(
        f.tmp.path().join("http-client.env.json"),
        r#"{"above": {"a": "1"}}"#,
    )
    .unwrap();
    let inside = f.write("deep/a.http", "GET http://x\n");
    let r = c
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": inside.display().to_string() }),
        )
        .await;
    assert_eq!(r["environments"], json!([]));
    assert_eq!(r["sharedFile"], Value::Null);
}

// --- 델타 리뷰 반영(R1 · R2 · R3) ----------------------------------------------------------------------------------------------

/// R1. 가림은 퍼센트 · 폼 인코딩을 정규화해 견준다 — 인코더(`encodeURIComponent` · Python `quote` · Java `URLEncoder`)와 16진
/// 대소문자가 달라도 가린다. 둘레의 글은 남는다.
#[test]
fn the_redactor_matches_every_url_encoder() {
    let mut r = crate::vars::Redactor::default();
    r.add("a/b+c d=e~Zz9!");
    let m = crate::vars::MASK;
    for form in [
        "a/b+c d=e~Zz9!",
        "a%2Fb%2Bc%20d%3De~Zz9!",
        "a/b%2Bc%20d%3De~Zz9%21",
        "a%2Fb%2Bc+d%3De%7EZz9%21",
        "a%2fb%2bc%20d%3de%7eZz9%21",
        "a/b+c+d=e~Zz9!",
    ] {
        assert_eq!(
            r.redact(&format!("x={form}&y=1")),
            format!("x={m}&y=1"),
            "{form}"
        );
    }
    assert_eq!(
        r.redact("a/b+c d=e~Zz9"),
        "a/b+c d=e~Zz9",
        "a prefix is not the secret"
    );
    assert_eq!(
        r.redact("한글 a%2Fb%2Bc%20d%3De~Zz9! 끝"),
        format!("한글 {m} 끝")
    );
}

/// R2. 짧은 개인 값(6글자 미만)은 다른 글(응답 본문)에서 부분 문자열로 가리지 않는다 — 우리가 넣은 자리(보낸 URL)는 늘 가리고,
/// `http.environments` 가 그 이름을 알린다.
#[tokio::test]
async fn a_short_secret_is_masked_where_it_was_put_but_not_inside_other_text() {
    let server = Server::start(|_| {
        Some(reply(
            "200 OK",
            &[],
            b"{\"id\": 1001, \"env\": \"dev1-developer\"}",
        ))
    })
    .await;
    let f = Fixture::new();
    f.write("http-client.env.json", r#"{"dev": {}}"#);
    f.write(
        "http-client.private.env.json",
        &format!(r#"{{"dev": {{"pin": "dev1", "token": "{SECRET}"}}}}"#),
    );
    let text = format!(
        "GET http://{}/x?p={{{{pin}}}}&t={{{{token}}}}\n",
        server.addr
    );
    let path = f.write("short.http", &text);
    let mut c = f.window();
    let r = c
        .ok("http.send", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    let m = crate::vars::MASK;
    assert!(
        server.requests()[0].contains("?p=dev1&t="),
        "{}",
        server.requests()[0]
    );
    assert_eq!(
        r["url"],
        json!(format!("http://{}/x?p={m}&t={m}", server.addr))
    );
    assert_eq!(r["body"], "{\"id\": 1001, \"env\": \"dev1-developer\"}");
    let r = c
        .ok("http.resolve", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    assert_eq!(
        r["url"],
        json!(format!("http://{}/x?p={m}&t={m}", server.addr))
    );
    let envs = c
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": path.display().to_string() }),
        )
        .await;
    assert_eq!(envs["shortSecrets"], json!(["pin"]));
    assert!(!envs.to_string().contains("dev1"));
}

/// R3. 환경 파일 · `.http` 파일 · 폴더가 링크로 프로젝트 밖을 가리키면 읽지 않는다.
#[cfg(unix)]
#[tokio::test]
async fn links_out_of_the_project_are_not_read() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let outside = f.tmp.path().join("leakdir");
    fs::create_dir_all(&outside).unwrap();
    fs::write(
        outside.join("http-client.env.json"),
        r#"{"leaked": {"a": "1"}}"#,
    )
    .unwrap();
    fs::write(
        outside.join("http-client.private.env.json"),
        r#"{"leaked": {"k": "secret-value"}}"#,
    )
    .unwrap();
    fs::write(outside.join("o.http"), "GET http://x\n").unwrap();
    let inside = f.write("sub/a.http", "GET http://x\n");
    symlink(
        outside.join("http-client.env.json"),
        f.root.join("sub/http-client.env.json"),
    )
    .unwrap();
    symlink(
        outside.join("http-client.private.env.json"),
        f.root.join("sub/http-client.private.env.json"),
    )
    .unwrap();
    let mut c = f.window();
    let r = c
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": inside.display().to_string() }),
        )
        .await;
    assert_eq!(r["environments"], json!([]), "{r}");
    assert_eq!(
        (r["sharedFile"].clone(), r["privateFile"].clone()),
        (Value::Null, Value::Null)
    );
    // 읽지 않은 것은 이름(루트 기준 상대 경로)으로 알린다 — 밖의 절대 경로는 싣지 않는다.
    assert_eq!(
        r["skippedLinks"],
        json!([
            "sub/http-client.env.json",
            "sub/http-client.private.env.json"
        ])
    );
    assert!(!r.to_string().contains("leakdir"), "{r}");
    // 안쪽 파일은 알리지 않는다.
    let plain = c
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": f.write("x.http", "GET http://x\n").display().to_string() }),
        )
        .await;
    assert_eq!(plain["skippedLinks"], json!([]));

    // `.http` 파일 링크 · 밖을 가리키는 폴더 링크.
    symlink(outside.join("o.http"), f.root.join("o.http")).unwrap();
    symlink(&outside, f.root.join("dir")).unwrap();
    for path in [f.root.join("o.http"), f.root.join("dir").join("o.http")] {
        let e = c
            .err(
                "http.environments",
                json!({ "projectId": f.project, "path": path.display().to_string() }),
            )
            .await;
        assert_eq!(e.code, pw_rpc::code::INVALID_PARAMS, "{path:?}");
    }
}

// --- 델타 리뷰 2 반영(F2 · F3 · F4 · F5 · R1) ----------------------------------------------------------------------------------

/// F2. 퍼센트 꼴 비밀이 다중 바이트 문자의 한 바이트만 적어도 가림이 패닉하지 않고 그 문자까지 가린다(리뷰어 입력).
#[test]
fn masking_never_cuts_a_character_in_half() {
    let m = crate::vars::MASK;
    let mut r = crate::vars::Redactor::default();
    r.add("abcdef%C3");
    assert_eq!(r.redact("abcdefé!"), format!("{m}!"));
    let mut r = crate::vars::Redactor::default();
    r.add("%A9abcdef");
    assert_eq!(r.redact("xéabcdef"), format!("x{m}"));
    // 깨진 퍼센트 꼴(`%`, `%G1`, 끝의 `%4`)도 그대로 다룬다.
    let mut r = crate::vars::Redactor::default();
    r.add("ab%G1cd%4");
    assert_eq!(r.redact("xab%G1cd%4y"), format!("x{m}y"));
    // 끝의 `%` 뒤에 글에서 16진이 이어지면 정규화가 갈린다 — 비밀 글자 그대로도 견준다(무작위 시험이 찾음, `"` · `/` 가 있어 JSON ·
    // `\/` 꼴과 겹치지 않는 입력).
    let mut r = crate::vars::Redactor::default();
    r.add("pa\"ss/w%");
    assert_eq!(r.redact("<pa\"ss/w%41>"), format!("<{m}41>"));
}

/// F2. 정해진 씨앗의 무작위 비밀 · 글 수천 쌍 — 가림이 패닉하지 않고, 6글자 이상 비밀의 글자 그대로는 남지 않는다.
#[test]
fn masking_survives_arbitrary_inputs() {
    const PIECES: [&str; 18] = [
        "a",
        "b",
        "%",
        "C3",
        "A9",
        "%C3",
        "%a9",
        "%2B",
        "+",
        " ",
        "é",
        "한",
        "/",
        "=",
        "%",
        "0",
        "🙂",
        "%E2%80%AE",
    ];
    let mut seed: u64 = 0x5eed;
    let mut next = |n: usize| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        usize::try_from(seed >> 33).unwrap() % n
    };
    let word = |len: usize, next: &mut dyn FnMut(usize) -> usize| -> String {
        (0..len).map(|_| PIECES[next(PIECES.len())]).collect()
    };
    for _ in 0..3000 {
        let secret = word(1 + next(8), &mut next);
        let before = word(next(6), &mut next);
        let after = word(next(6), &mut next);
        let text = format!("{before}{secret}{after}");
        let mut r = crate::vars::Redactor::default();
        r.place(&secret);
        let out = r.redact(&text);
        let _ = r.redact_url(&format!("http://h/{text}?q={secret}&x={text}#{text}"));
        if secret.chars().count() >= crate::vars::MIN_MASK_CHARS {
            assert!(
                out.contains(crate::vars::MASK),
                "{secret:?} in {text:?} → {out:?}"
            );
        }
    }
}

/// F3. 같은 origin 의 303 으로 GET 이 될 때 사람이 적은 본문 머리(`Content-Length` · `Content-Type`)를 뗀다 — 남기면 서버가
/// 본문을 기다려 시한까지 멈췄다(리뷰어 PoC).
#[tokio::test]
async fn a_303_also_drops_the_body_headers() {
    let a = Server::start(|raw| {
        Some(if raw.starts_with("PUT /save") {
            reply("303 See Other", &[("Location", "/done")], b"")
        } else {
            reply("200 OK", &[], b"done")
        })
    })
    .await;
    let f = Fixture::new();
    let text = format!(
        "PUT http://{}/save\nContent-Type: text/plain\nContent-Length: 7\nX-Keep: 1\n\npayload\n",
        a.addr
    );
    let path = f.write("see2.http", &text);
    let mut params = f.send_params(&path, &text, 1, None);
    params["timeoutSecs"] = json!(5);
    let r = f.window().ok("http.send", params).await;
    assert_eq!(r["body"], "done");
    let second = a.requests()[1].to_lowercase();
    assert!(second.starts_with("get /done "), "{second}");
    assert!(
        !second.contains("content-length") && !second.contains("content-type"),
        "{second}"
    );
    assert!(second.contains("x-keep: 1"), "other headers stay: {second}");
}

/// F4. 보이는 URL(풍선 · 패널)에는 양방향 제어 · 제어 · 0폭 글자가 그대로 나오지 않는다 — `%XX` 로.
#[tokio::test]
async fn the_shown_url_carries_no_bidi_or_control_characters() {
    let f = Fixture::new();
    let text = "GET https://good.example\u{202e}moc.live\u{202c}@evil.test/x\u{200b}y\n";
    let path = f.write("bidi.http", text);
    let r = f
        .window()
        .ok("http.resolve", f.send_params(&path, text, 1, None))
        .await;
    let url = r["url"].as_str().unwrap();
    assert_eq!(
        url,
        "https://good.example%E2%80%AEmoc.live%E2%80%AC@evil.test/x%E2%80%8By"
    );
}

/// F5. 따를지는 따라간 단계의 본문으로 판정한다 — POST 의 302 는 GET · 본문 없음이라 다른 origin 으로도 간다(B 는 본문 없이 받음).
#[tokio::test]
async fn a_post_302_to_another_origin_goes_on_as_a_bodiless_get() {
    let b = landing().await;
    let to = format!("http://{}/land", b.addr);
    let a = Server::start(move |_| Some(reply("302 Found", &[("Location", &to)], b""))).await;
    let f = Fixture::new();
    environments(&f, a.addr);
    let text = format!("POST http://{}/form\n\nbody={{{{token}}}}\n", a.addr);
    let path = f.write("post.http", &text);
    let r = f
        .window()
        .ok("http.send", f.send_params(&path, &text, 1, Some("dev")))
        .await;
    assert_eq!(r["redirectStopped"], Value::Null);
    assert_eq!(r["body"], "landed");
    let landed = b.requests();
    assert_eq!(landed.len(), 1);
    assert!(landed[0].starts_with("GET /land "), "{}", landed[0]);
    assert!(
        !landed[0].contains("body=") && !landed[0].contains(SECRET),
        "{}",
        landed[0]
    );
}

/// F5 · R1. 짧은 개인 값은 파일 변수를 거쳐 넣어도 보이는 URL 에서 가리고, 같은 origin 리다이렉트의 URL 에 통째로 이어진 쿼리 값 ·
/// 경로 조각도 가린다(일부만 같은 칸은 둔다).
#[tokio::test]
async fn short_secrets_through_file_variables_and_redirects_are_masked() {
    let server = Server::start(|raw| {
        Some(if raw.starts_with("GET /x?") {
            reply(
                "301 Moved Permanently",
                &[("Location", "/x/dev1/?p=dev1&q=dev1x")],
                b"",
            )
        } else {
            reply("200 OK", &[], b"ok dev1")
        })
    })
    .await;
    let f = Fixture::new();
    f.write("http-client.env.json", r#"{"dev": {}}"#);
    f.write(
        "http-client.private.env.json",
        r#"{"dev": {"pin": "dev1"}}"#,
    );
    let text = format!(
        "@base = http://{}/x?p={{{{pin}}}}\n\n###\nGET {{{{base}}}}\n",
        server.addr
    );
    let path = f.write("fv.http", &text);
    let m = crate::vars::MASK;
    let mut c = f.window();
    let r = c
        .ok("http.resolve", f.send_params(&path, &text, 4, Some("dev")))
        .await;
    assert_eq!(r["url"], json!(format!("http://{}/x?p={m}", server.addr)));
    let r = c
        .ok("http.send", f.send_params(&path, &text, 4, Some("dev")))
        .await;
    assert_eq!(r["url"], json!(format!("http://{}/x?p={m}", server.addr)));
    assert_eq!(
        r["redirects"][0]["url"],
        json!(format!("http://{}/x/{m}/?p={m}&q=dev1x", server.addr))
    );
    assert_eq!(r["finalUrl"], r["redirects"][0]["url"]);
    assert_eq!(r["body"], "ok dev1", "short values stay in other text");
}

/// F5. 6글자 경계: 5글자는 다른 글에서 가리지 않고 경고 목록에 들고, 6글자는 가리고 목록에 들지 않는다.
#[tokio::test]
async fn the_six_character_boundary() {
    let m = crate::vars::MASK;
    let mut r = crate::vars::Redactor::default();
    r.add("abcde");
    r.add("uvwxyz");
    assert_eq!(r.redact("abcde uvwxyz"), format!("abcde {m}"));

    let f = Fixture::new();
    f.write("http-client.env.json", r#"{"dev": {}}"#);
    f.write(
        "http-client.private.env.json",
        r#"{"dev": {"five": "abcde", "six": "uvwxyz"}}"#,
    );
    let path = f.write("b.http", "GET http://x\n");
    let r = f
        .window()
        .ok(
            "http.environments",
            json!({ "projectId": f.project, "path": path.display().to_string() }),
        )
        .await;
    assert_eq!(r["shortSecrets"], json!(["five"]));
}
