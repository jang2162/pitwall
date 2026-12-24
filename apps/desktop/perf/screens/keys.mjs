// 키보드만으로 하는 일을 실제 브라우저에서 본다. 줄마다 결과를 찍는다 — 옮기기 전의 빌드와 나란히 돌려 견준다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/keys.mjs <지은 앱 폴더> [webkit|chromium|firefox]

import { openWindow, playwright, runAction, serve } from "./browser.mjs";

const [dir, engine = "webkit"] = process.argv.slice(2);
const server = await serve(dir);
const browser = await playwright()[engine].launch({ headless: true });
const page = await openWindow(browser, server.url, "project");
page.setDefaultTimeout(6000);

const log = (...parts) => console.log(engine, ...parts);
const press = async (...keys) => {
  for (const key of keys) await page.keyboard.press(key);
  await page.waitForTimeout(350);
};
const act = async (id) => {
  await runAction(page, id);
  await page.waitForTimeout(350);
};
const dialogs = () => page.getByRole("dialog").count();
const called = (method) =>
  page.evaluate((m) => window.__calls.filter((c) => c.method === m).length, method);
/** 포커스가 선 요소. */
const focus = () =>
  page.evaluate(() => {
    const a = document.activeElement;
    const name = a.getAttribute("aria-label") ?? a.textContent ?? "";
    return `${a.getAttribute("role") ?? a.tagName} 「${name.trim().slice(0, 24)}」`;
  });

await page.getByRole("treeitem", { name: /README/ }).click();
await press("Backspace");
log("삭제 확인의 포커스:", await focus());
await press("Escape");
log("Esc 뒤 창:", await dialogs(), "포커스:", await focus());

await press("ContextMenu");
log("메뉴의 포커스:", await focus());
await press("ArrowDown");
log("↓ 뒤:", await focus());
await press("Escape");
log("메뉴를 닫은 뒤:", await focus());

const options = page.locator("[data-tool-window-header=project] button").first();
await options.focus();
await press("Enter");
log("⋮ 메뉴의 포커스:", await focus());
await press("ArrowDown", "Enter");
log("옮긴 뒤 메뉴:", await page.getByRole("menu").count(), "포커스:", await focus());

await act("fileTree.newFile");
log("새 파일의 포커스:", await focus());
await page.keyboard.type("a.txt");
await press("Enter");
log("Enter 뒤 창:", await dialogs(), "fs.create:", await called("fs.create"));

await act("toolWindow.commit");
const amend = page.getByRole("checkbox", { name: "Amend" });
await page.getByRole("textbox", { name: "커밋 메시지" }).fill("m");
await page.getByRole("button", { name: "커밋 후 푸시" }).focus();
await press("Meta+Enter");
log("다른 단추에서 ⌘↩ 의 git.commit:", await called("git.commit"));
await amend.focus();
await press("Meta+Shift+a");
log("체크박스에서 ⌘⇧A 의 창:", await dialogs());
await press("Escape");
await amend.focus();
await press("Shift", "Shift");
log("체크박스에서 ⇧⇧ 의 창:", await dialogs());

if (page.problems.length > 0) log("콘솔 오류:", page.problems.slice(0, 3));
await browser.close();
server.close();
