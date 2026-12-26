// 멀티 커서 명령(15-m4-plan M4-14)의 상태 시험 — 뷰 없이 `EditorState` 로 본다. 창을 지나는 동작은 ../multi-cursor-window.test.tsx.
import {
  EditorSelection,
  EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";

import {
  addCursorBelow,
  addCursorsToLineEnds,
  MAX_CURSORS,
  multiCursor,
  nextCursor,
  previousCursor,
  selectAllOccurrences,
  selectNextOccurrence,
  skipOccurrence,
  unselectOccurrence,
  unskipOccurrence,
} from "./multi-cursor";
import { insertAt } from "./type-at-cursors";

function stateOf(doc: string, at: number): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(at),
    extensions: EditorState.allowMultipleSelections.of(true),
  });
}

function run(state: EditorState, onCapped?: (cap: number) => void): EditorState | undefined {
  let next: Transaction | undefined;
  selectAllOccurrences(onCapped)({ state, dispatch: (tr) => (next = tr) });
  return next?.state;
}

describe("selectAllOccurrences", () => {
  it("does not walk the matches inside other words when it selects a word", () => {
    // 커서는 낱말 `a` 위 — 낱말 속 `a`(banana 마다 셋)는 정규식 낱말 경계가 거른다.
    const state = stateOf("a " + "banana ".repeat(2000) + "a", 0);
    const wordAt = vi.spyOn(state, "wordAt");
    const next = run(state)!;
    expect(next.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 1],
      [14002, 14003],
    ]);
    // 커서의 낱말 하나 + 맞은 둘. 낱말 속 일치 6000 개를 하나씩 보지 않는다.
    expect(wordAt.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("keeps the language's word check: a match next to a non-word character still counts", () => {
    const next = run(stateOf("foo.bar foo-baz foo_x (foo)", 0))!;
    expect(next.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 3],
      [8, 11],
      [23, 26],
    ]);
  });

  // 재리뷰 N1: 앞에서부터 자르면 커서 자리의 일치가 빠지고 주 범위가 1행으로 가, 화면 밖만 고쳐졌다.
  it.each([
    ["the caret's word", (doc: string) => stateOf(doc, 4200)],
    [
      "a selected text",
      (doc: string) =>
        EditorState.create({
          doc,
          selection: EditorSelection.range(4200, 4203),
          extensions: EditorState.allowMultipleSelections.of(true),
        }),
    ],
  ] as const)(
    "keeps the caret's match as the main one and fills the cap around it (%s)",
    (_, make) => {
      const onCapped = vi.fn();
      // `foo` 1100 줄, 커서는 1051행(4200) — 가까운 순으로 채우면 뒤쪽 끝(1100행)에 닿고 나머지는 앞쪽에서 101행까지.
      const next = run(make("foo\n".repeat(1100)), onCapped)!;
      const { ranges, main } = next.selection;
      expect(ranges).toHaveLength(MAX_CURSORS);
      expect([main.from, main.to]).toEqual([4200, 4203]);
      expect(ranges[0]!.from).toBe(400);
      expect(ranges[ranges.length - 1]!.from).toBe(4396);
      expect(onCapped).toHaveBeenCalledWith(MAX_CURSORS);
    },
  );

  it("fills both sides evenly when the caret is in the middle", () => {
    const next = run(stateOf("foo\n".repeat(3000), 1500 * 4))!;
    const { ranges, main } = next.selection;
    expect(ranges).toHaveLength(MAX_CURSORS);
    expect(main.from).toBe(6000);
    expect(ranges[0]!.from).toBe((1500 - 500) * 4);
    expect(ranges[ranges.length - 1]!.from).toBe((1500 + 499) * 4);
  });

  it("does not report the cap when every match fits", () => {
    const exact = vi.fn();
    expect(run(stateOf("foo\n".repeat(MAX_CURSORS), 0), exact)!.selection.ranges).toHaveLength(
      MAX_CURSORS,
    );
    expect(exact).not.toHaveBeenCalled();
  });

  // 상한은 한 글자 넣기가 한 프레임 안팎이 되는 수다(multi-cursor.ts `MAX_CURSORS`). 부하가 있는 기기에서도 흔들리지 않게
  // 7 번 중 가장 빠른 값을 본다.
  // CI 에서는 한도가 32 ms 다: 공유 러너는 개발 기기보다 느려 「한 프레임」 근거를 잴 수 없고(ubuntu 러너 실측 20.3 · 16.96 ms —
  // 2026-11-11, run 42916693969), CI 의 한도는 회귀가 2배를 넘는지만 잡는다. 로컬은 16 ms 그대로다.
  it("types one character at the cap of cursors within a frame", () => {
    const doc = Array.from({ length: 20_000 }, (_, i) => `let foo${i % 7} = foo + ${i};`).join(
      "\n",
    );
    let state = stateOf(doc, 0);
    const lines = Array.from({ length: MAX_CURSORS }, (_, i) => state.doc.line(i + 1).from + 4);
    state = state.update({
      selection: EditorSelection.create(lines.map((p) => EditorSelection.cursor(p))),
    }).state;
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      state.update(insertAt(state, state.selection.ranges, "Z"));
      times.push(performance.now() - start);
    }
    expect(Math.min(...times)).toBeLessThan(process.env.CI ? 32 : 16);
  });
});

/** 명령을 차례로 돌린다. 하지 않은 명령은 상태를 두고 넘어간다. */
function after(state: EditorState, ...commands: StateCommand[]): EditorState {
  for (const command of commands) command({ state, dispatch: (tr) => (state = tr.state) });
  return state;
}

const full = (doc: string, ...ranges: (number | [number, number])[]) =>
  EditorState.create({
    doc,
    selection: EditorSelection.create(
      ranges.map((r) =>
        typeof r === "number" ? EditorSelection.cursor(r) : EditorSelection.range(...r),
      ),
      ranges.length - 1,
    ),
    // 뷰가 없으므로 상태 칸만 쓰인다.
    extensions: multiCursor.extension({} as never),
  });

const picked = (state: EditorState) =>
  state.selection.ranges.map((r) => (r.empty ? r.head : [r.from, r.to]));

describe("occurrences", () => {
  const next = selectNextOccurrence();
  // 0 · 4 · 8 · 12
  const doc = "foo foo foo foo";

  it("make the last one added the main one, so Esc keeps it", () => {
    const state = after(full(doc, 1), next, next, next);
    expect(picked(state)).toEqual([
      [0, 3],
      [4, 7],
      [8, 11],
    ]);
    expect(state.selection.main.from).toBe(8);
  });

  it("can be skipped, returned to and taken back", () => {
    const two = after(full(doc, 1), next, next);
    const skipped = after(two, skipOccurrence);
    expect(picked(skipped)).toEqual([
      [0, 3],
      [8, 11],
    ]);
    expect(picked(after(skipped, unskipOccurrence))).toEqual(picked(two));
    // 건너뛴 것은 다음 추가가 다시 집지 않는다. 마지막 취소는 더한 것을 뺀다.
    const more = after(skipped, next);
    expect(picked(more)).toEqual([
      [0, 3],
      [8, 11],
      [12, 15],
    ]);
    expect(picked(after(more, unselectOccurrence))).toEqual(picked(skipped));
    expect(picked(after(more, unselectOccurrence, unselectOccurrence))).toEqual([[0, 3]]);
  });

  it("move a single selection along, and go around the end", () => {
    expect(picked(after(full(doc, [8, 11]), skipOccurrence))).toEqual([[12, 15]]);
    expect(picked(after(full(doc, [12, 15]), skipOccurrence))).toEqual([[0, 3]]);
    expect(picked(after(full(doc, 1), next, next, next, next, next))).toHaveLength(4);
  });

  it("match whole words only when a whole word is selected", () => {
    expect(picked(after(full("foo foobar foo", 1), next, next))).toEqual([
      [0, 3],
      [11, 14],
    ]);
    expect(picked(after(full("oo foobar", [0, 1]), next))).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });
});

describe("cursors at the ends of the selected lines", () => {
  it("cover every selected line once, without the line the selection only touches", () => {
    const doc = "one\n\nthree\nfour";
    expect(picked(after(full(doc, [1, 11]), addCursorsToLineEnds()))).toEqual([3, 4, 10]);
    expect(picked(after(full(doc, [0, 2], [2, 3], [5, 12]), addCursorsToLineEnds()))).toEqual([
      3, 10, 15,
    ]);
    // 고른 글이 없으면 아무것도 하지 않는다.
    expect(picked(after(full(doc, 1), addCursorsToLineEnds()))).toEqual([1]);
  });

  it("stop at the cap and say so", () => {
    const capped = vi.fn();
    const doc = "x\n".repeat(MAX_CURSORS + 5);
    const state = after(full(doc, [0, doc.length]), addCursorsToLineEnds(capped));
    expect(state.selection.ranges).toHaveLength(MAX_CURSORS);
    expect(capped).toHaveBeenCalledWith(MAX_CURSORS);
    expect(after(state, addCursorBelow(capped)).selection.ranges).toHaveLength(MAX_CURSORS);
    expect(capped).toHaveBeenCalledTimes(2);
  });
});

it("steps through the cursors without moving them", () => {
  const state = full("a b c", 0, 2, 4);
  const main = (s: EditorState) => s.selection.main.head;
  expect(main(after(state, nextCursor))).toBe(0);
  expect(main(after(state, previousCursor))).toBe(2);
  expect(picked(after(state, nextCursor))).toEqual([0, 2, 4]);
});

it("merges cursors that meet", () => {
  const state = full("abc", 1, 3);
  const met = state.update({
    selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(2)]),
  }).state;
  expect(picked(met)).toEqual([2]);
});
