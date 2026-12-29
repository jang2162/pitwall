// 사람이 흐름을 돌리기 전의 확인(docs/design/25-flow-plan.md 「허락」). 입력값을 넣으면 Host 가 그 값으로 실제로 돌 내용(`flow.plan`)을 주고,
// [실행] 은 **보이는 그 내용의 지문**을 싣는다. 그사이 무엇이든 바뀌면 Host 가 돌리지 않고 새 내용을 준다 — 그것을 보이고 다시 잠근다.
//
// - 처음 초점은 [취소]다. 입력 칸에서 친 Enter 는 아무 일도 하지 않는다(fields.tsx 머리 주석).
// - 입력값이 바뀌면 새 내용이 올 때까지 [실행] 을 끈다. 옛 값으로 만든 내용을 보며 새 값을 허락하지 않게.

import { Alert, Checkbox, Field, TextInput } from "@develma/ui";
import { type FlowConfirm, RpcCallError, type RpcClient, type RunInfo } from "@pitwall/rpc-client";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ConnectionNameField } from "../db/safety/name-confirm";
import { Changes } from "../mcp/plan-changes";
import { useMcpStrings } from "../mcp/strings";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { LockLabel } from "../ui/lock-label";
import { ReadOn, useReadToEnd } from "./read-to-end";
import { DidNotRun } from "./did-not-run";
import { errorText } from "./flow-draft";
import type { InputModel } from "./flow-model";
import { useGuard } from "./guard";
import { firstInputs, type InputTexts, sentInputs } from "./inputs";
import { useFlowStrings } from "./strings";

/** `pw_flow::methods::CONFIRM_REQUIRED`. */
export const FLOW_CONFIRM_REQUIRED = 7201;
/** 입력을 멈춘 뒤 내용을 다시 묻기까지(밀리초). */
const PLAN_MS = 300;

/** 보여 줄 것이 바뀌었다는 답이면 그 내용. */
export function confirmOf(error: unknown): FlowConfirm | undefined {
  if (!(error instanceof RpcCallError) || error.code !== FLOW_CONFIRM_REQUIRED) return undefined;
  const data = error.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  return typeof data.hash === "string" && Array.isArray(data.changes)
    ? (data as unknown as FlowConfirm)
    : undefined;
}

export interface FlowRunDialogProps {
  calls: Pick<RpcClient, "call">;
  projectId: string;
  worktree?: string;
  flowId: string;
  name: string;
  inputs: readonly InputModel[];
  /** 앞 실행에서 되었는지 모르는 단계의 이름. 있으면 이어서 실행할 때처럼 사람이 확인했다고 해야 한다. */
  unsure?: string;
  onClose(): void;
  onStarted(run: RunInfo): void;
  /** 시험만 바꾼다. */
  armDelayMs?: number;
}

export function FlowRunDialog({
  calls,
  projectId,
  worktree,
  flowId,
  name,
  inputs,
  unsure,
  onClose,
  onStarted,
  armDelayMs,
}: FlowRunDialogProps) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  const phrases = useMemo(() => ({ "$ unchanged lines": T.unchangedLines }), [T]);
  const [texts, setTexts] = useState<InputTexts>(() => firstInputs(inputs));
  const sent = useMemo(() => sentInputs(inputs, texts), [inputs, texts]);
  /** 보이는 내용과, 그것을 만든 입력값. */
  const [shown, setShown] = useState<{ plan: FlowConfirm; texts: InputTexts }>();
  const [epoch, setEpoch] = useState(0);
  const [error, setError] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const described = useId();
  const guard = useGuard(body, epoch, armDelayMs);
  const reading = useReadToEnd(body, epoch);

  const target = useMemo(
    () => ({ projectId, worktree: worktree ?? null, id: flowId }),
    [projectId, worktree, flowId],
  );
  const put = (plan: FlowConfirm, from: InputTexts) => {
    setShown((before) => {
      if (before?.plan.hash !== plan.hash) setEpoch((n) => n + 1);
      return { plan, texts: from };
    });
    setError(undefined);
  };

  /** 다시 그려지기 전에 잇달아 누른 것도 한 번만 보낸다. */
  const sending = useRef(false);
  const first = useRef(true);
  useEffect(() => {
    if (sent.wrong.length > 0) return;
    let live = true;
    const ask = () =>
      calls.call("flow.plan", { ...target, inputs: sent.values }).then(
        (plan) => {
          if (live) put(plan, texts);
        },
        (e: unknown) => {
          if (live) setError(errorText(e));
        },
      );
    const timer = setTimeout(ask, first.current ? 0 : PLAN_MS);
    first.current = false;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [calls, target, sent, texts]);

  const plan = shown?.plan;
  const fresh = shown !== undefined && shown.texts === texts;
  const names = plan?.typeNames ?? [];
  const ready =
    fresh &&
    reading.whole &&
    !busy &&
    error === undefined &&
    sent.wrong.length === 0 &&
    (unsure === undefined || checked) &&
    names.every((n) => typed[n] === n);

  const run = async () => {
    if (!plan || sending.current) return;
    sending.current = true;
    setBusy(true);
    setChanged(false);
    try {
      onStarted(
        await calls.call("flow.run", {
          ...target,
          inputs: sent.values,
          confirmed: plan.hash,
          typed: names,
        }),
      );
    } catch (e) {
      const next = confirmOf(e);
      if (next) {
        put(next, texts);
        setTyped({});
        setChecked(false);
        setChanged(true);
      } else setError(errorText(e));
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      size="xl"
      testId="flow-run-confirm"
      title={F.confirm.title(name)}
      aria-describedby={described}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-col gap-3">
          {plan && fresh && <ReadOn reading={reading} />}
          {names.length > 0 && (
            <div className="flex max-h-[25vh] flex-col gap-2 overflow-y-auto">
              {names.map((n) => (
                <ConnectionNameField
                  key={n}
                  name={n}
                  typed={typed[n] ?? ""}
                  onTyped={(value) => setTyped((t) => ({ ...t, [n]: value }))}
                  onSubmit={() => undefined}
                  testId="flow-confirm-name"
                />
              ))}
            </div>
          )}
          {unsure !== undefined && (
            <DidNotRun step={unsure} checked={checked} onChange={setChecked} />
          )}
          <div className="flex items-center justify-end gap-2">
            {plan && !fresh && sent.wrong.length === 0 && error === undefined && (
              <span role="status" className="flex-1 text-ui-sm text-ui-muted-foreground">
                {F.confirm.inputsChanged}
              </span>
            )}
            <Button size="md" autoFocus data-answer="cancel" onClick={onClose}>
              {F.cancel}
            </Button>
            <Button
              size="md"
              data-answer="run"
              data-locked={guard.armed ? undefined : "true"}
              disabled={!ready || !guard.armed}
              title={guard.armed ? undefined : T.locked}
              onPointerDown={() => ready && guard.press()}
              onClick={(e) => {
                if (ready && guard.allows(e)) void run();
              }}
            >
              <LockLabel locked={ready && !guard.armed}>{F.confirm.run}</LockLabel>
            </Button>
          </div>
        </div>
      }
    >
      <div ref={body} className="flex flex-col gap-3">
        <div id={described}>
          {plan && (plan.writes || !plan.known) && (
            <Alert color="warn">{plan.writes ? F.confirm.writes : F.confirm.command}</Alert>
          )}
        </div>
        {changed && (
          <p role="alert" data-testid="flow-plan-changed" className="text-ui-warning">
            {F.confirm.changed}
          </p>
        )}
        {inputs.map((i) =>
          i.type === "boolean" ? (
            <Checkbox
              key={i.id}
              isSelected={texts[i.id] === "true"}
              onChange={(on: boolean) => setTexts((t) => ({ ...t, [i.id]: String(on) }))}
            >
              {i.label}
            </Checkbox>
          ) : (
            <Field
              key={i.id}
              label={i.label}
              isRequired={i.required}
              // 아직 비어 있는 칸은 틀린 것이 아니라 채울 것이다.
              isInvalid={sent.wrong.includes(i.id) && texts[i.id] !== ""}
              errorMessage={
                sent.wrong.includes(i.id) && texts[i.id] !== "" ? F.confirm.inputInvalid : undefined
              }
            >
              <TextInput
                size="sm"
                value={texts[i.id] ?? ""}
                spellCheck={false}
                onChange={(e) => setTexts((t) => ({ ...t, [i.id]: e.target.value }))}
              />
            </Field>
          ),
        )}
        {error !== undefined && (
          <p role="alert" data-testid="flow-plan-error" className="break-words text-ui-danger">
            {F.confirm.failed}: {error}
          </p>
        )}
        {plan && <Changes changes={plan.changes} T={T} phrases={phrases} />}
      </div>
    </Dialog>
  );
}
