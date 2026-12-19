// 데스크톱 앱 아이콘을 로고 원본(SVG)에서 만든다. `mise run icons`.
//
// 원본은 apps/desktop/src-tauri/icons/source/ 의 셋이고, 결과는 tauri.conf.json 의 `bundle.icon` 이 적은 다섯 파일이다.
// 결과를 손으로 갈아 끼우지 않는다 — 다음 실행이 덮는다.
//
//   app-icon.svg        큰 크기의 PNG · .ico(Windows · Linux). 판이 칸을 꽉 채운다
//   app-icon-macos.svg  .icns. macOS 는 아이콘에 여백을 주지 않으므로 원본이 1024 안에 824 판을 둔다
//   favicon.svg         32px 이하 PNG · .ico 칸과 .icns 의 레티나 16pt 칸. 작은 크기 전용 마크라 선이 뭉개지지 않는다
//
// `tauri icon` 은 원본을 하나만 받는다. 그래서 큰 마크와 작은 마크로 따로 돌린 뒤 .ico · .icns 의 칸을 골라 합친다.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = resolve(fileURLToPath(import.meta.url), "../../apps/desktop");
const iconsDir = join(appDir, "src-tauri/icons");
const sourceDir = join(iconsDir, "source");
const tauriCli = createRequire(join(appDir, "package.json")).resolve("@tauri-apps/cli/tauri.js");

/** 이 픽셀 크기까지 작은 마크를 쓴다. */
const SMALL_MAX = 32;
/** .icns 의 레티나 16pt 칸(icon_16x16@2x, 32px). 작은 마크를 쓴다. */
const ICNS_SMALL = "ic11";
/**
 * .icns 의 1x 16 · 32 칸(색 · 투명도). 넣지 않는다 — 있으면 macOS 27 이 여백을 둔 아이콘도 줄여 회색 판 위에 얹는다.
 * 없으면 큰 칸을 줄여 그린다.
 */
const ICNS_DROPPED = ["is32", "s8mk", "il32", "l8mk"];

function tauriIcon(source, out) {
  const { status, stderr } = spawnSync(process.execPath, [tauriCli, "icon", source, "-o", out], {
    cwd: appDir,
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`tauri icon ${source} failed:\n${stderr}`);
  return out;
}

/** .ico 의 칸들. 크기 0 은 256 이다(형식이 1바이트라서). */
function readIco(path) {
  const file = readFileSync(path);
  return Array.from({ length: file.readUInt16LE(4) }, (_, i) => {
    const entry = file.subarray(6 + 16 * i, 22 + 16 * i);
    const offset = entry.readUInt32LE(12);
    return {
      size: entry[0] || 256,
      entry,
      data: file.subarray(offset, offset + entry.readUInt32LE(8)),
    };
  });
}

function writeIco(path, images) {
  const header = Buffer.from([0, 0, 1, 0, images.length, 0]);
  let offset = header.length + 16 * images.length;
  const entries = images.map(({ entry, data }) => {
    const moved = Buffer.from(entry);
    moved.writeUInt32LE(offset, 12);
    offset += data.length;
    return moved;
  });
  writeFileSync(path, Buffer.concat([header, ...entries, ...images.map((i) => i.data)]));
}

/** .icns 의 칸들: 이름 4바이트 + 길이(머리 8바이트 포함) + 데이터. */
function readIcns(path) {
  const file = readFileSync(path);
  const chunks = new Map();
  for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
    chunks.set(
      file.toString("latin1", at, at + 4),
      file.subarray(at, at + file.readUInt32BE(at + 4)),
    );
  }
  return chunks;
}

function writeIcns(path, chunks) {
  // CLI 는 칸을 실행마다 다른 순서로 쓴다. 이름순으로 써야 원본이 그대로일 때 결과도 그대로다.
  const body = Buffer.concat([...chunks.keys()].sort().map((type) => chunks.get(type)));
  const header = Buffer.from("icns\0\0\0\0", "latin1");
  header.writeUInt32BE(header.length + body.length, 4);
  writeFileSync(path, Buffer.concat([header, body]));
}

const work = mkdtempSync(join(tmpdir(), "pitwall-icons-"));
try {
  const favicon = readFileSync(join(sourceDir, "favicon.svg"), "utf8");
  // 작은 마크의 원본에는 여백이 없다. 꽉 찬 판은 macOS 가 회색 판 위에 얹으므로 app-icon-macos.svg 와 같은 자리에 앉힌다.
  const macosSmall = join(work, "favicon-macos.svg");
  writeFileSync(
    macosSmall,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${favicon.replace(
      "<svg ",
      '<svg x="100" y="100" width="824" height="824" ',
    )}</svg>`,
  );

  const large = tauriIcon(join(sourceDir, "app-icon.svg"), join(work, "large"));
  const small = tauriIcon(join(sourceDir, "favicon.svg"), join(work, "small"));
  const macLarge = tauriIcon(join(sourceDir, "app-icon-macos.svg"), join(work, "mac-large"));
  const macSmall = tauriIcon(macosSmall, join(work, "mac-small"));

  copyFileSync(join(small, "32x32.png"), join(iconsDir, "32x32.png"));
  for (const name of ["128x128.png", "128x128@2x.png"]) {
    copyFileSync(join(large, name), join(iconsDir, name));
  }

  const smallIco = new Map(readIco(join(small, "icon.ico")).map((image) => [image.size, image]));
  writeIco(
    join(iconsDir, "icon.ico"),
    readIco(join(large, "icon.ico")).map((image) =>
      image.size <= SMALL_MAX ? smallIco.get(image.size) : image,
    ),
  );

  const icns = readIcns(join(macLarge, "icon.icns"));
  const smallIcns = readIcns(join(macSmall, "icon.icns"));
  // CLI 가 칸 구성을 바꾸면 큰 마크가 작은 칸에 조용히 남는다.
  if (!icns.has(ICNS_SMALL) || !smallIcns.has(ICNS_SMALL)) {
    throw new Error(`icon.icns has no ${ICNS_SMALL} entry`);
  }
  icns.set(ICNS_SMALL, smallIcns.get(ICNS_SMALL));
  for (const type of ICNS_DROPPED) icns.delete(type);
  writeIcns(join(iconsDir, "icon.icns"), icns);
  console.log(`icons written to ${iconsDir}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
