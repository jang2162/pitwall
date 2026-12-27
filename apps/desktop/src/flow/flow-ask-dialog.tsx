// 도는 흐름이 사람에게 묻는 것(docs/design/25-flow-plan.md 「확인 단계」): 확인 단계, 그리고 에이전트가 띄운 흐름에서 앞 단계의 값이 들어간 명령.
//
// 답에는 보이는 내용의 지문(`hash`)을 싣는다. 초점은 멈추는 쪽이고, 계속하는 단추는 잠근다(guard.ts). `Esc` 는 창만 닫는다 — 물음은 남아 실행
// 보기에서 다시 연다. 시한이 지나면 Host 가 멈춘다.

import type { FlowAsk } from "@pitwall/rpc-client";
import { Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AgentBlock, AgentLine } from "../mcp/agent-view";
import { clock } from "../mcp/clock";
import { useMcpStrings } from "../mcp/strings";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ReadOn, useReadToEnd } from "./read-to-end";
import { useGuard } from "./guard";
import { CommandView, sayValue, SshView } from "./plan-step";
import { useFlowStrings } from "./strings";

const WHOLE = Number.POSITIVE_INFINITY;

export function FlowAskDialog({
  ask,
  name,
  steps,
  onAnswer,
  onDismiss,
  epoch = 0,
  armDelayMs,
}: {
  ask: FlowAsk;
  /** 흐름의 이름. */
  name: string;
  /** 단계의 id 와 이름. 값의 자리를 말로 바꿀 때 쓴다. */
  steps: ReadonlyMap<string, string>;
  onAnswer(allow: boolean): void;
  onDismiss(): void;
  /** 다시 연 횟수 — 바뀌면 다시 잠근다. */
  epoch?: number;
  armDelayMs?: number;
}) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  const body = useRef<HTMLDivElement>(null);
  const guard = useGuard(body, epoch, armDelayMs);
  const reading = useReadToEnd(body, epoch);
  const open = guard.armed && reading.whole;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const command = ask.kind !== "confirm";
  return (
    <Dialog
      size="lg"
      testId="flow-ask"
      marks={{ "data-ask": ask.askId, "data-kind": ask.kind }}
      title={command ? F.ask.filledTitle : F.ask.title(name)}
      showCloseButton={false}
      onClose={onDismiss}
      footer={
        <div className="flex w-full flex-col gap-3">
          <ReadOn reading={reading} />
          <div className="flex items-center gap-2">
            <span className="flex-1 text-ui-sm text-ui-muted-foreground">
              {F.ask.left(clock(ask.expiresAt - now))}
            </span>
            <Button
              size="md"
              autoFocus
              data-answer="stop"
              onClick={(e) => {
                if (guard.denies(e)) onAnswer(false);
              }}
            >
              {command ? F.ask.deny : F.ask.stop}
            </Button>
            <Button
              size="md"
              data-answer="go"
              data-locked={guard.armed ? undefined : "true"}
              disabled={!open}
              title={guard.armed ? undefined : T.locked}
              onPointerDown={() => open && guard.press()}
              onClick={(e) => {
                if (open && guard.allows(e)) onAnswer(true);
              }}
            >
              {!guard.armed && (
                <Lock size={12} aria-hidden className="pointer-events-none flex-none" />
              )}
              {command ? F.ask.allow : F.ask.proceed}
            </Button>
          </div>
        </div>
      }
    >
      <div ref={body} className="flex flex-col gap-3">
        {command && <p className="break-keep">{F.ask.filled}</p>}
        <AgentLine text={ask.stepName} T={T} testId="flow-ask-step" />
        {ask.message !== null && (
          <AgentBlock text={ask.message} max={WHOLE} T={T} testId="flow-ask-message" />
        )}
        {ask.items.map((item, i) => (
          <div key={i} className="flex flex-col gap-1">
            <AgentLine
              text={sayValue(item.label, steps, F.value)}
              max={WHOLE}
              T={T}
              testId="flow-ask-label"
            />
            <AgentBlock
              text={item.text}
              max={WHOLE}
              T={T}
              testId="flow-ask-value"
              height="max-h-72"
            />
          </div>
        ))}
        {ask.command && <CommandView command={ask.command} />}
        {ask.ssh && <SshView ssh={ask.ssh} />}
      </div>
    </Dialog>
  );
}
