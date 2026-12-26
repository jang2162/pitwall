// @vitest-environment happy-dom
// diff 뷰 컴포넌트(M2-15): 칠한 줄 · 글자 표시 · 보기 전환의 스크롤 자리 · F7 이동 · 확장 지점.

import { StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView as View } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipTab } from "../../editor/tooltip-layer";
import { expectOnTooltipLayer, showTestTooltip, testTab } from "../../test-support/editor-tooltips";
import { buildDiffModel } from "./diff-model";
import {
  activeDiff,
  type DiffContent,
  type DiffController,
  type DiffMode,
  DiffView,
} from "./diff-view";
import { fileOf, paintedLines, parsePatch } from "./testing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 진짜 git 의 출력(git 2.54, 격리한 HOME · 빈 전역 설정 — diff-model.test.ts 와 같은 것).
const PATCH = `diff --git a/x.rs b/x.rs
index 5cc13cb..98b8cd0 100644
--- a/x.rs
+++ b/x.rs
@@ -1,8 +1,8 @@
-fn one() {
+fn uno() {
${" "}
-    1
+    2
 }
-x
+y
 tail1
 tail2
 tail3
`;

const CONTENT: DiffContent = {
  file: fileOf(PATCH),
  oldText: "fn one() {\n\n    1\n}\nx\ntail1\ntail2\ntail3\nend\n",
  newText: "fn uno() {\n\n    2\n}\ny\ntail1\ntail2\ntail3\nend\n",
  language: null,
};

const PHRASES = { "$ unchanged lines": "$ unchanged" };

let cleanup: (() => void) | undefined;

beforeEach(() => {
  // happy-dom 은 선택을 바꾸는 그 자리에서 `selectionchange` 를 동기로 보낸다 — CodeMirror 의 업데이트 도중에 온 것은 버린다
  // (src/editor/editor-ops.test.tsx 와 같은 까닭).
  const dispatch = document.dispatchEvent.bind(document);
  vi.spyOn(document, "dispatchEvent").mockImplementation((e) => {
    const updating = [...document.querySelectorAll<HTMLElement>(".cm-editor")].some(
      (dom) =>
        (View.findFromDOM(dom) as unknown as { updateState: number } | null)?.updateState !== 0,
    );
    return e.type === "selectionchange" && updating ? true : dispatch(e);
  });
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

function mount(
  content: DiffContent,
  initial: DiffMode,
  slots?: Parameters<typeof DiffView>[0]["slots"],
  tab = testTab(),
) {
  const host = document.createElement("div");
  host.style.height = "400px";
  document.body.append(host);
  const root = createRoot(host);
  const state: { controller?: DiffController; setMode?: (m: DiffMode) => void } = {};
  function Harness() {
    const [mode, setMode] = useState(initial);
    state.setMode = setMode;
    return (
      <TooltipTab.Provider value={tab}>
        <DiffView
          content={content}
          mode={mode}
          phrases={PHRASES}
          slots={slots}
          onController={(c) => {
            if (c) state.controller = c;
          }}
          resizeLabel="옛 쪽 너비"
        />
      </TooltipTab.Provider>
    );
  }
  act(() => root.render(<Harness />));
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return { host, state };
}

describe("DiffView", () => {
  it.each(["split", "unified"] as const)(
    "%s: draws each side's tooltips over the panel in the tooltip layer and hides them with its tab",
    (mode) => {
      // 툴팁 층(editor/tooltip-layer.ts — 16-m5-plan M5-21): 패널 경계에 잘리지 않고, 탭이 가려지면 함께 숨는다.
      const tab = testTab();
      const { host, state } = mount(CONTENT, mode, undefined, tab);
      const views = state.controller!.views();
      expect(views).toHaveLength(mode === "split" ? 2 : 1);
      const hosts = views.map((view) => {
        const tip = showTestTooltip(view);
        const tipHost = expectOnTooltipLayer(view, tip, host);
        // F7 · ⇧F7 은 툴팁 안에 포커스가 있어도 diff 의 문맥으로 처리된다.
        expect(tipHost.getAttribute("data-keymap-context")).toBe("diffFocus");
        return tipHost;
      });
      expect(new Set(hosts).size).toBe(hosts.length);
      act(() => tab.setVisible(false));
      expect(hosts.map((h) => h.hidden)).toEqual(hosts.map(() => true));
      act(() => tab.setVisible(true));
      expect(hosts.map((h) => h.hidden)).toEqual(hosts.map(() => false));
    },
  );

  it.each(["split", "unified"] as const)(
    "%s: patch 의 - · + 줄만 칠한다 — 묶음 사이의 빈 줄 · `}` 줄은 칠하지 않는다",
    (mode) => {
      const { host, state } = mount(CONTENT, mode);
      const painted = paintedLines(host, state.controller!);
      const [p] = parsePatch(PATCH);
      expect(painted.deleted).toEqual(p!.deleted);
      expect(painted.added).toEqual(p!.added);
    },
  );

  it.each(["split", "unified"] as const)(
    "%s: 칠한 줄의 계산된 배경이 그 줄의 토큰 색이고, 칠하지 않는 줄은 배경이 없다(merge 덩어리 규칙에 덮이지 않는다)",
    (mode) => {
      // happy-dom 도 규칙의 명시도로 계산한다 — 실브라우저 검사는 perf/diff-check(라이트 · 다크, 헤드리스 WebKit).
      const root = document.documentElement.style;
      const colors = { added: "rgb(1, 2, 3)", deleted: "rgb(4, 5, 6)", changed: "rgb(7, 8, 9)" };
      for (const [k, v] of Object.entries(colors)) root.setProperty(`--pw-diff-line-${k}`, v);
      const { host } = mount(CONTENT, mode);
      const lines = [...host.querySelectorAll<HTMLElement>(".cm-line")];
      const painted = lines.filter((el) => el.dataset.diff);
      expect(painted.length).toBeGreaterThan(0);
      for (const el of painted) {
        const kind = el.classList.contains("pw-diff-changed")
          ? "changed"
          : el.dataset.diff === "added"
            ? "added"
            : "deleted";
        expect([el.textContent, getComputedStyle(el).backgroundColor]).toEqual([
          el.textContent,
          colors[kind],
        ]);
      }
      for (const el of lines.filter((el) => !el.dataset.diff))
        expect(["", "transparent", "rgba(0, 0, 0, 0)"]).toContain(
          getComputedStyle(el).backgroundColor,
        );
      for (const k of Object.keys(colors)) root.removeProperty(`--pw-diff-line-${k}`);
    },
  );

  it("나란히 보기의 바뀐 낱말에 글자 표시를 단다", () => {
    const { state } = mount(CONTENT, "split");
    const [a, b] = state.controller!.views();
    const words = (v: EditorView) =>
      [...v.contentDOM.querySelectorAll(".pw-diff-char-changed")].map((e) => e.textContent);
    expect(words(a!)).toEqual(["one", "1", "x"]);
    expect(words(b!)).toEqual(["uno", "2", "y"]);
  });

  it("통합 ↔ 나란히 전환에 화면 맨 위 줄이 남는다", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`);
    const changed = [...lines];
    changed[199] = "changed 200";
    changed[299] = "changed 300";
    const patch = [
      "diff --git a/big.txt b/big.txt",
      "--- a/big.txt",
      "+++ b/big.txt",
      "@@ -197,7 +197,7 @@",
      ...lines.slice(196, 199).map((l) => ` ${l}`),
      "-line 200",
      "+changed 200",
      ...lines.slice(200, 203).map((l) => ` ${l}`),
      "@@ -297,7 +297,7 @@",
      ...lines.slice(296, 299).map((l) => ` ${l}`),
      "-line 300",
      "+changed 300",
      ...lines.slice(300, 303).map((l) => ` ${l}`),
      "",
    ].join("\n");
    const content: DiffContent = {
      file: fileOf(patch),
      oldText: `${lines.join("\n")}\n`,
      newText: `${changed.join("\n")}\n`,
      language: null,
    };
    const { state } = mount(content, "unified");
    act(() => state.controller!.scrollToLine(299));
    const before = state.controller!.topLine();
    expect(before).toBe(299);
    act(() => state.setMode!("split"));
    expect(state.controller!.mode).toBe("split");
    expect(state.controller!.topLine()).toBe(before);
    act(() => state.controller!.scrollToLine(201));
    act(() => state.setMode!("unified"));
    expect(state.controller!.mode).toBe("unified");
    expect(state.controller!.topLine()).toBe(201);
  });

  it("draws a strong divider between the two sides that moves, resets and outlives the unified view", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.split === "row" ? 1001 : 0;
    });
    const { host, state } = mount(CONTENT, "split");
    const divider = () => host.querySelector<HTMLElement>("[role=separator]")!;
    const old = () =>
      host.querySelector<HTMLElement>("[data-diff-mode]")!.style.getPropertyValue("--diff-old");
    const press = (key: string) =>
      act(() => void divider().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    const point = (type: string, clientX: number) =>
      act(
        () =>
          void divider().dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX }),
          ),
      );
    expect(divider().classList).toContain("pw-document-divider");
    expect(old()).toBe("501px");
    point("pointerdown", 500);
    point("pointermove", 700);
    expect(divider().hasAttribute("data-dragging")).toBe(true);
    point("pointerup", 700);
    expect(old()).toBe("701px");
    press("ArrowLeft");
    expect(old()).toBe("685px");
    act(() => state.setMode!("unified"));
    expect(divider()).toBeNull();
    act(() => state.setMode!("split"));
    expect(old()).toBe("685px");
    act(() => void divider().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(old()).toBe("501px");
  });

  it("F7 의 이동: 다음 · 앞 묶음으로 커서를 옮기고, 끝에서는 옮기지 않는다", () => {
    const { host, state } = mount(CONTENT, "unified");
    const view = state.controller!.views()[0]!;
    act(() => view.focus());
    host.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(activeDiff.getState().current).toBe(state.controller);
    const line = () => view.state.doc.lineAt(view.state.selection.main.head).number;
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    let moved = false;
    act(() => {
      moved = state.controller!.go(1);
    });
    expect(moved).toBe(true);
    expect(line()).toBe(3);
    act(() => void state.controller!.go(1));
    expect(line()).toBe(5);
    expect(state.controller!.go(1)).toBe(false);
    act(() => void state.controller!.go(-1));
    expect(line()).toBe(3);
  });

  it("확장 지점: hunkControls 가 쪽마다 받은 확장을 그 뷰에 끼운다", () => {
    const seen: string[] = [];
    const marker = StateField.define<string>({ create: () => "slot", update: (v) => v });
    const { state } = mount(CONTENT, "split", {
      hunkControls: (c) => {
        seen.push(`${c.side}:${c.model.groups.length}`);
        return marker;
      },
    });
    // 뷰를 만들 때마다 쪽마다 한 번 — 시험은 앱처럼 StrictMode 로 그려 effect 를 걷었다 다시 걸어 뷰를 다시 만든다.
    expect(seen.slice(-2)).toEqual(["a:3", "b:3"]);
    expect(seen.length % 2).toBe(0);
    for (const v of state.controller!.views()) expect(v.state.field(marker, false)).toBe("slot");
  });

  it("모델의 묶음 수가 hunk 의 묶음과 같다", () => {
    expect(buildDiffModel(CONTENT.file).groups).toHaveLength(3);
  });
});
