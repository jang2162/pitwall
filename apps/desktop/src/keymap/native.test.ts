// 창 닫기 확인(native.ts 의 `guardClose`): [취소] 하면 닫지 않고 네이티브에 알린다 — 업데이트 뒤 다시 시작이 그것으로 거둬진다
// (src-tauri/src/update.rs).

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined);
const listeners = new Map<string, (event: { payload: unknown }) => void>();
let onClose: ((event: { preventDefault(): void }) => Promise<void>) | undefined;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...call: Parameters<typeof invoke>) => invoke(...call),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "project-ab12",
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return () => {};
    },
    onCloseRequested: async (handler: typeof onClose) => {
      onClose = handler;
      return () => {};
    },
  }),
}));

const appWindows = await import("../window/app-windows");
const { keymapNativeFor, tabKeymapNative, tauriKeymapNative } = await import("./native");

beforeEach(() => {
  invoke.mockClear();
  onClose = undefined;
});

async function requestClose(shouldClose: boolean) {
  tauriKeymapNative.guardClose!(async () => shouldClose);
  await vi.waitFor(() => expect(onClose).toBeDefined());
  const preventDefault = vi.fn();
  await onClose!({ preventDefault });
  return preventDefault;
}

describe("guardClose", () => {
  it("keeps the window and tells the native side when the close is cancelled", async () => {
    const preventDefault = await requestClose(false);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("window_close_cancelled");
  });

  it("lets the window close without reporting anything", async () => {
    const preventDefault = await requestClose(true);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

// 탭 웹뷰에서는 창 API(`close` · `setTitle` · `onCloseRequested`)가 듣지 않는다 — 가짜 창에는 `close` · `setTitle` 이 없어 부르면 던진다.
describe("a tab webview", () => {
  it("uses the tab commands for the window work", async () => {
    expect(keymapNativeFor("project")).toBe(tabKeymapNative);
    expect(keymapNativeFor("welcome")).toBe(tabKeymapNative);
    expect(keymapNativeFor("settings")).toBe(tauriKeymapNative);
    expect(keymapNativeFor("file")).toBe(tauriKeymapNative);
    await tabKeymapNative.closeWindow();
    await tabKeymapNative.setWindowTitle!("billing-api");
    await tabKeymapNative.stepTab!(false);
    expect(invoke.mock.calls).toEqual([
      ["tabs_close", { tabs: ["project-ab12"] }],
      ["tabs_set_title", { title: "billing-api" }],
      ["menu_step_tab", { forward: false }],
    ]);
  });

  it("shows itself just before it asks, not when there is nothing to ask, and reports a refusal", async () => {
    const order: string[] = [];
    invoke.mockImplementation(async (command) => {
      order.push(command);
      return true;
    });
    let unsaved = false;
    tabKeymapNative.guardClose!(async (beforeAsk) => {
      if (!unsaved) return true;
      await beforeAsk!();
      order.push("ask");
      return false;
    });
    await vi.waitFor(() => expect(order).toEqual(["tabs_guard_close"]));
    expect(onClose, "onCloseRequested never reaches a tab").toBeUndefined();
    const requested = listeners.get("tabs://close-requested")!;
    requested({ payload: { request: 7, reason: "window" } });
    await vi.waitFor(() =>
      expect(order).toEqual(["tabs_guard_close", "tabs_ack_close", "tabs_answer_close"]),
    );
    order.length = 1;
    unsaved = true;
    requested({ payload: { request: 8, reason: "window" } });
    await vi.waitFor(() =>
      expect(order).toEqual([
        "tabs_guard_close",
        "tabs_ack_close",
        "tabs_show",
        "ask",
        "tabs_answer_close",
      ]),
    );
    expect(invoke).toHaveBeenLastCalledWith("tabs_answer_close", { request: 8, close: false });
  });

  it("does not show itself when the person is in its own window, where the question opens", async () => {
    const own = { document: { hasFocus: () => true, visibilityState: "visible" } };
    const spy = vi.spyOn(appWindows, "currentWindow").mockReturnValue(own as unknown as Window);
    const is = vi.spyOn(appWindows, "isOwnWindow").mockImplementation((w) => w === (own as never));
    invoke.mockResolvedValue(true);
    const commands = () => invoke.mock.calls.map(([command]) => command);
    tabKeymapNative.guardClose!(async (beforeAsk) => {
      await beforeAsk!();
      return false;
    });
    const requested = listeners.get("tabs://close-requested")!;
    requested({ payload: { request: 9, reason: "tab" } });
    await vi.waitFor(() => expect(commands()).toContain("tabs_answer_close"));
    expect(commands()).not.toContain("tabs_show");
    // 새 창이 뒤에 있으면 본 창에 묻는다.
    own.document.hasFocus = () => false;
    invoke.mockClear();
    requested({ payload: { request: 10, reason: "tab" } });
    await vi.waitFor(() => expect(commands()).toContain("tabs_answer_close"));
    expect(commands()).toContain("tabs_show");
    spy.mockRestore();
    is.mockRestore();
  });
});
