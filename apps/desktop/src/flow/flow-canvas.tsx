// 그림을 열 때만 받는다. React Flow · dagre 는 압축 뒤 약 108 kB 라 창의 첫 묶음에 넣지 않는다.

import { lazy, Suspense } from "react";

import type { FlowGraphProps } from "./flow-graph";
import { useFlowStrings } from "./strings";

const FlowGraph = lazy(() => import("./flow-graph"));

export function FlowCanvas(props: FlowGraphProps) {
  const F = useFlowStrings();
  return (
    <Suspense fallback={<p className="p-3 text-ui-muted-foreground">{F.editor.loading}</p>}>
      <FlowGraph {...props} />
    </Suspense>
  );
}
