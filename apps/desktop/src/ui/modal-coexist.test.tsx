// @vitest-environment happy-dom
/// <reference types="node" />
// 옮기는 동안 `@develma/ui`(React Aria) 창과 Radix 창이 한 화면에 있다. 편집 창이 떠 있을 때 Host 가 부르는 창(MCP 승인 · git 암호 …)이
// 그 위에 뜰 수 있다 — 그 창이 막히거나(`inert`) 포커스를 되뺏기면 사람은 답할 수 없다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Dialog as UiDialog } from "@develma/ui";
import { LocalizationProvider } from "@fluent/react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { ConfirmDialog } from "./dialog";
import * as RadixDialog from "./radix-dialog";

vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
let arrive: () => void;

function Screen() {
  const [asked, setAsked] = useState(false);
  arrive = () => setAsked(true);
  return (
    <>
      <UiDialog isOpen onOpenChange={() => {}} title="Edit">
        <input aria-label="name" autoFocus />
      </UiDialog>
      <RadixDialog.Root open={asked} onOpenChange={setAsked}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay data-part="overlay" />
          <RadixDialog.Content aria-describedby={undefined}>
            <RadixDialog.Title>Allow?</RadixDialog.Title>
            <button>Deny</button>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    </>
  );
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root.render(<Screen />));
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

it("lets a Radix dialog that arrives over an open part dialog be answered", async () => {
  await act(async () => arrive());
  await settle();
  const deny = [...document.querySelectorAll("button")].find((b) => b.textContent === "Deny")!;
  expect(deny.closest("[inert], [aria-hidden=true]")).toBeNull();
  expect(document.activeElement).toBe(deny);
  await act(async () => deny.focus());
  await settle();
  expect(document.activeElement).toBe(deny);
});

it("holds a part dialog back until the Radix dialog that was there first is answered", async () => {
  const answered = vi.fn<(ok: boolean) => void>();
  function Late({ radix }: { radix: boolean }) {
    return (
      <>
        <RadixDialog.Root open={radix}>
          <RadixDialog.Portal>
            <RadixDialog.Content aria-describedby={undefined}>
              <RadixDialog.Title>Allow?</RadixDialog.Title>
              <button>Deny</button>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        </RadixDialog.Root>
        {late && (
          <ConfirmDialog
            danger
            title="Delete for good?"
            confirmLabel="Delete"
            cancelLabel="Keep"
            onAnswer={answered}
          />
        )}
      </>
    );
  }
  let late = false;
  await act(async () => root.render(<Late radix />));
  await settle();
  late = true;
  await act(async () => root.render(<Late radix />));
  await settle();
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Deny");

  await act(async () => root.render(<Late radix={false} />));
  await settle();
  expect(document.activeElement?.textContent).toBe("Keep");
  expect(answered).not.toHaveBeenCalled();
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

it("is what every remaining Radix dialog goes through", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..");
  const direct = (readdirSync(src, { recursive: true }) as string[])
    .filter((path) => /(?<!\.test)\.tsx$/.test(path) && !path.endsWith("radix-dialog.tsx"))
    .filter((path) =>
      readFileSync(join(src, path), "utf8").includes('from "@radix-ui/react-dialog"'),
    );
  expect(direct).toEqual([]);
});
