// @vitest-environment happy-dom
// 테마 전환기: 고른 칸 하나만 켜지고, 누르면 테마가 바뀌고, 그림뿐인 칸마다 이름이 툴팁으로 보인다.

import { LocalizationProvider } from "@fluent/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { appStrings } from "../i18n/app-strings";
import { bundledLocalization, bundledTranslator } from "../i18n/testing";
import { tooltipOf } from "../test-support/tooltip";
import { createThemeStore } from "./theme-store";
import { StatusThemeSwitcher, ThemeStoreProvider, ThemeSwitcher } from "./theme-switcher";
import { parseTheme } from "./tokens";

it.each([
  { where: "settings", Switcher: ThemeSwitcher, item: "[role=radio]", on: "aria-checked" },
  { where: "status bar", Switcher: StatusThemeSwitcher, item: "button", on: "aria-pressed" },
])(
  "$where: turns on the chosen theme only and names each one in a tooltip",
  ({ Switcher, item, on }) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const store = createThemeStore({
      system: { current: () => "light", subscribe: () => () => {} },
      storage: { read: () => "dark", write() {} },
      theme: parseTheme(defaultTheme),
      apply() {},
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <LocalizationProvider l10n={bundledLocalization("ko")}>
          <ThemeStoreProvider store={store}>
            <Switcher />
          </ThemeStoreProvider>
        </LocalizationProvider>,
      ),
    );
    const items = [...container.querySelectorAll(item)] as HTMLElement[];
    const chosen = () =>
      items
        .filter((el) => el.getAttribute(on) === "true")
        .map((el) => el.getAttribute("aria-label"));
    const T = appStrings(bundledTranslator("ko")).theme;
    expect(chosen()).toEqual([T.dark]);
    act(() => items.find((el) => el.getAttribute("aria-label") === T.light)!.click());
    expect(chosen()).toEqual([T.light]);
    expect(store.getState().preference).toBe("light");
    for (const el of items)
      expect(
        tooltipOf(el.matches("[data-tooltip]") ? el : el.querySelector("[data-tooltip]")!),
      ).toBe(el.getAttribute("aria-label"));
    act(() => root.unmount());
    store.dispose();
  },
);
