// Rust 와 함께 읽는 예(contract.fixture.json)가 여기 타입 · 이벤트 이름과 맞는가. 같은 파일을 src-tauri/src/tabs/contract.rs 의 시험이 자기
// 타입으로 만들어 견준다.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  calls: [] as { command: string; args: unknown }[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  list: undefined as unknown,
  /** `tabs_ack_close` 의 답 — 요청이 아직 살아 있는가. */
  alive: true,
  /** 있으면 그 명령의 답을 이것이 풀릴 때까지 붙든다. */
  hold: undefined as { command: string; until: Promise<void> } | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: unknown) => {
    tauri.calls.push({ command, args });
    const { alive } = tauri;
    if (tauri.hold?.command === command) await tauri.hold.until;
    if (command === "tabs_ack_close") return alive;
    return command === "tabs_list" ? tauri.list : undefined;
  },
}));
// 이 시험에는 화면이 없다. 창의 문서를 그때그때 바꿔 끼운다.
vi.mock("../window/app-windows", async (original) => ({
  ...(await original<object>()),
  allWindows: () => [{ document: globalThis.document }],
  get pageDocument() {
    return globalThis.document;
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
  TAB_DRAG_OVER_EVENT,
  type TabCloseReason,
  type TabCloseRequested,
  type TabDragOver,
  type TabKind,
  type TabList,
  type TabMoveTarget,
  type TabCommandFailed,
  TABS_CHANGED_EVENT,
  TABS_FAILED_EVENT,
  TABS_OVERVIEW_EVENT,
  TAB_WINDOW_CLOSING_EVENT,
  WINDOW_FULL_SCREEN_CHANGED_EVENT,
  WINDOW_THEME_CHANGED_EVENT,
} from "./contract";
import { followFullScreen } from "../full-screen/full-screen";
import { bringForward } from "../lsp/window-focus";
import { tauriWindowTheme } from "../theme/adapters";

const list = fixture.list as TabList;

beforeEach(() => {
  tauri.calls = [];
  tauri.listeners.clear();
  tauri.list = list;
  tauri.alive = true;
  tauri.hold = undefined;
});

describe("the contract with src-tauri/src/tabs", () => {
  it("uses the same event names", () => {
    expect(fixture.events).toEqual({
      changed: TABS_CHANGED_EVENT,
      closeRequested: TAB_CLOSE_REQUESTED_EVENT,
      dragOver: TAB_DRAG_OVER_EVENT,
      failed: TABS_FAILED_EVENT,
      fullScreenChanged: WINDOW_FULL_SCREEN_CHANGED_EVENT,
      windowClosing: TAB_WINDOW_CLOSING_EVENT,
      overview: TABS_OVERVIEW_EVENT,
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
    expect(fixture.failed).toEqual({
      command: "move",
      error: "the tab is closed",
    } satisfies TabCommandFailed);
    expect(fixture.dragOver).toEqual([{ index: null }, { index: 1 }] satisfies TabDragOver[]);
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
    await native.overview();
    await native.openHere({ projectId: "p", worktree: "/w", file: "/f", line: 1, col: 1 });
    await native.move("t", null);
    await native.moveTargets();
    const at = { x: 1, y: 2, grabX: 3, grabY: 4, near: false };
    void native.dragMove("t", "name", at);
    await vi.waitFor(() => expect(tauri.calls.at(-1)!.command).toBe("tabs_drag_move"));
    native.dragEnd();
    await native.drop("t", at);
    await native.dragSlots([1]);
    await native.setTitle("t");
    await native.setMarks({ unsaved: false, approvals: 0, machine: null });
    await native.rendered();
    await native.setVisible(true);
    await native.reload();
    vi.stubGlobal("document", { hasFocus: () => false });
    await bringForward();
    vi.unstubAllGlobals();
    await tauriWindowTheme()!.set(null);
    vi.stubGlobal("document", { documentElement: { toggleAttribute: () => {} } });
    await followFullScreen();
    vi.unstubAllGlobals();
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

  describe("when the close is requested again", () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    /** 다시 온 요청을 한 번 넘게 살핀 시간. */
    const LOOKS = 350;
    let dialog: object | null;
    let decide: (close: boolean) => void;
    let check: ReturnType<typeof vi.fn<(reason: TabCloseReason) => Promise<boolean>>>;
    beforeEach(async () => {
      dialog = null;
      vi.stubGlobal("document", { querySelector: () => dialog });
      check = vi.fn(() => new Promise<boolean>((resolve) => (decide = resolve)));
      (await freshNative()).guardClose(check);
      await vi.waitFor(() => expect(tauri.calls).toHaveLength(1));
    });
    afterEach(() => vi.unstubAllGlobals());
    const acked = () =>
      tauri.calls
        .filter((c) => c.command === "tabs_ack_close")
        .map((c) => (c.args as { request: number }).request);
    const started = async () => {
      ask(1);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    };

    it("stays silent while the check is stuck, so that Rust asks instead", async () => {
      await started();
      ask(1);
      await wait(LOOKS);
      expect(acked()).toEqual([1]);
      // 「기다리기」 로 거둔 뒤 새로 닫은 것도, 뒤늦게 풀린 같은 확인이 답한다.
      ask(2);
      await wait(LOOKS);
      expect(acked()).toEqual([1]);
      decide(true);
      await vi.waitFor(() => expect(answered()).toEqual([{ request: 2, close: true }]));
      expect(check).toHaveBeenCalledTimes(1);
      ask(3);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    });

    it("hears it once the question is drawn, even when the repeat came first", async () => {
      await started();
      ask(1);
      dialog = {};
      await vi.waitFor(() => expect(acked()).toEqual([1, 1]));
      ask(1);
      expect(acked()).toEqual([1, 1, 1]);
      await wait(LOOKS);
      expect(acked()).toEqual([1, 1, 1]);
    });

    it("hears it during a slow save after the question was answered", async () => {
      const { closeWork, CLOSE_WORK_LIMIT_MS } = await import("./close-work");
      await started();
      let saved = () => {};
      const saving = closeWork(new Promise<void>((resolve) => (saved = resolve)));
      ask(1);
      await vi.waitFor(() => expect(acked()).toEqual([1, 1]));
      // 끝나지 않는 저장은 멈춘 것이다 — 닫을 길을 남긴다.
      const now = performance.now();
      const clock = vi.spyOn(performance, "now").mockReturnValue(now + CLOSE_WORK_LIMIT_MS);
      ask(1);
      await wait(LOOKS);
      expect(acked()).toEqual([1, 1]);
      clock.mockRestore();
      saved();
      await saving;
      ask(1);
      await wait(LOOKS);
      expect(acked()).toEqual([1, 1]);
    });

    it("starts over when a new request comes before the answer to the last one has landed", async () => {
      await started();
      let land = () => {};
      tauri.hold = {
        command: "tabs_answer_close",
        until: new Promise((resolve) => (land = resolve)),
      };
      decide(false);
      await vi.waitFor(() => expect(answered()).toEqual([{ request: 1, close: false }]));
      ask(2, "window");
      await wait(0);
      expect(check).toHaveBeenCalledTimes(1);
      tauri.hold = undefined;
      land();
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
      expect(check).toHaveBeenLastCalledWith("window");
      expect(acked()).toEqual([1, 2]);
      decide(true);
      await vi.waitFor(() => expect(answered()).toHaveLength(2));
      expect(answered()[1]).toEqual({ request: 2, close: true });
    });

    it("starts over with the new request when the first one turns out withdrawn", async () => {
      tauri.alive = false;
      ask(1);
      tauri.alive = true;
      ask(2, "window");
      await vi.waitFor(() => expect(check).toHaveBeenCalledWith("window"));
      expect(acked()).toEqual([1, 2]);
      decide(false);
      await vi.waitFor(() => expect(answered()).toEqual([{ request: 2, close: false }]));
    });
  });

  it("sends the visibility one at a time and only the latest of what changed meanwhile", async () => {
    const native = await freshNative();
    const sent = () =>
      tauri.calls
        .filter((c) => c.command === "tabs_set_visible")
        .map((c) => (c.args as { visible: boolean }).visible);
    let land = () => {};
    tauri.hold = {
      command: "tabs_set_visible",
      until: new Promise((resolve) => (land = resolve)),
    };
    const all = [false, true, false, true].map((visible) => native.setVisible(visible));
    expect(sent()).toEqual([false]);
    tauri.hold = undefined;
    land();
    await Promise.all(all);
    expect(sent()).toEqual([false, true]);
    // 같은 값이어도 다시 부르면 보낸다 — 다른 창으로 옮긴 뒤다.
    await native.setVisible(true);
    expect(sent()).toEqual([false, true, true]);
  });

  it("sends the drag in order, only the latest place, and nothing after its end", async () => {
    const native = await freshNative();
    const at = (x: number) => ({ x, y: 99, grabX: 0, grabY: 0, near: false });
    const sent = () =>
      tauri.calls.map((c) => [c.command, (c.args as { at?: { x: number } } | undefined)?.at?.x]);
    let land = () => {};
    tauri.hold = {
      command: "tabs_drag_move",
      until: new Promise((resolve) => (land = resolve)),
    };
    void native.dragMove("t", "t", at(1));
    await vi.waitFor(() => expect(sent()).toEqual([["tabs_drag_move", 1]]));
    void native.dragMove("t", "t", at(2));
    void native.dragMove("t", "t", at(3));
    native.dragEnd();
    // 거둔 뒤 곧바로 다시 끈다.
    void native.dragMove("t", "t", at(4));
    void native.dragMove("t", "t", at(5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent()).toHaveLength(1);
    tauri.hold = undefined;
    land();
    await vi.waitFor(() =>
      expect(sent()).toEqual([
        ["tabs_drag_move", 1],
        ["tabs_drag_end", undefined],
        ["tabs_drag_move", 5],
      ]),
    );
    void native.dragMove("t", "t", at(6));
    await native.drop("t", at(7));
    expect(sent().slice(3)).toEqual([["tabs_drop", 7]]);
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
