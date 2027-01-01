// @vitest-environment happy-dom
// 그리다 오류가 난 부분만 이유와 「다시 시도」 로 바뀌고 나머지는 남는지. 받는 것이 없으면 React 가 창의 모든 것을 지워 빈 화면이 된다.

import { LocalizationProvider } from "@fluent/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { PartBoundary } from "./part-boundary";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div>";
  // React 는 받은 오류도 console.error 로 적는다.
  vi.spyOn(console, "error").mockImplementation(() => {});
  root = createRoot(document.body.firstElementChild!);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the rest of the window and draws the part again on Retry", async () => {
  // 창의 로그(ui-log.ts)는 전역 오류를 듣는다. 받은 오류도 거기로 간다.
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  let broken = true;
  const Part = () => {
    if (broken) throw new Error("files is undefined");
    return <p>the part</p>;
  };
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <p>the rest</p>
        <PartBoundary>
          <Part />
        </PartBoundary>
      </LocalizationProvider>,
    ),
  );
  expect(document.body.textContent).toContain("the rest");
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("화면을 표시하지 못했습니다");
  expect(alert?.textContent).toContain("files is undefined");
  expect(reported).toHaveBeenCalledWith(new Error("files is undefined"));

  broken = false;
  await act(async () => alert!.querySelector("button")!.click());
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("the part");
});
