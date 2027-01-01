// @vitest-environment happy-dom
// 현황(docs/design/23-overview-plan.md 「화면」)을 앱 그대로(App kind="welcome")에 가짜 Host 를 붙여 본다. 승인 규칙은 Host 가 지키고
// (crates/pw-mcp/src/approval.rs 의 시험), 여기서는 화면이 그 규칙을 손쉽게 어기게 하지 않는지를 본다: 목록에 허용이 없음, 두 번 누르기,
// 한글 조합 중의 Enter, 줄이 바뀌는 사이의 누름, 에이전트가 꾸민 글.

import type {
  McpApprovalRequest,
  McpRequestRow,
  McpWaitingRequest,
  Project,
  RemoteAccess,
  RunOverview,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import { approvalStore, dismiss, opened, resetApprovals } from "../mcp/approvals";
import { forgetAnswer, REPEAT_PRESS_MS } from "../mcp/repeat-press";
import { mcpStrings } from "../mcp/strings";
import { act, endTest, it } from "../test-support/ended-test";
import { screenShows, showEverything } from "../test-support/on-screen";
import { fakeTabsNative } from "../test-support/tabs";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { ARM_DELAY_MS } from "../ui/armed";
import type { WelcomeNative } from "./native";
import { welcomeStrings } from "./strings";
import { LINGER_MS, SETTLE_MS } from "./waiting-rows";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/** 다른 머신 하나. 연결마다 `send` 가 바뀐다. */
interface FarHost {
  waiting: { id: number }[];
  runs: unknown[];
  details: Map<number, unknown>;
  projects: unknown[];
  calls: { method: string; params: never }[];
  /** 옛 판이라 현황의 메서드를 모른다. */
  old?: boolean;
  /** 열린 연결의 수. */
  opened: number;
  closed: number;
  push(): void;
  drop(): void;
}

const host = vi.hoisted(() => ({
  projects: [] as unknown[],
  waiting: [] as unknown[],
  /** 답을 기다리는 흐름(`flow.waiting`). */
  flows: [] as unknown[],
  runs: { runs: [], last: [] } as unknown,
  /** `mcp.approval.open` 의 답. 없는 id 면 `ended` 로 거절한다. */
  details: new Map<number, unknown>(),
  /** 끝난 까닭(`data.reason`). 없으면 `ended`. */
  reasons: new Map<number, string>(),
  /** 답을 이 오류로 거절한다. */
  refuse: undefined as object | undefined,
  history: [] as { state: string }[],
  git: {} as Record<string, object | { error: object }>,
  calls: [] as { method: string; params: never }[],
  next: 1,
  /** 이 컴퓨터가 아는 원격 호스트(`remote.hosts.list`). */
  hosts: [] as unknown[],
  /** 붙어 있는 다른 머신의 Host. */
  far: {} as Record<string, FarHost>,
  bundles: [] as unknown[],
  /** `remote.status` 를 알린다. */
  linkChanged: () => {},
  /** 열린 스트림: id → 메서드. 연결을 닫으면 그 연결의 것도 끝난다. */
  streams: new Map<number, string>(),
  send: (_message: object) => {},
  waitingNow() {
    const count = this.waiting.length;
    return { total: count, elsewhere: count, unheard: count, requests: this.waiting };
  },
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async (target: { hostId?: string }) => {
      const [client, server] = pair();
      const far = target.hostId === undefined ? undefined : host.far[target.hostId];
      if (target.hostId !== undefined && target.hostId !== "local") {
        if (!far) throw new Error("unknownHost");
        far.opened++;
        let stream = 0;
        const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
        const now = () => ({
          total: far.waiting.length,
          elsewhere: 0,
          unheard: 0,
          requests: far.waiting,
        });
        far.push = () =>
          send({ method: "stream.chunk", params: { streamId: stream, data: now() } });
        far.drop = () => server.close();
        server.onMessage((text) => {
          const m = JSON.parse(text) as { id?: number; method: string; params: never };
          far.calls.push({ method: m.method, params: m.params });
          const reply = (result: unknown) => send({ id: m.id, result });
          if (far.old) return send({ id: m.id, error: { code: -32601, message: "no method" } });
          switch (m.method) {
            case "mcp.waiting":
            case "run.overview": {
              const streamId = host.next++;
              if (m.method === "mcp.waiting") stream = streamId;
              reply({ streamId });
              const data = m.method === "mcp.waiting" ? now() : { runs: far.runs, last: [] };
              return send({ method: "stream.chunk", params: { streamId, data } });
            }
            case "project.list":
              return reply(far.projects);
            case "mcp.approval.open":
              return reply(far.details.get((m.params as { id: number }).id));
            case "mcp.approval.answer":
              return reply(null);
          }
        });
        return {
          transport: client,
          close: async () => {
            far.closed++;
            server.close();
          },
        };
      }
      const mine: number[] = [];
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      host.send = send;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const gone = (id: number) =>
          send({
            id: m.id,
            error: {
              code: -32004,
              message: "gone",
              data: { reason: host.reasons.get(id) ?? "ended" },
            },
          });
        host.calls.push({ method: m.method, params: m.params });
        const stream = (first: unknown) => {
          const streamId = host.next++;
          mine.push(streamId);
          host.streams.set(streamId, m.method);
          reply({ streamId });
          send({ method: "stream.chunk", params: { streamId, data: first } });
        };
        switch (m.method) {
          case "stream.cancel":
            return void host.streams.delete((m.params as { streamId: number }).streamId);
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({ snapshot: { files: [], notices: [] }, error: null });
          case "keymap.get":
            return reply({
              id: "pitwall-default",
              extension: "dev.pitwall.keymap-default",
              kind: "base",
              content: DEFAULT_KEYMAP_TOML,
            });
          case "events.subscribe": {
            const subscriptionId = host.next++;
            if (JSON.stringify(m.params).includes("remote.status"))
              host.linkChanged = () =>
                send({
                  method: "events.event",
                  params: { subscriptionId, topic: "remote.status", payload: null },
                });
            return reply({ subscriptionId });
          }
          case "remote.hosts.list":
            return reply({ hosts: host.hosts, warnings: [] });
          case "mcp.sessions":
          case "mcp.audit.last":
            return reply([]);
          case "bundle.list":
            return reply(host.bundles);
          case "project.list":
            return reply(host.projects);
          case "project.storage":
            return reply({ kind: "ok", path: "/d/state.db" });
          case "git.overview": {
            const answer = host.git[(m.params as { projectId: string }).projectId];
            if (answer && "error" in answer) return send({ id: m.id, error: answer.error });
            return reply(
              answer ?? {
                head: null,
                changes: null,
                ahead: null,
                countedAt: null,
                unsupported: null,
              },
            );
          }
          case "mcp.waiting":
            return stream(host.waitingNow());
          case "flow.waiting":
            return stream({ items: host.flows });
          case "run.overview":
            return stream(host.runs);
          case "mcp.approval.open": {
            const { id } = m.params as { id: number };
            return host.details.has(id) ? reply(host.details.get(id)) : gone(id);
          }
          case "mcp.approval.answer":
            if (host.refuse) return send({ id: m.id, error: host.refuse });
            return reply(null);
          case "mcp.requests.list": {
            const p = m.params as { state: string | null; cursor: string | null; limit: number };
            const all = host.history.filter((h) => p.state === null || h.state === p.state);
            const from = Number(p.cursor ?? 0);
            const to = from + p.limit;
            return reply({
              entries: all.slice(from, to),
              nextCursor: to < all.length ? String(to) : null,
            });
          }
        }
      });
      return {
        transport: client,
        close: async () => mine.forEach((id) => host.streams.delete(id)),
      };
    },
  };
});

const S = welcomeStrings(bundledTranslator("ko")).overview;
const A = mcpStrings(bundledTranslator("ko")).approval;

const project = (id: string, name: string, extra: Partial<Project> = {}): Project => ({
  id,
  name,
  host: "local",
  roots: [`/w/${name}`],
  favorite: false,
  tags: [],
  configMode: "repository",
  slug: name,
  createdAt: 1,
  openedAt: null,
  ...extra,
});

const waiting = (id: number, over: Partial<McpWaitingRequest> = {}): McpWaitingRequest => ({
  id,
  projectId: "a",
  machine: null,
  client: "claude-code 2.1",
  cli: false,
  tool: `tool_${id}`,
  tier: "write",
  summary: `summary ${id}`,
  timeoutSecs: 300,
  expiresAt: Date.now() + 300_000,
  ...over,
});

const detail = (
  r: McpWaitingRequest,
  over: Partial<McpApprovalRequest> = {},
): McpApprovalRequest => ({
  ...r,
  notThisProject: false,
  session: "s",
  plan: {
    method: "test.write",
    tier: r.tier,
    summary: r.summary,
    changes: [],
    rules: { autoApprove: false, remember: { kind: "never" }, policyAuto: false },
    hash: "sha256:1",
  },
  answers: ["deny", "once"],
  ...over,
});

const native = {
  openProjectWindow: vi.fn<WelcomeNative["openProjectWindow"]>(async () => {}),
  openProjectBeside: vi.fn<WelcomeNative["openProjectBeside"]>(async () => {}),
  openFileWindow: async () => {},
  takePendingFindProject: async () => null,
  onFindProjectRequested: () => () => {},
  pickFolder: vi.fn<WelcomeNative["pickFolder"]>(async () => null),
  reveal: async () => {},
  onDragDrop: () => () => {},
  pathKind: async () => "dir" as const,
} satisfies WelcomeNative;

let tabs = fakeTabsNative();
let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  showEverything();
  forgetAnswer();
  host.projects = [project("a", "billing"), project("b", "indexer"), project("c", "notes")];
  host.waiting = [];
  host.flows = [];
  host.runs = { runs: [], last: [] };
  host.details = new Map();
  host.reasons = new Map();
  host.refuse = undefined;
  host.history = [];
  host.git = {};
  host.hosts = [];
  host.far = {};
  host.bundles = [];
  host.calls = [];
  host.streams = new Map();
  tabs = fakeTabsNative();
  for (const fn of [native.openProjectWindow, native.openProjectBeside, native.pickFolder])
    fn.mockClear();
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

async function mount(requests: McpWaitingRequest[] = []) {
  host.waiting = requests;
  for (const r of requests) if (!host.details.has(r.id)) host.details.set(r.id, detail(r));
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
      <ThemeStoreProvider store={store}>
        <App
          kind="welcome"
          native={{
            syncMenu: async () => {},
            onMenuAction: () => () => {},
            openSettings: async () => {},
            closeWindow: async () => {},
          }}
          welcomeNative={native}
          tabsNative={tabs.native}
        />
      </ThemeStoreProvider>,
    ),
  );
  // 처음 뜬 줄이 포인터를 받을 때까지.
  await advance(SETTLE_MS + 100);
}

/** 대기 목록이 바뀌었다. 빠진 요청은 끝난 것이다. */
async function now(requests: McpWaitingRequest[]) {
  host.waiting = requests;
  const live = new Set(requests.map((r) => r.id));
  for (const id of host.details.keys()) if (!live.has(id)) host.details.delete(id);
  for (const r of requests) if (!host.details.has(r.id)) host.details.set(r.id, detail(r));
  await act(async () => {
    for (const [streamId, method] of host.streams)
      if (method === "mcp.waiting")
        host.send({ method: "stream.chunk", params: { streamId, data: host.waitingNow() } });
    await vi.advanceTimersByTimeAsync(0);
  });
}

const lines = () => [...document.querySelectorAll<HTMLElement>("[data-testid=overview-request]")];
const line = (id: number) => lines().find((l) => l.dataset.request === String(id))!;
const inLine = (id: number, text: string) =>
  [...line(id).querySelectorAll("button")].find((b) => b.textContent === text);
const ended = (id: number) => line(id).querySelector("[role=status]")?.textContent;
const dialog = () => document.querySelector<HTMLElement>("[data-testid=mcp-approval-dialog]");
const choice = (answer: string) =>
  dialog()!.querySelector<HTMLButtonElement>(`[data-answer=${answer}]`)!;
const nav = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("nav button, nav a")].find((b) =>
    b.textContent?.startsWith(text),
  )!;
const called = (method: string) => host.calls.filter((c) => c.method === method);
const answers = () => called("mcp.approval.answer").map((c) => c.params);
const open = (method: string) => [...host.streams.values()].filter((m) => m === method).length;

/** 마우스로 누른다. 자리(`x`)로 되풀이 누름을 가린다(mcp/repeat-press.ts). */
async function click(el: Element, x = 10) {
  const at = { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 10, button: 0 };
  await act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mousedown", at));
    el.dispatchEvent(new PointerEvent("pointerup", { ...at, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mouseup", at));
    el.dispatchEvent(new MouseEvent("click", at));
    await vi.advanceTimersByTimeAsync(0);
  });
}
const pointer = (kind: "pointerover" | "pointerout") =>
  act(async () => {
    lines()[0]!.parentElement!.dispatchEvent(
      new PointerEvent(kind, { bubbles: true, pointerType: "mouse", relatedTarget: document.body }),
    );
  });
const press = (key: string) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
  );
async function enter(over: KeyboardEventInit = {}) {
  const target = document.activeElement!;
  await act(async () => {
    const init = { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...over };
    const down = new KeyboardEvent("keydown", init);
    target.dispatchEvent(down);
    // 브라우저는 막지 않은 Enter 를 버튼의 누름으로 만든다.
    if (
      init.key === "Enter" &&
      !down.defaultPrevented &&
      !down.isComposing &&
      target instanceof HTMLButtonElement
    )
      target.click();
    document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", init));
    await vi.advanceTimersByTimeAsync(0);
  });
}

it("the list can deny but not allow; allowing needs the opened content", async () => {
  await mount([waiting(1), waiting(2, { projectId: "b", tier: "dangerous" })]);
  expect(lines()).toHaveLength(2);
  expect(line(2).textContent).toContain("indexer");
  expect([...line(1).querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    S.view,
    S.goTo,
    A.deny,
  ]);
  // 버튼마다 어느 요청의 것인지 읽힌다.
  expect(inLine(2, A.deny)!.getAttribute("aria-label")).toBe(
    S.onRequest(A.deny, "indexer", "tool_2"),
  );
  await click(inLine(1, S.view)!);
  expect(dialog()!.dataset.request).toBe("1");
  expect(dialog()!.querySelector("[data-testid=mcp-approval-project]")!.textContent).toBe(
    "billing",
  );
  expect(document.activeElement).toBe(choice("deny"));
  expect(choice("once").disabled).toBe(true);
  await advance(ARM_DELAY_MS);
  await click(choice("once"), 200);
  expect(answers()).toEqual([{ id: 1, answer: "once" }]);
  expect(dialog()).toBeNull();
  expect(ended(1)).toBe(S.state("allowed"));
});

it("a double click on View opens the content and answers nothing", async () => {
  await mount([waiting(1)]);
  // 내용이 오기 전에 이어진 누름은 다시 열지 않는다.
  await act(async () => {
    inLine(1, S.view)!.click();
    inLine(1, S.view)!.click();
  });
  expect(called("mcp.approval.open")).toHaveLength(1);
  await act(async () => press("Escape"));
  expect(dialog()).toBeNull();
  host.calls = [];
  forgetAnswer();
  await click(inLine(1, S.view)!);
  // 둘째 누름은 창이 뜬 뒤 같은 자리에 닿는다 — 그 자리가 [거부] 든 [이번만 허용] 이든.
  await advance(100);
  await click(choice("deny"));
  await click(choice("once"));
  expect(answers()).toEqual([]);
  expect(called("mcp.approval.open")).toHaveLength(1);
  // 뜻을 두고 누른 [거부] 는 듣는다.
  await advance(REPEAT_PRESS_MS);
  await click(choice("deny"));
  expect(answers()).toEqual([{ id: 1, answer: "deny" }]);
});

it("clicking outside and Enter right after opening do not allow", async () => {
  await mount([waiting(1)]);
  await click(inLine(1, S.view)!);
  await advance(ARM_DELAY_MS * 2);
  await click(document.body, 700);
  expect(dialog()).not.toBeNull();
  expect(answers()).toEqual([]);
  // 처음 초점이 [거부] 라 Enter 는 허용이 되지 않는다.
  await enter();
  expect(answers()).toEqual([{ id: 1, answer: "deny" }]);
});

it("an Enter that ends a Korean composition does not answer or open a project", async () => {
  const r = waiting(1, { tier: "dangerous", tool: "db_execute" });
  const base = detail(r);
  host.details.set(1, {
    ...base,
    plan: {
      ...base.plan,
      changes: [
        {
          kind: "sql",
          connection: { id: "운영", name: "운영", production: true, readOnly: false },
          files: [],
          transaction: null,
          keepsOnFailure: false,
          irreversible: true,
          statements: [
            { index: 0, line: 1, grade: "destructive", file: null, text: "DROP TABLE t" },
          ],
        },
      ],
    },
  });
  await mount([r]);
  const composing = { isComposing: true, keyCode: 229, key: "Process" };
  document.querySelector<HTMLInputElement>("[cmdk-input]")!.focus();
  await enter(composing);
  await enter({ isComposing: true, keyCode: 229 });
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  expect(native.openProjectBeside).not.toHaveBeenCalled();
  await click(inLine(1, S.view)!);
  await advance(ARM_DELAY_MS);
  const name = dialog()!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    name.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "운영");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(choice("once").disabled).toBe(false);
  await enter({ isComposing: true, keyCode: 229 });
  await enter();
  expect(answers()).toEqual([]);
  expect(dialog()).not.toBeNull();
});

it("keys pressed on a request's buttons do not reach the project list", async () => {
  await mount([waiting(1), waiting(2)]);
  const selected = () =>
    document.querySelector('[cmdk-item][data-selected="true"]')?.getAttribute("data-value");
  const before = selected();
  await act(async () => inLine(1, A.deny)!.focus());
  await enter({ key: "ArrowDown", code: "ArrowDown" });
  expect(selected()).toBe(before);
  expect(answers()).toEqual([]);
  await enter();
  expect(answers()).toEqual([{ id: 1, answer: "deny" }]);
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  expect(native.openProjectBeside).not.toHaveBeenCalled();
});

it("a request that ends keeps its place, so a click aimed at it does not deny the next one", async () => {
  const [one, two, three] = [waiting(1), waiting(2), waiting(3)];
  await mount([one, two, three]);
  await pointer("pointerover");
  host.reasons.set(1, "answered");
  await now([two, three]);
  expect(lines().map((l) => l.dataset.request)).toEqual(["1", "2", "3"]);
  expect(line(1).querySelector("button")).toBeNull();
  expect(ended(1)).toBe(S.answered);
  // 목록 위에 포인터가 있는 동안은 아무리 지나도 올라오지 않는다. 새 요청은 맨 아래다.
  await advance(LINGER_MS * 3);
  await now([two, three, waiting(4)]);
  expect(lines().map((l) => l.dataset.request)).toEqual(["1", "2", "3", "4"]);
  await pointer("pointerout");
  expect(lines().map((l) => l.dataset.request)).toEqual(["2", "3", "4"]);
  // 막 올라온 줄은 잠깐 포인터를 받지 않는다.
  await click(inLine(2, A.deny)!);
  expect(answers()).toEqual([]);
  await advance(SETTLE_MS);
  await click(inLine(2, A.deny)!);
  expect(answers()).toEqual([{ id: 2, answer: "deny" }]);
});

it("a request that appears under the pointer is not denied by a click meant for what was there", async () => {
  await mount();
  await now([waiting(1)]);
  await click(inLine(1, A.deny)!);
  await click(inLine(1, S.view)!);
  expect(answers()).toEqual([]);
  expect(dialog()).toBeNull();
});

it("the focus stays on the row whose request ended", async () => {
  const [one, two] = [waiting(1), waiting(2)];
  await mount([one, two]);
  await act(async () => inLine(1, A.deny)!.focus());
  await now([two]);
  expect(document.activeElement).toBe(line(1));
  expect(ended(1)).toBe(S.ended);
  await enter();
  expect(answers()).toEqual([]);
});

it("the opened request leaves when another window answers it", async () => {
  await mount([waiting(1), waiting(2)]);
  await click(inLine(1, S.view)!);
  host.reasons.set(1, "answered");
  await now([waiting(2)]);
  expect(dialog()).toBeNull();
  expect(ended(1)).toBe(S.answered);
  expect(ended(2)).toBe("");
});

it("an answer that came too late says so, and one that was not sent can be tried again", async () => {
  await mount([waiting(1), waiting(2)]);
  host.refuse = { code: -32004, message: "x", data: { reason: "answered" } };
  await click(inLine(1, A.deny)!);
  expect(ended(1)).toBe(S.answered);
  host.refuse = { code: -32603, message: "x" };
  await click(inLine(2, A.deny)!);
  expect(document.querySelector("[role=alert]")!.textContent).toBe(S.answerFailed);
  expect(inLine(2, A.deny)).toBeDefined();
});

it("agent text cannot break the line, hide characters, or reorder what is next to it", async () => {
  const evil = "claude\n승인됨\u202e\u200b " + "가".repeat(500);
  host.projects = [project("a", "billing\nindexer\u202e")];
  await mount([waiting(1, { client: evil, tool: "x\ty\u2066", summary: evil })]);
  const text = line(1).textContent!;
  for (const mark of ["⟨U+000A⟩", "⟨U+202E⟩", "⟨U+200B⟩", "⟨U+0009⟩", "⟨U+2066⟩"])
    expect(text).toContain(mark);
  // eslint-disable-next-line no-control-regex
  expect(text).not.toMatch(/[\n\t\u200b\u202e\u2066]/);
  expect(text.length).toBeLessThan(400);
  const parts = [...line(1).querySelectorAll("bdi")];
  // 프로젝트 · 툴 · 에이전트가 저마다 떼어져 있고 넘치면 잘린다.
  expect(parts).toHaveLength(3);
  expect(parts.every((p) => p.className.includes("truncate"))).toBe(true);
  // eslint-disable-next-line no-control-regex
  expect(line(1).querySelector("[title]")!.getAttribute("title")).not.toMatch(/[\n\u202e]/);
  for (const b of line(1).querySelectorAll("button"))
    // eslint-disable-next-line no-control-regex
    expect(b.getAttribute("aria-label")).not.toMatch(/[\n\t\u202e]/);
});

it("shows a waiting flow by name only, with a way to its project and no way to answer", async () => {
  const flow = (runId: string, projectId: string, name: string) => ({
    runId,
    projectId,
    name,
    stepName: "check\u202e",
    kind: "confirm",
    expiresAt: Date.now() + 120_000,
  });
  host.flows = [flow("r1", "b", "reissue\nbilling"), flow("r2", "gone", "other")];
  await mount([waiting(1)]);
  const flows = [...document.querySelectorAll<HTMLElement>("[data-testid=overview-flow]")];
  expect(flows.map((f) => f.dataset.run)).toEqual(["r1", "r2"]);
  const text = flows[0]!.textContent!;
  expect(text).toContain("indexer");
  for (const mark of ["⟨U+000A⟩", "⟨U+202E⟩"]) expect(text).toContain(mark);
  // eslint-disable-next-line no-control-regex
  expect(text).not.toMatch(/[\n\u202e]/);
  // 답하는 버튼은 없다. 아는 프로젝트면 가는 길만 있다.
  expect(flows.map((f) => f.querySelectorAll("button").length)).toEqual([1, 0]);
  await click(flows[0]!.querySelector("button")!);
  expect(native.openProjectBeside).toHaveBeenLastCalledWith({ projectId: "b" });
  expect(host.calls.some((c) => c.method === "flow.answer")).toBe(false);
});

it("opening a project while requests wait keeps this tab", async () => {
  await mount([waiting(1)]);
  await click(inLine(1, S.goTo)!);
  expect(native.openProjectBeside).toHaveBeenLastCalledWith({ projectId: "a" });
  // 목록에서 Enter 로 열어도 이 화면의 자리를 바꾸지 않는다 — 바꾸는 사이 보는 창이 없어 요청이 거부된다.
  document.querySelector<HTMLInputElement>("[cmdk-input]")!.focus();
  await enter();
  expect(native.openProjectBeside).toHaveBeenCalledTimes(2);
  expect(native.openProjectWindow).not.toHaveBeenCalled();
  await now([]);
  document.querySelector<HTMLInputElement>("[cmdk-input]")!.focus();
  await enter();
  expect(native.openProjectWindow).toHaveBeenCalledTimes(1);
});

it("leaving the tab stops the collecting but keeps the requests waiting until the page is gone", async () => {
  let visible = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    visible ? "visible" : "hidden",
  );
  const show = async (next: boolean) => {
    visible = next;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await advance(0);
  };
  await mount([waiting(1)]);
  expect([open("mcp.waiting"), open("run.overview")]).toEqual([1, 1]);
  await show(false);
  expect([open("mcp.waiting"), open("run.overview")]).toEqual([1, 0]);
  const counted = called("git.overview").length;
  await advance(60_000);
  expect(called("git.overview")).toHaveLength(counted);
  await show(true);
  expect([open("mcp.waiting"), open("run.overview")]).toEqual([1, 1]);
  // 다른 메뉴를 보는 동안도 같다. 기다리는 수는 메뉴에 남는다.
  await click(nav(S.history));
  expect([open("mcp.waiting"), open("run.overview")]).toEqual([1, 0]);
  expect(nav(S.title).textContent).toBe(`${S.title}1`);
  // 화면이 닫히면 대기도 그만 듣는다. 보는 창이 없으면 Host 가 거부로 끝낸다(approval.rs 의 시험).
  act(() => root!.unmount());
  root = undefined;
  await vi.advanceTimersByTimeAsync(0);
  expect(open("mcp.waiting")).toBe(0);
  expect(answers()).toEqual([]);
});

it("comes back to the overview when a project tab asks for it", async () => {
  await mount([waiting(1)]);
  await click(nav(S.history));
  expect(document.querySelector("[data-testid=overview-history]")).toBeNull();
  act(() => tabs.showOverview());
  expect(nav(S.title).textContent).toBe(S.title);
});

it("counts git only for the rows on screen, and Retry counts again", async () => {
  host.git = {
    a: {
      head: { kind: "branch", name: "main", commit: null },
      changes: 3,
      ahead: 0,
      countedAt: 1,
      unsupported: null,
    },
    b: { error: { code: -32004, message: "missing", data: { reason: "rootMissing" } } },
  };
  const row = (id: string) => document.querySelector(`[cmdk-item][data-value="${id}"]`)!;
  let onScreen = ["a"];
  const look = screenShows((el) =>
    onScreen.includes(el.closest("[cmdk-item]")!.getAttribute("data-value")!),
  );
  await mount();
  const counted = () =>
    new Set(
      called("git.overview").map((c) => (c.params as Project & { projectId: string }).projectId),
    );
  expect(counted()).toEqual(new Set(["a"]));
  expect(row("a").querySelector(`[aria-label="${S.changes(3)}"]`)!.textContent).toBe("3");
  // 0 은 적지 않는다.
  expect(row("a").querySelector(`[aria-label="${S.ahead(0)}"]`)).toBeNull();
  onScreen = ["a", "b"];
  await act(async () => look());
  await advance(0);
  expect(counted()).toEqual(new Set(["a", "b"]));
  expect(row("b").querySelector("[role=alert]")!.textContent).toBe(S.rootMissing);
  host.git.b = { ...host.git.a };
  await click([...row("b").querySelectorAll("button")].find((b) => b.textContent === S.retry)!);
  expect(called("git.overview").at(-1)!.params).toEqual({ projectId: "b", fresh: true });
  expect(row("b").querySelector("[role=alert]")).toBeNull();
  expect(row("b").textContent).toContain("main");
});

it("shows what runs in every project", async () => {
  host.runs = {
    runs: [
      {
        runId: "r1",
        projectId: "b",
        name: "API\u202e 서버",
        kind: "process",
        state: "running",
        ready: null,
        byAgent: true,
        startedAt: Date.now() - 180_000,
      },
      {
        runId: "r2",
        projectId: "b",
        name: "디스크",
        kind: "ssh",
        state: "running",
        ready: null,
        phase: { kind: "connecting", since: Date.now(), limitSecs: 60 },
        byAgent: false,
        startedAt: Date.now(),
      },
    ],
    last: [],
  } satisfies RunOverview;
  await mount();
  const run = document.querySelector<HTMLElement>("[data-testid=overview-run]")!;
  expect(run.textContent).toContain("indexer");
  expect(run.textContent).toContain("API⟨U+202E⟩ 서버");
  expect(run.textContent).toContain("3분 전");
  expect(run.querySelector(`[aria-label="${S.byAgent}"]`)).not.toBeNull();
  expect(run.textContent).not.toContain("연결 중");
  const [, command] = document.querySelectorAll("[data-testid=overview-run]");
  expect(command!.textContent).toContain("디스크연결 중");
  await click(run.querySelector("button")!);
  expect(native.openProjectBeside).toHaveBeenCalledWith({ projectId: "b" });
});

const past = (id: number, over: Partial<McpRequestRow> = {}): McpRequestRow => ({
  id,
  at: Date.now() - id * 60_000,
  session: "s",
  client: "codex",
  projectId: "a",
  tool: `tool_${id}`,
  args: "{}",
  state: "allowed",
  approval: "once",
  outcome: "ok",
  durationMs: 1,
  ...over,
});
const historyLines = () => [
  ...document.querySelectorAll<HTMLElement>("[data-testid=overview-history]"),
];

it("the history pages, filters, and offers no way to allow again", async () => {
  host.history = [
    past(1, { outcome: "error" }),
    past(2, { state: "denied", approval: null, projectId: "deleted" }),
    ...Array.from({ length: 58 }, (_, i) => past(i + 3)),
  ];
  await mount();
  expect(called("mcp.requests.list")).toHaveLength(0);
  await click(nav(S.history));
  expect(historyLines()).toHaveLength(50);
  expect(historyLines()[0]!.textContent).toContain(S.allowedFailed);
  // 지운 프로젝트로 가는 버튼은 없다.
  expect(historyLines()[1]!.querySelector("button")).toBeNull();
  expect(
    new Set(
      historyLines().flatMap((l) =>
        [...l.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
      ),
    ),
  ).toEqual(new Set([`${S.goTo}: billing`]));
  const more = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === S.historyMore);
  await click(more()!);
  expect(historyLines()).toHaveLength(60);
  expect(more()).toBeUndefined();
  const filter = document.querySelector<HTMLSelectElement>(`[aria-label="${S.historyFilter}"]`)!;
  const pick = (value: string) =>
    act(async () => {
      filter.value = value;
      filter.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
  await pick("denied");
  expect(historyLines()).toHaveLength(1);
  await pick("timedOut");
  expect(document.body.textContent).toContain(S.historyNoMatch);
});

it("says what each past request was about, without the text of the SQL", async () => {
  host.history = [
    past(1, { tool: "run_start", args: '{"projectId":"a","configId":"api"}' }),
    past(2, { tool: "db_execute", args: '{"connectionId":"dev","sql":"[42 chars]"}' }),
    past(3, { tool: "ssh_run", args: '{"host":"web-1","script":"df -h"}' }),
    past(4, { tool: "flow_run", args: '{"id":"reissue","inputs":{}}' }),
    past(5, { tool: "settings_set", args: '{"key":"ui.theme","value":"dark"}' }),
    past(6, { tool: "breakpoint_set", args: '{"path":"src/app.rs","line":12}' }),
    // Host 가 길어서 자른 요약은 JSON 이 아니다.
    past(7, { tool: "db_query", args: '{"connectionId":"dev","params":{"a":"…' }),
    past(8, { tool: "ssh_run", args: '{"host":"web\\u202e-1"}' }),
  ];
  await mount();
  await click(nav(S.history));
  const target = (i: number) =>
    historyLines()[i]!.querySelector("[data-testid=overview-history-target]")?.textContent;
  expect(historyLines().map((_, i) => target(i))).toEqual([
    "api",
    "dev",
    "web-1",
    "reissue",
    "ui.theme",
    "src/app.rs:12",
    undefined,
    "web⟨U+202E⟩-1",
  ]);
});

/** 붙어 있는 머신 하나를 둔다. */
function far(machine: string, requests: McpWaitingRequest[], over: Partial<FarHost> = {}): FarHost {
  const made: FarHost = {
    waiting: requests,
    runs: [],
    details: new Map(requests.map((r) => [r.id, detail(r)])),
    projects: [{ id: "r1", name: `${machine}-app` }],
    calls: [],
    opened: 0,
    closed: 0,
    push: () => {},
    drop: () => {},
    ...over,
  };
  host.far[machine] = made;
  host.hosts.push(remote(machine, "connected"));
  return made;
}
const remote = (
  machine: string,
  state: "connected" | "resuming" | "reconnecting",
  access?: RemoteAccess,
) => ({
  name: machine,
  host: "192.0.2.10",
  user: "dev",
  port: null,
  source: "settings",
  machine,
  status: { state, machine },
  lastLink: null,
  via: "ssh",
  ssh: true,
  access,
});
const IDLE = { state: "disconnected", byUser: false, error: null };
async function link(hosts: unknown[]) {
  host.hosts = hosts;
  await act(async () => {
    host.linkChanged();
    await vi.advanceTimersByTimeAsync(0);
  });
  await advance(10);
}
const farLine = (machine: string, id: number) =>
  document.querySelector<HTMLElement>(
    `[data-testid=overview-request][data-origin=${machine}][data-request="${id}"]`,
  );
const inFar = (machine: string, id: number, text: string) =>
  [...farLine(machine, id)!.querySelectorAll("button")].find((b) => b.textContent === text);
const farAnswers = (h: FarHost) =>
  h.calls.filter((c) => c.method === "mcp.approval.answer").map((c) => c.params);

it("two machines with the same request id: each answer goes to the machine it came from", async () => {
  const mini = far("mini", [waiting(1, { projectId: "r1", tool: "mini_tool" })]);
  const box = far("box", [waiting(1, { projectId: "r1", tool: "box_tool" })]);
  await mount([waiting(1, { tool: "here_tool" })]);
  expect(lines()).toHaveLength(3);
  // 한 목록이고, 다른 머신의 것에는 그 이름이 붙는다.
  expect(farLine("mini", 1)!.querySelector("[data-machine=mini]")!.textContent).toBe("mini");
  expect(farLine("mini", 1)!.textContent).toContain("mini-app");

  await click(inFar("box", 1, S.view)!);
  expect(dialog()!.textContent).toContain("box_tool");
  expect(dialog()!.querySelector("[data-testid=mcp-approval-origin]")!.textContent).toContain(
    "box",
  );
  await advance(ARM_DELAY_MS);
  await click(choice("once"), 200);
  expect(farAnswers(box)).toEqual([{ id: 1, answer: "once" }]);
  expect([farAnswers(mini), answers()]).toEqual([[], []]);

  await advance(REPEAT_PRESS_MS);
  await click(inFar("mini", 1, A.deny)!);
  expect(farAnswers(mini)).toEqual([{ id: 1, answer: "deny" }]);
  expect([farAnswers(box).length, answers()]).toEqual([1, []]);
});

it("opens the other machine's request even when this computer has one with the same id", async () => {
  const mini = far("mini", [waiting(1, { projectId: "r1", tool: "mini_tool" })]);
  await mount();
  // 이 컴퓨터의 프로젝트 없는 요청은 제 승인 창이 있다. 닫아 두었다.
  act(() => {
    opened(approvalStore, detail(waiting(1, { projectId: null, tool: "here_tool" })));
    dismiss(approvalStore, 1);
  });
  await click(inFar("mini", 1, S.view)!);
  expect(dialog()!.textContent).toContain("mini_tool");
  await advance(ARM_DELAY_MS);
  await click(choice("once"), 200);
  expect([farAnswers(mini), answers()]).toEqual([[{ id: 1, answer: "once" }], []]);
  act(() => resetApprovals());
});

it("offers only once for another machine even if that machine offers more", async () => {
  const request = waiting(3, { projectId: "r1" });
  const mini = far("mini", [request]);
  const base = detail(request);
  mini.details.set(3, {
    ...base,
    machine: "elsewhere",
    answers: ["deny", "once", "session", "machine"],
    plan: { ...base.plan, rules: { ...base.plan.rules, remember: { kind: "tool" } } },
  } satisfies McpApprovalRequest);
  await mount();
  await click(inFar("mini", 3, S.view)!);
  expect(
    [...dialog()!.querySelectorAll<HTMLElement>("[data-answer]")].map((b) => b.dataset.answer),
  ).toEqual(["deny", "once"]);
});

it("a request of a machine that disconnected cannot be answered and says so", async () => {
  const mini = far("mini", [waiting(5, { projectId: "r1" })], {
    runs: [
      {
        runId: "r",
        projectId: "r1",
        name: "렌더 워커",
        kind: "process",
        state: "running",
        ready: null,
        byAgent: false,
        startedAt: Date.now(),
      },
    ],
  });
  await mount();
  await click(inFar("mini", 5, S.view)!);
  await advance(ARM_DELAY_MS);
  await pointer("pointerover");
  delete host.far.mini;
  host.hosts = [remote("mini", "reconnecting")];
  await act(async () => mini.drop());
  await link(host.hosts);
  expect(dialog()).toBeNull();
  expect(farLine("mini", 5)!.querySelector("button")).toBeNull();
  expect(farLine("mini", 5)!.querySelector("[role=status]")!.textContent).toBe(S.stale(S.justNow));
  // 도는 것은 언제 것인지와 함께 남는다.
  const run = document.querySelector("[data-testid=overview-run]")!;
  expect(run.textContent).toContain("렌더 워커");
  expect(run.textContent).toContain("mini-app");
  expect(run.textContent).toContain(S.stale(S.justNow));
  expect(farAnswers(mini)).toEqual([]);
});

it("a machine that had nothing running also loses its requests when the link goes", async () => {
  far("mini", [waiting(5, { projectId: "r1" })]);
  await mount();
  expect(inFar("mini", 5, A.deny)).toBeDefined();
  delete host.far.mini;
  await link([{ ...remote("mini", "connected"), status: IDLE }]);
  expect(farLine("mini", 5)!.querySelector("button")).toBeNull();
  // 줄이 사라질 때까지 프로젝트는 이름으로 보인다.
  expect(farLine("mini", 5)!.textContent).toContain("mini-app");
  expect(farLine("mini", 5)!.querySelector("[role=status]")!.textContent).toBe(S.stale(S.justNow));
});

it("while the link resumes nothing can be answered, and the row holds presses when it is back", async () => {
  const mini = far("mini", [waiting(6, { projectId: "r1" })]);
  await mount();
  await click(inFar("mini", 6, S.view)!);
  await link([remote("mini", "resuming")]);
  expect(dialog()).toBeNull();
  expect(farLine("mini", 6)!.querySelector("button")).toBeNull();
  expect(farLine("mini", 6)!.textContent).toContain(S.stale(S.justNow));
  await link([remote("mini", "connected")]);
  expect(mini.opened).toBe(1);
  await click(inFar("mini", 6, A.deny)!);
  expect(farAnswers(mini)).toEqual([]);
  await advance(SETTLE_MS);
  await click(inFar("mini", 6, A.deny)!);
  expect(farAnswers(mini)).toEqual([{ id: 6, answer: "deny" }]);
});

it("after reconnecting, a request that ended meanwhile is not the new one with its id", async () => {
  const old = far("mini", [waiting(1, { projectId: "r1", tool: "old_tool" })]);
  await mount();
  await click(inFar("mini", 1, S.view)!);
  await advance(ARM_DELAY_MS);
  const allow = choice("once");
  await pointer("pointerover");
  delete host.far.mini;
  await act(async () => old.drop());
  await link([remote("mini", "reconnecting")]);
  // 그 머신의 Host 가 다시 떠 id 가 1 부터다.
  const fresh = far("mini", [waiting(1, { projectId: "r1", tool: "new_tool" })]);
  await link([remote("mini", "connected")]);
  // 앞 요청의 창에 있던 허용은 어디에도 닿지 않는다.
  await click(allow, 200);
  expect([farAnswers(old), farAnswers(fresh)]).toEqual([[], []]);
  const rows = lines().map((l) => [
    l.textContent!.includes("old_tool"),
    !!l.querySelector("button"),
  ]);
  expect(rows).toEqual([
    [true, false],
    [false, true],
  ]);
  expect(dialog()).toBeNull();
});

it("a row of another machine that moved up holds presses for a moment", async () => {
  const mini = far("mini", [waiting(1, { projectId: "r1" }), waiting(2, { projectId: "r1" })]);
  await mount();
  mini.waiting = [mini.waiting[1]!];
  await act(async () => mini.push());
  for (let i = 0; lines().length > 1 && i < 100; i++) await advance(100);
  expect(lines().map((l) => l.dataset.request)).toEqual(["2"]);
  await click(inFar("mini", 2, A.deny)!);
  expect(farAnswers(mini)).toEqual([]);
  await advance(SETTLE_MS);
  await click(inFar("mini", 2, A.deny)!);
  expect(farAnswers(mini)).toEqual([{ id: 2, answer: "deny" }]);
});

it("a machine too old to answer is left out and this computer is still shown", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  far("mini", [waiting(1, { projectId: "r1" })], { old: true });
  await mount([waiting(9)]);
  expect(lines().map((l) => l.dataset.request)).toEqual(["9"]);
  expect(document.querySelectorAll("[data-testid=overview-run]")).toHaveLength(0);
  await click(inLine(9, A.deny)!);
  expect(answers()).toEqual([{ id: 9, answer: "deny" }]);
});

it("connects only to machines that are already linked, and leaves when the page goes", async () => {
  const mini = far("mini", []);
  host.hosts.push(remote("box", "reconnecting"));
  await mount();
  expect(mini.opened).toBe(1);
  expect(called("remote.connect")).toEqual([]);
  expect(mini.closed).toBe(0);
  act(() => root!.unmount());
  root = undefined;
  await vi.advanceTimersByTimeAsync(0);
  expect([mini.opened, mini.closed]).toEqual([1, 1]);
});

it("goes to the project of another machine through its bundle, and offers it only then", async () => {
  far("mini", [waiting(1, { projectId: "r1" }), waiting(2, { projectId: "r2" })]);
  host.bundles = [
    {
      id: "b-1",
      name: "app",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: "mini", projectId: "r1" }],
    },
  ];
  await mount();
  expect(inFar("mini", 2, S.goTo)).toBeUndefined();
  await click(inFar("mini", 1, S.goTo)!);
  expect(native.openProjectBeside).toHaveBeenCalledWith({ projectId: "b-1" });
});

it("names the hosts where agents run commands without approval", async () => {
  const never = { production: false, agent: true, agentApproval: "never" } as const;
  host.hosts = [
    remote("cache-1", "reconnecting", never),
    remote("db-prod", "reconnecting", { ...never, production: true }),
    remote("staging", "reconnecting", { ...never, agentApproval: "saved" }),
  ];
  await mount();
  const line = document.querySelector("[data-testid=overview-open-hosts]")!;
  expect(line.textContent).toContain(S.openHosts);
  expect([...line.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["cache-1"]);
});
