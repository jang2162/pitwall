// 흐름의 편집기(src/flow)를 실제 엔진에서 본다. 시험(happy-dom)은 배치를 하지 않아 보지 못하는 것들이다: 칸을 끄는 동안 그림이 튀지 않는가,
// 칸의 크기를 기억하는가, 단계 끌어 놓기 · 에디터의 글 끌기 · 탭 끌기가 서로의 일을 하지 않는가, 나눈 자리와 좁은 자리에서도 되는가.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/flow.mjs <지은 앱 폴더> [webkit|chromium] [그림 폴더]
//
// 앱을 짓는 법은 shoot.mjs 머리 주석. 어긋나면 그 줄을 찍고 종료 1.

import { join } from "node:path";

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { APPROVAL } from "./data.mjs";

const [dir, engine = "webkit", shots] = process.argv.slice(2);
if (!dir) throw new Error("지은 앱 폴더를 준다");

const FLOW = {
  schema: 1,
  name: "실패한 청구서 다시 만들기",
  steps: [
    { id: "failed", type: "query", name: "실패한 청구서", connection: "main", sql: "select 1" },
    { id: "render", type: "command", name: "PDF 만들기", needs: ["failed"], program: "uv" },
    { id: "check", type: "confirm", name: "결과 확인", needs: ["render"], message: "계속할까요?" },
  ],
};

/** 페이지 안의 가짜 Host. 글은 JSON 이다. 부른 고침과 옮긴 자리를 `__edits` · `__layouts` 에 남긴다. */
function install(flow) {
  let text = JSON.stringify(flow);
  window.__edits = [];
  window.__layouts = [];
  const summary = { description: null, problem: null, problemCode: null, problemLine: null };
  window.__answer = (method, p) => {
    switch (method) {
      case "flow.list": {
        const counts = { steps: flow.steps.length, writes: false, commands: true };
        return {
          trusted: true,
          flows: [
            { id: "reissue", name: flow.name, ...counts, ...summary },
            { id: "monthly", name: "월말 보고서", ...counts, ...summary },
          ],
          queries: [],
        };
      }
      case "flow.get":
        return { id: p.id, text, hash: "h", layout: null, problems: [] };
      case "flow.edit": {
        const model = JSON.parse(p.text);
        window.__edits.push(...p.edits);
        for (const e of p.edits) {
          if (e.op === "addStep") model.steps.push(e.step);
          if (e.op === "removeStep") model.steps = model.steps.filter((s) => s.id !== e.id);
        }
        return { text: JSON.stringify(model), model, problems: [], editable: true };
      }
      case "flow.save":
        text = p.text;
        return { hash: "h2" };
      case "flow.saveLayout":
        window.__layouts.push(p.places);
        return null;
      case "flow.plan":
        return { hash: "p", changes: [], writes: true, known: false, typeNames: [], problems: [] };
    }
  };
}

const problems = [];
let checks = 0;
const expect = (name, ok, got) => {
  checks++;
  if (!ok) problems.push(`${name}: ${JSON.stringify(got)}`);
};
const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;

const openFlow = async (page) => {
  await page.waitForTimeout(500);
  await runAction(page, "toolWindow.flow");
  await page.getByTestId("flow-list").getByRole("treeitem", { name: FLOW.name }).dblclick();
  await page.locator(".react-flow__node, [data-testid=flow-step-list]").first().waitFor();
  await page.waitForTimeout(700);
};
const openFile = async (page) => {
  const tree = page.getByRole("treeitem", { name: "src", exact: true });
  await page.waitForTimeout(500);
  // 보이면 액션이 접는다.
  if (!(await tree.isVisible())) await runAction(page, "toolWindow.project");
  await tree.dblclick();
  await page.getByRole("treeitem", { name: /App\.kt/ }).dblclick();
  await page.locator(".cm-content").first().waitFor();
  await page.waitForTimeout(400);
};
const center = async (locator) => {
  const b = await locator.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const drag = async (page, [x, y], [tx, ty], during) => {
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x + ((tx - x) * i) / 12, y + ((ty - y) * i) / 12);
    await page.waitForTimeout(16);
    await during?.(i);
  }
  await page.mouse.up();
  await page.waitForTimeout(400);
};
const node = (page, name) => page.locator(".react-flow__node", { hasText: name });
const palette = (page, name) =>
  page.getByRole("complementary", { name: "단계 추가" }).getByRole("button", { name, exact: true });
const handle = (page, name) => page.getByRole("separator", { name });
const tab = (page, name) => page.locator(".dv-tab", { hasText: name });
const count = (page, what) => page.evaluate((k) => window[k].length, what);
/** 그림 안에서 본 첫 노드의 자리와 배율. */
const view = (page) =>
  page.evaluate(() => {
    const root = document.querySelector(".react-flow").getBoundingClientRect();
    const n = document.querySelector(".react-flow__node").getBoundingClientRect();
    return { x: n.x - root.x, y: n.y - root.y, w: n.width, root: root.width };
  });
/** 탭을 그 요소의 오른쪽 끝에 놓아 나눈다. */
const splitRight = async (page, name, over) => {
  const b = await over.boundingBox();
  await drag(page, await center(tab(page, name)), [b.x + b.width - 12, b.y + b.height / 2]);
  await page.waitForTimeout(500);
};

/** 세 단계 깊이로 부르는 단계 200개. */
function longPlan() {
  const base = { writes: false, when: null, retry: 0, batch: null, params: [], expectRows: null };
  const step = (id, inside, stepKind, more = {}) => ({
    kind: "flowStep",
    id,
    name: id,
    stepKind,
    inside,
    command: null,
    message: null,
    show: [],
    ...base,
    ...more,
  });
  const ssh = {
    host: "files",
    address: "deploy@files.example.com:22",
    production: false,
    timeoutSecs: 60,
    script: 'cd /srv\n./publish.sh "$1"',
    args: ["a b"],
    env: [],
    secretLooking: false,
  };
  return Array.from({ length: 40 }, (_, i) => `a${i + 1}`).flatMap((a) => [
    step(a, [], "flow", { flow: "one" }),
    step("b", [a], "flow", { flow: "two" }),
    step("c", [a, "b"], "flow", { flow: "three" }),
    step("d", [a, "b", "c"], "ssh", { ssh }),
    step("e", [a, "b", "c"], "confirm", { message: "계속할까요?" }),
  ]);
}
/** 긴 승인 창: 단추는 늘 창 안에 있고, 끝까지 보기 전에는 허용할 수 없다. */
async function longApproval(page) {
  await page.waitForTimeout(400);
  const request = {
    ...APPROVAL,
    tool: "flow_run",
    tier: "dangerous",
    answers: ["deny", "once"],
    plan: {
      ...APPROVAL.plan,
      tier: "dangerous",
      changes: longPlan(),
    },
  };
  const took = await page.evaluate(async (r) => {
    const at = performance.now();
    window.__stream("mcp.approvals", {
      kind: "open",
      request: { ...r, expiresAt: Date.now() + 271_000 },
    });
    while (!document.querySelector('[data-testid="flow-plan-step"]'))
      await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return performance.now() - at;
  }, request);
  expect("긴 승인: 1초 안에 뜬다", took < 1000, took);
  await page.waitForTimeout(1300);
  const dialog = page.getByTestId("mcp-approval-dialog");
  expect("긴 승인: 단계 200개", (await dialog.getByTestId("flow-plan-step").count()) === 200, 0);
  const { width, height } = page.viewportSize();
  const once = dialog.locator('[data-answer="once"]');
  const inside = async () => {
    for (const which of ["deny", "once"]) {
      const b = await dialog.locator(`[data-answer="${which}"]`).boundingBox();
      const ok = b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height;
      expect(`긴 승인: ${which} 단추가 창 안에 있다`, ok, { b, width, height });
    }
  };
  await inside();
  expect("긴 승인: 끝까지 보기 전에는 허용할 수 없다", await once.isDisabled(), false);
  const more = dialog.getByTestId("read-on").getByRole("button");
  const last = dialog.getByTestId("flow-plan-step").last();
  let presses = 0;
  while ((await more.count()) > 0 && presses < 200) {
    await more.press("Enter");
    presses++;
    await page.waitForTimeout(20);
  }
  const [b, box] = [await last.boundingBox(), await dialog.boundingBox()];
  expect("긴 승인: 키보드로 끝까지 간다", presses > 5 && b.y + b.height <= box.y + box.height, {
    presses,
    b,
    box,
  });
  await page.waitForTimeout(1300);
  await inside();
  expect("긴 승인: 끝을 본 뒤에는 허용할 수 있다", await once.isEnabled(), false);
}

const SCENES = {
  long: longApproval,
  longNarrow: longApproval,
  // 양쪽 손잡이를 끄는 동안 그림의 자리와 배율이 그대로다. 크기는 탭을 오가도 남고, 두 번 누르면 처음으로 돌아간다.
  async panes(page) {
    await openFlow(page);
    for (const [name, by] of [
      ["단계 설정 너비", -70],
      ["단계 목록 너비", 40],
    ]) {
      const before = await view(page);
      const at = await center(handle(page, name));
      const seen = [];
      await drag(page, at, [at[0] + by, at[1]], async () => seen.push(await view(page)));
      expect(
        `${name}: 끄는 동안 그림이 튀지 않는다`,
        seen.every((v) => near(v.x, before.x) && near(v.y, before.y) && near(v.w, before.w)),
        { before, seen },
      );
      expect(
        `${name}: 끈 만큼 바뀐다`,
        near((await center(handle(page, name)))[0], at[0] + by, 3),
        {
          at,
          now: await center(handle(page, name)),
        },
      );
    }
    const [side] = await center(handle(page, "단계 설정 너비"));
    await openFile(page);
    await tab(page, FLOW.name).click();
    await page.locator(".react-flow__node").first().waitFor();
    await page.waitForTimeout(500);
    const [again] = await center(handle(page, "단계 설정 너비"));
    expect("탭을 오가도 크기가 남는다", near(again, side, 2), { side, again });
    await handle(page, "단계 설정 너비").dblclick();
    await page.waitForTimeout(300);
    const width = (await page.locator("[data-pane=side]").boundingBox()).width;
    expect("두 번 누르면 처음 크기", near(width, 292, 2), width);
    expect("칸을 끄는 것은 흐름을 고치지 않는다", (await count(page, "__edits")) === 0, "edits");
  },
  // 단계 목록 → 그림: 놓은 자리에 단계 하나. 노드 끌기: 자리만. 그림 밖에 놓으면 아무 일도 없다.
  async steps(page) {
    await openFlow(page);
    const graph = await page.locator(".react-flow").boundingBox();
    const first = await view(page);
    const drop = [graph.x + graph.width / 2, graph.y + graph.height - 90];
    await drag(page, await center(palette(page, "명령")), drop);
    expect(
      "단계 하나가 더해진다",
      (await count(page, "__edits")) === 1,
      await count(page, "__edits"),
    );
    const added = await page.locator(".react-flow__node").last().boundingBox();
    expect("놓은 자리에 선다", near(added.x, drop[0], 200) && near(added.y, drop[1], 80), {
      added,
      drop,
    });
    const others = page.locator(".react-flow__node");
    expect("나머지 단계는 제자리다", near((await view(page)).y, first.y, 2), {
      first,
      now: await view(page),
      all: await others.count(),
    });
    const layouts = await count(page, "__layouts");
    const from = await center(node(page, "PDF 만들기"));
    await drag(page, from, [from[0] + 50, from[1] + 20]);
    expect("노드 끌기는 자리만 저장한다", (await count(page, "__edits")) === 1, "edits");
    expect("자리를 한 번 저장한다", (await count(page, "__layouts")) === layouts + 1, {
      layouts,
      now: await count(page, "__layouts"),
    });
    await drag(page, await center(palette(page, "쿼리")), [graph.x + 60, 6]);
    expect("그림 밖에 놓으면 아무 일도 없다", (await count(page, "__edits")) === 1, "edits");
  },
  // 흐름의 탭을 에디터 옆으로 나눈 뒤: 세 가지 끌기가 서로의 일을 하지 않는다.
  async beside(page) {
    await openFile(page);
    await openFlow(page);
    await splitRight(page, FLOW.name, page.getByTestId("flow-document"));
    const editor = page.locator(".cm-content").first();
    expect("나누면 에디터와 그림이 함께 보인다", await editor.isVisible(), "no editor");
    expect("탭 끌기는 흐름을 고치지 않는다", (await count(page, "__edits")) === 0, "edits");
    const doc = page.getByTestId("flow-document");
    await doc.waitFor();
    const wide = (await doc.boundingBox()).width;
    if (wide < 560) {
      const s = await page.locator(".dv-sash:not(.disabled)").evaluateAll(
        (all, x) => {
          const near = all
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.height > 200)
            .sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
          return near && [near.x + near.width / 2, near.y + near.height / 2];
        },
        (await doc.boundingBox()).x,
      );
      await drag(page, s, [s[0] - (580 - wide), s[1]]);
    }
    await page.locator(".react-flow__node").first().waitFor();
    const text = () => editor.evaluate((e) => e.textContent);
    const before = await text();
    const graph = await page.locator(".react-flow").boundingBox();
    const into = [graph.x + graph.width / 2, graph.y + graph.height - 60];

    await drag(page, await center(palette(page, "확인")), await center(editor));
    expect("단계를 에디터에 놓으면 글도 흐름도 그대로다", (await text()) === before, "text");
    expect("단계를 에디터에 놓으면 더해지지 않는다", (await count(page, "__edits")) === 0, "edits");

    await page
      .locator(".cm-line")
      .first()
      .dblclick({ position: { x: 20, y: 8 } });
    const picked = await page.evaluate(() => {
      const r = getSelection().getRangeAt(0).getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2, r.width];
    });
    expect("글이 골라졌다", picked[2] > 0, picked);
    await drag(page, picked, into);
    expect("글을 그림에 놓으면 흐름이 그대로다", (await count(page, "__edits")) === 0, "edits");
    expect("글을 그림에 놓으면 에디터의 글이 남는다", (await text()) === before, "text");

    await drag(page, await center(palette(page, "명령")), into);
    expect("나눈 자리에서도 단계를 놓는다", (await count(page, "__edits")) === 1, "edits");

    // 단계 끌기는 dockview 의 놓을 자리를 띄우지 않는다.
    let overlay = 0;
    await drag(page, await center(palette(page, "쿼리")), [graph.x + 60, 6], async () => {
      overlay += await page.locator(".dv-drop-target-dropzone").count();
    });
    expect("단계 끌기에 탭의 놓을 자리가 뜨지 않는다", overlay === 0, overlay);

    // 탭을 도로 합친다. 저장하지 않은 편집은 남는다.
    await drag(page, await center(tab(page, FLOW.name)), await center(tab(page, "App.kt")));
    await page.waitForTimeout(400);
    expect("도로 합쳐도 편집이 남는다", (await count(page, "__edits")) === 1, "edits");
    expect("도로 합쳐도 저장하지 않음이다", await page.getByText("저장하지 않음").isVisible(), "-");
  },
  // 목록은 다른 트리와 같다: 한 번 누르면 고르기만 하고, 화살표로 옮기고, Enter 로 연다. 줄의 단추는 흐름을 열지 않는다.
  async list(page) {
    await page.waitForTimeout(500);
    await runAction(page, "toolWindow.flow");
    const tree = page.getByRole("tree", { name: "흐름", exact: true });
    const rows = tree.getByRole("treeitem");
    const chosen = () => tree.locator("[aria-selected=true]").count();
    const documents = () => page.getByTestId("flow-document").count();
    await rows.first().click();
    expect("한 번 누르면 고르기만 한다", (await chosen()) === 1 && (await documents()) === 0, "-");
    await tree.press("ArrowDown");
    const lead = await tree.getAttribute("aria-activedescendant");
    expect("화살표로 다음 줄", lead === (await rows.nth(1).getAttribute("id")), lead);
    await tree.press("Shift+ArrowUp");
    expect("⇧ 로 늘린다", (await chosen()) === 2, await chosen());
    await tree.press("Backspace");
    const ask = page.getByTestId("flow-remove");
    await ask.waitFor();
    expect("고른 둘을 묻는다", (await ask.innerText()).includes("흐름 2개를 삭제할까요?"), "-");
    if (shots) await page.screenshot({ path: join(shots, "flow-list-remove.png") });
    await page.keyboard.press("Escape");
    await ask.waitFor({ state: "detached" });
    expect(
      "묻기를 닫으면 트리로 돌아온다",
      await tree.evaluate((e) => e.contains(document.activeElement)),
      "-",
    );
    await rows.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "삭제" }).waitFor();
    if (shots) await page.screenshot({ path: join(shots, "flow-list-menu.png") });
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });
    await rows.first().click();
    await tree.press("Enter");
    await page.getByTestId("flow-document").waitFor();
    expect("Enter 로 연다", (await documents()) === 1, "-");
  },
  // 새 창으로 옮긴 흐름: 그 창에서 단계를 놓고 옮기고 지우고, 메뉴와 확인 창이 거기 뜨고, 잠금은 그 창을 본다.
  async window(page) {
    await openFlow(page);
    const popup = page.waitForEvent("popup");
    await page
      .locator("[data-editor-tab-header]", { hasText: FLOW.name })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "새 창으로 이동" }).click();
    const win = await popup;
    win.setDefaultTimeout(8000);
    await win.setViewportSize({ width: 1200, height: 760 });
    await win.locator(".react-flow__node").first().waitFor();
    await win.waitForTimeout(700);
    const edits = () => page.evaluate(() => window.__edits);
    expect("본 창에는 없다", (await page.getByTestId("flow-document").count()) === 0, "-");
    expect(
      "그림의 스타일이 따라온다",
      (await win.locator(".react-flow__pane").evaluate((e) => getComputedStyle(e).position)) ===
        "absolute",
      "-",
    );
    if (shots) await win.screenshot({ path: join(shots, "flow-window-plain.png") });
    const graph = await win.locator(".react-flow").boundingBox();
    const into = [graph.x + graph.width / 2, graph.y + graph.height - 90];
    await drag(win, await center(palette(win, "명령")), into);
    expect("단계를 놓는다", (await edits()).length === 1, await edits());
    const layouts = await count(page, "__layouts");
    const from = await center(node(win, "PDF 만들기"));
    await drag(win, from, [from[0] + 60, from[1] + 10]);
    await win.waitForTimeout(500);
    expect("단계를 옮긴다", (await count(page, "__layouts")) > layouts, layouts);
    // 본 창에서 누른 ⌫ 는 새 창의 단계를 지우지 않는다.
    await node(win, "결과 확인").click();
    const before = (await edits()).length;
    await page.evaluate(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", bubbles: true }),
      ),
    );
    await win.waitForTimeout(300);
    expect("다른 창의 ⌫ 는 지우지 않는다", (await edits()).length === before, await edits());
    await win.keyboard.press("Backspace");
    await win.waitForTimeout(500);
    expect(
      "그 창의 ⌫ 로 지운다",
      (await edits()).some((e) => e.op === "removeStep" && e.id === "check"),
      await edits(),
    );
    await win.keyboard.press("Meta+z");
    await node(win, "결과 확인").waitFor();
    // 양식의 글이 그 창에서 들어간다.
    await node(win, "실패한 청구서").click();
    const sql = win.getByTestId("flow-form").locator("textarea").first();
    await sql.click();
    await win.keyboard.press("End");
    await win.keyboard.type(" -- 가");
    await win.waitForTimeout(400);
    expect("양식에 친다", (await sql.inputValue()).endsWith(" -- 가"), await sql.inputValue());
    if (shots) await win.screenshot({ path: join(shots, "flow-window-form.png") });
    // 저장한 뒤 실행 확인 창.
    await win.getByTestId("flow-save").click();
    await win.waitForTimeout(400);
    await win.getByRole("button", { name: "실행…" }).click();
    const confirm = win.getByTestId("flow-run-confirm");
    await confirm.waitFor();
    expect(
      "확인 창이 그 창에 뜬다",
      (await page.getByTestId("flow-run-confirm").count()) === 0,
      "-",
    );
    const run = confirm.locator("[data-answer=run]");
    expect("뜬 순간에는 잠겨 있다", await run.isDisabled(), "-");
    await win.waitForTimeout(1400);
    expect("그 창이 앞이면 풀린다", await run.isEnabled(), "-");
    if (shots) await win.screenshot({ path: join(shots, "flow-window-confirm.png") });
    await win.evaluate(() => window.dispatchEvent(new Event("blur")));
    await win.waitForTimeout(100);
    expect("그 창이 뒤로 가면 잠긴다", await run.isDisabled(), "-");
    await win.keyboard.press("Escape");
    await confirm.waitFor({ state: "detached" });
    // 목록에서 같은 흐름을 열면 탭이 늘지 않고 그 창이 앞으로 온다.
    await page.getByTestId("flow-list").getByRole("treeitem", { name: FLOW.name }).dblclick();
    await page.waitForTimeout(400);
    expect("다시 열어도 하나다", (await page.getByTestId("flow-document").count()) === 0, "-");
    // 창을 닫으면 편집과 함께 돌아온다.
    await win.close({ runBeforeUnload: true });
    await page.getByTestId("flow-document").waitFor();
    expect(
      "닫으면 본 창으로 돌아온다",
      (await page.getByTestId("flow-document").count()) === 1,
      "-",
    );
  },
  // 좁은 자리: 그림 대신 단계 목록이고, 넘쳐서 잘리지 않는다.
  async narrow(page) {
    await openFlow(page);
    await page.getByTestId("flow-step-list").waitFor();
    expect("그림이 없다", (await page.locator(".react-flow").count()) === 0, "graph");
    const over = await page
      .getByTestId("flow-document")
      .evaluate((e) => e.scrollWidth - e.clientWidth);
    expect("옆으로 넘치지 않는다", over <= 0, over);
    await page.getByRole("button", { name: "명령", exact: true }).first().click();
    await page.waitForTimeout(300);
    expect("눌러서 더한다", (await count(page, "__edits")) === 1, "edits");
  },
  // 큰 화면(전체 화면의 크기)에서 칸이 자리를 채운다. 레일의 단추는 화면 크기 둘에서 이웃과 같은 크기다.
  async large(page) {
    await openFlow(page);
    const box = await page.locator("[data-split=row]").last().boundingBox();
    const panes = await page
      .locator("[data-split=row]")
      .last()
      .locator(":scope > [data-pane]")
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().width));
    const sum = panes.reduce((a, b) => a + b, 0) + 2;
    expect("세 칸이 자리를 채운다", panes.length === 3 && near(sum, box.width, 2), { panes, box });
    for (const [density, size] of [
      ["comfortable", 32],
      ["compact", 24],
    ]) {
      await page.evaluate((d) => (document.documentElement.dataset.density = d), density);
      const [mine, next] = await Promise.all(
        ["flow", "database"].map((id) =>
          page.locator(`[data-tool-window-button=${id}]`).boundingBox(),
        ),
      );
      expect(
        `레일의 단추 크기(${density})`,
        near(mine.height, size, 1) && mine.width === next.width && mine.x === next.x,
        { mine, next },
      );
    }
  },
};
const SIZES = {
  narrow: [700, 860],
  longNarrow: [620, 480],
  large: [2560, 1440],
  beside: [1920, 1000],
};

const server = await serve(dir);
const browser = await playwright()[engine].launch({ headless: true });
await Promise.all(
  Object.entries(SCENES).map(async ([name, run]) => {
    const [width, height] = SIZES[name] ?? [1500, 900];
    const wrapped = {
      newContext: async (o) => {
        const context = await browser.newContext(o);
        await context.addInitScript(install, FLOW);
        return context;
      },
    };
    const page = await openWindow(wrapped, server.url, "project", { width, height });
    page.setDefaultTimeout(8000);
    try {
      await run(page);
    } catch (e) {
      problems.push(`${name}: ${String(e).split("\n").slice(0, 6).join(" ")}`);
    }
    for (const p of page.problems) problems.push(`${name}: 콘솔 오류 ${p.slice(0, 200)}`);
    if (shots) await page.screenshot({ path: join(shots, `flow-${name}.png`) });
    await page.context().close();
  }),
);
await browser.close();
server.close();
for (const p of problems) console.log(p);
console.log(`${engine}: 본 것 ${checks}개, 어긋남 ${problems.length}`);
process.exit(problems.length || !checks ? 1 : 0);
