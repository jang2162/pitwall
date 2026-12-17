/// <reference types="node" />
// accent 글자(19-v1-plan V1-45, 10-ui §6): 글자로 쓰는 accent 는 `ui.accentText`(`text-ui-accent-text`)다. `ui.accent` 는 포커스 링 ·
// 강조 막대 · 테두리의 색이라 패널 위 글자 대비(4.5:1)에 못 미친다(다크 3.23, 라이트 4.03). 대비 자체는 theme/tokens.test.ts,
// 계산된 색은 헤드리스 WebKit 검사(perf/focus-check)가 본다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("webview sources", () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sources(join(dir, e.name))
        : /\.(tsx?|css)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const lines = sources(root).flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .map((line, i) => ({ at: `${relative(root, path).replaceAll("\\", "/")}:${i + 1}`, line })),
  );

  it("draw accent text with ui.accentText, not the ring and bar color ui.accent", () => {
    // `text-ui-accent` 뒤에 `-` 가 오면 다른 색이다(`-text` · `-foreground`). 변형이 붙은 꼴(`aria-pressed:text-ui-accent`)도 걸린다.
    const tailwind = lines.filter(({ line }) => /text-ui-accent(?![-\w])/.test(line));
    // CSS · CodeMirror 테마에서 글자색(`color`)으로 읽는 것. 테두리 · 링 · 배경(`outline` · `border` · `color-mix`)은 ui.accent 그대로다.
    const css = lines.filter(({ line }) =>
      /(^|[\s"{])color"?\s*:\s*"?var\(--pw-ui-accent\)/.test(line),
    );
    expect([...tailwind, ...css].map(({ at, line }) => `${at}: ${line.trim()}`)).toEqual([]);
  });
});
