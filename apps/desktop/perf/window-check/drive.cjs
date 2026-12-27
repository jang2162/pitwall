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
  // 새 창을 열지 않은 사람에게는 브라우저의 타이머 그대로다.
  const own = await page.evaluate(() =>
    ["setTimeout", "clearTimeout", "setInterval", "clearInterval"]
      .concat(["requestAnimationFrame", "cancelAnimationFrame"])
      .every((n) => /\[native code\]/.test(Function.prototype.toString.call(window[n]))),
  );
  checks += 1;
  if (!own) failures.push(`${name}: the timers were replaced before a window opened`);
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
  checks += 1;
  if ((await win.locator("meta[http-equiv=Content-Security-Policy]").count()) !== 1)
    failures.push(`${name}: the window page is missing at the root of the server`);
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
    await t.settle();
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
  "dragging between windows": async (t) => {
    const where = () =>
      t.page.evaluate(() =>
        window.check.api.panels
          .filter((p) => p.id.startsWith("editor-"))
          .map((p) => `${p.title} ${p.api.location.type}`)
          .sort(),
      );
    const lit = () =>
      t.page.evaluate(() =>
        window.check.windows
          .allWindows()
          .map((w) => w.document.querySelectorAll("[data-window-drop]").length),
      );
    const tab = async (p, title) => {
      const id = await t.page.evaluate(
        (name) => window.check.api.panels.find((x) => x.title === name).id,
        title,
      );
      const box = await p.locator(`[data-tab-panel-id="${id}"]`).boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const drag = async (p, title, to, before) => {
      const at = await tab(p, title);
      await p.mouse.move(at.x, at.y);
      await p.mouse.down();
      await p.mouse.move(at.x + 10, at.y + 4, { steps: 3 });
      await p.mouse.move(to.x, to.y, { steps: 6 });
      await before?.();
      await p.mouse.up();
      await t.page.waitForTimeout(250);
    };
    // 헤드리스의 화면 좌표는 엔진마다 제멋대로다(WebKit 은 위아래가 뒤집힌다). 본 창은 화면의 0,0, 새 창은 그 오른쪽 옆에 있다고 한다.
    const place = (left) =>
      t.page.evaluate((x) => {
        for (const [name, from] of Object.entries({ screenX: "clientX", screenY: "clientY" })) {
          Object.defineProperty(window, name, { configurable: true, get: () => 0 });
          Object.defineProperty(MouseEvent.prototype, name, {
            configurable: true,
            get() {
              return this[from];
            },
          });
        }
        const others = window.check.windows.allWindows().slice(1);
        others.forEach((w, i) => {
          for (const [name, value] of Object.entries({
            screenX: x + i * 1000,
            screenY: 0,
            outerWidth: w.innerWidth,
            outerHeight: w.innerHeight,
          }))
            Object.defineProperty(w, name, { configurable: true, get: () => value });
        });
      }, left);
    await place(1000);
    await t.page.evaluate(() => void window.check.openTab(window.check.api, { path: "/three" }));
    t.expect("before", await where(), ["one grid", "three grid", "two popout"]);
    // 창 가장자리에서 조금 벗어난 것과 Esc 는 취소다.
    await drag(t.page, "three", { x: 910, y: 200 });
    t.expect("a slip", await where(), ["one grid", "three grid", "two popout"]);
    await drag(t.page, "three", { x: 1300, y: 300 }, () => t.page.keyboard.press("Escape"));
    t.expect(
      "escaped",
      [await where(), await lit()],
      [
        ["one grid", "three grid", "two popout"],
        [0, 0],
      ],
    );
    // 다른 창 위: 받을 그룹이 칠해지고 거기로 간다.
    let marked;
    await drag(t.page, "three", { x: 1300, y: 300 }, async () => (marked = await lit()));
    t.expect(
      "lit",
      [marked, await lit()],
      [
        [0, 1],
        [0, 0],
      ],
    );
    t.expect("joined", await where(), ["one grid", "three popout", "two popout"]);
    t.expect("its window comes forward", await t.page.evaluate(() => window.check.raised), [
      "popout-1",
    ]);
    // 아무 창도 없는 자리: 거기에 새 창.
    const opened = t.page.waitForEvent("popup");
    await drag(t.page, "one", { x: 400, y: 900 });
    await (await opened).locator(".cm-content").waitFor();
    t.expect("a new window", await where(), ["one popout", "three popout", "two popout"]);
    t.expect(
      "two windows",
      await t.page.evaluate(
        () => window.check.api.groups.filter((g) => g.api.location.type === "popout").length,
      ),
      2,
    );
  },
  "dragging inside a window": async (t) => {
    // 새 창 안에서도 차례를 바꾸고 나누고, Esc 로 그만둔다.
    const titles = () =>
      t.page.evaluate(() =>
        window.check.api.groups
          .filter((g) => g.api.location.type === "popout")
          .map((g) => g.panels.map((p) => p.title)),
      );
    await t.win.locator(".cm-line").nth(3).click();
    await t.page.evaluate(() => void window.check.openTab(window.check.api, { path: "/three" }));
    await t.win.locator("[data-tab-panel-id]").nth(1).waitFor();
    const boxes = () =>
      t.win.evaluate(() =>
        [...document.querySelectorAll("[data-tab-panel-id]")].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.x };
        }),
      );
    const drag = async (from, to, key) => {
      await t.win.mouse.move(from.x, from.y);
      await t.win.mouse.down();
      await t.win.mouse.move(from.x - 8, from.y + 2, { steps: 3 });
      await t.win.mouse.move(to.x, to.y, { steps: 10 });
      if (key) await t.win.keyboard.press(key);
      await t.win.mouse.up();
      await t.settle();
    };
    let [a, b] = await boxes();
    await drag(b, { x: a.left + 4, y: a.y }, "Escape");
    t.expect("escaped", await titles(), [["two", "three"]]);
    [a, b] = await boxes();
    await drag(b, { x: a.left + 4, y: a.y });
    t.expect("reordered", await titles(), [["three", "two"]]);
    [a, b] = await boxes();
    await drag(b, { x: 680, y: 400 });
    t.expect("split", await titles(), [["three"], ["two"]]);
    t.expect(
      "still one window",
      await t.page.evaluate(() => window.check.windows.allWindows().length),
      2,
    );
  },
  "clearing what is over": async (t) => {
    // 끝난 프레임과 타이머를 다시 지워도 남의 것이 사라지지 않는다. 브라우저는 번호를 32비트로 자르고 창마다 따로 센다.
    const lost = await t.page.evaluate(async () => {
      for (let i = 0; i < 8; i++) setInterval(() => {}, 60000);
      const other = window.check.windows.allWindows()[1];
      let missing = 0;
      for (let round = 0; round < 40; round++) {
        const frame = await new Promise((r) => {
          const id = requestAnimationFrame(() => r(id));
        });
        const timer = await new Promise((r) => {
          const id = setTimeout(() => r(id), 0);
        });
        const wanted = [];
        for (const w of [window, other])
          for (let j = 0; j < 12; j++) {
            const one = { ran: 0 };
            wanted.push(one);
            w.requestAnimationFrame(() => one.ran++);
            w.setTimeout(() => one.ran++, 0);
          }
        for (const w of [window, other])
          for (const id of [frame, timer]) {
            w.cancelAnimationFrame(id);
            w.clearTimeout(id);
          }
        await new Promise((r) => setTimeout(r, 5));
        for (const w of [window, other])
          await new Promise((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
        missing += wanted.filter((one) => one.ran !== 2).length;
      }
      return missing;
    });
    t.expect("nothing is lost", lost, 0);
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
