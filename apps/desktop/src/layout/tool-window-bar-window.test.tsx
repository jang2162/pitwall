// @vitest-environment happy-dom
// 툴 윈도우 바(10-ui 「S4. 프로젝트 창 (메인)」, V1-41)와 빈 에디터 영역(10-ui 「빈 상태 · 오류 상태」, V1-42)을 프로젝트 창(App kind="project")에서 본다: 왼쪽 바 아래 묶음의
// 하단 툴 윈도우 단추가 그 창을 띄우는 것, 단추의 열림 표시가 dock 상태 · 레이아웃 프리셋 · 다시 연 창의 저장본을 따르는 것,
// 탭이 없는 가운데에 시작 액션이 단축키와 함께 보이는 것. 가짜 Host 는 layout-preset-window.test.tsx 의 것과 같다.

import type {
  ConfigView,
  FsRead,
  FsStat,
  HostInfo,
  KeymapFile,
  LangDetectResult,
  Project,
  ProjectTrust,
} from "@pitwall/rpc-client";
import type { DockviewApi } from "dockview-react";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import type { KeymapNative } from "../keymap/native";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { EDITOR_AREA_GROUP } from "./dock-groups";
import {
  collapseDock,
  type Dock,
  DOCKS,
  dockGroup,
  isDockOpen,
  moveToolWindow,
  toolWindowPlace,
} from "./project-layout";
import { barDrag } from "./tool-window-bar-drag";
import { projectOpenInbox } from "../project-open";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { act, endTest, it } from "../test-support/ended-test";
import { openDocks } from "../test-support/open-docks";
import { tooltipOf } from "../test-support/tooltip";
import { menuClosed } from "../test-support/menu";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** 프로젝트 id → 저장된 프로젝트 상태(`$DATA/projects/<id>/state.json`). */
  states: new Map<string, unknown>(),
  /** 있으면 `fs.list` 가 이것이 풀린 뒤에 답한다. */
  listGate: undefined as Promise<void> | undefined,
  /** 사용자 `$CONFIG/keymap.toml`(설정 계층이 JSON 으로 바꾼 값). 없으면 파일이 없다. */
  keymap: undefined as unknown,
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
        const fail = (message: string) =>
          send({ id: m.id, error: { code: -32005, message, data: null } });
        const path = (m.params as { path?: string } | undefined)?.path ?? "";
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({
              snapshot: {
                files:
                  host.keymap === undefined
                    ? []
                    : [{ id: "keymap", value: host.keymap as never, layers: [] }],
                notices: [],
              },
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
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "task.list":
            return reply([]);
          case "project.get":
            return reply({
              id: "p1",
              name: "demo",
              host: "local",
              roots: ["/work/demo"],
              favorite: false,
              tags: [],
              configMode: "repository",
              slug: "demo",
              createdAt: 1,
              openedAt: null,
            } satisfies Project);
          case "project.trust":
            return reply({
              projectId: "p1",
              ownerId: "p1",
              state: "trusted",
            } satisfies ProjectTrust);
          case "project.storage":
            return reply({ kind: "ok", path: "/data/state.db" });
          case "project.state.get": {
            const { projectId } = m.params as { projectId: string };
            return reply({ state: host.states.get(projectId) ?? null, problem: null });
          }
          case "project.state.set": {
            const { projectId, state } = m.params as { projectId: string; state: unknown };
            host.states.set(projectId, structuredClone(state));
            return reply(null);
          }
          case "project.claimTrustPrompt":
            return reply(false);
          case "fs.list":
            // 읽는 동안 트리가 없다.
            return void (host.listGate ?? Promise.resolve()).then(() =>
              reply({
                path,
                entries: [
                  {
                    name: "README.md",
                    kind: "file",
                    target: null,
                    outside: false,
                    size: 1,
                    mtimeMs: 1,
                    ignored: false,
                  },
                ],
              }),
            );
          case "fs.stat":
            if (!host.files.has(path)) return fail(`not found: ${path}`);
            return reply({
              path,
              kind: "file",
              target: null,
              size: host.files.get(path)!.length,
              mtimeMs: 1,
              readonly: false,
              sizeClass: "editable",
            } satisfies FsStat);
          case "fs.read":
            if (!host.files.has(path)) return fail(`not found: ${path}`);
            return reply({
              path,
              size: host.files.get(path)!.length,
              mtimeMs: 1,
              offset: 0,
              eof: true,
              version: `1:${host.files.get(path)}`,
              content: { kind: "text", text: host.files.get(path)! },
              judgment: {
                binary: false,
                encoding: "UTF-8",
                lossy: false,
                bom: null,
                lineEnding: "lf",
                longLines: false,
                sizeClass: "editable",
                editable: true,
                highlight: true,
              },
            } satisfies FsRead);
          case "lang.detect": {
            const { files } = m.params as { files: { path: string }[] };
            return reply({
              files: files.map(() => ({
                language: null,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            } satisfies LangDetectResult);
          }
          case "events.subscribe":
            return reply({ subscriptionId: next++ });
          case "events.unsubscribe":
            return reply(null);
          default:
            return send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

let closeGuard: (() => Promise<boolean>) | undefined;
const native = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
  guardClose: (shouldClose: () => Promise<boolean>) => {
    closeGuard = shouldClose;
    return () => {
      if (closeGuard === shouldClose) closeGuard = undefined;
    };
  },
} satisfies KeymapNative;

let root: Root | undefined;
let dock: DockviewApi | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  host.files = new Map();
  host.states = new Map();
  host.keymap = undefined;
  host.listGate = undefined;
  activeWorktreeStore.setState({ top: undefined });
  localStorage.clear();
});

afterEach(async () => {
  await endTest();
  // 바 끌기는 모듈 상태다 — 끄는 도중 실패한 시험이 남긴 끌기가 다음 시험으로 새지 않게 푼다(blur 는 남은 끌기를 끝낸다).
  window.dispatchEvent(new Event("blur"));
  act(() => root?.unmount());
  root = undefined;
  dock = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

/** 구조 · 실행 · 알림 칸도 연다. `asSaved` 면 앱이 연 그대로 둔다. */
async function mount({ asSaved = false } = {}) {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "800px";
  document.body.append(element);
  const store = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: () => {},
  });
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <StrictMode>
        <ThemeStoreProvider store={store}>
          <App kind="project" native={native} onDockApi={(api) => (dock = api)} />
        </ThemeStoreProvider>
      </StrictMode>,
    ),
  );
  await settle();
  if (asSaved) return;
  await act(async () => openDocks(dock!));
  await settle();
}

/** 창을 닫았다 다시 연다(닫기 확인이 프로젝트 상태를 마저 쓴다 — 앱 종료와 같은 길). */
async function restart() {
  expect(await closeGuard!()).toBe(true);
  act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  await mount({ asSaved: true });
}

/** 한글 입력 상태의 ⌃⌥ 숫자(레이아웃 프리셋, layout-preset-window.test.tsx 와 같다). */
async function pressPreset(digit: 1 | 2 | 3) {
  const init = {
    code: `Digit${digit}`,
    key: "Process",
    keyCode: 229,
    ctrlKey: true,
    altKey: true,
    isComposing: false,
  };
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
    document.body.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  });
  await settle();
}

const bar = (side: "left" | "right") =>
  document.querySelector<HTMLElement>(
    `nav[aria-label="${side === "left" ? "왼쪽 툴 윈도우" : "오른쪽 툴 윈도우"}"]`,
  )!;
const bottomGroup = () =>
  bar("left").querySelector<HTMLElement>('[role="group"][aria-label="하단 툴 윈도우"]')!;
/** 바 묶음 — 칸마다 하나(왼쪽 바: 왼쪽 위 · 왼쪽 아래 · 바 끝의 하단, 오른쪽 바: 오른쪽 위 · 오른쪽 아래). 없으면 `null`. */
const group = (dock: Dock) =>
  document.querySelector<HTMLElement>(`[data-tool-window-drop="${dock}"]`)!;
const labels = (buttons: Iterable<Element>) =>
  [...buttons].map((b) => b.getAttribute("aria-label"));
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-tool-window-button="${id}"]`)!;
/** 열림 표시가 켜진 단추(툴 윈도우 id). */
const pressed = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-tool-window-button][aria-pressed="true"]',
    ),
  ].map((b) => b.dataset.toolWindowButton);

/** 가운데 줄 안, 에디터 영역 오른쪽에 새 에디터 그룹을 만든다(쪼갠 에디터 그룹과 같은 자리). */
const newCentreGroup = () =>
  dock!.addGroup({ referenceGroup: EDITOR_AREA_GROUP, direction: "right" });

async function click(id: string) {
  await act(async () => button(id).click());
  await settle();
}

function bottomDock() {
  return {
    active: dockGroup(dock!, "bottom")!.activePanel?.id,
    collapsed: !isDockOpen(dock!, "bottom"),
  };
}

const collapsed = (name: Dock) => !isDockOpen(dock!, name);

it("puts the bottom tool windows under a separator at the end of the left bar, each opening its tool window", async () => {
  await mount();
  const top = [...group("leftTop").querySelectorAll(":scope > button")];
  expect(labels(top)).toEqual(["프로젝트", "커밋", "DB 탐색기", "흐름"]);
  // 왼쪽 아래 칸의 묶음은 왼쪽 위 묶음 바로 아래, 구분선 아래에 있다.
  const lower = bar("left").querySelector<HTMLElement>(
    '[role="group"][aria-label="왼쪽 아래 툴 윈도우"]',
  )!;
  expect(lower).toBe(group("leftBottom"));
  expect(labels(lower.querySelectorAll("button"))).toEqual(["구조"]);
  expect(lower.className).toContain("border-t");
  expect(lower.previousElementSibling).toBe(group("leftTop"));
  expect(labels(bottomGroup().querySelectorAll("button"))).toEqual([
    "실행",
    "디버그",
    "문제",
    "터미널",
    "Git",
    "검색 결과",
  ]);
  // 하단 묶음이 빈자리 뒤 바 끝에 있고 위에 구분선이 있다.
  expect(bar("left").lastElementChild).toBe(bottomGroup());
  expect(bottomGroup().previousElementSibling!.className).toContain("flex-1");
  expect(bottomGroup().className).toContain("border-t");
  expect(pressed()).toEqual(["project", "structure", "run", "notifications"]);

  // 같은 dock 의 뒤 탭.
  await click("terminal");
  expect(bottomDock()).toEqual({ active: "terminal", collapsed: false });
  expect(pressed()).toEqual(["project", "structure", "terminal", "notifications"]);

  // 접힌 칸은 편다.
  await act(async () => collapseDock(dock!, "bottom"));
  await settle();
  expect(pressed()).toEqual(["project", "structure", "notifications"]);
  await click("problems");
  expect(bottomDock()).toEqual({ active: "problems", collapsed: false });
  expect(pressed()).toEqual(["project", "structure", "problems", "notifications"]);

  // 보이는 것을 다시 누르면 그 dock 을 접는다(10-ui 「공통」 의 「툴 윈도우 아이콘 클릭 — 열기/닫기 토글」). 한 번 더 누르면 편다.
  await click("problems");
  expect(bottomDock()).toEqual({ active: "problems", collapsed: true });
  expect(button("problems").getAttribute("aria-pressed")).toBe("false");
  expect(pressed()).toEqual(["project", "structure", "notifications"]);
  await click("problems");
  expect(bottomDock()).toEqual({ active: "problems", collapsed: false });
  expect(button("problems").getAttribute("aria-pressed")).toBe("true");

  // 숨긴(닫은) 것은 숨길 때 있던 곳에 다시 연다.
  await act(async () => dock!.getPanel("git")!.api.close());
  await settle();
  expect(dock!.getPanel("git")).toBeUndefined();
  await click("git");
  expect(bottomDock()).toEqual({ active: "git", collapsed: false });
  expect(pressed()).toEqual(["project", "structure", "git", "notifications"]);

  // 검색 결과는 제 아이콘이 있다(자리 아이콘인 폴더 트리가 아니다).
  const icon = (id: string) => button(id).querySelector("svg")!.getAttribute("class");
  expect(icon("searchResults")).not.toBe(icon("project"));
});

it("opens a new project with the project tool window alone, and the others from their buttons", async () => {
  await mount({ asSaved: true });
  expect(pressed()).toEqual(["project"]);
  for (const id of ["structure", "run", "notifications"]) await click(id);
  expect(pressed()).toEqual(["project", "structure", "run", "notifications"]);
});

it("names each bar button in a tooltip with the shortcut that opens its tool window", async () => {
  await mount();
  const project = document.querySelector<HTMLElement>('[data-tool-window-button="project"]')!;
  expect(project.hasAttribute("title")).toBe(false);
  expect(tooltipOf(project)).toBe("프로젝트 (⌘1)");
  expect(tooltipOf(document.querySelector('[data-tool-window-button="terminal"]')!)).toBe(
    "터미널 (⌥F12)",
  );
  // 단축키가 없는 툴 윈도우는 이름만.
  expect(tooltipOf(document.querySelector('[data-tool-window-button="searchResults"]')!)).toBe(
    "검색 결과",
  );
});

it("hides a tool window that is on screen even while the focus is in the editor, and shows it again", async () => {
  host.files = new Map([["/work/demo/src/lib.rs", "fn lib() {}\n"]]);
  await mount();
  await act(async () => projectOpenInbox.push({ file: "/work/demo/src/lib.rs" }));
  await settle();
  // 포커스가 든 패널은 에디터 탭이다 — 열기 액션(⌘1)이라면 이때 프로젝트 창을 접지 않고 앞으로 띄우기만 한다.
  expect((dock!.activePanel?.params as { path?: string } | undefined)?.path).toBe(
    "/work/demo/src/lib.rs",
  );
  expect(pressed()).toEqual(["project", "structure", "run", "notifications"]);

  // 왼쪽 위 칸만 접힌다 — 왼쪽 아래 칸(구조)은 그대로 보인다.
  await click("project");
  expect(collapsed("leftTop")).toBe(true);
  expect(collapsed("leftBottom")).toBe(false);
  expect(button("project").getAttribute("aria-pressed")).toBe("false");
  expect(pressed()).toEqual(["structure", "run", "notifications"]);

  await click("project");
  expect(collapsed("leftTop")).toBe(false);
  expect(button("project").getAttribute("aria-pressed")).toBe("true");

  // 오른쪽 바도 같다.
  await click("notifications");
  expect(collapsed("rightTop")).toBe(true);
  expect(button("notifications").getAttribute("aria-pressed")).toBe("false");
});

it("marks the tool windows a preset shows, and the ones a reopened window restores", async () => {
  await mount();
  await pressPreset(2);
  expect(pressed()).toEqual(["commit", "git"]);
  await restart();
  expect(pressed()).toEqual(["commit", "git"]);

  await pressPreset(3);
  expect(pressed()).toEqual(["database"]);

  // 가운데로 옮긴 툴 윈도우도 그 그룹의 앞 탭이면 켜지고, 다시 연 창에서도 그렇다.
  await act(async () => dock!.getPanel("terminal")!.api.moveTo({ group: newCentreGroup() }));
  await settle();
  expect(pressed()).toEqual(["database", "terminal"]);
  await restart();
  expect(pressed()).toEqual(["database", "terminal"]);
});

it("lists the start actions with their shortcuts in an editor area with no tabs", async () => {
  await mount();
  const empty = document.querySelector<HTMLElement>('[data-testid="editor-empty"]')!;
  const rows = [...empty.querySelectorAll("dt")].map((dt) => [
    dt.textContent,
    dt.nextElementSibling?.textContent,
  ]);
  expect(rows).toEqual([
    ["통합 검색", "⇧⇧"],
    ["파일로 이동", "⇧⌘O"],
    ["최근 파일", "⌘E"],
    ["액션 검색", "⇧⌘A"],
    ["프로젝트 툴 윈도우", "⌘1"],
    ["터미널 툴 윈도우", "⌥F12"],
  ]);
});

it("drops a start action whose key the user's keymap takes away", async () => {
  host.keymap = { schema: 1, unbind: [{ action: "search.recentFiles" }] };
  await mount();
  const empty = document.querySelector<HTMLElement>('[data-testid="editor-empty"]')!;
  expect([...empty.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
    "통합 검색",
    "파일로 이동",
    "액션 검색",
    "프로젝트 툴 윈도우",
    "터미널 툴 윈도우",
  ]);
});

it("hides a tool window moved to the centre from its bar button, and brings it back there", async () => {
  await mount();
  await act(async () => dock!.getPanel("terminal")!.api.moveTo({ group: newCentreGroup() }));
  await settle();
  expect(button("terminal").getAttribute("aria-pressed")).toBe("true");

  await click("terminal");
  expect(dock!.getPanel("terminal")).toBeUndefined();
  expect(button("terminal").getAttribute("aria-pressed")).toBe("false");

  await click("terminal");
  const terminal = dock!.getPanel("terminal")!;
  expect(terminal.group.api.location.type).toBe("grid");
  expect(button("terminal").getAttribute("aria-pressed")).toBe("true");
});

// ── 툴 윈도우 머리(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46) ──

/** 툴 윈도우 포커스 뿌리. */
const focusRoot = (id: string) =>
  document.querySelector<HTMLElement>(`[data-tool-window="${id}"]`)!;
const header = (id: string) =>
  focusRoot(id).querySelector<HTMLElement>(`[data-tool-window-header="${id}"]`)!;
const options = (id: string) =>
  [...header(id).querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === "옵션",
  )!;
const hideButton = (id: string) =>
  [...header(id).querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === "숨기기",
  )!;
const moveItem = (target: string) =>
  document.querySelector<HTMLElement>(`[role="menuitemradio"][data-move-target="${target}"]`);
const place = (id: string) => toolWindowPlace(dock!, id);

async function openOptions(id: string) {
  await act(async () => options(id).click());
  await settle();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
}

async function pick(target: string) {
  await act(async () => moveItem(target)!.click());
  await menuClosed();
}

async function key(code: string, keyName = code, mods: Partial<KeyboardEventInit> = {}) {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        code,
        key: keyName,
        bubbles: true,
        cancelable: true,
        ...mods,
      }),
    );
    document.body.dispatchEvent(
      new KeyboardEvent("keyup", { code, key: keyName, bubbles: true, ...mods }),
    );
  });
  await settle();
}

it("shows the tool window name and its actions at the top of a dock, inside the focus root", async () => {
  await mount();
  for (const [id, name] of [
    ["project", "프로젝트"],
    ["run", "실행"],
    ["notifications", "알림"],
  ] as const) {
    expect(focusRoot(id).firstElementChild).toBe(header(id));
    expect(header(id).textContent).toContain(name);
    expect(options(id)).toBeDefined();
    expect(hideButton(id)).toBeDefined();
  }
});

it("the hide button folds the dock like the bar button, and hides a tool window in the centre", async () => {
  await mount();
  await act(async () => hideButton("project").click());
  await settle();
  expect(collapsed("leftTop")).toBe(true);
  expect(button("project").getAttribute("aria-pressed")).toBe("false");

  await act(async () => moveToolWindow(dock!, "terminal", "centre"));
  await settle();
  await act(async () => hideButton("terminal").click());
  await settle();
  expect(dock!.getPanel("terminal")).toBeUndefined();
  expect(button("terminal").getAttribute("aria-pressed")).toBe("false");
});

it("moves a tool window to the centre from the header menu, and back to a dock from there", async () => {
  await mount();
  await openOptions("project");
  await pick("centre");
  expect(place("project")).toBe("centre");
  // 가운데에서도 머리가 그 툴 윈도우 위에 있다 — 거기서 dock 으로 돌아가는 길이다.
  expect(header("project")).not.toBeNull();
  // 보이던 툴 윈도우가 떠난 칸은 접힌다.
  expect(collapsed("leftTop")).toBe(true);

  await openOptions("project");
  await pick("rightBottom");
  expect(place("project")).toBe("rightBottom");
  // 오른쪽 쪽의 두 칸이 다 보인다(위/아래로 높이를 나눈다).
  expect(collapsed("rightBottom")).toBe(false);
  expect(collapsed("rightTop")).toBe(false);

  await openOptions("project");
  await pick("floating");
  expect(place("project")).toBe("floating");

  await openOptions("project");
  await pick("leftBottom");
  expect(place("project")).toBe("leftBottom");
  expect(button("project").getAttribute("aria-pressed")).toBe("true");
  expect(group("leftBottom").querySelector('[data-tool-window-button="project"]')).not.toBeNull();
});

it("marks the current place in the move menu and does not offer it", async () => {
  await mount();
  await openOptions("run");
  expect(moveItem("bottom")!.getAttribute("aria-checked")).toBe("true");
  expect(moveItem("bottom")!.hasAttribute("data-disabled")).toBe(true);
  for (const other of ["leftTop", "leftBottom", "rightTop", "rightBottom", "centre", "floating"]) {
    expect(moveItem(other)!.getAttribute("aria-checked")).toBe("false");
    expect(moveItem(other)!.hasAttribute("data-disabled")).toBe(false);
  }
  expect(document.querySelector('[role="menu"]')!.textContent).toContain("이동");
});

it("reaches the move menu with the keyboard and returns the focus to it on Escape", async () => {
  await mount();
  // 뿌리 다음 Tab 자리는 머리의 ⋮ 다(머리가 뿌리 안 맨 위).
  const tabbable = focusRoot("run").querySelector<HTMLElement>(
    'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  );
  expect(tabbable).toBe(options("run"));

  await act(async () => options("run").focus());
  await key("Enter");
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  // 키로 연 메뉴는 첫 항목(지금 곳 「하단」 은 꺼져 건너뛴다)에 포커스를 둔다.
  await vi.waitFor(() => expect(document.activeElement).toBe(moveItem("leftTop")));
  await key("ArrowDown");
  expect(document.activeElement).toBe(moveItem("leftBottom"));
  await key("Escape");
  await menuClosed();
  expect(document.activeElement).toBe(options("run"));
  expect(place("run")).toBe("bottom");

  await key("Enter");
  await key("ArrowDown");
  await key("Enter");
  await menuClosed();
  expect(place("run")).toBe("leftBottom");
  expect(document.activeElement).toBe(options("run"));
});

it("the focus root a shortcut focuses is the one that wraps the header", async () => {
  // 목록이 없는 툴 윈도우는 뿌리가 포커스를 받는다(layout/tool-window-focus.ts) — 안쪽 링이 뿌리를 두르므로 머리가 뿌리 안이어야 링이
  // 머리까지 두른다(링 자체는 perf/focus-check 가 헤드리스 WebKit 으로 본다).
  await mount();
  await click("notifications");
  await click("notifications");
  await key("F12");
  await vi.waitFor(() => expect(document.activeElement).toBe(focusRoot("notifications")));
  expect(focusRoot("notifications").contains(header("notifications"))).toBe(true);
});

const LIB = "/work/demo/src/lib.rs";
/** 프로젝트 창만 열린 채로 에디터에 포커스를 둔다. */
async function inEditor() {
  host.files = new Map([[LIB, "fn lib() {}\n"]]);
  await mount({ asSaved: true });
  await act(async () => projectOpenInbox.push({ file: LIB }));
  await settle();
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
}
const editorFocused = () => document.activeElement?.closest(".cm-editor") != null;
const focusedIn = (id: string) => focusRoot(id)?.contains(document.activeElement) ?? false;
const command = (digit: string) => key(`Digit${digit}`, digit, { metaKey: true });

it("moves into the tool window a shortcut opens, and back to the editor when the same key closes it", async () => {
  await inEditor();
  await command("7");
  await vi.waitFor(() => expect(focusedIn("structure")).toBe(true));
  expect(button("structure").getAttribute("aria-pressed")).toBe("true");
  await command("7");
  expect(button("structure").getAttribute("aria-pressed")).toBe("false");
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
});

it("moves into the list of a tool window that is already on screen, and closes it only on the next press", async () => {
  await inEditor();
  expect(pressed()).toEqual(["project"]);
  await command("1");
  // 화살표와 글자를 받는 것은 뿌리가 아니라 목록이다.
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(focusRoot("project").querySelector("[role=tree]")),
  );
  expect(pressed()).toEqual(["project"]);
  await command("1");
  expect(pressed()).toEqual([]);
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
});

it("goes back to the editor with Esc and leaves the tool window open", async () => {
  await inEditor();
  await command("1");
  await vi.waitFor(() => expect(focusedIn("project")).toBe(true));
  await key("Escape");
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
  expect(pressed()).toEqual(["project"]);
});

it("moves on to the list when it is read after the tool window opened", async () => {
  let read!: () => void;
  host.listGate = new Promise((done) => (read = done));
  await inEditor();
  await command("1");
  await vi.waitFor(() => expect(focusedIn("project")).toBe(true));
  await act(async () => read());
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(focusRoot("project").querySelector("[role=tree]")),
  );
});

it("does not pull the focus back when the person left before the list was read", async () => {
  let read!: () => void;
  host.listGate = new Promise((done) => (read = done));
  await inEditor();
  await command("1");
  await vi.waitFor(() => expect(focusedIn("project")).toBe(true));
  await key("Escape");
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
  await act(async () => read());
  await settle();
  expect(editorFocused()).toBe(true);
});

it("returns to the editor when every tool window is hidden from inside one", async () => {
  await inEditor();
  await command("1");
  await vi.waitFor(() => expect(focusedIn("project")).toBe(true));
  await key("F12", "F12", { metaKey: true, shiftKey: true });
  expect(pressed()).toEqual([]);
  await vi.waitFor(() => expect(editorFocused()).toBe(true));
});

it("renders one focus root for each tool window", async () => {
  await mount();
  for (const id of [
    "project",
    "commit",
    "database",
    "flow",
    "structure",
    "run",
    "debug",
    "problems",
    "terminal",
    "git",
    "searchResults",
    "notifications",
    "agent",
  ]) {
    if (button(id).getAttribute("aria-pressed") !== "true") await click(id);
    expect(document.querySelectorAll(`[data-tool-window="${id}"]`)).toHaveLength(1);
    // 뿌리는 Tab 멈춤이 아니면서 스크립트 포커스(⌘1)를 받는다. happy-dom 은 tabindex 없는 div 에도 focus() 를 주므로 속성을 본다.
    expect(focusRoot(id).getAttribute("tabindex")).toBe("-1");
    expect(header(id)).not.toBeNull();
  }
});

// ── 바 단추의 자리와 끌기(10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴 윈도우 바」 · 「공통」 의 「툴 윈도우 아이콘 드래그」, V1-46) ──

/** 끄는 동안의 묶음 둘레(happy-dom 은 둘레를 셈하지 않는다). 왼쪽 바 위 · 아래 · 바 끝, 오른쪽 바 위 · 아래. */
const RECTS: Record<Dock, { left: number; top: number; width: number; height: number }> = {
  leftTop: { left: 0, top: 0, width: 32, height: 300 },
  leftBottom: { left: 0, top: 300, width: 32, height: 200 },
  bottom: { left: 0, top: 600, width: 32, height: 200 },
  rightTop: { left: 1248, top: 0, width: 32, height: 400 },
  rightBottom: { left: 1248, top: 400, width: 32, height: 400 },
};
const centreOf = (dock: keyof typeof RECTS) => ({
  x: RECTS[dock].left + RECTS[dock].width / 2,
  y: RECTS[dock].top + RECTS[dock].height / 2,
});

function stubGroupRects() {
  for (const dock of DOCKS) {
    const el = document.querySelector<HTMLElement>(`[data-tool-window-drop="${dock}"]`);
    if (!el) continue;
    const r = RECTS[dock];
    el.getBoundingClientRect = () =>
      ({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height }) as DOMRect;
  }
}

const pointer = (type: string, at: { x: number; y: number }) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: "mouse",
    clientX: at.x,
    clientY: at.y,
  });

/**
 * 단추를 끌어 `to` 묶음(또는 바 밖 `"outside"`)에 놓는다. 브라우저처럼 놓은 뒤 click 이 따라온다. `during` 은 끄는 동안(놓기 전)에
 * 부른다.
 */
async function dragButton(id: string, to: keyof typeof RECTS | "outside", during?: () => void) {
  const from = button(id);
  const start = { x: 16, y: 16 };
  const end = to === "outside" ? { x: 640, y: 400 } : centreOf(to);
  await act(async () => from.dispatchEvent(pointer("pointerdown", start)));
  // 끌기가 시작되면 빈 묶음이 놓을 자리로 나타난다 — 그 뒤에 둘레를 준다.
  await act(async () => document.dispatchEvent(pointer("pointermove", { x: 30, y: 30 })));
  stubGroupRects();
  await act(async () => document.dispatchEvent(pointer("pointermove", end)));
  during?.();
  await act(async () => {
    document.dispatchEvent(pointer("pointerup", end));
    from.click();
  });
  await settle();
}

it("puts the button in the group of the dock the tool window is in", async () => {
  await mount();
  await act(async () => moveToolWindow(dock!, "terminal", "rightTop"));
  await settle();
  expect(group("rightTop").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
  expect(group("bottom").querySelector('[data-tool-window-button="terminal"]')).toBeNull();
  // 묶음 안 차례는 PANELS 차례다.
  expect(labels(group("rightTop").querySelectorAll("button"))).toEqual([
    "터미널",
    "알림",
    "에이전트 활동",
  ]);

  // 가운데 · 떠 있는 창에 있거나 숨긴 동안은 마지막으로 속했던 dock 의 묶음에 남는다.
  await act(async () => moveToolWindow(dock!, "terminal", "centre"));
  await settle();
  expect(group("rightTop").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
  await click("terminal");
  expect(dock!.getPanel("terminal")).toBeUndefined();
  expect(group("rightTop").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
});

it("moves a tool window by dragging its button onto another group", async () => {
  await mount();
  let highlighted: string[] = [];
  await dragButton("terminal", "rightBottom", () => {
    // 끄는 동안 놓을 수 있는 묶음(지금 묶음 빼고, 빈 칸 포함)을 강조하고, 포인터 아래의 것은 테두리를 더한다.
    highlighted = DOCKS.filter((d) => group(d).className.includes("bg-ui-"));
    expect(group("rightBottom").className).toContain("ring-ui-accent");
    expect(group("rightTop").className).not.toContain("ring-ui-accent");
  });
  expect(highlighted).toEqual(["leftTop", "leftBottom", "rightTop", "rightBottom"]);
  expect(place("terminal")).toBe("rightBottom");
  expect(collapsed("rightBottom")).toBe(false);
  // 같은 쪽의 위 칸(알림)도 그대로 보인다.
  expect(collapsed("rightTop")).toBe(false);
  // 따라온 click 은 토글하지 않았다 — 옮긴 툴 윈도우가 보인다.
  expect(button("terminal").getAttribute("aria-pressed")).toBe("true");
  expect(group("rightBottom").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
  // 끄기가 끝나면 강조가 없다.
  expect(group("leftTop").className).not.toContain("bg-ui-hover");

  await dragButton("project", "bottom");
  expect(place("project")).toBe("bottom");
  expect(group("bottom").querySelector('[data-tool-window-button="project"]')).not.toBeNull();

  await dragButton("git", "leftBottom");
  expect(place("git")).toBe("leftBottom");
  expect(group("leftBottom").querySelector('[data-tool-window-button="git"]')).not.toBeNull();
});

it("does nothing when dropped on its own group or outside the bars, and the click after it does not toggle", async () => {
  await mount();
  const before = { pressed: pressed(), bottom: bottomDock() };
  await dragButton("run", "bottom");
  expect(place("run")).toBe("bottom");
  expect({ pressed: pressed(), bottom: bottomDock() }).toEqual(before);
  await dragButton("run", "outside");
  expect(place("run")).toBe("bottom");
  expect({ pressed: pressed(), bottom: bottomDock() }).toEqual(before);
  // 보이지 않는 툴 윈도우(아래 dock 의 뒤 탭)도 제 묶음에 놓으면 열리지 않는다 — 옮기기(`moveToolWindow`)는 제자리면 띄우므로
  // 놓는 쪽이 먼저 거른다.
  expect(button("terminal").getAttribute("aria-pressed")).toBe("false");
  await dragButton("terminal", "bottom");
  expect(button("terminal").getAttribute("aria-pressed")).toBe("false");
  expect({ pressed: pressed(), bottom: bottomDock() }).toEqual(before);
  // 끌지 않고 누르면 여전히 토글이다.
  await click("run");
  expect(bottomDock().collapsed).toBe(true);
});

it("cancels a drag on Escape", async () => {
  await mount();
  await dragButton("terminal", "rightTop", () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(place("terminal")).toBe("bottom");
  expect(button("terminal").getAttribute("aria-pressed")).toBe("false");
});

it("still toggles when the pointer moves less than the drag threshold before the release", async () => {
  await mount();
  expect(bottomDock().collapsed).toBe(false);
  const el = button("run");
  // 트랙패드로 누를 때의 흔들림(3 px) — 끌기가 아니라 누르기다.
  await act(async () => {
    el.dispatchEvent(pointer("pointerdown", { x: 16, y: 16 }));
    document.dispatchEvent(pointer("pointermove", { x: 18, y: 18 }));
    document.dispatchEvent(pointer("pointerup", { x: 18, y: 18 }));
    el.click();
  });
  await settle();
  expect(barDrag.getState().drag).toBeUndefined();
  expect(bottomDock().collapsed).toBe(true);
});

/** 단추를 끌어 `to` 묶음 위까지 옮기고 놓지 않는다. */
async function holdOver(id: string, to: keyof typeof RECTS) {
  await act(async () => button(id).dispatchEvent(pointer("pointerdown", { x: 16, y: 16 })));
  await act(async () => document.dispatchEvent(pointer("pointermove", { x: 30, y: 30 })));
  stubGroupRects();
  await act(async () => document.dispatchEvent(pointer("pointermove", centreOf(to))));
}

/** 단추를 끌지 않고 누른다 — 누르기 · 떼기 · click. */
async function pressAt(id: string, at: { x: number; y: number }) {
  const el = button(id);
  await act(async () => {
    el.dispatchEvent(pointer("pointerdown", at));
    document.dispatchEvent(pointer("pointerup", at));
    el.click();
  });
  await settle();
}

it("gives up a drag when the window loses focus, so a later release over a group moves nothing", async () => {
  await mount();
  await holdOver("terminal", "rightTop");
  expect(barDrag.getState().drag).toEqual({ id: "terminal", from: "bottom", over: "rightTop" });
  // 끄는 중 다른 앱으로 가 거기서 손을 뗐다 — 이 창에는 pointerup 이 오지 않는다.
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(barDrag.getState().drag).toBeUndefined();
  // 돌아와 오른쪽 묶음 위에서 떼는 사건이 와도 앞 끌기의 놓기가 아니다.
  await act(async () => document.dispatchEvent(pointer("pointerup", centreOf("rightTop"))));
  await settle();
  expect(place("terminal")).toBe("bottom");
  // 리뷰의 재현: 오른쪽 바의 알림 단추를 누르기만 한다.
  await pressAt("notifications", centreOf("rightTop"));
  expect(place("terminal")).toBe("bottom");
  expect(barDrag.getState().drag).toBeUndefined();
});

it("ends a drag when its button loses the pointer capture", async () => {
  await mount();
  await holdOver("terminal", "rightTop");
  expect(button("terminal").hasPointerCapture(1)).toBe(true);
  await act(async () =>
    button("terminal").dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 })),
  );
  expect(barDrag.getState().drag).toBeUndefined();
  await act(async () => document.dispatchEvent(pointer("pointerup", centreOf("rightTop"))));
  await settle();
  expect(place("terminal")).toBe("bottom");
});

it("a new press ends a drag that was left behind", async () => {
  await mount();
  await holdOver("terminal", "rightTop");
  // 앞 끌기가 놓기도 잡기 잃음도 받지 못한 채 다른 단추를 누른다.
  await pressAt("notifications", centreOf("rightTop"));
  expect(place("terminal")).toBe("bottom");
  expect(barDrag.getState().drag).toBeUndefined();
});

it("shows an empty group only while a button is dragged", async () => {
  await mount();
  await act(async () => {
    moveToolWindow(dock!, "notifications", "leftTop");
    moveToolWindow(dock!, "agent", "leftTop");
  });
  await settle();
  // 오른쪽 묶음은 비어 그리지 않는다. 바는 그대로 있다 — 끌기를 시작해도 바가 새로 생겨 가운데 영역 폭이 바뀌지 않는다(리뷰 Q1).
  // 비게 된 오른쪽 칸은 접혀 화면에서 사라진다.
  expect(group("rightTop")).toBeNull();
  expect(group("rightBottom")).toBeNull();
  const rightBar = bar("right");
  expect(rightBar).not.toBeNull();
  expect(rightBar!.className).toContain("w-[var(--app-size-rail)]");
  expect(collapsed("rightTop")).toBe(true);
  expect(collapsed("rightBottom")).toBe(true);

  let shown: Dock[] = [];
  let barDuring: Element | null = null;
  await dragButton("terminal", "rightTop", () => {
    shown = DOCKS.filter((d) => group(d) !== null);
    barDuring = bar("right");
  });
  expect(shown).toEqual(DOCKS);
  expect(barDuring).toBe(rightBar);
  expect(place("terminal")).toBe("rightTop");
  expect(group("rightTop")).not.toBeNull();
  expect(group("rightBottom")).toBeNull();

  await dragButton("terminal", "bottom");
  expect(group("rightTop")).toBeNull();
  expect(bar("right")).toBe(rightBar);
});

it("keeps the moved button group after a restart", async () => {
  await mount();
  await dragButton("terminal", "rightBottom");
  await act(async () => moveToolWindow(dock!, "terminal", "centre"));
  await settle();
  await restart();
  expect(place("terminal")).toBe("centre");
  expect(group("rightBottom").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();

  // 프리셋은 원래 자리로 되돌리고 단추도 원래 묶음으로 간다.
  await pressPreset(1);
  expect(place("terminal")).toBe("bottom");
  expect(group("bottom").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
  await restart();
  expect(group("bottom").querySelector('[data-tool-window-button="terminal"]')).not.toBeNull();
});
