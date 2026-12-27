// 이 프로젝트 창의 에디터 탭 새 창(tab-windows.ts)을 화면에 넘긴다. 단일 파일 창에는 없다.

import type { DockviewApi, IDockviewPanel } from "dockview-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { createTabWindows, type TabWindows } from "./tab-windows";

const TabWindowsContext = createContext<TabWindows | undefined>(undefined);

export const TabWindowsProvider = TabWindowsContext.Provider;

/** 새 창을 열 수 없는 창이면 `undefined`. */
export const useTabWindowsOf = (): TabWindows | undefined => useContext(TabWindowsContext);

export function useTabWindows(
  api: DockviewApi | undefined,
  onMoved: (panel: IDockviewPanel, ok?: boolean) => void,
): TabWindows | undefined {
  const latest = useRef(onMoved);
  latest.current = onMoved;
  const [windows, setWindows] = useState<TabWindows>();
  useEffect(() => {
    if (!api) return;
    const made = createTabWindows(api, { onMoved: (panel, ok) => latest.current(panel, ok) });
    setWindows(made);
    return () => {
      made.dispose();
      setWindows(undefined);
    };
  }, [api]);
  return windows;
}
