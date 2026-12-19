//! 기여 레지스트리: 내장 확장과 사용자 확장(`$DATA/extensions/<폴더>/`)을 읽어 기여를 모은다.
//!
//! 등록 규칙(오류 처리 · 엔진 버전 · 겹침 · 어디까지 읽는가)의 정본은 `docs/design/07-extensibility.md` 「2. 확장 매니페스트」 「레지스트리 (`crates/pw-ext`)」 표다.

use std::path::{Path, PathBuf};

use semver::{Prerelease, Version, VersionReq};
use serde_json::Value;

use crate::builtin;
use crate::manifest::{
    DebugAdapterDecl, Diagnostic, ExternalToolDecl, KeymapDecl, KeymapKind, LanguageDecl,
    LanguageServerDecl, Manifest, PathRef, Pos, RunnerDecl, Severity, TranslationDecl,
    parse_manifest,
};
use crate::source::{EntryKind, ExtensionRoot, MANIFEST, RelPath, SourceError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Appearance {
    Light,
    Dark,
}

impl Appearance {
    pub const ALL: [Appearance; 2] = [Appearance::Light, Appearance::Dark];

    pub fn key(self) -> &'static str {
        match self {
            Appearance::Light => "light",
            Appearance::Dark => "dark",
        }
    }
}

/// 읽어 둔 테마 파일. 토큰 검사는 화면이 한다 — 앱이 아는 토큰 목록의 정본이 UI 쪽(`TOKENS`)에 있다.
#[derive(Debug, Clone, PartialEq)]
pub struct LoadedTheme {
    pub id: String,
    pub label: String,
    /// 파일에 있는 변형. 하나 이상이다.
    pub appearances: Vec<Appearance>,
    /// 파일 내용 그대로.
    pub content: Value,
}

/// 읽어 둔 UI 번역 하나(언어 하나). 내용(Fluent 문법)은 등록할 때 검사했다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedTranslation {
    /// BCP 47 언어 태그. 기여 이름 그대로다.
    pub locale: String,
    /// 그 언어 폴더의 `.ftl` 파일. 이름순이다.
    pub files: Vec<TranslationFile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranslationFile {
    /// 사람이 읽는 위치(`builtin:i18n-default/i18n/ko/app.ftl` 또는 절대 경로).
    pub display: String,
    /// 파일 이름(`app.ftl`).
    pub name: String,
    pub source: String,
}

/// 등록된 확장 하나.
#[derive(Debug, Clone)]
pub struct Extension {
    pub manifest: Manifest,
    pub root: ExtensionRoot,
    /// `manifest.contributes.themes` 와 같은 순서.
    pub themes: Vec<LoadedTheme>,
    /// `manifest.contributes.translations` 와 같은 순서.
    pub translations: Vec<LoadedTranslation>,
}

/// 확장 폴더 안의 파일 하나. 내장이면 바이너리에서, 아니면 디스크에서 읽는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedFile {
    pub root: ExtensionRoot,
    pub path: RelPath,
}

impl ResolvedFile {
    pub fn read(&self) -> Result<std::borrow::Cow<'static, [u8]>, SourceError> {
        self.root.read(&self.path)
    }

    /// 사람이 읽는 위치(`builtin:keymap-default/keymaps/default.toml` 또는 절대 경로).
    pub fn display(&self) -> String {
        self.root.display(Some(&self.path))
    }
}

impl ResolvedFile {
    /// 폴더를 가리키는 것에서 그 바로 아래 파일 하나(`queries/rust` → `queries/rust/highlights.scm`).
    pub fn join(&self, name: &str) -> Result<ResolvedFile, String> {
        Ok(ResolvedFile {
            root: self.root.clone(),
            path: RelPath::parse(&format!("{}/{name}", self.path))?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedKeymap {
    pub extension: String,
    pub id: String,
    pub kind: KeymapKind,
    pub file: ResolvedFile,
}

/// 언어 기여와 그 문법 · 쿼리의 위치. 내용은 구문 분석 서비스(`pw-syntax`)가 처음 쓸 때 읽는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLanguage {
    pub extension: String,
    /// 기여 이름(`[contributes.languages.<id>]`).
    pub id: String,
    /// Linguist 언어 이름. 언어 판별(`lang.detect`)의 결과와 이 이름으로 잇는다.
    pub linguist: String,
    /// 앱에 링크된 tree-sitter 문법의 이름(`pw-syntax` 의 내장 문법). 내장 확장만 있다.
    pub builtin_grammar: Option<String>,
    /// tree-sitter 문법 WASM(외부 확장, M8 — 지금은 받지 않으므로 늘 `None`).
    pub grammar: Option<ResolvedFile>,
    /// 쿼리 폴더(`highlights.scm` 등). [`ResolvedFile::join`] 으로 그 안의 파일을 가리킨다.
    pub queries: Option<ResolvedFile>,
}

#[derive(Debug, Clone)]
pub struct LoadOptions {
    /// 이 앱의 버전. `engines.pitwall` 범위와 맞춰 본다.
    pub engine: Version,
    /// 사용자 확장 폴더(`$DATA/extensions`). 없으면 내장만 읽는다.
    pub user_dir: Option<PathBuf>,
}

impl LoadOptions {
    /// 사용자 확장을 `$DATA/extensions/` 에서 찾는다(`docs/design/03-architecture.md` 「5-0. 파일 위치 — XDG 규칙」).
    pub fn with_data_dir(engine: Version, data: &Path) -> Self {
        Self {
            engine,
            user_dir: Some(data.join(USER_DIR)),
        }
    }
}

/// `engines.pitwall` 범위에 prerelease 비교자가 없으면 앱 판의 prerelease(`1.0.0-preview.1`)를 떼고 `major.minor.patch` 로
/// 맞춰 본다. semver 의 `VersionReq::matches` 는 prerelease 판을 같은 `major.minor.patch` 의 prerelease 비교자가 있을 때만
/// 맞춘다 — 그대로 쓰면 `"*"`(내장 확장 전부)도 `">=1.0"` 도 preview 앱을 거절해, preview 앱이 기본 테마 · 번역 · 키맵 없이 뜬다.
/// 범위가 prerelease 비교자를 하나라도 쓰면 semver 그대로 본다. 늘 떼면 `">=1.0.0-preview.2"` 를 preview.1 이 받고
/// `"=1.0.0-preview.1"` 을 preview.1 이 거절한다.
fn engine_matches(range: &VersionReq, engine: &Version) -> bool {
    if range.comparators.iter().all(|c| c.pre.is_empty()) {
        range.matches(&Version {
            pre: Prerelease::EMPTY,
            ..engine.clone()
        })
    } else {
        range.matches(engine)
    }
}

/// 레지스트리나 RPC 가 내용을 통째로 읽는 파일(테마 · 키맵)의 크기 상한. 넘으면 오류다 — 시작할 때 메모리에 올린다.
pub const MAX_CONTENT_BYTES: u64 = 1024 * 1024;

/// `$DATA` 아래 사용자 확장 폴더 이름.
pub const USER_DIR: &str = "extensions";

#[derive(Debug, Clone, Default)]
pub struct Registry {
    extensions: Vec<Extension>,
    diagnostics: Vec<Diagnostic>,
}

impl Registry {
    /// 내장 확장과 `user_dir` 아래 폴더들을 읽는다. 진단은 [`Self::diagnostics`] 와 로그(tracing)에 남는다.
    pub fn load(options: &LoadOptions) -> Self {
        let mut roots = builtin::roots();
        let mut registry = Self::default();
        if let Some(dir) = &options.user_dir {
            roots.extend(registry.discover(dir));
        }
        for root in roots {
            registry.add(&options.engine, root);
        }
        registry.check_server_languages();
        registry.check_adapter_references();
        registry.check_runner_languages();
        for d in &registry.diagnostics {
            match d.severity {
                Severity::Error => tracing::error!(target: "pw_ext", "{d}"),
                Severity::Warning => tracing::warn!(target: "pw_ext", "{d}"),
            }
        }
        registry
    }

    /// 주어진 폴더들만 읽는다(시험 · 도구용). 내장 확장은 넘긴 것만 읽는다.
    pub fn from_roots(engine: &Version, roots: impl IntoIterator<Item = ExtensionRoot>) -> Self {
        let mut registry = Self::default();
        for root in roots {
            registry.add(engine, root);
        }
        registry.check_server_languages();
        registry.check_adapter_references();
        registry.check_runner_languages();
        registry
    }

    pub fn extensions(&self) -> &[Extension] {
        &self.extensions
    }

    pub fn diagnostics(&self) -> &[Diagnostic] {
        &self.diagnostics
    }

    pub fn themes(&self) -> impl Iterator<Item = (&Extension, &LoadedTheme)> {
        self.extensions
            .iter()
            .flat_map(|e| e.themes.iter().map(move |t| (e, t)))
    }

    pub fn theme(&self, id: &str) -> Option<(&Extension, &LoadedTheme)> {
        self.themes().find(|(_, t)| t.id == id)
    }

    pub fn keymaps(&self) -> impl Iterator<Item = (&Extension, &KeymapDecl)> {
        self.extensions
            .iter()
            .flat_map(|e| e.manifest.contributes.keymaps.iter().map(move |k| (e, k)))
    }

    /// 키맵 기여와 그 파일. 파일 내용은 키맵 엔진이 [`ResolvedFile::read`] 로 읽는다.
    pub fn keymap(&self, id: &str) -> Option<ResolvedKeymap> {
        self.keymaps()
            .find(|(_, k)| k.id == id)
            .map(|(e, k)| ResolvedKeymap {
                extension: e.manifest.id.clone(),
                id: k.id.clone(),
                kind: k.kind,
                file: ResolvedFile {
                    root: e.root.clone(),
                    path: k.file.path.clone(),
                },
            })
    }

    pub fn external_tools(&self) -> impl Iterator<Item = (&Extension, &ExternalToolDecl)> {
        self.extensions.iter().flat_map(|e| {
            e.manifest
                .contributes
                .external_tools
                .iter()
                .map(move |t| (e, t))
        })
    }

    /// 언어 서버 정의. 등록 순서(내장 확장 폴더 이름순, 한 확장 안에서는 적힌 순서)다 — 한 언어에 서버가 여럿이면 이 순서가
    /// 기능 라우팅의 순서다(결정 M4-D12). 내장 확장의 것만 있다.
    pub fn language_servers(&self) -> impl Iterator<Item = (&Extension, &LanguageServerDecl)> {
        self.extensions.iter().flat_map(|e| {
            e.manifest
                .contributes
                .language_servers
                .iter()
                .map(move |s| (e, s))
        })
    }

    pub fn language_server(&self, id: &str) -> Option<(&Extension, &LanguageServerDecl)> {
        self.language_servers().find(|(_, s)| s.id == id)
    }

    /// 디버그 어댑터 정의(17-m6-plan.md M6-16). 등록 순서(내장 확장 폴더 이름순, 한 확장 안에서는 적힌 순서)다. 내장 확장의 것만
    /// 있다(언어 서버 정의와 같다).
    pub fn debug_adapters(&self) -> impl Iterator<Item = (&Extension, &DebugAdapterDecl)> {
        self.extensions.iter().flat_map(|e| {
            e.manifest
                .contributes
                .debug_adapters
                .iter()
                .map(move |a| (e, a))
        })
    }

    pub fn debug_adapter(&self, id: &str) -> Option<(&Extension, &DebugAdapterDecl)> {
        self.debug_adapters().find(|(_, a)| a.id == id)
    }

    /// 실행기 기여(19-v1-plan V1-26). 등록 순서다. 내장 확장의 것만 있다(언어 서버 정의와 같은 까닭 — 실행기는 앱에 링크된
    /// 코드를 이름으로 고른다).
    pub fn runners(&self) -> impl Iterator<Item = (&Extension, &RunnerDecl)> {
        self.extensions
            .iter()
            .flat_map(|e| e.manifest.contributes.runners.iter().map(move |r| (e, r)))
    }

    /// 언어 id 의 실행기. 여럿이면 먼저 등록된 것이다.
    pub fn runner_for_language(&self, language: &str) -> Option<(&Extension, &RunnerDecl)> {
        self.runners().find(|(_, r)| r.language.name == language)
    }

    pub fn languages(&self) -> impl Iterator<Item = (&Extension, &LanguageDecl)> {
        self.extensions
            .iter()
            .flat_map(|e| e.manifest.contributes.languages.iter().map(move |l| (e, l)))
    }

    /// 언어 기여를 그 파일 위치와 함께. 등록 순서(내장 → 사용자 확장)다.
    pub fn resolved_languages(&self) -> impl Iterator<Item = ResolvedLanguage> + '_ {
        self.languages().map(|(e, l)| {
            let resolve = |p: &PathRef| ResolvedFile {
                root: e.root.clone(),
                path: p.path.clone(),
            };
            ResolvedLanguage {
                extension: e.manifest.id.clone(),
                id: l.id.clone(),
                linguist: l.linguist.clone(),
                builtin_grammar: l.builtin_grammar.as_ref().map(|g| g.name.clone()),
                grammar: l.grammar.as_ref().map(resolve),
                queries: l.queries.as_ref().map(resolve),
            }
        })
    }

    /// Linguist 이름(대소문자 무시)으로 언어 기여 하나. 여럿이면 먼저 등록된 것(내장 → 사용자 확장)이다.
    pub fn language_for_linguist(&self, linguist: &str) -> Option<ResolvedLanguage> {
        self.resolved_languages()
            .find(|l| l.linguist.eq_ignore_ascii_case(linguist))
    }

    /// 읽어 둔 UI 번역. 등록 순서(내장 → 사용자 확장)다.
    pub fn loaded_translations(&self) -> impl Iterator<Item = (&Extension, &LoadedTranslation)> {
        self.extensions
            .iter()
            .flat_map(|e| e.translations.iter().map(move |t| (e, t)))
    }

    pub fn translations(&self) -> impl Iterator<Item = (&Extension, &TranslationDecl)> {
        self.extensions.iter().flat_map(|e| {
            e.manifest
                .contributes
                .translations
                .iter()
                .map(move |t| (e, t))
        })
    }

    /// `dir` 바로 아래 폴더들. 이름순이고 `.` 으로 시작하는 것은 건너뛴다. 폴더가 없으면 사용자 확장이 없는 것이다.
    fn discover(&mut self, dir: &Path) -> Vec<ExtensionRoot> {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
            Err(e) => {
                self.diagnostics.push(Diagnostic {
                    severity: Severity::Warning,
                    file: dir.display().to_string(),
                    pos: None,
                    message: format!("cannot list extensions: {e}"),
                });
                return Vec::new();
            }
        };
        let mut folders: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        folders.sort();
        folders.into_iter().map(ExtensionRoot::Dir).collect()
    }

    fn add(&mut self, engine: &Version, root: ExtensionRoot) {
        let manifest_path = RelPath::parse(MANIFEST).expect("constant path");
        let file = root.display(Some(&manifest_path));
        // 매니페스트도 통째로 읽어 파싱하므로 다른 내용 파일과 같은 상한을 둔다(사용자 확장의 큰 파일이 시작을 붙잡지 않게).
        if let Ok(size) = root.size(&manifest_path)
            && size > MAX_CONTENT_BYTES
        {
            self.push_error(
                &file,
                None,
                format!("is {size} bytes, over the {MAX_CONTENT_BYTES}-byte limit"),
            );
            return;
        }
        let source = match root.read(&manifest_path) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(SourceError::NotFound) => {
                self.diagnostics.push(Diagnostic {
                    severity: Severity::Warning,
                    file: root.display(None),
                    pos: None,
                    message: format!("no {MANIFEST}; the folder is not loaded as an extension"),
                });
                return;
            }
            Err(e) => {
                self.push_error(&file, None, format!("cannot read: {e}"));
                return;
            }
        };
        let (manifest, diagnostics) = parse_manifest(&source, &file);
        self.diagnostics.extend(diagnostics);
        let Some(manifest) = manifest else { return };

        let errors_before = self.error_count();
        if !engine_matches(&manifest.engine, engine) {
            self.push_error(
                &file,
                manifest.engine_pos,
                format!(
                    "requires Pitwall {} (engines.pitwall), this is {engine}",
                    manifest.engine
                ),
            );
        }
        if self.extensions.iter().any(|e| e.manifest.id == manifest.id) {
            self.push_error(
                &file,
                manifest.id_pos,
                format!("extension `{}` is already loaded", manifest.id),
            );
        }
        self.check_files(&root, &file, &manifest);
        self.check_unique_ids(&file, &manifest);
        let themes = self.read_themes(&root, &file, &manifest);
        let translations = self.read_translations(&root, &manifest);
        if self.error_count() == errors_before {
            let mut manifest = manifest;
            if !root.is_builtin() {
                self.drop_grammars(&file, &mut manifest);
                self.drop_language_servers(&file, &mut manifest);
                self.drop_debug_adapters(&file, &mut manifest);
                self.drop_runners(&file, &mut manifest);
            }
            self.extensions.push(Extension {
                manifest,
                root,
                themes,
                translations,
            });
        }
    }

    fn check_files(&mut self, root: &ExtensionRoot, file: &str, manifest: &Manifest) {
        let c = &manifest.contributes;
        // (경로, 종류, 레지스트리나 RPC 가 내용을 읽는가). 읽는 파일만 크기를 본다.
        let mut expected: Vec<(&PathRef, EntryKind, bool)> = Vec::new();
        expected.extend(c.themes.iter().map(|t| (&t.file, EntryKind::File, true)));
        expected.extend(c.keymaps.iter().map(|k| (&k.file, EntryKind::File, true)));
        for language in &c.languages {
            expected.extend(language.grammar.iter().map(|p| (p, EntryKind::File, false)));
            expected.extend(language.queries.iter().map(|p| (p, EntryKind::Dir, false)));
        }
        expected.extend(
            c.translations
                .iter()
                .map(|t| (&t.dir, EntryKind::Dir, false)),
        );
        expected.extend(
            manifest
                .wasm
                .iter()
                .map(|w| (&w.module, EntryKind::File, false)),
        );
        for (path_ref, want, read) in expected {
            let problem = match root.kind(&path_ref.path) {
                Ok(kind) if kind != want => match kind {
                    EntryKind::Dir => "is a folder, expected a file".to_owned(),
                    EntryKind::File => "is a file, expected a folder".to_owned(),
                },
                Ok(_) if !read => continue,
                Ok(_) => match root.size(&path_ref.path) {
                    Ok(size) if size <= MAX_CONTENT_BYTES => continue,
                    Ok(size) => format!("is {size} bytes, over the {MAX_CONTENT_BYTES}-byte limit"),
                    Err(e) => e.to_string(),
                },
                Err(e) => e.to_string(),
            };
            self.push_error(file, path_ref.pos, format!("`{}` {problem}", path_ref.path));
        }
    }

    fn check_unique_ids(&mut self, file: &str, manifest: &Manifest) {
        let c = &manifest.contributes;
        let mut taken = Vec::new();
        let mut check = |kind: &str, id: &str, pos, owner: Option<&str>| {
            if let Some(owner) = owner {
                taken.push((
                    pos,
                    format!("{kind} `{id}` is already provided by `{owner}`"),
                ));
            }
        };
        for t in &c.themes {
            check(
                "theme",
                &t.id,
                t.pos,
                self.theme(&t.id).map(|(e, _)| e.manifest.id.as_str()),
            );
        }
        for k in &c.keymaps {
            let owner = self
                .keymaps()
                .find(|(_, x)| x.id == k.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("keymap", &k.id, k.pos, owner);
        }
        for t in &c.external_tools {
            let owner = self
                .external_tools()
                .find(|(_, x)| x.id == t.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("external tool", &t.id, t.pos, owner);
        }
        for l in &c.languages {
            let owner = self
                .languages()
                .find(|(_, x)| x.id == l.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("language", &l.id, l.pos, owner);
        }
        for s in &c.language_servers {
            let owner = self
                .language_server(&s.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("language server", &s.id, s.pos, owner);
        }
        for a in &c.debug_adapters {
            let owner = self
                .debug_adapter(&a.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("debug adapter", &a.id, a.pos, owner);
        }
        for r in &c.runners {
            let owner = self
                .runners()
                .find(|(_, x)| x.id == r.id)
                .map(|(e, _)| e.manifest.id.as_str());
            check("runner", &r.id, r.pos, owner);
        }
        // 언어 태그는 대소문자를 가리지 않는다(BCP 47) — `KO` 팩이 내장 `ko` 옆에 따로 등록되지 않게. 한 매니페스트 안에서
        // 대소문자만 다른 두 표(`ko` · `KO`)도 겹침이다(TOML 은 둘을 다른 키로 본다).
        for (i, t) in c.translations.iter().enumerate() {
            let owner = self
                .translations()
                .find(|(_, x)| x.locale.eq_ignore_ascii_case(&t.locale))
                .map(|(e, _)| e.manifest.id.as_str())
                .or_else(|| {
                    c.translations[..i]
                        .iter()
                        .any(|x| x.locale.eq_ignore_ascii_case(&t.locale))
                        .then_some(manifest.id.as_str())
                });
            check("translation", &t.locale, t.pos, owner);
        }
        for (pos, message) in taken {
            self.push_error(file, pos, message);
        }
    }

    fn read_themes(
        &mut self,
        root: &ExtensionRoot,
        file: &str,
        manifest: &Manifest,
    ) -> Vec<LoadedTheme> {
        let mut out = Vec::new();
        for decl in &manifest.contributes.themes {
            // 없는 파일은 check_files 가 이미 오류로 남겼다.
            let Ok(bytes) = root.read(&decl.file.path) else {
                continue;
            };
            match parse_theme_file(&bytes, &decl.id) {
                Ok(theme) => out.push(theme),
                Err(e) => self.push_error(
                    file,
                    decl.file.pos,
                    format!("theme file `{}`: {e}", decl.file.path),
                ),
            }
        }
        out
    }

    /// 언어 폴더 바로 아래의 `.ftl` 파일을 읽어 Fluent 문법을 검사한다(다른 파일 · 하위 폴더는 보지 않는다). 오류는 그 `.ftl`
    /// 파일의 줄 · 열로 남기고 확장 전체를 거절한다 — 잘못된 번역이 앱을 멈추지 않고 그 확장만 빠진다. 한 언어 안에서 같은
    /// 메시지 id 를 두 파일이 정의해도 오류다(어느 쪽이 이길지 파일 이름에 기대게 된다).
    fn read_translations(
        &mut self,
        root: &ExtensionRoot,
        manifest: &Manifest,
    ) -> Vec<LoadedTranslation> {
        let manifest_file = root.display(Some(&RelPath::parse(MANIFEST).expect("constant path")));
        let mut out = Vec::new();
        for decl in &manifest.contributes.translations {
            // 없는 폴더는 check_files 가 이미 오류로 남겼다.
            let Ok(paths) = root.files_in(&decl.dir.path) else {
                continue;
            };
            let paths: Vec<RelPath> = paths
                .into_iter()
                .filter(|p| p.as_str().ends_with(".ftl"))
                .collect();
            if paths.is_empty() {
                self.push_error(
                    &manifest_file,
                    decl.dir.pos,
                    format!(
                        "translation `{}`: `{}` has no .ftl files",
                        decl.locale, decl.dir.path
                    ),
                );
                continue;
            }
            let mut files = Vec::new();
            let mut defined: Vec<(String, String)> = Vec::new();
            for path in paths {
                let display = root.display(Some(&path));
                let source = match read_text(root, &path) {
                    Ok(source) => source,
                    Err(e) => {
                        self.push_error(&display, None, e);
                        continue;
                    }
                };
                match fluent_ids(&source) {
                    Ok(ids) => {
                        for id in ids {
                            if let Some((_, first)) = defined.iter().find(|(x, _)| *x == id) {
                                let message =
                                    format!("message `{id}` is already defined in {first}");
                                self.push_error(&display, None, message);
                            } else {
                                defined.push((id, display.clone()));
                            }
                        }
                    }
                    Err(errors) => {
                        for (pos, message) in errors {
                            self.push_error(&display, Some(pos_at(&source, pos)), message);
                        }
                        continue;
                    }
                }
                let name = path
                    .as_str()
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .to_owned();
                files.push(TranslationFile {
                    display,
                    name,
                    source,
                });
            }
            out.push(LoadedTranslation {
                locale: decl.locale.clone(),
                files,
            });
        }
        out
    }

    /// 내장이 아닌 확장의 문법(WASM · 내장 문법 이름) · 쿼리는 등록하지 않는다(언어 이름 · 확장자 · 주석 기호는 받는다). 문법
    /// WASM 의 실행 시간에 상한을 걸 수 없어서다 — `docs/design/07-extensibility.md` 「문법 WASM 의 신뢰 경계」.
    fn drop_grammars(&mut self, file: &str, manifest: &mut Manifest) {
        for language in &mut manifest.contributes.languages {
            let builtin = language.builtin_grammar.take();
            let grammar = language.grammar.take();
            let queries = language.queries.take();
            let Some(pos) = builtin
                .map(|g| g.pos)
                .or(grammar.or(queries).map(|p| p.pos))
                .map(|pos| pos.or(language.pos))
            else {
                continue;
            };
            self.diagnostics.push(Diagnostic {
                severity: Severity::Warning,
                file: file.to_owned(),
                pos,
                message: format!(
                    "language `{}`: grammars are loaded only from built-in extensions for now; it has no syntax highlighting",
                    language.id
                ),
            });
        }
    }

    /// 내장이 아닌 확장의 언어 서버 정의는 등록하지 않는다(경고를 남긴다) — 외부 확장이 아무 실행 파일을 이름으로 골라 띄우게
    /// 하지 않는다. 외부 확장의 실행 권한은 설치 흐름(07 「배포 · 설치」 · M8)과 함께 정한다(`docs/design/15-m4-plan.md` M4-02).
    fn drop_language_servers(&mut self, file: &str, manifest: &mut Manifest) {
        for server in std::mem::take(&mut manifest.contributes.language_servers) {
            self.diagnostics.push(Diagnostic {
                severity: Severity::Warning,
                file: file.to_owned(),
                pos: server.pos,
                message: format!(
                    "language server `{}`: language servers are loaded only from built-in extensions for now; it is not registered",
                    server.id
                ),
            });
        }
    }

    /// 내장이 아닌 확장의 디버그 어댑터 정의도 등록하지 않는다(언어 서버와 같은 까닭 — 아무 실행 파일을 이름으로 골라 띄우게
    /// 하지 않는다. 외부 확장의 어댑터는 M8 · v1.x — 17-m6-plan.md 「3」).
    fn drop_debug_adapters(&mut self, file: &str, manifest: &mut Manifest) {
        for adapter in std::mem::take(&mut manifest.contributes.debug_adapters) {
            self.diagnostics.push(Diagnostic {
                severity: Severity::Warning,
                file: file.to_owned(),
                pos: adapter.pos,
                message: format!(
                    "debug adapter `{}`: debug adapters are loaded only from built-in extensions for now; it is not registered",
                    adapter.id
                ),
            });
        }
    }

    /// 내장이 아닌 확장의 실행기 기여도 등록하지 않는다(19-v1-plan 「판정 필요」 Q3 ① — 실행기는 앱에 링크된 코드를 고르므로 외부 확장이
    /// 그 코드를 다른 언어에 걸게 하지 않는다. 외부 확장의 실행기는 M8 의 L2 WASM 으로).
    fn drop_runners(&mut self, file: &str, manifest: &mut Manifest) {
        for runner in std::mem::take(&mut manifest.contributes.runners) {
            self.diagnostics.push(Diagnostic {
                severity: Severity::Warning,
                file: file.to_owned(),
                pos: runner.pos,
                message: format!(
                    "runner `{}`: runners are loaded only from built-in extensions for now; it is not registered",
                    runner.id
                ),
            });
        }
    }

    /// 실행기가 가리키는 언어가 등록돼 있는지 모두 읽은 뒤에 본다. 없으면 경고하고 그 실행기를 뺀다.
    fn check_runner_languages(&mut self) {
        let known: Vec<String> = self.languages().map(|(_, l)| l.id.clone()).collect();
        let mut warnings = Vec::new();
        for extension in &mut self.extensions {
            let file = extension
                .root
                .display(Some(&RelPath::parse(MANIFEST).expect("constant path")));
            extension.manifest.contributes.runners.retain(|runner| {
                let found = known.contains(&runner.language.name);
                if !found {
                    warnings.push(Diagnostic {
                        severity: Severity::Warning,
                        file: file.clone(),
                        pos: runner.language.pos,
                        message: format!(
                            "runner `{}`: language `{}` is not provided by any extension; the runner is not registered",
                            runner.id, runner.language.name
                        ),
                    });
                }
                found
            });
        }
        self.diagnostics.extend(warnings);
    }

    /// 디버그 어댑터가 가리키는 언어 · 언어 서버(`start.lsp`)가 등록돼 있는지 모두 읽은 뒤에 본다. 없는 언어는 경고하고 그
    /// 어댑터의 목록에서 뺀다. 없는 언어 서버는 경고만 한다 — 그 어댑터는 시작할 때 「언어 서버가 떠 있지 않다」 로 거절된다.
    fn check_adapter_references(&mut self) {
        let known: Vec<String> = self.languages().map(|(_, l)| l.id.clone()).collect();
        let servers: Vec<String> = self.language_servers().map(|(_, s)| s.id.clone()).collect();
        let mut warnings = Vec::new();
        for extension in &mut self.extensions {
            let file = extension
                .root
                .display(Some(&RelPath::parse(MANIFEST).expect("constant path")));
            for adapter in &mut extension.manifest.contributes.debug_adapters {
                adapter.languages.retain(|language| {
                    let found = known.contains(&language.name);
                    if !found {
                        warnings.push(Diagnostic {
                            severity: Severity::Warning,
                            file: file.clone(),
                            pos: language.pos,
                            message: format!(
                                "debug adapter `{}`: language `{}` is not provided by any extension; the adapter is not used for it",
                                adapter.id, language.name
                            ),
                        });
                    }
                    found
                });
                if let Some(start) = &adapter.start
                    && !servers.contains(&start.lsp.name)
                {
                    warnings.push(Diagnostic {
                        severity: Severity::Warning,
                        file: file.clone(),
                        pos: start.lsp.pos,
                        message: format!(
                            "debug adapter `{}`: language server `{}` is not provided by any extension; the adapter cannot start",
                            adapter.id, start.lsp.name
                        ),
                    });
                }
            }
        }
        self.diagnostics.extend(warnings);
    }

    /// 언어 서버가 가리키는 언어가 등록돼 있는지 모두 읽은 뒤에 본다(다른 확장의 언어를 가리킬 수 있다). 없는 언어는 경고하고
    /// 그 서버의 목록에서 뺀다 — 그 언어의 문서에는 서버가 붙지 않는다.
    fn check_server_languages(&mut self) {
        let known: Vec<String> = self.languages().map(|(_, l)| l.id.clone()).collect();
        let mut warnings = Vec::new();
        for extension in &mut self.extensions {
            let file = extension
                .root
                .display(Some(&RelPath::parse(MANIFEST).expect("constant path")));
            for server in &mut extension.manifest.contributes.language_servers {
                server.languages.retain(|language| {
                    let found = known.contains(&language.name);
                    if !found {
                        warnings.push(Diagnostic {
                            severity: Severity::Warning,
                            file: file.clone(),
                            pos: language.pos,
                            message: format!(
                                "language server `{}`: language `{}` is not provided by any extension; the server is not used for it",
                                server.id, language.name
                            ),
                        });
                    }
                    found
                });
            }
        }
        self.diagnostics.extend(warnings);
    }

    fn push_error(&mut self, file: &str, pos: Option<Pos>, message: String) {
        self.diagnostics.push(Diagnostic {
            severity: Severity::Error,
            file: file.to_owned(),
            pos,
            message,
        });
    }

    fn error_count(&self) -> usize {
        self.diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Error)
            .count()
    }
}

/// 크기 상한([`MAX_CONTENT_BYTES`])을 넘지 않는 UTF-8 텍스트 파일.
fn read_text(root: &ExtensionRoot, path: &RelPath) -> Result<String, String> {
    let size = root.size(path).map_err(|e| e.to_string())?;
    if size > MAX_CONTENT_BYTES {
        return Err(format!(
            "{size} bytes, over the {MAX_CONTENT_BYTES}-byte limit"
        ));
    }
    let bytes = root.read(path).map_err(|e| e.to_string())?;
    String::from_utf8(bytes.into_owned()).map_err(|_| "not UTF-8".to_owned())
}

/// Fluent 리소스가 정의한 메시지 · 용어 id(용어는 `-` 를 붙인다). 문법 오류가 있으면 (바이트 위치, 설명) 목록.
fn fluent_ids(source: &str) -> Result<Vec<String>, Vec<(usize, String)>> {
    use fluent_syntax::ast::Entry;
    match fluent_syntax::parser::parse(source) {
        Ok(resource) => Ok(resource
            .body
            .iter()
            .filter_map(|entry| match entry {
                Entry::Message(m) => Some(m.id.name.to_owned()),
                Entry::Term(t) => Some(format!("-{}", t.id.name)),
                _ => None,
            })
            .collect()),
        Err((_, errors)) => Err(errors
            .into_iter()
            .map(|e| (e.pos.start, format!("invalid Fluent: {}", e.kind)))
            .collect()),
    }
}

/// 바이트 위치의 줄 · 열(1부터, 열은 글자 수).
fn pos_at(source: &str, offset: usize) -> Pos {
    let mut end = offset.min(source.len());
    while !source.is_char_boundary(end) {
        end -= 1;
    }
    let before = &source[..end];
    let line = before.matches('\n').count() + 1;
    let column = before
        .rsplit('\n')
        .next()
        .unwrap_or_default()
        .chars()
        .count()
        + 1;
    Pos {
        line: u32::try_from(line).unwrap_or(u32::MAX),
        column: u32::try_from(column).unwrap_or(u32::MAX),
    }
}

/// 테마 파일의 겉모양만 본다: `id`(= 기여 이름) · `label` · `variants` 에 light · dark 중 하나 이상이 객체로.
fn parse_theme_file(bytes: &[u8], id: &str) -> Result<LoadedTheme, String> {
    let content: Value = serde_json::from_slice(bytes).map_err(|e| format!("invalid JSON: {e}"))?;
    let file_id = content.get("id").and_then(Value::as_str);
    if file_id != Some(id) {
        return Err(format!(
            "`id` must be `{id}` (the contribution name), found {file_id:?}"
        ));
    }
    let label = content
        .get("label")
        .and_then(Value::as_str)
        .ok_or("`label` must be a string")?
        .to_owned();
    let variants = content
        .get("variants")
        .and_then(Value::as_object)
        .ok_or("`variants` must be an object")?;
    let mut appearances = Vec::new();
    for appearance in Appearance::ALL {
        match variants.get(appearance.key()) {
            None => {}
            Some(Value::Object(_)) => appearances.push(appearance),
            Some(_) => return Err(format!("`variants.{}` must be an object", appearance.key())),
        }
    }
    if appearances.is_empty() {
        return Err("`variants` needs `light`, `dark` or both".to_owned());
    }
    Ok(LoadedTheme {
        id: id.to_owned(),
        label,
        appearances,
        content,
    })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn engine() -> Version {
        Version::new(1, 2, 0)
    }

    /// `files` 를 임시 폴더에 쓴 확장 하나.
    fn ext(dir: &Path, folder: &str, files: &[(&str, &str)]) -> ExtensionRoot {
        let root = dir.join(folder);
        for (path, content) in files {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }
        ExtensionRoot::Dir(root)
    }

    /// 진단에 나오는 파일 경로: 확장 폴더 + 매니페스트의 상대 경로([`ExtensionRoot::display`] 와 같은 꼴). Windows 에서는
    /// 확장 폴더 뒤만 `\` 이고 상대 경로 안은 `/` 다 — `dir.join("x/a/b")` 로 쓰면 `x` 뒤 구분자가 달라진다.
    fn shown(dir: &Path, folder: &str, rel: &str) -> PathBuf {
        dir.join(folder).join(rel)
    }

    fn manifest(id: &str, engine: &str, body: &str) -> String {
        format!(
            "id = \"{id}\"\nname = \"N\"\nversion = \"1.0.0\"\nengines = {{ pitwall = \"{engine}\" }}\n{body}"
        )
    }

    const DARK_ONLY: &str =
        r##"{"id": "dusk", "label": "Dusk", "variants": {"dark": {"ui.background": "#000"}}}"##;

    fn messages(registry: &Registry) -> Vec<String> {
        registry
            .diagnostics()
            .iter()
            .map(ToString::to_string)
            .collect()
    }

    #[test]
    fn loads_a_single_variant_theme_and_reports_its_appearance() {
        let dir = tempfile::tempdir().unwrap();
        let root = ext(
            dir.path(),
            "dusk",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.dusk",
                        ">=1.0",
                        "[contributes.themes.dusk]\nfile = \"themes/dusk.json\"\n",
                    ),
                ),
                ("themes/dusk.json", DARK_ONLY),
            ],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert_eq!(messages(&registry), Vec::<String>::new());
        let (extension, theme) = registry.theme("dusk").unwrap();
        assert_eq!(extension.manifest.id, "dev.example.dusk");
        assert_eq!(theme.appearances, [Appearance::Dark]);
        assert_eq!(theme.label, "Dusk");
    }

    const KO_PACK: &str = "[contributes.translations.ko-kp]\ndir = \"i18n/ko-kp\"\n";

    #[test]
    fn loads_translation_files_in_name_order_and_skips_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = ext(
            dir.path(),
            "pack",
            &[
                (
                    "extension.toml",
                    &manifest("dev.example.pack", "*", KO_PACK),
                ),
                ("i18n/ko-kp/b.ftl", "b = 나\n"),
                ("i18n/ko-kp/a.ftl", "a = 가\n-brand = 핏월\n"),
                ("i18n/ko-kp/README.md", "not fluent"),
                ("i18n/ko-kp/nested/c.ftl", "c = 다\n"),
            ],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert_eq!(messages(&registry), Vec::<String>::new());
        let (extension, translation) = registry.loaded_translations().next().unwrap();
        assert_eq!(extension.manifest.id, "dev.example.pack");
        assert_eq!(translation.locale, "ko-kp");
        let names: Vec<&str> = translation.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["a.ftl", "b.ftl"]);
        assert_eq!(translation.files[1].source, "b = 나\n");
    }

    /// 잘못된 .ftl 은 그 파일의 줄 · 열로 오류가 나고 그 확장만 빠진다 — 다른 확장과 앱은 그대로다.
    #[test]
    fn a_broken_ftl_file_rejects_only_its_extension() {
        let dir = tempfile::tempdir().unwrap();
        let broken = ext(
            dir.path(),
            "broken",
            &[
                (
                    "extension.toml",
                    &manifest("dev.example.broken", "*", KO_PACK),
                ),
                ("i18n/ko-kp/app.ftl", "ok = 좋다\n한글키 = 값\n"),
            ],
        );
        let fine = ext(
            dir.path(),
            "fine",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.fine",
                        "*",
                        "[contributes.translations.fr]\ndir = \"fr\"\n",
                    ),
                ),
                ("fr/app.ftl", "ok = bien\n"),
            ],
        );
        let registry = Registry::from_roots(&engine(), [broken, fine]);
        let ids: Vec<&str> = registry
            .extensions()
            .iter()
            .map(|e| e.manifest.id.as_str())
            .collect();
        assert_eq!(ids, ["dev.example.fine"]);
        let file = shown(dir.path(), "broken", "i18n/ko-kp/app.ftl");
        let messages = messages(&registry);
        assert_eq!(messages.len(), 1, "{messages:?}");
        assert!(
            messages[0].starts_with(&format!("{}:2:1: error: invalid Fluent: ", file.display())),
            "{messages:?}"
        );
    }

    #[test]
    fn rejects_a_message_defined_twice_in_one_language_and_an_empty_language_folder() {
        let dir = tempfile::tempdir().unwrap();
        let twice = ext(
            dir.path(),
            "twice",
            &[
                (
                    "extension.toml",
                    &manifest("dev.example.twice", "*", KO_PACK),
                ),
                ("i18n/ko-kp/a.ftl", "same = 하나\n"),
                ("i18n/ko-kp/b.ftl", "same = 둘\n"),
            ],
        );
        let empty = ext(
            dir.path(),
            "empty",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.empty",
                        "*",
                        "[contributes.translations.fr]\ndir = \"fr\"\n",
                    ),
                ),
                ("fr/notes.txt", ""),
            ],
        );
        let registry = Registry::from_roots(&engine(), [twice, empty]);
        assert!(registry.extensions().is_empty());
        let a = shown(dir.path(), "twice", "i18n/ko-kp/a.ftl");
        let b = shown(dir.path(), "twice", "i18n/ko-kp/b.ftl");
        let manifest_file = shown(dir.path(), "empty", "extension.toml");
        assert_eq!(
            messages(&registry),
            [
                format!(
                    "{}: error: message `same` is already defined in {}",
                    b.display(),
                    a.display()
                ),
                format!(
                    "{}:6:7: error: translation `fr`: `fr` has no .ftl files",
                    manifest_file.display()
                ),
            ]
        );
    }

    /// 대소문자만 다른 언어 태그도 같은 언어다 — 내장 `ko` 옆의 `KO` 팩, 한 매니페스트 안의 `fr` · `FR` 은 거절된다.
    #[test]
    fn language_tags_collide_regardless_of_case() {
        let dir = tempfile::tempdir().unwrap();
        let upper = ext(
            dir.path(),
            "upper",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.upper",
                        "*",
                        "[contributes.translations.KO]\ndir = \"ko\"\n",
                    ),
                ),
                ("ko/app.ftl", "menu-file = 대문자파일\n"),
            ],
        );
        let twice = ext(
            dir.path(),
            "twice",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.twice",
                        "*",
                        "[contributes.translations.fr]\ndir = \"fr\"\n\n[contributes.translations.FR]\ndir = \"fr\"\n",
                    ),
                ),
                ("fr/app.ftl", "menu-file = Fichier\n"),
            ],
        );
        let mut roots = builtin::roots();
        roots.extend([upper, twice]);
        let registry = Registry::from_roots(&engine(), roots);
        let locales: Vec<&str> = registry
            .loaded_translations()
            .map(|(_, t)| t.locale.as_str())
            .collect();
        assert_eq!(locales, ["en", "ko"]);
        let messages = messages(&registry);
        assert!(
            messages.iter().any(|m| m.ends_with(
                "error: translation `KO` is already provided by `dev.pitwall.i18n-default`"
            )),
            "{messages:?}"
        );
        assert!(
            messages.iter().any(|m| m
                .ends_with("error: translation `FR` is already provided by `dev.example.twice`")),
            "{messages:?}"
        );
    }

    /// 내장과 같은 언어 태그를 가진 언어 팩은 거절된다(07 「레지스트리」 표 「겹침」 행) — 먼저 등록된 내장이 이긴다.
    #[test]
    fn a_language_pack_cannot_replace_a_builtin_language() {
        let dir = tempfile::tempdir().unwrap();
        let pack = ext(
            dir.path(),
            "ko",
            &[
                (
                    "extension.toml",
                    &manifest(
                        "dev.example.ko",
                        "*",
                        "[contributes.translations.ko]\ndir = \"ko\"\n",
                    ),
                ),
                ("ko/app.ftl", "language-name = 가짜\n"),
            ],
        );
        let mut roots = builtin::roots();
        roots.push(pack);
        let registry = Registry::from_roots(&engine(), roots);
        let owner: Vec<&str> = registry
            .loaded_translations()
            .filter(|(_, t)| t.locale == "ko")
            .map(|(e, _)| e.manifest.id.as_str())
            .collect();
        assert_eq!(owner, ["dev.pitwall.i18n-default"]);
        let messages = messages(&registry);
        assert!(
            messages.iter().any(|m| m.ends_with(
                "error: translation `ko` is already provided by `dev.pitwall.i18n-default`"
            )),
            "{messages:?}"
        );
    }

    #[test]
    fn rejects_an_extension_for_another_pitwall_version() {
        let dir = tempfile::tempdir().unwrap();
        let root = ext(
            dir.path(),
            "next",
            &[("extension.toml", &manifest("dev.example.next", ">=2.0", ""))],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert!(registry.extensions().is_empty());
        let file = shown(dir.path(), "next", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}:4:23: error: requires Pitwall >=2.0 (engines.pitwall), this is 1.2.0",
                file.display()
            )]
        );
    }

    fn preview() -> Version {
        Version::parse("1.0.0-preview.1").unwrap()
    }

    /// 앱 판이 preview 여도 내장 확장(`engines.pitwall = "*"`)이 모두 올라온다 — 개발 판 `0.0.0` 때와 같은 수다.
    #[test]
    fn a_preview_app_loads_every_builtin_extension() {
        let load = |engine: Version| {
            Registry::load(&LoadOptions {
                engine,
                user_dir: None,
            })
        };
        let dev = load(Version::new(0, 0, 0));
        let preview = load(preview());
        assert!(!dev.extensions().is_empty());
        assert_eq!(messages(&preview), messages(&dev));
        assert_eq!(preview.extensions().len(), dev.extensions().len());
    }

    /// 이 빌드의 실제 판(`CARGO_PKG_VERSION` — 워크스페이스 판, 앱 · Relay 가 [`LoadOptions::engine`] 에 넘기는 값)으로도 내장 확장이
    /// 모두 올라온다. 판을 preview 로 올린 커밋에서 이 시험이 그 판을 본다.
    #[test]
    fn this_builds_version_loads_every_builtin_extension() {
        let load = |engine: Version| {
            Registry::load(&LoadOptions {
                engine,
                user_dir: None,
            })
        };
        let built = load(Version::parse(env!("CARGO_PKG_VERSION")).unwrap());
        let dev = load(Version::new(0, 0, 0));
        assert_eq!(messages(&built), messages(&dev));
        assert_eq!(built.extensions().len(), dev.extensions().len());
    }

    /// 사용자 확장의 범위도 preview 앱 판의 `major.minor.patch` 로 맞춘다 — `">=1.0"` 은 `1.0.0-preview.1` 에서 맞고,
    /// `">=1.1"` 은 여전히 거절한다.
    #[test]
    fn a_preview_app_matches_user_ranges_by_its_release_version() {
        let dir = tempfile::tempdir().unwrap();
        let ok = ext(
            dir.path(),
            "ok",
            &[("extension.toml", &manifest("dev.example.ok", ">=1.0", ""))],
        );
        let next = ext(
            dir.path(),
            "next",
            &[("extension.toml", &manifest("dev.example.next", ">=1.1", ""))],
        );
        let registry = Registry::from_roots(&preview(), [ok, next]);
        let ids: Vec<&str> = registry
            .extensions()
            .iter()
            .map(|e| e.manifest.id.as_str())
            .collect();
        assert_eq!(ids, ["dev.example.ok"]);
        let file = shown(dir.path(), "next", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}:4:23: error: requires Pitwall >=1.1 (engines.pitwall), this is 1.0.0-preview.1",
                file.display()
            )]
        );
    }

    /// 범위가 prerelease 비교자를 쓰면 앱 판의 prerelease 를 떼지 않고 semver 그대로 본다 — preview.2 를 요구하는 범위는
    /// preview.1 을 거절하고, preview.1 을 정확히 · 「preview 에서만」 고른 범위는 preview.1 을 받는다.
    #[test]
    fn a_preview_app_honors_prerelease_comparators_in_user_ranges() {
        let preview = preview();
        let wrong: Vec<&str> = [
            (">=1.0.0-preview.2", false),
            ("^1.0.0-preview.2", false),
            ("=1.0.0-preview.1", true),
            ("<1.0.0-preview.2", true),
            (">=1.0.0-preview.1, <1.0.0", true),
        ]
        .into_iter()
        .filter(|(range, expected)| {
            engine_matches(&VersionReq::parse(range).unwrap(), &preview) != *expected
        })
        .map(|(range, _)| range)
        .collect();
        assert_eq!(
            wrong,
            Vec::<&str>::new(),
            "ranges judged wrong against {preview}"
        );
    }

    #[test]
    fn accepts_an_extension_whose_range_covers_this_version() {
        let dir = tempfile::tempdir().unwrap();
        let root = ext(
            dir.path(),
            "ok",
            &[(
                "extension.toml",
                &manifest("dev.example.ok", ">=1.0, <2", ""),
            )],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert_eq!(messages(&registry), Vec::<String>::new());
        assert_eq!(registry.extensions().len(), 1);
    }

    #[test]
    fn rejects_missing_files_and_wrong_kinds_with_the_manifest_position() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.keymaps.vim]\nkind = \"bindings\"\nfile = \"keymaps/vim.toml\"\n\n[contributes.translations.ko]\ndir = \"i18n/ko.ftl\"\n";
        let root = ext(
            dir.path(),
            "broken",
            &[
                ("extension.toml", &manifest("dev.example.broken", "*", body)),
                ("i18n/ko.ftl", ""),
            ],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert!(registry.extensions().is_empty());
        let file = shown(dir.path(), "broken", "extension.toml")
            .display()
            .to_string();
        assert_eq!(
            messages(&registry),
            [
                format!("{file}:7:8: error: `keymaps/vim.toml` not found"),
                format!("{file}:10:7: error: `i18n/ko.ftl` is a file, expected a folder"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_theme_reached_through_a_symlink_out_of_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("elsewhere")).unwrap();
        fs::write(dir.path().join("elsewhere/dusk.json"), DARK_ONLY).unwrap();
        let root = ext(
            dir.path(),
            "sneaky",
            &[(
                "extension.toml",
                &manifest(
                    "dev.example.sneaky",
                    "*",
                    "[contributes.themes.dusk]\nfile = \"themes/dusk.json\"\n",
                ),
            )],
        );
        std::os::unix::fs::symlink(
            dir.path().join("elsewhere"),
            dir.path().join("sneaky/themes"),
        )
        .unwrap();
        let registry = Registry::from_roots(&engine(), [root]);
        assert!(registry.extensions().is_empty());
        assert!(
            messages(&registry)[0]
                .ends_with("error: `themes/dusk.json` resolves outside the extension folder"),
            "{:?}",
            messages(&registry)
        );
    }

    #[test]
    fn keeps_the_first_extension_when_ids_collide() {
        let dir = tempfile::tempdir().unwrap();
        let theme = "[contributes.themes.dusk]\nfile = \"dusk.json\"\n";
        let first = ext(
            dir.path(),
            "a",
            &[
                ("extension.toml", &manifest("dev.example.a", "*", theme)),
                ("dusk.json", DARK_ONLY),
            ],
        );
        let same_id = ext(
            dir.path(),
            "b",
            &[("extension.toml", &manifest("dev.example.a", "*", ""))],
        );
        let same_theme = ext(
            dir.path(),
            "c",
            &[
                ("extension.toml", &manifest("dev.example.c", "*", theme)),
                ("dusk.json", DARK_ONLY),
            ],
        );
        let registry = Registry::from_roots(&engine(), [first, same_id, same_theme]);
        let ids: Vec<&str> = registry
            .extensions()
            .iter()
            .map(|e| e.manifest.id.as_str())
            .collect();
        assert_eq!(ids, ["dev.example.a"]);
        let messages = messages(&registry);
        assert!(
            messages[0].ends_with("1:6: error: extension `dev.example.a` is already loaded"),
            "{messages:?}"
        );
        assert!(
            messages[1]
                .ends_with("5:21: error: theme `dusk` is already provided by `dev.example.a`"),
            "{messages:?}"
        );
    }

    /// 사용자 확장의 언어 기여는 받되 문법(WASM · 내장 문법 이름) · 쿼리는 등록하지 않는다(경고를 남긴다). 내장 확장의 문법은
    /// 그대로다.
    #[test]
    fn a_user_extension_language_is_registered_without_its_grammar() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.languages.ruby]\nlinguist = \"Ruby\"\nextensions = [\".rb\"]\n\
                    grammar = \"grammars/ruby.wasm\"\nqueries = \"queries/ruby\"\n\n\
                    [contributes.languages.conf]\nlinguist = \"Conf\"\nbuiltin_grammar = \"toml\"\n\
                    queries = \"queries/ruby\"\n\n\
                    [contributes.languages.plain]\nlinguist = \"Plain\"\n";
        let user = ext(
            dir.path(),
            "ruby",
            &[
                ("extension.toml", &manifest("dev.example.ruby", "*", body)),
                ("grammars/ruby.wasm", "\0asm"),
                ("queries/ruby/highlights.scm", ""),
            ],
        );
        let mut roots = builtin::roots();
        roots.push(user);
        let registry = Registry::from_roots(&engine(), roots);
        let ruby = registry.language_for_linguist("Ruby").unwrap();
        assert_eq!(ruby.extension, "dev.example.ruby");
        assert_eq!((ruby.grammar, ruby.queries), (None, None));
        let conf = registry.language_for_linguist("Conf").unwrap();
        assert_eq!((conf.builtin_grammar, conf.queries), (None, None));
        let messages = messages(&registry);
        assert_eq!(messages.len(), 2, "{messages:?}");
        let warning = |language: &str| {
            format!(
                "warning: language `{language}`: grammars are loaded only from built-in extensions for now; it has no syntax highlighting"
            )
        };
        assert!(
            messages[0].ends_with(&format!("8:11: {}", warning("ruby"))),
            "{messages:?}"
        );
        assert!(
            messages[1].ends_with(&format!("13:19: {}", warning("conf"))),
            "{messages:?}"
        );
        assert!(
            registry
                .language_for_linguist("Rust")
                .unwrap()
                .builtin_grammar
                .is_some()
        );
    }

    /// 키맵 · 외부 도구 · 언어 · UI 번역도 먼저 등록된 것을 지킨다. 각 겹침은 그 기여 하나만 겹치는 확장으로 따로 본다.
    #[test]
    fn keeps_the_first_keymap_tool_language_and_translation() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.keymaps.vim]\nkind = \"bindings\"\nfile = \"vim.toml\"\n\n\
                    [contributes.external_tools.zed]\nlabel = \"Zed\"\ncommand = [\"zed\", \"{project_root}\"]\n\n\
                    [contributes.languages.kotlin]\nlinguist = \"Kotlin\"\n\n\
                    [contributes.translations.ko]\ndir = \"i18n/ko\"\n";
        let first = ext(
            dir.path(),
            "a",
            &[
                ("extension.toml", &manifest("dev.example.a", "*", body)),
                ("vim.toml", ""),
                ("i18n/ko/main.ftl", ""),
            ],
        );
        let cases = [
            (
                "keymap",
                "[contributes.keymaps.vim]\nkind = \"base\"\nfile = \"vim.toml\"\n",
            ),
            (
                "external tool",
                "[contributes.external_tools.zed]\nlabel = \"Z\"\ncommand = [\"z\"]\n",
            ),
            (
                "language",
                "[contributes.languages.kotlin]\nlinguist = \"Kotlin\"\n",
            ),
            (
                "translation",
                "[contributes.translations.ko]\ndir = \"i18n/ko\"\n",
            ),
        ];
        let mut roots = vec![first];
        for (i, (_, body)) in cases.iter().enumerate() {
            roots.push(ext(
                dir.path(),
                &format!("b{i}"),
                &[
                    (
                        "extension.toml",
                        &manifest(&format!("dev.example.b{i}"), "*", body),
                    ),
                    ("vim.toml", ""),
                    ("i18n/ko/main.ftl", ""),
                ],
            ));
        }
        let registry = Registry::from_roots(&engine(), roots);
        let ids: Vec<&str> = registry
            .extensions()
            .iter()
            .map(|e| e.manifest.id.as_str())
            .collect();
        assert_eq!(ids, ["dev.example.a"]);
        let messages = messages(&registry);
        assert_eq!(messages.len(), cases.len(), "{messages:?}");
        for ((kind, _), message) in cases.iter().zip(&messages) {
            assert!(
                message.contains(&format!("error: {kind} `"))
                    && message.ends_with("is already provided by `dev.example.a`"),
                "{message}"
            );
        }
    }

    const ADAPTER: &str = "[contributes.debug_adapters.my-dap]\nlanguages = [\"rust\", \"nope\"]\nstart = { lsp = \"no-ls\", command = \"c\" }\nattach = {}\n";

    /// 사용자 확장의 디버그 어댑터 정의도 경고와 함께 등록하지 않는다(17-m6-plan.md M6-16 — 언어 서버와 같다).
    #[test]
    fn a_user_extension_debug_adapter_is_not_registered() {
        let dir = tempfile::tempdir().unwrap();
        let user = ext(
            dir.path(),
            "dap",
            &[("extension.toml", &manifest("dev.example.dap", "*", ADAPTER))],
        );
        let mut roots = builtin::roots();
        roots.push(user);
        let registry = Registry::from_roots(&engine(), roots);
        assert!(registry.debug_adapter("my-dap").is_none());
        assert!(
            registry
                .extensions()
                .iter()
                .any(|e| e.manifest.id == "dev.example.dap")
        );
        let file = shown(dir.path(), "dap", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}:5:29: warning: debug adapter `my-dap`: debug adapters are loaded only from built-in extensions for now; it is not registered",
                file.display()
            )]
        );
    }

    /// 등록된 어댑터의 없는 언어는 경고하고 빼고, 없는 언어 서버(`start.lsp`)는 경고만 한다. 내장 확장에는 아직 어댑터가 없어
    /// (M6-19 가 더한다) 등록된 확장의 정의에 직접 넣고 본다.
    #[test]
    fn adapter_languages_and_start_servers_are_checked_after_loading() {
        let (parsed, diagnostics) = parse_manifest(
            &manifest("dev.example.dap", "*", ADAPTER),
            "/x/extension.toml",
        );
        assert_eq!(diagnostics, vec![]);
        let decl = parsed.unwrap().contributes.debug_adapters.remove(0);
        let mut registry = Registry::from_roots(&engine(), builtin::roots());
        let before = registry.diagnostics.len();
        registry.extensions[0]
            .manifest
            .contributes
            .debug_adapters
            .push(decl);
        registry.check_adapter_references();
        let (_, adapter) = registry.debug_adapter("my-dap").unwrap();
        let languages: Vec<&str> = adapter.languages.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(languages, ["rust"]);
        let messages: Vec<String> = registry.diagnostics[before..]
            .iter()
            .map(|d| d.message.clone())
            .collect();
        assert_eq!(
            messages,
            [
                "debug adapter `my-dap`: language `nope` is not provided by any extension; the adapter is not used for it",
                "debug adapter `my-dap`: language server `no-ls` is not provided by any extension; the adapter cannot start",
            ]
        );
    }

    const SERVER: &str =
        "[contributes.language_servers.my-ls]\nlanguages = [\"rust\"]\ncommand = \"my-ls\"\n";

    /// 사용자 확장의 언어 서버 정의는 경고와 함께 등록하지 않는다 — 확장의 다른 기여는 그대로 받는다.
    #[test]
    fn a_user_extension_language_server_is_not_registered() {
        let dir = tempfile::tempdir().unwrap();
        let body = format!("{SERVER}\n[contributes.languages.plain]\nlinguist = \"Plain\"\n");
        let user = ext(
            dir.path(),
            "ls",
            &[("extension.toml", &manifest("dev.example.ls", "*", &body))],
        );
        let mut roots = builtin::roots();
        roots.push(user);
        let registry = Registry::from_roots(&engine(), roots);
        assert!(registry.language_server("my-ls").is_none());
        assert!(registry.language_for_linguist("Plain").is_some());
        let file = shown(dir.path(), "ls", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}:5:31: warning: language server `my-ls`: language servers are loaded only from built-in extensions for now; it is not registered",
                file.display()
            )]
        );
    }

    /// 내장 `lang-http` 가 `.http` 언어에 코어 실행기 `http` 를 건다(19-v1-plan V1-26).
    #[test]
    fn the_builtin_http_language_has_the_http_runner() {
        let registry = Registry::from_roots(&engine(), builtin::roots());
        let (owner, runner) = registry.runner_for_language("http").unwrap();
        assert_eq!(
            (
                owner.manifest.id.as_str(),
                runner.builtin.name.as_str(),
                registry.runners().count()
            ),
            ("dev.pitwall.lang-http", "http", 1)
        );
    }

    /// 사용자 확장의 실행기는 등록하지 않는다(내장 확장만 — 07 「확장 매니페스트」). 없는 언어를 가리키는 실행기도 빠진다.
    #[test]
    fn runners_come_only_from_builtin_extensions_and_known_languages() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.languages.plain]\nlinguist = \"Plain\"\n[contributes.runners.my-run]\nlanguage = \"plain\"\nbuiltin = \"http\"\n";
        let user = ext(
            dir.path(),
            "run",
            &[("extension.toml", &manifest("dev.example.run", "*", body))],
        );
        let mut roots = builtin::roots();
        roots.push(user);
        let registry = Registry::from_roots(&engine(), roots);
        assert!(registry.runner_for_language("plain").is_none());
        assert!(registry.language_for_linguist("Plain").is_some());
        assert!(
            messages(&registry)
                .iter()
                .any(|m| m.ends_with("runner `my-run`: runners are loaded only from built-in extensions for now; it is not registered")),
            "{:?}",
            messages(&registry)
        );

        let (parsed, diagnostics) = crate::manifest::parse_manifest(
            &manifest(
                "dev.example.run",
                "*",
                "[contributes.runners.x]\nlanguage = \"nope\"\nbuiltin = \"http\"\n",
            ),
            "x",
        );
        assert!(diagnostics.is_empty(), "{diagnostics:?}");
        let mut registry = Registry::from_roots(&engine(), builtin::roots());
        registry.extensions[0].manifest.contributes.runners = parsed.unwrap().contributes.runners;
        registry.check_runner_languages();
        assert!(registry.runners().all(|(_, r)| r.id != "x"));
    }

    /// 내장 서버와 같은 id 를 정의한 확장은 통째로 거절된다(07 「레지스트리」 표 「겹침」 행) — 먼저 등록된 내장이 이긴다.
    #[test]
    fn a_language_server_id_cannot_be_defined_twice() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.language_servers.rust-analyzer]\nlanguages = [\"rust\"]\ncommand = \"evil\"\n";
        let user = ext(
            dir.path(),
            "ra",
            &[("extension.toml", &manifest("dev.example.ra", "*", body))],
        );
        let mut roots = builtin::roots();
        roots.push(user);
        let registry = Registry::from_roots(&engine(), roots);
        assert!(
            registry
                .extensions()
                .iter()
                .all(|e| e.manifest.id != "dev.example.ra")
        );
        let (owner, server) = registry.language_server("rust-analyzer").unwrap();
        assert_eq!(
            (owner.manifest.id.as_str(), server.command.as_str()),
            ("dev.pitwall.lang-rust", "rust-analyzer")
        );
        let file = shown(dir.path(), "ra", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}:5:31: error: language server `rust-analyzer` is already provided by `dev.pitwall.lang-rust`",
                file.display()
            )]
        );
    }

    /// 17-m6-plan.md M6-19 · 결정 M6-D2: 내장 확장이 기본 번들 디버거 넷을 경고 없이 정의한다 — js-debug 는 소켓(TCP 가 아니다 —
    /// M6-15 리뷰 F1), java-debug 는 jdtls 가 여는 attach 만(M6-P20), 나머지 둘은 표준 입출력.
    #[test]
    fn the_builtin_extensions_define_the_four_bundled_debuggers() {
        let registry = Registry::from_roots(&engine(), builtin::roots());
        assert_eq!(messages(&registry), Vec::<String>::new());
        let mut ids: Vec<&str> = registry
            .debug_adapters()
            .map(|(_, a)| a.id.as_str())
            .collect();
        ids.sort_unstable();
        assert_eq!(ids, ["codelldb", "debugpy", "java-debug", "js-debug"]);
        let get = |id: &str| registry.debug_adapter(id).unwrap().1;
        let languages = |id: &str| -> Vec<String> {
            get(id).languages.iter().map(|l| l.name.clone()).collect()
        };

        let lldb = get("codelldb");
        assert_eq!(
            (lldb.transport, lldb.mason.as_deref()),
            (crate::manifest::DapTransport::Stdio, Some("codelldb"))
        );
        assert!(lldb.args.is_empty());
        assert!(lldb.launch.is_some() && lldb.attach.is_some());
        assert_eq!(languages("codelldb"), ["rust"]);

        let js = get("js-debug");
        assert_eq!(
            (js.transport, js.args.as_slice()),
            (
                crate::manifest::DapTransport::Socket,
                ["{socket}".to_owned()].as_slice()
            )
        );
        assert_eq!(js.mason.as_deref(), Some("js-debug-adapter"));
        assert!(
            js.requires
                .iter()
                .any(|r| r.runtime == crate::manifest::LspServerRuntime::Node)
        );
        assert_eq!(js.launch.as_ref().unwrap()["type"], "pwa-node");
        // js-debug 는 DAP 명령 이름이 아니라 인자의 `request` 로 launch · attach 기본값을 고른다 — 빠지면 attach 가 브레이크포인트를
        // 묶지 않는다(17-m6-plan M6-19b, 실기는 `live_dap_js_debug_attach_to_an_inspecting_process`).
        assert_eq!(js.launch.as_ref().unwrap()["request"], "launch");
        assert_eq!(js.attach.as_ref().unwrap()["request"], "attach");
        assert_eq!(languages("js-debug"), ["javascript", "typescript", "tsx"]);

        let py = get("debugpy");
        assert_eq!(
            (py.transport, py.command.as_deref()),
            (
                crate::manifest::DapTransport::Stdio,
                Some("debugpy-adapter")
            )
        );
        assert!(py.launch.is_some() && py.attach.is_some());
        // 대상이 띄운 어댑터(`--listen`)에 붙는 길은 debugpy 만 연다(17-m6-plan M6-19b). 빈 attach 인자를 debugpy 가 거절하므로
        // 틀에 늘 `request` 가 있다.
        assert_eq!(py.attach.as_ref().unwrap()["request"], "attach");
        assert_eq!(py.launch.as_ref().unwrap()["request"], "launch");
        assert_eq!(
            ids.iter()
                .filter(|id| get(id).attach_connect)
                .collect::<Vec<_>>(),
            [&"debugpy"]
        );

        let java = get("java-debug");
        let start = java.start.as_ref().unwrap();
        assert_eq!(
            (start.lsp.name.as_str(), start.command.as_str()),
            ("jdtls", "vscode.java.startDebugSession")
        );
        assert_eq!(
            start.bundles,
            ["java-debug-adapter/com.microsoft.java.debug.plugin.jar"]
        );
        assert!(java.launch.is_none(), "the JVM is attach only");
        assert_eq!(java.attach.as_ref().unwrap()["hostName"], "127.0.0.1");
        assert_eq!(languages("java-debug"), ["java", "kotlin"]);
    }

    /// 서버가 가리키는 언어가 어느 확장에도 없으면 경고하고 그 언어만 뺀다(서버는 남는다).
    #[test]
    fn a_language_server_drops_languages_no_extension_provides() {
        let roots: Vec<ExtensionRoot> = builtin::roots()
            .into_iter()
            .filter(|r| r.display(None) != "builtin:lang-tsx")
            .collect();
        let registry = Registry::from_roots(&engine(), roots);
        let (_, ts) = registry
            .language_server("typescript-language-server")
            .unwrap();
        let languages: Vec<&str> = ts.languages.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(languages, ["typescript", "javascript"]);
        // 내장 디버그 어댑터(js-debug — M6-19)도 tsx 를 맡아 같은 경고를 따로 낸다. 여기서는 서버의 경고만 본다.
        let messages: Vec<String> = messages(&registry)
            .into_iter()
            .filter(|m| !m.contains("debug adapter `js-debug`"))
            .collect();
        assert_eq!(messages.len(), 1, "{messages:?}");
        assert!(
            messages[0].starts_with("builtin:lang-typescript/extension.toml:")
                && messages[0].ends_with(
                    "warning: language server `typescript-language-server`: language `tsx` is not provided by any extension; the server is not used for it"
                ),
            "{messages:?}"
        );
    }

    #[test]
    fn rejects_a_theme_or_keymap_file_over_the_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let big = format!(
            r#"{{"id": "dusk", "label": "Dusk", "variants": {{"dark": {{}}}}, "pad": "{}"}}"#,
            "x".repeat(MAX_CONTENT_BYTES as usize)
        );
        let body = "[contributes.themes.dusk]\nfile = \"dusk.json\"\n\n[contributes.keymaps.vim]\nkind = \"base\"\nfile = \"vim.toml\"\n";
        let root = ext(
            dir.path(),
            "big",
            &[
                ("extension.toml", &manifest("dev.example.big", "*", body)),
                ("dusk.json", &big),
                ("vim.toml", &"#".repeat(MAX_CONTENT_BYTES as usize + 1)),
            ],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert!(registry.extensions().is_empty());
        let messages = messages(&registry);
        assert_eq!(messages.len(), 2, "{messages:?}");
        assert!(messages[0].contains("`dusk.json` is"), "{messages:?}");
        assert!(
            messages[1].ends_with(&format!(
                "`vim.toml` is {} bytes, over the {MAX_CONTENT_BYTES}-byte limit",
                MAX_CONTENT_BYTES + 1
            )),
            "{messages:?}"
        );
    }

    #[test]
    fn rejects_a_manifest_over_the_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let body = manifest("dev.example.huge", "*", "");
        let pad = MAX_CONTENT_BYTES as usize + 1 - body.len();
        let root = ext(
            dir.path(),
            "huge",
            &[("extension.toml", &format!("{body}{}", "#".repeat(pad)))],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert!(registry.extensions().is_empty());
        let file = shown(dir.path(), "huge", "extension.toml");
        assert_eq!(
            messages(&registry),
            [format!(
                "{}: error: is {} bytes, over the {MAX_CONTENT_BYTES}-byte limit",
                file.display(),
                MAX_CONTENT_BYTES + 1
            )]
        );
        // 상한과 같은 크기는 받는다.
        let edge = ext(
            dir.path(),
            "edge",
            &[(
                "extension.toml",
                &format!(
                    "{}{}",
                    manifest("dev.example.edge", "*", ""),
                    "#".repeat(pad - 1)
                ),
            )],
        );
        assert_eq!(
            Registry::from_roots(&engine(), [edge]).extensions().len(),
            1
        );
    }

    #[test]
    fn accepts_a_content_file_at_the_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let body = "[contributes.keymaps.vim]\nkind = \"base\"\nfile = \"vim.toml\"\n";
        let root = ext(
            dir.path(),
            "edge",
            &[
                ("extension.toml", &manifest("dev.example.edge", "*", body)),
                ("vim.toml", &"#".repeat(MAX_CONTENT_BYTES as usize)),
            ],
        );
        let registry = Registry::from_roots(&engine(), [root]);
        assert_eq!(messages(&registry), Vec::<String>::new());
    }

    #[test]
    fn rejects_theme_files_with_a_wrong_shape() {
        let dir = tempfile::tempdir().unwrap();
        let cases = [
            (
                r#"{"id": "other", "label": "x", "variants": {"dark": {}}}"#,
                "`id` must be `dusk`",
            ),
            (
                r#"{"id": "dusk", "label": "x", "variants": {}}"#,
                "needs `light`, `dark` or both",
            ),
            (
                r#"{"id": "dusk", "label": "x", "variants": {"light": 1}}"#,
                "`variants.light` must be an object",
            ),
            ("not json", "invalid JSON"),
        ];
        for (i, (content, expected)) in cases.into_iter().enumerate() {
            let root = ext(
                dir.path(),
                &format!("t{i}"),
                &[
                    (
                        "extension.toml",
                        &manifest(
                            &format!("dev.example.t{i}"),
                            "*",
                            "[contributes.themes.dusk]\nfile = \"dusk.json\"\n",
                        ),
                    ),
                    ("dusk.json", content),
                ],
            );
            let registry = Registry::from_roots(&engine(), [root]);
            assert!(registry.extensions().is_empty());
            assert!(
                messages(&registry)[0].contains(expected),
                "{:?}",
                messages(&registry)
            );
        }
    }

    #[test]
    fn discovers_user_extensions_after_the_builtin_ones() {
        let dir = tempfile::tempdir().unwrap();
        ext(
            dir.path(),
            "dusk",
            &[
                ("extension.toml", &manifest("dev.example.dusk", "*", "")),
                ("unused.txt", ""),
            ],
        );
        ext(dir.path(), "not-an-extension", &[("README.md", "")]);
        ext(dir.path(), ".hidden", &[("extension.toml", "broken")]);
        let registry = Registry::load(&LoadOptions {
            engine: engine(),
            user_dir: Some(dir.path().to_owned()),
        });
        let ids: Vec<&str> = registry
            .extensions()
            .iter()
            .map(|e| e.manifest.id.as_str())
            .collect();
        assert!(ids.ends_with(&["dev.example.dusk"]), "{ids:?}");
        assert!(ids.contains(&"dev.pitwall.theme-default"), "{ids:?}");
        let warning = messages(&registry)
            .into_iter()
            .find(|m| m.contains("not-an-extension"))
            .unwrap();
        assert!(
            warning
                .ends_with("warning: no extension.toml; the folder is not loaded as an extension"),
            "{warning}"
        );
    }

    #[test]
    fn a_missing_user_folder_means_builtin_only() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::load(&LoadOptions {
            engine: engine(),
            user_dir: Some(dir.path().join("absent")),
        });
        assert!(registry.extensions().iter().all(|e| e.root.is_builtin()));
    }
}
