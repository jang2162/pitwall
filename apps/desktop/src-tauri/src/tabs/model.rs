//! 창 → 탭 차례 → 웹뷰 label. Tauri 를 부르지 않는 상태만 둔다 — 창 · 웹뷰를 만들고 바꾸는 일은 [`super`].

use std::collections::VecDeque;

use super::contract::{CloseReason, MoveTarget, Tab, TabKind, TabList, TabMarks};
use super::session::{Bounds, SavedWindow, Session};
use crate::windows;

/// 탭 하나. `id` 는 웹뷰 label 이다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub id: String,
    pub kind: TabKind,
    pub title: Option<String>,
    pub root: Option<String>,
    pub loaded: bool,
    /// 웹뷰의 프로세스가 죽었다. [다시 읽기] 까지 참이다.
    pub dead: bool,
    /// 죽은 뒤 오류 페이지로 옮겼다. 숨은 탭은 고를 때 옮긴다.
    pub error_page: bool,
    /// 닫기 요청에 답하는 페이지다(`tabs_guard_close`).
    pub guarded: bool,
    pub marks: TabMarks,
}

impl Entry {
    pub fn project(project_id: &str, name: &str, root: Option<String>) -> Self {
        Self {
            title: Some(name.to_owned()),
            root,
            ..Self::blank(windows::project_label(project_id), TabKind::Project)
        }
    }

    pub fn new_tab(id: String) -> Self {
        Self::blank(id, TabKind::NewTab)
    }

    fn blank(id: String, kind: TabKind) -> Self {
        Self {
            id,
            kind,
            title: None,
            root: None,
            loaded: false,
            dead: false,
            error_page: false,
            guarded: false,
            marks: TabMarks::default(),
        }
    }

    /// 프로젝트 탭의 묶음 id(창 id — `launch::window_id_for`).
    pub fn project_id(&self) -> Option<&str> {
        windows::project_of_label(&self.id)
    }

    /// 닫기 전에 물을 수 있는가.
    fn answers(&self) -> bool {
        self.loaded && !self.dead && self.guarded
    }
}

/// 답을 기다리는 물음.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Ask {
    tab: String,
    request: u64,
    /// 웹뷰가 받았다고 알렸다 — 이제 답은 사람에게 달렸다.
    acked: bool,
}

/// 진행 중인 닫기. 한 번에 한 탭에만 묻는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Closing {
    queue: VecDeque<String>,
    asked: Option<Ask>,
    reason: CloseReason,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowTabs {
    pub label: String,
    pub tabs: Vec<Entry>,
    pub active: String,
    /// 바로 앞에 보던 탭 — 보이는 탭을 닫으면 여기로 돌아간다.
    previous: Option<String>,
    pub bounds: Option<Bounds>,
    closing: Option<Closing>,
}

impl WindowTabs {
    pub fn new(label: String, tabs: Vec<Entry>, active: String, bounds: Option<Bounds>) -> Self {
        Self {
            label,
            tabs,
            active,
            previous: None,
            bounds,
            closing: None,
        }
    }

    pub fn entry(&self, id: &str) -> Option<&Entry> {
        self.tabs.iter().find(|t| t.id == id)
    }

    fn index(&self, id: &str) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }

    pub fn active_title(&self) -> Option<&str> {
        self.entry(&self.active)?.title.as_deref()
    }

    /// `id` 를 닫으면 보일 탭: 바로 앞에 보던 탭 → 오른쪽 → 왼쪽. `loaded_only` 면 떠 있는 것만(닫히는 창에서 새로 띄우지 않게).
    fn successor(&self, id: &str, loaded_only: bool) -> Option<String> {
        let at = self.index(id)?;
        let previous = self.previous.as_ref().and_then(|p| self.index(p));
        previous
            .into_iter()
            .chain(at + 1..self.tabs.len())
            .chain((0..at).rev())
            .filter(|&i| i != at)
            .map(|i| &self.tabs[i])
            .find(|t| t.loaded || !loaded_only)
            .map(|t| t.id.clone())
    }
}

/// 닫기의 다음 걸음([`Model::next_step`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// 이 탭에 묻는다.
    Ask {
        tab: String,
        request: u64,
        reason: CloseReason,
    },
    /// 묻지 않고 닫는다.
    Drop { tab: String, reason: CloseReason },
    /// 할 것이 없다(끝났거나 답을 기다린다).
    Idle,
}

#[derive(Debug, Default)]
pub struct Model {
    pub windows: Vec<WindowTabs>,
    /// 앞에 있던 차례의 창 label. 마지막이 가장 최근이다.
    front: Vec<String>,
    revision: u64,
    next_window: u64,
    next_new_tab: u64,
    next_request: u64,
    /// 앱을 끝내려고 창을 닫는 중이다.
    pub quitting: bool,
    /// 끝내는 동안 저장할 세션. 탭이 하나씩 닫히는 것이 다음 실행의 세션을 비우지 않게 닫기 전의 것을 들고 있는다.
    frozen: Option<Session>,
}

impl Model {
    pub fn next_window_label(&mut self) -> String {
        self.next_window += 1;
        format!("{}{}", windows::TAB_WINDOW_LABEL_PREFIX, self.next_window)
    }

    /// 새 탭 화면의 label. 다시 쓰이지 않는다.
    pub fn next_new_tab_label(&mut self) -> String {
        self.next_new_tab += 1;
        format!("{}{}", windows::WELCOME_LABEL_PREFIX, self.next_new_tab)
    }

    pub fn window(&self, label: &str) -> Option<&WindowTabs> {
        self.windows.iter().find(|w| w.label == label)
    }

    pub fn window_mut(&mut self, label: &str) -> Option<&mut WindowTabs> {
        self.windows.iter_mut().find(|w| w.label == label)
    }

    /// 그 탭이 든 창.
    pub fn window_of(&self, tab: &str) -> Option<&WindowTabs> {
        self.windows.iter().find(|w| w.entry(tab).is_some())
    }

    fn window_of_mut(&mut self, tab: &str) -> Option<&mut WindowTabs> {
        self.windows.iter_mut().find(|w| w.entry(tab).is_some())
    }

    pub fn entry(&self, tab: &str) -> Option<&Entry> {
        self.windows.iter().find_map(|w| w.entry(tab))
    }

    pub fn entry_mut(&mut self, tab: &str) -> Option<&mut Entry> {
        self.windows
            .iter_mut()
            .flat_map(|w| &mut w.tabs)
            .find(|t| t.id == tab)
    }

    /// 그 탭이 자기 창의 보이는 탭인가.
    pub fn is_active(&self, tab: &str) -> bool {
        self.window_of(tab).is_some_and(|w| w.active == tab)
    }

    /// 창이 앞에 왔다.
    pub fn came_forward(&mut self, label: &str) {
        self.front.retain(|l| l != label);
        self.front.push(label.to_owned());
    }

    /// 새 탭 · 새로 여는 프로젝트가 드는 창: 포커스된 창, 없으면 마지막으로 앞에 있던 창. 창이 없으면 `None`.
    pub fn host_window(&self, focused: Option<&str>) -> Option<String> {
        focused
            .and_then(|label| self.window(label))
            .or_else(|| self.front.iter().rev().find_map(|label| self.window(label)))
            .or_else(|| self.windows.last())
            .map(|w| w.label.clone())
    }

    pub fn add_window(&mut self, window: WindowTabs) {
        // 끝내는 중이 아닌데 창이 다시 생겼다 — 들고 있던 세션은 낡았다.
        if !self.quitting {
            self.frozen = None;
        }
        self.windows.push(window);
    }

    /// 창을 지우고 그 창의 탭 id 를 돌려준다.
    pub fn remove_window(&mut self, label: &str) -> Vec<String> {
        self.front.retain(|l| l != label);
        let Some(at) = self.windows.iter().position(|w| w.label == label) else {
            return Vec::new();
        };
        self.windows
            .remove(at)
            .tabs
            .into_iter()
            .map(|t| t.id)
            .collect()
    }

    /// 보이는 탭을 바꾼다. 바꾸기 전에 보이던 탭을 돌려준다(그대로면 `None`).
    pub fn activate(&mut self, tab: &str) -> Option<String> {
        let window = self.window_of_mut(tab)?;
        if window.active == tab {
            return None;
        }
        let old = std::mem::replace(&mut window.active, tab.to_owned());
        window.previous = Some(old.clone());
        Some(old)
    }

    /// 탭을 뺀다. 보이던 탭이었으면 이제 보일 탭을 정해 돌려준다. 마지막 탭은 빼지 않는다 — 창과 함께 지운다.
    pub fn remove_tab(&mut self, tab: &str, loaded_only: bool) -> Option<String> {
        let window = self.window_of_mut(tab).filter(|w| w.tabs.len() > 1)?;
        let was_active = window.active == tab;
        let next = was_active.then(|| window.successor(tab, loaded_only));
        window.tabs.retain(|t| t.id != tab);
        if window.previous.as_deref() == Some(tab) {
            window.previous = None;
        }
        let next = next?;
        window.active = next.clone().unwrap_or_else(|| window.tabs[0].id.clone());
        window.previous = None;
        next
    }

    /// 탭 자리에서 바꾼다. 옛 탭을 돌려준다.
    pub fn replace(&mut self, tab: &str, with: Entry) -> Option<Entry> {
        let window = self.window_of_mut(tab)?;
        let at = window.index(tab)?;
        if window.active == tab {
            window.active.clone_from(&with.id);
        }
        if window.previous.as_deref() == Some(tab) {
            window.previous = Some(with.id.clone());
        }
        Some(std::mem::replace(&mut window.tabs[at], with))
    }

    /// 그 탭을 빼낸 뒤의 줄에서 `index` 번째 자리로.
    pub fn reorder(&mut self, tab: &str, index: usize) {
        let Some(window) = self.window_of_mut(tab) else {
            return;
        };
        let Some(at) = window.index(tab) else { return };
        let entry = window.tabs.remove(at);
        window.tabs.insert(index.min(window.tabs.len()), entry);
    }

    /// 창의 탭 목록. `bump` 면 바뀐 것으로 센다.
    pub fn list(&mut self, label: &str, bump: bool) -> Option<TabList> {
        self.revision += u64::from(bump);
        let revision = self.revision;
        let window = self.window(label)?;
        Some(TabList {
            revision,
            window: window.label.clone(),
            active: window.active.clone(),
            tabs: window
                .tabs
                .iter()
                .map(|t| Tab {
                    id: t.id.clone(),
                    kind: t.kind,
                    title: t.title.clone(),
                    root: t.root.clone(),
                    loaded: t.loaded,
                    dead: t.dead,
                    marks: t.marks.clone(),
                })
                .collect(),
        })
    }

    pub fn move_targets(&self, from: &str) -> Vec<MoveTarget> {
        self.windows
            .iter()
            .filter(|w| w.label != from)
            .map(|w| MoveTarget {
                window: w.label.clone(),
                title: w.active_title().map(str::to_owned),
            })
            .collect()
    }

    /// 닫기를 건다. 이미 닫는 중이면 보탠다(창 · 앱 닫기는 그 창의 탭 모두로 넓힌다). 답을 기다리는 탭이 있으면 그 id — 사람이 볼
    /// 질문이 거기 있다.
    pub fn start_closing(
        &mut self,
        label: &str,
        tabs: &[String],
        reason: CloseReason,
    ) -> Option<String> {
        let window = self.window_mut(label)?;
        let whole = reason != CloseReason::Tab;
        let wanted: Vec<String> = window
            .tabs
            .iter()
            .map(|t| &t.id)
            .filter(|id| whole || tabs.contains(id))
            .cloned()
            .collect();
        let Some(closing) = &mut window.closing else {
            window.closing = Some(Closing {
                queue: wanted.into(),
                asked: None,
                reason,
            });
            return None;
        };
        if whole {
            closing.reason = reason;
            closing.queue.clear();
        }
        let asked = closing.asked.as_ref().map(|ask| ask.tab.clone());
        for id in wanted {
            if asked.as_deref() != Some(&id) && !closing.queue.contains(&id) {
                closing.queue.push_back(id);
            }
        }
        asked
    }

    /// 닫기의 다음 걸음. [`Step::Ask`] 면 그 탭의 답을 기다리는 상태가 된다.
    pub fn next_step(&mut self, label: &str) -> Step {
        let request = self.next_request + 1;
        let Some(window) = self.windows.iter_mut().find(|w| w.label == label) else {
            return Step::Idle;
        };
        let Some(closing) = &mut window.closing else {
            return Step::Idle;
        };
        if closing.asked.is_some() {
            return Step::Idle;
        }
        // 창을 닫는 사이 새로 들어온 탭(에이전트의 `project_open`)도 닫는다.
        if closing.queue.is_empty() && closing.reason != CloseReason::Tab {
            closing.queue = window.tabs.iter().map(|t| t.id.clone()).collect();
        }
        let reason = closing.reason;
        while let Some(tab) = closing.queue.pop_front() {
            let Some(entry) = window.tabs.iter().find(|t| t.id == tab) else {
                continue;
            };
            if !entry.answers() {
                return Step::Drop { tab, reason };
            }
            closing.asked = Some(Ask {
                tab: tab.clone(),
                request,
                acked: false,
            });
            self.next_request = request;
            return Step::Ask {
                tab,
                request,
                reason,
            };
        }
        window.closing = None;
        Step::Idle
    }

    /// 답이 왔다. 지금 기다리는 요청이 아니면 `None`(닫기가 이미 거둬졌다).
    pub fn answered(&mut self, tab: &str, request: u64) -> Option<CloseReason> {
        let closing = self.window_of_mut(tab)?.closing.as_mut()?;
        closing
            .asked
            .as_ref()
            .filter(|ask| ask.tab == tab && ask.request == request)?;
        closing.asked = None;
        Some(closing.reason)
    }

    /// 그 탭이 지금 답을 기다리는 요청 번호.
    pub fn asked(&self, tab: &str) -> Option<u64> {
        let ask = self.window_of(tab)?.closing.as_ref()?.asked.as_ref()?;
        (ask.tab == tab).then_some(ask.request)
    }

    /// 웹뷰가 물음을 받았다. 지금 기다리는 요청이 아니면 거짓이다(그사이 거뒀다).
    pub fn ack(&mut self, tab: &str, request: u64) -> bool {
        let ask = self
            .window_of_mut(tab)
            .and_then(|w| w.closing.as_mut()?.asked.as_mut())
            .filter(|ask| ask.tab == tab && ask.request == request);
        let Some(ask) = ask else { return false };
        ask.acked = true;
        true
    }

    /// 닫기를 거둔다.
    pub fn stop_closing(&mut self, label: &str) {
        if let Some(window) = self.window_mut(label) {
            window.closing = None;
        }
    }

    /// 지금의 창 · 탭. 새 탭 화면은 싣지 않는다.
    pub fn session(&self) -> Session {
        if let Some(frozen) = &self.frozen {
            return frozen.clone();
        }
        let rank = |label: &str| self.front.iter().position(|l| l == label);
        let mut windows: Vec<&WindowTabs> = self.windows.iter().collect();
        windows.sort_by_key(|w| rank(&w.label));
        Session::new(
            windows
                .into_iter()
                .map(|w| SavedWindow {
                    bounds: w.bounds,
                    projects: w
                        .tabs
                        .iter()
                        .filter_map(|t| t.project_id().map(str::to_owned))
                        .collect(),
                    active: windows::project_of_label(&w.active).map(str::to_owned),
                })
                .collect(),
        )
    }

    /// 지금의 세션을 들고 있는다([`Model::frozen`]).
    pub fn freeze_session(&mut self) {
        if self.frozen.is_none() {
            self.frozen = Some(self.session());
        }
    }

    /// 끝내기를 거뒀다. 거둘 것이 있었으면 참.
    pub fn thaw(&mut self) -> bool {
        self.quitting = false;
        self.frozen.take().is_some()
    }
}
