// @vitest-environment happy-dom
// 프로젝트 창(App kind="project")을 가짜 Host 에 붙여 「실행」 툴 윈도우를 띄운다(17-m6-plan M6-06): 다시 불러온 창이 `run.list` ·
// `run.attach { since: 0 }` 으로 앞 출력을 보인다(완료 기준 ③), 에이전트가 띄운 실행의 탭이 생기고 상태바에 수가 보인다(④ · ⑦),
// 실행이 남은 채 창을 닫으면 확인이 뜨고 처음 포커스가 [취소]다(⑤). StrictMode 로 그린다(test-support/strict-mode.ts).

import type {
  ConfigView,
  HostInfo,
  KeymapFile,
  RunChainEvent,
  RunHistoryEntry,
  RunHistoryList,
  RunInfo,
  RunRemoteEnd,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { createThemeStore } from "../theme/theme-store";
import { expectRovingToolbar } from "../test-support/toolbar";
import { clearToasts, toastTexts } from "../test-support/toasts";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { runInfo } from "./fake-run-host";
import { windowRuns } from "./run-tabs";
import { runStrings } from "./strings";
import { act, endTest, it } from "../test-support/ended-test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  runs: [] as unknown[],
  attaches: [] as { streamId: number; params: Record<string, unknown> }[],
  runSubscriptions: [] as number[],
  /** 구독마다 들은 토픽 — 가짜 Host 는 들은 토픽만 보낸다. */
  topics: new Map<number, string[]>(),
  calls: [] as string[],
  sent: [] as { method: string; params: Record<string, unknown> }[],
  /** 시험이 정한 답(메서드별). 없으면 「없는 메서드」 다. */
  answers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  /** 메서드마다 돌려줄 오류. `answers` 보다 먼저 본다. */
  errors: {} as Record<string, { code: number; message: string; data?: unknown }>,
  send: (_m: object) => {},
}));

const opened = vi.hoisted(() => [] as string[]);
vi.mock("@tauri-apps/plugin-opener", () => ({
  revealItemInDir: async () => {},
  openUrl: async (url: string) => {
    opened.push(url);
  },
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
      host.send = send;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        host.calls.push(m.method);
        host.sent.push({ method: m.method, params: m.params });
        const error = host.errors[m.method];
        if (error) return send({ id: m.id, error });
        const answer = host.answers[m.method];
        if (answer) return reply(answer(m.params));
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
          case "project.get":
            return reply({ id: "p1", name: "demo", roots: ["/main"] });
          case "project.trust":
            return reply({ trusted: true, ownerId: "p1", asked: true });
          case "task.list":
            return reply([]);
          case "events.subscribe": {
            const id = next++;
            const topics = (m.params as { topics?: string[] }).topics ?? [];
            host.topics.set(id, topics);
            if (topics.includes("run.started")) host.runSubscriptions.push(id);
            return reply({ subscriptionId: id });
          }
          case "run.list":
            return reply({ runs: host.runs });
          case "run.attach": {
            const streamId = next++;
            host.attaches.push({ streamId, params: m.params });
            return reply({ streamId });
          }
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

let settingsOpened = 0;
let menuAction: ((action: string) => void) | undefined;
let guard: ((beforeAsk?: () => Promise<void>) => Promise<boolean>) | undefined;
const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: (handler) => {
    menuAction = handler;
    return () => {
      menuAction = undefined;
    };
  },
  openSettings: async () => {
    settingsOpened += 1;
  },
  closeWindow: async () => {},
  guardClose: (shouldClose) => {
    guard = shouldClose;
    return () => {
      if (guard === shouldClose) guard = undefined;
    };
  },
};

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.runs = [];
  host.attaches = [];
  host.runSubscriptions = [];
  host.calls = [];
  host.sent = [];
  host.answers = {};
  host.errors = {};
  settingsOpened = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/?window=project&project=p1");
});

afterEach(async () => {
  await endTest();
  act(() => windowRuns().disposeAll());
  act(() => root?.unmount());
  root = undefined;
  guard = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function mount() {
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
      <ThemeStoreProvider store={store}>
        <App kind="project" native={native} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
}

function chunk(streamId: number, data: object) {
  host.send({ method: "stream.chunk", params: { streamId, data } });
}

function event(topic: string, run: object) {
  for (const subscriptionId of host.runSubscriptions.filter((id) =>
    host.topics.get(id)?.includes(topic),
  ))
    host.send({
      method: "events.event",
      params: { subscriptionId, projectId: "p1", topic, payload: run },
    });
}

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const tabEls = () => [...document.querySelectorAll<HTMLElement>("[data-testid=run-tab]")];

async function openRunToolWindow() {
  await act(async () => menuAction!("toolWindow.run"));
  await settle();
}

it("shows a reloaded window the output its runs printed before", async () => {
  // 창을 다시 불러온 때: Host 에 실행(끝남)과 그 출력이 남아 있다.
  const run = runInfo({ runId: "r1", state: "exited", exit: { code: 0, signal: null } });
  host.runs = [run];
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.attaches).toHaveLength(1));
  const { streamId, params } = host.attaches[0]!;
  expect(params).toEqual({ runId: "r1", since: 0 });
  await act(async () => {
    chunk(streamId, { kind: "attached", run, from: 0, dropped: 0 });
    chunk(streamId, { kind: "output", offset: 0, data: b64("VITE ready in 300 ms\r\n") });
    chunk(streamId, { kind: "exited", exit: { code: 0, signal: null } });
  });
  await settle();
  expect(tabEls().map((t) => t.dataset.runId)).toEqual(["r1"]);
  expect(tabEls()[0]!.querySelector("[data-testid=run-tab-exit]")?.textContent).toBe("종료 코드 0");
  const term = windowRuns().console("r1")!.term;
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe("VITE ready in 300 ms");
});

it("moves through the run toolbar with ↑ / ↓ after one Tab (19-v1-plan V1-45)", async () => {
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  await act(async () => event("run.started", runInfo({ runId: "a1", name: "test" })));
  await settle();
  expectRovingToolbar(
    document.querySelector<HTMLElement>('[role="toolbar"][aria-orientation="vertical"]')!,
  );
});

it("opens a tab for a run an agent started and counts it in the status bar", async () => {
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  await act(async () =>
    event(
      "run.started",
      runInfo({
        runId: "a1",
        name: "test",
        launchedBy: { kind: "agent", session: "s1", client: "claude-code" },
      }),
    ),
  );
  await settle();
  expect(tabEls().map((t) => [t.dataset.runId, t.dataset.launchedBy])).toEqual([["a1", "agent"]]);
  expect(document.querySelector("[data-testid=status-run]")?.textContent).toBe("실행 1");
  // 끝나면 상태바 수가 사라진다.
  await act(async () =>
    event(
      "run.exited",
      runInfo({
        runId: "a1",
        state: "exited",
        exit: { code: 1, signal: null },
        launchedBy: { kind: "agent", session: "s1", client: "claude-code" },
      }),
    ),
  );
  await settle();
  expect(document.querySelector("[data-testid=status-run]")).toBeNull();
});

it("asks before closing the window with runs left, Cancel focused first", async () => {
  host.runs = [
    runInfo({ runId: "r1", name: "dev" }),
    // 클라이언트 이름은 에이전트가 정한 글이다 — 보이지 않는 글자는 표지로 보인다(실기 3회차 O-14, 리뷰 2).
    runInfo({
      runId: "a1",
      name: "e2e",
      launchedBy: { kind: "agent", session: "s1", client: "claude\u202E-code" },
    }),
    runInfo({ runId: "old", state: "exited", exit: { code: 0, signal: null } }),
  ];
  await mount();
  expect(guard).toBeDefined();
  let answer: Promise<boolean> | undefined;
  await act(async () => {
    answer = guard!();
  });
  await settle();
  const dialog = document.querySelector("[data-testid=run-close-dialog]")!;
  expect(dialog.textContent).toContain("실행 중 2개");
  const items = [...dialog.querySelectorAll<HTMLElement>("[data-testid=run-close-item]")];
  expect(items.map((i) => [i.dataset.launchedBy, i.textContent])).toEqual([
    ["window", "dev직접 실행"],
    ["agent", "e2e에이전트(claude⟨U+202E⟩-code)가 실행"],
  ]);
  expect(document.activeElement?.textContent).toBe("취소");
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await expect(answer).resolves.toBe(false);

  // Esc(바깥 누르기와 같은 닫기)도 [취소]다 — 실행을 끄는 쪽으로 가지 않는다.
  await act(async () => {
    answer = guard!();
  });
  await settle();
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
    ),
  );
  await expect(answer).resolves.toBe(false);
  expect(document.querySelector("[data-testid=run-close-dialog]")).toBeNull();

  // 「끝내고 닫기」 는 닫기를 막지 않는다(끝내기는 창이 사라질 때 Host 가 한다).
  await act(async () => {
    answer = guard!();
  });
  await settle();
  const confirm = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "중지하고 닫기",
  )!;
  await act(async () => confirm.click());
  await expect(answer).resolves.toBe(true);
});

it("shows a hidden tab before it asks about the runs, only when there are some", async () => {
  host.runs = [runInfo({ runId: "r1", name: "dev" })];
  await mount();
  const dialog = () => document.querySelector("[data-testid=run-close-dialog]");
  // 숨은 탭이 보일 때까지 묻지 않는다.
  let shown!: () => void;
  const show = vi.fn(() => new Promise<void>((resolve) => (shown = resolve)));
  let answer: Promise<boolean> | undefined;
  await act(async () => void (answer = guard!(show)));
  await settle();
  expect(show).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  await act(async () => shown());
  await settle();
  expect(dialog()).not.toBeNull();
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await expect(answer).resolves.toBe(false);

  host.runs = [];
  await act(async () => void (answer = guard!(show)));
  await expect(answer).resolves.toBe(true);
  expect(show).toHaveBeenCalledTimes(1);
});

it("asks again about a run that started while it was asking, not about the ones already shown", async () => {
  host.runs = [runInfo({ runId: "r1", name: "dev" })];
  await mount();
  const items = () =>
    [...document.querySelectorAll("[data-testid=run-close-item] .font-medium")].map(
      (e) => e.textContent,
    );
  const confirm = async () => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "중지하고 닫기",
    )!;
    await act(async () => button.click());
    await settle();
  };
  let answer: Promise<boolean> | undefined;
  await act(async () => void (answer = guard!()));
  await settle();
  host.runs = [...host.runs, runInfo({ runId: "late", name: "late" })];
  await confirm();
  expect(items()).toEqual(["dev", "late"]);
  // 다시 묻는 동안 시작된 것도 묻는다.
  host.runs = [...host.runs, runInfo({ runId: "later", name: "later" })];
  await confirm();
  expect(items()).toEqual(["dev", "late", "later"]);
  await confirm();
  expect(items()).toEqual([]);
  await expect(answer).resolves.toBe(true);
});

it("closes without asking when nothing is running", async () => {
  host.runs = [runInfo({ runId: "old", state: "exited", exit: { code: 0, signal: null } })];
  await mount();
  let answer: Promise<boolean> | undefined;
  await act(async () => {
    answer = guard!();
  });
  await expect(answer).resolves.toBe(true);
  expect(document.querySelector("[data-testid=run-close-dialog]")).toBeNull();
});

it("shows the ports a run listens on and opens them in the browser", async () => {
  opened.length = 0;
  host.runs = [runInfo({ runId: "r1", name: "dev" })];
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  expect(document.querySelector("[data-testid=run-tab-port]")).toBeNull();
  await act(async () =>
    event(
      "run.ports",
      runInfo({
        runId: "r1",
        name: "dev",
        ports: [
          { port: 5173, allAddresses: false, addresses: ["127.0.0.1"] },
          { port: 8080, allAddresses: true, addresses: ["0.0.0.0", "::"] },
          { port: 9229, allAddresses: false, addresses: ["::1"] },
        ],
      }),
    ),
  );
  await settle();
  const chips = [...document.querySelectorAll<HTMLElement>("[data-testid=run-tab-port]")];
  expect(chips.map((c) => [c.dataset.port, c.dataset.allAddresses])).toEqual([
    ["5173", "false"],
    ["8080", "true"],
    ["9229", "false"],
  ]);
  expect(chips[0]!.textContent).toBe(":5173");
  // 「모든 주소」 표지는 0.0.0.0 · :: 에 듣는 포트에만.
  expect(chips[1]!.querySelector("[data-testid=run-port-all-addresses]")?.textContent).toBe(
    "외부 접속 가능",
  );
  expect(chips[0]!.querySelector("[data-testid=run-port-all-addresses]")).toBeNull();
  expect(chips[0]!.title).toBe("http://localhost:5173 열기");
  // 상태바에도 보인다.
  const status = [...document.querySelectorAll<HTMLElement>("[data-testid=status-run-port]")];
  expect(status.map((c) => c.dataset.port)).toEqual(["5173", "8080", "9229"]);

  // 누르면 바깥 브라우저 — 모든 주소여도 localhost, IPv6 에만 들으면 [::1].
  await act(async () => chips[0]!.click());
  await act(async () => chips[1]!.click());
  await act(async () => chips[2]!.click());
  await act(async () => status[0]!.click());
  expect(opened).toEqual([
    "http://localhost:5173",
    "http://localhost:8080",
    "http://[::1]:9229",
    "http://localhost:5173",
  ]);

  // 끝나면 칩이 사라진다(끝난 실행에 포트가 실려 와도 그리지 않는다).
  await act(async () =>
    event(
      "run.exited",
      runInfo({
        runId: "r1",
        state: "exited",
        exit: { code: 0, signal: null },
        ports: [{ port: 5173, allAddresses: false, addresses: ["127.0.0.1"] }],
      }),
    ),
  );
  await settle();
  expect(document.querySelector("[data-testid=run-tab-port]")).toBeNull();
  expect(document.querySelector("[data-testid=status-run-port]")).toBeNull();
});

// --- 실행 기록 · 준비 조건(22-run-history-plan 「화면」) -----------------------------------------------------------------

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);
const sent = (method: string) => host.sent.filter((c) => c.method === method).map((c) => c.params);
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-history-row]")];
const picked = () =>
  rows().find((r) => r.getAttribute("aria-selected") === "true")?.dataset.historyRow;
const press = (el: Element, key: string) =>
  act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const click = async (el: Element | null | undefined) => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  );

let nextId = 100;
function pastRun(runId: string, patch: Partial<RunHistoryEntry> = {}): RunHistoryEntry {
  return {
    id: nextId--,
    runId,
    config: "web",
    name: "Web",
    kind: "process",
    configType: "command",
    launchedBy: "person",
    client: null,
    worktree: null,
    cwd: "/main/app",
    profile: null,
    startedAt: Date.UTC(2026, 10, 18, 9, 30),
    endedAt: Date.UTC(2026, 10, 18, 9, 31, 5),
    outcome: "exited",
    exit: { code: 0, signal: null },
    stopped: false,
    unexpectedExit: false,
    restartOf: null,
    log: "kept",
    logBytes: 10,
    ...patch,
  };
}

function historyHost(entries: RunHistoryEntry[], more: Partial<RunHistoryList> = {}) {
  host.answers = {
    "run.history.list": () => ({ entries, more: false, enabled: true, logs: true, ...more }),
    "run.history.log": ({ runId }) => ({
      entry: entries.find((e) => e.runId === runId),
      data: b64(`log of ${String(runId)}\r\n`),
    }),
    "run.config.list": () => ({
      configs: [{ id: "web", config: { name: "Web", type: "command" }, layers: [] }],
      unusable: [],
      detected: [],
      detectProblems: [],
      taskLists: [],
      problem: null,
    }),
  };
}

async function openHistory() {
  await mount();
  await openRunToolWindow();
  await click(byTestId("run-history-tab"));
  await settle();
}

it("lists the past runs with their results and shows the saved log of the picked one", async () => {
  historyHost([
    pastRun("h1", { exit: { code: 1, signal: null }, launchedBy: "agent", client: "claude" }),
    pastRun("h2", { outcome: "unknown", exit: null, endedAt: null, log: "lost" }),
    pastRun("h3", { unexpectedExit: true }),
    pastRun("h4", { stopped: true, exit: { code: null, signal: "Terminated: 15" } }),
  ]);
  await openHistory();
  expect(rows().map((r) => r.querySelector(".ml-auto")?.textContent)).toEqual([
    "종료 코드 1",
    "결과를 알 수 없음",
    "예기치 않게 종료됨",
    "중지됨",
  ]);
  expect(rows()[0]!.textContent).toContain("1분 5초");
  expect(rows()[0]!.querySelector("[aria-label]")?.getAttribute("aria-label")).toContain("claude");
  expect(sent("run.history.log")).toEqual([{ projectId: "p1", runId: "h1" }]);
  await click(rows()[1]);
  expect(byTestId("run-history-log")).toBeNull();
  expect(byTestId("run-history")!.textContent).toContain(
    "Pitwall이 예기치 않게 종료되어 로그가 없습니다",
  );
});

it("walks the list with the arrow keys and keeps the picked run when a new one appears", async () => {
  const entries = [pastRun("h1"), pastRun("h2"), pastRun("h3")];
  historyHost(entries);
  await openHistory();
  const list = document.querySelector('[role=listbox][aria-label="기록"]')!;
  expect((list as HTMLElement).tabIndex).toBe(0);
  await press(list, "ArrowDown");
  expect(picked()).toBe("h2");
  expect(list.getAttribute("aria-activedescendant")).toBe(rows()[1]!.id);
  await press(list, "End");
  expect(picked()).toBe("h3");
  await press(list, "ArrowDown");
  expect(picked()).toBe("h3");
  await press(list, "Home");
  await press(list, "ArrowUp");
  expect(picked()).toBe("h1");
  // 에이전트의 실행이 끝났다 — 목록을 다시 읽어도 보던 줄은 그대로다.
  entries.unshift(pastRun("h0"));
  await act(async () =>
    event(
      "run.exited",
      runInfo({
        runId: "h0",
        state: "exited",
        exit: { code: 0, signal: null },
        launchedBy: { kind: "agent", session: "s1", client: null },
      }),
    ),
  );
  await settle();
  expect(rows().map((r) => r.dataset.historyRow)).toEqual(["h0", "h1", "h2", "h3"]);
  expect(picked()).toBe("h1");
});

it("moves along the tabs with ← / → and Home / End, the history tab included", async () => {
  historyHost([pastRun("h1")]);
  host.runs = [runInfo({ runId: "r1", name: "one" }), runInfo({ runId: "r2", name: "two" })];
  await mount();
  await openRunToolWindow();
  const heads = () => [...document.querySelectorAll<HTMLElement>("[data-tab-head]")];
  await vi.waitFor(() => expect(heads()).toHaveLength(3));
  expect(heads().filter((h) => h.tabIndex === 0)).toHaveLength(1);
  heads()[1]!.focus();
  await press(heads()[1]!, "ArrowRight");
  expect(document.activeElement).toBe(byTestId("run-history-tab"));
  expect(byTestId("run-history-tab")!.getAttribute("aria-selected")).toBe("true");
  expect(heads().map((h) => h.tabIndex)).toEqual([-1, -1, 0]);
  await press(document.activeElement!, "ArrowRight");
  expect(document.activeElement).toBe(heads()[0]);
  expect(windowRuns().store.getState().activeKey).toBe("r1");
  expect(byTestId("run-history")).toBeNull();
  await press(document.activeElement!, "End");
  expect(byTestId("run-history-tab")!.getAttribute("aria-selected")).toBe("true");
});

it("goes to a tab from anywhere on its head, and leaves its buttons to their own work", async () => {
  host.runs = [
    runInfo({ runId: "r1", name: "one", state: "exited", exit: { code: 143, signal: null } }),
    runInfo({
      runId: "r2",
      name: "two",
      ports: [{ port: 6006, addresses: ["0.0.0.0"], allAddresses: true }],
    }),
  ];
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(tabEls()).toHaveLength(2));
  const [one, two] = tabEls() as [HTMLElement, HTMLElement];
  const active = () => windowRuns().store.getState().activeKey;
  const click = (el: Element) => act(async () => (el as HTMLElement).click());
  const port = two.querySelector<HTMLElement>("[data-testid=run-tab-port]")!;
  const places: [string, HTMLElement, Element][] = [
    ["the state dot", one, one.querySelector(".rounded-full")!],
    ["the exit code", one, one.querySelector("[data-testid=run-tab-exit]")!],
    ["the padding", one, one],
    ["beside the port", two, port.parentElement!],
    ["the name", two, two.querySelector("[data-tab-head]")!],
  ];
  for (const [where, head, el] of places) {
    const [key, other] = head === one ? ["r1", "r2"] : ["r2", "r1"];
    await act(async () => windowRuns().activate(other!));
    await click(el);
    expect(active(), where).toBe(key);
  }
  // 「기록」 을 보는 중에도 탭의 여백이 그 탭으로 데려간다.
  await click(byTestId("run-history-tab")!);
  await click(one);
  expect(byTestId("run-history")).toBeNull();
  // 포트는 주소를 열기만, 닫기는 닫기만 한다.
  const openUrl = vi.spyOn(windowRuns(), "openUrl").mockImplementation(() => {});
  await click(port.querySelector("[data-testid=run-port-all-addresses]")!);
  expect(openUrl).toHaveBeenCalledOnce();
  expect(active()).toBe("r1");
  await act(async () => windowRuns().activate("r2"));
  await click(one.querySelector('[aria-label="‘one’ 닫기"]')!);
  expect(tabEls().map((t) => t.dataset.runId)).toEqual(["r2"]);
  expect(active()).toBe("r2");
});

it("gives the tab role to the element that takes the focus", async () => {
  host.runs = [
    runInfo({ runId: "r1", name: "one", state: "exited", exit: { code: 143, signal: null } }),
  ];
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(tabEls()).toHaveLength(1));
  const tab = tabEls()[0]!.querySelector<HTMLElement>("[data-tab-head]")!;
  expect(tab.getAttribute("role")).toBe("tab");
  expect(tab.getAttribute("aria-selected")).toBe("true");
  // 탭의 아래 요소는 낭독기에 이름으로만 전해진다 — 닫기 버튼은 탭 밖에 있어야 읽힌다.
  expect(document.querySelector("[role=tablist] [role=tab] button")).toBeNull();
  const described = tab.getAttribute("aria-describedby")!.split(" ");
  expect(described.map((id) => document.getElementById(id)?.textContent).join(" ")).toContain(
    "종료 코드 143",
  );
});

it("asks before it deletes the history, starting at cancel, and a double click does not answer", async () => {
  const entries = [pastRun("h1")];
  historyHost(entries);
  host.answers["run.history.clear"] = () => entries.splice(0).length;
  await openHistory();
  const trash = buttonNamed("기록 삭제")!;
  await act(async () => trash.click());
  const dialog = await vi.waitFor(() => {
    const d = byTestId("run-history-clear");
    expect(d).not.toBeNull();
    return d!;
  });
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("취소"));
  // 두 번 누르기의 둘째는 창 바깥(휴지통 자리)에 떨어진다.
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      trash.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 2 }));
  });
  await settle();
  expect(byTestId("run-history-clear")).not.toBeNull();
  expect(sent("run.history.clear")).toEqual([]);
  const confirm = buttonNamed("삭제", dialog)!;
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  await settle();
  expect(sent("run.history.clear")).toEqual([{ projectId: "p1" }]);
  expect(byTestId("run-history-empty")!.textContent).toBe("실행 기록이 없습니다");
});

it("says a copy goes with the history, and shows why it could not be deleted", async () => {
  await clearToasts();
  historyHost([pastRun("h1")]);
  host.errors["run.history.clear"] = {
    code: -32003,
    message: "the run history is unavailable",
    data: "history.db.v1: Permission denied",
  };
  await openHistory();
  await act(async () => buttonNamed("기록 삭제")!.click());
  const dialog = await vi.waitFor(
    () => byTestId("run-history-clear") ?? expect.fail("no confirmation"),
  );
  expect(dialog.textContent).toContain("복사본도 함께 삭제됩니다");
  await act(async () => buttonNamed("삭제", dialog)!.click());
  await vi.waitFor(() =>
    expect(toastTexts().join()).toMatch(/기록을 삭제하지 못했습니다.*history\.db\.v1/s),
  );
  expect(byTestId("run-history-empty")).toBeNull();
});

it("runs a past configuration again and goes to its tab, and not one that is gone", async () => {
  historyHost([pastRun("h1", { profile: "ci" }), pastRun("h2", { config: "old", name: "Old" })]);
  host.answers["run.start"] = () => runInfo({ runId: "n1", config: "web", name: "Web" });
  await openHistory();
  await vi.waitFor(() =>
    expect((byTestId("run-history-rerun") as HTMLButtonElement).disabled).toBe(false),
  );
  await click(rows()[1]);
  expect((byTestId("run-history-rerun") as HTMLButtonElement).disabled).toBe(true);
  expect(byTestId("run-history-rerun")!.title).toContain("더 이상 없어");
  await click(rows()[0]);
  await click(byTestId("run-history-rerun"));
  expect(sent("run.start")).toMatchObject([
    { projectId: "p1", configId: "web", profile: "ci", worktree: null },
  ]);
  await vi.waitFor(() => expect(byTestId("run-history")).toBeNull());
  expect(windowRuns().store.getState().activeKey).toBe("n1");
});

it("opens the settings from an empty history that is turned off", async () => {
  historyHost([], { enabled: false });
  await openHistory();
  expect(byTestId("run-history-empty")!.textContent).toContain("저장하지 않도록");
  await click(buttonNamed("설정 열기"));
  expect(settingsOpened).toBe(1);
});

it("links files in a saved log against the folder the run had", async () => {
  historyHost([pastRun("h1", { cwd: "/main/app" })]);
  await openHistory();
  // 콘솔과 같은 연결 · 여는 길을 쓴다.
  expect(windowRuns().linkDeps("local")).toBeDefined();
  expect(windowRuns().linkDeps("mini")).toBeUndefined();
});

const chainEvent = (patch: Partial<RunChainEvent>): RunChainEvent => ({
  chainId: "c1",
  projectId: "p1",
  config: "e2e",
  state: "running",
  runs: ["s1"],
  step: null,
  message: null,
  launchedBy: { kind: "window", window: null },
  waitingFor: [],
  ...patch,
});
const waitingServer = (state: "waiting" | "ready" | "timedOut") =>
  runInfo({
    runId: "s1",
    config: "api",
    name: "API",
    ready: { state, port: 8000, log: null, timeoutMs: 60_000, readyAt: null },
  });

it("says what a chain waits for until the server is ready", async () => {
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  for (const [id, topics] of host.topics)
    if (topics.includes("run.chain")) host.runSubscriptions.push(id);
  await act(async () => event("run.started", waitingServer("waiting")));
  await act(async () => event("run.chain", chainEvent({ waitingFor: ["s1"] })));
  await settle();
  expect(byTestId("run-tab-ready")!.textContent).toBe("준비 중");
  expect(byTestId("run-waiting")!.textContent).toBe(
    "API 준비를 기다리는 중입니다. 준비되면 e2e 구성을 실행합니다.포트 8000",
  );
  await act(async () => event("run.ready", waitingServer("timedOut")));
  expect(byTestId("run-tab-ready")!.textContent).toBe("준비 시간 초과");
  await act(async () => event("run.ready", waitingServer("ready")));
  expect(byTestId("run-tab-ready")).toBeNull();
  expect(byTestId("run-waiting")).toBeNull();
});

it("says that a command still connects, and how one without an exit code ended", async () => {
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  const phase = { kind: "connecting" as const, since: Date.now(), limitSecs: 60 };
  const ssh = (patch: Partial<RunInfo>) => runInfo({ runId: "s1", kind: "ssh", ...patch });
  await act(async () => event("run.started", ssh({ phase })));
  expect(byTestId("run-tab-phase")!.textContent).toBe("연결 중");
  await act(async () => event("run.phase", ssh({ phase: { ...phase, kind: "prompt" } })));
  expect(byTestId("run-tab-phase")!.textContent).toBe("답을 기다리는 중");
  await act(async () => event("run.phase", ssh({ phase: null })));
  expect(byTestId("run-tab-phase")).toBeNull();
  const end = (remote: RunRemoteEnd) =>
    act(async () =>
      event("run.exited", ssh({ state: "exited", exit: { code: null, signal: null, remote } })),
    );
  await end({ reason: "notConnected", mayStillRun: false, started: false, connectTimedOut: true });
  expect(byTestId("run-tab-exit")!.textContent).toBe("연결하지 못함");
});

it("names every end of a command sent over SSH", async () => {
  const T = runStrings(bundledTranslator("ko"));
  const say = (remote: RunRemoteEnd) => {
    const exit = { code: null, signal: null, remote };
    return [T.exit(exit), T.exitedLine(exit)];
  };
  const seen = [
    say({ reason: "notConnected", mayStillRun: false }),
    say({ reason: "notConnected", mayStillRun: false, connectTimedOut: true }),
    say({ reason: "stopped", mayStillRun: false, started: false }),
    say({ reason: "stopped", mayStillRun: false }),
    say({ reason: "stopped", mayStillRun: true }),
    say({ reason: "timedOut", mayStillRun: false }),
    say({ reason: "timedOut", mayStillRun: true }),
    say({ reason: "connectionLost", mayStillRun: true }),
    say({ reason: "connectionLost", mayStillRun: false }),
  ];
  expect(seen.map(([tab]) => tab)).toEqual([
    "연결하지 못함",
    "연결하지 못함",
    "중지됨",
    "중지됨",
    "결과를 알 수 없음",
    "시간 제한 초과",
    "결과를 알 수 없음",
    "결과를 알 수 없음",
    "결과를 알 수 없음",
  ]);
  // 아직 돌 수 있을 때만 그렇게 말한다.
  expect(seen.map(([, line]) => line!.includes("아직 실행 중일 수 있음"))).toEqual([
    false,
    false,
    false,
    false,
    true,
    false,
    true,
    true,
    false,
  ]);
});

it("tells when a server ended by itself and starts it again only when asked", async () => {
  host.answers["run.restart"] = () => runInfo({ runId: "s2", name: "API", restartOf: "s1" });
  await mount();
  await openRunToolWindow();
  await vi.waitFor(() => expect(host.runSubscriptions.length).toBeGreaterThan(0));
  for (const [id, topics] of host.topics)
    if (topics.includes("run.chain") && !host.runSubscriptions.includes(id))
      host.runSubscriptions.push(id);
  await act(async () => event("run.started", waitingServer("ready")));
  await act(async () =>
    event("run.exited", {
      ...waitingServer("ready"),
      state: "exited",
      exit: { code: 0, signal: null },
      unexpectedExit: true,
    }),
  );
  await settle();
  expect(byTestId("run-tab-exit")!.textContent).toBe("예기치 않게 종료됨 · 종료 코드 0");
  expect(document.body.textContent).toContain("서버가 예기치 않게 종료되었습니다: API");
  expect(sent("run.restart")).toEqual([]);
  const again = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.textContent === "다시 실행",
  );
  await click(again[0]);
  expect(sent("run.restart")).toMatchObject([{ runId: "s1" }]);
});
