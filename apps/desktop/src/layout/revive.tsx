// 듣기를 잃은 탭의 화면을 새로 그린다. 에디터 탭의 새 창이 탭을 옮길 틈 없이 사라지면(tab-windows.ts) 브라우저가 그 문서에 있던 요소의 사건 듣기를
// 모두 뗀 뒤다. dockview 가 쥔 상자(React 가 듣는 곳)도 그 가운데 있어, 안의 것만 다시 그려서는 여전히 눌리지 않는다 — 새 상자를 만들어 거기에 처음부터
// 그린다. 화면 밖에 있는 것(문서 모델의 글 · 되돌리기 기록 · 커서 · 스크롤, DB 와 흐름의 고치던 글)은 남고, 화면만 갖고 있던 것은 처음으로 돌아간다.

import { type ReactNode, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { createStore, useStore } from "zustand";

const times = createStore<Readonly<Record<string, number>>>(() => ({}));

/** 그 패널들의 탭 머리와 내용을 새로 그린다. */
export function revive(panels: readonly string[]) {
  times.setState((s) => ({ ...s, ...Object.fromEntries(panels.map((p) => [p, (s[p] ?? 0) + 1])) }));
}

/** 패널마다 새로 그린 횟수. 시험이 본다. */
export const revived = () => times.getState();
export const forgetRevived = () => times.setState({}, true);

/** 패널 `id` 의 화면. [`revive`] 할 때마다 새 상자에 처음부터 그린다. */
export function Revivable({ id, children }: { id: string; children: ReactNode }) {
  const time = useStore(times, (s) => s[id] ?? 0);
  return time === 0 ? children : <Fresh key={time}>{children}</Fresh>;
}

function Fresh({ children }: { children: ReactNode }) {
  const [box] = useState(() => {
    const made = document.createElement("div");
    made.className = "h-full";
    return made;
  });
  const place = useCallback((at: HTMLElement | null) => void at?.append(box), [box]);
  return (
    <div ref={place} className="h-full">
      {createPortal(children, box)}
    </div>
  );
}
