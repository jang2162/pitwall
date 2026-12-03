// 창의 `.http` 에디터 호스트를 거는 자리(http-feature.tsx 가 건다). 텍스트 뷰어는 이것만 import 한다 — 디버그의 editor-host.ts 와
// 같은 까닭(확장 목록과 순환하지 않게).

import { create } from "zustand";

import type { EditorHttp } from "./http-runner";

/** 이 창의 `.http` 호스트. 없으면(웰컴 · 파일 창 · 시험) ▶ 거터가 꺼진다. */
export const httpEditorHost = create<{ host: EditorHttp | undefined }>(() => ({
  host: undefined,
}));
