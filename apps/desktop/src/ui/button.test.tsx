// @vitest-environment happy-dom
/// <reference types="node" />
// 공용 단추: 앱이 주는 이름 · 툴팁 · 켜짐 · 꺼짐이 `@develma/ui` 의 단추까지 가는지, 웹뷰의 소스가 단추를 이것으로만 꾸미는지. 모양은
// ui 의 것이라 클래스를 보지 않는다 — 실제 색은 perf/button-check 가 브라우저에서 본다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Button } from "./button";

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

function render(node: React.ReactNode): HTMLButtonElement {
  act(() => root.render(node));
  return container.querySelector("button")!;
}

describe("Button", () => {
  it("is a plain button unless told to submit, and passes other attributes through", () => {
    const b = render(
      <Button data-testid="close" title="Close (Esc)" className="ml-auto">
        x
      </Button>,
    );
    expect(b.type).toBe("button");
    expect(b.dataset.testid).toBe("close");
    expect(b.title).toBe("Close (Esc)");
    expect(b.dataset.variant).toBe("secondary");
    expect(b.classList.contains("ml-auto")).toBe(true);
    expect(render(<Button type="submit">Go</Button>).type).toBe("submit");
  });

  it("stays out of the Tab order when asked", () => {
    expect(render(<Button tabIndex={-1}>x</Button>).tabIndex).toBe(-1);
    expect(render(<Button>x</Button>).tabIndex).toBe(0);
  });

  it("names an icon button by its label, or by its title when it has none", () => {
    const icon = <svg aria-hidden />;
    const named = render(
      <Button size="icon" aria-label="Stop" title="Stop it">
        {icon}
      </Button>,
    );
    expect(named.getAttribute("aria-label")).toBe("Stop");
    const titled = render(
      <Button size="icon" title="Stop it">
        {icon}
      </Button>,
    );
    expect(titled.getAttribute("aria-label")).toBe("Stop it");
  });

  it("mutes an icon only while the button is neither on nor disabled", () => {
    const muted = (props: { "aria-pressed"?: boolean; disabled?: boolean }) =>
      render(
        <Button size="icon" aria-label="Sort" muted {...props}>
          <svg />
        </Button>,
      )
        .querySelector("svg")!
        .closest(".text-ui-muted-foreground") !== null;
    expect(muted({})).toBe(true);
    expect(muted({ "aria-pressed": false })).toBe(true);
    expect(muted({ "aria-pressed": true })).toBe(false);
    expect(muted({ disabled: true })).toBe(false);
  });

  it("keeps a text toggle's words as its name", () => {
    const b = render(<Button aria-pressed>Compare</Button>);
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(b.getAttribute("aria-label")).toBeNull();
    expect(b.textContent).toBe("Compare");
  });

  it("can stay focusable while disabled, without running", () => {
    let ran = 0;
    const b = render(
      <Button disabled disabledMode="aria" onClick={() => (ran += 1)}>
        Yes
      </Button>,
    );
    expect(b.disabled).toBe(false);
    expect(b.getAttribute("aria-disabled")).toBe("true");
    act(() => b.click());
    expect(ran).toBe(0);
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
  const files = sources(root)
    .filter((path) => relative(root, path) !== join("ui", "button.tsx"))
    .map((path) => ({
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

  it("give the action that backs out ([Cancel] · [No] · [Deny] · [Don't trust]) no fill — a red [Cancel] would read as the destructive action", () => {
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

  it("listen for a press outside in the capture phase — the button keeps its press from bubbling to the document", () => {
    const found = files.flatMap(({ path, text }) =>
      [
        ...text.matchAll(
          /(?:document|window)\.addEventListener\("(?:pointerdown|mousedown|click)", *\w+\)/g,
        ),
      ].map((m) => `${path}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it("give <Button> only layout classes, never ones that restyle the part", () => {
    // 부품의 `className` 에는 배치만 준다(docs/guideline/develma-ui/00-screens.md). 여백 · 모서리 · 테두리 · 배경 · 글자 · 높이는 부품이
    // 정한다. 보는 것: 정적 문자열 `className="…"`. 보지 않는 것: 식으로 준 className.
    const fights =
      /(?:^|\s)(?:p[xytrbl]?-\S+|size-\S+|rounded\S*|border(?:-ui-\S+)?|bg-\S+|text-ui-\S+|h-\S+|font-\S+|whitespace-\S+|disabled:opacity-\S+|(?:enabled:)?hover:bg-\S+|focus-visible:\S+)(?=\s|$)/;
    const found = files.flatMap(({ path, text }) =>
      [...text.matchAll(/<Button\b[^>]*?\sclassName="([^"]*)"/g)]
        .filter((m) => fights.test(m[1]!))
        .map((m) => `${path}: ${m[1]}`),
    );
    expect(found).toEqual([]);
  });
});
