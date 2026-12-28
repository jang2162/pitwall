// @vitest-environment happy-dom
// 파일 트리 화면: 펼친 행이 많아도 보이는 것만 그리는 것, 클릭 → 미리보기 · 더블클릭 · Enter → 고정, IntelliJ 식 키보드 이동,
// speed search, 루트 밖 링크 표시, ignore · 벤더 흐림 표시, 우클릭 메뉴의 경로 복사, 「프로젝트 뷰에서 선택」 의 굴림 · 포커스.

import type { Platform } from "@pitwall/keymap";
import { LocalizationProvider } from "@fluent/react";
import type { FsEntry } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { FileTree, type FileTreeHandlers } from "./file-tree";
import { fakeTreeLayout } from "./testing";
import { FileTreeModel } from "./tree-model";
import { ariaTreeProblems } from "../test-support/aria-tree";

vi.mock("../keymap/keymap-provider", () => ({
  useKeymapPopup: () => {},
  useFirstShortcut: (action: string) => ({ "files.copy": "⌘C" })[action],
}));

/** 닫힌 메뉴가 포커스를 돌려주는 두 그림을 기다린다. */
const settleFrames = () => act(async () => new Promise((r) => setTimeout(r, 60)));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const file = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({
  name,
  kind: "file",
  target: null,
  outside: false,
  size: 0,
  mtimeMs: null,
  ignored: false,
  ...extra,
});
const dir = (name: string, extra: Partial<FsEntry> = {}): FsEntry => ({
  ...file(name),
  kind: "dir",
  ...extra,
});

/** 폴더 경로 → 항목. 없는 폴더는 비었다. */
function modelOf(folders: Record<string, FsEntry[]>, dimmed?: (paths: string[]) => boolean[]) {
  return new FileTreeModel({
    list: async (path) => ({ path, entries: folders[path] ?? [] }),
    dimmed: dimmed && (async (paths) => dimmed(paths)),
  });
}

let root: Root | undefined;
let handlers: {
  [K in Exclude<keyof Required<FileTreeHandlers>, "ops" | "copyFiles">]: ReturnType<typeof vi.fn>;
} & Pick<FileTreeHandlers, "ops" | "copyFiles">;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  handlers = {
    open: vi.fn(),
    copy: vi.fn(),
    reveal: vi.fn(),
    openWith: vi.fn(),
    findInFolder: vi.fn(),
    openInTerminal: vi.fn(),
    history: vi.fn(),
  };
  fakeTreeLayout(400);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 10)));

async function render(model: FileTreeModel, focusRequest = 0, platform: Platform = "mac") {
  if (!root) {
    const element = document.createElement("div");
    element.style.height = "400px";
    document.body.append(element);
    root = createRoot(element);
  }
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <FileTree
          model={model}
          handlers={handlers as unknown as FileTreeHandlers}
          platform={platform}
          focusRequest={focusRequest}
        />
      </LocalizationProvider>,
    ),
  );
  await settle();
}

const tree = () => document.querySelector<HTMLElement>("[role=tree]")!;
const rowEls = () => [...document.querySelectorAll<HTMLElement>("[role=treeitem]")];
const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`);
const selectedPath = () =>
  document.querySelector<HTMLElement>("[aria-selected=true]")?.getAttribute("data-path");

async function key(target: HTMLElement, k: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await settle();
}

async function mouse(target: HTMLElement, type: "click" | "dblclick" | "contextmenu") {
  await act(async () => {
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: type === "contextmenu" ? 2 : 0,
      }),
    );
  });
  await settle();
}

it("draws only the rows near the view, even with 50 000 expanded rows", async () => {
  const entries = Array.from({ length: 50_000 }, (_, i) =>
    file(`f${String(i).padStart(5, "0")}.txt`),
  );
  const model = modelOf({ "/r": entries });
  await model.setRoot("/r");
  expect(model.rows()).toHaveLength(50_001);
  await render(model);
  expect(rowEls().length).toBeGreaterThan(0);
  expect(rowEls().length).toBeLessThan(100);
  // 스크롤 높이는 모든 행을 담는다.
  expect(tree().firstElementChild!.getAttribute("style")).toContain(`height: ${50_001 * 22}px`);
});

it("says there is no root outside the tree", async () => {
  await render(modelOf({}));
  expect(document.body.textContent).not.toBe("");
  expect(ariaTreeProblems(tree())).toEqual([]);
});

it("opens a preview tab on click and a pinned tab on double click or Enter", async () => {
  const model = modelOf({ "/r": [dir("src"), file("a.rs")], "/r/src": [file("lib.rs")] });
  await model.setRoot("/r");
  await render(model);

  await mouse(row("/r/a.rs")!, "click");
  expect(handlers.open).toHaveBeenLastCalledWith("/r/a.rs", true);
  expect(selectedPath()).toBe("/r/a.rs");

  await mouse(row("/r/a.rs")!, "dblclick");
  expect(handlers.open).toHaveBeenLastCalledWith("/r/a.rs", false);

  // 폴더 클릭은 고르기만, 더블클릭은 펼친다.
  handlers.open.mockClear();
  await mouse(row("/r/src")!, "click");
  expect(handlers.open).not.toHaveBeenCalled();
  expect(row("/r/src/lib.rs")).toBeNull();
  await mouse(row("/r/src")!, "dblclick");
  expect(row("/r/src/lib.rs")).not.toBeNull();

  await mouse(row("/r/src/lib.rs")!, "click");
  tree().focus();
  await key(tree(), "Enter");
  expect(handlers.open).toHaveBeenLastCalledWith("/r/src/lib.rs", false);
});

it("moves with the keyboard like IntelliJ: arrows, expand and collapse, parent", async () => {
  const model = modelOf({
    "/r": [dir("a"), file("z.txt")],
    "/r/a": [dir("b"), file("x.txt")],
    "/r/a/b": [file("deep.txt")],
  });
  await model.setRoot("/r");
  await render(model);
  tree().focus();

  await key(tree(), "ArrowDown");
  expect(selectedPath()).toBe("/r");
  await key(tree(), "ArrowDown");
  expect(selectedPath()).toBe("/r/a");
  await key(tree(), "ArrowRight"); // 펼친다
  expect(row("/r/a/b")).not.toBeNull();
  // 항목과 트리 사이에 역할 없는 상자가 없다 — macOS 의 WebKit 이 트리로 내보인다(src/test-support/aria-tree.ts).
  expect(ariaTreeProblems(tree())).toEqual([]);
  expect(selectedPath()).toBe("/r/a");
  await key(tree(), "ArrowRight"); // 첫 자식으로
  expect(selectedPath()).toBe("/r/a/b");
  await key(tree(), "ArrowRight");
  await key(tree(), "ArrowRight");
  expect(selectedPath()).toBe("/r/a/b/deep.txt");
  await key(tree(), "ArrowLeft"); // 부모로
  expect(selectedPath()).toBe("/r/a/b");
  await key(tree(), "ArrowLeft"); // 접는다
  expect(row("/r/a/b/deep.txt")).toBeNull();
  await key(tree(), "End");
  expect(selectedPath()).toBe("/r/z.txt");
  await key(tree(), "Home");
  expect(selectedPath()).toBe("/r");
  await key(tree(), "Enter"); // 폴더에서 Enter 는 접고 펼친다
  expect(rowEls()).toHaveLength(1);
});

it("speed-searches the visible rows by typing", async () => {
  const model = modelOf({
    "/r": [dir("src"), file("Cargo.toml"), file("main.rs"), file("readme.md")],
    "/r/src": [file("main.ts")],
  });
  await model.setRoot("/r");
  await model.expand("/r/src");
  await render(model);
  tree().focus();

  await key(tree(), "m");
  const input = document.querySelector<HTMLInputElement>("input[aria-label]")!;
  expect(input).not.toBeNull();
  expect(input.value).toBe("m");
  expect(document.activeElement).toBe(input);
  // 첫 일치(위에서부터)로 간다.
  expect(selectedPath()).toBe("/r/src/main.ts");

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "main.r");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(selectedPath()).toBe("/r/main.rs");
  expect(row("/r/main.rs")!.querySelector("mark")!.textContent).toBe("main.r");
  // 일치 표시의 색은 단추 색(ui.primaryBackground)이 아니라 따로 둔 ui.matchBackground 다(V1-44, tokens.test.ts 의 대비 시험).
  expect(row("/r/main.rs")!.querySelector("mark")!.className.split(" ")).toEqual([
    "bg-ui-match",
    "text-ui-accent-foreground",
  ]);

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "m");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  // 지금 행(main.rs)도 일치하므로 그대로다.
  expect(selectedPath()).toBe("/r/main.rs");
  await key(input, "ArrowDown"); // 다음 일치
  expect(selectedPath()).toBe("/r/readme.md");
  await key(input, "ArrowUp");
  expect(selectedPath()).toBe("/r/main.rs");

  await key(input, "Escape");
  expect(document.querySelector("input[aria-label]")).toBeNull();
  expect(document.activeElement).toBe(tree());
  expect(selectedPath()).toBe("/r/main.rs");
});

it("dims the outer folders of a joined row, and finds and moves over it as one row", async () => {
  const model = modelOf({
    "/r": [dir("docs"), file("a.md")],
    "/r/docs": [dir("guides")],
    "/r/docs/guides": [file("x.md")],
  });
  model.setJoinsFolders(true);
  await model.setRoot("/r");
  await render(model);
  await act(async () => model.expand("/r/docs"));
  await settle();
  const joined = () => row("/r/docs/guides")!;
  expect(row("/r/docs")).toBeNull();
  expect(joined().querySelector("[data-joined]")!.textContent).toBe("docs/");
  expect(joined().textContent).toContain("docs/guides");

  tree().focus();
  await mouse(row("/r/docs/guides/x.md")!, "click");
  await key(tree(), "ArrowLeft"); // 부모는 이은 줄 하나다
  expect(selectedPath()).toBe("/r/docs/guides");
  await key(tree(), "ArrowDown");
  expect(selectedPath()).toBe("/r/docs/guides/x.md");

  // 찾은 글이 두 폴더에 걸쳐도 이름은 그대로다.
  await key(tree(), "s");
  const input = document.querySelector<HTMLInputElement>("input[aria-label]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "s/gui");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(selectedPath()).toBe("/r/docs/guides");
  expect([...joined().querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["s/", "gui"]);
  expect(joined().textContent).toContain("docs/guides");
});

it("shows a link that points outside the root as such, and never expands or opens it", async () => {
  const model = modelOf({
    "/r": [
      dir("docs", { kind: "symlink", outside: true }),
      file("secret", { kind: "symlink", outside: true }),
    ],
  });
  await model.setRoot("/r");
  await render(model);
  const docs = row("/r/docs")!;
  expect(docs.hasAttribute("data-outside")).toBe(true);
  expect(docs.textContent).toContain("프로젝트 밖을 가리킴");
  expect(docs.getAttribute("aria-expanded")).toBeNull();
  await mouse(docs, "dblclick");
  await mouse(row("/r/secret")!, "click");
  await mouse(row("/r/secret")!, "dblclick");
  expect(handlers.open).not.toHaveBeenCalled();
  expect(rowEls()).toHaveLength(3);
});

it("marks ignored and vendored rows", async () => {
  const model = modelOf(
    { "/r": [dir("target", { ignored: true }), file("a.rs"), file("jquery.min.js")] },
    (paths) => paths.map((p) => p.endsWith(".min.js")),
  );
  await model.setRoot("/r");
  await render(model);
  await vi.waitFor(() => expect(row("/r/jquery.min.js")!.hasAttribute("data-dim")).toBe(true));
  expect(row("/r/target")!.hasAttribute("data-ignored")).toBe(true);
  expect(row("/r/a.rs")!.hasAttribute("data-dim")).toBe(false);
  expect(row("/r/a.rs")!.hasAttribute("data-ignored")).toBe(false);
});

it("copies the absolute and the relative path and finds in the folder from the context menu", async () => {
  const model = modelOf({ "/r": [dir("src")], "/r/src": [file("lib.rs")] });
  await model.setRoot("/r");
  await model.expand("/r/src");
  await render(model);

  const pick = async (label: string) => {
    await mouse(row("/r/src/lib.rs")!, "contextmenu");
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (e) => e.textContent === label,
    );
    if (!item) throw new Error(`메뉴 항목 ${label} 이 없다`);
    await mouse(item, "click");
    // 고른 일은 메뉴가 사라지고 포커스가 트리로 돌아온 뒤에 한다(ui/context-menu.tsx).
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
    await settleFrames();
  };
  const copy = vi.fn();
  handlers.copyFiles = { of: (path) => ({ name: path.split("/").at(-1)!, path }), copy };
  await render(model);
  await pick("복사⌘C");
  expect(copy).toHaveBeenLastCalledWith([{ name: "lib.rs", path: "/r/src/lib.rs" }]);
  await pick("절대 경로 복사");
  expect(handlers.copy).toHaveBeenLastCalledWith("/r/src/lib.rs");
  await pick("상대 경로 복사");
  expect(handlers.copy).toHaveBeenLastCalledWith("src/lib.rs");
  await pick("Finder에서 보기");
  expect(handlers.reveal).toHaveBeenLastCalledWith("/r/src/lib.rs");
  await pick("다음에서 열기…");
  expect(handlers.openWith).toHaveBeenLastCalledWith("/r/src/lib.rs");
  await pick("이 폴더에서 검색");
  expect(handlers.findInFolder).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: "/r/src/lib.rs", dir: false }),
  );
});

it("opens the menu on the selected row with the menu key and gives the focus back to the tree", async () => {
  const model = modelOf({ "/r": [dir("src")], "/r/src": [file("lib.rs")] });
  await model.setRoot("/r");
  await model.expand("/r/src");
  await render(model);
  await mouse(row("/r/src/lib.rs")!, "click");
  await act(async () => tree().focus());
  await key(tree(), "ContextMenu");
  await settleFrames();
  const menu = document.querySelector<HTMLElement>("[role=menu]")!;
  expect(menu.getAttribute("aria-label")).toBe("lib.rs");
  expect(document.activeElement).toBe(menu.querySelector("[role=menuitem]"));
  await key(document.activeElement as HTMLElement, "Escape");
  await settleFrames();
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(document.activeElement).toBe(tree());
});

it("leaves ⇧F10 to the keymap on Windows and Linux, where it runs the configuration", async () => {
  const model = modelOf({ "/r": [file("a.rs")] });
  await model.setRoot("/r");
  await render(model, 0, "win");
  await act(async () => tree().focus());
  const event = new KeyboardEvent("keydown", {
    key: "F10",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void tree().dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector("[role=menu]")).toBeNull();
});

it("shows the history of a file from the context menu, and not of a folder", async () => {
  const model = modelOf({ "/r": [dir("src")], "/r/src": [file("lib.rs")] });
  await model.setRoot("/r");
  await model.expand("/r/src");
  await render(model);

  const historyItem = async (path: string) => {
    await mouse(row(path)!, "contextmenu");
    return [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (e) => e.textContent === "히스토리 보기",
    );
  };
  const onFile = await historyItem("/r/src/lib.rs");
  expect(onFile?.hasAttribute("data-disabled")).toBe(false);
  await mouse(onFile!, "click");
  await settleFrames();
  expect(handlers.history).toHaveBeenLastCalledWith("/r/src/lib.rs");
  const onFolder = await historyItem("/r/src");
  expect(onFolder?.hasAttribute("data-disabled")).toBe(true);
});

it("scrolls a revealed row into view and focuses the tree", async () => {
  const many = Array.from({ length: 3000 }, (_, i) => file(`f${String(i).padStart(4, "0")}.txt`));
  const model = modelOf({ "/r": [dir("a"), ...many], "/r/a": many });
  await model.setRoot("/r");
  await render(model);
  expect(row("/r/a/f2500.txt")).toBeNull();

  await model.reveal("/r/a/f2500.txt");
  await render(model, 1);
  expect(row("/r/a/f2500.txt")).not.toBeNull();
  expect(selectedPath()).toBe("/r/a/f2500.txt");
  expect(document.activeElement).toBe(tree());
  expect(tree().scrollTop).toBeGreaterThan(2000 * 22);
});
