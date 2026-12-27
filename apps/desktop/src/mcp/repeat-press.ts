// 앞 승인 요청에 답한 누름의 되풀이를 가린다. 답하면 다음 요청이 같은 자리에 곧바로 뜨고 처음 포커스가 [거절] 이라, 두 번 누른 손이나
// 누르고 있는 Enter 가 읽지도 않은 요청을 거절한다. [거절] 은 잠그지 않는 단추이므로(approval-dialog.tsx) 시간을 재어 막지 않고
// 이어진 누름만 버린다.

import { currentWindow, pressedAt } from "../window/app-windows";

/** 이 시간(밀리초) 안에 이어진 누름은 앞 누름의 되풀이다. macOS · Windows 의 두 번 누르기 기본 간격이다. */
export const REPEAT_PRESS_MS = 500;

/** 포인터가 이만큼(px) 안에서 다시 누르면 같은 자리다. */
const SAME_PLACE_PX = 12;

/** 답이 된 누름 가운데 되풀이를 가리는 데 쓰는 것. `detail` 이 0 이면 키보드 · 화면 낭독기의 누름이다. */
export type Press = Pick<MouseEvent, "detail" | "clientX" | "clientY" | "timeStamp"> & {
  target?: EventTarget | null;
};

// 페이지 하나에 하나다. 다른 머신의 요청이 이어서 떠도, 에디터 탭의 새 창에 떠도 같은 손이다. `timeStamp` 는 본 창의 시계로 갖는다.
let last: Press | undefined;

/**
 * 누른 때. 키로 누른 `onClick` 은 react-aria 가 `keyup` 을 처리하며 만든 사건으로 부르고, 그 `timeStamp` 는 만든 때다. 그동안 브라우저가
 * 처리하고 있는 사건(그 창의 `window.event`)이 그 `keyup` 이다.
 */
function timeOf(press: Press): number {
  const now = currentWindow().event;
  return pressedAt(press.detail === 0 && now instanceof KeyboardEvent ? now : press);
}

/** 이 누름으로 답했다. */
export function answeredWith(press: Press): void {
  const { detail, clientX, clientY } = press;
  last = { detail, clientX, clientY, timeStamp: timeOf(press) };
}

/**
 * 앞 요청에 답한 누름의 되풀이인가. 포인터는 단추가 아니라 자리로 본다 — 요청마다 단추 수가 달라, 방금 누른 허용의 자리에 다음 요청의
 * [거절] 이 올 수 있다. 시간은 처리한 때가 아니라 누른 때(`timeStamp`)로 잰다 — 다음 창을 그리느라 화면이 멈추면 둘째 누름이 늦게
 * 처리된다. 참이면 그 누름부터 다시 센다 — 이어진 셋째 · 넷째 누름도 되풀이다.
 */
export function repeatsAnswer(press: Press): boolean {
  const at = timeOf(press);
  if (!last || at - last.timeStamp >= REPEAT_PRESS_MS) return false;
  if ((last.detail === 0) !== (press.detail === 0)) return false;
  const away = Math.hypot(press.clientX - last.clientX, press.clientY - last.clientY);
  if (press.detail !== 0 && away > SAME_PLACE_PX) return false;
  last = { ...last, timeStamp: at };
  return true;
}

/** 앞 답을 잊는다. 시험만 부른다. */
export function forgetAnswer(): void {
  last = undefined;
}
