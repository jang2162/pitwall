// @vitest-environment happy-dom
// 원격 askpass 다이얼로그의 머신 이름(18-m7-plan M7-15 웹뷰 시험): 다른 머신의 git · ssh 가 낸 질문이면 다이얼로그에 그 머신 이름이
// 글로 보이고, 이 머신의 질문이면 없다. 앱(main.tsx)처럼 StrictMode 로 그린다.

import { LocalizationProvider } from "@fluent/react";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitPromptAnswer } from "@pitwall/rpc-client";

import { bundledLocalization } from "../i18n/testing";
import { ARM_DELAY_MS } from "../ui/armed";
import { AskpassDialog, type AskpassPrompt, askpassText, MAX_PROMPT_CHARS } from "./git-prompts";

// 키맵의 팝업 표시는 이 시험이 보는 것이 아니다(키맵 제공자는 Host 연결을 요구한다).
vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function render(
  machine: string | undefined,
  locale = "ko",
  text = "Password for 'https://me@git.example': ",
  onAnswer: (answer: GitPromptAnswer) => void = () => {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <StrictMode>
        <LocalizationProvider l10n={bundledLocalization(locale)}>
          <AskpassDialog
            prompt={{ promptId: 1, text, hint: "secret" }}
            machine={machine}
            onAnswer={onAnswer}
          />
        </LocalizationProvider>
      </StrictMode>,
    ),
  );
}

const machineLine = () =>
  document.querySelector("[data-testid=git-askpass-dialog] [data-testid=git-askpass-machine]");

it("names the remote machine in a remote askpass dialog", () => {
  render("mini");
  expect(machineLine()?.textContent).toBe("mini 의 git · ssh 가 묻는다");
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  render("mini", "en");
  expect(machineLine()?.textContent).toBe("Asked by git or ssh on mini");
});

it("shows no machine line for a question of this machine", () => {
  render(undefined);
  expect(document.querySelector("[data-testid=git-askpass-dialog]")).not.toBeNull();
  expect(machineLine()).toBeNull();
});

/** 원격(Relay)이 낸 글은 Desktop 도 걷는다(M7-P19 · 리뷰 F5): 제어 · 양방향 문자를 빼고 512 자에서 자른다. 줄바꿈은 남는다. */
it("cleans a remote question on the desktop as well", () => {
  expect(askpassText("\u001b[2JPass\u202Eword\u0085:\tx\nnext")).toBe("[2JPassword: x\nnext");
  const long = askpassText("a".repeat(MAX_PROMPT_CHARS + 10));
  expect(long).toBe(`${"a".repeat(MAX_PROMPT_CHARS)}…`);
  expect(askpassText("ok")).toBe("ok");

  render("mini", "ko", "Pass\u202Eword\u0007 for x: " + "b".repeat(600));
  const description = document.querySelector("[data-testid=git-askpass-dialog]")?.textContent ?? "";
  expect(description).not.toContain("\u202E");
  expect(description).not.toContain("\u0007");
  expect(description).toContain("Password for x: ");
  expect(description).toContain("…");
  expect(description).not.toContain("b".repeat(MAX_PROMPT_CHARS));
});

// 실기 2회차 F-7: 칸에 보이는 값이 답이다. 접근성 도구(값 설정) · 자동 채우기처럼 `input` 이벤트 없이 칸의 값이 바뀌어도 [확인] 은 그
// 값을 보낸다 — React 상태만 읽으면 칸에 글자가 보이는데 빈 값이 git 에 간다.
it("answers with what the field holds even when it changed without an input event", () => {
  vi.useFakeTimers();
  const answers: GitPromptAnswer[] = [];
  render("mini", "ko", "Username for 'http://127.0.0.1:18766': ", (a) => answers.push(a));
  const input = document.querySelector<HTMLInputElement>("[data-testid=git-askpass-dialog] input")!;
  act(() => void vi.advanceTimersByTime(ARM_DELAY_MS));
  input.value = "typed-user";
  act(() => buttonNamed("확인").click());
  vi.useRealTimers();
  expect(answers).toEqual([{ kind: "askpass", value: "typed-user" }]);
});

// --- 뜬 뒤의 잠금(PT-04 리뷰 R1) · 묻는 쪽(R2). ---

const dialog = () => document.querySelector<HTMLElement>("[data-testid=git-askpass-dialog]")!;
const field = () => dialog().querySelector<HTMLInputElement>("input")!;
const locked = () => dialog().querySelector("[data-locked]") !== null;
const buttonNamed = (name: string) =>
  [...dialog().querySelectorAll("button")].find((b) => b.textContent === name)!;
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** 포커스가 있는 자리에 키를 누른다. 다이얼로그가 버렸으면 참. */
function key(name: string, mods: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...mods,
  });
  act(() => void (document.activeElement ?? document.body).dispatchEvent(event));
  return event.defaultPrevented;
}
const point = (el: Element) =>
  act(() => void el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));

/** 나중에 뜬 다른 창을 흉내 낸다 — 포털이라 body 의 끝에 붙는다. 돌려준 함수가 닫는다. */
async function cover() {
  const settle = () =>
    act(async () => {
      // 붙고 떨어진 것을 듣는 쪽(MutationObserver)이 돈다.
      await vi.advanceTimersByTimeAsync(0);
    });
  const other = document.createElement("div");
  other.innerHTML = '<div role="dialog"></div>';
  document.body.append(other);
  await settle();
  return async () => {
    other.remove();
    await settle();
  };
}

describe("the lock right after it opens", () => {
  let answers: GitPromptAnswer[];
  let focused: boolean;
  function ask(over: Partial<AskpassPrompt> = {}, asker: "git" | "ssh" = "ssh") {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root!.render(
        <StrictMode>
          <LocalizationProvider l10n={bundledLocalization("ko")}>
            <AskpassDialog
              prompt={{ promptId: 1, text: "me@mini's password: ", hint: "secret", ...over }}
              asker={asker}
              onAnswer={(a) => answers.push(a)}
            />
          </LocalizationProvider>
        </StrictMode>,
      ),
    );
  }
  beforeEach(() => {
    vi.useFakeTimers();
    answers = [];
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["git", "ssh"] as const)(
    "drops what was being typed until the keys pause for a second (%s)",
    (asker) => {
      ask({}, asker);
      expect(document.activeElement).toBe(field());
      expect(locked()).toBe(true);
      expect(field().readOnly).toBe(true);
      expect(dialog().querySelector("[data-testid=git-askpass-lock]")?.className).not.toMatch(
        /invisible/,
      );
      // 1초가 넘게 쳐도 풀리지 않는다.
      for (const name of ["c", "o", "n", " ", "Tab", "Enter", "Escape", "x"]) {
        wait(ARM_DELAY_MS - 1);
        expect(key(name), name).toBe(true);
      }
      expect(key("Enter", { metaKey: true })).toBe(true);
      expect(locked()).toBe(true);
      expect(answers).toEqual([]);

      wait(ARM_DELAY_MS - 1);
      expect(locked()).toBe(true);
      wait(1);
      expect(locked()).toBe(false);
      expect(field().readOnly).toBe(false);
      expect(dialog().querySelector("[data-testid=git-askpass-lock]")?.className).toMatch(
        /invisible/,
      );
      expect(key("p")).toBe(false);
      expect(key("Enter")).toBe(false);
      key("Escape");
      expect(answers).toEqual([{ kind: "cancel" }]);
    },
  );

  /** 단추가 잠긴 것으로 보이고 읽히는가. */
  const buttonsLocked = () => {
    const states = [...dialog().querySelectorAll("button")].map((b) => {
      const isLocked = b.getAttribute("aria-disabled") === "true";
      expect(b.querySelector("svg") !== null).toBe(isLocked);
      const note = b.getAttribute("aria-describedby");
      expect(note !== null && document.getElementById(note)?.textContent).toBe(
        isLocked && dialog().querySelector("[data-testid=git-askpass-lock]")!.textContent,
      );
      return isLocked;
    });
    expect(new Set(states).size).toBe(1);
    return states[0]!;
  };
  /** 마우스로 누르고 뗀다. */
  const mouse = (el: Element) => {
    point(el);
    act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  };
  const HOST_KEY = "The authenticity of host 'mini (10.0.0.1)' can't be established.\nContinue?";
  const YES: GitPromptAnswer = { kind: "askpass", value: "yes" };

  it.each([
    ["host key", { text: HOST_KEY }, "예", YES],
    ["password", {}, "취소", { kind: "cancel" }],
    ["password", {}, "확인", { kind: "askpass", value: "" }],
    ["confirm", { hint: "confirm" }, "예", { kind: "proceed" }],
    ["notice", { hint: "notice" }, "닫기", { kind: "cancel" }],
  ] as const)("does not take a press right after it opens (%s, %#)", (_, over, name, answer) => {
    ask(over);
    expect(buttonsLocked()).toBe(true);
    mouse(buttonNamed(name));
    // 화면 낭독기의 누름은 포인터 없이 `detail` 0 으로 온다.
    act(() => buttonNamed(name).click());
    wait(ARM_DELAY_MS - 1);
    // 잠긴 동안 누르면 다시 센다.
    mouse(buttonNamed(name));
    wait(ARM_DELAY_MS - 1);
    expect(buttonsLocked()).toBe(true);
    act(() => buttonNamed(name).click());
    expect(answers).toEqual([]);
    wait(1);
    expect(buttonsLocked()).toBe(false);
    mouse(buttonNamed(name));
    expect(answers).toEqual([answer]);
  });

  it("does not take a press that began while locked", () => {
    ask({ text: HOST_KEY });
    point(buttonNamed("예"));
    wait(ARM_DELAY_MS);
    expect(buttonsLocked()).toBe(false);
    const release = () =>
      act(
        () =>
          void buttonNamed("예").dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
          ),
      );
    release();
    expect(answers).toEqual([]);
    act(() => buttonNamed("예").click());
    expect(answers).toEqual([YES]);
  });

  // 누른 요소가 사라지면 브라우저의 `click` 대신 react-aria 의 `click()`(`detail` 0)이 온다.
  it("does not take the stand-in click of a press that began while locked", () => {
    ask({ text: HOST_KEY });
    point(buttonNamed("예"));
    wait(ARM_DELAY_MS);
    act(() => buttonNamed("예").click());
    expect(answers).toEqual([]);
    act(() => buttonNamed("예").click());
    expect(answers).toEqual([YES]);
  });

  // Chromium 은 누른 단추로, 새 화면의 WebKit 도 누른 단추로 포커스를 옮긴다. 잠긴 [예] 로 가면 풀린 뒤의 Enter 가 모르는 호스트 키를
  // 받아들인다.
  it("does not let a press move the focus while locked", () => {
    ask({ text: HOST_KEY });
    const press = (el: Element) =>
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(press(buttonNamed("예"))).toBe(false);
    expect(press(dialog().querySelector("h2")!)).toBe(false);
    // 다른 창의 것은 건드리지 않는다.
    const outside = document.body.appendChild(document.createElement("button"));
    expect(press(outside)).toBe(true);
    wait(ARM_DELAY_MS);
    expect(press(dialog().querySelector("h2")!)).toBe(true);
  });

  // 다른 창(MCP 승인)이 위에 떠 가린 동안은 창이 뒤에 있을 때와 같다. 안 보이는 사이에 풀리면, 가린 창을 닫은 손의 둘째 누름이 드러난
  // [예] 에 닿아 모르는 호스트 키를 받아들인다.
  describe("while another dialog covers it", () => {
    it("does not count, and starts over once it shows", async () => {
      ask({ text: HOST_KEY });
      wait(ARM_DELAY_MS - 1);
      const uncover = await cover();
      wait(ARM_DELAY_MS * 3);
      expect(buttonsLocked()).toBe(true);
      await uncover();
      mouse(buttonNamed("예"));
      act(() => buttonNamed("예").click());
      wait(ARM_DELAY_MS - 1);
      expect(buttonsLocked()).toBe(true);
      expect(answers).toEqual([]);
      mouse(buttonNamed("예"));
      wait(ARM_DELAY_MS);
      mouse(buttonNamed("예"));
      expect(answers).toEqual([YES]);
    });

    it("locks buttons that were already unlocked", async () => {
      ask({ hint: "confirm" });
      wait(ARM_DELAY_MS);
      expect(buttonsLocked()).toBe(false);
      const uncover = await cover();
      expect(buttonsLocked()).toBe(true);
      wait(ARM_DELAY_MS * 3);
      await uncover();
      expect(buttonsLocked()).toBe(true);
      for (const name of ["예", "아니오"]) mouse(buttonNamed(name));
      expect(answers).toEqual([]);
      wait(ARM_DELAY_MS);
      act(() => buttonNamed("아니오").click());
      expect(answers).toEqual([{ kind: "cancel" }]);
    });

    it("does not unlock the field behind the other dialog", async () => {
      ask();
      const uncover = await cover();
      wait(ARM_DELAY_MS * 3);
      expect(locked()).toBe(true);
      await uncover();
      act(() => field().focus());
      expect(key("l")).toBe(true);
      expect(key("Enter")).toBe(true);
      expect(answers).toEqual([]);
      wait(ARM_DELAY_MS);
      expect(locked()).toBe(false);
    });

    it("leaves a field that was unlocked before open, but drops a held Enter", async () => {
      ask();
      wait(ARM_DELAY_MS);
      const uncover = await cover();
      wait(ARM_DELAY_MS * 3);
      await uncover();
      expect(locked()).toBe(false);
      act(() => field().focus());
      expect(key("p")).toBe(false);
      wait(ARM_DELAY_MS);
      expect(key("Enter", { repeat: true })).toBe(true);
      expect(key("Enter")).toBe(false);
    });

    // 위의 창을 닫은 Esc · Enter 를 두 번 친 둘째가 온다. 칸은 풀린 채라 그대로 두면 취소하거나 치던 암호를 보낸다.
    it.each(["Escape", "Enter"])("drops %s for a moment after it shows again", async (name) => {
      ask();
      wait(ARM_DELAY_MS);
      field().value = "hun";
      const uncover = await cover();
      await uncover();
      act(() => field().focus());
      expect(key(name)).toBe(true);
      expect(key(name, { repeat: true })).toBe(true);
      wait(ARM_DELAY_MS - 1);
      expect(key(name)).toBe(true);
      expect(answers).toEqual([]);
      // 쓰던 것은 그대로이고 이어서 친다.
      expect(field().value).toBe("hun");
      expect(field().readOnly).toBe(false);
      expect(document.activeElement).toBe(field());
      expect(key("t")).toBe(false);
      wait(1);
      expect(key(name)).toBe(name === "Escape");
      if (name === "Escape") expect(answers).toEqual([{ kind: "cancel" }]);
    });

    /** 누른 때가 `timeStamp` 인 Esc 를 지금 처리한다. */
    const escapeAt = (timeStamp: number, on: Element = field()) => {
      const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(e, "timeStamp", { value: timeStamp });
      act(() => void on.dispatchEvent(e));
      return e.defaultPrevented;
    };

    it("goes by when the key was pressed, but never blocks for long", async () => {
      ask();
      wait(ARM_DELAY_MS);
      const uncover = await cover();
      await uncover();
      const pressedAt = performance.now() + 100;
      wait(ARM_DELAY_MS * 2);
      expect(escapeAt(pressedAt)).toBe(true);
      expect(answers).toEqual([]);
      // 누른 때가 시계와 어긋난 키여도 답할 수 있다.
      wait(ARM_DELAY_MS * 3);
      escapeAt(pressedAt);
      expect(answers).toEqual([{ kind: "cancel" }]);
    });

    it("takes a key at once when nothing covered it", () => {
      ask();
      wait(ARM_DELAY_MS);
      escapeAt(-1);
      expect(answers).toEqual([{ kind: "cancel" }]);
    });

    it("leaves a key to the dialog that covers it again", async () => {
      ask();
      wait(ARM_DELAY_MS);
      await (
        await cover()
      )();
      const uncover = await cover();
      expect(escapeAt(performance.now(), document.body)).toBe(false);
      await uncover();
      expect(answers).toEqual([]);
    });

    it("does not take a mouse press that began before it was covered", async () => {
      ask({ text: HOST_KEY });
      wait(ARM_DELAY_MS);
      point(buttonNamed("예"));
      const uncover = await cover();
      await uncover();
      wait(ARM_DELAY_MS);
      act(
        () =>
          void buttonNamed("예").dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
          ),
      );
      expect(answers).toEqual([]);
    });

    it("counts through a dialog that opened before it", async () => {
      const uncover = await cover();
      ask({ text: HOST_KEY });
      wait(ARM_DELAY_MS);
      expect(buttonsLocked()).toBe(false);
      await uncover();
      expect(buttonsLocked()).toBe(false);
    });
  });

  // Space 는 뗄 때 누름이 된다. 잠긴 동안 누르기 시작해 풀린 뒤 떼면 답이 되지 않는다.
  it("does not take a key press that began while locked", () => {
    ask({ text: HOST_KEY });
    wait(ARM_DELAY_MS);
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => void window.dispatchEvent(new Event("focus")));
    act(() => buttonNamed("취소").focus());
    key(" ");
    wait(ARM_DELAY_MS);
    act(() => buttonNamed("취소").click());
    expect(answers).toEqual([]);
    // 그 누름은 거기서 끝났다. 화면 낭독기의 누름은 받는다.
    act(() => buttonNamed("취소").click());
    expect(answers).toEqual([{ kind: "cancel" }]);
  });

  it("does not let the second press on one question answer the next", () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const show = (prompt: AskpassPrompt) =>
      act(() =>
        root!.render(
          <LocalizationProvider l10n={bundledLocalization("ko")}>
            <AskpassDialog
              key={prompt.promptId}
              prompt={prompt}
              asker="ssh"
              onAnswer={(a) => answers.push(a)}
            />
          </LocalizationProvider>,
        ),
      );
    show({ promptId: 1, text: HOST_KEY, hint: "secret" });
    wait(ARM_DELAY_MS);
    mouse(buttonNamed("예"));
    expect(answers).toEqual([YES]);
    show({ promptId: 2, text: "password: ", hint: "secret" });
    mouse(buttonNamed("취소"));
    expect(answers).toEqual([YES]);
  });

  it("takes the field at once when it is pressed, without unlocking the buttons", () => {
    ask();
    point(dialog());
    expect(locked()).toBe(true);
    point(buttonNamed("취소"));
    expect(locked()).toBe(true);
    point(field());
    expect(locked()).toBe(false);
    expect(field().readOnly).toBe(false);
    expect(buttonsLocked()).toBe(true);
    mouse(buttonNamed("취소"));
    expect(answers).toEqual([]);
    // 칸에서 친 Enter 는 단추의 잠금을 기다리지 않는다.
    field().value = "pw";
    expect(key("Enter")).toBe(false);
    const form = dialog().querySelector("form")!;
    act(() => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(answers).toEqual([{ kind: "askpass", value: "pw" }]);
  });

  it("does not submit the field while it is locked", () => {
    ask();
    const form = dialog().querySelector("form")!;
    act(() => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(answers).toEqual([]);
    // Enter 가 단추의 누름으로 오지 않게 submit 단추를 두지 않는다.
    expect(form.querySelector("[type=submit]")).toBeNull();
  });

  it("keeps blank lines and direction marks from hiding who asks or what", () => {
    const blank = "\n\u200B\n \u00A0\n\u2800\n\u3164".repeat(200);
    ask({
      text: `${blank}\nWelcome${blank}\n\u202Epassword: `,
      remoteHost: "build\u202E-server\u2066",
    });
    expect(dialog().querySelector("[data-testid=git-askpass-host]")?.textContent).toBe(
      "원격 호스트: build-server",
    );
    expect(askpassText(`${blank}\nWelcome${blank}\n\u202Epassword: `)).toBe(
      "Welcome\n\npassword: ",
    );
    expect(dialog().textContent).toContain("Welcome\n\npassword: ");
  });

  it("does not take a click outside for a cancel while locked", () => {
    ask();
    // 창은 바깥 누름을 뜬 다음 차례부터 듣고, 누름이 클릭으로 끝난 다음 차례에 닫는다.
    const clickOutside = () => {
      wait(1);
      point(document.body);
      act(() => document.body.click());
      wait(1);
    };
    clickOutside();
    expect(answers).toEqual([]);
    expect(locked()).toBe(true);
    wait(ARM_DELAY_MS);
    clickOutside();
    expect(answers).toEqual([{ kind: "cancel" }]);
  });

  it("counts only while the window has the focus, and stays unlocked once unlocked", () => {
    focused = false;
    ask();
    wait(ARM_DELAY_MS * 5);
    expect(locked()).toBe(true);
    focused = true;
    act(() => void window.dispatchEvent(new Event("focus")));
    wait(ARM_DELAY_MS);
    expect(locked()).toBe(false);
    // 암호를 복사하러 다른 앱에 다녀온다.
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(locked()).toBe(false);
  });

  it("says ssh asks and names the host apart from the text the other side sent", () => {
    ask({ text: "Remote host: production\npassword: ", remoteHost: "build-server" });
    expect(dialog().querySelector("h2")?.textContent).toBe(
      "원격 호스트에 붙는 ssh 가 인증 정보를 묻는다",
    );
    const host = dialog().querySelector("[data-testid=git-askpass-host]")!;
    expect(host.textContent).toBe("원격 호스트: build-server");
    const sent = [...dialog().querySelectorAll("p")].find((p) =>
      p.textContent?.includes("production"),
    )!;
    expect(sent).not.toBe(host);
    expect(sent.className).toContain("border");
    act(() => root?.unmount());

    // git 의 질문에 실린 이름은 읽지 않는다 — 다른 머신의 Relay 가 보낸 것일 수 있다.
    ask({ remoteHost: "build-server" }, "git");
    expect(dialog().querySelector("h2")?.textContent).toBe("git 이 인증 정보를 묻는다");
    expect(dialog().querySelector("[data-testid=git-askpass-host]")).toBeNull();
  });
});
