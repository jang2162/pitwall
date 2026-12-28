//! 파일 목록의 복사(`⌘C`): 클립보드에 이름을 글로, 디스크에 있는 것은 파일로도 넣는다. Finder 에 붙이면 파일이, 글 칸에 붙이면 이름이
//! 들어간다(10-ui.md 「파일 목록」).
//!
//! - **파일로 넣는 것은 그 창의 프로젝트 안에 실제로 있는 것뿐이다.** 프로젝트는 웹뷰가 보낸 값이 아니라 창의 label 로 정하고, 경로는
//!   [`pw_fs::scope::Roots::handable`] 이 판정한다(밖을 가리키는 링크는 뺀다). 걸러진 것은 이름만 남는다.
//! - macOS 는 항목마다 파일과 이름을 함께 둔다(Finder 의 복사와 같은 꼴). 글로 읽는 쪽은 이름을 줄마다 하나로 받는다. 다른 OS 는 이름만
//!   넣는다 — 클립보드 플러그인은 글과 파일을 함께 넣지 못한다.
//! - WebKit 은 파일이 든 클립보드의 글을 `paste` 이벤트에 주지 않는다. 그 이벤트를 직접 받는 에디터 · 터미널에는 이름이 붙지 않으므로,
//!   마지막으로 넣은 이름을 들고 있다가 클립보드가 그대로일 때만 돌려준다([`copied_names`] — src/files/paste-names.ts).

// 파일을 넣는 것은 macOS 뿐이라 다른 OS 에서는 자리를 고르는 코드가 쓰이지 않는다.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_variables))]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use pw_fs::Fs;
use serde::Deserialize;
use tauri::{AppHandle, Runtime, State, Webview};

use crate::clipboard::{ClipboardRefused, MAX_CLIPBOARD_BYTES, write_within};

/// 파일로 넣는 수의 상한. 넘으면 모두 이름만 넣는다 — 항목마다 디스크를 보고 pasteboard 항목을 만든다.
const MAX_FILES: usize = 10_000;

#[derive(Debug, Clone, Deserialize)]
pub struct Copied {
    /// 글로 넣을 이름.
    name: String,
    /// 이 컴퓨터의 절대 경로. 디스크에 없는 것(옛 커밋 · 다른 머신)이면 없다.
    path: Option<String>,
    worktree: Option<String>,
}

/// 마지막으로 파일과 함께 넣은 이름과 그때의 클립보드 번호.
#[derive(Default)]
struct Last(Mutex<Option<(isize, String)>>);

pub struct FileCopy {
    fs: Arc<Fs>,
    last: Arc<Last>,
}

impl FileCopy {
    pub fn new(fs: Arc<Fs>) -> Self {
        Self {
            fs,
            last: Arc::default(),
        }
    }
}

fn names(files: &[Copied]) -> String {
    let names: Vec<&str> = files.iter().map(|f| f.name.as_str()).collect();
    names.join("\n")
}

/// 창의 프로젝트 `project` 에서 파일로 넣을 자리. 차례는 `files` 와 같다.
fn places(fs: &Fs, project: Option<&str>, files: &[Copied]) -> Vec<Option<PathBuf>> {
    let mut roots = HashMap::new();
    let asked = files.iter().filter(|f| f.path.is_some()).count();
    files
        .iter()
        .map(|file| {
            let path = file.path.as_deref().filter(|_| asked <= MAX_FILES)?;
            let worktree = file.worktree.as_deref();
            roots
                .entry(worktree)
                .or_insert_with(|| fs.roots(project?, worktree).ok())
                .as_ref()?
                .handable(Path::new(path))
        })
        .collect()
}

/// 고른 파일을 클립보드에 넣는다. 파일로도 넣은 수를 돌려준다.
#[tauri::command]
pub async fn copy_files<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    state: State<'_, FileCopy>,
    files: Vec<Copied>,
) -> Result<usize, ClipboardRefused> {
    let project = crate::windows::project_of_label(webview.label()).map(str::to_owned);
    let fs = Arc::clone(&state.fs);
    let last = Arc::clone(&state.last);
    tauri::async_runtime::spawn_blocking(move || {
        let text = names(&files);
        if cfg!(target_os = "macos") && text.len() <= MAX_CLIPBOARD_BYTES {
            let places = places(&fs, project.as_deref(), &files);
            let placed = places.iter().flatten().count();
            if placed > 0 {
                #[cfg(target_os = "macos")]
                pasteboard::write(&pasteboard::general(), &files, &places, &last)?;
                return Ok(placed);
            }
        }
        write_within(&app, text, MAX_CLIPBOARD_BYTES).map(|()| 0)
    })
    .await
    .map_err(|e| ClipboardRefused::Failed {
        message: e.to_string(),
    })?
}

/// 클립보드에 든 파일이 [`copy_files`] 가 넣은 것이면 그 이름들. 다른 앱이 넣은 것이면 `None`.
#[tauri::command]
pub fn copied_names(state: State<'_, FileCopy>) -> Option<String> {
    #[cfg(target_os = "macos")]
    return pasteboard::names(&pasteboard::general(), &state.last);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &state.last;
        None
    }
}

#[cfg(target_os = "macos")]
mod pasteboard {
    use std::sync::PoisonError;

    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeFileURL, NSPasteboardTypeString,
        NSPasteboardWriting,
    };
    use objc2_foundation::{NSArray, NSString, NSURL};

    use super::{ClipboardRefused, Copied, Last, PathBuf};

    pub fn general() -> Retained<NSPasteboard> {
        NSPasteboard::generalPasteboard()
    }

    fn item(
        file: &Copied,
        place: Option<&PathBuf>,
    ) -> Retained<ProtocolObject<dyn NSPasteboardWriting>> {
        let item = NSPasteboardItem::new();
        // SAFETY: AppKit 의 상수 문자열이다.
        let (text, url) = unsafe { (NSPasteboardTypeString, NSPasteboardTypeFileURL) };
        item.setString_forType(&NSString::from_str(&file.name), text);
        // macOS 의 경로는 UTF-8 이다.
        if let Some(path) = place.and_then(|p| p.to_str())
            && let Some(place) = NSURL::fileURLWithPath(&NSString::from_str(path)).absoluteString()
        {
            item.setString_forType(&place, url);
        }
        ProtocolObject::from_retained(item)
    }

    pub fn write(
        board: &NSPasteboard,
        files: &[Copied],
        places: &[Option<PathBuf>],
        last: &Last,
    ) -> Result<(), ClipboardRefused> {
        let items: Vec<_> = files
            .iter()
            .zip(places)
            .map(|(file, place)| item(file, place.as_ref()))
            .collect();
        // 쓰는 동안 잠근다. 두 복사가 겹치면 번호와 이름이 어긋난다.
        let mut last = last.0.lock().unwrap_or_else(PoisonError::into_inner);
        *last = None;
        let count = board.clearContents();
        if !board.writeObjects(&NSArray::from_retained_slice(&items)) {
            return Err(ClipboardRefused::Failed {
                message: "the pasteboard refused the files".into(),
            });
        }
        *last = Some((count, super::names(files)));
        Ok(())
    }

    pub fn names(board: &NSPasteboard, last: &Last) -> Option<String> {
        let last = last.0.lock().unwrap_or_else(PoisonError::into_inner);
        last.as_ref()
            .filter(|(count, _)| *count == board.changeCount())
            .map(|(_, names)| names.clone())
    }
}

#[cfg(test)]
mod tests {
    use pw_core::bus::{DEFAULT_CAPACITY, EventBus};
    use pw_core::config::AppPaths;
    use pw_core::registry::path::simplify;
    use pw_core::registry::{NewProject, Registry};

    use super::*;

    fn copied(name: &str, path: Option<&Path>) -> Copied {
        Copied {
            name: name.into(),
            path: path.map(|p| p.display().to_string()),
            worktree: None,
        }
    }

    /// 파일로 넣는 것은 그 창의 프로젝트 안에 있는 것뿐이고, 나머지는 자리 없이 이름만 남는다.
    #[test]
    fn only_files_of_the_windows_own_project_are_placed() {
        let tmp = tempfile::tempdir().unwrap();
        let base = simplify(std::fs::canonicalize(tmp.path()).unwrap());
        let registry = Registry::new(
            AppPaths::under(&base.join("app")),
            None,
            EventBus::new(DEFAULT_CAPACITY),
        );
        let project = |name: &str| {
            let root = base.join(name);
            std::fs::create_dir_all(root.join("src")).unwrap();
            std::fs::write(root.join("a.txt"), name).unwrap();
            let new = NewProject {
                root: root.clone(),
                ..NewProject::default()
            };
            (registry.create(new).unwrap().id, root)
        };
        let (p1, one) = project("p1");
        let (_, two) = project("p2");
        let fs = Fs::new();
        fs.attach(registry.clone());

        let files = [
            copied("a.txt", Some(&one.join("a.txt"))),
            copied("src", Some(&one.join("src"))),
            copied("gone.txt", Some(&one.join("gone.txt"))),
            copied("old.txt", None),
            copied("a.txt", Some(&two.join("a.txt"))),
        ];
        assert_eq!(
            places(&fs, Some(&p1), &files),
            [
                Some(one.join("a.txt")),
                Some(one.join("src")),
                None,
                None,
                None
            ]
        );
        assert_eq!(names(&files), "a.txt\nsrc\ngone.txt\nold.txt\na.txt");
        // 프로젝트 창이 아니면 어느 파일도 넣지 못한다. 등록하지 않은 워크트리도 같다.
        assert_eq!(places(&fs, None, &files[..1]), [None]);
        let elsewhere = Copied {
            worktree: Some(two.display().to_string()),
            ..files[0].clone()
        };
        assert_eq!(places(&fs, Some(&p1), &[elsewhere]), [None]);
        // 너무 많으면 모두 이름만이다.
        let many = vec![files[0].clone(); MAX_FILES + 1];
        assert!(places(&fs, Some(&p1), &many).iter().all(Option::is_none));
    }

    /// 사람의 클립보드가 아니라 이름을 따로 붙인 pasteboard 에 쓴다.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_pasteboard_gives_files_to_finder_and_names_to_text() {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypeString};
        use objc2_foundation::NSString;

        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("한글 a.txt");
        std::fs::write(&file, "x").unwrap();
        let board = NSPasteboard::pasteboardWithUniqueName();
        let last = Last::default();
        let files = [copied("한글 a.txt", None), copied("old.txt", None)];
        pasteboard::write(&board, &files, &[Some(file.clone()), None], &last).unwrap();

        // SAFETY: AppKit 의 상수 문자열이다.
        let (text, url) = unsafe { (NSPasteboardTypeString, NSPasteboardTypeFileURL) };
        assert_eq!(
            board.stringForType(text).unwrap().to_string(),
            "한글 a.txt\nold.txt"
        );
        let items = board.pasteboardItems().unwrap();
        let urls: Vec<_> = items.iter().map(|i| i.stringForType(url)).collect();
        assert_eq!(urls.len(), 2);
        let place = objc2_foundation::NSURL::URLWithString(urls[0].as_ref().unwrap()).unwrap();
        // macOS 는 경로의 한글을 풀어쓴 꼴로 바꿀 수 있다. 같은 파일을 가리키는지 본다.
        assert_eq!(
            std::fs::canonicalize(place.path().unwrap().to_string()).unwrap(),
            std::fs::canonicalize(&file).unwrap()
        );
        assert_eq!(urls[1], None);

        // 우리가 넣은 것인 동안만 이름을 돌려준다.
        assert_eq!(
            pasteboard::names(&board, &last).as_deref(),
            Some("한글 a.txt\nold.txt")
        );
        board.clearContents();
        board.setString_forType(&NSString::from_str("another app"), text);
        assert_eq!(pasteboard::names(&board, &last), None);
    }
}
