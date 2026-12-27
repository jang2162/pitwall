// 에디터 그룹의 나눔(04-features.md 「워크트리 경로 처리 (F2-5)」 의 「워크트리별 상태」): 탭 묶음(worktree-session.ts)에 담을 꼴로 읽고, 다시
// 켰을 때 그 꼴로 그룹을 세운다. dockview 의 저장본(`fromJSON`)을 쓰지 않는 까닭은 탭을 에디터의 열기 길로 다시 열어야 하기 때문이다
// (그 파일 머리 주석) — 여기서는 빈 그룹만 세우고 탭은 부른 쪽이 넣는다.

import type { DockviewApi, DockviewGroupPanel } from "dockview-react";

import { gapShare } from "./project-layout";

/** 그룹 하나 또는 나눔 하나. `size` 는 같은 나눔 안에서 차지하는 몫(0 ~ 1, 형제의 합이 1)이다. */
export type EditorSplit =
  | { size: number; group: number }
  | { size: number; direction: "row" | "column"; children: EditorSplit[] };

/** dockview `toJSON().grid` 의 마디. */
interface GridNode {
  type: "leaf" | "branch";
  data: unknown;
  size?: number;
}

const other = (d: "row" | "column") => (d === "row" ? "column" : "row");

/**
 * 지금 나눔. `ids` 는 탭을 담을 에디터 그룹의 id(그 차례가 `group` 이다). 다른 그룹(툴 윈도우 칸, git 문서만 든 그룹)은 없는 것으로
 * 친다. 그룹이 둘보다 적으면 `undefined`.
 */
export function readEditorSplit(api: DockviewApi, ids: readonly string[]): EditorSplit | undefined {
  if (ids.length < 2) return undefined;
  const walk = (node: GridNode, direction: "row" | "column"): EditorSplit | undefined => {
    const size = node.size ?? 1;
    if (node.type === "leaf") {
      const group = ids.indexOf((node.data as { id: string }).id);
      return group < 0 ? undefined : { size, group };
    }
    const children = (node.data as GridNode[]).flatMap((child): EditorSplit[] => {
      const read = walk(child, other(direction));
      if (!read) return [];
      // 형제가 빠져 하나만 남은 안쪽 나눔은 이 나눔과 방향이 같을 수 있다 — 펴서 한 나눔으로 적는다.
      if (!("children" in read) || read.direction !== direction) return [read];
      return read.children.map((c) => ({ ...c, size: c.size * read.size }));
    });
    if (children.length === 0) return undefined;
    if (children.length === 1) return { ...children[0]!, size };
    const total = children.reduce((sum, c) => sum + c.size, 0) || 1;
    return {
      size,
      direction,
      children: children.map((c) => ({
        ...c,
        size: Math.max(0.001, Math.round((c.size / total) * 1000) / 1000),
      })),
    };
  };
  const { grid } = api.toJSON();
  const read = walk(
    grid.root as unknown as GridNode,
    (grid.orientation as string) === "HORIZONTAL" ? "row" : "column",
  );
  return read && "children" in read ? { ...read, size: 1 } : undefined;
}

/** 저장본에서 읽은 값이 나눔의 꼴이고 같은 그룹이 두 번 나오지 않는가. */
export function isEditorSplit(value: unknown): value is EditorSplit {
  const seen = new Set<number>();
  const valid = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return false;
    const { size, group, direction, children } = node as Record<string, unknown>;
    if (typeof size !== "number" || !(size > 0 && size <= 1)) return false;
    if (group !== undefined) {
      if (!Number.isInteger(group) || (group as number) < 0 || seen.has(group as number))
        return false;
      seen.add(group as number);
      return true;
    }
    return (
      (direction === "row" || direction === "column") &&
      Array.isArray(children) &&
      children.length >= 2 &&
      children.every(valid)
    );
  };
  return valid(value);
}

const setLength = (group: DockviewGroupPanel, row: boolean, length: number) =>
  group.api.setSize(row ? { width: length } : { height: length });

/** `first` 자리를 `split` 대로 나눈다. `group` 번호마다 세운 그룹을 돌려준다(첫 자리는 `first` 다). 새 그룹은 비어 있다. */
export function buildEditorSplit(
  api: DockviewApi,
  split: EditorSplit,
  first: DockviewGroupPanel,
): Map<number, DockviewGroupPanel> {
  const groups = new Map<number, DockviewGroupPanel>();
  const place = (node: EditorSplit, at: DockviewGroupPanel, width: number, height: number) => {
    if (!("children" in node)) {
      groups.set(node.group, at);
      return;
    }
    const row = node.direction === "row";
    // 이 나눔의 자리를 먼저 모두 만든다 — 안쪽을 먼저 나누면 다음 형제가 안쪽 나눔에 든다.
    const spots = [at];
    for (let i = 1; i < node.children.length; i++)
      spots.push(
        api.addGroup({ referenceGroup: spots[i - 1]!, direction: row ? "right" : "below" }),
      );
    const boxes = boxesOf(node, width, height);
    boxes.forEach((box, i) =>
      setLength(spots[i]!, row, (row ? box.width : box.height) + box.share),
    );
    node.children.forEach((child, i) => place(child, spots[i]!, boxes[i]!.width, boxes[i]!.height));
  };
  // 적어 둔 몫(`toJSON`)은 그려진 크기의 것이고, `setSize` 는 틈을 덜기 전의 크기를 받는다(project-layout.ts `gapShare`).
  const boxesOf = (
    node: Extract<EditorSplit, { children: unknown }>,
    width: number,
    height: number,
  ) => {
    const row = node.direction === "row";
    const count = node.children.length;
    const length = (row ? width : height) - gapShare(api, count) * count;
    return node.children.map((child) => ({
      share: gapShare(api, count),
      width: row ? length * child.size : width,
      height: row ? height : length * child.size,
    }));
  };
  // dockview 는 칸을 안에서 다시 나눌 때 그려진 크기를 새 몫으로 삼아 틈만큼 잃는다. 다 세운 뒤 바깥부터 다시 맞춘다. 칸 안의 그룹 중 그
  // 방향으로 더 나뉘지 않은 것에 주어야 이 나눔의 크기가 바뀐다.
  const fit = (node: EditorSplit, width: number, height: number) => {
    if (!("children" in node)) return;
    const row = node.direction === "row";
    const boxes = boxesOf(node, width, height);
    node.children.forEach((child, i) => {
      const leaf = "children" in child ? child.children.find((c) => "group" in c) : child;
      if (leaf && "group" in leaf)
        setLength(
          groups.get(leaf.group)!,
          row,
          (row ? boxes[i]!.width : boxes[i]!.height) + boxes[i]!.share,
        );
    });
    node.children.forEach((child, i) => fit(child, boxes[i]!.width, boxes[i]!.height));
  };
  const { width, height } = first;
  place(split, first, width, height);
  if (gapShare(api, 2) > 0) fit(split, width, height);
  return groups;
}
