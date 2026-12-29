//! 사람의 명령을 원격에서 한 번 돌리는 길(24-ssh-commands-plan.md 「명령을 보내는 법」). 설치 · 링크의 고정 스크립트([`super::Ssh::run`])와
//! 달리 여기의 글은 사람이나 에이전트가 쓴 것이다 — 따옴표 · 줄바꿈 · `$` · 한글이 그대로 닿아야 한다.
//!
//! - **ssh 의 명령줄에는 고정 글 [`REMOTE_SHELL`] 뿐이다.** ssh 는 인자를 빈칸으로 이어 붙이고 원격의 로그인 셸이 그것을 다시 푼다. 그래서
//!   스크립트 · 인자 · 환경 변수는 표준 입력으로 보낸 프로그램([`SshScript::program`])에 홑따옴표로 싸 넣는다 — 그 글은 POSIX `sh` 만
//!   읽는다. 원격의 프로세스 목록에도 값이 보이지 않는다(스크립트는 `eval` 로 돈다).
//! - **표식**: 프로그램은 자기 차례에만 쓰이는 무작위 글(`nonce`)로 시작 · 끝을 알린다. 시작 표식이 없으면 연결 실패이고 있으면 원격까지
//!   닿은 것이다 — ssh 도 원격 명령도 255 로 끝날 수 있어 종료 코드로는 가를 수 없다. 표식 앞의 글(로그인 셸의 시작 파일이 찍은 것)은
//!   버린다.
//! - **멈추기**: 원격 프로그램은 표준 입력이 닫히기를 지켜본다. 취소 · 시간 초과 · 연결 끊김이 모두 그것이다. 닫히면 자기 프로세스 그룹에
//!   TERM 을, 3초 안에 안 끝나면 KILL 을 보내고, 끝에는 늘 그룹 전체에 KILL 을 보낸다. sshd 는 명령마다 새 세션을 만들어 `exec sh` 가 그
//!   그룹의 우두머리다 — 아니면(다른 sshd) 그룹에 보내지 않고(다른 연결까지 끝낼 수 있다) 끝냈다고 하지 않는다. `setsid` 로 스스로 떨어져
//!   나간 프로세스는 끝내지 못한다.
//! - 원격 명령은 `/dev/null` 을 표준 입력으로 받는다.

use std::collections::BTreeMap;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use super::{STDERR_LIMIT, Ssh, SshError, build_argv, classify, tail};

/// ssh 에 넘기는 원격 명령. 어느 로그인 셸(sh · bash · zsh · fish · csh)이 읽어도 같은 뜻이다.
pub const REMOTE_SHELL: &str = "exec sh";
/// 스크립트 · 인자 · 환경 변수를 합친 상한(바이트). `bash` 는 표준 입력의 프로그램을 한 바이트씩 읽는다.
pub const MAX_PROGRAM: usize = 256 * 1024;
/// 멈추라고 한 뒤 원격의 답을 기다리는 시간. 원격은 TERM 뒤 3초를 준다.
const STOP_WAIT: Duration = Duration::from_secs(8);
/// 끝 표식을 본 뒤 다른 스트림의 표식을 기다리는 시간. ssh 가 끝난 뒤 남은 출력을 기다리는 시간도 같다.
const DRAIN: Duration = Duration::from_secs(2);
const TICK: Duration = Duration::from_millis(100);

/// 원격에서 돌릴 것.
#[derive(Clone, PartialEq, Eq)]
pub struct SshScript {
    /// POSIX `sh` 글.
    pub script: String,
    /// 스크립트의 `$1` · `$2` ….
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// 원격 명령이 시작한 때부터 잰다 — 연결하고 암호를 묻는 동안은 세지 않는다.
    pub timeout: Duration,
}

/// 값을 보이지 않는다.
impl std::fmt::Debug for SshScript {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshScript")
            .field("scriptLen", &self.script.len())
            .field("argc", &self.args.len())
            .field("envKeys", &self.env.keys().collect::<Vec<_>>())
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// 출력이 온 스트림.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SshStream {
    Stdout,
    Stderr,
}

/// 왜 멈췄는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopCause {
    Cancelled,
    TimedOut,
}

/// 명령 하나의 끝.
#[derive(Debug)]
pub enum SshCommandEnd {
    /// 원격 명령이 끝났다. 신호로 끝났으면 셸의 관례대로 `128 + 신호`.
    Exited { code: i32 },
    /// 원격에 닿지 못했다 — 아무것도 돌지 않았다.
    NotConnected(SshError),
    /// 멈췄다. `confirmed` 가 거짓이면 원격에서 아직 돌고 있을 수 있다.
    Stopped { cause: StopCause, confirmed: bool },
    /// 도는 중에 연결이 끊겼다. 결과를 모르고, 원격에서 아직 돌고 있을 수 있다.
    Lost,
}

/// 홑따옴표로 싼 글. POSIX 셸은 그 안을 글자 그대로 읽는다.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn env_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

impl SshScript {
    /// 보낼 수 있는가. 아니면 까닭(값은 담지 않는다).
    pub fn check(&self) -> Result<(), String> {
        if self.script.trim().is_empty() {
            return Err("the script is empty".into());
        }
        let nul = |text: &str| text.contains('\0');
        if nul(&self.script)
            || self.args.iter().any(|a| nul(a))
            || self.env.values().any(|v| nul(v))
        {
            return Err(
                "the script, arguments and environment must not contain a NUL character".into(),
            );
        }
        if let Some(name) = self.env.keys().find(|name| !env_name(name)) {
            return Err(format!(
                "`{}` is not an environment variable name",
                super::clean_text(name)
            ));
        }
        let size = self.script.len()
            + self.args.iter().map(String::len).sum::<usize>()
            + self
                .env
                .iter()
                .map(|(k, v)| k.len() + v.len())
                .sum::<usize>();
        if size > MAX_PROGRAM {
            return Err(format!(
                "the script, arguments and environment are larger than {MAX_PROGRAM} bytes"
            ));
        }
        Ok(())
    }

    /// 표준 입력으로 보낼 프로그램. 중괄호로 싸 다 읽은 뒤에야 돌기 시작한다 — 도는 동안 셸이 표준 입력에서 더 읽지 않는다.
    fn program(&self, nonce: &str) -> String {
        let env: String = self
            .env
            .iter()
            .map(|(name, value)| format!("{name}={}\nexport {name}\n", quoted(value)))
            .collect();
        let args: String = self
            .args
            .iter()
            .map(|a| format!(" {}", quoted(a)))
            .collect();
        PROGRAM
            .replace("@NONCE@", nonce)
            // 사람의 글은 맨 나중에 넣는다 — 그 안의 `@…@` 가 자리로 읽히지 않게 한 번에 하나씩, 이 차례로.
            .split("@USER@")
            .zip([quoted(&self.script), env, args, String::new()])
            .map(|(fixed, user)| format!("{fixed}{user}"))
            .collect()
    }
}

/// 사람의 글이 드는 자리(`@USER@`)는 차례로 스크립트 · 환경 변수 · 인자다.
///
/// - **bash 에서는 표준 입력을 다른 번호로 복사하지 않는다.** bash 3.2(macOS 의 `sh`)는 스크립트를 읽고 있는 표준 입력을 `exec 3<&0` 으로
///   복사한 뒤 0번을 바꾸면 메모리를 잘못 푼다. 메모리의 배치에 따라 드물게 죽고(`Abort trap: 6`), macOS 의 `MallocProbGuard=1` 을
///   켜면 매번 죽는다.
/// - **다른 셸에서는 복사해야 한다.** dash 와 BusyBox 는 `&` 로 띄우는 것의 표준 입력을 `<&0` 보다 먼저 `/dev/null` 로 바꿔, 지켜보는 쪽이
///   곧바로 「닫혔다」 로 읽고 도는 명령을 끝낸다.
/// - `BASH_VERSINFO` 는 배열이라 환경 변수로 물려받을 수 없다.
/// - 그룹의 우두머리인지는 그룹 `$$` 가 있는지로 안다. 그 그룹은 이 셸만 만들 수 있다.
const PROGRAM: &str = r#"{
pw_n=@NONCE@
pw_s=@USER@
pw_g= pw_t=
if kill -0 -"$$" 2>/dev/null; then pw_g=$$; fi
[ -n "$BASH_VERSINFO" ] || exec 3<&0 </dev/null
trap 'pw_t=1' TERM
trap '' PIPE
printf '\n%s:begin\n' "$pw_n"
printf '\n%s:begin\n' "$pw_n" >&2
(
exec 3<&-
trap - TERM PIPE
@USER@
set --@USER@
eval "unset pw_n pw_s pw_g pw_t pw_x pw_c pw_w pw_r; $pw_s"
) </dev/null &
pw_c=$!
(
trap '' TERM PIPE
[ -n "$BASH_VERSINFO" ] || exec <&3
while read -r pw_x; do :; done
if [ -n "$pw_g" ]; then kill -TERM -"$$"; else kill -TERM "$$" "$pw_c"; fi
pw_x=0
while [ $pw_x -lt 3 ] && kill -0 "$pw_c"; do sleep 1; pw_x=$((pw_x+1)); done
if [ -n "$pw_g" ]; then
printf '\n%s:stopped\n' "$pw_n"
kill -KILL -"$$"
fi
printf '\n%s:unsure\n' "$pw_n"
kill -KILL "$pw_c" "$$"
) <&0 2>/dev/null &
pw_w=$!
exec 3<&-
while :; do
wait "$pw_c"
pw_r=$?
kill -0 "$pw_c" 2>/dev/null || break
done
if [ -n "$pw_t" ]; then wait "$pw_w"; wait "$pw_w"; exit 0; fi
printf '\n%s:end:%s\n' "$pw_n" "$pw_r"
printf '\n%s:end\n' "$pw_n" >&2
kill -KILL "$pw_w"
exit 0
}
"#;

/// 표식 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Mark {
    Begin,
    End(Option<i32>),
    Stopped,
    Unsure,
}

/// 한 스트림에서 표식을 걷고 그 사이의 출력만 낸다. 표식은 청크 경계에 걸릴 수 있다 — 표식의 앞부분일 수 있는 끝은 쥐고 있는다.
struct Marks {
    /// `\n<nonce>:`
    head: Vec<u8>,
    begun: bool,
    over: bool,
    held: Vec<u8>,
}

impl Marks {
    fn new(nonce: &str) -> Self {
        Self {
            head: format!("\n{nonce}:").into_bytes(),
            begun: false,
            over: false,
            held: Vec::new(),
        }
    }

    /// 새 바이트를 받아 (낼 출력, 본 표식)을 돌려준다. 끝 표식 뒤의 글은 버린다.
    fn feed(&mut self, bytes: &[u8]) -> (Vec<u8>, Vec<Mark>) {
        let (mut out, mut marks) = (Vec::new(), Vec::new());
        self.held.extend_from_slice(bytes);
        while !self.over {
            let Some(at) = find(&self.held, &self.head) else {
                // 표식의 앞부분일 수 있는 끝만 남긴다.
                let keep = (1..self.head.len().min(self.held.len() + 1))
                    .rev()
                    .find(|n| self.held.ends_with(&self.head[..*n]))
                    .unwrap_or(0);
                let ready: Vec<u8> = self.held.drain(..self.held.len() - keep).collect();
                if self.begun {
                    out.extend(ready);
                }
                return (out, marks);
            };
            let rest = &self.held[at + self.head.len()..];
            let Some(line) = rest.iter().position(|b| *b == b'\n') else {
                // 표식의 줄이 아직 다 오지 않았다. 앞의 글은 낸다.
                let ready: Vec<u8> = self.held.drain(..at).collect();
                if self.begun {
                    out.extend(ready);
                }
                return (out, marks);
            };
            let word = String::from_utf8_lossy(&rest[..line]).into_owned();
            let ready: Vec<u8> = self
                .held
                .drain(..at + self.head.len() + line + 1)
                .take(at)
                .collect();
            if self.begun {
                out.extend(ready);
            }
            match word
                .split_once(':')
                .map_or((word.as_str(), None), |(k, v)| (k, Some(v)))
            {
                ("begin", _) => {
                    self.begun = true;
                    marks.push(Mark::Begin);
                }
                ("end", code) => {
                    self.over = true;
                    marks.push(Mark::End(code.and_then(|c| c.parse().ok())));
                }
                ("stopped", _) => {
                    self.over = true;
                    marks.push(Mark::Stopped);
                }
                ("unsure", _) => {
                    self.over = true;
                    marks.push(Mark::Unsure);
                }
                _ => {}
            }
        }
        self.held.clear();
        (out, marks)
    }

    /// 스트림이 끝났다. 쥐고 있던 글을 낸다.
    fn rest(&mut self) -> Vec<u8> {
        let held = std::mem::take(&mut self.held);
        if self.begun && !self.over {
            held
        } else {
            Vec::new()
        }
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn nonce() -> Result<String, SshError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|e| SshError::Spawn(std::io::Error::other(e.to_string())))?;
    Ok(format!(
        "pw{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ))
}

async fn next(stream: &mut (impl AsyncRead + Unpin), buf: &mut [u8]) -> Option<usize> {
    match stream.read(buf).await {
        Ok(0) | Err(_) => None,
        Ok(n) => Some(n),
    }
}

impl Ssh {
    /// 원격에서 `script` 를 한 번 돌린다. 출력은 오는 대로 `output` 에 준다(원격 명령의 것만). 연결 · 인증에는 [`Ssh::timeout`] 을 쓰고
    /// 창에서 답을 기다리는 동안은 세지 않는다. `cancel` 이 켜지면 원격 프로세스를 끝낸다.
    pub async fn command_once(
        &self,
        script: &SshScript,
        cancel: &CancellationToken,
        mut output: impl FnMut(SshStream, &[u8]),
    ) -> SshCommandEnd {
        if let Err(why) = script.check() {
            return SshCommandEnd::NotConnected(SshError::Invalid(why));
        }
        let (argv, nonce) = match build_argv(
            &self.target,
            &self.options,
            super::Remote::Command(REMOTE_SHELL),
        )
        .and_then(|argv| Ok((argv, nonce()?)))
        {
            Ok(ready) => ready,
            Err(e) => return SshCommandEnd::NotConnected(e),
        };
        let (mut command, session) = self.launch(argv);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(e) => return SshCommandEnd::NotConnected(SshError::Spawn(e)),
        };
        let mut stdin = child.stdin.take();
        let mut stdout = child.stdout.take().expect("piped stdout");
        let mut stderr = child.stderr.take().expect("piped stderr");
        let asking = session.as_ref().and_then(|s| s.asking.clone());
        let program = script.program(&nonce);
        let (mut out_marks, mut err_marks) = (Marks::new(&nonce), Marks::new(&nonce));
        let (mut out_open, mut err_open) = (true, true);
        let (mut out_buf, mut err_buf) = ([0u8; 16 * 1024], [0u8; 16 * 1024]);
        // 연결 진단(시작 표식 앞의 stderr).
        let mut diagnosis = Vec::new();
        let mut sent = 0;
        let mut begun = false;
        let mut end: Option<SshCommandEnd> = None;
        let mut stopping: Option<StopCause> = None;
        // 지금 단계에서 센 시간. 단계가 바뀌면 처음부터 센다.
        let mut counted = Duration::ZERO;
        // ssh 가 끝난 뒤 아무것도 오지 않은 시간.
        let mut quiet = Duration::ZERO;
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        while out_open || err_open {
            let mut seen = Vec::new();
            tokio::select! {
                n = next(&mut stdout, &mut out_buf), if out_open => match n {
                    None => { out_open = false; output(SshStream::Stdout, &out_marks.rest()); }
                    Some(n) => {
                        quiet = Duration::ZERO;
                        let (text, marks) = out_marks.feed(&out_buf[..n]);
                        output(SshStream::Stdout, &text);
                        seen = marks;
                    }
                },
                n = next(&mut stderr, &mut err_buf), if err_open => match n {
                    None => { err_open = false; output(SshStream::Stderr, &err_marks.rest()); }
                    Some(n) => {
                        quiet = Duration::ZERO;
                        if !err_marks.begun && diagnosis.len() < 4 * STDERR_LIMIT {
                            diagnosis.extend_from_slice(&err_buf[..n]);
                        }
                        let (text, _) = err_marks.feed(&err_buf[..n]);
                        output(SshStream::Stderr, &text);
                    }
                },
                n = async {
                    match stdin.as_mut() {
                        Some(stdin) => stdin.write(&program.as_bytes()[sent..]).await,
                        None => std::future::pending().await,
                    }
                }, if sent < program.len() && stdin.is_some() => match n {
                    // 원격이 먼저 끝났다 — 까닭은 stderr 와 표식이 말한다.
                    Ok(0) | Err(_) => sent = program.len(),
                    Ok(n) => sent += n,
                },
                () = cancel.cancelled(), if stopping.is_none() && end.is_none() => {
                    stopping = Some(StopCause::Cancelled);
                    counted = Duration::ZERO;
                }
                _ = tick.tick() => {
                    if !asking.as_ref().is_some_and(|a| a()) { counted += TICK; }
                    if matches!(child.try_wait(), Ok(Some(_))) { quiet += TICK; }
                }
            }
            for mark in seen {
                match mark {
                    Mark::Begin => {
                        begun = true;
                        if stopping.is_none() {
                            counted = Duration::ZERO;
                        }
                    }
                    // 취소와 끝이 겹쳤으면 끝난 것이다.
                    Mark::End(code) => {
                        end = Some(SshCommandEnd::Exited {
                            code: code.unwrap_or(-1),
                        });
                        counted = Duration::ZERO;
                    }
                    Mark::Stopped | Mark::Unsure => {
                        end = Some(SshCommandEnd::Stopped {
                            cause: stopping.unwrap_or(StopCause::Cancelled),
                            confirmed: mark == Mark::Stopped,
                        });
                        counted = Duration::ZERO;
                    }
                }
            }
            if end.is_some() {
                // 원격이 뒤에 남긴 프로세스가 출력을 쥐고 있으면 ssh 가 끝나지 않는다 — 더 기다리지 않는다.
                if err_marks.over
                    || matches!(end, Some(SshCommandEnd::Stopped { .. }))
                    || counted >= DRAIN
                {
                    break;
                }
                continue;
            }
            // ssh 가 남긴 프로세스(`ControlPersist` 의 연결 등)가 출력을 쥐고 있으면 스트림은 닫히지 않는다.
            if quiet >= DRAIN {
                break;
            }
            match stopping {
                None if !begun && counted >= self.timeout => {
                    return SshCommandEnd::NotConnected(SshError::TimedOut {
                        seconds: self.timeout.as_secs(),
                        stderr: tail(&diagnosis),
                    });
                }
                None if begun && counted >= script.timeout => {
                    stopping = Some(StopCause::TimedOut);
                    counted = Duration::ZERO;
                }
                // 원격에 닿기 전이면 프로그램이 다 가지 않았다 — 끊으면 아무것도 돌지 않는다. 다 보냈으면 돌았는지 모른다.
                Some(cause) if !begun && sent < program.len() => {
                    return SshCommandEnd::Stopped {
                        cause,
                        confirmed: true,
                    };
                }
                Some(cause) if counted >= STOP_WAIT => {
                    return SshCommandEnd::Stopped {
                        cause,
                        confirmed: false,
                    };
                }
                _ => {}
            }
            if stopping.is_some() {
                // 표준 입력을 닫는 것이 멈추라는 말이다.
                stdin = None;
            }
        }
        if let Some(end) = end {
            return end;
        }
        if begun {
            return match stopping {
                Some(cause) => SshCommandEnd::Stopped {
                    cause,
                    confirmed: false,
                },
                None => SshCommandEnd::Lost,
            };
        }
        if let Some(cause) = stopping {
            // 시작 표식 없이 ssh 가 끝났다. 표식은 스크립트보다 먼저 나온다.
            return SshCommandEnd::Stopped {
                cause,
                confirmed: true,
            };
        }
        SshCommandEnd::NotConnected(classify(tail(&diagnosis)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(text: &str) -> SshScript {
        SshScript {
            script: text.into(),
            args: Vec::new(),
            env: BTreeMap::new(),
            timeout: Duration::from_secs(60),
        }
    }

    /// 표식이 어디에서 나뉘어 와도 같은 출력과 같은 표식이다. 앞의 잡음과 뒤의 글은 버리고, 표식처럼 시작하는 글은 그대로 낸다.
    #[test]
    fn marks_are_found_wherever_the_chunks_break() {
        let all = b"noise\n\nNN:begin\na\nNx\n\nNN\nb\n\nNN:end:7\nafter";
        for size in 1..all.len() {
            let mut marks = Marks::new("NN");
            let (mut out, mut seen) = (Vec::new(), Vec::new());
            for chunk in all.chunks(size) {
                let (o, m) = marks.feed(chunk);
                out.extend(o);
                seen.extend(m);
            }
            out.extend(marks.rest());
            assert_eq!(String::from_utf8_lossy(&out), "a\nNx\n\nNN\nb\n", "{size}");
            assert_eq!(seen, [Mark::Begin, Mark::End(Some(7))], "{size}");
        }
    }

    /// 끊기면 쥐고 있던 끝도 나온다.
    #[test]
    fn output_held_back_as_a_possible_mark_is_not_lost() {
        let mut marks = Marks::new("NN");
        marks.feed(b"\nNN:begin\n");
        let (out, _) = marks.feed(b"tail\nN");
        assert_eq!(out, b"tail");
        assert_eq!(marks.rest(), b"\nN");
    }

    /// 사람의 글은 홑따옴표 안에만 있고, 그 안의 자리 표시는 뜻이 없다.
    #[test]
    fn user_text_is_quoted_and_is_not_read_as_a_template() {
        let mut s = script("echo '@USER@' @NONCE@");
        s.args = vec!["a'b".into(), "@USER@".into()];
        let program = s.program("NN");
        assert!(
            program.contains(r"pw_s='echo '\''@USER@'\'' @NONCE@'"),
            "{program}"
        );
        assert!(program.contains(r"set -- 'a'\''b' '@USER@'"), "{program}");
    }

    /// `body` 를 `ssh` 로 쓴다. 원격 대신 이 컴퓨터의 셸이 받는다.
    #[cfg(unix)]
    fn fake(body: &str) -> (tempfile::TempDir, Ssh) {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("ssh");
        std::fs::write(&program, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&program, PermissionsExt::from_mode(0o700)).unwrap();
        let target = super::super::SshTarget {
            host: "box".into(),
            user: None,
            port: None,
        };
        let ssh = Ssh::with_program(program, target, Vec::new()).unwrap();
        // 뒤의 셋은 macOS 의 메모리 검사([`PROGRAM`])다. 검사하는 할당의 수에 상한이 있어, 환경이 크면 문제의 자리까지 가지 못한다.
        let env = [
            ("PATH", "/usr/bin:/bin"),
            ("HOME", "/tmp"),
            ("MallocProbGuard", "1"),
            ("MallocProbGuardSampleRate", "1"),
            ("MallocProbGuardAllocations", "500"),
        ];
        let env = env.map(|(k, v)| (k.into(), v.into())).into();
        (dir, ssh.env(env))
    }

    #[cfg(unix)]
    async fn sent(ssh: &Ssh, script: &SshScript, cancel: &CancellationToken) -> (String, String) {
        let mut out = Vec::new();
        let run = ssh.command_once(script, cancel, |stream, bytes| {
            if stream == SshStream::Stdout {
                out.extend_from_slice(bytes);
            }
        });
        let end = tokio::time::timeout(Duration::from_secs(60), run)
            .await
            .expect("the command never ended");
        (format!("{end:?}"), String::from_utf8(out).unwrap())
    }

    /// 이 컴퓨터에 있는 셸들.
    #[cfg(unix)]
    fn shells() -> Vec<&'static str> {
        let all = ["/bin/sh", "/bin/bash", "/bin/dash", "/bin/zsh"];
        all.into_iter()
            .filter(|s| std::path::Path::new(s).exists())
            .collect()
    }

    /// macOS 의 `sh` 가 우리 프로그램에서도, 사람의 글이 명령을 이어 쓸 때도 메모리를 망가뜨리지 않는다([`PROGRAM`]).
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_shell_survives_the_program_and_what_the_person_wrote() {
        for shell in shells() {
            let (_dir, ssh) = fake(&format!("exec {shell}"));
            for text in [
                "printf ok",
                "x=$(ps -p $$ | tr -d a); [ -n \"$x\" ] && printf ok",
                "x=$(echo b | cat | tr b k); (true) & wait; printf \"o$x\"",
                "exec 4<&0 </dev/null; x=$(echo k | cat); (true) & wait; printf \"o$x\"",
            ] {
                let got = sent(&ssh, &script(text), &CancellationToken::new()).await;
                assert_eq!(
                    (got.0.as_str(), got.1.as_str()),
                    ("Exited { code: 0 }", "ok"),
                    "{shell} {text}"
                );
            }
        }
    }

    /// 표준 입력을 열어 둔 동안은 끝내지 않고, 닫으면 끝낸다. 명령은 그 표준 입력을 받지 않는다.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_command_runs_until_it_ends_or_is_stopped() {
        for shell in shells() {
            let (_dir, ssh) = fake(&format!("exec {shell}"));
            let slow = script("sleep 1; read -r x; printf \"[$x]\"; exit 7");
            let got = sent(&ssh, &slow, &CancellationToken::new()).await;
            assert_eq!(
                (got.0.as_str(), got.1.as_str()),
                ("Exited { code: 7 }", "[]"),
                "{shell}"
            );
            let cancel = CancellationToken::new();
            let endless = script("printf ready; while :; do sleep 0.1; done");
            let run = ssh.command_once(&endless, &cancel, |_, bytes| {
                if bytes.ends_with(b"ready") {
                    cancel.cancel();
                }
            });
            // 셸이 그룹의 우두머리가 아니라 끝냈다고 하지 않는다.
            let end = tokio::time::timeout(Duration::from_secs(60), run).await;
            assert!(
                matches!(
                    end,
                    Ok(SshCommandEnd::Stopped {
                        cause: StopCause::Cancelled,
                        confirmed: false
                    })
                ),
                "{shell} {end:?}"
            );
        }
    }

    /// ssh 가 끝났는데 다른 프로세스가 그 출력을 쥐고 있어도 끝난 것을 안다.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_ssh_that_ended_is_not_waited_for_while_something_holds_its_output() {
        let held = "sleep 600 & echo $! > \"$(dirname \"$0\")/holder\"";
        let begin = "read -r _; read -r l; printf '\\n%s:begin\\n' \"${l#pw_n=}\"";
        for (before, want) in [("", "NotConnected"), (begin, "Lost")] {
            let (dir, ssh) = fake(&format!("{before}\n{held}\nexit 255"));
            let (end, _) = sent(&ssh, &script("true"), &CancellationToken::new()).await;
            let holder = std::fs::read_to_string(dir.path().join("holder")).unwrap();
            let kill = std::process::Command::new("kill")
                .arg(holder.trim())
                .status();
            assert!(kill.unwrap().success());
            assert!(end.starts_with(want), "{want}: {end}");
        }
    }

    #[test]
    fn what_cannot_be_sent_is_refused_before_ssh_starts() {
        assert!(script("  \n").check().is_err());
        assert!(script("a\0b").check().is_err());
        assert!(script(&"x".repeat(MAX_PROGRAM + 1)).check().is_err());
        for name in ["", "1A", "A-B", "A=1;id", "한글"] {
            let mut s = script("true");
            s.env.insert(name.into(), "v".into());
            assert!(s.check().is_err(), "{name:?}");
        }
        let shown = format!(
            "{:?}",
            SshScript {
                args: vec!["hunter2".into()],
                ..script("secret text")
            }
        );
        assert!(
            !shown.contains("hunter2") && !shown.contains("secret"),
            "{shown}"
        );
    }
}
