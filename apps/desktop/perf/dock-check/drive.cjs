// 뼈대 검사 페이지(dock-check.tsx)를 헤드리스 WebKit 에서 마우스 · 키보드로 조작하고 판정한다. 입력은 Playwright 가 페이지에 넣는다 —
// OS 에 보내지 않아 화면 잠금 · 앞 창과 상관없다. 어느 playwright 로 열지 그 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/dock-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> [webkit 실행 파일]
//
// 장면마다 새 창(1280×800)에서 조작하고, 조작마다 뼈대(그룹 여섯 · 하단 전체 너비 · 자리 그룹에 자리 패널만)와 칸 크기를 본다.
// 어긋난 줄을 찍고, 하나라도 있으면 종료 1.
const [url, pwPath, exe] = process.argv.slice(2);
const pw = require(pwPath);

const DEFAULT = { left: 260, right: 260, bottom: 200 };
const failures = [];
let checks = 0;

/** 페이지 안에서 돈다: 칸 크기(그려진 상자에서 잰다)와 뼈대의 꼴. */
function read() {
  const { api, dockSizes, openToolWindows } = window.dock;
  const box = (id) => {
    const g = api.getGroup(id);
    const el = api.groups.find((x) => x.id === id)?.element;
    if (!g || !el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, visible: g.api.isVisible };
  };
  const side = (s) => {
    const cells = [box(`dock-${s}Top`), box(`dock-${s}Bottom`)].filter((b) => b && b.w * b.h > 0);
    return cells.length > 0 ? cells[0].w : 0;
  };
  const area = box("editor-area");
  const bottom = box("dock-bottom");
  const skeleton = ["leftTop", "leftBottom", "rightTop", "rightBottom", "bottom"].map(
    (d) => `dock-${d}`,
  );
  const editors = api.groups.filter(
    (g) => g.api.location.type === "grid" && g.id !== "editor-area" && !skeleton.includes(g.id),
  );
  const problems = [];
  for (const id of [...skeleton, "editor-area"]) if (!box(id)) problems.push(`${id} is gone`);
  if (area && api.getGroup("editor-area").panels.some((p) => p.id !== "slot:editor"))
    problems.push("editor-area holds a tab");
  if (area && area.visible !== (editors.length === 0))
    problems.push("editor-area visibility is wrong");
  if (area && area.visible !== area.w * area.h > 0)
    problems.push(`editor-area says ${area.visible} but is ${area.w}x${area.h}`);
  if (bottom && bottom.visible && bottom.w !== innerWidth)
    problems.push("bottom is not full width");
  const left = side("left");
  const right = side("right");
  for (const g of editors) {
    const r = g.element.getBoundingClientRect();
    if (r.x < left - 1 || r.right > innerWidth - right + 1)
      problems.push(`editor group ${g.id} is outside the centre`);
  }
  return {
    sizes: { left, right, bottom: bottom ? bottom.h : 0 },
    leftTop: box("dock-leftTop")?.h,
    remembered: { ...dockSizes(api) },
    editors: editors.map((g) => g.panels.map((p) => p.title)),
    editorBoxes: editors.map((g) => g.element.getBoundingClientRect().toJSON()),
    floating: api.groups
      .filter((g) => g.api.location.type === "floating")
      .map((g) => g.panels.map((p) => p.title)),
    open: openToolWindows(api),
    problems,
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function scene(browser, name, run) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => failures.push(`${name}: page error ${e.message}`));
  const ready = () =>
    page.waitForFunction(() => document.title === "done", null, { timeout: 20000 });
  /** 두 프레임 — dockview 의 크기 관찰과 우리의 다시 맞추기가 끝난다. */
  const frames = () =>
    page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const expect = (what, actual, wanted) => {
    checks += 1;
    if (!same(actual, wanted))
      failures.push(
        `${name}: ${what}\n    got  ${JSON.stringify(actual)}\n    want ${JSON.stringify(wanted)}`,
      );
  };
  const t = {
    page,
    expect,
    /** 앱의 함수를 부른다. */
    call: async (fn, arg) => {
      const out = await page.evaluate(fn, arg);
      await frames();
      return out;
    },
    look: async () => (await frames(), page.evaluate(read)),
    /** 뼈대가 온전하고 칸 크기가 `sizes` 인가. */
    keeps: async (what, sizes = DEFAULT) => {
      const now = await t.look();
      expect(`${what}: skeleton`, now.problems, []);
      expect(`${what}: sizes`, now.sizes, sizes);
      return now;
    },
    drag: async (from, to, { shift = false } = {}) => {
      if (shift) await page.keyboard.down("Shift");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 8, from.y + 4, { steps: 3 });
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.move(to.x + 1, to.y, { steps: 2 });
      await page.mouse.up();
      if (shift) await page.keyboard.up("Shift");
      await frames();
    },
    /** `title` 탭이 든 그룹의 탭 · 탭 줄 빈자리 · 내용 가운데의 화면 자리. */
    spots: (title) =>
      page.evaluate((wanted) => {
        const { api } = window.dock;
        const panel = api.panels.find((p) => p.title === wanted);
        const el = api.groups.find((g) => g.id === panel.group.id).element;
        const mid = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
        const content = el.querySelector(".dv-content-container").getBoundingClientRect();
        return {
          tab: mid(el.querySelector(`[data-tab-panel-id="${panel.id}"]`).getBoundingClientRect()),
          strip: mid(el.querySelector(".dv-void-container").getBoundingClientRect()),
          content: mid(content),
          rightEdge: { x: content.right - 20, y: content.y + content.height / 2 },
        };
      }, title),
    reload: async () => {
      // 저장은 바뀜을 한 프레임(16 ms) 모아 쓴다(`persistLayout`).
      await page.waitForTimeout(50);
      await page.reload();
      await ready();
      return page.evaluate(() => window.dock.opened);
    },
  };
  await page.goto(url);
  await ready();
  await t.keeps("at start");
  await run(t);
  await page.close();
}

const openTwo = () => {
  const { api, openTab, splitRight } = window.dock;
  const { panel } = openTab(api, { path: "/p/a" });
  splitRight(api, panel).api.setTitle("b");
};
const close = (title) => window.dock.api.panels.find((p) => p.title === title).api.close();

const SCENES = {
  // F1: 쪼갠 에디터를 하나씩 닫아도 칸 크기가 그대로다.
  "close splits one at a time": async (t) => {
    for (const order of [
      ["b", "a"],
      ["a", "b"],
    ]) {
      await t.call(openTwo);
      await t.keeps(`split, before closing ${order}`);
      for (const title of order) {
        await t.call(close, title);
        await t.keeps(`closed ${title} of ${order}`);
      }
    }
  },
  "close nested splits in every order": async (t) => {
    const titles = ["a", "b", "c"];
    for (const x of titles)
      for (const y of titles.filter((v) => v !== x)) {
        const order = [x, y, titles.find((v) => v !== x && v !== y)];
        await t.call(openTwo);
        await t.call(() => {
          const { api } = window.dock;
          const b = api.panels.find((p) => p.title === "b");
          api.addPanel({
            id: "nested",
            title: "c",
            component: "editorTab",
            tabComponent: "editorTab",
            position: { referencePanel: b.id, direction: "below" },
          });
        });
        for (const title of order) {
          await t.call(close, title);
          await t.keeps(`closed ${title} of ${order}`);
        }
      }
  },
  // 워크트리 전환: 떠나는 묶음을 닫고 새 묶음을 연다.
  "swap the tab set": async (t) => {
    await t.call(openTwo);
    await t.call(close, "a");
    await t.call(close, "b");
    await t.call(() => {
      const { api, openTab } = window.dock;
      for (const path of ["/w/c", "/w/d"]) openTab(api, { path });
    });
    const now = await t.keeps("new tab set");
    t.expect("new tabs share one group", now.editors, [["c", "d"]]);
    t.expect("the centre is full", now.editorBoxes[0].width, 760);
  },
  // F2 (a) · 그룹 합치기.
  "drag a tab strip onto another group": async (t) => {
    await t.call(openTwo);
    await t.drag((await t.spots("a")).strip, (await t.spots("b")).content);
    const now = await t.keeps("merged");
    t.expect(
      "one group holds both tabs",
      now.editors.map((g) => [...g].sort()),
      [["a", "b"]],
    );
    t.expect("reopens the save", await t.reload(), "restored");
    await t.keeps("reopened");
  },
  "drag single tabs between and beside groups": async (t) => {
    await t.call(openTwo);
    await t.drag((await t.spots("a")).tab, (await t.spots("b")).content);
    t.expect("merged by tab", (await t.keeps("tab merged")).editors.length, 1);
    const { tab, rightEdge } = await t.spots("a");
    await t.drag(tab, rightEdge);
    t.expect("split by tab", (await t.keeps("tab split")).editors.length, 2);
  },
  // F2 (b).
  "float the last editor group with shift": async (t) => {
    await t.call(() => window.dock.openTab(window.dock.api, { path: "/p/a" }));
    const { strip } = await t.spots("a");
    await t.drag(strip, { x: strip.x + 40, y: strip.y + 160 }, { shift: true });
    const now = await t.keeps("floated");
    t.expect("the tab floats", [now.editors, now.floating], [[], [["a"]]]);
    await t.call(() => window.dock.openTab(window.dock.api, { path: "/p/b" }));
    const opened = await t.keeps("next tab");
    t.expect(
      "the next tab fills the centre",
      opened.editorBoxes.map((b) => [b.x, b.y, b.width, b.height]),
      [[260, 0, 760, 600]],
    );
    await t.call(close, "b");
    // 빈 에디터 영역의 한가운데 · 왼쪽 가장자리에 놓는다. 어느 쪽이든 가운데를 채운다.
    for (const to of [
      { x: 330, y: 540 },
      { x: 275, y: 560 },
    ]) {
      await t.drag((await t.spots("a")).tab, to);
      const docked = await t.keeps(`dropped on the empty centre at ${to.x}`);
      t.expect(
        `the floating tab docks at ${to.x}`,
        [docked.editors, docked.floating, docked.editorBoxes.map((b) => b.width)],
        [[["a"]], [], [760]],
      );
      const { strip: again } = await t.spots("a");
      await t.drag(again, { x: again.x + 40, y: again.y + 160 }, { shift: true });
    }
  },
  "reorder tabs and drop into another strip": async (t) => {
    await t.call(openTwo);
    for (const p of ["c", "d"])
      await t.call((path) => window.dock.openTab(window.dock.api, { path }), `/p/${p}`);
    const order = async () => (await t.look()).editors;
    t.expect("opened", await order(), [["a"], ["b", "c", "d"]]);
    const side = async (title, dx) => {
      const { tab } = await t.spots(title);
      return { x: tab.x + dx, y: tab.y };
    };
    await t.drag((await t.spots("b")).tab, await side("d", 6));
    t.expect("b after d", await order(), [["a"], ["c", "d", "b"]]);
    await t.drag((await t.spots("b")).tab, await side("c", -6));
    t.expect("b before c", await order(), [["a"], ["b", "c", "d"]]);
    await t.drag((await t.spots("a")).tab, await side("c", -6));
    t.expect("a between b and c, its empty group closes", await order(), [["b", "a", "c", "d"]]);
    await t.keeps("after the moves");
  },
  "split to each side and show where": async (t) => {
    await t.call(openTwo);
    await t.drag((await t.spots("a")).tab, (await t.spots("b")).content);
    const { content } = await t.spots("a");
    const edges = {
      left: { x: 270, y: content.y },
      right: { x: 1010, y: content.y },
      top: { x: content.x, y: 45 },
      bottom: { x: content.x, y: 590 },
    };
    for (const [name, to] of Object.entries(edges)) {
      const { tab } = await t.spots("a");
      await t.page.mouse.move(tab.x, tab.y);
      await t.page.mouse.down();
      await t.page.mouse.move(to.x, to.y, { steps: 10 });
      const shown = await t.page.evaluate(() => {
        const el = document.querySelector(".dv-drop-target-selection");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, color: getComputedStyle(el).backgroundColor };
      });
      t.expect(`${name}: half of the group is marked`, shown && shown.w * shown.h > 0, true);
      t.expect(
        `${name}: in a colour`,
        /^(transparent|rgba\(0, 0, 0, 0\))$/.test(shown?.color),
        false,
      );
      if (process.env.SHOTS)
        await t.page.screenshot({ path: `${process.env.SHOTS}/split-${name}.png` });
      await t.page.mouse.up();
      const now = await t.keeps(`split ${name}`);
      t.expect(`${name}: two groups`, now.editors.length, 2);
      const [a, b] = ["a", "b"].map(
        (x) => now.editorBoxes[now.editors.findIndex((g) => g[0] === x)],
      );
      const placed = { left: a.x < b.x, right: a.x > b.x, top: a.y < b.y, bottom: a.y > b.y };
      t.expect(`${name}: on that side`, placed[name], true);
      await t.drag((await t.spots("a")).tab, (await t.spots("b")).content);
      t.expect(`${name}: one group again`, (await t.keeps("joined")).editors.length, 1);
    }
  },
  "give up a drag": async (t) => {
    await t.call(openTwo);
    const { mouse, keyboard } = t.page;
    const clean = async (what) => {
      const now = await t.keeps(what);
      t.expect(`${what}: nothing moved`, now.editors, [["a"], ["b"]]);
      const left = await t.page.evaluate(
        () => document.querySelectorAll(".dv-drop-target-dropzone, .dv-tab-ghost-drag").length,
      );
      t.expect(`${what}: nothing is left on screen`, left, 0);
    };
    const start = async (button = "left") => {
      const { tab } = await t.spots("a");
      const { content } = await t.spots("b");
      await mouse.move(tab.x, tab.y);
      await mouse.down({ button });
      await mouse.move(content.x, content.y, { steps: 6 });
    };
    await start();
    await keyboard.press("Escape");
    await mouse.move(700, 300);
    await mouse.up();
    await clean("Escape");
    await start();
    // 창 가장자리에서 조금 벗어난 것은 손이 미끄러진 것이다. 더 멀면 새 창으로 열린다(perf/window-check).
    await mouse.move(-10, 300);
    await mouse.up();
    await clean("just outside the window");
    for (const button of ["right", "middle"]) {
      await start(button);
      await mouse.up({ button });
      await clean(`${button} button`);
    }
    const { tab } = await t.spots("a");
    await t.page.mouse.move(tab.x, tab.y);
    await mouse.down();
    await mouse.move(tab.x + 3, tab.y + 2);
    await mouse.up();
    await clean("a small slip");
  },
  "scroll an overflowing strip": async (t) => {
    for (let i = 0; i < 30; i++)
      await t.call((path) => window.dock.openTab(window.dock.api, { path }), `/p/file-${i}`);
    const strip = () =>
      t.page.evaluate(() => {
        const group = window.dock.api.panels.find((p) => p.title === "file-0").group;
        const el = window.dock.api.groups
          .find((g) => g.id === group.id)
          .element.querySelector(".dv-tabs-container");
        const r = el.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          at: el.scrollLeft,
          max: el.scrollWidth - el.clientWidth,
        };
      });
    const before = await strip();
    t.expect("the strip overflows", before.max > 0, true);
    const { mouse } = t.page;
    // 넘친 탭 목록의 단추가 마지막 탭을 조금 가린다 — 그 앞 탭을 잡는다. 왼쪽 끝에 대고 있으면 처음까지 굴러간다.
    const { tab } = await t.spots("file-28");
    await mouse.move(tab.x, tab.y);
    await mouse.down();
    await mouse.move(before.left + 8, tab.y, { steps: 10 });
    await t.page.waitForFunction(
      () => [...document.querySelectorAll(".dv-tabs-container")].every((el) => el.scrollLeft === 0),
      null,
      { timeout: 10000 },
    );
    await mouse.up();
    const { editors } = await t.look();
    t.expect("dropped among the first tabs", editors[0].indexOf("file-28") <= 1, true);
  },
  "move a floating window by its title bar": async (t) => {
    await t.call(openTwo);
    await t.call(() => window.dock.moveToolWindow(window.dock.api, "terminal", "floating"));
    const bar = () =>
      t.page.evaluate(() => {
        const r = document.querySelector(".dv-floating-titlebar").getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
    const from = await bar();
    // 첫 사건에 문턱을 넘게 단번에 움직인다.
    await t.page.mouse.move(from.x, from.y);
    await t.page.mouse.down();
    await t.page.mouse.move(from.x + 60, from.y + 40);
    await t.page.mouse.move(from.x + 90, from.y + 60);
    await t.page.mouse.up();
    const to = await bar();
    t.expect("the window follows", [to.x - from.x, to.y - from.y], [90, 60]);
    t.expect("it still floats", (await t.keeps("moved")).floating, [["terminal"]]);
    await t.drag(to, (await t.spots("b")).content, { shift: true });
    t.expect("⇧ docks it", (await t.keeps("docked")).floating, []);
  },
  // F6.
  "refuse the window edges and the cells": async (t) => {
    await t.call(openTwo);
    for (const to of [
      { x: 3, y: 400 },
      { x: 640, y: 797 },
      { x: 1276, y: 400 },
      { x: 130, y: 150 },
      { x: 640, y: 700 },
    ]) {
      await t.drag((await t.spots("a")).tab, to);
      const now = await t.keeps(`dropped at ${to.x},${to.y}`);
      t.expect(`nothing moved at ${to.x},${to.y}`, now.editors, [["a"], ["b"]]);
    }
  },
  // F3.
  "keep the focus out of hidden cells": async (t) => {
    await t.call(() => window.dock.openTab(window.dock.api, { path: "/p/a" }));
    const editor = await t.page.evaluate(
      () => `btn-${window.dock.api.panels.find((p) => p.title === "a").id}`,
    );
    const walk = async () => {
      await t.page.focus(`#${editor}`);
      const seen = new Set();
      for (let i = 0; i < 14; i++) {
        await t.page.keyboard.press("Alt+Tab");
        seen.add(await t.page.evaluate(() => document.activeElement.id));
      }
      return [...seen].filter((id) => id.startsWith("btn-") && id !== editor).sort();
    };
    t.expect("Tab reaches the open cells", await walk(), [
      "btn-notifications",
      "btn-project",
      "btn-run",
      "btn-structure",
    ]);
    await t.page.focus("#btn-run");
    await t.call(() => window.dock.collapseDock(window.dock.api, "bottom"));
    t.expect(
      "the focus leaves a cell that folds",
      await t.page.evaluate(() => document.activeElement.tagName),
      "BODY",
    );
    await t.call(() => window.dock.collapseAllDocks(window.dock.api));
    t.expect("Tab skips folded cells", await walk(), []);
    const tree = await t.page.locator("body").ariaSnapshot();
    for (const id of ["project", "structure", "run", "notifications"])
      t.expect(`${id} is not in the accessibility tree`, tree.includes(id), false);
    await t.call(() => window.dock.showPanel(window.dock.api, "run"));
    t.expect("Tab reaches a cell that opens again", await walk(), ["btn-run"]);
    await t.call(close, "a");
    const empty = await t.page.locator("body").ariaSnapshot();
    t.expect("no nameless region", /- (region|tabpanel)(:|$)/m.test(empty), false);
    t.expect("the empty area can be read", empty.includes("empty"), true);
  },
  // F4.
  "resize one side with the keyboard action": async (t) => {
    await t.call(openTwo);
    const resize = ([id, arrow]) => window.dock.resizeToolWindow(window.dock.api, id, arrow);
    for (let i = 0; i < 3; i++) await t.call(resize, ["project", "right"]);
    await t.keeps("left wider", { ...DEFAULT, left: 320 });
    for (let i = 0; i < 2; i++) await t.call(resize, ["notifications", "left"]);
    await t.keeps("right wider", { left: 320, right: 300, bottom: 200 });
    t.expect("reopens the save", await t.reload(), "restored");
    await t.keeps("reopened", { left: 320, right: 300, bottom: 200 });
  },
  "drag the dividers and resize the window": async (t) => {
    await t.call(openTwo);
    await t.drag({ x: 260, y: 150 }, { x: 320, y: 150 });
    // 끌기 도구가 마지막에 1 px 더 간다.
    const wide = { left: 321, right: 260, bottom: 200 };
    const { leftTop } = await t.keeps("left divider", wide);
    await t.drag({ x: 640, y: 600 }, { x: 640, y: 540 });
    const tall = { ...wide, bottom: 260 };
    await t.keeps("bottom divider", tall);
    await t.drag({ x: 100, y: 270 }, { x: 100, y: 330 });
    const split = await t.keeps("cell divider", tall);
    t.expect("the upper cell is 330 high", [leftTop, split.leftTop], [300, 330]);
    t.expect("remembers exactly those", split.remembered, { ...tall, leftTop: 330 });
    await t.page.setViewportSize({ width: 420, height: 320 });
    await t.look();
    await t.page.setViewportSize({ width: 1600, height: 900 });
    await t.keeps("after a small window", tall);
    await t.page.setViewportSize({ width: 1280, height: 800 });
    const back = await t.keeps("back to the first size", tall);
    t.expect("the split is back", back.leftTop, 330);
    const widths = back.editorBoxes.map((b) => Math.round(b.width));
    t.expect("the editors are still even", Math.abs(widths[0] - widths[1]) <= 1, true);
  },
  "presets and moves": async (t) => {
    const preset = (id) => window.dock.applyPreset(window.dock.api, id);
    await t.call(openTwo);
    await t.call(preset, "gitReview");
    await t.keeps("git review", { left: 260, right: 0, bottom: 320 });
    await t.call(preset, "db");
    await t.keeps("db", { left: 260, right: 0, bottom: 0 });
    await t.call(preset, "default");
    await t.keeps("default", { left: 260, right: 0, bottom: 0 });
    await t.call(() => {
      for (const d of ["leftBottom", "bottom", "rightTop"])
        window.dock.expandDock(window.dock.api, d);
    });
    const open = { left: 260, right: 260, bottom: 260 };
    await t.keeps("every dock open", open);
    for (const to of ["rightBottom", "floating", "centre", "bottom"]) {
      await t.call((place) => window.dock.moveToolWindow(window.dock.api, "terminal", place), to);
      await t.keeps(`terminal to ${to}`, open);
    }
  },
  "a tab in its own window": async (t) => {
    const box = { left: 40, top: 60, width: 600, height: 400 };
    const popout = (title) => {
      const opened = t.page.waitForEvent("popup");
      const done = t.page.evaluate(
        ([title, box]) => {
          const { api, tabWindows } = window.dock;
          return tabWindows.open(
            api.panels.find((p) => p.title === title),
            box,
          );
        },
        [title, box],
      );
      return Promise.all([opened, done]);
    };
    const shown = () =>
      t.call(() =>
        window.dock.api.groups
          .filter((g) => g.api.location.type === "popout")
          .map((g) => g.panels.map((p) => p.title)),
      );
    const closed = () => t.call(() => window.dock.closed);
    const settled = () =>
      t.page.waitForFunction(() =>
        window.dock.api.groups.every((g) => g.api.location.type !== "popout"),
      );
    await t.call(openTwo);
    const titles = (await t.look()).editors.flat();
    const [first, second] = titles;
    // 그려지고, 누를 수 있고, 뼈대는 그대로다.
    let [win, ok] = await popout(second);
    t.expect("opened", ok, true);
    t.expect(
      "one window",
      [(await t.keeps("one out")).editors, await shown()],
      [[[first]], [[second]]],
    );
    const button = win.locator("button");
    const size = await button.evaluate((b) => b.closest(".dv-groupview").getBoundingClientRect());
    t.expect(
      "fills the window",
      [size.width, size.height],
      [await win.evaluate(() => innerWidth), await win.evaluate(() => innerHeight)],
    );
    // 페이지에서는 스크립트가 돌지 않는다. 서버의 뿌리에 public/tab-window.html 이 있어야 한다.
    t.expect(
      "runs no script",
      await t.page.evaluate(() => {
        const popup = window.dock.api.groups
          .find((g) => g.api.location.type === "popout")
          .api.location.getWindow();
        const script = popup.document.createElement("script");
        script.textContent = "window.ran = true";
        popup.document.head.append(script);
        return popup.ran === true;
      }),
      false,
    );
    // 창이 하나 더 열리고, 가운데는 빈 영역이 된다.
    const [win2] = await popout(first);
    t.expect(
      "both out",
      [(await t.keeps("both out")).editors, await shown()],
      [[], [[second], [first]]],
    );
    // 닫기 단추(beforeunload 가 온다)와 갑자기 사라지는 것.
    await win.close({ runBeforeUnload: true });
    await t.page.waitForFunction(() => window.dock.closed.length === 1);
    t.expect("the first came back", (await t.keeps("one back")).editors, [[second]]);
    await win2.close();
    await settled();
    t.expect("the second came back", (await t.keeps("both back")).editors, [[second, first]]);
    t.expect("the app is told", await closed(), ["popout-1", "popout-2"]);
    // 새 창 안에서 나눈 것도 모두 돌아온다. 마지막 탭을 닫으면 창도 닫힌다.
    [win, ok] = await popout(second);
    await t.call((title) => {
      const { api, splitRight } = window.dock;
      splitRight(
        api,
        api.panels.find((p) => p.title === title),
      );
    }, second);
    t.expect("split in the window", await shown(), [[second], ["a"]]);
    await win.close({ runBeforeUnload: true });
    await settled();
    t.expect("the split came back", (await t.keeps("split back")).editors, [[first, second, "a"]]);
    [win] = await popout(second);
    await t.call((title) => {
      const { api } = window.dock;
      const panel = api.panels.find((p) => p.title === title && p.api.location.type === "popout");
      panel.api.close();
    }, second);
    await settled();
    t.expect("closed with its last tab", (await t.keeps("last tab")).editors, [[first, "a"]]);
    // 다시 읽으면 창은 열리지 않는다.
    await popout(first);
    t.expect("reopens the save", await t.reload(), "restored");
    t.expect("no window comes back", await shown(), []);
    await t.keeps("reopened");
  },
};

(async () => {
  const browser = await pw.webkit.launch({ headless: true, ...(exe && { executablePath: exe }) });
  await Promise.all(
    Object.entries(SCENES).map(([name, run]) =>
      scene(browser, name, run).catch((e) => failures.push(`${name}: ${e.message}`)),
    ),
  );
  await browser.close();
  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(
    `${Object.keys(SCENES).length} scenes, ${checks} checks, ${failures.length} failures`,
  );
  process.exit(failures.length > 0 || checks === 0 ? 1 : 0);
})();
