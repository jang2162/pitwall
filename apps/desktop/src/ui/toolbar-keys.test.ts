// @vitest-environment happy-dom
// 툴바의 키보드 이동(ui/toolbar-keys.ts, 19-v1-plan V1-45). 진짜 키로 밟은 것은 헤드리스 WebKit 검사(perf/focus-check)가 본다 —
// 여기는 tabIndex 를 맞추는 규칙과 키마다 옮기는지 · 두는지다.

import { afterEach, describe, expect, it } from "vitest";

import { rovingToolbar } from "./toolbar-keys";

let detach: (() => void) | undefined;
afterEach(() => {
  detach?.();
  detach = undefined;
  document.body.innerHTML = "";
});

function mount(html: string, orientation?: "vertical"): HTMLElement {
  document.body.innerHTML = `<button id="outside">outside</button><div role="toolbar"${
    orientation ? ` aria-orientation="${orientation}"` : ""
  }>${html}</div>`;
  const toolbar = document.querySelector<HTMLElement>("[role=toolbar]")!;
  detach = rovingToolbar(toolbar);
  return toolbar;
}

const byId = (id: string) => document.getElementById(id)!;
const tabbable = (toolbar: HTMLElement) =>
  [...toolbar.querySelectorAll<HTMLElement>("button, input, select")]
    .filter((el) => el.tabIndex === 0)
    .map((el) => el.id);

/** 포커스 요소에 키를 보내고, 키를 가져갔는지(`preventDefault`)를 돌려준다. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("rovingToolbar", () => {
  it("leaves one tab stop in the toolbar — the first enabled item, then the last one focused", () => {
    const toolbar = mount(
      '<button id="off" disabled>off</button><button id="a">a</button><button id="b">b</button>',
    );
    expect(tabbable(toolbar)).toEqual(["a"]);
    expect(byId("b").tabIndex).toBe(-1);
    // 마우스로 누르거나 화살표로 간 항목이 다음에 Tab 으로 들어올 자리다.
    byId("b").focus();
    expect(tabbable(toolbar)).toEqual(["b"]);
    byId("outside").focus();
    expect(tabbable(toolbar)).toEqual(["b"]);
  });

  it("moves with ← / → (wrapping) and Home / End, skipping disabled items", () => {
    mount(
      '<button id="a">a</button><button id="off" disabled>off</button><button id="b">b</button><button id="c">c</button>',
    );
    byId("a").focus();
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement!.id).toBe("b");
    press("ArrowRight");
    press("ArrowRight");
    expect(document.activeElement!.id).toBe("a");
    press("ArrowLeft");
    expect(document.activeElement!.id).toBe("c");
    press("Home");
    expect(document.activeElement!.id).toBe("a");
    press("End");
    expect(document.activeElement!.id).toBe("c");
    // ↑ / ↓ 는 가로 툴바의 것이 아니다.
    expect(press("ArrowDown")).toBe(false);
    expect(document.activeElement!.id).toBe("c");
  });

  it("leaves keys with a modifier to the window keymap", () => {
    mount('<button id="a">a</button><button id="b">b</button>');
    byId("a").focus();
    for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const)
      expect(press("ArrowRight", { [mod]: true })).toBe(false);
    expect(document.activeElement!.id).toBe("a");
  });

  it("leaves a key that ends a Korean composition to the field, also as WebKit's keyCode 229", () => {
    mount('<input id="text" value="한" /><button id="b">b</button>');
    const input = byId("text") as HTMLInputElement;
    input.focus();
    input.setSelectionRange(1, 1);
    expect(press("ArrowRight", { isComposing: true })).toBe(false);
    expect(press("ArrowRight", { keyCode: 229 })).toBe(false);
    expect(document.activeElement!.id).toBe("text");
  });

  it("lets a text field keep its caret keys — it leaves only from the start (←) or the end (→)", () => {
    mount('<button id="a">a</button><input id="text" value="abc" /><button id="b">b</button>');
    const input = byId("text") as HTMLInputElement;
    input.focus();
    input.setSelectionRange(1, 1);
    expect(press("ArrowRight")).toBe(false);
    expect(press("ArrowLeft")).toBe(false);
    // Home · End 는 글 칸의 것이다.
    expect(press("Home")).toBe(false);
    expect(press("End")).toBe(false);
    // 고른 글이 있으면 끝에 닿아도 옮기지 않는다.
    input.setSelectionRange(0, 3);
    expect(press("ArrowRight")).toBe(false);
    input.setSelectionRange(3, 3);
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement!.id).toBe("b");
    input.focus();
    input.setSelectionRange(0, 0);
    expect(press("ArrowLeft")).toBe(true);
    expect(document.activeElement!.id).toBe("a");
  });

  it("uses ↑ / ↓ in a vertical toolbar, and leaves them to a select", () => {
    mount(
      '<button id="a">a</button><select id="pick"><option>1</option><option>2</option></select><button id="b">b</button>',
      "vertical",
    );
    byId("a").focus();
    expect(press("ArrowRight")).toBe(false);
    expect(press("ArrowDown")).toBe(true);
    expect(document.activeElement!.id).toBe("pick");
    // select 의 ↑ / ↓ 는 값을 바꾼다.
    expect(press("ArrowDown")).toBe(false);
    expect(press("End")).toBe(true);
    expect(document.activeElement!.id).toBe("b");
  });

  it("ignores a popup inside the toolbar — its items keep their tab order and its keys", () => {
    const toolbar = mount(
      '<button id="a">a</button><div role="dialog"><input id="check" type="checkbox" /></div><button id="b">b</button>',
    );
    expect(byId("check").tabIndex).toBe(0);
    expect(tabbable(toolbar)).toEqual(["a", "check"]);
    byId("check").focus();
    expect(press("ArrowRight")).toBe(false);
  });

  it("follows items that appear or turn off later (a portal into the toolbar, a stop button)", async () => {
    const toolbar = mount('<button id="a">a</button><span id="slot"></span>');
    const late = document.createElement("button");
    late.id = "late";
    byId("slot").append(late);
    await flush();
    expect(late.tabIndex).toBe(-1);
    late.focus();
    expect(tabbable(toolbar)).toEqual(["late"]);
    // 탭 멈춤이던 항목이 꺼지면 처음 항목이 받는다 — 툴바가 Tab 에서 사라지지 않게.
    (late as HTMLButtonElement).disabled = true;
    await flush();
    expect(tabbable(toolbar)).toEqual(["a"]);
  });

  it("stops moving once detached", () => {
    mount('<button id="a">a</button><button id="b">b</button>');
    detach!();
    detach = undefined;
    byId("a").focus();
    expect(press("ArrowRight")).toBe(false);
  });
});
