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
import type {
  Tab,
  TabDragOver,
  TabList,
  TabMarks,
  TabMoveTarget,
  TabCommandFailed,
} from "./contract";
import type { TabsNative } from "./native";
import { TabStrip, TabStripBar } from "./tab-strip";
import { menuClosed } from "../test-support/menu";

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
let dragOver: (over: TabDragOver | null) => void = () => {};
let fail: (failed: TabCommandFailed) => void = () => {};
/** 이 웹뷰가 알린 보임. 사람의 조작(`calls`)과 섞지 않는다. */
let visibility: boolean[] = [];
/** 그렸다고 알릴 때마다 그때 화면에 있던 탭의 수. */
let rendered: number[] = [];
let targets: TabMoveTarget[] = [];
let reorderResult: Promise<void> = Promise.resolve();
let dropResult: Promise<boolean> = Promise.resolve(true);
/** 이 자리에 다른 창의 탭 줄이 보이는가. */
let stripAt: (y: number) => boolean = () => false;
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
  overview: async () => {},
  onOverview: () => () => {},
  newWindow: call("newWindow"),
  openHere: call("openHere"),
  move: call("move"),
  moveTargets: async () => targets,
  dragMove: async (tab, name, at) => {
    calls.push(["dragMove", tab, name, at]);
    return !at.near || stripAt(at.y);
  },
  dragEnd: () => void calls.push(["dragEnd"]),
  drop: async (tab, at) => {
    calls.push(["drop", tab, at]);
    return (await dropResult) && (!at.near || stripAt(at.y));
  },
  onDragOver(listener) {
    dragOver = listener;
    return () => {
      dragOver = () => {};
    };
  },
  dragSlots: call("dragSlots"),
  guardClose: () => () => {},
  setTitle: call("setTitle"),
  setMarks: call("setMarks"),
  rendered: async () => void rendered.push(document.querySelectorAll("[role=tab]").length),
  setVisible: async (visible) => void visibility.push(visible),
  onFailure(listener) {
    fail = listener;
    return () => {
      fail = () => {};
    };
  },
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
  visibility = [];
  rendered = [];
  targets = [];
  reorderResult = Promise.resolve();
  dropResult = Promise.resolve(true);
  stripAt = () => false;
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
  await act(async () =>
    emit({ revision: ++revision, window: "main-1", active, front: true, tabs }),
  );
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
  // 폴더 이름과 다른 이름은 잘려도 툴팁에서 다 읽힌다.
  await send([project("a", { title: "Billing", root: "/work/api" })]);
  expect(tab("a").dataset.tooltip).toBe("Billing\n/work/api");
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

/** 줄을 구르지 않게 한다 — happy-dom 은 줄의 폭을 0 으로 보고 끝없이 구른다. */
const stayPut = () =>
  Object.defineProperty(document.querySelector("[role=tablist]")!, "scrollLeft", {
    get: () => 0,
    set: () => {},
  });

/** a 를 잡아 (x, y) 로 끌고, `before` 를 한 뒤 거기 놓는다. */
const dragA = async (x: number, y: number, before?: () => Promise<void>) => {
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", x, y);
  await before?.();
  await pointer(document, "pointerup", x, y);
};

it("changes nothing when the drag is given up inside the strip", async () => {
  await show([project("a"), project("b"), project("c")]);
  await dragA(220, 10, () => key(document.body, { key: "Escape" }));
  await dragA(220, 10, () => act(async () => void window.dispatchEvent(new Event("blur"))));
  await dragA(220, 10, () => send([project("a"), project("b", { dead: true }), project("c")]));
  await dragA(220, 10, () => send([project("a"), project("b")]));
  expect(calls).toEqual([]);
  expect(items().every((el) => el.style.transform === "")).toBe(true);
});

it("tears a tab off only beyond the slack around the strip, on every side", async () => {
  await show([project("a"), project("b"), project("c")]);
  stayPut();
  const right = window.innerWidth;
  // 줄은 0 ~ 28px 이고 여유는 28px 이다.
  for (const [x, y] of [
    [60, 55],
    [60, -28],
    [-28, 10],
    [right + 27, 10],
  ] as const) {
    calls = [];
    await dragA(x, y);
    // 웹뷰 밖이면 묻기는 한다. 거기 다른 창의 탭 줄이 없다.
    const asked = calls.flatMap(([, , ...rest]) => rest).filter((v) => typeof v === "object");
    expect(asked).toEqual(
      y === 55 ? [] : Array(2).fill({ x, y, grabX: 60, grabY: 10, near: true }),
    );
    expect(item("a").className).not.toContain("opacity-50");
  }
  // 오른쪽 여유에 놓은 것만 차례를 바꿨다.
  expect(calls.at(-1)).toEqual(["reorder", "a", 2]);
  // 위에서 바꾼 차례를 버린다.
  await send([project("b"), project("a"), project("c")]);
  await send([project("a"), project("b"), project("c")]);
  calls = [];
  for (const [x, y] of [
    [60, 56],
    [60, -29],
    [-29, 10],
    [right + 28, 10],
  ] as const) {
    await dragA(x, y);
    // 잡은 자리는 새 창의 첫 탭에서 같은 곳이다.
    const at = { x, y, grabX: 60, grabY: 10, near: false };
    expect(calls).toEqual([
      ["dragMove", "a", "a", at],
      ["drop", "a", at],
    ]);
    calls = [];
  }
});

// 앱이 여는 새 창은 28px 비껴 떠서, 옛 창의 탭 줄이 새 창의 y -28 ~ 0 에 보인다.
it("gives the slack above the page to the strip of the window that shows there", async () => {
  await show([project("a"), project("b"), project("c")]);
  stayPut();
  stripAt = (y) => y >= -28 && y < 0;
  for (const y of [-1, -14, -28]) {
    calls = [];
    await dragA(220, y, async () => {
      expect(item("a").className).toContain("opacity-50");
      expect(item("b").style.transform).toBe("translateX(0px)");
    });
    expect(calls.map(([name]) => name)).toEqual(["dragMove", "drop"]);
  }
  // 거기서 제 줄로 돌아오면 다시 차례를 바꾼다.
  calls = [];
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", 220, -14);
  await pointer(document, "pointermove", 220, 10);
  expect(item("a").className).not.toContain("opacity-50");
  await pointer(document, "pointerup", 220, 10);
  expect(calls.map(([name]) => name)).toEqual(["dragMove", "dragEnd", "reorder"]);
});

it("keeps the held spot under the pointer when a full screen window gives up a tab", async () => {
  document.documentElement.dataset.platform = "mac";
  document.documentElement.setAttribute("data-full-screen", "");
  try {
    await show([project("a"), project("b")]);
    stayPut();
    await dragA(60, 300);
    // 새 창의 첫 탭은 신호등 뒤에서 시작한다.
    const at = { x: 60, y: 300, grabX: 60 + 78, grabY: 10, near: false };
    expect(calls.at(-1)).toEqual(["drop", "a", at]);
  } finally {
    document.documentElement.removeAttribute("data-full-screen");
    delete document.documentElement.dataset.platform;
  }
});

it("fades the tab outside the strip and takes it back inside", async () => {
  await show([project("a"), project("b"), project("c")]);
  stayPut();
  await pointer(tab("c"), "pointerdown", 250);
  await pointer(document, "pointermove", 60, 10);
  expect(item("a").style.transform).toBe("translateX(100px)");
  await pointer(document, "pointermove", 60, 300);
  expect(item("c").className).toContain("opacity-50");
  expect(items().map((el) => el.style.transform)).toEqual(Array(3).fill("translateX(0px)"));
  // c 는 왼쪽에서 200px 이다.
  expect(calls).toEqual([
    ["dragMove", "c", "c", { x: 60, y: 300, grabX: 50, grabY: 10, near: false }],
  ]);
  await pointer(document, "pointermove", 60, 10);
  expect(item("c").className).not.toContain("opacity-50");
  await pointer(document, "pointerup", 60, 10);
  expect(calls.slice(1)).toEqual([["dragEnd"], ["reorder", "c", 0]]);
});

it("ends a drag outside when it is given up, and then drops nothing", async () => {
  await show([project("a"), project("b")]);
  for (const giveUp of [
    () => key(document.body, { key: "Escape" }),
    () => act(async () => void window.dispatchEvent(new Event("blur"))),
    () => send([project("a", { dead: true }), project("b")]),
    () => send([project("b"), project("a")]),
  ]) {
    calls = [];
    await dragA(60, 300, giveUp);
    expect(calls.map(([name]) => name)).toEqual(["dragMove", "dragEnd"]);
    expect(item("a").className).not.toContain("opacity-50");
    await send([project("a"), project("b")]);
  }
});

it("tells like a failed move that a dropped tab could not go", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await show([project("a"), project("b")]);
  let refuse: (e: Error) => void = () => {};
  dropResult = new Promise((_, reject) => (refuse = reject));
  await dragA(60, 300);
  await act(async () => refuse(new Error("no window")));
  expect(document.querySelector("[role=alert]")!.textContent).toContain("no window");
  expect(order()).toEqual(["a", "b"]);
});

it("shows where a tab from another window lands, and tells its places again when they change", async () => {
  await show([project("a"), project("b")]);
  const landing = () => document.querySelector<HTMLElement>("[data-tab-landing]")?.style.left;
  const over = (index: number | null) => act(async () => dragOver({ index }));
  await over(null);
  // 가짜 상자는 모두 0 ~ 1000px 이다.
  expect(calls).toEqual([["dragSlots", [500, 500]]]);
  expect(landing()).toBeUndefined();
  await over(1);
  expect(landing()).toBe("100px");
  await over(2);
  expect(landing()).toBe("198px");
  calls = [];
  await send([project("a"), project("b"), project("c")]);
  await act(
    async () => void document.querySelector("[role=tablist]")!.dispatchEvent(new Event("scroll")),
  );
  expect(calls).toEqual([
    ["dragSlots", [500, 500, 500]],
    ["dragSlots", [500, 500, 500]],
  ]);
  await act(async () => dragOver(null));
  expect(landing()).toBeUndefined();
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

it("closes on a middle button that arrives as a click (WebKit before 18.2)", async () => {
  await show([project("a"), project("b")]);
  await mouse(tab("b"), "click", { button: 1 });
  await mouse(button("b 닫기"), "click", { button: 1 });
  await mouse(button("새 탭"), "click", { button: 1 });
  expect(calls).toEqual([
    ["close", ["b"]],
    ["close", ["b"]],
  ]);
});

it("keeps the dropped order while only marks change, during the drag and after it", async () => {
  const marked = { marks: { ...NO_MARKS, unsaved: true } };
  await show([project("a"), project("b"), project("c")]);
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", 220);
  await send([project("a"), project("b", marked), project("c")]);
  expect(item("a").style.transform).toBe("translateX(160px)");
  await pointer(document, "pointerup", 220);
  expect(order()).toEqual(["b", "c", "a"]);
  await send([project("a", marked), project("b", marked), project("c")]);
  expect(order()).toEqual(["b", "c", "a"]);
  expect(tab("a").querySelector("[role=img]")).not.toBeNull();
  // 다른 웹뷰의 탭 줄에서 옛 차례로 되돌려도 버린 차례가 살아나지 않는다.
  await send([project("b"), project("c"), project("a")]);
  await send([project("a"), project("b"), project("c")]);
  expect(order()).toEqual(["a", "b", "c"]);
});

it.each<[string, Tab[], string]>([
  ["a tab closes", [project("a"), project("b")], "b"],
  ["another tab is shown", [project("a"), project("b"), project("c")], "a"],
])("gives the drag up when %s, without taking the drop as a click", async (_, tabs, active) => {
  await show([project("a"), project("b"), project("c")], "b");
  await pointer(tab("a"), "pointerdown", 60);
  await pointer(document, "pointermove", 220);
  await send(tabs, active);
  expect(item("a").style.transform).toBe("");
  await act(async () => {
    document.dispatchEvent(new PointerEvent("pointerup", { clientX: 220, clientY: 10 }));
    tab("a").click();
  });
  expect(calls).toEqual([]);
});

it("tells a move that failed from the menu like one that failed here", async () => {
  await show([project("a"), project("b")]);
  await act(async () => fail({ command: "move", error: "`main-9` is not a tab window" }));
  expect(document.querySelector("[role=alert]")?.textContent).toBe(
    KO_TABS.failed("move", "`main-9` is not a tab window"),
  );
});

it("reports whether the window is on screen from its shown tab, again after it is shown or moved", async () => {
  let state = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => state as DocumentVisibilityState,
  );
  const look = async (now: string) => {
    state = now;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };
  const reports = () => visibility.splice(0);
  // 이 웹뷰는 `a` 다.
  await show([project("a"), project("b")], "b");
  await look("hidden");
  expect(reports()).toEqual([]);
  await send([project("a"), project("b")], "a");
  expect(reports()).toEqual([false]);
  await look("visible");
  expect(reports()).toEqual([true]);
  await act(async () =>
    emit({
      revision: ++revision,
      window: "main-2",
      active: "a",
      front: true,
      tabs: [project("a")],
    }),
  );
  expect(reports()).toEqual([true]);
});

it("tells once that it is drawn, when the tabs are on the page", async () => {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <KeymapProvider native={keymapNative}>
          <TabStrip native={native} reveal={reveal} />
        </KeymapProvider>
      </LocalizationProvider>,
    ),
  );
  expect(rendered).toEqual([]);
  await send([project("a"), project("b")]);
  expect(rendered).toEqual([2]);
  await send([project("a"), project("b"), project("c")]);
  expect(rendered).toEqual([2]);
});

it("tells in the strip what failed until the next command or until dismissed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(native, "close").mockRejectedValue("the window is closed");
  await show([project("a"), project("b")]);
  const alert = () => document.querySelector("[role=alert]")?.textContent;
  expect(alert()).toBeUndefined();
  await mouse(button("b 닫기"), "click");
  expect(alert()).toBe(KO_TABS.failed("close", "the window is closed"));
  await mouse(button(KO_TABS.dismiss), "click");
  expect(alert()).toBeUndefined();
  // 단축키로 부른 명령의 실패도 같은 자리다.
  await key(document.body, { code: "KeyW", key: "w", metaKey: true, shiftKey: true });
  expect(alert()).toBe(KO_TABS.failed("close", "the window is closed"));
  await mouse(tab("b"), "click");
  expect(alert()).toBeUndefined();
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
  await menuClosed();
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
    { window: "main-2", title: "web", tail: "work" },
    { window: "main-3", title: null, tail: null },
  ];
  await show([newTab]);
  await mouse(tab("welcome-1"), "contextmenu");
  expect(menu()).toEqual([
    [M.close, true],
    [M.closeOthers, false],
    [M.moveToNewWindow, false],
    ["webwork", true],
    ["새 탭", true],
  ]);
  // 다른 창은 그 이름의 묶음 안에 있다.
  const group = document.querySelector("[role=menu] [role=group]")!;
  expect(document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent).toBe(
    M.moveToWindow,
  );
  await mouse(group.querySelector("[role=menuitem]")!, "click");
  await menuClosed();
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
  expect(calls).toEqual([["show", "a"], ["show", "b"], ["newTab"], ["close", ["a"]]]);
  await send([project("a")]);
  await press("Backquote");
  expect(calls).toHaveLength(4);
});

// 에디터 탭의 새 창은 이 페이지가 그린다. 본 창에는 다른 프로젝트가 보일 수 있다.
it("acts on its own tab, not on the one the window shows", async () => {
  await show([project("a"), project("b")], "b");
  for (const action of ["tabs.close", "tabs.closeOthers", "tabs.moveToNewWindow", "tabs.reveal"])
    await act(async () => menuAction(action));
  expect(calls).toEqual([
    ["close", ["a"]],
    ["close", ["b"]],
    ["move", "a", null],
    ["reveal", project("a").root],
  ]);
});

it("keeps window shortcuts off while its menu is open", async () => {
  await show([project("a"), project("b")]);
  await mouse(tab("a"), "contextmenu");
  await act(async () => menuAction("tabs.next"));
  expect(calls).toEqual([]);
});

it("closes its menu when the tab it was opened on goes away", async () => {
  await show([project("a"), project("b"), project("c")]);
  await mouse(tab("b"), "contextmenu");
  expect(menu()).not.toEqual([]);
  await send([project("a"), project("c")]);
  await menuClosed();
  // 옮겨 갔던 탭이 돌아와도 메뉴가 저절로 열리지 않는다.
  await send([project("a"), project("b"), project("c")]);
  expect(document.querySelector("[role=menu]")).toBeNull();
  await send([project("a"), project("c")]);
  await act(async () => menuAction("tabs.next"));
  expect(calls).toEqual([["show", "c"]]);
  await mouse(tab("c"), "contextmenu");
  expect(menu()).not.toEqual([]);
});

it("gives the focus back to where it was before a tab is picked with the keyboard", async () => {
  const editor = document.getElementById("editor")!;
  await show([project("a"), project("b")]);
  await act(async () => editor.focus());
  await act(async () => tab("a").focus());
  await key(tab("a"), { key: "ArrowRight" });
  await mouse(tab("b"), "click");
  expect(document.activeElement).toBe(editor);
  // 「+」 를 거쳐 들어와도, 돌아갈 곳이 없어도 줄에 남지 않는다.
  await act(async () => button("새 탭").focus());
  await act(async () => tab("a").focus());
  await mouse(tab("a"), "click");
  expect(document.activeElement).toBe(editor);
  await act(async () => editor.blur());
  await act(async () => button("새 탭").focus());
  await mouse(button("새 탭"), "click");
  expect(document.activeElement).toBe(document.body);
});

it("does not take the focus later for a tab whose close was refused", async () => {
  await show([project("a"), project("b"), project("c")]);
  await act(async () => tab("b").focus());
  await key(tab("b"), { key: "Delete" });
  await act(async () => tab("b").blur());
  await send([project("a"), project("c")]);
  expect(document.activeElement).toBe(document.body);
});

it("draws without a keymap, for the page of a stopped tab", async () => {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <TabStripBar
          native={native}
          list={{
            revision: 1,
            window: "main-1",
            active: "a",
            front: true,
            tabs: [project("a"), project("b")],
          }}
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
