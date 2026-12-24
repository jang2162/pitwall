// 탭 줄 검사 페이지(tab-strip-check.tsx)를 헤드리스 WebKit 에서 마우스 · 키보드로 조작하고 판정한다. 입력은 Playwright 가 페이지에
// 넣는다 — OS 에 보내지 않는다. 저장소는 playwright 에 의존하지 않으므로 그 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/tab-strip-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> <스크린숏 폴더>
//
// 어긋난 줄을 찍고, 하나라도 있으면 종료 1.
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");

const [url, pwPath, shots] = process.argv.slice(2);
const pw = require(pwPath);
const WIDTH = 1000;
let checks = 0;
let failures = 0;

function check(what, ok, seen) {
  checks++;
  if (ok) return;
  failures++;
  console.log(`✗ ${what}: ${JSON.stringify(seen)}`);
}

/** 페이지 안에서 돈다: 줄 · 탭 · 「+」 의 상자. */
function read() {
  const box = (el) => {
    const { left, right, top, bottom, width } = el.getBoundingClientRect();
    return { left, right, top, bottom, width };
  };
  const strip = document.querySelector("[role=tablist]");
  return {
    header: box(document.querySelector("[data-tab-strip]")),
    strip: { ...box(strip), scroll: strip.scrollLeft, over: strip.scrollWidth - strip.clientWidth },
    plus: box(document.querySelector('[data-tab-strip] > button[aria-label="새 탭"]')),
    handle: box(document.querySelector("[data-tab-strip] > :last-child")),
    tabs: [...document.querySelectorAll("[data-tab-id]")].map((el) => {
      const name = el.querySelector("[role=tab] > .truncate");
      const inner = [...el.querySelectorAll("[role=tab] > *")].map(box);
      return {
        id: el.dataset.tabId,
        ...box(el),
        name: name.getBoundingClientRect().width,
        cut: name.scrollWidth > name.clientWidth,
        spill: Math.max(...inner.map((b) => b.right)) > box(el).right - 20,
        active: el.querySelector("[role=tab]").getAttribute("aria-selected") === "true",
      };
    }),
    focus:
      document.activeElement?.closest("[data-tab-id]")?.dataset.tabId ?? document.activeElement?.id,
    calls: window.tabStrip.calls,
  };
}
const shown = (s) => {
  const t = s.tabs.find((x) => x.active);
  return t.left >= s.strip.left - 1 && t.right <= s.strip.right + 1;
};

(async () => {
  mkdirSync(shots, { recursive: true });
  const browser = await pw.webkit.launch();
  const errors = [];
  const open = async (scene, theme = "light") => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 200 } });
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`${url}?scene=${scene}&theme=${theme}`);
    await page.waitForSelector("[data-tab-id]");
    return page;
  };
  const middle = (b) => [(b.left + b.right) / 2, (b.top + b.bottom) / 2];

  for (const theme of ["light", "dark"])
    for (const scene of ["one", "three", "thirty", "long", "marks"]) {
      const page = await open(scene, theme);
      const s = await page.evaluate(read);
      const at = `${scene} ${theme}`;
      check(`${at}: tabs start right of the traffic lights`, s.tabs[0].left >= 78, s.tabs[0]);
      check(
        `${at}: one 28px row`,
        s.header.bottom - s.header.top === 28 && s.header.top === 0,
        s.header,
      );
      check(`${at}: + is on screen`, s.plus.right <= WIDTH && s.plus.left >= s.strip.right, s.plus);
      check(
        `${at}: a window handle is left`,
        s.handle.width >= 40 && s.handle.right <= WIDTH,
        s.handle,
      );
      check(
        `${at}: tab widths`,
        s.tabs.every((t) => t.width >= 111 && t.width <= 221),
        s.tabs,
      );
      check(
        `${at}: names stay readable`,
        s.tabs.every((t) => t.name >= 20),
        s.tabs,
      );
      check(
        `${at}: nothing runs under ✕`,
        s.tabs.every((t) => !t.spill),
        s.tabs,
      );
      check(`${at}: the shown tab is on screen`, shown(s), s);
      if (scene === "one" || scene === "three")
        check(`${at}: short names are whole`, s.tabs.every((t) => !t.cut) && s.strip.over === 0, s);
      if (scene === "thirty") check(`${at}: overflows`, s.strip.over > 0, s.strip);
      await page.screenshot({ path: join(shots, `${scene}-${theme}.png`) });
      await page.close();
    }

  // 넘친 줄: 보이는 탭이 바뀌거나 창이 좁아지면 그 탭이 들게 구른다. 표지만 바뀌면 사람이 굴려 둔 자리를 지킨다.
  {
    const page = await open("thirty", "dark");
    await page.evaluate(() => window.tabStrip.change({ active: "project-service-30" }));
    let s = await page.evaluate(read);
    check("scrolls to a tab shown elsewhere", shown(s) && s.strip.scroll > 0, s.strip);
    await page.screenshot({ path: join(shots, "thirty-last-dark.png") });
    await page.setViewportSize({ width: 600, height: 200 });
    await page.waitForTimeout(100);
    s = await page.evaluate(read);
    check("keeps the shown tab when the window narrows", shown(s) && s.plus.right <= 600, s);
    await page.mouse.move(300, 10);
    await page.mouse.wheel(0, -5000);
    await page.waitForTimeout(200);
    s = await page.evaluate(read);
    check("a vertical wheel scrolls the row", s.strip.scroll === 0, s.strip);
    await page.evaluate(() => {
      const { tabs } = window.tabStrip.now();
      const marks = { unsaved: true, approvals: 0, machine: null };
      window.tabStrip.change({ tabs: tabs.map((t) => ({ ...t, marks })) });
    });
    s = await page.evaluate(read);
    check("a mark does not take the scroll back", s.strip.scroll === 0, s.strip);
    // 끝에 대고 끌면 굴러가고, 화면 밖이던 자리에 놓인다.
    await page.mouse.move(...middle(s.tabs[0]));
    await page.mouse.down();
    await page.mouse.move(s.strip.right - 5, 14, { steps: 8 });
    await page.waitForTimeout(700);
    await page.mouse.up();
    s = await page.evaluate(read);
    const drop = s.calls.find((c) => c[0] === "reorder");
    check("dragging at the edge scrolls", drop?.[2] > 5 && s.strip.scroll > 0, s.calls);
    await page.close();
  }

  // 누르기 · 끌기 · 포커스.
  {
    const page = await open("three");
    await page.click("#editor");
    let s = await page.evaluate(read);
    await page.mouse.click(...middle(s.tabs[1]));
    s = await page.evaluate(read);
    check("a click shows the tab", s.tabs[1].active, s.calls);
    check("a click leaves the focus in the editor", s.focus === "editor", s.focus);
    await page.mouse.move(...middle(s.tabs[0]));
    await page.mouse.down();
    await page.mouse.move((s.tabs[1].left + s.tabs[1].right) / 2 + 10, 14, { steps: 8 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shots, "dragging-light.png") });
    await page.mouse.up();
    s = await page.evaluate(read);
    check(
      "a drag reorders and is not a click",
      JSON.stringify(s.calls) ===
        JSON.stringify([
          ["show", "project-web"],
          ["reorder", "project-billing-api", 1],
        ]),
      s.calls,
    );
    await page.mouse.click(...middle(s.tabs[2]), { button: "middle" });
    s = await page.evaluate(read);
    check("a middle click closes", s.calls.at(-1)[0] === "close", s.calls);
    await page.mouse.click(...middle(s.tabs[0]), { button: "right" });
    await page.waitForSelector("[role=menu]");
    await page.waitForTimeout(100);
    await page.screenshot({ path: join(shots, "menu-light.png") });
    await page.keyboard.press("Escape");
    // 메뉴가 사라지고 두 그림 뒤에 돌아온다. 오지 않으면 아래 판정이 말한다.
    await page
      .waitForFunction(() => document.activeElement?.id === "editor", null, { timeout: 2000 })
      .catch(() => {});
    s = await page.evaluate(read);
    check("closing the menu gives the focus back", s.focus === "editor", s.focus);
    await page.evaluate(() => document.querySelector("[role=tab][tabindex='0']").focus());
    await page.keyboard.press("ArrowRight");
    s = await page.evaluate(read);
    check("an arrow moves the focus only", s.focus === s.tabs[1].id && !s.tabs[1].active, s);
    await page.screenshot({ path: join(shots, "focus-light.png") });
    await page.keyboard.press("Enter");
    s = await page.evaluate(read);
    check("Enter shows the focused tab", s.tabs[1].active, s.calls);
    check("and gives the focus back to the editor", s.focus === "editor", s.focus);
    // 끄는 동안 탭이 닫히면 그만둔다 — 그 자리에서 놓아도 누르기가 아니다.
    const before = s.calls.length;
    await page.mouse.move(...middle(s.tabs[0]));
    await page.mouse.down();
    await page.mouse.move(middle(s.tabs[0])[0] + 12, 14, { steps: 4 });
    await page.evaluate(() => {
      const { tabs } = window.tabStrip.now();
      window.tabStrip.change({ tabs: tabs.slice(0, 2) });
    });
    await page.mouse.up();
    s = await page.evaluate(read);
    check("a drag given up is not a click", s.calls.length === before, s.calls);
    // 메뉴를 연 탭이 사라지면 메뉴도 닫힌다.
    await page.mouse.click(...middle(s.tabs[0]), { button: "right" });
    await page.waitForSelector("[role=menu]");
    await page.evaluate(() => {
      const { tabs } = window.tabStrip.now();
      window.tabStrip.change({ tabs: tabs.slice(1) });
    });
    await page.waitForTimeout(100);
    check("the menu closes with its tab", (await page.$("[role=menu]")) === null);
    await page.close();
  }

  // 실패한 명령은 줄 아래에 알린다. Delete 로 닫은 탭이 사라지면 그 자리의 탭이 포커스를 받는다.
  {
    const page = await open("three&fail");
    let s = await page.evaluate(read);
    await page.mouse.click(...middle(s.tabs[1]), { button: "middle" });
    await page.waitForSelector("[role=alert]");
    await page.screenshot({ path: join(shots, "failed-light.png") });
    await page.evaluate(() => document.querySelectorAll("[role=tab]")[1].focus());
    await page.keyboard.press("Delete");
    await page.evaluate(() => {
      const { tabs } = window.tabStrip.now();
      window.tabStrip.change({ tabs: [tabs[0], tabs[2]] });
    });
    await page.waitForTimeout(100);
    s = await page.evaluate(read);
    check("after Delete the next tab has the focus", s.focus === "welcome-1", s.focus);
    await page.close();
  }
  check("no page errors", errors.length === 0, errors);
  await browser.close();
  console.log(`${checks} checks, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})();
