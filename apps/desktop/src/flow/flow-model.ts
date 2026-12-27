// 흐름의 글을 JSON 으로 읽은 것(`FlowDraft.model`)에서 화면이 쓰는 것을 뽑는다. 칸의 이름은 파일과 같다(crates/pw-flow/src/file.rs).
// 검사는 여기서 하지 않는다 — 정본은 Host(`problems`)다. 여기의 것은 고를 수 있는 값의 목록과, 그림에서 이은 선이 만드는 고침이다.

import type { FlowEdit, JsonValue } from "@pitwall/rpc-client";

export type StepKind = "query" | "command" | "ssh" | "flow" | "confirm";
/** `unknown`: 뒤 판이 더한 종류. 그런 파일은 고치지도 돌리지도 못한다. */
export type ShownKind = StepKind | "unknown";
export const STEP_KINDS: readonly StepKind[] = ["query", "command", "ssh", "flow", "confirm"];

export interface StepModel {
  id: string;
  kind: ShownKind;
  /** 사람이 보는 이름(없으면 id). */
  title: string;
  needs: string[];
  /** DB 를 바꾸는 쿼리이거나 그런 흐름을 부른다. */
  writes: boolean;
  /** 파일에 적힌 칸 그대로. */
  raw: Record<string, JsonValue>;
  /** `flow` 단계가 부르는 흐름([`withCalls`]). 모르는 흐름이면 없다. */
  called?: CalledFlow;
}

/** 다른 흐름이 부를 수 있는 흐름. */
export interface CalledFlow {
  id: string;
  name: string;
  steps: number;
  /** DB 를 바꾸는 단계가 있다(그 흐름이 부르는 흐름까지). */
  writes: boolean;
  inputs: { id: string; label: string; type: InputModel["type"]; required: boolean }[];
  /** `[outputs]` 의 이름. */
  outputs: string[];
}

export interface InputModel {
  id: string;
  label: string;
  type: "string" | "integer" | "number" | "boolean";
  required: boolean;
  default: JsonValue | undefined;
}

export interface FlowModel {
  name: string;
  description: string;
  inputs: InputModel[];
  steps: StepModel[];
}

type Raw = Record<string, JsonValue>;
const isTable = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
export const textOf = (v: JsonValue | undefined): string => (typeof v === "string" ? v : "");
export const listOf = (v: JsonValue | undefined): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
export const tableOf = (v: JsonValue | undefined): Raw => (isTable(v) ? v : {});

export function readFlow(model: JsonValue | null): FlowModel | undefined {
  if (!isTable(model)) return undefined;
  const steps = (Array.isArray(model.steps) ? model.steps : []).filter(isTable).map((raw) => {
    const id = textOf(raw.id);
    const kind: ShownKind = STEP_KINDS.find((k) => k === raw.type) ?? "unknown";
    return {
      id,
      kind,
      title: textOf(raw.name) || id,
      needs: listOf(raw.needs),
      writes: kind === "query" && raw.access === "write",
      raw,
    };
  });
  const inputs = Object.entries(tableOf(model.inputs)).map(([id, value]): InputModel => {
    const raw = tableOf(value);
    return {
      id,
      label: textOf(raw.label) || id,
      type: (["integer", "number", "boolean"] as const).find((t) => t === raw.type) ?? "string",
      required: raw.required === true,
      default: raw.default,
    };
  });
  return { name: textOf(model.name), description: textOf(model.description), inputs, steps };
}

/** 직접 적은 글을 입력의 형식으로. 형식에 맞지 않으면 적은 그대로 두고 검사가 말하게 한다. */
export function inputLiteral(type: InputModel["type"], text: string): JsonValue {
  if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
  if (type === "number" && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (type === "integer" && /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)))
    return Number(text);
  return text;
}

/** 부르는 흐름을 단계에 잇는다. */
export function withCalls(flow: FlowModel, flows: readonly CalledFlow[]): FlowModel {
  if (!flow.steps.some((s) => s.kind === "flow")) return flow;
  const steps = flow.steps.map((s) => {
    const called = s.kind === "flow" ? flows.find((f) => f.id === s.raw.flow) : undefined;
    return called ? { ...s, called, writes: called.writes } : s;
  });
  return { ...flow, steps };
}

/** DB 를 바꾸는 흐름의 id. 부르는 흐름을 따라간다. */
export function writingFlows(
  flows: readonly { id: string; writes: boolean; calls?: readonly string[] }[],
): Set<string> {
  const found = new Set(flows.filter((f) => f.writes).map((f) => f.id));
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const f of flows) if (f.calls?.some((c) => found.has(c))) found.add(f.id);
  }
  return found;
}

/** 이 단계보다 먼저 끝나는 단계(곧바로 앞이 아닌 것까지). */
export function upstream(steps: readonly StepModel[], id: string): Set<string> {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const queue = [...(byId.get(id)?.needs ?? [])];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...(byId.get(next)?.needs ?? []));
  }
  return seen;
}

/** `from` 뒤에 `to` 를 이으면 되돌아오는가. */
export const wouldCircle = (steps: readonly StepModel[], from: string, to: string): boolean =>
  from === to || upstream(steps, from).has(to);

/** `${…}` 하나로만 된 글이 가리키는 자리. 글이 섞였거나 자리가 아니면 없다. */
export function placeIn(text: string): string | undefined {
  return /^\$\{([^{}]+)\}$/.exec(text)?.[1];
}

/** 고를 수 있는 값. `say` 는 화면이 말로 바꾼다. */
export type ValueSay =
  | { kind: "input"; name: string }
  | { kind: "rows" | "count" | "text" | "json"; step: string }
  | { kind: "field"; step: string; field: string }
  | { kind: "output"; step: string; field: string }
  | { kind: "item" }
  | { kind: "itemField"; field: string };
export interface ValueOption {
  /** 파일에 적히는 글(`${steps.failed.rows}`). */
  text: string;
  say: ValueSay;
  /** 목록이다(`batch` 에 쓸 수 있다). */
  list: boolean;
}

const ref = (path: string) => `\${${path}}`;

/** 흐름의 다른 자리에 이미 적힌, 이 단계의 JSON 칸 이름. Host 는 돌려 보기 전에 모양을 모르므로 적힌 것에서 고르게 한다. */
function jsonFields(flow: FlowModel, step: string): string[] {
  const found = new Set<string>();
  const pattern = /\$\{steps\.([A-Za-z0-9_-]+)\.json\.([^{}]+)\}/g;
  for (const [, id, field] of JSON.stringify(flow.steps.map((s) => s.raw)).matchAll(pattern))
    if (id === step && field) found.add(field);
  return [...found];
}

/** 이 단계의 칸에 넣을 수 있는 값. 앞에서 끝나는 단계와 입력값뿐이다. */
export function valueOptions(
  flow: FlowModel,
  id: string,
  item?: { fields: readonly string[] },
): ValueOption[] {
  const before = upstream(flow.steps, id);
  return [
    ...(item
      ? [
          ...item.fields.map((field) => ({
            text: ref(`item.${field}`),
            say: { kind: "itemField" as const, field },
            list: false,
          })),
          { text: ref("item"), say: { kind: "item" as const }, list: false },
        ]
      : []),
    ...flow.inputs.map((i) => ({
      text: ref(`inputs.${i.id}`),
      say: { kind: "input" as const, name: i.label },
      list: false,
    })),
    ...flow.steps.filter((s) => before.has(s.id)).flatMap((s) => valuesOf(flow, s)),
  ];
}

/** 단계 하나가 주는 값. */
export function valuesOf(flow: FlowModel, step: StepModel): ValueOption[] {
  const at = `steps.${step.id}`;
  if (step.kind === "query")
    return [
      { text: ref(`${at}.rows`), say: { kind: "rows", step: step.title }, list: true },
      { text: ref(`${at}.row_count`), say: { kind: "count", step: step.title }, list: false },
    ];
  if (step.kind === "flow")
    return (step.called?.outputs ?? []).map((field) => ({
      text: ref(`${at}.outputs.${field}`),
      say: { kind: "output" as const, step: step.title, field },
      // 무엇이 나오는지는 돌려 보아야 안다.
      list: true,
    }));
  if ((step.kind !== "command" && step.kind !== "ssh") || step.raw.output === "none") return [];
  if (step.raw.output !== "json")
    return [{ text: ref(`${at}.text`), say: { kind: "text", step: step.title }, list: false }];
  return [
    ...jsonFields(flow, step.id).map((field) => ({
      text: ref(`${at}.json.${field}`),
      say: { kind: "field" as const, step: step.title, field },
      list: true,
    })),
    { text: ref(`${at}.json`), say: { kind: "json", step: step.title }, list: true },
  ];
}

/** SQL 글의 `:이름`(차례대로, 겹치지 않게). 화면에 칸을 미리 내는 데만 쓴다 — 빠지거나 남은 이름은 Host 의 검사가 말한다. */
export function sqlNames(sql: string): string[] {
  const names = new Set<string>();
  // 글자 · 이름 · 주석 · `::` 는 건너뛴다.
  const pattern =
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|::|:([A-Za-z_][A-Za-z0-9_]*)/g;
  for (const [, name] of sql.matchAll(pattern)) if (name) names.add(name);
  return [...names];
}

/** 이은 선이 값을 넣을 자리. */
export type ConnectSlot =
  | { kind: "order" }
  | { kind: "stdin" }
  | { kind: "arg" }
  | { kind: "batch" }
  | { kind: "show" }
  | { kind: "param"; name: string }
  | { kind: "input"; id: string; name: string };

export function connectSlots(to: StepModel, value: ValueOption | undefined): ConnectSlot[] {
  if (!value) return [{ kind: "order" }];
  if (to.kind === "command")
    return to.raw.run !== undefined ? [{ kind: "stdin" }] : [{ kind: "stdin" }, { kind: "arg" }];
  if (to.kind === "ssh") return to.raw.run === undefined ? [{ kind: "arg" }] : [];
  if (to.kind === "flow")
    return (to.called?.inputs ?? []).map((i) => ({ kind: "input", id: i.id, name: i.label }));
  if (to.kind === "confirm") return [{ kind: "show" }];
  const params = sqlNames(textOf(to.raw.sql)).map((name) => ({ kind: "param" as const, name }));
  return [...(value.list ? [{ kind: "batch" as const }] : []), ...params];
}

/** 선 하나와 그 값. */
export function connectEdits(
  from: string,
  to: StepModel,
  value: ValueOption | undefined,
  slot: ConnectSlot,
): FlowEdit[] {
  const set = (path: string[], v: JsonValue): FlowEdit => ({
    op: "set",
    step: to.id,
    path,
    value: v,
  });
  const edits = to.needs.includes(from) ? [] : [set(["needs"], [...to.needs, from])];
  if (!value) return edits;
  switch (slot.kind) {
    case "stdin":
    case "batch":
      return [...edits, set([slot.kind], value.text)];
    case "arg":
      return [...edits, set(["args"], [...listOf(to.raw.args), value.text])];
    case "show":
      return [...edits, set(["show"], [...listOf(to.raw.show), value.text])];
    case "param":
      return [...edits, set(["params", slot.name], value.text)];
    case "input":
      return [...edits, set(["inputs", slot.id], value.text)];
    case "order":
      return edits;
  }
}

/** 선을 끊는다. 그 단계에서 오던 값은 남아 문제로 보인다 — 조용히 지우면 무엇을 받던 칸인지 알 수 없다. */
export function disconnectEdits(from: string, to: StepModel): FlowEdit[] {
  const needs = to.needs.filter((n) => n !== from);
  return [{ op: "set", step: to.id, path: ["needs"], value: needs.length > 0 ? needs : null }];
}

/** 겹치지 않는 새 단계 id. */
export function newStepId(steps: readonly StepModel[], base: string): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z_]+|-+$/g, "");
  const stem = (clean || "step").slice(0, 56);
  const taken = new Set(steps.map((s) => s.id));
  for (let n = 1; ; n++) {
    const id = n === 1 ? stem : `${stem}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** 새 단계의 칸. 비어 있는 것은 검사가 무엇을 채울지 말한다. */
export function newStep(
  flow: FlowModel,
  what:
    | { kind: StepKind; connection?: string; message?: string }
    | { kind: "saved"; query: string; name: string; connection?: string }
    | { kind: "config"; config: string; name: string }
    | { kind: "call"; flow: string; name: string },
  name: string,
): Raw & { id: string } {
  const id = newStepId(
    flow.steps,
    what.kind === "saved"
      ? what.query
      : what.kind === "config"
        ? what.config
        : what.kind === "call"
          ? what.flow
          : what.kind,
  );
  switch (what.kind) {
    case "saved":
      return { id, type: "query", name, connection: what.connection ?? "", query: what.query };
    case "config":
      return { id, type: "command", name, run: what.config };
    case "query":
      return { id, type: "query", name, connection: what.connection ?? "", sql: "" };
    case "command":
      return { id, type: "command", name, program: "" };
    case "ssh":
      return { id, type: "ssh", name, host: "", script: "" };
    case "flow":
      return { id, type: "flow", name, flow: "" };
    case "call":
      return { id, type: "flow", name, flow: what.flow };
    case "confirm":
      return { id, type: "confirm", name, message: what.message ?? "" };
  }
}
