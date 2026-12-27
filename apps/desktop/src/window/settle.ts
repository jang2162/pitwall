// 요소가 다른 창으로 옮겨진 뒤 할 일(편집기의 뿌리 · 툴팁 층 · 크기 관찰). 옮긴 쪽(layout/tab-windows.ts)이 알린다 — 요소가 문서를 바꾼 것은 브라우저가
// 알려 주지 않는다.

import { settleAfterMove } from "./page-clock";

const listeners = new Set<() => void>();

/** 창 사이를 옮긴 요소가 있을 수 있다. 바뀐 것이 없어도 된다. */
export function settleWindows() {
  settleAfterMove();
  for (const listener of listeners) listener();
}

export function onSettle(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
