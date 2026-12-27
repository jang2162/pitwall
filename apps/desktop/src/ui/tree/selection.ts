// 목록 · 트리에서 여럿 고르기. 고른 것은 줄 번호가 아니라 열쇠로 갖는다 — 목록이 도중에 바뀌어도 다른 것으로 옮겨 가지 않고, 목록에서
// 사라진 것은 고른 것에서 빠진다(`keep`). 키보드 · 마우스를 잇는 것은 use-tree.tsx 다.

export interface Picked {
  readonly selected: readonly string[];
  /** ⇧ 로 늘릴 때 움직이지 않는 끝. */
  readonly anchor?: string | undefined;
  /** 지금 줄 — 화살표가 떠나고 ⇧ 로 늘릴 때 움직이는 끝. ⌘클릭으로 뺐거나 접어서 옮겨 온 줄이면 고른 것이 아닐 수 있다. */
  readonly lead?: string | undefined;
}

export type PickMode = "single" | "toggle" | "range";

export const NOTHING: Picked = { selected: [] };

/** 누름 · ⌘클릭 · ⇧클릭. `keys` 는 보이는 줄의 열쇠(보이는 차례). */
export function pick(keys: readonly string[], now: Picked, key: string, mode: PickMode): Picked {
  if (mode === "toggle")
    return {
      selected: now.selected.includes(key)
        ? now.selected.filter((k) => k !== key)
        : [...now.selected, key],
      anchor: key,
      lead: key,
    };
  if (mode === "range" && now.anchor !== undefined) {
    const from = keys.indexOf(now.anchor);
    const to = keys.indexOf(key);
    if (from >= 0 && to >= 0)
      return {
        selected: keys.slice(Math.min(from, to), Math.max(from, to) + 1),
        anchor: now.anchor,
        lead: key,
      };
  }
  return { selected: [key], anchor: key, lead: key };
}

export type Move = "up" | "down" | "home" | "end" | "pageUp" | "pageDown";

const STEP = { up: -1, down: 1, pageUp: -1, pageDown: 1 } as const;

/** 줄이 `count` 개인 목록에서 `at` 번째(없으면 -1)를 떠나 갈 줄 번호. */
export function stepTo(count: number, at: number, to: Move, page: number): number {
  if (to === "home" || (to !== "end" && at < 0)) return 0;
  if (to === "end") return count - 1;
  return Math.min(count - 1, Math.max(0, at + STEP[to] * (to.startsWith("page") ? page : 1)));
}

/** 화살표 · Home · End · PageUp · PageDown(`page` 줄씩). ⇧ 면 기준부터 늘린다. 갈 곳이 없으면 `undefined`. */
export function move(
  keys: readonly string[],
  now: Picked,
  to: Move,
  extend: boolean,
  page = 1,
): Picked | undefined {
  if (keys.length === 0) return undefined;
  const at = now.lead === undefined ? -1 : keys.indexOf(now.lead);
  return pick(keys, now, keys[stepTo(keys.length, at, to, page)]!, extend ? "range" : "single");
}

/** 보이는 것을 모두 고른다. 화살표가 떠날 줄은 그대로다. */
export function pickAll(keys: readonly string[], now: Picked): Picked {
  if (keys.length === 0) return NOTHING;
  const lead = now.lead !== undefined && keys.includes(now.lead) ? now.lead : keys[0];
  return { selected: [...keys], anchor: keys[0], lead };
}

/** 목록에 남은 것만. 바뀐 것이 없으면 `now` 그대로다. */
export function keep(now: Picked, has: (key: string) => boolean): Picked {
  const selected = now.selected.filter(has);
  const still = (key: string | undefined) => (key !== undefined && has(key) ? key : undefined);
  const anchor = still(now.anchor);
  const lead = still(now.lead);
  if (selected.length === now.selected.length && anchor === now.anchor && lead === now.lead)
    return now;
  return { selected, anchor: anchor ?? selected[0], lead: lead ?? selected.at(-1) };
}

/** 누른 단추 · 키의 뜻. ⌘ 는 macOS 이고 그 밖은 Ctrl 이다(macOS 의 ⌃클릭은 우클릭이다). */
export function pickMode(
  e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
  mac: boolean,
): PickMode {
  if (e.shiftKey) return "range";
  return (mac ? e.metaKey : e.ctrlKey) ? "toggle" : "single";
}

const MOVES: Record<string, Move> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
  PageUp: "pageUp",
  PageDown: "pageDown",
};

/** 목록이 직접 받는 키(화살표 · Home · End · PageUp · PageDown, ⇧ 와 함께). 다른 조합은 키맵의 것이다. */
export function moveOf(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): Move | undefined {
  return e.metaKey || e.ctrlKey || e.altKey ? undefined : MOVES[e.key];
}

/**
 * `folder` 를 접어 가려지는 것을 고른 것에서 뺀다. 폴더를 대신 고르지 않는다 — 고르지 않은 파일까지 지우기 · 되돌리기가 닿는다. 지금 줄이
 * 가려지면 폴더로 옮긴다.
 */
export function collapseInto(now: Picked, folder: string, hidden: ReadonlySet<string>): Picked {
  if (!now.selected.some((k) => hidden.has(k)) && !hidden.has(now.lead ?? "")) return now;
  const moved = (key: string | undefined) => (key !== undefined && hidden.has(key) ? folder : key);
  return {
    selected: now.selected.filter((k) => !hidden.has(k)),
    anchor: moved(now.anchor),
    lead: moved(now.lead),
  };
}
