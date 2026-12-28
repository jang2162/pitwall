// 프로젝트 툴 윈도우의 파일 트리(F3-1 · F3-6 · F11-8 의 트리 부분, 10-ui 「파일 트리」). 상태는 tree-model.ts, Host 연결은 project-view.tsx.
//
// - 행은 TanStack Virtual 로 화면에 보이는 것만 그린다(행 높이 고정). 펼친 행이 5만 개여도 DOM 은 수십 행이다.
// - 클릭 → 고르고 파일이면 미리보기 탭(포커스는 트리에 남는다), 더블클릭 · Enter → 고정 탭(포커스는 에디터로), 폴더는 펼치고 접는다.
//   키보드는 IntelliJ 와 같다: ↑↓ 이동, → 펼침/첫 자식, ← 접음/부모, Home/End, PageUp/PageDown.
// - 글자를 치면 speed search: 위에 뜨는 입력 칸에 이어 치고(두 번째 글자부터는 입력 칸이 받아 IME 조합도 된다), 보이는 행 중
//   이름에 그 글자가 든 것으로 간다. ↑↓ 는 앞뒤 일치, Enter 는 그 행을 연다, Esc 는 닫는다.
// - 우클릭 메뉴: 새 파일 · 새 폴더 · 이름 바꾸기 · 삭제(M1-21, file-ops.ts), 경로 복사 · 상대 경로 복사 · Finder 에서 보기 · 터미널에서
//   열기 · 외부 도구로 열기 · 이 폴더에서 찾기(src/search) · 히스토리 보기(파일만 — `git.showFileHistory`, M2-18). 외부 도구는
//   Host 의 `openWith.run` 이 띄운다(open-with/open-with.tsx).
// - 행을 끌어 폴더(또는 파일 — 그 부모)에 놓으면 옮기고, ⌥ 를 누른 채 놓으면 복사한다 — 포인터 이벤트로 끈다(tree-drag.ts).
//   Finder 에서의 드롭은 툴 윈도우가 데스크톱의 드롭 알림으로 받는다(tree-drop.ts).
// - 루트 밖을 가리키는 심링크는 「루트 밖을 가리킴」 을 달고 펼치거나 열지 않는다(결정 M1-D8).
// - git 상태(M2-12, src/git/git-status.ts): 파일은 색 + 글자(오른쪽 끝), 바뀐 것을 담은 폴더는 색. 행마다 자기 경로의 상태만
//   구독해 그 상태가 바뀐 행만 다시 그린다. 툴팁이 두 쪽(스테이징됨 · 작업 트리)을 적는다.

import type { Platform } from "@pitwall/keymap";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IDockviewPanelProps } from "dockview-react";
import {
  Eye,
  EyeOff,
  File,
  FileSymlink,
  Folder,
  FolderOpen,
  FolderSymlink,
  FoldHorizontal,
  LocateFixed,
} from "lucide-react";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useStore } from "zustand";

import type { FsCopied, FsCreated, FsMoved, FsTrashed } from "@pitwall/rpc-client";

import { baseName } from "../editor/editor-tabs";
import { useEditorWorkspace } from "../editor/editor-workspace";
import { type CopiedFile, useCopySource } from "../files/copy-files";
import { useCopyFiles } from "../files/file-copy";
import { useGitDecoration } from "../git/git-status";
import { nestedRepository } from "../git/history/git-history";
import { useGitHistoryStrings } from "../git/history/strings";
import {
  GitStatusMark,
  type GitStatusStrings,
  gitStatusTitle,
  gitToneClass,
} from "../git/git-status-mark";
import { useAppStrings } from "../i18n/app-strings";
import {
  useFirstShortcut,
  useKeymap,
  useRegisterActions,
  useRegistryVersion,
} from "../keymap/keymap-provider";
import { showPanel } from "../layout/project-layout";
import { useProjectStrings } from "../layout/strings";
import { useNotify } from "../notifications/notifications";
import { LOCAL_MACHINE } from "../checkout/checkout";
import { useActiveMachine } from "../open-with/active-worktree";
import { REVEAL_TOOLS, useOpenWith } from "../open-with/open-with";
import { findInFolder } from "../search/find-in-files";
import { useFindStrings } from "../search/strings";
import { useHost } from "../rpc/host";
import { windowTerminals } from "../terminal/terminal-tabs";
import { Button } from "../ui/button";
import {
  ContextMenu,
  type ContextMenuPoint,
  MenuItem,
  menuPoint,
  MenuSeparator,
} from "../ui/context-menu";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../ui/focus-ring";
import type { Picked } from "../ui/tree/selection";
import { useViewState } from "../ui/view-state";
import { TreeArrow, treeGuides, treePadding, treeRowClass } from "../ui/tree/tree-row";
import { matchAt, type TreeItem, useTree } from "../ui/tree/use-tree";
import { useFileDialogs } from "./file-dialogs";
import { type FileOps, fileOps, fileOpsActions } from "./file-ops";
import { revealRequests, treeScope, windowFileTree } from "./project-view";
import { type FileTreeStrings, useFileTreeStrings } from "./strings";
import { trackTreeDrag, type TreeDragState } from "./tree-drag";
import { dropFolderAt, folderOf, tauriDropNative } from "./tree-drop";
import {
  type FileTreeModel,
  pickedPaths,
  relativePath,
  type TreeEntry,
  type TreeRow,
} from "./tree-model";
import { pageWindow } from "../window/app-windows";

/** 행 높이(px). 가상화가 이 값으로 위치를 셈한다 — 행의 CSS 높이와 같아야 한다. */
export const ROW_HEIGHT = 22;

function useModelVersion(model: FileTreeModel): number {
  return useSyncExternalStore(
    useCallback((listener) => model.subscribe(listener), [model]),
    () => model.getVersion(),
  );
}

export interface FileTreeHandlers {
  /** 파일을 연다. `preview` 면 미리보기 탭. */
  open(path: string, preview: boolean): void;
  copy(text: string): void;
  /** 이름과 파일을 함께 복사한다(src/files/copy-files.ts). 없으면 메뉴에서 뺀다. */
  copyFiles?: {
    /** 복사할 파일. 다른 머신의 트리면 경로가 없다. */
    of(path: string): CopiedFile;
    copy(files: readonly CopiedFile[]): void;
  };
  /** 없으면 메뉴에서 뺀다. */
  reveal?(path: string): void;
  openWith?(path: string): void;
  /** 「이 폴더에서 찾기」(src/search). 파일이면 그 폴더에서 찾는다. 없으면 메뉴에서 뺀다. */
  findInFolder?(entry: { path: string; dir: boolean }): void;
  /** 파일 조작(M1-21). 없으면 메뉴에서 빼고 드래그를 받지 않는다. */
  ops?: Pick<FileOps, "create" | "rename" | "remove" | "move">;
  /** 「터미널에서 열기」. 폴더 경로를 받는다. */
  openInTerminal?(dir: string): void;
  /** 「히스토리 보기」(파일만). 없으면 메뉴에서 뺀다. */
  history?(path: string): void;
}

function TreeRowView({
  row,
  look,
  rowProps,
  toggleProps,
  query,
  strings,
  gitStrings,
  start,
  dropTarget,
  onPointerDown,
  onContextMenu,
}: {
  row: TreeRow;
  look: string;
  rowProps: ReturnType<ReturnType<typeof useTree>["rowProps"]>;
  toggleProps: ReturnType<ReturnType<typeof useTree>["toggleProps"]>;
  query: string | undefined;
  strings: FileTreeStrings;
  gitStrings: GitStatusStrings;
  start: number;
  /** 끄는 항목을 놓으면 이 폴더로 들어간다. */
  dropTarget: boolean;
  onPointerDown(row: TreeRow, e: PointerEvent<HTMLElement>): void;
  onContextMenu(row: TreeRow): void;
}) {
  const { entry, depth, expanded } = row;
  const Icon = entry.outside
    ? entry.dir
      ? FolderSymlink
      : FileSymlink
    : entry.dir
      ? expanded
        ? FolderOpen
        : entry.symlink
          ? FolderSymlink
          : Folder
      : entry.symlink
        ? FileSymlink
        : File;
  const at = query ? matchAt(row.name, query) : -1;
  /** `row.name` 의 `from` 부터 `to` 앞까지. 찾은 곳을 칠한다. */
  const part = (from: number, to: number): ReactNode => {
    const start = Math.max(from, at);
    const end = Math.min(to, at + (query?.length ?? 0));
    if (at < 0 || start >= end) return row.name.slice(from, to);
    return (
      <>
        {row.name.slice(from, start)}
        <mark className="bg-ui-match text-ui-accent-foreground">{row.name.slice(start, end)}</mark>
        {row.name.slice(end, to)}
      </>
    );
  };
  // 이은 줄에서는 바깥 폴더를 흐리게 둔다 — 또렷한 맨 안쪽 폴더가 동작이 닿는 폴더다.
  const inner = row.name.length - entry.name.length;
  const name = (
    <>
      {row.through.length > 0 && (
        <span data-joined="" className="text-ui-muted-foreground">
          {part(0, inner)}
        </span>
      )}
      {part(row.through.length > 0 ? inner : 0, row.name.length)}
    </>
  );
  const git = useGitDecoration(entry.path);
  // git 상태 색이 흐림보다 앞선다 — 벤더 파일도 바뀌었으면 바뀐 색이다. ignore 된 항목은 git.ignored 색에 기울임(색이 아닌 표지)이다.
  const tone = git
    ? gitToneClass(git)
    : entry.ignored
      ? "text-git-ignored"
      : entry.dim || entry.outside
        ? "text-ui-muted-foreground"
        : "";
  return (
    <div
      {...rowProps}
      data-path={entry.path}
      data-ignored={entry.ignored ? "" : undefined}
      data-dim={entry.dim ? "" : undefined}
      data-outside={entry.outside ? "" : undefined}
      data-drop-target={dropTarget ? "" : undefined}
      data-git={git?.tone}
      title={entry.outside ? strings.outside : git ? gitStatusTitle(git, gitStrings) : undefined}
      onPointerDown={(e) => onPointerDown(row, e)}
      onContextMenu={() => onContextMenu(row)}
      style={{
        height: ROW_HEIGHT,
        transform: `translateY(${start}px)`,
        paddingLeft: treePadding(depth, 4),
        ...treeGuides(depth, 4),
      }}
      className={`absolute top-0 left-0 flex w-full cursor-default items-center gap-1 pr-2 whitespace-nowrap select-none ${look} ${tone} ${dropTarget ? "outline outline-1 -outline-offset-1 outline-ui-accent" : ""}`}
    >
      <TreeArrow open={entry.dir ? expanded : undefined} {...toggleProps} />
      <Icon size={14} aria-hidden className="flex-none" />
      <span className={`min-w-0 truncate ${entry.ignored ? "italic" : ""}`}>{name}</span>
      {entry.outside && <span className="truncate text-ui-sm">{strings.outside}</span>}
      <GitStatusMark decoration={git} strings={gitStrings} className="ml-auto pl-1" />
      {row.loading && <span className="truncate text-ui-sm">{strings.loading}</span>}
      {row.error && (
        <span role="alert" className="truncate text-ui-sm text-ui-danger">
          {strings.failed(row.error)}
        </span>
      )}
    </div>
  );
}

/**
 * 트리 화면. `model` 의 행을 가상화해 그리고 키보드 · 마우스 · speed search · 우클릭 메뉴를 받는다. `scrollTo` 가 바뀌면(번호가
 * 오르면) 고른 행을 화면 안으로 굴리고 트리에 포커스를 준다(「프로젝트 뷰에서 선택」).
 */
export function FileTree({
  model,
  handlers,
  platform,
  focusRequest = 0,
  className = "",
}: {
  model: FileTreeModel;
  handlers: FileTreeHandlers;
  /** 「Finder 에서 보기」 의 이름. */
  platform: Platform;
  /** 오를 때마다 고른 행을 화면 안으로 굴리고 트리에 포커스를 준다. */
  focusRequest?: number;
  className?: string;
}) {
  const strings = useFileTreeStrings();
  const copyKey = useFirstShortcut("files.copy");
  const relativeKey = useFirstShortcut("fileTree.copyRelativePath");
  const treeStrings = useAppStrings().tree;
  const projectStrings = useProjectStrings();
  const project = projectStrings.editor;
  const gitStrings = projectStrings.git.status;
  const openWith = useAppStrings().openWith;
  const findStrings = useFindStrings();
  const historyStrings = useGitHistoryStrings();
  useModelVersion(model);
  const rows = model.rows();
  const now = model.picked();
  // 합친 줄의 바깥 폴더를 골랐으면(「프로젝트 뷰에서 선택」) 그 줄이다.
  const picked = useMemo((): Picked => {
    const row = new Map(rows.flatMap((r) => r.through.map((p) => [p, r.entry.path])));
    if (row.size === 0) return now;
    const at = (p: string | undefined) => (p === undefined ? undefined : (row.get(p) ?? p));
    return {
      selected: [...new Set(now.selected.map((p) => at(p)!))],
      anchor: at(now.anchor),
      lead: at(now.lead),
    };
  }, [now, rows]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menuRow, setMenuRow] = useState<TreeRow>();
  const [menuAt, setMenuAt] = useState<ContextMenuPoint | null>(null);
  /** 끄는 중이면 놓을 폴더(그 행을 테두리로 보인다)와 복사 여부. */
  const [drag, setDrag] = useState<TreeDragState>();
  const stopDrag = useRef<() => void>(undefined);
  useEffect(() => () => stopDrag.current?.(), []);
  /** 고른 행을 다음 그림 뒤에 화면 안으로 굴린다. */
  const [scrollPending, setScrollPending] = useState(0);

  const items = useMemo(
    () =>
      rows.map(({ entry, name, depth, expanded }): TreeItem => ({
        key: entry.path,
        depth,
        label: name,
        open: entry.dir ? expanded : undefined,
      })),
    [rows],
  );
  const ui = useTree({
    items,
    picked,
    onPick: (next, by) => {
      // 접어서 가려지는 것은 모델이 정한다(`collapse`).
      if (by === "toggle") return;
      model.pick(next);
      const only = next.selected.length === 1 && next.selected[0] === next.lead;
      const row = by === "click" && only ? rowOf(next.lead!) : undefined;
      if (row && !row.entry.dir && !row.entry.outside) handlers.open(row.entry.path, true);
    },
    scroller: scrollRef,
    rowHeight: ROW_HEIGHT,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
    onToggle: (path, open) => (open ? void model.expand(path) : model.collapse(path)),
    onActivate: (path) => {
      const row = rowOf(path);
      if (!row || row.entry.outside) return;
      if (row.entry.dir) void model.toggle(path);
      else handlers.open(path, false);
    },
    onMenu: (e, row) => {
      const at = menuPoint(e, { mac: platform === "mac", row });
      if (!at) return false;
      setMenuRow(rowOf(model.selected()) ?? rows[0]);
      setMenuAt(at);
      return true;
    },
    idPrefix: "file-tree-row",
  });
  useCopySource(scrollRef, {
    any: () => handlers.copyFiles !== undefined && pickedPaths(model).length > 0,
    files: () => pickedPaths(model).map((p) => handlers.copyFiles!.of(p)),
  });
  const rowOf = (path: string | undefined) => rows.find((r) => r.entry.path === path);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.entry.path ?? index,
    overscan: 12,
    rangeExtractor: ui.keepLead,
  });
  const selectedIndex = ui.leadIndex;

  // 요청 하나에 한 번만 굴린다 — 위에서 폴더가 펼쳐져 고른 행의 번호가 바뀌어도 사람이 굴린 자리를 빼앗지 않게.
  const scrolled = useRef(0);
  useLayoutEffect(() => {
    if (scrollPending === scrolled.current || selectedIndex < 0) return;
    scrolled.current = scrollPending;
    virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
  }, [scrollPending, selectedIndex, virtualizer]);

  useEffect(() => {
    if (focusRequest === 0) return;
    setScrollPending((n) => n + 1);
    scrollRef.current?.focus({ preventScroll: true });
  }, [focusRequest]);

  const root = model.getRoot();
  const target = menuRow?.entry;
  /** 메뉴가 닿는 것. 고른 것 밖의 자리(빈자리 · 루트)면 그 줄 하나다. */
  const targets = target && picked.selected.includes(target.path) ? model.targets() : [];
  const many = targets.length > 1;
  const single = { disabledReason: many ? treeStrings.oneOnly : undefined };

  /** 행을 누르면 끌기를 따라가기 시작한다(왼쪽 단추, 루트 행은 끌지 않는다). ⌃클릭은 macOS 의 우클릭이다. */
  const startDrag = (row: TreeRow, e: PointerEvent<HTMLElement>) => {
    const tree = scrollRef.current;
    if (handlers.ops === undefined || row.depth === 0 || e.button !== 0 || e.ctrlKey || !tree)
      return;
    // 고른 것 위에서 끌면 고른 것 모두, 밖이면 그 줄만.
    const { path } = row.entry;
    const paths = picked.selected.includes(path) ? model.targets() : [path];
    stopDrag.current?.();
    stopDrag.current = trackTreeDrag({
      tree,
      paths,
      start: { x: e.clientX, y: e.clientY },
      pointerId: e.pointerId,
      // 끄는 동안 트리가 바뀌어도(감시) 지금의 행으로 판정한다.
      folderAt: (element) => {
        const top = model.getRoot();
        if (top === undefined || !element || !tree.contains(element)) return undefined;
        const path = element.closest("[role=treeitem]")?.getAttribute("data-path");
        const entry = path ? model.rows().find((r) => r.entry.path === path)?.entry : undefined;
        return entry ? folderOf(entry, top) : top;
      },
      onChange: setDrag,
      onDrop: (paths, dir, copy) => void handlers.ops?.move(paths, dir, copy),
    });
  };
  /** 복사할 경로: 여럿이면 고른 것 모두(폴더와 그 안의 것을 함께 골랐으면 둘 다). */
  const copied = () => (many ? pickedPaths(model) : [target!.path]);
  const menuFolder = (entry: TreeEntry | undefined) =>
    entry && root !== undefined ? folderOf(entry, root) : root;

  return (
    <>
      <div className={`relative flex min-h-0 flex-1 flex-col ${className}`}>
        {ui.searchBox}
        <div className={`flex min-h-0 flex-1 flex-col ${FOCUS_FRAME}`}>
          {/* 트리 밖에 둔다 — 트리 안의 글은 WebKit 이 트리를 generic 으로 내리게 한다(src/test-support/aria-tree.ts). */}
          {root === undefined && <p className="p-2 text-ui-muted-foreground">{strings.noRoot}</p>}
          <div
            ref={scrollRef}
            aria-label={strings.label}
            {...ui.treeProps}
            data-keymap-context="fileTree"
            onContextMenu={(e) => {
              // 빈 자리를 누르면 루트가 대상이다. 행은 제 처리기가 먼저 정했다.
              if (e.target === scrollRef.current || e.target === e.currentTarget.firstChild)
                setMenuRow(rows[0]);
              setMenuAt(menuPoint(e, { mac: platform === "mac" }));
            }}
            data-dragging={drag ? (drag.copy ? "copy" : "move") : undefined}
            className={`min-h-0 flex-1 overflow-auto text-ui-base data-[dragging=copy]:cursor-copy data-[dragging=copy]:[&_*]:cursor-copy data-[dragging=move]:cursor-grabbing data-[dragging=move]:[&_*]:cursor-grabbing ${FOCUS_FRAME_CHILD}`}
          >
            {root !== undefined && (
              <div
                role="presentation"
                className="relative w-full"
                style={{ height: virtualizer.getTotalSize() }}
              >
                {virtualizer.getVirtualItems().map((item) => {
                  const row = rows[item.index];
                  if (!row) return null;
                  return (
                    <TreeRowView
                      key={item.key}
                      row={row}
                      look={treeRowClass({
                        picked: ui.isPicked(row.entry.path),
                        lead: item.index === ui.leadIndex,
                      })}
                      rowProps={ui.rowProps(item.index)}
                      toggleProps={ui.toggleProps(item.index)}
                      query={ui.query}
                      strings={strings}
                      gitStrings={gitStrings}
                      start={item.start}
                      dropTarget={drag !== undefined && row.entry.path === drag.dir}
                      onPointerDown={startDrag}
                      onContextMenu={(r) => {
                        ui.pickForMenu(item.index);
                        setMenuRow(r);
                      }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
      <ContextMenu
        at={menuAt}
        onClose={() => setMenuAt(null)}
        label={many || !target ? strings.label : target.path.split("/").at(-1)!}
        fallbackFocusRef={scrollRef}
      >
        {handlers.ops && (
          <>
            <MenuItem
              {...single}
              disabled={many || menuFolder(target) === undefined}
              onSelect={() => {
                const dir = menuFolder(target);
                if (dir !== undefined) void handlers.ops?.create(dir, "file");
              }}
            >
              {strings.ops.menu.newFile}
            </MenuItem>
            <MenuItem
              {...single}
              disabled={many || menuFolder(target) === undefined}
              onSelect={() => {
                const dir = menuFolder(target);
                if (dir !== undefined) void handlers.ops?.create(dir, "dir");
              }}
            >
              {strings.ops.menu.newFolder}
            </MenuItem>
            <MenuItem
              {...single}
              disabled={many || !target || target.path === root}
              onSelect={() => target && void handlers.ops?.rename(target.path)}
            >
              {strings.ops.menu.rename}
            </MenuItem>
            <MenuItem
              disabled={targets.length === 0}
              onSelect={() => void handlers.ops?.remove(targets)}
            >
              {strings.ops.menu.delete}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        {handlers.copyFiles && (
          <MenuItem
            shortcut={copyKey}
            disabled={!target}
            onSelect={() => {
              const { of, copy } = handlers.copyFiles!;
              if (target) copy(copied().map(of));
            }}
          >
            {projectStrings.git.files.copy}
          </MenuItem>
        )}
        <MenuItem disabled={!target} onSelect={() => target && handlers.copy(copied().join("\n"))}>
          {project.actions.copyPath}
        </MenuItem>
        <MenuItem
          shortcut={relativeKey}
          disabled={!target}
          onSelect={() =>
            target &&
            handlers.copy(
              copied()
                .map((path) => relativePath(path, root))
                .join("\n"),
            )
          }
        >
          {strings.copyRelativePath}
        </MenuItem>
        {handlers.reveal && (
          <MenuItem
            {...single}
            disabled={many || !target || target.outside}
            onSelect={() => target && handlers.reveal?.(target.path)}
          >
            {project.actions.reveal(platform)}
          </MenuItem>
        )}
        {handlers.openInTerminal && (
          <MenuItem
            {...single}
            disabled={many || !target || target.outside || menuFolder(target) === undefined}
            onSelect={() => {
              const dir = menuFolder(target);
              if (dir !== undefined) handlers.openInTerminal?.(dir);
            }}
          >
            {strings.ops.menu.openInTerminal}
          </MenuItem>
        )}
        {handlers.openWith && (
          <MenuItem
            {...single}
            disabled={many || !target || target.outside}
            onSelect={() => target && handlers.openWith?.(target.path)}
          >
            {openWith.action}
          </MenuItem>
        )}
        {handlers.findInFolder && (
          <MenuItem
            {...single}
            disabled={many || !target || target.outside}
            onSelect={() => target && handlers.findInFolder?.(target)}
          >
            {findStrings.inFolder}
          </MenuItem>
        )}
        {handlers.history && (
          <MenuItem
            // 서브모듈 · 중첩 저장소 안의 파일은 이 저장소의 이력에 없다.
            {...single}
            disabled={
              many ||
              !target ||
              target.dir ||
              target.outside ||
              nestedRepository(model, target.path) !== undefined
            }
            onSelect={() => target && handlers.history?.(target.path)}
          >
            {historyStrings.menu}
          </MenuItem>
        )}
      </ContextMenu>
    </>
  );
}

/** 툴 윈도우 머리의 버튼(「열린 파일 선택」 · 무시된 파일 숨기기/보이기). */
function TreeToolbar({ model }: { model: FileTreeModel }) {
  const [joined, setJoined] = useViewState("fileTree.joinFolders", true);
  useLayoutEffect(() => model.setJoinsFolders(joined), [model, joined]);
  const strings = useFileTreeStrings();
  const { registry } = useKeymap();
  useRegistryVersion(registry);
  useModelVersion(model);
  const hidden = model.ignoredMode() === "hide";
  const selectIn = registry.get("fileTree.selectIn");
  return (
    <div className="flex h-[26px] flex-none items-center justify-end gap-1 border-b border-ui-border px-1">
      <Button
        variant="ghost"
        size="icon"
        muted
        aria-label={strings.actions.selectIn}
        disabled={!selectIn}
        onClick={() => registry.run("fileTree.selectIn")}
      >
        <LocateFixed size={14} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        muted
        aria-label={strings.joinFolders}
        aria-pressed={joined}
        onClick={() => setJoined(!joined)}
      >
        <FoldHorizontal size={14} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        muted
        aria-label={hidden ? strings.showIgnored : strings.hideIgnored}
        aria-pressed={hidden}
        onClick={() => model.setIgnoredMode(hidden ? "dim" : "hide")}
      >
        {hidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
      </Button>
    </div>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 트리 범위로 Host 의 파일 조작을 부른다(file-ops.ts 의 `rpc`). 사람이 고른 조작이라 프로젝트 범위 전체로 쓴다(`reach: "project"` —
 * 19-v1-plan V1-38: 메인 체크아웃 트리에서 그 안의 연결 워크트리 파일도 만들고 지운다. 언어 서버 편집 길은 체크아웃으로 좁다).
 */
function hostOps() {
  const scope = () => {
    const { client, projectId, worktree } = treeScope.getState();
    if (!client || projectId === undefined) throw new Error("Host is not connected");
    return { client, base: { projectId, worktree: worktree ?? null, reach: "project" as const } };
  };
  return {
    create: (path: string, kind: "file" | "dir"): Promise<FsCreated> => {
      const { client, base } = scope();
      return client.call("fs.create", { ...base, path, kind });
    },
    rename: (from: string, to: string): Promise<FsMoved> => {
      const { client, base } = scope();
      return client.call("fs.rename", { ...base, from, to });
    },
    copy: (from: string, to: string): Promise<FsCopied> => {
      const { client, base } = scope();
      return client.call("fs.copy", { ...base, from, to });
    },
    trash: (paths: string[], permanent: boolean): Promise<FsTrashed> => {
      const { client, base } = scope();
      return client.call("fs.trash", { ...base, paths, permanent });
    },
  };
}

/**
 * 프로젝트 툴 윈도우(project-window.tsx 의 `TOOL_WINDOWS`). 창의 트리 모델(project-view.tsx)을 그리고, 파일은 창의 에디터
 * 작업 공간으로 열고(탭이 그 워크트리를 기억한다), 「프로젝트 뷰에서 선택」 요청을 받는다. 파일 조작(M1-21)의 액션 · 대화상자 ·
 * Finder 드롭도 여기서 잇는다.
 */
export function FileTreeToolWindow(_props: IDockviewPanelProps) {
  const model = windowFileTree();
  const workspace = useEditorWorkspace();
  const notify = useNotify();
  const editorStrings = useProjectStrings().editor;
  const strings = useFileTreeStrings();
  const { platform, registry } = useKeymap();
  // 액션이 등록 · 해제되면 메뉴의 「히스토리 보기」 를 둘지 다시 정한다.
  const actionsVersion = useRegistryVersion(registry);
  const { client } = useHost();
  // 트리는 활성 체크아웃의 것이다 — 행의 경로만으로는 로컬 · 원격이 갈리지 않을 수 있어(같은 절대 경로) 머신을 표지로 둔다.
  const machine = useActiveMachine();
  const dialogs = useFileDialogs();
  const latest = useRef({ notify, editorStrings, strings, dialogs });
  latest.current = { notify, editorStrings, strings, dialogs };

  const { run, openPopup, popup } = useOpenWith({
    target: () => undefined,
    onError: (message) => {
      if (message) latest.current.notify({ level: "error", title: message });
    },
  });

  const reveal = useStore(revealRequests);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    const path = reveal.path;
    if (path === undefined) return;
    revealRequests.setState({ path: undefined });
    void model.reveal(path).then((found) => {
      if (found) setFocusRequest((n) => n + 1);
    });
  }, [reveal, model]);

  const ops = useMemo(
    () =>
      fileOps({
        rpc: hostOps(),
        importDrop: (dropId, dir) => {
          const { projectId, worktree } = treeScope.getState();
          if (projectId === undefined) return Promise.reject(new Error("no project"));
          return tauriDropNative.importDrop({
            dropId,
            projectId,
            worktree,
            dir,
            title: latest.current.strings.ops.drop.task,
          });
        },
        workspace,
        model,
        strings: strings.ops,
        notify: (input) => latest.current.notify(input),
        askName: (q) => latest.current.dialogs.askName(q),
        confirm: (q) => latest.current.dialogs.confirm(q),
        open: (path) => {
          const { worktree } = treeScope.getState();
          void workspace.open({ path, worktree }).then((panel) => {
            if (panel) requestAnimationFrame(() => workspace.view(panel.id)?.focus());
          });
        },
      }),
    [workspace, model, strings],
  );

  const openInTerminal = useCallback(
    (dir: string) => {
      const dock = workspace.api();
      if (dock) showPanel(dock, "terminal");
      const tabs = windowTerminals();
      tabs.open({ cwd: dir, worktree: treeScope.getState().worktree });
      requestAnimationFrame(() => tabs.active()?.focus());
    },
    [workspace],
  );

  const copyText = useCallback(
    (text: string) =>
      void navigator.clipboard.writeText(text).catch((e: unknown) =>
        latest.current.notify({
          level: "error",
          title: latest.current.editorStrings.copyFailed,
          body: errorText(e),
        }),
      ),
    [],
  );
  const copyFiles = useCopyFiles();

  const actions = useMemo(
    () =>
      fileOpsActions({
        strings: { ...strings.actions, copyRelativePath: strings.copyRelativePath },
        copyText,
        model,
        ops,
        canOpenTerminal: () => client !== undefined,
        openInTerminal,
      }),
    [strings, model, ops, client, openInTerminal, copyText],
  );
  useRegisterActions(actions);

  // Finder 에서 트리 위로 드롭하면 그 폴더(빈 자리면 루트)로 복사한다. 트리 밖 드롭(터미널 등)은 다른 곳이 받는다.
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    tauriDropNative
      .listen((drop) => {
        const tree = containerRef.current?.querySelector<HTMLElement>("[role=tree]");
        const root = model.getRoot();
        if (!tree || root === undefined) return;
        const scale = pageWindow.devicePixelRatio || 1;
        const dir = dropFolderAt(
          tree,
          { x: drop.x / scale, y: drop.y / scale },
          root,
          (path) => model.rows().find((r) => r.entry.path === path)?.entry,
        );
        if (dir !== undefined) void ops.importDrop(drop.id, dir);
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch(() => {
        // Tauri 밖(시험 · 웹): 드롭을 받지 않는다.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [model, ops]);

  const handlers = useMemo((): FileTreeHandlers => {
    const target = (file: string) => {
      const { projectId, name, worktree } = treeScope.getState();
      if (projectId === undefined || name === undefined) return undefined;
      return { projectId, name, worktree, file };
    };
    return {
      open: (path, preview) => {
        const { worktree } = treeScope.getState();
        void workspace.open({ path, worktree, preview }).then((panel) => {
          // 고정 탭으로 열었으면 에디터로 간다. 미리보기는 트리에 남아 계속 고를 수 있게 한다.
          if (!preview && panel) requestAnimationFrame(() => workspace.view(panel.id)?.focus());
        });
      },
      copy: copyText,
      copyFiles: {
        of: (path) => ({
          name: baseName(path),
          ...(machine === LOCAL_MACHINE && { path, worktree: treeScope.getState().worktree }),
        }),
        copy: copyFiles,
      },
      reveal: (path) => {
        const t = target(path);
        if (t) void run(t, REVEAL_TOOLS[platform]);
      },
      openWith: (path) => {
        const t = target(path);
        if (t) openPopup(t);
      },
      findInFolder,
      ops,
      openInTerminal,
      ...(registry.isAvailable("git.showFileHistory") && {
        history: (path: string) =>
          void registry.run("git.showFileHistory", {
            path,
            ...(treeScope.getState().worktree !== undefined && {
              worktree: treeScope.getState().worktree,
            }),
          }),
      }),
    };
    // `actionsVersion` 은 읽지 않지만 바뀌면 다시 만든다(`isAvailable` 의 답이 바뀐다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    model,
    workspace,
    run,
    openPopup,
    platform,
    ops,
    openInTerminal,
    registry,
    actionsVersion,
    copyText,
    copyFiles,
    machine,
  ]);

  return (
    <div
      ref={containerRef}
      data-machine={machine}
      className="flex h-full flex-col bg-ui-panel text-ui-foreground"
    >
      <TreeToolbar model={model} />
      <FileTree model={model} handlers={handlers} platform={platform} focusRequest={focusRequest} />
      {popup}
      {dialogs.element}
    </div>
  );
}
