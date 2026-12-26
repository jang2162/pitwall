// 커밋 툴 윈도우(⌘0 — docs/design/13-m2-plan.md M2-16, 10-ui.md 「주요 툴 윈도우 상세」 의 커밋 그림): 위 막대 · 진행 중 작업 배너
// 자리 · 그룹 목록(TanStack Virtual) · 커밋 메시지 칸 · 훅 출력.
//
// - 목록은 창의 git 상태(`windowGitStatus()` — M2-12 의 감시 하나)를 읽는다. 감시를 더 열지 않는다 — 터미널 · 에이전트의 `git add` 가
//   `git.statusChanged` 로 오면 그 저장소가 바뀌고 그룹이 다시 묶인다.
// - 파일을 고르면 에디터 영역에 diff 미리보기 탭(스테이징됨 = HEAD ↔ index, 변경 = index ↔ 작업 트리 — 그 탭의 hunk · 줄 체크가
//   부분 스테이징이다, staging-changes.tsx). 버전 관리 안 되는 파일은 파일 자체를 미리보기로 연다. 더블클릭 · Enter 는 고정 탭.
// - 체크 = 스테이징(commit-model.ts). 쓰기는 commit-ops.ts.
// - 진행 중 작업 배너(M2-19 의 `OperationBanner`, `placement="commit"`)를 위 막대와 목록 사이에 단다. 배너는 창의 키맵(액션)을 쓰므로
//   툴 윈도우가 넘긴다 — 키맵 없이 목록만 그리는 측정 하네스는 넘기지 않는다.
// - stash 는 목록 끝의 그룹이다: 만들기(메시지를 묻는다, untracked 포함 체크) · 적용 · 꺼내기 · 버리기(확인).

import { Checkbox, Textarea } from "@develma/ui";
import type { StashEntry } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IDockviewPanelProps } from "dockview-react";
import { ChevronDown, ChevronRight, FileDiff, History, RefreshCw, Undo2 } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useEditorWorkspace } from "../../editor/editor-workspace";
import { keymapPlatform } from "../../keymap/platform";
import { useProjectStrings } from "../../layout/strings";
import { Button } from "../../ui/button";
import { ContextMenu, MenuItem, useContextMenu } from "../../ui/context-menu";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../../ui/focus-ring";
import { MONO_TEXT } from "../../ui/inputs";
import { Split } from "../../ui/split";
import { tooltipAttributes } from "../../ui/tooltip-dom";
import { useBranch } from "../branch-state";
import { openGitDocument } from "../documents/git-documents";
import type { GitDocumentSpec } from "../documents/spec";
import { activeWorktree, useActiveMachine } from "../../open-with/active-worktree";
import { trashProblem } from "./commit-ops";
import { windowGitStatus } from "../git-status";
import { gitToneClass } from "../git-status-mark";
import { type FileRequest, useFileList } from "../files/file-menu";
import {
  keep,
  move,
  moveOf,
  NOTHING,
  pick,
  pickAll,
  type Picked,
  pickMode,
} from "../files/selection";
import { OperationBanner } from "../merge/operation-banner";
import { useGitMergeStrings } from "../merge/strings";
import {
  type CheckState,
  type CommitGroup,
  type CommitGroups,
  type CommitItem,
  type CommitRow,
  commitRows,
  GROUPS,
  groupCheck,
  groupEntries,
  itemCheck,
  toggleTargets,
} from "./commit-model";
import {
  commitFeature,
  commitPanel,
  type CommitFeature,
  reloadStashes,
  runCommit,
  setAmend,
  setMessage,
} from "./commit-state";
import { type GitCommitStrings, useGitCommitStrings } from "./strings";

/** 목록 한 행의 높이(px). 다른 트리와 같다 — stash 행의 단추(24px)는 테두리가 없어 위아래 1px 넘치는 것이 보이지 않는다. */
export const ROW = 22;

/** 창의 git 상태의 그룹. 상태가 바뀔 때만 다시 묶는다. */
export function useCommitGroups(): {
  groups: CommitGroups;
  workTree: string | null;
  unsupported: boolean;
} {
  const store = windowGitStatus();
  const version = useSyncExternalStore(
    (l) => store.subscribe(l),
    () => store.getVersion(),
  );
  return useMemo(
    () => ({
      groups: groupEntries(store.entries()),
      workTree: store.workTree(),
      unsupported: store.unsupported() !== null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 저장소가 바뀌면 version 이 오른다.
    [store, version],
  );
}

/** 고른 키의 항목(목록 차례). */
export function itemsOf(groups: CommitGroups, keys: readonly string[]): CommitItem[] {
  const wanted = new Set(keys);
  return GROUPS.flatMap((g) => groups[g].filter((i) => wanted.has(i.key)));
}

/** 항목 하나의 diff 미리보기 문서(충돌 · untracked 는 없다). */
export function previewSpec(item: CommitItem): GitDocumentSpec | undefined {
  if (item.group === "staged")
    return {
      kind: "diff",
      to: { kind: "index" },
      path: item.path,
      ...(item.origPath && { oldPath: item.origPath }),
    };
  if (item.group === "changes") return { kind: "diff", to: { kind: "workTree" }, path: item.path };
  return undefined;
}

type StageCheckProps<T> = {
  state: CheckState;
  label: string;
  disabled?: boolean;
  target: T;
  onToggle(target: T): void;
};

/**
 * 체크 = 스테이징. 누른 때 바꾸지 않는다 — 다시 읽은 git 상태가 정한다.
 *
 * `memo` 를 떼지 않는다. 고르거나 굴릴 때마다 목록이 다시 그려지는데, ui 의 `Checkbox` 는 줄 수만큼 다시 그리기에
 * 무겁다. 그래서 `target` 과 `onToggle` 은 목록이 다시 그려져도 같은 값이어야 한다.
 */
const StageCheck = memo(function StageCheck<T>({
  state,
  label,
  disabled,
  target,
  onToggle,
}: StageCheckProps<T>) {
  if (state === "none") return <span className="w-[14px] flex-none" />;
  return (
    // 행을 고르거나 접는 클릭과 겹치지 않게 여기서 멈춘다.
    <span
      data-commit-check={state}
      {...tooltipAttributes(label)}
      onClick={(e) => e.stopPropagation()}
      className="flex flex-none items-center"
    >
      <Checkbox
        aria-label={label}
        isSelected={state === "checked"}
        isIndeterminate={state === "mixed"}
        isDisabled={disabled === true}
        onChange={() => onToggle(target)}
      />
    </span>
  );
}) as <T>(props: StageCheckProps<T>) => ReactNode;

function ToolButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick(): void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      muted
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const GROUP_NAME: Record<CommitGroup, (T: GitCommitStrings) => string> = {
  conflicts: (T) => T.groups.conflicts,
  staged: (T) => T.groups.staged,
  changes: (T) => T.groups.changes,
  untracked: (T) => T.groups.untracked,
};

export function CommitToolWindow(_props: IDockviewPanelProps) {
  return (
    <div className="flex h-full flex-col overflow-y-auto bg-ui-panel text-ui-foreground">
      <CommitView banner={<OperationBanner placement="commit" />} />
    </div>
  );
}

export interface CommitViewProps {
  /** 위 막대 아래에 둘 진행 중 작업 배너. */
  banner?: ReactNode;
  /** 성능 측정: 그룹 행을 그린 뒤 부른다. */
  onDrawn?(): void;
}

export function CommitView({ banner, onDrawn }: CommitViewProps) {
  const T = useGitCommitStrings();
  const feature = commitFeature((s) => s.current);
  const { groups, workTree, unsupported } = useCommitGroups();
  if (!feature) return <Centered text={T.list.noProject} />;
  return (
    <CommitBody
      feature={feature}
      groups={groups}
      workTree={workTree}
      unsupported={unsupported}
      banner={banner}
      onDrawn={onDrawn}
    />
  );
}

function Centered({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center px-3 text-center text-ui-muted-foreground">
      {text}
    </div>
  );
}

function CommitBody({
  feature,
  groups,
  workTree,
  unsupported,
  banner,
  onDrawn,
}: {
  feature: CommitFeature;
  groups: CommitGroups;
  workTree: string | null;
  unsupported: boolean;
  banner?: ReactNode;
  onDrawn?(): void;
}) {
  const T = useGitCommitStrings();
  const P = useProjectStrings().panes;
  const workspace = useEditorWorkspaceOptional();
  const panel = commitPanel();
  const { refs, operation } = useBranch();
  const rows = useMemo(
    () => commitRows(groups, panel.collapsed, panel.stashes),
    [groups, panel.collapsed, panel.stashes],
  );
  const [writing, setWriting] = useState(false);
  const listMin = ROW * (operation ? 4 : 2) + (panel.output ? 60 : 0);

  // stash 목록: 처음과 ref 가 바뀔 때(`refs/stash` 도 ref 다 — 터미널의 `git stash` 를 따른다).
  useEffect(() => {
    void reloadStashes(feature);
  }, [feature, refs]);

  // 고른 것 중 보이지 않게 된 것을 뺀다(스테이징 · 커밋으로 그룹이 바뀜, 그룹을 접음). 보이지 않는 파일에 쓰기가 닿지 않게.
  const fileKeys = useMemo(
    () => rows.flatMap((r) => (r.kind === "file" ? [r.item.key] : [])),
    [rows],
  );
  useEffect(() => {
    const { picked, stash } = commitPanel.getState();
    const visible = new Set(fileKeys);
    const kept = keep(picked, (k) => visible.has(k));
    if (kept !== picked) commitPanel.setState({ picked: kept });
    if (stash !== undefined && !rows.some((r) => r.kind === "stash" && r.stash.commit === stash))
      commitPanel.setState({ stash: undefined });
  }, [rows, fileKeys]);

  const write = async (job: () => Promise<unknown>) => {
    if (writing) return;
    setWriting(true);
    try {
      await job();
    } finally {
      setWriting(false);
    }
  };

  const open = (item: CommitItem, preview: boolean) => {
    if (!workspace) return;
    const worktree = activeWorktree();
    const spec = previewSpec(item);
    if (spec) {
      openGitDocument(workspace, spec, item.path.split("/").pop() ?? item.path, worktree, preview);
      return;
    }
    if (item.group === "conflicts" && !preview)
      void feature.registry.run("git.openMerge", { path: item.path });
    if (item.group === "untracked" && workTree !== null)
      void workspace.open({ path: `${workTree}/${item.path}`, worktree, preview });
  };

  /** 고른다. 하나만 골랐으면 그 diff 를 미리 보인다(우클릭으로 고른 것은 아니다). */
  const select = (picked: Picked, preview: boolean) => {
    commitPanel.setState({ picked, stash: undefined });
    const item = picked.selected.length === 1 ? itemsOf(groups, picked.selected)[0] : undefined;
    if (preview && item) open(item, true);
  };

  const toggleCollapsed = (key: string) => {
    const next = new Set(commitPanel.getState().collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    commitPanel.setState({ collapsed: next });
  };

  // 메뉴가 떠 있는 동안에도 목록은 바뀐다 — 쓰기는 누른 때의 상태에서 같은 파일을 다시 찾는다.
  const now = (keys: readonly string[]) => itemsOf(groupEntries(windowGitStatus().entries()), keys);
  const selectedItems = () => now(commitPanel.getState().picked.selected);

  let list: ReactNode;
  if (unsupported) list = <Centered text={T.list.unsupported} />;
  else if (workTree === null) list = <Centered text={T.list.noRepository} />;
  else
    list = (
      <CommitList
        rows={rows}
        groups={groups}
        fileKeys={fileKeys}
        picked={panel.picked}
        stash={panel.stash}
        disabled={writing}
        onSelect={select}
        onOpen={(item) => open(item, false)}
        onToggleGroup={(g) =>
          write(() => feature.ops.toggle(groups[g].filter((i) => itemCheck(i) !== "none")))
        }
        onToggleItem={(item) => write(() => feature.ops.toggle([item]))}
        onToggleKeys={(keys) => write(() => feature.ops.toggle(toggleTargets(now(keys))))}
        onRollback={(keys) => write(() => feature.ops.rollback(now(keys)))}
        onTrash={(keys) => write(() => feature.ops.trash(now(keys)))}
        onMerge={(path) => void feature.registry.run("git.openMerge", { path })}
        onCollapse={toggleCollapsed}
        onStash={(stash, how) =>
          write(async () => {
            const done =
              how === "drop"
                ? await feature.ops.stashDrop(stash)
                : await feature.ops.stashApply(stash, how === "pop");
            if (done || how !== "apply") await reloadStashes(feature);
          })
        }
        onStashCreate={() =>
          write(async () => {
            if (await feature.ops.stashPush(commitPanel.getState().includeUntracked))
              await reloadStashes(feature);
          })
        }
        onDrawn={onDrawn}
      />
    );

  return (
    <>
      <div className="flex flex-none items-center gap-0.5 border-b border-ui-border px-1 py-0.5">
        <ToolButton
          label={T.toolbar.refresh}
          onClick={() =>
            void write(async () => {
              const status = await feature.ops.status().catch(() => undefined);
              if (status) windowGitStatus().apply(status);
              await reloadStashes(feature);
            })
          }
        >
          <RefreshCw size={14} aria-hidden />
        </ToolButton>
        <ToolButton
          label={T.toolbar.rollback}
          disabled={writing || panel.picked.selected.length === 0}
          onClick={() => void write(() => feature.ops.rollback(selectedItems()))}
        >
          <Undo2 size={14} aria-hidden />
        </ToolButton>
        <ToolButton
          label={T.toolbar.showDiff}
          disabled={panel.picked.selected.length === 0}
          onClick={() => {
            const first = selectedItems()[0];
            if (first) open(first, false);
          }}
        >
          <FileDiff size={14} aria-hidden />
        </ToolButton>
      </div>
      {banner}
      {/* 배너와 메시지 칸이 자리를 다 쓰면 목록의 높이가 0 이 된다. 모자라면 툴 윈도우가 통째로 스크롤된다. 평소에는 [커밋] 이 밀려나지
          않을 만큼만 잡는다. */}
      <Split
        direction="column"
        minSize={listMin + MESSAGE_MIN + 1}
        panes={[
          {
            key: "list",
            min: listMin,
            children: (
              <>
                <div className="min-h-0 flex-1">{list}</div>
                <HookOutput />
              </>
            ),
          },
          {
            key: "message",
            min: MESSAGE_MIN,
            sized: { id: "git.commit", label: P.commitMessage, initial: { px: MESSAGE_HEIGHT } },
            children: <MessageArea feature={feature} />,
          },
        ]}
      />
    </>
  );
}

/** 툴 윈도우는 프로젝트 창의 에디터 작업 공간 안에서 그려진다. 측정 하네스처럼 밖이면 없다. */
function useEditorWorkspaceOptional() {
  try {
    return useEditorWorkspace();
  } catch {
    return undefined;
  }
}

function CommitList({
  rows,
  groups,
  fileKeys,
  picked,
  stash: pickedStash,
  disabled,
  onSelect,
  onOpen,
  onToggleGroup,
  onToggleItem,
  onToggleKeys,
  onRollback,
  onTrash,
  onMerge,
  onCollapse,
  onStash,
  onStashCreate,
  onDrawn,
}: {
  rows: readonly CommitRow[];
  groups: CommitGroups;
  /** 보이는 파일의 열쇠(보이는 차례). */
  fileKeys: readonly string[];
  picked: Picked;
  /** 고른 stash 의 커밋. */
  stash: string | undefined;
  disabled: boolean;
  /** `preview` 면 하나만 고른 파일의 diff 를 미리 보인다. */
  onSelect(picked: Picked, preview: boolean): void;
  onOpen(item: CommitItem): void;
  onToggleGroup(group: CommitGroup): void;
  onToggleItem(item: CommitItem): void;
  /** 고른 파일들을 스테이징하거나 푼다(`toggleTargets`). */
  onToggleKeys(keys: readonly string[]): void;
  onRollback(keys: readonly string[]): void;
  onTrash(keys: readonly string[]): void;
  onMerge(path: string): void;
  onCollapse(key: string): void;
  onStash(stash: StashEntry, how: "apply" | "pop" | "drop"): void;
  onStashCreate(): void;
  onDrawn?(): void;
}) {
  const T = useGitCommitStrings();
  const collapsed = commitPanel((s) => s.collapsed);
  const includeUntracked = commitPanel((s) => s.includeUntracked);
  const scroller = useRef<HTMLDivElement>(null);
  const mac = keymapPlatform(navigator.userAgent) === "mac";
  const M = useGitMergeStrings();
  const machine = useActiveMachine();
  const { selected } = picked;
  const chosen = useMemo(() => new Set(selected), [selected]);
  const { menu: stashMenu, open: openStashMenu } = useContextMenu();
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 12,
    // 시험 환경(크기를 재지 못함)에서도 앞 행들이 그려지게 처음 높이를 준다.
    initialRect: { width: 320, height: 600 },
  });
  useEffect(() => onDrawn?.());

  // `StageCheck` 에 늘 같은 함수를 준다.
  const latest = useRef({ onToggleGroup, onToggleItem });
  useLayoutEffect(() => {
    latest.current = { onToggleGroup, onToggleItem };
  });
  const toggleGroup = useCallback((g: CommitGroup) => latest.current.onToggleGroup(g), []);
  const toggleItem = useCallback((i: CommitItem) => latest.current.onToggleItem(i), []);

  const request = (of: Picked = picked): FileRequest => {
    const items = itemsOf(groups, of.selected);
    const keys = items.map((i) => i.key);
    const staged = items.filter((i) => i.group === "staged").map((i) => i.key);
    const rest = items.filter((i) => i.group === "changes" || i.group === "untracked");
    const noTrash = trashProblem(items, machine, T.trash);
    const conflict = items.length === 1 && items[0]!.group === "conflicts" ? items[0] : undefined;
    return {
      worktree: activeWorktree(),
      files: items.map((item) => {
        const diff = previewSpec(item);
        return {
          path: item.path,
          ...(diff && { diff }),
          // 스테이징만 한 새 파일도 커밋한 적이 없다.
          untracked: item.group === "untracked" || item.entry.staged === "added",
        };
      }),
      ...(items.length > 0 &&
        !items.every((i) => i.group === "conflicts" && i !== conflict) && {
          extra: (
            <>
              {conflict && (
                <MenuItem onSelect={() => onMerge(conflict.path)}>{M.conflicts.merge}</MenuItem>
              )}
              {rest.length > 0 && (
                <MenuItem disabled={disabled} onSelect={() => onToggleKeys(rest.map((i) => i.key))}>
                  {T.list.stage}
                </MenuItem>
              )}
              {staged.length > 0 && (
                <MenuItem disabled={disabled} onSelect={() => onToggleKeys(staged)}>
                  {T.list.unstage}
                </MenuItem>
              )}
              {/* 되돌리기는 스테이징됨 · 변경에만 한다(commit-ops.ts `rollback`). 무엇을 잃는지는 확인 창이 보인다. */}
              {items.some((i) => i.group === "staged" || i.group === "changes") && (
                <MenuItem disabled={disabled} onSelect={() => onRollback(keys)}>
                  {T.toolbar.rollback}
                </MenuItem>
              )}
              {items.some((i) => i.group === "untracked") && (
                <MenuItem
                  disabled={disabled || noTrash !== undefined}
                  disabledReason={noTrash}
                  textValue={T.trash.action}
                  onSelect={() => onTrash(keys)}
                >
                  {T.trash.action}
                </MenuItem>
              )}
            </>
          ),
        }),
    };
  };
  const list = useFileList(request, () => onSelect(pickAll(fileKeys, picked), false));

  const stashKeys = rows.flatMap((r) => (r.kind === "stash" ? [`stash:${r.stash.commit}`] : []));
  const itemOf = (key: string | undefined) =>
    key === undefined ? undefined : itemsOf(groups, [key])[0];
  const pickStash = (commit: string) => commitPanel.setState({ picked: NOTHING, stash: commit });
  const onKeyDown = (e: KeyboardEvent) => {
    const row = scroller.current?.querySelector("[data-commit-lead]");
    if (pickedStash !== undefined ? openStashMenu(e, row) : list.openMenu(e, row)) {
      e.preventDefault();
      return;
    }
    const to = moveOf(e);
    const lead = pickedStash === undefined ? picked.lead : `stash:${pickedStash}`;
    if (to) {
      // ⇧ 는 파일만 늘린다. stash 는 하나씩 고른다.
      const next = e.shiftKey
        ? move(fileKeys, picked, to, true)
        : move([...fileKeys, ...stashKeys], { ...picked, lead }, to, false);
      if (!next?.lead) return;
      const stash = next.lead.startsWith("stash:") ? next.lead.slice(6) : undefined;
      if (stash !== undefined) pickStash(stash);
      else onSelect(next, true);
      virtual.scrollToIndex(
        rows.findIndex((r) =>
          stash !== undefined
            ? r.kind === "stash" && r.stash.commit === stash
            : r.kind === "file" && r.item.key === next.lead,
        ),
      );
    } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && itemOf(picked.lead))
      onOpen(itemOf(picked.lead)!);
    else if (e.key === " " && selected.length > 0) onToggleKeys(selected);
    else return;
    e.preventDefault();
  };

  const stashRow = rows.find((r) => r.kind === "stash" && r.stash.commit === pickedStash);
  const menuStash = stashRow?.kind === "stash" ? stashRow.stash : undefined;
  const hasFiles = GROUPS.some((g) => groups[g].length > 0);
  return (
    <div className={`flex h-full flex-col ${FOCUS_FRAME}`}>
      {/* 트리 밖에 둔다 — 트리 안의 글은 WebKit 이 트리를 generic 으로 내리게 한다(src/test-support/aria-tree.ts). */}
      {!hasFiles && (
        <div className="px-3 py-2 text-ui-muted-foreground" data-commit-empty="">
          {T.list.noChanges}
        </div>
      )}
      <div
        ref={scroller}
        role="tree"
        tabIndex={0}
        aria-label={T.title}
        aria-multiselectable
        data-commit-list=""
        {...list.listProps}
        onKeyDown={onKeyDown}
        className={`min-h-0 flex-1 overflow-auto text-ui-base ${FOCUS_FRAME_CHILD}`}
      >
        <div role="presentation" style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map((v) => {
            const row = rows[v.index]!;
            const style = {
              position: "absolute" as const,
              top: 0,
              left: 0,
              right: 0,
              height: ROW,
              transform: `translateY(${v.start}px)`,
            };
            if (row.kind === "group") {
              const open = !collapsed.has(row.group);
              const check = groupCheck(row.group, groups[row.group]);
              return (
                <div
                  key={`g:${row.group}`}
                  role="treeitem"
                  aria-expanded={open}
                  data-commit-group={row.group}
                  style={style}
                  onClick={() => onCollapse(row.group)}
                  className="flex cursor-default items-center gap-1 px-1 font-semibold hover:bg-ui-hover"
                >
                  {open ? (
                    <ChevronDown size={12} aria-hidden />
                  ) : (
                    <ChevronRight size={12} aria-hidden />
                  )}
                  <StageCheck
                    state={check}
                    disabled={disabled}
                    label={row.group === "staged" ? T.list.unstageAll : T.list.stageAll}
                    target={row.group}
                    onToggle={toggleGroup}
                  />
                  <span className="truncate">
                    {T.groups.count(GROUP_NAME[row.group](T), row.count)}
                  </span>
                </div>
              );
            }
            if (row.kind === "file") {
              const item = row.item;
              const active = chosen.has(item.key);
              const slash = item.path.lastIndexOf("/");
              const name = item.path.slice(slash + 1);
              const dir = slash > 0 ? item.path.slice(0, slash) : "";
              return (
                <div
                  key={item.key}
                  role="treeitem"
                  aria-selected={active}
                  data-commit-item={item.key}
                  data-commit-path={item.path}
                  title={item.origPath ? `${item.origPath} → ${item.path}` : item.path}
                  style={{ ...style, paddingLeft: 20 }}
                  data-commit-lead={item.key === picked.lead ? "" : undefined}
                  onClick={(e) => {
                    const mode = pickMode(e, mac);
                    onSelect(pick(fileKeys, picked, item.key, mode), mode === "single");
                  }}
                  onDoubleClick={(e) => {
                    if (pickMode(e, mac) === "single") onOpen(item);
                  }}
                  onContextMenu={(e) => {
                    const of = active ? picked : pick(fileKeys, picked, item.key, "single");
                    if (!active) onSelect(of, false);
                    list.openMenu(e, null, request(of));
                  }}
                  className={`flex cursor-default items-center gap-1.5 pr-2 ${active ? "bg-ui-active" : "hover:bg-ui-hover"}`}
                >
                  <StageCheck
                    state={itemCheck(item)}
                    disabled={disabled}
                    label={item.group === "staged" ? T.list.unstage : T.list.stage}
                    target={item}
                    onToggle={toggleItem}
                  />
                  <span className={`truncate ${gitToneClass({ tone: item.tone })}`}>{name}</span>
                  {dir && (
                    <span className="truncate text-ui-sm text-ui-muted-foreground">{dir}</span>
                  )}
                  {item.partial && (
                    <span className="flex-none text-ui-sm text-ui-muted-foreground">
                      ({T.list.partial})
                    </span>
                  )}
                  <span
                    className={`ml-auto flex-none font-mono text-ui-xs ${gitToneClass({ tone: item.tone })}`}
                    title={item.group === "conflicts" ? T.list.conflictHint : undefined}
                  >
                    {item.letter}
                  </span>
                </div>
              );
            }
            if (row.kind === "stashHeader") {
              const open = !collapsed.has("stash");
              return (
                <div
                  key="stash"
                  role="treeitem"
                  aria-expanded={open}
                  data-commit-group="stash"
                  style={style}
                  className="flex cursor-default items-center gap-1 px-1 font-semibold hover:bg-ui-hover"
                >
                  <button
                    type="button"
                    onClick={() => onCollapse("stash")}
                    className="flex flex-none items-center gap-1"
                  >
                    {open ? (
                      <ChevronDown size={12} aria-hidden />
                    ) : (
                      <ChevronRight size={12} aria-hidden />
                    )}
                    <span className="truncate">
                      {row.count > 0 ? T.groups.count(T.groups.stash, row.count) : T.groups.stash}
                    </span>
                  </button>
                  <span
                    data-commit-stash-untracked=""
                    {...tooltipAttributes(T.stash.includeUntracked)}
                    className="ml-auto flex min-w-0 items-center text-ui-sm font-normal whitespace-nowrap text-ui-muted-foreground [&_label]:min-w-0 [&_label>*:last-child]:min-w-0"
                  >
                    <Checkbox
                      isSelected={includeUntracked}
                      onChange={(on) => commitPanel.setState({ includeUntracked: on })}
                    >
                      <span className="block truncate text-ui-sm">{T.stash.includeUntracked}</span>
                    </Checkbox>
                  </span>
                  <Button
                    variant="ghost"
                    data-commit-stash-create=""
                    aria-label={T.stash.create}
                    disabled={disabled}
                    onClick={onStashCreate}
                  >
                    {T.stash.createShort}
                  </Button>
                </div>
              );
            }
            const stash = row.stash;
            return (
              <div
                key={`s:${stash.commit}`}
                role="treeitem"
                aria-selected={stash.commit === pickedStash}
                data-commit-stash={stash.index}
                data-commit-lead={stash.commit === pickedStash ? "" : undefined}
                title={stash.message}
                style={{ ...style, paddingLeft: 20 }}
                onClick={() => pickStash(stash.commit)}
                onContextMenu={(e) => {
                  pickStash(stash.commit);
                  openStashMenu(e);
                }}
                className={`group flex cursor-default items-center gap-1.5 pr-1 ${stash.commit === pickedStash ? "bg-ui-active" : "hover:bg-ui-hover"}`}
              >
                <span className="min-w-0 truncate font-mono text-ui-sm text-ui-muted-foreground">
                  {`stash@{${stash.index}}`}
                </span>
                <span className="min-w-0 flex-1 truncate">{stash.message}</span>
                {STASH_ACTIONS.map((how) => (
                  <Button
                    key={how}
                    variant={how === "drop" ? "ghost-danger" : "ghost"}
                    data-commit-stash-action={how}
                    disabled={disabled}
                    onClick={() => onStash(stash, how)}
                  >
                    {T.stash[how]}
                  </Button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      <ContextMenu
        {...stashMenu}
        at={menuStash ? stashMenu.at : null}
        label={menuStash?.message ?? T.groups.stash}
        fallbackFocusRef={scroller}
      >
        {STASH_ACTIONS.map((how) => (
          <MenuItem
            key={how}
            disabled={disabled}
            onSelect={() => menuStash && onStash(menuStash, how)}
          >
            {T.stash[how]}
          </MenuItem>
        ))}
      </ContextMenu>
    </div>
  );
}

const STASH_ACTIONS = ["apply", "pop", "drop"] as const;

/** 메시지 칸의 처음 높이(다섯 줄)와 최소 높이(두 줄). */
const MESSAGE_HEIGHT = 192;
const MESSAGE_MIN = 144;

/** 훅 · git 의 출력. */
function HookOutput() {
  const T = useGitCommitStrings();
  const output = commitPanel((s) => s.output);
  if (!output) return null;
  return (
    <div className="flex max-h-[176px] min-h-0 flex-initial flex-col p-1.5">
      <div
        data-commit-output={output.failed ? "failed" : "ok"}
        className={`flex min-h-0 flex-col rounded-sm border ${output.failed ? "border-git-deleted" : "border-ui-border"}`}
      >
        <div className="flex flex-none items-center px-1.5 py-0.5 text-ui-sm">
          <span className={output.failed ? "text-git-deleted" : "text-ui-muted-foreground"}>
            {output.failed ? T.result.outputFailed : T.result.output}
          </span>
          <Button
            variant="ghost"
            className="ml-auto"
            onClick={() => commitPanel.setState({ output: undefined })}
          >
            {T.result.close}
          </Button>
        </div>
        <pre className="min-h-0 overflow-auto px-1.5 pb-1 font-mono text-ui-sm whitespace-pre-wrap select-text">
          {output.text}
        </pre>
      </div>
    </div>
  );
}

function MessageArea({ feature }: { feature: CommitFeature }) {
  const T = useGitCommitStrings();
  const message = commitPanel((s) => s.message);
  const amend = commitPanel((s) => s.amend);
  const signoff = commitPanel((s) => s.signoff);
  const busy = commitPanel((s) => s.busy);
  const [history, setHistory] = useState<readonly string[]>();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 p-1.5">
      <div className="relative flex items-center text-ui-sm text-ui-muted-foreground">
        <span>{T.message.label}</span>
        <Button
          variant="ghost"
          size="icon"
          muted
          aria-label={T.message.history}
          data-commit-history=""
          onClick={() => setHistory((h) => (h ? undefined : feature.history()))}
          className="ml-auto"
        >
          <History size={13} aria-hidden />
        </Button>
        {history && (
          <div
            role="listbox"
            data-commit-history-list=""
            onKeyDown={(e) => e.key === "Escape" && setHistory(undefined)}
            className="absolute right-0 bottom-[20px] z-10 max-h-[240px] w-[90%] overflow-auto rounded-sm border border-ui-border bg-ui-panel py-0.5 text-ui-sm text-ui-foreground shadow-md"
          >
            {history.length === 0 && (
              <div className="px-2 py-1 text-ui-muted-foreground">{T.message.historyEmpty}</div>
            )}
            {history.map((m, i) => (
              <button
                key={i}
                type="button"
                role="option"
                aria-selected={false}
                title={m}
                onClick={() => {
                  setMessage(m);
                  setHistory(undefined);
                }}
                className="block w-full truncate px-2 py-0.5 text-left hover:bg-ui-hover"
              >
                {m.split("\n")[0]}
              </button>
            ))}
          </div>
        )}
      </div>
      <Textarea
        size="sm"
        className="min-h-0 flex-1"
        data-commit-message=""
        aria-label={T.message.label}
        placeholder={T.message.label}
        value={message}
        readonly={busy}
        aria-busy={busy}
        spellCheck={false}
        onChange={(e) => setMessage(e.target.value)}
        // 칸의 높이를 따른다(칸은 위의 손잡이로 바꾼다).
        style={{ ...MONO_TEXT, height: "100%", resize: "none" }}
      />
      <div className="flex items-center gap-3 text-ui-sm">
        <span data-commit-amend="">
          <Checkbox isSelected={amend} onChange={(on) => void setAmend(feature, on)}>
            {T.message.amend}
          </Checkbox>
        </span>
        <span data-commit-signoff="">
          <Checkbox isSelected={signoff} onChange={(on) => commitPanel.setState({ signoff: on })}>
            {T.message.signoff}
          </Checkbox>
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          variant="primary"
          data-commit-run=""
          disabled={busy}
          onClick={() => void runCommit(feature, false)}
        >
          {busy ? T.message.running : T.message.commit}
        </Button>
        <Button
          data-commit-run-push=""
          disabled={busy}
          onClick={() => void runCommit(feature, true)}
        >
          {T.message.commitAndPush}
        </Button>
      </div>
    </div>
  );
}
