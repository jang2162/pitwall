// @vitest-environment happy-dom
// 툴 윈도우 「흐름」 의 줄: 쓸 수 없는 파일은 할 일을 이 언어로 먼저 말하고, Host 의 자세한 글은 그 아래에 둔다.

import { LocalizationProvider } from "@fluent/react";
import type { FlowList, FlowSummary } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { FakeFlowHost } from "./fake-flow-host";
import { FlowHub, flowHubStore } from "./flow-hub";
import { FlowListToolWindow } from "./flow-list";

vi.mock("../keymap/keymap-provider", () => ({
  useKeymapPopup: () => {},
  useKeymap: () => ({ registry: { run: async () => {} } }),
}));
vi.mock("../notifications/notifications", () => ({ useNotify: () => () => {} }));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(() => {
  act(() => root.unmount());
  flowHubStore.setState({ hub: undefined });
});

const flow = (id: string, over: Partial<FlowSummary> = {}): FlowSummary => ({
  id,
  name: null,
  description: null,
  steps: 0,
  writes: false,
  commands: false,
  problem: null,
  problemCode: null,
  problemLine: null,
  ...over,
});

async function mount(list: FlowList, locale: "ko" | "en" = "ko") {
  const hub = new FlowHub(new FakeFlowHost().client, "p1", undefined);
  hub.store.setState({ list });
  flowHubStore.setState({ hub });
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization(locale)}>
        <FlowListToolWindow />
      </LocalizationProvider>,
    ),
  );
}
const lines = () =>
  [...document.querySelectorAll("li")].map((li) =>
    [...li.querySelectorAll("span.block")].map((s) => s.textContent),
  );
const button = (label: string) => document.querySelector(`[aria-label="${label}"]`)!;

it("says what to do about a file it cannot use, then the details", async () => {
  await mount({
    trusted: true,
    flows: [
      flow("a", { problem: "line 3: expected `]]`", problemCode: "unreadable", problemLine: 3 }),
      flow("b", { problem: "the flow has no steps", problemCode: "unreadable" }),
      flow("c", {
        problem: "line 2: unknown field `foreach`",
        problemCode: "unknownPart",
        problemLine: 2,
      }),
      flow("d", { problem: "schema 9", problemCode: "newerFile" }),
      flow("e", { name: "월말", problem: "mark: no connection", problemCode: "other" }),
    ],
    queries: [{ id: "q", query: null, problem: "the parameter `a` is declared twice", hash: "h" }],
  });
  expect(lines()).toEqual([
    ["a", "3번째 줄을 읽지 못했습니다. 파일을 열어 고치세요.", "line 3: expected `]]`"],
    ["b", "파일을 읽지 못했습니다. 파일을 열어 고치세요.", "the flow has no steps"],
    [
      "c",
      "2번째 줄에 이 버전이 모르는 항목이 있습니다. Pitwall을 업데이트하거나 파일을 열어 고치세요.",
      "line 2: unknown field `foreach`",
    ],
    ["d", "더 새로운 버전에서 만든 파일입니다. Pitwall을 업데이트하세요.", "schema 9"],
    ["월말", "고칠 문제가 있습니다. 흐름을 열어 확인하세요.", "mark: no connection"],
    [
      "q",
      "쿼리 파일을 읽지 못했습니다. 파일을 열어 고치세요.",
      "the parameter `a` is declared twice",
    ],
  ]);
});

it("asks about a flow and a query by what they are", async () => {
  const query = { id: "q", name: "고객", connection: null, params: [], sql: "", unknown: [] };
  await mount({
    trusted: true,
    flows: [flow("a", { name: "월말 보고서" })],
    queries: [{ id: "q", query, problem: null, hash: "h" }],
  });
  await act(async () => (button("삭제: 월말 보고서") as HTMLElement).click());
  expect(document.body.textContent).toContain("‘월말 보고서’ 흐름을 삭제할까요?");
  await act(async () => (button("삭제: 고객") as HTMLElement).click());
  expect(document.body.textContent).toContain("‘고객’ 쿼리를 삭제할까요?");
});
