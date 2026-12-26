// 첫 실행 확인 대화상자(17-m6-plan M6-07 ⑥ — 규칙은 run-confirm.ts · crates/pw-run/src/runs/confirm.rs).
//
// - 실행될 내용을 **가리지 않고** 보인다(M6-13 리뷰 B1 판정): 명령(argv)과 정의 본문(npm script)은 Host 가 준 그대로다. 가린 것은
//   env 의 값뿐이고 Host 가 가려서 준다(`pw_run::config::shown` — 승인 화면과 같은 부품). 명령에 비밀처럼 보이는 것이 있으면 경고만
//   단다.
// - 사슬(`before` · 복합 구성 — 17-m6-plan M6-21)이면 띄울 단계를 모두 차례대로 보인다(`steps` · `order`). `sql` 단계는 연결과
//   파일만 — 그 문장은 이 확인 뒤의 위험 확인이 보인다. `sql` 단계가 쓰는 연결들은 한 줄로 모아 보인다(`sqlConnections` — V1-18:
//   원격이면 이 실행 한 번에 그 연결들의 비밀이 나간다).
// - 처음 포커스는 [취소]다. Esc · 바깥 누르기도 취소다. 떠 있는 동안 창의 키맵은 쉰다(창 팝업 규칙).

import type { RunConfirmRequired, RunOrder, RunShown, RunShownSsh } from "@pitwall/rpc-client";
import { Download, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";

import { agentBlock, agentLine, hasHidden } from "../mcp/agent-text";
import { useMcpStrings } from "../mcp/strings";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { setRunConfirmAsker } from "./run-confirm";
import { useRunStrings } from "./strings";
import { TargetMachineLine, TargetMachineProvider } from "../checkout/machine-mark";

const CODE =
  "max-h-40 overflow-auto rounded-sm border border-ui-border bg-ui-background px-2 py-1 font-mono text-ui-sm break-all whitespace-pre-wrap select-text";

/** argv 한 칸을 사람이 읽을 꼴로(공백 · 따옴표가 있으면 작은따옴표로). 보이기만 한다 — 띄우는 것은 Host 의 argv 그대로다. */
export function shownArg(arg: string): string {
  if (arg !== "" && !/[\s'"\\$`]/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] items-start gap-2">
      <span className="text-ui-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 보이지 않는 문자를 드러낸 글. 줄이지 않는다. */
function Revealed({
  text,
  block = false,
  testId,
}: {
  text: string;
  block?: boolean;
  testId: string;
}) {
  const { invisible } = useMcpStrings().approval;
  const whole = Number.POSITIVE_INFINITY;
  // 여러 줄 글의 줄바꿈과 탭은 그대로 보이므로 숨은 것이 아니다.
  const hidden = hasHidden(block ? text.replace(/[\t\n]/g, "") : text);
  return (
    <>
      {block ? (
        <pre data-testid={testId} className={CODE}>
          {agentBlock(text, whole).text}
        </pre>
      ) : (
        <span data-testid={testId} className="font-mono break-all">
          {agentLine(text, whole)}
        </span>
      )}
      {hidden && (
        <span data-testid={`${testId}-invisible`} className="text-ui-warning">
          {" "}
          {invisible}
        </span>
      )}
    </>
  );
}

/** 원격 호스트에 보낼 명령의 내용(docs/design/24-ssh-commands-plan.md). 저장소의 구성이라 남이 쓴 글일 수 있다 — 승인 창처럼 드러낸다. */
function SshRows({ ssh }: { ssh: RunShownSsh }) {
  const T = useMcpStrings().approval.ssh;
  return (
    <>
      <Row label={T.address}>
        <Revealed text={ssh.address} testId="run-confirm-ssh-address" />
      </Row>
      <Row label={T.script}>
        <Revealed block text={ssh.script} testId="run-confirm-ssh-script" />
      </Row>
      {ssh.args.length > 0 && (
        <Row label={T.args}>
          <ol className="flex flex-col">
            {ssh.args.map((arg, i) => (
              <li key={i}>
                <span className="font-mono text-ui-muted-foreground">${i + 1}</span>{" "}
                <Revealed text={arg} testId="run-confirm-ssh-arg" />
              </li>
            ))}
          </ol>
        </Row>
      )}
      <Row label={T.timeout}>{T.seconds(ssh.timeoutSecs)}</Row>
    </>
  );
}

/** 띄울 구성 하나의 내용. */
function StepRows({ shown }: { shown: RunShown }) {
  const T = useRunStrings().confirm;
  return (
    <div className="flex flex-col gap-2 text-ui-sm">
      {shown.ssh ? (
        <SshRows ssh={shown.ssh} />
      ) : (
        <>
          <Row label={T.kind}>
            <span className="font-mono">{shown.kind}</span>
          </Row>
          <Row label={T.command}>
            <pre data-testid="run-confirm-command" className={CODE}>
              {shown.argv.map(shownArg).join(" ")}
            </pre>
          </Row>
          {shown.definition !== null && (
            <Row label={T.definition}>
              {shown.definitionSource !== null && (
                <p
                  data-testid="run-confirm-definition-source"
                  className="mb-0.5 font-mono text-ui-sm break-all text-ui-muted-foreground"
                >
                  {shown.definitionSource}
                </p>
              )}
              <pre data-testid="run-confirm-definition" className={CODE}>
                {shown.definition}
              </pre>
            </Row>
          )}
          <Row label={T.cwd}>
            <span data-testid="run-confirm-cwd" className="font-mono">
              {shown.cwd}
            </span>
          </Row>
        </>
      )}
      {shown.profile !== null && (
        <Row label={T.profile}>
          <span className="font-mono">{shown.profile}</span>
        </Row>
      )}
      <Row label={T.env}>
        {shown.env.length === 0 ? (
          <span className="text-ui-muted-foreground">{T.envNone}</span>
        ) : (
          <ul data-testid="run-confirm-env" className="flex flex-col font-mono">
            {shown.env.map((v) => (
              <li key={v.name} data-masked={v.masked} className="break-all">
                {v.name}={v.value}
                {v.masked && <span className="sr-only"> ({T.masked})</span>}
              </li>
            ))}
          </ul>
        )}
      </Row>
      {shown.envFiles.length > 0 && (
        <Row label={T.envFiles}>
          <ul className="flex flex-col font-mono">
            {shown.envFiles.map((f) => (
              <li key={f.path}>
                {f.path} <span className="text-ui-muted-foreground">sha256 {f.sha256}</span>
              </li>
            ))}
          </ul>
        </Row>
      )}
    </div>
  );
}

/** 사슬의 차례 한 줄: 구성의 이름을 이 언어의 말로 잇는다. */
export function orderLine(
  order: RunOrder,
  steps: readonly RunShown[],
  T: Pick<ReturnType<typeof useRunStrings>["confirm"], "orderThen" | "orderTogether">,
): string {
  const line = (node: RunOrder): string => {
    if (node.kind === "step") return steps[node.index]?.name ?? "?";
    const items = node.items.map((n) => (n.kind === "step" ? line(n) : `(${line(n)})`));
    return node.kind === "sequence"
      ? items.reduce((first, next) => T.orderThen(first, next))
      : T.orderTogether(items.join(", "));
  };
  return line(order);
}

export function RunConfirmDialog({
  shown,
  steps = [],
  order = null,
  sequence = null,
  title = null,
  sqlConnections = [],
  onAnswer,
}: {
  shown: RunShown;
  /** 사슬(`before` · 복합 구성)이면 띄울 단계 모두(띄우는 차례). */
  steps?: RunShown[];
  /** 앞 판의 Host(다른 머신의 Relay)가 준 영어 한 줄. `sequence` 가 있으면 쓰지 않는다. */
  order?: string | null;
  sequence?: RunOrder | null;
  /** 제목의 이름 — 사람이 고른 구성(사슬이면 Host 가 준다 — 복합 구성이면 그 이름). 없으면 `shown.name`. */
  title?: string | null;
  /** 사슬의 `sql` 단계가 쓰는 DB 연결(V1-18) — 원격이면 이 실행 한 번에 이 연결들의 비밀이 나간다. */
  sqlConnections?: string[];
  onAnswer(run: boolean): void;
}) {
  const R = useRunStrings();
  const T = R.confirm;
  const { ssh } = shown;
  const bodyId = useId();
  const inOrder = sequence ? orderLine(sequence, steps, T) : order;
  return (
    <Dialog
      size="lg"
      isDismissable
      testId="run-confirm-dialog"
      title={ssh ? R.confirmSsh.title(ssh.host) : T.title(title ?? shown.name)}
      aria-describedby={bodyId}
      onClose={() => onAnswer(false)}
      // 단추 차례와 처음 포커스([취소])를 바꾸지 않는다 — 손에 익은 누름이 허용이 되지 않게(21-ui-migration 「대화상자」 8).
      footer={
        <>
          <Button size="md" onClick={() => onAnswer(true)}>
            {T.run}
          </Button>
          <Button size="md" autoFocus onClick={() => onAnswer(false)}>
            {T.cancel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <TargetMachineLine />
        <p id={bodyId} className="text-ui-muted-foreground">
          {ssh?.production ? R.confirmSsh.production : T.body}
        </p>
        {shown.secretLooking && (
          <p
            role="alert"
            data-testid="run-confirm-secret"
            className="flex items-start gap-2 text-ui-sm text-ui-warning"
          >
            <TriangleAlert size={14} aria-hidden className="mt-0.5 flex-none" />
            {T.secretWarning}
          </p>
        )}
        {(shown.mayDownload || steps.some((s) => s.mayDownload)) && (
          <p data-testid="run-confirm-download" className="flex items-start gap-2 text-ui-sm">
            <Download size={14} aria-hidden className="mt-0.5 flex-none" />
            {T.mayDownload}
          </p>
        )}
        {steps.length > 0 ? (
          <>
            {inOrder !== null && (
              <p data-testid="run-confirm-order" className="text-ui-sm">
                <span className="text-ui-muted-foreground">{T.order} </span>
                <span>{inOrder}</span>
              </p>
            )}
            {sqlConnections.length > 0 && (
              <p data-testid="run-confirm-sql-connections" className="text-ui-sm">
                <span className="text-ui-muted-foreground">{T.sqlConnections} </span>
                <span className="font-mono">{sqlConnections.join(", ")}</span>
              </p>
            )}
            <ol data-testid="run-confirm-steps" className="flex flex-col gap-3">
              {steps.map((step, i) => (
                <li key={`${i}-${step.key}`} data-step={step.key} className="flex flex-col gap-1">
                  <p className="text-ui-sm font-semibold">
                    {i + 1}. {step.name}{" "}
                    <span className="font-mono text-ui-muted-foreground">({step.key})</span>
                  </p>
                  <StepRows shown={step} />
                </li>
              ))}
            </ol>
          </>
        ) : (
          <StepRows shown={shown} />
        )}
        {!shown.recordable && steps.length === 0 && (
          <p className="text-ui-sm text-ui-muted-foreground">{T.notRecorded}</p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * 이 창의 첫 실행 확인을 묻는 쪽을 두고 그 대화상자를 그린다. 한 번에 하나만 묻는다 — 떠 있는 동안 온 다른 질문은 취소로 답한다
 * (같은 클릭이 두 번 띄우지 않게).
 */
export function RunConfirmHost() {
  const [question, setQuestion] = useState<{
    data: RunConfirmRequired;
    machine: string;
    answer(run: boolean): void;
  }>();
  // 떠 있는 질문의 답. 이 컴포넌트가 사라지면 취소로 끝낸다 — 기다리는 쪽이 멈추지 않게.
  const open = useRef<(run: boolean) => void>(undefined);
  const ask = useCallback(
    (data: RunConfirmRequired, machine: string) =>
      new Promise<boolean>((resolve) => {
        if (open.current) {
          resolve(false);
          return;
        }
        const answer = (run: boolean) => {
          if (open.current !== answer) return;
          open.current = undefined;
          setQuestion(undefined);
          resolve(run);
        };
        open.current = answer;
        setQuestion({ data, machine, answer });
      }),
    [],
  );
  useEffect(() => {
    const unset = setRunConfirmAsker(ask);
    return () => {
      unset();
      open.current?.(false);
    };
  }, [ask]);
  // 문장의 머신은 그 실행이 도는 머신이다(요청이 싣는다 — 바깥 문맥의 대상 머신이 아니라).
  return question ? (
    <TargetMachineProvider machine={question.machine}>
      <RunConfirmDialog
        shown={question.data.shown}
        steps={question.data.steps}
        order={question.data.order}
        sequence={question.data.sequence}
        title={question.data.title}
        sqlConnections={question.data.sqlConnections ?? []}
        onAnswer={question.answer}
      />
    </TargetMachineProvider>
  ) : null;
}
