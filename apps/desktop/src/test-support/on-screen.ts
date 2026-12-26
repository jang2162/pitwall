// happy-dom 의 IntersectionObserver 는 알리지 않는다. 어떤 요소가 화면에 들어왔는지를 시험이 정한다.

import { vi } from "vitest";

type Callback = (entries: { isIntersecting: boolean }[]) => void;

/** 지켜보는 요소마다 `shows` 가 참이면 들어왔다고 알린다. 돌려준 함수는 판정을 다시 한다(굴렸다). */
export function screenShows(shows: (element: Element) => boolean): () => void {
  const watched = new Map<Element, Callback>();
  const tell = (element: Element, callback: Callback) =>
    callback([{ isIntersecting: shows(element) }]);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private readonly mine = new Set<Element>();
      constructor(private readonly callback: Callback) {}
      observe(element: Element) {
        this.mine.add(element);
        watched.set(element, this.callback);
        tell(element, this.callback);
      }
      unobserve(element: Element) {
        this.mine.delete(element);
        watched.delete(element);
      }
      disconnect() {
        for (const element of this.mine) watched.delete(element);
        this.mine.clear();
      }
    },
  );
  return () => watched.forEach((callback, element) => tell(element, callback));
}

export const showEverything = () => screenShows(() => true);
