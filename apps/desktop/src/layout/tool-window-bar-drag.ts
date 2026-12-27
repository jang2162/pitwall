// 툴 윈도우 바 단추 끌기(10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴 윈도우 바」 · 「공통」 의 「툴 윈도우 아이콘 드래그」, 19-v1-plan V1-46): 단추를 다른 바 묶음에
// 놓으면 그 툴 윈도우를 그 묶음의 dock 으로 옮긴다(`moveToolWindow`). 같은 묶음 · 바 밖에 놓으면 아무것도 하지 않는다.
//
// HTML5 끌기가 아니라 포인터 사건으로 한다 — HTML5 끌기는 dockview 의 놓을 자리(탭 · 그룹 내용의 drop target)를 깨워 그 위를 지날 때
// 그쪽 처리를 거치고, 데스크톱 창의 파일 드롭 처리(src-tauri drop_import.rs)와도 같은 길을 쓴다. 포인터 사건은 둘 다 건드리지 않는다.
// 놓을 자리는 바의 묶음 요소(`data-tool-window-drop`)의 둘레로 가린다.
//
// 끄는 동안의 상태(무엇을 · 어느 묶음에서 · 지금 어느 묶음 위)는 두 바(왼쪽 · 오른쪽)가 함께 본다 — 빈 묶음이 놓을 자리로 나타나고,
// 놓을 수 있는 묶음이 강조된다. 창마다 웹뷰가 따로라 모듈에 하나 둔다.

import type { DockviewApi } from "dockview-react";
import { createStore } from "zustand";

import { type Dock, moveToolWindow } from "./project-layout";
import { pageDocument } from "../window/app-windows";

export interface BarDrag {
  id: string;
  /** 단추가 있던 묶음. 여기 놓으면 아무것도 하지 않는다. */
  from: Dock;
  /** 지금 포인터 아래의 묶음(없으면 바 밖). */
  over: Dock | undefined;
}

export const barDrag = createStore<{ drag: BarDrag | undefined }>(() => ({ drag: undefined }));

/** 이만큼(px) 움직여야 끌기로 친다 — 그보다 작으면 누르기(토글)다. */
const DRAG_THRESHOLD = 4;

/** 끌다 놓은 단추. 놓은 뒤 따라오는 click 이 토글을 부르지 않게 그 흐름 동안만 남긴다. */
let suppressedClick: string | undefined;

/** 진행 중인 끌기를 놓지 않고 끝낸다(듣기를 풀고 상태를 지운다). 새 끌기가 남은 앞 끌기를 먼저 끝낼 때 쓴다. */
let abandonCurrent: (() => void) | undefined;

/** 이 단추의 click 을 건너뛸까(끌다 놓은 직후). */
export function takeSuppressedClick(id: string): boolean {
  if (suppressedClick !== id) return false;
  suppressedClick = undefined;
  return true;
}

/** 화면 좌표 아래의 바 묶음. */
function dropAt(doc: Document, x: number, y: number): Dock | undefined {
  for (const el of doc.querySelectorAll<HTMLElement>("[data-tool-window-drop]")) {
    const r = el.getBoundingClientRect();
    if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
      return el.dataset.toolWindowDrop as Dock;
  }
  return undefined;
}

/**
 * 단추의 pointerdown 에서 부른다. 문서에 포인터 사건을 걸어 끌기를 따라가고, 놓으면 옮기고, 끝나면 푼다. Escape 는 끌기를
 * 그만둔다.
 *
 * 놓기(pointerup)를 못 받고 끝나는 길도 닫는다 — 남은 끌기는 나중의 엉뚱한 pointerup(다른 단추 누르기)을 제 놓기로 받아 툴
 * 윈도우를 옮긴다(V1-46 리뷰 F1). 누른 단추에 포인터를 잡아(`setPointerCapture`) 그 잡기를 잃으면(`lostpointercapture` — 놓기
 * 뒤에도 오지만 그때는 이미 풀었다. 끄는 동안 단추가 DOM 에서 빠지거나 옮겨져도 온다(WebKit) — 끄는 동안 단추를 다시 만들지
 * 않는다) 놓지 않고 끝내고, 창을 떠나면(`window` `blur` — 끄는 중 ⌘Tab 등) 그만두고, 새 끌기는 남은 앞
 * 끌기를 먼저 끝낸다.
 */
export function startBarDrag(
  event: { button: number; clientX: number; clientY: number; pointerId?: number },
  {
    api,
    id,
    from,
    doc = pageDocument,
    target,
  }: {
    api: DockviewApi;
    id: string;
    from: Dock;
    doc?: Document;
    /** 누른 단추. 포인터를 여기에 잡는다. */
    target?: Element;
  },
) {
  if (event.button !== 0) return;
  abandonCurrent?.();
  const start = { x: event.clientX, y: event.clientY };
  const view = doc.defaultView;
  // 누르기 → (움직이면) 끌기 → (Escape 면) 그만둠. 그만둔 뒤에도 손을 뗄 때까지 듣는다 — 뒤따르는 click 을 건너뛰게.
  let state: "pressed" | "dragging" | "cancelled" = "pressed";
  const move = (e: PointerEvent) => {
    if (state === "cancelled") return;
    if (state === "pressed") {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD) return;
      state = "dragging";
    }
    const over = dropAt(doc, e.clientX, e.clientY);
    const now = barDrag.getState().drag;
    if (!now || now.over !== over) barDrag.setState({ drag: { id, from, over } });
  };
  const end = () => {
    doc.removeEventListener("pointermove", move);
    doc.removeEventListener("pointerup", up);
    doc.removeEventListener("pointercancel", end);
    doc.removeEventListener("keydown", key, true);
    target?.removeEventListener("lostpointercapture", end);
    view?.removeEventListener("blur", end);
    if (abandonCurrent === end) abandonCurrent = undefined;
    if (barDrag.getState().drag) barDrag.setState({ drag: undefined });
  };
  const up = (e: PointerEvent) => {
    const was = state;
    end();
    if (was === "pressed") return;
    // 끌다 놓았으면 뒤따르는 click 은 토글이 아니다. 같은 흐름의 click 뒤에 지운다.
    suppressedClick = id;
    setTimeout(() => {
      if (suppressedClick === id) suppressedClick = undefined;
    }, 0);
    if (was === "cancelled") return;
    const to = dropAt(doc, e.clientX, e.clientY);
    if (to !== undefined && to !== from) moveToolWindow(api, id, to);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || state !== "dragging") return;
    e.preventDefault();
    e.stopPropagation();
    state = "cancelled";
    barDrag.setState({ drag: undefined });
  };
  doc.addEventListener("pointermove", move);
  doc.addEventListener("pointerup", up);
  doc.addEventListener("pointercancel", end);
  doc.addEventListener("keydown", key, true);
  view?.addEventListener("blur", end);
  abandonCurrent = end;
  if (target && event.pointerId !== undefined) {
    try {
      target.setPointerCapture(event.pointerId);
      target.addEventListener("lostpointercapture", end);
    } catch {
      // 이미 끝난 포인터(합성 사건 등)는 잡을 수 없다 — blur · 새 끌기가 남은 끌기를 끝낸다.
    }
  }
}
