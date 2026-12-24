/// <reference types="node" />
// 줄 사이 규칙(Tailwind 의 `divide` · `space`)과 `group-last` 를 소스에 쓰지 않는다. WebKit 에서는 그런 규칙 하나가 있는 것만으로 `body` 에
// 무엇이 붙을 때마다 문서 전체의 스타일을 다시 계산한다. `:not` 안에 첫째 · 끝 자식을 넣은 꼴은 창 위에 창을 띄웠다 닫은 뒤 같아진다. 줄 사이의 선은 `DIVIDED`(settings/parts.tsx), 간격은 `gap` 이다.
// Tailwind 는 시험 파일의 글도 읽어 규칙을 만들므로, 막는 이름을 여기에 붙여 쓰지 않는다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

it("keeps the between-rows utilities that make WebKit restyle the whole document out of the source", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) =>
    /\.tsx?$/.test(f),
  );
  expect(files.length).toBeGreaterThan(300);
  const costly = new RegExp(
    [
      `(?<![\\w])(?:${["divide", "space"].join("|")})-(?:[xy]|ui)(?![\\w])`,
      "(?<![\\w-])group-(?:first|last|odd|even)(?:/[\\w-]+)?:",
      "(?<![\\w-])not-(?:first|last):",
      '&[^\\s"]*:not\\(:(?:first|last)-child',
    ].join("|"),
  );
  const found = files.flatMap((f) =>
    readFileSync(join(src, f), "utf8")
      .split("\n")
      .filter((line) => costly.test(line))
      .map((line) => `${f}: ${line.trim()}`),
  );
  expect(found).toEqual([]);
});

it("keeps an element after #root, so that a last-child rule of a library does not restyle the whole document", () => {
  const html = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../index.html"),
    "utf8",
  );
  const body = html.slice(html.indexOf('<div id="root">')).replace(/<!--[^]*?-->/g, "");
  expect(body).toMatch(/^<div id="root"><\/div>\s*<div hidden><\/div>/);
});
