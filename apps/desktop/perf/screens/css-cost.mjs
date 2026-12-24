// `body` 끝에 상자를 붙였다 뗄 때(툴팁 · 메뉴 · 창이 뜰 때) 문서 전체의 스타일을 다시 계산하게 하는 규칙을 찾는다. 구조 선택자(`:last-child`
// 따위)를 하나씩 끄며 잰다. WebKit 은 창 위에 창을 띄웠다 닫은 뒤에 비싸지는 꼴이 따로 있어, 그 뒤에도 잰다. 규칙의 값은 요소 수에 비례하므로 창에 요소를 더 넣어 키운다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/css-cost.mjs <지은 앱 폴더>... [--engine webkit|chromium] [--elements 10000]

import { parseArgs } from "node:util";

import { openWindow, playwright, serve } from "./browser.mjs";
import { APPROVAL } from "./data.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    engine: { type: "string", default: "webkit" },
    elements: { type: "string", default: "10000" },
  },
});

/** 승인 창 위에 git 암호 창을 띄웠다가 둘 다 거둔다. */
async function stackDialogs(page) {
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

const WINDOWS = [
  ["설정 창", "settings", (page) => page.getByText("update.channel").waitFor()],
  ["프로젝트 창", "project", (page) => page.getByRole("treeitem", { name: /README/ }).waitFor()],
  [
    "프로젝트 창, 창 위의 창을 닫은 뒤",
    "project",
    async (page) => {
      await page.getByRole("treeitem", { name: /README/ }).waitFor();
      await stackDialogs(page);
    },
  ],
];

const browser = await playwright()[values.engine].launch({ headless: true });
for (const dir of positionals) {
  const server = await serve(dir);
  const measure = (elements) => {
    const box = document.createElement("div");
    box.innerHTML = "<p><span></span><i></i></p>".repeat(Math.ceil(elements / 3));
    document.getElementById("root").append(box);
    const cost = () => {
      const times = [];
      for (let i = 0; i < 9; i += 1) {
        const layer = document.createElement("div");
        void getComputedStyle(box.lastElementChild.lastElementChild).color;
        const at = performance.now();
        document.body.append(layer);
        void getComputedStyle(box.lastElementChild.lastElementChild).color;
        layer.remove();
        void getComputedStyle(box.lastElementChild.lastElementChild).color;
        times.push(performance.now() - at);
      }
      return times.toSorted((a, b) => a - b)[4];
    };
    const structural = [];
    const walk = (rules) => {
      for (const rule of rules) {
        if (rule.selectorText && /:(first|last|nth|only)-|:empty/.test(rule.selectorText))
          structural.push(rule);
        if (rule.cssRules?.length) walk(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) walk(sheet.cssRules);
    const texts = structural.map((r) => r.selectorText);
    const all = cost();
    const off = () => structural.forEach((r) => (r.selectorText = ".off-rule"));
    off();
    const none = cost();
    const each = structural.map((rule, i) => {
      rule.selectorText = texts[i];
      const ms = cost();
      rule.selectorText = ".off-rule";
      return { ms, selector: texts[i] };
    });
    return { all, none, each: each.filter((e) => e.ms > none + 2), count: texts.length };
  };
  const report = (when, found) => {
    console.log(
      `${dir} (${values.engine}) ${when}: 붙였다 떼기 ${found.all.toFixed(1)}ms, 구조 규칙 ${found.count}개를 다 끄면 ${found.none.toFixed(1)}ms`,
    );
    for (const e of found.each.toSorted((a, b) => b.ms - a.ms))
      console.log(`  ${e.ms.toFixed(1)}ms  ${e.selector}`);
  };
  for (const [when, kind, ready] of WINDOWS) {
    const page = await openWindow(browser, server.url, kind);
    page.setDefaultTimeout(5000);
    await ready(page);
    report(when, await page.evaluate(measure, Number(values.elements)));
    await page.context().close();
  }
  server.close();
}
await browser.close();
