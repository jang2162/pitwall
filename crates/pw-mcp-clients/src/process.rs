//! 공식 CLI(`claude` · `codex`)를 부르는 길. 인자는 배열로 넘기고 셸을 거치지 않는다 — 경로에 공백 · 따옴표가 있어도 그대로 한
//! 인자다.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// CLI 의 시한.
#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// 판을 묻는 시한. CLI 가 처음 돌 때 무언가를 받으면 길어지지만 설정 창이 멈춰 보이지 않게 짧게 둔다 — 넘기면 「판을 모름」
    /// 으로 보고 파일을 고치는 길로 간다. CLI 마다 함께 묻는다(`clients::cli_writers`).
    pub version: Duration,
    /// 등록 · 해제 명령의 시한. 넘기면 끄고 오류.
    pub run: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            version: Duration::from_secs(10),
            run: Duration::from_secs(60),
        }
    }
}

/// CLI 에 줄 환경(로그인 셸의 것).
#[derive(Debug, Clone, Default)]
pub struct ProcessEnv {
    pub path: OsString,
    pub vars: BTreeMap<OsString, OsString>,
}

#[derive(Debug)]
pub struct Output {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// `argv` 를 띄워 끝나기를 기다린다. 시한을 넘기면 끄고 오류. 환경은 `env` 만 준다(`env_clear` — 앱 프로세스의 환경을 새지 않게).
pub fn run(
    argv: &[String],
    cwd: &Path,
    env: &ProcessEnv,
    timeout: Duration,
) -> Result<Output, String> {
    let (program, args) = argv.split_first().ok_or("empty command")?;
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(&env.vars)
        .env("PATH", &env.path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot start {program}: {e}"))?;
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "{program} did not finish within {} seconds",
                    timeout.as_secs()
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(format!("cannot wait for {program}: {e}")),
        }
    };
    Ok(Output {
        success: status.success(),
        code: status.code(),
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}

fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    })
}

/// `<cli> --version` 의 첫 줄. 숫자가 없거나 실패하면 `None`(판을 모른다).
pub fn version(cli: &Path, cwd: &Path, env: &ProcessEnv, timeout: Duration) -> Option<String> {
    let argv = [cli.display().to_string(), "--version".to_owned()];
    match run(&argv, cwd, env, timeout) {
        Ok(out) if out.success => out
            .stdout
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .filter(|l| l.chars().any(|c| c.is_ascii_digit()))
            .map(str::to_owned),
        Ok(out) => {
            tracing::info!(cli = %cli.display(), code = ?out.code, "the client cli did not tell its version");
            None
        }
        Err(e) => {
            tracing::info!(cli = %cli.display(), %e, "the client cli did not tell its version");
            None
        }
    }
}
