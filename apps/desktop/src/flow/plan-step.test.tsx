// @vitest-environment happy-dom
// 흐름을 돌리기 전에 보이는 것. SQL 글 하나만 보고는 몇 번 도는지 알 수 없으므로, 무엇의 항목마다 · 무엇이 들어가 · 몇 행이 바뀌는지를 말해야 한다.

import { LocalizationProvider } from "@fluent/react";
import type { FlowStepChange, PlanChange } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { FlowStepView, stepNames } from "./plan-step";

vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(() => act(() => root.unmount()));

const step = (over: Partial<FlowStepChange>): FlowStepChange => ({
  id: "mark",
  name: "상태 바꾸기",
  stepKind: "query",
  writes: true,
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
const change = (over: Partial<FlowStepChange>): PlanChange => ({ kind: "flowStep", ...step(over) });
const RENDER = change({ id: "render", name: "PDF 만들기", stepKind: "command", writes: false });

function show(over: Partial<FlowStepChange>, locale = "ko") {
  const one = step(over);
  const steps = stepNames([RENDER, { kind: "flowStep", ...one }]);
  act(() =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization(locale)}>
        <FlowStepView change={one} steps={steps} />
      </LocalizationProvider>,
    ),
  );
  const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;
  return { text, all: () => document.body.textContent ?? "" };
}

it("says what each run goes over, what goes in and how many rows change", () => {
  const { text } = show({
    batch: "${steps.render.json.files}",
    params: [{ name: "path", value: "${item.path}" }],
    expectRows: 1,
  });
  expect(text("flow-plan-batch")).toBe("PDF 만들기: JSON의 files 항목마다 한 번씩 실행합니다.");
  expect(text("flow-plan-param-name")).toBe(":path");
  expect(text("flow-plan-param")).toBe("항목: path");
  expect(text("flow-plan-expect")).toContain("항목마다 1행이 바뀌어야 합니다");
});

it("says so when the number of changed rows is not set", () => {
  const { text } = show({});
  expect(text("flow-plan-expect")).toBe(
    "바뀔 행 수를 정하지 않았습니다. 몇 행이 바뀌어도 저장됩니다.",
  );
  expect(show({}, "en").text("flow-plan-expect")).toContain("No expected row count is set");
  expect(show({ writes: false }).text("flow-plan-expect")).toBeUndefined();
});

it("reveals characters that hide or start a new line, in every place", () => {
  const bad = "a\u202e\nb";
  const { all } = show({
    name: bad,
    when: `${bad} > 0`,
    batch: bad,
    params: [{ name: bad, value: bad }],
    show: [bad],
  });
  expect(all()).not.toContain("\u202e");
  expect(all().match(/⟨U\+202E⟩⟨U\+A⟩|⟨U\+202E⟩⟨U\+000A⟩/g)).toHaveLength(6);
});

it("shows every argument on its own and does not shorten the command", () => {
  const long = "x".repeat(30_000);
  const { text } = show({
    writes: false,
    stepKind: "command",
    command: {
      program: "uv",
      args: ["run me", long],
      folder: "/p",
      profile: null,
      env: [],
      envFiles: [],
      runs: null,
      stdin: null,
      mayDownload: false,
      secretLooking: true,
    },
  });
  const args = [...document.querySelectorAll('[data-testid="flow-plan-arg"]')];
  expect(args.map((a) => a.textContent)).toEqual(["run me", long]);
  expect(text("flow-plan-command")).toContain("비밀 값으로 보이는 글");
});

it("tells apart two steps with the same name", () => {
  const names = stepNames([change({ id: "a", name: "같음" }), change({ id: "b", name: "같음" })]);
  expect([...names.values()]).toEqual(["같음 (a)", "같음 (b)"]);
});
