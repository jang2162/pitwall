// 찾기 팝업의 틀(10-ui 「다이얼로그 · 팝업 목록」): 창 위쪽에 뜨고, 바깥을 누르거나 Esc 로 닫히고, 제목 줄 · 단추 줄이 없다. 여닫기 · 포커스
// 가두기 · 돌려주기 · 조합 중의 Esc 는 `@develma/ui` 가 맡는다. 목록과 고르기는 부르는 쪽의 `cmdk` 다(결정 UM-D3).

import { ModalShell } from "@develma/ui";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
} from "react";

import { InCurrentWindow } from "../window/overlay-window";
import { currentDocument } from "../window/app-windows";

/** 팝업의 검색 칸(`Command.Input`). 테두리는 아래 선 하나이고 포커스를 받으면 강조색이 된다. */
export const POPUP_INPUT =
  "w-full border-b border-ui-border bg-transparent px-3 py-2 outline-none placeholder:text-ui-muted-foreground focus:border-ui-accent";

const WIDTHS = {
  md: "w-[520px]",
  lg: "w-[640px]",
  xl: "w-[760px]",
};

/** 미리보기에서 고른 글에 하는 일(복사, ⇧화살표로 늘리기)과 그 수정 키. 포커스를 옮기면 고른 글이 풀린다. */
function keepsSelection(e: KeyboardEvent): boolean {
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return true;
  if (e.metaKey || e.ctrlKey) return e.key !== "Enter";
  return (
    e.shiftKey &&
    /^(Arrow|Home|End|Page)/.test(e.key) &&
    !currentDocument().getSelection()?.isCollapsed
  );
}

/**
 * 줄 · 미리보기 · 빈 곳을 마우스로 누르면 포커스가 검색 칸에서 창 자체로 간다. 부르는 쪽의 키 처리는 창 안쪽에 있어 거기 친 키를 받지
 * 못하므로, 포커스를 검색 칸으로 돌리고 그 키를 그 칸에 다시 보낸다. 글자는 보내지 않아도 브라우저가 새 포커스에 넣는다.
 */
function handKeysToInput(panel: HTMLElement, content: HTMLElement): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== panel || keepsSelection(e)) return;
    const input = content.querySelector<HTMLInputElement>("input");
    if (!input) return;
    e.stopPropagation();
    input.focus();
    if (!input.dispatchEvent(new KeyboardEvent("keydown", e))) e.preventDefault();
  };
  panel.addEventListener("keydown", onKeyDown);
  return () => panel.removeEventListener("keydown", onKeyDown);
}

const TABBABLE = "input, textarea, select, button, a[href], [tabindex]";

/**
 * react-aria 의 포커스 가두기는 Tab 을 문서에서 듣고, 막힌(`defaultPrevented`) 것인지 보지 않고 다음 칸의 글을 모두 고른다. 갈 곳이 검색 칸
 * 하나뿐이면 제 검색어가 골라져 다음 글자가 그것을 지운다. Tab 을 이미 썼거나(탭 넘기기) 갈 곳이 없으면 거기까지 보내지 않는다.
 */
function keepTab(e: ReactKeyboardEvent<HTMLElement>): void {
  if (e.key !== "Tab") return;
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled"),
  );
  if (!e.defaultPrevented && stops.length > 1) return;
  e.preventDefault();
  e.stopPropagation();
}

/** 고른 일을 적어 두었다가 팝업이 사라진 뒤에 한다. `onAfterClose` 를 `Popup` 에 준다. */
export function useChosen() {
  const chosen = useRef<() => void>(undefined);
  return useMemo(
    () => ({
      choose: (run: () => void) => void (chosen.current = run),
      onAfterClose: () => {
        const run = chosen.current;
        chosen.current = undefined;
        run?.();
      },
    }),
    [],
  );
}

interface PopupProps {
  /** 화면 읽기 프로그램에 읽히는 이름. */
  label: string;
  width?: keyof typeof WIDTHS;
  onClose(): void;
  /** 팝업이 사라지고 포커스가 돌아간 뒤. 고른 일은 여기서 한다 — 먼저 하면 그 일이 연 창이 돌아갈 자리를 모른다. */
  onAfterClose?: () => void;
  children: ReactNode;
}

/** 떠 있는 팝업. 닫는 것은 부르는 쪽이 그리지 않는 것이다. */
export function Popup(props: PopupProps) {
  return (
    <InCurrentWindow>
      <PopupHere {...props} />
    </InCurrentWindow>
  );
}

function PopupHere({ label, width = "md", onClose, onAfterClose, children }: PopupProps) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = content.current?.closest<HTMLElement>("[role=dialog]");
    return panel ? handKeysToInput(panel, content.current!) : undefined;
  }, []);
  return (
    <ModalShell
      isOpen
      onOpenChange={(open) => !open && onClose()}
      onAfterClose={onAfterClose}
      isDismissable
      showCloseButton={false}
      flush
      aria-label={label}
      overlayClassName="fixed inset-0 flex items-start justify-center bg-black/20 pt-[12vh]"
      panelClassName={`${WIDTHS[width]} flex max-h-[80vh] max-w-[92vw] flex-col overflow-hidden rounded-md border border-ui-border bg-ui-panel text-ui-foreground shadow-lg`}
    >
      {/* `ModalShell` 은 속성을 넘기지 않는다. 시험 · 측정이 팝업을 찾는 표지다. */}
      <div ref={content} onKeyDown={keepTab} data-popup={label} className="flex min-h-0 flex-col">
        {children}
      </div>
    </ModalShell>
  );
}
