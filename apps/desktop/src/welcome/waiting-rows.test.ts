import type { McpWaitingRequest, RpcClient } from "@pitwall/rpc-client";
import { expect, it } from "vitest";

import type { Source } from "./linked-machines";
import {
  answerable,
  type Asked,
  dropGone,
  LINGER_MS,
  mergeRows,
  SETTLE_MS,
  settled,
} from "./waiting-rows";

const source = (key: string): Source => ({ key, client: {} as RpcClient });
const HERE = source("local");
const from = (at: Source, id: number, live = true): Asked => ({
  request: { id } as McpWaitingRequest,
  source: at,
  live,
});
const request = (id: number) => from(HERE, id);
const ids = (rows: ReturnType<typeof mergeRows>) =>
  rows.map((r) => (r.goneAt === undefined ? r.request.id : -r.request.id));

it("keeps an ended row in its place and adds new requests at the end", () => {
  const first = mergeRows([], [1, 2, 3].map(request), 0);
  const next = mergeRows(first, [2, 3, 4].map(request), 10);
  expect(ids(next)).toEqual([-1, 2, 3, 4]);
  // 남은 줄은 자리가 그대로라 곧바로 누를 수 있다.
  expect(next[1]!.placedAt).toBe(0);
  expect(mergeRows(next, [2, 3, 4].map(request), 20)).toBe(next);
});

it("drops an ended row only when nobody is on the list, and holds presses on what moved up", () => {
  const rows = mergeRows(mergeRows([], [1, 2].map(request), 0), [2].map(request), 10);
  const later = 10 + LINGER_MS;
  expect(dropGone(rows, true, later)).toBe(rows);
  expect(dropGone(rows, false, later - 1)).toBe(rows);
  const [moved, ...rest] = dropGone(rows, false, later);
  expect([moved!.request.id, rest]).toEqual([2, []]);
  const press = (timeStamp: number, detail = 1) => settled(moved!, { timeStamp, detail });
  expect(press(later + SETTLE_MS - 1)).toBe(false);
  expect(press(later + SETTLE_MS)).toBe(true);
  // 키보드는 포커스한 줄을 누른다.
  expect(press(later, 0)).toBe(true);
});

it("tells the same id from two connections apart", () => {
  const [mini, again] = [source("mini#1"), source("mini#2")];
  const both = mergeRows([], [from(HERE, 1), from(mini, 1)], 0);
  expect(new Set(both.map((r) => r.key)).size).toBe(2);
  // 다시 붙은 연결의 같은 id 는 새 요청이다 — 앞 줄은 끝난 채로 남고 맨 아래에 붙는다.
  const next = mergeRows(both, [from(HERE, 1), from(again, 1)], 10);
  expect(next.map((r) => [r.key, r.goneAt])).toEqual([
    ["local/1", undefined],
    ["mini#1/1", 10],
    ["mini#2/1", undefined],
  ]);
});

it("a row whose link resumes cannot be answered, and holds presses when it can again", () => {
  const mini = source("mini#1");
  const rows = mergeRows([], [from(mini, 1)], 0);
  const [paused] = mergeRows(rows, [from(mini, 1, false)], 1000);
  expect([paused!.goneAt, answerable(paused!)]).toEqual([undefined, false]);
  const [back] = mergeRows([paused!], [from(mini, 1)], 2000);
  expect(answerable(back!)).toBe(true);
  expect(settled(back!, { timeStamp: 2000 + SETTLE_MS - 1, detail: 1 })).toBe(false);
});
