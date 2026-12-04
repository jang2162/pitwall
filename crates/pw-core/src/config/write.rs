//! 전역 설정 파일 한 키 쓰기: `$CONFIG/settings.toml` 의 `표.키` 하나만 고치거나 지운다. 언어 설정(`pw-i18n` 의 `ui.language`)과
//! 설정 창의 DB 페이지(`pw-db` 의 `db.settings.set`, 14-m3-plan.md M3-20)가 쓴다. 값의 판정은 부르는 쪽의 몫이다 — 여기는 파일만
//! 다룬다.
//!
//! - 주석 · 서식 · 다른 키는 그대로 둔다(toml_edit). 값이 이미 같으면 쓰지 않는다. 있던 값의 앞뒤 공백 · 꼬리 주석과 그 키 위의 주석 줄은 남긴다(값만 그 자리에서 바꾼다).
//! - 파일이 없으면 `schema = 1` 과 그 키만으로 만든다(지우기면 만들지 않는다). 파일을 읽거나 TOML 로 읽을 수 없으면 **쓰지 않고**
//!   오류다 — 사람이 고치다 만 파일을 덮지 않는다. 설정 계층이 손대지 않는 파일(`schema` 가 앱보다 새 버전이거나 정수가 아님,
//!   [`super::migrate`])도 쓰지 않는다 — 새 버전 Pitwall 이 쓴 파일에 옛 모양의 키를 섞지 않는다. 옛 버전(`schema` 없음)은 고쳐
//!   쓴다 — 다시 읽을 때 설정 계층이 마이그레이션한다.
//! - 심링크는 링크가 아니라 대상 파일을 고친다(dotfiles 연결을 끊지 않는다). 대상이 없는 링크는 오류다. 저장소 안의 개인 파일
//!   ([`write_key`] 에 [`Links::Refuse`])은 링크면 쓰지 않는다 — 그 링크는 저장소가 정한 것이라 대상이 커밋되는 파일일 수 있다
//!   ([`prepare_repository_local`], 15-m4-plan M4-17).
//! - 같은 파일을 다른 프로세스(편집기 · 다른 Pitwall)가 쓰는 경합: 읽은 내용으로 새 내용을 만든 뒤 쓰기 직전에 다시 읽어
//!   달라졌으면 새로 읽은 것으로 다시 만든다([`ATTEMPTS`] 번까지). 파일 잠금은 두지 않는다(편집기 · dotfiles 도구가 잠금을 보지
//!   않는다).
//! - 같은 프로세스 안의 쓰기(설정 창의 DB 페이지 · 다른 창의 언어 쓰기)는 프로세스 전역 잠금([`IN_PROCESS`])으로 한 줄로 세운다 —
//!   다시 읽은 뒤 rename 까지는 임시 파일 쓰기 · fsync 가 들어 짧지 않아, 잠금 없이 두 키를 동시에 쓰면 거의 늘 한쪽이 사라진다
//!   (M3-20 리뷰 1번 — 300/300). 잠금이 막지 못하는 것은 다른 프로세스(편집기 · 다른 Pitwall)와의 그 틈뿐이고, 그 사이에 쓴 쪽의
//!   변경은 이 쓰기에 덮인다.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use toml_edit::{DocumentMut, Item, Table};

use super::migrate::{Schemas, schema_of, write_atomic};

/// 전역 설정 파일 이름(`docs/design/03-architecture.md` 「설정 파일」 표).
pub const SETTINGS_FILE: &str = "settings.toml";

/// 설정 계층이 `settings.toml` 을 부르는 종류 이름(`Schemas::builtin`).
const SETTINGS_KIND: &str = "settings";

/// 경합으로 다시 만드는 횟수.
pub const ATTEMPTS: usize = 3;

/// 이 프로세스의 쓰기를 한 줄로 세우는 잠금(모듈 문서). 읽기 → 고치기 → 다시 읽기 → rename 전체를 쥔다.
static IN_PROCESS: Mutex<()> = Mutex::new(());

#[derive(Debug)]
pub enum WriteError {
    Io {
        path: PathBuf,
        error: io::Error,
    },
    /// 지금 파일이 TOML 이 아니거나, 고칠 표가 표가 아니거나, 앱보다 새 `schema` 다.
    Invalid {
        path: PathBuf,
        message: String,
    },
    /// 몇 번 다시 읽어도 쓰는 사이에 파일이 바뀌었다.
    Busy {
        path: PathBuf,
    },
    /// 쓰면 안 되는 자리다(저장소 안 개인 파일이 링크다 · 쓸 폴더가 프로젝트 밖으로 풀린다). `message` 가 까닭이다.
    Refused {
        path: PathBuf,
        message: String,
    },
    /// 계획([`PlannedEdit`])을 만든 뒤 파일이 바뀌었다 — 계획한 내용을 쓰지 않았다([`apply_planned`]).
    Changed {
        path: PathBuf,
    },
}

/// 쓸 파일이 심볼릭 링크일 때.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Links {
    /// 링크가 아니라 대상 파일을 고친다(전역 설정 — 사람의 dotfiles 연결을 끊지 않는다).
    Follow,
    /// 링크면 쓰지 않는다([`WriteError::Refused`]) — 저장소 안의 개인 파일. 링크를 끊지도 않는다(사람이 만든 링크를 말없이
    /// 바꾸지 않는다).
    Refuse,
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WriteError::Io { path, error } => write!(f, "{}: {error}", path.display()),
            WriteError::Invalid { path, message } | WriteError::Refused { path, message } => {
                write!(f, "{}: {message}", path.display())
            }
            WriteError::Busy { path } => write!(
                f,
                "{}: the file kept changing while it was being written; try again",
                path.display()
            ),
            WriteError::Changed { path } => write!(
                f,
                "{}: the file changed after the edit was planned, so the planned edit was not written",
                path.display()
            ),
        }
    }
}

impl std::error::Error for WriteError {}

/// `config_dir/settings.toml` 의 `key`(`표.키` — 점 하나)를 `value` 로 둔다. `None` 이면 그 키를 지운다(기본값으로 돌린다).
/// 바꿨으면 참, 이미 그 값(지우기면 이미 없음)이면 거짓.
pub fn write_setting(
    config_dir: &Path,
    key: &str,
    value: Option<toml_edit::Value>,
) -> Result<bool, WriteError> {
    write_setting_with(config_dir, key, value, &mut |_| {})
}

/// [`write_setting`] 본체. `before_recheck` 는 새 내용을 만든 뒤 · 다시 읽기 직전에 불린다 — 시험이 그 틈에 다른 쓰기를
/// 끼워 경합을 만든다.
pub fn write_setting_with(
    config_dir: &Path,
    key: &str,
    value: Option<toml_edit::Value>,
    before_recheck: &mut dyn FnMut(&Path),
) -> Result<bool, WriteError> {
    let path = config_dir.join(SETTINGS_FILE);
    let Some((table, name)) = key.split_once('.') else {
        return Err(WriteError::Invalid {
            path,
            message: format!("`{key}` is not a `table.key` setting"),
        });
    };
    write_in(
        &path,
        SETTINGS_KIND,
        &[table, name],
        value,
        Links::Follow,
        before_recheck,
    )
}

/// 설정 파일 `file`(종류 `kind` — `project` · `settings` 등, `schema` 판정에 쓴다)의 키 `path`(표 이름들 + 키, 조각마다 그대로 —
/// 점 · 따옴표가 든 조각도 한 조각이다. TOML 로 쓸 때 따옴표 규칙대로 감싼다)를 `value` 로 둔다. `None` 이면 그 키를 지운다.
/// [`write_setting`] 과 같은 규칙(주석 · 다른 키 보존, 없는 파일은 `schema = 1` 로 만듦, 경합 · 심링크 · 새 `schema` 거절, 같은
/// 프로세스 잠금)이다. 처음 만드는 중간 표는 머리글을 따로 두지 않는다(`[lsp.ruff]` 한 줄). 프로젝트의 개인 파일
/// (`ConfigSource::local_file`)을 고칠 때 쓴다(15-m4-plan M4-17) — 쓰기 전에 `ConfigSource::prepare_local_write` 를 부르고
/// 그것이 돌려준 `links` 를 넘긴다.
pub fn write_key(
    file: &Path,
    kind: &str,
    path: &[&str],
    value: Option<toml_edit::Value>,
    links: Links,
) -> Result<bool, WriteError> {
    write_in(file, kind, path, value, links, &mut |_| {})
}

fn write_in(
    path: &Path,
    kind: &str,
    keys: &[&str],
    value: Option<toml_edit::Value>,
    links: Links,
    before_recheck: &mut dyn FnMut(&Path),
) -> Result<bool, WriteError> {
    // 쓰다 패닉한 쪽이 있어도 파일은 rename 으로만 바뀌므로 반쯤 쓴 내용은 없다 — 독은 무시한다.
    let _one_at_a_time = IN_PROCESS.lock().unwrap_or_else(PoisonError::into_inner);
    let path = path.to_path_buf();
    let io_err = |error| WriteError::Io {
        path: path.clone(),
        error,
    };
    for _ in 0..ATTEMPTS {
        if links == Links::Refuse {
            refuse_link(&path)?;
        }
        let current = read(&path).map_err(io_err)?;
        if current.is_none() && value.is_none() {
            return Ok(false);
        }
        let next = with_key(current.as_deref(), kind, keys, value.as_ref()).map_err(|message| {
            WriteError::Invalid {
                path: path.clone(),
                message,
            }
        })?;
        if current.as_deref() == Some(next.as_str()) {
            return Ok(false);
        }
        // 쓰기 직전에 다시 본다. 그 사이 바뀌었으면 새 내용으로 다시 만든다.
        before_recheck(&path);
        if read(&path).map_err(io_err)? != current {
            continue;
        }
        if links == Links::Refuse {
            refuse_link(&path)?;
        }
        match current {
            Some(_) => write_atomic(&path, &next).map_err(io_err)?,
            None => match create(&path, &next) {
                Ok(()) => {}
                // 다른 쪽이 먼저 만들었다 — 그 파일을 읽어 다시 고친다.
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(io_err(e)),
            },
        }
        return Ok(true);
    }
    Err(WriteError::Busy { path })
}

/// `path` 가 심볼릭 링크면 [`WriteError::Refused`].
fn refuse_link(path: &Path) -> Result<(), WriteError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(WriteError::Refused {
            path: path.to_path_buf(),
            message: "is a symbolic link; Pitwall does not write a personal setting through a link \
                      inside the repository (its target may be a committed file) — replace the link \
                      with a plain file or edit the setting by hand"
                .to_owned(),
        }),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(WriteError::Io {
            path: path.to_path_buf(),
            error,
        }),
    }
}

/// 개인 파일을 무시하게 하는 `.pitwall/.gitignore` 줄(03-architecture 「하이브리드 정책 (D9)」).
pub const LOCAL_IGNORE: &str = "*.local.toml";

/// `file` 이 저장소의 `.pitwall/` 아래면 그 체크아웃 루트(가장 가까운 `.pitwall` 마디의 부모) — 경로의 마디로만 본다(링크를 풀지
/// 않는다). 아니면 `None`.
pub fn repository_checkout_of(file: &Path) -> Option<&Path> {
    file.ancestors()
        .skip(1)
        .find(|a| a.file_name().is_some_and(|n| n == super::PROJECT_DIR))
        .and_then(Path::parent)
}

/// 저장소 안 `.pitwall/` 의 개인 파일 `file`(`<id>.local.toml`)을 쓰기 전에 부른다(15-m4-plan M4-17 리뷰 M1 · M2). `checkout` 은
/// 그 `.pitwall/` 을 담는 체크아웃 루트(메인 체크아웃 또는 연결 워크트리)다.
///
/// - `file` 이 심볼릭 링크면 거절한다([`WriteError::Refused`]). 링크를 끊지 않는다.
/// - 쓸 폴더(없으면 가장 가까운 있는 조상)의 실제 경로가 `checkout` 의 실제 경로 안이 아니면 거절한다 — `.pitwall` 이 링크로
///   프로젝트 밖을 가리키는 경우.
/// - `file` 이 아직 없으면(이 쓰기가 만든다) `.pitwall/.gitignore` 에 [`LOCAL_IGNORE`] 줄이 없을 때 더한다(파일이 없으면 그 줄
///   하나로 만든다). D9 의 「프로젝트 생성 시 자동 추가」 를 맡는 화면이 아직 없어 개인 파일을 처음 만드는 쓰기가 그 자리다.
///   `.gitignore` 가 링크이고 그 줄이 없으면 거절한다(링크 너머를 고치지 않는다).
pub fn prepare_repository_local(checkout: &Path, file: &Path) -> Result<(), WriteError> {
    if check_repository_local(checkout, file)? {
        Ok(())
    } else {
        ignore_local_files(&checkout.join(super::PROJECT_DIR))
    }
}

/// [`prepare_repository_local`] 의 판정만 — 쓰지 않는다(`.gitignore` 줄도 더하지 않는다). 승인을 청하는 툴(`settings_set`)이 계획
/// 단계에서 부른다. `file` 이 이미 있으면 참.
///
/// 설정 창의 `config.values` 가 「파일로 열기」 경로를 싣기 전에도, 그 「파일로 열기」 가 열 파일을 정하기 전에도 이 함수를 지난다 —
/// 커밋된 링크(파일 또는 `.pitwall` 폴더)로 프로젝트 밖 파일을 편집 창에 여는 길이 쓰기 문을 돌아가지 못하게(19-v1-plan V1-21 리뷰 F1).
pub fn check_repository_local(checkout: &Path, file: &Path) -> Result<bool, WriteError> {
    let refused = |message: String| WriteError::Refused {
        path: file.to_path_buf(),
        message,
    };
    let config_dir = checkout.join(super::PROJECT_DIR);
    if !file.starts_with(&config_dir) {
        return Err(refused(format!(
            "is not inside {}, not writing it",
            config_dir.display()
        )));
    }
    refuse_link(file)?;
    let io_err = |path: &Path| {
        let path = path.to_path_buf();
        move |error| WriteError::Io { path, error }
    };
    let real_checkout = fs::canonicalize(checkout).map_err(io_err(checkout))?;
    let folder = file.parent().unwrap_or(&config_dir);
    let existing = folder
        .ancestors()
        .find(|a| fs::symlink_metadata(a).is_ok())
        .unwrap_or(checkout);
    let real_folder = fs::canonicalize(existing).map_err(io_err(existing))?;
    if !real_folder.starts_with(&real_checkout) {
        return Err(refused(format!(
            "{} resolves to {}, outside the project {}; Pitwall does not write a personal setting \
             there — remove the link or edit the setting by hand",
            existing.display(),
            real_folder.display(),
            real_checkout.display()
        )));
    }
    match fs::symlink_metadata(file) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(WriteError::Io {
            path: file.to_path_buf(),
            error,
        }),
    }
}

/// `config_dir/.gitignore` 에 [`LOCAL_IGNORE`] 줄이 없는가(파일이 없거나 읽지 못해도 참) — [`ignore_local_files`] 가 고칠 것인가.
pub fn lacks_local_ignore(config_dir: &Path) -> bool {
    !read(&config_dir.join(".gitignore"))
        .ok()
        .flatten()
        .is_some_and(|text| text.lines().any(|l| l.trim() == LOCAL_IGNORE))
}

/// `config_dir/.gitignore` 에 [`LOCAL_IGNORE`] 줄이 없으면 더한다. 있는 줄 · 주석은 그대로 둔다.
fn ignore_local_files(config_dir: &Path) -> Result<(), WriteError> {
    let path = config_dir.join(".gitignore");
    let io_err = |error| WriteError::Io {
        path: path.clone(),
        error,
    };
    let has_line = |text: &str| text.lines().any(|l| l.trim() == LOCAL_IGNORE);
    fs::create_dir_all(config_dir).map_err(io_err)?;
    for _ in 0..ATTEMPTS {
        let link = fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink());
        let current = read(&path).map_err(io_err)?;
        if current.as_deref().is_some_and(has_line) {
            return Ok(());
        }
        if link {
            return Err(WriteError::Refused {
                path: path.clone(),
                message: format!(
                    "is a symbolic link without a `{LOCAL_IGNORE}` line; Pitwall does not write \
                     through it — add the line yourself so personal settings are not committed"
                ),
            });
        }
        match current {
            None => match create(&path, &format!("{LOCAL_IGNORE}\n")) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(io_err(e)),
            },
            Some(text) => {
                let sep = if text.is_empty() || text.ends_with('\n') {
                    ""
                } else {
                    "\n"
                };
                write_atomic(&path, &format!("{text}{sep}{LOCAL_IGNORE}\n")).map_err(io_err)?;
                return Ok(());
            }
        }
    }
    Err(WriteError::Busy { path })
}

/// 파일 내용. 없으면 `None`. 대상이 없는 심링크는 없는 파일이 아니라 오류다(만들면 링크를 덮는다).
fn read(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if fs::symlink_metadata(path).is_ok() {
                Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "symlink target does not exist",
                ))
            } else {
                Ok(None)
            }
        }
        Err(e) => Err(e),
    }
}

fn create(path: &Path, contents: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()
}

/// 디스크에 쓰지 않고 만든 고칠 계획([`plan_table`]). 승인을 청하는 툴(16-m5-plan M5-16 `open_with_upsert`)이 `before` · `after`
/// 를 계획의 diff 로 보이고, 승인 뒤 [`apply_planned`] 로 **그 내용 그대로** 쓴다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedEdit {
    pub path: PathBuf,
    /// 계획 때 읽은 내용. 없는 파일이면 `None`.
    pub before: Option<String>,
    /// 고친 뒤 내용.
    pub after: String,
}

/// 설정 파일 `file`(종류 `kind`)의 표 `tables`(조각들 — [`write_key`] 와 같은 규칙)를 `entries` 로 **통째로** 바꾼 내용을
/// 만든다. 쓰지 않는다. 그 표에 있던 다른 키 · 아래 표는 남지 않고, 표 위의 주석과 문서 안 자리는 남는다. 있던 것이 인라인
/// 표(또는 인라인 표 안)면 인라인 표로 둔다. 새로 만드는 바깥 표는 머리글을 두지 않는다(`[open_with.tools.zed]` 한 줄). 파일을
/// 읽거나 TOML 로 읽을 수 없으면, 앱보다 새 `schema` 면 [`write_key`] 와 같은 오류다.
pub fn plan_table(
    file: &Path,
    kind: &str,
    tables: &[&str],
    entries: &[(&str, serde_json::Value)],
) -> Result<PlannedEdit, WriteError> {
    let path = file.to_path_buf();
    let entries = entries
        .iter()
        .map(|(k, v)| Ok((*k, toml_value(v)?)))
        .collect::<Result<Vec<_>, String>>()
        .map_err(|message| WriteError::Invalid {
            path: path.clone(),
            message,
        })?;
    let before = read(&path).map_err(|error| WriteError::Io {
        path: path.clone(),
        error,
    })?;
    let after = with_table(before.as_deref(), kind, tables, &entries).map_err(|message| {
        WriteError::Invalid {
            path: path.clone(),
            message,
        }
    })?;
    Ok(PlannedEdit {
        path,
        before,
        after,
    })
}

/// 설정 파일 `file`(종류 `kind`)의 키 `path` 를 `value` 로 바꾼(`None` 이면 지운) 내용을 만든다. 쓰지 않는다 — [`write_key`] 와
/// 같은 규칙의 내용을 승인을 청하는 툴(`settings_set`)이 계획의 diff 로 보이고, 승인 뒤 [`apply_planned`] 로 그 내용 그대로 쓴다.
/// 바뀌는 것이 없으면(이미 그 값 · 지울 키가 없음) `None`.
pub fn plan_key(
    file: &Path,
    kind: &str,
    path: &[&str],
    value: Option<&toml_edit::Value>,
) -> Result<Option<PlannedEdit>, WriteError> {
    let file = file.to_path_buf();
    let before = read(&file).map_err(|error| WriteError::Io {
        path: file.clone(),
        error,
    })?;
    if before.is_none() && value.is_none() {
        return Ok(None);
    }
    let after =
        with_key(before.as_deref(), kind, path, value).map_err(|message| WriteError::Invalid {
            path: file.clone(),
            message,
        })?;
    if before.as_deref() == Some(after.as_str()) {
        return Ok(None);
    }
    Ok(Some(PlannedEdit {
        path: file,
        before,
        after,
    }))
}

/// 설정 파일 내용 `content` 에서 키 `path` 의 값을 TOML 글로(장식 없이). 없거나 TOML 이 아니면 `None`.
pub fn value_text(content: Option<&str>, path: &[&str]) -> Option<String> {
    let doc: DocumentMut = content?.parse().ok()?;
    let (name, tables) = path.split_last()?;
    let mut table: &dyn toml_edit::TableLike = doc.as_table();
    for t in tables {
        table = table.get(t)?.as_table_like()?;
    }
    match table.get(name)? {
        Item::Value(v) => Some(v.clone().decorated("", "").to_string()),
        Item::Table(t) => Some(t.clone().into_inline_table().to_string()),
        Item::ArrayOfTables(a) => Some(a.clone().into_array().to_string()),
        Item::None => None,
    }
}

/// 계획한 내용을 쓴다 — 지금 파일이 계획 때 읽은 [`PlannedEdit::before`] 와 같을 때만. 다르면(없던 파일이 생겼거나 그 반대
/// 포함) 쓰지 않고 [`WriteError::Changed`] 다. [`write_key`] 와 달리 **다시 만들지 않는다** — 승인을 지난 쓰기는 사람이 본 diff
/// 말고는 쓰지 않는다(`crate::registry::plan` 머리 주석의 TOCTOU 규약). 같은 프로세스의 다른 쓰기와는 [`IN_PROCESS`] 로 한 줄로
/// 서고, 비교 뒤 rename 까지의 틈은 다른 프로세스에 대해서만 남는다([`write_key`] 와 같다). `links` 는 [`write_key`] 와 같다.
pub fn apply_planned(edit: &PlannedEdit, links: Links) -> Result<(), WriteError> {
    let _one_at_a_time = IN_PROCESS.lock().unwrap_or_else(PoisonError::into_inner);
    let path = &edit.path;
    let io_err = |error| WriteError::Io {
        path: path.clone(),
        error,
    };
    if links == Links::Refuse {
        refuse_link(path)?;
    }
    if read(path).map_err(io_err)? != edit.before {
        return Err(WriteError::Changed { path: path.clone() });
    }
    match &edit.before {
        Some(_) => write_atomic(path, &edit.after).map_err(io_err),
        None => match create(path, &edit.after) {
            Ok(()) => Ok(()),
            // 비교 뒤 다른 쪽이 먼저 만들었다 — 계획 때 없던 파일이다.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                Err(WriteError::Changed { path: path.clone() })
            }
            Err(e) => Err(io_err(e)),
        },
    }
}

/// JSON 값을 TOML 값으로. TOML 에 없는 `null` 과 표(object — 이 쓰기는 값만 받는다)는 오류다.
fn toml_value(value: &serde_json::Value) -> Result<toml_edit::Value, String> {
    use serde_json::Value as J;
    Ok(match value {
        J::String(s) => s.as_str().into(),
        J::Bool(b) => (*b).into(),
        J::Number(n) => match (n.as_i64(), n.as_f64()) {
            (Some(i), _) => i.into(),
            (None, Some(f)) => f.into(),
            (None, None) => return Err(format!("{n} does not fit a TOML number")),
        },
        J::Array(items) => toml_edit::Value::Array(
            items
                .iter()
                .map(toml_value)
                .collect::<Result<toml_edit::Array, String>>()?,
        ),
        J::Null | J::Object(_) => return Err(format!("{value} cannot be written as a TOML value")),
    })
}

/// `current`(없으면 새 파일)를 읽어 `schema` 를 본 문서.
fn parse_doc(current: Option<&str>, kind: &str) -> Result<DocumentMut, String> {
    let doc: DocumentMut = match current {
        Some(text) => text
            .parse()
            .map_err(|e: toml_edit::TomlError| format!("not valid TOML, not changing it: {e}"))?,
        None => "schema = 1\n".parse().expect("constant TOML"),
    };
    let supported = Schemas::builtin().get(kind).map_or(0, |m| m.current());
    match schema_of(&doc) {
        Ok(version) if version <= supported => Ok(doc),
        Ok(version) => Err(format!(
            "`schema = {version}` is newer than this app reads (up to {supported}), not changing it"
        )),
        Err(e) => Err(format!("{e}, not changing it")),
    }
}

/// [`plan_table`] 의 내용.
fn with_table(
    current: Option<&str>,
    kind: &str,
    tables: &[&str],
    entries: &[(&str, toml_edit::Value)],
) -> Result<String, String> {
    let mut doc = parse_doc(current, kind)?;
    let Some((name, parents)) = tables.split_last() else {
        return Err("no table to write".to_owned());
    };
    let shown = |upto: usize| tables[..=upto].join(".");
    let mut item: &mut Item = doc.as_item_mut();
    for (i, t) in parents.iter().enumerate() {
        let Some(table) = item.as_table_like_mut() else {
            return Err(format!("`{}` is not a table, not changing it", shown(i)));
        };
        item = table.entry(t).or_insert_with(|| {
            let mut new = Table::new();
            new.set_implicit(true);
            Item::Table(new)
        });
        if !item.is_table_like() {
            return Err(format!("`{}` is not a table, not changing it", shown(i)));
        }
    }
    let mut fresh = Table::new();
    for (key, value) in entries {
        fresh.insert(key, Item::Value(value.clone()));
    }
    match item {
        Item::Value(toml_edit::Value::InlineTable(parent)) => {
            parent.insert(
                *name,
                toml_edit::Value::InlineTable(fresh.into_inline_table()),
            );
        }
        Item::Table(parent) => match parent.get(name) {
            Some(Item::Value(old)) if old.is_inline_table() => {
                let mut next = toml_edit::Value::InlineTable(fresh.into_inline_table());
                *next.decor_mut() = old.decor().clone();
                // 그 자리에서 바꾼다 — `insert` 는 키를 새로 만들어 키 위의 주석 줄을 지운다(`with_key` 와 같은 까닭, 16-m5-plan
                // M5-15 리뷰).
                if let Some(slot) = parent.get_mut(name) {
                    *slot = Item::Value(next);
                }
            }
            Some(old) if !old.is_table() => {
                return Err(format!(
                    "`{}` is not a table, not changing it",
                    tables.join(".")
                ));
            }
            old => {
                if let Some(old) = old.and_then(Item::as_table) {
                    *fresh.decor_mut() = old.decor().clone();
                    fresh.set_position(old.position());
                }
                parent.insert(name, Item::Table(fresh));
            }
        },
        _ => {
            return Err(format!(
                "`{}` is not a table, not changing it",
                parents.join(".")
            ));
        }
    }
    Ok(doc.to_string())
}

/// `current`(없으면 새 파일)의 키 `keys` 를 `value` 로 바꾸거나(`None` 이면 지운) 내용.
fn with_key(
    current: Option<&str>,
    kind: &str,
    keys: &[&str],
    value: Option<&toml_edit::Value>,
) -> Result<String, String> {
    let mut doc = parse_doc(current, kind)?;
    let Some((name, tables)) = keys.split_last().filter(|(_, t)| !t.is_empty()) else {
        return Err(format!("`{}` is not a `table.key` setting", keys.join(".")));
    };
    let shown = |upto: usize| tables[..=upto].join(".");
    let Some(value) = value else {
        let mut table: &mut dyn toml_edit::TableLike = doc.as_table_mut();
        for (i, t) in tables.iter().enumerate() {
            match table.get_mut(t) {
                None => return Ok(doc.to_string()),
                Some(item) => {
                    let Some(next) = item.as_table_like_mut() else {
                        return Err(format!("`{}` is not a table, not changing it", shown(i)));
                    };
                    table = next;
                }
            }
        }
        table.remove(name);
        return Ok(doc.to_string());
    };
    let mut table: &mut dyn toml_edit::TableLike = doc.as_table_mut();
    for (i, t) in tables.iter().enumerate() {
        // 맨 바깥 표는 머리글을 둔다(`[db]`). 안쪽에 새로 만드는 표의 바깥 것은 머리글 없이 둔다(`[lsp.ruff]` 만 — 빈 `[lsp]` 없이).
        let last = i + 1 == tables.len();
        let item = table.entry(t).or_insert_with(|| {
            let mut new = Table::new();
            new.set_implicit(!last);
            Item::Table(new)
        });
        let Some(next) = item.as_table_like_mut() else {
            return Err(format!("`{}` is not a table, not changing it", shown(i)));
        };
        table = next;
    }
    let mut next = value.clone();
    match table.get_mut(name) {
        // 있던 값은 그 자리에서 바꾼다 — `insert` 는 키까지 새로 만들어 키 위의 주석 줄(키의 장식)을 지운다(16-m5-plan M5-15).
        Some(item @ Item::Value(_)) => {
            if let Some(old) = item.as_value() {
                *next.decor_mut() = old.decor().clone();
            }
            *item = Item::Value(next);
        }
        _ => {
            table.insert(name, Item::Value(next));
        }
    }
    Ok(doc.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn int(n: i64) -> Option<toml_edit::Value> {
        Some(toml_edit::Value::from(n))
    }

    #[test]
    fn writes_a_key_into_its_table_and_keeps_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(
            &file,
            "schema = 1\n[ui]\nlanguage = \"ko\"\n\n[db]\ngrid_max_rows = 10 # 내 값\n",
        )
        .unwrap();
        assert!(write_setting(dir.path(), "db.grid_max_rows", int(500)).unwrap());
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n[ui]\nlanguage = \"ko\"\n\n[db]\ngrid_max_rows = 500 # 내 값\n"
        );
        assert!(!write_setting(dir.path(), "db.grid_max_rows", int(500)).unwrap());
    }

    /// 바꾼 키 위의 주석 줄도 남는다 — 키를 새로 만들지 않고 값만 바꾼다(16-m5-plan M5-15 — 설정 창 「MCP」 쪽에서 찾음).
    #[test]
    fn a_comment_line_above_the_changed_key_stays() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(
            &file,
            "schema = 1\n[mcp]\n# 프리셋 주석\npreset = \"standard\" # 꼬리\n",
        )
        .unwrap();
        assert!(write_setting(dir.path(), "mcp.preset", Some("full".into())).unwrap());
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n[mcp]\n# 프리셋 주석\npreset = \"full\" # 꼬리\n"
        );
    }

    #[test]
    fn removes_a_key_and_does_not_create_a_file_to_remove_from() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        assert!(!write_setting(dir.path(), "db.grid_max_rows", None).unwrap());
        assert!(!file.exists());
        fs::write(
            &file,
            "schema = 1\n[db]\ngrid_max_rows = 10\nconnect_timeout = 5\n",
        )
        .unwrap();
        assert!(write_setting(dir.path(), "db.grid_max_rows", None).unwrap());
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n[db]\nconnect_timeout = 5\n"
        );
        assert!(!write_setting(dir.path(), "db.grid_max_rows", None).unwrap());
    }

    /// 같은 프로세스에서 두 키를 동시에 써도 둘 다 남는다(M3-20 리뷰 1번 — 잠금이 없으면 거의 매번 한쪽이 사라졌다, 300/300).
    #[test]
    fn concurrent_writes_in_one_process_keep_both_keys() {
        use std::sync::{Arc, Barrier};
        const ROUNDS: usize = 100;
        let mut lost = 0;
        for _ in 0..ROUNDS {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join(SETTINGS_FILE), "schema = 1\n").unwrap();
            let start = Arc::new(Barrier::new(2));
            let writers: Vec<_> = [
                ("db.grid_max_rows", toml_edit::Value::from(5)),
                ("ui.language", toml_edit::Value::from("ko")),
            ]
            .into_iter()
            .map(|(key, value)| {
                let (dir, start) = (dir.path().to_owned(), Arc::clone(&start));
                std::thread::spawn(move || {
                    start.wait();
                    write_setting(&dir, key, Some(value)).unwrap()
                })
            })
            .collect();
            for w in writers {
                assert!(
                    w.join().unwrap(),
                    "each write reports that it changed the file"
                );
            }
            let text = fs::read_to_string(dir.path().join(SETTINGS_FILE)).unwrap();
            if !(text.contains("grid_max_rows = 5") && text.contains("language = \"ko\"")) {
                lost += 1;
            }
        }
        assert_eq!(lost, 0, "{lost} of {ROUNDS} rounds lost a key");
    }

    #[test]
    fn refuses_a_key_without_a_table_and_a_table_that_is_not_one() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(&file, "schema = 1\ndb = 3\n").unwrap();
        for (key, value) in [
            ("grid_max_rows", int(1)),
            ("db.grid_max_rows", int(1)),
            ("db.grid_max_rows", None),
        ] {
            let e = write_setting(dir.path(), key, value).unwrap_err();
            assert!(matches!(e, WriteError::Invalid { .. }), "{e}");
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), "schema = 1\ndb = 3\n");
    }

    /// 키 조각은 그대로 한 조각이다 — 점 · 따옴표 · 제어 문자가 든 서버 id 도 `[lsp."<id>"]` 하나로 쓰고 다시 읽으면 같은 이름이다.
    /// 새 파일은 `schema = 1` 과 그 표 하나(빈 `[lsp]` 머리글 없이), 있던 키 · 주석은 그대로(15-m4-plan M4-17).
    #[test]
    fn write_key_quotes_each_piece_and_nests_tables() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".pitwall/project.local.toml");
        let f = Some(toml_edit::Value::from(false));
        assert!(
            write_key(
                &file,
                "project",
                &["lsp", "ruff", "enabled"],
                f.clone(),
                Links::Follow
            )
            .unwrap()
        );
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n\n[lsp.ruff]\nenabled = false\n"
        );
        assert!(
            !write_key(
                &file,
                "project",
                &["lsp", "ruff", "enabled"],
                f.clone(),
                Links::Follow
            )
            .unwrap()
        );
        for id in ["a.b", "q\"uote", "tab\there", "새.서버"] {
            assert!(
                write_key(
                    &file,
                    "project",
                    &["lsp", id, "install_prompt"],
                    f.clone(),
                    Links::Follow
                )
                .unwrap()
            );
            let doc: toml_edit::DocumentMut = fs::read_to_string(&file).unwrap().parse().unwrap();
            assert_eq!(
                doc["lsp"][id]["install_prompt"].as_bool(),
                Some(false),
                "{id}: {doc}"
            );
            // 조각이 점에서 갈라지지 않았다.
            assert!(doc["lsp"].get("a").is_none(), "{doc}");
        }
        assert!(
            write_key(
                &file,
                "project",
                &["lsp", "a.b", "install_prompt"],
                None,
                Links::Follow
            )
            .unwrap()
        );
        let doc: toml_edit::DocumentMut = fs::read_to_string(&file).unwrap().parse().unwrap();
        assert!(doc["lsp"]["a.b"].get("install_prompt").is_none());
        assert_eq!(doc["lsp"]["ruff"]["enabled"].as_bool(), Some(false));
        // 지울 것이 없으면 바꾸지 않는다.
        assert!(
            !write_key(
                &file,
                "project",
                &["lsp", "none", "enabled"],
                None,
                Links::Follow
            )
            .unwrap()
        );
    }

    #[test]
    fn write_key_keeps_comments_and_refuses_non_tables_and_newer_schemas() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("project.local.toml");
        fs::write(
            &file,
            "schema = 1\n# 내 메모\n[lsp.ruff]\nenabled = true # 켬\n",
        )
        .unwrap();
        assert!(
            write_key(
                &file,
                "project",
                &["lsp", "ruff", "enabled"],
                Some(false.into()),
                Links::Follow,
            )
            .unwrap()
        );
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n# 내 메모\n[lsp.ruff]\nenabled = false # 켬\n"
        );
        fs::write(&file, "schema = 1\nlsp = 3\n").unwrap();
        let e = write_key(
            &file,
            "project",
            &["lsp", "ruff", "enabled"],
            Some(false.into()),
            Links::Follow,
        )
        .unwrap_err();
        assert!(matches!(e, WriteError::Invalid { .. }), "{e}");
        fs::write(&file, "schema = 99\n").unwrap();
        let e = write_key(
            &file,
            "project",
            &["lsp", "ruff", "enabled"],
            Some(false.into()),
            Links::Follow,
        )
        .unwrap_err();
        assert!(matches!(e, WriteError::Invalid { .. }), "{e}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "schema = 99\n");
    }

    /// `Links::Refuse` 는 링크를 따르지 않는다 — 대상(커밋되는 파일일 수 있다)도 링크도 그대로 두고 거절한다. `Links::Follow`
    /// 는 전역 설정처럼 대상을 고친다(15-m4-plan M4-17 리뷰 M2).
    #[cfg(unix)]
    #[test]
    fn write_key_refuses_a_link_only_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("project.toml");
        fs::write(&target, "schema = 1\n").unwrap();
        let link = dir.path().join("project.local.toml");
        std::os::unix::fs::symlink("project.toml", &link).unwrap();
        let keys = ["lsp", "ruff", "enabled"];
        let e = write_key(&link, "project", &keys, Some(false.into()), Links::Refuse).unwrap_err();
        assert!(matches!(e, WriteError::Refused { .. }), "{e}");
        assert!(e.to_string().contains("project.local.toml"), "{e}");
        assert_eq!(fs::read_to_string(&target).unwrap(), "schema = 1\n");
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert!(write_key(&link, "project", &keys, Some(false.into()), Links::Follow).unwrap());
        assert!(
            fs::read_to_string(&target)
                .unwrap()
                .contains("enabled = false")
        );
    }

    fn zed_entries() -> Vec<(&'static str, serde_json::Value)> {
        vec![
            ("label", "Zed".into()),
            ("command", serde_json::json!(["zed", "{project_root}"])),
        ]
    }

    const TOOL: [&str; 3] = ["open_with", "tools", "zed"];

    /// 계획은 디스크에 쓰지 않는다. 있던 표는 통째로 바뀌고(옛 키가 남지 않는다) 주석 · 다른 표는 그대로다.
    #[test]
    fn plan_table_replaces_the_whole_table_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        let text = "schema = 1\n[ui]\nlanguage = \"ko\"\n\n# my zed\n[open_with.tools.zed]\ncommand = [\"/opt/zed\", \"{project_root}\"]\nplatforms = [\"macos\"]\n\n[db]\ngrid_max_rows = 10\n";
        fs::write(&file, text).unwrap();
        let edit = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            text,
            "계획이 파일을 고쳤다"
        );
        assert_eq!(edit.before.as_deref(), Some(text));
        assert_eq!(
            edit.after,
            "schema = 1\n[ui]\nlanguage = \"ko\"\n\n# my zed\n[open_with.tools.zed]\nlabel = \"Zed\"\ncommand = [\"zed\", \"{project_root}\"]\n\n[db]\ngrid_max_rows = 10\n"
        );
        apply_planned(&edit, Links::Follow).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), edit.after);
    }

    /// 인라인 표를 바꿔도 그 키 위의 주석 줄 · 꼬리 주석 · 다른 키는 남는다(16-m5-plan M5-15 리뷰 — 키를 새로 만들지 않는다).
    #[test]
    fn plan_table_keeps_the_comment_line_above_an_inline_table() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(
            &file,
            "schema = 1\n[open_with.tools]\n# 내 zed 주석\nzed = { command = [\"old\"] } # 꼬리\nvim = { command = [\"vim\"] }\n",
        )
        .unwrap();
        let edit = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        assert!(
            edit.after.contains("# 내 zed 주석\nzed = {"),
            "{}",
            edit.after
        );
        assert!(edit.after.contains("} # 꼬리\n"), "{}", edit.after);
        assert!(
            edit.after.contains("vim = { command = [\"vim\"] }"),
            "{}",
            edit.after
        );
        let doc: DocumentMut = edit.after.parse().unwrap();
        assert_eq!(
            doc["open_with"]["tools"]["zed"]["label"].as_str(),
            Some("Zed")
        );
    }

    /// 없는 파일 · 없는 표는 `schema = 1` 과 그 표 하나로(바깥 표 머리글 없이). 인라인 표였으면 인라인 표로.
    #[test]
    fn plan_table_creates_the_file_and_keeps_inline_tables_inline() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        let edit = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        assert!(!file.exists(), "계획이 파일을 만들었다");
        assert_eq!(edit.before, None);
        assert_eq!(
            edit.after,
            "schema = 1\n\n[open_with.tools.zed]\nlabel = \"Zed\"\ncommand = [\"zed\", \"{project_root}\"]\n"
        );
        apply_planned(&edit, Links::Follow).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), edit.after);

        fs::write(
            &file,
            "schema = 1\n[open_with.tools]\nzed = { command = [\"x\"] }\n",
        )
        .unwrap();
        let edit = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        let doc: DocumentMut = edit.after.parse().unwrap();
        assert!(
            doc["open_with"]["tools"]["zed"].is_inline_table(),
            "{}",
            edit.after
        );
        assert_eq!(
            doc["open_with"]["tools"]["zed"]["label"].as_str(),
            Some("Zed")
        );
        assert!(doc["open_with"]["tools"]["zed"].get("command").is_some());

        for bad in [
            "schema = 1\nopen_with = 3\n",
            "schema = 1\n[open_with]\ntools = []\n",
            "schema = 99\n",
            "not toml [",
        ] {
            fs::write(&file, bad).unwrap();
            let e = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap_err();
            assert!(matches!(e, WriteError::Invalid { .. }), "{bad}: {e}");
        }
    }

    /// 계획 뒤 파일이 바뀌었으면(내용 · 새로 생김 · 지워짐) 쓰지 않는다 — 새 내용으로 다시 만들지도 않는다(TOCTOU 규약).
    #[test]
    fn apply_planned_refuses_a_file_that_changed_after_the_plan() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(&file, "schema = 1\n").unwrap();
        let edit = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        fs::write(&file, "schema = 1\n[ui]\nlanguage = \"en\"\n").unwrap();
        let e = apply_planned(&edit, Links::Follow).unwrap_err();
        assert!(matches!(e, WriteError::Changed { .. }), "{e}");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 1\n[ui]\nlanguage = \"en\"\n"
        );

        fs::remove_file(&file).unwrap();
        let fresh = plan_table(&file, SETTINGS_KIND, &TOOL, &zed_entries()).unwrap();
        fs::write(&file, "schema = 1\n").unwrap();
        assert!(matches!(
            apply_planned(&fresh, Links::Follow).unwrap_err(),
            WriteError::Changed { .. }
        ));
        assert_eq!(fs::read_to_string(&file).unwrap(), "schema = 1\n");

        fs::remove_file(&file).unwrap();
        assert!(matches!(
            apply_planned(&edit, Links::Follow).unwrap_err(),
            WriteError::Changed { .. }
        ));
        assert!(!file.exists());
    }
}
