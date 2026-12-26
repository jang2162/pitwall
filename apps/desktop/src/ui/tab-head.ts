// 탭 머리: 색이 바뀌는 상자 어디를 눌러도 그 탭으로 간다. 상자는 자리일 뿐이고 `role="tab"` 과 포커스는 안의 버튼이 갖는다 — 탭 안의
// 버튼(닫기 · 포트)은 낭독기가 따로 읽지 못하므로 그 버튼과 나란히 둔다.

import type { MouseEvent } from "react";

const OWN = 'button:not([role="tab"]), a[href], input, select, textarea';

/** 상자의 `onClick`. 저마다 하는 일이 있는 버튼 · 입력 칸을 누른 것은 그 일만 한다. 탭 버튼의 Enter · Space 도 이리로 온다. */
export function selectsTab(select: () => void) {
  return (e: MouseEvent<HTMLElement>): void => {
    const target = e.target as Element;
    // React 의 사건은 상자 안에서 연 포털(대화상자)에서도 올라온다.
    if (!e.currentTarget.contains(target) || target.closest(OWN)) return;
    select();
  };
}
