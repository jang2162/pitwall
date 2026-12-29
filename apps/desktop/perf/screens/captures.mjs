// 자주 보는 화면을 찍어 Capturebound 에 올릴 폴더를 만든다. `mise run captures`(쓰는 법은 CONTRIBUTING.md 「화면 캡처」).
//
// 폴더 안의 경로가 화면 키다. 올린 캡처는 지울 수 없으므로 이 폴더의 지어낸 자료로만 찍는다.
// 코드가 같으면 그림도 같아야 한다. 조금이라도 다르면 고치지 않은 화면이 새 버전으로 올라간다. 그래서 시계를 세우고, 정적 서버 말고는
// 아무 데도 붙지 않는다.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { saveWebCapture } from "capturebound/web";

import { openWindow, playwright, serve } from "./browser.mjs";
import { SCENES } from "./scenes.mjs";

const PROFILE = "desktop-1440";
const JOBS = 4;

/** 화면 키 → 장면(`scenes.mjs`). 키는 한 번 올리면 바꾸지 않는다. 보이는 이름은 저장소 루트의 `capturebound.yaml` 에 적는다. */
const SHOTS = {
  "welcome/projects": "welcome-projects",
  "welcome/remote-hosts": "welcome-remote",
  "welcome/new-project": "dialog-new-project",
  "project/editor": "project-main",
  "project/search": "popup-search-everywhere",
  "project/commit": "tw-commit-filled",
  "project/git-log": "git-log",
  "project/push": "dialog-git-push",
  "project/conflicts": "dialog-git-conflicts",
  "project/run": "tw-run-tabs",
  "project/run-confirm": "dialog-run-confirm",
  "project/debug": "tw-debug-stopped",
  "project/db-console": "db-console",
  "project/db-connection": "dialog-db-connection",
  "project/agent-approval": "dialog-mcp-approval",
  "settings/global": "settings-global",
  "settings/agents": "settings-global-mcp",
  "settings/project": "settings-project-picked",
};

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const base = join(root, "target/captures");
mkdirSync(base, { recursive: true });
// 실행마다 새 폴더에 둔다. 앞 실행의 그림이 섞여 올라가지 않고, 두 실행을 견줄 수 있다.
const run = mkdtempSync(join(base, "run-"));
const app = join(run, "app");
const out = join(run, "screens");

const build = spawnSync("pnpm", ["exec", "vite", "build", "--outDir", app, "--logLevel", "error"], {
  cwd: join(root, "apps/desktop"),
  stdio: "inherit",
});
if (build.status !== 0) process.exit(1);

const server = await serve(app);
// 바뀐 자리만 다시 그리면 그리는 순서에 따라 가장자리의 색이 1~2 달라진다.
const browser = await playwright().chromium.launch({
  args: ["--disable-partial-raster", "--num-raster-threads=1", "--disable-gpu"],
});

async function shoot(key, name) {
  const scene = SCENES[name];
  const { overrides, data } = scene;
  const page = await openWindow(browser, server.url, scene.kind, { overrides, data, frozen: true });
  try {
    page.setDefaultTimeout(8000);
    await scene.open(page);
    // 깜박이는 커서는 두 번 찍은 그림이 다르게 만든다.
    await page.addStyleTag({
      content:
        "* { caret-color: transparent !important } .cm-cursorLayer { display: none !important }",
    });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(700);
    const path = join(out, `${key}~${PROFILE}.png`);
    mkdirSync(dirname(path), { recursive: true });
    await page.screenshot({ path, animations: "disabled" });
    await saveWebCapture(page, path);
    if (page.problems.length) throw new Error(`콘솔 오류: ${page.problems[0].slice(0, 300)}`);
  } finally {
    await page.context().close();
  }
}

let failed = 0;
const queue = Object.entries(SHOTS);
async function worker() {
  for (let shot = queue.shift(); shot; shot = queue.shift()) {
    await shoot(...shot).catch((error) => {
      failed += 1;
      console.error(`${shot[0]}: ${String(error).split("\n").slice(0, 3).join(" ")}`);
    });
  }
}
await Promise.all(Array.from({ length: JOBS }, worker));
await browser.close();
server.close();
console.log(`화면 ${Object.keys(SHOTS).length}개, 실패 ${failed}`);
console.log(relative(root, out));
process.exit(failed ? 1 : 0);
