// @vitest-environment happy-dom
// 프로젝트 창(App kind="project")의 툴바 · 상태바(19-v1-plan V1-39 · V1-40)를 가짜 Host 에 붙여 본다: 툴바 단추가 그 액션(프로젝트
// 스위처 · 브랜치 팝업 · Search Everywhere · 외부 도구로 열기)을 부르고 이름 · 단축키 툴팁을 다는 것, 단추를 누르면 창이 끌리지 않고
// 빈자리는 끌리는 것, 상태바에 테마 · 외관 · 외부 도구가 없고 「원격 연결」 이 `local` 인 것, 테마는 액션으로 바뀌는 것.

import type { ConfigView, GitRefs, HostInfo, KeymapFile } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { resetWindowGitStatus } from "../git/git-status";
import type { KeymapNative } from "../keymap/native";
import { STATUS_SLOTS } from "../status-bar/status-bar";
import { expectRovingToolbar } from "../test-support/toolbar";
import { tooltipOf } from "../test-support/tooltip";
import { createThemeStore, type ThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { TOOLBAR_ACTIONS } from "./project-toolbar";
import { act, endTest, it } from "../test-support/ended-test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const MAIN = "abc1234567890abc1234567890abc1234567890a";

const REFS: GitRefs = {
  workTree: "/work/demo",
  head: { kind: "branch", name: "main", commit: MAIN },
  branches: [
    { name: "main", refName: "refs/heads/main", commit: MAIN, head: true, upstream: null },
  ],
  remoteBranches: [],
  tags: [],
  unsupported: null,
  broken: [],
};

const host = vi.hoisted(() => ({
  calls: [] as string[],
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        host.calls.push(m.method);
        const project = { id: "p1", name: "demo", roots: ["/work/demo"] };
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({
              snapshot: { files: [], notices: [] },
              error: null,
            } satisfies ConfigView);
          case "keymap.get":
            return reply({
              id: "pitwall-default",
              extension: "dev.pitwall.keymap-default",
              kind: "base",
              content: DEFAULT_KEYMAP_TOML,
            } satisfies KeymapFile);
          case "host.info":
            return reply({
              hostId: "local",
              kind: "local",
              version: "1.2.3",
              os: "macos",
              arch: "aarch64",
            } satisfies HostInfo);
          case "project.get":
            return reply(project);
          case "project.list":
            return reply([project]);
          case "project.trust":
            return reply({ trusted: true, ownerId: "p1", asked: true });
          case "task.list":
            return reply([]);
          case "events.subscribe":
            return reply({ subscriptionId: next++ });
          case "git.watch": {
            const streamId = next++;
            send({ id: m.id, result: { streamId } });
            return send({
              method: "stream.chunk",
              params: { streamId, data: { workTree: REFS.workTree } },
            });
          }
          case "git.status":
            return reply({ workTree: REFS.workTree, entries: [], unsupported: null });
          case "git.refs":
            return reply(REFS);
          case "git.operation":
            return reply({ operation: null });
          case "run.list":
            return reply({ runs: [] });
          case "stream.cancel":
          case "stream.credit":
            return;
          default:
            return m.id === undefined
              ? undefined
              : send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

const startProject = vi.fn<NonNullable<KeymapNative["startProject"]>>(async () => {});
const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
  guardClose: () => () => {},
  // 프로젝트 스위처(`project.switcher`)는 프로젝트 창을 열 수 있을 때만 등록된다.
  openProjectWindow: async () => {},
  startProject,
};

let root: Root | undefined;
let theme: ThemeStore | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.calls = [];
  localStorage.clear();
  sessionStorage.clear();
  resetWindowGitStatus();
  window.history.replaceState(null, "", "/?window=project&project=p1");
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  theme = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function mount() {
  const element = document.createElement("div");
  document.body.append(element);
  theme = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: () => {},
  });
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <ThemeStoreProvider store={theme!}>
        <App kind="project" native={native} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
  await vi.waitFor(() => expect(button(TOOLBAR_ACTIONS.branch)).not.toBeNull());
}

const toolbar = () => document.querySelector<HTMLElement>('header [role="toolbar"]')!;
const button = (action: string) =>
  toolbar().querySelector<HTMLButtonElement>(`button[data-toolbar-action="${action}"]`);

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

/** 열린 Search Everywhere 의 고른 탭 이름. */
const searchTab = () =>
  document.querySelector('[data-popup] [role="tab"][aria-selected="true"]')?.textContent;

/**
 * 그 요소를 누르면 창이 끌리는가 — Tauri 2.12.3 `src/window/scripts/drag.js` 의 `isClickableElement` · `isDragRegion` 을 그대로 옮겼다.
 * Tauri 판을 올리면 그 판의 drag.js 와 다시 맞춘다(Cargo.lock 의 `tauri`). 누른 요소에서 위로 오르며 HTMLElement 만 본다: 손잡이 속성
 * 없는 클릭 가능 요소를 만나면 끌지 않고, 속성 없음은 계속 오르고, `false` 는 막고, `deep` 은 끌고, 값 없음 · `true` 는 그 요소를
 * 직접 누른 때만 끈다. 그 밖의 값은 계속 오른다.
 */
const CLICKABLE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY"]);
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "option",
]);

function isClickableElement(el: HTMLElement): boolean {
  return (
    CLICKABLE_TAGS.has(el.tagName) ||
    (el.hasAttribute("contenteditable") && el.getAttribute("contenteditable") !== "false") ||
    (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") ||
    INTERACTIVE_ROLES.has(el.getAttribute("role") ?? "")
  );
}

function dragsWindow(target: Element): boolean {
  // `e.composedPath()` 와 같은 차례(누른 요소부터 위로). 그림자 트리는 툴바에 없다.
  const path: Element[] = [];
  for (let el: Element | null = target; el; el = el.parentElement) path.push(el);
  for (const el of path) {
    if (!(el instanceof HTMLElement)) continue;
    const attr = el.getAttribute("data-tauri-drag-region");
    if (isClickableElement(el) && attr === null) return false;
    if (attr === null) continue;
    if (attr === "false") return false;
    if (attr === "deep") return true;
    if (attr === "" || attr === "true") return el === path[0];
  }
  return false;
}

it("lays out the toolbar of 10-ui 「S4. 프로젝트 창 (메인)」 in order, each button named after its action with its shortcut", async () => {
  await mount();
  const order = [
    ...toolbar().querySelectorAll<HTMLElement>("[data-toolbar-action], [data-toolbar-run]"),
  ].map((el) => el.dataset.toolbarAction ?? "run");
  expect(order).toEqual([
    TOOLBAR_ACTIONS.project,
    TOOLBAR_ACTIONS.branch,
    "run",
    TOOLBAR_ACTIONS.openWith,
  ]);
  expect(toolbar().getAttribute("aria-label")).toBe("툴바");
  expect(document.querySelector('[data-testid="toolbar-project"]')!.textContent).toBe("demo");
  expect(document.querySelector('[data-testid="toolbar-branch"]')!.textContent).toBe("main");
  // 실행 선택기 · 실행 · 디버그 · 중지는 툴바의 실행 자리에 그려진다(run/run-picker.tsx).
  expect(toolbar().querySelector("[data-toolbar-run] [data-testid=run-toolbar]")).not.toBeNull();

  // 툴팁은 공용 툴팁(ui/tooltip-dom.ts)이다 — 네이티브 `title` 은 걷어 둘이 함께 뜨지 않는다.
  const named = (action: string) => {
    const b = button(action)!;
    expect(b.hasAttribute("title"), action).toBe(false);
    return [b.getAttribute("aria-label"), tooltipOf(b)];
  };
  // 글을 보이는 단추는 그 글이 접근 이름에 든다(WCAG 2.5.3 — 리뷰 R1): 「<액션 이름>: <보이는 글>」.
  expect(named(TOOLBAR_ACTIONS.project)).toEqual([
    "프로젝트 전환: demo",
    "프로젝트 전환: demo (⇧⌘P)",
  ]);
  expect(named(TOOLBAR_ACTIONS.branch)).toEqual(["브랜치…: main", "브랜치…: main (⌃⇧B)"]);
  for (const action of [TOOLBAR_ACTIONS.project, TOOLBAR_ACTIONS.branch]) {
    const b = button(action)!;
    const shown = b.querySelector("span")!.textContent!;
    expect(b.getAttribute("aria-label"), action).toContain(shown);
  }
  // 긴 프로젝트 이름은 줄여 보인다(브랜치와 같은 꼴 — 리뷰 R3). 전체 이름은 툴팁 · 접근 이름에 있다.
  expect(document.querySelector('[data-testid="toolbar-project"]')!.className).toMatch(
    /max-w-\[\d+px\] truncate/,
  );
  expect(named(TOOLBAR_ACTIONS.openWith)).toEqual(["다음에서 열기…", "다음에서 열기… (⌥F1)"]);
});

it("runs the project switcher, branch popup and open-with actions from its buttons", async () => {
  await mount();

  await click(button(TOOLBAR_ACTIONS.project)!);
  expect(searchTab()).toBe("프로젝트");
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await settle();

  await click(button(TOOLBAR_ACTIONS.branch)!);
  expect(document.querySelector('[data-git-popup="branches"]')).not.toBeNull();
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await settle();
  expect(document.querySelector('[data-git-popup="branches"]')).toBeNull();

  await click(button(TOOLBAR_ACTIONS.openWith)!);
  expect(document.querySelector('[data-popup="다음에서 열기"]')).not.toBeNull();
});

it("enters the toolbar with one Tab and moves between its buttons, the run buttons included, with ← / →", async () => {
  // WAI-ARIA toolbar 꼴(19-v1-plan V1-45, 툴바 리뷰 R2) — 키 규칙은 ui/toolbar-keys.test.ts, 실제 키는 perf/focus-check.
  await mount();
  expectRovingToolbar(toolbar());
  const runButtons = [
    ...toolbar().querySelectorAll<HTMLButtonElement>("[data-toolbar-run] button"),
  ];
  expect(runButtons.length).toBeGreaterThan(0);
  for (const b of runButtons)
    expect(b.tabIndex, b.outerHTML).toBe(b === document.activeElement ? 0 : -1);
});

it("puts the project tab strip on the first row and the toolbar below it", async () => {
  await mount();
  const rows = [...document.querySelectorAll("header")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.hasAttribute("data-tab-strip")).toBe(true);
  expect(rows[0]!.previousElementSibling).toBeNull();
  expect(rows[1]!.contains(toolbar())).toBe(true);
  expect(rows[1]!.parentElement).toBe(rows[0]!.parentElement);
});

it("has no search field, and still opens Search Everywhere with its shortcut", async () => {
  await mount();
  expect(toolbar().textContent).not.toContain("검색");
  const shift = (type: string) =>
    act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent(type, {
          code: "ShiftLeft",
          key: "Shift",
          shiftKey: type === "keydown",
          bubbles: true,
        }),
      ),
    );
  for (let i = 0; i < 2; i++) {
    await shift("keydown");
    await shift("keyup");
  }
  await settle();
  expect(searchTab()).toBe("전체");
});

it("offers New Project and Open Folder under the project list, and never picks them first", async () => {
  await mount();
  await click(button(TOOLBAR_ACTIONS.project)!);
  const items = () => [...document.querySelectorAll<HTMLElement>("[cmdk-item]")];
  expect(
    items()
      .slice(-2)
      .map((i) => i.textContent),
  ).toEqual(["새 프로젝트…", "폴더 열기…"]);
  const picked = items().find((i) => i.dataset.selected === "true")!;
  expect(picked.dataset.value).toMatch(/^project:/);
  await click(items().at(-1)!);
  expect(startProject.mock.calls).toEqual([["folder"]]);
  expect(searchTab()).toBeUndefined();

  await click(button(TOOLBAR_ACTIONS.project)!);
  await click(items().at(-2)!);
  expect(startProject.mock.calls.at(-1)).toEqual(["new"]);
});

it("drags the window from the toolbar's empty space but not from its buttons", async () => {
  await mount();
  const header = document.querySelector<HTMLElement>("header.titlebar")!;
  expect(header.hasAttribute("data-toolbar")).toBe(true);
  expect(dragsWindow(header)).toBe(true);
  expect(dragsWindow(toolbar())).toBe(true);
  // 묶음 사이 빈자리(툴바의 자식 묶음)도 손잡이다.
  for (const group of toolbar().children) expect(dragsWindow(group as HTMLElement)).toBe(true);

  const buttons = [...header.querySelectorAll<HTMLElement>("button")];
  expect(buttons.length).toBeGreaterThanOrEqual(7);
  for (const b of buttons) {
    expect(dragsWindow(b), b.outerHTML).toBe(false);
    for (const inner of b.querySelectorAll<HTMLElement>("*"))
      expect(dragsWindow(inner), inner.outerHTML).toBe(false);
  }
});

it("keeps the status bar to the 10-ui 「S4. 프로젝트 창 (메인)」 list: no theme, appearance or open-with, the connection as `local`", async () => {
  // 10-ui 「S4. 프로젝트 창 (메인)」 의 「상태바」 행의 항목 목록과 같은 자리 표. 알림은 오른쪽 바 배지다(V1-41).
  expect(Object.keys(STATUS_SLOTS)).toEqual([
    "branch",
    "fileWindow",
    "host",
    "mcp",
    "waiting",
    "trust",
    "fileWatch",
    "runtime",
    "db",
    "problems",
    "lsp",
    "run",
    "debugElsewhere",
    "forwards",
    "gitSend",
    "tasks",
    "cursor",
    "lineEnding",
    "encoding",
    "language",
  ]);

  await mount();
  const footer = document.querySelector<HTMLElement>("footer[aria-label]")!;
  const ids = [...footer.querySelectorAll<HTMLElement>("[data-status-item]")].map(
    (el) => el.dataset.statusItem,
  );
  for (const gone of ["theme", "appearance", "openWith"]) expect(ids).not.toContain(gone);
  expect(footer.querySelector("[data-testid^=theme-]")).toBeNull();
  expect(
    footer.querySelector('[data-toolbar-action], button[aria-label="다음에서 열기…"]'),
  ).toBeNull();
  // 상태바 글자는 12px(V1-40 — 11px 에서).
  expect(footer.className).toContain("text-ui-sm");

  const hostItem = footer.querySelector<HTMLElement>('[data-testid="status-host"]')!;
  expect(hostItem.textContent).toBe("local");
  expect(hostItem.title).toBe("local · v1.2.3 · macos/aarch64");
});

it("still switches the theme through its actions once the status bar switcher is gone", async () => {
  await mount();
  // 액션 찾기(⌘⇧A)에 테마 액션이 있고, 고르면 테마가 바뀐다.
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyA",
        key: "a",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    ),
  );
  await settle();
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "테마");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const items = [...document.querySelectorAll<HTMLElement>("[cmdk-item]")];
  const dark = items.find((e) => e.textContent?.includes("다크"));
  expect(dark, items.map((e) => e.textContent).join("\n")).toBeDefined();
  await click(dark!);
  expect(theme!.getState().preference).toBe("dark");
});
