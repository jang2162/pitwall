import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { tauriWelcomeNative } from "./native";

beforeEach(() => invoke.mockClear());

it("opens the picked project in the place of this tab", async () => {
  await tauriWelcomeNative.openProjectWindow({ projectId: "a", file: "/w/a/x.rs", line: 3 });
  expect(invoke.mock.calls).toEqual([
    ["tabs_open_here", { projectId: "a", file: "/w/a/x.rs", line: 3 }],
  ]);
});

it("opens a project beside this tab with the command that keeps it", async () => {
  await tauriWelcomeNative.openProjectBeside({ projectId: "a" });
  expect(invoke.mock.calls).toEqual([["open_project_window", { projectId: "a" }]]);
});
