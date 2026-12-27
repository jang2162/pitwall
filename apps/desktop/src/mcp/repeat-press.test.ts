// @vitest-environment happy-dom
// 앞 답의 되풀이인가를 창을 넘어서도 같은 시계로 본다. 새 창의 `timeStamp` 는 그 창이 열린 때부터 센다.
import { afterEach, beforeEach, expect, it } from "vitest";

import { addWindow } from "../window/app-windows";
import { answeredWith, type Press, repeatsAnswer } from "./repeat-press";

/** 본 창보다 1분 뒤에 열린 창. */
const LATER = 60_000;
let other: Window & typeof globalThis;
let remove: () => void;
beforeEach(() => {
  other = window.open("about:blank", "_blank", "width=300")! as Window & typeof globalThis;
  Object.defineProperty(other, "performance", {
    configurable: true,
    value: { timeOrigin: performance.timeOrigin + LATER, now: () => 0 },
  });
  remove = addWindow(other);
});
afterEach(() => remove());

const press = (at: Window, timeStamp: number): Press => ({
  detail: 0,
  clientX: 0,
  clientY: 0,
  timeStamp,
  target: at.document.body,
});

it("takes a deny in a new window long after an answer in the page", () => {
  answeredWith(press(window, LATER + 1_000));
  expect(repeatsAnswer(press(other, 5_000))).toBe(false);
});

it("drops the second press even when the next request comes up in the other window", () => {
  answeredWith(press(other, 1_000));
  expect(repeatsAnswer(press(window, LATER + 1_200))).toBe(true);
  expect(repeatsAnswer(press(other, 1_400))).toBe(true);
  expect(repeatsAnswer(press(other, 2_500))).toBe(false);
});
