// 키보드 포커스 표시(19-v1-plan V1-45, 10-ui §6). 단추는 ui/button.tsx 가 바깥 링을 준다 — 이것은 그 밖의 포커스 받는 영역(목록 ·
// 트리 · 툴 윈도우 뿌리 · 팝업 목록)이 쓰는 같은 색 · 굵기의 **안쪽** 링이다. 둘레가 스크롤 영역 · dock 의 가장자리라 바깥 링은
// 잘린다.
//
// - `focus-visible` 에만 그린다 — 마우스로 누를 때는 뜨지 않고, 키보드로 오거나(Tab · 화살표) 단축키가 스크립트로 포커스를 옮길 때
//   (`⌘1` 의 keymap/actions.ts `focusToolWindow`) 뜬다. 헤드리스 WebKit 에서 본 것: 마우스로 누른 뒤 화살표를 누르면 그때부터 뜬다
//   (perf/focus-check).
// - 목록의 고른 행 배경(`ui.activeBackground`)은 포커스가 목록 밖으로 나가도 남는다 — 고른 것이지 포커스가 아니다. 포커스가 목록에
//   있는지는 이 링이 알린다.
// - `outline-none` 을 함께 둔다: 브라우저 기본 링(`outline: auto`)을 끄고, `focus-visible` 일 때만 실선을 다시 켠다. Tailwind 4 의
//   `outline-none` 은 `--tw-outline-style` 을 `none` 으로 두어 `outline-2` 만으로는 다시 보이지 않는다 — `outline-solid` 가 필요하다.
//
// 글 칸(input)은 이것을 쓰지 않는다 — 깜박이는 커서가 포커스 표시다. 메뉴 항목(Radix)은 키로 옮긴 항목을 칠한다
// (`data-[highlighted]:bg-ui-active`).

/** 포커스 받는 영역의 안쪽 링. 영역의 클래스에 그대로 넣는다(배치 · 색 클래스와 함께). */
export const FOCUS_RING_INSET =
  "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-accent";
