// @vitest-environment happy-dom
import { createDockview, themeLight, type DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDITOR_PANEL, openTab } from "../editor/editor-tabs";
import { dragTabOnto } from "../test-support/dock-drag";
import { openDocks as expandDocks } from "../test-support/open-docks";
import { DOCK_DRAG } from "./dock-drag";
import { EDITOR_AREA_GROUP, isEditorGroup, isSlotPanel, newEditorGroup } from "./dock-groups";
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
function dockview(gap = 0): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    ...DOCK_DRAG,
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    createTabComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    theme: { ...themeLight, gap },
  });
  api.layout(WIDTH, HEIGHT);
  // 앱(project-window.tsx 의 ProjectDock)처럼 닫기를 숨김으로 기록하고 칸 크기를 지킨다.
  trackHiddenPanels(api);
  trackDockLayout(api, element, gap);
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

/** 네 칸(왼쪽 둘 · 하단 200 px · 오른쪽 위)이 다 열린 배치. 칸을 다루는 시험이 쓴다. */
function buildOpenLayout(api: DockviewApi) {
  buildDefaultLayout(api);
  openDocks(api);
}

function openDocks(api: DockviewApi) {
  expandDocks(api);
  for (let i = 0; i < 3; i++) resizeToolWindow(api, "run", "down");
}

/** 가운데 에디터 그룹마다 든 패널. */
function centreGroups(api: DockviewApi): string[][] {
  return api.groups.filter(isEditorGroup).map((g) => g.panels.map((p) => p.id));
}

/** 에디터 영역의 자리 그룹. */
function editorArea(api: DockviewApi) {
  return api.groups.find((g) => g.id === EDITOR_AREA_GROUP)!;
}

/** 칸 뒤(오른쪽 · 아래)의 분할선을 `by` px 끈다. 칸이 든 분할 중 그 방향의 가장 가까운 것이다. `before` 면 칸 앞의 분할선. */
function dragSash(
  api: DockviewApi,
  dock: Dock,
  by: { x?: number; y?: number },
  { before = false, during }: { before?: boolean; during?: () => void } = {},
) {
  const axis = by.x !== undefined ? "dv-horizontal" : "dv-vertical";
  let view = cell(api, dock).element.closest<HTMLElement>(".dv-view")!;
  while (!view.parentElement!.parentElement!.classList.contains(axis))
    view = view.parentElement!.closest<HTMLElement>(".dv-view")!;
  const split = view.parentElement!.parentElement!;
  const index = [...view.parentElement!.children].indexOf(view) - (before ? 1 : 0);
  const sash = split.querySelector(":scope > .dv-sash-container")!.children[index]!;
  const at = (type: string, k: number) =>
    new PointerEvent(type, {
      bubbles: true,
      clientX: 500 + (by.x ?? 0) * k,
      clientY: 400 + (by.y ?? 0) * k,
    });
  sash.dispatchEvent(at("pointerdown", 0));
  document.dispatchEvent(at("pointermove", 0.5));
  document.dispatchEvent(at("pointermove", 1));
  during?.();
  document.dispatchEvent(at("pointerup", 1));
}

/** 칸 크기 한 벌: 왼쪽 · 오른쪽 폭, 하단 높이, 왼쪽 위 칸의 높이. */
function docksOf(api: DockviewApi) {
  return {
    left: cell(api, "leftTop").width,
    right: cell(api, "rightTop").width,
    bottom: cell(api, "bottom").height,
    leftTop: cell(api, "leftTop").height,
  };
}

/** 뼈대 그룹 여섯이 있고, 에디터 영역에는 자리 패널만 있고, 가운데 줄은 늘 [왼쪽 | 가운데 | 오른쪽] 셋이다. */
function expectSkeleton(api: DockviewApi) {
  expect(api.groups.filter((g) => !isEditorGroup(g)).map((g) => g.id)).toEqual(
    expect.arrayContaining([EDITOR_AREA_GROUP, ...DOCKS.map((d) => `dock-${d}`)]),
  );
  expect(editorArea(api).panels.map((p) => p.id)).toEqual(["slot:editor"]);
  expect(cell(api, "bottom").width).toBe(api.width);
  const row = cell(api, "bottom").element.closest(".dv-view")!.previousElementSibling!;
  expect(row.querySelector(".dv-view-container")!.children).toHaveLength(3);
}

/** 가운데에 에디터 탭 둘(나눈 두 그룹)을 연다. */
function openEditorTabs(api: DockviewApi, direction: "right" | "below" = "right") {
  api.addPanel({
    id: "editor-1",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referenceGroup: newEditorGroup(api) },
  });
  api.addPanel({
    id: "editor-2",
    component: EDITOR_PANEL,
    params: { path: "/p/a.rs" },
    position: { referencePanel: "editor-1", direction },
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
    expect(centreGroups(api)).toEqual([]);
  });

  it("opens with the project tool window alone, so the editor has the room", () => {
    const api = dockview();
    buildDefaultLayout(api);
    expect(openToolWindows(api)).toEqual(["project"]);
    expect(area(api, "leftTop")).toEqual({ width: 260, height: HEIGHT });
    expect(editorArea(api).width).toBe(WIDTH - 260);
    // 접힌 칸은 열 때 쓸 크기를 안다.
    expandDock(api, "bottom");
    expect(area(api, "bottom")).toEqual({ width: WIDTH, height: 260 });
  });

  it("has no tool window that is always empty", () => {
    const ids = PANELS.map((p) => p.id);
    expect(ids).not.toContain("search");
    expect(ids).not.toContain("queryResults");
  });

  it("shows the project and structure tool windows one above the other on the left", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    expect(area(api, "bottom")).toEqual({ width: WIDTH, height: 200 });
    // 오른쪽 위 칸 혼자라 오른쪽 쪽 전체 높이를 쓴다.
    expect(area(api, "rightTop").height).toBe(HEIGHT - 200);
    expect(area(api, "rightBottom")).toEqual({ width: 0, height: 0 });
  });

  it("keeps a dock group that has no tool window, out of sight", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    dragSash(api, "leftTop", { y: 400 - cell(api, "leftTop").height });
    expect(area(api, "leftTop").height).toBe(400);
    collapseDock(api, "leftBottom");
    expandDock(api, "leftBottom");
    expect(area(api, "leftTop").height).toBe(400);
    expect(area(api, "leftBottom").height).toBe(HEIGHT - 200 - 400);
  });

  it("moves a tool window into a lower cell and shows the side split", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    expect(centreGroups(api)).toEqual([]);
  });

  // dockview 는 그룹을 지울 때 크기를 다시 나눈 **뒤에** 그룹 목록에서 뺀다 — 하나씩 닫으며 사이마다 기다려야 그 틈이 드러난다.
  it.each([
    ["right", ["editor-2", "editor-1"]],
    ["right", ["editor-1", "editor-2"]],
    ["below", ["editor-2", "editor-1"]],
    ["below", ["editor-1", "editor-2"]],
  ] as const)(
    "keeps the dock sizes when tabs split %s close one at a time, %j",
    async (direction, order) => {
      const api = dockview();
      buildOpenLayout(api);
      const before = docksOf(api);
      openEditorTabs(api, direction);
      await settle();
      for (const id of order) {
        api.getPanel(id)!.api.close();
        await settle();
        expect(docksOf(api)).toEqual(before);
        expect(dockSizes(api)).toEqual({ left: 260, right: 260, bottom: 200 });
      }
      expect(editorArea(api).api.isVisible).toBe(true);
      expect(editorArea(api).width).toBe(WIDTH - 520);
      expectSkeleton(api);
    },
  );

  it("shows the editor area for real after nested splits close in any order", async () => {
    const ids = ["editor-1", "editor-2", "editor-3"];
    const orders = ids.flatMap((a) =>
      ids.filter((b) => b !== a).map((b) => [a, b, ids.find((c) => c !== a && c !== b)!]),
    );
    for (const direction of ["right", "below"] as const)
      for (const order of orders) {
        const api = dockview();
        buildOpenLayout(api);
        openEditorTabs(api, direction);
        api.addPanel({
          id: "editor-3",
          component: EDITOR_PANEL,
          position: {
            referencePanel: "editor-2",
            direction: direction === "right" ? "below" : "left",
          },
        });
        for (const id of order) {
          api.getPanel(id)!.api.close();
          await settle();
        }
        const { api: areaApi, width, height } = editorArea(api);
        expect([areaApi.isVisible, width, height]).toEqual([true, WIDTH - 520, HEIGHT - 200]);
        expect(docksOf(api)).toMatchObject({ left: 260, right: 260, bottom: 200 });
      }
  });

  it("keeps the dock sizes when the tab set is swapped, as a worktree switch does", async () => {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { x: 40 });
    const before = docksOf(api);
    openEditorTabs(api);
    await settle();
    // 떠나는 묶음을 닫고(닫기마다 확인을 기다린다) 새 묶음을 연다 — layout/worktree-session.ts `switchTo`.
    for (const id of ["editor-1", "editor-2"]) {
      api.getPanel(id)!.api.close();
      await settle();
    }
    for (const path of ["/w/a.rs", "/w/b.rs"]) {
      openTab(api, { path });
      await settle();
    }
    expect(docksOf(api)).toEqual(before);
    expect(before.left).toBe(300);
    expect(centreGroups(api).map((g) => g.length)).toEqual([2]);
    expectSkeleton(api);
  });

  it("keeps the ratio of split editors when the window or a dock changes", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    const widths = () => ["editor-1", "editor-2"].map((id) => api.getPanel(id)!.group.width);
    expect(widths()).toEqual([380, 380]);
    api.layout(1000, HEIGHT);
    await settle();
    expect(widths()).toEqual([240, 240]);
    api.layout(WIDTH, HEIGHT);
    await settle();
    collapseDock(api, "rightTop");
    expect(widths()).toEqual([510, 510]);
    expandDock(api, "rightTop");
    expect(widths()).toEqual([380, 380]);
  });

  it("comes back to the remembered sizes after the window was too small for them", async () => {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { y: 50 });
    const before = docksOf(api);
    api.layout(400, 260);
    await settle();
    // 다 들어가지 않는 동안은 줄여 그리고 가운데를 남긴다.
    expect(docksOf(api)).toMatchObject({ left: 150, right: 150 });
    expect(editorArea(api).width).toBe(100);
    api.layout(WIDTH, HEIGHT);
    await settle();
    expect(docksOf(api)).toEqual(before);
  });

  it("does not take a size dockview gave by itself for the user's", async () => {
    const api = dockview();
    buildOpenLayout(api);
    // 사람이 아니라 코드가 바꾼 크기 — 되돌린다.
    cell(api, "leftTop").api.setSize({ width: 500 });
    await settle();
    expect(docksOf(api)).toMatchObject({ left: 260, right: 260 });
    expect(dockSizes(api).left).toBe(260);
  });

  it("keeps the dock sizes when the window is resized", async () => {
    const api = dockview();
    buildOpenLayout(api);
    api.layout(1600, 900);
    await settle();
    expect(area(api, "leftTop").width).toBe(260);
    expect(area(api, "bottom")).toEqual({ width: 1600, height: 200 });
  });

  it("remembers a size the user drags", () => {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { x: 40 });
    expect(dockSizes(api)).toEqual({ left: 300, right: 260, bottom: 200 });
    collapseDock(api, "leftTop");
    collapseDock(api, "leftBottom");
    expandDock(api, "leftTop");
    expect(area(api, "leftTop").width).toBe(300);
  });

  it("does not shrink a cell a little each time a divider is let go, with a gap between the cards", async () => {
    const api = dockview(6);
    buildOpenLayout(api);
    dragSash(api, "leftTop", { x: 40 });
    dragSash(api, "leftTop", { y: 20 });
    dragSash(api, "bottom", { y: -60 }, { before: true });
    const kept = { ...dockSizes(api) };
    expect(kept).toMatchObject({ left: 300, right: 260, bottom: 260 });
    const drawn = docksOf(api);
    for (let i = 0; i < 10; i++) {
      for (const by of [{ x: 0 }, { y: 0 }]) dragSash(api, "leftTop", by);
      dragSash(api, "bottom", { y: 0 }, { before: true });
      // 접었다 펴면 틈의 몫이 달라진다.
      collapseDock(api, "rightTop");
      expandDock(api, "rightTop");
      await settle();
    }
    expect(dockSizes(api)).toEqual(kept);
    expect(docksOf(api)).toEqual(drawn);
    resizeToolWindow(api, "project", "right");
    resizeToolWindow(api, "project", "left");
    expect(dockSizes(api).left).toBe(300);
  });

  it("keeps the sizes over restarts, folds and a window that shrinks and grows, with a gap", async () => {
    let storage = memoryStorage();
    // 앱의 차례다: 되살린 뒤에 크기를 지키기 시작한다(project-window.tsx 의 ProjectDock).
    const start = () => {
      const element = document.createElement("div");
      document.body.append(element);
      const api = createDockview(element, {
        ...DOCK_DRAG,
        createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
        createTabComponent: () => ({ element: document.createElement("div"), init: () => {} }),
        theme: { ...themeLight, gap: 6 },
      });
      api.layout(WIDTH, HEIGHT);
      restoreLayout(api, storage);
      trackHiddenPanels(api);
      trackDockLayout(api, element, 6);
      return api;
    };
    let api = start();
    openDocks(api);
    dragSash(api, "leftTop", { x: 40 });
    dragSash(api, "leftTop", { y: 30 });
    dragSash(api, "bottom", { y: -60 }, { before: true });
    await settle();
    const kept = { ...dockSizes(api) };
    const drawn = docksOf(api);
    for (let i = 0; i < 6; i++) {
      collapseDock(api, "bottom");
      collapseDock(api, "leftBottom");
      expandDock(api, "leftBottom");
      expandDock(api, "bottom");
      api.layout(500, 300);
      await settle();
      api.layout(1700, 1000);
      await settle();
      api.layout(WIDTH, HEIGHT);
      await settle();
      expect(docksOf(api)).toEqual(drawn);
      storage = memoryStorage();
      saveLayout(api, storage);
      api = start();
      await settle();
      expect(dockSizes(api)).toEqual(kept);
      expect(docksOf(api)).toEqual(drawn);
    }
  });

  it("changes only what the dragged divider moves", async () => {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { y: 20 });
    expect(dockSizes(api)).toEqual({ left: 260, right: 260, bottom: 200, leftTop: 300 });
    // 하단을 높이면 왼쪽 두 칸도 함께 줄지만, 위 칸은 사람이 정한 높이 그대로다.
    dragSash(api, "bottom", { y: -60 }, { before: true });
    expect(dockSizes(api)).toEqual({ left: 260, right: 260, bottom: 260, leftTop: 300 });
    await settle();
    expect(docksOf(api)).toEqual({ left: 260, right: 260, bottom: 260, leftTop: 300 });
  });

  it("does not take a tab that opens or closes during a drag for the user's change", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    dragSash(
      api,
      "leftTop",
      { x: 40 },
      {
        during: () => {
          api.getPanel("editor-2")!.api.close();
          api.getPanel("editor-1")!.api.close();
        },
      },
    );
    await settle();
    expect(docksOf(api)).toMatchObject({ left: 300, right: 260, bottom: 200 });
  });

  it("leaves the skeleton whole when an editor group is maximized and restored", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(first);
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
    buildOpenLayout(first);
    collapseDock(first, "rightTop");
    dragSash(first, "leftTop", { x: 60 });
    dragSash(first, "bottom", { y: -40 }, { before: true });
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
    buildOpenLayout(first);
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
    buildOpenLayout(api);
    api.getPanel("commit")!.api.close();
    await settle();
    showPanel(api, "commit");
    expect(placement(api).commit).toBe("leftTop");
    expect(cell(api, "leftTop").activePanel?.id).toBe("commit");
  });

  it("does not take a moved tool window for a hidden one", async () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
    await settle();
    expect(hiddenPanels(api).size).toBe(0);
  });

  it("ignores unknown entries in the saved hidden list", () => {
    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(first);
    first.getPanel("searchResults")!.api.close();
    // 툴 윈도우를 더하기 전에 만든 저장본처럼 — 숨김 목록에도 없다.
    const storage = memoryStorage(
      JSON.stringify({ version: LAYOUT_VERSION, layout: first.toJSON() }),
    );

    const second = dockview();
    expect(restoreLayout(second, storage)).toBe("restored");
    expect(placement(second).searchResults).toBe("bottom");
  });

  it("leaves a moved tool window where it was moved", async () => {
    const first = dockview();
    buildOpenLayout(first);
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
    ).toEqual(["project", "commit", "database", "structure", "flow"]);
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
    buildOpenLayout(api);
    for (const dock of DOCKS) expect(headerShown(cell(api, dock))).toBe(false);
  });

  it("draws no tab header on the empty editor area, and the tabs once it has some", async () => {
    const api = dockview();
    buildOpenLayout(api);
    expect(headerShown(editorArea(api))).toBe(false);
    openEditorTabs(api);
    await settle();
    // 자리 그룹에는 탭 줄이 생기지 않는다 — 있으면 그 빈자리로 뼈대를 끌어 옮길 수 있다.
    expect(headerShown(editorArea(api))).toBe(false);
    for (const id of ["editor-1", "editor-2"])
      expect(headerShown(api.getPanel(id)!.group)).toBe(true);
  });

  it("keeps no strip for a collapsed dock", () => {
    const api = dockview();
    buildOpenLayout(api);
    for (const dock of DOCKS) {
      collapseDock(api, dock);
      expect(area(api, dock)).toEqual({ width: 0, height: 0 });
    }
  });

  it("keeps the tab strip of a floating group", () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "floating");
    const floating = api.getPanel("terminal")!.group;
    expect(floating.api.location.type).toBe("floating");
    expect(headerShown(floating)).toBe(true);
  });
});

describe("hidden cells", () => {
  const inert = (api: DockviewApi) =>
    api.groups.filter((g) => g.element.hasAttribute("inert")).map((g) => g.id);

  it("keeps the focus and screen readers out of every cell that is not on screen", async () => {
    const api = dockview();
    buildOpenLayout(api);
    // 툴 윈도우가 없는 칸도 그렇다.
    expect(inert(api)).toEqual(["dock-rightBottom"]);
    openEditorTabs(api);
    expect(inert(api).sort()).toEqual(["dock-rightBottom", EDITOR_AREA_GROUP]);
    collapseAllDocks(api);
    expect(inert(api).sort()).toEqual([...DOCKS.map((d) => `dock-${d}`), EDITOR_AREA_GROUP].sort());
    expandDock(api, "leftTop");
    moveToolWindow(api, "agent", "rightBottom");
    applyPreset(api, "db");
    expect(inert(api).sort()).toEqual(
      [
        "dock-bottom",
        "dock-leftBottom",
        "dock-rightBottom",
        "dock-rightTop",
        EDITOR_AREA_GROUP,
      ].sort(),
    );
    for (const id of ["editor-1", "editor-2"]) api.getPanel(id)!.api.close();
    await settle();
    expect(inert(api)).not.toContain(EDITOR_AREA_GROUP);
  });

  it("marks only a folded cell with tool windows as collapsed", () => {
    const api = dockview();
    buildOpenLayout(api);
    collapseDock(api, "bottom");
    const marked = api.groups.filter((g) => g.element.hasAttribute("data-dock-collapsed"));
    expect(marked.map((g) => g.id)).toEqual(["dock-bottom"]);
  });

  it("leaves the empty editor area without a nameless region", () => {
    const api = dockview();
    buildOpenLayout(api);
    const named = (role: string) =>
      [...editorArea(api).element.parentElement!.querySelectorAll(`[role="${role}"]`)].length;
    expect(named("region")).toBe(0);
    expect(named("tabpanel")).toBe(0);
    expect(cell(api, "leftTop").element.getAttribute("role")).toBe("region");
  });

  it("hides a cell when its last tool window leaves it by any path", async () => {
    const api = dockview();
    buildOpenLayout(api);
    // 이 앱의 옮기기(`moveToolWindow`)를 지나지 않고 칸이 비는 길 — 접는 것은 `syncDocks` 뿐이다.
    api.getPanel("structure")!.api.moveTo({ group: cell(api, "leftTop") });
    await settle();
    expect(isDockOpen(api, "leftBottom")).toBe(false);
    expect(area(api, "leftTop")).toEqual({ width: 260, height: HEIGHT - 200 });
  });
});

describe("moving a tool window", () => {
  it("moves a tool window to another dock and shows it there", () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
    expect(toolWindowPlace(api, "terminal")).toBe("rightTop");
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
    expect(toolWindowDock(api, "terminal")).toBe("rightTop");
  });

  it("expands the dock it moves into", () => {
    const api = dockview();
    buildOpenLayout(api);
    collapseDock(api, "rightTop");
    moveToolWindow(api, "terminal", "rightTop");
    expect(isDockOpen(api, "rightTop")).toBe(true);
    expect(isToolWindowOpen(api, "terminal")).toBe(true);
  });

  it("collapses the dock a visible tool window left, even with other tool windows still in it", () => {
    const api = dockview();
    buildOpenLayout(api);
    expect(isToolWindowOpen(api, "run")).toBe(true);
    moveToolWindow(api, "run", "rightTop");
    expect(cell(api, "bottom").panels.length).toBeGreaterThan(1);
    expect(isDockOpen(api, "bottom")).toBe(false);
    expect(area(api, "bottom")).toEqual({ width: 0, height: 0 });
  });

  it("leaves the dock of a back tab as it was", () => {
    const api = dockview();
    buildOpenLayout(api);
    // 하단의 앞 탭은 실행이다 — 뒤 탭 터미널을 옮겨도 하단 칸은 그대로 펼쳐 둔다.
    moveToolWindow(api, "terminal", "leftTop");
    expect(isDockOpen(api, "bottom")).toBe(true);
    expect(cell(api, "bottom").activePanel?.id).toBe("run");
  });

  it("collapses an emptied dock, leaving nothing on screen", () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "structure", "leftTop");
    expect(cell(api, "leftBottom").panels.filter((p) => !isSlotPanel(p))).toHaveLength(0);
    expect(isDockOpen(api, "leftBottom")).toBe(false);
    expect(area(api, "leftBottom")).toEqual({ width: 0, height: 0 });
  });

  it("keeps the last dock while the tool window is in the centre or floating", () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "leftBottom");
    moveToolWindow(api, "terminal", "centre");
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    expect(isEditorGroup(api.getPanel("terminal")!.group)).toBe(true);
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
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "leftTop");
    moveToolWindow(api, "terminal", "centre");
    api.getPanel("terminal")!.api.close();
    await settle();
    expect(toolWindowPlace(api, "terminal")).toBeUndefined();
    expect(toolWindowDock(api, "terminal")).toBe("leftTop");
  });

  it("opens a hidden tool window where it is moved", async () => {
    const api = dockview();
    buildOpenLayout(api);
    api.getPanel("git")!.api.close();
    await settle();
    moveToolWindow(api, "git", "floating");
    expect(toolWindowPlace(api, "git")).toBe("floating");
    expect(hiddenPanels(api).has("git")).toBe(false);
    expect(isToolWindowOpen(api, "git")).toBe(true);
  });

  it("only brings a tool window to the front when it is already there", () => {
    const api = dockview();
    buildOpenLayout(api);
    collapseDock(api, "bottom");
    moveToolWindow(api, "terminal", "bottom");
    expect(isDockOpen(api, "bottom")).toBe(true);
    expect(cell(api, "bottom").activePanel?.id).toBe("terminal");
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("restores the last dock from the saved layout", () => {
    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(first);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "rightTop");
    applyPreset(api, "default");
    api.getPanel("terminal")!.api.close();
    expect(toolWindowDock(api, "terminal")).toBe("bottom");

    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(api);
    const listener = vi.fn();
    const watched = watchToolWindows(api, listener);
    moveToolWindow(api, "terminal", "rightTop");
    expect(listener).toHaveBeenCalled();
    watched.dispose();
  });
});

describe("dockview drags into a dock", () => {
  it("refuses drops into a dock, collapsed or not", () => {
    const api = dockview();
    buildOpenLayout(api);
    expect(acceptsDrop(cell(api, "leftTop"))).toBe(false);
    collapseDock(api, "bottom");
    expect(acceptsDrop(cell(api, "bottom"))).toBe(false);
  });

  it("allows drops in the centre and in floating groups", () => {
    const api = dockview();
    buildOpenLayout(api);
    moveToolWindow(api, "terminal", "centre");
    moveToolWindow(api, "git", "floating");
    expect(acceptsDrop(api.getPanel("terminal")!.group)).toBe(true);
    expect(acceptsDrop(api.getPanel("git")!.group)).toBe(true);
  });

  it("shows no drop target and moves nothing when a centre tab is dragged onto a dock", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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

  it("refuses drops on the outer edge of the window", () => {
    const api = dockview();
    buildOpenLayout(api);
    guardDockDrops(api);
    openEditorTabs(api);
    const root = cell(api, "leftTop").element.closest<HTMLElement>(".dv-dockview")!.parentElement!;
    const overlays: unknown[] = [];
    api.onWillShowOverlay((e) => overlays.push([e.kind, e.defaultPrevented]));
    const { overlay } = dragTabOnto("editor-1", root, { x: 2, y: 300 });
    expect(overlays).toContainEqual(["edge", true]);
    expect(overlay).toBe(false);
    expect(centreGroups(api)).toEqual([["editor-1"], ["editor-2"]]);
    expectSkeleton(api);
  });

  it("puts a floating tab dropped on the empty editor area into a new editor group", async () => {
    const api = dockview();
    buildOpenLayout(api);
    guardDockDrops(api);
    moveToolWindow(api, "terminal", "floating");
    // happy-dom 의 끌기 사건에는 좌표가 없어 늘 왼쪽 가장자리에 놓인다 — 그대로 두면 가운데 줄에 칸이 하나 더 생긴다. 한가운데에
    // 놓는 것은 perf/dock-check 이 본다.
    expect(dragTabOnto("terminal", editorArea(api))).toEqual({ overlay: true });
    await settle();
    expect(toolWindowPlace(api, "terminal")).toBe("centre");
    expect(centreGroups(api)).toEqual([["terminal"]]);
    expect(docksOf(api)).toMatchObject({ left: 260, right: 260, bottom: 200 });
    expectSkeleton(api);
  });

  // 탭 줄의 빈자리는 그룹을 통째로 끄는 손잡이다(dockview `.dv-void-container`).
  it("offers no handle that drags a skeleton group", () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    for (const group of api.groups) expect(headerShown(group)).toBe(isEditorGroup(group));
  });

  it("merges a whole editor group into another and keeps the skeleton", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    await settle();
    api.getPanel("editor-1")!.group.api.moveTo({ group: api.getPanel("editor-2")!.group });
    await settle();
    expect(centreGroups(api)).toEqual([["editor-2", "editor-1"]]);
    expect(docksOf(api)).toMatchObject({ left: 260, right: 260, bottom: 200 });
    expectSkeleton(api);
  });

  it("opens the next tab in the centre after the last editor group floats away", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openTab(api, { path: "/p/a.rs" });
    const { group } = api.getPanel(centreGroups(api)[0]![0]!)!;
    // ⇧ 를 누른 채 탭 줄 빈자리를 끄는 것과 같은 길이다.
    api.addFloatingGroup(group);
    await settle();
    expect(centreGroups(api)).toEqual([]);
    expect(editorArea(api).api.isVisible).toBe(true);
    expect(docksOf(api)).toMatchObject({ left: 260, right: 260, bottom: 200 });
    const { panel } = openTab(api, { path: "/p/b.rs" });
    await settle();
    expect([panel.group.width, panel.group.height]).toEqual([WIDTH - 520, HEIGHT - 200]);
    expectSkeleton(api);
  });

  it("does not make a dock active when the active editor group closes", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    api.getPanel("editor-2")!.api.setActive();
    api.getPanel("editor-2")!.api.close();
    await settle();
    expect(api.activePanel?.id).toBe("editor-1");
    api.getPanel("editor-1")!.api.close();
    await settle();
    expect(api.activeGroup?.id).toBe(EDITOR_AREA_GROUP);
  });

  it("stops guarding after dispose", () => {
    const api = dockview();
    buildOpenLayout(api);
    guardDockDrops(api).dispose();
    moveToolWindow(api, "terminal", "centre");
    expect(dragTabOnto("terminal", cell(api, "leftTop"))).toEqual({ overlay: true });
  });
});

describe("tool window actions", () => {
  it("shows a tool window, and collapses its dock when it is already the active one", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    api.getPanel("terminal")!.api.close();
    await settle();
    toggleToolWindow(api, "terminal");
    expect(placement(api).terminal).toBe("bottom");
    expect(api.activePanel?.id).toBe("terminal");
  });

  it("collapses every dock and keeps the panels", () => {
    const api = dockview();
    buildOpenLayout(api);
    collapseAllDocks(api);
    for (const dock of DOCKS) expect(isDockOpen(api, dock)).toBe(false);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("toggles the maximized editor by folding only the docks that were open", () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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

  it("changes only its own side, taking the space from the centre", async () => {
    const api = dockview();
    buildOpenLayout(api);
    openEditorTabs(api);
    for (let i = 0; i < 3; i++) resizeToolWindow(api, "project", "right");
    await settle();
    expect(docksOf(api)).toMatchObject({ left: 320, right: 260, bottom: 200 });
    for (let i = 0; i < 2; i++) resizeToolWindow(api, "notifications", "left");
    await settle();
    expect(docksOf(api)).toMatchObject({ left: 320, right: 300, bottom: 200 });
    expect(dockSizes(api)).toEqual({ left: 320, right: 300, bottom: 200 });
  });

  it.each([
    ["project", "right", "left"],
    ["notifications", "left", "right"],
  ] as const)(
    "leaves the other side alone when split editors leave no more room, from %s",
    async (id, arrow, side) => {
      const api = dockview();
      buildOpenLayout(api);
      // 두 그룹이 나란하면 가운데의 최소 폭은 100 이 아니라 200 이다.
      openEditorTabs(api);
      for (let i = 0; i < 60; i++) resizeToolWindow(api, id, arrow);
      await settle();
      const wanted = { left: 260, right: 260, [side]: WIDTH - 260 - 200 };
      expect(docksOf(api)).toMatchObject(wanted);
      expect(dockSizes(api)).toMatchObject(wanted);
    },
  );

  it("stops where the centre has no more room, and shrinks at once from there", () => {
    const api = dockview();
    buildOpenLayout(api);
    for (let i = 0; i < 60; i++) resizeToolWindow(api, "project", "right");
    // 가운데에 최소 폭(100)을 남기고 오른쪽은 그대로다.
    expect(docksOf(api)).toMatchObject({ left: WIDTH - 260 - 100, right: 260 });
    resizeToolWindow(api, "project", "left");
    expect(docksOf(api)).toMatchObject({ left: WIDTH - 260 - 120, right: 260 });
    for (let i = 0; i < 60; i++) resizeToolWindow(api, "project", "left");
    expect(dockSizes(api).left).toBe(cell(api, "leftTop").width);
    resizeToolWindow(api, "project", "right");
    expect(cell(api, "leftTop").width).toBe(120);
  });
});

describe("tool window bar button", () => {
  it("folds the dock of a tool window on screen whatever has the focus, and shows it otherwise", async () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
      "holding a panel without a kind",
      () => {
        const layout = valid();
        (layout.panels as Record<string, unknown>).gone = null;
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
      "without any tool window",
      () => {
        const layout = valid();
        for (const { id } of PANELS) delete layout.panels[id];
        delete (layout as Partial<typeof layout>).grid;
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

describe("a save that has the two empty tool windows of earlier versions", () => {
  /** 옛 버전의 저장본: 왼쪽 위에 「검색」, 하단에 「쿼리 결과」 가 더 있다. */
  function oldSave(change: (saved: ReturnType<typeof JSON.parse>) => void = () => {}) {
    const api = dockview();
    buildOpenLayout(api);
    const storage = memoryStorage();
    saveLayout(api, storage);
    const saved = JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!);
    saved.hidden = {};
    const leaves = (node: { type: string; data: unknown }): { id: string; views: string[] }[] =>
      node.type === "leaf"
        ? [node.data as { id: string; views: string[] }]
        : (node.data as { type: string; data: unknown }[]).flatMap(leaves);
    for (const [id, dock] of [
      ["search", "dock-leftTop"],
      ["queryResults", "dock-bottom"],
    ] as const) {
      saved.layout.panels[id] = { id, contentComponent: "toolWindow", title: id };
      leaves(saved.layout.grid.root)
        .find((g) => g.id === dock)!
        .views.push(id);
    }
    change(saved);
    return memoryStorage(JSON.stringify(saved));
  }

  it("keeps the docks the user had open", () => {
    const api = dockview();
    expect(restoreLayout(api, oldSave())).toBe("restored");
    expect(openToolWindows(api)).toEqual(["project", "structure", "run", "notifications"]);
    expect(api.getPanel("search")).toBeUndefined();
    expect(api.getPanel("queryResults")).toBeUndefined();
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("keeps them closed for an earlier version that opens this save", () => {
    const api = dockview();
    const storage = oldSave();
    restoreLayout(api, storage);
    saveLayout(api, storage);
    const saved = JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!);
    // 옛 버전은 저장본에도 `hidden` 에도 없는 툴 윈도우를 제자리에 넣으면서 그 칸을 편다.
    expect(saved.hidden).toEqual({ search: "leftTop", queryResults: "bottom" });
    expect(Object.keys(saved.layout.panels)).not.toContain("search");
  });
});

describe("a save from a later version", () => {
  type Node = { type: string; data: unknown; size?: number };
  type Group = { id: string; views: string[]; activeView?: string };
  const leaves = (node: Node): Group[] =>
    node.type === "leaf" ? [node.data as Group] : (node.data as Node[]).flatMap(leaves);

  /** 사람이 손댄 레이아웃의 저장본. `change` 가 뒤 버전이 더한 것을 넣는다. */
  function save(change?: (saved: ReturnType<typeof JSON.parse>, groups: Group[]) => void) {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { x: 60 });
    moveToolWindow(api, "git", "leftBottom");
    moveToolWindow(api, "terminal", "centre");
    moveToolWindow(api, "problems", "floating");
    collapseDock(api, "rightTop");
    const storage = memoryStorage();
    saveLayout(api, storage);
    const saved = JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!);
    change?.(saved, leaves(saved.layout.grid.root));
    return memoryStorage(JSON.stringify(saved));
  }

  function open(storage: ReturnType<typeof memoryStorage>) {
    const api = dockview();
    expect(restoreLayout(api, storage)).toBe("restored");
    return api;
  }

  /** 화면에 보이는 것 전부. */
  const look = (api: DockviewApi) => ({
    places: placement(api),
    sizes: docksOf(api),
    open: DOCKS.filter((d) => isDockOpen(api, d)),
    fronts: DOCKS.map((d) => cell(api, d).activePanel?.id),
    centre: centreGroups(api),
    floating: api.groups
      .filter((g) => g.api.location.type === "floating")
      .map((g) => g.panels.map((p) => p.id)),
  });

  const add = (saved: ReturnType<typeof JSON.parse>, id: string, contentComponent = "toolWindow") =>
    (saved.layout.panels[id] = { id, contentComponent, title: id });
  const group = (groups: Group[], id: string) => groups.find((g) => g.id === id)!;

  it.each<[string, Parameters<typeof save>[0]]>([
    [
      "behind the open one",
      (saved, groups) => {
        add(saved, "later");
        group(groups, "dock-leftTop").views.push("later");
      },
    ],
    [
      "alone in a hidden dock",
      (saved, groups) => {
        add(saved, "later");
        const dock = group(groups, "dock-rightBottom");
        dock.views.push("later");
        dock.activeView = "later";
      },
    ],
    [
      "alone in a group in the middle that was active",
      (saved) => {
        add(saved, "later", "laterKind");
        const leaf = (node: Node): Node | undefined =>
          node.type === "leaf"
            ? undefined
            : (node.data as Node[]).some((n) => (n.data as Group).id === EDITOR_AREA_GROUP)
              ? node
              : (node.data as Node[]).map(leaf).find(Boolean);
        (leaf(saved.layout.grid.root)!.data as Node[]).push({
          type: "leaf",
          size: 200,
          data: { id: "later-group", views: ["later"], activeView: "later" },
        } as Node);
        saved.layout.activeGroup = "later-group";
      },
    ],
    [
      "alone in a floating window",
      (saved) => {
        add(saved, "later");
        saved.layout.floatingGroups.push({
          data: { id: "later-float", views: ["later"], activeView: "later" },
          position: { left: 10, top: 10, width: 300, height: 200 },
        });
      },
    ],
    [
      "in a dock it does not know either",
      (saved) => {
        add(saved, "later");
        add(saved, "slot:laterDock", saved.layout.panels["slot:bottom"].contentComponent);
        saved.layout.grid.root.data.push({
          type: "leaf",
          size: 200,
          data: { id: "dock-laterDock", views: ["slot:laterDock", "later"], activeView: "later" },
        });
      },
    ],
    [
      "closed, with a dock of its own",
      (saved) => {
        saved.hidden.later = "laterDock";
        saved.docks.later = "laterDock";
        saved.sizes.laterDock = 120;
      },
    ],
  ])("opens as before without a tool window it does not know: %s", (_, change) => {
    const expected = look(open(save()));
    const api = open(save(change));
    expect(look(api)).toEqual(expected);
    expect(api.getPanel("later")).toBeUndefined();
    expect(api.groups.every((g) => g.panels.length > 0)).toBe(true);
    expect(api.activeGroup === undefined || api.groups.includes(api.activeGroup)).toBe(true);
    expectSkeleton(api);
  });

  it("shows another tool window of the dock when the unknown one was in front", () => {
    const api = open(
      save((saved, groups) => {
        add(saved, "later");
        const dock = group(groups, "dock-leftTop");
        dock.views.push("later");
        dock.activeView = "later";
      }),
    );
    expect(isDockOpen(api, "leftTop")).toBe(true);
    expect(placement(api)[cell(api, "leftTop").activePanel!.id]).toBe("leftTop");
    expect(docksOf(api).left).toBe(320);
  });

  it("saves again what it opened", () => {
    const storage = save((saved, groups) => {
      add(saved, "later");
      group(groups, "dock-leftTop").views.push("later");
    });
    const api = open(storage);
    saveLayout(api, storage);
    expect(storage.items.get(LAYOUT_STORAGE_KEY)).not.toContain("later");
    expect(look(open(storage))).toEqual(look(api));
  });
});

describe("a save whose skeleton is broken", () => {
  type Node = { type: string; data: unknown; visible?: boolean };
  type Group = { id: string; views: string[]; activeView?: string };
  const leaves = (node: Node): Group[] =>
    node.type === "leaf" ? [node.data as Group] : (node.data as Node[]).flatMap(leaves);
  const drop = (node: Node, id: string) => {
    if (node.type !== "branch") return;
    const kids = node.data as Node[];
    node.data = kids.filter((k) => k.type !== "leaf" || (k.data as Group).id !== id);
    kids.forEach((k) => drop(k, id));
  };

  /** 사람이 손댄 레이아웃의 저장본을 `break` 로 망가뜨린다. */
  function broken(change: (layout: ReturnType<DockviewApi["toJSON"]>, root: Node) => void) {
    const api = dockview();
    buildOpenLayout(api);
    dragSash(api, "leftTop", { x: 60 });
    moveToolWindow(api, "git", "leftBottom");
    moveToolWindow(api, "terminal", "centre");
    moveToolWindow(api, "problems", "floating");
    collapseDock(api, "rightTop");
    const storage = memoryStorage();
    saveLayout(api, storage);
    const saved = JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!);
    change(saved.layout, saved.layout.grid.root);
    return memoryStorage(JSON.stringify(saved));
  }

  const cases: [string, Parameters<typeof broken>[0]][] = [
    // 리뷰 F2 (a): 에디터 영역을 다른 그룹에 합치면 자리 패널이 그 그룹으로 가고 자리 그룹이 없다.
    [
      "the editor area merged into another group",
      (_, root) => {
        drop(root, EDITOR_AREA_GROUP);
        leaves(root)
          .find((g) => g.views.includes("terminal"))!
          .views.unshift("slot:editor");
      },
    ],
    // 리뷰 F2 (b): 에디터 영역이 떠 있는 창이 됐다.
    [
      "the editor area floating",
      (layout, root) => {
        drop(root, EDITOR_AREA_GROUP);
        layout.floatingGroups!.push({
          data: { id: EDITOR_AREA_GROUP, views: ["slot:editor"], activeView: "slot:editor" },
          position: { left: 0, top: 0, width: 300, height: 200 },
        } as never);
      },
    ],
    // 에디터 탭을 자리 그룹에 넣던 때의 저장본: 가운데 툴 윈도우가 자리 그룹에 들었다.
    [
      "a tool window inside the editor area",
      (_, root) => {
        const all = leaves(root);
        const centre = all.find((g) => g.views.includes("terminal"))!;
        const { id } = centre;
        all.find((g) => g.id === EDITOR_AREA_GROUP)!.views.push("terminal");
        drop(root, id);
      },
    ],
    [
      "a cell without its slot",
      (_, root) =>
        void leaves(root)
          .find((g) => g.id === "dock-bottom")!
          .views.shift(),
    ],
  ];

  it.each(cases)("keeps the places, sizes and folds of a save with %s", (_, change) => {
    const api = dockview();
    expect(restoreLayout(api, broken(change))).toBe("restored");
    expect(placement(api)).toEqual({
      ...defaultPlacement,
      git: "leftBottom",
      terminal: "centre",
      problems: "floating",
    });
    expect(docksOf(api)).toMatchObject({ left: 320, bottom: 200 });
    expect(DOCKS.filter((d) => isDockOpen(api, d))).toEqual(["leftTop", "leftBottom", "bottom"]);
    expect(isToolWindowOpen(api, "git")).toBe(true);
    expect(editorArea(api).api.isVisible).toBe(false);
    expectSkeleton(api);
  });

  it("puts the tool windows of a lost cell back home", () => {
    const api = dockview();
    const storage = broken((_, root) => drop(root, "dock-leftBottom"));
    expect(restoreLayout(api, storage)).toBe("restored");
    // 저장본이 가리키지 않는 패널은 제자리로 간다.
    expect(placement(api)).toMatchObject({
      git: "bottom",
      structure: "leftBottom",
      terminal: "centre",
    });
    expectSkeleton(api);
  });

  it("reads docks saved as edge groups under the new version", () => {
    const layout = JSON.parse(v1Save()).layout;
    const api = dockview();
    const storage = memoryStorage(JSON.stringify({ version: LAYOUT_VERSION, layout }));
    expect(restoreLayout(api, storage)).toBe("restored");
    expect(placement(api)).toEqual({ ...defaultPlacement, structure: "leftTop" });
    expectSkeleton(api);
  });
});

describe("persistLayout", () => {
  // dockview 는 같은 흐름의 변경을 마이크로태스크로 모아 onDidLayoutChange 를 한 번 낸다.
  const tick = () => Promise.resolve();

  it("saves within one frame of the first change, without later changes pushing it back", async () => {
    vi.useFakeTimers();
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    const storage = memoryStorage();
    const persisted = persistLayout(api, storage, { frameMs: 16, win: new EventTarget() });
    // dockview 는 grid 그룹의 보임에 onDidLayoutChange 를 내지 않는다.
    collapseDock(api, "rightTop");
    await tick();
    vi.advanceTimersByTime(16);
    expect(JSON.parse(storage.items.get(LAYOUT_STORAGE_KEY)!).layout).toBeDefined();
    dragSash(api, "bottom", { y: -100 }, { before: true });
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(first);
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
    expect(editorArea(second).api.isVisible).toBe(false);
    expectSkeleton(second);
  });

  it("gives tool windows the default tab even when a save names another", () => {
    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(api);
    openEditorTabs(api);
    api.getPanel("editor-1")!.api.close();
    await settle();
    expect(editorArea(api).api.isVisible).toBe(false);
    api.getPanel("editor-2")!.api.close();
    await settle();
    expect(editorArea(api).api.isVisible).toBe(true);
    expect(centreGroups(api)).toEqual([]);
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
    leftBottom: { active: "structure", open: false },
    bottom: { active: "run", open: false },
    rightTop: { active: "notifications", open: false },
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
    buildOpenLayout(api);
    applyPreset(api, "gitReview");
    expect(docks(api)).toEqual(GIT_REVIEW);
    expect(area(api, "bottom").height).toBe(320);
    expect(area(api, "leftTop").width).toBe(260);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("shows the database explorer and folds the rest for the DB preset", () => {
    const api = dockview();
    buildOpenLayout(api);
    applyPreset(api, "db");
    expect(docks(api)).toEqual(DB);
    expect(placement(api)).toEqual(defaultPlacement);
    applyPreset(api, "default");
    expect(docks(api)).toEqual(DEFAULT);
  });

  it("goes back to the default layout", () => {
    const api = dockview();
    buildOpenLayout(api);
    applyPreset(api, "gitReview");
    applyPreset(api, "default");
    expect(docks(api)).toEqual(DEFAULT);
    expandDock(api, "bottom");
    expect(area(api, "bottom").height).toBe(260);
    expect(placement(api)).toEqual(defaultPlacement);
  });

  it("brings back hidden tool windows and those moved to the centre, a floating group or another dock", async () => {
    const api = dockview();
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
    applyPreset(api, "gitReview");
    // 좌우는 너비의 1/4(150), 하단은 높이의 0.45(180)까지.
    expect(area(api, "leftTop").width).toBe(150);
    expect(area(api, "bottom").height).toBe(180);
  });

  it("comes back after a restart", async () => {
    const storage = memoryStorage();
    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(first);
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
    buildOpenLayout(api);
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
    buildOpenLayout(api);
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
    expect(openToolWindows(api)).toEqual(["project"]);
    expect(seen.at(-1)).toEqual(["project"]);
  });

  it("follow a restored save with hidden tool windows and a folded dock", async () => {
    const first = dockview();
    buildOpenLayout(first);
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
    buildOpenLayout(api);
    let calls = 0;
    watchToolWindows(api, () => calls++).dispose();
    api.getPanel("commit")!.api.setActive();
    collapseDock(api, "bottom");
    expect(calls).toBe(0);
  });
});
