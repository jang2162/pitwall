// 멈춘 흐름을 이어서 실행하기 전의 확인(docs/design/25-flow-plan.md 「이어서 하기」). 여는 것만으로는 아무것도 돌지 않는다.
//
// - 허용의 규칙은 실행 확인(flow-run-dialog.tsx)과 같다: 처음 초점은 [취소], 뜬 직후 · 창이 뒤에 있는 동안 잠금, 보이는 내용의 지문을 싣는다.
// - 되었는지 모르는 단계가 있으면 사람이 확인했다고 체크해야 한다. **내용이 바뀌면 체크와 친 이름을 지운다** — 확인한 것은 그때의 내용이다.
// - 앞 결과의 값은 이 창이 떠 있는 동안만 쥐고 어디에도 적지 않는다.

import { Alert, Checkbox } from "@develma/ui";
import type { FlowResumePlan, FlowStepChange, RpcClient, RunInfo } from "@pitwall/rpc-client";
import { Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ConnectionNameField } from "../db/safety/name-confirm";
import { agentLine } from "../mcp/agent-text";
import { Changes } from "../mcp/plan-changes";
import { useMcpStrings } from "../mcp/strings";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ReadOn, useReadToEnd } from "./read-to-end";
import { errorText } from "./flow-draft";
import type { FlowRun } from "./flow-hub";
import { useGuard } from "./guard";
import type { ResumeView } from "./plan-step";
import { useFlowStrings } from "./strings";

export interface FlowResumeDialogProps {
  hub: {
    client: Pick<RpcClient, "call">;
    projectId: string;
    /** 흐름이 쓰는 파일이 바뀌었을 수 있을 때. */
    onFiles(changed: () => void): () => void;
  };
  run: FlowRun;
  name: string;
  onClose(): void;
  /** [처음부터 실행…] */
  onRestart(): void;
  onStarted(run: RunInfo): void;
  /** 시험만 바꾼다. */
  armDelayMs?: number;
}

const hashOf = (plan: FlowResumePlan | undefined) => plan?.confirm?.hash;

export function FlowResumeDialog({
  hub,
  run,
  name,
  onClose,
  onRestart,
  onStarted,
  armDelayMs,
}: FlowResumeDialogProps) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  const phrases = useMemo(() => ({ "$ unchanged lines": T.unchangedLines }), [T]);
  const [plan, setPlan] = useState<FlowResumePlan>();
  const [openedAt] = useState(() => Date.now());
  const [epoch, setEpoch] = useState(0);
  const [moved, setMoved] = useState(false);
  const [checked, setChecked] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const body = useRef<HTMLDivElement>(null);
  const guard = useGuard(body, epoch, armDelayMs);
  const reading = useReadToEnd(body, epoch);

  /** 다시 그려지기 전에 잇달아 누른 것도 한 번만 보낸다. */
  const sending = useRef(false);
  const shown = useRef<FlowResumePlan>(undefined);
  const asked = useRef(0);
  /** 지금의 내용을 읽는다. 보던 것과 다르면 처음부터 다시 확인받는다. */
  const load = useCallback(async (): Promise<boolean> => {
    const mine = ++asked.current;
    const next = await hub.client.call("flow.resumePlan", {
      projectId: hub.projectId,
      runId: run.runId,
    });
    if (mine !== asked.current) return true;
    const before = shown.current;
    const differs = before !== undefined && hashOf(before) !== hashOf(next);
    shown.current = next;
    setPlan(next);
    if (before === undefined || differs) setEpoch((n) => n + 1);
    if (differs) {
      setMoved(true);
      setChecked(false);
      setTyped({});
    }
    return differs;
  }, [hub, run.runId]);

  useEffect(() => {
    const read = () => {
      load().then(
        () => setError(undefined),
        (e: unknown) => setError(errorText(e)),
      );
    };
    read();
    const stop = hub.onFiles(read);
    return () => {
      stop();
      asked.current++;
    };
  }, [hub, load]);

  const names = useMemo(
    () => new Map(run.status.steps.map((s) => [s.id, s.name])),
    [run.status.steps],
  );
  const view = useMemo((): ResumeView => {
    const values = new Map<string, FlowResumePlan["values"] & {}>();
    for (const v of plan?.values ?? []) values.set(v.step, [...(values.get(v.step) ?? []), v]);
    return { changed: new Set(plan?.changed), values, earlier: names };
  }, [plan, names]);

  /** 안쪽 단계면 부르는 단계부터 적는다. */
  const title = (path: string) =>
    path
      .split("/")
      .map((id, i, all) => {
        const at = all.slice(0, i + 1).join("/");
        const now = plan?.confirm?.changes.find(
          (c) => c.kind === "flowStep" && [...(c.inside ?? []), c.id].join("/") === at,
        );
        return agentLine(names.get(at) ?? (now as { name?: string } | undefined)?.name ?? id);
      })
      .join(" › ");
  const list = (paths: readonly string[]) => paths.map((p) => F.resume.quoted(title(p))).join(", ");

  const confirm = plan?.confirm;
  const typeNames = confirm?.typeNames ?? [];
  const ready =
    confirm != null &&
    !busy &&
    error === undefined &&
    reading.whole &&
    (plan?.unknown == null || checked) &&
    typeNames.every((n) => typed[n] === n);

  const resume = async () => {
    if (!confirm || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      onStarted(
        await hub.client.call("flow.resume", {
          projectId: hub.projectId,
          runId: run.runId,
          confirmed: confirm.hash,
          typed: typeNames,
          checked,
        }),
      );
    } catch (e) {
      // 그사이 바뀌었거나 다른 창이 먼저 이었다. 지금의 것을 보인다.
      const differs = await load().catch(() => false);
      if (!differs) setError(errorText(e));
      sending.current = false;
      setBusy(false);
    }
  };

  if (!plan && error === undefined) return null;
  if (!plan || plan.problem !== null || !confirm)
    return (
      <Dialog
        size="sm"
        testId="flow-resume-blocked"
        title={F.resume.blocked}
        onClose={onClose}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button size="md" autoFocus onClick={onClose}>
              {F.cancel}
            </Button>
            {plan?.problem !== "cannotRun" && (
              <Button size="md" variant="primary" onClick={onRestart}>
                {F.resume.restart}
              </Button>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-2 break-keep">
          <p>
            {!plan
              ? F.confirm.failed
              : plan.problem === "doneChanged"
                ? F.resume.doneChanged(list(plan.steps))
                : plan.problem === "cannotRun"
                  ? F.resume.cannotRun
                  : F.resume.gone}
          </p>
          {(plan?.message ?? error) != null && (
            <p className="text-ui-sm break-words text-ui-muted-foreground select-text">
              {agentLine(plan?.message ?? error ?? "", 1000)}
            </p>
          )}
        </div>
      </Dialog>
    );

  const first = confirm.changes.find(
    (c): c is { kind: "flowStep" } & FlowStepChange => c.kind === "flowStep",
  );
  const minutes = Math.max(1, Math.round((openedAt - (plan.endedAt ?? openedAt)) / 60_000));
  return (
    <Dialog
      size="xl"
      testId="flow-resume-confirm"
      title={F.resume.title(name)}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-col gap-3">
          <ReadOn reading={reading} />
          {typeNames.length > 0 && (
            <div className="flex max-h-[25vh] flex-col gap-2 overflow-y-auto">
              {typeNames.map((n) => (
                <ConnectionNameField
                  key={n}
                  name={n}
                  typed={typed[n] ?? ""}
                  onTyped={(value) => setTyped((t) => ({ ...t, [n]: value }))}
                  onSubmit={() => undefined}
                  testId="flow-resume-name"
                />
              ))}
            </div>
          )}
          {plan.unknown !== null && (
            <div className="flex flex-col gap-1">
              <Checkbox isSelected={checked} onChange={setChecked}>
                {F.resume.checked(title(plan.unknown))}
              </Checkbox>
              <p className="pl-6 text-ui-sm break-keep text-ui-warning">{F.resume.checkedHint}</p>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button size="md" autoFocus data-answer="cancel" onClick={onClose}>
              {F.cancel}
            </Button>
            <Button
              size="md"
              variant={confirm.writes ? "danger" : "primary"}
              data-answer="resume"
              data-locked={guard.armed ? undefined : "true"}
              disabled={!ready || !guard.armed}
              title={guard.armed ? undefined : T.locked}
              onPointerDown={() => ready && guard.press()}
              onClick={(e) => {
                if (ready && guard.allows(e)) void resume();
              }}
            >
              {ready && !guard.armed && (
                <Lock size={12} aria-hidden className="pointer-events-none flex-none" />
              )}
              {F.resume.go}
            </Button>
          </div>
        </div>
      }
    >
      <div ref={body} className="flex flex-col gap-3">
        {first && <p>{F.resume.from(title([...(first.inside ?? []), first.id].join("/")))}</p>}
        {moved && (
          <p role="alert" data-testid="flow-plan-changed" className="text-ui-warning">
            {F.confirm.changed}
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="break-words text-ui-danger">
            {F.confirm.failed}: {error}
          </p>
        )}
        {plan.changed.length > 0 && (
          <Alert color="warn">{F.resume.changed(plan.changed.length)}</Alert>
        )}
        {plan.removed.length > 0 && (
          <Alert color="warn">{F.resume.removed(list(plan.removed))}</Alert>
        )}
        <section className="flex flex-col gap-1">
          <h3 className="text-ui-sm font-semibold">{F.resume.kept}</h3>
          <ul className="list-disc pl-5" data-testid="flow-resume-kept">
            {plan.kept.map((id) => (
              <li key={id}>{title(id)}</li>
            ))}
          </ul>
          <p className="text-ui-sm break-keep text-ui-muted-foreground">
            {F.resume.keptAge(minutes)}
          </p>
        </section>
        <Changes changes={confirm.changes} T={T} phrases={phrases} resume={view} />
      </div>
    </Dialog>
  );
}
