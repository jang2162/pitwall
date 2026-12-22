// @vitest-environment happy-dom
/// <reference types="node" />
// 공용 단추(19-v1-plan V1-43): 변형 · 크기마다의 클래스, 포커스 링 · 꺼짐 모양, 기본 `type`. 색은 토큰 클래스만 쓰고 그 토큰이
// styles.css 의 `@theme inline` 에 있다. 실제로 칠해지는 색은 WebKit 화면으로 본다(보고의 스크린숏).

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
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
  it("fills the primary button with the primary background and the accent foreground", () => {
    const b = render(<Button variant="primary">OK</Button>);
    expect(classes(b)).toEqual(
      expect.arrayContaining([
        "bg-ui-primary-background",
        "text-ui-accent-foreground",
        "border-ui-primary-background",
      ]),
    );
    // 다크의 ui.accent 위 흰 글자는 4.5:1 에 못 미친다 — 글자가 깔리는 단추 배경은 ui.primaryBackground 다.
    expect(b.className).not.toMatch(/(^|\s)(bg|border)-ui-accent(\s|$)/);
    expect(b.dataset.variant).toBe("primary");
  });

  it("fills the neutral button without the accent — a red [Cancel] would read as the destructive action", () => {
    const b = render(<Button variant="neutral">Cancel</Button>);
    expect(classes(b)).toEqual(expect.arrayContaining(["bg-ui-muted-foreground", "text-ui-panel"]));
    expect(b.className.replace(/focus-visible:\S+/g, "")).not.toMatch(/accent|primary|danger/);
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

  it("never wraps its label, whatever the variant and size", () => {
    for (const variant of Object.keys(BUTTON_VARIANTS) as (keyof typeof BUTTON_VARIANTS)[])
      for (const size of Object.keys(BUTTON_SIZES) as (keyof typeof BUTTON_SIZES)[])
        expect(buttonClass(variant, size).split(" ")).toContain("whitespace-nowrap");
  });

  it("uses the size's padding, sm by default, and appends layout classes", () => {
    expect(classes(render(<Button>x</Button>))).toEqual(expect.arrayContaining(["px-2", "py-0.5"]));
    expect(classes(render(<Button size="md">x</Button>))).toEqual(
      expect.arrayContaining(["px-3", "py-1"]),
    );
    expect(classes(render(<Button size="bar">x</Button>))).toEqual(
      expect.arrayContaining(["h-[22px]", "px-1.5"]),
    );
    // 아이콘만 든 정사각 상자(V1-44): 크기가 상자를 정하고 옆 여백이 없다 — `mini`(px-1) 에 상자 크기를 덧대면 안쪽 폭이 준다.
    for (const [size, box] of [
      ["icon-sm", "size-[18px]"],
      ["icon", "size-5"],
      ["icon-lg", "size-[22px]"],
    ] as const) {
      const icon = classes(render(<Button size={size}>x</Button>));
      expect(icon).toEqual(expect.arrayContaining([box, "items-center", "justify-center"]));
      expect(icon.filter((c) => /^p[xytrbl]?-/.test(c))).toEqual([]);
    }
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

describe("webview sources", () => {
  // 웹뷰 소스(시험 제외) 전부. 단추는 이 컴포넌트로만 꾸민다 — 파일마다의 단추 클래스 상수가 다시 생기지 않게.
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sources(join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const files = sources(root).map((path) => ({
    path: relative(root, path),
    text: readFileSync(path, "utf8"),
  }));

  it("keep no per-file button class constant", () => {
    // 보는 것: 이름에 BUTTON · BTN(대문자) 이 든 상수, 이름에 button 이 들고 문자열을 담는 상수(여러 줄 꼴 포함).
    // 보지 않는 것: 이름에 button 이 없는 단추 꼴 상수(editor/editor-status.tsx 의 ITEM_CLASS — 상태바 항목, git/log/filter-bar.tsx
    // 의 DROP — 펼침 단추), 식으로 만든 클래스, 객체 속성, CSS 클래스로 꾸민 DOM 단추(git/gutter/gutter-extension.ts ·
    // lsp/popup.ts · lsp/code-actions.ts 의 CodeMirror 팝업 단추). 이름에 button 이 들고 단추 클래스가 아닌 글을 담는 상수
    // (`const buttonLabel = "저장"`)는 잘못 걸린다 — 지금은 없다.
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap(({ path, text }) =>
      [
        ...text.matchAll(
          /^\s*(?:export\s+)?const\s+(\w*(?:BUTTON|BTN)\w*\s*=|\w*[bB]utton\w*\s*=\s*["'`])/gm,
        ),
      ].map((m) => `${path}: ${m[1]}`),
    );
    expect(found).toEqual([]);
  });

  it("give the action that backs out ([Cancel] · [No] · [Deny] · [Don't trust]) the neutral fill, not the logo's red", () => {
    const found = files.flatMap(({ path, text }) =>
      [
        ...text.matchAll(
          /<Button\b(?:(?!<Button\b|<\/Button>)[\s\S])*?variant="primary"(?:(?!<\/Button>)[\s\S])*?\{[^{}]*\.(?:cancel|clearCancel|no|deny|distrust)\}\s*<\/Button>/g,
        ),
      ].map((m) => `${path}: ${m[0].replace(/\s+/g, " ")}`),
    );
    expect(found).toEqual([]);
  });

  it("put no text on the accent color — filled text backgrounds use ui.primaryBackground", () => {
    // 다크의 ui.accent 위 ui.accentForeground 는 2.54:1 이다. accent 는 포커스 링 · 선으로만 쓴다.
    const found = files.flatMap(({ path, text }) =>
      text
        .split("\n")
        .filter(
          (line) =>
            /(^|[\s"`:])bg-ui-accent(?![-\w])/.test(line) && /text-ui-accent-foreground/.test(line),
        )
        .map((line) => `${path}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("give <Button> only layout classes, never ones that fight its variant or size", () => {
    // 같은 속성의 두 클래스는 CSS 의 차례로 갈려 어느 쪽이 이길지 정해지지 않는다(ui/button.tsx 머리 주석).
    // 보는 것: 정적 문자열 `className="…"` 의 여백 · 모서리 · 테두리 · 배경 · 글자색 · disabled · hover · 포커스 클래스.
    // 정사각 상자 크기(`size-*`)도 본다 — 상자는 `icon-sm` · `icon` · `icon-lg` 크기로 준다(V1-44).
    // 보지 않는 것: 식으로 준 className(`className={cond ? "px-3" : undefined}` · 템플릿 문자열), 표시(`flex` · `inline-flex`) ·
    // 높이 · 너비(`h-` · `w-`) 의 다툼. 지금 아는 곳은 db/console/console-document.tsx 의 `size="bar"`(flex) +
    // `inline-flex` 하나이고, main 의 상수에서부터 함께 있던 것이다.
    const fights =
      /(?:^|\s)(?:p[xytrbl]?-\S+|size-\S+|rounded\S*|border(?:-ui-\S+)?|bg-\S+|text-ui-(?:foreground|accent\S*|danger)|disabled:opacity-\S+|(?:enabled:)?hover:bg-\S+|focus-visible:\S+)(?=\s|$)/;
    const found = files.flatMap(({ path, text }) =>
      [...text.matchAll(/<Button\b[^>]*?\sclassName="([^"]*)"/g)]
        .filter((m) => fights.test(m[1]!))
        .map((m) => `${path}: ${m[1]}`),
    );
    expect(found).toEqual([]);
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
      "ui-accent-foreground",
      "ui-active",
      "ui-border",
      "ui-danger",
      "ui-foreground",
      "ui-hover",
      "ui-muted-foreground",
      "ui-panel",
      "ui-primary-background",
      "ui-primary-hover",
      "ui-primary-pressed",
    ]);
    for (const c of colors) expect(styles).toContain(`--color-${c}: var(--pw-`);
    // 토큰 밖 색(이름 붙은 Tailwind 색 · 임의 값)을 쓰지 않는다.
    expect(all).not.toMatch(/(?:bg|text|border)-(?:\[#|red-|blue-|white|black)/);
  });
});
