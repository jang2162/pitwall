// @vitest-environment happy-dom
// 공용 툴팁(ui/tooltip-dom.ts 의 층 · ui/tooltip.tsx · ui/button.tsx): 여닫는 규칙, 글, 화면 낭독기에 주는 설명. 실제 자리 · 색 ·
// 창 가장자리와 진짜 메뉴 · 자동완성에서의 Esc 는 perf/tooltip-check 가 WebKit 으로 본다.

import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Button } from "./button";
import { SearchPopup } from "./search-popup";
import { Tooltip } from "./tooltip";
import {
  installTooltips,
  setTooltip,
  TOOLTIP_DELAY_MS,
  TOOLTIP_SKIP_DELAY_MS,
} from "./tooltip-dom";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let container: HTMLDivElement;
let root: Root;
let uninstall: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  uninstall = installTooltips();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  uninstall();
  vi.useRealTimers();
});

function render(node: React.ReactNode): HTMLButtonElement {
  act(() => root.render(node));
  return container.querySelector("button")!;
}

const body = () => document.querySelector("[data-pw-tooltip]");
const shownTooltip = () => body()?.textContent ?? null;

let x = 0;
/** 마우스를 `el` 위로 옮긴다 — 브라우저처럼 `pointerover` 다음 `pointermove`, 자리는 매번 다르다. */
function move(el: Element, buttons = 0) {
  x += 1;
  const init = { bubbles: true, pointerType: "mouse", clientX: x, clientY: 5, buttons };
  act(() => {
    el.dispatchEvent(new PointerEvent("pointerover", { ...init, relatedTarget: document.body }));
    el.dispatchEvent(new PointerEvent("pointermove", init));
  });
}
function press(el: Element) {
  act(() => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
  });
}
function key(name: string, init: KeyboardEventInit = {}, el: Element = document.body) {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
}
function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
/** 떠 있는 동안의 바뀜은 MutationObserver 로 온다. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

const two = (
  <>
    <Tooltip label="Refresh">
      <button type="button">↻</button>
    </Tooltip>
    <Tooltip label="Find" shortcut="⌘F">
      <button type="button" id="find">
        ⌕
      </button>
    </Tooltip>
    <p>blank</p>
  </>
);
const find = () => container.querySelector("#find")!;
const blank = () => container.querySelector("p")!;

describe("by mouse", () => {
  it("shows the name half a second after the mouse comes, not before (10-ui §5.1)", () => {
    const b = render(two);
    expect(TOOLTIP_DELAY_MS).toBe(500);
    move(b);
    wait(TOOLTIP_DELAY_MS - 50);
    expect(shownTooltip()).toBeNull();
    wait(50);
    expect(shownTooltip()).toBe("Refresh");
    move(blank());
    expect(shownTooltip()).toBeNull();
  });

  it("puts the first shortcut after the name", () => {
    render(two);
    move(find());
    wait(TOOLTIP_DELAY_MS);
    expect(body()!.querySelector("[data-pw-tooltip-label]")!.textContent).toBe("Find");
    expect(body()!.querySelector("[data-pw-tooltip-shortcut]")!.textContent).toBe("⌘F");
  });

  it("shows the neighbour's at once, and waits again after a while", () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    move(find());
    expect(shownTooltip()).toBe("Find⌘F");
    move(blank());
    wait(TOOLTIP_SKIP_DELAY_MS + 1);
    move(b);
    expect(shownTooltip()).toBeNull();
  });

  it("does not show while the button is held or dragged, even when pressed before the delay", () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS / 2);
    press(b);
    wait(TOOLTIP_DELAY_MS * 2);
    expect(shownTooltip()).toBeNull();
    // 누른 채 다른 단추 위로 끈다.
    move(find(), 1);
    wait(TOOLTIP_DELAY_MS * 2);
    expect(shownTooltip()).toBeNull();
    // 놓고 움직이면 다시 뜬다.
    move(find());
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Find⌘F");
  });

  it("stays closed on a pressed button until the mouse leaves it", () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    press(b);
    expect(shownTooltip()).toBeNull();
    move(b);
    wait(TOOLTIP_DELAY_MS * 2);
    expect(shownTooltip()).toBeNull();
  });

  it("follows a name that changes while it is open and goes with its element", async () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    act(() => setTooltip(b, "Refreshing…"));
    await settle();
    expect(shownTooltip()).toBe("Refreshing…");
    act(() => root.render(<p>gone</p>));
    await settle();
    expect(shownTooltip()).toBeNull();
  });

  it("closes when the scroller it sits in scrolls", () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    container.dispatchEvent(new Event("scroll"));
    expect(shownTooltip()).toBeNull();
  });
});

describe("by keyboard", () => {
  it("shows at once on focus that came by a key, and closes when the focus leaves", () => {
    const b = render(two);
    key("Tab");
    act(() => b.focus());
    expect(shownTooltip()).toBe("Refresh");
    act(() => b.blur());
    expect(shownTooltip()).toBeNull();
  });

  // 메뉴를 마우스로 닫으면 포커스가 트리거로 돌아온다. WebKit 은 그 포커스를 `:focus-visible` 이라 하기도 한다.
  it("does not show on focus a script moves after the mouse was used", () => {
    const b = render(two);
    key("Tab");
    press(blank());
    act(() => b.focus());
    expect(shownTooltip()).toBeNull();
  });

  it("does not take a modifier held for the mouse as a key", () => {
    const b = render(two);
    press(blank());
    key("Meta");
    act(() => b.focus());
    expect(shownTooltip()).toBeNull();
  });

  it.each(["a press elsewhere", "a mouse move", "leaving the window"])(
    "goes away on %s",
    (what) => {
      const b = render(two);
      key("Tab");
      act(() => b.focus());
      expect(shownTooltip()).toBe("Refresh");
      if (what === "a press elsewhere") press(blank());
      else if (what === "a mouse move") move(blank());
      else window.dispatchEvent(new Event("blur"));
      expect(shownTooltip()).toBeNull();
    },
  );
});

describe("Escape", () => {
  function Popup({ closed }: { closed(): void }) {
    const [open, setOpen] = useState(true);
    return (
      <SearchPopup
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) closed();
        }}
        label="Search"
        title={
          <Tooltip label="Match case">
            <button type="button" id="toggle">
              Aa
            </button>
          </Tooltip>
        }
        placeholder=""
        empty=""
      >
        {null}
      </SearchPopup>
    );
  }
  const toggle = () => document.querySelector<HTMLElement>("#toggle")!;

  it.each(["hover", "focus"])(
    "closes the popup under a tooltip shown by %s with one press",
    (by) => {
      const closed = vi.fn();
      render(<Popup closed={closed} />);
      if (by === "hover") {
        move(toggle());
        wait(TOOLTIP_DELAY_MS);
      } else {
        key("Tab");
        act(() => toggle().focus());
      }
      expect(shownTooltip()).toBe("Match case");
      key("Escape", {}, toggle());
      expect(shownTooltip()).toBeNull();
      expect(closed).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the popup open when the press only cancels a composition", () => {
    const closed = vi.fn();
    render(<Popup closed={closed} />);
    move(toggle());
    wait(TOOLTIP_DELAY_MS);
    key("Escape", { isComposing: true }, document.querySelector("input")!);
    expect(closed).not.toHaveBeenCalled();
  });

  // 「커서 하나로」 · 자동완성은 다른 처리기가 막은(`defaultPrevented`) Esc 를 받지 않는다.
  it("leaves the event as it is for the handlers after it", () => {
    const b = render(two);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    const seen = vi.fn();
    b.addEventListener("keydown", seen);
    expect(key("Escape", {}, b).defaultPrevented).toBe(false);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("what a screen reader gets", () => {
  const described = (b: Element) =>
    (b.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent)
      .join("|");
  const open = (node: React.ReactNode) => {
    const b = render(node);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).not.toBeNull();
    return b;
  };

  it("adds nothing when the tooltip only repeats the name", () => {
    const b = open(<Button size="icon" aria-label="Hide" />);
    expect(b.hasAttribute("aria-describedby")).toBe(false);
  });

  it("adds only the shortcut to a repeated name", () => {
    expect(described(open(<Button size="icon" aria-label="Run" shortcut="⌃R" />))).toBe("⌃R");
  });

  it("adds the text when it says more than the name, and takes it away after", () => {
    const b = open(<Button size="icon" aria-label="Run" tooltip="No configuration" />);
    expect(described(b)).toBe("No configuration");
    move(container);
    expect(b.hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps the element's own description", () => {
    const b = open(
      <>
        <Button size="icon" aria-label="Run" tooltip="Busy" aria-describedby="own" />
        <i id="own">own</i>
      </>,
    );
    expect(described(b)).toBe("own|Busy");
    move(container);
    expect(b.getAttribute("aria-describedby")).toBe("own");
  });
});

describe("where it is put", () => {
  it("turns an icon Button's title into the tooltip and leaves no native title behind", () => {
    const b = render(<Button size="icon-lg" aria-label="Stop" title="Stop it" />);
    expect(b.hasAttribute("title")).toBe(false);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Stop it");
  });

  it("keeps a text button's title as is unless given a tooltip", () => {
    const b = render(<Button title="Full name">Short</Button>);
    expect(b.getAttribute("title")).toBe("Full name");
    move(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBeNull();
  });

  it("shows on a disabled button, where the reason often is", () => {
    const b = render(<Button size="icon" aria-label="Run" tooltip="No configuration" disabled />);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("No configuration");
  });

  it("shows on an element made outside React", () => {
    const b = document.createElement("button");
    setTooltip(b, "Discard", { shortcut: "⌘Z" });
    container.append(b);
    move(b);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Discard⌘Z");
    setTooltip(b, undefined);
    expect(b.getAttributeNames()).not.toContain("data-tooltip-shortcut");
  });

  it("leaves the child's own state alone", () => {
    const item = render(
      <ToggleGroup.Root type="single" value="dark">
        <Tooltip label="Dark">
          <ToggleGroup.Item value="dark">☾</ToggleGroup.Item>
        </Tooltip>
      </ToggleGroup.Root>,
    );
    move(item);
    wait(TOOLTIP_DELAY_MS);
    expect(shownTooltip()).toBe("Dark");
    expect(item.dataset["state"]).toBe("on");
  });
});
