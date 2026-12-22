// @vitest-environment happy-dom
// 다음 · 이전 프로젝트 탭의 단축키는 레지스트리의 액션이 아니라 메뉴 항목과 같은 네이티브 길로 간다(native.ts `stepTab`) — 이 페이지가 아는
// 「보이는 탭」 은 바뀌는 중이라 빠른 둘째 눌림이 같은 탭을 또 고른다.

import { LocalizationProvider } from "@fluent/react";
import { useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

vi.mock("../rpc/host", async (original) => ({
  ...(await original<typeof import("../rpc/host")>()),
  // 기본 키맵은 번들 것을 쓴다. 사용자 키맵은 없다.
  useRpcQuery: () => ({ data: undefined, error: null }),
}));

import { bundledLocalization } from "../i18n/testing";
import { act, endTest, it } from "../test-support/ended-test";
import { KeymapProvider, useKeymapPopup, useRegisterActions } from "./keymap-provider";
import type { KeymapNative } from "./native";

const stepTab = vi.fn(async (_forward: boolean) => {});
const run = vi.fn();
const base: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
};

function Tabs({ several, popup }: { several: boolean; popup: boolean }) {
  const actions = useMemo(
    () =>
      ["tabs.next", "tabs.previous"].map((id) => ({
        id,
        label: id,
        enabled: () => several,
        run: () => run(id),
      })),
    [several],
  );
  useRegisterActions(actions);
  useKeymapPopup(popup);
  return null;
}

let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "userAgent", { value: "Mac", configurable: true });
  stepTab.mockClear();
  run.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await endTest();
  await act(async () => root.unmount());
});

const show = (native: KeymapNative, props: Partial<Parameters<typeof Tabs>[0]> = {}) =>
  act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <KeymapProvider native={native}>
          <Tabs several popup={false} {...props} />
        </KeymapProvider>
      </LocalizationProvider>,
    ),
  );

/** ⌘` 를 누른다. 페이지가 처리했으면 참 — 처리하지 않은 키는 메뉴로 간다. */
async function press(init: KeyboardEventInit = {}): Promise<boolean> {
  const event = new KeyboardEvent("keydown", {
    code: "Backquote",
    key: "`",
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => void document.body.dispatchEvent(event));
  return event.defaultPrevented;
}

it("steps through the tabs natively, once for each press", async () => {
  await show({ ...base, stepTab });
  expect(await press()).toBe(true);
  expect(await press()).toBe(true);
  expect(await press({ shiftKey: true })).toBe(true);
  // 누르고 있는 동안의 반복은 가져가되 옮기지 않는다 — 메뉴로도 가지 않는다.
  expect(await press({ repeat: true })).toBe(true);
  expect(stepTab.mock.calls).toEqual([[true], [true], [false]]);
  expect(run).not.toHaveBeenCalled();
});

it("leaves the key to the menu when there is nowhere to go or a popup is open", async () => {
  await show({ ...base, stepTab }, { several: false });
  expect(await press()).toBe(false);
  await show({ ...base, stepTab }, { popup: true });
  expect(await press()).toBe(false);
  expect(stepTab).not.toHaveBeenCalled();
});

it("runs the registered action where there is no native step", async () => {
  await show(base);
  expect(await press()).toBe(true);
  expect(run).toHaveBeenCalledExactlyOnceWith("tabs.next");
});
