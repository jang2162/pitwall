// @vitest-environment happy-dom
// 흐름의 편집기 · 실행 확인 · 물음을 가짜 Host 로 본다. 그림(React Flow)은 가짜로 두고 그 약속(잇기 · 지우기 · 옮기기)만 부른다 — 진짜
// 그림은 flow-graph.test.tsx 와 세 웹뷰의 확인(docs/design/25-flow-plan.md)이 본다.

import { LocalizationProvider } from "@fluent/react";
import type { FlowAsk, Problem } from "@pitwall/rpc-client";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { forgetAnswer } from "../mcp/repeat-press";
import { act, endTest, it } from "../test-support/ended-test";
import { FakeFlowHost, REISSUE } from "./fake-flow-host";
import { FlowAsks } from "./flow-asks";
import { FlowDocument } from "./flow-document";
import type { FlowGraphProps } from "./flow-graph";
import { FlowHub, flowHubStore } from "./flow-hub";
import { closeFlow, flowFilesChanged, newFlowText } from "./open-flows";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const seen = vi.hoisted(() => ({
  graph: undefined as FlowGraphProps | undefined,
  notices: [] as { level: string; title: string; body?: string; action?: { run(): void } }[],
  unsaved: new Map<string, { save(): Promise<boolean> }>(),
}));
vi.mock("./flow-graph", () => ({
  default: (props: FlowGraphProps) => {
    seen.graph = props;
    return <div data-testid="graph" />;
  },
  arranged: () => ({ failed: { x: 0, y: 0 } }),
}));
vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));
vi.mock("../notifications/notifications", () => {
  const notify = (n: (typeof seen.notices)[number]) => seen.notices.push(n);
  return { useNotify: () => notify };
});
vi.mock("../editor/editor-workspace", () => {
  const workspace = {
    api: () => undefined,
    markUnsavedTab: (tab: { key: string; save(): Promise<boolean> }) => {
      seen.unsaved.set(tab.key, tab);
      return () => seen.unsaved.delete(tab.key);
    },
  };
  return { useEditorWorkspace: () => workspace };
});

let root: Root;
let host: FakeFlowHost;
let hub: FlowHub;
let stop: () => void;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  seen.graph = undefined;
  seen.notices = [];
  seen.unsaved.clear();
  forgetAnswer();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = new FakeFlowHost();
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(async () => {
  await endTest();
  act(() => root.unmount());
  stop();
  closeFlow("t");
  flowHubStore.setState({ hub: undefined });
  vi.restoreAllMocks();
});

const settle = (ms = 20) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));

/** 그린다. `armDelayMs` 는 물음 창의 허용이 잠겨 있는 시간이다. */
const draw = (flowId: string, armDelayMs: number) =>
  act(async () =>
    root.render(
      <StrictMode>
        <LocalizationProvider l10n={bundledLocalization("ko")}>
          <FlowDocument
            spec={{ kind: "flow", tabId: "t", flowId }}
            params={{ path: "db:flow:t" }}
            panelId="panel"
          />
          <FlowAsks hub={hub} armDelayMs={armDelayMs} />
        </LocalizationProvider>
      </StrictMode>,
    ),
  );

async function mount(flowId = "reissue", armDelayMs = 60) {
  hub = new FlowHub(host.client, "p1", undefined);
  stop = hub.start();
  hub.onFiles(flowFilesChanged);
  flowHubStore.setState({ hub });
  await draw(flowId, armDelayMs);
  await settle();
}

const q = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const id = (name: string) => q(`[data-testid="${name}"]`);
const button = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) =>
    // 필수 칸의 이름에는 표시가 붙는다.
    [label, `${label}*`, `${label} *`].includes(l.textContent?.trim() ?? ""),
  );
  const target = found?.htmlFor && document.getElementById(found.htmlFor);
  return (target || q(`[aria-label="${label}"]`)) as HTMLInputElement & HTMLSelectElement;
};
async function click(el: Element, init: MouseEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, ...init }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}
/** 앱의 부품이 듣는 대로 값을 넣는다. */
async function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
  await settle();
}
const select = (step: string | undefined) => act(async () => seen.graph!.onSelect!(step));
const file = () => JSON.parse(host.files.get("reissue")!) as typeof REISSUE & { steps: never[] };
const step = (name: string) =>
  (file().steps as Record<string, unknown>[]).find((s) => s.id === name)!;

it("edits a field, saves the file and says when it is not saved", async () => {
  await mount();
  expect(id("flow-problems")!.textContent).toBe("문제 없음");
  await select("failed");
  await type(field("이름"), "이번 달 실패");
  expect(document.body.textContent).toContain("저장하지 않음");
  expect(seen.unsaved.size).toBe(1);
  expect(step("failed").name).toBe("실패한 청구서");
  // 도는 것은 파일이다. 화면의 것과 다르면 실행하지 못한다.
  expect(id("flow-run")).toHaveProperty("disabled", true);
  await click(id("flow-save")!);
  expect(step("failed").name).toBe("이번 달 실패");
  expect(seen.unsaved.size).toBe(0);
  expect(id("flow-run")).toHaveProperty("disabled", false);
});

it("shows the list of steps instead of the drawing where the drawing would be cut off", async () => {
  type Seen = (entries: { contentRect: { width: number } }[]) => void;
  const watching = new Set<Seen>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private run: Seen) {}
      observe() {
        watching.add(this.run);
      }
      unobserve() {}
      disconnect() {
        watching.delete(this.run);
      }
    },
  );
  const resize = (width: number) =>
    [...watching].forEach((run) => run([{ contentRect: { width } }]));
  await mount();
  const drawn = () =>
    [...document.querySelectorAll("button")].some((b) => b.textContent === "자동 정렬");
  expect(drawn()).toBe(true);
  // 새 창으로 뺀 흐름의 폭.
  await act(async () => resize(620));
  expect(drawn()).toBe(false);
  await act(async () => resize(760));
  expect(drawn()).toBe(true);
  vi.unstubAllGlobals();
});

it("does not save or run when Enter is pressed in the form", async () => {
  await mount();
  await select("failed");
  const input = field("이름");
  await type(input, "가");
  for (const init of [
    { key: "Enter" },
    { key: "Enter", isComposing: true },
    { key: "Enter", keyCode: 229 },
  ])
    for (const kind of ["keydown", "keypress", "keyup"])
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent(kind, { bubbles: true, cancelable: true, ...init }));
      });
  await settle();
  expect(host.of("flow.save")).toEqual([]);
  expect(host.of("flow.run")).toEqual([]);
  expect(id("flow-run-confirm")).toBeNull();
});

it("keeps what is typed while earlier letters are still on their way", async () => {
  await mount();
  await select("failed");
  const input = field("이름");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    for (const text of ["ㄱ", "가", "각", "각도"]) {
      set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await settle();
  expect(input.value).toBe("각도");
  await click(id("flow-save")!);
  expect(step("failed").name).toBe("각도");
});

it("adds, connects and removes steps from the keyboard alone, without the graph", async () => {
  await mount();
  await select("render");
  await click(button("확인"));
  // 고른 단계 뒤에 이어지고, 새 단계의 양식이 열린다.
  expect(id("flow-form")!.dataset.step).toBe("confirm");
  await type(field("메시지"), "계속할까요?");
  await select("mark");
  const boxes = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-testid="flow-form"] input[type="checkbox"]',
    ),
  ];
  const box = boxes.find((b) => b.closest("label")?.textContent === "확인")!;
  await act(async () => box.click());
  await settle();
  await click(id("flow-save")!);
  expect(step("confirm")).toMatchObject({ needs: ["render"], message: "계속할까요?" });
  expect(step("mark").needs).toEqual(["render", "confirm"]);
});

it("asks what to pass when two steps are connected, and never puts it in the SQL", async () => {
  await mount();
  await act(async () => seen.graph!.onConnect!("failed", "mark"));
  const pick = id("flow-pick")!;
  expect(pick.textContent).toContain("‘상태 바꾸기’에 넘길 값");
  await type(field("넣을 곳"), "2");
  await click(button("연결", pick));
  await click(id("flow-save")!);
  expect(step("mark")).toMatchObject({
    needs: ["render", "failed"],
    sql: "update invoices set path = :path where id = :id",
    params: { id: "${steps.failed.rows}" },
  });
});

it("moves a step without changing the flow file", async () => {
  await mount();
  const before = host.files.get("reissue");
  await act(async () => seen.graph!.onPlaces!({ mark: { x: 5, y: 6 } }));
  await settle();
  expect(host.layouts.get("reissue")).toEqual({ mark: { x: 5, y: 6 } });
  expect(host.files.get("reissue")).toBe(before);
  expect(host.of("flow.save")).toEqual([]);
  expect(id("flow-save")).toHaveProperty("disabled", true);
});

it("undoes a removed step", async () => {
  await mount();
  await act(async () => seen.graph!.onRemove!(["render"], []));
  await settle();
  expect(seen.graph!.steps.map((s) => s.id)).toEqual(["failed", "mark"]);
  await click(q('[aria-label="실행 취소"]')!);
  expect(seen.graph!.steps.map((s) => s.id)).toEqual(["failed", "render", "mark"]);
  expect(id("flow-save")).toHaveProperty("disabled", true);
});

it("keeps unsaved edits when the file changes elsewhere, and lets the person choose", async () => {
  await mount();
  await select("failed");
  await type(field("이름"), "내 이름");
  host.files.set("reissue", JSON.stringify({ ...REISSUE, name: "밖에서" }));
  await act(async () => host.emit("fs.changed", { paths: ["/p/.pitwall/flow/reissue.toml"] }));
  await settle();
  expect(document.body.textContent).toContain("파일이 다른 곳에서 바뀌었습니다");
  expect(field("이름").value).toBe("내 이름");
  expect(id("flow-save")).toHaveProperty("disabled", true);
  await click(button("파일 내용으로 바꾸기"));
  expect(field("이름").value).toBe("실패한 청구서");
  expect(seen.unsaved.size).toBe(0);
});

it("opens a file it does not understand for reading only", async () => {
  host.editable = false;
  await mount();
  expect(document.body.textContent).toContain("이 버전이 모르는 항목이 있어 편집할 수 없습니다");
  await select("failed");
  expect(field("이름").disabled).toBe(true);
  expect(seen.graph!.still).toBe(true);
  expect(button("쿼리").disabled).toBe(true);
});

it("puts a problem under its field and keeps the flow from being saved or run", async () => {
  const problem: Problem = {
    blocks: true,
    step: "mark",
    field: "batch",
    message: "host text",
    code: "notBefore",
    names: ["render"],
  };
  host.problems = (f) => (f.name === "청구서" ? [] : [problem]);
  await mount();
  await select(undefined);
  await type(field("이름"), "x");
  expect(id("flow-problems")!.textContent).toBe("문제 1개");
  expect(id("flow-save")).toHaveProperty("disabled", true);
  expect(id("flow-run")).toHaveProperty("disabled", true);
  await select("mark");
  expect(id("flow-form")!.textContent).toContain(
    "앞 단계가 아닌 ‘PDF 만들기’의 값은 쓸 수 없습니다",
  );
  // 칸 아래에 한 번만 말한다.
  expect(id("flow-form-problem")).toBeNull();
});

it("does not run a saved flow that has a problem", async () => {
  host.problems = () => [
    { blocks: true, step: null, field: null, message: "m", code: "circle", names: [] },
  ];
  await mount();
  expect(document.body.textContent).not.toContain("저장하지 않음");
  expect(id("flow-run")).toHaveProperty("disabled", true);
});

it("starts a new flow without a file until it is saved", async () => {
  newFlowText("t", "새것");
  host.files.clear();
  // 가짜 Host 의 글은 JSON 이다.
  const edit = host.client.call;
  host.client.call = (async (m: string, p: Record<string, unknown>) =>
    edit(
      m as never,
      (m === "flow.edit" && String(p.text).startsWith("schema")
        ? { ...p, text: '{"schema":1,"name":"새것"}' }
        : p) as never,
    )) as never;
  await mount("made");
  expect(field("이름").value).toBe("새것");
  expect(host.files.size).toBe(0);
  expect(seen.unsaved.size).toBe(1);
  await click(id("flow-save")!);
  expect(host.files.has("made")).toBe(true);
});

// ── 실행 확인 ──

async function openRun() {
  await mount();
  await click(id("flow-run")!);
}
const run = () => q<HTMLButtonElement>('[data-answer="run"]')!;
const armed = () => settle(1100);

it("shows what will run for the typed inputs and sends the hash that was shown", async () => {
  await openRun();
  // 필수 입력이 비어 있으면 아직 아무것도 묻지 않는다.
  expect(host.of("flow.plan")).toEqual([]);
  expect(document.activeElement).toBe(q('[data-answer="cancel"]'));
  expect(run().disabled).toBe(true);
  await type(field("대상 달"), "2026-12");
  await settle(350);
  expect(host.of("flow.plan").at(-1)).toMatchObject({ inputs: { month: "2026-12" } });
  // 내용이 막 보였다. 읽기 전의 누름은 받지 않는다.
  expect(run().disabled).toBe(true);
  expect(run().dataset.locked).toBe("true");
  await click(run());
  expect(host.of("flow.run")).toEqual([]);
  await armed();
  await click(run(), { detail: 1 });
  expect(host.of("flow.run")).toEqual([
    expect.objectContaining({ confirmed: "h1", inputs: { month: "2026-12" } }),
  ]);
  expect(id("flow-run-confirm")).toBeNull();
}, 10_000);

it("starts one run however often it is pressed before the window is drawn again", async () => {
  await mount();
  await click(id("flow-run")!);
  await type(field("대상 달"), "2026-12");
  await settle(1500);
  const run = q<HTMLButtonElement>('[data-answer="run"]')!;
  expect(run.disabled).toBe(false);
  await act(async () => {
    for (let i = 0; i < 3; i++) {
      run.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      run.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: i + 1 }));
    }
  });
  await settle();
  expect(host.of("flow.run")).toHaveLength(1);
});

it("cannot run while the shown content belongs to other inputs", async () => {
  await openRun();
  await type(field("대상 달"), "2026-12");
  await settle(350);
  await armed();
  expect(run().disabled).toBe(false);
  await type(field("대상 달"), "2026-11");
  expect(run().disabled).toBe(true);
  await click(run());
  expect(host.of("flow.run")).toEqual([]);
}, 10_000);

it("shows the new content and locks again when it changed after it was shown", async () => {
  await openRun();
  await type(field("대상 달"), "2026-12");
  await settle(350);
  await armed();
  host.plan = { ...host.plan, hash: "h2" };
  await click(run(), { detail: 1 });
  expect(host.statuses.size).toBe(0);
  expect(id("flow-plan-changed")).not.toBeNull();
  expect(run().disabled).toBe(true);
  await armed();
  await click(run(), { detail: 1 });
  expect(host.of("flow.run").map((p) => p.confirmed)).toEqual(["h1", "h2"]);
}, 10_000);

it("wants the connection's name before a destructive write to production", async () => {
  host.plan = { ...host.plan, typeNames: ["prod-pg"] };
  await openRun();
  await type(field("대상 달"), "2026-12");
  await settle(350);
  await armed();
  expect(run().disabled).toBe(true);
  await type(q<HTMLInputElement>('[data-testid="flow-confirm-name"]')! as never, "prod-pg");
  await armed();
  await click(run(), { detail: 1 });
  expect(host.of("flow.run").at(-1)).toMatchObject({ typed: ["prod-pg"] });
}, 10_000);

it("stays locked while the window is behind another one", async () => {
  await openRun();
  await type(field("대상 달"), "2026-12");
  await settle(350);
  vi.mocked(document.hasFocus).mockReturnValue(false);
  await act(async () => window.dispatchEvent(new Event("blur")));
  await armed();
  expect(run().disabled).toBe(true);
}, 10_000);

// ── 물음과 결과 ──

const ASK: FlowAsk = {
  askId: "a1",
  hash: "ah",
  step: "render",
  stepName: "PDF 만들기",
  kind: "confirm",
  message: "계속할까요?",
  items: [{ label: "${steps.render.json.files}", text: "out/17.pdf\u202e" }],
  command: null,
  expiresAt: Date.now() + 60_000,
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

it("asks over the window, starts on the stopping side and answers with the shown hash", async () => {
  // 잠긴 것을 보는 동안 풀리지 않게 길게 둔다. 짧으면 느린 러너에서 보기 전에 풀린다.
  await mount("reissue", 60_000);
  const steps = [report("render", { name: "PDF 만들기" })];
  await act(async () => host.status({ runId: "r1", state: "asking", ask: ASK, steps }));
  await settle();
  const dialog = id("flow-ask")!;
  // 값의 자리는 파일에 적힌 글이 아니라 실행 확인 창과 같은 말로 보인다.
  expect(id("flow-ask-label")!.textContent).toBe("PDF 만들기: JSON의 files");
  expect(document.activeElement).toBe(q('[data-answer="stop"]'));
  expect(dialog.textContent).toContain("out/17.pdf⟨U+202E⟩");
  const go = q<HTMLButtonElement>('[data-answer="go"]')!;
  expect(go.disabled).toBe(true);
  await click(go);
  expect(host.of("flow.answer")).toEqual([]);
  await draw("reissue", 60);
  await vi.waitFor(() => expect(go.disabled).toBe(false), 5000);
  host.answer = () => host.status({ runId: "r1", state: "running", ask: null });
  await click(go, { detail: 1 });
  expect(host.of("flow.answer")).toEqual([
    { projectId: "p1", runId: "r1", askId: "a1", hash: "ah", allow: true },
  ]);
  expect(id("flow-ask")).toBeNull();
  expect(seen.notices).toEqual([]);
});

it("closes and says so when the flow changes or ends while it is asking", async () => {
  await mount();
  await act(async () => host.status({ runId: "r1", state: "asking", ask: ASK }));
  await settle();
  await act(async () => host.status({ runId: "r1", state: "failed", ask: null }));
  await settle();
  expect(id("flow-ask")).toBeNull();
  expect(seen.notices.map((n) => n.title)).toContain("흐름이 바뀌거나 끝나 확인 창을 닫았습니다");
  expect(host.of("flow.answer")).toEqual([]);
});

it("keeps the question when the dialog is dismissed and opens it again", async () => {
  await mount();
  await act(async () => host.status({ runId: "r1", state: "asking", ask: ASK }));
  await settle();
  await act(async () => {
    id("flow-ask")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  await settle();
  expect(id("flow-ask")).toBeNull();
  expect(host.of("flow.answer")).toEqual([]);
  await act(async () => seen.notices.at(-1)!.action!.run());
  await settle();
  expect(id("flow-ask")).not.toBeNull();
});

it("says why a step failed in the app's language, with the original words below", async () => {
  await mount();
  const show = async (over: object) => {
    await act(async () =>
      host.status({
        runId: "r1",
        state: "failed",
        steps: [report("failed", { state: "failed", ...over })],
      }),
    );
    await settle();
  };
  await show({
    error: "expected 1 changed rows, but got 4; nothing was changed",
    reason: "rowsDiffer",
    rowsDiffer: { item: 2, expected: 1, got: 4 },
  });
  await click(button("실행 보기"));
  const result = () => id("flow-result")!;
  expect(result().textContent).toContain("2번째 항목: 1행이 바뀌어야 하는데 4행이 바뀌어");
  expect(result().textContent).not.toContain("expected 1");
  await show({
    error: "the command ended with exit code 3\nno such month",
    reason: "exited",
    exitCode: 3,
    detail: "no such month",
  });
  expect(result().textContent).toContain("명령이 실패했습니다(종료 코드 3).");
  expect(id("flow-result-said")!.textContent).toBe("no such month");
  await show({ error: "FATAL: no pg_hba.conf entry", reason: "connection", detail: "FATAL: x" });
  expect(result().textContent).toContain("DB에 연결하지 못했습니다.");
  expect(id("flow-result-said")!.textContent).toBe("FATAL: x");
  // 갈래를 모르는 오류(DB 의 문장 오류 등)는 원문 그대로다.
  await show({ error: 'relation "invoice" does not exist' });
  expect(id("flow-result-said")!.textContent).toBe('relation "invoice" does not exist');
  expect(id("flow-result-said")!.getAttribute("role")).toBe("alert");
});

it("shows results as plain text and keeps them out of storage and logs", async () => {
  const logged = ["log", "info", "warn", "error", "debug"].map((k) =>
    vi.spyOn(console, k as "log").mockImplementation(() => {}),
  );
  const secret = '<a href="https://x.example">고객 김</a>\u200b';
  host.results.set("failed", { rows: [{ id: 17, name: secret }], text: null, cut: true });
  await mount();
  await act(async () =>
    host.status({ runId: "r1", state: "done", steps: [report("failed", { rowCount: 1 })] }),
  );
  await settle();
  await click(button("실행 보기"));
  const result = id("flow-result")!;
  expect(result.textContent).toContain('<a href="https://x.example">고객 김</a>⟨U+200B⟩');
  expect(result.querySelector("a")).toBeNull();
  expect(result.textContent).toContain("앞부분만 표시합니다");
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("고객 김");
  expect(JSON.stringify(logged.map((l) => l.mock.calls))).not.toContain("고객 김");
  expect(JSON.stringify(hub.store.getState())).not.toContain("고객 김");

  // 명령의 출력도 같다.
  host.results.set("render", { rows: null, text: `${secret}\u202e`, cut: false });
  await act(async () =>
    host.status({
      runId: "r1",
      state: "done",
      steps: [report("failed", { rowCount: 1 }), report("render", { exitCode: 0 })],
    }),
  );
  await select("render");
  await settle();
  const output = id("flow-result")!;
  expect(output.textContent).toContain('<a href="https://x.example">고객 김</a>⟨U+200B⟩⟨U+202E⟩');
  expect(output.querySelector("a")).toBeNull();
});

it("shows a step of a later version as one it does not know, and changes nothing", async () => {
  const later = structuredClone(REISSUE) as { steps: Record<string, unknown>[] };
  later.steps.push(
    { id: "up", type: "http", name: "서버 확인", url: "https://x.example" },
    { id: "in", type: "loop", name: "되풀이", over: "x", needs: ["up"] },
  );
  const text = JSON.stringify(later);
  host.files.set("reissue", text);
  host.editable = false;
  await mount();
  expect(document.body.textContent).toContain("이 버전이 모르는 항목");
  expect(seen.graph!.steps.map((s) => s.id)).toEqual(["failed", "render", "mark", "up", "in"]);
  expect(seen.graph!.still).toBe(true);
  // 모르는 단계를 「확인」 으로 그리면 사람이 묻는 단계로 읽는다.
  for (const name of ["up", "in"])
    expect(seen.graph!.steps.find((s) => s.id === name)!.kind).toBe("unknown");
  await act(async () => seen.graph!.onSelect!("up"));
  expect(id("flow-form")!.querySelector("h2")!.textContent).toBe("알 수 없는 단계");
  expect(id("flow-save")).toHaveProperty("disabled", true);
  expect(host.files.get("reissue")).toBe(text);
  expect(host.of("flow.save")).toEqual([]);
});
