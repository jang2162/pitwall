// 좌표로 여는 우클릭 메뉴(21-ui-migration 「메뉴」). 그리는 것은 `@develma/ui` 의 `ContextMenuPopup` 이고, 여기서는 앱의 키보드 규칙을 잇는다.
//
// - 떠 있는 동안 창의 키맵은 쉰다(keymap-provider.tsx).
// - 고른 일은 메뉴가 사라지고 포커스가 돌아간 뒤에 한다. 누른 순간에 하면 그 일이 연 창에서 닫히는 메뉴가 포커스를 되가져간다.

import {
  type ContextMenuPoint,
  contextMenuPoint,
  ContextMenuPopup,
  MenuItem as UiMenuItem,
  type MenuItemProps as UiMenuItemProps,
} from "@develma/ui";
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useRef,
} from "react";

import { useKeymapPopup } from "../keymap/keymap-provider";

export { MenuSeparator } from "@develma/ui";
export type { ContextMenuPoint };

const ChooseContext = createContext<(run: () => void) => void>((run) => run());

/**
 * 메뉴를 여는 마우스 · 키 사건이면 그 자리. ⇧F10 은 macOS 에서만 연다 — Windows · Linux 에서는 「실행」 의 단축키다(기본 키맵
 * `run.current`). 거기서는 메뉴 키로 연다.
 */
export function menuPoint(
  event: MouseEvent | KeyboardEvent,
  { mac, row }: { mac: boolean; row?: Element | null },
): ContextMenuPoint | null {
  if ("key" in event && event.key !== "ContextMenu" && !mac) return null;
  return contextMenuPoint(event, row);
}

function KeymapRests() {
  useKeymapPopup(true);
  return null;
}

export function ContextMenu({
  at,
  onClose,
  label,
  fallbackFocusRef,
  children,
}: {
  /** 띄울 자리. `null` 이면 닫혀 있다. */
  at: ContextMenuPoint | null;
  onClose(): void;
  /** 무엇의 메뉴인가(고른 줄의 이름). */
  label: string;
  /** 연 자리가 사라졌을 때 포커스가 갈 곳. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const chosen = useRef<() => void>(undefined);
  return (
    <>
      {at && <KeymapRests />}
      <ContextMenuPopup
        at={at}
        onClose={onClose}
        onAfterClose={() => {
          const run = chosen.current;
          chosen.current = undefined;
          run?.();
        }}
        label={label}
        {...(fallbackFocusRef && { fallbackFocusRef })}
      >
        <ChooseContext value={(run) => (chosen.current = run)}>{children}</ChooseContext>
      </ContextMenuPopup>
    </>
  );
}

export function MenuItem({
  onSelect,
  disabled,
  ...rest
}: Omit<UiMenuItemProps, "onAction" | "isDisabled"> & { onSelect(): void; disabled?: boolean }) {
  const choose = useContext(ChooseContext);
  return <UiMenuItem {...rest} isDisabled={disabled === true} onAction={() => choose(onSelect)} />;
}
