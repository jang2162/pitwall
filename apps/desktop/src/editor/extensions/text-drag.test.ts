// @vitest-environment happy-dom
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditorFeatureContext } from ".";
import { editorContext } from "./context";
import { dropField, textDrag } from "./text-drag";

// happy-dom 은 레이아웃을 하지 않는다. 편집기마다 100px 폭의 자리를 주고 글자 하나를 1px 로 친다: x = 편집기 × 100 + 위치.
const views: EditorView[] = [];

// happy-dom 은 `selectionchange` 를 고른 자리에서 바로 보내 CodeMirror 의 갱신 안에서 다시 갱신하게 한다. 브라우저는 나중에 보낸다.
document.addEventListener("selectionchange", (e) => e.stopImmediatePropagation(), true);

function editor(path: string, doc: string, { readOnly = false } = {}): EditorView {
  const context = { path } as EditorFeatureContext;
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        editorContext.of(context),
        textDrag.extension(context),
        EditorState.readOnly.of(readOnly),
        EditorState.allowMultipleSelections.of(true),
      ],
    }),
  });
  const left = views.push(view) * 100 - 100;
  const pos = (x: number) => Math.min(Math.max(0, x - left), view.state.doc.length);
  view.posAtCoords = ((at: { x: number }) => pos(at.x)) as EditorView["posAtCoords"];
  view.posAndSideAtCoords = ((at: { x: number }) => ({
    pos: pos(at.x),
    assoc: 1,
  })) as EditorView["posAndSideAtCoords"];
  view.coordsAtPos = () => null;
  return view;
}

const alt = { altKey: true, ctrlKey: true };

function fire(type: string, x: number, init: PointerEventInit = {}) {
  const view = views[Math.floor(x / 100)];
  const target = view?.contentDOM ?? document.body;
  document.elementFromPoint = () => target;
  const at = { bubbles: true, cancelable: true, clientX: x, clientY: 5, pointerId: 1, ...init };
  target.dispatchEvent(
    type.startsWith("pointer")
      ? new PointerEvent(type, at)
      : new MouseEvent(type, { detail: 1, ...at }),
  );
}
function press(x: number, init: PointerEventInit = {}) {
  fire("pointerdown", x, init);
  fire("mousedown", x, init);
}
const drag = (from: number, to: number, end: PointerEventInit = {}) => {
  press(from);
  fire("pointermove", from + 10);
  fire("pointermove", to, end);
  fire("pointerup", to, end);
};
const select = (view: EditorView, from: number, to: number) =>
  view.dispatch({ selection: { anchor: from, head: to } });
const text = (view: EditorView) => view.state.doc.toString();
const escape = () =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );

let a: EditorView;
beforeEach(() => {
  a = editor("/a", "one two three");
  select(a, 0, 4);
});
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.restoreAllMocks();
});

describe("dragging selected text", () => {
  it("moves it, keeps it selected and comes back with one undo", () => {
    drag(2, 13);
    expect(text(a)).toBe("two threeone ");
    expect(a.state.selection.main).toMatchObject({ from: 9, to: 13 });
    undo(a);
    expect(text(a)).toBe("one two three");
  });

  it("copies when the modifier is down at the release", () => {
    drag(2, 13, alt);
    expect(text(a)).toBe("one two threeone ");
  });

  it("shows where it will land, and whether it copies", () => {
    press(2);
    fire("pointermove", 12);
    expect(a.state.field(dropField)).toEqual({ pos: 12, copy: false });
    fire("pointermove", 11, alt);
    expect(a.state.field(dropField)).toEqual({ pos: 11, copy: true });
    expect(a.dom.dataset.textDrop).toBe("copy");
    escape();
    expect(a.state.field(dropField)).toBeNull();
    fire("pointerup", 11);
  });

  it("does nothing inside the selection itself", () => {
    select(a, 0, 13);
    drag(1, 12);
    expect(text(a)).toBe("one two three");
    expect(a.state.selection.main).toMatchObject({ from: 0, to: 13 });
  });

  it("puts the cursor where a press that barely moves was made", () => {
    press(2);
    fire("pointermove", 4);
    fire("pointerup", 2);
    expect(a.state.selection.main).toMatchObject({ from: 2, to: 2 });
    expect(text(a)).toBe("one two three");
  });

  it.each([
    ["Escape", escape],
    ["the window losing focus", () => window.dispatchEvent(new Event("blur"))],
  ])("moves nothing after %s", (_name, giveUp) => {
    press(2);
    fire("pointermove", 12);
    giveUp();
    fire("pointermove", 13);
    fire("pointerup", 13);
    expect(text(a)).toBe("one two three");
    expect(a.state.selection.main).toMatchObject({ from: 0, to: 4 });
  });

  it("moves nothing when it is let go outside an editor", () => {
    drag(2, 950);
    expect(text(a)).toBe("one two three");
  });

  it("gives up when the document changes under it", async () => {
    press(2);
    fire("pointermove", 12);
    a.dispatch({ changes: { from: 0, insert: "X" } });
    await Promise.resolve();
    fire("pointerup", 13);
    expect(text(a)).toBe("Xone two three");
  });
});

describe("between editors", () => {
  it("moves to another document, each with its own undo", () => {
    const b = editor("/b", "other");
    drag(2, 105);
    expect([text(a), text(b)]).toEqual(["two three", "otherone "]);
    undo(b);
    undo(a);
    expect([text(a), text(b)]).toEqual(["one two three", "other"]);
  });

  it("does not drop into a read-only document, and only copies out of one", () => {
    const locked = editor("/r", "locked", { readOnly: true });
    drag(2, 103);
    expect([text(a), text(locked)]).toEqual(["one two three", "locked"]);
    select(locked, 0, 6);
    drag(101, 13);
    expect([text(a), text(locked)]).toEqual(["one two threelocked", "locked"]);
  });
});

describe("presses left to the editor", () => {
  const starts = () => {
    fire("pointermove", 12);
    const started = a.state.field(dropField) !== null;
    escape();
    fire("pointerup", 12);
    return started;
  };
  it.each([
    ["the right button", { button: 2 }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["Command", { metaKey: true }],
    ["a double click", { detail: 2 }],
  ])("does not start with %s", (_name, init) => {
    press(2, init);
    expect(starts()).toBe(false);
  });

  it("does not start with several cursors, outside the selection or while composing", () => {
    press(8);
    expect(starts()).toBe(false);
    select(a, 0, 4);
    vi.spyOn(a, "compositionStarted", "get").mockReturnValue(true);
    press(2);
    expect(starts()).toBe(false);
    vi.restoreAllMocks();
    a.dispatch({
      selection: EditorSelection.create([EditorSelection.range(0, 4), EditorSelection.range(5, 6)]),
    });
    press(2);
    expect(starts()).toBe(false);
  });

  // 브라우저가 스스로 시작한 끌기는 앱에서 놓을 수 없고 마우스 사건만 끊는다.
  it("stops the browser's own drag", () => {
    const event = new Event("dragstart", { bubbles: true, cancelable: true });
    a.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
