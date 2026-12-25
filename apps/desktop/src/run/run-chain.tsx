// 사슬(`before` · 복합 구성 — 17-m6-plan M6-21, 규칙은 crates/pw-run/src/runs/chain.rs)의 진행을 보인다. 각 단계의 실행은
// `run.started` 로 탭이 생기므로, 여기서는 사슬이 **어느 단계에서 왜 멈췄는지**(프로젝트 이벤트 `run.chain`)와 **무엇을 기다리는지**만
// 보인다. 사람이 띄운 사슬이든 에이전트가 띄운 사슬이든 같다 — 남은 단계가 돌지 않았다는 것을 사람이 알아야 한다.
//
// 서버(준비 조건이 있는 구성)가 중지하지 않았는데 끝난 것도 여기서 알린다(22-run-history-plan 「준비 조건」). 저절로 다시 띄우지 않으므로
// 알림의 「다시 실행」 이 그 자리다.

import type { EventMessage, RunChainEvent, RunInfo } from "@pitwall/rpc-client";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { useNotify } from "../notifications/notifications";
import { errorText, windowRunConfigs } from "./run-configs";
import { isLive, type RunClient, type RunTabs, TOPIC_EXITED } from "./run-tabs";
import { useRunStrings } from "./strings";

/** `pw_run::runs::chain::TOPIC_CHAIN`. */
export const TOPIC_CHAIN = "run.chain";

/** 실패 · 멈춤으로 끝난 사슬의 알림 글. 진행 중 · 다 띄운 사슬은 `undefined`. */
export function chainNotice(
  event: RunChainEvent,
  T: ReturnType<typeof useRunStrings>["chain"],
): { level: "error" | "info"; title: string } | undefined {
  const step = event.step ?? event.config;
  if (event.state === "failed")
    return { level: "error", title: T.failed(event.config, step, event.message ?? "") };
  if (event.state === "stopped") return { level: "info", title: T.stopped(event.config, step) };
  return undefined;
}

interface Waiting {
  machine: string;
  event: RunChainEvent;
}

/** 지금 서버의 준비를 기다리는 사슬들(사슬 id → 것). */
const waitingStore = createStore<{ chains: Readonly<Record<string, Waiting>> }>()(() => ({
  chains: {},
}));

function setWaiting(event: RunChainEvent, machine: string) {
  const { [event.chainId]: _, ...rest } = waitingStore.getState().chains;
  const waits = event.state === "running" && (event.waitingFor ?? []).length > 0;
  waitingStore.setState({
    chains: waits ? { ...rest, [event.chainId]: { machine, event } } : rest,
  });
}

/** 그 머신의 소식을 더는 듣지 않는다 — 언제 끝났는지 알 수 없는 줄을 남기지 않는다. */
function forgetWaiting(machine: string) {
  const { chains } = waitingStore.getState();
  waitingStore.setState({
    chains: Object.fromEntries(Object.entries(chains).filter(([, w]) => w.machine !== machine)),
  });
}

/** 사슬이 서버를 기다리는 동안의 한 줄 — 아직 뜨지 않은 구성은 탭이 없어, 이것이 없으면 아무 일도 없는 것으로 보인다. */
export function RunWaiting({ tabs }: { tabs: RunTabs }) {
  const T = useRunStrings().ready;
  const chains = useStore(waitingStore, (s) => s.chains);
  const open = useStore(tabs.store, (s) => s.tabs);
  const configs = useStore(windowRunConfigs().store, (s) => s.list?.configs);
  return Object.values(chains).map(({ machine, event }) => {
    // 이미 준비됐거나 끝난 서버는 기다리는 것이 아니다 — 사슬의 다음 소식을 놓쳤어도 줄이 남지 않게.
    const run = open.find(
      (t) =>
        t.machine === machine &&
        event.waitingFor?.includes(t.run.runId) &&
        isLive(t.run) &&
        t.run.ready?.state === "waiting",
    )?.run;
    if (!run) return null;
    const name = configs?.find((c) => c.id === event.config)?.config.name || event.config;
    return (
      <p
        key={event.chainId}
        role="status"
        data-testid="run-waiting"
        className="flex flex-none items-center gap-1.5 border-b border-ui-border px-2 py-1"
      >
        <LoaderCircle size={12} aria-hidden className="motion-safe:animate-spin" />
        {T.strip(run.name, name)}
        <span className="text-ui-muted-foreground">
          {run.ready?.port != null ? T.port(run.ready.port) : T.log}
        </span>
      </p>
    );
  });
}

/** 이 창의 프로젝트 사슬 · 서버를 듣고, 멈춘 사슬과 저절로 끝난 서버를 알린다. */
export function RunChainNotices({
  client,
  projectId,
  machine,
  tabs,
}: {
  client: RunClient;
  projectId: string;
  machine: string;
  tabs: RunTabs;
}) {
  const T = useRunStrings();
  const notify = useNotify();
  // 글 · 알림 함수가 그릴 때마다 바뀌어도 다시 구독하지 않는다.
  const latest = useRef({ T, notify });
  latest.current = { T, notify };
  useEffect(() => {
    let closed = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    const onExited = (run: RunInfo) => {
      if (!run.unexpectedExit) return;
      // 사슬이 기다리던 서버면 사슬의 알림이 곧 그 까닭을 말한다 — 같은 일을 두 번 알리지 않는다.
      const { chains } = waitingStore.getState();
      if (Object.values(chains).some((w) => w.event.waitingFor?.includes(run.runId))) return;
      const { T, notify } = latest.current;
      notify({
        level: "error",
        title: T.ready.unexpectedTitle(run.name),
        ...(run.exit && { body: T.exit(run.exit) }),
        action: {
          label: T.toolbar.rerun,
          run: () =>
            void tabs.restartRun(run, machine).catch((e: unknown) => {
              const { T, notify } = latest.current;
              notify({ level: "error", title: T.rerunFailed, body: errorText(e) });
            }),
        },
      });
    };
    const onEvent = (event: EventMessage) => {
      if (closed) return;
      if (event.topic === TOPIC_EXITED) return onExited(event.payload as unknown as RunInfo);
      if (event.topic !== TOPIC_CHAIN) return;
      const chain = event.payload as unknown as RunChainEvent;
      setWaiting(chain, machine);
      const notice = chainNotice(chain, latest.current.T.chain);
      if (notice) latest.current.notify(notice);
    };
    void client
      .subscribe({ projectId, topics: [TOPIC_CHAIN, TOPIC_EXITED] }, onEvent, () => {
        // 사슬 소식 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17). 다시 읽을 목록이 없어 그 사실만 알린다.
        if (!closed)
          latest.current.notify({
            level: "warning",
            title: latest.current.T.chain.eventDropped,
          });
      })
      .then((s) => {
        unsubscribe = () => s.unsubscribe();
        if (closed) void s.unsubscribe().catch(() => {});
      })
      .catch((e: unknown) => console.warn("[run] could not follow chain events", e));
    return () => {
      closed = true;
      forgetWaiting(machine);
      void unsubscribe?.().catch(() => {});
    };
  }, [client, projectId, machine, tabs]);
  return null;
}
