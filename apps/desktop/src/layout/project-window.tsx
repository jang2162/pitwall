// 프로젝트 창(10-ui 「S4. 프로젝트 창 (메인)」 S4)의 틀: 툴 윈도우 바 · 도킹 영역(툴 윈도우 · 에디터 탭) · 상태바 · 알림 토스트. 내용이 있는 툴
// 윈도우는 `TOOL_WINDOWS` 에 한 줄로 등록하고, 나머지는 자리만 잡는다. 에디터(src/editor)는 창마다 하나의 작업 공간
// (`createEditorWorkspace`)을 두고, 창이 받은 열기 요청(src/project-open.ts 의 우편함)을 그것으로 연다.

import {
  ERROR_CODE,
  type FsStat,
  type RemoteStatus,
  RpcCallError,
  type RpcClient,
} from "@pitwall/rpc-client";
import "dockview-react/dist/styles/dockview.css";

import type { UiLogger } from "@pitwall/logger";
import {
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";
import {
  Bell,
  Bot,
  Bug,
  Database,
  Workflow,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  ListTree,
  type LucideIcon,
  Play,
  Search,
  Server,
  SquareTerminal,
  Table2,
  TextSearch,
  TriangleAlert,
} from "lucide-react";
import {
  type ComponentType,
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "zustand";

import { createDocumentStore, FS_CHANGED_TOPIC, type FsChangedEvent } from "../editor/documents";
import { readInChunks, writeInChunks } from "../editor/link-chunks";
import { requestBytes } from "../editor/link-limits";
import { CHUNK_WIRE_MAX, UPLOAD_MAX } from "../editor/limits";
import { startMachineDocumentSync } from "../editor/machine-documents";
import { machineLspRoutes } from "../lsp/machine-routes";
import { formatMiB } from "../editor/viewers";
import { editorActions } from "../editor/editor-actions";
import { useEditorOperations } from "../editor/editor-operations";
import { EditorPanel } from "../editor/editor-panel";
import { PaneSizesProvider } from "../ui/split";
import { ViewStatesProvider } from "../ui/view-state";
import { Toasts } from "../ui/toast";
import { EditorTabHeader } from "../editor/editor-tab";
import {
  EDITOR_PANEL,
  EDITOR_TAB_HEADER,
  editorPanels,
  showTab,
  tabParams,
} from "../editor/editor-tabs";
import {
  createEditorWorkspace,
  type EditorWorkspace,
  EditorWorkspaceProvider,
  type UnsavedAnswer,
  useEditorWorkspace,
} from "../editor/editor-workspace";
import {
  pageOf,
  type PreviewHost,
  PreviewHostProvider,
  readAllBytes,
} from "../editor/preview-host";
import { useTabSwitcher } from "../editor/tab-switcher";
import { useUnsavedPrompt } from "../editor/unsaved-dialog";
import { FileTreeToolWindow } from "../file-tree/file-tree";
import { treeScope, useProjectView, windowFileTree } from "../file-tree/project-view";
import { FileCopy } from "../files/file-copy";
import { FileWatch } from "../fs/file-watch";
import { DbConnectionFeature } from "../db/connection/connection-feature";
import { DbExplorerToolWindow } from "../db/explorer/explorer-feature";
import { DbConsoleFeature } from "../db/console/console-feature";
import { DbGridFeature } from "../db/grid/db-grid-feature";
import { FlowFeature } from "../flow/flow-feature";
import { FlowListToolWindow } from "../flow/flow-list";
import { DbRedisFeature } from "../db/redis/redis-feature";
import { DbObjectSearch } from "../db/search/db-object-search";
import { DbTableDataFeature } from "../db/table-data/table-data-feature";
import { GitCommitFeature } from "../git/commit/commit-feature";
import { CommitToolWindow } from "../git/commit/commit-tool-window";
import { GitBranchFeature } from "../git/git-branch-feature";
import { GitRemoteFeature } from "../git/dialogs/git-remote-feature";
import { GitDocuments } from "../git/documents/git-documents";
import { GitFiles } from "../git/files/file-menu";
import { GitFileHistory } from "../git/history/git-history";
import { GitLogToolWindow } from "../git/log/git-log-tool-window";
import { GitLogReveal } from "../git/log/log-reveal";
import { GitMerge } from "../git/merge/git-merge";
import { OperationBanner } from "../git/merge/operation-banner";
import { GitPrompts, MemberGitPrompts } from "../git/git-prompts";
import { RemotePrompts } from "../checkout/remote-prompts";
import { GitStatusWatch } from "../git/git-status";
import { GitGutter } from "../git/gutter/git-gutter";
import { useAppStrings } from "../i18n/app-strings";
import { toolWindowActions } from "../keymap/actions";
import {
  useFirstShortcut,
  useKeymap,
  useRegisterActions,
  useRegistryVersion,
} from "../keymap/keymap-provider";
import {
  HostNotifications,
  NotificationProvider,
  NotificationsToolWindow,
  useNotifications,
  useNotify,
  usePanelVisible,
} from "../notifications/notifications";
import type { KeymapNative } from "../keymap/native";
import type { BeforeAsk, TabsNative } from "../tabs/native";
import { ProjectTabMarks } from "./project-tab-marks";
import {
  activeCheckoutKey,
  activeWorktree,
  activeWorktreeStore,
  useActiveMachine,
} from "../open-with/active-worktree";
import {
  checkoutKey,
  checkoutOfKey,
  LOCAL_MACHINE,
  machineOf,
  qualify,
  unqualify,
} from "../checkout/checkout";
import {
  ActiveCheckoutHost,
  type CheckoutHosts,
  useCheckoutHost,
  useCheckoutHosts,
  useWindowBundlesSettled,
  type WindowProject,
} from "../checkout/checkout-hosts";
import { MachineMark, TargetMachineProvider, useMachineName } from "../checkout/machine-mark";
import { AddCheckoutFeature } from "../checkout/add-checkout";
import { type OpenWithTarget, REVEAL_TOOLS, useOpenWith } from "../open-with/open-with";
import { DbStatus } from "../db/safety/db-status";
import {
  LSP_STATUS_TOPIC,
  type LspServices,
  type LspSource,
  snippetHighlighter,
} from "../lsp/lsp-sessions";
import { useLspStatusUi } from "../lsp/lsp-status";
import { useLspNavigation } from "../lsp/navigation-host";
import { createOutsideSources } from "../lsp/outside-sources";
import { ProblemsToolWindow, useDiagnosticsUi } from "../lsp/problems";
import { projectSubscriptions } from "../lsp/project-subscriptions";
import { projectIdFromQuery, projectOpenInbox } from "../project-open";
import { useHost, useRpcQuery, useRpcQueryOn } from "../rpc/host";
import { useRuntimeActions } from "../runtime/runtime-actions";
import { FindInFiles } from "../search/find-in-files";
import { ProjectSearch } from "../search-everywhere/project-search";
import { SymbolSearchFeature } from "../search-everywhere/symbol-tab";
import { createRecentFiles } from "../search-everywhere/recent-files";
import { SearchResultsToolWindow } from "../search/search-results";
import { StructureToolWindow } from "../structure/structure-tool-window";
import { AgentActivityToolWindow } from "../mcp/agent-activity";
import { ProjectWindowApprovals } from "../mcp/approvals-host";
import { McpStatus } from "../mcp/mcp-status";
import { WaitingStatus } from "../mcp/waiting";
import { RuntimeStatus } from "../runtime/runtime-status";
import { useRunClosePrompt } from "../run/run-close";
import { DebugFeature } from "../debug/debug-feature";
import { ElsewhereDebugFeature } from "../debug/elsewhere-sessions";
import { DebugToolWindow } from "../debug/debug-tool-window";
import { RunFeature } from "../run/run-feature";
import { HttpFeature } from "../http/http-feature";
import { RunPickerFeature } from "../run/run-picker";
import { windowRuns } from "../run/run-tabs";
import { RunToolWindow } from "../run/run-tool-window";
import {
  STATUS_SLOTS,
  StatusBar,
  StatusBarProvider,
  useStatusBarItem,
} from "../status-bar/status-bar";
import { TaskProvider, TasksStatusItem, useDemoTaskActions } from "../tasks/tasks";
import { useRemoteWindowClose } from "../terminal/remote-close";
import { ReattachBanner, ReattachFeature, windowReattach } from "../terminal/reattach";
import { windowTerminals } from "../terminal/terminal-tabs";
import { TerminalFeature, TerminalToolWindow } from "../terminal/terminal-tool-window";
import { CheckoutTrust, TrustProvider } from "../trust/trust";
import { FOCUS_RING_INSET } from "../ui/focus-ring";
import { PartBoundary } from "../ui/part-boundary";
import { Tooltip } from "../ui/tooltip";
import { type BundleChange, BundleChangeBanner, usePinnedWindowProject } from "./bundle-change";
import { SLOT_COMPONENT } from "./dock-groups";
import {
  applyPanelTitles,
  type Dock,
  guardDockDrops,
  type LayoutStorage,
  openToolWindows,
  type PanelComponent,
  PANELS,
  persistLayout,
  restoreLayout,
  toggleFromToolWindowBar,
  toolWindowDock,
  trackDockLayout,
  trackHiddenPanels,
  trackLastToolWindow,
  watchToolWindows,
} from "./project-layout";
import {
  CLOSE_FLUSH_LIMIT_MS,
  createProjectState,
  hostStateBackend,
  type LeftOn,
  LOAD_LIMIT_MS,
  mergeLeftOn,
  type ProjectState,
} from "./project-state";
import { DockView } from "./dock-view";
import { useProjectName } from "./project-toolbar";
import { useProjectStrings } from "./strings";
import { TabWindowStatus } from "./tab-window-status";
import { TabWindowsProvider, useTabWindows } from "./tab-windows-context";
import { type BarDrag, barDrag, startBarDrag, takeSuppressedClick } from "./tool-window-bar-drag";
import { ToolWindowHeader } from "./tool-window-header";
import { createWorktreeSession, type WorktreeSession } from "./worktree-session";
import { pageWindow } from "../window/app-windows";

const ICONS: Record<string, LucideIcon> = {
  project: FolderTree,
  commit: GitCommitHorizontal,
  database: Database,
  flow: Workflow,
  search: Search,
  structure: ListTree,
  run: Play,
  debug: Bug,
  problems: TriangleAlert,
  terminal: SquareTerminal,
  git: GitBranch,
  queryResults: Table2,
  searchResults: TextSearch,
  notifications: Bell,
  agent: Bot,
};

/**
 * 내용이 있는 툴 윈도우: 툴 윈도우 id → 그 내용. 여기 없는 툴 윈도우는 자리 표시를 그린다. 툴 윈도우 포커스 뿌리
 * (`data-tool-window` · `tabIndex={-1}` · 안쪽 링 — 키맵 컨텍스트의 툴 윈도우 층, src/keymap/context.ts)는 내용이 아니라 `ToolWindow`
 * 가 단다. 내용 컴포넌트는 그 안의 머리 아래 자리를 채운다(`h-full`).
 */
const TOOL_WINDOWS: Readonly<Record<string, ComponentType<IDockviewPanelProps>>> = {
  agent: AgentActivityToolWindow,
  commit: CommitToolWindow,
  database: DbExplorerToolWindow,
  flow: FlowListToolWindow,
  debug: DebugToolWindow,
  git: GitLogToolWindow,
  notifications: NotificationsToolWindow,
  problems: ProblemsToolWindow,
  project: FileTreeToolWindow,
  run: RunToolWindow,
  searchResults: SearchResultsToolWindow,
  structure: StructureToolWindow,
  terminal: TerminalToolWindow,
};

function ToolWindowPlaceholder({ api }: IDockviewPanelProps) {
  const T = useProjectStrings();
  return (
    <div className="flex h-full items-center justify-center bg-ui-panel text-ui-muted-foreground">
      {T.placeholder(T.toolWindows[api.id] ?? api.id)}
    </div>
  );
}

/**
 * 툴 윈도우 하나: 포커스 뿌리 안에 머리(`ToolWindowHeader`, 10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」)와 내용. 머리가 뿌리 안이라 `⌘1` 뒤의 안쪽
 * 링이 머리까지 두른다(V1-46). 머리는 dock · 가운데 · 떠 있는 창 어디서나 그린다. 내보내는 것은 포커스 검사 페이지
 * (perf/focus-check/focus-check.tsx 의 `header` 장면)가 실브라우저에서 그 링을 재기 위해서다.
 */
export function ToolWindow(props: IDockviewPanelProps) {
  const Content = TOOL_WINDOWS[props.api.id] ?? ToolWindowPlaceholder;
  return (
    <div
      data-tool-window={props.api.id}
      tabIndex={-1}
      className={`flex h-full flex-col bg-ui-panel ${FOCUS_RING_INSET}`}
    >
      <ToolWindowHeader id={props.api.id} api={props.containerApi} />
      <div className="min-h-0 flex-1">
        <PartBoundary>
          <Content {...props} />
        </PartBoundary>
      </div>
    </div>
  );
}

/**
 * 빈 영역 표시에 단축키와 함께 보이는 액션(10-ui 「빈 상태 · 오류 상태」, V1-42). 키맵에 등록돼 있고 단축키가 있는 것만 보인다 — 창 종류에 따라
 * 등록되지 않은 것 · 사용자가 키를 뺀 것은 줄째 빠진다.
 */
const EMPTY_AREA_ACTIONS = [
  "search.everywhere",
  "search.gotoFile",
  "search.recentFiles",
  "action.find",
  "toolWindow.project",
  "toolWindow.terminal",
];

/** 가운데에 에디터 탭이 하나도 없을 때(에디터 영역의 자리 패널 — `SlotPanel`). */
function EmptyEditorArea() {
  const T = useProjectStrings().editor;
  const { registry, shortcuts } = useKeymap();
  useRegistryVersion(registry);
  return (
    <div
      data-testid="editor-empty"
      className="flex h-full flex-col items-center justify-center gap-3 bg-editor-background text-ui-muted-foreground"
    >
      <p>{T.empty}</p>
      <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-ui-sm">
        {EMPTY_AREA_ACTIONS.map((id) => {
          const action = registry.get(id);
          const key = shortcuts(id)[0]?.text;
          if (!action || !key) return null;
          return (
            <div key={id} className="contents">
              <dt className="text-right">{action.label}</dt>
              <dd className="text-ui-foreground">{key}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** 가운데에 에디터 탭이 없을 때 그리는 것(`ProjectDock` 의 `emptyArea`). 에디터 영역의 자리 패널이 읽는다. */
const EmptyAreaContext = createContext<(() => ReactNode) | undefined>(undefined);

/**
 * 뼈대 그룹의 자리 패널(layout/dock-groups.ts `SLOT_COMPONENT`). 에디터 영역의 것은 에디터 그룹이 하나도 없어 그 자리 그룹이 보일 때
 * 빈 영역 표시를 그린다. 칸의 것은 앞에 오지 않는다(툴 윈도우가 없는 칸은 숨긴다 — project-layout.ts `syncDocks`).
 */
function SlotPanel({ api }: IDockviewPanelProps) {
  const EmptyArea = useContext(EmptyAreaContext);
  const visible = usePanelVisible(api);
  if (api.id !== "slot:editor") return <div className="h-full bg-ui-panel" />;
  return <div className="h-full bg-editor-background">{visible && EmptyArea && <EmptyArea />}</div>;
}

/** 자리 패널의 탭. 탭 줄에서 자리를 차지하지 않는다(styles.css 의 `[data-slot-tab]`). */
function SlotTab() {
  return <span data-slot-tab hidden />;
}

function EditorTabPanel(props: IDockviewPanelProps) {
  return (
    <PartBoundary>
      <EditorPanel {...props} />
    </PartBoundary>
  );
}

// 저장본의 contentComponent 가 이 키를 가리킨다. 에디터 탭은 저장본에서 빠진다(project-layout.ts 머리 주석).
const COMPONENTS: Record<
  PanelComponent | typeof EDITOR_PANEL | typeof SLOT_COMPONENT,
  (props: IDockviewPanelProps) => ReactNode
> = {
  toolWindow: ToolWindow,
  [EDITOR_PANEL]: EditorTabPanel,
  [SLOT_COMPONENT]: SlotPanel,
};

const TAB_COMPONENTS: Record<string, (props: IDockviewPanelHeaderProps) => ReactNode> = {
  [EDITOR_TAB_HEADER]: EditorTabHeader,
  [SLOT_COMPONENT]: SlotTab,
};

/**
 * 지금 화면에 보이는 툴 윈도우(툴 윈도우 바의 열림 표시). dock 상태 · 프리셋 · 저장본 복원을 따른다(`watchToolWindows`).
 * 값이 같으면 같은 문자열이라 다시 그리지 않는다.
 */
function useOpenToolWindows(api: DockviewApi | undefined): ReadonlySet<string> {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!api) return () => {};
      const watched = watchToolWindows(api, listener);
      return () => watched.dispose();
    },
    [api],
  );
  const key = useSyncExternalStore(subscribe, () => (api ? openToolWindows(api).join(" ") : ""));
  return useMemo(() => new Set(key ? key.split(" ") : []), [key]);
}

/**
 * 툴 윈도우마다 바 단추가 놓이는 묶음(`toolWindowDock`, 10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴 윈도우 바」). 옮기기 · 프리셋 · 저장본 복원을 따른다
 * (`watchToolWindows`). 값이 같으면 같은 문자열이라 다시 그리지 않는다.
 */
function useToolWindowDocks(api: DockviewApi | undefined): ReadonlyMap<string, Dock> {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!api) return () => {};
      const watched = watchToolWindows(api, listener);
      return () => watched.dispose();
    },
    [api],
  );
  const key = useSyncExternalStore(subscribe, () =>
    PANELS.map((p) => (api ? toolWindowDock(api, p.id) : p.home)).join(" "),
  );
  return useMemo(() => {
    const docks = key.split(" ");
    return new Map(PANELS.map((p, i) => [p.id, (docks[i] ?? p.home) as Dock]));
  }, [key]);
}

/**
 * 툴 윈도우 바의 단추 하나 — 열기/닫기 토글(10-ui 「공통」, `toggleFromToolWindowBar`). 보이면 그 dock 을 접고, 아니면 띄운다(숨겼으면
 * 다시 열고, 접힌 dock 은 편다). `aria-pressed` 가 보임을 따른다. 다른 묶음으로 끌어 놓으면 그 dock 으로 옮긴다(`startBarDrag`) —
 * 끌다 놓은 것은 토글하지 않는다.
 */
function ToolWindowButton({
  id,
  dock,
  edge,
  api,
  open,
  label,
  badge = 0,
  dragging,
}: {
  id: string;
  /** 단추가 놓인 묶음(그 툴 윈도우의 dock). */
  dock: Dock;
  /** 바가 붙은 쪽. 열림 막대를 그 바깥 가장자리에 긋는다. */
  edge: "left" | "right";
  api: DockviewApi | undefined;
  open: boolean;
  label: string;
  /** 0 보다 크면 아이콘 위에 수를 단다. 단추 이름(`label`)이 수를 함께 읽는다. */
  badge?: number;
  /** 이 단추를 끄는 중. */
  dragging: boolean;
}) {
  const Icon = ICONS[id] ?? FolderTree;
  // 툴팁은 바 바깥이 아니라 창 안쪽으로 띄운다. 단축키는 그 툴 윈도우를 여닫는 액션(`toolWindow.<id>`)의 것이다.
  const shortcut = useFirstShortcut(`toolWindow.${id}`);
  return (
    <Tooltip label={label} shortcut={shortcut} side={edge === "left" ? "right" : "left"}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={open}
        data-tool-window-button={id}
        data-dragging={dragging ? "" : undefined}
        disabled={!api}
        draggable={false}
        onPointerDown={(e) =>
          api && startBarDrag(e, { api, id, from: dock, target: e.currentTarget })
        }
        onClick={() => {
          if (takeSuppressedClick(id)) return;
          if (api) toggleFromToolWindowBar(api, id);
        }}
        className={`relative flex size-[var(--app-size-rail-button)] flex-none touch-none items-center justify-center rounded-sm select-none ${
          dragging ? "opacity-50" : ""
        } ${
          open
            ? `bg-ui-active text-ui-foreground before:absolute before:inset-y-1 before:w-0.5 before:rounded-full before:bg-ui-accent ${edge === "left" ? "before:-left-[3px]" : "before:-right-[3px]"}`
            : "text-ui-muted-foreground hover:bg-ui-hover hover:text-ui-foreground"
        }`}
      >
        <Icon aria-hidden className="size-[var(--app-size-rail-icon)]" />
        {badge > 0 && (
          <span
            data-badge
            aria-hidden
            className="absolute -top-1 -right-1 min-w-3 rounded-full bg-[var(--pw-diagnostic-error)] px-0.5 text-center text-ui-xs leading-3 text-ui-background"
          >
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/** 끄는 동안 묶음의 강조: 놓을 수 있는 묶음(지금 묶음 빼고)은 칠하고, 포인터 아래의 것은 accent 테두리를 더한다. */
function dropClass(drag: BarDrag | undefined, dock: Dock): string {
  if (!drag || drag.from === dock) return "";
  return drag.over === dock
    ? "rounded-sm bg-ui-active ring-1 ring-ui-accent ring-inset"
    : "rounded-sm bg-ui-hover";
}

/**
 * 왼쪽 · 오른쪽 툴 윈도우 바(10-ui 「S4. 프로젝트 창 (메인)」). IntelliJ New UI 꼴로 칸마다 묶음 하나 — 왼쪽 바는 [왼쪽 위 칸] 구분선
 * [왼쪽 아래 칸] … 바 끝 구분선 [하단 칸](V1-41), 오른쪽 바는 [오른쪽 위 칸] 구분선 [오른쪽 아래 칸]. 단추는 그 툴 윈도우가 지금
 * 속한(아니면 마지막으로 속했던) 칸의 묶음에 `PANELS` 차례로 놓인다(`toolWindowDock`). 단추가 없는 묶음은 평소 그리지 않고 단추를
 * 끄는 동안에만 놓을 자리로 나타난다. 바 자체는 단추가 하나도 없어도 늘 그린다(폭 그대로) — 끌기를 시작할 때 바가 생겨 가운데 영역
 * 폭이 흔들리지 않게(사람 판정 2026-12-18, V1-46 리뷰 Q1). 오른쪽 바의 알림 단추는 「보지 않은 오류」 수를 배지로 단다 — 상태바
 * 항목이 아니다.
 */
function ToolWindowBar({ side, api }: { side: "left" | "right"; api: DockviewApi | undefined }) {
  const T = useProjectStrings();
  const open = useOpenToolWindows(api);
  const docks = useToolWindowDocks(api);
  const drag = useStore(barDrag, (s) => s.drag);
  const unseen = useNotifications((s) => s.unseenErrors);
  const ids = (dock: Dock) => PANELS.filter((p) => docks.get(p.id) === dock).map((p) => p.id);
  const button = (id: string, dock: Dock) => {
    const name = T.toolWindows[id] ?? id;
    const notifications = id === "notifications";
    return (
      <ToolWindowButton
        key={id}
        id={id}
        dock={dock}
        edge={side}
        api={api}
        open={open.has(id)}
        label={notifications ? T.toolWindowBar.notifications(unseen) : name}
        badge={notifications ? unseen : 0}
        dragging={drag?.id === id}
      />
    );
  };
  const top: Dock = side === "left" ? "leftTop" : "rightTop";
  const low: Dock = side === "left" ? "leftBottom" : "rightBottom";
  /** 칸 하나의 묶음. 단추가 없으면 끄는 동안에만 놓을 자리로 그린다. `label` 이 있으면 묶음 이름(`role="group"`). */
  const cell = (dock: Dock, className: string, label?: string) => {
    const buttons = ids(dock);
    if (buttons.length === 0 && drag === undefined) return null;
    return (
      <div
        {...(label !== undefined && { role: "group", "aria-label": label })}
        data-tool-window-drop={dock}
        className={`flex w-[calc(var(--app-size-rail)-4px)] flex-none flex-col items-center gap-1 ${drag !== undefined ? "min-h-12" : ""} ${className} ${dropClass(drag, dock)}`}
      >
        {buttons.map((id) => button(id, dock))}
      </div>
    );
  };
  return (
    // 낮은 창에서 단추가 넘치면 굴린다. 스크롤바는 폭을 먹어 그리지 않는다.
    <nav
      aria-label={side === "left" ? T.toolWindowBar.left : T.toolWindowBar.right}
      className="flex w-[var(--app-size-rail)] flex-none scrollbar-none flex-col items-center gap-1 overflow-x-hidden overflow-y-auto py-1"
    >
      {cell(top, "")}
      {cell(
        low,
        "border-t border-ui-border pt-1",
        side === "left" ? T.toolWindowBar.leftBottom : T.toolWindowBar.rightBottom,
      )}
      {/* 빈자리. 아래 칸 묶음과 바 끝의 하단 묶음 사이를 벌린다. */}
      <div className="flex-1" />
      {side === "left" && cell("bottom", "border-t border-ui-border pt-1", T.toolWindowBar.bottom)}
    </nav>
  );
}

/**
 * 다른 머신 링크가 저절로 다시 붙지 않는 상태 — 실패로 멈춤(`editor/text-viewer.tsx` 의 끊긴 문서 안내와 같은 판정), 사람이 끊음,
 * 다른 머신이 답함(사람이 「새로 믿기」 를 고르기 전에는 붙지 않는다). 그동안 그 머신 연결의 `client` 가 비어 쿼리가 실패하지 않고
 * 기다리기만 하므로(`useRpcQueryOn` 의 `skipToken`) 링크 상태로 가른다.
 */
function linkDown(status: RemoteStatus | undefined): boolean {
  if (status?.state === "machineChanged") return true;
  return status?.state === "disconnected" && (status.byUser || status.error !== null);
}

/**
 * 상태바의 「원격 연결」(10-ui 「S4. 프로젝트 창 (메인)」 그림의 `🖧 local`, 19-v1-plan V1-40): 활성 체크아웃이 붙은 Host. 이 머신이면 `local`, 다른 머신이면
 * 그 머신 표지(`MachineMark` — 상태바의 머신 표지를 겸한다, 19-v1-plan V1-D6 · 10-ui 「체크아웃 고르기 · 머신 표지」). Host id · 버전 · OS 는 툴팁으로 둔다.
 * 붙는 중 · 실패면 그 상태를 글로 보인다 — 다른 머신은 표지 뒤에 단다. 다른 머신은 링크가 멈추거나 끊긴 것도 실패다(까닭은 툴팁).
 */
function HostStatus() {
  const T = useProjectStrings().status;
  const machine = useActiveMachine();
  const connection = useCheckoutHost(machine);
  const info = useRpcQueryOn(connection, "host.info", null);
  const down = machine !== LOCAL_MACHINE && linkDown(connection.status);
  const failure =
    connection.status?.state === "disconnected" ? connection.status.error?.message : undefined;
  return (
    <span
      data-testid="status-host"
      title={
        down
          ? failure
          : info.data
            ? T.hostDetail(info.data.hostId, info.data.version, `${info.data.os}/${info.data.arch}`)
            : undefined
      }
      className="flex items-center gap-1"
    >
      <Server size={12} aria-hidden />
      {machine !== LOCAL_MACHINE && <MachineMark machine={machine} />}
      {down || (!info.data && info.isError)
        ? T.hostFailed
        : !info.data
          ? T.connecting
          : machine === LOCAL_MACHINE
            ? LOCAL_MACHINE
            : null}
    </span>
  );
}

/**
 * 프로젝트 창이 늘 두는 상태바 항목. 기능 항목(작업 등)은 그 기능의 Provider · 컴포넌트가 등록해도 된다. 테마 · 외관 전환은 상태바에
 * 두지 않는다 — 설정 창 「테마」 와 액션(`theme.light` · `theme.dark` · `theme.system`, 액션 찾기)으로 바꾼다(19-v1-plan V1-40).
 */
function useProjectStatusItems() {
  useStatusBarItem({ id: "host", ...STATUS_SLOTS.host, component: HostStatus });
  useStatusBarItem({ id: "tasks", ...STATUS_SLOTS.tasks, component: TasksStatusItem });
}

/** 카드 사이의 틈(px). */
const CARD_GAP = 6;

/** 저장본으로 열고 바뀔 때마다 저장하는 도킹 영역. 열리면 `onApi` 로 api 를 넘긴다(툴 윈도우 바가 쓴다). */
export function ProjectDock({
  storage,
  titles,
  onApi,
  emptyArea,
}: {
  storage: LayoutStorage;
  /** 툴 윈도우 id → 지금 언어의 이름(`ProjectStrings.toolWindows`). 바뀌면 탭 머리를 다시 단다. */
  titles: Readonly<Record<string, string>>;
  onApi(api: DockviewApi): void;
  /** 가운데에 탭이 없을 때 그리는 것(에디터 영역의 자리 패널이 그린다). 창은 `EmptyEditorArea` 를 넘긴다. */
  emptyArea?: () => ReactNode;
}) {
  const [api, setApi] = useState<DockviewApi>();
  const root = useRef<HTMLDivElement>(null);
  const { draggedTabs } = useProjectStrings();

  const onReady = ({ api }: DockviewReadyEvent) => {
    console.info("[layout]", restoreLayout(api, storage));
    setApi(api);
    onApi(api);
  };

  // 저장 구독은 onReady 가 아니라 effect 에 건다. StrictMode 는 effect 를 해제했다 다시 붙이는데 onReady 는 다시 부르지
  // 않으므로, onReady 에서 걸고 effect 정리에서 풀면 첫 렌더 뒤로 저장이 조용히 멈춘다.
  useEffect(() => {
    if (!api) return;
    const persisted = persistLayout(api, storage);
    const hidden = trackHiddenPanels(api);
    // 칸 크기와 뼈대를 지킨다(project-layout.ts 머리 주석).
    const docks = trackDockLayout(api, root.current!, CARD_GAP);
    const last = trackLastToolWindow(api);
    // dock 안으로 떨어뜨리는 dockview 끌기를 거절한다(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46).
    const drops = guardDockDrops(api);
    return () => {
      drops.dispose();
      last.dispose();
      docks.dispose();
      hidden.dispose();
      persisted.dispose();
    };
  }, [api, storage]);

  useEffect(() => {
    if (!api) return;
    const titled = applyPanelTitles(api, titles);
    return () => titled.dispose();
  }, [api, titles]);

  return (
    <EmptyAreaContext.Provider value={emptyArea}>
      <DockView
        ref={root}
        className="min-w-0 flex-1"
        gap={CARD_GAP}
        draggedTabs={draggedTabs}
        components={COMPONENTS}
        tabComponents={TAB_COMPONENTS}
        onReady={onReady}
      />
    </EmptyAreaContext.Provider>
  );
}

/** 이 창의 프로젝트의 런타임 액션(「환경 다시 읽기」). */
function ProjectRuntimeActions({ projectId }: { projectId: string }) {
  useRegisterActions(useRuntimeActions(projectId));
  return null;
}

/**
 * 이 창의 프로젝트를 외부 도구로 연다(⌥F1 · ⌘⌥E, open-with/open-with.tsx). ⌥F1 팝업 맨 위는 「프로젝트 뷰」(file-tree/project-view.tsx). 문맥은 활성 탭의 워크트리 · 파일 · 커서 줄 · 열이다
 * — 탭은 자기를 연 워크트리를 기억하므로 창의 활성 워크트리가 바뀐 뒤에도 그 탭의 루트로 나간다. 에디터 탭이 없으면 키를 누른
 * 때의 활성 워크트리와 프로젝트만. 탭 우클릭의 「Finder 에서 보기」(`editor.reveal`)도 여기서 같은 실행 길로 연다.
 * 실패 문장은 상태바 위 한 줄에 둔다. 툴바의 「외부 도구로 열기」 단추(layout/project-toolbar.tsx)가 `openWith.popup` 을 부른다(V1-39).
 */
function ProjectOpenWith({ projectId }: { projectId: string }) {
  const T = useAppStrings().openWith;
  const editorStrings = useProjectStrings().editor;
  const { platform } = useKeymap();
  const workspace = useEditorWorkspace();
  const project = useRpcQuery("project.get", { id: projectId });
  const [error, setError] = useState<string>();
  const name = useRef<string>(undefined);
  name.current = project.data?.name;
  const target = (): OpenWithTarget | undefined => {
    if (name.current === undefined) return undefined;
    const context = workspace.activeContext();
    return {
      projectId,
      name: name.current,
      worktree: context ? context.worktree : activeWorktree(),
      file: context?.file,
      line: context?.cursor?.line,
      column: context?.cursor?.column,
    };
  };
  const targetRef = useRef(target);
  targetRef.current = target;
  const projectView = useProjectView({ projectId, workspace });
  useRegisterActions(projectView.actions);
  const { actions, run, popup } = useOpenWith({
    target: () => targetRef.current(),
    onError: setError,
    places: projectView.places,
  });
  useRegisterActions(actions);
  const reveal = useMemo(
    () => [
      {
        id: "editor.reveal",
        label: editorStrings.actions.reveal(platform),
        keywords: ["Reveal in Finder", "Show in Explorer", "Open In Files"],
        enabled: () => targetRef.current()?.file !== undefined,
        run: () => {
          const t = targetRef.current();
          if (t?.file) void run(t, REVEAL_TOOLS[platform]);
        },
      },
    ],
    [editorStrings, platform, run],
  );
  useRegisterActions(reveal);
  return (
    <>
      {popup}
      {error && (
        <div
          role="alert"
          className="flex flex-none items-center gap-2 border-t border-ui-danger px-2 py-0.5 text-ui-sm text-ui-danger"
        >
          <span className="min-w-0 flex-1 truncate" title={error}>
            {error}
          </span>
          <button
            type="button"
            onClick={() => setError(undefined)}
            className="flex-none text-ui-muted-foreground hover:text-ui-foreground"
          >
            {T.dismiss}
          </button>
        </div>
      )}
    </>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 탭 · 문서의 머신으로 가는 길(18-m7-plan M7-11 ② — 활성 체크아웃 연결이 아니다). 다른 머신의 경로 · 워크트리는 머신이 붙은
 * 꼴이라(checkout/checkout.ts) 풀어서 그 머신의 연결 · 프로젝트 id 로 보내고(`route`), 돌아온 경로에 머신을 다시 붙인다(`back`).
 * 문서(에디터)와 스스로 읽는 뷰어(미리보기 — M7-13)가 같은 길을 쓴다.
 */
/** 다른 머신의 문서 길이 그 머신을 쥐는 시간(`machineRoute`). 붙기 기다림(`CLIENT_WAIT_MS`)과 첫 읽기를 덮는다. */
const ROUTE_HOLD_MS = 40_000;

function machineRoute(
  now: () => {
    client: RpcClient | undefined;
    hosts: CheckoutHosts | undefined;
    projectId: string | undefined;
  },
) {
  const route = async (path: string, worktree: string | undefined) => {
    const machine = machineOf(path, worktree);
    const { client, hosts, projectId } = now();
    const scoped = {
      path: unqualify(path).path,
      worktree: checkoutOfKey(worktree).worktree ?? null,
    };
    if (machine === LOCAL_MACHINE) {
      if (!client || projectId === undefined) throw new Error("Host is not connected");
      return {
        machine,
        client,
        projectId,
        base: { projectId, worktree: scoped.worktree },
        path: scoped.path,
      };
    }
    if (!hosts) throw new Error(`the machine ${machine} is not connected`);
    // 그 머신을 잠깐 쥔다 — 활성 체크아웃도 아니고 탭도 아직 없는 머신(원격 셸의 열기 요청 · 다른 머신의 최근 파일)은 아무도 쥐지 않아
    // 붙지 않는다(`client` 는 쥔 머신만 기다린다). 읽는 동안 붙어 있고, 그 사이 생긴 탭이 이어 쥔다(`useTabMachines`).
    // 이미 누가 쥐고 있으면(활성 체크아웃 · 그 머신의 탭) 더 쥐지 않는다 — 다 놓았을 때 링크가 곧바로 닫히게.
    if (!hosts.store.getState().remote[machine]?.users)
      setTimeout(hosts.retain(machine), ROUTE_HOLD_MS);
    const remote = await hosts.client(machine);
    return {
      machine,
      client: remote.client,
      projectId: remote.projectId,
      base: { projectId: remote.projectId, worktree: scoped.worktree },
      path: scoped.path,
    };
  };
  const back = <T extends { path: string }>(machine: string, result: T): T => ({
    ...result,
    path: qualify(machine, result.path),
  });
  return { route, back };
}

/**
 * 창의 에디터 작업 공간. 파일 읽기 · 쓰기는 이 창의 Host 연결로 하고(`fs.stat` · `fs.read` · `fs.write` · `lang.detect`, 요청 · 탭의
 * 워크트리를 접근 범위로), 열지 못한 것 · 저장하지 못한 것은 알림으로 보인다. 구문 강조도 같은 연결의 문서 세션(`syntax.*`)이다.
 * 미저장 확인은 `ask` 가 묻는다. 창이 사는 동안 하나다.
 */
function useWindowEditor(
  projectId: string | undefined,
  log: WindowLog | undefined,
  ask: (paths: readonly string[]) => Promise<UnsavedAnswer>,
): {
  workspace: EditorWorkspace;
  stat: (path: string, worktree: string | undefined) => Promise<FsStat>;
} {
  const { client } = useHost();
  const hosts = useCheckoutHosts();
  const notify = useNotify();
  const strings = useProjectStrings().editor;
  const latest = useRef({ client, hosts, notify, strings, log, ask });
  // LSP 기능 행의 이벤트 구독(`services.subscribe`) — Host 연결이 생기기 전에 부르면 기다렸다가 붙인다(재리뷰 N-4).
  const [subscriptions] = useState(() =>
    projectId === undefined ? undefined : projectSubscriptions(projectId),
  );
  useEffect(() => subscriptions?.connect(client), [subscriptions, client]);
  // 루트 밖 문서(외부 소스 탭, M4-08) — 작업 공간에 넘기고 아래 `useLspNavigation` 이 Host 연결을 붙인다.
  const [outside] = useState(createOutsideSources);
  latest.current = { client, hosts, notify, strings, log, ask };
  const statRef =
    useRef<(path: string, worktree: string | undefined) => Promise<FsStat>>(undefined);
  const [workspace] = useState(() => {
    // 창의 이 머신 연결(구문 강조 · 언어 서버). 구문 강조는 원격만인 묶음 창에서도 이 머신 Host 가 한다(08 「로컬 / 원격 역할 분담」 —
    // 프로젝트가 없어도 된다). 언어 서버는 이 머신 프로젝트가 있을 때만 붙는다(아래 `lsp`).
    const host = () => {
      const c = latest.current.client;
      if (!c) throw new Error("Host is not connected");
      return c;
    };
    const { route, back } = machineRoute(() => ({
      client: latest.current.client,
      hosts: latest.current.hosts,
      projectId,
    }));
    // 언어 서버 팝업이 머신과 상관없이 쓰는 것 — 조각 강조는 이 머신 Host 가 한다(08 「로컬 / 원격 역할 분담」).
    const lspShared = {
      openExternal: (url: string) => void openUrl(url).catch(() => {}),
      popupActionsLabel: () => latest.current.strings.lspPopupActions,
      highlight: snippetHighlighter({
        open: (params) => host().call("syntax.open", params),
        highlights: (params) => host().call("syntax.highlights", params),
        close: (params) => host().call("syntax.close", params),
      }),
    };
    const stat = async (path: string, worktree: string | undefined) => {
      const r = await route(path, worktree);
      return back(r.machine, await r.client.call("fs.stat", { ...r.base, path: r.path }));
    };
    statRef.current = stat;
    return createEditorWorkspace({
      documents: createDocumentStore({
        stat,
        // 다른 머신 파일은 링크 틀(64 MiB)에 실린다 — 통째 읽기는 늘, 큰 쓰기는 조각으로(editor/link-chunks.ts, M7-13b). 조각은
        // 와이어 바이트로 잘라 제어 문자투성이 글도 틀을 넘지 않고, 상한은 이 머신과 같은 50 MiB 다(`READ_ONLY_MAX` · `UPLOAD_MAX`).
        read: async (params, worktree) => {
          const r = await route(params.path, worktree);
          // 문서 모델의 통째 읽기 전부(열기 · 맞추기 · 이름 바뀜 찾기 · 충돌 뒤 읽기)가 여기를 지난다.
          if (
            r.machine !== LOCAL_MACHINE &&
            params.offset === undefined &&
            params.length === undefined
          )
            return back(
              r.machine,
              await readInChunks((chunk) =>
                r.client.call("fs.readChunk", { ...r.base, path: r.path, ...chunk }),
              ),
            );
          return back(
            r.machine,
            await r.client.call("fs.read", { ...r.base, ...params, path: r.path }),
          );
        },
        // 사람이 연 문서의 저장은 프로젝트 범위 전체로 쓴다(`reach: "project"`, 19-v1-plan V1-38). 언어 서버의 여러 파일 편집이 연
        // 문서를 고친 저장은 `reach: "checkout"` 을 넘긴다(`DocumentSaveOptions`) — Host 가 그 문서의 체크아웃으로 다시 본다.
        write: async (params, worktree, reach = "project") => {
          const r = await route(params.path, worktree);
          // 틀을 넘는 요청은 그 머신의 채널을 닫는다 — 한 조각보다 큰 요청은 조각으로 보낸다(그 머신의 다른 탭 · 터미널까지
          // 끊지 않게). 조각 쓰기의 상한을 넘으면 보내지 않는다(Host 도 거절한다).
          const request = { ...r.base, ...params, path: r.path, reach };
          const bytes = r.machine === LOCAL_MACHINE ? 0 : requestBytes("fs.write", request);
          if (bytes <= CHUNK_WIRE_MAX)
            return back(r.machine, await r.client.call("fs.write", request));
          const { content } = params;
          const size =
            content.kind === "text"
              ? new TextEncoder().encode(content.text).length
              : Math.floor((content.data.length * 3) / 4);
          // 상한은 쓸 파일의 크기다(BOM 포함, Host 와 같다).
          if (size + (params.bom ? 3 : 0) > UPLOAD_MAX)
            throw new Error(latest.current.strings.saveTooLargeForLink(formatMiB(UPLOAD_MAX)));
          const where = { ...r.base, path: r.path, reach };
          return back(
            r.machine,
            await writeInChunks(
              {
                chunk: (piece) => r.client.call("fs.writeChunk", { ...where, ...piece }),
                commit: (done) => r.client.call("fs.writeCommit", { ...where, ...done }),
                abort: async (upload) => {
                  await r.client.call("fs.writeAbort", { projectId: r.base.projectId, upload });
                },
              },
              content,
              params.bom ?? false,
              params.expectedVersion ?? null,
            ),
          );
        },
        detect: async (path, head, worktree) => {
          const r = await route(path, worktree);
          const { files } = await r.client.call("lang.detect", {
            ...r.base,
            files: [{ path: r.path, head }],
          });
          return files[0]?.language ?? null;
        },
      }),
      stat,
      // 내비게이션 기록이 다른 워크트리 · 다른 머신의 자리를 건너뛴다(src/editor/navigation.ts).
      activeWorktree: activeCheckoutKey,
      onOpenFailed: (path, message) =>
        latest.current.notify({
          level: "error",
          title: latest.current.strings.openFailed(path),
          body: message,
        }),
      onSaveFailed: (path, message) =>
        latest.current.notify({
          level: "error",
          title: latest.current.strings.saveFailed(path),
          body: message,
        }),
      onSaveBlocked: (path) =>
        latest.current.notify({
          level: "error",
          title: latest.current.strings.saveFailed(path),
          body: latest.current.strings.saveReadOnly,
        }),
      onSaveOffline: (path) =>
        latest.current.notify({
          level: "error",
          title: latest.current.strings.saveFailed(path),
          body: latest.current.strings.saveOffline,
        }),
      syntax: {
        open: (params) => host().call("syntax.open", params),
        edit: (params) => host().call("syntax.edit", params),
        highlights: (params) => host().call("syntax.highlights", params),
        close: (params) => host().call("syntax.close", params),
      },
      // 원격만인 묶음 창(이 머신 프로젝트가 없다 — M7-11b)도 다른 머신 탭의 언어 서버 길(`machine`)은 둔다(실기 F-3). 이 머신의 길은
      // 그 창에 없다 — 이 머신 문서는 열지 않고(`off`) 이 머신 Host 에 묻지 않는다(`noLocalProject`).
      lsp: {
        ...(projectId !== undefined
          ? {
              projectId,
              source: {
                open: (params) => host().call("lsp.document.open", params),
                change: (params) => host().call("lsp.document.change", params),
                save: (params) => host().call("lsp.document.save", params),
                close: (params) => host().call("lsp.document.close", params),
                capabilities: (params) => host().call("lsp.document.capabilities", params),
              },
              services: {
                call: (method, params, options) => host().call(method, params, options),
                subscribe: (topics, listener, onDropped) =>
                  subscriptions!.subscribe(topics, listener, onDropped),
                ...lspShared,
              },
            }
          : noLocalProject(lspShared)),
        // 다른 머신의 탭은 그 머신의 언어 서버로(18-m7-plan M7-21 ⑥ — lsp/machine-routes.ts).
        machine: machineLspRoutes(() => latest.current.hosts, lspShared),
      },
      outside,
      confirmUnsaved: (paths) => latest.current.ask(paths),
      onCloseAborted: () =>
        latest.current.notify({
          level: "warning",
          title: latest.current.strings.unsavedDialog.incomplete,
        }),
      log: (message) => latest.current.log?.info(message, "editor"),
    });
  });
  useLspNavigation(workspace, outside, projectId);
  return { workspace, stat: statRef.current! };
}

/**
 * 이 머신 프로젝트가 없는 창(원격만인 묶음 — M7-11b)의 이 머신 언어 서버 길: 문서 RPC · 기능 RPC 를 Host 에 보내지 않고 권한 없음으로
 * 거절한다 — 세션은 그 문서를 열지 않는다(`off`). 다른 머신의 탭은 이 길이 아니라 그 머신 길로 간다.
 */
function noLocalProject(shared: Omit<LspServices, "call" | "subscribe">): {
  projectId: string;
  source: LspSource;
  services: LspServices;
} {
  const refuse = () =>
    Promise.reject(
      new RpcCallError({
        code: ERROR_CODE.PERMISSION_DENIED,
        message: "this window has no checkout on this machine",
      }),
    );
  return {
    projectId: "",
    source: {
      open: refuse,
      change: refuse,
      save: refuse,
      close: refuse,
      capabilities: refuse,
    },
    services: { call: refuse, subscribe: () => () => {}, ...shared },
  };
}

/**
 * 스스로 읽는 뷰어(이미지 · Markdown · hex · 앞부분 텍스트)가 쓰는 것: 바이트는 이 창의 Host 연결의 `fs.read` 범위 읽기, hex 페이지는
 * `fs.readBytes`(둘 다 탭의 워크트리를 접근 범위로), 루트는 워크트리면 `project.resolve` 의 그 워크트리 안 프로젝트 루트 · 아니면
 * 등록 루트, 링크는 opener 로 외부 브라우저에.
 */
function useWindowPreviewHost(projectId: string | undefined): PreviewHost {
  const { client } = useHost();
  const hosts = useCheckoutHosts();
  const latest = useRef({ client, hosts });
  latest.current = { client, hosts };
  const [host] = useState<PreviewHost>(() => {
    // 탭의 머신으로 읽는다(M7-13 — 다른 머신의 탭을 이 머신 연결로 읽지 않는다). 바이트는 조각(`BYTES_CHUNK`)이라 링크 틀 안이다.
    const { route, back } = machineRoute(() => ({ ...latest.current, projectId }));
    return {
      readBytes: (path, worktree, limit) =>
        readAllBytes(
          async (params) => {
            const r = await route(params.path, worktree);
            return r.client.call("fs.read", { ...r.base, ...params, path: r.path });
          },
          path,
          limit,
        ),
      readPage: async (path, worktree, offset, length) => {
        const r = await route(path, worktree);
        return pageOf(
          await r.client.call("fs.readBytes", { ...r.base, path: r.path, offset, length }),
        );
      },
      readHead: async (path, worktree, length) => {
        const r = await route(path, worktree);
        return back(
          r.machine,
          await r.client.call("fs.read", { ...r.base, path: r.path, offset: 0, length }),
        );
      },
      rootOf: async (worktree) => {
        // 루트도 그 머신의 경로다 — 머신을 붙여 돌려준다(뷰어가 탭의 경로와 견준다).
        const r = await route(qualify(checkoutOfKey(worktree).machine, "/"), worktree);
        if (r.base.worktree === null) {
          const root = (await r.client.call("project.get", { id: r.projectId })).roots[0];
          return root === undefined ? undefined : qualify(r.machine, root);
        }
        const resolved = await r.client.call("project.resolve", { path: r.base.worktree });
        const root = resolved?.worktree?.root ?? resolved?.root;
        return root === undefined ? undefined : qualify(r.machine, root);
      },
      openExternal: (url) => openUrl(url),
    };
  });
  return host;
}

/**
 * 이 창의 프로젝트의 `fs.changed`(file-watch.tsx 가 연 감시)를 열린 문서에 넘긴다 — 디스크에서 바뀐 문서를 다시 읽거나 배너를
 * 띄운다(documents.ts). 구독이 실패하면 경고만 남긴다 — 외부 변경이 저절로 보이지 않을 뿐이고 저장은 여전히 덮지 않는다.
 */
function useDocumentSync(workspace: EditorWorkspace, projectId: string | undefined) {
  const { client } = useHost();
  useEffect(() => {
    if (!client || projectId === undefined) return;
    let disposed = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    client
      .subscribe(
        { projectId, topics: [FS_CHANGED_TOPIC] },
        (event) => {
          if (!disposed && event.topic === FS_CHANGED_TOPIC)
            void workspace.documents.changed(event.payload as unknown as FsChangedEvent);
        },
        // 바뀜 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17): 열린 문서를 모두 디스크와 다시 맞춘다.
        () => {
          if (!disposed) void workspace.documents.resync();
        },
      )
      .then((subscription) => {
        unsubscribe = () => subscription.unsubscribe();
        if (disposed) void unsubscribe().catch(() => {});
      })
      .catch((e: unknown) => console.warn("[editor] fs.changed subscription failed", e));
    return () => {
      disposed = true;
      void unsubscribe?.().catch(() => {});
    };
  }, [client, projectId, workspace]);
}

/**
 * 다른 머신 문서의 감시 · 끊김 · 다시 붙기(18-m7-plan M7-13 — editor/machine-documents.ts). 창이 사는 동안 하나다(StrictMode 의
 * 붙였다 떼기는 시작 · 멈춤의 짝).
 */
function useMachineDocumentSync(workspace: EditorWorkspace) {
  const hosts = useCheckoutHosts();
  useEffect(
    () => (hosts ? startMachineDocumentSync(hosts, workspace.documents) : undefined),
    [hosts, workspace],
  );
}

/** 이 창의 프로젝트의 `lsp.status`(서버가 뜸 · 끝남 · 동적 등록)를 LSP 세션에 넘긴다 — 열린 문서의 능력 칸을 다시 묻는다(M4-07). */
function useLspStatus(workspace: EditorWorkspace, projectId: string | undefined) {
  const { client } = useHost();
  useEffect(() => {
    const sessions = workspace.lsp;
    if (!client || projectId === undefined || !sessions) return;
    let disposed = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    client
      .subscribe(
        { projectId, topics: [LSP_STATUS_TOPIC] },
        (event) => {
          if (!disposed && event.topic === LSP_STATUS_TOPIC) sessions.statusChanged();
        },
        // 받지 못한 `lsp.status` 도 같은 일 — 열린 문서의 능력을 다시 묻는다(19-v1-plan V1-17).
        () => {
          if (!disposed) sessions.statusChanged();
        },
      )
      .then((subscription) => {
        unsubscribe = () => subscription.unsubscribe();
        if (disposed) void unsubscribe().catch(() => {});
      })
      .catch((e: unknown) => console.warn("[lsp] lsp.status subscription failed", e));
    return () => {
      disposed = true;
      void unsubscribe?.().catch(() => {});
    };
  }, [client, projectId, workspace]);
}

type WindowLog = Pick<UiLogger, "info">;

function webviewStorage(): LayoutStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * 이 창의 프로젝트 상태(project-state.ts): 레이아웃 · 워크트리별 탭 묶음을 이 창의 Host 연결의 `project.state.*` 로 읽고 쓴다.
 * 프로젝트가 없는 창(시험)은 메모리에만 둔다. 읽기가 끝나면(실패 · 시한 초과 · `LOAD_LIMIT_MS` 안에 Host 연결이 없음도) `ready` —
 * 도킹 영역은 그때 연다.
 */
function useWindowProjectState(projectId: string | undefined): {
  store: ProjectState;
  ready: boolean;
} {
  const { client } = useHost();
  const latest = useRef(client);
  latest.current = client;
  const [store] = useState(() =>
    createProjectState(
      projectId === undefined
        ? {}
        : {
            backend: hostStateBackend(() => {
              const c = latest.current;
              if (!c) throw new Error("Host is not connected");
              return c;
            }, projectId),
            legacy: webviewStorage(),
          },
    ),
  );
  const [ready, setReady] = useState(false);
  const canLoad = projectId === undefined || client !== undefined;
  useEffect(() => {
    let current = true;
    const loaded = (result: string) => {
      console.info("[state]", result);
      if (current) setReady(true);
    };
    if (canLoad) {
      void store.load().then(loaded);
      return () => {
        current = false;
      };
    }
    // Host 에 닿지 못하면 오래 기다리지 않는다 — 기본 레이아웃으로 열고 이 창은 상태를 쓰지 않는다.
    const timer = setTimeout(() => void store.giveUp().then(loaded), LOAD_LIMIT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [canLoad, store]);
  return { store, ready };
}

function ProjectWindowBody({
  projectId,
  windowProject,
  log,
  closeWindow,
  guardClose,
  openProjectWindow,
  startProject,
  bundleChange,
  reopenProjectWindow,
  setTabMarks,
  onDockApi,
}: {
  /** 이 창의 로컬 프로젝트 id(`WindowProject.localProject`). 원격만인 묶음 창 · 프로젝트 없는 창(시험)은 없다. */
  projectId?: string;
  /** 창이 보는 묶음 · 창 id. 없으면(시험) 창 id 는 `projectId`. */
  windowProject?: WindowProject;
  log?: WindowLog;
  closeWindow(): Promise<void>;
  guardClose?: KeymapNative["guardClose"];
  openProjectWindow?: KeymapNative["openProjectWindow"];
  startProject?: KeymapNative["startProject"];
  /** 묶음 창의 묶음이 바뀌었다(bundle-change.tsx) — 배너를 띄우고 창 상태를 쓰지 않는다. */
  bundleChange?: BundleChange;
  reopenProjectWindow?: KeymapNative["reopenProjectWindow"];
  setTabMarks?: TabsNative["setMarks"];
  onDockApi?(api: DockviewApi): void;
}) {
  const strings = useProjectStrings();
  const notify = useNotify();
  const { client } = useHost();
  const [api, setApi] = useState<DockviewApi>();
  const apiRef = useRef<DockviewApi>(undefined);
  apiRef.current = api;
  const unsaved = useUnsavedPrompt();
  const runClose = useRunClosePrompt(windowRuns(), client, projectId);
  const { workspace, stat: statDocument } = useWindowEditor(projectId, log, unsaved.ask);
  const actions = useMemo(
    () =>
      toolWindowActions(() => apiRef.current, strings, {
        focusEditor: {
          enabled: () => workspace.activeTab() !== undefined,
          run: () => {
            const tab = workspace.activeTab();
            if (!tab) return;
            showTab(tab);
            workspace.focus(tab.id);
          },
        },
      }),
    [strings, workspace],
  );
  useRegisterActions(actions);
  useProjectStatusItems();
  useDemoTaskActions();

  const previewHost = useWindowPreviewHost(projectId);
  const machineName = useMachineName();
  const windowId = windowProject?.windowId ?? projectId;
  const projectState = useWindowProjectState(windowId);
  // 다른 머신에서 도는 셸 · 실행(18-m7-plan M7-14 ⑤ — [끝내기] · [두고 닫기] · [취소]). [두고 닫기] 로 남긴 머신은 창 상태에 적어 다시
  // 연 창이 그 머신에 다시 붙는다 — 이번에 다시 붙지 못한 것도 함께 남긴다(terminal/reattach.tsx — 실기 O-11 · O-13).
  const remoteClose = useRemoteWindowClose(
    windowTerminals(),
    windowRuns(),
    useCallback(
      (left: LeftOn[]) =>
        projectState.store.setLeftOn(mergeLeftOn(windowReattach().unresolved(), left)),
      [projectState.store],
    ),
  );
  // 원격만인 묶음 창은 이 머신 체크아웃이 없다 — 처음 활성 체크아웃은 그 묶음 첫 멤버의 메인 체크아웃이다(세션이 시작하기 전에).
  const remoteStart = remoteOnlyStart(windowProject);
  const activeMachine = useActiveMachine();
  useEffect(() => {
    if (remoteStart && activeMachine === LOCAL_MACHINE)
      activeWorktreeStore.setState({ top: checkoutKey({ machine: remoteStart }) });
  }, [remoteStart, activeMachine]);
  useEffect(() => (api ? workspace.attach(api) : undefined), [api, workspace]);
  const newWindowFailed = () =>
    notify({ level: "error", title: strings.editor.actions.newWindowFailed });
  const projectName = useProjectName();
  const tabWindows = useTabWindows(api, (panel, ok = true) =>
    ok ? workspace.focus(panel.id) : newWindowFailed(),
  );
  useDocumentSync(workspace, projectId);
  useMachineDocumentSync(workspace);
  useLspStatus(workspace, projectId);
  useDiagnosticsUi(workspace);
  useLspStatusUi(workspace, projectId, api);
  // 최근 파일(⌘E)도 프로젝트 상태에 둔다 — 창이 열리면 저장해 둔 목록을 잇고, 바뀔 때마다 저장한다.
  const [recentFiles] = useState(createRecentFiles);
  useEffect(() => {
    if (!projectState.ready) return;
    recentFiles.restore(projectState.store.recentFiles());
    return recentFiles.store.subscribe(({ files }) => projectState.store.setRecentFiles(files));
  }, [projectState.ready, projectState.store, recentFiles]);
  const session = useRef<WorktreeSession>(undefined);
  // 마지막으로 만든 세션. 해제돼도 남긴다 — 다음 세션이 그 처리 끝을 기다린다(worktree-session.ts 의 `after`).
  const lastSession = useRef<WorktreeSession>(undefined);
  // 이 탭을 닫기 전(탭의 ✕ · ⌘W · 창의 닫기 단추 · 앱 종료) 남은 실행(M6-06 ⑥ — 닫으면 Host 가 끝낸다)과 미저장 편집을 묻고, 닫을 것이면 탭
  // 묶음 · 레이아웃을 마저 쓴다. 실행을 먼저 묻는다 — 거기서 취소하면 미저장 대화상자를 지나지 않는다.
  const confirmRunsClose = runClose.confirm;
  const confirmRemoteClose = remoteClose.confirm;
  const confirmClose = useCallback(
    async (beforeAsk?: BeforeAsk) => {
      const agreed = new Set<string>();
      return (
        (await confirmRunsClose(beforeAsk, agreed)) &&
        (await confirmRemoteClose(beforeAsk)) &&
        (await workspace.confirmWindowClose(beforeAsk)) &&
        // 뒤의 질문이 떠 있는 동안 시작된 실행(에이전트)이 있으면 그것도 묻는다 — 보이지 않은 실행을 끝내지 않게.
        (await confirmRunsClose(beforeAsk, agreed))
      );
    },
    [confirmRunsClose, confirmRemoteClose, workspace],
  );
  useEffect(
    () =>
      guardClose?.(async (beforeAsk) => {
        if (!(await confirmClose(beforeAsk))) return false;
        session.current?.flush();
        await projectState.store.flush(CLOSE_FLUSH_LIMIT_MS);
        return true;
      }),
    [guardClose, projectState.store, confirmClose],
  );
  // 묶음이 바뀐 창은 다시 열 때까지 창 상태를 쓰지 않는다 — 창 연결은 옛 범위라 엉뚱한 자리를 겨눈다(bundle-change.tsx).
  const changed = bundleChange !== undefined;
  useEffect(() => {
    if (changed) projectState.store.stop();
  }, [changed, projectState.store]);
  const reopenTarget = bundleChange?.target;
  const reopen = useMemo(() => {
    if (reopenTarget === undefined || !reopenProjectWindow) return undefined;
    return async () => {
      // 창 닫기와 같은 확인(남은 실행 · 다른 머신 셸 · 미저장 편집) — 다시 열기는 이 창을 닫는다.
      if (!(await confirmClose())) return;
      session.current?.flush();
      try {
        const how = await reopenProjectWindow(reopenTarget, projectState.store.snapshot());
        if (how === "reload") window.location.reload();
      } catch (e) {
        notify({ level: "error", title: strings.bundleChanged.failed, body: errorText(e) });
      }
    };
  }, [reopenTarget, reopenProjectWindow, confirmClose, projectState.store, notify, strings]);
  useEffect(() => {
    const flush = () => {
      session.current?.flush();
      void projectState.store.flush();
    };
    pageWindow.addEventListener("pagehide", flush);
    return () => pageWindow.removeEventListener("pagehide", flush);
  }, [projectState.store]);
  // 창이 받은 열기 요청은 워크트리 세션이 받는다(워크트리 전환 · 탭 묶음, worktree-session.ts). 도킹 영역 · Host 연결 · 프로젝트
  // 상태가 모두 준비된 뒤에 받는다 — 그 전의 요청은 우편함이 들고 있다.
  // 다시 연 창이 다른 머신의 체크아웃을 이어 열면(O-6) 그 머신이 묶음에 있는지 묶음 목록을 읽은 뒤에 본다 — 로컬 프로젝트 창은
  // 그것을 기다리지 않고 그린다.
  const bundlesSettled = useWindowBundlesSettled();
  const resumed = projectState.ready ? projectState.store.lastActive() : undefined;
  const ready =
    api !== undefined &&
    client !== undefined &&
    windowId !== undefined &&
    projectState.ready &&
    (remoteStart === undefined || activeMachine !== LOCAL_MACHINE) &&
    (bundlesSettled || resumed === undefined || checkoutOfKey(resumed).machine === LOCAL_MACHINE);
  // 세션이 다시 연 창의 체크아웃을 고를 때 읽는 것(지금 값 — 바뀌어도 세션을 다시 만들지 않는다).
  const resumeDeps = useRef({ bundle: windowProject?.bundle, notify, strings, machineName });
  resumeDeps.current = { bundle: windowProject?.bundle, notify, strings, machineName };
  useEffect(() => {
    if (!ready || !api || !client) return;
    const started = createWorktreeSession({
      api,
      workspace,
      state: projectState.store,
      tree: windowFileTree(),
      treeWorktree: () => treeScope.getState().worktree,
      activeWorktree: activeCheckoutKey,
      setActiveWorktree: (top) => activeWorktreeStore.setState({ top }),
      // 「없다」(NOT_FOUND)만 건너뛴다. 사라진 워크트리(invalid params) 등은 여는 길이 알린다.
      // 탭의 체크아웃 머신 연결로 본다(문서 읽기와 같은 길).
      exists: (path, worktree) =>
        statDocument(path, worktree).then(
          () => true,
          (e: unknown) => !(e instanceof RpcCallError && e.code === ERROR_CODE.NOT_FOUND),
        ),
      log: (message) => log?.info(message, "session"),
      // 다시 연 창은 마지막 활성 체크아웃으로 연다(V1 실기 1회차 O-6). 그 머신이 이 창의 묶음에서 빠졌으면 메인으로 열고 까닭을 알린다.
      resume: () => {
        const saved = projectState.store.lastActive();
        if (saved === undefined) return undefined;
        const { machine } = checkoutOfKey(saved);
        const { bundle, notify, strings, machineName } = resumeDeps.current;
        const machines = bundle ? bundle.members.map((m) => m.machine) : [LOCAL_MACHINE];
        if (machines.includes(machine)) return saved;
        projectState.store.setLastActive(undefined);
        notify({ level: "info", title: strings.lastCheckout.machineGone(machineName(machine)) });
        return undefined;
      },
      // 메인 체크아웃은 늘 있다. 워크트리는 그 머신에 그 꼭대기를 묻는다 — 「없다」 만 없어진 것이다.
      checkoutExists: (key) =>
        checkoutOfKey(key).worktree === undefined
          ? Promise.resolve(true)
          : statDocument(key as string, key).then(
              () => true,
              (e: unknown) => !(e instanceof RpcCallError && e.code === ERROR_CODE.NOT_FOUND),
            ),
      onCheckoutGone: (key) =>
        resumeDeps.current.notify({
          level: "info",
          title: resumeDeps.current.strings.lastCheckout.gone(checkoutOfKey(key).worktree ?? ""),
        }),
      after: lastSession.current?.idle(),
    });
    session.current = started;
    lastSession.current = started;
    const stop = started.start((onOpen) => projectOpenInbox.connect(onOpen));
    return () => {
      stop();
      started.dispose();
      if (session.current === started) session.current = undefined;
    };
  }, [ready, api, client, workspace, projectState.store, log, statDocument]);
  useTabMachines(api, useCheckoutHosts());
  const switcher = useTabSwitcher(workspace);
  const editorActionList = useMemo(
    () =>
      editorActions({
        workspace,
        strings: strings.editor,
        openSwitcher: switcher.open,
        closeWindow,
        inProjectTab: true,
        tabWindows,
        onWindowFailed: () =>
          notify({ level: "error", title: strings.editor.actions.newWindowFailed }),
        copyText: (text) => navigator.clipboard.writeText(text),
        projectRoot: () => windowFileTree().getRoot(),
        onCopyFailed: (e) =>
          notify({ level: "error", title: strings.editor.copyFailed, body: errorText(e) }),
      }),
    [workspace, strings, switcher.open, closeWindow, notify, tabWindows],
  );
  useRegisterActions(editorActionList);
  const editorOperations = useEditorOperations(workspace, api);

  return (
    <EditorWorkspaceProvider workspace={workspace}>
      <TabWindowsProvider value={tabWindows}>
        <PaneSizesProvider value={projectState.store.panes}>
          <ViewStatesProvider value={projectState.store.views}>
            <PreviewHostProvider host={previewHost}>
              {/* Desktop 의 승인은 활성 체크아웃과 무관하게 창의 이 머신 연결로 듣는다(M7-18). */}
              <ProjectWindowApprovals />
              <WaitingStatus />
              <ProjectTabMarks workspace={workspace} setMarks={setTabMarks} />
              <ActiveCheckoutHost>
                {(active) => (
                  <TargetMachineProvider machine={active.machine}>
                    <ProjectWindowContent
                      activeProject={
                        active.machine === LOCAL_MACHINE ? projectId : active.projectId
                      }
                    >
                      {(activeProject) => (
                        <div className="pw-frame flex min-h-0 flex-1 flex-col">
                          {bundleChange && (
                            <BundleChangeBanner change={bundleChange} reopen={reopen} />
                          )}
                          {/* 두고 닫은 다른 머신에 다시 붙지 못했다(실기 O-13). */}
                          <ReattachBanner />
                          {projectId !== undefined && <OperationBanner placement="editor" />}
                          <div className="flex min-h-0 flex-1">
                            <ToolWindowBar side="left" api={api} />
                            {projectState.ready ? (
                              <ProjectDock
                                storage={projectState.store.layout}
                                titles={strings.toolWindows}
                                onApi={(next) => {
                                  setApi(next);
                                  onDockApi?.(next);
                                }}
                                emptyArea={EmptyEditorArea}
                              />
                            ) : (
                              <div className="min-w-0 flex-1 bg-editor-background" />
                            )}
                            <ToolWindowBar side="right" api={api} />
                          </div>
                          {/* 활성이 아닌 다른 머신 멤버의 git 질문(미저장 확인 · askpass — 18-m7-plan M7-27). 활성 머신은 아래 `GitPrompts`. */}
                          <MemberGitPrompts active={active.machine} workspace={workspace} />
                          <RemotePrompts />
                          {/* 기능은 활성 체크아웃의 연결 · 그 머신 프로젝트로 돈다(M7-11 ①). 머신이 바뀌면 다시 그린다 — 탭(도킹 영역)은 남는다. */}
                          <Fragment key={active.machine}>
                            {/* 다른 머신 체크아웃의 신뢰 — 묻기(그 머신 이름을 문장에 — M7-12 ① · M7-11b) · 상태바 항목 · 액션(V1-06). 이 머신은 창의 `TrustProvider`. */}
                            {activeProject !== undefined && active.machine !== LOCAL_MACHINE && (
                              // 대상이 바뀌면 새로 묻는다 — 앞 머신의 떠 있던 질문을 다른 머신 프로젝트로 옮기지 않게(리뷰 R2).
                              <CheckoutTrust
                                key={`${active.machine}:${activeProject}`}
                                projectId={activeProject}
                                machine={active.machine}
                              />
                            )}
                            {activeProject !== undefined && <FileWatch projectId={activeProject} />}
                            {activeProject !== undefined && (
                              <GitStatusWatch projectId={activeProject} />
                            )}
                            {activeProject !== undefined && (
                              <GitBranchFeature
                                projectId={activeProject}
                                state={projectState.store}
                              />
                            )}
                            {activeProject !== undefined && (
                              <GitPrompts
                                projectId={activeProject}
                                workspace={workspace}
                                machineId={active.machine}
                                // 다른 머신 git 의 암호 질문은 그 머신 이름을 글로 보인다(M7-15 · M7-11b).
                                machine={
                                  active.machine === LOCAL_MACHINE
                                    ? undefined
                                    : machineName(active.machine)
                                }
                              />
                            )}
                            {activeProject !== undefined && (
                              <GitDocuments projectId={activeProject} workspace={workspace} />
                            )}
                            <FileCopy />
                            {activeProject !== undefined && (
                              <GitFiles projectId={activeProject} workspace={workspace} />
                            )}
                            {activeProject !== undefined && (
                              <GitGutter projectId={activeProject} workspace={workspace} />
                            )}
                            {activeProject !== undefined && (
                              <GitMerge projectId={activeProject} workspace={workspace} />
                            )}
                            {activeProject !== undefined && (
                              <GitRemoteFeature projectId={activeProject} />
                            )}
                            {activeProject !== undefined && <DbGridFeature />}
                            {activeProject !== undefined && (
                              <DbConnectionFeature projectId={activeProject} />
                            )}
                            {activeProject !== undefined && (
                              <DbConsoleFeature
                                projectId={activeProject}
                                workspace={workspace}
                                api={api}
                              />
                            )}
                            {activeProject !== undefined && (
                              <DbRedisFeature projectId={activeProject} workspace={workspace} />
                            )}
                            {activeProject !== undefined && (
                              <FlowFeature
                                projectId={activeProject}
                                workspace={workspace}
                                api={api}
                              />
                            )}
                            {activeProject !== undefined && (
                              <DbObjectSearch projectId={activeProject} api={api} />
                            )}
                            {activeProject !== undefined && (
                              <SymbolSearchFeature
                                projectId={activeProject}
                                workspace={workspace}
                              />
                            )}
                            {activeProject !== undefined && (
                              <DbTableDataFeature
                                projectId={activeProject}
                                workspace={workspace}
                                api={api}
                              />
                            )}
                            {activeProject !== undefined && (
                              <GitCommitFeature
                                projectId={activeProject}
                                state={projectState.store}
                                workspace={workspace}
                                api={api}
                              />
                            )}
                            {activeProject !== undefined && (
                              <GitFileHistory workspace={workspace} />
                            )}
                            {activeProject !== undefined && <GitLogReveal workspace={workspace} />}
                            {activeProject !== undefined && (
                              <ProjectRuntimeActions projectId={activeProject} />
                            )}
                            {activeProject !== undefined && (
                              <RuntimeStatus projectId={activeProject} />
                            )}
                            {activeProject !== undefined && <McpStatus projectId={activeProject} />}
                            {activeProject !== undefined && (
                              <RunPickerFeature projectId={activeProject} api={api} />
                            )}
                            {activeProject !== undefined && (
                              <DebugFeature projectId={activeProject} workspace={workspace} />
                            )}
                            {activeProject !== undefined && (
                              <DbStatus projectId={activeProject} workspace={workspace} api={api} />
                            )}
                            {activeProject !== undefined && (
                              <ProjectOpenWith projectId={activeProject} />
                            )}
                            {activeProject !== undefined && <FindInFiles workspace={workspace} />}
                            {activeProject !== undefined && (
                              <ProjectSearch
                                projectId={activeProject}
                                workspace={workspace}
                                api={api}
                                openProjectWindow={openProjectWindow}
                                startProject={startProject}
                                recent={recentFiles}
                              />
                            )}
                          </Fragment>
                          {/* 실행 · 터미널은 머신마다 자기 연결로 붙는다 — 활성 체크아웃이 바뀌어도 다시 그리지 않는다(M7-14). */}
                          {/* 원격만인 묶음 창도 붙는다 — 그 창의 실행은 모두 다른 머신의 것이다(실기 F-3). */}
                          <RunFeature projectId={projectId} />
                          {/* `.http` 의 ▶ — 문서의 머신 연결로 보낸다(19-v1-plan V1-26). */}
                          <HttpFeature projectId={projectId} />
                          {/* 창에서 걷힌 다른 머신의 디버그 세션 — 활성 체크아웃이 바뀌어도 남는다(M7-28). */}
                          <ElsewhereDebugFeature />
                          <TerminalFeature api={api} />
                          {/* 다시 연 창이 두고 닫은 머신에 다시 붙는다 — 활성 체크아웃과 상관없다(실기 O-11). */}
                          <ReattachFeature
                            state={projectState.store}
                            ready={projectState.ready}
                            windowId={windowId}
                          />
                          {/* 「원격 체크아웃 추가…」(브랜치 팝업 끝 — 18-m7-plan M7-11b ①). 창의 묶음에 더한다. */}
                          <AddCheckoutFeature windowProject={windowProject} />
                          <StatusBar label={strings.status.label} />
                          <TabWindowStatus
                            api={api}
                            label={strings.status.label}
                            project={projectName}
                          />
                          {switcher.element}
                          {editorOperations}
                          {unsaved.element}
                          {/* 창을 닫을 때 끝나는 실행은 이 창의 로컬 프로젝트 것이다 — 다른 머신의 것은 `remoteClose` 가 묻는다. */}
                          <TargetMachineProvider machine={LOCAL_MACHINE}>
                            {runClose.element}
                          </TargetMachineProvider>
                          {remoteClose.element}
                          <Toasts />
                        </div>
                      )}
                    </ProjectWindowContent>
                  </TargetMachineProvider>
                )}
              </ActiveCheckoutHost>
            </PreviewHostProvider>
          </ViewStatesProvider>
        </PaneSizesProvider>
      </TabWindowsProvider>
    </EditorWorkspaceProvider>
  );
}

/**
 * 탭이 열린 다른 머신의 연결을 쥔다(M7-11 ① — 「연결은 쓰는 머신만」): 에디터 탭의 머신마다 `retain` 하고, 그 머신의 탭이 모두
 * 닫히면 놓는다. 활성 체크아웃의 머신은 `ActiveCheckoutHost` 가 쥔다.
 */
function useTabMachines(api: DockviewApi | undefined, hosts: CheckoutHosts | undefined) {
  useEffect(() => {
    if (!api || !hosts) return;
    const held = new Map<string, () => void>();
    const sync = () => {
      const now = new Set(
        editorPanels(api).map((p) => machineOf(tabParams(p).path, tabParams(p).worktree)),
      );
      for (const machine of now) if (!held.has(machine)) held.set(machine, hosts.retain(machine));
      for (const [machine, release] of held)
        if (!now.has(machine)) {
          release();
          held.delete(machine);
        }
    };
    sync();
    const subs = [api.onDidAddPanel(sync), api.onDidRemovePanel(sync)];
    return () => {
      for (const sub of subs) sub.dispose();
      for (const release of held.values()) release();
    };
  }, [api, hosts]);
}

/** 활성 체크아웃의 머신 표지(툴바, M7-11 ③ — 상태바는 Host 항목이 겸한다, V1-D6). 이 머신이면 그리지 않는다. */
export function ActiveMachineMark() {
  const machine = useActiveMachine();
  return machine === LOCAL_MACHINE ? null : <MachineMark machine={machine} />;
}

/** 원격만인 묶음 창의 처음 활성 체크아웃 머신(그 묶음의 첫 멤버). 로컬 멤버가 있는 창 · 묶음을 모르는 창은 없다. */
function remoteOnlyStart(windowProject: WindowProject | undefined): string | undefined {
  if (!windowProject?.bundleWindow || windowProject.localProject !== undefined) return undefined;
  return windowProject.bundle?.members.find((m) => m.machine !== LOCAL_MACHINE)?.machine;
}

/** 창 내용. `children` 에 활성 체크아웃 머신의 프로젝트 id 를 넘긴다. 상태바의 머신 표지는 Host 항목이 겸한다(V1-D6). */
function ProjectWindowContent({
  activeProject,
  children,
}: {
  activeProject: string | undefined;
  children: (activeProject: string | undefined) => ReactNode;
}) {
  return children(activeProject);
}

export function ProjectWindow({
  projectId = projectIdFromQuery(window.location.search),
  log,
  closeWindow,
  guardClose,
  openProjectWindow,
  startProject,
  reopenProjectWindow,
  setTabMarks,
  onDockApi,
}: {
  /** 창 쿼리의 프로젝트 id(`?project=`). 없으면 외부 도구 액션 · 신뢰(trust/trust.tsx) · 파일 열기가 없다. */
  projectId?: string;
  /** UI 로그(첫 그림 시간 등 진단). */
  log?: WindowLog;
  /** 이 탭을 닫는다(`window.close` 가 에디터 탭이 없을 때 부른다, editor-actions.ts). */
  closeWindow(): Promise<void>;
  /** 창이 닫히려 할 때 묻는다(미저장 확인). 없으면 묻지 않는다. */
  guardClose?: KeymapNative["guardClose"];
  /** 다른 프로젝트 창을 열거나 앞으로 가져온다(프로젝트 스위처). 없으면 프로젝트 탭이 없다. */
  openProjectWindow?: KeymapNative["openProjectWindow"];
  startProject?: KeymapNative["startProject"];
  /** 묶음 창의 [다시 열기](bundle-change.tsx). 없으면(시험) 배너만 뜬다. */
  reopenProjectWindow?: KeymapNative["reopenProjectWindow"];
  /** 탭 줄에 보일 이 탭의 표지(project-tab-marks.tsx). 없으면(시험) 알리지 않는다. */
  setTabMarks?: TabsNative["setMarks"];
  /** 도킹 영역이 준비되면 그 api 를 받는다(시험이 탭을 그룹 사이로 옮긴다). */
  onDockApi?(api: DockviewApi): void;
}) {
  // 창 id(`projectId` — 창 쿼리)는 로컬 프로젝트 id 이거나 묶음 id 다(18-m7-plan M7-11b). 이 머신의 기능은 그 창의 로컬 프로젝트로,
  // 창 상태는 창 id 로 돈다. 묶음 창은 묶음을 읽을 때까지 그리지 않는다 — 로컬 멤버를 알아야 이 머신 기능의 프로젝트가 정해진다.
  // 묶음 창의 묶음이 바뀌면 연 때의 보기를 붙잡고 배너를 띄운다(bundle-change.tsx, 19-v1-plan V1-06).
  const { windowProject, change } = usePinnedWindowProject(projectId);
  if (!windowProject.settled) return null;
  const localProject = windowProject.localProject;
  const body = (
    <ProjectWindowBody
      projectId={localProject}
      windowProject={windowProject}
      log={log}
      closeWindow={closeWindow}
      guardClose={guardClose}
      openProjectWindow={openProjectWindow}
      startProject={startProject}
      bundleChange={change}
      reopenProjectWindow={reopenProjectWindow}
      setTabMarks={setTabMarks}
      onDockApi={onDockApi}
    />
  );
  return (
    <NotificationProvider>
      <StatusBarProvider>
        <HostNotifications projectId={localProject} />
        <TaskProvider projectId={localProject}>
          {localProject === undefined ? (
            body
          ) : (
            <TrustProvider projectId={localProject}>{body}</TrustProvider>
          )}
        </TaskProvider>
      </StatusBarProvider>
    </NotificationProvider>
  );
}
