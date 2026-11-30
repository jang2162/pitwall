// 측정 번들 전용 cargo feature 가 기본 · 출시 빌드에 들지 않는지 본다(18-m7-plan M7-26 메인 판정 ②). `mise run lint`(CI 의 lint 잡)가
// 부른다. 시험 · clippy 는 `--all-features` 로 돌아 feature 가 기본으로 켜져도 실패하지 않으므로 여기서 따로 본다.
//
//   node scripts/perf-features.mjs
//
// feature(`GUARDED`): 데스크톱 `perf-remote`(개발 Relay 받기 · 메모리 기기 키 — apps/desktop/src-tauri/Cargo.toml)와 그것이 켜는
// pw-release `perf-dev-dist`(crates/pw-release/src/relay.rs `source`). 실패하는 꼴:
//   ① 그 크레이트의 `default` 가 (다른 feature 를 거쳐서라도) 그것을 켠다.
//   ② 워크스페이스의 어느 feature 든 그것을 켠다 — 허용은 데스크톱 `perf-remote` 가 pw-release `perf-dev-dist` 를 켜는 한 줄뿐이다.
//   ③ 어느 크레이트의 의존성 선언이 그것을 `features = [...]` 로 켠다.
//   ④ 출시 빌드를 정하는 파일(`RELEASE_FILES` — release.yml · ci.yml · mise.toml · tauri 설정 · relay-build.mjs · 워크스페이스
//      Cargo.toml · .cargo/config.toml)에 그 이름이 나온다(`--features a,perf-remote` · `-F perf-remote` · `-Fpitwall-desktop/perf-remote`
//      처럼 섞인 꼴도 이름이 든다). 그 feature 로 짓는 것은 scripts/perf-m7.mjs 하나다.
//   ⑤ 같은 파일이 `--all-features` 로 짓는다 — 이름 없이 모든 측정 feature(`perf-remote` · `perf-fake-db`)를 켠다. `mise.toml` 은
//      시험 · 린트가 정당하게 쓰므로 출시에 닿는 태스크(`RELEASE_TASKS`)의 블록만 본다. 주석 줄(`#` · `//`)은 빌드에 닿지 않아 보지 않는다.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** 크레이트 → 지키는 feature. */
export const GUARDED = { "pitwall-desktop": "perf-remote", "pw-release": "perf-dev-dist" };
/** 허용하는 켜기 하나: (크레이트, feature) 가 켜는 항목. */
const ALLOWED = {
  crate: "pitwall-desktop",
  feature: "perf-remote",
  item: "pw-release/perf-dev-dist",
};

export const RELEASE_FILES = [
  ".github/workflows/release.yml",
  ".github/workflows/ci.yml",
  "mise.toml",
  "Cargo.toml",
  ".cargo/config.toml",
  "apps/desktop/src-tauri/tauri.conf.json",
  "apps/desktop/src-tauri/tauri.release.conf.json",
  "apps/desktop/package.json",
  "scripts/relay-build.mjs",
];

/** `mise.toml` 에서 출시 빌드에 닿는 태스크(제품 · Relay 빌드, release 시험, 제품 번들 측정). */
export const RELEASE_TASKS = ["build", "relay-build", "test-relay", "test-release", "perf"];

/** 주석이 아닌 줄에서 `--all-features` 를 쓰는가(따옴표 · `=` 꼴 포함). */
export function allFeaturesIn(text) {
  return text
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .some((l) => /(^|[^\w-])--all-features(?![\w-])/.test(l));
}

/** `mise.toml` 의 `[tasks.<name>]` 블록(다음 `[` 머리 줄 전까지). 없으면 undefined. */
export function miseTask(text, name) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `[tasks.${name}]`);
  if (start < 0) return undefined;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("["));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).join("\n");
}

/** `item`(feature 목록의 한 항목)이 지키는 feature 를 켜는가 — `perf-remote` · `dep/feat` · `dep?/feat` 꼴. */
function enables(pkgName, item) {
  for (const [crate, feature] of Object.entries(GUARDED)) {
    if (pkgName === crate && item === feature) return `${crate}/${feature}`;
    const m = /^([^/?]+)\??\/(.+)$/.exec(item);
    if (m && m[1] === crate && m[2] === feature) return `${crate}/${feature}`;
  }
  return null;
}

/** `cargo metadata --no-deps` 에서 ① · ② · ③ 의 문제(사람이 읽을 문장들). */
export function featureProblems(metadata) {
  const problems = [];
  for (const [crate, feature] of Object.entries(GUARDED)) {
    const pkg = metadata.packages.find((p) => p.name === crate);
    if (!pkg) {
      problems.push(`${crate} is not in cargo metadata`);
      continue;
    }
    if (!(feature in pkg.features)) problems.push(`${crate} has no feature ${feature}`);
    const seen = new Set();
    const stack = ["default"];
    while (stack.length) {
      const name = stack.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const item of pkg.features[name] ?? []) {
        if (item in pkg.features) stack.push(item);
        const dep = /^(?:dep:)?([^/?]+)\??\/(.+)$/.exec(item);
        if (dep && GUARDED[dep[1]] === dep[2])
          problems.push(`${crate}: the default features turn on ${dep[1]}/${dep[2]}`);
      }
    }
    if (seen.has(feature)) problems.push(`${crate}: the default features turn on ${feature}`);
  }
  for (const pkg of metadata.packages) {
    for (const [name, items] of Object.entries(pkg.features)) {
      for (const item of items) {
        const hit = enables(pkg.name, item);
        if (!hit) continue;
        if (pkg.name === ALLOWED.crate && name === ALLOWED.feature && item === ALLOWED.item)
          continue;
        problems.push(`${pkg.name}: feature ${name} turns on ${hit}`);
      }
    }
    for (const dep of pkg.dependencies ?? []) {
      const feature = GUARDED[dep.name];
      if (feature && (dep.features ?? []).includes(feature))
        problems.push(`${pkg.name}: its dependency on ${dep.name} turns on ${feature}`);
    }
  }
  return problems;
}

/** ④: 출시 빌드 파일에 나오는 지키는 이름. `read(path)` 는 없으면 undefined. */
export function textProblems(read, files = RELEASE_FILES) {
  const problems = [];
  for (const file of files) {
    const text = read(file);
    if (text === undefined) continue;
    for (const name of Object.values(GUARDED))
      if (text.includes(name)) problems.push(`${file} names ${name}`);
    if (file === "mise.toml") {
      for (const task of RELEASE_TASKS) {
        const block = miseTask(text, task);
        if (block !== undefined && allFeaturesIn(block))
          problems.push(`mise.toml task ${task} builds with --all-features`);
      }
    } else if (allFeaturesIn(text)) problems.push(`${file} builds with --all-features`);
  }
  return problems;
}

function main() {
  const r = spawnSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) {
    console.error(`perf-features: cargo metadata failed: ${r.stderr}`);
    return 1;
  }
  const problems = [
    ...featureProblems(JSON.parse(r.stdout)),
    ...textProblems((f) =>
      existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : undefined,
    ),
  ];
  for (const p of problems) console.error(`perf-features: ${p}`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
