import type { EventMessage, SubscribeParams } from "@pitwall/rpc-client";
import { expect, it } from "vitest";

import { projectSubscriptions, type SubscribeClient } from "./project-subscriptions";

function fakeClient() {
  const subscribed: SubscribeParams[] = [];
  const unsubscribed: number[] = [];
  const listeners: ((e: EventMessage) => void)[] = [];
  const client: SubscribeClient = {
    async subscribe(params, listener) {
      subscribed.push(params);
      listeners.push(listener);
      const id = subscribed.length;
      return { id, unsubscribe: async () => void unsubscribed.push(id) };
    },
  };
  const emit = (topic: string) =>
    listeners.forEach((l) => l({ subscriptionId: 0, projectId: "p1", topic, payload: { topic } }));
  return { client, subscribed, unsubscribed, emit };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

it("waits for the window's Host connection instead of throwing, then subscribes (N-4)", async () => {
  const subs = projectSubscriptions("p1");
  const got: unknown[] = [];
  const off = subs.subscribe(["lsp.diagnostics"], (e) => got.push(e.payload));
  const dropped = subs.subscribe(["lsp.other"], () => {});
  dropped();
  const host = fakeClient();
  subs.connect(undefined);
  subs.connect(host.client);
  await settle();
  // 붙기 전에 해제한 것은 구독하지 않는다.
  expect(host.subscribed).toEqual([{ projectId: "p1", topics: ["lsp.diagnostics"] }]);
  host.emit("lsp.diagnostics");
  expect(got).toEqual([{ topic: "lsp.diagnostics" }]);
  off();
  host.emit("lsp.diagnostics");
  expect(got).toHaveLength(1);
  expect(host.unsubscribed).toEqual([1]);
  // 연결이 있으면 곧바로 붙는다.
  subs.subscribe(["lsp.status"], () => {});
  await settle();
  expect(host.subscribed).toHaveLength(2);
});

// 18-m7-plan M7-35(M7-31 리뷰 R5): 연결이 바뀌면 살아 있는 구독을 옛 연결에서 걷고 새 연결에 다시 건다 — 다시 걸린 뒤 이벤트를 받는다.
it("moves live subscriptions to a new connection and drops them from the old one", async () => {
  const subs = projectSubscriptions("p1");
  const got: unknown[] = [];
  const first = fakeClient();
  subs.connect(first.client);
  subs.subscribe(["lsp.diagnostics"], (e) => got.push(e.payload));
  const off = subs.subscribe(["lsp.status"], (e) => got.push(e.payload));
  off();
  await settle();
  expect(first.subscribed).toHaveLength(2);

  // 링크가 끊김 — 연결이 없어지면 걷고 기다린다.
  subs.connect(undefined);
  await settle();
  expect(first.unsubscribed).toEqual([2, 1]);
  first.emit("lsp.diagnostics");
  expect(got).toEqual([]);

  // 다시 붙음 — 해제하지 않은 것만 새 연결에 다시 건다.
  const second = fakeClient();
  subs.connect(second.client);
  await settle();
  expect(second.subscribed).toEqual([{ projectId: "p1", topics: ["lsp.diagnostics"] }]);
  second.emit("lsp.diagnostics");
  expect(got).toEqual([{ topic: "lsp.diagnostics" }]);

  // 끊김 없이 곧바로 다른 연결로 바뀌어도 옮긴다.
  const third = fakeClient();
  subs.connect(third.client);
  await settle();
  expect(second.unsubscribed).toEqual([1]);
  expect(third.subscribed).toHaveLength(1);
  second.emit("lsp.diagnostics");
  third.emit("lsp.diagnostics");
  expect(got).toHaveLength(2);
});
