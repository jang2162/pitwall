// 새 프로젝트는 프로젝트 창만 연다(layout/project-layout.ts 의 `PRESETS`). 구조 · 실행 · 알림 칸이 열려 있어야 하는 시험이 쓴다.

import type { DockviewApi } from "dockview-react";

import { expandDock } from "../layout/project-layout";

export function openDocks(api: DockviewApi) {
  for (const dock of ["leftBottom", "bottom", "rightTop"] as const) expandDock(api, dock);
}
