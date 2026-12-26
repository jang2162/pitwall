// @vitest-environment happy-dom
// 현황(docs/design/23-overview-plan.md 「화면」)을 앱 그대로(App kind="welcome")에 가짜 Host 를 붙여 본다. 승인 규칙은 Host 가 지키고
// (crates/pw-mcp/src/approval.rs 의 시험), 여기서는 화면이 그 규칙을 손쉽게 어기게 하지 않는지를 본다: 목록에 허용이 없음, 두 번 누르기,
// 한글 조합 중의 Enter, 줄이 바뀌는 사이의 누름, 에이전트가 꾸민 글.

import type {
  McpApprovalRequest,
  McpRequestRow,
  McpWaitingRequest,
  Project,
  RunOverview,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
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

const host = vi.hoisted(() => ({
  projects: [] as unknown[],
  waiting: [] as unknown[],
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
    connectHost: async () => {
      const [client, server] = pair();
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
          case "events.subscribe":
            return reply({ subscriptionId: host.next++ });
          case "mcp.sessions":
          case "mcp.audit.last":
          case "bundle.list":
            return reply([]);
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
  host.runs = { runs: [], last: [] };
  host.details = new Map();
  host.reasons = new Map();
  host.refuse = undefined;
  host.history = [];
  host.git = {};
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
    ],
    last: [],
  } satisfies RunOverview;
  await mount();
  const run = document.querySelector<HTMLElement>("[data-testid=overview-run]")!;
  expect(run.textContent).toContain("indexer");
  expect(run.textContent).toContain("API⟨U+202E⟩ 서버");
  expect(run.textContent).toContain("3분 전");
  expect(run.querySelector(`[aria-label="${S.byAgent}"]`)).not.toBeNull();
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
