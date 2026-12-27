// 지은 앱에서 에디터 탭을 새 창으로 옮기고 거기서 하는 일을 본다(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). 부품마다의 검사는
// perf/window-check 에 있고, 여기서는 앱 전체로 본다: 탭 메뉴, 키맵, 승인 창, 우클릭 메뉴, 찾기.
//
//   node apps/desktop/perf/screens/tab-window.mjs <지은 앱 폴더> [그림 폴더] [--engine webkit|chromium] [--dark]

import { join } from "node:path";
import { parseArgs } from "node:util";

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { APPROVAL } from "./data.mjs";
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

const page = await openWindow(browser, server.url, "project", { dark: values.dark });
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
  expect("the title", await win.title(), (await header(win).innerText()).trim().split("\n").at(-1));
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
  await win.waitForTimeout(1300);
  expect("then open", await win.getByTestId("mcp-approval-lock").count(), 0);
  await page.evaluate(
    ([method, data]) => window.__stream(method, data),
    ["mcp.approvals", { kind: "closed", id: APPROVAL.id }],
  );
  await dialog.waitFor({ state: "detached" });

  // 메뉴 막대의 액션도 그 창의 탭에 한다.
  await win.locator(".cm-line").nth(2).click();
  await runAction(page, "editor.splitRight");
  await win.locator("[data-editor-tab-header]").nth(1).waitFor();
  expect("split here", await count(page, "[data-editor-tab-header]"), tabs - 1);
  await shot("split");

  // 창을 닫으면 글과 함께 돌아온다.
  await win.close({ runBeforeUnload: true });
  await page.waitForFunction(
    (n) => document.querySelectorAll("[data-editor-tab-header]").length === n,
    tabs + 1,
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
