//! 환경 파일(`http-client.env.json` · `http-client.private.env.json` — JetBrains HTTP Client 의 이름, 19-v1-plan V1-26).
//!
//! - **공유 파일**(`http-client.env.json`)은 저장소에 올리는 파일이다 — 값은 비밀이 아니다.
//! - **개인 파일**(`http-client.private.env.json`)은 사람의 비밀(토큰 · 비밀번호)을 둔다. 저장소에 올리지 않는다(`.gitignore` —
//!   화면이 안내한다). 여기서 온 값은 **모두 비밀**이다: 보낸 요청에는 들어가지만 응답 · 로그 · 오류에 남기 전에 가린다
//!   ([`crate::vars::Redactor`]).
//!
//! 꼴: `{ "<환경>": { "<이름>": <글 · 수 · 참거짓> }, "$shared": { … } }`. `$shared` 는 모든 환경의 바탕이다(REST Client 와 같다).
//! 같은 이름이면 개인 파일이 이기고, 환경이 `$shared` 를 이긴다. 객체 · 배열 값(JetBrains 의 SSL 설정 등)은 변수가 아니다 — 건너뛴다.
//!
//! 파일은 요청 파일의 폴더에서 프로젝트 루트까지 올라가며 처음 만난 것을 쓴다(두 파일을 따로 찾는다).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

pub const SHARED_FILE: &str = "http-client.env.json";
pub const PRIVATE_FILE: &str = "http-client.private.env.json";
/// 모든 환경의 바탕.
pub const SHARED_ENV: &str = "$shared";
/// 환경 파일 하나의 크기 상한.
pub const MAX_ENV_FILE_BYTES: u64 = 1024 * 1024;

/// 찾은 환경 파일.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvFiles {
    pub shared: Option<PathBuf>,
    pub private: Option<PathBuf>,
}

/// `file` 의 폴더에서 `root` 까지 올라가며 두 파일을 찾는다. `file` 은 `root` 안이어야 한다(부르는 쪽이 본다).
pub fn find(file: &Path, root: &Path) -> EnvFiles {
    let mut out = EnvFiles::default();
    let mut dir = file.parent();
    while let Some(d) = dir {
        if out.shared.is_none() && inside(&d.join(SHARED_FILE), root) {
            out.shared = Some(d.join(SHARED_FILE));
        }
        if out.private.is_none() && inside(&d.join(PRIVATE_FILE), root) {
            out.private = Some(d.join(PRIVATE_FILE));
        }
        if d == root || !d.starts_with(root) {
            break;
        }
        dir = d.parent();
    }
    out
}

/// 파일이 있고, 링크를 따라간 실제 자리도 `root`(정규화한 프로젝트 · 체크아웃 루트) 안인가. 밖을 가리키는 링크(저장소에 올린
/// symlink 등)는 없는 파일로 본다 — 읽지 않는다(V1-26 델타 리뷰 R3).
fn inside(path: &Path, root: &Path) -> bool {
    path.is_file() && std::fs::canonicalize(path).is_ok_and(|real| real.starts_with(root))
}

/// 환경 파일을 읽지 못한 까닭. 글에 파일의 값을 싣지 않는다(파일 이름 · 환경 이름 · JSON 의 줄 · 열만).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvError(pub String);

/// 읽은 환경 파일 둘. 값은 (글, 비밀인가)다.
#[derive(Debug, Clone, Default)]
pub struct EnvSet {
    shared: BTreeMap<String, BTreeMap<String, String>>,
    private: BTreeMap<String, BTreeMap<String, String>>,
}

/// 고른 환경의 변수. 값은 (글, 개인 파일에서 왔는가).
#[derive(Debug, Clone, Default)]
pub struct Environment {
    pub values: BTreeMap<String, (String, bool)>,
}

impl EnvSet {
    pub fn load(files: &EnvFiles) -> Result<EnvSet, EnvError> {
        Ok(EnvSet {
            shared: match &files.shared {
                Some(p) => read(p, SHARED_FILE)?,
                None => BTreeMap::new(),
            },
            private: match &files.private {
                Some(p) => read(p, PRIVATE_FILE)?,
                None => BTreeMap::new(),
            },
        })
    }

    /// 두 파일에 적힌 환경 이름(`$shared` 빼고), 이름순.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .shared
            .keys()
            .chain(self.private.keys())
            .filter(|n| *n != SHARED_ENV)
            .cloned()
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// 개인 파일의 변수 가운데 값이 [`crate::vars::MIN_MASK_CHARS`] 글자보다 짧은 것의 이름(모든 환경, 이름순) — 응답에서 가려지지
    /// 않는다(화면이 알린다). 값은 싣지 않는다.
    pub fn short_private(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .private
            .values()
            .flatten()
            .filter(|(_, v)| !v.is_empty() && v.chars().count() < crate::vars::MIN_MASK_CHARS)
            .map(|(k, _)| k.clone())
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// 환경 `name`(없으면 `$shared` 만)의 변수. 두 파일 어디에도 없는 환경이면 오류다.
    pub fn environment(&self, name: Option<&str>) -> Result<Environment, EnvError> {
        if let Some(name) = name
            && !self.shared.contains_key(name)
            && !self.private.contains_key(name)
        {
            return Err(EnvError(format!(
                "environment `{name}` is not defined in {SHARED_FILE} or {PRIVATE_FILE}"
            )));
        }
        let mut out = Environment::default();
        let layers = [
            (self.shared.get(SHARED_ENV), false),
            (name.and_then(|n| self.shared.get(n)), false),
            (self.private.get(SHARED_ENV), true),
            (name.and_then(|n| self.private.get(n)), true),
        ];
        for (layer, secret) in layers {
            for (k, v) in layer.into_iter().flatten() {
                out.values.insert(k.clone(), (v.clone(), secret));
            }
        }
        Ok(out)
    }
}

fn read(path: &Path, label: &str) -> Result<BTreeMap<String, BTreeMap<String, String>>, EnvError> {
    let size = std::fs::metadata(path)
        .map_err(|e| EnvError(format!("{label}: {}", e.kind())))?
        .len();
    if size > MAX_ENV_FILE_BYTES {
        return Err(EnvError(format!(
            "{label} is {size} bytes, over the {MAX_ENV_FILE_BYTES}-byte limit"
        )));
    }
    let text =
        std::fs::read_to_string(path).map_err(|e| EnvError(format!("{label}: {}", e.kind())))?;
    // serde_json 의 오류 글은 줄 · 열과 기대한 것만 적는다(값을 싣지 않는다).
    let root: Value = serde_json::from_str(&text).map_err(|e| {
        EnvError(format!(
            "{label} is not valid JSON (line {}, column {})",
            e.line(),
            e.column()
        ))
    })?;
    let Value::Object(envs) = root else {
        return Err(EnvError(format!(
            "{label} must be a JSON object of environments"
        )));
    };
    let mut out = BTreeMap::new();
    for (env, vars) in envs {
        let Value::Object(vars) = vars else {
            return Err(EnvError(format!(
                "{label}: environment `{env}` must be a JSON object of variables"
            )));
        };
        let mut values = BTreeMap::new();
        for (k, v) in vars {
            let text = match v {
                Value::String(s) => s,
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                // 객체 · 배열(SSL 설정 등) · null 은 변수가 아니다.
                _ => continue,
            };
            values.insert(k, text);
        }
        out.insert(env, values);
    }
    Ok(out)
}
