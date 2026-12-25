// @vitest-environment happy-dom
// 공용 대화상자(dialog.tsx). 편집 창이 떠 있을 때 Host 가 부르는 창(MCP 승인 · git 암호 …)이 그 위에 뜰 수 있다 — 그 창이 막히거나
// (`inert`) 포커스를 되뺏기면 사람은 답할 수 없다.

import { LocalizationProvider } from "@fluent/react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { ConfirmDialog, Dialog } from "./dialog";

vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;

const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

it("lets a dialog that arrives over an open one be answered, then gives the focus back", async () => {
  let arrive: (asked: boolean) => void = () => {};
  const answered = vi.fn<(ok: boolean) => void>();
  function Screen() {
    const [asked, setAsked] = useState(false);
    arrive = setAsked;
    return (
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <Dialog title="Edit" onClose={() => {}}>
          <input aria-label="name" autoFocus />
        </Dialog>
        {asked && (
          <ConfirmDialog
            danger
            title="Allow?"
            confirmLabel="Allow"
            cancelLabel="Deny"
            onAnswer={answered}
          />
        )}
      </LocalizationProvider>
    );
  }
  await act(async () => root.render(<Screen />));
  await settle();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("name");

  await act(async () => arrive(true));
  await settle();
  const deny = [...document.querySelectorAll("button")].find((b) => b.textContent === "Deny")!;
  expect(deny.closest("[inert], [aria-hidden=true]")).toBeNull();
  expect(document.activeElement).toBe(deny);
  await act(async () => deny.click());
  expect(answered).toHaveBeenCalledWith(false);

  await act(async () => arrive(false));
  await settle();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("name");
});

it("reads what a confirmation is about with its title", async () => {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <ConfirmDialog
          title="Delete"
          description="a.txt goes to the trash"
          confirmLabel="Move"
          cancelLabel="Keep"
          onAnswer={() => {}}
        />
      </LocalizationProvider>,
    ),
  );
  await settle();
  const id = document.querySelector("[role=dialog]")!.getAttribute("aria-describedby")!;
  expect(document.getElementById(id)?.textContent).toBe("a.txt goes to the trash");
});

/** 단추를 두 번 누르면 둘째가 막 뜬 창의 바깥에 떨어진다(실행 단추 → 첫 실행 확인). */
it("stays open when the second press of a double click lands outside, and closes on a later one", async () => {
  const closed = vi.fn<() => void>();
  let now = 1_000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const pressOutside = () =>
    act(async () => {
      for (const type of ["pointerdown", "pointerup", "click"])
        document.body.dispatchEvent(
          new PointerEvent(type, { bubbles: true, button: 0, pointerType: "mouse" }),
        );
    });
  try {
    await act(async () =>
      root.render(
        <LocalizationProvider l10n={bundledLocalization("ko")}>
          <Dialog title="Run?" isDismissable onClose={closed}>
            text
          </Dialog>
        </LocalizationProvider>,
      ),
    );
    now += 200;
    await pressOutside();
    expect(closed).not.toHaveBeenCalled();

    now += 100;
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closed).toHaveBeenCalledTimes(1);

    now += 400;
    await pressOutside();
    expect(closed).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});
