// 단계의 그림과 상태의 말. 그림(flow-graph.tsx) · 단계 목록 · 실행 보기가 함께 쓴다 — React Flow 를 들이지 않는다.

import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  Database,
  Hand,
  Loader,
  PlugZap,
  Server,
  SkipForward,
  Square,
  SquareTerminal,
  Workflow,
} from "lucide-react";

import { type ShownState, useFlowStrings } from "./strings";

export const TYPE_ICON = {
  query: Database,
  command: SquareTerminal,
  confirm: Hand,
  ssh: Server,
  flow: Workflow,
  unknown: CircleHelp,
} as const;

const STATE_ICON = {
  waiting: CircleDashed,
  running: Loader,
  connecting: PlugZap,
  done: CircleCheck,
  skipped: SkipForward,
  failed: CircleX,
  stopped: Square,
  asking: Hand,
  unknown: CircleHelp,
} as const;
const STATE_TONE: Record<ShownState, string> = {
  waiting: "text-ui-muted-foreground",
  running: "text-ui-accent-text",
  connecting: "text-ui-accent-text",
  done: "text-ui-foreground",
  skipped: "text-ui-muted-foreground",
  failed: "text-ui-danger",
  stopped: "text-ui-muted-foreground",
  asking: "text-ui-warning",
  unknown: "text-ui-warning",
};

export function StateText({ state, note }: { state: ShownState; note?: string }) {
  const F = useFlowStrings();
  const Icon = STATE_ICON[state];
  return (
    <span className={`flex items-center gap-1 text-ui-sm ${STATE_TONE[state]}`}>
      <Icon size={12} aria-hidden className="flex-none" />
      {F.run.state(state)}
      {note && <span className="truncate text-ui-muted-foreground">{note}</span>}
    </span>
  );
}
