// 모든 프로젝트에서 승인을 기다리는 요청(docs/design/23-overview-plan.md, Host 쪽은 crates/pw-mcp/src/approval.rs 의 `watch`).
//
// - **이 스트림을 연 창이 있는 동안 탭이 없는 프로젝트의 요청도 거절되지 않고 기다린다.** 새 탭 화면과 프로젝트 탭이 웹뷰가 사는 동안 늘 열어
//   둔다. 숨었다고 닫지 않는다 — 탭을 바꾸거나 새 탭을 띄우는 사이 보는 창이 하나도 없어져 기다리던 요청이 거절된다. 웹뷰가 닫히면 끝난다.
// - 프로젝트 탭은 수만 받는다. 상태바에 수를 보이고, 자기 승인 창에 뜨지 않는 요청이 늘면 알린다. 알림에는 다른 프로젝트 · 에이전트 · 툴의
//   이름이 없다.
// - 듣는 탭이 하나도 없는 요청은 OS 알림을 낼 창이 없으므로 여기서 청한다. 앱에 한 번만 내는 것은 네이티브가 한다(approval_notice.rs).

import type { McpWaiting, RpcClient } from "@pitwall/rpc-client";
import { Bell } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { createStore, useStore } from "zustand";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHost } from "../checkout/checkout-hosts";
import { type NotificationHandle, useRetirableNotify } from "../notifications/notifications";
import { STATUS_SLOTS, useStatusBarItem } from "../status-bar/status-bar";
import { TabsNativeContext } from "../tabs/native";
import { usePageVisible } from "../tabs/tab-strip";
import { type ApprovalNative, tauriApprovalNative } from "./approval-native";
import { useMcpStrings } from "./strings";

/** 스트림의 마지막 항목. 끊기거나 연결이 바뀌면 비운다. `open` 은 모듈 상수로 준다. `on` 이 거짓이면 닫고 마지막 값을 둔다. */
export function useLatest<T>(
  client: RpcClient | undefined,
  open: (client: RpcClient, signal: AbortSignal) => AsyncIterable<T>,
  on = true,
): T | undefined {
  const [value, setValue] = useState<{ client: RpcClient; item: T }>();
  useEffect(() => {
    if (!client || !on) return;
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const item of open(client, abort.signal)) {
          if (abort.signal.aborted) return;
          setValue({ client, item });
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn("[overview] a stream stopped", error);
      } finally {
        if (!abort.signal.aborted) setValue(undefined);
      }
    })();
    return () => abort.abort();
  }, [client, open, on]);
  return value && value.client === client ? value.item : undefined;
}

const waitingOf = (client: RpcClient, signal: AbortSignal): AsyncIterable<McpWaiting> =>
  client.stream("mcp.waiting", null, { signal });

export function useWaiting(client: RpcClient | undefined): McpWaiting | undefined {
  return useLatest(client, waitingOf);
}

/** 수가 늘 때마다 부른다. 처음 받은 수는 이미 있던 것이라 부르지 않는다. */
function useRise(count: number | undefined, onRise: () => void) {
  const before = useRef<number>(undefined);
  const latest = useRef(onRise);
  latest.current = onRise;
  useEffect(() => {
    if (count !== undefined && before.current !== undefined && count > before.current)
      latest.current();
    before.current = count;
  }, [count]);
}

/** 듣는 탭이 없는 요청이 늘면 OS 알림을 청한다. */
export function useUnheardNotice(
  waiting: McpWaiting | undefined,
  native: ApprovalNative = tauriApprovalNative,
) {
  const T = useMcpStrings();
  useRise(waiting?.unheard, () =>
    native.notifyWaiting({ title: T.approval.notifyTitle, body: T.waiting.notifyBody }),
  );
}

/** 상태바 항목은 props 를 받지 않는다(status-bar.tsx 머리 주석) — 창마다 웹뷰가 따로라 모듈 상태로 둔다. */
const total = createStore<{ count: number }>()(() => ({ count: 0 }));

/** 상태바 항목: 승인을 기다리는 요청의 수. 0 이면 없다. 누르면 현황으로 간다. */
function WaitingStatusItem() {
  const T = useMcpStrings().waiting;
  const native = useContext(TabsNativeContext);
  const count = useStore(total, (s) => s.count);
  if (count === 0) return null;
  return (
    <button
      type="button"
      data-testid="status-waiting"
      title={T.open}
      onClick={() => openOverview(native.overview)}
      className="flex items-center gap-1 rounded-sm px-1 text-ui-accent-text hover:bg-ui-hover"
    >
      <Bell size={11} aria-hidden />
      {T.count(count)}
    </button>
  );
}

function openOverview(open: () => Promise<void>) {
  open().catch((error: unknown) => console.warn("[overview] could not open the overview", error));
}

/** 프로젝트 창의 상태바 수와 알림. `StatusBarProvider` · `NotificationProvider` 안에 하나 둔다. */
export function WaitingStatus({ native }: { native?: ApprovalNative }) {
  const T = useMcpStrings().waiting;
  const tabs = useContext(TabsNativeContext);
  const notify = useRetirableNotify();
  // 활성 체크아웃이 다른 머신이어도 이 Desktop 의 대기다.
  const waiting = useWaiting(useCheckoutHost(LOCAL_MACHINE).client);
  const visible = usePageVisible();
  const shown = useRef<NotificationHandle>(undefined);
  useStatusBarItem({ id: "waiting", ...STATUS_SLOTS.waiting, component: WaitingStatusItem });
  useUnheardNotice(waiting, native);
  useEffect(() => {
    total.setState({ count: waiting?.total ?? 0 });
  }, [waiting]);
  useEffect(() => () => total.setState({ count: 0 }), []);
  useRise(waiting?.elsewhere, () => {
    // 숨은 탭에 띄우면 나중에 그 탭을 열었을 때 지난 요청의 알림을 보게 된다. 수는 그때도 상태바에 있다.
    if (!visible) return;
    shown.current?.retire();
    shown.current = notify({
      level: "info",
      title: T.elsewhere,
      action: { label: T.open, run: () => openOverview(tabs.overview) },
    });
  });
  const none = (waiting?.elsewhere ?? 0) === 0;
  useEffect(() => {
    if (none) shown.current?.retire();
  }, [none]);
  return null;
}
