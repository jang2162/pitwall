// 창의 체크아웃별 연결 모델(`createCheckoutHosts`)이 다른 머신의 멤버 연결을 다시 세우는가(V1 실기 2회차 F-1). 실기에서 그 창의
// 체크아웃 연결이 한 번 서지 않거나 닫힌 뒤, 링크는 붙은 채라 「붙음」 이 다시 오지 않아 창을 다시 열 때까지 「연결 중…」 에 남았다.
// 가짜 `connect` 가 이 머신 Host 범위 연결(`remote.connect` 스트림)과 멤버 연결을 따로 준다.

import {
  createMemoryTransportPair,
  type MemoryTransport,
  type RemoteStatus,
  RpcClient,
} from "@pitwall/rpc-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { HostTarget, TauriConnection } from "../tauri-transport";
import { type CheckoutDirectory, type CheckoutHosts, createCheckoutHosts } from "./checkout-hosts";

const MINI = "SHA256:mini";

interface Member {
  project: string;
  server: MemoryTransport;
}

let members: Member[];
/** 참이면 다음 멤버 연결 열기를 실패로 답한다(한 번). */
let failNextMember: boolean;
/** 참이면 멤버 연결을 열자마자 닫는다. */
let closeOnOpen: boolean;
/** `remote.connect` 스트림에 상태를 보낸다(열린 뒤). */
let pushStatus: (status: RemoteStatus) => void;
let linkClient: RpcClient;
let hosts: CheckoutHosts;

function linkServer(server: MemoryTransport) {
  const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
  server.onMessage((text) => {
    const m = JSON.parse(text) as { id?: number; method: string };
    if (m.method !== "remote.connect") return;
    const streamId = 7;
    send({ id: m.id, result: { streamId } });
    pushStatus = (data) => send({ method: "stream.chunk", params: { streamId, data } });
    pushStatus({ state: "connected", machine: MINI });
  });
}

async function connect(target: HostTarget): Promise<TauriConnection> {
  const [client, server] = createMemoryTransportPair();
  if ("member" in target) {
    if (failNextMember) {
      failNextMember = false;
      throw new Error("unknownHost");
    }
    members.push({ project: target.member.project, server });
    // 모델이 닫힘을 들은 뒤(연결을 받아 클라이언트를 단 뒤 — 다음 매크로태스크) 닫는다.
    if (closeOnOpen) setTimeout(() => server.close(), 0);
  }
  return { transport: client, close: async () => client.close() };
}

function directory(project: string | undefined): CheckoutDirectory {
  return {
    members: new Map(project === undefined ? [] : [[MINI, project]]),
    hostNames: new Map([[MINI, "mini"]]),
    linked: new Set([MINI]),
  };
}

/** 모델 상태가 `ready` 를 만족할 때까지 기다린다(상태가 바뀌는 사건마다 다시 본다). */
function until(ready: () => boolean): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const off = hosts.store.subscribe(() => {
      if (!ready()) return;
      off();
      resolve();
    });
  });
}

const client = () => hosts.connection(MINI).client;

beforeEach(() => {
  members = [];
  failNextMember = false;
  closeOnOpen = false;
  const [linkTransport, server] = createMemoryTransportPair();
  linkServer(server);
  linkClient = new RpcClient(linkTransport);
  hosts = createCheckoutHosts(connect);
  hosts.start();
  hosts.setLink(linkClient);
});

afterEach(() => {
  hosts.stop();
  linkClient.close();
  vi.restoreAllMocks();
});

it("opens the member connection again when it closes while the link stays connected", async () => {
  hosts.setDirectory(directory("r1"));
  hosts.retain(MINI);
  await until(() => client() !== undefined);
  const first = client();
  expect(members.map((m) => m.project)).toEqual(["r1"]);

  // 링크는 붙은 채 그 체크아웃 연결만 닫혔다 — 「붙음」 은 다시 오지 않는다.
  members[0]!.server.close();
  await until(() => client() !== undefined && client() !== first);
  expect(members.map((m) => m.project)).toEqual(["r1", "r1"]);
});

it("tries a failed open again when the bundle is read again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  failNextMember = true;
  hosts.setDirectory(directory("r1"));
  hosts.retain(MINI);
  await until(() => hosts.connection(MINI).status?.state === "connected");
  // 첫 열기가 실패해 멤버 연결이 없다. 묶음을 다시 읽으면(`setDirectory`) 다시 연다.
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
  expect(client()).toBeUndefined();
  hosts.setDirectory(directory("r1"));
  await until(() => client() !== undefined);
  expect(members.map((m) => m.project)).toEqual(["r1"]);
});

it("moves the member connection to the machine's new project when the bundle changes", async () => {
  hosts.setDirectory(directory("r1"));
  hosts.retain(MINI);
  await until(() => client() !== undefined);
  const first = client();

  hosts.setDirectory(directory("r2"));
  await until(() => client() !== undefined && client() !== first);
  expect(members.map((m) => m.project)).toEqual(["r1", "r2"]);
  expect(hosts.connection(MINI).projectId).toBe("r2");
});

it("stops opening a member connection that keeps closing until the link says connected again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  closeOnOpen = true;
  hosts.setDirectory(directory("r1"));
  hosts.retain(MINI);
  await vi.waitFor(() =>
    expect(console.warn).toHaveBeenCalledWith(
      "[checkout]",
      "the checkout connection keeps closing; waiting for the link",
      MINI,
    ),
  );
  // 처음 하나와 다시 연 셋.
  expect(members).toHaveLength(4);

  // 링크가 「붙음」 을 새로 알리면 다시 센다.
  closeOnOpen = false;
  pushStatus({ state: "connected", machine: MINI });
  await until(() => client() !== undefined);
  expect(members).toHaveLength(5);
});
