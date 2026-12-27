// @vitest-environment happy-dom
// 듣기를 잃은 상자 안의 화면을 새로 그린다(revive.tsx).
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { forgetRevived, Revivable, revive } from "./revive";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let dead: HTMLElement;

function Counter() {
  const [n, setN] = useState(0);
  return (
    <button type="button" onClick={() => setN(n + 1)}>
      {n}
    </button>
  );
}

beforeEach(async () => {
  const outer = document.createElement("div");
  document.body.append(outer);
  root = createRoot(outer);
  await act(async () =>
    root.render(
      // 듣기를 잃은 상자를 흉내 낸다: 안에서 난 사건이 React 가 듣는 곳까지 올라가지 않는다.
      <div data-dead="">
        <Revivable id="p">
          <Counter />
        </Revivable>
      </div>,
    ),
  );
  dead = outer.querySelector("[data-dead]")!;
  dead.addEventListener("click", (e) => e.stopPropagation());
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  forgetRevived();
});

const press = () => act(async () => dead.querySelector("button")!.click());
const shown = () => dead.querySelector("button")!.textContent;

it("answers presses again once it is drawn anew, every time", async () => {
  await press();
  expect(shown()).toBe("0");
  for (let time = 1; time <= 2; time++) {
    await act(async () => revive(["p"]));
    expect(shown()).toBe("0");
    await press();
    expect(shown()).toBe("1");
    expect(dead.querySelectorAll("button")).toHaveLength(1);
  }
});

it("leaves the other panels as they are", async () => {
  const before = dead.querySelector("button");
  await act(async () => revive(["q"]));
  expect(dead.querySelector("button")).toBe(before);
});
