// 창 하나의 흐름(docs/design/25-flow-plan.md 「화면」): 목록, 양식이 고를 것, 도는 흐름의 상태. 툴 윈도우 · 편집기 · 물음 창이 이것을 함께 읽는다.
//
// - 흐름은 이 컴퓨터의 Host 가 돌린다(DB 연결이 여기에 있다). 활성 워크트리의 파일을 읽는다.
// - 상태는 이벤트 `flow.changed { runId }` 가 올 때 `flow.status` 로 읽는다. 창을 다시 불러오면 `run.list` 에서 흐름을 찾아 되살린다.
// - 단계의 결과는 여기에 두지 않는다. 보는 동안만 읽고(flow-run-view.tsx) 어디에도 적지 않는다.

import type { EventMessage, FlowList, FlowStatus, RpcClient, RunInfo } from "@pitwall/rpc-client";
import { createStore, type StoreApi } from "zustand/vanilla";

import { FS_CHANGED_TOPIC, type FsChangedEvent } from "../editor/documents";
import { agentLine } from "../mcp/agent-text";
import { errorText } from "./flow-draft";
import type { Catalog } from "./flow-form";
import { listenEverywhere } from "../window/app-windows";
import { writingFlows } from "./flow-model";

/** `pw_flow::host::TOPIC_FLOW_CHANGED`. */
export const TOPIC_FLOW_CHANGED = "flow.changed";
/** 실행 목록에서 흐름의 종류(`pw_flow::host::KIND`). */
export const FLOW_RUN_KIND = "flow";
const TOPIC_CONFIG = "config.changed";
const TOPIC_PROJECT = "project.changed";

export interface FlowRun {
  runId: string;
  flowId: string;
  name: string;
  status: FlowStatus;
  startedAt: number;
}

export interface FlowHubState {
  list: FlowList | undefined;
  failure: string | undefined;
  catalog: Catalog;
  /** 이 앱 실행 동안의 흐름, 먼저 시작한 것부터. */
  runs: readonly FlowRun[];
}

export type HubClient = Pick<RpcClient, "call" | "subscribe" | "stream">;

const EMPTY: Catalog = { connections: [], queries: [], configs: [], flows: [], sshConfigs: [] };
/** 단계로 쓸 수 없는 실행 구성의 종류(crates/pw-flow/src/host.rs). */
const NOT_A_STEP = new Set(["sql", "ssh", "compound"]);

export const flowIdOf = (config: string): string => config.replace(/^flow:/, "");
export const isLive = (s: FlowStatus): boolean => s.state === "running" || s.state === "asking";

/** 그 흐름의 마지막 실행이 되었는지 모르는 단계에서 끝났으면 그 단계의 이름. 다시 실행하면 같은 일을 두 번 할 수 있다. */
export function unsureStep(runs: readonly FlowRun[], flowId: string): string | undefined {
  const last = runs.filter((r) => r.flowId === flowId).at(-1);
  if (last?.status.state !== "unknown") return undefined;
  const { steps } = last.status;
  // 다른 흐름을 부르는 단계도 함께 모르는 것이 된다. 가장 안쪽이 그 단계다.
  const id = steps
    .filter((s) => s.state === "unknown")
    .map((s) => s.id)
    .sort((a, b) => b.length - a.length)[0];
  if (id === undefined) return undefined;
  return id
    .split("/")
    .map((own, i, all) => {
      const at = all.slice(0, i + 1).join("/");
      return agentLine(steps.find((s) => s.id === at)?.name ?? own);
    })
    .join(" › ");
}

export class FlowHub {
  readonly store: StoreApi<FlowHubState> = createStore<FlowHubState>()(() => ({
    list: undefined,
    failure: undefined,
    catalog: EMPTY,
    runs: [],
  }));
  /** 흐름 파일이 바뀌었을 수 있을 때 부를 것(열린 편집기). */
  private readonly watchers = new Set<() => void>();
  private closed = false;
  private asked = 0;

  constructor(
    readonly client: HubClient,
    readonly projectId: string,
    readonly worktree: string | undefined,
  ) {}

  get target() {
    return { projectId: this.projectId, worktree: this.worktree ?? null };
  }

  /** 붙는다. 걷는 함수를 돌려준다. */
  start(): () => void {
    this.closed = false;
    const onEvent = (event: EventMessage) => {
      if (event.topic === TOPIC_FLOW_CHANGED) {
        const runId = (event.payload as { runId?: unknown } | null)?.runId;
        if (typeof runId === "string") void this.readRun(runId);
      } else if (event.topic === FS_CHANGED_TOPIC) {
        const { paths = [], rescan } = event.payload as unknown as Partial<FsChangedEvent>;
        if (rescan || paths.some((p) => /[\\/]\.pitwall([\\/]|$)/.test(p))) this.filesChanged();
      } else this.filesChanged();
    };
    const opened = [
      this.client.subscribe(
        { projectId: this.projectId, topics: [TOPIC_FLOW_CHANGED, FS_CHANGED_TOPIC, TOPIC_CONFIG] },
        onEvent,
        () => {
          this.filesChanged();
          void this.readRuns();
        },
      ),
      this.client.subscribe({ topics: [TOPIC_PROJECT] }, onEvent, () => this.filesChanged()),
    ];
    for (const s of opened)
      s.catch((e: unknown) => console.warn("[flow] cannot follow the flow events", e));
    // 개인 전용 프로젝트의 파일은 저장소 밖이라 `fs.changed` 에 오지 않는다. 창으로 돌아올 때 다시 본다.
    const back = () => this.filesChanged();
    const offFocus = listenEverywhere("focus", back);
    void this.reload();
    void this.readRuns();
    return () => {
      this.closed = true;
      offFocus();
      for (const s of opened) s.then((x) => x.unsubscribe()).catch(() => {});
    };
  }

  private filesChanged() {
    void this.reload();
    for (const watcher of this.watchers) watcher();
  }

  onFiles(watcher: () => void): () => void {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  }

  async reload(): Promise<void> {
    const mine = ++this.asked;
    const { client, target } = this;
    try {
      const list = await client.call("flow.list", target);
      const [db, run] = list.trusted
        ? await Promise.all([
            client.call("db.connection.list", target).catch(() => undefined),
            client.call("run.config.list", target).catch(() => undefined),
          ])
        : [undefined, undefined];
      if (this.closed || mine !== this.asked) return;
      const writing = writingFlows(list.flows);
      this.store.setState({
        list,
        failure: undefined,
        catalog: {
          connections: (db?.connections ?? []).flatMap((c) =>
            c.config && c.config.driver !== "redis"
              ? [{ id: c.id, name: c.config.name, production: c.config.production === true }]
              : [],
          ),
          queries: list.queries.flatMap((q) =>
            q.query
              ? [
                  {
                    id: q.id,
                    name: q.query.name,
                    sql: q.query.sql,
                    connection: q.query.connection,
                  },
                ]
              : [],
          ),
          flows: list.flows.flatMap((f) =>
            f.name === null || f.problem !== null
              ? []
              : [
                  {
                    id: f.id,
                    name: f.name,
                    steps: f.steps,
                    writes: writing.has(f.id),
                    inputs: Object.entries(f.inputs ?? {}).map(([id, i]) => ({
                      id,
                      label: i.label ?? id,
                      type: i.type,
                      required: i.required ?? false,
                    })),
                    outputs: f.outputs ?? [],
                  },
                ],
          ),
          sshConfigs: (run?.configs ?? []).flatMap((c) =>
            c.config.type === "ssh" ? [{ id: c.id, name: c.config.name }] : [],
          ),
          configs: (run?.configs ?? []).flatMap((c) =>
            NOT_A_STEP.has(c.config.type) || c.config.ready
              ? []
              : [{ id: c.id, name: c.config.name }],
          ),
        },
      });
    } catch (e) {
      if (!this.closed && mine === this.asked) this.store.setState({ failure: errorText(e) });
    }
  }

  private put(run: FlowRun) {
    this.store.setState(({ runs }) => {
      const at = runs.findIndex((r) => r.runId === run.runId);
      return {
        runs:
          at >= 0
            ? runs.map((r, i) => (i === at ? run : r))
            : [...runs, run].sort((a, b) => a.startedAt - b.startedAt),
      };
    });
  }

  private latest = new Map<string, number>();
  private async readRun(runId: string, info?: RunInfo): Promise<void> {
    // 이벤트가 몰리면 답이 뒤바뀌어 올 수 있다. 늦게 물은 것만 받는다.
    const mine = (this.latest.get(runId) ?? 0) + 1;
    this.latest.set(runId, mine);
    try {
      const known = this.store.getState().runs.find((r) => r.runId === runId);
      const of =
        info ?? (known ? undefined : (await this.flowRuns()).find((r) => r.runId === runId));
      const status = await this.client.call("flow.status", { projectId: this.projectId, runId });
      if (this.closed || this.latest.get(runId) !== mine) return;
      this.put({
        runId,
        flowId: status.flowId,
        name: known?.name ?? of?.name ?? status.flowId,
        startedAt: known?.startedAt ?? of?.startedAt ?? Date.now(),
        status,
      });
    } catch (e) {
      // 오래된 실행은 Host 가 상태를 버렸다.
      if (!this.closed) console.debug("[flow] no status for a run", runId, e);
    }
  }

  private async flowRuns(): Promise<RunInfo[]> {
    const { runs } = await this.client.call("run.list", { projectId: this.projectId });
    return runs.filter((r) => r.kind === FLOW_RUN_KIND);
  }

  private async readRuns(): Promise<void> {
    try {
      await Promise.all((await this.flowRuns()).map((r) => this.readRun(r.runId, r)));
    } catch (e) {
      if (!this.closed) console.warn("[flow] cannot read the runs", e);
    }
  }

  /** 이 창이 띄운 실행. 이벤트를 기다리지 않는다. */
  started(run: RunInfo): Promise<void> {
    return this.readRun(run.runId, run);
  }

  async answer(run: FlowRun, allow: boolean): Promise<void> {
    const { ask } = run.status;
    if (!ask) return;
    try {
      await this.client.call("flow.answer", {
        projectId: this.projectId,
        runId: run.runId,
        askId: ask.askId,
        hash: ask.hash,
        allow,
      });
    } finally {
      await this.readRun(run.runId);
    }
  }
}

/** 이 웹뷰(창 하나)의 흐름. `FlowFeature` 가 둔다 — 툴 윈도우와 편집기는 다른 React 뿌리에 그려진다. */
export const flowHubStore = createStore<{ hub: FlowHub | undefined }>()(() => ({ hub: undefined }));
