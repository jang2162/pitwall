// 프로젝트 창의 도킹 레이아웃(docs/design/10-ui.md 「S4. 프로젝트 창 (메인)」): 왼쪽 · 오른쪽 · 하단 툴 윈도우와 가운데 에디터 영역.
// 툴 윈도우는 dockview 의 edge group 에, 에디터 탭은 가운데 grid 의 그룹(에디터 그룹)에 둔다(결정 M1-D1, src/editor/editor-tabs.ts).
// 툴 윈도우는 아직 대부분 자리만 잡은 빈 패널이다.
//
// 저장본은 `{ version, layout: dockview.toJSON() }` 이다. 읽을 수 없거나(JSON · 버전 · dockview 검사) 이 앱이 모르는
// 패널이 들어 있으면 버리고 기본 레이아웃으로 연다. 모르는 패널을 그대로 열면 dockview 는 오류 없이 빈 탭을 만든다.
//
// 저장소는 프로젝트 상태(layout/project-state.ts, `$DATA/projects/<id>/state.json`)의 레이아웃 칸이다 — 프로젝트마다 따로다.
// 에디터 탭은 저장본에서 뺀다(`stripPanels`). 탭은 워크트리마다 따로라(활성 워크트리의 탭 묶음, layout/worktree-session.ts) 레이아웃이
// 되살리면 다른 워크트리의 탭이 열린다. 탭을 빼서 빈 grid 그룹은 복원한 뒤 지운다. 에디터 탭이 하나도 없으면 가운데는 빈 영역 표시(dockview watermark, project-window.tsx)다. 예전 저장본의
// 「에디터 영역」 자리 패널(`editor`)도 같이 빼고 읽는다.
//
// 툴 윈도우를 닫는 것은 숨기기다(IntelliJ 와 같다, 10-ui 「원칙」 원칙 1). 닫은 툴 윈도우와 닫을 때 있던 자리(`hidden`)를
// 저장본에 함께 두어, 재시작해도 숨은 채로 남고 다시 열면(툴 윈도우 바 · 열기 액션 `toolWindow.<id>`) 그 자리로 돌아온다.
// 모든 툴 윈도우에 툴 윈도우 바 단추(하단 툴 윈도우는 왼쪽 바의 아래 묶음 — V1-41)와 열기 액션(src/keymap/actions.ts)이 있어
// 숨긴 것을 되돌릴 길이 늘 있다. 복원할 때 저장본에도 `hidden` 에도 없는 툴 윈도우는 제자리(`home`)에 채운다 — 새로 더한
// 툴 윈도우가 저장본이 있는 사용자에게도 나타나게.
//
// dock 에는 dockview 탭 줄이 없다 — 툴 윈도우를 고르는 자리는 툴 윈도우 바 하나다(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46). 툴 윈도우를
// 다른 곳으로 옮기는 길은 `moveToolWindow` 하나이고(바 단추 끌기 · 머리 ⋮ 메뉴), 바 단추는 그 툴 윈도우가 마지막으로 속했던
// dock 의 묶음에 둔다(`toolWindowDock`). 그 「마지막 dock」 도 저장본(`docks`)에 함께 둔다 — `hidden` 과 같은 꼴이다.
//
// 탭 머리의 이름은 UI 언어를 따른다(layout/strings.ts). 패널은 이름 대신 id 를 달고 만들어지고, `applyPanelTitles` 가 지금
// 언어의 이름을 붙인다 — 저장본에 남은 이름(저장할 때의 언어)도 그것이 덮는다. 언어가 바뀌면 다시 부른다.

import type { DockviewApi, SerializedDockview, SerializedEdgeGroups } from "dockview-react";

import { EDITOR_PANEL } from "../editor/editor-tabs";

export type Dock = "left" | "right" | "bottom";

export interface PanelSpec {
  /** 이름은 이 id 로 찾는다(layout/strings.ts 의 `toolWindows`). */
  id: string;
  /** 기본 레이아웃에서 놓이는 곳. 닫았다가 툴 윈도우 바로 다시 열 때도 이리로 돌아온다. */
  home: Dock;
  component: PanelComponent;
}

/** 툴 윈도우 내용의 종류. project-window.tsx 의 COMPONENTS 가 이 이름마다 컴포넌트를 둔다(에디터 탭은 `EDITOR_PANEL`). */
export type PanelComponent = "toolWindow";

/** 예전 저장본의 「에디터 영역」 자리 패널. 읽을 때 뺀다(머리 주석). */
const LEGACY_EDITOR_AREA = { id: "editor", component: "editorArea" };

// 10-ui 「S4. 프로젝트 창 (메인)」 의 「구역별 구성」 표의 툴 윈도우. 순서가 기본 레이아웃의 탭 순서이고, 각 무리의 첫 패널이 처음에 보인다.
export const PANELS: readonly PanelSpec[] = [
  { id: "project", home: "left", component: "toolWindow" },
  { id: "commit", home: "left", component: "toolWindow" },
  { id: "database", home: "left", component: "toolWindow" },
  { id: "search", home: "left", component: "toolWindow" },
  { id: "structure", home: "left", component: "toolWindow" },
  { id: "run", home: "bottom", component: "toolWindow" },
  { id: "debug", home: "bottom", component: "toolWindow" },
  { id: "problems", home: "bottom", component: "toolWindow" },
  { id: "terminal", home: "bottom", component: "toolWindow" },
  { id: "git", home: "bottom", component: "toolWindow" },
  { id: "queryResults", home: "bottom", component: "toolWindow" },
  { id: "searchResults", home: "bottom", component: "toolWindow" },
  { id: "notifications", home: "right", component: "toolWindow" },
  { id: "agent", home: "right", component: "toolWindow" },
];

const DOCK_SIZES: Record<Dock, number> = { left: 260, right: 260, bottom: 200 };
const DOCKS: readonly Dock[] = ["left", "bottom", "right"];

// 저장소 안의 레이아웃 칸 이름. 예전에는 웹뷰 localStorage 의 이 키를 모든 프로젝트 창이 함께 썼다 — 프로젝트 상태가 처음 한 번
// 옮기고 지운다(project-state.ts).
export const LAYOUT_STORAGE_KEY = "pitwall.layout.project";
/** 저장 형식이나 패널 구성이 호환되지 않게 바뀌면 올린다. 다른 버전의 저장본은 버리고 기본 레이아웃으로 연다. */
export const LAYOUT_VERSION = 1;

export type LayoutStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type RestoreResult = "restored" | "default" | "recovered";

/** 툴 윈도우가 있던 곳: 가장자리 dock 이거나 가운데 grid. */
export type Place = Dock | "centre";

/** 툴 윈도우를 옮길 수 있는 곳(`moveToolWindow`): dock · 가운데 grid · 떠 있는 창(floating 그룹). */
export type ToolWindowTarget = Place | "floating";

// 툴 윈도우 → 마지막으로 속했던 dock. dockview api 마다 하나. 저장본의 `docks` 가 이것이다. 지금 dock 에 든 툴 윈도우는 이것이
// 아니라 든 dock 을 믿는다(`toolWindowDock`) — 이 표는 dock 을 떠난 동안(가운데 · 떠 있는 창 · 숨김)만 쓰인다.
const docksByApi = new WeakMap<DockviewApi, Map<string, Dock>>();

function docksOf(api: DockviewApi): Map<string, Dock> {
  let docks = docksByApi.get(api);
  if (!docks) {
    docks = new Map();
    docksByApi.set(api, docks);
  }
  return docks;
}

// 숨긴 툴 윈도우 → 숨길 때 있던 곳. dockview api 마다 하나. 저장본의 `hidden` 이 이것이다.
const hiddenByApi = new WeakMap<DockviewApi, Map<string, Place>>();

function hiddenOf(api: DockviewApi): Map<string, Place> {
  let hidden = hiddenByApi.get(api);
  if (!hidden) {
    hidden = new Map();
    hiddenByApi.set(api, hidden);
  }
  return hidden;
}

/** 지금 숨어 있는 툴 윈도우(닫은 순서). */
export function hiddenPanels(api: DockviewApi): ReadonlyMap<string, Place> {
  return hiddenOf(api);
}

const PLACES: readonly Place[] = ["left", "right", "bottom", "centre"];

function spec(id: string): PanelSpec | undefined {
  return PANELS.find((p) => p.id === id);
}

function edgeGroupId(dock: Dock) {
  return `dock-${dock}`;
}

function ensureDock(api: DockviewApi, dock: Dock) {
  const existing = api.getEdgeGroup(dock);
  if (existing) return existing;
  const added = api.addEdgeGroup(dock, {
    id: edgeGroupId(dock),
    initialSize: DOCK_SIZES[dock],
    collapsedSize: DOCK_COLLAPSED_SIZE,
  });
  applyDockChrome(api);
  return added;
}

/**
 * 접힌 dock 의 크기. 0 이라 접힌 dock 은 화면에서 사라진다 — 접힘은 툴 윈도우 바 단추의 열림 표시로만 보인다(10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴
 * 윈도우 바」, V1-46). dockview 는 이 값을 edge 그룹을 만들 때만 받으므로 저장본을 읽을 때(`readSaved`)도 이 값으로 고친다.
 */
const DOCK_COLLAPSED_SIZE = 0;

/**
 * dock(edge 그룹)마다 dockview 탭 머리를 감춘다 — 툴 윈도우를 고르는 자리는 툴 윈도우 바 하나다(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」,
 * V1-46). 저장본의 머리 감추기는 dockview 가 edge 그룹에 되살리지 않고, 저장본의 값이 이 앱의 규칙을 이기지도 않으므로 dock 을
 * 만들거나 레이아웃을 통째로 바꾸는 길마다 끝에서 다시 부른다. 떠 있는 창(floating 그룹)의 탭 줄은 창을 옮기는 손잡이라 둔다.
 *
 * ⚠ dockview 는 탭 줄을 재어 접힌 크기로 쓴다(`EdgeGroupView._measuredTabSize` — 잰 값이 `collapsedSize` 를 이기고, 0 은 버린다).
 * 머리를 감추는 것이 그 첫 측정(ResizeObserver, 비동기)보다 늦으면 접힌 dock 에 탭 줄 높이의 띠가 남는다 — 그래서 dock 을 만든 그
 * 흐름 안에서 감춘다.
 */
function applyDockChrome(api: DockviewApi) {
  for (const dock of DOCKS) {
    const groupApi = api.getEdgeGroup(dock);
    const group = groupApi && api.groups.find((g) => g.id === groupApi.id);
    if (group && !group.model.header.hidden) group.model.header.hidden = true;
  }
}

// 가운데 grid 의 그룹. 없으면 만든다. 위치 없이 더한 패널은 활성 그룹(edge group 일 수 있다)으로 가므로 늘 그룹을 집어 준다.
function centreGroup(api: DockviewApi) {
  return api.groups.find((g) => g.api.location.type === "grid") ?? api.addGroup();
}

function placeOf(api: DockviewApi, groupId: string): Place {
  return (
    (["left", "right", "bottom"] as const).find((d) => api.getEdgeGroup(d)?.id === groupId) ??
    "centre"
  );
}

function addPanel(
  api: DockviewApi,
  panel: PanelSpec,
  inactive: boolean,
  place: Place = panel.home,
) {
  const group = place === "centre" ? centreGroup(api) : ensureDock(api, place);
  const added = api.addPanel({
    id: panel.id,
    // 이름은 `applyPanelTitles` 가 붙인다.
    title: panel.id,
    component: panel.component,
    position: { referenceGroup: group.id },
    inactive,
  });
  expandDock(added.group.api);
  return added;
}

// dockview 는 비게 된 edge 그룹을 접는다. 거기에 패널을 넣어도 접힌 채라 탭 머리만 보이므로 펼친다.
function expandDock(group: { location: { type: string }; isCollapsed(): boolean; expand(): void }) {
  if (group.location.type === "edge" && group.isCollapsed()) group.expand();
}

/** 처음 여는 프로젝트 · 저장본을 버린 창의 레이아웃. `⌃⌥1`(기본 프리셋)과 같은 배치다. */
export function buildDefaultLayout(api: DockviewApi) {
  api.clear();
  hiddenOf(api).clear();
  applyPreset(api, "default");
}

/** 저장본의 `hidden`. 모르는 툴 윈도우 · 자리는 빼고 읽는다 — 이것 때문에 레이아웃 전체를 버리지 않는다. */
function readHidden(saved: unknown): Map<string, Place> {
  const out = new Map<string, Place>();
  const hidden = (saved as { hidden?: unknown }).hidden;
  if (typeof hidden !== "object" || hidden === null) return out;
  for (const [id, place] of Object.entries(hidden)) {
    const known = spec(id);
    if (known && PLACES.includes(place as Place)) out.set(id, place as Place);
  }
  return out;
}

/** 저장본의 `docks`(`readHidden` 과 같은 꼴). 모르는 툴 윈도우 · dock 은 빼고 읽는다. */
function readDocks(saved: unknown): Map<string, Dock> {
  const out = new Map<string, Dock>();
  const docks = (saved as { docks?: unknown }).docks;
  if (typeof docks !== "object" || docks === null) return out;
  for (const [id, dock] of Object.entries(docks)) {
    if (spec(id) && DOCKS.includes(dock as Dock)) out.set(id, dock as Dock);
  }
  return out;
}

interface SerializedGroupViews {
  views?: unknown;
  activeView?: unknown;
}

function stripViews(group: SerializedGroupViews | undefined, drop: ReadonlySet<string>) {
  if (!group || !Array.isArray(group.views)) return;
  group.views = (group.views as unknown[]).filter((v) => !drop.has(v as string));
  if (!(group.views as unknown[]).includes(group.activeView)) delete group.activeView;
}

function stripGrid(node: unknown, drop: ReadonlySet<string>) {
  const n = node as { type?: unknown; data?: unknown } | null;
  if (n?.type === "leaf") stripViews(n.data as SerializedGroupViews, drop);
  else if (n?.type === "branch" && Array.isArray(n.data))
    n.data.forEach((child) => stripGrid(child, drop));
}

/**
 * 저장본에서 패널을 뺀다(grid · floating · popout · edge group 의 탭 목록과 `panels`). 비게 된 그룹은 남는다 — 복원한 뒤
 * `removeEmptyGroups` 가 지운다. `layout` 을 고친다.
 */
export function stripPanels(layout: SerializedDockview, drop: ReadonlySet<string>) {
  if (drop.size === 0) return;
  for (const id of drop) delete layout.panels[id];
  stripGrid(layout.grid?.root, drop);
  for (const f of layout.floatingGroups ?? []) stripViews(f.data as SerializedGroupViews, drop);
  for (const p of layout.popoutGroups ?? []) stripViews(p.data as SerializedGroupViews, drop);
  for (const e of Object.values(layout.edgeGroups ?? {}))
    stripViews((e as { group?: SerializedGroupViews } | undefined)?.group, drop);
}

/** 탭이 없는 grid · floating 그룹을 지운다. edge group(툴 윈도우 dock)은 비어도 남긴다. */
function removeEmptyGroups(api: DockviewApi) {
  const empty = api.groups.filter((g) => g.panels.length === 0 && g.api.location.type !== "edge");
  for (const group of empty) api.removeGroup(group);
}

/** 저장본이 이 앱이 열 수 있는 것인지. 형식 검사는 dockview 의 `fromJSON` 이 한다 — 여기서는 버전과 패널만 본다. */
function readSaved(
  raw: string,
):
  | { layout: SerializedDockview; hidden: Map<string, Place>; docks: Map<string, Dock> }
  | undefined {
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof saved !== "object" || saved === null) return undefined;
  const { version, layout } = saved as { version?: unknown; layout?: unknown };
  if (version !== LAYOUT_VERSION || typeof layout !== "object" || layout === null) return undefined;
  const panels = (layout as { panels?: unknown }).panels;
  if (typeof panels !== "object" || panels === null) return undefined;
  const drop = new Set<string>();
  for (const [id, panel] of Object.entries(panels)) {
    const component = (panel as { contentComponent?: unknown } | null)?.contentComponent;
    if (
      component === EDITOR_PANEL ||
      (id === LEGACY_EDITOR_AREA.id && component === LEGACY_EDITOR_AREA.component)
    ) {
      drop.add(id);
      continue;
    }
    const known = spec(id);
    if (!known || component !== known.component) return undefined;
    // 탭 종류는 저장본이 아니라 이 앱의 패널 정의를 따른다 — 툴 윈도우는 dockview 기본 탭(닫기 있음)이다.
    delete (panel as { tabComponent?: string }).tabComponent;
  }
  stripPanels(layout as SerializedDockview, drop);
  // 접힌 크기는 저장본이 아니라 이 앱의 규칙을 따른다(`DOCK_COLLAPSED_SIZE`). V1-46 앞의 저장본은 dockview 기본(35)을 들고 있다.
  for (const entry of Object.values((layout as SerializedDockview).edgeGroups ?? {}))
    if (entry) entry.collapsedSize = DOCK_COLLAPSED_SIZE;
  return {
    layout: layout as SerializedDockview,
    hidden: readHidden(saved),
    docks: readDocks(saved),
  };
}

// 저장본에 없고 숨기지도 않은 패널을 제자리에 넣는다(머리 주석). 뒤에 넣어 복원된 활성 탭을 바꾸지 않는다.
function fillMissingPanels(api: DockviewApi) {
  for (const panel of PANELS) {
    if (api.getPanel(panel.id) || hiddenOf(api).has(panel.id)) continue;
    addPanel(api, panel, true);
  }
}

/**
 * 저장본으로 레이아웃을 연다. 없으면 기본 레이아웃(`default`), 깨졌으면 저장본을 지우고 기본 레이아웃(`recovered`).
 */
export function restoreLayout(api: DockviewApi, storage: LayoutStorage): RestoreResult {
  let raw: string | null;
  try {
    raw = storage.getItem(LAYOUT_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === null) {
    buildDefaultLayout(api);
    return "default";
  }
  const saved = readSaved(raw);
  if (saved) {
    try {
      api.fromJSON(saved.layout);
      applyDockChrome(api);
      removeEmptyGroups(api);
      const hidden = hiddenOf(api);
      hidden.clear();
      // 저장본에 있는 패널이 `hidden` 에도 있으면(손으로 고친 저장본 등) 보이는 쪽을 믿는다.
      for (const [id, place] of saved.hidden) if (!api.getPanel(id)) hidden.set(id, place);
      // `docks` 가 없는 예전 저장본은 비어 있다 — `toolWindowDock` 이 지금 든 dock · 숨긴 자리 · `home` 으로 채운다.
      const docks = docksOf(api);
      docks.clear();
      for (const [id, dock] of saved.docks) docks.set(id, dock);
      // 지금 dock 에 든 것은 그 dock 이 「마지막 dock」 이다 — 숨기는 사이(위 `applyPreset` 주석)에도 단추가 제 묶음에 남게.
      for (const panel of PANELS) {
        const place = toolWindowPlace(api, panel.id);
        if (place !== undefined && place !== "centre" && place !== "floating")
          docks.set(panel.id, place);
      }
      fillMissingPanels(api);
      return "restored";
    } catch (error) {
      console.warn("[layout] 저장된 레이아웃을 열지 못했다", error);
    }
  } else {
    console.warn("[layout] 저장된 레이아웃을 읽지 못했다");
  }
  try {
    storage.removeItem(LAYOUT_STORAGE_KEY);
  } catch {
    // 지우지 못해도 기본 레이아웃이 다음 저장에서 덮어쓴다.
  }
  buildDefaultLayout(api);
  return "recovered";
}

export function saveLayout(api: DockviewApi, storage: LayoutStorage) {
  try {
    storage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: LAYOUT_VERSION,
        layout: api.toJSON(),
        hidden: Object.fromEntries(hiddenOf(api)),
        // 제자리(`home`)가 아닌 것만 둔다.
        docks: Object.fromEntries(
          PANELS.map((p) => [p.id, toolWindowDock(api, p.id)] as const).filter(
            ([id, dock]) => dock !== spec(id)!.home,
          ),
        ),
      }),
    );
  } catch (error) {
    console.warn("[layout] 레이아웃을 저장하지 못했다", error);
  }
}

/**
 * 레이아웃이 바뀔 때마다 저장소에 넣는다. 크기 조절처럼 잇달아 오는 변경은 한 프레임(`frameMs`) 안의 것만 모아 한 번 넣는다 —
 * 저장소(프로젝트 상태)는 메모리에 넣고 디스크 쓰기는 따로 모아 한다(project-state.ts). 창을 닫으면(pagehide) 기다리던 것을 바로
 * 넣는다. ⚠ 앱 종료(메뉴 Quit · ⌘Q)에는 pagehide · beforeunload · unload · visibilitychange 가 오지 않는다(WKWebView 에서 잰
 * 것). 종료는 창마다 닫기 요청을 지나므로(src-tauri/src/menu.rs 의 `QUIT`) 프로젝트 창의 닫기 확인(project-window.tsx)이 레이아웃
 * 칸까지 마저 쓴다 — 그때 이 한 프레임 타이머가 아직이면 그 프레임의 변경은 빠진다. 강제 종료 · 크래시는 지켜지지 않는다.
 */
export function persistLayout(
  api: DockviewApi,
  storage: LayoutStorage,
  {
    frameMs = 16,
    win = window,
  }: { frameMs?: number; win?: Pick<EventTarget, "addEventListener" | "removeEventListener"> } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    saveLayout(api, storage);
  };
  // 첫 변경에서 잡은 시점에 쓴다. 뒤 변경이 시점을 미루지 않게 — 손을 떼지 않고 이어지는 크기 조절도 한 프레임마다 저장된다.
  const schedule = () => {
    timer ??= setTimeout(flush, frameMs);
  };
  const changed = api.onDidLayoutChange(schedule);
  // dockview 의 onDidLayoutChange 는 툴 윈도우 dock(edge group)의 크기 · 접힘이 바뀌어도 오지 않는다(dockview 8.5) — 경계 끌기 ·
  // 접기(⌘1 등) · 프리셋이 바꾼 것을 그 group 의 이벤트로 듣는다.
  const edges = new Map<string, { dispose(): void }[]>();
  const watchEdge = (group: DockviewApi["groups"][number]) => {
    if (group.api.location.type !== "edge" || edges.has(group.id)) return;
    edges.set(group.id, [
      group.api.onDidDimensionsChange(schedule),
      group.api.onDidCollapsedChange(schedule),
    ]);
  };
  api.groups.forEach(watchEdge);
  const added = api.onDidAddGroup(watchEdge);
  win.addEventListener("pagehide", flush);
  return {
    flush,
    dispose() {
      flush();
      changed.dispose();
      added.dispose();
      for (const listeners of edges.values()) listeners.forEach((l) => l.dispose());
      win.removeEventListener("pagehide", flush);
    },
  };
}

/** 탭 머리에 `titles`(툴 윈도우 id → 지금 언어의 이름)를 붙인다. 열린 패널과 앞으로 더해질 패널 모두. */
export function applyPanelTitles(api: DockviewApi, titles: Readonly<Record<string, string>>) {
  const apply = (panel: {
    id: string;
    title: string | undefined;
    api: { setTitle(t: string): void };
  }) => {
    const title = titles[panel.id];
    if (title !== undefined && panel.title !== title) panel.api.setTitle(title);
  };
  api.panels.forEach(apply);
  return api.onDidAddPanel(apply);
}

/**
 * 닫힌 툴 윈도우를 숨김으로 기록한다(머리 주석). 닫을 때 있던 곳을 기억해 다시 열 때 그리로 넣는다.
 * dockview 는 옮기기 · `clear` 에서도 패널을 지웠다 다시 넣으므로, 흐름이 끝난 뒤에도 없을 때만 숨김으로 본다.
 */
export function trackHiddenPanels(api: DockviewApi) {
  const hidden = hiddenOf(api);
  const removed = api.onDidRemovePanel((panel) => {
    const known = spec(panel.id);
    if (!known) return;
    let place: Place;
    try {
      place = placeOf(api, panel.group.id);
    } catch {
      place = known.home;
    }
    queueMicrotask(() => {
      if (!api.getPanel(panel.id)) hidden.set(panel.id, place);
    });
  });
  const added = api.onDidAddPanel((panel) => hidden.delete(panel.id));
  return {
    dispose() {
      removed.dispose();
      added.dispose();
    },
  };
}

/** 툴 윈도우 바 · 열기 액션에서 고른 패널을 앞에 띄운다. 숨어 있으면 숨길 때 있던 곳(없으면 `home`)에 다시 연다. */
export function showPanel(api: DockviewApi, id: string) {
  if (spec(id)) lastByApi.set(api, id);
  const existing = api.getPanel(id);
  if (existing) {
    existing.api.setActive();
    expandDock(existing.group.api);
    return;
  }
  const panel = spec(id);
  if (!panel) return;
  const place = hiddenOf(api).get(id);
  hiddenOf(api).delete(id);
  addPanel(api, panel, false, place).api.setActive();
}

/**
 * 툴 윈도우 열기 액션(⌘1 등). IntelliJ 처럼, 이미 활성인 툴 윈도우면 그 dock 을 접어 감추고(상태는 그대로), 아니면 띄운다.
 * 가운데 grid 로 옮겨 둔 툴 윈도우는 접을 dock 이 없어 늘 띄우기만 한다.
 */
export function toggleToolWindow(api: DockviewApi, id: string) {
  const existing = api.getPanel(id);
  if (existing && api.activePanel?.id === id) {
    const group = existing.group.api;
    if (group.location.type === "edge" && !group.isCollapsed()) {
      group.collapse();
      return;
    }
  }
  showPanel(api, id);
}

/**
 * 툴 윈도우가 지금 화면에 보이는가 — 툴 윈도우 바의 열림 표시(10-ui 「S4. 프로젝트 창 (메인)」, V1-41). 그 그룹의 앞 탭이고, 툴 윈도우 dock 이면 펼쳐져
 * 있어야 한다. 숨긴(닫은) 것 · 뒤 탭 · 접힌 dock 의 것은 아니다. 가운데 · floating 으로 옮긴 것은 그 그룹의 앞 탭이면 보인다.
 */
export function isToolWindowOpen(api: DockviewApi, id: string): boolean {
  const panel = api.getPanel(id);
  if (!panel || !spec(id)) return false;
  const group = panel.group.api;
  if (group.location.type === "edge" && group.isCollapsed()) return false;
  return panel.api.isVisible;
}

/**
 * 툴 윈도우 바 단추(10-ui 「공통」 의 「툴 윈도우 아이콘 클릭 — 열기/닫기 토글」, V1-41). 화면에 보이면(`isToolWindowOpen`) 감추고, 아니면
 * 띄운다(`showPanel`). 감추기는 dock 의 것이면 그 dock 을 접는다 — dock 탭 줄의 앞 탭을 누를 때와 같다. 가운데 · floating 으로 옮긴
 * 것은 접을 dock 이 없어 ✕ 와 같이 숨긴다(`trackHiddenPanels` 가 있던 곳을 기억해, 다시 누르면 `showPanel` 이 그리로 연다). 열기
 * 액션(`toggleToolWindow`)과 달리 포커스가 든 패널인지는 보지 않는다 — 포커스가 에디터에 있어도 보이는 창의 단추는 감춘다.
 */
export function toggleFromToolWindowBar(api: DockviewApi, id: string) {
  const panel = api.getPanel(id);
  if (panel && isToolWindowOpen(api, id)) {
    const group = panel.group.api;
    if (group.location.type === "edge") group.collapse();
    else panel.api.close();
    return;
  }
  showPanel(api, id);
}

/** 툴 윈도우가 지금 있는 곳 — 머리 ⋮ 메뉴의 체크 항목. 숨겼으면 `undefined`. */
export function toolWindowPlace(api: DockviewApi, id: string): ToolWindowTarget | undefined {
  const panel = api.getPanel(id);
  if (!panel || !spec(id)) return undefined;
  if (panel.group.api.location.type === "floating") return "floating";
  return placeOf(api, panel.group.id);
}

/**
 * 툴 윈도우 바에서 이 툴 윈도우의 단추가 놓이는 묶음(10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴 윈도우 바」). 지금 dock 에 있으면 그 dock, 아니면(가운데 ·
 * 떠 있는 창 · 숨김) 마지막으로 속했던 dock — dock 에서 숨겼으면 그 dock, 그 밖에는 기억한 것(`docks`), 그것도 없으면 `home`.
 */
export function toolWindowDock(api: DockviewApi, id: string): Dock {
  const place = toolWindowPlace(api, id);
  if (place !== undefined && place !== "centre" && place !== "floating") return place;
  const hidden = hiddenOf(api).get(id);
  if (place === undefined && hidden !== undefined && hidden !== "centre") return hidden;
  return docksOf(api).get(id) ?? spec(id)?.home ?? "left";
}

/** 떠 있는 창으로 옮길 때의 첫 크기(px). 가운데 영역의 한가운데에 놓는다. */
const FLOATING_SIZE = { width: 480, height: 320 };

/**
 * 툴 윈도우를 `to` 로 옮기고 보이게 · 앞에 띄운다 — 툴 윈도우 바 단추 끌기와 머리 ⋮ 「옮기기」 가 이것을 부른다(10-ui 「S4. 프로젝트 창 (메인)」
 * 「툴 윈도우 머리」, V1-46). dock 으로 옮기면 그 dock 이 접혀 있었어도 편다. 이미 `to` 에 있으면 띄우기만 한다. 숨긴 것이면 숨김을
 * 풀고 `to` 에 연다. 보이던 툴 윈도우가 dock 을 떠났으면 그 dock 에 다른 툴 윈도우가 남아 있어도 접는다(IntelliJ 꼴 — 탭 줄이 없어
 * dockview 가 저절로 앞에 띄운 것은 사람이 고른 것이 아니다). 숨기기(`toggleFromToolWindowBar`)는 이 규칙을 지나지 않는다.
 */
export function moveToolWindow(api: DockviewApi, id: string, to: ToolWindowTarget) {
  const panel = spec(id);
  if (!panel) return;
  lastByApi.set(api, id);
  const docks = docksOf(api);
  const from = toolWindowPlace(api, id);
  if (from === to) {
    showPanel(api, id);
    return;
  }
  const wasOpen = isToolWindowOpen(api, id);
  // dock 을 떠나기 전에 그 dock 을 「마지막 dock」 으로 둔다 — 가운데 · 떠 있는 창에 있는 동안 바 단추가 그 묶음에 남는다.
  // 아래 「들 때」 기록(`docks.set(id, to)`)과 서로 겹친다 — 하나만 걷으면 시험이 통과한다(둘 다 걷어야 실패).
  // dock 에 드는 길이 이 함수 · 복원 · 프리셋(`home`)뿐이라 지금은 어느 하나로 충분하다. 둘 다 두는 것은 그 길이 늘 때를 위해서다.
  if (from !== undefined && from !== "centre" && from !== "floating") docks.set(id, from);
  let existing = api.getPanel(id);
  if (!existing) {
    hiddenOf(api).delete(id);
    existing = addPanel(api, panel, false, to === "floating" ? "centre" : to);
  } else if (to !== "floating") {
    const group =
      to === "centre" ? centreGroup(api) : api.groups.find((g) => g.id === ensureDock(api, to).id)!;
    existing.api.moveTo({ group });
  }
  if (to === "floating") {
    const x = Math.max(0, Math.floor((api.width - FLOATING_SIZE.width) / 2));
    const y = Math.max(0, Math.floor((api.height - FLOATING_SIZE.height) / 2));
    api.addFloatingGroup(existing, { ...FLOATING_SIZE, x, y });
  } else if (to !== "centre") {
    // 「들 때」 기록 — 위 「떠날 때」 기록과 겹친다(그 주석).
    docks.set(id, to);
  }
  existing.api.setActive();
  expandDock(existing.group.api);
  if (wasOpen && from !== undefined && from !== "centre" && from !== "floating") {
    const left = api.getEdgeGroup(from);
    if (left && !left.isCollapsed()) left.collapse();
  }
}

/**
 * dockview 끌기를 이 그룹에 놓아도 되는가. dock(edge 그룹)은 접혔든 펼쳤든 안 된다 — 에디터 탭이면 탭 줄도 바 단추도 없는 dock 에
 * 갇히고, 툴 윈도우는 바 단추 끌기 · 머리 ⋮ 로만 dock 에 든다(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46). 가운데 · 떠 있는 창은 된다.
 */
export function acceptsDrop(group: { api: { location: { type: string } } } | undefined): boolean {
  return group?.api.location.type !== "edge";
}

/**
 * dock 안으로 떨어뜨리는 dockview 끌기를 거절한다 — 놓을 자리 표시를 띄우지 않고(`onWillShowOverlay`), 그래도 놓이면 막는다
 * (`onWillDrop`). 가운데 · 떠 있는 창 안의 끌기(쪼개기 포함)는 그대로다. 프로젝트 창이 dockview 를 열 때 한 번 건다.
 */
export function guardDockDrops(api: DockviewApi) {
  const overlay = api.onWillShowOverlay((event) => {
    if (event.edgeGroup || !acceptsDrop(event.group)) event.preventDefault();
  });
  const drop = api.onWillDrop((event) => {
    if (!acceptsDrop(event.group)) event.preventDefault();
  });
  return {
    dispose() {
      overlay.dispose();
      drop.dispose();
    },
  };
}

/** 지금 보이는 툴 윈도우(`PANELS` 차례). */
export function openToolWindows(api: DockviewApi): string[] {
  return PANELS.filter((p) => isToolWindowOpen(api, p.id)).map((p) => p.id);
}

/**
 * 툴 윈도우의 보임이 바뀔 수 있을 때마다 `listener` 를 부른다(`openToolWindows` 로 다시 읽는다). dockview 의 onDidLayoutChange 는
 * dock 접힘에 오지 않고(`persistLayout` 주석) 그룹 안의 앞 탭 바뀜도 다 오지 않아, 패널마다의 보임 · 그룹 옮김과 dock 마다의
 * 접힘을 따로 듣는다. 해제 함수가 든 객체를 돌려준다.
 */
export function watchToolWindows(api: DockviewApi, listener: () => void) {
  type Disposable = { dispose(): void };
  type Panel = DockviewApi["panels"][number];
  type Group = DockviewApi["groups"][number];
  const panels = new Map<Panel, Disposable[]>();
  const groups = new Map<Group, Disposable>();
  const watchPanel = (panel: Panel) => {
    if (panels.has(panel)) return;
    panels.set(panel, [
      panel.api.onDidVisibilityChange(listener),
      panel.api.onDidGroupChange(listener),
    ]);
  };
  const watchGroup = (group: Group) => {
    if (groups.has(group) || group.api.location.type !== "edge") return;
    groups.set(group, group.api.onDidCollapsedChange(listener));
  };
  api.panels.forEach(watchPanel);
  api.groups.forEach(watchGroup);
  const subscriptions: Disposable[] = [
    api.onDidAddPanel((panel) => {
      watchPanel(panel);
      listener();
    }),
    api.onDidRemovePanel((panel) => {
      panels.get(panel)?.forEach((d) => d.dispose());
      panels.delete(panel);
      listener();
    }),
    api.onDidAddGroup((group) => {
      watchGroup(group);
      listener();
    }),
    api.onDidRemoveGroup((group) => {
      groups.get(group)?.dispose();
      groups.delete(group);
      listener();
    }),
    api.onDidMovePanel(listener),
    api.onDidActivePanelChange(listener),
    api.onDidLayoutChange(listener),
    api.onDidLayoutFromJSON(listener),
  ];
  return {
    dispose() {
      subscriptions.forEach((d) => d.dispose());
      for (const list of panels.values()) list.forEach((d) => d.dispose());
      for (const d of groups.values()) d.dispose();
      panels.clear();
      groups.clear();
    },
  };
}

// 마지막으로 쓴 툴 윈도우. dockview api 마다 하나(`toolWindow.last`, F12). 사람이 고른 것만 센다 — 포커스가 그 안에 들었거나
// 툴 윈도우 바 · 열기 액션으로 띄운 것(`showPanel`). 활성 패널 바뀜은 세지 않는다: 툴 윈도우를 숨기면 dockview 가 같은 dock 의
// 다른 패널을 활성으로 만드는데, 그때 F12 는 숨긴 것을 다시 열어야 한다(IntelliJ 와 같다).
const lastByApi = new WeakMap<DockviewApi, string>();

/** 포커스가 툴 윈도우 안으로 들어올 때마다 기억한다(「마지막 툴 윈도우로」). 해제 함수가 든 객체를 돌려준다. */
export function trackLastToolWindow(api: DockviewApi, doc: Document = document) {
  const onFocus = (e: FocusEvent) => {
    const id = (e.target as Element | null)
      ?.closest?.("[data-tool-window]")
      ?.getAttribute("data-tool-window");
    if (id && spec(id) && api.getPanel(id)) lastByApi.set(api, id);
  };
  doc.addEventListener("focusin", onFocus);
  return { dispose: () => doc.removeEventListener("focusin", onFocus) };
}

/** 마지막으로 쓴 툴 윈도우. 없으면 프로젝트 툴 윈도우. */
export function lastToolWindow(api: DockviewApi): string {
  return lastByApi.get(api) ?? PANELS[0]!.id;
}

/** 툴 윈도우 크기 조절 한 번의 폭(px). */
export const RESIZE_STEP = 20;
/** 크기 조절로 줄일 수 있는 가장 작은 크기(px). 더 줄이려면 접는다(숨기기). */
export const RESIZE_MIN = 60;

export type Arrow = "left" | "right" | "up" | "down";

/**
 * 툴 윈도우가 든 dock 을 화살표 쪽으로 늘리거나 줄인다(⌃⌥⇧←→↑↓, 10-ui 「툴 윈도우 · 창」). 화살표가 dock 의 경계를 미는
 * 쪽이면 늘고 반대면 준다 — 왼쪽 dock 은 → 가 늘리고, 오른쪽 dock 은 ← 가, 하단 dock 은 ↑ 가 늘린다. dock 과 엇갈린 화살표
 * (왼쪽 dock 의 ↑ 등)와 가운데로 옮긴 툴 윈도우는 아무것도 하지 않는다. 바꿨으면 `true`.
 */
export function resizeToolWindow(api: DockviewApi, id: string, arrow: Arrow): boolean {
  const panel = api.getPanel(id);
  if (!panel) return false;
  const group = panel.group.api;
  if (group.location.type !== "edge" || group.isCollapsed()) return false;
  const dock = placeOf(api, panel.group.id);
  const grow: Partial<Record<Arrow, number>> =
    dock === "left"
      ? { right: 1, left: -1 }
      : dock === "right"
        ? { left: 1, right: -1 }
        : dock === "bottom"
          ? { up: 1, down: -1 }
          : {};
  const sign = grow[arrow];
  if (sign === undefined) return false;
  if (dock === "bottom")
    group.setSize({ height: Math.max(RESIZE_MIN, group.height + sign * RESIZE_STEP) });
  else group.setSize({ width: Math.max(RESIZE_MIN, group.width + sign * RESIZE_STEP) });
  return true;
}

/** 모든 툴 윈도우 dock 을 접는다(`toolWindow.hideAll`). 패널은 그대로 두므로 다시 열면 그 상태로 돌아온다. */
export function collapseAllDocks(api: DockviewApi) {
  for (const dock of DOCKS) {
    const group = api.getEdgeGroup(dock);
    if (group && !group.isCollapsed()) group.collapse();
  }
}

// 레이아웃 프리셋(10-ui 「S4. 프로젝트 창 (메인)」 의 「프로젝트 창」, ⌃⌥1~2). 프리셋은 dockview 직렬화의 툴 윈도우 dock 부분(`edgeGroups`) 한 벌 — 저장본의
// 그 칸과 같은 꼴이다. 적용은 저장본을 여는 `fromJSON` 이 아니라 지금 패널을 그 자리로 옮기는 것이다: `fromJSON` 은 모든 패널을
// 지웠다 다시 만든다 — 에디터 탭의 뷰(맡긴 선택 · 스크롤도 탭 id 째 잊는다)와 툴 윈도우 내용이 새로 그려지고, 미저장 문서는 옛
// 탭의 React 정리가 새 탭보다 늦어서 남을 뿐이다(문서 모델은 마지막 탭이 놓으면 곧바로 문서를 버린다). 그래서 가운데 grid 의 에디터
// 탭 · 그룹 분할은 건드리지 않고, 툴 윈도우만 dock 으로 옮기거나(가운데 · floating 으로 옮겨 둔 것도) 숨긴 것을 다시 연다. 적용한 결과는 여느 레이아웃 바뀜처럼 `persistLayout` 이 저장본에 쓰고, 다시
// 시작하면 `restoreLayout` 이 그대로 연다.

export type PresetId = "default" | "gitReview" | "db";

/** dock 크기는 창의 이 몫까지만 — 좌우 dock 은 너비의 1/4, 하단 dock 은 높이의 0.45. 작은 창에서도 에디터 영역이 남는다. */
const PRESET_SHARE: Record<Dock, number> = { left: 0.25, right: 0.25, bottom: 0.45 };

function presetDocks(
  active: Record<Dock, string>,
  size: Record<Dock, number>,
  collapsed: readonly Dock[] = [],
): SerializedEdgeGroups {
  return Object.fromEntries(
    DOCKS.map((dock) => [
      dock,
      {
        size: size[dock],
        visible: true,
        collapsed: collapsed.includes(dock),
        group: {
          views: PANELS.filter((p) => p.home === dock).map((p) => p.id),
          activeView: active[dock],
          id: edgeGroupId(dock),
        },
      },
    ]),
  );
}

export const PRESETS: Readonly<Record<PresetId, SerializedEdgeGroups>> = {
  // 각 무리의 첫 툴 윈도우가 보이는 기본 배치.
  default: presetDocks({ left: "project", bottom: "run", right: "notifications" }, DOCK_SIZES),
  // Git 리뷰: 커밋(변경 목록) · Git 로그를 띄우고 로그를 높게, 오른쪽 dock 을 접어 가운데(diff 탭)를 넓게.
  gitReview: presetDocks(
    { left: "commit", bottom: "git", right: "notifications" },
    { ...DOCK_SIZES, bottom: 320 },
    ["right"],
  ),
  // DB(M3-20): 왼쪽에 DB 탐색기를 띄우고 하단 · 오른쪽 dock 을 접어 가운데(SQL 콘솔과 그 안의 결과 — M3-15)를 넓게.
  db: presetDocks({ left: "database", bottom: "run", right: "notifications" }, DOCK_SIZES, [
    "bottom",
    "right",
  ]),
};

/**
 * 도킹 영역 전체의 너비 · 높이. dockview 의 `width` · `height` 는 가운데 grid 의 것이라 dock 을 더한다 — 좌우 dock 은 전체 높이에
 * 걸치고 하단 dock 은 그 사이에 놓인다.
 */
function dockArea(api: DockviewApi): { width: number; height: number } {
  const size = (dock: Dock, side: "width" | "height") => api.getEdgeGroup(dock)?.[side] ?? 0;
  return {
    width: api.width + size("left", "width") + size("right", "width"),
    height: api.height + size("bottom", "height"),
  };
}

/** 프리셋의 dock 크기를 도킹 영역에 맞춘다(`PRESET_SHARE`). 영역 크기를 아직 모르면(그리기 전) 그대로. */
function fitDockSize(area: { width: number; height: number }, dock: Dock, size: number): number {
  const side = dock === "bottom" ? area.height : area.width;
  if (!(side > 0)) return size;
  return Math.max(RESIZE_MIN, Math.min(size, Math.floor(side * PRESET_SHARE[dock])));
}

/**
 * 프리셋 배치를 적용한다(위 주석). 툴 윈도우를 프리셋의 dock · 차례로 옮기고, 숨긴 것은 다시 열고, dock 마다 보이는 툴 윈도우 ·
 * 크기 · 접힘을 맞춘다. 에디터 탭은 그대로다 — 옮기기 · 보이기는 활성 그룹을 바꾸지 않아(`skipSetActive`) 활성 에디터 탭도 남는다.
 * 툴 윈도우가 떠나 빈 가운데 · floating 그룹은 dockview 가 지운다.
 */
export function applyPreset(api: DockviewApi, id: PresetId) {
  const preset = PRESETS[id];
  const hidden = hiddenOf(api);
  // 프리셋은 툴 윈도우를 모두 제자리 dock 으로 되돌린다 — 사람이 옮겨 둔 「마지막 dock」 도 잊는다(사람 판정 2026-12-18, V1-46).
  // 표를 비우는 까닭: 숨기면 숨김(`hidden`)은 흐름이 끝난 뒤에 기록되므로(`trackHiddenPanels`) 그 사이에 툴 윈도우 바가 읽는
  // 「마지막 dock」 이 옛 자리를 가리키지 않게.
  docksOf(api).clear();
  const area = dockArea(api);
  const placed: { dock: Dock; edge: NonNullable<SerializedEdgeGroups[Dock]> }[] = [];
  for (const dock of DOCKS) {
    const edge = preset[dock];
    const views = (edge?.group as SerializedGroupViews | undefined)?.views;
    if (!edge || !Array.isArray(views)) continue;
    const groupApi = ensureDock(api, dock);
    expandDock(groupApi);
    const group = api.groups.find((g) => g.id === groupApi.id);
    if (!group) continue;
    (views as string[]).forEach((panelId, index) => {
      const panel = spec(panelId);
      if (!panel) return;
      const existing = api.getPanel(panelId);
      if (!existing) {
        hidden.delete(panelId);
        api.addPanel({
          id: panel.id,
          title: panel.id,
          component: panel.component,
          position: { referenceGroup: group.id, index },
          inactive: true,
        });
      } else if (existing.group !== group || group.panels.indexOf(existing) !== index) {
        existing.api.moveTo({ group, index, skipSetActive: true });
      }
    });
    const active = api.getPanel(String((edge.group as SerializedGroupViews).activeView));
    if (active?.group === group) group.model.openPanel(active, { skipSetGroupActive: true });
    placed.push({ dock, edge });
  }
  // 크기는 모든 dock 을 편 뒤에 맞추고 접기는 맨 나중이다 — dock 하나를 접거나 펴면 dockview 가 남은 자리를 다른 dock 에도 나눈다.
  for (const { dock, edge } of placed) {
    const size = fitDockSize(area, dock, edge.size);
    api.getEdgeGroup(dock)?.setSize(dock === "bottom" ? { height: size } : { width: size });
  }
  for (const { dock, edge } of placed) if (edge.collapsed) api.getEdgeGroup(dock)?.collapse();
}
