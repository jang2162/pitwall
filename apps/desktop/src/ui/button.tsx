// 공용 단추(19-v1-plan V1-43, 10-ui 「접근성 · 기타」). 웹뷰의 단추는 이것을 쓴다 — 파일마다 단추 클래스 상수를 두지 않는다.
//
// 변형:
// - `primary` — 대화상자 · 양식의 기본 행동(Enter 가 누르는 것). 칠한 단추(`ui.primaryBackground` 위 `ui.accentForeground` — 다크의 `ui.accent` 위
//   흰 글자는 본문 대비에 못 미쳐 따로 둔 토큰이다). 마우스 올림 · 누름은 배경만
//   `ui.primaryHoverBackground` · `ui.primaryPressedBackground` 로 바꾼다 — 테두리까지 짙게 하면 다크 패널 위 모양 대비가 3:1 아래다.
// - `neutral` — 기본 행동이 물러나는 것([취소] · [거절] · [신뢰하지 않음])일 때 primary 대신. 로고의 빨강을 칠한 [취소] 는 되돌릴 수
//   없는 행동으로 읽힌다. 칠한 중립색(`ui.mutedForeground` 위 `ui.panelBackground`)이다.
// - `secondary` — 보통 단추. 테두리를 두른 패널색.
// - `ghost` — 툴바 · 아이콘 단추. 테두리 · 배경 없이 마우스를 올리면 칠한다. 글자색은 놓인 곳(툴바 · 툴 윈도우 머리)을
//   물려받는다 — 흐린 아이콘 단추는 `className` 으로 `text-ui-muted-foreground` 를 준다(다른 변형은 글자색을 정해 덮을 수 없다).
//   secondary · ghost 는 켜고 끄는 단추(`aria-pressed`)면 켜진 동안 고른 행 배경(`ui.activeBackground`)으로 칠한다.
// - `danger` — 되돌릴 수 없는 행동(저장 안 함 · 지우기 · 강제 push · 변경 버리기 · DROP). 테두리와 글자를 `ui.danger` 로.
//   기본 행동이 되돌릴 수 없는 행동이면 primary 가 아니라 danger 다 — 칠하지 않는 까닭은 칠한 빨강이 primary(로고의
//   빨강)와 같아 보여서다: 칠함은 기본 행동, 테두리는 되돌릴 수 없는 행동이다.
//
// 크기는 지금 쓰는 것만: `md` 대화상자, `sm` 패널 · 설정(기본), `xs` 배너 · 알림 줄, `mini` 좁은 줄 안, `bar` 툴바 줄(22px).
// 아이콘만 든 정사각 상자는 `icon-sm` 18px(입력 칸 머리 — 커밋 메시지의 기록 단추), `icon` 20px(툴 윈도우 머리), `icon-lg` 22px
// (커밋 툴 윈도우 툴바)로 — 상자 크기를 `className` 으로 덧대지 않는다(`mini` 의 옆 여백이 상자 안쪽 폭을 줄인다, V1-44).
// 단추 글은 줄바꿈하지 않는다 — 좁은 줄에서는 옆의 글이 줄바꿈하거나 단추 줄이 `flex-wrap` 으로 꺾인다. 길이를 알 수 없는 이름(브랜치 ·
// 머신)이 든 단추만 `truncate` 로 줄이고 전체를 `title` 로 준다.
// 글자 크기는 정하지 않는다 — 부르는 쪽의 글자를 따르고, 다르게 둘 때는 `className` 으로 토큰(`text-ui-*`)을 준다.
//
// 툴팁(ui/tooltip-dom.ts): 아이콘 크기(`icon-sm` · `icon` · `icon-lg`)의 단추는 `tooltip` 이 없으면 `title` · `aria-label` 을 툴팁으로 보인다 —
// 아이콘만 든 단추는 이름이 보이지 않아서다. 그 `title` 은 DOM 에 두지 않는다(네이티브 툴팁과 겹치지 않게). 다른 크기도 `tooltip` 을
// 주면 툴팁을 단다. 단축키가 있는 액션 단추는 `shortcut` 에 첫 단축키 글을 준다.
//
// 마우스 올림은 켜진 단추에만(`enabled:`) 칠해 꺼진 단추에서 배경을 되돌리지 않아도 된다. `className` 은 덧붙인다 — 배치(여백 ·
// 정렬 · `flex`)만 주고, 위의 색 · 안쪽 여백을 덮는 클래스는 주지 않는다(같은 속성의 두 클래스는 CSS 의 차례로 갈려 어느 쪽이 이길지
// 정해지지 않는다).

import type { ButtonHTMLAttributes, Ref } from "react";

import { tooltipAttributes } from "./tooltip-dom";

export type ButtonVariant = "primary" | "neutral" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "xs" | "mini" | "bar" | "icon-sm" | "icon" | "icon-lg";

const BASE =
  "rounded-sm whitespace-nowrap disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ui-accent";

export const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border border-ui-primary-background bg-ui-primary-background text-ui-accent-foreground enabled:hover:bg-ui-primary-hover enabled:active:bg-ui-primary-pressed",
  neutral:
    "border border-ui-muted-foreground bg-ui-muted-foreground text-ui-panel enabled:hover:border-ui-foreground enabled:hover:bg-ui-foreground",
  secondary:
    "border border-ui-border bg-ui-panel text-ui-foreground enabled:hover:bg-ui-hover aria-pressed:bg-ui-active",
  ghost: "enabled:hover:bg-ui-hover aria-pressed:bg-ui-active",
  danger: "border border-ui-danger bg-ui-panel text-ui-danger enabled:hover:bg-ui-hover",
};

export const BUTTON_SIZES: Record<ButtonSize, string> = {
  md: "px-3 py-1",
  sm: "px-2 py-0.5",
  xs: "px-2 py-px",
  mini: "px-1",
  bar: "flex h-[22px] min-w-0 items-center gap-1 px-1.5",
  "icon-sm": "flex size-[18px] items-center justify-center",
  icon: "flex size-5 items-center justify-center",
  "icon-lg": "flex size-[22px] items-center justify-center",
};

/** 단추의 클래스. React 밖에서 DOM 으로 단추를 만드는 곳(lsp/install-banner.ts)이 쓴다. */
export function buttonClass(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "sm",
  className?: string,
): string {
  return [BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], className].filter(Boolean).join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  ref?: Ref<HTMLButtonElement>;
  /** 툴팁 글. 아이콘 크기는 없으면 `title` · `aria-label` 이다(위 머리 주석). */
  tooltip?: string;
  /** 툴팁에 이름과 함께 보일 단축키 글. */
  shortcut?: string;
}

const ICON_SIZES: ReadonlySet<ButtonSize> = new Set(["icon-sm", "icon", "icon-lg"]);

/** `type` 은 따로 주지 않으면 `button` 이다 — 양식 안에서 뜻하지 않게 제출하지 않게. 제출 단추는 `type="submit"` 을 준다. */
export function Button({
  variant = "secondary",
  size = "sm",
  className,
  type = "button",
  tooltip,
  shortcut,
  title,
  ...rest
}: ButtonProps) {
  const tip = tooltip ?? (ICON_SIZES.has(size) ? (title ?? rest["aria-label"]) : undefined);
  return (
    <button
      {...tooltipAttributes(tip, { shortcut })}
      {...rest}
      title={tip ? undefined : title}
      type={type}
      data-variant={variant}
      className={buttonClass(variant, size, className)}
    />
  );
}
