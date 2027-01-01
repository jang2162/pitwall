// @vitest-environment happy-dom
// 통합 검색의 흐름과 저장한 쿼리: 이름으로 찾고, 고르면 열기만 한다.

import { LocalizationProvider } from "@fluent/react";
import type { FlowList } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { useState } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { RunConfigs } from "../run/run-configs";
import { runSearchSource } from "../run/run-search";
import { type SearchMode, SearchEverywhere } from "../search-everywhere/search-everywhere";
import { act, endTest, it } from "../test-support/ended-test";
import { FakeFlowHost } from "./fake-flow-host";
import { FlowHub, flowHubStore } from "./flow-hub";
import { querySearchSource } from "./query-search";

const seen = vi.hoisted(() => ({ run: vi.fn((..._args: unknown[]) => true) }));
vi.mock("../keymap/keymap-provider", () => ({
  useKeymapPopup: () => {},
  useRegistryVersion: () => {},
  useKeymap: () => ({
    registry: { run: seen.run, list: () => [] },
    runnable: () => false,
    shortcuts: () => [],
  }),
}));
vi.mock("../i18n/i18n-provider", () => ({ useI18n: () => ({ locales: ["ko"] }) }));
vi.mock("../checkout/machine-mark", () => ({ useMachineName: () => (m: string) => m }));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
const ran = vi.fn();
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  seen.run.mockClear();
  ran.mockClear();
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(async () => {
  await endTest();
  await act(async () => root.unmount());
  flowHubStore.setState({ hub: undefined });
});

const LIST: FlowList = {
  trusted: true,
  flows: [
    {
      id: "retry",
      name: "실패한 청구서 다시 보내기",
      description: null,
      steps: 3,
      writes: true,
      commands: false,
      problem: null,
      problemCode: null,
      problemLine: null,
      hash: "h",
    },
  ],
  queries: [
    {
      id: "failed",
      problem: null,
      hash: "h",
      query: {
        id: "failed",
        name: "실패한 청구서",
        connection: "pg",
        params: [],
        sql: "select *\n  from invoices\n where state = 'failed'",
        unknown: [],
      },
    },
    { id: "broken", problem: "unreadable", hash: "h", query: null },
  ],
};

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
async function open(mode: SearchMode, text: string, list = LIST) {
  const hub = new FlowHub(new FakeFlowHost().client, "p1", undefined);
  const { catalog } = hub.store.getState();
  hub.store.setState({
    list,
    catalog: { ...catalog, connections: [{ id: "pg", name: "billing", production: false }] },
  });
  flowHubStore.setState({ hub });
  const sources = [
    runSearchSource({ configs: new RunConfigs(), machine: () => "local", run: ran }),
    querySearchSource,
  ];
  function Opened() {
    const [m, setM] = useState<SearchMode | undefined>(mode);
    return <SearchEverywhere mode={m} onModeChange={setM} sources={sources} />;
  }
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <Opened />
      </LocalizationProvider>,
    ),
  );
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
const rows = () => [...document.querySelectorAll<HTMLElement>("[cmdk-item]")];

it("finds a flow and a saved query by name, and only opens them", async () => {
  await open("all", "실패");
  expect(rows().map((r) => r.textContent)).toEqual([
    "실패한 청구서 다시 보내기흐름 · 3단계열기",
    "실패한 청구서select * from invoices where state = 'failed'billing",
  ]);
  await act(async () => rows()[0]!.click());
  await settle();
  expect(seen.run.mock.calls).toEqual([
    ["flow.open", { flowId: "retry", name: "실패한 청구서 다시 보내기" }],
  ]);

  seen.run.mockClear();
  await open("all", "실패");
  await act(async () => rows()[1]!.click());
  await settle();
  // 글이 든 콘솔을 여는 액션이다. 연결하지도 실행하지도 않는다.
  expect(seen.run.mock.calls).toEqual([
    [
      "db.console.openText",
      {
        connectionId: "pg",
        title: "실패한 청구서",
        text: "select *\n  from invoices\n where state = 'failed'",
      },
    ],
  ]);
  expect(ran).not.toHaveBeenCalled();
});

it("offers nothing that an untrusted project would refuse to open", async () => {
  await open("all", "실패", { ...LIST, trusted: false });
  expect(rows()).toEqual([]);
});
