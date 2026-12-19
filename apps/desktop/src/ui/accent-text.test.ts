/// <reference types="node" />
// 글자색의 뜻(19-v1-plan V1-45, 10-ui 「접근성 · 기타」). 강조색은 로고의 빨강이라 오류와 헷갈리기 쉽다 — 글자는 뜻마다 다른 토큰을 쓴다:
// - `ui.accentText`(`text-ui-accent-text`) — 링크 · 켠 토글 · 강조 글
// - `ui.danger`(`text-ui-danger`) — 오류 · 되돌릴 수 없는 행동, `ui.warning`(`text-ui-warning`) — 경고 · 사람이 할 일
// - `ui.accent` 는 포커스 링 · 강조 막대 · 테두리의 색이라 글자에 쓰지 않는다(4.5:1 을 지키지 않는다)
// 대비와 색조의 거리는 theme/tokens.test.ts, 계산된 색은 헤드리스 WebKit 검사(perf/focus-check)가 본다.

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
  const files = sources(root).map((path) => ({
    path: relative(root, path).replaceAll("\\", "/"),
    lines: readFileSync(path, "utf8").split("\n"),
  }));
  const lines = files.flatMap(({ path, lines }) =>
    lines.map((line, i) => ({ at: `${path}:${i + 1}`, line })),
  );
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line);

  it("draw accent text with ui.accentText, not the ring and bar color ui.accent", () => {
    // `text-ui-accent` 뒤에 `-` 가 오면 다른 색이다(`-text` · `-foreground`). 변형이 붙은 꼴(`aria-pressed:text-ui-accent`)도 걸린다.
    const tailwind = lines.filter((l) => /text-ui-accent(?![-\w])/.test(l.line));
    // CSS · CodeMirror 테마에서 글자색(`color`)으로 읽는 것. 테두리 · 링 · 배경(`outline` · `border` · `color-mix`)은 ui.accent 그대로다.
    const css = lines.filter(({ line }) =>
      /(^|[\s"{])color"?\s*:\s*"?var\(--pw-ui-accent\)/.test(line),
    );
    expect([...tailwind, ...css].map(({ at, line }) => `${at}: ${line.trim()}`)).toEqual([]);
  });

  it("draw alerts with the error or warning color, not the accent color", () => {
    // `role="alert"` 이 붙은 여는 태그의 클래스를 본다(그 줄부터 태그가 닫히는 줄까지). 클래스가 상수로 오면 상수 정의 줄을 본다 — 아래.
    const tagged = files.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) => {
        if (isComment(line) || !/role="alert"/.test(line)) return [];
        let end = i;
        while (end < lines.length - 1 && end < i + 12 && !/>\s*$|>[^=]/.test(lines[end]!)) end++;
        const tag = lines.slice(i, end + 1).join("\n");
        return /(text|border)-ui-accent/.test(tag) ? [`${path}:${i + 1}`] : [];
      }),
    );
    const constants = lines.filter((l) => /const (ALERT|ERROR|WARNING)\b.*ui-accent/.test(l.line));
    expect([...tagged, ...constants.map((l) => l.at)]).toEqual([]);
  });

  it("use only color classes that styles.css defines", () => {
    // Tailwind 는 모르는 색 클래스에 아무것도 만들지 않는다 — `text-ui-error` 로 적은 오류 글이 본문 색으로 나왔다.
    const styles = files.find((f) => f.path === "styles.css")!.lines.join("\n");
    const defined = new Set([...styles.matchAll(/--color-([a-z-]+):/g)].map((m) => m[1]));
    const used = lines.flatMap(({ at, line }) =>
      isComment(line)
        ? []
        : [
            ...line.matchAll(
              /(?<![\w-])(?:text|bg|border(?:-[trblxy])?|ring|outline|fill|stroke|accent|caret|decoration)-((?:ui|git|db|editor)-[a-z-]*[a-z])(?![\w-])/g,
            ),
          ].map((m) => ({ at, name: m[1]! })),
    );
    expect(used.length).toBeGreaterThan(100);
    // 글자 크기 토큰(`text-ui-sm` 등)은 색이 아니다.
    const size = /^ui-(xs|sm|base|lg)$/;
    expect(
      used
        .filter((u) => !size.test(u.name) && !defined.has(u.name))
        .map((u) => `${u.at}: ${u.name}`),
    ).toEqual([]);
  });
});
