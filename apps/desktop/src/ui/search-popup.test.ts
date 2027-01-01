// 검색 팝업의 묶음 제목은 모두 같은 모양이다. 모양을 안 준 묶음은 제목이 줄보다 왼쪽에 진하게 나온다 — cmdk 는 모양을 주지 않는다.

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const src = fileURLToPath(new URL("..", import.meta.url));

it("gives every group of a search popup the shared heading", () => {
  const bare: string[] = [];
  let groups = 0;
  for (const file of globSync("**/*.tsx", { cwd: src })) {
    const text = readFileSync(join(src, file), "utf8");
    // 속성 안의 `=>` 에서 태그가 끝났다고 보지 않게, 여는 태그마다 다음 줄바꿈 몇 줄까지 본다.
    for (const at of text.matchAll(/<Command\.Group\b/g)) {
      groups += 1;
      const tag = text.slice(at.index, text.indexOf(">\n", at.index) + 1);
      if (!tag.includes("className={GROUP_HEADING_CLASS}")) bare.push(`${file}: ${tag}`);
    }
  }
  expect(groups).toBeGreaterThan(8);
  expect(bare).toEqual([]);
});
