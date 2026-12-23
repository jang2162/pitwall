// @vitest-environment happy-dom
// 창을 앞으로 가져오기(./window-focus — 15-m4-plan M4-08 리뷰 M2): 창 API 가 아니라 Rust 명령을 부르고, 이 웹뷰가 이미 포커스를 가졌으면
// 부르지 않는다. 앱이 포커스를 가졌을 때만 가져오는 것은 명령이 본다(src-tauri/src/tabs/commands.rs).

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ calls: [] as string[], fails: false }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    tauri.calls.push(command);
    if (tauri.fails) throw new Error("closing");
  },
}));
// 창 명령(`setFocus` · 창 목록)이 없는 가짜 — 부르면 던진다.
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "project-a" }),
}));

const { bringForward, windowLabel } = await import("./window-focus");

let hasFocus: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  tauri.calls = [];
  tauri.fails = false;
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("gives the window label the Host knows the connection by", () => {
  expect(windowLabel()).toBe("project-a");
});

it("asks the native side to bring this webview forward", async () => {
  await bringForward();
  expect(tauri.calls).toEqual(["window_bring_forward"]);
});

it("does nothing when this webview already has focus", async () => {
  hasFocus.mockReturnValue(true);
  await bringForward();
  expect(tauri.calls).toEqual([]);
});

it("ignores a window that is going away", async () => {
  tauri.fails = true;
  await expect(bringForward()).resolves.toBeUndefined();
});
