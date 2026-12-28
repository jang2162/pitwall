// 터미널 · 실행 콘솔의 우클릭 메뉴: 마우스 밑의 링크 열기 · 주소나 경로 복사, 고른 글 복사, 붙여넣기.
//
// 마우스를 받는 터미널 앱(vim · htop 등)이 떠 있으면 우클릭은 그 앱의 것이라 메뉴를 열지 않는다. 링크 위이거나 ⇧ 를 누르고 있으면 연다.

import { type MouseEvent, type ReactNode, useState } from "react";

import { readClipboardText } from "../files/paste-names";
import { useProjectStrings } from "../layout/strings";
import { useNotify } from "../notifications/notifications";
import { ContextMenu, MenuItem, MenuSeparator, useContextMenu } from "../ui/context-menu";
import type { LinkTarget } from "./terminal-links";
import type { XtermView } from "./xterm-view";

export function useConsoleMenu(view: XtermView | undefined): {
  onContextMenu(event: MouseEvent): void;
  element: ReactNode;
} {
  const T = useProjectStrings().terminal;
  const notify = useNotify();
  const { menu, open } = useContextMenu();
  const [link, setLink] = useState<LinkTarget>();
  const failed = (title: string) => (e: unknown) =>
    notify({ level: "error", title, body: String(e) });
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).catch(failed(T.copyFailed));
  const paste = () =>
    void readClipboardText()
      .then((text) => view?.term.paste(text))
      .catch(failed(T.pasteFailed));
  return {
    onContextMenu(event) {
      if (!view) return;
      const under = view.linkUnderMouse;
      const taken = view.term.modes.mouseTrackingMode !== "none";
      if (taken && !under && !event.shiftKey) return;
      setLink(under);
      open(event);
    },
    element: view && (
      <ContextMenu {...menu} label={T.menu.label}>
        {link && (
          <>
            <MenuItem data-menu="open" onSelect={() => view.openLink(link)}>
              {T.menu.open}
            </MenuItem>
            <MenuItem
              data-menu="copy-link"
              onSelect={() => copy(link.kind === "url" ? link.url : link.path)}
            >
              {link.kind === "url" ? T.menu.copyUrl : T.menu.copyPath}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem
          data-menu="copy"
          disabled={!view.term.hasSelection()}
          onSelect={() => copy(view.term.getSelection())}
        >
          {T.menu.copy}
        </MenuItem>
        <MenuItem
          data-menu="paste"
          disabled={view.term.options.disableStdin === true}
          onSelect={paste}
        >
          {T.menu.paste}
        </MenuItem>
      </ContextMenu>
    ),
  };
}
