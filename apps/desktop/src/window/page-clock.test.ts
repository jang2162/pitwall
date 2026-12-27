// @vitest-environment happy-dom
// 보이는 창의 시계(page-clock.ts). 브라우저처럼 창마다 1부터 센 번호를 주고, 지울 번호를 32비트로 자르는 타이머로 본다 — happy-dom 과 Node 의 것은
// 그렇지 않아 남의 것을 지우는 실수가 드러나지 않는다. 진짜 브라우저의 것은 perf/window-check 가 본다.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addWindow } from "./app-windows";
import { installPageClock } from "./page-clock";

const NAMES = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

/** 브라우저의 타이머를 흉내 낸다. 시간은 `run` 이 흘린다. */
function browser(w: Window) {
  const timers = new Map<number, { run: (at?: number) => void; every: boolean }>();
  const frames = new Map<number, (at: number) => void>();
  const last = { timer: 0, frame: 0 };
  const set = (every: boolean) => (run: () => void) => {
    timers.set(++last.timer, { run, every });
    return last.timer;
  };
  const clear = (id: number) => void timers.delete(id | 0);
  const functions = {
    setTimeout: set(false),
    clearTimeout: clear,
    setInterval: set(true),
    clearInterval: clear,
    requestAnimationFrame: (run: (at: number) => void) => {
      frames.set(++last.frame, run);
      return last.frame;
    },
    cancelAnimationFrame: (id: number) => void frames.delete(id | 0),
  };
  Object.assign(w, functions);
  return {
    functions,
    size: () => [timers.size, frames.size],
    /** 걸려 있는 것을 한 번씩 부른다. */
    run() {
      // 부르는 동안 새로 걸린 것은 다음 차례다.
      const due = { timers: [...timers], frames: [...frames] };
      for (const [id, { run, every }] of due.timers) {
        if (!every) timers.delete(id);
        run();
      }
      for (const [id, run] of due.frames) {
        frames.delete(id);
        run(0);
      }
    },
  };
}

const seen = new Map<Document, DocumentVisibilityState>();
function stage(w: Window) {
  Object.defineProperty(w.document, "visibilityState", {
    configurable: true,
    get: () => seen.get(w.document) ?? "visible",
  });
}
const show = (w: Window, state: DocumentVisibilityState) => {
  seen.set(w.document, state);
  w.document.dispatchEvent(new Event("visibilitychange"));
};
const own = () => NAMES.map((name) => window[name]);

let page: ReturnType<typeof browser>;
beforeAll(() => {
  stage(window);
  page = browser(window);
  installPageClock();
});

it("leaves the functions of the browser until a window opens", () => {
  expect(own()).toEqual(NAMES.map((name) => page.functions[name]));
});

describe("with a window open", () => {
  let other: Window & typeof globalThis;
  let there: ReturnType<typeof browser>;
  let remove: () => void;
  let ran: string[];
  const note = (what: string) => () => void ran.push(what);
  beforeEach(() => {
    ran = [];
    other = window.open("about:blank", "_blank", "width=300")! as Window & typeof globalThis;
    stage(other);
    there = browser(other);
    remove = addWindow(other);
  });
  afterEach(() => {
    show(window, "visible");
    remove();
    page.run();
  });

  it("clearing what is over takes nothing from anybody", () => {
    // 반복 타이머가 먼저 돌면 우리 번호가 브라우저의 번호보다 앞선다.
    const ticking = [1, 2, 3].map(() => setInterval(note("tick"), 60_000));
    const over = [requestAnimationFrame(note("frame")), setTimeout(note("timer"), 0)] as const;
    page.run();
    ran = [];
    const wait = Array.from({ length: 20 }, (_, i) => i);
    for (const i of wait) {
      requestAnimationFrame(note(`frame ${i}`));
      setTimeout(note(`timer ${i}`), 0);
      other.requestAnimationFrame(note(`there ${i}`));
    }
    for (const id of over)
      for (const w of [window, other]) {
        w.cancelAnimationFrame(id as number);
        w.clearTimeout(id as number);
        w.clearInterval(id as number);
      }
    page.run();
    there.run();
    expect(ran.filter((x) => x !== "tick")).toHaveLength(60);
    for (const id of ticking) clearInterval(id);
    ran = [];
    page.run();
    expect(ran).toEqual([]);
  });

  it("gives numbers a browser does not cut", () => {
    const ids = [setTimeout(note("x"), 0), requestAnimationFrame(note("x"))] as unknown as number[];
    for (const id of ids) expect([id | 0, id > 1_000_000_000]).toEqual([id, true]);
  });

  it("clears in any window what was started in another", () => {
    const a = other.requestAnimationFrame(note("a"));
    const b = requestAnimationFrame(note("b"));
    const c = other.setTimeout(note("c"), 0);
    cancelAnimationFrame(a);
    other.cancelAnimationFrame(b);
    clearTimeout(c);
    // 새 창이 열리기 전에 본 창이 준 번호를 새 창의 함수로 지운다(편집기가 창을 옮긴 뒤).
    const before = page.functions.requestAnimationFrame(note("before"));
    other.requestAnimationFrame(note("kept"));
    other.cancelAnimationFrame(before);
    page.run();
    there.run();
    expect(ran).toEqual(["kept"]);
  });

  it("runs in the window that is seen", () => {
    setTimeout(note("before"), 0);
    show(window, "hidden");
    setTimeout(note("timer"), 0);
    requestAnimationFrame(note("frame"));
    page.run();
    expect(ran).toEqual([]);
    there.run();
    expect(ran).toEqual(["before", "timer", "frame"]);
    show(window, "visible");
    setTimeout(note("home"), 0);
    page.run();
    expect(ran).toHaveLength(4);
  });

  it("brings home what waits in a window that goes", () => {
    show(window, "hidden");
    setTimeout(note("save"), 0);
    const ticking = setInterval(note("tick"), 0);
    other.requestAnimationFrame(note("frame"));
    clearTimeout(setTimeout(note("cancelled"), 0));
    remove();
    page.run();
    expect(new Set(ran)).toEqual(new Set(["frame", "save", "tick"]));
    clearInterval(ticking);
    page.run();
    expect(ran).toHaveLength(3);
  });
});
