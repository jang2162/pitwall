// 창마다 보고 있는 에디터. 상태바는 저마다 제 창의 것을 보인다(status-bar.tsx) — 프로젝트 창과 에디터 탭의 새 창이 서로 다른 파일을 보인다.

import { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";

import { activeWorktreeStore } from "../open-with/active-worktree";
import { pageDocument } from "../window/app-windows";

export interface WindowEditor {
  /** 그 창에서 마지막으로 쓴 파일 탭의 문서 경로. 뷰가 없으면(읽는 중 · 이미지 · 파일이 아닌 탭) 없다. */
  path?: string;
  /** 그 탭이 파일 탭이면 그 체크아웃의 열쇠. 메인 체크아웃이면 `null`. */
  checkout?: string | null;
  line: number;
  column: number;
  /** 고른 글자 수(모든 선택 범위의 합). */
  chars: number;
  /** 고른 범위 안의 줄바꿈 수. */
  breaks: number;
  /** 커서(선택 범위) 수(M4-14). 둘 이상이면 줄:열 대신 「N 커서」. */
  cursors: number;
  /** 컬럼 선택 모드(M4-14 — extensions/multi-cursor.ts). */
  columnMode: boolean;
}

export const NO_EDITOR: WindowEditor = {
  line: 1,
  column: 1,
  chars: 0,
  breaks: 0,
  cursors: 1,
  columnMode: false,
};

/** 창의 문서 → 그 창의 에디터. `useEditorStatusItems` 를 부른 페이지가 채운다. */
export const windowEditors = createStore<{ readonly by: ReadonlyMap<Document, WindowEditor> }>(
  () => ({ by: new Map() }),
);

/** 이 화면이 보일 에디터의 창. 새 창의 상태바가 제 문서를 준다. */
export const EditorWindowContext = createContext<Document | undefined>(undefined);

export function useWindowEditor(): WindowEditor {
  const doc = useContext(EditorWindowContext) ?? pageDocument;
  return useStore(windowEditors, (s) => s.by.get(doc) ?? NO_EDITOR);
}

/** 새 창이 보이는 파일이 활성 체크아웃 밖의 것인가. 프로젝트 창은 늘 활성 체크아웃을 보인다. */
export function useTabIsElsewhere(): boolean {
  const own = useContext(EditorWindowContext);
  const { checkout } = useWindowEditor();
  const active = useStore(activeWorktreeStore, (s) => s.top);
  return own !== undefined && checkout !== undefined && (checkout ?? undefined) !== active;
}
