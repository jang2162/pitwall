// 본 탭이 가려져도 새 창이 제때 움직이게 한다(docs/design/20-project-tabs.md 「에디터 탭의 새 창」).
//
// 새 창의 화면은 본 탭의 스크립트가 움직인다. 본 탭이 가려지면(다른 프로젝트 탭을 앞에 둠 · 최소화) 웹뷰는 그 문서의 타이머를 1초로 늦추고(Windows ·
// macOS) `requestAnimationFrame` 과 크기 · 보임 관찰을 멈춘다. 자동 완성이 1초 뒤에 뜨고 화면이 그려지지 않는다. 타이머를 쓰는 곳은 앱 곳곳과
// 라이브러리(CodeMirror · dockview · 가상 목록)라 저마다 고치지 않고, 전역 함수가 **보이는 창의 것**을 쓰게 한다. 새 창이 없거나 본 탭이 보이면
// 브라우저의 것 그대로다.
//
// 맡긴 창이 사라지거나 가려지면 남은 것을 다시 맡긴다 — 창이 닫히면 그 창의 타이머는 불리지 않은 채 없어진다(자동 저장이 거기 걸려 있을 수 있다).

import { allWindows, isOwnWindow, isVisible, onVisibilityChange, pageWindow } from "./app-windows";

type Callback = (...args: unknown[]) => void;

interface Waiting {
  window: Window;
  /** 그 창이 준 번호. */
  id: number;
  start(window: Window): number;
  stop(window: Window, id: number): void;
}

/** 지금 제때 도는 창. */
const runner = (): Window =>
  isVisible(pageWindow) ? pageWindow : (allWindows().find(isVisible) ?? pageWindow);

function installTimers(page: Window & typeof globalThis) {
  const native = {
    setTimeout: page.setTimeout.bind(page),
    clearTimeout: page.clearTimeout.bind(page),
    setInterval: page.setInterval.bind(page),
    clearInterval: page.clearInterval.bind(page),
    requestAnimationFrame: page.requestAnimationFrame.bind(page),
    cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
  };
  /** 창이 갖고 태어난 함수. 본 창의 것은 아래에서 바꾸므로 적어 둔 것을 쓴다. */
  const of = (w: Window) => (w === page ? native : (w as unknown as typeof native));

  const waiting = new Map<number, Waiting>();
  // 브라우저의 번호와 섞이지 않게 멀리서 센다. 번호를 그대로 돌려주면 다른 창의 같은 번호를 지운다.
  let next = 2 ** 40;

  function wait(make: (key: number) => Pick<Waiting, "start" | "stop">): number {
    const key = next++;
    const entry = make(key);
    const window = runner();
    waiting.set(key, { ...entry, window, id: entry.start(window) });
    return key;
  }
  function cancel(key: unknown, fallback: (id: number) => void) {
    const entry = typeof key === "number" ? waiting.get(key) : undefined;
    if (!entry) return void fallback(key as number);
    waiting.delete(key as number);
    entry.stop(entry.window, entry.id);
  }

  const timeout = (run: TimerHandler, ms = 0, ...args: unknown[]): number => {
    if (runner() === page && allWindows().length === 1)
      return native.setTimeout(run as Callback, ms, ...args) as unknown as number;
    const due = performance.now() + ms;
    return wait((key) => ({
      start: (w) =>
        of(w).setTimeout(
          () => {
            waiting.delete(key);
            (run as Callback)(...args);
          },
          Math.max(0, due - performance.now()),
        ) as unknown as number,
      stop: (w, id) => of(w).clearTimeout(id),
    }));
  };
  const interval = (run: TimerHandler, ms = 0, ...args: unknown[]): number =>
    // 새 창이 없을 때 건 것도 나중에 열린 창으로 옮길 수 있어야 한다.
    wait(() => ({
      start: (w) => of(w).setInterval(() => (run as Callback)(...args), ms) as unknown as number,
      stop: (w, id) => of(w).clearInterval(id),
    }));
  const frame = (run: FrameRequestCallback): number =>
    wait((key) => ({
      start: (w) =>
        of(w).requestAnimationFrame((at) => {
          waiting.delete(key);
          // 창마다 시계의 0 이 다르다.
          run(at + w.performance.timeOrigin - page.performance.timeOrigin);
        }),
      stop: (w, id) => of(w).cancelAnimationFrame(id),
    }));

  Object.assign(page, {
    setTimeout: timeout,
    clearTimeout: (id?: number) => cancel(id, native.clearTimeout),
    setInterval: interval,
    clearInterval: (id?: number) => cancel(id, native.clearInterval),
    requestAnimationFrame: frame,
    cancelAnimationFrame: (id: number) => cancel(id, native.cancelAnimationFrame),
  });

  return () => {
    const to = runner();
    for (const entry of waiting.values()) {
      if (entry.window === to) continue;
      if (entry.window === page || isOwnWindow(entry.window)) entry.stop(entry.window, entry.id);
      entry.window = to;
      entry.id = entry.start(to);
    }
  };
}

type Observer = ResizeObserver | IntersectionObserver;

/** 관찰을 요소가 있는 창에 맡긴다. 관찰은 그것을 만든 창이 그려질 때만 불린다. */
function installObserver(page: Window, name: "ResizeObserver" | "IntersectionObserver") {
  const Native = (page as unknown as Record<string, new (...args: unknown[]) => Observer>)[name];
  if (!Native) return () => {};
  const live = new Set<WeakRef<Bridged>>();
  const windowOf = (el: Element): Window => {
    const w = el.ownerDocument.defaultView;
    return w && isOwnWindow(w) ? w : page;
  };

  class Bridged {
    private readonly parts = new Map<Window, Observer>();
    private readonly targets = new Map<Element, { window: Window; options: unknown }>();
    private readonly own: Observer;
    private readonly self = new WeakRef(this as Bridged);
    constructor(
      private readonly run: (entries: unknown[], observer: unknown) => void,
      private readonly init?: unknown,
    ) {
      this.own = this.part(page);
    }
    private part(w: Window): Observer {
      let part = this.parts.get(w);
      if (!part) {
        const Class = w === page ? Native! : (w as unknown as Record<string, typeof Native>)[name]!;
        part = new Class((entries: unknown[]) => this.run(entries, this), this.init);
        this.parts.set(w, part);
      }
      return part;
    }
    get root() {
      return (this.own as IntersectionObserver).root;
    }
    get rootMargin() {
      return (this.own as IntersectionObserver).rootMargin;
    }
    get thresholds() {
      return (this.own as IntersectionObserver).thresholds;
    }
    observe(el: Element, options?: unknown) {
      const window = windowOf(el);
      const before = this.targets.get(el);
      if (before && before.window !== window) this.parts.get(before.window)?.unobserve(el);
      this.targets.set(el, { window, options });
      live.add(this.self);
      (this.part(window) as ResizeObserver).observe(el, options as ResizeObserverOptions);
    }
    unobserve(el: Element) {
      const at = this.targets.get(el);
      this.targets.delete(el);
      if (at) this.parts.get(at.window)?.unobserve(el);
      if (this.targets.size === 0) live.delete(this.self);
    }
    disconnect() {
      this.targets.clear();
      live.delete(this.self);
      for (const part of this.parts.values()) part.disconnect();
    }
    takeRecords() {
      return [...this.parts.values()].flatMap((p) => (p as IntersectionObserver).takeRecords());
    }
    rehome() {
      for (const [el, { window, options }] of this.targets)
        if (windowOf(el) !== window) this.observe(el, options);
      for (const w of this.parts.keys()) if (w !== page && !isOwnWindow(w)) this.parts.delete(w);
    }
  }
  Object.assign(page, { [name]: Bridged });

  return () => {
    for (const ref of live) {
      const observer = ref.deref();
      if (observer) observer.rehome();
      else live.delete(ref);
    }
  };
}

let rehome: (() => void) | undefined;

/** 앱의 다른 모듈보다 먼저 부른다 — 라이브러리가 전역 함수를 먼저 잡아 두면 바꾼 것이 닿지 않는다. */
export function installPageClock() {
  if (rehome) return;
  const all = [
    installTimers(pageWindow),
    installObserver(pageWindow, "ResizeObserver"),
    installObserver(pageWindow, "IntersectionObserver"),
  ];
  rehome = () => all.forEach((run) => run());
  onVisibilityChange(rehome);
}

/** 요소가 창을 옮긴 뒤에 부른다. 보임이 그대로면 관찰을 옮길 계기가 없다. */
export const settleAfterMove = () => rehome?.();
