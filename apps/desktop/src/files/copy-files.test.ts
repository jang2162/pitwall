// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { captureCopies } from "../test-support/copied-files";
import { copyFiles } from "./copy-files";
import { installPasteNames, readClipboardText } from "./paste-names";

let undo: (() => unknown)[] = [];
afterEach(() => {
  for (const off of undo) off();
  undo = [];
  document.body.innerHTML = "";
});

function capture(answers?: Record<string, unknown>) {
  const { copied, restore } = captureCopies(answers);
  undo.push(restore);
  return copied;
}

describe("copyFiles", () => {
  it("sends the files in order, and those inside a picked folder by name only", async () => {
    const copied = capture();
    await copyFiles([
      { name: "src", path: "/w/src", worktree: "/w" },
      { name: "a.ts", path: "/w/src/a.ts", worktree: "/w" },
      { name: "src-b", path: "/w/src-b", worktree: "/w" },
      { name: "old.ts" },
    ]);
    expect(copied).toEqual([
      [
        { name: "src", path: "/w/src", worktree: "/w" },
        { name: "a.ts" },
        { name: "src-b", path: "/w/src-b", worktree: "/w" },
        { name: "old.ts" },
      ],
    ]);
  });

  it("quotes a name that would become two lines but keeps its path", async () => {
    const copied = capture();
    const told = await copyFiles([{ name: "a\nb", path: "/w/a\nb" }]);
    expect(copied).toEqual([[{ name: '"a\\nb"', path: "/w/a\nb" }]]);
    expect(told).toEqual({ quoted: 1, hidden: 0 });
  });
});

/** WebKit 이 주는 꼴: 파일이 든 클립보드는 글을 숨긴다. */
function paste(target: Element, { files, text }: { files: boolean; text: string }) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { types: files ? ["Files"] : ["text/plain"], getData: () => text },
  });
  target.dispatchEvent(event);
  return event;
}

describe("pasting copied files as text", () => {
  const setup = (names: string | null) => {
    capture({ copied_names: names });
    document.body.innerHTML =
      '<div class="cm-editor"><p id="editor"></p></div><div class="xterm"><textarea id="term"></textarea></div><input id="field">';
    undo.push(installPasteNames());
    const pasted: string[] = [];
    for (const el of document.querySelectorAll("[id]"))
      el.addEventListener("paste", (e) =>
        pasted.push(`${el.id}:${(e as ClipboardEvent).clipboardData!.getData("text/plain")}`),
      );
    return { pasted, at: (id: string) => document.getElementById(id)! };
  };

  it("gives the names to an editor and a terminal", async () => {
    const { pasted, at } = setup("a.ts\nb.ts");
    for (const id of ["editor", "term"]) {
      expect(paste(at(id), { files: true, text: "" }).defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(pasted.at(-1)).toBe(`${id}:a.ts\nb.ts`));
    }
    expect(pasted).toHaveLength(2);
  });

  it("leaves plain text and ordinary fields to the browser", () => {
    const { pasted, at } = setup("a.ts");
    expect(paste(at("editor"), { files: false, text: "hello" }).defaultPrevented).toBe(false);
    expect(paste(at("field"), { files: true, text: "" }).defaultPrevented).toBe(false);
    expect(pasted).toEqual(["editor:hello", "field:"]);
  });

  it("pastes nothing when another app put the files there", async () => {
    const { pasted, at } = setup(null);
    paste(at("editor"), { files: true, text: "" });
    await new Promise((r) => setTimeout(r, 5));
    expect(pasted).toEqual([]);
  });

  it("reads the names when the clipboard hides its text", async () => {
    capture({ copied_names: "a.ts" });
    const readText = vi.fn(async () => "");
    vi.stubGlobal("navigator", { clipboard: { readText } });
    undo.push(() => vi.unstubAllGlobals());
    expect(await readClipboardText()).toBe("a.ts");
    readText.mockResolvedValueOnce("typed");
    expect(await readClipboardText()).toBe("typed");
    readText.mockRejectedValueOnce(new Error("denied"));
    expect(await readClipboardText()).toBe("a.ts");
  });
});
