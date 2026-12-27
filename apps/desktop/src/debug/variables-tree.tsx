// 변수 · 워치 나무(17-m6-plan M6-18 ②). 자식은 **펼칠 때만** 읽는다(`debug.variables` — 쪽 단위, 기본 100). 처음에는 범위(또는 워치
// 결과)의 줄만 그리고 아무것도 읽지 않는다.
//
// 값은 디버그 대상이 정한 글이다 — 한 줄 칸에 보이게 바꿔 자르고(value-text.ts `oneLine`), 풍선 도움말에는 더 긴 상한으로 싣는다.
// 깊이는 `MAX_DEPTH` 까지(순환 참조를 끝없이 펼치지 않게 — 그 아래는 「너무 깊다」), 한 노드의 자식은 쪽마다 「n개 더」 로 이어 읽는다.

import type { DebugVariable, DebugVariables } from "@pitwall/rpc-client";
import { useMemo, useRef, useState } from "react";

import { FOCUS_RING_INSET } from "../ui/focus-ring";
import { NOTHING, type Picked } from "../ui/tree/selection";
import { TreeArrow, treePadding, treeRowClass } from "../ui/tree/tree-row";
import { type TreeItem, useTree } from "../ui/tree/use-tree";
import type { DebugStrings } from "./strings";
import { cappedText, oneLine } from "./value-text";

/** 한 쪽의 크기. */
export const PAGE = 100;
/** 펼칠 수 있는 깊이. */
export const MAX_DEPTH = 32;

export interface TreeNode {
  name: string;
  value?: string;
  type?: string | null;
  variablesReference: number;
  /** 아는 자식 수(이름 · 번호). 쪽을 더 읽을지 가른다. */
  namedVariables?: number | null;
  indexedVariables?: number | null;
}

export type LoadPage = (
  variablesReference: number,
  start: number,
  count: number,
) => Promise<DebugVariables>;

export function fromVariable(v: DebugVariable): TreeNode {
  return {
    name: v.name,
    value: v.value,
    type: v.type,
    variablesReference: v.variablesReference,
    namedVariables: v.namedVariables,
    indexedVariables: v.indexedVariables,
  };
}

interface Children {
  items: readonly TreeNode[];
  /** 마지막 쪽이 가득 찼다 — 더 있을 수 있다. */
  more: boolean;
  loading: boolean;
  error?: string;
}

type Row = TreeItem &
  (
    | { readonly kind: "node"; readonly node: TreeNode }
    | { readonly kind: "note"; readonly text: string }
    | { readonly kind: "more"; readonly parent: string; readonly node: TreeNode }
  );

/** 펼친 줄. 열쇠는 부모부터의 차례와 이름이다 — 한 노드에 같은 이름이 여럿일 수 있다. */
function rowsOf(
  roots: readonly TreeNode[],
  open: ReadonlySet<string>,
  read: ReadonlyMap<string, Children>,
  T: DebugStrings,
): Row[] {
  const rows: Row[] = [];
  const visit = (node: TreeNode, key: string, depth: number) => {
    const shown = open.has(key);
    const label = oneLine(node.name).text;
    rows.push({
      kind: "node",
      key,
      depth,
      label,
      node,
      open: node.variablesReference > 0 ? shown : undefined,
    });
    if (!shown || node.variablesReference <= 0) return;
    const note = (what: string, text: string) =>
      rows.push({ kind: "note", key: `${key}\n${what}`, depth: depth + 1, label: text, text });
    if (depth + 1 >= MAX_DEPTH) return void note("deep", T.tooDeep);
    const children = read.get(key);
    children?.items.forEach((child, i) => visit(child, `${key}\n${i}:${child.name}`, depth + 1));
    if (children?.error) note("error", T.readFailed(children.error));
    if (children?.more && !children.loading)
      rows.push({
        kind: "more",
        key: `${key}\nmore`,
        depth: depth + 1,
        label: T.more(PAGE),
        parent: key,
        node,
      });
  };
  roots.forEach((node, i) => visit(node, `${i}:${node.name}`, 0));
  return rows;
}

export function VariablesTree({
  roots,
  load,
  T,
  label,
}: {
  roots: readonly TreeNode[];
  load: LoadPage;
  T: DebugStrings;
  label: string;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [read, setRead] = useState<ReadonlyMap<string, Children>>(new Map());
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const tree = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(roots, open, read, T), [roots, open, read, T]);

  const readPage = (key: string, node: TreeNode) => {
    const start = read.get(key)?.items.length ?? 0;
    const change = (next: (now: Children) => Children) =>
      setRead((all) =>
        new Map(all).set(key, next(all.get(key) ?? { items: [], more: false, loading: true })),
      );
    change((c) => ({ items: c.items, more: false, loading: true }));
    load(node.variablesReference, start, PAGE)
      .then((page) =>
        change((c) => ({
          items: [...c.items, ...page.variables.map(fromVariable)],
          more: page.variables.length >= page.count,
          loading: false,
        })),
      )
      .catch((e: unknown) =>
        change((c) => ({
          items: c.items,
          more: false,
          loading: false,
          error: e instanceof Error ? e.message : String(e),
        })),
      );
  };

  const ui = useTree({
    items: rows,
    picked,
    onPick: setPicked,
    scroller: tree,
    rowHeight: 18,
    scrollTo: (index) => tree.current?.children[index]?.scrollIntoView({ block: "nearest" }),
    onToggle: (key, shown) => {
      setOpen((now) => {
        const next = new Set(now);
        if (shown) next.add(key);
        else next.delete(key);
        return next;
      });
      const row = rows.find((r) => r.key === key);
      if (shown && row?.kind === "node" && row.depth + 1 < MAX_DEPTH && !read.has(key))
        readPage(key, row.node);
    },
    onActivate: (key) => {
      const index = rows.findIndex((r) => r.key === key);
      const row = rows[index];
      if (row?.kind === "more") readPage(row.parent, row.node);
      else ui.toggle(index);
    },
  });

  return (
    <div className="relative min-w-0">
      {ui.searchBox}
      <div
        ref={tree}
        aria-label={label}
        {...ui.treeProps}
        className={`font-mono text-ui-sm ${FOCUS_RING_INSET}`}
      >
        {rows.map((row, index) => {
          const look = {
            ...ui.rowProps(index),
            style: { paddingLeft: treePadding(row.depth, 4) },
            className: `flex min-w-0 cursor-default items-center gap-1 py-px pr-1 ${treeRowClass({ picked: ui.isPicked(row.key), lead: index === ui.leadIndex })}`,
          };
          if (row.kind !== "node")
            return (
              <div {...look} key={row.key}>
                <TreeArrow open={undefined} />
                {row.kind === "note" ? (
                  <span className="text-ui-muted-foreground">{row.text}</span>
                ) : (
                  <span
                    data-variables-more=""
                    className="text-ui-accent-text hover:underline"
                    onClick={() => readPage(row.parent, row.node)}
                  >
                    {row.label}
                  </span>
                )}
              </div>
            );
          const { node } = row;
          const value = node.value === undefined ? undefined : oneLine(node.value);
          return (
            <div
              {...look}
              key={row.key}
              data-variable={node.name}
              title={node.value === undefined ? undefined : cappedText(node.value).text}
            >
              <TreeArrow open={row.open} {...ui.toggleProps(index)} />
              <span className="flex-none font-medium">{row.label}</span>
              {value && (
                <>
                  <span className="flex-none text-ui-muted-foreground">=</span>
                  <span className="min-w-0 truncate">{value.text}</span>
                  {value.cut && <span className="flex-none text-ui-muted-foreground">…</span>}
                </>
              )}
              {node.type && (
                <span className="ml-auto flex-none truncate pl-2 text-ui-muted-foreground">
                  {oneLine(node.type).text}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
