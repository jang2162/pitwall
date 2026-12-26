//! 실제 PTY 와 셸(`/bin/sh`)로 RPC 세션 전체를 본다. 환경은 가짜 로그인 셸(로캘 변수를 지우고 — launchd 로 띄운 GUI 앱처럼 —
//! `PATH` · `SHELL=/bin/sh` · 임시 `HOME` · 앱을 띄운 터미널의 것처럼 남은 `TERM_PROGRAM_VERSION` 을 정하고 받은 스크립트를 돌리는
//! sh 스크립트)에서 온다 — 사람의 셸 시작 파일은 돌지 않는다.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pw_core::bus::{DEFAULT_CAPACITY, EventBus, Scope};
use pw_core::config::{AppPaths, ConfigSource, ConfigStore};
use pw_core::registry::{NewProject, Registry as Projects};
use pw_rpc::protocol::{
    STREAM_CHUNK, STREAM_CREDIT, STREAM_END, StreamChunk, StreamEnd, StreamOpened, StreamOutcome,
};
use pw_rpc::{
    Caller, ConnectionScope, EventHub, Id, Outbound, Response, Role, Router, Session, code,
};
use pw_runtime::methods::RuntimeSource;
use pw_runtime::{Cancel, Layer, LoginShell, ProviderError, RuntimeEnv, RuntimeProvider};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedReceiver;

use super::*;
use crate::pty::{CREDIT_WINDOW, OUTPUT_BUFFER, OUTPUT_LIMIT};

const LOGIN_SHELL: &str = "unset LANG LC_ALL LC_CTYPE\nPATH=/usr/bin:/bin; export PATH\nSHELL=/bin/sh; export SHELL\nFROM_LOGIN_SHELL=yes; export FROM_LOGIN_SHELL\nTERM_PROGRAM_VERSION=9.9; export TERM_PROGRAM_VERSION\neval \"$4\"";
const HANGING: &str = "sleep 30";

struct Fixture {
    tmp: tempfile::TempDir,
    terminals: Arc<Terminals>,
    project: String,
    root: PathBuf,
    projects: Projects,
    bus: EventBus,
}

impl Fixture {
    fn new(settings: &str) -> Self {
        Self::with_login_shell(
            settings,
            LOGIN_SHELL,
            Duration::from_secs(5),
            pw_runtime::login_shell::TIMEOUT_COOLDOWN,
        )
    }

    /// `settings` 는 전역 `settings.toml` 내용, `login_shell` 은 가짜 로그인 셸의 본문.
    fn with_login_shell(
        settings: &str,
        login_shell: &str,
        timeout: Duration,
        cooldown: Duration,
    ) -> Self {
        Self::with_runtime(settings, login_shell, timeout, cooldown, None)
    }

    /// 디렉터리의 런타임 제공자(mise 등의 자리)를 붙인다.
    fn with_runtime(
        settings: &str,
        login_shell: &str,
        timeout: Duration,
        cooldown: Duration,
        provider: Option<Arc<dyn RuntimeProvider>>,
    ) -> Self {
        Self::build(
            settings,
            login_shell,
            timeout,
            cooldown,
            provider,
            Lifetime::Connection,
        )
    }

    /// 원격 Host 의 터미널(Host 수명 — 18-m7-plan M7-09 ②). 떼어진 터미널 상한은 `max_detached`. 프로젝트는 신뢰한다 — 미신뢰
    /// 프로젝트의 원격 터미널은 연결 수명이다.
    fn hosted(max_detached: usize) -> Self {
        let f = Self::build(
            "schema = 1\n",
            LOGIN_SHELL,
            Duration::from_secs(5),
            pw_runtime::login_shell::TIMEOUT_COOLDOWN,
            None,
            Lifetime::Host { max_detached },
        );
        f.projects.set_trust(&f.project, true).unwrap();
        f
    }

    fn build(
        settings: &str,
        login_shell: &str,
        timeout: Duration,
        cooldown: Duration,
        provider: Option<Arc<dyn RuntimeProvider>>,
        lifetime: Lifetime,
    ) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&tmp.path().join("app"));
        fs::create_dir_all(&paths.config).unwrap();
        fs::write(paths.config.join("settings.toml"), settings).unwrap();
        let bus = EventBus::new(DEFAULT_CAPACITY);
        let global = ConfigStore::open(ConfigSource::global(&paths), bus.clone(), Scope::Host);
        assert_eq!(global.fault(), None);
        let projects = Projects::new(paths, None, bus.clone());
        let home = tmp.path().join("home");
        fs::create_dir_all(&home).unwrap();
        let shell = tmp.path().join("fake-login-shell");
        fs::write(
            &shell,
            format!(
                "#!/bin/sh\nHOME='{}'; export HOME\n{login_shell}\n",
                home.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&shell, fs::Permissions::from_mode(0o755)).unwrap();
        let mut runtime =
            Runtime::new(LoginShell::new(Some(shell), timeout).with_cooldown(cooldown));
        if let Some(provider) = provider {
            runtime = runtime.with_provider(provider);
        }
        let terminals = Arc::new(Terminals::with_lifetime(Arc::new(runtime), lifetime));
        terminals.attach(HostParts {
            global,
            projects: projects.clone(),
        });
        let root = tmp.path().join("project");
        fs::create_dir_all(&root).unwrap();
        let project = projects
            .create(NewProject {
                root: root.clone(),
                ..NewProject::default()
            })
            .unwrap();
        let root = normalize(&root).unwrap();
        Self {
            tmp,
            terminals,
            project: project.id,
            root,
            projects,
            bus,
        }
    }

    /// 그 프로젝트의 창으로 연결한 클라이언트.
    fn client(&self) -> Client {
        self.client_in(ConnectionScope::Project(self.project.clone()))
    }

    fn client_in(&self, scope: ConnectionScope) -> Client {
        self.client_as(Role::Owner, scope)
    }

    fn client_as(&self, role: Role, scope: ConnectionScope) -> Client {
        let mut router = Router::new();
        methods::register(&mut router, Arc::clone(&self.terminals));
        let (session, rx) = Session::new(
            Arc::new(router),
            EventHub::new(),
            Caller {
                role,
                scope,
                window: None,
            },
        );
        Client {
            session,
            rx,
            next_id: 1,
            responses: Vec::new(),
            events: Vec::new(),
            others: Vec::new(),
            ended: Vec::new(),
        }
    }

    fn create_params(&self, cols: u16, rows: u16) -> Value {
        json!({ "projectId": self.project, "cols": cols, "rows": rows })
    }
}

struct Opened {
    stream: u64,
    terminal: TerminalId,
    pid: u32,
    shell: Vec<String>,
    cwd: String,
}

/// 세션의 클라이언트 쪽. 응답과 스트림 항목이 섞여 오므로 받는 대로 나눠 둔다.
struct Client {
    session: Session,
    rx: UnboundedReceiver<Outbound>,
    next_id: i64,
    responses: Vec<Response>,
    events: Vec<(u64, TerminalEvent)>,
    /// `TerminalEvent` 가 아닌 스트림 항목(`terminal.attach` 의 `attached`).
    others: Vec<(u64, Value)>,
    ended: Vec<StreamEnd>,
}

impl Client {
    fn request(&mut self, method: &str, params: Value) -> i64 {
        let id = self.next_id;
        self.next_id += 1;
        self.session
            .handle_value(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        id
    }

    fn credit(&self, stream: u64, credit: u32) {
        self.session.handle_value(json!({
            "jsonrpc": "2.0", "method": STREAM_CREDIT, "params": {"streamId": stream, "credit": credit}
        }));
    }

    /// 메시지 하나를 받아 나눠 둔다. `wait` 안에 오지 않으면 실패.
    async fn receive(&mut self, wait: Duration) {
        let message = tokio::time::timeout(wait, self.rx.recv())
            .await
            .expect("timed out waiting for a message")
            .expect("session closed");
        match message {
            Outbound::Response(r) => self.responses.push(r),
            Outbound::Notification(n) if n.method == STREAM_CHUNK => {
                let chunk: StreamChunk = n.params_as().unwrap();
                match serde_json::from_value(chunk.data.clone()) {
                    Ok(event) => self.events.push((chunk.stream_id, event)),
                    Err(_) => self.others.push((chunk.stream_id, chunk.data)),
                }
            }
            Outbound::Notification(n) if n.method == STREAM_END => {
                self.ended.push(n.params_as().unwrap());
            }
            Outbound::Notification(n) => panic!("unexpected notification {}", n.method),
        }
    }

    async fn response(&mut self, id: i64) -> Response {
        loop {
            if let Some(i) = self.responses.iter().position(|r| r.id == Id::Number(id)) {
                return self.responses.remove(i);
            }
            self.receive(Duration::from_secs(10)).await;
        }
    }

    async fn call(&mut self, method: &str, params: Value) -> Response {
        let id = self.request(method, params);
        self.response(id).await
    }

    /// 다음 스트림 항목(그 스트림의 것만).
    async fn next_event(&mut self, stream: u64) -> TerminalEvent {
        loop {
            if let Some(i) = self.events.iter().position(|(s, _)| *s == stream) {
                return self.events.remove(i).1;
            }
            // 끝난 스트림(셸을 띄우지 못함 등)에는 더 올 항목이 없다 — 시간을 넘길 때까지 기다리지 않고 그 종료를 보인다.
            if let Some(end) = self.ended.iter().find(|e| e.stream_id == stream) {
                panic!("stream {stream} ended: {end:?}");
            }
            // 기다리는 시간은 부른 쪽이 정한다(read_until 은 받은 글자와 함께 실패한다).
            self.receive(Duration::from_secs(30)).await;
        }
    }

    async fn open(&mut self, params: Value) -> Opened {
        let response = self.call("terminal.create", params).await;
        let opened: StreamOpened = response.result_as().unwrap();
        self.credit(opened.stream_id, 1_000_000);
        match self.next_event(opened.stream_id).await {
            TerminalEvent::Started {
                terminal_id,
                pid,
                shell,
                cwd,
            } => Opened {
                stream: opened.stream_id,
                terminal: terminal_id,
                pid: pid.unwrap(),
                shell,
                cwd,
            },
            other => panic!("expected started, got {other:?}"),
        }
    }

    /// 출력에 `wanted` 가 나올 때까지 읽어 그때까지의 글자를 준다.
    async fn read_until(&mut self, stream: u64, wanted: &str) -> String {
        let mut text = String::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !text.contains(wanted) {
            let left = deadline.saturating_duration_since(Instant::now());
            let Ok(event) = tokio::time::timeout(left, self.next_event(stream)).await else {
                panic!("`{wanted}` did not appear in {text:?}");
            };
            match event {
                TerminalEvent::Output { data, .. } => {
                    text.push_str(&String::from_utf8_lossy(&STANDARD.decode(data).unwrap()));
                }
                other => panic!("expected output, got {other:?} after {text:?}"),
            }
        }
        text
    }

    async fn input(&mut self, terminal: TerminalId, data: &str) {
        let response = self
            .call(
                "terminal.input",
                json!({"terminalId": terminal, "data": data}),
            )
            .await;
        response.outcome.unwrap();
    }

    /// 스트림이 끝날 때까지 받은 항목과 그 종료.
    async fn end(&mut self, stream: u64) -> (Vec<TerminalEvent>, StreamEnd) {
        while !self.ended.iter().any(|e| e.stream_id == stream) {
            self.receive(Duration::from_secs(10)).await;
        }
        let events = self
            .events
            .extract_if(.., |(s, _)| *s == stream)
            .map(|(_, e)| e)
            .collect();
        let end = self
            .ended
            .iter()
            .find(|e| e.stream_id == stream)
            .unwrap()
            .clone();
        (events, end)
    }

    /// `exited` 까지 출력을 버리고 그 code 와 스트림 종료를 준다.
    async fn exit(&mut self, stream: u64) -> (Option<i32>, StreamEnd) {
        let code = loop {
            match self.next_event(stream).await {
                TerminalEvent::Output { .. } => {}
                TerminalEvent::Exited { code } => break code,
                other => panic!("unexpected {other:?}"),
            }
        };
        while !self.ended.iter().any(|e| e.stream_id == stream) {
            self.receive(Duration::from_secs(10)).await;
        }
        let end = self
            .ended
            .iter()
            .find(|e| e.stream_id == stream)
            .unwrap()
            .clone();
        (code, end)
    }
}

fn alive(pid: u32) -> bool {
    let pid = libc::pid_t::try_from(pid).unwrap();
    // SAFETY: 신호 0 은 존재만 본다.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// 출력의 `BG=<pid>` 들.
fn background_pids(text: &str) -> Vec<u32> {
    text.split("BG=")
        .skip(1)
        .filter_map(|rest| {
            let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
            digits.parse().ok()
        })
        .collect()
}

/// 기본 셸은 런타임 환경의 `$SHELL -l` 이고, 런타임 환경 위에 터미널 변수가 덮이며, cwd 는 프로젝트 루트다.
#[tokio::test(flavor = "multi_thread")]
async fn the_shell_runs_in_the_runtime_environment_with_xterm_256color() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    assert_eq!(t.shell, ["/bin/sh", "-l"]);
    assert_eq!(PathBuf::from(&t.cwd), f.root);
    c.input(
        t.terminal,
        "echo \"T=$TERM C=$COLORTERM P=$TERM_PROGRAM V=${TERM_PROGRAM_VERSION-none} F=$FROM_LOGIN_SHELL\"; echo \"D=$(pwd -P)\"; echo \"L=[$LANG]\"\n",
    )
    .await;
    // 가짜 로그인 셸은 로캘 변수를 정하지 않는다 — 시스템 로캘의 UTF-8 판이 들어간다.
    let lang = format!("L=[{}]", shell::default_lang().unwrap());
    assert!(lang.ends_with(".UTF-8]"), "{lang}");
    let text = c.read_until(t.stream, &lang).await;
    assert!(
        text.contains("T=xterm-256color C=truecolor P=Pitwall V=none F=yes"),
        "{text:?}"
    );
    assert!(
        text.contains(&format!("D={}", f.root.display())),
        "{text:?}"
    );
}

/// 터미널은 그것을 연 세션의 것이다. 다른 세션(다른 창 · 연결)이 같은 `terminalId` 로 보낸 입력 · 크기는 없는 터미널로
/// 거절되고, 닫기는 아무것도 하지 않는다.
#[tokio::test(flavor = "multi_thread")]
async fn another_session_cannot_use_the_terminal() {
    let f = Fixture::new("schema = 1\n");
    let mut owner = f.client();
    let mut other = f.client();
    let t = owner.open(f.create_params(80, 24)).await;
    for (method, params) in [
        (
            "terminal.input",
            json!({"terminalId": t.terminal, "data": "echo INJECTED_$((40+2))\n"}),
        ),
        (
            "terminal.resize",
            json!({"terminalId": t.terminal, "cols": 100, "rows": 40}),
        ),
    ] {
        let response = other.call(method, params).await;
        assert_eq!(
            response.outcome.unwrap_err().code,
            code::INVALID_PARAMS,
            "{method}"
        );
    }
    other
        .call("terminal.close", json!({"terminalId": t.terminal}))
        .await
        .outcome
        .unwrap();
    // 셸은 살아 있고, 크기는 그대로이며, 주입한 명령은 돌지 않았다(돌았으면 이 출력보다 먼저 나온다).
    owner
        .input(t.terminal, "stty size; echo OWNER_$((1+1))\n")
        .await;
    let text = owner.read_until(t.stream, "OWNER_2").await;
    assert!(text.contains("24 80"), "{text:?}");
    assert!(!text.contains("INJECTED_42"), "{text:?}");
    assert!(alive(t.pid));
}

/// 설정 `[terminal] shell` 이 셸을 덮고, `cwd` 를 주면 그 폴더에서 돈다.
#[tokio::test(flavor = "multi_thread")]
async fn the_shell_setting_and_cwd_are_used() {
    let f = Fixture::new(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"echo ARGS=$0; pwd -P\"]\n",
    );
    let sub = f.root.join("sub dir");
    fs::create_dir_all(&sub).unwrap();
    let mut c = f.client();
    let mut params = f.create_params(80, 24);
    params["cwd"] = json!(sub.join("..").join("sub dir"));
    let t = c.open(params).await;
    assert_eq!(t.shell, ["/bin/sh", "-c", "echo ARGS=$0; pwd -P"]);
    assert_eq!(PathBuf::from(&t.cwd), sub);
    c.read_until(t.stream, &sub.display().to_string()).await;
    let (code, end) = c.exit(t.stream).await;
    assert_eq!(code, Some(0));
    assert_eq!(end.outcome, StreamOutcome::Completed);
}

/// mise 의 자리: 로그인 셸의 PATH 앞에 폴더 하나를 더한다(프로젝트 코드를 돌리지 않아 신뢰가 필요 없다).
struct PrependProvider(PathBuf);

impl RuntimeProvider for PrependProvider {
    fn id(&self) -> &'static str {
        "fake-mise"
    }
    fn runs_project_code(&self) -> bool {
        false
    }
    fn applies_to(&self, _dir: &Path, _base: &RuntimeEnv) -> bool {
        true
    }
    fn resolve(
        &self,
        _dir: &Path,
        base: &RuntimeEnv,
        _cancel: &Cancel,
    ) -> Result<Layer, ProviderError> {
        let mut env = base.clone();
        let mut path = self.0.clone().into_os_string();
        path.push(":");
        path.push(&base.path);
        env.path = path;
        Ok(Layer {
            env,
            source: RuntimeSource::ConfigFiles { files: Vec::new() },
        })
    }
}

/// macOS 로그인 셸의 `path_helper` 처럼 시작 파일이 Homebrew 폴더를 PATH 앞에 두는 시험 HOME. `node` 는 Homebrew 판과 mise 판이 따로
/// 있고, 사용자의 rc 는 자기 폴더를 PATH 앞에 넣는다. 셸은 `shell`(`/bin/zsh` · `/bin/bash`), 제공자는 `provider` 가 참일 때만.
struct PathHome {
    _tmp: tempfile::TempDir,
    f: Fixture,
    mise: PathBuf,
    brew: PathBuf,
    user: PathBuf,
}

fn path_home(shell: &str, provider: bool) -> PathHome {
    let tmp = tempfile::tempdir().unwrap();
    let base = normalize(tmp.path()).unwrap();
    let (mise, brew, user) = (
        base.join("mise/bin"),
        base.join("brew/bin"),
        base.join("user/bin"),
    );
    for (dir, name) in [(&mise, "mise-node"), (&brew, "brew-node")] {
        fs::create_dir_all(dir).unwrap();
        let node = dir.join("node");
        fs::write(&node, format!("#!/bin/sh\necho {name}\n")).unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::create_dir_all(&user).unwrap();
    let login_shell = LOGIN_SHELL.replace("SHELL=/bin/sh", &format!("SHELL={shell}"));
    let f = Fixture::with_runtime(
        "schema = 1\n",
        &login_shell,
        Duration::from_secs(5),
        pw_runtime::login_shell::TIMEOUT_COOLDOWN,
        provider.then(|| Arc::new(PrependProvider(mise.clone())) as Arc<dyn RuntimeProvider>),
    );
    let home = f.tmp.path().join("home");
    let brew_first = format!("export PATH=\"{}:$PATH\"\n", brew.display());
    let user_first = format!("export PATH=\"{}:$PATH\"\n", user.display());
    // zsh: .zprofile(로그인) 다음 .zshrc. bash: 로그인 셸은 .bash_profile 하나만 읽는다.
    fs::write(home.join(".zprofile"), &brew_first).unwrap();
    fs::write(home.join(".zshrc"), &user_first).unwrap();
    fs::write(
        home.join(".bash_profile"),
        format!("{brew_first}{user_first}"),
    )
    .unwrap();
    PathHome {
        _tmp: tmp,
        f,
        mise,
        brew,
        user,
    }
}

const PROBE: &str = "echo \"N=$(node) Z=[${ZDOTDIR-unset}] F=[${PITWALL_PATH_FRONT-unset}]\"; echo \"P=$PATH\"; echo DONE_$((6*7))\n";

/// 신뢰한 프로젝트의 제공자(mise)가 앞에 둔 폴더가 셸의 시작 파일(`path_helper` 흉내) 뒤에도 맨 앞에 있다 — zsh · bash. 사용자의
/// rc 가 앞에 둔 폴더는 제공자 폴더 바로 뒤에 남고, 그 셸에서 띄운 zsh 는 사용자의 `ZDOTDIR`(없음)을 본다.
#[tokio::test(flavor = "multi_thread")]
async fn the_providers_path_stays_in_front_after_the_shells_startup_files() {
    for shell in ["/bin/zsh", "/bin/bash"] {
        if !Path::new(shell).is_file() {
            continue;
        }
        let h = path_home(shell, true);
        let mut c = h.f.client();
        let t = c.open(h.f.create_params(80, 24)).await;
        c.input(t.terminal, PROBE).await;
        let text = c.read_until(t.stream, "DONE_42").await;
        assert!(
            text.contains("N=mise-node Z=[unset] F=[unset]"),
            "{shell}: {text:?}"
        );
        let front = format!(
            "P={}:{}:{}:",
            h.mise.display(),
            h.user.display(),
            h.brew.display()
        );
        assert!(text.contains(&front), "{shell}: {text:?}");
    }
}

/// `/bin/zsh` 가 없는 기기(GitHub 의 Ubuntu 러너 등)면 참이고, 건너뛴다고 찍는다.
fn no_zsh() -> bool {
    let missing = !Path::new("/bin/zsh").is_file();
    if missing {
        eprintln!("skipped: /bin/zsh is not installed");
    }
    missing
}

/// 시험 HOME 의 zsh 에 `report` 를 펼친 결과를 찍게 하고 그 글자를 돌려준다(시험 HOME 경로는 `HOME`). 친 명령의 메아리와
/// 구별되게 앞뒤 표시를 셸이 계산한다.
async fn zsh_report(h: &PathHome, report: &str) -> String {
    let mut c = h.f.client();
    let t = c.open(h.f.create_params(250, 24)).await;
    c.input(
        t.terminal,
        &format!("print -r -- \"R$((1+1))[{report}]END$((6*7))\"\n"),
    )
    .await;
    let text = c.read_until(t.stream, "]END42").await;
    let at = text.rfind("R2[").unwrap();
    let report = &text[at + 3..text.rfind("]END42").unwrap()];
    report.replace(&h.f.tmp.path().join("home").display().to_string(), "HOME")
}

/// zsh: 통합은 사용자가 보는 시작을 바꾸지 않는다 — 읽는 시작 파일과 순서, 각 파일에서 본 `ZDOTDIR`, `HISTFILE` 이 제공자 없음과
/// 같다. 사용자의 `TRAPDEBUG` 는 시작 중 도는 모든 명령(사용자 파일 밖의 `/etc/zshrc` 자리 포함)에서 macOS `/etc/zshrc` 의 계산
/// `${ZDOTDIR:-$HOME}/.zsh_history` 를 모은다 — 래퍼 폴더가 한 번이라도 보이면 그 자리의 `/etc/zshrc` 가 명령 기록을 그 폴더(터미널이
/// 끝나면 지워진다)로 보낸다. 사용자가 `~/.zshenv` 에서 `ZDOTDIR` 을 옮긴 경우도 본다.
#[tokio::test(flavor = "multi_thread")]
async fn zsh_startup_sees_the_users_zdotdir_and_histfile_as_without_the_integration() {
    if no_zsh() {
        return;
    }
    const RC: &str = "STARTUP+=(\"NAME:${ZDOTDIR-unset}\")\n";
    const REPORT: &str = "H=$HISTFILE Z=${ZDOTDIR-unset} S=${(j:,:)STARTUP} SEEN=${(j:,:)__seen}";
    for moved in [false, true] {
        let mut reports = Vec::new();
        for provider in [false, true] {
            let h = path_home("/bin/zsh", provider);
            let home = h.f.tmp.path().join("home");
            let mut zshenv = String::from(
                "typeset -gaU __seen\nTRAPDEBUG() { __seen+=(${ZDOTDIR:-$HOME}/.zsh_history) }\n",
            );
            zshenv.push_str(&RC.replace("NAME", "zshenv"));
            let dot = if moved {
                zshenv.push_str("ZDOTDIR=$HOME/cfg\n");
                home.join("cfg")
            } else {
                home.clone()
            };
            fs::create_dir_all(&dot).unwrap();
            fs::write(home.join(".zshenv"), zshenv).unwrap();
            for name in ["zprofile", "zshrc", "zlogin"] {
                let file = dot.join(format!(".{name}"));
                let before = fs::read_to_string(&file).unwrap_or_default();
                fs::write(&file, format!("{before}{}", RC.replace("NAME", name))).unwrap();
            }
            reports.push(zsh_report(&h, REPORT).await);
        }
        let (without, with) = (&reports[0], &reports[1]);
        let expected = if moved {
            "Z=HOME/cfg S=zshenv:unset,zprofile:HOME/cfg,zshrc:HOME/cfg,zlogin:HOME/cfg SEEN=HOME/.zsh_history,HOME/cfg/.zsh_history"
        } else {
            "Z=unset S=zshenv:unset,zprofile:unset,zshrc:unset,zlogin:unset SEEN=HOME/.zsh_history"
        };
        assert!(without.contains(expected), "moved: {moved}: {without}");
        // macOS 의 `/etc/zshrc` 가 정하는 값(다른 시스템은 정하지 않을 수 있다).
        if cfg!(target_os = "macos") {
            let dot = if moved { "HOME/cfg" } else { "HOME" };
            assert!(
                without.starts_with(&format!("H={dot}/.zsh_history ")),
                "{without}"
            );
        }
        assert_eq!(with, without, "moved: {moved}");
    }
}

/// 제공자 항목을 앞에 두는 코드는 사용자의 zsh 옵션과 떨어져 돈다: `rc` 를 덧붙인 `.zshrc` 에서도 PATH 는 「제공자 항목 + 제공자
/// 없음일 때의 PATH」 다.
async fn assert_the_providers_path_survives(rc: &str) {
    if no_zsh() {
        return;
    }
    let mut paths = Vec::new();
    for provider in [false, true] {
        let h = path_home("/bin/zsh", provider);
        let zshrc = h.f.tmp.path().join("home/.zshrc");
        let before = fs::read_to_string(&zshrc).unwrap();
        fs::write(&zshrc, format!("{before}{rc}")).unwrap();
        // 실행마다 다른 시험 폴더(제공자 · Homebrew · 사용자 폴더의 바탕)는 `BASE` 로.
        let base = h.mise.parent().unwrap().parent().unwrap();
        let path = zsh_report(&h, "$PATH").await;
        paths.push(path.replace(&base.display().to_string(), "BASE"));
    }
    let (without, with) = (&paths[0], &paths[1]);
    assert!(
        without.contains("BASE/user/bin:BASE/brew/bin:"),
        "{without}"
    );
    assert_eq!(*with, format!("BASE/mise/bin:{without}"));
}

/// `KSH_ARRAYS`: 배열 첨자가 0부터다.
#[tokio::test(flavor = "multi_thread")]
async fn the_providers_path_survives_ksh_arrays() {
    assert_the_providers_path_survives("setopt KSH_ARRAYS\n").await;
}

/// `SH_WORD_SPLIT`: 따옴표 없는 펼침이 공백에서 쪼개진다 — PATH 에 공백 든 폴더가 있다.
#[tokio::test(flavor = "multi_thread")]
async fn the_providers_path_survives_sh_word_split() {
    assert_the_providers_path_survives("setopt SH_WORD_SPLIT\nPATH=\"$HOME/my bin:$PATH\"\n").await;
}

/// 제공자가 없으면(로그인 셸 환경뿐) 셸 argv · 환경을 바꾸지 않는다 — 시작 파일이 정한 PATH 그대로다.
#[tokio::test(flavor = "multi_thread")]
async fn without_a_provider_the_shell_is_left_alone() {
    if no_zsh() {
        return;
    }
    let h = path_home("/bin/zsh", false);
    let mut c = h.f.client();
    let t = c.open(h.f.create_params(80, 24)).await;
    assert_eq!(t.shell, ["/bin/zsh", "-l"]);
    c.input(t.terminal, PROBE).await;
    let text = c.read_until(t.stream, "DONE_42").await;
    assert!(text.contains("N=brew-node Z=[unset] F=[unset]"), "{text:?}");
    assert!(
        text.contains(&format!("P={}:{}:", h.user.display(), h.brew.display())),
        "{text:?}"
    );
}

/// `git worktree add` 가 만드는 모양을 손으로 만든다: `main` 의 연결 워크트리 `wt`. 돌려주는 것은 워크트리 꼭대기.
fn fake_worktree(main: &Path, wt: &Path) -> PathBuf {
    let admin = main.join(".git/worktrees/wt");
    fs::create_dir_all(&admin).unwrap();
    fs::write(admin.join("commondir"), "../..\n").unwrap();
    fs::create_dir_all(wt).unwrap();
    fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    fs::write(
        admin.join("gitdir"),
        format!("{}\n", wt.join(".git").display()),
    )
    .unwrap();
    normalize(wt).unwrap()
}

/// 창은 활성 워크트리의 꼭대기만 준다. 프로젝트가 저장소의 하위 폴더(모노레포의 한 패키지)여도 셸은 그 워크트리 안의 프로젝트
/// 루트에서 돈다 — 워크트리 꼭대기가 아니라.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_terminal_in_a_worktree_starts_at_the_project_root_inside_it() {
    let f = Fixture::new("schema = 1\n");
    // 프로젝트 루트(`f.root` = <tmp>/project)를 메인 체크아웃 <tmp>/project/.. 가 아니라 하위 폴더로 두려고, 저장소를 <tmp> 에 만든다.
    let main = normalize(f.tmp.path()).unwrap();
    fs::create_dir_all(main.join(".git")).unwrap();
    let wt = fake_worktree(&main, &f.tmp.path().join("wt"));
    let inside = wt.join("project");
    fs::create_dir_all(&inside).unwrap();
    let mut c = f.client();
    let mut params = f.create_params(80, 24);
    params["worktree"] = json!(wt);
    let t = c.open(params).await;
    assert_eq!(PathBuf::from(&t.cwd), inside);
    c.input(t.terminal, "echo \"D=$(pwd -P)\"\n").await;
    c.read_until(t.stream, &format!("D={}", inside.display()))
        .await;
}

/// 프로젝트의 워크트리가 아닌 `worktree` 는 `cwd` 를 함께 줘도 거절한다 — 메인 저장소를 가리키는 `.git` 파일만 만든 폴더(위조)도.
#[tokio::test(flavor = "multi_thread")]
async fn a_worktree_that_is_not_the_projects_is_rejected() {
    let f = Fixture::new("schema = 1\n");
    let main = normalize(f.tmp.path()).unwrap();
    fs::create_dir_all(main.join(".git/worktrees/wt")).unwrap();
    fs::write(main.join(".git/worktrees/wt/commondir"), "../..\n").unwrap();
    let forged = f.tmp.path().join("forged");
    fs::create_dir_all(forged.join("project")).unwrap();
    fs::write(
        forged.join(".git"),
        format!("gitdir: {}\n", main.join(".git/worktrees/wt").display()),
    )
    .unwrap();
    let plain = f.tmp.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    let mut c = f.client();
    for params in [
        json!({"projectId": f.project, "worktree": forged, "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "worktree": plain, "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "worktree": "relative", "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "worktree": forged, "cwd": f.root, "cols": 80, "rows": 24}),
    ] {
        let response = c.call("terminal.create", params.clone()).await;
        let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
        let (events, end) = c.end(stream).await;
        assert_eq!(events, [], "{params}");
        match end.outcome {
            StreamOutcome::Failed { error } => {
                assert_eq!(error.code, code::INVALID_PARAMS, "{params}")
            }
            other => panic!("{params}: {other:?}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_requests_are_invalid_params() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let outside = f.tmp.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    for params in [
        json!({"projectId": f.project, "cwd": outside, "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "cwd": "relative", "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "cwd": f.root.join("missing"), "cols": 80, "rows": 24}),
        json!({"projectId": f.project, "cols": 0, "rows": 24}),
    ] {
        // 스트림 메서드는 먼저 열리고 핸들러의 오류로 끝난다.
        let response = c.call("terminal.create", params.clone()).await;
        let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
        let (events, end) = c.end(stream).await;
        assert_eq!(events, [], "{params}");
        match end.outcome {
            StreamOutcome::Failed { error } => {
                assert_eq!(error.code, code::INVALID_PARAMS, "{params}")
            }
            other => panic!("{params}: {other:?}"),
        }
    }
    // 레지스트리에 없는 프로젝트(그 id 로 연 연결이어도).
    let mut nope = f.client_in(ConnectionScope::Project("nope".into()));
    let response = nope
        .call(
            "terminal.create",
            json!({"projectId": "nope", "cols": 80, "rows": 24}),
        )
        .await;
    let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
    match nope.end(stream).await {
        (
            events,
            StreamEnd {
                outcome: StreamOutcome::Failed { error },
                ..
            },
        ) => {
            assert_eq!(events, []);
            assert_eq!(error.code, code::INVALID_PARAMS);
        }
        other => panic!("{other:?}"),
    }
    let response = c
        .call("terminal.input", json!({"terminalId": 99, "data": "x"}))
        .await;
    assert_eq!(response.outcome.unwrap_err().code, code::INVALID_PARAMS);
    // 이미 끝난 터미널을 닫는 것은 오류가 아니다.
    c.call("terminal.close", json!({"terminalId": 99}))
        .await
        .outcome
        .unwrap();
}

/// 셸은 그 프로젝트의 창만 띄운다(`pw_core::registry::exec`): 웰컴 · 설정 창(Host 연결) · 다른 프로젝트 창 · 파일 창은 프로젝트
/// 안의 어느 `cwd` 로도 `started` 없이 `PERMISSION_DENIED` 로 끝나고 셸이 돌지 않는다(설정한 셸이 남기는 표시 파일이 없다).
#[tokio::test(flavor = "multi_thread")]
async fn only_the_project_window_starts_a_shell_in_it() {
    let marker = tempfile::tempdir().unwrap();
    let ran = marker.path().join("ran");
    let f = Fixture::new(&format!(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"echo started >> {}\"]\n",
        ran.display()
    ));
    let other_root = f.tmp.path().join("other");
    fs::create_dir_all(&other_root).unwrap();
    let other = f
        .terminals
        .host()
        .unwrap()
        .projects
        .create(NewProject {
            root: other_root,
            ..NewProject::default()
        })
        .unwrap()
        .id;
    let file = Caller::file(Role::Owner, f.root.join("a.txt")).scope;
    // MCP 세션(`ConnectionScope::Agent`, 결정 M5-D27)도 터미널을 열지 못한다.
    for scope in [
        ConnectionScope::Host,
        ConnectionScope::Project(other),
        file,
        ConnectionScope::Agent,
    ] {
        let mut c = f.client_in(scope.clone());
        for params in [
            f.create_params(80, 24),
            json!({"projectId": f.project, "cwd": f.root, "cols": 80, "rows": 24}),
        ] {
            // 파일 창은 디스패처가 스트림을 열기 전에 막는다(`terminal.create` 는 `file_scope` 메서드가 아니다). 나머지는 열린
            // 스트림이 핸들러의 거절로 끝난다.
            let response = c.call("terminal.create", params.clone()).await;
            let error = match response.result_as::<StreamOpened>() {
                Err(error) => error,
                Ok(opened) => match c.end(opened.stream_id).await {
                    (
                        events,
                        StreamEnd {
                            outcome: StreamOutcome::Failed { error },
                            ..
                        },
                    ) => {
                        assert_eq!(events, [], "{scope:?} {params}");
                        error
                    }
                    other => panic!("{scope:?} {params}: {other:?}"),
                },
            };
            assert_eq!(error.code, code::PERMISSION_DENIED, "{scope:?} {params}");
        }
    }
    assert!(
        lock(&f.terminals.sessions).is_empty(),
        "no terminal was registered"
    );
    assert!(!ran.exists(), "no shell ran");

    // 그 프로젝트의 창은 띄운다 — 같은 표시 파일이 생긴다(위의 「없다」 가 셸이 안 돌았다는 뜻임을 보인다).
    let mut c = f.client();
    let opened = c.open(f.create_params(80, 24)).await;
    let (_, end) = c.end(opened.stream).await;
    assert!(matches!(end.outcome, StreamOutcome::Completed), "{end:?}");
    assert_eq!(fs::read_to_string(&ran).unwrap(), "started\n");
}

/// v1-tail 리뷰 F1: 사람의 터미널은 [`crate::pty::Kind::Terminal`] 로 띄운다 — Windows 는 그 셸을 Job 에 넣지 않아 터미널을 닫아도
/// 거기서 띄운 GUI 앱이 남는다(`crate::pty` 머리 주석). 실행 쪽은 `runs::tests::a_run_is_spawned_as_a_run`.
#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_is_spawned_as_a_terminal() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    let pty = f.terminals.pty(t.terminal).unwrap();
    assert_eq!(pty.kind(), crate::pty::Kind::Terminal);
}

/// `cd` 한 뒤의 `terminal.cwd` 는 옮겨 간 폴더다(한글 · 공백이 든 이름 그대로). 다른 세션은 묻지 못한다.
#[tokio::test(flavor = "multi_thread")]
async fn cwd_follows_the_shell() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let mut other = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    let ask = json!({"terminalId": t.terminal});
    let cwd = c.call("terminal.cwd", ask.clone()).await.outcome.unwrap();
    assert_eq!(cwd["cwd"], json!(f.root));
    c.input(
        t.terminal,
        "mkdir -p '하위 폴더' && cd '하위 폴더' && echo MOVED_$((1+1))\n",
    )
    .await;
    c.read_until(t.stream, "MOVED_2").await;
    let cwd = c.call("terminal.cwd", ask.clone()).await.outcome.unwrap();
    let got = std::fs::canonicalize(cwd["cwd"].as_str().unwrap()).unwrap();
    assert_eq!(
        got,
        std::fs::canonicalize(f.root.join("하위 폴더")).unwrap()
    );
    let refused = other.call("terminal.cwd", ask).await;
    assert_eq!(refused.outcome.unwrap_err().code, code::INVALID_PARAMS);
}

/// 크기를 바꾸면 셸이 새 크기를 본다. 바꾸는 것은 셸이 앞 명령 뒤의 프롬프트를 띄운 뒤다: readline(macOS 의 sh = bash 3.2)은 줄을
/// 읽을 준비를 할 때마다 크기를 읽어(TIOCGWINSZ) 그대로 다시 쓰는데(TIOCSWINSZ, readline `rltty.c` 의 `set_winsize`), 그 두 호출
/// 사이에 바꾸면 옛 크기로 덮인다. 제품의 TIOCSWINSZ 는 답하기 전에 끝나므로 셸 쪽의 경합이다(덮인 크기는 다음 resize 가 바로잡는다).
/// 표지 없이 앞 명령의 출력만 기다리고 바꾸던 판은 `resize` 직후 `MasterPty::get_size()` 가 이미 `24 80` 이었다 — 이 시험
/// 하나를 8 개 병렬로 3000 회(`yes` 8 개로 부하) 돌려 26 회, 같은 조건에서 readline 을 끈 셸(`sh --noediting`)은 1500 회 중 0 회.
#[tokio::test(flavor = "multi_thread")]
async fn resize_changes_the_size_the_shell_sees() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    let pty = f.terminals.pty(t.terminal).unwrap();
    // 표지 프롬프트는 이 줄이 끝난 뒤에야 나온다 — 나오면 `stty` 도 끝났고 readline 은 다음 줄을 기다린다.
    c.input(t.terminal, "PS1='PROMPT''> '; echo SZ:$(stty size):\n")
        .await;
    let first = read_command(&mut c, t.stream).await;
    assert!(first.contains("SZ:24 80:"), "{first:?}");
    c.call(
        "terminal.resize",
        json!({"terminalId": t.terminal, "cols": 100, "rows": 40}),
    )
    .await
    .outcome
    .unwrap();
    let resized = pty.size();
    c.input(t.terminal, "echo SZ:$(stty size):\n").await;
    let second = read_command(&mut c, t.stream).await;
    assert!(
        second.contains("SZ:40 100:"),
        "{second:?} (pty size after resize {resized:?}, now {:?}; before the resize {first:?})",
        pty.size()
    );
    let response = c
        .call(
            "terminal.resize",
            json!({"terminalId": t.terminal, "cols": 0, "rows": 40}),
        )
        .await;
    assert_eq!(response.outcome.unwrap_err().code, code::INVALID_PARAMS);
}

/// `echo SZ:$(stty size):` 의 출력(`SZ:` 뒤에 숫자) 뒤로 표지 프롬프트 `PROMPT> ` 가 나올 때까지 읽어 읽은 글자를 모두 준다. 판정은
/// 줄이나 echo 가 아니라 이 표지로 한다 — 입력의 echo 에는 `SZ:$(` 만 있고, echo 의 모양은 셸마다 다르다: 셸이 줄을 읽기 전에 친
/// 입력(첫 명령)은 커널이 먼저 echo 하고 그 뒤 셸이 기본 프롬프트를 띄우는데, readline(bash 3.2)은 그 뒤에 줄을 한 번 더 echo
/// 하고(긴 기본 프롬프트면 80 칸에서 꺾어서) dash(리눅스의 sh)는 하지 않아 출력이 프롬프트와 한 줄에 붙는다(`$ SZ:24 80:`).
/// readline 은 크기가 바뀌면(SIGWINCH) 프롬프트를 다시 그리고, bash 3.2 의 잡 제어 경합 줄(`sh: child setpgid (…): Operation
/// not permitted`)이 끼기도 한다. 표지가 출력과 한 청크로 올 수 있어 `read_until` 을 이어 붙인다.
async fn read_command(c: &mut Client, stream: u64) -> String {
    let mut text = String::new();
    loop {
        let printed = text
            .match_indices("SZ:")
            .find(|&(i, _)| text[i + 3..].starts_with(|ch: char| ch.is_ascii_digit()));
        if let Some((i, _)) = printed
            && text[i..].contains("PROMPT> ")
        {
            return text;
        }
        text.push_str(&c.read_until(stream, "PROMPT> ").await);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn exited_is_the_last_item_with_the_exit_code() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    c.input(t.terminal, "exit 3\n").await;
    let (code, end) = c.exit(t.stream).await;
    assert_eq!(code, Some(3));
    assert_eq!(end.outcome, StreamOutcome::Completed);
    // 끝난 터미널은 목록에서 빠진다.
    assert!(f.terminals.pty(t.terminal).is_none());
    assert!(!alive(t.pid));
}

/// 셸과 그 자식 둘(백그라운드 작업 — 하나는 SIGHUP 을 무시한다)을 띄우고, 끝낸 뒤 셋의 pid 가 1초 안에 사라지는지 본다.
async fn start_shell_with_children(c: &mut Client, f: &Fixture) -> (Opened, Vec<u32>) {
    let t = c.open(f.create_params(80, 24)).await;
    c.input(
        t.terminal,
        // `$!` 뒤에 공백을 둔다 — bash(macOS 의 sh)의 대화형 히스토리 확장이 `!"` · `!;` 를 이벤트로 읽는다.
        "sleep 100 & echo BG=$! ; (trap '' HUP; exec sleep 100) & echo BG=$! \n",
    )
    .await;
    let mut text = String::new();
    while background_pids(&text).len() < 2 {
        text.push_str(&c.read_until(t.stream, "BG=").await);
    }
    let mut pids = background_pids(&text);
    pids.push(t.pid);
    for &pid in &pids {
        assert!(alive(pid), "{pid} is not running");
    }
    (t, pids)
}

async fn assert_gone_within_a_second(pids: &[u32], since: Instant) {
    while pids.iter().any(|&p| alive(p)) {
        assert!(
            since.elapsed() < Duration::from_secs(1),
            "still running after a second: {:?}",
            pids.iter().filter(|&&p| alive(p)).collect::<Vec<_>>()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    eprintln!("{pids:?} gone after {:?}", since.elapsed());
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_the_connection_ends_the_shell_and_its_children_within_a_second() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let (t, pids) = start_shell_with_children(&mut c, &f).await;
    let closed = Instant::now();
    c.session.close();
    assert_gone_within_a_second(&pids, closed).await;
    // 세션이 버린 스트림의 터미널도 목록에서 빠진다.
    let deadline = Instant::now() + Duration::from_secs(1);
    while f.terminals.pty(t.terminal).is_some() {
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn terminal_close_ends_the_tree_and_the_stream_reports_a_signal_exit() {
    let f = Fixture::new("schema = 1\n");
    let mut c = f.client();
    let (t, pids) = start_shell_with_children(&mut c, &f).await;
    let closed = Instant::now();
    c.call("terminal.close", json!({"terminalId": t.terminal}))
        .await
        .outcome
        .unwrap();
    let (code, end) = c.exit(t.stream).await;
    assert_eq!(code, None);
    assert_eq!(end.outcome, StreamOutcome::Completed);
    assert_gone_within_a_second(&pids, closed).await;
}

/// 닫을 때 셸에 EOF 가 SIGHUP 보다 먼저 가지 않는다. portable-pty 의 writer 는 버려질 때 셸에 `\n` + ^D 를 쓰는데, 그것이 먼저
/// 가면 셸이 읽고 스스로 `exit 0` 으로 끝나 신호 종료가 정상 종료(`code: 0`)로 보인다 — 부하에서 이 시험의 이웃
/// (`terminal_close_ends_the_tree_and_the_stream_reports_a_signal_exit`)이 `Some(0)` 으로 실패했다. SIGHUP 을 무시하고 한 줄을 기다리는
/// 셸로 경합 없이 본다: 닫은 뒤 그 셸이 줄을 받으면(EOF 가 먼저 갔으면) 표시 파일이 생긴다.
#[tokio::test(flavor = "multi_thread")]
async fn closing_does_not_feed_the_shell_an_eof_before_ending_it() {
    let tmp = tempfile::tempdir().unwrap();
    let marker = tmp.path().join("read-a-line");
    let f = Fixture::new(&format!(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"trap \\\"\\\" HUP; echo READY; read line; echo got > {}; sleep 5\"]\n",
        marker.display()
    ));
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    c.read_until(t.stream, "READY").await;
    c.call("terminal.close", json!({"terminalId": t.terminal}))
        .await
        .outcome
        .unwrap();
    let (code, _) = c.exit(t.stream).await;
    assert_eq!(code, None);
    assert!(
        !marker.exists(),
        "the shell read a line after terminal.close"
    );
}

/// 소비자가 출력을 읽지 않아 tty 가 꽉 찬 채로 닫아도 셸의 프로세스가 1초 안에 끝난다. 끝낸 뒤 PTY 를 더 읽지 않으면 tty 를
/// 닫는 프로세스가 출력이 비워지기를 기다리며 끝나는 중(E · U)에 멈춘다.
#[tokio::test(flavor = "multi_thread")]
async fn closing_a_terminal_with_unread_output_ends_its_processes() {
    let f = Fixture::new(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"yes 0123456789 & echo BG=$! ; exec yes\"]\n",
    );
    let mut c = f.client();
    let response = c.call("terminal.create", f.create_params(80, 24)).await;
    let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
    c.credit(stream, 2);
    let TerminalEvent::Started {
        terminal_id, pid, ..
    } = c.next_event(stream).await
    else {
        panic!("expected started");
    };
    let TerminalEvent::Output { data, .. } = c.next_event(stream).await else {
        panic!("expected output");
    };
    let text = String::from_utf8_lossy(&STANDARD.decode(data).unwrap()).into_owned();
    let mut pids = background_pids(&text);
    assert_eq!(pids.len(), 1, "{text:?}");
    pids.push(pid.unwrap());
    let pty = f.terminals.pty(terminal_id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while pty.peak_buffered() < OUTPUT_BUFFER {
        assert!(Instant::now() < deadline, "the buffer did not fill");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // 커널의 PTY 버퍼도 찰 때까지.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let closed = Instant::now();
    c.call("terminal.close", json!({"terminalId": terminal_id}))
        .await
        .outcome
        .unwrap();
    assert_gone_within_a_second(&pids, closed).await;
}

/// 10 MB 를 한 청크씩 credit 을 주며 천천히 읽는다. 바이트가 그대로 오고, Host 버퍼는 상한을 넘지 않되 그 근처까지 찬다(백프레셔가
/// 실제로 걸렸다).
#[tokio::test(flavor = "multi_thread")]
async fn ten_megabytes_reach_a_slow_reader_intact_within_the_buffer_cap() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("payload");
    let mut seed: u32 = 0x2545_f491;
    let payload: Vec<u8> = (0..10 * 1024 * 1024)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed.to_le_bytes()[0]
        })
        .collect();
    fs::write(&file, &payload).unwrap();
    // raw: 출력 후처리(`\n` → `\r\n`)를 끈다. 바이트를 그대로 비교한다.
    let f = Fixture::new(&format!(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"stty raw -echo && exec cat '{}'\"]\n",
        file.display()
    ));
    let mut c = f.client();
    let response = c.call("terminal.create", f.create_params(80, 24)).await;
    let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
    c.credit(stream, 1);
    let TerminalEvent::Started { terminal_id, .. } = c.next_event(stream).await else {
        panic!("expected started");
    };
    let pty = f.terminals.pty(terminal_id).unwrap();
    let mut received = Vec::with_capacity(payload.len());
    let mut chunks = 0;
    let code = loop {
        c.credit(stream, 1);
        match c.next_event(stream).await {
            TerminalEvent::Output { data, .. } => {
                let bytes = STANDARD.decode(data).unwrap();
                assert!(bytes.len() <= CHUNK);
                received.extend_from_slice(&bytes);
                chunks += 1;
                tokio::time::sleep(Duration::from_millis(3)).await;
            }
            TerminalEvent::Exited { code } => break code,
            other => panic!("unexpected {other:?}"),
        }
    };
    assert_eq!(code, Some(0));
    assert_eq!(received.len(), payload.len(), "after {chunks} chunks");
    assert!(received == payload, "the bytes differ");
    let peak = pty.peak_buffered();
    eprintln!("{chunks} chunks, peak host buffer {peak} bytes");
    assert!(peak <= OUTPUT_BUFFER, "peak {peak}");
    assert!(
        peak >= OUTPUT_BUFFER / 2,
        "peak {peak}: the reader never waited for the consumer"
    );
}

/// 로그인 셸이 시간을 넘기면 그 첫 터미널만 기다린다. 냉각(30초) 동안도, 냉각이 끝난 뒤(재시도는 백그라운드)도 터미널은
/// 기다리지 않고 앱 프로세스 환경을 받는다.
///
/// 셸을 기다린 터미널은 `timeout` 을 꽉 채운다. 그래서 「기다리지 않았다」 는 그보다 먼저 열렸는지로 가른다 — 더 짧은 상한은 바쁜
/// 기기에서 PTY 를 여는 데만도 넘는다(load 34 에서 0.4초를 넘었다).
#[tokio::test(flavor = "multi_thread")]
async fn only_the_first_terminal_waits_for_a_hanging_login_shell() {
    let timeout = Duration::from_secs(3);
    let cooldown = Duration::from_millis(300);
    let f = Fixture::with_login_shell(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\"]\n",
        HANGING,
        timeout,
        cooldown,
    );
    let mut c = f.client();
    let started = Instant::now();
    c.open(f.create_params(80, 24)).await;
    assert!(started.elapsed() >= timeout, "{:?}", started.elapsed());
    // 냉각 중, 냉각이 끝난 직후(재시도가 시작된다), 재시도도 시간을 넘긴 뒤 다시 냉각이 끝났을 때.
    for wait in [
        Duration::ZERO,
        cooldown + Duration::from_millis(50),
        timeout + cooldown + Duration::from_millis(300),
    ] {
        tokio::time::sleep(wait).await;
        let started = Instant::now();
        c.open(f.create_params(80, 24)).await;
        assert!(
            started.elapsed() < timeout,
            "after sleeping {wait:?} the terminal waited {:?}",
            started.elapsed()
        );
    }
}

/// 소비자가 읽지 않으면 터미널 하나가 쌓는 출력 — Host 버퍼와 credit 을 받아 내보낸 청크의 합 — 이 기본 window(32)에서
/// 1 MiB 를 넘지 않는다(credit 은 바이트가 아니라 청크 수다).
#[tokio::test(flavor = "multi_thread")]
async fn unread_output_stays_within_a_megabyte_with_the_default_window() {
    let f = Fixture::new(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"exec yes 0123456789\"]\n",
    );
    let mut c = f.client();
    let response = c.call("terminal.create", f.create_params(80, 24)).await;
    let stream = response.result_as::<StreamOpened>().unwrap().stream_id;
    c.credit(stream, 1);
    let TerminalEvent::Started { terminal_id, .. } = c.next_event(stream).await else {
        panic!("expected started");
    };
    let pty = f.terminals.pty(terminal_id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while pty.peak_buffered() < OUTPUT_BUFFER {
        assert!(
            Instant::now() < deadline,
            "the buffer did not fill: {}",
            pty.peak_buffered()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // 클라이언트가 window 만큼 credit 을 주고 읽지 않는다(TS 클라이언트가 처음 주는 양).
    c.credit(stream, u32::try_from(CREDIT_WINDOW).unwrap());
    let mut sent = 0;
    for _ in 0..CREDIT_WINDOW {
        match c.next_event(stream).await {
            TerminalEvent::Output { data, .. } => sent += STANDARD.decode(data).unwrap().len(),
            other => panic!("unexpected {other:?}"),
        }
    }
    // credit 이 없으니 더 나가지 않고, 버퍼는 다시 상한까지 찬다.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(c.rx.try_recv().is_err(), "a chunk went out without credit");
    let peak = pty.peak_buffered();
    eprintln!("sent {sent} bytes in {CREDIT_WINDOW} chunks, peak host buffer {peak} bytes");
    assert!(peak <= OUTPUT_BUFFER, "peak {peak}");
    assert!(
        sent + peak <= OUTPUT_LIMIT,
        "{sent} sent + {peak} buffered > {OUTPUT_LIMIT}"
    );
}

/// 앱 종료 흉내(시험 [`exiting_app_ends_terminal_processes_that_ignore_sighup`] 가 이 시험 바이너리를 자식으로 띄울 때만 돈다):
/// 터미널에서 자식 셋(보통 · SIGHUP 무시 · nohup)을 띄워 pid 를 찍고, `PW_RUN_EXIT_PROBE=shutdown` 이면 [`crate::shutdown`] 을
/// 부른 뒤 Tauri 처럼 `std::process::exit` 로 끝난다(Drop 이 돌지 않는다).
#[test]
fn exit_probe() {
    let Ok(mode) = std::env::var("PW_RUN_EXIT_PROBE") else {
        return;
    };
    let pty = Pty::spawn(&Spec {
        argv: [
            "/bin/sh",
            "-c",
            "sleep 100 & echo BG=$! ; (trap '' HUP; exec sleep 100) & echo BG=$! ; nohup sleep 100 >/dev/null 2>&1 & echo BG=$! ; echo DONE; wait",
        ]
        .map(OsString::from)
        .to_vec(),
        cwd: std::env::temp_dir(),
        env: vec![("PATH".into(), "/usr/bin:/bin".into())],
        cols: 80,
        rows: 24,
        kind: crate::pty::Kind::Terminal,
    })
    .unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut text = String::new();
    while !text.contains("DONE") {
        let bytes = runtime
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(10), pty.peek(CHUNK)).await
            })
            .unwrap()
            .unwrap();
        pty.consume(bytes.len());
        text.push_str(&String::from_utf8_lossy(&bytes));
    }
    let mut pids = background_pids(&text);
    pids.push(pty.pid().unwrap());
    println!(
        "PIDS={}",
        pids.iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",")
    );
    if mode == "shutdown" {
        crate::shutdown();
    }
    std::process::exit(0);
}

/// 앱이 끝날 때(Drop 없이 `std::process::exit`) [`crate::shutdown`] 을 부르면 셸과 그 자식 — SIGHUP 을 무시하는 것 · nohup 포함 —
/// 이 1초 안에 사라진다. 부르지 않으면 커널의 hangup 만 가서 둘이 남는다(리뷰의 실측).
#[test]
fn exiting_app_ends_terminal_processes_that_ignore_sighup() {
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["tests::exit_probe", "--exact", "--nocapture"])
        .env("PW_RUN_EXIT_PROBE", "shutdown")
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    let exited = Instant::now();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let pids: Vec<u32> = stdout
        .lines()
        .find_map(|l| l.strip_prefix("PIDS="))
        .unwrap_or_else(|| {
            panic!(
                "no pids in {stdout:?} {:?}",
                String::from_utf8_lossy(&output.stderr)
            )
        })
        .split(',')
        .map(|p| p.parse().unwrap())
        .collect();
    assert_eq!(pids.len(), 4, "{pids:?}");
    let left = loop {
        let left: Vec<u32> = pids.iter().copied().filter(|&p| alive(p)).collect();
        if left.is_empty() || exited.elapsed() > Duration::from_secs(1) {
            break left;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    for &pid in &left {
        // SAFETY: 이 시험이 띄운 sleep 들이다.
        unsafe { libc::kill(libc::pid_t::try_from(pid).unwrap(), libc::SIGKILL) };
    }
    assert_eq!(
        left,
        Vec::<u32>::new(),
        "still running a second after the app exited"
    );
}

/// 응답을 기다리지 않고 연달아 보낸 입력이 보낸 순서대로 셸에 들어간다(입력은 핸들러의 동기 구간에서 큐에 들어간다).
#[tokio::test(flavor = "multi_thread")]
async fn inputs_reach_the_shell_in_the_order_they_were_sent() {
    // raw: 받은 바이트를 cat 이 그대로 돌려준다.
    let f = Fixture::new(
        "schema = 1\n[terminal]\nshell = [\"/bin/sh\", \"-c\", \"stty raw -echo && echo READY && exec cat\"]\n",
    );
    let mut c = f.client();
    let t = c.open(f.create_params(80, 24)).await;
    // raw 가 걸리기 전에 보내면 줄 버퍼(MAX_CANON)가 넘친다.
    c.read_until(t.stream, "READY\n").await;
    let sent: String = (0..300).map(|i| format!("{i:04},")).collect();
    for i in 0..300 {
        c.request(
            "terminal.input",
            json!({"terminalId": t.terminal, "data": format!("{i:04},")}),
        );
    }
    let text = c.read_until(t.stream, "0299,").await;
    assert_eq!(text, sent);
}

/// mise 제공자가 붙은 런타임 위의 터미널(M1-16 완료 기준). 셸 rc 에 mise 활성화가 없고 시작 파일(`~/.bash_profile`)이 다른 node
/// (v24 — macOS 러너의 `/etc/profile` `path_helper` 가 PATH 앞에 올리는 node 의 자리)를 PATH 앞에 두는 시험 HOME 에서: 신뢰한 프로젝트의
/// `mise.toml` 이 `node = "22"` 면 새 터미널의 `node -v` 가 v22.x, `"20"` 으로 바꾸면 2초 안에 `runtime.changed` 가 나가고(실제 파일
/// 감시 `fs.watch` → `pw_runtime::follow_files`) 새 터미널은 v20.x. 이미 연 터미널은 그대로다.
///
/// 기본 셸은 bash 다 — 셸 통합(integration.rs)이 붙는 셸이라야 시작 파일 뒤에도 제공자의 PATH 가 앞에 있다(통합이 없는 `/bin/sh`
/// 로는 기기의 `/etc/paths` 에 node 가 있으면 그 node 가 이긴다). `/bin/bash` 가 없는 기기면 건너뛴다.
///
/// `mise` 가 `None` 이면 가짜 mise(`mise.toml` 의 버전으로 가짜 `node` 폴더를 PATH 앞에 붙인다)를, 있으면 그 실제 mise 를 쓴다.
async fn node_version_follows_mise_toml(mise: Option<PathBuf>) {
    use pw_runtime::{Mise, RuntimeHost, TOPIC_CHANGED};

    if !Path::new("/bin/bash").is_file() {
        eprintln!("skipped: /bin/bash is not installed");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let base = normalize(tmp.path()).unwrap();
    let home = base.join("home");
    let bin = base.join("bin");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&bin).unwrap();
    let write_script = |path: PathBuf, body: &str| {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    };
    write_script(base.join("brew/bin/node"), "echo v24.21.0");
    fs::write(
        home.join(".bash_profile"),
        format!(
            "export PATH=\"{}:$PATH\"\n",
            base.join("brew/bin").display()
        ),
    )
    .unwrap();
    let real = mise.is_some();
    match mise {
        Some(real) => std::os::unix::fs::symlink(real, bin.join("mise")).unwrap(),
        None => {
            for v in ["22.23.3", "20.20.2"] {
                let major = &v[..2];
                write_script(
                    base.join(format!("node{major}/bin/node")),
                    &format!("echo v{v}"),
                );
            }
            write_script(
                bin.join("mise"),
                &format!(
                    "v=22; grep -q '\"20\"' mise.toml && v=20\nprintf '{{\"PATH\": \"{}/node%s/bin:%s\"}}' \"$v\" \"$PATH\"",
                    base.display()
                ),
            );
        }
    }
    // 로그인 셸: 시험 HOME, PATH 에 mise 만, rc 에 mise 활성화 없음, 기본 셸 bash. 실제 mise 면 사람의 mise 데이터 · 신뢰 목록 대신 부른 쪽이
    // 정한 격리 폴더(MISE_*_DIR)를 넘긴다.
    let mut login = format!(
        "HOME='{}'; export HOME\nPATH='{}:/usr/bin:/bin'; export PATH\nSHELL=/bin/bash; export SHELL\n",
        home.display(),
        bin.display()
    );
    for name in [
        "MISE_DATA_DIR",
        "MISE_CONFIG_DIR",
        "MISE_STATE_DIR",
        "MISE_CACHE_DIR",
    ] {
        if let Some(value) = std::env::var_os(name).filter(|_| real) {
            login.push_str(&format!(
                "{name}='{}'; export {name}\n",
                value.to_string_lossy()
            ));
        }
    }
    login.push_str("eval \"$4\"");
    let shell = base.join("fake-login-shell");
    write_script(shell.clone(), &login);

    let paths = AppPaths::under(&base.join("app"));
    fs::create_dir_all(&paths.config).unwrap();
    let bus = EventBus::new(DEFAULT_CAPACITY);
    let global = ConfigStore::open(ConfigSource::global(&paths), bus.clone(), Scope::Host);
    let projects = Projects::new(paths.clone(), None, bus.clone());
    let root = home.join("app");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("mise.toml"), "[tools]\nnode = \"22\"\n").unwrap();
    if real {
        let status = std::process::Command::new(bin.join("mise"))
            .args(["trust", "--quiet"])
            .arg(&root)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success(), "mise trust failed");
    }
    let id = projects
        .create(NewProject {
            root: root.clone(),
            ..NewProject::default()
        })
        .unwrap()
        .id;
    let runtime = Arc::new(
        Runtime::new(LoginShell::new(Some(shell), Duration::from_secs(5)))
            .with_provider(Arc::new(Mise::default()))
            .with_trust(|_| true),
    );
    runtime.attach(RuntimeHost {
        projects: projects.clone(),
        bus: bus.clone(),
        paths,
    });
    let files = tokio::spawn(pw_runtime::follow_files(
        pw_runtime::subscribe_files(&bus),
        Arc::clone(&runtime),
    ));
    let fs_service = Arc::new(pw_fs::Fs::new());
    fs_service.attach(projects.clone());
    let watch = pw_fs::watch::Watch::new(fs_service);
    watch.attach(bus.clone());
    let _lease = {
        let watch = watch.clone();
        let params = pw_fs::watch::FsWatchParams {
            project_id: id.clone(),
            worktree: None,
        };
        tokio::task::spawn_blocking(move || watch.acquire(&params))
            .await
            .unwrap()
            .unwrap()
    };
    let terminals = Arc::new(Terminals::new(Arc::clone(&runtime)));
    terminals.attach(HostParts {
        global,
        projects: projects.clone(),
    });
    let mut router = Router::new();
    methods::register(&mut router, Arc::clone(&terminals));
    let (session, rx) = Session::new(
        Arc::new(router),
        EventHub::new(),
        Caller {
            role: Role::Owner,
            scope: ConnectionScope::Project(id.clone()),
            window: None,
        },
    );
    let mut c = Client {
        session,
        rx,
        next_id: 1,
        responses: Vec::new(),
        events: Vec::new(),
        others: Vec::new(),
        ended: Vec::new(),
    };
    let params = json!({ "projectId": id, "cols": 80, "rows": 24 });

    let first = c.open(params.clone()).await;
    c.input(first.terminal, "echo \"N=$(node -v)\"\n").await;
    c.read_until(first.stream, "N=v22.").await;

    let mut changed = bus.subscribe(
        pw_core::Filter::all()
            .scope(Scope::Project(id.clone()))
            .topics([TOPIC_CHANGED]),
    );
    let started = Instant::now();
    fs::write(root.join("mise.toml"), "[tools]\nnode = \"20\"\n").unwrap();
    let event = tokio::time::timeout(Duration::from_secs(2), changed.recv())
        .await
        .expect("runtime.changed within 2 s of editing mise.toml")
        .unwrap();
    let elapsed = started.elapsed();
    let pw_core::bus::Received::Event(event) = event else {
        panic!("{event:?}")
    };
    assert_eq!(event.payload, json!({"reason": "files"}));
    println!("runtime.changed {elapsed:?} after editing mise.toml (real mise: {real})");

    let second = c.open(params).await;
    c.input(second.terminal, "echo \"N=$(node -v)\"\n").await;
    c.read_until(second.stream, "N=v20.").await;
    // 이미 연 터미널은 그대로다(새 터미널부터 적용).
    c.input(first.terminal, "echo \"M=$(node -v)\"\n").await;
    c.read_until(first.stream, "M=v22.").await;
    files.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_terminal_gets_the_node_version_mise_toml_pins() {
    node_version_follows_mise_toml(None).await;
}

/// 실제 mise 로 같은 것을 본다. 네트워크 · 내려받은 node 가 필요해 기본 시험에서 빠진다. 돌리는 법은 CONTRIBUTING.md 「mise 제공자
/// 실기 시험」: `PITWALL_TEST_MISE` 에 mise 실행 파일, `MISE_DATA_DIR` · `MISE_CONFIG_DIR` · `MISE_STATE_DIR` · `MISE_CACHE_DIR` 에
/// 격리 폴더(node 22 · 20 을 미리 설치)를 주고 `cargo nextest run -p pw-run --run-ignored only real_mise`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a real mise and node 22 / 20 installed in isolated MISE_* folders"]
async fn real_mise_pins_the_node_version_of_a_new_terminal() {
    let mise = std::env::var_os("PITWALL_TEST_MISE")
        .map(PathBuf::from)
        .expect("PITWALL_TEST_MISE: path to a mise executable");
    for name in [
        "MISE_DATA_DIR",
        "MISE_CONFIG_DIR",
        "MISE_STATE_DIR",
        "MISE_CACHE_DIR",
    ] {
        assert!(
            std::env::var_os(name).is_some(),
            "set {name} to an isolated folder — the test must not touch your own mise data or trust list"
        );
    }
    node_version_follows_mise_toml(Some(mise)).await;
}

mod hosted;
