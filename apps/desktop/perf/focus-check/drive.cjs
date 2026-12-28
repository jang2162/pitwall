// 포커스 검사 페이지(focus-check.tsx)를 헤드리스 WebKit 에서 키보드로 밟고 판정한다. 키는 Playwright 의 `page.keyboard` 로 페이지에
// 넣는다 — OS 에 키를 보내지 않아 화면 잠금 · 앞 창과 상관없다. 어느 playwright 로 열지 그 설치본 경로를 넘긴다.
//
//   node apps/desktop/perf/focus-check/drive.cjs <페이지 주소(index.html)> <playwright-core 경로> <스크린숏 폴더> <접두어> [webkit 실행 파일]
//
// 장면 · 테마마다 Tab · 화살표 · 마우스를 쓰고, 그때의 포커스 요소와 그 링(요소 자신의 `outline` · `box-shadow`, 또는 요소나 바로 위
// 감싸개의 겹 `::after` — ui/focus-ring.ts), 고른 행의 배경, 툴바의 Tab 멈춤 수 · 화살표가 옮긴 차례, accent 글자의 대비를 JSON 으로
// 찍는다. 스크린숏은 `<접두어>-<장면>-<단계>-<테마>.png`.
//
// 판정(`expectations` — 하나라도 어긋나면 그 줄들을 찍고 종료 1):
// - 목록 장면: Tab · 화살표 · 마우스 뒤 키 · 스크립트 포커스(`⌘1` 꼴)에 링이 있고, 마우스로 누를 때 · 목록 밖으로 나갔을 때 없다
// - 링 자리의 픽셀(스크린숏)이 고른 행 · 마우스 올린 행 위에서도 링 색이다 — 행 배경에 가려지지 않는다. `scroll` 장면은 목록을
//   스크롤한 뒤 위 변도 본다
// - 오른쪽 클릭 메뉴는 키로 옮긴 항목을 칠한다
// - 툴바 · 거르기 줄: Tab 멈춤 1개, 거르기 글 칸은 포커스 때 테두리가 accent, → 가 옆 항목으로, Home 이 첫 항목으로, 글 칸 안에서는 커서가 끝에 닿을 때까지 → 가 칸에 남고,
//   Tab 으로 나갔다 돌아오면 마지막 항목으로 온다
// - accent 글자의 대비 4.5:1 이상
// - 툴 윈도우(`header` 장면): 스크립트 포커스(`⌘1` 꼴)로 포커스 뿌리에 링이 있고, 링 상자가 머리를 품으며(머리 위 변이 링 위 변과
//   같은 자리), 링 위 변 · 머리 높이의 왼쪽 변 픽셀이 링 색이다 — 링이 머리까지 두른다(V1-46). 마우스로 내용을 누를 때는 없다
//
// 보지 않는 것: 이 일곱 장면 밖의 자리(focus-check.tsx 머리 주석), 스크롤바와 링의 겹침(헤드리스 WebKit 의 스크롤바는 겹쳐 그리는
// 꼴이라 앱과 다를 수 있다), 고해상도 화면(배율 1 로 찍는다).
const [url, pwPath, outDir, prefix, exe] = process.argv.slice(2);
const pw = require(pwPath);
const path = require("node:path");
const fs = require("node:fs");
const zlib = require("node:zlib");

fs.mkdirSync(outDir, { recursive: true });

/** 8비트 RGB · RGBA PNG(Playwright 의 스크린숏)를 풀어 픽셀을 읽는다. */
function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let bpp = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("PNG: only 8-bit, non-interlaced");
      bpp = { 2: 3, 6: 4 }[data[9]];
      if (!bpp) throw new Error(`PNG: color type ${data[9]}`);
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return (x, y) => {
    const i = Math.round(y) * stride + Math.round(x) * bpp;
    return [out[i], out[i + 1], out[i + 2]];
  };
}

const rgb = (c) =>
  c.startsWith("#")
    ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
    : (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
/** 계산된 색의 불투명도. `color-mix` 는 엔진에 따라 `rgba(…, a)` 나 `color(srgb … / a)` 다. */
const alphaOf = (c) => Number(c.match(/(?:\/|rgba\([^)]*,)\s*([\d.]+)\)$/)?.[1] ?? 1);
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 12);

/** 페이지 안에서 돈다: 포커스 요소와 그 표시. 링은 요소 자신의 outline · box-shadow, 또는 요소 · 바로 위 감싸개의 `::after` 테두리. */
function describeFocus() {
  const ringOf = (el) => {
    for (const host of [el, el.parentElement]) {
      if (!host) continue;
      const a = getComputedStyle(host, "::after");
      if (a.display !== "none" && a.content !== "none" && parseFloat(a.borderTopWidth) > 0) {
        const r = host.getBoundingClientRect();
        return {
          kind: host === el ? "after" : "frame-after",
          color: a.borderTopColor,
          width: a.borderTopWidth,
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        };
      }
    }
    const s = getComputedStyle(el);
    if (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) {
      const r = el.getBoundingClientRect();
      // 안쪽(offset 음수) outline 만 상자 안에 그려진다 — 픽셀은 그때만 읽는다.
      const rect =
        parseFloat(s.outlineOffset) < 0
          ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
          : undefined;
      return { kind: "outline", color: s.outlineColor, width: s.outlineWidth, rect };
    }
    if (s.boxShadow !== "none") return { kind: "box-shadow", shadow: s.boxShadow };
    return null;
  };
  const el = document.activeElement;
  const label =
    el.id ||
    el.getAttribute("aria-label") ||
    el.getAttribute("role") ||
    el.getAttribute("data-toolbar-action") ||
    el.getAttribute("data-run") ||
    (el.textContent || "").trim().slice(0, 24);
  const scene = document.querySelector("[data-scene]");
  const selected = scene?.querySelector('[aria-selected="true"]');
  const box = (e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  return {
    active: `${el.tagName.toLowerCase()}:${label}`,
    focusVisible: el.matches(":focus-visible"),
    ring: ringOf(el),
    borderColor: getComputedStyle(el).borderTopColor,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--pw-ui-accent").trim(),
    scrollTop: el.scrollTop,
    selectedRowBackground: selected ? getComputedStyle(selected).backgroundColor : null,
    selectedRect: selected ? box(selected) : null,
  };
}

/** 페이지 안에서 돈다: 목록(선택자)이나 그 감싸개에 링이 그려져 있는가. */
function listRing(selector) {
  const list = document.querySelector(selector);
  for (const host of [list, list.parentElement]) {
    const a = getComputedStyle(host, "::after");
    if (a.display !== "none" && a.content !== "none" && parseFloat(a.borderTopWidth) > 0)
      return true;
  }
  const s = getComputedStyle(list);
  return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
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
  const failures = [];
  for (const theme of ["light", "dark"]) {
    for (const scene of ["tree", "scroll", "commit", "db", "filter", "toolbar", "header"]) {
      const where = `${scene}-${theme}`;
      const expect = (ok, what) => {
        if (!ok) failures.push(`${where}: ${what}`);
      };
      const page = await browser.newPage({ viewport: { width: 1000, height: 460 } });
      page.on(
        "console",
        (m) => m.type() === "error" && console.error(`console(${scene}):`, m.text()),
      );
      await page.goto(`${url}?scene=${scene}&theme=${theme}`);
      await page.waitForFunction(() => document.title.startsWith("done"), null, { timeout: 60000 });
      if ((await page.title()) === "done FAIL") throw new Error(`scene ${scene} failed`);
      const steps = [];
      /** 지금 포커스를 적고 찍는다. 링이 있으면 그 왼쪽 변 · 위 변의 픽셀을 스크린숏에서 읽는다(`at` 의 세로 자리 — 기본은 고른 행). */
      const record = async (step, at) => {
        const r = { step, ...(await page.evaluate(describeFocus)) };
        const shot = await page.screenshot({
          path: path.join(outDir, `${prefix}-${scene}-${step}-${theme}.png`),
        });
        if (r.ring?.rect) {
          const px = decodePng(shot);
          const { left, top, right, bottom } = r.ring.rect;
          const row = at ?? r.selectedRect;
          if (
            row &&
            (row.top + row.bottom) / 2 > top + 2 &&
            (row.top + row.bottom) / 2 < bottom - 2
          )
            r.ringPixelOnRow = [1, 3].map((dx) => px(left + dx, (row.top + row.bottom) / 2));
          r.ringPixelTop = [1, 3].map((dy) => px((left + right) / 2, top + dy));
        }
        steps.push(r);
        return r;
      };
      const ringDrawn = (r) => r.ring !== null;
      /** 링 자리의 픽셀이 바로 안쪽의 바탕에 링 색을 섞은 것인가 — 행 배경에 가려지지 않았는가. 링은 강조색이고 반투명일 수 있다. */
      const ringVisibleOn = (r, key) => {
        if (r.ring?.color === undefined || r[key] === undefined) return false;
        const [drawn, under] = r[key];
        const alpha = alphaOf(r.ring.color);
        const mixed = rgb(r.accent).map((v, i) => v * alpha + under[i] * (1 - alpha));
        return near(drawn, mixed);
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
          seen.push({ key, active: (await page.evaluate(describeFocus)).active });
        }
        return seen;
      };

      if (scene === "tree" || scene === "scroll" || scene === "commit" || scene === "db") {
        const list = scene === "commit" ? "[data-commit-list]" : "[role=tree]";
        if (scene === "db")
          await page.waitForSelector('[data-row="connection"]', { timeout: 10000 });
        await tabTo(list);
        const tabIn = await record("tab-in");
        expect(tabIn.focusVisible && ringDrawn(tabIn), "Tab into the list draws no ring");
        await page.keyboard.press("ArrowDown");
        const arrow = await record("arrow");
        expect(ringDrawn(arrow), "arrow key in the list draws no ring");
        expect(ringVisibleOn(arrow, "ringPixelOnRow"), "ring is covered by the selected row");
        if (scene === "scroll") {
          for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowDown");
          // 가상 목록이 스크롤한 자리의 행을 그릴 때까지(고른 행이 다시 생기고 두 프레임).
          await page.waitForSelector('[data-scene] [aria-selected="true"]');
          await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
          );
          const scrolled = await record("scrolled");
          expect(scrolled.scrollTop > 0, "the list did not scroll");
          expect(
            !scrolled.ring?.rect || scrolled.ringPixelOnRow !== undefined,
            "the selected row is not drawn inside the list after scrolling",
          );
          expect(ringVisibleOn(scrolled, "ringPixelTop"), "ring top edge is gone after scrolling");
          expect(
            ringVisibleOn(scrolled, "ringPixelOnRow"),
            "ring is covered by the selected row after scrolling",
          );
        }
        // 마우스를 고르지 않은 행 위에 올린다 — 마우스 올린 행 배경도 링을 가리지 않는가(포커스는 키보드 것 그대로).
        const hoverRow = await page.evaluate((s) => {
          const rows = [...document.querySelectorAll(`${s} [aria-selected="false"]`)];
          const visible = rows.find((r) => {
            const b = r.getBoundingClientRect();
            const l = document.querySelector(s).getBoundingClientRect();
            return b.top > l.top + 4 && b.bottom < l.bottom - 4;
          });
          if (!visible) return null;
          const b = visible.getBoundingClientRect();
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
        }, list);
        if (hoverRow) {
          await page.mouse.move(
            (hoverRow.left + hoverRow.right) / 2,
            (hoverRow.top + hoverRow.bottom) / 2,
          );
          const hover = await record("hover", hoverRow);
          expect(ringVisibleOn(hover, "ringPixelOnRow"), "ring is covered by the hovered row");
        }
        await page.keyboard.press("Tab");
        const out = await record("tab-out");
        out.listRing = await page.evaluate(listRing, list);
        expect(!out.listRing, "the list keeps its ring after Tab moved focus out");
        // 마우스로 행을 누르면 링이 뜨지 않아야 한다(focus-visible). 그 뒤 화살표를 누르면 키보드 포커스로 바뀌는가.
        const row = await page.$(`${list} [aria-selected]`);
        if (row) {
          await row.click();
          const mouse = await record("mouse");
          expect(!ringDrawn(mouse), "a mouse click draws the ring");
          await page.keyboard.press("ArrowDown");
          const mouseKey = await record("mouse-then-key");
          expect(ringDrawn(mouseKey), "an arrow key after a mouse click draws no ring");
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
        const programmatic = await record("programmatic");
        expect(ringDrawn(programmatic), "script focus after a shortcut draws no ring");
        if (scene === "tree") {
          const item = await page.$("[role=treeitem]");
          await item.click({ button: "right" });
          await page.waitForSelector("[role=menu]");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          const r = await record("menu");
          r.menuItemBackground = await page.evaluate(
            () =>
              getComputedStyle(document.querySelector("[role=menuitem][data-focused]"))
                .backgroundImage,
          );
          // ui 의 메뉴는 고른 항목에 한 색의 그라데이션을 얹는다.
          expect(r.menuItemBackground !== "none", "the highlighted menu item has no background");
          await page.keyboard.press("Escape");
        }
      }
      if (scene === "filter" || scene === "toolbar") {
        if (scene === "toolbar")
          await page.waitForSelector("[data-run=picker]", { timeout: 10000 });
        const stops = await tabStops();
        steps.push({ step: "tab-stops", count: stops.length, stops });
        expect(stops.length === 1, `Tab stops ${stops.length}, expected 1`);
        await page.focus("#before");
        await page.keyboard.press("Tab");
        const tabIn = await record("tab-in");
        let moves;
        if (scene === "filter") {
          // 글 칸 안: 커서가 끝이 아니면 →는 커서만 옮긴다, 끝이면 다음 항목으로.
          expect(tabIn.active.startsWith("input:"), "Tab does not land on the filter field first");
          // 테두리는 `<input>` 을 감싼 상자(ui 의 입력)에 있고, 색은 짧은 전환 뒤에 다 바뀐다.
          const bordered = await page
            .waitForFunction(
              (accent) => {
                const probe = document.createElement("span");
                probe.style.color = accent;
                document.body.append(probe);
                const want = getComputedStyle(probe).color;
                probe.remove();
                let el = document.activeElement;
                while (el && getComputedStyle(el).borderTopWidth === "0px") el = el.parentElement;
                return el !== null && getComputedStyle(el).borderTopColor === want;
              },
              tabIn.accent,
              { timeout: 2000 },
            )
            .then(
              () => true,
              () => false,
            );
          expect(bordered, "the focused filter field has no accent border");
          await page.keyboard.press("Home");
          const caret = await arrows(["ArrowRight"]);
          steps.push({ step: "input-caret", moves: caret });
          expect(
            caret[0].active === tabIn.active,
            "→ inside the field left it before the caret reached the end",
          );
          await page.keyboard.press("End");
          const edge = await arrows(["ArrowRight"]);
          steps.push({ step: "input-edge", moves: edge });
          expect(
            edge[0].active !== tabIn.active,
            "→ at the end of the field did not move to the next item",
          );
          await record("arrow");
          moves = await arrows(["ArrowRight", "ArrowLeft", "End", "Home"]);
          steps.push({ step: "arrows", moves });
          const accent = await page.evaluate(accentText);
          steps.push({ step: "accent-text", items: accent });
          expect(accent.length > 0, "no accent text in the scene");
          for (const a of accent)
            expect(a.contrast >= 4.5, `accent text "${a.text}" at ${a.contrast} < 4.5`);
        } else {
          moves = await arrows([
            "ArrowRight",
            "ArrowRight",
            "ArrowRight",
            "ArrowRight",
            "ArrowRight",
            "ArrowLeft",
            "End",
            "Home",
          ]);
          steps.push({ step: "arrows", moves });
          expect(moves[0].active !== tabIn.active, "→ did not move to the next item");
          await page.keyboard.press("ArrowRight");
          const arrow = await record("arrow");
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          const back = await record("tab-back");
          expect(back.active === arrow.active, "Tab out and back does not return to the last item");
        }
        expect(moves.at(-1).active === tabIn.active, "Home does not go to the first item");
        const end = moves.find((m) => m.key === "End");
        expect(end.active !== tabIn.active, "End stays on the first item");
      }
      if (scene === "header") {
        const root = "[data-tool-window]";
        await page.waitForSelector("[data-tool-window-header]", { timeout: 10000 });
        const header = () =>
          page.evaluate(() => {
            const r = document.querySelector("[data-tool-window-header]").getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          });
        // 툴 윈도우 단축키(⌘1 — keymap/actions.ts `focusToolWindow`)처럼 키를 누른 뒤 스크립트로 포커스 뿌리에 포커스를 준다.
        await page.focus("#before");
        await page.evaluate((s) => {
          window.addEventListener(
            "keydown",
            () => requestAnimationFrame(() => document.querySelector(s).focus()),
            { once: true },
          );
        }, root);
        await page.keyboard.press("Meta+Digit1");
        await page.waitForTimeout(100);
        const head = await header();
        const programmatic = await record("programmatic", head);
        programmatic.header = head;
        expect(
          programmatic.active.startsWith("div:") && programmatic.focusVisible,
          "script focus did not land on the tool window root",
        );
        expect(ringDrawn(programmatic), "script focus on the tool window root draws no ring");
        const ring = programmatic.ring?.rect;
        expect(
          ring !== undefined && Math.abs(ring.top - head.top) <= 1 && ring.bottom > head.bottom,
          "the ring box does not hold the tool window header",
        );
        expect(
          ringVisibleOn(programmatic, "ringPixelTop"),
          "ring top edge is not drawn over the header",
        );
        expect(
          ringVisibleOn(programmatic, "ringPixelOnRow"),
          "ring left edge is not drawn beside the header",
        );
        // 마우스로 내용을 누르면 포커스는 뿌리로 가지만 링은 뜨지 않는다(focus-visible).
        await page.focus("#before");
        const content = await page.evaluate((h) => {
          const r = document.querySelector("[data-tool-window]").getBoundingClientRect();
          return { x: (r.left + r.right) / 2, y: (h.bottom + r.bottom) / 2 };
        }, head);
        await page.mouse.click(content.x, content.y);
        const mouse = await record("mouse");
        expect(mouse.active.startsWith("div:"), "a click on the content did not focus the root");
        expect(!ringDrawn(mouse), "a mouse click on the tool window draws the ring");
      }
      results[where] = steps;
      await page.close();
    }
  }
  console.log(JSON.stringify(results, null, 1));
  await browser.close();
  if (failures.length > 0) {
    console.error(`FAIL ${failures.length}:\n${failures.join("\n")}`);
    process.exit(1);
  }
  console.error(`PASS ${Object.keys(results).length} scenes`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
