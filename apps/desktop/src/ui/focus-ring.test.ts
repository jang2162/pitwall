/// <reference types="node" />
// 키보드 포커스 표시(19-v1-plan V1-45, 10-ui §6): 브라우저 기본 링을 끈(`outline-none`) 요소는 다른 포커스 표시를 가져야 한다.
// 계산된 링 · 키로 옮긴 포커스는 헤드리스 WebKit 검사 페이지(perf/focus-check)로 본다 — happy-dom 은 CSS 를 계산하지 않고
// `:focus-visible` 을 가리지 않는다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buttonClass } from "./button";
import { FOCUS_RING_INSET } from "./focus-ring";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("FOCUS_RING_INSET", () => {
  it("draws the button's focus ring (same width and ui.accent) inside the box, only on focus-visible", () => {
    const classes = FOCUS_RING_INSET.split(" ");
    // 기본 링을 끄고, focus-visible 일 때만 실선을 다시 켠다(Tailwind 4 의 outline-none 은 선 모양을 none 으로 둔다).
    expect(classes).toEqual(
      expect.arrayContaining([
        "outline-none",
        "focus-visible:outline-solid",
        "focus-visible:outline-2",
        "focus-visible:-outline-offset-2",
        "focus-visible:outline-ui-accent",
      ]),
    );
    expect(classes.filter((c) => !c.startsWith("focus-visible:") && c !== "outline-none")).toEqual(
      [],
    );
    // 공용 단추와 같은 굵기 · 색(단추는 바깥, 영역은 안쪽).
    const button = buttonClass().split(" ");
    expect(button).toContain("focus-visible:outline-2");
    expect(button).toContain("focus-visible:outline-ui-accent");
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
  const files = sources(root).map((path) => ({
    path: relative(root, path).replaceAll("\\", "/"),
    lines: readFileSync(path, "utf8").split("\n"),
  }));

  /** 그 줄이 속한 JSX 요소의 이름(가장 가까운 앞쪽 `<이름`), 상수면 `const`. */
  function owner(lines: readonly string[], at: number): string {
    for (let i = at; i >= Math.max(0, at - 40); i--) {
      const line = lines[i]!;
      const tags = [...line.matchAll(/<([A-Za-z][\w.]*)/g)];
      if (tags.length > 0) return tags.at(-1)![1]!;
      if (/^\s*(export )?const [A-Z_]+ =/.test(line)) return "const";
    }
    return "?";
  }

  it("give every element that turns the browser focus ring off (`outline-none`) another focus indicator", () => {
    // 다른 표시로 치는 것:
    // - 같은 클래스에 `focus:` · `focus-visible:` · `focus-within:` 스타일(ui/focus-ring.ts 의 `FOCUS_RING_INSET` 포함)
    // - Radix 메뉴 항목: 키로 옮긴 항목을 칠한다(`data-[highlighted]:`)
    // - 글 칸(`input` · `textarea` · cmdk 의 `Command.Input`): 깜박이는 커서가 포커스 표시다
    // 파일 단위로 세면(같은 파일의 다른 요소에 focus 스타일이 있으면 통과) 가려지는 자리가 있어 줄 · 요소 단위로 본다.
    const TEXT_INPUTS = new Set(["input", "textarea", "Command.Input"]);
    const unmarked = files.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return [];
        if (!/(^|[\s"'`])outline-none([\s"'`]|$)/.test(line)) return [];
        if (/focus(-visible|-within)?:|FOCUS_RING_INSET/.test(line)) return [];
        if (line.includes("data-[highlighted]:")) return [];
        if (TEXT_INPUTS.has(owner(lines, i))) return [];
        return [`${path}:${i + 1}: <${owner(lines, i)}> ${line.trim()}`];
      }),
    );
    expect(unmarked).toEqual([]);
  });
});
