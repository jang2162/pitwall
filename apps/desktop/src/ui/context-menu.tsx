// 우클릭 메뉴와 단추에서 여는 메뉴(21-ui-migration 「무엇을 옮기고 무엇을 남기나」). 그리는 것은 `@develma/ui` 이고, 여기서는 앱의 키보드
// 규칙을 잇는다.
//
// - 떠 있는 동안 창의 키맵은 쉰다(keymap-provider.tsx).
// - 고른 일은 메뉴가 사라지고 포커스가 돌아간 뒤에 한다. 누른 순간에 하면 그 일이 연 창에서 닫히는 메뉴가 포커스를 되가져간다.
// - 하위 메뉴는 없다. 이름 붙은 묶음(`MenuSection`)으로 편다.

import {
  type ContextMenuPoint,
  contextMenuPoint,
  ContextMenuPopup,
  Menu as UiMenu,
  MenuItem as UiMenuItem,
  type MenuItemProps as UiMenuItemProps,
  type MenuProps as UiMenuProps,
} from "@develma/ui";
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useRef,
  useState,
} from "react";

import { useKeymapPopup } from "../keymap/keymap-provider";
import { keymapPlatform } from "../keymap/platform";
import {
  InCurrentWindow,
  OverlaysIn,
  usePlaceInWindow,
  useOverlayDocument,
} from "../window/overlay-window";
import { pageDocument } from "../window/app-windows";

export { MenuSection, MenuSeparator } from "@develma/ui";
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

/** 우클릭 메뉴의 여닫힘. `menu` 를 `ContextMenu` 에 펴 넣는다. */
export function useContextMenu() {
  const [at, setAt] = useState<ContextMenuPoint | null>(null);
  return {
    menu: { at, onClose: () => setAt(null) },
    /** 메뉴를 여는 사건이면 열고 `true`. 키로 열 때는 `row`(고른 줄) 옆에 연다. */
    open(event: MouseEvent | KeyboardEvent, row?: Element | null): boolean {
      const point = menuPoint(event, {
        mac: keymapPlatform(navigator.userAgent) === "mac",
        row,
      });
      if (point) setAt(point);
      return point !== null;
    },
  };
}

function KeymapRests() {
  useKeymapPopup(true);
  return null;
}

/** 고른 일을 적어 두었다가 메뉴가 사라진 뒤에 한다. */
function useChosen() {
  const chosen = useRef<() => void>(undefined);
  return {
    choose: (run: () => void) => void (chosen.current = run),
    onAfterClose: () => {
      const run = chosen.current;
      chosen.current = undefined;
      run?.();
    },
  };
}

export interface ContextMenuProps {
  /** 띄울 자리. `null` 이면 닫혀 있다. */
  at: ContextMenuPoint | null;
  onClose(): void;
  /** 무엇의 메뉴인가(고른 줄의 이름). */
  label: string;
  /** 연 자리가 사라졌을 때 포커스가 갈 곳. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

export function ContextMenu(props: ContextMenuProps) {
  return (
    <InCurrentWindow open={props.at !== null}>
      <ContextMenuHere {...props} />
    </InCurrentWindow>
  );
}

function ContextMenuHere({ at, onClose, label, fallbackFocusRef, children }: ContextMenuProps) {
  const { choose, onAfterClose } = useChosen();
  const doc = useOverlayDocument();
  const placed = usePlaceInWindow(
    () => (at ? { doc, rect: () => new DOMRect(at.x, at.y, 1, 1) } : undefined),
    at !== null,
  );
  return (
    <>
      {at && <KeymapRests />}
      <ContextMenuPopup
        at={at}
        onClose={onClose}
        onAfterClose={onAfterClose}
        label={label}
        {...(placed && { className: placed })}
        {...(fallbackFocusRef && { fallbackFocusRef })}
      >
        <ChooseContext value={choose}>{children}</ChooseContext>
      </ContextMenuPopup>
    </>
  );
}

/** 단추(`trigger`)에서 여는 메뉴. */
export function Menu({
  children,
  isOpen,
  onOpenChange,
  onAfterClose,
  ...rest
}: Pick<UiMenuProps, "trigger" | "placement" | "isOpen" | "onOpenChange" | "onAfterClose"> & {
  children: ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const open = isOpen ?? own;
  const chosen = useChosen();
  // 단추 바로 앞의 보이지 않는 표지. 단추가 어느 창에 있는지를 여기서 안다.
  const mark = useRef<HTMLSpanElement>(null);
  const placed = usePlaceInWindow(() => {
    const element = mark.current?.nextElementSibling;
    if (!element) return undefined;
    return {
      doc: element.ownerDocument,
      rect: () => element.getBoundingClientRect(),
      gap: true,
    };
  }, open);
  return (
    <OverlaysIn doc={() => mark.current?.ownerDocument ?? pageDocument}>
      {open && <KeymapRests />}
      <span hidden ref={mark} />
      <UiMenu
        {...rest}
        {...(placed && { className: placed })}
        isOpen={open}
        onOpenChange={(next) => {
          setOwn(next);
          onOpenChange?.(next);
        }}
        onAfterClose={() => {
          onAfterClose?.();
          chosen.onAfterClose();
        }}
      >
        <ChooseContext value={chosen.choose}>{children}</ChooseContext>
      </UiMenu>
    </OverlaysIn>
  );
}

export function MenuItem({
  onSelect,
  disabled,
  ...rest
}: Omit<UiMenuItemProps, "onAction" | "isDisabled"> & {
  onSelect?(): void;
  disabled?: boolean;
  /** 시험 · 검사가 항목을 찾는 이름. */
  "data-menu"?: string;
  "data-format"?: string;
}) {
  const choose = useContext(ChooseContext);
  return (
    <UiMenuItem
      {...rest}
      isDisabled={disabled === true}
      onAction={() => onSelect && choose(onSelect)}
    />
  );
}
