// 앱 코드가 전역 `document` · `window` 로 화면을 다루지 않는가. 그것은 늘 본 창이라, 에디터 탭의 새 창에서는 오류 없이 엉뚱한 창에 뜨거나 아무것도 듣지
// 못한다(app-windows.ts 머리 주석에 대신 쓸 것이 있다). 떠 있는 부품도 앱의 공용 부품(src/ui)으로만 띄운다 — `@develma/ui` 의 것을 바로 쓰면 본
// 창에 뜬다.

import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((name) => name.split(sep).join("/"))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  // 창을 고르는 곳, 화면 없는 측정 도구, 시험의 도구.
  .filter((name) => !/^window\/|^perf-|^test-support\/|testing\.ts$/.test(name));

const GLOBALS: readonly RegExp[] = [
  // 만들기는 전역 그대로 쓴다.
  /(?<![\w.$"'`-])document\.(?!create(?:Element|ElementNS|TextNode|DocumentFragment|TreeWalker)\b)/,
  /\bDocument\s*=\s*document\b|\bdoc\s*=\s*document\b|\(document as\b/,
  /(?<![\w.$"'`-])window\.(?:addEventListener|removeEventListener|innerWidth|innerHeight|devicePixelRatio|matchMedia|getSelection|getComputedStyle|visualViewport|document)\b/,
  /(?<![\w.$])(?:getSelection|addEventListener|innerWidth|innerHeight)\b(?=\s*\(|\s*[-+*/<>)])/,
];

/** 자리를 스스로 잡는 부품. */
const FLOATING =
  /\b(?:Dialog|ConfirmDialog|ModalShell|Drawer|Sheet|Menu|ContextMenu|ContextMenuPopup|Popover|PopoverContent|Tooltip|HoverCard|Select|Combobox|DatePicker|ColorPicker|SplitButton|CommandPalette|useConfirm)\b/;
/** git 로그의 필터. 툴 윈도우라 본 창에만 있다. */
const ONLY_IN_THE_PAGE = new Set(["git/log/filter-bar.tsx"]);

/** 주석을 빈칸으로. 줄은 그대로 둔다. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

export function globalsIn(text: string): number[] {
  return code(text)
    .split("\n")
    .flatMap((line, i) => (GLOBALS.some((rule) => rule.test(line)) ? [i + 1] : []));
}

export function floatingIn(text: string): string[] {
  return [...code(text).matchAll(/import\s*\{([^}]*)\}\s*from\s*"@develma\/ui"/g)]
    .flatMap((m) => m[1]!.split(","))
    .map((name) => name.trim())
    .filter((name) => !name.startsWith("type ") && FLOATING.test(name));
}

const read = (name: string) => readFileSync(join(SRC, name), "utf8");

describe("the app code", () => {
  it("picks the window it draws in", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap((f) => globalsIn(read(f)).map((line) => `${f}:${line}`))).toEqual([]);
  });

  it("opens what floats through src/ui", () => {
    const outside = files.filter((f) => !f.startsWith("ui/") && !ONLY_IN_THE_PAGE.has(f));
    expect(outside.flatMap((f) => floatingIn(read(f)).map((name) => `${f}: ${name}`))).toEqual([]);
  });
});

describe("the check", () => {
  it("sees the globals", () => {
    for (const line of [
      "document.activeElement",
      "createPortal(x, document.body)",
      "  document.addEventListener('keydown', f)",
      "f(doc: Document = document) {}",
      "window.addEventListener('blur', f);",
      "const w = window.innerWidth;",
      "if (!getSelection()?.isCollapsed) return;",
    ])
      expect(globalsIn(line), line).toEqual([1]);
  });

  it("leaves the rest", () => {
    for (const line of [
      'const el = document.createElement("div");',
      "// document.body 에 붙인다",
      'client.call("lsp.document.open", x)',
      "view.dom.ownerDocument.body",
      "pageWindow.addEventListener('blur', f)",
      "projectIdFromQuery(window.location.search)",
      "win.innerWidth",
    ])
      expect(globalsIn(line), line).toEqual([]);
  });

  it("sees a floating part of the library", () => {
    expect(floatingIn('import { Field, Popover, type MenuProps } from "@develma/ui";')).toEqual([
      "Popover",
    ]);
  });
});
