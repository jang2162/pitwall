// 탭을 끌어 차례를 바꾼다(docs/design/20-project-tabs.md 「탭 줄」). HTML5 끌기가 아니라 포인터 사건으로 한다 — 까닭과, 놓기를 못 받고
// 끝나는 길을 닫는 방법은 layout/tool-window-bar-drag.ts 와 같다.
//
// 끄는 탭은 포인터를 따라오고 나머지는 자리를 비켜 놓일 자리를 보인다(그리기는 tab-strip.tsx). 자리는 끌기를 시작할 때의 `offsetLeft` 로
// 잰다 — `transform` 으로 비킨 것이 다음 계산에 섞이지 않는다. 줄 끝에 대고 있으면 줄이 굴러간다.

/** 이만큼(px) 움직여야 끌기로 친다 — 그보다 작으면 누르기다. */
const DRAG_THRESHOLD = 4;
/** 줄 아래로 이만큼(px) 벗어나도 놓을 수 있다. 창 밖이나 더 아래면 제자리로 돌아간다. */
const DROP_SLACK = 28;
/** 줄의 양 끝 이 폭(px) 안에서 끌고 있으면 줄을 굴린다. */
const EDGE = 24;
const EDGE_STEP = 8;

export interface Slot {
  id: string;
  left: number;
  width: number;
}

export interface TabDrag {
  id: string;
  /** 끄는 탭이 제자리에서 옮겨 간 거리(px). */
  dx: number;
  from: number;
  /** 지금 놓으면 갈 자리(끄는 탭을 뺀 줄에서). 놓을 수 없는 곳이면 `from`. */
  to: number;
  /** 끄는 탭의 폭 — 다른 탭이 비킬 거리. */
  width: number;
}

/** 끄는 탭의 앞 가장자리가 이웃의 가운데를 넘으면 그 이웃과 자리를 바꾼다. */
export function dropIndex(slots: readonly Slot[], from: number, dx: number): number {
  const dragged = slots[from]!;
  const left = dragged.left + dx;
  const right = left + dragged.width;
  return slots.filter((s, i) => {
    const center = s.left + s.width / 2;
    return i < from ? center <= left : i > from && center < right;
  }).length;
}

/** `index` 자리의 탭이 비킬 거리. */
export function shiftOf({ from, to, width }: TabDrag, index: number): number {
  if (index > from && index <= to) return -width;
  if (index < from && index >= to) return width;
  return 0;
}

let suppressedClick: string | undefined;
let abandon: (() => void) | undefined;
let giveUp: (() => void) | undefined;

/** 이 탭의 click 을 건너뛸까(끌다 놓은 직후). */
export function takeSuppressedClick(id: string): boolean {
  if (suppressedClick !== id) return false;
  suppressedClick = undefined;
  return true;
}

/** 끌던 것을 제자리로 돌린다(끄는 동안 줄이 바뀌었을 때). 손을 뗄 때까지는 듣는다 — 뒤따르는 click 이 누르기가 되지 않게. */
export function cancelTabDrag() {
  giveUp?.();
}

/** 누르기 · 끌기를 곧바로 끝낸다(줄이 사라질 때 · 메뉴를 열 때). */
export function abandonTabDrag() {
  abandon?.();
}

/** 탭의 pointerdown 에서 부른다. `strip` 은 탭(`data-tab-id`)들의 위치 기준이자 구르는 상자다. */
export function startTabDrag(
  event: { button: number; ctrlKey: boolean; clientX: number; clientY: number; pointerId: number },
  {
    id,
    strip,
    target,
    onChange,
    onDrop,
  }: {
    id: string;
    strip: HTMLElement;
    target: Element;
    onChange(drag: TabDrag | undefined): void;
    onDrop(index: number): void;
  },
) {
  // macOS 의 ⌃클릭은 우클릭이다.
  if (event.button !== 0 || event.ctrlKey) return;
  abandon?.();
  const start = { x: event.clientX, y: event.clientY, scroll: strip.scrollLeft };
  let at = { x: start.x, y: start.y };
  let state: "pressed" | "dragging" | "cancelled" = "pressed";
  let slots: Slot[] = [];
  let from = -1;
  let frame = 0;

  /** 놓을 수 있는 곳인가. */
  const inside = () =>
    at.x >= 0 &&
    at.x < window.innerWidth &&
    at.y >= 0 &&
    at.y < strip.getBoundingClientRect().bottom + DROP_SLACK;
  const current = (): TabDrag => {
    const dragged = slots[from]!;
    const last = slots.at(-1)!;
    const moved = at.x - start.x + strip.scrollLeft - start.scroll;
    const droppable = inside();
    const dx = droppable
      ? Math.min(
          last.left + last.width - dragged.left - dragged.width,
          Math.max(slots[0]!.left - dragged.left, moved),
        )
      : 0;
    return {
      id,
      dx,
      from,
      to: droppable ? dropIndex(slots, from, dx) : from,
      width: dragged.width,
    };
  };
  const scrollAtEdge = () => {
    const box = strip.getBoundingClientRect();
    const before = strip.scrollLeft;
    if (inside()) {
      if (at.x < box.left + EDGE) strip.scrollLeft -= EDGE_STEP;
      else if (at.x > box.right - EDGE) strip.scrollLeft += EDGE_STEP;
    }
    if (strip.scrollLeft !== before) onChange(current());
    frame = requestAnimationFrame(scrollAtEdge);
  };
  const move = (e: PointerEvent) => {
    at = { x: e.clientX, y: e.clientY };
    if (state === "cancelled") return;
    if (state === "pressed") {
      if (Math.hypot(at.x - start.x, at.y - start.y) < DRAG_THRESHOLD) return;
      slots = [...strip.querySelectorAll<HTMLElement>("[data-tab-id]")].map((el) => ({
        id: el.dataset.tabId!,
        left: el.offsetLeft,
        width: el.offsetWidth,
      }));
      from = slots.findIndex((s) => s.id === id);
      if (from < 0) return end();
      state = "dragging";
      frame = requestAnimationFrame(scrollAtEdge);
    }
    onChange(current());
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    if (state === "dragging") onChange(undefined);
  };
  const cancel = () => {
    if (state !== "dragging") return;
    stop();
    state = "cancelled";
  };
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", end);
    document.removeEventListener("keydown", key, true);
    target.removeEventListener("lostpointercapture", end);
    window.removeEventListener("blur", end);
    if (abandon === end) abandon = giveUp = undefined;
    stop();
  };
  const up = (e: PointerEvent) => {
    at = { x: e.clientX, y: e.clientY };
    const drag = state === "dragging" ? current() : undefined;
    const pressed = state === "pressed";
    end();
    if (pressed) return;
    // 끌다 놓으면 뒤따르는 click 은 누르기가 아니다. 같은 흐름의 click 뒤에 지운다.
    suppressedClick = id;
    setTimeout(() => {
      if (suppressedClick === id) suppressedClick = undefined;
    }, 0);
    if (drag && drag.to !== drag.from) onDrop(drag.to);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || state !== "dragging") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", end);
  document.addEventListener("keydown", key, true);
  window.addEventListener("blur", end);
  abandon = end;
  giveUp = cancel;
  try {
    target.setPointerCapture(event.pointerId);
    target.addEventListener("lostpointercapture", end);
  } catch {
    // 이미 끝난 포인터(합성 사건 등)는 잡을 수 없다 — blur · 새 끌기가 남은 끌기를 끝낸다.
  }
}
