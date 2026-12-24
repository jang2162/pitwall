// 공용 단추(10-ui 「접근성 · 기타」, 21-ui-migration 「단추」). 웹뷰의 단추는 이것을 쓴다. 그리는 것은 `@develma/ui` 의 `Button` ·
// `IconButton` 이고, 여기서는 앱의 이름을 그 색 · 크기에 잇고 앱의 툴팁(ui/tooltip-dom.ts)을 단다.
//
// 변형:
// - `primary` — 대화상자 · 양식의 기본 행동(Enter 가 누르는 것). 칠한 단추는 한 묶음에 이것 하나다.
// - `secondary` — 보통 단추(테두리). 기본 행동이 물러나는 것([취소] · [거절])이면 그것도 이것이다 — 로고의 빨강을 칠한 [취소] 는 되돌릴 수
//   없는 행동으로 읽힌다. 기본인 것은 첫 포커스의 링이 알린다.
// - `ghost` — 툴바 · 아이콘 단추. 마우스를 올리면 칠한다. 아이콘은 `muted` 로 흐리게 둔다.
// - `danger` — 되돌릴 수 없는 행동(저장 안 함 · 지우기 · 강제 push · 변경 버리기 · DROP). 테두리와 글자가 `ui.danger` 다. 칠한 위험색은
//   확인 창(`@develma/ui` 의 `ConfirmDialog`)의 마지막 단추에만 있다. 목록의 행 안에서는 테두리 없는 `ghost-danger` 다.
// 켜고 끄는 단추는 `aria-pressed` 를 준다 — 켜진 동안 고른 항목의 모양이다.
//
// 크기: `md` 28px(대화상자), `sm` 24px(그 밖, 기본), `icon` 24px 정사각(아이콘만). 글자 크기도 크기가 정한다.
// 단추 글은 줄바꿈하지 않는다 — 좁은 줄에서는 옆의 글이 줄바꿈하거나 단추 줄이 `flex-wrap` 으로 꺾인다. 길이를 알 수 없는 이름(브랜치 ·
// 머신)이 든 단추는 `min-w-0` 으로 줄이고 전체를 `title` 로 준다. `className` 에는 배치(여백 · 폭 · `flex`)만 준다.
//
// 툴팁: 아이콘 단추는 `tooltip` 이 없으면 `title` · `aria-label` 을 툴팁으로 보인다. 그 `title` 은 DOM 에 두지 않는다(네이티브 툴팁과
// 겹치지 않게). 다른 크기도 `tooltip` 을 주면 단다. ui 의 툴팁은 쓰지 않는다 — 에디터의 DOM 단추까지 창에 하나인 층이 맡아야 지연과
// 모양이 갈리지 않고, 단추가 많은 목록에서 단추마다 드는 것이 없다.

import { Button as UiButton, IconButton } from "@develma/ui";
import type { ButtonHTMLAttributes, ComponentProps, Ref } from "react";

import { tooltipAttributes } from "./tooltip-dom";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "ghost-danger";
export type ButtonSize = "md" | "sm" | "icon";

const LOOKS = {
  primary: { color: "primary" },
  secondary: { color: "neutral" },
  ghost: { color: "neutral", buttonStyle: "plain" },
  danger: { color: "danger" },
  "ghost-danger": { color: "danger", buttonStyle: "plain" },
} as const;

/**
 * React 밖에서 DOM 으로 만드는 단추(lsp/install-banner.ts)의 클래스. 보통 단추(`secondary` · `sm`)와 같은 모양을 같은 변수로 그린다 —
 * ui 는 클래스를 내주지 않는다.
 */
export const DOM_BUTTON =
  "h-[var(--ui-h-sm)] rounded-[var(--ui-radius)] border border-[var(--ui-control)] bg-ui-panel px-[var(--ui-px-sm)] text-ui-sm font-semibold whitespace-nowrap text-ui-foreground enabled:hover:bg-ui-hover disabled:border-transparent disabled:bg-[var(--ui-disabled-bg)] disabled:text-[var(--ui-disabled-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-accent";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  ref?: Ref<HTMLButtonElement>;
  /** `aria` 면 꺼진 동안에도 포커스를 받는다 — 꺼진 까닭을 읽어야 하는 단추(기본은 `native`). */
  disabledMode?: "native" | "aria";
  /** 아이콘을 흐리게 그린다. 켜졌거나 꺼진 동안은 단추의 색을 따른다. */
  muted?: boolean;
  /** 툴팁 글. 아이콘 크기는 없으면 `title` · `aria-label` 이다(위 머리 주석). */
  tooltip?: string;
  /** 툴팁에 이름과 함께 보일 단축키 글. */
  shortcut?: string;
}

/** `type` 은 따로 주지 않으면 `button` 이다 — 양식 안에서 뜻하지 않게 제출하지 않게. 제출 단추는 `type="submit"` 을 준다. */
export function Button({
  variant = "secondary",
  size = "sm",
  muted = false,
  type = "button",
  tooltip,
  shortcut,
  title,
  className,
  children,
  ...rest
}: ButtonProps) {
  const icon = size === "icon";
  const name = rest["aria-label"] ?? title;
  const tip = tooltip ?? (icon ? (title ?? rest["aria-label"]) : undefined);
  // ui 의 이벤트 타입은 요소를 좁히지 않는다(`FocusEvent<Element>`). 이 단추는 늘 `<button>` 이다.
  const shared = {
    ...tooltipAttributes(tip, { shortcut }),
    ...rest,
    title: tip ? undefined : title,
    type,
    // react-aria 는 `tabIndex` 를 제 값으로 덮는다. Tab 에서 빼는 길은 이것뿐이다.
    excludeFromTabOrder: rest.tabIndex === -1 || undefined,
    "data-variant": variant,
  } as unknown as Omit<
    ComponentProps<typeof IconButton>,
    "label" | "icon" | "color" | "buttonStyle"
  >;
  const pressed = rest["aria-pressed"] === true || rest["aria-pressed"] === "true";
  if (icon)
    return (
      <IconButton
        {...shared}
        {...LOOKS[variant]}
        size="sm"
        label={name ?? ""}
        tooltip={false}
        className={className}
        icon={
          // 꺼진 아이콘은 한 번 더 흐리게 한다 — 부품의 꺼진 색은 흐린 아이콘(`muted`)과 거의 같아 켜진 단추로 보인다.
          rest.disabled ? (
            <span className="inline-flex opacity-50">{children}</span>
          ) : muted && !pressed ? (
            <span className="inline-flex text-ui-muted-foreground">{children}</span>
          ) : (
            children
          )
        }
      />
    );
  // TODO(develma-ui): `Button` 이 `aria-pressed` 의 모양을 그리면 지운다. 0.10.0 은 `IconButton` 만 그리고, 상태를 쥔 `ToggleButton` 은
  // 툴팁 · data 속성을 받지 않는다. 폭과 여백만 글에 맞춘 `IconButton` 으로 그린다.
  if (rest["aria-pressed"] !== undefined)
    return (
      <IconButton
        {...shared}
        {...LOOKS[variant]}
        size={size}
        // 글이 곧 이름이다. `label` 은 접근명 속성이 되므로 앱이 준 이름이 있을 때만 준다.
        label={rest["aria-label"] as string}
        tooltip={false}
        className={`w-auto px-2 ${className ?? ""}`}
        icon={children}
      />
    );
  return (
    <UiButton {...shared} {...LOOKS[variant]} size={size} className={className}>
      {children}
    </UiButton>
  );
}

/**
 * 글 속의 누르는 글자(커밋 해시 …). 글의 크기 · 글꼴을 따르고 줄 높이를 바꾸지 않는다. ui 의 `Link` 는 주소가 있어야 하고 `Button` 은 24px
 * 상자라 문장 안에 두지 못한다. 줄 · 단추 줄에 따로 놓는 것은 `Button` 이다.
 */
export function TextButton({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`text-ui-accent-text hover:underline ${className ?? ""}`}
    />
  );
}
