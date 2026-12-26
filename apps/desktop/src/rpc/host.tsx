// 창 하나가 Host 하나에 여는 연결과, 그 연결로 부르는 쿼리.

import { RpcClient, type UnaryMethods } from "@pitwall/rpc-client";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";

import { connectHost, type HostTarget } from "../tauri-transport";
import { connectEventInvalidation, type InvalidationRule } from "./invalidation";
import { hostKey, rpcQueryKey, rpcQueryOptions, type UnaryMethod } from "./queries";

const LOG = "[host]";

/**
 * 프로젝트 범위 이벤트 → 쿼리 무효화 규칙. 이벤트를 내는 기능이 그 쿼리와 함께 여기에 더한다. 프로젝트 창이 프로젝트 id 로
 * 연결하게 되면(M0-12) 그 창에서 구독이 열린다.
 */
export const RPC_INVALIDATIONS: readonly InvalidationRule[] = [];

/**
 * Host 범위 이벤트 → 쿼리 무효화 규칙. 모든 창이 프로젝트와 무관하게 구독한다. 전역 설정(`$CONFIG`, keymap.toml 포함)이
 * 다시 읽히거나 읽기가 실패하면 `config.get` 과 UI 언어(`i18n.get`, settings.toml 의 `ui.language`)를 다시 부른다(crates/pw-core/src/config/store.rs 의 토픽). 프로젝트
 * 레지스트리가 바뀌면(만들기 · 고치기 · 지우기 · 열기 · 신뢰, crates/pw-core/src/registry/mod.rs 의 `TOPIC_CHANGED`) 프로젝트
 * 목록을 다시 부른다 — 다른 창 · CLI 가 바꾼 것도 웰컴 창에 보인다.
 */
/** owner 만 받는 토픽의 구독 묶음(`InvalidationRule.group`). */
export const OWNER_ONLY = "owner";

export function hostInvalidations(host: string): readonly InvalidationRule[] {
  // 설정 창 「MCP」(M5-15)의 값과 툴 판정도 전역 설정에서 온다 — 다른 창 · 편집기가 settings.toml 을 고쳐도 보인다.
  const config = [
    rpcQueryKey(host, "config.get"),
    // 설정 창의 값 · 레이어(V1-21).
    rpcQueryKey(host, "config.values"),
    rpcQueryKey(host, "i18n.get"),
    rpcQueryKey(host, "mcp.settings.get"),
    rpcQueryKey(host, "mcp.tools.list"),
    // 원격 호스트의 명령 권한도 전역 설정이다 — 파일을 고쳐도 현황과 목록의 표지가 맞게.
    rpcQueryKey(host, "remote.hosts.list"),
  ];
  const projects = [
    rpcQueryKey(host, "project.list"),
    rpcQueryKey(host, "project.recent"),
    rpcQueryKey(host, "project.get"),
    rpcQueryKey(host, "project.resolve"),
    rpcQueryKey(host, "project.trust"),
    // 묶음(M7-10)도 `project.changed`(`kind: bundle`)로 바뀐다 — 웰컴 · 스위처의 머신 표지.
    rpcQueryKey(host, "bundle.list"),
    // 웰컴 창 행의 브랜치(M2-13) — 새 프로젝트의 브랜치도 보이게. 브랜치만 바뀐 것은 창이 앞으로 올 때 다시 읽는다(쿼리 기본값).
    rpcQueryKey(host, "git.projectBranches"),
    rpcQueryKey(host, "git.overview"),
  ];
  // 시간을 넘겼던 로그인 셸이 백그라운드 재시도로 살아나면 Host 범위에도 `runtime.changed`(loginShell)가 온다 — 설정 창의
  // 「Orca 에서 Pitwall 열기」 검사(`cli.status`)가 로그인 셸 PATH 를 다시 본다(crates/pw-runtime/src/runtime.rs).
  const runtime = [rpcQueryKey(host, "cli.status"), rpcQueryKey(host, "runtime.get")];
  // MCP 세션이 열리고 닫히면(`mcp.sessionsChanged`) 세션 목록을, 프로젝트 없는 호출의 감사 행이 쓰이면(`mcp.activity` 의 Host
  // 범위) 세션의 호출 수와 감사 로그를 다시 읽는다(crates/pw-mcp/src/sessions.rs). 프로젝트 범위의 `mcp.activity` 는 그 패널(M5-13)이
  // 구독한다.
  const mcpSessions = [rpcQueryKey(host, "mcp.sessions")];
  const mcpActivity = [rpcQueryKey(host, "mcp.sessions"), rpcQueryKey(host, "mcp.audit.list")];
  return [
    { topic: "config.changed", keys: config },
    { topic: "config.error", keys: config },
    { topic: "project.changed", keys: projects },
    { topic: "runtime.changed", keys: runtime },
    // 둘은 owner 만의 토픽이다(짝 메서드 `mcp.sessions` · `mcp.audit.list` 가 Owner — 18-m7-plan M7-29). 따로 구독해 readonly ·
    // mobile 연결에서 거절돼도 위 토픽은 받는다(구독은 토픽 하나라도 막히면 통째로 거절된다 — rpc/invalidation.ts).
    { topic: "mcp.sessionsChanged", keys: mcpSessions, group: OWNER_ONLY },
    { topic: "mcp.activity", keys: mcpActivity, group: OWNER_ONLY },
  ];
}

export interface HostConnection {
  target: HostTarget;
  /** 쿼리 키의 Host 자리(queries.ts). */
  key: string;
  /** 연결되기 전 · 실패한 뒤에는 없다. */
  client: RpcClient | undefined;
}

const HostContext = createContext<HostConnection | undefined>(undefined);

/** `target` 은 모듈 상수로 넘긴다. 렌더마다 새 객체를 주면 렌더마다 연결을 다시 연다. */
/**
 * 연결 하나를 그대로 문맥으로 둔다 — 창의 체크아웃별 연결(checkout/checkout-hosts.tsx)이 활성 체크아웃의 연결을 그 아래 기능에
 * 넘길 때 쓴다. 연결을 열고 닫는 것은 넘기는 쪽이다.
 */
export function HostConnectionProvider({
  connection,
  children,
}: {
  connection: HostConnection;
  children: ReactNode;
}) {
  return <HostContext value={connection}>{children}</HostContext>;
}

export function HostProvider({
  target,
  invalidations = RPC_INVALIDATIONS,
  hostScopeInvalidations = hostInvalidations,
  children,
}: {
  target: HostTarget;
  invalidations?: readonly InvalidationRule[];
  /** 모듈 상수(함수)로 넘긴다 — 렌더마다 새 함수를 주면 렌더마다 구독을 다시 연다. */
  hostScopeInvalidations?: (host: string) => readonly InvalidationRule[];
  children: ReactNode;
}) {
  const [client, setClient] = useState<RpcClient>();
  const queryClient = useQueryClient();
  const key = hostKey(target);

  useEffect(() => {
    let disposed = false;
    let close: (() => void) | undefined;
    connectHost(target)
      .then((conn) => {
        const opened = new RpcClient(conn.transport);
        close = () => {
          opened.close();
          void conn.close();
        };
        if (disposed) {
          close();
          return;
        }
        setClient(opened);
      })
      .catch((e: unknown) => console.error(LOG, "connect failed", e));
    return () => {
      disposed = true;
      close?.();
      setClient(undefined);
    };
  }, [target]);

  useEffect(() => {
    const projectId = targetProjectId(target);
    if (!client || projectId === undefined) return;
    const invalidation = connectEventInvalidation(client, queryClient, projectId, invalidations);
    return () => invalidation.dispose();
  }, [client, target, queryClient, invalidations]);

  useEffect(() => {
    if (!client) return;
    const invalidation = connectEventInvalidation(
      client,
      queryClient,
      null,
      hostScopeInvalidations(key),
    );
    return () => invalidation.dispose();
  }, [client, key, queryClient, hostScopeInvalidations]);

  const value = useMemo(() => ({ target, key, client }), [target, key, client]);
  return <HostContext value={value}>{children}</HostContext>;
}

/** 연결 대상의 프로젝트 id(그 Host 의 레지스트리 id). Host 로 고른 연결이면 `undefined`. 원격 멤버면 그 머신 프로젝트의 id 다. */
export function targetProjectId(target: HostTarget): string | undefined {
  if ("member" in target) return target.member.project;
  return "projectId" in target ? target.projectId : undefined;
}

/** 문맥의 연결. `HostProvider` 밖이면 `undefined`(던지지 않는다 — 어디서나 그려지는 부품용). */
export function useOptionalHost(): HostConnection | undefined {
  return useContext(HostContext);
}

export function useHost(): HostConnection {
  const host = useContext(HostContext);
  if (!host) throw new Error("HostProvider 밖에서 useHost 를 불렀다");
  return host;
}

/** `useRpcQuery` 가 TanStack Query 에 그대로 넘기는 선택 옵션. */
export interface RpcQueryOptions {
  staleTime?: number;
  retry?: boolean | number;
  /** 거짓이면 부르지 않고 받아 둔 값만 준다. */
  enabled?: boolean;
}

/** 이 창의 Host 에 unary 메서드를 쿼리로 부른다. 연결되기 전에는 부르지 않고 기다린다. */
export function useRpcQuery<M extends UnaryMethod>(
  method: M,
  params: UnaryMethods[M]["params"],
  options: RpcQueryOptions = {},
) {
  return useRpcQueryOn(useHost(), method, params, options);
}

/** [`useRpcQuery`] 를 문맥이 아닌 연결 `connection` 에 부른다(창의 로컬 연결 — checkout/checkout-hosts.tsx `useLocalHost`). */
export function useRpcQueryOn<M extends UnaryMethod>(
  connection: Pick<HostConnection, "client" | "key">,
  method: M,
  params: UnaryMethods[M]["params"],
  options: RpcQueryOptions = {},
) {
  const { client, key } = connection;
  return useQuery(
    client
      ? { ...rpcQueryOptions(client, key, method, params), ...options }
      : { queryKey: rpcQueryKey(key, method, params ?? null), queryFn: skipToken },
  );
}
