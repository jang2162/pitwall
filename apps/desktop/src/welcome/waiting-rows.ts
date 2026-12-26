// 현황의 「승인을 기다리는 요청」 줄의 자리(docs/design/23-overview-plan.md 「화면」). 요청은 사람이 보는 동안 끝나고 새로 온다. 받은 목록을 그대로
// 그리면 끝난 줄이 빠지며 다음 줄이 손 밑으로 올라와, 누르려던 것과 다른 요청을 거부하게 된다. 그래서:
//
// - 끝난 줄은 제자리에 버튼 없이 남는다. 포인터나 포커스가 목록에 있는 동안은 빼지 않고, 없으면 결과를 읽을 시간(`LINGER_MS`) 뒤에 뺀다.
// - 새 요청은 늘 맨 아래에 붙는다.
// - 새로 생겼거나 자리가 바뀐 줄은 `SETTLE_MS` 동안 포인터 누름을 받지 않는다 — 요청이 없던 화면의 다른 것을 누르던 손일 수 있다. 다른 머신의
//   링크가 이어 붙어 버튼이 다시 생긴 줄도 같다.
//
// 요청 하나는 id 가 아니라 **온 연결과 id** 다(linked-machines.ts 의 `Source`). id 는 머신마다 따로 세어 겹친다.

import type { McpWaitingRequest } from "@pitwall/rpc-client";

import type { Source } from "./linked-machines";

/** 끝난 줄을 남겨 두는 시간(밀리초). */
export const LINGER_MS = 4000;
/** 자리가 바뀐 줄이 포인터를 받지 않는 시간(밀리초). */
export const SETTLE_MS = 500;

/** 기다리는 요청과 그것이 온 연결. */
export interface Asked {
  readonly request: McpWaitingRequest;
  readonly source: Source;
  /** 거짓이면 링크가 이어 붙는 중이라 답할 수 없다. */
  readonly live: boolean;
}

export interface WaitingRow extends Asked {
  readonly key: string;
  /** 이 자리에 온 때(`performance.now()`). */
  readonly placedAt: number;
  /** 목록에서 빠진 것을 안 때. 기다리는 중이면 없다. */
  readonly goneAt?: number;
}

export function keyOf({ source, request }: Pick<Asked, "source" | "request">): string {
  return `${source.key}/${request.id}`;
}

/** 지금 답할 수 있는 줄인가. */
export function answerable(row: WaitingRow): boolean {
  return row.goneAt === undefined && row.live;
}

/** 받은 목록을 지금의 줄에 맞춘다. 바뀐 것이 없으면 같은 배열이다. */
export function mergeRows(
  rows: readonly WaitingRow[],
  asked: readonly Asked[],
  now: number,
): readonly WaitingRow[] {
  const waiting = new Map(asked.map((a) => [keyOf(a), a]));
  const known = new Set(rows.map((r) => r.key));
  let changed = false;
  const kept = rows.map((r) => {
    if (r.goneAt !== undefined) return r;
    const latest = waiting.get(r.key);
    if (latest?.live === r.live) return r;
    changed = true;
    if (!latest) return { ...r, goneAt: now };
    return { ...r, live: latest.live, placedAt: latest.live ? now : r.placedAt };
  });
  const added = [...waiting].filter(([key]) => !known.has(key));
  if (!changed && added.length === 0) return rows;
  return [...kept, ...added.map(([key, a]) => ({ ...a, key, placedAt: now }))];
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
