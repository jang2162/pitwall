// @vitest-environment happy-dom
// 트리의 키보드 · 마우스 · 여럿 고르기(use-tree.tsx). 앱의 트리마다의 시험은 그 트리의 것이고, 여기서는 규칙만 본다.

import { LocalizationProvider } from "@fluent/react";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bundledLocalization } from "../../i18n/testing";
import { ariaTreeProblems } from "../../test-support/aria-tree";
import { pathTree } from "./path-tree";
import { NOTHING, type Picked } from "./selection";
import { type TreeItem, useTree } from "./use-tree";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const PATHS = ["a/one", "a/two", "b/c/three", "b/four", "five"];
const opened = vi.fn<(key: string) => void>();
let picked: Picked;
let height = 0;

function Tree({ paths }: { paths: readonly string[] }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<Picked>(NOTHING);
  const scroller = useRef<HTMLDivElement>(null);
  const items = pathTree(paths, (p) => p)
    .rows(collapsed)
    .map((n): TreeItem =>
      n.kind === "folder"
        ? { key: `${n.path}/`, depth: n.depth, label: n.name, open: !collapsed.has(n.path) }
        : { key: n.item, depth: n.depth, label: n.name },
    );
  const ui = useTree({
    items,
    picked: state,
    onPick: setState,
    scroller,
    rowHeight: 10,
    scrollTo: () => {},
    onToggle: (key, open) =>
      setCollapsed((s) => {
        const next = new Set(s);
        if (open) next.delete(key.slice(0, -1));
        else next.add(key.slice(0, -1));
        return next;
      }),
    onActivate: opened,
  });
  picked = ui.picked;
  return (
    <div>
      {ui.searchBox}
      <div ref={scroller} {...ui.treeProps} aria-label="t">
        {items.map((item, i) => (
          <div key={item.key} data-key={item.key} {...ui.rowProps(i)}>
            <i {...ui.toggleProps(i)} />
            {item.label}
          </div>
        ))}
      </div>
    </div>
  );
}

let root: Root;
let host: HTMLElement;
const tree = () => host.querySelector<HTMLElement>("[role=tree]")!;
const row = (key: string) => host.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
const rows = () => [...host.querySelectorAll<HTMLElement>("[data-key]")].map((r) => r.dataset.key);
const key = (name: string, init: KeyboardEventInit = {}, on: Element = tree()) => {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => void on.dispatchEvent(event));
  return event;
};
const click = (on: Element, init: MouseEventInit = {}) =>
  act(() => void on.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })));
const draw = (paths: readonly string[] = PATHS) =>
  act(() =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <Tree paths={paths} />
      </LocalizationProvider>,
    ),
  );

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh; Intel Mac OS X");
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
  height = 0;
  opened.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  draw();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("keys", () => {
  it("moves over folders and leaves alike, and stops at the ends", () => {
    expect(rows()).toEqual(["a/", "a/one", "a/two", "b/", "b/c/", "b/c/three", "b/four", "five"]);
    key("ArrowDown");
    expect(picked.selected).toEqual(["a/"]);
    key("ArrowUp");
    expect(picked.lead).toBe("a/");
    key("End");
    expect(picked.selected).toEqual(["five"]);
    key("ArrowDown");
    expect(picked.lead).toBe("five");
    key("Home");
    expect(picked.selected).toEqual(["a/"]);
  });

  it("goes by what is visible with PageUp and PageDown", () => {
    height = 40;
    key("Home");
    key("PageDown");
    expect(picked.lead).toBe("b/");
    key("PageDown", { shiftKey: true });
    expect(picked.selected).toEqual(["b/", "b/c/", "b/c/three", "b/four"]);
    key("PageUp");
    expect(picked.selected).toEqual(["b/"]);
  });

  it("closes, goes to the parent, opens and goes to the first child", () => {
    click(row("b/c/three"));
    key("ArrowLeft");
    expect(picked.selected).toEqual(["b/c/"]);
    key("ArrowLeft");
    expect(rows()).not.toContain("b/c/three");
    key("ArrowLeft");
    expect(picked.selected).toEqual(["b/"]);
    key("ArrowRight");
    expect(picked.selected).toEqual(["b/c/"]);
    key("ArrowRight");
    expect(rows()).toContain("b/c/three");
    expect(picked.selected).toEqual(["b/c/"]);
    key("ArrowRight");
    expect(picked.selected).toEqual(["b/c/three"]);
    // 잎과 맨 위에서는 갈 곳이 없다.
    key("ArrowRight");
    expect(picked.selected).toEqual(["b/c/three"]);
    key("Home");
    key("ArrowLeft");
    key("ArrowLeft");
    expect(picked.selected).toEqual(["a/"]);
  });

  it("extends with shift, selects all with ⌘A, and leaves other combinations alone", () => {
    click(row("a/one"));
    key("ArrowDown", { shiftKey: true });
    key("ArrowDown", { shiftKey: true });
    expect(picked.selected).toEqual(["a/one", "a/two"]);
    expect(picked.lead).toBe("b/");
    key("ArrowUp", { shiftKey: true });
    expect(picked.selected).toEqual(["a/one", "a/two"]);
    expect(key("a", { metaKey: true }).defaultPrevented).toBe(true);
    expect(picked.selected).toEqual(rows());
    expect(picked.lead).toBe("a/two");
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }])
      expect(key("ArrowDown", init).defaultPrevented).toBe(false);
    expect(key("a", { metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
  });

  it("opens with Enter and a double click, but not while picking several", () => {
    click(row("five"));
    key("Enter");
    const twice = (init: MouseEventInit = {}) =>
      act(
        () =>
          void row("five").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, ...init })),
      );
    twice();
    twice({ metaKey: true });
    expect(opened.mock.calls).toEqual([["five"], ["five"]]);
  });

  it("does not take keys from a control inside a row", () => {
    const button = row("five").appendChild(document.createElement("button"));
    expect(key("ArrowDown", {}, button).defaultPrevented).toBe(false);
    expect(picked).toEqual(NOTHING);
  });
});

describe("picking with the mouse", () => {
  it("toggles with ⌘ and picks a range with shift", () => {
    click(row("a/one"));
    click(row("b/four"), { metaKey: true });
    expect(picked.selected).toEqual(["a/one", "b/four"]);
    click(row("a/one"), { metaKey: true });
    expect(picked.selected).toEqual(["b/four"]);
    // 뺀 줄도 지금 줄이다 — 화살표가 거기서 떠난다.
    expect(row("a/one").dataset.treeLead).toBe("");
    click(row("a/two"));
    click(row("b/c/"), { shiftKey: true });
    expect(picked.selected).toEqual(["a/two"]);
  });

  it("folds with the arrow without changing what is picked", () => {
    click(row("five"));
    click(row("a/").querySelector("i")!);
    expect(rows()).not.toContain("a/one");
    expect(picked.selected).toEqual(["five"]);
  });

  it("drops what a fold hides instead of picking the folder", () => {
    click(row("b/c/three"));
    click(row("five"), { metaKey: true });
    click(row("b/").querySelector("i")!);
    expect(picked.selected).toEqual(["five"]);
    click(row("a/two"));
    click(row("a/").querySelector("i")!);
    // 폴더를 고르면 고르지 않은 a/one 에도 동작이 닿는다. 지금 줄만 옮긴다.
    expect(picked).toEqual({ selected: [], anchor: "a/", lead: "a/" });
    key("ArrowDown");
    expect(picked.selected).toEqual(["b/"]);
  });

  it("keeps following the same rows when the list changes", () => {
    click(row("a/two"));
    click(row("b/four"), { metaKey: true });
    draw(["a/0", ...PATHS.filter((p) => p !== "b/four")]);
    expect(picked.selected).toEqual(["a/two"]);
  });
});

describe("typing a name", () => {
  const input = () => host.querySelector<HTMLInputElement>("input");
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input()!,
        text,
      );
      input()!.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("goes to the next name that holds the text, and back with Esc", () => {
    act(() => tree().focus());
    key("f");
    expect(document.activeElement).toBe(input());
    expect(picked.selected).toEqual(["b/four"]);
    type("fi");
    expect(picked.selected).toEqual(["five"]);
    type("o");
    expect(picked.selected).toEqual(["a/one"]);
    key("ArrowDown", {}, input()!);
    expect(picked.selected).toEqual(["a/two"]);
    key("ArrowUp", {}, input()!);
    expect(picked.selected).toEqual(["a/one"]);
    type("zzz");
    expect(host.textContent).toContain("검색 결과가 없습니다");
    expect(picked.selected).toEqual(["a/one"]);
    key("Escape", {}, input()!);
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(tree());
  });

  it("does not start with a space or a character being composed", () => {
    expect(key(" ").defaultPrevented).toBe(false);
    key("ㅎ", { isComposing: true });
    expect(input()).toBeNull();
  });
});

describe("picks no folder that would reach past the picked rows", () => {
  it("leaves out a folder the range only partly covers", () => {
    click(row("a/two"));
    click(row("b/c/three"), { shiftKey: true });
    expect(picked.selected).toEqual(["a/two", "b/c/", "b/c/three"]);
    click(row("b/four"), { shiftKey: true });
    expect(picked.selected).toEqual(["a/two", "b/", "b/c/", "b/c/three", "b/four"]);
  });

  it("does the same for the keyboard, and keeps the current row on the folder", () => {
    click(row("a/two"));
    key("ArrowDown", { shiftKey: true });
    expect(picked).toMatchObject({ selected: ["a/two"], lead: "b/" });
    key("ArrowDown", { shiftKey: true });
    key("ArrowDown", { shiftKey: true });
    expect(picked.selected).toEqual(["a/two", "b/c/", "b/c/three"]);
  });

  it("keeps a folder picked by itself, and one that is folded", () => {
    click(row("b/"));
    click(row("b/"), { shiftKey: true });
    expect(picked.selected).toEqual(["b/"]);
    key("ArrowLeft");
    click(row("five"), { shiftKey: true });
    expect(picked.selected).toEqual(["b/", "five"]);
  });

  it("lets go of the folders above a row taken out with ⌘", () => {
    key("a", { metaKey: true });
    click(row("b/c/three"), { metaKey: true });
    expect(picked.selected).toEqual(["a/", "a/one", "a/two", "b/four", "five"]);
    // 넣을 때는 폴더를 건드리지 않는다.
    click(row("a/"));
    click(row("five"), { metaKey: true });
    expect(picked.selected).toEqual(["a/", "five"]);
  });
});

it("tells a screen reader the level, the selection and the current row", () => {
  click(row("b/c/three"));
  expect(ariaTreeProblems(tree())).toEqual([]);
  expect(tree().getAttribute("aria-multiselectable")).toBe("true");
  expect(document.getElementById(tree().getAttribute("aria-activedescendant")!)).toBe(
    row("b/c/three"),
  );
  const said = (k: string) =>
    ["aria-level", "aria-expanded", "aria-selected"].map((a) => row(k).getAttribute(a));
  expect(said("b/c/three")).toEqual(["3", null, "true"]);
  expect(said("b/")).toEqual(["1", "true", "false"]);
});

describe("pathTree", () => {
  it("joins folders that hold one folder, unless told not to", () => {
    const names = (join: boolean) =>
      pathTree(["x/y/z/1", "x/y/z/2", "w/1"], (p) => p, { join })
        .rows(new Set())
        .map((n) => `${n.depth}:${n.name}${n.kind === "folder" ? `/${n.end - n.start}` : ""}`);
    expect(names(true)).toEqual(["0:w/1", "1:1", "0:x/y/z/2", "1:1", "1:2"]);
    expect(names(false)).toEqual(["0:w/1", "1:1", "0:x/2", "1:y/2", "2:z/2", "3:1", "3:2"]);
  });

  it("knows what a folded folder holds, in the order it would show", () => {
    const tree = pathTree(["b/2", "a/9", "b/1", "0"], (p) => p);
    expect(tree.leaves).toEqual(["a/9", "b/1", "b/2", "0"]);
    const b = tree.rows(new Set(["b"])).find((n) => n.name === "b");
    expect(b?.kind === "folder" && tree.leaves.slice(b.start, b.end)).toEqual(["b/1", "b/2"]);
  });
});
