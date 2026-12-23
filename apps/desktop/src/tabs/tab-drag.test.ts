// 끌어 놓을 자리의 계산(tab-drag.ts). 화면에서 끄는 것은 tab-strip.test.tsx.

import { describe, expect, it } from "vitest";

import { dropIndex, shiftOf } from "./tab-drag";

const slots = [
  { id: "a", left: 0, width: 100 },
  { id: "b", left: 100, width: 60 },
  { id: "c", left: 160, width: 100 },
];

describe("dropIndex", () => {
  it.each([
    [0, 29, 0],
    [0, 31, 1],
    [0, 109, 1],
    [0, 111, 2],
    [2, -29, 2],
    [2, -31, 1],
    [2, -111, 0],
    [1, 0, 1],
  ])("moves tab %i by %i px to place %i", (from, dx, to) => {
    expect(dropIndex(slots, from, dx)).toBe(to);
  });
});

describe("shiftOf", () => {
  it("makes room only between the old and the new place", () => {
    const right = { id: "a", dx: 0, from: 0, to: 1, width: 100, out: false };
    expect([1, 2].map((i) => shiftOf(right, i))).toEqual([-100, 0]);
    const left = { id: "c", dx: 0, from: 2, to: 1, width: 100, out: false };
    expect([0, 1].map((i) => shiftOf(left, i))).toEqual([0, 100]);
  });
});
