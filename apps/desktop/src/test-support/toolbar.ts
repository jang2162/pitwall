// 툴바가 키보드 이동(ui/toolbar-keys.ts, 19-v1-plan V1-45)을 갖는지 보는 시험 도움. 규칙 자체는 ui/toolbar-keys.test.ts 가 본다 —
// 여기는 그 툴바에 걸렸는지다.
import { expect } from "vitest";

/** 툴바 자신의 켜진 항목(안에 뜬 팝업의 것은 빼고). */
function items(toolbar: HTMLElement): HTMLElement[] {
  return [...toolbar.querySelectorAll<HTMLElement>("button, input, select")].filter(
    (el) =>
      !(el as HTMLButtonElement).disabled &&
      el.parentElement!.closest(
        '[role="toolbar"], [role="dialog"], [role="menu"], [role="listbox"]',
      ) === toolbar,
  );
}

/**
 * 켜진 항목 가운데 Tab 멈춤이 하나뿐이고, 거기서 화살표(가로 → · 세로 ↓)를 누르면 다음 항목으로 간다. 항목은 둘 이상이어야 한다.
 */
export function expectRovingToolbar(toolbar: HTMLElement) {
  const all = items(toolbar);
  expect(all.length, "enabled toolbar items").toBeGreaterThan(1);
  const stops = all.filter((el) => el.tabIndex === 0);
  expect(stops, "tab stops in the toolbar").toHaveLength(1);
  const from = stops[0]!;
  from.focus();
  if (from instanceof HTMLInputElement)
    from.setSelectionRange(from.value.length, from.value.length);
  const key = toolbar.getAttribute("aria-orientation") === "vertical" ? "ArrowDown" : "ArrowRight";
  from.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(all[(all.indexOf(from) + 1) % all.length]);
}
