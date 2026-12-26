// 터미널 · 실행 콘솔의 링크: 글로 찍힌 웹 주소와 파일 경로(10-ui.md 「5.7 실행 · 터미널」). 글에서 찾는 것은 link-text.ts 이고, 여기서는
// 접힌 줄을 이어 읽고, 경로가 그 머신에 정말 있는 파일인지 Host 에 물어(`fs.stat`) 있는 것만 링크로 내준다.
//
// - xterm 은 마우스가 올라간 줄만 묻는다. 출력이 흐르는 동안에는 이 파일이 하는 일이 없다. 마우스 밑으로 출력이 흐르면 줄이 바뀔 때마다
//   물어오므로, 잇달아 온 물음은 멎을 때까지 미루고 마지막 것만 Host 에 묻는다(`SETTLE_MS`).
// - 줄 하나에 묻는 파일은 `MAX_STATS` 까지다.
// - 여는 때에 그 자리의 글을 다시 읽는다. xterm 은 마우스가 같은 줄에 머무는 동안 앞서 받은 링크를 다시 쓰므로, 그사이 화면이 바뀌면
//   보이는 글과 다른 것이 열릴 수 있다.

import type {
  IBuffer,
  IBufferLine,
  IBufferRange,
  ILink,
  ILinkProvider,
  Terminal,
} from "@xterm/xterm";

import { findFiles, findUrls, placesOf, realHost } from "./link-text";

/** 링크 하나가 여는 것. */
export type LinkTarget =
  | {
      kind: "url";
      url: string;
      /** 보이는 글이 그 주소가 아니다(OSC 8). */
      differs: boolean;
      /** 접속하는 호스트가 보이는 것과 다르게 읽힐 수 있다(`realHost`). */
      host?: string;
    }
  | { kind: "file"; path: string; line?: number; column?: number };

/** 접힌 줄을 이은 한 줄. */
export interface LogicalLine {
  text: string;
  /** 글자열의 자리 [start, end) → 화면의 범위(xterm 의 꼴 — 1부터, 끝 포함). */
  range(start: number, end: number): IBufferRange;
}

/** 이어 읽는 줄 수의 상한(위 · 아래 저마다). 접힌 한 줄이 이보다 길면 마우스 둘레만 읽는다. */
const MAX_WRAPPED = 30;

/** `y`(0부터)가 든 줄. 접힌 줄은 앞뒤를 이어 읽는다. */
export function logicalLine(buffer: IBuffer, y: number): LogicalLine | undefined {
  if (!buffer.getLine(y)) return undefined;
  let top = y;
  while (y - top < MAX_WRAPPED && buffer.getLine(top)?.isWrapped) top--;
  let bottom = y;
  while (bottom - y < MAX_WRAPPED && buffer.getLine(bottom + 1)?.isWrapped) bottom++;
  let text = "";
  /** 글자열의 자리마다 그 글자의 칸: [줄, 첫 칸, 끝 칸]. */
  const cells: [number, number, number][] = [];
  for (let row = top; row <= bottom; row++) {
    const line = buffer.getLine(row)!;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      const width = cell?.getWidth() ?? 0;
      if (!cell || width === 0) continue;
      // 넓은 글자가 들어가지 못하고 다음 줄로 간 마지막 칸은 빈칸이 아니다.
      if (cell.getCode() === 0 && x === line.length - 1 && row < bottom) continue;
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) cells.push([row, x, x + width - 1]);
      text += chars;
    }
  }
  return {
    text: text.trimEnd(),
    range(start, end) {
      const [startRow, startX] = cells[start]!;
      const [endRow, , endX] = cells[end - 1]!;
      return { start: { x: startX + 1, y: startRow + 1 }, end: { x: endX + 1, y: endRow + 1 } };
    },
  };
}

/** 줄의 글자열 위치 → 칸(넓은 글자는 두 칸). 끝 위치 하나를 더 담는다. 실행 콘솔의 로그 레벨 강조가 쓴다. */
export function cellOffsets(line: Pick<IBufferLine, "length" | "getCell">): number[] {
  const offsets: number[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    for (let i = 0; i < Math.max(1, cell.getChars().length); i++) offsets.push(x);
  }
  offsets.push(line.length);
  return offsets;
}

export interface LinkUi {
  /** 이 누름이 링크를 여는가(⌘ · Ctrl). */
  opens(event: MouseEvent): boolean;
  open(target: LinkTarget): void;
  hover(target: LinkTarget, range: IBufferRange, link: ILink, event: MouseEvent): void;
  leave(): void;
}

function linkOf(
  term: Terminal,
  y: number,
  line: LogicalLine,
  span: { start: number; end: number },
  target: LinkTarget,
  ui: LinkUi,
): ILink {
  const range = line.range(span.start, span.end);
  const link: ILink = {
    range,
    text: line.text.slice(span.start, span.end),
    // 밑줄 · 손 모양은 여는 키를 누르고 있을 때만(xterm-view.ts).
    decorations: { underline: false, pointerCursor: false },
    activate(event) {
      if (!ui.opens(event)) return;
      const now = logicalLine(term.buffer.active, y);
      if (now?.text.slice(span.start, span.end) === link.text) ui.open(target);
    },
    hover: (event) => ui.hover(target, range, link, event),
    leave: () => ui.leave(),
  };
  return link;
}

/** 글로 찍힌 `http(s)` 주소. */
export function urlLinkProvider(term: Terminal, ui: LinkUi): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const line = logicalLine(term.buffer.active, y - 1);
      const links = (line ? findUrls(line.text) : []).map((m) => {
        const host = realHost(m.url);
        return linkOf(
          term,
          y - 1,
          line!,
          m,
          { kind: "url", url: m.url, differs: false, ...(host !== undefined && { host }) },
          ui,
        );
      });
      callback(links.length > 0 ? links : undefined);
    },
  };
}

export interface FileLinkOptions {
  /** `line`(0부터)에 찍힌 상대 경로가 기준으로 삼을 폴더들. 앞의 것이 먼저다. 아직 모르면 비었다. */
  bases(line: number): Promise<readonly string[]>;
  /** 그 머신의 홈(`~`). */
  home(): Promise<string | undefined>;
  /** 있는 파일인가(Host 의 `fs.stat`). */
  isFile(path: string): Promise<boolean>;
}

/** 줄 하나에 묻는 파일 수의 상한. */
export const MAX_STATS = 40;
/** 이 안에 다시 물어오면(출력이 흐른다) 멎을 때까지 미룬다. */
export const SETTLE_MS = 60;

/** 그 머신에 있는 파일의 경로. */
export function fileLinkProvider(
  term: Terminal,
  options: FileLinkOptions,
  ui: LinkUi,
): ILinkProvider {
  let asked = 0;
  let last = Number.NEGATIVE_INFINITY;

  const links = async (y: number): Promise<ILink[]> => {
    const line = logicalLine(term.buffer.active, y);
    const found = line ? findFiles(line.text) : [];
    if (found.length === 0) return [];
    const needsHome = found.some((m) => m.paths.some((p) => p.startsWith("~")));
    const [bases, home] = await Promise.all([
      options.bases(y),
      needsHome ? options.home() : undefined,
    ]);
    if (bases.length === 0) return [];
    const guesses = found.map((m) => m.paths.flatMap((p) => placesOf(p, bases, home)));
    const paths = [...new Set(guesses.flat())].slice(0, MAX_STATS);
    const files = new Set<string>();
    await Promise.all(
      paths.map(async (path) => {
        if (await options.isFile(path).catch(() => false)) files.add(path);
      }),
    );
    // 겹치면 긴 것: `문서.md` 와 `설계 문서.md` 가 다 있으면 보이는 이름은 뒤의 것이다.
    const real = found
      .flatMap((m, i) => {
        const path = guesses[i]!.find((p) => files.has(p));
        return path === undefined ? [] : [{ m, path }];
      })
      .sort((a, b) => b.m.end - b.m.start - (a.m.end - a.m.start));
    const taken: { start: number; end: number }[] = [];
    return real.flatMap(({ m, path }) => {
      if (taken.some((t) => m.start < t.end && t.start < m.end)) return [];
      taken.push(m);
      const target: LinkTarget = {
        kind: "file",
        path,
        ...(m.line !== undefined && { line: m.line }),
        ...(m.column !== undefined && { column: m.column }),
      };
      return [linkOf(term, y, line!, m, target, ui)];
    });
  };

  return {
    provideLinks(y, callback) {
      const mine = ++asked;
      const now = performance.now();
      const quick = now - last < SETTLE_MS;
      last = now;
      // 밀려난 물음에는 답하지 않는다 — xterm 은 늦은 답도 지금 줄의 것으로 받는다.
      const run = () => {
        if (mine !== asked) return;
        void links(y - 1).then(
          (found) => mine === asked && callback(found.length > 0 ? found : undefined),
        );
      };
      if (quick) setTimeout(run, SETTLE_MS);
      else run();
    },
  };
}
