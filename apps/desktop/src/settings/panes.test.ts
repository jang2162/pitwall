import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { PANE_GROUPS, paneOfKey } from "./panes";

it("puts every setting of the app in a group of the menu", () => {
  // 앱이 아는 키의 목록은 Rust 의 시험이 지킨다(`the_linked_table_holds_every_section`). 새 키가 생기면 여기서 자리를 정한다.
  const source = readFileSync("src-tauri/src/settings_keys.rs", "utf8");
  const keys = [...source.matchAll(/"([a-z_]+(?:\.(?:[a-z_]+|\*))+)"/g)].map((m) => m[1]!);
  expect(keys.length).toBeGreaterThan(40);
  expect([...new Set(keys)].filter((key) => paneOfKey(key) === undefined)).toEqual([]);
});

it("names a pane only once", () => {
  const all = PANE_GROUPS.flatMap((g) => g.panes);
  expect(new Set(all).size).toBe(all.length);
});
