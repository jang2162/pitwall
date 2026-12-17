// @vitest-environment happy-dom
/// <reference types="node" />
// 공용 단추(19-v1-plan V1-43): 변형 · 크기마다의 클래스, 포커스 링 · 꺼짐 모양, 기본 `type`. 색은 토큰 클래스만 쓰고 그 토큰이
// styles.css 의 `@theme inline` 에 있다. 실제로 칠해지는 색은 WebKit 화면으로 본다(보고의 스크린숏).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Button, BUTTON_SIZES, BUTTON_VARIANTS, buttonClass } from "./button";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const classes = (el: Element) => el.className.split(/\s+/);

function render(node: React.ReactNode): HTMLButtonElement {
  act(() => root.render(node));
  return container.querySelector("button")!;
}

describe("Button", () => {
  it("fills the primary button with the accent and its foreground", () => {
    const b = render(<Button variant="primary">OK</Button>);
    expect(classes(b)).toEqual(
      expect.arrayContaining(["bg-ui-accent", "text-ui-accent-foreground", "border-ui-accent"]),
    );
    expect(b.dataset.variant).toBe("primary");
  });

  it("draws the secondary button (the default) bordered on the panel color", () => {
    const b = render(<Button>Cancel</Button>);
    expect(classes(b)).toEqual(
      expect.arrayContaining([
        "border",
        "border-ui-border",
        "bg-ui-panel",
        "enabled:hover:bg-ui-hover",
      ]),
    );
    expect(b.dataset.variant).toBe("secondary");
  });

  it("draws the ghost button without border or background until hovered", () => {
    const b = render(<Button variant="ghost">Run</Button>);
    expect(classes(b)).toContain("enabled:hover:bg-ui-hover");
    expect(b.className).not.toMatch(/(^|\s)(border|bg-ui-[a-z-]+)(\s|$)/);
  });

  it("draws the danger button's text and border in the danger color", () => {
    const b = render(<Button variant="danger">Delete</Button>);
    expect(classes(b)).toEqual(expect.arrayContaining(["border-ui-danger", "text-ui-danger"]));
    expect(b.className).not.toMatch(/(^|\s)(bg|text|border)-ui-accent/);
    expect(b.dataset.variant).toBe("danger");
  });

  it("paints a pressed toggle (secondary, ghost) with the selected-row background", () => {
    for (const variant of ["secondary", "ghost"] as const) {
      const b = render(
        <Button variant={variant} aria-pressed>
          x
        </Button>,
      );
      expect(classes(b)).toContain("aria-pressed:bg-ui-active");
      expect(b.getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("gives every variant the same focus-visible ring and disabled look", () => {
    for (const variant of Object.keys(BUTTON_VARIANTS) as (keyof typeof BUTTON_VARIANTS)[]) {
      const b = render(
        <Button variant={variant} disabled>
          x
        </Button>,
      );
      expect(classes(b)).toEqual(
        expect.arrayContaining([
          "focus-visible:outline-2",
          "focus-visible:outline-offset-1",
          "focus-visible:outline-ui-accent",
          "disabled:opacity-50",
        ]),
      );
      expect(b.disabled).toBe(true);
    }
  });

  it("uses the size's padding, sm by default, and appends layout classes", () => {
    expect(classes(render(<Button>x</Button>))).toEqual(expect.arrayContaining(["px-2", "py-0.5"]));
    expect(classes(render(<Button size="md">x</Button>))).toEqual(
      expect.arrayContaining(["px-3", "py-1"]),
    );
    expect(classes(render(<Button size="bar">x</Button>))).toEqual(
      expect.arrayContaining(["h-[22px]", "px-1.5"]),
    );
    const b = render(
      <Button size="xs" className="ml-auto">
        x
      </Button>,
    );
    expect(classes(b)).toEqual(expect.arrayContaining(["px-2", "py-px", "ml-auto"]));
  });

  it("is a plain button unless told to submit, and passes other attributes through", () => {
    const b = render(
      <Button aria-label="Close" data-testid="close" title="Close (Esc)">
        x
      </Button>,
    );
    expect(b.type).toBe("button");
    expect(b.getAttribute("aria-label")).toBe("Close");
    expect(b.dataset.testid).toBe("close");
    expect(b.title).toBe("Close (Esc)");
    expect(render(<Button type="submit">Go</Button>).type).toBe("submit");
  });

  it("gives DOM-built buttons the same classes as the component", () => {
    const b = render(
      <Button variant="danger" size="xs" className="flex-none">
        x
      </Button>,
    );
    expect(b.className).toBe(buttonClass("danger", "xs", "flex-none"));
  });
});

describe("button colors", () => {
  const styles = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../styles.css"),
    "utf8",
  );

  it("use only theme colors that styles.css maps to a token", () => {
    const all = [...Object.values(BUTTON_VARIANTS), ...Object.values(BUTTON_SIZES)].join(" ");
    const colors = new Set(
      [...all.matchAll(/(?:^|[\s:])(?:bg|text|border|outline)-([a-z]+(?:-[a-z]+)*)/g)]
        .map((m) => m[1]!)
        .filter((c) => c.startsWith("ui-")),
    );
    expect([...colors].sort()).toEqual([
      "ui-accent",
      "ui-accent-foreground",
      "ui-active",
      "ui-border",
      "ui-danger",
      "ui-foreground",
      "ui-hover",
      "ui-panel",
    ]);
    for (const c of colors) expect(styles).toContain(`--color-${c}: var(--pw-`);
    // 토큰 밖 색(이름 붙은 Tailwind 색 · 임의 값)을 쓰지 않는다.
    expect(all).not.toMatch(/(?:bg|text|border)-(?:\[#|red-|blue-|white|black)/);
  });
});
