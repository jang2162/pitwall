// 크기가 바뀐 것을 잰다: 도구 줄의 높이 · 목록에 보이는 줄 수 · 좁은 폭에서 단추 줄이 넘치거나 꺾이는지. JSON 을 찍는다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/measure.mjs <지은 앱 폴더> [<비교할 폴더>]

import { openWindow, playwright, runAction, serve } from "./browser.mjs";
import { SCENES } from "./scenes.mjs";

/** 장면마다 잴 것. 페이지 안에서 돌아 { 이름: 값 } 을 낸다. */
const PROBES = {
  "project-main": () => {
    const px = (el) => (el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null);
    const tree = document.querySelector("[role=tree]");
    const [head, bar] = headAndBar("projectView") ?? [];
    function headAndBar() {
      const root = tree.closest("[data-tool-window]") ?? tree.closest(".dv-view");
      return [...root.querySelectorAll("button")]
        .map((b) => b.parentElement)
        .filter((v, i, a) => a.indexOf(v) === i);
    }
    return {
      "탭 줄": px(document.querySelector(".tab-strip")),
      "프로젝트 툴바": px(document.querySelector("[data-toolbar]")),
      "툴 윈도우 머리": px(head),
      "프로젝트 트리의 도구 줄": px(bar),
      "프로젝트 트리에 보이는 줄": Math.floor(tree.clientHeight / 22),
    };
  },
  "tw-commit": () => {
    const list = document.querySelector("[data-commit-list]");
    const toolbar = list.parentElement.parentElement.previousElementSibling;
    const message = document.querySelector("[data-commit-message]").closest(".flex-none");
    return {
      "커밋 도구 줄": toolbar.getBoundingClientRect().height,
      "커밋 목록에 보이는 줄": Math.round((list.clientHeight / 22) * 10) / 10,
      "커밋 메시지 영역": Math.round(message.getBoundingClientRect().height),
    };
  },
  "tw-database": () => {
    const tree = document.querySelector("[role=tree]");
    return { "DB 탐색기에 보이는 줄": Math.round((tree.clientHeight / 22) * 10) / 10 };
  },
  "menu-file-tree": () => ({
    "우클릭 메뉴 항목": document.querySelector("[role=menuitem]").getBoundingClientRect().height,
    "우클릭 메뉴 전체": Math.round(
      document.querySelector("[role=menu]").getBoundingClientRect().height,
    ),
  }),
  "editor-find-bar": () => {
    const input = document.activeElement;
    const bar = input.closest(".cm-panel") ?? input.parentElement;
    return { "찾기 줄": Math.round(bar.getBoundingClientRect().height * 10) / 10 };
  },
  "settings-global": () => {
    const main = document.querySelector("main");
    return { "설정 창 전체 길이": main.scrollHeight };
  },
  "dialog-new-file": () => box("새 파일 창"),
  "dialog-db-connection": () => box("DB 연결 창"),
};

/** 단추가 든 줄 가운데 넘치거나 두 줄로 꺾인 것. */
const brokenRows = () => {
  const rows = new Set([...document.querySelectorAll("button")].map((b) => b.parentElement));
  return [...rows].flatMap((row) => {
    const buttons = [...row.children].filter((c) => c.matches("button") && c.offsetParent);
    if (!buttons.length) return [];
    const over =
      row.scrollWidth - row.clientWidth > 1 && getComputedStyle(row).overflowX !== "auto";
    const wrapped = buttons.some((b) => b.getBoundingClientRect().height > 40);
    return over || wrapped
      ? [`${row.className.slice(0, 60)} +${row.scrollWidth - row.clientWidth}`]
      : [];
  });
};

async function measure(dir) {
  const server = await serve(dir);
  const browser = await playwright().webkit.launch({ headless: true });
  const out = {};
  await Promise.all(
    Object.entries(PROBES).map(async ([name, probe]) => {
      const page = await openWindow(browser, server.url, SCENES[name].kind);
      await page.evaluate(() => {
        window.box = (label) => {
          const r = document.querySelector("[role=dialog]").getBoundingClientRect();
          return { [label]: `${Math.round(r.width)}×${Math.round(r.height)}` };
        };
      });
      await SCENES[name].open(page);
      await page.waitForTimeout(300);
      Object.assign(out, await page.evaluate(probe));
      await page.context().close();
    }),
  );
  for (const width of [1024, 800]) {
    const page = await openWindow(browser, server.url, "project", { width, height: 700 });
    await SCENES["project-main"].open(page);
    for (const tool of ["commit", "git", "database", "agent", "problems"]) {
      await runAction(page, `toolWindow.${tool}`);
      await page.waitForTimeout(150);
      const rows = await page.evaluate(brokenRows);
      out[`폭 ${width} · ${tool} 에서 넘친 줄`] = rows.length ? rows.join(" | ") : 0;
    }
    await page.context().close();
  }
  await browser.close();
  server.close();
  return out;
}

const [before, after] = process.argv.slice(2);
const a = await measure(before);
if (!after) console.log(JSON.stringify(a, null, 1));
else {
  const b = await measure(after);
  console.log("| 자리 | 전 | 후 |\n| --- | --- | --- |");
  for (const key of Object.keys(b)) console.log(`| ${key} | ${a[key]} | ${b[key]} |`);
}
