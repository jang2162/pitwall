// 창 테마(./adapters `tauriWindowTheme`): 창 API 가 아니라 Rust 명령으로 바꾸고, 이 웹뷰로 온 테마 이벤트를 듣는다.

import { expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  calls: [] as unknown[][],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (...call: unknown[]) => void tauri.calls.push(call),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
      tauri.listeners.set(event, handler);
      return () => void tauri.listeners.delete(event);
    },
  }),
}));

const { tauriWindowTheme } = await import("./adapters");

it("sets and follows the theme of the window this webview is in", async () => {
  const theme = tauriWindowTheme()!;
  await theme.set("dark");
  await theme.set(null);
  expect(tauri.calls).toEqual([
    ["window_set_theme", { theme: "dark" }],
    ["window_set_theme", { theme: null }],
  ]);
  const seen: string[] = [];
  const stop = theme.subscribe!((appearance) => seen.push(appearance));
  tauri.listeners.get("window://theme-changed")!({ payload: "light" });
  expect(seen).toEqual(["light"]);
  stop();
  await vi.waitFor(() => expect(tauri.listeners.size).toBe(0));
});
