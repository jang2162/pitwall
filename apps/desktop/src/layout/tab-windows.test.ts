// @vitest-environment happy-dom
// 에디터 탭의 새 창(tab-windows.ts). happy-dom 의 `window.open` 은 제 문서 · 제 클래스를 가진 다른 창을 준다 — 앱의 새 창과 같은 꼴이다(test-support/tab-window.ts).
import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDITOR_PANEL, editorPanels, openTab } from "../editor/editor-tabs";
import { fakeTabWindows } from "../test-support/tab-window";
import { EDITOR_AREA_GROUP, isEditorGroup, isTabWindowGroup } from "./dock-groups";
import { DOCKS, dockGroupId, restoreLayout, saveLayout, trackDockLayout } from "./project-layout";
import { forgetRevived, revived } from "./revive";
import { createTabWindows, type TabWindows } from "./tab-windows";

const BOX = { left: 10, top: 20, width: 700, height: 420 };

let root: HTMLElement;
let api: DockviewApi;
let tabWindows: TabWindows;
let docks: { dispose(): void };
let opened: ReturnType<typeof fakeTabWindows>;

const storage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
};

function dock(): DockviewApi {
  root = document.createElement("div");
  document.body.append(root);
  const made = createDockview(root, {
    dndStrategy: "pointer",
    createComponent: () => ({ element: document.createElement("div"), init() {} }),
  });
  made.layout(1280, 800);
  return made;
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  opened = fakeTabWindows();
  api = dock();
  restoreLayout(api, storage());
  docks = trackDockLayout(api, root);
  tabWindows = createTabWindows(api, { native: opened.native, limitMs: 50, askMs: 20 });
});
afterEach(() => {
  forgetRevived();
  tabWindows.dispose();
  docks.dispose();
  api.dispose();
  root.remove();
  vi.restoreAllMocks();
});

const file = (name: string) => openTab(api, { path: `/${name}` }).panel;
/** 가운데 그룹마다의 탭. */
const centre = () => api.groups.filter(isEditorGroup).map((g) => g.panels.map((p) => p.title));
const inWindows = () =>
  api.groups.filter(isTabWindowGroup).map((g) => g.panels.map((p) => p.title));
const skeleton = () =>
  [EDITOR_AREA_GROUP, ...DOCKS.map(dockGroupId)].every((id) =>
    api.groups.some((g) => g.id === id && g.api.location.type === "grid"),
  );

describe("where it opens", () => {
  const places = () =>
    opened.features.map((f) =>
      ["left", "top"].map((k) => Number(new RegExp(`${k}=(-?\\d+)`).exec(f)?.[1])),
    );

  // macOS 의 웹뷰는 제 창이 어디 있든 0 과 화면의 높이를 준다.
  it("asks the app instead of trusting the page", async () => {
    vi.spyOn(window, "screenX", "get").mockReturnValue(0);
    vi.spyOn(window, "screenY", "get").mockReturnValue(1080);
    expect(await tabWindows.open(file("a"))).toBe(true);
    expect([places(), opened.besides]).toEqual([[[88, 138]], [null]]);
  });

  it("opens beside the window the tab is in", async () => {
    await tabWindows.open(file("a"));
    const b = file("b");
    b.api.moveTo({ group: api.groups.find(isTabWindowGroup)! });
    await tabWindows.open(b);
    expect(opened.besides).toEqual([null, "popout-1"]);
  });

  it("does not ask when the tab is dropped somewhere", async () => {
    await tabWindows.open(file("a"), BOX);
    expect([places(), opened.besides]).toEqual([[[BOX.left, BOX.top]], []]);
  });

  it("still opens when the app cannot answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    opened.answersBeside(() => Promise.reject(new Error("no")));
    expect(await tabWindows.open(file("a"))).toBe(true);
    expect(places()).toEqual([[48, 48]]);
  });

  it("does not wait for an app that never answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    opened.answersBeside(() => new Promise(() => {}));
    expect(await tabWindows.open(file("a"))).toBe(true);
    // 다음 창도 열린다.
    expect(await tabWindows.open(file("b"))).toBe(true);
    expect(places()).toEqual([
      [48, 48],
      [48, 48],
    ]);
  });

  it("does not move a window for an answer that came too late", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let answer: () => void = () => {};
    opened.answersBeside(
      (_from, size) =>
        new Promise((done) => (answer = () => done({ left: 500, top: 500, ...size }))),
    );
    expect(await tabWindows.open(file("a"))).toBe(true);
    answer();
    await Promise.resolve();
    expect([places(), inWindows()]).toEqual([[[48, 48]], [["a"]]]);
  });

  it("opens nothing when the tab closed while asking", async () => {
    const a = file("a");
    opened.answersBeside(async (_from, size) => {
      a.api.close();
      return { left: 0, top: 0, ...size };
    });
    expect(await tabWindows.open(a)).toBe(false);
    expect(opened.windows).toEqual([]);
    expect(await tabWindows.open(file("b"), BOX)).toBe(true);
  });
});

describe("opening", () => {
  it("moves the tab with its content and learns the label of the window", async () => {
    file("a");
    const b = file("b");
    const content = b.view.content.element;
    expect(await tabWindows.open(b, BOX)).toBe(true);
    expect([centre(), inWindows()]).toEqual([[["a"]], [["b"]]]);
    expect(b.view.content.element).toBe(content);
    expect(content.ownerDocument).toBe(opened.windows[0]!.document);
    expect(opened.asked).toEqual(["/tab-window.html"]);
    expect(opened.claimed).toEqual(["popout-1"]);
  });

  it("shows the empty area when the only tab leaves", async () => {
    await tabWindows.open(file("a"), BOX);
    expect(centre()).toEqual([]);
    expect(api.getGroup(EDITOR_AREA_GROUP)!.api.isVisible).toBe(true);
    expect(skeleton()).toBe(true);
  });

  it("leaves no empty group when the only file is opened again from the project window", async () => {
    const a = file("a");
    await tabWindows.open(a, BOX);
    window.dispatchEvent(new Event("focus"));
    expect(file("a")).toBe(a);
    expect([centre(), inWindows()]).toEqual([[], [["a"]]]);
    expect(api.getGroup(EDITOR_AREA_GROUP)!.api.isVisible).toBe(true);
  });

  it("leaves the tab where it was when the app refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    opened.refuse();
    const a = file("a");
    expect(await tabWindows.open(a, BOX)).toBe(false);
    expect([centre(), inWindows()]).toEqual([[["a"]], []]);
    expect(a.group.api.isVisible).toBe(true);
    expect(skeleton()).toBe(true);
  });

  it("brings the tab back and closes the window when its page never comes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    opened.neverLoad();
    file("a");
    expect(await tabWindows.open(file("b"), BOX)).toBe(false);
    expect([centre().flat().sort(), inWindows()]).toEqual([["a", "b"], []]);
    expect(opened.closed).toEqual(["popout-1"]);
    expect(skeleton()).toBe(true);
  });

  it("opens one at a time, and only editor tabs", async () => {
    const [a, b] = [file("a"), file("b")];
    const first = tabWindows.open(a, BOX);
    expect(await tabWindows.open(b, BOX)).toBe(false);
    expect(await first).toBe(true);
    expect(await tabWindows.open(api.getPanel("project")!, BOX)).toBe(false);
    expect(await tabWindows.open(b, BOX)).toBe(true);
    expect(inWindows()).toEqual([["a"], ["b"]]);
  });
});

describe("coming back", () => {
  it("returns every tab when the person closes the window", async () => {
    file("a");
    const b = file("b");
    const content = b.view.content.element;
    await tabWindows.open(b, BOX);
    opened.closeByPerson(0);
    await vi.waitFor(() => expect(inWindows()).toEqual([]));
    expect(centre()).toEqual([["a", "b"]]);
    expect(b.view.content.element).toBe(content);
    expect(content.ownerDocument).toBe(document);
    expect(api.activePanel).toBe(b);
    expect(opened.closed).toEqual(["popout-1"]);
    expect(skeleton()).toBe(true);
  });

  // 창이 사라지면 브라우저가 그 문서에 든 요소의 사건 듣기를 모두 뗀다. 그 뒤에 옮긴 탭은 눌러도 듣지 않는다.
  it("moves the tabs while the window is still there", async () => {
    file("a");
    const b = file("b");
    const content = b.view.content.element;
    await tabWindows.open(b, BOX);
    const seen: boolean[] = [];
    const { close } = opened.native;
    opened.native.close = (label) => {
      seen.push(content.ownerDocument === document);
      return close(label);
    };
    opened.closeByPerson(0);
    await vi.waitFor(() => expect(seen).toEqual([true]));
    expect(revived()).toEqual({});
  });

  it("moves them when the window leaves without the app telling", async () => {
    const b = file("b");
    const content = b.view.content.element;
    await tabWindows.open(b, BOX);
    opened.leaves(0, () => expect(content.ownerDocument).toBe(document));
    expect(centre()).toEqual([["b"]]);
    await vi.waitFor(() => expect(opened.closed).toEqual(["popout-1"]));
    expect(revived()).toEqual({});
  });

  it("draws them again when the window was gone before they moved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    file("a");
    const b = file("b");
    await tabWindows.open(b, BOX);
    opened.vanishes(0);
    await vi.waitFor(() => expect(centre()).toEqual([["a", "b"]]), 5000);
    expect(revived()).toEqual({ [b.id]: 1 });
  });

  it("makes a place in the centre when the group it left is gone", async () => {
    const a = file("a");
    await tabWindows.open(a, BOX);
    opened.closeByPerson(0);
    await vi.waitFor(() => expect(inWindows()).toEqual([]));
    expect(centre()).toEqual([["a"]]);
    expect(api.getGroup(EDITOR_AREA_GROUP)!.api.isVisible).toBe(false);
    expect(skeleton()).toBe(true);
  });

  it("goes back alone, and the window closes with its last tab", async () => {
    const [a, b] = [file("a"), file("b")];
    file("c");
    await tabWindows.open(a, BOX);
    b.api.moveTo({ group: a.group });
    expect(inWindows()).toEqual([["a", "b"]]);
    tabWindows.bringBack(b);
    expect([centre(), inWindows()]).toEqual([[["c", "b"]], [["a"]]]);
    expect(opened.closed).toEqual([]);
    tabWindows.bringBack(a);
    await vi.waitFor(() => expect(opened.closed).toEqual(["popout-1"]));
    expect([centre(), inWindows()]).toEqual([[["c", "b", "a"]], []]);
  });

  it("closes the window with its last tab", async () => {
    file("a");
    const b = file("b");
    await tabWindows.open(b, BOX);
    b.api.close();
    await vi.waitFor(() => expect(opened.closed).toEqual(["popout-1"]));
    expect(editorPanels(api).map((p) => p.title)).toEqual(["a"]);
    expect(skeleton()).toBe(true);
  });

  it("returns the tabs of a split window in one group", async () => {
    file("keep");
    const [a, b] = [file("a"), file("b")];
    await tabWindows.open(a, BOX);
    b.api.moveTo({ group: a.group, position: "right" });
    expect(inWindows()).toEqual([["a"], ["b"]]);
    opened.closeByPerson(0);
    await vi.waitFor(() => expect(inWindows()).toEqual([]));
    expect(centre()).toEqual([["keep", "a", "b"]]);
    expect(skeleton()).toBe(true);
  });
});

it("is not in the saved layout", async () => {
  const saved = storage();
  file("a");
  await tabWindows.open(file("b"), BOX);
  saveLayout(api, saved);
  const again = dock();
  expect(restoreLayout(again, saved)).toBe("restored");
  expect(opened.asked).toHaveLength(1);
  expect(again.groups.filter(isTabWindowGroup)).toEqual([]);
  expect(again.panels.some((p) => p.api.component === EDITOR_PANEL)).toBe(false);
  again.dispose();
});
