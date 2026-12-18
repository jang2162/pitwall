// @vitest-environment happy-dom
import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDITOR_PANEL } from "../editor/editor-tabs";
import {
  acceptsDrop,
  applyPreset,
  buildDefaultLayout,
  collapseAllDocks,
  guardDockDrops,
  hiddenPanels,
  LAYOUT_STORAGE_KEY,
  LAYOUT_VERSION,
  isToolWindowOpen,
  moveToolWindow,
  openToolWindows,
  PANELS,
  persistLayout,
  restoreLayout,
  saveLayout,
  showPanel,
  toggleFromToolWindowBar,
  toggleToolWindow,
  toolWindowDock,
  toolWindowPlace,
  trackHiddenPanels,
  watchToolWindows,
} from "./project-layout";

// React 가 아니라 dockview-core 로 같은 api 를 만든다. 패널 내용은 빈 요소면 된다.
function dockview(): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  api.layout(1280, 760);
  // 앱(project-window.tsx 의 ProjectDock)처럼 닫기를 숨김으로 기록한다.
  trackHiddenPanels(api);
  return api;
}

/** 닫기가 숨김으로 기록되기를 기다린다(trackHiddenPanels 는 흐름이 끝난 뒤에 본다). */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function memoryStorage(initial?: string) {
  const items = new Map<string, string>();
  if (initial !== undefined) items.set(LAYOUT_STORAGE_KEY, initial);
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

/** 패널 id → 그 패널이 든 곳(edge group 의 위치 또는 가운데 grid 면 "centre"). */
function placement(api: DockviewApi): Record<string, string> {
  const where: Record<string, string> = {};
  for (const panel of api.panels) {
    const dock = (["left", "right", "bottom"] as const).find(
      (d) => api.getEdgeGroup(d)?.id === panel.group.id,
    );
    where[panel.id] = dock ?? "centre";
  }
  return where;
}

/** edge group 의 그룹. `getEdgeGroup` 은 그룹이 아니라 그룹의 api 를 준다. */
function edge(api: DockviewApi, dock: "left" | "right" | "bottom") {
  const id = api.getEdgeGroup(dock)!.id;
  return api.groups.find((g) => g.id === id)!;
}

const defaultPlacement = Object.fromEntries(PANELS.map((p) => [p.id, p.home]));

function gridGroups(api: DockviewApi) {
  return api.groups.filter((g) => g.api.location.type === "grid");
}

/** 가운데에 에디터 탭 둘(나눈 두 그룹)을 연다. */
function openEditorTabs(api: DockviewApi) {
  const group = api.addGroup();
  api.addPanel({
    id: "editor-1",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referenceGroup: group.id },
  });
  api.addPanel({
    id: "editor-2",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referencePanel: "editor-1", direction: "right" },
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("default layout", () => {
  it("puts every tool window at its home dock and leaves the centre empty", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(placement(api)).toEqual(defaultPlacement);
    expect(edge(api, "left").activePanel?.id).toBe("project");
    expect(edge(api, "bottom").activePanel?.id).toBe("run");
    expect(edge(api, "right").activePanel?.id).toBe("notifications");
    // 에디터 탭이 없으면 가운데는 빈 영역 표시(watermark)다 — 자리 패널을 두지 않는다.
    expect(gridGroups(api)).toHaveLength(0);
  });
});

describe("save and restore", () => {
  it("opens the default layout when nothing is saved", () => {
    const api = dockview();
    expect(restoreLayout(api, memoryStorage())).toBe("default");
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("restores a moved panel in a new dockview", () => {
    const first = dockview();
    buildDefaultLayout(first);
    // 터미널을 하단에서 오른쪽 툴 윈도우로 옮긴다.
    first.getPanel("terminal")!.api.moveTo({ group: edge(first, "right") });
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(placement(second).terminal).toBe("right");
    expect(placement(second)).toEqual({ ...defaultPlacement, terminal: "right" });
  });

  it("keeps a closed tool window hidden after restore and reopens it where it was closed", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("structure")!.api.setActive();
    first.getPanel("terminal")!.api.moveTo({ group: edge(first, "right") });
    first.getPanel("commit")!.api.close();
    first.getPanel("terminal")!.api.close();
    await settle();
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    restoreLayout(second, storage);
    const { commit: _commit, terminal: _terminal, ...visible } = defaultPlacement;
    expect(placement(second)).toEqual(visible);
    expect([...hiddenPanels(second).entries()]).toEqual([
      ["commit", "left"],
      ["terminal", "right"],
    ]);
    expect(edge(second, "left").activePanel?.id).toBe("structure");

    showPanel(second, "terminal");
    expect(placement(second).terminal).toBe("right");
    expect(hiddenPanels(second).has("terminal")).toBe(false);
  });

  it("reopens a tool window closed during the session where it was", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("commit")!.api.close();
    await settle();
    showPanel(api, "commit");
    expect(placement(api).commit).toBe("left");
    expect(edge(api, "left").activePanel?.id).toBe("commit");
  });

  it("does not take a moved tool window for a hidden one", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("terminal")!.api.moveTo({ group: edge(api, "right") });
    await settle();
    expect(hiddenPanels(api).size).toBe(0);
  });

  it("ignores unknown entries in the saved hidden list", () => {
    const first = dockview();
    buildDefaultLayout(first);
    const storage = memoryStorage(
      JSON.stringify({
        version: LAYOUT_VERSION,
        layout: first.toJSON(),
        hidden: { nope: "left", editor: "left", commit: "top", project: "right" },
      }),
    );
    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    // project 는 저장본의 레이아웃에도 있으므로 보이는 쪽을 믿는다.
    expect(hiddenPanels(second).size).toBe(0);
    expect(placement(second)).toEqual(defaultPlacement);
  });

  it("puts a tool window missing from the save at its home", () => {
    const first = dockview();
    buildDefaultLayout(first);
    const layout = first.toJSON();
    // 툴 윈도우를 더하기 전에 만든 저장본처럼, 하단의 「쿼리 결과」를 저장본에서 뺀다.
    delete layout.panels.queryResults;
    const bottom = layout.edgeGroups!.bottom!.group as { views: string[] };
    bottom.views = bottom.views.filter((id) => id !== "queryResults");
    const storage = memoryStorage(JSON.stringify({ version: LAYOUT_VERSION, layout }));

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(placement(second).queryResults).toBe("bottom");
  });

  it("leaves a moved tool window where it was moved", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("terminal")!.api.moveTo({ group: edge(first, "right") });
    first.getPanel("commit")!.api.close();
    await settle();
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    restoreLayout(second, storage);
    const { commit: _commit, ...rest } = defaultPlacement;
    expect(placement(second)).toEqual({ ...rest, terminal: "right" });
    expect(second.panels.filter((p) => p.id === "terminal")).toHaveLength(1);
  });
});

describe("collapsed tool window dock", () => {
  // 왼쪽 툴 윈도우를 모두 닫으면 dockview 가 비게 된 edge 그룹을 접는다.
  async function emptyLeft() {
    const api = dockview();
    buildDefaultLayout(api);
    for (const panel of PANELS.filter((p) => p.home === "left"))
      api.getPanel(panel.id)!.api.close();
    await settle();
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(true);
    return api;
  }

  it("is expanded when a hidden tool window is reopened into it after restore", async () => {
    const first = await emptyLeft();
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    restoreLayout(second, storage);
    expect(placement(second).project).toBeUndefined();
    showPanel(second, "project");
    expect(placement(second).project).toBe("left");
    expect(second.getEdgeGroup("left")!.isCollapsed()).toBe(false);
  });

  it("is expanded when the tool window bar puts a panel into it", async () => {
    const api = await emptyLeft();
    showPanel(api, "project");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);
  });

  it("is expanded when the tool window bar picks a panel already in it", () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getEdgeGroup("left")!.collapse();
    showPanel(api, "commit");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);
  });
});

/** dockview 가 그 그룹에 그리는 탭 머리가 보이는가(`.dv-tabs-and-actions-container` — 감추면 `display: none`). */
function headerShown(group: { element: HTMLElement }) {
  const header = group.element.querySelector<HTMLElement>(".dv-tabs-and-actions-container");
  return header !== null && header.style.display !== "none";
}

/** dock 이 화면에서 차지하는 크기 — 좌우 dock 은 너비, 하단 dock 은 높이. */
function dockSize(api: DockviewApi, dock: "left" | "right" | "bottom") {
  const group = api.getEdgeGroup(dock)!;
  return dock === "bottom" ? group.height : group.width;
}

/**
 * V1-46 앞의 저장본: dock 에 탭 머리가 보이고 접힌 크기가 dockview 기본(35)이다. 지금 앱이 쓴 저장본을 그 꼴로 되돌린다 — 왼쪽 ·
 * 하단 dock 은 접혀 있다.
 */
function legacySave(): string {
  const first = dockview();
  buildDefaultLayout(first);
  first.getEdgeGroup("left")!.collapse();
  first.getEdgeGroup("bottom")!.collapse();
  const layout = first.toJSON();
  for (const entry of Object.values(layout.edgeGroups!)) {
    entry.collapsedSize = 35;
    delete (entry.group as { hideHeader?: boolean }).hideHeader;
  }
  return JSON.stringify({ version: LAYOUT_VERSION, layout });
}

describe("dock chrome", () => {
  it("draws no dockview tab header on any dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    for (const dock of ["left", "bottom", "right"] as const)
      expect(headerShown(edge(api, dock))).toBe(false);
  });

  it("keeps no strip for a collapsed dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(dockSize(api, "left")).toBeGreaterThan(0);
    for (const dock of ["left", "bottom", "right"] as const) {
      api.getEdgeGroup(dock)!.collapse();
      expect(dockSize(api, dock)).toBe(0);
    }
  });

  it("hides dock headers and collapses to nothing even when an old save says otherwise", () => {
    const api = dockview();
    expect(restoreLayout(api, memoryStorage(legacySave()))).toBe("restored");
    for (const dock of ["left", "bottom", "right"] as const)
      expect(headerShown(edge(api, dock))).toBe(false);
    expect(dockSize(api, "left")).toBe(0);
    expect(dockSize(api, "bottom")).toBe(0);
    api.getEdgeGroup("right")!.collapse();
    expect(dockSize(api, "right")).toBe(0);
  });

  it("hides the header of a dock a preset creates again after a clear", () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.clear();
    applyPreset(api, "gitReview");
    for (const dock of ["left", "bottom", "right"] as const)
      expect(headerShown(edge(api, dock))).toBe(false);
    expect(dockSize(api, "right")).toBe(0);
  });

  it("keeps the tab strip of a floating group", () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.addFloatingGroup(api.getPanel("terminal")!);
    const floating = api.getPanel("terminal")!.group;
    expect(floating.api.location.type).toBe("floating");
    expect(headerShown(floating)).toBe(true);
  });
});

describe("moving a tool window", () => {
  it("moves a tool window to another dock and shows it there", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "right");
    expect(toolWindowPlace(api, "terminal")).toBe("right");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
    expect(toolWindowDock(api, "terminal")).toBe("right");
  });

  it("expands the dock it moves into", () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getEdgeGroup("right")!.collapse();
    moveToolWindow(api, "terminal", "right");
    expect(api.getEdgeGroup("right")!.isCollapsed()).toBe(false);
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
  });

  it("collapses the dock a visible tool window left, even with other tool windows still in it", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(isToolWindowOpen(api, "run")).toBe(true);
    moveToolWindow(api, "run", "right");
    expect(edge(api, "bottom").panels.length).toBeGreaterThan(0);
    expect(api.getEdgeGroup("bottom")!.isCollapsed()).toBe(true);
    expect(dockSize(api, "bottom")).toBe(0);
  });

  it("leaves the dock of a back tab as it was", () => {
    const api = dockview();
    buildDefaultLayout(api);
    // 하단의 앞 탭은 실행이다 — 뒤 탭 터미널을 옮겨도 하단 dock 은 그대로 펼쳐 둔다.
    moveToolWindow(api, "terminal", "left");
    expect(api.getEdgeGroup("bottom")!.isCollapsed()).toBe(false);
    expect(edge(api, "bottom").activePanel?.id).toBe("run");
  });

  it("collapses an emptied dock, leaving nothing on screen", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "notifications", "left");
    moveToolWindow(api, "agent", "left");
    expect(edge(api, "right").panels).toHaveLength(0);
    expect(api.getEdgeGroup("right")!.isCollapsed()).toBe(true);
    expect(dockSize(api, "right")).toBe(0);
  });

  it("keeps the last dock while the tool window is in the centre or floating", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "right");
    moveToolWindow(api, "terminal", "centre");
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    expect(api.getPanel("terminal")!.group.api.location.type).toBe("grid");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
    expect(toolWindowDock(api, "terminal")).toBe("right");
    moveToolWindow(api, "terminal", "floating");
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    expect(api.getPanel("terminal")!.group.api.location.type).toBe("floating");
    expect(toolWindowDock(api, "terminal")).toBe("right");
    moveToolWindow(api, "terminal", "bottom");
    expect(toolWindowPlace(api, "terminal")).toBe("bottom");
    expect(toolWindowDock(api, "terminal")).toBe("bottom");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
  });

  it("keeps the last dock of a tool window hidden in the centre", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "left");
    moveToolWindow(api, "terminal", "centre");
    api.getPanel("terminal")!.api.close();
    await settle();
    expect(toolWindowPlace(api, "terminal")).toBeUndefined();
    expect(toolWindowDock(api, "terminal")).toBe("left");
  });

  it("opens a hidden tool window where it is moved", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("git")!.api.close();
    await settle();
    moveToolWindow(api, "git", "floating");
    expect(toolWindowPlace(api, "git")).toBe("floating");
    expect(hiddenPanels(api).has("git")).toBe(false);
    expect(isToolWindowOpen(api, "git")).toBe(true);
  });

  it("only brings a tool window to the front when it is already there", () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getEdgeGroup("bottom")!.collapse();
    moveToolWindow(api, "terminal", "bottom");
    expect(api.getEdgeGroup("bottom")!.isCollapsed()).toBe(false);
    expect(edge(api, "bottom").activePanel?.id).toBe("terminal");
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("restores the last dock from the saved layout", () => {
    const first = dockview();
    buildDefaultLayout(first);
    moveToolWindow(first, "terminal", "right");
    moveToolWindow(first, "terminal", "centre");
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(toolWindowPlace(second, "terminal")).toBe("centre");
    expect(toolWindowDock(second, "terminal")).toBe("right");
  });

  it("fills the last dock from an old save without docks", () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("terminal")!.api.moveTo({ group: first.addGroup() });
    first.getPanel("problems")!.api.moveTo({ group: edge(first, "right") });
    const storage = memoryStorage(
      JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() }),
    );

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(toolWindowPlace(second, "terminal")).toBe("centre");
    expect(toolWindowDock(second, "terminal")).toBe("bottom");
    expect(toolWindowDock(second, "problems")).toBe("right");
    // 가운데에 간 것도 다시 dock 으로 되돌릴 수 있다.
    moveToolWindow(second, "terminal", "left");
    expect(toolWindowPlace(second, "terminal")).toBe("left");
  });

  it("ignores unknown ids and docks in the saved docks", () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("terminal")!.api.moveTo({ group: first.addGroup() });
    const storage = memoryStorage(
      JSON.stringify({
        version: LAYOUT_VERSION,
        layout: first.toJSON(),
        docks: { nope: "left", terminal: "sky", git: "centre", problems: "right" },
      }),
    );
    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(toolWindowDock(second, "terminal")).toBe("bottom");
    expect(toolWindowDock(second, "git")).toBe("bottom");
    // problems 는 저장본의 레이아웃에서 하단에 있다 — 지금 든 dock 이 저장본의 「마지막 dock」 을 이긴다.
    expect(toolWindowDock(second, "problems")).toBe("bottom");
  });

  it("a preset brings moved tool windows home, and forgets their last dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "right");
    moveToolWindow(api, "git", "left");
    moveToolWindow(api, "git", "centre");
    applyPreset(api, "default");
    expect(toolWindowPlace(api, "terminal")).toBe("bottom");
    expect(toolWindowDock(api, "terminal")).toBe("bottom");
    expect(toolWindowPlace(api, "git")).toBe("bottom");
    expect(toolWindowDock(api, "git")).toBe("bottom");
    const storage = memoryStorage();
    saveLayout(api, storage);
    expect(JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!).docks).toEqual({});
  });

  it("keeps the button group of a tool window as it is hidden, before the hide is recorded", () => {
    // 숨김은 dockview 의 패널 지움 뒤 흐름이 끝나야 기록된다(`trackHiddenPanels`) — 그 사이에 바가 다시 읽어도 단추가 제 묶음에 있다.
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "right");
    applyPreset(api, "default");
    api.getPanel("terminal")!.api.close();
    expect(toolWindowDock(api, "terminal")).toBe("bottom");

    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("problems")!.api.moveTo({ group: edge(first, "right") });
    const second = dockview();
    restoreLayout(
      second,
      memoryStorage(JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() })),
    );
    second.getPanel("problems")!.api.close();
    expect(toolWindowDock(second, "problems")).toBe("right");
  });

  it("notifies watchers when a tool window changes dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    const listener = vi.fn();
    const watched = watchToolWindows(api, listener);
    moveToolWindow(api, "terminal", "right");
    expect(listener).toHaveBeenCalled();
    watched.dispose();
  });
});

/**
 * dockview 의 HTML5 끌기를 흘린다: `panelId` 의 탭에서 끌기를 시작해 `group` 의 내용 위로 끌고 놓는다. happy-dom 은 요소 크기가 0 이라
 * dockview 가 놓을 자리를 셈하지 않으므로 내용 요소에 크기를 준다. 놓을 자리 표시가 떴는지(`overlay`)를 돌려준다.
 */
function dragTabOnto(panelId: string, group: { element: HTMLElement }) {
  const tab = document.querySelector<HTMLElement>(`.dv-tab[data-tab-panel-id="${panelId}"]`)!;
  const content = group.element.querySelector<HTMLElement>(".dv-content-container")!;
  Object.defineProperty(content, "offsetWidth", { configurable: true, get: () => 260 });
  Object.defineProperty(content, "offsetHeight", { configurable: true, get: () => 600 });
  const transfer = new DataTransfer();
  const at = {
    bubbles: true,
    cancelable: true,
    dataTransfer: transfer,
    clientX: 100,
    clientY: 300,
  };
  tab.dispatchEvent(new DragEvent("dragstart", at));
  content.dispatchEvent(new DragEvent("dragenter", at));
  content.dispatchEvent(new DragEvent("dragover", at));
  const overlay = content.querySelector(".dv-drop-target-dropzone") !== null;
  content.dispatchEvent(new DragEvent("drop", at));
  tab.dispatchEvent(new DragEvent("dragend", at));
  return { overlay };
}

describe("dockview drags into a dock", () => {
  it("refuses drops into a dock, collapsed or not", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(acceptsDrop(edge(api, "left"))).toBe(false);
    api.getEdgeGroup("bottom")!.collapse();
    expect(acceptsDrop(edge(api, "bottom"))).toBe(false);
  });

  it("allows drops in the centre and in floating groups", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "centre");
    moveToolWindow(api, "git", "floating");
    expect(acceptsDrop(api.getPanel("terminal")!.group)).toBe(true);
    expect(acceptsDrop(api.getPanel("git")!.group)).toBe(true);
  });

  it("shows no drop target and moves nothing when a centre tab is dragged onto a dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api);
    openEditorTabs(api);
    moveToolWindow(api, "terminal", "centre");
    expect(dragTabOnto("terminal", edge(api, "left"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    // 에디터 탭도 — 탭 줄도 바 단추도 없는 dock 에 갇힌다.
    api.getEdgeGroup("bottom")!.collapse();
    expect(dragTabOnto("editor-1", edge(api, "bottom"))).toEqual({ overlay: false });
    expect(api.getPanel("editor-1")!.group.api.location.type).toBe("grid");
  });

  it("shows no drop target and moves nothing when a floating tab is dragged onto a dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api);
    moveToolWindow(api, "terminal", "floating");
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    // 떠 있는 창의 탭 줄은 둔다(창을 옮기는 손잡이) — 그 탭도 dock 에는 놓이지 않는다. 펼친 dock · 접힌 dock 둘 다.
    expect(dragTabOnto("terminal", edge(api, "left"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    api.getEdgeGroup("right")!.collapse();
    expect(dragTabOnto("terminal", edge(api, "right"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
  });

  it("still splits the centre with a dragged tab", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api);
    openEditorTabs(api);
    // 오른쪽 그룹(탭 둘)의 탭 하나를 왼쪽 그룹의 왼쪽 가장자리에 놓는다 — 가운데를 다시 쪼갠다. 탭이 하나뿐인 그룹은 dockview 가
    // 그룹째 옮겨 그룹이 같으므로 탭을 하나 더 둔다.
    api.addPanel({
      id: "editor-3",
      component: EDITOR_PANEL,
      params: { path: "/p/b.rs" },
      position: { referencePanel: "editor-2" },
    });
    const from = api.getPanel("editor-2")!.group;
    expect(dragTabOnto("editor-2", api.getPanel("editor-1")!.group)).toEqual({ overlay: true });
    expect(api.getPanel("editor-2")!.group).not.toBe(from);
    expect(api.getPanel("editor-2")!.group.api.location.type).toBe("grid");
  });

  it("stops guarding after dispose", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api).dispose();
    moveToolWindow(api, "terminal", "centre");
    expect(dragTabOnto("terminal", edge(api, "left"))).toEqual({ overlay: true });
    expect(toolWindowPlace(api, "terminal")).toBe("left");
  });
});

describe("tool window actions", () => {
  it("shows a tool window, and collapses its dock when it is already the active one", () => {
    const api = dockview();
    buildDefaultLayout(api);
    toggleToolWindow(api, "commit");
    expect(api.activePanel?.id).toBe("commit");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);

    toggleToolWindow(api, "commit");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(true);
    expect(placement(api).commit).toBe("left");

    toggleToolWindow(api, "commit");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);
  });

  it("reopens a hidden tool window", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("terminal")!.api.close();
    await settle();
    toggleToolWindow(api, "terminal");
    expect(placement(api).terminal).toBe("bottom");
    expect(api.activePanel?.id).toBe("terminal");
  });

  it("collapses every dock and keeps the panels", () => {
    const api = dockview();
    buildDefaultLayout(api);
    collapseAllDocks(api);
    for (const dock of ["left", "right", "bottom"] as const) {
      expect(api.getEdgeGroup(dock)!.isCollapsed()).toBe(true);
    }
    expect(placement(api)).toEqual(defaultPlacement);
  });
});

describe("tool window bar button", () => {
  it("folds the dock of a tool window on screen whatever has the focus, and shows it otherwise", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    // 활성 패널은 에디터 탭이다 — 열기 액션(toggleToolWindow)은 이때 접지 않는다.
    toggleToolWindow(api, "project");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);
    api.getPanel("editor-1")!.api.setActive();

    toggleFromToolWindowBar(api, "project");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(true);
    toggleFromToolWindowBar(api, "project");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);

    // 뒤 탭은 보이지 않으니 앞으로 띄운다.
    toggleFromToolWindowBar(api, "commit");
    expect(edge(api, "left").activePanel?.id).toBe("commit");
    expect(api.getEdgeGroup("left")!.isCollapsed()).toBe(false);

    // 숨긴 것은 다시 연다.
    api.getPanel("git")!.api.close();
    await settle();
    toggleFromToolWindowBar(api, "git");
    expect(placement(api).git).toBe("bottom");
    expect(edge(api, "bottom").activePanel?.id).toBe("git");
  });

  it("hides a tool window moved to the centre, which has no dock to fold, and reopens it there", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("structure")!.api.moveTo({ group: api.addGroup() });
    expect(openToolWindows(api)).toContain("structure");

    toggleFromToolWindowBar(api, "structure");
    await settle();
    expect(api.getPanel("structure")).toBeUndefined();
    expect(hiddenPanels(api).get("structure")).toBe("centre");
    expect(openToolWindows(api)).not.toContain("structure");

    toggleFromToolWindowBar(api, "structure");
    expect(placement(api).structure).toBe("centre");
    expect(openToolWindows(api)).toContain("structure");
  });

  it("hides a floating tool window the same way", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.addFloatingGroup(api.getPanel("problems")!);
    expect(openToolWindows(api)).toContain("problems");

    toggleFromToolWindowBar(api, "problems");
    await settle();
    expect(api.getPanel("problems")).toBeUndefined();
    expect(hiddenPanels(api).has("problems")).toBe(true);

    toggleFromToolWindowBar(api, "problems");
    expect(openToolWindows(api)).toContain("problems");
  });
});

describe("broken saved layout", () => {
  const valid = () => {
    const api = dockview();
    buildDefaultLayout(api);
    return api.toJSON();
  };
  const cases: [string, () => string][] = [
    ["not JSON", () => "{not json"],
    ["not an object", () => "42"],
    ["another version", () => JSON.stringify({ version: LAYOUT_VERSION + 1, layout: valid() })],
    ["no layout", () => JSON.stringify({ version: LAYOUT_VERSION })],
    [
      "rejected by dockview",
      () => JSON.stringify({ version: LAYOUT_VERSION, layout: { panels: {} } }),
    ],
    [
      "an unknown panel",
      () => {
        const layout = valid();
        layout.panels.gone = { id: "gone", contentComponent: "toolWindow", title: "x" };
        return JSON.stringify({ version: LAYOUT_VERSION, layout });
      },
    ],
    [
      "a panel with another component",
      () => {
        const layout = valid();
        layout.panels.project!.contentComponent = "editorArea";
        return JSON.stringify({ version: LAYOUT_VERSION, layout });
      },
    ],
  ];

  it.each(cases)("falls back to the default layout and drops a save that is %s", (_, saved) => {
    const storage = memoryStorage(saved());
    const api = dockview();
    expect(restoreLayout(api, storage)).toBe("recovered");
    expect(placement(api)).toEqual(defaultPlacement);
    expect(storage.items.has(LAYOUT_STORAGE_KEY)).toBe(false);
  });
});

describe("persistLayout", () => {
  // dockview 는 같은 흐름의 변경을 마이크로태스크로 모아 onDidLayoutChange 를 한 번 낸다.
  const settle = () => Promise.resolve();

  it("saves within one frame of the first change, without later changes pushing it back", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });

    api.getPanel("terminal")!.api.moveTo({ group: edge(api, "right") });
    await settle();
    vi.advanceTimersByTime(10);
    // 크기 조절처럼 이어지는 변경. 저장 시점을 미루지 않는다.
    api.getPanel("git")!.api.moveTo({ group: edge(api, "left") });
    await settle();
    vi.advanceTimersByTime(5);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);

    const restored = dockview();
    restoreLayout(restored, storage);
    expect(placement(restored)).toMatchObject({ terminal: "right", git: "left" });
    persisted.dispose();
  });

  it("saves a tool window dock that is folded or resized", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });
    // dockview 는 edge group 의 크기 · 접힘에 onDidLayoutChange 를 내지 않는다.
    api.getEdgeGroup("right")!.collapse();
    api.getEdgeGroup("bottom")!.setSize({ height: 300 });
    await settle();
    vi.advanceTimersByTime(16);
    persisted.dispose();

    const restored = dockview();
    restoreLayout(restored, storage);
    expect(restored.getEdgeGroup("right")!.isCollapsed()).toBe(true);
    expect(restored.getEdgeGroup("bottom")!.height).toBe(300);
  });

  it("flushes a pending save on pagehide", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    const win = new EventTarget();
    const persisted = persistLayout(api, storage, { frameMs: 16, win });

    api.getPanel("run")!.api.moveTo({ group: edge(api, "right") });
    await settle();
    win.dispatchEvent(new Event("pagehide"));
    expect(setItem).toHaveBeenCalledTimes(1);
    const restored = dockview();
    restoreLayout(restored, storage);
    expect(placement(restored).run).toBe("right");
    persisted.dispose();
  });
});

describe("editor tabs in a save", () => {
  it("drops editor tabs from a save and removes the groups they leave empty", () => {
    const first = dockview();
    buildDefaultLayout(first);
    openEditorTabs(first);
    // 가운데로 옮긴 툴 윈도우는 남는다.
    first.getPanel("terminal")!.api.moveTo({ group: first.getPanel("editor-2")!.group });
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(second.panels.filter((p) => p.api.component === EDITOR_PANEL)).toEqual([]);
    expect(placement(second)).toEqual({ ...defaultPlacement, terminal: "centre" });
    expect(gridGroups(second).map((g) => g.panels.map((p) => p.id))).toEqual([["terminal"]]);
  });

  it("opens a save from before editor tabs without its editor area panel", () => {
    const first = dockview();
    buildDefaultLayout(first);
    // 예전 기본 레이아웃: 가운데에 닫기 없는 「에디터 영역」 자리 패널.
    first.addPanel({
      id: "editor",
      component: "editorArea",
      tabComponent: "noClose",
      position: { referenceGroup: first.addGroup().id },
    });
    const storage = memoryStorage(
      JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() }),
    );

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(second.getPanel("editor")).toBeUndefined();
    expect(gridGroups(second)).toHaveLength(0);
    expect(placement(second)).toEqual(defaultPlacement);
  });

  it("gives tool windows the default tab even when a save names another", () => {
    const first = dockview();
    buildDefaultLayout(first);
    const layout = first.toJSON();
    layout.panels.project!.tabComponent = "noClose";
    const storage = memoryStorage(JSON.stringify({ version: LAYOUT_VERSION, layout }));

    const second = dockview();
    restoreLayout(second, storage);
    expect(second.toJSON().panels.project!.tabComponent).toBeUndefined();
  });
});

describe("layout presets", () => {
  /** dock 마다 보이는 툴 윈도우 · 크기 · 접힘. */
  type DockState = { active: string | undefined; size: number; collapsed: boolean };
  function docks(api: DockviewApi): Record<"left" | "bottom" | "right", DockState> {
    return Object.fromEntries(
      (["left", "bottom", "right"] as const).map((d) => {
        const group = api.getEdgeGroup(d)!;
        return [
          d,
          {
            active: edge(api, d).activePanel?.id,
            size: d === "bottom" ? group.height : group.width,
            collapsed: group.isCollapsed(),
          },
        ];
      }),
    ) as Record<"left" | "bottom" | "right", DockState>;
  }

  const GIT_REVIEW = {
    left: { active: "commit", size: 260, collapsed: false },
    bottom: { active: "git", size: 320, collapsed: false },
    right: { active: "notifications", size: 260, collapsed: true },
  };
  // DB(M3-20): 탐색기를 띄우고 하단 · 오른쪽을 접어 가운데(SQL 콘솔과 그 결과)를 넓게.
  const DB = {
    left: { active: "database", size: 260, collapsed: false },
    bottom: { active: "run", size: 200, collapsed: true },
    right: { active: "notifications", size: 260, collapsed: true },
  };
  const DEFAULT = {
    left: { active: "project", size: 260, collapsed: false },
    bottom: { active: "run", size: 200, collapsed: false },
    right: { active: "notifications", size: 260, collapsed: false },
  };

  /** 잰 크기에서 접힌 dock 의 크기는 보지 않는다(접힌 띠의 크기다). */
  const expanded = (d: ReturnType<typeof docks>) =>
    Object.fromEntries(
      Object.entries(d).map(([k, v]) => [k, v.collapsed ? { ...v, size: undefined } : v]),
    );
  const withoutCollapsedSize = (d: Record<string, { size: number; collapsed: boolean }>) =>
    Object.fromEntries(
      Object.entries(d).map(([k, v]) => [k, v.collapsed ? { ...v, size: undefined } : v]),
    );

  it("opens the commit and Git log tool windows with a tall log and the right dock folded for Git review", () => {
    const api = dockview();
    buildDefaultLayout(api);
    applyPreset(api, "gitReview");
    expect(expanded(docks(api))).toEqual(withoutCollapsedSize(GIT_REVIEW));
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("shows the database explorer and folds the bottom and right docks for the DB preset", () => {
    const api = dockview();
    buildDefaultLayout(api);
    applyPreset(api, "db");
    expect(expanded(docks(api))).toEqual(withoutCollapsedSize(DB));
    expect(placement(api)).toEqual(defaultPlacement);
    applyPreset(api, "default");
    expect(docks(api)).toEqual(DEFAULT);
  });

  it("goes back to the default layout", () => {
    const api = dockview();
    buildDefaultLayout(api);
    applyPreset(api, "gitReview");
    applyPreset(api, "default");
    expect(docks(api)).toEqual(DEFAULT);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("brings back hidden tool windows and those moved to the centre, a floating group or another dock", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("agent")!.api.close();
    api.getPanel("git")!.api.close();
    await settle();
    api.getPanel("terminal")!.api.moveTo({ group: edge(api, "left") });
    api.getPanel("structure")!.api.moveTo({ group: api.addGroup() });
    api.addFloatingGroup(api.getPanel("problems")!);
    expect(hiddenPanels(api).has("git")).toBe(true);

    applyPreset(api, "gitReview");
    await settle();
    expect(placement(api)).toEqual(defaultPlacement);
    expect(hiddenPanels(api).size).toBe(0);
    // 툴 윈도우가 떠난 가운데 · floating 그룹은 남지 않는다.
    expect(api.groups.filter((g) => g.api.location.type !== "edge")).toHaveLength(0);
    // 차례도 프리셋의 것이다.
    expect(edge(api, "bottom").panels.map((p) => p.id)).toEqual(
      PANELS.filter((p) => p.home === "bottom").map((p) => p.id),
    );
    expect(docks(api).bottom.active).toBe("git");
  });

  it("keeps the editor tabs, their groups and the active tab", () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    const editors = ["editor-1", "editor-2"].map((id) => api.getPanel(id)!);
    editors[0]!.api.updateParameters({ path: "/p/a.rs", pinned: true });
    editors[1]!.api.setActive();
    const groups = gridGroups(api).map((g) => g.id);
    const removed: string[] = [];
    api.onDidRemovePanel((p) => removed.push(p.id));

    applyPreset(api, "gitReview");
    applyPreset(api, "default");
    expect(removed).toEqual([]);
    expect(["editor-1", "editor-2"].map((id) => api.getPanel(id))).toEqual(editors);
    expect(gridGroups(api).map((g) => g.id)).toEqual(groups);
    expect(editors[0]!.params).toMatchObject({ pinned: true });
    expect(api.activePanel).toBe(editors[1]);
  });

  it("shrinks a dock that would not fit the window", () => {
    const api = dockview();
    api.layout(600, 400);
    buildDefaultLayout(api);
    applyPreset(api, "gitReview");
    const d = docks(api);
    // 좌우는 너비의 1/4(150), 하단은 높이의 0.45(180)까지.
    expect(d.left.size).toBe(150);
    expect(d.bottom.size).toBe(180);
  });

  it("comes back after a restart", async () => {
    const storage = memoryStorage();
    const first = dockview();
    buildDefaultLayout(first);
    const persisted = persistLayout(first, storage);
    applyPreset(first, "gitReview");
    await new Promise((r) => setTimeout(r, 40));
    persisted.dispose();

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(expanded(docks(second))).toEqual(withoutCollapsedSize(GIT_REVIEW));
    expect(placement(second)).toEqual(defaultPlacement);
  });

  it("comes back to the DB layout after a restart", async () => {
    const storage = memoryStorage();
    const first = dockview();
    buildDefaultLayout(first);
    const persisted = persistLayout(first, storage);
    applyPreset(first, "db");
    await new Promise((r) => setTimeout(r, 40));
    persisted.dispose();

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(expanded(docks(second))).toEqual(withoutCollapsedSize(DB));
    expect(placement(second)).toEqual(defaultPlacement);
  });
});

// V1-41: 툴 윈도우 바의 열림 표시는 툴 윈도우가 화면에 보이는가다 — 그 그룹의 앞 탭이고, dock 이면 펼쳐져 있다.
describe("open tool windows", () => {
  /** `watchToolWindows` 가 부를 때마다 읽은 열린 툴 윈도우. 마지막 것이 지금과 같으면 바가 따라온 것이다. */
  function watched(api: DockviewApi) {
    const seen: string[][] = [];
    watchToolWindows(api, () => seen.push(openToolWindows(api)));
    return seen;
  }

  it("are the front tab of each expanded dock, and follow tab, fold, hide, centre and floating changes", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    const seen = watched(api);
    expect(openToolWindows(api)).toEqual(["project", "run", "notifications"]);

    const steps: [() => void, string[]][] = [
      [() => api.getPanel("commit")!.api.setActive(), ["commit", "run", "notifications"]],
      [() => api.getEdgeGroup("bottom")!.collapse(), ["commit", "notifications"]],
      [() => api.getEdgeGroup("bottom")!.expand(), ["commit", "run", "notifications"]],
      [() => api.getPanel("notifications")!.api.close(), ["commit", "run", "agent"]],
      [
        () => api.getPanel("structure")!.api.moveTo({ group: api.addGroup() }),
        ["commit", "structure", "run", "agent"],
      ],
      [
        () => api.addFloatingGroup(api.getPanel("problems")!),
        ["commit", "structure", "run", "problems", "agent"],
      ],
      [
        () => api.getPanel("terminal")!.api.setActive(),
        ["commit", "structure", "problems", "terminal", "agent"],
      ],
    ];
    for (const [step, open] of steps) {
      step();
      await settle();
      expect(openToolWindows(api)).toEqual(open);
      expect(seen.at(-1)).toEqual(open);
    }
  });

  it("follow a layout preset", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("git")!.api.close();
    await settle();
    const seen = watched(api);

    applyPreset(api, "gitReview");
    await settle();
    expect(openToolWindows(api)).toEqual(["commit", "git"]);
    expect(seen.at(-1)).toEqual(["commit", "git"]);

    applyPreset(api, "db");
    await settle();
    expect(openToolWindows(api)).toEqual(["database"]);
    expect(seen.at(-1)).toEqual(["database"]);

    applyPreset(api, "default");
    await settle();
    expect(openToolWindows(api)).toEqual(["project", "run", "notifications"]);
    expect(seen.at(-1)).toEqual(["project", "run", "notifications"]);
  });

  it("follow a restored save with hidden tool windows and a folded dock", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("project")!.api.close();
    first.getPanel("commit")!.api.setActive();
    first.getPanel("debug")!.api.setActive();
    first.getEdgeGroup("right")!.collapse();
    await settle();
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    const seen = watched(second);
    expect(restoreLayout(second, storage)).toBe("restored");
    await settle();
    expect(openToolWindows(second)).toEqual(["commit", "debug"]);
    expect(seen.at(-1)).toEqual(["commit", "debug"]);
  });

  it("stops calling after dispose", () => {
    const api = dockview();
    buildDefaultLayout(api);
    let calls = 0;
    watchToolWindows(api, () => calls++).dispose();
    api.getPanel("commit")!.api.setActive();
    api.getEdgeGroup("bottom")!.collapse();
    expect(calls).toBe(0);
  });
});
