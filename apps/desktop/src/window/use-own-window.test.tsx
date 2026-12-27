// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";

import { settleWindows } from "./settle";
import { useGlideWindow } from "./use-own-window";

let clean = () => {};
afterEach(() => clean());

// Glide 는 받은 창을 effect 에 적고 그다음 그리기에 쓴다. 받은 값이 같으면 다시 그리지 않는다.
it("hands Glide the window of the tab again in a new value, so that it draws once more", async () => {
  const given: { eventTarget: Window }[] = [];
  function Grid() {
    const ref = useRef<HTMLDivElement>(null);
    const listening = useGlideWindow(ref);
    if (given.at(-1) !== listening) given.push(listening);
    return <div ref={ref} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  clean = () => act(() => root.unmount());
  await act(async () => root.render(<Grid />));
  expect(given.map((g) => g.eventTarget)).toEqual([window]);

  const own = window.open("about:blank")!;
  own.document.body.append(host);
  await act(async () => settleWindows());
  expect(given.slice(1).map((g) => g.eventTarget === own)).toEqual([true, true]);

  document.body.append(host);
  await act(async () => settleWindows());
  expect(given.slice(3).map((g) => g.eventTarget === window)).toEqual([true, true]);
});
