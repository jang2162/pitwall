// 「3분 전」 처럼 지난 시간을 쓰는 함수(현황 · Git 로그).

import { useEffect, useState } from "react";

import { useAppStrings } from "./app-strings";
import { useI18n } from "./i18n-provider";

/** `every` 밀리초마다의 지금. `on` 이 거짓이면 멈춘다. */
export function useNow(every: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every, on]);
  return now;
}

export type Ago = (at: number) => string;

/** 「3분 전」. 한 주가 넘으면 날짜. */
export function useAgo(on: boolean): Ago {
  const locale = useI18n().locales[0];
  const T = useAppStrings();
  const now = useNow(20_000, on);
  return (at) => {
    // 시계를 다시 읽기 전에 온 것은 「방금」 이다.
    const minutes = Math.floor((now - at) / 60_000);
    if (minutes < 1) return T.justNow;
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
    if (minutes < 60) return format.format(-minutes, "minute");
    if (minutes < 60 * 24) return format.format(-Math.floor(minutes / 60), "hour");
    if (minutes < 60 * 24 * 7) return format.format(-Math.floor(minutes / 60 / 24), "day");
    return new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" });
  };
}
