// 이 페이지가 그리는 창들: 본 창과 에디터 탭의 새 창(layout/tab-windows.ts). 새 창에는 제 스크립트가 없어 화면을 모두 이 페이지가 움직인다. 그래서
// 전역 `document` · `window` 는 늘 본 창이고, 새 창의 화면을 다루는 코드가 그것을 쓰면 오류 없이 엉뚱한 창에서 일어난다. 앱 코드는 전역 대신 여기서
// 고른다(app-windows.test.ts 가 지킨다):
//
// - 요소가 있으면 그 요소의 `ownerDocument`.
// - 사람이 지금 쓰는 창이면 `currentWindow` · `currentDocument`.
// - 어느 창에서든 일어나는 일을 들으려면 `onEachWindow`.
// - 본 창에만 있는 화면(탭 줄 · 툴 윈도우 · 웰컴)이면 `pageWindow` · `pageDocument`.
// - 만들기(`document.createElement` …)는 전역을 그대로 쓴다. 새 창에 붙이면 브라우저가 옮긴다.

/** 본 창. */
export const pageWindow = globalThis.window;
export const pageDocument = globalThis.document;

type Run = (window: Window) => (() => void) | void;

interface Other {
  offs: (() => void)[];
  raise(): void;
}

/** 열린 새 창. */
const others = new Map<Window, Other>();
/** 본 창을 앞으로 가져오는 길(lsp/window-focus.ts 가 준다). */
let raisePage: () => void = () => {};
const runs = new Map<Run, Map<Window, (() => void) | void>>();
const visibility = new Set<() => void>();
const changes = new Set<() => void>();
/** 마지막으로 사람이 쓴 창. */
let last: Window = pageWindow;

export const allWindows = (): Window[] =>
  pageWindow ? [pageWindow, ...others.keys()] : [...others.keys()];

/** 열린 새 창들. */
export const ownWindows = (): Window[] => [...others.keys()];

/** 이 페이지의 새 창인가. */
export const isOwnWindow = (window: Window): boolean => others.has(window);

/** `doc` 을 가진 이 페이지의 창. 사라졌으면 없다. */
export const windowOf = (doc: Document): Window | undefined =>
  allWindows().find((w) => w.document === doc);

/** 사람이 지금 쓰는 창: 포커스를 가진 창, 없으면 마지막으로 쓴 창. 가려져 있으면 보이는 창이다 — 묻는 것이 안 보이는 창에 뜨지 않게. */
export function currentWindow(): Window {
  if (others.size === 0) return pageWindow;
  if (last.document.hasFocus()) return last;
  const all = allWindows();
  const focused = all.find((w) => w.document.hasFocus());
  if (focused) return focused;
  return isVisible(last) ? last : (all.find(isVisible) ?? last);
}

export const currentDocument = (): Document => currentWindow().document;

/** 사람이 지금 쓰는 창에서 포커스를 가진 요소. */
export const focusedElement = (): Element | null => currentDocument().activeElement;

export const isVisible = (window: Window): boolean => window.document.visibilityState !== "hidden";

/**
 * 사건이 일어난 때를 본 창의 시계(`performance.now()`)로. 사건의 `timeStamp` 는 그 창이 열린 때부터 세므로, 다른 창의 것이나 이 페이지의 시계와
 * 그대로 견주면 새 창이 열린 때만큼 어긋난다.
 */
export function pressedAt({
  timeStamp,
  target,
}: {
  timeStamp: number;
  target?: EventTarget | null;
}): number {
  const node = target as Node | null | undefined;
  const window = (node?.ownerDocument ?? (node as Document | null))?.defaultView ?? pageWindow;
  return timeStamp + (window.performance.timeOrigin - pageWindow.performance.timeOrigin);
}

/** 이 페이지가 그리는 것이 어느 창에서든 보이는가. 본 탭이 가려져도 새 창이 보이면 참이다. */
export const isAnyVisible = (): boolean => allWindows().some(isVisible);

/** 어느 창의 보임이 바뀌거나 창이 생기고 사라질 때마다 부른다. */
export function onVisibilityChange(listener: () => void): () => void {
  visibility.add(listener);
  return () => void visibility.delete(listener);
}

/** 새 창이 생기거나 사라질 때 부른다. */
export function onWindows(listener: () => void): () => void {
  changes.add(listener);
  return () => void changes.delete(listener);
}

const tellChange = () => {
  for (const listener of changes) listener();
  tellVisibility();
};

const tellVisibility = () => {
  for (const listener of visibility) listener();
};

/** 지금 있는 창과 앞으로 생길 창마다 `run` 을 부른다. 돌려준 함수는 그 창이 사라지거나 그만둘 때 불린다. */
export function onEachWindow(run: Run): () => void {
  const undo = new Map<Window, (() => void) | void>();
  runs.set(run, undo);
  for (const w of allWindows()) undo.set(w, run(w));
  return () => {
    runs.delete(run);
    for (const off of undo.values()) off?.();
  };
}

/** 모든 창에서 `type` 을 듣는다. */
export function listenEverywhere<K extends keyof WindowEventMap>(
  type: K,
  listener: (event: WindowEventMap[K]) => void,
  options?: AddEventListenerOptions | boolean,
): () => void {
  return onEachWindow((w) => {
    w.addEventListener(type, listener, options);
    return () => w.removeEventListener(type, listener, options);
  });
}

function watch(window: Window): () => void {
  const used = () => void (last = window);
  const { document } = window;
  window.addEventListener("focus", used, true);
  window.addEventListener("pointerdown", used, true);
  window.addEventListener("keydown", used, true);
  document.addEventListener("visibilitychange", tellVisibility);
  return () => {
    window.removeEventListener("focus", used, true);
    window.removeEventListener("pointerdown", used, true);
    window.removeEventListener("keydown", used, true);
    document.removeEventListener("visibilitychange", tellVisibility);
  };
}
// 화면 없이 도는 시험에는 창이 없다.
if (pageWindow) watch(pageWindow);

/**
 * 전역 `document.activeElement` 가 사람이 쓰는 창의 것으로 답하게 한다. `@develma/ui` 와 react-aria 는 포커스가 제 상자 안에 있는지를 전역
 * `document` 에 묻는다 — 새 창에 뜬 대화상자가 포커스를 잃은 줄 알고 되가져가거나, 닫힐 때 엉뚱한 곳으로 돌려놓는다. 새 창이 열려 있을 때만
 * 바꾼다. 포커스를 가진 요소가 없으면 그들이 견주는 본 창의 body 다.
 */
function shareFocus() {
  let owner: object | null = pageDocument;
  while (owner && !Object.hasOwn(owner, "activeElement")) owner = Object.getPrototypeOf(owner);
  const native = owner && Object.getOwnPropertyDescriptor(owner, "activeElement")?.get;
  if (!native) return;
  let asking = false;
  Object.defineProperty(pageDocument, "activeElement", {
    configurable: true,
    get(): Element | null {
      // `hasFocus` 가 이것으로 답하는 브라우저도 있다(시험의 happy-dom).
      if (asking) return native.call(pageDocument) as Element | null;
      asking = true;
      const { document } = currentWindow();
      asking = false;
      if (document === pageDocument) return native.call(pageDocument) as Element | null;
      const { activeElement } = document;
      return activeElement === document.body ? pageDocument.body : activeElement;
    },
  });
}

/**
 * 새 창의 문서가 본 창의 클래스로 요소를 만들고 견주게 한다. 창마다 `HTMLElement` 가 따로라, 새 창의 문서가 만든 요소는 이 페이지의
 * `instanceof HTMLElement` 를 지나지 못한다 — React 가 새 창에 그린 것을 앱과 라이브러리가 모두 요소가 아니라고 본다. `Document` 는 바꾸지 않는다:
 * 새 창의 문서는 그 창의 것이다.
 */
function shareClasses(window: Window) {
  const to = window as unknown as Record<string, unknown>;
  const from = pageWindow as unknown as Record<string, unknown>;
  // 사람의 마우스 · 키 사건은 브라우저가 그 창의 원래 클래스로 만든다. 이름을 바꿔 두는 것으로는 이 페이지의 `instanceof MouseEvent` 를 지나지
  // 못해, 그것으로 마우스와 손가락을 가르는 라이브러리(React Flow)가 자리를 읽지 못한다. 그 창의 클래스를 이 페이지의 것에 잇는다.
  for (const name of Object.getOwnPropertyNames(pageWindow)) {
    if (!/^([A-Z]\w*)?Event$/.test(name) || to[name] === from[name]) continue;
    const own = (to[name] as { prototype?: object } | undefined)?.prototype;
    const page = (from[name] as { prototype?: object } | undefined)?.prototype;
    if (own && page) Object.setPrototypeOf(own, page);
  }
  for (const name of Object.getOwnPropertyNames(pageWindow))
    if (
      /^(Node|Element|DocumentFragment|ShadowRoot|Text|RadioNodeList|(HTML|SVG)\w*Element|([A-Z]\w*)?Event)$/.test(
        name,
      )
    )
      to[name] = from[name];
  const { document } = window;
  document.createElement = pageDocument.createElement.bind(pageDocument);
  document.createElementNS = pageDocument.createElementNS.bind(
    pageDocument,
  ) as typeof document.createElementNS;
}

/** 창마다 따로인 속성: 신호등 자리와, 떠 있는 것이 바깥을 막는 것. */
const OWN: ReadonlySet<string> = new Set(["data-full-screen", "inert", "aria-hidden"]);

/** `<html>` 과 `<body>` 의 속성(테마 · 크기 · OS)을 본 창과 같게 둔다. 바뀔 때도 따른다. */
function followRoot(window: Window): () => void {
  const pairs = [
    [pageDocument.documentElement, window.document.documentElement],
    [pageDocument.body, window.document.body],
  ] as const;
  const copy = () => {
    // 새 창에 대화상자가 뜨면 react-aria 는 본 창의 body 를 통째로 막는다. 막힌 창에는 까닭이 보이지 않는다 — 그 창은 그대로 쓰게 둔다.
    if (pageDocument.body.inert) pageDocument.body.inert = false;
    for (const [from, to] of pairs) {
      const names = from.getAttributeNames().filter((name) => !OWN.has(name));
      for (const name of to.getAttributeNames())
        if (!names.includes(name)) to.removeAttribute(name);
      for (const name of names) {
        const value = from.getAttribute(name)!;
        if (to.getAttribute(name) !== value) to.setAttribute(name, value);
      }
    }
  };
  copy();
  const observer = new MutationObserver(copy);
  for (const [from] of pairs) observer.observe(from, { attributes: true });
  return () => observer.disconnect();
}

/** 창을 연 뒤에 본 창에 더해진 스타일(나중에 받은 화면의 CSS)도 새 창에 둔다. 열 때 있던 것은 dockview 가 옮긴다. */
function followStyles(window: Window): () => void {
  const { head } = window.document;
  const observer = new MutationObserver((records) => {
    for (const node of records.flatMap((r) => [...r.addedNodes]))
      if (node instanceof Element && node.matches("style, link[rel=stylesheet]"))
        head.append(node.cloneNode(true));
  });
  observer.observe(pageDocument.head, { childList: true });
  return () => observer.disconnect();
}

export const setPageRaiser = (raise: () => void) => void (raisePage = raise);

/** `doc` 의 창을 앞으로 가져온다. 이미 사람이 쓰는 창이면 아무것도 하지 않는다. */
export function raiseWindowOf(doc: Document) {
  if (doc === currentDocument()) return;
  const window = windowOf(doc);
  if (!window) return;
  // 앱이 답하기 전에도 다음 일(포커스 · 새 대화상자)은 그 창의 것이다.
  last = window;
  if (window === pageWindow) raisePage();
  else others.get(window)?.raise();
}

/** 새 창이 생겼다. 돌려준 함수를 창이 사라질 때 부른다. `raise` 는 그 창을 앞으로 가져온다. */
export function addWindow(window: Window, raise: () => void = () => {}): () => void {
  shareClasses(window);
  if (others.size === 0) shareFocus();
  others.set(window, {
    offs: [followRoot(window), followStyles(window), watch(window)],
    raise,
  });
  for (const [run, undo] of runs) undo.set(window, run(window));
  tellChange();
  return () => {
    const known = others.get(window);
    if (!known) return;
    others.delete(window);
    if (others.size === 0) Reflect.deleteProperty(pageDocument, "activeElement");
    if (last === window) last = pageWindow;
    for (const undo of runs.values()) {
      undo.get(window)?.();
      undo.delete(window);
    }
    for (const off of known.offs) off();
    tellChange();
  };
}
