import { describe, expect, it } from "vitest";

import { findFiles, findUrls, isWebUrl, placesOf, realHost, resolvePath } from "./link-text";

const urls = (text: string) => findUrls(text).map((m) => m.url);

describe("findUrls", () => {
  it("finds the addresses a dev server prints inside a frame", () => {
    expect(urls("│  - Local:             http://localhost:6006/              │")).toEqual([
      "http://localhost:6006/",
    ]);
    expect(urls("│  - On your network:   http://192.168.0.197:6006/          │")).toEqual([
      "http://192.168.0.197:6006/",
    ]);
    expect(urls("│http://localhost:6006/│")).toEqual(["http://localhost:6006/"]);
    expect(urls("http://[::1]:5173/ ready")).toEqual(["http://[::1]:5173/"]);
  });

  it.each([
    ["(see https://a.dev/x).", "https://a.dev/x"],
    [
      "https://en.wikipedia.org/wiki/Rust_(language)",
      "https://en.wikipedia.org/wiki/Rust_(language)",
    ],
    ["[docs](https://a.dev/x)", "https://a.dev/x"],
    ["**https://a.dev/x**", "https://a.dev/x"],
    ["<https://a.dev/?q=1&b=2#c>", "https://a.dev/?q=1&b=2#c"],
    ["https://a.dev/x, https:", "https://a.dev/x"],
    ["「https://a.dev/x」", "https://a.dev/x"],
    ["https://a.dev!?", "https://a.dev"],
    ["HTTPS://A.dev/X", "HTTPS://A.dev/X"],
  ])("leaves the punctuation of %s", (text, url) => {
    expect(urls(text)).toEqual([url]);
  });

  it.each([
    ["https://example.com을 여세요", "https://example.com"],
    ["http://localhost:3000에서 실행 중", "http://localhost:3000"],
    ["http://127.0.0.1:3000에서", "http://127.0.0.1:3000"],
    ["http://localhost에서", "http://localhost"],
    ["https://example.com/docs를 보세요", "https://example.com/docs"],
    ["https://example.com/입니다.", "https://example.com/"],
    ["https://ko.wikipedia.org/wiki/한글", "https://ko.wikipedia.org/wiki/한글"],
    ["https://한글.한국/안내", "https://한글.한국/안내"],
    ["https://한글.com", "https://한글.com"],
  ])("tells a Korean particle from a Korean address in %s", (text, url) => {
    expect(urls(text)).toEqual([url]);
  });

  it("makes no link of an address with an invisible character inside", () => {
    expect(urls("https://exam\u200bple.com/a")).toEqual([]);
    expect(urls("https://example.com/\u202egpj.exe")).toEqual([]);
    expect(urls("https://example.com/\u3164admin")).toEqual([]);
    // 주소 뒤에 붙은 것은 주소를 바꾸지 않는다.
    expect(urls("https://example.com/a\u200b next")).toEqual(["https://example.com/a"]);
  });

  it("finds http(s) only", () => {
    expect(urls("ftp://a.dev file:///etc/passwd javascript:alert(1) git+https://a.dev/x")).toEqual(
      [],
    );
    expect(urls("https:// http://")).toEqual([]);
    for (const other of ["file:///a", "javascript:alert(1)", "mailto:a@b.c", "https://", "x"])
      expect(isWebUrl(other)).toBe(false);
  });
});

it("names the host an address really reaches when it can be misread", () => {
  expect(realHost("https://example.com/a@b")).toBeUndefined();
  expect(realHost("https://google.com@evil.example/login")).toBe("evil.example");
  // 키릴 문자 а.
  expect(realHost("https://аpple.com/")).toBe("xn--pple-43d.com");
  expect(realHost("https://한글.com:8080/")).toBe("xn--bj0bj06e.com:8080");
});

describe("findFiles", () => {
  /** 첫 후보만: 보이는 글, 경로들, 자리. */
  const first = (text: string) => {
    const m = findFiles(text)[0];
    return m && [text.slice(m.start, m.end), m.paths, m.line, m.column];
  };
  const all = (text: string) => findFiles(text).flatMap((m) => m.paths);

  it.each<[string, unknown[]]>([
    ["error at src/main.rs:12 here", ["src/main.rs:12", ["src/main.rs"], 12, undefined]],
    [
      "  --> crates/a/src/lib.rs:40:5",
      ["crates/a/src/lib.rs:40:5", ["crates/a/src/lib.rs"], 40, 5],
    ],
    ["src/app.ts(12,5): error TS2304", ["src/app.ts(12,5)", ["src/app.ts"], 12, 5]],
    ["src/app.cs(12): warning", ["src/app.cs(12)", ["src/app.cs"], 12, undefined]],
    ["(src/a.ts:3:1)", ["src/a.ts:3:1", ["src/a.ts"], 3, 1]],
    ["[src/a.ts]", ["src/a.ts", ["src/a.ts"], undefined, undefined]],
    ["see README.md.", ["README.md", ["README.md"], undefined, undefined]],
    ["~/notes/a.md:3", ["~/notes/a.md:3", ["~/notes/a.md"], 3, undefined]],
    ["│ src/a.ts:3 │", ["src/a.ts:3", ["src/a.ts"], 3, undefined]],
    [
      String.raw`C:\work\a.rs:7`,
      [String.raw`C:\work\a.rs:7`, [String.raw`C:\work\a.rs`], 7, undefined],
    ],
    ["app/(shop)/[id].tsx:3", ["app/(shop)/[id].tsx:3", ["app/(shop)/[id].tsx"], 3, undefined]],
    ["src/한글.ts:3에서", ["src/한글.ts:3", ["src/한글.ts"], 3, undefined]],
    ['File "/a/b c.py", line 12, in f', ['/a/b c.py", line 12', ["/a/b c.py"], 12, undefined]],
    [
      String.raw`docs/my\ file.md:2`,
      [String.raw`docs/my\ file.md:2`, ["docs/my file.md"], 2, undefined],
    ],
    [" M .gitignore", [".gitignore", [".gitignore"], undefined, undefined]],
  ])("reads %s", (text, expected) => {
    expect(first(text)).toEqual(expected);
  });

  it("takes the prefix git puts before a path as a second guess", () => {
    expect(first("--- a/src/main.rs")![1]).toEqual(["a/src/main.rs", "src/main.rs"]);
    expect(first("src/main.rs")![1]).toEqual(["src/main.rs"]);
  });

  it("reads the octal names git prints for Korean files", () => {
    expect(first(String.raw`+++ "b/\355\225\234\352\270\200.ts"`)![1]).toEqual([
      "b/한글.ts",
      "한글.ts",
    ]);
  });

  it("offers a name with spaces whole, but never across the columns of a table", () => {
    expect(all("docs/설계 문서.md:3")).toContain("docs/설계 문서.md");
    expect(all("NAME  a.txt")).toEqual(["a.txt"]);
    expect(all("src/a.ts:3 b.ts")).toEqual(["src/a.ts", "b.ts"]);
    // 줄임표의 작은따옴표는 경로를 감싼 것이 아니다.
    expect(all("don't open src/a.ts, it's old")).toContain("src/a.ts");
  });

  it("reads a path with a Korean particle both ways", () => {
    expect(all("src/main.rs를")).toEqual(["src/main.rs를", "src/main.rs"]);
  });

  it("ignores words, numbers, dots and addresses", () => {
    expect(findFiles("hello world 42 ... 3.14 ~ / ..")).toEqual([]);
    expect(findFiles("open https://example.com/a/b.html now")).toEqual([]);
  });

  it("does not slow down on a long line of noise", () => {
    const noise = [
      "a/".repeat(2000),
      "(".repeat(4000),
      '"'.repeat(4000),
      "http://".repeat(500),
      "a ".repeat(2000),
    ];
    const t = performance.now();
    for (const text of noise) {
      findFiles(text);
      findUrls(text);
    }
    expect(performance.now() - t).toBeLessThan(200);
  });
});

// Windows 는 네트워크 경로를 여는 것만으로 그 서버에 로그인 정보를 보낸다.
it("never asks about a network path, whatever it hides behind", () => {
  const network = [
    String.raw`\\evil.example\share\a.txt`,
    "//evil.example/share/a.txt",
    String.raw`\/evil.example/share/a.txt`,
    String.raw`\\?\UNC\evil.example\share\a.txt`,
    String.raw`\\.\UNC\evil.example\share\a.txt`,
  ];
  for (const path of network) {
    expect(placesOf(path, [String.raw`C:\p`], String.raw`C:\Users\me`), path).toEqual([]);
    expect(placesOf(`~/${path}`, [String.raw`C:\p`], String.raw`C:\Users\me`), path).toEqual([]);
    // 셸이 스스로 알린 폴더(OSC 7)도 남이 찍을 수 있다.
    expect(placesOf("a.txt", [path, String.raw`C:\p`], undefined), path).toEqual([
      String.raw`C:\p\a.txt`,
    ]);
    expect(placesOf("~/a.txt", [], path), path).toEqual([]);
  }
  const json = findFiles(String.raw`"\\\\evil.example\\share\\a.txt"`).flatMap((m) => m.paths);
  expect(json.flatMap((path) => placesOf(path, [String.raw`C:\p`], undefined))).not.toContain(
    network[0],
  );
});

it("resolves a path against each folder it may belong to", () => {
  expect(placesOf("../src/a.rs", ["/p/sub", "/p"], undefined)).toEqual([
    "/p/src/a.rs",
    "/src/a.rs",
  ]);
  expect(placesOf("/abs/x.ts", ["/p", "/q"], undefined)).toEqual(["/abs/x.ts"]);
  expect(placesOf("~/x.ts", ["/p"], "/home/me")).toEqual(["/home/me/x.ts"]);
  expect(placesOf("~/x.ts", ["/p"], undefined)).toEqual([]);
  expect(placesOf("~bob/x.ts", ["/p"], "/home/me")).toEqual([]);
  expect(resolvePath("/p", "./a/./b.ts")).toBe("/p/a/b.ts");
  expect(resolvePath(String.raw`C:\p`, String.raw`src\a.rs`)).toBe(String.raw`C:\p\src\a.rs`);
});
