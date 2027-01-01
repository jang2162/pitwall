// @vitest-environment happy-dom
// 칸 나누기(split.tsx): 크기 맞추기의 셈, 끌기 · 화살표 · 두 번 누르기, 창이 좁아졌다 넓어질 때, 기억하기.

import { readFileSync } from "node:fs";

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaneSizes, type PaneSizes } from "./pane-sizes";
import { fitPanes, PaneSizesProvider, Split, WINDOW_LINE } from "./split";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

describe("fitPanes", () => {
  const sizes = (r: { size: number }[]) => r.map((p) => p.size);

  it("gives every pane what it wants while the rest keeps its minimum", () => {
    const r = fitPanes(
      1000,
      [
        { want: 200, min: 120 },
        { want: 300, min: 160 },
      ],
      240,
    );
    expect(sizes(r)).toEqual([200, 300]);
    // 나머지 칸이 최소가 될 때까지 넓힐 수 있다.
    expect(r.map((p) => [p.min, p.max])).toEqual([
      [120, 460],
      [160, 560],
    ]);
  });

  it("takes from the panes above their minimum when the window is narrow", () => {
    const r = fitPanes(
      600,
      [
        { want: 200, min: 120 },
        { want: 300, min: 160 },
      ],
      240,
    );
    const [a, b] = sizes(r);
    // 1 px 못 미치는 우수리는 나머지 칸이 갖는다.
    expect(a! + b!).toBeLessThanOrEqual(360);
    expect(a! + b!).toBeGreaterThan(357);
    expect(a!).toBeGreaterThanOrEqual(120);
    expect(b!).toBeGreaterThanOrEqual(160);
  });

  it("shares a window too small for every minimum instead of overflowing it", () => {
    const r = fitPanes(
      260,
      [
        { want: 200, min: 120 },
        { want: 300, min: 160 },
      ],
      240,
    );
    expect(sizes(r)).toEqual([60, 80]);
    // 움직일 자리가 없다.
    expect(r.every((p) => p.min === p.size && p.max === p.size)).toBe(true);
  });

  it("raises a remembered size below the minimum", () => {
    expect(sizes(fitPanes(1000, [{ want: 10, min: 120 }], 240))).toEqual([120]);
  });
});

let root: Root;
let host: HTMLElement;
let width: number;
let observers: Set<() => void>;
let store: PaneSizes;
let renders: number;
let mounts: number;

function Child() {
  renders++;
  return <p>list</p>;
}
function Rest() {
  // 옆 칸이 생기거나 없어져도 나머지 칸을 다시 만들지 않는지 본다.
  const [id] = useState(() => ++mounts);
  return <p data-rest={id}>rest</p>;
}

const separators = () => [...host.querySelectorAll<HTMLElement>("[role=separator]")];
const now = (i = 0) => Number(separators()[i]!.getAttribute("aria-valuenow"));
const shown = (key: string) =>
  host.querySelector<HTMLElement>(`[data-pane="${key}"]`)!.style.flexBasis;

function draw({ detail = true }: { detail?: boolean } = {}) {
  act(() =>
    root.render(
      <PaneSizesProvider value={store}>
        <Split
          direction="row"
          panes={[
            {
              key: "a",
              min: 120,
              sized: { id: "t.a", label: "A 너비", initial: { px: 200 } },
              children: <Child />,
            },
            { key: "rest", min: 240, children: <Rest /> },
            ...(detail
              ? [
                  {
                    key: "b",
                    min: 160,
                    sized: { id: "t.b", label: "B 너비", initial: { share: 0.3 } },
                    children: <p>detail</p>,
                  },
                ]
              : []),
          ]}
        />
      </PaneSizesProvider>,
    ),
  );
}

function resize(to: number) {
  width = to;
  act(() => observers.forEach((o) => o()));
}

function pointer(el: HTMLElement, type: string, x: number) {
  act(
    () =>
      void el.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: 0 }),
      ),
  );
}
const drag = (el: HTMLElement, from: number, to: number) => {
  pointer(el, "pointerdown", from);
  pointer(el, "pointermove", (from + to) / 2);
  pointer(el, "pointermove", to);
  pointer(el, "pointerup", to);
};
const key = (el: HTMLElement, k: string) =>
  act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  width = 1002;
  renders = 0;
  mounts = 0;
  observers = new Set();
  store = createPaneSizes();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private run: () => void) {}
      observe() {
        observers.add(this.run);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.run);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-split") ? width : 0;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads the size of a pane the same way in every language", () => {
  // 부품의 기본은 「200픽셀」 이라 영어 화면에서도 한국어로 읽혔다.
  draw();
  expect(separators().map((s) => s.getAttribute("aria-valuetext"))).toEqual(["200 px", "301 px"]);
});

it("starts at the initial sizes and names both handles with their values", () => {
  draw();
  expect(shown("a")).toBe("200px");
  expect(shown("b")).toBe("301px");
  expect(separators().map((s) => s.getAttribute("aria-label"))).toEqual(["A 너비", "B 너비"]);
  expect(separators().map((s) => s.getAttribute("aria-orientation"))).toEqual([
    "vertical",
    "vertical",
  ]);
  expect(separators().every((s) => s.tabIndex === 0)).toBe(true);
  expect(now(0)).toBe(200);
  expect(separators()[0]!.getAttribute("aria-valuemin")).toBe("120");
});

it("drags each side on its own and remembers it once the pointer is released", () => {
  const set = vi.spyOn(store, "set");
  draw();
  drag(separators()[0]!, 200, 260);
  expect(shown("a")).toBe("260px");
  expect(shown("b")).toBe("301px");
  // 끄는 동안이 아니라 놓은 뒤에 한 번 적는다.
  expect(set.mock.calls).toEqual([["t.a", 260]]);
  // 오른쪽 칸은 왼쪽으로 끌면 넓어진다.
  drag(separators()[1]!, 700, 600);
  expect(shown("b")).toBe("401px");
  expect(shown("a")).toBe("260px");
  expect(store.get("t.b")).toBeCloseTo(401 / 1002);
});

it("does not draw the panes again while dragging", () => {
  draw();
  const before = renders;
  pointer(separators()[0]!, "pointerdown", 200);
  for (let x = 201; x < 260; x++) pointer(separators()[0]!, "pointermove", x);
  pointer(separators()[0]!, "pointerup", 260);
  expect(shown("a")).toBe("259px");
  expect(renders).toBe(before);
});

it("leaves room for the thicker line between two documents", () => {
  const sized = (divides?: "documents") => [
    {
      key: "a",
      min: 100,
      sized: { id: "t.d", label: "A", initial: { px: 9999 }, divides },
      children: null,
    },
    { key: "rest", min: 240, children: null },
  ];
  const wide = (divides?: "documents") => {
    act(() => root.render(<Split direction="row" panes={sized(divides)} />));
    return now();
  };
  expect(wide()).toBe(1002 - 240 - 1);
  expect(wide("documents")).toBe(1002 - 240 - WINDOW_LINE);
  const styles = readFileSync("src/styles.css", "utf8");
  expect(styles).toContain(`--app-window-line-width: ${WINDOW_LINE}px;`);
});

it("takes the focus but starts no text selection when pressed", () => {
  draw();
  const a = separators()[0]!;
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
  act(() => void a.dispatchEvent(press));
  expect(press.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(a);
  const menu = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 });
  act(() => void a.dispatchEvent(menu));
  expect(menu.defaultPrevented).toBe(false);
});

it("moves with the arrow keys, stops at the ends and goes back to the initial size", () => {
  draw();
  const a = separators()[0]!;
  key(a, "ArrowRight");
  expect(now()).toBe(216);
  key(a, "Home");
  expect(now()).toBe(120);
  key(a, "ArrowLeft");
  expect(now()).toBe(120);
  key(a, "End");
  // 나머지 칸의 최소(240)를 남긴다.
  expect(now()).toBe(1000 - 301 - 240);
  key(a, "Enter");
  expect(now()).toBe(200);
  // 처음 크기는 적지 않는다. 처음 크기를 바꾼 다음 버전이 그대로 보이게.
  expect(store.get("t.a")).toBeUndefined();
  key(a, "ArrowRight");
  act(() => void a.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(now()).toBe(200);
  expect(store.get("t.a")).toBeUndefined();
});

it("shrinks in a narrow window without forgetting the chosen size", () => {
  store.set("t.a", 400);
  draw();
  expect(shown("a")).toBe("400px");
  resize(562);
  expect(now(0) + now(1)).toBeLessThanOrEqual(320);
  expect(now(0)).toBeGreaterThanOrEqual(120);
  expect(now(1)).toBeGreaterThanOrEqual(160);
  expect(store.get("t.a")).toBe(400);
  resize(1002);
  expect(shown("a")).toBe("400px");
});

it("leaves the other handle still when one is dragged in a narrow window", () => {
  store.set("t.a", 400);
  store.set("t.b", 0.4);
  draw();
  resize(702);
  const b = now(1);
  const a = now(0);
  drag(separators()[0]!, a, a - 30);
  expect(now(0)).toBe(a - 30);
  expect(now(1)).toBe(b);
});

it("keeps the last size while hidden", () => {
  draw();
  drag(separators()[0]!, 200, 300);
  resize(0);
  expect(shown("a")).toBe("300px");
});

it("follows the size another split with the same name was given", () => {
  draw();
  act(() => store.set("t.a", 333));
  expect(shown("a")).toBe("333px");
});

it("does not rebuild the main pane when a side pane comes and goes", () => {
  draw({ detail: false });
  const id = host.querySelector("[data-rest]")!.getAttribute("data-rest");
  expect(separators()).toHaveLength(1);
  draw({ detail: true });
  draw({ detail: false });
  expect(host.querySelector("[data-rest]")!.getAttribute("data-rest")).toBe(id);
});
