// 토스트(10-ui 「빈 상태 · 오류 상태」). 그리는 것은 `@develma/ui` 이고, 무엇을 언제 띄우는지는 notifications/notifications.tsx 가 정한다.
//
// - 닫힐 때 화면 전환(View Transition)을 쓰지 않는다. 웹뷰 전체를 찍어 바꾸는 일이라 그동안 에디터 · 터미널에 치는 글이 늦게 보인다.
// - 실패(`danger`)와 진행 중(`progress`)은 저절로 닫히지 않는다(부품의 규칙).

import { createToaster, ToastRegion } from "@develma/ui";

import { useAppStrings } from "../i18n/app-strings";
import { useProjectStrings } from "../layout/strings";

/** 동시에 떠 있는 토스트의 최대 수. */
export const TOAST_LIMIT = 3;

/** 이 창의 토스트. */
export const toast = createToaster({
  maxVisibleToasts: TOAST_LIMIT,
  wrapUpdate: (update) => update(),
});

/** 토스트가 뜨는 자리: 상태바(22px) 위 오른쪽. 창에 하나 둔다. */
export function Toasts() {
  return (
    <ToastRegion
      queue={toast.queue}
      aria-label={useProjectStrings().toolWindows.notifications}
      closeLabel={useAppStrings().parts.close}
      className="bottom-[22px]"
    />
  );
}
