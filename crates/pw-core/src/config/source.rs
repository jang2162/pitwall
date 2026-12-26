//! 설정 파일을 찾아 읽고(마이그레이션 포함) 레이어를 병합한 스냅숏을 만든다.
//!
//! 한 설정 파일 id(`project`, `db/local-pg`, `settings` …)의 레이어 순서:
//! 내장 기본값 → `<id>.toml` → `<id>.local.toml` (`docs/design/03-architecture.md` 「5. 데이터 저장」 병합 순서).
//! 병합 규칙은 [`super::merge::merge`].

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use toml_edit::DocumentMut;

use super::gitdir::linked_worktree;
use super::merge::{merge, to_json};
use super::migrate::{
    FileMigrateError, MigrateError, SCHEMA_KEY, Schemas, migrate_file, migrate_in_memory, schema_of,
};
use super::paths::AppPaths;

/// 프로젝트 설정 폴더 이름.
pub const PROJECT_DIR: &str = ".pitwall";
/// 프로젝트 설정 폴더 안의 마이그레이션 원본 보관 폴더(설계 D23 `.pitwall/.backup/<파일>.v<N>`).
pub const PROJECT_BACKUP_DIR: &str = ".backup";
/// 프로젝트 설정 폴더에서 한 단계 아래까지 읽는 하위 폴더. 실행 구성 `run/` 은 읽지 않는다 — 실행 구성은 `pw_run::config` 가
/// 구성마다 따로 읽어 깨진 것을 「쓸 수 없음」 으로 남기고, 이 스냅숏은 파일 하나라도 깨지면 전체가 실패해(정책 · DB 연결 ·
/// 노출을 읽는 길이 함께 닫힌다) 실행 구성 하나의 오타가 그 프로젝트의 에이전트 호출을 모두 막게 된다(17-m6-plan M6-01 리뷰 1).
/// 그 폴더에는 정책이 없다.
const PROJECT_SUBDIRS: &[&str] = &["db"];

/// 내장 기본값 — 키를 정한 기능은 자기 기본값을 여기에 둔다. 아직 키가 없는 자리는 **예시 키**(`sample`)만 있다.
/// - `diagnostics.crash_reports`: 크래시 리포트 전송(opt-in, 설계 D22). 데스크톱이 읽는다(`apps/desktop/src-tauri/src/diag.rs`).
/// - `ui.language`: UI 언어. `"system"` 이면 OS 언어를 따른다(`crates/pw-i18n`, `docs/design/07-extensibility.md` 「UI 언어 (i18n)」).
/// - `mcp.preset`: MCP 툴 노출 프리셋(`docs/design/05-mcp.md` 「툴 노출 설정」 절). `crates/pw-mcp` 가 읽는다. 프로젝트 설정의 `[mcp]` 가 덮는다.
/// - `update.channel`: 자동 업데이트 채널 `"stable"` | `"preview"`(설계 D21, `docs/design/02-tech-stack.md` 「배포 · 업데이트」). 데스크톱이 읽는다(`apps/desktop/src-tauri/src/update.rs`).
/// - `update.check_on_startup`: 시작할 때 업데이트를 확인할지. 같은 자리에서 읽는다.
const BUILTIN_PROJECT: &str = "schema = 1\n\n[sample]\ngreeting = \"hello\"\n";
const BUILTIN_SETTINGS: &str = "schema = 1\n\n[sample]\ngreeting = \"hello\"\n\n[diagnostics]\ncrash_reports = false\n\n[ui]\nlanguage = \"system\"\n\n[mcp]\npreset = \"standard\"\n\n[update]\nchannel = \"stable\"\ncheck_on_startup = true\n";

/// 스냅숏: 파일 id 마다 병합된 값과, 이번 읽기에서 생긴 알림.
#[derive(
    Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSnapshot {
    /// id 순으로 정렬돼 있다.
    pub files: Vec<ConfigFile>,
    pub notices: Vec<ConfigNotice>,
}

impl ConfigSnapshot {
    pub fn file(&self, id: &str) -> Option<&ConfigFile> {
        self.files.iter().find(|f| f.id == id)
    }

    /// `id` 파일에서 점으로 이은 키(`sample.greeting`)의 값.
    pub fn get(&self, id: &str, dotted: &str) -> Option<&Value> {
        dotted
            .split('.')
            .try_fold(&self.file(id)?.value, |v, key| v.get(key))
    }
}

/// [`ConfigSource::load_layered`] 의 결과: 스냅숏과, 파일 id 마다 레이어 하나하나의 값.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LayeredSnapshot {
    pub snapshot: ConfigSnapshot,
    /// 파일 id → 레이어 값(아래부터 — 내장 기본값 · 공유 · 개인). 병합하면 `snapshot` 의 그 파일 값이다.
    pub layers: BTreeMap<String, Vec<LayerValue>>,
}

/// 레이어 하나의 값(`schema` 키는 뺀 것).
#[derive(Debug, Clone, PartialEq)]
pub struct LayerValue {
    pub origin: LayerOrigin,
    pub value: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFile {
    /// 설정 폴더 기준 경로에서 `.toml`/`.local.toml` 을 뗀 것. 구분자는 항상 `/`.
    pub id: String,
    /// 레이어를 병합한 값(JSON 객체). `schema` 키는 뺀다.
    #[specta(type = pw_rpc::JsonValue)]
    pub value: Value,
    /// 아래(먼저 적용)부터 위 순서.
    pub layers: Vec<ConfigLayer>,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct ConfigLayer {
    pub origin: LayerOrigin,
    /// 파일 경로. 내장 기본값이면 `null`.
    pub path: Option<String>,
    pub schema: u32,
    /// 앱보다 새 스키마라 읽기만 하고 쓰지 않는 파일.
    pub read_only: bool,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum LayerOrigin {
    Builtin,
    /// `<id>.toml` — 커밋되는 공유 설정(전역이면 그냥 설정 파일).
    Shared,
    /// `<id>.local.toml` — 개인 덮어쓰기. 워크트리면 메인 체크아웃의 것일 수 있다. 저장소 안의 것이 git 추적 파일이거나 그
    /// 판정을 못 하면 이 레이어가 아니라 [`Self::Shared`] 다([`ConfigNotice::TrackedLocal`] · [`ConfigNotice::UnverifiedLocal`]).
    Local,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ConfigNotice {
    /// 구버전 파일을 올려 썼다. 커밋되는 파일이면 「변경 사항 커밋 필요」 안내 대상이다(설계 D23).
    Migrated {
        path: String,
        from: u32,
        to: u32,
        backup: String,
    },
    /// 앱보다 새 버전이라 읽기 전용으로 열었다(업데이트 안내 대상).
    FutureSchema {
        path: String,
        found: u32,
        supported: u32,
    },
    /// 가리키는 파일이 없는 심링크라 건너뛰었다(dotfiles 가 아직 동기화되지 않은 경우 등).
    BrokenLink { path: String },
    /// 저장소 안의 개인 파일(`*.local.toml`)이 git 이 추적하는(커밋되는) 파일이라 사람의 설정으로 받지 않고 공유 레이어로 읽었다
    /// — 넓히는 값(`[mcp.policy]` · 자동 승인 · 노출 · 미신뢰 프로젝트의 실행 파일)은 먹지 않는다([`super::tracked`]).
    /// 인덱스에는 없어도 그 내용이 객체 DB 에 있으면(checkout 이 중간에 실패해 받아 온 파일이 남은 것) 같다. 워크트리면 메인
    /// 체크아웃의 개인 파일을 대신 읽는다. 사람의 설정으로 쓰려면 추적을 풀고(`git rm --cached`) 내용을 고친다.
    TrackedLocal { path: String },
    /// 저장소 안의 개인 파일이 git 추적 파일인지 판정하지 못해(관리 폴더 · 인덱스를 읽지 못함) 공유 레이어로 읽었다(fail-closed).
    /// `reason` 은 사람이 읽을 까닭이다(파일 내용은 없다).
    UnverifiedLocal { path: String, reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    Io {
        path: PathBuf,
        message: String,
    },
    Parse {
        path: PathBuf,
        message: String,
    },
    Migrate {
        path: PathBuf,
        error: MigrateError,
    },
    /// 개인 전용 slug 가 경로 한 칸이 아니다.
    InvalidSlug(String),
}

impl ConfigError {
    /// 문제가 난 파일. 파일과 무관한 오류면 `None`.
    pub fn path(&self) -> Option<&Path> {
        match self {
            ConfigError::Io { path, .. }
            | ConfigError::Parse { path, .. }
            | ConfigError::Migrate { path, .. } => Some(path),
            ConfigError::InvalidSlug(_) => None,
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::Io { path, message } | ConfigError::Parse { path, message } => {
                write!(f, "{}: {message}", path.display())
            }
            ConfigError::Migrate { path, error } => write!(f, "{}: {error}", path.display()),
            ConfigError::InvalidSlug(slug) => write!(f, "invalid project slug `{slug}`"),
        }
    }
}

impl std::error::Error for ConfigError {}

impl From<FileMigrateError> for ConfigError {
    fn from(e: FileMigrateError) -> Self {
        match e {
            FileMigrateError::Io { path, error } => ConfigError::Io {
                path,
                message: error.to_string(),
            },
            FileMigrateError::Parse { path, message } => ConfigError::Parse { path, message },
            FileMigrateError::Migrate { path, error } => ConfigError::Migrate { path, error },
        }
    }
}

/// 설정 파일을 읽는 폴더와, 그 폴더 파일의 마이그레이션 원본을 보관할 폴더.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ScanDir {
    dir: PathBuf,
    backup: PathBuf,
}

/// 어디서 무엇을 읽는가. [`ConfigSource::load`] 가 매번 디스크를 새로 읽는다.
#[derive(Clone)]
pub struct ConfigSource {
    primary: ScanDir,
    /// `<id>.local.toml` 이 `primary` 에 없을 때 대신 읽는 폴더(워크트리 → 메인 체크아웃).
    local_fallback: Option<ScanDir>,
    subdirs: &'static [&'static str],
    defaults: BTreeMap<String, String>,
    schemas: Arc<Schemas>,
    /// 구버전 파일을 올려 디스크에 쓰는가. 끄면 올린 결과는 메모리에만 있다([`Self::without_writes`]).
    writes: bool,
    /// 공유 레이어(`<id>.toml`)를 읽는가([`Self::without_shared`]).
    shared: bool,
    /// 저장소 안의 `.pitwall/` 인가([`Self::project`]). 개인 파일을 쓸 때 링크 · 위치 · `.gitignore` 를 본다
    /// ([`Self::prepare_local_write`]).
    repository: bool,
    /// 이 id 의 파일만 읽는다([`Self::load_one`]).
    only: Option<String>,
}

impl ConfigSource {
    /// 저장소에 두는 프로젝트 설정: `<root>/.pitwall/`.
    ///
    /// `root` 가 연결 워크트리(`git worktree add`) 안이면 메인 체크아웃의 같은 위치 `.pitwall/` 을 `.local.toml` 폴백으로 쓴다.
    /// 폴백은 **파일 단위**다 — 워크트리에 `<id>.local.toml` 이 있으면 그것만 쓰고 메인 쪽 같은 id 는 읽지 않는다.
    pub fn project(root: &Path) -> Self {
        let dir = root.join(PROJECT_DIR);
        // 워크트리 판정은 실제 경로로 한다. 워크트리 하위 폴더를 가리키는 심링크로 열면 조상에서 `.git` 을 못 찾는다.
        let real_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let local_fallback = linked_worktree(&real_root)
            .and_then(|link| link.map_to_main(&real_root))
            .map(|main_root| {
                // Windows 의 `canonicalize` 는 verbatim(`\\?\C:\…`)이다 — 이 폴더 아래 경로가 레이어 경로로 사람 · 에이전트에게
                // 보이므로 걷는다(`registry::path::simplify` — 뜻이 바뀌는 경로는 그대로 둔다).
                let dir = crate::registry::path::simplify(main_root).join(PROJECT_DIR);
                ScanDir {
                    backup: dir.join(PROJECT_BACKUP_DIR),
                    dir,
                }
            });
        Self {
            primary: ScanDir {
                backup: dir.join(PROJECT_BACKUP_DIR),
                dir,
            },
            local_fallback,
            subdirs: PROJECT_SUBDIRS,
            defaults: BTreeMap::from([("project".to_owned(), BUILTIN_PROJECT.to_owned())]),
            schemas: Arc::new(Schemas::builtin()),
            writes: true,
            shared: true,
            repository: true,
            only: None,
        }
    }

    /// 「개인 전용」 프로젝트 설정: `.pitwall/` 과 같은 구조를 `$CONFIG/projects/<slug>/` 에 둔다(설계 03-architecture 「데이터 저장」).
    /// slug 는 프로젝트 레지스트리(M0-09)가 정한다. 경로 한 칸(`[A-Za-z0-9._-]`, `.` 로 시작하지 않음)만 받는다.
    ///
    /// 원본 보관은 `$STATE/backup/projects/<slug>/` — `$CONFIG` 에는 사람이 편집하는 TOML 만 두므로(03-architecture 「파일 위치 — XDG 규칙」) 그 안에 두지 않는다.
    pub fn personal(paths: &AppPaths, slug: &str) -> Result<Self, ConfigError> {
        let valid = !slug.is_empty()
            && !slug.starts_with('.')
            && slug
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
        if !valid {
            return Err(ConfigError::InvalidSlug(slug.to_owned()));
        }
        Ok(Self {
            primary: ScanDir {
                dir: paths.personal_project_dir(slug),
                backup: paths.backup_dir().join("projects").join(slug),
            },
            local_fallback: None,
            subdirs: PROJECT_SUBDIRS,
            defaults: BTreeMap::from([("project".to_owned(), BUILTIN_PROJECT.to_owned())]),
            schemas: Arc::new(Schemas::builtin()),
            writes: true,
            shared: true,
            repository: false,
            only: None,
        })
    }

    /// 전역 설정: `$CONFIG/*.toml`(하위 폴더 `projects/` · `themes/` 는 읽지 않는다). 원본 보관은 `$STATE/backup/`.
    pub fn global(paths: &AppPaths) -> Self {
        Self {
            primary: ScanDir {
                dir: paths.config.clone(),
                backup: paths.backup_dir(),
            },
            local_fallback: None,
            subdirs: &[],
            defaults: BTreeMap::from([("settings".to_owned(), BUILTIN_SETTINGS.to_owned())]),
            schemas: Arc::new(Schemas::builtin()),
            writes: true,
            shared: true,
            repository: false,
            only: None,
        }
    }

    /// 내장 기본값을 바꾼다(id → TOML 원문).
    #[must_use]
    pub fn with_defaults<I, K, V>(mut self, defaults: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.defaults = defaults
            .into_iter()
            .map(|(k, v)| (k.into(), v.into()))
            .collect();
        self
    }

    #[must_use]
    pub fn with_schemas(mut self, schemas: Schemas) -> Self {
        self.schemas = Arc::new(schemas);
        self
    }

    /// 디스크에 쓰지 않고 읽는다: 구버전 파일은 메모리에서만 올리고(보관본도 만들지 않는다) `Migrated` 알림도 내지 않는다.
    /// 설정을 소유하지 않는 프로세스 · 세션(MCP 세션의 노출 판정)이 저장소의 커밋된 파일을 고치지 않게 한다.
    #[must_use]
    pub fn without_writes(mut self) -> Self {
        self.writes = false;
        self
    }

    /// 공유 레이어(`<id>.toml`, 프로젝트면 커밋되는 파일)를 빼고 내장 기본값 · `<id>.local.toml` 만 읽는다.
    /// 「커밋된 설정은 좁히기만 한다」 같은 규칙이 공유 레이어가 없을 때의 값과 비교하는 데 쓴다.
    #[must_use]
    pub fn without_shared(mut self) -> Self {
        self.shared = false;
        self
    }

    pub fn dir(&self) -> &Path {
        &self.primary.dir
    }

    pub fn local_fallback_dir(&self) -> Option<&Path> {
        self.local_fallback.as_ref().map(|s| s.dir.as_path())
    }

    /// 개인 덮어쓰기 `<id>.local.toml` 을 고칠 때 쓸 파일 — [`Self::load`] 가 그 id 의 local 레이어로 읽는 파일이다. 폴백은 파일
    /// 단위다: 이 폴더에 그 파일이 있으면 그것, 없고 폴백 폴더(메인 체크아웃)에 있으면 그것. 둘 다 없으면 새로 만들 자리 — 폴백이
    /// 있으면(연결 워크트리) 메인 체크아웃 쪽이다(그 프로젝트의 모든 워크트리가 읽는 개인 파일). `id` 는 `project` · `db/pg` 꼴.
    ///
    /// 이 폴더의 그 파일이 git 추적 파일이면(또는 판정을 못 하면) 개인 레이어가 아니므로 폴백 폴더의 자리다. 폴백이 없으면 그
    /// 파일을 돌려주고 [`Self::prepare_local_write`] 가 거절한다.
    pub fn local_file(&self, id: &str) -> PathBuf {
        let name = format!("{id}.local.toml");
        let exists = |dir: &Path| fs::symlink_metadata(dir.join(&name)).is_ok();
        if exists(&self.primary.dir) {
            let own = self.primary.dir.join(&name);
            if self.local_fallback.is_none() || self.tracking(&self.primary, &own).is_personal() {
                return own;
            }
        }
        match &self.local_fallback {
            Some(fallback) => fallback.dir.join(&name),
            None => self.primary.dir.join(&name),
        }
    }

    /// 개인 파일 `file`(`<id>.local.toml` — [`Self::local_file`] 이 돌려준 것, 또는 이 설정의 폴더 · 폴백 폴더 안의 개인 파일)을
    /// 쓰기 전에 부른다. 쓸 때 넘길 링크 규칙을 돌려준다(`write::write_key`).
    ///
    /// 저장소 안(`.pitwall/`)이면 [`write::prepare_repository_local`](super::write::prepare_repository_local) — 링크 · 프로젝트
    /// 밖으로 풀리는 폴더는 거절하고, 새로 만드는 파일이면 `.pitwall/.gitignore` 에 `*.local.toml` 을 둔다 — 를 하고
    /// [`Links::Refuse`](super::write::Links::Refuse). 개인 전용 폴더(`$CONFIG/projects/<slug>/`)는 커밋되지 않는 사람의 설정이라
    /// 전역 설정과 같이 [`Links::Follow`](super::write::Links::Follow)다(15-m4-plan M4-17 리뷰 M1 · M2).
    pub fn prepare_local_write(
        &self,
        file: &Path,
    ) -> Result<super::write::Links, super::write::WriteError> {
        self.local_write(file, true)
    }

    /// [`Self::prepare_local_write`] 의 판정만 — 쓰지 않는다(`.gitignore` 줄도 더하지 않는다). 승인을 청하는 툴(`settings_set`)이
    /// 계획 단계에서 부른다.
    pub fn check_local_write(
        &self,
        file: &Path,
    ) -> Result<super::write::Links, super::write::WriteError> {
        self.local_write(file, false)
    }

    fn local_write(
        &self,
        file: &Path,
        prepare: bool,
    ) -> Result<super::write::Links, super::write::WriteError> {
        if !self.repository {
            return Ok(super::write::Links::Follow);
        }
        let checkout = std::iter::once(&self.primary)
            .chain(&self.local_fallback)
            .find(|s| file.starts_with(&s.dir))
            .and_then(|s| s.dir.parent())
            .ok_or_else(|| super::write::WriteError::Refused {
                path: file.to_path_buf(),
                message: "is not a personal file of this project, not writing it".to_owned(),
            })?;
        if prepare {
            super::write::prepare_repository_local(checkout, file)?;
        } else {
            super::write::check_repository_local(checkout, file)?;
        }
        // 추적 파일에 쓴 사람의 값은 개인 레이어가 아니라 먹지 않고, 다음 커밋에 실린다. 받아 온 내용의 파일에 키 하나를 쓰면 내용이
        // 바뀌어 사람의 파일이 되므로, 그 안에 남은 남의 값(넓히는 값)까지 사람의 설정이 된다 — 사람이 손으로 보고 고치게 한다.
        match super::tracked::tracking(checkout, file) {
            super::tracked::Tracking::Untracked => Ok(super::write::Links::Refuse),
            super::tracked::Tracking::Fetched => Err(super::write::WriteError::Refused {
                path: file.to_path_buf(),
                message: "holds content git fetched (an interrupted clone, pull or checkout?), so it is not a \
                          personal setting; check it and edit it by hand first"
                    .to_owned(),
            }),
            super::tracked::Tracking::Tracked => Err(super::write::WriteError::Refused {
                path: file.to_path_buf(),
                message:
                    "is tracked by git, so it is a committed file and not a personal setting; \
                          run `git rm --cached` on it first"
                        .to_owned(),
            }),
            super::tracked::Tracking::Unknown(reason) => Err(super::write::WriteError::Refused {
                path: file.to_path_buf(),
                message: format!(
                    "cannot tell whether git tracks it ({reason}), so it is not written as a personal setting"
                ),
            }),
        }
    }

    /// 이 설정의 폴더(또는 폴백 폴더) `scan` 안의 개인 파일 `file` 의 추적 판정. 저장소 밖 설정(개인 전용 · 전역)은 늘 사람의 것이다.
    fn tracking(&self, scan: &ScanDir, file: &Path) -> super::tracked::Tracking {
        match scan.dir.parent() {
            Some(checkout) if self.repository => super::tracked::tracking(checkout, file),
            _ => super::tracked::Tracking::Untracked,
        }
    }

    /// 개인 파일 `found` 를 사람의 레이어로 받는가. 받지 않으면 그 까닭을 알림으로 남긴다.
    fn takes_as_personal(
        &self,
        scan: &ScanDir,
        found: &Found,
        notices: &mut Vec<ConfigNotice>,
    ) -> bool {
        let path = scan.dir.join(&found.rel);
        match self.tracking(scan, &path) {
            super::tracked::Tracking::Untracked => true,
            super::tracked::Tracking::Tracked | super::tracked::Tracking::Fetched => {
                notices.push(ConfigNotice::TrackedLocal {
                    path: path.display().to_string(),
                });
                false
            }
            super::tracked::Tracking::Unknown(reason) => {
                notices.push(ConfigNotice::UnverifiedLocal {
                    path: path.display().to_string(),
                    reason,
                });
                false
            }
        }
    }

    /// 감시할 폴더와 재귀 여부. 없는 폴더는 생기는 것을 보도록 가장 가까운 있는 조상을 비재귀로 본다.
    pub(crate) fn watch_targets(&self) -> Vec<(PathBuf, bool)> {
        let recursive = !self.subdirs.is_empty();
        std::iter::once(&self.primary)
            .chain(self.local_fallback.as_ref())
            .filter_map(|scan| {
                if scan.dir.is_dir() {
                    Some((scan.dir.clone(), recursive))
                } else {
                    scan.dir
                        .ancestors()
                        .skip(1)
                        .find(|a| a.is_dir())
                        .map(|a| (a.to_path_buf(), false))
                }
            })
            .collect()
    }

    /// 디스크에서 다시 읽는다. 구버전 파일은 이 자리에서 마이그레이션해 쓴다(원본 보관 후).
    /// 파일 하나라도 읽기 · 파싱 · 마이그레이션에 실패하면 스냅숏 전체가 오류다 — 일부만 반영된 설정을 만들지 않는다.
    pub fn load(&self) -> Result<ConfigSnapshot, ConfigError> {
        self.load_with(None)
    }

    /// 하위 폴더 `subdirs` 만 읽는다 — 이 스냅숏에 들지 않는 실행 구성(`run`)을 [`super::places`] 가 본다.
    pub(super) fn in_folders(mut self, subdirs: &'static [&'static str]) -> Self {
        self.subdirs = subdirs;
        self
    }

    /// 하위 폴더 `folder` 의 파일 `id` 하나만 읽는다. 없으면 `None`. [`Self::load`] 의 스냅숏에 들지 않는 폴더를 파일마다 따로 읽을 때 쓴다 —
    /// 다른 파일이 깨져도 막히지 않는다. 덮기 · 추적 판정은 `load` 와 같다.
    pub fn load_one(
        mut self,
        folder: &'static [&'static str; 1],
        id: &str,
    ) -> Result<Option<ConfigFile>, ConfigError> {
        self.subdirs = folder;
        let id = format!("{}/{id}", folder[0]);
        self.only = Some(id.clone());
        Ok(self.load()?.files.into_iter().find(|f| f.id == id))
    }

    /// 하위 폴더 `folder` 에 있는 파일 id(폴더 이름 없이, 이름순). 읽지 못하면 빈 목록이다.
    pub fn ids_in(&self, folder: &str) -> std::collections::BTreeSet<String> {
        let prefix = format!("{folder}/");
        let mut broken = Vec::new();
        std::iter::once((&self.primary, false))
            .chain(self.local_fallback.as_ref().map(|f| (f, true)))
            .filter_map(|(scan, local)| {
                list(&scan.dir, &[folder], &mut broken)
                    .ok()
                    .map(|found| (found, local))
            })
            .flat_map(|(found, only_local)| {
                found.into_iter().filter(move |f| f.local || !only_local)
            })
            .filter_map(|f| f.id.strip_prefix(&prefix).map(str::to_owned))
            .collect()
    }

    /// [`Self::load`] 과 같게 읽고, 파일 id 마다 레이어 하나하나의 값(아래부터, `schema` 키는 뺀 것)도 돌려준다. 값마다 어느
    /// 레이어에서 왔는지 보이는 읽기(설정 조회 툴 `settings_get`)가 쓴다.
    pub fn load_layered(&self) -> Result<LayeredSnapshot, ConfigError> {
        let mut layers = BTreeMap::new();
        let snapshot = self.load_with(Some(&mut layers))?;
        Ok(LayeredSnapshot { snapshot, layers })
    }

    fn load_with(
        &self,
        mut keep: Option<&mut BTreeMap<String, Vec<LayerValue>>>,
    ) -> Result<ConfigSnapshot, ConfigError> {
        let mut entries: BTreeMap<String, Entry<'_>> = BTreeMap::new();
        let mut broken = Vec::new();
        let mut judged = Vec::new();
        let wanted = |id: &str| self.only.as_deref().is_none_or(|only| only == id);
        for found in list(&self.primary.dir, self.subdirs, &mut broken)? {
            if !wanted(&found.id) {
                continue;
            }
            let entry = entries.entry(found.id.clone()).or_default();
            if !found.local {
                entry.shared = Some((found, &self.primary));
            } else if self.takes_as_personal(&self.primary, &found, &mut judged) {
                entry.local = Some((found, &self.primary));
            } else {
                // 커밋되는 개인 파일 — 공유 레이어로(좁히기만). 폴백 폴더의 사람 파일이 개인 레이어가 된다.
                entry.committed_local = Some((found, &self.primary));
            }
        }
        if let Some(fallback) = &self.local_fallback {
            for found in list(&fallback.dir, self.subdirs, &mut broken)? {
                if found.local && wanted(&found.id) {
                    let entry = entries.entry(found.id.clone()).or_default();
                    // 메인 체크아웃의 추적 파일은 그 체크아웃의 커밋된 파일이다 — 워크트리에는 자기 사본이 있다. 읽지 않는다.
                    if entry.local.is_none()
                        && self.takes_as_personal(fallback, &found, &mut judged)
                    {
                        entry.local = Some((found, fallback));
                    }
                }
            }
        }
        for id in self.defaults.keys() {
            entries.entry(id.clone()).or_default();
        }

        let mut snapshot = ConfigSnapshot::default();
        snapshot
            .notices
            .extend(broken.into_iter().map(|p| ConfigNotice::BrokenLink {
                path: p.display().to_string(),
            }));
        snapshot.notices.extend(judged);
        for (id, entry) in entries {
            let mut value = Map::new();
            let mut layers = Vec::new();
            let mut values = Vec::new();
            if let Some(builtin) = self.builtin_value(&id) {
                values.push(LayerValue {
                    origin: LayerOrigin::Builtin,
                    value: builtin,
                });
            }
            self.apply_builtin(&id, &mut value, &mut layers);
            let kind = id.split('/').next().unwrap_or(&id);
            let migrator = self.schemas.get(kind);
            for (origin, found) in [
                (LayerOrigin::Shared, entry.shared),
                (LayerOrigin::Shared, entry.committed_local),
                (LayerOrigin::Local, entry.local),
            ] {
                let Some((found, scan)) = found else { continue };
                if origin == LayerOrigin::Shared && !self.shared {
                    continue;
                }
                let path = scan.dir.join(&found.rel);
                let display = path.display().to_string();
                let migrated = if self.writes {
                    migrate_file(&path, &found.rel, migrator, &scan.backup)
                } else {
                    migrate_in_memory(&path, migrator)
                };
                let (doc, read_only) = match migrated {
                    Ok(m) => {
                        if let Some(backup) = &m.backup {
                            snapshot.notices.push(ConfigNotice::Migrated {
                                path: display.clone(),
                                from: m.migrated.from,
                                to: m.migrated.to,
                                backup: backup.display().to_string(),
                            });
                        }
                        (m.doc, false)
                    }
                    Err(FileMigrateError::Migrate {
                        error: MigrateError::FutureVersion { found, supported },
                        ..
                    }) => {
                        snapshot.notices.push(ConfigNotice::FutureSchema {
                            path: display.clone(),
                            found,
                            supported,
                        });
                        (read_doc(&path)?, true)
                    }
                    Err(e) => return Err(e.into()),
                };
                layers.push(ConfigLayer {
                    origin,
                    path: Some(display),
                    schema: schema_of(&doc).unwrap_or(0),
                    read_only,
                });
                let layer = without_schema(&doc);
                if keep.is_some() {
                    values.push(LayerValue {
                        origin,
                        value: layer.clone(),
                    });
                }
                merge(&mut value, layer);
            }
            if let Some(keep) = keep.as_deref_mut() {
                keep.insert(id.clone(), values);
            }
            snapshot.files.push(ConfigFile {
                id,
                value: Value::Object(value),
                layers,
            });
        }
        Ok(snapshot)
    }
}

impl ConfigSource {
    /// 파일을 읽지 않고 내장 기본값만으로 만든 스냅숏. 처음 읽기가 실패했을 때 쓴다.
    pub fn builtin_snapshot(&self) -> ConfigSnapshot {
        let files = self
            .defaults
            .keys()
            .map(|id| {
                let mut value = Map::new();
                let mut layers = Vec::new();
                self.apply_builtin(id, &mut value, &mut layers);
                ConfigFile {
                    id: id.clone(),
                    value: Value::Object(value),
                    layers,
                }
            })
            .collect();
        ConfigSnapshot {
            files,
            notices: Vec::new(),
        }
    }

    /// `id` 의 내장 기본값(`schema` 키는 뺀 것). 없으면 `None`.
    fn builtin_value(&self, id: &str) -> Option<Map<String, Value>> {
        let text = self.defaults.get(id)?;
        let doc: DocumentMut = text.parse().expect("builtin defaults are valid TOML");
        Some(without_schema(&doc))
    }

    fn apply_builtin(
        &self,
        id: &str,
        value: &mut Map<String, Value>,
        layers: &mut Vec<ConfigLayer>,
    ) {
        let Some(text) = self.defaults.get(id) else {
            return;
        };
        // 내장 원문이 깨진 것은 빌드 결함이다. 테스트(`builtin_defaults_parse`)가 잡는다.
        let doc: DocumentMut = text.parse().expect("builtin defaults are valid TOML");
        layers.push(ConfigLayer {
            origin: LayerOrigin::Builtin,
            path: None,
            schema: schema_of(&doc).unwrap_or(0),
            read_only: false,
        });
        merge(value, without_schema(&doc));
    }
}

#[derive(Default)]
struct Entry<'a> {
    shared: Option<(Found, &'a ScanDir)>,
    /// 이 폴더의 `<id>.local.toml` 이 git 추적 파일(또는 판정 못 함)이라 공유 레이어로 읽는 것.
    committed_local: Option<(Found, &'a ScanDir)>,
    local: Option<(Found, &'a ScanDir)>,
}

struct Found {
    id: String,
    /// 설정 폴더 기준 경로.
    rel: PathBuf,
    local: bool,
}

/// `dir/*.toml` 과 `dir/<sub>/*.toml`. 숨김 파일(`.` 으로 시작)은 건너뛴다. 폴더가 없으면 빈 목록.
/// 심링크는 따라가서 판정한다 — dotfiles 도구(stow · yadm · chezmoi 링크 모드)가 `$CONFIG/*.toml` 을 링크로 둔다(03-architecture 「파일 위치 — XDG 규칙」).
/// 대상이 없는 심링크는 `broken` 에 모은다(조용히 빠지면 사용자에게는 「설정이 안 먹는다」 로만 보인다).
fn list(
    dir: &Path,
    subdirs: &[&str],
    broken: &mut Vec<PathBuf>,
) -> Result<Vec<Found>, ConfigError> {
    let mut out = Vec::new();
    let mut scan = |rel_dir: Option<&str>, out: &mut Vec<Found>| -> Result<(), ConfigError> {
        let here = rel_dir.map_or_else(|| dir.to_path_buf(), |r| dir.join(r));
        let read = match fs::read_dir(&here) {
            Ok(read) => read,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => {
                return Err(ConfigError::Io {
                    path: here,
                    message: e.to_string(),
                });
            }
        };
        for item in read {
            let item = item.map_err(|e| ConfigError::Io {
                path: here.clone(),
                message: e.to_string(),
            })?;
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some(stem) = name.strip_suffix(".toml") else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            match super::robust::retrying(|| fs::metadata(item.path()))
                .map_err(super::robust::labeled("read the metadata of", &item.path()))
            {
                Ok(meta) if meta.is_file() => {}
                Ok(_) => continue,
                Err(e)
                    if e.kind() == std::io::ErrorKind::NotFound
                        && item.file_type().is_ok_and(|t| t.is_symlink()) =>
                {
                    broken.push(item.path());
                    continue;
                }
                Err(e) => {
                    return Err(ConfigError::Io {
                        path: item.path(),
                        message: e.to_string(),
                    });
                }
            }
            let (stem, local) = match stem.strip_suffix(".local") {
                Some(s) => (s, true),
                None => (stem, false),
            };
            let (id, rel) = match rel_dir {
                Some(r) => (format!("{r}/{stem}"), Path::new(r).join(name)),
                None => (stem.to_owned(), PathBuf::from(name)),
            };
            out.push(Found { id, rel, local });
        }
        Ok(())
    };
    scan(None, &mut out)?;
    for sub in subdirs {
        scan(Some(sub), &mut out)?;
    }
    Ok(out)
}

fn read_doc(path: &Path) -> Result<DocumentMut, ConfigError> {
    let text = super::robust::read_config(path)
        .map_err(super::robust::labeled("read", path))
        .map_err(|e| ConfigError::Io {
            path: path.to_path_buf(),
            message: e.to_string(),
        })?;
    text.parse()
        .map_err(|e: toml_edit::TomlError| ConfigError::Parse {
            path: path.to_path_buf(),
            message: e.to_string(),
        })
}

fn without_schema(doc: &DocumentMut) -> Map<String, Value> {
    let mut map = to_json(doc.as_table());
    map.remove(SCHEMA_KEY);
    map
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn builtin_defaults_parse() {
        for text in [BUILTIN_PROJECT, BUILTIN_SETTINGS] {
            text.parse::<DocumentMut>().unwrap();
        }
    }

    #[test]
    fn layers_merge_builtin_then_shared_then_local() {
        let tmp = tempfile::tempdir().unwrap();
        let pw = tmp.path().join(PROJECT_DIR);
        write(
            &pw.join("project.toml"),
            "schema = 1\nname = \"shared\"\n[sample]\ngreeting = \"from shared\"\nport = 1\n",
        );
        write(
            &pw.join("project.local.toml"),
            "schema = 1\n[sample]\nport = 2\n",
        );
        write(&pw.join("db/dev.toml"), "schema = 1\ncommand = \"a\"\n");
        write(
            &pw.join("db/mine.local.toml"),
            "schema = 1\ncommand = \"b\"\n",
        );
        write(&pw.join("notes.txt"), "ignored");
        // 실행 구성(`run/`)은 이 스냅숏에 들지 않는다 — 깨져 있어도 다른 설정을 깨지 않는다.
        write(&pw.join("run/broken.toml"), "name = \"x\n");

        let snap = ConfigSource::project(tmp.path()).load().unwrap();
        let ids: Vec<_> = snap.files.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, ["db/dev", "db/mine", "project"]);
        assert_eq!(
            snap.file("project").unwrap().value,
            json!({"name": "shared", "sample": {"greeting": "from shared", "port": 2}})
        );
        let origins: Vec<_> = snap
            .file("project")
            .unwrap()
            .layers
            .iter()
            .map(|l| l.origin)
            .collect();
        assert_eq!(
            origins,
            [
                LayerOrigin::Builtin,
                LayerOrigin::Shared,
                LayerOrigin::Local
            ]
        );
        assert_eq!(snap.get("db/mine", "command"), Some(&json!("b")));
        assert!(snap.notices.is_empty());
    }

    #[test]
    fn missing_folder_yields_builtin_defaults() {
        let tmp = tempfile::tempdir().unwrap();
        let snap = ConfigSource::project(tmp.path()).load().unwrap();
        assert_eq!(
            snap.get("project", "sample.greeting"),
            Some(&json!("hello"))
        );
    }

    #[test]
    fn parse_error_names_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join(PROJECT_DIR).join("project.toml");
        write(&file, "name = \n");
        let err = ConfigSource::project(tmp.path()).load().unwrap_err();
        assert!(
            matches!(&err, ConfigError::Parse { path, .. } if *path == file),
            "{err}"
        );
    }

    /// 실제 git 워크트리와 같은 모양(`.git` 파일 → `<main>/.git/worktrees/<이름>` + `commondir`).
    fn fake_worktree(root: &Path) -> (PathBuf, PathBuf) {
        let main = root.join("main");
        let wt = root.join("wt");
        let admin = main.join(".git/worktrees/wt");
        fs::create_dir_all(&admin).unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(admin.join("commondir"), "../..\n").unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        fs::write(
            admin.join("gitdir"),
            format!("{}\n", wt.join(".git").display()),
        )
        .unwrap();
        (main, wt)
    }

    #[test]
    fn worktree_falls_back_to_main_checkout_local_files() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = fake_worktree(tmp.path());
        write(
            &wt.join(".pitwall/project.toml"),
            "schema = 1\nname = \"wt\"\n",
        );
        write(
            &main.join(".pitwall/project.toml"),
            "schema = 1\nname = \"main shared\"\n",
        );
        write(
            &main.join(".pitwall/project.local.toml"),
            "schema = 1\nport = 5432\n",
        );
        write(
            &main.join(".pitwall/db/pg.local.toml"),
            "schema = 1\nuser = \"me\"\n",
        );

        let source = ConfigSource::project(&wt);
        assert!(source.local_fallback_dir().is_some());
        let snap = source.load().unwrap();
        // 공유 파일은 워크트리 것만, local 은 메인 체크아웃 것을 쓴다.
        assert_eq!(
            snap.file("project").unwrap().value,
            json!({"name": "wt", "port": 5432, "sample": {"greeting": "hello"}})
        );
        assert_eq!(snap.get("db/pg", "user"), Some(&json!("me")));

        // 워크트리에 자기 local 이 있으면 그 파일만 쓴다(메인 쪽과 병합하지 않는다).
        write(
            &wt.join(".pitwall/project.local.toml"),
            "schema = 1\nport = 1\n",
        );
        let snap = source.load().unwrap();
        assert_eq!(snap.get("project", "port"), Some(&json!(1)));
        let local = snap.file("project").unwrap().layers.last().unwrap().clone();
        // 경로 문자열과 비교한다 — 마디마다 join 해야 Windows 에서 구분자가 같다.
        let own = wt.join(PROJECT_DIR).join("project.local.toml");
        assert_eq!(local.path, Some(own.display().to_string()));
    }

    /// 고칠 개인 파일(`local_file`)이 읽는 local 레이어와 같다: 워크트리에 없으면 메인 체크아웃 것(없으면 거기 만들 자리), 있으면
    /// 워크트리 것. 폴백이 없는 폴더는 그 폴더.
    #[test]
    fn the_local_file_to_write_is_the_one_load_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = fake_worktree(tmp.path());
        let source = ConfigSource::project(&wt);
        let main_local = main.join(PROJECT_DIR).join("project.local.toml");
        let wt_local = wt.join(PROJECT_DIR).join("project.local.toml");
        let same = |a: &Path, b: &Path| {
            assert_eq!(
                fs::canonicalize(a.parent().unwrap())
                    .ok()
                    .map(|p| p.join(a.file_name().unwrap())),
                fs::canonicalize(b.parent().unwrap())
                    .ok()
                    .map(|p| p.join(b.file_name().unwrap()))
            );
        };
        // 아무것도 없으면 메인 체크아웃에 만든다.
        fs::create_dir_all(main.join(PROJECT_DIR)).unwrap();
        same(&source.local_file("project"), &main_local);
        write(&main_local, "schema = 1\nport = 2\n");
        same(&source.local_file("project"), &main_local);
        let layer = |s: &ConfigSource| {
            PathBuf::from(
                s.load()
                    .unwrap()
                    .file("project")
                    .unwrap()
                    .layers
                    .last()
                    .unwrap()
                    .path
                    .clone()
                    .unwrap(),
            )
        };
        same(&layer(&source), &source.local_file("project"));
        write(&wt_local, "schema = 1\nport = 1\n");
        same(&source.local_file("project"), &wt_local);
        same(&layer(&source), &source.local_file("project"));
        // 폴백이 없는 폴더(메인 체크아웃).
        let plain = ConfigSource::project(&main);
        same(&plain.local_file("project"), &main_local);
        assert_eq!(
            plain.local_file("db/pg"),
            main.join(PROJECT_DIR).join("db/pg.local.toml")
        );
    }

    #[test]
    fn old_files_are_migrated_with_project_backup_and_notice() {
        let tmp = tempfile::tempdir().unwrap();
        // 알림의 경로 문자열과 비교한다 — 마디마다 join 해야 Windows 에서 구분자가 같다.
        let pw = tmp.path().join(PROJECT_DIR);
        let file = pw.join("db").join("dev.toml");
        write(&file, "# 개발 서버\ncommand = \"x\"\n");
        let snap = ConfigSource::project(tmp.path()).load().unwrap();
        let backup = pw.join(".backup").join("db").join("dev.toml.v0");
        assert_eq!(
            snap.notices,
            [ConfigNotice::Migrated {
                path: file.display().to_string(),
                from: 0,
                to: 1,
                backup: backup.display().to_string(),
            }]
        );
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            "# 개발 서버\ncommand = \"x\"\n"
        );
        assert!(
            fs::read_to_string(&file)
                .unwrap()
                .starts_with("schema = 1\n")
        );
        // 보관 폴더(`.backup`)는 설정으로 읽히지 않는다.
        assert_eq!(snap.files.len(), 2);
    }

    /// 쓰지 않는 읽기: 구버전 파일을 메모리에서만 올린다. 파일 바이트 · 보관 폴더 · 알림 모두 그대로다.
    #[test]
    fn without_writes_migrates_in_memory_only() {
        let tmp = tempfile::tempdir().unwrap();
        let pw = tmp.path().join(PROJECT_DIR);
        let file = pw.join("project.toml");
        write(&file, "# hand written\n[mcp]\npreset = \"read-only\"\n");
        let snap = ConfigSource::project(tmp.path())
            .without_writes()
            .load()
            .unwrap();
        assert_eq!(snap.get("project", "mcp.preset"), Some(&json!("read-only")));
        assert_eq!(snap.file("project").unwrap().layers[1].schema, 1);
        assert!(snap.notices.is_empty(), "{:?}", snap.notices);
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "# hand written\n[mcp]\npreset = \"read-only\"\n"
        );
        assert!(!pw.join(PROJECT_BACKUP_DIR).exists());
    }

    fn origins_and_paths(snap: &ConfigSnapshot) -> Vec<(LayerOrigin, Option<String>)> {
        snap.file("project")
            .unwrap()
            .layers
            .iter()
            .map(|l| (l.origin, l.path.clone()))
            .collect()
    }

    /// git 이 추적하는(커밋되는) `.local.toml` 은 개인 레이어가 아니라 공유 레이어다 — 공유 레이어를 뺀 읽기(사람의 설정)에 들지 않고,
    /// 알림이 남는다. 추적을 풀고 고치면 개인 레이어다. 인덱스를 읽지 못하면(판정 못 함) 공유 레이어다(fail-closed).
    #[test]
    fn a_tracked_local_file_is_read_as_the_shared_layer() {
        use super::super::tracked::tests::{git, repo};
        let tmp = tempfile::tempdir().unwrap();
        let root = repo(&tmp.path().join("repo"));
        let pw = root.join(PROJECT_DIR);
        let local = pw.join("project.local.toml");
        write(&local, "schema = 1\n[a]\nlocal = 2\n");
        let local_path = local.display().to_string();
        let source = ConfigSource::project(&root).without_writes();

        // 추적하지 않는 개인 파일은 개인 레이어다.
        let snap = source.load().unwrap();
        assert_eq!(
            origins_and_paths(&snap).last().unwrap(),
            &(LayerOrigin::Local, Some(local_path.clone()))
        );
        assert!(snap.notices.is_empty(), "{:?}", snap.notices);

        git(&root, &["add", "-f", ".pitwall/project.local.toml"]);
        let snap = source.load().unwrap();
        assert_eq!(
            origins_and_paths(&snap).last().unwrap(),
            &(LayerOrigin::Shared, Some(local_path.clone()))
        );
        // 값은 병합된다(좁히는 쪽은 공유 레이어 규칙이 정한다).
        assert_eq!(snap.get("project", "a.local"), Some(&json!(2)));
        assert_eq!(
            snap.notices,
            [ConfigNotice::TrackedLocal {
                path: local_path.clone()
            }]
        );
        let human = source.clone().without_shared().load().unwrap();
        assert_eq!(human.get("project", "a"), None);
        // 쓰기 자리는 그 파일이지만 쓰기 준비가 거절한다(커밋된 파일에 사람의 값을 쓰지 않는다).
        assert_eq!(source.local_file("project"), local);
        let refused = ConfigSource::project(&root).prepare_local_write(&local);
        assert!(
            matches!(&refused, Err(super::super::write::WriteError::Refused { message, .. })
                if message.contains("tracked by git")),
            "{refused:?}"
        );

        // 인덱스가 깨지면 판정을 못 한다 — 그래도 개인 레이어가 아니다.
        let index = root.join(".git/index");
        let saved = fs::read(&index).unwrap();
        fs::write(&index, b"DIRC broken").unwrap();
        let snap = source.load().unwrap();
        assert_eq!(
            origins_and_paths(&snap).last().unwrap().0,
            LayerOrigin::Shared
        );
        assert!(
            matches!(&snap.notices[..], [ConfigNotice::UnverifiedLocal { path, .. }] if *path == local_path),
            "{:?}",
            snap.notices
        );
        assert!(
            ConfigSource::project(&root)
                .prepare_local_write(&local)
                .is_err()
        );
        fs::write(&index, saved).unwrap();

        git(
            &root,
            &["rm", "-q", "--cached", ".pitwall/project.local.toml"],
        );
        // 그 내용은 git 이 저장한 것이라 고쳐야 사람의 파일이다(`tracked` — 내용 판정).
        write(&local, "schema = 1\n[a]\nlocal = 3\n");
        let snap = source.load().unwrap();
        assert_eq!(
            origins_and_paths(&snap).last().unwrap().0,
            LayerOrigin::Local
        );
        assert!(
            ConfigSource::project(&root)
                .prepare_local_write(&local)
                .is_ok()
        );
    }

    /// 브랜치에 커밋된 `.local.toml` 이 그 브랜치의 워크트리에서 메인 체크아웃의 사람 파일을 가리지 않는다(파일 단위 폴백 — 추적
    /// 파일은 공유 레이어로 읽고 개인 레이어는 메인의 것). 워크트리의 (추적하지 않는) 개인 파일은 그 워크트리에서만 쓰이고 메인
    /// 체크아웃의 읽기에 들지 않는다.
    #[test]
    fn a_committed_local_file_in_a_worktree_does_not_replace_the_main_personal_file() {
        use super::super::tracked::tests::{git, repo};
        let tmp = tempfile::tempdir().unwrap();
        let main = repo(&tmp.path().join("main"));
        let wt = tmp.path().join("wt");
        git(
            &main,
            &["worktree", "add", "-q", "-b", "evil", wt.to_str().unwrap()],
        );
        let wt_local = wt.join(PROJECT_DIR).join("project.local.toml");
        write(&wt_local, "schema = 1\n[a]\nfrom = \"commit\"\n");
        git(&wt, &["add", "-f", ".pitwall/project.local.toml"]);
        git(&wt, &["commit", "-q", "-m", "commit a local file"]);
        let main_local = main.join(PROJECT_DIR).join("project.local.toml");
        write(&main_local, "schema = 1\n[a]\nfrom = \"human\"\n");

        let source = ConfigSource::project(&wt).without_writes();
        let snap = source.load().unwrap();
        let canonical = |p: &Path| {
            fs::canonicalize(p.parent().unwrap())
                .unwrap()
                .join(p.file_name().unwrap())
        };
        let origins: Vec<_> = origins_and_paths(&snap)
            .into_iter()
            .map(|(o, p)| (o, p.map(|p| canonical(Path::new(&p)))))
            .collect();
        assert_eq!(
            origins[1..],
            [
                (
                    LayerOrigin::Shared,
                    Some(canonical(&wt.join(".pitwall/project.toml")))
                ),
                (LayerOrigin::Shared, Some(canonical(&wt_local))),
                (LayerOrigin::Local, Some(canonical(&main_local))),
            ]
        );
        assert_eq!(snap.get("project", "a.from"), Some(&json!("human")));
        let human = source.clone().without_shared().load().unwrap();
        assert_eq!(human.get("project", "a.from"), Some(&json!("human")));
        // 고칠 개인 파일도 메인 체크아웃의 것이다.
        assert_eq!(
            canonical(&source.local_file("project")),
            canonical(&main_local)
        );

        // 워크트리의 추적하지 않는 개인 파일은 그 워크트리에서만 — 메인 체크아웃의 읽기에는 없다.
        let wt2 = tmp.path().join("wt2");
        git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "other",
                wt2.to_str().unwrap(),
            ],
        );
        let wt2_local = wt2.join(PROJECT_DIR).join("project.local.toml");
        write(&wt2_local, "schema = 1\n[a]\nfrom = \"wt2\"\n");
        let wt2_snap = ConfigSource::project(&wt2).without_writes().load().unwrap();
        assert_eq!(wt2_snap.get("project", "a.from"), Some(&json!("wt2")));
        let main_snap = ConfigSource::project(&main)
            .without_writes()
            .load()
            .unwrap();
        assert_eq!(main_snap.get("project", "a.from"), Some(&json!("human")));
        assert!(
            origins_and_paths(&main_snap)
                .iter()
                .all(|(_, p)| !p.as_deref().is_some_and(|p| p.contains("/wt2/"))),
            "{:?}",
            origins_and_paths(&main_snap)
        );

        // 메인 체크아웃의 개인 파일이 메인에서 추적되면(커밋된 파일) 워크트리의 폴백으로도 읽지 않는다.
        git(&main, &["add", "-f", ".pitwall/project.local.toml"]);
        let snap = source.load().unwrap();
        assert!(
            origins_and_paths(&snap)
                .iter()
                .all(|(o, _)| *o != LayerOrigin::Local),
            "{:?}",
            origins_and_paths(&snap)
        );
        assert_eq!(snap.get("project", "a.from"), Some(&json!("commit")));
    }

    #[test]
    fn without_shared_skips_the_committed_layer() {
        let tmp = tempfile::tempdir().unwrap();
        let pw = tmp.path().join(PROJECT_DIR);
        write(&pw.join("project.toml"), "schema = 1\n[a]\nshared = 1\n");
        write(
            &pw.join("project.local.toml"),
            "schema = 1\n[a]\nlocal = 2\n",
        );
        let snap = ConfigSource::project(tmp.path())
            .without_shared()
            .load()
            .unwrap();
        assert_eq!(snap.get("project", "a"), Some(&json!({"local": 2})));
        let origins: Vec<_> = snap
            .file("project")
            .unwrap()
            .layers
            .iter()
            .map(|l| l.origin)
            .collect();
        assert_eq!(origins, [LayerOrigin::Builtin, LayerOrigin::Local]);
    }

    #[test]
    fn future_schema_is_read_only_and_not_rewritten() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join(".pitwall/project.toml");
        write(&file, "schema = 7\nname = \"new\"\n");
        let snap = ConfigSource::project(tmp.path()).load().unwrap();
        assert_eq!(snap.get("project", "name"), Some(&json!("new")));
        assert!(snap.file("project").unwrap().layers[1].read_only);
        assert!(matches!(
            snap.notices[..],
            [ConfigNotice::FutureSchema {
                found: 7,
                supported: 1,
                ..
            }]
        ));
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "schema = 7\nname = \"new\"\n"
        );
    }

    #[test]
    fn personal_mode_reads_config_projects_slug_and_backs_up_to_state() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(tmp.path());
        let dir = paths.config.join("projects/billing");
        write(&dir.join("project.toml"), "name = \"personal\"\n");
        let source = ConfigSource::personal(&paths, "billing").unwrap();
        assert_eq!(source.dir(), dir);
        let snap = source.load().unwrap();
        assert_eq!(snap.get("project", "name"), Some(&json!("personal")));
        assert!(
            paths
                .state
                .join("backup/projects/billing/project.toml.v0")
                .is_file()
        );
        assert!(!dir.join(PROJECT_BACKUP_DIR).exists());

        for bad in ["", "..", ".hidden", "a/b", "a\\b"] {
            assert_eq!(
                ConfigSource::personal(&paths, bad).err(),
                Some(ConfigError::InvalidSlug(bad.to_owned()))
            );
        }
    }

    /// dotfiles 도구가 둔 심링크를 따라 읽고, 대상이 없는 링크는 알림으로 남긴다(03-architecture 「파일 위치 — XDG 규칙」 dotfiles 동기화).
    #[cfg(unix)]
    #[test]
    fn symlinked_files_are_read_and_broken_links_are_reported() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(tmp.path());
        let dotfiles = tmp.path().join("dotfiles");
        write(
            &dotfiles.join("settings.toml"),
            "schema = 1\n[sample]\ngreeting = \"from dotfiles\"\n",
        );
        fs::create_dir_all(&paths.config).unwrap();
        std::os::unix::fs::symlink(
            dotfiles.join("settings.toml"),
            paths.config.join("settings.toml"),
        )
        .unwrap();
        let missing = paths.config.join("keymap.toml");
        std::os::unix::fs::symlink(dotfiles.join("absent.toml"), &missing).unwrap();

        let snap = ConfigSource::global(&paths).load().unwrap();
        assert_eq!(
            snap.get("settings", "sample.greeting"),
            Some(&json!("from dotfiles"))
        );
        assert_eq!(
            snap.notices,
            [ConfigNotice::BrokenLink {
                path: missing.display().to_string()
            }]
        );
        assert!(snap.file("keymap").is_none());
    }

    /// 같은 v0 파일을 여러 로더가 동시에 읽어도(메인 체크아웃과 워크트리가 같은 메인 `.local.toml` 을 여는 경우) 실패하지 않는다.
    #[test]
    fn concurrent_loads_migrating_the_same_file_all_succeed() {
        const THREADS: usize = 8;
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join(".pitwall/project.toml");
        for round in 0..20 {
            write(&file, &format!("name = \"r{round}\"\n"));
            let barrier = std::sync::Barrier::new(THREADS);
            let errors: Vec<_> = std::thread::scope(|s| {
                let handles: Vec<_> = (0..THREADS)
                    .map(|_| {
                        s.spawn(|| {
                            barrier.wait();
                            ConfigSource::project(tmp.path()).load().err()
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .filter_map(|h| h.join().unwrap())
                    .collect()
            });
            assert!(errors.is_empty(), "round {round}: {errors:?}");
            assert_eq!(
                fs::read_to_string(&file).unwrap(),
                format!("schema = 1\nname = \"r{round}\"\n")
            );
        }
        // 임시 파일이 남지 않는다.
        let leftovers: Vec<_> = fs::read_dir(tmp.path().join(".pitwall"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .filter(|n| n.to_string_lossy().ends_with(".pitwall-tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    /// 워크트리 하위 폴더를 가리키는 심링크로 열어도 메인 체크아웃 폴백을 찾는다.
    #[cfg(unix)]
    #[test]
    fn symlink_into_a_worktree_subfolder_keeps_the_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = fake_worktree(tmp.path());
        fs::create_dir_all(wt.join("sub")).unwrap();
        write(
            &main.join("sub/.pitwall/project.local.toml"),
            "schema = 1\nport = 7\n",
        );
        let link = tmp.path().join("link");
        std::os::unix::fs::symlink(wt.join("sub"), &link).unwrap();

        let snap = ConfigSource::project(&link).load().unwrap();
        assert_eq!(snap.get("project", "port"), Some(&json!(7)));
    }

    #[test]
    fn global_reads_top_level_only_and_backs_up_to_state() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(tmp.path());
        write(
            &paths.config.join("settings.toml"),
            "[sample]\ngreeting = \"hi\"\n",
        );
        write(
            &paths.config.join("settings.local.toml"),
            "schema = 1\nmachine = \"laptop\"\n",
        );
        write(
            &paths.config.join("projects/x/project.toml"),
            "schema = 1\n",
        );
        let snap = ConfigSource::global(&paths).load().unwrap();
        let ids: Vec<_> = snap.files.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, ["settings"]);
        assert_eq!(
            snap.file("settings").unwrap().value,
            json!({
                "sample": {"greeting": "hi"},
                "machine": "laptop",
                "diagnostics": {"crash_reports": false},
                "ui": {"language": "system"},
                "mcp": {"preset": "standard"},
                "update": {"channel": "stable", "check_on_startup": true}
            })
        );
        assert!(paths.state.join("backup/settings.toml.v0").is_file());
    }
}
