// @vitest-environment happy-dom
// 테마 전환기: 고른 칸이 칠해진다. 칸은 툴팁으로 감싼 Radix 항목이다 — 감싸개가 항목의 `data-state` 를 덮으면 고른 칸의 칠이 오류
// 없이 사라진다. happy-dom 은 CSS 를 계산하지 않으므로 칠하는 클래스의 조건을 요소에 맞춰 본다(실제 색은 perf/tooltip-check).

import { LocalizationProvider } from "@fluent/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { bundledLocalization } from "../i18n/testing";
import { tooltipOf } from "../test-support/tooltip";
import { createThemeStore } from "./theme-store";
import { ThemeStoreProvider, ThemeSwitcher } from "./theme-switcher";
import { parseTheme } from "./tokens";

/** `<조건>:bg-ui-active` 의 조건이 요소에 맞는가. */
function painted(el: Element): boolean {
  const conditions: Record<string, string> = {
    "data-[state=on]": "[data-state=on]",
    "aria-checked": "[aria-checked=true]",
    "aria-pressed": "[aria-pressed=true]",
  };
  const variant = [...el.classList].find((c) => c.endsWith(":bg-ui-active"))!;
  return el.matches(conditions[variant.slice(0, -":bg-ui-active".length)]!);
}

it("paints the chosen theme only and names each one in a tooltip", () => {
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
          <ThemeSwitcher />
        </ThemeStoreProvider>
      </LocalizationProvider>,
    ),
  );
  const items = [...container.querySelectorAll("button")];
  const chosen = () => items.filter(painted).map((el) => el.dataset["testid"]);
  expect(chosen()).toEqual(["theme-dark"]);
  act(() => items.find((el) => el.dataset["testid"] === "theme-light")!.click());
  expect(chosen()).toEqual(["theme-light"]);
  for (const el of items) expect(tooltipOf(el)).toBe(el.getAttribute("aria-label"));
  act(() => root.unmount());
  store.dispose();
});
