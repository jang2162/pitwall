// @vitest-environment happy-dom
// 탭 줄(tab-strip.tsx)을 가짜 `TabsNative` 로 본다: 목록대로 그리기, 누르기 · 닫기 · 끌기 · 우클릭 메뉴가 부르는 명령, 키보드. 줄어들고
// 구르는 것은 배치가 있는 헤드리스 WebKit 에서 본다(perf/tab-strip-check).

import { LocalizationProvider } from "@fluent/react";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

vi.mock("../rpc/host", async (original) => ({
  ...(await original<typeof import("../rpc/host")>()),
  // 기본 키맵은 번들 것을 쓴다. 사용자 키맵은 없다.
  useRpcQuery: () => ({ data: undefined, error: null }),
}));

import { bundledLocalization, KO_TABS } from "../i18n/testing";
import { KeymapProvider } from "../keymap/keymap-provider";
import type { KeymapNative } from "../keymap/native";
import { act, endTest, it } from "../test-support/ended-test";
import projectTab from "../../src-tauri/capabilities/project-tab.json";
import type { Tab, TabList, TabMarks, TabMoveTarget } from "./contract";
import type { TabsNative } from "./native";
import { TabStrip, TabStripBar } from "./tab-strip";

const NO_MARKS: TabMarks = { unsaved: false, approvals: 0, machine: null };

function project(id: string, over: Partial<Tab> = {}): Tab {
  return {
    id,
    kind: "project",
    title: id,
    root: `/work/${id}`,
    loaded: true,
    dead: false,
    marks: NO_MARKS,
    ...over,
  };
}
const newTab: Tab = { ...project("welcome-1"), kind: "newTab", title: null, root: null };

let calls: unknown[][] = [];
let emit: (list: TabList) => void = () => {};
let targets: TabMoveTarget[] = [];
let reorderResult: Promise<void> = Promise.resolve();
let revision = 0;
let menuAction: (action: string) => void = () => {};

const call =
  (name: string) =>
  async (...args: unknown[]) =>
    void calls.push([name, ...args]);
const native: TabsNative = {
  self: () => "a",
  watch(listener) {
    emit = listener;
    return () => {
      emit = () => {};
    };
  },
  show: call("show"),
  close: call("close"),
  reorder: (tab, index) => {
    calls.push(["reorder", tab, index]);
    return reorderResult;
  },
  newTab: call("newTab"),
  newWindow: call("newWindow"),
  openHere: call("openHere"),
  move: call("move"),
  moveTargets: async () => targets,
  guardClose: () => () => {},
  setTitle: call("setTitle"),
  setMarks: call("setMarks"),
  reload: call("reload"),
};
const reveal = call("reveal") as (path: string) => Promise<void>;
const keymapNative: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: (listener) => {
    menuAction = listener;
    return () => {};
  },
  openSettings: async () => {},
  closeWindow: async () => {},
};

let root: Root;
const TAB_WIDTH = 100;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "userAgent", { value: "Mac", configurable: true });
  calls = [];
  targets = [];
  reorderResult = Promise.resolve();
  const at = (el: HTMLElement) => [...document.querySelectorAll("[data-tab-id]")].indexOf(el);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return Math.max(0, at(this)) * TAB_WIDTH;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(TAB_WIDTH);
  // 줄의 상자. 끄는 자리가 양 끝에 닿지 않게 넓다 — 끝에 대면 줄이 굴러간다.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 28),
  );
  document.body.innerHTML = '<input id="editor"><div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await endTest();
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

async function send(tabs: Tab[], active = tabs[0]!.id) {
  await act(async () => emit({ revision: ++revision, window: "main-1", active, tabs }));
}
async function show(tabs: Tab[], active?: string) {
  await act(async () =>
    root.render(
      <StrictMode>
        <LocalizationProvider l10n={bundledLocalization("ko")}>
          <KeymapProvider native={keymapNative}>
            <TabStrip native={native} reveal={reveal} />
          </KeymapProvider>
        </LocalizationProvider>
      </StrictMode>,
    ),
  );
  await send(tabs, active);
}

const items = () => [...document.querySelectorAll<HTMLElement>("[data-tab-id]")];
const order = () => items().map((el) => el.dataset.tabId);
const item = (id: string) => items().find((el) => el.dataset.tabId === id)!;
const tab = (id: string) => item(id).querySelector<HTMLElement>("[role=tab]")!;
const text = (id: string) => tab(id).textContent;
const button = (label: string) =>
  document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;

const mouse = (el: Element, type: string, init: MouseEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
const pointer = (el: Element | Document, type: string, clientX: number, clientY = 10) =>
  act(async () => {
    el.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }),
    );
  });
const key = (el: Element, init: KeyboardEventInit) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });

it("draws the list it is sent and marks the shown tab", async () => {
  await show([project("a"), project("b"), newTab], "b");
  expect(order()).toEqual(["a", "b", "welcome-1"]);
  expect(text("welcome-1")).toBe("새 탭");
  expect(items().map((el) => tab(el.dataset.tabId!).getAttribute("aria-selected"))).toEqual([
    "false",
    "true",
    "false",
  ]);
  await send([project("b")]);
  expect(order()).toEqual(["b"]);
});

it("adds the parent folder only to tabs that share a name", async () => {
  await show([
    project("a", { title: "api", root: "/work/api" }),
    project("b", { title: "api", root: "C:\\side\\api" }),
    project("c", { title: "api", root: null }),
    project("d"),
  ]);
  const tail = (id: string) => tab(id).querySelector("[data-tab-tail]")?.textContent;
  expect(["a", "b", "c", "d"].map(tail)).toEqual(["work", "side", undefined, undefined]);
});

it("marks unsaved edits, waiting approvals, the other machine and a stopped tab in words", async () => {
  await show([
    project("a", { marks: { unsaved: true, approvals: 2, machine: "mini" } }),
    project("b", { dead: true }),
    project("c", { marks: { ...NO_MARKS, approvals: 120 } }),
    project("d"),
  ]);
  const names = (id: string) =>
    [...tab(id).querySelectorAll("[role=img]")].map((el) => el.getAttribute("aria-label"));
  expect(names("a")).toEqual([KO_TABS.unsaved, KO_TABS.approvals(2)]);
  expect(tab("a").querySelector("[data-machine]")!.textContent).toBe("mini");
  expect(names("b")).toEqual([KO_TABS.dead]);
  expect(tab("c").querySelector("[data-badge]")!.textContent).toBe("99+");
  expect(names("d")).toEqual([]);
});

it("tells the root and the machine in the shared tooltip, never in a native title", async () => {
  await show([project("a", { marks: { ...NO_MARKS, machine: "mini" } }), newTab]);
  expect(tab("a").dataset.tooltip).toBe(`/work/a\n${KO_TABS.machine("mini")}`);
  expect(tab("welcome-1").dataset.tooltip).toBe("새 탭");
  expect(document.querySelector("[data-tab-strip] [title]")).toBeNull();
});

it("shows a tab on click, closes it on middle click and ✕, and opens a new tab", async () => {
  await show([project("a"), project("b")]);
  await mouse(tab("b"), "click");
  await mouse(tab("b"), "auxclick", { button: 1 });
  await mouse(tab("b"), "auxclick", { button: 2 });
  await mouse(button("b 닫기"), "click");
  await mouse(button("새 탭"), "click");
  expect(calls).toEqual([["show", "b"], ["close", ["b"]], ["close", ["b"]], ["newTab"]]);
});

it("leaves the focus where it was when a tab is pressed with the mouse", async () => {
  await show([project("a"), project("b")]);
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  tab("b").dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
});

it("moves the window only from the empty part", async () => {
  await show([project("a")]);
  const strip = document.querySelector("[data-tab-strip]")!;
  expect(strip.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(strip.lastElementChild!.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(strip.querySelector("[role=tablist] [data-tauri-drag-region]")).toBeNull();
  expect(strip.querySelector("button[data-tauri-drag-region]")).toBeNull();
});

it("reorders by dragging, shows the new order at once, and does not take the drop as a click", async () => {
  await show([project("a"), project("b"), project("c")]);
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", 220);
  expect(item("a").style.transform).toBe("translateX(160px)");
  expect(item("b").style.transform).toBe("translateX(-100px)");
  expect(calls).toEqual([]);
  await act(async () => {
    document.dispatchEvent(new PointerEvent("pointerup", { clientX: 220, clientY: 10 }));
    tab("a").click();
  });
  expect(calls).toEqual([["reorder", "a", 2]]);
  expect(order()).toEqual(["b", "c", "a"]);
  expect(item("a").style.transform).toBe("");
  // Rust 의 목록이 이긴다.
  await send([project("b"), project("a"), project("c")]);
  expect(order()).toEqual(["b", "a", "c"]);
});

it("puts the tabs back when the reorder is refused", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let refuse: (e: Error) => void = () => {};
  reorderResult = new Promise((_, reject) => (refuse = reject));
  await show([project("a"), project("b")]);
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", 160);
  await pointer(document, "pointerup", 160);
  expect(order()).toEqual(["b", "a"]);
  await act(async () => refuse(new Error("no")));
  expect(order()).toEqual(["a", "b"]);
});

it("changes nothing when the tab is dropped outside, or given up", async () => {
  await show([project("a"), project("b"), project("c")]);
  const drag = async (x: number, y: number, before?: () => Promise<void>) => {
    await pointer(tab("a"), "pointerdown", 60);
    await pointer(document, "pointermove", x, y);
    await before?.();
    await pointer(document, "pointerup", x, y);
  };
  await drag(220, -5);
  await drag(220, 400);
  await drag(window.innerWidth + 10, 10);
  await drag(220, 10, () => key(document.body, { key: "Escape" }));
  await drag(220, 10, () => act(async () => void window.dispatchEvent(new Event("blur"))));
  await drag(220, 10, () => send([project("a"), project("b")]));
  expect(calls).toEqual([]);
  expect(items().every((el) => el.style.transform === "")).toBe(true);
});

it("takes a press that barely moved as a click", async () => {
  await show([project("a"), project("b")]);
  await pointer(tab("b"), "pointerdown", 160);
  await pointer(document, "pointermove", 162);
  await act(async () => {
    document.dispatchEvent(new PointerEvent("pointerup", { clientX: 162, clientY: 10 }));
    tab("b").click();
  });
  expect(calls).toEqual([["show", "b"]]);
});

const menu = () =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((el) => [
    el.textContent,
    !el.hasAttribute("data-disabled"),
  ]);
async function choose(id: string, label: string) {
  await mouse(tab(id), "contextmenu");
  const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (el) => el.textContent === label,
  )!;
  await mouse(found, "click");
}

it("runs every context menu item on the tab it was opened on", async () => {
  const M = KO_TABS.menu;
  await show([project("a"), project("b"), newTab]);
  await choose("b", M.close);
  await choose("b", M.closeOthers);
  await choose("b", M.moveToNewWindow);
  await choose("b", M.reveal("mac"));
  expect(calls).toEqual([
    ["close", ["b"]],
    ["close", ["a", "welcome-1"]],
    ["move", "b", null],
    ["reveal", "/work/b"],
  ]);
});

it("offers other windows, and drops what the tab or window cannot do", async () => {
  const M = KO_TABS.menu;
  targets = [
    { window: "main-2", title: "web" },
    { window: "main-3", title: null },
  ];
  await show([newTab]);
  await mouse(tab("welcome-1"), "contextmenu");
  expect(menu()).toEqual([
    [M.close, true],
    [M.closeOthers, false],
    [M.moveToNewWindow, false],
    [M.moveToWindow, true],
  ]);
  const sub = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].at(-1)!;
  await mouse(sub, "click");
  const web = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].slice(-2);
  expect(web.map((el) => el.textContent)).toEqual(["web", "새 탭"]);
  await mouse(web[0]!, "click");
  expect(calls).toEqual([["move", "welcome-1", "main-2"]]);
});

it("is one Tab stop; arrows move, and only Enter or a click shows a tab", async () => {
  await show([project("a"), project("b"), project("c")], "b");
  const stops = () => items().map((el) => tab(el.dataset.tabId!).tabIndex);
  expect(stops()).toEqual([-1, 0, -1]);
  await act(async () => tab("b").focus());
  await key(tab("b"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("c"));
  expect(stops()).toEqual([-1, -1, 0]);
  await key(tab("c"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("a"));
  await key(tab("a"), { key: "End" });
  expect(document.activeElement).toBe(tab("c"));
  await key(tab("c"), { key: "ArrowLeft", metaKey: true });
  expect(document.activeElement).toBe(tab("c"));
  expect(calls).toEqual([]);
  await key(tab("c"), { key: "Delete" });
  expect(calls).toEqual([["close", ["c"]]]);
  await send([project("a"), project("b")], "b");
  expect(document.activeElement).toBe(tab("b"));
  await key(tab("b"), { key: "ArrowLeft" });
  expect(stops()).toEqual([0, -1]);
  await act(async () => document.getElementById("editor")!.focus());
  expect(stops()).toEqual([-1, 0]);
});

it("steps, opens and closes tabs with the default keys", async () => {
  await show([project("a"), project("b"), project("c")], "c");
  const press = (code: string, shiftKey = false) =>
    key(document.body, { code, key: code, metaKey: true, shiftKey });
  await press("Backquote");
  await press("Backquote", true);
  await press("KeyT", true);
  await press("KeyW", true);
  expect(calls).toEqual([["show", "a"], ["show", "b"], ["newTab"], ["close", ["c"]]]);
  await send([project("a")]);
  await press("Backquote");
  expect(calls).toHaveLength(4);
});

it("keeps window shortcuts off while its menu is open", async () => {
  await show([project("a"), project("b")]);
  await mouse(tab("a"), "contextmenu");
  await act(async () => menuAction("tabs.next"));
  expect(calls).toEqual([]);
});

it("draws without a keymap, for the page of a stopped tab", async () => {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <TabStripBar
          native={native}
          list={{ revision: 1, window: "main-1", active: "a", tabs: [project("a"), project("b")] }}
        />
      </LocalizationProvider>,
    ),
  );
  await mouse(tab("b"), "click");
  expect(calls).toEqual([["show", "b"]]);
});

it("may reveal a folder from a project tab, but not from a file window", async () => {
  expect(projectTab.permissions).toContain("opener:allow-reveal-item-in-dir");
  expect(projectTab.webviews).toEqual(["project-*"]);
});
