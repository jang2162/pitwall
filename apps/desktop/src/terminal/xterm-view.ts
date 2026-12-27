// 터미널 · 실행 콘솔이 함께 쓰는 xterm 화면 하나(17-m6-plan M6-06 「콘솔은 터미널의 xterm.js 부품을 그대로 쓴다」): 글꼴 · 테마 ·
// 크기 맞추기 · 렌더러 · 키 경계(terminal-keys.ts) · 링크(terminal-links.ts · OSC 8). 무엇에 붙는지(셸의
// `terminal.create` · 실행의 `run.attach`)는 쓰는 쪽이 정한다 — 이 파일은 화면만이다.
//
// 렌더러는 WebGL addon 이고, 올리지 못하거나 컨텍스트를 잃으면 xterm 의 DOM 렌더러로 떨어진다(10-ui.md 「UI 스택」 의 터미널 행).
//
// 화면에 오는 바이트는 프로그램이 찍은 것이다(실행 콘솔이면 에이전트가 정한 명령의 출력일 수 있다). 그래서 사람의 화면 밖에
// 닿는 이스케이프는 받지 않는다:
// - OSC 52(클립보드 쓰기 · 읽기): xterm 본체는 clipboard addon 없이는 처리하지 않는다 — 그 addon 을 올리지 않는다.
// - OSC 0 · 2(창 제목): `onTitleChange` 를 듣지 않는다 — 창 · 탭 제목이 바뀌지 않는다.
// - OSC 8(하이퍼링크): xterm 의 기본 처리(브라우저 `confirm` 뒤 `window.open`)를 쓰지 않는다. `http(s)` 만 링크다.
// - OSC 7(작업 폴더): 상대 경로 링크의 기준으로만 쓴다(shell-cwd.ts).
// - 창 조작 · 보고(CSI t)는 xterm 의 `windowOptions` 기본값(모두 꺼짐)이다.
//
// 링크가 여는 것은 `http(s)` 주소(외부 브라우저)와 그 머신에 정말 있는 파일(에디터)뿐이다. 실행 파일이라도 에디터로 열고 OS 의 기본 앱에
// 넘기지 않는다. 여는 것은 ⌘ · Ctrl+클릭과 우클릭 메뉴다 — 그냥 누르기는 글을 고르거나 터미널 앱에 간다. 마우스를 올리면 실제로 열리는
// 주소 · 경로를 도움말로 보이고(`linkHint`), 여는 키를 누르고 있는 동안만 밑줄과 손 모양이 된다. OSC 8 의 점선 밑줄은 xterm 이 늘 그린다.

import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import {
  type IBufferRange,
  type ILink,
  type ILinkHandler,
  type ILinkProvider,
  type ITheme,
  Terminal,
} from "@xterm/xterm";

import { CODE_FONT } from "../editor/extensions/theme";
import { tooltipAt } from "../ui/tooltip-dom";
import { isWebUrl, realHost } from "./link-text";
import { fileLinkProvider, type LinkTarget, type LinkUi, urlLinkProvider } from "./terminal-links";
import { XtermIme } from "./xterm-ime";
import { pageWindow } from "../window/app-windows";

/** 화면이 링크 · 키를 다룰 때 묻는 지금 값. 쓰는 쪽이 렌더마다 바꿔 넣는 deps 에서 꺼낸다. */
export interface XtermDeps {
  /** 있는 파일인가(Host 의 `fs.stat`) — `worktree` 는 화면의 것. */
  stat(path: string, worktree: string | undefined): Promise<boolean>;
  /** 창의 키맵이 이 keydown 을 가져가는가(src/terminal/terminal-keys.ts). */
  takesKey(e: KeyboardEvent): boolean;
  /** 링크를 여는 키(⌘ · Ctrl)가 눌려 있는가. */
  opensLink(e: Pick<MouseEvent, "metaKey" | "ctrlKey">): boolean;
  openFile(target: { path: string; worktree?: string; line?: number; column?: number }): void;
  /** 그 머신의 홈 폴더(`~/…`). 모르면 `undefined`. */
  home?(): Promise<string | undefined>;
  /** 외부 브라우저로 연다. 없으면 열지 않는다. */
  openUrl?(url: string): void;
  /** 링크에 마우스를 올렸을 때의 도움말(UI 언어) — 무엇이 열리는지. */
  linkHint?(target: LinkTarget): string;
  log?(message: string): void;
}

export interface XtermPlace {
  /** `line`(버퍼의 줄, 0부터)에 찍힌 상대 경로의 기준 폴더들. 앞의 것이 먼저다. 아직 모르면 비었다. */
  bases(line: number): Promise<readonly string[]>;
  /** 링크를 열 워크트리(없으면 창의 주 체크아웃). */
  worktree(): string | undefined;
}

const LINK_CACHE_MS = 3000;

/** 링크에 보이는 글이 그 주소를 그대로 보이는가 — 같은 글이거나, 스킴 · 끝 `/` 만 뺀 글이면 같다고 본다. */
export function showsUrl(visible: string, url: string): boolean {
  const bare = (t: string) =>
    t
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  return bare(visible) === bare(url);
}

/** 링크 범위(1부터, 끝 포함)에 보이는 글. */
export function rangeText(term: Pick<Terminal, "buffer">, range: IBufferRange): string {
  let text = "";
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = term.buffer.active.getLine(y - 1);
    if (!line) continue;
    const from = y === range.start.y ? range.start.x - 1 : 0;
    const to = y === range.end.y ? range.end.x : undefined;
    text += line.translateToString(false, from, to);
  }
  return text;
}

/** OSC 8 의 처리. xterm 은 이 링크의 `ILink` 를 주지 않아 `hover` 에 넘기지 못한다. */
export function oscLinkHandler(
  term: Pick<Terminal, "buffer">,
  ui: {
    opens(event: MouseEvent): boolean;
    open(target: LinkTarget): void;
    hover(target: LinkTarget, range: IBufferRange, link: undefined, event: MouseEvent): void;
    leave(): void;
  },
): ILinkHandler {
  const target = (url: string, range: IBufferRange): LinkTarget => {
    const host = realHost(url);
    return {
      kind: "url",
      url,
      differs: !showsUrl(rangeText(term, range), url),
      ...(host !== undefined && { host }),
    };
  };
  return {
    activate(event, url, range) {
      if (isWebUrl(url) && ui.opens(event)) ui.open(target(url, range));
    },
    hover(event, url, range) {
      if (isWebUrl(url)) ui.hover(target(url, range), range, undefined, event);
    },
    leave: () => ui.leave(),
    allowNonHttpProtocols: false,
  };
}

/** 마우스가 올라간 링크 하나: 도움말과, 여는 키를 누르고 있는 동안의 밑줄 · 손 모양. */
class HoveredLink {
  private readonly close: () => void;
  private readonly onKey = (e: KeyboardEvent) => this.arm(this.opens(e));
  private readonly onBlur = () => this.arm(false);

  constructor(
    readonly target: LinkTarget,
    private readonly link: ILink | undefined,
    private readonly element: HTMLElement,
    private readonly opens: (e: Pick<MouseEvent, "metaKey" | "ctrlKey">) => boolean,
    event: MouseEvent,
    hint: { box: DOMRectReadOnly; text: string } | undefined,
  ) {
    this.close = hint ? tooltipAt(hint.box, hint.text) : () => {};
    pageWindow.addEventListener("keydown", this.onKey, true);
    pageWindow.addEventListener("keyup", this.onKey, true);
    pageWindow.addEventListener("blur", this.onBlur);
    this.arm(opens(event));
  }

  /** 여는 키를 눌렀는가. OSC 8 의 손 모양은 xterm 이 늘 켜므로 CSS 가 이 표지로 끈다(styles.css). */
  private arm(on: boolean) {
    this.element.toggleAttribute("data-link-armed", on);
    if (!this.link?.decorations) return;
    this.link.decorations.underline = on;
    this.link.decorations.pointerCursor = on;
  }

  dispose() {
    this.close();
    pageWindow.removeEventListener("keydown", this.onKey, true);
    pageWindow.removeEventListener("keyup", this.onKey, true);
    pageWindow.removeEventListener("blur", this.onBlur);
    this.element.removeAttribute("data-link-armed");
  }
}

export class XtermView {
  readonly term: Terminal;
  /** 웹 주소 · 파일 링크(처음 열 때 xterm 에 건다). 시험이 줄을 넣어 직접 묻는다. */
  readonly links: { readonly urls: ILinkProvider; readonly files: ILinkProvider };
  private readonly fit = new FitAddon();
  private opened = false;
  private ime: XtermIme | undefined;
  private hovered: HoveredLink | undefined;
  private home: Promise<string | undefined> | undefined;
  private readonly linkCache = new Map<string, { at: number; ok: Promise<boolean> }>();

  constructor(
    private readonly deps: () => XtermDeps | undefined,
    theme: ITheme,
    private readonly place: XtermPlace,
    options: {
      cursorBlink?: boolean;
      /** xterm 의 「제안」 API(decoration — 실행 콘솔의 로그 레벨 강조). 터미널은 쓰지 않는다. */
      allowProposedApi?: boolean;
    } = {},
  ) {
    this.term = new Terminal({
      fontFamily: CODE_FONT,
      fontSize: 13,
      theme,
      scrollback: 10_000,
      cursorBlink: options.cursorBlink ?? true,
      // 붙여넣기 · 드롭은 xterm 이 bracketed paste 로 감싼다(셸이 켰을 때).
      allowProposedApi: options.allowProposedApi ?? false,
      linkHandler: null,
    });
    const ui: LinkUi & Parameters<typeof oscLinkHandler>[1] = {
      opens: (event) => this.deps()?.opensLink(event) ?? false,
      open: (target) => this.openLink(target),
      hover: (
        target: LinkTarget,
        _range: IBufferRange,
        link: ILink | undefined,
        event: MouseEvent,
      ) => this.hover(target, link, event),
      leave: () => this.leave(),
    };
    // 처리기는 화면(버퍼 · 요소)을 읽으므로 xterm 을 만든 뒤에 건다.
    this.term.options.linkHandler = oscLinkHandler(this.term, ui);
    this.term.loadAddon(this.fit);
    this.links = {
      urls: urlLinkProvider(this.term, ui),
      files: fileLinkProvider(
        this.term,
        {
          bases: (line) => this.place.bases(line),
          home: () => this.homeDir(),
          isFile: (path) => this.isFile(path),
        },
        ui,
      ),
    };
    this.term.attachCustomKeyEventHandler(
      (e) =>
        e.type !== "keydown" ||
        !((this.ime?.keydown(e) ?? false) || (this.deps()?.takesKey(e) ?? false)),
    );
  }

  /** 마우스가 올라간 링크(우클릭 메뉴). */
  get linkUnderMouse(): LinkTarget | undefined {
    return this.hovered?.target;
  }

  openLink(target: LinkTarget): void {
    const deps = this.deps();
    if (target.kind === "url") deps?.openUrl?.(target.url);
    else
      deps?.openFile({
        path: target.path,
        line: target.line,
        column: target.column,
        worktree: this.place.worktree(),
      });
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** `container` 안에 그린다. 처음이면 xterm 을 연다(그때 `true`). */
  attach(container: HTMLElement): boolean {
    let first = false;
    if (!this.opened) {
      this.opened = true;
      first = true;
      this.term.open(container);
      this.ime = new XtermIme(this.term);
      this.loadRenderer();
      this.term.registerLinkProvider(this.links.urls);
      this.term.registerLinkProvider(this.links.files);
    } else if (this.term.element && this.term.element.parentElement !== container) {
      container.appendChild(this.term.element);
    }
    return first;
  }

  /** 컨테이너 크기에 맞춘다. 보이지 않아 잴 수 없으면(0 크기) 그대로 둔다. 바뀌었으면 `true`. */
  fitNow(): boolean {
    if (!this.opened) return false;
    const size = this.fit.proposeDimensions();
    if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return false;
    if (size.cols < 2 || size.rows < 1) return false;
    if (size.cols === this.term.cols && size.rows === this.term.rows) return false;
    this.term.resize(size.cols, size.rows);
    return true;
  }

  focus(): void {
    this.term.focus();
  }

  setTheme(theme: ITheme): void {
    this.term.options.theme = theme;
  }

  dispose(): void {
    this.leave();
    this.ime?.dispose();
    this.term.dispose();
  }

  private hover(target: LinkTarget, link: ILink | undefined, event: MouseEvent) {
    this.leave();
    const { element } = this.term;
    const deps = this.deps();
    if (!element || !deps) return;
    // 도움말은 마우스가 있는 줄의 아래에 — 여는 글을 덮지 않는다.
    const screen = element.querySelector(".xterm-screen")?.getBoundingClientRect();
    const height = screen ? screen.height / this.term.rows : 0;
    const top = screen
      ? screen.top + Math.floor((event.clientY - screen.top) / height) * height
      : event.clientY;
    const text = deps.linkHint?.(target);
    this.hovered = new HoveredLink(
      target,
      link,
      element,
      (e) => this.deps()?.opensLink(e) ?? false,
      event,
      text === undefined ? undefined : { box: new DOMRect(event.clientX, top, 0, height), text },
    );
  }

  private leave() {
    this.hovered?.dispose();
    this.hovered = undefined;
  }

  private homeDir(): Promise<string | undefined> {
    this.home ??= (this.deps()?.home?.() ?? Promise.resolve(undefined)).catch(() => {
      // 끊긴 머신에 물었을 수 있다 — 다음에 다시 묻는다.
      this.home = undefined;
      return undefined;
    });
    return this.home;
  }

  private loadRenderer() {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        this.deps()?.log?.("terminal: WebGL context lost, using the DOM renderer");
        webgl.dispose();
      });
      this.term.loadAddon(webgl);
      this.deps()?.log?.("terminal: WebGL renderer");
    } catch (e) {
      this.deps()?.log?.(`terminal: WebGL unavailable, using the DOM renderer (${String(e)})`);
    }
  }

  private isFile(path: string): Promise<boolean> {
    const now = performance.now();
    const hit = this.linkCache.get(path);
    if (hit && now - hit.at < LINK_CACHE_MS) return hit.ok;
    const deps = this.deps();
    if (!deps) return Promise.resolve(false);
    const ok = deps.stat(path, this.place.worktree()).catch(() => false);
    this.linkCache.set(path, { at: now, ok });
    return ok;
  }
}
