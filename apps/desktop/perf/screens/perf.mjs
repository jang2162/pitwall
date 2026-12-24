// 지은 앱 둘의 속도를 번갈아 잰다. 한 번에 한 창만 띄우고, 판마다 차례를 뒤집어 옆에서 도는 일의 영향을 고르게 받게 한다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/perf.mjs <전> <후> [--engine chromium|webkit] [--rounds 6]
//
// - 「일」 은 메인 스레드가 쓴 시간(ms, Chromium 의 `TaskDuration`) — 부하에 덜 흔들린다. WebKit 에는 없다.
// - 「끊김」 은 25 ms 를 넘긴 프레임의 비율(%), 「키」 는 누른 뒤 다음 그림까지(ms).

import { parseArgs } from "node:util";

import { openWindow, playwright, runAction, serve, stackDialogs } from "./browser.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    engine: { type: "string", default: "chromium" },
    rounds: { type: "string", default: "6" },
    only: { type: "string" },
  },
});

const median = (list) => {
  const s = list.toSorted((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** 페이지 안의 프레임 재기를 켜고, `stop` 이 끊긴 비율을 낸다. */
async function frames(page) {
  await page.evaluate(() => {
    const f = (window.__frames = { list: [], on: true });
    let last = performance.now();
    const tick = (now) => {
      f.list.push(now - last);
      last = now;
      if (f.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () =>
    page.evaluate(() => {
      const f = window.__frames;
      f.on = false;
      const list = f.list.slice(1);
      return (list.filter((t) => t > 25).length / Math.max(1, list.length)) * 100;
    });
}

/** 키 하나를 누르고 그다음 그림까지. */
async function keys(page, list) {
  await page.evaluate(() => {
    window.__keys = [];
    addEventListener(
      "keydown",
      () => {
        const at = performance.now();
        requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - at)));
      },
      true,
    );
  });
  for (const key of list) {
    await page.keyboard.press(key);
    await page.waitForTimeout(25);
  }
  return page.evaluate(() => {
    const s = window.__keys.toSorted((a, b) => a - b);
    return { key: s[Math.floor(s.length / 2)], key95: s[Math.floor(s.length * 0.95)] };
  });
}

const tree = (page) => page.getByRole("treeitem", { name: /README\.md/ }).waitFor();

/** 이름 → { open, run }. `run` 만 잰다. */
const JOBS = {
  "프로젝트 창 열기": { kind: "project", whole: true, open: tree },
  "설정 창 열기": {
    kind: "settings",
    whole: true,
    open: (p) => p.getByText("update.channel").waitFor(),
  },
  "설정 창 굴리기": {
    kind: "settings",
    open: (p) => p.getByText("update.channel").waitFor(),
    run: async (p) => {
      await p.mouse.move(700, 500);
      for (let i = 0; i < 40; i += 1) {
        await p.mouse.wheel(0, i < 20 ? 200 : -200);
        await p.waitForTimeout(16);
      }
    },
  },
  "에디터에 글자 치기": {
    kind: "project",
    open: async (p) => {
      await tree(p);
      await p.getByRole("treeitem", { name: "src", exact: true }).dblclick();
      await p.getByRole("treeitem", { name: /InvoiceService/ }).dblclick();
      await p.locator(".cm-line").first().waitFor();
      await p.locator(".cm-content").first().click();
    },
    run: (p) =>
      keys(
        p,
        [..."val total = service.total(listOf(1, 2, 3)) and so on"].map((c) =>
          c === " " ? "Space" : c,
        ),
      ),
  },
  "커밋 목록 1만 줄 굴리기": {
    kind: "project",
    data: { manyChanges: 10_000 },
    open: commitList,
    run: async (p) => {
      for (let i = 0; i < 60; i += 1) {
        await p.mouse.wheel(0, 400);
        await p.waitForTimeout(16);
      }
    },
  },
  "커밋 목록 화살표로 고르기": {
    kind: "project",
    data: { manyChanges: 10_000 },
    open: async (p) => {
      await commitList(p);
      await p.locator("[data-commit-item]").first().click();
      await p.locator("[data-commit-list]").focus();
    },
    run: (p) => keys(p, Array(40).fill("ArrowDown")),
  },
  "액션 찾기에 글자 치기": {
    kind: "project",
    open: async (p) => {
      await tree(p);
      await runAction(p, "action.find");
      await p.getByRole("dialog").waitFor();
    },
    run: (p) => keys(p, [..."toolwindowtoolwindow"]),
  },
  "단추 훑기": {
    kind: "project",
    open: tree,
    run: async (p) => {
      const boxes = await p.evaluate(() =>
        [...document.querySelectorAll("button")]
          .filter((b) => b.offsetParent)
          .map((b) => b.getBoundingClientRect())
          .map((r) => [r.x + r.width / 2, r.y + r.height / 2]),
      );
      for (let round = 0; round < 3; round += 1)
        for (const [x, y] of boxes) {
          await p.mouse.move(x, y);
          await p.waitForTimeout(8);
        }
    },
  },
  "우클릭 메뉴 여닫기": { kind: "project", open: tree, run: menus },
  "우클릭 메뉴 여닫기, 창 위의 창을 닫은 뒤": {
    kind: "project",
    open: async (p) => {
      await tree(p);
      await stackDialogs(p);
    },
    run: menus,
  },
  "패널 폭 끌기": {
    kind: "project",
    open: tree,
    run: async (p) => {
      const sash = p.locator(".dv-sash").first();
      const box = await sash.boundingBox();
      await p.mouse.move(box.x + 2, 300);
      await p.mouse.down();
      for (let i = 0; i < 60; i += 1) {
        await p.mouse.move(box.x + 2 + (i < 30 ? i : 60 - i) * 5, 300);
        await p.waitForTimeout(16);
      }
      await p.mouse.up();
    },
  },
};

async function menus(page) {
  for (let i = 0; i < 6; i += 1) {
    await page.getByRole("treeitem", { name: /README\.md/ }).click({ button: "right" });
    await page.getByRole("menu").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
  }
}

async function commitList(page) {
  await tree(page);
  await runAction(page, "toolWindow.commit");
  await page.locator("[data-commit-item]").first().waitFor();
  await runAction(page, "toolWindow.structure");
  await page.locator("[data-commit-list]").hover();
}

async function measure(browser, base, job) {
  const started = performance.now();
  const page = await openWindow(browser, base, job.kind, { data: job.data, motion: true });
  page.setDefaultTimeout(20_000);
  const cdp = values.engine === "chromium" ? await page.context().newCDPSession(page) : undefined;
  await cdp?.send("Performance.enable");
  const work = async () =>
    cdp
      ? (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration")
          .value * 1000
      : undefined;
  await job.open(page);
  if (job.whole) {
    const result = { 보이기까지: performance.now() - started };
    await page.waitForTimeout(300);
    if (cdp) result.일 = await work();
    await page.context().close();
    return result;
  }
  await page.waitForTimeout(400);
  const before = await work();
  const stop = await frames(page);
  const extra = await job.run(page);
  const result = { 끊김: await stop() };
  if (cdp) result.일 = (await work()) - before;
  if (extra) Object.assign(result, { 키: extra.key, "키 95%": extra.key95 });
  await page.context().close();
  return result;
}

const servers = await Promise.all(positionals.map(serve));
const browser = await playwright()[values.engine].launch({ headless: true });
const names = values.only?.split(",") ?? Object.keys(JOBS);
console.log(
  `${values.engine}, ${values.rounds}판\n\n| 동작 | 값 | 전 | 후 | 차이 |\n| --- | --- | --- | --- | --- |`,
);
for (const name of names) {
  const seen = [{}, {}];
  for (let round = 0; round < Number(values.rounds); round += 1)
    for (const side of round % 2 ? [1, 0] : [0, 1]) {
      const got = await measure(browser, servers[side].url, JOBS[name]);
      for (const [key, value] of Object.entries(got)) (seen[side][key] ??= []).push(value);
    }
  for (const key of Object.keys(seen[0])) {
    const [a, b] = seen.map((s) => median(s[key]));
    const diff = a < 1 && b < 1 ? "같음" : `${b >= a ? "+" : ""}${Math.round((b / a - 1) * 100)}%`;
    console.log(`| ${name} | ${key} | ${a.toFixed(1)} | ${b.toFixed(1)} | ${diff} |`);
  }
}
await browser.close();
for (const s of servers) s.close();
