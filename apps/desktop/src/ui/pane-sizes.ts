// 창 안을 나눈 칸의 크기를 적어 두는 곳(split.tsx 가 쓴다). 저장은 프로젝트 상태가 한다(layout/project-state.ts).

/** 사람이 정한 칸의 크기. 값은 px 이거나 나눈 자리 전체에 대한 비율이다(split.tsx 의 `PaneInitial`). */
export interface PaneSizes {
  get(id: string): number | undefined;
  /** `undefined` 는 처음 크기로. */
  set(id: string, value: number | undefined): void;
  subscribe(listener: () => void): () => void;
}

/** 메모리에만 두는 크기. `saved` 는 저장본을 가리킨다(project-state.ts). */
export function createPaneSizes(
  saved: () => Record<string, number> = (() => {
    const own = {};
    return () => own;
  })(),
  changed: () => void = () => {},
): PaneSizes {
  const listeners = new Set<() => void>();
  return {
    get: (id) => saved()[id],
    set(id, value) {
      if (saved()[id] === value) return;
      if (value === undefined) delete saved()[id];
      else saved()[id] = value;
      changed();
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
