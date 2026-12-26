// 터미널 링크를 실제 엔진에서 본다: 마우스를 올렸을 때의 밑줄 · 손 모양 · 도움말, ⌘+클릭으로 열리는 것, 우클릭 메뉴.
// 시험(happy-dom)은 xterm 의 칸 크기를 재지 못해 마우스가 닿는 자리를 보지 못한다.
//
//   node apps/desktop/perf/screens/links.mjs <지은 폴더> [--engine chromium] [--shots <폴더>]

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { ROOT } from "./data.mjs";

const [dir, ...rest] = process.argv.slice(2);
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const engine = flag("--engine") ?? "webkit";
const shots = flag("--shots");
/** 출력이 흐르는 속도만 잰다(다른 빌드와 견줄 때). */
const flood = rest.includes("--flood");
if (shots) mkdirSync(shots, { recursive: true });

const stat = (path) => ({
  method: "fs.stat",
  when: { path },
  result: {
    path,
    kind: "file",
    target: null,
    size: 12,
    mtimeMs: 1,
    readonly: false,
    sizeClass: "editable",
  },
});
const LONG = `${ROOT}/packages/a-rather-long-package-name/src/components/deeply/nested/folder/with/many/levels/and/more/levels/of/folders/so/that/it/wraps/around/file.ts`;
const FILES = [
  `${ROOT}/src/main.rs`,
  `${ROOT}/src/paren.ts`,
  `${ROOT}/src/diff.rs`,
  `${ROOT}/sub/only-here.ts`,
  `${ROOT}/notes.md`,
  `${ROOT}/docs/설계 문서.md`,
  LONG,
];
/** Host 는 프로젝트 밖(읽기 범위 밖)도 이렇게 거절한다. */
const missing = { method: "fs.stat", error: { code: -32602, message: "not found" } };

/** [무엇, 찍는 글, 마우스를 올릴 글, 열려야 하는 것(없으면 링크가 아니다)] */
const CASES = [
  ["파일:줄:열", "src/main.rs:12:5", "main", `${ROOT}/src/main.rs`],
  ["웹 주소", "│  - Local:   http://localhost:6006/   │", "localhost", "http://localhost:6006/"],
  ["IP 주소", "│  - Network: http://192.168.0.197:6006/ │", "192", "http://192.168.0.197:6006/"],
  ["OSC 8", "\x1b]8;;https://example.com/a\x07문서\x1b]8;;\x07", "문서", "https://example.com/a"],
  ["cd 한 뒤의 상대 경로", "only-here.ts:3", "only", `${ROOT}/sub/only-here.ts`],
  ["~ 경로", "~/work/billing-api/notes.md", "notes", `${ROOT}/notes.md`],
  ["(줄,열)", "src/paren.ts(12,5): error", "paren", `${ROOT}/src/paren.ts`],
  ["공백 · 한글", "docs/설계 문서.md:3", "문서", `${ROOT}/docs/설계 문서.md`],
  ["접힌 줄", `${LONG}:7`, "wraps", LONG],
  ["git 의 a/", "--- a/src/diff.rs", "diff", `${ROOT}/src/diff.rs`],
  ["없는 파일", "src/nope.rs:1", "nope", undefined],
];

const server = await serve(dir);
const browser = await playwright()[engine].launch();
const page = await openWindow(browser, server.url, "project", {
  width: 1000,
  overrides: [
    ...FILES.map(stat),
    missing,
    {
      method: "terminal.create",
      chunks: [{ kind: "started", terminalId: 1, pid: 1, shell: ["/bin/zsh", "-l"], cwd: ROOT }],
    },
    { method: "terminal.cwd", result: { cwd: `${ROOT}/sub` } },
    { method: "terminal.home", result: { home: "/Users/demo" } },
  ],
});
await runAction(page, "toolWindow.terminal");
await page.getByTestId("terminal-view").waitFor();
await page.waitForTimeout(500);

// eslint-disable-next-line no-control-regex
const OSC8 = /\x1b\]8;;.*?\x07/g;
const plainText = (raw) => raw.replace(OSC8, "");

/** 화면에서 그 글이 있는 자리. 화면은 그 글만 맨 위에 있다. */
const place = (text, needle) =>
  page.evaluate(
    ([text, needle]) => {
      const screen = document.querySelector("[data-testid=terminal-view] .xterm-screen");
      const box = screen.getBoundingClientRect();
      const { cols, rows } = window.__calls.findLast(
        (c) => c.method === "terminal.create" || c.method === "terminal.resize",
      ).params;
      const cell = { w: box.width / cols, h: box.height / rows };
      const wide = (t) => [...t].reduce((n, c) => n + (/[\u1100-\uffdc]/.test(c) ? 2 : 1), 0);
      const col = wide(text.slice(0, text.indexOf(needle))) + 0.5;
      return {
        x: box.left + (col % cols) * cell.w,
        y: box.top + (Math.floor(col / cols) + 0.5) * cell.h,
      };
    },
    [text, needle],
  );
// 셸에서 `cd sub` 를 쳤다.
await page.locator(".xterm-helper-textarea").focus();
await page.keyboard.press("Enter");
await page.waitForTimeout(300);

const problems = [];
let shot = 0;
for (const [name, raw, needle, opens] of flood ? [] : CASES) {
  const text = plainText(raw);
  await page.mouse.move(5, 5);
  await page.evaluate(
    (data) => window.__stream("terminal.create", { kind: "output", offset: null, data }),
    Buffer.from(`\x1b[2J\x1b[H${raw}\r\n`).toString("base64"),
  );
  await page.waitForTimeout(80);
  const at = await place(text, needle);
  const look = () =>
    page.evaluate(() => {
      const el = document.querySelector("[data-testid=terminal-view] .xterm");
      return {
        hand: getComputedStyle(el.querySelector(".xterm-screen")).cursor === "pointer",
        hint:
          document.querySelector("[data-pw-tooltip]")?.textContent ??
          el.getAttribute("title") ??
          "",
      };
    });
  // xterm 은 마우스가 같은 줄에 있는 동안 링크를 다시 묻지 않는다 — 다른 줄을 거쳐 온다.
  await page.mouse.move(at.x, at.y + 60);
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(700);
  const plain = await look();
  if (shots) await page.screenshot({ path: join(shots, `${engine}-${++shot}.png`) });
  await page.keyboard.down("Meta");
  await page.waitForTimeout(80);
  const armed = await look();
  const before = await page.evaluate(() => window.__calls.length);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up("Meta");
  await page.waitForTimeout(150);
  const opened = await page.evaluate(
    (from) =>
      window.__calls
        .slice(from)
        .flatMap((c) =>
          c.command === "plugin:opener|open_url"
            ? [c.args.url]
            : c.method === "fs.read"
              ? [c.params.path]
              : [],
        ),
    before,
  );
  const ok = opens === undefined ? opened.length === 0 : opened.includes(opens);
  if (!ok) problems.push(name);
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}: 올림 ${plain.hand ? "손" : "-"} · ⌘ ${armed.hand ? "손" : "-"} · 도움말 ${JSON.stringify(plain.hint)} · 열림 ${JSON.stringify(opened)}`,
  );
  // ⌘ 없이는 손 모양이 아니고, 누르고 있으면 손 모양이다.
  if (opens !== undefined && (plain.hand || !armed.hand || !plain.hint))
    problems.push(`${name} 모습`);
}

// 우클릭 메뉴: 링크 위와 빈자리.
await page.evaluate(
  (data) => window.__stream("terminal.create", { kind: "output", offset: null, data }),
  Buffer.from("\x1b[2J\x1b[Hhttp://localhost:6006/\r\nplain\r\n").toString("base64"),
);
await page.waitForTimeout(100);
const menuAt = async (text, down) => {
  const at = await place(text, text);
  const height = await page.evaluate(() => {
    const { rows } = window.__calls.findLast(
      (c) => c.method === "terminal.create" || c.method === "terminal.resize",
    ).params;
    return document.querySelector("[data-testid=terminal-view] .xterm-screen").clientHeight / rows;
  });
  await page.mouse.move(at.x, at.y + 60);
  await page.mouse.move(at.x, at.y + down * height);
  await page.waitForTimeout(150);
  const had = await page.evaluate(() => String(document.activeElement?.className));
  await page.mouse.click(at.x, at.y + down * height, { button: "right" });
  await page.getByRole("menu").waitFor();
  const items = await page.getByRole("menuitem").allTextContents();
  if (shots) await page.screenshot({ path: join(shots, `${engine}-menu-${down}.png`) });
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  // 포커스는 닫히는 움직임이 끝난 뒤에 돌아온다.
  await page.waitForTimeout(200);
  const focus = await page.evaluate(() => String(document.activeElement?.className));
  console.log(`메뉴: ${items.join(" · ")} (포커스 ${had} → ${focus})`);
  if (!focus.includes("xterm-helper-textarea")) problems.push("메뉴 뒤 포커스");
  return items;
};
if (!flood) {
  if ((await menuAt("http://localhost:6006/", 0)).length !== 4) problems.push("링크 메뉴");
  if ((await menuAt("plain", 1)).length !== 2) problems.push("메뉴");
}

// 출력이 빠르게 흐르는 동안 마우스를 링크 자리에 둔 채: 걸린 시간과 Host 에 물은 수.
const spot = await place("error at src/main.rs", "main");
await page.mouse.move(spot.x, spot.y + 60);
const speed = await page.evaluate(async () => {
  const line = "error at src/main.rs:12:5 https://example.com/a/b see docs/a.md and lib/b.ts\r\n";
  const data = btoa(line.repeat(200));
  const from = window.__calls.length;
  const start = performance.now();
  let worst = 0;
  let last = start;
  let on = true;
  const frame = () => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    if (on) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  for (let i = 0; i < 500; i++) {
    window.__stream("terminal.create", { kind: "output", offset: null, data });
    if (i % 5 === 0) await new Promise((r) => requestAnimationFrame(r));
  }
  await new Promise((r) => setTimeout(r, 300));
  on = false;
  return {
    ms: Math.round(performance.now() - start - 300),
    worstFrame: Math.round(worst),
    stats: window.__calls.slice(from).filter((c) => c.method === "fs.stat").length,
  };
});
console.log("10만 줄:", JSON.stringify(speed));
if (speed.stats > 100) problems.push("흐르는 동안 물은 파일 수");
console.log("콘솔 오류:", page.problems.length, page.problems.slice(0, 3));
await browser.close();
server.close();
if (problems.length > 0) {
  console.error(`${problems.length}곳이 다르다: ${problems.join(", ")}`);
  process.exitCode = 1;
}
