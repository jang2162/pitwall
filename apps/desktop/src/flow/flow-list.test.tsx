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

const seen = vi.hoisted(() => ({
  run: vi.fn(async (..._args: unknown[]) => {}),
  notify: vi.fn((..._args: unknown[]) => {}),
}));
vi.mock("../keymap/keymap-provider", () => ({
  useKeymapPopup: () => {},
  useKeymap: () => ({ registry: { run: seen.run } }),
}));
vi.mock("../notifications/notifications", () => ({ useNotify: () => seen.notify }));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  seen.run.mockClear();
  seen.notify.mockClear();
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
  hash: `h-${id}`,
  ...over,
});

async function mount(list: FlowList, locale: "ko" | "en" = "ko", host = new FakeFlowHost()) {
  const hub = new FlowHub(host.client, "p1", undefined);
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
  [...document.querySelectorAll('[role="treeitem"]')].map((row) =>
    [...row.querySelectorAll("span.block")].map((s) => s.textContent),
  );
const button = (label: string) => document.querySelector(`[aria-label="${label}"]`)!;

it("names the connection of a saved query, not its file", async () => {
  const saved = (id: string, connection: string) => ({
    id,
    problem: null,
    hash: "h",
    query: { id, name: id, connection, params: [], sql: "select 1", unknown: [] },
  });
  const list = { trusted: true, flows: [], queries: [saved("a", "pg"), saved("b", "gone")] };
  await mount(list);
  const { hub } = flowHubStore.getState();
  await act(async () =>
    hub!.store.setState({
      catalog: {
        ...hub!.store.getState().catalog,
        connections: [{ id: "pg", name: "청구 (개발)", production: false }],
      },
    }),
  );
  // 없는 연결은 파일의 이름이라도 보인다.
  expect(lines()).toEqual([
    ["a", "청구 (개발)"],
    ["b", "gone"],
  ]);
});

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

const tree = (name: string) =>
  document.querySelector<HTMLElement>(`[role="tree"][aria-label="${name}"]`)!;
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(
    (r) => r.querySelector("span.block")!.textContent === name,
  )!;
const picked = () =>
  [...document.querySelectorAll('[role="treeitem"][aria-selected="true"]')].map(
    (r) => r.querySelector("span.block")!.textContent,
  );
const click = (el: Element, init: MouseEventInit = {}) =>
  act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })));
const key = (el: Element, name: string, init: KeyboardEventInit = {}) =>
  act(
    async () =>
      void el.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
      ),
  );
const confirmed = () =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="flow-remove"] button')]
      .find((b) => b.textContent!.endsWith("삭제"))!
      .click(),
  );
const ABC: FlowList = {
  trusted: true,
  flows: ["가", "나", "다"].map((name, i) => flow(`f${i}`, { name })),
  queries: [
    {
      id: "q",
      query: { id: "q", name: "고객", connection: null, params: [], sql: "s", unknown: [] },
      problem: null,
      hash: "h",
    },
  ],
};

it("picks with a click and the arrows and opens with Enter or a double click, like the other trees", async () => {
  await mount(ABC);
  await click(rowOf("가"));
  expect(picked()).toEqual(["가"]);
  expect(seen.run).not.toHaveBeenCalled();
  await key(tree("흐름"), "ArrowDown");
  expect(picked()).toEqual(["나"]);
  await key(tree("흐름"), "Enter");
  expect(seen.run.mock.calls).toEqual([["flow.open", { flowId: "f1", name: "나", fresh: false }]]);
  await act(
    async () => void rowOf("다").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(seen.run).toHaveBeenLastCalledWith("flow.open", {
    flowId: "f2",
    name: "다",
    fresh: false,
  });
  await key(tree("흐름"), "ArrowDown", { shiftKey: true });
  expect(picked()).toEqual(["나", "다"]);
  await act(
    async () => void rowOf("고객").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(seen.run).toHaveBeenLastCalledWith("db.console.openText", {
    connectionId: null,
    title: "고객",
    text: "s",
  });
});

it("deletes just what was picked, naming each, and keeps going past one that fails", async () => {
  const host = new FakeFlowHost();
  const gone: string[] = [];
  const real = host.client.call.bind(host.client);
  host.client.call = (async (method: string, params: { id: string }) => {
    if (method === "flow.save") {
      if (params.id === "f0") throw new Error("changed on disk");
      gone.push(JSON.stringify(params));
      return { hash: null };
    }
    return real(method as never, params as never);
  }) as never;
  await mount(ABC, "ko", host);
  await click(rowOf("가"));
  const userAgent = navigator.userAgent;
  await click(rowOf("다"), /Mac/.test(userAgent) ? { metaKey: true } : { ctrlKey: true });
  expect(picked()).toEqual(["가", "다"]);
  await key(tree("흐름"), "Delete");
  const dialog = document.querySelector('[data-testid="flow-remove"]')!;
  expect(dialog.textContent).toContain("흐름 2개를 삭제할까요?");
  expect([...dialog.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["가", "다"]);
  expect(gone).toEqual([]);
  await confirmed();
  expect(gone.map((g) => JSON.parse(g))).toMatchObject([{ id: "f2", text: null, before: "h-f2" }]);
  expect(seen.notify).toHaveBeenCalledWith({
    level: "error",
    title: "삭제하지 못했습니다",
    body: "가: changed on disk",
  });
});

it("a row's own button acts on that row alone and changes no pick", async () => {
  await mount(ABC);
  await click(rowOf("가"));
  await key(tree("흐름"), "a", { metaKey: true });
  await key(tree("흐름"), "a", { ctrlKey: true });
  expect(picked()).toEqual(["가", "나", "다"]);
  await act(async () => (button("삭제: 나") as HTMLElement).click());
  expect(document.body.textContent).toContain("‘나’ 흐름을 삭제할까요?");
  expect(picked()).toEqual(["가", "나", "다"]);
  expect(seen.run).not.toHaveBeenCalled();
});

it("neither opens nor deletes in a project that is not trusted", async () => {
  await mount({ ...ABC, trusted: false });
  await click(rowOf("가"));
  await key(tree("흐름"), "Enter");
  await key(tree("흐름"), "Delete");
  expect(seen.run).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="flow-remove"]')).toBeNull();
});

it("keeps a flow or query that changed while the question was open, and says which", async () => {
  const host = new FakeFlowHost();
  host.files.clear();
  const text = (name: string) => JSON.stringify({ name, steps: [] });
  for (const [id, name] of [
    ["f0", "가"],
    ["f1", "나"],
    ["f2", "다"],
  ] as const)
    host.files.set(id, text(name));
  await mount(await host.client.call("flow.list", { projectId: "p1" }), "ko", host);
  await click(rowOf("가"));
  await key(tree("흐름"), "ArrowDown", { shiftKey: true });
  await key(tree("흐름"), "ArrowDown", { shiftKey: true });
  await key(tree("흐름"), "Delete");
  // 묻는 사이 git pull 이 하나를 바꾸고 하나를 지웠다.
  host.files.set("f1", text("나 새로"));
  host.files.delete("f2");
  await confirmed();
  expect([...host.files.keys()]).toEqual(["f1"]);
  const why = "확인하는 동안 파일이 변경되거나 삭제되었습니다";
  expect(seen.notify.mock.calls).toEqual([
    [{ level: "error", title: "삭제하지 못했습니다", body: `나: ${why}\n다: ${why}` }],
  ]);
});
