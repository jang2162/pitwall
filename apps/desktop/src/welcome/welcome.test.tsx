// @vitest-environment happy-dom
// 웰컴 창(App kind="welcome")을 가짜 Host · 가짜 네이티브(native.ts)에 붙여 S1 → S2 → S3 흐름을 키 · 클릭으로 돌린다.
// 앱(main.tsx)처럼 StrictMode 로 렌더한다 — effect 를 붙였다 떼고 다시 붙여도 흐름이 깨지지 않아야 한다.
// 프로젝트 창 열기 · 보류 요청은 M0-10 이 만드는 Tauri 명령이라 여기서는 네이티브 어댑터를 가짜로 바꿔 부른 인자만 본다.

import type {
  ConfigView,
  CreateProjectParams,
  HostInfo,
  McpSessionInfo,
  KeymapFile,
  OpenWithList,
  OpenWithOutcome,
  OpenWithRunParams,
  Project,
  ProjectBundle,
  Resolution,
  RootCandidate,
  StorageStatus,
} from "@pitwall/rpc-client";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import type { KeymapNative } from "../keymap/native";
import { showEverything } from "../test-support/on-screen";
import { fakeTabsNative } from "../test-support/tabs";
import { expectRovingToolbar } from "../test-support/toolbar";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import type { DragDropEvent, FindProjectRequest, ProjectStart, WelcomeNative } from "./native";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  projects: [] as Project[],
  /** `bundle.list` 의 답 — 다른 머신과 묶인 묶음만 두면 된다(암묵 묶음은 표지가 없다). */
  bundles: [] as ProjectBundle[],
  /** `git.projectBranches` 의 답(프로젝트 id → 브랜치, 분리된 HEAD 면 null). */
  branches: {} as Record<string, string | null>,
  /** reftable 저장소인 프로젝트 — `git.projectBranches` 가 브랜치 대신 `unsupported` 로 답한다. */
  reftable: [] as string[],
  storage: { kind: "ok", path: "/d/state.db" } as StorageStatus,
  candidates: [] as RootCandidate[],
  resolve: (_path: string): Resolution | null => null,
  /** 쓰기(만들기 · 지우기)를 STORAGE_UNAVAILABLE 로 거절하고 저장소를 이 상태로 바꾼다. */
  failWrites: undefined as StorageStatus | undefined,
  calls: [] as { method: string; params: unknown }[],
  /** 답하지 않는 메서드. */
  silent: undefined as string | undefined,
  emitHostEvent: (_topic: string) => {},
  /** `i18n.get` 이 고른 언어. 시험은 기본으로 한국어에 고정한다(브라우저 언어에 기대지 않는다). */
  locale: "ko",
  mcpSessions: [] as McpSessionInfo[],
  openWithList: { tools: [], default: { kind: "unset" } } as OpenWithList,
  /** `null` 이면 invalid params 오류로 답한다. */
  openWithRun: (_params: OpenWithRunParams): OpenWithOutcome | null => ({
    kind: "noDefault",
    configured: null,
  }),
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      const subs = new Map<number, { projectId?: string; topics: string[] }>();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const fail = (message: string) => send({ id: m.id, error: { code: -32602, message } });
        host.calls.push({ method: m.method, params: m.params });
        if (host.failWrites && (m.method === "project.delete" || m.method === "project.create")) {
          host.storage = host.failWrites;
          return send({
            id: m.id,
            error: { code: -32003, message: "storage unavailable", data: "locked" },
          });
        }
        if (m.method === host.silent) return;
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState(host.locale));
          case "i18n.setLanguage":
            host.locale = (m.params as { language: string }).language;
            return reply(null);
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
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "events.subscribe": {
            const id = next++;
            subs.set(id, m.params);
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
          case "mcp.sessions":
            return reply(host.mcpSessions);
          case "project.list":
            return reply([...host.projects].sort((a, b) => a.name.localeCompare(b.name)));
          case "bundle.list":
            return reply(host.bundles);
          case "git.projectBranches":
            return reply({
              projects: host.projects.map((p) => ({
                projectId: p.id,
                branch: host.branches[p.id] ?? null,
                unsupported: host.reftable.includes(p.id) ? "reftable" : null,
              })),
            });
          case "git.overview": {
            const { projectId } = m.params as { projectId: string };
            const name = host.branches[projectId];
            return reply({
              head: name ? { kind: "branch", name, commit: null } : null,
              changes: null,
              ahead: null,
              countedAt: null,
              unsupported: host.reftable.includes(projectId) ? "reftable" : null,
            });
          }
          case "project.storage":
            return reply(host.storage);
          case "openWith.list":
            return reply(host.openWithList);
          case "openWith.run": {
            const outcome = host.openWithRun(m.params as OpenWithRunParams);
            return outcome === null ? fail("unknown project") : reply(outcome);
          }
          case "project.candidates":
            return reply(host.candidates);
          case "project.resolve":
            return reply(host.resolve((m.params as { path: string }).path));
          case "project.delete": {
            const { id } = m.params as { id: string };
            host.projects = host.projects.filter((p) => p.id !== id);
            return reply(null);
          }
          case "project.create": {
            const p = m.params as CreateProjectParams;
            if (host.projects.some((x) => x.roots[0] === p.root))
              return fail("already a project root");
            const created = project(`n${host.projects.length}`, p.name ?? "?", p.root);
            host.projects.push(created);
            return reply(created);
          }
        }
      });
      host.emitHostEvent = (topic) => {
        for (const [subscriptionId, s] of subs) {
          if (s.projectId !== undefined || !s.topics.includes(topic)) continue;
          send({
            method: "events.event",
            params: { subscriptionId, projectId: null, topic, payload: {} },
          });
        }
      };
      return { transport: client, close: async () => {} };
    },
  };
});

function project(id: string, name: string, root: string, extra: Partial<Project> = {}): Project {
  return {
    id,
    name,
    host: "local",
    roots: [root],
    favorite: false,
    tags: [],
    configMode: "repository",
    slug: name,
    createdAt: 1,
    openedAt: null,
    ...extra,
  };
}

let menuListener: ((action: string) => void) | undefined;
const keymapNative = {
  syncMenu: async () => {},
  onMenuAction: (listener: (action: string) => void) => {
    menuListener = listener;
    return () => {
      if (menuListener === listener) menuListener = undefined;
    };
  },
  openSettings: vi.fn<KeymapNative["openSettings"]>(async () => {}),
  closeWindow: vi.fn<KeymapNative["closeWindow"]>(async () => {}),
} satisfies KeymapNative;

let pending: FindProjectRequest | null = null;
let findListener: (() => void) | undefined;
let startListener: ((start: ProjectStart) => void) | undefined;
let dropListener: ((e: DragDropEvent) => void) | undefined;
let pickedFolder: string | null = null;
let pathKinds: Record<string, "file" | "dir" | "missing"> = {};
const native = {
  openProjectWindow: vi.fn<WelcomeNative["openProjectWindow"]>(async () => {}),
  openProjectBeside: vi.fn<WelcomeNative["openProjectBeside"]>(async () => {}),
  openFileWindow: vi.fn<WelcomeNative["openFileWindow"]>(async () => {}),
  takePendingFindProject: vi.fn<WelcomeNative["takePendingFindProject"]>(async () => {
    const taken = pending;
    pending = null;
    return taken;
  }),
  onFindProjectRequested: vi.fn<WelcomeNative["onFindProjectRequested"]>((l) => {
    findListener = l;
    return () => (findListener = undefined);
  }),
  onProjectStart: vi.fn<NonNullable<WelcomeNative["onProjectStart"]>>((l) => {
    startListener = l;
    return () => (startListener = undefined);
  }),
  pickFolder: vi.fn<WelcomeNative["pickFolder"]>(async () => pickedFolder),
  reveal: vi.fn<WelcomeNative["reveal"]>(async () => {}),
  onDragDrop: vi.fn<WelcomeNative["onDragDrop"]>((l) => {
    dropListener = l;
    return () => (dropListener = undefined);
  }),
  pathKind: vi.fn<WelcomeNative["pathKind"]>(async (path) => pathKinds[path] ?? "dir"),
} satisfies WelcomeNative;

let tabs = fakeTabsNative();
let root: Root | undefined;
const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  showEverything();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  host.projects = [
    project("a", "web-console", "/w/web-console", { openedAt: 20 }),
    project("b", "billing-api", "/w/billing-api", { favorite: true, openedAt: 10, tags: ["work"] }),
    project("c", "infra", "/w/infra"),
  ];
  host.bundles = [];
  host.branches = {};
  host.reftable = [];
  host.storage = { kind: "ok", path: "/d/state.db" };
  host.candidates = [];
  host.resolve = () => null;
  host.calls = [];
  tabs = fakeTabsNative();
  pending = null;
  pickedFolder = null;
  pathKinds = {};
  host.failWrites = undefined;
  host.locale = "ko";
  host.mcpSessions = [];
  host.openWithList = { tools: [], default: { kind: "unset" } };
  host.openWithRun = () => ({ kind: "noDefault", configured: null });
  for (const fn of Object.values(native)) fn.mockClear();
  keymapNative.openSettings.mockClear();
  log.info.mockClear();
  log.warn.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function mount() {
  const element = document.createElement("div");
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
          <App
            kind="welcome"
            native={keymapNative}
            welcomeNative={native}
            tabsNative={tabs.native}
            log={log}
          />
        </ThemeStoreProvider>
      </StrictMode>,
    ),
  );
  await settle();
}

async function press(code: string, mods: Partial<KeyboardEventInit> = {}, key = code) {
  let prevented = false;
  await act(async () => {
    const event = new KeyboardEvent("keydown", {
      code,
      key,
      bubbles: true,
      cancelable: true,
      ...mods,
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
    prevented = event.defaultPrevented;
    document.body.dispatchEvent(new KeyboardEvent("keyup", { code, key, bubbles: true, ...mods }));
  });
  await settle();
  return prevented;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

/**
 * 한글 입력기가 실제로 보내는 순서를 흉내 낸다: compositionstart → 조합 중 keydown(isComposing, keyCode 229) → input →
 * compositionend. 값은 조합이 끝난 글자까지 넣는다.
 */
async function compose(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyR",
        key: "Process",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: value }));
  });
  await settle();
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[cmdk-root] [cmdk-item]")];
const rowNames = () => rows().map((r) => r.querySelector("span:nth-of-type(1)")?.textContent);
const selectedRow = () => document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
const searchInput = () => document.querySelector<HTMLInputElement>("[cmdk-input]")!;
const sheet = () =>
  document.querySelector<HTMLElement>('[data-keymap-context="createProjectSheet"]');
const calls = (method: string) => host.calls.filter((c) => c.method === method);
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );

it("lists favorites first, then recent, then the rest, and opens the selected row with Enter", async () => {
  await mount();
  expect(rowNames()).toEqual(["billing-api", "web-console", "infra"]);
  // 검색 칸과 목록의 접근 이름(cmdk 는 숨은 label 로 검색 칸을 부른다).
  const search = searchInput();
  expect(document.getElementById(search.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "프로젝트 검색",
  );
  expect(document.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe(
    "프로젝트 목록",
  );
  const first = rows()[0]!;
  expect(first.textContent).toContain("/w/billing-api");
  expect(first.textContent).toContain("work");
  expect(first.querySelector('[aria-label="즐겨찾기"]')).not.toBeNull();

  await press("ArrowDown");
  expect(selectedRow()?.textContent).toContain("web-console");
  await press("Enter");
  expect(native.openProjectWindow).toHaveBeenCalledWith({ projectId: "a" });
});

it("does not call the list empty before it has arrived", async () => {
  const empty = () => document.body.textContent!.includes("프로젝트가 없습니다");
  host.projects = [];
  host.silent = "project.list";
  await mount().finally(() => (host.silent = undefined));
  expect(searchInput()).toBeDefined();
  expect(empty()).toBe(false);
  await act(async () => root!.unmount());
  await mount();
  expect(empty()).toBe(true);
});

it("shows each project's branch and nothing for a detached HEAD, read again when the registry changes", async () => {
  host.branches = { a: "feat/console", b: "main", c: null };
  await mount();
  const branchOf = (name: string) =>
    rows()
      .find((r) => r.textContent?.includes(name))
      ?.querySelector("[data-testid=welcome-branch]");
  await vi.waitFor(() => expect(branchOf("web-console")?.textContent).toBe("feat/console"));
  expect(branchOf("billing-api")?.textContent).toBe("main");
  expect(branchOf("billing-api")?.getAttribute("aria-label")).toBe("브랜치 main");
  // 분리된 HEAD(c)는 비어 있다.
  expect(branchOf("infra")).toBeNull();
  // 웰컴 창은 읽기만 한다 — git 쓰기를 부르지 않는다.
  expect([...new Set(host.calls.map((c) => c.method).filter((m) => m.startsWith("git.")))]).toEqual(
    ["git.overview"],
  );

  host.branches = { ...host.branches, c: "release" };
  await act(async () => host.emitHostEvent("project.changed"));
  await vi.waitFor(() => expect(branchOf("infra")?.textContent).toBe("release"));

  // reftable 저장소는 브랜치를 알 수 없다(`unsupported`) — 행을 비운다.
  host.branches = { ...host.branches, a: null };
  host.reftable = ["a"];
  await act(async () => host.emitHostEvent("project.changed"));
  await vi.waitFor(() => expect(branchOf("web-console")).toBeNull());
});

it("marks a project bundled with another machine's checkout with each machine as text", async () => {
  host.bundles = [
    {
      id: "b-0011223344556677",
      name: "web-console",
      favorite: false,
      tags: [],
      openedAt: 20,
      implicit: false,
      members: [
        { machine: "local", projectId: "a", lastTarget: null },
        { machine: "SHA256:mini", projectId: "f00d", lastTarget: null },
      ],
    },
  ];
  await mount();
  const marksOf = (name: string) =>
    [
      ...(rows()
        .find((r) => r.textContent?.includes(name))
        ?.querySelectorAll('[role="list"][aria-label="머신"] [role="listitem"]') ?? []),
    ].map((m) => m.textContent);
  await vi.waitFor(() => expect(marksOf("web-console")).toEqual(["이 컴퓨터", "SHA256:mini"]));
  // 이 머신에만 있는 프로젝트는 표지가 없다.
  expect(marksOf("billing-api")).toEqual([]);
});

// 18-m7-plan M7-11b ② · 완료 기준 ③: 줄은 묶음 하나다. 원격만인 묶음(로컬 프로젝트 없음)도 한 줄이고, 고르면 그 묶음 창을 연다.
// 로컬 프로젝트가 든 행 있는 묶음의 줄도 그 묶음 id 로 연다. 원격만인 줄은 이 머신의 경로가 없어 폴더 보기 · 빼기가 없다.
it("lists a remote-only bundle as a row and opens that bundle's window", async () => {
  host.bundles = [
    {
      id: "b-00000000000000aa",
      name: "build-farm",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: "SHA256:mini", projectId: "r1", lastTarget: null }],
    },
    {
      id: "b-0011223344556677",
      name: "web-console",
      favorite: false,
      tags: [],
      openedAt: 20,
      implicit: false,
      members: [
        { machine: "local", projectId: "a", lastTarget: null },
        { machine: "SHA256:mini", projectId: "f00d", lastTarget: null },
      ],
    },
  ];
  await mount();
  await vi.waitFor(() => expect(rowNames()).toContain("build-farm"));
  // 연 적 없는 줄은 이름순이다.
  expect(rowNames()).toEqual(["billing-api", "web-console", "build-farm", "infra"]);
  const remoteOnly = rows()[2]!;
  expect(remoteOnly.getAttribute("data-value")).toBe("b-00000000000000aa");
  expect(
    [...remoteOnly.querySelectorAll('[aria-label="머신"] [role="listitem"]')].map(
      (m) => m.textContent,
    ),
  ).toEqual(["SHA256:mini"]);

  await act(async () => remoteOnly.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(native.openProjectWindow).toHaveBeenLastCalledWith({ projectId: "b-00000000000000aa" });
  // 두 번 누르기는 고르지 않는다 — 첫 줄에서 한 칸 아래.
  await press("ArrowDown");
  expect(selectedRow()?.textContent).toContain("web-console");
  await press("Enter");
  expect(native.openProjectWindow).toHaveBeenLastCalledWith({ projectId: "b-0011223344556677" });

  // 원격만인 줄의 메뉴는 열기뿐이다.
  await act(async () =>
    remoteOnly.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  await settle();
  const menu = [...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent);
  expect(menu).toEqual(["열기"]);
});

it("closes the welcome window on ⌘W", async () => {
  await mount();
  keymapNative.closeWindow.mockClear();
  expect(await press("KeyW", { metaKey: true }, "w")).toBe(true);
  expect(keymapNative.closeWindow).toHaveBeenCalledTimes(1);
});

it("selects on click and opens on double click", async () => {
  await mount();
  const infra = rows()[2]!;
  await act(async () => {
    infra.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    infra.click();
  });
  await settle();
  expect(selectedRow()?.textContent).toContain("infra");
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  await act(async () => infra.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(native.openProjectWindow).toHaveBeenCalledWith({ projectId: "c" });
});

it("removes the selected project with ⌘⌫ only while the search box is empty", async () => {
  await mount();
  await type(searchInput(), "infra");
  expect(rowNames()).toEqual(["infra"]);
  // 검색어가 있으면 ⌘⌫ 는 입력 칸의 것(검색어 지우기)이다.
  expect(await press("Backspace", { metaKey: true })).toBe(false);
  expect(calls("project.delete")).toEqual([]);

  await type(searchInput(), "");
  expect(selectedRow()?.textContent).toContain("billing-api");
  expect(await press("Backspace", { metaKey: true })).toBe(true);
  expect(calls("project.delete")).toEqual([{ method: "project.delete", params: { id: "b" } }]);
  expect(rowNames()).toEqual(["web-console", "infra"]);
});

it("counts the projects the search leaves", async () => {
  await mount();
  const count = () =>
    document.querySelector(`section[aria-label="프로젝트"] h2 + span`)?.textContent;
  expect(count()).toBe("3");
  await type(searchInput(), "infra");
  expect(count()).toBe("1");
});

it("filters by a half-composed hangul query and keeps shortcuts working in the search box", async () => {
  host.projects.push(project("k", "결제-서버", "/w/pay"));
  await mount();
  await type(searchInput(), "결ㅈ");
  expect(rowNames()).toEqual(["결제-서버"]);
  // 조합을 확정하는 Enter 는 열지 않는다.
  await press("Enter", { isComposing: true }, "Enter");
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  // 한글 입력 상태의 ⌘O(key 가 'ㅐ')는 code 로 맞아 폴더 열기가 돈다.
  expect(await press("KeyO", { metaKey: true }, "ㅐ")).toBe(true);
  expect(native.pickFolder).toHaveBeenCalledTimes(1);
  await press("Enter");
  expect(native.openProjectWindow).toHaveBeenCalledWith({ projectId: "k" });
});

it("takes a pending find request on mount and walks S2 → S3 → the project window", async () => {
  pending = { path: "/w/app/wt/src/App.kt", line: 12, col: 3 };
  pathKinds = { "/w/app/wt/src/App.kt": "file" };
  host.candidates = [
    { path: "/w/app", worktreeMain: true, vcs: false, buildFiles: [] },
    { path: "/w/app/wt/src", worktreeMain: false, vcs: false, buildFiles: ["build.gradle.kts"] },
  ];
  host.resolve = (path) =>
    path === "/w/app/wt/src/App.kt" && host.projects.some((p) => p.roots[0] === "/w/app")
      ? {
          project: host.projects.find((p) => p.roots[0] === "/w/app")!,
          root: "/w/app",
          path,
          worktree: { top: "/w/app/wt", root: "/w/app/wt" },
        }
      : null;
  await mount();
  // StrictMode 는 쿼리를 두 번 부를 수 있다 — 같은 경로로만 불렸는지 본다.
  expect(new Set(calls("project.candidates").map((c) => JSON.stringify(c.params)))).toEqual(
    new Set([JSON.stringify({ path: "/w/app/wt/src/App.kt" })]),
  );
  const dialog = document.querySelector("[data-popup]")!;
  expect(dialog.textContent).toContain("/w/app/wt/src/App.kt에 사용할 프로젝트");
  const items = [...dialog.querySelectorAll<HTMLElement>("[cmdk-item]")];
  expect(items.map((i) => i.textContent)).toEqual([
    "/w/app워크트리의 메인 저장소 (추천)",
    "/w/app/wt/srcbuild.gradle.kts",
    "폴더 직접 선택…",
    "프로젝트 없이 파일만 열기",
  ]);
  expect(items[3]!.getAttribute("aria-disabled")).toBe("false");

  await press("Enter");
  expect(document.querySelector("[data-popup]")).toBeNull();
  expect(sheet()?.textContent).toContain("새 프로젝트");
  await act(async () =>
    sheet()!.querySelector<HTMLInputElement>('input[value="personal"]')!.click(),
  );

  expect(await press("Enter", { metaKey: true })).toBe(true);
  expect(calls("project.create").map((c) => c.params)).toEqual([
    { root: "/w/app", name: "app", configMode: "personal" },
  ]);
  expect(sheet()).toBeNull();
  expect(native.openProjectWindow).toHaveBeenCalledWith({
    projectId: "n3",
    worktree: "/w/app/wt",
    file: "/w/app/wt/src/App.kt",
    line: 12,
    col: 3,
  });
});

/** S2 「파일만 열기」(M1-24): 프로젝트를 만들지 않고 그 파일 · 줄 · 열로 단일 파일 창을 연다. 실패하면 S2 로 돌아가 이유를 보인다. */
it("opens the file alone from S2 and comes back to S2 when that fails", async () => {
  pending = { path: "/tmp/x/a.txt", line: 4, col: 2 };
  pathKinds = { "/tmp/x/a.txt": "file" };
  await mount();
  const fileOnly = () =>
    [...document.querySelectorAll<HTMLElement>("[data-popup] [cmdk-item]")].find(
      (i) => i.textContent === "프로젝트 없이 파일만 열기",
    )!;
  await act(async () => fileOnly().click());
  await settle();
  expect(native.openFileWindow).toHaveBeenCalledWith({ path: "/tmp/x/a.txt", line: 4, col: 2 });
  expect(document.querySelector("[data-popup]")).toBeNull();
  expect(calls("project.create")).toEqual([]);

  native.openFileWindow.mockRejectedValueOnce(new Error("`/tmp/x/a.txt` is not a file"));
  pending = { path: "/tmp/x/a.txt" };
  await act(async () => findListener!());
  await settle();
  await act(async () => fileOnly().click());
  await settle();
  expect(document.querySelector("[data-popup]")).not.toBeNull();
  expect(document.body.textContent).toContain("파일 열기 실패: `/tmp/x/a.txt` is not a file");
});

it("does not offer to open a folder as a file in S2", async () => {
  pending = { path: "/w/app/wt" };
  pathKinds = { "/w/app/wt": "dir" };
  await mount();
  const items = [...document.querySelectorAll("[data-popup] [cmdk-item]")].map(
    (i) => i.textContent,
  );
  expect(items).toContain("폴더 직접 선택…");
  expect(items).not.toContain("프로젝트 없이 파일만 열기");
});

it("opens S2 when a find request arrives later, and goes back to it when the folder dialog is cancelled", async () => {
  await mount();
  expect(native.takePendingFindProject).toHaveBeenCalled();
  expect(document.querySelector("[data-popup]")).toBeNull();

  pending = { path: "/w/x/file.txt" };
  await act(async () => findListener!());
  await settle();
  const pick = [...document.querySelectorAll<HTMLElement>("[data-popup] [cmdk-item]")].find(
    (i) => i.textContent === "폴더 직접 선택…",
  )!;
  await act(async () => pick.click());
  await settle();
  expect(native.pickFolder).toHaveBeenCalledWith("/w/x");
  expect(document.querySelector("[data-popup]")).not.toBeNull();

  await press("Escape", {}, "Escape");
  expect(document.querySelector("[data-popup]")).toBeNull();
  expect(sheet()).toBeNull();
});

it("starts the action that the project list popup of another tab asked for", async () => {
  await mount();
  await act(async () => startListener!({ kind: "new" }));
  await settle();
  expect(sheet()).not.toBeNull();
  await press("Escape", {}, "Escape");
  expect(sheet()).toBeNull();

  // 폴더는 이미 고른 것이라 다시 묻지 않는다.
  await act(async () => startListener!({ kind: "folder", path: "/w/new-thing" }));
  await settle();
  expect(native.pickFolder).not.toHaveBeenCalled();
  expect(calls("project.resolve").at(-1)?.params).toEqual({ path: "/w/new-thing" });
  expect(sheet()).not.toBeNull();
});

it("keeps window shortcuts away from the list while the sheet is open", async () => {
  await mount();
  expect(await press("KeyN", { metaKey: true })).toBe(true);
  expect(sheet()).not.toBeNull();
  // 시트가 열려 있으면 ⌘⌫ · ⌘O 는 뒤의 목록 · 창 액션으로 가지 않는다.
  expect(await press("Backspace", { metaKey: true })).toBe(false);
  expect(await press("KeyO", { metaKey: true })).toBe(false);
  expect(calls("project.delete")).toEqual([]);
  expect(native.pickFolder).not.toHaveBeenCalled();
  // 루트가 없으면 만들 수 없다 — ⌘↩ 는 키를 가져가지 않는다.
  expect(await press("Enter", { metaKey: true })).toBe(false);

  pickedFolder = "/w/new-thing";
  await act(async () => button("선택…")!.click());
  await settle();
  expect(sheet()!.querySelector<HTMLInputElement>("input")!.value).toBe("new-thing");
  await act(async () => button("취소")!.click());
  await settle();
  expect(sheet()).toBeNull();
  expect(calls("project.create")).toEqual([]);
  // 시트가 닫히면 창 단축키가 돌아온다.
  expect(await press("Backspace", { metaKey: true })).toBe(true);
  expect(calls("project.delete")).toHaveLength(1);
});

it("opens a dropped folder that is already a project, and offers S3 for a new one", async () => {
  host.resolve = (path) =>
    path === "/w/infra"
      ? { project: host.projects[2]!, root: "/w/infra", path, worktree: null }
      : path === "/w/infra/sub"
        ? { project: host.projects[2]!, root: "/w/infra", path, worktree: null }
        : null;
  await mount();
  await act(async () => dropListener!({ kind: "enter" }));
  expect(document.body.textContent).toContain("폴더를 놓으면 새 프로젝트를 만듭니다");
  await act(async () => dropListener!({ kind: "drop", paths: ["/w/infra"] }));
  await settle();
  expect(document.body.textContent).not.toContain("폴더를 놓으면");
  expect(native.openProjectWindow).toHaveBeenCalledWith({ projectId: "c" });
  expect(sheet()).toBeNull();

  await act(async () => dropListener!({ kind: "drop", paths: ["/w/infra/sub"] }));
  await settle();
  expect(sheet()?.textContent).toContain("새 프로젝트");
  expect(sheet()?.textContent).toContain("/w/infra/sub");
});

it("shows the create error in the sheet and keeps it open", async () => {
  await mount();
  pickedFolder = "/w/infra";
  host.resolve = () => null;
  await press("KeyO", { metaKey: true });
  expect(sheet()).not.toBeNull();
  await press("Enter", { metaKey: true });
  expect(sheet()?.querySelector('[role="alert"]')?.textContent).toContain("already a project root");
  expect(native.openProjectWindow).not.toHaveBeenCalled();
});

it("reveals and removes from the context menu, and keeps window shortcuts away while it is open", async () => {
  await mount();
  const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const openMenu = async (row: HTMLElement) => {
    await act(async () =>
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
      ),
    );
    await settle();
  };
  await openMenu(rows()[2]!);
  expect(selectedRow()?.textContent).toContain("infra");
  // 메뉴가 열린 동안 창 단축키는 꺼져 있으므로 메뉴에 단축키를 적지 않는다.
  expect(menuItems().map((i) => i.textContent)).toEqual([
    "열기",
    "Finder에서 보기",
    "다음에서 열기…",
    "목록에서 제거",
  ]);
  expect(await press("KeyN", { metaKey: true })).toBe(false);
  expect(sheet()).toBeNull();
  expect(await press("Backspace", { metaKey: true })).toBe(false);
  expect(calls("project.delete")).toEqual([]);

  await act(async () => menuItems()[1]!.click());
  await settle();
  expect(native.reveal).toHaveBeenCalledWith("/w/infra");

  // 실패 문구도 메뉴와 같은 이름(macOS 면 Finder)으로 말한다.
  native.reveal.mockRejectedValueOnce(new Error("no such folder"));
  await openMenu(rows()[2]!);
  await act(async () => menuItems()[1]!.click());
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Finder에서 보기 실패: no such folder",
  );

  await openMenu(rows()[2]!);
  await act(async () => menuItems()[3]!.click());
  await settle();
  expect(calls("project.delete").map((c) => c.params)).toEqual([{ id: "c" }]);
  expect(rowNames()).toEqual(["billing-api", "web-console"]);
});

it("shows a non-ok registry as a banner and disables writes when it is read-only", async () => {
  host.storage = { kind: "readOnly", path: "/d/state.db", reason: "newer schema" };
  await mount();
  expect(document.querySelector('[role="status"]')?.textContent).toContain("newer schema");
  expect(button("새 프로젝트")!.disabled).toBe(true);
  expect(await press("KeyN", { metaKey: true })).toBe(false);
  expect(await press("Backspace", { metaKey: true })).toBe(false);
});

it("refetches the list when the registry publishes project.changed", async () => {
  await mount();
  host.projects.push(project("d", "docs", "/w/docs"));
  expect(rowNames()).not.toContain("docs");
  await act(async () => host.emitHostEvent("project.changed"));
  await settle();
  expect(rowNames()).toContain("docs");
});

/** S2 를 띄운다: 보류 요청 → 알림. */
async function openFind(request: FindProjectRequest) {
  pending = request;
  await act(async () => findListener!());
  await settle();
}

const findDialog = () => document.querySelector("[data-popup]");
const findItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-popup] [cmdk-item]")].find((i) =>
    i.textContent?.startsWith(text),
  )!;

it("selects the recommended folder again when S2 is asked about another path while it is open", async () => {
  const candidate = (path: string) => ({ path, worktreeMain: false, vcs: true, buildFiles: [] });
  const selected = () =>
    findDialog()!.querySelector("[cmdk-item][data-selected=true]")!.textContent;
  host.candidates = [candidate("/w/one")];
  await mount();
  await openFind({ path: "/w/one/a.txt" });
  expect(selected()).toContain("/w/one");
  host.candidates = [candidate("/w/two"), candidate("/w/two/inner")];
  await openFind({ path: "/w/two/inner/b.txt" });
  expect(selected()).toContain("(추천)");
  expect(document.activeElement).toBe(findDialog()!.querySelector("[cmdk-input]"));
  await press("Enter");
  await settle();
  expect(native.pickFolder).not.toHaveBeenCalled();
  expect(sheet()!.querySelector<HTMLInputElement>("input")!.value).toBe("two");
});

it("does not pass a folder as the file to open (a worktree directory from `pitwall <dir>`)", async () => {
  host.candidates = [{ path: "/w/app", worktreeMain: true, vcs: false, buildFiles: [] }];
  host.resolve = (path) => {
    const app = host.projects.find((p) => p.roots[0] === "/w/app");
    return app && path === "/w/app/.worktrees/x"
      ? { project: app, root: "/w/app", path, worktree: { top: path, root: path } }
      : null;
  };
  await mount();
  await openFind({ path: "/w/app/.worktrees/x", line: 4 });
  await press("Enter");
  await press("Enter", { metaKey: true });
  expect(native.openProjectWindow).toHaveBeenCalledWith({
    projectId: "n3",
    worktree: "/w/app/.worktrees/x",
  });
});

it("opens only the project window when the chosen folder does not hold the file", async () => {
  await mount();
  await openFind({ path: "/w/x/file.txt", line: 3 });
  pickedFolder = "/elsewhere/proj";
  await act(async () => findItem("폴더 직접 선택").click());
  await settle();
  await press("Enter", { metaKey: true });
  expect(calls("project.create").map((c) => c.params)).toEqual([
    { root: "/elsewhere/proj", name: "proj", configMode: "repository" },
  ]);
  // 이 탭의 자리를 내주면 아래 알림이 함께 사라진다 — 이 탭을 남기고 연다.
  expect(native.openProjectBeside).toHaveBeenCalledWith({ projectId: "n3" });
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    "새 프로젝트에 포함되지 않은 파일이라 열지 않았습니다: /w/x/file.txt",
  );
});

it("keeps window shortcuts away from the list while S2 is open", async () => {
  await mount();
  await openFind({ path: "/w/x/file.txt" });
  expect(findDialog()).not.toBeNull();
  expect(await press("Backspace", { metaKey: true })).toBe(false);
  expect(await press("KeyO", { metaKey: true })).toBe(false);
  expect(calls("project.delete")).toEqual([]);
  expect(native.pickFolder).not.toHaveBeenCalled();
});

it("drops native menu actions that would act behind an open sheet, but still opens settings", async () => {
  await mount();
  await press("KeyN", { metaKey: true });
  expect(sheet()).not.toBeNull();
  await act(async () => menuListener!("action.find"));
  await settle();
  expect(findDialog()).toBeNull();
  await act(async () => menuListener!("settings.open"));
  await settle();
  expect(keymapNative.openSettings).toHaveBeenCalledTimes(1);
  expect(sheet()).not.toBeNull();

  // 시트를 닫으면 메뉴의 액션 찾기가 다시 돈다.
  await press("Escape", {}, "Escape");
  await act(async () => menuListener!("action.find"));
  await settle();
  expect(findDialog()).not.toBeNull();
});

it("refreshes the storage banner as soon as a write is refused as STORAGE_UNAVAILABLE", async () => {
  await mount();
  expect(document.querySelector('[role="status"]')).toBeNull();
  host.failWrites = { kind: "memory", path: "/d/state.db", reason: "database is locked" };
  expect(await press("Backspace", { metaKey: true })).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("storage unavailable");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("database is locked");
  expect(button("새 프로젝트")!.disabled).toBe(true);
});

it("opens a dropped file in the project that holds it, and offers S2 for any other file", async () => {
  pathKinds = { "/w/infra/src/a.rs": "file", "/w/x/b.txt": "file" };
  host.resolve = (path) =>
    path.startsWith("/w/infra/")
      ? { project: host.projects[2]!, root: "/w/infra", path, worktree: null }
      : null;
  await mount();
  await act(async () => dropListener!({ kind: "drop", paths: ["/w/infra/src/a.rs"] }));
  await settle();
  expect(native.openProjectWindow).toHaveBeenCalledWith({
    projectId: "c",
    file: "/w/infra/src/a.rs",
  });
  expect(sheet()).toBeNull();

  await act(async () => dropListener!({ kind: "drop", paths: ["/w/x/b.txt"] }));
  await settle();
  expect(findDialog()?.textContent).toContain("/w/x/b.txt에 사용할 프로젝트");
  expect(sheet()).toBeNull();
});

it("follows the real IME order: a composing Esc keeps S3 and S2 open, the Enter after composing does not open", async () => {
  host.projects.push(project("k", "결제-서버", "/w/pay"));
  await mount();
  await compose(searchInput(), "결제");
  expect(rowNames()).toEqual(["결제-서버"]);
  // WebKit 은 조합을 끝낸 Enter 를 isComposing false · keyCode 229 로 보낸다.
  await press("Enter", { keyCode: 229 }, "Enter");
  expect(native.openProjectWindow).not.toHaveBeenCalled();

  await press("KeyN", { metaKey: true });
  const name = sheet()!.querySelector<HTMLInputElement>("input")!;
  await compose(name, "새");
  await press("Escape", { isComposing: true, keyCode: 229 }, "Escape");
  expect(sheet()).not.toBeNull();
  // WebKit 은 조합을 끝내는 키를 isComposing 없이 keyCode 229 로 보내기도 한다.
  await press("Escape", { keyCode: 229 }, "Escape");
  expect(sheet()).not.toBeNull();
  await press("Escape", {}, "Escape");
  expect(sheet()).toBeNull();

  await openFind({ path: "/w/x/file.txt" });
  await compose(document.querySelector<HTMLInputElement>("[data-popup] [cmdk-input]")!, "폴");
  await press("Escape", { isComposing: true, keyCode: 229 }, "Escape");
  expect(findDialog()).not.toBeNull();
  await press("Escape", {}, "Escape");
  expect(findDialog()).toBeNull();
});

it("logs what it asks the native side to do, and every failure", async () => {
  await mount();
  native.openProjectWindow.mockRejectedValueOnce(new Error("unknown project"));
  await press("Enter");
  expect(log.info).toHaveBeenCalledWith('open project window: {"projectId":"b"}', "welcome");
  expect(log.warn).toHaveBeenCalledWith("프로젝트 열기 failed: unknown project", "welcome");
});

/** 상태바의 테마 고르기: 묶음 이름과 「시스템」 버튼 이름. */
const footerThemeLabel = () => {
  const system = document.querySelector("footer [role=toolbar] button");
  const group = system?.closest("[role=toolbar][aria-label]");
  return `${group?.getAttribute("aria-label")} / ${system?.getAttribute("aria-label")}`;
};

it("draws the whole welcome window in English when the host picks en", async () => {
  host.locale = "en";
  await mount();
  expect(searchInput().placeholder).toBe("Search projects");
  expect(document.querySelector("nav")?.getAttribute("aria-label")).toBe("New Tab");
  expect(document.querySelector("nav")?.textContent).toBe("OverviewRequest historyRemote Hosts");
  expect(button("New Project…")).toBeDefined();
  expect(button("Open Folder…")).toBeDefined();
  expect(rows()[0]!.querySelector('[aria-label="Favorite"]')).not.toBeNull();
  expect(footerThemeLabel()).toBe("Theme / System Theme");
  // 보이는 글자뿐 아니라 툴팁 · 화면 읽기 이름 · 자리 표시 글자에도 한국어가 남지 않는다.
  const hangul = () =>
    [
      document.body.textContent ?? "",
      ...[...document.querySelectorAll("[title], [aria-label], [placeholder]")].flatMap((e) =>
        ["title", "aria-label", "placeholder"].map((name) => e.getAttribute(name) ?? ""),
      ),
    ].filter((text) => /[가-힣]/.test(text));
  expect(hangul()).toEqual([]);

  await openFind({ path: "/w/x/file.txt" });
  expect(findDialog()?.textContent).toContain("Choose a project for /w/x/file.txt");
  expect(findDialog()?.textContent).toContain("Choose Folder…");
  await press("Escape", {}, "Escape");
  await press("KeyN", { metaKey: true });
  expect(sheet()?.textContent).toContain("New Project");
  expect(hangul()).toEqual([]);
});

/** 한글 조합 필터는 UI 언어와 무관하다 — 영어 화면에서도 조합 중인 검색어로 목록이 맞는다. */
it("filters by a composing hangul query in the English UI too", async () => {
  host.locale = "en";
  host.projects.push(project("k", "결제-서버", "/w/pay"));
  await mount();
  await compose(searchInput(), "결ㅈ");
  expect(rowNames()).toEqual(["결제-서버"]);
  await press("Enter", { keyCode: 229 }, "Enter");
  expect(native.openProjectWindow).not.toHaveBeenCalled();
});

/**
 * 액션 찾기의 언어 액션 → `i18n.setLanguage` → Host 범위 `config.changed` → `i18n.get` 다시 부르기. 창을 다시 띄우지 않고 바뀐다 —
 * 검색어 · 선택이 그대로 남는다.
 */
it("switches the language from Find Action without remounting the window", async () => {
  await mount();
  expect(button("새 프로젝트…")).toBeDefined();
  await type(searchInput(), "bill");

  await press("KeyA", { metaKey: true, shiftKey: true }, "A");
  const languageAction = [
    ...document.querySelectorAll<HTMLElement>("[data-popup] [cmdk-item]"),
  ].find((e) => e.textContent === "언어: English");
  expect(languageAction).toBeDefined();
  await act(async () => languageAction!.click());
  await settle();
  expect(calls("i18n.setLanguage").map((c) => c.params)).toEqual([{ language: "en" }]);

  await act(async () => host.emitHostEvent("config.changed"));
  await settle();
  expect(button("New Project…")).toBeDefined();
  expect(searchInput().placeholder).toBe("Search projects");
  expect(searchInput().value).toBe("bill");
  expect(rowNames()).toEqual(["billing-api"]);
  expect(footerThemeLabel()).toBe("Theme / System Theme");

  // 액션 이름도 바뀐다.
  await press("KeyA", { metaKey: true, shiftKey: true }, "A");
  const names = [...document.querySelectorAll("[data-popup] [cmdk-item]")].map(
    (e) => e.textContent,
  );
  expect(names).toContain("Language: 한국어");
  expect(names.some((n) => n?.startsWith("New Project"))).toBe(true);
});

it("stacks the tab strip, toolbar, list and status bar like a project tab", async () => {
  await mount();
  const NO_MARKS = { unsaved: false, approvals: 0, machine: null };
  await act(async () =>
    tabs.emit({
      revision: 1,
      window: "main-1",
      active: "welcome-1",
      front: true,
      tabs: [
        {
          id: "project-a",
          kind: "project",
          title: "web-console",
          root: "/w/web-console",
          loaded: true,
          dead: false,
          marks: NO_MARKS,
        },
        {
          id: "welcome-1",
          kind: "newTab",
          title: null,
          root: null,
          loaded: true,
          dead: false,
          marks: NO_MARKS,
        },
      ],
    }),
  );
  const strip = document.querySelector("[data-tab-strip]")!;
  expect([...strip.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
    "web-console",
    "새 탭",
  ]);
  const toolbar = document.querySelector('[role="toolbar"]')!;
  const parts = [strip, toolbar, rows()[0]!, document.querySelector("footer")!];
  for (const [i, part] of parts.slice(1).entries())
    expect(parts[i]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(toolbar.contains(searchInput())).toBe(true);
  expect(toolbar.contains(button("새 프로젝트…")!)).toBe(true);
  expect(toolbar.contains(button("폴더 열기…")!)).toBe(true);
  expect(document.querySelectorAll(".titlebar")).toHaveLength(0);
  expectRovingToolbar(toolbar as HTMLElement);

  await act(async () => strip.querySelectorAll<HTMLElement>('[role="tab"]')[0]!.click());
  expect(tabs.calls).toEqual([["show", "project-a"]]);
});

it("leaves Enter on a toolbar button to that button instead of opening the selected project", async () => {
  await mount();
  for (const name of ["새 프로젝트…", "폴더 열기…"]) {
    await act(async () => button(name)!.focus());
    // 뗌도 단추가 받는다 — 부품은 눌렀다 뗀 Enter 를 누름으로 친다.
    for (const type of ["keydown", "keyup"])
      await act(async () => {
        button(name)!.dispatchEvent(
          new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
        );
      });
  }
  expect(native.pickFolder).toHaveBeenCalledTimes(1);
  expect(native.openProjectWindow).not.toHaveBeenCalled();
});

const listShown = () => !rows()[0]!.closest("section")!.classList.contains("hidden");

it("comes back to the project list when the search box is used from the remote hosts", async () => {
  await mount();
  const toRemote = async () => {
    await act(async () => button("원격 호스트")!.click());
    await settle();
    expect(listShown()).toBe(false);
    await act(async () => searchInput().focus());
    expect(listShown()).toBe(false);
  };
  await toRemote();
  await press("Enter");
  expect(listShown()).toBe(true);
  // 돌아오게 한 Enter 는 보이지 않던 줄을 열지 않는다.
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  await press("Enter");
  expect(native.openProjectWindow).toHaveBeenCalledWith({ projectId: "b" });

  await toRemote();
  await type(searchInput(), "infra");
  expect(listShown()).toBe(true);
  expect(rowNames()).toEqual(["infra"]);
});

it("comes back to the project list when the search box is clicked, but not while composing", async () => {
  await mount();
  await act(async () => button("원격 호스트")!.click());
  await act(async () => searchInput().focus());
  // 조합 중인 키는 글자를 고르거나 확정하는 키다.
  await press("Enter", { keyCode: 229 }, "Enter");
  await press("ArrowDown", { isComposing: true });
  expect(listShown()).toBe(false);
  await act(async () =>
    searchInput().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  expect(listShown()).toBe(true);
});

it("lets no key or action reach the project list while the remote hosts are shown", async () => {
  await mount();
  const toRemote = async () => {
    await act(async () => button("원격 호스트")!.click());
    await act(async () => searchInput().focus());
    expect(listShown()).toBe(false);
  };
  for (const [code, mods, back] of [
    ["End", {}, true],
    ["Home", {}, true],
    ["ArrowDown", {}, true],
    ["ArrowUp", {}, true],
    ["n", { ctrlKey: true }, false],
    ["j", { ctrlKey: true }, false],
    ["p", { ctrlKey: true }, false],
    ["k", { ctrlKey: true }, false],
  ] as const) {
    await toRemote();
    await press(code, mods);
    expect(selectedRow()?.textContent, code).toContain("billing-api");
    expect(listShown(), code).toBe(back);
  }

  await toRemote();
  await press("Backspace", { metaKey: true });
  await press("KeyE", { metaKey: true, altKey: true });
  await press("F1", { altKey: true });
  for (const action of ["project.removeFromList", "project.open", "project.reveal"])
    await act(async () => menuListener!(action));
  await settle();
  expect(calls("project.delete")).toEqual([]);
  expect(calls("openWith.run")).toEqual([]);
  expect(document.querySelector("[data-popup]")).toBeNull();
  expect(native.reveal).not.toHaveBeenCalled();
  expect(native.openProjectWindow).not.toHaveBeenCalled();

  // 목록으로 돌아오면 다시 듣는다.
  await act(async () => document.querySelector<HTMLElement>("nav button")!.click());
  await act(async () => searchInput().focus());
  await press("n", { ctrlKey: true });
  expect(selectedRow()?.textContent).toContain("web-console");
  await press("Backspace", { metaKey: true });
  expect(calls("project.delete").map((c) => c.params)).toEqual([{ id: "a" }]);
});

it("shows the registry banner over the remote hosts too", async () => {
  host.storage = { kind: "readOnly", path: "/d/state.db", reason: "newer schema" };
  await mount();
  await act(async () => button("원격 호스트")!.click());
  const banner = [...document.querySelectorAll('[role="status"]')].find((e) =>
    e.textContent?.includes("newer schema"),
  );
  expect(banner).toBeDefined();
  expect(banner!.closest(".hidden")).toBeNull();
});

it("shows a failed toolbar action and the connection count over the remote hosts too", async () => {
  host.mcpSessions = [
    {
      id: "s1",
      client: "claude-code 2.1.0",
      projectId: null,
      transport: "socket",
      startedAt: Date.UTC(2026, 10, 17),
      calls: 0,
    },
  ];
  await mount();
  await act(async () => button("원격 호스트")!.click());
  native.pickFolder.mockRejectedValueOnce(new Error("no dialog"));
  await act(async () => button("폴더 열기…")!.click());
  await settle();
  const alert = document.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("no dialog");
  expect(alert.closest(".hidden")).toBeNull();
  expect(document.querySelector('footer [data-testid="welcome-mcp"]')).not.toBeNull();
});

describe("open with an external tool", () => {
  const tool = (id: string, label: string, problem: string | null = null) => ({
    id,
    label,
    extension: "dev.pitwall.external-tools",
    fromSettings: false,
    opensFiles: true,
    problem,
  });
  const popupItems = () => [...document.querySelectorAll<HTMLElement>("[data-popup] [cmdk-item]")];
  const popupText = () => document.querySelector("[data-popup]")?.textContent ?? "";
  const alertText = () => document.querySelector('[role="alert"]')?.textContent;

  beforeEach(() => {
    host.openWithList = {
      tools: [
        tool("zed", "Zed"),
        tool("idea", "IntelliJ IDEA", "`command` is empty"),
        tool("finder", "Finder"),
      ],
      default: { kind: "tool", id: "finder" },
    };
  });

  it("opens the popup from the context menu, marks the default and runs the picked tool", async () => {
    host.openWithRun = (params) => ({
      kind: "launched",
      tool: params.tool ?? "?",
      label: "Zed",
      argv: ["/usr/local/bin/zed", "/w/infra"],
      pid: 42,
    });
    await mount();
    await act(async () =>
      rows()[2]!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
      ),
    );
    await settle();
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (i) => i.textContent === "다음에서 열기…",
    );
    await act(async () => item!.click());
    await settle();
    expect(popupText()).toContain("다음에서 열기: infra");
    // 팝업의 입력 칸에 포커스가 있다. happy-dom 은 메뉴가 닫히며 포커스를 되돌리는 동작을 재현하지 않아, 그 되돌리기를 막는
    // 처리(welcome-window.tsx 의 onCloseAutoFocus)는 이 확인이 지키지 못한다.
    expect(document.activeElement?.getAttribute("placeholder")).toBe("도구 이름");
    expect(calls("openWith.list").map((c) => c.params)).toContainEqual({
      projectId: "c",
      worktree: null,
    });
    expect(popupItems().map((i) => i.textContent)).toEqual([
      "Zed",
      "IntelliJ IDEA사용할 수 없음: `command` is empty",
      "Finder기본",
    ]);
    expect(popupItems()[1]!.getAttribute("data-disabled")).toBe("true");
    // 팝업이 열린 동안 창 단축키(⌘⌥E · ⌘N)는 돌지 않는다.
    expect(await press("KeyE", { metaKey: true, altKey: true })).toBe(false);
    expect(await press("KeyN", { metaKey: true })).toBe(false);
    expect(calls("openWith.run")).toEqual([]);
    // 한글 조합을 확정하는 Enter 는 고르지 않는다.
    await press("Enter", { isComposing: true, keyCode: 229 }, "Enter");
    await settle();
    expect(calls("openWith.run")).toEqual([]);
    await press("Enter");
    await settle();
    expect(document.querySelector("[data-popup]")).toBeNull();
    expect(calls("openWith.run").map((c) => c.params)).toEqual([
      { projectId: "c", tool: "zed", worktree: null },
    ]);
  });

  it("opens the selected project with the default tool and says why it failed", async () => {
    host.openWithRun = () => ({
      kind: "failed",
      tool: "zed",
      label: "Zed",
      argv: ["zed", "/w/billing-api"],
      problem: { kind: "notFound", program: "zed", loginShellPath: true },
    });
    await mount();
    expect(await press("KeyE", { metaKey: true, altKey: true }, "´")).toBe(true);
    await settle();
    expect(calls("openWith.run").map((c) => c.params)).toEqual([
      { projectId: "b", tool: null, worktree: null },
    ]);
    expect(alertText()).toBe(
      "Zed에서 열지 못했습니다: 로그인 셸의 PATH에 ‘zed’ 명령이 없습니다. 명령: zed /w/billing-api",
    );
  });

  it("names the default tool when running it fails with an error", async () => {
    host.openWithRun = () => null;
    await mount();
    await press("KeyE", { metaKey: true, altKey: true });
    await settle();
    expect(alertText()).toBe("기본 외부 도구에서 열지 못했습니다: unknown project (-32602)");
  });

  it("asks for a tool when there is no default", async () => {
    host.openWithRun = () => ({ kind: "noDefault", configured: "explorer" });
    await mount();
    await press("KeyE", { metaKey: true, altKey: true });
    await settle();
    expect(popupText()).toContain("기본 도구 ‘explorer’: 이 시스템에서 사용할 수 없습니다");
    await press("Escape");
    await settle();
    expect(document.querySelector("[data-popup]")).toBeNull();
    // ⌥F1 은 고른 프로젝트로 팝업을 연다.
    await press("F1", { altKey: true });
    await settle();
    expect(popupText()).toContain("다음에서 열기: billing-api");
  });
});
