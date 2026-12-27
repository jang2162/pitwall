// 요소가 지금 있는 창. 탭이 새 창으로 옮겨지면 바뀐다.

import { type RefObject, useEffect, useReducer, useState } from "react";

import { pageWindow } from "./app-windows";
import { onSettle } from "./settle";

export function useOwnWindow(ref: RefObject<Element | null>): Window {
  const [own, setOwn] = useState<Window>(pageWindow);
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const look = () => setOwn(ref.current?.ownerDocument.defaultView ?? pageWindow);
    look();
    return onSettle(look);
  }, [ref]);
  // Glide 는 듣는 창을 effect 에서 바꾸고 다음 그리기에 쓴다.
  useEffect(again, [own, again]);
  return own;
}
