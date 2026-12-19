// 에디터 색 · 글꼴. 색은 테마 토큰의 CSS 변수(src/theme/tokens.ts)로만 읽어 테마가 바뀌면 다시 만들지 않아도 따라 바뀐다. 글꼴은
// 시스템 고정폭(결정 M1-D17).

import { EditorView } from "@codemirror/view";

import type { EditorFeature } from ".";

export const CODE_FONT = '"SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--pw-editor-background)",
    color: "var(--pw-editor-foreground)",
    fontSize: "13px",
  },
  ".cm-scroller": { fontFamily: CODE_FONT, lineHeight: "1.5" },
  ".cm-content": { caretColor: "var(--pw-editor-foreground)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--pw-editor-foreground)" },
  ".cm-gutters": {
    backgroundColor: "var(--pw-editor-background)",
    color: "var(--pw-ui-mutedForeground)",
    border: "none",
  },
  // 패널 틀(찾기 줄 · 언어 서버 배너). 덮지 않으면 CodeMirror 의 라이트 기본값(검은 글자 · 밝은 선)이 다크에도 남는다. 선은 안의
  // 줄이 스스로 긋는다.
  ".cm-panels": {
    backgroundColor: "var(--pw-ui-panelBackground)",
    color: "var(--pw-ui-foreground)",
  },
  ".cm-panels-top": { borderBottom: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--pw-ui-hoverBackground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--pw-editor-selectionBackground)",
  },
});

export const theme: EditorFeature = {
  id: "theme",
  extension: () => editorTheme,
};
