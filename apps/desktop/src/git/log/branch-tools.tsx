// 브랜치 목록 왼쪽의 버튼 줄과 우클릭 메뉴의 동작(branch-panel.tsx). 동작은 이미 있는 것을 부른다 — 브랜치 하나의 동작은 브랜치 팝업과 같은
// `refActions`, fetch · 풀 · 푸시는 등록된 액션이다. 여럿을 고르면 하나에만 뜻이 있는 동작은 이유와 함께 끈다.

import type { GitRefs } from "@pitwall/rpc-client";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronsDownUp,
  ChevronsUpDown,
  CloudDownload,
  GitCompareArrows,
  LogIn,
  Plus,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";

import { useFirstShortcut, useKeymap, useRegistryVersion } from "../../keymap/keymap-provider";
import { Button } from "../../ui/button";
import { type BranchOps, type BranchRef, type RefAction, refActions } from "../branch-ops";
import type { BranchStrings } from "../branch-strings";

export interface BranchCommand extends RefAction {
  /** 지금 할 수 없는 이유. */
  off?: string | undefined;
}

/** 고른 ref 들로 할 수 있는 일. 하나면 브랜치 팝업과 같다. */
export function branchCommands(
  chosen: readonly BranchRef[],
  refs: GitRefs | undefined,
  ops: BranchOps | undefined,
  M: BranchStrings["popup"]["menu"],
  canCompare: boolean,
): BranchCommand[] {
  const first = chosen[0];
  if (!first || !ops) return [];
  if (chosen.length === 1) return refActions(first, refs, ops, M, canCompare);
  const locals = chosen.flatMap((r) => (r.kind === "local" ? [r.branch] : []));
  return [
    ...refActions(first, refs, ops, M, canCompare)
      .filter((a) => a.id === "checkout" || a.id === "compare")
      .map((a) => ({ ...a, off: M.oneOnly })),
    {
      id: "delete",
      label: M.deleteMany(chosen.length),
      off: locals.length < chosen.length ? M.localOnly : undefined,
      run: () => ops.removeMany(locals),
    },
  ];
}

/** 버튼 줄의 동작. 메뉴와 달리 늘 있고, 할 수 없으면 이유와 함께 꺼진다. */
function toolCommand(
  id: "new" | "checkout" | "compare" | "delete",
  { commands, chosen, ops }: Pick<BranchToolsProps, "commands" | "chosen" | "ops">,
  T: BranchStrings["popup"],
): BranchCommand {
  const M = T.menu;
  const found = commands.find((c) => c.id === id);
  if (found) return found;
  const label = {
    new: T.newBranch,
    checkout: M.checkout,
    compare: M.compare("", "HEAD"),
    delete: M.delete,
  }[id];
  // 고른 것이 없으면 HEAD 에서 만든다.
  if (id === "new" && chosen.length === 0 && ops) return { id, label, run: () => ops.create() };
  const off =
    chosen.length === 0
      ? M.pickFirst
      : chosen.length > 1
        ? M.oneOnly
        : id === "delete" && chosen[0]!.kind !== "local"
          ? M.localOnly
          : M.notCurrent;
  return { id, label, off, run: () => {} };
}

const REMOTE = [
  ["git.fetch", CloudDownload],
  ["git.pull.open", ArrowDownToLine],
  ["git.push.open", ArrowUpFromLine],
] as const;

interface BranchToolsProps {
  /** 고른 ref 와 그것으로 할 수 있는 일(`branchCommands`). */
  chosen: readonly BranchRef[];
  commands: readonly BranchCommand[];
  ops: BranchOps | undefined;
  T: BranchStrings;
  onExpandAll(): void;
  onCollapseAll(): void;
}

export function BranchTools(props: BranchToolsProps) {
  const { T, onExpandAll, onCollapseAll } = props;
  const of = (id: Parameters<typeof toolCommand>[0], icon: ReactNode) => {
    const { label, off, run } = toolCommand(id, props, T.popup);
    return (
      <Tool label={label} off={off} run={() => void run()}>
        {icon}
      </Tool>
    );
  };
  return (
    <div
      role="toolbar"
      aria-orientation="vertical"
      aria-label={T.tree.tools}
      data-testid="git-branch-tools"
      className="scrollbar-none flex w-8 flex-none flex-col items-center gap-0.5 overflow-y-auto border-r border-ui-border py-1"
    >
      {of("new", <Plus size={14} aria-hidden />)}
      {of("checkout", <LogIn size={14} aria-hidden />)}
      <Line />
      {REMOTE.map(([id, Icon]) => (
        <ActionTool key={id} id={id}>
          <Icon size={14} aria-hidden />
        </ActionTool>
      ))}
      <Line />
      {of("compare", <GitCompareArrows size={14} aria-hidden />)}
      {of("delete", <Trash2 size={14} aria-hidden />)}
      <Line />
      <Tool label={T.tree.expandAll} run={onExpandAll}>
        <ChevronsUpDown size={14} aria-hidden />
      </Tool>
      <Tool label={T.tree.collapseAll} run={onCollapseAll}>
        <ChevronsDownUp size={14} aria-hidden />
      </Tool>
    </div>
  );
}

const Line = () => <span aria-hidden className="my-0.5 h-px w-4 flex-none bg-ui-border" />;

function ActionTool({ id, children }: { id: string; children: ReactNode }) {
  const { registry } = useKeymap();
  useRegistryVersion(registry);
  const shortcut = useFirstShortcut(id);
  const action = registry.get(id);
  if (!action) return null;
  return (
    <Tool label={action.label} shortcut={shortcut} run={() => void registry.run(id)}>
      {children}
    </Tool>
  );
}

function Tool({
  label,
  off,
  shortcut,
  run,
  children,
}: {
  label: string;
  /** 꺼진 이유. */
  off?: string | undefined;
  shortcut?: string | undefined;
  run(): void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      muted
      aria-label={label}
      tooltip={off === undefined ? label : `${label}\n${off}`}
      {...(shortcut !== undefined && { shortcut })}
      disabled={off !== undefined}
      disabledMode="aria"
      onClick={run}
      className="flex-none"
    >
      {children}
    </Button>
  );
}
