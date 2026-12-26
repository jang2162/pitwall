import { describe, expect, it } from "vitest";

import { absolutePath, copyText, fileName } from "./copy-text";

describe("copyText", () => {
  it("puts each name on its own line", () => {
    expect(copyText(["a.txt", "b c.txt"])).toEqual({
      text: "a.txt\nb c.txt",
      quoted: 0,
      hidden: 0,
    });
  });

  it("keeps Korean names in the form git gave, composed or decomposed", () => {
    const nfc = "한글 이름.txt".normalize("NFC");
    const nfd = "한글 이름.txt".normalize("NFD");
    expect(nfc).not.toBe(nfd);
    expect(copyText([nfc])).toEqual({ text: nfc, quoted: 0, hidden: 0 });
    expect(copyText([nfd])).toEqual({ text: nfd, quoted: 0, hidden: 0 });
  });

  it("never lets one name become two lines or a pasted command", () => {
    const r = copyText(["a\nrm -rf x", 'tab\t"q"\\', "esc\u001b[2J", "nel\u0085x", "ls\u2028x"]);
    expect(r.text.split("\n")).toEqual([
      '"a\\nrm -rf x"',
      '"tab\\t\\"q\\"\\\\"',
      '"esc\\033[2J"',
      '"nel\\302\\205x"',
      '"ls\\342\\200\\250x"',
    ]);
    expect(r).toMatchObject({ quoted: 5, hidden: 0 });
  });

  it("leaves quotes and backslashes alone in a name that needs no quoting", () => {
    expect(copyText(['say "hi".txt', "back\\slash"]).text).toBe('say "hi".txt\nback\\slash');
  });

  it("keeps characters nobody can see but counts them", () => {
    const zero = "pay\u200bload.ts";
    const bidi = "exe\u202etxt.js";
    expect(copyText([zero, bidi, "plain"])).toEqual({
      text: `${zero}\n${bidi}\nplain`,
      quoted: 0,
      hidden: 2,
    });
    // 이모지를 잇는 글자는 보이지 않는 글자로 세지 않는다.
    expect(copyText(["👩‍💻.md", "❤️.md"]).hidden).toBe(0);
  });
});

it("takes the name from a repository path", () => {
  expect(fileName("src/git/a.ts")).toBe("a.ts");
  expect(fileName("a.ts")).toBe("a.ts");
});

it("joins the top of the repository and a path the way that machine writes it", () => {
  expect(absolutePath("/w/demo", "src/a.ts")).toBe("/w/demo/src/a.ts");
  expect(absolutePath("/", "a.ts")).toBe("/a.ts");
  expect(absolutePath("C:\\w\\demo", "src/a.ts")).toBe("C:\\w\\demo\\src\\a.ts");
  // POSIX 의 이름에는 `\` 가 들 수 있다.
  expect(absolutePath("/w/demo", "a\\b.ts")).toBe("/w/demo/a\\b.ts");
});
