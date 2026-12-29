//! SSH 단계, 흐름 속 흐름, 이어서 하기(25-flow-plan.md). 서버 설정, 주소 풀기, 운영 판정, 보내는 규약은 모두 진짜이고 `ssh` 실행 파일만
//! 가짜다 — 원격 대신 이 컴퓨터의 `sh` 가 받는다. 진짜 sshd 는 `mise run test-ssh`.

use std::os::unix::fs::PermissionsExt;

use super::*;

/// 원격 대신 이 컴퓨터의 `sh` 로 보내는 `ssh`.
pub(in crate::mcp_tests) const FAKE: &str = r#"#!/bin/sh
for a in "$@"; do [ "$a" = -G ] && exec /usr/bin/ssh "$@"; done
here=$(dirname "$0")
echo sent >> "$here/sent"
mode=$(cat "$here/mode" 2>/dev/null)
case "$mode" in lost|silent)
  read -r l; n=${l##* }
  printf '\n%s:ready\n' "$n" ;;
esac
case "$mode" in
silent) sh >/dev/null 2>&1; exit 255 ;;
lost)
  read -r _
  printf '\n%s:begin\n' "$n"
  printf '\n%s:begin\n' "$n" >&2
  exit 255 ;;
closed) exit 255 ;;
hang) exec sleep 60 ;;
once)
  echo hang > "$here/mode"
  exec sh ;;
*) exec sh ;;
esac
"#;

struct Servers {
    e: Env,
}

impl std::ops::Deref for Servers {
    type Target = Env;
    fn deref(&self) -> &Env {
        &self.e
    }
}

/// 이 칸들로 저장한 서버 하나.
fn entry(host: &ToolHost, name: &str, access: &str) -> String {
    let config = host.paths.config.join("ssh_config");
    format!(
        "[[remote_hosts]]\nnickname = \"{name}\"\nhost = \"{name}.example.com\"\nusername = \"dev\"\nssh_args = [\"-F\", {config:?}]\n{access}\n"
    )
}

impl Servers {
    async fn new(access: &str) -> Self {
        let e = Env::new(ON).await;
        let bin = e.host.paths.config.join("test-bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("ssh"), FAKE).unwrap();
        std::fs::set_permissions(bin.join("ssh"), PermissionsExt::from_mode(0o700)).unwrap();
        std::fs::write(
            e.host.paths.config.join("ssh_config"),
            "Host *\n  IdentityAgent none\n",
        )
        .unwrap();
        let s = Self { e };
        s.servers(&[("box", access)]);
        s
    }

    fn servers(&self, list: &[(&str, &str)]) {
        let list: String = list.iter().map(|(n, a)| entry(&self.host, n, a)).collect();
        self.host
            .global_settings(&format!("{ON}[mcp.tools]\nssh_run = true\n{list}"));
    }

    fn bin(&self, name: &str) -> PathBuf {
        self.host.paths.config.join("test-bin").join(name)
    }

    fn mode(&self, mode: &str) {
        std::fs::write(self.bin("mode"), mode).unwrap();
    }

    fn sent(&self) -> usize {
        std::fs::read_to_string(self.bin("sent")).map_or(0, |t| t.lines().count())
    }

    /// 원격이 적은 것.
    fn wrote(&self) -> String {
        std::fs::read_to_string(self.root.join("remote")).unwrap_or_default()
    }

    /// 원격의 파일에 첫 인자를 덧붙이는 단계.
    fn ssh(&self, id: &str, host: &str, value: &str, more: &str) -> String {
        format!(
            "[[steps]]\nid = \"{id}\"\ntype = \"ssh\"\nhost = \"{host}\"\nscript = 'printf \"%s|\" \"$2\" >> \"$1\"'\nargs = [{:?}, \"{value}\"]\n{more}",
            self.root.join("remote")
        )
    }

    async fn person_ran(&self, id: &str) {
        let (_, run) = self.window_runs(id, json!({})).await;
        self.ended(&run).await;
    }

    async fn resume_plan(&self, run: &str) -> Value {
        let p = json!({ "projectId": self.id, "runId": run });
        self.window("flow.resumePlan", p).await.unwrap()
    }

    async fn resume(&self, run: &str, plan: &Value, checked: bool) -> Result<String, Value> {
        let p = json!({ "projectId": self.id, "runId": run, "confirmed": plan["confirm"]["hash"], "checked": checked });
        let info = self.window("flow.resume", p).await?;
        Ok(info["runId"].as_str().unwrap().to_owned())
    }
}

fn calls(id: &str, flow: &str, more: &str) -> String {
    format!("[[steps]]\nid = \"{id}\"\ntype = \"flow\"\nflow = \"{flow}\"\n{more}")
}

const OPEN: &str = "agent = true\nagent_approval = ";

/// 닫힌 서버는 없는 서버와 같은 오류이고, 운영 서버는 네 방식 모두에서 막힌다. 안쪽 흐름으로 불러도, 다른 이름으로 저장했어도 같다. 묻지 않고
/// 아무것도 보내지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_opens_no_way_to_a_closed_or_production_server() {
    let e = Servers::new("").await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write("up", &e.ssh("s", "box", "a", ""));
    e.write("gone", &e.ssh("s", "nope", "a", ""));
    e.write("outer", &calls("c", "up", ""));
    let answer = |id: &'static str| {
        let (agent, e) = (&agent, &e);
        async move {
            let ran = agent.call("flow_run", e.run(id)).await;
            let seen = agent
                .call("flow_preview", json!({ "projectId": e.id, "id": id }))
                .await;
            assert_eq!((ran.is_error, seen.is_error), (Some(true), Some(true)));
            assert_eq!(
                text(&ran).contains("no saved server"),
                text(&seen).contains("no saved server")
            );
            text(&ran)
        }
    };
    let closed = answer("up").await;
    assert_eq!(closed.replace("box", "nope"), answer("gone").await);
    assert_eq!(closed, answer("outer").await);
    // 검사와 목록도 서버가 있는지 말하지 않는다.
    let list = Value::Object(ok(&agent
        .call("flow_list", json!({ "projectId": e.id }))
        .await));
    assert!(
        list["flows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["problem"].is_null()),
        "{list}"
    );
    for rule in ["ask", "saved", "session", "never"] {
        let open = format!("{OPEN}\"{rule}\"");
        e.servers(&[("box", &format!("{open}\nproduction = true"))]);
        assert!(answer("up").await.contains("production"), "{rule}");
        assert!(answer("outer").await.contains("production"), "{rule}");
        // 같은 주소를 다른 이름으로 열어 두었다.
        let twin = entry(&e.host, "box", "production = true")
            .replace("nickname = \"box\"", "nickname = \"twin\"");
        e.host
            .global_settings(&format!("{ON}{}{twin}", entry(&e.host, "box", &open)));
        assert!(answer("up").await.contains("production"), "{rule}");
    }
    not_asked(&mut window).await;
    assert_eq!(e.sent(), 0);
    agent.close().await;
}

/// 방식마다: 매번, 본 그대로일 때만, 서버의 허락으로, 묻지 않음.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ssh_step_asks_as_the_person_chose_for_that_server() {
    let e = Servers::new("").await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write("up", &e.ssh("s", "box", "a", ""));
    e.person_ran("up").await;

    e.servers(&[("box", &format!("{OPEN}\"ask\""))]);
    for _ in 0..2 {
        // 사람이 본 흐름이어도 묻는다.
        let (result, request) = e.agent_runs(&agent, &mut window, "up", "once").await;
        assert!(!request.answers.contains(&McpApprovalAnswer::Session));
        e.ended(&run_id(&result)).await;
    }

    e.servers(&[("box", &format!("{OPEN}\"saved\""))]);
    let run = run_id(&agent.call("flow_run", e.run("up")).await);
    assert_eq!(e.ended(&run).await["state"], "done");
    e.write("up", &e.ssh("s", "box", "b", ""));
    let (result, _) = e.agent_runs(&agent, &mut window, "up", "deny").await;
    assert_eq!(result.is_error, Some(true));
    assert_eq!(e.wrote(), "a|a|a|a|");

    e.servers(&[("box", &format!("{OPEN}\"never\""))]);
    let run = run_id(&agent.call("flow_run", e.run("up")).await);
    assert_eq!(e.ended(&run).await["state"], "done");
    assert_eq!(e.wrote(), "a|a|a|a|b|");
    // 묻지 않은 것도 요청 이력에 늘 보인다. 원문은 없다.
    let list = json!({ "projectId": e.id });
    let history = e.window("mcp.requests.list", list).await.unwrap();
    let rows = history["entries"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .filter(|r| r["tool"] == "flow_run" && r["approval"] == "policy")
            .count(),
        2,
        "{history}"
    );
    assert!(!history.to_string().contains("printf"), "{history}");
    agent.close().await;
}

/// 「세션 동안」 은 서버의 허락이다: `ssh_run` 과 서로 통하고, 하는 일이 그 서버의 명령뿐인 흐름에서만 고를 수 있다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_allowance_is_for_the_server_and_only_for_flows_that_do_nothing_else() {
    let open = format!("{OPEN}\"session\"");
    let e = Servers::new(&open).await;
    e.servers(&[
        ("box", &open),
        ("other", &open),
        ("free", &format!("{OPEN}\"never\"")),
    ]);
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let up = e.ssh("s", "box", "a", "");
    e.write("up", &up);
    for (id, more) in [
        ("two", e.ssh("t", "other", "b", "")),
        ("mixed", e.ssh("t", "free", "b", "")),
        ("command", TOUCH.to_owned()),
        ("write", WRITE.to_owned()),
    ] {
        e.write(id, &format!("{up}{more}"));
        let (_, request) = e.agent_runs(&agent, &mut window, id, "deny").await;
        assert!(
            !request.answers.contains(&McpApprovalAnswer::Session),
            "{id}"
        );
    }
    let (result, request) = e.agent_runs(&agent, &mut window, "up", "session").await;
    assert!(request.answers.contains(&McpApprovalAnswer::Session));
    e.ended(&run_id(&result)).await;
    e.ended(&run_id(&agent.call("flow_run", e.run("up")).await))
        .await;
    let command = json!({ "projectId": e.id, "host": "box", "script": "true" });
    ok(&agent.call("ssh_run", command).await);
    // 허락은 섞인 흐름에 닿지 않는다.
    let (result, _) = e.agent_runs(&agent, &mut window, "write", "deny").await;
    assert_eq!(result.is_error, Some(true));
    let second = e.agent().await;
    let (result, _) = e.agent_runs(&second, &mut window, "up", "deny").await;
    assert_eq!(result.is_error, Some(true));
    second.close().await;
    agent.close().await;
}

/// 앞 단계의 값이 든 SSH 명령은 「확인 없이」 에서도 보낼 그대로를 보이고 묻는다. 안쪽 흐름의 입력으로 이름을 바꿔도 같다. 값은 인자 하나로
/// 도착한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_command_filled_by_an_earlier_step_is_always_shown_first() {
    let e = Servers::new(&format!("{OPEN}\"never\"")).await;
    let agent = e.agent().await;
    let needs = "needs = [\"notes\"]\n";
    e.write(
        "direct",
        &format!(
            "{READ}{}",
            e.ssh("s", "box", "${steps.notes.rows.0.note}", needs)
        ),
    );
    e.write(
        "inner",
        &format!(
            "[inputs.v]\ntype = \"string\"\n{}",
            e.ssh("s", "box", "${inputs.v}", "")
        ),
    );
    let fill = format!("{needs}inputs = {{ v = \"${{steps.notes.rows.0.note}}\" }}\n");
    e.write("renamed", &format!("{READ}{}", calls("c", "inner", &fill)));
    for id in ["direct", "renamed"] {
        for allow in [false, true] {
            let before = e.sent();
            let run = run_id(&agent.call("flow_run", e.run(id)).await);
            let status = e.until(&run, &["asking"]).await;
            assert_eq!(e.sent(), before, "{id}: it was sent before the answer");
            let ask = &status["ask"];
            assert_eq!(ask["kind"], "ssh", "{ask}");
            assert_eq!(ask["ssh"]["args"][1], NASTY);
            assert!(
                ask["ssh"]["address"]
                    .as_str()
                    .unwrap()
                    .contains("dev@box.example.com")
            );
            e.answer(&run, ask, allow).await.unwrap();
            let end = e.ended(&run).await;
            assert_eq!(end["state"], if allow { "done" } else { "failed" }, "{end}");
            assert_eq!(e.sent(), before + usize::from(allow));
        }
    }
    assert_eq!(e.wrote(), format!("{NASTY}|{NASTY}|"));
    assert!(!e.ran("pwned"));
    // 값이 입력에서만 왔으면 시작할 때 다 보았다.
    e.write("plain", &calls("c", "inner", "inputs = { v = \"x\" }\n"));
    let run = run_id(&agent.call("flow_run", e.run("plain")).await);
    assert_eq!(e.ended(&run).await["state"], "done");
    agent.close().await;
}

/// 운영 서버: 사람도 매번 확인하고, 앞 단계의 값이 든 명령은 사람의 흐름에서도 보이고 묻는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_person_confirms_a_production_server_every_time() {
    let e = Servers::new("").await;
    let filled = e.ssh(
        "s",
        "box",
        "${steps.notes.rows.1.note}",
        "needs = [\"notes\"]\n",
    );
    e.write("up", &format!("{READ}{filled}"));
    assert!(e.window_runs("up", json!({})).await.0.is_some());
    assert!(
        e.window_runs("up", json!({})).await.0.is_none(),
        "seen already"
    );
    // 본 뒤에 운영 서버가 되었으면 그 확인으로는 돌지 않는다.
    let mut confirmed = e.run("up");
    confirmed["confirmed"] = e.window("flow.plan", e.run("up")).await.unwrap()["hash"].clone();
    e.servers(&[("box", "production = true")]);
    assert_eq!(
        e.window("flow.run", confirmed).await.unwrap_err()["code"],
        7201
    );
    for _ in 0..2 {
        let (asked, run) = e.window_runs("up", json!({})).await;
        let asked = asked.expect("a production server is confirmed every time");
        assert_eq!(asked["productionServer"], true);
        assert_eq!(asked["changes"][2]["ssh"]["production"], true, "{asked}");
        let status = e.until(&run, &["asking"]).await;
        assert_eq!(status["ask"]["ssh"]["args"][1], "two");
        e.answer(&run, &status["ask"], true).await.unwrap();
        assert_eq!(e.ended(&run).await["state"], "done");
    }
}

/// 안쪽 흐름의 SQL, 명령, 서버, 쓰기, 바뀔 행 수가 바깥의 승인에 모두 보인다. 안쪽만 고쳐 바깥의 허락을 넓히지 못한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn everything_inside_is_shown_and_approved_with_the_outer_flow() {
    let e = Servers::new(&format!("{OPEN}\"saved\"")).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    e.write(
        "deep",
        &format!("{TOUCH}{}{WRITE}", e.ssh("s", "box", "a", "")),
    );
    e.write("mid", &calls("m", "deep", ""));
    e.write("outer", &calls("o", "mid", ""));
    let (result, request) = e.agent_runs(&agent, &mut window, "outer", "deny").await;
    assert_eq!(result.is_error, Some(true));
    assert!(!request.answers.contains(&McpApprovalAnswer::Session));
    let changes = serde_json::to_value(&request.plan.changes).unwrap();
    let steps: Vec<&Value> = changes
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "flowStep")
        .collect();
    let places: Vec<(&str, usize)> = steps
        .iter()
        .map(|s| {
            (
                s["id"].as_str().unwrap(),
                s["inside"].as_array().unwrap().len(),
            )
        })
        .collect();
    assert_eq!(
        places,
        [("o", 0), ("m", 1), ("touch", 2), ("s", 2), ("mark", 2)]
    );
    assert_eq!(steps[2]["command"]["program"], "touch");
    assert_eq!(steps[3]["ssh"]["host"], "box");
    assert_eq!(
        (&steps[4]["writes"], &steps[4]["expectRows"]),
        (&json!(true), &json!(1))
    );
    assert_eq!(changes.as_array().unwrap().last().unwrap()["kind"], "sql");
    assert!(changes.to_string().contains("update t set note"));

    // 승인을 기다리는 사이에 안쪽만 바뀌면 돌지 않는다.
    let (result, ()) = tokio::join!(agent.call("flow_run", e.run("outer")), async {
        let request = next_request(&mut window).await;
        e.write("deep", &WRITE.replace("where id = 2", ""));
        let answer = json!({ "id": request.id, "answer": "once" });
        e.window("mcp.approval.answer", answer).await.unwrap();
    });
    assert_eq!(result.is_error, Some(true), "{}", text(&result));
    assert_eq!(
        (e.notes(), e.sent()),
        (vec![NASTY.to_owned(), "two".to_owned()], 0)
    );

    // 쓰기 없는 안쪽을 사람이 봤어도, 바뀌면 다시 묻는다.
    e.write("deep", TOUCH);
    e.person_ran("outer").await;
    let run = run_id(&agent.call("flow_run", e.run("outer")).await);
    e.ended(&run).await;
    e.write("deep", &TOUCH.replace("\"ran\"", "\"other\""));
    let (result, _) = e.agent_runs(&agent, &mut window, "outer", "deny").await;
    assert_eq!(result.is_error, Some(true));
    assert!(!e.ran("other"));
    agent.close().await;
}

/// 고리는 저장과 실행에서 모두 거절한다. 도는 사이에 안쪽 파일이 바뀌면 다음 단계 앞에서 멈춘다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_circle_is_refused_and_a_change_inside_stops_the_outer_flow() {
    let e = Env::new(ON).await;
    let agent = e.agent().await;
    e.write("b", &calls("x", "a", ""));
    let save = json!({ "projectId": e.id, "id": "a", "text": flow(&calls("x", "b", "")) });
    refused(
        &agent.call("flow_upsert", save.clone()).await,
        "calling itself",
    );
    assert!(e.window("flow.save", save).await.is_err());
    e.write("a", &calls("x", "b", ""));
    refused(&agent.call("flow_run", e.run("a")).await, "calling itself");
    assert!(e.window("flow.plan", e.run("a")).await.is_err());

    let ask = "[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nmessage = \"Go on?\"\n";
    e.write(
        "inner",
        &format!(
            "{ask}{}",
            TOUCH.replace("type =", "needs = [\"ok\"]\ntype =")
        ),
    );
    e.write("outer", &calls("c", "inner", ""));
    let (_, run) = e.window_runs("outer", json!({})).await;
    let status = e.until(&run, &["asking"]).await;
    assert_eq!(status["ask"]["step"], "c/ok");
    e.write(
        "inner",
        &format!(
            "{ask}{}",
            TOUCH
                .replace("type =", "needs = [\"ok\"]\ntype =")
                .replace("ran", "ran2")
        ),
    );
    let end = e.ended(&run).await;
    assert_eq!(
        (&end["state"], &end["steps"][1]["reason"]),
        (&json!("failed"), &json!("changed")),
        "{end}"
    );
    assert!(!e.ran("ran") && !e.ran("ran2"));
    agent.close().await;
}

/// 도는 중에 끊긴 명령은 실패도 성공도 아니다. 다시 하지 않고, 잇는 것은 사람이 확인한 뒤에만 된다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_connection_is_unknown_and_goes_on_only_after_the_person_checked() {
    let e = Servers::new("").await;
    e.mode("lost");
    let more = "needs = [\"touch\"]\nretry = 3\nidempotent = true\n";
    let after = "[[steps]]\nid = \"end\"\ntype = \"command\"\nprogram = \"touch\"\nargs = [\"after\"]\nneeds = [\"s\"]\n";
    e.write(
        "up",
        &format!("{TOUCH}{}{after}", e.ssh("s", "box", "a", more)),
    );
    let (_, run) = e.window_runs("up", json!({})).await;
    let end = e.ended(&run).await;
    assert_eq!(end["state"], "unknown", "{end}");
    assert_eq!(
        (&end["steps"][1]["state"], &end["steps"][1]["reason"]),
        (&json!("unknown"), &json!("mayStillRun"))
    );
    assert_eq!((e.sent(), e.ran("after")), (1, false));
    // 실행의 끝에도 끝 코드가 없다.
    let list = e
        .window("run.list", json!({ "projectId": e.id }))
        .await
        .unwrap();
    let info = list["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["runId"] == run)
        .unwrap();
    assert_eq!(info["exit"]["code"], Value::Null);
    assert_eq!(
        info["exit"]["remote"],
        json!({ "reason": "connectionLost", "mayStillRun": true, "started": null, "connectTimedOut": false })
    );

    e.mode("");
    let plan = e.resume_plan(&run).await;
    assert_eq!(
        (&plan["unknown"], &plan["kept"]),
        (&json!("s"), &json!(["touch"]))
    );
    assert!(e.resume(&run, &plan, false).await.is_err());
    let next = e.resume(&run, &plan, true).await.unwrap();
    assert_eq!(e.ended(&next).await["state"], "done");
    assert_eq!(
        (e.sent(), e.wrote().as_str(), e.ran("after")),
        (2, "a|", true)
    );
    // 붙지 못한 것은 실패다 — 아무것도 돌지 않았다.
    // 다시 하기는 끈다. 켜면 그 간격(14초)을 실제로 기다린다.
    e.mode("closed");
    let once = e.ssh("s", "box", "a", "needs = [\"touch\"]\n");
    e.write("once", &format!("{TOUCH}{once}{after}"));
    let (_, run) = e.window_runs("once", json!({})).await;
    let end = e.ended(&run).await;
    assert_eq!(
        (&end["state"], &end["steps"][1]["reason"]),
        (&json!("failed"), &json!("server")),
        "{end}"
    );
}

/// 돌았는데 답이 하나도 오지 않은 명령도 모르는 것이다. 연결하지 못한 것으로 적으면 저절로, 또는 묻지 않고 두 번 돌린다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_that_ran_without_an_answer_is_not_run_again_unasked() {
    let e = Servers::new("").await;
    e.mode("silent");
    let again = "needs = [\"touch\"]\nretry = 3\nidempotent = true\n";
    e.write("up", &format!("{TOUCH}{}", e.ssh("s", "box", "a", again)));
    let (_, run) = e.window_runs("up", json!({})).await;
    let end = e.ended(&run).await;
    assert_eq!(
        (&end["state"], &end["steps"][1]["reason"]),
        (&json!("unknown"), &json!("mayStillRun")),
        "{end}"
    );
    assert_eq!((e.sent(), e.wrote().as_str()), (1, "a|"));
    e.mode("");
    let plan = e.resume_plan(&run).await;
    assert_eq!(plan["unknown"], "s");
    assert!(e.resume(&run, &plan, false).await.is_err());
    assert_eq!((e.sent(), e.wrote().as_str()), (1, "a|"));
}

/// 연결이 늦으면 그렇다고 알리고, 그 서버의 제한이 지나면 「돌지 않음」 으로 끝난다. 다시 연결하기까지의 기다림도 알린다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_says_that_it_still_connects_and_ends_at_the_limit_of_its_server() {
    let e = Servers::new("connect_timeout = \"5s\"").await;
    e.mode("hang");
    let again = "needs = [\"touch\"]\nretry = 1\nidempotent = true\n";
    e.write("up", &format!("{TOUCH}{}", e.ssh("s", "box", "a", again)));
    let (_, run) = e.window_runs("up", json!({})).await;
    let mut seen: Vec<String> = Vec::new();
    let since = std::time::Instant::now();
    let end = loop {
        let status = e.status(&run).await;
        let step = &status["steps"][1];
        if let Some(kind) = step["phase"]["kind"].as_str() {
            assert_eq!(step["state"], "running", "{status}");
            assert_eq!(
                step["phase"]["limitSecs"],
                if kind == "connecting" { 5 } else { 1 }
            );
            let now = format!("{kind} {}", step["tries"]);
            if seen.last() != Some(&now) {
                seen.push(now);
            }
        }
        if status["state"] == "failed" {
            break status;
        }
        assert!(since.elapsed() < Duration::from_secs(60), "{status}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    // 시도의 수는 다시 할 때부터 알린다.
    assert_eq!(seen, ["connecting 0", "retryWait 1", "connecting 2"]);
    let step = &end["steps"][1];
    assert_eq!(
        (
            &step["reason"],
            &step["connectLimitSecs"],
            &step["tries"],
            &step["phase"]
        ),
        (
            &json!("connectTimedOut"),
            &json!(5),
            &json!(2),
            &Value::Null
        ),
        "{end}"
    );
    assert_eq!(e.wrote(), "");
    let plan = e.resume_plan(&run).await;
    assert_eq!(
        (&plan["unknown"], &plan["problem"]),
        (&Value::Null, &Value::Null)
    );
}

/// 연결되기 전에 멈춘 단계는 돌지 않은 것이 확실하다. 이을 때 확인했느냐고 묻지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_stopped_while_it_connects_did_not_run() {
    let e = Servers::new("").await;
    e.mode("hang");
    let step = e.ssh("s", "box", "a", "needs = [\"touch\"]\n");
    e.write("up", &format!("{TOUCH}{step}"));
    let (_, run) = e.window_runs("up", json!({})).await;
    let since = std::time::Instant::now();
    while e.status(&run).await["steps"][1]["phase"]["kind"] != "connecting" {
        assert!(since.elapsed() < Duration::from_secs(30));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let stop = json!({ "projectId": e.id, "runId": run });
    e.window("run.stop", stop).await.unwrap();
    let end = e.ended(&run).await;
    assert_eq!(
        (
            &end["state"],
            &end["steps"][1]["state"],
            &end["steps"][1]["reason"]
        ),
        (&json!("stopped"), &json!("stopped"), &json!("notStarted")),
        "{end}"
    );
    e.mode("");
    let plan = e.resume_plan(&run).await;
    assert_eq!(plan["unknown"], Value::Null);
    let next = e.resume(&run, &plan, false).await.unwrap();
    assert_eq!(e.ended(&next).await["state"], "done");
    assert_eq!(e.wrote(), "a|");
}

/// 돌고 실패한 명령을 다시 하다 연결 시간이 다 되면, 상태와 기록의 로그가 앞 시도에서 돌았다고 한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_that_never_connects_says_that_the_first_try_ran() {
    let e = Servers::new("connect_timeout = \"5s\"").await;
    e.mode("once");
    let again = "needs = [\"touch\"]\nretry = 1\nidempotent = true\n";
    let fails = e.ssh("s", "box", "a", again);
    let fails = fails.replace(">> \"$1\"'", ">> \"$1\"; exit 1'");
    e.write("up", &format!("{TOUCH}{fails}"));
    let (_, run) = e.window_runs("up", json!({})).await;
    let mut connecting = Value::Null;
    let since = std::time::Instant::now();
    let end = loop {
        let status = e.status(&run).await;
        let step = &status["steps"][1];
        if step["tries"] == 2 && step["phase"]["kind"] == "connecting" {
            connecting = step["ranBefore"].clone();
        }
        if status["state"] == "failed" {
            break status;
        }
        assert!(since.elapsed() < Duration::from_secs(60), "{status}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(connecting, true);
    let step = &end["steps"][1];
    assert_eq!(
        (&step["reason"], &step["ranBefore"]),
        (&json!("connectTimedOut"), &json!(true)),
        "{end}"
    );
    assert!(
        end["error"]
            .as_str()
            .unwrap()
            .contains("an earlier try ran")
    );
    assert_eq!(e.wrote(), "a|");
}

/// 앞 시도에서 명령이 돌았으면, 다시 하다 연결 전에 멈춰도 「돌지 않음」 이라고 하지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_stopped_while_it_connects_does_not_deny_the_first_try() {
    let e = Servers::new("").await;
    e.mode("once");
    let again = "needs = [\"touch\"]\nretry = 1\nidempotent = true\n";
    let fails = e.ssh("s", "box", "a", again);
    let fails = fails.replace(">> \"$1\"'", ">> \"$1\"; exit 1'");
    e.write("up", &format!("{TOUCH}{fails}"));
    let (_, run) = e.window_runs("up", json!({})).await;
    let since = std::time::Instant::now();
    loop {
        let step = e.status(&run).await["steps"][1].clone();
        if step["tries"] == 2 && step["phase"]["kind"] == "connecting" {
            break;
        }
        assert!(since.elapsed() < Duration::from_secs(30), "{step}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(e.wrote(), "a|");
    let stop = json!({ "projectId": e.id, "runId": run });
    e.window("run.stop", stop).await.unwrap();
    let step = e.ended(&run).await["steps"][1].clone();
    assert_eq!(
        (&step["state"], &step["reason"]),
        (&json!("stopped"), &Value::Null)
    );
}

/// 센 파일에 한 줄을 적는 단계.
fn count(id: &str, needs: &str) -> String {
    format!(
        "[[steps]]\nid = \"{id}\"\ntype = \"command\"\nprogram = \"sh\"\nargs = [\"-c\", \"echo {id} >> count; test -e go-{id}\"]\n{needs}"
    )
}

fn counted(e: &Env) -> Vec<String> {
    let text = std::fs::read_to_string(e.root.join("count")).unwrap_or_default();
    text.lines().map(str::to_owned).collect()
}

/// 이어서 하기: 끝난 단계는 다시 하지 않고(안쪽 흐름의 것도), 한 번만 잇고, 또 실패하면 그 실행을 잇는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_flow_goes_on_once_from_the_step_that_failed() {
    let e = Env::new(ON).await;
    let root = e.root.clone();
    let go = |id: &str| std::fs::write(root.join(format!("go-{id}")), "").unwrap();
    e.write(
        "inner",
        &format!("{}{}", count("x", ""), count("y", "needs = [\"x\"]\n")),
    );
    let outer = format!(
        "{}{}{}",
        count("a", ""),
        calls("c", "inner", "needs = [\"a\"]\n"),
        count("z", "needs = [\"c\"]\n")
    );
    e.write("outer", &outer);
    let s = Servers { e };
    let e = &s.e;
    go("a");
    go("x");
    let (_, run) = e.window_runs("outer", json!({})).await;
    assert_eq!(e.ended(&run).await["resumable"], true);
    let plan = s.resume_plan(&run).await;
    assert_eq!(plan["kept"], json!(["a", "c/x"]));
    assert_eq!(
        (&plan["problem"], &plan["unknown"]),
        (&Value::Null, &Value::Null)
    );
    assert!(plan["endedAt"].as_u64().unwrap() > 1_700_000_000_000);
    assert_eq!(plan["confirm"]["everyTime"], true);
    let shown: Vec<&str> = plan["confirm"]["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    assert_eq!(shown, ["c", "y", "z"], "only what runs is shown");
    assert_eq!(plan["values"], json!([]), "nothing uses an earlier result");
    // 두 번 눌러도 하나만 돈다.
    go("y");
    let (one, two) = tokio::join!(s.resume(&run, &plan, false), s.resume(&run, &plan, false));
    assert_eq!(
        usize::from(one.is_ok()) + usize::from(two.is_ok()),
        1,
        "{one:?} {two:?}"
    );
    let next = one.or(two).unwrap();
    let end = e.ended(&next).await;
    assert_eq!(end["state"], "failed");
    assert_eq!(counted(e), ["a", "x", "y", "y", "z"]);
    assert_eq!(s.resume_plan(&run).await["problem"], "gone");
    // 이은 실행을 잇는다.
    go("z");
    let plan = s.resume_plan(&next).await;
    assert_eq!(plan["kept"], json!(["a", "c"]));
    let last = s.resume(&next, &plan, false).await.unwrap();
    assert_eq!(e.ended(&last).await["state"], "done");
    assert_eq!(counted(e), ["a", "x", "y", "y", "z", "z"]);
    assert_eq!(e.status(&last).await["resumable"], false);
}

/// 확인 창에는 앞 결과로 실제로 들어갈 값이 나온다. 부르는 흐름의 안까지 따라가고, 거절의 오류와 실행 기록에는 싣지 않는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_values_that_go_into_the_remaining_steps_are_shown_only_to_the_person() {
    const SAID: &str = "said-9f3";
    let e = Env::new(ON).await;
    let step = |id: &str, args: &str, needs: &str| {
        format!(
            "[[steps]]\nid = \"{id}\"\ntype = \"command\"\nprogram = \"sh\"\nargs = [\"-c\", {args}]\n{needs}"
        )
    };
    e.write(
        "inner",
        &format!(
            "[inputs]\nword = {{ type = \"string\" }}\n{}",
            step("x", "'test -e go', \"x\", \"${inputs.word}\"", "")
        ),
    );
    e.write(
        "outer",
        &format!(
            "{}{}inputs = {{ word = \"<${{steps.a.text}}>\" }}\n{}",
            step("a", &format!("\"printf {SAID}\""), ""),
            calls("c", "inner", "needs = [\"a\"]\n"),
            step(
                "z",
                "'exit 0', \"z\", \"${steps.a.text}\"",
                "needs = [\"a\"]\n"
            )
        ),
    );
    let s = Servers { e };
    let e = &s.e;
    let (_, run) = e.window_runs("outer", json!({})).await;
    assert_eq!(e.ended(&run).await["state"], "failed");
    let plan = s.resume_plan(&run).await;
    let known: Vec<_> = plan["values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            let text = |k: &str| v[k].as_str().unwrap().to_owned();
            (text("step"), text("written"), text("text"))
        })
        .collect();
    let want =
        |step: &str, written: &str, text: String| (step.to_owned(), written.to_owned(), text);
    assert_eq!(
        known,
        [
            want("c", "${steps.a.text}", SAID.into()),
            want("c/x", "${inputs.word}", format!("<{SAID}>")),
            want("z", "${steps.a.text}", SAID.into()),
        ]
    );
    // 본 것과 다르면 거절한다. 그 답에는 값이 없다.
    let mut other = plan.clone();
    other["confirm"]["hash"] = json!("0".repeat(64));
    let refused = s.resume(&run, &other, false).await.unwrap_err();
    assert_eq!(refused["code"], 7201);
    assert!(!refused.to_string().contains(SAID), "{refused}");
    std::fs::write(e.root.join("go"), "").unwrap();
    let next = s.resume(&run, &plan, false).await.unwrap();
    assert_eq!(e.ended(&next).await["state"], "done");
}

/// 끝난 단계가 쓴 것(글, 저장한 쿼리, 연결)이 바뀌었으면 막고, 남은 단계만 바뀌었으면 보이고 묻는다. 확인한 뒤에 바뀌면 다시 묻는다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_to_a_finished_step_blocks_and_to_the_rest_is_shown() {
    let e = Env::new(ON).await;
    let wrong = |sql: &str| {
        format!(
            "{READ}{}",
            WRITE
                .replace("type =", "needs = [\"notes\"]\ntype =")
                .replace("where id = 2", sql)
        )
    };
    e.write("fix", &wrong("where id = 99"));
    let s = Servers { e };
    let e = &s.e;
    let (_, run) = e.window_runs("fix", json!({})).await;
    assert_eq!(e.ended(&run).await["steps"][1]["reason"], "rowsDiffer");

    e.write(
        "fix",
        &wrong("where id = 2").replace("order by id", "order by note"),
    );
    let plan = s.resume_plan(&run).await;
    assert_eq!(
        (&plan["problem"], &plan["steps"], &plan["confirm"]),
        (&json!("doneChanged"), &json!(["notes"]), &Value::Null)
    );
    assert!(s.resume(&run, &plan, true).await.is_err());

    e.write("fix", &wrong("where id = 2"));
    let good = s.resume_plan(&run).await;
    assert_eq!(
        (&good["problem"], &good["changed"]),
        (&Value::Null, &json!(["mark"]))
    );
    // 끝난 단계가 쓴 연결이 다른 DB 를 가리킨다.
    std::fs::copy(e.root.join("app.db"), e.root.join("copy.db")).unwrap();
    e.connection(&LITE.replace("app.db", "copy.db")).await;
    let plan = s.resume_plan(&run).await;
    assert_eq!(
        (&plan["problem"], &plan["steps"][0]),
        (&json!("doneChanged"), &json!("notes")),
        "{plan}"
    );
    assert!(s.resume(&run, &good, false).await.is_err());
    e.connection(LITE).await;
    e.write("fix", &wrong("where id = 1"));
    assert_eq!(
        s.resume(&run, &good, false).await.unwrap_err()["code"],
        7201
    );
    e.write("fix", &wrong("where id = 2"));
    let next = s.resume(&run, &good, false).await.unwrap();
    assert_eq!(e.ended(&next).await["state"], "done");
    assert_eq!(e.notes(), [NASTY, "marked"]);
}

/// 앞 결과는 처음부터 다시 돌리거나 프로젝트를 닫으면 없다. 에이전트에게는 잇는 툴이 없고, 다른 프로젝트의 창은 잇지 못한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kept_results_go_away_and_only_the_projects_window_uses_them() {
    let s = Servers {
        e: Env::new(ON).await,
    };
    let e = &s.e;
    std::fs::write(e.root.join("go-a"), "").unwrap();
    e.write(
        "two",
        &format!("{}{}", count("a", ""), count("b", "needs = [\"a\"]\n")),
    );
    let (_, first) = e.window_runs("two", json!({})).await;
    e.ended(&first).await;
    let tools = e.host.services.catalog.tools();
    assert!(tools.iter().all(|t| !t.method.starts_with("flow.resume")));
    let (beta, _) = trusted(&e.host, "beta");
    for project in [&beta, &e.id] {
        let p = json!({ "projectId": project, "runId": first });
        let got = e.host.window_call(&beta, "flow.resumePlan", p).await;
        assert!(got.is_err(), "{got:?}");
    }
    let (_, second) = e.window_runs("two", json!({})).await;
    e.ended(&second).await;
    assert_eq!(s.resume_plan(&first).await["problem"], "gone");
    assert_eq!(s.resume_plan(&second).await["problem"], Value::Null);
    pw_run::runs::project_closed(&e.id);
    assert_eq!(s.resume_plan(&second).await["problem"], "gone");
}

/// 도는 사이에 서버를 닫거나 방식을 바꾸면 다음 단계 앞에서 멈추고, 승인을 기다리는 사이에 바뀌면 그 승인은 쓸 수 없다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_a_server_takes_effect_before_the_next_step() {
    let open = format!("{OPEN}\"never\"");
    let e = Servers::new(&open).await;
    let mut window = listen(&e.host, &e.id);
    let agent = e.agent().await;
    let ask = "[[steps]]\nid = \"ok\"\ntype = \"confirm\"\nmessage = \"Go on?\"\n";
    e.write(
        "up",
        &format!("{ask}{}", e.ssh("s", "box", "a", "needs = [\"ok\"]\n")),
    );
    for access in [
        "",
        &format!("{open}\nproduction = true"),
        &format!("{OPEN}\"ask\""),
    ] {
        e.servers(&[("box", &open)]);
        let run = run_id(&agent.call("flow_run", e.run("up")).await);
        e.until(&run, &["asking"]).await;
        e.servers(&[("box", access)]);
        let end = e.ended(&run).await;
        assert_eq!(end["steps"][0]["reason"], "changed", "{access}: {end}");
    }
    let (result, ()) = tokio::join!(agent.call("flow_run", e.run("up")), async {
        let request = next_request(&mut window).await;
        e.servers(&[("box", &open)]);
        let answer = json!({ "id": request.id, "answer": "once" });
        e.window("mcp.approval.answer", answer).await.unwrap();
    });
    assert_eq!(result.is_error, Some(true), "{}", text(&result));
    assert_eq!(e.sent(), 0);
    agent.close().await;
}

/// 안쪽 흐름의 입력은 앞 단계의 값으로 채워져도 선언한 식에 맞아야 한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_called_flow_checks_the_values_it_gets() {
    let e = Env::new(ON).await;
    let inner = TOUCH.replace("\"ran\"", "\"${inputs.v}\"");
    e.write(
        "inner",
        &format!("[inputs.v]\ntype = \"string\"\npattern = '[a-z]+'\n{inner}"),
    );
    let call = |row: u32| {
        let more = format!(
            "needs = [\"notes\"]\ninputs = {{ v = \"${{steps.notes.rows.{row}.note}}\" }}\n"
        );
        format!("{READ}{}", calls("c", "inner", &more))
    };
    e.write("outer", &call(0));
    let (_, run) = e.window_runs("outer", json!({})).await;
    let end = e.ended(&run).await;
    assert_eq!(end["state"], "failed");
    assert!(
        end["error"].as_str().unwrap().contains("does not match"),
        "{end}"
    );
    e.write("outer", &call(1));
    let (_, run) = e.window_runs("outer", json!({})).await;
    assert_eq!(e.ended(&run).await["state"], "done");
    assert!(e.ran("two"));
}
