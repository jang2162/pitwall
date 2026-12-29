// @vitest-environment happy-dom
// 다른 흐름을 부르는 단계, SSH 단계, 이어서 실행의 화면을 가짜 Host 로 본다. 무엇을 막는지의 정본은 Host 의 시험
// (apps/desktop/src-tauri/src/mcp_tests/flow/wide.rs)이고, 여기서는 화면이 그것을 느슨하게 하지 않는지 본다.

import { LocalizationProvider } from "@fluent/react";
import type {
  FlowResumePlan,
  FlowStepChange,
  McpApprovalRequest,
  PlanChange,
} from "@pitwall/rpc-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { ApprovalDialog } from "../mcp/approval-dialog";
import { Changes } from "../mcp/plan-changes";
import { forgetAnswer } from "../mcp/repeat-press";
import { useMcpStrings } from "../mcp/strings";
import { act, endTest, it } from "../test-support/ended-test";
import { FakeFlowHost, REISSUE } from "./fake-flow-host";
import { FlowAsks } from "./flow-asks";
import { FlowDocument } from "./flow-document";
import type { FlowGraphProps } from "./flow-graph";
import { FlowHub, flowHubStore } from "./flow-hub";
import { inputLiteral, valuesOf, writingFlows } from "./flow-model";
import { FlowResumeDialog } from "./flow-resume-dialog";
import { closeFlow, flowFilesChanged } from "./open-flows";
import { stepNames, stepNumbers } from "./plan-step";
import { ReadOn, useReadToEnd } from "./read-to-end";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const seen = vi.hoisted(() => ({
  graph: undefined as FlowGraphProps | undefined,
  opened: [] as unknown[],
  unread: false,
  /** 창의 Host 범위 연결. */
  link: undefined as unknown as (method: string, params: unknown) => Promise<unknown>,
  hosts: undefined as { name: string; access?: { production: boolean } }[] | undefined,
}));
vi.mock("./flow-graph", () => ({
  default: (props: FlowGraphProps) => {
    seen.graph = props;
    return <div data-testid="graph" />;
  },
}));
// 배치가 없는 시험에서는 굴릴 것이 없어 늘 다 본 것이다. `unread` 면 아직 끝을 보지 못한 창이다.
vi.mock("./read-to-end", async (original) => {
  const real = await original<typeof import("./read-to-end")>();
  return {
    ...real,
    useReadToEnd: (...args: Parameters<typeof real.useReadToEnd>) => {
      const reading = real.useReadToEnd(...args);
      const on = args[2] ?? true;
      return seen.unread && on ? { ...reading, whole: false } : reading;
    },
  };
});
vi.mock("./open-tab", () => ({ openFlow: (_: unknown, what: unknown) => seen.opened.push(what) }));
vi.mock("../run/ssh-fields", () => ({
  UnknownHost: () => <span data-testid="unknown-host" />,
  useSavedHosts: () => seen.hosts,
}));
vi.mock("../checkout/checkout-hosts", async (original) => ({
  ...(await original<typeof import("../checkout/checkout-hosts")>()),
  useLinkHost: () => ({ client: { call: seen.link }, key: "link" }),
}));
vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));
vi.mock("../notifications/notifications", () => {
  const notify = () => {};
  return { useNotify: () => notify };
});
vi.mock("../editor/editor-workspace", () => {
  const workspace = { api: () => undefined, markUnsavedTab: () => () => {} };
  return { useEditorWorkspace: () => workspace };
});

const INNER = {
  ...REISSUE,
  name: "실패한 청구서 다시 만들기",
  outputs: { count: "${steps.failed.row_count}" },
};
const OUTER = {
  schema: 1,
  name: "공개하기",
  inputs: { month: { type: "string", label: "대상 달" } },
  steps: [
    { id: "again", type: "flow", name: "다시 만들기", flow: "inner", inputs: {} },
    { id: "send", type: "ssh", name: "올리기", needs: ["again"], host: "files", script: "true" },
  ],
};

let root: Root;
let host: FakeFlowHost;
let hub: FlowHub;
let stop: () => void;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  seen.opened = [];
  seen.unread = false;
  seen.hosts = [{ name: "files" }, { name: "shop", access: { production: true } }];
  forgetAnswer();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = new FakeFlowHost();
  host.files = new Map([
    ["reissue", JSON.stringify(OUTER)],
    ["inner", JSON.stringify(INNER)],
  ]);
  hub = new FlowHub(host.client, "p1", undefined);
  stop = hub.start();
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(async () => {
  await endTest();
  await act(async () => root.unmount());
  stop();
  closeFlow("t");
  flowHubStore.setState({ hub: undefined });
  vi.restoreAllMocks();
});

const settle = (ms = 20) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const ko = (children: React.ReactNode) => (
  <LocalizationProvider l10n={bundledLocalization("ko")}>{children}</LocalizationProvider>
);
const id = (name: string) => document.querySelector<HTMLElement>(`[data-testid="${name}"]`);
const all = (name: string) => [...document.querySelectorAll(`[data-testid="${name}"]`)];
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const answer = (name: string) =>
  document.querySelector<HTMLButtonElement>(`[data-answer="${name}"]`)!;
async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  await settle();
}
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent === label);
  return document.getElementById(found!.htmlFor) as HTMLSelectElement;
};
async function editor() {
  hub.onFiles(flowFilesChanged);
  flowHubStore.setState({ hub });
  await act(async () =>
    root.render(
      ko(
        <QueryClientProvider client={new QueryClient()}>
          <FlowDocument
            spec={{ kind: "flow", tabId: "t", flowId: "reissue" }}
            params={{ path: "db:flow:t" }}
            panelId="panel"
          />
          <FlowAsks hub={hub} armDelayMs={30} />
        </QueryClientProvider>,
      ),
    ),
  );
  await settle();
}
const select = async (step: string) => {
  await act(async () => seen.graph!.onSelect!(step));
  await settle();
};

const step = (over: Partial<FlowStepChange> & { id: string }): PlanChange => ({
  kind: "flowStep",
  name: over.id,
  stepKind: "command",
  writes: false,
  when: null,
  retry: 0,
  batch: null,
  params: [],
  expectRows: null,
  command: null,
  message: null,
  show: [],
  ...over,
});
const SSH = {
  host: "files",
  address: "deploy@files.example.com:22",
  production: false,
  timeoutSecs: 60,
  script: './publish "$1"',
  args: ["${steps.again.outputs.count}"],
  env: [],
  secretLooking: false,
};
const report = (stepId: string, over: object = {}) => ({
  id: stepId,
  name: stepId,
  state: "done" as const,
  elapsedMs: 200,
  rowCount: null,
  affectedRows: null,
  exitCode: null,
  dbUser: null,
  tries: 1,
  error: null,
  reason: null,
  detail: null,
  rowsDiffer: null,
  ...over,
});
const plan = (over: Partial<FlowResumePlan> = {}, hash = "h1"): FlowResumePlan => ({
  flowId: "reissue",
  problem: null,
  message: null,
  steps: [],
  kept: ["again"],
  endedAt: Date.now() - 6 * 60_000,
  changed: [],
  removed: [],
  unknown: null,
  values: [],
  confirm: {
    hash,
    name: "공개하기",
    writes: false,
    production: false,
    everyTime: true,
    typeNames: [],
    known: false,
    changes: [step({ id: "send", name: "올리기", stepKind: "ssh", ssh: SSH })],
  },
  ...over,
});
const STOPPED = {
  runId: "r1",
  state: "failed" as const,
  resumable: true,
  steps: [
    report("again", { name: "다시 만들기" }),
    report("again/failed", { name: "실패한 청구서" }),
    report("send", { name: "올리기", state: "failed", server: "files" }),
  ],
};
const started = vi.fn();
const restart = vi.fn();
async function resume(first: FlowResumePlan) {
  started.mockClear();
  restart.mockClear();
  host.resume = first;
  host.status(STOPPED);
  await settle();
  await act(async () =>
    root.render(
      ko(
        <FlowResumeDialog
          hub={hub}
          run={hub.store.getState().runs[0]!}
          name="공개하기"
          onClose={() => {}}
          onRestart={restart}
          onStarted={started}
          armDelayMs={30}
        />,
      ),
    ),
  );
  await settle(80);
}

it("fills the inputs of a called flow, offers its outputs and says that it writes", async () => {
  await editor();
  const [again, send] = seen.graph!.steps;
  expect(again!.writes).toBe(true);
  expect(seen.graph!.details).toEqual({ again: "3단계", send: "files" });
  expect(valuesOf({ name: "", description: "", inputs: [], steps: [] }, again!)).toEqual([
    {
      text: "${steps.again.outputs.count}",
      say: { kind: "output", step: "다시 만들기", field: "count" },
      list: true,
    },
  ]);
  expect(send!.writes).toBe(false);
  await select("again");
  const month = field("대상 달");
  await act(async () => {
    month.value = "${inputs.month}";
    month.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  expect(host.of("flow.edit").at(-1)!.edits).toEqual([
    { op: "set", step: "again", path: ["inputs", "month"], value: "${inputs.month}" },
  ]);
  await click(button("흐름 열기"));
  expect(seen.opened).toEqual([{ flowId: "inner", name: "실패한 청구서 다시 만들기" }]);
  // 자기를 부르는 고리는 고를 수 없다.
  const palette = [...document.querySelectorAll('[aria-label="단계 추가"] button')];
  const names = palette.map((b) => b.textContent);
  expect(names).toContain("실패한 청구서 다시 만들기");
  expect(names).not.toContain("공개하기");
});

it("writes a typed input in the type the called flow asks for", async () => {
  expect(inputLiteral("integer", "19")).toBe(19);
  expect(inputLiteral("number", "-1.5")).toBe(-1.5);
  expect(inputLiteral("boolean", "false")).toBe(false);
  // 맞지 않는 것과 값의 자리는 그대로 두고 검사가 말한다. 큰 정수를 다른 수로 바꾸지 않는다.
  for (const text of ["1.5", "a", "", "${inputs.n}", "9007199254740993"])
    expect(inputLiteral("integer", text)).toBe(text);
  expect(inputLiteral("string", "19")).toBe("19");
});

it("follows calls to tell whether a flow writes, also in a circle", async () => {
  const flow = (id: string, calls: string[], writes = false) => ({ id, calls, writes });
  const found = writingFlows([
    flow("a", ["b"]),
    flow("b", ["c"]),
    flow("c", [], true),
    flow("x", ["y"]),
    flow("y", ["x"]),
  ]);
  expect([...found].sort()).toEqual(["a", "b", "c"]);
});

it("keeps a host it does not know and marks production servers", async () => {
  seen.hosts = [{ name: "shop", access: { production: true } }];
  await editor();
  await select("send");
  const hosts = field("원격 호스트");
  expect(hosts.value).toBe("files");
  expect([...hosts.options].map((o) => o.textContent)).toEqual([
    "선택하세요",
    "shop (운영 서버)",
    "files",
  ]);
  expect(id("unknown-host")).not.toBeNull();
  expect(host.of("flow.edit").every((e) => (e.edits as unknown[]).length === 0)).toBe(true);
});

it("shows what is kept, what changed and the values that really go in", async () => {
  const long = "가".repeat(500);
  await resume(
    plan({
      changed: ["send"],
      removed: ["again/failed"],
      values: [
        {
          step: "send",
          written: "${steps.again.outputs.count}",
          text: "2\u202e",
          length: 2,
          hidden: false,
        },
        {
          step: "send",
          written: "${steps.again.outputs.list}",
          text: long,
          length: 90_000,
          hidden: false,
        },
        { step: "send", written: "${steps.again.outputs.key}", text: "", length: 12, hidden: true },
      ],
    }),
  );
  const text = id("flow-resume-confirm")!.textContent!;
  expect(text).toContain("‘올리기’ 단계부터 실행합니다.");
  expect(id("flow-resume-kept")!.textContent).toBe("다시 만들기");
  expect(text).toContain("6분 전 실행의 결과");
  expect(text).toContain("바뀐 단계가 1개");
  expect(text).toContain("지워진 단계: ‘다시 만들기 › 실패한 청구서’");
  expect(id("flow-plan-step")!.querySelector("h4")!.textContent).toContain("바뀜");
  // 적힌 그대로와 실제 값을 함께 보인다.
  expect(id("flow-plan-arg")!.textContent).toBe("${steps.again.outputs.count}");
  const [count, list, key] = all("flow-known");
  expect(count!.textContent).toContain("${steps.again.outputs.count}");
  expect(count!.textContent).toContain("2⟨U+202E⟩");
  expect(list!.textContent).not.toContain(long);
  expect(list!.textContent).toContain(
    "전체 90000자".replace("90000", (90_000).toLocaleString("ko")),
  );
  await click(button("펼치기"));
  expect(all("flow-known")[1]!.textContent).toContain(long);
  expect(all("flow-known")[1]!.textContent).toMatch(/가운데 앞 500자/);
  expect(key!.textContent).toContain("숨겼습니다");
  expect(JSON.stringify(hub.store.getState())).not.toContain(long);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(long);
});

it("starts on cancel, locks at first and goes on only once however often it is pressed", async () => {
  await resume(plan());
  expect(document.activeElement).toBe(answer("cancel"));
  const go = answer("resume");
  expect(go.disabled).toBe(false);
  await act(async () => {
    for (let i = 0; i < 3; i++) {
      go.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      go.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: i + 1 }));
    }
  });
  await settle();
  expect(host.of("flow.resume")).toEqual([
    { projectId: "p1", runId: "r1", confirmed: "h1", typed: [], checked: false },
  ]);
  expect(started).toHaveBeenCalledTimes(1);
});

it("is locked right after it opens and while the window is behind", async () => {
  host.resume = plan();
  host.status(STOPPED);
  await settle();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await act(async () =>
    root.render(
      ko(
        <FlowResumeDialog
          hub={hub}
          run={hub.store.getState().runs[0]!}
          name="공개하기"
          onClose={() => {}}
          onRestart={restart}
          onStarted={started}
          armDelayMs={30}
        />,
      ),
    ),
  );
  await settle(120);
  expect(answer("resume").disabled).toBe(true);
  await click(answer("resume"));
  expect(host.of("flow.resume")).toEqual([]);
});

it("wants the person to have checked a step that may have run, for what is shown now only", async () => {
  await resume(plan({ unknown: "send" }));
  const box = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(document.body.textContent).toContain("‘올리기’ 단계가 실행되지 않은 것을 확인했습니다");
  expect(answer("resume").disabled).toBe(true);
  await click(box());
  expect(answer("resume").disabled).toBe(false);
  // 같은 내용이면 남고, 내용이 바뀌면 지워진다.
  await act(async () => host.emit("fs.changed", { paths: ["/p/.pitwall/flow/reissue.toml"] }));
  await settle(80);
  expect(box().checked).toBe(true);
  host.resume = plan({ unknown: "send" }, "h2");
  await act(async () => host.emit("fs.changed", { paths: ["/p/.pitwall/flow/reissue.toml"] }));
  await settle(80);
  expect(id("flow-plan-changed")).not.toBeNull();
  expect(box().checked).toBe(false);
  expect(answer("resume").disabled).toBe(true);
  await click(box());
  await click(answer("resume"));
  expect(host.of("flow.resume")).toMatchObject([{ confirmed: "h2", checked: true }]);
});

it("does not run what differs from what was shown, and shows the new content", async () => {
  await resume(plan({ unknown: "send" }));
  await click(document.querySelector('input[type="checkbox"]')!);
  host.resume = plan({ unknown: "send", changed: ["send"] }, "h2");
  await click(answer("resume"));
  expect(started).not.toHaveBeenCalled();
  expect(id("flow-plan-changed")).not.toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  expect(answer("resume").disabled).toBe(true);
});

it("wants the connection's name when the rest destroys data on production", async () => {
  const first = plan();
  await resume({ ...first, confirm: { ...first.confirm!, typeNames: ["prod-db"], writes: true } });
  expect(answer("resume").disabled).toBe(true);
  const input = id("flow-resume-name") as HTMLInputElement | null;
  const el = (input?.matches("input") ? input : input!.querySelector("input"))!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "prod-db");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(answer("resume").disabled).toBe(false);
  // 내용이 바뀌면 친 이름도 지운다.
  const next = plan({}, "h2");
  host.resume = { ...next, confirm: { ...next.confirm!, typeNames: ["prod-db"], writes: true } };
  await act(async () => host.emit("fs.changed", { paths: ["/p/.pitwall/flow/reissue.toml"] }));
  await settle(80);
  expect(el.value).toBe("");
  expect(answer("resume").disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "prod-db");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await click(answer("resume"));
  expect(host.of("flow.resume")).toMatchObject([{ typed: ["prod-db"], confirmed: "h2" }]);
});

it("says why it cannot go on and offers to start over", async () => {
  await resume(plan({ problem: "doneChanged", steps: ["again/failed"], confirm: null }));
  const text = () => id("flow-resume-blocked")!.textContent!;
  expect(text()).toContain("끝난 단계가 바뀌었습니다: ‘다시 만들기 › 실패한 청구서’");
  await click(button("처음부터 실행…"));
  expect(restart).toHaveBeenCalledTimes(1);
  host.resume = plan({ problem: "cannotRun", message: "no server\u202e", confirm: null });
  await act(async () => host.emit("fs.changed", { paths: ["/p/.pitwall/flow/reissue.toml"] }));
  await settle();
  expect(text()).toContain("지금 흐름을 실행할 수 없습니다");
  expect(text()).toContain("no server⟨U+202E⟩");
  expect(button("처음부터 실행…")).toBeUndefined();
});

it("offers to resume next to starting over, and shows the steps inside a called flow", async () => {
  await editor();
  host.resume = plan();
  await act(async () => host.status({ ...STOPPED, kept: ["again"] }));
  await settle();
  expect(id("flow-resume")).toBeNull();
  await click(button("실행 보기"));
  expect(button("처음부터 실행…")).toBeDefined();
  await select("again");
  expect(id("flow-inside")!.textContent).toContain("실패한 청구서");
  expect(id("flow-result")!.textContent).toContain("다시 실행하지 않았습니다");
  await click(id("flow-inside")!.querySelector("button")!);
  expect(id("flow-result")!.dataset.step).toBe("again/failed");
  await click(id("flow-resume")!);
  await settle(1200);
  await click(answer("resume"));
  expect(host.of("flow.resume")).toHaveLength(1);
  expect(id("flow-resume-confirm")).toBeNull();
});

const sshRun = (send: object, state: "running" | "failed" | "stopped" | "unknown") => ({
  runId: "r1",
  state,
  steps: [
    report("again", { name: "다시 만들기" }),
    report("send", { name: "올리기", server: "files", elapsedMs: null, ...send }),
  ],
});
async function viewed(send: object, state: Parameters<typeof sshRun>[1]) {
  await act(async () => host.status(sshRun(send, state)));
  await settle();
  const show = button("실행 보기");
  if (show) await click(show);
  await select("send");
}
const result = () => id("flow-result")!.textContent!;

it("tells a step that connects from one that runs, in the graph and beside it", async () => {
  await editor();
  const now = Date.now();
  await viewed(
    {
      state: "running",
      tries: 0,
      phase: { kind: "connecting", since: now - 12_400, limitSecs: 60 },
    },
    "running",
  );
  expect(seen.graph!.looks!.send!).toEqual({ state: "connecting", note: "12s" });
  expect(result()).toContain("연결 중12s");
  expect(result()).toContain("60초 안에 연결되지 않으면 중지합니다");
  // 기다린 시간은 저절로 늘고, 읽어 주는 글은 그대로다.
  const said = id("flow-result")!.querySelector('[role="status"]')!;
  expect(said.textContent).not.toContain("12s");
  await settle(1100);
  expect(seen.graph!.looks!.send!.note).toBe("13s");

  await viewed(
    { state: "running", tries: 0, phase: { kind: "prompt", since: now, limitSecs: null } },
    "running",
  );
  expect(seen.graph!.looks!.send!).toEqual({ state: "asking", note: "" });
  expect(result()).toContain("로그인 창의 답을 기다립니다");
  expect(button("답하기")).toBeUndefined();

  await viewed(
    { state: "running", tries: 1, phase: { kind: "retryWait", since: now, limitSecs: 3 } },
    "running",
  );
  expect(result()).toContain("3초 뒤 다시 연결합니다");
  await viewed({ state: "running", tries: 2, phase: null }, "running");
  expect(seen.graph!.looks!.send!.state).toBe("running");
  expect(result()).toContain("2번째 시도");
});

it("says that nothing ran at the connection limit, and leads to the limit of that host", async () => {
  const access = { production: false, agent: true, agentApproval: "ask", connectTimeout: "2m" };
  const asked = vi.fn<(method: string, params: unknown) => Promise<unknown>>((method) =>
    Promise.resolve(
      method === "remote.hosts.list"
        ? { hosts: [{ name: "files", source: "settings", access }], warnings: [] }
        : null,
    ),
  );
  seen.link = asked;
  await editor();
  await viewed(
    { state: "failed", reason: "connectTimedOut", connectLimitSecs: 120, detail: null, error: "x" },
    "failed",
  );
  expect(result()).toContain(
    "2분 안에 원격 호스트에 연결하지 못했습니다. 명령은 실행되지 않았습니다.",
  );
  await click(button("연결 시간 제한 바꾸기…"));
  const limit = field("연결 시간 제한") as unknown as HTMLInputElement;
  expect(limit.value).toBe("2m");
  const type = async (text: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(limit, text);
      limit.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await type("2h");
  expect(button("저장").disabled).toBe(true);
  await type("10m");
  await click(button("저장"));
  expect(asked.mock.calls.filter(([m]) => m === "remote.hosts.setAccess")).toEqual([
    ["remote.hosts.setAccess", { name: "files", access: { ...access, connectTimeout: "10m" } }],
  ]);
  expect(id("remote-access")).toBeNull();
});

it("does not say that nothing ran when an earlier try did", async () => {
  await editor();
  const now = Date.now();
  const phase = { kind: "connecting", since: now, limitSecs: 60 };
  const ran = "앞 시도에서 명령이 실행되었습니다";
  await viewed({ state: "running", tries: 2, ranBefore: true, phase }, "running");
  expect(result()).toContain(`다시 연결하는 중입니다. ${ran}`);
  await viewed(
    { state: "running", ranBefore: true, phase: { ...phase, kind: "retryWait", limitSecs: 3 } },
    "running",
  );
  expect(result()).toContain(ran);
  expect(result()).not.toContain("실행되지 않았습니다");
  for (const reason of ["connectTimedOut", "server"]) {
    const failed = { state: "failed", reason, connectLimitSecs: 60, tries: 2, error: "x" };
    await viewed({ ...failed, ranBefore: true }, "failed");
    expect(result()).toContain("마지막 시도는");
    expect(result()).toContain(ran);
    expect(result()).not.toContain("실행되지 않았습니다");
    await viewed({ ...failed, ranBefore: false }, "failed");
    expect(result()).toContain("명령은 실행되지 않았습니다");
    expect(result()).not.toContain(ran);
  }
});

it("wants a step that may have run to be checked before starting over, and only then", async () => {
  const box = () =>
    id("flow-run-confirm")!.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await editor();
  await viewed({ state: "unknown", reason: "mayStillRun" }, "unknown");
  await click(button("실행…"));
  // 내용이 그려진 뒤부터 잠금을 센다.
  await settle(350);
  await settle(1200);
  expect(id("flow-run-confirm")!.textContent).toContain(
    "‘올리기’ 단계가 실행되지 않은 것을 확인했습니다",
  );
  expect(answer("run").disabled).toBe(true);
  await click(box()!);
  expect(answer("run").disabled).toBe(false);
  await click(answer("cancel"));
  // 돌지 않은 것이 확실하면 묻지 않는다.
  await viewed({ state: "stopped", reason: "notStarted" }, "stopped");
  expect(result()).toContain("연결하기 전에 중지했습니다. 명령은 실행되지 않았습니다.");
  await click(button("실행…"));
  expect(box()).toBeNull();
});

it("shows a filled SSH command as it will be sent", async () => {
  await editor();
  const ask = {
    askId: "a1",
    hash: "ah",
    step: "send",
    stepName: "올리기",
    kind: "ssh" as const,
    message: null,
    items: [],
    command: null,
    ssh: { ...SSH, args: ["2; rm -rf /"] },
    expiresAt: Date.now() + 60_000,
  };
  await act(async () => host.status({ runId: "r1", state: "asking", ask }));
  await settle(80);
  const text = id("flow-ask")!.textContent!;
  expect(text).toContain("명령에 넘길 값을 확인하세요");
  expect(text).toContain("deploy@files.example.com:22");
  expect(id("flow-plan-arg")!.textContent).toBe("2; rm -rf /");
  expect(document.activeElement).toBe(answer("stop"));
});

const approval = (over: Partial<McpApprovalRequest>, changes: PlanChange[]) =>
  ({
    id: 1,
    projectId: "p1",
    machine: null,
    notThisProject: false,
    session: "s1",
    client: "agent",
    cli: false,
    tool: "flow_run",
    tier: "exec",
    answers: ["deny", "once", "session"],
    timeoutSecs: 300,
    expiresAt: Date.now() + 60_000,
    plan: {
      method: "flow.tool.run",
      tier: "exec",
      summary: "Run the flow",
      changes,
      rules: { autoApprove: false, remember: { kind: "server", key: "k" }, policyAuto: false },
      hash: "h",
    },
    ...over,
  }) as McpApprovalRequest;
const said = vi.fn();
async function approve(request: McpApprovalRequest) {
  said.mockClear();
  await act(async () =>
    root.render(
      ko(
        <ApprovalDialog
          request={request}
          index={1}
          total={1}
          now={Date.now()}
          armDelayMs={30}
          onAnswer={said}
          onDismiss={() => {}}
        />,
      ),
    ),
  );
  await settle(80);
}

it("says that allowing the session opens the server, not the flow", async () => {
  const send = step({ id: "send", stepKind: "ssh", ssh: { ...SSH, host: "files\u202e" } });
  await approve(approval({}, [send]));
  expect(id("mcp-approval-session-server")!.textContent).toContain("‘files⟨U+202E⟩’에 대한 허용");
  expect(answer("session").disabled).toBe(false);
  await approve(approval({ answers: ["deny", "once"] }, [send]));
  expect(id("mcp-approval-session-server")).toBeNull();
});

it("keeps every window that shows steps locked until its end was seen", async () => {
  seen.unread = true;
  const send = step({ id: "send", stepKind: "ssh", ssh: SSH });
  await approve(approval({}, [send]));
  for (const which of ["once", "session"]) {
    expect(answer(which).disabled).toBe(true);
    await click(answer(which));
  }
  expect(said).not.toHaveBeenCalled();
  expect(id("read-on")).not.toBeNull();
  await click(answer("deny"));
  expect(said).toHaveBeenCalledWith("deny");
  // 다른 툴의 승인은 전과 같다.
  await approve(approval({}, [{ kind: "text", label: "a", text: "b" }]));
  expect(answer("once").disabled).toBe(false);

  await resume(plan());
  expect(answer("resume").disabled).toBe(true);
  await click(answer("resume"));
  expect(host.of("flow.resume")).toEqual([]);
});

it("keeps a run and a question locked until the end was seen", async () => {
  seen.unread = true;
  await editor();
  const ask = {
    askId: "a1",
    hash: "ah",
    step: "send",
    stepName: "올리기",
    kind: "ssh" as const,
    message: null,
    items: [],
    command: null,
    ssh: SSH,
    expiresAt: Date.now() + 60_000,
  };
  await act(async () => host.status({ runId: "r1", state: "asking", ask }));
  await settle(80);
  expect(answer("go").disabled).toBe(true);
  await click(answer("go"));
  await act(async () => host.status({ runId: "r1", state: "done", ask: null }));
  await settle();
  await click(id("flow-run")!);
  // 뜬 직후의 잠금이 풀린 뒤에도 잠겨 있다.
  await vi.waitFor(() => expect(answer("run").dataset.locked).toBeUndefined(), 4000);
  expect(id("read-on")).not.toBeNull();
  expect(answer("run").disabled).toBe(true);
  await click(answer("run"));
  expect(host.of("flow.answer")).toEqual([]);
  expect(host.of("flow.run")).toEqual([]);
});

function Shown({ changes }: { changes: PlanChange[] }) {
  const T = useMcpStrings().approval;
  return <Changes changes={changes} T={T} phrases={{}} />;
}

it("leaves out no step of a long flow three levels deep, and numbers each under its caller", async () => {
  const changes: PlanChange[] = [];
  const add = (inside: string[], n: string, more: Partial<FlowStepChange> = {}) =>
    changes.push(step({ id: n, inside, ...more }));
  for (let a = 1; changes.length < 200; a++) {
    add([], `a${a}`, { stepKind: "flow", flow: "one" });
    add([`a${a}`], "b", { stepKind: "flow", flow: "two" });
    add([`a${a}`, "b"], "c", { stepKind: "flow", flow: "three" });
    add([`a${a}`, "b", "c"], "d", { stepKind: "ssh", ssh: SSH });
    add([`a${a}`, "b", "c"], "e", { stepKind: "query", writes: true });
  }
  await act(async () => root.render(ko(<Shown changes={changes} />)));
  const heads = all("flow-plan-step").map((s) => s.querySelector("h4")!.textContent!);
  expect(heads).toHaveLength(200);
  expect(heads.slice(-5).map((h) => /^[\d.]+/.exec(h)![0])).toEqual([
    "40.",
    "40.1.",
    "40.1.1.",
    "40.1.1.1.",
    "40.1.1.2.",
  ]);
  expect(all("flow-plan-ssh")).toHaveLength(40);
  expect(heads.filter((h) => h.includes("DB 쓰기"))).toHaveLength(40);
});

it("does not mix up steps with the same id inside and outside", async () => {
  const changes = [
    step({ id: "x", name: "바깥" }),
    step({ id: "c", name: "부르기", stepKind: "flow", flow: "in" }),
    step({ id: "x", name: "안쪽", inside: ["c"] }),
    step({ id: "y", name: "다음", inside: ["c"], show: ["${steps.x.text}"], stepKind: "confirm" }),
  ];
  expect([...stepNames(changes)]).toEqual([
    ["x", "바깥"],
    ["c", "부르기"],
    ["c/x", "안쪽"],
    ["c/y", "다음"],
  ]);
  expect([...stepNumbers(["x", "c", "c/x", "c/y", "z"]).values()]).toEqual([
    "1",
    "2",
    "2.1",
    "2.2",
    "3",
  ]);
  await act(async () => root.render(ko(<Shown changes={changes} />)));
  expect(all("flow-plan-step")[3]!.textContent).toContain("안쪽: 출력");
});

function Long({ epoch, height }: { epoch: number; height: number }) {
  const body = useRef<HTMLDivElement>(null);
  const reading = useReadToEnd(body, epoch);
  return (
    <div role="dialog">
      <div
        data-testid="scroller"
        style={{ overflowY: "auto" }}
        ref={(el) => {
          if (!el) return;
          Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
          Object.defineProperty(el, "scrollHeight", { configurable: true, value: height });
        }}
      >
        <div ref={body} />
      </div>
      <ReadOn reading={reading} />
      <button type="button" disabled={!reading.whole}>
        허용
      </button>
    </div>
  );
}

it("does not let a long content be allowed before its end was seen, again for new content", async () => {
  const show = (epoch: number, height: number) =>
    act(async () => root.render(ko(<Long {...{ epoch, height }} />)));
  await show(1, 100);
  expect(button("허용").disabled).toBe(false);
  expect(id("read-on")).toBeNull();
  await show(2, 1000);
  expect(button("허용").disabled).toBe(true);
  const scroller = id("scroller")!;
  const to = async (top: number) => {
    await act(async () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
    });
  };
  await to(500);
  expect(button("허용").disabled).toBe(true);
  await to(897);
  expect(button("허용").disabled).toBe(false);
  await to(0);
  expect(button("허용").disabled).toBe(false);
  await show(3, 1000);
  expect(button("허용").disabled).toBe(true);
  expect(button("아래 내용 보기")).toBeDefined();
});
