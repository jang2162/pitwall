// @vitest-environment happy-dom
// 알림 폭주: 토스트는 합치고 상한을 두어 쌓이지 않고, 기록은 상한(200)까지 남는다. Host 알림(`notification.show`)은 이 창의
// 언어로 만들어 같은 기록에 들어간다.

import { clearToasts, toastButton, toastNodes, toastTexts } from "../test-support/toasts";
import { Toasts } from "../ui/toast";
import { LocalizationProvider } from "@fluent/react";
import { createMemoryTransportPair, RpcClient } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization, KO_PROJECT } from "../i18n/testing";
import {
  createNotificationStore,
  HOST_NOTIFICATION_TOPIC,
  type NotificationHandle,
  type NotificationInput,
  NotificationProvider,
  NOTIFICATION_LIMIT,
  type NotificationStore,
  type ProgressHandle,
  type ProgressInput,
  TOAST_LIMIT,
  ToastGate,
  useProgressNotify,
  useRetirableNotify,
  useHostNotifications,
  useNotify,
} from "./notifications";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;
let notify: (input: NotificationInput) => void = () => {};
let notifyRetirable: (input: NotificationInput) => NotificationHandle = () => ({ retire() {} });
let notifyProgress: (input: ProgressInput) => ProgressHandle = () => ({ end() {} });

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await clearToasts();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function Notifier({ client, projectId }: { client?: RpcClient; projectId?: string }) {
  notify = useNotify();
  notifyRetirable = useRetirableNotify();
  notifyProgress = useProgressNotify();
  useHostNotifications(client, projectId);
  return null;
}

async function mount(store: NotificationStore, client?: RpcClient, projectId?: string) {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <NotificationProvider store={store}>
          <Notifier client={client} projectId={projectId} />
          <Toasts />
        </NotificationProvider>
      </LocalizationProvider>,
    ),
  );
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

it("merges the same error into one toast with a count, but records every one", async () => {
  const store = createNotificationStore();
  await mount(store);
  await act(async () => {
    for (let i = 0; i < 100; i++) notify({ level: "error", title: "디스크 없음", body: "gone" });
  });
  await settle();
  expect(toastNodes()).toHaveLength(1);
  expect(toastNodes()[0]!.textContent).toContain("디스크 없음 (×100)");
  expect(store.getState().items).toHaveLength(100);
  expect(store.getState().unseenErrors).toBe(100);
});

it("keeps at most TOAST_LIMIT toasts open and only records the rest", async () => {
  const store = createNotificationStore();
  await mount(store);
  await act(async () => {
    for (let i = 0; i < 100; i++) notify({ level: "info", title: `알림 ${i}` });
  });
  await settle();
  expect(toastTexts()).toEqual(["알림 2", "알림 1", "알림 0"]);
  expect(store.getState().items).toHaveLength(100);
});

// 오류 토스트는 저절로 닫히지 않는다. 비켜 주지 않으면 오류 셋 뒤로 진행의 [취소] 도 뜨지 않는다.
it("makes room by closing the oldest error, never a progress", async () => {
  const store = createNotificationStore();
  await mount(store);
  await act(async () => {
    notifyProgress({ title: "가져오는 중", cancel: { label: "취소", run: () => {} } });
    for (let i = 0; i < 4; i++) notify({ level: "error", title: `오류 ${i}` });
    notify({ level: "info", title: "다음 알림" });
  });
  await settle();
  expect(toastTexts()).toEqual(["다음 알림", "오류 3", expect.stringContaining("가져오는 중")]);
  expect(store.getState().items).toHaveLength(6);
});

it("makes room for a progress that starts after the errors", async () => {
  await mount(createNotificationStore());
  await act(async () => {
    for (let i = 0; i < 3; i++) notify({ level: "error", title: `오류 ${i}` });
    notifyProgress({ title: "가져오는 중", cancel: { label: "취소", run: () => {} } });
  });
  await settle();
  expect(toastTexts()).toEqual([expect.stringContaining("가져오는 중"), "오류 2", "오류 1"]);
});

it("runs a notification's action once, from the toast or the record, and keeps it out of what is stored", async () => {
  const store = createNotificationStore();
  await mount(store);
  const run = vi.fn();
  await act(async () => {
    notify({ level: "info", title: "main: a → b", action: { label: "되돌리기", run } });
  });
  await settle();
  const button = toastButton("되돌리기")!;
  expect(button.textContent).toBe("되돌리기");
  await act(async () => button.click());
  expect(run).toHaveBeenCalledTimes(1);
  const [item] = store.getState().items;
  expect(item!.acted).toBe(true);
  // 기록 쪽에서 다시 눌러도 돌지 않는다.
  expect(store.getState().act(item!.id)).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
  // 함수는 직렬화되지 않는다 — 기록을 옮기면(창을 다시 열면) 단추가 없다.
  expect(JSON.parse(JSON.stringify(item))).not.toHaveProperty("action.run");
});

it("runs each of several buttons once and keeps the others after one is pressed", async () => {
  const store = createNotificationStore();
  await mount(store);
  const run = vi.fn();
  const terminal = vi.fn();
  await act(async () => {
    notify({
      level: "info",
      title: "보냈다",
      body: "본문",
      actions: [
        { label: "대상에서 실행", run },
        { label: "대상에서 터미널 열기", run: terminal },
      ],
    });
  });
  await settle();
  const buttons = [
    ...toastNodes()[0]!.querySelectorAll<HTMLButtonElement>("[data-notification-buttons] button"),
  ];
  expect(buttons.map((b) => b.textContent)).toEqual(["대상에서 실행", "대상에서 터미널 열기"]);
  expect(toastNodes()[0]!.textContent).toContain("본문");
  await act(async () => buttons[0]!.click());
  expect(run).toHaveBeenCalledTimes(1);
  const id = store.getState().items[0]!.id;
  // 누른 단추는 다시 돌지 않고, 다른 단추는 남는다.
  expect(store.getState().act(id, 0)).toBe(false);
  expect(store.getState().items[0]!.acted).toBe(false);
  expect(store.getState().act(id, 1)).toBe(true);
  expect(terminal).toHaveBeenCalledTimes(1);
  expect(store.getState().items[0]!.acted).toBe(true);
});

it("retires an action without running it: the record's button is off and the toast loses its button", async () => {
  const store = createNotificationStore();
  await mount(store);
  const run = vi.fn();
  let handle: NotificationHandle | undefined;
  await act(async () => {
    handle = notifyRetirable({
      level: "info",
      title: "필터를 풀었다",
      action: { label: "되돌리기", run },
    });
  });
  await settle();
  expect(toastButton("되돌리기")).toBeDefined();
  await act(async () => handle!.retire());
  await settle();
  expect(toastNodes()[0]!.textContent).toContain("필터를 풀었다");
  expect(toastButton("되돌리기")).toBeUndefined();
  const [item] = store.getState().items;
  expect(item!.acted).toBe(true);
  expect(store.getState().act(item!.id)).toBe(false);
  expect(run).not.toHaveBeenCalled();
});

// 실기 V1 1회차 F-5 를 보다 찾은 것: 단추로 닫은 토스트의 자리를 놓지 않으면 같은 제목의 다음 알림에 횟수가 붙는다(「(×2)」).
it("frees a toast's slot when its button closes it", async () => {
  const store = createNotificationStore();
  await mount(store);
  await act(async () => {
    notify({ level: "info", title: "가져오는 중", action: { label: "취소", run: () => {} } });
  });
  await settle();
  await act(async () => toastButton("취소")!.click());
  await vi.waitFor(() => expect(toastNodes()).toHaveLength(0), { timeout: 5000 });
  await act(async () => notify({ level: "info", title: "가져오는 중" }));
  await settle();
  expect(toastNodes().map((t) => t.textContent)).toEqual(["가져오는 중"]);
});

// 실기 V1 1회차 F-5: 진행의 [취소] 는 토스트와 기록이 같은 단추다 — 어느 쪽을 눌러도 같은 취소가 한 번 돌고 토스트가 닫힌다.
it("runs one cancel from a progress's toast or its record, and closes the toast either way", async () => {
  const store = createNotificationStore();
  await mount(store);
  const fromToast = vi.fn();
  await act(
    async () =>
      void notifyProgress({ title: "가져오는 중…", cancel: { label: "취소", run: fromToast } }),
  );
  await settle();
  await act(async () => toastButton("취소")!.click());
  expect(fromToast).toHaveBeenCalledTimes(1);
  expect(store.getState().items[0]!.acted).toBe(true);
  expect(store.getState().act(store.getState().items[0]!.id)).toBe(false);
  expect(fromToast).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(toastNodes()).toHaveLength(0));

  const fromRecord = vi.fn();
  await act(
    async () =>
      void notifyProgress({ title: "가져오는 중…", cancel: { label: "취소", run: fromRecord } }),
  );
  await settle();
  expect(toastNodes()).toHaveLength(1);
  await act(async () => void store.getState().act(store.getState().items[0]!.id));
  expect(fromRecord).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(toastNodes()).toHaveLength(0));
});

// 실기 V1 1회차 O-5: 끝난 진행은 기록에 「…하는 중 [취소]」 로 남지 않고 토스트도 걷힌다. 다른 알림은 그대로다.
it("takes a progress off the record and its toast away when it ends", async () => {
  const store = createNotificationStore();
  await mount(store);
  let handle: ProgressHandle | undefined;
  await act(async () => {
    notify({ level: "info", title: "앞선 알림" });
    handle = notifyProgress({ title: "가져오는 중…", cancel: { label: "취소", run: () => {} } });
  });
  await settle();
  expect(store.getState().items.map((n) => [n.title, n.progress ?? false])).toEqual([
    ["가져오는 중…", true],
    ["앞선 알림", false],
  ]);
  await act(async () => handle!.end());
  expect(store.getState().items.map((n) => n.title)).toEqual(["앞선 알림"]);
  await vi.waitFor(() => expect(toastNodes().map((t) => t.textContent)).toEqual(["앞선 알림"]));
});

// V1 e2e1-b 리뷰: [취소] 로 끝난 진행은 기록에서 사라지지 않고 「…를 취소했다」 로 남는다 — 토스트는 띄우지 않는다(10-ui.md 「빈 상태 · 오류 상태」).
// 누르지 않고 끝난 진행은 그대로 지운다.
it("leaves a progress ended by its Cancel in the record as cancelled, without a toast", async () => {
  const store = createNotificationStore();
  await mount(store);
  const handles: ProgressHandle[] = [];
  await act(async () => {
    for (const title of ["가져오는 중 1", "가져오는 중 2"])
      handles.push(
        notifyProgress({
          title,
          cancel: { label: "취소", run: () => {} },
          cancelled: "가져오기를 취소했습니다",
        }),
      );
  });
  await settle();
  const [, first] = store.getState().items;
  await act(async () => void store.getState().act(first!.id));
  await act(async () => handles.forEach((h) => h.end()));
  expect(store.getState().items.map((n) => [n.title, n.progress ?? false, n.action])).toEqual([
    ["가져오기를 취소했습니다", false, undefined],
  ]);
  await vi.waitFor(() => expect(toastNodes()).toHaveLength(0));
  expect(toastNodes().some((t) => t.textContent?.includes("취소했습니다"))).toBe(false);
});

it("keeps the newest NOTIFICATION_LIMIT notifications in the record", () => {
  const store = createNotificationStore();
  for (let i = 0; i < 250; i++) store.getState().push({ level: "info", title: `n${i}` });
  const items = store.getState().items;
  expect(items).toHaveLength(NOTIFICATION_LIMIT);
  expect(items[0]!.title).toBe("n249");
  expect(items.at(-1)!.title).toBe("n50");
});

it("frees a toast slot when a toast closes", () => {
  const gate = new ToastGate();
  for (let i = 0; i < TOAST_LIMIT; i++) expect(gate.admit(`k${i}`)).toBe(1);
  expect(gate.admit("over")).toBeUndefined();
  expect(gate.admit("k0")).toBe(2);
  gate.release("k1");
  expect(gate.admit("over")).toBe(1);
});

/** events.subscribe/unsubscribe 만 아는 가짜 Host. `emit` 의 `projectId` 가 `null` 이면 Host 범위다. */
function fakeHost() {
  const [clientSide, serverSide] = createMemoryTransportPair();
  const subscriptions = new Map<number, { projectId?: string; topics: string[] }>();
  let next = 1;
  const send = (message: object) => serverSide.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  serverSide.onMessage((text) => {
    const message = JSON.parse(text) as { id: number; method: string; params: unknown };
    if (message.method === "events.subscribe") {
      const id = next++;
      subscriptions.set(id, message.params as { projectId?: string; topics: string[] });
      send({ id: message.id, result: { subscriptionId: id } });
    } else if (message.method === "events.unsubscribe") {
      subscriptions.delete((message.params as { subscriptionId: number }).subscriptionId);
      send({ id: message.id, result: null });
    }
  });
  return {
    client: new RpcClient(clientSide),
    subscriptions,
    emit(projectId: string | null, payload: unknown) {
      for (const [subscriptionId, sub] of subscriptions) {
        if ((sub.projectId ?? null) !== projectId || !sub.topics.includes(HOST_NOTIFICATION_TOPIC))
          continue;
        send({
          method: "events.event",
          params: { subscriptionId, projectId, topic: HOST_NOTIFICATION_TOPIC, payload },
        });
      }
    },
  };
}

it("shows host notifications of the host scope and of this window's project in this window's language", async () => {
  const store = createNotificationStore();
  const host = fakeHost();
  await mount(store, host.client, "p1");
  await vi.waitFor(() => expect(host.subscriptions.size).toBe(2));

  await act(async () => {
    host.emit("p1", {
      level: "warning",
      message: "fs-watch-limit",
      args: { root: "/repo", seconds: "5" },
      body: "/repo",
    });
    // 다른 프로젝트의 알림은 이 창에 오지 않는다.
    host.emit("p2", { level: "error", message: "fs-watch-limit", args: { seconds: "5" } });
    host.emit(null, { level: "bogus", message: "runtime-reload-failed" });
  });
  await vi.waitFor(() => expect(store.getState().items).toHaveLength(2));
  const [hostWide, project] = store.getState().items;
  // 모르는 등급은 정보로 띄운다.
  expect(hostWide).toMatchObject({ level: "info", title: KO_PROJECT.runtime.reloadFailed });
  expect(project).toMatchObject({
    level: "warning",
    title: "파일 감시 한도(fs.inotify.max_user_watches)를 넘어 일부 폴더는 5초마다 확인합니다",
    body: "/repo",
  });

  act(() => root?.unmount());
  root = undefined;
  await vi.waitFor(() => expect(host.subscriptions.size).toBe(0));
});
