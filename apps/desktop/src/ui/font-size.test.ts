/// <reference types="node" />
// UI 글자 크기 토큰(19-v1-plan V1-44, 10-ui 「원칙」 원칙 4 · 「접근성 · 기타」): 웹뷰의 글자 크기는 styles.css 의 네 토큰(`text-ui-xs` 11 ·
// `text-ui-sm` 12 · `text-ui-base` 13 · `text-ui-lg` 15)만 쓴다. 계산된 크기 · 줄 높이는 헤드리스 WebKit 검사 페이지
// (perf/font-check)로 본다 — happy-dom 은 CSS 를 계산하지 않는다.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const styles = readFileSync(join(root, "styles.css"), "utf8");

describe("font size tokens", () => {
  it("define the four UI sizes in styles.css and empty Tailwind's default sizes", () => {
    // 기본 크기를 비우지 않으면 `text-sm` 이 14px 로 그대로 만들어진다 — 아래 소스 시험이 놓친 자리가 말없이 토큰 밖 크기가 된다.
    expect(styles).toContain("--text-*: initial;");
    expect(styles).toContain("--text-ui-xs: 11px;");
    expect(styles).toContain("--text-ui-sm: 12px;");
    expect(styles).toContain("--text-ui-base: 13px;");
    expect(styles).toContain("--text-ui-lg: 15px;");
    // xs · sm · base 는 줄 높이를 걸지 않는다(옛 `text-[Npx]` 와 같게 본문 줄 높이를 물려받는다). lg 는 제목의 20px(15 × 4/3 — 옛
    // `text-sm` 제목의 줄 높이)을 건다 — 계산된 값은 WebKit 검사(perf/font-check)가 보지만 그 검사는 `mise run test` 밖이다.
    expect(styles).not.toMatch(/--text-ui-(xs|sm|base)--line-height/);
    expect(styles).toContain("--text-ui-lg--line-height: calc(4 / 3);");
    expect(styles).toMatch(/body \{[^}]*font-size: var\(--text-ui-base\);/);
  });
});

describe("webview sources", () => {
  // 웹뷰 소스(시험 제외) 전부 — .ts · .tsx 의 글.
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sources(join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const files = sources(root).map((path) => ({
    path: relative(root, path).replaceAll("\\", "/"),
    lines: readFileSync(path, "utf8").split("\n"),
  }));
  // 클래스 앞에 올 수 있는 글자: 줄 처음 · 공백 · 따옴표 · 변형의 `:` · v4 의 앞 `!`(중요 표시) · 괄호.
  const before = String.raw`(^|[\s"'\`:!(\[{])`;
  const find = (pattern: RegExp, except: readonly { path: string; text: string }[] = []) =>
    files.flatMap(({ path, lines }) =>
      lines.flatMap((line, i) =>
        pattern.test(line) && !except.some((e) => e.path === path && line.includes(e.text))
          ? [`${path}:${i + 1}: ${line.trim()}`]
          : [],
      ),
    );

  it("use no arbitrary font size (`text-[Npx]`) outside the four tokens", () => {
    // 보는 것: 길이를 적은 임의 크기 클래스 — `text-[12px]` · `text-[0.8rem]` · `text-[length:…]` · `text-[calc(…)]` ·
    // `clamp(` · `min(` · `max(`, 앞에 변형 · `!` · 괄호가 붙은 꼴(`[&_x]:text-[11px]`, `hover:text-[13px]`, `!text-[12px]`) 포함.
    // 예외 하나: 웰컴 창 원격 기기의 짝짓기 코드(welcome/remote-devices.tsx 의 그 클래스 — 사람이 이 화면에서 읽어 다른 기기에
    // 넣는 코드라 UI 글이 아니다. 네 토큰 밖 20px 그대로, 코디네이터 판정 2026-12-18). 같은 글자도 다른 파일에서는 걸린다.
    // 보지 않는 것: `text-[var(--…)]`(색과 가를 수 없다 — 지금은 색 `--pw-diagnostic-*` 뿐), v4 괄호 꼴 `text-(--x)` ·
    // `text-(length:--x)`, 인라인 스타일의 `fontSize`, CodeMirror 테마 객체의 `fontSize`(에디터 안 팝업 글은 `var(--text-ui-sm)` 을
    // 쓰고, 거터 글리프는 아이콘 크기라 토큰 밖이다), xterm 의 `fontSize`(터미널 설정), .css 의 `font-size`(styles.css 의 body ·
    // dockview 탭, editor/preview.css 의 마크다운 미리보기), 문자열을 이어 붙여 만든 클래스.
    expect(files.length).toBeGreaterThan(100);
    expect(
      find(
        new RegExp(`${before}text-\\[(length:|(calc|clamp|min|max)\\(|[\\d.]+(px|rem|em|pt|%)\\])`),
        [
          {
            path: "welcome/remote-devices.tsx",
            text: 'className="font-mono text-[20px] tracking-widest"',
          },
        ],
      ),
    ).toEqual([]);
  });

  it("use none of Tailwind's default font sizes — styles.css empties them", () => {
    // 보는 것: `text-xs` · `text-sm` · `text-base` · `text-lg` · `text-xl` · `text-2xl` … (기본 눈금 12 · 14 · 16 · 18px …).
    // styles.css 가 비워 아무것도 만들지 않으므로 쓰면 크기 없이 물려받은 크기가 된다 — 쓴 사람이 바란 크기가 아니다.
    // 보지 않는 것: 같은 이름이 클래스가 아닌 글(주석 · 문자열 값)에 든 자리는 잘못 걸린다 — 지금은 없다.
    expect(find(new RegExp(`${before}text-(xs|sm|base|lg|[2-9]?xl)(?![\\w-])`))).toEqual([]);
  });
});
