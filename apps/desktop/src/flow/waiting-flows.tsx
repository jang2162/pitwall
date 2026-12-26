// 현황의 「승인 대기」 에 함께 보일, 답을 기다리는 흐름(`flow.waiting`). 이름과 시한만 온다. 답은 그 프로젝트의 창에서만 되므로(Host 가 지킨다)
// 여기에는 가는 길만 있다.

import type { FlowWaiting, FlowWaitingItem, RpcClient } from "@pitwall/rpc-client";

import { agentLine } from "../mcp/agent-text";
import { clock } from "../mcp/clock";
import { useLatest } from "../mcp/waiting";
import { Button } from "../ui/button";
import { useFlowStrings } from "./strings";

const waitingOf = (client: RpcClient, signal: AbortSignal): AsyncIterable<FlowWaiting> =>
  client.stream("flow.waiting", null, { signal });

const NONE: readonly FlowWaitingItem[] = [];
export function useWaitingFlows(client: RpcClient | undefined): readonly FlowWaitingItem[] {
  return useLatest(client, waitingOf)?.items ?? NONE;
}

export function WaitingFlowLine({
  item,
  project,
  now,
  onGo,
}: {
  item: FlowWaitingItem;
  project: string;
  now: number;
  /** 그 프로젝트를 모르면 없다. */
  onGo: (() => void) | undefined;
}) {
  const F = useFlowStrings();
  const name = agentLine(item.name, 80);
  return (
    <li
      data-testid="overview-flow"
      data-run={item.runId}
      className="flex min-h-[30px] flex-wrap items-center gap-x-2 px-3 py-0.5"
    >
      <bdi className="w-[180px] flex-none truncate font-semibold max-[760px]:w-auto max-[760px]:max-w-full">
        {agentLine(project, 80)}
      </bdi>
      <bdi className="min-w-0 flex-1 basis-[220px] truncate">
        {F.ask.waiting(name)}
        <span className="text-ui-sm text-ui-muted-foreground">
          {" "}
          · {agentLine(item.stepName, 80)}
        </span>
      </bdi>
      <span className="text-ui-sm text-ui-muted-foreground tabular-nums">
        {F.ask.left(clock(item.expiresAt - now))}
      </span>
      {onGo && (
        <Button aria-label={`${F.ask.openProject}: ${name}`} onClick={onGo}>
          {F.ask.openProject}
        </Button>
      )}
    </li>
  );
}
