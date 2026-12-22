// 툴 윈도우 머리(10-ui 「S4. 프로젝트 창 (메인)」 의 「툴 윈도우 머리」, 19-v1-plan V1-46): 툴 윈도우마다 맨 위 한 줄 — 왼쪽에 이름, 오른쪽에 ⋮(옵션 메뉴) ·
// —(감추기). dock 에는 dockview 탭 줄이 없어(project-layout.ts `applyDockChrome`) 이 줄이 dock 맨 위다. 가운데 · 떠 있는 창에서도
// 그 툴 윈도우 위에 있다 — 거기서 dock 으로 돌아가는 길이 ⋮ 의 「옮기기」 다.
//
// 머리는 툴 윈도우 포커스 뿌리(project-window.tsx 의 `ToolWindow`, `data-tool-window`) 안에 그린다 — `⌘1` 뒤의 안쪽 링이 머리까지
// 두른다(V1-45 보고 「V1-46 에게」).

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { DockviewApi } from "dockview-react";
import { Check, EllipsisVertical, Minus } from "lucide-react";
import { useState } from "react";

import { useKeymapPopup } from "../keymap/keymap-provider";
import { Button } from "../ui/button";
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

/**
 * 메뉴가 열린 동안 창 단축키를 끈다(`useKeymapPopup` — 에디터 탭 메뉴와 같다). 열린 메뉴 안에만 그려, 키맵이 없는 도킹 영역만의
 * 시험(project-window.test.tsx)은 메뉴를 열지 않는 한 키맵 없이 그린다.
 */
function PopupWhileOpen() {
  useKeymapPopup(true);
  return null;
}

export function ToolWindowHeader({ id, api }: { id: string; api: DockviewApi }) {
  const T = useProjectStrings();
  const S = T.toolWindowHeader;
  const [open, setOpen] = useState(false);
  // 지금 있는 곳은 메뉴를 열 때 읽는다 — 머리는 옮겨도 다시 그려지지 않을 수 있다(같은 패널 내용이 그룹만 옮긴다).
  const place = open ? toolWindowPlace(api, id) : undefined;
  return (
    <div
      data-tool-window-header={id}
      className="flex h-7 flex-none items-center gap-0.5 border-b border-ui-border pr-1 pl-2 text-ui-sm"
    >
      <span className="min-w-0 flex-1 truncate text-ui-foreground">{T.toolWindows[id] ?? id}</span>
      <DropdownMenu.Root open={open} onOpenChange={setOpen}>
        <DropdownMenu.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={S.options}
            title={S.options}
            className="flex-none text-ui-muted-foreground"
          >
            <EllipsisVertical size={14} aria-hidden />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={2}
            className="z-50 min-w-[180px] rounded-md border border-ui-border bg-ui-panel py-1 text-ui-sm text-ui-foreground shadow-lg"
          >
            <PopupWhileOpen />
            <DropdownMenu.Label className="px-3 py-0.5 text-ui-xs text-ui-muted-foreground">
              {S.moveTo}
            </DropdownMenu.Label>
            {TARGETS.map((target) => {
              const here = target === place;
              return (
                <DropdownMenu.CheckboxItem
                  key={target}
                  checked={here}
                  disabled={here}
                  data-move-target={target}
                  onSelect={() => moveToolWindow(api, id, target)}
                  className="flex h-[24px] cursor-default items-center gap-2 pr-3 pl-2 outline-none data-[disabled]:text-ui-muted-foreground data-[highlighted]:bg-ui-active"
                >
                  <span className="flex size-3.5 flex-none items-center justify-center">
                    <DropdownMenu.ItemIndicator>
                      <Check size={12} aria-hidden />
                    </DropdownMenu.ItemIndicator>
                  </span>
                  {S.places[target]}
                </DropdownMenu.CheckboxItem>
              );
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Button
        variant="ghost"
        size="icon"
        aria-label={S.hide}
        title={S.hide}
        onClick={() => toggleFromToolWindowBar(api, id)}
        className="flex-none text-ui-muted-foreground"
      >
        <Minus size={14} aria-hidden />
      </Button>
    </div>
  );
}
