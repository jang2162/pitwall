// 설정 검색: 창이 그려 둔 묶음(`data-settings-pane`)에서 검색어가 든 줄만 남긴다.
//
// - 따로 적은 색인이 아니라 화면에 그린 글을 본다. 그리지 않은 설정(그 OS 에 없는 것 · 꺼진 기능)은 결과에도 없고, 새 줄은 적어 두지
//   않아도 찾힌다. 화면에 없는 이름(설정 키 · 다른 말)은 `data-find` 로 단다.
// - 검색어는 빈칸으로 나눈 말이 모두 들어야 맞는다. 묶음의 제목이나 그 묶음의 다른 이름이 맡은 말은 줄에서 찾지 않는다 — 「mcp 포트」.
// - 맞지 않는 것은 지우지 않고 `data-missed` 로 감춘다(styles.css) — 저장하지 않은 입력과 펼친 것이 남는다. React 가 모르는 속성이라
//   다시 그려도 지워지지 않고, 내용이 바뀌면 다시 본다.
// - 한글은 자모로 견준다. 조합 중인 글자에 목록이 비었다가 돌아오지 않는다.

import { searchKey } from "@pitwall/keymap";
import { type RefObject, useLayoutEffect, useState } from "react";

const MISSED = "data-missed";
/** 보이는 마지막 줄. 그 아래의 선은 상자의 테두리와 겹친다. */
const LAST = "data-found-last";

/** 그 요소의 글과, 그 안에서 자식이 저마다 한 줄인 곳(`data-find-rows`). 줄들의 글은 섞지 않는다. */
function read(el: Element): { text: string; lists: HTMLElement[] } {
  const lists: HTMLElement[] = [];
  let text = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += ` ${node.textContent}`;
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.find) text += ` ${node.dataset.find}`;
    if (node.dataset.findRows !== undefined) lists.push(node);
    else node.childNodes.forEach(walk);
  };
  walk(el);
  return { text: searchKey(text), lists };
}

function sift(row: Element, words: readonly string[], above: string): boolean {
  const { text, lists } = read(row);
  const here = above + text;
  if (words.every((w) => here.includes(w))) return true;
  let any = false;
  for (const list of lists) any = siftRows(list, words, here) || any;
  return any;
}

function siftRows(list: Element, words: readonly string[], above: string): boolean {
  let last: Element | undefined;
  for (const row of list.children) {
    // 고치고 있는 줄이 손 밑에서 사라지지 않게 한다.
    if (sift(row, words, above) || row.contains(row.ownerDocument.activeElement)) last = row;
    else row.setAttribute(MISSED, "");
  }
  if (last && last !== list.lastElementChild) last.setAttribute(LAST, "");
  return last !== undefined;
}

/** `root` 의 묶음들에서 `query` 가 든 줄만 남긴다. 맞는 것이 하나라도 있으면 `true`. 빈 검색어면 모두 보인다. */
export function findSettings(root: Element, query: string): boolean {
  for (const el of root.querySelectorAll(`[${MISSED}], [${LAST}]`)) {
    el.removeAttribute(MISSED);
    el.removeAttribute(LAST);
  }
  const words = query.trim().split(/\s+/).filter(Boolean).map(searchKey);
  if (words.length === 0) return true;
  let any = false;
  for (const pane of root.querySelectorAll<HTMLElement>("[data-settings-pane]")) {
    let inPane = false;
    for (const section of pane.querySelectorAll("section[aria-labelledby]")) {
      // parts.tsx 의 `Section`: 제목과 설명 다음이 상자이고, 상자의 자식이 줄이다.
      const box = section.firstElementChild?.lastElementChild;
      const head = box?.previousElementSibling;
      const title = searchKey(`${pane.dataset.find ?? ""} `) + (head ? read(head).text : "");
      const hit =
        words.every((w) => title.includes(w)) || (box ? siftRows(box, words, title) : false);
      if (hit) inPane = true;
      else section.setAttribute(MISSED, "");
    }
    if (inPane) any = true;
    else pane.setAttribute(MISSED, "");
  }
  return any;
}

/** 검색어가 바뀌거나 그린 것이 바뀔 때마다 거른다. 맞는 것이 있는가를 돌려준다. */
export function useFindSettings(root: RefObject<HTMLElement | null>, query: string): boolean {
  const [found, setFound] = useState(true);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setFound(findSettings(el, query));
    if (query.trim() === "") return;
    // 아직 읽는 중이던 묶음이 나중에 그려진다.
    const drawn = new MutationObserver(() => setFound(findSettings(el, query)));
    drawn.observe(el, { childList: true, subtree: true, characterData: true });
    return () => drawn.disconnect();
  }, [root, query]);
  return found;
}
