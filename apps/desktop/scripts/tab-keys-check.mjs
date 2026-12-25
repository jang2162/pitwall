// 자식 웹뷰에서 키가 가는 차례와 경고음을 본다(macOS). 재현 프로그램 `src-tauri/examples/tab_keys.rs` 를 짓고 lldb 로 띄워 `NSBeep` 에 닿을
// 때마다 센다 — 소리를 듣지 않고도 어느 키에서 났는지 안다. 투명한 작은 창이 약 15초 뜬다. 앞에 나서지 않고, 나서면 바로 끝난다.
//
//   node apps/desktop/scripts/tab-keys-check.mjs
//
// 키마다의 기대(페이지 · 메뉴)가 어긋나거나 경고음이 하나라도 나면 종료 1. `wry` · `tao` · `tauri` 의 판을 올렸거나 `src-tauri/src/tab_keys.rs` 를
// 고쳤으면 돌린다. 창을 띄우고 디버거를 붙이므로 `mise run test` 에는 들지 않는다.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
if (process.platform !== "darwin") {
  console.error("tab-keys-check runs on macOS only");
  process.exit(2);
}

const built = spawnSync(
  "cargo",
  [
    "build",
    "-p",
    "pitwall-desktop",
    "--example",
    "tab_keys",
    "--message-format",
    "json-render-diagnostics",
  ],
  { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 28 },
);
if (built.status !== 0) process.exit(built.status ?? 1);
const binary = built.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line))
  .findLast((m) => m.target?.name === "tab_keys" && m.executable)?.executable;

const ran = spawnSync(
  "lldb",
  [
    "--batch",
    "-o",
    "breakpoint set --name NSBeep --shlib AppKit --auto-continue true --command 'script print(\"BEEP\", flush=True)'",
    "-o",
    "run",
    "--",
    binary,
  ],
  { cwd: root, encoding: "utf8", timeout: 120_000 },
);
const lines = ran.stdout.split("\n").map((line) => line.trimEnd());

const keys = [];
let resolved = false;
let done = false;
for (const line of lines) {
  if (/^Breakpoint 1: (?!no locations)/.test(line) || /1 location added to breakpoint 1/.test(line))
    resolved = true;
  if (line.startsWith("KEY ")) keys.push({ label: line.slice(4), beeps: 0, result: "" });
  else if (/^ {2}(ok|WRONG) /.test(line)) keys.at(-1).result = line.trim();
  else if (/^BEEP\b/.test(line) && keys.length > 0) keys.at(-1).beeps++;
  else if (line.startsWith("DONE ")) done = true;
}
for (const k of keys) {
  console.log(`${k.beeps > 0 ? `BEEP x${k.beeps}` : "quiet  "}  ${k.label}  ${k.result}`);
}
// 중단점이 걸리지 않으면 0번으로 보이고, 끝까지 돌지 않으면 안 본 키가 있다.
if (!resolved || !done || keys.length === 0) {
  console.error(ran.stdout.slice(-3000), ran.stderr.slice(-3000));
  console.error(`the probe did not finish (breakpoint set: ${resolved}, done: ${done})`);
  process.exit(1);
}
const bad = keys.filter((k) => k.beeps > 0 || !k.result.startsWith("ok"));
console.log(`${keys.length} keys, ${bad.length} wrong`);
process.exit(bad.length > 0 ? 1 : 0);
