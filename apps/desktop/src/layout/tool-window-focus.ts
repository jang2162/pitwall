// 툴 윈도우로 포커스를 옮기기: 단축키 · 메뉴로 연 것(keymap/actions.ts 의 `toolWindow.<id>` · `toolWindow.last`)을 바로 화살표와 글자로
// 다루게 한다.
//
// - 내용이 스스로 받았으면(터미널 · 실행 로그는 활성이 되면 그 칸에 포커스를 준다) 그대로 둔다.
// - 아니면 그 안의 목록이 받는다. 화살표를 듣는 것은 뿌리가 아니라 목록이다. Git 로그는 브랜치 트리가 커밋 목록보다 앞에 있어 `grid` 를
//   먼저 찾는다.
// - 목록이 아직 없으면(불러오는 중) 뿌리가 받고, 뿌리가 포커스를 갖고 있는 동안 목록이 생기면 그리로 옮긴다. 그사이 사람이 다른 곳으로
//   갔으면 옮기지 않는다.

import { pageDocument, raiseWindowOf } from "../window/app-windows";

const LISTS = ['[role="grid"]', '[role="tree"], [role="listbox"]'] as const;
/** 막 다시 연 툴 윈도우는 다음 프레임에 그려진다. 그만큼 기다려도 없으면 그만둔다. */
const FRAMES = 10;

function listIn(root: HTMLElement): HTMLElement | undefined {
  for (const selector of LISTS)
    for (const list of root.querySelectorAll<HTMLElement>(selector))
      if (list.tabIndex === 0) return list;
  return undefined;
}

/** 툴 윈도우의 내용에 포커스를 둔다. 에디터 탭의 새 창에서 불렀으면 본 창이 앞으로 온다. */
export function focusToolWindow(id: string): void {
  raiseWindowOf(pageDocument);
  const enter = (left: number) => {
    const root = pageDocument.querySelector<HTMLElement>(`[data-tool-window="${CSS.escape(id)}"]`);
    if (!root) {
      if (left > 0) requestAnimationFrame(() => enter(left - 1));
      return;
    }
    const doc = root.ownerDocument;
    if (doc.activeElement !== root && root.contains(doc.activeElement)) return;
    const list = listIn(root);
    if (list) {
      list.focus();
      return;
    }
    root.focus();
    const late = new MutationObserver(() => {
      const drawn = doc.activeElement === root ? listIn(root) : undefined;
      if (drawn) drawn.focus();
    });
    late.observe(root, { childList: true, subtree: true });
    // 목록으로 옮기는 것도 뿌리를 떠나는 것이다.
    root.addEventListener("blur", () => late.disconnect(), { once: true });
  };
  requestAnimationFrame(() => enter(FRAMES));
}
