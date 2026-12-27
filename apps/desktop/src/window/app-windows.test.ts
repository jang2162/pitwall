// @vitest-environment happy-dom
// 창 목록(app-windows.ts)과 보이는 창의 시계(page-clock.ts). 진짜 브라우저의 것은 perf/window-check 가 본다.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addWindow,
  allWindows,
  currentDocument,
  currentWindow,
  focusedElement,
  listenEverywhere,
  onEachWindow,
  raiseWindowOf,
  setPageRaiser,
} from "./app-windows";
import { installPageClock } from "./page-clock";

const open = () => window.open("about:blank", "_blank", "width=300")! as Window & typeof globalThis;
let other: Window & typeof globalThis;
let remove: () => void;
const raised: string[] = [];
let seen = new Map<Document, DocumentVisibilityState>();
let front: Document;

/** 어느 창이 앞에 있고 보이는지는 happy-dom 이 정하지 않는다. */
function stage(w: Window) {
  const doc = w.document;
  Object.defineProperty(doc, "visibilityState", {
    configurable: true,
    get: () => seen.get(doc) ?? "visible",
  });
  doc.hasFocus = () => front === doc;
}
const show = (w: Window, state: DocumentVisibilityState) => {
  seen.set(w.document, state);
  w.document.dispatchEvent(new Event("visibilitychange"));
};

beforeAll(() => {
  stage(window);
  setPageRaiser(() => void raised.push("page"));
});
beforeEach(() => {
  seen = new Map();
  front = document;
  other = open();
  stage(other);
  remove = addWindow(other, () => void raised.push("other"));
});
afterEach(() => {
  remove();
  raised.length = 0;
  document.documentElement.removeAttribute("data-theme");
});

describe("the windows of the page", () => {
  it("knows which one the person uses", () => {
    expect(currentWindow()).toBe(window);
    front = other.document;
    expect(currentWindow()).toBe(other);
    const field = other.document.createElement("input");
    other.document.body.append(field);
    field.focus();
    expect(focusedElement()).toBe(field);
    // 부품은 전역 `document` 에 묻는다.
    expect(document.activeElement).toBe(field);
    field.blur();
    expect(document.activeElement).toBe(document.body);
    // 앱이 뒤로 갔다: 마지막으로 쓴 창. 가려져 있으면 보이는 창.
    other.dispatchEvent(new other.Event("pointerdown"));
    front = undefined as never;
    expect(currentDocument()).toBe(other.document);
    show(other, "hidden");
    expect(currentDocument()).toBe(document);
    show(other, "visible");
    remove();
    expect([currentWindow(), allWindows()]).toEqual([window, [window]]);
    expect(Object.hasOwn(document, "activeElement")).toBe(false);
  });

  it("makes elements the page recognizes", () => {
    const made = other.document.createElement("button");
    other.document.body.append(made);
    expect(made instanceof HTMLButtonElement).toBe(true);
    expect(made instanceof other.HTMLElement).toBe(true);
    expect(made.ownerDocument).toBe(other.document);
  });

  it("carries the theme but not what is blocked", async () => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.toggleAttribute("data-full-screen", true);
    document.body.inert = true;
    await vi.waitFor(() => expect(other.document.documentElement.dataset.theme).toBe("dark"));
    expect(other.document.documentElement.hasAttribute("data-full-screen")).toBe(false);
    expect(other.document.body.hasAttribute("inert")).toBe(false);
    expect(document.body.inert).toBe(false);
    document.documentElement.removeAttribute("data-full-screen");
  });

  it("listens in the windows there are and will be, until they go", () => {
    const heard: string[] = [];
    const stop = listenEverywhere("keydown", (e) => void heard.push(e.key));
    const ends: Window[] = [];
    const stopRun = onEachWindow((w) => () => void ends.push(w));
    const third = open();
    stage(third);
    const removeThird = addWindow(third);
    const press = (w: Window, key: string) =>
      w.dispatchEvent(new KeyboardEvent("keydown", { key }));
    press(window, "a");
    press(other, "b");
    press(third, "c");
    expect(heard).toEqual(["a", "b", "c"]);
    removeThird();
    expect(ends).toEqual([third]);
    press(third, "d");
    stop();
    press(window, "e");
    expect(heard).toEqual(["a", "b", "c"]);
    stopRun();
    expect(ends).toEqual([third, window, other]);
  });

  it("raises another window, not the one in use", () => {
    raiseWindowOf(document);
    expect(raised).toEqual([]);
    raiseWindowOf(other.document);
    expect(raised).toEqual(["other"]);
    front = other.document;
    raiseWindowOf(document);
    expect(raised).toEqual(["other", "page"]);
  });
});

describe("the clock of the page", () => {
  /** 창마다 부른 것. */
  const used: string[] = [];
  beforeAll(() => {
    installPageClock();
  });
  beforeEach(() => {
    used.length = 0;
    for (const name of ["setTimeout", "requestAnimationFrame", "setInterval"] as const) {
      const native = other[name].bind(other) as (...args: unknown[]) => unknown;
      Object.assign(other, {
        [name]: (...args: unknown[]) => (used.push(name), native(...args)),
      });
    }
  });

  it("uses the window that is seen", async () => {
    await new Promise((done) => setTimeout(done, 1));
    expect(used).toEqual([]);
    show(window, "hidden");
    await new Promise((done) => setTimeout(done, 1));
    await new Promise((done) => requestAnimationFrame(done));
    expect(used).toEqual(["setTimeout", "requestAnimationFrame"]);
    show(window, "visible");
    await new Promise((done) => setTimeout(done, 1));
    expect(used).toHaveLength(2);
  });

  it("moves what waits when the seen window changes or goes", async () => {
    const ran: string[] = [];
    // 보일 때 건 것은 가려지면 옮긴다.
    setTimeout(() => ran.push("before"), 20);
    const ticking = setInterval(() => ran.push("tick"), 15);
    show(window, "hidden");
    expect(used).toEqual(["setTimeout", "setInterval"]);
    setTimeout(() => ran.push("during"), 30);
    clearTimeout(setTimeout(() => ran.push("cancelled"), 1));
    // 창이 닫힌다 — 거기 맡긴 것은 불리지 않은 채 사라진다.
    const lost = vi.fn();
    Object.assign(other, { clearTimeout: lost, clearInterval: lost, cancelAnimationFrame: lost });
    remove();
    other.close();
    show(window, "visible");
    await vi.waitFor(() =>
      expect(ran).toEqual(expect.arrayContaining(["before", "during", "tick"])),
    );
    clearInterval(ticking);
    const ticks = ran.length;
    await new Promise((done) => setTimeout(done, 40));
    expect([ran.length, ran.includes("cancelled")]).toEqual([ticks, false]);
  });
});
