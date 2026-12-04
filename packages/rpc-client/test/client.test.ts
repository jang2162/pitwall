// 클라이언트의 동작(credit 보충, 취소, 구독 해제, 닫기)을 in-memory transport 와 손으로 움직이는 서버로 본다.
// 와이어 형식이 Rust 와 같은지는 golden.test.ts 가 본다.
import { describe, expect, it, vi } from "vitest";

import {
  createMemoryTransportPair,
  isBusyError,
  isMessageTooLarge,
  RpcCallError,
  RpcClient,
  setRpcErrorDescriber,
  type Transport,
} from "../src";
import { ERROR_CODE } from "../src/generated/rpc";
import type { StreamMethods, UnaryMethods } from "./fixtures/rpc";

type Message = { id?: number; method?: string; params?: any };

/** 받은 메시지를 쌓아 두고 테스트가 직접 답하는 서버. */
class FakeServer {
  readonly received: Message[] = [];
  private readonly transport: Transport;

  constructor(transport: Transport) {
    this.transport = transport;
    transport.onMessage((text) => this.received.push(JSON.parse(text)));
  }

  reply(id: number, result: unknown): void {
    this.transport.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  fail(id: number, code: number, message: string, data?: unknown): void {
    this.transport.send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, data } }));
  }

  notify(method: string, params: unknown): void {
    this.transport.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  transportSend(text: string): void {
    this.transport.send(text);
  }

  /** 지금까지 받은 알림 중 `method` 의 params. */
  notifications(method: string): any[] {
    return this.received
      .filter((m) => m.id === undefined && m.method === method)
      .map((m) => m.params);
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const [clientSide, serverSide] = createMemoryTransportPair();
  return {
    client: new RpcClient<UnaryMethods, StreamMethods>(clientSide),
    server: new FakeServer(serverSide),
  };
}

describe("RpcClient", () => {
  it("sends null params when the method takes none and resolves the result", async () => {
    const { client, server } = setup();
    const call = client.call("fixture.fail");
    await settle();
    expect(server.received).toEqual([
      { jsonrpc: "2.0", id: 1, method: "fixture.fail", params: null },
    ]);
    server.reply(1, null);
    await expect(call).resolves.toBeNull();
  });

  it("rejects with RpcCallError carrying the server error", async () => {
    const { client, server } = setup();
    const call = client.call("fixture.fail");
    await settle();
    server.fail(1, ERROR_CODE.PERMISSION_DENIED, "permission denied");
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcCallError);
    expect(error).toMatchObject({ code: ERROR_CODE.PERMISSION_DENIED });
  });

  it("refills credit only when the consumer has drained the buffer", async () => {
    const { client, server } = setup();
    const stream = client.stream("fixture.count", { n: 10 }, { window: 4 });
    const iterator = stream[Symbol.asyncIterator]();
    await settle();
    server.reply(1, { streamId: 9 });
    await settle();
    expect(server.notifications("stream.credit")).toEqual([{ streamId: 9, credit: 4 }]);

    for (const data of [0, 1, 2]) server.notify("stream.chunk", { streamId: 9, data });
    await settle();
    expect(await iterator.next()).toEqual({ value: 0, done: false });
    expect(await iterator.next()).toEqual({ value: 1, done: false });
    expect(await iterator.next()).toEqual({ value: 2, done: false });
    // 아직 credit 1 이 남아 있다(4 - 3). 버퍼가 비었고 남은 credit 이 window/2 이하라 3 을 채운다.
    expect(server.notifications("stream.credit")).toHaveLength(1);
    const pending = iterator.next();
    await settle();
    expect(server.notifications("stream.credit")).toEqual([
      { streamId: 9, credit: 4 },
      { streamId: 9, credit: 3 },
    ]);
    server.notify("stream.chunk", { streamId: 9, data: 3 });
    expect(await pending).toEqual({ value: 3, done: false });
    server.notify("stream.end", { streamId: 9, status: "completed" });
    expect(await iterator.next()).toEqual({ value: undefined, done: true });
  });

  it("throws the stream failure from the iterator", async () => {
    const { client, server } = setup();
    const stream = client.stream("fixture.count", { n: 1 });
    await settle();
    server.reply(1, { streamId: 1 });
    server.notify("stream.end", {
      streamId: 1,
      status: "failed",
      error: { code: 1001, message: "stream boom" },
    });
    const consume = async () => {
      for await (const _ of stream) void _;
    };
    await expect(consume()).rejects.toMatchObject({ code: 1001 });
  });

  it("cancels a stream that is cancelled before it opened", async () => {
    const { client, server } = setup();
    const stream = client.stream("fixture.count", { n: 1 });
    stream.cancel();
    await settle();
    server.reply(1, { streamId: 5 });
    await settle();
    expect(server.notifications("stream.credit")).toEqual([]);
    expect(server.notifications("stream.cancel")).toEqual([{ streamId: 5 }]);
    expect(await stream[Symbol.asyncIterator]().next()).toEqual({ value: undefined, done: true });
  });

  it("stops delivering events right after unsubscribe", async () => {
    const { client, server } = setup();
    const seen: unknown[] = [];
    const subscribing = client.subscribe({ projectId: "p", topics: ["t"] }, (e) =>
      seen.push(e.payload),
    );
    await settle();
    server.reply(1, { subscriptionId: 3 });
    server.notify("events.event", { subscriptionId: 3, projectId: "p", topic: "t", payload: 1 });
    const subscription = await subscribing;
    const unsubscribing = subscription.unsubscribe();
    server.notify("events.event", { subscriptionId: 3, projectId: "p", topic: "t", payload: 2 });
    await settle();
    expect(seen).toEqual([1]);
    expect(server.received.at(-1)).toMatchObject({
      id: 2,
      method: "events.unsubscribe",
      params: { subscriptionId: 3 },
    });
    server.reply(2, null);
    await unsubscribing;
  });

  it("tells only its subscription that an event was dropped", async () => {
    const { client, server } = setup();
    const dropped: unknown[] = [];
    const seen: unknown[] = [];
    const subscribing = client.subscribe(
      { projectId: "p", topics: ["t"] },
      (e) => seen.push(e.payload),
      (d) => dropped.push(d),
    );
    await settle();
    server.reply(1, { subscriptionId: 3 });
    await subscribing;
    const notice = {
      subscriptionId: 3,
      topic: "t",
      reason: "messageTooLarge",
      bytes: 70_000_000,
      limit: 67_108_864,
    };
    server.notify("events.dropped", notice);
    server.notify("events.dropped", { ...notice, subscriptionId: 4 });
    server.notify("events.event", { subscriptionId: 3, projectId: "p", topic: "t", payload: 1 });
    await settle();
    expect(dropped).toEqual([notice]);
    expect(seen).toEqual([1]);
  });

  it("warns when a subscription without onDropped misses an event", async () => {
    const { client, server } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const subscribing = client.subscribe({ projectId: "p", topics: ["t"] }, () => {});
    await settle();
    server.reply(1, { subscriptionId: 3 });
    await subscribing;
    server.notify("events.dropped", {
      subscriptionId: 3,
      topic: "t",
      reason: "messageTooLarge",
      bytes: 1,
      limit: 1,
    });
    await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("rejects pending calls and ends streams on close", async () => {
    const { client, server } = setup();
    const call = client.call("fixture.wait");
    const stream = client.stream("fixture.count", { n: 1 });
    await settle();
    server.reply(2, { streamId: 1 });
    await settle();
    client.close();
    await expect(call).rejects.toThrow("closed");
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow("closed");
  });

  it("does not send a request whose signal is already aborted", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(client.call("fixture.wait", null, { signal: abort.signal })).rejects.toMatchObject(
      {
        code: ERROR_CODE.CANCELLED,
      },
    );
    await settle();
    expect(server.received).toEqual([]);
  });
});

/** `send` 가 처음 `failures` 번 던지는 transport. 받은 프레임은 없다. */
function flakyTransport(failures: number): Transport & { sent: string[] } {
  let left = failures;
  const sent: string[] = [];
  return {
    sent,
    send(text) {
      if (left > 0) {
        left--;
        throw new Error("send failed");
      }
      sent.push(text);
    },
    onMessage: () => () => {},
  };
}

// 대기 항목 표는 비공개다. 누수 여부만 보려고 들여다본다.
const pendingCount = (client: object) =>
  (client as unknown as { pending: Map<number, unknown> }).pending.size;

describe("RpcClient transport failures", () => {
  it("fails every pending call, stream and subscription when the transport closes", async () => {
    const [clientSide, serverSide] = createMemoryTransportPair();
    const client = new RpcClient<UnaryMethods, StreamMethods>(clientSide);
    const server = new FakeServer(serverSide);
    const call = client.call("fixture.wait");
    const opened = client.stream("fixture.count", { n: 5 });
    const unopened = client.stream("fixture.count", { n: 5 });
    const subscribing = client.subscribe({ projectId: "p", topics: ["t"] }, () => {});
    await settle();
    server.reply(2, { streamId: 1 });
    await settle();

    clientSide.close();
    await expect(call).rejects.toThrow("rpc transport closed");
    await expect(opened[Symbol.asyncIterator]().next()).rejects.toThrow("rpc transport closed");
    await expect(unopened[Symbol.asyncIterator]().next()).rejects.toThrow("rpc transport closed");
    await expect(subscribing).rejects.toThrow("rpc transport closed");
    await expect(client.call("fixture.fail")).rejects.toThrow("closed");
    expect(pendingCount(client)).toBe(0);
  });

  it("rejects the call whose send throws and keeps no pending entry", async () => {
    const transport = flakyTransport(3);
    const client = new RpcClient<UnaryMethods, StreamMethods>(transport);

    await expect(client.call("fixture.fail")).rejects.toThrow("send failed");
    // stream() 은 동기로 던지지 않고 반복에서 그 오류를 낸다.
    const stream = client.stream("fixture.count", { n: 1 });
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow("send failed");
    await expect(client.subscribe({ projectId: "p", topics: [] }, () => {})).rejects.toThrow(
      "send failed",
    );
    expect(pendingCount(client)).toBe(0);

    // transport 가 살아나면 다음 호출은 그대로 나간다.
    void client.call("fixture.fail");
    expect(transport.sent.map((t) => JSON.parse(t).id)).toEqual([4]);
  });

  it("ends the stream with the error when a credit cannot be sent", async () => {
    const [clientSide, serverSide] = createMemoryTransportPair();
    const client = new RpcClient<UnaryMethods, StreamMethods>(clientSide);
    const server = new FakeServer(serverSide);
    const stream = client.stream("fixture.count", { n: 5 });
    const iterator = stream[Symbol.asyncIterator]();
    await settle();
    const realSend = clientSide.send;
    clientSide.send = () => {
      throw new Error("credit lost");
    };
    server.reply(1, { streamId: 4 });
    await expect(iterator.next()).rejects.toThrow("credit lost");
    clientSide.send = realSend;
  });

  it("ignores frames that are not JSON objects", async () => {
    const { client, server } = setup();
    const call = client.call("fixture.fail");
    await settle();
    for (const frame of ["null", "5", '"x"', "[1]"]) server.transportSend(frame);
    server.reply(1, null);
    await expect(call).resolves.toBeNull();
  });
});

describe("RpcClient abort signals", () => {
  it("rejects with CANCELLED right away and drops the late answer without awaitAnswer", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    const call = client.call("fixture.wait", null, { signal: abort.signal });
    await settle();
    abort.abort();
    await expect(call).rejects.toMatchObject({ code: ERROR_CODE.CANCELLED });
    expect(server.received.at(-1)).toEqual({
      jsonrpc: "2.0",
      method: "request.cancel",
      params: { id: 1 },
    });
  });

  // 되돌릴 수 없는 지점을 지난 서버는 취소에도 끝까지 가 그 결과로 답한다(19-v1-plan.md V1-01).
  it("keeps waiting after the abort with awaitAnswer and takes the late answer", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    let settled = false;
    const call = client.call("fixture.wait", null, { signal: abort.signal, awaitAnswer: true });
    void call.then(
      () => (settled = true),
      () => (settled = true),
    );
    await settle();
    abort.abort();
    await settle();
    expect(server.received.at(-1)).toEqual({
      jsonrpc: "2.0",
      method: "request.cancel",
      params: { id: 1 },
    });
    expect(settled).toBe(false);
    server.reply(1, null);
    await expect(call).resolves.toBeNull();
  });

  it("rejects with the server's late CANCELLED with awaitAnswer", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    let settled = false;
    const call = client.call("fixture.wait", null, { signal: abort.signal, awaitAnswer: true });
    void call.catch(() => (settled = true));
    await settle();
    abort.abort();
    await settle();
    expect(settled).toBe(false);
    server.fail(1, ERROR_CODE.CANCELLED, "cancelled");
    await expect(call).rejects.toMatchObject({ code: ERROR_CODE.CANCELLED });
  });

  it("stops waiting when the connection closes after an abort with awaitAnswer", async () => {
    const [clientSide] = createMemoryTransportPair();
    const client = new RpcClient<UnaryMethods, StreamMethods>(clientSide);
    const abort = new AbortController();
    const call = client.call("fixture.wait", null, { signal: abort.signal, awaitAnswer: true });
    await settle();
    abort.abort();
    clientSide.close();
    await expect(call).rejects.toThrow("closed");
  });

  it("ends an already-aborted stream without an error and sends nothing", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    abort.abort();
    const items: number[] = [];
    for await (const item of client.stream("fixture.count", { n: 1 }, { signal: abort.signal }))
      items.push(item);
    await settle();
    expect(items).toEqual([]);
    expect(server.received).toEqual([]);
  });

  it("removes the abort listener once a call or stream settles", async () => {
    const { client, server } = setup();
    const abort = new AbortController();
    const remove = vi.spyOn(abort.signal, "removeEventListener");

    const call = client.call("fixture.fail", null, { signal: abort.signal });
    await settle();
    server.reply(1, null);
    await call;
    expect(remove).toHaveBeenCalledTimes(1);

    const stream = client.stream("fixture.count", { n: 1 }, { signal: abort.signal });
    await settle();
    server.reply(2, { streamId: 1 });
    server.notify("stream.end", { streamId: 1, status: "completed" });
    for await (const _ of stream) void _;
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

// 링크 틀 상한을 넘은 요청 · 응답은 그 요청만 `INTERNAL_ERROR` + `data.reason = "messageTooLarge"` 로 끝난다(crates/pw-link mux.rs).
describe("messageTooLarge", () => {
  const tooLarge = {
    code: ERROR_CODE.INTERNAL_ERROR,
    message: "the response is 70000000 bytes, over the 67108864 byte link frame limit",
    data: { reason: "messageTooLarge", bytes: 70000000, limit: 67108864 },
  };

  it("is told by its code and data", () => {
    expect(isMessageTooLarge(tooLarge)).toBe(true);
    expect(isMessageTooLarge({ ...tooLarge, code: ERROR_CODE.CONFLICT })).toBe(false);
    expect(isMessageTooLarge({ ...tooLarge, data: "messageTooLarge" })).toBe(false);
    expect(isMessageTooLarge({ ...tooLarge, data: { reason: "other", bytes: 1, limit: 1 } })).toBe(
      false,
    );
  });

  it("takes its message from the describer the window set, until it is removed", async () => {
    const { client, server } = setup();
    const remove = setRpcErrorDescriber((e) =>
      isMessageTooLarge(e) ? `too large: ${e.data.bytes}` : undefined,
    );
    try {
      const call = client.call("fixture.fail");
      await settle();
      server.fail(1, tooLarge.code, tooLarge.message, tooLarge.data);
      await expect(call).rejects.toMatchObject({ message: "too large: 70000000" });
      // 다른 오류는 와이어의 문장 그대로다.
      const other = client.call("fixture.fail");
      await settle();
      server.fail(2, ERROR_CODE.CONFLICT, "changed on disk");
      await expect(other).rejects.toMatchObject({ message: "changed on disk (-32004)" });
    } finally {
      remove();
    }
    expect(new RpcCallError(tooLarge).message).toBe(`${tooLarge.message} (-32603)`);
  });
});

// Host 의 「바쁨」 은 `RpcError::internal(사유)` 로 온다: message 「internal error」, 사유는 data(crates/pw-rpc/src/error.rs).
describe("isBusyError", () => {
  it("tells a call the Host refused as busy by its code and data, not its message", async () => {
    const { client, server } = setup();
    const call = client.call("fixture.fail");
    await settle();
    server.fail(
      1,
      ERROR_CODE.INTERNAL_ERROR,
      "internal error",
      "file search is busy: 4 searches are already running",
    );
    const error = await call.catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "internal error (-32603)" });
    expect(isBusyError(error)).toBe(true);
  });

  it("tells a stream the Host ended as busy", async () => {
    const { client, server } = setup();
    const stream = client.stream("fixture.count", { n: 1 });
    await settle();
    server.reply(1, { streamId: 1 });
    server.notify("stream.end", {
      streamId: 1,
      status: "failed",
      error: {
        code: ERROR_CODE.INTERNAL_ERROR,
        message: "internal error",
        data: "search is busy: 2 searches are already running",
      },
    });
    const consume = async () => {
      for await (const _ of stream) void _;
    };
    expect(isBusyError(await consume().catch((e: unknown) => e))).toBe(true);
  });

  it("tells the symbol index refusing a request as busy", () => {
    // crates/pw-index 의 `Inner::turn` 이 보내는 사유(`index.symbols.search` · `index.file.symbols`).
    const error = new RpcCallError({
      code: ERROR_CODE.INTERNAL_ERROR,
      message: "internal error",
      data: "the symbol index is busy: 4 requests are already running",
    });
    expect(isBusyError(error)).toBe(true);
  });

  it("tells a language server refusing more agent requests as busy", () => {
    // crates/pw-lsp 의 `LspManager::ask_file` 이 보내는 사유(`lsp.tool.gotoDefinition` · `lsp.tool.findReferences`).
    const error = new RpcCallError({
      code: ERROR_CODE.INTERNAL_ERROR,
      message: "internal error",
      data: "the language server is busy: 4 agent requests are already running on rust-analyzer",
    });
    expect(isBusyError(error)).toBe(true);
  });

  it("tells a chunked write refused for too many open uploads as busy", () => {
    // crates/pw-fs 의 `fs.writeChunk`(chunks.rs `busy`)가 보내는 사유.
    const error = new RpcCallError({
      code: ERROR_CODE.INTERNAL_ERROR,
      message: "internal error",
      data: "chunked write is busy: 4 uploads are already open on this host",
    });
    expect(isBusyError(error)).toBe(true);
  });

  it("is false for other errors", () => {
    const internal = (data: unknown) =>
      new RpcCallError({
        code: ERROR_CODE.INTERNAL_ERROR,
        message: "internal error",
        data: data as never,
      });
    expect(isBusyError(internal("index build failed"))).toBe(false);
    expect(isBusyError(internal(null))).toBe(false);
    // 사유가 같아도 다른 코드면 바쁨이 아니다.
    expect(
      isBusyError(
        new RpcCallError({
          code: ERROR_CODE.INVALID_PARAMS,
          message: "invalid params",
          data: "search is busy: 2 searches are already running",
        }),
      ),
    ).toBe(false);
    // 문구를 message 에 넣은 오류(예전 가짜 Host 의 모양)는 Host 가 보내지 않는다.
    expect(isBusyError(new Error("file search is busy: 4 searches are already running"))).toBe(
      false,
    );
    expect(isBusyError(undefined)).toBe(false);
  });
});
