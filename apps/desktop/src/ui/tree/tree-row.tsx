// 트리의 줄이 함께 쓰는 겉모습: 들여쓰기, 펼침 표시, 고른 줄 · 지금 줄 · 고른 폴더에 든 줄의 바탕(10-ui.md 「트리」).

import { ChevronDown, ChevronRight } from "lucide-react";
import type { CSSProperties, DOMAttributes } from "react";

/** 줄 높이(px). */
export const TREE_ROW = 22;
/** 한 단계의 들여쓰기(px). */
export const TREE_INDENT = 14;

export function treePadding(depth: number, base = 6): number {
  return base + depth * TREE_INDENT;
}

/** 펼친 폴더에서 내려오는 세로 안내선. 줄의 `style` 에 편다 — 단계마다 하나, 그 단계의 펼침 표시 가운데다. */
export function treeGuides(depth: number, base = 6): CSSProperties {
  if (depth === 0) return {};
  const line = `linear-gradient(var(--app-tree-guide), var(--app-tree-guide))`;
  return {
    backgroundImage: Array.from({ length: depth }, () => line).join(", "),
    backgroundSize: "1px 100%",
    backgroundRepeat: "no-repeat",
    backgroundPosition: Array.from(
      { length: depth },
      (_, level) => `${base + level * TREE_INDENT + 6}px 0`,
    ).join(", "),
  };
}

/**
 * 줄의 바탕. `within` 은 고른 폴더에 들어 있는 줄이다 — 고르지 않았지만 동작이 닿는다. 지금 줄을 고르지 않았으면(⌘클릭으로 뺐거나 접어서
 * 옮겨 온 것) 테두리로 보인다.
 */
export function treeRowClass({
  picked,
  within = false,
  lead = false,
}: {
  picked: boolean;
  within?: boolean;
  lead?: boolean;
}): string {
  const fill = picked ? "bg-ui-active" : within ? "bg-ui-active/45" : "hover:bg-ui-hover";
  return lead && !picked
    ? `${fill} outline outline-1 -outline-offset-1 outline-ui-muted-foreground`
    : fill;
}

/** 펼침 표시. 펼칠 수 없는 줄이면 같은 너비의 빈자리다. */
export function TreeArrow({
  open,
  ...handlers
}: { open: boolean | undefined } & Pick<DOMAttributes<HTMLElement>, "onClick" | "onDoubleClick">) {
  return (
    <span {...handlers} className="flex w-3.5 flex-none items-center justify-center self-stretch">
      {open !== undefined &&
        (open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />)}
    </span>
  );
}
