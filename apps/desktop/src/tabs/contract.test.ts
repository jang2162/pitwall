// Rust 와 함께 읽는 예(contract.fixture.json)가 여기 타입 · 이벤트 이름과 맞는가. 같은 파일을 src-tauri/src/tabs/contract.rs 의 시험이 자기
// 타입으로 만들어 견준다.

import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  calls: [] as { command: string; args: unknown }[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  list: undefined as unknown,
  /** `tabs_ack_close` 의 답 — 요청이 아직 살아 있는가. */
  alive: true,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: unknown) => {
    tauri.calls.push({ command, args });
    if (command === "tabs_ack_close") return tauri.alive;
    return command === "tabs_list" ? tauri.list : undefined;
  },
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "project-ab12",
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
      tauri.listeners.set(event, handler);
      return () => void tauri.listeners.delete(event);
    },
  }),
}));

import fixture from "./contract.fixture.json";
import {
  TAB_CLOSE_REQUESTED_EVENT,
  type TabCloseReason,
  type TabCloseRequested,
  type TabKind,
  type TabList,
  type TabMoveTarget,
  TABS_CHANGED_EVENT,
  WINDOW_THEME_CHANGED_EVENT,
} from "./contract";
import { bringForward } from "../lsp/window-focus";
import { tauriWindowTheme } from "../theme/adapters";

const list = fixture.list as TabList;

beforeEach(() => {
  tauri.calls = [];
  tauri.listeners.clear();
  tauri.list = list;
  tauri.alive = true;
});

describe("the contract with src-tauri/src/tabs", () => {
  it("uses the same event names", () => {
    expect(fixture.events).toEqual({
      changed: TABS_CHANGED_EVENT,
      closeRequested: TAB_CLOSE_REQUESTED_EVENT,
      themeChanged: WINDOW_THEME_CHANGED_EVENT,
    });
  });

  it("has exactly the fields and names the webview types declare", () => {
    // `satisfies` 가 빠진 칸 · 남는 칸을 타입 검사로 잡고, 견주기가 값을 잡는다.
    const kinds = ["project", "newTab"] satisfies TabKind[];
    const reasons = ["tab", "window", "quit"] satisfies TabCloseReason[];
    expect(fixture.list).toEqual({
      revision: 7,
      window: "main-1",
      active: "project-ab12",
      front: true,
      tabs: [
        {
          id: "project-ab12",
          kind: kinds[0]!,
          title: "billing-api",
          root: "/Users/me/work/billing-api",
          loaded: true,
          dead: false,
          marks: { unsaved: true, approvals: 2, machine: "mini" },
        },
        {
          id: "welcome-1",
          kind: kinds[1]!,
          title: null,
          root: null,
          loaded: true,
          dead: false,
          marks: { unsaved: false, approvals: 0, machine: null },
        },
      ],
    } satisfies TabList);
    expect(fixture.closeRequested).toEqual(
      reasons.map((reason) => ({ request: 3, reason }) satisfies TabCloseRequested),
    );
    expect(fixture.moveTargets).toEqual([
      { window: "main-2", title: "web", tail: "work" },
      { window: "main-3", title: null, tail: null },
    ] satisfies TabMoveTarget[]);
  });
});

/** 닫기 듣기는 모듈이 사는 동안 한 번만 켠다 — 시험마다 새 모듈로 시작한다. */
async function freshNative() {
  vi.resetModules();
  return (await import("./native")).tauriTabsNative;
}

/** 닫기 요청이 온다. */
const ask = (request: number, reason: TabCloseReason = "tab") =>
  tauri.listeners.get(TAB_CLOSE_REQUESTED_EVENT)!({ payload: { request, reason } });

const answered = () =>
  tauri.calls.filter((c) => c.command === "tabs_answer_close").map((c) => c.args);

describe("tauriTabsNative", () => {
  it("calls the commands Rust declares, with the arguments Rust declares", async () => {
    const native = await freshNative();
    native.watch(() => {});
    await vi.waitFor(() => expect(tauri.calls.map((c) => c.command)).toEqual(["tabs_list"]));
    native.guardClose(async () => true);
    await vi.waitFor(() => expect(tauri.listeners.has(TAB_CLOSE_REQUESTED_EVENT)).toBe(true));
    ask(1);
    await vi.waitFor(() => expect(answered()).toHaveLength(1));
    await native.show("t");
    await native.close(["t"]);
    await native.reorder("t", 1);
    await native.newTab();
    await native.newWindow();
    await native.openHere({ projectId: "p", worktree: "/w", file: "/f", line: 1, col: 1 });
    await native.move("t", null);
    await native.moveTargets();
    await native.setTitle("t");
    await native.setMarks({ unsaved: false, approvals: 0, machine: null });
    await native.reload();
    vi.stubGlobal("document", { hasFocus: () => false });
    await bringForward();
    vi.unstubAllGlobals();
    await tauriWindowTheme()!.set(null);
    const called = Object.fromEntries(
      tauri.calls.map((c) => [c.command, Object.keys(c.args ?? {}).sort()]),
    );
    expect(called).toEqual(fixture.commands);
  });

  it("tells Rust it heard before asking, and does not ask about a withdrawn request", async () => {
    const check = vi.fn(async () => true);
    (await freshNative()).guardClose(check);
    await vi.waitFor(() => expect(tauri.calls).toHaveLength(1));
    tauri.calls = [];
    ask(1);
    expect(check).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(answered()).toHaveLength(1));
    expect(tauri.calls[0]).toEqual({ command: "tabs_ack_close", args: { request: 1 } });
    tauri.alive = false;
    ask(2);
    await vi.waitFor(() => expect(tauri.calls).toHaveLength(3));
    expect(check).toHaveBeenCalledTimes(1);
    expect(answered()).toHaveLength(1);
  });

  it("hears a repeated close only while its question is up, and answers the latest request", async () => {
    let decide: (close: boolean) => void = () => {};
    const check = vi.fn(() => new Promise<boolean>((resolve) => (decide = resolve)));
    (await freshNative()).guardClose(check);
    await vi.waitFor(() => expect(tauri.calls).toHaveLength(1));
    const acked = () =>
      tauri.calls
        .filter((c) => c.command === "tabs_ack_close")
        .map((c) => (c.args as { request: number }).request);
    let dialog: object | null = null;
    vi.stubGlobal("document", { querySelector: () => dialog });
    ask(1);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    expect(acked()).toEqual([1]);
    // 확인이 Host 의 답을 기다리며 멈췄다 — 받았다고 하지 않아야 Rust 가 대신 묻는다.
    ask(1);
    await Promise.resolve();
    expect(acked()).toEqual([1]);
    // 질문이 떠 있다 — 사람의 차례다.
    dialog = {};
    ask(1);
    expect(acked()).toEqual([1, 1]);
    // 「기다리기」 로 거둔 뒤 새로 닫는다. 같은 확인이 그 요청에 답한다.
    ask(2);
    expect(acked()).toEqual([1, 1, 2]);
    decide(true);
    await vi.waitFor(() => expect(answered()).toEqual([{ request: 2, close: true }]));
    expect(check).toHaveBeenCalledTimes(1);
    // 끝난 뒤의 요청은 처음부터 묻는다.
    ask(3);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    vi.unstubAllGlobals();
  });

  it("reads the list once it listens and drops lists older than the last one", async () => {
    const tauriTabsNative = await freshNative();
    const seen: number[] = [];
    const stop = tauriTabsNative.watch(({ revision }) => seen.push(revision));
    await vi.waitFor(() => expect(seen).toEqual([7]));
    const changed = tauri.listeners.get(TABS_CHANGED_EVENT)!;
    changed({ payload: { ...list, revision: 6 } });
    changed({ payload: { ...list, revision: 9 } });
    expect(seen).toEqual([7, 9]);
    stop();
    expect(tauri.listeners.size).toBe(0);
  });

  it("answers a close request with what the tab decided, and keeps the tab when the check fails", async () => {
    const tauriTabsNative = await freshNative();
    const answers = [
      async () => true,
      async () => false,
      async () => Promise.reject(new Error("x")),
    ];
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stop = tauriTabsNative.guardClose(() => answers.shift()!());
    await vi.waitFor(() =>
      expect(tauri.calls).toEqual([{ command: "tabs_guard_close", args: undefined }]),
    );
    for (const request of [1, 2, 3]) {
      ask(request);
      await vi.waitFor(() => expect(answered()).toHaveLength(request));
    }
    expect(answered()).toEqual(
      expect.arrayContaining([
        { request: 1, close: true },
        { request: 2, close: false },
        { request: 3, close: false },
      ]),
    );
    warned.mockRestore();

    // effect 가 다시 돌면(풀고 바로 건다) 듣기는 그대로이고 새 확인이 답한다. 확인이 없으면 닫아도 된다고 답한다.
    stop();
    const stopNext = tauriTabsNative.guardClose(async () => false);
    ask(4, "window");
    await vi.waitFor(() => expect(tauri.calls.at(-1)!.args).toEqual({ request: 4, close: false }));
    stopNext();
    ask(5, "window");
    await vi.waitFor(() => expect(tauri.calls.at(-1)!.args).toEqual({ request: 5, close: true }));
    expect(tauri.calls.filter((c) => c.command === "tabs_guard_close")).toHaveLength(1);
  });
});
