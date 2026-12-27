// @vitest-environment happy-dom
// 진짜 그림(React Flow)의 약속: 노드의 낭독 이름, 되돌아오는 선, 자리, 출처 표시. 끌기와 확대는 웹뷰에서만 볼 수 있다
// (docs/design/25-flow-plan.md 「세 웹뷰에서 본 것」).

import { LocalizationProvider } from "@fluent/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { REISSUE } from "./fake-flow-host";
import { compared, isFlowFile } from "./flow-change";
import FlowGraph, { arranged, type FlowGraphProps, placed } from "./flow-graph";
import { readFlow } from "./flow-model";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
const flow = readFlow(REISSUE)!;
let root: Root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div style="width:800px;height:600px"></div>';
  root = createRoot(document.body.firstElementChild!);
});
afterEach(() => {
  act(() => root.unmount());
  delete document.documentElement.dataset.theme;
});

const show = (over: Partial<FlowGraphProps> = {}) =>
  act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <FlowGraph label="흐름 그림" steps={flow.steps} places={{}} {...over} />
      </LocalizationProvider>,
    ),
  );
const names = () =>
  [...document.querySelectorAll(".react-flow__node")].map((n) => n.getAttribute("aria-label"));

it("names every step with what is otherwise shown by color", async () => {
  await show({
    looks: { render: { state: "failed", note: "14s" }, mark: { problems: 1 } },
  });
  expect(names()).toEqual([
    "실패한 청구서, 쿼리",
    "PDF 만들기, 명령, 실패, 14s",
    "상태 바꾸기, 쿼리, DB 쓰기, 문제 1개",
  ]);
  expect(document.querySelector(".react-flow__attribution")).not.toBeNull();
});

it("follows the app's theme, not the system's", async () => {
  document.documentElement.dataset.theme = "dark";
  await show();
  expect(document.querySelector(".react-flow")!.classList).toContain("dark");
  await act(async () => {
    document.documentElement.dataset.theme = "light";
    await Promise.resolve();
  });
  expect(document.querySelector(".react-flow")!.classList).not.toContain("dark");
});

it("cannot be changed when it only shows", async () => {
  const onRemove = vi.fn();
  await show({ still: true, selected: "mark", onRemove });
  await act(async () => {
    document
      .querySelector('.react-flow__node[data-id="mark"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  });
  expect(onRemove).not.toHaveBeenCalled();
});

it("removes the picked step only for a key pressed inside the graph, in whichever window it is", async () => {
  const onRemove = vi.fn();
  await show({ selected: "mark", onRemove });
  const press = (at: EventTarget) =>
    act(async () => {
      for (const type of ["keydown", "keyup"])
        at.dispatchEvent(
          new KeyboardEvent(type, { key: "Backspace", code: "Backspace", bubbles: true }),
        );
    });
  // 다른 곳(파일 트리 · 양식의 단추)에서 누른 ⌫ 가 단계를 지우지 않는다. 라이브러리는 본 창의 문서 전체에서 듣는다.
  await press(document.body);
  expect(onRemove).not.toHaveBeenCalled();
  // 새 창에서는 사건이 본 창의 문서까지 오지 않는다. 그림에서 멈춰도 지워져야 한다.
  const stop = (e: Event) => e.stopPropagation();
  document.body.addEventListener("keydown", stop);
  await press(document.querySelector('.react-flow__node[data-id="mark"]')!);
  document.body.removeEventListener("keydown", stop);
  expect(onRemove).toHaveBeenCalledTimes(1);
  expect(onRemove.mock.calls[0]![0]).toEqual(["mark"]);
});

it("puts earlier steps above, keeps saved places and adds new steps below them", () => {
  const all = arranged(flow.steps);
  expect(all.failed!.y).toBeLessThan(all.render!.y);
  expect(all.render!.y).toBeLessThan(all.mark!.y);
  const kept = placed(flow.steps, { failed: { x: 10, y: 20 }, gone: { x: 0, y: 900 } });
  expect(kept.failed).toEqual({ x: 10, y: 20 });
  expect(kept.render!.y).toBeGreaterThan(20);
  expect(kept.mark!.y).toBeGreaterThan(kept.render!.y);
});

it("hands over every step's place when one moves, so the others stay where they are", async () => {
  const onPlaces = vi.fn();
  await show({ selected: "render", onPlaces });
  const node = document.querySelector('.react-flow__node[data-id="render"]')!;
  await act(async () => {
    node.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true }),
    );
  });
  await act(async () => root.render(null));
  const all = arranged(flow.steps);
  expect(onPlaces).toHaveBeenCalledTimes(1);
  const sent = onPlaces.mock.calls[0]![0] as typeof all;
  expect(sent.failed).toEqual(all.failed);
  expect(sent.mark).toEqual(all.mark);
  expect(sent.render!.y).toBeGreaterThan(all.render!.y);
});

it("marks what an agent added, changed and removed", () => {
  const [a, b, c] = flow.steps as [never, never, never];
  const edited = { ...(b as (typeof flow.steps)[0]), raw: { id: "render", program: "sh" } };
  const added = { ...(c as (typeof flow.steps)[0]), id: "new", title: "x\u202ey" };
  const { steps, looks } = compared([a, b, c], [a, edited, added]);
  expect(looks).toEqual({
    render: { mark: "changed" },
    new: { mark: "added" },
    mark: { mark: "removed" },
  });
  expect(steps.map((s) => s.id)).toEqual(["failed", "render", "new", "mark"]);
  expect(steps[2]!.title).toBe("x⟨U+202E⟩y");
});

it("knows a flow file from its layout and other files", () => {
  expect(isFlowFile("/p/.pitwall/flow/a.toml")).toBe(true);
  expect(isFlowFile("C:\\p\\.pitwall\\flow\\a.toml")).toBe(true);
  expect(isFlowFile("/p/.pitwall/flow/a.layout.toml")).toBe(false);
  expect(isFlowFile("/p/.pitwall/run/a.toml")).toBe(false);
});
