// @vitest-environment happy-dom
// 프로젝트 창(App kind="project", `?project=p1`)을 가짜 Host 에 붙여 에디터 탭을 본다(12-m1-plan M1-09 완료 기준): 열기 요청이 탭과
// 커서 자리가 되고, 같은 파일은 그 탭을 다시 쓰고, ⌘⌥E 가 활성 탭의 파일 · 줄 · 열을 openWith.run 에 넘기고, ⌘\ 로 나눈 두 그룹이
// 스크롤을 따로 갖고, 탭 단축키(⌘W · ⌘⌥W · ⌃Tab)가 돈다. 편집 · 저장 · 외부 변경(M1-13 완료 기준 ①~⑤)도 여기서 본다.

import { toastNodes } from "../test-support/toasts";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import type {
  ConfigView,
  FsRead,
  FsStat,
  FsWriteParams,
  FsWritten,
  HostInfo,
  KeymapFile,
  LangDetectResult,
  LineEnding,
  OpenWithOutcome,
  Project,
  ProjectTrust,
} from "@pitwall/rpc-client";
import type { DockviewApi } from "dockview-react";
import { act as reactAct, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import type { KeymapNative } from "../keymap/native";
import {
  dockGroup,
  DOCKS,
  isDockOpen,
  LAYOUT_STORAGE_KEY,
  showPanel,
} from "../layout/project-layout";
import { CLOSE_FLUSH_LIMIT_MS } from "../layout/project-state";
import { resetWindowFileTree } from "../file-tree/project-view";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { projectOpenInbox } from "../project-open";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { dragTabOnto } from "../test-support/dock-drag";
import { openDocks } from "../test-support/open-docks";
import { fakeTabWindows } from "../test-support/tab-window";
import { expectOnTooltipLayer, showTestTooltip } from "../test-support/editor-tooltips";
import { act, endTest, it } from "../test-support/ended-test";
import { type DbDocumentSpec, dbDocumentKey } from "../db/documents/spec";
import { EDITOR_PANEL, openTab, tabParams, togglePinned } from "./editor-tabs";
import { cursorOf } from "./editor-workspace";
import { tooltipHostOf } from "./tooltip-layer";
import { editorContext } from "./extensions";
import { tooltipOf } from "../test-support/tooltip";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const MIB = 1024 * 1024;

const host = vi.hoisted(() => ({
  /** 정규화한 경로 → 내용. */
  files: new Map<string, string>(),
  /** 요청 경로 → 정규화한 경로(심링크). */
  links: new Map<string, string>(),
  /** 정규화한 경로 → 크기(내용 길이 대신). */
  sizes: new Map<string, number>(),
  /** 정규화한 경로 → 수정 시각. `version` 은 수정 시각과 내용으로 정한다(pw-fs 와 같은 뜻). */
  mtimes: new Map<string, number>(),
  calls: [] as { method: string; params: Record<string, unknown> }[],
  /** 열린 연결의 이벤트 구독: 이벤트를 보내는 함수와 구독 id · 토픽. */
  subscribers: [] as { send(m: object): void; id: number; topics: string[] }[],
  /** 프로젝트 id → 저장된 프로젝트 상태(`project.state.*`, `$DATA/projects/<id>/state.json`). */
  states: new Map<string, unknown>(),
  /** 지워진 워크트리. 그 워크트리로 묻는 `fs.*` 는 Host 처럼 invalid params 로 거절한다. */
  goneWorktrees: new Set<string>(),
  /** `project.state.set` 에 답하지 않는다(막힌 Host). */
  stateSetHangs: false,
}));

/** 디스크의 파일을 바꾼다(외부 도구 · 에이전트). 감시 이벤트는 따로 `emit` 한다. */
function putFile(path: string, content: string) {
  host.files.set(path, content);
  host.mtimes.set(path, (host.mtimes.get(path) ?? 1) + 1);
}

const versionOf = (path: string) =>
  host.files.has(path) ? `${host.mtimes.get(path) ?? 1}:${host.files.get(path)}` : null;

function lineEndingOf(text: string): LineEnding {
  if (!text.includes("\r\n")) return "lf";
  return /(^|[^\r])\n/.test(text) ? "mixed" : "crlf";
}

/** 프로젝트 범위 이벤트를 구독한 연결에 보낸다. */
async function emit(topic: string, payload: unknown) {
  await act(async () => {
    for (const sub of host.subscribers)
      if (sub.topics.includes(topic))
        sub.send({
          method: "events.event",
          params: { subscriptionId: sub.id, projectId: "p1", topic, payload },
        });
  });
}

const changed = (paths: string[], kinds: string[] = paths.map(() => "modified")) =>
  emit("fs.changed", { root: "/work/demo", worktree: null, paths, kinds, rescan: false });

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
        if (["fs.", "openWith.", "lang."].some((p) => m.method.startsWith(p)))
          // 인자 없는 메서드(`lang.list`)는 params 가 null 이다.
          host.calls.push({ method: m.method, params: m.params ?? {} });
        const path = (m.params as { path?: string } | undefined)?.path ?? "";
        const worktree = (m.params as { worktree?: string | null } | undefined)?.worktree;
        if (m.method.startsWith("fs.") && worktree && host.goneWorktrees.has(worktree))
          return send({
            id: m.id,
            error: {
              code: -32602,
              message: "invalid params",
              data: `\`${worktree}\` is not a worktree of project \`p1\``,
            },
          });
        const real = host.links.get(path) ?? path;
        const size = () => host.sizes.get(real) ?? host.files.get(real)!.length;
        const sizeClass = () =>
          size() > 50 * 1024 * 1024
            ? "tooLarge"
            : size() > 5 * 1024 * 1024
              ? "readOnly"
              : "editable";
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
          // 상태바의 브랜치 항목(src/git/branch-state.ts)이 묻는다 — 이 시험은 저장소 없음으로 답한다.
          case "git.refs":
            return reply({
              workTree: null,
              head: null,
              branches: [],
              remoteBranches: [],
              tags: [],
              unsupported: null,
              broken: [],
            });
          case "git.operation":
            return reply({ operation: null });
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
            if (host.stateSetHangs) return;
            const { projectId, state } = m.params as { projectId: string; state: unknown };
            host.states.set(projectId, structuredClone(state));
            return reply(null);
          }
          case "project.claimTrustPrompt":
            return reply(false);
          case "fs.stat":
            if (!host.files.has(real)) return fail(`not found: ${path}`);
            return reply({
              path: real,
              kind: host.links.has(path) ? "symlink" : "file",
              target: host.links.has(path) ? "file" : null,
              size: size(),
              mtimeMs: host.mtimes.get(real) ?? 1,
              readonly: false,
              sizeClass: sizeClass(),
            } satisfies FsStat);
          case "fs.read":
            if (!host.files.has(real)) return fail(`not found: ${path}`);
            return reply({
              path: real,
              size: size(),
              mtimeMs: host.mtimes.get(real) ?? 1,
              offset: 0,
              eof: true,
              version: versionOf(real),
              content: { kind: "text", text: host.files.get(real)! },
              judgment: {
                binary: false,
                encoding: "UTF-8",
                lossy: false,
                bom: null,
                lineEnding: lineEndingOf(host.files.get(real)!),
                longLines: false,
                sizeClass: sizeClass(),
                editable: sizeClass() === "editable",
                highlight: sizeClass() === "editable",
              },
            } satisfies FsRead);
          case "lang.detect": {
            const { files } = m.params as { files: { path: string }[] };
            return reply({
              files: files.map((f) => ({
                language: f.path.endsWith(".rs") ? "Rust" : null,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            } satisfies LangDetectResult);
          }
          case "openWith.run":
            return reply({
              kind: "launched",
              tool: "vscode",
              label: "Visual Studio Code",
              argv: ["/usr/local/bin/code"],
              pid: 1,
            } satisfies OpenWithOutcome);
          case "fs.write": {
            const p = m.params as FsWriteParams;
            if (versionOf(p.path) !== (p.expectedVersion ?? null))
              return send({ id: m.id, error: { code: -32004, message: "conflict", data: null } });
            if (p.content.kind !== "text") return fail("text only");
            host.files.set(p.path, p.content.text);
            host.mtimes.set(p.path, (host.mtimes.get(p.path) ?? 1) + 1);
            return reply({
              path: p.path,
              size: p.content.text.length,
              mtimeMs: host.mtimes.get(p.path)!,
              version: versionOf(p.path)!,
            } satisfies FsWritten);
          }
          case "events.subscribe": {
            const id = next++;
            host.subscribers.push({ send, id, topics: (m.params as { topics: string[] }).topics });
            return reply({ subscriptionId: id });
          }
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

/** 네이티브 메뉴에서 고른 액션을 보낸다(메뉴 accelerator 로 온 ⌘W 등). */
let menuListener: ((action: string) => void) | undefined;
const native = {
  syncMenu: async () => {},
  onMenuAction: (listener: (action: string) => void) => {
    menuListener = listener;
    return () => {
      if (menuListener === listener) menuListener = undefined;
    };
  },
  openSettings: async () => {},
  closeWindow: vi.fn<KeymapNative["closeWindow"]>(async () => {}),
  guardClose: (shouldClose: CloseGuard) => {
    closeGuard = shouldClose;
    return () => {
      if (closeGuard === shouldClose) closeGuard = undefined;
    };
  },
} satisfies KeymapNative;

/** 창의 닫기 요청을 받으면 묻는 함수(`guardClose`). */
type CloseGuard = (beforeAsk?: () => Promise<void>) => Promise<boolean>;
let closeGuard: CloseGuard | undefined;

async function menuAction(action: string) {
  await act(async () => menuListener?.(action));
  await settle();
}

const LIB = "/work/demo/src/lib.rs";
const MAIN = "/work/demo/src/main.rs";
const README = "/work/demo/README.txt";

/** `n` 줄짜리 텍스트. 줄마다 그 줄 번호가 든다. */
function lines(n: number): string {
  return Array.from({ length: n }, (_, i) => `line ${i + 1} — some text`).join("\n");
}

let root: Root | undefined;
let themeStore: ReturnType<typeof createThemeStore> | undefined;
let dock: DockviewApi | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  host.files = new Map([
    [LIB, lines(300)],
    [MAIN, lines(20)],
    [README, "hello"],
  ]);
  host.links = new Map([["/work/demo/link.rs", LIB]]);
  host.sizes = new Map();
  host.mtimes = new Map();
  host.calls = [];
  host.subscribers = [];
  host.states = new Map();
  host.goneWorktrees = new Set();
  host.stateSetHangs = false;
  activeWorktreeStore.setState({ top: undefined });
  native.closeWindow.mockClear();
  localStorage.clear();
});

afterEach(async () => {
  // 시험이 중간에 실패해도 다음 시험으로 넘기지 않는다: 진행 중인 act 를 비우고 나서 내린다.
  await endTest();
  await reactAct(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  closeGuard = undefined;
  menuListener = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function mount() {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "800px";
  document.body.append(element);
  const store = (themeStore = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: () => {},
  }));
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
}

/** 창이 받은 열기 요청(`pitwall <파일>:<줄>:<열>`). */
async function openRequest(file: string, line?: number, col?: number, worktree?: string) {
  await act(async () => projectOpenInbox.push({ file, line, col, worktree }));
  await settle();
}

async function keydown(init: KeyboardEventInit) {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

async function keyup(init: KeyboardEventInit) {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keyup", { bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

async function press(code: string, mods: KeyboardEventInit = {}, key = code) {
  await keydown({ code, key, ...mods });
  await keyup({ code, key });
}

const editorTabs = () =>
  [...document.querySelectorAll<HTMLElement>("[data-editor-tab-header]")].map((e) => ({
    title: e.textContent,
    path: e.title,
    preview: e.dataset.preview !== undefined,
  }));
const activeTabTitle = () =>
  document.querySelector(".dv-active-tab [data-editor-tab-header]")?.textContent ?? undefined;
const views = () =>
  [...document.querySelectorAll<HTMLElement>(".cm-editor")].map((e) => EditorView.findFromDOM(e)!);
const runCalls = () => host.calls.filter((c) => c.method === "openWith.run").map((c) => c.params);

it("opens an open request as a tab with the cursor on that line and column", async () => {
  await mount();
  expect(document.querySelector("[data-testid=editor-empty]")).not.toBeNull();

  await openRequest(LIB, 120, 5);
  expect(editorTabs()).toEqual([{ title: "lib.rs", path: LIB, preview: false }]);
  expect(document.querySelector("[data-testid=editor-empty]")).toBeNull();
  const [view] = views();
  expect(cursorOf(view!)).toEqual({ line: 120, column: 5 });
  expect(view!.state.doc.line(120).text).toBe("line 120 — some text");
  expect(view!.hasFocus).toBe(true);
});

it("gives the view the detected language and reconfigures it on a theme change without a new view", async () => {
  await mount();
  await openRequest(LIB, 4, 1, "/work/demo-wt");
  const detect = host.calls.find((c) => c.method === "lang.detect")!.params;
  expect(detect).toMatchObject({ projectId: "p1", worktree: "/work/demo-wt" });
  expect((detect.files as { path: string; head: string }[])[0]).toMatchObject({ path: LIB });
  const [view] = views();
  expect(view!.state.facet(editorContext)).toMatchObject({ language: "Rust", appearance: "light" });

  await act(async () => themeStore!.getState().setPreference("dark"));
  await settle();
  expect(views()).toEqual([view]);
  expect(view!.state.facet(editorContext)).toMatchObject({ language: "Rust", appearance: "dark" });
  expect(cursorOf(view!)).toEqual({ line: 4, column: 1 });

  // 탭 params 가 바뀌어도(고정) 뷰를 다시 만들지 않는다.
  await runAction("탭 고정/고정 해제");
  expect(views()).toEqual([view]);
});

it("reuses the open tab when the same file comes again, even through a symlink", async () => {
  await mount();
  await openRequest(LIB, 120, 5);
  await openRequest(MAIN);
  expect(activeTabTitle()).toBe("main.rs");

  await openRequest("/work/demo/link.rs", 7, 2);
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs", "main.rs"]);
  expect(activeTabTitle()).toBe("lib.rs");
  const view = EditorView.findFromDOM(
    document.querySelector<HTMLElement>(".dv-groupview .cm-editor")!,
  )!;
  expect(view.state.doc.line(1).text).toBe("line 1 — some text");
  expect(views().map((v) => cursorOf(v))).toContainEqual({ line: 7, column: 2 });
});

it("passes the active tab's file and cursor to openWith.run on ⌘⌥E", async () => {
  await mount();
  await openRequest(LIB, 120, 5);
  await press("KeyE", { metaKey: true, altKey: true }, "´");
  expect(runCalls()).toEqual([
    { projectId: "p1", tool: null, worktree: null, file: LIB, line: 120, column: 5 },
  ]);
});

it("passes the request's worktree to file reads and to openWith.run", async () => {
  await mount();
  await openRequest(LIB, 2, 1, "/work/demo-wt");
  expect(host.calls.find((c) => c.method === "fs.stat")!.params).toMatchObject({
    projectId: "p1",
    worktree: "/work/demo-wt",
    path: LIB,
  });
  await press("KeyE", { metaKey: true, altKey: true }, "´");
  expect(runCalls()[0]).toMatchObject({ worktree: "/work/demo-wt", file: LIB, line: 2 });
});

it("reads queued open requests in their own worktree, switching the tab set for each", async () => {
  // 리뷰의 재현: 창이 마운트되기 전에 두 워크트리의 요청이 쌓인다. 요청마다 그 워크트리로 바꾼다(M1-25) — 문서도 그 요청의
  // 워크트리로 읽는다.
  const statsOf = (path: string) =>
    host.calls.filter((c) => c.method !== "openWith.run" && c.params.path === path);
  projectOpenInbox.push({ worktree: "/work/wt1", file: LIB, line: 3 });
  projectOpenInbox.push({ worktree: "/work/wt2", file: MAIN });
  await mount();
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs"]);
  expect(activeWorktreeStore.getState().top).toBe("/work/wt2");
  // StrictMode 는 개발 중에 문서를 두 번 읽는다 — 몇 번이든 모두 그 요청의 워크트리다.
  const scopes = (path: string) =>
    new Set(statsOf(path).map((c) => `${c.method} ${c.params.worktree}`));
  expect(scopes(LIB)).toEqual(new Set(["fs.stat /work/wt1", "fs.read /work/wt1"]));
  expect(scopes(MAIN)).toEqual(new Set(["fs.stat /work/wt2", "fs.read /work/wt2"]));

  // wt1 로 돌아오면 wt1 의 탭(커서 줄 포함)이 돌아오고, ⌘⌥E · 「Finder 에서 보기」 는 그 탭의 워크트리로 나간다.
  await act(async () => projectOpenInbox.push({ worktree: "/work/wt1" }));
  await settle();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
  expect(cursorOf(views()[0]!).line).toBe(3);
  await press("KeyE", { metaKey: true, altKey: true }, "´");
  await runAction("Finder에서 보기");
  expect(runCalls().map((c) => [c.tool, c.worktree, c.file])).toEqual([
    [null, "/work/wt1", LIB],
    ["finder", "/work/wt1", LIB],
  ]);
});

it("opens the project without a file when no editor tab is open", async () => {
  await mount();
  await press("KeyE", { metaKey: true, altKey: true }, "´");
  expect(runCalls()).toEqual([{ projectId: "p1", tool: null, worktree: null }]);
});

it("splits the active tab to the right, and the two views of one file scroll on their own", async () => {
  await mount();
  await openRequest(LIB, 1, 1);
  await press("Backslash", { metaKey: true }, "\\");
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs", "lib.rs"]);
  const [a, b] = views();
  expect(a).not.toBe(b);
  // 문서는 하나다 — 두 뷰가 같은 텍스트를 나눈다.
  expect(a!.state.doc).toBe(b!.state.doc);
  a!.scrollDOM.scrollTop = 900;
  a!.dispatch({ selection: { anchor: a!.state.doc.line(200).from } });
  expect(b!.scrollDOM.scrollTop).toBe(0);
  expect(cursorOf(b!).line).toBe(1);
});

it("hides an editor's tooltips while another tab covers it and shows them again when it comes back", async () => {
  // 툴팁은 툴팁 층에 있어(tooltip-layer.ts) dockview 가 숨은 탭의 DOM 을 떼어 내도 함께 떨어지지 않는다.
  await mount();
  await openRequest(LIB, 1, 1);
  const lib = views()[0]!;
  const tip: Tooltip = {
    pos: 0,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "pw-test-tip";
      return { dom };
    },
  };
  await act(async () =>
    lib.dispatch({ effects: StateEffect.appendConfig.of(showTooltip.of(tip)) }),
  );
  const host = () => tooltipHostOf(lib)!;
  expect(host().querySelector(".pw-test-tip")).not.toBeNull();
  expect(host().hidden).toBe(false);
  await openRequest(MAIN, 1, 1);
  expect(activeTabTitle()).toBe("main.rs");
  expect(host().hidden).toBe(true);
  await openRequest(LIB, 1, 1);
  expect(activeTabTitle()).toBe("lib.rs");
  expect(host().hidden).toBe(false);
});

it("closes the active tab on ⌘W, the other unpinned tabs on ⌘⌥W, and shows the empty area at the end", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  await openRequest(README);
  // main.rs 를 고정하고 README 로 돌아간다.
  await openRequest(MAIN);
  await runAction("탭 고정/고정 해제");
  await openRequest(README);

  await press("KeyW", { metaKey: true, altKey: true }, "∑");
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs", "README.txt"]);

  await press("KeyW", { metaKey: true }, "w");
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs"]);
  await press("KeyW", { metaKey: true }, "w");
  expect(editorTabs()).toEqual([]);
  expect(document.querySelector("[data-testid=editor-empty]")).not.toBeNull();
});

it("closes the window on ⌘W only when no editor tab is left", async () => {
  await mount();
  await openRequest(LIB);
  await press("KeyW", { metaKey: true }, "w");
  expect(editorTabs()).toEqual([]);
  expect(native.closeWindow).not.toHaveBeenCalled();
  await press("KeyW", { metaKey: true }, "w");
  expect(native.closeWindow).toHaveBeenCalledTimes(1);
});

// 키가 아니라 액션으로 본다 — 탭 웹뷰에서 메뉴에 걸린 키는 메뉴로 온다. `closeWindow` 는 그 탭을 닫는 명령이다(keymap/native.test.ts).
// 사슬의 셋째 칸(새 탭 화면의 「닫기」)은 keymap/keymap-app.test.tsx 가 본다.
it("closes the editor tab, then the project tab, one per 「닫기」", async () => {
  await mount();
  await openRequest(LIB);
  await menuAction("window.close");
  expect(editorTabs()).toEqual([]);
  expect(native.closeWindow).not.toHaveBeenCalled();
  await menuAction("window.close");
  expect(native.closeWindow).toHaveBeenCalledTimes(1);
});

it("closes one tab when ⌘W arrives both as a key and as the menu accelerator", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  await keydown({ code: "KeyW", key: "w", metaKey: true });
  await menuAction("window.close");
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
  expect(native.closeWindow).not.toHaveBeenCalled();
});

it("closes the tab, not the window, when ⌘W during IME composition comes only from the menu", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  // 키맵은 조합 중인 키를 보지 않는다(packages/keymap engine.ts) — 키로는 아무것도 닫히지 않는다.
  await keydown({ code: "KeyW", key: "w", metaKey: true, isComposing: true });
  expect(editorTabs()).toHaveLength(2);
  await menuAction("window.close");
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
  expect(native.closeWindow).not.toHaveBeenCalled();
});

it("closes nothing on ⌘W while a popup of the window is open", async () => {
  await mount();
  await openRequest(LIB);
  const header = document.querySelector<HTMLElement>("[data-editor-tab-header]")!;
  await act(async () => {
    header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await settle();
  expect(document.querySelector("[role=menu]")).not.toBeNull();
  await keydown({ code: "KeyW", key: "w", metaKey: true });
  await menuAction("window.close");
  expect(editorTabs()).toHaveLength(1);
  expect(native.closeWindow).not.toHaveBeenCalled();
});

it("switches to the previously used tab with ⌃Tab when Control is released", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  await openRequest(README);
  expect(activeTabTitle()).toBe("README.txt");

  await keydown({ code: "Tab", key: "Tab", ctrlKey: true });
  expect(document.querySelector("[role=listbox]")?.textContent).toContain("main.rs");
  await keyup({ code: "ControlLeft", key: "Control" });
  expect(document.querySelector("[role=listbox]")).toBeNull();
  expect(activeTabTitle()).toBe("main.rs");

  // ⌃ 를 누른 채 Tab 을 한 번 더 누르면 그다음(가장 오래된) 탭이다.
  await keydown({ code: "Tab", key: "Tab", ctrlKey: true });
  await keydown({ code: "Tab", key: "Tab", ctrlKey: true });
  await keyup({ code: "ControlLeft", key: "Control" });
  expect(activeTabTitle()).toBe("lib.rs");
});

it("says why a file could not be opened", async () => {
  await mount();
  await openRequest("/work/demo/gone.rs", 3);
  expect(editorTabs()).toEqual([]);
  const toasts = toastNodes().map((t) => t.textContent);
  expect(toasts.some((t) => t?.includes("파일을 열지 못했습니다: /work/demo/gone.rs"))).toBe(true);
});

it("does not read a file larger than 50 MiB and opens a 5 MiB+ file read-only", async () => {
  host.sizes.set(MAIN, 60 * MIB);
  host.sizes.set(LIB, 6 * MIB);
  await mount();
  await openRequest(MAIN);
  expect(document.querySelector("[role=status]")?.textContent).toContain("50 MiB가 넘는 파일");
  expect(host.calls.filter((c) => c.method === "fs.read")).toEqual([]);

  await openRequest(LIB);
  expect(document.body.textContent).toContain("5 MiB가 넘는 파일이라 읽기 전용입니다");
  expect(views()[0]!.state.readOnly).toBe(true);
});

// ── 프로젝트 · 워크트리 상태 복원(12-m1-plan M1-25, 결정 M1-D19) ──

/** 가짜 Host 에 저장된 프로젝트 상태. */
const savedState = (project = "p1") =>
  host.states.get(project) as
    | {
        layout?: unknown;
        main?: {
          tabs: { path: string; worktree?: string | null; cursor?: { line: number } }[];
          active?: number;
        };
        worktrees?: Record<string, { tabs: { path: string }[] }>;
      }
    | undefined;

/** 앱을 끄고 다시 띄운다(창의 웹뷰가 새로 뜬다). 저장된 것은 가짜 Host 에 남는다. */
async function restart(project = "p1") {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  activeWorktreeStore.setState({ top: undefined });
  resetWindowFileTree();
  window.history.replaceState(null, "", `/?window=project&project=${project}`);
  await mount();
}

it("brings tabs back once from the worktree's tab set, never from the saved layout", async () => {
  await mount();
  await openRequest(LIB);
  // 레이아웃 저장본에는 탭이 든다(dockview 의 toJSON 그대로). 읽을 때 뺀다 — 탭은 워크트리 묶음이 되살린다.
  await vi.waitFor(
    () => {
      expect(JSON.stringify(savedState()?.layout)).toContain(`"${EDITOR_PANEL}"`);
      expect(savedState()?.main?.tabs.map((t) => t.path)).toEqual([LIB]);
    },
    { timeout: 2000 },
  );
  await restart();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
  // 옛 localStorage 레이아웃은 쓰지 않는다.
  expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
});

it("restores five tabs with the active tab, cursor line and a hidden project panel after a restart", async () => {
  const files = [1, 2, 3, 4, 5].map((n) => `/work/demo/src/f${n}.rs`);
  for (const f of files) host.files.set(f, lines(50));
  await mount();
  for (const [i, f] of files.entries()) await openRequest(f, 10 + i);
  await openRequest(files[2]!, 33, 4);
  await act(async () => dock!.getPanel("project")!.api.close());
  await settle();
  await vi.waitFor(
    () => {
      expect(savedState()?.main?.tabs).toHaveLength(5);
      expect(savedState()?.main?.active).toBe(2);
      expect(savedState()?.main?.tabs[2]?.cursor?.line).toBe(33);
      expect(JSON.stringify(savedState()?.layout)).toContain('"hidden":{"project"');
    },
    { timeout: 2000 },
  );

  await restart("p1");
  expect(editorTabs().map((t) => t.path)).toEqual(files);
  expect(activeTabTitle()).toBe("f3.rs");
  const active = views().find((v) => v.hasFocus) ?? views()[2]!;
  expect(cursorOf(active)).toEqual({ line: 33, column: 4 });
  expect(dock!.getPanel("project")).toBeUndefined();
});

// 한 시험에서 다시 띄움을 세 번 겪으면 길어 위 시험과 나눈다. 여기서는 저장 디바운스를
// 기다리지 않고 창을 닫을 때의 즉시 저장(`closeGuard`)으로 저장본을 만든다 — 디바운스는 위 시험과 「한 번만 되살린다」 시험이 본다.
/** 에디터 그룹마다 든 탭 이름과 앞에 보이는 탭. */
const editorGroups = () =>
  dock!.groups
    .filter((g) => g.panels.some((p) => p.api.component === EDITOR_PANEL))
    .map((g) => [g.panels.map((p) => p.title), g.activePanel?.title]);

const groupBoxes = () =>
  dock!.groups
    .filter((g) => g.panels.some((p) => p.api.component === EDITOR_PANEL))
    .map((g) => [Math.round(g.width), Math.round(g.height)]);

const savedWhen = (check: (main: NonNullable<ReturnType<typeof savedState>>["main"]) => void) =>
  vi.waitFor(() => check(savedState()?.main), { timeout: 2000 });

const panelOf = (title: string) => dock!.panels.find((p) => p.title === title)!;

it("brings the split back after a restart: groups, sizes, front tabs, previews and pins", async () => {
  const files = [1, 2, 3, 4].map((n) => `/work/demo/src/f${n}.rs`);
  for (const f of files) host.files.set(f, lines(50));
  await mount();
  for (const f of files) await openRequest(f, 7);
  await act(async () => void dragTabOnto(panelOf("f3.rs").id, panelOf("f4.rs").group, { x: 255 }));
  await settle();
  await act(async () => void dragTabOnto(panelOf("f4.rs").id, panelOf("f3.rs").group, { y: 595 }));
  await act(async () => {
    const params = (title: string) => panelOf(title).params as Record<string, unknown>;
    panelOf("f3.rs").api.updateParameters({ ...params("f3.rs"), preview: true });
    panelOf("f1.rs").api.updateParameters({ ...params("f1.rs"), preview: true });
    togglePinned(panelOf("f4.rs"));
    panelOf("f1.rs").api.setActive();
    panelOf("f3.rs").group.api.setSize({ width: 300 });
    panelOf("f3.rs").api.setActive();
  });
  const groups = editorGroups();
  const boxes = groupBoxes();
  expect(groups).toEqual([
    [["f1.rs", "f2.rs"], "f1.rs"],
    [["f3.rs"], "f3.rs"],
    [["f4.rs"], "f4.rs"],
  ]);
  // 고정은 마지막에 한 일이다 — 탭을 여는 동안의 중간 저장본이 아니다.
  await savedWhen((main) => {
    expect(main?.tabs.find((t) => t.path === files[3])).toMatchObject({ pinned: true });
    expect(main?.tabs[main.active!]?.path).toBe(files[2]);
  });
  await settle();

  await restart();
  await vi.waitFor(() => expect(editorGroups()).toEqual(groups));
  await settle();
  for (const [i, box] of groupBoxes().entries())
    for (const [j, size] of box.entries()) expect(Math.abs(size - boxes[i]![j]!)).toBeLessThan(3);
  expect(dock!.activePanel?.title).toBe("f3.rs");
  expect(tabParams(panelOf("f1.rs")).preview).toBe(true);
  expect(tabParams(panelOf("f3.rs")).preview).toBe(true);
  expect(tabParams(panelOf("f4.rs")).pinned).toBe(true);
});

it("brings back one file shown in two groups, each at its own cursor", async () => {
  await mount();
  await openRequest(LIB, 5);
  await press("Backslash", { metaKey: true }, "\\");
  await openRequest(LIB, 30);
  await savedWhen((main) => expect(main?.tabs.map((t) => t.cursor?.line)).toEqual([5, 30]));
  await restart();
  await vi.waitFor(() =>
    expect(editorGroups()).toEqual([
      [["lib.rs"], "lib.rs"],
      [["lib.rs"], "lib.rs"],
    ]),
  );
  await vi.waitFor(() => expect(views()).toHaveLength(2));
  expect(views().map((v) => cursorOf(v).line)).toEqual([5, 30]);
});

/** 그 탭을 새 창으로(layout/tab-windows.ts). */
async function popOut(title: string) {
  const windows = fakeTabWindows();
  await act(
    async () =>
      void (await dock!.addPopoutGroup(panelOf(title), { popoutUrl: "/tab-window.html" })),
  );
  await settle();
  expect(panelOf(title).api.location.type).toBe("popout");
  return windows;
}

it("puts the tabs of a separate window into the main window after a restart", async () => {
  const files = [1, 2, 3].map((n) => `/work/demo/src/f${n}.rs`);
  for (const f of files) host.files.set(f, lines(50));
  await mount();
  for (const f of files) await openRequest(f, 7);
  await act(async () => void dragTabOnto(panelOf("f2.rs").id, panelOf("f1.rs").group, { x: 255 }));
  await settle();
  const windows = await popOut("f3.rs");
  await act(async () => {
    togglePinned(panelOf("f3.rs"));
    panelOf("f3.rs").api.setActive();
  });
  await savedWhen((main) => {
    expect(main?.tabs.map((t) => [t.path, (t as { group?: number }).group])).toEqual([
      [files[0], 0],
      [files[1], 1],
      [files[2], 0],
    ]);
    expect(main?.tabs[2]).toMatchObject({ pinned: true, cursor: { line: 7 } });
    expect(main?.active).toBe(2);
  });
  expect(JSON.stringify(savedState()?.layout)).not.toContain("popoutGroups");

  await restart();
  await vi.waitFor(() =>
    expect(editorGroups()).toEqual([
      [["f1.rs", "f3.rs"], "f3.rs"],
      [["f2.rs"], "f2.rs"],
    ]),
  );
  expect(windows.asked).toHaveLength(1);
  expect(panelOf("f3.rs").api.location.type).toBe("grid");
});

it("keeps the view, the unsaved text and its undo in a separate window and back", async () => {
  await mount();
  await openRequest(README);
  await openRequest(MAIN, 3);
  const [view] = views().filter((v) => v.state.facet(editorContext)?.path === MAIN);
  await typeInto(view!, 0, "mine ");
  const windows = await popOut("main.rs");
  const inWindow = windows.windows[0]!.document;
  expect(view!.dom.ownerDocument).toBe(inWindow);
  expect(view!.state.doc.line(1).text).toBe("mine line 1 — some text");
  // 저장하지 않은 글은 본 창을 닫을 때 묻는다.
  let asked = false;
  await act(async () => {
    void closeGuard!(async () => void (asked = true));
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(asked).toBe(true);
  await clickButton(document.body, "취소");
  await act(async () => windows.leaves(0));
  await settle();
  expect(view!.dom.ownerDocument).toBe(document);
  expect(views()).toContain(view);
  expect(view!.state.doc.line(1).text).toBe("mine line 1 — some text");
  await act(async () => void view!.state.facet(editorContext)!.history.undo(view!));
  expect(view!.state.doc.line(1).text).toBe("line 1 — some text");
});

it("gives a separate window its own title and status bar", async () => {
  const other = "/work/demo/tests/main.rs";
  host.files.set(other, lines(20));
  await mount();
  await openRequest(LIB, 2);
  await openRequest(MAIN, 3);
  const windows = await popOut("main.rs");
  const own = windows.windows[0]!;
  const items = (doc: Document) =>
    Object.fromEntries(
      [...doc.querySelectorAll<HTMLElement>("footer [data-status-item]")]
        .filter((el) => el.textContent !== "")
        .map((el) => [el.dataset.statusItem!, el.textContent!]),
    );
  const [here, there] = [() => items(document), () => items(own.document)];
  expect(there().cursor).toMatch(/^3:/);
  expect(here().cursor).toMatch(/^2:/);
  expect([here().language, there().language]).toEqual(["Rust", "Rust"]);
  // 작업 · 연결 · 언어 서버의 상태는 프로젝트 창에만 있다.
  const allowed = ["branch", "cursor", "lineEnding", "encoding", "language"];
  expect(Object.keys(there()).filter((id) => !allowed.includes(id))).toEqual([]);

  // 제목: 저장하지 않은 표시, 이름이 같은 파일이 또 있으면 부모 폴더.
  const project = own.document.title.replace("main.rs — ", "");
  expect(own.document.title).toBe(`main.rs — ${project}`);
  const view = EditorView.findFromDOM(own.document.querySelector<HTMLElement>(".cm-editor")!)!;
  await typeInto(view, 0, "x");
  await settle();
  expect(own.document.title).toBe(`● main.rs — ${project}`);
  await openRequest(other, 7);
  await settle();
  expect(own.document.title).toBe(`● main.rs — src — ${project}`);
  expect(here().cursor).toMatch(/^7:/);
  expect(there().cursor).toMatch(/^1:2/);

  // 한 창에 편집기가 여럿이면 마지막에 쓴 것이다.
  const tab = (path: string) => dock!.panels.find((p) => tabParams(p).path === path)!;
  await act(async () => {
    tab(other).api.moveTo({ group: tab(MAIN).group, position: "right" });
    tab(other).api.setActive();
  });
  await settle();
  expect(there().cursor).toMatch(/^7:/);
  await act(async () => tab(MAIN).api.setActive());
  await settle();
  expect(there().cursor).toMatch(/^1:2/);
  expect(here().cursor).toMatch(/^2:/);
});

it("empties the status bar of a separate window for a tab that is not a file", async () => {
  await mount();
  await openRequest(LIB, 2);
  const spec: DbDocumentSpec = { kind: "flow", tabId: "tab-flow-1", flowId: "reissue" };
  await act(async () => void openTab(dock!, { path: dbDocumentKey(spec), db: spec, title: "x" }));
  await settle();
  const own = (await popOut("x")).windows[0]!;
  await settle();
  expect(own.document.title).toMatch(/^x — /);
  expect(own.document.querySelector("footer")).not.toBeNull();
  for (const id of ["cursor", "line-ending", "encoding", "language"])
    expect(own.document.querySelector(`[data-testid=status-${id}]`), id).toBeNull();
  expect(document.querySelector("[data-testid=status-cursor]")!.textContent).toMatch(/^2:/);
});

it("puts the person into the editor when a request without a line opens a file", async () => {
  await mount();
  await openRequest(LIB, 5);
  await openRequest(MAIN, 3);
  const at = (path: string) => views().find((v) => v.state.facet(editorContext)?.path === path)!;
  expect(at(MAIN).hasFocus).toBe(true);
  // 이미 열려 있는 파일. 보이던 편집기는 탭이 바뀌며 포커스를 잃는다.
  await openRequest(LIB);
  await settle();
  expect(at(LIB).hasFocus).toBe(true);
  expect(cursorOf(at(LIB)).line).toBe(5);
  // 앞에 있는 그 파일 그대로.
  await openRequest(LIB);
  await settle();
  expect(at(LIB).hasFocus).toBe(true);
  // 아직 열지 않은 파일.
  await openRequest(README);
  await settle();
  expect(at(README).hasFocus).toBe(true);
  // 사람이 다른 칸에서 치고 있으면 빼앗지 않는다.
  const field = document.createElement("input");
  document.body.append(field);
  field.focus();
  await openRequest(LIB);
  await settle();
  expect(document.activeElement).toBe(field);
  field.remove();
});

it("closes a group whose saved files are all gone", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  await act(
    async () => void dragTabOnto(panelOf("main.rs").id, panelOf("lib.rs").group, { x: 255 }),
  );
  await savedWhen((main) => expect(main).toMatchObject({ split: { direction: "row" } }));
  host.files.delete(MAIN);
  await restart();
  await settle();
  expect(editorGroups()).toEqual([[["lib.rs"], "lib.rs"]]);
  expect(dock!.groups.filter((g) => g.panels.length === 0)).toEqual([]);
});

it("keeps each project's layout and tabs apart across restarts", async () => {
  await mount();
  await openRequest(LIB, 12);
  await act(async () => dock!.getPanel("project")!.api.close());
  await settle();
  await act(async () => (await closeGuard!()) || undefined);
  expect(savedState()?.main?.tabs).toHaveLength(1);
  expect(JSON.stringify(savedState()?.layout)).toContain('"hidden":{"project"');

  await restart("p2");
  expect(editorTabs()).toEqual([]);
  expect(dock!.getPanel("project")).toBeDefined();
  await openRequest(MAIN, 7);
  await act(async () => (await closeGuard!()) || undefined);
  expect(savedState("p2")?.main?.tabs).toHaveLength(1);

  await restart("p1");
  expect(editorTabs().map((t) => t.path)).toEqual([LIB]);
  expect(cursorOf(views()[0]!).line).toBe(12);
  expect(dock!.getPanel("project")).toBeUndefined();
});

it("restores the other project's tab, cursor line and default layout after a restart", async () => {
  window.history.replaceState(null, "", "/?window=project&project=p2");
  await mount();
  await openRequest(MAIN, 7);
  await act(async () => (await closeGuard!()) || undefined);
  expect(savedState("p2")?.main?.tabs).toHaveLength(1);

  await restart("p2");
  expect(editorTabs().map((t) => t.path)).toEqual([MAIN]);
  expect(cursorOf(views()[0]!).line).toBe(7);
  expect(dock!.getPanel("project")).toBeDefined();
});

it("switches to the other worktree's tabs and brings the first worktree's tabs back", async () => {
  await mount();
  await openRequest(LIB, 5, 1, "/work/wt1");
  await openRequest(README, undefined, undefined, "/work/wt1");
  await openRequest(MAIN, 2, 1, "/work/wt2");
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs"]);

  await act(async () => projectOpenInbox.push({ worktree: "/work/wt1" }));
  await settle();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs", "README.txt"]);
  expect(activeTabTitle()).toBe("README.txt");
  expect(activeWorktreeStore.getState().top).toBe("/work/wt1");

  await act(async () => projectOpenInbox.push({ worktree: "/work/wt2" }));
  await settle();
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs"]);
  expect(cursorOf(views()[0]!).line).toBe(2);
  // 파일 없이 메인 체크아웃으로 돌아오는 요청은 없다(폴더만 다시 열면 바꾸지 않는다) — 파일을 열면 메인 체크아웃이다.
  await openRequest(README);
  expect(activeWorktreeStore.getState().top).toBeUndefined();
  expect(editorTabs().map((t) => t.title)).toEqual(["README.txt"]);
});

it("asks before switching worktrees over unsaved edits: Cancel stays, Don't Save switches", async () => {
  await mount();
  await openRequest(README, undefined, undefined, "/work/wt1");
  await typeInto(views()[0]!, 5, "!");
  await act(async () => projectOpenInbox.push({ worktree: "/work/wt2", file: MAIN }));
  await settle();
  expect(dialog()?.textContent).toContain("README.txt");
  await clickButton(dialog()!, "취소");
  expect(editorTabs().map((t) => t.path)).toEqual([README]);
  expect(activeWorktreeStore.getState().top).toBe("/work/wt1");
  expect(dirtyTabs()).toEqual([README]);

  await act(async () => projectOpenInbox.push({ worktree: "/work/wt2", file: MAIN }));
  await settle();
  await clickButton(dialog()!, "저장 안 함");
  expect(editorTabs().map((t) => t.title)).toEqual(["main.rs"]);
  expect(activeWorktreeStore.getState().top).toBe("/work/wt2");
  expect(writes()).toEqual([]);

  await act(async () => projectOpenInbox.push({ worktree: "/work/wt1" }));
  await settle();
  expect(editorTabs().map((t) => t.title)).toEqual(["README.txt"]);
  expect(views()[0]!.state.doc.toString()).toBe("hello");
});

it("shows a hidden project tab just before it asks about unsaved edits, and not when there are none", async () => {
  await mount();
  await openRequest(MAIN);
  const order: string[] = [];
  const show = async () => void order.push(dialog() ? "shown late" : "shown");
  await act(async () => (await closeGuard!(show)) || undefined);
  expect(order).toEqual([]);

  await typeInto(views()[0]!, 0, "x");
  let answer: Promise<boolean> | undefined;
  await act(async () => void (answer = closeGuard!(show)));
  await settle();
  expect(order).toEqual(["shown"]);
  await clickButton(dialog()!, "취소");
  await expect(answer).resolves.toBe(false);
  expect(dirtyTabs()).toEqual([MAIN]);
});

it("writes the tab set and layout at once when the window is about to close (quit included)", async () => {
  await mount();
  await openRequest(LIB, 40, 2);
  // 모아 쓰기(0.2초 · 0.3초)를 기다리지 않는다 — 닫기 확인이 마저 쓴다.
  let closed: boolean | undefined;
  await act(async () => {
    closed = await closeGuard!();
  });
  expect(closed).toBe(true);
  expect(savedState()?.main?.tabs).toEqual([
    expect.objectContaining({ path: LIB, cursor: { line: 40, column: 2 } }),
  ]);
  expect(savedState()?.layout).toBeDefined();
});

// 기다림은 가짜 시계로 흘린다 — 벽시계로 기다리면 1.5 초가 그대로 시험 시간이 된다. 상한 직전에는 닫히지 않고
// 상한에서 닫히는 것으로 「잠깐만 기다린다」를 본다.
it("closes the window when the Host does not answer the last write, after a short wait", async () => {
  await mount();
  await openRequest(LIB);
  host.stateSetHangs = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let closed: boolean | undefined;
  const closing = closeGuard!().then((c) => (closed = c));
  await act(async () => vi.advanceTimersByTimeAsync(CLOSE_FLUSH_LIMIT_MS - 1));
  expect(closed).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  expect(closed).toBe(true);
  await closing;
});

it("keeps the recent files (⌘E) over a restart, closed tabs and other worktrees included", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(README, undefined, undefined, "/work/wt1");
  await openRequest(MAIN);
  // 메인 체크아웃으로 돌아오면 그 묶음의 LIB 탭이 되살아나고 MAIN 이 더해진다.
  expect(editorTabs().map((t) => t.path)).toEqual([LIB, MAIN]);
  await act(async () => (await closeGuard!()) || undefined);
  // 메인 체크아웃으로 돌아오면 그 묶음의 LIB 탭이 다시 열려 README 보다 앞이다.
  expect((savedState() as { recentFiles?: unknown }).recentFiles).toEqual([
    { path: MAIN },
    { path: LIB },
    { path: README, worktree: "/work/wt1" },
  ]);

  await restart();
  await press("KeyE", { metaKey: true }, "e");
  const recent = [
    ...document.querySelectorAll<HTMLElement>("[data-search-everywhere] [cmdk-item]"),
  ].map((i) => i.getAttribute("data-value"));
  expect(recent).toEqual([`file:${MAIN}`, `file:${LIB}`, `file:${README}`]);
});

/** ⌘E(최근 파일)에서 `path` 를 골라 연다. */
async function pickRecent(path: string) {
  await press("KeyE", { metaKey: true }, "e");
  const selected = () =>
    document
      .querySelector("[data-search-everywhere] [cmdk-item][aria-selected=true]")
      ?.getAttribute("data-value");
  for (let i = 0; i < 5 && selected() !== `file:${path}`; i++) await press("ArrowDown");
  expect(selected()).toBe(`file:${path}`);
  await press("Enter");
}

/** `path` 를 읽은(`fs.read`) 워크트리들. */
const readScopes = (path: string) =>
  new Set(
    host.calls
      .filter((c) => c.method === "fs.read" && c.params.path === path)
      .map((c) => c.params.worktree ?? null),
  );

/** 리뷰의 재현: 메인 LIB → wt1 README → 메인 MAIN → ⌘E 로 wt1 의 README. 메인 묶음에 다른 워크트리의 탭이 든다. */
async function openOtherWorktreeTabFromRecent() {
  await mount();
  await openRequest(LIB);
  await openRequest(README, undefined, undefined, "/work/wt1");
  await openRequest(MAIN);
  // ⌘E 는 활성 워크트리를 바꾸지 않고 그 탭을 연 워크트리로 연다(M1-19).
  await pickRecent(README);
  expect(editorTabs().map((t) => t.path)).toEqual([LIB, MAIN, README]);
  expect(activeWorktreeStore.getState().top).toBeUndefined();
  expect(readScopes(README)).toEqual(new Set(["/work/wt1"]));
  await act(async () => (await closeGuard!()) || undefined);
  expect(savedState()?.main?.tabs.map((t) => [t.path, t.worktree])).toEqual([
    [LIB, undefined],
    [MAIN, undefined],
    [README, "/work/wt1"],
  ]);
}

it("reopens a tab from another worktree in that worktree after a restart and a switch", async () => {
  await openOtherWorktreeTabFromRecent();
  host.calls = [];
  await restart();
  expect(editorTabs().map((t) => t.path)).toEqual([LIB, MAIN, README]);
  expect(readScopes(README)).toEqual(new Set(["/work/wt1"]));
  expect(readScopes(LIB)).toEqual(new Set([null]));

  await act(async () => projectOpenInbox.push({ worktree: "/work/wt2", file: MAIN }));
  await settle();
  expect(editorTabs().map((t) => t.path)).toEqual([MAIN]);
  host.calls = [];
  await openRequest(LIB);
  expect(editorTabs().map((t) => t.path)).toEqual([LIB, MAIN, README]);
  expect(readScopes(README)).toEqual(new Set(["/work/wt1"]));
});

it("says so when a saved tab's worktree is gone, instead of dropping it or opening it in the main checkout", async () => {
  await openOtherWorktreeTabFromRecent();
  host.goneWorktrees.add("/work/wt1");
  host.calls = [];
  await restart();
  expect(editorTabs().map((t) => t.path)).toEqual([LIB, MAIN]);
  await vi.waitFor(() => {
    const toasts = toastNodes().map((t) => t.textContent);
    expect(toasts.some((t) => t?.includes(`파일을 열지 못했습니다: ${README}`))).toBe(true);
  });
  expect(readScopes(README)).not.toContain(null);
});

it("reads a saved tab without a worktree as a tab of its bundle's worktree", async () => {
  host.states.set("p1", {
    version: 1,
    worktrees: { "/work/wt1": { tabs: [{ path: README }], usedAt: 1 } },
  });
  activeWorktreeStore.setState({ top: "/work/wt1" });
  window.history.replaceState(null, "", "/?window=project&project=p1");
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: "/work/wt1" }));
  await settle();
  expect(editorTabs().map((t) => t.path)).toEqual([README]);
  expect(readScopes(README)).toEqual(new Set(["/work/wt1"]));
});

it("skips a saved tab whose file is gone without an open error", async () => {
  await mount();
  await openRequest(LIB);
  await openRequest(MAIN);
  await vi.waitFor(() => expect(savedState()?.main?.tabs).toHaveLength(2), { timeout: 2000 });
  host.files.delete(MAIN);
  host.calls = [];
  await restart();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
  expect(host.calls.filter((c) => c.method === "fs.read" && c.params.path === MAIN)).toEqual([]);
  expect(document.body.textContent).not.toContain("main.rs");
});

// DB 문서 탭(src/db/documents/spec.ts, 14-m3-plan M3-18 · 결정 M3-D13): 워크트리 묶음에 담겨 다시 시작하면 같은 `tabId` 로 되살아나고,
// 되살릴 때 연결 · 세션 RPC 를 부르지 않는다 — 파일이 있는지도 보지 않는다.
it("restores a DB document tab with its tab id after a restart, without any connection RPC", async () => {
  const spec: DbDocumentSpec = {
    kind: "redis",
    tabId: "tab-redis-1",
    connectionId: "redis-local",
    database: "3",
  };
  await mount();
  await openRequest(LIB);
  await act(async () => {
    openTab(dock!, { path: dbDocumentKey(spec), db: spec, title: "redis-local · DB 3" });
  });
  await vi.waitFor(
    () =>
      expect(savedState()?.main?.tabs).toEqual([
        expect.objectContaining({ path: LIB }),
        { path: dbDocumentKey(spec), db: spec, title: "redis-local · DB 3" },
      ]),
    { timeout: 2000 },
  );
  host.calls = [];
  await restart();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs", "redis-local · DB 3"]);
  const restored = dock!.panels.find((p) => tabParams(p).db !== undefined);
  expect(tabParams(restored!).db).toEqual(spec);
  // 그 탭이 앞에 와도(활성) 연결하지 않는다.
  await act(async () => restored!.api.setActive());
  await settle();
  expect(document.querySelector(`[data-redis-document="${restored!.id}"]`)).not.toBeNull();
  expect(
    host.calls.map((c) => c.method).filter((m) => /^db\.(session|kv|query)\./.test(m)),
  ).toEqual([]);
  // 문서 키를 파일로 읽지 않는다 — 파일 문서 · 최근 파일에 들지 않는다.
  expect(host.calls.filter((c) => String(c.params.path ?? "").startsWith("db:"))).toEqual([]);
});

it("splits with a flow tab and brings it back in its own group, running nothing", async () => {
  const spec: DbDocumentSpec = { kind: "flow", tabId: "tab-flow-1", flowId: "reissue" };
  await mount();
  await openRequest(LIB);
  await act(async () => {
    openTab(dock!, { path: dbDocumentKey(spec), db: spec, title: "청구서" });
  });
  await act(
    async () => void dragTabOnto(panelOf("청구서").id, panelOf("lib.rs").group, { x: 255 }),
  );
  const groups = [
    [["lib.rs"], "lib.rs"],
    [["청구서"], "청구서"],
  ];
  expect(editorGroups()).toEqual(groups);
  await savedWhen((main) =>
    expect(main).toMatchObject({
      split: { direction: "row" },
      tabs: [{ path: LIB }, { db: spec, title: "청구서" }],
    }),
  );
  host.calls = [];
  await restart();
  await vi.waitFor(() => expect(editorGroups()).toEqual(groups));
  expect(tabParams(panelOf("청구서")).db).toEqual(spec);
  expect(host.calls.filter((c) => /^flow\.(run|save|answer)|^db\.session/.test(c.method))).toEqual(
    [],
  );
});

it("keys a restored DB document tab by its document, not by the saved path", async () => {
  host.files.set(LIB, "fn lib() {}");
  const spec: DbDocumentSpec = { kind: "redis", tabId: "t-1", connectionId: "c1", database: "0" };
  // 깨진 저장본: DB 탭이 파일 경로를 키로 가졌다.
  host.states.set("p1", {
    version: 1,
    main: { tabs: [{ path: LIB, db: spec, title: "c1 · DB 0" }], usedAt: 1 },
  });
  await mount();
  expect(editorTabs().map((t) => t.title)).toEqual(["c1 · DB 0"]);
  // 그 파일을 열면 DB 탭이 아니라 파일 탭이 생긴다.
  await openRequest(LIB);
  expect(editorTabs().map((t) => t.title)).toEqual(["c1 · DB 0", "lib.rs"]);
});

it("drops a saved DB document tab whose shape is broken, keeping the rest", async () => {
  host.files.set(LIB, "fn lib() {}");
  host.states.set("p1", {
    version: 1,
    main: {
      tabs: [
        { path: "db:redis:x", db: { kind: "redis", tabId: "x", connectionId: "", database: "0" } },
        { path: "db:nope:y", db: { kind: "nope", tabId: "y" } },
        { path: LIB },
      ],
      usedAt: 1,
    },
  });
  await mount();
  expect(editorTabs().map((t) => t.title)).toEqual(["lib.rs"]);
});

it("opens the default layout when the saved project state is broken", async () => {
  for (const broken of [
    { version: 1, layout: { version: 1, layout: { grid: 3, panels: {} } } },
    { version: 99, layout: {} },
    { version: 1, main: { tabs: "nope" } },
  ]) {
    host.states.set("p1", broken);
    await restart();
    expect(dock!.getPanel("project")).toBeDefined();
    expect(dock!.getPanel("terminal")).toBeDefined();
    expect(editorTabs()).toEqual([]);
  }
});

it("moves the old localStorage layout into the first project once and removes it", async () => {
  await mount();
  await act(async () => dock!.getPanel("project")!.api.close());
  await vi.waitFor(
    () => expect(JSON.stringify(savedState()?.layout)).toContain('"hidden":{"project"'),
    { timeout: 2000 },
  );
  const old = JSON.stringify(savedState()!.layout);
  host.states = new Map();
  localStorage.setItem(LAYOUT_STORAGE_KEY, old);

  await restart("p1");
  expect(dock!.getPanel("project")).toBeUndefined();
  await vi.waitFor(() => expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull(), {
    timeout: 2000,
  });
  // grid 의 `size` 는 읽지 않는 값이다(칸 크기는 저장본의 `sizes`, project-layout.ts `openLayout`) — 숨은 칸의 것은 열 때마다 다르다.
  const unsized = (layout: string) => layout.replace(/"size":[\d.]+/g, '"size":0');
  expect(unsized(JSON.stringify(savedState("p1")?.layout))).toBe(unsized(old));

  await restart("p2");
  expect(dock!.getPanel("project")).toBeDefined();
});

// ── 레이아웃 액션(10-ui 「툴 윈도우 · 창」, M1-25) ──

/** 툴 윈도우의 내용에 포커스를 둔다(클릭한 것처럼). */
async function focusToolWindow(id: string) {
  await act(async () => showPanel(dock!, id));
  await settle();
  await act(async () => document.querySelector<HTMLElement>(`[data-tool-window="${id}"]`)!.focus());
}

const focusedToolWindowId = () =>
  document.activeElement?.closest("[data-tool-window]")?.getAttribute("data-tool-window");

it("goes back to the editor on Esc from a tool window, but not from an input, a popup or IME composition", async () => {
  await mount();
  await openRequest(MAIN, 2, 1);
  const [view] = views();
  await focusToolWindow("notifications");
  expect(view!.hasFocus).toBe(false);

  // 한글 조합 중의 Esc 는 조합만 취소한다 — 키맵은 보지 않는다.
  await keydown({ code: "Escape", key: "Escape", isComposing: true });
  expect(focusedToolWindowId()).toBe("notifications");
  // 툴 윈도우 안의 입력 칸(검색 칸 등)의 Esc 는 그 칸의 것이다.
  const input = document.createElement("input");
  document.querySelector("[data-tool-window=notifications]")!.append(input);
  await act(async () => input.focus());
  await keydown({ code: "Escape", key: "Escape" });
  expect(document.activeElement).toBe(input);
  input.remove();
  await focusToolWindow("notifications");
  // 창의 팝업(액션 찾기)이 열려 있으면 Esc 는 팝업이 받는다.
  await press("KeyA", { metaKey: true, shiftKey: true }, "a");
  expect(document.querySelector("[cmdk-input]")).not.toBeNull();
  await act(async () =>
    document.querySelector<HTMLElement>("[data-tool-window=notifications]")!.focus(),
  );
  await keydown({ code: "Escape", key: "Escape" });
  expect(view!.hasFocus).toBe(false);
  await settle();

  await focusToolWindow("notifications");
  await press("Escape");
  expect(view!.hasFocus).toBe(true);
  expect(activeTabTitle()).toBe("main.rs");
});

it("jumps to the last tool window on F12 and hides every tool window dock on ⌘⇧F12", async () => {
  await mount();
  await openRequest(MAIN);
  await focusToolWindow("notifications");
  await press("Escape");
  expect(views()[0]!.hasFocus).toBe(true);

  await press("F12");
  await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
  expect(dock!.activePanel?.id).toBe("notifications");
  expect(focusedToolWindowId()).toBe("notifications");

  // 숨긴 툴 윈도우도 F12 가 다시 연다.
  await act(async () => dock!.getPanel("notifications")!.api.close());
  await settle();
  await press("F12");
  expect(dock!.getPanel("notifications")).toBeDefined();

  // 툴 윈도우 바로 띄운 것도 센다 — 포커스는 에디터에 남아 있어도.
  await act(async () => views()[0]!.focus());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('nav button[aria-label="에이전트 활동"]')!.click(),
  );
  await act(async () => views()[0]!.focus());
  await press("F12");
  expect(dock!.activePanel?.id).toBe("agent");

  await press("F12", { metaKey: true, shiftKey: true });
  expect(DOCKS.filter((d) => isDockOpen(dock!, d))).toEqual([]);
});

it("moves the edge of the focused tool window's dock with ⌃⌥⇧ arrows, only from a tool window", async () => {
  await mount();
  await openRequest(MAIN);
  await act(async () => openDocks(dock!));
  // happy-dom 은 요소 크기가 없다 — 도킹 영역의 크기를 직접 준다.
  await act(async () => dock!.layout(1280, 800));
  const sizes = () => {
    const [left, right] = (["leftTop", "rightTop"] as const).map((d) => dockGroup(dock!, d)!);
    return [left!.width, left!.height, right!.width];
  };
  const [left, top, right] = sizes() as [number, number, number];
  await focusToolWindow("notifications");
  const mods = { ctrlKey: true, altKey: true, shiftKey: true };
  await press("ArrowLeft", mods, "ArrowLeft");
  await press("ArrowLeft", mods, "ArrowLeft");
  await press("ArrowRight", mods, "ArrowRight");
  // 오른쪽 위 칸이 혼자 보이면 ↑ 는 엇갈린 화살표라 아무것도 하지 않는다.
  await press("ArrowUp", mods, "ArrowUp");
  expect(sizes()).toEqual([left, top, right + 20]);

  await focusToolWindow("project");
  await press("ArrowRight", mods, "ArrowRight");
  // 왼쪽은 위(프로젝트) · 아래(구조) 칸이 다 보인다 — ↓ 가 그 사이 분할선을 내려 위 칸을 늘린다.
  await press("ArrowDown", mods, "ArrowDown");
  const moved = [left + 20, top + 20, right + 20];
  expect(sizes()).toEqual(moved);
  // 툴 윈도우 안의 입력 칸(트리의 빠른 검색 등)에서는 그 칸의 키다(Win/Linux 의 Ctrl+Shift+←→ 는 단어 선택).
  const input = document.createElement("input");
  document.querySelector("[data-tool-window=project]")!.append(input);
  await act(async () => input.focus());
  await press("ArrowRight", mods, "ArrowRight");
  input.remove();
  expect(sizes()).toEqual(moved);

  // 에디터에서는 이 키를 가져가지 않는다(Win/Linux 의 Ctrl+Shift+←→ 는 단어 선택이다).
  await act(async () => views()[0]!.focus());
  await press("ArrowLeft", mods, "ArrowLeft");
  expect(sizes()).toEqual(moved);
});

/** 액션 찾기(⌘⇧A)에서 `label` 로 시작하는 항목을 고른다. */
async function runAction(label: string) {
  await press("KeyA", { metaKey: true, shiftKey: true }, "a");
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, label);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const item = [...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) =>
    e.textContent?.startsWith(label),
  );
  if (!item) throw new Error(`액션 ${label} 이 없다`);
  await act(async () => item.click());
  await settle();
}

// ── 편집 · 저장 · 외부 변경(12-m1-plan M1-13) ──

/**
 * 사용자가 친 것처럼 뷰에 넣는다(happy-dom 은 contenteditable 입력을 흉내 내지 않는다). 포커스를 먼저 뺀다 — happy-dom 은
 * `selectionchange` 를 브라우저와 달리 선택을 쓰는 자리에서 바로 내서, 포커스된 뷰가 자기 갱신 중에 다시 갱신하려다 던진다.
 */
async function typeInto(view: EditorView, at: number, insert: string) {
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () =>
    view.dispatch({
      changes: { from: at, insert },
      selection: { anchor: at + insert.length },
      userEvent: "input.type",
    }),
  );
  await settle();
}

const writes = () => host.calls.filter((c) => c.method === "fs.write").map((c) => c.params);
const dirtyTabs = () =>
  [...document.querySelectorAll<HTMLElement>("[data-editor-tab-header][data-dirty]")].map(
    (e) => e.title,
  );
const banner = () => document.querySelector<HTMLElement>("[data-testid=disk-banner]");
const dialog = () => document.querySelector<HTMLElement>("[data-testid=unsaved-dialog]");

async function clickButton(scope: ParentNode, text: string) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === text,
  );
  if (!button) throw new Error(`단추 ${text} 가 없다`);
  await act(async () => button.click());
  await settle();
}

it("edits, marks the tab unsaved and saves on ⌘S with the version it read, once for key and menu", async () => {
  await mount();
  await openRequest(MAIN, 2, 1);
  const [view] = views();
  expect(view!.state.readOnly).toBe(false);
  const read = versionOf(MAIN);
  await typeInto(view!, view!.state.doc.line(2).from, "// ");
  expect(dirtyTabs()).toEqual([MAIN]);

  await keydown({ code: "KeyS", key: "s", metaKey: true });
  await menuAction("editor.save");
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({
    projectId: "p1",
    path: MAIN,
    expectedVersion: read,
    content: { kind: "text" },
  });
  expect(host.files.get(MAIN)!.split("\n")[1]).toBe("// line 2 — some text");
  expect(dirtyTabs()).toEqual([]);
});

it("keeps undo history, the selection, unsaved text and the pin when a tab is dragged to a new group", async () => {
  await mount();
  await openRequest(MAIN);
  await openRequest(LIB, 10, 1);
  const panel = dock!.panels.find(
    (p) => (p.params as { path?: string } | undefined)?.path === LIB,
  )!;
  await act(async () => togglePinned(panel));
  const before = views()[0]!;
  await typeInto(before, before.state.doc.line(10).from, "edited ");
  await act(async () =>
    before.dispatch({
      selection: { anchor: before.state.doc.line(12).from, head: before.state.doc.line(12).to },
    }),
  );
  const from = panel.group;
  // 내용의 오른쪽 끝에 놓는다.
  await act(async () => void dragTabOnto(panel.id, from, { x: 255 }));
  await settle();
  expect(from.panels.map((p) => p.title)).toEqual(["main.rs"]);
  expect(panel.group.panels).toEqual([panel]);
  expect(tabParams(panel).pinned).toBe(true);

  const after = views().find((v) => v === before);
  expect(after!.state.doc.line(10).text).toBe("edited line 10 — some text");
  expect(after!.state.selection.main).toMatchObject({
    from: after!.state.doc.line(12).from,
    to: after!.state.doc.line(12).to,
  });
  expect(dirtyTabs()).toEqual([LIB]);

  // undo 기록이 옮긴 뒤에도 이어진다. undo 는 창의 키맵 액션(`editor.undo`)이고 키맵은 userAgent 로 macOS 다 — ⌘Z(포커스는
  // typeInto 의 이유로 뺀 채 키를 보내므로 활성 탭이 대상이다).
  after!.contentDOM.blur();
  await act(async () => {
    after!.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        code: "KeyZ",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await settle();
  expect(after!.state.doc.line(10).text).toBe("line 10 — some text");
  expect(dirtyTabs()).toEqual([]);
});

it("shows an edit in the other group's view of the same file at once", async () => {
  await mount();
  await openRequest(LIB, 1, 1);
  await press("Backslash", { metaKey: true }, "\\");
  const [a, b] = views();
  await typeInto(a!, 0, "x");
  expect(b!.state.doc.line(1).text).toBe("xline 1 — some text");
  expect(dirtyTabs()).toEqual([LIB, LIB]);
});

it("asks before closing the last tab of an unsaved file: Cancel keeps it, Don't Save closes", async () => {
  await mount();
  await openRequest(MAIN);
  await openRequest(README);
  const view = views().find((v) => v.state.doc.toString() === "hello")!;
  await typeInto(view, 5, "!");

  await press("KeyW", { metaKey: true }, "w");
  expect(dialog()?.textContent).toContain("README.txt");
  await clickButton(dialog()!, "취소");
  expect(dialog()).toBeNull();
  expect(editorTabs().map((t) => t.path)).toEqual([MAIN, README]);

  await press("KeyW", { metaKey: true }, "w");
  await clickButton(dialog()!, "저장 안 함");
  expect(editorTabs().map((t) => t.path)).toEqual([MAIN]);
  expect(writes()).toEqual([]);
  expect(host.files.get(README)).toBe("hello");
});

it("saves and then closes when Save is chosen, and asks also for the tab's close button", async () => {
  await mount();
  await openRequest(README);
  await typeInto(views()[0]!, 5, "!");
  const close = document.querySelector<HTMLElement>(
    "[data-editor-tab-header] .dv-default-tab-action",
  )!;
  await act(async () => close.click());
  await settle();
  expect(dialog()).not.toBeNull();
  await clickButton(dialog()!, "저장");
  expect(host.files.get(README)).toBe("hello!");
  expect(editorTabs()).toEqual([]);
});

it("names the tab's close button with its shortcut, in the place of the tab's path", async () => {
  await mount();
  await openRequest(README);
  const tab = document.querySelector<HTMLElement>("[data-editor-tab-header]")!;
  const close = tab.querySelector<HTMLElement>(".dv-default-tab-action")!;
  expect(tooltipOf(close)).toBe("탭 닫기 (⌘W)");
  expect(close.getAttribute("aria-label")).toBe("탭 닫기");
  // 네이티브 툴팁은 조상의 `title` 도 띄운다 — × 위에서는 탭의 경로를 걷는다.
  expect(tab.title).toBe(README);
  const over = (el: Element) =>
    act(async () => void el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
  await over(close);
  expect(tab.hasAttribute("title")).toBe(false);
  await over(tab);
  expect(tab.title).toBe(README);
});

it("does not ask when another tab still shows the unsaved file", async () => {
  await mount();
  await openRequest(README);
  await press("Backslash", { metaKey: true }, "\\");
  await typeInto(views()[0]!, 0, "> ");
  await press("KeyW", { metaKey: true }, "w");
  expect(dialog()).toBeNull();
  expect(editorTabs()).toHaveLength(1);
  expect(dirtyTabs()).toEqual([README]);
});

it("asks before the window closes with an unsaved tab (⑤)", async () => {
  await mount();
  await openRequest(README);
  expect(await act(() => closeGuard!())).toBe(true);

  await typeInto(views()[0]!, 0, "> ");
  let answer: Promise<boolean> | undefined;
  await act(async () => {
    answer = closeGuard!();
  });
  await settle();
  expect(dialog()?.textContent).toContain("README.txt");
  await clickButton(dialog()!, "취소");
  expect(await answer).toBe(false);

  await act(async () => {
    answer = closeGuard!();
  });
  await settle();
  await clickButton(dialog()!, "저장 안 함");
  expect(await answer).toBe(true);
});

it("shows an external change within 500 ms and keeps the cursor line when nothing is unsaved (①)", async () => {
  await mount();
  await openRequest(LIB, 150, 4);
  const [view] = views();
  const next = host.files.get(LIB)!.split("\n");
  next[9] = "line 10 — changed by an agent";
  next[279] = "line 280 — changed by an agent";
  putFile(LIB, next.join("\n"));

  const started = performance.now();
  await changed([LIB]);
  await vi.waitFor(() => expect(view!.state.doc.line(10).text).toBe(next[9]), { timeout: 500 });
  const took = performance.now() - started;
  expect(took).toBeLessThan(500);
  expect(cursorOf(view!)).toEqual({ line: 150, column: 4 });
  expect(views()).toEqual([view]);
  expect(banner()).toBeNull();
});

it("shows the banner for an external change over unsaved edits, and Compare shows both side by side (②)", async () => {
  await mount();
  await openRequest(MAIN);
  const [view] = views();
  await typeInto(view!, 0, "mine ");
  putFile(MAIN, "theirs\n");
  await changed([MAIN]);
  await vi.waitFor(() => expect(banner()?.dataset.disk).toBe("changed"));
  const line = banner()!.querySelector("span")!;
  expect(line.dataset.tooltip).toBe(line.textContent);
  expect(view!.state.doc.line(1).text).toBe("mine line 1 — some text");

  await clickButton(banner()!, "비교");
  const compare = document.querySelector<HTMLElement>("[data-testid=disk-compare]")!;
  const sides = [...compare.querySelectorAll<HTMLElement>(".cm-editor")].map((e) =>
    EditorView.findFromDOM(e)!.state.doc.toString(),
  );
  expect(sides).toEqual([view!.state.doc.toString(), "theirs\n"]);

  await clickButton(banner()!, "디스크 버전 사용");
  expect(banner()).toBeNull();
  expect(document.querySelector("[data-testid=disk-compare]")).toBeNull();
  expect(view!.state.doc.toString()).toBe("theirs\n");
  expect(dirtyTabs()).toEqual([]);
});

it("draws the disk comparison's tooltips over its tab in the tooltip layer and hides them while another tab covers it", async () => {
  // 툴팁 층(./tooltip-layer.ts — 16-m5-plan M5-21): 비교 화면의 두 쪽도 패널 경계에 잘리지 않고, 탭이 가려지면 함께 숨는다.
  await mount();
  await openRequest(MAIN);
  const [view] = views();
  await typeInto(view!, 0, "mine ");
  putFile(MAIN, "theirs\n");
  await changed([MAIN]);
  await vi.waitFor(() => expect(banner()?.dataset.disk).toBe("changed"));
  await clickButton(banner()!, "비교");
  const compare = document.querySelector<HTMLElement>("[data-testid=disk-compare]")!;
  const tab = compare.closest("[data-editor-tab]")!;
  const sides = [...compare.querySelectorAll<HTMLElement>(".cm-editor")].map((e) =>
    EditorView.findFromDOM(e)!,
  );
  expect(sides).toHaveLength(2);
  const hosts = [];
  for (const side of sides) {
    const tip = await act(async () => showTestTooltip(side));
    hosts.push(expectOnTooltipLayer(side, tip, tab));
  }
  expect(new Set(hosts).size).toBe(2);
  expect(hosts.map((h) => h.getAttribute("data-keymap-context"))).toEqual([
    "editorFocus",
    "editorFocus",
  ]);
  expect(hosts.map((h) => h.hidden)).toEqual([false, false]);
  await openRequest(LIB, 1, 1);
  expect(activeTabTitle()).toBe("lib.rs");
  expect(hosts.map((h) => h.hidden)).toEqual([true, true]);
  await openRequest(MAIN, 1, 1);
  // 미저장 표시(●)가 붙은 그 탭이다.
  expect(activeTabTitle()).toBe("●main.rs");
  expect(document.querySelector("[data-testid=disk-compare]")).toBe(compare);
  expect(hosts.map((h) => h.hidden)).toEqual([false, false]);
});

it("stops ⌘S with a conflict and the banner after a change the watch missed (③)", async () => {
  await mount();
  await openRequest(MAIN);
  await typeInto(views()[0]!, 0, "mine ");
  putFile(MAIN, "theirs\n"); // fs.changed 없이

  await press("KeyS", { metaKey: true }, "s");
  await vi.waitFor(() => expect(banner()?.dataset.disk).toBe("changed"));
  expect(host.files.get(MAIN)).toBe("theirs\n");
  expect(dirtyTabs()).toEqual([MAIN]);

  await clickButton(banner()!, "내 편집 유지");
  await press("KeyS", { metaKey: true }, "s");
  expect(host.files.get(MAIN)!.startsWith("mine line 1")).toBe(true);
  expect(dirtyTabs()).toEqual([]);
});

it("keeps CRLF line endings when a CRLF file is edited and saved (④)", async () => {
  host.files.set(README, "one\r\ntwo\r\n");
  await mount();
  await openRequest(README);
  const [view] = views();
  await typeInto(view!, view!.state.doc.line(2).to, "!");
  await press("KeyS", { metaKey: true }, "s");
  expect(host.files.get(README)).toBe("one\r\ntwo!\r\n");
});

it("does not raise the banner for its own save coming back as fs.changed", async () => {
  await mount();
  await openRequest(MAIN);
  await typeInto(views()[0]!, 0, "x");
  await press("KeyS", { metaKey: true }, "s");
  await changed([MAIN]);
  await settle();
  expect(banner()).toBeNull();
  expect(dirtyTabs()).toEqual([]);
});

it("turns a preview tab into a normal tab when its file gets an unsaved edit", async () => {
  await mount();
  await openRequest(README);
  // 파일 트리(M1-14)의 미리보기 열기 대신 탭 params 를 미리보기로 둔다.
  const panel = dock!.panels.find((p) => p.api.component === EDITOR_PANEL)!;
  await act(async () => panel.api.updateParameters({ ...panel.params, preview: true }));
  await settle();
  expect(editorTabs()[0]).toMatchObject({ preview: true });
  await typeInto(views()[0]!, 0, "x");
  expect(editorTabs()[0]).toMatchObject({ preview: false });
});

// 끄는 동안 문서가 바뀌거나 뷰가 다시 구성될 수 있다: 디스크에서 다시 읽음, 통째로 다시 읽음(뷰를 새로 만든다), 언어 서버가 붙거나
// 테마가 바뀜(context 가 바뀐다). 그 일을 끌기의 단계 사이에 자리를 바꿔 가며 끼운다. 옮기지 못하는 것은 괜찮고, 잃는 것은 안 된다.
it("never loses dragged text to a document that changes during the drag", async () => {
  // happy-dom 은 `selectionchange` 를 선택을 쓰는 자리에서 바로 낸다(`typeInto` 의 주석). 브라우저는 나중에 낸다.
  const early = (e: Event) => e.stopImmediatePropagation();
  document.addEventListener("selectionchange", early, true);
  onTestFinished(() => document.removeEventListener("selectionchange", early, true));
  const token = "DRAGGED";
  const from = `one\n${token}\nthree\n`;
  const to = "alpha\nbeta\n";
  host.files.set(LIB, from);
  host.files.set(MAIN, to);
  await mount();
  await openRequest(MAIN);
  await openRequest(LIB);
  await runAction("오른쪽으로 분할");
  const shows = (view: EditorView, path: string) =>
    view.state.facet(editorContext)?.path === path && view.dom.isConnected;
  const viewOf = (path: string) => views().find((v) => shows(v, path))!;
  // 옮겨 갈 그룹에는 다른 파일만 보인다.
  await openRequest(MAIN);
  expect([viewOf(LIB), viewOf(MAIN)].map(Boolean)).toEqual([true, true]);

  const source = () => viewOf(LIB);
  const target = () => viewOf(MAIN);
  vi.spyOn(EditorView.prototype, "posAtCoords").mockImplementation((() => 0) as never);
  vi.spyOn(EditorView.prototype, "posAndSideAtCoords").mockImplementation((() => ({
    pos: source().state.doc.toString().indexOf(token) + 1,
    assoc: 1,
  })) as never);
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue(null);
  document.elementFromPoint = () => target().contentDOM;
  const fire = (type: string, x: number, on: EditorView) => {
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: 5, pointerId: 1 };
    on.contentDOM.dispatchEvent(
      type === "mousedown"
        ? new MouseEvent(type, { detail: 1, ...init })
        : new PointerEvent(type, init),
    );
  };
  const steps = [
    () => (fire("pointerdown", 1, source()), fire("mousedown", 1, source())),
    () => fire("pointermove", 20, source()),
    () => fire("pointermove", 40, target()),
    () => fire("pointerup", 40, target()),
  ];
  const reread = (path: string, text: string) => () => {
    putFile(path, text);
    void changed([path]);
  };
  let dark = false;
  const meanwhile: Record<string, () => void> = {
    nothing: () => {},
    "the original is re-read": reread(LIB, `zero\n${from}`),
    "the target is re-read": reread(MAIN, `zero\n${to}`),
    "the original is loaded anew": reread(LIB, `zero\r\n${from}`),
    "the target is loaded anew": reread(MAIN, `zero\r\n${to}`),
    "the editors are configured anew": () => {
      dark = !dark;
      void act(async () => themeStore!.getState().setPreference(dark ? "dark" : "light"));
    },
  };
  const count = (view: EditorView) => view.state.doc.toString().split(token).length - 1;
  // 두 문서를 처음 글로 되돌리고 끌 글을 고른다: 다른 글(`junk`)을 디스크에 두고 배너에서 받아 저장하지 않은 편집을 버린 뒤, 처음 글을
  // 읽힌다.
  const reset = async (junk: string) => {
    for (const path of [LIB, MAIN]) {
      putFile(path, junk);
      await act(async () => viewOf(path).dispatch({ changes: { from: 0, insert: "x" } }));
    }
    await changed([LIB, MAIN]);
    const banners = () => [...document.querySelectorAll<HTMLElement>("[data-testid=disk-banner]")];
    await vi.waitFor(() => expect(banners()).toHaveLength(2));
    for (const banner of banners()) await clickButton(banner, "디스크 버전 사용");
    putFile(LIB, from);
    putFile(MAIN, to);
    await changed([LIB, MAIN]);
    await vi.waitFor(() =>
      expect([source(), target()].map((v) => v.state.doc.toString())).toEqual([from, to]),
    );
    const at = from.indexOf(token);
    await act(async () =>
      source().dispatch({ selection: { anchor: at, head: at + token.length } }),
    );
  };
  const results: Record<string, Set<string>> = {};
  for (const [name, happens] of Object.entries(meanwhile))
    for (let step = 0; step < steps.length; step++)
      for (const wait of [undefined, 20]) {
        if (name === "nothing" && (step > 0 || wait !== undefined)) continue;
        await reset(`${name} ${step} ${wait}`);
        for (const [i, go] of steps.entries()) {
          if (i === step) {
            happens();
            if (wait !== undefined) await act(async () => new Promise((r) => setTimeout(r, wait)));
          }
          go();
        }
        await settle();
        const left = [count(source()), count(target())] as const;
        expect(left[0] + left[1], `${name}, step ${step}, ${wait} ms`).toBeGreaterThan(0);
        (results[name] ??= new Set()).add(left.join(" → "));
      }
  expect([...results.nothing!]).toEqual(["0 → 1"]);
  // 끼운 일이 정말 끌기 도중에 일어났다: 원본이 바뀌면 그만둔다.
  for (const name of ["the original is re-read", "the original is loaded anew"])
    expect([...results[name]!], name).toContain("1 → 0");

  // 넣을 수 없는 문서에 놓으면 아무것도 바뀌지 않고 알린다.
  await reset("refuse");
  const refuse = EditorState.changeFilter.of(() => false);
  await act(async () => target().dispatch({ effects: StateEffect.appendConfig.of(refuse) }));
  await act(async () => steps.forEach((go) => go()));
  await settle();
  expect([source(), target()].map((v) => v.state.doc.toString())).toEqual([from, to]);
  expect(toastNodes().map((n) => n.textContent)).toContainEqual(
    expect.stringContaining("고른 글을 놓지 못했습니다"),
  );
}, 60_000);
