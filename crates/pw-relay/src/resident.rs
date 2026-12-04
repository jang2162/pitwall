//! 상주(18-m7-plan M7-24 ⑤ · 결정 M7-D2): **사람이 「이 머신에 상주시키기」 를 고를 때만** 데몬을 launchd(macOS) · systemd
//! user(Linux) 단위로 둔다 — 기본은 SSH 로 띄운 데몬이 유휴 규칙(M7-04 ④)까지 사는 것이고, 그래서 재부팅 뒤 첫 연결은 SSH 다.
//! 단위 파일을 **새로 만드는** 것은 `pitwall-relay resident on` 뿐이다(데몬 · `proxy` · 설치는 만들지 않는다). install.sh ·
//! Homebrew · apt 는 없다.
//!
//! - macOS: `~/Library/LaunchAgents/dev.pitwall.relay.<채널>.plist`, `launchctl bootstrap gui/<uid>` · `bootout`.
//! - Linux: `$XDG_CONFIG_HOME/systemd/user/pitwall-relay-<채널>.service`(없으면 `~/.config/…`), `systemctl --user enable --now` ·
//!   `disable --now`. 로그아웃 뒤에도 살리려면 사람이 `loginctl enable-linger` 를 따로 한다(관리자 권한이 들 수 있어 Pitwall 이 하지
//!   않는다 — `on` 이 안내를 찍는다).
//! - **판 독립 진입점**(19-v1-plan V1-08 · 18 G4): 단위는 판 바이너리가 아니라 바이너리 폴더(`$DATA/relay/`)의 심링크
//!   `pitwall-relay-<채널>-current`([`entry_name`])를 `daemon --resident` 로 띄운다. 링크는 판 바이너리 하나를 가리킨다. 판을 올리면
//!   **링크만 바뀌고 단위 파일은 그대로다** — 새 판 데몬이 뜰 때 [`Resident::follow`] 가 링크를 자기에게 돌린다(링크가 더 높은 판을
//!   가리키면 두고). 링크는 임시 이름(`.pitwall-relay-<채널>-current.<pid>.tmp` — 판 바꾸기의 조사 · 정리가 보는 `pitwall-relay-*` 가
//!   아니다)에 만들고 `rename` 으로 바꾼다 — 단위가 반쯤 바뀐 링크를 읽는 때가 없다. 링크가 가리키는 판이 없으면
//!   [`Resident::entry_target`] 이 그 판 이름과 고치는 명령을 담은 오류를 낸다(`resident status` 가 그것으로 실패한다).
//!   고르는 셈(가장 높은 판을 찾는 작은 진입점)이 아니라 링크인 까닭: 띄울 판은 「마지막으로 뜬 가장 높은 판」 으로 이미 정해져
//!   있어 부팅 때 다시 고를 것이 없고, 프로세스 · 셸 스크립트가 하나 더 끼지 않는다(launchd · systemd 는 심링크를 따라 exec 한다).
//!   Relay 는 macOS · Linux 만이라(M7-D4) Windows 의 링크 차이는 없다.
//! - **옛 단위의 이주**: V1-08 전의 단위는 판 바이너리 경로를 담고 있다. [`Resident::follow`] 는 단위 글이 **이 설치가 쓴 틀 그대로**
//!   이고 그 프로그램이 진입점 폴더의 판 바이너리(`pitwall-relay-<채널>-<판>`)일 때만 한 번 지금 꼴(진입점)로 고쳐 쓴다 — 새로 만들지는
//!   않는다(단위가 없으면 아무것도 쓰지 않는다). 그 밖의 단위(다른 설치의 진입점 · 손으로 고친 단위 · 알아볼 수 없는 글)는 건드리지 않고
//!   진입점도 돌리지 않는다([`Follow::Foreign`] — 리뷰 F1). 진입점은 진입점 폴더에 깔린 판 바이너리만 가리키게 돌린다(개발 빌드 등
//!   폴더 밖 바이너리는 [`Follow::NotInstalled`] — `resident on` 으로 사람이 고른 것은 그대로 둔다).
//! - 진입점 폴더는 바꾸기 전에 이 사용자 전용(0700 · 소유자 · 심링크 아님 — `crate::socket::private_dir`)인지 본다. 판 사이의 동시
//!   `follow` 는 진입점 폴더의 잠금 파일(`.pitwall-relay-<채널>-current.lock`, `flock`)로 줄 세운다.
//! - 채널마다 하나다. `off` 는 단위를 내리고(서비스 관리자가 띄운 상주 데몬이 끝난다) 파일과 진입점을 지운다. 진입점으로 상주를 이은
//!   데몬(서비스 관리자 밖)은 [`Resident::carries`] 를 주기적으로 보고 상주에서 내려와 유휴 규칙으로 끝난다(리뷰 F2 — `apps/relay`).
//!   그 뒤 데몬은 SSH 로 다시 뜰 때만 산다.

use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};

/// 단위 틀에서 프로그램 자리를 찾는 표(글에 나올 수 없는 글자).
const PROGRAM_SLOT: &str = "\u{1}program\u{1}";

/// 상주 단위를 둘 서비스 관리자.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Manager {
    Launchd,
    SystemdUser,
}

impl Manager {
    /// 이 OS 의 것.
    pub fn current() -> Option<Self> {
        if cfg!(target_os = "macos") {
            Some(Self::Launchd)
        } else if cfg!(target_os = "linux") {
            Some(Self::SystemdUser)
        } else {
            None
        }
    }
}

/// 상주를 다루는 데 드는 것.
pub struct Resident {
    pub manager: Manager,
    pub home: PathBuf,
    /// `$XDG_CONFIG_HOME`(Linux).
    pub config_home: Option<PathBuf>,
    /// 이 판의 바이너리(진입점이 가리킬 것).
    pub binary: PathBuf,
    /// 진입점([`entry_name`])을 둘 폴더 — 판 바이너리를 까는 `$DATA/relay/`.
    pub entry_dir: PathBuf,
    pub channel: String,
    pub uid: u32,
    /// 서비스 관리자 명령을 부른다(프로그램, 인자). 시험은 가짜를 넣는다.
    pub run: Runner,
}

/// 서비스 관리자 명령을 부르는 것(프로그램, 인자).
pub type Runner = Box<dyn Fn(&str, &[String]) -> io::Result<()> + Send + Sync>;

/// 단위 파일 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unit {
    pub path: PathBuf,
    pub label: String,
    pub text: String,
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// systemd 의 `ExecStart` 인자 하나(공백 · 따옴표 · `%` · `$` 를 감싼다).
fn systemd_arg(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    format!("\"{escaped}\"")
}

/// 채널 이름에 쓸 수 있는 글자만.
fn safe_channel(channel: &str) -> String {
    channel
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect()
}

/// 채널의 판 독립 진입점 이름(`pitwall-relay-<채널>-current`). 판 바꾸기의 조사(`pw_link::upgrade::SURVEY`)는 이 이름을 판
/// 바이너리로 읽지 않는다(`-<숫자>` 로 끝나지 않는다).
pub fn entry_name(channel: &str) -> String {
    format!("pitwall-relay-{}-current", safe_channel(channel))
}

/// 판 바이너리 이름(`pitwall-relay-<채널>-<판>`)의 판. 그 채널의 이름이 아니거나 판을 읽을 수 없으면 `None`.
pub fn binary_version(file: &str, channel: &str) -> Option<semver::Version> {
    let rest = file.strip_prefix(&format!("pitwall-relay-{}-", safe_channel(channel)))?;
    semver::Version::parse(rest).ok()
}

/// 진입점을 읽지 못함.
#[derive(Debug)]
pub enum EntryError {
    /// 진입점이 없다(또는 링크가 아니다).
    Missing { entry: PathBuf },
    /// 진입점이 가리키는 판 바이너리가 없다.
    Dangling { entry: PathBuf, target: PathBuf },
}

impl std::fmt::Display for EntryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing { entry } => write!(
                f,
                "the resident unit starts {}, which is missing; run `pitwall-relay resident on` from the relay you use",
                entry.display()
            ),
            Self::Dangling { entry, target } => write!(
                f,
                "the resident unit starts {}, which points at {}, and that relay is not installed; \
                 run `pitwall-relay resident on` from the relay you use",
                entry.display(),
                target.display()
            ),
        }
    }
}

impl std::error::Error for EntryError {}

/// [`Resident::follow`] 의 결과.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Follow {
    /// 상주가 꺼져 있다(단위가 없다) — 아무것도 쓰지 않았다.
    Off,
    /// 진입점이 이 판을 가리킨다. `moved` — 이번에 링크를 이 판으로 돌렸다. `migrated` — 옛 꼴 단위를 고쳐 썼다.
    ThisVersion { moved: bool, migrated: bool },
    /// 진입점이 더 높은 판을 가리킨다 — 두었다.
    Newer { target: String },
    /// 단위가 이 설치가 쓴 것이 아니다(다른 설치의 진입점 · 손으로 고친 단위 · 알아볼 수 없는 글) — 단위도 진입점도 건드리지 않았다.
    Foreign { unit: PathBuf },
    /// 이 바이너리는 진입점 폴더에 깔린 판이 아니다(개발 빌드 등) — 진입점을 두었다.
    NotInstalled,
}

/// 단위 글이 누구의 것인가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// 이 설치가 쓴 지금 꼴(진입점을 띄움).
    Current,
    /// 이 설치가 쓴 V1-08 전 꼴(진입점 폴더의 판 바이너리를 띄움).
    Legacy,
    Foreign,
}

/// `xml` 의 거꿀. 틀과 견주어 다시 맞춰 보므로 모호해도 된다.
fn unxml(text: &str) -> String {
    text.replace("&quot;", "\"")
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&")
}

/// `systemd_arg` 의 거꿀(감싼 따옴표 안쪽).
fn unsystemd(text: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.push(chars.next()?),
            '%' | '$' => {
                if chars.next()? != c {
                    return None;
                }
                out.push(c);
            }
            c => out.push(c),
        }
    }
    Some(out)
}

/// 이 사용자의 로그인 HOME(passwd) — 시험이 진짜 HOME 으로 바이너리를 띄웠는지 가리는 데 쓴다(`apps/relay`).
pub fn login_home(uid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buf = vec![0 as libc::c_char; 16 * 1024];
    // SAFETY: passwd 는 C 구조체라 0 으로 채워도 된다. getpwuid_r 은 buf 안에만 쓴다.
    let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
    let mut out = std::ptr::null_mut();
    // SAFETY: 모든 포인터가 이 함수의 살아 있는 값을 가리킨다.
    let rc = unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr(), buf.len(), &mut out) };
    if rc != 0 || out.is_null() || pwd.pw_dir.is_null() {
        return None;
    }
    // SAFETY: getpwuid_r 이 성공하면 pw_dir 은 buf 안의 NUL 로 끝나는 글이다.
    let dir = unsafe { std::ffi::CStr::from_ptr(pwd.pw_dir) };
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(dir.to_bytes())))
}

impl Resident {
    /// 판 독립 진입점의 자리.
    pub fn entry(&self) -> PathBuf {
        self.entry_dir.join(entry_name(&self.channel))
    }

    /// 진입점이 가리키는 바이너리(상대 링크는 진입점 폴더 기준). 없으면 [`EntryError`].
    pub fn entry_target(&self) -> Result<PathBuf, EntryError> {
        let entry = self.entry();
        let Ok(target) = std::fs::read_link(&entry) else {
            return Err(EntryError::Missing { entry });
        };
        let target = self.entry_dir.join(target);
        if target.is_file() {
            Ok(target)
        } else {
            Err(EntryError::Dangling { entry, target })
        }
    }

    /// 진입점을 이 판 바이너리로 돌린다 — 임시 이름의 링크를 만들어 `rename` 으로 바꾼다(원자적). 바이너리가 진입점 폴더에 있으면
    /// 이름만(상대 링크), 아니면 절대 경로를 가리킨다. 진입점 폴더가 이 사용자 전용이 아니면 바꾸지 않고 실패한다.
    pub fn point_entry(&self) -> io::Result<()> {
        let _lock = self.lock_entry()?;
        self.point_entry_locked()
    }

    /// 진입점 폴더를 확인하고(판 바이너리 폴더는 설치기가 0700 으로 만든다 — 기기 키도 여기 있다. 없으면 같게 만들고, 넓으면 거절)
    /// 판 사이의 잠금을 쥔다. 돌려준 파일을 놓으면 풀린다.
    fn lock_entry(&self) -> io::Result<std::fs::File> {
        crate::socket::private_dir(&self.entry_dir, self.uid)?;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(
                self.entry_dir
                    .join(format!(".{}.lock", entry_name(&self.channel))),
            )?;
        // SAFETY: 열린 파일의 fd 다. flock 은 메모리를 건드리지 않는다.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(file)
    }

    fn point_entry_locked(&self) -> io::Result<()> {
        let target = match (self.binary.parent(), self.binary.file_name()) {
            (Some(dir), Some(name)) if same_dir(dir, &self.entry_dir) => PathBuf::from(name),
            _ => self.binary.clone(),
        };
        let tmp = self.entry_dir.join(format!(
            ".{}.{}.tmp",
            entry_name(&self.channel),
            std::process::id()
        ));
        match std::fs::remove_file(&tmp) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        std::os::unix::fs::symlink(&target, &tmp)?;
        std::fs::rename(&tmp, self.entry()).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })
    }

    /// 데몬이 뜰 때 부른다(판 바꾸기 — 18 G4). 단위가 없으면 아무것도 하지 않는다([`Follow::Off`]). 이 설치가 쓴 단위가 아니면
    /// 건드리지 않는다([`Follow::Foreign`]). 이 설치의 것이면 ① 진입점이 더 높은 판이면 두고([`Follow::Newer`]) ② 이 바이너리가 진입점
    /// 폴더의 판이 아니면 두고([`Follow::NotInstalled`] — 이미 이것을 가리키면 [`Follow::ThisVersion`]) ③ 옛 꼴이면 지금 꼴로 한 번 고쳐
    /// 쓰고 ④ 진입점이 없거나 · 가리키는 판이 없거나 · 판을 읽을 수 없거나 · `version` 보다 낮은 판이면 이 판으로 돌린다. 서비스 관리자는
    /// 부르지 않는다 — 옛 꼴을 고쳐 쓴 systemd 만 `daemon-reload` 해 떠 있는 단위가 다시 뜰 때 새 `ExecStart` 를 읽게 한다(실패는 둔다).
    /// 떠 있는 상주 데몬은 그대로 두고(새 판에 직접 포트를 넘긴다 — `crate::handover`), 다음 로그인 · 재부팅에 단위가 진입점으로 새 판을
    /// 띄운다.
    pub fn follow(&self, version: &str) -> io::Result<Follow> {
        let unit = self.unit();
        if !unit.path.is_file() {
            return Ok(Follow::Off);
        }
        // 남의 단위면 진입점 폴더도 만들지 않는다.
        let Ok(text) = std::fs::read_to_string(&unit.path) else {
            return Ok(Follow::Foreign { unit: unit.path });
        };
        if self.kind(&text) == Kind::Foreign {
            return Ok(Follow::Foreign { unit: unit.path });
        }
        let _lock = self.lock_entry()?;
        // 잠금을 기다리는 동안 다른 판이 고쳐 썼을 수 있다 — 다시 읽는다.
        let Ok(text) = std::fs::read_to_string(&unit.path) else {
            return Ok(Follow::Off);
        };
        let kind = self.kind(&text);
        if kind == Kind::Foreign {
            return Ok(Follow::Foreign { unit: unit.path });
        }
        let mine = semver::Version::parse(version).ok();
        let current = std::fs::read_link(self.entry()).ok().and_then(|target| {
            let full = self.entry_dir.join(&target);
            full.is_file().then_some(full)
        });
        if let Some(current) = &current {
            let name = current
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if let (Some(theirs), Some(mine)) = (binary_version(&name, &self.channel), &mine)
                && theirs > *mine
            {
                return Ok(Follow::Newer { target: name });
            }
        }
        let here = std::fs::canonicalize(&self.binary).ok();
        let already = match (&current, &here) {
            (Some(current), Some(here)) => {
                std::fs::canonicalize(current).ok().as_ref() == Some(here)
            }
            _ => false,
        };
        if !already && !self.installed(&self.binary) {
            return Ok(Follow::NotInstalled);
        }
        let migrated = kind == Kind::Legacy;
        if migrated {
            write_file(&unit.path, &unit.text)?;
            if self.manager == Manager::SystemdUser
                && let Err(e) = (self.run)("systemctl", &["--user".into(), "daemon-reload".into()])
            {
                tracing::warn!(%e, "cannot reload the rewritten resident unit; the next login reads it");
            }
        }
        if !already {
            self.point_entry_locked()?;
        }
        Ok(Follow::ThisVersion {
            moved: !already,
            migrated,
        })
    }

    /// 이 데몬이 아직 상주를 잇는가 — 이 설치의 지금 꼴 단위가 있고 진입점이 이 바이너리를 가리킨다. 진입점으로 상주를 이은 데몬이
    /// 주기적으로 본다(`resident off` 뒤 내려오기 — 리뷰 F2).
    pub fn carries(&self) -> bool {
        let unit = self.unit();
        let ours = std::fs::read_to_string(&unit.path).is_ok_and(|text| text == unit.text);
        ours && match (self.entry_target(), std::fs::canonicalize(&self.binary)) {
            (Ok(target), Ok(here)) => std::fs::canonicalize(target).ok() == Some(here),
            _ => false,
        }
    }

    /// 진입점 폴더에 깔린 이 채널의 판 바이너리인가.
    fn installed(&self, binary: &Path) -> bool {
        binary
            .parent()
            .is_some_and(|d| same_dir(d, &self.entry_dir))
            && binary
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| binary_version(n, &self.channel))
                .is_some()
    }

    /// 단위 글이 이 설치가 쓴 틀 그대로라면 그 틀이 띄우는 프로그램.
    fn program_of(&self, text: &str) -> Option<PathBuf> {
        let slot = self.unit_starting(Path::new(PROGRAM_SLOT)).text;
        let (head, tail) = slot.split_once(PROGRAM_SLOT)?;
        let middle = text.strip_prefix(head)?.strip_suffix(tail)?;
        let program = PathBuf::from(match self.manager {
            Manager::Launchd => unxml(middle),
            Manager::SystemdUser => unsystemd(middle)?,
        });
        (self.unit_starting(&program).text == text).then_some(program)
    }

    fn kind(&self, text: &str) -> Kind {
        match self.program_of(text) {
            Some(program) if program == self.entry() => Kind::Current,
            Some(program) if self.installed(&program) => Kind::Legacy,
            _ => Kind::Foreign,
        }
    }

    pub fn unit(&self) -> Unit {
        self.unit_starting(&self.entry())
    }

    /// `program` 을 `daemon --resident` 로 띄우는 단위(지금 꼴은 진입점, V1-08 전 꼴은 판 바이너리).
    fn unit_starting(&self, program: &Path) -> Unit {
        let channel = safe_channel(&self.channel);
        let binary = program.to_string_lossy();
        match self.manager {
            Manager::Launchd => {
                let label = format!("dev.pitwall.relay.{channel}");
                let text = format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
                     <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
                     <plist version=\"1.0\">\n<dict>\n\
                     \t<key>Label</key>\n\t<string>{label}</string>\n\
                     \t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>{}</string>\n\t\t<string>daemon</string>\n\t\t<string>--resident</string>\n\t</array>\n\
                     \t<key>RunAtLoad</key>\n\t<true/>\n\
                     \t<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>\n\
                     \t<key>ProcessType</key>\n\t<string>Background</string>\n\
                     </dict>\n</plist>\n",
                    xml(&binary)
                );
                Unit {
                    path: self
                        .home
                        .join("Library/LaunchAgents")
                        .join(format!("{label}.plist")),
                    label,
                    text,
                }
            }
            Manager::SystemdUser => {
                let label = format!("pitwall-relay-{channel}.service");
                let text = format!(
                    "# Written by `pitwall-relay resident on`; `pitwall-relay resident off` removes it.\n\
                     [Unit]\nDescription=Pitwall Relay ({channel})\n\n\
                     [Service]\nExecStart={} daemon --resident\nRestart=on-failure\n\n\
                     [Install]\nWantedBy=default.target\n",
                    systemd_arg(&binary)
                );
                let config = self
                    .config_home
                    .clone()
                    .unwrap_or_else(|| self.home.join(".config"));
                Unit {
                    path: config.join("systemd/user").join(&label),
                    label,
                    text,
                }
            }
        }
    }

    /// 단위가 있는가.
    pub fn is_on(&self) -> bool {
        self.unit().path.is_file()
    }

    /// 진입점을 이 판으로 돌리고 단위를 쓰고 올린다(이미 있으면 다시 쓴다).
    pub fn on(&self) -> io::Result<Unit> {
        let unit = self.unit();
        self.point_entry()?;
        if let Some(dir) = unit.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let was_on = unit.path.is_file();
        if was_on {
            // 옛 단위를 먼저 내린다(옛 판 바이너리를 띄우던 것). 이미 내려가 있으면 실패해도 된다.
            if let Err(e) = self.deactivate(&unit) {
                tracing::warn!(%e, "the old resident unit was not running");
            }
        }
        write_file(&unit.path, &unit.text)?;
        // 올리지 못하면 파일을 지운다 — 「상주」 로 보이는데 데몬이 없는 꼴이 되지 않게(리뷰 R1).
        if let Err(e) = self.activate(&unit) {
            let _ = std::fs::remove_file(&unit.path);
            return Err(e);
        }
        Ok(unit)
    }

    fn activate(&self, unit: &Unit) -> io::Result<()> {
        match self.manager {
            Manager::Launchd => (self.run)(
                "launchctl",
                &[
                    "bootstrap".into(),
                    format!("gui/{}", self.uid),
                    unit.path.to_string_lossy().into_owned(),
                ],
            )?,
            Manager::SystemdUser => {
                (self.run)("systemctl", &["--user".into(), "daemon-reload".into()])?;
                (self.run)(
                    "systemctl",
                    &[
                        "--user".into(),
                        "enable".into(),
                        "--now".into(),
                        unit.label.clone(),
                    ],
                )?;
            }
        }
        Ok(())
    }

    fn deactivate(&self, unit: &Unit) -> io::Result<()> {
        match self.manager {
            Manager::Launchd => (self.run)(
                "launchctl",
                &["bootout".into(), format!("gui/{}/{}", self.uid, unit.label)],
            ),
            Manager::SystemdUser => (self.run)(
                "systemctl",
                &[
                    "--user".into(),
                    "disable".into(),
                    "--now".into(),
                    unit.label.clone(),
                ],
            ),
        }
    }

    /// 단위를 내리고(떠 있는 상주 데몬이 끝난다) 파일을 지운다. 없었으면 `false`.
    pub fn off(&self) -> io::Result<bool> {
        let unit = self.unit();
        if !unit.path.is_file() {
            return Ok(false);
        }
        // 내리지 못하면 파일을 남기고 실패로 낸다 — 상주 데몬이 도는데 「꺼짐」 으로 보이지 않게(리뷰 R1).
        self.deactivate(&unit).map_err(|e| {
            io::Error::other(format!(
                "the service manager did not take the relay down ({e}); the unit stays at {} — \
                 remove it by hand if the relay is not running",
                unit.path.display()
            ))
        })?;
        std::fs::remove_file(&unit.path)?;
        // 진입점은 단위만 쓴다 — 함께 걷는다(판 바이너리는 두고).
        if let Err(e) = std::fs::remove_file(self.entry())
            && e.kind() != io::ErrorKind::NotFound
        {
            tracing::warn!(%e, "cannot remove the resident entry point");
        }
        if self.manager == Manager::SystemdUser {
            let _ = (self.run)("systemctl", &["--user".into(), "daemon-reload".into()]);
        }
        Ok(true)
    }
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b
        || matches!(
            (std::fs::canonicalize(a), std::fs::canonicalize(b)),
            (Ok(a), Ok(b)) if a == b
        )
}

fn write_file(path: &Path, text: &str) -> io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("part");
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o644)
            .open(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

/// 서비스 관리자 명령을 실제로 부른다.
pub fn run_command(program: &str, args: &[String]) -> io::Result<()> {
    let status = std::process::Command::new(program).args(args).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "`{program} {}` failed ({status})",
            args.join(" ")
        )))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    fn resident(manager: Manager, home: &Path) -> (Resident, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&calls);
        (
            Resident {
                manager,
                home: home.to_owned(),
                config_home: None,
                binary: PathBuf::from(
                    "/home/me/.local/share/pitwall/relay/pitwall-relay-dev-1.0.0",
                ),
                entry_dir: home.join("data/relay"),
                channel: "dev".into(),
                uid: crate::socket::current_uid(),
                run: Box::new(move |program, args| {
                    seen.lock()
                        .unwrap()
                        .push(format!("{program} {}", args.join(" ")));
                    Ok(())
                }),
            },
            calls,
        )
    }

    /// 시험 ③: 단위 파일은 사람이 `on` 을 고를 때만 생긴다 — 만들기 전에는 없고, 데몬 · 설치 길에서는 이 모듈을 부르지 않는다
    /// (`apps/relay` 의 `resident` 하위 명령만 부른다). `off` 는 단위를 내리고 파일을 지운다.
    #[test]
    fn a_launchd_unit_exists_only_between_on_and_off() {
        let home = tempfile::tempdir().unwrap();
        let (r, calls) = resident(Manager::Launchd, home.path());
        assert!(!r.is_on());
        assert!(!home.path().join("Library").exists());
        let unit = r.on().unwrap();
        assert!(r.is_on());
        assert_eq!(
            unit.path,
            home.path()
                .join("Library/LaunchAgents/dev.pitwall.relay.dev.plist")
        );
        let text = std::fs::read_to_string(&unit.path).unwrap();
        assert!(text.contains("<string>daemon</string>"));
        assert!(text.contains("<string>--resident</string>"));
        // 단위는 판 바이너리가 아니라 진입점을 띄운다(V1-08).
        assert!(text.contains(&format!(
            "<string>{}</string>",
            home.path().join("data/relay/pitwall-relay-dev-current").display()
        )));
        assert!(!text.contains("pitwall-relay-dev-1.0.0"));
        assert_eq!(
            std::fs::read_link(r.entry()).unwrap(),
            PathBuf::from("/home/me/.local/share/pitwall/relay/pitwall-relay-dev-1.0.0")
        );
        assert_eq!(
            calls.lock().unwrap().as_slice(),
            [format!(
                "launchctl bootstrap gui/{} {}",
                r.uid,
                unit.path.display()
            )]
        );
        assert!(r.off().unwrap());
        assert!(!r.is_on());
        assert_eq!(
            calls.lock().unwrap().last().unwrap(),
            &format!("launchctl bootout gui/{}/dev.pitwall.relay.dev", r.uid)
        );
        // 두 번째 끄기는 할 것이 없다.
        assert!(!r.off().unwrap());
    }

    #[test]
    fn a_systemd_user_unit_is_enabled_and_really_disabled() {
        let home = tempfile::tempdir().unwrap();
        let (r, calls) = resident(Manager::SystemdUser, home.path());
        let unit = r.on().unwrap();
        assert_eq!(
            unit.path,
            home.path()
                .join(".config/systemd/user/pitwall-relay-dev.service")
        );
        let text = std::fs::read_to_string(&unit.path).unwrap();
        assert!(text.contains(&format!(
            "ExecStart=\"{}\" daemon --resident",
            home.path()
                .join("data/relay/pitwall-relay-dev-current")
                .display()
        )));
        assert_eq!(
            calls.lock().unwrap().as_slice(),
            [
                "systemctl --user daemon-reload",
                "systemctl --user enable --now pitwall-relay-dev.service"
            ]
        );
        assert!(r.off().unwrap());
        assert!(!unit.path.exists());
        assert!(
            std::fs::symlink_metadata(r.entry()).is_err(),
            "the entry point stayed"
        );
        assert_eq!(
            calls.lock().unwrap()[2..],
            [
                "systemctl --user disable --now pitwall-relay-dev.service",
                "systemctl --user daemon-reload"
            ]
        );
    }

    /// 다시 `on` 하면 옛 단위를 먼저 내리고 이 판으로 바꿔 쓴다.
    #[test]
    fn on_again_replaces_the_unit() {
        let home = tempfile::tempdir().unwrap();
        let (r, calls) = resident(Manager::Launchd, home.path());
        r.on().unwrap();
        r.on().unwrap();
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert!(calls[1].starts_with("launchctl bootout"));
    }

    /// 리뷰 R1: 서비스 관리자가 실패하면 `on` 은 파일을 남기지 않고, `off` 는 실패로 내고 파일을 남긴다(꺼진 척하지 않는다).
    #[test]
    fn a_failing_service_manager_is_an_error_not_a_quiet_state() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        r.run = Box::new(|_, _| Err(io::Error::other("launchctl failed")));
        assert!(r.on().is_err());
        assert!(!r.is_on(), "a unit that never came up was left behind");
        let (ok, _) = resident(Manager::Launchd, home.path());
        ok.on().unwrap();
        assert!(r.off().is_err());
        assert!(
            r.is_on(),
            "the unit was removed while the relay may still run"
        );
        assert!(ok.off().unwrap());
    }

    #[test]
    fn paths_and_names_are_escaped() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        r.entry_dir = PathBuf::from("/a b/<x>&\"y\"");
        r.channel = "dev/../../x".into();
        let unit = r.unit();
        assert!(
            unit.text
                .contains("/a b/&lt;x&gt;&amp;&quot;y&quot;/pitwall-relay-dev....x-current")
        );
        assert_eq!(unit.label, "dev.pitwall.relay.dev....x");
        assert_eq!(
            unit.path.parent().unwrap(),
            home.path().join("Library/LaunchAgents")
        );
        r.manager = Manager::SystemdUser;
        r.entry_dir = PathBuf::from("/a b/%h$x");
        assert!(
            r.unit()
                .text
                .contains("ExecStart=\"/a b/%%h$$x/pitwall-relay-dev....x-current\" daemon")
        );
    }

    /// 판 바이너리 흉내 — 실행하면 제 판을 찍는다.
    fn fake_binary(dir: &Path, version: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        std::os::unix::fs::DirBuilderExt::mode(std::fs::DirBuilder::new().recursive(true), 0o700)
            .create(dir)
            .unwrap();
        let path = dir.join(format!("pitwall-relay-dev-{version}"));
        std::fs::write(&path, format!("#!/bin/sh\necho {version}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    /// 단위가 띄우는 것(launchd 의 `ProgramArguments` 첫째 · systemd 의 `ExecStart` 첫째)을 그대로 실행한 출력.
    fn launched_by(unit: &Unit) -> String {
        let program = if let Some(rest) = unit.text.split("<array>\n\t\t<string>").nth(1) {
            rest.split("</string>").next().unwrap().to_owned()
        } else {
            let line = unit
                .text
                .lines()
                .find_map(|l| l.strip_prefix("ExecStart=\""))
                .unwrap();
            line.split('"').next().unwrap().to_owned()
        };
        let out = std::process::Command::new(program).output().unwrap();
        assert!(out.status.success(), "{out:?}");
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    }

    fn at(r: &Resident, binary: &Path) -> Resident {
        Resident {
            manager: r.manager,
            home: r.home.clone(),
            config_home: None,
            binary: binary.to_owned(),
            entry_dir: r.entry_dir.clone(),
            channel: r.channel.clone(),
            uid: r.uid,
            run: Box::new(|program, args| panic!("called {program} {args:?}")),
        }
    }

    /// 19-v1-plan V1-08 · 18 G4: 판을 올린 뒤 상주 단위 파일은 한 바이트도 바뀌지 않고, 단위가 띄우는 것(진입점)이 새 판을 띄운다.
    /// 새 판의 `follow` 는 서비스 관리자를 부르지 않는다(부르면 `at` 의 가짜가 멈춘다).
    #[test]
    fn upgrading_moves_the_entry_point_and_leaves_the_unit_alone() {
        for manager in [Manager::Launchd, Manager::SystemdUser] {
            let home = tempfile::tempdir().unwrap();
            let (mut r, _) = resident(manager, home.path());
            let old = fake_binary(&r.entry_dir, "1.0.0");
            let new = fake_binary(&r.entry_dir, "2.0.0");
            r.binary = old;
            let unit = r.on().unwrap();
            let before = std::fs::read(&unit.path).unwrap();
            assert_eq!(launched_by(&unit), "1.0.0");
            // 바이너리 폴더 안이면 상대 링크다(폴더를 옮겨도 깨지지 않는다).
            assert_eq!(
                std::fs::read_link(r.entry()).unwrap(),
                PathBuf::from("pitwall-relay-dev-1.0.0")
            );

            let upgraded = at(&r, &new);
            assert_eq!(
                upgraded.follow("2.0.0").unwrap(),
                Follow::ThisVersion {
                    moved: true,
                    migrated: false
                }
            );
            assert_eq!(std::fs::read(&unit.path).unwrap(), before, "{manager:?}");
            assert_eq!(launched_by(&unit), "2.0.0", "{manager:?}");
            // 임시 링크가 남지 않는다.
            let left: Vec<String> = std::fs::read_dir(&r.entry_dir)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".tmp"))
                .collect();
            assert!(left.is_empty(), "{left:?}");
            // 같은 판이 다시 떠도 고칠 것이 없다.
            assert_eq!(
                upgraded.follow("2.0.0").unwrap(),
                Follow::ThisVersion {
                    moved: false,
                    migrated: false
                }
            );
        }
    }

    /// 낮은 판 데몬이 뒤에 떠도(옛 판 Desktop 이 붙음) 진입점을 되돌리지 않는다.
    #[test]
    fn an_older_version_does_not_take_the_entry_point_back() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        let old = fake_binary(&r.entry_dir, "1.0.0");
        r.binary = fake_binary(&r.entry_dir, "2.0.0");
        let unit = r.on().unwrap();
        assert_eq!(
            at(&r, &old).follow("1.0.0").unwrap(),
            Follow::Newer {
                target: "pitwall-relay-dev-2.0.0".into()
            }
        );
        assert_eq!(launched_by(&unit), "2.0.0");
    }

    /// 상주가 꺼져 있으면(단위가 없으면) 데몬의 `follow` 는 진입점도 단위도 만들지 않는다.
    #[test]
    fn follow_writes_nothing_when_not_resident() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::SystemdUser, home.path());
        r.binary = fake_binary(&r.entry_dir, "2.0.0");
        let r = at(&r, &r.binary);
        assert_eq!(r.follow("2.0.0").unwrap(), Follow::Off);
        assert!(std::fs::symlink_metadata(r.entry()).is_err());
        assert!(!r.unit().path.exists());
    }

    /// V1-08 전의 단위(판 바이너리를 띄움)는 새 판이 처음 뜰 때 한 번 진입점 꼴로 고쳐 쓴다.
    #[test]
    fn a_unit_from_before_the_entry_point_is_rewritten_once() {
        for manager in [Manager::Launchd, Manager::SystemdUser] {
            let home = tempfile::tempdir().unwrap();
            let (mut r, _) = resident(manager, home.path());
            let old = fake_binary(&r.entry_dir, "1.0.0");
            r.binary = fake_binary(&r.entry_dir, "2.0.0");
            // 옛 꼴: 진입점 자리에 판 바이너리를 넣은 단위, 진입점 없음.
            let mut legacy = r.unit();
            legacy.text = legacy.text.replace(
                &r.entry().to_string_lossy().into_owned(),
                &old.to_string_lossy(),
            );
            std::fs::create_dir_all(legacy.path.parent().unwrap()).unwrap();
            std::fs::write(&legacy.path, &legacy.text).unwrap();
            assert_eq!(launched_by(&legacy), "1.0.0");

            let calls = Arc::new(Mutex::new(Vec::new()));
            let mut r = at(&r, &r.binary);
            let seen = Arc::clone(&calls);
            r.run = Box::new(move |program, args| {
                seen.lock()
                    .unwrap()
                    .push(format!("{program} {}", args.join(" ")));
                Ok(())
            });
            assert_eq!(
                r.follow("2.0.0").unwrap(),
                Follow::ThisVersion {
                    moved: true,
                    migrated: true
                }
            );
            // 리뷰 권고 7: 고쳐 쓴 systemd 단위는 다시 읽게 한다(launchd 는 다음 로그인에 읽는다).
            let expected: &[&str] = match manager {
                Manager::Launchd => &[],
                Manager::SystemdUser => &["systemctl --user daemon-reload"],
            };
            assert_eq!(calls.lock().unwrap().as_slice(), expected, "{manager:?}");
            let now = std::fs::read_to_string(&legacy.path).unwrap();
            assert_eq!(now, r.unit().text, "{manager:?}");
            assert_eq!(launched_by(&r.unit()), "2.0.0");
            assert_eq!(
                r.follow("2.0.0").unwrap(),
                Follow::ThisVersion {
                    moved: false,
                    migrated: false
                }
            );
        }
    }

    /// 진입점이 가리키는 판이 없으면(지워짐) 그 판과 고치는 명령을 담은 오류다. 다음에 뜨는 데몬이 진입점을 자기에게 돌린다.
    #[test]
    fn an_entry_point_to_a_missing_version_is_a_clear_error() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        let gone = fake_binary(&r.entry_dir, "1.0.0");
        r.binary = gone.clone();
        r.on().unwrap();
        assert_eq!(r.entry_target().unwrap(), gone);
        std::fs::remove_file(&gone).unwrap();
        let e = r.entry_target().unwrap_err().to_string();
        assert!(e.contains("pitwall-relay-dev-1.0.0"), "{e}");
        assert!(e.contains("not installed"), "{e}");
        assert!(e.contains("pitwall-relay resident on"), "{e}");
        std::fs::remove_file(r.entry()).unwrap();
        let e = r.entry_target().unwrap_err().to_string();
        assert!(e.contains("missing"), "{e}");

        let new = fake_binary(&r.entry_dir, "2.0.0");
        let r = at(&r, &new);
        assert!(matches!(
            r.follow("2.0.0").unwrap(),
            Follow::ThisVersion { moved: true, .. }
        ));
        assert_eq!(r.entry_target().unwrap(), new);
    }

    /// 리뷰 F1: 남의 단위(다른 설치의 진입점을 띄움 · 손으로 줄을 더한 단위)는 고쳐 쓰지 않고, 진입점도 돌리지 않으며, 이 데몬을
    /// 상주로 만들지 않는다.
    #[test]
    fn a_unit_this_install_did_not_write_is_left_alone() {
        for manager in [Manager::Launchd, Manager::SystemdUser] {
            let home = tempfile::tempdir().unwrap();
            let (mut r, _) = resident(manager, home.path());
            let old = fake_binary(&r.entry_dir, "1.0.0");
            r.binary = fake_binary(&r.entry_dir, "2.0.0");
            let ours = r.unit();
            let other_install = ours.text.replace(
                &*r.entry().to_string_lossy(),
                "/opt/my/pitwall-relay-dev-current",
            );
            let hand_edited_legacy = ours
                .text
                .replace(&*r.entry().to_string_lossy(), &old.to_string_lossy())
                .replace(
                    "<key>RunAtLoad</key>",
                    "<key>EnvironmentVariables</key><dict><key>FOO</key><string>bar</string></dict>\n\t<key>RunAtLoad</key>",
                )
                .replace("Restart=on-failure", "Environment=FOO=bar\nRestart=on-failure");
            assert_ne!(hand_edited_legacy, ours.text);
            for text in [other_install, hand_edited_legacy, "garbage".to_owned()] {
                std::fs::create_dir_all(ours.path.parent().unwrap()).unwrap();
                std::fs::write(&ours.path, &text).unwrap();
                let _ = std::fs::remove_file(r.entry());
                let r = at(&r, &r.binary);
                let follow = r.follow("2.0.0").unwrap();
                assert_eq!(
                    std::fs::read_to_string(&ours.path).unwrap(),
                    text,
                    "{manager:?}"
                );
                assert!(std::fs::symlink_metadata(r.entry()).is_err(), "{text}");
                assert!(
                    !matches!(follow, Follow::ThisVersion { .. }),
                    "{manager:?} {follow:?}"
                );
            }
        }
    }

    /// 리뷰 권고 1: 진입점 폴더가 다른 사용자에게 열려 있으면 진입점을 돌리지 않고 실패한다(넓은 폴더에 상주 진입점을 쓰지 않는다).
    #[test]
    fn a_wide_entry_folder_is_refused_before_the_link_moves() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        r.binary = fake_binary(&r.entry_dir, "1.0.0");
        let new = fake_binary(&r.entry_dir, "2.0.0");
        r.on().unwrap();
        std::fs::set_permissions(&r.entry_dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let e = at(&r, &new).follow("2.0.0").unwrap_err();
        assert!(e.to_string().contains("open to other users"), "{e}");
        assert_eq!(
            std::fs::read_link(r.entry()).unwrap(),
            PathBuf::from("pitwall-relay-dev-1.0.0")
        );
    }

    /// 진입점 폴더에 깔린 판이 아닌 바이너리(개발 빌드)는 진입점을 가져가지 않는다.
    #[test]
    fn a_binary_outside_the_install_does_not_take_the_entry_point() {
        let home = tempfile::tempdir().unwrap();
        let (mut r, _) = resident(Manager::Launchd, home.path());
        r.binary = fake_binary(&r.entry_dir, "1.0.0");
        let unit = r.on().unwrap();
        let dev = fake_binary(&home.path().join("build"), "9.0.0");
        let dev = {
            let plain = dev.with_file_name("pitwall-relay");
            std::fs::rename(&dev, &plain).unwrap();
            plain
        };
        assert_eq!(at(&r, &dev).follow("9.0.0").unwrap(), Follow::NotInstalled);
        assert_eq!(launched_by(&unit), "1.0.0");
    }

    #[test]
    fn binary_names_give_their_version() {
        assert_eq!(
            binary_version("pitwall-relay-dev-1.10.0", "dev"),
            Some(semver::Version::new(1, 10, 0))
        );
        for (name, channel) in [
            ("pitwall-relay-dev-current", "dev"),
            ("pitwall-relay-stable-1.0.0", "dev"),
            ("pitwall-relay", "dev"),
        ] {
            assert_eq!(binary_version(name, channel), None, "{name}");
        }
    }
}
