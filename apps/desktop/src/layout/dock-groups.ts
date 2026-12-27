// 프로젝트 창 grid 뼈대의 그룹 판정(layout/project-layout.ts 머리 주석). 툴 윈도우 칸(dock)과 에디터 영역이 같은 dockview grid 에
// 있어, 「grid 그룹이면 에디터 그룹」 이 아니다 — 에디터 탭을 넣을 그룹을 고르는 곳(editor/editor-tabs.ts)도 이것으로 가른다.
// 앱 코드를 import 하지 않는다: project-layout.ts 가 editor-tabs.ts 를 import 하므로 그 반대 길이 이 파일을 지난다.

import type { DockviewApi, DockviewGroupPanel } from "dockview-react";

/** 툴 윈도우 칸의 그룹 id 앞머리(`dock-leftTop` 등). */
export const DOCK_GROUP_PREFIX = "dock-";

/** 에디터 영역의 자리 그룹 id. 늘 있고 자리 패널만 담는다 — 에디터 그룹이 하나도 없을 때 보여 빈 영역 표시를 그린다. */
export const EDITOR_AREA_GROUP = "editor-area";

/**
 * 뼈대 그룹을 지키는 자리 패널의 종류. dockview 는 탭이 다 빠진 grid 그룹을 지우므로 칸마다 이것을 하나 둔다. 탭 줄에는
 * 보이지 않는다(styles.css 의 `[data-slot-tab]`).
 */
export const SLOT_COMPONENT = "slot";

interface GroupLike {
  id: string;
  api: { location: { type: string } };
}

/** 툴 윈도우 칸의 그룹인가. */
export function isDockGroup(group: { id: string } | undefined): boolean {
  return group?.id.startsWith(DOCK_GROUP_PREFIX) ?? false;
}

/** 에디터 그룹인가 — grid 의 그룹 중 뼈대(툴 윈도우 칸 · 에디터 영역의 자리 그룹)가 아닌 것. */
export function isEditorGroup(group: GroupLike | undefined): boolean {
  return (
    group !== undefined &&
    group.api.location.type === "grid" &&
    !isDockGroup(group) &&
    group.id !== EDITOR_AREA_GROUP
  );
}

/**
 * 첫 에디터 그룹을 만든다(빈 그룹 — 부른 쪽이 곧바로 탭을 넣는다). 자리 그룹 아래에 두고 자리 그룹을 숨긴다 — 옆이 아니라 아래인
 * 까닭은 project-layout.ts 머리 주석 2. 뼈대가 없는 창(단일 파일 창)이면 그냥 만든다.
 */
export function newEditorGroup(api: DockviewApi): DockviewGroupPanel {
  const area = api.groups.find((g) => g.id === EDITOR_AREA_GROUP);
  if (!area) return api.addGroup();
  const group = api.addGroup({ referenceGroup: area, direction: "below" });
  if (area.api.isVisible) area.api.setVisible(false);
  return group;
}

/** 에디터 탭의 새 창에 든 그룹인가(tab-windows.ts). 새 창에는 에디터 탭만 있다. */
export function isTabWindowGroup(group: GroupLike | undefined): boolean {
  return group?.api.location.type === "popout";
}

/** 뼈대를 지키는 자리 패널인가. */
export function isSlotPanel(panel: { id: string } | undefined): boolean {
  return panel?.id.startsWith("slot:") ?? false;
}
