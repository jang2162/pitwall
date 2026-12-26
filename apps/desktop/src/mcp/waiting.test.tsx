// @vitest-environment happy-dom
// 프로젝트 창의 「승인 대기」(docs/design/23-overview-plan.md): 상태바의 수, 다른 프로젝트의 요청이 왔을 때의 알림, 듣는 탭이 없는 요청의 OS 알림.

import { LocalizationProvider } from "@fluent/react";
import type { McpWaiting } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization, bundledTranslator } from "../i18n/testing";
import { NotificationProvider } from "../notifications/notifications";
import { StatusBar, StatusBarProvider } from "../status-bar/status-bar";
import { TabsNativeContext } from "../tabs/native";
import { act, endTest, it } from "../test-support/ended-test";
import { fakeTabsNative } from "../test-support/tabs";
import { clearToasts, toastButton, toastTexts } from "../test-support/toasts";
import { UIProvider } from "@develma/ui";
import { Toasts } from "../ui/toast";
import { mcpStrings } from "./strings";
import { WaitingStatus } from "./waiting";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const fake = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("../checkout/checkout-hosts", () => ({
  useCheckoutHost: () => ({ client: fake.client }),
}));

const T = mcpStrings(bundledTranslator("ko"));
let root: Root | undefined;
let visible = true;
let push: (now: Partial<McpWaiting>) => Promise<void>;
const notifyWaiting = vi.fn();

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  visible = true;
  notifyWaiting.mockClear();
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    visible ? "visible" : "hidden",
  );
  const listeners = new Set<(now: McpWaiting) => void>();
  fake.client = {
    stream: (_method: string, _params: unknown, { signal }: { signal: AbortSignal }) =>
      (async function* () {
        const queue: McpWaiting[] = [];
        let wake = () => {};
        const listener = (now: McpWaiting) => {
          queue.push(now);
          wake();
        };
        listeners.add(listener);
        signal.addEventListener("abort", () => {
          listeners.delete(listener);
          wake();
        });
        while (!signal.aborted) {
          const next = queue.shift();
          if (next) yield next;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      })(),
  };
  push = (now) =>
    act(async () => {
      for (const l of listeners) l({ total: 0, elsewhere: 0, unheard: 0, requests: null, ...now });
      for (let i = 0; i < 50; i++) await Promise.resolve();
    });
});

afterEach(async () => {
  await clearToasts();
  await endTest();
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function mount() {
  const tabs = fakeTabsNative();
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <UIProvider toastRegion={false}>
          <TabsNativeContext value={tabs.native}>
            <NotificationProvider>
              <StatusBarProvider>
                <WaitingStatus
                  native={{ notify: () => {}, notifyWaiting, onReveal: () => () => {} }}
                />
                <StatusBar label="상태" />
              </StatusBarProvider>
              <Toasts />
            </NotificationProvider>
          </TabsNativeContext>
        </UIProvider>
      </LocalizationProvider>,
    ),
  );
  return tabs;
}

const item = () => document.querySelector<HTMLElement>("[data-testid=status-waiting]");

it("shows how many requests wait and goes to the overview; nothing at zero", async () => {
  const tabs = await mount();
  await push({});
  expect(item()).toBeNull();
  await push({ total: 2 });
  expect(item()!.textContent).toBe(T.waiting.count(2));
  await act(async () => item()!.click());
  expect(tabs.calls).toEqual([["overview"]]);
  await push({});
  expect(item()).toBeNull();
});

it("tells about another project's request, not about its own or one that was already there", async () => {
  const tabs = await mount();
  await push({ total: 1, elsewhere: 1 });
  expect(toastTexts()).toEqual([]);
  // 이 탭의 승인 창에 뜬 요청이다.
  await push({ total: 2, elsewhere: 1 });
  expect(toastTexts()).toEqual([]);
  await push({ total: 3, elsewhere: 2 });
  expect(toastTexts().join()).toContain(T.waiting.elsewhere);
  await act(async () => toastButton(T.waiting.open)!.click());
  expect(tabs.calls).toEqual([["overview"]]);
});

it("a hidden tab does not leave an old notice behind", async () => {
  await mount();
  await push({});
  visible = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await push({ total: 1, elsewhere: 1, unheard: 1 });
  expect(toastTexts()).toEqual([]);
  expect(item()).not.toBeNull();
  // 앞에 탭이 하나도 없을 수 있다 — 낼지는 네이티브가 정한다.
  expect(notifyWaiting).toHaveBeenCalledTimes(1);
});

it("asks for an OS notification only for a request no tab hears", async () => {
  await mount();
  await push({});
  await push({ total: 1, elsewhere: 1 });
  expect(notifyWaiting).not.toHaveBeenCalled();
  await push({ total: 2, elsewhere: 2, unheard: 1 });
  expect(notifyWaiting.mock.calls).toEqual([
    [{ title: T.approval.notifyTitle, body: T.waiting.notifyBody }],
  ]);
});

it("takes the button away once nothing waits elsewhere", async () => {
  await mount();
  await push({});
  await push({ total: 1, elsewhere: 1 });
  expect(toastButton(T.waiting.open)).toBeDefined();
  await push({});
  expect(toastButton(T.waiting.open)).toBeUndefined();
});
