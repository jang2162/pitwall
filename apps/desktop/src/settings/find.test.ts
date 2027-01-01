// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";

import { findSettings } from "./find";

afterEach(() => {
  document.body.innerHTML = "";
});

/** 묶음 하나의 꼴(parts.tsx 의 `Section`): 제목이 든 머리 다음이 상자이고, 상자의 자식이 줄이다. */
const section = (title: string, rows: string) =>
  `<section aria-labelledby="x"><div><div><h2>${title}</h2></div><div>${rows}</div></div></section>`;
const pane = (id: string, find: string, body: string) =>
  `<div data-settings-pane="${id}" data-find="${find}">${body}</div>`;

function draw(html: string) {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = html;
  return root;
}
const shown = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>("[data-row]")]
    .filter((r) => r.closest("[data-missed]") === null)
    .map((r) => r.dataset.row);

const SAMPLE =
  pane(
    "look",
    "theme",
    section(
      "외관과 언어",
      `<div data-row="theme">테마</div><div data-row="language">언어<select><option>한국어</option></select></div>`,
    ),
  ) +
  pane(
    "connect",
    "mcp",
    section(
      "에이전트 연결",
      `<div data-row="port">포트 <input></div><div data-find-rows><div data-row="claude">Claude Code</div><div data-row="codex">Codex</div></div>`,
    ),
  );

it("keeps only the rows that hold every word, and drops the groups with none", () => {
  const root = draw(SAMPLE);
  expect(findSettings(root, "언어 한국어")).toBe(true);
  expect(shown(root)).toEqual(["language"]);
  expect(root.querySelector("[data-settings-pane=connect]")!.hasAttribute("data-missed")).toBe(
    true,
  );
});

it("shows a whole group when its title or its other names match", () => {
  const root = draw(SAMPLE);
  findSettings(root, "MCP");
  expect(shown(root)).toEqual(["port", "claude", "codex"]);
  findSettings(root, "외관");
  expect(shown(root)).toEqual(["theme", "language"]);
});

it("narrows a group by the other words", () => {
  const root = draw(SAMPLE);
  findSettings(root, "mcp codex");
  expect(shown(root)).toEqual(["codex"]);
});

it("finds a syllable that is still being typed", () => {
  const root = draw(SAMPLE);
  for (const typing of ["ㅌ", "테", "템", "테마"]) {
    expect(findSettings(root, typing), typing).toBe(true);
    expect(shown(root), typing).toContain("theme");
  }
});

it("says when nothing matches, and shows everything again without a query", () => {
  const root = draw(SAMPLE);
  expect(findSettings(root, "없는 말")).toBe(false);
  expect(shown(root)).toEqual([]);
  expect(findSettings(root, "  ")).toBe(true);
  expect(shown(root)).toEqual(["theme", "language", "port", "claude", "codex"]);
  expect(root.querySelector("[data-missed], [data-found-last]")).toBeNull();
});

it("keeps the row the person is editing even when it stops matching", () => {
  const root = draw(SAMPLE);
  root.querySelector("input")!.focus();
  findSettings(root, "테마");
  expect(shown(root)).toEqual(["theme", "port"]);
});

it("marks the last row it shows, so that no line is drawn under it", () => {
  const root = draw(SAMPLE);
  findSettings(root, "테마");
  expect(root.querySelector("[data-row=theme]")!.hasAttribute("data-found-last")).toBe(true);
});
