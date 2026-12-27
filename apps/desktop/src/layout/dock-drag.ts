// dockview 탭 끌기(10-ui 「S4. 프로젝트 창 (메인)」 의 「탭 끌기」): 에디터 탭 · 가운데나 떠 있는 창의 툴 윈도우 탭 · 탭 줄 빈자리(그룹 통째).
//
// dockview 의 기본은 HTML5 끌기인데 앱에서는 움직이지 않는다 — Tauri 의 드래그 드롭 처리기가 웹뷰의 dragover · drop 을 가져간다
// (file-tree/tree-drag.ts 머리 주석). 일반 브라우저에서는 되므로 브라우저로 본 것은 근거가 되지 않는다. 그래서 dockview 를
// 포인터 방식으로 켠다(`DOCK_DRAG`). 이 앱의 dockview 는 모두 dock-view.tsx 의 `DockView` 로 연다.
//
// dockview 8.5 의 포인터 방식은 손가락 끌기로 만든 것이라 마우스에 빠진 것이 있다. `trackDockDrag` 가 창의 capture 단계에서 메운다.
// dockview 는 포인터 사건을 창에서 듣는다 — 끌기를 그만두게 하는 공개된 길이 없어 창에 `pointercancel` 을 흘린다.
//
// - 오른쪽 · 가운데 단추(macOS 의 ⌃클릭)로 누르고 움직여도 끌기가 시작된다 → 문턱을 넘기 전에 그만둔다.
// - Esc 와 창이 포커스를 잃는 것을 모른다 → 그만둔다. 창 밖에서 떼면 마지막으로 지난 자리에 놓을 수 있다 → 놓지 않는다. 새
//   창을 여는 창(tab-windows.ts)이면 거기에 새 창을 연다.
// - 놓은 뒤의 click 이 누른 요소(탭의 ×)로 간다 → 삼킨다.
// - 넘친 탭 줄을 굴리지 않는다 → 줄의 양 끝에서 굴린다.
// - 떠 있는 창의 제목 줄은 창을 옮기는 손잡이이면서 그룹을 끄는 손잡이(⇧)다. 마우스가 첫 사건에 문턱을 넘으면 창을 옮기는 대신 그룹
//   끌기가 시작된다 → 옮기기가 먼저 시작되게 한다.

import type { DockviewApi, IDockviewPanel } from "dockview-react";

import { keymapPlatform } from "../keymap/platform";
import { isComposingKey } from "../ui/ime";
import { onEachWindow } from "../window/app-windows";

/** dockview 를 여는 곳마다 주는 끌기 설정. */
export const DOCK_DRAG = { dndStrategy: "pointer" } as const;

/** 탭 줄의 양 끝에서 이 거리(CSS 픽셀) 안이면 굴린다. */
const SCROLL_EDGE = 24;
/** 한 그림에 굴리는 최대 거리(CSS 픽셀). */
const SCROLL_MAX = 12;

const TAB_STRIP = ".dv-tabs-container";
const FLOATING_HANDLE = ".dv-floating-titlebar";

interface Point {
  x: number;
  y: number;
}

/** 줄의 왼쪽 · 오른쪽 끝에서 이 그림에 굴릴 거리. 줄의 위아래를 벗어났으면 0. */
export function stripScrollStep(
  strip: { left: number; right: number; top: number; bottom: number },
  { x, y }: Point,
): number {
  if (y < strip.top || y >= strip.bottom) return 0;
  const speed = (depth: number) =>
    Math.max(1, Math.min(SCROLL_MAX, Math.ceil((depth / SCROLL_EDGE) * SCROLL_MAX)));
  // 끝을 조금 지난 자리(넘친 탭 목록 단추 · 창 가장자리)에서도 굴린다. 더 멀면 옆 그룹의 줄이다.
  if (x < strip.left - SCROLL_EDGE || x > strip.right + SCROLL_EDGE) return 0;
  if (x < strip.left + SCROLL_EDGE) return -speed(strip.left + SCROLL_EDGE - x);
  if (x > strip.right - SCROLL_EDGE) return speed(x - (strip.right - SCROLL_EDGE));
  return 0;
}

/** 포인터가 끝에 닿은 탭 줄과 굴릴 거리. */
function stripAt(root: ParentNode, point: Point): { strip: HTMLElement; step: number } | undefined {
  for (const strip of root.querySelectorAll<HTMLElement>(TAB_STRIP)) {
    if (strip.scrollWidth <= strip.clientWidth) continue;
    const step = stripScrollStep(strip.getBoundingClientRect(), point);
    if (step !== 0) return { strip, step };
  }
  return undefined;
}

/** 화면 좌표(`MouseEvent.screenX` · `screenY`). */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** 탭을 창 밖으로 끄는 동안과 놓은 때. 새 창을 여는 창만 듣는다(tab-windows.ts). */
export interface OutsideDrag {
  /** 창 밖을 지난다. 안으로 돌아왔거나 끝났으면 `at` 이 없다. */
  over(panel: IDockviewPanel, at: ScreenPoint | undefined): void;
  drop(panel: IDockviewPanel, at: ScreenPoint): void;
}

const outside = new WeakMap<DockviewApi, OutsideDrag>();

/** `api` 의 탭을 창 밖에 놓는 것을 듣는다. 없으면 창 밖에서 떼는 것은 취소다. */
export function onDragOutside(api: DockviewApi, listener: OutsideDrag): () => void {
  outside.set(api, listener);
  return () => void outside.delete(api);
}

/** 창 가장자리를 이만큼(CSS 픽셀)은 벗어나야 밖에 놓은 것이다. 손이 조금 미끄러진 것은 취소다. */
const OUTSIDE_SLACK = 24;

/** 창의 내용을 벗어났고, 그 창의 제목 줄 위도 아닌가. */
function isOutside(view: Window, e: PointerEvent): boolean {
  const { outerWidth, outerHeight, screenX, screenY } = view;
  const beyond = Math.max(
    -e.clientX,
    -e.clientY,
    e.clientX - view.innerWidth,
    e.clientY - view.innerHeight,
  );
  if (beyond < OUTSIDE_SLACK) return false;
  const { screenX: x, screenY: y } = e;
  return !(x >= screenX && x < screenX + outerWidth && y >= screenY && y < screenY + outerHeight);
}

/** `api` 의 탭 끌기에서 dockview 가 하지 않는 것을 메운다(이 파일 머리 주석). `root` 는 dockview 를 담은 요소다. 새 창에서도 한다. */
export function trackDockDrag(
  api: DockviewApi,
  root: HTMLElement,
  { mac = keymapPlatform(navigator.userAgent) === "mac" }: { mac?: boolean } = {},
) {
  const page = root.ownerDocument.defaultView;
  const stop = onEachWindow((w) => trackIn(api, w, w === page ? root : w.document.body, mac));
  return { dispose: stop };
}

function trackIn(api: DockviewApi, view: Window, root: HTMLElement, mac: boolean): () => void {
  /** 누른 뒤 첫 움직임까지. */
  let press: { id: number; at: Point; refuse: boolean; moveFloat: boolean } | undefined;
  /** `cancelled`: 그만뒀고 손을 떼기를 기다린다(그 click 을 삼키려고). */
  let drag: { id: number; cancelled: boolean; panel?: IDockviewPanel; out?: boolean } | undefined;
  let point: Point = { x: 0, y: 0 };
  let frame: number | undefined;

  const send = (type: "pointermove" | "pointercancel", pointerId: number, at: Point) =>
    view.dispatchEvent(
      new PointerEvent(type, { pointerId, clientX: at.x, clientY: at.y, pointerType: "mouse" }),
    );

  const stopScroll = () => {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    frame = undefined;
  };
  const scroll = () => {
    frame = undefined;
    if (!drag || drag.cancelled) return;
    const at = stripAt(root, point);
    if (!at) return;
    const before = at.strip.scrollLeft;
    at.strip.scrollLeft = before + at.step;
    if (at.strip.scrollLeft === before) return;
    // dockview 의 스크롤 막대는 기억한 자리를 다음 그림에 다시 쓴다 — `scroll` 사건은 그 뒤에 와서 굴린 것이 되돌려진다. 먼저 알린다.
    at.strip.dispatchEvent(new Event("scroll"));
    // 탭이 포인터 밑으로 움직였다 — 포인터는 그대로라 사건이 오지 않으므로 놓을 자리를 다시 셈하게 한다.
    send("pointermove", drag.id, point);
    frame ??= view.requestAnimationFrame(scroll);
  };

  const swallowClick = () => {
    const swallow = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    view.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => view.removeEventListener("click", swallow, { capture: true }), 0);
  };
  /** 창 밖을 지나는지를 알린다. */
  const over = (at: ScreenPoint | undefined) => {
    if (!drag?.panel || (!at && !drag.out)) return;
    drag.out = at !== undefined;
    outside.get(api)?.over(drag.panel, at);
  };
  const cancel = () => {
    if (!drag || drag.cancelled) return;
    over(undefined);
    drag.cancelled = true;
    stopScroll();
    send("pointercancel", drag.id, point);
  };

  const onDown = (e: PointerEvent) => {
    press = undefined;
    // 놓기를 못 받고 남은 끌기는 새로 누를 때 끝낸다.
    if (drag) cancel();
    drag = undefined;
    if (e.pointerType === "touch" || !(e.target instanceof Element) || !root.contains(e.target))
      return;
    press = {
      id: e.pointerId,
      at: { x: e.clientX, y: e.clientY },
      refuse: e.button !== 0 || (mac && e.ctrlKey),
      moveFloat: !e.shiftKey && e.target.closest(FLOATING_HANDLE) !== null,
    };
  };
  const onMove = (e: PointerEvent) => {
    if (press && e.pointerId === press.id) {
      const { id, at, refuse, moveFloat } = press;
      press = undefined;
      if (refuse) send("pointercancel", id, at);
      else if (moveFloat) send("pointermove", id, at);
    }
    if (!drag || e.pointerId !== drag.id) return;
    point = { x: e.clientX, y: e.clientY };
    if (!drag.cancelled) over(isOutside(view, e) ? { x: e.screenX, y: e.screenY } : undefined);
    if (!drag.cancelled && frame === undefined && stripAt(root, point))
      frame = view.requestAnimationFrame(scroll);
  };
  const onUp = (e: PointerEvent) => {
    press = undefined;
    if (!drag || e.pointerId !== drag.id) return;
    point = { x: e.clientX, y: e.clientY };
    const inside =
      point.x >= 0 && point.y >= 0 && point.x < view.innerWidth && point.y < view.innerHeight;
    const { panel, cancelled } = drag;
    const listener = !cancelled && panel && isOutside(view, e) ? outside.get(api) : undefined;
    // dockview 의 끌기를 먼저 거둔다 — 그 안의 마지막 자리에 놓이지 않게.
    if (!inside) cancel();
    else over(undefined);
    if (listener) listener.drop(panel!, { x: e.screenX, y: e.screenY });
    drag = undefined;
    stopScroll();
    swallowClick();
  };
  const onCancel = (e: PointerEvent) => {
    // 우리가 흘린 것이면 손을 뗄 때까지 기다린다.
    if (e.isTrusted) drag = press = undefined;
    stopScroll();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!drag || e.key !== "Escape" || isComposingKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };

  const started = (event: { nativeEvent: Event; panel?: IDockviewPanel }) => {
    const { pointerId, clientX, clientY, target } = event.nativeEvent as PointerEvent;
    // 창마다 하나씩 듣는다. 끌기가 시작된 창의 것만 받는다.
    if (pointerId === undefined || !(target instanceof Node) || !root.contains(target)) return;
    drag = { id: pointerId, cancelled: false, ...(event.panel && { panel: event.panel }) };
    point = { x: clientX, y: clientY };
  };
  const starts = [api.onWillDragPanel(started), api.onWillDragGroup(started)];

  view.addEventListener("pointerdown", onDown, true);
  view.addEventListener("pointermove", onMove, true);
  view.addEventListener("pointerup", onUp, true);
  view.addEventListener("pointercancel", onCancel, true);
  view.addEventListener("keydown", onKey, true);
  view.addEventListener("blur", cancel);
  return () => {
    cancel();
    stopScroll();
    starts.forEach((d) => d.dispose());
    view.removeEventListener("pointerdown", onDown, true);
    view.removeEventListener("pointermove", onMove, true);
    view.removeEventListener("pointerup", onUp, true);
    view.removeEventListener("pointercancel", onCancel, true);
    view.removeEventListener("keydown", onKey, true);
    view.removeEventListener("blur", cancel);
  };
}
