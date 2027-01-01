// 좁은 자리에서 이름이 사라지거나 잘리지 않는지, 글이 겹치지 않는지 본다. happy-dom 은 배치를 하지 않아 시험이 보지 못한다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/squeeze.mjs <지은 앱 폴더>
//
// 앱을 짓는 법은 shoot.mjs 머리 주석. 어긋나면 그 자리를 찍고 종료 1.

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { answers } from "./data.mjs";
import { dbAnswers } from "./db-data.mjs";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("지은 앱 폴더를 준다");

const problems = [];
let checks = 0;
const expect = (what, ok, got) => {
  checks += 1;
  if (!ok) problems.push(`${what}: ${JSON.stringify(got)}`);
};

const i18n = answers().find((a) => a.method === "i18n.get").result;
const LONG_PATH = "src/main/kotlin/demo/billing/invoice/InvoiceRepository.kt";
const status = answers().find((a) => a.method === "git.status").result;
const CHANGED = {
  ...status,
  entries: [{ ...status.entries[0], path: LONG_PATH }, ...status.entries.slice(1)],
};
const LANGUAGES = {
  ko: i18n,
  en: { ...i18n, setting: "en", locales: ["en"] },
};

/** 자식끼리 가로로 겹친 폭. */
const overlap = (el) => {
  const boxes = [...el.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0);
  return Math.max(
    0,
    ...boxes.slice(1).map((b, i) => (b.top < boxes[i].bottom ? boxes[i].right - b.left : 0)),
  );
};

/** 운영 연결의 줄: 표지가 둘이고 상태가 붙어도 이름이 보인다. */
async function connectionRow(page, where) {
  await runAction(page, "toolWindow.database");
  const row = page.locator("[data-row=connection][data-connection=prod]");
  await row.waitFor();
  const mark = row.getByTestId("db-connection-mark");
  const name = await mark
    .locator("span:not([data-label]).truncate")
    .evaluate((el) => el.clientWidth);
  expect(`${where}: 운영 연결의 이름이 보인다`, name >= 40, name);
  const inside = await mark.evaluate((el) => {
    const last = el.lastElementChild.getBoundingClientRect();
    const status = el.nextElementSibling.getBoundingClientRect();
    return last.right <= status.left + 0.5;
  });
  expect(`${where}: 표지와 상태가 겹치지 않는다`, inside, inside);
}

/** 테이블 데이터의 위 막대: 조건을 쓸 자리가 있고 옆의 글을 덮지 않는다. */
async function tableBar(page, where) {
  await page.locator("[data-row=connection][data-connection=main]").dblclick();
  for (const name of ["public", /테이블|Tables/, "invoices"]) {
    const row = page.locator("[data-tool-window=database] [role=treeitem]");
    await row.filter({ hasText: name }).first().dblclick();
    await page.waitForTimeout(300);
  }
  const bar = page.getByTestId("db-table-data-bar");
  await bar.waitFor();
  await page.waitForTimeout(300);
  const width = await page.getByTestId("db-table-data-where").evaluate((el) => el.clientWidth);
  expect(`${where}: 조건을 쓸 자리가 있다`, width >= 120, width);
  for (const at of [bar, bar.locator("label").first(), bar.locator("label").last()]) {
    const px = await at.evaluate(overlap);
    expect(`${where}: 막대의 글이 겹치지 않는다`, px < 1, px);
  }
}

/** 커밋 목록의 줄: 폴더가 길어도 파일 이름이 잘리지 않는다. 폴더가 먼저 줄어든다. */
async function commitNames(page, where) {
  await runAction(page, "toolWindow.commit");
  const row = page.locator(`[data-commit-path="${LONG_PATH}"]`);
  await row.waitFor();
  const cut = await row.getByText("InvoiceRepository.kt", { exact: true }).evaluate((el) => {
    // 1px 보다 적게 모자라도 말줄임표가 붙는데 scrollWidth 는 반올림한 값이라 보이지 않는다.
    const text = document.createRange();
    text.selectNodeContents(el);
    return text.getBoundingClientRect().width - el.getBoundingClientRect().width;
  });
  expect(`${where}: 커밋 목록의 파일 이름이 다 보인다`, cut < 0.01, cut);
}

const server = await serve(dir);
const browser = await playwright().webkit.launch({ headless: true });
for (const [language, result] of Object.entries(LANGUAGES))
  for (const width of [1440, 1100]) {
    const where = `${language} ${width}px`;
    const page = await openWindow(browser, server.url, "project", {
      width,
      height: 700,
      overrides: [
        { method: "i18n.get", result },
        { method: "git.status", result: CHANGED },
        ...dbAnswers(),
      ],
    });
    page.setDefaultTimeout(6000);
    try {
      await page.getByRole("treeitem", { name: /README\.md/ }).waitFor();
      await commitNames(page, where);
      await connectionRow(page, where);
      await tableBar(page, where);
    } catch (e) {
      problems.push(`${where}: ${String(e).split("\n").slice(0, 2).join(" ")}`);
    }
    await page.context().close();
  }
await browser.close();
server.close();
for (const p of problems) console.log(p);
console.log(`검사 ${checks}개, 어긋남 ${problems.length}`);
process.exit(problems.length ? 1 : 0);
