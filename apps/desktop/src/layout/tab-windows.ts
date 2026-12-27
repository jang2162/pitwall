// 에디터 탭의 새 창(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). dockview 의 popout 그룹이다 — `window.open` 으로 연 빈 창에 이 페이지가
// 탭 줄과 편집기를 그대로 옮겨 그린다. 편집기를 다시 만들지 않으므로 저장하지 않은 글 · 되돌리기 기록 · 언어 세션이 남는다. 창을 여닫는
// 네이티브 쪽은 src-tauri/src/tabs/popout.rs 다.
//
// - **창이 사라지기 전에 탭을 옮긴다.** 창이 사라지면 브라우저가 그 문서에 든 요소의 사건 듣기를 모두 뗀다 — 뒤늦게 옮긴 탭은 글은 쳐져도 단추 · 메뉴가
//   듣지 않는다. 닫기 단추는 앱이 먼저 알려 주고(`onClosing`), 그 밖의 길은 `pagehide` 에서 옮긴다. 둘 다 놓친 탭은 새로 그린다(revive.tsx).
// - 창이 닫히면(닫기 단추 · 이 페이지가 닫음) 그 안의 탭은 떠나온 그룹으로 돌아온다. dockview 에 맡기지 않는다 — 돌아갈 그룹이 없으면
//   grid 의 뿌리에 새 자리를 만들어 뼈대(project-layout.ts 머리 주석)를 깨뜨린다.
// - 페이지가 `window.close()` 로 닫아도 네이티브 창은 빈 채로 남는다 — 앱에 없애 달라고 한다. 그 창의 label 은 연 직후에 받아 둔다(`claim`).
// - 창은 하나씩 연다. 앞의 것이 열리는 동안 온 것은 기다렸다 열지 않고 그만둔다.

import { invoke } from "@tauri-apps/api/core";
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import { isEditorPanel } from "../editor/editor-tabs";
import { TAB_WINDOW_CLOSING_EVENT } from "../tabs/contract";
import { subscribe } from "../tabs/native";
import {
  addWindow,
  isVisible,
  onEachWindow,
  pageDocument,
  pageWindow,
  raiseWindowOf,
} from "../window/app-windows";
import { settleWindows } from "../window/settle";
import { onDragOutside, type ScreenPoint } from "./dock-drag";
import { EDITOR_AREA_GROUP, isEditorGroup, isTabWindowGroup, newEditorGroup } from "./dock-groups";
import { revive } from "./revive";

/** 새 창의 페이지(public/tab-window.html). 앱은 이 주소만 연다. */
export const TAB_WINDOW_PAGE = "/tab-window.html";

/** 열리기를 기다리는 시간. 넘으면 닫고 탭을 되돌린다. */
const OPEN_LIMIT_MS = 10_000;

/**
 * 새 창의 자리를 앱에 묻고 기다리는 시간. 넘으면 어림한 자리에 연다. 브라우저는 사람의 손짓 뒤 잠깐 동안만 창을 열게 한다(WebKit 은 1초쯤) —
 * 그보다 짧아야 한다.
 */
const ASK_LIMIT_MS = 500;

/** 어림한 자리. 주 화면의 메뉴 막대(노치가 있으면 38px) 아래에 제목 줄이 보인다. */
const ROUGHLY = { left: 48, top: 48 };

export interface TabWindowBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TabWindowsNative {
  /**
   * 메뉴로 여는 새 창의 상자: 지금 창 옆, 그 창이 있는 화면 안. `from` 은 탭이 든 새 창의 label(본 창이면 없다). 페이지의 `screenX` · `screenY` 로
   * 정하지 않는다 — macOS 의 웹뷰는 제 창의 자리를 몰라 0 과 화면의 높이를 준다.
   */
  beside(
    from: string | null,
    size: { width: number; height: number },
  ): Promise<TabWindowBox | null>;
  /** 이 페이지가 방금 연 창의 label. `place` 는 연 상자다 — Linux 의 웹뷰는 앱에 그것을 알려 주지 않는다. */
  claim(place: TabWindowBox): Promise<string | null>;
  /** 이 페이지가 닫은 창을 없앤다. */
  close(window: string): Promise<void>;
  /** 이 페이지의 새 창을 앞으로 가져온다. */
  raise(window: string): Promise<void>;
  /** 사람이 이 페이지의 새 창을 닫는다(label). 창은 `close` 를 부를 때까지 잠깐 기다린다. 해제 함수를 돌려준다. */
  onClosing(listener: (window: string) => void): () => void;
}

export const tauriTabWindows: TabWindowsNative = {
  beside: (from, size) => invoke<TabWindowBox | null>("tab_window_beside", { from, ...size }),
  claim: (place) => invoke<string | null>("tab_window_claim", { place }),
  close: (window) => invoke("tab_window_close", { window }),
  raise: (window) => invoke("tab_window_raise", { window }),
  onClosing: (listener) => subscribe<string>(TAB_WINDOW_CLOSING_EVENT, listener),
};

interface TabWindow {
  label?: Promise<string | null>;
  /** 첫 탭이 떠나온 그룹. */
  from?: string;
  /** 창이 사라지면 `Window` 에 물을 수 없어 적어 둔다. */
  document?: Document;
  /** 페이지의 창 목록에서 뺀다. */
  forget?: () => void;
}

const reserved = new WeakMap<Window, number>();

/**
 * 새 창의 아래를 `height` 만큼 비운다(상태바). dockview 는 새 창의 도킹 영역을 창의 `innerHeight` 로 잡고 여백을 받지 않는다 — 그 값을 줄여
 * 보이고 다시 재게 한다(상자의 높이는 styles.css 의 `.dv-popout-window`). 창의 진짜 높이는 `documentElement.clientHeight` 다.
 */
export function reserveBottom(own: Window, height: number) {
  if ((reserved.get(own) ?? 0) === height) return;
  if (!reserved.has(own))
    Object.defineProperty(own, "innerHeight", {
      configurable: true,
      get: () => heightOf(own) - (reserved.get(own) ?? 0),
    });
  reserved.set(own, height);
  if (!own.closed) own.dispatchEvent(new Event("resize"));
}

const heightOf = (own: Window) => own.document.documentElement.clientHeight;

/** 다른 창에서 끌어온 탭을 받을 그룹의 표지(styles.css). */
const DROP_MARK = "data-window-drop";

/** 새 창의 크기. 편집기 하나를 읽고 고치기 좋은 만큼. */
const SIZE = { min: { width: 480, height: 320 }, max: { width: 1100, height: 900 } };
/** 놓은 자리가 탭 줄의 첫 탭 위가 되게 한다. */
const GRIP = { x: 60, y: 14 };

/** 탭이 있던 그룹만 한 크기. */
function sizeFor(panel: IDockviewPanel) {
  const { width, height } = panel.group.element.getBoundingClientRect();
  const fit = (value: number, min: number, max: number) =>
    Math.round(Math.min(max, Math.max(min, value)));
  return {
    width: fit(width, SIZE.min.width, SIZE.max.width),
    height: fit(height, SIZE.min.height, SIZE.max.height),
  };
}

/** 탭을 놓은 자리(화면 좌표)의 상자. */
const boxAt = (panel: IDockviewPanel, at: ScreenPoint): TabWindowBox => ({
  left: Math.round(at.x - GRIP.x),
  top: Math.round(at.y - GRIP.y),
  ...sizeFor(panel),
});

export function createTabWindows(
  api: DockviewApi,
  {
    native = tauriTabWindows,
    limitMs = OPEN_LIMIT_MS,
    askMs = ASK_LIMIT_MS,
    onMoved,
  }: {
    native?: TabWindowsNative;
    limitMs?: number;
    askMs?: number;
    /** 끌어서 옮긴 뒤. `ok` 가 `false` 면 새 창을 열지 못했다. */
    onMoved?(panel: IDockviewPanel, ok?: boolean): void;
  } = {},
) {
  const windows = new Map<Window, TabWindow>();
  let opening = false;

  function home(from: string | undefined): DockviewGroupPanel {
    const left = from === undefined ? undefined : api.groups.find((g) => g.id === from);
    if (left && isEditorGroup(left)) return left;
    return api.groups.find(isEditorGroup) ?? newEditorGroup(api);
  }

  /** 탭들을 차례 · 앞 탭 그대로 본 창에 넣는다. */
  function bringHome(panels: readonly IDockviewPanel[], from: string | undefined) {
    if (panels.length === 0) return;
    const front = panels.find((p) => p.group.activePanel === p) ?? panels[0]!;
    const group = home(from);
    for (const panel of panels) panel.api.moveTo({ group });
    front.api.setActive();
    settleWindows();
  }

  function raise(window: Window) {
    void windows
      .get(window)
      ?.label?.then((label) => (label === null ? undefined : native.raise(label)))
      .catch((e: unknown) => console.warn("[layout] could not raise a tab window", e));
  }

  /** 창이 사라졌다고 앱에 알린다. */
  function drop(window: Window) {
    const known = windows.get(window);
    windows.delete(window);
    known?.forget?.();
    void known?.label
      ?.then((label) => (label === null ? undefined : native.close(label)))
      .catch((e: unknown) => console.warn("[layout] could not close a tab window", e));
  }

  const added = api.onDidAddPopoutGroup(({ window: opened }) => {
    windows.set(opened, {
      ...windows.get(opened),
      document: opened.document,
      forget: addWindow(opened, () => raise(opened)),
    });
    opened.addEventListener("pagehide", () => empty(opened), { once: true });
    settleWindows();
  });
  /** 창의 탭을 모두 본 창으로 옮기고 창을 치운다. `lost` 면 이미 사라진 창에서 건지는 것이다. */
  function empty(window: Window, lost = false) {
    const known = windows.get(window);
    if (!known) return;
    const doc = known.document;
    const panels = api.groups
      .filter((g) => isTabWindowGroup(g) && doc && g.element.ownerDocument === doc)
      .flatMap((g) => g.panels);
    bringHome(panels, known.from);
    if (lost && panels.length > 0) {
      console.warn("[layout] a tab window went away with its tabs; drawing them again");
      revive(panels.map((p) => p.id));
    }
    drop(window);
  }
  const closing = api.onWillClosePopoutWindow(({ window }) => empty(window, window.closed));
  const stopClosing = native.onClosing((label) => {
    for (const [window, known] of windows)
      void known.label?.then((own) => own === label && empty(window)).catch(() => {});
  });

  // 가려져 있던 탭은 보일 때에야 그 창의 문서에 든다.
  const moved = api.onDidLayoutChange(() => {
    if (windows.size === 0) return;
    settleWindows();
  });

  // 창을 넘는 끌기. 브라우저의 끌기는 창 하나에서 일어나므로 다른 창의 어디 위인지는 화면 좌표로 셈한다.
  const frames = new WeakMap<Window, { x: number; y: number }>();
  const stopFrames = onEachWindow((w) => {
    const seen = (e: PointerEvent) =>
      void frames.set(w, {
        x: e.screenX - e.clientX - w.screenX,
        y: e.screenY - e.clientY - w.screenY,
      });
    w.addEventListener("pointermove", seen, { capture: true, passive: true });
    return () => w.removeEventListener("pointermove", seen, { capture: true });
  });
  /** 창 틀의 두께. 마우스가 지나간 적이 없는 창은 크기의 차이로 짐작한다. */
  const frameOf = (w: Window) => {
    const side = Math.max(0, (w.outerWidth - w.innerWidth) / 2);
    return frames.get(w) ?? { x: side, y: Math.max(0, w.outerHeight - heightOf(w) - side) };
  };
  /** 화면의 그 자리에 있는 이 페이지의 다른 창과, 거기서 탭을 받을 그룹. 받지 않는 자리(툴 윈도우)면 그룹이 없다. */
  function under(from: Document, { x, y }: ScreenPoint) {
    // 겹친 창의 앞뒤는 알 수 없다. 작은 쪽인 새 창을 먼저 본다.
    for (const w of [...windows.keys(), pageWindow]) {
      if (w.document === from || !isVisible(w)) continue;
      const frame = frameOf(w);
      const at = { x: x - w.screenX - frame.x, y: y - w.screenY - frame.y };
      if (at.x < 0 || at.y < 0 || at.x >= w.innerWidth || at.y >= heightOf(w)) continue;
      const element = w.document.elementFromPoint(at.x, at.y)?.closest(".dv-groupview");
      const group = api.groups.find((g) => g.element === element);
      const takes =
        group &&
        (isEditorGroup(group) || isTabWindowGroup(group) || group.id === EDITOR_AREA_GROUP);
      return { group: takes ? group : undefined };
    }
    return undefined;
  }
  let lit: Element | undefined;
  const light = (element: Element | undefined) => {
    if (element === lit) return;
    lit?.removeAttribute(DROP_MARK);
    element?.setAttribute(DROP_MARK, "");
    lit = element;
  };
  const stopOutside = onDragOutside(api, {
    over(panel, at) {
      const from = panel.group.element.ownerDocument;
      light(at && isEditorPanel(panel) ? under(from, at)?.group?.element : undefined);
    },
    drop(panel, at) {
      light(undefined);
      if (!isEditorPanel(panel)) return;
      const place = under(panel.group.element.ownerDocument, at);
      if (place) {
        const { group } = place;
        if (!group) return;
        panel.api.moveTo({ group: group.id === EDITOR_AREA_GROUP ? newEditorGroup(api) : group });
        panel.api.setActive();
        settleWindows();
        raiseWindowOf(panel.group.element.ownerDocument);
        onMoved?.(panel);
        return;
      }
      if (isTabWindowGroup(panel.group) && self.isAlone(panel.group)) return;
      void self.open(panel, boxAt(panel, at)).then((ok) => onMoved?.(panel, ok));
    },
  });

  /** 지금 창 옆의 상자. 앱이 제때 답하지 못하면 창은 뜨되 자리는 어림이다. */
  async function besideNow(panel: IDockviewPanel): Promise<TabWindowBox> {
    const size = sizeFor(panel);
    const doc = panel.group.element.ownerDocument;
    const known = [...windows.values()].find((w) => w.document === doc);
    const ask = async () => native.beside((await known?.label) ?? null, size);
    let late: ReturnType<typeof setTimeout> | undefined;
    try {
      const box = await Promise.race([
        ask(),
        new Promise<never>((_, reject) => {
          late = setTimeout(() => reject(new Error(`no answer in ${askMs} ms`)), askMs);
        }),
      ]);
      if (box) return box;
    } catch (error) {
      console.warn("[tab-windows] cannot ask where to open a window", error);
    } finally {
      clearTimeout(late);
    }
    return { ...ROUGHLY, ...size };
  }

  const self = {
    /**
     * 에디터 탭을 새 창으로 옮긴다. 옮겼으면 `true`. 열지 못했으면(다른 창을 여는 중이거나 앱이 거절했다) 탭은 있던 자리에 있다. 사람의
     * 손짓을 처리하는 자리에서 바로 부른다. `box` 가 없으면 지금 창 옆이다.
     */
    async open(panel: IDockviewPanel, box?: TabWindowBox): Promise<boolean> {
      if (opening || !isEditorPanel(panel)) return false;
      opening = true;
      const from = panel.group.id;
      let window: Window | undefined;
      let limit: ReturnType<typeof setTimeout> | undefined;
      try {
        const position = box ?? (await besideNow(panel));
        // 자리를 묻는 동안 탭이 닫혔다.
        if (api.getPanel(panel.id) !== panel) return false;
        limit = setTimeout(() => window?.close(), limitMs);
        const opened = await api.addPopoutGroup(panel, {
          popoutUrl: TAB_WINDOW_PAGE,
          position,
          onDidOpen: (event) => {
            window = event.window;
            windows.set(window, { label: native.claim(position), from });
          },
        });
        if (!opened || !window) {
          if (window) drop(window);
          return false;
        }
        // 혼자 있던 탭이 떠난 그룹은 빈 채로 숨어 남는다 — 에디터 그룹이 있는 것으로 보여 빈 영역 표시가 뜨지 않는다.
        const left = api.groups.find((g) => g.id === from);
        if (left && left.panels.length === 0 && isEditorGroup(left)) api.removeGroup(left);
        return true;
      } finally {
        clearTimeout(limit);
        opening = false;
      }
    },

    /** 새 창에 그 그룹의 탭 하나뿐인가. */
    isAlone(group: IDockviewPanel["group"]): boolean {
      const doc = group.element.ownerDocument;
      return (
        api.groups.filter((g) => g.element.ownerDocument === doc).flatMap((g) => g.panels).length <=
        1
      );
    },

    /** 새 창에 있는 탭을 본 창으로 되돌리고 본 창을 앞으로 가져온다. 창에 남은 탭이 없으면 창은 닫힌다. */
    bringBack(panel: IDockviewPanel) {
      if (!isTabWindowGroup(panel.group)) return;
      const doc = panel.group.element.ownerDocument;
      const known = [...windows.values()].find((w) => w.document === doc);
      bringHome([panel], known?.from);
      raiseWindowOf(pageDocument);
    },

    dispose() {
      added.dispose();
      stopClosing();
      closing.dispose();
      moved.dispose();
      stopFrames();
      stopOutside();
      light(undefined);
    },
  };
  return self;
}

export type TabWindows = ReturnType<typeof createTabWindows>;
