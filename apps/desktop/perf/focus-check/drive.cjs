// 포커스 검사 페이지(focus-check.tsx)를 헤드리스 WebKit 에서 키보드로 밟는다. 키는 Playwright 의 `page.keyboard` 로 페이지에 넣는다 —
// OS 에 키를 보내지 않아 화면 잠금 · 앞 창과 상관없다. 저장소는 playwright 에 의존하지 않으므로 그 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/focus-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> <스크린숏 폴더> <접두어> [webkit 실행 파일]
//
// 장면 · 테마마다 Tab · 화살표를 누르고, 그때의 포커스 요소와 그 계산된 `outline` · `box-shadow` · `:focus-visible`, 고른 행의 배경,
// 툴바의 Tab 멈춤 수 · 화살표가 옮긴 차례, accent 글자의 대비를 JSON 으로 찍는다. 스크린숏은 `<접두어>-<장면>-<단계>-<테마>.png`.
// 판정하지 않는다 — 바꾸기 전 · 후 페이지를 각각 돌려 견준다(V1-45 보고서).
const [url, pwPath, outDir, prefix, exe] = process.argv.slice(2);
const pw = require(pwPath);
const path = require("node:path");
const fs = require("node:fs");

fs.mkdirSync(outDir, { recursive: true });

/** 페이지 안에서 돈다: 포커스 요소와 그 표시. */
function describeFocus() {
  const el = document.activeElement;
  const s = getComputedStyle(el);
  const label =
    el.id ||
    el.getAttribute("aria-label") ||
    el.getAttribute("role") ||
    el.getAttribute("data-toolbar-action") ||
    el.getAttribute("data-run") ||
    (el.textContent || "").trim().slice(0, 24);
  const scene = document.querySelector("[data-scene]");
  const selected = scene?.querySelector('[aria-selected="true"]');
  const ring =
    (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none";
  return {
    active: `${el.tagName.toLowerCase()}:${label}`,
    focusVisible: el.matches(":focus-visible"),
    outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} offset ${s.outlineOffset}`,
    boxShadow: s.boxShadow,
    ring,
    selectedRowBackground: selected ? getComputedStyle(selected).backgroundColor : null,
  };
}

/** 페이지 안에서 돈다: accent 글자(`text-ui-accent*` 클래스)의 색과 그 뒤 칠한 배경. */
function accentText() {
  const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) =>
    [r, g, b]
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const background = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] === 1))
        return getComputedStyle(e).backgroundColor;
    }
    return getComputedStyle(document.body).backgroundColor;
  };
  const out = [];
  for (const el of document.querySelectorAll("[data-scene] [class*='text-ui-accent']")) {
    const color = getComputedStyle(el).color;
    const bg = background(el);
    const [a, b] = [lum(parse(color)), lum(parse(bg))].sort((x, y) => y - x);
    out.push({
      text: (el.textContent || "").trim().slice(0, 20),
      classes: [...el.classList].filter((c) => c.includes("accent")).join(" "),
      color,
      background: bg,
      contrast: Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100,
    });
  }
  return out;
}

(async () => {
  const browser = await pw.webkit.launch({ headless: true, ...(exe && { executablePath: exe }) });
  const results = {};
  for (const theme of ["light", "dark"]) {
    for (const scene of ["tree", "commit", "db", "filter", "toolbar"]) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 460 } });
      page.on(
        "console",
        (m) => m.type() === "error" && console.error(`console(${scene}):`, m.text()),
      );
      await page.goto(`${url}?scene=${scene}&theme=${theme}`);
      await page.waitForFunction(() => document.title.startsWith("done"), null, { timeout: 60000 });
      if ((await page.title()) === "done FAIL") throw new Error(`scene ${scene} failed`);
      const steps = [];
      const record = async (step, shot = true) => {
        const r = { step, ...(await page.evaluate(describeFocus)) };
        steps.push(r);
        if (shot)
          await page.screenshot({
            path: path.join(outDir, `${prefix}-${scene}-${step}-${theme}.png`),
          });
        return r;
      };
      /** 포커스가 그 선택자에 들 때까지 Tab(최대 40번). */
      const tabTo = async (selector) => {
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press("Tab");
          if (await page.evaluate((s) => document.activeElement.matches(s), selector)) return i + 1;
        }
        throw new Error(`${scene}: Tab never reached ${selector}`);
      };
      /** #before 에서 #after 까지 Tab 멈춤을 센다. */
      const tabStops = async () => {
        await page.focus("#before");
        const stops = [];
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press("Tab");
          const d = await page.evaluate(describeFocus);
          if (d.active === "button:after") break;
          stops.push(d.active);
        }
        return stops;
      };
      /** 화살표를 차례로 누르며 포커스가 간 자리. */
      const arrows = async (keys) => {
        const seen = [];
        for (const key of keys) {
          await page.keyboard.press(key);
          seen.push(`${key}→${(await page.evaluate(describeFocus)).active}`);
        }
        return seen;
      };

      if (scene === "tree" || scene === "commit" || scene === "db") {
        const list = scene === "commit" ? "[data-commit-list]" : "[role=tree]";
        if (scene === "db")
          await page.waitForSelector('[data-row="connection"]', { timeout: 10000 });
        await tabTo(list);
        await record("tab-in");
        await page.keyboard.press("ArrowDown");
        await record("arrow");
        await page.keyboard.press("Tab");
        const out = await record("tab-out");
        out.listOutline = await page.evaluate((s) => {
          const st = getComputedStyle(document.querySelector(s));
          return `${st.outlineStyle} ${st.outlineWidth}`;
        }, list);
        // 마우스로 행을 누르면 링이 뜨지 않아야 한다(focus-visible). 그 뒤 화살표를 누르면 키보드 포커스로 바뀌는가.
        const row = await page.$(`${list} [aria-selected]`);
        if (row) {
          await row.click();
          await record("mouse");
          await page.keyboard.press("ArrowDown");
          await record("mouse-then-key");
        }
        // 툴 윈도우 단축키(⌘1 — keymap/actions.ts `focusToolWindow`)처럼 키를 누른 뒤 스크립트로 포커스를 옮긴다.
        await page.focus("#after");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await page.evaluate((s) => {
          window.addEventListener(
            "keydown",
            () => requestAnimationFrame(() => document.querySelector(s).focus()),
            { once: true },
          );
        }, list);
        await page.keyboard.press("Meta+Digit1");
        await page.waitForTimeout(100);
        await record("programmatic");
        if (scene === "tree") {
          const item = await page.$("[role=treeitem]");
          await item.click({ button: "right" });
          await page.waitForSelector("[role=menu]");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          const r = await record("menu");
          r.menuItemBackground = await page.evaluate(
            () =>
              getComputedStyle(document.querySelector("[role=menuitem][data-highlighted]"))
                .backgroundColor,
          );
          await page.keyboard.press("Escape");
        }
      }
      if (scene === "filter" || scene === "toolbar") {
        if (scene === "toolbar")
          await page.waitForSelector("[data-run=picker]", { timeout: 10000 });
        const stops = await tabStops();
        steps.push({ step: "tab-stops", count: stops.length, stops });
        await page.focus("#before");
        await page.keyboard.press("Tab");
        await record("tab-in");
        if (scene === "filter") {
          // 글 칸 안: 커서가 끝이 아니면 →는 커서만 옮긴다, 끝이면 다음 항목으로.
          await page.keyboard.press("Home");
          steps.push({ step: "input-caret", moves: await arrows(["ArrowRight"]) });
          steps.push({ step: "input-edge", moves: await arrows(["ArrowRight", "ArrowRight"]) });
          await record("arrow");
          steps.push({
            step: "arrows",
            moves: await arrows(["ArrowRight", "ArrowRight", "ArrowLeft", "End", "Home"]),
          });
          steps.push({ step: "accent-text", items: await page.evaluate(accentText) });
        } else {
          steps.push({
            step: "arrows",
            moves: await arrows([
              "ArrowRight",
              "ArrowRight",
              "ArrowRight",
              "ArrowRight",
              "ArrowRight",
              "ArrowLeft",
              "End",
              "Home",
            ]),
          });
          await page.keyboard.press("ArrowRight");
          await record("arrow");
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          await record("tab-back");
        }
      }
      results[`${scene}-${theme}`] = steps;
      await page.close();
    }
  }
  console.log(JSON.stringify(results, null, 1));
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
