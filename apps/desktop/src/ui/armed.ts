// 저절로 뜨는 다이얼로그의 잠금. 사람이 다른 곳에 치던 키 · 누르던 클릭이 뜬 순간의 다이얼로그에 닿아 답이 되지 않게 한다. MCP 승인
// (mcp/approval-dialog.tsx)의 허용 단추와 askpass(git/git-prompts.tsx)의 칸 · 단추가 쓴다.

import { type RefObject, useEffect, useRef, useState } from "react";

import { onWindows, pageDocument } from "../window/app-windows";
import { MODAL } from "./modal-selector";

/** 잠그는 시간(밀리초). 잠긴 동안의 키 · 포인터 누름은 이 시간을 처음부터 다시 센다. */
export const ARM_DELAY_MS = 1000;

/** 다이얼로그가 뜬 창. 그 창만 본다 — 새 창에 뜬 것은 새 창이 앞에 있을 때만 풀린다(window/overlay-window.tsx). */
const documentOf = (within: RefObject<HTMLElement | null> | undefined): Document =>
  within?.current?.ownerDocument ?? pageDocument;

/** 창이 생기거나 사라질 때마다 바뀌는 값. 사라진 창의 다이얼로그는 본 창에 다시 뜨므로 새 창에서 처음부터 다시 센다. */
function useWindowsVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => onWindows(() => setVersion((v) => v + 1)), []);
  return version;
}

/** `el` 이 든 다이얼로그 위에 다른 다이얼로그가 있는가. 나중에 뜬 것이 문서의 뒤에 붙고 위에 그려진다. */
function covered(el: Element | null | undefined): boolean {
  const own = el?.closest(MODAL);
  if (!own) return false;
  return [...own.ownerDocument.querySelectorAll(MODAL)].some(
    (other) =>
      !own.contains(other) &&
      (own.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
}

/**
 * 뜬 순간의 입력이 다이얼로그의 답이 되지 않게 잠근다. 사람이 그것을 볼 수 있게 된 순간부터 `delayMs` 를 센다(M5-14 재리뷰 G1):
 * - 컴포넌트가 요청마다 새로 그려지므로(approvals-host.tsx 의 `key`) 뜰 때 · 다른 요청으로 바뀔 때 잠긴다. `epoch` 가 바뀌면(목록 ·
 *   알림으로 다시 엶 — 이미 떠 있던 요청이어도) 다시 잠근다.
 * - 창이 앞에 없으면(`blur` · 숨김) 잠근 채 세지 않는다 — 뒤에 있는 동안 시간이 흘러 풀리지 않는다. 창이 앞으로 오면(`focus` ·
 *   보임) 처음부터 센다.
 * - 세는 동안 창에 키 · 포인터가 눌리면 처음부터 다시 센다(입력 칸 안의 키는 빼고 — 이름 칸에 치는 글자는 이 다이얼로그에 뜻을 둔
 *   것이다).
 * - 나중에 뜬 다른 다이얼로그가 `within` 이 든 다이얼로그를 가린 동안은 창이 뒤에 있을 때와 같다 — 잠근 채 세지 않고, 드러나면 처음부터
 *   센다. 안 보이는 사이에 풀리면 가린 것을 닫은 손의 둘째 누름이 드러난 단추에 닿아 답이 된다.
 * `delayMs` 가 0 이하면 늘 풀려 있다.
 *
 * `answerIn` 을 주면 글로 답하는 다이얼로그(askpass)의 규칙이다. 치던 글이 답이 되는 것만 막으면 되므로 MCP 승인보다 느슨하다 — 승인에는
 * 주지 않는다:
 * - 입력 칸 안의 키도 다시 센다. 뜨자마자 포커스가 칸으로 가서, 에디터에 치던 글이 그 칸의 키로 온다.
 * - 그 요소 안의 입력 칸을 포인터로 누르면 곧바로 푼다 — 답할 뜻이고, 누름 자체는 답이 아니다. 단추의 누름은 풀지 않는다: 답이 되는 단추는
 *   `answerIn` 없는 잠금을 따로 둔다. 칸 밖의 누름은 세기를 바꾸지 않는다.
 * - 한 번 풀리면 다시 잠그지 않는다. 암호를 복사하러 다른 앱에 다녀와도 이어서 넣는다.
 */
export function useArmed(
  delayMs: number,
  epoch = 0,
  answerIn?: RefObject<HTMLElement | null>,
  within?: RefObject<HTMLElement | null>,
): boolean {
  const [armed, setArmed] = useState(delayMs <= 0);
  const windows = useWindowsVersion();
  useEffect(() => {
    if (delayMs <= 0) return;
    const doc = documentOf(within);
    const win = doc.defaultView!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const inFront = () =>
      doc.visibilityState !== "hidden" && doc.hasFocus() && !covered(within?.current);
    const lock = () => {
      done = false;
      clearTimeout(timer);
      timer = undefined;
      setArmed(false);
    };
    const arm = () => {
      clearTimeout(timer);
      done = true;
      setArmed(true);
    };
    const count = () => {
      clearTimeout(timer);
      timer = setTimeout(arm, delayMs);
    };
    const pressed = (event: Event) => {
      if (done) return;
      if (answerIn) {
        if (event.type !== "keydown") {
          const input = event.target instanceof Element && event.target.closest("input");
          if (input && answerIn.current?.contains(input)) arm();
          return;
        }
      } else if (event.target instanceof HTMLInputElement) return;
      if (timer !== undefined) count();
    };
    // 요소의 blur · focus 는 거품이 없어 창의 (capture 아닌) 듣기까지 오지 않는다 — 그래도 요소에서 온 것은 거른다. 창 자체가
    // 포커스를 잃고 얻을 때만이다.
    const fromElement = (event: Event) => event.target instanceof Element;
    const away = (event: Event) => {
      if (!fromElement(event) && !(answerIn && done)) lock();
    };
    const back = (event: Event) => {
      if (fromElement(event) || (answerIn && done)) return;
      lock();
      if (inFront()) count();
    };
    const visibility = () => {
      if (answerIn && done) return;
      lock();
      if (inFront()) count();
    };
    // 다이얼로그는 포털이라 `body` 의 자식으로 붙고 떨어진다. 어느 것이 위인지가 바뀔 때만 본다.
    let under = covered(within?.current);
    const stack = new MutationObserver(() => {
      const now = covered(within?.current);
      if (now === under) return;
      under = now;
      visibility();
    });
    if (within) stack.observe(doc.body, { childList: true });
    lock();
    if (inFront()) count();
    win.addEventListener("keydown", pressed, true);
    win.addEventListener("pointerdown", pressed, true);
    win.addEventListener("mousedown", pressed, true);
    win.addEventListener("blur", away);
    win.addEventListener("focus", back);
    doc.addEventListener("visibilitychange", visibility);
    return () => {
      clearTimeout(timer);
      stack.disconnect();
      win.removeEventListener("keydown", pressed, true);
      win.removeEventListener("pointerdown", pressed, true);
      win.removeEventListener("mousedown", pressed, true);
      win.removeEventListener("blur", away);
      win.removeEventListener("focus", back);
      doc.removeEventListener("visibilitychange", visibility);
    };
  }, [delayMs, epoch, answerIn, within, windows]);
  return armed;
}

/**
 * 다른 다이얼로그에 가려졌다 드러난 지 `delayMs` 가 지나지 않았는가. 잠그지 않는 단추(승인의 [거절])가 쓴다: 위의 창이 닫히면 포커스가 그
 * 단추로 돌아와, 위에서 치던 Enter 의 둘째 누름이 답이 된다. 한 번 풀리면 다시 잠그지 않는 칸(askpass)도 쓴다. 처음 뜰 때는 참이 아니다.
 *
 * `at` 은 누른 때(사건의 `timeStamp`)다. 드러난 창을 그리느라 화면이 멈추면 둘째 누름이 늦게 처리되므로, 처리한 때로 재면 샌다.
 * 그 시각이 시계와 어긋난 키라도 드러난 지 `delayMs` 의 다섯 배가 지나면 거짓이다 — 답할 길이 막히지 않게.
 */
export function useJustRevealed(
  delayMs: number,
  within: RefObject<HTMLElement | null>,
): (at?: number) => boolean {
  const windows = useWindowsVersion();
  // 드러난 때. 드러난 적이 없거나 지금 가려져 있으면 없다.
  const shown = useRef<number>(undefined);
  useEffect(() => {
    let under = covered(within.current);
    const stack = new MutationObserver(() => {
      const now = covered(within.current);
      if (now) shown.current = undefined;
      else if (under) shown.current = performance.now();
      under = now;
    });
    stack.observe(documentOf(within).body, { childList: true });
    return () => stack.disconnect();
  }, [delayMs, within, windows]);
  return (at = performance.now()) =>
    shown.current !== undefined &&
    at < shown.current + delayMs &&
    performance.now() < shown.current + delayMs * 5;
}
