//! 흐름의 SSH 단계를 진짜 sshd 로 끝까지 돌린다(25-flow-plan.md 「SSH 단계」). `node scripts/ssh-live.mjs` 가 로그인 셸이 다른 다섯
//! 사용자의 컨테이너를 띄우고 `PW_TEST_SSH_SHELLS` 로 알린다. 사람의 `~/.ssh` 와 ssh 에이전트는 쓰지 않는다.
#![cfg(all(unix, feature = "ssh"))]

#[path = "../../pw-db/tests/common/mod.rs"]
mod common;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use common::Fixture;
use pw_flow::host::{Flows, HostParts};
use pw_remote::ssh::commands::SavedServers;
use pw_run::runs::Runs;
use serde_json::{Value, json};

const SHELLS: [&str; 5] = ["ash", "dash", "bash", "zsh", "fish"];

fn dir() -> PathBuf {
    std::env::var_os("PW_TEST_SSH_SHELLS")
        .expect("PW_TEST_SSH_SHELLS (run scripts/ssh-live.mjs)")
        .into()
}

fn fixture() -> Fixture {
    let runs = Runs::new(Arc::new(pw_runtime::Runtime::new(
        pw_runtime::LoginShell::new(None, Duration::from_secs(1)),
    )));
    let mut kept = None;
    let f = Fixture::build(true, |router, connections| {
        let sessions = Arc::new(pw_db::DbSessions::new(
            Arc::clone(connections),
            pw_db::DriverRegistry::new(),
        ));
        pw_db::register(router, Arc::clone(&sessions));
        let flows = Flows::new(sessions, runs.clone());
        pw_flow::methods::register(router, &flows);
        kept = Some(flows);
    });
    let env = vec![
        ("PATH".into(), std::env::var_os("PATH").unwrap()),
        ("HOME".into(), dir().into()),
    ];
    runs.attach_ssh(Arc::new(
        SavedServers::new(f.app.clone(), None).with_env(env),
    ));
    runs.attach(pw_run::runs::HostParts {
        paths: f.app.clone(),
        projects: f.projects.clone(),
        bus: f.bus.clone(),
    });
    kept.unwrap().attach(HostParts {
        paths: f.app.clone(),
        projects: f.projects.clone(),
        bus: f.bus.clone(),
    });
    let config = dir().join("config");
    let hosts: String = SHELLS
        .iter()
        .map(|s| format!("[[remote_hosts]]\nnickname = \"{s}\"\nhost = \"box-{s}\"\nssh_args = [\"-F\", {config:?}]\n"))
        .collect();
    std::fs::create_dir_all(&f.app.config).unwrap();
    std::fs::write(
        f.app.config.join("settings.toml"),
        format!("schema = 1\n{hosts}"),
    )
    .unwrap();
    f
}

/// 흐름을 적고 사람처럼 확인해 돌린다. 끝난 상태와, 단계의 결과 글들.
async fn ran(f: &Fixture, id: &str, steps: &str, results: &[&str]) -> (Value, Vec<String>) {
    let folder = f.root.join(".pitwall/flow");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(
        folder.join(format!("{id}.toml")),
        format!("schema = 1\nname = \"{id}\"\n{steps}"),
    )
    .unwrap();
    let mut w = f.window();
    let wait = Duration::from_secs(30);
    let mut p = json!({ "projectId": f.id, "id": id });
    let asked = w
        .call_within("flow.run", p.clone(), wait)
        .await
        .unwrap_err();
    p["confirmed"] = asked.data.unwrap()["hash"].clone();
    let info = w.call_within("flow.run", p, wait).await.unwrap();
    let at = json!({ "projectId": f.id, "runId": info["runId"] });
    let status = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let status = w.call("flow.status", at.clone()).await.unwrap();
            if status["state"] != "running" {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the flow did not end");
    let mut texts = Vec::new();
    for step in results {
        let mut p = at.clone();
        p["step"] = json!(step);
        let result = w.call("flow.result", p).await.unwrap();
        texts.push(result["text"].as_str().unwrap_or_default().to_owned());
    }
    (status, texts)
}

fn ssh(id: &str, host: &str, script: &str, more: &str) -> String {
    format!(
        "[[steps]]\nid = \"{id}\"\ntype = \"ssh\"\nhost = \"{host}\"\nscript = '{script}'\n{more}"
    )
}

/// 앞 단계의 값이 어느 로그인 셸에서도 인자 하나, 환경 변수 하나로 글자 그대로 도착한다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_in_a_flow_gets_results_unchanged() {
    let values = [
        "a b",
        "it's \"q\"",
        "l1\nl2\n",
        "$HOME `id` $(touch /tmp/pwned) \\ !!",
        "'; exit 9; '",
        "한글 값",
        "*",
        "${steps.make.json}",
    ];
    let f = fixture();
    let hex = "for a in \"$@\" \"$PW_VALUE\"; do printf %s \"$a\" | od -An -tx1 | tr -d \" \\n\"; echo; done; if test -e /tmp/pwned; then echo pwned; fi";
    let args: Vec<String> = (0..values.len())
        .map(|i| format!("\"${{steps.make.json.{i}}}\""))
        .collect();
    let make = format!(
        "[[steps]]\nid = \"make\"\ntype = \"command\"\nprogram = \"printf\"\nargs = [\"%s\", {}]\noutput = \"json\"\n",
        json!(json!(values).to_string().replace("${", "$${"))
    );
    let steps: String = SHELLS
        .iter()
        .map(|s| {
            let more = format!(
                "needs = [\"make\"]\nargs = [{}]\nenv = {{ PW_VALUE = \"${{steps.make.json.3}}\" }}\n",
                args.join(", ")
            );
            ssh(s, s, hex, &more)
        })
        .collect();
    let (status, texts) = ran(&f, "values", &format!("{make}{steps}"), &SHELLS).await;
    assert_eq!(status["state"], "done", "{status}");
    let expected: Vec<String> = values
        .iter()
        .chain([&values[3]])
        .map(|v| v.bytes().map(|b| format!("{b:02x}")).collect())
        .collect();
    for (shell, text) in SHELLS.iter().zip(&texts) {
        assert_eq!(text.lines().collect::<Vec<_>>(), expected, "{shell}");
    }
}

/// 끝 코드, 시간 제한(원격 프로세스까지 끝난다), 도는 중의 끊김이 저마다 다르게 적힌다.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_in_a_flow_tells_failure_from_not_knowing() {
    let f = fixture();
    let (status, _) = ran(
        &f,
        "code",
        &ssh("s", "dash", "echo why >&2; exit 7", ""),
        &[],
    )
    .await;
    let step = &status["steps"][0];
    assert_eq!(
        (
            &status["state"],
            &step["reason"],
            &step["exitCode"],
            &step["detail"]
        ),
        (&json!("failed"), &json!("exited"), &json!(7), &json!("why"))
    );

    let slow = ssh("s", "bash", "sleep 9713", "timeout = \"2s\"\n");
    let (status, _) = ran(&f, "slow", &slow, &[]).await;
    assert_eq!(
        (&status["state"], &status["steps"][0]["reason"]),
        (&json!("failed"), &json!("timedOut")),
        "{status}"
    );
    let left = ssh(
        "s",
        "bash",
        "ps -eo args | grep -c \"^sleep 971[3]\" || true",
        "",
    );
    let (_, texts) = ran(&f, "left", &left, &["s"]).await;
    assert_eq!(texts, ["0"]);

    // 원격에서 자기 연결을 끊는다.
    let cut = ssh(
        "s",
        "ash",
        "kill -9 $(ps -o ppid= -p $$); sleep 5",
        "retry = 2\nidempotent = true\n",
    );
    let (status, _) = ran(&f, "cut", &cut, &[]).await;
    let step = &status["steps"][0];
    assert_eq!(
        (
            &status["state"],
            &step["state"],
            &step["reason"],
            &step["tries"]
        ),
        (
            &json!("unknown"),
            &json!("unknown"),
            &json!("mayStillRun"),
            &json!(1)
        ),
        "{status}"
    );
}
