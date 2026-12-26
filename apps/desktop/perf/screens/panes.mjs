// 나눈 칸(src/ui/split.tsx)의 내용이 칸보다 커지지 않는지 본다. 커지면 안의 스크롤이 생기지 않고 넘친 줄이 잘린다 — happy-dom 은 배치를
// 하지 않아 시험이 보지 못한다. 칸의 직접 자식을 재고, 긴 diff 를 휠로 굴리고 손잡이를 끌어 본다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/panes.mjs <지은 앱 폴더>
//
// 앱을 짓는 법은 shoot.mjs 머리 주석. 어긋나면 그 칸을 찍고 종료 1.

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { ROOT } from "./data.mjs";
import { gitAnswers } from "./git-data.mjs";
import { SCENES } from "./scenes.mjs";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("지은 앱 폴더를 준다");

const LINES = 2000;
const line = (n) => `val rate${n} = table[${n}]`;
const before = Array.from({ length: LINES }, (_, n) => line(n));
const after = before.map((text, n) => (n % 10 === 5 ? text.replace("table", "rates") : text));
/** 열 줄마다 한 줄이 바뀐 긴 파일. 접히는 구간이 거의 없다. */
const hunk = {
  oldStart: 1,
  oldLines: LINES,
  newStart: 1,
  newLines: LINES,
  header: "",
  lines: before.flatMap((text, n) => {
    const at = { oldLine: n + 1, newLine: n + 1, noNewline: false };
    if (text === after[n]) return [{ kind: "context", text, ...at }];
    return [
      { kind: "removed", text, ...at, newLine: null },
      { kind: "added", text: after[n], ...at, oldLine: null },
    ];
  }),
};
const blob = (lines) => ({
  id: "b".repeat(40),
  mode: "100644",
  size: 1,
  tooLarge: false,
  offset: 0,
  eof: true,
  content: { kind: "text", text: `${lines.join("\n")}\n` },
  judgment: { binary: false, highlight: false },
});
const git = gitAnswers();
const commit = git.find((a) => a.method === "git.show").result;
const diffAnswers = [
  {
    method: "git.diff",
    result: {
      workTree: ROOT,
      oldCommit: commit.parents[0],
      newCommit: commit.commit,
      files: [
        {
          status: "modified",
          path: "src/TaxRules.kt",
          oldPath: null,
          oldMode: "100644",
          newMode: "100644",
          oldId: null,
          newId: null,
          binary: false,
          tooLarge: false,
          hunksOmitted: false,
          generated: false,
          submodule: null,
          added: LINES / 10,
          removed: LINES / 10,
          hunks: [hunk],
          error: null,
        },
      ],
    },
  },
  { method: "git.blob", when: { rev: commit.parents[0] }, result: blob(before) },
  { method: "git.blob", result: blob(after) },
  ...git,
];

/** 칸보다 큰 직접 자식. */
const tooBig = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-pane]")].flatMap((pane) =>
      [...pane.children]
        .filter(
          (el) => el.offsetHeight > pane.clientHeight + 1 || el.offsetWidth > pane.clientWidth + 1,
        )
        .map(
          (el) =>
            `${pane.dataset.pane}: ${el.offsetWidth}x${el.offsetHeight} in ${pane.clientWidth}x${pane.clientHeight}`,
        ),
    ),
  );

async function longDiff(page) {
  await page.getByRole("treeitem", { name: /README\.md/ }).waitFor();
  await runAction(page, "toolWindow.git");
  await page.waitForTimeout(800);
  // 커밋 목록은 canvas 다. 첫 줄을 누른다.
  await page.getByTestId("git-log-list").click({ position: { x: 200, y: 10 } });
  await page.locator("[data-tool-window=git]").getByText("TaxRules.kt").first().dblclick();
  const view = page.locator(".cm-mergeView");
  await view.waitFor();
  await page.waitForTimeout(500);
  await view.hover({ position: { x: 200, y: 100 } });
  await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(300);
  const top = await view.evaluate((el) => el.scrollTop);
  const found = top > 1000 ? [] : [`the diff scrolled ${top}px after a wheel of 3000px`];
  const box = await page.locator(".pw-document-divider").boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 60, y, { steps: 4 });
  await page.mouse.up();
  const moved = (await page.locator(".pw-document-divider").boundingBox()).x - box.x;
  if (moved !== -60) found.push(`the divider moved ${moved}px, not -60`);
  return found;
}

const server = await serve(dir);
const browser = await playwright().webkit.launch({ headless: true });
const problems = [];
let panes = 0;
const check = async (name, scene, extra) => {
  const page = await openWindow(browser, server.url, scene.kind, {
    height: 900,
    overrides: scene.overrides,
    data: scene.data,
  });
  page.setDefaultTimeout(8000);
  try {
    const found = (await scene.open(page)) ?? [];
    await page.waitForTimeout(400);
    panes += await page.locator("[data-pane]").count();
    for (const p of [...(extra ? found : []), ...(await tooBig(page))])
      problems.push(`${name}: ${p}`);
  } catch (e) {
    problems.push(`${name}: ${String(e).split("\n").slice(0, 8).join(" ")}`);
  }
  await page.context().close();
};
const WITH_PANES = [
  "tw-commit-filled",
  "tw-commit-rebase",
  "tw-database",
  "tw-run-tabs",
  "tw-debug-stopped",
  "git-log",
  "git-history",
  "db-console",
  "popup-find-in-files",
];
await Promise.all([
  check("long-diff", { kind: "project", overrides: diffAnswers, open: longDiff }, true),
  ...WITH_PANES.map((name) => check(name, SCENES[name])),
]);
await browser.close();
server.close();
for (const p of problems) console.log(p);
console.log(`칸 ${panes}개, 어긋남 ${problems.length}`);
process.exit(problems.length || !panes ? 1 : 0);
