// 이미 붙어 있는 다른 머신의 현황(docs/design/24-ssh-commands-plan.md 「다른 머신의 요청과 실행」): 머신마다 그 머신의 Host 에 연결 하나를 열어
// `mcp.waiting` · `run.overview` 를 듣는다. 머신에 새로 붙지 않는다 — 링크가 붙어 있는 동안만 연결한다.
//
// - 이 연결이 부를 수 있는 것은 정해져 있다(src-tauri/src/ipc.rs `OVERVIEW_METHODS`). 새 탭 창만 연다.
// - 요청 id 는 머신마다, 그리고 그 머신의 Host 가 다시 뜰 때마다 1 부터 센다. 그래서 요청은 **그것이 온 연결**([`Source`])로 가린다. 답은 그
//   연결로만 보내고, 다시 붙으면 새 연결이라 앞 연결의 요청에 답하는 길이 없다.
// - 대기는 이 창이 사는 동안 듣고(mcp/waiting.tsx 와 같은 까닭), 실행은 현황이 보이는 동안만 듣는다.
// - 끊기면 요청은 빠지고, 마지막으로 받은 실행은 언제 것인지(`staleAt`)와 함께 남는다.

import {
  type McpWaiting,
  type RemoteHostList,
  RpcClient,
  type RunOverview,
} from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { useHost, useRpcQuery } from "../rpc/host";
import { connectEventInvalidation } from "../rpc/invalidation";
import { rpcQueryKey } from "../rpc/queries";
import { connectHost, type HostTarget, type TauriConnection } from "../tauri-transport";

const LOG = "[overview]";

/** 링크가 붙은 채 연결만 닫혔을 때 다시 여는 상한. 넘으면 링크의 상태가 바뀔 때까지 기다린다. */
const MAX_REOPENS = 3;

/** 요청이 온 연결. 연결마다 새 객체다. */
export interface Source {
  /** 연결마다 다르다. 요청 id 와 함께 요청 하나를 가린다. */
  readonly key: string;
  /** 다른 머신이면 그 머신 id. */
  readonly machine?: string;
  readonly client: RpcClient;
}

export interface MachineFeed {
  /** 열린 연결. 끊겼으면 없다. */
  readonly source?: Source;
  /** 링크가 이어 붙는 중이면 거짓이다 — 연결은 살아 있어도 답이 닿지 않는다. */
  readonly live: boolean;
  readonly waiting?: McpWaiting;
  readonly runs?: RunOverview;
  /** `runs` 가 끊기기 전의 것이면 끊긴 때(Unix 밀리초). */
  readonly staleAt?: number;
  /** 그 머신의 프로젝트 이름(id → 이름). */
  readonly names: ReadonlyMap<string, string>;
}

export type LinkState = "connected" | "resuming";

interface Running {
  abort: AbortController;
  connection?: TauriConnection;
  runs?: AbortController;
  reopens: number;
}

export interface LinkedMachines {
  readonly store: StoreApi<Readonly<Record<string, MachineFeed>>>;
  /** 지금 붙어 있는 머신. */
  setLinks(links: ReadonlyMap<string, LinkState>): void;
  /** 실행을 들을지. */
  collectRuns(on: boolean): void;
  start(): void;
  stop(): void;
}

let connections = 0;

export function createLinkedMachines(
  connect: (target: HostTarget) => Promise<TauriConnection> = connectHost,
): LinkedMachines {
  const store = createStore<Readonly<Record<string, MachineFeed>>>()(() => ({}));
  const running = new Map<string, Running>();
  let links: ReadonlyMap<string, LinkState> = new Map();
  let started = false;
  let collecting = false;

  const patch = (machine: string, change: Partial<MachineFeed>) =>
    store.setState((s) => ({
      ...s,
      [machine]: { live: false, names: new Map(), ...s[machine], ...change },
    }));

  /** 연결을 잃었다. 요청은 버리고, 도는 것이 있었으면 그때의 것으로 남긴다. */
  function lost(machine: string) {
    const { [machine]: feed, ...rest } = store.getState();
    // `setState` 는 받은 것을 옛것에 합친다 — 바꿔치기로 주지 않으면 뺀 머신이 그대로 남아, 끊긴 머신의 요청이 버튼을 단 채 보인다.
    store.setState(
      feed?.runs?.runs.length
        ? {
            ...rest,
            [machine]: {
              live: false,
              names: feed.names,
              runs: feed.runs,
              staleAt: feed.staleAt ?? Date.now(),
            },
          }
        : rest,
      true,
    );
  }

  function close(machine: string) {
    const run = running.get(machine);
    if (!run) return;
    running.delete(machine);
    run.abort.abort();
    run.runs?.abort();
    void run.connection?.close();
    lost(machine);
  }

  async function listen<T>(items: AsyncIterable<T>, signal: AbortSignal, take: (item: T) => void) {
    try {
      for await (const item of items) {
        if (signal.aborted) return;
        take(item);
      }
    } catch (error) {
      if (!signal.aborted) console.warn(LOG, "a stream of another machine stopped", error);
    }
  }

  /** 모르는 프로젝트가 나오면 이름을 다시 읽는다. */
  function learnNames(machine: string, run: Running, ids: (string | null)[]) {
    const feed = store.getState()[machine];
    if (!feed?.source || ids.every((id) => id === null || feed.names.has(id))) return;
    feed.source.client
      .call("project.list", null)
      .then((projects) => {
        if (run.abort.signal.aborted) return;
        patch(machine, { names: new Map(projects.map((p) => [p.id, p.name])) });
      })
      .catch((error: unknown) => console.warn(LOG, "could not read the projects", machine, error));
  }

  function listenRuns(machine: string, run: Running) {
    const client = store.getState()[machine]?.source?.client;
    if (!client || !collecting || run.runs) return;
    const abort = new AbortController();
    run.runs = abort;
    void listen(
      client.stream("run.overview", null, { signal: abort.signal }),
      abort.signal,
      (runs) => {
        patch(machine, { runs, staleAt: undefined });
        learnNames(
          machine,
          run,
          runs.runs.map((r) => r.projectId),
        );
      },
    );
  }

  async function open(machine: string, reopens = 0) {
    const run: Running = { abort: new AbortController(), reopens };
    running.set(machine, run);
    try {
      const connection = await connect({ hostId: machine });
      if (run.abort.signal.aborted) {
        void connection.close();
        return;
      }
      run.connection = connection;
      const client = new RpcClient(connection.transport);
      connection.transport.onClose?.(() => {
        if (running.get(machine) !== run) return;
        close(machine);
        if (links.get(machine) !== "connected") return;
        if (run.reopens < MAX_REOPENS) void open(machine, run.reopens + 1);
        else console.warn(LOG, "the connection keeps closing; waiting for the link", machine);
      });
      patch(machine, {
        source: { key: `${machine}#${++connections}`, machine, client },
        live: links.get(machine) === "connected",
        waiting: undefined,
      });
      void listen(
        client.stream("mcp.waiting", null, { signal: run.abort.signal }),
        run.abort.signal,
        (waiting) => {
          patch(machine, { waiting });
          learnNames(
            machine,
            run,
            (waiting.requests ?? []).map((r) => r.projectId),
          );
        },
      );
      listenRuns(machine, run);
    } catch (error) {
      if (running.get(machine) === run) running.delete(machine);
      console.warn(LOG, "could not read another machine", machine, error);
    }
  }

  function sync() {
    if (!started) return;
    for (const machine of running.keys()) if (!links.has(machine)) close(machine);
    for (const [machine, state] of links) {
      const feed = store.getState()[machine];
      if (!running.has(machine)) {
        if (state === "connected") void open(machine);
      } else if (feed?.source && feed.live !== (state === "connected"))
        patch(machine, { live: state === "connected" });
    }
  }

  return {
    store,
    setLinks(next) {
      links = next;
      sync();
    },
    collectRuns(on) {
      collecting = on;
      for (const [machine, run] of running) {
        if (on) listenRuns(machine, run);
        else {
          run.runs?.abort();
          run.runs = undefined;
        }
      }
    },
    start() {
      started = true;
      sync();
    },
    stop() {
      started = false;
      for (const machine of running.keys()) close(machine);
      store.setState({}, true);
    },
  };
}

/** 링크가 붙어 있는 머신. */
export function linksOf(list: RemoteHostList | undefined): Map<string, LinkState> {
  const out = new Map<string, LinkState>();
  for (const { status } of list?.hosts ?? [])
    if (status.state === "connected" || status.state === "resuming")
      out.set(status.machine, status.state);
  return out;
}

/** 붙어 있는 다른 머신들의 현황. `runs` 인 동안만 실행을 듣는다. */
export function useLinkedMachines(runs: boolean): Readonly<Record<string, MachineFeed>> {
  const { client, key } = useHost();
  const queries = useQueryClient();
  const [machines] = useState(() => createLinkedMachines());
  const { data } = useRpcQuery("remote.hosts.list", null);
  const links = useMemo(() => linksOf(data), [data]);
  // `remote.status` 는 owner 만의 토픽이라 창의 묶음 구독(rpc/host.tsx)에 넣지 않고 따로 연다.
  useEffect(() => {
    if (!client) return;
    const invalidation = connectEventInvalidation(client, queries, null, [
      { topic: "remote.status", keys: [rpcQueryKey(key, "remote.hosts.list")] },
    ]);
    return () => invalidation.dispose();
  }, [client, key, queries]);
  useEffect(() => {
    machines.start();
    return () => machines.stop();
  }, [machines]);
  useEffect(() => machines.setLinks(links), [machines, links]);
  useEffect(() => machines.collectRuns(runs), [machines, runs]);
  return useStore(machines.store);
}
