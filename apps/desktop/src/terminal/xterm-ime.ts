// xterm 의 입력기 처리를 대신한다. xterm 6.0.0 의 `CompositionHelper` 는 조합 이벤트와, 키 이벤트 뒤에 바뀌는 입력 칸을 전제한다. WKWebView 의
// 두벌식은 둘 다 아니다:
//
// - 조합 이벤트 없이 첫 자모를 `insertText` 로 넣고, 그 뒤로는 앞 음절을 `insertReplacementText` 로 바꾼다. 입력 칸이 먼저 바뀌고 keydown(229)이
//   뒤에 온다. xterm 은 첫 자모만 보내고 바뀐 음절은 버린다(「한글」 이 「ㅎㄱ」 이 된다).
// - 같은 말을 치는 동안에도 조합 이벤트로 오는 음절이 섞일 수 있다.
//
// 그래서 이벤트의 종류로 가르지 않고 입력 칸의 글을 본다. 앞의 글은 그대로 두고(입력기가 자리를 글자 수로 센다) 셸에 보낸 데까지를 기억한다.
// 마지막 한글 음절은 다음 키가 바꿀 수 있어 붙잡아 화면에만 보이고, 다음 음절이 시작되거나 입력기가 쓰지 않은 키 · 붙여넣기 · 누르기 · 포커스를
// 잃음이 오면 보낸다. 조합 이벤트로 온 글(일본어 등)은 조합이 끝날 때
// 보낸다.

import type { IDisposable, Terminal } from "@xterm/xterm";

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]$/;
/** 음절을 끝내지 않는 키: Shift · Ctrl · Alt · CapsLock · Meta. 쌍자음은 Shift 와 함께 친다. */
const MODIFIERS = new Set([16, 17, 18, 20, 91, 92, 93, 224]);
const DEL = "\x7f";

export class XtermIme implements IDisposable {
  /** 입력 칸의 글 가운데 셸에 보낸 앞부분. */
  private sent = "";
  /** 마지막으로 본 입력 칸의 글. xterm 은 Enter · 붙여넣기 · 포커스를 잃을 때 칸을 비운다. */
  private seen = "";
  private composing = false;
  /** 조합이 끝나기 전에 보낸 글(조합 중 Ctrl+C). 뒤따르는 조합의 끝이 같은 글을 또 넣는다. */
  private flushed: string | undefined;
  private readonly textarea: HTMLTextAreaElement;
  private readonly view: HTMLElement | null;
  private readonly off: (() => void)[] = [];

  /** `term` 은 이미 열려 있어야 한다. */
  constructor(private readonly term: Terminal) {
    const element = term.element!;
    this.textarea = term.textarea!;
    this.view = element.querySelector<HTMLElement>(".composition-view");
    // xterm 의 입력 칸은 크기가 0 이고, WebKit 은 크기가 0 인 칸의 글을 없는 것으로 세어 입력기에 커서 자리를 0 으로 답한다. 그러면 입력기가
    // 앞 음절을 바꾸지 못한다.
    this.textarea.style.minWidth = "1px";
    this.textarea.style.minHeight = "1px";
    // xterm 은 입력 칸에 직접 듣는다. 그 바깥에서 먼저 받아 xterm 에 가지 않게 한다.
    const on = (type: string, listener: (e: Event) => void) => {
      element.addEventListener(type, listener, true);
      this.off.push(() => element.removeEventListener(type, listener, true));
    };
    on("beforeinput", () => this.adopt());
    on("input", (e) => {
      e.stopImmediatePropagation();
      this.changed();
    });
    on("compositionstart", (e) => {
      e.stopImmediatePropagation();
      this.adopt();
      this.composing = true;
      this.flushed = undefined;
    });
    on("compositionupdate", (e) => {
      e.stopImmediatePropagation();
      // 칸이 바뀌기 전에 온다. 화면에는 새 글을 보인다.
      if (this.flushed === undefined) this.show((e as CompositionEvent).data);
    });
    on("compositionend", (e) => {
      e.stopImmediatePropagation();
      this.composing = false;
      // 확정된 글이라 한글이어도 붙잡지 않는다. 조합 중에 이미 보냈으면 다시 보내지 않는다.
      if (this.flushed === undefined) this.flush();
      else this.changed();
      this.flushed = undefined;
    });
    // 스페이스와 대문자는 xterm 이 keypress 에서 보낸다. 같은 글자가 입력 칸에도 들어가 `input` 으로 한 번 더 오지 않게 한다.
    on("keypress", (e) => {
      const { ctrlKey, metaKey } = e as KeyboardEvent;
      if (!ctrlKey && !metaKey) e.preventDefault();
    });
    for (const type of ["paste", "blur", "mousedown"]) on(type, () => this.flush());
    const moved = term.onRender(() => this.place());
    this.off.push(() => moved.dispose());
  }

  /** xterm 이 keydown 을 처리하기 전에 부른다. `true` 면 xterm 에 넘기지 않는다. */
  keydown(e: KeyboardEvent): boolean {
    // 입력기가 쓴 키다. 칸은 `input` 으로 본다.
    if (e.keyCode === 229) return true;
    if (MODIFIERS.has(e.keyCode)) return false;
    if (e.keyCode === 8 && !this.composing && this.pending() !== "") {
      // 아직 보내지 않은 글자를 지운다. 셸은 이 글자를 모른다.
      e.preventDefault();
      this.textarea.value = this.textarea.value.slice(0, -1);
      this.seen = this.value();
      this.show(this.pending());
      return true;
    }
    this.flush();
    return false;
  }

  dispose(): void {
    for (const off of this.off.splice(0)) off();
  }

  /** WebKit 은 끝에 온 빈칸을 NBSP 로 넣고 글자가 이어지면 보통 빈칸으로 바꾼다. */
  private value(): string {
    return this.textarea.value.replace(/\u00a0/g, " ");
  }

  private pending(): string {
    const value = this.value();
    return value.startsWith(this.sent) ? value.slice(this.sent.length) : "";
  }

  /** 입력기가 아닌 것이 칸을 바꿨으면(비움) 거기서 다시 센다. */
  private adopt(): void {
    const value = this.value();
    if (value === this.seen) return;
    this.sent = this.seen = value;
  }

  private changed(): void {
    const value = this.value();
    this.seen = value;
    if (this.flushed !== undefined) {
      this.sent = value;
      this.show("");
      return;
    }
    if (!value.startsWith(this.sent)) {
      if (this.composing) return;
      // 이미 보낸 글자를 입력기가 바꿨다. 셸에서도 그만큼 지운다.
      let same = 0;
      while (same < value.length && value[same] === this.sent[same]) same++;
      this.send(DEL.repeat(Array.from(this.sent.slice(same)).length));
      this.sent = value.slice(0, same);
    }
    const pending = this.pending();
    if (!this.composing) {
      const ready = pending.replace(HANGUL, "");
      this.sent += ready;
      this.send(ready);
    }
    this.show(this.pending());
  }

  private flush(): void {
    this.adopt();
    const pending = this.pending();
    this.sent = this.seen;
    if (this.composing) this.flushed = pending;
    this.show("");
    this.send(pending);
  }

  private send(text: string): void {
    if (text !== "") this.term.input(text.replace(/\r?\n/g, "\r"), true);
  }

  private show(text: string): void {
    if (!this.view) return;
    this.view.textContent = text;
    this.view.classList.toggle("active", text !== "");
    this.place();
  }

  /** 붙잡은 글을 커서 자리에 둔다. 조합 중이면 입력 칸도 그만큼 넓혀 입력기의 후보 창이 글 아래에 뜬다. */
  private place(): void {
    const { view, term } = this;
    if (!view?.classList.contains("active")) return;
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen");
    const { cursorX, cursorY, baseY, viewportY } = term.buffer.active;
    const row = baseY + cursorY - viewportY;
    if (!screen || row >= term.rows) return;
    const cell = { width: screen.clientWidth / term.cols, height: screen.clientHeight / term.rows };
    const at = {
      left: `${Math.min(cursorX, term.cols - 1) * cell.width}px`,
      top: `${row * cell.height}px`,
      lineHeight: `${cell.height}px`,
    };
    Object.assign(view.style, at, {
      height: `${cell.height}px`,
      background: term.options.theme?.background ?? "",
      color: term.options.theme?.foreground ?? "",
      fontFamily: term.options.fontFamily,
      fontSize: `${term.options.fontSize}px`,
    });
    if (!this.composing) return;
    const { width, height } = view.getBoundingClientRect();
    Object.assign(this.textarea.style, at, {
      width: `${Math.max(width, 1)}px`,
      height: `${Math.max(height, 1)}px`,
    });
  }
}
