// 프로젝트 창의 워크트리별 탭 묶음(결정 M1-D19, 04-features.md 「워크트리 경로 처리 (F2-5)」): 열린 탭 · 활성 탭 · 커서 · 스크롤 ·
// 트리 펼침을 활성 워크트리(`ActiveWorktree.top`, 메인 체크아웃은 `undefined`)마다 프로젝트 상태(project-state.ts)에 둔다.
//
// - 창이 받은 열기 요청(src/project-open.ts)을 여기서 차례로 처리한다. 요청의 워크트리가 지금 것과 다르면 바꾼다: 지금 묶음을 저장 →
//   탭을 모두 닫는다(에디터의 닫기 길 `closeTabs` — 미저장이 있으면 M1-13 의 [저장] [저장 안 함] [취소] 를 묻는다. 취소하면 바꾸지
//   않고 요청도 버린다) → 활성 워크트리를 바꾼다 → 그 워크트리의 묶음을 연다 → 요청의 파일을 연다.
// - 창이 처음 열리면 활성 워크트리의 묶음을 연다. 첫 요청이 다른 워크트리를 가리키면 그 묶음만 연다(쓸데없이 열었다 닫지 않게).
// - 탭은 에디터의 공개 열기 길(`workspace.open`)로 다시 연다. 열기 전에 파일이 아직 있는지 보고(`exists`), 사라진 파일의 탭은 조용히
//   건너뛴다 — 열기 실패 알림을 띄우지 않는다. 분할(에디터 그룹 여럿)은 빈 그룹을 먼저 세우고(editor-split.ts) 탭을 제 그룹에 연다.
//   탭이 하나도 열리지 않은 그룹은 닫는다.
// - 새 창(tab-windows.ts)에 있던 탭은 본 창의 탭으로 담는다 — 첫 그룹의 탭 뒤에. 다시 켰을 때 창을 멋대로 열지 않는다. 저장본의 꼴은
//   그대로라 새 창을 모르는 버전도 그 탭을 연다.
// - DB 문서 탭(src/db/documents/spec.ts)도 묶음에 담는다 — 문서의 꼴(`db`)과 탭 이름을 함께. 다시 열 때는 파일을 보지 않고 탭만
//   연다(`openTab`) — 연결 · 세션 RPC 는 부르지 않는다(결정 M3-D13, 문서가 [연결] 을 기다린다). git 문서 탭은 담지 않는다.
// - 탭은 그 탭을 연 워크트리로 다시 연다(`TabState.worktree`) — ⌘E · Search Everywhere 는 활성 워크트리를 바꾸지 않고 다른
//   워크트리의 파일을 연다(M1-19). 그 워크트리가 사라졌으면 열기 실패 알림이 뜬다(M1-19 의 「열 수 없음」). 묶음의 워크트리로 바꿔
//   열지 않는다.
// - 저장은 바뀔 때마다(탭 열기 · 닫기 · 활성 · 이동, 커서, 트리 펼침) 잠깐 모아(`SAVE_DELAY_MS`) 묶음을 다시 만든다. 스크롤은
//   이벤트가 없어 그때 · 창을 닫을 때(`flush`) 읽는다. 바꾸는 · 여는 동안에는 만들지 않는다 — 닫히는 탭이 저장본을 비우지 않게.
// - 탭의 커서 · 맨 위 줄은 뷰가 있으면 뷰에서, 없으면(아직 읽는 중) 마지막으로 알던 값이다.
// - **다른 머신의 체크아웃**(18-m7-plan M7-11 ②): 열쇠(`WorktreeKey`)는 체크아웃 열쇠다(checkout/checkout.ts — 다른 머신이면 머신이
//   붙은 꼴). 활성 체크아웃을 바꾸는 절차는 워크트리 전환과 같지만 **닫는 탭은 떠나는 체크아웃 머신의 탭뿐이다** — 활성 체크아웃과
//   다른 머신의 탭(그 머신 연결로 연 탭)은 남는다. 그래서 묶음에도 그 체크아웃 머신의 탭만 담는다.

import { EditorView } from "@codemirror/view";
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import {
  copyTab,
  editorPanels,
  isDbTab,
  isEditorPanel,
  isFileTab,
  openTab,
  tabParams,
  targetGroup,
  togglePinned,
} from "../editor/editor-tabs";
import { type Cursor, cursorOf, type EditorWorkspace } from "../editor/editor-workspace";
import type { FileTreeModel } from "../file-tree/tree-model";
import { checkoutOfKey, machineOf } from "../checkout/checkout";
import { requestedWorktree } from "../open-with/active-worktree";
import type { ProjectOpen } from "../project-open";
import { isTabWindowGroup } from "./dock-groups";
import { buildEditorSplit, readEditorSplit } from "./editor-split";
import type { ProjectState, TabState, WorktreeKey, WorktreeState } from "./project-state";

export const SAVE_DELAY_MS = 200;

/** 탭의 머신(경로 · 워크트리 열쇠에 붙은 머신). */
function panelMachine(panel: IDockviewPanel): string {
  const { path, worktree } = tabParams(panel);
  return machineOf(path, worktree);
}

/** 뷰의 맨 위 줄(1부터). */
export function topLine(view: EditorView): number {
  const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
  return view.state.doc.lineAt(block.from).number;
}

/** `top` 줄을 화면 맨 위로. */
function scrollToLine(view: EditorView, top: number) {
  const doc = view.state.doc;
  const line = doc.line(Math.min(Math.max(1, top), doc.lines));
  view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start" }) });
}

export interface WorktreeSessionDeps {
  api: DockviewApi;
  workspace: EditorWorkspace;
  state: ProjectState;
  tree: FileTreeModel;
  /** 지금 트리가 어느 워크트리의 것인가(file-tree/project-view.tsx 의 `treeScope`). 다르면 트리 펼침을 저장하지 않는다. */
  treeWorktree(): WorktreeKey;
  activeWorktree(): WorktreeKey;
  setActiveWorktree(top: WorktreeKey): void;
  /**
   * 그 워크트리에 파일이 아직 있는가. Host 가 「없다」 고 답했을 때만 `false` 다 — 워크트리가 사라진 것 같은 그 밖의 실패는 `true`
   * 로 두어 열기 길이 알리게 한다(머리 주석).
   */
  exists(path: string, worktree: WorktreeKey): Promise<boolean>;
  log?(message: string): void;
  delayMs?: number;
  /**
   * 다시 연 창이 열 체크아웃 — 저장본의 마지막 활성 체크아웃(V1 실기 1회차 O-6). 열 수 없으면(그 머신이 묶음에서 빠졌다) 까닭을
   * 알리고 없음을 돌려준다. 없으면 지금 활성 체크아웃(메인)으로 연다.
   */
  resume?(): WorktreeKey;
  /**
   * 그 체크아웃이 아직 있는가 — Host 가 「없다」 고 답했을 때만 `false`. 끊긴 머신은 붙을 때까지 기다리므로 창은 이것을 기다리지 않고
   * 그 체크아웃으로 먼저 연다.
   */
  checkoutExists?(key: WorktreeKey): Promise<boolean>;
  /** 이어 연 체크아웃이 없어져 메인으로 돌아왔다(한 줄 알림). */
  onCheckoutGone?(key: WorktreeKey): void;
  /** 뷰가 생길 때까지 기다리는 한 걸음(시험이 바꾼다). */
  nextFrame?: () => Promise<void>;
  /**
   * 앞 세션이 받은 요청을 다 처리할 때까지(앞 세션의 `idle()`). StrictMode 는 effect 를 해제했다 다시 걸어 세션이 둘 생긴다 — 앞
   * 세션이 붙자마자 받은 요청을 마저 처리한 뒤에 이 세션이 시작해야 순서가 섞이지 않는다.
   */
  after?: Promise<void>;
}

export function createWorktreeSession(deps: WorktreeSessionDeps) {
  const { api, workspace, state, tree } = deps;
  const delayMs = deps.delayMs ?? SAVE_DELAY_MS;
  const nextFrame =
    deps.nextFrame ??
    (() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  /** 화면에 있는 묶음. 아직 아무것도 열지 않았으면 `undefined`. */
  let shown: { key: WorktreeKey } | undefined;
  /** 바꾸는 · 여는 중. 그동안은 저장하지 않는다. */
  let busy = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  /** 탭(패널 id) → 마지막으로 알던 커서 · 맨 위 줄. */
  const known = new Map<string, { cursor?: Cursor; top?: number }>();
  const queue: ProjectOpen[] = [];
  let chain: Promise<void> = deps.after ?? Promise.resolve();

  /** 탭 하나를 저장할 꼴로. */
  function tabState(panel: IDockviewPanel, key: WorktreeKey): TabState {
    const { path, worktree, preview, pinned, db } = tabParams(panel);
    if (db)
      return {
        path,
        db,
        ...(panel.title !== undefined && { title: panel.title }),
        ...(worktree !== key && { worktree: worktree ?? null }),
        ...(preview && { preview: true }),
        ...(pinned && { pinned: true }),
      };
    const view = workspace.view(panel.id);
    const last = known.get(panel.id);
    const cursor = view ? cursorOf(view) : last?.cursor;
    const top = view ? topLine(view) : last?.top;
    return {
      path,
      ...(worktree !== key && { worktree: worktree ?? null }),
      ...(preview && { preview: true }),
      ...(pinned && { pinned: true }),
      ...(cursor && { cursor }),
      ...(top !== undefined && top > 1 && { top }),
    };
  }

  function snapshot(key: WorktreeKey): Omit<WorktreeState, "usedAt"> {
    const grid = api.groups.filter((g) => g.api.location.type === "grid");
    const panels = [...grid, ...api.groups.filter(isTabWindowGroup)]
      .flatMap((g) => g.panels)
      // git 문서 탭은 묶음에 담지 않는다(src/git/documents/spec.ts) — 다시 시작해도 되살리지 않는다.
      .filter((p) => isEditorPanel(p) && (isFileTab(p) || isDbTab(p)))
      // 그 체크아웃 머신의 탭만 — 다른 머신의 탭은 활성 체크아웃을 바꿔도 남는다(머리 주석).
      .filter((p) => panelMachine(p) === checkoutOfKey(key).machine);
    // 어느 창이 앞에 있든 마지막으로 쓴 탭이다.
    const active = isEditorPanel(api.activePanel) ? api.activePanel : workspace.activeTab();
    // 툴 윈도우와 섞인 가운데 그룹도 에디터 탭이 있으면 에디터 그룹이다.
    const groups = [
      ...new Set(panels.filter((p) => !isTabWindowGroup(p.group)).map((p) => p.group.id)),
    ];
    const split = readEditorSplit(api, groups);
    const tabs = panels.map((panel): TabState => ({
      ...tabState(panel, key),
      ...(split && { group: Math.max(0, groups.indexOf(panel.group.id)) }),
      ...(split &&
        !isTabWindowGroup(panel.group) &&
        panel.group.activePanel === panel && { shown: true }),
    }));
    const root = tree.getRoot();
    const treeState =
      root !== undefined && deps.treeWorktree() === key
        ? { root, expanded: tree.expandedPaths() }
        : state.bundle(key)?.tree;
    const index = active ? panels.indexOf(active) : -1;
    return {
      tabs,
      ...(index >= 0 && { active: index }),
      ...(split && { split }),
      ...(treeState && { tree: treeState }),
    };
  }

  function save() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!shown || busy > 0 || disposed) return;
    state.setBundle(shown.key, snapshot(shown.key));
  }

  function changed() {
    if (!shown || busy > 0) return;
    timer ??= setTimeout(save, delayMs);
  }

  async function whenView(panelId: string): Promise<EditorView | undefined> {
    for (let i = 0; i < 600 && !disposed && api.getPanel(panelId); i++) {
      const view = workspace.view(panelId);
      if (view) return view;
      await nextFrame();
    }
    return undefined;
  }

  /** 그 워크트리의 묶음을 연다(지금 탭이 없다고 본다). */
  async function restore(key: WorktreeKey) {
    busy++;
    let groups = new Map<number, DockviewGroupPanel>();
    try {
      const bundle = state.bundle(key);
      if (bundle?.tree) void tree.restoreExpanded(bundle.tree.root, bundle.tree.expanded);
      const opened: (IDockviewPanel | undefined)[] = [];
      if (bundle?.split && bundle.tabs.length > 0)
        groups = buildEditorSplit(api, bundle.split, targetGroup(api, workspace.recent()));
      // 해제된 뒤에도 끝까지 연다 — 받은 요청은 이 세션이 마저 처리한다(`after`).
      for (const tab of bundle?.tabs ?? []) {
        const worktree = tab.worktree === undefined ? key : (tab.worktree ?? undefined);
        const spot = tab.group === undefined ? undefined : groups.get(tab.group);
        const group = spot && api.getGroup(spot.id) ? spot : undefined;
        // 여는 길은 활성 그룹에 연다(editor-tabs.ts 의 `targetGroup`). 기다리는 동안 먼저 연 탭이 포커스를 받아 활성 그룹이 바뀔 수
        // 있어, 여는 자리마다 다시 고르고 다른 그룹에 열렸으면 옮긴다.
        const settleIn = (panel: IDockviewPanel | undefined) => {
          if (group && panel && panel.group !== group) panel.api.moveTo({ group });
        };
        if (tab.db) {
          group?.api.setActive();
          const { panel } = openTab(api, {
            path: tab.path,
            worktree,
            machine: checkoutOfKey(key).machine,
            db: tab.db,
            title: tab.title,
            preview: tab.preview,
            recent: workspace.recent(),
          });
          settleIn(panel);
          opened.push(panel);
          if (tab.pinned && !tabParams(panel).pinned) togglePinned(panel);
          continue;
        }
        if (!(await deps.exists(tab.path, worktree))) {
          deps.log?.(`skipped a saved tab, the file is gone: ${tab.path}`);
          opened.push(undefined);
          continue;
        }
        group?.api.setActive();
        // 같은 파일을 두 그룹이 보이고 있었으면 여는 길은 먼저 연 탭으로 간다 — 이 그룹에 그 탭의 짝을 둔다.
        const twin = opened.find(
          (p) => p && group && p.group !== group && tabParams(p).path === tab.path,
        );
        if (twin && group) copyTab(api, twin, { referenceGroup: group.id });
        // 저장본은 그 체크아웃 머신의 탭이다(접두 없는 경로면 그 머신 — 이 머신 묶음이면 `local`).
        const panel = await workspace.open({
          path: tab.path,
          worktree,
          machine: checkoutOfKey(key).machine,
          preview: tab.preview,
          line: tab.cursor?.line,
          column: tab.cursor?.column,
          // 여러 그룹의 탭이 함께 보인다 — 늦게 그려진 뷰가 활성 탭의 포커스를 가져가지 않게. 포커스는 아래에서 활성 탭에만 준다.
          keepFocus: true,
        });
        settleIn(panel);
        opened.push(panel);
        if (!panel) continue;
        known.set(panel.id, { cursor: tab.cursor, top: tab.top });
        if (tab.pinned && !tabParams(panel).pinned) togglePinned(panel);
        const top = tab.top;
        if (top !== undefined)
          void whenView(panel.id).then((view) => view && scrollToLine(view, top));
      }
      for (const [i, tab] of (bundle?.tabs ?? []).entries()) {
        const panel = opened[i];
        if (tab.shown && panel && api.getPanel(panel.id)) panel.api.setActive();
      }
      const active = bundle?.active !== undefined ? opened[bundle.active] : undefined;
      if (active && api.getPanel(active.id)) {
        active.api.setActive();
        workspace.focus(active.id);
      }
    } finally {
      for (const group of groups.values())
        if (group.panels.length === 0 && api.getGroup(group.id)) api.removeGroup(group);
      busy--;
      shown = { key };
    }
  }

  /** 활성 워크트리를 바꾼다(머리 주석). 바꿨으면 `true`, 미저장 확인을 취소했으면 `false`. */
  async function switchTo(key: WorktreeKey): Promise<boolean> {
    if (shown && shown.key === key) return true;
    save();
    busy++;
    try {
      const leaving = checkoutOfKey(shown ? shown.key : deps.activeWorktree()).machine;
      const closing = editorPanels(api).filter((p) => panelMachine(p) === leaving);
      if (!(await workspace.closeTabs(closing))) return false;
      known.clear();
      deps.setActiveWorktree(key);
      state.setLastActive(key);
    } finally {
      busy--;
    }
    await restore(key);
    save();
    return true;
  }

  async function handle(open: ProjectOpen) {
    const next = requestedWorktree(open);
    if (next.change) {
      if (!(await switchTo(next.top))) {
        deps.log?.("kept the worktree: closing its tabs was cancelled");
        return;
      }
    } else if (!shown) await restore(deps.activeWorktree());
    if (!open.file) return;
    // 창의 열기 요청은 요청의 체크아웃 머신의 파일이다(CLI · OS 요청은 이 머신 — 워크트리 열쇠가 접두 없음). 체크아웃을 실은 요청
    // (원격 셸의 `pitwall <파일>` — 파일은 **그 머신의** 경로다)은 활성 체크아웃을 바꾸지 않고 그 체크아웃의 탭으로 연다(M7-11b).
    // 그 머신의 접두는 열기 입구가 붙인다(`qualifyOpen` — 머신을 주면 그 머신으로).
    const target = open.checkout
      ? {
          machine: open.checkout.machine,
          path: open.file,
          worktree: open.checkout.worktree ?? undefined,
        }
      : {
          machine: checkoutOfKey(open.worktree).machine,
          path: open.file,
          worktree: open.worktree,
        };
    const panel = await workspace.openRequested({
      ...target,
      line: open.line,
      column: open.col,
    });
    // 뷰가 생기기 전(문서를 읽는 중)에 저장해도 요청의 줄이 남게.
    if (panel && open.line !== undefined)
      known.set(panel.id, { cursor: { line: open.line, column: open.col ?? 1 } });
  }

  function enqueue(step: () => Promise<void>) {
    chain = chain
      .then(step)
      .catch((e: unknown) => console.warn("[session] worktree session step failed", e));
  }

  const subscriptions = [
    api.onDidAddPanel(changed),
    api.onDidRemovePanel((panel) => {
      known.delete(panel.id);
      changed();
    }),
    api.onDidActivePanelChange(changed),
    api.onDidLayoutChange(changed),
  ];
  const offCursor = workspace.onCursor((panelId, cursor) => {
    known.set(panelId, { ...known.get(panelId), cursor });
    changed();
  });
  const offTree = tree.subscribe(changed);

  return {
    /**
     * 창의 열기 요청을 받기 시작한다(`inbox.connect` 를 넘긴다). 처음에 활성 워크트리의 묶음을 연다 — 붙자마자 받은 첫 요청이
     * 다른 워크트리면 그것만 연다. 해제 함수를 돌려준다.
     */
    start(connect: (onOpen: (open: ProjectOpen) => void) => () => void): () => void {
      enqueue(async () => {
        const first = queue[0] && requestedWorktree(queue[0]);
        if (shown || (first?.change && first.top !== deps.activeWorktree())) return;
        // 마지막 활성 체크아웃으로 먼저 연다 — 그 머신이 끊겨 있어도(그 체크아웃의 「연결 끊김」 안내가 [다시 시도] 를 보인다). 없어진
        // 것이 확인되면 메인으로 돌아온다.
        const start = deps.activeWorktree();
        const resumed = deps.resume?.();
        const resuming = resumed !== undefined && resumed !== start;
        if (resuming) deps.setActiveWorktree(resumed);
        await restore(deps.activeWorktree());
        if (!resuming || !deps.checkoutExists) return;
        void deps.checkoutExists(resumed).then((exists) => {
          if (exists) return;
          enqueue(async () => {
            if (disposed || deps.activeWorktree() !== resumed) return;
            if (await switchTo(start)) deps.onCheckoutGone?.(resumed);
          });
        });
      });
      return connect((open) => {
        queue.push(open);
        enqueue(() => handle(queue.shift()!));
      });
    },

    /** 기다리던 저장을 지금 한다(창을 닫기 전). */
    flush: save,

    /** 지금 처리 중인 요청이 끝날 때까지(시험). */
    idle: (): Promise<void> => chain,

    /** 구독을 걷는다. 이미 받은 요청은 마저 처리하고, 그 뒤에 한 번 저장하고 멈춘다(`after`). */
    dispose() {
      for (const s of subscriptions) s.dispose();
      offCursor();
      offTree();
      chain = chain
        .then(() => {
          save();
          disposed = true;
        })
        .catch((e: unknown) => {
          disposed = true;
          console.warn("[session] could not save the tab set", e);
        });
    },
  };
}

export type WorktreeSession = ReturnType<typeof createWorktreeSession>;
