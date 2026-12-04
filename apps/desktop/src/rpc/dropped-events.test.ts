// 19-v1-plan V1-17: 원격 링크의 틀 상한을 넘은 이벤트는 `events.dropped` 로 바뀐다. 다시 읽을 것이 있는 구독은 다시 읽고(작업
// 목록), 없는 구독은 그 사실을 한 줄 보인다(Host 알림 · 실행 출력).

import {
  ERROR_CODE,
  type EventMessage,
  type EventsDropped,
  RpcCallError,
  type RpcClient,
} from "@pitwall/rpc-client";
import { describe, expect, it, vi } from "vitest";

import { bundledTranslator } from "../i18n/testing";
import { connectHostNotifications, EVENT_DROPPED_MESSAGE } from "../notifications/notifications";
import { RunStream } from "../run/run-stream";
import { runStrings } from "../run/strings";
import { connectTasks, createTaskStore } from "../tasks/tasks";

const NOTICE: EventsDropped = {
  subscriptionId: 1,
  topic: "t",
  reason: "messageTooLarge",
  bytes: 70_000_000,
  limit: 67_108_864,
};

/** 구독마다 `onDropped` 를 모아 두는 가짜 클라이언트. */
function fakeSubscriber(answers: Record<string, unknown> = {}) {
  const dropped: ((d: EventsDropped) => void)[] = [];
  const calls: string[] = [];
  const client = {
    subscribe: vi.fn(
      async (
        _params: unknown,
        _listener: (e: EventMessage) => void,
        onDropped?: (d: EventsDropped) => void,
      ) => {
        if (onDropped) dropped.push(onDropped);
        return { id: 1, unsubscribe: async () => {} };
      },
    ),
    call: vi.fn(async (method: string) => {
      calls.push(method);
      return answers[method];
    }),
  };
  return { client: client as unknown as RpcClient, dropped, calls };
}

describe("events.dropped in the window", () => {
  it("shows a host notification saying one was left out", async () => {
    const { client, dropped } = fakeSubscriber();
    const shown: unknown[] = [];
    const stop = connectHostNotifications(client, "p1", (n) => shown.push(n));
    await vi.waitFor(() => expect(dropped).toHaveLength(2));
    dropped[0]!(NOTICE);
    expect(shown).toEqual([{ level: "warning", message: EVENT_DROPPED_MESSAGE }]);
    stop();
  });

  it("re-reads the background tasks", async () => {
    const { client, dropped, calls } = fakeSubscriber({ "task.list": [] });
    const stop = connectTasks(client, createTaskStore(), "p1", () => {});
    await vi.waitFor(() => expect(calls).toEqual(["task.list"]));
    // Host 범위와 프로젝트 범위 구독 둘 다.
    expect(dropped).toHaveLength(2);
    dropped[0]!(NOTICE);
    await vi.waitFor(() => expect(calls).toEqual(["task.list", "task.list"]));
    stop();
  });

  it("writes one line for run output too large for the link and attaches again from where it was", async () => {
    const tooLarge = new RpcCallError({
      code: ERROR_CODE.INTERNAL_ERROR,
      message: "the stream chunk is 70000000 bytes, over the 67108864 byte link frame limit",
      data: { reason: "messageTooLarge", bytes: 70_000_000, limit: 67_108_864 },
    });
    const attaches: unknown[] = [];
    const client = {
      call: vi.fn(async () => null),
      stream: vi.fn((_method: string, params: unknown) => {
        attaches.push(params);
        const first = attaches.length === 1;
        return (async function* () {
          if (first) {
            yield { kind: "output", offset: 0, data: btoa("ab") };
            throw tooLarge;
          }
          yield { kind: "exited", exit: { code: 0, signal: null } };
        })();
      }),
    };
    const written: string[] = [];
    const failed = vi.fn();
    const exited = vi.fn();
    const stream = new RunStream({
      client: client as never,
      runId: "r1",
      screen: {
        write: (data: string | Uint8Array, done?: () => void) => {
          written.push(typeof data === "string" ? data : new TextDecoder().decode(data));
          done?.();
        },
      } as never,
      droppedLine: (n) => `dropped ${n}`,
      tooLargeLine: "TOO LARGE",
      onFailed: failed,
      onExited: exited,
    });
    await stream.finished;
    expect(written.some((w) => w.includes("TOO LARGE"))).toBe(true);
    expect(attaches).toEqual([
      { runId: "r1", since: 0 },
      { runId: "r1", since: 2 },
    ]);
    expect(failed).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(exited).toHaveBeenCalled());
  });
});

describe("the lines for a dropped event", () => {
  it.each(["en", "ko"])("exist in %s and are not the bare id", (locale) => {
    const t = bundledTranslator(locale);
    const R = runStrings(t);
    for (const [text, id] of [
      [R.tooLargeLine, "run-too-large-line"],
      [R.chain.eventDropped, "run-chain-event-dropped"],
      [t(EVENT_DROPPED_MESSAGE), EVENT_DROPPED_MESSAGE],
    ] as const) {
      expect(text).not.toBe(id);
      expect(text.length).toBeGreaterThan(5);
    }
  });

  it("differs between the two languages", () => {
    const en = bundledTranslator("en");
    const ko = bundledTranslator("ko");
    expect(runStrings(en).tooLargeLine).not.toBe(runStrings(ko).tooLargeLine);
    expect(runStrings(en).chain.eventDropped).not.toBe(runStrings(ko).chain.eventDropped);
    expect(en(EVENT_DROPPED_MESSAGE)).not.toBe(ko(EVENT_DROPPED_MESSAGE));
  });
});
