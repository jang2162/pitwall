// 두 번 누르기가 일을 두 번 하지 않게 한다. 첫 누름의 일이 둘째 누름보다 먼저 끝날 수 있어, 도는 동안 잠그는 것(`busy`)으로는 모자란 단추에
// 쓴다(다시 실행).

import { useCallback, useRef } from "react";

/** 이 안의 둘째 누름은 두 번 누르기로 본다. macOS 의 가장 느린 설정보다는 짧다. */
export const DOUBLE_PRESS_MS = 500;

export function useSinglePress(run: () => void): () => void {
  const latest = useRef(run);
  latest.current = run;
  const last = useRef(-Infinity);
  return useCallback(() => {
    const now = performance.now();
    if (now - last.current < DOUBLE_PRESS_MS) return;
    last.current = now;
    latest.current();
  }, []);
}
