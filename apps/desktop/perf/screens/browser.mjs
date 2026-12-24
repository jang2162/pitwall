// 지은 앱(`vite build` 의 폴더)을 헤드리스 브라우저로 여는 공통 부분. 저장소는 playwright 에 의존하지 않으므로 설치본 경로를
// `PLAYWRIGHT`(playwright-core 의 폴더)로 받는다.

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";

import { answers, APPROVAL, NOW, ROOT } from "./data.mjs";
import { installFakeNative, rpcDefaults } from "./fake-host.mjs";

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".png": "image/png",
};

export function playwright() {
  const path = process.env.PLAYWRIGHT;
  if (!path) throw new Error("PLAYWRIGHT 에 playwright-core 폴더를 준다");
  return createRequire(import.meta.url)(path);
}

/** 폴더 하나를 127.0.0.1 의 빈 포트로 연다. */
export async function serve(dir) {
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url, "http://x").pathname);
    const file = join(dir, path === "/" ? "index.html" : path);
    if (!file.startsWith(normalize(dir)) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const defaults = rpcDefaults();

const TAB = { loaded: true, dead: false, marks: { unsaved: false, approvals: 0, machine: null } };
const tabsFor = (window) => ({
  revision: 1,
  window: "main",
  active: window === "welcome" ? "t3" : "t1",
  front: true,
  tabs: [
    { id: "t1", kind: "project", title: "billing-api", root: ROOT, ...TAB },
    {
      id: "t2",
      kind: "project",
      title: "admin-console",
      root: "/Users/demo/work/admin-console",
      ...TAB,
    },
    ...(window === "welcome"
      ? [{ id: "t3", kind: "newTab", title: null, root: null, ...TAB }]
      : []),
  ],
});

// 프로젝트 창은 도구 업데이트를 토스트로 알린다 — 저절로 사라져 그림마다 달라지므로 설정 창에만 준다.
const KIND_ANSWERS = {
  project: [{ method: "tools.updates", result: { items: [], registryVersion: "2026-12-10" } }],
};

const QUERY = {
  welcome: "?window=welcome",
  project: "?window=project&project=p1",
  settings: "?window=settings",
};

/**
 * 창 하나를 연다. `kind` 는 welcome · project · settings.
 * `overrides` 는 `answers()` 앞에 놓을 답, `data` 는 `answers()` 의 인자다.
 */
export async function openWindow(browser, base, kind, options = {}) {
  const { width = 1440, height = 900, dark = false, overrides = [], data, touch = false } = options;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: dark ? "dark" : "light",
    reducedMotion: options.motion ? "no-preference" : "reduce",
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    hasTouch: touch,
    // 앱은 user agent 로 macOS 를 가른다. 헤드리스 엔진마다 다르므로 Tauri 의 WKWebView 것으로 맞춘다.
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  });
  const page = await context.newPage();
  page.problems = [];
  page.on("console", (m) => m.type() === "error" && page.problems.push(m.text()));
  page.on("pageerror", (e) => page.problems.push(`${e.message}\n${e.stack ?? ""}`));
  await page.addInitScript(installFakeNative, {
    defaults,
    answers: [...overrides, ...(KIND_ANSWERS[kind] ?? []), ...answers(data)],
    label: kind === "welcome" ? "t3" : kind === "project" ? "t1" : "settings",
    tabs: tabsFor(kind),
    fixedTime: NOW,
  });
  await page.goto(`${base}/${QUERY[kind]}`);
  await page.waitForSelector("#root > *");
  return page;
}

/** 액션 하나를 네이티브 메뉴가 부르듯 부른다. */
export const runAction = (page, action) =>
  page.evaluate((id) => window.__native("keymap://run-action", id), action);

/** 승인 창 위에 git 암호 창을 띄웠다가 둘 다 거둔다. */
export async function stackDialogs(page) {
  const stream = (method, data) => page.evaluate(([m, d]) => window.__stream(m, d), [method, data]);
  const request = {
    ...APPROVAL,
    expiresAt: await page.evaluate(() => Date.now() + 300_000),
  };
  await stream("mcp.approvals", { kind: "open", request });
  await page.getByTestId("mcp-approval-dialog").waitFor();
  const ask = { kind: "askpass", hint: "secret", text: "password: " };
  await stream("git.prompts", { kind: "open", prompt: { promptId: 7, request: ask } });
  await page.locator("input[type=password]").waitFor();
  await stream("git.prompts", { kind: "closed", promptId: 7 });
  await page.locator("input[type=password]").waitFor({ state: "detached" });
  await stream("mcp.approvals", { kind: "closed", id: APPROVAL.id });
  await page.getByTestId("mcp-approval-dialog").waitFor({ state: "detached" });
}
