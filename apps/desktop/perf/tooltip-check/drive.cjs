// 툴팁 검사 페이지(tooltip-check.tsx)를 헤드리스 WebKit 에서 마우스 · 키보드로 밟고 판정한다. 입력은 Playwright 의 `page.mouse` ·
// `page.keyboard` 로 페이지에 넣는다 — OS 에 보내지 않아 화면 잠금 · 앞 창과 상관없다. 저장소는 playwright 에 의존하지 않으므로 그
// 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/tooltip-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> <스크린숏 폴더> [webkit 실행 파일]
//
// 라이트 · 다크마다 본다(하나라도 어긋나면 그 줄들을 찍고 종료 1):
// - 마우스를 올리고 300 ms 에는 없고 1 s 안에 뜬다(10-ui §5.1 「호버 0.5s」). 글은 이름 + 단축키, 몸은 패널 · 테두리 · 글자 토큰,
//   단축키는 흐린 글자 토큰이다
// - 떠 있는 동안 옆 단추로 옮기면 곧바로(200 ms 안) 그 단추의 툴팁이 뜬다
// - 꺼진 단추에도 뜬다(앱의 WebKit 은 꺼진 단추에도 pointer 사건을 보낸다)
// - 왼쪽 가장자리 바의 툴팁은 단추 오른쪽에, 오른쪽 위 · 아래 모서리 단추의 툴팁은 창 안에 있다(아래 모서리는 위로 뒤집힌다)
// - Tab 포커스에는 곧바로 뜨고, 단추를 마우스로 누른 뒤 스크립트로 옮긴 포커스에는 뜨지 않는다
// 스크린숏은 `<폴더>/tooltip-<장면>-<테마>.png`.
const [url, pwPath, outDir, exe] = process.argv.slice(2);
const pw = require(pwPath);
const path = require("node:path");
const fs = require("node:fs");

fs.mkdirSync(outDir, { recursive: true });

const failures = [];
const report = {};

(async () => {
  const browser = await pw.webkit.launch({ headless: true, ...(exe && { executablePath: exe }) });
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    page.on("console", (m) => m.type() === "error" && console.error("console:", m.text()));
    await page.goto(`${url}?theme=${theme}`);
    await page.waitForFunction(() => document.title === "ready");
    const tokens = await page.evaluate(() => window.__tooltipTokens);
    const seen = (report[theme] = {});
    const fail = (what) => failures.push(`${theme} ${what}`);

    const box = (sel) => page.locator(`[data-check="${sel}"]`).boundingBox();
    const tip = () =>
      page.evaluate(() => {
        const el = document.querySelector("[data-pw-tooltip]");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const key = el.querySelector("[data-pw-tooltip-shortcut]");
        return {
          text: el.textContent,
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
          background: s.backgroundColor,
          border: s.borderTopColor,
          color: s.color,
          shortcutColor: key ? getComputedStyle(key).color : null,
          side: el.getAttribute("data-side"),
        };
      });
    const away = async () => {
      await page.mouse.move(400, 480);
      await page.waitForFunction(() => !document.querySelector("[data-pw-tooltip]"));
      // skipDelayDuration(300 ms)을 넘겨 다음 올림이 다시 지연을 갖게 한다.
      await page.waitForTimeout(400);
    };
    /** 마우스를 올리고 툴팁이 뜰 때까지 걸린 시간(ms). 1.5 s 안에 안 뜨면 null. */
    const hoverAndTime = async (sel) => {
      const b = await box(sel);
      const start = Date.now();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      try {
        await page.waitForFunction(() => document.querySelector("[data-pw-tooltip]"), null, {
          timeout: 1500,
          polling: 20,
        });
      } catch {
        return null;
      }
      return Date.now() - start;
    };
    const within = (t) =>
      t.rect.left >= 0 && t.rect.top >= 0 && t.rect.right <= 800 && t.rect.bottom <= 500;

    // 지연 · 글 · 색
    await away();
    const r = await box("run");
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.waitForTimeout(300);
    if (await tip()) fail("run: shown before 300 ms");
    await away();
    const delay = await hoverAndTime("run");
    seen.runDelayMs = delay;
    if (delay === null || delay < 400 || delay > 1000)
      fail(`run: shown after ${delay} ms (want 0.5 s)`);
    const run = await tip();
    seen.run = run;
    if (run) {
      if (run.text !== "Run⌃R") fail(`run: text ${JSON.stringify(run.text)}`);
      if (run.background !== tokens.panel)
        fail(`run: background ${run.background} != ${tokens.panel}`);
      if (run.border !== tokens.border) fail(`run: border ${run.border} != ${tokens.border}`);
      if (run.color !== tokens.foreground)
        fail(`run: text color ${run.color} != ${tokens.foreground}`);
      if (run.shortcutColor !== tokens.muted)
        fail(`run: shortcut color ${run.shortcutColor} != ${tokens.muted}`);
      if (!within(run)) fail("run: outside the window");
    }
    await page.screenshot({ path: path.join(outDir, `tooltip-run-${theme}.png`) });

    // 옆 단추로 옮기면 곧바로
    const n = await box("next");
    const t0 = Date.now();
    await page.mouse.move(n.x + n.width / 2, n.y + n.height / 2);
    await page
      .waitForFunction(
        () => document.querySelector("[data-pw-tooltip]")?.textContent === "Debug",
        null,
        { timeout: 1500, polling: 20 },
      )
      .catch(() => fail("next: Debug tooltip never showed"));
    seen.nextMs = Date.now() - t0;
    if (seen.nextMs > 200) fail(`next: shown after ${seen.nextMs} ms (want at once)`);

    // 꺼진 단추
    await away();
    seen.disabledDelayMs = await hoverAndTime("disabled");
    const disabled = await tip();
    if (disabled?.text !== "Nothing is running")
      fail(`disabled: ${JSON.stringify(disabled?.text)}`);

    // 가장자리
    for (const sel of ["bar", "top-right", "bottom-right"]) {
      await away();
      const ms = await hoverAndTime(sel);
      const t = await tip();
      const b = await box(sel);
      seen[sel] = t && { ...t.rect, side: t.side };
      if (ms === null || !t) {
        fail(`${sel}: no tooltip`);
        continue;
      }
      if (!within(t)) fail(`${sel}: outside the window ${JSON.stringify(t.rect)}`);
      if (sel === "bar" && t.rect.left < b.x + b.width) fail("bar: not to the right of the button");
      if (sel === "bottom-right" && t.rect.bottom > b.y) fail("bottom-right: not flipped above");
      await page.screenshot({ path: path.join(outDir, `tooltip-${sel}-${theme}.png`) });
    }

    // 키보드 포커스 · 스크립트 포커스
    await away();
    // 메뉴를 마우스로 고른 뒤 포커스가 트리거로 돌아오는 꼴: 단추를 누른 뒤 스크립트가 다른 단추로 포커스를 옮긴다. (빈자리를 누른
    // 뒤의 스크립트 포커스는 WebKit 이 focus-visible 로 쳐 뜬다 — 키로 온 것과 가르지 못한다.)
    await page.locator('[data-check="next"]').click();
    await page.evaluate(() => document.querySelector('[data-check="script"]').focus());
    await page.waitForTimeout(700);
    seen.scriptFocus = (await tip())?.text ?? null;
    if (seen.scriptFocus === "Script focus") fail("script focus after clicking a button: shown");
    // 키보드로 옮긴 포커스(focus-visible). WebKit 은 macOS 기본값대로 단추를 Tab 으로 밟지 않아 tabindex 를 준다.
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const b of document.querySelectorAll("button[data-check]"))
        b.setAttribute("tabindex", "0");
    });
    await page.locator('[data-check="blank"]').click();
    await page.keyboard.press("Shift+Tab");
    const t1 = Date.now();
    const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-check"));
    await page
      .waitForFunction(() => document.querySelector("[data-pw-tooltip]"), null, {
        timeout: 1000,
        polling: 20,
      })
      .catch(() => {});
    seen.tabFocus = { on: focused, text: (await tip())?.text ?? null, ms: Date.now() - t1 };
    if (!seen.tabFocus.text) fail(`tab focus on ${focused}: no tooltip`);
    else if (seen.tabFocus.ms > 150) fail(`tab focus: shown after ${seen.tabFocus.ms} ms`);
    await page.screenshot({ path: path.join(outDir, `tooltip-focus-${theme}.png`) });
    await page.close();
  }
  await browser.close();
  console.log(JSON.stringify({ failures, report }, null, 1));
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
