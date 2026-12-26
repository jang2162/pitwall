// @vitest-environment happy-dom
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pathOfOsc7, ShellCwd } from "./shell-cwd";

let term: Terminal;
let cwd: ShellCwd;
/** 셸 프로세스의 폴더. */
let real: string | undefined;
let asks = 0;

const write = (text: string) => new Promise<void>((r) => term.write(text, r));
const enter = async (command: string) => {
  cwd.typed(`${command}\r`);
  await write(`${command}\r\n`);
};

beforeEach(() => {
  term = new Terminal({ cols: 40, rows: 10, scrollback: 20 });
  term.open(document.body.appendChild(document.createElement("div")));
  real = "/p";
  asks = 0;
  cwd = new ShellCwd(
    term,
    () => "/p",
    async () => {
      asks++;
      return real;
    },
  );
});
afterEach(() => {
  cwd.dispose();
  term.dispose();
});

it("keeps the folder each line was printed in when the shell moves", async () => {
  await enter("ls");
  await write("a.ts\r\n");
  expect(await cwd.bases(1)).toEqual(["/p"]);
  real = "/p/sub";
  await enter("cd sub && ls");
  await write("b.ts\r\n");
  // `cd` 를 친 줄(2)부터 새 폴더다. 앞 줄은 앞 폴더가 먼저다.
  expect(await cwd.bases(3)).toEqual(["/p/sub", "/p"]);
  expect(await cwd.bases(1)).toEqual(["/p", "/p/sub"]);
});

it("asks once after typing, and never for what a full-screen program reads", async () => {
  await enter("ls");
  await cwd.bases(0);
  await cwd.bases(1);
  expect(asks).toBe(1);
  await write("\x1b[?1049h");
  cwd.typed("\r");
  await cwd.bases(0);
  expect(asks).toBe(1);
});

it("takes the folder a shell reports itself (OSC 7) from that line on", async () => {
  await write("a.ts\r\n\x1b]7;file://mac.local/p/%ED%95%9C%EA%B8%80%20b\x07b.ts\r\n");
  expect((await cwd.bases(0))[0]).toBe("/p");
  expect((await cwd.bases(1))[0]).toBe("/p/한글 b");
});

it("still knows the folder of the first lines once the scrollback dropped its mark", async () => {
  real = "/p/sub";
  await enter("cd sub");
  await cwd.bases(0);
  await write("x\r\n".repeat(60));
  expect((await cwd.bases(0))[0]).toBe("/p/sub");
});

it("keeps the start folder when the Host cannot tell", async () => {
  real = undefined;
  await enter("cd sub");
  expect(await cwd.bases(1)).toEqual(["/p"]);
  const refused = new ShellCwd(
    term,
    () => "/p",
    () => Promise.reject(new Error("no method")),
  );
  refused.typed("\r");
  expect(await refused.bases(1)).toEqual(["/p"]);
  refused.dispose();
});

it("reads only file: addresses", () => {
  expect(pathOfOsc7("file:///C:/work/a")).toBe(String.raw`C:\work\a`);
  expect(pathOfOsc7("https://a/b")).toBeUndefined();
  expect(pathOfOsc7("nonsense")).toBeUndefined();
  vi.restoreAllMocks();
});
