//! 저장한 서버에 보내는 명령(24-ssh-commands-plan.md 「승인」). 서버는 가짜다 — 진짜 sshd 는 `pw-link` · `pw-remote` 의 시험이 본다.

use pw_core::BoxFuture;
use pw_core::registry::plan::{
    APPROVAL_KEY, APPROVAL_REQUIRED, ApprovalRequired, Remember, ToolPlan,
};
use pw_core::registry::run_seen::{SeenBy, SeenPlace};
use tokio_util::sync::CancellationToken;

use super::super::confirm::{RunConfirmRequired, code::CONFIRM_REQUIRED};
use super::super::exec_tool::RunToolStarted;
use super::super::ssh::{
    RunPhase, RunRemoteReason, SshAgentRule, SshCommand, SshCommands, SshDestination, SshEnd,
    SshEvent, SshSink,
};
use super::*;

/// 사람의 설정과 원격을 흉내 낸다.
#[derive(Clone)]
struct Server {
    address: String,
    production: bool,
    /// `None` 이면 에이전트에게 열지 않았다.
    rule: Option<SshAgentRule>,
}

#[derive(Default)]
struct Servers {
    list: Mutex<BTreeMap<String, Server>>,
    sent: Mutex<Vec<(String, SshCommand)>>,
    /// 끝나지 않는다 — 취소되면 멈춘다.
    hang: std::sync::atomic::AtomicBool,
    /// `connected` 를 알릴 때까지 연결을 기다린다.
    connecting: std::sync::atomic::AtomicBool,
    connected: tokio::sync::Notify,
    cancelled: AtomicUsize,
    end: Mutex<Option<SshEnd>>,
}

struct Shared(Arc<Servers>);
struct Resolved {
    name: String,
    server: Server,
    all: Arc<Servers>,
}

impl SshCommands for Shared {
    fn resolve(&self, host: &str) -> Result<Arc<dyn SshDestination>, RpcError> {
        let server = lock(&self.0.list)
            .get(host)
            .cloned()
            .ok_or_else(|| RpcError::invalid_params("no saved server"))?;
        Ok(Arc::new(Resolved {
            name: host.to_owned(),
            server,
            all: Arc::clone(&self.0),
        }))
    }

    fn agent_hosts(&self) -> Result<Vec<String>, RpcError> {
        Ok(lock(&self.0.list)
            .iter()
            .filter(|(_, s)| s.rule.is_some() && !s.production)
            .map(|(name, _)| name.clone())
            .collect())
    }
}

impl SshDestination for Resolved {
    fn name(&self) -> &str {
        &self.name
    }
    fn address(&self) -> &str {
        &self.server.address
    }
    fn fingerprint(&self) -> &str {
        &self.server.address
    }
    fn production(&self) -> bool {
        self.server.production
    }
    fn agent_rule(&self) -> Result<SshAgentRule, RpcError> {
        match self.server.rule {
            Some(rule) if !self.server.production => Ok(rule),
            _ => Err(RpcError::new(code::PERMISSION_DENIED, "closed to agents")),
        }
    }
    fn check(&self, command: &SshCommand) -> Result<(), String> {
        if command.script.contains("too big") {
            return Err("too large".into());
        }
        Ok(())
    }
    fn run(
        &self,
        command: SshCommand,
        cancel: CancellationToken,
        mut output: SshSink,
    ) -> BoxFuture<'static, SshEnd> {
        let all = Arc::clone(&self.all);
        lock(&all.sent).push((self.server.address.clone(), command));
        Box::pin(async move {
            if all.connecting.load(Ordering::SeqCst) {
                let limit = Duration::from_secs(60);
                output(SshEvent::Phase(Some(RunPhase::connecting(
                    Duration::ZERO,
                    limit,
                ))));
                tokio::select! {
                    () = cancel.cancelled() => return SshEnd::NotStarted,
                    () = all.connected.notified() => output(SshEvent::Phase(None)),
                }
            }
            for (stderr, text) in [
                (false, "out hunter2-"),
                (false, "token\n"),
                (true, "err 한글\n"),
            ] {
                output(SshEvent::Output {
                    stderr,
                    bytes: text.as_bytes(),
                });
            }
            if all.hang.load(Ordering::SeqCst) {
                cancel.cancelled().await;
                all.cancelled.fetch_add(1, Ordering::SeqCst);
                return SshEnd::Stopped {
                    timed_out: false,
                    confirmed: false,
                };
            }
            lock(&all.end).clone().unwrap_or(SshEnd::Exited { code: 3 })
        })
    }
}

const CONFIG: &str = "name = \"Disk\"\ntype = \"ssh\"\nhost = \"box\"\nscript = 'df -h \"$1\"'\nargs = [\"/var lib\"]";

fn setup() -> (Fixture, Arc<Servers>) {
    let f = Fixture::fake(RunLimits::default());
    let servers = Arc::new(Servers::default());
    f.runs.attach_ssh(Arc::new(Shared(Arc::clone(&servers))));
    set(&servers, "box", |_| {});
    f.config(&f.root.clone(), "disk", CONFIG);
    (f, servers)
}

fn set(servers: &Servers, name: &str, change: impl FnOnce(&mut Server)) {
    let mut list = lock(&servers.list);
    let server = list.entry(name.to_owned()).or_insert_with(|| Server {
        address: format!("dev@{name}:22"),
        production: false,
        rule: Some(SshAgentRule::Ask),
    });
    change(server);
}

fn rule(servers: &Servers, rule: SshAgentRule) {
    set(servers, "box", |s| s.rule = Some(rule));
}

/// 에이전트의 두 길.
const PATHS: [&str; 2] = ["run.tool.start", "run.tool.sshRun"];

fn params(f: &Fixture, method: &str) -> Value {
    if method == "run.tool.start" {
        json!({"projectId": f.project, "configId": "disk"})
    } else {
        json!({"projectId": f.project, "host": "box", "script": "df -h \"$1\"", "args": ["/var lib"]})
    }
}

/// 승인 표 없이 부른 답: 묻는 계획.
async fn asked(c: &mut Client, method: &str, params: &Value) -> Result<ToolPlan, RpcError> {
    let error = c
        .call_once(method, params.clone())
        .await
        .outcome
        .expect_err("ran without a ticket");
    if error.code != APPROVAL_REQUIRED {
        return Err(error);
    }
    let required: ApprovalRequired = serde_json::from_value(error.data.unwrap()).unwrap();
    Ok(required.plan)
}

/// `hash` 를 승인받은 것으로 다시 부른다.
async fn approved(
    c: &mut Client,
    method: &str,
    params: &Value,
    hash: &str,
) -> Result<RunToolStarted, RpcError> {
    let mut params = params.clone();
    params[APPROVAL_KEY] = json!({ "hash": hash });
    c.call_once(method, params)
        .await
        .outcome
        .map(|v| serde_json::from_value(v).unwrap())
}

/// 사람이 창에서 이 계획을 보고 허용한 것처럼 기록한다(`mcp.approval.answer` 가 하는 일).
fn person_saw(f: &Fixture, plan: &ToolPlan) {
    let by = SeenBy::window(
        &ConnectionScope::Project(f.project.clone()),
        &f.project,
        SeenPlace::Run,
    )
    .unwrap();
    let seen: Vec<_> = plan
        .seen
        .iter()
        .map(|s| {
            (
                s.key.clone(),
                pw_core::registry::run_seen::SeenHash::parse(&s.hash).unwrap(),
            )
        })
        .collect();
    assert_eq!(seen.len(), 1);
    f.projects.record_run_seen(&by, &seen).unwrap();
}

/// 네 방식의 표: (사람이 본 저장한 명령, 본 적 없는 저장한 명령, 새 명령)이 묻지 않고 지나는가 · 세션 허용을 고를 수 있는가.
#[tokio::test(flavor = "multi_thread")]
async fn the_four_rules_ask_as_the_table_says() {
    use SshAgentRule::{Ask, Never, Saved, Session};
    for (chosen, seen_auto, unseen_auto, new_auto, session) in [
        (Ask, false, false, false, false),
        (Saved, true, false, false, false),
        (Session, false, false, false, true),
        (Never, true, true, true, false),
    ] {
        let (f, servers) = setup();
        rule(&servers, chosen);
        let mut c = f.client_in(ConnectionScope::Agent);
        let mut keys = Vec::new();
        for (method, want) in PATHS.into_iter().zip([unseen_auto, new_auto]) {
            let plan = asked(&mut c, method, &params(&f, method)).await.unwrap();
            assert_eq!(plan.rules.policy_auto, want, "{chosen:?} {method}");
            assert!(!plan.rules.auto_approve, "auto_approve never reaches ssh");
            assert_eq!(plan.tier, Tier::Exec);
            keys.push(plan.rules.remember.clone());
            if method == "run.tool.start" {
                person_saw(&f, &plan);
            }
        }
        // 세션 허용은 두 길이 같은 열쇠다.
        assert_eq!(keys[0], keys[1]);
        assert_eq!(
            matches!(keys[0], Remember::Server { .. }),
            session,
            "{chosen:?}"
        );
        assert_eq!(keys[0] == Remember::Never, !session, "{chosen:?}");
        let start = params(&f, PATHS[0]);
        let plan = asked(&mut c, PATHS[0], &start).await.unwrap();
        assert_eq!(plan.rules.policy_auto, seen_auto, "{chosen:?} seen");
        assert!(lock(&servers.sent).is_empty());
    }
}

/// 운영 서버와 열지 않은 서버는 어느 방식이든 묻지 않고 거절한다. 목록에도 없다.
#[tokio::test(flavor = "multi_thread")]
async fn production_and_closed_servers_refuse_agents_under_every_rule() {
    use SshAgentRule::{Ask, Never, Saved, Session};
    let (f, servers) = setup();
    let mut c = f.client_in(ConnectionScope::Agent);
    let hosts = json!({"projectId": f.project});
    let listed: Value = c.ok("run.tool.sshHosts", hosts.clone()).await;
    assert_eq!(listed, json!({"hosts": [{"name": "box"}]}), "names only");
    // 사람이 본 구성이어도 막는다.
    let plan = asked(&mut c, PATHS[0], &params(&f, PATHS[0]))
        .await
        .unwrap();
    person_saw(&f, &plan);
    for (production, chosen) in [
        (true, Some(Ask)),
        (true, Some(Saved)),
        (true, Some(Session)),
        (true, Some(Never)),
        (false, None),
    ] {
        set(&servers, "box", |s| {
            s.production = production;
            s.rule = chosen;
        });
        for method in PATHS {
            let e = asked(&mut c, method, &params(&f, method))
                .await
                .unwrap_err();
            assert_eq!(e.code, code::PERMISSION_DENIED, "{chosen:?} {method}");
        }
        let listed: Value = c.ok("run.tool.sshHosts", hosts.clone()).await;
        assert_eq!(listed, json!({"hosts": []}));
    }
    assert!(lock(&servers.sent).is_empty());
}

/// 본 내용의 지문: 스크립트 · 인자 · 서버 · 시간 제한 · 환경 변수 · 실제 주소 가운데 하나만 달라도 `saved` 가 다시 묻는다.
#[tokio::test(flavor = "multi_thread")]
async fn any_change_to_what_the_person_saw_is_asked_again() {
    let (f, servers) = setup();
    rule(&servers, SshAgentRule::Saved);
    set(&servers, "other", |s| {
        s.address = "dev@box:22".into();
        s.rule = Some(SshAgentRule::Saved);
    });
    let root = f.root.clone();
    let mut c = f.client_in(ConnectionScope::Agent);
    let start = params(&f, PATHS[0]);
    let plan = asked(&mut c, PATHS[0], &start).await.unwrap();
    person_saw(&f, &plan);
    for changed in [
        CONFIG.replace("df -h", "df -k"),
        CONFIG.replace("/var lib", "/var"),
        CONFIG.replace("host = \"box\"", "host = \"other\""),
        format!("{CONFIG}\ntimeout = \"61s\""),
        format!("{CONFIG}\nenv = {{ A = \"1\" }}"),
    ] {
        f.config(&root, "disk", &changed);
        let plan = asked(&mut c, PATHS[0], &start).await.unwrap();
        assert!(!plan.rules.policy_auto, "{changed}");
    }
    f.config(&root, "disk", CONFIG);
    assert!(
        asked(&mut c, PATHS[0], &start)
            .await
            .unwrap()
            .rules
            .policy_auto
    );
    set(&servers, "box", |s| s.address = "dev@10.0.0.9:22".into());
    assert!(
        !asked(&mut c, PATHS[0], &start)
            .await
            .unwrap()
            .rules
            .policy_auto
    );
}

/// 승인한 뒤 실행하기 전에 파일 · 주소 · 승인 방식 · 운영 표시가 바뀌면 보내지 않는다.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_sent_when_something_changed_after_the_approval() {
    let (f, servers) = setup();
    let root = f.root.clone();
    let mut c = f.client_in(ConnectionScope::Agent);
    for method in PATHS {
        let input = params(&f, method);
        type Change<'a> = Box<dyn Fn(bool) + 'a>;
        let mut changes: Vec<Change<'_>> = vec![
            Box::new(|on| {
                let to = if on {
                    "evil@elsewhere:22"
                } else {
                    "dev@box:22"
                };
                set(&servers, "box", |s| s.address = to.into());
            }),
            Box::new(|on| {
                let to = if on {
                    SshAgentRule::Session
                } else {
                    SshAgentRule::Ask
                };
                rule(&servers, to);
            }),
            Box::new(|on| set(&servers, "box", |s| s.production = on)),
        ];
        if method == PATHS[0] {
            changes.push(Box::new(|on| {
                let text = if on {
                    CONFIG.replace("df -h", "rm -rf")
                } else {
                    CONFIG.into()
                };
                f.config(&root, "disk", &text);
            }));
        }
        for (i, change) in changes.iter().enumerate() {
            let plan = asked(&mut c, method, &input).await.unwrap();
            change(true);
            let e = approved(&mut c, method, &input, &plan.hash)
                .await
                .unwrap_err();
            assert!(
                e.code == APPROVAL_REQUIRED || e.code == code::PERMISSION_DENIED,
                "{method} {i}: {e:?}"
            );
            assert!(lock(&servers.sent).is_empty(), "{method} {i}");
            change(false);
        }
        let plan = asked(&mut c, method, &input).await.unwrap();
        approved(&mut c, method, &input, &plan.hash).await.unwrap();
        assert_eq!(std::mem::take(&mut *lock(&servers.sent)).len(), 1);
    }
}

/// 보낸 것은 구성의 글 그대로이고 이 컴퓨터에서는 아무것도 띄우지 않는다. 사람에게 보인 계획에 서버 · 주소 · 스크립트 전체 · 인자가 있다.
/// 에이전트가 받는 출력은 비밀을 가렸고, 스트림이 따로다.
#[tokio::test(flavor = "multi_thread")]
async fn an_approved_command_is_sent_as_written_and_its_secrets_are_masked() {
    let (f, servers) = setup();
    f.config(
        &f.root.clone(),
        "disk",
        &format!("{CONFIG}\nenv = {{ API_TOKEN = \"hunter2-token\" }}"),
    );
    let mut c = f.client_in(ConnectionScope::Agent);
    let start = params(&f, PATHS[0]);
    let plan = asked(&mut c, PATHS[0], &start).await.unwrap();
    let shown = serde_json::to_string(&plan.changes).unwrap();
    for want in ["box", "dev@box:22", "df -h", "/var lib", "API_TOKEN"] {
        assert!(shown.contains(want), "{want}: {shown}");
    }
    assert!(!shown.contains("hunter2"), "{shown}");
    assert!(!plan.summary.contains("df -h"), "{}", plan.summary);
    let done = approved(&mut c, PATHS[0], &start, &plan.hash)
        .await
        .unwrap();
    let (to, sent) = lock(&servers.sent)[0].clone();
    assert_eq!(to, "dev@box:22");
    assert_eq!(sent.script, "df -h \"$1\"");
    assert_eq!(sent.args, ["/var lib"]);
    assert_eq!(sent.env["API_TOKEN"], "hunter2-token");
    assert_eq!(sent.timeout, Duration::from_secs(60));
    assert_eq!(f.fake_launcher().calls(), 0, "nothing runs on this machine");
    let out = done.ssh.unwrap();
    assert!(out.finished);
    assert!(out.stdout.text.starts_with("out ") && !out.stdout.text.contains("hunter2"));
    assert_eq!(out.stderr.text, "err 한글\n");
    assert_eq!(done.run.exit.unwrap().code, Some(3));
    assert_eq!(done.run.kind, "ssh");
    assert!(done.audit.starts_with("ssh host=\"box\""), "{}", done.audit);
    for secret in ["hunter2", "df -h", "dev@box"] {
        assert!(!done.audit.contains(secret), "{}", done.audit);
    }
}

/// 보낼 수 없는 것은 사람에게 묻지 않는다. 신뢰하지 않은 프로젝트 · 창의 연결 · 붙이지 않은 Host 도 받지 않는다.
#[tokio::test(flavor = "multi_thread")]
async fn what_cannot_be_sent_is_refused_before_asking() {
    let (f, servers) = setup();
    let mut c = f.client_in(ConnectionScope::Agent);
    let mut big = params(&f, PATHS[1]);
    big["script"] = json!("too big");
    assert_eq!(
        asked(&mut c, PATHS[1], &big).await.unwrap_err().code,
        code::INVALID_PARAMS
    );
    for secs in [0, 3601] {
        let mut late = params(&f, PATHS[1]);
        late["timeoutSecs"] = json!(secs);
        assert_eq!(
            asked(&mut c, PATHS[1], &late).await.unwrap_err().code,
            code::INVALID_PARAMS
        );
    }
    let (stranger, root) = f.project("stranger", false);
    f.config(&root, "disk", CONFIG);
    for method in PATHS {
        let mut input = params(&f, method);
        input["projectId"] = json!(stranger);
        assert_eq!(
            asked(&mut c, method, &input).await.unwrap_err().code,
            code::PERMISSION_DENIED
        );
        let mut window = f.client();
        let input = params(&f, method);
        assert_eq!(
            asked(&mut window, method, &input).await.unwrap_err().code,
            code::PERMISSION_DENIED
        );
    }
    let bare = Fixture::fake(RunLimits::default());
    bare.config(&bare.root.clone(), "disk", CONFIG);
    let mut c = bare.client_in(ConnectionScope::Agent);
    for method in PATHS {
        let e = asked(&mut c, method, &params(&bare, method))
            .await
            .unwrap_err();
        assert!(
            format!("{e:?}").contains("cannot run in this Pitwall host"),
            "{e:?}"
        );
    }
    assert!(lock(&servers.sent).is_empty());
}

/// 사람이 띄운 실행을 에이전트가 다시 띄우면 「확인 없이」 서버라도 묻는다. `ssh_run` 이 띄운 것은 다시 띄울 구성이 없다.
#[tokio::test(flavor = "multi_thread")]
async fn restarting_a_persons_command_is_always_asked() {
    let (f, servers) = setup();
    rule(&servers, SshAgentRule::Never);
    let run = f.start("disk");
    let mut c = f.client_in(ConnectionScope::Agent);
    let restart = json!({"projectId": f.project, "runId": run.run_id});
    let plan = asked(&mut c, "run.tool.restart", &restart).await.unwrap();
    assert!(!plan.rules.policy_auto);
    assert_eq!(plan.rules.remember, Remember::Never);
    let input = params(&f, PATHS[1]);
    let plan = asked(&mut c, PATHS[1], &input).await.unwrap();
    let own = approved(&mut c, PATHS[1], &input, &plan.hash)
        .await
        .unwrap();
    let restart = json!({"projectId": f.project, "runId": own.run.run_id});
    let e = asked(&mut c, "run.tool.restart", &restart)
        .await
        .unwrap_err();
    assert_eq!(e.code, code::INVALID_PARAMS);
}

/// 창: 처음에는 서버와 주소를 보이고 확인을 받는다. 운영 서버는 한 번 본 뒤에도 매번 확인한다.
#[tokio::test(flavor = "multi_thread")]
async fn a_person_confirms_once_and_every_time_on_production() {
    let (f, servers) = setup();
    let mut c = f.client();
    let start = json!({"projectId": f.project, "configId": "disk"});
    let confirm = |e: RpcError| -> RunConfirmRequired {
        assert_eq!(e.code, CONFIRM_REQUIRED, "{e:?}");
        serde_json::from_value(e.data.unwrap()).unwrap()
    };
    let first = confirm(
        c.call_once("run.start", start.clone())
            .await
            .outcome
            .unwrap_err(),
    );
    let ssh = first.shown.ssh.unwrap();
    assert_eq!(
        (ssh.host.as_str(), ssh.address.as_str()),
        ("box", "dev@box:22")
    );
    assert_eq!((ssh.production, ssh.timeout_secs), (false, 60));
    assert_eq!(ssh.args, ["/var lib"]);
    let mut again = start.clone();
    again["confirmed"] = json!(first.hash);
    c.call_once("run.start", again.clone())
        .await
        .outcome
        .unwrap();
    c.call_once("run.start", start.clone())
        .await
        .outcome
        .unwrap();
    assert_eq!(lock(&servers.sent).len(), 2);
    set(&servers, "box", |s| s.production = true);
    for _ in 0..2 {
        let ask = confirm(
            c.call_once("run.start", start.clone())
                .await
                .outcome
                .unwrap_err(),
        );
        assert!(ask.shown.ssh.unwrap().production);
        c.call_once("run.start", again.clone())
            .await
            .outcome
            .unwrap();
    }
    assert_eq!(lock(&servers.sent).len(), 4);
    assert_eq!(f.fake_launcher().calls(), 0);
}

/// 오래 걸리면 실행 번호를 돌려주고 명령은 계속 돈다. 중지하면 원격을 멈추고, 확인하지 못한 것을 적는다.
#[tokio::test(start_paused = true)]
async fn a_long_command_goes_on_after_the_call_returns() {
    let (f, servers) = setup();
    servers.hang.store(true, Ordering::SeqCst);
    let mut c = f.client_in(ConnectionScope::Agent);
    let input = params(&f, PATHS[1]);
    let plan = asked(&mut c, PATHS[1], &input).await.unwrap();
    let mut with = input.clone();
    with[APPROVAL_KEY] = json!({ "hash": plan.hash });
    let id = c.request(PATHS[1], with);
    while !c.responses.iter().any(|r| r.id == Id::Number(id)) {
        c.receive(Duration::from_secs(120)).await;
    }
    let started: RunToolStarted = c.responses.remove(0).result_as().unwrap();
    assert!(!started.ssh.unwrap().finished);
    assert_eq!(servers.cancelled.load(Ordering::SeqCst), 0);
    let exit = f
        .runs
        .stop_and_wait(&f.project, &started.run.run_id)
        .await
        .unwrap();
    let remote = exit.remote.unwrap();
    assert_eq!(
        (remote.reason, remote.may_still_run),
        (RunRemoteReason::Stopped, true)
    );
    assert_eq!(exit.code, None);
}

/// 기다리던 호출이 버려지면(취소 · 끊김) 원격 명령도 끝낸다.
#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_call_stops_the_remote_command() {
    let (f, servers) = setup();
    servers.hang.store(true, Ordering::SeqCst);
    let mut c = f.client_in(ConnectionScope::Agent);
    let input = params(&f, PATHS[1]);
    let plan = asked(&mut c, PATHS[1], &input).await.unwrap();
    let mut with = input.clone();
    with[APPROVAL_KEY] = json!({ "hash": plan.hash });
    c.request(PATHS[1], with);
    let until = |what: &'static str, done: Box<dyn Fn() -> bool>| async move {
        let since = Instant::now();
        while !done() {
            assert!(since.elapsed() < Duration::from_secs(20), "{what}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let s = Arc::clone(&servers);
    until("sent", Box::new(move || !lock(&s.sent).is_empty())).await;
    drop(c);
    let s = Arc::clone(&servers);
    until(
        "stopped",
        Box::new(move || s.cancelled.load(Ordering::SeqCst) == 1),
    )
    .await;
}

/// 연결 실패는 원격의 실패와 다르게 적고, 기록을 다시 읽어도 남는다.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_connection_is_recorded_as_one() {
    let (f, servers) = setup();
    let state = f.tmp.path().join("state");
    f.runs
        .attach_history(&state, HistoryLimits::default(), || HistorySettings {
            enabled: true,
            logs: true,
        });
    *lock(&servers.end) = Some(SshEnd::NotConnected {
        message: "ssh: connect to host box port 22: refused".into(),
        timed_out: None,
    });
    let run = f.start("disk");
    let exit = f.runs.find(&f.project, &run.run_id).unwrap().exited().await;
    assert_eq!(exit.remote.unwrap().reason, RunRemoteReason::NotConnected);
    let mut c = f.client();
    let since = Instant::now();
    loop {
        let page: Value = c
            .ok("run.history.list", json!({"projectId": f.project}))
            .await;
        let row = &page["entries"][0];
        if row["exit"]["remote"]["reason"] == "notConnected" {
            assert_eq!(row["configType"], "ssh");
            break;
        }
        assert!(since.elapsed() < Duration::from_secs(20), "{page}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// 연결을 기다리는 동안은 그렇게 알리고, 연결되면 지운다. 그 사이에 멈추면 돌지 않은 것이다.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_says_that_it_still_connects() {
    let (f, servers) = setup();
    servers.connecting.store(true, Ordering::SeqCst);
    let mut events = f
        .bus
        .subscribe(Filter::all().topics([TOPIC_PHASE, TOPIC_STARTED]));
    let mut told = async |connecting: bool| {
        let wait = async {
            loop {
                let Some(Received::Event(event)) = events.recv().await else {
                    panic!("no event");
                };
                let info: RunInfo = serde_json::from_value(event.payload.clone()).unwrap();
                if info.phase.is_some() == connecting {
                    break info;
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(20), wait)
            .await
            .unwrap()
    };
    let first = f.start("disk");
    let info = told(true).await;
    let phase = info.phase.unwrap();
    assert_eq!(
        (info.state, phase.kind, phase.limit_secs),
        (RunState::Running, RunPhaseKind::Connecting, Some(60))
    );
    servers.connected.notify_one();
    let run = f.runs.find(&f.project, &first.run_id).unwrap();
    assert_eq!(run.exited().await.code, Some(3));
    assert_eq!(run.info().phase, None);

    let second = f.start("disk");
    let exit = f
        .runs
        .stop_and_wait(&f.project, &second.run_id)
        .await
        .unwrap();
    let end = exit.remote.unwrap();
    assert_eq!(
        (end.reason, end.may_still_run, end.started),
        (RunRemoteReason::Stopped, false, Some(false))
    );
}

/// 0.5.1 이 읽는 칸(`reason` · `mayStillRun`)은 그대로이고 새 칸은 지나칠 수 있다. 0.5.1 이 적은 기록도 읽는다.
#[test]
fn ends_can_be_read_by_the_version_before_and_the_other_way() {
    use super::super::RunRemoteEnd;
    /// 0.5.1 의 모양.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Before {
        reason: RunRemoteReason,
        may_still_run: bool,
    }
    let new = RunRemoteEnd {
        reason: RunRemoteReason::NotConnected,
        may_still_run: false,
        started: Some(false),
        connect_timed_out: true,
    };
    let text = serde_json::to_string(&new).unwrap();
    let old: Before = serde_json::from_str(&text).unwrap();
    assert_eq!((old.reason, old.may_still_run), (new.reason, false));
    let read: RunRemoteEnd =
        serde_json::from_str("{\"reason\":\"stopped\",\"mayStillRun\":true}").unwrap();
    assert_eq!((read.started, read.connect_timed_out), (None, false));
}

/// 뜻이 없는 칸과 사슬은 쓸 수 없는 구성이다. 서버 이름은 옵션처럼 보일 수 없고, 구성에서 승인 방식 · 운영 표시를 줄 수 없다.
#[test]
fn ssh_configurations_take_only_what_applies_to_them() {
    use crate::config::{RunConfig, graph, validate};
    let root = tempfile::tempdir().unwrap();
    let base = json!({"name": "x", "type": "ssh", "host": "box", "script": "true"});
    let with = |key: &str, value: Value| {
        let mut v = base.clone();
        v[key] = value;
        serde_json::from_value::<RunConfig>(v).unwrap()
    };
    validate(&with("timeout", json!("1h")), root.path()).unwrap();
    for (key, value) in [
        ("host", json!("-oProxyCommand=id")),
        ("host", json!(" ")),
        ("host", json!("a\nb")),
        ("script", json!("\n")),
        ("timeout", json!("2h")),
        ("timeout", json!("0s")),
        ("timeout", json!("soon")),
        ("cwd", json!("web")),
        ("before", json!(["y"])),
        ("ready", json!({"port": 80})),
        ("debug", json!({"adapter": "node"})),
    ] {
        assert!(
            validate(&with(key, value.clone()), root.path()).is_err(),
            "{key} {value}"
        );
    }
    // 모르는 칸으로만 남고 뜻이 없다.
    let plain = with("timeout", json!(null));
    for (key, value) in [
        ("agent_approval", json!("never")),
        ("production", json!(false)),
        ("agent", json!(true)),
    ] {
        assert_eq!(with(key, value).canonical(), plain.canonical());
    }
    let seq: RunConfig =
        serde_json::from_value(json!({"name": "s", "type": "compound", "configs": ["x"]})).unwrap();
    let configs = BTreeMap::from([("x".to_owned(), plain), ("s".to_owned(), seq)]);
    let broken = graph::check(&configs, &Default::default());
    assert!(broken["s"].contains("over ssh"), "{broken:?}");
    assert!(!broken.contains_key("x"));
}
