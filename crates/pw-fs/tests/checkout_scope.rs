//! `fs.*` 쓰기의 체크아웃 범위(19-v1-plan V1-38, `pw_fs::scope::WriteRoots::checkout`): 그 프로젝트의 창이어도 요청이 밝힌 체크아웃
//! 하나에만 쓴다. 워크트리를 밝히면 그 워크트리 안의 프로젝트 루트만(메인 체크아웃은 밖), 밝히지 않으면 등록 루트에서 그 아래의
//! 연결 워크트리(`.worktrees/x`)를 뺀 범위다. 판정은 실제 경로로 한다 — 루트 안의 링크 폴더가 다른 체크아웃을 가리키면 그 아래에
//! 만들거나 그리로 이름을 바꾸지 못한다. 이름 바꾸기는 원본 · 대상 둘 다 본다. 복사의 원본은 읽기만 하므로 읽기 범위면 된다.
//!
//! 웹뷰가 체크아웃을 잘못 골라도(원격 문서의 여러 파일 편집 — V1-05, 그 판정을 걷어도) Host 가 막는지를 RPC 로 본다 — 요청은 웹뷰가
//! 싣는 꼴 그대로(`projectId` · `worktree` · 경로)다.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pw_core::bus::{DEFAULT_CAPACITY, EventBus};
use pw_core::config::AppPaths;
use pw_core::registry::path::simplify;
use pw_core::registry::{NewProject, Registry};
use pw_fs::Fs;
use pw_rpc::{Caller, ConnectionScope, EventHub, Outbound, Role, Router, RpcError, Session, code};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedReceiver;

struct Fixture {
    _tmp: tempfile::TempDir,
    router: Arc<Router>,
    id: String,
    /// 메인 체크아웃(프로젝트의 등록 루트).
    main: PathBuf,
    /// 메인 체크아웃 안의 연결 워크트리(`main/.worktrees/x`).
    nested: PathBuf,
    /// 메인 체크아웃 밖의 연결 워크트리.
    wt: PathBuf,
}

/// `main` 저장소의 연결 워크트리 `top`(이름 `name`)을 git 이 만드는 꼴로 둔다 — 꼭대기의 `.git` 파일, 관리 폴더의 `commondir` ·
/// 되돌림 포인터. git 은 부르지 않는다(Windows CI 에서도 같다).
fn link_worktree(main: &Path, name: &str, top: &Path) {
    let admin = main.join(".git").join("worktrees").join(name);
    fs::create_dir_all(&admin).unwrap();
    fs::create_dir_all(top).unwrap();
    fs::write(top.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    fs::write(admin.join("commondir"), "../..\n").unwrap();
    fs::write(
        admin.join("gitdir"),
        format!("{}\n", top.join(".git").display()),
    )
    .unwrap();
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = simplify(fs::canonicalize(tmp.path()).unwrap());
        let registry = Registry::new(
            AppPaths::under(&base.join("app")),
            None,
            EventBus::new(DEFAULT_CAPACITY),
        );
        let fs = Arc::new(Fs::new());
        fs.attach(registry.clone());
        let mut router = Router::new();
        pw_fs::methods::register(&mut router, fs);

        let main = base.join("repo");
        fs::create_dir_all(main.join(".git")).unwrap();
        let nested = main.join(".worktrees").join("x");
        let wt = base.join("wt");
        link_worktree(&main, "x", &nested);
        link_worktree(&main, "wt", &wt);
        write(&main.join("a.txt"), "main a");
        write(&nested.join("b.txt"), "nested b");
        write(&wt.join("c.txt"), "wt c");
        let id = registry
            .create(NewProject {
                root: main.clone(),
                ..NewProject::default()
            })
            .unwrap()
            .id;
        Self {
            _tmp: tmp,
            router: Arc::new(router),
            id,
            main,
            nested,
            wt,
        }
    }

    /// 그 프로젝트의 창의 연결.
    fn connect(&self) -> Conn {
        let (session, rx) = Session::new(
            Arc::clone(&self.router),
            EventHub::new(),
            Caller {
                role: Role::Owner,
                scope: ConnectionScope::Project(self.id.clone()),
                window: None,
            },
        );
        Conn {
            session,
            rx,
            next_id: 0,
        }
    }

    /// 두 체크아웃의 모든 항목(링크는 따르지 않고 대상 글자로). 거절한 쓰기가 아무것도 바꾸지 않았는지 이것으로 본다.
    fn snapshot(&self) -> BTreeMap<PathBuf, String> {
        fn walk(dir: &Path, out: &mut BTreeMap<PathBuf, String>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let kind = entry.file_type().unwrap();
                if kind.is_symlink() {
                    let target = fs::read_link(&path).unwrap();
                    out.insert(path, format!("-> {}", target.display()));
                } else if kind.is_dir() {
                    out.insert(path.clone(), String::new());
                    walk(&path, out);
                } else {
                    out.insert(path.clone(), fs::read_to_string(&path).unwrap());
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(&self.main, &mut out);
        walk(&self.wt, &mut out);
        out
    }
}

fn s(path: &Path) -> String {
    path.display().to_string()
}

struct Conn {
    session: Session,
    rx: UnboundedReceiver<Outbound>,
    next_id: i64,
}

impl Conn {
    async fn call(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        self.next_id += 1;
        let id = self.next_id;
        self.session
            .handle_value(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
                .await
                .expect("no response")
                .expect("closed");
            if let Some(response) = msg.into_response()
                && response.id == pw_rpc::Id::Number(id)
            {
                return response.outcome;
            }
        }
    }

    async fn version(&mut self, project: &str, worktree: &Value, path: &Path) -> Value {
        self.call(
            "fs.read",
            json!({"projectId": project, "worktree": worktree, "path": s(path)}),
        )
        .await
        .unwrap()["version"]
            .clone()
    }

    /// 모두 거절되고(invalid params) 두 체크아웃의 항목이 그대로다.
    async fn refused(&mut self, f: &Fixture, calls: Vec<(&str, Value)>) {
        let before = f.snapshot();
        for (method, params) in calls {
            let e = self
                .call(method, params.clone())
                .await
                .expect_err(&format!("{method} {params} must be refused"));
            assert_eq!(e.code, code::INVALID_PARAMS, "{method} {params} {e:?}");
            assert_eq!(f.snapshot(), before, "{method} {params} changed the disk");
        }
    }

    async fn allowed(&mut self, calls: Vec<(&str, Value)>) {
        for (method, params) in calls {
            self.call(method, params.clone())
                .await
                .unwrap_or_else(|e| panic!("{method} {params}: {e:?}"));
        }
    }
}

fn text(t: &str) -> Value {
    json!({"kind": "text", "text": t})
}

/// 메인 체크아웃을 밝힌 쓰기(`worktree: null`)는 그 안의 연결 워크트리에 쓰지 못한다 — 쓰기 · 조각 쓰기 · 만들기 · 이름 바꾸기
/// (원본 · 대상) · 복사본 · 지우기 · 워크트리 꼭대기 자체. 메인 체크아웃 안은 그대로 쓴다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_main_checkout_does_not_write_into_a_linked_worktree_inside_it() {
    let f = Fixture::new();
    let mut c = f.connect();
    let (id, none) = (f.id.as_str(), Value::Null);
    let b = f.nested.join("b.txt");
    let version = c.version(id, &none, &b).await;
    c.refused(
        &f,
        vec![
            (
                "fs.write",
                json!({"projectId": id, "worktree": none, "path": s(&b), "content": text("x"),
                       "expectedVersion": version}),
            ),
            (
                "fs.write",
                json!({"projectId": id, "worktree": none, "path": s(&f.nested.join("new.txt")),
                       "content": text("x"), "expectedVersion": null}),
            ),
            (
                "fs.writeChunk",
                json!({"projectId": id, "worktree": none, "path": s(&b), "content": text("x")}),
            ),
            (
                "fs.create",
                json!({"projectId": id, "worktree": none, "path": s(&f.nested.join("new.txt")),
                       "kind": "file"}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none, "from": s(&b),
                       "to": s(&f.main.join("moved.txt"))}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none, "from": s(&f.main.join("a.txt")),
                       "to": s(&f.nested.join("moved.txt"))}),
            ),
            (
                "fs.copy",
                json!({"projectId": id, "worktree": none, "from": s(&f.main.join("a.txt")),
                       "to": s(&f.nested.join("copy.txt"))}),
            ),
            (
                "fs.trash",
                json!({"projectId": id, "worktree": none, "paths": [s(&b)], "permanent": true}),
            ),
            (
                "fs.trash",
                json!({"projectId": id, "worktree": none, "paths": [s(&f.nested)],
                       "permanent": true}),
            ),
        ],
    )
    .await;
    let e = c
        .call(
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&f.nested.join("n.txt")),
                   "kind": "file"}),
        )
        .await
        .unwrap_err();
    assert!(
        e.data
            .as_ref()
            .and_then(Value::as_str)
            .is_some_and(|m| m.contains("another checkout")),
        "{e:?}"
    );

    // 메인 체크아웃 안은 쓴다. 복사의 원본은 읽기라 그 워크트리에 있어도 된다.
    let a = f.main.join("a.txt");
    let version = c.version(id, &none, &a).await;
    c.allowed(vec![
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&a), "content": text("edited"),
                   "expectedVersion": version}),
        ),
        (
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&f.main.join("n.txt")),
                   "kind": "file"}),
        ),
        (
            "fs.copy",
            json!({"projectId": id, "worktree": none, "from": s(&b),
                   "to": s(&f.main.join("b-copy.txt"))}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&f.main.join("n.txt")),
                   "to": s(&f.main.join("m.txt"))}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&f.main.join("m.txt"))],
                   "permanent": true}),
        ),
    ])
    .await;
    assert_eq!(fs::read_to_string(&a).unwrap(), "edited");
    assert_eq!(
        fs::read_to_string(f.main.join("b-copy.txt")).unwrap(),
        "nested b"
    );
    assert_eq!(fs::read_to_string(&b).unwrap(), "nested b");
}

/// 워크트리를 밝힌 쓰기는 그 워크트리 안만 쓴다 — 메인 체크아웃(등록 루트)은 읽기 범위여도 쓰기는 밖이다. 이름 바꾸기는 원본 ·
/// 대상 둘 다. 그 워크트리 안은 그대로 쓰고, 메인 체크아웃의 파일을 원본으로 복사해 오는 것도 된다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_worktree_does_not_write_into_the_main_checkout() {
    let f = Fixture::new();
    let mut c = f.connect();
    let (id, wt) = (f.id.as_str(), json!(s(&f.wt)));
    let a = f.main.join("a.txt");
    let version = c.version(id, &wt, &a).await;
    c.refused(
        &f,
        vec![
            (
                "fs.write",
                json!({"projectId": id, "worktree": wt, "path": s(&a), "content": text("x"),
                       "expectedVersion": version}),
            ),
            (
                "fs.writeChunk",
                json!({"projectId": id, "worktree": wt, "path": s(&a), "content": text("x")}),
            ),
            (
                "fs.create",
                json!({"projectId": id, "worktree": wt, "path": s(&f.main.join("new.txt")),
                       "kind": "dir"}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": wt, "from": s(&f.wt.join("c.txt")),
                       "to": s(&f.main.join("c.txt"))}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": wt, "from": s(&a),
                       "to": s(&f.wt.join("a.txt"))}),
            ),
            (
                "fs.copy",
                json!({"projectId": id, "worktree": wt, "from": s(&f.wt.join("c.txt")),
                       "to": s(&f.main.join("c.txt"))}),
            ),
            (
                "fs.trash",
                json!({"projectId": id, "worktree": wt, "paths": [s(&a)], "permanent": true}),
            ),
        ],
    )
    .await;

    let c_txt = f.wt.join("c.txt");
    let version = c.version(id, &wt, &c_txt).await;
    c.allowed(vec![
        (
            "fs.write",
            json!({"projectId": id, "worktree": wt, "path": s(&c_txt), "content": text("edited"),
                   "expectedVersion": version}),
        ),
        (
            "fs.copy",
            json!({"projectId": id, "worktree": wt, "from": s(&a),
                   "to": s(&f.wt.join("a-copy.txt"))}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": wt, "from": s(&f.wt.join("a-copy.txt")),
                   "to": s(&f.wt.join("a-moved.txt"))}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": wt, "paths": [s(&f.wt.join("a-moved.txt"))],
                   "permanent": true}),
        ),
    ])
    .await;
    assert_eq!(fs::read_to_string(&c_txt).unwrap(), "edited");
    assert_eq!(fs::read_to_string(&a).unwrap(), "main a");
}

/// 체크아웃 안의 링크 폴더가 다른 체크아웃을 가리키면 그 아래는 밖이다 — 글자 경로는 체크아웃 안이어도 실제 경로로 판정한다
/// (V1-05 리뷰 F1 · R3 의 입력: 링크 폴더 아래 새 파일 · 이름 바꾸기의 대상). 워크트리 → 메인 체크아웃, 메인 체크아웃 → 그 안의
/// 워크트리 두 방향.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_folder_into_another_checkout_is_outside() {
    use std::os::unix::fs::symlink;

    let f = Fixture::new();
    symlink(&f.main, f.wt.join("linkmain")).unwrap();
    symlink(&f.nested, f.main.join("linkx")).unwrap();
    // 워크트리 꼭대기가 아니라 그 안의 폴더를 가리키는 링크 — 링크 항목의 경로로는 다른 체크아웃이 보이지 않는다.
    fs::create_dir_all(f.nested.join("sub")).unwrap();
    symlink(f.nested.join("sub"), f.main.join("linksub")).unwrap();
    let mut c = f.connect();
    let (id, wt, none) = (f.id.as_str(), json!(s(&f.wt)), Value::Null);
    let link_a = f.wt.join("linkmain").join("a.txt");
    let version = c.version(id, &wt, &link_a).await;
    c.refused(
        &f,
        vec![
            (
                "fs.create",
                json!({"projectId": id, "worktree": wt,
                       "path": s(&f.wt.join("linkmain").join("new.txt")), "kind": "file"}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": wt, "from": s(&f.wt.join("c.txt")),
                       "to": s(&f.wt.join("linkmain").join("c.txt"))}),
            ),
            (
                "fs.write",
                json!({"projectId": id, "worktree": wt, "path": s(&link_a), "content": text("x"),
                       "expectedVersion": version}),
            ),
            (
                "fs.create",
                json!({"projectId": id, "worktree": none,
                       "path": s(&f.main.join("linkx").join("new.txt")), "kind": "file"}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none, "from": s(&f.main.join("a.txt")),
                       "to": s(&f.main.join("linkx").join("a.txt"))}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none,
                       "from": s(&f.main.join("linkx").join("b.txt")),
                       "to": s(&f.main.join("b.txt"))}),
            ),
            // 링크 항목 자체는 메인 체크아웃 안이지만 실제 대상이 다른 체크아웃이다(V1-38 리뷰 nit 5).
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none, "from": s(&f.main.join("linksub")),
                       "to": s(&f.main.join("linky"))}),
            ),
            (
                "fs.trash",
                json!({"projectId": id, "worktree": none, "paths": [s(&f.main.join("linksub"))],
                       "permanent": true}),
            ),
        ],
    )
    .await;
}

/// 사람이 고른 파일 작업(`reach: "project"` — 탐색기 · 사람이 연 문서의 저장)은 예전처럼 프로젝트의 읽기 범위 전체에 쓴다: 메인
/// 체크아웃 창에서 그 안의 연결 워크트리 파일을 저장 · 만들기 · 이름 바꾸기 · 지우기, 워크트리 창에서 메인 체크아웃 파일을 저장.
/// 같은 요청을 범위 없이(언어 서버 편집 길) 보내면 거절된다 — 위 시험들.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_person_s_file_work_reaches_the_whole_project() {
    let f = Fixture::new();
    let mut c = f.connect();
    let (id, none, wt) = (f.id.as_str(), Value::Null, json!(s(&f.wt)));
    let b = f.nested.join("b.txt");
    let version = c.version(id, &none, &b).await;
    let a = f.main.join("a.txt");
    let a_version = c.version(id, &wt, &a).await;
    c.allowed(vec![
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&b), "content": text("saved"),
                   "expectedVersion": version, "reach": "project"}),
        ),
        (
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&f.nested.join("n.txt")),
                   "kind": "file", "reach": "project"}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&f.nested.join("n.txt")),
                   "to": s(&f.nested.join("m.txt")), "reach": "project"}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&f.nested.join("m.txt"))],
                   "permanent": true, "reach": "project"}),
        ),
        (
            "fs.write",
            json!({"projectId": id, "worktree": wt, "path": s(&a), "content": text("from wt"),
                   "expectedVersion": a_version, "reach": "project"}),
        ),
    ])
    .await;
    assert_eq!(fs::read_to_string(&b).unwrap(), "saved");
    assert_eq!(fs::read_to_string(&a).unwrap(), "from wt");
    assert!(!f.nested.join("m.txt").exists());
    // 같은 저장을 범위 없이 보내면(언어 서버 편집 길) 거절된다.
    let version = c.version(id, &none, &b).await;
    c.refused(
        &f,
        vec![(
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&b), "content": text("lsp"),
                   "expectedVersion": version}),
        )],
    )
    .await;
}

/// 연결 워크트리를 안에 품은 폴더(`<메인>/.worktrees`)는 체크아웃 범위에서 옮기거나 지우지 못한다 — 폴더 자체는 메인 체크아웃 안이지만
/// 옮기거나 지우면 그 안의 다른 체크아웃이 함께 간다(V1-38 리뷰 B1). 사람의 작업(`reach: "project"`)은 그대로 된다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_holding_a_linked_worktree_is_not_moved_or_removed() {
    let f = Fixture::new();
    let mut c = f.connect();
    let (id, none) = (f.id.as_str(), Value::Null);
    let holder = f.main.join(".worktrees");
    let mut calls = vec![
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&holder),
                   "to": s(&f.main.join("moved"))}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&holder)], "permanent": true}),
        ),
    ];
    // 대소문자를 가리지 않는 파일 시스템(macOS · Windows 기본)에서는 글자만 바꾼 요청도 같은 폴더다.
    let upper = f.main.join(".WORKTREES");
    if upper.exists() {
        calls.push((
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&upper),
                   "to": s(&f.main.join("moved"))}),
        ));
        calls.push((
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&upper)], "permanent": true}),
        ));
    }
    c.refused(&f, calls).await;
    assert!(f.nested.join("b.txt").exists());

    c.allowed(vec![(
        "fs.rename",
        json!({"projectId": id, "worktree": none, "from": s(&holder),
               "to": s(&f.main.join("moved")), "reach": "project"}),
    )])
    .await;
    assert!(f.main.join("moved").join("x").join("b.txt").exists());
}

/// 체크아웃 범위의 쓰기는 저장소 관리 폴더 아래를 만들거나 고치거나 지우지 않는다 — 메인의 `.git/`(훅 · `config` 를 덮으면 코드
/// 실행까지 간다), 연결 워크트리 꼭대기의 `.git` 파일(가리키는 관리 폴더를 바꾸면 같다), 체크아웃 안 아무 데나 새 `.git`(새 저장소의
/// `config`), 서브모듈의 `.git` 파일. 링크로 닿는 실제 경로도 같다. 사람의 작업(`reach: "project"`)은 그대로 된다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_checkout_does_not_write_the_repository_admin_folder() {
    let f = Fixture::new();
    write(&f.main.join(".git").join("config"), "[core]\n");
    let sub = f.main.join("sub");
    write(&sub.join("s.txt"), "sub s");
    fs::write(sub.join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();
    write(
        &f.main
            .join(".git")
            .join("modules")
            .join("sub")
            .join("config"),
        "[core]\n\tworktree = ../../../sub\n",
    );
    let mut c = f.connect();
    let (id, none, wt) = (f.id.as_str(), Value::Null, json!(s(&f.wt)));
    let config = f.main.join(".git").join("config");
    let version = c.version(id, &none, &config).await;
    let calls = vec![
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&config), "content": text("x"),
                   "expectedVersion": version}),
        ),
        (
            "fs.writeChunk",
            json!({"projectId": id, "worktree": none, "path": s(&config), "content": text("x")}),
        ),
        (
            "fs.create",
            json!({"projectId": id, "worktree": none,
                   "path": s(&f.main.join(".git").join("hooks")), "kind": "dir"}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&f.main.join("a.txt")),
                   "to": s(&f.main.join(".git").join("post-checkout"))}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&config),
                   "to": s(&f.main.join("config"))}),
        ),
        (
            "fs.copy",
            json!({"projectId": id, "worktree": none, "from": s(&f.main.join("a.txt")),
                   "to": s(&f.main.join(".git").join("description"))}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&config)], "permanent": true}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&f.main.join(".git"))],
                   "permanent": true}),
        ),
        (
            "fs.write",
            json!({"projectId": id, "worktree": none,
                   "path": s(&f.main.join(".git").join("modules").join("sub").join("config")),
                   "content": text("x"), "expectedVersion": null}),
        ),
        (
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&f.main.join("new").join(".git")),
                   "kind": "dir"}),
        ),
        (
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&f.main.join(".GIT")),
                   "kind": "dir"}),
        ),
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&sub.join(".git")),
                   "content": text("gitdir: /elsewhere\n"), "expectedVersion": null}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&sub.join(".git"))],
                   "permanent": true}),
        ),
        (
            "fs.write",
            json!({"projectId": id, "worktree": wt, "path": s(&f.wt.join(".git")),
                   "content": text("gitdir: /elsewhere\n"), "expectedVersion": null}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": wt, "paths": [s(&f.wt.join(".git"))],
                   "permanent": true}),
        ),
    ];
    // 링크를 지나는 경로는 유닉스만 — Windows 에서는 늘어나지 않아 `mut` 이 쓰이지 않는다.
    #[cfg(unix)]
    let calls = {
        let mut calls = calls;
        std::os::unix::fs::symlink(f.main.join(".git"), f.main.join("meta")).unwrap();
        calls.push((
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&f.main.join("meta").join("config")),
                   "content": text("x"), "expectedVersion": null}),
        ));
        calls.push((
            "fs.create",
            json!({"projectId": id, "worktree": none,
                   "path": s(&f.main.join("meta").join("hooks")), "kind": "dir"}),
        ));
        calls
    };
    c.refused(&f, calls).await;

    // 서브모듈의 작업 파일은 그 체크아웃의 일부다.
    let s_txt = sub.join("s.txt");
    let s_version = c.version(id, &none, &s_txt).await;
    c.allowed(vec![
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&s_txt), "content": text("edited"),
                   "expectedVersion": s_version}),
        ),
        (
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&config), "content": text("person"),
                   "expectedVersion": version, "reach": "project"}),
        ),
    ])
    .await;
    assert_eq!(fs::read_to_string(&s_txt).unwrap(), "edited");
    assert_eq!(fs::read_to_string(&config).unwrap(), "person");
}

/// 빼는 것은 같은 저장소의 연결 워크트리와 관리 폴더뿐이다(V1-38 리뷰 권고 4): 메인 안의 서브모듈, 연결 워크트리와 같은 이름 자리의
/// 일반 폴더(`.worktrees/plain`), 다른 저장소의 연결 워크트리는 메인 체크아웃의 쓰기 범위 안이다 — 그것을 담은 폴더도 옮긴다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn submodules_plain_folders_and_other_repositories_stay_writable() {
    let f = Fixture::new();
    let sub = f.main.join("sub");
    write(&sub.join("s.txt"), "sub s");
    fs::write(sub.join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();
    write(
        &f.main
            .join(".git")
            .join("modules")
            .join("sub")
            .join("config"),
        "[core]\n\tworktree = ../../../sub\n",
    );
    let plain = f.main.join(".worktrees").join("plain");
    write(&plain.join("p.txt"), "plain p");
    let other = f.main.parent().unwrap().join("other");
    fs::create_dir_all(other.join(".git")).unwrap();
    let foreign = f.main.join("vendor").join("o");
    link_worktree(&other, "o", &foreign);
    write(&foreign.join("o.txt"), "other o");
    let mut c = f.connect();
    let (id, none) = (f.id.as_str(), Value::Null);
    let mut calls = Vec::new();
    for file in [
        sub.join("s.txt"),
        plain.join("p.txt"),
        foreign.join("o.txt"),
    ] {
        let version = c.version(id, &none, &file).await;
        calls.push((
            "fs.write",
            json!({"projectId": id, "worktree": none, "path": s(&file), "content": text("edited"),
                   "expectedVersion": version}),
        ));
    }
    calls.extend([
        (
            "fs.create",
            json!({"projectId": id, "worktree": none, "path": s(&plain.join("n.txt")),
                   "kind": "file"}),
        ),
        (
            "fs.rename",
            json!({"projectId": id, "worktree": none, "from": s(&f.main.join("vendor")),
                   "to": s(&f.main.join("vendored"))}),
        ),
        (
            "fs.trash",
            json!({"projectId": id, "worktree": none, "paths": [s(&plain)], "permanent": true}),
        ),
    ]);
    c.allowed(calls).await;
    assert_eq!(fs::read_to_string(sub.join("s.txt")).unwrap(), "edited");
    assert_eq!(
        fs::read_to_string(f.main.join("vendored").join("o").join("o.txt")).unwrap(),
        "edited"
    );
    assert!(!plain.exists());
}

/// 프로젝트 루트가 바깥 저장소 안의 중첩 저장소일 때, 바깥 저장소의 연결 워크트리를 품은 폴더도 옮기거나 지우지 못한다 — 그 워크트리의
/// 메인 꼭대기(바깥 저장소)도 프로젝트 루트를 담는다(V1-38 델타 리뷰 권고 1). 그 안에 쓰는 것은 이미 거절된다(`OtherCheckout`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_holding_an_outer_repository_s_worktree_is_not_moved() {
    let f = Fixture::new();
    let outer = f.main.parent().unwrap().to_path_buf();
    fs::create_dir_all(outer.join(".git")).unwrap();
    let holder = f.main.join(".wo");
    link_worktree(&outer, "o", &holder.join("o"));
    write(&holder.join("o").join("o.txt"), "outer o");
    let mut c = f.connect();
    let (id, none) = (f.id.as_str(), Value::Null);
    c.refused(
        &f,
        vec![
            (
                "fs.create",
                json!({"projectId": id, "worktree": none, "path": s(&holder.join("o").join("n.txt")),
                       "kind": "file"}),
            ),
            (
                "fs.rename",
                json!({"projectId": id, "worktree": none, "from": s(&holder),
                       "to": s(&f.main.join("moved"))}),
            ),
            (
                "fs.trash",
                json!({"projectId": id, "worktree": none, "paths": [s(&holder)], "permanent": true}),
            ),
        ],
    )
    .await;
    assert!(holder.join("o").join("o.txt").exists());
}
