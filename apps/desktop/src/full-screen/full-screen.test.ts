// @vitest-environment happy-dom
import { readFileSync } from "node:fs";

import { beforeEach, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  answer: Promise.resolve(false) as Promise<boolean>,
  tell: undefined as ((event: { payload: boolean }) => void) | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => tauri.answer }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (event: string, handler: (event: { payload: boolean }) => void) => {
      expect(event).toBe("window://full-screen-changed");
      tauri.tell = handler;
      return () => {};
    },
  }),
}));

import { followFullScreen, missingTrafficLights, TRAFFIC_LIGHTS } from "./full-screen";

const isFull = () => document.documentElement.hasAttribute("data-full-screen");

beforeEach(() => {
  document.documentElement.removeAttribute("data-full-screen");
  document.documentElement.dataset.platform = "mac";
});

it("starts from the state of the window and follows it in and out", async () => {
  tauri.answer = Promise.resolve(true);
  await followFullScreen();
  expect(isFull()).toBe(true);
  expect(missingTrafficLights()).toBe(TRAFFIC_LIGHTS);
  tauri.tell!({ payload: false });
  expect(isFull()).toBe(false);
  expect(missingTrafficLights()).toBe(0);
  tauri.tell!({ payload: true });
  expect(isFull()).toBe(true);
});

it("keeps what it was told while the first answer was on its way", async () => {
  let answer!: (on: boolean) => void;
  tauri.answer = new Promise((resolve) => (answer = resolve));
  const following = followFullScreen();
  await vi.waitFor(() => expect(tauri.tell).toBeDefined());
  tauri.tell!({ payload: false });
  answer(true);
  await following;
  expect(isFull()).toBe(false);
});

it("has no space to give back where the title bar is the system's own", async () => {
  tauri.answer = Promise.resolve(true);
  document.documentElement.dataset.platform = "other";
  await followFullScreen();
  expect(missingTrafficLights()).toBe(0);
});

it("knows the width the stylesheet leaves", () => {
  const styles = readFileSync("src/styles.css", "utf8");
  expect(styles).toContain(`--app-traffic-lights: ${TRAFFIC_LIGHTS}px;`);
});
