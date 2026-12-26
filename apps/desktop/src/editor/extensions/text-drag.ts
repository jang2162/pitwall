// 고른 글을 끌어 옮기기(10-ui 「코드 에디터」). 끌면 옮기고, 떼는 순간 `⌥`(Win/Linux `Ctrl`)를 누르고 있으면 복사한다.
//
// CodeMirror 의 것은 HTML5 끌기라 앱의 웹뷰에 놓기가 오지 않는다(../../layout/dock-drag.ts 머리 주석). 그래서 고른 글 위의 누르기를
// CodeMirror 보다 먼저 받아 포인터 사건으로 따라간다. 브라우저가 스스로 시작하는 끌기는 `dragstart` 에서 막는다 — 두면 놓을 수 없는
// 끌기가 시작되고 그동안 마우스 사건이 끊긴다.
//
// - 받는 누르기: 왼쪽 단추 · 한 번 · 수식키 없음 · 범위가 하나. 수식키가 있으면 사각 선택 · 커서 추가 · 선언으로 이동의 자리다.
//   커서가 여럿이거나 글자를 조합하는 중이면 받지 않는다. 받지 않은 누르기는 CodeMirror 가 고르기로 처리한다.
// - DRAG_THRESHOLD 만큼 움직이기 전에 떼면 그 자리에 커서를 둔다(CodeMirror 가 하던 것과 같다).
// - 놓을 수 있는 곳은 이 기능이 든 고칠 수 있는 편집기다(다른 에디터 그룹 포함). 고른 글 안으로 옮기는 것은 하지 않는다. 놓을 곳이면
//   커서 표시(`cm-dropCursor`)가 선다. 원본이 읽기 전용이면 다른 편집기로 복사만 한다.
// - Esc · 창이 포커스를 잃는 것 · 편집기 밖(창 밖 포함)에서 떼기는 취소다. 고른 것은 그대로 남는다.
// - 같은 문서 안에서 옮기기는 트랜잭션 하나라 되돌리기 한 번으로 돌아온다. 다른 문서로 옮기면 문서마다 기록이 따로라 저마다 한 번이다.
// - 다른 문서로 옮길 때는 글이 대상에 그대로 들어간 것을 본 뒤에만 원본을 지운다. 대상이나 원본의 필터가 막거나 줄이는 것, dispatch 의
//   오류, 그사이 바뀐 원본에서는 지우지 않고 알린다(`onDropFailed`). 글이 두 곳에 남는 것은 괜찮고, 잃는 것은 안 된다.
// - 끄는 동안 문서가 바뀌면(디스크에서 다시 읽음 · 다른 탭의 편집) 끌던 범위를 함께 옮길 수 없으므로 그만둔다.

import { isolateHistory } from "@codemirror/commands";
import {
  EditorSelection,
  StateEffect,
  StateField,
  Text,
  type Transaction,
} from "@codemirror/state";
import { EditorView, layer, RectangleMarker, ViewPlugin, type ViewUpdate } from "@codemirror/view";

import { keymapPlatform } from "../../keymap/platform";
import { isComposingKey } from "../../ui/ime";
import type { EditorFeature } from ".";
import { editorContext } from "./context";

/** 끌기가 시작되는 거리(CSS 픽셀). */
export const DRAG_THRESHOLD = 4;
/** 편집기의 가장자리에서 이 거리(CSS 픽셀) 안이면 굴린다. */
const SCROLL_EDGE = 24;
/** 한 그림에 굴리는 거리(CSS 픽셀). */
const SCROLL_STEP = 10;

interface Drop {
  pos: number;
  copy: boolean;
}

const setDrop = StateEffect.define<Drop | null>();

/** 지금 놓으면 들어갈 자리. 끄는 포인터가 이 편집기 위에 있을 때만 있다. */
export const dropField = StateField.define<Drop | null>({
  create: () => null,
  update(value, tr) {
    let next = value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
    for (const e of tr.effects) if (e.is(setDrop)) next = e.value;
    return next;
  },
  provide: (field) =>
    EditorView.editorAttributes.compute([field], (state): Record<string, string> => {
      const drop = state.field(field);
      return drop ? { "data-text-drop": drop.copy ? "copy" : "move" } : {};
    }),
});

const dropMark = layer({
  above: true,
  class: "pw-text-drop",
  update: (u) =>
    u.docChanged || u.geometryChanged || u.startState.field(dropField) !== u.state.field(dropField),
  markers(view) {
    const drop = view.state.field(dropField);
    return drop
      ? RectangleMarker.forRange(view, "cm-dropCursor", EditorSelection.cursor(drop.pos))
      : [];
  },
});

function show(view: EditorView, drop: Drop | null) {
  const now = view.state.field(dropField, false);
  if (now === undefined || (now?.pos === drop?.pos && now?.copy === drop?.copy)) return;
  view.dispatch({ effects: setDrop.of(drop) });
}

/** 좌표가 고른 글 위인가. 줄 끝 너머의 빈자리는 고른 글이 아니다. */
function onSelectedText(view: EditorView, { from, to }: Span, e: Point) {
  const at = view.posAndSideAtCoords(e);
  if (!at) return false;
  const { pos, assoc } = at;
  const edge = view.coordsAtPos(pos, -1);
  if (edge && pos === view.state.doc.lineAt(pos).to && e.x > edge.right) return false;
  return (pos > from && pos < to) || (pos === from && assoc > 0) || (pos === to && assoc < 0);
}

interface Point {
  x: number;
  y: number;
}
const point = (e: MouseEvent): Point => ({ x: e.clientX, y: e.clientY });

/** 두 뷰가 한 문서 모델을 보이는가. 경로나 글이 같은 것으로는 가리지 않는다 — 알 수 없으면 다른 문서다. */
function sameDocument(a: EditorView, b: EditorView): boolean {
  if (a === b) return true;
  const document = a.state.facet(editorContext)?.document;
  return document !== undefined && document === b.state.facet(editorContext)?.document;
}

interface Span {
  from: number;
  to: number;
}

/**
 * 트랜잭션이 `text` 를 통째로 넣고 `cut` 만 지우면 넣은 자리(바뀐 뒤 위치). 필터가 막거나 줄이거나 더 지웠으면 `undefined`.
 */
function landing(tr: Transaction, text: Text, cut: Span | undefined): number | undefined {
  let at: number | undefined;
  let outside = false;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (inserted.eq(text)) at = fromB;
    if (toA > fromA && !(cut && fromA >= cut.from && toA <= cut.to)) outside = true;
  });
  const length = tr.startState.doc.length + text.length - (cut ? cut.to - cut.from : 0);
  return !outside && tr.newDoc.length === length ? at : undefined;
}

/** 가장자리에서 이 그림에 굴릴 거리. */
function edgeStep(low: number, high: number, at: number): number {
  if (at < low || at > high) return 0;
  if (at < low + SCROLL_EDGE) return -SCROLL_STEP;
  return at > high - SCROLL_EDGE ? SCROLL_STEP : 0;
}

/** 고른 글을 누른 뒤 뗄 때까지. */
class TextDrag {
  private dragging = false;
  private point: Point;
  private copy = false;
  private over: EditorView | undefined;
  private frame: number | undefined;
  private readonly win: Window;
  /** 끌기 시작할 때 원본의 글과, 그중 끄는 글. */
  private readonly doc: Text;
  private readonly text: Text;

  constructor(
    private readonly view: EditorView,
    private readonly start: Point,
    private readonly pointerId: number | undefined,
    private readonly range: Span,
    private readonly done: () => void,
  ) {
    this.doc = view.state.doc;
    this.text = this.doc.slice(range.from, range.to);
    this.point = start;
    this.win = view.dom.ownerDocument.defaultView!;
    this.win.addEventListener("pointermove", this.move, true);
    this.win.addEventListener("pointerup", this.up, true);
    this.win.addEventListener("pointercancel", this.stop, true);
    this.win.addEventListener("keydown", this.key, true);
    this.win.addEventListener("keyup", this.key, true);
    this.win.addEventListener("blur", this.stop);
  }

  /** 놓지 않고 끝낸다. */
  readonly stop = () => {
    this.win.removeEventListener("pointermove", this.move, true);
    this.win.removeEventListener("pointerup", this.up, true);
    this.win.removeEventListener("pointercancel", this.stop, true);
    this.win.removeEventListener("keydown", this.key, true);
    this.win.removeEventListener("keyup", this.key, true);
    this.win.removeEventListener("blur", this.stop);
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    if (this.over) show(this.over, null);
    this.over = undefined;
    this.done();
  };

  private mine(e: PointerEvent) {
    return this.pointerId === undefined || e.pointerId === this.pointerId;
  }

  private readonly move = (e: PointerEvent) => {
    if (!this.mine(e)) return;
    this.point = point(e);
    this.copy = copies(e);
    if (!this.dragging) {
      const { x, y } = this.point;
      if (Math.hypot(x - this.start.x, y - this.start.y) < DRAG_THRESHOLD) return;
      this.dragging = true;
    }
    e.preventDefault();
    this.aim();
    this.frame ??= this.win.requestAnimationFrame(this.scroll);
  };

  private readonly up = (e: PointerEvent) => {
    if (!this.mine(e)) return;
    this.point = point(e);
    this.copy = copies(e);
    if (!this.dragging) {
      this.stop();
      const at = this.view.posAndSideAtCoords(this.point, false);
      this.view.dispatch({
        selection: EditorSelection.cursor(at.pos, at.assoc),
        userEvent: "select.pointer",
      });
      return;
    }
    const target = this.target();
    const { copy } = this;
    this.stop();
    if (target) this.drop(target.view, target.pos, copy || this.view.state.readOnly);
  };

  private readonly key = (e: KeyboardEvent) => {
    if (!this.dragging) return;
    if (e.type === "keydown" && e.key === "Escape" && !isComposingKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      this.stop();
      return;
    }
    this.copy = copies(e);
    this.aim();
  };

  /** 포인터 아래에서 놓을 수 있는 편집기와 자리. */
  private target(): { view: EditorView; pos: number } | undefined {
    const el = this.win.document.elementFromPoint(this.point.x, this.point.y);
    const content = el?.closest<HTMLElement>(".cm-content") ?? undefined;
    const view = content && EditorView.findFromDOM(content);
    if (!view || view.state.readOnly || view.state.field(dropField, false) === undefined)
      return undefined;
    const pos = view.posAtCoords(this.point, false);
    const { from, to } = this.range;
    if (!this.copy && sameDocument(view, this.view) && pos >= from && pos <= to) return undefined;
    return { view, pos };
  }

  private aim() {
    const target = this.target();
    if (this.over && this.over !== target?.view) show(this.over, null);
    this.over = target?.view;
    if (target) show(target.view, { pos: target.pos, copy: this.copy || this.view.state.readOnly });
  }

  private readonly scroll = () => {
    this.frame = undefined;
    const scroller = this.over?.scrollDOM;
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    const x = edgeStep(box.left, box.right, this.point.x);
    const y = edgeStep(box.top, box.bottom, this.point.y);
    const before = [scroller.scrollLeft, scroller.scrollTop];
    if (x !== 0) scroller.scrollLeft += x;
    if (y !== 0) scroller.scrollTop += y;
    if (scroller.scrollLeft === before[0] && scroller.scrollTop === before[1]) return;
    this.aim();
    this.frame ??= this.win.requestAnimationFrame(this.scroll);
  };

  private drop(target: EditorView, pos: number, copy: boolean) {
    const failed = this.view.state.facet(editorContext)?.onDropFailed;
    const before = target.state.doc;
    let moved = false;
    try {
      moved = this.transfer(target, pos, copy);
    } finally {
      // 오류가 났어도 알린다. 오류는 그대로 올라가 로그에 남는다.
      if (!moved) failed?.(target.state.doc.eq(before) ? "refused" : "kept");
    }
  }

  /** 글을 넣고, 다른 문서로 옮기는 것이면 원본에서 지운다. 시킨 대로 다 됐는가. */
  private transfer(target: EditorView, pos: number, copy: boolean): boolean {
    const { range, text } = this;
    const here = !copy && sameDocument(target, this.view);
    if (here && !target.state.doc.eq(this.doc)) return false;
    if (!copy && !here && !this.removal()) return false;
    target.focus();
    const insert = { from: pos, insert: text };
    const changes = target.state.changes(here ? [range, insert] : insert);
    const tr = target.state.update({
      changes,
      selection: { anchor: changes.mapPos(pos, -1), head: changes.mapPos(pos, 1) },
      scrollIntoView: true,
      userEvent: here ? "move.drop" : "input.drop",
      annotations: isolateHistory.of("full"),
    });
    const at = landing(tr, text, here ? range : undefined);
    if (at === undefined) return false;
    target.dispatch(tr);
    // 뷰의 `dispatchTransactions` 가 받지 않았을 수도 있다 — 문서에서 본다.
    if (!target.state.doc.slice(at, at + text.length).eq(text)) return false;
    if (copy || here) return true;
    const removal = this.removal();
    if (!removal) return false;
    this.view.dispatch(removal);
    return true;
  }

  /** 원본에서 끌던 글만 지우는 트랜잭션. 원본이 끌기 시작할 때와 다르거나 필터가 막으면 `undefined`. */
  private removal(): Transaction | undefined {
    const { state } = this.view;
    if (!state.doc.eq(this.doc)) return undefined;
    const tr = state.update({
      changes: this.range,
      userEvent: "delete.drop",
      annotations: isolateHistory.of("full"),
    });
    return landing(tr, Text.empty, this.range) === undefined ? undefined : tr;
  }
}

const mac = () => keymapPlatform(navigator.userAgent) === "mac";
const copies = (e: MouseEvent | KeyboardEvent) => (mac() ? e.altKey : e.ctrlKey);

const dragging = ViewPlugin.fromClass(
  class {
    private drag: TextDrag | undefined;
    /** 마지막으로 누른 포인터 — `mousedown` 에는 id 가 없다. */
    private pointerId: number | undefined;

    constructor(private readonly view: EditorView) {}

    press(e: PointerEvent) {
      this.pointerId = e.pointerId;
    }

    /** 누르기를 끌기로 받았는가. */
    begin(e: MouseEvent): boolean {
      this.drag?.stop();
      const { view } = this;
      const { ranges, main } = view.state.selection;
      if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey)
        return false;
      if (ranges.length !== 1 || main.empty || view.compositionStarted) return false;
      if (!onSelectedText(view, main, point(e))) return false;
      const { from, to } = main;
      if (!view.hasFocus) view.focus();
      this.drag = new TextDrag(
        view,
        point(e),
        this.pointerId,
        { from, to },
        () => (this.drag = undefined),
      );
      return true;
    }

    update(u: ViewUpdate) {
      // 갱신 안에서는 dispatch 할 수 없다.
      const { drag } = this;
      if (u.docChanged && drag) queueMicrotask(drag.stop);
    }

    destroy() {
      this.drag?.stop();
    }
  },
  {
    eventObservers: {
      pointerdown(e) {
        this.press(e);
      },
    },
    eventHandlers: {
      mousedown(e) {
        return this.begin(e);
      },
      dragstart: () => true,
    },
  },
);

export const textDrag: EditorFeature = {
  id: "textDrag",
  extension: () => [
    dropField,
    dropMark,
    dragging,
    EditorView.baseTheme({
      "&[data-text-drop=move] .cm-content": { cursor: "default" },
      "&[data-text-drop=copy] .cm-content": { cursor: "copy" },
    }),
  ],
};
