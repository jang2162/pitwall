// 에디터 탭의 새 창(layout/tab-windows.ts)을 happy-dom 에서 연다. happy-dom 의 `window.open` 은 제 문서 · 제 클래스를 가진 다른 창을 주므로 앱의 새
// 창처럼 `instanceof HTMLElement` 가 거짓이고 `document` 가 다르다. 다만 새 창의 페이지를 읽지 못해(시험에는 서버가 없다) 빈 문서로 연다.

import { vi } from "vitest";

import type { TabWindowsNative } from "../layout/tab-windows";

export function fakeTabWindows() {
  const windows: Window[] = [];
  /** 페이지가 연 주소. */
  const asked: string[] = [];
  const claimed: string[] = [];
  const closed: string[] = [];
  const raised: string[] = [];
  /** 옆에 열 자리를 물은 것: 탭이 든 새 창(본 창이면 `null`). */
  const besides: (string | null)[] = [];
  const features: string[] = [];
  let answerBeside: TabWindowsNative["beside"] = async (_from, size) => ({
    left: 88,
    top: 138,
    ...size,
  });
  let mode: "open" | "refuse" | "hang" = "open";
  const real = window.open.bind(window);
  vi.spyOn(window, "open").mockImplementation((url, target, wanted) => {
    asked.push(String(url));
    features.push(String(wanted));
    if (mode === "refuse") return null;
    const made = real("about:blank", target, wanted)!;
    windows.push(made);
    // 닫힌 창의 문서도 쥔 쪽에는 그대로 남는다. happy-dom 의 `close` 는 요소까지 허문다.
    let shut = false;
    Object.defineProperty(made, "closed", { get: () => shut });
    made.close = () => void (shut = true);
    if (mode === "hang") {
      const listen = made.addEventListener.bind(made);
      made.addEventListener = (type: string, ...rest: [never]) => {
        if (type !== "load") listen(type, ...rest);
      };
    }
    return made;
  });
  let tellClosing: (label: string) => void = () => {};
  const native: TabWindowsNative = {
    beside: (from, size) => {
      besides.push(from);
      return answerBeside(from, size);
    },
    claim: async () => {
      const label = `popout-${windows.length}`;
      claimed.push(label);
      return label;
    },
    close: async (label) => void closed.push(label),
    raise: async (label) => void raised.push(label),
    onClosing(listener) {
      tellClosing = listener;
      return () => (tellClosing = () => {});
    },
  };
  return {
    /** 사람이 `at` 번째 창의 닫기 단추를 누른다. 앱은 창을 없애지 않고 페이지에 알린다. */
    closeByPerson: (at: number) => tellClosing(claimed[at]!),
    /** 앱이 알리지 못하고 창이 사라진다. 문서가 떠나는 사건은 온다. */
    leaves(at: number, gone = () => {}) {
      windows[at]!.dispatchEvent(new Event("pagehide"));
      gone();
      windows[at]!.close();
    },
    /** 창이 아무 사건 없이 사라진다. 브라우저는 그 문서에 든 요소의 듣기를 모두 뗀다 — 시험은 창을 없앤 것까지만 흉내 낸다. */
    vanishes: (at: number) => windows[at]!.close(),
    windows,
    asked,
    besides,
    /** 연 창마다 청한 크기와 자리(`window.open` 의 셋째 인자). */
    features,
    answersBeside: (answer: TabWindowsNative["beside"]) => (answerBeside = answer),
    claimed,
    /** 앱에 없애 달라고 한 창. */
    closed,
    /** 앞으로 가져와 달라고 한 창. */
    raised,
    native,
    refuse: () => (mode = "refuse"),
    neverLoad: () => (mode = "hang"),
  };
}
