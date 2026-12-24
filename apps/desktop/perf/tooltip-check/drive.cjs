// 툴팁 검사 페이지(tooltip-check.tsx)를 헤드리스 WebKit 에서 마우스 · 키보드로 밟고 판정한다. 입력은 Playwright 의 `page.mouse` ·
// `page.keyboard` 로 페이지에 넣는다 — OS 에 보내지 않아 화면 잠금 · 앞 창과 상관없다. 저장소는 playwright 에 의존하지 않으므로 그
// 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/tooltip-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> <스크린숏 폴더> [webkit 실행 파일]
//
// 라이트 · 다크를 나란히 본다(하나라도 어긋나면 그 줄들을 찍고 종료 1):
// - 마우스를 올리고 300 ms 에는 없고 1 s 안에 뜬다(10-ui §5.1 「호버 0.5s」). 글은 이름 + 단축키, 몸은 패널 · 테두리 · 글자 토큰,
//   단축키는 흐린 글자 토큰이다
// - 떠 있는 동안 옆 단추로 옮기면 곧바로(200 ms 안) 그 단추의 툴팁이 뜬다
// - 꺼진 단추에도 뜬다(앱의 WebKit 은 꺼진 단추에도 pointer 사건을 보낸다)
// - 왼쪽 가장자리 바의 툴팁은 단추 오른쪽에, 오른쪽 위 · 아래 모서리 단추의 툴팁은 창 안에 있다(아래 모서리는 위로 뒤집힌다)
// - 뜨기 전에 눌러 붙잡거나 끌면 놓을 때까지 뜨지 않는다
// - 진짜 메뉴(⋮)를 마우스로 닫으면(항목 고르기 · 바깥 누르기) 포커스가 ⋮ 로 돌아와도 뜨지 않는다. 키로 닫으면 뜨고, 다른 곳을
//   누르거나 마우스를 움직이면 사라진다
// - 떠 있어도 Esc 한 번에 검색 팝업(마우스 · 포커스로 뜬 것) · CodeMirror 자동완성이 닫힌다
// - Tab 포커스에는 곧바로 뜬다
// - CodeMirror 거터의 DOM 단추에도 뜬다. 인증서 오류 행의 툴팁은 까닭 · 할 일 · 드라이버의 글을 줄마다 보인다
// - 양옆이 좁은 넓은 인증서 오류 행에서도 창 안에 있고 그 행의 글 · 단추를 덮지 않는다. 80줄 글은 창 안에서 온전한 줄로 잘린다
// - 테마 전환기의 고른 칸만 `ui.activeBackground` 로 칠해진다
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
  const check = async (theme) => {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    page.setDefaultTimeout(5000);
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

    const text = async () => (await tip())?.text ?? null;
    const center = async (sel) => {
      const b = await box(sel);
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const expect = (what, got, want) => {
      seen[what] = got;
      if (got !== want) fail(`${what}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
    };

    // 누르고 있기 · 끌기
    await away();
    await page.mouse.move(...(await center("drag")));
    await page.waitForTimeout(200);
    await page.mouse.down();
    await page.waitForTimeout(700);
    expect("held", await text(), null);
    const [dx, dy] = await center("drag");
    for (let i = 1; i <= 5; i++) await page.mouse.move(dx + i, dy);
    await page.waitForTimeout(700);
    expect("dragged", await text(), null);
    await page.mouse.up();

    // 진짜 메뉴
    const menu = page.locator('[data-check="menu-item"]');
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute("data-check") ?? null);
    const openMenu = async () => {
      await away();
      await page.mouse.click(...(await center("menu")));
      await menu.waitFor();
    };
    const closed = async () => {
      await menu.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("data-check") === "menu",
      );
      await page.waitForTimeout(700);
    };
    // 새로 연 페이지에서 밟는다 — WebKit 은 앞서 마우스로 단추를 누른 적이 있으면 돌아온 포커스를 `:focus-visible` 이 아니라 해서,
    // 그것으로 가르는 툴팁의 결함(다시 뜬다)이 가려진다.
    const fresh = async () => {
      await page.reload();
      await page.waitForFunction(() => document.title === "ready");
    };
    await fresh();
    await openMenu();
    await menu.click();
    await closed();
    expect("menu closed by choosing an item", await text(), null);
    await fresh();
    await openMenu();
    await page.mouse.click(...(await center("blank")));
    await closed();
    expect("menu closed by a click outside", await text(), null);
    for (const how of ["move", "press"]) {
      await openMenu();
      await page.mouse.move(...(await center("blank")));
      await page.keyboard.press("Escape");
      await closed();
      expect(`menu closed by Escape, then ${how}: before`, await text(), "Options");
      if (how === "move") await page.mouse.move(420, 470);
      else {
        // 마우스가 있는 그 자리에서 누른다 — 움직임이 아니라 누름이 닫는다.
        await page.mouse.down();
        await page.mouse.up();
      }
      expect(`menu closed by Escape, then ${how}: after`, await text(), null);
    }

    // Esc 한 번에 검색 팝업까지
    const toggle = page.locator('[data-check="popup-toggle"]');
    for (const by of ["hover", "focus"]) {
      await away();
      await page.locator('[data-check="open-popup"]').click();
      await toggle.waitFor();
      if (by === "hover") await hoverAndTime("popup-toggle");
      else await page.keyboard.press("Shift+Tab");
      expect(`popup, tooltip by ${by}`, await text(), "Match case");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      expect(`popup after one Escape (${by})`, await toggle.count(), 0);
      expect(`tooltip after one Escape (${by})`, await text(), null);
    }

    // Esc 한 번에 자동완성까지
    await away();
    const completion = page.locator(".cm-tooltip-autocomplete");
    await page.locator('[data-check="complete"]').click();
    await completion.waitFor();
    await hoverAndTime("next");
    expect("completion, tooltip on another icon", await text(), "Debug");
    expect("completion open", await completion.count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    expect("completion after one Escape", await completion.count(), 0);

    // DOM 으로 만든 단추 · 여러 줄 글
    await away();
    await hoverAndTime("gutter");
    expect("gutter button", await text(), "Revert");
    await away();
    const alert = await page.locator('[data-check="tls"] [role=alert]').boundingBox();
    await page.mouse.move(alert.x + 20, alert.y + alert.height / 2);
    await page.waitForTimeout(700);
    const tls = await tip();
    seen.tls = tls;
    const lines = tls?.text.split("\n") ?? [];
    if (lines.length !== 3 || lines[2] !== "invalid peer certificate: UnknownIssuer")
      fail(`tls: ${JSON.stringify(lines)}`);
    if (!tls || !within(tls) || tls.rect.bottom - tls.rect.top < 50)
      fail(`tls: not shown on its own lines ${JSON.stringify(tls?.rect)}`);
    await page.screenshot({ path: path.join(outDir, `tooltip-tls-${theme}.png`) });

    // 양옆에 자리가 없는 넓은 행: 창 안에 있고, 그 행의 글 · 단추를 덮지 않는다
    const overlaps = (t, b) =>
      t.rect.left < b.x + b.width &&
      t.rect.right > b.x &&
      t.rect.top < b.y + b.height &&
      t.rect.bottom > b.y;
    for (const part of ["[role=alert]", "[data-testid=db-tls-problem-detail]"]) {
      await away();
      const at = await page.locator(`[data-check="wide"] ${part}`).boundingBox();
      await page.mouse.move(at.x + 20, at.y + 8);
      await page.waitForTimeout(700);
      const wide = await tip();
      const row = await box("wide");
      seen[`wide ${part}`] = wide && { ...wide.rect, side: wide.side };
      if (!wide) fail(`wide ${part}: no tooltip`);
      else {
        if (!within(wide)) fail(`wide ${part}: outside the window ${JSON.stringify(wide.rect)}`);
        if (overlaps(wide, row)) fail(`wide ${part}: covers its row ${JSON.stringify(wide.rect)}`);
      }
      await page.screenshot({
        path: path.join(
          outDir,
          `tooltip-wide-${part.includes("alert") ? "reason" : "detail"}-${theme}.png`,
        ),
      });
    }

    // 80줄 글: 창 안에 있고, 온전한 줄에서 잘려 「…」 가 보인다
    await away();
    await hoverAndTime("long");
    await page.waitForTimeout(100);
    const long = await tip();
    const cut = await page.evaluate(() => {
      const label = document.querySelector("[data-pw-tooltip-label]");
      const line = Number.parseFloat(getComputedStyle(label).lineHeight);
      return {
        lines: label.clientHeight / line,
        hidden: label.scrollHeight > label.clientHeight,
        clamp: getComputedStyle(label).webkitLineClamp,
      };
    });
    seen.long = { ...long.rect, side: long.side, ...cut };
    if (!within(long)) fail(`long: outside the window ${JSON.stringify(long.rect)}`);
    if (overlaps(long, await box("long"))) fail("long: covers its button");
    // `-webkit-line-clamp` 가 자른 줄에만 WebKit 이 「…」 를 그린다 — 보이는 줄 수가 그 값과 같아야 한다.
    if (!cut.hidden || String(cut.lines) !== cut.clamp)
      fail(`long: not cut at a whole line with an ellipsis ${JSON.stringify(cut)}`);
    await page.screenshot({ path: path.join(outDir, `tooltip-long-${theme}.png`) });

    // 테마 전환기의 칠
    await away();
    const painted = await page.evaluate(
      (active) =>
        [...document.querySelectorAll("[role=radiogroup] [role=radio]")]
          .map((b, i) => [b, `theme-${["system", "light", "dark"][i]}`])
          .filter(([b]) => getComputedStyle(b).backgroundColor === active)
          .map(([, name]) => name)
          .join(),
      tokens.active,
    );
    expect("painted theme", painted, `theme-${theme}`);

    // Tab 포커스. WebKit 은 macOS 기본값대로 단추를 Tab 으로 밟지 않아 tabindex 를 준다.
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const b of document.querySelectorAll("button[data-check]"))
        b.setAttribute("tabindex", "0");
    });
    await page.locator('[data-check="blank"]').click();
    await page.keyboard.press("Shift+Tab");
    expect("tab focus on", await focused(), "drag");
    expect("tab focus", await text(), "Drag me");
    await page.screenshot({ path: path.join(outDir, `tooltip-focus-${theme}.png`) });
    await page.close();
  };
  await Promise.all(
    ["light", "dark"].map((theme) =>
      // 앞의 어긋남 때문에 다음 장면을 밟지 못한 것도 어긋남으로 남긴다.
      check(theme).catch((e) => failures.push(`${theme} stopped: ${String(e).split("\n")[0]}`)),
    ),
  );
  await browser.close();
  console.log(JSON.stringify({ failures, report }, null, 1));
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
