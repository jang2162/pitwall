// 흐름 화면 시험의 가짜 Host. `flow.edit` 는 칸의 고침을 JSON 모델에 그대로 적용한다 — 글을 고치는 규칙은 Host 의 시험이 본다
// (crates/pw-flow/src/edit.rs).

import {
  ERROR_CODE,
  type FlowConfirm,
  type FlowEdit,
  type FlowResumePlan,
  type FlowStatus,
  type FlowStepResult,
  type JsonValue,
  type Problem,
  RpcCallError,
  type RunInfo,
} from "@pitwall/rpc-client";

import type { HubClient } from "./flow-hub";

type Table = Record<string, JsonValue>;

export const REISSUE: Table = {
  schema: 1,
  name: "청구서",
  inputs: { month: { type: "string", label: "대상 달", required: true } },
  steps: [
    {
      id: "failed",
      type: "query",
      name: "실패한 청구서",
      connection: "pg",
      sql: "select id from invoices where month = :month",
      params: { month: "${inputs.month}" },
    },
    {
      id: "render",
      type: "command",
      name: "PDF 만들기",
      needs: ["failed"],
      program: "uv",
      args: ["run", "render.py"],
      stdin: "${steps.failed.rows}",
      output: "json",
    },
    {
      id: "mark",
      type: "query",
      name: "상태 바꾸기",
      needs: ["render"],
      connection: "pg",
      access: "write",
      sql: "update invoices set path = :path where id = :id",
      batch: "${steps.render.json.files}",
      params: { id: "${item.id}", path: "${item.path}" },
      expect_rows: 1,
    },
  ],
};

const refused = (code: number, data: JsonValue = null) =>
  new RpcCallError({ code, message: "refused", data });

function put(table: Table, path: readonly string[], value: JsonValue) {
  const [key, ...rest] = path as [string, ...string[]];
  if (rest.length > 0) {
    const inner = { ...(table[key] as Table | undefined) };
    put(inner, rest, value);
    if (Object.keys(inner).length > 0) table[key] = inner;
    else delete table[key];
  } else if (value === null) delete table[key];
  else table[key] = value;
}

export function applyEdits(text: string, edits: readonly FlowEdit[]): string {
  const flow = JSON.parse(text) as Table & { steps?: Table[] };
  flow.steps ??= [];
  for (const e of edits) {
    if (e.op === "addStep") flow.steps.push(e.step as Table);
    else if (e.op === "removeStep") {
      flow.steps = flow.steps.filter((s) => s.id !== e.id);
      for (const s of flow.steps) {
        const needs = ((s.needs as string[] | undefined) ?? []).filter((n) => n !== e.id);
        if (needs.length > 0) s.needs = needs;
        else delete s.needs;
      }
    } else put(e.step ? flow.steps.find((s) => s.id === e.step)! : flow, e.path, e.value);
  }
  return JSON.stringify(flow);
}

export class FakeFlowHost {
  files = new Map<string, string>([["reissue", JSON.stringify(REISSUE)]]);
  layouts = new Map<string, JsonValue>();
  calls: { method: string; params: Table }[] = [];
  problems: (flow: Table) => Problem[] = () => [];
  trusted = true;
  editable = true;
  /** `flow.plan` · `flow.run` 이 보일 것. */
  plan: FlowConfirm = {
    hash: "h1",
    name: "청구서",
    writes: true,
    production: false,
    everyTime: true,
    typeNames: [],
    changes: [],
    known: false,
  };
  /** `flow.resumePlan` 의 답. */
  resume: FlowResumePlan | undefined;
  statuses = new Map<string, FlowStatus>();
  results = new Map<string, FlowStepResult>();
  runs: Partial<RunInfo>[] = [];
  answer: () => void = () => {};
  private readonly listeners = new Set<{
    topics: readonly string[];
    on(e: { topic: string; payload: JsonValue }): void;
  }>();

  readonly client = {
    call: async (method: string, params: Table) => {
      this.calls.push({ method, params });
      return structuredClone(this.reply(method, params)) as never;
    },
    subscribe: async (
      { topics }: { topics: readonly string[] },
      on: (e: { topic: string; payload: JsonValue }) => void,
    ) => {
      const one = { topics, on };
      this.listeners.add(one);
      return { unsubscribe: async () => void this.listeners.delete(one) };
    },
    stream: async function* () {},
  } as unknown as HubClient;

  of(method: string): Table[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.params);
  }

  emit(topic: string, payload: JsonValue): void {
    for (const l of this.listeners) if (l.topics.includes(topic)) l.on({ topic, payload });
  }

  /** 실행의 상태를 두고 알린다. */
  status(over: Partial<FlowStatus> & { runId: string }): void {
    this.statuses.set(over.runId, {
      flowId: "reissue",
      state: "running",
      steps: [],
      ask: null,
      outputs: null,
      error: null,
      ...this.statuses.get(over.runId),
      ...over,
    });
    if (!this.runs.some((r) => r.runId === over.runId))
      this.runs.push({ runId: over.runId, kind: "flow", name: "청구서", startedAt: 1 });
    this.emit("flow.changed", { runId: over.runId });
  }

  private reply(method: string, p: Table): unknown {
    const id = p.id as string;
    switch (method) {
      case "flow.list":
        return {
          trusted: this.trusted,
          flows: [...this.files].map(([id, text]) => {
            const flow = JSON.parse(text) as Table & { steps: Table[] };
            return {
              id,
              name: flow.name,
              description: null,
              steps: flow.steps.length,
              writes: flow.steps.some((s) => s.access === "write"),
              commands: true,
              servers: flow.steps.some((s) => s.type === "ssh"),
              calls: flow.steps.flatMap((s) => (s.type === "flow" ? [s.flow] : [])),
              inputs: flow.inputs ?? {},
              outputs: Object.keys((flow.outputs as Table | undefined) ?? {}),
              problem: null,
              problemCode: null,
              problemLine: null,
              hash: `#${text}`,
            };
          }),
          queries: [],
        };
      case "db.connection.list":
        return {
          connections: [{ id: "pg", config: { name: "local-pg", driver: "postgres" } }],
          trusted: true,
        };
      case "run.config.list":
        return { configs: [] };
      case "run.list":
        return { runs: this.runs };
      case "flow.get": {
        const text = this.files.get(id);
        if (text === undefined) throw refused(ERROR_CODE.NOT_FOUND);
        return { id, text, hash: `#${text}`, layout: this.layouts.get(id) ?? null, problems: [] };
      }
      case "flow.edit": {
        const text = applyEdits(p.text as string, p.edits as FlowEdit[]);
        const model = JSON.parse(text) as Table;
        return { text, model, problems: this.problems(model), editable: this.editable };
      }
      case "flow.save": {
        const now = this.files.get(id);
        if ((now === undefined ? null : `#${now}`) !== p.before) throw refused(ERROR_CODE.CONFLICT);
        if (p.text === null) this.files.delete(id);
        else this.files.set(id, p.text as string);
        return { hash: p.text === null ? null : `#${p.text as string}` };
      }
      case "flow.saveLayout":
        this.layouts.set(id, p.places!);
        return null;
      case "flow.plan":
        return this.plan;
      case "flow.run":
        if (p.confirmed !== this.plan.hash) throw refused(7201, this.plan as unknown as JsonValue);
        this.status({ runId: "r1" });
        return this.runs.at(-1);
      case "flow.resumePlan":
        if (!this.resume) throw refused(ERROR_CODE.NOT_FOUND);
        return this.resume;
      case "flow.resume":
        // 진짜 Host 처럼 한 번만 잇는다.
        if (!this.resume?.confirm) throw refused(ERROR_CODE.CONFLICT);
        if (p.confirmed !== this.resume.confirm.hash) throw refused(7201);
        if (this.resume.unknown !== null && p.checked !== true) throw refused(-32602);
        this.resume = { ...this.resume, problem: "gone", confirm: null };
        this.status({ runId: "r2" });
        return this.runs.at(-1);
      case "flow.status": {
        const status = this.statuses.get(p.runId as string);
        if (!status) throw refused(ERROR_CODE.NOT_FOUND);
        return status;
      }
      case "flow.result":
        return this.results.get(p.step as string) ?? null;
      case "flow.answer":
        this.answer();
        return null;
      case "run.stop":
        return null;
    }
    throw refused(-32601);
  }
}
