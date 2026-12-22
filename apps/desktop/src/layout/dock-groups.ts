// 프로젝트 창 grid 뼈대의 그룹 판정(layout/project-layout.ts 머리 주석). 툴 윈도우 칸(dock)과 에디터 영역이 같은 dockview grid 에
// 있어, 「grid 그룹이면 에디터 그룹」 이 아니다 — 에디터 탭을 넣을 그룹을 고르는 곳(editor/editor-tabs.ts)도 이것으로 가른다.
// 아무것도 import 하지 않는다: project-layout.ts 가 editor-tabs.ts 를 import 하므로 그 반대 길이 이 파일을 지난다.

/** 툴 윈도우 칸의 그룹 id 앞머리(`dock-leftTop` 등). */
export const DOCK_GROUP_PREFIX = "dock-";

/** 에디터 영역의 자리 그룹 id. 늘 있다 — 에디터 탭이 하나도 없을 때 빈 영역 표시를 그린다. */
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

/** 에디터 그룹인가 — 가운데 grid 의 그룹 중 툴 윈도우 칸이 아닌 것(에디터 영역 자리 그룹과 쪼갠 그룹). */
export function isEditorGroup(group: GroupLike | undefined): boolean {
  return group !== undefined && group.api.location.type === "grid" && !isDockGroup(group);
}

/** 뼈대를 지키는 자리 패널인가. */
export function isSlotPanel(panel: { id: string } | undefined): boolean {
  return panel?.id.startsWith("slot:") ?? false;
}
