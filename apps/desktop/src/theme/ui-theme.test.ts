// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { documentThemeApplier } from "./adapters";
import { parseTheme, type Theme } from "./tokens";
import { uiThemeVars } from "./ui-theme";

const THEME = parseTheme(defaultTheme);

afterEach(() => vi.restoreAllMocks());

/** 기본 테마의 라이트에서 몇 색만 바꾼 테마. */
function themeWith(colors: Record<string, string>): Theme {
  return {
    id: "user",
    label: "User",
    variants: { light: { ...THEME.variants.light!, ...colors } },
  };
}

describe("uiThemeVars", () => {
  it.each(["light", "dark"] as const)("keeps the colours the %s theme chose", (mode) => {
    const values = THEME.variants[mode]!;
    const vars = uiThemeVars(values, mode);
    expect(vars).toMatchObject({
      "--ui-bg": values["ui.background"],
      "--ui-card": values["ui.panelBackground"],
      "--ui-fg": values["ui.foreground"],
      "--ui-muted": values["ui.mutedForeground"],
      "--ui-border": values["ui.border"],
      "--ui-hover": values["ui.hoverBackground"],
      "--ui-accent": values["ui.primaryBackground"],
      "--ui-on-accent": values["ui.accentForeground"],
      "--ui-accent-soft": values["ui.activeBackground"],
      "--ui-danger-text": values["ui.danger"],
      "--ui-warn-text": values["ui.warning"],
      "--ui-focus": values["ui.accent"],
    });
  });

  it("does not paint a selected item's text in the red accent", () => {
    const values = THEME.variants.light!;
    expect(uiThemeVars(values, "light")["--ui-accent-text"]).toBe(values["ui.foreground"]);
  });
});

describe("documentThemeApplier", () => {
  const colour = (root: HTMLElement, name: string) => root.style.getPropertyValue(name);

  it("moves the parts to a theme the user picked while the app runs", () => {
    const root = document.createElement("div");
    const apply = documentThemeApplier(root);
    apply(THEME, "light");
    expect(root.dataset.uiTheme).toBe("light");
    apply(THEME, "dark");
    expect(root.dataset.uiTheme).toBe("dark");
    expect(colour(root, "--ui-bg")).toBe(THEME.variants.dark!["ui.background"]);
    apply(themeWith({ "ui.background": "#fdf6e3", "ui.primaryBackground": "#268bd2" }), "light");
    expect(root.dataset.uiTheme).toBe("light");
    expect(colour(root, "--ui-bg")).toBe("#fdf6e3");
    expect(colour(root, "--ui-accent")).toBe("#268bd2");
  });

  it("still paints the app when a theme colour cannot be read", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = document.createElement("div");
    documentThemeApplier(root)(themeWith({ "ui.background": "not a colour" }), "light");
    expect(warn).toHaveBeenCalledOnce();
    expect(colour(root, "--pw-ui-foreground")).toBe(THEME.variants.light!["ui.foreground"]);
    expect(colour(root, "--ui-bg")).toMatch(/^#/);
  });
});
