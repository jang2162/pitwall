// scripts/perf-m7.mjs 의 단계 · 인자 · 판정 · 복사 이름 — 앱 · 도커 · SSH 없이 돈다.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { APP } from "./perf-m6.mjs";
import {
  FIXTURE_FILES,
  P13,
  PLACEHOLDER_HOST,
  fixtureCommands,
  knownHostsQuery,
  measurements,
  parseArgs,
  parseMeasured,
  parseRemote,
  reattachSummary,
  relaySpawn,
  relayVerdict,
  reportCopies,
  stepSpawn,
} from "./perf-m7.mjs";

const arg = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const script = fileURLToPath(new URL("./perf-m7.mjs", import.meta.url));

test("the default run is the M6 desktop steps, the configured-remote idle step and the relay steps", () => {
  const steps = measurements({ short: false });
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["empty", "idle-procs", "idle-remote", "relay-footprint", "relay-reattach"],
  );
  const by = Object.fromEntries(steps.map((s) => [s.kind, s]));
  // ① 은 M6 끝과 같은 번들 · 같은 인자(M6 기준선과 견준다).
  assert.equal(by.empty.tool, "pw-perf");
  assert.equal(arg(by.empty.args, "--app"), APP);
  assert.equal(arg(by.empty.args, "--runs"), undefined);
  assert.equal(arg(by["idle-procs"].args, "--remote-host"), undefined);
  // 원격 호스트가 설정돼 있어도(풀리지 않는 이름) 링크 · ssh 가 없어야 한다.
  assert.equal(arg(by["idle-remote"].args, "--remote-host"), PLACEHOLDER_HOST);
  assert.ok(by["idle-remote"].args.includes("idle-procs"));
  assert.equal(by["relay-reattach"].runs, 3);
  // 대상이 있으면 그 주소를 적고 픽스처 단계가 든다.
  const remote = measurements({ short: true, remote: parseRemote("me@mini.local") });
  assert.deepEqual(
    remote.map((s) => s.kind),
    ["empty", "idle-procs", "idle-remote", "relay-footprint", "relay-reattach", "stream-fixture"],
  );
  assert.equal(arg(remote[2].args, "--remote-host"), "mini.local");
  assert.equal(arg(remote[1].args, "--runs"), "1");
  assert.equal(remote[4].runs, 1);
  // 「재지 않음」 단계는 고를 때만 들고, 모르는 이름은 거절한다.
  assert.deepEqual(
    measurements({ only: ["remote-typing", "stream"] }).map((s) => s.where),
    ["pending", "pending"],
  );
  assert.throws(() => measurements({ only: ["nope"] }), /unknown step nope/);
});

test("arguments: --remote takes user@host[:port], the rest are checked", () => {
  assert.deepEqual(parseRemote("me@mini.local"), { user: "me", host: "mini.local", port: 22 });
  assert.deepEqual(parseRemote("me@10.0.0.2:2222"), { user: "me", host: "10.0.0.2", port: 2222 });
  assert.throws(() => parseRemote("mini.local"), /user@host/);
  assert.throws(() => parseRemote("me@host;rm"), /user@host/);
  const o = parseArgs([
    "--remote",
    "me@mini:2200",
    "--relay-bin",
    "bin",
    "--short",
    "--max-load",
    "4.5",
  ]);
  assert.equal(o.remote.port, 2200);
  assert.ok(o.relayBin.endsWith("/bin"));
  assert.equal(o.maxLoad, 4.5);
  assert.throws(() => parseArgs(["--max-load", "0"]), /positive/);
  assert.throws(() => parseArgs(["--what"]), /unknown argument/);
  assert.equal(knownHostsQuery({ host: "mini", port: 22 }), "mini");
  assert.equal(knownHostsQuery({ host: "mini", port: 2200 }), "[mini]:2200");
});

test("relay steps run the measurement test after the readiness check against the target", () => {
  const [step] = measurements({ only: ["relay-reattach"] });
  const s = relaySpawn(step, { url: "ssh://p@127.0.0.1:5", dir: "d", container: "c" }, "/r");
  assert.equal(s.command, "cargo");
  assert.equal(
    arg(s.args, "-E"),
    "test(=live_relay_ready) | test(=measure_relay_reattach_over_ssh)",
  );
  assert.equal(arg(s.args, "--run-ignored"), "all");
  assert.equal(arg(s.args, "-j"), "1");
  assert.ok(s.args.includes("--no-capture"));
  assert.deepEqual(s.env, {
    PW_TEST_RELAY_SSH_URL: "ssh://p@127.0.0.1:5",
    PW_TEST_RELAY_SSH_DIR: "d",
    PW_TEST_RELAY_BIN: "/r",
    PW_TEST_RELAY_CONTAINER: "c",
    PW_PERF_RUNS: "3",
  });
  // SSH 대상(맥미니)은 컨테이너가 없다 — 시험은 ssh 를 죽여 끊는다.
  assert.equal(relaySpawn(step, { url: "u", dir: "d" }, "/r").env.PW_TEST_RELAY_CONTAINER, "");
  const local = stepSpawn(measurements({ only: ["idle-remote"] })[0], "target/perf/x");
  assert.equal(arg(local.args, "--out"), "target/perf/x");
});

test("the relay footprint is judged against the M7-P13 starting values", () => {
  const m = {
    idle_rss_kib: 23 * 1024,
    project_rss_kib: 81 * 1024,
    first_status_ms: 23.4,
    binary_bytes: 56 * 1024 * 1024,
    state_kib_without_logs: 300,
  };
  const v = Object.fromEntries(relayVerdict(m).map((r) => [r.what, r]));
  assert.equal(v["idle RSS, no project"].within, true);
  assert.equal(v["RSS, one project (no LSP)"].within, false);
  assert.equal(v["daemon start → first status"].value, 23.4);
  // 상한은 「미만」 이다 — 56 MiB 꼭 맞는 바이너리는 넘은 것이다(MAX_BINARY_BYTES 와 같은 값).
  assert.equal(v["binary, one version"].within, false);
  assert.equal(v["state without logs"].limit, P13.stateMiB);
  assert.deepEqual(parseMeasured('noise\nPW_PERF_M7 {"kind":"relay-footprint","pid":7}\nmore'), [
    { kind: "relay-footprint", pid: 7 },
  ]);
  assert.deepEqual(
    reattachSummary({
      runs: [
        { output_resumed_ms: 900, same_link: true },
        { output_resumed_ms: 300, same_link: true },
        { output_resumed_ms: 500, same_link: false },
      ],
    }),
    { runs: 3, median_ms: 500, min_ms: 300, max_ms: 900, same_link: false },
  );
});

test("the remote fixture makes a 100k-file tree and clones the graph repository from stdin", () => {
  const c = fixtureCommands();
  assert.equal(FIXTURE_FILES, 100_000);
  assert.match(c.repo, /cat > "\$HOME\/pw-perf-m7"\/graph\.bundle/);
  assert.match(c.repo, /commit-graph write --reachable/);
  assert.match(c.files, /\$i -lt 100 \]; do mkdir/);
  assert.match(c.files, /\$j -lt 1000 \]; do/);
  // 작은 수로 실제로 돌려 본다(이 기기의 sh — HOME 을 임시 폴더로).
  const home = fileURLToPath(new URL(`../target/perf-m7-test-${process.pid}/`, import.meta.url));
  const r = spawnSync("sh", ["-c", fixtureCommands(2000).files], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "2000");
  spawnSync("rm", ["-rf", home]);
});

test("results are copied to dated m7 report names", () => {
  const pairs = reportCopies({
    date: "2026-11-26",
    stamp: "101010",
    suffix: "",
    kinds: ["relay-footprint"],
  });
  assert.deepEqual(
    pairs.map(([, to]) => to),
    [
      "docs/superpowers/reports/2026-11-26-m7-perf-conditions-101010.json",
      "docs/superpowers/reports/2026-11-26-m7-perf-relay-footprint-101010.json",
      "docs/superpowers/reports/2026-11-26-m7-perf-relay-footprint-101010.summary.md",
    ],
  );
  for (const [from] of pairs) assert.ok(from.startsWith("target/perf/m7-"), from);
});

test("--dry-run prints every step without measuring", () => {
  const r = spawnSync(
    process.execPath,
    [
      script,
      "--dry-run",
      "--remote",
      "me@mini.local",
      "--only",
      "idle-remote,relay-footprint,stream-fixture,stream",
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^perf-m7: idle-remote: .*pw-perf-m6 .*--remote-host mini\.local/);
  assert.match(lines[1], /^perf-m7: relay-footprint on me@mini\.local:22: cargo nextest run/);
  assert.match(lines[2], /^perf-m7: stream-fixture on me@mini\.local:22: /);
  assert.match(lines[3], /^perf-m7: stream: not measured — needs /);
});
