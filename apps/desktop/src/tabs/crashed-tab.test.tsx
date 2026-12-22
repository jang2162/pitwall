// @vitest-environment happy-dom
// 죽은 탭의 페이지: [다시 읽기] 를 눌러야 다시 읽는다. 닫을 수도 있다.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { CrashedTab } from "./crashed-tab";
import type { TabsNative } from "./native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("reloads only when asked, and can be closed", async () => {
  const native = {
    self: () => "project-a",
    reload: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } as unknown as TabsNative;
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<CrashedTab native={native} />));
  expect(host.querySelector("[role=alert]")!.textContent).toMatch(/unsaved edits/i);
  expect(native.reload).not.toHaveBeenCalled();
  const [reload, close] = host.querySelectorAll("button");
  await act(async () => reload!.click());
  expect(native.reload).toHaveBeenCalledTimes(1);
  await act(async () => close!.click());
  expect(native.close).toHaveBeenCalledWith(["project-a"]);
  await act(async () => root.unmount());
});
