// 현황의 「승인을 기다리는 요청」 줄의 자리(docs/design/23-overview-plan.md 「화면」). 요청은 사람이 보는 동안 끝나고 새로 온다. 받은 목록을 그대로
// 그리면 끝난 줄이 빠지며 다음 줄이 손 밑으로 올라와, 누르려던 것과 다른 요청을 거부하게 된다. 그래서:
//
// - 끝난 줄은 제자리에 버튼 없이 남는다. 포인터나 포커스가 목록에 있는 동안은 빼지 않고, 없으면 결과를 읽을 시간(`LINGER_MS`) 뒤에 뺀다.
// - 새 요청은 늘 맨 아래에 붙는다.
// - 새로 생겼거나 자리가 바뀐 줄은 `SETTLE_MS` 동안 포인터 누름을 받지 않는다 — 요청이 없던 화면의 다른 것을 누르던 손일 수 있다.

import type { McpWaitingRequest } from "@pitwall/rpc-client";

/** 끝난 줄을 남겨 두는 시간(밀리초). */
export const LINGER_MS = 4000;
/** 자리가 바뀐 줄이 포인터를 받지 않는 시간(밀리초). */
export const SETTLE_MS = 500;

export interface WaitingRow {
  readonly request: McpWaitingRequest;
  /** 이 자리에 온 때(`performance.now()`). */
  readonly placedAt: number;
  /** 목록에서 빠진 것을 안 때. 기다리는 중이면 없다. */
  readonly goneAt?: number;
}

/** 받은 목록을 지금의 줄에 맞춘다. 바뀐 것이 없으면 같은 배열이다. */
export function mergeRows(
  rows: readonly WaitingRow[],
  requests: readonly McpWaitingRequest[],
  now: number,
): readonly WaitingRow[] {
  const waiting = new Set(requests.map((r) => r.id));
  const known = new Set(rows.map((r) => r.request.id));
  const added = requests.filter((r) => !known.has(r.id));
  const left = rows.some((r) => r.goneAt === undefined && !waiting.has(r.request.id));
  if (added.length === 0 && !left) return rows;
  return [
    ...rows.map((r) =>
      r.goneAt === undefined && !waiting.has(r.request.id) ? { ...r, goneAt: now } : r,
    ),
    ...added.map((request) => ({ request, placedAt: now })),
  ];
}

/** 끝난 줄을 뺀다. `held` 는 포인터나 포커스가 목록에 있는가. 바뀐 것이 없으면 같은 배열이다. */
export function dropGone(
  rows: readonly WaitingRow[],
  held: boolean,
  now: number,
): readonly WaitingRow[] {
  if (held) return rows;
  const first = rows.findIndex((r) => r.goneAt !== undefined && now - r.goneAt >= LINGER_MS);
  if (first === -1) return rows;
  return rows
    .map((r, i) => (i > first ? { ...r, placedAt: now } : r))
    .filter((r) => r.goneAt === undefined || now - r.goneAt < LINGER_MS);
}

/** 이 누름을 받아도 되는가. `detail` 이 0 인 키보드 · 화면 낭독기의 누름은 포커스한 줄의 것이라 자리와 상관없다. */
export function settled(row: WaitingRow, press: Pick<MouseEvent, "detail" | "timeStamp">): boolean {
  return press.detail === 0 || press.timeStamp - row.placedAt >= SETTLE_MS;
}
