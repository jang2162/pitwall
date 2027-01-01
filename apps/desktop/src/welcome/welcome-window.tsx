// 새 탭 화면(옛 S1 웰컴 — docs/design/20-project-tabs.md 「새 탭 화면 (옛 S1)」, 동작은 10-ui 「S1. 웰컴 / 프로젝트 런처」)의 탭 줄 아래:
// 툴바(toolbar.tsx) · 가운데(왼쪽 메뉴와 목록) · 상태바. 프로젝트 목록 · 검색 · 새 프로젝트 · 폴더 열기 · 폴더 드롭, 그리고 파일로 실행했을
// 때의 프로젝트 찾기(S2) → 생성 시트(S3) 흐름을 이끈다. 네이티브와 주고받는 것은 native.ts 한 곳이다.
//
// 검색 칸은 툴바에 있지만 목록(cmdk)의 것이라 툴바 자리에 포털로 그린다. 툴바째 cmdk 안에 두지 않는다 — cmdk 는 자기 안에서 난 Enter 를
// 모두 가져가, 툴바 단추에서 누른 Enter 가 단추 대신 고른 프로젝트를 연다.
//
// 키보드: 목록은 cmdk 라 ↑↓ · Enter(열기)를 cmdk 가 받는다 — 한글 조합을 확정하는 Enter 는 열지 않는다. 나머지(새 프로젝트 ·
// 폴더 열기 · 목록에서 제거 · 파일 관리자에서 보기 · 외부 도구로 열기)는 키맵 액션이고 기본 키는 extensions/keymap-default/keymaps/default.toml.
// 목록에서 제거(⌘⌫)는 검색 칸이 비어 있을 때만 키를 가져간다 — 검색어를 지우려던 ⌘⌫ 가 프로젝트를 지우지 않게.
// 클릭은 고르기만 하고 여는 것은 더블클릭이다.

import { useAgo } from "../i18n/ago";
import { Sidebar, SidebarItem, SidebarNav } from "@develma/ui";
import type { UiLogger } from "@pitwall/logger";
import type { Project } from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Search, Star } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { useAppStrings } from "../i18n/app-strings";
import { useProjectStrings } from "../layout/strings";
import { type BundleRow, LOCAL_MACHINE, MachineMarks, useBundleRows } from "./machines";
import { RemotePrompts } from "../checkout/remote-prompts";
import { useKeymap, useRegisterActions } from "../keymap/keymap-provider";
import { McpConnections } from "../mcp/mcp-status";
import { useOpenWith } from "../open-with/open-with";
import { useHost, useRpcQuery } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";
import { STATUS_SLOTS, StatusBar, useStatusBarItem } from "../status-bar/status-bar";
import { StatusThemeSwitcher } from "../theme/theme-switcher";
import { isComposingKey } from "../ui/ime";
import { searchFilter } from "../ui/search-popup";
import { welcomeActions } from "./actions";
import { CreateProjectSheet } from "./create-project";
import { HeldHostUses, useHeldHosts } from "./held-hosts";
import { RemoteHostsPanel } from "./remote-hosts";
import { FindProjectPopup } from "./find-project";
import type { FindProjectRequest, OpenProjectWindowArgs, WelcomeNative } from "./native";
import {
  errorText,
  existingProjectFor,
  isStorageUnavailable,
  openArgsFor,
  parentDir,
  storageBanner,
} from "./projects";
import {
  type ProjectNames,
  OpenHosts,
  ProjectCells,
  RequestHistory,
  RunningNow,
  type RunningRun,
  Section,
  useProjectStates,
  useRuns,
  WaitingRequests,
} from "./overview";
import { type Source, useLinkedMachines } from "./linked-machines";
import { useWelcomeStrings } from "./strings";
import type { Asked } from "./waiting-rows";
import { useUnheardNotice, useWaiting } from "../mcp/waiting";
import { TabsNativeContext } from "../tabs/native";
import { usePageVisible } from "../tabs/tab-strip";
import { Button } from "../ui/button";
import { WelcomeToolbar } from "./toolbar";
import { ContextMenu, MenuItem, MenuSeparator, useContextMenu } from "../ui/context-menu";

type Flow =
  | { kind: "idle" }
  | { kind: "find"; request: FindProjectRequest }
  /** S2 의 「폴더 직접 선택…」 대화상자가 떠 있다. 취소하면 S2 로 돌아간다. */
  | { kind: "picking"; request: FindProjectRequest }
  | { kind: "create"; root: string; origin?: FindProjectRequest };

/** 가운데 내용의 폭. 창이 넓어도 줄의 이름과 오른쪽 끝(브랜치 · 태그)이 멀어지지 않게 여기서 멈춘다. */
const COLUMN = "mx-auto w-full max-w-[960px]";

const NO_PROJECTS: readonly Project[] = [];

/** 웰컴 창이 UI 로그(`$STATE/logs/ui.*.log`)에 남기는 것: 네이티브 동작과 실패. */
export type WelcomeLog = Pick<UiLogger, "info" | "warn">;

/** 이름 말고도 찾을 글. */
const rowKeywords = (row: BundleRow) => [row.name, ...(row.project?.roots ?? []), ...row.tags];

export function WelcomeWindow({ native, log }: { native: WelcomeNative; log?: WelcomeLog }) {
  const { client, key } = useHost();
  const queryClient = useQueryClient();
  const { platform } = useKeymap();
  const S = useWelcomeStrings();
  // 줄은 묶음 하나다(18-m7-plan M7-11b ② — welcome/machines.tsx).
  const { rows: list, projects } = useBundleRows();
  const bundles = useRpcQuery("bundle.list", null);
  const storage = useRpcQuery("project.storage", null);
  const banner = storageBanner(storage.data, S);
  const readOnly = banner?.readOnly === true;

  const [chosen, setChosen] = useState("");
  // 고른 줄이 목록에 없으면(처음 · 제거 · 다른 탭에서 지움) 첫 줄. cmdk 가 스스로 첫 줄을 고르게 두지 않는다 — cmdk 는 자기 선택을
  // 바꿀 때 포커스가 어느 cmdk 입력 칸에든 있으면 자기 입력 칸으로 가져가서, S2 팝업이 떠 있는 동안 목록이 로드되면 팝업의
  // 포커스를 뺏는다.
  const selected = list.some((p) => p.id === chosen) ? chosen : (list[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [flow, setFlow] = useState<Flow>({ kind: "idle" });
  const [error, setError] = useState<string>();
  /** 오류는 아니지만 알릴 것(만든 프로젝트가 열려던 파일을 포함하지 않음 등). */
  const [notice, setNotice] = useState<string>();
  const [dropping, setDropping] = useState(false);
  const { menu, open: openMenu } = useContextMenu();
  /** 왼쪽 탭(10-ui.md S1 · S8). `projects` 가 현황이다. */
  const [tab, setTab] = useState<"projects" | "history" | "remote">("projects");
  const showList = () => setTab("projects");
  const tabsNative = useContext(TabsNativeContext);
  useEffect(() => tabsNative.onOverview(() => setTab("projects")), [tabsNative]);
  /** 현황의 위쪽(요청 · 실행)이 들어갈 자리. */
  const [topSlot, setTopSlot] = useState<HTMLElement | null>(null);
  /** 툴바의 검색 칸 자리. */
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null);
  useStatusBarItem({ id: "mcp", ...STATUS_SLOTS.mcp, component: McpConnections });
  useStatusBarItem({ id: "theme", side: "right", order: 100, component: StatusThemeSwitcher });
  const statusLabel = useProjectStrings().status.label;
  // 요청이 기다리게 하는 것은 이 스트림이다 — 어느 메뉴를 보든, 숨어 있든 듣는다(mcp/waiting.tsx).
  const waiting = useWaiting(client);
  useUnheardNotice(waiting);
  const pageVisible = usePageVisible();
  const overviewShown = pageVisible && tab === "projects";
  const running = useRuns(overviewShown);
  const states = useProjectStates(projects.data ?? NO_PROJECTS, running, overviewShown);
  const ago = useAgo(pageVisible);
  const machines = useLinkedMachines(overviewShown);
  const heldHosts = useHeldHosts();
  const local = useMemo<Source | undefined>(
    () => client && { key: LOCAL_MACHINE, client },
    [client],
  );
  /** 이 머신의 요청, 그다음 붙어 있는 머신마다의 요청. */
  const asked = useMemo<Asked[]>(
    () => [
      ...(local ? (waiting?.requests ?? []) : []).map((request) => ({
        request,
        source: local!,
        live: true,
      })),
      ...Object.values(machines).flatMap(({ source, live, waiting: theirs }) =>
        source ? (theirs?.requests ?? []).map((request) => ({ request, source, live })) : [],
      ),
    ],
    [local, waiting, machines],
  );
  const linked = useCallback(
    (source: Source) => source.machine === undefined || machines[source.machine]?.source === source,
    [machines],
  );
  const runs = useMemo<RunningRun[]>(
    () => [
      ...(running?.runs ?? []).map((run) => ({ run })),
      ...Object.entries(machines).flatMap(([machine, feed]) =>
        (feed.runs?.runs ?? []).map((run) => ({ run, machine, staleAt: feed.staleAt })),
      ),
    ],
    [running, machines],
  );

  const fail = useCallback(
    (what: string) => (e: unknown) => {
      setError(S.errors.action(what, errorText(e)));
      log?.warn(`${what} failed: ${errorText(e)}`, "welcome");
    },
    [log, S],
  );
  const refreshList = useCallback(
    () =>
      Promise.all(
        (["project.list", "bundle.list"] as const).map((method) =>
          queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, method) }),
        ),
      ),
    [queryClient, key],
  );
  // 쓰기가 STORAGE_UNAVAILABLE 로 거절되면 저장소 상태가 바뀐 것이다 — 배너 · 쓰기 비활성을 창 포커스를 기다리지 않고 맞춘다
  // (docs/design/03-architecture.md 「파일 위치 — XDG 규칙」).
  const writeFailed = useCallback(
    (what: string) => (e: unknown) => {
      fail(what)(e);
      if (!isStorageUnavailable(e)) return;
      void queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "project.storage") });
      void refreshList();
    },
    [fail, queryClient, key, refreshList],
  );

  // 이 탭의 자리를 프로젝트로 바꾸면 웹뷰가 바뀌는 사이 대기를 보는 창이 없어질 수 있고, 그러면 기다리던 요청이 거부된다.
  const requestsWait = useRef(false);
  requestsWait.current = asked.length > 0;
  const openWindow = useCallback(
    (args: OpenProjectWindowArgs, keep = false) => {
      const keepThisTab = keep || requestsWait.current;
      setError(undefined);
      setNotice(undefined);
      log?.info(`open project window: ${JSON.stringify(args)}`, "welcome");
      const opened = keepThisTab ? native.openProjectBeside(args) : native.openProjectWindow(args);
      return opened.catch(fail(S.errors.open));
    },
    [native, fail, log, S],
  );

  /** 고르거나 끌어다 놓은 폴더: 이미 그 루트의 프로젝트면 열고, 아니면 S3. */
  const openFolder = useCallback(
    async (path: string) => {
      if (!client) return;
      setError(undefined);
      const resolution = await client.call("project.resolve", { path }).catch((e: unknown) => {
        fail(S.errors.open)(e);
        return undefined;
      });
      if (resolution === undefined) return;
      const existing = existingProjectFor(resolution);
      if (existing) await openWindow(existing);
      else setFlow({ kind: "create", root: path });
    },
    [client, fail, openWindow, S],
  );

  const pickAndOpenFolder = useCallback(async () => {
    const picked = await native.pickFolder().catch((e: unknown) => {
      fail(S.errors.pickFolder)(e);
      return null;
    });
    if (picked !== null) await openFolder(picked);
  }, [native, fail, openFolder, S]);

  // 언어가 바뀌어도 아래 effect 를 다시 붙이지 않는다 — 붙일 때마다 보류 요청을 꺼내러 간다.
  const failRef = useRef<(e: unknown) => void>(() => {});
  failRef.current = fail(S.errors.findProject);
  // 파일로 실행했는데 프로젝트를 못 찾은 요청(F2). 창이 뜰 때와 알림을 받을 때 꺼낸다.
  // 꺼낸 요청은 effect 가 해제된 뒤에 와도 버리지 않는다 — Rust 쪽은 꺼낼 때 비우므로 버리면 다시 꺼낼 수 없다. StrictMode 는
  // effect 를 붙였다 떼고 다시 붙이는데, 첫 take 가 요청을 가져가고 둘째는 null 을 받는다. 컴포넌트 상태는 그 사이에도 남으므로
  // 첫 응답을 그대로 넣는다(정말 언마운트됐으면 setState 는 아무 일도 하지 않는다 — 창이 닫힌 것이다).
  useEffect(() => {
    const take = () => {
      native
        .takePendingFindProject()
        .then(async (request) => {
          if (!request) return;
          const kind = await native.pathKind(request.path).catch(() => "file" as const);
          setFlow({
            kind: "find",
            request: kind === "dir" ? { ...request, isFolder: true } : request,
          });
        })
        .catch((e: unknown) => failRef.current(e));
    };
    take();
    return native.onFindProjectRequested(take);
  }, [native]);

  // 프로젝트 창의 프로젝트 목록 팝업이 맡긴 「새 프로젝트」 · 「폴더 열기」. 폴더는 연결된 뒤에야 가를 수 있어 그때까지 들고 있는다.
  const [startFolder, setStartFolder] = useState<string>();
  useEffect(
    () =>
      native.onProjectStart?.((start) => {
        if (start.kind === "new") setFlow({ kind: "create", root: "" });
        else setStartFolder(start.path);
      }),
    [native],
  );
  useEffect(() => {
    if (startFolder === undefined || !client) return;
    setStartFolder(undefined);
    void openFolder(startFolder);
  }, [startFolder, client, openFolder]);

  /** 경로를 담은 등록 프로젝트를 그 파일과 함께 연다. 그 경로를 담은 프로젝트가 없으면 거짓. */
  const openPathInProject = useCallback(
    async (request: FindProjectRequest): Promise<boolean> => {
      if (!client) return false;
      const resolution = await client.call("project.resolve", { path: request.path });
      const args = resolution && openArgsFor(resolution, resolution.project.id, request);
      if (!args) return false;
      await openWindow(args);
      return true;
    },
    [client, openWindow],
  );

  /** 끌어다 놓은 것. 폴더는 「폴더 열기」와 같고, 파일은 F2(`pitwall <파일>`)와 같은 갈래다 — 프로젝트 안이면 열고 아니면 S2. */
  const openDropped = useCallback(
    async (path: string) => {
      setError(undefined);
      const kind = await native.pathKind(path).catch(() => "dir" as const);
      if (kind === "dir") return openFolder(path);
      const request = { path };
      const opened = await openPathInProject(request).catch((e: unknown) => {
        fail(S.errors.open)(e);
        return true;
      });
      if (!opened) setFlow({ kind: "find", request });
    },
    [native, openFolder, openPathInProject, fail, S],
  );

  useEffect(
    () =>
      native.onDragDrop((event) => {
        if (event.kind !== "drop") return setDropping(event.kind === "enter");
        setDropping(false);
        // 여럿을 놓으면 첫 번째만 연다 — 멀티 루트(F1-6)가 생기면 다시 본다.
        const [first] = event.paths;
        if (first !== undefined) void openDropped(first);
      }),
    [native, openDropped],
  );

  const matching =
    search === ""
      ? list.length
      : list.filter((row) => searchFilter(row.id, search, rowKeywords(row)) > 0).length;
  const byId = (id: string) => list.find((p) => p.id === id);
  // 액션(폴더 보기 · 외부 도구 · 목록에서 빼기)은 로컬 멤버의 프로젝트에 한다 — 원격만인 줄은 열기만.
  const selectedProject = useRef<() => Project | undefined>(() => undefined);
  // 목록이 보이지 않는 동안(「원격 호스트」)에는 고른 것이 없는 것으로 본다 — 보이지 않는 줄을 지우거나 열지 않게.
  selectedProject.current = () => (tab === "projects" ? byId(selected)?.project : undefined);
  const searchEmpty = useRef(true);
  searchEmpty.current = search === "";
  const writable = useRef(false);
  writable.current = !readOnly && client !== undefined;

  const removeProject = useCallback(
    async (project: Project) => {
      if (!client) return;
      setError(undefined);
      await client
        .call("project.delete", { id: project.id })
        .then(refreshList)
        .catch(writeFailed(S.errors.remove));
    },
    [client, refreshList, writeFailed, S],
  );
  const reveal = useCallback(
    (project: Project) => {
      const root = project.roots[0];
      if (root === undefined) return;
      log?.info(`reveal: ${root}`, "welcome");
      void native.reveal(root).catch(fail(S.errors.reveal(platform)));
    },
    [native, fail, log, S, platform],
  );

  const actions = useMemo(
    () =>
      welcomeActions({
        strings: S,
        platform,
        selected: () => selectedProject.current(),
        searchEmpty: () => searchEmpty.current,
        writable: () => writable.current,
        newProject: () => setFlow({ kind: "create", root: "" }),
        openFolder: pickAndOpenFolder,
        // 로컬 프로젝트 id 로 열어도 그 묶음의 창이다(src-tauri/src/launch.rs `open_project_as`).
        open: (p) => openWindow({ projectId: p.id }),
        reveal,
        remove: removeProject,
      }),
    [S, platform, pickAndOpenFolder, openWindow, reveal, removeProject],
  );
  useRegisterActions(actions);
  // 외부 도구로 열기(⌥F1 · ⌘⌥E)는 고른 프로젝트를 연다. 우클릭 메뉴는 그 줄의 프로젝트로 팝업을 연다.
  const openWithStrings = useAppStrings().openWith;
  const openWith = useOpenWith({
    target: () => {
      const p = selectedProject.current();
      return p ? { projectId: p.id, name: p.name } : undefined;
    },
    onError: setError,
  });
  useRegisterActions(openWith.actions);

  // 클릭은 고르기만 한다(cmdk 는 클릭을 onSelect 로 보낸다). 키보드 Enter 의 onSelect 만 연다.
  const pointerSelect = useRef(false);
  const [menuTarget, setMenuTarget] = useState<BundleRow>();
  const onContextMenu = (e: MouseEvent) => {
    const id = (e.target as Element).closest("[cmdk-item]")?.getAttribute("data-value");
    const row = id ? byId(id) : undefined;
    if (!row) {
      e.preventDefault();
      return;
    }
    setChosen(row.id);
    setMenuTarget(row);
    openMenu(e);
  };

  // 「원격 호스트」 를 보다가 검색 칸에서 목록을 다루는 키를 누르면 목록으로 돌아오기만 한다 — cmdk 가 보이지 않던 줄을 옮기거나 열지 않게
  // 여기서 막는다. cmdk 의 ⌃N · ⌃P 묶음은 `vimBindings` 로 끈다.
  const onSearchKeyDown = (e: KeyboardEvent) => {
    if (tab === "projects" || isComposingKey(e.nativeEvent)) return;
    if (!["ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(e.key)) return;
    e.preventDefault();
    showList();
  };

  const T = S;
  const rowOf = (id: string) => list.find((r) => r.id === id || r.project?.id === id);
  /** 다른 머신의 프로젝트가 든 묶음. 이 창이 열 수 있는 것은 묶음이다. */
  const bundleOf = (id: string, machine: string) =>
    bundles.data?.find((b) => b.members.some((m) => m.machine === machine && m.projectId === id));
  const names: ProjectNames = {
    nameOf: (id, machine) => {
      if (id === null) return T.overview.noProject;
      return (machine === undefined ? rowOf(id)?.name : machines[machine]?.names.get(id)) ?? id;
    },
    known: (id, machine): id is string =>
      id !== null && (machine === undefined ? rowOf(id) : bundleOf(id, machine)) !== undefined,
    goTo: (id, machine) => {
      const projectId = machine === undefined ? id : bundleOf(id, machine)?.id;
      if (projectId !== undefined) void openWindow({ projectId }, true);
    },
  };
  const elsewhere = tab === "projects" ? 0 : asked.length;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <WelcomeToolbar
        searchRef={setSearchSlot}
        readOnly={readOnly}
        onNewProject={() => setFlow({ kind: "create", root: "" })}
        onOpenFolder={() => void pickAndOpenFolder()}
      />
      {banner && (
        <div
          role="status"
          className="flex-none border-y border-ui-border bg-ui-panel px-3 py-1 text-ui-sm"
        >
          {banner.text}
        </div>
      )}
      <main className="flex min-h-0 flex-1">
        <Sidebar className="w-[150px]">
          <SidebarNav aria-label={T.nav.label}>
            {(
              [
                ["projects", T.overview.title],
                ["history", T.overview.history],
                ["remote", T.nav.remoteHosts],
              ] as const
            ).map(([id, label]) => (
              <SidebarItem key={id} isActive={tab === id} onPress={() => setTab(id)}>
                <span className="flex w-full items-center gap-2">
                  {label}
                  {id === "projects" && elsewhere > 0 && (
                    <span
                      role="img"
                      aria-label={T.overview.navWaiting(elsewhere)}
                      className="ml-auto text-ui-sm text-ui-accent-text tabular-nums"
                    >
                      {elsewhere}
                    </span>
                  )}
                </span>
              </SidebarItem>
            ))}
          </SidebarNav>
        </Sidebar>
        <RemotePrompts />
        <HeldHostUses held={heldHosts} />
        {/* 원격 호스트의 [체크아웃 추가…] 로 만든 원격만인 프로젝트는 곧바로 연다(18-m7-plan M7-11b ①). */}
        {tab === "remote" && (
          <div className="flex min-w-0 flex-1">
            <div className={`${COLUMN} flex min-h-0`}>
              <RemoteHostsPanel
                held={heldHosts}
                onBundleAdded={(bundle) => void openWindow({ projectId: bundle.id })}
              />
            </div>
          </div>
        )}
        {tab === "history" && (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className={`${COLUMN} pb-3`}>
              <RequestHistory names={names} ago={ago} changes={waiting?.total ?? 0} />
            </div>
          </div>
        )}
        {/* 검색 목록(cmdk) 안의 자리에 그리되 React 로는 밖에 둔다 — 안에 두면 버튼에서 누른 Enter · ↑↓ 를 cmdk 가 고른 프로젝트에 쓴다. */}
        {topSlot &&
          createPortal(
            <>
              <OpenHosts onOpen={() => setTab("remote")} />
              <WaitingRequests asked={asked} linked={linked} names={names} />
              <RunningNow runs={runs} names={names} ago={ago} />
              <Section title={T.nav.projects} count={matching} />
            </>,
            topSlot,
          )}
        <section className={`min-w-0 flex-1 flex-col ${tab === "projects" ? "flex" : "hidden"}`}>
          <Command
            label={T.list.search}
            filter={searchFilter}
            value={selected}
            onValueChange={setChosen}
            disablePointerSelection
            vimBindings={tab === "projects"}
            loop
            className="flex min-h-0 flex-1 flex-col"
          >
            {searchSlot &&
              createPortal(
                <>
                  <Search
                    size={12}
                    aria-hidden
                    className="pointer-events-none absolute left-2 text-ui-muted-foreground"
                  />
                  <Command.Input
                    autoFocus
                    value={search}
                    onValueChange={(value) => {
                      setSearch(value);
                      showList();
                    }}
                    onPointerDown={showList}
                    onKeyDown={onSearchKeyDown}
                    placeholder={T.list.search}
                    className="h-[var(--app-size-search)] min-w-0 flex-1 rounded border border-ui-border bg-ui-background pr-2 pl-[25px] outline-none placeholder:text-ui-muted-foreground focus:border-ui-accent"
                  />
                </>,
                searchSlot,
              )}
            <div
              className="min-h-0 flex-1 overflow-y-auto"
              onContextMenu={onContextMenu}
              // 검색 칸의 포커스를 지킨다 — 클릭한 뒤에도 ↑↓ · Enter 가 목록으로 간다.
              onMouseDown={(e) => e.preventDefault()}
            >
              <div ref={setTopSlot} className={COLUMN} />
              <Command.List label={T.list.label} className={`${COLUMN} pb-3`}>
                {/* 목록을 받기 전에는 비었다고 하지 않는다. */}
                {!projects.isPending && (
                  <Command.Empty className="px-3 py-2 text-ui-muted-foreground">
                    {list.length === 0 ? T.list.empty : T.list.noMatch}
                    {list.length === 0 && (
                      <span className="flex gap-2 pt-2">
                        <Button onClick={() => void pickAndOpenFolder()}>
                          {T.buttons.openFolder}
                        </Button>
                        <Button
                          disabled={readOnly}
                          onClick={() => setFlow({ kind: "create", root: "" })}
                        >
                          {T.buttons.newProject}
                        </Button>
                      </span>
                    )}
                  </Command.Empty>
                )}
                {list.map((row) => (
                  <Command.Item
                    key={row.id}
                    value={row.id}
                    keywords={rowKeywords(row)}
                    onPointerDown={() => (pointerSelect.current = true)}
                    onSelect={() => {
                      if (pointerSelect.current) pointerSelect.current = false;
                      else void openWindow({ projectId: row.id });
                    }}
                    onDoubleClick={() => void openWindow({ projectId: row.id })}
                    className="flex min-h-[26px] cursor-default flex-wrap items-center gap-x-2 px-3 data-[selected=true]:bg-ui-active max-[860px]:py-1"
                  >
                    <Star
                      aria-label={row.favorite ? T.list.favorite : undefined}
                      aria-hidden={!row.favorite}
                      className={`size-3 flex-none ${row.favorite ? "fill-current text-ui-accent-text" : "invisible"}`}
                    />
                    <span className="w-[180px] flex-none truncate">{row.name}</span>
                    {/* 경로는 앞에서 자른다 — 프로젝트를 가르는 것은 끝 조각이다. rtl 로 말줄임을 앞에 두고 글자 순서는 LRM 으로 지킨다.
                          원격만인 줄은 이 머신의 경로가 없다 — 머신 표지가 그 줄을 가른다. */}
                    <span
                      dir="rtl"
                      className="min-w-0 flex-1 basis-[120px] truncate text-left text-ui-muted-foreground"
                      title={row.project?.roots[0]}
                    >
                      {row.project && `\u200e${row.project.roots[0]}\u200e`}
                    </span>
                    <MachineMarks machines={row.machines} />
                    {row.tags.map((tag) => (
                      <span
                        key={tag}
                        className="flex-none rounded-sm border border-ui-border px-1 text-ui-xs"
                      >
                        {tag}
                      </span>
                    ))}
                    {row.project && (
                      <span className="flex min-w-0 max-[860px]:w-full max-[860px]:pl-5">
                        <ProjectCells
                          project={row.project}
                          state={states.get(row.project.id)}
                          ago={ago}
                          on={overviewShown}
                        />
                      </span>
                    )}
                  </Command.Item>
                ))}
              </Command.List>
            </div>
            <ContextMenu {...menu} label={menuTarget?.name ?? T.list.label}>
              {menuTarget && (
                <>
                  <MenuItem onSelect={() => void openWindow({ projectId: menuTarget.id })}>
                    {T.menu.open}
                  </MenuItem>
                  {menuTarget.project && (
                    <RowProjectMenu
                      project={menuTarget.project}
                      readOnly={readOnly}
                      T={T}
                      platform={platform}
                      openWithLabel={openWithStrings.action}
                      reveal={reveal}
                      remove={removeProject}
                      openWith={(project) => {
                        openWith.openPopup({ projectId: project.id, name: project.name });
                      }}
                    />
                  )}
                </>
              )}
            </ContextMenu>
          </Command>
        </section>
      </main>
      {error && (
        <div
          role="alert"
          className="flex-none truncate border-t border-ui-danger px-3 py-0.5 text-ui-sm text-ui-danger"
          title={error}
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex-none truncate border-t border-ui-border px-3 py-0.5 text-ui-sm text-ui-muted-foreground"
          title={notice}
        >
          {notice}
        </div>
      )}
      <StatusBar label={statusLabel} />
      {dropping && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center border-2 border-dashed border-ui-accent bg-ui-background/70">
          {T.drop}
        </div>
      )}
      {openWith.popup}
      {flow.kind === "find" && (
        <FindProjectPopup
          // 다른 경로로 다시 불리면 새 질문이다. 그대로 두면 앞 후보가 빠질 때 cmdk 가 강조를 「폴더 직접 선택」 으로 옮긴다.
          key={flow.request.path}
          request={flow.request}
          onPick={(root) => setFlow({ kind: "create", root, origin: flow.request })}
          onPickFolder={() => {
            const request = flow.request;
            setFlow({ kind: "picking", request });
            native
              .pickFolder(parentDir(request.path))
              .then((root) =>
                setFlow(
                  root === null
                    ? { kind: "find", request }
                    : { kind: "create", root, origin: request },
                ),
              )
              .catch((e: unknown) => {
                fail(S.errors.pickFolder)(e);
                setFlow({ kind: "find", request });
              });
          }}
          onFileOnly={() => {
            const request = flow.request;
            setFlow({ kind: "idle" });
            native.openFileWindow(request).catch((e: unknown) => {
              fail(S.errors.openFile)(e);
              setFlow({ kind: "find", request });
            });
          }}
          onCancel={() => setFlow({ kind: "idle" })}
        />
      )}
      {flow.kind === "create" && (
        <CreateProjectSheet
          key={flow.root}
          initialRoot={flow.root}
          readOnly={readOnly}
          pickFolder={native.pickFolder}
          onWriteError={writeFailed(S.errors.create)}
          onCancel={() => setFlow({ kind: "idle" })}
          onCreated={async (project) => {
            const origin = flow.origin;
            setFlow({ kind: "idle" });
            void refreshList();
            const args = origin && (await originArgs(origin, project.id));
            // 이 탭의 자리를 내주면 알림도 함께 사라지므로, 알릴 것이 있으면 이 탭을 남긴다.
            const missed = origin !== undefined && args === undefined;
            await openWindow(args ?? { projectId: project.id }, missed);
            if (missed) setNotice(S.notices.fileNotInProject(origin.path));
          }}
        />
      )}
    </div>
  );

  /**
   * S2 에서 왔으면 원래 경로를 다시 해석해, 만든 프로젝트가 그 경로를 포함할 때만 활성 워크트리(F2-5)와 열 파일을 넘긴다.
   * 워크트리 꼭대기(`top`)로 다시 해석하지 않는다 — 프로젝트 루트가 메인 체크아웃의 하위 폴더면 꼭대기는 그 프로젝트 밖이다.
   */
  async function originArgs(
    origin: FindProjectRequest,
    projectId: string,
  ): Promise<OpenProjectWindowArgs | undefined> {
    const resolution = client
      ? await client.call("project.resolve", { path: origin.path }).catch(() => null)
      : null;
    return openArgsFor(resolution, projectId, origin);
  }
}

/** 로컬 멤버의 프로젝트가 있는 줄의 메뉴 항목(폴더 보기 · 외부 도구 · 목록에서 빼기). 원격만인 줄에는 없다. */
function RowProjectMenu({
  project,
  readOnly,
  T,
  platform,
  openWithLabel,
  reveal,
  remove,
  openWith,
}: {
  project: Project;
  readOnly: boolean;
  T: ReturnType<typeof useWelcomeStrings>;
  platform: ReturnType<typeof useKeymap>["platform"];
  openWithLabel: string;
  reveal(project: Project): void;
  remove(project: Project): Promise<void>;
  openWith(project: Project): void;
}) {
  return (
    <>
      <MenuItem onSelect={() => reveal(project)}>{T.menu.reveal(platform)}</MenuItem>
      <MenuItem onSelect={() => openWith(project)}>{openWithLabel}</MenuItem>
      <MenuSeparator />
      {/* 단축키를 적지 않는다 — 메뉴가 열린 동안은 창 단축키가 꺼져(useKeymapPopup) ⌘⌫ 가 돌지 않는다. */}
      <MenuItem disabled={readOnly} onSelect={() => void remove(project)}>
        {T.menu.remove}
      </MenuItem>
    </>
  );
}
