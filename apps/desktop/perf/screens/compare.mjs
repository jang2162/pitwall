// 두 그림 폴더에서 이름이 같은 그림을 픽셀마다 견준다. 하나라도 다르면 그 이름과 다른 픽셀 수를 찍고 종료 1.
//
//   PNGJS=<pngjs 폴더> node apps/desktop/perf/screens/compare.mjs <전> <후>

import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { PNG } = createRequire(import.meta.url)(process.env.PNGJS ?? "pngjs");
const [before, after] = process.argv.slice(2);
const names = readdirSync(before).filter((n) => n.endsWith(".png"));
let different = 0;
let compared = 0;
for (const name of names) {
  let b;
  try {
    b = PNG.sync.read(readFileSync(join(after, name)));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    console.log(`${name} 후에 없다`);
    different += 1;
    continue;
  }
  const a = PNG.sync.read(readFileSync(join(before, name)));
  compared += 1;
  if (a.width !== b.width || a.height !== b.height) {
    console.log(`${name} 크기가 다르다`);
    different += 1;
    continue;
  }
  let count = 0;
  const box = [Infinity, Infinity, -1, -1];
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data.readUInt32LE(i) === b.data.readUInt32LE(i)) continue;
    count += 1;
    const x = (i / 4) % a.width;
    const y = Math.floor(i / 4 / a.width);
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  if (count) {
    different += 1;
    console.log(`${name} ${count} 픽셀 (${box.join(", ")})`);
  }
}
console.log(`견준 그림 ${compared}장, 다른 것 ${different}장`);
process.exit(different || !compared ? 1 : 0);
