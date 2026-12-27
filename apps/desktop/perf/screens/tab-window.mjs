// 지은 앱에서 에디터 탭을 새 창으로 옮기고 거기서 하는 일을 본다(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). 부품마다의 검사는
// perf/window-check 에 있고, 여기서는 앱 전체로 본다: 탭 메뉴, 키맵, 승인 창, 우클릭 메뉴, 찾기.
//
//   node apps/desktop/perf/screens/tab-window.mjs <지은 앱 폴더> [그림 폴더] [--engine webkit|chromium] [--dark]

import { join } from "node:path";
import { parseArgs } from "node:util";

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { APPROVAL, ROOT } from "./data.mjs";
import { SCENES } from "./scenes.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { engine: { type: "string", default: "webkit" }, dark: { type: "boolean" } },
});
const [dir, out] = positionals;
if (!dir) throw new Error("지은 앱 폴더를 준다");
const server = await serve(dir);
const browser = await playwright()[values.engine].launch({ headless: true });
const failures = [];
let checks = 0;
const expect = (what, actual, wanted) => {
  checks += 1;
  if (JSON.stringify(actual) !== JSON.stringify(wanted))
    failures.push(`${what}\n  got  ${JSON.stringify(actual)}\n  want ${JSON.stringify(wanted)}`);
};

// 가짜 Host 는 어느 파일을 물어도 App.kt 라고 답한다.
const TAX = `${ROOT}/src/TaxRules.kt`;
const page = await openWindow(browser, server.url, "project", {
  dark: values.dark,
  overrides: [
    {
      method: "lang.list",
      result: { languages: ["Kotlin", "Python"].map((name) => ({ name, popular: true })) },
    },
    {
      method: "fs.stat",
      when: { path: TAX },
      result: {
        path: TAX,
        kind: "file",
        target: null,
        size: 420,
        mtimeMs: 0,
        readonly: false,
        sizeClass: "editable",
      },
    },
  ],
});
page.setDefaultTimeout(6000);
const header = (at, i = 0) => at.locator("[data-editor-tab-header]").nth(i);
const count = async (at, selector) => at.locator(selector).count();

try {
  await SCENES["project-main"].open(page);
  const tabs = await count(page, "[data-editor-tab-header]");
  const popup = page.waitForEvent("popup");
  await header(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "새 창으로 이동" }).click();
  const win = await popup;
  win.setDefaultTimeout(6000);
  await win.setViewportSize({ width: 860, height: 620 });
  await win.locator(".cm-content").waitFor();
  const shot = async (name) => {
    if (!out) return;
    await win.waitForTimeout(400);
    await win.screenshot({
      path: join(out, `tab-window-${name}${values.dark ? ".dark" : ""}.png`),
    });
  };
  expect(
    "the tab moved",
    [await count(page, "[data-editor-tab-header]"), await count(win, "[data-editor-tab-header]")],
    [tabs - 1, 1],
  );
  expect("the title", await win.title(), "App.kt — billing-api");
  const bar = (at) =>
    at.evaluate(() =>
      [...document.querySelectorAll("footer [data-status-item]")]
        .filter((el) => el.innerText.trim() !== "")
        .map((el) => el.dataset.statusItem),
    );
  const status = (at, id) => at.getByTestId(`status-${id}`).innerText();
  expect("only what belongs to the file", await bar(win), [
    "branch",
    "cursor",
    "lineEnding",
    "encoding",
    "language",
  ]);
  expect(
    "the project window has no file",
    await count(page, "footer [data-testid=status-cursor]"),
    0,
  );
  const edges = await win.evaluate(() => {
    const bar = document.querySelector("footer").getBoundingClientRect();
    const group = document.querySelector(".dv-groupview").getBoundingClientRect();
    return [bar.bottom === document.documentElement.clientHeight, group.bottom <= bar.top];
  });
  expect("the bar is under the editor", edges, [true, true]);
  await shot("plain");

  // 친 글이 남고, 키맵이 그 창에서 돈다.
  await win.locator(".cm-line").nth(2).click();
  await win.keyboard.type("typed here ");
  expect("typed", (await win.locator(".cm-content").innerText()).includes("typed here"), true);
  expect("unsaved", await header(win).getAttribute("data-dirty"), "");
  await win.keyboard.press("Meta+f");
  await win.locator("[data-find-bar], .cm-panel input").first().waitFor();
  expect("find opens here", await count(page, ".cm-panel input"), 0);
  await shot("find");
  await win.keyboard.press("Escape");

  expect("the title tells it is unsaved", await win.title(), "● App.kt — billing-api");
  expect("the caret moved in this bar", (await status(win, "cursor")).startsWith("3:"), true);
  // 프로젝트 창에 다른 파일을 연다: 두 상태바가 저마다 제 파일을 보인다.
  const here = await status(win, "cursor");
  await page.getByRole("treeitem", { name: /TaxRules/ }).dblclick();
  await page.locator(".cm-line").nth(4).click();
  await page.waitForTimeout(200);
  expect(
    "each bar tells its own file",
    [(await status(page, "cursor")).split(":")[0], await status(win, "cursor")],
    ["5", here],
  );
  // 언어를 고르는 창은 누른 창에 뜨고, 그 창의 파일만 바뀐다.
  const before = await status(page, "language");
  await win.getByTestId("status-language").click();
  await win.locator("[data-popup]").waitFor();
  expect("the languages are here", await count(page, "[data-popup]"), 0);
  await win.keyboard.type("python");
  await win.keyboard.press("Enter");
  await win.locator("[data-popup]").waitFor({ state: "detached" });
  expect(
    "the language of this file",
    [await status(win, "language"), await status(page, "language")],
    ["Python", before],
  );
  await win.getByTestId("status-branch").click();
  await win.locator("[data-popup]").waitFor();
  expect("the branches are here", await count(page, "[data-popup]"), 0);
  await win.keyboard.press("Escape");
  await win.locator("[data-popup]").waitFor({ state: "detached" });
  await win.getByTestId("status-cursor").click();
  await win.locator("[data-testid=goto-line-dialog]").waitFor();
  await win.keyboard.type("7:1");
  await win.keyboard.press("Enter");
  await win.waitForTimeout(300);
  expect(
    "goes to the line of this file",
    [await status(win, "cursor"), (await status(page, "cursor")).split(":")[0]],
    ["7:1", "5"],
  );
  // 크기 둘, 폭 셋에서 겹치거나 넘치지 않는다. 브랜치 이름이 길고 글을 모두 골랐을 때로 본다.
  await win.keyboard.press("Meta+a");
  await win.getByTestId("status-branch-name").evaluate((el) => {
    el.textContent = "feature/a-rather-long-branch-name-for-a-narrow-window";
  });
  for (const density of ["default", "compact"]) {
    await page.evaluate((d) => (document.documentElement.dataset.density = d), density);
    for (const width of [860, 360, 260]) {
      await win.setViewportSize({ width, height: 420 });
      await win.waitForTimeout(250);
      const problems = await win.evaluate(() => {
        const bar = document.querySelector("footer");
        const box = bar.getBoundingClientRect();
        const items = [...bar.querySelectorAll("[data-status-item]")]
          .filter((el) => el.offsetWidth > 0)
          .map((el) => ({ id: el.dataset.statusItem, r: el.getBoundingClientRect() }));
        const out = [];
        items.forEach(({ id, r }, i) => {
          if (r.height > box.height) out.push(`${id} is taller than the bar`);
          if (r.right > box.right) out.push(`${id} leaves the window`);
          if (i > 0 && r.left < items[i - 1].r.right) out.push(`${id} covers ${items[i - 1].id}`);
        });
        const group = document.querySelector(".dv-groupview").getBoundingClientRect();
        if (Math.abs(group.bottom - box.top) > 1) out.push(`gap ${group.bottom} ${box.top}`);
        return out;
      });
      expect(`${density} at ${width}`, problems, []);
      await shot(`status-${density}-${width}`);
    }
  }
  await win.setViewportSize({ width: 860, height: 620 });
  await page.evaluate(() => (document.documentElement.dataset.density = "default"));

  // 우클릭 메뉴와 통합 검색은 그 창에 뜬다.
  await header(win).click({ button: "right" });
  await win.getByRole("menuitem", { name: "프로젝트 창으로 이동" }).waitFor();
  expect("one tab has nowhere else to go", await win.getByText("새 창으로 이동").count(), 0);
  await shot("menu");
  await win.keyboard.press("Escape");
  await win.locator("[role=menu]").waitFor({ state: "detached" });
  await win.locator(".cm-line").nth(2).click();
  await win.keyboard.press("Meta+Shift+a");
  await win.locator("[data-popup]").waitFor();
  expect("search is here", await count(page, "[data-popup]"), 0);
  await shot("search");
  await win.keyboard.press("Escape");
  await win.locator("[data-popup]").waitFor({ state: "detached" });

  // 승인 창은 사람이 쓰는 창에 뜨고, 그 창에서 잠금이 풀린다.
  await page.evaluate(
    ([method, data]) => window.__stream(method, data),
    [
      "mcp.approvals",
      {
        kind: "open",
        request: { ...APPROVAL, expiresAt: await page.evaluate(() => Date.now() + 300_000) },
      },
    ],
  );
  const dialog = win.getByTestId("mcp-approval-dialog");
  await dialog.waitFor();
  expect("the approval is here", await page.getByTestId("mcp-approval-dialog").count(), 0);
  expect("locked first", (await win.getByTestId("mcp-approval-lock").count()) > 0, true);
  await shot("approval");
  // 풀리며 자물쇠가 사라져도 단추는 제자리다. 밀리면 그 순간에 누른 [거절] 이 옆 빈자리로 빗나간다.
  const places = () =>
    dialog.locator("[data-answer]").evaluateAll((all) =>
      all.map((el) => {
        const { x, width } = el.getBoundingClientRect();
        return [el.dataset.answer, x, width];
      }),
    );
  const locked = await places();
  await win.waitForTimeout(1300);
  expect("then open", await win.getByTestId("mcp-approval-lock").count(), 0);
  expect("the buttons stay in place", await places(), locked);
  await page.evaluate(
    ([method, data]) => window.__stream(method, data),
    ["mcp.approvals", { kind: "closed", id: APPROVAL.id }],
  );
  await dialog.waitFor({ state: "detached" });

  // 메뉴 막대의 액션도 그 창의 탭에 한다.
  await win.locator(".cm-line").nth(2).click();
  await runAction(page, "editor.splitRight");
  await win.locator("[data-editor-tab-header]").nth(1).waitFor();
  expect("split here", await count(page, "[data-editor-tab-header]"), tabs);
  await shot("split");

  // 프로젝트 탭 닫기: 새 창에서 골라도 이 페이지의 탭을 닫고, 묻는 창은 새 창에 뜬다. 취소하면 그대로다.
  const closing = () =>
    page.evaluate(() =>
      window.__calls.flatMap(({ command, args }) =>
        ["tabs_close", "tabs_show", "tabs_answer_close"].includes(command) ? [[command, args]] : [],
      ),
    );
  const self = await page.evaluate(() => window.__TAURI_INTERNALS__.metadata.currentWebview.label);
  await win.locator(".cm-line").nth(2).click();
  await runAction(page, "tabs.close");
  await page.waitForFunction(() => window.__calls.some((c) => c.command === "tabs_close"));
  expect("its own project tab closes", await closing(), [["tabs_close", { tabs: [self] }]]);
  await page.evaluate(() =>
    window.__native("tabs://close-requested", { request: 1, reason: "tab" }),
  );
  await win.locator("[role=dialog]").waitFor();
  expect("the question is here", await count(page, "[role=dialog]"), 0);
  await shot("close-question");
  await win.getByRole("button", { name: "취소" }).click();
  await win.locator("[role=dialog]").waitFor({ state: "detached" });
  await page.waitForFunction(() => window.__calls.some((c) => c.command === "tabs_answer_close"));
  expect("a refusal closes and shows nothing", (await closing()).slice(1), [
    ["tabs_answer_close", { request: 1, close: false }],
  ]);
  expect("the window stays", win.isClosed(), false);

  // 창을 닫으면 글과 함께 돌아온다.
  await win.close({ runBeforeUnload: true });
  await page.waitForFunction(
    (n) => document.querySelectorAll("[data-editor-tab-header]").length === n,
    tabs + 2,
  );
  expect("came back unsaved", await count(page, "[data-editor-tab-header][data-dirty]"), 2);
  expect("no errors", page.problems, []);
} catch (error) {
  failures.push(String(error).split("\n").slice(0, 4).join(" | "));
  if (out) await page.screenshot({ path: join(out, "failed-page.png") });
}
await browser.close();
server.close();
for (const f of failures) console.error(`FAIL ${f}`);
console.log(`${values.engine}: ${checks} checks, ${failures.length} failures`);
process.exit(failures.length > 0 || checks === 0 ? 1 : 0);
