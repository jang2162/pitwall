// 공용 툴팁의 층(10-ui §5.1 「호버 0.5s」 · §6 「툴팁」). 툴팁을 다는 요소는 `data-tooltip` 속성만 갖고(React 는 ui/tooltip.tsx 의
// `Tooltip` · 공용 `Button`, React 밖에서 DOM 으로 만드는 단추는 `setTooltip`), 여닫기 · 자리 · 그리기는 창에 하나인 이 층이
// 한다(`installTooltips` — main.tsx). 두 길의 지연 · 모양 · 닫는 규칙이 갈라지지 않고, 단추가 수천 개여도 단추마다 드는 것이 없다.
//
// - 네이티브 `title` 대신 쓰는 까닭: `title` 툴팁은 OS · 웹뷰가 그려 지연 · 모양 · 자리를 정할 수 없고, 앱 창에서 뜨지 않는다는
//   보고가 있었으며, 어느 브라우저도 키보드 포커스에는 띄우지 않는다. 이것으로 바꾼 자리에서는 `title` 을 걷는다 — 둘이 함께 뜨지 않게.
// - 마우스를 올리고 `TOOLTIP_DELAY_MS` 뒤에 뜬다. 하나가 떠 있다가 `TOOLTIP_SKIP_DELAY_MS` 안에 옆 단추로 옮기면 곧바로 뜬다.
//   누르면 닫히고(기다리던 것도 버린다) 그 단추를 떠날 때까지 다시 뜨지 않는다. 단추를 누른 채 움직이는 동안(끌기)에도 뜨지 않는다.
// - 키보드로 온 포커스에는 곧바로 뜨고, 다른 곳을 누르거나 마우스를 움직이면 닫힌다. 「키보드로 왔는가」 는 마지막 입력이 키였는지로
//   가른다. `:focus-visible` 로는 가르지 못한다 — 메뉴를 마우스로 닫아 포커스가 트리거로 돌아온 것도 WebKit 은 참이라 한다
//   (앞서 마우스로 단추를 누른 적이 없으면 — perf/tooltip-check).
// - Esc 는 툴팁을 닫을 뿐 사건을 건드리지 않는다(`preventDefault` · 전파 막기 없음). 대화상자 · 자동완성 · 「커서 하나로」
//   (`yieldsToHandled`)가 같은 Esc 로 닫힌다. 한글 조합 중의 Esc 도 그대로 지나가 조합만 취소한다(ui/ime.ts 의 규칙은 받는 쪽의
//   것이다). 부품 라이브러리의 툴팁을 쓰지 않는 까닭이 이것이다 — 대화상자와 같은 층 묶음의 맨 위에 서서 첫 Esc 를 가져간다.
// - 꺼진 단추에도 뜬다 — 앱의 WebKit 은 꺼진 단추에도 pointer 사건을 보낸다(perf/tooltip-check). 꺼진 까닭을 툴팁에 두는 단추가 있다.
// - 몸은 body 에 붙어 패널 경계에 잘리지 않고 창 안 겹침 위에 그려진다(styles.css 「창 위에 뜨는 층」). 마우스를 받지 않는다 — 받으면
//   옆 단추를 덮는다.
// - 늘 창 안에 있다. 정한 쪽에 자리가 없으면 반대쪽, 옆으로 띄우는 것은 양옆이 다 좁으면 위 · 아래로 넘기고, 어디에도 없으면 창
//   안으로 밀어 넣는다. 길이를 모르는 글(오류 글)은 줄 수를 막고 끝에 「…」 를 보인다 — 마우스를 받지 않아 스크롤할 수 없으므로,
//   길 수 있는 글은 온전히 읽을 자리를 따로 둔다.
// - 화면 낭독기에는 이름에 없는 것만 설명(`aria-describedby`)으로 준다 — 글이 이름과 같으면 단축키만, 단축키도 없으면 아무것도.
//   같은 글을 이름과 설명으로 두 번 읽지 않게.

import { autoUpdate, computePosition, flip, offset, type Placement, shift } from "@floating-ui/dom";
import { onEachWindow, pageDocument } from "../window/app-windows";

/** 마우스를 올린 뒤 뜨기까지(10-ui §5.1 「호버 0.5s」). */
export const TOOLTIP_DELAY_MS = 500;
/** 툴팁이 뜬 단추를 떠난 뒤 이 안에 다른 단추에 올리면 지연 없이 뜬다. */
export const TOOLTIP_SKIP_DELAY_MS = 300;

export type TooltipSide = "top" | "right" | "bottom" | "left";

export interface TooltipOptions {
  /** 이름 뒤에 흐리게 붙는 단축키(키맵의 첫 단축키 글 — `shortcuts(action)[0]?.text`). */
  shortcut?: string | undefined;
  /** 뜨는 쪽. 없으면 아래. */
  side?: TooltipSide | undefined;
  /** 툴팁이 덮지 않을 조상의 선택자. 없으면 그 요소만 덮지 않는다. 글 바로 밑에 단추가 딸린 행처럼 함께 읽을 것이 있을 때 준다. */
  around?: string | undefined;
}

const LABEL = "data-tooltip";
const SHORTCUT = "data-tooltip-shortcut";
const SIDE = "data-tooltip-side";
const AROUND = "data-tooltip-around";

/** 툴팁을 다는 속성. `label` 의 줄바꿈은 그대로 보인다. 비었으면 아무것도 달지 않는다. */
export function tooltipAttributes(
  label: string | undefined,
  { shortcut, side, around }: TooltipOptions = {},
): Record<string, string> {
  if (!label) return {};
  return {
    [LABEL]: label,
    ...(shortcut && { [SHORTCUT]: shortcut }),
    ...(side && { [SIDE]: side }),
    ...(around && { [AROUND]: around }),
  };
}

/** React 밖에서 만든 요소에 툴팁을 단다(다시 부르면 바꾼다 — 떠 있는 툴팁도 따라 바뀐다). */
export function setTooltip(el: Element, label: string | undefined, options?: TooltipOptions) {
  const attributes = tooltipAttributes(label, options);
  for (const name of [LABEL, SHORTCUT, SIDE, AROUND]) {
    const value = attributes[name];
    if (value === undefined) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
}

const BODY_ID = "pw-tooltip";
const SHORTCUT_ID = "pw-tooltip-shortcut";
const BODY_CLASS =
  "pointer-events-none fixed top-0 left-0 flex w-max max-w-[min(360px,calc(100vw-8px))] items-baseline gap-2 rounded-sm border border-ui-border bg-ui-panel px-1.5 py-0.5 text-ui-sm text-ui-foreground shadow-md select-none";

/** 보이는 줄 수의 상한. 낮은 창에서는 더 줄인다(`Shown.lines`). */
const MAX_LINES = 16;
/** 요소와의 사이 · 창 가장자리와의 사이. */
const GAP = 4;

/** 차례로 넘겨 볼 자리. 옆에서 위 · 아래로 넘어가면 넓은 요소의 가운데가 아니라 글이 시작하는 쪽에 맞춘다. */
const FALLBACKS: Record<TooltipSide, Placement[]> = {
  bottom: ["top"],
  top: ["bottom"],
  right: ["left", "top-start", "bottom-start"],
  left: ["right", "top-start", "bottom-start"],
};

/** 수정 키만 누른 것은 「키보드로 옮겼다」 가 아니다 — `⌘` 를 누른 채 마우스를 쓰거나 다른 앱으로 간다. */
const MODIFIERS: ReadonlySet<string> = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

const words = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** 요소의 접근 이름(툴팁이 이름을 되풀이하는지 가르는 만큼만). */
function nameOf(el: Element): string {
  const by = el.getAttribute("aria-labelledby");
  if (by)
    return words(
      by
        .split(/\s+/)
        .map((id) => el.ownerDocument.getElementById(id)?.textContent)
        .join(" "),
    );
  return (
    words(el.getAttribute("aria-label")) ||
    words(el.textContent) ||
    words(el.querySelector("[aria-label]")?.getAttribute("aria-label"))
  );
}

function anchorOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest(`[${LABEL}]`) : null;
}

/** 떠 있는 툴팁 하나. */
class Shown {
  private readonly body = document.createElement("div");
  private readonly label = document.createElement("span");
  private readonly shortcut = document.createElement("span");
  /** 툴팁이 비켜 갈 상자. */
  private readonly box: Element;
  private readonly stops: (() => void)[] = [];
  private described: string | undefined;

  constructor(
    readonly anchor: Element,
    readonly by: "hover" | "focus",
    /** 요소가 사라졌거나 툴팁을 걷었다. */
    private readonly gone: () => void,
  ) {
    const { body, label, shortcut } = this;
    const around = anchor.getAttribute(AROUND);
    this.box = (around && anchor.closest(around)) || anchor;
    body.id = BODY_ID;
    body.setAttribute("role", "tooltip");
    body.setAttribute("data-pw-tooltip", "");
    body.className = BODY_CLASS;
    label.setAttribute("data-pw-tooltip-label", "");
    label.className = "line-clamp-16 min-w-0 break-words whitespace-pre-line";
    shortcut.id = SHORTCUT_ID;
    shortcut.setAttribute("data-pw-tooltip-shortcut", "");
    shortcut.className = "flex-none text-ui-muted-foreground";
    this.fill();
    anchor.ownerDocument.body.append(body);
    this.stops.push(
      autoUpdate(this.box, body, () => void this.place(), { ancestorScroll: false }),
      // 떠 있는 동안 글이 바뀐다(켜고 끄는 단추의 이름, http/http-runner.ts 가 푼 URL).
      watch(anchor, { attributeFilter: [LABEL, SHORTCUT, SIDE, "aria-label"] }, () => {
        if (!anchor.hasAttribute(LABEL)) this.gone();
        else {
          this.fill();
          void this.place();
        }
      }),
      // 에디터 거터의 단추는 줄이 바뀔 때마다 새로 만들어진다 — 떨어져 나간 요소의 툴팁을 남기지 않는다.
      watch(anchor.ownerDocument, { childList: true, subtree: true }, () => {
        if (!anchor.isConnected) this.gone();
      }),
    );
  }

  private fill() {
    const { anchor, body, label, shortcut } = this;
    const text = anchor.getAttribute(LABEL) ?? "";
    const key = anchor.getAttribute(SHORTCUT);
    label.textContent = text;
    shortcut.textContent = key;
    body.replaceChildren(label, ...(key ? [shortcut] : []));
    const repeats = words(text) === nameOf(anchor);
    this.describe(repeats ? (key ? SHORTCUT_ID : undefined) : BODY_ID);
  }

  /** 요소의 `aria-describedby` 에 `id` 를 더한다. 요소가 제 설명을 가졌으면 그 뒤에. */
  private describe(id: string | undefined) {
    if (id === this.described) return;
    const { anchor } = this;
    const ids = (anchor.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter((x) => x !== "" && x !== this.described);
    if (id) ids.push(id);
    this.described = id;
    if (ids.length > 0) anchor.setAttribute("aria-describedby", ids.join(" "));
    else anchor.removeAttribute("aria-describedby");
  }

  /** 요소의 위 · 아래 가운데 넓은 쪽에 들어가는 줄 수. */
  private lines(): number {
    const { body, label, box } = this;
    const line = Number.parseFloat(getComputedStyle(label).lineHeight) || 18;
    const chrome = body.offsetHeight - label.offsetHeight;
    const { top, bottom } = box.getBoundingClientRect();
    const room =
      Math.max(top, box.ownerDocument.defaultView!.innerHeight - bottom) - 2 * GAP - chrome;
    return Math.min(MAX_LINES, Math.max(1, Math.floor(room / line)));
  }

  private async place() {
    const { anchor, body, label, box } = this;
    const side = (anchor.getAttribute(SIDE) as TooltipSide | null) ?? "bottom";
    label.style.setProperty("-webkit-line-clamp", String(this.lines()));
    const { x, y, placement } = await computePosition(box, body, {
      strategy: "fixed",
      placement: side,
      middleware: [
        offset(GAP),
        // 띄우는 쪽의 자리만 본다 — 그 옆으로 넘치는 것은 `shift` 가 민다.
        flip({ padding: GAP, crossAxis: false, fallbackPlacements: FALLBACKS[side] }),
        shift({ padding: GAP, crossAxis: true }),
      ],
    });
    body.style.left = `${x}px`;
    body.style.top = `${y}px`;
    body.dataset["side"] = placement.split("-")[0];
  }

  close() {
    for (const stop of this.stops) stop();
    this.describe(undefined);
    this.body.remove();
  }
}

function watch(target: Node, options: MutationObserverInit, changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(target, options);
  return () => observer.disconnect();
}

/**
 * 요소가 아니라 화면의 자리에 다는 툴팁(캔버스에 그린 터미널 링크). 여닫을 때를 부르는 쪽이 안다 — 돌려준 함수가 걷는다. 지연과 모양은
 * 위의 층과 같다.
 */
export function tooltipAt(box: DOMRectReadOnly, text: string): () => void {
  const body = document.createElement("div");
  const timer = setTimeout(() => {
    body.setAttribute("role", "tooltip");
    body.setAttribute("data-pw-tooltip", "");
    // 주소와 경로에는 빈칸이 없다 — 아무 데서나 꺾는다.
    body.className = `${BODY_CLASS} break-all whitespace-pre-line`;
    body.textContent = text;
    pageDocument.body.append(body);
    void computePosition({ getBoundingClientRect: () => box }, body, {
      strategy: "fixed",
      placement: "bottom-start",
      middleware: [offset(GAP), flip({ padding: GAP }), shift({ padding: GAP })],
    }).then(({ x, y }) => {
      body.style.left = `${x}px`;
      body.style.top = `${y}px`;
    });
  }, TOOLTIP_DELAY_MS);
  return () => {
    clearTimeout(timer);
    body.remove();
  };
}

/** 창에 툴팁 층을 단다. 창마다 한 번(main.tsx). 걷는 함수를 돌려준다(시험). */
export function installTooltips(): () => void {
  let shown: Shown | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 마우스가 있는 요소. 누른 뒤에도 남겨, 떠날 때까지 다시 띄우지 않는다. */
  let hovered: Element | null = null;
  /** 올려서 뜬 툴팁을 떠난 때. */
  let leftAt = Number.NEGATIVE_INFINITY;
  /** 마지막 입력이 키였는가. */
  let byKey = false;
  let at: { x: number; y: number } | undefined;

  const hide = () => {
    clearTimeout(timer);
    timer = undefined;
    shown?.close();
    shown = undefined;
  };
  const show = (anchor: Element, by: "hover" | "focus") => {
    hide();
    if (anchor.isConnected && anchor.hasAttribute(LABEL)) shown = new Shown(anchor, by, hide);
  };
  /** 마우스가 `anchor`(없으면 툴팁 없는 곳)로 왔다. */
  const enter = (anchor: Element | null) => {
    if (anchor === hovered) return;
    if (shown?.by === "hover") leftAt = performance.now();
    hovered = anchor;
    // 포커스로 뜬 것은 마우스가 실제로 움직였을 때 걷는다(`pointermove`).
    if (shown?.by !== "focus") hide();
    if (!anchor) return;
    if (performance.now() - leftAt < TOOLTIP_SKIP_DELAY_MS) show(anchor, "hover");
    else timer = setTimeout(() => show(anchor, "hover"), TOOLTIP_DELAY_MS);
  };

  const listeners = {
    pointermove(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      // WebKit 은 마우스가 가만히 있어도 화면이 바뀌면 이 사건을 만들어 보낸다. 그것으로 열거나 닫지 않는다.
      if (at?.x === e.clientX && at.y === e.clientY) return;
      at = { x: e.clientX, y: e.clientY };
      byKey = false;
      const anchor = anchorOf(e.target);
      if (e.buttons !== 0) {
        hide();
        if (anchor !== hovered) hovered = null;
        return;
      }
      if (shown?.by === "focus") hide();
      enter(anchor);
    },
    // 마우스가 가만히 있는데 아래 것이 바뀌었다(스크롤 · 덮은 대화상자) — 떠난 것만 본다.
    pointerover(e: PointerEvent) {
      if (anchorOf(e.target) !== hovered) enter(null);
    },
    pointerout(e: PointerEvent) {
      if (e.relatedTarget === null) enter(null);
    },
    pointerdown(e: PointerEvent) {
      byKey = false;
      hide();
      hovered = anchorOf(e.target);
    },
    // 키(Enter · Space)로 누른 것.
    click: hide,
    keydown(e: KeyboardEvent) {
      if (MODIFIERS.has(e.key)) return;
      byKey = true;
      if (e.key === "Escape") hide();
    },
    focusin(e: FocusEvent) {
      if (byKey && e.target instanceof Element && e.target.hasAttribute(LABEL))
        show(e.target, "focus");
    },
    focusout(e: FocusEvent) {
      if (shown?.by === "focus" && shown.anchor === e.target) hide();
    },
    scroll(e: Event) {
      if (shown && e.target instanceof Node && e.target.contains(shown.anchor)) hide();
    },
    // 창이 포커스를 잃었다(요소의 `blur` 도 여기로 온다). 돌아올 때 브라우저가 포커스를 다시 알린다 — 그것으로 띄우지 않는다.
    blur(e: Event) {
      if (e.target instanceof Node) return;
      byKey = false;
      hide();
    },
  };
  const all = Object.entries(listeners) as [string, EventListener][];
  const stop = onEachWindow((w) => {
    for (const [type, listener] of all) w.addEventListener(type, listener, { capture: true });
    return () => {
      for (const [type, listener] of all) w.removeEventListener(type, listener, { capture: true });
      if (shown?.anchor.ownerDocument === w.document) hide();
    };
  });
  return () => {
    stop();
    hide();
  };
}
