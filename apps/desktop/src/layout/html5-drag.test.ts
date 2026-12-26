// 앱의 웹뷰에는 HTML5 끌기(dragstart · dragover · drop)가 오지 않는다(dock-drag.ts 머리 주석). 일반 브라우저와 happy-dom 에서는 되어
// 화면 시험이 통과하므로, 코드에 다시 들어오는 것을 여기서 막는다.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** 주석을 뺀 코드. 문자열 안의 `//` 뒤도 빠지지만 찾는 것은 그 자리에 없다. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => ({
    file: relative(SRC, join(SRC, file)).split(sep).join("/"),
    text: code(readFileSync(join(SRC, file), "utf8")),
  }))
  .filter(({ file }) => file !== "layout/html5-drag.test.ts");

const isTest = (file: string) => /\.test\.tsx?$/.test(file) || file.startsWith("test-support/");
const using = (pattern: RegExp, tests = false) =>
  files
    .filter(({ file, text }) => (tests || !isTest(file)) && pattern.test(text))
    .map((f) => f.file);

it("reads the app's code", () => {
  expect(files.length).toBeGreaterThan(300);
});

// 이미지 · 단추의 `draggable={false}` 는 브라우저가 스스로 시작하는 끌기를 끄는 것이라 괜찮다.
const HTML5_DRAG =
  /\bdraggable(?!=\{false\})\b(?=[\s=>:.])|\bonDrag(Start|Enter|Leave|End)?(Capture)?=|\bonDragOver=\{|\bonDrop=\{|["'`]drag(start|enter|over|leave|end)["'`]|\baddEventListener\(\s*["'`]drop["'`]|\bnew DragEvent\b|\.dataTransfer\b/;

it("uses no HTML5 drag and drop, in tests either", () => {
  // 브라우저가 스스로 시작한 끌기를 막는지 보느라 `dragstart` 를 흘린다.
  const allowed = ["editor/extensions/text-drag.test.ts"];
  expect(using(HTML5_DRAG, true).filter((file) => !allowed.includes(file))).toEqual([]);
});

it.each([
  "<li draggable onClick={x}>",
  "<li draggable={true}>",
  "el.draggable = true;",
  "<li onDragStart={x}>",
  "<li onDrop={x}>",
  'el.addEventListener("dragover", x)',
  'el.addEventListener("drop", x)',
  "e.dataTransfer.files",
])("would notice %s", (line) => {
  expect(HTML5_DRAG.test(line)).toBe(true);
});

it.each([
  "<img draggable={false} />",
  "native.onDragOver(listener)",
  "onDrop: (to) => drop(to)",
  'payload.type === "drop"',
])("lets %s through", (line) => {
  expect(HTML5_DRAG.test(line)).toBe(false);
});

// dockview 의 기본은 HTML5 끌기다. 설정을 갖춘 DockView 만 연다.
it("opens dockview only through DockView", () => {
  expect(using(/<(Dockview|Gridview|Paneview|Splitview)React\b/)).toEqual(["layout/dock-view.tsx"]);
  expect(using(/\bcreate(Dockview|Paneview)\(/)).toEqual([]);
});
// @develma/ui 의 순서 바꾸는 목록도 HTML5 끌기다(docs/design/21-ui-migration.md).
it("does not use the reorder list of @develma/ui", () => {
  expect(using(/\bReorderList\b/)).toEqual([]);
});
