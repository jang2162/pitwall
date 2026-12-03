// 창에서 걷힌 다른 머신의 디버그 세션(18-m7-plan M7-28). 활성 체크아웃을 다른 머신으로 바꾸면 앞 머신의 세션은 창에서 걷히지만
// (M7-21 리뷰 B1) 그 머신 Host 에서는 산다 — 멈춘 채일 수도 있다. 이 파일이 그 세션을 「<머신> 에 디버그 세션 n」 과 [끝내기] 로
// 상태바 · 디버그 툴 윈도우에 보인다.
//
// - 세션 수는 그 머신 연결의 `run.list` 로 다시 읽는다(debug-session.ts `followElsewhere`) — 창이 기억한 목록을 믿지 않는다.
// - [끝내기] 는 **그 머신의 연결로만** `run.stop` 을 보낸다(`endElsewhere`). 지금 디버그 연결의 판정(`clientFor`)은 넓히지 않는다 —
//   이 길은 프레임 · 소스를 보지 않고 끝내기만 한다.
// - 그 머신 링크가 끊기면 「연결 끊김」 이고 [끝내기] 는 꺼진다. 다시 붙으면 새 연결로 다시 읽는다.
// - 따라가는 동안 그 머신을 쓴다(`useCheckoutHost` — 링크를 쥔다). 세션이 다 끝나면 놓는다.
// - **끝나지 않은 세션이 있는 머신은 활성과 상관없이 쥔다**(`useHoldDebugMachines`, 19-v1-plan V1-12): 활성을 옮기면 활성 체크아웃이
//   그 머신을 놓고 한 그림 뒤에야 `FollowMachine` 이 잡는다 — 그 틈에 쓰는 수가 0 이 되어 링크가 닫혔다 다시 열렸다. 세션이
//   창에 있는 동안 미리 쥐어 두면 잡기가 놓기보다 먼저다.
// - 키맵 액션 · RPC 를 더하지 않는다 — 사람이 이 창에서 누르는 단추뿐이다(에이전트 · 다른 창에서 부르는 길이 없다).

import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHost, useCheckoutHosts } from "../checkout/checkout-hosts";
import { useMachineName } from "../checkout/machine-mark";
import { useNotify } from "../notifications/notifications";
import { STATUS_SLOTS, useStatusBarItem } from "../status-bar/status-bar";
import { type DebugSessions, type ElsewhereSessions, windowDebug } from "./debug-session";
import { useDebugStrings } from "./strings";

const NO_DIRECTORY = createStore<undefined>(() => undefined);

/** 그 머신을 쓰며 그 머신 연결로 세션을 따라간다(그리는 것 없음). */
function FollowMachine({ machine, sessions }: { machine: string; sessions: DebugSessions }) {
  const conn = useCheckoutHost(machine);
  // 그 머신이 창의 묶음 멤버인가. 묶음을 아직 읽지 못했으면(멤버 표가 빔) 멤버로 본다.
  const hosts = useCheckoutHosts();
  const member = useStore(hosts?.store ?? NO_DIRECTORY, (s) => {
    const members = s?.directory.members;
    return machine === LOCAL_MACHINE || !members || members.size === 0 || members.has(machine);
  });
  useEffect(
    () => sessions.followElsewhere(machine, conn.client, conn.projectId, member),
    [sessions, machine, conn.client, conn.projectId, member],
  );
  return null;
}

/**
 * 끝나지 않은 디버그 세션이 있는 다른 머신(창의 세션 · 걷힌 머신 둘 다)을 쥔다. store 를 구독해 새 머신을 먼저 잡고 빠진 머신을 뒤에
 * 놓는다 — effect 의존성으로 두면 정리(놓기)가 다른 부품의 잡기보다 먼저 돈다. 세션이 창에서 걷혀 「다른 머신」 으로 옮겨 가는 것은
 * 한 번의 `setState` 라 그 사이 머신이 목록에서 빠지지 않는다.
 */
function useHoldDebugMachines(sessions: DebugSessions) {
  const hosts = useCheckoutHosts();
  useEffect(() => {
    if (!hosts) return;
    const held = new Map<string, () => void>();
    const sync = () => {
      const { sessions: live, elsewhere } = sessions.store.getState();
      const now = new Set(
        [
          ...live.filter((s) => s.state !== "ended").map((s) => s.machine),
          ...elsewhere.map((e) => e.machine),
        ].filter((m) => m !== LOCAL_MACHINE),
      );
      for (const machine of now) if (!held.has(machine)) held.set(machine, hosts.retain(machine));
      for (const [machine, release] of held)
        if (!now.has(machine)) {
          release();
          held.delete(machine);
        }
    };
    sync();
    const off = sessions.store.subscribe(sync);
    return () => {
      off();
      for (const release of held.values()) release();
    };
  }, [hosts, sessions]);
}

/** 머신 하나의 줄 — 「<머신> 에 디버그 세션 n」(또는 「연결 끊김」) 과 [끝내기]. 아직 읽지 못했으면 그리지 않는다. */
function ElsewhereRow({ entry, sessions }: { entry: ElsewhereSessions; sessions: DebugSessions }) {
  const T = useDebugStrings();
  const notify = useNotify();
  const name = useMachineName()(entry.machine);
  if (entry.link === "reading") return null;
  const connected = entry.link === "connected";
  return (
    <span
      data-elsewhere-debug={entry.machine}
      data-link={entry.link}
      className="flex items-center gap-1"
    >
      <span>
        {connected
          ? T.elsewhere.sessions(name, entry.runIds.length)
          : T.elsewhere.disconnected(name)}
      </span>
      <button
        type="button"
        data-testid="elsewhere-debug-end"
        disabled={!connected}
        title={T.elsewhere.endTitle(name)}
        onClick={() =>
          void sessions.endElsewhere(entry.machine).catch((e: unknown) =>
            notify({
              level: "error",
              title: T.elsewhere.endFailed(name),
              body: e instanceof Error ? e.message : String(e),
            }),
          )
        }
        className="rounded-sm border border-ui-border px-1 hover:bg-ui-hover disabled:opacity-50"
      >
        {T.elsewhere.end}
      </button>
    </span>
  );
}

/** 걷힌 다른 머신 세션의 줄들. 없으면 그리지 않는다. */
export function ElsewhereDebugRows({
  sessions = windowDebug(),
  className = "",
}: {
  sessions?: DebugSessions;
  className?: string;
}) {
  const elsewhere = useStore(sessions.store, (s) => s.elsewhere);
  if (!elsewhere.some((e) => e.link !== "reading")) return null;
  return (
    <div data-testid="elsewhere-debug" className={`flex items-center gap-3 ${className}`}>
      {elsewhere.map((e) => (
        <ElsewhereRow key={e.machine} entry={e} sessions={sessions} />
      ))}
    </div>
  );
}

function ElsewhereDebugStatus() {
  return <ElsewhereDebugRows />;
}

/**
 * 프로젝트 창에 한 번 둔다 — 활성 체크아웃이 바뀌어도 다시 그리지 않는 자리(실행 · 터미널과 같은 자리). 걷힌 머신마다 그 머신 연결로
 * 따라가고 상태바에 항목을 둔다.
 */
export function ElsewhereDebugFeature({ sessions = windowDebug() }: { sessions?: DebugSessions }) {
  const machines = useStore(sessions.store, (s) => s.elsewhere.map((e) => e.machine).join("\n"));
  useHoldDebugMachines(sessions);
  useStatusBarItem({
    id: "debugElsewhere",
    ...STATUS_SLOTS.debugElsewhere,
    component: ElsewhereDebugStatus,
  });
  return (
    <>
      {machines
        .split("\n")
        .filter((m) => m !== "")
        .map((machine) => (
          <FollowMachine key={machine} machine={machine} sessions={sessions} />
        ))}
    </>
  );
}
