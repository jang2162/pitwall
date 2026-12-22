// Rust 와 함께 읽는 예(contract.fixture.json)가 여기 타입 · 이벤트 이름과 맞는가. 같은 파일을 src-tauri/src/tabs/contract.rs 의 시험이 자기
// 타입으로 만들어 견준다.

import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  calls: [] as { command: string; args: unknown }[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  list: undefined as unknown,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: unknown) => {
    tauri.calls.push({ command, args });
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
import { tauriTabsNative } from "./native";

const list = fixture.list as TabList;

beforeEach(() => {
  tauri.calls = [];
  tauri.listeners.clear();
  tauri.list = list;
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
      { window: "main-2", title: "web" },
      { window: "main-3", title: null },
    ] satisfies TabMoveTarget[]);
  });
});

describe("tauriTabsNative", () => {
  it("reads the list once it listens and drops lists older than the last one", async () => {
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
    const ask = tauri.listeners.get(TAB_CLOSE_REQUESTED_EVENT)!;
    for (const request of [1, 2, 3]) ask({ payload: { request, reason: "tab" } });
    await vi.waitFor(() => expect(tauri.calls).toHaveLength(4));
    expect(tauri.calls.slice(1).map((c) => c.args as { request: number; close: boolean })).toEqual(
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
    ask({ payload: { request: 4, reason: "window" } });
    await vi.waitFor(() => expect(tauri.calls.at(-1)!.args).toEqual({ request: 4, close: false }));
    stopNext();
    ask({ payload: { request: 5, reason: "window" } });
    await vi.waitFor(() => expect(tauri.calls.at(-1)!.args).toEqual({ request: 5, close: true }));
    expect(tauri.calls.filter((c) => c.command === "tabs_guard_close")).toHaveLength(1);
  });
});
