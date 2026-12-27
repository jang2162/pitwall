// 이 앱의 dockview. 프로젝트 창과 단일 파일 창이 이것으로 도킹 영역을 연다 — `DockviewReact` 를 바로 쓰면 탭 끌기가 앱에서만 조용히
// 멈춘다(dock-drag.ts 머리 주석). 바로 쓰는 곳이 생기면 html5-drag.test.ts 가 떨어진다.

import {
  type DockviewApi,
  DockviewReact,
  type IDockviewReactProps,
  type IDockviewGroupDragGhostProps,
  themeLight,
} from "dockview-react";
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { DOCK_DRAG, trackDockDrag } from "./dock-drag";

type Props = Omit<IDockviewReactProps, "theme" | "dndStrategy" | "groupDragGhostComponent"> & {
  ref?: Ref<HTMLDivElement>;
  /** 탭 줄 빈자리를 끌 때 포인터를 따라다니는 글(그룹의 탭 수). */
  draggedTabs(count: number): string;
  /** 칸 사이의 틈(px). 주면 그룹마다 둥근 카드로 그린다(styles.css `.pw-cards`). 없으면 칸을 붙이고 선을 긋는다. */
  gap?: number;
};

export function DockView({ ref, onReady, draggedTabs, gap = 0, className, ...props }: Props) {
  const root = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => root.current!, []);
  const [api, setApi] = useState<DockviewApi>();
  useEffect(() => {
    if (!api) return;
    const drag = trackDockDrag(api, root.current!);
    return () => drag.dispose();
  }, [api]);
  const ghost = useMemo(
    () =>
      function DraggedGroup({ group }: IDockviewGroupDragGhostProps) {
        return (
          <span className="rounded-sm border border-ui-border bg-ui-panel px-2 py-1 text-ui-sm whitespace-nowrap text-ui-foreground">
            {draggedTabs(group.panels.length)}
          </span>
        );
      },
    [draggedTabs],
  );
  const theme = useMemo(() => ({ ...themeLight, gap }), [gap]);
  return (
    <DockviewReact
      {...props}
      className={`${className ?? ""} ${gap > 0 ? "pw-cards" : ""}`}
      {...DOCK_DRAG}
      ref={root}
      theme={theme}
      groupDragGhostComponent={ghost}
      onReady={(event) => {
        setApi(event.api);
        onReady(event);
      }}
    />
  );
}
