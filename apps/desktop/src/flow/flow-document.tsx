// 흐름 탭: 편집기와 실행 보기(docs/design/25-flow-plan.md 「화면」, 시안 2 가). 여는 것만으로는 아무것도 돌지 않는다.
//
// - 넓으면 단계 목록 · 그림 · 양식, 좁으면(`NARROW`) 단계 목록과 양식이다. 그림 없이도 더하기 · 잇기 · 고치기 · 실행이 모두 된다.
// - 칸 사이의 폭은 아직 고정이다. 칸 나누기 부품(ui/split.tsx)이 들어오면 `Side` 자리에 쓴다.

import type { FlowEdit, JsonValue, RunInfo } from "@pitwall/rpc-client";
import { Play, Redo2, Save, Square, StepForward, TriangleAlert, Undo2 } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";

import type { DbDocumentProps } from "../db/documents/db-document-panel";
import { tabParams } from "../editor/editor-tabs";
import { useEditorWorkspace } from "../editor/editor-workspace";
import { useNotify } from "../notifications/notifications";
import { Button } from "../ui/button";
import { Split } from "../ui/split";
import { ConnectPopup } from "./connect-popup";
import { FlowCanvas } from "./flow-canvas";
import { errorText, type FlowDraft, type Places } from "./flow-draft";
import { FlowSettings, StepForm } from "./flow-form";
import type { GraphView, NodeLook } from "./flow-graph";
import { type FlowHub, flowHubStore, type FlowRun, isLive, unsureStep } from "./flow-hub";
import {
  connectEdits,
  disconnectEdits,
  type FlowModel,
  newStep,
  readFlow,
  type StepModel,
  textOf,
  valuesOf,
  withCalls,
} from "./flow-model";
import { flowAsks } from "./flow-asks";
import { FlowResumeDialog } from "./flow-resume-dialog";
import { FlowRunDialog } from "./flow-run-dialog";
import { shownState, StepResult, stepNote, useConnectClock } from "./flow-run-view";
import { draftOf } from "./open-flows";
import { openFlow } from "./open-tab";
import { type NewStep, Palette } from "./palette";
import { StateText, TYPE_ICON } from "./step-look";
import { useFlowStrings } from "./strings";

/** 이보다 좁으면(px) 그림 대신 단계 목록. 단계 목록과 양식을 뺀 나머지가 그림의 자리라, 더 좁으면 단계가 반쯤 잘린다. */
const NARROW = 720;

export function FlowDocument({ spec, panelId }: DbDocumentProps<"flow">) {
  const F = useFlowStrings();
  const hub = useStore(flowHubStore, (s) => s.hub);
  const workspace = useEditorWorkspace();
  if (!hub) return <p className="p-3 text-ui-muted-foreground">{F.editor.loading}</p>;
  const draft = draftOf(spec.tabId, spec.flowId, panelId, hub, workspace);
  return <FlowEditor key={spec.tabId} {...{ hub, draft, panelId }} flowId={spec.flowId} />;
}

const EMPTY: FlowModel = { name: "", description: "", inputs: [], steps: [] };

function FlowEditor({
  hub,
  draft,
  flowId,
  panelId,
}: {
  hub: FlowHub;
  draft: FlowDraft;
  flowId: string;
  panelId: string;
}) {
  const F = useFlowStrings();
  const notify = useNotify();
  const workspace = useEditorWorkspace();
  const s = useStore(draft.store);
  const catalog = useStore(hub.store, (h) => h.catalog);
  const runs = useStore(hub.store, (h) => h.runs);
  const flow = useMemo(
    () => withCalls(readFlow(s.model) ?? EMPTY, catalog.flows),
    [s.model, catalog.flows],
  );
  const [selected, setSelected] = useState<string>();
  const [viewed, setViewed] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [joining, setJoining] = useState<{ from: string; to: string }>();
  const body = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const view = useRef<GraphView>(undefined);
  const narrow = useNarrow(body);

  // 탭 이름은 흐름의 이름을 따른다.
  useEffect(() => {
    const panel = workspace.api()?.getPanel(panelId);
    if (panel && flow.name !== "" && panel.title !== flow.name && tabParams(panel).db)
      panel.api.setTitle(flow.name);
  }, [workspace, panelId, flow.name]);

  const mine = useMemo(() => runs.filter((r) => r.flowId === flowId), [runs, flowId]);
  const latest = mine.at(-1);
  const run = viewed === undefined ? undefined : mine.find((r) => r.runId === viewed);
  const now = useConnectClock(run);
  const step = flow.steps.find((x) => x.id === selected);
  const blocked = s.problems.filter((p) => p.blocks).length;
  const advice = s.problems.length - blocked;
  const dirty = s.status === "ready" && s.text !== s.savedText;
  const locked = !s.editable || s.status !== "ready";

  const edit = useCallback(
    async (edits: FlowEdit[], merge?: string) => {
      if (edits.length === 0) return;
      try {
        await draft.edit(edits, merge);
      } catch (e) {
        notify({ level: "error", title: F.editor.saveFailed, body: errorText(e) });
        throw e;
      }
    },
    [draft, notify, F],
  );
  /** 양식 밖의 고침. 실패는 이미 알렸다. */
  const change = (edits: FlowEdit[]) => edit(edits).catch(() => undefined);

  const move = (places: Places) =>
    void draft
      .move(places)
      .catch((e: unknown) =>
        notify({ level: "error", title: F.editor.moveFailed, body: errorText(e) }),
      );

  const add = (what: NewStep, at?: { x: number; y: number }) => {
    const connection = catalog.connections[0]?.id;
    const name = "name" in what ? what.name : F.kind(what.kind);
    const made = newStep(
      flow,
      what.kind === "query" || what.kind === "saved" ? { connection, ...what } : what,
      name,
    );
    if (at)
      move({
        ...view.current?.places(),
        [made.id]: { x: Math.round(at.x), y: Math.round(at.y) },
      });
    const first: Record<string, JsonValue> = at || !step ? {} : { needs: [step.id] };
    void change([{ op: "addStep", step: { ...made, ...first } }]).then(() => setSelected(made.id));
  };
  const drop = (what: NewStep, at: { x: number; y: number }) => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box || !view.current) return;
    if (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom) return;
    add(what, view.current.toPlace(at));
  };
  const remove = (ids: string[], lines: { from: string; to: string }[] = []) => {
    if (selected !== undefined && ids.includes(selected)) setSelected(undefined);
    void change([
      ...lines.flatMap(({ from, to }) => {
        const target = flow.steps.find((x) => x.id === to);
        return target ? disconnectEdits(from, target) : [];
      }),
      ...ids.map((id) => ({ op: "removeStep" as const, id })),
    ]);
  };
  const join = (from: string, to: string) => {
    const source = flow.steps.find((x) => x.id === from);
    const target = flow.steps.find((x) => x.id === to);
    if (!source || !target) return;
    if (valuesOf(flow, source).length > 0) setJoining({ from, to });
    else void change(connectEdits(from, target, undefined, { kind: "order" }));
  };

  const save = async () => {
    try {
      await draft.save();
    } catch (e) {
      notify({ level: "error", title: F.editor.saveFailed, body: errorText(e) });
    }
  };
  /** 방금 시작한 실행을 보인다. */
  const begun = (started: RunInfo) => {
    setSelected(undefined);
    void hub.started(started).then(() => setViewed(started.runId));
  };
  const stop = (r: FlowRun) =>
    void hub.client
      .call("run.stop", { runId: r.runId })
      .catch((e: unknown) => notify({ level: "error", title: F.editor.stop, body: errorText(e) }));

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "z") return;
    // 글 칸 안의 되돌리기는 그 칸의 것이다.
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    void (e.shiftKey ? draft.redo() : draft.undo());
  };

  const looks = useMemo(
    (): Record<string, NodeLook> =>
      run
        ? Object.fromEntries(
            run.status.steps.map((x) => [
              x.id,
              { state: shownState(run, x), note: stepNote(x, F, now) },
            ]),
          )
        : Object.fromEntries(
            flow.steps.map((x) => [
              x.id,
              { problems: s.problems.filter((p) => p.blocks && p.step === x.id).length },
            ]),
          ),
    [run, flow.steps, s.problems, F, now],
  );
  const details = useMemo(
    () =>
      Object.fromEntries(
        flow.steps.map((x) => {
          const id = textOf(x.raw.connection);
          return [
            x.id,
            x.kind === "query"
              ? (catalog.connections.find((c) => c.id === id)?.name ?? id)
              : x.kind === "command"
                ? textOf(x.raw.program) || textOf(x.raw.run)
                : x.kind === "ssh"
                  ? textOf(x.raw.host) || textOf(x.raw.run)
                  : x.kind === "flow"
                    ? x.called
                      ? F.list.steps(x.called.steps)
                      : textOf(x.raw.flow)
                    : "",
          ];
        }),
      ),
    [flow.steps, catalog.connections, F],
  );

  if (s.status !== "ready")
    return (
      <div className="flex h-full flex-col items-start gap-2 bg-ui-panel p-3 text-ui-foreground">
        <p role={s.status === "loading" ? "status" : "alert"}>
          {s.status === "loading"
            ? F.editor.loading
            : s.status === "missing"
              ? F.editor.missing
              : F.editor.loadFailed}
        </p>
        {s.status === "failed" && <p className="break-words select-text">{s.error}</p>}
        {s.status === "failed" && <Button onClick={() => void draft.load()}>{F.retry}</Button>}
      </div>
    );

  const others = { ...catalog, flows: catalog.flows.filter((f) => f.id !== flowId) };
  const side: ReactNode = run ? (
    <StepResult
      hub={hub}
      run={run}
      stepId={selected ?? run.status.ask?.step}
      onOpenAsk={() => flowAsks.open(run.runId)}
    />
  ) : step ? (
    <StepForm
      key={step.id}
      {...{ step, flow, catalog }}
      problems={s.problems}
      disabled={locked}
      onEdit={edit}
      onOpenFlow={(f) => openFlow(workspace, { flowId: f.id, name: f.name })}
      onRemove={() => remove([step.id])}
    />
  ) : (
    <FlowSettings {...{ flow, catalog }} problems={s.problems} disabled={locked} onEdit={edit} />
  );
  const list = (
    <StepList steps={flow.steps} looks={looks} selected={selected} onSelect={setSelected} />
  );

  return (
    <div
      ref={body}
      data-testid="flow-document"
      className="flex h-full min-h-0 flex-col bg-ui-panel text-ui-base text-ui-foreground"
      onKeyDown={onKeyDown}
    >
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-ui-border px-2 py-1">
        {!run && (
          <span
            role="status"
            data-testid="flow-problems"
            className={`text-ui-sm ${blocked > 0 ? "text-ui-danger" : "text-ui-muted-foreground"}`}
          >
            {blocked > 0 ? F.editor.problems(blocked) : F.editor.noProblem}
            {advice > 0 && <span className="text-ui-warning"> · {F.editor.advice(advice)}</span>}
          </span>
        )}
        {!run && dirty && (
          <span className="text-ui-sm text-ui-muted-foreground">{F.editor.unsaved}</span>
        )}
        <span className="flex-1" />
        {run ? (
          <>
            <Button onClick={() => setViewed(undefined)}>{F.run.back}</Button>
            {isLive(run.status) ? (
              <Button onClick={() => stop(run)}>
                <Square size={11} aria-hidden />
                {F.editor.stop}
              </Button>
            ) : (
              <>
                {run.status.resumable && (
                  <Button
                    variant="primary"
                    data-testid="flow-resume"
                    disabled={dirty || blocked > 0}
                    title={dirty ? F.confirm.unsaved : undefined}
                    onClick={() => setResuming(true)}
                  >
                    <StepForward size={11} aria-hidden />
                    {F.resume.open}
                  </Button>
                )}
                <RunButton
                  again={run.status.resumable === true}
                  dirty={dirty}
                  blocked={blocked > 0}
                  onRun={() => setAsking(true)}
                />
              </>
            )}
          </>
        ) : (
          <>
            {latest && <Button onClick={() => setViewed(latest.runId)}>{F.run.show}</Button>}
            <Button
              size="icon"
              variant="ghost"
              aria-label={F.editor.undo}
              title={F.editor.undo}
              disabled={!s.canUndo || locked}
              onClick={() => void draft.undo()}
            >
              <Undo2 size={13} aria-hidden />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={F.editor.redo}
              title={F.editor.redo}
              disabled={!s.canRedo || locked}
              onClick={() => void draft.redo()}
            >
              <Redo2 size={13} aria-hidden />
            </Button>
            {!narrow && (
              <Button
                disabled={flow.steps.length === 0}
                onClick={() =>
                  void import("./flow-graph").then(({ arranged }) => move(arranged(flow.steps)))
                }
              >
                {F.editor.arrange}
              </Button>
            )}
            <Button
              data-testid="flow-save"
              disabled={!dirty || blocked > 0 || locked || s.saving || s.disk !== "same"}
              onClick={() => void save()}
            >
              <Save size={11} aria-hidden />
              {s.saving ? F.editor.saving : F.editor.save}
            </Button>
            <RunButton dirty={dirty} blocked={blocked > 0} onRun={() => setAsking(true)} />
          </>
        )}
      </div>
      {!s.editable && <Notice>{F.editor.readOnly}</Notice>}
      {s.disk !== "same" && (
        <Notice>
          <span className="flex-1 break-keep">
            {s.disk === "changed" ? F.editor.diskChanged : F.editor.diskRemoved}
          </span>
          {s.disk === "changed" && (
            <Button onClick={() => void draft.takeDisk()}>{F.editor.takeDisk}</Button>
          )}
          <Button onClick={() => draft.keepMine()}>{F.editor.keepMine}</Button>
        </Notice>
      )}
      {narrow ? (
        <div className="min-h-0 flex-1 overflow-auto">
          {!run && <Palette narrow catalog={others} disabled={locked} onAdd={add} onPlace={drop} />}
          {list}
          {side}
        </div>
      ) : (
        <Split
          direction="row"
          panes={[
            ...(run
              ? []
              : [
                  {
                    key: "palette",
                    min: 100,
                    sized: {
                      id: "flow.steps",
                      label: F.editor.resizeSteps,
                      initial: { px: 148 },
                    },
                    children: (
                      <Palette catalog={others} disabled={locked} onAdd={add} onPlace={drop} />
                    ),
                  },
                ]),
            {
              key: "graph",
              min: 200,
              children: (
                <div ref={canvas} className="relative min-h-0 min-w-0 flex-1 bg-ui-background">
                  <FlowCanvas
                    label={F.editor.graph}
                    steps={flow.steps}
                    places={s.places}
                    looks={looks}
                    details={details}
                    selected={selected}
                    still={run !== undefined || locked}
                    onSelect={setSelected}
                    onPlaces={move}
                    onConnect={join}
                    onCircle={() => notify({ level: "info", title: F.pick.circle })}
                    onRemove={remove}
                    onReady={(next) => {
                      view.current = next;
                    }}
                  />
                  {joining && (
                    <Joining
                      key={`${joining.from}>${joining.to}`}
                      {...{ flow, joining }}
                      onConnect={(edits) => {
                        setJoining(undefined);
                        setSelected(joining.to);
                        void change(edits);
                      }}
                      onCancel={() => setJoining(undefined)}
                    />
                  )}
                </div>
              ),
            },
            {
              // 편집의 양식과 실행의 결과가 같은 크기다 — 오갈 때 그림이 움직이지 않는다.
              key: "side",
              min: 220,
              sized: { id: "flow.side", label: F.editor.resizeSide, initial: { px: 292 } },
              children: <aside className="flex-1 overflow-auto">{side}</aside>,
            },
          ]}
        />
      )}
      {resuming && run && (
        <FlowResumeDialog
          hub={hub}
          run={run}
          name={flow.name || flowId}
          onClose={() => setResuming(false)}
          onRestart={() => {
            setResuming(false);
            setAsking(true);
          }}
          onStarted={(next) => {
            setResuming(false);
            begun(next);
          }}
        />
      )}
      {asking && (
        <FlowRunDialog
          calls={hub.client}
          projectId={hub.projectId}
          worktree={hub.worktree}
          flowId={flowId}
          name={flow.name || flowId}
          inputs={flow.inputs}
          unsure={unsureStep(runs, flowId)}
          onClose={() => setAsking(false)}
          onStarted={(started) => {
            setAsking(false);
            begun(started);
          }}
        />
      )}
    </div>
  );
}

function Joining({
  flow,
  joining,
  ...rest
}: {
  flow: FlowModel;
  joining: { from: string; to: string };
  onConnect(edits: FlowEdit[]): void;
  onCancel(): void;
}) {
  const from = flow.steps.find((x) => x.id === joining.from);
  const to = flow.steps.find((x) => x.id === joining.to);
  return from && to ? <ConnectPopup {...{ flow, from, to }} {...rest} /> : null;
}

/** 저장한 내용이 돈다. 저장하지 않은 것을 보며 누르지 않게 끈다. */
function RunButton({
  dirty,
  blocked,
  onRun,
  again = false,
}: {
  dirty: boolean;
  blocked: boolean;
  onRun(): void;
  again?: boolean;
}) {
  const F = useFlowStrings();
  return (
    <Button
      variant={again ? "secondary" : "primary"}
      data-testid="flow-run"
      disabled={dirty || blocked}
      title={dirty ? F.confirm.unsaved : undefined}
      onClick={onRun}
    >
      <Play size={11} aria-hidden />
      {again ? F.resume.restart : F.editor.run}
    </Button>
  );
}

const Notice = ({ children }: { children: ReactNode }) => (
  <div
    role="alert"
    className="flex flex-none flex-wrap items-center gap-2 border-b border-ui-border bg-ui-background px-3 py-1.5"
  >
    <TriangleAlert size={13} aria-hidden className="flex-none text-ui-warning" />
    {children}
  </div>
);

function StepList({
  steps,
  looks,
  selected,
  onSelect,
}: {
  steps: readonly StepModel[];
  looks: Readonly<Record<string, NodeLook>>;
  selected: string | undefined;
  onSelect(id: string | undefined): void;
}) {
  const F = useFlowStrings();
  return (
    <ol className="flex flex-col" aria-label={F.editor.list} data-testid="flow-step-list">
      {steps.map((x, i) => {
        const Icon = TYPE_ICON[x.kind];
        const look = looks[x.id] ?? {};
        const on = x.id === selected;
        return (
          <li key={x.id}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onSelect(on ? undefined : x.id)}
              className={`flex w-full items-center gap-2 border-b border-ui-border px-3 py-1.5 text-left ${on ? "bg-ui-active" : "hover:bg-ui-hover"}`}
            >
              <span className="w-4 flex-none text-ui-sm text-ui-muted-foreground">{i + 1}</span>
              <Icon size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{x.title}</span>
              {x.writes && !look.state && (
                <span className="flex-none text-ui-sm text-ui-warning">{F.writes}</span>
              )}
              {look.problems ? (
                <span className="flex-none text-ui-sm text-ui-danger">
                  {F.editor.problems(look.problems)}
                </span>
              ) : null}
              {look.state && <StateText state={look.state} />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function useNarrow(ref: { current: HTMLElement | null }): boolean {
  const [narrow, setNarrow] = useState(false);
  const watch = useRef<ResizeObserver>(undefined);
  useEffect(() => {
    // 불러오는 동안에는 재는 요소가 없다. 그려질 때마다 같은 요소인지 본다.
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    watch.current?.disconnect();
    watch.current = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      // 숨은 탭의 폭은 0 이다.
      if (width > 0) setNarrow(width < NARROW);
    });
    watch.current.observe(el);
    return () => watch.current?.disconnect();
  });
  return narrow;
}
