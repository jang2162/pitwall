// 멀티 커서의 기본 키(10-ui 「기본 단축키 (IntelliJ 기준)」 의 「멀티 커서」, 15-m4-plan M4-14)가 플랫폼마다 표의 키인지 본다. 겹침은 keymap/default-keymap.test.ts.
import { readFileSync } from "node:fs";

import { formatSequence, type Platform } from "@pitwall/keymap";
import { describe, expect, it } from "vitest";

import { chooseDefaultKeymap } from "../keymap/default-keymap";
import { multiCursorActions } from "./multi-cursor-actions";

const label = (platform: Platform, action: string) =>
  chooseDefaultKeymap(undefined, platform)
    .bindings.filter((b) => b.action === action)
    .map((b) => `${formatSequence(b.sequence, platform)} [${b.when ?? ""}]`);

describe("multi-cursor default keys", () => {
  it.each([
    ["editor.selectNextOccurrence", "⌃G", "Alt+J"],
    ["editor.skipOccurrence", "⌘G", "F3"],
    ["editor.unskipOccurrence", "⇧⌘G", "Shift+F3"],
    ["editor.addCursorsToLineEnds", "⌥⇧G", "Alt+Shift+G"],
    ["editor.unselectOccurrence", "⌃⇧G", "Alt+Shift+J"],
    ["editor.selectAllOccurrences", "⌃⌘G", "Ctrl+Alt+Shift+J"],
    ["editor.addCursorAbove", "⌥⌥↑", "Ctrl Ctrl+↑"],
    ["editor.addCursorBelow", "⌥⌥↓", "Ctrl Ctrl+↓"],
    ["editor.toggleColumnMode", "⇧⌘8", "Alt+Shift+Insert"],
    ["editor.singleCursor", "⎋", "Esc"],
  ])("binds %s to the 10-ui key in the editor text", (action, mac, other) => {
    expect(label("mac", action)).toEqual([`${mac} [editorFocus]`]);
    expect(label("win", action)).toEqual([`${other} [editorFocus]`]);
    expect(label("linux", action)).toEqual([`${other} [editorFocus]`]);
  });
});

// 화면은 「커서」 라 하지만 IntelliJ 를 쓰던 사람은 「캐럿」 으로 찾는다.
it("can be found as carets and cursors, and are all in the Edit menu", () => {
  const actions = multiCursorActions({ workspace: {} as never, strings: {} as never });
  for (const { id, keywords } of actions)
    for (const word of ["캐럿", "커서", "Multiple Carets", "Multiple Cursors"])
      expect(keywords, id).toContain(word);
  const menu = readFileSync(new URL("../../src-tauri/src/menu.rs", import.meta.url), "utf8");
  const items = menu.slice(
    menu.indexOf("const CARET_ITEMS"),
    menu.indexOf("];", menu.indexOf("const CARET_ITEMS")),
  );
  expect([...items.matchAll(/"(editor\.\w+)"/g)].map((m) => m[1]!).sort()).toEqual(
    actions.map((a) => a.id).sort(),
  );
});
