// 듣기를 잃은 탭의 화면을 새로 그린다. 에디터 탭의 새 창이 탭을 옮길 틈 없이 사라지면(tab-windows.ts) 브라우저가 그 문서에 있던 요소의 사건 듣기를
// 모두 뗀 뒤다. dockview 가 쥔 상자(React 가 듣는 곳)도 그 가운데 있어, 안의 것만 다시 그려서는 여전히 눌리지 않는다 — 새 상자를 만들어 거기에 처음부터
// 그린다. 화면 밖에 있는 것(문서 모델의 글 · 되돌리기 기록 · 커서 · 스크롤, 고치던 흐름)과 [`useKept`] 로 만든 것(DB 문서의 연결 · 결과 · 제출하지 않은
// 고침)은 남고, 화면만 갖고 있던 것은 처음으로 돌아간다.

import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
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
  const [kept] = useState(() => new Map<string, unknown>());
  return <Kept value={kept}>{time === 0 ? children : <Fresh key={time}>{children}</Fresh>}</Kept>;
}

const Kept = createContext<Map<string, unknown> | undefined>(undefined);

/** 화면을 새로 그려도 이어 쓰는 것. `name` 은 패널 안에서 하나다. 패널이 닫힐 때의 정리는 부른 쪽이 한다. */
export function useKept<T>(name: string, create: () => T): T {
  const kept = useContext(Kept);
  const [value] = useState(() => {
    if (kept?.has(name)) return kept.get(name) as T;
    const made = create();
    kept?.set(name, made);
    return made;
  });
  return value;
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
