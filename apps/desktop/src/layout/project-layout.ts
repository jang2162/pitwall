// 프로젝트 창의 도킹 레이아웃(docs/design/10-ui.md 「S4. 프로젝트 창 (메인)」): 툴 윈도우 칸(dock) 다섯과 가운데 에디터 영역.
// 에디터 탭은 가운데의 에디터 그룹에 둔다(결정 M1-D1, src/editor/editor-tabs.ts). 툴 윈도우는 아직 대부분 자리만 잡은 빈 패널이다.
//
// 뼈대 — IntelliJ 꼴(10-ui 「S4」 의 그림): 하단 칸은 창 전체 너비이고 좌 · 우는 위/아래 두 칸이다. dockview 의 edge group 은
// 이 꼴이 안 된다(바깥 틀이 [왼쪽 | 가운데 열 | 오른쪽] 으로 고정이고 쪽마다 그룹 하나다) — 그래서 툴 윈도우 칸도 dockview grid
// 의 그룹이다:
//
//   세로[ 가로[ 세로[ leftTop · leftBottom ] | 에디터 영역 | 세로[ rightTop · rightBottom ] ] · bottom ]
//
// 칸 그룹 id 는 `dock-<칸>`, 에디터 영역의 자리 그룹은 `editor-area`(layout/dock-groups.ts). dockview 는 탭이 다 빠진 grid 그룹을
// 지우므로 뼈대 그룹마다 자리 패널(`slot:<칸>` · `slot:editor`, 탭 줄에 보이지 않는다)을 하나씩 둔다. 칸에 툴 윈도우가 없으면 그
// 칸을 숨긴다. 에디터 영역의 자리 패널은 에디터 탭이 하나도 없을 때의 빈 영역 표시를 그린다(project-window.tsx). 에디터를 쪼갠
// 그룹은 그 자리 그룹 곁(가운데 줄 안)에 생긴다 — 에디터 영역 밖으로 나가는 끌기(창 바깥 가장자리 · 칸)는 거절한다(`guardDockDrops`).
//
// 접기는 그 칸을 숨기는 것이다(`setVisible(false)` — 폭 · 높이 0, 분할선도 잡히지 않는다). 한 쪽의 두 칸이 다 보이면 위/아래
// 분할선으로 높이를 나누고, 하나만 보이면 그 칸이 쪽 전체 높이를 쓴다. 둘 다 접히면 그 쪽이 화면에서 사라진다.
// dockview grid 는 그룹을 더하거나 빼거나 창 크기가 바뀌면 크기를 다시 나눈다 — 칸의 폭 · 높이는 이 앱이 기억해(`DockSizes`)
// 다시 맞춘다(`fitDocks`, `trackDockLayout`).
//
// 저장본은 `{ version, layout: dockview.toJSON(), hidden, docks, sizes }` 이다. 읽을 수 없거나(JSON · 버전 · dockview 검사 · 뼈대)
// 이 앱이 모르는 패널이 들어 있으면 버리고 기본 레이아웃으로 연다. 모르는 패널을 그대로 열면 dockview 는 오류 없이 빈 탭을 만든다.
// 버전 1(edge group 의 저장본)은 버리지 않고 새 뼈대로 바꿔 읽는다(`convertV1`) — 왼쪽 · 오른쪽 dock 은 위 칸이 된다.
//
// 저장소는 프로젝트 상태(layout/project-state.ts, `$DATA/projects/<id>/state.json`)의 레이아웃 칸이다 — 프로젝트마다 따로다.
// 에디터 탭은 저장본에서 뺀다(`stripPanels`). 탭은 워크트리마다 따로라(활성 워크트리의 탭 묶음, layout/worktree-session.ts) 레이아웃이
// 되살리면 다른 워크트리의 탭이 열린다. 탭을 빼서 빈 에디터 그룹은 복원한 뒤 지운다. 예전 저장본의 「에디터 영역」 자리
// 패널(`editor`)도 같이 빼고 읽는다.
//
// 툴 윈도우를 닫는 것은 숨기기다(IntelliJ 와 같다, 10-ui 「원칙」 원칙 1). 닫은 툴 윈도우와 닫을 때 있던 자리(`hidden`)를
// 저장본에 함께 두어, 재시작해도 숨은 채로 남고 다시 열면(툴 윈도우 바 · 열기 액션 `toolWindow.<id>`) 그 자리로 돌아온다.
// 모든 툴 윈도우에 툴 윈도우 바 단추와 열기 액션(src/keymap/actions.ts)이 있어 숨긴 것을 되돌릴 길이 늘 있다. 복원할 때
// 저장본에도 `hidden` 에도 없는 툴 윈도우는 제자리(`home`)에 채운다 — 새로 더한 툴 윈도우가 저장본이 있는 사용자에게도 나타나게.
//
// 칸에는 dockview 탭 줄이 없다 — 툴 윈도우를 고르는 자리는 툴 윈도우 바 하나다(10-ui 「S4」 의 「툴 윈도우 머리」, V1-46). 툴 윈도우를
// 다른 곳으로 옮기는 길은 `moveToolWindow` 하나이고(바 단추 끌기 · 머리 ⋮ 메뉴), 바 단추는 그 툴 윈도우가 마지막으로 속했던
// 칸의 묶음에 둔다(`toolWindowDock`). 그 「마지막 칸」 도 저장본(`docks`)에 함께 둔다 — `hidden` 과 같은 꼴이다.
//
// 탭 머리의 이름은 UI 언어를 따른다(layout/strings.ts). 패널은 이름 대신 id 를 달고 만들어지고, `applyPanelTitles` 가 지금
// 언어의 이름을 붙인다 — 저장본에 남은 이름(저장할 때의 언어)도 그것이 덮는다. 언어가 바뀌면 다시 부른다.

import type { DockviewApi, DockviewGroupPanel, SerializedDockview } from "dockview-react";

import { EDITOR_PANEL } from "../editor/editor-tabs";
import {
  DOCK_GROUP_PREFIX,
  EDITOR_AREA_GROUP,
  isDockGroup,
  isEditorGroup,
  isSlotPanel,
  SLOT_COMPONENT,
} from "./dock-groups";

/** 툴 윈도우 칸. 좌 · 우는 위/아래 두 칸, 하단은 한 칸(전체 너비)이다. */
export type Dock = "leftTop" | "leftBottom" | "rightTop" | "rightBottom" | "bottom";

/** 칸이 붙은 쪽. */
export type Side = "left" | "right" | "bottom";

export const DOCKS: readonly Dock[] = [
  "leftTop",
  "leftBottom",
  "bottom",
  "rightTop",
  "rightBottom",
];

const SIDE: Record<Dock, Side> = {
  leftTop: "left",
  leftBottom: "left",
  rightTop: "right",
  rightBottom: "right",
  bottom: "bottom",
};

/** 좌 · 우 쪽의 [위 칸, 아래 칸]. */
const SIDE_CELLS: Record<"left" | "right", readonly [Dock, Dock]> = {
  left: ["leftTop", "leftBottom"],
  right: ["rightTop", "rightBottom"],
};

export function sideOf(dock: Dock): Side {
  return SIDE[dock];
}

export interface PanelSpec {
  /** 이름은 이 id 로 찾는다(layout/strings.ts 의 `toolWindows`). */
  id: string;
  /** 기본 레이아웃에서 놓이는 칸. 닫았다가 툴 윈도우 바로 다시 열 때도 (숨긴 자리를 모르면) 이리로 돌아온다. */
  home: Dock;
  component: PanelComponent;
}

/** 툴 윈도우 내용의 종류. project-window.tsx 의 COMPONENTS 가 이 이름마다 컴포넌트를 둔다(에디터 탭은 `EDITOR_PANEL`). */
export type PanelComponent = "toolWindow";

/** 예전 저장본의 「에디터 영역」 자리 패널. 읽을 때 뺀다(머리 주석). */
const LEGACY_EDITOR_AREA = { id: "editor", component: "editorArea" };

// 10-ui 「S4. 프로젝트 창 (메인)」 의 「구역별 구성」 표의 툴 윈도우. 순서가 기본 레이아웃의 칸 안 차례이고, 각 칸의 첫 패널이 처음에 보인다.
export const PANELS: readonly PanelSpec[] = [
  { id: "project", home: "leftTop", component: "toolWindow" },
  { id: "commit", home: "leftTop", component: "toolWindow" },
  { id: "database", home: "leftTop", component: "toolWindow" },
  { id: "search", home: "leftTop", component: "toolWindow" },
  { id: "structure", home: "leftBottom", component: "toolWindow" },
  { id: "run", home: "bottom", component: "toolWindow" },
  { id: "debug", home: "bottom", component: "toolWindow" },
  { id: "problems", home: "bottom", component: "toolWindow" },
  { id: "terminal", home: "bottom", component: "toolWindow" },
  { id: "git", home: "bottom", component: "toolWindow" },
  { id: "queryResults", home: "bottom", component: "toolWindow" },
  { id: "searchResults", home: "bottom", component: "toolWindow" },
  { id: "notifications", home: "rightTop", component: "toolWindow" },
  { id: "agent", home: "rightTop", component: "toolWindow" },
];

// 저장소 안의 레이아웃 칸 이름. 예전에는 웹뷰 localStorage 의 이 키를 모든 프로젝트 창이 함께 썼다 — 프로젝트 상태가 처음 한 번
// 옮기고 지운다(project-state.ts).
export const LAYOUT_STORAGE_KEY = "pitwall.layout.project";
/**
 * 저장 형식이나 패널 구성이 호환되지 않게 바뀌면 올린다. 2 는 edge group dock 을 grid 뼈대로 바꾼 판이다 — 1 의 저장본은 바꿔
 * 읽고(`convertV1`), 그 밖의 버전은 버리고 기본 레이아웃으로 연다.
 */
export const LAYOUT_VERSION = 2;

export type LayoutStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type RestoreResult = "restored" | "default" | "recovered";

/** 툴 윈도우가 있던 곳: 칸이거나 가운데 에디터 영역. */
export type Place = Dock | "centre";

/** 툴 윈도우를 옮길 수 있는 곳(`moveToolWindow`): 칸 · 가운데 · 떠 있는 창(floating 그룹). */
export type ToolWindowTarget = Place | "floating";

const PLACES: readonly Place[] = [...DOCKS, "centre"];

/** 버전 1 저장본의 자리 이름 → 지금 칸. 한 칸이던 왼쪽 · 오른쪽 dock 은 위 칸으로 읽는다. */
const V1_PLACE: Readonly<Record<string, Place>> = {
  left: "leftTop",
  right: "rightTop",
  bottom: "bottom",
  centre: "centre",
};

// 툴 윈도우 → 마지막으로 속했던 칸. dockview api 마다 하나. 저장본의 `docks` 가 이것이다. 지금 칸에 든 툴 윈도우는 이것이
// 아니라 든 칸을 믿는다(`toolWindowDock`) — 이 표는 칸을 떠난 동안(가운데 · 떠 있는 창 · 숨김)만 쓰인다.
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

function spec(id: string): PanelSpec | undefined {
  return PANELS.find((p) => p.id === id);
}

function isDock(value: unknown): value is Dock {
  return DOCKS.includes(value as Dock);
}

/** 칸의 그룹 id. */
export function dockGroupId(dock: Dock): string {
  return `${DOCK_GROUP_PREFIX}${dock}`;
}

function slotId(cell: Dock | "editor"): string {
  return `slot:${cell}`;
}

/** 칸의 그룹. 뼈대가 없으면(기본 레이아웃을 열기 전) `undefined`. */
export function dockGroup(api: DockviewApi, dock: Dock): DockviewGroupPanel | undefined {
  return groupById(api, dockGroupId(dock));
}

function editorArea(api: DockviewApi): DockviewGroupPanel | undefined {
  return groupById(api, EDITOR_AREA_GROUP);
}

function groupById(api: DockviewApi, id: string): DockviewGroupPanel | undefined {
  return api.groups.find((g) => g.id === id);
}

/** 그룹 안의 툴 윈도우(자리 패널 빼고). */
function toolPanels(group: DockviewGroupPanel) {
  return group.panels.filter((p) => !isSlotPanel(p));
}

/** 칸이 지금 화면에 있는가(접히지 않았다). */
export function isDockOpen(api: DockviewApi, dock: Dock): boolean {
  return dockGroup(api, dock)?.api.isVisible ?? false;
}

// ---- 칸 크기 -----------------------------------------------------------------------------------------------------------------

/**
 * 칸의 크기(px). 좌 · 우는 쪽의 폭과, 두 칸이 다 보일 때 위 칸의 높이(`leftTop` · `rightTop`, 모르면 반씩). 하단은 높이.
 * 칸을 숨겼다 펴거나 에디터를 쪼개거나 창 크기가 바뀌어도 이 값으로 다시 맞춘다(`fitDocks`).
 */
export interface DockSizes {
  left: number;
  right: number;
  bottom: number;
  leftTop?: number;
  rightTop?: number;
}

const DOCK_SIZES: Readonly<DockSizes> = { left: 260, right: 260, bottom: 200 };

const sizesByApi = new WeakMap<DockviewApi, DockSizes>();

function sizesOf(api: DockviewApi): DockSizes {
  let sizes = sizesByApi.get(api);
  if (!sizes) {
    sizes = { ...DOCK_SIZES };
    sizesByApi.set(api, sizes);
  }
  return sizes;
}

/** 지금 칸 크기(저장본의 `sizes`). */
export function dockSizes(api: DockviewApi): Readonly<DockSizes> {
  return sizesOf(api);
}

/** dockview 가 크기를 나누는 중(최대화 등)이 아니고 그려진 적이 있는가 — 아니면 칸 크기를 재지도 맞추지도 않는다. */
function canMeasure(api: DockviewApi): boolean {
  return api.width > 0 && api.height > 0 && !api.hasMaximizedGroup();
}

/** 보이는 칸의 지금 크기를 기억한다. */
function rememberSizes(api: DockviewApi) {
  if (!canMeasure(api)) return;
  const sizes = sizesOf(api);
  for (const side of ["left", "right"] as const) {
    const [top, bottom] = SIDE_CELLS[side].map((d) => dockGroup(api, d));
    const shown = [top, bottom].filter((g) => g?.api.isVisible);
    if (shown[0] && shown[0].width > 0) sizes[side] = shown[0].width;
    if (shown.length === 2 && top!.height > 0) sizes[`${side}Top`] = top!.height;
  }
  const bottom = dockGroup(api, "bottom");
  if (bottom?.api.isVisible && bottom.height > 0) sizes.bottom = bottom.height;
}

const fitting = new WeakSet<DockviewApi>();
// 마지막으로 맞춘 뒤의 grid 꼴(그룹 · 보임 · 창 크기). 이것이 바뀐 레이아웃 바뀜은 dockview 가 크기를 다시 나눈 것이다.
const shapeByApi = new WeakMap<DockviewApi, string>();

function shapeOf(api: DockviewApi): string {
  return `${api.width}x${api.height}|${api.groups
    .filter((g) => g.api.location.type === "grid")
    .map((g) => `${g.id}:${g.api.isVisible ? 1 : 0}`)
    .join(",")}`;
}

/** 보이는 칸을 기억한 크기로 맞춘다. */
export function fitDocks(api: DockviewApi) {
  if (!canMeasure(api) || fitting.has(api)) return;
  fitting.add(api);
  try {
    const sizes = sizesOf(api);
    const bottom = dockGroup(api, "bottom");
    if (bottom?.api.isVisible) bottom.api.setSize({ height: sizes.bottom });
    for (const side of ["left", "right"] as const) {
      const [top, low] = SIDE_CELLS[side].map((d) => dockGroup(api, d));
      const shown = [top, low].filter((g) => g?.api.isVisible);
      if (shown[0]) shown[0].api.setSize({ width: sizes[side] });
      if (shown.length === 2) {
        const height = sizes[`${side}Top`] ?? Math.floor((top!.height + low!.height) / 2);
        top!.api.setSize({ height });
        sizes[`${side}Top`] = top!.height;
      }
    }
  } finally {
    fitting.delete(api);
    shapeByApi.set(api, shapeOf(api));
  }
}

/**
 * 칸 크기를 지킨다. 사람이 분할선을 끌어 바꾼 크기는 기억하고(`rememberSizes`), dockview 가 grid 꼴이 바뀌어(그룹 더하기 · 빼기 ·
 * 칸 보임 · 창 크기) 다시 나눈 크기는 기억한 값으로 되돌린다(`fitDocks`). 칸에 툴 윈도우가 없으면 숨긴다(`syncDocks`).
 * 프로젝트 창이 dockview 를 열 때 한 번 건다. 해제 함수가 든 객체를 돌려준다.
 */
export function trackDockLayout(api: DockviewApi) {
  shapeByApi.set(api, shapeOf(api));
  const sync = () => {
    if (fitting.has(api) || !canMeasure(api)) return;
    const now = shapeOf(api);
    if (now === shapeByApi.get(api)) rememberSizes(api);
    else fitDocks(api);
  };
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      syncDocks(api);
      sync();
    });
  };
  // 창 크기가 바뀌거나(`api.layout`) 그룹 크기를 api 로 바꾸면 onDidLayoutChange 가 오지 않는다(dockview 8.5) — grid 그룹의
  // 크기 바뀜도 듣는다. dockview 가 크기를 나누는 흐름 안에서 다시 맞추지 않게 맞추기는 흐름이 끝난 뒤로 미룬다(`later`).
  const sized = new Map<string, { dispose(): void }>();
  const watchGroup = (group: DockviewApi["groups"][number]) => {
    if (group.api.location.type !== "grid" || sized.has(group.id)) return;
    sized.set(
      group.id,
      group.api.onDidDimensionsChange(() => {
        if (fitting.has(api)) return;
        if (shapeOf(api) === shapeByApi.get(api)) rememberSizes(api);
        else later();
      }),
    );
  };
  api.groups.forEach(watchGroup);
  const subscriptions = [
    api.onDidLayoutChange(sync),
    api.onDidAddGroup((group) => {
      watchGroup(group);
      later();
    }),
    api.onDidRemoveGroup((group) => {
      sized.get(group.id)?.dispose();
      sized.delete(group.id);
      later();
    }),
    api.onDidAddPanel(later),
    api.onDidRemovePanel(later),
    api.onDidMovePanel(later),
    api.onDidLayoutFromJSON(() => {
      api.groups.forEach(watchGroup);
      later();
    }),
  ];
  return {
    dispose: () => {
      subscriptions.forEach((s) => s.dispose());
      for (const listener of sized.values()) listener.dispose();
    },
  };
}

// ---- 뼈대 ----------------------------------------------------------------------------------------------------------------------

type GridNode = SerializedDockview["grid"]["root"];

interface CellContent {
  views: string[];
  active?: string;
  visible: boolean;
}

function leaf(id: string, content: CellContent, size: number, hideHeader: boolean): GridNode {
  return {
    type: "leaf",
    data: {
      id,
      views: content.views,
      activeView: content.active ?? content.views[0],
      ...(hideHeader && { hideHeader: true }),
    },
    size,
    ...(!content.visible && { visible: false }),
  } as GridNode;
}

/**
 * 뼈대의 dockview 직렬화. 칸마다 자리 패널을 맨 앞에 두고 그 뒤에 `cells` 의 툴 윈도우를 둔다. `panels` 는 툴 윈도우의
 * 직렬화(없는 것은 기본으로 만든다). `openLayout` 으로 연다.
 */
function skeletonJSON(
  api: DockviewApi,
  cells: Partial<Record<Dock | "editor", Partial<CellContent>>>,
  panels: SerializedDockview["panels"] = {},
  floatingGroups?: SerializedDockview["floatingGroups"],
): SerializedDockview {
  const width = api.width > 0 ? api.width : 1000;
  const height = api.height > 0 ? api.height : 700;
  const out: SerializedDockview["panels"] = {};
  const content = (cell: Dock | "editor"): CellContent => {
    const given = cells[cell] ?? {};
    const tools = (given.views ?? []).filter((id) => spec(id));
    const slot = slotId(cell);
    out[slot] = {
      id: slot,
      contentComponent: SLOT_COMPONENT,
      tabComponent: SLOT_COMPONENT,
      title: "",
    };
    for (const id of tools)
      out[id] = panels[id] ?? { id, contentComponent: spec(id)!.component, title: id };
    const active =
      given.active !== undefined && tools.includes(given.active) ? given.active : tools[0];
    return {
      views: [slot, ...tools],
      active: active ?? slot,
      // 툴 윈도우가 없는 칸은 숨긴다. 에디터 영역은 늘 보인다.
      visible: cell === "editor" || (tools.length > 0 && given.visible !== false),
    };
  };
  // 크기는 비워 둔다(0) — 여는 길(`openLayout`)이 고르게 나누고, 연 뒤 `fitDocks` 가 칸 크기를 맞춘다.
  const column = (side: "left" | "right") => ({
    type: "branch" as const,
    data: SIDE_CELLS[side].map((d) => leaf(dockGroupId(d), content(d), 0, true)),
    size: 0,
  });
  const editor = content("editor");
  const root = {
    type: "branch",
    data: [
      {
        type: "branch",
        data: [
          column("left"),
          leaf(EDITOR_AREA_GROUP, editor, 0, editor.views.length === 1),
          column("right"),
        ],
        size: 0,
      },
      leaf(dockGroupId("bottom"), content("bottom"), 0, true),
    ],
    size: 0,
  } as GridNode;
  return {
    grid: {
      root,
      width,
      height,
      orientation: "VERTICAL" as SerializedDockview["grid"]["orientation"],
    },
    panels: { ...out, ...Object.fromEntries(floatingPanels(floatingGroups, panels)) },
    ...(floatingGroups && floatingGroups.length > 0 && { floatingGroups }),
  };
}

/** 떠 있는 창에 든 툴 윈도우의 직렬화(`skeletonJSON` 이 그대로 옮긴다). */
function floatingPanels(
  floating: SerializedDockview["floatingGroups"],
  panels: SerializedDockview["panels"],
): [string, SerializedDockview["panels"][string]][] {
  const out: [string, SerializedDockview["panels"][string]][] = [];
  for (const f of floating ?? []) {
    const views = (f.data as SerializedGroupViews | undefined)?.views;
    if (!Array.isArray(views)) continue;
    for (const id of views as string[]) {
      const known = spec(id);
      if (known) out.push([id, panels[id] ?? { id, contentComponent: known.component, title: id }]);
    }
  }
  return out;
}

/**
 * 직렬화를 연다. ⚠ dockview 8.5 의 `fromJSON` 은 자식이 모두 숨은 가지(접힌 쪽의 두 칸)가 든 grid 를 읽으면 그 가지를 보이는 것으로
 * 셈해 크기를 엉뚱하게 나눈다(하단 칸이 창 높이 대부분을 먹는다 — 연 뒤의 `setSize` 도 듣지 않는다). 그래서 모든 잎을 보이게 하고
 * 크기를 고르게 나눈 꼴로 연 뒤, 숨었던 그룹을 api 로 숨긴다(런타임의 `setVisible` 은 바르게 나눈다). 칸 크기는 연 뒤
 * `fitDocks` 가 기억한 값으로 맞춘다. `layout` 을 고친다.
 */
function openLayout(api: DockviewApi, layout: SerializedDockview) {
  const hidden: string[] = [];
  const walk = (node: GridNode, size: number, cross: number) => {
    node.size = size;
    const n = node as { type: string; data: unknown; visible?: boolean };
    if (n.type === "leaf") {
      if (n.visible === false) hidden.push((n.data as { id: string }).id);
      delete n.visible;
      return;
    }
    const children = n.data as GridNode[];
    for (const child of children) walk(child, cross / children.length, size);
  };
  const { grid } = layout;
  if (grid?.root) {
    const vertical = String(grid.orientation) === "VERTICAL";
    walk(grid.root, vertical ? grid.width : grid.height, vertical ? grid.height : grid.width);
  }
  api.fromJSON(layout);
  for (const id of hidden) groupById(api, id)?.api.setVisible(false);
}

/** 뼈대(에디터 영역 · 칸 다섯, 그룹마다 자리 패널)가 다 있는가. */
function hasSkeleton(api: DockviewApi): boolean {
  const ok = (groupId: string, slot: string) =>
    groupById(api, groupId)?.panels.some((p) => p.id === slot) ?? false;
  return (
    ok(EDITOR_AREA_GROUP, slotId("editor")) && DOCKS.every((d) => ok(dockGroupId(d), slotId(d)))
  );
}

/**
 * 칸의 그룹마다 dockview 탭 머리를 감춘다 — 툴 윈도우를 고르는 자리는 툴 윈도우 바 하나다(10-ui 「S4. 프로젝트 창 (메인)」 의
 * 「툴 윈도우 머리」, V1-46). 에디터 영역의 자리 그룹은 탭이 자리 패널뿐일 때만 감춘다 — 빈 영역 표시가 탭 줄 없이 가운데를 채운다.
 * 떠 있는 창(floating 그룹)의 탭 줄은 창을 옮기는 손잡이라 둔다. 툴 윈도우가 있는데 접힌 칸의 그룹 요소에는
 * `data-dock-collapsed` 를 단다 — 접힘을 DOM 으로 보는 자리다(시험 · 스타일). 툴 윈도우가 없어 숨은 칸은 접힌 것이 아니다.
 */
function applyDockChrome(api: DockviewApi) {
  for (const dock of DOCKS) {
    const group = dockGroup(api, dock);
    if (!group) continue;
    if (!group.model.header.hidden) group.model.header.hidden = true;
    const folded = !group.api.isVisible && toolPanels(group).length > 0;
    if (group.element.hasAttribute("data-dock-collapsed") !== folded)
      group.element.toggleAttribute("data-dock-collapsed", folded);
  }
  const area = editorArea(api);
  if (area) {
    const empty = toolPanels(area).length === 0;
    if (area.model.header.hidden !== empty) area.model.header.hidden = empty;
  }
}

/**
 * 칸과 에디터 영역을 그 안의 패널에 맞춘다: 툴 윈도우가 없는 칸은 숨기고, 툴 윈도우가 있는데 자리 패널이 앞이면 첫 툴 윈도우를
 * 앞에 띄운다. 에디터 영역의 자리 그룹은 비었고(자리 패널뿐) 다른 에디터 그룹이 보이면 숨긴다 — 쪼갠 쪽에 탭이 다 옮겨 갔을 때
 * 빈 칸이 남지 않게. 다른 에디터 그룹이 없으면 늘 보인다(빈 영역 표시).
 */
export function syncDocks(api: DockviewApi) {
  for (const dock of DOCKS) {
    const group = dockGroup(api, dock);
    if (!group) continue;
    const tools = toolPanels(group);
    if (tools.length === 0) {
      if (group.api.isVisible) group.api.setVisible(false);
    } else if (isSlotPanel(group.activePanel)) {
      group.model.openPanel(tools[0]!, { skipSetGroupActive: true });
    }
  }
  const area = editorArea(api);
  if (area) {
    const empty = toolPanels(area).length === 0;
    const others = api.groups.some((g) => g !== area && isEditorGroup(g) && g.api.isVisible);
    const visible = !empty || !others;
    if (area.api.isVisible !== visible) area.api.setVisible(visible);
    if (!empty && isSlotPanel(area.activePanel))
      area.model.openPanel(toolPanels(area)[0]!, { skipSetGroupActive: true });
  }
  applyDockChrome(api);
}

/** 칸을 편다. 툴 윈도우가 없는 칸은 펴지 않는다. 자리 패널이 앞이면 첫 툴 윈도우를 띄운다. */
export function expandDock(api: DockviewApi, dock: Dock) {
  const group = dockGroup(api, dock);
  if (!group) return;
  const tools = toolPanels(group);
  if (tools.length === 0) return;
  if (isSlotPanel(group.activePanel))
    group.model.openPanel(tools[0]!, { skipSetGroupActive: true });
  if (group.api.isVisible) return;
  rememberSizes(api);
  group.api.setVisible(true);
  fitDocks(api);
  applyDockChrome(api);
}

/** 칸을 접는다(숨긴다). 그 안의 툴 윈도우는 그대로다. */
export function collapseDock(api: DockviewApi, dock: Dock) {
  const group = dockGroup(api, dock);
  if (!group?.api.isVisible) return;
  rememberSizes(api);
  group.api.setVisible(false);
  fitDocks(api);
  applyDockChrome(api);
}

// 에디터 탭 · 가운데로 옮긴 툴 윈도우가 들어갈 그룹: 보이는 첫 에디터 그룹, 없으면 에디터 영역의 자리 그룹. 위치 없이 더한
// 패널은 활성 그룹(칸일 수 있다)으로 가므로 늘 그룹을 집어 준다.
function centreGroup(api: DockviewApi): DockviewGroupPanel {
  return (
    api.groups.find((g) => isEditorGroup(g) && g.api.isVisible) ??
    editorArea(api) ??
    api.groups.find(isEditorGroup) ??
    api.addGroup()
  );
}

function placeOf(groupId: string): Place {
  return DOCKS.find((d) => dockGroupId(d) === groupId) ?? "centre";
}

function addPanel(
  api: DockviewApi,
  panel: PanelSpec,
  inactive: boolean,
  place: Place = panel.home,
) {
  const group = place === "centre" ? centreGroup(api) : (dockGroup(api, place) ?? centreGroup(api));
  const added = api.addPanel({
    id: panel.id,
    // 이름은 `applyPanelTitles` 가 붙인다.
    title: panel.id,
    component: panel.component,
    position: { referenceGroup: group.id },
    inactive,
  });
  if (place !== "centre") expandDock(api, place);
  syncDocks(api);
  return added;
}

/** 처음 여는 프로젝트 · 저장본을 버린 창의 레이아웃. `⌃⌥1`(기본 프리셋)과 같은 배치다. */
export function buildDefaultLayout(api: DockviewApi) {
  api.clear();
  hiddenOf(api).clear();
  sizesByApi.delete(api);
  openLayout(api, skeletonJSON(api, {}));
  applyDockChrome(api);
  applyPreset(api, "default");
}

/** 저장본의 `hidden`. 모르는 툴 윈도우 · 자리는 빼고 읽는다 — 이것 때문에 레이아웃 전체를 버리지 않는다. */
function readHidden(saved: unknown, v1: boolean): Map<string, Place> {
  const out = new Map<string, Place>();
  const hidden = (saved as { hidden?: unknown }).hidden;
  if (typeof hidden !== "object" || hidden === null) return out;
  for (const [id, raw] of Object.entries(hidden)) {
    const place = v1 ? V1_PLACE[raw as string] : (raw as Place);
    if (spec(id) && place !== undefined && PLACES.includes(place)) out.set(id, place);
  }
  return out;
}

/** 저장본의 `docks`(`readHidden` 과 같은 꼴). 모르는 툴 윈도우 · 칸은 빼고 읽는다. */
function readDocks(saved: unknown, v1: boolean): Map<string, Dock> {
  const out = new Map<string, Dock>();
  const docks = (saved as { docks?: unknown }).docks;
  if (typeof docks !== "object" || docks === null) return out;
  for (const [id, raw] of Object.entries(docks)) {
    const dock = v1 ? V1_PLACE[raw as string] : raw;
    if (spec(id) && isDock(dock)) out.set(id, dock);
  }
  return out;
}

/** 저장본의 `sizes`. 숫자가 아닌 칸은 기본값이다. */
function readSizes(saved: unknown): DockSizes {
  const raw = (saved as { sizes?: unknown }).sizes;
  const out: DockSizes = { ...DOCK_SIZES };
  if (typeof raw !== "object" || raw === null) return out;
  for (const key of ["left", "right", "bottom", "leftTop", "rightTop"] as const) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) out[key] = value;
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

/** 탭이 없는 grid · floating 그룹을 지운다. 뼈대 그룹은 자리 패널이 있어 비지 않는다. */
function removeEmptyGroups(api: DockviewApi) {
  const empty = api.groups.filter((g) => g.panels.length === 0);
  for (const group of empty) api.removeGroup(group);
}

/** grid 잎의 탭 목록을 차례로 모은다. */
function gridLeaves(node: unknown, out: SerializedGroupViews[] = []): SerializedGroupViews[] {
  const n = node as { type?: unknown; data?: unknown } | null;
  if (n?.type === "leaf") out.push(n.data as SerializedGroupViews);
  else if (n?.type === "branch" && Array.isArray(n.data)) n.data.forEach((c) => gridLeaves(c, out));
  return out;
}

/**
 * 버전 1(edge group dock)의 저장본을 새 뼈대의 직렬화로 바꾼다. 왼쪽 · 오른쪽 dock 은 위 칸, 하단 dock 은 하단 칸으로 — 탭
 * 차례 · 보이던 것 · 접힘을 그대로 옮기고, 크기는 `sizes` 로 돌려준다. 가운데 grid 에 옮겨 두었던 툴 윈도우는 에디터 영역으로,
 * 떠 있는 창은 그대로 옮긴다(에디터 탭은 이미 뺐다).
 */
function convertV1(layout: SerializedDockview, api: DockviewApi) {
  const cells: Partial<Record<Dock | "editor", Partial<CellContent>>> = {};
  const sizes: DockSizes = { ...DOCK_SIZES };
  for (const [edge, entry] of Object.entries(layout.edgeGroups ?? {})) {
    const dock = V1_PLACE[edge];
    if (!entry || !isDock(dock)) continue;
    const group = entry.group as SerializedGroupViews | undefined;
    const views = Array.isArray(group?.views) ? (group.views as string[]) : [];
    cells[dock] = {
      views,
      active: typeof group?.activeView === "string" ? group.activeView : undefined,
      visible: entry.visible !== false && !entry.collapsed,
    };
    if (typeof entry.size === "number" && entry.size > 0) sizes[SIDE[dock]] = entry.size;
  }
  const centre = gridLeaves(layout.grid?.root).flatMap((g) =>
    Array.isArray(g.views) ? (g.views as string[]) : [],
  );
  cells.editor = { views: centre };
  return {
    layout: skeletonJSON(api, cells, layout.panels, layout.floatingGroups),
    sizes,
  };
}

interface SavedLayout {
  layout: SerializedDockview;
  hidden: Map<string, Place>;
  docks: Map<string, Dock>;
  /** 버전 1 의 저장본은 뼈대로 바꿀 때 크기를 함께 낸다. 버전 2 는 저장본의 `sizes`. */
  sizes: DockSizes | undefined;
  v1: boolean;
}

/** 저장본이 이 앱이 열 수 있는 것인지. 형식 검사는 dockview 의 `fromJSON` 이 한다 — 여기서는 버전과 패널만 본다. */
function readSaved(raw: string): SavedLayout | undefined {
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof saved !== "object" || saved === null) return undefined;
  const { version, layout } = saved as { version?: unknown; layout?: unknown };
  if (
    (version !== LAYOUT_VERSION && version !== 1) ||
    typeof layout !== "object" ||
    layout === null
  )
    return undefined;
  const v1 = version === 1;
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
    if (!v1 && component === SLOT_COMPONENT && isSlotPanel({ id })) continue;
    const known = spec(id);
    if (!known || component !== known.component) return undefined;
    // 탭 종류는 저장본이 아니라 이 앱의 패널 정의를 따른다 — 툴 윈도우는 dockview 기본 탭이다.
    delete (panel as { tabComponent?: string }).tabComponent;
  }
  stripPanels(layout as SerializedDockview, drop);
  return {
    layout: layout as SerializedDockview,
    hidden: readHidden(saved, v1),
    docks: readDocks(saved, v1),
    sizes: v1 ? undefined : readSizes(saved),
    v1,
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
      let layout = saved.layout;
      let sizes = saved.sizes;
      if (saved.v1) ({ layout, sizes } = convertV1(layout, api));
      openLayout(api, layout);
      if (!hasSkeleton(api)) throw new Error("저장본에 뼈대가 없다");
      sizesByApi.set(api, { ...DOCK_SIZES, ...sizes });
      removeEmptyGroups(api);
      const hidden = hiddenOf(api);
      hidden.clear();
      // 저장본에 있는 패널이 `hidden` 에도 있으면(손으로 고친 저장본 등) 보이는 쪽을 믿는다.
      for (const [id, place] of saved.hidden) if (!api.getPanel(id)) hidden.set(id, place);
      // `docks` 가 없는 예전 저장본은 비어 있다 — `toolWindowDock` 이 지금 든 칸 · 숨긴 자리 · `home` 으로 채운다.
      const docks = docksOf(api);
      docks.clear();
      for (const [id, dock] of saved.docks) docks.set(id, dock);
      // 지금 칸에 든 것은 그 칸이 「마지막 칸」 이다 — 숨기는 사이(`applyPreset` 주석)에도 단추가 제 묶음에 남게.
      for (const panel of PANELS) {
        const place = toolWindowPlace(api, panel.id);
        if (isDock(place)) docks.set(panel.id, place);
      }
      syncDocks(api);
      fillMissingPanels(api);
      fitDocks(api);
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
    rememberSizes(api);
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
        sizes: sizesOf(api),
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
  // dockview 의 onDidLayoutChange 는 grid 그룹의 보임(칸 접기 · 펴기 — `setVisible`)이 바뀌어도 오지 않는다(dockview 8.5) —
  // 그 group 의 이벤트로 듣는다.
  const watched = new Map<string, { dispose(): void }>();
  const watchGroup = (group: DockviewApi["groups"][number]) => {
    if (group.api.location.type !== "grid" || watched.has(group.id)) return;
    watched.set(group.id, group.api.onDidVisibilityChange(schedule));
  };
  api.groups.forEach(watchGroup);
  const added = api.onDidAddGroup(watchGroup);
  const removed = api.onDidRemoveGroup((group) => {
    watched.get(group.id)?.dispose();
    watched.delete(group.id);
  });
  win.addEventListener("pagehide", flush);
  return {
    flush,
    dispose() {
      flush();
      changed.dispose();
      added.dispose();
      removed.dispose();
      for (const listener of watched.values()) listener.dispose();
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
      place = placeOf(panel.group.id);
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
    const place = placeOf(existing.group.id);
    if (isDock(place)) expandDock(api, place);
    return;
  }
  const panel = spec(id);
  if (!panel) return;
  const place = hiddenOf(api).get(id);
  hiddenOf(api).delete(id);
  addPanel(api, panel, false, place).api.setActive();
}

/**
 * 툴 윈도우 열기 액션(⌘1 등). IntelliJ 처럼, 이미 활성인 툴 윈도우면 그 칸을 접어 감추고(상태는 그대로), 아니면 띄운다.
 * 가운데로 옮겨 둔 툴 윈도우는 접을 칸이 없어 늘 띄우기만 한다.
 */
export function toggleToolWindow(api: DockviewApi, id: string) {
  const existing = api.getPanel(id);
  if (existing && api.activePanel?.id === id) {
    const place = placeOf(existing.group.id);
    if (isDock(place) && isDockOpen(api, place)) {
      collapseDock(api, place);
      return;
    }
  }
  showPanel(api, id);
}

/**
 * 툴 윈도우가 지금 화면에 보이는가 — 툴 윈도우 바의 열림 표시(10-ui 「S4. 프로젝트 창 (메인)」, V1-41). 그 그룹의 앞 탭이고, 칸이면
 * 펴져 있어야 한다(숨긴 grid 그룹의 패널은 dockview 가 안 보임으로 둔다). 숨긴(닫은) 것 · 뒤 탭 · 접힌 칸의 것은 아니다. 가운데 ·
 * floating 으로 옮긴 것은 그 그룹의 앞 탭이면 보인다.
 */
export function isToolWindowOpen(api: DockviewApi, id: string): boolean {
  const panel = api.getPanel(id);
  if (!panel || !spec(id)) return false;
  return panel.api.isVisible && panel.group.api.isVisible;
}

/**
 * 툴 윈도우 바 단추(10-ui 「공통」 의 「툴 윈도우 아이콘 클릭 — 열기/닫기 토글」, V1-41). 화면에 보이면(`isToolWindowOpen`) 감추고, 아니면
 * 띄운다(`showPanel`). 감추기는 칸의 것이면 그 칸을 접는다. 가운데 · floating 으로 옮긴 것은 접을 칸이 없어 ✕ 와 같이
 * 숨긴다(`trackHiddenPanels` 가 있던 곳을 기억해, 다시 누르면 `showPanel` 이 그리로 연다). 열기 액션(`toggleToolWindow`)과 달리
 * 포커스가 든 패널인지는 보지 않는다 — 포커스가 에디터에 있어도 보이는 창의 단추는 감춘다.
 */
export function toggleFromToolWindowBar(api: DockviewApi, id: string) {
  const panel = api.getPanel(id);
  if (panel && isToolWindowOpen(api, id)) {
    const place = placeOf(panel.group.id);
    if (isDock(place)) collapseDock(api, place);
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
  return placeOf(panel.group.id);
}

/**
 * 툴 윈도우 바에서 이 툴 윈도우의 단추가 놓이는 묶음(10-ui 「S4. 프로젝트 창 (메인)」 의 「왼쪽 툴 윈도우 바」). 지금 칸에 있으면 그 칸, 아니면(가운데 ·
 * 떠 있는 창 · 숨김) 마지막으로 속했던 칸 — 칸에서 숨겼으면 그 칸, 그 밖에는 기억한 것(`docks`), 그것도 없으면 `home`.
 */
export function toolWindowDock(api: DockviewApi, id: string): Dock {
  const place = toolWindowPlace(api, id);
  if (isDock(place)) return place;
  const hidden = hiddenOf(api).get(id);
  if (place === undefined && isDock(hidden)) return hidden;
  return docksOf(api).get(id) ?? spec(id)?.home ?? "leftTop";
}

/** 떠 있는 창으로 옮길 때의 첫 크기(px). 가운데 영역의 한가운데에 놓는다. */
const FLOATING_SIZE = { width: 480, height: 320 };

/**
 * 툴 윈도우를 `to` 로 옮기고 보이게 · 앞에 띄운다 — 툴 윈도우 바 단추 끌기와 머리 ⋮ 「옮기기」 가 이것을 부른다(10-ui 「S4. 프로젝트 창 (메인)」
 * 「툴 윈도우 머리」, V1-46). 칸으로 옮기면 그 칸이 접혀 있었어도 편다. 이미 `to` 에 있으면 띄우기만 한다. 숨긴 것이면 숨김을
 * 풀고 `to` 에 연다. 보이던 툴 윈도우가 칸을 떠났으면 그 칸에 다른 툴 윈도우가 남아 있어도 접는다(IntelliJ 꼴 — 탭 줄이 없어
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
  // 칸을 떠나기 전에 그 칸을 「마지막 칸」 으로 둔다 — 가운데 · 떠 있는 창에 있는 동안 바 단추가 그 묶음에 남는다.
  // 아래 「들 때」 기록(`docks.set(id, to)`)과 서로 겹친다 — 하나만 걷으면 시험이 통과한다(둘 다 걷어야 실패).
  // 칸에 드는 길이 이 함수 · 복원 · 프리셋(`home`)뿐이라 지금은 어느 하나로 충분하다. 둘 다 두는 것은 그 길이 늘 때를 위해서다.
  if (isDock(from)) docks.set(id, from);
  let existing = api.getPanel(id);
  if (!existing) {
    hiddenOf(api).delete(id);
    existing = addPanel(api, panel, false, to === "floating" ? "centre" : to);
  } else if (to !== "floating") {
    const group = to === "centre" ? centreGroup(api) : dockGroup(api, to);
    if (group) existing.api.moveTo({ group });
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
  if (isDock(to)) expandDock(api, to);
  if (wasOpen && isDock(from)) collapseDock(api, from);
  syncDocks(api);
}

/**
 * dockview 끌기를 이 그룹에 놓아도 되는가. 칸은 접혔든 펼쳤든 안 된다 — 에디터 탭이면 탭 줄도 바 단추도 없는 칸에
 * 갇히고, 툴 윈도우는 바 단추 끌기 · 머리 ⋮ 로만 칸에 든다(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, V1-46). 가운데 · 떠 있는 창은 된다.
 */
export function acceptsDrop(group: { id: string } | undefined): boolean {
  return !isDockGroup(group);
}

/**
 * dockview 끌기를 거절한다 — 칸 안으로 떨어뜨리는 것과, 창 바깥 가장자리(`kind: "edge"` — 놓으면 뼈대 밖에 그룹이 생긴다)에
 * 놓는 것. 놓을 자리 표시를 띄우지 않고(`onWillShowOverlay`), 그래도 놓이면 막는다(`onWillDrop`). 가운데 · 떠 있는 창 안의
 * 끌기(쪼개기 포함)는 그대로다. 프로젝트 창이 dockview 를 열 때 한 번 건다.
 */
export function guardDockDrops(api: DockviewApi) {
  const overlay = api.onWillShowOverlay((event) => {
    if (event.kind === "edge" || !acceptsDrop(event.group)) event.preventDefault();
  });
  const drop = api.onWillDrop((event) => {
    if (event.kind === "edge" || !acceptsDrop(event.group)) event.preventDefault();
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
 * 칸 보임에 오지 않고(`persistLayout` 주석) 그룹 안의 앞 탭 바뀜도 다 오지 않아, 패널마다의 보임 · 그룹 옮김과 그룹마다의
 * 보임을 따로 듣는다. 해제 함수가 든 객체를 돌려준다.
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
    if (groups.has(group)) return;
    groups.set(group, group.api.onDidVisibilityChange(listener));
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
// 툴 윈도우 바 · 열기 액션으로 띄운 것(`showPanel`). 활성 패널 바뀜은 세지 않는다: 툴 윈도우를 숨기면 dockview 가 같은 칸의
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
 * 툴 윈도우가 든 칸을 화살표 쪽으로 늘리거나 줄인다(⌃⌥⇧←→↑↓, 10-ui 「툴 윈도우 · 창」). 화살표가 칸의 경계를 미는 쪽이면 늘고
 * 반대면 준다 — 왼쪽 칸은 → 가 늘리고, 오른쪽 칸은 ← 가, 하단 칸은 ↑ 가 늘린다. 한 쪽의 두 칸이 다 보이면 ↑↓ 가 그 사이
 * 분할선을 민다(위 칸은 ↓ 가, 아래 칸은 ↑ 가 늘린다). 칸과 엇갈린 화살표(하단 칸의 ← 등, 혼자 보이는 좌 · 우 칸의 ↑↓)와 가운데로
 * 옮긴 툴 윈도우는 아무것도 하지 않는다. 바꿨으면 `true`.
 */
export function resizeToolWindow(api: DockviewApi, id: string, arrow: Arrow): boolean {
  const panel = api.getPanel(id);
  if (!panel) return false;
  const dock = placeOf(panel.group.id);
  if (!isDock(dock) || !isDockOpen(api, dock)) return false;
  const group = panel.group.api;
  const side = SIDE[dock];
  const grow: Partial<Record<Arrow, number>> =
    side === "left"
      ? { right: 1, left: -1 }
      : side === "right"
        ? { left: 1, right: -1 }
        : { up: 1, down: -1 };
  if (side !== "bottom" && SIDE_CELLS[side].every((d) => isDockOpen(api, d))) {
    const top = SIDE_CELLS[side][0] === dock;
    grow.down = top ? 1 : -1;
    grow.up = top ? -1 : 1;
  }
  const sign = grow[arrow];
  if (sign === undefined) return false;
  const vertical = arrow === "up" || arrow === "down";
  if (vertical) group.setSize({ height: Math.max(RESIZE_MIN, group.height + sign * RESIZE_STEP) });
  else group.setSize({ width: Math.max(RESIZE_MIN, group.width + sign * RESIZE_STEP) });
  rememberSizes(api);
  return true;
}

/** 모든 툴 윈도우 칸을 접는다(`toolWindow.hideAll`). 패널은 그대로 두므로 다시 열면 그 상태로 돌아온다. */
export function collapseAllDocks(api: DockviewApi) {
  for (const dock of DOCKS) collapseDock(api, dock);
}

// 최대화로 접은 칸. api 마다 하나. 비어 있으면 최대화 상태가 아니다.
const maximizedByApi = new WeakMap<DockviewApi, Dock[]>();

/** 에디터 최대화 토글(탭 더블클릭). 펼친 칸이 있으면 모두 접고 기억한다. 없으면 기억한 것을 다시 편다. */
export function toggleEditorMaximized(api: DockviewApi) {
  const open = DOCKS.filter((d) => isDockOpen(api, d));
  if (open.length > 0) {
    for (const d of open) collapseDock(api, d);
    maximizedByApi.set(api, open);
    return;
  }
  for (const d of maximizedByApi.get(api) ?? []) expandDock(api, d);
  maximizedByApi.delete(api);
}

// 레이아웃 프리셋(10-ui 「S4. 프로젝트 창 (메인)」 의 「프로젝트 창」, ⌃⌥1~3). 프리셋은 칸마다 툴 윈도우 차례 · 보이는 것 · 접힘과 쪽마다
// 크기 한 벌이다. 적용은 저장본을 여는 `fromJSON` 이 아니라 지금 패널을 그 자리로 옮기는 것이다: `fromJSON` 은 모든 패널을
// 지웠다 다시 만든다 — 에디터 탭의 뷰(맡긴 선택 · 스크롤도 탭 id 째 잊는다)와 툴 윈도우 내용이 새로 그려지고, 미저장 문서는 옛
// 탭의 React 정리가 새 탭보다 늦어서 남을 뿐이다(문서 모델은 마지막 탭이 놓으면 곧바로 문서를 버린다). 그래서 에디터 그룹의 에디터
// 탭 · 그룹 분할은 건드리지 않고, 툴 윈도우만 칸으로 옮기거나(가운데 · floating 으로 옮겨 둔 것도) 숨긴 것을 다시 연다. 적용한 결과는 여느 레이아웃 바뀜처럼 `persistLayout` 이 저장본에 쓰고, 다시
// 시작하면 `restoreLayout` 이 그대로 연다.

export type PresetId = "default" | "gitReview" | "db";

/** 프리셋의 칸 하나. `views` 는 칸 안 차례, `active` 가 앞에 보이는 것, `collapsed` 면 접는다. 툴 윈도우가 없는 칸은 늘 접힌다. */
export interface PresetCell {
  views: readonly string[];
  active?: string;
  collapsed?: boolean;
}

export interface Preset {
  cells: Readonly<Record<Dock, PresetCell>>;
  sizes: { left: number; right: number; bottom: number };
}

/** 칸 크기는 창의 이 몫까지만 — 좌우는 너비의 1/4, 하단은 높이의 0.45. 작은 창에서도 에디터 영역이 남는다. */
const PRESET_SHARE: Record<Side, number> = { left: 0.25, right: 0.25, bottom: 0.45 };

function preset(
  active: Partial<Record<Dock, string>>,
  sizes: Preset["sizes"],
  collapsed: readonly Dock[] = [],
): Preset {
  return {
    cells: Object.fromEntries(
      DOCKS.map((dock) => [
        dock,
        {
          views: PANELS.filter((p) => p.home === dock).map((p) => p.id),
          ...(active[dock] !== undefined && { active: active[dock] }),
          ...(collapsed.includes(dock) && { collapsed: true }),
        },
      ]),
    ) as unknown as Record<Dock, PresetCell>,
    sizes,
  };
}

const DEFAULT_ACTIVE: Partial<Record<Dock, string>> = {
  leftTop: "project",
  leftBottom: "structure",
  bottom: "run",
  rightTop: "notifications",
};

export const PRESETS: Readonly<Record<PresetId, Preset>> = {
  // 각 칸의 첫 툴 윈도우가 보이는 기본 배치 — 왼쪽 위 프로젝트 · 왼쪽 아래 구조 · 하단 실행 · 오른쪽 위 알림.
  default: preset(DEFAULT_ACTIVE, DOCK_SIZES),
  // Git 리뷰: 커밋(변경 목록) · Git 로그를 띄우고 로그를 높게, 왼쪽 아래 · 오른쪽 칸을 접어 커밋 목록과 가운데(diff 탭)를 넓게.
  gitReview: preset(
    { ...DEFAULT_ACTIVE, leftTop: "commit", bottom: "git" },
    { ...DOCK_SIZES, bottom: 320 },
    ["leftBottom", "rightTop"],
  ),
  // DB(M3-20): 왼쪽 위에 DB 탐색기를 띄우고 나머지 칸을 접어 가운데(SQL 콘솔과 그 안의 결과 — M3-15)를 넓게.
  db: preset({ ...DEFAULT_ACTIVE, leftTop: "database" }, DOCK_SIZES, [
    "leftBottom",
    "bottom",
    "rightTop",
  ]),
};

/** 프리셋의 칸 크기를 도킹 영역에 맞춘다(`PRESET_SHARE`). 영역 크기를 아직 모르면(그리기 전) 그대로. */
function fitPresetSize(api: DockviewApi, side: Side, size: number): number {
  const length = side === "bottom" ? api.height : api.width;
  if (!(length > 0)) return size;
  return Math.max(RESIZE_MIN, Math.min(size, Math.floor(length * PRESET_SHARE[side])));
}

/**
 * 프리셋 배치를 적용한다(위 주석). 툴 윈도우를 프리셋의 칸 · 차례로 옮기고, 숨긴 것은 다시 열고, 칸마다 보이는 툴 윈도우 ·
 * 크기 · 접힘을 맞춘다. 에디터 탭은 그대로다 — 옮기기 · 보이기는 활성 그룹을 바꾸지 않아(`skipSetActive`) 활성 에디터 탭도 남는다.
 * 툴 윈도우가 떠나 빈 가운데 · floating 그룹은 dockview 가 지운다(에디터 영역의 자리 그룹은 남는다).
 */
export function applyPreset(api: DockviewApi, id: PresetId) {
  const { cells, sizes } = PRESETS[id];
  const hidden = hiddenOf(api);
  // 프리셋은 툴 윈도우를 모두 제자리 칸으로 되돌린다 — 사람이 옮겨 둔 「마지막 칸」 도 잊는다(사람 판정 2026-12-18, V1-46).
  // 표를 비우는 까닭: 숨기면 숨김(`hidden`)은 흐름이 끝난 뒤에 기록되므로(`trackHiddenPanels`) 그 사이에 툴 윈도우 바가 읽는
  // 「마지막 칸」 이 옛 자리를 가리키지 않게.
  docksOf(api).clear();
  for (const dock of DOCKS) {
    const group = dockGroup(api, dock);
    if (!group) continue;
    const cell = cells[dock];
    cell.views.forEach((panelId, i) => {
      const panel = spec(panelId);
      if (!panel) return;
      // 자리 패널이 맨 앞이다.
      const index = i + (isSlotPanel(group.panels[0]) ? 1 : 0);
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
    const active = cell.active !== undefined ? api.getPanel(cell.active) : undefined;
    const first = active?.group === group ? active : toolPanels(group)[0];
    if (first) group.model.openPanel(first, { skipSetGroupActive: true });
  }
  const remembered = sizesOf(api);
  for (const side of ["left", "right", "bottom"] as const)
    remembered[side] = fitPresetSize(api, side, sizes[side]);
  delete remembered.leftTop;
  delete remembered.rightTop;
  for (const dock of DOCKS) {
    const group = dockGroup(api, dock);
    if (!group) continue;
    const visible = toolPanels(group).length > 0 && !cells[dock].collapsed;
    if (group.api.isVisible !== visible) group.api.setVisible(visible);
  }
  syncDocks(api);
  fitDocks(api);
}
