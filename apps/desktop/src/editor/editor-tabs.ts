// 에디터 탭 조작(결정 M1-D1): 에디터 탭 하나 = dockview 패널 하나, 가운데 grid 의 그룹이 에디터 그룹이다. 분할 · 드래그 · 직렬화는
// dockview 가 하고, 여기는 탭의 뜻(어느 파일 · 미리보기 · 고정)과 그것을 지키는 조작만 둔다. 화면(탭 머리 · 뷰어)은 editor-tab.tsx ·
// editor-panel.tsx, 액션과 열기 경로는 editor-workspace.ts 다.
//
// - 탭의 파일은 패널 params 의 `path`(정규화한 실제 경로, 문서 모델의 키)다. 한 파일을 여러 그룹이 보일 수 있다(분할) — 패널 id 는
//   파일과 무관한 일련번호다.
// - 미리보기 탭(10-ui 「파일 트리」): 그룹마다 하나. 다른 파일을 미리보기로 열면 그 자리를 대신한다. 같은 파일을 고정으로 다시 열거나 고정
//   (pin)하면 보통 탭이 된다(`preview` 를 끈다). 이탤릭은 탭 머리가 그린다.
// - 고정(pin, 10-ui 「탭 · 에디터 영역」): 「다른 탭 닫기」 가 닫지 않는다. dockview 의 pinned tabs 는 코어에 없어(별도 모듈) params 로 둔다.
// - 최대화(탭 더블클릭): 툴 윈도우 dock 을 모두 접고, 다시 하면 접기 전에 펼쳐 있던 것만 편다.

import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import type { DbDocumentSpec } from "../db/documents/spec";
import type { GitDocumentSpec } from "../git/documents/spec";
import type { ViewerKind } from "./viewer-kinds";
import { isEditorGroup, isTabWindowGroup, newEditorGroup } from "../layout/dock-groups";
import { qualifyOpen } from "../open-with/active-worktree";
import { currentDocument, raiseWindowOf } from "../window/app-windows";

/** 에디터 탭의 내용 컴포넌트 이름(project-window.tsx 의 COMPONENTS 키). */
export const EDITOR_PANEL = "editorTab";
/** 에디터 탭의 탭 머리 이름(project-window.tsx 의 TAB_COMPONENTS 키). */
export const EDITOR_TAB_HEADER = "editorTab";

export interface EditorTabParams {
  /**
   * 정규화한 실제 경로. git 문서(`git`)면 문서 키(`git:…`, src/git/documents/spec.ts), DB 문서(`db`)면 문서 키(`db:…`,
   * src/db/documents/spec.ts).
   */
  path: string;
  /**
   * 이 탭을 연 워크트리의 꼭대기(`ActiveWorktree.top`). 없으면 메인 체크아웃. 문서 읽기(`fs.*`)의 접근 범위와 외부 도구 문맥
   * (⌘⌥E · Finder 에서 보기)이 창의 「지금」 활성 워크트리가 아니라 이것을 쓴다 — 다른 워크트리의 탭이 남아 있어도 그 탭의 루트로
   * 나간다.
   */
  worktree?: string;
  /** 이 탭만의 뷰어(M1-23 「텍스트로 열기」 · 「hex 로 열기」). 없으면 문서가 정한 종류(viewer-kinds.ts). */
  viewer?: ViewerKind;
  /** 미리보기 탭(이탤릭, 다음 미리보기가 대신한다). */
  preview?: boolean;
  /** 고정(pin). */
  pinned?: boolean;
  /** git 문서(커밋 상세 · 비교 · 리비전 파일 · diff). 있으면 파일 문서가 아니다(src/git/documents/spec.ts 머리 주석). */
  git?: GitDocumentSpec;
  /**
   * DB 문서(SQL 콘솔 · 테이블 데이터 · Redis 키). 있으면 파일 문서가 아니다 — git 문서와 달리 워크트리 탭 묶음에 담겨 다시 시작하면
   * 연결하지 않은 채 되살아난다(src/db/documents/spec.ts 머리 주석).
   */
  db?: DbDocumentSpec;
}

export function isEditorPanel(panel: IDockviewPanel | undefined): panel is IDockviewPanel {
  return panel?.api.component === EDITOR_PANEL;
}

export function tabParams(panel: IDockviewPanel): EditorTabParams {
  return (panel.params ?? { path: "" }) as unknown as EditorTabParams;
}

/** 이미 열린 탭을 앞에 세우고, 다른 창에 있으면 그 창도 앞으로 가져온다. `api.setActive` 만 부르면 다른 창의 탭은 눌러도 보이지 않는다. */
export function showTab(panel: IDockviewPanel) {
  panel.api.setActive();
  raiseWindowOf(panel.group.element.ownerDocument);
}

/** git 문서 탭인가(파일 문서가 아니다). */
export function isGitTab(panel: IDockviewPanel): boolean {
  return tabParams(panel).git !== undefined;
}

/** DB 문서 탭인가(파일 문서가 아니다). */
export function isDbTab(panel: IDockviewPanel): boolean {
  return tabParams(panel).db !== undefined;
}

/** 파일 문서 탭인가(git 문서 · DB 문서가 아니다) — 경로를 쓰는 탭 동작(경로 복사 · 저장 · 뷰어 · 최근 파일)은 이것에만 뜻이 있다. */
export function isFileTab(panel: IDockviewPanel): boolean {
  return isFileParams(tabParams(panel));
}

/** 탭 인자가 파일 문서의 것인가(`isFileTab` 의 판정 — 패널이 아니라 인자를 쥔 곳이 쓴다). */
export function isFileParams(params: EditorTabParams): boolean {
  // 루트 밖 문서(`outside` — src/lsp/outside-sources.tsx, M4-08)도 파일 문서가 아니다.
  return params.git === undefined && params.db === undefined && !("outside" in params);
}

export function editorPanels(api: DockviewApi): IDockviewPanel[] {
  return api.panels.filter(isEditorPanel);
}

/** 경로의 마지막 조각(탭 이름). */
export function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** 사람이 지금 쓰는 창의 에디터 그룹인가. 새 창에서 연 것은 새 창에, 본 창에서 연 것은 본 창에 열린다. */
const isHere = (group: DockviewGroupPanel): boolean =>
  (isEditorGroup(group) || isTabWindowGroup(group)) &&
  group.element.ownerDocument === currentDocument();

/**
 * 새 탭이 들어갈 그룹: 사람이 지금 쓰는 창에서 활성 그룹이 에디터 그룹이면 그것, 아니면 마지막으로 쓴 에디터 탭(`recent` 앞쪽)의 그룹, 그것도 없으면
 * 첫 에디터 그룹이다. 에디터 그룹이 하나도 없으면(빈 영역 표시) 만든다. 툴 윈도우 칸과 에디터 영역의 자리 그룹은 같은 grid 에 있어도
 * 에디터 그룹이 아니다(layout/dock-groups.ts) — 거기에는 넣지 않는다.
 */
export function targetGroup(api: DockviewApi, recent: readonly string[] = []): DockviewGroupPanel {
  return knownGroup(api, recent) ?? newEditorGroup(api);
}

/** `targetGroup` 이 새로 만들지 않고 고를 수 있는 그룹. */
function knownGroup(api: DockviewApi, recent: readonly string[]): DockviewGroupPanel | undefined {
  const active = api.activeGroup;
  if (active && isHere(active)) return active;
  for (const id of recent) {
    const panel = api.getPanel(id);
    if (panel && isHere(panel.group)) return panel.group;
  }
  return api.groups.find(isEditorGroup);
}

let serial = 0;

function nextPanelId(api: DockviewApi): string {
  let id: string;
  do id = `editor-${++serial}`;
  while (api.getPanel(id));
  return id;
}

function setParams(panel: IDockviewPanel, change: Partial<EditorTabParams>) {
  panel.api.updateParameters({ ...tabParams(panel), ...change });
}

/** 미리보기를 보통 탭으로 바꾼다. */
export function keepTab(panel: IDockviewPanel) {
  if (tabParams(panel).preview) setParams(panel, { preview: false });
}

/** 그 파일을 보이는 탭. `group` 의 것을 먼저, 없으면 `recent` 순서(최근에 쓴 것 먼저), 그다음 아무 것. */
export function findTab(
  api: DockviewApi,
  path: string,
  { group, recent = [] }: { group?: DockviewGroupPanel; recent?: readonly string[] } = {},
): IDockviewPanel | undefined {
  const tabs = editorPanels(api).filter((p) => tabParams(p).path === path);
  if (tabs.length === 0) return undefined;
  const rank = (p: IDockviewPanel) => {
    if (group && p.group.id === group.id) return -2;
    if (isHere(p.group)) return -1;
    const i = recent.indexOf(p.id);
    return i < 0 ? recent.length : i;
  };
  return tabs.sort((a, b) => rank(a) - rank(b))[0];
}

/**
 * 파일을 탭으로 연다. 이미 열려 있으면 새 탭 없이 그 탭을 활성으로(고정으로 열면 미리보기를 보통 탭으로) 한다. 아니면 대상
 * 그룹(`targetGroup`)에 새 탭을 연다 — 미리보기로 열면 그 그룹의 미리보기 탭 자리를 대신한다.
 */
export function openTab(
  api: DockviewApi,
  {
    path,
    worktree,
    preview = false,
    recent = [],
    git,
    db,
    title,
    machine,
  }: {
    path: string;
    worktree?: string;
    preview?: boolean;
    recent?: readonly string[];
    /** git 문서로 연다(`path` 는 그 문서 키). */
    git?: GitDocumentSpec;
    /** DB 문서로 연다(`path` 는 그 문서 키). */
    db?: DbDocumentSpec;
    /** 탭 이름. 없으면 경로의 마지막 조각. */
    title?: string;
    /** 접두 없는 경로의 머신(`qualifyOpen`). 머신을 아는 쪽은 반드시 싣는다(`local` 포함) — 없으면 활성 체크아웃의 머신이다. */
    machine?: string;
  },
): { panel: IDockviewPanel; created: boolean } {
  // 파일 탭의 접두 없는 경로는 `machine`(없으면 활성 체크아웃 머신)의 것(M7-11 리뷰 B2 · B3 — `qualifyOpen`). git · DB 문서는 경로가
  // 아니라 문서 키다.
  if (git === undefined && db === undefined)
    ({ path, worktree } = qualifyOpen(path, worktree, machine));
  // 그룹은 새 탭을 둘 때에야 만든다 — 다른 창에 열려 있는 파일이면 빈 그룹만 남는다.
  const known = knownGroup(api, recent);
  const existing = findTab(api, path, { group: known, recent });
  if (existing) {
    if (!preview) keepTab(existing);
    // 다른 창에 열려 있을 수 있다. 훑어보는 것(미리보기)이면 창을 바꾸지 않는다.
    if (preview) existing.api.setActive();
    else showTab(existing);
    return { panel: existing, created: false };
  }
  const group = known ?? newEditorGroup(api);
  const replaced = preview
    ? group.panels.find((p) => isEditorPanel(p) && tabParams(p).preview && !tabParams(p).pinned)
    : undefined;
  const index = replaced ? group.panels.indexOf(replaced) : undefined;
  replaced?.api.close();
  // 미리보기 자리를 닫아 그룹이 비면 dockview 가 그룹을 지운다 — 그때는 대상 그룹을 다시 고른다.
  const into = api.getGroup(group.id) ? group : targetGroup(api, recent);
  const params: EditorTabParams = {
    path,
    preview,
    ...(worktree !== undefined && { worktree }),
    ...(git !== undefined && { git }),
    ...(db !== undefined && { db }),
  };
  const panel = api.addPanel({
    id: nextPanelId(api),
    component: EDITOR_PANEL,
    tabComponent: EDITOR_TAB_HEADER,
    title: title ?? baseName(path),
    params: params as unknown as Record<string, unknown>,
    position: { referenceGroup: into.id, index },
  });
  return { panel, created: true };
}

/** 「다른 탭 닫기」(⌘⌥W)가 닫는 탭: 같은 그룹의 다른 에디터 탭 중 고정하지 않은 것. */
export function otherTabs(panel: IDockviewPanel): IDockviewPanel[] {
  return panel.group.panels.filter(
    (other) => other.id !== panel.id && isEditorPanel(other) && !tabParams(other).pinned,
  );
}

/** 같은 그룹의 다른 탭을 닫는다(⌘⌥W). 고정한 탭은 남긴다. 미저장 확인 없이 닫는다 — 액션은 작업 공간의 `closeTabs` 를 쓴다. */
export function closeOtherTabs(panel: IDockviewPanel) {
  // 닫는 동안 그룹의 탭 목록이 바뀌므로 먼저 고른다.
  for (const other of otherTabs(panel)) other.api.close();
}

/** 같은 파일을 오른쪽 새 그룹에 연다(⌘\). 워크트리 · 뷰어 · 언어는 따라가고 미리보기 · 고정은 따라가지 않는다. 새 탭이 활성이 된다. */
export function splitRight(api: DockviewApi, panel: IDockviewPanel): IDockviewPanel {
  if (!isTabWindowGroup(panel.group))
    return copyTab(api, panel, { referencePanel: panel.id, direction: "right" });
  // 새 창의 탭 옆에 더하면 dockview(8.5)는 본 창에 만든다 — 같은 그룹에 더한 뒤 그 창 안에서 옮긴다.
  const { group } = panel;
  const copy = copyTab(api, panel, { referenceGroup: group.id });
  copy.api.moveTo({ group, position: "right" });
  return copy;
}

/** 같은 파일의 탭을 `position` 에 하나 더 연다. 따라가는 것은 `splitRight` 와 같다. */
export function copyTab(
  api: DockviewApi,
  panel: IDockviewPanel,
  position: { referencePanel: string; direction: "right" } | { referenceGroup: string },
): IDockviewPanel {
  const { preview: _preview, pinned: _pinned, ...params } = tabParams(panel);
  const path = params.path;
  return api.addPanel({
    id: nextPanelId(api),
    component: EDITOR_PANEL,
    tabComponent: EDITOR_TAB_HEADER,
    title: baseName(path),
    params: params as unknown as Record<string, unknown>,
    position,
  });
}

export function togglePinned(panel: IDockviewPanel) {
  const pinned = !tabParams(panel).pinned;
  setParams(panel, pinned ? { pinned, preview: false } : { pinned });
}

/**
 * 탭의 뷰어를 바꾼다(M1-23 「텍스트로 열기」 · 「hex 로 열기」). `undefined` 면 문서가 정한 뷰어로 돌아간다 — dockview 는 값이
 * `undefined` 인 키를 params 에서 지운다. 문서는 그대로다.
 */
export function setTabViewer(
  api: Pick<IDockviewPanel["api"], "updateParameters">,
  params: EditorTabParams,
  viewer: ViewerKind | undefined,
) {
  api.updateParameters({ ...params, viewer });
}

/**
 * 에디터 탭을 마지막으로 쓴 순서(앞이 최근)로 기억한다. ⌃Tab 전환기 · 새 탭의 그룹 · 「활성 탭」(외부 도구 문맥)이 쓴다. 닫힌 탭은
 * 빠진다.
 */
export function trackRecentTabs(api: DockviewApi) {
  const order: string[] = editorPanels(api).map((p) => p.id);
  const touch = (panel: IDockviewPanel | undefined) => {
    if (!isEditorPanel(panel)) return;
    const i = order.indexOf(panel.id);
    if (i >= 0) order.splice(i, 1);
    order.unshift(panel.id);
  };
  touch(api.activePanel);
  const activated = api.onDidActivePanelChange(({ panel }) => touch(panel));
  // 그룹 사이로 옮기는 것은 지우기가 아니다(dockview 8 은 `onDidMovePanel` 만 낸다).
  const removed = api.onDidRemovePanel((panel) => {
    const i = order.indexOf(panel.id);
    if (i >= 0) order.splice(i, 1);
  });
  return {
    /** 최근 순서의 패널 id. */
    order: (): string[] => order.slice(),
    dispose() {
      activated.dispose();
      removed.dispose();
    },
  };
}

export type RecentTabs = ReturnType<typeof trackRecentTabs>;
