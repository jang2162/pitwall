import type { EventMessage, RpcClient, SubscribeParams } from "@pitwall/rpc-client";
import { expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { machineLspRoutes } from "./machine-routes";

function fakeClient() {
  const subscribed: SubscribeParams[] = [];
  const listeners: ((e: EventMessage) => void)[] = [];
  const client = {
    async subscribe(params: SubscribeParams, listener: (e: EventMessage) => void) {
      subscribed.push(params);
      listeners.push(listener);
      return { id: subscribed.length, unsubscribe: async () => {} };
    },
  } as unknown as RpcClient;
  const emit = (topic: string) =>
    listeners.forEach((l) => l({ subscriptionId: 0, projectId: "m-p", topic, payload: { topic } }));
  return { client, subscribed, emit };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

// 18-m7-plan M7-35(M7-31 리뷰 R5): 다른 머신 길의 구독(진단 · 상태 · 문서 보이기 등 `services.subscribe` 를 쓰는 기능)은 그 머신
// 연결이 바뀌면 새 연결에 다시 걸려 이벤트를 받는다.
it("a machine route's subscriptions follow the machine's new connection", async () => {
  const store = createStore<{ client: RpcClient | undefined }>(() => ({ client: undefined }));
  const hosts = {
    store,
    connection: () => ({ client: store.getState().client, projectId: "m-p" }),
    client: async () => ({ client: store.getState().client!, projectId: "m-p" }),
  };
  const route = machineLspRoutes(() => hosts, {})("mini")!;
  const got: unknown[] = [];
  route.services.subscribe(["lsp.diagnostics"], (e) => got.push(e.payload));

  const first = fakeClient();
  store.setState({ client: first.client });
  await settle();
  first.emit("lsp.diagnostics");
  expect(got).toHaveLength(1);

  // 링크가 끊겼다가 새 연결로 다시 붙음.
  store.setState({ client: undefined });
  const second = fakeClient();
  store.setState({ client: second.client });
  await settle();
  expect(second.subscribed).toEqual([{ projectId: "m-p", topics: ["lsp.diagnostics"] }]);
  first.emit("lsp.diagnostics");
  second.emit("lsp.diagnostics");
  expect(got).toEqual([{ topic: "lsp.diagnostics" }, { topic: "lsp.diagnostics" }]);
});
