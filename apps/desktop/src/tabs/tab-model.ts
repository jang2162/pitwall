// 탭 줄이 그리는 이름 · 차례(docs/design/20-project-tabs.md 「탭 줄」). DOM 을 모르는 계산만 둔다.

import type { Tab } from "./contract";

export interface NamedTab extends Tab {
  /** 보일 이름. 새 탭 화면은 UI 언어의 「새 탭」. */
  name: string;
  /** 이름이 같은 탭이 또 있으면 루트의 부모 폴더 이름. 루트가 없으면(원격만인 묶음) 없다. */
  tail: string | undefined;
}

/** 루트의 부모 폴더 이름. Windows 경로도 읽는다. */
export function parentFolder(root: string): string | undefined {
  return root
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-2);
}

export function nameTabs(tabs: readonly Tab[], newTab: string): NamedTab[] {
  const count = new Map<string, number>();
  for (const { title } of tabs) if (title !== null) count.set(title, (count.get(title) ?? 0) + 1);
  return tabs.map((tab) => ({
    ...tab,
    name: tab.title ?? newTab,
    tail:
      tab.title !== null && tab.root !== null && count.get(tab.title)! > 1
        ? parentFolder(tab.root)
        : undefined,
  }));
}

/** `id` 를 빼낸 뒤의 줄에서 `index` 번째 자리로(`tabs_reorder` 와 같은 뜻). */
export function moveTab<T extends { id: string }>(
  tabs: readonly T[],
  id: string,
  index: number,
): T[] {
  const moved = tabs.find((t) => t.id === id);
  const rest = tabs.filter((t) => t.id !== id);
  if (moved) rest.splice(index, 0, moved);
  return rest;
}
