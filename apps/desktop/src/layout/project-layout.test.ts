// @vitest-environment happy-dom
import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDITOR_PANEL } from "../editor/editor-tabs";
import { EDITOR_AREA_GROUP, isEditorGroup, isSlotPanel } from "./dock-groups";
import {
  acceptsDrop,
  applyPreset,
  buildDefaultLayout,
  collapseAllDocks,
  collapseDock,
  type Dock,
  dockGroup,
  dockSizes,
  DOCKS,
  expandDock,
  guardDockDrops,
  hiddenPanels,
  isDockOpen,
  isToolWindowOpen,
  LAYOUT_STORAGE_KEY,
  LAYOUT_VERSION,
  moveToolWindow,
  openToolWindows,
  PANELS,
  persistLayout,
  resizeToolWindow,
  restoreLayout,
  saveLayout,
  showPanel,
  toggleEditorMaximized,
  toggleFromToolWindowBar,
  toggleToolWindow,
  toolWindowDock,
  toolWindowPlace,
  trackDockLayout,
  trackHiddenPanels,
  watchToolWindows,
} from "./project-layout";

const WIDTH = 1280;
const HEIGHT = 760;

// React 가 아니라 dockview-core 로 같은 api 를 만든다. 패널 내용 · 탭은 빈 요소면 된다.
function dockview(): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    createTabComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  api.layout(WIDTH, HEIGHT);
  // 앱(project-window.tsx 의 ProjectDock)처럼 닫기를 숨김으로 기록하고 칸 크기를 지킨다.
  trackHiddenPanels(api);
  trackDockLayout(api);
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

/** 툴 윈도우 id → 그 패널이 든 곳(칸 또는 가운데 에디터 그룹이면 "centre"). 자리 패널 · 에디터 탭은 뺀다. */
function placement(api: DockviewApi): Record<string, string> {
  const where: Record<string, string> = {};
  for (const panel of api.panels) {
    if (isSlotPanel(panel) || panel.api.component === EDITOR_PANEL) continue;
    where[panel.id] = toolWindowPlace(api, panel.id)!;
  }
  return where;
}

/** 칸의 그룹. */
function cell(api: DockviewApi, dock: Dock) {
  return dockGroup(api, dock)!;
}

/**
 * 칸이 화면에서 차지하는 크기(폭 × 높이). 접힌 칸은 0 × 0 이다 — 좌 · 우 칸은 같은 쪽의 다른 칸이 보이면 폭은 쪽의 폭 그대로고
 * 높이가 0 이라, 차지하는 넓이가 0 이면 0 × 0 으로 적는다.
 */
function area(api: DockviewApi, dock: Dock) {
  const group = cell(api, dock);
  if (group.width * group.height === 0) return { width: 0, height: 0 };
  return { width: group.width, height: group.height };
}

const defaultPlacement = Object.fromEntries(PANELS.map((p) => [p.id, p.home]));

/** 가운데 에디터 그룹마다 든 패널(자리 패널 빼고). 비었으면(자리 패널뿐) 빠진다. */
function centreGroups(api: DockviewApi): string[][] {
  return api.groups
    .filter(isEditorGroup)
    .map((g) => g.panels.filter((p) => !isSlotPanel(p)).map((p) => p.id))
    .filter((ids) => ids.length > 0);
}

/** 가운데에 에디터 탭 둘(나눈 두 그룹)을 연다. */
function openEditorTabs(api: DockviewApi) {
  api.addPanel({
    id: "editor-1",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referenceGroup: EDITOR_AREA_GROUP },
  });
  api.addPanel({
    id: "editor-2",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referencePanel: "editor-1", direction: "right" },
  });
}

/**
 * 버전 1(edge group dock) 의 저장본. 그때의 기본 레이아웃 — 왼쪽 dock 에 프로젝트 · 커밋 · DB · 검색 · 구조, 하단 dock 에 실행 …,
 * 오른쪽 dock 에 알림 · 에이전트 — 을 dockview edge group 으로 만들고 `change` 로 고친 뒤 버전 1 로 적는다.
 */
function v1Save(
  change: (api: DockviewApi) => void = () => {},
  extra: { hidden?: Record<string, string>; docks?: Record<string, string> } = {},
): string {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  api.layout(WIDTH, HEIGHT);
  const old: Record<"left" | "bottom" | "right", string[]> = {
    left: ["project", "commit", "database", "search", "structure"],
    bottom: ["run", "debug", "problems", "terminal", "git", "queryResults", "searchResults"],
    right: ["notifications", "agent"],
  };
  for (const [dock, ids] of Object.entries(old) as ["left" | "bottom" | "right", string[]][]) {
    const group = api.addEdgeGroup(dock, {
      id: `dock-${dock}`,
      initialSize: dock === "bottom" ? 200 : 260,
      collapsedSize: 0,
    });
    for (const id of ids)
      api.addPanel({
        id,
        title: id,
        component: "toolWindow",
        position: { referenceGroup: group.id },
        inactive: true,
      });
    const first = api.getPanel(ids[0]!)!;
    first.group.model.openPanel(first, { skipSetGroupActive: true });
  }
  change(api);
  return JSON.stringify({ version: 1, layout: api.toJSON(), ...extra });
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
  it("puts every tool window at its home and leaves the centre empty", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(placement(api)).toEqual(defaultPlacement);
    expect(cell(api, "leftTop").activePanel?.id).toBe("project");
    expect(cell(api, "leftBottom").activePanel?.id).toBe("structure");
    expect(cell(api, "bottom").activePanel?.id).toBe("run");
    expect(cell(api, "rightTop").activePanel?.id).toBe("notifications");
    // 에디터 탭이 없으면 가운데는 에디터 영역의 자리 그룹 하나다(빈 영역 표시).
    expect(centreGroups(api)).toEqual([]);
    expect(api.groups.filter(isEditorGroup).map((g) => g.id)).toEqual([EDITOR_AREA_GROUP]);
  });

  it("shows the project and structure tool windows one above the other on the left", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(openToolWindows(api)).toEqual(["project", "structure", "run", "notifications"]);
    const top = area(api, "leftTop");
    const low = area(api, "leftBottom");
    expect(top.width).toBe(260);
    expect(low.width).toBe(260);
    expect(top.height).toBeGreaterThan(0);
    expect(low.height).toBeGreaterThan(0);
    // 두 칸이 왼쪽 쪽의 높이(창 높이 - 하단)를 나눈다.
    expect(top.height + low.height).toBe(HEIGHT - area(api, "bottom").height);
  });

  it("spans the bottom dock across the whole width, under the left and right docks", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(area(api, "bottom")).toEqual({ width: WIDTH, height: 200 });
    // 오른쪽 위 칸 혼자라 오른쪽 쪽 전체 높이를 쓴다.
    expect(area(api, "rightTop").height).toBe(HEIGHT - 200);
    expect(area(api, "rightBottom")).toEqual({ width: 0, height: 0 });
  });

  it("keeps a dock group that has no tool window, out of sight", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "notifications", "leftTop");
    moveToolWindow(api, "agent", "leftTop");
    // dockview 는 탭이 다 빠진 grid 그룹을 지운다 — 자리 패널이 칸을 지킨다.
    expect(cell(api, "rightTop")).toBeDefined();
    expect(isDockOpen(api, "rightTop")).toBe(false);
    expect(area(api, "rightTop")).toEqual({ width: 0, height: 0 });
    moveToolWindow(api, "agent", "rightTop");
    expect(isDockOpen(api, "rightTop")).toBe(true);
    expect(area(api, "rightTop").width).toBe(260);
  });
});

describe("split sides", () => {
  it("gives one cell the whole height of its side when the other folds, and splits again when it unfolds", () => {
    const api = dockview();
    buildDefaultLayout(api);
    const side = HEIGHT - 200;
    collapseDock(api, "leftBottom");
    expect(area(api, "leftBottom")).toEqual({ width: 0, height: 0 });
    expect(area(api, "leftTop")).toEqual({ width: 260, height: side });
    expandDock(api, "leftBottom");
    expect(area(api, "leftTop").height + area(api, "leftBottom").height).toBe(side);
    expect(area(api, "leftBottom").height).toBeGreaterThan(0);
  });

  it("takes a whole side off the screen when both its cells fold", () => {
    const api = dockview();
    buildDefaultLayout(api);
    collapseDock(api, "leftTop");
    collapseDock(api, "leftBottom");
    expect(area(api, "leftTop")).toEqual({ width: 0, height: 0 });
    expect(area(api, "leftBottom")).toEqual({ width: 0, height: 0 });
    // 가운데가 그만큼 넓어진다.
    expect(api.getGroup(EDITOR_AREA_GROUP)!.width).toBe(WIDTH - 260);
    expandDock(api, "leftTop");
    expect(area(api, "leftTop")).toEqual({ width: 260, height: HEIGHT - 200 });
  });

  it("remembers the split between the two cells across folding", () => {
    const api = dockview();
    buildDefaultLayout(api);
    cell(api, "leftTop").api.setSize({ height: 400 });
    expect(area(api, "leftTop").height).toBe(400);
    collapseDock(api, "leftBottom");
    expandDock(api, "leftBottom");
    expect(area(api, "leftTop").height).toBe(400);
    expect(area(api, "leftBottom").height).toBe(HEIGHT - 200 - 400);
  });

  it("moves a tool window into a lower cell and shows the side split", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "agent", "rightBottom");
    expect(toolWindowPlace(api, "agent")).toBe("rightBottom");
    expect(toolWindowDock(api, "agent")).toBe("rightBottom");
    expect(openToolWindows(api)).toContain("agent");
    expect(openToolWindows(api)).toContain("notifications");
    expect(area(api, "rightTop").height + area(api, "rightBottom").height).toBe(HEIGHT - 200);
  });
});

describe("dock sizes", () => {
  it("keeps the dock sizes when the editor area is split and closed again", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    api.addPanel({
      id: "editor-3",
      component: EDITOR_PANEL,
      position: { referencePanel: "editor-2", direction: "below" },
    });
    await settle();
    expect(area(api, "leftTop").width).toBe(260);
    expect(area(api, "rightTop").width).toBe(260);
    expect(area(api, "bottom").height).toBe(200);
    // 쪼갠 그룹은 가운데 줄 안에 생긴다 — 하단 칸은 그대로 전체 너비다.
    expect(area(api, "bottom").width).toBe(WIDTH);
    for (const id of ["editor-3", "editor-2", "editor-1"]) api.getPanel(id)!.api.close();
    await settle();
    expect(area(api, "leftTop").width).toBe(260);
    expect(area(api, "rightTop").width).toBe(260);
    expect(area(api, "bottom").height).toBe(200);
    expect(api.groups.filter(isEditorGroup).map((g) => g.id)).toEqual([EDITOR_AREA_GROUP]);
  });

  it("keeps the dock sizes when the window is resized", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.layout(1600, 900);
    await settle();
    expect(area(api, "leftTop").width).toBe(260);
    expect(area(api, "bottom")).toEqual({ width: 1600, height: 200 });
  });

  it("remembers a size the user drags", () => {
    const api = dockview();
    buildDefaultLayout(api);
    // 분할선을 끈 것처럼 — dockview 가 onDidLayoutChange 를 낸다.
    cell(api, "leftTop").api.setSize({ width: 300 });
    expect(dockSizes(api).left).toBe(300);
    collapseDock(api, "leftTop");
    collapseDock(api, "leftBottom");
    expandDock(api, "leftTop");
    expect(area(api, "leftTop").width).toBe(300);
  });

  it("leaves the skeleton whole when an editor group is maximized and restored", () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    const before = DOCKS.map((d) => area(api, d));
    api.maximizeGroup(api.getPanel("editor-1")!);
    expect(area(api, "bottom").height).toBe(0);
    api.exitMaximizedGroup();
    expect(DOCKS.map((d) => area(api, d))).toEqual(before);
    expect(area(api, "bottom").width).toBe(WIDTH);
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
    moveToolWindow(first, "terminal", "rightBottom");
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(placement(second)).toEqual({ ...defaultPlacement, terminal: "rightBottom" });
    expect(isToolWindowOpen(second, "terminal")).toBe(true);
  });

  it("keeps the skeleton, folded cells and sizes through a round trip", () => {
    const first = dockview();
    buildDefaultLayout(first);
    collapseDock(first, "rightTop");
    cell(first, "leftTop").api.setSize({ width: 320 });
    cell(first, "bottom").api.setSize({ height: 240 });
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(isDockOpen(second, "rightTop")).toBe(false);
    expect(isDockOpen(second, "leftBottom")).toBe(true);
    expect(area(second, "leftTop").width).toBe(320);
    expect(area(second, "bottom")).toEqual({ width: WIDTH, height: 240 });
    expandDock(second, "rightTop");
    expect(area(second, "rightTop").width).toBe(260);
  });

  it("keeps a closed tool window hidden after restore and reopens it where it was closed", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("database")!.api.setActive();
    moveToolWindow(first, "terminal", "rightBottom");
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
      ["commit", "leftTop"],
      ["terminal", "rightBottom"],
    ]);
    expect(cell(second, "leftTop").activePanel?.id).toBe("database");

    showPanel(second, "terminal");
    expect(placement(second).terminal).toBe("rightBottom");
    expect(hiddenPanels(second).has("terminal")).toBe(false);
  });

  it("reopens a tool window closed during the session where it was", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("commit")!.api.close();
    await settle();
    showPanel(api, "commit");
    expect(placement(api).commit).toBe("leftTop");
    expect(cell(api, "leftTop").activePanel?.id).toBe("commit");
  });

  it("does not take a moved tool window for a hidden one", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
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
        hidden: { nope: "leftTop", editor: "leftTop", commit: "top", project: "rightTop" },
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
    first.getPanel("queryResults")!.api.close();
    // 툴 윈도우를 더하기 전에 만든 저장본처럼 — 숨김 목록에도 없다.
    const storage = memoryStorage(
      JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() }),
    );

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(placement(second).queryResults).toBe("bottom");
  });

  it("leaves a moved tool window where it was moved", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    moveToolWindow(first, "terminal", "rightTop");
    first.getPanel("commit")!.api.close();
    await settle();
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    restoreLayout(second, storage);
    const { commit: _commit, ...rest } = defaultPlacement;
    expect(placement(second)).toEqual({ ...rest, terminal: "rightTop" });
    expect(second.panels.filter((p) => p.id === "terminal")).toHaveLength(1);
  });
});

describe("a save from before the split docks (version 1)", () => {
  it("reads the left and right docks into the upper cells", () => {
    const api = dockview();
    expect(restoreLayout(api, memoryStorage(v1Save()))).toBe("restored");
    expect(placement(api)).toEqual({
      ...defaultPlacement,
      // 그때 왼쪽 dock 에 있던 구조는 왼쪽 위 칸으로 온다.
      structure: "leftTop",
    });
    expect(
      cell(api, "leftTop")
        .panels.filter((p) => !isSlotPanel(p))
        .map((p) => p.id),
    ).toEqual(["project", "commit", "database", "search", "structure"]);
    expect(openToolWindows(api)).toEqual(["project", "run", "notifications"]);
    expect(isDockOpen(api, "leftBottom")).toBe(false);
    expect(area(api, "bottom").width).toBe(WIDTH);
  });

  it("keeps the front tab, the folds and the sizes of each dock", () => {
    const saved = v1Save((old) => {
      old.getPanel("commit")!.api.setActive();
      old.getPanel("terminal")!.api.setActive();
      old.getEdgeGroup("left")!.setSize({ width: 300 });
      old.getEdgeGroup("bottom")!.setSize({ height: 250 });
      old.getEdgeGroup("right")!.collapse();
    });
    const api = dockview();
    expect(restoreLayout(api, memoryStorage(saved))).toBe("restored");
    expect(openToolWindows(api)).toEqual(["commit", "terminal"]);
    expect(isDockOpen(api, "rightTop")).toBe(false);
    expect(area(api, "leftTop").width).toBe(300);
    expect(area(api, "bottom").height).toBe(250);
    // 접혀 있던 오른쪽은 펴면 저장본의 폭으로 돌아온다.
    expandDock(api, "rightTop");
    expect(area(api, "rightTop").width).toBe(260);
  });

  it("keeps tool windows moved to the centre or a floating window, hidden ones and last docks", () => {
    const saved = v1Save(
      (old) => {
        old.getPanel("terminal")!.api.moveTo({ group: old.addGroup() });
        old.addFloatingGroup(old.getPanel("problems")!);
        old.getPanel("git")!.api.close();
      },
      { hidden: { git: "right" }, docks: { terminal: "right" } },
    );
    const api = dockview();
    expect(restoreLayout(api, memoryStorage(saved))).toBe("restored");
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    expect(toolWindowDock(api, "terminal")).toBe("rightTop");
    expect(toolWindowPlace(api, "problems")).toBe("floating");
    expect(toolWindowDock(api, "problems")).toBe("bottom");
    expect(api.getPanel("git")).toBeUndefined();
    expect(hiddenPanels(api).get("git")).toBe("rightTop");
    showPanel(api, "git");
    expect(toolWindowPlace(api, "git")).toBe("rightTop");
  });

  it("drops the editor tabs of an old save", () => {
    const saved = v1Save((old) => {
      const group = old.addGroup();
      old.addPanel({
        id: "editor-1",
        component: EDITOR_PANEL,
        position: { referenceGroup: group.id },
      });
    });
    const api = dockview();
    expect(restoreLayout(api, memoryStorage(saved))).toBe("restored");
    expect(api.getPanel("editor-1")).toBeUndefined();
    expect(centreGroups(api)).toEqual([]);
  });

  it("saves as the new version afterwards", () => {
    const api = dockview();
    restoreLayout(api, memoryStorage(v1Save()));
    const storage = memoryStorage();
    saveLayout(api, storage);
    expect(JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!).version).toBe(LAYOUT_VERSION);
    expect(LAYOUT_VERSION).toBe(2);
  });
});

/** dockview 가 그 그룹에 그리는 탭 머리가 보이는가(`.dv-tabs-and-actions-container` — 감추면 `display: none`). */
function headerShown(group: { element: HTMLElement }) {
  const header = group.element.querySelector<HTMLElement>(".dv-tabs-and-actions-container");
  return header !== null && header.style.display !== "none";
}

describe("dock chrome", () => {
  it("draws no dockview tab header on any dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    for (const dock of DOCKS) expect(headerShown(cell(api, dock))).toBe(false);
  });

  it("draws no tab header on the empty editor area, and the tabs once it has some", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    const editorArea = api.groups.find((g) => g.id === EDITOR_AREA_GROUP)!;
    expect(headerShown(editorArea)).toBe(false);
    openEditorTabs(api);
    await settle();
    expect(headerShown(editorArea)).toBe(true);
  });

  it("keeps no strip for a collapsed dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    for (const dock of DOCKS) {
      collapseDock(api, dock);
      expect(area(api, dock)).toEqual({ width: 0, height: 0 });
    }
  });

  it("keeps the tab strip of a floating group", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "floating");
    const floating = api.getPanel("terminal")!.group;
    expect(floating.api.location.type).toBe("floating");
    expect(headerShown(floating)).toBe(true);
  });
});

describe("moving a tool window", () => {
  it("moves a tool window to another dock and shows it there", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
    expect(toolWindowPlace(api, "terminal")).toBe("rightTop");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
    expect(toolWindowDock(api, "terminal")).toBe("rightTop");
  });

  it("expands the dock it moves into", () => {
    const api = dockview();
    buildDefaultLayout(api);
    collapseDock(api, "rightTop");
    moveToolWindow(api, "terminal", "rightTop");
    expect(isDockOpen(api, "rightTop")).toBe(true);
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
  });

  it("collapses the dock a visible tool window left, even with other tool windows still in it", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(isToolWindowOpen(api, "run")).toBe(true);
    moveToolWindow(api, "run", "rightTop");
    expect(cell(api, "bottom").panels.length).toBeGreaterThan(1);
    expect(isDockOpen(api, "bottom")).toBe(false);
    expect(area(api, "bottom")).toEqual({ width: 0, height: 0 });
  });

  it("leaves the dock of a back tab as it was", () => {
    const api = dockview();
    buildDefaultLayout(api);
    // 하단의 앞 탭은 실행이다 — 뒤 탭 터미널을 옮겨도 하단 칸은 그대로 펼쳐 둔다.
    moveToolWindow(api, "terminal", "leftTop");
    expect(isDockOpen(api, "bottom")).toBe(true);
    expect(cell(api, "bottom").activePanel?.id).toBe("run");
  });

  it("collapses an emptied dock, leaving nothing on screen", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "structure", "leftTop");
    expect(cell(api, "leftBottom").panels.filter((p) => !isSlotPanel(p))).toHaveLength(0);
    expect(isDockOpen(api, "leftBottom")).toBe(false);
    expect(area(api, "leftBottom")).toEqual({ width: 0, height: 0 });
  });

  it("keeps the last dock while the tool window is in the centre or floating", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "leftBottom");
    moveToolWindow(api, "terminal", "centre");
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    expect(api.getPanel("terminal")!.group.id).toBe(EDITOR_AREA_GROUP);
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
    expect(toolWindowDock(api, "terminal")).toBe("leftBottom");
    moveToolWindow(api, "terminal", "floating");
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    expect(api.getPanel("terminal")!.group.api.location.type).toBe("floating");
    expect(toolWindowDock(api, "terminal")).toBe("leftBottom");
    moveToolWindow(api, "terminal", "bottom");
    expect(toolWindowPlace(api, "terminal")).toBe("bottom");
    expect(toolWindowDock(api, "terminal")).toBe("bottom");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
  });

  it("keeps the last dock of a tool window hidden in the centre", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "leftTop");
    moveToolWindow(api, "terminal", "centre");
    api.getPanel("terminal")!.api.close();
    await settle();
    expect(toolWindowPlace(api, "terminal")).toBeUndefined();
    expect(toolWindowDock(api, "terminal")).toBe("leftTop");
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
    collapseDock(api, "bottom");
    moveToolWindow(api, "terminal", "bottom");
    expect(isDockOpen(api, "bottom")).toBe(true);
    expect(cell(api, "bottom").activePanel?.id).toBe("terminal");
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("restores the last dock from the saved layout", () => {
    const first = dockview();
    buildDefaultLayout(first);
    moveToolWindow(first, "terminal", "rightBottom");
    moveToolWindow(first, "terminal", "centre");
    const storage = memoryStorage();
    saveLayout(first, storage);

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(toolWindowPlace(second, "terminal")).toBe("centre");
    expect(toolWindowDock(second, "terminal")).toBe("rightBottom");
  });

  it("ignores unknown ids and docks in the saved docks", () => {
    const first = dockview();
    buildDefaultLayout(first);
    moveToolWindow(first, "terminal", "centre");
    const storage = memoryStorage(
      JSON.stringify({
        version: LAYOUT_VERSION,
        layout: first.toJSON(),
        docks: { nope: "leftTop", terminal: "sky", git: "centre", problems: "rightTop" },
      }),
    );
    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(toolWindowDock(second, "terminal")).toBe("bottom");
    expect(toolWindowDock(second, "git")).toBe("bottom");
    // problems 는 저장본의 레이아웃에서 하단에 있다 — 지금 든 칸이 저장본의 「마지막 칸」 을 이긴다.
    expect(toolWindowDock(second, "problems")).toBe("bottom");
  });

  it("a preset brings moved tool windows home, and forgets their last dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
    moveToolWindow(api, "git", "leftBottom");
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
    moveToolWindow(api, "terminal", "rightTop");
    applyPreset(api, "default");
    api.getPanel("terminal")!.api.close();
    expect(toolWindowDock(api, "terminal")).toBe("bottom");

    const first = dockview();
    buildDefaultLayout(first);
    moveToolWindow(first, "problems", "rightBottom");
    const second = dockview();
    restoreLayout(
      second,
      memoryStorage(JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() })),
    );
    second.getPanel("problems")!.api.close();
    expect(toolWindowDock(second, "problems")).toBe("rightBottom");
  });

  it("notifies watchers when a tool window changes dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    const listener = vi.fn();
    const watched = watchToolWindows(api, listener);
    moveToolWindow(api, "terminal", "rightTop");
    expect(listener).toHaveBeenCalled();
    watched.dispose();
  });
});

/**
 * dockview 의 HTML5 끌기를 흘린다: `panelId` 의 탭에서 끌기를 시작해 `target`(그룹이면 그 내용) 위로 끌고 놓는다. happy-dom 은 요소
 * 크기가 0 이라 dockview 가 놓을 자리를 셈하지 않으므로 내용 요소에 크기를 준다. 놓을 자리 표시가 떴는지(`overlay`)를 돌려준다.
 */
function dragTabOnto(
  panelId: string,
  target: { element: HTMLElement },
  { x = 100, y = 300 }: { x?: number; y?: number } = {},
) {
  const tab = document.querySelector<HTMLElement>(`.dv-tab[data-tab-panel-id="${panelId}"]`)!;
  const content =
    target.element.querySelector<HTMLElement>(".dv-content-container") ?? target.element;
  Object.defineProperty(content, "offsetWidth", { configurable: true, get: () => 260 });
  Object.defineProperty(content, "offsetHeight", { configurable: true, get: () => 600 });
  const transfer = new DataTransfer();
  const at = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: x, clientY: y };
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
    expect(acceptsDrop(cell(api, "leftTop"))).toBe(false);
    collapseDock(api, "bottom");
    expect(acceptsDrop(cell(api, "bottom"))).toBe(false);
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
    expect(dragTabOnto("terminal", cell(api, "leftTop"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    // 에디터 탭도 — 탭 줄도 바 단추도 없는 칸에 갇힌다.
    expect(dragTabOnto("editor-1", cell(api, "bottom"))).toEqual({ overlay: false });
    expect(isEditorGroup(api.getPanel("editor-1")!.group)).toBe(true);
  });

  it("shows no drop target and moves nothing when a floating tab is dragged onto a dock", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api);
    moveToolWindow(api, "terminal", "floating");
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    // 떠 있는 창의 탭 줄은 둔다(창을 옮기는 손잡이) — 그 탭도 칸에는 놓이지 않는다.
    expect(dragTabOnto("terminal", cell(api, "leftTop"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
    expect(dragTabOnto("terminal", cell(api, "rightTop"))).toEqual({ overlay: false });
    expect(toolWindowPlace(api, "terminal")).toBe("floating");
  });

  it("still splits the centre with a dragged tab, inside the editor area", () => {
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
    expect(isEditorGroup(api.getPanel("editor-2")!.group)).toBe(true);
    // 하단 칸은 여전히 전체 너비다 — 쪼갠 그룹이 뼈대 밖에 생기지 않았다.
    expect(area(api, "bottom").width).toBe(WIDTH);
  });

  it("stops guarding after dispose", () => {
    const api = dockview();
    buildDefaultLayout(api);
    guardDockDrops(api).dispose();
    moveToolWindow(api, "terminal", "centre");
    expect(dragTabOnto("terminal", cell(api, "leftTop"))).toEqual({ overlay: true });
  });
});

describe("tool window actions", () => {
  it("shows a tool window, and collapses its dock when it is already the active one", () => {
    const api = dockview();
    buildDefaultLayout(api);
    toggleToolWindow(api, "commit");
    expect(api.activePanel?.id).toBe("commit");
    expect(isDockOpen(api, "leftTop")).toBe(true);

    toggleToolWindow(api, "commit");
    expect(isDockOpen(api, "leftTop")).toBe(false);
    // 같은 쪽의 아래 칸은 그대로다.
    expect(isDockOpen(api, "leftBottom")).toBe(true);
    expect(placement(api).commit).toBe("leftTop");

    toggleToolWindow(api, "commit");
    expect(isDockOpen(api, "leftTop")).toBe(true);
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
    for (const dock of DOCKS) expect(isDockOpen(api, dock)).toBe(false);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("toggles the maximized editor by folding only the docks that were open", () => {
    const api = dockview();
    buildDefaultLayout(api);
    collapseDock(api, "bottom");
    toggleEditorMaximized(api);
    for (const dock of DOCKS) expect(isDockOpen(api, dock)).toBe(false);
    toggleEditorMaximized(api);
    expect(isDockOpen(api, "leftTop")).toBe(true);
    expect(isDockOpen(api, "leftBottom")).toBe(true);
    expect(isDockOpen(api, "rightTop")).toBe(true);
    // 최대화 전에 접혀 있던 칸은 그대로 접혀 있다.
    expect(isDockOpen(api, "bottom")).toBe(false);
  });

  it("moves the edge between the two cells of a side with ↑↓, and the outer edge with ←→", () => {
    const api = dockview();
    buildDefaultLayout(api);
    const top = area(api, "leftTop").height;
    expect(resizeToolWindow(api, "project", "down")).toBe(true);
    expect(area(api, "leftTop").height).toBe(top + 20);
    expect(resizeToolWindow(api, "structure", "down")).toBe(true);
    expect(area(api, "leftTop").height).toBe(top + 40);
    expect(resizeToolWindow(api, "project", "right")).toBe(true);
    expect(area(api, "leftTop").width).toBe(280);
    // 혼자 보이는 칸에는 ↑↓ 가 엇갈린 화살표다.
    expect(resizeToolWindow(api, "notifications", "up")).toBe(false);
    expect(resizeToolWindow(api, "run", "left")).toBe(false);
    expect(resizeToolWindow(api, "run", "up")).toBe(true);
    expect(area(api, "bottom").height).toBe(220);
  });
});

describe("tool window bar button", () => {
  it("folds the dock of a tool window on screen whatever has the focus, and shows it otherwise", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    // 활성 패널은 에디터 탭이다 — 열기 액션(toggleToolWindow)은 이때 접지 않는다.
    toggleToolWindow(api, "project");
    expect(isDockOpen(api, "leftTop")).toBe(true);
    api.getPanel("editor-1")!.api.setActive();

    toggleFromToolWindowBar(api, "project");
    expect(isDockOpen(api, "leftTop")).toBe(false);
    toggleFromToolWindowBar(api, "project");
    expect(isDockOpen(api, "leftTop")).toBe(true);

    // 뒤 탭은 보이지 않으니 앞으로 띄운다.
    toggleFromToolWindowBar(api, "commit");
    expect(cell(api, "leftTop").activePanel?.id).toBe("commit");
    expect(isDockOpen(api, "leftTop")).toBe(true);

    // 숨긴 것은 다시 연다.
    api.getPanel("git")!.api.close();
    await settle();
    toggleFromToolWindowBar(api, "git");
    expect(placement(api).git).toBe("bottom");
    expect(cell(api, "bottom").activePanel?.id).toBe("git");
  });

  it("hides a tool window moved to the centre, which has no dock to fold, and reopens it there", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    moveToolWindow(api, "structure", "centre");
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
    [
      "missing a piece of the skeleton",
      () => {
        // 버전 2 인데 dock 이 edge group 이다(뼈대가 없다).
        const layout = JSON.parse(v1Save()).layout;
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
  const tick = () => Promise.resolve();

  it("saves within one frame of the first change, without later changes pushing it back", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });

    api.getPanel("terminal")!.api.moveTo({ group: cell(api, "rightTop") });
    await tick();
    vi.advanceTimersByTime(10);
    // 크기 조절처럼 이어지는 변경. 저장 시점을 미루지 않는다.
    api.getPanel("git")!.api.moveTo({ group: cell(api, "leftTop") });
    await tick();
    vi.advanceTimersByTime(5);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);

    const restored = dockview();
    restoreLayout(restored, storage);
    expect(placement(restored)).toMatchObject({ terminal: "rightTop", git: "leftTop" });
    persisted.dispose();
  });

  it("saves a dock that is folded or resized", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });
    // dockview 는 grid 그룹의 보임에 onDidLayoutChange 를 내지 않는다.
    collapseDock(api, "rightTop");
    await tick();
    vi.advanceTimersByTime(16);
    expect(JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!).layout).toBeDefined();
    cell(api, "bottom").api.setSize({ height: 300 });
    await tick();
    vi.advanceTimersByTime(16);
    persisted.dispose();

    const restored = dockview();
    restoreLayout(restored, storage);
    expect(isDockOpen(restored, "rightTop")).toBe(false);
    expect(area(restored, "bottom").height).toBe(300);
  });

  it("saves a fold alone", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });
    collapseDock(api, "leftBottom");
    vi.advanceTimersByTime(16);
    expect(setItem).toHaveBeenCalledTimes(1);
    persisted.dispose();
  });

  it("flushes a pending save on pagehide", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildDefaultLayout(api);
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    const win = new EventTarget();
    const persisted = persistLayout(api, storage, { frameMs: 16, win });

    api.getPanel("run")!.api.moveTo({ group: cell(api, "rightTop") });
    await tick();
    win.dispatchEvent(new Event("pagehide"));
    expect(setItem).toHaveBeenCalledTimes(1);
    const restored = dockview();
    restoreLayout(restored, storage);
    expect(placement(restored).run).toBe("rightTop");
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
    expect(centreGroups(second)).toEqual([["terminal"]]);
    // 비게 된 에디터 영역의 자리 그룹은 남는다 — 탭을 다 옮긴 쪼갠 그룹이 있어 지금은 숨는다.
    expect(second.getGroup(EDITOR_AREA_GROUP)).toBeDefined();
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

describe("editor area", () => {
  it("hides the empty editor area while another editor group shows tabs, and shows it again when they close", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    const editorArea = api.getGroup(EDITOR_AREA_GROUP)!;
    api.getPanel("editor-1")!.api.close();
    await settle();
    expect(editorArea.api.isVisible).toBe(false);
    api.getPanel("editor-2")!.api.close();
    await settle();
    expect(editorArea.api.isVisible).toBe(true);
    expect(api.groups.filter(isEditorGroup).map((g) => g.id)).toEqual([EDITOR_AREA_GROUP]);
  });
});

describe("layout presets", () => {
  /** 칸마다 보이는 툴 윈도우 · 접힘. */
  function docks(api: DockviewApi) {
    return Object.fromEntries(
      DOCKS.map((d) => [d, { active: cell(api, d).activePanel?.id, open: isDockOpen(api, d) }]),
    ) as Record<Dock, { active: string | undefined; open: boolean }>;
  }

  const DEFAULT = {
    leftTop: { active: "project", open: true },
    leftBottom: { active: "structure", open: true },
    bottom: { active: "run", open: true },
    rightTop: { active: "notifications", open: true },
    rightBottom: { active: "slot:rightBottom", open: false },
  };
  const GIT_REVIEW = {
    ...DEFAULT,
    leftTop: { active: "commit", open: true },
    leftBottom: { active: "structure", open: false },
    bottom: { active: "git", open: true },
    rightTop: { active: "notifications", open: false },
  };
  // DB(M3-20): 탐색기를 띄우고 나머지를 접어 가운데(SQL 콘솔과 그 결과)를 넓게.
  const DB = {
    ...DEFAULT,
    leftTop: { active: "database", open: true },
    leftBottom: { active: "structure", open: false },
    bottom: { active: "run", open: false },
    rightTop: { active: "notifications", open: false },
  };

  it("opens the commit and Git log tool windows with a tall log for Git review", () => {
    const api = dockview();
    buildDefaultLayout(api);
    applyPreset(api, "gitReview");
    expect(docks(api)).toEqual(GIT_REVIEW);
    expect(area(api, "bottom").height).toBe(320);
    expect(area(api, "leftTop").width).toBe(260);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("shows the database explorer and folds the rest for the DB preset", () => {
    const api = dockview();
    buildDefaultLayout(api);
    applyPreset(api, "db");
    expect(docks(api)).toEqual(DB);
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
    expect(area(api, "bottom").height).toBe(200);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("brings back hidden tool windows and those moved to the centre, a floating group or another dock", async () => {
    const api = dockview();
    buildDefaultLayout(api);
    api.getPanel("agent")!.api.close();
    api.getPanel("git")!.api.close();
    await settle();
    moveToolWindow(api, "terminal", "leftTop");
    moveToolWindow(api, "structure", "centre");
    api.addFloatingGroup(api.getPanel("problems")!);
    expect(hiddenPanels(api).has("git")).toBe(true);

    applyPreset(api, "gitReview");
    await settle();
    expect(placement(api)).toEqual(defaultPlacement);
    expect(hiddenPanels(api).size).toBe(0);
    // 툴 윈도우가 떠난 가운데 · floating 그룹은 남지 않는다.
    expect(centreGroups(api)).toEqual([]);
    expect(api.groups.filter((g) => g.api.location.type === "floating")).toHaveLength(0);
    // 차례도 프리셋의 것이다.
    expect(
      cell(api, "bottom")
        .panels.filter((p) => !isSlotPanel(p))
        .map((p) => p.id),
    ).toEqual(PANELS.filter((p) => p.home === "bottom").map((p) => p.id));
    expect(docks(api).bottom.active).toBe("git");
  });

  it("keeps the editor tabs, their groups and the active tab", () => {
    const api = dockview();
    buildDefaultLayout(api);
    openEditorTabs(api);
    const editors = ["editor-1", "editor-2"].map((id) => api.getPanel(id)!);
    editors[0]!.api.updateParameters({ path: "/p/a.rs", pinned: true });
    editors[1]!.api.setActive();
    const groups = api.groups.filter(isEditorGroup).map((g) => g.id);
    const removed: string[] = [];
    api.onDidRemovePanel((p) => removed.push(p.id));

    applyPreset(api, "gitReview");
    applyPreset(api, "default");
    expect(removed).toEqual([]);
    expect(["editor-1", "editor-2"].map((id) => api.getPanel(id))).toEqual(editors);
    expect(api.groups.filter(isEditorGroup).map((g) => g.id)).toEqual(groups);
    expect(editors[0]!.params).toMatchObject({ pinned: true });
    expect(api.activePanel).toBe(editors[1]);
  });

  it("shrinks a dock that would not fit the window", () => {
    const api = dockview();
    api.layout(600, 400);
    buildDefaultLayout(api);
    applyPreset(api, "gitReview");
    // 좌우는 너비의 1/4(150), 하단은 높이의 0.45(180)까지.
    expect(area(api, "leftTop").width).toBe(150);
    expect(area(api, "bottom").height).toBe(180);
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
    expect(docks(second)).toEqual(GIT_REVIEW);
    expect(area(second, "bottom").height).toBe(320);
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
    expect(docks(second)).toEqual(DB);
    expect(placement(second)).toEqual(defaultPlacement);
  });
});

// V1-41: 툴 윈도우 바의 열림 표시는 툴 윈도우가 화면에 보이는가다 — 그 그룹의 앞 탭이고, 칸이면 펼쳐져 있다.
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
    expect(openToolWindows(api)).toEqual(["project", "structure", "run", "notifications"]);

    const steps: [() => void, string[]][] = [
      [
        () => api.getPanel("commit")!.api.setActive(),
        ["commit", "structure", "run", "notifications"],
      ],
      [() => collapseDock(api, "bottom"), ["commit", "structure", "notifications"]],
      [() => expandDock(api, "bottom"), ["commit", "structure", "run", "notifications"]],
      [() => api.getPanel("notifications")!.api.close(), ["commit", "structure", "run", "agent"]],
      [
        () => moveToolWindow(api, "debug", "centre"),
        ["commit", "structure", "run", "debug", "agent"],
      ],
      [
        () => api.addFloatingGroup(api.getPanel("problems")!),
        ["commit", "structure", "run", "debug", "problems", "agent"],
      ],
      [
        () => api.getPanel("terminal")!.api.setActive(),
        ["commit", "structure", "debug", "problems", "terminal", "agent"],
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
    expect(openToolWindows(api)).toEqual(["project", "structure", "run", "notifications"]);
    expect(seen.at(-1)).toEqual(["project", "structure", "run", "notifications"]);
  });

  it("follow a restored save with hidden tool windows and a folded dock", async () => {
    const first = dockview();
    buildDefaultLayout(first);
    first.getPanel("project")!.api.close();
    first.getPanel("commit")!.api.setActive();
    first.getPanel("debug")!.api.setActive();
    collapseDock(first, "rightTop");
    collapseDock(first, "leftBottom");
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
    collapseDock(api, "bottom");
    expect(calls).toBe(0);
  });
});
