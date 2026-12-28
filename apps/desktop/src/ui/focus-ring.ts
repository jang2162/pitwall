// 키보드 포커스 표시(19-v1-plan V1-45, 10-ui 「접근성 · 기타」). 단추는 ui/button.tsx 가 바깥 링을 준다 — 이것은 그 밖의 포커스 받는 영역(목록 ·
// 트리 · 툴 윈도우 뿌리 · 팝업 목록)이 쓰는 **안쪽** 링이다. 둘레가 스크롤 영역 · dock(`overflow: hidden`)의 가장자리라 바깥 링은 잘린다.
//
// - 칸의 링은 1px 이고 강조색을 반만 섞는다(styles.css `--app-focus-*`). 칸은 넓어서 단추와 같은 링이면 너무 세다(주인 결정). 대비가
//   3:1 에 못 미치는 것을 알고 고른 값이다. macOS 의 「대비 증가」 에서는 2px 강조색이다.
// - 가장자리에서 1px 들인다. 카드의 테두리(`.pw-cards .dv-groupview::after`)가 창의 맨 가장자리 1px 을 덮는다.
// - 프로젝트 탭은 단추라 단추의 굵기 · 색(`FOCUS_RING_STRONG`)이다.
//
// - `focus-visible` 에만 그린다 — 마우스로 누를 때는 뜨지 않고, 키보드로 오거나(Tab · 화살표) 단축키가 스크립트로 포커스를 옮길 때
//   (`⌘1` 의 keymap/actions.ts `focusToolWindow`) 뜬다. 헤드리스 WebKit 에서 본 것: 마우스로 누른 뒤 화살표를 누르면 그때부터 뜬다
//   (perf/focus-check).
// - 목록의 고른 행 배경(`ui.activeBackground`)은 포커스가 목록 밖으로 나가도 남는다 — 고른 것이지 포커스가 아니다. 포커스가 목록에
//   있는지는 이 링이 알린다.
// - 링은 `outline` 이 아니라 위에 얹은 겹(`::after`, `z-10`)의 테두리다. 요소 자신의 outline 은 위치를 가진 자식(가상 목록의
//   행 — `absolute`)보다 먼저 그려져 고른 행 · 마우스 올린 행의 배경에 가려졌다(V1-45 리뷰 R1). 겹은 마우스를 받지 않는다.
// - 스크롤 영역은 겹이 내용과 함께 밀려 올라가므로 링을 영역이 아니라 감싸개(`FOCUS_FRAME`)에 그린다 — 감싸개는 스크롤하지 않고,
//   바로 안의 자식이 `focus-visible` 이면 링을 그린다. 스크롤 영역에는 `FOCUS_FRAME_CHILD`(브라우저 링만 끈다)를 준다.
//
// 글 칸(input)은 이것을 쓰지 않는다 — 칸 · 칸의 줄 테두리를 accent 로 바꾼다(`focus:border-ui-accent`, 테두리가 칸을 둘러싼
// 줄에 있으면 그 줄의 `has-[>input:focus]:border-ui-accent`).

const OVERLAY =
  "after:pointer-events-none after:absolute after:z-10 after:hidden after:rounded-[inherit]";
const RING = `${OVERLAY} after:inset-(--app-focus-inset) after:border-(length:--app-focus-width) after:border-(color:--app-focus-line)`;

/** 스크롤하지 않는 포커스 영역(툴 윈도우 뿌리 · 팝업 목록)의 안쪽 링. 영역의 클래스에 그대로 넣는다 — `relative` 를 포함한다. */
export const FOCUS_RING_INSET = `relative outline-none ${RING} focus-visible:after:block`;

/** 바깥 링이 잘리는 단추의 안쪽 링. */
export const FOCUS_RING_STRONG = `relative outline-none ${OVERLAY} after:inset-0 after:border-2 after:border-ui-accent focus-visible:after:block`;

/** 테두리를 이미 가진 목록 · 줄의 1px 링. 색은 칸의 링과 같다. */
export const FOCUS_RING_THIN =
  "outline-none focus-visible:ring-1 focus-visible:ring-(--app-focus-line)";

/** 스크롤 영역을 감싸는 요소의 클래스. 바로 안의 자식이 `focus-visible` 이면 그 둘레(= 자식의 둘레)에 안쪽 링을 그린다. */
export const FOCUS_FRAME = `relative ${RING} has-[>:focus-visible]:after:block`;

/** `FOCUS_FRAME` 바로 안의 스크롤 영역에 준다 — 브라우저 링만 끈다(링은 감싸개가 그린다). */
export const FOCUS_FRAME_CHILD = "outline-none";
