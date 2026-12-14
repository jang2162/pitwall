// scripts/perf-m2.mjs 를 가짜 mise · ioreg · 조건 명령으로 돌려 종료 코드 · 복사 이름 · 덮어쓰기 · 잠금 확인 · 조건 파일 · load 대기를
// 본다(앱은 띄우지 않는다).
// 실행: node --test scripts/perf-m2.test.mjs   (`mise run test` 에 든다)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(import.meta.dirname, "perf-m2.mjs");

// 가짜 mise · ioreg 는 node 스크립트다 — 셸 스크립트(#!/bin/sh + chmod)는 Windows 에서 실행되지 않는다.
// 명령은 JSON 배열로 넘긴다(perf-m2.mjs 의 명령 변수). node 경로의 공백도 안전하다.
// 가짜 mise: `--out <폴더>` 에 result.json · summary.md 를 쓰고, 단계(git · graph-project)별 종료 코드를 환경 변수로 받는다.
const fakeMise = `
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const kind = args.join(" ").includes("--project") ? "graph" : "git";
const out = args[args.indexOf("--out") + 1];
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "result.json"), JSON.stringify({ kind }) + "\\n");
writeFileSync(join(out, "summary.md"), "summary " + kind + "\\n");
// 단계가 도는 동안 보고서 폴더가 있으면(복사가 단계 사이에 끼면) 적는다 — 추적되는 폴더에 쓰면 다음 단계의 commit.dirty 가 바뀐다.
const reports = existsSync(process.env.PERF_M2_REPORTS) ? " reports-exist" : "";
appendFileSync(process.env.FAKE_LOG, kind + " " + args.join(" ") + reports + "\\n");
process.exit(Number((kind === "git" ? process.env.FAKE_GIT : process.env.FAKE_GRAPH) ?? 0));
`;
// 가짜 조건 명령: 첫 인자가 진짜 명령 이름이다. load 는 FAKE_LOADS(쉼표 목록)를 부를 때마다 하나씩(마지막 것은 되풀이).
const fakeProbe = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [cmd, ...args] = process.argv.slice(2);
const a = args.join(" ");
const out = (text) => { console.log(text); process.exit(0); };
if (cmd === "sysctl" && a === "-n hw.ncpu") out("8");
if (cmd === "sysctl" && a === "-n vm.loadavg") {
  const loads = (process.env.FAKE_LOADS ?? "1").split(",");
  const file = process.env.FAKE_LOG + ".loads";
  const n = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  writeFileSync(file, String(n + 1));
  out("{ " + loads[Math.min(n, loads.length - 1)] + " 1.00 1.00 }");
}
if (cmd === "git" && args[0] === "rev-parse") out("0123abc");
if (cmd === "git" && args[0] === "status") out("");
if (cmd === "sw_vers") out(args[0] === "-productVersion" ? "15.0" : "24A1");
if (cmd === "ps") out("  55.0 4242 busy-build\\n  1.0 1 launchd");
if (cmd === "ioreg") out('"HIDIdleTime" = 7000000000');
if (cmd === "system_profiler")
  out(JSON.stringify({ SPDisplaysDataType: [{ spdisplays_ndrvs: [{ _name: "Built-in", spdisplays_connection_type: "spdisplays_internal" }] }] }));
process.exit(1);
`;
const unlockedPlist = `console.log("<key>IOConsoleUsers</key>");`;
const lockedPlist = `console.log("<key>CGSSessionScreenIsLocked</key><true/>");`;
// 첫 호출은 잠기지 않음, 둘째 호출부터 잠김(스크립트 옆의 seen 파일로 구분).
const flipPlist = `
import { existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
const seen = join(dirname(process.argv[1]), "seen");
if (existsSync(seen)) console.log("<key>CGSSessionScreenIsLocked</key><true/>");
else writeFileSync(seen, "");
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "perf-m2-test-"));
  const put = (name, body) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return JSON.stringify([process.execPath, p]);
  };
  return {
    dir,
    reports: join(dir, "reports"),
    log: join(dir, "log"),
    mise: put("mise.mjs", fakeMise),
    probe: put("probe.mjs", fakeProbe),
    unlocked: put("ioreg-ok.mjs", unlockedPlist),
    locked: put("ioreg-locked.mjs", lockedPlist),
    flip: put("ioreg-flip.mjs", flipPlist),
  };
}

function run(t, env, args = []) {
  return spawnSync("node", [script, ...args], {
    cwd: t.dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PERF_M2_MISE: t.mise,
      PERF_M2_IOREG: t.unlocked,
      PERF_M2_REPORTS: t.reports,
      PERF_M2_PROBE: t.probe,
      PERF_M2_LOAD_POLL_MS: "10",
      FAKE_LOG: t.log,
      ...env,
    },
  });
}

const copied = (t) => readdirSync(t.reports).sort();
const steps = (t) => readFileSync(t.log, "utf8").split("\n").filter(Boolean);
const conditionsOf = (t) => {
  const name = copied(t).find((n) => n.includes("-m2-perf-conditions"));
  assert.ok(name, `no conditions file in ${copied(t)}`);
  return JSON.parse(readFileSync(join(t.reports, name), "utf8"));
};

test("exits 0 and copies both results and the conditions when both steps succeed", () => {
  const t = setup();
  const r = run(t, { PERF_M2_STAMP: "120000" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(copied(t).length, 5);
  assert.ok(copied(t).every((n) => n.endsWith("-120000.json") || n.endsWith("-120000.summary.md")));
  const c = conditionsOf(t);
  assert.equal(c.commit, "0123abc");
  assert.equal(c.dirty, false);
  assert.equal(c.cores, 8);
  assert.equal(c.maxLoad, 8, "the default limit is the core count");
  assert.equal(c.os, "15.0 (24A1)");
  assert.deepEqual(
    c.steps.map((s) => [
      s.kind,
      s.exit,
      s.hidIdleAtStart,
      s.busyAtStart[0].command,
      s.displaysKept,
    ]),
    [
      ["git", 0, 7, "busy-build", true],
      ["graph-project", 0, 7, "busy-build", true],
    ],
  );
  assert.ok(c.ended);
});

test("copies nothing into the reports folder until every step has run", () => {
  const t = setup();
  const r = run(t, {});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    steps(t).filter((line) => line.endsWith("reports-exist")),
    [],
    "a step ran after copies were made",
  );
  assert.equal(steps(t).length, 2);
});

test("waits until the 1-minute load is at most --max-load and records the wait", () => {
  const t = setup();
  const r = run(t, { FAKE_LOADS: "6,5,4.5" }, ["--max-load", "4.5"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /git: 1-minute load 6 > 4\.5 — waiting/);
  const c = conditionsOf(t);
  assert.equal(c.maxLoad, 4.5);
  assert.deepEqual(c.steps[0].loadAtStart, [4.5, 1, 1]);
  assert.ok(c.steps[0].loadSecs > 0, JSON.stringify(c.steps[0]));
  assert.equal(c.steps[1].loadSecs, 0);
});

test("refuses a --max-load that is not a positive number before starting", () => {
  for (const bad of [["--max-load", "0"], ["--max-load", "x"], ["--max-load"]]) {
    const t = setup();
    const r = run(t, {}, bad);
    assert.equal(r.status, 1, bad.join(" "));
    assert.match(r.stderr, /--max-load needs a positive number/);
    assert.equal(readdirSync(t.dir).includes("log"), false, "no step was started");
  }
});

test("passes exit 3 through after copying both results", () => {
  const t = setup();
  const r = run(t, { FAKE_GIT: "3", PERF_M2_STAMP: "120000" });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(copied(t).length, 5, "the graph project step still ran");
  assert.match(r.stderr, /git: too few valid runs/);
});

test("stops at the first failing step with its exit code and name", () => {
  const t = setup();
  const r = run(t, { FAKE_GIT: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git failed \(exit 1\)/);
  assert.deepEqual(
    copied(t).map((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-\d{6}\./, ".")),
    ["m2-perf-conditions.json"],
    "only the conditions were copied",
  );
  assert.match(conditionsOf(t).error, /git failed/);
  assert.equal(steps(t).length, 1, "the graph step did not run");
});

test("a second run the same day does not overwrite the first", () => {
  const t = setup();
  assert.equal(run(t, { PERF_M2_STAMP: "120000" }).status, 0);
  assert.equal(run(t, { PERF_M2_STAMP: "120001" }).status, 0);
  assert.equal(copied(t).length, 10);
});

test("refuses to overwrite a copy with the same name", () => {
  const t = setup();
  assert.equal(run(t, { PERF_M2_STAMP: "120000" }).status, 0);
  const again = run(t, { PERF_M2_STAMP: "120000" });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /cannot copy/);
});

test("checks the screen lock before every step", () => {
  const t = setup();
  const r = run(t, { PERF_M2_IOREG: t.locked });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /screen is locked/);
  assert.equal(readdirSync(t.dir).includes("log"), false, "no step was started");
  assert.match(conditionsOf(t).error, /screen is locked/);
});

test("a lock that appears between the steps stops the second step", () => {
  const t = setup();
  const r = run(t, { PERF_M2_IOREG: t.flip });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not starting graph-project/);
  assert.equal(steps(t).length, 1);
  assert.equal(copied(t).length, 3, "the finished git step and the conditions were copied");
});

test("a lock that appears while waiting for the load stops before the step starts", () => {
  const t = setup();
  // 첫 잠금 확인(기다리기 전)은 풀림, load 를 다시 보기 전의 둘째 확인부터 잠김.
  const r = run(t, { PERF_M2_IOREG: t.flip, FAKE_LOADS: "6,4" }, ["--max-load", "4.5"]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /git: 1-minute load 6 > 4\.5 — waiting/);
  assert.match(r.stderr, /not starting git/);
  assert.equal(readdirSync(t.dir).includes("log"), false, "no step was started");
  const c = conditionsOf(t);
  assert.match(c.error, /screen is locked/);
  assert.deepEqual(c.steps, []);
});

test("refuses to start on a non-darwin platform and says so", () => {
  const t = setup();
  const env = { ...process.env, PERF_M2_PLATFORM: "win32", PERF_M2_MISE: t.mise, FAKE_LOG: t.log };
  delete env.PERF_M2_IOREG;
  const r = spawnSync("node", [script], { cwd: t.dir, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /macOS only/);
  assert.equal(readdirSync(t.dir).includes("log"), false, "no step was started");
});

test("--dry-run starts nothing and creates no folder", () => {
  const t = setup();
  const r = run(t, { PERF_M2_IOREG: t.locked }, ["--dry-run", "--short"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--runs 1 --warmup 0/);
  assert.equal(readdirSync(t.dir).includes("reports"), false);
});
