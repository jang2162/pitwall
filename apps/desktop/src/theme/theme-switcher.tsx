import { Segment, SegmentedControl } from "@develma/ui";
import { Monitor, Moon, Sun } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { useStore } from "zustand";

import { useAppStrings } from "../i18n/app-strings";
import type { ThemePreference, ThemeState, ThemeStore } from "./theme-store";
import { rovingToolbarRef } from "../ui/toolbar-keys";
import { tooltipAttributes } from "../ui/tooltip-dom";

const ThemeStoreContext = createContext<ThemeStore | undefined>(undefined);

export function ThemeStoreProvider({
  store,
  children,
}: {
  store: ThemeStore;
  children: ReactNode;
}) {
  return <ThemeStoreContext value={store}>{children}</ThemeStoreContext>;
}

export function useTheme<T>(selector: (state: ThemeState) => T): T {
  const store = useContext(ThemeStoreContext);
  if (!store) throw new Error("ThemeStoreProvider 밖에서 useTheme 을 불렀다");
  return useStore(store, selector);
}

const OPTIONS: { value: ThemePreference; icon: typeof Sun }[] = [
  { value: "system", icon: Monitor },
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
];

export function ThemeSwitcher() {
  const preference = useTheme((s) => s.preference);
  const setPreference = useTheme((s) => s.setPreference);
  const T = useAppStrings().theme;
  return (
    <SegmentedControl
      size="sm"
      aria-label={T.label}
      value={preference}
      onChange={(value) => setPreference(value as ThemePreference)}
    >
      {OPTIONS.map(({ value, icon: Icon }) => (
        <Segment
          key={value}
          value={value}
          label={T[value]}
          icon={
            // `Segment` 는 툴팁 속성을 DOM 에 넘기지 않아 그림에 단다. 키보드로 왔을 때는 뜨지 않는다(이름은 읽힌다).
            <span {...tooltipAttributes(T[value])} className="inline-flex">
              <Icon size={14} aria-hidden />
            </span>
          }
        />
      ))}
    </SegmentedControl>
  );
}

/** 상태 줄에 두는 것. 줄 높이가 22px 이라 24px 인 `SegmentedControl` 은 아래가 잘린다. ← / → 로 옮기고 누르면 고른다. */
export function StatusThemeSwitcher() {
  const preference = useTheme((s) => s.preference);
  const setPreference = useTheme((s) => s.setPreference);
  const T = useAppStrings().theme;
  return (
    <div ref={rovingToolbarRef} role="toolbar" aria-label={T.label} className="flex items-center">
      {OPTIONS.map(({ value, icon: Icon }) => (
        <button
          key={value}
          type="button"
          {...tooltipAttributes(T[value])}
          aria-label={T[value]}
          aria-pressed={preference === value}
          onClick={() => setPreference(value)}
          className="flex h-[18px] w-[22px] items-center justify-center rounded-sm text-ui-muted-foreground hover:bg-ui-hover focus-visible:outline-1 focus-visible:outline-ui-accent aria-pressed:bg-ui-active aria-pressed:text-ui-foreground"
        >
          <Icon size={12} aria-hidden />
        </button>
      ))}
    </div>
  );
}
