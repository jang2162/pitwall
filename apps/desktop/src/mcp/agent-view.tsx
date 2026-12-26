// 사람이 보고 허용하는 자리에서 에이전트가 쓴 글을 그리는 칸(규칙은 agent-text.ts). 승인 창과 흐름의 실행 확인이 함께 쓴다.

import { agentBlock, agentLine, BLOCK_CHARS, hasHidden } from "./agent-text";
import type { McpStrings } from "./strings";

type AgentViewStrings = Pick<McpStrings["approval"], "invisible" | "textCut">;

export const AGENT_BOX =
  "rounded-sm border border-ui-border bg-ui-background px-2 py-1 font-mono text-ui-sm select-text";

/** 한 줄 자리의 에이전트 글. 보이지 않는 글자가 있었으면 표지를 단다. */
export function AgentLine({
  text,
  max,
  T,
  testId,
}: {
  text: string;
  max?: number;
  T: AgentViewStrings;
  testId: string;
}) {
  const hidden = hasHidden(text);
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-1">
      <span data-testid={testId} className={`${AGENT_BOX} min-w-0 break-all`}>
        {agentLine(text, max)}
      </span>
      {hidden && (
        <span data-testid={`${testId}-invisible`} className="text-ui-sm text-ui-warning">
          {T.invisible}
        </span>
      )}
    </span>
  );
}

/** 여러 줄 자리의 에이전트 글(높이를 묶고 그 안에서 굴린다). */
export function AgentBlock({
  text,
  max,
  T,
  testId,
  height = "max-h-40",
}: {
  text: string;
  max?: number;
  T: AgentViewStrings;
  testId: string;
  height?: string;
}) {
  const shown = agentBlock(text, max);
  return (
    <div className="flex flex-col gap-0.5">
      <pre
        data-testid={testId}
        className={`${AGENT_BOX} ${height} overflow-auto break-all whitespace-pre-wrap`}
      >
        {shown.text}
      </pre>
      {shown.cut && (
        <span className="text-ui-sm text-ui-muted-foreground">{T.textCut(max ?? BLOCK_CHARS)}</span>
      )}
    </div>
  );
}
