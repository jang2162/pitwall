// @vitest-environment happy-dom
// 창 목록(app-windows.ts). 진짜 브라우저의 것은 perf/window-check 가 본다.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addWindow,
  allWindows,
  currentDocument,
  currentWindow,
  focusedElement,
  listenEverywhere,
  onEachWindow,
  pressedAt,
  raiseWindowOf,
  setPageRaiser,
} from "./app-windows";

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

  it("recognizes the presses the browser itself makes in another window", () => {
    // 브라우저는 그 창의 원래 클래스로 사건을 만든다. 다른 창의 클래스는 이 페이지의 것과 남이다.
    class ForeignEvent {}
    class ForeignMouseEvent extends ForeignEvent {}
    const third = open();
    stage(third);
    Object.assign(third, { Event: ForeignEvent, MouseEvent: ForeignMouseEvent });
    const native = new ForeignMouseEvent();
    expect(native instanceof MouseEvent).toBe(false);
    const removeThird = addWindow(third);
    expect(native instanceof MouseEvent).toBe(true);
    expect(native instanceof Event).toBe(true);
    expect(native instanceof KeyboardEvent).toBe(false);
    removeThird();
  });

  it("tells when a press happened on the clock of the page", () => {
    const later = performance.timeOrigin + 60_000;
    Object.defineProperty(other, "performance", {
      configurable: true,
      value: { timeOrigin: later, now: () => 0 },
    });
    const field = other.document.createElement("input");
    other.document.body.append(field);
    expect(pressedAt({ timeStamp: 500, target: field })).toBe(60_500);
    expect(pressedAt({ timeStamp: 500, target: other.document })).toBe(60_500);
    expect(pressedAt({ timeStamp: 500, target: document.body })).toBe(500);
    expect(pressedAt({ timeStamp: 500 })).toBe(500);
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
