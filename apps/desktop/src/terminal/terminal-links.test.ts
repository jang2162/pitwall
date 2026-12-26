// @vitest-environment happy-dom
import { type ILink, Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cellOffsets,
  fileLinkProvider,
  type FileLinkOptions,
  type LinkTarget,
  type LinkUi,
  logicalLine,
  MAX_STATS,
  SETTLE_MS,
  urlLinkProvider,
} from "./terminal-links";

const terms: Terminal[] = [];
afterEach(() => {
  for (const term of terms.splice(0)) term.dispose();
  vi.useRealTimers();
});

function terminalWith(text: string, cols = 60): Promise<Terminal> {
  const el = document.createElement("div");
  document.body.append(el);
  const term = new Terminal({ cols, rows: 8 });
  terms.push(term);
  term.open(el);
  return write(term, text);
}

const write = (term: Terminal, text: string) =>
  new Promise<Terminal>((resolve) => term.write(text, () => resolve(term)));

function setup(term: Terminal, files: readonly string[], over: Partial<FileLinkOptions> = {}) {
  const opened: LinkTarget[] = [];
  const asked: string[] = [];
  const ui: LinkUi = {
    opens: (e) => e.metaKey,
    open: (target) => opened.push(target),
    hover() {},
    leave() {},
  };
  const provider = fileLinkProvider(
    term,
    {
      bases: async () => ["/p"],
      home: async () => "/home/me",
      isFile: async (path) => {
        asked.push(path);
        return files.includes(path);
      },
      ...over,
    },
    ui,
  );
  const ask = (from: { provideLinks: typeof provider.provideLinks }, y: number) =>
    new Promise<ILink[]>((resolve) => from.provideLinks(y, (l) => resolve(l ?? [])));
  return {
    opened,
    asked,
    provider,
    files: (y = 1) => ask(provider, y),
    urls: (y = 1) => ask(urlLinkProvider(term, ui), y),
  };
}

const press = (link: ILink, metaKey = true) =>
  link.activate(new MouseEvent("click", { metaKey }), link.text);

describe("file links", () => {
  it("cover only existing files, count wide characters as two cells, and open on ⌘+click", async () => {
    const term = await terminalWith("오류: src/main.rs:12 missing.rs:1");
    // 「오」 「류」 는 두 칸씩이다.
    expect(cellOffsets(term.buffer.active.getLine(0)!).slice(0, 4)).toEqual([0, 2, 4, 5]);
    const t = setup(term, ["/p/src/main.rs"]);
    const [link, ...rest] = await t.files();
    expect(rest).toEqual([]);
    expect(link!.text).toBe("src/main.rs:12");
    // 「오류: 」 = 6칸, 1부터 세어 7번째 칸에서 시작해 14글자.
    expect(link!.range).toEqual({ start: { x: 7, y: 1 }, end: { x: 20, y: 1 } });
    press(link!, false);
    expect(t.opened).toEqual([]);
    press(link!);
    expect(t.opened).toEqual([{ kind: "file", path: "/p/src/main.rs", line: 12 }]);
  });

  it("offer nothing before the shell reports its directory", async () => {
    const t = setup(await terminalWith("src/main.rs:12"), ["/p/src/main.rs"], {
      bases: async () => [],
    });
    expect(await t.files()).toEqual([]);
    expect(t.asked).toEqual([]);
  });

  it("join a wrapped path from any of its lines", async () => {
    const path = "/p/a/very/long/folder/한글 폴더/name.ts";
    const term = await terminalWith(`x ${path}:3:4 end`, 20);
    const t = setup(term, [path]);
    const line = logicalLine(term.buffer.active, 1)!;
    expect(line.text).toBe(`x ${path}:3:4 end`);
    for (const y of [1, 2, 3]) {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const [link] = await t.files(y);
      expect(link!.text).toBe(`${path}:3:4`);
      expect(link!.range.start).toEqual({ x: 3, y: 1 });
      expect(link!.range.end.y).toBe(3);
      press(link!);
      expect(t.opened.pop()).toEqual({ kind: "file", path, line: 3, column: 4 });
    }
  });

  it("follow the folder of the line, then the others", async () => {
    const t = setup(await terminalWith("a.ts b.ts"), ["/p/sub/a.ts", "/p/a.ts", "/p/b.ts"], {
      bases: async () => ["/p/sub", "/p"],
    });
    for (const link of await t.files()) press(link);
    expect(t.opened).toEqual([
      { kind: "file", path: "/p/sub/a.ts" },
      { kind: "file", path: "/p/b.ts" },
    ]);
  });

  it("open ~, git prefixes and names with spaces", async () => {
    const term = await terminalWith("~/n.md\r\n+++ b/src/a.rs\r\ndocs/설계 문서.md:3\r\n");
    const t = setup(term, ["/home/me/n.md", "/p/src/a.rs", "/p/docs/설계 문서.md"]);
    for (const y of [1, 2, 3]) {
      const links = await t.files(y);
      expect(links).toHaveLength(1);
      press(links[0]!);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
    }
    expect(t.opened).toEqual([
      { kind: "file", path: "/home/me/n.md" },
      { kind: "file", path: "/p/src/a.rs" },
      { kind: "file", path: "/p/docs/설계 문서.md", line: 3 },
    ]);
  });

  it("never ask the Host about a network path", async () => {
    const term = await terminalWith(
      String.raw`\\evil.example\share\a.txt //evil.example/share/b.txt \\?\UNC\evil\s\c.txt`,
      100,
    );
    const t = setup(term, [], { bases: async () => [String.raw`C:\p`] });
    await t.files();
    expect(t.asked.filter((path) => path.includes("evil") && !path.startsWith("C:"))).toEqual([]);
  });

  it("ask the Host for a bounded number of files a line", async () => {
    const term = await terminalWith(Array.from({ length: 200 }, (_, i) => `d/${i}.ts`).join(" "));
    const t = setup(term, []);
    await t.files();
    expect(t.asked.length).toBeLessThanOrEqual(MAX_STATS);
  });

  it("ask only for the last line while output flows under the mouse", async () => {
    const term = await terminalWith("a.ts\r\nb.ts\r\nc.ts\r\nd.ts");
    const t = setup(term, []);
    const answers: number[] = [];
    for (const y of [1, 2, 3, 4]) t.provider.provideLinks(y, () => answers.push(y));
    await vi.waitFor(() => expect(answers).toEqual([4]));
    // 첫 줄은 곧바로 묻는다 — 가만히 있는 화면에서 기다리지 않는다.
    expect(t.asked).not.toContain("/p/b.ts");
    expect(t.asked).not.toContain("/p/c.ts");
    expect(t.asked).toContain("/p/d.ts");
  });

  it("do not open when the text under the link has changed", async () => {
    const term = await terminalWith("a.ts");
    const t = setup(term, ["/p/a.ts", "/p/b.ts"]);
    const [link] = await t.files();
    await write(term, "\rb.ts");
    press(link!);
    expect(t.opened).toEqual([]);
  });
});

describe("web links", () => {
  it("open an address that wraps, and name the host when it can be misread", async () => {
    const url = "https://example.com/a/long/path?with=query";
    const t = setup(await terminalWith(`${url}\r\nhttps://a.dev@b.example/`, 20), []);
    const [link] = await t.urls(2);
    expect(link!.range).toEqual({ start: { x: 1, y: 1 }, end: { x: 2, y: 3 } });
    press(link!, false);
    press(link!);
    expect(t.opened).toEqual([{ kind: "url", url, differs: false }]);
    press((await t.urls(4))[0]!);
    expect(t.opened[1]).toMatchObject({ host: "b.example" });
  });
});
