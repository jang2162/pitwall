// 도는 흐름과 지난 흐름의 단계 하나(시안 2 가: 그림의 상태와 오른쪽 결과).
//
// **결과에는 고객 정보가 들 수 있다.** 보는 동안만 읽어 이 컴포넌트가 쥐고, 저장하거나 로그에 쓰지 않는다. Host 도 앱을 켜 둔 동안만 갖는다.
// 값은 글로만 그린다 — 링크 · HTML 로 만들지 않고, 보이지 않는 글자는 표지로 드러낸다.

import type { FlowStepResult, JsonValue, RunPhase, StepReport } from "@pitwall/rpc-client";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";

import { agentBlock, agentLine } from "../mcp/agent-text";
import { decodeBase64 } from "../terminal/terminal-session";
import { Button } from "../ui/button";
import { ConnectLimit } from "./connect-limit";
import type { FlowHub, FlowRun } from "./flow-hub";
import { StateText } from "./step-look";
import { type FlowStrings, type ShownState, useFlowStrings } from "./strings";

/** 물음을 기다리는 단계는 Host 에서 「도는 중」 이다. 사람에게는 자기를 기다린다고 말한다. */
export function shownState(run: FlowRun, step: StepReport): ShownState {
  const phase = phaseOf(step);
  if (run.status.ask?.step === step.id || phase?.kind === "prompt") return "asking";
  return phase ? "connecting" : step.state;
}

/** SSH 단계가 연결을 기다린다. 명령은 아직 돌지 않았다. */
const phaseOf = (step: StepReport): RunPhase | undefined =>
  step.state === "running" ? (step.phase ?? undefined) : undefined;

/** 연결을 기다리는 단계가 있는 동안 1초마다 바뀌는 지금(밀리초). */
export function useConnectClock(run: FlowRun | undefined): number {
  const on = run?.status.steps.some((s) => phaseOf(s)?.kind === "connecting") ?? false;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const read = () => setNow(Date.now());
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function took(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function stepNote(step: StepReport, F: FlowStrings, now: number): string {
  const phase = phaseOf(step);
  return [
    phase?.kind === "connecting" ? `${Math.max(0, Math.floor((now - phase.since) / 1000))}s` : "",
    step.elapsedMs === null ? "" : took(step.elapsedMs),
    step.rowCount === null ? "" : F.run.rowsRead(step.rowCount),
    step.affectedRows === null ? "" : F.run.rowsChanged(step.affectedRows),
    step.exitCode === null ? "" : F.run.exit(step.exitCode),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 결과 표에 보일 줄과 글자의 상한. Host 가 준 앞부분도 넓으면 화면이 멈춘다. */
const SHOWN_ROWS = 200;
const CELL_CHARS = 500;

const cell = (v: JsonValue | undefined): string =>
  v === null || v === undefined
    ? "NULL"
    : agentLine(typeof v === "string" ? v : JSON.stringify(v), CELL_CHARS);

const CELL = "border-b border-ui-border px-2 py-1 text-left align-top whitespace-nowrap";

/** 줄마다의 표. 칸의 이름은 앞줄부터 나온 차례다. */
export function RowsTable({ rows }: { rows: readonly JsonValue[] }) {
  const shown = rows.slice(0, SHOWN_ROWS);
  const isRow = (r: JsonValue): r is Record<string, JsonValue> =>
    typeof r === "object" && r !== null && !Array.isArray(r);
  const columns = [...new Set(shown.flatMap((r) => (isRow(r) ? Object.keys(r) : [])))];
  if (columns.length === 0)
    return (
      <pre className="max-h-72 overflow-auto font-mono text-ui-sm select-text">
        {shown.map(cell).join("\n")}
      </pre>
    );
  return (
    <div className="max-h-96 overflow-auto rounded-sm border border-ui-border">
      <table className="w-full border-collapse font-mono text-ui-sm select-text">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} className={`${CELL} font-semibold`}>
                {agentLine(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c} className={CELL}>
                  {cell(isRow(r) ? r[c] : undefined)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 도는 동안의 출력 끝부분. */
const LOG_CHARS = 20_000;
function RunLog({ hub, runId }: { hub: FlowHub; runId: string }) {
  const F = useFlowStrings();
  const [text, setText] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const e of hub.client.stream(
          "run.attach",
          { runId, since: 0 },
          { signal: abort.signal },
        ))
          if (e.kind === "output") {
            const more = decoder.decode(decodeBase64(e.data), { stream: true });
            setText((t) => (t + more).slice(-LOG_CHARS));
          }
      } catch (e) {
        if (!abort.signal.aborted) console.debug("[flow] the log stopped", e);
      }
    })();
    return () => abort.abort();
  }, [hub, runId]);
  if (text === "") return null;
  return (
    <>
      <h3 className="text-ui-sm font-semibold">{F.run.log}</h3>
      <pre
        data-testid="flow-log"
        className="max-h-72 overflow-auto rounded-sm border border-ui-border bg-ui-background p-2 font-mono text-ui-sm break-all whitespace-pre-wrap select-text"
      >
        {agentBlock(text.replaceAll("\r\n", "\n"), LOG_CHARS).text}
      </pre>
    </>
  );
}

export function StepResult({
  hub,
  run,
  stepId,
  onOpenAsk,
}: {
  hub: FlowHub;
  run: FlowRun;
  stepId: string | undefined;
  onOpenAsk(): void;
}) {
  const F = useFlowStrings();
  const now = useConnectClock(run);
  const [inner, setInner] = useState<string>();
  const [outerOf, setOuterOf] = useState(stepId);
  if (outerOf !== stepId) {
    setOuterOf(stepId);
    setInner(undefined);
  }
  const at = inner ?? stepId;
  const step =
    run.status.steps.find((s) => s.id === at) ??
    run.status.steps.find((s) => at !== undefined && s.id.startsWith(`${at}/`)) ??
    run.status.steps[0];
  const inside = step
    ? run.status.steps.filter(
        (s) => s.id.startsWith(`${step.id}/`) && !s.id.slice(step.id.length + 1).includes("/"),
      )
    : [];
  const outer = step?.id.includes("/")
    ? run.status.steps.find((s) => s.id === step.id.slice(0, step.id.lastIndexOf("/")))
    : undefined;
  const [result, setResult] = useState<{ of: string; value: FlowStepResult | null }>();
  const id = step?.id;
  const done = step?.state === "done";
  const of = `${run.runId}/${id ?? ""}`;
  useEffect(() => {
    if (!done || id === undefined) return;
    let live = true;
    hub.client.call("flow.result", { projectId: hub.projectId, runId: run.runId, step: id }).then(
      (value) => {
        if (live) setResult({ of, value });
      },
      // 까닭만 적는다. 결과의 글은 로그에 남기지 않는다.
      () => {
        if (live) setResult({ of, value: null });
      },
    );
    return () => {
      live = false;
    };
  }, [hub, run.runId, id, done, of]);
  if (!step) return null;
  const state = shownState(run, step);
  const shown = done && result?.of === of ? result.value : undefined;
  const phase = phaseOf(step);
  const why = F.run.reason(step);
  const said = why === undefined ? step.error : step.detail;
  return (
    <div
      className="flex flex-col gap-3 p-3"
      data-testid="flow-result"
      data-step={step.id}
      role="group"
      aria-label={F.run.result}
    >
      {outer && (
        <Button className="self-start" onClick={() => setInner(outer.id)}>
          <ArrowLeft size={11} aria-hidden />
          <span className="truncate">{agentLine(outer.name)}</span>
        </Button>
      )}
      <h2 className="font-semibold break-words">{agentLine(step.name)}</h2>
      <StateText state={state} note={stepNote(step, F, now)} />
      {step.tries > 1 && (
        <p className="text-ui-sm">
          {step.state === "running" ? F.run.attempt(step.tries) : F.run.tries(step.tries)}
        </p>
      )}
      {step.server != null && (
        <p className="text-ui-sm text-ui-muted-foreground">{F.run.host(agentLine(step.server))}</p>
      )}
      {run.status.kept?.includes(step.id) && (
        <p className="text-ui-sm text-ui-muted-foreground">{F.resume.keptStep}</p>
      )}
      {step.dbUser !== null && (
        <p className="text-ui-sm text-ui-muted-foreground">
          {F.run.dbUser(agentLine(step.dbUser))}
        </p>
      )}
      {phase && (
        <p role="status" className="break-keep">
          {F.run.phase(phase.kind, phase.limitSecs, step.ranBefore === true)}
        </p>
      )}
      {state === "asking" && !phase && (
        <Button size="md" onClick={onOpenAsk}>
          {F.ask.open}
        </Button>
      )}
      {why !== undefined && (
        // 표시(`styles.css` 의 ::before)와 글이 한 줄에 나란히 선다.
        <div
          role="alert"
          className={`flex items-start gap-1 ${step.state === "stopped" ? "" : "text-ui-danger"}`}
        >
          <p className="min-w-0 break-keep">{why}</p>
        </div>
      )}
      {said !== null && (
        // 명령이나 DB 가 준 글 그대로.
        <pre
          data-testid="flow-result-said"
          role={why === undefined ? "alert" : undefined}
          className={`max-h-48 overflow-auto font-sans break-words whitespace-pre-wrap select-text ${
            why === undefined ? "text-ui-danger" : "text-ui-sm text-ui-muted-foreground"
          }`}
        >
          {agentBlock(said).text}
        </pre>
      )}
      {step.reason === "connectTimedOut" && step.server != null && (
        <ConnectLimit server={step.server} />
      )}
      {(step.state === "failed" || step.state === "unknown") && (
        <p className="break-keep">{F.run.notUndone}</p>
      )}
      {inside.length > 0 && (
        <ol
          aria-label={F.run.inside}
          data-testid="flow-inside"
          className="flex flex-col rounded-sm border border-ui-border bg-ui-background"
        >
          {inside.map((s) => (
            <li key={s.id} className="border-b border-ui-border last:border-b-0">
              <button
                type="button"
                onClick={() => setInner(s.id)}
                className="flex w-full flex-col items-start gap-0.5 px-2 py-1.5 text-left hover:bg-ui-hover"
              >
                <span className="max-w-full truncate">{agentLine(s.name)}</span>
                <StateText state={shownState(run, s)} note={stepNote(s, F, now)} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {shown?.rows && <RowsTable rows={shown.rows} />}
      {shown?.text != null && (
        <pre className="max-h-96 overflow-auto rounded-sm border border-ui-border bg-ui-background p-2 font-mono text-ui-sm break-all whitespace-pre-wrap select-text">
          {agentBlock(shown.text).text}
        </pre>
      )}
      {(shown?.cut || (shown?.rows?.length ?? 0) > SHOWN_ROWS) && (
        <p className="text-ui-sm text-ui-muted-foreground">{F.run.cut}</p>
      )}
      {shown === null && inside.length === 0 && (
        <p className="text-ui-muted-foreground">{F.run.noResult}</p>
      )}
      {step.state === "running" && state !== "asking" && !phase && (
        <RunLog hub={hub} runId={run.runId} />
      )}
      <p className="text-ui-sm break-keep text-ui-muted-foreground">{F.run.memory}</p>
    </div>
  );
}
