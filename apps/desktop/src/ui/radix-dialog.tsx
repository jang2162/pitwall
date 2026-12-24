// 아직 옮기지 않은 Radix 창이 `@develma/ui`(React Aria) 창과 한 화면에 있게 하는 다리(21-ui-migration 「섞여 있는 동안」). Radix 창은 모두
// 이것으로 부르고, 마지막 창을 옮길 때 이 파일을 지운다.
//
// 편집 창이 떠 있을 때 Host 가 부르는 창(MCP 승인 · git 암호 · 종료 확인)이 그 위에 뜬다. React Aria 는 제 창 밖에 새로 생긴 것을
// `inert` 로 막고 포커스를 되가져가는데, Radix 도 포커스를 가둬 둘이 서로 빼앗다 창이 멈춘다. React Aria 가 제 위의 층으로 보는
// 표지(`data-react-aria-top-layer` — 토스트가 쓴다)를 달아 막지 않게 한다.
//
// 거꾸로 Radix 창이 먼저 떠 있으면 ui 창은 그 창이 닫힐 때까지 기다린다(`useRadixGone`). Radix 는 제 창 밖의 포커스를 되가져가고 누름을
// 막아, 위에 그려진 ui 창에 답할 수 없다.

import * as Radix from "@radix-ui/react-dialog";
import { type ComponentProps, useLayoutEffect, useState, useSyncExternalStore } from "react";

const ABOVE = { "data-react-aria-top-layer": "" };

export const { Root, Trigger, Portal, Title, Description, Close } = Radix;

export function Overlay(props: ComponentProps<typeof Radix.Overlay>) {
  return <Radix.Overlay {...ABOVE} {...props} />;
}

let open = 0;
const listeners = new Set<() => void>();
const changed = (by: number) => {
  open += by;
  for (const listener of listeners) listener();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** ui 창을 그려도 되는가. 한 번 되면 그 뒤에 온 Radix 창은 위에 뜨므로 늘 `true` 다. */
export function useRadixGone(): boolean {
  const none = useSyncExternalStore(subscribe, () => open === 0);
  const [shown, setShown] = useState(none);
  if (none && !shown) setShown(true);
  return shown || none;
}

/** 떠 있는 동안 센다. */
function Counted() {
  useLayoutEffect(() => {
    changed(1);
    return () => changed(-1);
  }, []);
  return null;
}

export function Content({ children, ...props }: ComponentProps<typeof Radix.Content>) {
  return (
    <Radix.Content {...ABOVE} {...props}>
      <Counted />
      {children}
    </Radix.Content>
  );
}
