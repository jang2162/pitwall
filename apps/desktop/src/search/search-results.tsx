// 「검색 결과」 툴 윈도우(10-ui 「S4. 프로젝트 창 (메인)」 하단 툴 윈도우, 12-m1-plan M1-20): 전체에서 찾기 팝업에서 고정한 결과를 파일별 트리로 보인다.
// 행은 TanStack Virtual 로 보이는 것만 그린다(결과는 많아야 1만 줄 + 파일 행). 고정한 검색이 아직 돌면 여기서 이어 받고 멈출 수 있다.
// 언어 서버의 사용처(위치 팝업의 `⌘↩` — 15-m4-plan M4-08, 결정 M4-D22)도 같은 트리로 받는다 — 줄은 위치로 가기로 열고, 루트 밖
// 파일의 줄은 읽기 토큰째 외부 소스 탭으로 연다.
//
// 키와 여럿 고르기는 ui/tree 다. Enter · 더블클릭은 줄을 그 위치에서 연다(파일 행은 펼치고 접는다).

import type { SearchLine } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IDockviewPanelProps } from "dockview-react";
import { File, Square } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { useEditorWorkspace } from "../editor/editor-workspace";
import { LOCAL_MACHINE } from "../checkout/checkout";
import { type CopiedFile, useCopySource } from "../files/copy-files";
import type { UsageFile } from "../lsp/navigation";
import { NOTHING, type Picked } from "../ui/tree/selection";
import { TreeArrow, treeRowClass } from "../ui/tree/tree-row";
import { type TreeItem, useTree } from "../ui/tree/use-tree";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../ui/focus-ring";
import { openSnapshotRow, useFindWindow } from "./find-in-files";
import { FindStatusText, useFindSnapshot } from "./find-popup";
import type { FindSession } from "./find-session";
import { baseName, MatchText } from "./match-text";
import { useFindStrings } from "./strings";

const ROW_HEIGHT = 22;

/** 트리의 파일 하나. 사용처는 루트 밖 파일이면 읽기 토큰을 든다. */
interface TreeFile {
  readonly path: string;
  readonly token?: string;
  readonly lines: readonly SearchLine[];
}

type ResultRow<F extends TreeFile = TreeFile> =
  | { kind: "file"; file: F; collapsed: boolean }
  | { kind: "line"; file: F; line: SearchLine };

/** 파일의 열쇠(펼침 · 선택). 루트 밖 파일은 토큰으로 가른다. */
const fileKey = (file: TreeFile) => file.token ?? file.path;

/** 파일 행 다음에 (펼쳤으면) 그 줄 행들. */
export function resultRows<F extends TreeFile>(
  files: readonly F[],
  collapsed: ReadonlySet<string>,
): ResultRow<F>[] {
  const rows: ResultRow<F>[] = [];
  for (const file of files) {
    const closed = collapsed.has(fileKey(file));
    rows.push({ kind: "file", file, collapsed: closed });
    if (!closed) for (const line of file.lines) rows.push({ kind: "line", file, line });
  }
  return rows;
}

function rowKey(row: ResultRow): string {
  return row.kind === "file" ? fileKey(row.file) : `${fileKey(row.file)}:${row.line.line}`;
}

/** 파일의 폴더(트리 행의 흐린 꼬리). */
function dirName(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at > 0 ? path.slice(0, at) : "";
}

export function SearchResultsToolWindow(_props: IDockviewPanelProps) {
  const T = useFindStrings();
  const pinned = useFindWindow((s) => s.pinned);
  return (
    <div className="flex h-full flex-col bg-ui-panel text-ui-foreground">
      {pinned?.kind === "find" ? (
        // 고정이 바뀌면 펼침 · 선택을 처음부터.
        <PinnedResults key={pinned.seq} session={pinned.session} query={pinned.options.query} />
      ) : pinned?.kind === "usages" ? (
        <PinnedUsages key={pinned.seq} title={pinned.title} files={pinned.files} />
      ) : (
        <p className="p-2 text-ui-sm text-ui-muted-foreground">{T.resultsEmpty}</p>
      )}
    </div>
  );
}

function PinnedResults({ session, query }: { session: FindSession; query: string }) {
  const T = useFindStrings();
  const workspace = useEditorWorkspace();
  const snapshot = useFindSnapshot(session);
  return (
    <ResultTree
      // 파일 배열은 받는 동안 같은 배열에 쌓이고 청크마다 스냅숏이 바뀐다(find-session.ts) — 스냅숏으로 다시 펼친다.
      files={snapshot.files}
      version={snapshot}
      label={T.resultsTitle(query)}
      status={
        <span className="flex min-w-0 flex-1 text-ui-muted-foreground">
          <FindStatusText snapshot={snapshot} strings={T} />
        </span>
      }
      action={
        snapshot.status === "searching" && (
          <button
            type="button"
            onClick={() => session.cancel()}
            className="flex flex-none items-center gap-1 rounded-sm px-1 text-ui-muted-foreground hover:bg-ui-hover hover:text-ui-foreground"
          >
            <Square size={10} aria-hidden />
            {T.stop}
          </button>
        )
      }
      place={({ path }) =>
        snapshot.machine === undefined || snapshot.machine === LOCAL_MACHINE
          ? { path, worktree: snapshot.params?.worktree ?? undefined }
          : {}
      }
      open={(file, line) => openSnapshotRow(workspace, snapshot, { file, line })}
    />
  );
}

/** 언어 서버의 사용처(M4-08). 줄은 위치로 가기로 연다 — 루트 밖 파일은 토큰째. */
function PinnedUsages({ title, files }: { title: string; files: readonly UsageFile[] }) {
  const workspace = useEditorWorkspace();
  return (
    <ResultTree
      files={files}
      version={files}
      label={title}
      place={({ path, worktree, machine }) =>
        machine === undefined || machine === LOCAL_MACHINE ? { path, worktree } : {}
      }
      open={(file, line) =>
        void workspace.navigateTo(
          {
            path: file.path,
            ...(file.machine !== undefined && { machine: file.machine }),
            ...(file.token !== undefined
              ? { token: file.token }
              : file.worktree !== undefined && { worktree: file.worktree }),
            line: line.line,
            column: (line.ranges[0]?.start ?? 0) + 1,
          },
          { record: true },
        )
      }
    />
  );
}

function ResultTree<F extends TreeFile>({
  files,
  version,
  label,
  status,
  action,
  place,
  open,
}: {
  files: readonly F[];
  /** 바뀌면 다시 펼친다(같은 배열에 쌓이는 찾기 결과). */
  version: unknown;
  label: string;
  status?: ReactNode;
  action?: ReactNode;
  /** 복사할 파일의 자리. 다른 머신의 파일이면 빈 것이다. */
  place(file: F): Pick<CopiedFile, "path" | "worktree">;
  open(file: F, line: SearchLine): void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const scrollRef = useRef<HTMLDivElement>(null);
  // `version` 이 바뀌면 같은 배열이라도 다시 펼친다(찾기 결과는 받는 동안 같은 배열에 쌓인다).
  const rows = useMemo(() => resultRows(files, collapsed), [files, version, collapsed]);
  const items = useMemo(
    () =>
      rows.map((row): TreeItem =>
        row.kind === "file"
          ? { key: rowKey(row), depth: 0, open: !row.collapsed, label: baseName(row.file.path) }
          : { key: rowKey(row), depth: 1, label: row.line.preview },
      ),
    [rows],
  );
  const ui = useTree({
    items,
    picked,
    onPick: setPicked,
    scroller: scrollRef,
    rowHeight: ROW_HEIGHT,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
    onToggle: (key, unfold) =>
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (unfold) next.delete(key);
        else next.add(key);
        return next;
      }),
    onActivate: (key) => {
      const index = rows.findIndex((r) => rowKey(r) === key);
      const row = rows[index];
      if (row?.kind === "file") ui.toggle(index);
      else if (row) open(row.file, row.line);
    },
    idPrefix: "search-result",
  });

  const pickedFiles = () =>
    rows.flatMap((r) => (r.kind === "file" && ui.isPicked(rowKey(r)) ? [r.file] : []));
  useCopySource(scrollRef, {
    any: () => pickedFiles().length > 0,
    files: () => pickedFiles().map((f) => ({ name: baseName(f.path), ...place(f) })),
  });

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => (rows[index] ? rowKey(rows[index]) : index),
    overscan: 12,
    rangeExtractor: ui.keepLead,
  });
  return (
    <>
      <div className="flex h-[26px] flex-none items-center gap-2 border-b border-ui-border px-2 text-ui-sm">
        <span className="flex-none font-medium">{label}</span>
        {status}
        {action}
      </div>
      <div className={`relative flex min-h-0 flex-1 flex-col ${FOCUS_FRAME}`}>
        {ui.searchBox}
        <div
          ref={scrollRef}
          aria-label={label}
          {...ui.treeProps}
          data-keymap-context="searchResults"
          className={`min-h-0 flex-1 overflow-auto text-ui-sm ${FOCUS_FRAME_CHILD}`}
        >
          <div
            role="presentation"
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  {...ui.rowProps(item.index)}
                  key={item.key}
                  data-search-result={rowKey(row)}
                  style={{ transform: `translateY(${item.start}px)`, height: ROW_HEIGHT }}
                  className={`absolute top-0 left-0 flex w-full cursor-default items-center gap-1 pr-2 ${treeRowClass(
                    {
                      picked: ui.isPicked(rowKey(row)),
                      lead: item.index === ui.leadIndex,
                    },
                  )} ${row.kind === "file" ? "pl-1" : "pl-8"}`}
                >
                  {row.kind === "file" ? (
                    <>
                      <TreeArrow open={!row.collapsed} {...ui.toggleProps(item.index)} />
                      <File size={13} aria-hidden className="flex-none" />
                      <span className="flex-none">{baseName(row.file.path)}</span>
                      <span
                        className="min-w-0 truncate text-ui-muted-foreground"
                        title={row.file.path}
                      >
                        {dirName(row.file.path)}
                      </span>
                      <span className="ml-auto flex-none text-ui-sm text-ui-muted-foreground">
                        {row.file.lines.length}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="w-10 flex-none text-right text-ui-sm text-ui-muted-foreground">
                        {row.line.line}
                      </span>
                      <MatchText line={row.line} />
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
