//! 진짜 sshd 로 보는 원격 명령(24-ssh-commands-plan.md SC-02). `node scripts/ssh-live.mjs` 가 로그인 셸이 다른 여섯 사용자의 sshd 를
//! 컨테이너로 띄우고 일회용 키 · known_hosts · 설정 파일을 만들어 `PW_TEST_SSH_SHELLS`(그 폴더)로 알린다. 사람의 `~/.ssh` 와 ssh
//! 에이전트는 쓰지 않는다.
#![cfg(all(unix, feature = "bootstrap"))]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use pw_link::ssh::command::{SshCommandEnd, SshScript, SshStream, StopCause};
use pw_link::ssh::{Ssh, SshError, SshTarget};
use tokio_util::sync::CancellationToken;

const SHELLS: [&str; 6] = ["ash", "dash", "bash", "zsh", "fish", "tcsh"];

fn dir() -> PathBuf {
    std::env::var_os("PW_TEST_SSH_SHELLS")
        .expect("PW_TEST_SSH_SHELLS (run scripts/ssh-live.mjs)")
        .into()
}

fn ssh(host: &str) -> Ssh {
    let dir = dir();
    let config = dir.join("config").display().to_string();
    Ssh::new(SshTarget::alias(host), vec!["-F".into(), config])
        .unwrap()
        .env(vec![
            ("PATH".into(), std::env::var_os("PATH").unwrap()),
            ("HOME".into(), dir.into()),
        ])
        .timeout(Duration::from_secs(20))
}

fn script(text: &str) -> SshScript {
    SshScript {
        script: text.into(),
        args: Vec::new(),
        env: BTreeMap::new(),
        timeout: Duration::from_secs(30),
    }
}

struct Ran {
    end: SshCommandEnd,
    out: String,
    err: String,
}

async fn run(ssh: &Ssh, script: &SshScript, cancel_on: Option<&str>) -> Ran {
    let (out, err) = (Mutex::new(Vec::new()), Mutex::new(Vec::new()));
    let cancel = CancellationToken::new();
    let end = ssh
        .command_once(script, &cancel, |stream, bytes| {
            let sink = match stream {
                SshStream::Stdout => &out,
                SshStream::Stderr => &err,
            };
            let mut sink = sink.lock().unwrap();
            sink.extend_from_slice(bytes);
            if cancel_on.is_some_and(|w| String::from_utf8_lossy(&sink).contains(w)) {
                cancel.cancel();
            }
        })
        .await;
    let text = |m: Mutex<Vec<u8>>| String::from_utf8(m.into_inner().unwrap()).unwrap();
    Ran {
        end,
        out: text(out),
        err: text(err),
    }
}

fn exited(ran: &Ran) -> Option<i32> {
    match ran.end {
        SshCommandEnd::Exited { code } => Some(code),
        _ => None,
    }
}

/// 여섯 셸에서 함께 돌린다 — 서로 다른 사용자이고 `sleep` 의 초가 달라 섞이지 않는다.
async fn every_shell<F: Future<Output = ()>>(check: impl Fn(usize, &'static str) -> F) {
    let one = |i: usize| check(i, SHELLS[i]);
    tokio::join!(one(0), one(1), one(2), one(3), one(4), one(5));
}

/// 원격에 남은 `sleep <n>`.
async fn left(host: &str, seconds: &str) -> String {
    let found = format!("ps -eo args | grep -c '^sleep {seconds}$'");
    run(&ssh(host), &script(&found), None)
        .await
        .out
        .trim()
        .to_owned()
}

#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_values_arrive_unchanged_in_every_login_shell() {
    let args = [
        "a b",
        "it's \"q\"",
        "l1\nl2\n",
        "$HOME `id` $(id) \\ !!",
        "한글 값",
        "-n",
        "",
        "*",
        "\t%s\\n",
        "@USER@",
    ];
    let mut s = script(
        "printf '[%s]' \"$@\"; printf '<%s>' \"$V\"; printf 'err 한글' >&2; read -r x; exit 41",
    );
    s.args = args.iter().map(|a| (*a).to_owned()).collect();
    s.env.insert("V".into(), "x'y\n$z `id` 한글".into());
    let want: String =
        args.iter().map(|a| format!("[{a}]")).collect::<String>() + "<x'y\n$z `id` 한글>";
    let (s, want) = (&s, &want);
    every_shell(|_, shell| async move {
        let ran = run(&ssh(&format!("box-{shell}")), s, None).await;
        // 로그인 셸의 시작 파일이 찍은 글(bash · zsh · tcsh)은 섞이지 않는다.
        assert_eq!(&ran.out, want, "{shell}");
        assert_eq!(ran.err, "err 한글", "{shell}");
        assert_eq!(exited(&ran), Some(41), "{shell}");
    })
    .await;
}

/// 취소하면 자식 · 파이프 · 뒤로 보낸 것 · TERM 을 무시하는 손자까지 끝난다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_cancel_ends_every_remote_process() {
    every_shell(|i, shell| async move {
        let host = format!("box-{shell}");
        let n = 7100 + i;
        let s = script(&format!(
            "sleep {n} & (sleep {n} | cat) & (trap '' TERM; sleep {n}; sleep {n}) & echo go; sleep {n}"
        ));
        let ran = run(&ssh(&host), &s, Some("go")).await;
        assert!(
            matches!(
                ran.end,
                SshCommandEnd::Stopped {
                    cause: StopCause::Cancelled,
                    confirmed: true
                }
            ),
            "{shell}: {:?}",
            ran.end
        );
        assert_eq!(left(&host, &n.to_string()).await, "0", "{shell}");
    })
    .await;
}

#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_time_limit_ends_the_remote_process() {
    every_shell(|i, shell| async move {
        let host = format!("box-{shell}");
        let n = 7200 + i;
        let mut s = script(&format!("trap '' TERM; echo go; sleep {n}; sleep {n}"));
        s.timeout = Duration::from_millis(500);
        let ran = run(&ssh(&host), &s, None).await;
        assert!(
            matches!(
                ran.end,
                SshCommandEnd::Stopped {
                    cause: StopCause::TimedOut,
                    confirmed: true
                }
            ),
            "{shell}: {:?}",
            ran.end
        );
        assert_eq!(left(&host, &n.to_string()).await, "0", "{shell}");
    })
    .await;
}

/// 붙었지만 원격 셸이 답하기 전에 멈추면 돌지 않은 것이 확실하다. `box-slow` 의 로그인 셸은 `/tmp/starting` 을 만들고 3초 쉰다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_stopped_while_the_login_shell_starts_never_runs() {
    let (slow, look) = (ssh("box-slow"), ssh("box-ash"));
    let cancel = CancellationToken::new();
    let command = script(": > /tmp/ran");
    let stopped = async {
        let wait = "while [ ! -e /tmp/starting ]; do sleep 0.05; done";
        assert_eq!(exited(&run(&look, &script(wait), None).await), Some(0));
        cancel.cancel();
        Instant::now()
    };
    let (end, since) = tokio::join!(slow.command_once(&command, &cancel, |_, _| {}), stopped);
    let took = since.elapsed();
    assert!(
        matches!(
            end,
            SshCommandEnd::Stopped {
                cause: StopCause::Cancelled,
                confirmed: true
            }
        ),
        "{end:?}"
    );
    assert!(took < Duration::from_secs(1), "{took:?}");
    // 늦은 셸이 다 뜰 시간이 지나도 돌지 않았다.
    let later = run(&look, &script("sleep 5; [ ! -e /tmp/ran ]"), None).await;
    assert_eq!(exited(&later), Some(0));
}

/// 이쪽이 말없이 사라져도(앱이 죽음 · 연결 끊김) 원격은 끝난다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_a_dropped_connection_ends_the_remote_process() {
    let ssh_box = ssh("box-dash");
    let s = script("echo go; sleep 7300");
    let started = Mutex::new(false);
    {
        let never = CancellationToken::new();
        let work = ssh_box.command_once(&s, &never, |_, b| {
            if b.starts_with(b"go") {
                *started.lock().unwrap() = true;
            }
        });
        tokio::pin!(work);
        while !*started.lock().unwrap() {
            tokio::select! {
                end = &mut work => panic!("{end:?}"),
                () = tokio::time::sleep(Duration::from_millis(20)) => {}
            }
        }
    }
    let since = Instant::now();
    while left("box-dash", "7300").await != "0" {
        assert!(since.elapsed() < Duration::from_secs(15), "still running");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// 원격의 255 와 연결 실패를 가른다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_a_remote_failure_is_not_a_connection_failure() {
    let ran = run(&ssh("box-fish"), &script("exit 255"), None).await;
    assert_eq!(exited(&ran), Some(255));
    let ran = run(&ssh("box-ash"), &script("if"), None).await;
    assert!(exited(&ran).is_some_and(|c| c != 0), "{:?}", ran.end);
    let ran = run(
        &ssh("box-ash"),
        &script("kill -9 $(sh -c 'echo $PPID')"),
        None,
    )
    .await;
    assert_eq!(exited(&ran), Some(137));
    for (host, changed) in [
        ("box-nokey", false),
        ("box-closed", false),
        ("box-otherkey", true),
    ] {
        let ran = run(&ssh(host), &script("echo never"), None).await;
        match ran.end {
            SshCommandEnd::NotConnected(SshError::HostKeyChanged { .. }) => {
                assert!(changed, "{host}")
            }
            SshCommandEnd::NotConnected(SshError::Connect { .. }) => assert!(!changed, "{host}"),
            other => panic!("{host}: {other:?}"),
        }
        assert_eq!(ran.out, "");
    }
}

/// 원격이 뒤에 남긴 프로세스가 출력을 쥐고 있어도 명령의 끝은 끝이다. 큰 출력도 빠짐없이 온다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_ends_when_the_script_ends_and_loses_no_output() {
    let since = Instant::now();
    let ran = run(&ssh("box-bash"), &script("sleep 20 & echo done"), None).await;
    assert_eq!((exited(&ran), ran.out.as_str()), (Some(0), "done\n"));
    assert!(since.elapsed() < Duration::from_secs(10));
    let ran = run(&ssh("box-dash"), &script("seq 200000; exit 3"), None).await;
    assert_eq!(exited(&ran), Some(3));
    assert_eq!(ran.out.lines().count(), 200_000);
}

/// 승인한 주소에 못박으면 그 뒤 설정이 바뀌어도 다른 서버로 가지 않는다.
#[tokio::test]
#[ignore = "needs scripts/ssh-live.mjs"]
async fn live_ssh_command_goes_to_the_address_that_was_resolved() {
    let work = tempfile::tempdir().unwrap();
    let copy = work.path().join("config");
    let text = std::fs::read_to_string(dir().join("config")).unwrap();
    std::fs::write(&copy, &text).unwrap();
    let make = || {
        Ssh::new(
            SshTarget::alias("box-dash"),
            vec!["-F".into(), copy.display().to_string()],
        )
        .unwrap()
        .env(vec![("PATH".into(), std::env::var_os("PATH").unwrap())])
        .timeout(Duration::from_secs(20))
    };
    let before = make().resolve().await.unwrap();
    assert_eq!(
        (before.host.as_str(), before.user.as_str()),
        ("127.0.0.1", "udash")
    );
    std::fs::write(&copy, text.replace("User udash", "User uzsh")).unwrap();
    assert_ne!(make().resolve().await.unwrap(), before);
    let who = script("id -un");
    assert_eq!(
        run(&make().pinned(&before), &who, None).await.out,
        "udash\n"
    );
    // 못박지 않으면 바뀐 곳으로 간다.
    assert_eq!(run(&make(), &who, None).await.out, "uzsh\n");
}
