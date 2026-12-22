// 요소에 달린 공용 툴팁(ui/tooltip.tsx)의 글을 읽는 시험 도움. 툴팁의 동작(지연 · 포커스 · 꺼진 단추)은 ui/tooltip.test.tsx 가 본다 —
// 여기는 그 자리에 어떤 글이 달렸는지다.
import { act } from "react";
import { vi } from "vitest";

import { TOOLTIP_DELAY_MS } from "../ui/tooltip";

function read(): string | null {
  const tip = document.querySelector("[data-pw-tooltip]");
  const label = tip?.querySelector("[data-pw-tooltip-label]")?.textContent ?? null;
  const key = tip?.querySelector("[data-pw-tooltip-shortcut]")?.textContent;
  return label !== null && key ? `${label} (${key})` : label;
}

/**
 * 툴팁을 열어 「이름 (단축키)」 꼴로 읽고 닫는다 — 단축키가 없으면 이름만, 툴팁이 없으면 `null`. 켜진 요소는 키보드 포커스로 곧바로
 * 열고 포커스를 원래 자리로 돌린다. 꺼진 단추는 포커스를 받지 않아 마우스를 올려 지연만큼 기다린다.
 */
export async function tooltipOf(el: Element): Promise<string | null> {
  const target = el as HTMLElement;
  if (!(target as HTMLButtonElement).disabled) {
    const before = document.activeElement as HTMLElement | null;
    act(() => target.focus());
    const text = read();
    act(() => {
      target.blur();
      before?.focus();
    });
    return text;
  }
  act(() => {
    target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
  });
  let text: string | null = null;
  try {
    await vi.waitFor(
      () => {
        text = read();
        if (text === null) throw new Error("no tooltip yet");
      },
      { timeout: TOOLTIP_DELAY_MS * 4, interval: 50 },
    );
  } catch {
    // 지연을 넉넉히 넘겨도 안 뜨면 툴팁이 없다.
  }
  act(() => {
    target.dispatchEvent(
      new PointerEvent("pointerleave", { bubbles: false, pointerType: "mouse" }),
    );
  });
  return text;
}
