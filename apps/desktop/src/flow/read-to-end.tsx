// 긴 내용을 끝까지 보기 전에는 허용할 수 없게 한다. 부르는 흐름이 든 승인 창은 수십 화면이 되고, 단추는 늘 보이는 아래 줄에 있어서, 막지 않으면
// 마지막 단계가 있는 줄 모르고 누른다. 끝까지 본 것은 그 내용(`epoch`)에만 유효하다.

import { type RefObject, useCallback, useEffect, useState } from "react";

import { useFlowStrings } from "./strings";
import { Button } from "../ui/button";

/** 끝에서 이만큼(px) 안이면 다 본 것이다. 배율이 정수가 아니면 자리가 딱 맞지 않는다. */
const NEAR_END = 4;

function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let at = el; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === "auto" || overflowY === "scroll") && at !== el) return at;
    if (at.getAttribute("role")?.endsWith("dialog")) return null;
  }
  return null;
}

export interface Reading {
  /** 끝까지 보았거나, 처음부터 다 보인다. */
  whole: boolean;
  /** 한 화면 아래로. */
  next(): void;
}

/** `within` 이 든 굴리는 칸을 본다. `on` 이 거짓이면 막지 않는다. */
export function useReadToEnd(
  within: RefObject<HTMLElement | null>,
  epoch: unknown,
  on = true,
): Reading {
  const [read, setRead] = useState<{ epoch: unknown }>();
  useEffect(() => {
    if (!on) return;
    const body = within.current;
    const scroller = scrollerOf(body);
    if (!body || !scroller) {
      setRead({ epoch });
      return;
    }
    const look = () => {
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - NEAR_END)
        setRead((r) => (r?.epoch === epoch ? r : { epoch }));
    };
    look();
    scroller.addEventListener("scroll", look, { passive: true });
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(look);
    watch?.observe(scroller);
    watch?.observe(body);
    return () => {
      scroller.removeEventListener("scroll", look);
      watch?.disconnect();
    };
  }, [within, epoch, on]);
  const next = useCallback(() => {
    const scroller = scrollerOf(within.current);
    scroller?.scrollBy({ top: scroller.clientHeight * 0.85 });
  }, [within]);
  return { whole: !on || (read !== undefined && read.epoch === epoch), next };
}

/** 단추 줄 위의 알림. 다 보면 사라진다. */
export function ReadOn({ reading }: { reading: Reading }) {
  const F = useFlowStrings();
  if (reading.whole) return null;
  return (
    <div data-testid="read-on" className="flex items-center justify-between gap-2 text-ui-sm">
      <span role="status">{F.below}</span>
      <Button onClick={reading.next}>{F.showBelow}</Button>
    </div>
  );
}
