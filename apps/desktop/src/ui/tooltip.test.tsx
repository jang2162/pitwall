// @vitest-environment happy-dom
// 공용 툴팁(ui/tooltip.tsx): 마우스를 올리면 0.5초 뒤 · 키보드 포커스에는 곧바로 뜨고, 글은 이름과 단축키다. 아이콘 단추(ui/button.tsx)는
// `aria-label` · `title` 로 툴팁을 얻고 네이티브 `title` 을 DOM 에 두지 않는다. 실제 자리 · 색 · 창 가장자리는 perf/tooltip-check 가 본다.

import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Button } from "./button";
import { Tooltip, TOOLTIP_DELAY_MS, TooltipProvider } from "./tooltip";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function render(node: React.ReactNode): HTMLButtonElement {
  act(() => root.render(<TooltipProvider>{node}</TooltipProvider>));
  return container.querySelector("button")!;
}

/** 열린 툴팁의 글. 없으면 `null`. Radix 는 보이는 몸과 화면 낭독기용 사본(`role="tooltip"`)을 함께 그린다 — 보이는 몸을 읽는다. */
function shownTooltip(): string | null {
  return document.querySelector("[data-pw-tooltip]")?.textContent ?? null;
}

function hover(el: Element) {
  act(() => {
    el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
  });
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("Tooltip", () => {
  it("shows the name after the hover delay, not before", () => {
    const b = render(
      <Tooltip label="Refresh">
        <button type="button">↻</button>
      </Tooltip>,
    );
    hover(b);
    wait(TOOLTIP_DELAY_MS - 50);
    expect(shownTooltip()).toBeNull();
    wait(50);
    expect(shownTooltip()).toBe("Refresh");
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Refresh");
  });

  it("waits half a second (10-ui §5.1)", () => {
    expect(TOOLTIP_DELAY_MS).toBe(500);
  });

  it("shows at once on keyboard focus", () => {
    const b = render(
      <Tooltip label="Find">
        <button type="button">⌕</button>
      </Tooltip>,
    );
    act(() => b.focus());
    expect(shownTooltip()).toBe("Find");
    act(() => b.blur());
    expect(shownTooltip()).toBeNull();
  });

  it("puts the first shortcut after the name", () => {
    const b = render(
      <Tooltip label="Run" shortcut="⌃R">
        <button type="button">▶</button>
      </Tooltip>,
    );
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    const tip = document.querySelector("[data-pw-tooltip]")!;
    expect(tip.textContent).toBe("Run⌃R");
    expect(tip.querySelector("[data-pw-tooltip-shortcut]")?.textContent).toBe("⌃R");
  });

  it("draws only the child when there is no name", () => {
    const b = render(
      <Tooltip label={undefined}>
        <button type="button">x</button>
      </Tooltip>,
    );
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBeNull();
  });

  it("takes over a Radix toggle item's data-state, so a chosen item is told by aria-checked", () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <ToggleGroup.Root type="single" value="dark">
            <Tooltip label="Dark">
              <ToggleGroup.Item value="dark" aria-label="Dark">
                ☾
              </ToggleGroup.Item>
            </Tooltip>
          </ToggleGroup.Root>
        </TooltipProvider>,
      ),
    );
    const item = container.querySelector("button")!;
    expect(item.dataset.state).toBe("closed");
    expect(item.getAttribute("aria-checked")).toBe("true");
  });

  it("leaves a menu trigger's data-state alone on the shared Button", () => {
    const b = render(
      <Button variant="ghost" size="icon" aria-label="Options" data-state="open">
        ⋮
      </Button>,
    );
    expect(b.dataset.state).toBe("open");
  });

  it("works outside the app's provider", () => {
    act(() =>
      root.render(
        <Tooltip label="Alone">
          <button type="button">x</button>
        </Tooltip>,
      ),
    );
    hover(container.querySelector("button")!);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Alone");
  });
});

describe("icon Button", () => {
  it("shows its aria-label as the tooltip", () => {
    const b = render(
      <Button variant="ghost" size="icon" aria-label="Hide">
        —
      </Button>,
    );
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Hide");
  });

  it("turns a title into the tooltip and leaves no native title behind", () => {
    const b = render(
      <Button variant="ghost" size="icon-lg" aria-label="Stop" title="Stop (⌘F2)">
        ■
      </Button>,
    );
    expect(b.hasAttribute("title")).toBe(false);
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Stop (⌘F2)");
  });

  it("shows the name and shortcut it is given", () => {
    const b = render(
      <Button variant="ghost" size="icon" aria-label="Run" shortcut="⌃R">
        ▶
      </Button>,
    );
    act(() => b.focus());
    expect(shownTooltip()).toBe("Run⌃R");
  });

  it("shows a tooltip on a disabled button, where the reason often is", () => {
    const b = render(
      <Button
        variant="ghost"
        size="icon"
        aria-label="Run"
        tooltip="Run — no configuration"
        disabled
      >
        ▶
      </Button>,
    );
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Run — no configuration");
  });

  it("keeps a text button's title as is unless given a tooltip", () => {
    const b = render(<Button title="Full name">Short</Button>);
    expect(b.getAttribute("title")).toBe("Full name");
    hover(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBeNull();
  });
});
