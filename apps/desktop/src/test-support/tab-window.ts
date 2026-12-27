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
  let mode: "open" | "refuse" | "hang" = "open";
  const real = window.open.bind(window);
  vi.spyOn(window, "open").mockImplementation((url, target, features) => {
    asked.push(String(url));
    if (mode === "refuse") return null;
    const made = real("about:blank", target, features)!;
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
  const native: TabWindowsNative = {
    claim: async () => {
      const label = `popout-${windows.length}`;
      claimed.push(label);
      return label;
    },
    close: async (label) => void closed.push(label),
    raise: async (label) => void raised.push(label),
  };
  return {
    /** 사람이 `at` 번째 창의 닫기 단추를 누른다. */
    closeByPerson(at: number) {
      const window = windows[at]!;
      window.dispatchEvent(new Event("beforeunload"));
      if (!window.closed) window.close();
    },
    windows,
    asked,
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
