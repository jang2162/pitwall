// 화면의 작은 상태(트리의 접힘, 목록을 묶는 방법)를 적어 두는 곳. 저장은 프로젝트 상태가 한다(layout/project-state.ts). 감싸는 것이 없으면
// (다른 창 · 시험) 그 화면이 떠 있는 동안만 기억한다.

import { createContext, useContext, useState, useSyncExternalStore } from "react";

import { createPaneSizes, type KeyedStore } from "./pane-sizes";

export type ViewState = boolean | readonly string[];
export type ViewStates = KeyedStore<ViewState>;

export const createViewStates = createPaneSizes<ViewState>;

const ViewStatesContext = createContext<ViewStates | undefined>(undefined);
export const ViewStatesProvider = ViewStatesContext.Provider;

/** `id` 의 값과 바꾸는 함수. 적어 둔 것이 없거나 다른 꼴이면 `initial` 이다. `initial` 은 렌더마다 같은 값이어야 한다. */
export function useViewState(id: string, initial: boolean): [boolean, (next: boolean) => void];
export function useViewState(
  id: string,
  initial: readonly string[],
): [readonly string[], (next: readonly string[]) => void];
export function useViewState(id: string, initial: ViewState): [ViewState, (next: never) => void] {
  const [own] = useState(() => createViewStates());
  const store = useContext(ViewStatesContext) ?? own;
  const saved = useSyncExternalStore(store.subscribe, () => store.get(id));
  const same = saved !== undefined && Array.isArray(saved) === Array.isArray(initial);
  return [same ? saved : initial, (next) => store.set(id, next)];
}
