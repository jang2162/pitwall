// 터미널에 찍힌 글에서 웹 주소와 파일 경로를 찾는다. 글만 본다 — 그 파일이 있는지는 terminal-links.ts 가 Host 에 묻는다.
//
// 글은 남이 쓴 것이다. 그래서 웹 주소는 `http(s)` 만 찾고, 보이지 않는 문자가 가운데 든 주소는 링크로 만들지 않는다(보이는 것과 다른
// 곳으로 갈 수 있다). 이름은 멀쩡해 보여도 접속하는 호스트가 다른 것(`https://google.com@evil.example`, 닮은 글자의 도메인)은
// `realHost` 가 알려 주고 화면이 그 호스트를 보인다.

/** 글자열 안의 자리(UTF-16 단위, 끝은 포함하지 않음). */
export interface Span {
  start: number;
  end: number;
}

export interface UrlMatch extends Span {
  url: string;
}

export interface FileMatch extends Span {
  /** 보이는 경로 — 가능성이 큰 것부터. 앞의 것이 없을 때만 뒤의 것을 쓴다. */
  paths: string[];
  line?: number;
  column?: number;
}

/** 폭이 없거나 빈칸처럼 보이는 문자(형식 문자 · 한글 채움 문자 · 점자 빈칸 · 변형 선택자). */
const INVISIBLE = "\\p{Cf}\\p{Cc}\\u115F\\u1160\\u3164\\uFFA0\\u2800\\uFE00-\\uFE0F";
/** 표 테두리 · 블록 문자와 CJK 의 괄호 · 쉼표 · 따옴표: 주소나 경로에 붙어 찍히지만 그 일부가 아니다. */
const FRAME =
  "\\u2500-\\u259F\\u3001\\u3002\\u3008-\\u3011\\u2018-\\u201F\\u2026\\uFF08\\uFF09\\uFF0C";

const URLS = new RegExp(
  `(?<![A-Za-z0-9+.-])https?://[^\\s<>"'\`{}|\\\\^${INVISIBLE}${FRAME}]+`,
  "giu",
);
const INVISIBLE_RUN = new RegExp(`^[${INVISIBLE}]+(?=[^\\s${INVISIBLE}${FRAME}])`, "u");
/** 영문 · 숫자 바로 뒤에 붙은 조사(`https://example.com/docs를`). */
const PARTICLE =
  /(?<=[A-Za-z0-9/_=-])(?:을|를|은|는|이|가|의|에|에서|에게|으로|로|와|과|도|만|까지|부터|입니다|이다)$/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[" };

const count = (text: string, char: string) => text.split(char).length - 1;

/** 문장에 딸린 끝: 마침표 · 쉼표 · 짝이 없는 닫는 괄호 · 조사. */
function trimUrl(url: string): string {
  for (;;) {
    const last = url.at(-1)!;
    const opener = CLOSERS[last];
    const next =
      /[.,;:!?*]/.test(last) || (opener && count(url, last) > count(url, opener))
        ? url.slice(0, -1)
        : url.replace(PARTICLE, "");
    if (next === url) return url;
    url = next;
  }
}

/** 호스트에 붙은 한글을 뗀다(`http://localhost:6006에서`, `https://example.com을`). 온전한 한글 도메인(`한글.한국`)은 그대로다. */
function cutHost(url: string): string {
  const scheme = url.indexOf("//") + 2;
  const authority = /^[^/?#]*/.exec(url.slice(scheme))![0];
  const hostAt = authority.lastIndexOf("@") + 1;
  const glued = /(?:^|[.\]])(?:[A-Za-z0-9-]*[A-Za-z0-9])?(?::\d+)?(?=[^\0-\x7F.][^.]*$)/.exec(
    authority.slice(hostAt),
  );
  if (!glued || glued[0] === "" || glued[0] === ".") return url;
  return url.slice(0, scheme + hostAt + glued.index + glued[0].length);
}

export function findUrls(text: string): UrlMatch[] {
  const found: UrlMatch[] = [];
  for (const m of text.matchAll(URLS)) {
    if (INVISIBLE_RUN.test(text.slice(m.index + m[0].length))) continue;
    const url = trimUrl(cutHost(m[0]));
    if (isWebUrl(url)) found.push({ start: m.index, end: m.index + url.length, url });
  }
  return found;
}

/** 외부 브라우저로 여는 주소인가. */
export function isWebUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}

/**
 * 그 주소가 접속하는 호스트가 적힌 것과 다르게 읽힐 수 있으면 그 호스트. `@` 앞에 다른 이름을 둔 주소와, 영문이 아닌 도메인(닮은 글자로
 * 속일 수 있어 실제로 쓰는 `xn--…` 를 보인다)이 그렇다.
 */
export function realHost(text: string): string | undefined {
  const url = new URL(text);
  return url.username !== "" || url.password !== "" || /(^|\.)xn--/.test(url.hostname)
    ? url.host
    : undefined;
}

const STOP = `\\s:"'\`()<>\\[\\]{}|,;${INVISIBLE}${FRAME}`;
/** 폴더 이름 전체가 괄호인 것(`app/(shop)/[id].tsx`)은 경로의 일부다. */
const GROUPS = "(?<=[\\\\/])\\([^()\\s/]+\\)(?=[\\\\/])|(?<=[\\\\/])\\[[^\\[\\]\\s/]+\\]";
const POSITION = "(?::(\\d+)(?::(\\d+))?|\\((\\d+)(?:,\\s?(\\d+))?\\))?";
const TOKENS = new RegExp(
  `(?:[A-Za-z]:[\\\\/])?(?:\\\\[ '()&\\[\\]]|${GROUPS}|[^${STOP}])+${POSITION}`,
  "gu",
);
/** 따옴표 안의 경로. Python 의 `File "a.py", line 3` 도 받는다. */
const QUOTED = /(?<!\w)(["'`])((?:\\.|(?!\1).)+?)\1(?::(\d+)(?::(\d+))?|, line (\d+))?/g;

const SEPARATOR = /[\\/]/;
/** 확장자(글자가 하나는 든 — `3.14` 는 아니다)로 끝나거나 점으로 시작하는 파일 이름. */
const FILE_NAME = /(?:[^.\\/]\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*|(?:^|[\\/])\.[A-Za-z][\w.-]*)$/;

// 낱말마다 Host 에 묻지 않게, 구분자나 확장자가 있어야 경로로 본다.
function looksLikePath(path: string): boolean {
  if (!/[^.\\/~]/.test(path) || /^\d+$/.test(path)) return false;
  return SEPARATOR.test(path) || FILE_NAME.test(path);
}

const number = (...digits: (string | undefined)[]) => {
  const found = digits.find((d) => d !== undefined);
  return found === undefined ? undefined : Number(found);
};

function position(line: number | undefined, column: number | undefined) {
  return { ...(line !== undefined && { line }), ...(column !== undefined && { column }) };
}

/** git 이 따옴표 안에 8진수로 적은 이름(`"\355\225\234.ts"`, `core.quotepath`)과 `\"` 를 푼다. */
function unquote(text: string): string {
  if (!text.includes("\\") || /^[A-Za-z]:\\/.test(text)) return text;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (const [part, octal, escaped] of text.matchAll(/\\([0-3][0-7]{2})|\\(["\\])|[^\\]+|\\/g)) {
    if (octal !== undefined) bytes.push(Number.parseInt(octal, 8));
    else bytes.push(...encoder.encode(escaped ?? part));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** git 의 diff 가 붙이는 앞말(`a/` `b/`, `diff.mnemonicPrefix` 의 `i/` `w/` `c/` `o/`). 그런 폴더가 정말 있으면 그것이 먼저다. */
function withoutGitPrefix(path: string): string[] {
  return /^[abiwco]\/./.test(path) ? [path, path.slice(2)] : [path];
}

/** 확장자에 바로 붙은 한글(`main.rs를`)은 조사일 수 있다. */
function withoutParticle(path: string): string | undefined {
  const cut = path.replace(/(\.[A-Za-z0-9]+)[가-힣]+$/, "$1");
  return cut === path ? undefined : cut;
}

/** 공백이 든 이름을 이어 볼 때 앞뒤로 붙여 보는 낱말 수. */
const JOIN_WORDS = 3;

/** 경로로 보이는 것들. 가능성이 큰 것부터라 부르는 쪽이 앞에서부터 상한까지 물으면 된다. 겹치는 것이 있다(공백으로 이어 본 것). */
export function findFiles(text: string): FileMatch[] {
  // 주소 안의 `//a/b.html` 이 경로로 읽히지 않게 지운다. 다른 스킴도.
  const masked = text.replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g, (url) => " ".repeat(url.length));
  const quoted: FileMatch[] = [];
  for (const m of masked.matchAll(QUOTED)) {
    const path = unquote(m[2]!);
    if (!looksLikePath(path) || path !== path.trim()) continue;
    const line = number(m[3], m[5]);
    quoted.push({
      start: m.index + 1,
      // 줄 번호가 있으면 닫는 따옴표를 지나 거기까지.
      end: m.index + (line === undefined ? 1 + m[2]!.length : m[0].length),
      paths: withoutGitPrefix(path),
      ...position(line, number(m[4])),
    });
  }
  const inQuotes = (at: number) => quoted.some((q) => q.start <= at && at < q.end);

  const words = [...masked.matchAll(TOKENS)].map((m) => {
    const line = number(m[1], m[3]);
    const suffix =
      line === undefined ? 0 : m[0].length - m[0].search(/(?::\d+(?::\d+)?|\(\d+(?:,\s?\d+)?\))$/);
    let raw = m[0].slice(0, m[0].length - suffix);
    // 문장 끝의 마침표는 경로가 아니다(`see src/a.rs.`).
    if (line === undefined) raw = raw.replace(/\.+$/, "");
    const end = m.index + (line === undefined ? raw.length : m[0].length);
    return { start: m.index, end, raw, ...position(line, number(m[2], m[4])) };
  });
  const single: FileMatch[] = [];
  const joined: FileMatch[] = [];
  words.forEach((word, i) => {
    if (inQuotes(word.start)) return;
    const { raw, start, end } = word;
    const at = position(word.line, word.column);
    const path = /^[A-Za-z]:\\/.test(raw) ? raw : raw.replace(/\\([ '()&[\]])/g, "$1");
    if (looksLikePath(path)) {
      const bare = word.line === undefined ? withoutParticle(path) : undefined;
      single.push({ start, end, paths: withoutGitPrefix(path), ...at });
      if (bare !== undefined)
        single.push({
          start,
          end: end - (path.length - bare.length),
          paths: withoutGitPrefix(bare),
        });
    }
    // 공백이 든 이름: 파일 이름으로 끝나는 낱말에 앞 낱말을 하나씩 이어 본다. 끝이 파일 이름이 아니면 이을 것이 없다.
    if (!FILE_NAME.test(path)) return;
    for (let n = 1; n <= JOIN_WORDS; n++) {
      const first = words[i - n];
      if (!first || inQuotes(first.start)) break;
      const next = words[i - n + 1]!;
      // 한 칸 띄운 것만. 여러 칸은 표의 다른 열이다.
      if (first.end + 1 !== next.start || masked[first.end] !== " " || first.line !== undefined)
        break;
      const whole = masked.slice(first.start, start) + path;
      joined.push({ start: first.start, end, paths: withoutGitPrefix(whole), ...at });
    }
  });
  return [...quoted, ...single, ...joined];
}

function isAbsolute(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

/** `base`(절대 경로) 기준으로 `path` 를 푼다. `.` · `..` 는 글자로 정리한다 — Host 가 다시 정규화한다. */
export function resolvePath(base: string, path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(base) || base.startsWith("\\\\");
  const sep = windows ? "\\" : "/";
  const joined = isAbsolute(path) ? path : `${base}${sep}${path}`;
  const parts = joined.split(windows ? /[\\/]/ : "/");
  const head = parts.shift() ?? "";
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `${head}${sep}${out.join(sep)}`;
}

/**
 * 다른 컴퓨터를 가리킬 수 있는 경로(`\\서버\공유` · `//서버/공유` · `\\?\UNC\…`). Host 의 `fs.stat` 은 범위를 보기 전에 경로를 실제로 풀어
 * 보는데(`pw_core::registry::path::normalize`), Windows 는 그때 그 서버에 접속하며 로그인 정보를 보낸다. 터미널의 글은 남이 쓴 것이라 이런
 * 경로는 묻지 않는다.
 */
function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/** 경로 하나가 가리킬 수 있는 절대 경로들. `~` 는 홈으로 푼다(다른 사람의 홈 `~name` 은 풀지 않는다). */
export function placesOf(
  path: string,
  bases: readonly string[],
  home: string | undefined,
): string[] {
  const local = bases.filter((base) => !isNetworkPath(base));
  if (path.startsWith("~")) {
    const rest = path.slice(2);
    if (home === undefined || !/^~[\\/]/.test(path)) return [];
    return isNetworkPath(home) || isNetworkPath(rest) ? [] : [resolvePath(home, rest)];
  }
  if (isNetworkPath(path)) return [];
  if (isAbsolute(path)) return [resolvePath(local[0] ?? path, path)];
  return [...new Set(local.map((base) => resolvePath(base, path)))];
}
