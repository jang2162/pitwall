// 본 탭이 가려져도 새 창이 제때 움직이게 한다(docs/design/20-project-tabs.md 「본 탭이 가려졌을 때」).
//
// 새 창의 화면은 본 탭의 스크립트가 움직인다. 본 탭이 가려지면(다른 프로젝트 탭을 앞에 둠 · 최소화) 웹뷰는 그 문서의 타이머를 1초로 늦추고
// `requestAnimationFrame` 과 크기 · 보임 관찰을 멈춘다. 자동 완성이 1초 뒤에 뜨고 화면이 그려지지 않는다. 타이머를 쓰는 곳은 앱 곳곳과
// 라이브러리(CodeMirror · dockview · 가상 목록)라 저마다 고치지 않고, 전역 함수가 **보이는 창의 것**을 쓰게 한다.
//
// - **타이머와 프레임은 첫 새 창이 열릴 때 바꿔 끼운다.** 새 창을 쓰지 않으면 브라우저의 함수 그대로다. 그 전에 걸어 둔 것은 본 창에 남아, 본 탭이
//   가려지면 늦어질 뿐 사라지지 않는다. 전역 함수를 처음에 잡아 두는 라이브러리(react-dom · scheduler)의 것도 그렇다.
// - **관찰은 처음부터 갈라 둔다.** 편집기 · 도킹의 관찰은 만들어질 때 한 번 생겨 그 요소가 새 창으로 옮겨진 뒤까지 산다. 열릴 때 바꿔 끼우면 이미 있는
//   관찰은 본 창의 것으로 남아, 본 탭이 가려진 동안 새 창의 크기를 놓친다. 브라우저의 클래스를 물려받아 새 창이 없는 동안 하는 일은 무엇을 보는지
//   적는 것뿐이다.
// - 맡긴 창이 사라지면 남은 것을 다시 맡긴다 — 창이 닫히면 그 창의 타이머는 불리지 않은 채 없어진다(자동 저장이 거기 걸려 있을 수 있다).
// - **우리가 준 번호는 브라우저에 넘기지 않는다.** 번호는 창마다 따로 세므로 다른 창에 넘기면 남의 것이 지워진다. 끝난 것을 다시 지우는 정리 함수는
//   흔하다. 우리 번호는 32비트 안의 먼 구간(`FIRST` 부터)이다 — 브라우저는 번호를 32비트로 잘라, 더 큰 번호는 작은 남의 번호가 된다.

import { isOwnWindow, isVisible, onVisibilityChange, ownWindows, pageWindow } from "./app-windows";

type Callback = (...args: unknown[]) => void;

interface Entry {
  window: Window;
  /** 그 창이 준 번호. */
  id: number;
  /** 새 창을 짚어 건 것(`view.win.requestAnimationFrame`). 그 창이 사라질 때만 옮긴다. */
  fixed: boolean;
  start(window: Window): number;
  stop(window: Window, id: number): void;
}

const FIRST = 2 ** 30;
const LAST = 2 ** 31 - 1;
const isOurs = (id: unknown): id is number => typeof id === "number" && id >= FIRST && id <= LAST;

/** 지금 제때 도는 창. */
const runner = (): Window =>
  isVisible(pageWindow) ? pageWindow : (ownWindows().find(isVisible) ?? pageWindow);

const NAMES = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;
type Native = Record<(typeof NAMES)[number], (...args: unknown[]) => number>;

function createTimers(page: Window) {
  /** 창마다 갖고 태어난 함수. */
  const natives = new WeakMap<Window, Native>();
  const of = (w: Window) => {
    take(w);
    return natives.get(w)!;
  };
  const waiting = new Map<number, Entry>();
  let next = FIRST;

  function wait(on: Window | undefined, make: (key: number) => Pick<Entry, "start" | "stop">) {
    const key = next;
    next = next === LAST ? FIRST : next + 1;
    const entry = make(key);
    const window = on ?? runner();
    waiting.set(key, { ...entry, window, fixed: on !== undefined, id: entry.start(window) });
    return key;
  }

  /** `on` 은 새 창을 짚어 부른 것이면 그 창이다. */
  function functions(on: Window | undefined): Native {
    const timer =
      (name: "setTimeout" | "setInterval", stop: "clearTimeout" | "clearInterval") =>
      (run: unknown, ms: unknown = 0, ...args: unknown[]): number => {
        const once = name === "setTimeout";
        const delay = Number(ms) || 0;
        const due = performance.now() + delay;
        return wait(on, (key) => ({
          start: (w) =>
            of(w)[name](
              () => {
                if (once) waiting.delete(key);
                (run as Callback)(...args);
              },
              once ? Math.max(0, due - performance.now()) : delay,
            ),
          stop: (w, id) => void of(w)[stop](id),
        }));
      };
    // 타이머와 프레임의 번호는 서로 겹치지 않는다. 브라우저의 번호는 본 창에서만 나온다 — 새 창의 함수는 처음부터 우리 것이다.
    const clear =
      (name: "clearTimeout" | "clearInterval" | "cancelAnimationFrame") =>
      (id: unknown): number => {
        if (!isOurs(id)) return of(page)[name](id);
        const entry = waiting.get(id);
        waiting.delete(id);
        entry?.stop(entry.window, entry.id);
        return 0;
      };
    return {
      setTimeout: timer("setTimeout", "clearTimeout"),
      clearTimeout: clear("clearTimeout"),
      setInterval: timer("setInterval", "clearInterval"),
      clearInterval: clear("clearInterval"),
      requestAnimationFrame: (run) =>
        wait(on, (key) => ({
          start: (w) =>
            of(w).requestAnimationFrame((at: number) => {
              waiting.delete(key);
              // 창마다 시계의 0 이 다르다.
              const shift = w.performance.timeOrigin - page.performance.timeOrigin;
              (run as Callback)(at + shift);
            }),
          stop: (w, id) => void of(w).cancelAnimationFrame(id),
        })),
      cancelAnimationFrame: clear("cancelAnimationFrame"),
    };
  }

  /** 그 창의 함수를 바꿔 끼운다. 이미 했으면 아무것도 하지 않는다. */
  function take(w: Window) {
    if (natives.has(w)) return;
    const from = w as unknown as Native;
    natives.set(w, Object.fromEntries(NAMES.map((name) => [name, from[name].bind(w)])) as Native);
    Object.assign(w, functions(w === page ? undefined : w));
  }

  return {
    take,
    rehome() {
      const to = runner();
      for (const entry of waiting.values()) {
        const gone = entry.window !== page && !isOwnWindow(entry.window);
        if (entry.window === to || (entry.fixed && !gone)) continue;
        if (!gone) entry.stop(entry.window, entry.id);
        entry.window = to;
        entry.fixed = false;
        entry.id = entry.start(to);
      }
    },
  };
}

type Observer = ResizeObserver & IntersectionObserver;
type ObserverClass = new (run: Callback, init?: unknown) => Observer;

/** 관찰을 요소가 있는 창에 맡긴다. 관찰은 그것을 만든 창이 그려질 때만 불린다. */
function splitObserver(page: Window, name: "ResizeObserver" | "IntersectionObserver") {
  const Native = (page as unknown as Record<string, ObserverClass | undefined>)[name];
  if (!Native) return () => {};
  const live = new Set<WeakRef<Split>>();
  const windowOf = (el: Element): Window => {
    const w = el.ownerDocument.defaultView;
    return w && isOwnWindow(w) ? w : page;
  };

  // 본 창의 요소는 브라우저의 관찰 그대로 본다.
  class Split extends Native {
    readonly #run: Callback;
    readonly #init: unknown;
    /** 새 창마다의 관찰. */
    readonly #parts = new Map<Window, Observer>();
    /** 요소를 붙들지 않는다 — 브라우저의 관찰도 사라진 요소를 놓아준다. */
    readonly #at = new WeakMap<Element, { window: Window; options: unknown }>();
    #targets = new Set<WeakRef<Element>>();
    #sweepAt = 64;
    readonly #self = new WeakRef<Split>(this);

    constructor(run: Callback, init?: unknown) {
      super(run, init);
      this.#run = run;
      this.#init = init;
    }
    #part(w: Window): Observer {
      let part = this.#parts.get(w);
      if (!part) {
        const Class = (w as unknown as Record<string, ObserverClass>)[name]!;
        part = new Class((entries: unknown) => this.#run(entries, this), this.#init);
        this.#parts.set(w, part);
      }
      return part;
    }
    #sweep() {
      this.#targets = new Set(
        [...this.#targets].filter((ref) => {
          const el = ref.deref();
          return el !== undefined && this.#at.has(el);
        }),
      );
      this.#sweepAt = Math.max(64, this.#targets.size * 2);
    }
    override observe(el: Element, options?: unknown) {
      const window = windowOf(el);
      const before = this.#at.get(el);
      if (before && before.window !== window) this.#drop(el, before.window);
      if (!before) {
        this.#targets.add(new WeakRef(el));
        if (this.#targets.size > this.#sweepAt) this.#sweep();
        live.add(this.#self);
      }
      this.#at.set(el, { window, options });
      if (window === page) super.observe(el, options as ResizeObserverOptions);
      else this.#part(window).observe(el, options as ResizeObserverOptions);
    }
    #drop(el: Element, window: Window) {
      if (window === page) super.unobserve(el);
      else this.#parts.get(window)?.unobserve(el);
    }
    override unobserve(el: Element) {
      const at = this.#at.get(el);
      this.#at.delete(el);
      this.#drop(el, at?.window ?? page);
    }
    override disconnect() {
      for (const ref of this.#targets) {
        const el = ref.deref();
        if (el) this.#at.delete(el);
      }
      this.#targets.clear();
      live.delete(this.#self);
      super.disconnect();
      for (const part of this.#parts.values()) part.disconnect();
    }
    override takeRecords(): IntersectionObserverEntry[] {
      return [super.takeRecords(), ...[...this.#parts.values()].map((p) => p.takeRecords())].flat();
    }
    /** 창을 옮긴 요소를 그 창의 관찰로 넘긴다. */
    rehome() {
      this.#sweep();
      for (const ref of this.#targets) {
        const el = ref.deref();
        const at = el && this.#at.get(el);
        if (el && at && windowOf(el) !== at.window) this.observe(el, at.options);
      }
      for (const w of this.#parts.keys()) if (!isOwnWindow(w)) this.#parts.delete(w);
    }
  }
  Object.assign(page, { [name]: Split });

  return () => {
    for (const ref of live) {
      const observer = ref.deref();
      if (observer) observer.rehome();
      else live.delete(ref);
    }
  };
}

let rehome: (() => void) | undefined;

/** 앱의 다른 모듈보다 먼저 부른다 — 관찰의 클래스를 먼저 잡아 두는 라이브러리에는 바꾼 것이 닿지 않는다. */
export function installPageClock() {
  if (rehome) return;
  const observers = [
    splitObserver(pageWindow, "ResizeObserver"),
    splitObserver(pageWindow, "IntersectionObserver"),
  ];
  const timers = createTimers(pageWindow);
  let used = false;
  rehome = () => {
    const windows = ownWindows();
    if (windows.length > 0) {
      used = true;
      timers.take(pageWindow);
      windows.forEach(timers.take);
    }
    if (!used) return;
    timers.rehome();
    observers.forEach((run) => run());
  };
  onVisibilityChange(rehome);
}

/** 요소가 창을 옮긴 뒤에 부른다. 보임이 그대로면 관찰을 옮길 계기가 없다. */
export const settleAfterMove = () => rehome?.();
