// @vitest-environment happy-dom
// 터미널의 입력기(xterm-ime.ts). 이벤트의 차례 · 종류 · 입력 칸의 글은 실제 WKWebView(macOS 27.3)에서 적은 것이다: 입력 칸이 먼저 바뀌고
// keydown(229)이 뒤에 온다. 입력기가 WebKit 을 부르는 것(첫 자모는 넣고 그 뒤는 앞 음절을 바꾼다)은 두벌식의 것을 흉내 냈다.

import { afterEach, beforeEach, expect, it } from "vitest";

import { XtermView } from "./xterm-view";

let view: XtermView;
let sent: string[];

const ta = () => view.term.textarea!;
const shown = () => view.term.element!.querySelector(".composition-view.active")?.textContent ?? "";

function fire(type: string, inputType: string, data: string | null) {
  ta().dispatchEvent(new InputEvent(type, { inputType, data, bubbles: true, composed: true }));
}

function edit(inputType: string, data: string | null, value: string) {
  fire("beforeinput", inputType, data);
  ta().value = value;
  fire("input", inputType, data);
}

function keydown(key: string, keyCode: number, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", {
    key,
    keyCode,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  ta().dispatchEvent(e);
  return e;
}

/** 입력기가 쓴 키의 끝. */
function used() {
  keydown("Process", 229);
  ta().dispatchEvent(new KeyboardEvent("keyup", { key: "k", keyCode: 75, bubbles: true }));
}

/** 새 음절의 첫 자모. */
function insert(text: string) {
  edit("insertText", text, ta().value + text);
  used();
}

/** 앞 음절을 바꾼다. */
function replace(text: string) {
  edit("insertReplacementText", text, ta().value.slice(0, -1) + text);
  used();
}

const type = (...steps: string[]) =>
  steps.forEach((step) => (step[0] === "+" ? insert(step.slice(1)) : replace(step)));

const enter = () => keydown("Enter", 13);

function compose(text: string, base: string) {
  const event = (name: string, data: string) =>
    ta().dispatchEvent(new CompositionEvent(name, { data, bubbles: true }));
  event("compositionstart", "");
  for (let i = 1; i <= text.length; i++) {
    event("compositionupdate", text.slice(0, i));
    edit("insertCompositionText", text.slice(0, i), base + text.slice(0, i));
    used();
  }
  return () => {
    edit("deleteCompositionText", null, base);
    edit("insertFromComposition", text, base + text);
    event("compositionend", text);
  };
}

beforeEach(() => {
  view = new XtermView(() => undefined, {}, { bases: async () => [], worktree: () => undefined });
  view.attach(document.body.appendChild(document.createElement("div")));
  sent = [];
  view.term.onData((data) => sent.push(data));
  view.focus();
});

afterEach(() => {
  view.dispose();
  document.body.innerHTML = "";
});

it("sends each Korean syllable once, when the next one starts or a key ends it", () => {
  type("+ㅎ", "하", "한");
  expect(sent).toEqual([]);
  expect(shown()).toBe("한");
  type("+ㄱ", "그", "글");
  expect(sent).toEqual(["한"]);
  expect(shown()).toBe("글");
  enter();
  expect(sent).toEqual(["한", "글", "\r"]);
  expect(shown()).toBe("");
});

it("keeps typing right after Enter empties the field", () => {
  type("+ㅎ", "하");
  enter();
  type("+ㄴ", "나");
  enter();
  expect(sent.join("")).toBe("하\r나\r");
});

it("sends a syllable that splits in two as it ends up", () => {
  type("+ㅎ", "호", "회", "횡", "회으", "의");
  enter();
  expect(sent.join("")).toBe("회의\r");
});

it("gives the input method a field with a size, so that it can find the syllable to replace", () => {
  expect(ta().style.minWidth).toBe("1px");
  expect(ta().style.minHeight).toBe("1px");
});

it("sends the held syllable before the key that follows it", () => {
  const cases: [() => void, string][] = [
    [() => keydown("ArrowLeft", 37), "\x1b[D"],
    [() => keydown("c", 67, { ctrlKey: true }), "\x03"],
    [() => keydown("a", 65), "a"],
  ];
  for (const [press, key] of cases) {
    sent.length = 0;
    type("+ㅎ", "하");
    press();
    expect(sent.join("")).toBe(`하${key}`);
  }
});

it("sends a space once, though the browser also puts it in the field", () => {
  type("+ㅎ", "하");
  keydown(" ", 32);
  const press = new KeyboardEvent("keypress", {
    key: " ",
    charCode: 32,
    keyCode: 32,
    bubbles: true,
    cancelable: true,
  });
  ta().dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  // 입력기가 빈칸을 넣으면 WebKit 은 NBSP 로 두었다가 글자가 이어질 때 바꾼다.
  edit("insertText", " ", `${ta().value}\u00a0`);
  used();
  edit("insertText", "ㅎ", `${ta().value.replace("\u00a0", " ")}ㅎ`);
  used();
  enter();
  expect(sent.join("")).toBe("하  ㅎ\r");
});

it("does not end the syllable on Shift, which a double consonant needs", () => {
  type("+ㅇ", "이");
  keydown("Shift", 16, { shiftKey: true });
  expect(sent).toEqual([]);
  type("있");
  enter();
  expect(sent.join("")).toBe("있\r");
});

it("takes Backspace off the held syllable first, then hands it to the shell", () => {
  type("+ㅎ", "하", "ㅎ");
  expect(keydown("Backspace", 8).defaultPrevented).toBe(true);
  expect([sent, shown()]).toEqual([[], ""]);
  keydown("Backspace", 8);
  expect(sent).toEqual(["\x7f"]);
});

it("deletes in the shell what the input method rewrites after it was sent", () => {
  type("+ㅎ", "하", "+ㄴ");
  expect(sent).toEqual(["하"]);
  edit("insertReplacementText", "한", "한");
  used();
  enter();
  expect(sent.join("")).toBe("하\x7f한\r");
});

it("sends the held syllable on a press, a paste and when the focus leaves", () => {
  const ways: [string, () => Event][] = [
    ["mousedown", () => new MouseEvent("mousedown", { bubbles: true })],
    ["blur", () => new FocusEvent("blur")],
    ["paste", () => new Event("paste", { bubbles: true })],
  ];
  for (const [name, event] of ways) {
    sent.length = 0;
    type("+ㅎ", "하");
    ta().dispatchEvent(event());
    expect(sent[0], name).toBe("하");
    type("+ㄴ", "나");
    enter();
    expect(sent.join(""), name).toBe("하나\r");
  }
});

it("sends a composition once when it ends", () => {
  const end = compose("にほん", "");
  expect(sent).toEqual([]);
  expect(shown()).toBe("にほん");
  end();
  expect(sent).toEqual(["にほん"]);
  expect(shown()).toBe("");
  enter();
  expect(sent.join("")).toBe("にほん\r");
});

it("joins syllables that come as a composition with those that do not", () => {
  type("+ㅇ", "아", "안");
  compose("녕", "안")();
  type("+ㅎ", "하");
  enter();
  expect(sent.join("")).toBe("안녕하\r");
});

it("does not repeat a composition that Ctrl+C sent before it ended", () => {
  compose("하", "");
  keydown("c", 67, { ctrlKey: true });
  edit("insertFromComposition", "하", "하");
  ta().dispatchEvent(new CompositionEvent("compositionend", { data: "하", bubbles: true }));
  enter();
  expect(sent.join("")).toBe("하\x03\r");
});

it("sends text that comes without a key, such as an emoji, at once", () => {
  edit("insertText", "😀", "😀");
  expect(sent).toEqual(["😀"]);
});
