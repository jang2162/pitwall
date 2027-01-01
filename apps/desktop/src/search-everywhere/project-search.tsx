// 프로젝트 창이 Search Everywhere 에 더하는 것: 파일 탭(⌘⇧O 파일로 이동), 최근 파일(⌘E), 프로젝트 탭(⌘⇧P 프로젝트 스위처)과 그 액션.
//
// - 파일: `search.files`(crates/pw-fs/src/index, 결정 M1-D5)를 창의 활성 워크트리로 찾는다(파일 트리의 루트와 같다,
//   file-tree/project-view.tsx `treeScope`). 요청은 한 번에 하나만 간다(file-search.ts). 이 창에서 최근에 본 파일(recent-files.ts)이
//   질의에 맞으면 맨 위에 둔다. 빈 질의는 최근 파일만 보인다. `이름:줄[:열]` 이면 그 줄 · 열로 연다(file-query.ts).
// - 열기는 에디터의 열기 경로(editor-workspace.tsx `open`)로, 그 행의 워크트리를 함께 싣는다(M1-09) — Host 결과는 찾을 때의
//   워크트리, 최근 파일은 그 탭을 연 워크트리(없으면 메인 체크아웃)다. 고를 때의 트리가 아니다: 트리를 다른 워크트리로 바꾼 뒤
//   고른 메인 체크아웃 파일이 그 워크트리로 열리지 않게. 그 워크트리가 사라졌으면 Host 가 열기를 거절하고 창이 알린다.
// - 프로젝트: `project.list` 를 웰컴 창과 같은 순서(즐겨찾기 → 최근에 연 것 → 이름)로. 고르면 네이티브 `open_project_window` 가 그
//   창을 열거나, 이미 열려 있으면 앞으로 가져온다(src-tauri/src/windows.rs `open_project`). 이 창의 프로젝트는 팝업만 닫는다.
// SE 팝업은 KeymapProvider 아래(이 컴포넌트 밖)에 그려지므로 결과 컴포넌트는 context 가 아니라 클로저로 이 창의 것을 받는다.

import type { Action } from "@pitwall/keymap";
import type { FileMatch } from "@pitwall/rpc-client";
import type { DockviewApi } from "dockview-react";
import { Command } from "cmdk";
import { FolderOpen, Plus } from "lucide-react";
import {
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useStore } from "zustand";

import type { EditorWorkspace } from "../editor/editor-workspace";
import { treeScope, windowFileTree } from "../file-tree/project-view";
import { type AppStrings, useAppStrings } from "../i18n/app-strings";
import { useKeymap, useRegisterActions, useSearchSource } from "../keymap/keymap-provider";
import type { KeymapNative } from "../keymap/native";
import { useHost } from "../rpc/host";
import { settingSearchSource } from "../settings/setting-search";
import { MATCH_CLASS } from "../search/match-text";
import { GROUP_HEADING_CLASS, SEARCH_ITEM_CLASS, searchFilter } from "../ui/search-popup";
import { projectIdFromQuery } from "../project-open";
import { isWindowRow, MachineMarks, useBundleRows } from "../welcome/machines";
import { matchRecent, parseFileQuery } from "./file-query";
import { FILE_LIMIT, FileSearch, type Scope } from "./file-search";
import { createRecentFiles, type RecentFiles } from "./recent-files";
import {
  MoreItem,
  type SearchMode,
  type SearchResultsProps,
  type SearchSource,
} from "./search-everywhere";

export function projectSearchActions({
  strings,
  openSearch,
  canSwitchProjects,
}: {
  strings: AppStrings["actions"];
  openSearch(mode: SearchMode): void;
  /** 프로젝트 창을 열 수 있는가(네이티브가 없으면 프로젝트 탭이 없다). */
  canSwitchProjects: boolean;
}): Action[] {
  return [
    {
      id: "search.gotoFile",
      label: strings.gotoFile,
      keywords: ["Go to File", "Navigate File"],
      run: () => openSearch("files"),
    },
    {
      id: "search.recentFiles",
      label: strings.recentFiles,
      keywords: ["Recent Files"],
      run: () => openSearch("recentFiles"),
    },
    ...(canSwitchProjects
      ? [
          {
            id: "project.switcher",
            label: strings.projectSwitcher,
            keywords: ["Switch Project", "Open Recent Project"],
            run: () => openSearch("projects"),
          } satisfies Action,
        ]
      : []),
  ];
}

/** 파일 결과 한 줄. */
interface FileRow {
  readonly path: string;
  /** 루트 기준 상대 경로(`/` 로 가른다). 루트 밖이면 경로 그대로. */
  readonly relative: string;
  readonly positions: readonly number[];
  /** 열 워크트리 꼭대기. 없으면 메인 체크아웃. */
  readonly worktree?: string;
  /** 최근 파일이 기억한 머신(M7-11). Host 결과는 없다 — 활성 체크아웃 머신의 것이다. */
  readonly machine?: string;
  readonly recent: boolean;
}

/** `path` 가 `root` 아래면 상대 경로(`/`). 아니면 그대로. */
function relativeTo(root: string | undefined, path: string): string {
  if (!root) return path;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const base = root.endsWith(sep) ? root : root + sep;
  return path.startsWith(base) ? path.slice(base.length).split(sep).join("/") : path;
}

/** 글자 위치(UTF-16)들을 칠한다. `offset` 은 `text` 가 상대 경로에서 시작하는 위치다. */
function Highlighted({
  text,
  positions,
  offset = 0,
}: {
  text: string;
  positions: ReadonlySet<number>;
  offset?: number;
}) {
  const out: ReactNode[] = [];
  let run = "";
  let marked = false;
  let i = 0;
  const flush = () => {
    if (!run) return;
    out.push(
      marked ? (
        <mark key={out.length} data-match="" className={MATCH_CLASS}>
          {run}
        </mark>
      ) : (
        <span key={out.length}>{run}</span>
      ),
    );
    run = "";
  };
  for (const ch of text) {
    const hit = positions.has(offset + i);
    if (hit !== marked) {
      flush();
      marked = hit;
    }
    run += ch;
    i += ch.length;
  }
  flush();
  return <>{out}</>;
}

/** 한 줄. 같은 줄이면 다시 그리지 않는다(키 입력마다 목록 전체가 다시 그려지지 않게). */
const FileItem = memo(function FileItem({
  row,
  line,
  column,
  deps,
  choose,
}: {
  row: FileRow;
  line?: number;
  column?: number;
  deps: Deps;
  choose: SearchResultsProps["choose"];
}) {
  const T = useAppStrings().search;
  const onSelect = () => choose(() => openFile(deps, row, line, column));
  const nameAt = row.relative.lastIndexOf("/") + 1;
  const positions = new Set(row.positions);
  return (
    <Command.Item
      value={`file:${row.path}`}
      onSelect={onSelect}
      className={SEARCH_ITEM_CLASS}
      data-path={row.path}
    >
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="flex-none">
          <Highlighted text={row.relative.slice(nameAt)} positions={positions} offset={nameAt} />
        </span>
        {nameAt > 0 && (
          <span className="min-w-0 truncate text-ui-sm text-ui-muted-foreground" title={row.path}>
            <Highlighted text={row.relative.slice(0, nameAt - 1)} positions={positions} />
          </span>
        )}
      </span>
      {line !== undefined && (
        <span className="flex-none text-ui-sm text-ui-muted-foreground">{T.atLine(line)}</span>
      )}
      {row.recent && (
        <span className="flex-none text-ui-xs text-ui-muted-foreground">{T.recentBadge}</span>
      )}
    </Command.Item>
  );
});

function Note({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className="truncate px-3 py-1 text-ui-sm text-ui-muted-foreground"
    >
      {children}
    </div>
  );
}

function Group({ heading, children }: { heading: string | undefined; children: ReactNode }) {
  if (heading === undefined) return <>{children}</>;
  return (
    <Command.Group heading={heading} className={GROUP_HEADING_CLASS}>
      {children}
    </Command.Group>
  );
}

interface Deps {
  projectId: string;
  /** 이 창의 id(창 쿼리 — 로컬 프로젝트 id 또는 묶음 id). 프로젝트 탭이 「이 창」 을 단다. */
  windowId: string;
  workspace: EditorWorkspace;
  recent: RecentFiles;
  files: FileSearch;
  openProjectWindow?: (projectId: string) => Promise<void>;
  startProject?: KeymapNative["startProject"];
}

/** 찾는 곳: 파일 트리의 프로젝트 · 활성 워크트리. */
function scopeOf(projectId: string): Scope {
  return { projectId, worktree: treeScope.getState().worktree ?? null };
}

/** 파일을 연다. 줄을 주면 그 줄 · 열로. 에디터로 포커스를 옮긴다. 위치로 가기라 떠나는 자리가 내비게이션 기록에 든다(M4-09). */
function openFile(deps: Deps, row: FileRow, line?: number, column?: number) {
  void deps.workspace.navigateTo(
    {
      path: row.path,
      ...(row.worktree !== undefined && { worktree: row.worktree }),
      ...(row.machine !== undefined && { machine: row.machine }),
      ...(line !== undefined && { line, column: column ?? 1 }),
    },
    { record: true },
  );
}

/** 최근 파일 중 질의에 맞는 것(최근 순). */
function recentRows(
  deps: Deps,
  list: readonly { path: string; worktree?: string; machine?: string }[],
  text: string,
) {
  const root = windowFileTree().getRoot();
  const rows: FileRow[] = [];
  for (const f of list) {
    const relative = relativeTo(root, f.path);
    const positions = matchRecent(relative, text);
    if (positions)
      rows.push({
        path: f.path,
        relative,
        positions,
        worktree: f.worktree,
        machine: f.machine,
        recent: true,
      });
  }
  return rows;
}

const NO_FILES: readonly FileMatch[] = [];

/**
 * 최근 파일 중 질의에 맞는 것(일치 위치는 Host 결과에 있으면 그것)을 먼저, 그다음 Host 결과. `worktree` 는 Host 결과를 찾은
 * 워크트리(없으면 메인 체크아웃).
 */
function fileRows(
  deps: Deps,
  recentList: readonly { path: string; worktree?: string }[],
  server: readonly FileMatch[],
  worktree: string | undefined,
  text: string,
): FileRow[] {
  const byPath = new Map(server.map((f) => [f.path, f]));
  const lifted = recentRows(deps, recentList, text).map((r) => {
    const hit = byPath.get(r.path);
    return hit ? { ...r, relative: hit.relative, positions: hit.positions } : r;
  });
  const seen = new Set(lifted.map((r) => r.path));
  return [
    ...lifted,
    ...server
      .filter((f) => !seen.has(f.path))
      .map((f) => ({
        path: f.path,
        relative: f.relative,
        positions: f.positions,
        ...(worktree !== undefined && { worktree }),
        recent: false,
      })),
  ];
}

function makeFileResults(deps: Deps) {
  return function FileResults({
    query,
    limit,
    heading,
    onMore,
    choose,
    onResults,
    onSettled,
  }: SearchResultsProps) {
    const T = useAppStrings().search;
    const { text, line, column } = parseFileQuery(query);
    const trimmed = text.trim();
    useEffect(() => {
      // 질의가 비면 지난 질의의 「바쁨」 재시도 · 도는 요청을 멈춘다.
      if (trimmed) deps.files.request(text, scopeOf(deps.projectId));
      else deps.files.stop();
    }, [text, trimmed]);
    // 팝업이 닫히거나 파일을 보이지 않는 탭으로 가면 멈춘다.
    useEffect(() => () => deps.files.stop(), []);
    const state = useSyncExternalStore(deps.files.subscribe, deps.files.get);
    const recentList = useStore(deps.recent.store, (s) => s.files);
    const server = trimmed ? state.files : NO_FILES;
    const worktree = state.scope?.worktree ?? undefined;
    const rows = useMemo(
      () => fileRows(deps, recentList, server, worktree, text),
      [recentList, server, worktree, text],
    );
    const max = limit ?? FILE_LIMIT;
    const shown = rows.slice(0, max);
    // Host 결과는 질의보다 늦게 온다 — 그린 뒤 팝업이 첫 줄을 고른다. 같은 질의의 결과가 다시 오면(바쁨 뒤 등) 고른 줄을 둔다.
    const resultsFor = trimmed ? state.query : undefined;
    // 바쁨이면 조금 뒤에 온다. 다른 실패는 더 오지 않는다.
    const settled = state.query === text || (state.error !== undefined && !state.busy);
    useLayoutEffect(() => {
      if (settled) onSettled?.();
    }, [settled, query, onSettled]);
    useLayoutEffect(() => {
      if (resultsFor !== undefined) onResults();
    }, [resultsFor, onResults]);
    const items = shown.map((row) => (
      <FileItem
        key={row.path}
        // 아무것도 치지 않았으면 모두 최근 파일이다. 줄마다 적지 않는다.
        row={trimmed ? row : { ...row, recent: false }}
        line={line}
        column={column}
        deps={deps}
        choose={choose}
      />
    ));
    const notes: ReactNode[] = [];
    if (trimmed && heading === undefined) {
      if (state.error)
        notes.push(
          <Note key="e" alert>
            {state.busy ? T.busy : T.failed(state.error)}
          </Note>,
        );
      else if (state.pending && shown.length === 0) notes.push(<Note key="p">{T.searching}</Note>);
      else if (state.query === text && state.matched > state.files.length)
        notes.push(<Note key="t">{T.truncated(state.files.length, state.matched)}</Note>);
    }
    if (!trimmed && shown.length === 0 && heading === undefined)
      notes.push(<Note key="r">{T.noRecentFiles}</Note>);
    if (items.length === 0 && notes.length === 0) return null;
    return (
      <Group heading={items.length > 0 ? heading : undefined}>
        {items}
        {onMore && rows.length > shown.length && <MoreItem id="files" onMore={onMore} />}
        {notes}
      </Group>
    );
  };
}

function makeRecentResults(deps: Deps) {
  return function RecentResults({ query, choose }: SearchResultsProps) {
    const T = useAppStrings().search;
    const list = useStore(deps.recent.store, (s) => s.files);
    const rows = recentRows(deps, list, query.trim());
    if (rows.length === 0) return query.trim() === "" ? <Note>{T.noRecentFiles}</Note> : null;
    return (
      <>
        {rows.map((row) => (
          <FileItem key={row.path} row={{ ...row, recent: false }} deps={deps} choose={choose} />
        ))}
      </>
    );
  };
}

function makeProjectResults(deps: Deps) {
  return function ProjectResults({ query, limit, heading, onMore, choose }: SearchResultsProps) {
    const T = useAppStrings().search;
    // 줄은 묶음 하나다 — 웰컴 창과 같은 줄 · 순서(welcome/machines.tsx, 18-m7-plan M7-11b ②).
    const { rows, projects } = useBundleRows();
    const scored = rows
      .map((p) => ({ p, score: searchFilter(p.name, query, p.project?.roots.slice(0, 1) ?? []) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    const shown = limit === undefined ? scored : scored.slice(0, limit);
    const open = (id: string) => {
      if (!deps.openProjectWindow) return;
      deps
        .openProjectWindow(id)
        .catch((e: unknown) => console.warn("[search] project not opened", id, e));
    };
    if (projects.error && heading === undefined)
      return <Note alert>{T.failed(String(projects.error))}</Note>;
    // 차례가 마지막이고 프로젝트 목록이 온 뒤에만 보인다 — Enter 의 처음 고름은 늘 프로젝트다. 목록이 길어도 보이게 맨 아래에 붙는다.
    const starts =
      heading === undefined && deps.startProject && projects.data
        ? [
            { kind: "new" as const, label: T.newProject, Icon: Plus },
            { kind: "folder" as const, label: T.openFolder, Icon: FolderOpen },
          ].filter((s) => searchFilter(s.label, query) > 0)
        : [];
    if (shown.length === 0 && starts.length === 0) return null;
    return (
      <Group heading={heading}>
        {shown.map(({ p }) => (
          <Command.Item
            key={p.id}
            value={`project:${p.id}`}
            onSelect={() => choose(() => !isWindowRow(p, deps.windowId) && open(p.id))}
            className={SEARCH_ITEM_CLASS}
          >
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="flex-none">{p.name}</span>
              <span
                className="min-w-0 truncate text-ui-sm text-ui-muted-foreground"
                title={p.project?.roots[0]}
              >
                {p.project?.roots[0]}
              </span>
            </span>
            <MachineMarks machines={p.machines} />
            {isWindowRow(p, deps.windowId) && (
              <span className="flex-none text-ui-sm text-ui-muted-foreground">
                {T.currentProject}
              </span>
            )}
          </Command.Item>
        ))}
        {onMore && scored.length > shown.length && <MoreItem id="projects" onMore={onMore} />}
        {starts.length > 0 && (
          <div className="sticky -bottom-1 border-t border-ui-border bg-ui-panel py-1">
            {starts.map(({ kind, label, Icon }) => (
              <Command.Item
                key={kind}
                value={`project-start:${kind}`}
                onSelect={() =>
                  choose(() => {
                    deps
                      .startProject?.(kind)
                      .catch((e: unknown) => console.warn("[search] project not started", kind, e));
                  })
                }
                className={SEARCH_ITEM_CLASS}
              >
                <Icon aria-hidden size={14} className="flex-none text-ui-muted-foreground" />
                {label}
              </Command.Item>
            ))}
          </div>
        )}
      </Group>
    );
  };
}

/** 프로젝트 창의 파일로 이동 · 최근 파일 · 프로젝트 스위처. 창이 사는 동안 하나 둔다. */
export function ProjectSearch({
  projectId,
  windowId = projectIdFromQuery(window.location.search) ?? projectId,
  workspace,
  api,
  openProjectWindow,
  startProject,
  recent: given,
}: {
  projectId: string;
  /** 이 창의 id. 없으면 창 쿼리, 그것도 없으면(시험) `projectId`. */
  windowId?: string;
  workspace: EditorWorkspace;
  /** 도킹 영역. 최근 파일은 그 에디터 탭의 활성화로 센다. */
  api: DockviewApi | undefined;
  /** 다른 프로젝트 창을 열거나 앞으로 가져온다. 없으면 프로젝트 탭이 없다. */
  openProjectWindow?: (projectId: string) => Promise<void>;
  /** 시작 화면의 「새 프로젝트」 · 「폴더 열기」. 없으면 프로젝트 탭에 두 줄이 없다. */
  startProject?: KeymapNative["startProject"];
  /** 창의 최근 파일. 창이 저장 · 복원한다(layout/project-window.tsx). 없으면 여기서 만든다. */
  recent?: RecentFiles;
}) {
  const { openSearch } = useKeymap();
  const strings = useAppStrings().actions;
  const { client } = useHost();
  const clientRef = useRef(client);
  clientRef.current = client;
  const [own] = useState(createRecentFiles);
  const recent = given ?? own;
  const [files] = useState(
    () =>
      new FileSearch((params, signal) => {
        const c = clientRef.current;
        if (!c) return Promise.reject(new Error("Host is not connected"));
        return c.call("search.files", params, { signal });
      }),
  );
  // 시작과 정리를 짝으로 건다 — StrictMode(dev)의 정리 · 다시 걸기 뒤에도 쓰게(file-search.ts `start`).
  useEffect(() => {
    files.start();
    return () => files.dispose();
  }, [files]);
  useEffect(() => (api ? recent.track(api) : undefined), [api, recent]);

  const actions = useMemo(
    () =>
      projectSearchActions({
        strings,
        openSearch,
        canSwitchProjects: openProjectWindow !== undefined,
      }),
    [strings, openSearch, openProjectWindow],
  );
  useRegisterActions(actions);

  const deps = useRef<Deps>(undefined as never);
  deps.current = { projectId, windowId, workspace, recent, files, openProjectWindow, startProject };
  const sources = useMemo(() => {
    const live: Deps = {
      get projectId() {
        return deps.current.projectId;
      },
      get windowId() {
        return deps.current.windowId;
      },
      get workspace() {
        return deps.current.workspace;
      },
      recent,
      files,
      get openProjectWindow() {
        return deps.current.openProjectWindow;
      },
      get startProject() {
        return deps.current.startProject;
      },
    };
    return {
      files: {
        id: "files",
        Results: makeFileResults(live),
        onOpen: () => files.forget(),
      } satisfies SearchSource,
      recentFiles: {
        id: "recentFiles",
        Results: makeRecentResults(live),
        // 바로 전 파일을 고른 채로 연다 — Enter 한 번으로 앞뒤 파일을 오간다(IntelliJ 와 같다).
        initialValue: () => {
          const previous = recent.list()[1];
          return previous && `file:${previous.path}`;
        },
      } satisfies SearchSource,
      projects: { id: "projects", Results: makeProjectResults(live) } satisfies SearchSource,
    };
  }, [recent, files]);
  useSearchSource(sources.files);
  useSearchSource(sources.recentFiles);
  useSearchSource(openProjectWindow ? sources.projects : undefined);
  useSearchSource(settingSearchSource);
  return null;
}
