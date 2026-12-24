// 장면마다 화면을 찍는다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/shoot.mjs <지은 앱 폴더> <그림 폴더> [--engine webkit|chromium|firefox]
//     [--width 1440] [--dark] [--only 장면,장면]
//
// 앱은 `pnpm --filter @pitwall/desktop exec vite build --outDir <폴더> --emptyOutDir` 로 짓는다. 장면마다 콘솔 오류 · 가로 넘침을 함께
// 적고, 못 연 장면이 있으면 종료 1.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { openWindow, playwright, serve } from "./browser.mjs";
import { DARK, SCENES } from "./scenes.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    engine: { type: "string", default: "webkit" },
    width: { type: "string", default: "1440" },
    height: { type: "string", default: "900" },
    dark: { type: "boolean", default: false },
    only: { type: "string" },
    jobs: { type: "string", default: "4" },
  },
});
const [dir, out] = positionals;
if (!dir || !out) throw new Error("지은 앱 폴더와 그림 폴더를 준다");
mkdirSync(out, { recursive: true });

const names = values.only?.split(",") ?? (values.dark ? DARK : Object.keys(SCENES));
const width = Number(values.width);
const suffix = `${width === 1440 ? "" : `.${width}`}${values.dark ? ".dark" : ""}`;
const server = await serve(dir);
const browser = await playwright()[values.engine].launch({ headless: true });
const report = {};
let failed = 0;
const queue = [...names];

async function worker() {
  for (let name = queue.shift(); name; name = queue.shift()) {
    const scene = SCENES[name];
    if (!scene) throw new Error(`없는 장면: ${name}`);
    const page = await openWindow(browser, server.url, scene.kind, {
      width,
      height: Number(values.height),
      dark: values.dark,
      overrides: scene.overrides,
      data: scene.data,
    });
    page.setDefaultTimeout(8000);
    let error;
    try {
      await scene.open(page);
      await page.waitForTimeout(500);
    } catch (e) {
      error = String(e).split("\n").slice(0, 3).join(" ");
      failed += 1;
    }
    // 깜박이는 커서는 두 번 찍은 그림이 다르게 만든다.
    await page.addStyleTag({
      content:
        "* { caret-color: transparent !important } .cm-cursorLayer { display: none !important }",
    });
    await page.screenshot({ path: join(out, `${name}${suffix}.png`) });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    report[name] = { error, overflow, problems: page.problems };
    await page.context().close();
  }
}

await Promise.all(Array.from({ length: Number(values.jobs) }, worker));
await browser.close();
server.close();
writeFileSync(join(out, `report${suffix}.json`), JSON.stringify(report, null, 1));
for (const [name, r] of Object.entries(report))
  if (r.error || r.overflow > 0 || r.problems.length)
    console.log(
      name,
      r.error ?? "",
      r.overflow > 0 ? `넘침 ${r.overflow}px` : "",
      r.problems
        .slice(0, 2)
        .map((p) => p.slice(0, 300))
        .join(" | "),
    );
console.log(`${engineLabel()} ${Object.keys(report).length} 장면, 실패 ${failed}`);
process.exit(failed ? 1 : 0);

function engineLabel() {
  return `${values.engine} ${width}px${values.dark ? " 다크" : ""}`;
}
