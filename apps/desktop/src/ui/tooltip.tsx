// 공용 툴팁(10-ui §5.1 「호버 0.5s」 · §6 「툴팁」). 아이콘만 든 단추 · 툴바 단추의 이름(과 첫 단축키)을 보인다.
//
// - 네이티브 `title` 대신 쓰는 까닭: `title` 툴팁은 OS · 웹뷰가 그려 지연 · 모양 · 자리를 정할 수 없고, 앱 창에서 뜨지 않는다는
//   보고가 있었으며, 어느 브라우저도 키보드 포커스에는 띄우지 않는다. 이것으로 바꾼 자리에서는 `title` 을 걷는다 — 둘이 함께 뜨지 않게.
// - 마우스를 올리고 `TOOLTIP_DELAY_MS` 뒤에 뜬다. 하나가 떠 있다가 옆 단추로 옮기면 곧바로 뜬다(Radix `skipDelayDuration`).
//   누르면 닫히고 그 단추를 떠날 때까지 다시 뜨지 않는다. 툴팁 위로 마우스를 옮겨도 남지 않는다(`disableHoverableContent`) — 남으면
//   툴팁이 옆 단추를 덮은 채 머문다.
// - 키보드 포커스(`:focus-visible`)에는 곧바로 뜬다. 마우스로 고른 메뉴가 닫히며 포커스가 트리거로 돌아올 때처럼 스크립트가 옮긴
//   포커스가 `focus-visible` 이 아니면 뜨지 않는다. WebKit 은 단추를 누른 뒤의 스크립트 포커스는 아니라고, 빈자리를 누른 뒤의 것은
//   맞다고 친다(perf/tooltip-check) — 뒤의 경우에는 뜬다.
// - 꺼진 단추에도 뜬다 — 앱의 WebKit 은 꺼진 단추에도 pointer 사건을 보낸다(perf/tooltip-check). 꺼진 까닭을 툴팁에 두는 단추가 있다.
// - 창 가장자리에서는 반대쪽으로 뒤집거나 밀어 넣어 잘리지 않는다(`collisionPadding`). 몸은 body 의 포털이라 패널 경계에 잘리지 않고
//   창 안 겹침 위에 그려진다(styles.css 「창 위에 뜨는 층」).
//
// ⚠ 트리거는 `data-state`(closed · delayed-open · instant-open)를 단다. 아이가 제 `data-state` 를 props 뒤에 두지 않는 Radix 부품
// (ToggleGroup.Item 의 on · off 등)이면 그 값이 툴팁의 것으로 덮여 `data-[state=on]:` 칠이 오류 없이 사라진다 — 그런 아이는
// `aria-checked:` · `aria-pressed:` 로 칠한다(theme/theme-switcher.tsx). 공용 단추 · 맨 `<button>` 은 아이 쪽 값이 이긴다(메뉴 트리거의
// open · closed 가 남는다).
//
// 앱 뿌리(main.tsx)의 `TooltipProvider` 가 지연을 나눈다. 뿌리 밖(시험 · 검사 페이지)에서 그리면 툴팁마다 제 Provider 를 둔다.

import * as RadixTooltip from "@radix-ui/react-tooltip";
import {
  createContext,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
  useContext,
} from "react";

/** 마우스를 올린 뒤 뜨기까지(10-ui §5.1 「호버 0.5s」). */
export const TOOLTIP_DELAY_MS = 500;
/** 툴팁이 닫힌 뒤 이 안에 다른 단추에 올리면 지연 없이 뜬다. */
export const TOOLTIP_SKIP_DELAY_MS = 300;

const InProvider = createContext(false);

/** 창의 툴팁들이 지연을 나누게 한다. 앱 뿌리에 하나 둔다. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <InProvider value={true}>
      <RadixTooltip.Provider
        delayDuration={TOOLTIP_DELAY_MS}
        skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}
        disableHoverableContent
      >
        {children}
      </RadixTooltip.Provider>
    </InProvider>
  );
}

/** 스크립트가 옮긴 포커스(`focus-visible` 이 아닌 것)로는 열지 않는다 — Radix 는 기본을 막은 사건을 건너뛴다. */
function openOnVisibleFocusOnly(e: FocusEvent<HTMLElement>) {
  let visible = true;
  try {
    visible = e.currentTarget.matches(":focus-visible");
  } catch {
    // `:focus-visible` 을 모르는 환경이면 포커스마다 연다.
  }
  if (!visible) e.preventDefault();
}

export interface TooltipProps {
  /** 보일 이름. 비었으면 툴팁 없이 `children` 만 그린다. */
  label: string | undefined;
  /** 이름 뒤에 흐리게 붙는 단축키(키맵의 첫 단축키 글 — `shortcuts(action)[0]?.text`). */
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  /** 툴팁을 다는 요소 하나. 사건 처리기 · ref 를 받는 요소여야 한다(Radix `asChild`). */
  children: ReactElement;
}

export function Tooltip({ label, shortcut, side = "bottom", children }: TooltipProps) {
  const inProvider = useContext(InProvider);
  if (!label) return children;
  const tip = (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild onFocus={openOnVisibleFocusOnly}>
        {children}
      </RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={4}
          collisionPadding={4}
          data-pw-tooltip=""
          className="pointer-events-none flex max-w-[min(360px,var(--radix-tooltip-content-available-width))] items-baseline gap-2 rounded-sm border border-ui-border bg-ui-panel px-1.5 py-0.5 text-ui-sm break-words text-ui-foreground shadow-md select-none"
        >
          <span data-pw-tooltip-label="">{label}</span>
          {shortcut && (
            <span data-pw-tooltip-shortcut="" className="flex-none text-ui-muted-foreground">
              {shortcut}
            </span>
          )}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
  return inProvider ? (
    tip
  ) : (
    <RadixTooltip.Provider
      delayDuration={TOOLTIP_DELAY_MS}
      skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}
      disableHoverableContent
    >
      {tip}
    </RadixTooltip.Provider>
  );
}
