// 셸의 작업 폴더를 따라간다 — 출력의 상대 경로는 그 줄이 찍힐 때의 폴더 기준이다(terminal-links.ts).
//
// 두 길로 안다. 셸 설정을 바꾸거나 셸에 무엇을 보내지 않는다.
// - Enter 를 누른 뒤 Host 에 셸 프로세스의 폴더를 묻는다(`terminal.cwd`). 설정하지 않은 셸에서도 된다. 폴더가 바뀌었으면 Enter 를 누른
//   줄부터 그 폴더다.
// - 셸이 스스로 알리면(OSC 7 `file://호스트/경로`) 그 줄부터 그 폴더다. `ssh` 로 들어간 다른 머신의 셸이 알린 폴더일 수도 있는데, 그
//   경로의 파일이 이 머신에 없으면 링크가 되지 않는다.
//
// 틀릴 수 있는 것은 여는 파일뿐이고, 링크의 도움말이 여는 경로를 그대로 보인다.

import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";

/** Enter 뒤 물을 때까지. `cd` 가 끝날 틈이다. */
const ASK_AFTER_MS = 200;

export class ShellCwd {
  /** 앞의 것부터, 그 줄부터의 폴더. 스크롤백에서 밀려난 표지의 줄은 -1 이다. */
  private marks: { marker: IMarker; cwd: string }[] = [];
  /** 셸 프로세스의 폴더로 마지막에 안 것. */
  private latest: string | undefined;
  /** 물은 뒤로 처음 Enter 를 누른 줄. 폴더가 바뀌었으면 여기서부터다. */
  private entered: IMarker | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private asking: Promise<void> | undefined;
  /** 한 번은 물었다. 다시 붙은 셸은 그 전에 이미 옮겨 가 있을 수 있다. */
  private asked = false;
  private readonly osc: IDisposable;

  constructor(
    private readonly term: Terminal,
    /** 셸이 뜬 폴더. 뜨기 전이면 `undefined`. */
    private readonly start: () => string | undefined,
    /** 지금 폴더(Host 의 `terminal.cwd`). 모르면 `undefined`. */
    private readonly ask: () => Promise<string | undefined>,
  ) {
    this.osc = term.parser.registerOscHandler(7, (data) => {
      const cwd = pathOfOsc7(data);
      if (cwd !== undefined) this.mark(cwd, term.registerMarker(0));
      return true;
    });
  }

  /** 사람이 셸에 보낸 글. */
  typed(data: string): void {
    // 화면을 다 쓰는 프로그램(vim 등)의 Enter 는 셸의 것이 아니다.
    if (!data.includes("\r") || this.term.buffer.active.type !== "normal") return;
    this.entered ??= this.term.registerMarker(0);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), ASK_AFTER_MS);
  }

  /** `line`(0부터)의 상대 경로가 기준으로 삼을 폴더들: 그 줄이 찍힐 때의 폴더, 지금 폴더, 셸이 뜬 폴더. */
  async bases(line: number): Promise<string[]> {
    if (this.entered || !this.asked) await this.refresh();
    const before = this.marks.filter((m) => m.marker.line <= line);
    const at = before[before.length - 1]?.cwd ?? this.start();
    return [...new Set([at, this.latest, this.start()].filter((d) => d !== undefined))];
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.osc.dispose();
  }

  private refresh(): Promise<void> {
    this.asking ??= this.read().finally(() => (this.asking = undefined));
    return this.asking;
  }

  private async read(): Promise<void> {
    clearTimeout(this.timer);
    this.asked = true;
    const entered = this.entered;
    this.entered = undefined;
    const cwd = await this.ask().catch(() => undefined);
    if (cwd === undefined || cwd === (this.latest ?? this.start())) return;
    this.latest = cwd;
    if (entered) this.mark(cwd, entered);
  }

  private mark(cwd: string, marker: IMarker): void {
    // 밀려난 표지는 마지막 하나만 남긴다 — 남은 첫 줄들의 폴더다.
    const gone = this.marks.filter((m) => m.marker.isDisposed).length;
    this.marks = [...this.marks.slice(Math.max(0, gone - 1)), { marker, cwd }];
  }
}

/** `file://호스트/경로` 의 경로. 다른 꼴이면 `undefined`. */
export function pathOfOsc7(data: string): string | undefined {
  try {
    const url = new URL(data);
    if (url.protocol !== "file:") return undefined;
    const path = decodeURIComponent(url.pathname);
    // Windows 는 `/C:/…` 로 온다.
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replaceAll("/", "\\") : path;
  } catch {
    return undefined;
  }
}
