//! MCP 툴 `goto_definition` · `find_references`(19-v1-plan.md V1-24)의 가짜 서버 시험: MCP 세션의 연결(`ConnectionScope::Agent`)이
//! 파일 경로와 줄 · 열(1 부터)로 묻고, 창이 띄운 서버의 답을 프로젝트 루트 기준 경로 · 1 부터 센 줄 · 열과 미리보기로 받는다. 창이
//! 열지 않은 파일은 Host 가 디스크에서 읽어 서버에 잠시 열고 닫는다(Q4 ①), 창이 연 파일은 그 웹뷰 버전으로 묻는다. 서버가 없으면
//! 빈 결과와 까닭이고 서버를 띄우지 않는다(M5-D18), 미신뢰는 빈 결과와 까닭이다. 사용처는 예산 · `limit` 에서 끊고 `nextCursor`
//! 로 잇는다. 바탕은 tests/tool.rs 와 같다(내장 번들에 설정 `[lsp.<id>] path` 로 가짜 서버를 꽂는다).

#![cfg(unix)]

mod common;

use std::path::Path;
use std::time::Duration;

use common::env::{Conn, Env, EnvOptions};
use common::{eventually, received};
use pw_lsp::fake::{Reply, Scenario};
use pw_lsp::methods::LspInstanceState;
use pw_lsp::tools::RESPONSE_BUDGET;
use pw_rpc::{ConnectionScope, code};
use serde_json::{Value, json};

const DEFINITION: &str = "lsp.tool.gotoDefinition";
const REFERENCES: &str = "lsp.tool.findReferences";

fn caps() -> Value {
    json!({ "textDocumentSync": 2, "definitionProvider": true, "referencesProvider": true })
}

fn uri(path: &Path) -> String {
    pw_lsp::uri::file_uri(path).unwrap()
}

fn range(line: u32, from: u32, to: u32) -> Value {
    json!({ "start": { "line": line, "character": from }, "end": { "line": line, "character": to } })
}

fn agent(env: &Env) -> Conn {
    env.connect(ConnectionScope::Agent)
}

/// 창 하나가 `src/main.rs` 를 열어 서버를 띄운다(준비될 때까지 기다린다). 돌려준 창을 쥐는 동안 서버가 산다.
async fn window_with_server(env: &Env, main_text: &str) -> (Conn, String) {
    let mut win = env.window();
    let opened = win
        .open(env, &env.file("src/main.rs", main_text), "Rust", main_text)
        .await;
    env.wait_state("rust-analyzer", LspInstanceState::Ready)
        .await;
    (win, opened["docId"].as_str().unwrap().to_owned())
}

/// 기록에서 `method` 의 메시지들.
fn sent(record: &Path, method: &str) -> Vec<Value> {
    received(record)
        .into_iter()
        .filter(|m| m["method"] == method)
        .collect()
}

/// 완료 기준: 위치 → 결과. 툴의 줄 · 열(1 부터)은 서버에 0 부터로 가고, 서버의 답(0 부터)은 1 부터 센 줄 · 열과 프로젝트 루트
/// 기준 경로 · 그 줄의 미리보기로 돌아온다. 창이 열지 않은 파일은 디스크의 글로 `didOpen` 하고 묻고 `didClose` 한다(Q4 ①).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_definition_comes_back_one_based_from_a_file_no_window_opened() {
    let env = Env::new(EnvOptions::default());
    let lib = env.file("src/lib.rs", "// lib\npub fn helper() {}\n");
    let user_text = "fn f() {\n    helper();\n}\n";
    let user = env.file("src/user.rs", user_text);
    let record = env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        }
        .reply(
            "textDocument/definition",
            Reply::result(json!([{
                "targetUri": uri(&lib),
                "targetRange": range(1, 0, 18),
                "targetSelectionRange": range(1, 7, 13),
            }])),
        ),
    );
    let (_win, _doc) = window_with_server(&env, "fn main() {}\n").await;
    let mut agent = agent(&env);
    let got = agent
        .call(
            DEFINITION,
            json!({ "projectId": env.id, "path": "src/user.rs", "line": 2, "column": 5 }),
        )
        .await
        .unwrap();
    assert_eq!(
        got,
        json!({
            "server": "rust-analyzer",
            "locations": [{
                "path": "src/lib.rs", "external": false, "line": 2, "column": 8,
                "endLine": 2, "endColumn": 14, "preview": "pub fn helper() {}",
            }],
            "truncated": false,
            "unavailable": null,
        })
    );
    let user_uri = uri(&std::fs::canonicalize(&user).unwrap());
    let asked = sent(&record, "textDocument/definition");
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0]["params"]["textDocument"]["uri"], user_uri);
    assert_eq!(
        asked[0]["params"]["position"],
        json!({ "line": 1, "character": 4 })
    );
    let opened = sent(&record, "textDocument/didOpen");
    let user_open: Vec<&Value> = opened
        .iter()
        .filter(|m| m["params"]["textDocument"]["uri"] == user_uri)
        .collect();
    assert_eq!(user_open.len(), 1, "{opened:?}");
    assert_eq!(user_open[0]["params"]["textDocument"]["text"], user_text);
    assert_eq!(user_open[0]["params"]["textDocument"]["languageId"], "rust");
    assert!(
        eventually(Duration::from_secs(10), || {
            sent(&record, "textDocument/didClose")
                .iter()
                .any(|m| m["params"]["textDocument"]["uri"] == user_uri)
        })
        .await,
        "the file the agent asked about was not closed"
    );
    // 절대 경로도 받는다.
    let again = agent
        .call(
            DEFINITION,
            json!({ "projectId": env.id, "path": user, "line": 2, "column": 5 }),
        )
        .await
        .unwrap();
    assert_eq!(again["locations"], got["locations"]);
}

/// 창에 열린 파일은 그 웹뷰 버전(미저장 편집)으로 묻는다: `didOpen` 을 겹쳐 보내지 않고, 위치 검사 · 미리보기도 그 글 기준이다.
/// 묻고 난 뒤에도 서버에서 닫히지 않는다(창의 문서가 남았다). 루트 밖 위치는 절대 경로와 `external`, 미리보기 없음.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_open_in_a_window_is_asked_with_its_unsaved_text() {
    let env = Env::new(EnvOptions::default());
    let main_text = "fn main() {\n    helper();\n}\n";
    let outside = env.base.join("registry/vec.rs");
    std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
    std::fs::write(&outside, "pub struct Vec;\n").unwrap();
    let main = env.root.join("src/main.rs");
    let record = env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        }
        .reply(
            "textDocument/references",
            Reply::result(json!([
                { "uri": uri(&main), "range": range(1, 9, 15) },
                { "uri": uri(&outside), "range": range(0, 11, 14) },
            ])),
        ),
    );
    let (mut win, doc) = window_with_server(&env, main_text).await;
    // 둘째 줄 앞에 저장하지 않은 편집 — 디스크에는 없다. 넷째 줄도 더한다(디스크에는 셋째 줄까지).
    win.call(
        "lsp.document.change",
        json!({ "docId": doc, "version": 1, "changes": [
            { "from": 12, "to": 12, "insert": "/*a*/" },
            { "from": 33, "to": 33, "insert": "// four\n" },
        ] }),
    )
    .await
    .unwrap();
    let mut agent = agent(&env);
    let got = agent
        .call(
            REFERENCES,
            json!({ "projectId": env.id, "path": "src/main.rs", "line": 4, "column": 3 }),
        )
        .await
        .unwrap();
    let outside_real = std::fs::canonicalize(&outside).unwrap();
    assert_eq!(
        got["locations"],
        json!([
            {
                "path": "src/main.rs", "external": false, "line": 2, "column": 10,
                "endLine": 2, "endColumn": 16, "preview": "/*a*/    helper();",
            },
            {
                "path": outside_real.display().to_string(), "external": true, "line": 1, "column": 12,
                "endLine": 1, "endColumn": 15, "preview": null,
            },
        ]),
        "{got}"
    );
    assert_eq!(got["total"], 2);
    assert_eq!(got["nextCursor"], Value::Null);
    let main_uri = uri(&std::fs::canonicalize(&main).unwrap());
    let asked = sent(&record, "textDocument/references");
    assert_eq!(
        asked[0]["params"]["context"],
        json!({ "includeDeclaration": true })
    );
    assert_eq!(
        sent(&record, "textDocument/didOpen")
            .iter()
            .filter(|m| m["params"]["textDocument"]["uri"] == main_uri)
            .count(),
        1,
        "the window's document was opened twice"
    );
    // 다음 요청까지 기다려도 창의 문서는 닫히지 않는다.
    agent
        .call(
            REFERENCES,
            json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1, "includeDeclaration": false }),
        )
        .await
        .unwrap();
    assert_eq!(
        sent(&record, "textDocument/references")[1]["params"]["context"],
        json!({ "includeDeclaration": false })
    );
    assert!(sent(&record, "textDocument/didClose").is_empty());
}

/// 완료 기준: 창이 없는 프로젝트(서버가 떠 있지 않다)는 빈 결과와 까닭(`noServer`)이고, 툴은 서버를 띄우지 않는다(M5-D18).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_without_a_window_gives_an_empty_result_and_the_reason() {
    let env = Env::new(EnvOptions::default());
    env.file("src/lib.rs", "pub fn helper() {}\n");
    let record = env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        },
    );
    let mut agent = agent(&env);
    let got = agent
        .call(
            DEFINITION,
            json!({ "projectId": env.id, "path": "src/lib.rs", "line": 1, "column": 8 }),
        )
        .await
        .unwrap();
    assert_eq!(got["locations"], json!([]));
    assert_eq!(got["server"], Value::Null);
    assert_eq!(got["unavailable"]["reason"], "noServer", "{got}");
    assert!(
        got["unavailable"]["message"]
            .as_str()
            .unwrap()
            .contains("Rust"),
        "{got}"
    );
    let got = agent
        .call(
            REFERENCES,
            json!({ "projectId": env.id, "path": "src/lib.rs", "line": 1, "column": 8 }),
        )
        .await
        .unwrap();
    assert_eq!(got["unavailable"]["reason"], "noServer", "{got}");
    assert_eq!(got["total"], 0);
    assert_eq!(env.manager.spawn_count(), 0, "the tool started a server");
    assert!(env.states().is_empty(), "{:?}", env.states());
    assert!(received(&record).is_empty());
}

/// 완료 기준: 미신뢰 프로젝트는 빈 결과와 까닭(`untrusted`) — 서버가 뜨지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_untrusted_project_is_unavailable() {
    let env = Env::new(EnvOptions {
        trusted: false,
        ..EnvOptions::default()
    });
    let file = env.file("src/lib.rs", "pub fn helper() {}\n");
    env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        },
    );
    let mut win = env.window();
    win.open(&env, &file, "Rust", "pub fn helper() {}\n").await;
    let mut agent = agent(&env);
    for tool in [DEFINITION, REFERENCES] {
        let got = agent
            .call(
                tool,
                json!({ "projectId": env.id, "path": "src/lib.rs", "line": 1, "column": 8 }),
            )
            .await
            .unwrap();
        assert_eq!(got["locations"], json!([]), "{tool}");
        assert_eq!(got["unavailable"]["reason"], "untrusted", "{tool}: {got}");
    }
    assert_eq!(env.manager.spawn_count(), 0);
}

/// 완료 기준: 예산을 넘는 사용처는 예산에서 끊고 `nextCursor` 로 그 자리부터 잇는다(빠짐 · 겹침 없이). `limit` 도 쪽을 끊는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn references_over_the_budget_continue_at_the_cursor() {
    let env = Env::new(EnvOptions::default());
    let count = 1000u32;
    let line = "x".repeat(230);
    let big_text: String = (0..count).map(|i| format!("{i:04}{line}\n")).collect();
    let big = env.file("src/big.rs", &big_text);
    // 서버는 거꾸로 준다 — 툴은 경로 · 줄 차례로 늘어놓는다.
    let refs: Vec<Value> = (0..count)
        .rev()
        .map(|i| json!({ "uri": uri(&big), "range": range(i, 0, 4) }))
        .collect();
    env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        }
        .reply("textDocument/references", Reply::result(json!(refs))),
    );
    let (_win, _doc) = window_with_server(&env, "fn main() {}\n").await;
    let mut agent = agent(&env);
    let mut cursor = Value::Null;
    let mut seen = Vec::new();
    let mut pages = 0;
    loop {
        let page = agent
            .call(
                REFERENCES,
                json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 4,
                        "limit": 1000, "cursor": cursor }),
            )
            .await
            .unwrap();
        let size = serde_json::to_vec(&page).unwrap().len();
        assert!(size <= RESPONSE_BUDGET + 1024, "{size}");
        assert_eq!(page["total"], count);
        for l in page["locations"].as_array().unwrap() {
            let preview = l["preview"].as_str().unwrap();
            assert_eq!(
                l["line"].as_u64().unwrap(),
                preview[..4].parse::<u64>().unwrap() + 1
            );
            seen.push(l["line"].as_u64().unwrap());
        }
        pages += 1;
        cursor = page["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
        assert!(pages < 20);
    }
    assert!(pages > 1, "the budget never cut a page");
    assert_eq!(seen, (1..=u64::from(count)).collect::<Vec<_>>());

    // `limit` 으로 끊긴 쪽.
    let page = agent
        .call(
            REFERENCES,
            json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 4, "limit": 3 }),
        )
        .await
        .unwrap();
    let lines: Vec<u64> = page["locations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["line"].as_u64().unwrap())
        .collect();
    assert_eq!(lines, [1, 2, 3]);
    let next = page["nextCursor"].clone();
    assert!(next.is_string(), "{page}");
    let page = agent
        .call(
            REFERENCES,
            json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 4, "limit": 3, "cursor": next }),
        )
        .await
        .unwrap();
    assert_eq!(page["locations"][0]["line"], 4);
}

/// 관문과 입력: 창 · Host 의 연결은 툴을 부르지 못하고(`notAgentSession`), 없는 프로젝트 · 0 인 줄 · 열 · 루트 밖 · 없는 파일 ·
/// 파일 밖 위치 · 범위 밖 `limit` · 남의 커서는 invalid params 다. 파일 밖 위치는 서버에 아무것도 열지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_an_mcp_session_calls_and_bad_input_is_rejected() {
    let env = Env::new(EnvOptions::default());
    let record = env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        }
        .reply("textDocument/definition", Reply::result(json!([]))),
    );
    let (mut win, _doc) = window_with_server(&env, "fn main() {}\n").await;
    let lib = env.file("src/lib.rs", "ab\n");
    let ok = json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1 });
    let e = win.call(DEFINITION, ok.clone()).await.unwrap_err();
    assert_eq!(e.code, code::PERMISSION_DENIED);
    assert_eq!(e.data.unwrap()["reason"], "notAgentSession");
    let mut host = env.connect(ConnectionScope::Host);
    let e = host.call(REFERENCES, ok.clone()).await.unwrap_err();
    assert_eq!(e.code, code::PERMISSION_DENIED);

    let mut agent = agent(&env);
    let empty = agent.call(DEFINITION, ok.clone()).await.unwrap();
    assert_eq!(empty["locations"], json!([]));
    assert_eq!(empty["unavailable"], Value::Null);
    let elsewhere = env.base.join("elsewhere.rs");
    std::fs::write(&elsewhere, "fn x() {}\n").unwrap();
    let bad = [
        json!({ "projectId": "nope", "path": "src/main.rs", "line": 1, "column": 1 }),
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 0, "column": 1 }),
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 0 }),
        json!({ "projectId": env.id, "path": elsewhere, "line": 1, "column": 1 }),
        json!({ "projectId": env.id, "path": "../elsewhere.rs", "line": 1, "column": 1 }),
        json!({ "projectId": env.id, "path": "src/none.rs", "line": 1, "column": 1 }),
        json!({ "projectId": env.id, "path": "src/lib.rs", "line": 3, "column": 1 }),
        json!({ "projectId": env.id, "path": "src/lib.rs", "line": 1, "column": 4 }),
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1, "worktree": "/elsewhere" }),
    ];
    for params in bad {
        let e = agent.call(DEFINITION, params.clone()).await.unwrap_err();
        assert_eq!(e.code, code::INVALID_PARAMS, "{params}: {e:?}");
    }
    let lib_uri = uri(&std::fs::canonicalize(&lib).unwrap());
    assert!(
        sent(&record, "textDocument/didOpen")
            .iter()
            .all(|m| m["params"]["textDocument"]["uri"] != lib_uri),
        "a position outside the file still opened it"
    );
    // 줄 끝 바로 뒤(열 = 줄 길이 + 1)는 파일 안이다.
    agent
        .call(
            DEFINITION,
            json!({ "projectId": env.id, "path": "src/lib.rs", "line": 1, "column": 3 }),
        )
        .await
        .unwrap();
    for params in [
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1, "limit": 0 }),
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1, "limit": 1001 }),
        json!({ "projectId": env.id, "path": "src/main.rs", "line": 1, "column": 1, "cursor": "x" }),
    ] {
        let e = agent.call(REFERENCES, params.clone()).await.unwrap_err();
        assert_eq!(e.code, code::INVALID_PARAMS, "{params}: {e:?}");
    }
}

/// 서버에 그 URI 를 연 횟수 · 닫은 횟수.
fn opens_and_closes(record: &Path, uri: &str) -> (usize, usize) {
    let count = |method: &str| {
        sent(record, method)
            .iter()
            .filter(|m| m["params"]["textDocument"]["uri"] == uri)
            .count()
    };
    (
        count("textDocument/didOpen"),
        count("textDocument/didClose"),
    )
}

/// 묻는 동안 창이 같은 파일을 열고 닫아도 서버는 그 URI 를 겹쳐 열거나 일찍 닫지 않는다(서버는 같은 URI 의 `didOpen` 을 겹쳐
/// 받지 않는다 — `Synced`): ① 에이전트가 잠시 연 파일을 창이 열면 `didOpen` 없이 창의 글이 서버 텍스트가 되고, 에이전트가 끝나도
/// 닫히지 않는다(창의 문서가 남았다) — 창이 닫을 때 한 번 닫힌다. ② 창이 연 파일을 묻는 동안 창이 닫으면 에이전트가 끝날 때 한 번
/// 닫힌다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_window_opening_or_closing_the_file_meanwhile_keeps_one_open_on_the_server() {
    let env = Env::new(EnvOptions::default());
    let text = "fn f() {}\n";
    let file = env.file("src/f.rs", text);
    let record = env.fake(
        "rust-analyzer",
        Scenario {
            capabilities: caps(),
            ..Scenario::default()
        }
        .reply(
            "textDocument/definition",
            Reply::result(json!([])).delayed(400),
        ),
    );
    let (_win, _doc) = window_with_server(&env, "fn main() {}\n").await;
    let file_uri = uri(&std::fs::canonicalize(&file).unwrap());
    let mut agent = agent(&env);
    let ask = json!({ "projectId": env.id, "path": "src/f.rs", "line": 1, "column": 4 });
    let asked = |n: usize| {
        let record = record.clone();
        move || sent(&record, "textDocument/definition").len() >= n
    };

    // ①
    let id = agent.send(DEFINITION, ask.clone());
    assert!(eventually(Duration::from_secs(10), asked(1)).await);
    let mut other = env.window();
    let edited = "fn f() { /* unsaved */ }\n";
    let opened = other.open(&env, &file, "Rust", edited).await;
    agent.response(id).await.unwrap();
    // 창의 문서가 서버 텍스트의 주인이 됐다 — 전체 텍스트로 바뀌었다.
    assert!(
        eventually(Duration::from_secs(10), || {
            sent(&record, "textDocument/didChange")
                .iter()
                .any(|m| m["params"]["contentChanges"][0]["text"] == edited)
        })
        .await
    );
    assert_eq!(opens_and_closes(&record, &file_uri), (1, 0));
    other
        .call("lsp.document.close", json!({ "docId": opened["docId"] }))
        .await
        .unwrap();
    assert!(
        eventually(Duration::from_secs(10), || opens_and_closes(
            &record, &file_uri
        ) == (1, 1))
        .await,
        "{:?}",
        opens_and_closes(&record, &file_uri)
    );

    // ②
    let opened = other.open(&env, &file, "Rust", text).await;
    let id = agent.send(DEFINITION, ask.clone());
    assert!(eventually(Duration::from_secs(10), asked(2)).await);
    other
        .call("lsp.document.close", json!({ "docId": opened["docId"] }))
        .await
        .unwrap();
    // 서버가 창의 닫기 뒤에 보낸 메시지(다른 파일의 `didOpen`)를 받을 때까지 기다린다 — 그 전에 보낸 `didClose` 는 기록에 있다.
    let g = env.file("src/g.rs", "fn g() {}\n");
    other.open(&env, &g, "Rust", "fn g() {}\n").await;
    let g_uri = uri(&std::fs::canonicalize(&g).unwrap());
    assert!(
        eventually(Duration::from_secs(10), || opens_and_closes(
            &record, &g_uri
        )
        .0 == 1)
        .await
    );
    assert_eq!(opens_and_closes(&record, &file_uri), (2, 1));
    agent.response(id).await.unwrap();
    assert!(
        eventually(Duration::from_secs(10), || opens_and_closes(
            &record, &file_uri
        ) == (2, 2))
        .await,
        "{:?}",
        opens_and_closes(&record, &file_uri)
    );
}
