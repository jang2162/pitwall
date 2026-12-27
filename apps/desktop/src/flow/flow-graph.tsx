// 흐름의 그림(docs/design/25-flow-plan.md 「편집」). React Flow 를 쓰는 자리는 이 파일뿐이고, 열 때만 받는다(flow-canvas.tsx).
//
// - 그림이 정본이 아니다. 놓인 자리만 여기서 쥐고, 잇기 · 끊기 · 지우기는 밖에 알려 글이 바뀐 뒤 다시 그린다.
// - 출처 표시(React Flow)는 남긴다.
// - 상태를 색만으로 나타내지 않는다: 그림마다 말이 있고, 노드의 낭독 이름에도 든다.

import "@xyflow/react/dist/style.css";

import dagre from "@dagrejs/dagre";
import {
  Background,
  Controls,
  type Edge,
  Handle,
  type Node,
  type OnNodesChange,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { Places } from "./flow-draft";
import { type StepModel, wouldCircle } from "./flow-model";
import { StateText, TYPE_ICON } from "./step-look";
import { type FlowStrings, type ShownState, useFlowStrings } from "./strings";
import { FOCUS_RING_INSET } from "../ui/focus-ring";
import { pageDocument } from "../window/app-windows";

export type Mark = "added" | "changed" | "removed";
export interface NodeLook {
  state?: ShownState;
  note?: string;
  problems?: number;
  mark?: Mark;
}
interface Data extends Record<string, unknown>, NodeLook {
  step: StepModel;
  detail: string;
}

const WIDTH = 216;
const HEIGHT = 74;
/** 자리를 적는 것을 미루는 시간(밀리초) — 화살표 키로 옮기면 한 칸마다 온다. */
const PLACE_MS = 300;

/** 앞 단계가 위로 오게 놓은 자리. */
export function arranged(steps: readonly StepModel[]): Places {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 48 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const s of steps) g.setNode(s.id, { width: WIDTH, height: HEIGHT });
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) for (const n of s.needs) if (ids.has(n)) g.setEdge(n, s.id);
  dagre.layout(g);
  return Object.fromEntries(
    steps.map((s) => {
      const { x, y } = g.node(s.id);
      return [s.id, { x: Math.round(x - WIDTH / 2), y: Math.round(y - HEIGHT / 2) }];
    }),
  );
}

/** 적힌 자리를 쓰고, 자리가 없는 단계는 맨 아래에 차례로 놓는다. 하나도 없으면 정렬한다. */
export function placed(steps: readonly StepModel[], places: Places): Places {
  const known = steps.filter((s) => places[s.id]);
  if (known.length === 0) return arranged(steps);
  let bottom = Math.max(...known.map((s) => places[s.id]!.y));
  const left = Math.min(...known.map((s) => places[s.id]!.x));
  return Object.fromEntries(
    steps.map((s) => [s.id, places[s.id] ?? { x: left, y: (bottom += HEIGHT + 48) }]),
  );
}

const MARK_BORDER: Record<Mark, string> = {
  added: "border-git-added border-dashed",
  changed: "border-ui-warning",
  removed: "border-ui-danger border-dashed opacity-70",
};
const MARK_TEXT: Record<Mark, string> = {
  added: "text-git-added",
  changed: "text-ui-warning",
  removed: "text-ui-danger",
};

const StepNode = memo(function StepNode({ data, selected }: NodeProps<Node<Data>>) {
  const F = useFlowStrings();
  const { step, detail, state, note, problems = 0, mark } = data;
  const Icon = TYPE_ICON[step.kind];
  const border = mark
    ? MARK_BORDER[mark]
    : problems > 0
      ? "border-ui-danger"
      : selected
        ? "border-ui-accent ring-1 ring-ui-accent"
        : "border-ui-border";
  return (
    <div
      className={`w-[216px] rounded-md border bg-ui-background px-2.5 py-2 text-left text-ui-base text-ui-foreground ${border}`}
    >
      <Handle type="target" position={Position.Top} className="!size-2.5" />
      <div className="flex items-center gap-1.5">
        <Icon size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-semibold">{step.title}</span>
        {mark && (
          <span className={`flex-none text-ui-sm font-semibold ${MARK_TEXT[mark]}`}>
            {F.approval.mark(mark)}
          </span>
        )}
      </div>
      <div className="mt-0.5 truncate text-ui-sm text-ui-muted-foreground">
        {F.kind(step.kind)}
        {detail && ` · ${detail}`}
      </div>
      {step.writes && !state && <div className="mt-0.5 text-ui-sm text-ui-warning">{F.writes}</div>}
      {problems > 0 && (
        <div className="mt-0.5 text-ui-sm text-ui-danger">{F.editor.problems(problems)}</div>
      )}
      {state && (
        <div className="mt-1">
          <StateText state={state} note={note} />
        </div>
      )}
      <Handle type="source" position={Position.Bottom} className="!size-2.5" />
    </div>
  );
});
const nodeTypes = { step: StepNode };

/** 노드의 낭독 이름: 이름, 종류, 그리고 색으로만 보이던 것. */
export function nodeLabel(step: StepModel, look: NodeLook, F: FlowStrings): string {
  return [
    step.title,
    F.kind(step.kind),
    step.writes ? F.writes : "",
    look.mark ? F.approval.mark(look.mark) : "",
    look.state ? F.run.state(look.state) : "",
    look.note ?? "",
    look.problems ? F.editor.problems(look.problems) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** 앱의 테마(OS 가 아니라 사람이 고른 것 — theme/adapters.ts 의 `data-theme`). */
const root = () => pageDocument.documentElement;
function watchTheme(onChange: () => void) {
  const seen = new MutationObserver(onChange);
  seen.observe(root(), { attributes: true, attributeFilter: ["data-theme"] });
  return () => seen.disconnect();
}
const useDark = () => useSyncExternalStore(watchTheme, () => root().dataset.theme === "dark");

export interface FlowGraphProps {
  steps: readonly StepModel[];
  places: Places;
  looks?: Readonly<Record<string, NodeLook>>;
  details?: Readonly<Record<string, string>>;
  selected?: string;
  label: string;
  /** 보기만 한다: 옮기거나 잇지 못한다. */
  still?: boolean;
  onSelect?(id: string | undefined): void;
  /** 단계를 옮겼다. 보이는 모든 단계의 자리다 — 옮긴 것만 적으면 자리가 없던 나머지를 그 아래에 새로 놓는다([`placed`]). */
  onPlaces?(places: Places): void;
  onConnect?(from: string, to: string): void;
  /** 되돌아오는 선을 이으려 했다. */
  onCircle?(): void;
  /** 지운 단계와, 지운 단계에 붙지 않은 끊은 선. */
  onRemove?(steps: string[], lines: { from: string; to: string }[]): void;
  onReady?(view: GraphView): void;
}

/** 끌어다 놓을 때 쓴다. */
export interface GraphView {
  /** 화면의 자리를 그림의 자리로. */
  toPlace(at: { x: number; y: number }): { x: number; y: number };
  /** 지금 보이는 모든 단계의 자리. */
  places(): Places;
}

// 기본값을 매번 새로 만들면 노드를 다시 만드는 일이 끝나지 않는다.
const NO_LOOKS: Readonly<Record<string, NodeLook>> = {};
const NO_DETAILS: Readonly<Record<string, string>> = {};

export default function FlowGraph({
  steps,
  places,
  looks = NO_LOOKS,
  details = NO_DETAILS,
  selected,
  label,
  still = false,
  onSelect,
  onPlaces,
  onConnect,
  onCircle,
  onRemove,
  onReady,
}: FlowGraphProps) {
  const F = useFlowStrings();
  const dark = useDark();
  const build = useCallback((): Node<Data>[] => {
    const at = placed(steps, places);
    return steps.map((step) => ({
      id: step.id,
      type: "step",
      position: at[step.id]!,
      selected: step.id === selected,
      ariaLabel: nodeLabel(step, looks[step.id] ?? {}, F),
      data: { step, detail: details[step.id] ?? "", ...looks[step.id] },
    }));
  }, [steps, places, looks, details, selected, F]);
  const [nodes, setNodes] = useState(build);
  // 잰 크기를 버리면 선이 한 번 사라졌다 그려진다. 앞의 노드에서 이어받는다.
  useEffect(() => {
    setNodes((before) => {
      const old = new Map(before.map((n) => [n.id, n]));
      return build().map((n) => {
        const was = old.get(n.id);
        return was
          ? { ...n, measured: was.measured, ...(was.dragging && { position: was.position }) }
          : n;
      });
    });
  }, [build]);

  const edges = useMemo<Edge[]>(() => {
    const names = new Map(steps.map((s) => [s.id, s.title]));
    return steps.flatMap((s) =>
      s.needs
        .filter((n) => names.has(n))
        .map((n) => ({
          id: `${n}->${s.id}`,
          source: n,
          target: s.id,
          ariaLabel: `${names.get(n)} → ${s.title}`,
          style: looks[s.id]?.mark === "removed" ? { strokeDasharray: "4 4" } : undefined,
        })),
    );
  }, [steps, looks]);
  const [cut, setCut] = useState<ReadonlySet<string>>(new Set());
  const shownEdges = useMemo(
    () => edges.map((e) => (cut.has(e.id) ? { ...e, selected: true } : e)),
    [edges, cut],
  );

  const instance = useRef<ReactFlowInstance<Node<Data>, Edge>>(undefined);
  const latest = useRef(nodes);
  latest.current = nodes;
  const shown = useCallback(
    (): Places =>
      Object.fromEntries(
        latest.current.map((n) => [
          n.id,
          { x: Math.round(n.position.x), y: Math.round(n.position.y) },
        ]),
      ),
    [],
  );
  const moved = useRef<Places>({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = moved.current;
    moved.current = {};
    if (Object.keys(next).length > 0) onPlaces?.({ ...shown(), ...next });
  }, [onPlaces, shown]);
  // 닫기 직전에 옮긴 것도 적는다.
  const last = useRef(flush);
  last.current = flush;
  useEffect(() => () => last.current(), []);

  const onNodesChange: OnNodesChange<Node<Data>> = (changes) => {
    // 지우기는 글이 바뀐 뒤에 온다. 여기서 빼면 거절된 지우기도 지워진 것처럼 보인다.
    setNodes((now) => {
      const next = changes.applyTo(now);
      const kept = new Set(next.map((n) => n.id));
      return kept.size === now.length ? next : [...next, ...now.filter((n) => !kept.has(n.id))];
    });
    for (const c of changes.getByType("select")) if (c.selected) onSelect?.(c.id);
    for (const c of changes.getByType("position"))
      if (c.position && !c.dragging)
        moved.current[c.id] = { x: Math.round(c.position.x), y: Math.round(c.position.y) };
    if (Object.keys(moved.current).length > 0) {
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, PLACE_MS);
    }
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={shownEdges}
      nodeTypes={nodeTypes}
      aria-label={label}
      ariaLabelConfig={{
        "node.a11yDescription.default": F.aria.node,
        "node.a11yDescription.keyboardDisabled": F.aria.node,
        "node.a11yDescription.ariaLiveMessage": ({ x, y }) =>
          F.aria.moved(Math.round(x), Math.round(y)),
        "edge.a11yDescription.default": F.aria.edge,
        "controls.ariaLabel": F.aria.controls,
        "controls.zoomIn.ariaLabel": F.aria.zoomIn,
        "controls.zoomOut.ariaLabel": F.aria.zoomOut,
        "controls.fitView.ariaLabel": F.aria.fit,
        "handle.ariaLabel": F.aria.handle,
      }}
      fitView
      fitViewOptions={{ maxZoom: 1, padding: "24px" }}
      minZoom={0.1}
      forceColorMode={dark ? "dark" : "light"}
      nodesDraggable={!still}
      nodesConnectable={!still}
      // 라이브러리는 본 창의 문서에서 듣는다: 새 창으로 옮긴 흐름에서는 지우지 못하고, 다른 곳에서 누른 ⌫ 에는 지운다. 그림 안의 키만 직접 듣는다.
      deleteKeyCode={null}
      tabIndex={-1}
      className={FOCUS_RING_INSET}
      onKeyDown={(e) => {
        if (still || (e.key !== "Backspace" && e.key !== "Delete")) return;
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
        const graph = instance.current;
        if (!graph) return;
        e.preventDefault();
        e.stopPropagation();
        // 지운 것이 포커스를 갖고 있었다. 그림에 남겨 두어야 이어서 누른 되돌리기가 여기로 온다.
        e.currentTarget.focus({ preventScroll: true });
        void graph.deleteElements({
          nodes: graph.getNodes().filter((n) => n.selected),
          edges: graph.getEdges().filter((x) => x.selected),
        });
      }}
      onNodesChange={onNodesChange}
      onEdgesChange={(changes) =>
        setCut((now) => {
          const next = new Set(now);
          for (const c of changes.getByType("select")) {
            if (c.selected) next.add(c.id);
            else next.delete(c.id);
          }
          return next;
        })
      }
      onPaneClick={() => onSelect?.(undefined)}
      isValidConnection={(c) => !wouldCircle(steps, c.source, c.target)}
      onConnect={(c) => onConnect?.(c.source, c.target)}
      onConnectEnd={(_, end) => {
        if (end.isValid === false && end.toNode && end.fromNode) onCircle?.();
      }}
      onDelete={({ nodes: gone, edges: lines }) => {
        const ids = new Set(gone.map((n) => n.id));
        setCut(new Set());
        onRemove?.(
          [...ids],
          lines
            .filter((e) => !ids.has(e.source) && !ids.has(e.target))
            .map((e) => ({ from: e.source, to: e.target })),
        );
      }}
      onInit={(flow: ReactFlowInstance<Node<Data>, Edge>) => {
        instance.current = flow;
        onReady?.({ toPlace: (at) => flow.screenToFlowPosition(at), places: shown });
      }}
    >
      <Background gap={16} />
      {!still && <Controls showInteractive={false} orientation="horizontal" />}
    </ReactFlow>
  );
}
