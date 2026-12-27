// 새 창으로 옮겼던 에디터 탭이 그 안에서, 또 본 창으로 돌아온 뒤에도 눌리는지 본다(src/layout/tab-windows.ts). 창이 사라지면 브라우저가 그 문서에 든 요소의 사건 듣기를
// 모두 떼므로, 글쓰기만 보면 놓친다 — 탭의 종류마다 단추 하나와 우클릭 메뉴를 실제로 누른다. 창이 사라지는 세 길을 저마다 세 번 되풀이한다.
//
//   node apps/desktop/perf/screens/tab-window-back.mjs <지은 앱 폴더> [--engine webkit|chromium] [--only <종류>]

import { parseArgs } from "node:util";

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { APPROVAL, ROOT } from "./data.mjs";
import { dbAnswers } from "./db-data.mjs";
import { FLOW, installFlow } from "./flow-data.mjs";
import { gitAnswers } from "./git-data.mjs";
import { SCENES } from "./scenes.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { engine: { type: "string", default: "webkit" }, only: { type: "string" } },
});
const [dir] = positionals;
if (!dir) throw new Error("지은 앱 폴더를 준다");

const failures = [];
let checks = 0;
const expect = (what, actual, wanted) => {
  checks += 1;
  if (JSON.stringify(actual) !== JSON.stringify(wanted))
    failures.push(`${what}\n  got  ${JSON.stringify(actual)}\n  want ${JSON.stringify(wanted)}`);
};

/** 어디에서 본 것인지를 앞에 붙인다. */
const says = (where) => (what, actual, wanted) => expect(`${where}: ${what}`, actual, wanted);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** 창이 사라지는 길. */
const WAYS = {
  // 닫기 단추: 앱이 창을 두고 페이지에 알린다.
  asked: async (page, win, turn) => {
    await page.evaluate((n) => window.__native("tab-window://closing", `popout-${n}`), turn);
    await win.waitForEvent("close");
  },
  // 앱이 알리지 못하고 닫힌다.
  closed: (_page, win) => win.close(),
  // 떠나는 사건도 오지 않는다.
  vanished: (_page, win) => win.close(),
};

const press = (page, selector) => page.locator(selector).first().click();
const attribute = (page, selector, name) => page.locator(selector).first().getAttribute(name);

/** 콘솔 글은 파일이다. 쓴 것을 읽을 때 돌려준다. */
function keepConsole() {
  let text = null;
  window.__answer = (method, params) => {
    if (method === "project.console.write") {
      text = params.text;
      return null;
    }
    return method === "project.console.read" ? { text } : undefined;
  };
}

/** 결과 그리드의 `name` 칸, 위에서 `row` 번째 줄의 가운데. 그리드는 캔버스라 자리로 누른다. */
async function cell(page, within, row) {
  const grid = page.locator(`[data-testid=${within}] [data-testid=db-result-grid]`);
  const box = await grid.boundingBox();
  return [box.x + 150, box.y + 29 + 24 * row + 12];
}
/** 앞의 누르기와 이어진 두 번 누르기로 세지 않게 쉬었다 누른다. 그리드는 포인터가 지난 칸을 누른 것으로 본다. */
async function chooseCell(page, [x, y], options) {
  await page.waitForTimeout(600);
  await page.mouse.move(x + 8, y + 2);
  await page.mouse.move(x, y, { steps: 3 });
  await page.waitForTimeout(60);
  await page.mouse.click(x, y, options);
  await page.waitForTimeout(60);
}
async function gridButton(page, within, expect) {
  const button = page.locator(`[data-testid=${within}] [data-testid=db-grid-detail-toggle]`);
  for (const pressed of ["true", "false"]) {
    await button.click();
    expect("the button of the grid", await button.getAttribute("aria-pressed"), pressed);
  }
}
async function gridMenu(page, at, expect) {
  await chooseCell(page, at, { button: "right" });
  const item = page.locator("[role=menuitem]").first();
  const opened = await item.waitFor({ timeout: 2000 }).then(
    () => true,
    () => false,
  );
  expect("the menu of the grid", opened, true);
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "detached" });
}

/** 종류마다: 여는 길, 탭의 이름, 화면이 다 뜬 표지, 돌아온 뒤 단추 하나를 눌러 본 것. */
const KINDS = {
  file: {
    open: SCENES["project-main"].open,
    title: "App.kt",
    ready: ".cm-content",
    async use(page, turn, expect) {
      const text = () => page.locator(".cm-content").first().innerText();
      await page.locator(".cm-line").nth(2).click();
      await page.keyboard.type(`typed${turn}`);
      expect(`typing`, (await text()).includes(`typed${turn}`), true);
      const lines = await count(page, ".cm-line");
      await page.keyboard.press("Enter");
      expect(`Enter`, (await count(page, ".cm-line")) - lines, 1);
      // 되돌리기 기록은 창을 오가도 이어진다.
      await page.keyboard.press("Meta+z");
      await page.keyboard.press("Meta+z");
      expect(`undo`, (await text()).includes(`typed${turn}`), false);
    },
  },
  banner: {
    overrides: [
      {
        method: "lsp.status.document",
        result: {
          language: "kotlin",
          servers: ["kotlin-lsp"],
          instances: [
            {
              server: "kotlin-lsp",
              root: ROOT,
              state: { kind: "notInstalled", mason: "kotlin-lsp" },
              progress: null,
            },
          ],
        },
      },
      {
        method: "lsp.servers.list",
        result: {
          servers: [
            {
              id: "kotlin-lsp",
              extension: "dev.pitwall.kotlin",
              languages: ["Kotlin"],
              mason: "kotlin-lsp",
              command: "kotlin-lsp",
              args: [],
              env: {},
              rootMarkers: [],
              requires: [],
              disabledFeatures: [],
              enabled: true,
              settings: {},
              initializationOptions: {},
              resolution: { kind: "notFound", tried: [] },
              installPrompt: true,
            },
          ],
          trusted: true,
          problem: null,
          warnings: [],
        },
      },
      {
        method: "lang.detect",
        result: { files: [{ path: `${ROOT}/src/App.kt`, language: "Kotlin" }] },
      },
    ],
    open: SCENES["project-main"].open,
    title: "App.kt",
    ready: "[data-testid=lsp-banner]",
    async use(page, _turn, expect) {
      // 새 창에는 제 스크립트가 없다 — 앱에 부른 것은 연 페이지에 적힌다.
      const asked = () => page.evaluate(() => (window.opener ?? window).__calls.length);
      const before = await asked();
      await press(page, "[data-testid=lsp-banner] button[data-action=settings]");
      await page.waitForTimeout(200);
      expect("its button", (await asked()) > before, true);
    },
  },
  git: {
    overrides: gitAnswers(),
    async open(page) {
      await SCENES["git-history"].open(page);
      await page.locator("[data-git-history-row]").first().dblclick();
      await page.locator("[data-keymap-context=gitDocument]").waitFor();
    },
    ready: "[data-keymap-context=gitDocument]",
    async use(page, _turn, expect) {
      // 보기를 바꾼다. 고른 단추를 다시 누르면 눌렸는지 알 수 없다.
      const radio = (checked) =>
        `[data-keymap-context=gitDocument] [role=radio][aria-checked=${checked}]`;
      const other = page.locator(radio(false)).first();
      const name = await other.innerText();
      await other.click();
      await page.waitForTimeout(250);
      const chosen = await page.locator(radio(true)).allInnerTexts();
      expect("the other view", chosen.includes(name), true);
    },
  },
  console: {
    install: (page) => page.addInitScript(keepConsole),
    open: SCENES["db-console"].open,
    ready: "[data-testid=db-console-bar]",
    async use(page, turn, expect) {
      const editor = page.locator("[data-testid=db-console] .cm-content");
      if (turn > 1) expect("what was typed", await editor.innerText(), "select 1");
      else {
        await editor.click();
        await page.keyboard.type("select 1");
      }
      await press(page, "[data-testid=db-console-save-query]");
      await page.waitForTimeout(250);
      expect("its button", await count(page, "[role=dialog]"), 1);
      await page.keyboard.press("Escape");
      await page.locator("[role=dialog]").waitFor({ state: "detached" });
    },
  },
  table: {
    overrides: dbAnswers(),
    async open(page) {
      await SCENES["tw-database"].open(page);
      await page.getByText("billing (개발)").dblclick();
      for (const name of ["public", "테이블", "invoices"])
        await page
          .locator("[data-tool-window=database] [role=treeitem]", { hasText: name })
          .first()
          .dblclick();
      await page.locator("[data-testid=db-result-grid] canvas").first().waitFor();
    },
    ready: "[data-testid=db-table-data] [data-testid=db-result-grid] canvas",
    async use(page, turn, expect) {
      const pending = page.locator("[data-testid=db-table-data-pending]");
      const told = async () => ((await pending.count()) ? await pending.innerText() : "");
      // 제출하지 않은 고침은 창을 오가도 남는다.
      if (turn > 1) expect("what was not submitted", /\d+/.exec(await told())?.[0], `${turn - 1}`);
      // 칸을 골라 Enter 로 고친다. 줄마다 하나씩.
      const at = await cell(page, "db-table-data", turn - 1);
      await chooseCell(page, at);
      await page.keyboard.press("Enter");
      await page.locator("[data-testid=db-table-data-inline-editor] input").fill(`edited ${turn}`);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      expect("a cell is edited", /\d+/.exec(await told())?.[0], `${turn}`);
      await gridMenu(page, at, expect);
      await gridButton(page, "db-table-data", expect);
    },
  },
  results: {
    overrides: dbAnswers(),
    install: (page) => page.addInitScript(keepConsole),
    async open(page) {
      await SCENES["db-console"].open(page);
      await page.locator("[data-testid=db-console] .cm-content").click();
      await page.keyboard.type("select 1");
      await press(page, "[data-testid=db-console-connect]");
      await page.locator("[data-testid=db-console-run]:not([disabled])").click();
      await page.locator("[data-testid=db-console-results] canvas").first().waitFor();
    },
    ready: "[data-testid=db-console-results] [data-testid=db-result-grid] canvas",
    async use(page, turn, expect) {
      const at = await cell(page, "db-console-results", turn - 1);
      await chooseCell(page, at);
      await gridMenu(page, at, expect);
      await gridButton(page, "db-console-results", expect);
    },
  },
  image: {
    overrides: [
      {
        method: "fs.stat",
        when: { path: `${ROOT}/logo.png` },
        result: {
          path: `${ROOT}/logo.png`,
          kind: "file",
          target: null,
          size: PNG.length,
          mtimeMs: 0,
          readonly: false,
          sizeClass: "editable",
        },
      },
      {
        method: "fs.read",
        when: { path: `${ROOT}/logo.png` },
        result: {
          path: `${ROOT}/logo.png`,
          size: PNG.length,
          mtimeMs: 0,
          offset: 0,
          eof: true,
          version: "v1",
          content: { kind: "base64", data: PNG.toString("base64") },
          judgment: {
            binary: true,
            encoding: null,
            lossy: false,
            bom: null,
            lineEnding: null,
            longLines: false,
            sizeClass: "editable",
            editable: false,
            highlight: false,
          },
        },
      },
    ],
    open: (page) => openPath(page, `${ROOT}/logo.png`, "[data-testid=image-viewer]"),
    ready: "[data-testid=image-viewer]",
    async use(page, _turn, expect) {
      for (const mode of ["actual", "fit"]) {
        await press(page, `[data-testid=image-viewer] [data-mode=${mode}]`);
        const at = `[data-testid=image-viewer] [data-mode=${mode}]`;
        expect(`${mode}`, await attribute(page, at, "aria-pressed"), "true");
      }
    },
  },
  flow: {
    install: (page) => page.addInitScript(installFlow, FLOW),
    async open(page) {
      await page.waitForTimeout(500);
      await runAction(page, "toolWindow.flow");
      const row = page.getByTestId("flow-list").getByRole("treeitem", { name: FLOW.name });
      await row.dblclick();
      await page.locator(".react-flow__node, [data-testid=flow-step-list]").first().waitFor();
    },
    title: FLOW.name,
    ready: ".react-flow__node",
    async use(page, turn, expect) {
      const step = page.locator(".react-flow__node", { hasText: "PDF 만들기" });
      await step.click();
      await page.waitForTimeout(200);
      expect(
        "flow: a step is chosen",
        (await step.getAttribute("class")).includes("selected"),
        true,
      );
      const at = await step.boundingBox();
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      // 갔다 왔다 한다. 한쪽으로만 끌면 창 밖으로 나간다.
      const by = turn % 2 ? 1 : -1;
      await page.mouse.move(x + 20 * by, y + 15 * by, { steps: 4 });
      await page.mouse.move(x + 60 * by, y + 40 * by, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      const to = await step.boundingBox();
      expect("a step is dragged", Math.abs(to.x - at.x - 60 * by) < 12, true);
    },
  },
};

const count = (page, selector) => page.locator(selector).count();
async function toOwnWindow(page, tab) {
  await tab.click({ button: "right" });
  const [win] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("menuitem", { name: "새 창으로 이동" }).click(),
  ]);
  return win;
}
async function menuOpens(page, what) {
  await page.waitForTimeout(300);
  expect(what, (await count(page, "[role=menuitem]")) > 0, true);
  await page.keyboard.press("Escape");
  await page.locator("[role=menuitem]").first().waitFor({ state: "detached" });
}
async function openPath(page, file, ready) {
  await page.getByRole("treeitem", { name: /README\.md/ }).waitFor();
  await page.evaluate((path) => {
    window.__opens = [{ file: path }];
    window.__native("project://open", null);
  }, file);
  await page.locator(ready).waitFor();
}

/** 새 창이 떠나는 사건을 앱에 주지 않는다. */
function silentLeave() {
  if (!location.pathname.endsWith("tab-window.html")) return;
  for (const type of ["beforeunload", "pagehide", "unload"])
    addEventListener(type, (e) => e.stopImmediatePropagation(), true);
}

const server = await serve(dir);
const browser = await playwright()[values.engine].launch({ headless: true });

async function run(name, kind, way) {
  const label = `${name}, ${way}`;
  const page = await openWindow(browser, server.url, "project", {
    overrides: kind.overrides ?? [],
  });
  try {
    page.setDefaultTimeout(6000);
    const context = page.context();
    if (way === "vanished") await context.addInitScript(silentLeave);
    if (kind.install) {
      await kind.install(page);
      await page.reload();
    }
    await kind.open(page);
    const tab = () => {
      const tabs = page.locator("[data-editor-tab-header]");
      return kind.title ? tabs.filter({ hasText: kind.title }).first() : tabs.last();
    };
    // 옮기기 전. 검사가 고른 단추가 맞는지를 여기서 안다.
    await page.locator(kind.ready).first().waitFor();
    await kind.use(page, 1, says(`${label}, never moved`));
    await tab().click({ button: "right" });
    await menuOpens(page, `${label}, never moved: the menu of the tab`);
    for (let turn = 1; turn <= 3; turn++) {
      const win = await toOwnWindow(page, tab());
      await win.locator(kind.ready).first().waitFor();
      await win.waitForTimeout(300);
      // 새 창 안에서도 눌린다. 고친 것은 창이 사라진 뒤에도 이어진다.
      await kind.use(win, turn * 2, says(`${label}, turn ${turn}, in the window`));
      await WAYS[way](page, win, turn);
      await page.locator(kind.ready).first().waitFor();
      await page.waitForTimeout(way === "asked" ? 200 : 800);
      await kind.use(page, turn * 2 + 1, says(`${label}, turn ${turn}`));
      await tab().click({ button: "right" });
      await menuOpens(page, `${label}, turn ${turn}: the menu of the tab`);
    }
    // 크기 관찰을 다음 그림으로 미뤘다는 안내는 오류가 아니다.
    const problems = page.problems.filter((p) => !p.startsWith("ResizeObserver loop"));
    expect(`${label}: no errors`, problems, []);
  } catch (error) {
    failures.push(`${label}: ${String(error).split("\n").slice(0, 3).join(" | ")}`);
  }
  await page.context().close();
}

/** 요청 둘이 뜬 새 창이 사라진다. 본 창에 잠긴 채 다시 뜨고, 허용을 빠르게 두 번 눌러도 앞의 요청에 한 번만 답한다. */
async function approvals(way) {
  const page = await openWindow(browser, server.url, "project");
  try {
    page.setDefaultTimeout(6000);
    if (way === "vanished") await page.context().addInitScript(silentLeave);
    await SCENES["project-main"].open(page);
    const win = await toOwnWindow(page, page.locator("[data-editor-tab-header]").first());
    await win.locator(".cm-line").nth(2).click();
    for (const id of [71, 72])
      await page.evaluate(
        ([request]) => window.__stream("mcp.approvals", { kind: "open", request }),
        [{ ...APPROVAL, id, expiresAt: await page.evaluate(() => Date.now() + 300_000) }],
      );
    await win.getByTestId("mcp-approval-dialog").waitFor();
    await win.waitForTimeout(1300);
    await WAYS[way](page, win, 1);
    const once = page.locator("[data-answer=once]");
    await once.waitFor();
    const answers = () =>
      page.evaluate(() =>
        window.__calls
          .filter((c) => c.method === "mcp.approval.answer")
          .map((c) => [c.params.id, c.params.answer]),
      );
    await once.click({ force: true });
    expect(`approval, ${way}: locked again`, await answers(), []);
    await page.locator("[data-answer=once]:not([disabled])").waitFor();
    const at = await once.boundingBox();
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2, { clickCount: 2, delay: 40 });
    await page.waitForTimeout(400);
    expect(`approval, ${way}: only the first, once`, await answers(), [[71, "once"]]);
    await page.waitForTimeout(1200);
    await page.locator("[data-answer=deny]").click();
    await page.waitForTimeout(200);
    expect(`approval, ${way}: then the other`, await answers(), [
      [71, "once"],
      [72, "deny"],
    ]);
  } catch (error) {
    failures.push(`approval, ${way}: ${String(error).split("\n").slice(0, 3).join(" | ")}`);
  }
  await page.context().close();
}

const jobs = Object.entries(KINDS)
  .filter(([name]) => !values.only || name === values.only)
  .flatMap(([name, kind]) => Object.keys(WAYS).map((way) => () => run(name, kind, way)));
if (!values.only || values.only === "approval")
  jobs.push(...Object.keys(WAYS).map((way) => () => approvals(way)));
const workers = Array.from({ length: 4 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job();
});
await Promise.all(workers);
await browser.close();
server.close();
for (const f of failures) console.error(`FAIL ${f}`);
console.log(`${values.engine}: ${checks} checks, ${failures.length} failures`);
process.exit(failures.length > 0 || checks === 0 ? 1 : 0);
