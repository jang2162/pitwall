// 커서가 여럿일 때의 글자 입력. CodeMirror 는 브라우저가 주 커서 자리에 넣은 글을 읽어 다른 커서에 옮기는데, 한글에서 두 가지가 빠진다.
//
// 1. 앱의 WebKit(WKWebView)은 두벌식을 조합 이벤트 없이 앞 글자를 바꾸며 받는다(../../terminal/xterm-ime.ts 머리 주석). CodeMirror 는
//    조합이 아니면 바뀐 앞 글자를 주 커서에만 넣는다 — 다른 커서에는 첫 자모만 남는다. 여기서 모든 커서에 같이 바꾼다(`inputHandler`).
// 2. 조합 이벤트로 오면 CodeMirror 는 조합 중인 글자 노드(대개 같은 줄) 안의 다른 커서를 건너뛴다 — 그 노드를 고치면 조합이 끊긴다. 건너뛴
//    커서를 기억했다가 조합이 끝나거나 다른 편집 · 커서 이동이 오면 그 앞에 넣는다(`missed`).
//
// 재는 법: perf/screens/carets.mjs(두 엔진). 진짜 입력기로는 사람이 본다.

import {
  Annotation,
  EditorSelection,
  EditorState,
  type Extension,
  StateField,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

import { isSynced } from "../live-text";

const COMPOSE = "input.type.compose";

/** 범위마다 `insert` 를 넣은 바뀜과, 넣은 글 뒤의 커서들. `state.changeByRange` 는 커서 수의 제곱으로 느려진다. */
export function insertAt(
  state: EditorState,
  places: readonly ({ from: number; to: number } | undefined)[],
  text: string,
): TransactionSpec {
  const insert = state.toText(text);
  const { ranges, mainIndex } = state.selection;
  let moved = 0;
  const next = ranges.map((r, i) => {
    const at = places[i];
    if (!at) return EditorSelection.range(r.anchor + moved, r.head + moved);
    moved += insert.length - (at.to - at.from);
    return EditorSelection.cursor(at.to + moved);
  });
  return {
    changes: places.filter((p) => p !== undefined).map(({ from, to }) => ({ from, to, insert })),
    selection: EditorSelection.create(next, mainIndex),
    scrollIntoView: true,
  };
}

/** 이보다 커서가 많으면 보통 입력도 여기서 넣는다(`insertAt` 이 빠르다). */
const MANY = 50;

const typeEverywhere = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  const { ranges, main } = state.selection;
  if (ranges.length < 2 || view.compositionStarted || view.composing || state.readOnly)
    return false;
  if (from === main.from && to === main.to) {
    if (ranges.length < MANY) return false;
    view.dispatch(insertAt(state, ranges, text), { userEvent: "input.type" });
    return true;
  }
  // 주 커서 바로 앞의 글을 바꾼다(머리 주석 1). 앞의 글이 다른 커서는 그대로 둔다.
  if (!main.empty || to !== main.head || from >= to) return false;
  const length = to - from;
  const old = state.sliceDoc(from, to);
  let end = -1;
  const places = ranges.map((r) => {
    const start = r.head - length;
    if (!r.empty || start < Math.max(0, end) || state.sliceDoc(start, r.head) !== old)
      return undefined;
    end = r.head;
    return { from: start, to: r.head };
  });
  view.dispatch(insertAt(state, places, text), { userEvent: "input.type" });
  return true;
});

interface Missed {
  /** 조합하는 글을 아직 받지 못한 자리. */
  readonly places: readonly { from: number; to: number }[];
  /** 주 커서 자리의 그 글. */
  readonly from: number;
  readonly to: number;
}

const flushed = Annotation.define<boolean>();

/** 이 조합의 첫 바뀜이 건너뛴 커서들. */
function skippedBy(tr: Transaction): Missed | null {
  const { main, ranges } = tr.startState.selection;
  let own: { fromA: number; from: number; to: number } | undefined;
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (fromA <= main.to && toA >= main.from) own = { fromA, from: fromB, to: toB };
  });
  if (!own) return null;
  // 이미 있던 앞 글자부터 다시 조합하면(`가` → `각`) 다른 자리에서도 그만큼 바꾼다.
  const back = Math.max(0, main.from - own.fromA);
  const old = tr.startState.sliceDoc(main.from - back, main.from);
  const places = ranges
    .filter((r) => r !== main && !tr.changes.touchesRange(r.from - back, r.to))
    .filter((r) => r.from >= back && tr.startState.sliceDoc(r.from - back, r.from) === old)
    .map((r) => ({
      from: tr.changes.mapPos(r.from - back, 1),
      to: tr.changes.mapPos(r.to, -1),
    }));
  return places.length > 0 ? { places, from: own.from, to: own.to } : null;
}

const missed = StateField.define<Missed | null>({
  create: () => null,
  update(value, tr) {
    if (tr.annotation(flushed)) return null;
    if (!tr.docChanged) return value;
    if (value)
      return {
        places: value.places.map((p) => ({
          from: tr.changes.mapPos(p.from, 1),
          to: Math.max(tr.changes.mapPos(p.from, 1), tr.changes.mapPos(p.to, -1)),
        })),
        from: tr.changes.mapPos(value.from, -1),
        to: tr.changes.mapPos(value.to, 1),
      };
    return tr.isUserEvent(COMPOSE) && tr.startState.selection.ranges.length > 1
      ? skippedBy(tr)
      : null;
  },
});

/** 건너뛴 자리에 조합한 글을 넣는 바뀜. `after` 는 그 바뀜과 함께 갈 트랜잭션이다. */
function fill(state: EditorState, value: Missed, after?: Transaction): TransactionSpec[] {
  const insert = state.doc.slice(value.from, value.to);
  const changes = state.changes(value.places.map((p) => ({ ...p, insert })));
  const moved = after ? changes.mapDesc(after.changes, true) : changes.desc;
  const selection = after ? after.newSelection : state.selection;
  // 넣은 글이 놓인 자리. 거기 있던 커서 · 선택은 그 글 뒤의 커서가 된다.
  const filled: [number, number][] = [];
  moved.iterChangedRanges((_fromA, _toA, fromB, toB) => filled.push([fromB, toB]));
  const ranges = selection.ranges.map((r) => {
    const range = r.map(moved, 1);
    const own = filled.find(([from, to]) => from <= range.from && range.to <= to);
    return own ? EditorSelection.cursor(own[1]) : range;
  });
  return [
    { changes, annotations: flushed.of(true) },
    ...(after ? [after] : []),
    { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true },
  ];
}

/** 조합이 끝나기 전에 온 다른 편집 · 커서 이동(⌥⇧+클릭, Esc)에 앞서 넣는다 — 뒤에 넣으면 차례가 바뀌거나 자리를 잃는다. */
const fillBefore = EditorState.transactionFilter.of((tr) => {
  const value = tr.startState.field(missed, false);
  if (!value || tr.annotation(flushed) || isSynced(tr) || tr.isUserEvent(COMPOSE)) return tr;
  return tr.docChanged || tr.selection ? fill(tr.startState, value, tr) : tr;
});

const fillAfter = ViewPlugin.define(
  (view) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
      ended() {
        clearTimeout(timer);
        // CodeMirror 가 마지막 글자를 읽은 뒤에. 다음 음절의 조합이 이어서 시작했으면 그 끝을 기다린다.
        timer = setTimeout(() => {
          const value = view.state.field(missed, false);
          if (!value || view.compositionStarted) return;
          view.dispatch(...fill(view.state, value), { userEvent: COMPOSE });
        });
      },
      destroy: () => clearTimeout(timer),
    };
  },
  {
    eventObservers: {
      compositionend() {
        this.ended();
      },
    },
  },
);

export const typeAtCursors: Extension = [typeEverywhere, missed, fillBefore, fillAfter];
