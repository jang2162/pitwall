// @vitest-environment happy-dom
// 찾기 팝업의 틀: 줄을 마우스로 눌러 포커스가 창 자체로 가도 키가 부르는 쪽에 닿는다.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Popup } from "./popup";

vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
const keys: string[] = [];
const onClose = vi.fn();

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  keys.length = 0;
  onClose.mockClear();
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root.render(
      <Popup label="찾기" onClose={onClose}>
        <div
          onKeyDown={(e) => {
            keys.push(e.key);
            if (e.key === "ArrowDown") e.preventDefault();
          }}
        >
          <input autoFocus />
        </div>
      </Popup>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const input = () => document.querySelector("input")!;

/** 창 자체에 포커스를 두고 누른다. 막혔으면(기본 동작이 없으면) 참. */
async function pressOnPanel(init: KeyboardEventInit): Promise<boolean> {
  const panel = document.querySelector<HTMLElement>("[role=dialog]")!;
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    panel.focus();
    expect(document.activeElement).toBe(panel);
    panel.dispatchEvent(e);
  });
  return e.defaultPrevented;
}

it("hands a key pressed on the panel to the input, once", async () => {
  expect(await pressOnPanel({ key: "ArrowDown" })).toBe(true);
  expect(keys).toEqual(["ArrowDown"]);
  expect(document.activeElement).toBe(input());
  // 글자는 막지 않는다 — 브라우저가 옮겨 간 칸에 넣는다.
  expect(await pressOnPanel({ key: "a" })).toBe(false);
  expect(await pressOnPanel({ key: "Enter", metaKey: true })).toBe(false);
  expect(keys).toEqual(["ArrowDown", "a", "Enter"]);
});

it("keeps Tab from the focus trap, which would select the query, when there is nowhere to go", async () => {
  const seen: string[] = [];
  const onDocument = (e: Event) => void seen.push((e as KeyboardEvent).key);
  document.addEventListener("keydown", onDocument);
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => void input().dispatchEvent(tab));
  document.removeEventListener("keydown", onDocument);
  expect(keys).toEqual(["Tab"]);
  expect(seen).toEqual([]);
  expect(tab.defaultPrevented).toBe(true);
});

it("leaves copying to the browser and closes once on Escape", async () => {
  expect(await pressOnPanel({ key: "c", metaKey: true })).toBe(false);
  expect(keys).toEqual([]);
  expect(document.activeElement).not.toBe(input());
  for (const key of ["Shift", "Alt", "Meta"]) await pressOnPanel({ key });
  expect(document.activeElement).not.toBe(input());
  await pressOnPanel({ key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});
