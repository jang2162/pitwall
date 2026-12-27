// 요소가 지금 있는 창. 탭이 새 창으로 옮겨지면 바뀐다.

import { type RefObject, useEffect, useMemo, useState } from "react";

import { pageWindow } from "./app-windows";
import { onSettle } from "./settle";

/** Glide 가 마우스를 듣는 창(`experimental`). `ref` 는 그리드를 담은 요소다. */
export function useGlideWindow(ref: RefObject<Element | null>): { eventTarget: Window } {
  const [own, setOwn] = useState<Window>(pageWindow);
  const [told, setTold] = useState<Window>(pageWindow);
  useEffect(() => {
    const look = () => setOwn(ref.current?.ownerDocument.defaultView ?? pageWindow);
    look();
    return onSettle(look);
  }, [ref]);
  // Glide 는 듣는 창을 effect 에서 바꾸고 다음 그리기에 쓴다. 넘기는 것이 같으면 다시 그리지 않으므로 같은 창을 담은 새 값을 한 번 더 넘긴다 —
  // 그러지 않으면 새 창에서 눌러도 듣지 않는다.
  useEffect(() => setTold(own), [own]);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ eventTarget: own }), [own, told]);
}
