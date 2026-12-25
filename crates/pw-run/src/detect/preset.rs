//! 프리셋 — 도구 하나의 흔한 실행을 표로 적은 감지기(22-run-history-plan 「`command` 종류와 프리셋」). 도구를 더할 때는 [`Tool`] 하나를 적고
//! `super::DETECTORS` 에 넣는다. 구성의 종류 · argv · 화면은 늘지 않는다: 종류가 없는 도구는 `command` 로 돈다.
//!
//! 파일만 읽는다(프로세스를 띄우지 않는다 — 미신뢰 프로젝트에서도 보인다). 루트의 것만 본다 — 하위 패키지는 찾지 않는다. 저장한 구성은
//! 프리셋을 가리키지 않으므로 이 표를 고쳐도 사람의 구성은 바뀌지 않는다.

use std::collections::BTreeMap;

use toml_edit::{DocumentMut, TableLike};

use super::{
    DetectContext, DetectedTask, Found, TaskDetector, file, file_definition, pick_names,
    sha256_hex, shell_safe_name,
};
use crate::config::{RunConfig, RunKindConfig};

/// 도구 하나.
pub struct Tool {
    /// 감지기 id. `command` 로 도는 도구는 프로그램 이름이기도 하다.
    pub id: &'static str,
    /// 읽는 파일. 첫째가 출처(그 글의 해시가 정의 본문에 든다)다.
    pub sources: &'static [&'static str],
    /// 이 도구를 쓰는 프로젝트인가.
    pub used: When,
    pub presets: &'static [Preset],
}

/// 프리셋 하나.
pub struct Preset {
    /// 감지된 태스크의 이름(열쇠의 끝). [`EACH`] 자리는 [`When::Each`] 의 이름.
    pub name: &'static str,
    pub run: Run,
    pub when: When,
}

/// 프리셋이 채우는 구성.
pub enum Run {
    /// `command` 종류: 프로그램은 [`Tool::id`], 인자는 이것([`EACH`] 자리는 [`When::Each`] 의 이름).
    Args(&'static [&'static str]),
    Cargo(&'static str),
    Go(&'static str, &'static str),
}

/// 조건.
pub enum When {
    Always,
    /// 루트 기준 그 경로에 파일이 있다.
    File(&'static str),
    /// 그 TOML 파일에 그 키가 있다.
    Key(&'static str, &'static [&'static str]),
    /// 그 파일들 가운데 하나의 글에 이 낱말이 있다.
    Mentions(&'static [&'static str], &'static str),
    /// 그 TOML 표의 키마다 하나.
    Each(&'static str, &'static [&'static str]),
    All(&'static [When]),
    Any(&'static [When]),
}

/// [`When::Each`] 의 이름이 드는 자리.
pub const EACH: &str = "{}";

const PYPROJECT: &str = "pyproject.toml";
const UV_LOCK: &str = "uv.lock";
const CARGO_TOML: &str = "Cargo.toml";

pub static UV: Tool = Tool {
    id: "uv",
    sources: &[PYPROJECT, UV_LOCK],
    used: When::Any(&[When::File(UV_LOCK), When::Key(PYPROJECT, &["tool", "uv"])]),
    presets: &[
        Preset {
            name: "sync",
            run: Run::Args(&["sync"]),
            when: When::Always,
        },
        Preset {
            name: "run {}",
            run: Run::Args(&["run", EACH]),
            when: When::Each(PYPROJECT, &["project", "scripts"]),
        },
        Preset {
            name: "run pytest",
            run: Run::Args(&["run", "pytest"]),
            when: When::Mentions(&[PYPROJECT, UV_LOCK], "pytest"),
        },
    ],
};

pub static CARGO: Tool = Tool {
    id: "cargo",
    sources: &[CARGO_TOML],
    used: When::File(CARGO_TOML),
    presets: &[
        Preset {
            name: "build",
            run: Run::Cargo("build"),
            when: When::Always,
        },
        Preset {
            name: "clippy",
            run: Run::Cargo("clippy"),
            when: When::Always,
        },
        Preset {
            name: "run",
            run: Run::Cargo("run"),
            // 루트가 가상 워크스페이스거나 라이브러리뿐이면 `cargo run` 은 무엇을 돌릴지 몰라 실패한다.
            when: When::All(&[
                When::Key(CARGO_TOML, &["package"]),
                When::Any(&[When::File("src/main.rs"), When::Key(CARGO_TOML, &["bin"])]),
            ]),
        },
        Preset {
            name: "test",
            run: Run::Cargo("test"),
            when: When::Always,
        },
    ],
};

pub static GO: Tool = Tool {
    id: "go",
    sources: &["go.mod"],
    used: When::File("go.mod"),
    presets: &[
        Preset {
            name: "run",
            run: Run::Go("run", "."),
            when: When::File("main.go"),
        },
        Preset {
            name: "test",
            run: Run::Go("test", "./..."),
            when: When::Always,
        },
    ],
};

/// 한 번의 감지가 읽은 파일. 같은 파일을 조건마다 다시 읽지 않는다.
struct Files<'a> {
    cx: &'a DetectContext<'a>,
    text: BTreeMap<&'static str, Option<String>>,
    toml: BTreeMap<&'static str, DocumentMut>,
}

impl<'a> Files<'a> {
    fn new(cx: &'a DetectContext<'a>) -> Self {
        Self {
            cx,
            text: BTreeMap::new(),
            toml: BTreeMap::new(),
        }
    }

    fn text(&mut self, name: &'static str) -> Result<Option<&str>, String> {
        if !self.text.contains_key(name) {
            let text = if self.cx.entries.contains(name) {
                file::read(self.cx.root, name)?.map(|(_, text)| text)
            } else {
                None
            };
            self.text.insert(name, text);
        }
        Ok(self.text[name].as_deref())
    }

    fn table(
        &mut self,
        name: &'static str,
        path: &[&str],
    ) -> Result<Option<&dyn TableLike>, String> {
        let Some(item) = self.item(name, path)? else {
            return Ok(None);
        };
        Ok(item.as_table_like())
    }

    fn item(
        &mut self,
        name: &'static str,
        path: &[&str],
    ) -> Result<Option<&toml_edit::Item>, String> {
        if !self.toml.contains_key(name) {
            let Some(text) = self.text(name)? else {
                return Ok(None);
            };
            // 까닭에는 파일 내용을 싣지 않는다 — 줄 번호만.
            let doc = text.parse::<DocumentMut>().map_err(|e| {
                let at = e.span().map_or(0, |span| span.start).min(text.len());
                let line = text.as_bytes()[..at]
                    .iter()
                    .filter(|b| **b == b'\n')
                    .count()
                    + 1;
                format!("{name}: not valid TOML at line {line}")
            })?;
            self.toml.insert(name, doc);
        }
        let mut item = self.toml[name].as_item();
        for key in path {
            match item.as_table_like().and_then(|t| t.get(key)) {
                Some(next) => item = next,
                None => return Ok(None),
            }
        }
        Ok(Some(item))
    }

    /// 조건이 맞는가. [`When::Each`] 는 표에 키가 하나라도 있는가다.
    fn holds(&mut self, when: &When) -> Result<bool, String> {
        Ok(match when {
            When::Always => true,
            When::File(path) => self.cx.root.join(path).is_file(),
            When::Key(file, path) => self.item(file, path)?.is_some(),
            // 읽지 못하는 파일(1 MiB 를 넘는 잠금 파일 등)은 낱말이 없는 것으로 본다 — 그 프리셋 하나만 빠진다.
            When::Mentions(files, word) => files
                .iter()
                .any(|f| matches!(self.text(f), Ok(Some(text)) if text.contains(word))),
            When::Each(file, path) => self.table(file, path)?.is_some_and(|t| !t.is_empty()),
            When::All(all) => {
                for when in *all {
                    if !self.holds(when)? {
                        return Ok(false);
                    }
                }
                true
            }
            When::Any(any) => {
                for when in *any {
                    if self.holds(when)? {
                        return Ok(true);
                    }
                }
                false
            }
        })
    }
}

impl Tool {
    fn task(
        &self,
        cx: &DetectContext<'_>,
        preset: &Preset,
        each: &str,
        digest: &str,
    ) -> DetectedTask {
        let fill = |text: &str| text.replace(EACH, each);
        let (kind, shown) = match &preset.run {
            Run::Args(args) => {
                let args: Vec<String> = args.iter().map(|a| fill(a)).collect();
                let shown = args.join(" ");
                let program = self.id.to_owned();
                (RunKindConfig::Command { program, args }, shown)
            }
            Run::Cargo(command) => (
                RunKindConfig::Cargo {
                    command: (*command).to_owned(),
                    args: Vec::new(),
                },
                (*command).to_owned(),
            ),
            Run::Go(command, package) => (
                RunKindConfig::Go {
                    command: (*command).to_owned(),
                    package: Some((*package).to_owned()),
                    args: Vec::new(),
                },
                format!("{command} {package}"),
            ),
        };
        let name = fill(preset.name);
        DetectedTask {
            detector: self.id,
            source: cx.root.join(self.sources[0]),
            config: named(format!("{} {shown}", self.id), kind),
            definition: file_definition(digest, &name),
            name,
        }
    }
}

/// 이름과 종류뿐인 구성.
pub(super) fn named(name: String, kind: RunKindConfig) -> RunConfig {
    RunConfig {
        name,
        kind,
        cwd: None,
        env: Default::default(),
        env_file: Vec::new(),
        profiles: Default::default(),
        debug: None,
        before: Vec::new(),
        ready: None,
    }
}

impl TaskDetector for Tool {
    fn id(&self) -> &'static str {
        self.id
    }

    fn sources(&self) -> &'static [&'static str] {
        self.sources
    }

    fn detect(&self, cx: &DetectContext<'_>) -> Result<Found, String> {
        let mut found = Found::default();
        if !self.sources.iter().any(|s| cx.entries.contains(*s)) {
            return Ok(found);
        }
        let mut files = Files::new(cx);
        if !files.holds(&self.used)? {
            return Ok(found);
        }
        let digest = sha256_hex(files.text(self.sources[0])?.unwrap_or_default());
        for preset in self.presets {
            if let When::Each(file, path) = &preset.when {
                let names: Vec<String> = files
                    .table(file, path)?
                    .map(|t| t.iter().map(|(k, _)| k.to_owned()).collect())
                    .unwrap_or_default();
                // 저장소가 정한 이름이 인자가 된다 — `-` 로 시작하면 그 도구의 옵션으로 읽힌다.
                let all = names.len();
                let safe: Vec<String> = names.into_iter().filter(|n| shell_safe_name(n)).collect();
                if safe.len() < all {
                    found.skipped.push(format!(
                        "{file}: skipped {} name(s) with characters other than letters, digits, `_`, `-`, `.`, `+` and `/`",
                        all - safe.len()
                    ));
                }
                for name in pick_names(file, safe, &mut found.skipped) {
                    found.tasks.push(self.task(cx, preset, &name, &digest));
                }
            } else if files.holds(&preset.when)? {
                found.tasks.push(self.task(cx, preset, "", &digest));
            }
        }
        // `[project.scripts]` 에 `pytest` 가 있으면 두 프리셋이 같은 이름을 낸다.
        found.tasks.sort_by(|a, b| a.name.cmp(&b.name));
        found.tasks.dedup_by(|a, b| a.name == b.name);
        Ok(found)
    }
}

/// 이 구성을 실행하는 것만으로 패키지를 받을 수 있는가 — 사람에게 띄우기 전에 알린다(첫 실행 확인 · 에이전트의 승인 계획). `uv run` 은 명령
/// 전에 환경을 맞추므로 이름만 봐서는 알 수 없다. 확실하지 않으면 참이다.
pub fn may_download(kind: &RunKindConfig, argv: &[String]) -> bool {
    match kind {
        // 셸 글은 명령마다 낱말로만 가른다(따옴표를 풀지 않는다 — 알림이지 판정이 아니다).
        RunKindConfig::Shell { command } => command.split([';', '&', '|', '\n']).any(|part| {
            let words: Vec<&str> = part.split_whitespace().collect();
            downloads(&words)
        }),
        _ => downloads(&argv.iter().map(String::as_str).collect::<Vec<_>>()),
    }
}

fn downloads(argv: &[&str]) -> bool {
    let Some((program, args)) = argv.split_first() else {
        return false;
    };
    let program = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let program = program.strip_suffix(".exe").unwrap_or(program);
    match program {
        "uvx" | "npx" | "bunx" => true,
        "uv" => args
            .iter()
            .position(|a| matches!(*a, "run" | "sync" | "tool"))
            .is_some_and(|at| {
                // 뒤의 명령(`uv run pytest --offline`)이 아니라 uv 자신의 옵션만 본다.
                !args[..at]
                    .iter()
                    .chain(args[at + 1..].iter().take_while(|a| a.starts_with('-')))
                    .any(|a| matches!(*a, "--offline" | "--no-sync"))
            }),
        "npm" | "pnpm" | "yarn" | "bun" => matches!(
            args.first(),
            Some(&("install" | "i" | "ci" | "add" | "dlx" | "x" | "exec"))
        ),
        _ => false,
    }
}
