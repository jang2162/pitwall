// 앞 승인 요청에 답한 누름의 되풀이를 가린다. 답하면 다음 요청이 같은 자리에 곧바로 뜨고 처음 포커스가 [거절] 이라, 두 번 누른 손이나
// 누르고 있는 Enter 가 읽지도 않은 요청을 거절한다. [거절] 은 잠그지 않는 단추이므로(approval-dialog.tsx) 시간을 재어 막지 않고
// 이어진 누름만 버린다.

/** 이 시간(밀리초) 안에 이어진 누름은 앞 누름의 되풀이다. macOS · Windows 의 두 번 누르기 기본 간격이다. */
export const REPEAT_PRESS_MS = 500;

/** 누른 수단. 마우스는 단추까지 본다 — 다른 단추로 옮겨 누른 것은 되풀이가 아니다. */
export type PressedWith = "key" | `pointer:${string}`;

/** `detail` 이 0 이면 키보드 · 화면 낭독기의 누름이다. */
export const pressedWith = (event: { detail: number }, button: string): PressedWith =>
  event.detail === 0 ? "key" : `pointer:${button}`;

// 창(웹뷰) 하나에 하나다. 다른 머신의 요청이 이어서 떠도 같은 손이다.
let last: { how: PressedWith; at: number } | undefined;

/** 이 누름으로 답했다. */
export function answeredWith(how: PressedWith): void {
  last = { how, at: Date.now() };
}

/** 앞 요청에 답한 누름의 되풀이인가. 참이면 그 누름부터 다시 센다 — 이어진 셋째 · 넷째 누름도 되풀이다. */
export function repeatsAnswer(how: PressedWith): boolean {
  if (last?.how !== how || Date.now() - last.at >= REPEAT_PRESS_MS) return false;
  last.at = Date.now();
  return true;
}

/** 앞 답을 잊는다. 시험만 부른다. */
export function forgetAnswer(): void {
  last = undefined;
}
