// @vitest-environment happy-dom
import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { giveBox, pressTab, tabElement } from "../test-support/dock-drag";
import { DOCK_DRAG, onDragOutside, stripScrollStep, trackDockDrag } from "./dock-drag";

// 탭 셋(a · b · c)이 든 그룹 하나. 내용은 400 × 300 이고 탭 줄 아래에 있다.
let api: DockviewApi;
let root: HTMLElement;
let tracked: { dispose(): void };

function mount({ mac = false }: { mac?: boolean } = {}) {
  root = document.createElement("div");
  document.body.append(root);
  api = createDockview(root, {
    ...DOCK_DRAG,
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    createTabComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  api.layout(400, 330);
  for (const id of ["a", "b", "c"]) api.addPanel({ id, component: "x" });
  for (const [i, id] of ["a", "b", "c"].entries())
    giveBox(tabElement(id), { left: i * 60, top: 0, width: 60, height: 28 });
  giveBox(content(), { left: 0, top: 30, width: 400, height: 300 });
  tracked = trackDockDrag(api, root, { mac });
}

const content = () => root.querySelector<HTMLElement>(".dv-content-container")!;
const order = () => api.groups.map((g) => g.panels.map((p) => p.id));
const overlay = () => root.querySelector(".dv-drop-target-dropzone") !== null;
const ghost = () => document.querySelector(".dv-tab-ghost-drag") !== null;
const escape = () =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

beforeEach(() => mount());
afterEach(async () => {
  // 놓은 뒤의 click 을 삼키는 일은 다음 차례에 풀린다.
  await new Promise((resolve) => setTimeout(resolve, 0));
  tracked.dispose();
  api.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("dragging a tab", () => {
  it("moves it along its strip", () => {
    const press = pressTab(tabElement("a"));
    press.move(20, 10);
    press.move(170, 10, tabElement("c"));
    expect([overlay(), ghost()]).toEqual([true, true]);
    press.up(170, 10);
    expect(order()).toEqual([["b", "c", "a"]]);
    expect([overlay(), ghost()]).toEqual([false, false]);
  });

  it.each([
    ["left", 5, 180, [["a"], ["b", "c"]]],
    ["right", 395, 180, [["b", "c"], ["a"]]],
    ["top", 200, 35, [["a"], ["b", "c"]]],
    ["bottom", 200, 325, [["b", "c"], ["a"]]],
  ])("splits its group to the %s", (_side, x, y, wanted) => {
    const press = pressTab(tabElement("a"));
    press.move(20, 10);
    press.move(x, y, content());
    expect(overlay()).toBe(true);
    press.up(x, y);
    expect(order().sort()).toEqual([...wanted].sort());
  });

  it("does nothing after a press that barely moves, and lets its click through", () => {
    const clicked = vi.fn();
    tabElement("a").addEventListener("click", clicked);
    const press = pressTab(tabElement("a"));
    press.move(12, 11);
    expect(ghost()).toBe(false);
    press.up(12, 11);
    expect(clicked).toHaveBeenCalledOnce();
    expect(order()).toEqual([["a", "b", "c"]]);
  });

  it("swallows the click that follows a drop, and no later one", async () => {
    const clicked = vi.fn();
    tabElement("a").addEventListener("click", clicked);
    const press = pressTab(tabElement("a"));
    press.move(40, 10);
    press.up(40, 10);
    expect(clicked).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    tabElement("a").click();
    expect(clicked).toHaveBeenCalledOnce();
  });
});

describe("giving up a drag", () => {
  const cases: [string, () => void][] = [
    ["Escape", escape],
    ["the window losing focus", () => window.dispatchEvent(new Event("blur"))],
  ];
  it.each(cases)("moves nothing after %s", (_name, giveUp) => {
    const clicked = vi.fn();
    tabElement("a").addEventListener("click", clicked);
    const press = pressTab(tabElement("a"));
    press.move(20, 10);
    press.move(395, 180, content());
    giveUp();
    expect([overlay(), ghost()]).toEqual([false, false]);
    press.move(390, 180, content());
    expect(overlay()).toBe(false);
    press.up(390, 180);
    expect(order()).toEqual([["a", "b", "c"]]);
    expect(clicked).not.toHaveBeenCalled();
  });

  it("moves nothing when the button goes up outside the window", () => {
    const press = pressTab(tabElement("a"));
    press.move(20, 10);
    press.move(395, 180, content());
    // 마지막 움직임은 창 안이었다.
    press.up(window.innerWidth + 40, 180);
    expect(order()).toEqual([["a", "b", "c"]]);
    expect(overlay()).toBe(false);
  });

  it("tells who opens windows where the tab went, but not about a slip", () => {
    const heard: string[] = [];
    onDragOutside(api, {
      over: (panel, at) => void heard.push(`over ${panel.id} ${at?.x ?? "-"}`),
      drop: (panel, at) => void heard.push(`drop ${panel.id} ${at.x},${at.y}`),
    });
    const release = (beyond: number) => {
      const press = pressTab(tabElement("a"));
      press.move(20, 10);
      press.move(395, 180, content());
      press.move(window.innerWidth + beyond, 180);
      press.up(window.innerWidth + beyond, 180);
    };
    release(10);
    expect(heard).toEqual([]);
    // happy-dom 의 화면 좌표는 준 것뿐이라 0 이다. 창의 상자도 화면의 0,0 에 있어 제목 줄 위로 보인다 — 옆으로 치운다.
    vi.spyOn(window, "screenX", "get").mockReturnValue(5000);
    release(100);
    expect(heard).toEqual(["over a 0", "over a -", "drop a 0,0"]);
    expect(order()).toEqual([["a", "b", "c"]]);
  });

  it("leaves Escape alone when nothing is dragged", () => {
    const seen = vi.fn();
    document.body.addEventListener("keydown", seen, { once: true });
    escape();
    expect(seen).toHaveBeenCalledOnce();
  });

  it("drags again after one that was given up", () => {
    const first = pressTab(tabElement("a"));
    first.move(20, 10);
    escape();
    first.up(20, 10);
    const second = pressTab(tabElement("a"));
    second.move(20, 10);
    second.move(170, 10, tabElement("c"));
    second.up(170, 10);
    expect(order()).toEqual([["b", "c", "a"]]);
  });
});

describe("presses that are not drags", () => {
  it.each([1, 2])("ignores button %d", (button) => {
    const press = pressTab(tabElement("a"), { button });
    press.move(40, 10);
    press.move(395, 180, content());
    expect([overlay(), ghost()]).toEqual([false, false]);
    press.up(395, 180);
    expect(order()).toEqual([["a", "b", "c"]]);
  });

  it("ignores Control-click on macOS only", () => {
    const drag = () => {
      const press = pressTab(tabElement("a"), { ctrlKey: true });
      press.move(40, 10);
      const dragged = ghost();
      press.up(40, 10);
      return dragged;
    };
    expect(drag()).toBe(true);
    tracked.dispose();
    tracked = trackDockDrag(api, root, { mac: true });
    expect(drag()).toBe(false);
  });
});

describe("an overflowing strip", () => {
  const strip = { left: 100, right: 300, top: 0, bottom: 28 };

  it("scrolls near both ends, faster further out", () => {
    expect(stripScrollStep(strip, { x: 200, y: 10 })).toBe(0);
    expect(stripScrollStep(strip, { x: 295, y: 10 })).toBeGreaterThan(0);
    expect(stripScrollStep(strip, { x: 310, y: 10 })).toBeGreaterThan(
      stripScrollStep(strip, { x: 280, y: 10 }),
    );
    expect(stripScrollStep(strip, { x: 105, y: 10 })).toBeLessThan(0);
    // 줄 아래와, 옆 그룹의 줄.
    expect(stripScrollStep(strip, { x: 295, y: 40 })).toBe(0);
    expect(stripScrollStep(strip, { x: 340, y: 10 })).toBe(0);
  });

  it("keeps scrolling while the pointer rests at the end, and stops with the drag", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const el = root.querySelector<HTMLElement>(".dv-tabs-container")!;
    giveBox(el, { left: 0, top: 0, width: 120, height: 28 });
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 120 });
    Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => 180 });
    const press = pressTab(tabElement("a"));
    press.move(20, 10);
    // 한 그림. dockview 의 스크롤 막대도 그림마다 제가 기억한 자리를 다시 쓴다.
    const frame = () => frames.splice(0).forEach((run) => run(0));
    frame();
    expect(el.scrollLeft).toBe(0);
    press.move(118, 10, tabElement("b"));
    frame();
    const once = el.scrollLeft;
    expect(once).toBeGreaterThan(0);
    frame();
    expect(el.scrollLeft).toBeGreaterThan(once);
    escape();
    const stopped = el.scrollLeft;
    frame();
    expect(el.scrollLeft).toBe(stopped);
    press.up(118, 10);
  });
});
