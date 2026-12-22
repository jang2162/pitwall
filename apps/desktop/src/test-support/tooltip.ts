// 요소에 달린 공용 툴팁의 글을 읽는 시험 도움. 툴팁이 뜨고 닫히는 것(지연 · 포커스 · 꺼진 단추 · Esc)은 ui/tooltip.test.tsx 가 본다 —
// 여기는 그 자리에 어떤 글이 달렸는지다. 층(ui/tooltip-dom.ts)이 읽는 속성을 그대로 읽는다.

/** 「이름 (단축키)」 꼴의 툴팁 글 — 단축키가 없으면 이름만, 툴팁이 없으면 `null`. */
export function tooltipOf(el: Element): string | null {
  const label = el.getAttribute("data-tooltip");
  const key = el.getAttribute("data-tooltip-shortcut");
  return label !== null && key ? `${label} (${key})` : label;
}
