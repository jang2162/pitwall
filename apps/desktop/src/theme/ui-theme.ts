// 테마 토큰(--pw-*)을 `@develma/ui` 의 색(--ui-*)으로 잇는 한 곳(docs/design/21-ui-migration.md 「색」). 부품마다 색을 잇지 않는다.
//
// - 테마가 정한 색은 그대로 쓴다. 테마에 없는 색(조작 요소의 테두리, 옅은 오류 바탕, 꺼진 색 …)만 `createTheme` 이 그 색들에서 만든다.
// - `--ui-accent` 는 `ui.accent` 가 아니라 `ui.primaryBackground` 다. ui 는 칠한 단추와 켜진 체크박스에 이 색을 쓰고, 토큰에서 그 자리는
//   `ui.primaryBackground` · `ui.accentForeground` 다(다크의 `ui.accent` 위 흰 글자는 본문 대비에 못 미친다). `ui.accent` 는 포커스 링이다.
// - `--ui-accent-text` 는 본문색이다. ui 는 이 색을 고른 항목(목록 · 탭 · 메뉴)의 글자에도 쓰는데, 강조색이 빨강이라 고른 줄이 오류로
//   읽힌다. 고른 항목은 바탕(`ui.activeBackground`)으로만 알린다. 링크의 색은 앱의 `text-ui-accent-text` 가 그대로 준다.

import { createTheme, DEFAULT_ACCENT, readColor, type ThemeVars } from "@develma/ui/theme";

import { type Appearance, type TokenName, tokenCssVar, type TokenValues } from "./tokens";

/** `createTheme` 이 읽는 표기. 그 밖의 것(`hsl()` · 색 이름)은 브라우저에게 물어 바꾼다. */
const READABLE = /^(#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})|rgba?\([^)]*\))$/i;

/** 이 테마의 `--ui-*`. `read` 는 토큰의 색을 `createTheme` 이 읽는 표기로 준다. */
export function uiThemeVars(
  values: TokenValues,
  mode: Appearance,
  read: (token: TokenName) => string = (token) => values[token],
): ThemeVars {
  const { vars } = createTheme({
    mode,
    accent: read("ui.primaryBackground"),
    accentHover: read("ui.primaryHoverBackground"),
    accentPress: read("ui.primaryPressedBackground"),
    onAccent: read("ui.accentForeground"),
    accentSoft: read("ui.activeBackground"),
    accentText: read("ui.foreground"),
    bg: read("ui.background"),
    sunken: read("ui.toolbarBackground"),
    card: read("ui.panelBackground"),
    popover: read("ui.panelBackground"),
    border: read("ui.border"),
    fg: read("ui.foreground"),
    muted: read("ui.mutedForeground"),
    dangerText: read("ui.danger"),
    warnText: read("ui.warning"),
  });
  return {
    ...vars,
    "--ui-focus": values["ui.accent"],
    // ui 는 반투명한 색을 겹치지만 테마에는 칠할 색이 정해져 있다. 단추와 목록의 올림이 앱의 행과 같은 색이 되게 한다.
    "--ui-hover": values["ui.hoverBackground"],
    "--ui-press": `color-mix(in srgb, ${values["ui.hoverBackground"]}, ${values["ui.foreground"]} 8%)`,
  };
}

/**
 * 문서 루트에 `--ui-*` 를 쓴다. `--pw-*` 를 쓴 뒤에 부른다 — 읽지 못하는 표기는 그 변수의 계산된 색으로 읽는다. 테마의 색 하나가 틀려도
 * 화면을 멈추지 않는다: 부품만 ui 의 기본색으로 남는다.
 */
export function applyUiTheme(root: HTMLElement, values: TokenValues, mode: Appearance): void {
  let vars: ThemeVars;
  try {
    vars = uiThemeVars(values, mode, (token) => {
      const value = values[token].trim();
      return READABLE.test(value) ? value : readColor(tokenCssVar(token) as `--${string}`, root);
    });
  } catch (error) {
    console.warn("[theme] 테마의 색을 부품에 잇지 못했다", error);
    vars = createTheme({ mode, accent: DEFAULT_ACCENT }).vars;
  }
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.dataset.uiTheme = mode;
}
