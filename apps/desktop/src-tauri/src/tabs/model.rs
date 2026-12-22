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
    /// 닫기 요청을 제때 받지 못했다. 다시 말을 걸어 오면 풀린다.
    pub hung: bool,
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
            hung: false,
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
    /// 웹뷰가 받았다고 알렸다 — 이제 답은 사람에게 달렸다. 웹뷰에 묻지 않은 것([`Step::Unasked`])은 처음부터 참이다.
    acked: bool,
    /// 몇 번째로 받음을 기다리는가. 사람이 같은 닫기를 다시 요청하면 커진다([`Model::ask_again`]) — 앞의 시한이 새 기다림을 끝내지 않게.
    round: u32,
    /// 네이티브 대화상자가 떠 있다 — 이 물음의 답은 웹뷰가 아니라 거기서 온다. 탭 하나에 대화상자가 둘 뜨지 않게 하는 표지다.
    native: bool,
}

/// 진행 중인 닫기. 창 하나에 여럿일 수 있고 서로 기다리지 않는다 — 답하지 않는 탭 하나가 다른 탭의 닫기를 붙들지 않게. 닫기 하나는 한 번에
/// 한 탭에만 묻는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Closing {
    /// 닫을 탭. 창 전체를 닫는 것([`Closing::whole`])은 비워 두고 그 창에 남은 탭을 차례로 본다.
    queue: VecDeque<String>,
    asked: Option<Ask>,
    reason: CloseReason,
    /// 닫기를 시작할 때 보이던 탭.
    started_on: String,
}

impl Closing {
    fn whole(&self) -> bool {
        self.reason != CloseReason::Tab
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowTabs {
    pub label: String,
    pub tabs: Vec<Entry>,
    pub active: String,
    /// 바로 앞에 보던 탭 — 보이는 탭을 닫으면 여기로 돌아간다.
    previous: Option<String>,
    pub bounds: Option<Bounds>,
    /// 화면에 보인다 — 최소화하거나 다른 앱에 완전히 가려지지 않았다. 보이는 탭의 페이지가 알린다. 알리기 전에는 보인다고 본다.
    on_screen: bool,
    closings: Vec<Closing>,
}

impl WindowTabs {
    pub fn new(label: String, tabs: Vec<Entry>, active: String, bounds: Option<Bounds>) -> Self {
        Self {
            label,
            tabs,
            active,
            previous: None,
            bounds,
            on_screen: true,
            closings: Vec::new(),
        }
    }

    pub fn entry(&self, id: &str) -> Option<&Entry> {
        self.tabs.iter().find(|t| t.id == id)
    }

    fn index(&self, id: &str) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }

    /// 보이는 탭의 다음(`forward`) · 이전 탭. 끝에서 처음으로 돈다. 탭이 하나면 없다.
    pub fn neighbour(&self, forward: bool) -> Option<String> {
        let count = self.tabs.len();
        let at = self.index(&self.active).filter(|_| count > 1)?;
        let by = if forward { 1 } else { count - 1 };
        Some(self.tabs[(at + by) % count].id.clone())
    }

    pub fn active_title(&self) -> Option<&str> {
        self.entry(&self.active)?.title.as_deref()
    }

    fn asks(&self) -> impl Iterator<Item = &Ask> {
        self.closings.iter().filter_map(|c| c.asked.as_ref())
    }

    fn is_asked(&self, id: &str) -> bool {
        self.asks().any(|ask| ask.tab == id)
    }

    /// `id` 가 빠지면 보일 탭: 바로 앞에 보던 탭 → 오른쪽 → 왼쪽. 멈춘 탭과 아직 물음을 받지 못한 탭(탭 줄도 그 탭이 그린다)은
    /// 다른 탭이 없을 때만 고른다. `loaded_only` 면 떠 있는 것만(닫히는 창에서 새로 띄우지 않게).
    pub fn successor(&self, id: &str, loaded_only: bool) -> Option<String> {
        let at = self.index(id)?;
        let previous = self.previous.as_ref().and_then(|p| self.index(p));
        let order: Vec<&Entry> = previous
            .into_iter()
            .chain(at + 1..self.tabs.len())
            .chain((0..at).rev())
            .filter(|&i| i != at)
            .map(|i| &self.tabs[i])
            .filter(|t| t.loaded || !loaded_only)
            .collect();
        let unheard = |t: &Entry| t.hung || self.asks().any(|ask| ask.tab == t.id && !ask.acked);
        order
            .iter()
            .find(|t| !unheard(t))
            .or(order.first())
            .map(|t| t.id.clone())
    }
}

/// 거둔 닫기([`Model::withdraw`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Withdrawn {
    /// 창 · 앱을 닫던 것도 거뒀다.
    pub whole: bool,
    /// 그 닫기가 다른 탭들을 닫으며 이 탭을 보이게 했다 — 사람이 고른 탭이 아니다.
    pub landed_here: bool,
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
    /// 스스로 물을 수 없는 탭이다(띄우지 않음 · 죽음 · 물을 것이 없는 페이지). 이 요청의 답은 [`super`] 가 정한다.
    Unasked { tab: String, request: u64 },
    /// 할 것이 없다(끝났거나 답을 기다린다).
    Idle,
}

#[derive(Debug, Default)]
pub struct Model {
    pub windows: Vec<WindowTabs>,
    /// 앞에 있던 차례의 창 label. 마지막이 가장 최근이다.
    front: Vec<String>,
    /// 지금 포커스를 가진 OS 창(탭 창이 아닐 수도 있다).
    focused: Option<String>,
    revision: u64,
    next_window: u64,
    next_new_tab: u64,
    next_request: u64,
    /// 앱을 끝내려고 창을 닫는 중이다.
    pub quitting: bool,
    /// 프로젝트에 자리를 내준 새 탭 화면. 닫힌 것과 가른다([`Model::gave_way`]).
    gave_way: Vec<String>,
    /// 마지막으로 웹뷰에 알린 「묻는 창」([`Model::asking_window`]).
    told_front: Option<String>,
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

    /// OS 창이 포커스를 얻었거나 잃었다.
    pub fn set_focused(&mut self, label: &str, focused: bool) {
        if focused {
            self.focused = Some(label.to_owned());
        } else {
            self.focused.take_if(|l| l == label);
        }
    }

    /// 탭 `tab` 의 페이지가 화면에 보이는가. 숨은 탭의 것은 버린다 — 창이 아니라 탭이 숨은 것이다.
    pub fn set_on_screen(&mut self, tab: &str, visible: bool) {
        if let Some(window) = self.window_of_mut(tab).filter(|w| w.active == tab) {
            window.on_screen = visible;
        }
    }

    /// 앱이 한 번만 물을 것을 묻는 창([`TabList::front`]). 물을 수 없는 탭(죽음 · 멈춤)이 보이는 창은 다른 창이 없을 때만 고른다.
    pub fn asking_window(&self) -> Option<&str> {
        let can_ask = |w: &&WindowTabs| {
            w.entry(&w.active)
                .is_some_and(|t| t.loaded && !t.dead && !t.hung)
        };
        let recent = || self.front.iter().rev().filter_map(|l| self.window(l));
        let candidates = || recent().chain(self.windows.iter().rev()).filter(can_ask);
        let focused = self.focused.as_deref().and_then(|l| self.window(l));
        focused
            .filter(can_ask)
            .or_else(|| candidates().find(|w| w.on_screen))
            .or_else(|| candidates().next())
            .or_else(|| recent().next())
            .map(|w| w.label.as_str())
    }

    /// 묻는 창이 앞서 알린 것과 다르면 목록을 다시 보낼 창들(물러난 창 · 새 창)을 돌려주고 알린 것으로 적는다.
    pub fn take_front_change(&mut self) -> Vec<String> {
        let now = self.asking_window().map(str::to_owned);
        if now == self.told_front {
            return Vec::new();
        }
        let old = std::mem::replace(&mut self.told_front, now.clone());
        old.into_iter().chain(now).collect()
    }

    /// `label` 창 곁에 새로 여는 창의 자리: 같은 크기로 탭 줄 한 줄만큼 비껴, 그 자리에 다른 창이 있으면 더 비껴 둔다. OS 가 정하는 자리는 늘
    /// 같아서 새 창이 옛 창을 꼭 가린다.
    pub fn beside(&self, label: &str) -> Option<Bounds> {
        const STEP: i32 = 28;
        let mut at = self.window(label)?.bounds?;
        let taken = |at: &Bounds| {
            let mut bounds = self.windows.iter().filter_map(|w| w.bounds);
            bounds.any(|b| (b.x, b.y) == (at.x, at.y))
        };
        while taken(&at) {
            at.x += STEP;
            at.y += STEP;
        }
        Some(at)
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
        // 자리를 준 프로젝트가 뜨지 못해 되돌아온 새 탭 화면이면 자리를 내준 것이 아니다.
        let back = with.id.clone();
        let old = std::mem::replace(&mut window.tabs[at], with);
        self.gave_way.retain(|id| *id != back);
        self.give_way(&old.id);
        Some(old)
    }

    /// 새 탭 화면 `tab` 이 거기서 고른 프로젝트에 자리를 내준다(그 자리에 들거나, 이미 열린 그 탭으로 가며 닫힌다).
    pub fn give_way(&mut self, tab: &str) {
        if tab.starts_with(windows::WELCOME_LABEL_PREFIX) {
            self.gave_way.push(tab.to_owned());
        }
    }

    /// 닫힌 것이 아니라 프로젝트에 자리를 내준 새 탭 화면인가.
    pub fn gave_way(&self, tab: &str) -> bool {
        self.gave_way.iter().any(|id| id == tab)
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
            front: self.asking_window() == Some(label),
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

    /// `from` 말고 다른 창들. 이름이 같으면 모두에 꼬리를 붙인다([`MoveTarget::tail`]).
    pub fn move_targets(&self, from: &str) -> Vec<MoveTarget> {
        let others: Vec<&WindowTabs> = self.windows.iter().filter(|w| w.label != from).collect();
        let parent = |w: &WindowTabs| {
            let root = w.entry(&w.active)?.root.as_deref()?;
            let name = std::path::Path::new(root).parent()?.file_name()?;
            Some(name.to_string_lossy().into_owned())
        };
        others
            .iter()
            .map(|w| {
                let same: Vec<&WindowTabs> = others
                    .iter()
                    .copied()
                    .filter(|o| o.active_title() == w.active_title())
                    .collect();
                let mut parents: Vec<Option<String>> = same.iter().map(|o| parent(o)).collect();
                parents.sort();
                parents.dedup();
                let tail = if same.len() < 2 {
                    None
                } else if parents.len() == same.len() && parents.iter().all(Option::is_some) {
                    parent(w)
                } else {
                    let at = same.iter().position(|o| o.label == w.label);
                    at.map(|at| (at + 1).to_string())
                };
                MoveTarget {
                    window: w.label.clone(),
                    title: w.active_title().map(str::to_owned),
                    tail,
                }
            })
            .collect()
    }

    /// 닫기를 건다. 이미 묻고 있는 탭은 다시 묻지 않는다. 사람이 방금 닫으려 한 것에 앞의 질문이 떠 있으면 그 탭의 id — 보일 질문이
    /// 거기 있다.
    pub fn start_closing(
        &mut self,
        label: &str,
        tabs: &[String],
        reason: CloseReason,
    ) -> Option<String> {
        let window = self.window_mut(label)?;
        let whole = reason != CloseReason::Tab;
        let queue: VecDeque<String> = window
            .tabs
            .iter()
            .map(|t| &t.id)
            .filter(|id| !whole && tabs.contains(id) && !window.is_asked(id))
            .cloned()
            .collect();
        let shown = window
            .asks()
            .find(|ask| ask.acked && (whole || tabs.contains(&ask.tab)))
            .map(|ask| ask.tab.clone());
        match window.closings.iter_mut().find(|c| whole && c.whole()) {
            Some(closing) => closing.reason = reason,
            None if whole || !queue.is_empty() => window.closings.push(Closing {
                queue,
                asked: None,
                reason,
                started_on: window.active.clone(),
            }),
            None => {}
        }
        shown
    }

    /// 사람이 이미 묻고 있는 닫기를 다시 요청했다. 받았다고 한 뒤에 멈춘 페이지일 수 있으니 받음을 다시 기다린다. 다시 보낼
    /// (탭, 요청 번호, 까닭, 몇 번째 기다림)을 돌려준다. 네이티브 대화상자가 묻고 있거나 아직 첫 받음을 기다리는 것은 뺀다.
    pub fn ask_again(
        &mut self,
        label: &str,
        tabs: &[String],
        whole: bool,
    ) -> Vec<(String, u64, CloseReason, u32)> {
        let Some(window) = self.window_mut(label) else {
            return Vec::new();
        };
        let answering: Vec<String> = window
            .tabs
            .iter()
            .filter(|t| t.answers() && (whole || tabs.contains(&t.id)))
            .map(|t| t.id.clone())
            .collect();
        window
            .closings
            .iter_mut()
            .filter_map(|c| Some((c.reason, c.asked.as_mut()?)))
            .filter(|(_, ask)| ask.acked && !ask.native && answering.contains(&ask.tab))
            .map(|(reason, ask)| {
                ask.acked = false;
                ask.round += 1;
                (ask.tab.clone(), ask.request, reason, ask.round)
            })
            .collect()
    }

    /// 창의 닫기들의 다음 걸음 하나. 그 탭의 답([`Model::answered`] · [`Model::withdraw`])을 기다리는 상태가 된다.
    pub fn next_step(&mut self, label: &str) -> Step {
        let request = self.next_request + 1;
        let Some(window) = self.windows.iter_mut().find(|w| w.label == label) else {
            return Step::Idle;
        };
        // 묻던 탭이 다른 길로 사라졌으면 답은 오지 않는다.
        let tabs = &window.tabs;
        for closing in &mut window.closings {
            closing
                .asked
                .take_if(|ask| !tabs.iter().any(|t| t.id == ask.tab));
        }
        let mut at = 0;
        while let Some(closing) = window.closings.get_mut(at) {
            if closing.asked.is_some() {
                at += 1;
                continue;
            }
            let (whole, reason) = (closing.whole(), closing.reason);
            let queued = closing.queue.pop_front();
            let candidate = if whole {
                // 다른 닫기가 묻고 있는 탭은 그 답을 기다린다. 그사이 새로 들어온 탭(에이전트의 `project_open`)도 닫는다.
                window.tabs.iter().find(|t| !window.is_asked(&t.id))
            } else {
                queued
                    .as_deref()
                    .and_then(|id| window.entry(id))
                    .filter(|t| !window.is_asked(&t.id))
            };
            let Some(entry) = candidate else {
                if whole {
                    at += 1;
                } else if queued.is_none() {
                    window.closings.remove(at);
                }
                continue;
            };
            let tab = entry.id.clone();
            let answers = entry.answers();
            window.closings[at].asked = Some(Ask {
                tab: tab.clone(),
                request,
                acked: !answers,
                round: 0,
                native: false,
            });
            self.next_request = request;
            if !answers {
                return Step::Unasked { tab, request };
            }
            return Step::Ask {
                tab,
                request,
                reason,
            };
        }
        Step::Idle
    }

    fn ask_mut(&mut self, tab: &str, request: u64) -> Option<&mut Ask> {
        self.window_of_mut(tab)?
            .closings
            .iter_mut()
            .filter_map(|c| c.asked.as_mut())
            .find(|ask| ask.tab == tab && ask.request == request)
    }

    /// 닫아도 된다는 답이 왔다. 지금 기다리는 요청이 아니면 `None`(이미 거뒀다). 창 전체도 닫는 중이면 그 까닭을 돌려준다.
    pub fn answered(&mut self, tab: &str, request: u64) -> Option<CloseReason> {
        self.ask_mut(tab, request)?;
        let window = self.window_of_mut(tab)?;
        let mut reason = CloseReason::Tab;
        for closing in &mut window.closings {
            closing.asked.take_if(|ask| ask.tab == tab);
            if closing.whole() {
                reason = closing.reason;
            }
        }
        Some(reason)
    }

    /// 그 탭이 지금 답을 기다리는 요청 번호.
    pub fn asked(&self, tab: &str) -> Option<u64> {
        let ask = self.window_of(tab)?.asks().find(|ask| ask.tab == tab)?;
        Some(ask.request)
    }

    /// 그 탭에 새 문서가 떴다. 옛 문서에 묻던 것이 있으면 답이 오지 않을 그 요청을 돌려준다. 네이티브 대화상자가 묻고 있으면
    /// 답은 거기서 온다.
    pub fn page_started(&mut self, tab: &str) -> Option<u64> {
        let entry = self.entry_mut(tab)?;
        entry.guarded = false;
        entry.hung = false;
        entry.marks = TabMarks::default();
        self.asked(tab).filter(|_| !self.asks_natively(tab))
    }

    /// 그 탭을 두고 네이티브 대화상자가 떠 있다.
    pub fn asks_natively(&self, tab: &str) -> bool {
        self.window_of(tab)
            .is_some_and(|w| w.asks().any(|ask| ask.tab == tab && ask.native))
    }

    /// 그 요청을 네이티브 대화상자로 묻기 시작한다. 이미 거둔 요청이면 거짓.
    pub fn ask_natively(&mut self, tab: &str, request: u64) -> bool {
        let hung = self.entry(tab).is_some_and(|e| e.hung);
        let Some(ask) = self.ask_mut(tab, request) else {
            return false;
        };
        ask.native = true;
        // 이제 답은 사람에게 달렸다 — 받음의 시한이 지나도 멈춘 것이 아니다. 멈춘 탭만은 그대로 둔다: 다시 닫으려 해도 보이지 않게
        // ([`Model::start_closing`]) — 탭 줄을 그리지 못한다.
        ask.acked = !hung;
        true
    }

    /// 웹뷰가 물음을 받았다. 웹뷰가 물을 요청이 아니면(그사이 거뒀다 · 네이티브 대화상자가 묻고 있다) 거짓이다.
    pub fn ack(&mut self, tab: &str, request: u64) -> bool {
        // 거둔 요청이어도 페이지가 깨어난 것은 맞다.
        if let Some(entry) = self.entry_mut(tab) {
            entry.hung = false;
        }
        let Some(ask) = self.ask_mut(tab, request).filter(|ask| !ask.native) else {
            return false;
        };
        ask.acked = true;
        true
    }

    /// 그 요청을 아직 기다리는데 웹뷰가 받았다고도 하지 않았으면 멈춘 탭으로 적고 참을 돌려준다 — 부른 쪽이 네이티브로
    /// 묻는다. `round` 는 그 시한이 시작된 기다림이다. 그사이 죽은 탭이면 거짓이다: 묻는 것은 `on_process_gone` 이 한다.
    pub fn mark_hung(&mut self, tab: &str, request: u64, round: u32) -> bool {
        if self.entry(tab).is_none_or(|e| e.dead) {
            return false;
        }
        let waiting = |ask: &&mut Ask| !ask.acked && ask.round == round;
        let Some(ask) = self.ask_mut(tab, request).filter(waiting) else {
            return false;
        };
        ask.native = true;
        self.entry_mut(tab).expect("found above").hung = true;
        true
    }

    /// 그 탭에 묻던 닫기를 거둔다. 그 탭이 남으므로 창 전체의 닫기도 함께 거둔다. 다른 탭만 닫는 것은 그대로 간다.
    pub fn withdraw(&mut self, tab: &str) -> Withdrawn {
        let Some(window) = self.window_of_mut(tab) else {
            return Withdrawn::default();
        };
        let whole = window.closings.iter().any(Closing::whole);
        let landed_here = window.active == tab
            && window
                .closings
                .iter()
                .any(|c| c.whole() && c.started_on != tab);
        window
            .closings
            .retain(|c| !c.whole() && c.asked.as_ref().is_none_or(|ask| ask.tab != tab));
        Withdrawn { whole, landed_here }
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

    /// 끝내려고 건 닫기를 모든 창에서 그만둔다. 이미 물은 탭의 답은 그 탭만 닫는다. 끝내는 중이 아니었으면 거짓.
    pub fn stop_quit_closings(&mut self) -> bool {
        if !self.quitting {
            return false;
        }
        for closing in self.windows.iter_mut().flat_map(|w| &mut w.closings) {
            if closing.reason == CloseReason::Quit {
                closing.reason = CloseReason::Tab;
            }
        }
        true
    }

    /// 끝내기를 거뒀다. 거둘 것이 있었으면 참.
    pub fn thaw(&mut self) -> bool {
        self.quitting = false;
        self.frozen.take().is_some()
    }
}
