// @vitest-environment happy-dom
// 죽은 탭의 페이지: 탭 줄로 다른 탭에 갈 수 있고, 무엇을 잃었는지 말하고, [다시 읽기] 를 눌러야 다시 읽는다. 진짜 진입점(main.tsx)으로 띄워
// 프로젝트 · Host 에 연결하지 않는 것도 본다.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const connectHost = vi.hoisted(() => vi.fn());
vi.mock("../tauri-transport", () => ({ connectHost }));

import { BundledI18nProvider } from "../i18n/i18n-provider";
import type { TabList } from "./contract";
import fixture from "./contract.fixture.json";
import { CrashedTab } from "./crashed-tab";
import type { TabsNative } from "./native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const [dead, other] = (fixture.list as TabList).tabs;
const list: TabList = {
  ...(fixture.list as TabList),
  tabs: [{ ...dead!, dead: true }, other!],
};
const native = {
  self: () => dead!.id,
  watch: (listener: (list: TabList) => void) => {
    listener(list);
    return () => {};
  },
  show: vi.fn(async () => {}),
  reload: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  moveTargets: async () => [],
  onDragOver: () => () => {},
  onFailure: () => () => {},
};
let fromMenu: (action: string) => void = () => {};
const menu = {
  onMenuAction: (listener: (action: string) => void) => {
    fromMenu = listener;
    return () => {};
  },
};

let root: Root | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<div id="root"></div>';
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  localStorage.clear();
});

async function show(locale: string) {
  localStorage.setItem("pitwall.i18n.locales", JSON.stringify([locale]));
  root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root!.render(
      <BundledI18nProvider>
        <CrashedTab native={native as unknown as TabsNative} menu={menu} />
      </BundledI18nProvider>,
    ),
  );
}
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;

it.each([
  ["ko", "저장하지 않은 편집", "이 컴퓨터에서 실행 중이던 터미널", "다시 열기", "탭 닫기"],
  ["en", "Unsaved edits", "Terminals running on this computer", "Reload", "Close Tab"],
])(
  "says what was lost and reloads only when asked (%s)",
  async (locale, edits, terminals, reload, close) => {
    await show(locale);
    const alert = document.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("billing-api");
    expect([...alert.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      edits,
      terminals,
    ]);
    expect(document.activeElement, "치던 Enter 가 단추를 누르지 않게").toBe(document.body);
    expect(native.reload).not.toHaveBeenCalled();
    await act(async () => button(reload).click());
    expect(native.reload).toHaveBeenCalledTimes(1);
    await act(async () => button(close).click());
    expect(native.close).toHaveBeenCalledWith([dead!.id]);
  },
);

it("goes to another tab from its tab strip, and follows the menu's Close", async () => {
  await show("ko");
  const tabs = [...document.querySelectorAll<HTMLElement>("[role=tab]")];
  expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  await act(async () => tabs[1]!.click());
  expect(native.show).toHaveBeenCalledWith(other!.id);
  await act(async () => fromMenu("window.close"));
  expect(native.close).toHaveBeenCalledWith([dead!.id]);
});

it("says why it could not reload", async () => {
  native.reload.mockRejectedValueOnce("the tab is closed");
  await show("ko");
  await act(async () => button("다시 열기").click());
  expect(document.body.textContent).toContain("the tab is closed");
});

it("does not connect to the project", async () => {
  window.history.replaceState(null, "", "/?window=crashed");
  const commands: string[] = [];
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: {
      currentWindow: { label: "main-1" },
      currentWebview: { windowLabel: "main-1", label: dead!.id },
    },
    transformCallback: () => 0,
    invoke: async (command: string) => {
      commands.push(command);
      return command === "tabs_list" ? list : 0;
    },
  });
  await act(async () => void (await import("../main")));
  await vi.waitFor(() => expect(document.querySelectorAll("[role=tab]")).toHaveLength(2));
  expect(document.querySelector("[data-tab-strip]")).not.toBeNull();
  expect(document.querySelector("main button")).not.toBeNull();
  expect(connectHost).not.toHaveBeenCalled();
  expect(new Set(commands)).toEqual(new Set(["plugin:event|listen", "tabs_list"]));
  vi.unstubAllGlobals();
}, 30_000);
