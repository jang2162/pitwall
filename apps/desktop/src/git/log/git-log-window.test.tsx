// @vitest-environment happy-dom
// Git 로그 툴 윈도우(13-m2-plan M2-14)를 프로젝트 창(App kind="project")에 가짜 Host 를 붙여 본다: ⌘9 로 열고 `git.log` 를 받아
// canvas 에 화면 범위만 그리고, 테마 전환에 다시 칠하고, 필터 바 · 브랜치 패널의 값이 `git.log` 의 `refs` · `filter` 로 그대로 가고,
// 고르기 · 상세 · 여럿을 고른 합친 변경 · 비교, 우클릭의 쓰기(브랜치 · cherry-pick · reset 확인 · 되돌리기), 라벨 끌어 놓기, ref 바뀜에 다시 받기.
// canvas 는 기록기(testing.ts)로 바꿔 그린 것을 본다. M2-15 의 액션(`git.showCommit` 등)은 레지스트리에 가짜로 둔다.

import { captureCopies } from "../../test-support/copied-files";
import { TOAST } from "../../test-support/toasts";
import { ActionRegistry } from "@pitwall/keymap";
import type {
  ConfigView,
  GitRefs,
  HostInfo,
  KeymapFile,
  LogChunk,
  LogRow,
  Project,
  ProjectTrust,
} from "@pitwall/rpc-client";
import { ERROR_CODE } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { ariaTreeProblems } from "../../test-support/aria-tree";
import defaultTheme from "../../../../../extensions/theme-default/themes/default.json";
import { App } from "../../App";
import { resetWindowFileTree } from "../../file-tree/project-view";
import type { KeymapNative } from "../../keymap/native";
import { activeWorktreeStore } from "../../open-with/active-worktree";
import { documentThemeApplier } from "../../theme/adapters";
import { createThemeStore, type ThemeStore } from "../../theme/theme-store";
import { ThemeStoreProvider } from "../../theme/theme-switcher";
import { parseTheme } from "../../theme/tokens";
import { resetWindowBranch } from "../branch-state";
import { menuClosed } from "../../test-support/menu";
import { expectRovingToolbar } from "../../test-support/toolbar";
import { resetWindowGitStatus } from "../git-status";
import { COMBINED_DELAY_MS } from "./commit-detail";
import { DEBOUNCE_MS } from "./filter-bar";
import { ROW_HEIGHT } from "./graph-render";
import { fixtureRows, hashOf, RecordingContext } from "./testing";
import { act, endTest, it } from "../../test-support/ended-test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  rows: [] as unknown[],
  /** 있으면 `git.log` 의 행을 이것으로 고른다(없거나 `undefined` 를 돌려주면 `rows`). 브랜치 거르기에서 빠지는 커밋을 흉내 낸다. */
  logRows: undefined as ((params: Record<string, unknown>) => unknown[] | undefined) | undefined,
  /** 메서드 → 답(없으면 기본). 함수면 params 로 부른다. */
  answers: new Map<string, unknown>(),
  emit: (_topic: string, _payload: unknown) => {},
}));

vi.mock("../../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../../keymap/default-keymap");
  const { i18nState } = await import("../../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      const subs = new Map<number, { projectId?: string; topics: string[] }>();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      const project: Project = {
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
      };
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const params = (m.params ?? {}) as Record<string, unknown>;
        if (m.method.startsWith("git.")) host.calls.push({ method: m.method, params });
        const answer = host.answers.get(m.method);
        if (answer !== undefined) {
          const value =
            typeof answer === "function" ? (answer as (p: unknown) => unknown)(params) : answer;
          if (value && typeof value === "object" && "error" in value)
            return send({ id: m.id, error: (value as { error: unknown }).error });
          return reply(value);
        }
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
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "task.list":
            return reply([]);
          case "project.get":
            return reply(project);
          case "project.trust":
            return reply({
              projectId: "p1",
              ownerId: "p1",
              state: "trusted",
            } satisfies ProjectTrust);
          case "project.storage":
            return reply({ kind: "ok", path: "/data/state.db" });
          case "project.claimTrustPrompt":
            return reply(false);
          case "fs.list":
            return reply({ path: params.path, entries: [] });
          case "git.watch": {
            const streamId = next++;
            send({ id: m.id, result: { streamId } });
            return send({
              method: "stream.chunk",
              params: { streamId, data: { workTree: "/work/demo" } },
            });
          }
          case "git.status":
            return reply({ workTree: "/work/demo", entries: [], unsupported: null });
          case "git.log": {
            const streamId = next++;
            send({ id: m.id, result: { streamId } });
            const rows = (host.logRows?.(params) ?? host.rows) as LogRow[];
            const filtered = Object.values((params.filter ?? {}) as Record<string, unknown>).some(
              (v) => v !== null && v !== false && !(Array.isArray(v) && v.length === 0),
            );
            const out = filtered ? rows.slice(0, 3).map((r) => ({ ...r, graph: null })) : rows;
            const chunks: LogChunk[] = [];
            for (let at = 0; at < Math.max(1, out.length); at += at === 0 ? 200 : 500) {
              const size = at === 0 ? 200 : 500;
              // 고정물은 pw-git 이 같은 크기(200 · 500)의 청크로 받은 것이라 청크의 첫 행에 `top` 이 있다.
              const slice = out.slice(at, at + size);
              chunks.push({ rows: slice, total: at === 0 && !filtered ? out.length : null });
              if (out.length === 0) break;
            }
            for (const data of chunks) send({ method: "stream.chunk", params: { streamId, data } });
            return send({ method: "stream.end", params: { streamId, status: "completed" } });
          }
          case "git.logPage": {
            // 해시 접두가 커밋으로 풀리는지만 묻는다(log-model.ts `resolvesAsHash`).
            const filter = (params.filter ?? {}) as { hash?: string | null };
            const rows = (host.rows as LogRow[]).filter(
              (r) => !filter.hash || r.hash.startsWith(filter.hash),
            );
            return reply({
              rows: rows.slice(0, params.limit as number),
              nextCursor: null,
              total: null,
            });
          }
          case "stream.cancel":
            return;
          case "events.subscribe": {
            const id = next++;
            subs.set(id, m.params as { projectId?: string; topics: string[] });
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            subs.delete((m.params as { subscriptionId: number }).subscriptionId);
            return reply(null);
          default:
            return send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      host.emit = (topic, payload) => {
        for (const [subscriptionId, s] of subs) {
          if (s.projectId !== "p1" || !s.topics.includes(topic)) continue;
          send({
            method: "events.event",
            params: { subscriptionId, projectId: "p1", topic, payload },
          });
        }
      };
      return { transport: client, close: async () => {} };
    },
  };
});

const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
};

const REFS: GitRefs = {
  workTree: "/work/demo",
  head: { kind: "branch", name: "main", commit: hashOf(0) },
  branches: [
    {
      name: "feat/x",
      refName: "refs/heads/feat/x",
      commit: hashOf(2),
      head: false,
      upstream: null,
    },
    { name: "main", refName: "refs/heads/main", commit: hashOf(0), head: true, upstream: null },
  ],
  remoteBranches: [
    { remote: "origin", name: "origin/old", refName: "refs/remotes/origin/old", commit: hashOf(4) },
  ],
  tags: [{ name: "v1", refName: "refs/tags/v1", target: hashOf(4), peeled: null }],
  unsupported: null,
  broken: [],
};

const VIEW = { width: 900, height: 10 * ROW_HEIGHT };
let root: Root | undefined;
let theme: ThemeStore | undefined;
let ctx: RecordingContext;
/** M2-15 의 문서 액션을 부른 것(id · 인자). */
let ran: { id: string; args: unknown }[];
const GIT_DOCUMENT_ACTIONS = ["git.showCommit", "git.compareCommits", "git.openRevisionFile"];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  const isList = (el: HTMLElement) => el.dataset.testid === "git-log-list";
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return isList(this) ? VIEW.height : this.getAttribute("role") === "tree" ? 400 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return isList(this) ? VIEW.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute("role") === "tree" ? 400 : 0;
  });
  ctx = new RecordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  // M2-15 의 문서 액션은 프로젝트 창이 실제로 등록한다(인자가 있어야 도는 액션 — `isEnabled` 는 거짓). 탭을 여는 실행만 막고 부른
  // 인자를 남긴다.
  ran = [];
  const realRun = ActionRegistry.prototype.run;
  vi.spyOn(ActionRegistry.prototype, "run").mockImplementation(function (
    this: ActionRegistry,
    id,
    args,
  ) {
    if (!GIT_DOCUMENT_ACTIONS.includes(id)) return realRun.call(this, id, args);
    if (!this.isAvailable(id)) return false;
    ran.push({ id, args });
    return true;
  });
  window.history.replaceState(null, "", "/?window=project&project=p1");
  host.calls = [];
  host.rows = fixtureRows("synth");
  host.logRows = undefined;
  host.answers = new Map<string, unknown>([
    ["git.refs", REFS],
    // 창의 브랜치 상태(branch-state.ts)가 ref 와 함께 읽는다.
    ["git.operation", { operation: null }],
    [
      "git.show",
      (p: { rev: string }) => ({
        commit: p.rev,
        tree: "t",
        parents: [hashOf(1)],
        shallow: false,
        author: { name: "Kim", email: "kim@example.com", time: 1_700_000_000, offset: 0 },
        committer: { name: "Kim", email: "kim@example.com", time: 1_700_000_000, offset: 0 },
        message: "feat: add invoice\n\nbody\n",
        head: false,
        refs: [],
      }),
    ],
    [
      "git.diff",
      () => ({
        workTree: "/work/demo",
        oldCommit: null,
        newCommit: null,
        files: [
          diffFile("src/main/App.kt", "modified"),
          diffFile("src/main/Repo.kt", "added"),
          diffFile("Cargo.lock", "modified", true),
        ],
      }),
    ],
    [
      "git.containedIn",
      { refs: [{ name: "main", fullName: "refs/heads/main", kind: "localBranch" }] },
    ],
    [
      "git.combinedChanges",
      (p: { commits: string[] }) => ({
        commits: p.commits,
        files: [
          {
            status: "renamed",
            path: "src/new/Name.kt",
            oldPath: "src/old/Name.kt",
            oldCommit: hashOf(9),
            newCommit: p.commits[0],
            generated: false,
          },
          {
            status: "added",
            path: "README.md",
            oldPath: null,
            oldCommit: null,
            newCommit: p.commits.at(-1),
            generated: false,
          },
          {
            status: "modified",
            path: "Cargo.lock",
            oldPath: null,
            oldCommit: hashOf(9),
            newCommit: p.commits[0],
            generated: true,
          },
        ],
      }),
    ],
  ]);
  activeWorktreeStore.setState({ top: undefined });
  resetWindowFileTree();
  resetWindowGitStatus();
  resetWindowBranch();
  localStorage.clear();
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  theme?.dispose();
  theme = undefined;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
});

function diffFile(path: string, status: "added" | "modified", generated = false) {
  return {
    status,
    path,
    oldPath: null,
    oldMode: null,
    newMode: null,
    oldId: null,
    newId: null,
    binary: false,
    tooLarge: false,
    hunksOmitted: false,
    generated,
    submodule: null,
    added: 1,
    removed: 0,
    hunks: [],
    error: null,
  };
}

const settle = (ms = 30) => act(async () => new Promise((r) => setTimeout(r, ms)));

async function mount() {
  const element = document.createElement("div");
  document.body.append(element);
  theme = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: documentThemeApplier(document.documentElement),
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
}

async function press(init: KeyboardEventInit, target?: Element | null) {
  await act(async () => {
    (target ?? document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
    document.body.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  });
  await settle();
}

const list = () => document.querySelector<HTMLElement>("[data-testid=git-log-list]");
const logCalls = () => host.calls.filter((c) => c.method === "git.log");
const subjects = () => ctx.texts.map((t) => t.text).filter((t) => t.startsWith("subject "));
/** 간선(노드의 테두리 원은 점이 없다). */
const edges = () => ctx.strokes.filter((s) => s.points.length > 0);

async function openLog() {
  await mount();
  await press({ code: "Digit9", key: "9", metaKey: true });
  await vi.waitFor(() => expect(list()).not.toBeNull());
  await vi.waitFor(() => expect(subjects().length).toBeGreaterThan(0));
}

/** 목록의 행 `index` 의 가운데(행 높이 기준 — happy-dom 은 배치가 없어 목록의 왼쪽 위가 0, 0 이다). */
const rowY = (index: number) => index * ROW_HEIGHT + ROW_HEIGHT / 2 - (list()?.scrollTop ?? 0);

async function pointer(type: string, x: number, y: number, init: PointerEventInit = {}) {
  await act(async () => {
    list()!.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: y,
        ...init,
      }),
    );
  });
  await settle();
}

async function clickRow(index: number, init: PointerEventInit = {}) {
  await pointer("pointerdown", 400, rowY(index), init);
  await pointer("pointerup", 400, rowY(index), init);
}

async function mouse(el: Element, type: "click" | "dblclick" | "contextmenu", x = 400, y = 0) {
  await act(async () => {
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: type === "contextmenu" ? 2 : 0,
        clientX: x,
        clientY: y,
      }),
    );
  });
  await settle();
}

const buttonText = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text);

const menuItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((e) =>
    e.textContent?.startsWith(text),
  );

async function answerName(name: string) {
  const input = await vi.waitFor(() => {
    const el = document.querySelector<HTMLInputElement>("[data-testid=git-branch-dialog] input");
    if (!el) throw new Error("no name dialog");
    return el;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press({ key: "Enter", code: "Enter" }, input);
}

async function answerConfirm(label: string): Promise<string> {
  const dialog = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-testid=git-confirm-dialog]");
    if (!el) throw new Error("no confirm dialog");
    return el;
  });
  const text = dialog.textContent ?? "";
  const button = [...dialog.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await mouse(button, "click");
  return text;
}

it("opens with ⌘9, streams git.log for this project and draws only the rows on screen", async () => {
  await openLog();
  // macOS 의 WebKit 이 트리로 내보인다(src/test-support/aria-tree.ts).
  const branches = document.querySelector('[data-tool-window="git"] [role=tree]')!;
  expect(branches.querySelectorAll("[role=treeitem]").length).toBeGreaterThan(0);
  expect(ariaTreeProblems(branches)).toEqual([]);
  expect(logCalls()[0]!.params).toEqual({
    projectId: "p1",
    worktree: null,
    refs: null,
    filter: {
      author: null,
      message: null,
      regex: false,
      ignoreCase: false,
      since: null,
      until: null,
      paths: [],
      hash: null,
    },
    order: "topo",
  });
  // 300 행 중 화면(10 행)에 든 것만 글자를 그린다.
  expect(subjects()).toEqual(Array.from({ length: 10 }, (_, i) => `subject ${i}`));
  expect(document.querySelector("[data-testid=git-log-status]")!.textContent).toContain(
    "커밋 300개",
  );
  // 스크롤 범위는 행 수 × 행 높이다(canvas 높이 + 빈 칸).
  const spacer = list()!.lastElementChild as HTMLElement;
  expect(Number.parseFloat(spacer.style.height) + VIEW.height).toBe(300 * ROW_HEIGHT);

  // 굴리면 그 범위만 다시 그린다.
  ctx.clear();
  await act(async () => {
    list()!.scrollTop = 100 * ROW_HEIGHT;
    list()!.dispatchEvent(new Event("scroll"));
  });
  await settle();
  expect(subjects()).toEqual(Array.from({ length: 10 }, (_, i) => `subject ${100 + i}`));
});

it("leaves room for the whole date before the hash", async () => {
  await openLog();
  const short = (host.rows as LogRow[]).map((r) => r.hash.slice(0, 8));
  const hashX = ctx.texts.find((t) => short.includes(t.text))!.x;
  const dates = ctx.texts.filter((t) => /오전|오후/.test(t.text));
  expect(dates.length).toBeGreaterThan(0);
  for (const t of dates) expect(t.x + ctx.measureText(t.text).width).toBeLessThan(hashX);
});

it("asks for git.log only once the tool window is first shown, and keeps the rows when it is hidden again", async () => {
  await mount();
  // 하단 dock 의 Git 탭은 처음에 뒤에 있다 — dockview 는 그 컴포넌트를 마운트해 두지만(요소는 문서 밖) 로그는 아직 받지 않는다.
  await settle(100);
  expect(list()).toBeNull();
  expect(logCalls()).toHaveLength(0);
  // 숨은 동안의 ref 바뀜도 받지 않는다.
  await act(async () => host.emit("git.refsChanged", { worktree: null }));
  await settle();
  expect(logCalls()).toHaveLength(0);

  await press({ code: "Digit9", key: "9", metaKey: true });
  await vi.waitFor(() => expect(subjects().length).toBeGreaterThan(0));
  expect(logCalls()).toHaveLength(1);

  // ⌘9 를 다시 누르면 dock 이 접힌다. 받은 행은 갖고 있다 — 다시 열어도 다시 받지 않는다.
  const collapsed = () => document.querySelectorAll("[data-dock-collapsed]").length;
  const before = collapsed();
  await press({ code: "Digit9", key: "9", metaKey: true }, list());
  expect(collapsed()).toBe(before + 1);
  await press({ code: "Digit9", key: "9", metaKey: true });
  expect(collapsed()).toBe(before);
  await vi.waitFor(() => expect(list()).not.toBeNull());
  await settle(100);
  expect(logCalls()).toHaveLength(1);
});

it("colors lanes from the graph.lane tokens and repaints on a theme switch", async () => {
  await openLog();
  const light = defaultTheme.variants.light as Record<string, string>;
  const dark = defaultTheme.variants.dark as Record<string, string>;
  const laneColors = (values: Record<string, string>) =>
    Array.from({ length: 8 }, (_, i) => values[`graph.lane.${i + 1}`]!);
  expect(edges().length).toBeGreaterThan(0);
  expect(edges().every((s) => laneColors(light).includes(s.style))).toBe(true);
  expect(ctx.fills[0]!.style).toBe(light["editor.background"]);

  ctx.clear();
  await act(async () => theme!.getState().setPreference("dark"));
  await settle();
  expect(ctx.fills[0]!.style).toBe(dark["editor.background"]);
  expect(edges().length).toBeGreaterThan(0);
  expect(edges().every((s) => laneColors(dark).includes(s.style))).toBe(true);
});

it("paints the folded lane with graph.lane.folded, not the palette's remainder", async () => {
  host.rows = fixtureRows("fanout");
  await openLog();
  const light = defaultTheme.variants.light as Record<string, string>;
  // 갈래가 레인 상한을 넘는 고정물: 64 번째 갈래부터 접힌 레인이다.
  ctx.clear();
  await act(async () => {
    list()!.scrollTop = 70 * ROW_HEIGHT;
    list()!.dispatchEvent(new Event("scroll"));
  });
  await settle();
  const folded = edges().filter((s) => s.style === light["graph.lane.folded"]);
  expect(folded.length).toBeGreaterThan(0);
  // 접힌 레인(64)의 간선만 그 색이다 — 팔레트 나머지(4294967295 % 8 = 7 → graph.lane.8)로 칠하지 않는다.
  const foldedX = 6 + 64 * 12 + 6;
  expect(folded.every((s) => s.points.some(([x]) => x === foldedX))).toBe(true);
  expect(
    edges().some(
      (s) => s.style === light["graph.lane.8"] && s.points.every(([x]) => x === foldedX),
    ),
  ).toBe(false);
});

it("emphasises the hovered line and dims the rest", async () => {
  await openLog();
  ctx.clear();
  // 첫 행의 노드(레인 1 — 레인 0 은 아래의 HEAD 줄 몫이다)를 가리킨다.
  await pointer("pointermove", 6 + 12 + 6, rowY(0));
  await vi.waitFor(() => expect(edges().some((s) => s.width === 3)).toBe(true));
  const strong = edges().filter((s) => s.width === 3);
  const dim = edges().filter((s) => s.width !== 3);
  expect(new Set(strong.map((s) => s.style)).size).toBe(1);
  expect(dim.every((s) => s.alpha < 1)).toBe(true);
});

it("enters the filter bar with one Tab and moves through it with ← / → (19-v1-plan V1-45)", async () => {
  await openLog();
  expectRovingToolbar(
    document.querySelector<HTMLElement>('[role="toolbar"][aria-label="텍스트/해시"]')!,
  );
});

it("sends the filter bar and the branch panel as git.log refs and filter", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await openLog();
    const text = document.querySelector<HTMLInputElement>('input[aria-label="텍스트/해시"]')!;
    const type = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => vi.advanceTimersByTime(DEBOUNCE_MS + 10));
      await settle();
    };
    await type(text, "fix: (null|nil)");
    await mouse(document.querySelector('button[aria-label="정규식"]')!, "click");
    await mouse(document.querySelector('button[aria-label="대소문자 구분"]')!, "click");
    expect(logCalls().at(-1)!.params.filter).toEqual({
      author: null,
      message: "fix: (null|nil)",
      regex: true,
      ignoreCase: true,
      since: null,
      until: null,
      paths: [],
      hash: null,
    });
    // 걸러진 목록은 그래프가 없다(결정 M2-D2) — 그렇다고 알린다.
    expect(document.querySelector("[data-testid=git-log-status]")!.textContent).toContain(
      "그래프는 표시되지 않습니다",
    );

    // 16진 낱말 · 이슈 번호는 메시지다(해시로 묻지도 않는다 — 7자 아래).
    for (const word of ["added", "2024"]) {
      await type(text, word);
      expect(logCalls().at(-1)!.params.filter).toMatchObject({ message: word, hash: null });
    }
    expect(host.calls.filter((c) => c.method === "git.logPage")).toEqual([]);
    // 7자 이상 16진이어도 그런 커밋이 없으면 메시지다.
    await type(text, "deadbeef");
    expect(host.calls.filter((c) => c.method === "git.logPage").at(-1)!.params).toMatchObject({
      refs: null,
      filter: { hash: "deadbeef", message: null },
      limit: 1,
    });
    expect(logCalls().at(-1)!.params.filter).toMatchObject({ message: "deadbeef", hash: null });
    expect(document.querySelector("[data-testid=git-log-status]")!.textContent).not.toContain(
      "해시",
    );
    // 커밋으로 풀리면 해시 접두이고, 상태 줄이 그렇게 알린다.
    const prefix = hashOf(3).toUpperCase();
    await type(text, prefix);
    expect(logCalls().at(-1)!.params.filter).toMatchObject({
      message: null,
      hash: hashOf(3),
    });
    await vi.waitFor(() =>
      expect(document.querySelector("[data-testid=git-log-status]")!.textContent).toContain(
        "해시로 찾은 커밋",
      ),
    );

    // 작성자 · 날짜 · 경로.
    await mouse(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "작성자")!,
      "click",
    );
    await type(document.querySelector<HTMLInputElement>('input[aria-label="작성자"]')!, "kim");
    await mouse(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "날짜")!,
      "click",
    );
    const since = document.querySelector<HTMLInputElement>('input[aria-label="부터"]')!;
    await type(since, "2026-10-01");
    await mouse(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "경로")!,
      "click",
    );
    await type(
      document.querySelector<HTMLInputElement>('input[aria-label="경로"]')!,
      "src/main, docs",
    );
    expect(logCalls().at(-1)!.params.filter).toEqual({
      author: "kim",
      message: null,
      regex: true,
      ignoreCase: true,
      since: Math.floor(new Date(2026, 9, 1).getTime() / 1000),
      until: null,
      paths: ["src/main", "docs"],
      hash: hashOf(3),
    });

    // 필터 지우기 → 처음 요청과 같다.
    await mouse(document.querySelector('button[aria-label="필터 초기화"]')!, "click");
    expect(logCalls().at(-1)!.params.filter).toEqual(logCalls()[0]!.params.filter);

    // 브랜치 패널: 클릭 = 그것 하나, ⌘+클릭 = 더하기, 「모든 브랜치」 = 풀기. 넘기는 것은 ref 전체 이름.
    const branch = (name: string) => document.querySelector<HTMLElement>(`[data-ref="${name}"]`)!;
    await vi.waitFor(() => expect(branch("refs/heads/main")).not.toBeNull());
    await mouse(branch("refs/heads/main"), "click");
    expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/main"]);
    await act(async () => {
      branch("refs/heads/feat/x").dispatchEvent(
        new MouseEvent("click", { bubbles: true, metaKey: true }),
      );
    });
    await settle();
    expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/main", "refs/heads/feat/x"]);
    await mouse(branch("refs/heads/feat/x"), "click");
    expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/feat/x"]);
    await mouse(branch("all"), "click");
    expect(logCalls().at(-1)!.params.refs).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("shows a commit's files, message, parents and branches, and compares two commits", async () => {
  await openLog();
  await clickRow(2);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=git-log-contained]")?.textContent).toBe("main"),
  );
  const detail = document.querySelector<HTMLElement>("[data-testid=git-log-detail]")!;
  expect(detail.textContent).toContain("변경 파일 (3)");
  expect(detail.textContent).toContain("src/main");
  expect(detail.textContent).toContain("App.kt");
  expect(detail.textContent).toContain("feat: add invoice");
  expect(detail.textContent).toContain("자동 생성");
  for (const method of ["git.show", "git.containedIn"])
    expect(host.calls.find((c) => c.method === method)!.params).toMatchObject({
      projectId: "p1",
      rev: hashOf(2),
    });
  expect(host.calls.find((c) => c.method === "git.diff")!.params).toMatchObject({
    to: { kind: "commit", rev: hashOf(2) },
  });
  // 선택한 행은 칠한다.
  expect(ctx.fills.some((f) => f.y === 2 * ROW_HEIGHT && f.h === ROW_HEIGHT)).toBe(true);

  // 부모를 누르면 그 커밋을 고른다.
  const parent = [...detail.querySelectorAll("button")].find(
    (b) => b.textContent === hashOf(1).slice(0, 8),
  )!;
  await mouse(parent, "click");
  await vi.waitFor(() =>
    expect(host.calls.filter((c) => c.method === "git.show").at(-1)!.params.rev).toBe(hashOf(1)),
  );

  // ⇧+클릭은 범위 — 여럿이면 합친 변경(아래 시험).
  await clickRow(3);
  await clickRow(6, { shiftKey: true });
  await vi.waitFor(() => expect(document.querySelector("[data-testid=git-log-detail]")).toBeNull());
  expect(document.querySelector("[data-testid=git-log-combined]")?.textContent).toContain(
    "커밋 4개",
  );
});

it("shows the combined changed files of two or more commits and opens a file's combined diff in a tab", async () => {
  await openLog();
  await clickRow(1);
  // ⌘+클릭으로 둘 → 두 커밋의 합친 변경(두 커밋 비교가 아니다).
  await clickRow(5, { metaKey: true });
  const combined = () => document.querySelector<HTMLElement>("[data-testid=git-log-combined]");
  await vi.waitFor(() => expect(combined()?.textContent).toContain("변경 파일 (3)"));
  expect(document.querySelector("[data-testid=git-log-detail]")).toBeNull();
  const calls = () => host.calls.filter((c) => c.method === "git.combinedChanges");
  // 로그 차례(새것부터)로 넘긴다 — Host 가 뒤의 것부터 합친다.
  expect(calls().at(-1)!.params).toMatchObject({
    projectId: "p1",
    worktree: null,
    commits: [hashOf(1), hashOf(5)],
  });
  expect(host.calls.some((c) => c.method === "git.diff" && "from" in c.params)).toBe(false);
  // 맨 위에 「커밋 n개」 와 고른 커밋의 짧은 해시 · 제목.
  const text = combined()!.textContent!;
  expect(text).toContain("커밋 2개");
  expect(text).toContain(hashOf(1).slice(0, 8));
  expect(text).toContain("subject 1");
  expect(text).toContain("subject 5");
  // 트리는 단일 커밋과 같은 꼴: 폴더 · 상태 글자 · 생성 파일.
  expect(text).toContain("Name.kt");
  expect(text).toContain("자동 생성");
  const fileItem = (name: string) =>
    [...combined()!.querySelectorAll<HTMLElement>("[role=treeitem]")].find((e) =>
      e.textContent?.startsWith(name),
    )!;
  expect(fileItem("Name.kt").title).toBe("src/old/Name.kt → src/new/Name.kt");

  // 셋 이상도 개수와 상관없이 합친 변경이다.
  await clickRow(7, { metaKey: true });
  await vi.waitFor(() => expect(combined()?.textContent).toContain("커밋 3개"));
  await vi.waitFor(() =>
    expect(calls().at(-1)!.params.commits).toEqual([hashOf(1), hashOf(5), hashOf(7)]),
  );
  await vi.waitFor(() => expect(combined()?.textContent).toContain("변경 파일 (3)"));

  // 더블클릭하면 그 파일의 합친 diff(처음 바꾼 커밋의 부모 → 마지막으로 바꾼 커밋)를 탭으로 연다.
  await act(async () => {
    fileItem("Name.kt").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(
      host.calls.find(
        (c) => c.method === "git.diff" && (c.params.from as { kind?: string })?.kind === "commit",
      )?.params,
    ).toMatchObject({
      from: { kind: "commit", rev: hashOf(9) },
      to: { kind: "commit", rev: hashOf(1) },
      pair: { oldPath: "src/old/Name.kt", newPath: "src/new/Name.kt" },
    }),
  );
  // Enter 도 연다. 옛 쪽이 없는(루트 커밋에서 더한) 파일은 빈 트리에서.
  await act(async () => void fileItem("README.md").click());
  await press({ key: "Enter", code: "Enter" }, combined()!.querySelector("[role=tree]"));
  await vi.waitFor(() =>
    expect(
      host.calls.find(
        (c) => c.method === "git.diff" && (c.params.from as { kind?: string })?.kind === "empty",
      )?.params,
    ).toMatchObject({
      to: { kind: "commit", rev: hashOf(7) },
      pair: { oldPath: "README.md", newPath: "README.md" },
    }),
  );
  // 짝을 정했으므로 경로로 거르지 않는다.
  expect(host.calls.some((c) => c.method === "git.diff" && c.params.paths)).toBe(false);
});

// 양끝 트리에서 짝을 다시 찾으면(`paths`) 목록과 다른 답이 나오는 두 이력. Host 의 답은 pw-git 의 시험
// (`a_renamed_file_rewritten_later_…` · `a_rename_across_a_gap_…`)과 같은 꼴이다.
it.each([
  { history: "a renamed file rewritten since", again: ["deleted", "added"] },
  { history: "a new file at the old path", again: ["modified", "added"] },
])("opens the listed pair of a rename: $history", async ({ again }) => {
  const file = (path: string, status: string, oldPath: string | null = null) => ({
    ...diffFile(path, "modified"),
    status,
    oldPath,
  });
  host.answers.set("git.combinedChanges", (p: { commits: string[] }) => ({
    commits: p.commits,
    files: [
      {
        status: "renamed",
        path: "z.txt",
        oldPath: "a.txt",
        oldCommit: hashOf(9),
        newCommit: hashOf(1),
        generated: false,
      },
    ],
  }));
  host.answers.set("git.diff", (p: { pair?: { oldPath: string; newPath: string } }) => ({
    workTree: "/work/demo",
    oldCommit: hashOf(9),
    newCommit: hashOf(1),
    files: p.pair
      ? [file(p.pair.newPath, "renamed", p.pair.oldPath)]
      : [file("a.txt", again[0]!), file("z.txt", again[1]!)],
  }));
  await openLog();
  await clickRow(1);
  await clickRow(5, { metaKey: true });
  const row = () =>
    [
      ...document.querySelectorAll<HTMLElement>("[data-testid=git-log-combined] [role=treeitem]"),
    ].find((e) => e.textContent?.startsWith("z.txt"));
  await vi.waitFor(() => expect(row()).toBeDefined());
  await mouse(row()!, "dblclick");
  const panes = () => [...document.querySelectorAll<HTMLElement>("[data-git-file-diff]")];
  await vi.waitFor(() => expect(panes()).toHaveLength(1));
  expect(panes()[0]!.dataset.gitFileDiff).toBe("z.txt");
  expect(panes()[0]!.textContent).toContain("a.txt");
  // 다시 열면 그 탭이다 — 새로 묻지 않는다.
  const asked = () => host.calls.filter((c) => c.method === "git.diff").length;
  const before = asked();
  await mouse(row()!, "dblclick");
  expect(panes()).toHaveLength(1);
  expect(asked()).toBe(before);
});

it("asks for the combined changes once the range stops growing, not at every ⇧↓", async () => {
  await openLog();
  await clickRow(1);
  list()!.focus();
  const calls = () => host.calls.filter((c) => c.method === "git.combinedChanges");
  // 여기부터 기다림은 가짜 시계로만 흐른다 — 부하로 키 사이가 벌어져도 같다.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        list()!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            code: "ArrowDown",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await act(async () => vi.advanceTimersByTime(COMBINED_DELAY_MS - 1));
    }
    await act(async () => vi.advanceTimersByTime(1));
  } finally {
    vi.useRealTimers();
  }
  // 요청은 보낸 차례로 닿는다 — 앞서 보낸 것이 있으면 함께 보인다.
  await vi.waitFor(() => expect(calls().length).toBeGreaterThan(0));
  expect(calls().map((c) => c.params.commits)).toEqual([
    Array.from({ length: 11 }, (_, i) => hashOf(1 + i)),
  ]);
});

it("offers the two-commit comparison in the context menu only when exactly two commits are chosen", async () => {
  await openLog();
  await clickRow(1);
  await mouse(list()!, "contextmenu", 400, rowY(1));
  expect(menuItem("두 커밋 비교 탭으로 열기")!.getAttribute("data-disabled")).not.toBeNull();
  await press({ key: "Escape", code: "Escape" });
  await clickRow(5, { metaKey: true });
  await mouse(list()!, "contextmenu", 400, rowY(5));
  await mouse(menuItem("두 커밋 비교 탭으로 열기")!, "click");
  // 옛 쪽 → 새 쪽.
  expect(ran.at(-1)).toEqual({ id: "git.compareCommits", args: { a: hashOf(5), b: hashOf(1) } });
  await clickRow(7, { metaKey: true });
  await mouse(list()!, "contextmenu", 400, rowY(7));
  expect(menuItem("두 커밋 비교 탭으로 열기")!.getAttribute("data-disabled")).not.toBeNull();
});

it("says how many commits it combines at most instead of asking the Host for more", async () => {
  // 고정물의 행은 몇십 개뿐이다 — 상한(300)을 넘게 고르려고 행을 늘린다.
  const rows = fixtureRows("synth");
  host.rows = Array.from({ length: 310 }, (_, i) => ({
    ...rows[i % rows.length]!,
    hash: hashOf(i),
    subject: `subject ${i}`,
    refs: [],
  }));
  await openLog();
  await clickRow(0);
  list()!.focus();
  await press({ key: "End", code: "End", shiftKey: true }, list());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "커밋 310개를 선택했습니다. 합친 변경은 300개까지 볼 수 있습니다.",
    ),
  );
  expect(host.calls.some((c) => c.method === "git.combinedChanges")).toBe(false);
});

it("opens the commit details tab on double click and Enter, and copies the hash with ⌘C", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    await openLog();
    await mouse(list()!, "dblclick", 400, rowY(3));
    expect(ran.at(-1)).toEqual({ id: "git.showCommit", args: { rev: hashOf(3) } });
    await clickRow(7);
    list()!.focus();
    await press({ key: "ArrowDown", code: "ArrowDown" }, list());
    await press({ key: "Enter", code: "Enter" }, list());
    expect(ran.at(-1)).toEqual({ id: "git.showCommit", args: { rev: hashOf(8) } });
    await press({ key: "c", code: "KeyC", metaKey: true }, list());
    expect(writeText).toHaveBeenCalledWith(hashOf(8));
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("creates a branch and cherry-picks the selected commits oldest first from the context menu", async () => {
  host.answers.set("git.branch.create", {
    workTree: "/work/demo",
    refName: "refs/heads/topic",
    commit: hashOf(3),
    head: null,
  });
  host.answers.set("git.cherryPick", {
    workTree: "/work/demo",
    outcome: "done",
    head: "f".repeat(40),
    moved: { refName: "refs/heads/main", previous: hashOf(0), current: "f".repeat(40) },
    operation: null,
  });
  await openLog();
  await mouse(list()!, "contextmenu", 400, rowY(3));
  await mouse(menuItem("새 브랜치…")!, "click");
  await answerName("topic");
  expect(host.calls.find((c) => c.method === "git.branch.create")!.params).toEqual({
    projectId: "p1",
    worktree: null,
    name: "topic",
    start: hashOf(3),
  });
  // 만든 브랜치에도 [되돌리기] 띠가 선다(지운다 — 그사이 움직였으면 거절).
  await vi.waitFor(() => {
    const row = [...document.querySelectorAll<HTMLElement>("[role=status]")].find((e) =>
      e.textContent?.startsWith("topic: ∅ →"),
    );
    expect(row?.textContent).toContain("되돌리기");
  });

  await clickRow(3);
  await clickRow(5, { metaKey: true });
  await mouse(list()!, "contextmenu", 400, rowY(5));
  await mouse(menuItem("커밋 2개 Cherry-pick")!, "click");
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "git.cherryPick")!.params.commits).toEqual([
      hashOf(5),
      hashOf(3),
    ]),
  );
  // ref 가 움직였으니 [되돌리기] 줄이 선다.
  await vi.waitFor(() => expect(document.body.textContent).toContain("main: "));
});

it("turns off cherry-pick and revert when a merge commit is among the chosen", async () => {
  // 넷째 행을 머지 커밋으로(부모 둘). 그래프는 그대로 — 메뉴는 부모 수만 본다.
  host.rows = fixtureRows("synth").map((r, i) =>
    i === 3 ? { ...r, parents: [hashOf(4), hashOf(9)] } : r,
  );
  await openLog();
  await mouse(list()!, "contextmenu", 400, rowY(3));
  expect(menuItem("Cherry-pick")!.getAttribute("data-disabled")).not.toBeNull();
  expect(menuItem("커밋 되돌리기(Revert)")!.getAttribute("data-disabled")).not.toBeNull();
  await press({ key: "Escape", code: "Escape" });
  await mouse(list()!, "contextmenu", 400, rowY(2));
  expect(menuItem("Cherry-pick")!.getAttribute("data-disabled")).toBeNull();
  expect(menuItem("커밋 되돌리기(Revert)")!.getAttribute("data-disabled")).toBeNull();
});

it("shows the details · compare entries only while M2-15's actions are available, and calls them with registry.run", async () => {
  await openLog();
  // 프로젝트 창이 등록한 액션(인자가 있어야 도는 액션 — isEnabled 는 늘 거짓)이면 메뉴 · 버튼이 있다.
  await clickRow(2);
  await vi.waitFor(() => expect(buttonText("커밋 상세 탭으로 열기")).toBeDefined());
  await mouse(list()!, "contextmenu", 400, rowY(2));
  expect(menuItem("커밋 상세 탭으로 열기")).toBeDefined();
  expect(menuItem("두 커밋 비교 탭으로 열기")).toBeDefined();
  await press({ key: "Escape", code: "Escape" });

  // 그 창에 액션이 없으면(꺼졌으면) 감추고, 더블클릭도 아무것도 부르지 않는다.
  const realAvailable = ActionRegistry.prototype.isAvailable;
  vi.spyOn(ActionRegistry.prototype, "isAvailable").mockImplementation(function (
    this: ActionRegistry,
    id,
  ) {
    return GIT_DOCUMENT_ACTIONS.includes(id) ? false : realAvailable.call(this, id);
  });
  await clickRow(4);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=git-log-detail]")).not.toBeNull(),
  );
  expect(buttonText("커밋 상세 탭으로 열기")).toBeUndefined();
  await mouse(list()!, "contextmenu", 400, rowY(4));
  expect(menuItem("새 브랜치…")).toBeDefined();
  expect(menuItem("커밋 상세 탭으로 열기")).toBeUndefined();
  expect(menuItem("두 커밋 비교 탭으로 열기")).toBeUndefined();
  await press({ key: "Escape", code: "Escape" });
  const before = ran.length;
  await mouse(list()!, "dblclick", 400, rowY(4));
  expect(ran.length).toBe(before);
});

it("resets hard only after confirming the lost changes, then undoes back with reset --keep", async () => {
  const head = hashOf(0);
  // 되돌리기(keep)의 미리보기는 잃을 것이 없다 — 묻지 않고 그 지문으로 부른다.
  host.answers.set("git.resetPreview", (p: { mode: string }) =>
    p.mode === "keep"
      ? {
          workTree: "/work/demo",
          head: hashOf(4),
          target: head,
          lost: { changes: [], overwritten: [] },
          fingerprint: "fpk",
        }
      : {
          workTree: "/work/demo",
          head,
          target: hashOf(4),
          lost: {
            changes: [
              {
                path: "src/a.rs",
                origPath: null,
                staged: null,
                unstaged: "modified",
                conflict: null,
              },
            ],
            overwritten: ["build/out.txt"],
          },
          fingerprint: "fp1",
        },
  );
  host.answers.set("git.reset", (p: { mode: string }) => ({
    workTree: "/work/demo",
    head: p.mode === "keep" ? head : hashOf(4),
    moved:
      p.mode === "keep"
        ? { refName: "refs/heads/main", previous: hashOf(4), current: head }
        : { refName: "refs/heads/main", previous: head, current: hashOf(4) },
    lost: null,
  }));
  await openLog();
  await mouse(list()!, "contextmenu", 400, rowY(4));
  await act(async () => {
    menuItem("이 커밋으로 reset")!.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
    );
    menuItem("이 커밋으로 reset")!.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }),
    );
  });
  await settle();
  await mouse(menuItem("이 커밋으로 reset --hard")!, "click");
  expect(host.calls.find((c) => c.method === "git.resetPreview")!.params).toMatchObject({
    commit: hashOf(4),
    mode: "hard",
  });
  // 확인 전에는 reset 하지 않는다.
  expect(host.calls.some((c) => c.method === "git.reset")).toBe(false);
  const text = await answerConfirm("Reset");
  expect(text).toContain("다음 변경 2개가 사라집니다");
  expect(text).toContain("src/a.rs");
  expect(text).toContain("build/out.txt");
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "git.reset")!.params).toEqual({
      projectId: "p1",
      worktree: null,
      commit: hashOf(4),
      mode: "hard",
      expected: head,
      fingerprint: "fp1",
    }),
  );

  const undo = await vi.waitFor(() => {
    const b = [...document.querySelectorAll<HTMLElement>("button")].find(
      (e) => e.textContent === "되돌리기",
    );
    if (!b) throw new Error("no undo");
    return b;
  });
  await mouse(undo, "click");
  await vi.waitFor(() =>
    expect(host.calls.filter((c) => c.method === "git.reset").at(-1)!.params).toEqual({
      projectId: "p1",
      worktree: null,
      commit: head,
      mode: "keep",
      expected: hashOf(4),
      expectedRef: "refs/heads/main",
      fingerprint: "fpk",
    }),
  );
  expect(host.calls.filter((c) => c.method === "git.resetPreview").at(-1)!.params).toMatchObject({
    commit: head,
    mode: "keep",
  });
});

it("cancels a hard reset when the confirmation is refused", async () => {
  host.answers.set("git.resetPreview", {
    workTree: "/work/demo",
    head: hashOf(0),
    target: hashOf(4),
    lost: { changes: [], overwritten: [] },
    fingerprint: "fp",
  });
  await openLog();
  await mouse(list()!, "contextmenu", 400, rowY(4));
  await act(async () => {
    menuItem("이 커밋으로 reset")!.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }),
    );
  });
  await settle();
  await mouse(menuItem("이 커밋으로 reset --hard")!, "click");
  const text = await answerConfirm("취소");
  expect(text).toContain("사라지는 변경이 없습니다");
  await settle();
  expect(host.calls.some((c) => c.method === "git.reset")).toBe(false);
});

it("rebases a dragged branch label onto the label it is dropped on", async () => {
  host.answers.set("git.rebase", {
    workTree: "/work/demo",
    outcome: "done",
    head: hashOf(2),
    moved: null,
    operation: null,
  });
  await openLog();
  // 셋째 행의 라벨 `feat/x` 는 제목 칸 맨 앞이다.
  const labelX = (y: number) => {
    const label = ctx.texts.find((t) => t.y === y && t.text === "feat/x");
    if (!label) throw new Error("no label drawn");
    return label.x + 2;
  };
  const from = labelX(rowY(2));
  const to = ctx.texts.find((t) => t.y === rowY(0) && t.text === "● main")!.x + 2;
  await pointer("pointerdown", from, rowY(2));
  await pointer("pointermove", from + 10, rowY(1));
  await pointer("pointermove", to, rowY(0));
  await pointer("pointerup", to, rowY(0));
  await vi.waitFor(() => expect(menuItem("feat/x 브랜치를 main 위로 rebase")).toBeDefined());
  // 놓은 자리가 지금 브랜치라 merge 도 된다.
  expect(menuItem("feat/x → main merge")!.getAttribute("data-disabled")).toBeNull();
  await mouse(menuItem("feat/x 브랜치를 main 위로 rebase")!, "click");
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "git.rebase")!.params).toEqual({
      projectId: "p1",
      worktree: null,
      upstream: "refs/heads/main",
      branch: "feat/x",
    }),
  );
});

it("passes the full ref name when a branch and a tag share a short name", async () => {
  // 브랜치 `v1`(셋째 행)과 태그 `v1`(다섯째 행). 짧은 이름이면 git 은 태그를 먼저 푼다.
  host.rows = fixtureRows("synth").map((r, i) =>
    i === 2 ? { ...r, refs: [{ name: "v1", kind: "branch", current: false }] } : r,
  );
  host.answers.set("git.refs", {
    ...REFS,
    branches: [
      ...REFS.branches,
      { name: "v1", refName: "refs/heads/v1", commit: hashOf(2), head: false, upstream: null },
    ],
  });
  host.answers.set("git.merge", {
    workTree: "/work/demo",
    outcome: "done",
    head: hashOf(0),
    moved: null,
    operation: null,
  });
  await openLog();
  // 라벨 끌기: 브랜치 `v1` 을 지금 브랜치 `main` 에 놓고 merge · 비교.
  const dragV1ToMain = async () => {
    const label = ctx.texts.find((t) => t.y === rowY(2) && t.text === "v1")!;
    const to = ctx.texts.find((t) => t.y === rowY(0) && t.text === "● main")!.x + 2;
    await pointer("pointerdown", label.x + 2, rowY(2));
    await pointer("pointermove", label.x + 12, rowY(1));
    await pointer("pointermove", to, rowY(0));
    await pointer("pointerup", to, rowY(0));
    await vi.waitFor(() => expect(menuItem("v1 → main merge")).toBeDefined());
  };
  await dragV1ToMain();
  await mouse(menuItem("v1 → main merge")!, "click");
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "git.merge")!.params).toEqual({
      projectId: "p1",
      worktree: null,
      rev: "refs/heads/v1",
    }),
  );
  await dragV1ToMain();
  await mouse(
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((e) =>
      e.textContent?.includes("비교"),
    )!,
    "click",
  );
  expect(ran.at(-1)).toEqual({
    id: "git.compareCommits",
    args: { a: "refs/heads/main", b: "refs/heads/v1" },
  });
  // 브랜치 패널: 로컬 `v1` 과 태그 `v1` 은 다른 값으로 거른다.
  const panelRef = (value: string) => document.querySelector<HTMLElement>(`[data-ref="${value}"]`);
  await mouse(panelRef("refs/heads/v1")!, "click");
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/v1"]);
  await mouse(
    [...document.querySelectorAll<HTMLElement>("[role=treeitem]")].find((e) =>
      e.textContent?.startsWith("태그"),
    )!.firstElementChild!,
    "click",
  );
  await vi.waitFor(() => expect(panelRef("refs/tags/v1")).not.toBeNull());
  await mouse(panelRef("refs/tags/v1")!, "click");
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/tags/v1"]);
  // 필터 바의 브랜치 ▾ 도 같은 값(전체 이름)을 더한다.
  await mouse(
    [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("브랜치"))!,
    "click",
  );
  const v1Box = [...document.querySelectorAll("label")]
    .find((l) => l.textContent === "v1")!
    .querySelector("input")!;
  await mouse(v1Box, "click");
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/tags/v1", "refs/heads/v1"]);
});

it("repaints at the new pixel ratio when the window moves to another display", async () => {
  const changes: (() => void)[] = [];
  const realMatchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    if (!query.includes("dppx")) return realMatchMedia(query);
    return {
      matches: true,
      media: query,
      addEventListener: (_: string, fn: () => void) => changes.push(fn),
      removeEventListener: () => {},
    } as unknown as MediaQueryList;
  });
  const ratio = vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(1);
  await openLog();
  const canvas = list()!.querySelector("canvas")!;
  expect(canvas.width).toBe(VIEW.width);
  ratio.mockReturnValue(2);
  await act(async () => {
    for (const fn of changes.splice(0)) fn();
  });
  await vi.waitFor(() => expect(canvas.width).toBe(VIEW.width * 2));
  expect(canvas.height).toBe(VIEW.height * 2);
});

it("reloads the log with the same filter when refs change", async () => {
  await openLog();
  const before = logCalls().length;
  await act(async () => host.emit("git.refsChanged", { worktree: null }));
  await settle();
  expect(logCalls().length).toBe(before + 1);
  // 다른 워크트리의 바뀜은 무시한다.
  await act(async () => host.emit("git.refsChanged", { worktree: "/work/other" }));
  await settle();
  expect(logCalls().length).toBe(before + 1);
});

// 「Git 로그에서 선택」(M2-18 — log-reveal.ts): 다른 화면(파일 히스토리 · blame 주석)이 `registry.run("git.log.reveal", { rev })` 로
// 부른다.

/** 창의 액션 레지스트리를 잡는다(마운트 전에 부른다). */
function captureRegistry(): () => ActionRegistry | undefined {
  const seen = new Set<ActionRegistry>();
  const register = ActionRegistry.prototype.register;
  vi.spyOn(ActionRegistry.prototype, "register").mockImplementation(function (
    this: ActionRegistry,
    action,
  ) {
    seen.add(this);
    return register.call(this, action);
  });
  return () => [...seen].at(-1);
}

/** 상세가 그 커밋의 바뀐 파일을 물었는가(고른 커밋이 하나이고 그것이다). */
const detailAsked = (hash: string) =>
  host.calls.some(
    (c) =>
      c.method === "git.diff" &&
      (c.params.to as { rev?: string } | undefined)?.rev === hash &&
      c.params.from === undefined,
  );

it("git.log.reveal opens the log, selects the commit, scrolls it into view and focuses the list", async () => {
  const registry = captureRegistry();
  await mount();
  await vi.waitFor(() => expect(registry()?.get("git.log.reveal")).toBeDefined());
  // 인자가 있어야만 돈다 — 키 · 액션 찾기에서는 부를 수 없다.
  expect(registry()!.isEnabled("git.log.reveal")).toBe(false);
  expect(list()).toBeNull();
  // 툴 윈도우가 닫혀 있어 로그는 아직 받지 않았다 — 「로그에서 선택」 이 띄우면서 받기 시작한다.
  expect(logCalls()).toHaveLength(0);
  const hash = hashOf(40);
  await act(async () => void registry()!.run("git.log.reveal", { rev: hash }));
  await vi.waitFor(() => expect(list()).not.toBeNull());
  // 리비전은 커밋 해시로 푼다.
  expect(host.calls.find((c) => c.method === "git.show")!.params.rev).toBe(hash);
  await vi.waitFor(() => expect(detailAsked(hash)).toBe(true));
  await vi.waitFor(() => expect(document.activeElement).toBe(list()));
  // 행 40 이 화면(10행) 안으로 굴렀다.
  const top = list()!.scrollTop;
  expect(40 * ROW_HEIGHT).toBeGreaterThanOrEqual(top);
  expect(41 * ROW_HEIGHT).toBeLessThanOrEqual(top + VIEW.height);
  // 필터를 건드리지 않았다 — 한 번만 받았다.
  expect(logCalls()).toHaveLength(1);
});

it("git.log.reveal clears a branch filter that leaves the commit out, reloads and selects it", async () => {
  const registry = captureRegistry();
  const hash = hashOf(40);
  // feat/x 로 거르면 앞 다섯 행만 온다(행 40 은 빠진다).
  host.logRows = (params) =>
    (params.refs as string[] | null)?.includes("refs/heads/feat/x")
      ? (host.rows as LogRow[]).slice(0, 5)
      : undefined;
  await openLog();
  const branch = (name: string) => document.querySelector<HTMLElement>(`[data-ref="${name}"]`)!;
  await vi.waitFor(() => expect(branch("refs/heads/feat/x")).not.toBeNull());
  await mouse(branch("refs/heads/feat/x"), "click");
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/feat/x"]);
  expect(branch("refs/heads/feat/x").getAttribute("aria-selected")).toBe("true");
  const before = logCalls().length;

  await act(async () => void registry()!.run("git.log.reveal", { rev: hash }));
  // 모든 ref 에서 닿는지 한 행으로 묻고, 닿으니 필터를 모두 풀고 다시 받는다.
  await vi.waitFor(() => expect(logCalls().length).toBe(before + 1));
  expect(host.calls.filter((c) => c.method === "git.logPage").at(-1)!.params).toMatchObject({
    refs: null,
    filter: { hash },
    limit: 1,
  });
  expect(logCalls().at(-1)!.params).toMatchObject({
    refs: null,
    filter: { author: null, message: null, since: null, until: null, paths: [], hash: null },
  });
  await vi.waitFor(() => expect(detailAsked(hash)).toBe(true));
  await vi.waitFor(() => expect(document.body.textContent).toContain("필터를 초기화했습니다"));
  // 브랜치 패널도 「모든 브랜치」 로 돌아왔다.
  expect(branch("refs/heads/feat/x").getAttribute("aria-selected")).toBe("false");

  // 알림의 [필터 되돌리기] 가 푼 필터를 한 번 되살린다.
  const restore = toastRestore()!;
  expect(recordRestore()!.disabled).toBe(false);
  await mouse(restore, "click");
  await vi.waitFor(() => expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/feat/x"]));
  expect(branch("refs/heads/feat/x").getAttribute("aria-selected")).toBe("true");
  // 한 번만 — 기록의 단추는 꺼지고, 닫히는 중인 토스트의 단추를 다시 눌러도 아무것도 하지 않는다.
  await vi.waitFor(() => expect(recordRestore()!.disabled).toBe(true));
  await mouse(branch("refs/heads/main"), "click");
  const calls = logCalls().length;
  if (restore.isConnected) await mouse(restore, "click");
  await settle();
  expect(logCalls().length).toBe(calls);
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/main"]);
});

/** 「필터를 초기화했습니다」 알림의 [필터 되돌리기] 단추들(토스트 · 알림 기록). */
const restoreButtons = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.textContent === "필터 복원",
  );
/** 누를 수 있는 [필터 되돌리기]. */
const restoreButton = () => restoreButtons().find((b) => !b.disabled);
/** 토스트의 [필터 되돌리기]. 기록(알림 툴 윈도우)의 단추는 그 밖의 것이다. */
const toastRestore = () => restoreButtons().find((b) => b.closest(TOAST) !== null);
const recordRestore = () => restoreButtons().find((b) => b.closest(TOAST) === null);

it("git.log.reveal turns the restore button off once the person changes the filter", async () => {
  const registry = captureRegistry();
  host.logRows = (params) =>
    (params.refs as string[] | null)?.includes("refs/heads/feat/x")
      ? (host.rows as LogRow[]).slice(0, 5)
      : undefined;
  await openLog();
  const branch = (name: string) => document.querySelector<HTMLElement>(`[data-ref="${name}"]`)!;
  await mouse(branch("refs/heads/feat/x"), "click");
  await act(async () => void registry()!.run("git.log.reveal", { rev: hashOf(40) }));
  await vi.waitFor(() => expect(restoreButton()).toBeDefined());
  // 사람이 필터를 다시 건다 — 되돌릴 것은 더 이상 그 필터가 아니다.
  await mouse(branch("refs/heads/main"), "click");
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/main"]);
  // 토스트의 단추는 사라지고 알림 기록의 단추는 꺼진다.
  await vi.waitFor(() => expect(restoreButton()).toBeUndefined());
  expect(restoreButtons().length).toBeGreaterThan(0);
  expect(restoreButtons().every((b) => b.disabled)).toBe(true);
  expect(document.body.textContent).toContain("필터를 초기화했습니다");
});

it("git.log.reveal keeps the filter and warns when no ref reaches the commit", async () => {
  const registry = captureRegistry();
  const stray = "f".repeat(40);
  host.logRows = (params) =>
    (params.refs as string[] | null)?.includes("refs/heads/feat/x")
      ? (host.rows as LogRow[]).slice(0, 5)
      : undefined;
  await openLog();
  await mouse(document.querySelector<HTMLElement>('[data-ref="refs/heads/feat/x"]')!, "click");
  const before = logCalls().length;
  await act(async () => void registry()!.run("git.log.reveal", { rev: stray }));
  await vi.waitFor(() => expect(document.body.textContent).toContain("Git 로그에 없는 커밋입니다"));
  expect(document.body.textContent).toContain("ffffff");
  // 거르기는 그대로다.
  expect(logCalls().length).toBe(before);
  expect(logCalls().at(-1)!.params.refs).toEqual(["refs/heads/feat/x"]);

  // 풀지 못하는 리비전은 오류 알림이고 아무것도 고르지 않는다.
  host.answers.set("git.show", { error: { code: -32602, message: "unknown revision: nope" } });
  await act(async () => void registry()!.run("git.log.reveal", { rev: "nope" }));
  await vi.waitFor(() => expect(document.body.textContent).toContain("unknown revision: nope"));
  expect(logCalls().length).toBe(before);
});

/** 커밋 상세의 변경 파일. */
const changed = (path: string) =>
  document.querySelector<HTMLElement>(`[data-testid^=git-log] [data-git-change-path="${path}"]`)!;
const chosen = () =>
  [...document.querySelectorAll<HTMLElement>("[data-git-change-path][aria-selected=true]")].map(
    (e) => e.dataset.gitChangePath,
  );
const clickFile = (path: string, init: MouseEventInit = {}) =>
  act(async () => {
    changed(path).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
    );
  });
const reason = (label: string) => menuItem(label)!.textContent!.slice(label.length);
const disabled = (label: string) => menuItem(label)!.getAttribute("aria-disabled") === "true";

/** 작업 트리에 있는 파일(`fs.stat`). 없는 것은 「없다」 로 답한다. */
function workTreeHas(...paths: string[]) {
  host.answers.set("git.repo", { repo: { workTree: "/work/demo" } });
  host.answers.set("fs.stat", (p: { path: string }) =>
    paths.includes(p.path)
      ? { path: p.path, kind: "file", target: null, size: 1, mtimeMs: 1, readonly: false }
      : { error: { code: ERROR_CODE.NOT_FOUND, message: "not found", data: null } },
  );
}

async function openFiles() {
  const copied = vi.fn<(text: string) => Promise<void>>(async () => {});
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(copied);
  await openLog();
  await clickRow(1);
  await vi.waitFor(() => expect(changed("src/main/App.kt")).not.toBeNull());
  return copied;
}

it("selects several changed files and copies a line for each from the menu", async () => {
  workTreeHas("/work/demo/src/main/App.kt");
  const copied = await openFiles();
  await clickFile("Cargo.lock");
  await clickFile("src/main/App.kt", { metaKey: true });
  expect(chosen()).toEqual(["src/main/App.kt", "Cargo.lock"]);
  await clickFile("src/main/Repo.kt");
  await clickFile("Cargo.lock", { shiftKey: true });
  expect(chosen()).toEqual(["src/main/Repo.kt", "Cargo.lock"]);

  const choose = async (label: string) => {
    await mouse(changed("Cargo.lock"), "contextmenu");
    await vi.waitFor(() => expect(menuItem(label)).toBeDefined());
    await mouse(menuItem(label)!, "click");
    await menuClosed();
  };
  // 고른 것 위에서 우클릭하면 고른 것이 그대로다. 줄의 차례는 보이는 차례다.
  await choose("파일 이름 복사");
  expect(copied).toHaveBeenLastCalledWith("Repo.kt\nCargo.lock");
  await choose("상대 경로 복사");
  expect(copied).toHaveBeenLastCalledWith("src/main/Repo.kt\nCargo.lock");
  await choose("절대 경로 복사");
  expect(copied).toHaveBeenLastCalledWith("/work/demo/src/main/Repo.kt\n/work/demo/Cargo.lock");
  // 고른 것 밖에서 우클릭하면 그 줄만이다.
  await mouse(changed("src/main/App.kt"), "contextmenu");
  expect(chosen()).toEqual(["src/main/App.kt"]);
});

it("turns off opening a file that is gone and says why, but still opens it as it was", async () => {
  workTreeHas("/work/demo/src/main/App.kt");
  await openFiles();
  await mouse(changed("src/main/Repo.kt"), "contextmenu");
  await vi.waitFor(() => expect(disabled("파일 열기")).toBe(true));
  expect(reason("파일 열기")).toContain("지금 작업 폴더에 없는 파일입니다");
  expect(disabled("Finder에서 보기")).toBe(true);
  expect(disabled("절대 경로 복사")).toBe(false);
  await mouse(menuItem("이 리비전의 파일 열기")!, "click");
  await menuClosed();
  expect(ran).toEqual([
    { id: "git.openRevisionFile", args: { rev: hashOf(1), path: "src/main/Repo.kt" } },
  ]);
  // 여럿이면 있는 것이 하나라도 있을 때 켠다. Finder 와 히스토리는 하나만이다.
  await clickFile("src/main/App.kt", { metaKey: true });
  await mouse(changed("src/main/App.kt"), "contextmenu");
  await settle();
  expect(disabled("파일 열기")).toBe(false);
  expect(reason("Finder에서 보기")).toBe("파일을 하나만 선택하세요");
  expect(reason("히스토리 보기")).toBe("파일을 하나만 선택하세요");
});

it("selects all, extends with ⇧ arrows and copies paths from the keyboard", async () => {
  workTreeHas();
  const copied = await openFiles();
  await clickFile("Cargo.lock");
  const tree = changed("Cargo.lock").closest("[role=tree]")!;
  await act(async () => (tree as HTMLElement).focus());
  await press({ key: "ArrowUp", code: "ArrowUp", shiftKey: true });
  await press({ key: "ArrowUp", code: "ArrowUp", shiftKey: true });
  expect(chosen()).toEqual(["src/main/App.kt", "src/main/Repo.kt", "Cargo.lock"]);
  await press({ key: "ArrowDown", code: "ArrowDown" });
  expect(chosen()).toEqual(["src/main/Repo.kt"]);
  await press({ key: "a", code: "KeyA", metaKey: true });
  expect(chosen()).toHaveLength(3);
  await press({ key: "c", code: "KeyC", metaKey: true, shiftKey: true });
  await vi.waitFor(() => expect(copied).toHaveBeenCalled());
  expect(copied.mock.lastCall![0].split("\n")).toHaveLength(3);
});

it("copies files with their place on disk, and a folder as itself", async () => {
  workTreeHas();
  await openFiles();
  const { copied, restore } = captureCopies();
  await clickFile("Cargo.lock");
  const folder = document.querySelector<HTMLElement>('[data-git-change-folder="src/main"]')!;
  await act(async () => {
    folder.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }),
    );
  });
  await act(async () => folder.closest<HTMLElement>("[role=tree]")!.focus());
  await press({ key: "c", code: "KeyC", metaKey: true });
  // 폴더 먼저 보인다. 고른 폴더 안의 파일은 따로 넣지 않는다.
  await vi.waitFor(() =>
    expect(copied).toEqual([
      [
        { name: "main", path: "/work/demo/src/main" },
        { name: "Cargo.lock", path: "/work/demo/Cargo.lock" },
      ],
    ]),
  );
  restore();
});

it("drops the files of a folded folder from the selection", async () => {
  workTreeHas();
  await openFiles();
  await clickFile("src/main/App.kt");
  await clickFile("Cargo.lock", { metaKey: true });
  const folder = () => document.querySelector<HTMLElement>('[data-git-change-folder="src/main"]')!;
  expect(folder().textContent).toContain("2");
  await mouse(folder().firstElementChild!, "click");
  expect(chosen()).toEqual(["Cargo.lock"]);
  expect(folder().getAttribute("aria-selected")).toBe("false");
  // 접힌 폴더도 파일과 같은 줄이라 그 줄을 고르고, 동작은 그 안의 파일에 닿는다.
  await mouse(folder(), "contextmenu");
  expect(chosen()).toEqual([]);
  expect(folder().getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector("[role=menu]")!.getAttribute("aria-label")).toContain("2");
});

it("has a handle between each of the four panes", async () => {
  await openFiles();
  const names = [...document.querySelectorAll('[data-tool-window="git"] [role=separator]')].map(
    (e) => e.getAttribute("aria-label"),
  );
  expect(names).toEqual(["브랜치 목록 너비", "커밋 상세 너비", "변경 파일 높이"]);
});

async function closeMenu() {
  await press({ key: "Escape", code: "Escape" });
  await menuClosed();
}
const callsOf = (method: string) => host.calls.filter((c) => c.method === method);
const inDialog = () => document.querySelector<HTMLElement>("[data-testid=git-confirm-dialog]");
const detailHash = () => callsOf("git.show").at(-1)?.params.rev;

it("opens a changed file's diff on double click", async () => {
  await openFiles();
  await mouse(changed("src/main/Repo.kt"), "dblclick");
  await vi.waitFor(() =>
    expect(
      callsOf("git.diff").some(
        (c) =>
          (c.params.to as { rev?: string }).rev === hashOf(1) &&
          JSON.stringify(c.params.paths) === '["src/main/Repo.kt"]',
      ),
    ).toBe(true),
  );
  // 그 리비전의 파일이 아니다.
  expect(ran).toEqual([]);
});

it("compares a commit's file with the one in the working folder, unless it is gone", async () => {
  workTreeHas("/work/demo/src/main/App.kt");
  await openFiles();
  await mouse(changed("src/main/Repo.kt"), "contextmenu");
  await vi.waitFor(() => expect(disabled("작업 폴더의 파일과 비교")).toBe(true));
  expect(reason("작업 폴더의 파일과 비교")).toContain("지금 작업 폴더에 없는 파일입니다");
  await closeMenu();
  await mouse(changed("src/main/App.kt"), "contextmenu");
  await vi.waitFor(() => expect(disabled("작업 폴더의 파일과 비교")).toBe(false));
  await mouse(menuItem("작업 폴더의 파일과 비교")!, "click");
  await menuClosed();
  await vi.waitFor(() =>
    expect(callsOf("git.diff").at(-1)!.params).toMatchObject({
      from: { kind: "commit", rev: hashOf(1) },
      to: { kind: "workTree" },
      pair: { oldPath: "src/main/App.kt", newPath: "src/main/App.kt" },
    }),
  );
});

it("goes to the parent and the child with the arrow keys and the menu", async () => {
  await openLog();
  const rows = host.rows as LogRow[];
  const at = rows.findIndex((r, i) => i > 0 && r.parents.length === 1);
  await clickRow(at);
  list()!.focus();
  await press({ key: "ArrowRight", code: "ArrowRight" }, list());
  await vi.waitFor(() => expect(detailHash()).toBe(rows[at]!.parents[0]));
  await press({ key: "ArrowLeft", code: "ArrowLeft" }, list());
  await vi.waitFor(() =>
    expect(rows.find((r) => r.hash === detailHash())!.parents).toContain(rows[at]!.parents[0]),
  );
  // 맨 위 줄에는 자식이 없다.
  await mouse(list()!, "contextmenu", 400, rowY(0));
  expect(disabled("자식 커밋으로 이동")).toBe(true);
  expect(reason("자식 커밋으로 이동")).toContain("이 목록에 자식 커밋이 없습니다");
});

it("shows only my commits by the whole email, also while the filter is a regular expression", async () => {
  host.answers.set("git.identity", { email: "me+x@example.com" });
  await openLog();
  await mouse(buttonText("작성자")!, "click");
  const mine = await vi.waitFor(() => {
    const label = [...document.querySelectorAll("label")].find(
      (l) => l.textContent === "내 커밋만",
    );
    if (!label) throw new Error("no checkbox");
    return label.querySelector("input")!;
  });
  await act(async () => mine.click());
  await vi.waitFor(() =>
    expect(logCalls().at(-1)!.params.filter).toMatchObject({ author: "<me+x@example.com>" }),
  );
  expect(buttonText("내 커밋")).toBeDefined();
  await act(async () =>
    document.querySelector<HTMLElement>('button[aria-label="정규식"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(logCalls().at(-1)!.params.filter).toMatchObject({
      author: String.raw`<me\+x@example\.com>`,
      regex: true,
    }),
  );
});

it("offers the branch popup's actions on a branch of the panel, by that branch's full name", async () => {
  host.answers.set("git.merge", {
    workTree: "/work/demo",
    outcome: "upToDate",
    head: null,
    moved: null,
    operation: null,
  });
  await openLog();
  const panel = (ref: string) => document.querySelector<HTMLElement>(`[data-ref="${ref}"]`)!;
  const items = () =>
    [...document.querySelectorAll("[role=menuitem]")].map((e) => e.textContent ?? "");
  await mouse(panel("refs/heads/feat/x"), "contextmenu");
  await vi.waitFor(() => expect(items()).toHaveLength(7));
  await mouse(menuItem("삭제")!, "click");
  await menuClosed();
  await vi.waitFor(() =>
    expect(callsOf("git.branch.delete")[0]!.params).toMatchObject({ name: "feat/x", force: false }),
  );
  // 지금 브랜치는 지우거나 합칠 수 없다.
  await mouse(panel("refs/heads/main"), "contextmenu");
  await vi.waitFor(() => expect(items()).toHaveLength(2));
  expect(menuItem("삭제")).toBeUndefined();
});

/** HEAD 의 커밋과 그 부모. */
function lastCommit(over: Record<string, unknown> = {}) {
  host.answers.set("git.show", (p: { rev: string }) => ({
    commit: p.rev,
    tree: "t",
    parents: [hashOf(1)],
    shallow: false,
    author: { name: "Kim", email: "kim@example.com", time: 1, offset: 0 },
    committer: { name: "Kim", email: "kim@example.com", time: 1, offset: 0 },
    message: "feat: add invoice\n\nbody\n",
    head: true,
    refs: [],
    ...over,
  }));
}
const UNDO = "마지막 커밋 취소…";
async function undoLast() {
  await mouse(list()!, "contextmenu", 400, rowY(0));
  await vi.waitFor(() => expect(menuItem(UNDO)).toBeDefined());
  await mouse(menuItem(UNDO)!, "click");
}

it("undoes the last commit softly after naming it, and brings the same commit back", async () => {
  (host.rows as LogRow[])[0] = { ...(host.rows as LogRow[])[0]!, parents: [hashOf(1)] };
  lastCommit();
  host.answers.set("git.reset", (p: { commit: string }) => ({
    workTree: "/work/demo",
    head: p.commit,
    moved: {
      refName: "refs/heads/main",
      previous: p.commit === hashOf(1) ? hashOf(0) : hashOf(1),
      current: p.commit,
    },
    lost: null,
  }));
  await openLog();
  // HEAD 가 아닌 줄에는 없다.
  await mouse(list()!, "contextmenu", 400, rowY(2));
  expect(menuItem(UNDO)).toBeUndefined();
  await closeMenu();
  await undoLast();
  await vi.waitFor(() => expect(inDialog()).not.toBeNull());
  expect(callsOf("git.reset")).toHaveLength(0);
  const text = await answerConfirm("커밋 취소");
  expect(text).toContain("feat: add invoice");
  expect(text).toContain("변경은 모두 스테이징된 채로 남습니다");
  expect(text).toContain("아직 푸시하지 않은 커밋입니다");
  await vi.waitFor(() =>
    expect(callsOf("git.reset")[0]!.params).toEqual({
      projectId: "p1",
      worktree: null,
      commit: hashOf(1),
      mode: "soft",
      expected: hashOf(0),
      expectedRef: "refs/heads/main",
    }),
  );
  await vi.waitFor(() => expect(buttonText("되돌리기")).toBeDefined());
  await mouse(buttonText("되돌리기")!, "click");
  await vi.waitFor(() =>
    expect(callsOf("git.reset")[1]!.params).toMatchObject({
      commit: hashOf(0),
      mode: "soft",
      expected: hashOf(1),
      expectedRef: "refs/heads/main",
    }),
  );
});

it("warns that the last commit is pushed, and does nothing when refused", async () => {
  (host.rows as LogRow[])[0] = { ...(host.rows as LogRow[])[0]!, parents: [hashOf(1)] };
  lastCommit();
  host.answers.set("git.containedIn", {
    refs: [{ name: "origin/main", fullName: "refs/remotes/origin/main", kind: "remoteBranch" }],
  });
  await openLog();
  await undoLast();
  await vi.waitFor(() => expect(inDialog()?.textContent).toContain("이미 푸시한 커밋입니다"));
  expect(inDialog()!.textContent).toContain("origin/main");
  await answerConfirm("그대로 두기");
  await settle();
  expect(callsOf("git.reset")).toHaveLength(0);
});

it("undoes nothing when HEAD or an operation changed while the dialog was open", async () => {
  (host.rows as LogRow[])[0] = { ...(host.rows as LogRow[])[0]!, parents: [hashOf(1)] };
  lastCommit();
  host.answers.set("git.reset", {
    error: { code: ERROR_CODE.CONFLICT, message: "HEAD is no longer there", data: null },
  });
  await openLog();
  await undoLast();
  await answerConfirm("커밋 취소");
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("마지막 커밋이 바뀌어 취소하지 않았습니다"),
  );
  expect(buttonText("되돌리기")).toBeUndefined();

  await undoLast();
  await vi.waitFor(() => expect(inDialog()).not.toBeNull());
  host.answers.set("git.operation", { operation: { kind: "merge" } });
  await answerConfirm("커밋 취소");
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("진행 중인 병합이나 리베이스를 먼저 끝내세요"),
  );
  expect(callsOf("git.reset")).toHaveLength(1);

  // 메뉴를 연 뒤 다른 곳에서 커밋했다: 누른 줄이 더는 마지막 커밋이 아니다.
  host.answers.set("git.operation", { operation: null });
  host.answers.set("git.refs", {
    ...REFS,
    head: { kind: "branch", name: "main", commit: "e".repeat(40) },
  });
  await undoLast();
  await settle();
  expect(inDialog()).toBeNull();
  expect(callsOf("git.reset")).toHaveLength(1);
});
