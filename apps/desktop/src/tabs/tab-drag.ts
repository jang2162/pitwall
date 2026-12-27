// 탭을 끌어 차례를 바꾸거나 줄 밖에 놓는다(docs/design/20-project-tabs.md 「탭 줄」). HTML5 끌기가 아니라 포인터 사건으로 한다 — 까닭과, 놓기를 못 받고
// 끝나는 길을 닫는 방법은 layout/tool-window-bar-drag.ts 와 같다.
//
// 끄는 탭은 포인터를 따라오고 나머지는 자리를 비켜 놓일 자리를 보인다(그리기는 tab-strip.tsx). 자리는 끌기를 시작할 때의 `offsetLeft` 로
// 잰다 — `transform` 으로 비킨 것이 다음 계산에 섞이지 않는다. 줄 끝에 대고 있으면 줄이 굴러간다.
//
// 줄을 벗어나면 탭은 제자리에서 흐려지고, 거기부터는 Rust 가 포인터 아래의 창을 보고 정한다(새 창 · 다른 창의 탭 줄 — native.ts 의
// `dragMove` · `drop`). 포인터를 잡고 있어 창 밖의 사건도 온다.

import { missingTrafficLights } from "../full-screen/full-screen";
import type { TabDragAt } from "./contract";
import { pageDocument, pageWindow } from "../window/app-windows";

/** 이만큼(px) 움직여야 끌기로 친다 — 그보다 작으면 누르기다. */
const DRAG_THRESHOLD = 4;
/** 줄에서 이만큼(px) 벗어나도 줄 안이다 — 손이 흔들린 것은 떼기가 아니다. 다만 웹뷰 밖이고 거기 다른 창의 탭 줄이 보이면 그 줄이다. */
const DROP_SLACK = 28;
/** 줄의 양 끝 이 폭(px) 안에서 끌고 있으면 줄을 굴린다. */
const EDGE = 24;
const EDGE_STEP = 8;

/** 줄 밖으로 끄는 것을 받는 쪽. `leave` 는 줄 안으로 돌아왔거나 거뒀을 때다. `drop` 뒤에는 부르지 않는다. */
export interface OutsideStrip {
  /** 거짓이면 제 줄 안으로 친다. 답이 없으면(뒤의 움직임이 갈음함) `undefined`. */
  move(at: TabDragAt): Promise<boolean | undefined>;
  leave(): void;
  /** 거짓이면 제 줄 안에 놓은 것이다. */
  drop(at: TabDragAt): Promise<boolean>;
}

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
  /** 지금 놓으면 갈 자리(끄는 탭을 뺀 줄에서). 줄 밖이면 `from`. */
  to: number;
  /** 끄는 탭의 폭 — 다른 탭이 비킬 거리. */
  width: number;
  /** 줄 밖에 있다. */
  out: boolean;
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
    outside,
  }: {
    id: string;
    strip: HTMLElement;
    target: Element;
    onChange(drag: TabDrag | undefined): void;
    onDrop(index: number): void;
    outside: OutsideStrip;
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

  /** 줄 안인가. 옆은 창의 폭으로 본다 — 탭 오른쪽 빈자리도 줄이다. */
  const inside = () => {
    const { top, bottom } = strip.getBoundingClientRect();
    return (
      at.x >= -DROP_SLACK &&
      at.x < pageWindow.innerWidth + DROP_SLACK &&
      at.y >= top - DROP_SLACK &&
      at.y < bottom + DROP_SLACK
    );
  };
  /** 줄 안의 여유지만 웹뷰 밖이다. 거기 다른 창의 탭 줄이 보이는지는 Rust 만 안다. */
  const near = () => inside() && (at.x < 0 || at.x >= pageWindow.innerWidth || at.y < 0);
  /** Rust 에 자리를 알려 두었다. */
  let left = false;
  /** 여유에서 물은 자리가 다른 창의 탭 줄이었다. */
  let taken = false;
  const outsideAt = (): TabDragAt => ({
    ...at,
    // 새 창에서는 끄는 탭이 줄의 맨 앞이고, 그 창에는 신호등이 있다.
    grabX: start.x + start.scroll - slots[from]!.left + missingTrafficLights(),
    grabY: start.y,
    near: near(),
  });
  const current = (droppable = inside() && !(taken && near())): TabDrag => {
    const dragged = slots[from]!;
    const last = slots.at(-1)!;
    const moved = at.x - start.x + strip.scrollLeft - start.scroll;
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
      out: !droppable,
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
    const asks = near();
    if (!asks) taken = false;
    onChange(current());
    if (asks || !inside()) {
      left = true;
      void outside.move(outsideAt()).then((answer) => {
        if (answer === undefined || state !== "dragging" || !near()) return;
        taken = answer;
        onChange(current());
      });
    } else if (left) {
      left = false;
      outside.leave();
    }
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    if (state === "dragging") onChange(undefined);
    if (left) outside.leave();
    left = false;
  };
  const cancel = () => {
    if (state !== "dragging") return;
    stop();
    state = "cancelled";
  };
  const end = () => {
    pageDocument.removeEventListener("pointermove", move);
    pageDocument.removeEventListener("pointerup", up);
    pageDocument.removeEventListener("pointercancel", end);
    pageDocument.removeEventListener("keydown", key, true);
    target.removeEventListener("lostpointercapture", end);
    pageWindow.removeEventListener("blur", end);
    if (abandon === end) abandon = giveUp = undefined;
    stop();
  };
  const up = (e: PointerEvent) => {
    at = { x: e.clientX, y: e.clientY };
    const pressed = state === "pressed";
    // 웹뷰 밖의 여유면 Rust 에 묻고, 제 줄 안이라고 하면 이 자리로 차례를 바꾼다.
    const drag = state === "dragging" ? current(inside()) : undefined;
    const dropped = drag && (drag.out || near()) ? outsideAt() : undefined;
    // 놓은 것은 거둔 것이 아니다.
    if (dropped) left = false;
    end();
    if (pressed) return;
    // 끌다 놓으면 뒤따르는 click 은 누르기가 아니다. 같은 흐름의 click 뒤에 지운다.
    suppressedClick = id;
    setTimeout(() => {
      if (suppressedClick === id) suppressedClick = undefined;
    }, 0);
    const reorder = () => {
      if (drag && drag.to !== drag.from) onDrop(drag.to);
    };
    if (!dropped) return reorder();
    void outside.drop(dropped).then((took) => {
      if (!took) reorder();
    });
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || state !== "dragging") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  pageDocument.addEventListener("pointermove", move);
  pageDocument.addEventListener("pointerup", up);
  pageDocument.addEventListener("pointercancel", end);
  pageDocument.addEventListener("keydown", key, true);
  pageWindow.addEventListener("blur", end);
  abandon = end;
  giveUp = cancel;
  try {
    target.setPointerCapture(event.pointerId);
    target.addEventListener("lostpointercapture", end);
  } catch {
    // 이미 끝난 포인터(합성 사건 등)는 잡을 수 없다 — blur · 새 끌기가 남은 끌기를 끝낸다.
  }
}
