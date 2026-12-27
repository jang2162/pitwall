// 더할 수 있는 단계의 목록. 누르면 고른 단계 뒤에 잇고, 끌면 놓은 자리에 둔다.
//
// 끌기는 포인터 이벤트로 한다. 브라우저의 끌어다 놓기는 앱의 웹뷰에서 되지 않는다(네이티브가 파일 끌기를 받는다).

import { FileCode2, Play, Workflow } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Catalog } from "./flow-form";
import { STEP_KINDS, type StepKind } from "./flow-model";
import { TYPE_ICON } from "./step-look";
import { useFlowStrings } from "./strings";

export type NewStep =
  | { kind: StepKind }
  | { kind: "saved"; query: string; name: string; connection?: string }
  | { kind: "config"; config: string; name: string }
  | { kind: "call"; flow: string; name: string };

/** 이만큼(px) 움직여야 끌기다. */
const DRAG_PX = 4;
const ROW =
  "flex h-6 w-full touch-none items-center gap-1.5 rounded-sm px-1.5 text-left text-ui-sm hover:bg-ui-hover disabled:opacity-50";
const HEAD = "px-1.5 pt-2 pb-0.5 text-ui-sm font-semibold text-ui-muted-foreground";

function Item({
  icon,
  children,
  disabled,
  onAdd,
  onPlace,
}: {
  icon: ReactNode;
  children: string;
  disabled: boolean;
  onAdd(): void;
  onPlace(at: { x: number; y: number }): void;
}) {
  const F = useFlowStrings();
  const start = useRef<{ x: number; y: number }>(undefined);
  const dragged = useRef(false);
  const [at, setAt] = useState<{ x: number; y: number }>();
  const end = () => {
    start.current = undefined;
    setAt(undefined);
  };
  const button = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={button}
      type="button"
      title={F.editor.addHint}
      disabled={disabled}
      className={ROW}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        start.current = { x: e.clientX, y: e.clientY };
        dragged.current = false;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const from = start.current;
        if (!from) return;
        if (!dragged.current && Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_PX)
          return;
        dragged.current = true;
        setAt({ x: e.clientX, y: e.clientY });
      }}
      onPointerUp={(e) => {
        const moved = dragged.current;
        end();
        if (moved) onPlace({ x: e.clientX, y: e.clientY });
      }}
      onPointerCancel={end}
      onClick={() => {
        // 끌어다 놓은 뒤에도 누름이 온다.
        if (dragged.current) dragged.current = false;
        else onAdd();
      }}
    >
      {icon}
      <span className="truncate">{children}</span>
      {at &&
        createPortal(
          <span
            aria-hidden
            data-testid="flow-drag"
            style={{ left: at.x + 8, top: at.y + 8 }}
            className="pointer-events-none fixed z-50 rounded-sm border border-ui-accent bg-ui-panel px-2 py-1 text-ui-sm text-ui-foreground shadow-lg"
          >
            {children}
          </span>,
          button.current!.ownerDocument.body,
        )}
    </button>
  );
}

export function Palette({
  catalog,
  disabled,
  narrow = false,
  onAdd,
  onPlace,
}: {
  catalog: Catalog;
  disabled: boolean;
  /** 좁은 창: 그림이 없어 한 줄로 놓는다. */
  narrow?: boolean;
  onAdd(what: NewStep): void;
  onPlace(what: NewStep, at: { x: number; y: number }): void;
}) {
  const F = useFlowStrings();
  const item = (key: string, icon: ReactNode, name: string, what: NewStep) => (
    <Item
      key={key}
      icon={icon}
      disabled={disabled}
      onAdd={() => onAdd(what)}
      onPlace={(at) => (narrow ? onAdd(what) : onPlace(what, at))}
    >
      {name}
    </Item>
  );
  const kinds = STEP_KINDS.filter((k) => k !== "flow").map((kind) => {
    const Icon = TYPE_ICON[kind];
    return item(kind, <Icon size={13} aria-hidden className="flex-none" />, F.kind(kind), { kind });
  });
  if (narrow)
    return (
      <div role="group" aria-label={F.editor.add} className="flex border-b border-ui-border p-1">
        {kinds}
      </div>
    );
  return (
    <aside
      aria-label={F.editor.add}
      className="flex flex-1 flex-col overflow-auto bg-ui-panel p-1.5"
    >
      <h2 className={HEAD}>{F.editor.add}</h2>
      {kinds}
      {catalog.queries.length > 0 && <h2 className={HEAD}>{F.list.queries}</h2>}
      {catalog.queries.map((q) =>
        item(`q:${q.id}`, <FileCode2 size={13} aria-hidden className="flex-none" />, q.name, {
          kind: "saved",
          query: q.id,
          name: q.name,
          connection: q.connection ?? undefined,
        }),
      )}
      {catalog.flows.length > 0 && <h2 className={HEAD}>{F.editor.otherFlows}</h2>}
      {catalog.flows.map((f) =>
        item(`f:${f.id}`, <Workflow size={13} aria-hidden className="flex-none" />, f.name, {
          kind: "call",
          flow: f.id,
          name: f.name,
        }),
      )}
      {catalog.configs.length > 0 && <h2 className={HEAD}>{F.editor.configs}</h2>}
      {catalog.configs.map((c) =>
        item(`c:${c.id}`, <Play size={13} aria-hidden className="flex-none" />, c.name, {
          kind: "config",
          config: c.id,
          name: c.name,
        }),
      )}
    </aside>
  );
}
