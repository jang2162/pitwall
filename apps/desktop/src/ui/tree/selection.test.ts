import { describe, expect, it } from "vitest";

import { keep, move, NOTHING, pick, pickAll } from "./selection";

const KEYS = ["a", "b", "c", "d", "e"];

describe("pick", () => {
  it("replaces, toggles and extends from the anchor in the order shown", () => {
    let s = pick(KEYS, NOTHING, "d", "single");
    s = pick(KEYS, s, "b", "range");
    expect(s.selected).toEqual(["b", "c", "d"]);
    // 기준은 처음 누른 줄에 남는다.
    s = pick(KEYS, s, "e", "range");
    expect(s.selected).toEqual(["d", "e"]);
    s = pick(KEYS, s, "a", "toggle");
    expect(s.selected).toEqual(["d", "e", "a"]);
    s = pick(KEYS, s, "e", "toggle");
    expect(s.selected).toEqual(["d", "a"]);
  });

  it("picks only that row when the anchor has left the list", () => {
    expect(pick(KEYS, { selected: ["x"], anchor: "x" }, "c", "range").selected).toEqual(["c"]);
  });
});

describe("move", () => {
  it("keeps growing upward and shrinks back on the way down", () => {
    let s = pick(KEYS, NOTHING, "d", "single");
    s = move(KEYS, s, "up", true)!;
    s = move(KEYS, s, "up", true)!;
    expect(s.selected).toEqual(["b", "c", "d"]);
    s = move(KEYS, s, "down", true)!;
    expect(s.selected).toEqual(["c", "d"]);
    s = move(KEYS, s, "end", true)!;
    expect(s.selected).toEqual(["d", "e"]);
    s = move(KEYS, s, "up", false)!;
    expect(s.selected).toEqual(["d"]);
  });

  it("starts at the top and stops at the ends", () => {
    expect(move(KEYS, NOTHING, "down", false)!.selected).toEqual(["a"]);
    expect(move(KEYS, pick(KEYS, NOTHING, "e", "single"), "down", false)!.selected).toEqual(["e"]);
    expect(move([], NOTHING, "down", false)).toBeUndefined();
  });
});

it("selects everything shown", () => {
  expect(pickAll(KEYS, pick(KEYS, NOTHING, "c", "single"))).toEqual({
    selected: KEYS,
    anchor: "a",
    lead: "c",
  });
  expect(pickAll([], NOTHING).selected).toEqual([]);
});

it("follows the files, not the rows, when the list changes", () => {
  const s = pick(KEYS, pick(KEYS, NOTHING, "b", "single"), "d", "range");
  const left = new Set(["0", "a", "b", "d", "e"]);
  expect(keep(s, (k) => left.has(k))).toEqual({ selected: ["b", "d"], anchor: "b", lead: "d" });
  expect(keep(s, () => true)).toBe(s);
  expect(keep(s, () => false).selected).toEqual([]);
});
