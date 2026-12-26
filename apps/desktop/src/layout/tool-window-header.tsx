// 툴 윈도우 머리(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, 19-v1-plan V1-46): 툴 윈도우마다 맨 위 한 줄 — 왼쪽에 이름, 오른쪽에 ⋮(옵션 메뉴) ·
// —(감추기). dock 에는 dockview 탭 줄이 없어(project-layout.ts `applyDockChrome`) 이 줄이 dock 맨 위다. 가운데 · 떠 있는 창에서도
// 그 툴 윈도우 위에 있다 — 거기서 dock 으로 돌아가는 길이 ⋮ 의 「옮기기」 다.
//
// 머리는 툴 윈도우 포커스 뿌리(project-window.tsx 의 `ToolWindow`, `data-tool-window`) 안에 그린다 — `⌘1` 뒤의 안쪽 링이 머리까지
// 두른다(V1-45 보고 「V1-46 에게」).

import type { DockviewApi } from "dockview-react";
import { EllipsisVertical, Minus } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuSection } from "../ui/context-menu";
import {
  moveToolWindow,
  toggleFromToolWindowBar,
  type ToolWindowTarget,
  toolWindowPlace,
} from "./project-layout";
import { useProjectStrings } from "./strings";

/** ⋮ 「옮기기」 의 항목 차례. */
const TARGETS: readonly ToolWindowTarget[] = [
  "leftTop",
  "leftBottom",
  "rightTop",
  "rightBottom",
  "bottom",
  "centre",
  "floating",
];

export function ToolWindowHeader({ id, api }: { id: string; api: DockviewApi }) {
  const T = useProjectStrings();
  const S = T.toolWindowHeader;
  const [open, setOpen] = useState(false);
  const options = useRef<HTMLButtonElement>(null);
  // 지금 있는 곳은 메뉴를 열 때 읽는다 — 머리는 옮겨도 다시 그려지지 않을 수 있다(같은 패널 내용이 그룹만 옮긴다).
  const place = open ? toolWindowPlace(api, id) : undefined;
  return (
    <div
      data-tool-window-header={id}
      className="flex h-[var(--app-size-tool-header)] flex-none items-center gap-0.5 border-b border-ui-border pr-1 pl-2 pw-chrome-text"
    >
      <span className="min-w-0 flex-1 truncate text-ui-foreground">{T.toolWindows[id] ?? id}</span>
      <Menu
        placement="bottom end"
        onOpenChange={setOpen}
        trigger={
          <Button
            ref={options}
            variant="ghost"
            size="icon"
            muted
            aria-label={S.options}
            className="flex-none"
          >
            <EllipsisVertical size={14} aria-hidden />
          </Button>
        }
      >
        <MenuSection
          label={S.moveTo}
          selectionMode="single"
          selectedKeys={place === undefined ? [] : [place]}
        >
          {TARGETS.map((target) => (
            <MenuItem
              key={target}
              id={target}
              disabled={target === place}
              data-move-target={target}
              onSelect={() => {
                moveToolWindow(api, id, target);
                // 옮기면 DOM 에서 떼었다 붙어 포커스를 잃는다.
                options.current?.focus();
              }}
            >
              {S.places[target]}
            </MenuItem>
          ))}
        </MenuSection>
      </Menu>
      <Button
        variant="ghost"
        size="icon"
        muted
        aria-label={S.hide}
        onClick={() => toggleFromToolWindowBar(api, id)}
        className="flex-none"
      >
        <Minus size={14} aria-hidden />
      </Button>
    </div>
  );
}
