// 다른 머신 문서의 언어 서버 길(18-m7-plan M7-21 ⑥ — M7-13 이 넘김, 메인 판정). 원격 탭의 문서는 그 머신의 언어 서버로 연다: 문서
// RPC(`lsp.document.*`) · 기능 행의 RPC · 프로젝트 이벤트(`lsp.diagnostics` · `lsp.status`)가 모두 그 머신 연결로, 그 머신의 프로젝트
// id 로 간다. 창의 이 머신 연결로 다른 머신의 경로를 보내지 않는다(이 머신 Host 는 그 경로를 모른다 — 같은 경로의 이 머신 파일로
// 새면 엉뚱한 서버가 답한다).
//
// - 머신의 프로젝트 id 는 창의 묶음에서 곧바로 안다(`CheckoutHosts.connection(machine).projectId`). 묶음 멤버가 아닌 머신은 길이 없다.
// - 부를 때 그 머신이 붙을 때까지 기다린다(`CheckoutHosts.client` — 그 머신의 탭이 머신을 쥐고 있다, project-window.tsx
//   `useTabMachines`). 붙지 못하면 그 요청이 실패한다(기능 행이 조용히 비운다 — 결정 M4-D8).
// - 이벤트 구독은 그 머신의 연결이 생기거나 바뀔 때 붙인다(project-subscriptions.ts — 생기기 전에 건 구독은 기다린다).
// - 여러 파일 편집(rename · 코드 액션의 workspace edit — edit-window.ts)은 그 문서의 이 길로 쓴다(19-v1-plan V1-05). 편집을 고른 때의
//   연결에 묶는 `services.pin` 이 여기 있다. 상태바 · 설치 배너는 머신마다 상태 표를 이 길의
//   `services` 로 만든다(M7-31 — status-window.ts · lsp-status.tsx `followMachineWindows`).
// - 링크가 정말 끊겨 새 연결이 생기면 그 전에 건 구독은 새 연결로 옮겨 간다(project-subscriptions.ts — 18-m7-plan M7-35).

import { ERROR_CODE, type RpcClient, RpcCallError } from "@pitwall/rpc-client";
import type { StoreApi } from "zustand/vanilla";

import type { LspRoute, LspServices, LspSource } from "./lsp-sessions";
import { projectSubscriptions } from "./project-subscriptions";

/** 창의 체크아웃별 연결에서 이 길이 쓰는 것(checkout-hosts.tsx `CheckoutHosts`). */
export interface MachineHosts {
  readonly store: Pick<StoreApi<unknown>, "subscribe">;
  connection(machine: string): { client: RpcClient | undefined; projectId: string | undefined };
  client(machine: string): Promise<{ client: RpcClient; projectId: string }>;
}

/** 머신마다 길 하나(같은 머신의 문서는 같은 구독 · 같은 연결). */
export function machineLspRoutes(
  hosts: () => MachineHosts | undefined,
  /** 머신과 상관없는 것(링크 열기 · 문장 · 조각 강조 — 강조는 이 머신 Host 가 한다, 08 「로컬 / 원격 역할 분담」). */
  shared: Omit<LspServices, "call" | "subscribe">,
): (machine: string) => LspRoute | undefined {
  const routes = new Map<string, LspRoute>();
  return (machine) => {
    const h = hosts();
    const projectId = h?.connection(machine).projectId;
    if (!h || projectId === undefined) return undefined;
    const key = `${machine}\u0000${projectId}`;
    const known = routes.get(key);
    if (known) return known;
    const call = async <T>(run: (client: RpcClient) => Promise<T>): Promise<T> =>
      run((await h.client(machine)).client);
    const subscriptions = projectSubscriptions(projectId);
    let connected: RpcClient | undefined;
    const follow = () => {
      const now = h.connection(machine).client;
      if (now === connected) return;
      connected = now;
      subscriptions.connect(now);
    };
    h.store.subscribe(follow);
    follow();
    const source: LspSource = {
      open: (params) => call((c) => c.call("lsp.document.open", params)),
      change: (params) => call((c) => c.call("lsp.document.change", params)),
      save: (params) => call((c) => c.call("lsp.document.save", params)),
      close: (params) => call((c) => c.call("lsp.document.close", params)),
      capabilities: (params) => call((c) => c.call("lsp.document.capabilities", params)),
    };
    const services: LspServices = {
      ...shared,
      call: (method, params, options) => call((c) => c.call(method, params, options)),
      subscribe: (topics, listener, onDropped) =>
        subscriptions.subscribe(topics, listener, onDropped),
      // 지금 연결에 묶는다(V1-05 — 편집을 고른 때의 연결을 끝까지). 그 뒤 그 머신의 연결이 바뀌면(새 링크 · 다른 프로젝트) 보내지
      // 않는다 — 기다렸다가 새 연결로 보내지 않는다.
      pin: () => {
        const held = hosts()?.connection(machine);
        const client = held?.projectId === projectId ? held.client : undefined;
        const current = () => {
          const now = hosts()?.connection(machine);
          return client !== undefined && now?.client === client && now.projectId === projectId;
        };
        return {
          ...services,
          current,
          call: async (method, params, options) => {
            if (!client || !current())
              throw new RpcCallError({
                code: ERROR_CODE.CANCELLED,
                message: "the connection to that machine changed after the edit was chosen",
              });
            return client.call(method, params, options);
          },
        };
      },
    };
    const route = { projectId, source, services };
    routes.set(key, route);
    return route;
  };
}
