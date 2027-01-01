// 창 안을 끌어서 나누는 칸(10-ui.md 「창 안 나누기」). 손잡이는 `@develma/ui` 의 `ResizeHandle` 이고(끌기 · 화살표 · Home · End · 두 번 누르기 ·
// 잡는 자리 9 px), 여기서는 칸을 놓고, 좁은 창에 맞추고, 크기를 기억한다.
//
// - 칸 하나는 크기를 정하지 않은 「나머지」 다(`sized` 없음). 그 앞의 칸은 뒤에, 뒤의 칸은 앞에 손잡이가 붙는다 — 한 손잡이를 끌면 그 칸과
//   나머지 칸만 바뀐다.
// - 기억하는 것은 사람이 정한 크기다. 창이 좁아 덜 보여도 그 값을 고치지 않는다 — 넓히면 돌아온다. 처음 크기로 되돌리면 지운다.
// - 끄는 동안의 크기는 이 부품이 쥔다. 부모는 다시 그리지 않으므로 칸의 내용(`children`)도 다시 그리지 않는다.

import { ResizeHandle } from "@develma/ui";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { createPaneSizes, type PaneSizes } from "./pane-sizes";

/** 손잡이가 차지하는 자리(보이는 선, px). */
const LINE = 1;
/** 두 문서 사이의 선. styles.css 의 `--app-window-line-width` 와 같다. */
export const WINDOW_LINE = 2;

const PaneSizesContext = createContext<PaneSizes>(createPaneSizes());

/** 이 아래의 칸이 크기를 기억하는 곳. 없으면 앱을 끌 때까지만 기억한다. */
export const PaneSizesProvider = PaneSizesContext.Provider;

/** 처음 크기: px 이거나 비율. 옆에 붙는 목록은 px(창을 넓히면 본문이 넓어진다), 맞먹는 두 칸은 비율이다. */
export type PaneInitial = { px: number } | { share: number };

export interface Pane {
  key: string;
  /** 줄일 수 있는 데까지(px). */
  min: number;
  /** 크기를 정하는 칸. 없는 칸 하나가 나머지를 채운다. */
  sized?: {
    /** 기억하는 이름. 같은 이름의 칸은 크기가 같다. */
    id: string;
    /** 손잡이의 접근성 이름: 「브랜치 목록 너비」. */
    label: string;
    initial: PaneInitial;
    /** 두 문서 사이다: 창과 창 사이처럼 진한 선을 긋는다. */
    divides?: "documents";
  };
  children: ReactNode;
}

interface Fitted {
  size: number;
  min: number;
  max: number;
}

/**
 * 크기를 정한 칸들을 `total` 에 맞춘다. 나머지 칸의 최소(`rest`)를 남기지 못하면 최소보다 큰 칸에서 남는 만큼 고르게 덜고, 최소끼리도 안
 * 들어가면 최소의 비율로 나눈다(넘쳐서 잘리지 않게).
 */
export function fitPanes(
  total: number,
  panes: readonly { want: number; min: number }[],
  rest: number,
): Fitted[] {
  const wants = panes.map((p) => Math.max(p.want, p.min));
  const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0);
  const mins = sum(panes.map((p) => p.min));
  if (mins + rest > total) {
    const scale = total / (mins + rest);
    return panes.map((p) => {
      const size = Math.floor(p.min * scale);
      return { size, min: size, max: size };
    });
  }
  const over = sum(wants) + rest - total;
  const sizes =
    over > 0
      ? wants.map((w, i) =>
          Math.floor(w - (over * (w - panes[i]!.min)) / Math.max(1, sum(wants) - mins)),
        )
      : wants.map(Math.round);
  const free = Math.max(0, Math.floor(total - rest - sum(sizes)));
  return panes.map((p, i) => ({ size: sizes[i]!, min: p.min, max: sizes[i]! + free }));
}

/**
 * 칸의 크기와 손잡이. `Split` 이 쓰고, 칸을 스스로 놓지 못하는 곳(두 편집기를 함께 만드는 diff — git/diff/diff-view.tsx)이 직접 쓴다.
 * `root` 는 나눌 자리의 요소다.
 */
export function useSplit(
  direction: "row" | "column",
  panes: readonly Pick<Pane, "min" | "sized">[],
) {
  const store = useContext(PaneSizesContext);
  const root = useRef<HTMLDivElement>(null);
  /** 나눌 자리(px). 0 은 아직 재지 못함. 감춘 창은 0 이 되므로 마지막 값을 갖고 있는다. */
  const [total, setTotal] = useState(0);
  const [held, setHeld] = useState<{ total: number; sizes: Record<string, number> }>();
  const row = direction === "row";
  const sized = panes.flatMap((p) => (p.sized ? [{ ...p.sized, min: p.min }] : []));

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const now = row ? el.clientWidth : el.clientHeight;
      if (now > 0) setTotal(now);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [row]);

  // 적힌 값이 바뀔 때만 다시 그린다.
  useSyncExternalStore(store.subscribe, () => sized.map((p) => store.get(p.id) ?? "").join(" "));

  const chosen = ({ id, initial }: (typeof sized)[number]) =>
    store.get(id) ?? ("px" in initial ? initial.px : initial.share);
  const wants = sized.map((p) => {
    const now = held?.total === total ? held.sizes[p.id] : undefined;
    return now ?? ("px" in p.initial ? chosen(p) : chosen(p) * total);
  });
  const rest = panes.find((p) => p.sized === undefined)?.min ?? 0;
  const fitted: (Fitted | undefined)[] =
    total === 0
      ? []
      : fitPanes(
          total - sized.reduce((sum, p) => sum + (p.divides ? WINDOW_LINE : LINE), 0),
          sized.map((p, i) => ({ want: wants[i]!, min: p.min })),
          rest,
        );
  /** 창이 좁아 정한 크기보다 덜 보이는 칸이 있다. */
  const squeezed = fitted.some((f, i) => f!.size < Math.round(wants[i]!));
  const indexOf = (id: string) => sized.findIndex((p) => p.id === id);

  return {
    root,
    /** 그 칸의 크기(CSS). 재기 전(첫 그림 · 시험 환경)의 비율은 CSS 가 셈한다. */
    size(id: string): string {
      const i = indexOf(id);
      const fit = fitted[i];
      if (fit) return `${fit.size}px`;
      return "px" in sized[i]!.initial ? `${chosen(sized[i]!)}px` : `${chosen(sized[i]!) * 100}%`;
    },
    handle(id: string, side: "start" | "end", className?: string): ReactNode {
      const i = indexOf(id);
      const { label, initial, divides } = sized[i]!;
      const fit = fitted[i] ?? { size: 0, min: 0, max: 0 };
      const first = "px" in initial ? initial.px : Math.round(initial.share * total);
      return (
        // 끄는 동안 옆 편집기의 글이 선택되지 않게 누르기의 기본 동작을 막는다 — 편집기는 `user-select` 를 스스로 켜 부품이 문서에 거는 `none`
        // 이 닿지 않는다. 기본 동작이 하던 초점은 직접 준다(이어서 화살표로 옮긴다).
        <div
          className="contents"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            (e.target as HTMLElement).focus({ preventScroll: true });
          }}
        >
          <ResizeHandle
            label={label}
            orientation={row ? "vertical" : "horizontal"}
            panel={side}
            value={fit.size}
            minValue={fit.min}
            maxValue={fit.max}
            defaultValue={first}
            formatValue={(px) => `${px} px`}
            isDisabled={fit.max <= fit.min}
            className={`${divides ? "pw-document-divider" : "pw-pane-handle"} ${className ?? ""}`}
            onChange={(value) =>
              setHeld((h) => ({
                total,
                sizes: {
                  // 덜 보이던 다른 칸이 생긴 자리로 넓어지지 않게, 보이던 크기로 붙잡는다.
                  ...(h?.total === total
                    ? h.sizes
                    : squeezed && Object.fromEntries(sized.map((p, n) => [p.id, fitted[n]!.size]))),
                  [id]: value,
                },
              }))
            }
            onChangeEnd={(value) => {
              const initially = value === Math.max(fit.min, Math.min(fit.max, first));
              store.set(id, initially ? undefined : "px" in initial ? value : value / total);
              setHeld((h) => (h && Object.keys(h.sizes).length > 1 ? h : undefined));
            }}
          />
        </div>
      );
    },
  };
}

export function Split({
  direction,
  panes,
  className = "",
  minSize,
}: {
  /** `row` 는 좌우로, `column` 은 위아래로 나눈다. */
  direction: "row" | "column";
  panes: readonly Pane[];
  className?: string;
  /** 이보다 작아지지 않는다(px) — 바깥이 굴러갈 때. */
  minSize?: number;
}) {
  const split = useSplit(direction, panes);
  const row = direction === "row";
  const main = panes.findIndex((p) => p.sized === undefined);
  return (
    <div
      ref={split.root}
      data-split={direction}
      className={`flex min-h-0 min-w-0 flex-1 ${row ? "" : "flex-col"} ${className}`}
      style={
        minSize === undefined ? undefined : row ? { minWidth: minSize } : { minHeight: minSize }
      }
    >
      {panes.map((pane, i) => (
        <Fragment key={pane.key}>
          {pane.sized && i > main && split.handle(pane.sized.id, "end")}
          <div
            data-pane={pane.key}
            // 칸의 내용은 칸보다 커지지 않는다 — 커지면 안의 스크롤이 생기지 않고 넘친 만큼 잘린다.
            className={`flex min-h-0 min-w-0 flex-col *:min-h-0 *:min-w-0 ${pane.sized ? "flex-none" : "flex-1"}`}
            style={pane.sized && { flexBasis: split.size(pane.sized.id) }}
          >
            {pane.children}
          </div>
          {pane.sized && i < main && split.handle(pane.sized.id, "start")}
        </Fragment>
      ))}
    </div>
  );
}
