// @vitest-environment happy-dom
import { createDockview, themeLight, type DockviewApi } from "dockview-react";
import { expect, it } from "vitest";

import { DOCK_DRAG } from "./dock-drag";
import { trackDockLayout } from "./project-layout";
import { buildEditorSplit, type EditorSplit, isEditorSplit, readEditorSplit } from "./editor-split";

function dock(gap = 0): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    ...DOCK_DRAG,
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    theme: { ...themeLight, gap },
  });
  api.layout(1000, 600);
  trackDockLayout(api, element, gap);
  return api;
}

const SPLIT: EditorSplit = {
  size: 1,
  direction: "row",
  children: [
    { size: 0.25, group: 0 },
    {
      size: 0.75,
      direction: "column",
      children: [
        { size: 0.5, group: 1 },
        {
          size: 0.5,
          direction: "row",
          children: [
            { size: 0.6, group: 2 },
            { size: 0.4, group: 3 },
          ],
        },
      ],
    },
  ],
};

/** `split` 을 세우고 그룹마다 탭을 하나 넣는다(`t<번호>`). 그룹 id 를 번호 차례로 돌려준다. */
function build(api: DockviewApi, split: EditorSplit): string[] {
  const groups = buildEditorSplit(api, split, api.addGroup());
  for (const [n, group] of groups)
    api.addPanel({ id: `t${n}`, component: "x", position: { referenceGroup: group.id } });
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group.id);
}

it("builds the split it read, sizes included", () => {
  const api = dock();
  const ids = build(api, SPLIT);
  const width = (n: number) => api.getGroup(ids[n]!)!.width;
  const height = (n: number) => api.getGroup(ids[n]!)!.height;
  expect([width(0), width(1), width(2), width(3)]).toEqual([250, 750, 450, 300]);
  expect([height(0), height(1), height(2)]).toEqual([600, 300, 300]);
  expect(readEditorSplit(api, ids)).toEqual(SPLIT);
});

it("keeps the sizes however often a split is read and built, with a gap between the cards", () => {
  let split: EditorSplit = SPLIT;
  for (let i = 0; i < 8; i++) {
    const api = dock(6);
    split = readEditorSplit(api, build(api, split))!;
  }
  // 반올림(px)만큼은 다를 수 있다.
  const sizes = (node: EditorSplit): number[] => [
    node.size,
    ...("children" in node ? node.children.flatMap(sizes) : []),
  ];
  const wanted = sizes(SPLIT);
  sizes(split).forEach((size, i) => expect(Math.abs(size - wanted[i]!)).toBeLessThan(0.004));
});

it("leaves out groups it is not asked about and flattens what is left", () => {
  const api = dock();
  const ids = build(api, SPLIT);
  // 1 번이 빠지면 안쪽 가로 나눔이 바깥 가로 나눔에 붙는다.
  expect(readEditorSplit(api, [ids[0]!, ids[2]!, ids[3]!])).toEqual({
    size: 1,
    direction: "row",
    children: [
      { size: 0.25, group: 0 },
      { size: 0.45, group: 1 },
      { size: 0.3, group: 2 },
    ],
  });
  expect(readEditorSplit(api, [ids[0]!])).toBeUndefined();
});

it.each([
  null,
  [],
  { size: 1, group: -1 },
  { size: 0, group: 0 },
  { size: 1, direction: "row", children: [{ size: 1, group: 0 }] },
  { size: 1, direction: "up", children: SPLIT },
  {
    size: 1,
    direction: "row",
    children: [
      { size: 0.5, group: 0 },
      { size: 0.5, group: 0 },
    ],
  },
])("refuses the saved value %j", (value) => {
  expect(isEditorSplit(value)).toBe(false);
});

it("accepts what it writes", () => {
  expect(isEditorSplit(JSON.parse(JSON.stringify(SPLIT)))).toBe(true);
});
