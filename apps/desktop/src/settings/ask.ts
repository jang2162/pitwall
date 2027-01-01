// 다른 창이 설정 창에 볼 것을 부탁한다(통합 검색의 「설정」). 창이 따로라 localStorage 로 건넨다(density.ts 와 같다): 이미 열린 설정 창은
// `storage` 로 듣고, 새로 열리는 창은 그릴 때 읽는다. 한 번 읽으면 지운다.

import { pageWindow } from "../window/app-windows";
import { PANE_GROUPS, type PaneId } from "./panes";

const KEY = "pitwall.settings.ask";
/** 이보다 오래된 부탁은 설정 창이 열리지 못한 것이다. 나중에 사람이 연 창에 쓰지 않는다. */
const FRESH_MS = 10_000;

export interface SettingsAsk {
  pane: PaneId;
  /** 설정 검색 칸에 넣을 말. 없으면 그 묶음을 연다. */
  find: string;
}

export function askSettings(ask: SettingsAsk): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...ask, at: Date.now() }));
  } catch {
    // 설정 창은 열린다. 자리만 첫 묶음이다.
  }
}

/** 기다리는 부탁을 꺼낸다. */
export function takeSettingsAsk(): SettingsAsk | undefined {
  try {
    const text = localStorage.getItem(KEY);
    if (text === null) return undefined;
    localStorage.removeItem(KEY);
    const { pane, find, at } = JSON.parse(text) as Partial<SettingsAsk & { at: number }>;
    if (typeof at !== "number" || Math.abs(Date.now() - at) > FRESH_MS) return undefined;
    // 다른 버전의 창이 적은 것일 수 있다.
    if (!PANE_GROUPS.some((g) => g.panes.includes(pane!)) || typeof find !== "string")
      return undefined;
    return { pane: pane!, find };
  } catch {
    return undefined;
  }
}

/** 설정 창이 열려 있는 동안 온 부탁. 해제 함수를 돌려준다. */
export function onSettingsAsk(listener: (ask: SettingsAsk) => void): () => void {
  const heard = (e: StorageEvent) => {
    if (e.key !== KEY || e.newValue === null) return;
    const ask = takeSettingsAsk();
    if (ask) listener(ask);
  };
  pageWindow.addEventListener("storage", heard);
  return () => pageWindow.removeEventListener("storage", heard);
}
