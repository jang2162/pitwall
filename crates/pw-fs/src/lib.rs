//! 파일 시스템 서비스(`docs/design/12-m1-plan.md` M1-01): 프로젝트 루트 안의 목록 · 상태 · 읽기 · 원자 쓰기.
//!
//! - [`scope`]: 접근 범위(결정 M1-D8) — 프로젝트 루트(활성 워크트리 포함) 밖 경로를 거절한다.
//! - [`limits`]: 대용량 · 특수 파일 기준값(결정 M1-D9 · M1-D10). 검색 · 구문 강조 · 에디터가 함께 쓴다.
//! - [`judge`]: 판정(텍스트/바이너리 · 인코딩 짐작 · 줄바꿈 · BOM)과 크기 등급.
//! - [`list`]: 폴더 한 단계 목록과 ignore 여부.
//! - [`read`]: 전체 · 범위 읽기와 `version`.
//! - [`chunks`]: 큰 파일의 조각 읽기 · 쓰기(M7-13b) — 다른 머신의 링크 틀 안에 들게 와이어 바이트로 자른다.
//! - [`bytes`]: hex 뷰어의 페이지 읽기 `fs.readBytes`(M1-23) — 판정 없이 요청한 범위만.
//! - [`write`]: 임시 파일 → rename 원자 쓰기.
//! - [`ops`]: 파일 조작(M1-21) — `fs.create` · `fs.rename` · `fs.copy` · `fs.trash`, Finder 드롭 들여오기.
//! - [`search`]: 텍스트 검색 `search.text`(M1-07) 스트림.
//! - [`methods`]: `fs.list` · `fs.stat` · `fs.read` · `fs.write` RPC.
//! - [`watch`]: 파일 감시(M1-06) — `fs.watch` 스트림과 `fs.changed` 이벤트.
//! - [`index`]: 파일 목록 인덱스와 퍼지 매칭 `search.files`(M1-12).

pub mod agent;
pub mod bytes;
pub mod chunks;
pub mod handle;
mod ignore_rules;
pub mod index;
pub mod judge;
pub mod limits;
pub mod list;
pub mod methods;
pub mod ops;
pub mod read;
pub mod scope;
pub mod search;
pub mod watch;
pub mod write;

use std::fs;
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use pw_core::registry::methods::rpc_error;
use pw_core::registry::path;
use pw_core::registry::state::scope_may_write;
use pw_core::registry::{Project, Registry as Projects};
use pw_rpc::{ConnectionScope, FileScope, RpcError, code};

use crate::judge::{Bom, Judgment, judge, size_class};
use crate::limits::{READ_ONLY_MAX, SNIFF_BYTES};
use crate::list::{EntryKind, mtime_ms};
use crate::methods::{
    FsContent, FsList, FsPathParams, FsRead, FsReadParams, FsStat, FsWriteParams, FsWriteReach,
    FsWritten,
};
use crate::scope::{Denied, Roots, WriteRoots};

const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

/// 시험이 판정 뒤 · 열기 직전에 끼우는 동작.
#[cfg(test)]
type BeforeOpen = Box<dyn Fn(&Path) + Send>;

/// 쓰기 잠금의 갈래 수. 실제 경로의 해시로 고른다 — 다른 파일끼리 가끔 같은 갈래를 기다릴 뿐 맞음에는 영향이 없다.
const WRITE_LOCKS: usize = 32;

/// 파일 시스템 서비스. Host 를 만든 뒤 프로젝트 레지스트리를 붙인다([`Fs::attach`]).
pub struct Fs {
    projects: OnceLock<Projects>,
    /// 같은 파일의 「version 확인 → rename」 을 한 번에 하나씩. 핸들러는 블로킹 스레드에서 함께 돌므로, 묶지 않으면 같은
    /// `expectedVersion` 으로 들어온 두 쓰기가 모두 확인을 통과해 하나가 말없이 사라진다. 이 프로세스 안의 쓰기만 묶는다 —
    /// 다른 프로세스(에이전트)의 쓰기와의 경합은 잠금 없이 막을 수 없다(그 쓰기는 다음 `fs.write` 에서 `CONFLICT` 로 드러난다).
    write_locks: [Mutex<()>; WRITE_LOCKS],
    /// 열린 조각 쓰기 모음([`chunks`]).
    uploads: Mutex<chunks::Uploads>,
    /// 시험: 판정 뒤 · 파일을 열기 직전에 부른다(그 사이 경로를 바꿔 읽기 경합을 재현한다).
    #[cfg(test)]
    before_open: Mutex<Option<BeforeOpen>>,
    /// 시험: `fs.writeChunk` 의 블로킹 일이 시작할 때 부른다(그 사이 연결을 닫아 경합을 재현한다).
    #[cfg(test)]
    chunk_gate: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
}

impl Default for Fs {
    fn default() -> Self {
        Self {
            projects: OnceLock::new(),
            write_locks: std::array::from_fn(|_| Mutex::new(())),
            uploads: Mutex::default(),
            #[cfg(test)]
            before_open: Mutex::new(None),
            #[cfg(test)]
            chunk_gate: Mutex::new(None),
        }
    }
}

impl Fs {
    pub fn new() -> Self {
        Self::default()
    }

    /// 판정한 경로를 읽기로 연다. 연 핸들의 실제 경로를 다시 판정한다([`Roots::open_inside`]).
    fn open(&self, roots: &Roots, real: &Path) -> io::Result<fs::File> {
        #[cfg(test)]
        if let Some(hook) = self
            .before_open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
        {
            hook(real);
        }
        roots.open_inside(real)
    }

    /// `real`(정규화한 실제 경로 — [`Roots::writable`] 이 주는 것) 의 쓰기 잠금. `fs.write` 의 「version 확인 → rename」 이 이것을
    /// 쥔다 — 같은 프로세스에서 같은 파일을 다른 길로 쓰는 쪽(git 충돌 해결)도 쥐면 둘이 차례로 돈다. 쥔 채 다른 쓰기 잠금을 받지
    /// 않는다(갈래가 같으면 스스로를 기다린다).
    pub fn write_lock(&self, real: &Path) -> std::sync::MutexGuard<'_, ()> {
        let mut hasher = DefaultHasher::new();
        real.hash(&mut hasher);
        let slot = usize::try_from(hasher.finish() % WRITE_LOCKS as u64).unwrap_or(0);
        // 잠금 안에서 패닉한 쓰기가 있어도 지킬 상태가 없다(잠금은 순서만 정한다).
        self.write_locks[slot]
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// 두 번째부터는 무시한다.
    pub fn attach(&self, projects: Projects) {
        let _ = self.projects.set(projects);
    }

    /// 붙인 프로젝트 레지스트리 — 툴 메서드가 `agent_grant`(`pw_core::registry::agent`)에 넘길 레지스트리를 얻는 자리다(M5-08 의
    /// `symbol_search`). 붙지 않았으면 오류.
    pub fn projects(&self) -> Result<&Projects, RpcError> {
        self.projects.get().ok_or_else(|| {
            RpcError::internal("the file system service is not attached to a project registry")
        })
    }

    /// 프로젝트의 등록 루트와, `worktree` 가 있으면 그 워크트리 안의 프로젝트 루트. 지금 다른 실제 경로로 풀리는 루트는 뺀다
    /// ([`Roots::confirmed`]).
    pub fn roots(&self, project_id: &str, worktree: Option<&str>) -> Result<Roots, RpcError> {
        let projects = self.projects.get().ok_or_else(|| {
            RpcError::internal("the file system service is not attached to a project registry")
        })?;
        let project = projects.get(project_id).map_err(rpc_error)?;
        let mut roots: Vec<PathBuf> = project.roots.iter().map(PathBuf::from).collect();
        if let Some(top) = worktree {
            roots.push(worktree_root(&project, top)?);
        }
        Ok(Roots::confirmed(roots))
    }

    /// 읽기 요청의 접근 범위(쓰기는 [`Self::write_roots`]). 파일 범위 호출자(단일 파일 창, [`pw_rpc::Caller::file`])면 요청의 프로젝트 · 워크트리를 보지 않고 그
    /// 파일 하나가 루트다([`Roots::file`]).
    pub fn roots_in(
        &self,
        file: Option<&FileScope>,
        project_id: &str,
        worktree: Option<&str>,
    ) -> Result<Roots, RpcError> {
        match file {
            Some(file) => Ok(Roots::file(file.path().to_path_buf())),
            None => self.roots(project_id, worktree),
        }
    }

    /// 쓰기 요청의 접근 범위 — 쓰기 RPC(`fs.write` · `fs.create` · `fs.rename` · `fs.copy` · `fs.trash`)와 드롭 들여오기가 쓸 경로를
    /// 고르기 전에 모두 이것을 지난다([`WriteRoots`] 만 쓸 경로를 판정한다). 범위는 요청 값이 아니라 연결이 정한 것이다(`scope`,
    /// [`pw_rpc::Ctx::scope`]):
    /// - 프로젝트로 고른 연결([`ConnectionScope::Project`], 그 프로젝트의 창)은 그 프로젝트에만 쓴다 — `project_id` 가 다른 프로젝트면
    ///   거절한다. 판정은 git 쓰기와 같은 함수다([`scope_may_write`]). 그 안의 범위는 요청의 `reach` 다: `checkout`(기본 — 언어 서버
    ///   편집 길)이면 요청이 밝힌 체크아웃만([`Self::checkout_roots`]), `project`(사람이 고른 파일 작업)면 읽기 범위 전체.
    /// - 파일 하나에만 닿는 연결([`ConnectionScope::File`], 단일 파일 창)은 그 파일만 쓴다([`Roots::file`], 요청의 프로젝트는 보지
    ///   않는다).
    /// - Host 를 고른 연결(웰컴 · 설정 창, 창의 UI 로그)과 MCP 세션([`ConnectionScope::Agent`] — 파일 쓰기는 툴이 아니다, 결정
    ///   M5-D27)은 프로젝트 파일을 쓰지 못한다.
    ///
    /// 거절은 `PERMISSION_DENIED` 이고 아무것도 바꾸지 않는다. `.git/config` 같은 파일 하나를 덮는 것으로 훅 · `core.fsmonitor` ·
    /// credential helper 를 거쳐 코드 실행까지 가므로, git 쓰기를 그 프로젝트의 창으로 묶은 판정이 이 길로 새지 않게 한다.
    pub fn write_roots(
        &self,
        scope: &ConnectionScope,
        project_id: &str,
        worktree: Option<&str>,
        reach: FsWriteReach,
    ) -> Result<WriteRoots, RpcError> {
        match scope {
            ConnectionScope::File(file) => {
                Ok(WriteRoots::granted(Roots::file(file.path().to_path_buf())))
            }
            _ if scope_may_write(scope, project_id) => match reach {
                FsWriteReach::Checkout => self.checkout_roots(project_id, worktree),
                FsWriteReach::Project => Ok(WriteRoots::granted(self.roots(project_id, worktree)?)),
            },
            ConnectionScope::Project(_) | ConnectionScope::Host | ConnectionScope::Agent => {
                Err(RpcError::new(
                    code::PERMISSION_DENIED,
                    "only the project's own window may write its files",
                )
                .with_data(serde_json::json!({ "projectId": project_id })))
            }
        }
    }

    /// 요청이 밝힌 체크아웃 하나의 쓰기 범위(19-v1-plan V1-38, [`WriteRoots::checkout`]). 읽기 범위([`Self::roots`])와 달리 워크트리를
    /// 밝히면 등록 루트(메인 체크아웃)를 넣지 않고, 밝히지 않으면 등록 루트 아래의 연결 워크트리를 뺀다 — 웹뷰가 체크아웃을 잘못
    /// 골라도(원격 문서의 여러 파일 편집 — V1-05) 그 체크아웃 밖에는 쓰지 않는다.
    fn checkout_roots(
        &self,
        project_id: &str,
        worktree: Option<&str>,
    ) -> Result<WriteRoots, RpcError> {
        let project = self.projects()?.get(project_id).map_err(rpc_error)?;
        let write = match worktree {
            Some(top) => Roots::confirmed([worktree_root(&project, top)?]),
            None => Roots::confirmed(project.roots.iter().map(PathBuf::from)),
        };
        let read = self.roots(project_id, worktree)?;
        Ok(WriteRoots::checkout(
            read,
            write,
            project.root().to_path_buf(),
        ))
    }

    pub fn list(&self, params: &FsPathParams) -> Result<FsList, RpcError> {
        let roots = self.roots(&params.project_id, params.worktree.as_deref())?;
        let dir = roots.readable(Path::new(&params.path)).map_err(denied)?;
        let entries = list::list(&dir, &roots).map_err(|e| io_error(&dir.real, e))?;
        Ok(FsList {
            path: dir.real.display().to_string(),
            entries,
        })
    }

    pub fn stat(&self, params: &FsPathParams) -> Result<FsStat, RpcError> {
        self.stat_in(None, params)
    }

    /// [`Self::stat`] 을 `file` 범위로([`Self::roots_in`]).
    pub fn stat_in(
        &self,
        file: Option<&FileScope>,
        params: &FsPathParams,
    ) -> Result<FsStat, RpcError> {
        let roots = self.roots_in(file, &params.project_id, params.worktree.as_deref())?;
        let requested = Path::new(&params.path);
        let target = roots.readable(requested).map_err(denied)?;
        let lmeta = fs::symlink_metadata(requested).map_err(|e| io_error(&target.real, e))?;
        let kind = EntryKind::of(lmeta.file_type());
        let (target_kind, meta) = if kind == EntryKind::Symlink {
            match fs::metadata(requested) {
                Ok(m) => (Some(EntryKind::of(m.file_type())), m),
                Err(_) => (None, lmeta),
            }
        } else {
            (None, lmeta)
        };
        Ok(FsStat {
            path: target.real.display().to_string(),
            kind,
            target: target_kind,
            // 깨진 링크는 `fs.list` 처럼 0 이다(링크 자신의 길이가 아니라).
            size: if kind == EntryKind::Symlink && target_kind.is_none() {
                0
            } else {
                meta.len()
            },
            mtime_ms: mtime_ms(&meta),
            readonly: read_only(&target.real, &meta),
            size_class: meta.is_file().then(|| size_class(meta.len())),
        })
    }

    pub fn read(&self, params: &FsReadParams) -> Result<FsRead, RpcError> {
        self.read_in(None, params)
    }

    /// [`Self::read`] 를 `file` 범위로([`Self::roots_in`]).
    pub fn read_in(
        &self,
        file: Option<&FileScope>,
        params: &FsReadParams,
    ) -> Result<FsRead, RpcError> {
        let roots = self.roots_in(file, &params.project_id, params.worktree.as_deref())?;
        let target = roots.readable(Path::new(&params.path)).map_err(denied)?;
        let real = &target.real;
        // 일반 파일이 아니면 열지 않는다 — FIFO 는 여는 것부터 막히고 장치는 여는 것만으로 일이 생길 수 있다. 링크를 따라가지
        // 않고 본다(`real` 은 링크를 다 푼 경로라 그사이 링크로 바뀐 것도 거절한다). 그 뒤에 바뀌는 것은 open 이 다시 본다.
        let meta = fs::symlink_metadata(real).map_err(|e| io_error(real, e))?;
        if meta.is_dir() {
            return Err(RpcError::invalid_params(format!(
                "`{}` is a folder",
                real.display()
            )));
        }
        if !meta.is_file() {
            return Err(RpcError::invalid_params(
                scope::NotAFile(real.clone()).to_string(),
            ));
        }
        if params.length.is_some_and(|l| l > READ_ONLY_MAX) {
            return Err(RpcError::invalid_params(format!(
                "a range read is at most {READ_ONLY_MAX} bytes"
            )));
        }
        if params.offset.is_none() && params.length.is_none() {
            if meta.len() > READ_ONLY_MAX {
                return Err(RpcError::invalid_params(format!(
                    "`{}` is larger than {READ_ONLY_MAX} bytes; read a range",
                    real.display()
                )));
            }
            let snap =
                read::read_whole(real, &|p| self.open(&roots, p)).map_err(|e| io_error(real, e))?;
            let head = &snap.bytes[..snap.bytes.len().min(SNIFF_BYTES)];
            let start = Bom::detect(head).map_or(0, Bom::byte_len);
            let judgment = judge(head, &snap.bytes[start..], snap.meta.len(), false);
            return Ok(FsRead {
                path: real.display().to_string(),
                size: snap.meta.len(),
                mtime_ms: mtime_ms(&snap.meta),
                offset: 0,
                eof: true,
                version: Some(snap.version()),
                content: content(params.bytes, &judgment, &snap.bytes, start),
                judgment,
            });
        }
        let offset = params.offset.unwrap_or(0);
        let range = read::read_range(real, offset, params.length.unwrap_or(READ_ONLY_MAX), &|p| {
            self.open(&roots, p)
        })
        .map_err(|e| io_error(real, e))?;
        let size = range.meta.len();
        let eof = offset.saturating_add(range.bytes.len() as u64) >= size;
        let start = if offset == 0 {
            Bom::detect(&range.head)
                .map_or(0, Bom::byte_len)
                .min(range.bytes.len())
        } else {
            0
        };
        let judgment = judge(&range.head, &range.bytes[start..], size, !eof);
        Ok(FsRead {
            path: real.display().to_string(),
            size,
            mtime_ms: mtime_ms(&range.meta),
            offset,
            eof,
            version: None,
            content: content(params.bytes, &judgment, &range.bytes, start),
            judgment,
        })
    }

    /// 파일 하나를 쓴다. 범위는 그 쓰기를 부른 연결의 것이다([`Self::write_roots`]).
    pub fn write_in(
        &self,
        scope: &ConnectionScope,
        params: &FsWriteParams,
    ) -> Result<FsWritten, RpcError> {
        self.write_with(scope, params, |_| Ok(()))
    }

    fn write_with(
        &self,
        scope: &ConnectionScope,
        params: &FsWriteParams,
        fault: impl Fn(write::Stage) -> io::Result<()>,
    ) -> Result<FsWritten, RpcError> {
        let roots = self.write_roots(
            scope,
            &params.project_id,
            params.worktree.as_deref(),
            params.reach,
        )?;
        let real = roots.writable(Path::new(&params.path)).map_err(denied)?;
        let bytes = match (&params.content, params.bom) {
            (FsContent::Text { text }, bom) => {
                let mut bytes = Vec::with_capacity(text.len() + 3);
                if bom {
                    bytes.extend_from_slice(UTF8_BOM);
                }
                bytes.extend_from_slice(text.as_bytes());
                bytes
            }
            (FsContent::Base64 { .. }, true) => {
                return Err(RpcError::invalid_params(
                    "`bom` applies only to text content",
                ));
            }
            (FsContent::Base64 { data }, false) => BASE64
                .decode(data)
                .map_err(|e| RpcError::invalid_params(format!("content is not base64: {e}")))?,
        };
        self.replace(
            &roots,
            &real,
            &bytes,
            params.expected_version.as_deref(),
            fault,
        )
    }

    /// `real`(판정을 지난 쓸 실제 경로)을 `bytes` 로 바꾼다 — `fs.write` 와 조각 쓰기의 마지막(`fs.writeCommit`)이 함께 쓴다. 쓰기
    /// 잠금 안에서 지금 파일의 `version` 을 `expected` 와 견주고 다르면 아무것도 바꾸지 않고 `CONFLICT`.
    fn replace(
        &self,
        roots: &WriteRoots,
        real: &Path,
        bytes: &[u8],
        expected: Option<&str>,
        fault: impl Fn(write::Stage) -> io::Result<()>,
    ) -> Result<FsWritten, RpcError> {
        let real = real.to_path_buf();
        let _guard = self.write_lock(&real);
        let current = match fs::metadata(&real) {
            Ok(meta) if meta.is_dir() => {
                return Err(RpcError::invalid_params(format!(
                    "`{}` is a folder",
                    real.display()
                )));
            }
            Ok(meta) if !meta.is_file() => {
                return Err(RpcError::invalid_params(
                    scope::NotAFile(real.clone()).to_string(),
                ));
            }
            Ok(_) => Some(
                read::read_whole(&real, &|p| self.open(roots, p))
                    .map_err(|e| io_error(&real, e))?,
            ),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(io_error(&real, e)),
        };
        let current_version = current.as_ref().map(read::Snapshot::version);
        if current_version.as_deref() != expected {
            return Err(RpcError::new(code::CONFLICT, "conflict").with_data(
                serde_json::json!({ "path": real.display().to_string(), "current": current_version }),
            ));
        }
        if current.as_ref().is_some_and(|s| read_only(&real, &s.meta)) {
            return Err(RpcError::invalid_params(format!(
                "`{}` is read-only",
                real.display()
            )));
        }
        write::write_atomic_with(&real, bytes, fault).map_err(|e| io_error(&real, e))?;
        let meta = fs::metadata(&real).map_err(|e| io_error(&real, e))?;
        Ok(FsWritten {
            path: real.display().to_string(),
            size: meta.len(),
            mtime_ms: mtime_ms(&meta),
            version: read::version(bytes, &meta),
        })
    }
}

/// 텍스트면 텍스트(앞의 BOM 을 뺀 것), 바이너리 · `bytes` 요청이면 바이트 그대로 base64. UTF-8 이 아닌 텍스트(UTF-16 · 짐작한
/// 인코딩)는 판정의 인코딩으로 풀어 보낸다 — 판정이 `editable` 이 아니므로 받는 쪽이 그 텍스트를 UTF-8 로 다시 쓰지 않는다(결정
/// M1-D12). 글자 중간에서 끊긴 UTF-8 범위도 풀어 보내고 끝의 미완성 글자는 U+FFFD 가 된다.
/// `start` 는 앞에서 뗄 BOM 길이. `git.blob`(pw-git)도 이 규칙으로 싣는다.
pub fn content(force_bytes: bool, judgment: &Judgment, raw: &[u8], start: usize) -> FsContent {
    if !force_bytes && !judgment.binary {
        if let Ok(text) = std::str::from_utf8(&raw[start..])
            && (start == 0 || raw.starts_with(UTF8_BOM))
        {
            return FsContent::Text {
                text: text.to_owned(),
            };
        }
        if let Some(text) = judge::decode(judgment.encoding.as_deref(), &raw[start..]) {
            return FsContent::Text { text };
        }
    }
    FsContent::Base64 {
        data: BASE64.encode(raw),
    }
}

/// 활성 워크트리 안의 프로젝트 루트(`ActiveWorktree::root` 와 같은 계산 — [`path::worktree_root`] 그대로, 앞의 `~` 펼치기 포함).
/// `top` 이 그 프로젝트의 워크트리가 아니면 invalid params.
fn worktree_root(project: &Project, top: &str) -> Result<PathBuf, RpcError> {
    path::worktree_root(project.root(), Path::new(top)).map_err(|e| match e {
        path::WorktreeRootError::Relative => {
            RpcError::invalid_params(format!("worktree `{top}` must be an absolute path"))
        }
        path::WorktreeRootError::NotOurs => RpcError::invalid_params(format!(
            "`{top}` is not a worktree of project `{}`",
            project.id
        )),
    })
}

/// 이 프로세스가 그 파일에 쓸 수 없다. unix 는 권한 비트가 아니라 실제 판정(`access(W_OK)`)이다 — 남의 소유 0644 파일은 쓰기
/// 비트가 있어도 쓸 수 없고, 폴더에 쓰기 권한만 있으면 rename 으로 바뀌어 소유자가 바뀐다. Windows 는 읽기 전용 속성.
fn read_only(path: &Path, meta: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt as _;
        let _ = meta;
        let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return true;
        };
        // SAFETY: `c` 는 NUL 로 끝나는 살아 있는 문자열이고 access 는 그것을 읽기만 한다.
        unsafe { libc::access(c.as_ptr(), libc::W_OK) != 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        meta.permissions().readonly()
    }
}

/// 심링크 고리(ELOOP, Windows 는 `ERROR_CANT_RESOLVE_FILENAME`).
fn is_link_loop(e: &io::Error) -> bool {
    #[cfg(unix)]
    let code = libc::ELOOP;
    #[cfg(windows)]
    let code = 1921;
    e.raw_os_error() == Some(code)
}

fn denied(d: Denied) -> RpcError {
    RpcError::invalid_params(d.to_string())
}

fn io_error(path: &Path, e: io::Error) -> RpcError {
    let shown = path.display().to_string();
    if let Some(escaped) = e
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<scope::Escaped>())
    {
        return RpcError::invalid_params(escaped.to_string());
    }
    if let Some(not_a_file) = e
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<scope::NotAFile>())
    {
        return RpcError::invalid_params(not_a_file.to_string());
    }
    if is_link_loop(&e) {
        return RpcError::invalid_params(format!("`{shown}` goes through a symlink loop"));
    }
    match e.kind() {
        io::ErrorKind::NotFound => {
            RpcError::new(code::NOT_FOUND, "not found").with_data(serde_json::Value::String(shown))
        }
        io::ErrorKind::NotADirectory => {
            RpcError::invalid_params(format!("`{shown}` is not a folder"))
        }
        io::ErrorKind::IsADirectory => RpcError::invalid_params(format!("`{shown}` is a folder")),
        _ => RpcError::internal(format!("{shown}: {e}")),
    }
}

#[cfg(test)]
mod tests;
