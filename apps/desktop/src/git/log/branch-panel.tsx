// Git 로그의 왼쪽 브랜치 목록(docs/design/13-m2-plan.md M2-14, 10-ui.md 「Git」): 지금 체크아웃한 것 · 로컬 · 원격 · 태그를 `/` 로 묶은 트리와
// 그 왼쪽의 버튼 줄(branch-tools.tsx). 줄은 branch-tree.ts, 키보드와 여럿 고르기는 ui/tree 다.
//
// - 고른 것이 곧 로그의 필터다. 묶음 · 폴더를 고르면 그 안의 브랜치 모두로 거른다. 「모든 브랜치」 를 고르면 푼다. 화살표로 지나가는 동안에는
//   거르지 않고 멈춘 뒤에 거른다 — 줄마다 로그를 다시 받지 않게. 우클릭으로 고른 것은 거르지 않는다.
// - ref 는 전체 이름(`refs/heads/…`)으로 넘긴다 — 짧은 이름이면 같은 이름의 태그가 브랜치보다 먼저 풀린다.
// - 앞선 수 · 뒤진 수는 마지막으로 fetch 한 때의 것이다. 그 시각을 머리에 적고, 여기서 저절로 fetch 하지 않는다.
// - 더블클릭 · Enter 는 체크아웃이다(원격 브랜치는 추적 브랜치를 만들어).

import type { GitBranch, GitRefs } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CircleDot,
  CloudOff,
  Folder,
  FolderOpen,
  GitBranch as BranchIcon,
  Tag,
  Unlink,
} from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";

import { useAgo } from "../../i18n/ago";
import { useKeymap } from "../../keymap/keymap-provider";
import { ContextMenu, MenuItem, useContextMenu } from "../../ui/context-menu";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../../ui/focus-ring";
import { tooltipAttributes } from "../../ui/tooltip-dom";
import { NOTHING, type Picked } from "../../ui/tree/selection";
import { TREE_ROW, TreeArrow, treePadding, treeRowClass } from "../../ui/tree/tree-row";
import { useTree } from "../../ui/tree/use-tree";
import { useViewState } from "../../ui/view-state";
import { windowBranchOps } from "../branch-ops";
import { type BranchStrings, useBranchStrings } from "../branch-strings";
import { canCompareCommits } from "../compare-action";
import { branchCommands, BranchTools } from "./branch-tools";
import { branchItems, type BranchNode, branchTree, FOLDED, type Section } from "./branch-tree";
import { short } from "./log-ops";
import type { GitLogStrings } from "./strings";

/** 화살표로 고른 뒤 로그를 거르기까지(ms). */
export const FILTER_DELAY_MS = 250;

export interface BranchPanelProps {
  refs: GitRefs | undefined;
  /** 로그를 거르는 ref. */
  chosen: readonly string[];
  onChoose(refs: string[]): void;
  onCheckout(section: "local" | "remote", name: string): void;
  strings: GitLogStrings["branches"];
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function BranchPanel({ refs, chosen, onChoose, onCheckout, strings }: BranchPanelProps) {
  const T = useBranchStrings();
  const { registry } = useKeymap();
  const ops = windowBranchOps((s) => s.ops);
  const ago = useAgo(refs?.fetchedAt != null);
  const { menu, open: openMenu } = useContextMenu();
  const [folded, setFolded] = useViewState("git.log.branches.folded", FOLDED);
  const tree = useMemo(() => branchTree(refs), [refs]);
  const rows = useMemo(() => tree.rows(new Set(folded)), [tree, folded]);
  const title: Record<Section, string> = {
    local: strings.local,
    remote: strings.remote,
    tags: strings.tags,
  };
  const label = (node: BranchNode): string => {
    switch (node.kind) {
      case "all":
        return strings.all;
      case "current":
        return node.branch.name;
      case "detached":
        return T.tree.detached(short(node.commit));
      case "section":
        return title[node.section];
      default:
        return node.name;
    }
  };
  const items = useMemo(
    () => branchItems(rows, label),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `label` 은 문구만 쓴다.
    [rows, strings, T],
  );

  const [picked, setPicked] = useState<Picked>(NOTHING);
  // 필터가 밖에서 바뀌면(필터 칸 · 「로그에서 선택」) 고른 줄을 그것에 맞춘다. 여기서 보낸 것이면 그대로 둔다.
  const sent = useRef<readonly string[]>([]);
  useEffect(() => {
    if (same(chosen, sent.current)) return;
    sent.current = chosen;
    setPicked({ selected: chosen, anchor: chosen[0], lead: chosen.at(-1) });
  }, [chosen]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const latest = useRef({ tree, onChoose });
  latest.current = { tree, onChoose };
  const filterBy = (next: Picked, delay: number) => {
    clearTimeout(timer.current);
    const apply = () => {
      const wanted = latest.current.tree.filter(new Set(next.selected));
      if (same(wanted, sent.current)) return;
      sent.current = wanted;
      latest.current.onChoose(wanted);
    };
    if (delay === 0) apply();
    else timer.current = setTimeout(apply, delay);
  };

  const scroller = useRef<HTMLDivElement>(null);
  const ui = useTree({
    items,
    picked,
    onPick: (next, by) => {
      setPicked(next);
      if (by === "click") filterBy(next, 0);
      else if (by === "key" || by === "all") filterBy(next, FILTER_DELAY_MS);
    },
    scroller,
    rowHeight: TREE_ROW,
    scrollTo: (index) => virtual.scrollToIndex(index),
    onToggle: (key, open) => setFolded(open ? folded.filter((k) => k !== key) : [...folded, key]),
    onActivate: (key) => {
      const index = rows.findIndex((r) => r.key === key);
      const node = rows[index]?.node;
      if (node?.kind === "ref" && node.ref.kind !== "tag")
        onCheckout(node.ref.kind, node.ref.branch.name);
      else if (rows[index]?.open !== undefined) ui.toggle(index);
    },
    onMenu: (e, row) => openMenu(e, row),
  });
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => TREE_ROW,
    overscan: 10,
    rangeExtractor: ui.keepLead,
    initialRect: { width: 200, height: 600 },
  });

  const reached = useMemo(() => tree.reached(new Set(ui.picked.selected)), [tree, ui.picked]);
  const commands = branchCommands(reached, refs, ops, T.popup.menu, canCompareCommits(registry));
  const folders = rows.length > 0 ? tree.rows(new Set()).filter((r) => r.open) : [];

  return (
    <div className="flex h-full min-w-0">
      <BranchTools
        chosen={reached}
        commands={commands}
        ops={ops}
        T={T}
        onExpandAll={() => setFolded([])}
        onCollapseAll={() =>
          // 묶음(로컬 · 원격 · 태그)은 펼친 채 둔다 — 그 안의 폴더만 접는다.
          setFolded([
            ...folded.filter((k) => !k.includes(":")),
            ...folders.filter((r) => r.node.kind === "folder").map((r) => r.key),
          ])
        }
      />
      <div className={`flex min-w-0 flex-1 flex-col ${FOCUS_FRAME}`}>
        {ui.searchBox}
        <div className="flex flex-none items-baseline gap-2 px-2 py-1 text-ui-sm text-ui-muted-foreground">
          <span className="flex-none font-semibold uppercase">{strings.title}</span>
          {refs?.workTree && (
            <span
              data-testid="git-branches-fetched"
              className="ml-auto min-w-0 truncate"
              {...tooltipAttributes(T.tree.asOfFetch)}
            >
              {refs.fetchedAt == null ? T.tree.neverFetched : T.tree.fetched(ago(refs.fetchedAt))}
            </span>
          )}
        </div>
        <div className={`min-h-0 flex-1 ${FOCUS_FRAME}`}>
          <div
            ref={scroller}
            aria-label={strings.title}
            {...ui.treeProps}
            className={`h-full overflow-auto ${FOCUS_FRAME_CHILD}`}
          >
            <div
              role="presentation"
              style={{ height: virtual.getTotalSize(), position: "relative" }}
            >
              {virtual.getVirtualItems().map(({ index, start }) => {
                const { key, depth, open, node } = rows[index]!;
                const branch =
                  node.kind === "current"
                    ? node.branch
                    : node.kind === "ref" && node.ref.kind === "local"
                      ? node.ref.branch
                      : undefined;
                return (
                  <div
                    {...ui.rowProps(index)}
                    key={key}
                    data-ref={key}
                    title={node.kind === "ref" ? key.replace(/^refs\/[a-z]+\//, "") : undefined}
                    onContextMenu={(e: MouseEvent) => {
                      ui.pickForMenu(index);
                      openMenu(e);
                    }}
                    className={`absolute left-0 flex w-full cursor-default items-center gap-1 pr-2 text-ui-sm whitespace-nowrap ${treeRowClass({ picked: ui.isPicked(key), lead: index === ui.leadIndex })}`}
                    style={{ top: start, height: TREE_ROW, paddingLeft: treePadding(depth, 4) }}
                  >
                    <TreeArrow open={open} {...ui.toggleProps(index)} />
                    <NodeIcon node={node} open={open} T={T.tree} />
                    <span
                      className={`truncate ${node.kind === "current" ? "font-semibold" : ""} ${node.kind === "section" ? "text-ui-muted-foreground" : ""}`}
                    >
                      {items[index]!.label}
                    </span>
                    {(node.kind === "section" || node.kind === "folder") && (
                      <span className="flex-none text-ui-muted-foreground">{node.count}</span>
                    )}
                    {branch && <Track branch={branch} T={T.tree} />}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <ContextMenu
        {...menu}
        at={commands.length > 0 ? menu.at : null}
        label={
          ui.picked.selected.length === 1 && ui.leadIndex >= 0
            ? items[ui.leadIndex]!.label
            : strings.title
        }
        fallbackFocusRef={scroller}
      >
        {commands.map((c) => (
          <MenuItem
            key={c.id}
            id={c.id}
            disabled={c.off !== undefined}
            disabledReason={c.off}
            textValue={c.label}
            onSelect={() => void c.run()}
          >
            {c.label}
          </MenuItem>
        ))}
      </ContextMenu>
    </div>
  );
}

function NodeIcon({
  node,
  open,
  T,
}: {
  node: BranchNode;
  open: boolean | undefined;
  T: BranchStrings["tree"];
}) {
  const quiet = "flex-none text-ui-muted-foreground";
  switch (node.kind) {
    case "current":
    case "detached":
      return (
        <CircleDot size={14} aria-label={T.current} className="flex-none text-ui-accent-text" />
      );
    case "folder":
      return open ? (
        <FolderOpen size={14} aria-hidden className={quiet} />
      ) : (
        <Folder size={14} aria-hidden className={quiet} />
      );
    case "ref":
      return node.section === "tags" ? (
        <Tag size={13} aria-hidden className={quiet} />
      ) : (
        <BranchIcon size={13} aria-hidden className={quiet} />
      );
    default:
      return null;
  }
}

/** 원격과의 차이. 원격 브랜치가 없어진 것과 처음부터 연결하지 않은 것은 다른 아이콘이다. */
function Track({ branch, T }: { branch: GitBranch; T: BranchStrings["tree"] }) {
  const { upstream } = branch;
  if (!upstream)
    return (
      <span {...tooltipAttributes(T.noUpstream)} className="ml-auto flex-none pl-1">
        <CloudOff size={12} aria-label={T.noUpstream} className="text-ui-muted-foreground" />
      </span>
    );
  if (!upstream.track)
    return (
      <span {...tooltipAttributes(T.gone(upstream.name))} className="ml-auto flex-none pl-1">
        <Unlink size={12} aria-label={T.gone(upstream.name)} className="text-ui-warning" />
      </span>
    );
  const { ahead, behind } = upstream.track;
  if (ahead === 0 && behind === 0) return null;
  const said = [ahead > 0 && T.ahead(ahead), behind > 0 && T.behind(behind)].filter(Boolean);
  return (
    <span
      data-track={`${ahead}/${behind}`}
      aria-label={said.join(", ")}
      {...tooltipAttributes(`${said.join(", ")}\n${T.asOfFetch}`)}
      className="ml-auto flex flex-none gap-1 pl-1 tabular-nums"
    >
      {ahead > 0 && <span className="text-git-added">↑{ahead}</span>}
      {behind > 0 && <span className="text-git-modified">↓{behind}</span>}
    </span>
  );
}
