// 파일 이름 · 경로를 클립보드에 넣을 글로. 여럿이면 줄마다 하나다.
//
// - 이름은 git 이 준 글자 그대로다. NFC · NFD 를 바꾸지 않는다 — 바꾸면 그 이름으로 파일을 찾지 못하는 곳이 있다(Linux).
// - 줄바꿈 · 탭 · 제어 문자가 든 이름은 git 이 이름을 적는 꼴(`"a\nb.txt"` — git config 의 `core.quotePath`)로 바꾼다. 그대로 넣으면 한
//   이름이 두 줄이 되고, 터미널에 붙이면 뒤가 명령으로 돈다.
// - 보이지 않는 글자(0폭 · 방향 제어 등)는 그대로 두고 알린다. 지우면 다른 파일의 이름이 된다.

import { showInvisible } from "../../db/grid/values";

// eslint-disable-next-line no-control-regex -- 제어 문자를 찾는다.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const NAMED: Record<string, string> = {
  "\u0007": "\\a",
  "\b": "\\b",
  "\t": "\\t",
  "\n": "\\n",
  "\u000b": "\\v",
  "\f": "\\f",
  "\r": "\\r",
  '"': '\\"',
  "\\": "\\\\",
};

function quoted(name: string): string {
  const inner = Array.from(name, (c) => {
    if (NAMED[c]) return NAMED[c];
    if (!CONTROL.test(c)) return c;
    return Array.from(
      new TextEncoder().encode(c),
      (b) => `\\${b.toString(8).padStart(3, "0")}`,
    ).join("");
  }).join("");
  return `"${inner}"`;
}

export interface CopyText {
  text: string;
  /** 따옴표 꼴로 바꾼 이름 수. */
  quoted: number;
  /** 보이지 않는 글자가 든 채 그대로 둔 이름 수. */
  hidden: number;
}

export function copyText(names: readonly string[]): CopyText {
  let changed = 0;
  let hidden = 0;
  const lines = names.map((name) => {
    if (CONTROL.test(name)) {
      changed++;
      return quoted(name);
    }
    if (showInvisible(name) !== name) hidden++;
    return name;
  });
  return { text: lines.join("\n"), quoted: changed, hidden };
}

export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** 저장소 꼭대기 `top` 과 그 기준 경로(`/`)를 이은 절대 경로. Windows 면 `\` 로 쓴다. */
export function absolutePath(top: string, path: string): string {
  const windows = top.includes("\\") && !top.includes("/");
  const sep = windows ? "\\" : "/";
  return `${top.endsWith(sep) ? top.slice(0, -1) : top}${sep}${windows ? path.replaceAll("/", "\\") : path}`;
}
