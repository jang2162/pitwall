// 승인 창의 흐름 파일 변경을 그림으로도 보인다(시안). 글의 차이가 정본이고 그림은 덧붙이는 것이라, 읽지 못하면 그리지 않는다.
//
// 글을 단계로 읽는 것은 Host 다(`flow.edit` 에 고침 없이). 아무것도 저장하지 않는다. 이름은 에이전트가 적은 글이라 드러내어 그린다.

import type { FlowDraft } from "@pitwall/rpc-client";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import { agentLine } from "../mcp/agent-text";
import { FlowCanvas } from "./flow-canvas";
import type { Mark, NodeLook } from "./flow-graph";
import { flowHubStore } from "./flow-hub";
import { readFlow, type StepModel } from "./flow-model";
import { useFlowStrings } from "./strings";

export const isFlowFile = (path: string): boolean =>
  /(^|[\\/])\.pitwall[\\/]flow[\\/][^\\/]+(?<!\.layout)\.toml$/.test(path);

/** 앞뒤의 단계를 한 그림으로. 지운 단계도 남긴다. */
export function compared(
  before: readonly StepModel[],
  after: readonly StepModel[],
): { steps: StepModel[]; looks: Record<string, NodeLook> } {
  const was = new Map(before.map((s) => [s.id, s]));
  const now = new Set(after.map((s) => s.id));
  const looks: Record<string, NodeLook> = {};
  for (const s of after) {
    const old = was.get(s.id);
    const mark: Mark | undefined = !old
      ? "added"
      : JSON.stringify(old.raw) === JSON.stringify(s.raw)
        ? undefined
        : "changed";
    if (mark) looks[s.id] = { mark };
  }
  const gone = before.filter((s) => !now.has(s.id));
  for (const s of gone) looks[s.id] = { mark: "removed" };
  const steps = [...after, ...gone].map((s) => ({ ...s, title: agentLine(s.title, 80) }));
  return { steps, looks };
}

const NOWHERE = {};

export function FlowChange({ before, after }: { before: string | null; after: string | null }) {
  const F = useFlowStrings();
  const hub = useStore(flowHubStore, (s) => s.hub);
  const [read, setRead] = useState<{ before: StepModel[]; after: StepModel[] }>();
  useEffect(() => {
    if (!hub) return;
    let live = true;
    const steps = async (text: string | null) => {
      if (text === null) return [];
      const draft: FlowDraft = await hub.client.call("flow.edit", {
        ...hub.target,
        text,
        edits: [],
      });
      return readFlow(draft.model)?.steps ?? [];
    };
    Promise.all([steps(before), steps(after)]).then(
      ([b, a]) => {
        if (live) setRead({ before: b, after: a });
      },
      () => {
        if (live) setRead(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [hub, before, after]);
  const shown = useMemo(() => read && compared(read.before, read.after), [read]);
  if (!shown || shown.steps.length === 0) return null;
  return (
    <figure className="flex flex-col gap-1" data-testid="mcp-approval-flow">
      <figcaption className="text-ui-sm font-semibold">{F.approval.graph}</figcaption>
      <div className="h-72 rounded-sm border border-ui-border">
        <FlowCanvas
          label={F.approval.graph}
          steps={shown.steps}
          looks={shown.looks}
          places={NOWHERE}
          still
        />
      </div>
    </figure>
  );
}
