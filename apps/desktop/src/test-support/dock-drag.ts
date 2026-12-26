// 앱이 쓰는 길로 dockview 탭을 끈다: 포인터 사건(layout/dock-drag.ts). HTML5 끌기 사건(`dragstart` · `drop`)은 앱의 웹뷰에 오지 않으므로
// 시험에서 흘리지 않는다 — 흘리면 앱에서 움직이지 않는 것이 통과한다.
//
// happy-dom 은 레이아웃을 하지 않아 요소의 크기가 0 이고 좌표로 요소를 찾지 못한다. 끄는 동안 포인터 아래의 요소와 그 크기를 정해 준다.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const tabElement = (panelId: string) =>
  document.querySelector<HTMLElement>(`.dv-tab[data-tab-panel-id="${panelId}"]`)!;

/** `panelId` 의 탭. */
export { tabElement };

/** `element` 의 크기와 자리를 정한다. */
export function giveBox(element: HTMLElement, box: Box) {
  const { left, top, width, height } = box;
  Object.defineProperty(element, "offsetWidth", { configurable: true, get: () => width });
  Object.defineProperty(element, "offsetHeight", { configurable: true, get: () => height });
  element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** 누른 뒤 뗄 때까지. 요소를 넘기면 그 요소가 포인터 아래에 있다. */
export function pressTab(source: HTMLElement, init: PointerEventInit = {}) {
  const pointer = { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", ...init };
  let under: Element = source;
  const doc = document as { elementsFromPoint?: unknown; elementFromPoint?: unknown };
  const saved = { all: doc.elementsFromPoint, one: doc.elementFromPoint };
  doc.elementsFromPoint = () => [under];
  doc.elementFromPoint = () => under;
  const fire = (type: string, x: number, y: number) => {
    const target = under.isConnected ? under : document.body;
    target.dispatchEvent(new PointerEvent(type, { ...pointer, clientX: x, clientY: y }));
  };
  fire("pointerdown", 10, 10);
  return {
    move(x: number, y: number, over: Element = under) {
      under = over;
      fire("pointermove", x, y);
    },
    /** 떼고, 브라우저처럼 누른 요소에 click 을 보낸다. */
    up(x: number, y: number) {
      fire("pointerup", x, y);
      if (source.isConnected) source.click();
      doc.elementsFromPoint = saved.all;
      doc.elementFromPoint = saved.one;
    },
  };
}

/**
 * `panelId` 의 탭을 끌어 `target`(그룹이면 그 내용, 요소면 그 요소) 위의 `x` · `y` 에 놓는다. 요소는 창의 왼쪽 위에서 260 × 600 이다.
 * 놓을 자리 표시가 떴는지(`overlay`)를 돌려준다.
 */
export function dragTabOnto(
  panelId: string,
  target: { element: HTMLElement } | HTMLElement,
  { x = 100, y = 300 }: { x?: number; y?: number } = {},
) {
  const content =
    "element" in target
      ? target.element.querySelector<HTMLElement>(".dv-content-container")!
      : target;
  giveBox(content, { left: 0, top: 0, width: 260, height: 600 });
  const press = pressTab(tabElement(panelId));
  press.move(20, 10);
  press.move(x, y, content);
  const overlay = content.querySelector(".dv-drop-target-dropzone") !== null;
  press.up(x, y);
  return { overlay };
}
