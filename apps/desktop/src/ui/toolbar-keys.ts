// 툴바의 키보드 이동(19-v1-plan V1-45, 10-ui 「키보드」 · 「접근성 · 기타」). WAI-ARIA 의 toolbar 꼴 — roving tabindex:
//
// - Tab 은 툴바에 한 번 들어간다(항목 하나만 `tabIndex=0`, 나머지는 `-1`). 다시 들어오면 마지막으로 포커스가 있던 항목이다
// - 가로 툴바는 ← / →, 세로 툴바(`aria-orientation="vertical"`)는 ↑ / ↓ 로 옆 항목에 간다(끝에서 처음으로 돈다). Home / End 는
//   처음 · 끝 항목
// - 글 칸(input · textarea)에서는 화살표가 커서를 옮긴다 — 커서가 글의 처음에서 ←, 끝에서 → 일 때만 옆 항목으로 간다(고른 글이
//   있으면 옮기지 않는다). Home / End 도 글 칸의 것이다
// - `<select>` 는 ↑ / ↓ 가 값을 바꾸므로 세로 툴바에서도 그 둘을 가져가지 않는다(← / → 와 Home · End 는 옮긴다)
// - 항목은 툴바 안의 단추 · 글 칸 · select · 링크다. 꺼진(`disabled`) 것은 건너뛴다. 툴바 안에 열린 팝업(`role=dialog|menu|listbox`)
//   의 것은 항목이 아니고, 그 안의 키도 가져가지 않는다
// - 항목이 나중에 생기거나 꺼지고 켜져도(run-picker 가 포털로 그리는 실행 단추, 실행 중에만 켜지는 중지) 다시 맞춘다
//   (MutationObserver)
//
// 수정 키(⌘ · ⌃ · ⌥ · ⇧)가 함께 눌리면 가져가지 않는다 — 창 키맵의 몫이다. 한글 조합 중의 키도 그대로 둔다 — WebKit 이 조합을 끝내는
// 키를 보내는 꼴(`keyCode` 229, `isComposing` 거짓)까지(ui/ime.ts `isComposingKey`).

import { isComposingKey } from "./ime";

const ITEMS =
  'button, input:not([type="hidden"]), select, textarea, a[href], [role="button"], [role="checkbox"], [role="switch"], [role="combobox"]';
/** 툴바 안에 떠 있는 팝업 — 그 안의 항목 · 키는 팝업의 것이다. */
const NESTED = '[role="toolbar"], [role="dialog"], [role="menu"], [role="listbox"]';
/** 커서를 갖는 input. 체크박스 · 단추 꼴은 글 칸이 아니다. */
const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

function isTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return (
    el instanceof HTMLInputElement &&
    TEXT_INPUT_TYPES.has((el.getAttribute("type") ?? "").toLowerCase())
  );
}

/**
 * `toolbar` 에 키보드 이동을 건다. 돌려준 함수가 뗀다. React 밖(에디터 팝업의 액션 줄 — lsp/popup.ts)에서도 쓴다.
 */
export function rovingToolbar(toolbar: HTMLElement): () => void {
  let current: HTMLElement | undefined;
  const vertical = () => toolbar.getAttribute("aria-orientation") === "vertical";
  const ownItem = (el: Element) => el.parentElement?.closest(NESTED) === toolbar;
  const ownItems = () =>
    [...toolbar.querySelectorAll<HTMLElement>(ITEMS)].filter((el) => ownItem(el));
  const items = (): HTMLElement[] =>
    ownItems().filter((el) => !el.matches(":disabled") && !el.closest("[hidden]"));

  const sync = () => {
    const all = items();
    if (current === undefined || !all.includes(current))
      current = all.find((el) => el === el.ownerDocument.activeElement) ?? all[0];
    // 꺼진 항목도 -1 로 둔다 — 다시 켜질 때 Tab 멈춤이 둘이 되지 않게(켜짐은 MutationObserver 가 본다).
    for (const el of ownItems()) el.tabIndex = el === current ? 0 : -1;
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || !items().includes(target)) return;
    current = target;
    sync();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isComposingKey(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const target = e.target;
    if (!(target instanceof HTMLElement) || !ownItem(target)) return;
    const [back, forward] = vertical() ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    let move: "back" | "forward" | "first" | "last";
    if (e.key === back) move = "back";
    else if (e.key === forward) move = "forward";
    else if (e.key === "Home") move = "first";
    else if (e.key === "End") move = "last";
    else return;

    if (isTextField(target)) {
      if (move === "first" || move === "last") return;
      const { selectionStart: start, selectionEnd: end, value } = target;
      // number 등 선택을 모르는 칸(null)은 화살표가 칸의 것이다.
      if (start === null || start !== end) return;
      if (move === "back" ? start !== 0 : end !== value.length) return;
    }
    if (
      target instanceof HTMLSelectElement &&
      vertical() &&
      (move === "back" || move === "forward")
    )
      return;

    const all = items();
    if (all.length === 0) return;
    const at = all.indexOf(target);
    const next =
      move === "first"
        ? all[0]!
        : move === "last"
          ? all.at(-1)!
          : all[(at + (move === "forward" ? 1 : -1) + all.length) % all.length]!;
    e.preventDefault();
    current = next;
    sync();
    next.focus();
  };

  const observer = new MutationObserver(sync);
  observer.observe(toolbar, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "hidden"],
  });
  toolbar.addEventListener("focusin", onFocusIn);
  toolbar.addEventListener("keydown", onKeyDown);
  sync();
  return () => {
    observer.disconnect();
    toolbar.removeEventListener("focusin", onFocusIn);
    toolbar.removeEventListener("keydown", onKeyDown);
  };
}

/**
 * React 의 툴바 요소에 거는 ref(`<div role="toolbar" ref={rovingToolbarRef}>`). 붙을 때 걸고 떨어질 때 뗀다(React 19 의 ref
 * 정리 함수). 조건부로 그려지는 툴바에도 그대로 쓴다 — 훅이 아니라 early return 뒤에 있어도 된다.
 */
export const rovingToolbarRef = (toolbar: HTMLElement | null) =>
  toolbar ? rovingToolbar(toolbar) : undefined;
