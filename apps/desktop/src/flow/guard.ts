// 흐름의 허용 단추를 지키는 것. MCP 승인 창(mcp/approval-dialog.tsx)과 같은 부품이다: 뜬 직후 · 창이 뒤에 있는 동안 · 다른 창에 가려진 동안
// 잠그고(ui/armed.ts), 앞 답의 되풀이인 누름을 버린다(mcp/repeat-press.ts). 거부는 잠그지 않는다.

import { type RefObject, useEffect, useRef } from "react";

import { answeredWith, type Press, repeatsAnswer } from "../mcp/repeat-press";
import { ARM_DELAY_MS, useArmed, useJustRevealed } from "../ui/armed";

export interface Guard {
  armed: boolean;
  /** 허용 단추에서 포인터가 내려갔다. */
  press(): void;
  /** 이 누름을 허용으로 받는가. */
  allows(event: Press): boolean;
  /** 이 누름을 거부로 받는가. */
  denies(event: Press): boolean;
}

/** `epoch` 가 바뀌면(보이는 내용이 바뀌면) 다시 잠근다. `within` 은 창 안의 요소. */
export function useGuard(
  within: RefObject<HTMLElement | null>,
  epoch: number,
  delayMs = ARM_DELAY_MS,
): Guard {
  const armed = useArmed(delayMs, epoch, undefined, within);
  const justRevealed = useJustRevealed(delayMs, within);
  /** 잠금이 풀린 뒤 이 내용을 보고 내려간 포인터만 허용이 된다. */
  const pressed = useRef(false);
  useEffect(() => {
    pressed.current = false;
  }, [armed, epoch]);
  return {
    armed,
    press: () => {
      pressed.current = armed;
    },
    allows: (event) => {
      if (!armed || (event.detail > 0 && !pressed.current)) return false;
      answeredWith(event);
      return true;
    },
    denies: (event) => {
      if ((event.detail === 0 && justRevealed()) || repeatsAnswer(event)) return false;
      answeredWith(event);
      return true;
    },
  };
}
