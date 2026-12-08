// 창의 체크아웃별 연결(18-m7-plan M7-11 ① — 「공유 부품의 주인」 표의 `useCheckoutHost`). 묶음 창은 머신마다 연결을 하나씩 둔다:
//
// - **이 머신**은 창의 연결 그대로다(`HostProvider` 가 연 프로젝트 연결 — 프로젝트 상태 · 이 머신의 기능).
// - **다른 머신**은 그 머신의 묶음 멤버로 연 연결이다(`{ member: { host: 머신 id, project: 그 머신의 프로젝트 id } }` — Rust 가 그 창의
//   묶음 멤버인지 보고 그 머신 프로젝트의 `Project` 범위로 연다, src-tauri/src/ipc.rs `window_admits`). git 쓰기 · 파일 쓰기가 그
//   머신의 `scope_may_write` 를 지난다.
// - **연결은 쓰는 머신만 연다**(08 「창과 활성 체크아웃」, D56): 활성 체크아웃의 머신과 탭이 열린 머신. 쓰는 동안(`retain`) 공급자가
//   **따로 연 로컬 Host 범위 연결**(`{ hostId: "local" }` — 창의 연결은 프로젝트 범위라 `remote.*` 를 받지 못한다)로 `remote.connect`
//   스트림을 열어 링크를 쥔다 — `remote.*` 는 Host 범위 연결만 받으므로(M7-08) 프로젝트
//   연결로 넓히지 않고 창이 Host 연결을 따로 연다(M7-08 리뷰 R6, 메인 판정). 스트림이 「붙음」 을 알리면 멤버 연결을 열고, 끊기면
//   닫는다. 아무도 쓰지 않으면 스트림을 닫는다 — 그 머신을 쓰는 것이 모두 닫히면 Host 가 링크를 닫는다.
// - 머신의 호스트 이름(`remote.connect` 의 `name`)과 별명은 `remote.hosts.list` 의 기억한 머신 id 로 찾는다. 모르면 스트림 없이
//   멤버 연결만 연다(이미 붙은 링크).
// - **지켜보기**(`watch` — 18-m7-plan M7-27): 링크를 쥐지 않고, 그 머신 링크가 **이미 붙어 있는 동안만** 멤버 연결을 연다(다른 누가 —
//   에이전트 세션 · 다른 창 — 붙여 둔 링크). 붙음은 `remote.hosts.list` 의 상태(`connected` · `resuming` 의 머신 id)로 보고,
//   `remote.status` 이벤트에 다시 읽는다. 창이 묶음의 다른 머신 멤버마다 `git.prompts` 를 듣는 데 쓴다 — 쓰지 않는 머신의 링크를
//   열지 않는다(D56). 같은 머신을 쓰는(`retain`) 쪽이 있으면 그 연결을 같이 본다.

import type { ProjectBundle, RemoteHostList, RemoteStatus } from "@pitwall/rpc-client";
import { RpcClient } from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { useActiveMachine } from "../open-with/active-worktree";
import {
  type HostConnection,
  HostConnectionProvider,
  useHost,
  useOptionalHost,
  useRpcQueryOn,
} from "../rpc/host";
import { connectEventInvalidation } from "../rpc/invalidation";
import { hostKey, rpcQueryKey } from "../rpc/queries";
import { connectHost, type HostTarget, type TauriConnection } from "../tauri-transport";
import { LOCAL_MACHINE } from "./checkout";

const LOG = "[checkout]";

/**
 * 링크가 붙어 있는 채 닫힌 멤버 연결을 곧바로 다시 여는 상한(링크가 「붙음」 을 새로 알릴 때마다 다시 센다). 여는 족족 닫히는 연결에
 * 끝없이 다시 열지 않게 한다 — 넘으면 링크의 다음 상태 · 묶음 변경 · 다시 쓰기를 기다린다.
 */
const MAX_REOPENS = 3;

/** 머신 하나의 연결. 다른 머신이 아직 붙지 않았으면 `client` 가 없다. */
export interface CheckoutConnection extends HostConnection {
  machine: string;
  /** 그 머신 레지스트리의 프로젝트 id. 묶음을 아직 읽지 못했으면 없다. */
  projectId: string | undefined;
  /** 다른 머신의 링크 상태(`remote.connect`). 이 머신 · 모르면 없다. */
  status?: RemoteStatus;
}

/** 묶음 창이 아는 머신들 — 묶음의 멤버(머신 → 프로젝트 id)와 호스트 이름(머신 → `remote.*` 의 이름). */
export interface CheckoutDirectory {
  members: ReadonlyMap<string, string>;
  hostNames: ReadonlyMap<string, string>;
  /** 링크가 지금 붙어 있는 머신(`remote.hosts.list` 의 `connected` · `resuming`) — 누가 쥐었든. 지켜보기(`watch`)가 본다. */
  linked: ReadonlySet<string>;
}

/** 창 id(`?project=` — 로컬 프로젝트 id 또는 묶음 id)의 묶음. */
export function windowBundle(
  bundles: readonly ProjectBundle[] | undefined,
  windowId: string | undefined,
): ProjectBundle | undefined {
  if (windowId === undefined) return undefined;
  return bundles?.find(
    (b) =>
      b.id === windowId ||
      b.members.some((m) => m.machine === LOCAL_MACHINE && m.projectId === windowId),
  );
}

/** 머신 id → 호스트 이름(별명). 한 머신을 두 이름이 기억하면 앞의 것(M7-08 이 둘째 이름의 연결을 거절한다). */
export function hostNamesOf(list: RemoteHostList | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const h of list?.hosts ?? [])
    if (h.machine && !out.has(h.machine)) out.set(h.machine, h.name);
  return out;
}

/** 링크가 지금 붙어 있는 머신 id(`connected` · `resuming` — 이어 붙는 동안도 채널은 산다). */
export function linkedOf(list: RemoteHostList | undefined): Set<string> {
  const out = new Set<string>();
  for (const h of list?.hosts ?? [])
    if (h.status.state === "connected" || h.status.state === "resuming") out.add(h.status.machine);
  return out;
}

interface Running {
  abort: AbortController;
  member?: TauriConnection;
  /** 열린 멤버 연결의 그 머신 프로젝트 id. 묶음의 멤버가 바뀌면 옛 id 로 연 연결을 닫고 새로 연다. */
  project?: string;
  /** 멤버 연결을 여는 중(두 번 열지 않게). */
  opening?: boolean;
  /** 링크가 붙은 채 닫힌 멤버 연결을 다시 연 수. 링크가 「붙음」 을 새로 알리거나 묶음이 바뀌면 0 으로 돌아간다. */
  reopens: number;
  /** `retain` 의 붙기(링크를 쥐는 스트림이 돈다)인가. 아니면 지켜보기만 — 링크를 쥐지 않는다. */
  held: boolean;
  /** 링크를 쥐는 `remote.connect` 스트림. 쥐기를 놓을 때 이것만 끊고 멤버 연결은 지켜보기로 넘길 수 있다. */
  stream?: AbortController;
}

interface Remote {
  users: number;
  /** 지켜보는 수(`watch`). */
  watchers: number;
  /** 지금 도는 붙기(스트림 · 멤버 연결). 없으면 멈춤. */
  running?: Running;
  client?: RpcClient;
  status?: RemoteStatus;
}

interface State {
  local: HostConnection | undefined;
  /** 공급자가 따로 연 로컬 Host 범위 연결 — `remote.connect` · `remote.hosts.list` 를 부른다. */
  link: RpcClient | undefined;
  directory: CheckoutDirectory;
  remote: Readonly<Record<string, Readonly<Omit<Remote, "running">>>>;
}

export interface CheckoutHosts {
  readonly store: StoreApi<State>;
  setLocal(local: HostConnection): void;
  setLink(link: RpcClient | undefined): void;
  setDirectory(directory: CheckoutDirectory): void;
  /** 그 머신을 쓰기 시작한다(연결을 연다). 돌려준 함수로 놓는다 — 마지막으로 놓으면 닫는다. */
  retain(machine: string): () => void;
  /**
   * 그 머신을 지켜본다(머리 주석 「지켜보기」): 링크를 쥐지 않고, 링크가 이미 붙어 있는 동안만 멤버 연결을 연다. 돌려준 함수로 놓는다.
   */
  watch(machine: string): () => void;
  /** 그 머신의 지금 연결. */
  connection(machine: string): CheckoutConnection;
  /**
   * 그 머신의 클라이언트와 프로젝트 id — 붙을 때까지 `waitMs` 기다린다(문서 읽기 · 쓰기). 넘으면 거절한다. 부르는 쪽이 그 머신을
   * `retain` 하고 있어야 붙는다.
   */
  client(machine: string, waitMs?: number): Promise<{ client: RpcClient; projectId: string }>;
  /** 창이 사는 동안의 짝(StrictMode): 멈추면 모든 붙기를 닫고, 다시 시작하면 쓰던 머신을 다시 붙인다. */
  start(): void;
  stop(): void;
}

export const CLIENT_WAIT_MS = 30_000;

export function createCheckoutHosts(
  connect: (target: HostTarget) => Promise<TauriConnection> = connectHost,
): CheckoutHosts {
  const remotes = new Map<string, Remote>();
  let started = false;
  const store = createStore<State>()(() => ({
    local: undefined,
    link: undefined,
    directory: { members: new Map(), hostNames: new Map(), linked: new Set() },
    remote: {},
  }));

  function publish() {
    const remote: Record<string, Omit<Remote, "running">> = {};
    for (const [machine, r] of remotes)
      remote[machine] = {
        users: r.users,
        watchers: r.watchers,
        client: r.client,
        status: r.status,
      };
    store.setState({ remote });
  }

  function memberTarget(machine: string): Extract<HostTarget, { member: unknown }> | undefined {
    const project = store.getState().directory.members.get(machine);
    return project === undefined ? undefined : { member: { host: machine, project } };
  }

  function closeMember(r: Remote) {
    const member = r.running?.member;
    if (r.running) r.running.member = undefined;
    r.client = undefined;
    if (member) void member.close();
  }

  async function openMember(machine: string, r: Remote, run: Running) {
    const target = memberTarget(machine);
    if (!target || run.member || run.opening || run.abort.signal.aborted) return;
    run.opening = true;
    let opened = false;
    let failed = false;
    try {
      const conn = await connect(target);
      if (run.abort.signal.aborted || r.running !== run) {
        void conn.close();
        return;
      }
      run.member = conn;
      run.project = target.member.project;
      r.client = new RpcClient(conn.transport);
      conn.transport.onClose?.(() => {
        if (run.member !== conn) return;
        run.member = undefined;
        r.client = undefined;
        publish();
        reopen(machine, r, run);
      });
      opened = true;
      publish();
    } catch (e) {
      failed = true;
      console.warn(LOG, "could not open the checkout connection", machine, e);
    } finally {
      run.opening = false;
    }
    // 여는 동안 묶음의 그 머신 프로젝트가 바뀌었으면 맞춘다: 열렸으면 옛 id 로 연 연결을 바꾸고, 실패했으면 새 id 로 다시 연다 —
    // 그동안의 `sync` 는 `opening` 에 막혀 버려졌다(리뷰 R-2). 같은 id 로 실패했으면 다음 사건까지 기다린다(끝없이 다시 열지 않게).
    if (opened || (failed && memberTarget(machine)?.member.project !== target.member.project))
      sync(machine, r, run);
  }

  /**
   * 멤버 연결을 지금 묶음 · 링크에 맞춘다(V1 실기 2회차 F-1): 링크가 붙어 있는데 멤버 연결이 없으면 연다 — 열기가 실패했거나 닫힌 뒤
   * 링크가 「붙음」 을 다시 알리지 않으면 창을 다시 열 때까지 그 머신 기능이 「연결 중…」 에 남았다. 묶음의 그 머신 프로젝트가 바뀌었으면
   * 옛 id 로 연 연결을 닫고 새로 연다. 링크를 쥐는 스트림이 돌면 그 스트림이 「붙음」 을 알린 동안만 연다.
   */
  function sync(machine: string, r: Remote, run: Running) {
    const target = memberTarget(machine);
    if (!target || r.running !== run || run.abort.signal.aborted) return;
    if (run.member && run.project !== target.member.project) {
      closeMember(r);
      // 닫힌 클라이언트를 store 에 남기지 않는다 — 새로 열기가 실패하면 다음 사건까지 그대로였다(리뷰 S-1).
      publish();
    }
    if (run.stream && r.status?.state !== "connected") return;
    void openMember(machine, r, run);
  }

  /** 링크가 붙은 채 멤버 연결만 닫혔다 — 상한(`MAX_REOPENS`)까지 다시 연다. 링크가 떨어진 것이면 스트림의 상태가 다시 붙인다. */
  function reopen(machine: string, r: Remote, run: Running) {
    if (r.running !== run || run.abort.signal.aborted) return;
    if (!run.held && !store.getState().directory.linked.has(machine)) return;
    if (run.reopens >= MAX_REOPENS) {
      console.warn(LOG, "the checkout connection keeps closing; waiting for the link", machine);
      return;
    }
    run.reopens++;
    sync(machine, r, run);
  }

  /**
   * 그 머신의 붙기를 지금 쓰임에 맞춘다(로컬 연결 · 묶음을 읽은 뒤에). 쓰는(`retain`) 쪽이 있으면 링크를 쥐는 스트림을 돌린다 —
   * 지켜보기로 이미 연 멤버 연결은 그대로 둔다. 지켜보기만 있으면 링크가 붙어 있는 동안만 멤버 연결을 두고, 떨어지면 닫는다.
   */
  function run(machine: string) {
    const r = remotes.get(machine);
    if (!r || !started || !memberTarget(machine)) return;
    if (r.users === 0) {
      if (r.watchers === 0) return;
      if (!store.getState().directory.linked.has(machine)) {
        if (r.running) halt(r);
        return;
      }
      r.running ??= { abort: new AbortController(), held: false, reopens: 0 };
      if (!r.running.held) sync(machine, r, r.running);
      return;
    }
    const local = store.getState().link;
    if (!local) return;
    if (r.running?.held) {
      sync(machine, r, r.running);
      return;
    }
    const running: Running = r.running ?? {
      abort: new AbortController(),
      held: true,
      reopens: 0,
    };
    running.held = true;
    r.running = running;
    const name = store.getState().directory.hostNames.get(machine);
    if (name === undefined) {
      void openMember(machine, r, running);
      return;
    }
    const stream = new AbortController();
    running.stream = stream;
    void (async () => {
      try {
        for await (const status of local.stream(
          "remote.connect",
          { name },
          { signal: stream.signal },
        )) {
          if (stream.signal.aborted) return;
          r.status = status;
          if (status.state === "connected") {
            running.reopens = 0;
            sync(machine, r, running);
          }
          // 링크가 이어 붙는 동안(`resuming` — M7-09 ①)은 멤버 연결을 그대로 둔다: 채널 · 스트림은 링크가 이어 붙이면 그대로 산다.
          // 그 밖(`reconnecting` 은 링크가 이미 닫혀 새로 붙기를 기다리는 백오프다 · 끊김 · 다른 머신)은 닫는다 — 다시 붙으면 새
          // 연결을 열고 실행 · 터미널은 `since` 로 이어 받는다(18-m7-plan M7-14 ⑤, 메인 판정 2026-11-23).
          else if (status.state !== "resuming") closeMember(r);
          publish();
        }
      } catch (e) {
        if (!stream.signal.aborted) console.warn(LOG, "the link stream ended", machine, e);
      }
    })();
  }

  function halt(r: Remote) {
    r.running?.stream?.abort();
    r.running?.abort.abort();
    closeMember(r);
    r.running = undefined;
    r.status = undefined;
  }

  function refresh() {
    for (const machine of remotes.keys()) run(machine);
    publish();
  }

  const hosts: CheckoutHosts = {
    store,
    setLocal(local) {
      store.setState({ local });
      refresh();
    },
    setLink(link) {
      // 연결이 바뀌면(닫힘 · 다시 열림) 그 연결로 연 스트림은 끝났다 — 쓰던 머신을 새 연결로 다시 붙인다.
      for (const r of remotes.values()) halt(r);
      store.setState({ link });
      refresh();
    },
    setDirectory(directory) {
      store.setState({ directory });
      for (const r of remotes.values()) if (r.running) r.running.reopens = 0;
      refresh();
    },
    retain(machine) {
      if (machine === LOCAL_MACHINE) return () => {};
      const r = remotes.get(machine) ?? { users: 0, watchers: 0 };
      remotes.set(machine, r);
      r.users++;
      run(machine);
      publish();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        r.users--;
        if (r.users === 0) {
          const watched =
            r.watchers > 0 && r.running && store.getState().directory.linked.has(machine);
          if (watched && r.running) {
            // 링크(스트림)만 놓는다 — 멤버 연결은 닫지 않고 지켜보기로 넘긴다. 닫았다 다시 열면 그 틈에 온 질문이 듣는 창 없이
            // 2006 으로 끝난다(M7-27 리뷰 P3). 링크가 이로써 닫히면 멤버 연결의 닫힘 · `linked` 가 지켜보기를 걷는다.
            r.running.stream?.abort();
            r.running.stream = undefined;
            r.running.held = false;
            r.status = undefined;
            run(machine);
          } else {
            halt(r);
            if (r.watchers === 0) remotes.delete(machine);
          }
        }
        publish();
      };
    },
    watch(machine) {
      if (machine === LOCAL_MACHINE) return () => {};
      const r = remotes.get(machine) ?? { users: 0, watchers: 0 };
      remotes.set(machine, r);
      r.watchers++;
      run(machine);
      publish();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        r.watchers--;
        if (r.users === 0 && r.watchers === 0) {
          halt(r);
          remotes.delete(machine);
        }
        publish();
      };
    },
    connection(machine) {
      const { local, directory, remote } = store.getState();
      if (machine === LOCAL_MACHINE) {
        const own = local ?? { target: { hostId: LOCAL_MACHINE }, key: "", client: undefined };
        // 창 연결의 대상 id 는 로컬 프로젝트 id 이거나 묶음 id 다 — 묶음 id 는 이 머신의 프로젝트가 아니다(원격만인 묶음 창 —
        // 이 머신 기능 · 승인 듣기가 그 id 로 돌지 않게, M7-11b 리베이스).
        const ownId = "projectId" in own.target ? own.target.projectId : undefined;
        const projectId =
          directory.members.get(LOCAL_MACHINE) ??
          (ownId !== undefined && !isBundleRowId(ownId) ? ownId : undefined);
        return { ...own, machine, projectId };
      }
      const project = directory.members.get(machine);
      const target: HostTarget =
        project === undefined ? { hostId: machine } : { member: { host: machine, project } };
      const r = remote[machine];
      return {
        target,
        key: hostKey(target),
        client: r?.client,
        machine,
        projectId: project,
        status: r?.status,
      };
    },
    client(machine, waitMs = CLIENT_WAIT_MS) {
      const ready = () => {
        const c = hosts.connection(machine);
        return c.client && c.projectId !== undefined
          ? { client: c.client, projectId: c.projectId }
          : undefined;
      };
      const now = ready();
      if (now) return Promise.resolve(now);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error(`the machine ${machine} is not connected`));
        }, waitMs);
        const off = store.subscribe(() => {
          const got = ready();
          if (!got) return;
          clearTimeout(timer);
          off();
          resolve(got);
        });
      });
    },
    start() {
      started = true;
      refresh();
    },
    stop() {
      started = false;
      for (const r of remotes.values()) halt(r);
      publish();
    },
  };
  return hosts;
}

const CheckoutHostsContext = createContext<CheckoutHosts | undefined>(undefined);
const WindowBundleContext = createContext<
  | {
      bundle: ProjectBundle | undefined;
      settled: boolean;
      /** 묶음 목록 전부(읽기 전이면 없다) — 창의 묶음이 사라졌을 때 옛 로컬 멤버가 든 묶음을 찾는다(layout/bundle-change.tsx). */
      bundles: readonly ProjectBundle[] | undefined;
    }
  | undefined
>(undefined);

/** 창 묶음 공급자의 묶음 목록. 공급자 밖이거나 읽기 전이면 없다. */
export function useWindowBundles(): readonly ProjectBundle[] | undefined {
  return useContext(WindowBundleContext)?.bundles;
}

/** 행 있는 묶음 id(`b-…` — pw_core `registry::bundle::BUNDLE_ID_PREFIX`)인가. 아니면 로컬 프로젝트 id 다. */
export function isBundleRowId(id: string): boolean {
  return id.startsWith("b-");
}

/** 이 창이 보는 묶음(18-m7-plan M7-11b). */
export interface WindowProject {
  /** 창 쿼리의 id — 로컬 프로젝트 id 또는 묶음 id. 창 상태(`project.state.*`)는 이 id 로 읽고 쓴다. */
  windowId: string | undefined;
  /** 창 id 가 행 있는 묶음 id 인가(`project-b-…` 창). */
  bundleWindow: boolean;
  /** 그 묶음. 묶음 목록을 아직 읽지 못했으면 없다. */
  bundle: ProjectBundle | undefined;
  /** 묶음 창의 묶음 목록을 읽었는가(실패도). 로컬 프로젝트 id 창은 늘 참 — 기다릴 것이 없다. */
  settled: boolean;
  /**
   * 이 창의 **이 머신 프로젝트 id** — 로컬 프로젝트 id 창이면 그 id, 묶음 창이면 그 묶음의 로컬 멤버. 원격만인 묶음이거나 아직 모르면
   * 없다. 이 머신의 기능(신뢰 · 작업 · 실행 · 문서 · 언어 서버)은 이 id 로 돈다 — 묶음 id 는 Host 가 아는 프로젝트가 아니다.
   */
  localProject: string | undefined;
}

/** 창의 묶음 목록을 읽었는가(실패도). 체크아웃 공급자 밖이면 참 — 기다릴 것이 없다. */
export function useWindowBundlesSettled(): boolean {
  return useContext(WindowBundleContext)?.settled ?? true;
}

/** 창 id 의 묶음. 체크아웃 공급자 밖(부품 시험 · 다른 창)이면 묶음 없이 창 id 를 로컬 프로젝트로 본다. */
export function useWindowProject(windowId: string | undefined): WindowProject {
  const known = useContext(WindowBundleContext);
  const bundleWindow = windowId !== undefined && isBundleRowId(windowId);
  const bundle = known?.bundle;
  return {
    windowId,
    bundleWindow,
    bundle,
    settled: !bundleWindow || (known?.settled ?? true),
    localProject: bundleWindow
      ? bundle?.members.find((m) => m.machine === LOCAL_MACHINE)?.projectId
      : windowId,
  };
}
const LinkHostContext = createContext<HostConnection | undefined>(undefined);

const HOST_SCOPE: HostTarget = { hostId: LOCAL_MACHINE };

/**
 * 이 머신 Host 의 **Host 범위** 연결을 창이 사는 동안 연다(M7-11 리뷰 B1 — `remote.*` 는 Host 범위만 받는다, M7-08). 닫히면 없앤다.
 * StrictMode 의 붙였다 떼기는 열기 · 닫기의 짝이다. **닫힌 뒤 다시 열지 않는다** — 이 머신 Host 와의 IPC 연결이 닫히는 것은 창 ·
 * 페이지가 사라질 때뿐이라(src-tauri/src/ipc.rs) 다시 열 자리가 없다. 다른 길로 닫히면 다른 머신은 창을 다시 열 때까지 붙지 않는다.
 */
function useHostScopeConnection(
  connect: (target: HostTarget) => Promise<TauriConnection>,
): HostConnection {
  const [client, setClient] = useState<RpcClient>();
  useEffect(() => {
    let disposed = false;
    let close: (() => void) | undefined;
    connect(HOST_SCOPE)
      .then((conn) => {
        const opened = new RpcClient(conn.transport);
        close = () => {
          opened.close();
          void conn.close();
        };
        if (disposed) return close();
        conn.transport.onClose?.(() => !disposed && setClient(undefined));
        setClient(opened);
      })
      .catch((e: unknown) => console.warn(LOG, "could not open the host connection", e));
    return () => {
      disposed = true;
      close?.();
      setClient(undefined);
    };
  }, [connect]);
  return useMemo(
    () => ({ target: HOST_SCOPE, key: `link:${hostKey(HOST_SCOPE)}`, client }),
    [client],
  );
}

/** 창의 로컬 **Host 범위** 연결(`remote.*` 를 부른다). 체크아웃 공급자 밖이면 `useLocalHost`(웰컴 · 설정 창은 Host 범위다). */
export function useLinkHost(): HostConnection {
  const own = useContext(LinkHostContext);
  const local = useLocalHost();
  return own ?? local;
}
const LocalHostContext = createContext<HostConnection | undefined>(undefined);

/**
 * 창의 체크아웃별 연결을 둔다. `windowId` 는 창 쿼리의 id(로컬 프로젝트 id 또는 묶음 id). 창의 연결(`HostProvider`) 안에 둔다 — 그
 * 연결이 이 머신의 연결이고 `remote.connect` 를 부르는 Host 범위 연결이다. `connect` 는 시험이 가짜를 넘긴다.
 */
export function CheckoutHostsProvider({
  windowId,
  connect,
  children,
}: {
  windowId: string | undefined;
  connect?: (target: HostTarget) => Promise<TauriConnection>;
  children: ReactNode;
}) {
  const local = useHost();
  const [hosts] = useState(() => createCheckoutHosts(connect));
  const link = useHostScopeConnection(connect ?? connectHost);
  const bundles = useRpcQueryOn(local, "bundle.list", null, { retry: false });
  const names = useRpcQueryOn(link, "remote.hosts.list", null, { retry: false });
  const bundle = windowBundle(bundles.data, windowId);
  const queryClient = useQueryClient();
  // 링크 상태가 바뀌면 호스트 목록(붙음 — 지켜보기)을 다시 읽는다. `remote.status` 는 owner 만의 토픽이라 Host 범위 연결로 듣는다.
  useEffect(() => {
    if (!link.client) return;
    const invalidation = connectEventInvalidation(link.client, queryClient, null, [
      { topic: "remote.status", keys: [rpcQueryKey(link.key, "remote.hosts.list")] },
    ]);
    return () => invalidation.dispose();
  }, [link.client, link.key, queryClient]);
  useEffect(() => {
    hosts.start();
    return () => hosts.stop();
  }, [hosts]);
  useEffect(() => hosts.setLocal(local), [hosts, local]);
  useEffect(() => hosts.setLink(link.client), [hosts, link.client]);
  useEffect(() => {
    hosts.setDirectory({
      members: new Map(bundle?.members.map((m) => [m.machine, m.projectId])),
      hostNames: hostNamesOf(names.data),
      linked: linkedOf(names.data),
    });
  }, [hosts, bundle, names.data]);
  const settled = bundles.data !== undefined || bundles.error != null;
  const windowBundleValue = useMemo(
    () => ({ bundle, settled, bundles: bundles.data }),
    [bundle, settled, bundles.data],
  );
  return (
    <LocalHostContext value={local}>
      <LinkHostContext value={link}>
        <WindowBundleContext value={windowBundleValue}>
          <CheckoutHostsContext value={hosts}>{children}</CheckoutHostsContext>
        </WindowBundleContext>
      </LinkHostContext>
    </LocalHostContext>
  );
}

/** 창의 체크아웃별 연결 모델. 공급자 밖이면 `undefined`(웰컴 · 설정 창). */
export function useCheckoutHosts(): CheckoutHosts | undefined {
  return useContext(CheckoutHostsContext);
}

const NO_HOST: HostConnection = { target: { hostId: LOCAL_MACHINE }, key: "", client: undefined };

/**
 * 창의 이 머신 연결. 체크아웃 공급자 밖이면 문맥의 연결(웰컴 · 설정 창은 그것이 로컬이다). 연결이 아예 없으면(부품 시험) 클라이언트
 * 없는 연결 — 그 위의 쿼리는 부르지 않는다.
 */
export function useLocalHost(): HostConnection {
  const own = useContext(LocalHostContext);
  const context = useOptionalHost();
  return own ?? context ?? NO_HOST;
}

/**
 * 그 머신 체크아웃의 연결(「공유 부품의 주인」 표의 `useCheckoutHost(checkout)`). 그리는 동안 그 머신을 쓴다 — 다른 머신이면 링크를
 * 쥐고 멤버 연결을 연다. 체크아웃 공급자 밖이면 문맥의 연결이다.
 */
export function useCheckoutHost(checkout: { machine: string } | string): CheckoutConnection {
  const machine = typeof checkout === "string" ? checkout : checkout.machine;
  const hosts = useCheckoutHosts();
  const context = useHost();
  useEffect(() => hosts?.retain(machine), [hosts, machine]);
  const remote = useStore(hosts?.store ?? FALLBACK, (s) => s.remote[machine]);
  const local = useStore(hosts?.store ?? FALLBACK, (s) => s.local);
  const directory = useStore(hosts?.store ?? FALLBACK, (s) => s.directory);
  return useMemo(() => {
    if (!hosts) {
      const projectId = "projectId" in context.target ? context.target.projectId : undefined;
      return { ...context, machine, projectId };
    }
    return hosts.connection(machine);
    // 셋은 `connection` 이 읽는 store 칸이다 — 바뀌면 다시 만든다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosts, machine, context, remote, local, directory]);
}

const FALLBACK = createStore<State>()(() => ({
  local: undefined,
  link: undefined,
  directory: { members: new Map(), hostNames: new Map(), linked: new Set() },
  remote: {},
}));

/**
 * 그 머신 체크아웃의 연결을 **지켜보기로**(`CheckoutHosts.watch`) — 링크를 쥐지 않는다. 링크가 붙어 있는 동안만 `client` 가 있다.
 * 체크아웃 공급자 밖이면 클라이언트 없는 연결이다(지켜볼 묶음이 없다).
 */
export function useLinkedCheckoutHost(machine: string): CheckoutConnection {
  const hosts = useCheckoutHosts();
  useEffect(() => hosts?.watch(machine), [hosts, machine]);
  const remote = useStore(hosts?.store ?? FALLBACK, (s) => s.remote[machine]);
  const directory = useStore(hosts?.store ?? FALLBACK, (s) => s.directory);
  return useMemo(
    () =>
      hosts?.connection(machine) ?? {
        ...NO_HOST,
        machine,
        projectId: undefined,
      },
    // 둘은 `connection` 이 읽는 store 칸이다 — 바뀌면 다시 만든다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hosts, machine, remote, directory],
  );
}

/**
 * 다른 머신 링크의 지금 상태와 [다시 시도](`remote.retry` — 창이 그 머신을 쓰고 있어 Host 가 받는다). 링크가 실패로 멈췄는지 창이
 * 보이는 데 쓴다(V1 실기 1회차 O-3). 체크아웃 공급자 밖 · 이 머신 · 호스트 이름을 모르면 `retry` 가 없다.
 */
export function useMachineLink(machine: string): {
  status: RemoteStatus | undefined;
  retry: (() => Promise<unknown>) | undefined;
} {
  const hosts = useCheckoutHosts();
  const status = useStore(hosts?.store ?? FALLBACK, (s) => s.remote[machine]?.status);
  const link = useStore(hosts?.store ?? FALLBACK, (s) => s.link);
  const name = useStore(hosts?.store ?? FALLBACK, (s) => s.directory.hostNames.get(machine));
  return useMemo(
    () => ({
      status,
      retry: link && name !== undefined ? () => link.call("remote.retry", { name }) : undefined,
    }),
    [status, link, name],
  );
}

/** 창 묶음의 다른 머신 멤버(머신 id). 체크아웃 공급자 밖이면 없다. */
export function useRemoteMembers(): readonly string[] {
  const hosts = useCheckoutHosts();
  const members = useStore(hosts?.store ?? FALLBACK, (s) => s.directory.members);
  return useMemo(() => [...members.keys()].filter((m) => m !== LOCAL_MACHINE), [members]);
}

/** 활성 체크아웃의 연결을 그 아래 기능의 문맥(`useHost`)으로 둔다. */
export function ActiveCheckoutHost({
  children,
}: {
  children: (active: CheckoutConnection) => ReactNode;
}) {
  const active = useCheckoutHost(useActiveMachine());
  return <HostConnectionProvider connection={active}>{children(active)}</HostConnectionProvider>;
}
