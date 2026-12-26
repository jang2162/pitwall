import type { McpWaitingRequest } from "@pitwall/rpc-client";
import { expect, it } from "vitest";

import { dropGone, LINGER_MS, mergeRows, SETTLE_MS, settled } from "./waiting-rows";

const request = (id: number) => ({ id }) as McpWaitingRequest;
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
