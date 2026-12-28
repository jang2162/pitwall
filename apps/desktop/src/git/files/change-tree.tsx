// 바뀐 파일 트리 — Git 로그의 커밋 상세(합친 변경 포함) · 커밋 상세 탭 · 두 커밋 비교 탭이 함께 쓴다(10-ui.md 「파일 목록」).
//
// - 폴더로 묶고 하나뿐인 하위 폴더는 이어 붙인다(`src/git`). 폴더도 파일과 같은 줄이다: 고르고, 여럿에 넣고, 메뉴를 연다. 폴더를 고르면
//   동작은 그 안의 모든 파일에 닿는다 — 접혀 있어도. 그래서 폴더마다 파일 수를 적고, 펼친 폴더의 안은 옅게 칠한다.
// - 키보드와 고르기는 ui/tree, 우클릭 메뉴와 단축키는 file-menu.tsx 다. 행이 많아도 보이는 것만 그린다(TanStack Virtual).

import type { DiffFile } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Folder, FolderOpen } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { useProjectStrings } from "../../layout/strings";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../../ui/focus-ring";
import { type PathNode, pathTree } from "../../ui/tree/path-tree";
import { NOTHING, type Picked } from "../../ui/tree/selection";
import { TREE_ROW, TreeArrow, treePadding, treeRowClass } from "../../ui/tree/tree-row";
import { type TreeItem, useTree } from "../../ui/tree/use-tree";
import { type ListedFile, useFileList } from "./file-menu";

/** 트리에 두는 파일: 단일 커밋의 `DiffFile` 과 합친 변경의 `CombinedFile` 이 함께 갖는 칸. */
export type TreeFile = Pick<DiffFile, "status" | "path" | "oldPath" | "generated">;

const STATUS: Record<DiffFile["status"], { letter: string; tone: string }> = {
  added: { letter: "A", tone: "text-git-added" },
  modified: { letter: "M", tone: "text-git-modified" },
  deleted: { letter: "D", tone: "text-git-deleted" },
  renamed: { letter: "R", tone: "text-git-renamed" },
  typeChanged: { letter: "T", tone: "text-git-modified" },
};

/** 파일들의 트리와 줄의 열쇠. */
export function changeTree<F extends TreeFile>(files: readonly F[]) {
  const tree = pathTree(files, (f) => f.path);
  // UTF-8 이 아닌 이름은 다른 파일이라도 같은 글이 될 수 있다.
  const used = new Map<string, number>();
  const keys = tree.leaves.map(({ path }) => {
    const n = used.get(path) ?? 0;
    used.set(path, n + 1);
    return n === 0 ? `f:${path}` : `f:${path}\0${n}`;
  });
  const keyOf = (node: PathNode<F>) =>
    node.kind === "folder" ? `d:${node.path}` : keys[node.index]!;
  return {
    ...tree,
    keyOf,
    /** 고른 줄이 닿는 파일(보이는 차례). 고른 폴더면 그 안의 것 모두다. */
    reached(selected: ReadonlySet<string>): F[] {
      const inside = new Set<number>();
      for (const node of tree.rows(new Set()))
        if (selected.has(keyOf(node))) {
          if (node.kind === "leaf") inside.add(node.index);
          else for (let i = node.start; i < node.end; i++) inside.add(i);
        }
      return tree.leaves.filter((_, i) => inside.has(i));
    },
  };
}

export function ChangeTree<F extends TreeFile>({
  files,
  label,
  worktree,
  listed,
  marks,
  generated,
  initial,
  onLead,
  onOpen,
}: {
  files: readonly F[];
  /** 트리의 접근성 이름. */
  label: string;
  worktree: string | undefined;
  /** 메뉴 · 단축키가 그 파일로 할 수 있는 일(file-menu.tsx). */
  listed(file: F): ListedFile;
  /** 상태 글자의 자리: 이름 앞 · 줄 끝. */
  marks: "start" | "end";
  /** 생성 파일의 꼬리표(줄 끝). 없으면 흐리게만 한다. */
  generated?: string;
  /** 처음에 고를 파일의 경로. */
  initial?: string | undefined;
  /** 지금 줄이 다른 파일로 바뀌었다. */
  onLead?(file: F): void;
  /** 더블클릭 · Enter. */
  onOpen?(file: F): void;
}) {
  const F = useProjectStrings().git.files;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const tree = useMemo(() => changeTree(files), [files]);
  const { nodes, items, byKey } = useMemo(() => {
    const nodes = tree.rows(collapsed);
    const items = nodes.map((node): TreeItem => ({
      key: tree.keyOf(node),
      depth: node.depth,
      label: node.name,
      ...(node.kind === "folder" && { open: !collapsed.has(node.path) }),
    }));
    return { nodes, items, byKey: new Map(items.map((item, i) => [item.key, nodes[i]!])) };
  }, [tree, collapsed]);
  const [state, setState] = useState<Picked>(() => {
    const key = `f:${initial}`;
    return byKey.has(key) ? { selected: [key], anchor: key, lead: key } : NOTHING;
  });
  const scroller = useRef<HTMLDivElement>(null);
  const request = (of: Picked) => ({
    files: tree.reached(new Set(of.selected)).map(listed),
    rows: nodes
      .filter((node) => of.selected.includes(tree.keyOf(node)))
      .map((node) => (node.kind === "folder" ? node.path : node.item.path)),
    worktree,
  });
  const ui = useTree({
    items,
    picked: state,
    onPick: (next) => {
      setState(next);
      const node = byKey.get(next.lead ?? "");
      if (node?.kind === "leaf" && next.lead !== ui.picked.lead) onLead?.(node.item);
    },
    scroller,
    rowHeight: TREE_ROW,
    scrollTo: (index) => virtual.scrollToIndex(index),
    onToggle: (key, open) =>
      setCollapsed((s) => {
        const next = new Set(s);
        if (open) next.delete(key.slice(2));
        else next.add(key.slice(2));
        return next;
      }),
    onActivate: (key) => {
      const node = byKey.get(key);
      if (node?.kind === "leaf") onOpen?.(node.item);
      else ui.toggle(items.findIndex((i) => i.key === key));
    },
    onMenu: (e, row) => list.openMenu(e, row),
  });
  const list = useFileList(() => request(ui.picked), ui.pickEverything);
  const virtual = useVirtualizer({
    count: nodes.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => TREE_ROW,
    overscan: 10,
    rangeExtractor: ui.keepLead,
    // 시험 환경(크기를 재지 못함)에서도 앞 행들이 그려지게 처음 높이를 준다.
    initialRect: { width: 280, height: 600 },
  });
  /** 고른 폴더 안의 잎 자리(반열린 구간들). */
  const within = useMemo(
    () =>
      ui.picked.selected.flatMap((key) => {
        const node = byKey.get(key);
        return node?.kind === "folder" ? [[node.start, node.end] as const] : [];
      }),
    [ui.picked, byKey],
  );
  const reaches = (node: PathNode<F>) => {
    const [from, to] = node.kind === "leaf" ? [node.index, node.index + 1] : [node.start, node.end];
    return within.some(([a, b]) => a <= from && to <= b);
  };

  return (
    <div className={`min-h-0 flex-1 ${FOCUS_FRAME}`}>
      {ui.searchBox}
      <div
        ref={scroller}
        aria-label={label}
        data-git-changes-tree=""
        {...list.listProps}
        {...ui.treeProps}
        className={`h-full overflow-auto ${FOCUS_FRAME_CHILD}`}
      >
        <div role="presentation" style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map(({ index, start }) => {
            const node = nodes[index]!;
            const { key, open } = items[index]!;
            const picked = ui.isPicked(key);
            const look = treeRowClass({
              picked,
              within: reaches(node),
              lead: index === ui.leadIndex,
            });
            const common = {
              key,
              ...ui.rowProps(index),
              onContextMenu: (e: React.MouseEvent) =>
                void list.openMenu(e, null, request(ui.pickForMenu(index))),
              style: {
                position: "absolute" as const,
                top: 0,
                left: 0,
                right: 0,
                height: TREE_ROW,
                transform: `translateY(${start}px)`,
                paddingLeft: treePadding(node.depth),
              },
            };
            if (node.kind === "folder") {
              const Icon = open ? FolderOpen : Folder;
              return (
                <div
                  {...common}
                  key={key}
                  data-git-change-folder={node.path}
                  title={node.path}
                  className={`flex cursor-default items-center gap-1 pr-2 whitespace-nowrap ${look}`}
                >
                  <TreeArrow open={open} {...ui.toggleProps(index)} />
                  <Icon size={14} aria-hidden className="flex-none text-ui-muted-foreground" />
                  <span className="truncate">{node.name}</span>
                  <span className="flex-none text-ui-sm text-ui-muted-foreground">
                    {F.chosen(node.end - node.start)}
                  </span>
                </div>
              );
            }
            const file = node.item;
            const mark = STATUS[file.status];
            const letter = (
              <span
                className={`flex-none font-mono ${marks === "start" ? "text-ui-xs" : "ml-auto"} ${mark.tone}`}
              >
                {mark.letter}
              </span>
            );
            return (
              <div
                {...common}
                key={key}
                data-git-change-path={file.path}
                title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                className={`flex cursor-default items-center gap-1.5 truncate pr-2 ${look} ${file.generated ? "text-ui-muted-foreground" : ""}`}
              >
                <TreeArrow open={undefined} />
                {marks === "start" && letter}
                <span className={`truncate ${file.generated ? "" : mark.tone}`}>{node.name}</span>
                {marks === "end" && letter}
                {file.generated && generated && (
                  <span className="flex-none text-ui-sm">{generated}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
