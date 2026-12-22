// 공용 툴팁을 React 요소에 단다. 여닫기 · 자리 · 그리기의 규칙은 ui/tooltip-dom.ts 의 층에 있다 — 여기는 속성만 단다. 아이가 그 속성을
// DOM 까지 넘기는 요소면 되고(ref 는 쓰지 않는다), 아이의 다른 props 는 건드리지 않는다.

import { cloneElement, type ReactElement } from "react";

import { tooltipAttributes, type TooltipOptions } from "./tooltip-dom";

export interface TooltipProps extends TooltipOptions {
  /** 보일 글. 비었으면 툴팁 없이 `children` 만 그린다. */
  label: string | undefined;
  /** 툴팁을 다는 요소 하나. */
  children: ReactElement;
}

export function Tooltip({ label, shortcut, side, around, children }: TooltipProps) {
  return label
    ? cloneElement(children, tooltipAttributes(label, { shortcut, side, around }))
    : children;
}
