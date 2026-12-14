// M2-22 실기 측정을 한 번에 돌리고 결과를 보고서 폴더로 옮긴다(앱을 앞으로 띄우므로 사람이 기기를 비웠을 때만).
//
//   node scripts/perf-m2.mjs [--short] [--dry-run] [--max-load <1분 load>]     (`mise run perf-m2 -- --short`)
//
// 차례: ① git 시나리오(`mise run perf-git`) ② 콜드 스타트 · 유휴 메모리를 10만 커밋 저장소 프로젝트로(`mise run perf --
// --project target/perf-git/graph`). `--short` 는 둘 다 `--runs 1 --warmup 0`(끝까지 도는지만 본다 — 옮긴 파일 이름에 `-short`).
// ③ 끝나면(실패해도) 끝난 단계마다 `result.json` · `summary.md` 를 `docs/superpowers/reports/<날짜>-m2-perf-<종류>[-short]-<시각>.json|
// .summary.md` 로 복사하고(커밋은 사람이), 조건(커밋 · OS · 단계별 load average · CPU 를 많이 쓰는 프로세스 · 입력 유휴 · 화면)을
// `…-m2-perf-conditions[-short]-<시각>.json` 에 남긴다. 측정 도중에는 `target/perf/` 에만 쓴다 — 추적되는 경로에 쓰면 다음 단계의
// `commit.dirty` 가 true 가 된다(`reportCopies`). 측정 방법은 CONTRIBUTING.md 「성능 기준선」, 절차는 docs/ops/m2-realcheck.md.
// 단계를 시작하기 전에 1분 load average 가 `--max-load`(기본은 코어 수)를 넘으면 내려갈 때까지 기다리고(기다린 시간을 조건 파일에
// 적는다), load 를 볼 때마다 화면 잠금을 본다(잠겨 있으면 그 단계를 시작하지 않고 멈춘다 — OS 키 입력은 보내지 않는다).
// 같은 날 다시 돌려도 앞 결과를 덮지 않는다: 출력 폴더와 복사본 이름에 시작 시각이 붙는다(같은 이름이 있으면 그 복사를 거부하고 1).
// 종료 코드: 0 — 두 단계 모두 0. 3 — 결과는 복사했지만 어느 단계든 유효한 회가 적었다(pw-perf 의 3). 그 밖 — 그 단계의 코드
// 그대로(신호로 끝났으면 1)이고 뒤 단계는 돌지 않는다. 시험(scripts/perf-m2.test.mjs)을 위해 환경 변수로 하위 명령을 바꾼다:
// PERF_M2_MISE(mise) · PERF_M2_IOREG(화면 잠금을 읽는 명령) · PERF_M2_PROBE(조건을 읽는 명령 — `sysctl` · `git` · `ps` 등을 그
// 명령의 인자로 넘긴다) · PERF_M2_LOAD_POLL_MS(load 를 다시 보는 간격, 기본 15초) · PERF_M2_REPORTS(복사 폴더) · PERF_M2_STAMP(시각) ·
// PERF_M2_PLATFORM(darwin 검사용). 명령 변수는 `["node","가짜.mjs"]` 같은 JSON 배열도 받는다(공백이 든 경로, Windows 시험용).
// macOS 전용이다(화면 잠금을 ioreg 로 읽고 앱을 앞으로 띄운다). 다른 OS 에서는 측정을 시작하지 않고 거절한다(`--dry-run` 은 허용).

import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { busyProcesses, hidIdleSecs } from "./perf-m5.mjs";
import { maxLoadArg, parseLoad } from "./perf-m3.mjs";

const argv = process.argv.slice(2);
const short = argv.includes("--short");
const dry = argv.includes("--dry-run");
let maxLoadGiven;
try {
  maxLoadGiven = maxLoadArg(argv);
} catch (e) {
  console.error(`perf-m2: ${e.message}`);
  process.exit(1);
}
const now = new Date();
const pad = (n) => String(n).padStart(2, "0");
const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const stamp =
  process.env.PERF_M2_STAMP ??
  `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const suffix = short ? "-short" : "";
const reports = process.env.PERF_M2_REPORTS ?? "docs/superpowers/reports";
// 명령 변수: `[` 로 시작하면 JSON 배열, 아니면 공백으로 나눈다.
const commandOf = (value) => (value.startsWith("[") ? JSON.parse(value) : value.split(" "));
const miseCmd = commandOf(process.env.PERF_M2_MISE ?? "mise");
const mise = miseCmd.join(" ");
const ioreg = commandOf(process.env.PERF_M2_IOREG ?? "ioreg -n Root -d1 -a");
const probe = process.env.PERF_M2_PROBE ? commandOf(process.env.PERF_M2_PROBE) : [];
const pollMs = Number(process.env.PERF_M2_LOAD_POLL_MS ?? 15_000);
const platform = process.env.PERF_M2_PLATFORM ?? process.platform;
if (platform !== "darwin" && !dry && process.env.PERF_M2_IOREG === undefined) {
  console.error(
    `perf-m2: macOS only (it reads the screen lock with ioreg and brings the app to the front); this is ${platform}`,
  );
  process.exit(1);
}
const extra = short ? ["--runs", "1", "--warmup", "0"] : [];

const stepOf = (kind, args) => {
  const out = `target/perf/m2-${kind}${suffix}-${date}-${stamp}`;
  return { kind, out, args: [...args, "--out", out, ...extra] };
};
const steps = [
  stepOf("git", ["run", "perf-git", "--"]),
  stepOf("graph-project", ["run", "perf", "--", "--project", "target/perf-git/graph"]),
];

/** 끝난 단계마다 보고서 폴더로 옮길 [원본, 대상] 쌍(원본은 모두 `target/perf/`). 조건 파일이 먼저다. */
const reportCopies = (done) => [
  [
    `target/perf/m2-conditions${suffix}-${date}-${stamp}.json`,
    join(reports, `${date}-m2-perf-conditions${suffix}-${stamp}.json`),
  ],
  ...done.flatMap((step) =>
    [
      ["result.json", "json"],
      ["summary.md", "summary.md"],
    ].map(([from, ext]) => [
      join(step.out, from),
      join(reports, `${date}-m2-perf-${step.kind}${suffix}-${stamp}.${ext}`),
    ]),
  ),
];

for (const step of steps) console.log(`perf-m2: ${mise} ${step.args.join(" ")}`);
if (dry) process.exit(0);

// 조건을 읽는 명령(시험은 PERF_M2_PROBE 로 바꾼다). `must` 가 아니면 읽지 못해도 null 로 적고 측정은 잇는다.
const read = (cmd, args) => {
  const [c, ...rest] = probe.length > 0 ? [...probe, cmd, ...args] : [cmd, ...args];
  const r = spawnSync(c, rest, { encoding: "utf8", maxBuffer: 1 << 28 });
  return r.status === 0 ? (r.stdout ?? "") : null;
};
const must = (cmd, args) => {
  const out = read(cmd, args);
  if (out === null) throw new Error(`cannot read ${cmd} ${args.join(" ")}`);
  return out;
};
const load = () => parseLoad(must("sysctl", ["-n", "vm.loadavg"]));
const cores = () => Number(must("sysctl", ["-n", "hw.ncpu"]).trim());
const busy = () => {
  const ps = read("ps", ["-Ao", "pcpu=,pid=,comm="]);
  return ps === null ? null : busyProcesses(ps);
};
const hidIdle = () => hidIdleSecs(read("ioreg", ["-c", "IOHIDSystem", "-d", "4"]) ?? "");
const displays = () => {
  const out = read("system_profiler", ["SPDisplaysDataType", "-json"]);
  try {
    return out === null
      ? null
      : (JSON.parse(out).SPDisplaysDataType ?? []).flatMap((g) =>
          (g.spdisplays_ndrvs ?? []).map((d) => ({
            name: d._name,
            resolution: d._spdisplays_resolution ?? d.spdisplays_resolution ?? null,
            pixels: d._spdisplays_pixels ?? null,
            main: d.spdisplays_main === "spdisplays_yes",
            internal: d.spdisplays_connection_type === "spdisplays_internal",
          })),
        );
  } catch {
    return null;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 화면이 잠겼으면 true. 읽지 못하면 안 잠겼다고 보지 않고 멈춘다.
const locked = () => {
  const r = spawnSync(ioreg[0], ioreg.slice(1), { encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`cannot read the screen lock state (${ioreg.join(" ")} exited ${r.status})`);
  return /CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(r.stdout ?? "");
};

/**
 * 1분 load average 가 `maxLoad` 이하가 될 때까지 기다린다. 기다린 초와 시작할 때의 조건. load 를 볼 때마다 먼저 화면 잠금을 본다 —
 * 기다리는 동안(몇 분일 수 있다) 잠기면 그 단계를 시작하지 않고 던진다(perf-m5 는 기다리지만 perf-m2 는 멈춘다).
 */
async function waitForStart(label, maxLoad) {
  const started = Date.now();
  const unlocked = () => {
    if (locked())
      throw new Error(
        `the screen is locked — not starting ${label}; unlock it and leave the device alone`,
      );
  };
  let loadSecs = 0;
  unlocked();
  let current = load();
  while (current[0] > maxLoad) {
    console.error(`perf-m2: ${label}: 1-minute load ${current[0]} > ${maxLoad} — waiting`);
    await sleep(pollMs);
    loadSecs += pollMs / 1000;
    unlocked();
    current = load();
  }
  return {
    waitedSecs: Math.round((Date.now() - started) / 1000),
    loadSecs,
    displays: displays(),
    loadAtStart: current,
    busyAtStart: busy(),
    hidIdleAtStart: hidIdle(),
  };
}

const conditions = { started: now.toISOString(), steps: [] };
const conditionsFile = reportCopies([])[0][0];
const save = () => {
  mkdirSync(dirname(conditionsFile), { recursive: true });
  writeFileSync(conditionsFile, `${JSON.stringify(conditions, null, 2)}\n`);
};
const done = [];
let worst = 0;
try {
  const maxLoad = maxLoadGiven ?? cores();
  const sw = (flag) => read("sw_vers", [flag])?.trim();
  Object.assign(conditions, {
    commit: read("git", ["rev-parse", "HEAD"])?.trim() ?? null,
    dirty: ((porcelain) => (porcelain === null ? null : porcelain.trim() !== ""))(
      read("git", ["status", "--porcelain"]),
    ),
    cores: cores(),
    maxLoad,
    os: sw("-productVersion") ? `${sw("-productVersion")} (${sw("-buildVersion")})` : null,
    displays: displays(),
  });
  save();
  for (const step of steps) {
    const waited = await waitForStart(step.kind, maxLoad);
    console.log(`perf-m2: ${step.kind}: ${mise} ${step.args.join(" ")}`);
    const record = {
      kind: step.kind,
      args: step.args,
      ...waited,
      startedAt: new Date().toISOString(),
    };
    conditions.steps.push(record);
    save();
    const run = spawnSync(miseCmd[0], [...miseCmd.slice(1), ...step.args], { stdio: "inherit" });
    record.endedAt = new Date().toISOString();
    record.loadAtEnd = load();
    record.busyAtEnd = busy();
    record.hidIdleAtEnd = hidIdle();
    const after = displays();
    record.displaysKept = JSON.stringify(after) === JSON.stringify(waited.displays);
    if (!record.displaysKept) {
      record.displaysAtEnd = after;
      console.error(
        `perf-m2: ${step.kind}: the displays changed during the step — do not judge it`,
      );
    }
    record.exit = run.status;
    save();
    // 3 = 결과는 썼지만 유효한 회가 적다. 결과는 옮기고, 끝에서 3 으로 끝낸다.
    if (run.status !== 0 && run.status !== 3)
      throw Object.assign(
        new Error(
          `${step.kind} failed (exit ${run.status ?? `signal ${run.signal}`}); results already written stay in ${step.out}`,
        ),
        { exit: run.status ?? 1 },
      );
    for (const from of ["result.json", "summary.md"])
      if (!existsSync(join(step.out, from)))
        throw new Error(`${step.kind}: ${join(step.out, from)} was not written`);
    done.push(step);
    if (run.status === 3) {
      worst = 3;
      console.error(
        `perf-m2: ${step.kind}: too few valid runs (exit 3) — see the warning in its summary`,
      );
    }
  }
} catch (e) {
  console.error(`perf-m2: ${e.message}`);
  conditions.error = e.message;
  worst = e.exit ?? 1;
} finally {
  conditions.ended = new Date().toISOString();
  save();
  mkdirSync(reports, { recursive: true });
  for (const [src, dst] of reportCopies(done)) {
    try {
      copyFileSync(src, dst, constants.COPYFILE_EXCL);
      console.log(`perf-m2: ${src} → ${dst}`);
    } catch (e) {
      console.error(`perf-m2: cannot copy ${src} to ${dst}: ${e.message}`);
      if (worst === 0 || worst === 3) worst = 1;
    }
  }
}
process.exitCode = worst;
