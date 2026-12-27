// 에디터 탭의 새 창(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). dockview 의 popout 그룹이다 — `window.open` 으로 연 빈 창에 이 페이지가
// 탭 줄과 편집기를 그대로 옮겨 그린다. 편집기를 다시 만들지 않으므로 저장하지 않은 글 · 되돌리기 기록 · 언어 세션이 남는다. 창을 여닫는
// 네이티브 쪽은 src-tauri/src/tabs/popout.rs 다.
//
// - 창이 닫히면(닫기 단추 · 이 페이지가 닫음) 그 안의 탭은 떠나온 그룹으로 돌아온다. dockview 에 맡기지 않는다 — 돌아갈 그룹이 없으면
//   grid 의 뿌리에 새 자리를 만들어 뼈대(project-layout.ts 머리 주석)를 깨뜨린다.
// - 페이지가 `window.close()` 로 닫아도 네이티브 창은 빈 채로 남는다 — 앱에 없애 달라고 한다. 그 창의 label 은 연 직후에 받아 둔다(`claim`).
// - 창은 하나씩 연다. 앞의 것이 열리는 동안 온 것은 기다렸다 열지 않고 그만둔다.

import { invoke } from "@tauri-apps/api/core";
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import { isEditorPanel } from "../editor/editor-tabs";
import { addWindow, pageDocument, raiseWindowOf } from "../window/app-windows";
import { settleWindows } from "../window/settle";
import { isEditorGroup, isTabWindowGroup, newEditorGroup } from "./dock-groups";

/** 새 창의 페이지(public/tab-window.html). 앱은 이 주소만 연다. */
export const TAB_WINDOW_PAGE = "/tab-window.html";

/** 열리기를 기다리는 시간. 넘으면 닫고 탭을 되돌린다. */
const OPEN_LIMIT_MS = 10_000;

export interface TabWindowBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TabWindowsNative {
  /** 이 페이지가 방금 연 창의 label. */
  claim(): Promise<string | null>;
  /** 이 페이지가 닫은 창을 없앤다. */
  close(window: string): Promise<void>;
  /** 이 페이지의 새 창을 앞으로 가져온다. */
  raise(window: string): Promise<void>;
}

export const tauriTabWindows: TabWindowsNative = {
  claim: () => invoke<string | null>("tab_window_claim"),
  close: (window) => invoke("tab_window_close", { window }),
  raise: (window) => invoke("tab_window_raise", { window }),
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

/** 새 창의 크기. 편집기 하나를 읽고 고치기 좋은 만큼. */
const SIZE = { min: { width: 480, height: 320 }, max: { width: 1100, height: 900 } };
/** 메뉴로 열 때 지금 창에서 비켜 두는 거리. */
const ASIDE = 48;
/** 놓은 자리가 탭 줄의 첫 탭 위가 되게 한다. */
const GRIP = { x: 60, y: 14 };

/** 탭이 있던 그룹만 한 상자를 지금 창 옆에, `at`(화면 좌표)이 있으면 그 자리에. */
export function besideWindow(panel: IDockviewPanel, at?: { x: number; y: number }): TabWindowBox {
  const { element } = panel.group;
  const { width, height } = element.getBoundingClientRect();
  const win = element.ownerDocument.defaultView!;
  const fit = (value: number, min: number, max: number) =>
    Math.round(Math.min(max, Math.max(min, value)));
  return {
    left: Math.round(at ? at.x - GRIP.x : win.screenX + ASIDE),
    top: Math.round(at ? at.y - GRIP.y : win.screenY + ASIDE),
    width: fit(width, SIZE.min.width, SIZE.max.width),
    height: fit(height, SIZE.min.height, SIZE.max.height),
  };
}

export function createTabWindows(
  api: DockviewApi,
  {
    native = tauriTabWindows,
    limitMs = OPEN_LIMIT_MS,
  }: {
    native?: TabWindowsNative;
    limitMs?: number;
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

  /** 창마다 앞에 있는 탭의 이름을 제목으로 쓴다. 앱이 문서 제목을 창 제목으로 옮긴다. */
  function nameWindows() {
    for (const { document: doc } of windows.values()) {
      if (!doc) continue;
      const here = api.groups.filter((g) => g.element.ownerDocument === doc);
      const group = here.find((g) => g === api.activeGroup) ?? here[0];
      const title = group?.activePanel?.title;
      if (title !== undefined && doc.title !== title) doc.title = title;
    }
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
    nameWindows();
    settleWindows();
  });
  const closing = api.onWillClosePopoutWindow(({ window }) => {
    const known = windows.get(window);
    const doc = known?.document;
    bringHome(
      api.groups
        .filter((g) => isTabWindowGroup(g) && doc && g.element.ownerDocument === doc)
        .flatMap((g) => g.panels),
      known?.from,
    );
    drop(window);
  });

  // 가려져 있던 탭은 보일 때에야 그 창의 문서에 든다.
  const moved = api.onDidLayoutChange(() => {
    if (windows.size === 0) return;
    nameWindows();
    settleWindows();
  });

  return {
    /**
     * 에디터 탭을 새 창으로 옮긴다. 옮겼으면 `true`. 열지 못했으면(다른 창을 여는 중이거나 앱이 거절했다) 탭은 있던 자리에 있다. 사람의
     * 손짓을 처리하는 자리에서 기다림 없이 부른다(머리 주석).
     */
    async open(panel: IDockviewPanel, position: TabWindowBox): Promise<boolean> {
      if (opening || !isEditorPanel(panel)) return false;
      opening = true;
      const from = panel.group.id;
      let window: Window | undefined;
      const limit = setTimeout(() => window?.close(), limitMs);
      try {
        const opened = await api.addPopoutGroup(panel, {
          popoutUrl: TAB_WINDOW_PAGE,
          position,
          onDidOpen: (event) => {
            window = event.window;
            windows.set(window, { label: native.claim(), from });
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
      closing.dispose();
      moved.dispose();
    },
  };
}

export type TabWindows = ReturnType<typeof createTabWindows>;
