/// <reference types="node" />
// 키보드 포커스 표시(19-v1-plan V1-45, 10-ui 「접근성 · 기타」): 브라우저 기본 링을 끈(`outline-none`) 요소는 다른 포커스 표시를 가져야 한다.
// 계산된 링 · 키로 옮긴 포커스는 헤드리스 WebKit 검사 페이지(perf/focus-check)로 본다 — happy-dom 은 CSS 를 계산하지 않고
// `:focus-visible` 을 가리지 않는다.
//
// 아래 원본 가드가 보지 않는 것(통과가 「표시가 있다」 는 보증이 아니다):
// - CSS 파일 · CodeMirror 테마 객체(`EditorView.theme` · `baseTheme`)의 `outline: none` — Tailwind 클래스 `outline-none` 만 센다
// - `outline-none` 이 없는 요소 — 브라우저 기본 링이 뜨는 것으로 본다(잘리는지는 보지 않는다. 툴 윈도우 뿌리는 따로 본다)
// - 줄 단위로 본다: 한 줄에 요소가 둘이면 다른 요소의 표시로 통과한다
// - 글 칸이 둘러싼 줄의 `has-[>input:focus]:` 로 통과할 때, 그 줄이 정말 이 칸의 부모인지는 보지 않는다(40줄 안에 있는지만)
// - `FOCUS_FRAME_CHILD` 를 쓴 영역의 감싸개는 파일 안의 `FOCUS_FRAME` 수로만 견준다(그 영역의 부모인지는 헤드리스 검사와, LSP 위치
//   목록은 lsp/navigation-window.test.tsx 가 본다)
// - 포커스 때 지우는 클래스로 빼는 것은 `outline-none|hidden|0|transparent` · `ring-0` · `border-transparent` · `shadow-none` 뿐이다 —
//   다른 「지우는」 꼴(`focus:opacity-0`, 임의 값 등)은 표시로 친다
// - 클래스가 런타임에 조립되면(상수를 거쳐 다른 파일로) 그 상수의 이름(`FOCUS_RING_INSET` 등)만 알아본다

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DOM_BUTTON } from "./button";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD, FOCUS_RING_STRONG, FOCUS_RING_INSET } from "./focus-ring";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Tailwind 클래스를 변형들과 유틸리티로 나눈다 — 대괄호 안의 `:`(`has-[>input:focus]`)는 가르지 않는다. */
function splitClass(cls: string): { variants: string[]; utility: string } {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < cls.length; i++) {
    const c = cls[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) {
      parts.push(cls.slice(start, i));
      start = i + 1;
    }
  }
  return { variants: parts, utility: cls.slice(start) };
}

/** 포커스에 걸린 변형(`focus:` · `focus-visible:` · `focus-within:` · `has-[…:focus…]:`)으로 무언가를 **그리는** 클래스인가. */
function isFocusIndicator(cls: string): boolean {
  const { variants, utility } = splitClass(cls);
  if (!variants.some((v) => /^(focus(-visible|-within)?|has-\[.*:focus(-visible)?\])$/.test(v))) {
    return false;
  }
  // 포커스 때 지우거나 투명하게 하는 것은 표시가 아니다(링 · 테두리 · 그림자 · 외곽선).
  return !/^-?(outline-(none|hidden|0|transparent)|ring-0|border-transparent|shadow-none)$/.test(
    utility,
  );
}

const classesOf = (line: string): string[] => line.split(/[\s"'`{}$]+/).filter(Boolean);

describe("isFocusIndicator", () => {
  it("counts classes that draw on focus and not ones that turn the ring off", () => {
    expect(isFocusIndicator("focus:border-ui-accent")).toBe(true);
    expect(isFocusIndicator("focus-visible:after:block")).toBe(true);
    expect(isFocusIndicator("has-[>input:focus]:border-ui-accent")).toBe(true);
    expect(isFocusIndicator("has-[>:focus-visible]:after:block")).toBe(true);
    expect(isFocusIndicator("focus:outline-none")).toBe(false);
    expect(isFocusIndicator("focus-visible:outline-hidden")).toBe(false);
    expect(isFocusIndicator("focus:ring-0")).toBe(false);
    expect(isFocusIndicator("focus:border-transparent")).toBe(false);
    expect(isFocusIndicator("focus-visible:shadow-none")).toBe(false);
    expect(isFocusIndicator("focus:outline-transparent")).toBe(false);
    expect(isFocusIndicator("focus-visible:ring-2")).toBe(true);
    expect(isFocusIndicator("hover:bg-ui-hover")).toBe(false);
    expect(isFocusIndicator("outline-none")).toBe(false);
  });
});

describe("focus ring classes", () => {
  it("draw a thin ring inside the box, above the rows, only on focus-visible", () => {
    const ring = FOCUS_RING_INSET.split(" ");
    // 기본 링을 끄고, 위에 얹은 겹(::after)의 테두리를 focus-visible 일 때만 보인다.
    expect(ring).toEqual(
      expect.arrayContaining([
        "relative",
        "outline-none",
        "after:absolute",
        "after:inset-(--app-focus-inset)",
        "after:z-10",
        "after:pointer-events-none",
        "after:hidden",
        "after:border-(length:--app-focus-width)",
        "after:border-(color:--app-focus-line)",
        "focus-visible:after:block",
      ]),
    );
    // 포커스가 없을 때 보이는 것은 없다 — 겹을 보이는 것은 focus-visible 하나뿐이다.
    expect(ring.filter((c) => c.endsWith(":block"))).toEqual(["focus-visible:after:block"]);
    // 감싸개는 같은 겹을, 바로 안의 자식이 focus-visible 일 때 보인다.
    const frame = FOCUS_FRAME.split(" ");
    expect(frame.filter((c) => c.startsWith("after:"))).toEqual(
      ring.filter((c) => c.startsWith("after:")),
    );
    expect(frame.filter((c) => c.endsWith(":block"))).toEqual([
      "has-[>:focus-visible]:after:block",
    ]);
    expect(FOCUS_FRAME_CHILD).toBe("outline-none");
    // 단추는 칸보다 굵고 진하다(바깥 outline, 잘리는 자리는 안쪽 겹). 부품의 링 색은 theme/ui-theme.ts 가 잇는다.
    const button = DOM_BUTTON.split(" ");
    expect(button).toContain("focus-visible:outline-2");
    expect(button).toContain("focus-visible:outline-ui-accent");
    expect(FOCUS_RING_STRONG.split(" ")).toEqual(
      expect.arrayContaining(["after:border-2", "after:border-ui-accent"]),
    );
  });

  it("is half the accent at 1px, and the full accent at 2px when more contrast is asked for", () => {
    const css = readFileSync(join(root, "styles.css"), "utf8");
    const more = css.slice(css.indexOf("@media (prefers-contrast: more)"));
    const values = (text: string) =>
      Object.fromEntries(
        [...text.matchAll(/--app-focus-(line|width|inset): ([^;]+);/g)]
          .slice(0, 3)
          .map((m) => [m[1], m[2]]),
      );
    expect(values(css)).toEqual({
      line: "color-mix(in srgb, var(--pw-ui-accent) 50%, transparent)",
      width: "1px",
      inset: "1px",
    });
    expect(values(more)).toEqual({ line: "var(--pw-ui-accent)", width: "2px", inset: "0px" });
  });
});

describe("webview sources", () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sources(join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const files = sources(root).map((path) => {
    const text = readFileSync(path, "utf8");
    return { path: relative(root, path).replaceAll("\\", "/"), text, lines: text.split("\n") };
  });
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

  /** 그 줄이 속한 JSX 요소의 이름(가장 가까운 앞쪽 `<이름`), 상수면 `const`. */
  function owner(lines: readonly string[], at: number): string {
    for (let i = at; i >= Math.max(0, at - 40); i--) {
      const line = lines[i]!;
      const tags = [...line.matchAll(/<([A-Za-z][\w.]*)/g)];
      if (tags.length > 0) return tags.at(-1)![1]!;
      if (/^\s*(export )?const \w+\s*(:[^=]+)?=/.test(line)) return "const";
    }
    return "?";
  }

  /** 글 칸을 둘러싼 줄(앞쪽 40줄 안)이 칸의 포커스를 그리는가 — `has-[>input:focus]:` 꼴. */
  function rowShowsInputFocus(lines: readonly string[], at: number): boolean {
    for (let i = at; i >= Math.max(0, at - 40); i--) {
      if (classesOf(lines[i]!).some((c) => c.startsWith("has-[>") && isFocusIndicator(c))) {
        return true;
      }
    }
    return false;
  }

  it("give every element that turns the browser focus ring off (`outline-none`) another focus indicator", () => {
    // 다른 표시로 치는 것:
    // - 같은 줄에 포커스로 무언가를 그리는 클래스(`focus:border-ui-accent` 등 — `focus:outline-none` 은 치지 않는다)
    // - ui/focus-ring.ts 의 `FOCUS_RING_INSET`(`FOCUS_FRAME_CHILD` 는 글자 `outline-none` 이 없어 여기서 보지 않는다 — 아래 짝 시험)
    // - 글 칸(`input` · `textarea`): 테두리가 칸을 둘러싼 줄에 있으면 그 줄의 `has-[>input:focus]:` — 커서만으로는 치지 않는다
    // 파일 단위로 세면(같은 파일의 다른 요소에 focus 스타일이 있으면 통과) 가려지는 자리가 있어 줄 · 요소 단위로 본다.
    const unmarked = files.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) => {
        if (isComment(line)) return [];
        if (!/(^|[\s"'`])outline-none([\s"'`]|$)/.test(line)) return [];
        if (classesOf(line).some(isFocusIndicator)) return [];
        if (/FOCUS_RING_(INSET|STRONG|THIN)/.test(line)) return [];
        // 감싸개 안의 스크롤 영역에 주는 상수 자체 — 아래 짝 시험이 본다.
        if (path === "ui/focus-ring.ts" && /const FOCUS_FRAME_CHILD =/.test(line)) return [];
        const tag = owner(lines, i);
        if ((tag === "input" || tag === "textarea") && rowShowsInputFocus(lines, i)) return [];
        return [`${path}:${i + 1}: <${tag}> ${line.trim()}`];
      }),
    );
    expect(unmarked).toEqual([]);
  });

  it("put every scroll area that leaves its ring to a frame (`FOCUS_FRAME_CHILD`) inside a frame (`FOCUS_FRAME`)", () => {
    // 감싸개가 링을 그리는 스크롤 영역은 브라우저 링만 끈다 — 감싸개가 없으면 표시가 없다. 파일마다 쓰는 수를 견준다(import · 주석 밖).
    // 감싸개가 정말 그 영역의 바로 위 부모인지는 보지 않는다 — 헤드리스 검사(perf/focus-check)가 그린 링을 본다.
    const count = (lines: readonly string[], name: RegExp) =>
      lines.filter((l) => !isComment(l) && !/^\s*import\b/.test(l) && name.test(l)).length;
    const unframed = files.flatMap(({ path, lines }) => {
      const children = count(lines, /\bFOCUS_FRAME_CHILD\b/);
      const frames = count(lines, /\bFOCUS_FRAME\b(?!_)/);
      return children > frames
        ? [`${path}: ${children} FOCUS_FRAME_CHILD, ${frames} FOCUS_FRAME`]
        : [];
    });
    expect(files.some(({ lines }) => count(lines, /\bFOCUS_FRAME_CHILD\b/) > 0)).toBe(true);
    expect(unframed).toEqual([]);
  });

  it("draw the inset focus ring on the one tool window root (`data-tool-window`)", () => {
    // 뿌리는 `⌘1` 등이 포커스를 주는 곳이고, dockview 의 `.dv-groupview { overflow: hidden }` 이 바깥 링(브라우저 기본 포함)을
    // 자른다(V1-45 리뷰 F1) — 그래서 `outline-none` 이 없어도 안쪽 링을 가져야 한다. 여는 태그(다음 `>` 줄까지)를 본다.
    const roots = files.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) => {
        if (isComment(line) || !/\sdata-tool-window=\{/.test(line)) return [];
        let start = i;
        while (start > 0 && !/<[A-Za-z]/.test(lines[start]!)) start--;
        let end = i;
        while (end < lines.length - 1 && !/^\s*\/?>\s*$/.test(lines[end]!)) end++;
        const tag = lines.slice(start, end + 1).join("\n");
        return [{ at: `${path}:${i + 1}`, ringed: tag.includes("FOCUS_RING_INSET") }];
      }),
    );
    // 뿌리는 `ToolWindow` 래퍼 하나다 — 내용 컴포넌트는 뿌리를 따로 달지 않는다(머리가 뿌리 안에 들게, V1-46).
    expect(roots.map((r) => r.at.split(":")[0])).toEqual(["layout/project-window.tsx"]);
    expect(roots.filter((r) => !r.ringed).map((r) => r.at)).toEqual([]);
  });
});
