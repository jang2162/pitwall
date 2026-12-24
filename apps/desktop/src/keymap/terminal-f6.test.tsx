// @vitest-environment happy-dom
// 토스트가 떠 있어도 터미널의 F6 은 터미널이 받는다(terminal-f6.ts). 토스트 영역은 앱이 쓰는 실제 부품으로 그린다.

import { LocalizationProvider } from "@fluent/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { toast, Toasts } from "../ui/toast";
import { leaveF6ToTerminal } from "./terminal-f6";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
let got: string[];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  got = [];
  document.body.innerHTML =
    '<div id="app"></div><div class="xterm"><textarea></textarea></div><input>';
  for (const el of document.querySelectorAll("textarea, input"))
    el.addEventListener("keydown", (e) => got.push(`${el.localName} ${(e as KeyboardEvent).key}`));
  window.addEventListener("keydown", leaveF6ToTerminal, true);
  root = createRoot(document.getElementById("app")!);
});

afterEach(async () => {
  window.removeEventListener("keydown", leaveF6ToTerminal, true);
  await act(async () => toast.close("t"));
  act(() => root.unmount());
});

const render = (locale: "ko" | "en") =>
  act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization(locale)}>
        <Toasts />
      </LocalizationProvider>,
    ),
  );

const press = (selector: string, shiftKey = false) => {
  const el = document.querySelector<HTMLElement>(selector)!;
  el.focus();
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F6", shiftKey, bubbles: true, cancelable: true }),
    );
  });
  return document.activeElement === el;
};

it("gives F6 to the terminal while a toast region is a landmark, and to the toast elsewhere", async () => {
  await render("ko");
  await act(async () => void toast({ id: "t", color: "danger", title: "실패" }));
  // 떠 있는 동안 영역의 이름이 바뀌면 react-aria 가 landmark 로 등록한다.
  await render("en");
  // 등록됐다는 증거: 터미널 밖의 F6 은 토스트가 가져간다.
  expect(press("input")).toBe(false);
  expect(got).toEqual([]);
  expect(press("textarea")).toBe(true);
  expect(press("textarea", true)).toBe(true);
  expect(got).toEqual(["textarea F6", "textarea F6"]);
});
