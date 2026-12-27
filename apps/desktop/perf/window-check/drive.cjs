// 새 창 검사 페이지(window-check.tsx)를 헤드리스 브라우저에서 조작하고 판정한다.
//
//   node apps/desktop/perf/window-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> [webkit | chromium] [그림 폴더]
const [url, pwPath, engine = "webkit", shots] = process.argv.slice(2);
const pw = require(pwPath);
const failures = [];
let checks = 0;

async function scene(browser, name, run) {
  // 본 창은 새 창보다 작다 — 본 창의 크기로 자리를 잡으면 드러난다.
  const context = await browser.newContext({ viewport: { width: 900, height: 420 } });
  context.setDefaultTimeout(4000);
  const page = await context.newPage();
  page.on("pageerror", (e) => failures.push(`${name}: page error ${e.message}`));
  await page.goto(url);
  await page.waitForFunction(() => document.title === "done", null, { timeout: 20000 });
  const opened = page.waitForEvent("popup");
  await page.evaluate(() => {
    const { api, tabWindows } = window.check;
    return tabWindows.open(
      api.panels.find((p) => p.title === "two"),
      { left: 0, top: 0, width: 700, height: 640 },
    );
  });
  const win = await opened;
  await win.setViewportSize({ width: 700, height: 640 });
  await win.locator(".cm-content").waitFor();
  const expect = (what, actual, wanted) => {
    checks += 1;
    if (JSON.stringify(actual) !== JSON.stringify(wanted))
      failures.push(
        `${name}: ${what}\n    got  ${JSON.stringify(actual)}\n    want ${JSON.stringify(wanted)}`,
      );
  };
  const settle = () => win.waitForTimeout(250);
  const t = {
    page,
    win,
    expect,
    settle,
    ran: () => page.evaluate(() => window.check.ran.splice(0)),
    ask: (what) => page.evaluate((w) => window.check.ask(w), what),
    /** `selector` 의 상자가 새 창 안에 다 들어 있는가와 그 자리. */
    box: async (selector) => {
      const box = await win.locator(selector).first().boundingBox();
      if (!box) return null;
      const inside =
        box.x >= 0 && box.y >= 0 && box.x + box.width <= 700 && box.y + box.height <= 640;
      return { x: Math.round(box.x), y: Math.round(box.y), inside, h: Math.round(box.height) };
    },
    /** [본 창, 새 창] 의 개수. */
    count: async (selector) => [
      await page.locator(selector).count(),
      await win.locator(selector).count(),
    ],
    shot: async (label) => {
      if (shots) await win.screenshot({ path: `${shots}/${engine}-${label}.png` });
    },
  };
  await run(t);
  await context.close();
}

const SCENES = {
  "elements are of the page": async (t) => {
    t.expect(
      "classes",
      await t.page.evaluate(() => {
        const { api } = window.check;
        const doc = api.panels.find((p) => p.title === "two").group.element.ownerDocument;
        const made = doc.createElement("button");
        const drawn = doc.querySelector("[data-check=menu]");
        return [
          doc !== document,
          made instanceof HTMLButtonElement,
          drawn instanceof HTMLElement,
          drawn instanceof doc.defaultView.HTMLElement,
          doc.querySelector(".cm-content") instanceof Node,
        ];
      }),
      [true, true, true, true, true],
    );
    t.expect(
      "event times are of one clock",
      await t.page.evaluate(
        () =>
          new Promise((done) => {
            const { api } = window.check;
            const doc = api.panels.find((p) => p.title === "two").group.element.ownerDocument;
            doc.addEventListener("ping", (e) =>
              done(Math.abs(performance.now() - e.timeStamp) < 100),
            );
            doc.dispatchEvent(new Event("ping"));
          }),
      ),
      true,
    );
  },
  "theme and size follow": async (t) => {
    const look = (p) =>
      p.evaluate(() => [
        document.documentElement.dataset.theme,
        getComputedStyle(document.querySelector("[data-check=menu]")).color,
        document.documentElement.dataset.uiDensity,
      ]);
    // 창이 뜰 때 단추의 색이 옮겨 간다.
    await t.settle();
    const light = await look(t.win);
    t.expect("light", light, await look(t.page));
    await t.page.evaluate(() => window.check.theme("dark"));
    await t.settle();
    const dark = await look(t.win);
    t.expect("dark", dark, await look(t.page));
    t.expect("changed", dark[1] !== light[1], true);
    await t.shot("dark");
  },
  "context menu": async (t) => {
    await t.win.locator(".cm-line").nth(3).click();
    await t.win.mouse.click(300, 200, { button: "right" });
    await t.settle();
    t.expect("in this window", await t.count("[role=menu]"), [0, 1]);
    const at = await t.box("[role=menu]");
    t.expect("by the pointer", [at.inside, at.x - 300 < 12, at.y - 200 < 12], [true, true, true]);
    await t.shot("menu");
    await t.win.keyboard.press("Escape");
    await t.settle();
    t.expect("closed", await t.count("[role=menu]"), [0, 0]);
    t.expect(
      "focus is back",
      await t.win.evaluate(() => document.activeElement?.className.includes("cm-content")),
      true,
    );
    // 아래 끝과 오른쪽 끝: 창 안으로.
    await t.win.mouse.click(690, 630, { button: "right" });
    await t.settle();
    t.expect("stays inside", (await t.box("[role=menu]")).inside, true);
    await t.win.getByText("item c").click();
    await t.settle();
    t.expect("ran", await t.ran(), ["context c"]);
  },
  "menu of a button": async (t) => {
    await t.win.locator("[data-check=menu]").click();
    await t.settle();
    t.expect("in this window", await t.count("[role=menu]"), [0, 1]);
    const at = await t.box("[role=menu]");
    await t.shot("button-menu");
    const button = await t.win.locator("[data-check=menu]").boundingBox();
    t.expect(
      "under the button",
      [at.inside, at.y - (button.y + button.height) < 12, at.y > button.y],
      [true, true, true],
    );
    await t.win.keyboard.press("ArrowDown");
    await t.win.keyboard.press("Enter");
    await t.settle();
    t.expect("ran", (await t.ran()).length, 1);
    t.expect("closed", await t.count("[role=menu]"), [0, 0]);
  },
  tooltip: async (t) => {
    await t.win.locator("[data-check=tooltip]").hover();
    await t.win.waitForTimeout(700);
    t.expect("in this window", await t.count("[data-pw-tooltip]"), [0, 1]);
    t.expect("inside", (await t.box("[data-pw-tooltip]")).inside, true);
    await t.win.mouse.move(400, 300);
    await t.settle();
    t.expect("gone", await t.count("[data-pw-tooltip]"), [0, 0]);
  },
  "dialogs and popups": async (t) => {
    await t.win.locator(".cm-line").nth(3).click();
    await t.ask("dialog");
    await t.settle();
    t.expect("dialog here", await t.count("[role=dialog]"), [0, 1]);
    t.expect("inside", (await t.box("[role=dialog]")).inside, true);
    await t.shot("dialog");
    await t.win.keyboard.type("typed");
    t.expect("typed", await t.win.locator("[data-check=input]").inputValue(), "typed");
    // 포커스가 창 밖으로 새지 않는다.
    for (let i = 0; i < 5; i++) await t.win.keyboard.press("Tab");
    t.expect("the main window is usable", await t.page.evaluate(() => document.body.inert), false);
    t.expect(
      "keeps focus",
      await t.win.evaluate(() => !!document.activeElement?.closest("[role=dialog]")),
      true,
    );
    await t.win.keyboard.press("Escape");
    await t.settle();
    t.expect("closed", await t.count("[role=dialog]"), [0, 0]);
    t.expect(
      "focus is back",
      await t.win.evaluate(() => document.activeElement?.className.includes("cm-content")),
      true,
    );
    await t.ask("confirm");
    await t.settle();
    t.expect("confirm here", await t.count("[role=alertdialog]"), [0, 1]);
    await t.win.keyboard.press("Enter");
    await t.settle();
    t.expect("starts on cancel", await t.ran(), ["confirm false"]);
    await t.ask("popup");
    await t.settle();
    t.expect("popup here", await t.count("[data-popup]"), [0, 1]);
    await t.win.keyboard.press("Escape");
    await t.settle();
    t.expect("popup closed", await t.count("[data-popup]"), [0, 0]);
    await t.ask("over");
    await t.settle();
    t.expect("cover here", await t.count("[data-check=over]"), [0, 1]);
    await t.ask(undefined);
  },
  "a dialog survives its window": async (t) => {
    await t.win.locator(".cm-line").nth(3).click();
    await t.ask("locked");
    await t.settle();
    t.expect("here", await t.count("[data-check=allow]"), [0, 1]);
    await t.win.close({ runBeforeUnload: true });
    await t.page.locator("[data-check=allow]").waitFor();
    t.expect(
      "locked again in the main window",
      await t.page.locator("[data-check=allow]").isDisabled(),
      true,
    );
    await t.page.waitForTimeout(700);
    t.expect("opens there", await t.page.locator("[data-check=allow]").isDisabled(), false);
  },
  "the lock counts in its own window": async (t) => {
    await t.win.locator(".cm-line").nth(3).click();
    await t.ask("locked");
    await t.win.waitForTimeout(100);
    const allow = t.win.locator("[data-check=allow]");
    t.expect("locked", await allow.isDisabled(), true);
    for (let i = 0; i < 4; i++) {
      await t.win.keyboard.press("a");
      await t.win.waitForTimeout(200);
    }
    t.expect("typing keeps it locked", await allow.isDisabled(), true);
    await t.win.waitForTimeout(600);
    t.expect("open", await allow.isDisabled(), false);
    // 창이 뒤로 갔다.
    await t.page.evaluate(() => {
      const { api } = window.check;
      const w = api.panels.find((p) => p.title === "two").group.element.ownerDocument.defaultView;
      w.dispatchEvent(new Event("blur"));
    });
    await t.win.waitForTimeout(50);
    t.expect("locked when it leaves the front", await allow.isDisabled(), true);
  },
  editor: async (t) => {
    const content = t.win.locator(".cm-content");
    await t.win.locator(".cm-line").nth(3).click();
    await t.win.keyboard.type(" alp");
    await t.win.locator(".cm-tooltip-autocomplete").waitFor({ timeout: 2000 });
    t.expect("completion here", await t.count(".cm-tooltip-autocomplete"), [0, 1]);
    t.expect("inside", (await t.box(".cm-tooltip-autocomplete")).inside, true);
    await t.shot("completion");
    await t.win.waitForTimeout(150);
    await t.win.keyboard.press("Enter");
    t.expect("completed", (await content.innerText()).includes("alphabet"), true);
    t.expect(
      "root",
      await t.page.evaluate(() => {
        const view = window.check.views.get("two");
        return [view.root === view.dom.ownerDocument, view.hasFocus];
      }),
      [true, true],
    );
    await t.win
      .locator(".cm-line")
      .nth(6)
      .hover({ position: { x: 20, y: 6 } });
    await t.win.locator(".hovered").waitFor({ timeout: 2000 });
    // 스크롤하면 그 줄을 그린다(창의 관찰이 산다).
    await t.win.mouse.move(300, 300);
    await t.win.mouse.wheel(0, 2500);
    await t.settle();
    t.expect("scrolled", (await content.innerText()).includes("line 140 of"), true);
    // 본 창으로 돌아가면 뿌리도 돌아간다.
    await t.win.close({ runBeforeUnload: true });
    await t.page.waitForTimeout(300);
    t.expect(
      "root is back",
      await t.page.evaluate(() => {
        const view = window.check.views.get("two");
        return [view.root === document, view.state.doc.toString().includes("alphabet")];
      }),
      [true, true],
    );
  },
  "opens where the person is": async (t) => {
    const groups = () =>
      t.page.evaluate(() =>
        window.check.api.panels
          .filter((p) => p.id.startsWith("editor-"))
          .map((p) => [p.title, p.api.location.type])
          .sort(),
      );
    await t.win.locator(".cm-line").nth(3).click();
    await t.page.evaluate(() => void window.check.openTab(window.check.api, { path: "/three" }));
    await t.page.locator(".cm-line").nth(3).click();
    await t.page.evaluate(() => void window.check.openTab(window.check.api, { path: "/four" }));
    t.expect("places", await groups(), [
      ["four", "grid"],
      ["one", "grid"],
      ["three", "popout"],
      ["two", "popout"],
    ]);
    // 다른 창에 열려 있으면 그 창을 앞으로.
    await t.page.locator(".cm-line").nth(3).click();
    await t.page.evaluate(() => void window.check.openTab(window.check.api, { path: "/two" }));
    await t.settle();
    t.expect("raised", await t.page.evaluate(() => window.check.raised), ["popout-1"]);
  },
  "a covered page": async (t) => {
    const measure = () =>
      t.page.evaluate(
        () =>
          new Promise((done) => {
            const at = performance.now();
            setTimeout(() => {
              const waited = performance.now() - at;
              requestAnimationFrame((time) =>
                done([waited < 200, Math.abs(performance.now() - time) < 200]),
              );
            }, 50);
          }),
      );
    // 헤드리스에는 가려진 창이 없다. 가려졌다고 하고, 가려진 창의 시계가 멎은 것처럼 만든다.
    await t.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    t.expect("timers and frames run", await measure(), [true, true]);
    t.expect(
      "sizes are seen",
      await t.page.evaluate(
        () =>
          new Promise((done) => {
            const { api } = window.check;
            const doc = api.panels.find((p) => p.title === "two").group.element.ownerDocument;
            const box = doc.createElement("div");
            box.style.width = "10px";
            doc.body.append(box);
            const widths = [];
            new ResizeObserver((entries) => {
              widths.push(entries[0].contentRect.width);
              if (widths.length === 1) box.style.width = "50px";
              else done(widths);
            }).observe(box);
          }),
      ),
      [10, 50],
    );
    // 새 창에 맡긴 타이머는 그 창이 닫혀도 돈다.
    await t.page.evaluate(() => {
      window.late = 0;
      setTimeout(() => (window.late += 1), 400);
      window.cancelled = setTimeout(() => (window.late += 10), 400);
      clearTimeout(window.cancelled);
    });
    await t.win.close({ runBeforeUnload: true });
    await t.page.waitForTimeout(700);
    t.expect("the timer moved home", await t.page.evaluate(() => window.late), 1);
  },
};

(async () => {
  const browser = await pw[engine].launch({ headless: true });
  await Promise.all(
    Object.entries(SCENES).map(([name, run]) =>
      scene(browser, name, run).catch((e) =>
        failures.push(`${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`),
      ),
    ),
  );
  await browser.close();
  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(
    `${engine}: ${Object.keys(SCENES).length} scenes, ${checks} checks, ${failures.length} failures`,
  );
  process.exit(failures.length > 0 || checks === 0 ? 1 : 0);
})();
