// 이 탭의 표지(docs/design/20-project-tabs.md 「탭 줄」 의 「표지」)를 Rust 에 알린다. Rust 는 받은 것을 그 창의 모든 탭 줄에 보내므로 값이
// 바뀔 때만 부른다. 새 문서는 빈 표지로 시작한다(tabs.rs `on_page_started`) — 처음부터 비어 있으면 알릴 것이 없다.

import { useEffect, useState } from "react";

import type { TabMarks } from "./contract";

const EMPTY: TabMarks = { unsaved: false, approvals: 0, machine: null };

const same = (a: TabMarks, b: TabMarks) =>
  a.unsaved === b.unsaved && a.approvals === b.approvals && a.machine === b.machine;

/**
 * 표지를 차례로 알리는 함수. 앞의 알림이 끝난 뒤에 다음 것을 보낸다 — 명령은 저마다 비동기라 겹쳐 보내면 늦게 닿은 옛 값이 남는다.
 * 기다리는 사이 여러 번 바뀌면 마지막 것만 보낸다.
 */
export function marksSender(
  set: (marks: TabMarks) => Promise<void>,
): (marks: TabMarks) => Promise<void> {
  let sent = EMPTY;
  let wanted = EMPTY;
  let sending = false;
  return async (marks) => {
    wanted = marks;
    if (sending) return;
    sending = true;
    try {
      while (!same(sent, wanted)) {
        const next = wanted;
        await set(next);
        sent = next;
      }
    } catch (e) {
      // 다음에 바뀔 때 다시 보낸다.
      console.warn("[tabs] could not update the tab marks", e);
    } finally {
      sending = false;
    }
  };
}

/** `marks` 가 바뀔 때마다 알린다. `set` 이 없으면(시험) 알리지 않는다. */
export function useTabMarks(
  set: ((marks: TabMarks) => Promise<void>) | undefined,
  { unsaved, approvals, machine }: TabMarks,
) {
  const [send] = useState(() => set && marksSender(set));
  useEffect(
    () => void send?.({ unsaved, approvals, machine }),
    [send, unsaved, approvals, machine],
  );
}
