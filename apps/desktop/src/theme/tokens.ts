// 디자인 토큰(docs/design/07-extensibility.md 「테마」)과 그 값을 CSS 변수로 주입하는 규칙.
//
// 토큰 이름(`ui.background`)은 테마 파일의 키이고, 화면은 CSS 변수(`--pw-ui-background`)로만 읽는다. 기본 테마는 내장
// 확장의 파일(extensions/theme-default/themes/default.json)이다.

import type { SyntaxToken } from "@pitwall/rpc-client";

/**
 * 구문 토큰(구문 분석 서비스가 캡처 이름을 바꿔 내보내는 이름, crates/pw-syntax token.rs). 테마 토큰은 `syntax.<토큰>` 이다.
 * 서비스에 토큰이 생기면 아래 검사가 타입 오류를 낸다 — 여기와 기본 테마에 함께 더한다.
 */
export const SYNTAX_TOKENS = [
  "attribute",
  "boolean",
  "comment",
  "comment.documentation",
  "constant",
  "constant.builtin",
  "constructor",
  "embedded",
  "function",
  "function.builtin",
  "function.macro",
  "function.method",
  "keyword",
  "label",
  "markup.bold",
  "markup.heading",
  "markup.italic",
  "markup.link",
  "markup.link.url",
  "markup.raw",
  "module",
  "number",
  "operator",
  "property",
  "punctuation",
  "punctuation.bracket",
  "punctuation.delimiter",
  "punctuation.special",
  "string",
  "string.escape",
  "string.regexp",
  "string.special",
  "string.special.key",
  "tag",
  "type",
  "type.builtin",
  "variable",
  "variable.builtin",
  "variable.parameter",
] as const satisfies readonly SyntaxToken[];

type MissingSyntaxToken = Exclude<SyntaxToken, (typeof SYNTAX_TOKENS)[number]>;
// 빠진 토큰이 있으면 `true` 를 `never` 에 넣지 못해 타입 오류다.
const syntaxTokensComplete: [MissingSyntaxToken] extends [never] ? true : never = true;
void syntaxTokensComplete;

/** 구문 토큰의 테마 토큰 이름. */
export const syntaxTokenName = (token: SyntaxToken): `syntax.${SyntaxToken}` => `syntax.${token}`;

/** git 상태 색(M2-12). 파일 트리 · 에디터 탭의 글자 색이고, 클래스는 `text-git-<상태>`(styles.css). */
export const GIT_STATUS_TOKENS = [
  "git.added",
  "git.modified",
  "git.deleted",
  "git.renamed",
  "git.untracked",
  "git.ignored",
  "git.conflicted",
] as const;

/** 커밋 그래프의 레인 색 수. 레인 번호가 이보다 크면 돌아 쓴다(`graphLaneToken`). 레인 수의 상한은 M2-03 이 따로 둔다. */
export const GRAPH_LANES = 8;

/** 레인(0부터)의 색 토큰. `graph.lane.1` ~ `graph.lane.<GRAPH_LANES>` 를 돈다. */
export const graphLaneToken = (lane: number): GraphLaneToken =>
  `graph.lane.${(((lane % GRAPH_LANES) + GRAPH_LANES) % GRAPH_LANES) + 1}` as GraphLaneToken;

export type GraphLaneToken = Exclude<
  (typeof GRAPH_TOKENS)[number],
  "graph.node" | "graph.lane.folded"
>;

/**
 * 커밋 그래프(M2-14 의 canvas 렌더러가 구독한다). `graph.node` 는 커밋 점의 테두리 — 점을 지나는 레인 선과 떼어 보이게 한다.
 * `graph.lane.folded` 는 레인 상한을 넘은 갈래가 함께 기다리는 「접힌 레인」(13-m2-plan 결정 M2-D2)의 색 — 순환에 들지 않는다.
 */
export const GRAPH_TOKENS = [
  "graph.lane.1",
  "graph.lane.2",
  "graph.lane.3",
  "graph.lane.4",
  "graph.lane.5",
  "graph.lane.6",
  "graph.lane.7",
  "graph.lane.8",
  "graph.lane.folded",
  "graph.node",
] as const;

/** diff 의 배경(M2-15 · M2-17 · M2-19). `line` 은 줄 전체, `char` 는 그 줄 안에서 바뀐 글자. */
export const DIFF_TOKENS = [
  "diff.line.added",
  "diff.line.deleted",
  "diff.line.changed",
  "diff.char.added",
  "diff.char.deleted",
  "diff.char.changed",
] as const;

/**
 * 연결 표지의 색 태그(M3-19). 연결 설정의 `color` 가 이 이름(또는 `#rrggbb`)을 고른다 — `src/db/safety/connection-mark.tsx`.
 * 프로덕션 연결은 `color` 와 상관없이 `db.production`(빨강)이다.
 */
export const DB_TAG_TOKENS = [
  "db.tag.red",
  "db.tag.orange",
  "db.tag.yellow",
  "db.tag.green",
  "db.tag.blue",
  "db.tag.purple",
  "db.tag.gray",
] as const;

/**
 * DB 안전장치 표지(M3-19, 14-m3-plan.md): 프로덕션 · 읽기 전용 라벨과 테두리, 「서버 인증서를 검증하지 않음」 · 「평문」 표지.
 * 태그까지 모두 글자 색으로도 쓰므로 패널(보통 · 호버 · 선택 행) · 탭 · 상태바 배경 위에서 본문 대비(4.5:1)를 지킨다(tokens.test.ts).
 */
export const DB_TOKENS = ["db.production", "db.readOnly", "db.insecure", ...DB_TAG_TOKENS] as const;

/**
 * DB 결과 그리드(M3-16, Glide Data Grid 의 canvas — `src/db/grid/grid-theme.ts` 가 Glide 테마로 옮긴다). `null` 은 NULL 셀의
 * 흐린 글자, `headerType` 은 열 머리의 타입 이름, `selection` 은 고른 셀 범위의 배경.
 */
export const GRID_TOKENS = [
  "grid.background",
  "grid.foreground",
  "grid.null",
  "grid.headerBackground",
  "grid.headerForeground",
  "grid.headerType",
  "grid.headerHover",
  "grid.border",
  "grid.selection",
  "grid.accent",
] as const;

/**
 * 에디터 팝업(M4-07 의 LSP 팝업 바탕 — src/lsp/popup.ts: 호버 · 진단 · 시그니처 · 코드 액션 · 위치 목록, 자동완성 목록(M4-11)).
 * `codeBackground` 는 팝업 안 코드 블록, `selectionBackground` 는 목록의 고른 행. 글자(`foreground` · `mutedForeground`)는 팝업 ·
 * 코드 블록 배경 위에서, `foreground` 는 고른 행 위에서도 본문 대비(4.5:1)를 지킨다(tokens.test.ts).
 */
export const POPUP_TOKENS = [
  "popup.background",
  "popup.foreground",
  "popup.mutedForeground",
  "popup.border",
  "popup.codeBackground",
  "popup.selectionBackground",
] as const;

/**
 * 진단(M4-06 — src/lsp/diagnostics.ts 의 밑줄 · 거터 표지, 문제 툴 윈도우 · 상태바의 표지). 밑줄 · 표지는 글자가 아닌 그래픽이라
 * 에디터 · 툴 윈도우 · 상태바 · 팝업 배경과 그 위의 고른 · 마우스 올린 행에서 3:1 이상이다(tokens.test.ts). 색만으로 가르지 않는다 —
 * 밑줄 모양(물결 · 점선 · 파선)과 표지 모양(✖ ▲ ● ◇)이 심각도마다 다르다.
 */
export const DIAGNOSTIC_TOKENS = [
  "diagnostic.error",
  "diagnostic.warning",
  "diagnostic.info",
  "diagnostic.hint",
] as const;

/** 화면이 읽는 토큰. 테마 파일의 변형(light·dark)은 있으면 이것을 전부 정의해야 한다. */
export const TOKENS = [
  "ui.background",
  "ui.foreground",
  "ui.mutedForeground",
  "ui.border",
  // 카드(창)의 테두리와 나란한 두 문서 사이의 선, 그리고 한 창 안을 나누는 선. 테마에 없으면 만든다(`DERIVED`).
  "ui.windowBorder",
  "ui.innerBorder",
  "ui.panelBackground",
  "ui.toolbarBackground",
  "ui.statusBarBackground",
  "ui.statusBarForeground",
  "ui.hoverBackground",
  "ui.activeBackground",
  "ui.accent",
  "ui.accentForeground",
  // 강조색 계열(accent · accentText · primary* · activeBackground)은 로고의 빨강에서 만든다. 오류(danger) · 경고(warning)는 색조가 다르고,
  // 글자의 뜻마다 토큰을 가른다 — 10-ui 「접근성 · 기타」 의 「색」, 거리와 대비는 tokens.test.ts.
  //
  // 글자로 쓰는 accent(링크 · 켠 토글 · 강조 글 — `text-ui-accent-text`). ui.accent 는 포커스 링 · 강조 막대 · 테두리라 그래픽 대비(3:1)만
  // 지킨다 — 글자는 패널 · 창 배경 · 툴바 · 마우스 올린 · 고른 행 · 에디터 · 팝업 위에서 본문 대비(4.5:1)를 지킨다(V1-45).
  "ui.accentText",
  // 오류 글과 되돌릴 수 없는 행동의 단추(ui/button.tsx 의 `danger`)의 글자 · 테두리.
  "ui.danger",
  // 경고 글 · 사람이 할 일이 남은 상태(미신뢰 · 연결 끊김 · 설치 안 됨).
  "ui.warning",
  // 글자가 깔리는 칠한 배경 — 기본 행동 단추(ui/button.tsx 의 `primary`)와 그 마우스 올림 · 누름. ui.accentForeground 와 본문
  // 대비(4.5:1), 보통 상태는 패널 · 배경 위에서 모양 대비(3:1)를 지킨다. 네이티브 체크박스 · 라디오의 색(styles.css `accent-color`)이기도 하다.
  "ui.primaryBackground",
  "ui.primaryHoverBackground",
  "ui.primaryPressedBackground",
  // 검색 일치 표시의 배경. 파일 트리는 그대로 칠하고 위의 글자는 ui.accentForeground 다(4.5:1). 찾기 목록 · 미리보기는 옅게 깐다
  // (search/match-text.tsx). 강조색이면 지운 글자(diff.char.deleted)로 보여 중립색이다.
  "ui.matchBackground",
  "tab.activeBackground",
  "tab.activeForeground",
  "tab.inactiveBackground",
  "tab.inactiveForeground",
  "editor.background",
  "editor.foreground",
  // 에디터 · diff 의 고른 글. 지운 줄(diff.line.deleted) 위에도 놓여 중립색이다 — 터미널 · 그리드의 선택도 같다.
  "editor.selectionBackground",
  // 터미널(xterm.js) 색. xterm 은 CSS 변수가 아니라 테마 객체로 칠한다(src/terminal/terminal-theme.ts).
  "terminal.background",
  "terminal.foreground",
  "terminal.cursor",
  "terminal.selectionBackground",
  "terminal.ansi.black",
  "terminal.ansi.red",
  "terminal.ansi.green",
  "terminal.ansi.yellow",
  "terminal.ansi.blue",
  "terminal.ansi.magenta",
  "terminal.ansi.cyan",
  "terminal.ansi.white",
  "terminal.ansi.brightBlack",
  "terminal.ansi.brightRed",
  "terminal.ansi.brightGreen",
  "terminal.ansi.brightYellow",
  "terminal.ansi.brightBlue",
  "terminal.ansi.brightMagenta",
  "terminal.ansi.brightCyan",
  "terminal.ansi.brightWhite",
  // 구문 색(M1-17). 에디터의 강조가 CSS 변수로 읽는다(src/editor/extensions/highlight.ts).
  ...SYNTAX_TOKENS.map(syntaxTokenName),
  ...GIT_STATUS_TOKENS,
  ...GRAPH_TOKENS,
  ...DIFF_TOKENS,
  ...DB_TOKENS,
  ...GRID_TOKENS,
  ...POPUP_TOKENS,
  ...DIAGNOSTIC_TOKENS,
] as const;

export type TokenName = (typeof TOKENS)[number];
export type Appearance = "light" | "dark";
export type TokenValues = Record<TokenName, string>;

export interface Theme {
  id: string;
  label: string;
  /** 하나 이상 있다. 어느 외관을 칠할지는 `resolveAppearance`. */
  variants: Partial<Record<Appearance, TokenValues>>;
}

const APPEARANCES = ["light", "dark"] as const;

/** 나중에 생겨 옛 테마에 없는 토큰. 그 테마의 다른 색으로 만든다 — 테마를 거절하지 않는다. */
const DERIVED: Partial<Record<TokenName, (value: (token: TokenName) => string) => string>> = {
  "ui.windowBorder": (value) =>
    `color-mix(in srgb, ${value("ui.border")} 94%, ${value("ui.mutedForeground")})`,
  "ui.innerBorder": (value) =>
    `color-mix(in srgb, ${value("ui.border")} 88%, ${value("ui.mutedForeground")})`,
};

// 마디는 영숫자만 받는다. `-` 를 허용하면 `a.b-c` 와 `a.b.c` 가 같은 변수(`--pw-a-b-c`)가 된다.
// 대소문자는 그대로 둔다 — CSS 사용자 정의 속성은 대소문자를 가리므로 `ui.fooBar` 와 `ui.foo.bar` 가 갈린다.
const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/;

/** 토큰 이름 → CSS 변수 이름. `ui.mutedForeground` → `--pw-ui-mutedForeground`. */
export function tokenCssVar(name: string): string {
  if (!TOKEN_NAME.test(name)) throw new Error(`토큰 이름이 아니다: ${name}`);
  return `--pw-${name.replaceAll(".", "-")}`;
}

/**
 * 테마 파일(JSON)을 검사해 읽는다. light · dark 변형 중 하나 이상이 있어야 하고, 있는 변형은 TOKENS 를 전부 문자열로
 * 정의해야 한다. 모르는 토큰은 버린다 — 더 새 앱을 위해 만든 테마가 이 앱에서도 열려야 하고, 주입되는 변수 집합이
 * 테마마다 달라지면 앞 테마의 값이 남는다.
 */
export function parseTheme(input: unknown): Theme {
  if (!isObject(input)) throw new Error("테마 파일이 객체가 아니다");
  const { id, label, variants } = input;
  if (typeof id !== "string" || id === "") throw new Error("테마 id 가 없다");
  if (typeof label !== "string") throw new Error(`테마 ${id}: label 이 문자열이 아니다`);
  if (!isObject(variants)) throw new Error(`테마 ${id}: variants 가 객체가 아니다`);
  const parsed: Theme["variants"] = {};
  for (const appearance of APPEARANCES) {
    const values = variants[appearance];
    if (values === undefined) continue;
    if (!isObject(values)) throw new Error(`테마 ${id}: ${appearance} 변형이 객체가 아니다`);
    const tokens = {} as TokenValues;
    for (const token of TOKENS) {
      const derive = values[token] === undefined ? DERIVED[token] : undefined;
      const value = derive ? derive((name) => String(values[name])) : values[token];
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`테마 ${id}: ${appearance}.${token} 이 없다`);
      }
      tokens[token] = value;
    }
    parsed[appearance] = tokens;
  }
  if (!parsed.light && !parsed.dark) throw new Error(`테마 ${id}: light · dark 변형이 하나도 없다`);
  return { id, label, variants: parsed };
}

/** 테마에 있는 변형. */
export function themeAppearances(theme: Theme): Appearance[] {
  return APPEARANCES.filter((appearance) => theme.variants[appearance]);
}

/**
 * 고른 외관(`wanted`)에 실제로 칠할 변형. 한쪽 변형만 있는 테마는 어느 외관을 골라도 그 변형을 칠한다 — 규칙의 정본은
 * docs/design/07-extensibility.md 「3. 테마」 「형식」 행.
 */
export function resolveAppearance(theme: Theme, wanted: Appearance): Appearance {
  if (theme.variants[wanted]) return wanted;
  return wanted === "light" ? "dark" : "light";
}

/** `style` 은 보통 `document.documentElement.style` 이다. */
export function applyTokens(style: Pick<CSSStyleDeclaration, "setProperty">, values: TokenValues) {
  for (const token of TOKENS) style.setProperty(tokenCssVar(token), values[token]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
